import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  acceptViewerMessage, computeInsets, DESIGN_SCOPE_CAPABILITY, DOWNLOAD_MAX_BYTES, selectScope, VIEWER_SCOPES, LINEAGE_MAX, liveConversation, parseExample, rewindLineage, SCOPE_STATES, selectionLabel, selectMessage, VIEWER_MESSAGE_MAX_BYTES,
  viewerLocale,
} from '../../src/client/viewer-protocol.ts'

const frame = { name: 'viewer-window' }
const origin = 'http://127.0.0.1:43123'
const expected = { window: frame, origin }

test('accepts a proof, ready and selection (protocol v1) only from the framed window at the endpoint origin', () => {
  const nonce = 'N'.repeat(43)
  const proof = acceptViewerMessage({ source: frame, origin, data: { type: 'os-optics.auth.proof', v: 1, nonce, instance_id: 'i', proof: 'P'.repeat(43) } }, expected)
  assert.deepEqual(proof, { ok: true, message: { type: 'os-optics.auth.proof', nonce, instanceId: 'i', proof: 'P'.repeat(43) } })
  const ready = acceptViewerMessage({ source: frame, origin, data: { type: 'os-optics.ready', v: 1, instance_id: 'i', page: 'live' } }, expected)
  assert.deepEqual(ready, { ok: true, message: { type: 'os-optics.ready', instanceId: 'i', page: 'live', capabilities: [] } })
  const aware = acceptViewerMessage({ source: frame, origin, data: { type: 'os-optics.ready', v: 1, instance_id: 'i', capabilities: ['context'] } }, expected)
  assert.deepEqual(aware, { ok: true, message: { type: 'os-optics.ready', instanceId: 'i', page: undefined, capabilities: ['context'] } })
  const sel = acceptViewerMessage({ source: frame, origin, data: { type: 'os-optics.selection', v: 1, instance_id: 'i', page: 'classic', stream: 'main', node_id: 'n-0007' } }, expected)
  assert.deepEqual(sel, { ok: true, message: { type: 'os-optics.selection', instanceId: 'i', nodeId: 'n-0007', contextId: undefined, detail: { page: 'classic', stream: 'main' } } })
  // The Kit's live page: no node, an attempt and a case (null members are absent).
  const live = acceptViewerMessage({ source: frame, origin, data: { type: 'os-optics.selection', v: 1, instance_id: 'i', page: 'live', auto: true, case: 'c1', attempt: null } }, expected)
  assert.deepEqual(live, { ok: true, message: { type: 'os-optics.selection', instanceId: 'i', nodeId: null, contextId: undefined, detail: { page: 'live', case: 'c1', auto: true } } })
  assert.equal(selectionLabel(null, { case: 'c1', attempt: 'c1/a2' }), 'c1/a2')
  assert.equal(selectionLabel('n-1', { attempt: 'x' }), 'n-1')
  assert.equal(selectionLabel(null, {}), null)
})

test('rejects other windows, other origins, opaque null origins, other versions and bad payloads', () => {
  const data = { type: 'os-optics.selection', v: 1, instance_id: 'i', node_id: 'x' }
  const reason = (r: ReturnType<typeof acceptViewerMessage>) => (r.ok ? 'accepted' : r.reason)
  const of = (d: unknown, o = origin) => reason(acceptViewerMessage({ source: frame, origin: o, data: d }, expected))
  assert.equal(reason(acceptViewerMessage({ source: {}, origin, data }, expected)), 'wrong-source')
  assert.equal(of(data, 'http://127.0.0.1:1'), 'wrong-origin')
  assert.equal(of(data, 'http://localhost:43123'), 'wrong-origin')
  assert.equal(of(data, 'null'), 'opaque-origin')
  assert.equal(of('os-optics.ready'), 'not-object')
  assert.equal(of({ type: 'os-optics.navigate', v: 1, url: 'http://x' }), 'unknown-type')
  assert.equal(of({ type: 'os-optics.auth.challenge', v: 1, nonce: 'N'.repeat(43), instance_id: 'i' }), 'unknown-type')
  assert.equal(of({ ...data, v: undefined }), 'bad-version')
  assert.equal(of({ ...data, v: 2 }), 'bad-version')
  assert.equal(of({ ...data, instance_id: undefined }), 'bad-field')
  assert.equal(of({ ...data, instance_id: '../x' }), 'bad-field')
  assert.equal(of({ ...data, node_id: '<script>' }), 'bad-field')
  assert.equal(of({ ...data, case: 'x'.repeat(301) }), 'bad-field')
  assert.equal(of({ ...data, auto: 'yes' }), 'bad-field')
  assert.equal(of({ type: 'os-optics.auth.proof', v: 1, instance_id: 'i', nonce: 'short', proof: 'P'.repeat(43) }), 'bad-field')
  assert.equal(of({ type: 'os-optics.auth.proof', v: 1, instance_id: 'i', nonce: 'N'.repeat(43), proof: 'P'.repeat(44) }), 'bad-field')
  assert.equal(of({ type: 'os-optics.auth.proof', v: 1, instance_id: 'i', nonce: 'N'.repeat(43), proof: 'P/'.repeat(21) + 'P' }), 'bad-field')
  assert.equal(of({ type: 'os-optics.ready', v: 1, instance_id: 'i', pad: 'x'.repeat(5000) }), 'too-large')
  assert.equal(of({ type: 'os-optics.ready', v: 1, instance_id: 'i', capabilities: 'context' }), 'bad-field')
  assert.equal(of({ type: 'os-optics.ready', v: 1, instance_id: 'i', capabilities: [{ context: true }] }), 'bad-field')
  assert.equal(reason(acceptViewerMessage({ source: frame, origin, data }, { window: null, origin })), 'no-frame')
})

