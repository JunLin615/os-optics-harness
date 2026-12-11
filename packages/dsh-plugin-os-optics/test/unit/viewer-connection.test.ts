import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ViewerConnection, type EndpointRead } from '../../src/client/viewer-connection.ts'

function endpointText(port: number, instance: string): string {
  return JSON.stringify({ url: `http://127.0.0.1:${port}/`, instance_id: instance, embed: true })
}

function harness() {
  let file: EndpointRead = { kind: 'missing' }
  let alive = true
  let clock = 0
  const posted: unknown[] = []
  const frame = { postMessage: (data: unknown, target: string) => { posted.push({ data, target }) } }
  const connection = new ViewerConnection({
    readEndpoint: async () => file,
    probe: async () => alive,
    now: () => clock,
    pollMs: 1_000_000,
    readyTimeoutMs: 5000,
  })
  return {
    connection, frame, posted,
    setFile: (next: EndpointRead) => { file = next },
    setAlive: (next: boolean) => { alive = next },
    advance: (ms: number) => { clock += ms },
  }
}

test('walks no-endpoint → connecting → connected → disconnected → connecting → connected', async () => {
  const h = harness()
  const c = h.connection
  await c.pollNow()
  assert.equal(c.snapshot.getSnapshot().state, 'no-endpoint')

  h.setFile({ kind: 'ok', text: endpointText(43123, 'a') })
  await c.pollNow()
  const s1 = c.snapshot.getSnapshot()
  assert.equal(s1.state, 'connecting')
  assert.equal(s1.endpoint?.origin, 'http://127.0.0.1:43123')
  c.attachFrame(h.frame)
  assert.equal(c.handleMessage({ source: h.frame, origin: 'http://127.0.0.1:43123', data: { type: 'os-optics.ready', instance_id: 'a' } }), true)
  assert.equal(c.snapshot.getSnapshot().state, 'connected')

  assert.equal(c.post({ type: 'os-optics.theme', scheme: 'dark' }), true)
  assert.deepEqual(h.posted.at(-1), { data: { type: 'os-optics.theme', scheme: 'dark' }, target: 'http://127.0.0.1:43123' })

  h.setAlive(false)
  await c.pollNow()
  assert.equal(c.snapshot.getSnapshot().state, 'disconnected')
  assert.equal(c.post({ type: 'os-optics.theme', scheme: 'dark' }), false)

  const keyBefore = c.snapshot.getSnapshot().frameKey
  h.setAlive(true)
  await c.pollNow()
  const s2 = c.snapshot.getSnapshot()
  assert.equal(s2.state, 'connecting')
  assert.equal(s2.frameKey, keyBefore + 1, 'recovery reloads the frame')
  c.handleMessage({ source: h.frame, origin: 'http://127.0.0.1:43123', data: { type: 'os-optics.ready' } })
  assert.equal(c.snapshot.getSnapshot().state, 'connected')
  assert.deepEqual(c.snapshot.getSnapshot().history.map(e => e.state),
    ['no-endpoint', 'connecting', 'connected', 'disconnected', 'connecting', 'connected'])
  c.dispose()
})

test('a restarted viewer on a new port reloads; a refused endpoint is shown, not framed', async () => {
  const h = harness()
  const c = h.connection
  h.setFile({ kind: 'ok', text: endpointText(43123, 'a') })
  await c.pollNow()
  c.attachFrame(h.frame)
  c.handleMessage({ source: h.frame, origin: 'http://127.0.0.1:43123', data: { type: 'os-optics.ready' } })
  h.setFile({ kind: 'ok', text: endpointText(50001, 'b') })
  await c.pollNow()
  const s = c.snapshot.getSnapshot()
  assert.equal(s.state, 'connecting')
  assert.equal(s.endpoint?.port, 50001)
  // The old origin is no longer trusted.
  assert.equal(c.handleMessage({ source: h.frame, origin: 'http://127.0.0.1:43123', data: { type: 'os-optics.ready' } }), false)
  assert.equal(c.snapshot.getSnapshot().rejected['wrong-origin'], 1)

  h.setFile({ kind: 'ok', text: JSON.stringify({ url: 'http://198.51.100.7:8080/' }) })
  await c.pollNow()
  const refused = c.snapshot.getSnapshot()
  assert.equal(refused.state, 'refused')
  assert.equal(refused.endpoint, undefined)
  assert.equal(refused.refusal?.reason, 'not-loopback')
  c.dispose()
})

test('a silent viewer is reloaded after the ready timeout', async () => {
  const h = harness()
  const c = h.connection
  h.setFile({ kind: 'ok', text: endpointText(43123, 'a') })
  await c.pollNow()
  const k = c.snapshot.getSnapshot().frameKey
  h.advance(6000)
  await c.pollNow()
  assert.equal(c.snapshot.getSnapshot().frameKey, k + 1)
  c.dispose()
})

test('without a session there is nothing to read', async () => {
  const c = new ViewerConnection({ readEndpoint: undefined, probe: async () => true })
  c.start()
  await c.pollNow()
  assert.equal(c.snapshot.getSnapshot().state, 'no-session')
  c.dispose()
})
