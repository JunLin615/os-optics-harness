/**
 * `ui.layout` ingestion: the Kit's `.os-optics/events.jsonl` is tailed through
 * the workspace-files Remote, and its `ui.layout` events move the chat
 * presentation, under the rules of os-optics-harness#1:
 *
 * - Tailing: on attach the last 64 KiB are read; after that, byte offsets are
 *   followed on `changes` frames (with a slow poll when the stream is not
 *   available). The tail starts over when the file shrinks, is replaced (the
 *   byte before the offset is no longer a line end), or carries a `rotate`
 *   event; the Kit rotates by renaming the file, which a shrink detects.
 * - Precedence: a manual mode change pins the mode until "Follow agent" or a
 *   page reload. `agent` and `script` events apply only while not pinned;
 *   `user` events always apply and never pin. A `user` event applied while
 *   pinned is temporary too: at its expiry the pinned mode comes back.
 * - Staleness: on attach (and after a reset) only the newest event applies,
 *   and only while within its `ttl_s` (10 minutes when absent) of its `t`; a
 *   live event's ttl runs from its arrival. Both are measured on the
 *   workbench's wall clock (`Date.now`). The Kit stamps `t` with
 *   SOURCE_DATE_EPOCH when that is set, so under it replayed events count as
 *   stale (and a `t` in the future counts as now). When a followed event's
 *   ttl expires, the mode it replaced comes back.
 * - Debounce: events are coalesced over 400 ms (the last wins) and transitions
 *   are at least 1.5 s apart; the visual change itself respects reduced motion
 *   (styles.ts).
 * - Security: cosmetic only. Lines over 4 KiB are skipped, only the `chat_mode`
 *   enum is honoured, `reason` is reduced to plain text, nothing is followed
 *   and nothing is ever written back.
 *
 * Framework-free and injectable (files, clock, timers) for unit tests.
 */
import { cell, type Cell, type Observable } from './observable.ts'
import { CHAT_MODES } from './layout.ts'
import type { ChatMode } from './viewer-protocol.ts'

/** Workspace-relative path of the Kit's event log. */
export const EVENTS_PATH = '.os-optics/events.jsonl'
/** Bytes read back on attach. */
export const LAYOUT_TAIL_BYTES = 64 * 1024
/** A line longer than this (bytes, without its `\n`) is skipped. */
export const LAYOUT_LINE_MAX_BYTES = 4096
/** `ttl_s` when an event carries none. */
export const LAYOUT_DEFAULT_TTL_S = 600
/** Largest `ttl_s` honoured. */
export const LAYOUT_MAX_TTL_S = 86_400
/** Events arriving within this window are coalesced; the last one wins. */
export const LAYOUT_COALESCE_MS = 400
/** Minimum time between two presentation transitions. */
export const LAYOUT_MIN_INTERVAL_MS = 1500
/** Largest `reason` kept, in characters. */
export const LAYOUT_REASON_MAX = 200

/** Who asked for a layout change. */
export type LayoutSource = 'agent' | 'script' | 'user'

/** One accepted `ui.layout` event. */
export interface LayoutEvent {
  readonly seq: number | undefined
  /** Event time (ms since the epoch) from `t`, when it parses. */
  readonly at: number | undefined
  readonly mode: ChatMode
  readonly source: LayoutSource
  readonly ttlMs: number
  /** Plain text, control and bidi characters removed. */
  readonly reason: string | undefined
}

/** What one log line is to the layout follower. */
export type ParsedEventLine =
  | { readonly kind: 'layout'; readonly event: LayoutEvent }
  | { readonly kind: 'rotate' }
  | { readonly kind: 'other'; readonly seq: number | undefined }
  | { readonly kind: 'invalid'; readonly reason: 'too-large' | 'not-utf8' | 'not-json' | 'not-object' | 'bad-field' }

const SOURCES: readonly LayoutSource[] = ['agent', 'script', 'user']
// C0/C1 controls; the Arabic letter mark; zero-width space, non-joiner and joiner and the
// left-to-right and right-to-left marks; the bidi embeddings and overrides; and the bidi isolates.
// eslint-disable-next-line no-control-regex
const UNSAFE_TEXT = /[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u202a-\u202e\u2066-\u2069]/gu

