import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PASS_VALID_MS, RecentPasses, defaultModelChosen, installDefaultModel, setDefaultModel, type DefaultModelDeps } from '../../src/default-model.ts'
import { installConnectionTest, type LlmFace } from '../../src/connection-test.ts'
import { CHECK_TOOL, CONNECTION_TEST_PATH } from '../../src/connection-check.ts'
import { DEFAULT_MODEL_PATH } from '../../src/import-contract.ts'

function settingsFake(initial: Record<string, unknown> = { provider: 'old', model: 'o1', reasoningEffort: 'high' }) {
  const rows: Record<string, Record<string, unknown>> = { 'agent-default-model': { ...initial } }
  const calls: unknown[] = []
  return {
    rows,
    calls,
    settings: {
      describe: () => Object.entries(rows).map(([ns, value]) => ({ ns, value })),
      update: async (ns: string, patch: object) => { calls.push(['update', ns, patch]); rows[ns] = { ...rows[ns], ...patch } },
      mutate: async (ns: string, ops: readonly { op: string; path: readonly string[] }[]) => {
        calls.push(['mutate', ns, ops])
        for (const op of ops) if (op.op === 'unset') delete rows[ns]![op.path[0]!]
      },
    },
  }
}

const llm = (models: Record<string, string[]>): DefaultModelDeps['llm'] => ({
  listProviders: () => Object.keys(models).map(id => ({ id })),
  listModels: async provider => (models[provider] ?? []).map(id => ({ id })),
})

test('a model is set for new chats only after its own test passed, or with an explicit confirmation', async () => {
  let now = 1_000
  const passes = new RecentPasses(() => now)
  const s = settingsFake()
  const deps = { llm: llm({ lan: ['m1', 'm2'] }), settings: s.settings, passes }
  assert.deepEqual(await setDefaultModel(deps, { provider: 'lan', model: 'm1' }), { ok: false, error: 'not-tested' })
  assert.deepEqual(s.calls, [], 'nothing written without a test')
  // A pass for another model of the same route does not vouch for this one.
  passes.record({ ok: true, provider: 'lan', model: 'm2' })
  assert.deepEqual(await setDefaultModel(deps, { provider: 'lan', model: 'm1' }), { ok: false, error: 'not-tested' })
  // A failed test records nothing.
  passes.record({ ok: false, provider: 'lan', model: 'm1' })
  assert.deepEqual(await setDefaultModel(deps, { provider: 'lan', model: 'm1' }), { ok: false, error: 'not-tested' })
  passes.record({ ok: true, provider: 'lan', model: 'm1' })
  assert.deepEqual(await setDefaultModel(deps, { provider: 'lan', model: 'm1' }), { ok: true, provider: 'lan', model: 'm1' })
  assert.deepEqual(s.calls[0], ['update', 'agent-default-model', { provider: 'lan', model: 'm1' }])
  // The reasoning effort chosen for the earlier model is dropped with the model change.
  assert.equal(s.rows['agent-default-model']!.reasoningEffort, undefined)
  // A pass goes stale.
  now += PASS_VALID_MS + 1
  assert.deepEqual(await setDefaultModel(deps, { provider: 'lan', model: 'm1' }), { ok: false, error: 'not-tested' })
  // The user's explicit "use without testing".
  assert.deepEqual(await setDefaultModel(deps, { provider: 'lan', model: 'm2', confirm: true }), { ok: true, provider: 'lan', model: 'm2' })
})

test('an unknown route or model is refused and nothing is written', async () => {
  const passes = new RecentPasses()
  const s = settingsFake({ provider: 'lan', model: 'm1' })
  const deps = { llm: llm({ lan: ['m1'] }), settings: s.settings, passes }
  assert.deepEqual(await setDefaultModel(deps, { provider: 'gone', model: 'm1', confirm: true }), { ok: false, error: 'unknown-route' })
  assert.deepEqual(await setDefaultModel(deps, { provider: 'lan', model: 'nope', confirm: true }), { ok: false, error: 'unknown-model' })
  assert.deepEqual(s.calls, [])
  // Same model again keeps the reasoning effort (no unset).
  s.rows['agent-default-model']!.reasoningEffort = 'low'
  await setDefaultModel(deps, { provider: 'lan', model: 'm1', confirm: true })
  assert.equal(s.rows['agent-default-model']!.reasoningEffort, 'low')
})

type Route = { path: string; methods: readonly string[]; fetch: (request: Request) => Promise<Response> }

