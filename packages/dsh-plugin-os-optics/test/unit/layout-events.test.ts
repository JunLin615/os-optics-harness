import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  LAYOUT_COALESCE_MS, LAYOUT_MIN_INTERVAL_MS, LAYOUT_TAIL_BYTES, LayoutFollower, LayoutTail, parseEventLine, plainReason,
  type TailFiles, type TailLine,
} from '../../src/client/layout-events.ts'
import type { ChatMode } from '../../src/client/viewer-protocol.ts'

const T0 = Date.parse('2026-12-11T10:00:00Z')
const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z')

/** One line exactly as the Kit writes it (compact JSON, sorted keys, no source or ttl_s). */
function kitLine(seq: number, mode: string, at = T0, extra: Record<string, unknown> = {}): string {
  const record: Record<string, unknown> = { chat_mode: mode, reason: null, schema: 'os-optics-kit.tree.event', seq, t: iso(at), type: 'ui.layout', v: 1, ...extra }
  return `${JSON.stringify(Object.fromEntries(Object.entries(record).sort(([a], [b]) => a.localeCompare(b))))}\n`
}
const otherLine = (seq: number) => `${JSON.stringify({ schema: 'os-optics-kit.tree.event', seq, t: iso(T0), type: 'commit', v: 1 })}\n`

test('parses the Kit ui.layout line, defaults source to agent and ttl to 10 minutes', () => {
  const parsed = parseEventLine(kitLine(7, 'floating').trimEnd())
  assert.deepEqual(parsed, { kind: 'layout', event: { seq: 7, at: T0, mode: 'floating', source: 'agent', ttlMs: 600_000, reason: undefined } })
  const full = parseEventLine(JSON.stringify({ type: 'ui.layout', seq: 1, t: iso(T0), chat_mode: 'docked', source: 'user', ttl_s: 30, reason: 'Long run' }))
  assert.deepEqual(full, { kind: 'layout', event: { seq: 1, at: T0, mode: 'docked', source: 'user', ttlMs: 30_000, reason: 'Long run' } })
  assert.deepEqual(parseEventLine(otherLine(3).trimEnd()), { kind: 'other', seq: 3 })
  assert.deepEqual(parseEventLine('{"type":"rotate"}'), { kind: 'rotate' })
})

test('only enum values, a bounded ttl and short lines are accepted; reason is plain text', () => {
  const bad = (record: Record<string, unknown>) => parseEventLine(JSON.stringify({ type: 'ui.layout', seq: 1, chat_mode: 'docked', ...record }))
  assert.deepEqual(bad({ chat_mode: 'fullscreen' }), { kind: 'invalid', reason: 'bad-field' })
  assert.deepEqual(bad({ chat_mode: 'https://evil.example/' }), { kind: 'invalid', reason: 'bad-field' })
  assert.deepEqual(bad({ source: 'admin' }), { kind: 'invalid', reason: 'bad-field' })
  assert.deepEqual(bad({ ttl_s: 0 }), { kind: 'invalid', reason: 'bad-field' })
  assert.deepEqual(bad({ ttl_s: 'forever' }), { kind: 'invalid', reason: 'bad-field' })
  assert.deepEqual(bad({ ttl_s: 1e9 }), { kind: 'invalid', reason: 'bad-field' })
  assert.deepEqual(bad({ reason: { html: '<b>' } }), { kind: 'invalid', reason: 'bad-field' })
  assert.deepEqual(bad({ seq: -1 }), { kind: 'invalid', reason: 'bad-field' })
  assert.deepEqual(parseEventLine(`{"type":"ui.layout","chat_mode":"docked","pad":"${'x'.repeat(4096)}"}`), { kind: 'invalid', reason: 'too-large' })
  assert.deepEqual(parseEventLine(new Uint8Array([0x7b, 0xff, 0x7d])), { kind: 'invalid', reason: 'not-utf8' })
  assert.deepEqual(parseEventLine('not json'), { kind: 'invalid', reason: 'not-json' })
  assert.deepEqual(parseEventLine('[1]'), { kind: 'invalid', reason: 'not-object' })
  assert.equal(plainReason('  Viewer\u0000 shows‮ progress\n\tnow  '), 'Viewer shows progress now')
  assert.equal(plainReason('<a href="http://x">link</a>'), '<a href="http://x">link</a>', 'kept as text; React renders it escaped')
  assert.equal([...plainReason('é'.repeat(500))!].length, 200)
  assert.equal(plainReason(''), undefined)
  assert.equal(plainReason(null), undefined)
})

