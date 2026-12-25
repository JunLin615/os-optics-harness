import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  acceptsLayout, declinedLayout, DEFAULT_VIEWER_LAYOUT, LAYOUT_CAPABILITY, layoutMessage, nextPost, readViewerLayout, VIEWER_LAYOUT_MAX_ENTRIES,
  VIEWER_LAYOUT_STORAGE_KEY, VIEWER_LAYOUTS, viewShowsViewer, WORKBENCH_VIEWS, workspaceKey, writeViewerLayout, type LayoutStorage,
} from '../../src/client/viewer-layout.ts'
import { acceptViewerMessage } from '../../src/client/viewer-protocol.ts'
import { BRIDGE_VERSION } from '../../src/client/viewer-auth.ts'
import { LayoutFollower, parseEventLine } from '../../src/client/layout-events.ts'
import type { ChatMode } from '../../src/client/viewer-protocol.ts'

function memory(): LayoutStorage & { map: Map<string, string>; writes: number } {
  const map = new Map<string, string>()
  const s = { map, writes: 0, getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => { s.writes += 1; map.set(k, v) } }
  return s
}

const other = VIEWER_LAYOUTS.find(l => l !== DEFAULT_VIEWER_LAYOUT)!

test('a workspace without a stored choice opens as Command Center (presentation); Engineering View and Chat Only are choices', () => {
  assert.equal(DEFAULT_VIEWER_LAYOUT, 'presentation')
  assert.equal(other, 'workspace')
  assert.deepEqual([...WORKBENCH_VIEWS], ['presentation', 'workspace', 'chat'], 'the header order: Command Center, Engineering View, Chat Only')
  assert.equal(readViewerLayout(memory(), '/data/workspace'), 'presentation')
  assert.equal(readViewerLayout(undefined, '/data/workspace'), 'presentation', 'no storage: the default')
  assert.equal(readViewerLayout(memory(), undefined), 'presentation', 'no workspace: the default')
  assert.equal(viewShowsViewer('presentation'), true)
  assert.equal(viewShowsViewer('workspace'), true)
  assert.equal(viewShowsViewer('chat'), false, 'Chat Only shows no Viewer')
})

test('explicit Engineering View and Chat Only are stored; Command Center is stored as absence', () => {
  const s = memory()
  writeViewerLayout(s, '/w/a', 'workspace')
  writeViewerLayout(s, '/w/b', 'chat')
  assert.deepEqual(JSON.parse(s.map.get(VIEWER_LAYOUT_STORAGE_KEY)!), [['/w/a', 'workspace'], ['/w/b', 'chat']])
  assert.equal(readViewerLayout(s, '/w/a'), 'workspace')
  assert.equal(readViewerLayout(s, '/w/b'), 'chat')
  assert.equal(readViewerLayout(s, '/w/c'), 'presentation', 'another workspace keeps the default')
  writeViewerLayout(s, '/w/b', 'presentation')
  assert.deepEqual(JSON.parse(s.map.get(VIEWER_LAYOUT_STORAGE_KEY)!), [['/w/a', 'workspace']], 'choosing Command Center forgets the workspace')
  assert.equal(readViewerLayout(s, '/w/b'), 'presentation')
})

test('entries written by the earlier workbench stay valid: a stored presentation is Command Center, absence the new default', () => {
  const s = memory()
  // The earlier workbench stored only the opt-in `presentation`; its default `workspace` was stored as absence.
  s.map.set(VIEWER_LAYOUT_STORAGE_KEY, JSON.stringify([['/w/old-presentation', 'presentation'], ['/w/next', 'workspace']]))
  assert.equal(readViewerLayout(s, '/w/old-presentation'), 'presentation')
  assert.equal(readViewerLayout(s, '/w/next'), 'workspace')
  assert.equal(readViewerLayout(s, '/w/had-old-default'), 'presentation', 'absence (the old default) now opens as Command Center')
  writeViewerLayout(s, '/w/third', 'chat')
  assert.deepEqual(JSON.parse(s.map.get(VIEWER_LAYOUT_STORAGE_KEY)!).map(([k]: [string]) => k), ['/w/old-presentation', '/w/next', '/w/third'])
})