test('the 4 KiB cap counts UTF-8 bytes, not UTF-16 code units', () => {
  const of = (d: unknown) => { const r = acceptViewerMessage({ source: frame, origin, data: d }, expected); return r.ok ? 'accepted' : r.reason }
  const base = JSON.stringify({ type: 'os-optics.ready', v: 1, instance_id: 'i', pad: '' }).length
  assert.equal(of({ type: 'os-optics.ready', v: 1, instance_id: 'i', pad: 'x'.repeat(4096 - base) }), 'accepted', 'exactly 4096 bytes')
  assert.equal(of({ type: 'os-optics.ready', v: 1, instance_id: 'i', pad: 'x'.repeat(4097 - base) }), 'too-large')
  // 2100 two-byte characters: about 2150 UTF-16 units, but over 4200 bytes.
  assert.equal(of({ type: 'os-optics.ready', v: 1, instance_id: 'i', pad: '\u00e9'.repeat(2100) }), 'too-large')
  // Astral characters: 2 units, 4 bytes each.
  assert.equal(of({ type: 'os-optics.ready', v: 1, instance_id: 'i', pad: '\u{1F600}'.repeat(1100) }), 'too-large')
})

test('select messages carry only a valid node id and the focus context', () => {
  assert.deepEqual(selectMessage('n-1'), { type: 'os-optics.select', v: 1, node_id: 'n-1' })
  assert.deepEqual(selectMessage('n-1', { branch: 'feat', context: '/w/repo' }), { type: 'os-optics.select', v: 1, node_id: 'n-1', branch: 'feat', context: '/w/repo' })
  assert.deepEqual(selectMessage(undefined, { context: '/w/repo' }), { type: 'os-optics.select', v: 1, context: '/w/repo' })
  assert.deepEqual(selectMessage(undefined, { branch: 'b', context: 'x'.repeat(301) }), { type: 'os-optics.select', v: 1, branch: 'b' }, 'an over-long context is left out')
  assert.equal(selectMessage(undefined, {}), undefined)
  assert.equal(selectMessage('javascript:alert(1)//<x>'), undefined)
})

test('select messages name the focused conversation and its lineage within bounds (C2 scope)', () => {
  assert.deepEqual(selectMessage(undefined, { context: '/w', session: 's-b' }), { type: 'os-optics.select', v: 1, context: '/w', session: 's-b' })
  assert.deepEqual(selectMessage(undefined, { session: 's-b' }), { type: 'os-optics.select', v: 1, session: 's-b' }, 'a session alone is a select')
  // The lineage: valid ids only, without the session itself or repeats, at most LINEAGE_MAX, and only with a session.
  const many = Array.from({ length: 12 }, (_, i) => `s-${i}`)
  const built = selectMessage(undefined, { session: 's-b', lineage: ['s-b', 's-a', 's-a', '', 'x'.repeat(301), ...many] })
  assert.deepEqual(built?.lineage, ['s-a', ...many.slice(0, LINEAGE_MAX - 1)])
  assert.equal(selectMessage(undefined, { context: '/w', lineage: ['s-a'] })?.lineage, undefined)
  assert.equal(selectMessage(undefined, { session: 'x'.repeat(301) }), undefined, 'an over-long session is left out')
  assert.equal(selectMessage(undefined, { session: '' }), undefined)
})