/** An in-memory events file with an injected change feed. */
function fakeFile(initial = '') {
  let bytes = new TextEncoder().encode(initial)
  let exists = true
  const reads: { offset: number; length: number }[] = []
  const files: TailFiles = {
    stat: async () => (exists ? { kind: 'ok', size: bytes.length } : { kind: 'absent' }),
    readBytes: async (offset, length) => {
      reads.push({ offset, length })
      if (!exists) return { kind: 'absent' }
      const data = bytes.slice(offset, offset + length)
      return { kind: 'ok', data, eof: offset + data.length >= bytes.length }
    },
    // No stream: the tail is driven by explicit syncs in these tests.
    changes: () => ({ [Symbol.asyncIterator]: () => ({ next: () => Promise.reject(new Error('watch-unsupported')) }) }),
  }
  return {
    files,
    reads,
    append: (text: string) => { const add = new TextEncoder().encode(text); const next = new Uint8Array(bytes.length + add.length); next.set(bytes); next.set(add, bytes.length); bytes = next },
    replace: (text: string) => { bytes = new TextEncoder().encode(text) },
    remove: () => { exists = false },
    create: (text: string) => { exists = true; bytes = new TextEncoder().encode(text) },
  }
}

function collector() {
  const batches: { lines: readonly TailLine[]; done: boolean }[] = []
  const layouts = () => batches.flatMap(b => b.lines).filter(l => l.line.kind === 'layout').map(l => [(l.line as any).event.seq, l.replay] as const)
  return { batches, layouts, onLines: (lines: readonly TailLine[], done: boolean) => { batches.push({ lines, done }) } }
}

test('attach reads only the last 64 KiB, drops the partial first line, then follows byte offsets', async () => {
  let text = ''
  let seq = 0
  while (text.length < LAYOUT_TAIL_BYTES * 2) { seq += 1; text += seq % 10 === 0 ? kitLine(seq, 'floating') : otherLine(seq) }
  const f = fakeFile(text)
  const c = collector()
  const tail = new LayoutTail(f.files, c.onLines, { sleep: async () => {} })
  await tail.sync()
  assert.ok(f.reads[0]!.offset >= text.length - LAYOUT_TAIL_BYTES, 'nothing before the last 64 KiB is read')
  const replayed = c.layouts()
  assert.ok(replayed.length > 0 && replayed.every(([, replay]) => replay))
  assert.equal(replayed.at(-1)![0], seq - (seq % 10))
  assert.equal(c.batches.at(-1)!.done, true)
  assert.equal(tail.diagnostics().offset, text.length)
  // New lines are read from the offset and are live.
  const before = f.reads.length
  f.append(kitLine(seq + 1, 'minimized'))
  await tail.sync()
  assert.equal(f.reads[before]!.offset, text.length - 1, 'checks the line end it stopped after')
  assert.deepEqual(c.layouts().at(-1), [seq + 1, false])
  // An unfinished last line waits for its newline.
  const partial = kitLine(seq + 2, 'docked')
  f.append(partial.slice(0, 20))
  await tail.sync()
  assert.deepEqual(c.layouts().at(-1), [seq + 1, false])
  f.append(partial.slice(20))
  await tail.sync()
  assert.deepEqual(c.layouts().at(-1), [seq + 2, false])
})

test('a shrink, a replaced file or a rotate marker starts over with a fresh attach', async () => {
  const f = fakeFile(kitLine(1, 'floating') + kitLine(2, 'minimized'))
  const c = collector()
  const tail = new LayoutTail(f.files, c.onLines, { sleep: async () => {} })
  await tail.sync()
  // Rotation as the Kit does it: the file is renamed away and a new one starts (smaller).
  f.replace(kitLine(3, 'docked'))
  await tail.sync()
  assert.deepEqual(c.layouts().at(-1), [3, true], 'after a reset only a replay')
  assert.equal(tail.diagnostics().resets, 1)
  // Replaced by a longer file: the byte before the offset is no longer a line end.
  f.replace(`{"pad":"${'y'.repeat(200)}"}\n${kitLine(9, 'floating')}`)
  await tail.sync()
  assert.equal(tail.diagnostics().resets, 2)
  assert.deepEqual(c.layouts().at(-1), [9, true])
  // A rotate marker in the stream.
  f.append(`{"type":"rotate"}\n${kitLine(10, 'minimized')}`)
  await tail.sync()
  assert.equal(tail.diagnostics().resets, 3)
  assert.deepEqual(c.layouts().at(-1), [10, true])
  // The file goes away and comes back.
  f.remove()
  await tail.sync()
  f.create(kitLine(11, 'docked'))
  await tail.sync()
  assert.deepEqual(c.layouts().at(-1), [11, false], 'a file that appears after attach is live')
})