test('the agent never changes the view: ui.layout events move only the chat presentation, never the stored view', () => {
  const s = memory()
  writeViewerLayout(s, '/w/eng', 'workspace')
  writeViewerLayout(s, '/w/chat', 'chat')
  const stored = s.map.get(VIEWER_LAYOUT_STORAGE_KEY)
  const writes = s.writes
  let mode: ChatMode = 'docked'
  let now = Date.parse('2026-12-16T10:00:00Z')
  let ids = 0
  const timers: { at: number; fn: () => void; id: number }[] = []
  const applied: ChatMode[] = []
  const follower = new LayoutFollower({
    now: () => now,
    setTimer: (fn, ms) => { const id = ++ids; timers.push({ at: now + ms, fn, id }); return id },
    clearTimer: (id) => { const i = timers.findIndex(t => t.id === id); if (i >= 0) timers.splice(i, 1) },
    currentMode: () => mode,
    apply: (m) => { mode = m; applied.push(m) },
  })
  const advance = (ms: number): void => {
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
  // Plain agent events, and ones that also name a view or a Viewer layout (fields the workbench does not take).
  const events: [ChatMode, Record<string, unknown>][] = [
    ['floating', {}], ['minimized', { layout: 'chat' }], ['docked', { view: 'presentation' }], ['floating', { layout: 'workspace', reason: 'show the stage' }],
  ]
  for (const [i, [chatMode, extra]] of events.entries()) {
    const text = JSON.stringify({ type: 'ui.layout', seq: i + 1, t: new Date(now).toISOString().replace(/\.\d{3}Z$/, 'Z'), chat_mode: chatMode, ...extra })
    follower.receive([{ line: parseEventLine(text), replay: false }], false, '/w/eng')
    advance(5000)
  }
  assert.deepEqual(applied, events.map(([m]) => m), 'the agent events did move the chat presentation')
  follower.dispose()
  assert.equal(s.writes, writes, 'nothing wrote the view store')
  assert.equal(s.map.get(VIEWER_LAYOUT_STORAGE_KEY), stored)
  assert.equal(readViewerLayout(s, '/w/eng'), 'workspace')
  assert.equal(readViewerLayout(s, '/w/chat'), 'chat')
})

test('the choice is kept per workspace folder and does not leak to another one', () => {
  const s = memory()
  writeViewerLayout(s, '/data/workspace', other)
  assert.equal(readViewerLayout(s, '/data/workspace'), other)
  assert.equal(readViewerLayout(s, '/data/other'), DEFAULT_VIEWER_LAYOUT)
  writeViewerLayout(s, '/data/workspace', DEFAULT_VIEWER_LAYOUT)
  assert.equal(readViewerLayout(s, '/data/workspace'), DEFAULT_VIEWER_LAYOUT)
  assert.deepEqual(JSON.parse(s.map.get(VIEWER_LAYOUT_STORAGE_KEY)!), [], 'choosing the default forgets the workspace')
})

test('one folder spelled differently is one workspace (separators, trailing separator, Windows drive case)', () => {
  const s = memory()
  writeViewerLayout(s, 'C:\\Users\\张三\\OS Optics\\workspace\\', other)
  assert.equal(readViewerLayout(s, 'c:/Users/张三/OS Optics/workspace'), other)
  assert.equal(workspaceKey('/home/a/ws/'), workspaceKey('/home/a/ws'))
  assert.notEqual(workspaceKey('/home/a/WS'), workspaceKey('/home/a/ws'), 'POSIX paths keep their case')
  assert.equal(workspaceKey('/'), '/')
})

test('at most the most recent choices are kept; the oldest is forgotten first', () => {
  const s = memory()
  for (let i = 0; i <= VIEWER_LAYOUT_MAX_ENTRIES; i++) writeViewerLayout(s, `/w/${i}`, other)
  assert.equal(readViewerLayout(s, '/w/0'), DEFAULT_VIEWER_LAYOUT)
  assert.equal(readViewerLayout(s, `/w/${VIEWER_LAYOUT_MAX_ENTRIES}`), other)
  assert.equal(readViewerLayout(s, '/w/1'), other)
  // Choosing again moves a workspace to the most recent end.
  writeViewerLayout(s, '/w/1', other)
  writeViewerLayout(s, '/w/new', other)
  assert.equal(readViewerLayout(s, '/w/1'), other)
  assert.equal(readViewerLayout(s, '/w/2'), DEFAULT_VIEWER_LAYOUT)
})

test('unreadable or failing storage never breaks the workbench', () => {
  const s = memory()
  s.map.set(VIEWER_LAYOUT_STORAGE_KEY, '{not json')
  assert.equal(readViewerLayout(s, '/w'), DEFAULT_VIEWER_LAYOUT)
  s.map.set(VIEWER_LAYOUT_STORAGE_KEY, JSON.stringify([['/w', 'cinema'], ['/x'], 7]))
  assert.equal(readViewerLayout(s, '/w'), DEFAULT_VIEWER_LAYOUT, 'an unknown layout is ignored')
  const throwing: LayoutStorage = { getItem: () => { throw new Error('denied') }, setItem: () => { throw new Error('quota') } }
  assert.equal(readViewerLayout(throwing, '/w'), DEFAULT_VIEWER_LAYOUT)
  assert.doesNotThrow(() => { writeViewerLayout(throwing, '/w', other) })
})

test('the layout message is a v1 bridge message carrying only the layout', () => {
  for (const layout of VIEWER_LAYOUTS) {
    assert.deepEqual(layoutMessage(layout), { type: 'os-optics.layout', v: BRIDGE_VERSION, layout })
  }
})

test('only an authenticated Viewer that announced the capability takes the layout', () => {
  const ok = { authed: true, announced: true, capabilities: ['examples', LAYOUT_CAPABILITY] }
  assert.equal(acceptsLayout(ok), true)
  assert.equal(acceptsLayout({ ...ok, authed: false }), false)
  assert.equal(acceptsLayout({ ...ok, announced: false }), false)
  assert.equal(acceptsLayout({ ...ok, capabilities: ['examples'] }), false, 'an older Kit or another page')
  assert.equal(acceptsLayout(undefined), false)
})

test('a ready may echo the active layout; an unknown echo is ignored, never refused', () => {
  const frame = {}
  const origin = 'http://127.0.0.1:43123'
  const ready = (extra: Record<string, unknown>) => acceptViewerMessage(
    { origin, source: frame, data: { type: 'os-optics.ready', v: 1, instance_id: 'inst-1', page: 'live', capabilities: [LAYOUT_CAPABILITY], ...extra } },
    { window: frame, origin },
  )
  for (const layout of VIEWER_LAYOUTS) {
    const r = ready({ layout })
    assert.ok(r.ok && r.message.type === 'os-optics.ready' && r.message.layout === layout)
  }
  for (const layout of ['cinema', 'chat', 7, null]) {
    const r = ready({ layout })
    assert.ok(r.ok, `ready with layout ${String(layout)} is still accepted`)
    assert.ok(r.message.type === 'os-optics.ready' && r.message.layout === undefined)
  }
  const plain = ready({})
  assert.ok(plain.ok && plain.message.type === 'os-optics.ready' && !('layout' in plain.message), 'no echo, no field')
})

test('the toggle shows the Viewer\'s own layout only when a later ready of the same document names another one', () => {
  const doc = { url: 'http://127.0.0.1:1/live', frameKey: 2, loadSeq: 3, announceSeq: 4 }
  const posted = { ...doc, layout: other }
  // The ready that preceded the post names the layout before it: no verdict.
  assert.equal(declinedLayout(posted, { ...doc, layout: DEFAULT_VIEWER_LAYOUT }), undefined)
  // A later ready of the same document that names the posted layout: taken.
  assert.equal(declinedLayout(posted, { ...doc, announceSeq: 5, layout: other }), undefined)
  // ...that names another: the Viewer kept its own.
  assert.equal(declinedLayout(posted, { ...doc, announceSeq: 5, layout: DEFAULT_VIEWER_LAYOUT }), DEFAULT_VIEWER_LAYOUT)
  // ...that names none (an older Viewer): nothing is known.
  assert.equal(declinedLayout(posted, { ...doc, announceSeq: 5, layout: undefined }), undefined)
  // Another document (a reload, a remount, another Viewer) starts again from its own default.
  for (const changed of [{ loadSeq: 4 }, { frameKey: 3 }, { url: 'http://127.0.0.1:2/live' }]) {
    assert.equal(declinedLayout(posted, { ...doc, ...changed, announceSeq: 5, layout: DEFAULT_VIEWER_LAYOUT }), undefined)
  }
  assert.equal(declinedLayout(undefined, { ...doc, layout: DEFAULT_VIEWER_LAYOUT }), undefined, 'nothing posted yet')
})

test('one outdated ready does not turn the switch; a Viewer that keeps its layout after a repeated post does', () => {
  const doc = { url: 'http://127.0.0.1:1/live', frameKey: 2, loadSeq: 3 }
  const own = 'workspace' as const
  const want = 'presentation' as const
  const first = nextPost(undefined, { ...doc, announceSeq: 1, layout: own }, want)
  assert.equal(first.kept, undefined)
  // Challenged again before it took the layout: its next ready still names its own
  const second = nextPost(first.post, { ...doc, announceSeq: 2, layout: own }, want)
  assert.equal(second.kept, undefined)
  // A run without a new ready (the proof alone was renewed) decides nothing and forgets nothing
  const renewed = nextPost(second.post, { ...doc, announceSeq: 2, layout: own }, want)
  assert.equal(renewed.kept, undefined)
  assert.equal(nextPost(renewed.post, { ...doc, announceSeq: 3, layout: own }, want).kept, own)
  // It took the repeated post
  const taken = nextPost(renewed.post, { ...doc, announceSeq: 3, layout: want }, want)
  assert.equal(taken.kept, undefined)
  assert.equal(taken.post.doubted, false)
  // Another choice, or another document, starts again
  assert.equal(nextPost(renewed.post, { ...doc, announceSeq: 3, layout: want }, own).kept, undefined)
  assert.equal(nextPost(renewed.post, { ...doc, loadSeq: 4, announceSeq: 3, layout: own }, want).kept, undefined)
})