/**
 * Reduce an untrusted `reason` to short plain text.
 * @param value - the field as found.
 * @returns the text, or undefined when nothing is left.
 */
export function plainReason(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const text = value.replace(UNSAFE_TEXT, ' ').replace(/\s+/gu, ' ').trim()
  if (text === '') return undefined
  const chars = [...text]
  return chars.length <= LAYOUT_REASON_MAX ? text : `${chars.slice(0, LAYOUT_REASON_MAX - 1).join('')}…`
}

const decoder = new TextDecoder('utf-8', { fatal: true })

/**
 * Parse one log line (without its `\n`).
 * @param line - the raw bytes, or text already decoded.
 * @returns what the line is.
 */
export function parseEventLine(line: Uint8Array | string): ParsedEventLine {
  let text: string
  if (typeof line === 'string') {
    if (new TextEncoder().encode(line).length > LAYOUT_LINE_MAX_BYTES) return { kind: 'invalid', reason: 'too-large' }
    text = line
  } else {
    if (line.length > LAYOUT_LINE_MAX_BYTES) return { kind: 'invalid', reason: 'too-large' }
    try {
      text = decoder.decode(line)
    } catch {
      return { kind: 'invalid', reason: 'not-utf8' }
    }
  }
  if (text.endsWith('\r')) text = text.slice(0, -1)
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    return { kind: 'invalid', reason: 'not-json' }
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return { kind: 'invalid', reason: 'not-object' }
  const record = value as Record<string, unknown>
  const seq = Number.isSafeInteger(record.seq) && (record.seq as number) >= 0 ? record.seq as number : undefined
  if (record.seq !== undefined && seq === undefined) return { kind: 'invalid', reason: 'bad-field' }
  if (record.type === 'rotate') return { kind: 'rotate' }
  if (record.type !== 'ui.layout') return { kind: 'other', seq }
  const mode = record.chat_mode
  if (typeof mode !== 'string' || !(CHAT_MODES as readonly string[]).includes(mode)) return { kind: 'invalid', reason: 'bad-field' }
  const source = record.source ?? 'agent'
  if (typeof source !== 'string' || !(SOURCES as readonly string[]).includes(source)) return { kind: 'invalid', reason: 'bad-field' }
  const ttl = record.ttl_s ?? LAYOUT_DEFAULT_TTL_S
  if (typeof ttl !== 'number' || !Number.isFinite(ttl) || ttl <= 0 || ttl > LAYOUT_MAX_TTL_S) return { kind: 'invalid', reason: 'bad-field' }
  if (record.reason !== undefined && record.reason !== null && typeof record.reason !== 'string') return { kind: 'invalid', reason: 'bad-field' }
  const at = typeof record.t === 'string' ? Date.parse(record.t) : Number.NaN
  return {
    kind: 'layout',
    event: {
      seq,
      at: Number.isNaN(at) ? undefined : at,
      mode: mode as ChatMode,
      source: source as LayoutSource,
      ttlMs: Math.round(ttl * 1000),
      reason: plainReason(record.reason),
    },
  }
}

// ---------------------------------------------------------------------------------------------- tail

/** The file operations the tail needs (the workspace-files Remote, scoped to one Session and path). */
export interface TailFiles {
  /** Size of the file, or `absent`. Other failures throw. */
  stat(signal: AbortSignal): Promise<{ readonly kind: 'ok'; readonly size: number } | { readonly kind: 'absent' }>
  /** Bytes from `offset`, at most `length`; `absent` when the file went away. Other failures throw. */
  readBytes(offset: number, length: number, signal: AbortSignal): Promise<{ readonly kind: 'ok'; readonly data: Uint8Array; readonly eof: boolean } | { readonly kind: 'absent' }>
  /** Change notifications; may end or throw (e.g. watch unsupported), after which the tail polls. */
  changes(signal: AbortSignal): AsyncIterable<unknown>
}

/** One delivered line; `replay` lines were already in the file when the tail (re)attached. */
export type TailLine = { readonly line: ParsedEventLine; readonly replay: boolean }