test('lines over 4 KiB are skipped, also when they arrive in pieces', async () => {
  const f = fakeFile(kitLine(1, 'floating'))
  const c = collector()
  const tail = new LayoutTail(f.files, c.onLines, { sleep: async () => {}, chunkBytes: 4097 })
  await tail.sync()
  const long = `{"type":"ui.layout","chat_mode":"docked","pad":"${'z'.repeat(9000)}"}`
  f.append(long.slice(0, 5000))
  await tail.sync()
  f.append(`${long.slice(5000)}\n${kitLine(2, 'minimized')}`)
  await tail.sync()
  assert.deepEqual(c.layouts().map(([s]) => s), [1, 2])
  const invalid = c.batches.flatMap(b => b.lines).filter(l => l.line.kind === 'invalid')
  assert.deepEqual(invalid.map(l => (l.line as any).reason), ['too-large'])
  assert.equal(tail.diagnostics().skipped, 1)
})

/** A follower on a manual clock and timer queue. */
function follow(initial: ChatMode = 'docked') {
  let now = T0
  let mode: ChatMode = initial
  const applied: { mode: ChatMode; at: number }[] = []
  const timers: { at: number; fn: () => void; id: number }[] = []
  let ids = 0
  const follower = new LayoutFollower({
    now: () => now,
    setTimer: (fn, ms) => { const id = ++ids; timers.push({ at: now + ms, fn, id }); return id },
    clearTimer: (id) => { const i = timers.findIndex(t => t.id === id); if (i >= 0) timers.splice(i, 1) },
    currentMode: () => mode,
    apply: (m) => { mode = m; applied.push({ mode: m, at: now - T0 }) },
  })
  const advance = (ms: number) => {
    const end = now + ms
    for (;;) {
      timers.sort((a, b) => a.at - b.at)
      const next = timers[0]
      if (next === undefined || next.at > end) break
      timers.shift()
      now = next.at
      next.fn()
    }
    now = end
  }
  const live = (seq: number, m: ChatMode, extra: Record<string, unknown> = {}) =>
    follower.receive([{ line: parseEventLine(kitLine(seq, m, now, extra).trimEnd()), replay: false }], false)
  return { follower, applied, advance, live, mode: () => mode, setMode: (m: ChatMode) => { mode = m }, now: () => now }
}

test('events are coalesced over 400 ms, transitions are 1.5 s apart, and the presentation moves within about a second', () => {
  const f = follow()
  f.live(1, 'floating')
  f.advance(100)
  f.live(2, 'minimized')
  f.advance(LAYOUT_COALESCE_MS - 100)
  assert.deepEqual(f.applied, [{ mode: 'minimized', at: LAYOUT_COALESCE_MS }], 'the last of a burst wins')
  assert.equal(f.follower.state.getSnapshot().ignored.coalesced, 1)
  f.live(3, 'floating')
  f.advance(LAYOUT_COALESCE_MS)
  assert.equal(f.applied.length, 1, 'held back by the minimum interval')
  f.advance(LAYOUT_MIN_INTERVAL_MS)
  assert.deepEqual(f.applied.at(-1), { mode: 'floating', at: LAYOUT_COALESCE_MS + LAYOUT_MIN_INTERVAL_MS })
  assert.equal(f.follower.state.getSnapshot().active?.mode, 'floating')
})

