import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  acceptsLayout, declinedLayout, DEFAULT_VIEWER_LAYOUT, LAYOUT_CAPABILITY, layoutMessage, readViewerLayout, VIEWER_LAYOUT_MAX_ENTRIES,
  VIEWER_LAYOUT_STORAGE_KEY, VIEWER_LAYOUTS, workspaceKey, writeViewerLayout, type LayoutStorage,
} from '../../src/client/viewer-layout.ts'
import { acceptViewerMessage } from '../../src/client/viewer-protocol.ts'
import { BRIDGE_VERSION } from '../../src/client/viewer-auth.ts'

function memory(): LayoutStorage & { map: Map<string, string> } {
  const map = new Map<string, string>()
  return { map, getItem: k => map.get(k) ?? null, setItem: (k, v) => { map.set(k, v) } }
}

const other = VIEWER_LAYOUTS.find(l => l !== DEFAULT_VIEWER_LAYOUT)!

test('inside the workbench the Viewer opens in the workspace layout; presentation is the opt-in', () => {
  assert.equal(DEFAULT_VIEWER_LAYOUT, 'workspace')
  assert.equal(other, 'presentation')
  assert.equal(readViewerLayout(memory(), '/data/workspace'), DEFAULT_VIEWER_LAYOUT)
  assert.equal(readViewerLayout(undefined, '/data/workspace'), DEFAULT_VIEWER_LAYOUT, 'no storage: the default')
  assert.equal(readViewerLayout(memory(), undefined), DEFAULT_VIEWER_LAYOUT, 'no workspace: the default')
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
  for (const layout of ['cinema', 7, null]) {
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
