import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  CONNECTION_TEST_PATH, CONNECTION_TEST_ROUTE, CONNECTION_TEST_SCHEMA, DEFAULT_STEP_TIMEOUT_MS, FAILURE_CLASSES,
  MAX_STEP_TIMEOUT_MS, MIN_STEP_TIMEOUT_MS, TIMEOUT_ENV, classifyFailure, endpointOrigin, failureDetail, parseRequest,
  parseResult, proxied, rawFailureOf, stepTimeout, type FailureClass, type RawFailure,
} from '../../src/connection-check.ts'

test('the browser reaches the Host route by a relative URL under the page', () => {
  assert.equal(`/${CONNECTION_TEST_ROUTE}`, CONNECTION_TEST_PATH)
  assert.ok(CONNECTION_TEST_PATH.startsWith('/api/'), 'the runtime authenticates /api routes')
})

test('requests take only a provider, a model and a timeout', () => {
  assert.deepEqual(parseRequest({}), { ok: true, request: {} })
  assert.deepEqual(parseRequest({ provider: 'p', model: 'm', timeoutMs: 1000 }), { ok: true, request: { provider: 'p', model: 'm', timeoutMs: 1000 } })
  for (const bad of [null, [], 'x', { provider: 5 }, { provider: '' }, { model: {} }, { timeoutMs: 'soon' }, { apiKey: 'sk-x' }]) {
    assert.equal(parseRequest(bad).ok, false, JSON.stringify(bad))
  }
})

test('step timeout: request, then environment, then default, always within the bounds', () => {
  assert.equal(stepTimeout(undefined, {}), DEFAULT_STEP_TIMEOUT_MS)
  assert.equal(stepTimeout(undefined, { [TIMEOUT_ENV]: String(MIN_STEP_TIMEOUT_MS * 3) }), MIN_STEP_TIMEOUT_MS * 3)
  assert.equal(stepTimeout(MIN_STEP_TIMEOUT_MS * 2, { [TIMEOUT_ENV]: String(MIN_STEP_TIMEOUT_MS * 3) }), MIN_STEP_TIMEOUT_MS * 2)
  assert.equal(stepTimeout(1, {}), MIN_STEP_TIMEOUT_MS)
  assert.equal(stepTimeout(MAX_STEP_TIMEOUT_MS * 10, {}), MAX_STEP_TIMEOUT_MS)
  assert.equal(stepTimeout(undefined, { [TIMEOUT_ENV]: 'soon' }), DEFAULT_STEP_TIMEOUT_MS)
})

/** Failures as the runtime reports them (codes and messages seen from pi-ai and Node fetch). */
const CASES: readonly [string, RawFailure, FailureClass, { host?: string; env?: Record<string, string> }?][] = [
  ['missing credential code', { code: 'MISSING_CREDENTIAL', message: 'no API key for provider route' }, 'missing-key'],
  ['auth code', { code: 'AUTH', status: 401 }, 'auth'],
  ['discovery 401 text', { code: 'DISCOVERY_FAILED', message: 'http://h/v1/models answered 401; check the API key' }, 'auth'],
  ['HTTP_403', { code: 'HTTP_403' }, 'auth'],
  ['unknown model code', { code: 'UNKNOWN_MODEL' }, 'unknown-model'],
  ['404 status', { code: 'PI_AI_ERROR', status: 404, message: '404 The model `x` does not exist' }, 'unknown-model'],
  ['refused', { code: 'DISCOVERY_FAILED', message: 'could not reach', causes: [{ message: 'fetch failed' }, { code: 'ECONNREFUSED' }] }, 'unreachable'],
  ['dns', { code: 'TRANSPORT', causes: [{ code: 'ENOTFOUND' }] }, 'unreachable'],
  ['refused through a proxy', { causes: [{ code: 'ECONNREFUSED' }] }, 'proxy', { host: 'api.example.com', env: { HTTPS_PROXY: 'http://proxy:3128' } }],
  ['refused, host exempt from the proxy', { causes: [{ code: 'ECONNREFUSED' }] }, 'unreachable', { host: '127.0.0.1', env: { HTTPS_PROXY: 'http://proxy:3128', NO_PROXY: 'localhost,127.0.0.1' } }],
  ['proxy auth', { status: 407 }, 'proxy'],
  ['timeout code', { code: 'TIMEOUT' }, 'timeout'],
  ['socket timeout', { causes: [{ code: 'UND_ERR_HEADERS_TIMEOUT' }] }, 'timeout'],
  ['gateway timeout', { status: 504 }, 'timeout'],
  ['self-signed', { causes: [{ code: 'SELF_SIGNED_CERT_IN_CHAIN' }] }, 'tls'],
  ['expired cert', { causes: [{ code: 'CERT_HAS_EXPIRED' }] }, 'tls'],
  ['rate limit code', { code: 'RATE_LIMIT', status: 429 }, 'rate-limit'],
  ['quota', { code: 'QUOTA' }, 'rate-limit'],
  ['429 status', { status: 429 }, 'rate-limit'],
  ['server', { code: 'SERVER', status: 500 }, 'server'],
  ['bad gateway', { status: 502 }, 'server'],
  ['nothing known', { message: 'something odd' }, 'other'],
]