function hostFake(services: Record<string, unknown>) {
  const routes = new Map<string, Route>()
  const ctx = {
    inject: (_names: string[], callback: (child: Record<string, unknown>) => void) => {
      callback({
        ...services,
        connection: { fetch: { register: (route: Route) => { routes.set(route.path, route); return async () => { routes.delete(route.path) } } } },
        effect: (execute: () => () => void) => { execute() },
      })
    },
  }
  const post = async (path: string, body: unknown): Promise<{ status: number; body: any }> => {
    const route = routes.get(path)
    assert.ok(route, `route ${path} registered`)
    const response = await route.fetch(new Request(`http://127.0.0.1/${path}`, { method: 'POST', body: JSON.stringify(body) }))
    return { status: response.status, body: await response.json() }
  }
  const get = async (path: string): Promise<{ status: number; body: any }> => {
    const route = routes.get(path)
    assert.ok(route, `route ${path} registered`)
    const response = await route.fetch(new Request(`http://127.0.0.1/${path}`, { method: 'GET' }))
    return { status: response.status, body: await response.json() }
  }
  return { ctx, routes, post, get }
}

test('the Host routes: a passed Test connection lets "Use for new chats" set exactly that model', async () => {
  const s = settingsFake({ provider: 'lan', model: 'm1' })
  const fullLlm: LlmFace = {
    listProviders: () => [{ id: 'lan', name: 'LAN' }],
    listConfigurableProviders: () => [{ provider: 'lan', settingsNs: 'llm-pi-ai', settingsPath: ['providers', 'lan'], declared: false }],
    listModels: async () => [{ id: 'm1' }, { id: 'm2' }],
    discoverModels: async () => [],
    stream: () => (async function* () {
      yield { type: 'tool-call-delta', name: CHECK_TOOL }
      yield { type: 'finish', reason: { kind: 'tool-calls' } }
    })(),
  }
  const host = hostFake({ llm: fullLlm, settings: s.settings })
  const passes = new RecentPasses()
  installConnectionTest(host.ctx as never, {}, (result) => { passes.record(result) })
  installDefaultModel(host.ctx as never, passes)
  const refused = await host.post(DEFAULT_MODEL_PATH, { provider: 'lan', model: 'm2' })
  assert.equal(refused.status, 409)
  assert.deepEqual(refused.body, { ok: false, error: 'not-tested' })
  const tested = await host.post(CONNECTION_TEST_PATH, { provider: 'lan', model: 'm2' })
  assert.equal(tested.body.ok, true)
  const set = await host.post(DEFAULT_MODEL_PATH, { provider: 'lan', model: 'm2' })
  assert.equal(set.status, 200)
  assert.deepEqual(s.rows['agent-default-model'], { provider: 'lan', model: 'm2' })
  assert.equal((await host.post(DEFAULT_MODEL_PATH, { provider: 'lan', model: 'm2', extra: 1 })).status, 400)
  assert.equal((await host.post(DEFAULT_MODEL_PATH, { provider: 'lan' })).status, 400)
})

test('M1: the default model counts as chosen only once the profile layer names one, not for the runtime\'s own default', async () => {
  // The runtime's composition default (base layer) with no profile override: nobody chose it.
  const rows: Record<string, { value: unknown; base?: unknown; user?: unknown }> = {
    'agent-default-model': { value: { provider: 'deepseek-official', model: 'deepseek-flash' }, base: { provider: 'deepseek-official', model: 'deepseek-flash' } },
  }
  const settings = {
    describe: () => Object.entries(rows).map(([ns, row]) => ({ ns, ...row })),
    update: async (ns: string, patch: object) => { rows[ns] = { ...rows[ns]!, value: { ...(rows[ns]!.value as object), ...patch }, user: { ...(rows[ns]!.user as object | undefined), ...patch } } },
    mutate: async () => {},
  }
  assert.equal(defaultModelChosen(settings), false)
  assert.equal(defaultModelChosen({ describe: () => [] }), false, 'no row: not chosen')
  assert.equal(defaultModelChosen({ describe: () => [{ ns: 'agent-default-model', value: {}, user: { reasoningEffort: 'high' } }] }), false, 'only an effort: no model chosen')
  // The Host route answers GET with the same, and a set through the route makes it chosen.
  const host = hostFake({ llm: { listProviders: () => [{ id: 'lan' }], listModels: async () => [{ id: 'm1' }] }, settings })
  installDefaultModel(host.ctx as never, new RecentPasses())
  assert.deepEqual(await host.get(DEFAULT_MODEL_PATH), { status: 200, body: { chosen: false } })
  assert.equal((await host.post(DEFAULT_MODEL_PATH, { provider: 'lan', model: 'm1', confirm: true })).status, 200)
  assert.equal(defaultModelChosen(settings), true)
  assert.deepEqual(await host.get(DEFAULT_MODEL_PATH), { status: 200, body: { chosen: true } })
})
