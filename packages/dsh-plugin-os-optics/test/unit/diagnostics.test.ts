import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { REDACTED, diagnosticsText, redactDiagnostics, redactHome, type DiagnosticsInput } from '../../src/client/diagnostics.ts'

const secret = createHash('sha256').update('secret').digest('base64url')
const nonce = createHash('sha256').update('nonce').digest('base64url')
const instance = '0123456789abcdef0123456789abcdef'

function input(overrides: Partial<DiagnosticsInput['viewer']> = {}): DiagnosticsInput {
  return {
    pluginVersion: '0.1.0',
    generatedAt: '2026-12-12T00:00:00.000Z',
    hostLocale: 'zh',
    viewerLocale: 'zh-CN',
    theme: 'dark',
    presentation: 'floating',
    view: 'workspace',
    layoutPinned: true,
    runStatus: 'running',
    workspacePath: '/home/li/optics-repo',
    workingDirectory: '/home/li/optics-repo/.agents/worktrees/dsh-1',
    branch: 'dsh-1',
    viewer: {
      state: 'connected',
      origin: 'http://127.0.0.1:43123',
      instanceId: instance,
      verifiedInstanceId: instance,
      authenticated: true,
      kitVersion: '0.9.0',
      page: 'live',
      poolSize: 1,
      capacity: 4,
      rejected: { 'bad-proof': 2, 'unknown-challenge': 1, 'wrong-source': 0 },
      ...overrides,
    },
  }
}

test('the home directory becomes ~ on Linux, macOS and Windows', () => {
  assert.equal(redactHome('/home/li/optics-repo'), '~/optics-repo')
  assert.equal(redactHome('/var/home/li/x'), '~/x')
  assert.equal(redactHome('/Users/li/optics'), '~/optics')
  assert.equal(redactHome('/root/optics'), '~/optics')
  assert.equal(redactHome('/root'), '~')
  assert.equal(redactHome('C:\\Users\\li\\optics'), '~\\optics')
  assert.equal(redactHome('c:/Users/li/optics'), '~/optics')
  assert.equal(redactHome('cwd /home/li, then /home/other/x'), 'cwd ~, then ~/x')
  assert.equal(redactHome('/srv/optics/home/li'), '/srv/optics/home/li', 'only a path that starts at a home directory')
  assert.equal(redactHome('/rooted/x'), '/rooted/x')
  assert.equal(redactHome('/opt/optics'), '/opt/optics')
})

test('a WSL home under /mnt/<drive>/Users becomes ~', () => {
  assert.equal(redactHome('/mnt/c/Users/li/optics'), '~/optics')
  assert.equal(redactHome('/mnt/d/Users/li'), '~')
  assert.equal(redactHome('cwd /mnt/c/Users/li/repo'), 'cwd ~/repo')
  assert.equal(redactHome('/mnt/c/data/Users/li'), '/mnt/c/data/Users/li', 'only a home directory at the start of a path')
  assert.equal(redactHome('/srv/mnt/c/Users/li'), '/srv/mnt/c/Users/li')
})

test('URL userinfo, query values and fragments are redacted', () => {
  assert.equal(redactDiagnostics('http://alice:hunter2@127.0.0.1:8080/'), `http://${REDACTED}@127.0.0.1:8080/`)
  assert.equal(redactDiagnostics('http://alice@127.0.0.1:8080/'), `http://${REDACTED}@127.0.0.1:8080/`)
  assert.equal(redactDiagnostics('url http://a:b@evil.example'), `url http://${REDACTED}@evil.example`)
  assert.equal(redactDiagnostics('https://x.example/cb?code=abc&state=xyz#frag'), `https://x.example/cb?code=${REDACTED}&state=${REDACTED}#${REDACTED}`)
  assert.equal(redactDiagnostics('https://x.example/#access_token=abc'), `https://x.example/#${REDACTED}`)
  assert.equal(redactDiagnostics('https://x.example/p?justavalue'), `https://x.example/p?${REDACTED}`)
  // Truncated before its `@`: the password must not survive.
  assert.equal(redactDiagnostics('http://alice:hunter2'), `http://${REDACTED}`)
  // Ordinary origins, ports and paths stay.
  assert.equal(redactDiagnostics('http://127.0.0.1:43123'), 'http://127.0.0.1:43123')
  assert.equal(redactDiagnostics('http://[::1]:8080/live'), 'http://[::1]:8080/live')
  assert.equal(redactDiagnostics('http://127.0.0.1:1/ navigated toward https://evil.example/path'), 'http://127.0.0.1:1/ navigated toward https://evil.example/path')
  const text = diagnosticsText(input({ refusal: 'credentials-in-url', refusalDetail: 'http://alice:hunter2@127.0.0.1:8080/' }))
  assert.match(text, /^Refusal detail: http:\/\/\[redacted\]@127\.0\.0\.1:8080\/$/m)
  assert.ok(!text.includes('hunter2') && !text.includes('alice'))
  const blocked = diagnosticsText(input({ refusal: 'navigation-blocked', refusalDetail: 'http://127.0.0.1:1/ navigated toward https://bob:pw@evil.example/x?sid=s3cr3t#t' }))
  assert.ok(!blocked.includes('bob') && !blocked.includes(':pw') && !blocked.includes('s3cr3t'))
})