test('each failure the runtime reports maps to one class', () => {
  for (const [name, raw, expected, network] of CASES) assert.equal(classifyFailure(raw, network), expected, name)
  const covered = new Set(CASES.map(c => c[2]))
  // `no-route`, `not-configured` and `no-tool-calls` are decided by the check itself, not by an error.
  for (const c of FAILURE_CLASSES) if (!['no-route', 'not-configured', 'no-tool-calls'].includes(c)) assert.ok(covered.has(c), c)
})

test('proxy decision follows HTTPS_PROXY and NO_PROXY', () => {
  assert.equal(proxied('a.example', {}), false)
  assert.equal(proxied('a.example', { HTTPS_PROXY: 'http://p:1' }), true)
  assert.equal(proxied('a.example', { HTTPS_PROXY: 'http://p:1', NO_PROXY: '.example' }), false)
  assert.equal(proxied('b.a.example', { HTTPS_PROXY: 'http://p:1', NO_PROXY: 'a.example' }), false)
  assert.equal(proxied('[::1]', { HTTPS_PROXY: 'http://p:1', NO_PROXY: '::1' }), false)
  assert.equal(proxied('x', { HTTPS_PROXY: 'http://p:1', NO_PROXY: '*' }), false)
  assert.equal(proxied('10.0.0.2', { HTTPS_PROXY: 'http://p:1', NO_PROXY: '10.0.0.2:8000' }), false)
  assert.equal(proxied('[::1]', { HTTPS_PROXY: 'http://p:1', NO_PROXY: '[::1]:8000' }), false)
})

test('the cause chain and AggregateError members are read', () => {
  const inner = Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' })
  const error = new TypeError('fetch failed', { cause: new AggregateError([inner], 'all failed') })
  const raw = rawFailureOf(error)
  assert.ok(raw.causes?.some(c => c.code === 'ECONNREFUSED'))
  assert.equal(classifyFailure(raw), 'unreachable')
  assert.deepEqual(rawFailureOf({ failure: { code: 'AUTH', status: 401, message: 'm' } }), { code: 'AUTH', message: 'm', status: 401 })
})

test('details never carry a key, a stored secret or the home folder, and stay short', () => {
  const secret = 'Zq9-secret-value-in-hand'
  const raw: RawFailure = {
    message: `401 Incorrect API key provided: sk-proj-${'a'.repeat(40)} for ${secret} at ${process.env.HOME ?? '/home/u'}/x`,
    causes: [{ code: 'E', message: 'Bearer gsk_abcdefghijklmnop' }],
  }
  const text = failureDetail(raw, [secret])
  assert.ok(!text.includes(secret))
  assert.ok(!/sk-proj-a{8}/.test(text) && !text.includes('gsk_abcdefghijklmnop'))
  if (process.env.HOME !== undefined) assert.ok(!text.includes(process.env.HOME))
  assert.ok(failureDetail({ message: 'x'.repeat(1000) }).length <= 300)
})

test('the endpoint shown is an origin only', () => {
  assert.equal(endpointOrigin('http://user:pw@10.0.0.2:8000/v1?key=1#f'), 'http://10.0.0.2:8000')
  assert.equal(endpointOrigin('file:///etc/passwd'), undefined)
  assert.equal(endpointOrigin('not a url'), undefined)
  assert.equal(endpointOrigin(undefined), undefined)
})

test('the workbench accepts only this schema and known classes', () => {
  const ok = { schema: CONNECTION_TEST_SCHEMA, v: 1, ok: true, steps: [], ms: 1 }
  assert.deepEqual(parseResult(ok), ok)
  assert.equal(parseResult({ ...ok, v: 2 }), undefined)
  assert.equal(parseResult({ ...ok, schema: 'x' }), undefined)
  assert.equal(parseResult({ ...ok, ok: false, failure: { class: 'made-up' } }), undefined)
  assert.equal(parseResult('x'), undefined)
})