test('a helper Session shows the design of the conversation that started it; other Sessions are their own', () => {
  const byId = {
    root: {},
    helper: { parentId: 'root', origin: 'subagent' },
    nested: { parentId: 'helper', origin: 'subagent' },
    rewound: { parentId: 'root', origin: 'rewind' },
    rhelper: { parentId: 'rewound', origin: 'subagent' },
    side: { parentId: 'root', origin: 'side' },
    orphan: { parentId: 'gone', origin: 'subagent' },
    loop: { parentId: 'loop2', origin: 'subagent' },
    loop2: { parentId: 'loop', origin: 'subagent' },
  }
  assert.equal(liveConversation('root', byId), 'root')
  assert.equal(liveConversation('helper', byId), 'root')
  assert.equal(liveConversation('nested', byId), 'root')
  assert.equal(liveConversation('rhelper', byId), 'rewound', 'a helper of a rewind child rolls up to that child')
  assert.equal(liveConversation('rewound', byId), 'rewound')
  assert.equal(liveConversation('side', byId), 'side')
  assert.equal(liveConversation('orphan', byId), 'gone', 'a parent missing from the store still names the conversation')
  assert.equal(liveConversation('loop', byId), 'loop2')
  assert.equal(liveConversation('unknown', byId), 'unknown')
})

test('a rewind child takes its sources\' conversation as lineage; a subagent or side child is its own (C2 scope)', () => {
  const byId = {
    r3: { parentId: 'r2', origin: 'rewind' },
    r2: { parentId: 'r1', origin: 'rewind' },
    r1: { parentId: 'root', origin: 'rewind' },
    root: {},
    helper: { parentId: 'root', origin: 'subagent' },
    side: { parentId: 'root', origin: 'side' },
    orphan: { parentId: 'gone', origin: 'rewind' },
    loop: { parentId: 'loop2', origin: 'rewind' },
    loop2: { parentId: 'loop', origin: 'rewind' },
    imported: { parentId: 'older' },
    older: { parentId: 'oldest' },
    rewoundImport: { parentId: 'imported', origin: 'rewind' },
  }
  assert.deepEqual(rewindLineage('r3', byId), ['r2', 'r1', 'root'])
  assert.deepEqual(rewindLineage('root', byId), [])
  assert.deepEqual(rewindLineage('helper', byId), [])
  assert.deepEqual(rewindLineage('side', byId), [])
  assert.deepEqual(rewindLineage('orphan', byId), ['gone'], 'a source missing from the store still counts')
  assert.deepEqual(rewindLineage('loop', byId), ['loop2'])
  assert.deepEqual(rewindLineage('unknown', byId), [])
  // An import continues a conversation under a new id (a parent, no origin): its earlier runs stay its own.
  assert.deepEqual(rewindLineage('rewoundImport', byId), ['imported', 'older', 'oldest'])
  const chain: Record<string, { parentId: string; origin: string }> = {}
  for (let i = 0; i < 20; i++) chain[`c${i}`] = { parentId: `c${i + 1}`, origin: 'rewind' }
  assert.equal(rewindLineage('c0', chain).length, LINEAGE_MAX)
})

test('a Live page selection echoes its scope; an unknown scope is ignored, not refused', () => {
  const of = (scope: unknown) => acceptViewerMessage({ source: frame, origin, data: { type: 'os-optics.selection', v: 1, instance_id: 'i', page: 'live', scope } }, expected)
  for (const state of SCOPE_STATES) {
    const r = of(state)
    assert.equal(r.ok && r.message.type === 'os-optics.selection' ? r.message.detail.scope : 'refused', state)
  }
  const later = of('shared')
  assert.equal(later.ok, true)
  assert.equal(later.ok && later.message.type === 'os-optics.selection' ? later.message.detail.scope : 'refused', undefined)
})