export interface LayoutTailOptions {
  /** Poll interval when no change stream is available (and between stream reconnects). */
  readonly pollMs?: number
  readonly chunkBytes?: number
  readonly sleep?: (ms: number, signal: AbortSignal) => Promise<void>
}

/** Diagnostics for one tail. */
export interface TailStats {
  readonly offset: number
  readonly resets: number
  readonly skipped: number
  readonly lines: number
}

const NL = 0x0a

/**
 * Follows one events file by byte offset. `onLines` gets each batch of
 * complete lines; a batch read on (re)attach is marked `replay` and ends with
 * a call carrying `done: true`.
 */
export class LayoutTail {
  private readonly files: TailFiles
  private readonly onLines: (lines: readonly TailLine[], done: boolean) => void
  private readonly pollMs: number
  private readonly chunk: number
  private readonly sleep: (ms: number, signal: AbortSignal) => Promise<void>
  private readonly abort = new AbortController()
  /** Bytes consumed: always just after a `\n` (or 0), unless `skipping`. */
  private offset = 0
  private attached = false
  /** Inside a line longer than the cap: discard up to the next `\n`. */
  private skipping = false
  private chain: Promise<void> = Promise.resolve()
  private stats: TailStats = { offset: 0, resets: 0, skipped: 0, lines: 0 }

  constructor(files: TailFiles, onLines: (lines: readonly TailLine[], done: boolean) => void, options: LayoutTailOptions = {}) {
    this.files = files
    this.onLines = onLines
    this.pollMs = options.pollMs ?? 2000
    this.chunk = Math.max(LAYOUT_LINE_MAX_BYTES + 1, options.chunkBytes ?? LAYOUT_TAIL_BYTES)
    this.sleep = options.sleep ?? defaultSleep
  }

  /** Current offset and counters. */
  diagnostics(): TailStats {
    return { ...this.stats, offset: this.offset }
  }

  /** Attach and follow until disposed. */
  start(): void {
    void this.follow()
  }

  dispose(): void {
    this.abort.abort()
  }

  /** Read whatever is new now (serialized with every other read). */
  sync(): Promise<void> {
    const next = this.chain.then(() => this.syncOnce()).catch(() => undefined)
    this.chain = next
    return next
  }

  private async follow(): Promise<void> {
    const signal = this.abort.signal
    await this.sync()
    while (!signal.aborted) {
      try {
        for await (const frame of this.files.changes(signal)) {
          if (signal.aborted) return
          void frame
          await this.sync()
        }
      } catch {
        // No stream (watch unsupported, transport loss): poll, then try the stream again.
      }
      if (signal.aborted) return
      await this.sleep(this.pollMs, signal).catch(() => undefined)
      await this.sync()
    }
  }

  private reset(): void {
    this.offset = 0
    this.attached = false
    this.skipping = false
    this.stats = { ...this.stats, resets: this.stats.resets + 1 }
  }

  private async syncOnce(): Promise<void> {
    const signal = this.abort.signal
    if (signal.aborted) return
    const stat = await this.files.stat(signal)
    if (signal.aborted) return
    if (stat.kind === 'absent') {
      if (this.attached && this.offset > 0) this.reset()
      if (!this.attached) {
        // Nothing to replay: whatever is written from now on is live.
        this.attached = true
        this.offset = 0
        this.onLines([], true)
      }
      return
    }
    if (this.attached && stat.size < this.offset) this.reset()
    if (!this.attached) {
      await this.attach(stat.size, signal)
      return
    }
    if (stat.size === this.offset) return
    if (this.offset > 0 && !this.skipping) {
      // The byte before the offset must still be the line end we stopped after; otherwise the file was replaced.
      const before = await this.files.readBytes(this.offset - 1, 1, signal)
      if (signal.aborted) return
      if (before.kind === 'absent' || before.data[0] !== NL) {
        this.reset()
        const again = await this.files.stat(signal)
        if (signal.aborted || again.kind === 'absent') return
        await this.attach(again.size, signal)
        return
      }
    }
    const lines = await this.readFrom(this.offset, signal)
    if (lines === undefined) return
    if (lines.some(l => l.kind === 'rotate')) {
      // Whatever follows a rotation marker is read again as a fresh attach (newest event only).
      this.deliver(lines.slice(0, lines.findIndex(l => l.kind === 'rotate')), false)
      this.reset()
      const again = await this.files.stat(signal)
      if (signal.aborted || again.kind === 'absent') return
      await this.attach(again.size, signal)
      return
    }
    this.deliver(lines, false)
  }