test('a secret word at the end of a longer key is redacted too', () => {
  assert.equal(redactDiagnostics('access_token=ab'), `access_token=${REDACTED}`)
  assert.equal(redactDiagnostics('id_token: x1'), `id_token: ${REDACTED}`)
  assert.equal(redactDiagnostics('refresh_token=r'), `refresh_token=${REDACTED}`)
  assert.equal(redactDiagnostics('client_secret=s'), `client_secret=${REDACTED}`)
  assert.equal(redactDiagnostics('{"client_secret":"s"}'), `{"client_secret":"${REDACTED}"}`)
  assert.equal(redactDiagnostics('X-Auth-Token: abc'), `X-Auth-Token: ${REDACTED}`)
  assert.equal(redactDiagnostics('x-api-key=k'), `x-api-key=${REDACTED}`)
  assert.equal(redactDiagnostics('csrf-token=12345678'), `csrf-token=${REDACTED}`, 'a long number is not a count')
  // Codes and counts stay, and a word inside another word is not a key.
  assert.equal(redactDiagnostics('Refusal: bad-proof'), 'Refusal: bad-proof')
  assert.equal(redactDiagnostics('Rejected messages: bad-proof=2, bad-nonce=10'), 'Rejected messages: bad-proof=2, bad-nonce=10')
  assert.equal(redactDiagnostics('notoken=1 mysecrets'), 'notoken=1 mysecrets')
})

test('secrets, nonces, tokens and proofs are redacted wherever they appear', () => {
  assert.equal(redactDiagnostics(`secret=${secret}`), `secret=${REDACTED}`)
  assert.equal(redactDiagnostics(`{"nonce": "${nonce}", "proof":"abc"}`), `{"nonce": "${REDACTED}", "proof":"${REDACTED}"}`)
  assert.equal(redactDiagnostics('token: abc123 next'), `token: ${REDACTED} next`)
  assert.equal(redactDiagnostics('http://127.0.0.1:1/api/embed/proof?nonce=short&instance_id=i'), `http://127.0.0.1:1/api/embed/proof?nonce=${REDACTED}&instance_id=${REDACTED}`)
  assert.equal(redactDiagnostics('Authorization: Bearer abc.def'), `Authorization: ${REDACTED} ${REDACTED}`)
  assert.equal(redactDiagnostics('sent Bearer abc.def'), `sent Bearer ${REDACTED}`)
  assert.equal(redactDiagnostics(`a bare ${secret} value`), `a bare ${REDACTED} value`)
  // Refusal and rejection codes that merely contain the words are kept.
  assert.equal(redactDiagnostics('bad-proof=2, no-secret, bad-secret, verify-queue-full'), 'bad-proof=2, no-secret, bad-secret, verify-queue-full')
  // A 32-hex instance id is public and stays.
  assert.equal(redactDiagnostics(instance), instance)
})

test('the diagnostics summary carries the public facts and nothing secret', () => {
  const text = diagnosticsText(input({ refusal: 'auth-failed', refusalDetail: `proof for ${nonce} from /home/li/.os-optics/run/viewer.json secret=${secret}` }))
  assert.match(text, /^OS Optics workbench plugin: 0\.1\.0$/m)
  assert.match(text, /^Viewer state: connected$/m)
  assert.match(text, /^Viewer instance: 0123456789abcdef0123456789abcdef$/m)
  assert.match(text, /^Kit version: 0\.9\.0$/m)
  assert.match(text, /^Viewer locale: zh-CN$/m)
  assert.match(text, /^Presentation: floating \(pinned\)$/m)
  assert.match(text, /^View: workspace$/m, 'the workbench view, beside the chat presentation')
  assert.match(text, /^Workspace: ~\/optics-repo$/m)
  assert.match(text, /^Working directory: ~\/optics-repo\/\.agents\/worktrees\/dsh-1$/m)
  assert.match(text, /^Rejected messages: bad-proof=2, unknown-challenge=1$/m)
  assert.match(text, /^Pool: 1\/4$/m)
  assert.ok(!text.includes(secret), 'no secret')
  assert.ok(!text.includes(nonce), 'no nonce')
  assert.ok(!text.includes('/home/li'), 'no home directory')
  assert.ok(text.endsWith('\n'))
})

test('unknown values are left out rather than printed as undefined', () => {
  const text = diagnosticsText({ ...input({ instanceId: undefined, verifiedInstanceId: undefined, kitVersion: undefined, authenticated: false, state: 'no-endpoint', origin: undefined, page: undefined, rejected: {} }), workspacePath: undefined, workingDirectory: undefined, branch: undefined, hostLocale: undefined })
  assert.ok(!text.includes('undefined'))
  assert.ok(!/^Kit version:/m.test(text))
  assert.match(text, /^Authenticated: no$/m)
  assert.match(text, /^Viewer state: no-endpoint$/m)
})
