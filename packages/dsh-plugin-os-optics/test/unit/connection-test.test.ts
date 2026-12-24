import { mock, test } from 'node:test'
import assert from 'node:assert/strict'
import { runConnectionTest, installConnectionTest, type LlmFace, type StreamChunkFace } from '../../src/connection-test.ts'
import { CHECK_TOOL, CONNECTION_TEST_PATH, CONNECTION_TEST_SCHEMA, MIN_CONTEXT_TOKENS, MIN_STEP_TIMEOUT_MS, parseResult } from '../../src/connection-check.ts'

type Finish = { kind: string; failure?: { code: string; message: string; status?: number } }

interface FakeOptions {
  routes?: string[]
  declared?: boolean
  listed?: string[] | Error | 'hang'
  chunks?: StreamChunkFace[] | Error | 'hang'
  finish?: Finish
  /** The provider card's context length. */
  contextWindow?: number
}

const BASE = 'http://10.0.0.9:8000/v1'

function fake(o: FakeOptions = {}): { llm: LlmFace; calls: { stream: unknown[]; discover: unknown[] } } {
  const calls = { stream: [] as unknown[], discover: [] as unknown[] }
  const hang = (signal?: AbortSignal) => new Promise<never>((_r, reject) => signal?.addEventListener('abort', () => reject(signal.reason)))
  const llm: LlmFace = {
    listProviders: () => (o.routes ?? ['lan']).map(id => ({ id, name: id })),
    listConfigurableProviders: () => [{ provider: 'lan', settingsNs: 'llm-pi-ai', settingsPath: ['providers', 'lan'], declared: o.declared ?? true }],
    listModels: async () => [{ id: 'm1' }],
    discoverModels: async (_ns, request, signal) => {
      calls.discover.push(request)
      if (o.listed === 'hang') return hang(signal)
      if (o.listed instanceof Error) throw o.listed
      return (o.listed ?? ['m1']).map(id => ({ id }))
    },
    ...(o.contextWindow === undefined ? {} : { resolveModelInfo: async () => ({ context: { contextWindow: o.contextWindow! } }) }),
    stream: (options) => {
      calls.stream.push(options)
      return (async function* (): AsyncGenerator<StreamChunkFace> {
        if (o.chunks === 'hang') await hang(options.signal)
        if (o.chunks instanceof Error) throw o.chunks
        const chunks: StreamChunkFace[] = Array.isArray(o.chunks) ? o.chunks : [{ type: 'tool-call-delta', name: CHECK_TOOL }]
        for (const c of chunks) yield c
        yield { type: 'finish', reason: o.finish ?? { kind: 'tool-calls' } } as StreamChunkFace
      })()
    },
  }
  return { llm, calls }
}

const settings = { describe: () => [
  { ns: 'agent-default-model', value: { provider: 'lan', model: 'm1' } },
  { ns: 'llm-pi-ai', value: { providers: { lan: { baseURL: BASE, api: 'openai-completions' } } } },
] }

test('a route that lists its model and calls the tool passes every step', async () => {
  const { llm, calls } = fake()
  const result = await runConnectionTest({ llm, settings }, {})
  assert.equal(result.schema, CONNECTION_TEST_SCHEMA)
  assert.equal(result.ok, true)
  assert.deepEqual(result.steps.map(s => [s.id, s.status]), [['route', 'pass'], ['listing', 'pass'], ['completion', 'pass']])
  assert.equal(result.endpoint, new URL(BASE).origin)
  assert.deepEqual(calls.discover, [{ provider: 'lan', baseURL: BASE, api: 'openai-completions' }])
  const offered = (calls.stream[0] as { tools: { name: string }[] }).tools.map(t => t.name)
  assert.deepEqual(offered, [CHECK_TOOL], 'exactly one harmless tool is offered')
  assert.deepEqual(parseResult(JSON.parse(JSON.stringify(result))), JSON.parse(JSON.stringify(result)))
})