test('a manual choice pins the mode: agent and script events wait for "Follow agent", user events still apply', () => {
  const f = follow()
  f.follower.manual()
  f.setMode('floating')
  f.live(1, 'minimized')
  f.live(2, 'docked', { source: 'script' })
  f.advance(5000)
  assert.equal(f.applied.length, 0)
  assert.equal(f.follower.state.getSnapshot().pinned, true)
  assert.equal(f.follower.state.getSnapshot().held, true)
  assert.equal(f.follower.state.getSnapshot().ignored.pinned, 2)
  f.live(3, 'minimized', { source: 'user' })
  f.advance(LAYOUT_COALESCE_MS)
  assert.deepEqual(f.applied.map(a => a.mode), ['minimized'])
  assert.equal(f.follower.state.getSnapshot().pinned, true, 'a user event does not unpin')
  // Follow agent: the newest held agent/script event that is still fresh applies.
  f.advance(LAYOUT_MIN_INTERVAL_MS)
  f.follower.followAgent()
  assert.deepEqual(f.applied.map(a => a.mode), ['minimized', 'docked'])
  assert.equal(f.follower.state.getSnapshot().pinned, false)
  f.live(4, 'floating')
  f.advance(LAYOUT_MIN_INTERVAL_MS)
  assert.equal(f.mode(), 'floating')
})

test('a followed event expires after its ttl and the previous mode comes back; a pin keeps the user\'s mode', () => {
  const f = follow('docked')
  f.live(1, 'minimized', { ttl_s: 60 })
  f.advance(LAYOUT_COALESCE_MS)
  assert.equal(f.mode(), 'minimized')
  f.advance(60_000)
  assert.equal(f.mode(), 'docked', 'restored at expiry')
  assert.equal(f.follower.state.getSnapshot().active, undefined)
  // A chain of events restores the mode from before the chain.
  f.live(2, 'floating', { ttl_s: 30 })
  f.advance(LAYOUT_COALESCE_MS)
  f.advance(LAYOUT_MIN_INTERVAL_MS)
  f.live(3, 'minimized', { ttl_s: 30 })
  f.advance(LAYOUT_MIN_INTERVAL_MS)
  assert.equal(f.mode(), 'minimized')
  f.advance(30_000)
  assert.equal(f.mode(), 'docked')
  // Pinned during an active event: no restore.
  f.live(4, 'floating', { ttl_s: 30 })
  f.advance(LAYOUT_COALESCE_MS)
  f.follower.manual()
  f.setMode('minimized')
  f.advance(60_000)
  assert.equal(f.mode(), 'minimized')
})

test('on attach only the newest replayed event applies, and only within its ttl; replays are not applied twice', () => {
  const f = follow('docked')
  const replay = (seq: number, m: ChatMode, at: number, extra: Record<string, unknown> = {}): TailLine =>
    ({ line: parseEventLine(kitLine(seq, m, at, extra).trimEnd()), replay: true })
  // Stale: the newest is older than its ttl (10 minutes by default).
  f.follower.receive([replay(1, 'floating', T0 - 20 * 60_000), replay(2, 'minimized', T0 - 11 * 60_000)], true)
  f.advance(LAYOUT_COALESCE_MS)
  assert.equal(f.applied.length, 0)
  assert.equal(f.follower.state.getSnapshot().ignored.stale, 1)
  // Fresh: only the newest of the batch.
  f.follower.receive([replay(3, 'floating', T0 - 60_000), replay(4, 'minimized', T0 - 30_000)], true)
  f.advance(LAYOUT_COALESCE_MS)
  assert.deepEqual(f.applied.map(a => a.mode), ['minimized'])
  // It expires at t + ttl, not at receive time + ttl.
  f.advance(10 * 60_000 - 30_000 - LAYOUT_COALESCE_MS)
  assert.equal(f.mode(), 'docked')
  // Re-attaching (another Session of the same workspace) replays the same event: ignored.
  f.follower.receive([replay(4, 'minimized', T0 - 30_000, {})], true)
  f.advance(LAYOUT_COALESCE_MS)
  assert.equal(f.applied.length, 2)
  // A replayed event without a time cannot be shown to be fresh.
  f.follower.receive([{ line: parseEventLine('{"type":"ui.layout","seq":9,"chat_mode":"floating"}'), replay: true }], true)
  f.advance(LAYOUT_COALESCE_MS)
  assert.equal(f.applied.length, 2)
})

test('invalid lines are counted and change nothing', () => {
  const f = follow()
  f.follower.receive([{ line: parseEventLine('{"type":"ui.layout","chat_mode":"maximized"}'), replay: false }], false)
  f.advance(5000)
  assert.equal(f.applied.length, 0)
  assert.equal(f.follower.state.getSnapshot().ignored.invalid, 1)
})