test('insets describe the covered part of the viewer frame', () => {
  const f = { left: 0, top: 0, right: 1000, bottom: 800 }
  assert.deepEqual(computeInsets('docked', f, { left: 0, top: 0, right: 400, bottom: 800 }), { left: 0, top: 0, right: 0, bottom: 0 })
  assert.deepEqual(computeInsets('floating', f, { left: 20, top: 20, right: 440, bottom: 600 }), { left: 440, top: 0, right: 0, bottom: 0 })
  assert.deepEqual(computeInsets('floating', f, { left: 600, top: 20, right: 980, bottom: 600 }), { left: 0, top: 0, right: 400, bottom: 0 })
  assert.deepEqual(computeInsets('minimized', f, { left: 12, top: 750, right: 260, bottom: 788 }), { left: 0, top: 0, right: 0, bottom: 50 })
  assert.deepEqual(computeInsets('floating', f, { left: 1100, top: 0, right: 1300, bottom: 100 }), { left: 0, top: 0, right: 0, bottom: 0 })
})

test('the host locale maps to the Viewer locale: any zh variant is zh-CN, everything else en', () => {
  for (const zh of ['zh', 'zh-CN', 'zh-TW', 'zh-Hans', 'ZH', ' zh-hk']) assert.equal(viewerLocale(zh), 'zh-CN', zh)
  for (const other of ['en', 'en-US', 'fr', 'ja', 'de', '', 'x-zh', undefined]) assert.equal(viewerLocale(other), 'en', String(other))
})

test('os-optics.locale is outbound only: a Viewer posting it is refused as an unknown type', () => {
  const r = acceptViewerMessage({ source: frame, origin, data: { type: 'os-optics.locale', v: 1, instance_id: 'i', locale: 'zh-CN' } }, expected)
  assert.deepEqual(r, { ok: false, reason: 'unknown-type' })
})

test('C9: ready carries the example its show opens; a malformed one is dropped, not the ready', () => {
  const ready = (example: unknown) => acceptViewerMessage({ source: frame, origin, data: { type: 'os-optics.ready', v: 1, instance_id: 'i', capabilities: ['examples'], example } }, expected)
  const ok = ready({ name: 'ideal-lens-focus', title: 'Gaussian focus of an ideal thin lens', title_zh: '理想薄透镜的高斯聚焦' })
  assert.ok(ok.ok && ok.message.type === 'os-optics.ready')
  assert.deepEqual(ok.ok && ok.message.type === 'os-optics.ready' ? ok.message.example : null,
    { name: 'ideal-lens-focus', title: 'Gaussian focus of an ideal thin lens', titleZh: '理想薄透镜的高斯聚焦' })
  // No zh title: the title stands for both.
  assert.deepEqual(parseExample({ name: 'a', title: 'A' }), { name: 'a', title: 'A', titleZh: 'A' })
  for (const bad of [null, 'x', [], { name: 'A B', title: 't' }, { name: '../x', title: 't' }, { name: 'a' }, { name: 'a', title: '  ' }, { name: 'a', title: 'x'.repeat(100_000) }]) {
    assert.equal(parseExample(bad), undefined, JSON.stringify(bad).slice(0, 60))
  }
  const dropped = ready({ name: 'A B', title: 't' })
  assert.ok(dropped.ok, 'the ready itself is accepted')
  assert.equal(dropped.ok && dropped.message.type === 'os-optics.ready' ? dropped.message.example : 'x', undefined)
})