test('a context length too small for a first message fails the test; a server with less than the card says is named', async () => {
  const enough = MIN_CONTEXT_TOKENS * 2
  const check = (contextWindow: number, served: number | undefined, declared = true) =>
    runConnectionTest({ llm: fake({ contextWindow, declared }).llm, settings, servedContext: async () => served }, {})
  for (const small of [await check(MIN_CONTEXT_TOKENS - 1, undefined), await check(enough, MIN_CONTEXT_TOKENS - 1)]) {
    assert.equal(small.ok, false)
    assert.equal(small.failure?.class, 'context')
    assert.equal(small.context?.tokens, MIN_CONTEXT_TOKENS - 1)
    assert.ok(small.steps.every(s => s.status === 'pass'), 'the connection itself works')
  }
  const less = await check(enough * 2, enough)
  assert.equal(less.ok, true)
  assert.deepEqual(less.context, { tokens: enough, declared: enough * 2 })
  assert.deepEqual((await check(enough, enough * 2)).context, { tokens: enough }, 'a server with more than the card says is fine')
  assert.deepEqual((await check(enough, undefined)).context, { tokens: enough })
  assert.deepEqual((await check(enough, MIN_CONTEXT_TOKENS - 1, false)).context, { tokens: enough }, 'a catalog provider is not asked')
})

test('a catalog route is not listed over the network', async () => {
  const { llm, calls } = fake({ declared: false })
  const result = await runConnectionTest({ llm, settings }, {})
  assert.equal(result.ok, true)
  assert.equal(result.steps.find(s => s.id === 'listing')?.status, 'catalog')
  assert.deepEqual(calls.discover, [])
})

test('without any route, or with an unknown provider', async () => {
  const none = await runConnectionTest({ llm: fake({ routes: [] }).llm }, {})
  assert.equal(none.failure?.class, 'no-route')
  const other = await runConnectionTest({ llm: fake().llm, settings }, { provider: 'elsewhere' })
  assert.equal(other.failure?.class, 'not-configured')
})

const notFound: Finish = { kind: 'error', failure: { code: 'PI_AI_ERROR', message: '404 404 page not found', status: 404 } }
const listing = (message: string): Error => Object.assign(new Error(message), { code: 'DISCOVERY_FAILED' })

test('a model the server lists under another name passes when it answers, and is unknown when it does not', async () => {
  const works = await runConnectionTest({ llm: fake({ listed: ['m1:latest'] }).llm, settings }, {})
  assert.equal(works.ok, true)
  assert.equal(works.steps.find(s => s.id === 'listing')?.status, 'unlisted')
  const failure = { code: 'INVALID_REQUEST', message: '400 bad request', status: 400 }
  const fails = await runConnectionTest({ llm: fake({ listed: ['other'], chunks: [], finish: { kind: 'error', failure } }).llm, settings }, {})
  assert.equal(fails.failure?.class, 'unknown-model')
})

test('a server without a model list passes when its model answers; a wrong address is named', async () => {
  for (const message of [`${BASE}/models answered 404`, `${BASE}/models did not answer with JSON`]) {
    const works = await runConnectionTest({ llm: fake({ listed: listing(message) }).llm, settings }, {})
    assert.equal(works.ok, true, message)
    const early: Finish = { kind: 'error', failure: { code: 'TRANSPORT', message: 'Stream ended without finish_reason' } }
    for (const finish of [notFound, early]) {
      const fails = await runConnectionTest({ llm: fake({ listed: listing(message), chunks: [], finish }).llm, settings }, {})
      assert.equal(fails.failure?.class, 'wrong-address', `${message}, ${finish.failure?.code}`)
    }
  }
  const { llm, calls } = fake({ listed: listing(`${BASE}/models answered 401; check the API key`) })
  assert.equal((await runConnectionTest({ llm, settings }, {})).failure?.class, 'auth')
  assert.deepEqual(calls.stream, [], 'a refused key is not tried again')
})

test('a server without a model list goes on to the completion', async () => {
  const unsupported = Object.assign(new Error('no listing'), { code: 'DISCOVERY_UNSUPPORTED' })
  const result = await runConnectionTest({ llm: fake({ listed: unsupported }).llm, settings }, {})
  assert.equal(result.ok, true)
  assert.equal(result.steps.find(s => s.id === 'listing')?.status, 'skipped')
})