test('reason drops the Arabic letter mark, zero-width characters and directional marks', () => {
  for (const ch of ['؜', '​', '‌', '‍', '‎', '‏', '‪', '‮', '⁦', '⁩']) {
    assert.equal(plainReason(`a${ch}b`), 'a b', `U+${ch.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}`)
  }
  assert.equal(plainReason('​‏'), undefined)
})

test('a user event applied while pinned gives the pinned mode back when it expires', () => {
  const f = follow('docked')
  f.follower.manual()
  f.setMode('floating')
  f.live(1, 'minimized', { source: 'user', ttl_s: 30 })
  f.advance(LAYOUT_COALESCE_MS)
  assert.equal(f.mode(), 'minimized')
  f.advance(30_000)
  assert.equal(f.mode(), 'floating', 'the pin wins once the user event expires')
  assert.equal(f.follower.state.getSnapshot().pinned, true)
  assert.equal(f.follower.state.getSnapshot().active, undefined)
})

test('detach forgets a held event, so "Follow agent" after a Session switch applies nothing from the earlier workspace', () => {
  const f = follow('docked')
  f.follower.manual()
  f.live(1, 'minimized')
  assert.equal(f.follower.state.getSnapshot().held, true)
  f.follower.detach()
  assert.equal(f.follower.state.getSnapshot().held, false)
  f.follower.followAgent()
  f.advance(5000)
  assert.equal(f.applied.length, 0)
  assert.equal(f.follower.state.getSnapshot().pinned, false)
})

test('duplicate seq values are recognised per workspace: the same seq from another events file still applies', () => {
  const f = follow('docked')
  const line = (seq: number, m: ChatMode) => [{ line: parseEventLine(kitLine(seq, m, T0).trimEnd()), replay: false }]
  f.follower.receive(line(5, 'minimized'), false, '/w/a')
  f.advance(LAYOUT_COALESCE_MS)
  assert.equal(f.mode(), 'minimized')
  f.advance(LAYOUT_MIN_INTERVAL_MS)
  f.setMode('docked')
  f.follower.receive(line(5, 'minimized'), false, '/w/a')
  f.advance(LAYOUT_COALESCE_MS)
  assert.equal(f.mode(), 'docked', 'the same event again from the same file is a duplicate')
  assert.equal(f.follower.state.getSnapshot().ignored.duplicate, 1)
  f.follower.detach()
  f.follower.receive(line(5, 'minimized'), false, '/w/b')
  f.advance(LAYOUT_COALESCE_MS)
  assert.equal(f.mode(), 'minimized', 'another workspace numbers its own events')
  assert.equal(f.follower.state.getSnapshot().ignored.duplicate, 1)
})

test('staleness uses the wall clock: a replayed event stamped in the past (SOURCE_DATE_EPOCH) is stale, one in the future lives one ttl from now', () => {
  const f = follow('docked')
  const replay = (seq: number, m: ChatMode, at: number, extra: Record<string, unknown> = {}): TailLine =>
    ({ line: parseEventLine(kitLine(seq, m, at, extra).trimEnd()), replay: true })
  // SOURCE_DATE_EPOCH=0: every replayed `t` is 1970.
  f.follower.receive([replay(1, 'floating', 0)], true)
  f.advance(LAYOUT_COALESCE_MS)
  assert.equal(f.applied.length, 0)
  assert.equal(f.follower.state.getSnapshot().ignored.stale, 1)
  // Live events are timed from arrival, whatever their `t`.
  f.follower.receive([{ line: parseEventLine(kitLine(2, 'minimized', 0, { ttl_s: 60 }).trimEnd()), replay: false }], false)
  f.advance(LAYOUT_COALESCE_MS)
  assert.equal(f.mode(), 'minimized')
  f.advance(60_000)
  assert.equal(f.mode(), 'docked')
  // A `t` a day ahead does not extend the ttl.
  f.advance(LAYOUT_MIN_INTERVAL_MS)
  f.follower.receive([replay(3, 'floating', f.now() + 86_400_000, { ttl_s: 60 })], true)
  f.advance(LAYOUT_COALESCE_MS)
  assert.equal(f.mode(), 'floating')
  assert.equal(f.follower.state.getSnapshot().active?.expiresAt, f.now() - LAYOUT_COALESCE_MS + 60_000)
  f.advance(60_000)
  assert.equal(f.mode(), 'docked')
})
