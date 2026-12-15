import { test } from 'node:test'
import assert from 'node:assert/strict'
import { checkViewerUrl, parseViewerEndpoint, publicEndpoint, sameViewer, VIEWER_ENDPOINT_PATH, viewerEndpointPath } from '../../src/client/viewer-endpoint.ts'

const SECRET = Buffer.alloc(32, 7).toString('base64url')
const doc = (overrides: Record<string, unknown>) => JSON.stringify({
  url: 'http://127.0.0.1:43123/', pid: 4242, instance_id: 'inst-a', secret: SECRET, kit_version: '0.0.0-fixture',
  tree_root: '/w/.os-optics', channel: 'fixture', embed: true, started_at: '2026-12-11T00:00:00Z', ...overrides,
})
/** The descriptor the Kit writes (os_optics_kit.viewer.endpoint.build_descriptor, schema_version 1). */
const kit = (overrides: Record<string, unknown> = {}) => JSON.stringify({
  schema: 'os-optics-kit.viewer-endpoint', schema_version: 1,
  url: 'http://127.0.0.1:43123/', origin: 'http://127.0.0.1:43123', host: '127.0.0.1', port: 43123,
  pid: 4242, instance_id: '0123456789abcdef0123456789abcdef', kit_version: '1.2.3', workspace: '/w', tree_root: null, channel: null,
  input: { kind: 'workspace' }, embed: { enabled: true, parent_origins: ['dsh-app:'] }, started_at: '2026-12-11T00:00:00Z',
  secret: SECRET, ...overrides,
})

test('accepts only the literal 127.0.0.1 host with an explicit port (the v1 endpoint form)', () => {
  for (const [url, origin] of [
    ['http://127.0.0.1:43123/', 'http://127.0.0.1:43123'],
    ['http://127.0.0.1:8080/?tree=1', 'http://127.0.0.1:8080'],
    ['HTTP://127.0.0.1:9000/live', 'http://127.0.0.1:9000'],
  ] as const) {
    const r = checkViewerUrl(url)
    assert.equal(r.ok, true, url)
    if (r.ok) assert.equal(r.origin, origin, url)
  }
})

test('refuses localhost and IPv6 loopback whatever their spelling or port', () => {
  for (const url of [
    'http://localhost:8080/', 'HTTP://LOCALHOST:8080/', 'http://LocalHost:43123/x', 'http://localhost./', 'http://localhost/',
    'http://localhost:80/', 'http://[::1]:9000/live', 'http://[::1]/', 'http://[0:0:0:0:0:0:0:1]:9000/', 'http://[::0001]:9000/',
    'http://[::ffff:127.0.0.1]:9000/', 'http://[::1]:0/', 'http://viewer.localhost:9000/',
  ]) {
    const r = checkViewerUrl(url)
    assert.equal(r.ok, false, url)
    if (!r.ok) assert.ok(r.reason === 'unsupported-host' || r.reason === 'not-loopback', `${url}: ${r.reason}`)
  }
  // The plain spellings carry their own reason, so the refusal says why.
  for (const url of ['http://localhost:8080/', 'HTTP://LOCALHOST:8080/', 'http://localhost/', 'http://localhost.:8080/', 'http://LOCALHOST./',
    'http://viewer.localhost:9000/', 'http://[::1]:9000/', 'http://[0:0:0:0:0:0:0:1]:9000/']) {
    const r = checkViewerUrl(url)
    assert.equal(!r.ok && r.reason, 'unsupported-host', url)
  }
})