test('completion failures are classified from the runtime failure', async () => {
  const cases: [Finish, string][] = [
    [{ kind: 'error', failure: { code: 'AUTH', message: '401 bad key', status: 401 } }, 'auth'],
    [{ kind: 'error', failure: { code: 'UNKNOWN_MODEL', message: 'model_not_found', status: 404 } }, 'unknown-model'],
    [{ kind: 'error', failure: { code: 'RATE_LIMIT', message: 'slow down', status: 429 } }, 'rate-limit'],
    [{ kind: 'error', failure: { code: 'MISSING_CREDENTIAL', message: 'no API key' } }, 'missing-key'],
    [{ kind: 'aborted' }, 'timeout'],
  ]
  for (const [finish, expected] of cases) {
    const result = await runConnectionTest({ llm: fake({ chunks: [], finish, declared: false }).llm, settings }, {})
    assert.equal(result.failure?.class, expected, JSON.stringify(finish))
  }
})

test('a model that answers in text only has no tool calling', async () => {
  const result = await runConnectionTest({ llm: fake({ chunks: [{ type: 'text-delta' }], finish: { kind: 'stop' } }).llm, settings }, {})
  assert.equal(result.failure?.class, 'no-tool-calls')
})

test('a step that does not answer in time is a timeout, within the step limit', async () => {
  for (const hang of [{ listed: 'hang' as const }, { chunks: 'hang' as const }]) {
    const started = Date.now()
    const result = await runConnectionTest({ llm: fake(hang).llm, settings }, { timeoutMs: MIN_STEP_TIMEOUT_MS })
    assert.equal(result.failure?.class, 'timeout', JSON.stringify(hang))
    assert.ok(Date.now() - started < MIN_STEP_TIMEOUT_MS * 4)
  }
})

test('a local model that needs a minute to load passes', async () => {
  mock.timers.enable({ apis: ['setTimeout'] })
  try {
    const { llm } = fake()
    const answer = llm.stream.bind(llm)
    const slow: LlmFace = { ...llm, stream: options => (async function* () {
      await new Promise<void>((resolve) => { setTimeout(resolve, 60_000); setImmediate(() => { mock.timers.tick(60_000) }) })
      yield* answer(options)
    })() }
    assert.equal((await runConnectionTest({ llm: slow, settings }, {})).ok, true)
  } finally {
    mock.timers.reset()
  }
})

test('a thrown network error is classified from its cause chain', async () => {
  const error = new TypeError('fetch failed', { cause: Object.assign(new Error('refused'), { code: 'ECONNREFUSED' }) })
  const result = await runConnectionTest({ llm: fake({ chunks: error, declared: false }).llm, settings }, {})
  assert.equal(result.failure?.class, 'unreachable')
})

test('the Host route answers JSON, refuses bad bodies and never echoes a key', async () => {
  let route: { fetch: (r: Request) => Promise<Response>; path: string } | undefined
  const { llm } = fake({ chunks: [], finish: { kind: 'error', failure: { code: 'AUTH', message: `401 Incorrect API key provided: sk-live-${'x'.repeat(24)}`, status: 401 } }, declared: false })
  installConnectionTest({
    inject: (_names, callback) => callback({
      connection: { fetch: { register: (r) => { route = r; return async () => undefined } } },
      llm, settings,
      effect: (execute) => execute(),
    }),
  }, {})
  assert.equal(route?.path, CONNECTION_TEST_PATH)
  const post = (body: string) => route!.fetch(new Request('http://h/api/x', { method: 'POST', body }))
  assert.equal((await post('not json')).status, 400)
  assert.equal((await post('{"apiKey":"sk-x"}')).status, 400)
  const response = await post('{}')
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('cache-control'), 'no-store')
  const text = await response.text()
  assert.equal(parseResult(JSON.parse(text))?.failure?.class, 'auth')
  assert.ok(!text.includes('x'.repeat(24)), text)
})