test('C8: a download message is checked field by field, and may exceed the size of every other message', () => {
  const reason = (d: Record<string, unknown>) => {
    const r = acceptViewerMessage({ source: frame, origin, data: { type: 'os-optics.download', v: 1, instance_id: 'i', ...d } }, expected)
    return r.ok ? 'accepted' : r.reason
  }
  const b64 = (n: number) => Buffer.alloc(n, 7).toString('base64')
  const big = b64(VIEWER_MESSAGE_MAX_BYTES * 4)
  const ok = acceptViewerMessage({ source: frame, origin, data: { type: 'os-optics.download', v: 1, instance_id: 'i', filename: 'Spot diagram.png', mime: 'image/png', data: big } }, expected)
  assert.deepEqual(ok, { ok: true, message: { type: 'os-optics.download', instanceId: 'i', file: { filename: 'Spot diagram.png', mime: 'image/png', data: big } } })
  for (const [ext, mime] of [['csv', 'text/csv'], ['json', 'application/json'], ['txt', 'text/plain'], ['PNG', 'image/png'], ['zip', 'application/zip']] as const) {
    assert.equal(reason({ filename: `f.${ext}`, mime, data: b64(3) }), 'accepted', ext)
  }
  // From another origin or window: the same checks as every message.
  assert.equal(acceptViewerMessage({ source: frame, origin: 'http://127.0.0.1:1', data: { type: 'os-optics.download', v: 1, filename: 'a.png', mime: 'image/png', data: b64(3) } }, expected).ok, false)
  assert.equal(acceptViewerMessage({ source: {}, origin, data: { type: 'os-optics.download', v: 1, filename: 'a.png', mime: 'image/png', data: b64(3) } }, expected).ok, false)
  const refused: Record<string, unknown>[] = [
    { filename: 'a.html', mime: 'text/html', data: b64(3) },
    { filename: 'a.png', mime: 'text/plain', data: b64(3) },
    { filename: 'a.exe', mime: 'image/png', data: b64(3) },
    { filename: 'png', mime: 'image/png', data: b64(3) },
    { filename: '.png', mime: 'image/png', data: b64(3) },
    { filename: '../a.png', mime: 'image/png', data: b64(3) },
    { filename: 'a\\b.png', mime: 'image/png', data: b64(3) },
    { filename: `${'x'.repeat(120)}.png`, mime: 'image/png', data: b64(3) },
    { filename: 'a.png', mime: 'image/png', data: '' },
    { filename: 'a.png', mime: 'image/png', data: 'abc' },
    { filename: 'a.png', mime: 'image/png', data: 'ab!=' },
    { filename: 'a.png', mime: 'image/png', data: b64(3), extra: 1 },
    { filename: 'a.png', mime: 'image/png', data: b64(3), v: 2 },
    { filename: 'a.png', mime: 'image/png', data: b64(3), instance_id: 7 },
  ]
  for (const d of refused) assert.notEqual(reason(d), 'accepted', JSON.stringify(d).slice(0, 80))
  // Size: the decoded bytes, at most DOWNLOAD_MAX_BYTES.
  assert.equal(reason({ filename: 'a.txt', mime: 'text/plain', data: 'A'.repeat(Math.ceil((DOWNLOAD_MAX_BYTES + 1) / 3) * 4) }), 'too-large')
})

test('design scope (round 8): a design-scoped select names the design (or null) and the scope; an earlier Viewer gets neither', () => {
  const base = { context: '/w', session: 'S' }
  // An earlier Viewer: exactly the earlier message, whatever the workbench knows about the design.
  assert.deepEqual(selectMessage(undefined, { ...base, design: 'd-0123456789ab', scope: 'workspace' }),
    { type: 'os-optics.select', v: 1, context: '/w', session: 'S' })
  assert.deepEqual(selectMessage(undefined, { ...base, designScope: false, design: 'd-0123456789ab' }),
    { type: 'os-optics.select', v: 1, context: '/w', session: 'S' })
  // Bound: the design and the default scope `design`; the user's browse choice wins.
  assert.deepEqual(selectMessage(undefined, { ...base, designScope: true, design: 'd-0123456789ab' }),
    { type: 'os-optics.select', v: 1, context: '/w', session: 'S', design: 'd-0123456789ab', scope: 'design' })
  assert.deepEqual(selectMessage(undefined, { ...base, designScope: true, design: 'd-0123456789ab', scope: 'workspace' }),
    { type: 'os-optics.select', v: 1, context: '/w', session: 'S', design: 'd-0123456789ab', scope: 'workspace' })
  assert.deepEqual(selectMessage(undefined, { ...base, designScope: true, design: 'd-0123456789ab', scope: 'conversation' }),
    { type: 'os-optics.select', v: 1, context: '/w', session: 'S', design: 'd-0123456789ab', scope: 'conversation' })
  // Unbound (or an id outside the grammar): design null, scope `conversation` (never `design` without one).
  for (const design of [undefined, 'D-UPPER', '../x', '']) {
    assert.deepEqual(selectMessage(undefined, { ...base, designScope: true, design, scope: 'design' }),
      { type: 'os-optics.select', v: 1, context: '/w', session: 'S', design: null, scope: 'conversation' }, String(design))
  }
  assert.deepEqual(selectMessage(undefined, { ...base, designScope: true, scope: 'workspace' }),
    { type: 'os-optics.select', v: 1, context: '/w', session: 'S', design: null, scope: 'workspace' })
  assert.equal(selectScope(undefined, undefined), 'conversation')
  assert.equal(selectScope('d-1', undefined), 'design')
  assert.deepEqual([...VIEWER_SCOPES], ['design', 'conversation', 'workspace'])
  assert.equal(DESIGN_SCOPE_CAPABILITY, 'design-scope')
})
