import { test } from 'node:test'
import assert from 'node:assert/strict'
import { acceptViewerMessage, computeInsets, selectionLabel, selectMessage, viewerLocale } from '../../src/client/viewer-protocol.ts'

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
