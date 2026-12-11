import { test } from 'node:test'
import assert from 'node:assert/strict'
import { checkViewerUrl, parseViewerEndpoint, sameViewer } from '../../src/client/viewer-endpoint.ts'

const doc = (overrides: Record<string, unknown>) => JSON.stringify({
  url: 'http://127.0.0.1:43123/', pid: 4242, instance_id: 'inst-a', kit_version: '0.0.0-fixture',
  tree_root: '/w/.os-optics', channel: 'fixture', embed: true, started_at: '2026-12-11T00:00:00Z', ...overrides,
})

test('accepts the three loopback host forms with an explicit port', () => {
  for (const [url, origin] of [
    ['http://127.0.0.1:43123/', 'http://127.0.0.1:43123'],
    ['http://localhost:8080/?tree=1', 'http://localhost:8080'],
    ['http://[::1]:9000/live', 'http://[::1]:9000'],
    ['HTTP://LOCALHOST:8080/', 'http://localhost:8080'],
    ['http://127.0.0.1:80/', 'http://127.0.0.1'], // the serialized origin omits the default port, as MessageEvent.origin does,
  ] as const) {
    const r = checkViewerUrl(url)
    assert.equal(r.ok, true, url)
    if (r.ok) assert.equal(r.origin, origin, url)
  }
})

test('refuses non-loopback, implicit ports, other schemes and disguised loopback', () => {
  const cases: [string, string][] = [
    ['http://127.0.0.1/', 'no-explicit-port'],
    ['http://localhost/', 'no-explicit-port'],
    ['https://127.0.0.1:443/', 'not-http'],
    ['ws://127.0.0.1:9000/', 'not-http'],
    ['file:///etc/passwd', 'not-http'],
    ['javascript:alert(1)', 'not-http'],
    ['http://example.com:8080/', 'not-loopback'],
    ['http://0.0.0.0:8080/', 'not-loopback'],
    ['http://127.1:8080/', 'not-loopback'],
    ['http://2130706433:8080/', 'not-loopback'],
    ['http://0x7f.0.0.1:8080/', 'not-loopback'],
    ['http://localhost.example:8080/', 'not-loopback'],
    ['http://127.0.0.1.nip.io:8080/', 'not-loopback'],
    ['http://user:pw@127.0.0.1:8080/', 'credentials-in-url'],
    ['http://127.0.0.1:0/', 'bad-port'],
    ['http://127.0.0.1:65536/', 'bad-url'],
    [' http://127.0.0.1:8080/', 'bad-url'],
    ['not a url', 'bad-url'],
  ]
  for (const [url, reason] of cases) {
    const r = checkViewerUrl(url)
    assert.equal(r.ok, false, url)
    if (!r.ok) assert.equal(r.reason, reason, url)
  }
})

test('parses the viewer.json fixture shape and ignores unknown fields', () => {
  const r = parseViewerEndpoint(doc({ future_field: { nested: true } }))
  assert.equal(r.ok, true)
  if (!r.ok) return
  assert.equal(r.endpoint.origin, 'http://127.0.0.1:43123')
  assert.equal(r.endpoint.instanceId, 'inst-a')
  assert.equal(r.endpoint.pid, 4242)
  assert.equal(r.endpoint.kitVersion, '0.0.0-fixture')
})

test('refuses malformed, non-embeddable and oversized endpoint files', () => {
  assert.deepEqual(parseViewerEndpoint('{'), { ok: false, reason: 'not-json' })
  assert.deepEqual(parseViewerEndpoint('[]'), { ok: false, reason: 'not-object' })
  assert.deepEqual(parseViewerEndpoint('{}'), { ok: false, reason: 'missing-url' })
  assert.deepEqual(parseViewerEndpoint(doc({ embed: false })), { ok: false, reason: 'not-embeddable' })
  assert.equal(parseViewerEndpoint('x'.repeat(20000)).ok, false)
  const bad = parseViewerEndpoint(doc({ url: 'http://evil.example:80/' }))
  assert.equal(bad.ok, false)
  if (!bad.ok) assert.equal(bad.reason, 'not-loopback')
})

test('a new instance or URL is a different viewer', () => {
  const a = parseViewerEndpoint(doc({}))
  const b = parseViewerEndpoint(doc({ instance_id: 'inst-b' }))
  const c = parseViewerEndpoint(doc({ url: 'http://localhost:43123/' }))
  assert.ok(a.ok && b.ok && c.ok)
  if (!(a.ok && b.ok && c.ok)) return
  assert.equal(sameViewer(a.endpoint, a.endpoint), true)
  assert.equal(sameViewer(a.endpoint, b.endpoint), false)
  assert.equal(sameViewer(a.endpoint, c.endpoint), false)
  assert.equal(sameViewer(undefined, a.endpoint), false)
})

test('an [::1] Viewer is framed at the same port, path and query under localhost; other forms are framed as written', () => {
  const v6 = parseViewerEndpoint(JSON.stringify({ url: 'http://[::1]:9000/live?x=1', instance_id: 'i' }))
  assert.ok(v6.ok)
  assert.equal(v6.endpoint.url, 'http://[::1]:9000/live?x=1')
  assert.equal(v6.endpoint.origin, 'http://[::1]:9000')
  assert.equal(v6.endpoint.frameUrl, 'http://localhost:9000/live?x=1')
  assert.equal(v6.endpoint.frameOrigin, 'http://localhost:9000')
  assert.equal(v6.endpoint.aliased, true)
  for (const url of ['http://127.0.0.1:9000/a', 'http://localhost:9000/a']) {
    const r = parseViewerEndpoint(JSON.stringify({ url }))
    assert.ok(r.ok)
    assert.equal(r.endpoint.frameUrl, url)
    assert.equal(r.endpoint.frameOrigin, new URL(url).origin)
    assert.equal(r.endpoint.aliased, false)
  }
})