  private async attach(size: number, signal: AbortSignal): Promise<void> {
    const start = Math.max(0, size - LAYOUT_TAIL_BYTES)
    this.offset = start
    // Starting inside the file: the first (partial) line is dropped.
    this.skipping = start > 0
    const lines = await this.readFrom(start, signal)
    if (lines === undefined) return
    this.attached = true
    const after = lines.findLastIndex(l => l.kind === 'rotate')
    this.deliver(after < 0 ? lines : lines.slice(after + 1), true)
    this.onLines([], true)
  }

  /** Read complete lines from `from` to EOF and advance the offset past them. */
  private async readFrom(from: number, signal: AbortSignal): Promise<ParsedEventLine[] | undefined> {
    const out: ParsedEventLine[] = []
    let position = from
    let carry = new Uint8Array(0)
    for (;;) {
      const read = await this.files.readBytes(position, this.chunk, signal)
      if (signal.aborted) return undefined
      if (read.kind === 'absent') { this.reset(); return undefined }
      const data = read.data
      position += data.length
      let buffer: Uint8Array = carry.length === 0 ? data : concat(carry, data)
      let consumedTo = position - buffer.length
      let start = 0
      for (let i = 0; i < buffer.length; i++) {
        if (buffer[i] !== NL) continue
        if (this.skipping) {
          // The end of a line that is not read: a partial first line on attach, or an over-long one (already counted).
          this.skipping = false
        } else {
          out.push(parseEventLine(buffer.subarray(start, i)))
        }
        start = i + 1
        this.offset = consumedTo + start
      }
      buffer = buffer.subarray(start)
      consumedTo += start
      if (buffer.length > LAYOUT_LINE_MAX_BYTES) {
        // An over-long line still being written: drop what we have and skip to its end.
        if (!this.skipping) {
          this.skipping = true
          this.stats = { ...this.stats, skipped: this.stats.skipped + 1 }
          out.push({ kind: 'invalid', reason: 'too-large' })
        }
        buffer = new Uint8Array(0)
        this.offset = position
      } else if (this.skipping) {
        buffer = new Uint8Array(0)
        this.offset = position
      }
      carry = new Uint8Array(buffer)
      if (read.eof || data.length === 0) break
    }
    return out
  }

  private deliver(lines: readonly ParsedEventLine[], replay: boolean): void {
    if (lines.length === 0) return
    this.stats = { ...this.stats, lines: this.stats.lines + lines.length }
    this.onLines(lines.map(line => ({ line, replay })), false)
  }
}

function concat(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length)
  out.set(a, 0)
  out.set(b, a.length)
  return out
}

function defaultSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) { reject(signal.reason); return }
    const timer = setTimeout(() => { signal.removeEventListener('abort', onAbort); resolve() }, ms)
    const onAbort = (): void => { clearTimeout(timer); reject(signal.reason) }
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

// ---------------------------------------------------------------------------------------------- follower

/** What the follower shows and counts (the workbench renders `active.reason`). */
export interface LayoutFollowState {
  /** A manual mode change pinned the presentation. */
  readonly pinned: boolean
  /** The event whose mode is shown, until its ttl expires. */
  readonly active: { readonly mode: ChatMode; readonly source: LayoutSource; readonly reason: string | undefined; readonly expiresAt: number; readonly seq: number | undefined } | undefined
  /** An agent or script event that arrived while pinned (applied by "Follow agent" while fresh). */
  readonly held: boolean
  readonly applied: number
  readonly ignored: Readonly<Record<'pinned' | 'stale' | 'duplicate' | 'invalid' | 'coalesced', number>>
}

export interface LayoutFollowerDeps {
  readonly now?: () => number
  readonly setTimer?: (fn: () => void, ms: number) => unknown
  readonly clearTimer?: (handle: unknown) => void
  /** The presentation mode now. */
  readonly currentMode: () => ChatMode
  /** Change the presentation (source `layout`). */
  readonly apply: (mode: ChatMode) => void
}

