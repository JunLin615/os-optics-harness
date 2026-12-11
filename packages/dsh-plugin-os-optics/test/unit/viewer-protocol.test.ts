import { test } from 'node:test'
import assert from 'node:assert/strict'
import { acceptViewerMessage, computeInsets, selectMessage } from '../../src/client/viewer-protocol.ts'

const frame = { name: 'viewer-window' }
const origin = 'http://127.0.0.1:43123'
const expected = { window: frame, origin }

test('accepts ready and selection only from the framed window at the endpoint origin', () => {
  const ready = acceptViewerMessage({ source: frame, origin, data: { type: 'os-optics.ready', protocol: 1, instance_id: 'i' } }, expected)
  assert.deepEqual(ready, { ok: true, message: { type: 'os-optics.ready', instanceId: 'i', protocol: 1, capabilities: [] } })
  const aware = acceptViewerMessage({ source: frame, origin, data: { type: 'os-optics.ready', protocol: 1, capabilities: ['context'] } }, expected)
  assert.deepEqual(aware, { ok: true, message: { type: 'os-optics.ready', instanceId: undefined, protocol: 1, capabilities: ['context'] } })
  const sel = acceptViewerMessage({ source: frame, origin, data: { type: 'os-optics.selection', node_id: 'n-0007' } }, expected)
  assert.deepEqual(sel, { ok: true, message: { type: 'os-optics.selection', nodeId: 'n-0007', contextId: undefined } })
})

test('rejects other windows, other origins, sandboxed null origins and bad payloads', () => {
  const data = { type: 'os-optics.selection', node_id: 'x' }
  const reason = (r: ReturnType<typeof acceptViewerMessage>) => (r.ok ? 'accepted' : r.reason)
  assert.equal(reason(acceptViewerMessage({ source: {}, origin, data }, expected)), 'wrong-source')
  assert.equal(reason(acceptViewerMessage({ source: frame, origin: 'http://127.0.0.1:1', data }, expected)), 'wrong-origin')
  assert.equal(reason(acceptViewerMessage({ source: frame, origin: 'http://localhost:43123', data }, expected)), 'wrong-origin')
  assert.equal(reason(acceptViewerMessage({ source: frame, origin: 'null', data }, expected)), 'wrong-origin')
  assert.equal(reason(acceptViewerMessage({ source: frame, origin, data: 'os-optics.ready' }, expected)), 'not-object')
  assert.equal(reason(acceptViewerMessage({ source: frame, origin, data: { type: 'os-optics.navigate', url: 'http://x' } }, expected)), 'unknown-type')
  assert.equal(reason(acceptViewerMessage({ source: frame, origin, data: { type: 'os-optics.selection', node_id: '<script>' } }, expected)), 'bad-field')
  assert.equal(reason(acceptViewerMessage({ source: frame, origin, data: { type: 'os-optics.ready', pad: 'x'.repeat(5000) } }, expected)), 'too-large')
  assert.equal(reason(acceptViewerMessage({ source: frame, origin, data: { type: 'os-optics.ready', capabilities: 'context' } }, expected)), 'bad-field')
  assert.equal(reason(acceptViewerMessage({ source: frame, origin, data: { type: 'os-optics.ready', capabilities: [{ context: true }] } }, expected)), 'bad-field')
  assert.equal(reason(acceptViewerMessage({ source: frame, origin, data }, { window: null, origin })), 'no-frame')
})

test('select messages carry only valid node ids', () => {
  assert.deepEqual(selectMessage('n-1'), { type: 'os-optics.select', node_id: 'n-1' })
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