test('refuses non-loopback, implicit ports, other schemes and disguised loopback', () => {
  const cases: [string, string][] = [
    ['http://127.0.0.1/', 'no-explicit-port'],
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
    // Default ports: `:80` serializes to a port-less origin whose CSP source also admits https on 443.
    ['http://127.0.0.1:80/', 'bad-port'],
    ['http://127.0.0.1:080/', 'bad-port'],
    ['http://127.0.0.1:00080/', 'bad-port'],
    ['http://127.0.0.1:443/', 'bad-port'],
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
  assert.equal(r.endpoint.form, 'fixture')
})

test('accepts the Kit v1 descriptor and only its canonical form', () => {
  const r = parseViewerEndpoint(kit())
  assert.equal(r.ok, true)
  if (!r.ok) return
  assert.equal(r.endpoint.form, 'kit-v1')
  assert.equal(r.endpoint.url, 'http://127.0.0.1:43123/')
  assert.equal(r.endpoint.instanceId, '0123456789abcdef0123456789abcdef')
  assert.equal(r.endpoint.workspace, '/w')
  const reason = (text: string) => { const x = parseViewerEndpoint(text); return x.ok ? 'ok' : x.reason }
  assert.equal(reason(kit({ url: 'http://127.0.0.1:43123/live' })), 'not-canonical')
  assert.equal(reason(kit({ url: 'http://127.0.0.1:43123/?x=1' })), 'not-canonical')
  assert.equal(reason(kit({ url: 'HTTP://127.0.0.1:43123/' })), 'not-canonical')
  assert.equal(reason(kit({ origin: 'http://127.0.0.1:43124' })), 'not-canonical')
  assert.equal(reason(kit({ port: 43124 })), 'not-canonical')
  assert.equal(reason(kit({ host: 'localhost' })), 'not-canonical')
  assert.equal(reason(kit({ url: 'http://localhost:43123/', origin: 'http://localhost:43123', host: 'localhost' })), 'unsupported-host')
  assert.equal(reason(kit({ schema_version: 2 })), 'unsupported-schema')
  assert.equal(reason(kit({ schema: 'something-else' })), 'unsupported-schema')
  assert.equal(reason(kit({ embed: { enabled: false } })), 'not-embeddable')
  assert.equal(reason(kit({ instance_id: undefined })), 'missing-instance')
  assert.equal(reason(kit({ instance_id: 'has space' })), 'missing-instance')
  assert.equal(reason(kit({ secret: undefined })), 'no-secret')
  assert.equal(reason(kit({ secret: Buffer.alloc(16).toString('base64url') })), 'bad-secret', 'shorter than 32 bytes')
  assert.equal(reason(kit({ secret: `${SECRET}=` })), 'bad-secret', 'padded')
  assert.equal(reason(kit({ secret: `${SECRET.slice(0, -1)}+` })), 'bad-secret', 'standard base64 alphabet')
  assert.equal(reason(kit({ secret: 42 })), 'bad-secret')
})

test('the secret never leaves the endpoint: not in JSON, strings or the public copy', () => {
  const r = parseViewerEndpoint(kit())
  assert.ok(r.ok)
  if (!r.ok) return
  assert.ok(!JSON.stringify(r.endpoint).includes(SECRET))
  assert.ok(!String(r.endpoint.credential).includes(SECRET))
  const pub = publicEndpoint(r.endpoint)
  assert.equal('credential' in pub, false)
  assert.equal(pub.instanceId, r.endpoint.instanceId)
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
  for (const url of ['http://localhost:43123/', 'http://[::1]:43123/']) {
    const r = parseViewerEndpoint(doc({ url }))
    assert.equal(!r.ok && r.reason, 'unsupported-host', url)
  }
})

test('a new instance or URL is a different viewer', () => {
  const a = parseViewerEndpoint(doc({}))
  const b = parseViewerEndpoint(doc({ instance_id: 'inst-b' }))
  const c = parseViewerEndpoint(doc({ url: 'http://127.0.0.1:43124/' }))
  assert.ok(a.ok && b.ok && c.ok)
  if (!(a.ok && b.ok && c.ok)) return
  assert.equal(sameViewer(a.endpoint, a.endpoint), true)
  assert.equal(sameViewer(a.endpoint, b.endpoint), false)
  assert.equal(sameViewer(a.endpoint, c.endpoint), false)
  assert.equal(sameViewer(undefined, a.endpoint), false)
  const d = parseViewerEndpoint(doc({ secret: Buffer.alloc(32, 8).toString('base64url') }))
  assert.ok(d.ok)
  if (d.ok) assert.equal(sameViewer(a.endpoint, d.endpoint), false, 'another secret is another Viewer')
})

test('the endpoint file is read under the workspace registration root, so branch Sessions share its Viewer', () => {
  // A worktree Session's workspace root is still the registered workspace (the Session list's cwd); the
  // runtime would resolve a relative path against the worktree instead.
  assert.equal(viewerEndpointPath('/home/u/optics-repo'), '/home/u/optics-repo/.os-optics/run/viewer.json')
  assert.equal(viewerEndpointPath('/home/u/optics-repo/'), '/home/u/optics-repo/.os-optics/run/viewer.json')
  assert.equal(viewerEndpointPath('/'), '/.os-optics/run/viewer.json')
  assert.equal(viewerEndpointPath('C:\\Users\\u\\optics-repo'), 'C:\\Users\\u\\optics-repo\\.os-optics\\run\\viewer.json')
  assert.equal(viewerEndpointPath('C:\\'), 'C:\\.os-optics\\run\\viewer.json')
  assert.equal(viewerEndpointPath('\\\\server\\share\\repo'), '\\\\server\\share\\repo\\.os-optics\\run\\viewer.json')
  assert.equal(viewerEndpointPath('D:/work/repo'), 'D:/work/repo\\.os-optics\\run\\viewer.json')
  // Unknown workspace: the runtime's own resolution of the workspace-relative path.
  assert.equal(viewerEndpointPath(undefined), VIEWER_ENDPOINT_PATH)
  assert.equal(viewerEndpointPath(''), VIEWER_ENDPOINT_PATH)
})