interface Candidate {
  readonly event: LayoutEvent
  readonly expiresAt: number
}

const DEDUPE_LIMIT = 256

/** Applies `ui.layout` events to the presentation under the precedence, staleness and debounce rules. */
export class LayoutFollower {
  readonly state: Observable<LayoutFollowState>
  private readonly cell: Cell<LayoutFollowState>
  private readonly now: () => number
  private readonly setTimer: (fn: () => void, ms: number) => unknown
  private readonly clearTimer: (handle: unknown) => void
  private readonly deps: LayoutFollowerDeps
  private pending: Candidate | undefined
  private replayNewest: Candidate | undefined
  private hint: Candidate | undefined
  private active: Candidate | undefined
  /** Mode shown before the active chain of events began; restored at expiry. */
  private restoreMode: ChatMode | undefined
  private lastTransitionAt = Number.NEGATIVE_INFINITY
  private flushTimer: unknown
  private expiryTimer: unknown
  private readonly seen: string[] = []
  /** The events file the current batch came from. */
  private scope = ''
  private disposed = false

  constructor(deps: LayoutFollowerDeps) {
    this.deps = deps
    this.now = deps.now ?? Date.now
    this.setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms))
    this.clearTimer = deps.clearTimer ?? (handle => { clearTimeout(handle as ReturnType<typeof setTimeout>) })
    this.cell = cell<LayoutFollowState>({
      pinned: false,
      active: undefined,
      held: false,
      applied: 0,
      ignored: { pinned: 0, stale: 0, duplicate: 0, invalid: 0, coalesced: 0 },
    })
    this.state = this.cell
  }

  /**
   * Feed a batch from a tail. Replayed lines only nominate their newest
   * event, which is offered when the batch ends (`done`).
   * @param lines - the batch.
   * @param done - the end of a replay.
   * @param scope - the events file it came from (its workspace); duplicate `seq`s are recognised within one scope only.
   */
  receive(lines: readonly TailLine[], done: boolean, scope = ''): void {
    if (this.disposed) return
    this.scope = scope
    for (const { line, replay } of lines) {
      if (line.kind === 'invalid') { this.count('invalid'); continue }
      if (line.kind !== 'layout') continue
      if (replay) {
        const at = line.event.at
        // Without a time, a replayed event cannot be shown to be fresh.
        if (at === undefined) { this.count('stale'); continue }
        if (this.replayNewest !== undefined) this.count('coalesced')
        // A `t` ahead of this clock (skew, a future SOURCE_DATE_EPOCH) counts as now, never as extra lifetime.
        this.replayNewest = { event: line.event, expiresAt: Math.min(at, this.now()) + line.event.ttlMs }
        continue
      }
      this.offer({ event: line.event, expiresAt: this.now() + line.event.ttlMs })
    }
    if (done && this.replayNewest !== undefined) {
      const newest = this.replayNewest
      this.replayNewest = undefined
      this.offer(newest)
    }
  }

  /** The user chose a mode: pin it until "Follow agent". */
  manual(): void {
    if (this.disposed) return
    this.pending = undefined
    this.active = undefined
    this.restoreMode = undefined
    this.cancel('flush')
    this.cancel('expiry')
    this.publish({ pinned: true })
  }

  /** Unpin, and follow the newest agent or script event that is still fresh. */
  followAgent(): void {
    if (this.disposed) return
    const hint = this.hint
    this.hint = undefined
    this.publish({ pinned: false })
    if (hint !== undefined && hint.expiresAt > this.now()) {
      this.pending = hint
      this.flush()
    }
  }

  /**
   * Forget the event chain and any held event (a new events file, e.g. after a
   * Session switch), so "Follow agent" never applies another workspace's
   * event; the pin, being the user's, stays.
   */
  detach(): void {
    this.pending = undefined
    this.replayNewest = undefined
    this.hint = undefined
    this.cancel('flush')
    if (this.cell.getSnapshot().held) this.publish({ held: false })
  }

  dispose(): void {
    this.disposed = true
    this.cancel('flush')
    this.cancel('expiry')
  }

  private offer(candidate: Candidate): void {
    const { event } = candidate
    const key = `${this.scope}\u0000${event.seq ?? '-'}|${event.at ?? '-'}|${event.mode}|${event.source}`
    if (event.seq !== undefined && this.seen.includes(key)) { this.count('duplicate'); return }
    if (event.seq !== undefined) {
      this.seen.push(key)
      if (this.seen.length > DEDUPE_LIMIT) this.seen.shift()
    }
    if (candidate.expiresAt <= this.now()) { this.count('stale'); return }
    if (this.cell.getSnapshot().pinned && event.source !== 'user') {
      this.hint = candidate
      this.count('pinned')
      this.publish({ held: true })
      return
    }
    if (this.pending !== undefined) this.count('coalesced')
    this.pending = candidate
    if (this.flushTimer === undefined) this.flushTimer = this.setTimer(() => { this.flushTimer = undefined; this.flush() }, LAYOUT_COALESCE_MS)
  }

  private flush(): void {
    if (this.disposed) return
    const candidate = this.pending
    if (candidate === undefined) return
    const wait = this.lastTransitionAt + LAYOUT_MIN_INTERVAL_MS - this.now()
    if (wait > 0) {
      this.cancel('flush')
      this.flushTimer = this.setTimer(() => { this.flushTimer = undefined; this.flush() }, wait)
      return
    }
    this.pending = undefined
    this.cancel('flush')
    if (this.cell.getSnapshot().pinned && candidate.event.source !== 'user') { this.hint = candidate; this.count('pinned'); return }
    if (candidate.expiresAt <= this.now()) { this.count('stale'); return }
    if (this.active === undefined) this.restoreMode = this.deps.currentMode()
    this.active = candidate
    this.transition(candidate.event.mode)
    this.cancel('expiry')
    this.expiryTimer = this.setTimer(() => { this.expiryTimer = undefined; this.expire() }, Math.max(0, candidate.expiresAt - this.now()))
    this.publish({ held: false, applied: this.cell.getSnapshot().applied + 1 })
  }

  private expire(): void {
    if (this.disposed || this.active === undefined) return
    const now = this.now()
    if (this.active.expiresAt > now) {
      this.expiryTimer = this.setTimer(() => { this.expiryTimer = undefined; this.expire() }, this.active.expiresAt - now)
      return
    }
    const wait = this.lastTransitionAt + LAYOUT_MIN_INTERVAL_MS - now
    if (wait > 0) {
      this.expiryTimer = this.setTimer(() => { this.expiryTimer = undefined; this.expire() }, wait)
      return
    }
    const shown = this.active.event.mode
    const restore = this.restoreMode
    this.active = undefined
    this.restoreMode = undefined
    // Restore only what this chain changed: a newer change of the mode wins. A manual pin clears the chain,
    // so a chain still active while pinned began after the pin (a `user` event) and gives the pinned mode back.
    if (restore !== undefined && this.deps.currentMode() === shown) this.transition(restore)
    this.publish({})
  }

  private transition(mode: ChatMode): void {
    if (this.deps.currentMode() === mode) return
    this.lastTransitionAt = this.now()
    this.deps.apply(mode)
  }

  private cancel(which: 'flush' | 'expiry'): void {
    const handle = which === 'flush' ? this.flushTimer : this.expiryTimer
    if (handle !== undefined) this.clearTimer(handle)
    if (which === 'flush') this.flushTimer = undefined
    else this.expiryTimer = undefined
  }

  private count(kind: keyof LayoutFollowState['ignored']): void {
    this.cell.update(s => ({ ...s, ignored: { ...s.ignored, [kind]: s.ignored[kind] + 1 } }))
  }

  private publish(changes: Partial<Pick<LayoutFollowState, 'pinned' | 'held' | 'applied'>>): void {
    const a = this.active
    this.cell.update(s => ({
      ...s,
      ...changes,
      ...(changes.pinned === false || changes.pinned === true ? { held: changes.held ?? (changes.pinned ? s.held : false) } : {}),
      active: a === undefined
        ? undefined
        : { mode: a.event.mode, source: a.event.source, reason: a.event.reason, expiresAt: a.expiresAt, seq: a.event.seq },
    }))
  }
}
