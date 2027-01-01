import { test } from 'node:test'
import assert from 'node:assert/strict'
import { resolveRetryPolicy } from '@deepseek-ai/dsh-llm'
import { RUNTIME_POLICY, WAITS, canPass, installModelPatience, readWaits, type RetryPolicy, type Waits } from '../../src/model-patience.ts'
import { modelWaitProjection } from '../../src/run-outcome.ts'
import { sessionRunStatus } from '../../src/client/run-status.ts'
import { LEAD_PRESET } from '../../src/policy.ts'

type Listener = (...args: any[]) => any
const AWAY = { code: 'SERVER', message: '503: the model is away', status: 503 }

/** The listeners of one installation, and a conversation whose lead (`lead`) and helper (`helper`) they serve. */
function world(waits: Waits = { firstMs: 20, longestMs: 40, totalMs: 100 }) {
  const on: Record<string, Listener> = {}
  let dispose = (): void => undefined
  const member = (id: string, preset?: string) => {
    const log: { type: string; data: any }[] = []
    const session = {
      header: { agentPreset: preset },
      append: (type: string, data: unknown) => { log.push({ type, data }); on['session/event']!(session, { type, data }) },
    }
    return { id, ctx: {}, session, log }
  }
  const lead = member('lead', LEAD_PRESET)
  const helper = member('helper')
  const scope = {
    agentPresets: { composedPreset: () => undefined },
    subagents: { rootOf: (agent: unknown) => (agent === helper ? lead : agent) },
    on: (event: string, listener: Listener) => { on[event] = listener },
    effect: (execute: () => () => void) => { dispose = execute() },
  }
  installModelPatience({ logger: { warn: () => undefined }, inject: (_names, callback) => { callback(scope as never) } }, waits, () => 0.5)
  type Member = ReturnType<typeof member>
  const open = (agent: Member, turn: number, kind: string, id?: string) => {
    agent.session.append('turn/start', { turn })
    agent.session.append('step/start', { turn, step: 1 })
    agent.session.append('user/message', { id, source: { kind } })
  }
  const queue = (agent: Member, id: string) => { on['agent/inbox/inserted']!({ agent, message: { id, source: { kind: 'user' } } }) }
  const answer = (agent: Member, provider = 'p') => { agent.session.append('assistant/message', { message: { source: { provider } } }) }
  const fail = (agent: Member, at: [number, number], more: Record<string, unknown> = {}, next: Listener = async () => undefined) => {
    const signal = new AbortController().signal
    const { provider = 'p', failure = AWAY, reason, ...rest } = more as { provider?: string; failure?: unknown; reason?: unknown }
    return on['agent/request-finish']!({
      agent, turn: at[0], step: at[1], config: { provider }, reason: reason ?? { kind: 'error', failure }, retryPolicy: RUNTIME_POLICY, signal, ...rest,
    }, next)
  }
  return { on, lead, helper, other: member('other', 'minimal'), open, queue, answer, fail, dispose: () => { dispose() } }
}
const retries = (agent: { log: { type: string; data: any }[] }) => agent.log.filter(e => e.type === 'llm/retry').map(e => e.data)

test('a request that did not fail passes through the chain untouched (agent/request-finish runs after every attempt)', async () => {
  const w = world()
  w.open(w.lead, 1, 'queued')
  w.answer(w.lead)
  let forwarded = 0
  const action = await w.fail(w.lead, [1, 2], { reason: { kind: 'completed' } }, async () => { forwarded++; return undefined })
  assert.equal(action, undefined)
  assert.equal(forwarded, 1)
  assert.deepEqual(retries(w.lead), [])
})

test('the policy compared with is the one the pinned runtime gives a provider without one', () => {
  const runtime = resolveRetryPolicy(undefined, 'test') as RetryPolicy
  assert.deepEqual({ ...runtime, retryableCodes: [...runtime.retryableCodes!].sort() }, RUNTIME_POLICY)
})

test('only causes that can pass by themselves are waited for', () => {
  for (const [code, message] of [
    ['SERVER', '502 Proxy Error'], ['SERVER', '529: overloaded'], ['RATE_LIMIT', '429: slow down'], ['RATE_LIMIT', '429: 您的账户已达到速率限制，请您控制请求频率'], ['TIMEOUT', 'idle timeout'],
    ['TRANSPORT', 'Connection error.: connect ECONNREFUSED 127.0.0.1:1'], ['STREAM_CLOSED', 'ended early'],
    ['TRANSPORT', 'Client network socket disconnected before secure TLS connection was established'],
  ] as const) assert.equal(canPass({ code, message }), true, message)
  for (const [code, message] of [
    ['AUTH', '401'], ['QUOTA', 'Insufficient Balance'], ['ACCOUNT_QUOTA', ''], ['CONTENT_REFUSED', ''], ['CONTEXT_WINDOW_EXCEEDED', ''],
    ['INVALID_REQUEST', '400'], ['UNKNOWN_MODEL', ''], ['HTTP_404', '404'], ['EMPTY_RESPONSE', ''], ['PI_AI_ERROR', '402: Payment Required'],
    ['SERVER', '500: model not found'], ['SERVER', '500: invalid api key'], ['RATE_LIMIT', '429: 您的账户已欠费，请充值后重试'],
    ['RATE_LIMIT', '429: 已达到 5 小时的使用上限'], ['RATE_LIMIT', '429: Rate limit exceeded: free-models-per-day'],
  ] as const) assert.equal(canPass({ code, message }), false, message)
})

test('a request in the middle of the work waits in growing steps, in one chain, and gives up after the total', async () => {
  const w = world()
  w.open(w.lead, 1, 'user')
  w.answer(w.lead)
  w.lead.session.append('step/start', { turn: 1, step: 2 })
  w.lead.session.append('llm/retry', { retryId: 'runtime', retry: 5, policyKey: 'theirs' })
  let tries = 0
  while ((await w.fail(w.lead, [1, 2]))?.kind === 'retry') tries++
  assert.ok(tries >= 3 && tries <= 4, `${tries} tries`)
  const own = retries(w.lead).slice(1)
  assert.deepEqual(own.map(r => [r.retryId, r.policyKey, r.retry]), own.map((_, i) => ['runtime', 'theirs', 6 + i]))
  assert.deepEqual(own.slice(0, 2).map(r => r.delayMs), [20, 40])
  assert.ok(own.reduce((sum, r) => sum + r.delayMs, 0) <= 100)
  assert.equal(w.lead.log.filter(e => e.type === 'llm/retry-started').length, tries)
  // The next request of the conversation has the whole time again.
  w.lead.session.append('step/start', { turn: 1, step: 3 })
  assert.equal((await w.fail(w.lead, [1, 3]))?.kind, 'retry')
  assert.notEqual(retries(w.lead).at(-1).retryId, 'runtime')
})

test('who waits: not the first request after a person\'s message, and nobody for a service that never answered', async () => {
  const w = world()
  w.open(w.helper, 1, 'agent-message')
  assert.equal(await w.fail(w.helper, [1, 1]), undefined, 'the service has not answered yet')
  w.open(w.lead, 1, 'user')
  w.answer(w.lead)
  assert.equal((await w.fail(w.helper, [1, 1]))?.kind, 'retry', 'the first request of a helper')
  assert.equal(await w.fail(w.helper, [1, 1], { provider: 'another' }), undefined, 'a helper on a service that never answered')
  w.open(w.lead, 2, 'user')
  assert.equal(await w.fail(w.lead, [2, 1]), undefined, 'a person has just written')
  assert.equal((await w.fail(w.lead, [2, 2]))?.kind, 'retry')
  w.open(w.lead, 3, 'subagent-settled')
  assert.equal((await w.fail(w.lead, [3, 1]))?.kind, 'retry', 'a report woke the lead')
  w.open(w.other, 1, 'schedule')
  assert.equal(await w.fail(w.other, [1, 2]), undefined, 'not a conversation of OS Optics')
})

test('a request that is too long waits when its compaction found the model away, and only then', async () => {
  const w = world()
  w.open(w.lead, 1, 'user')
  w.answer(w.lead)
  const failure = { code: 'CONTEXT_WINDOW_EXCEEDED', message: '400: maximum context length' }
  const after = (error?: string) => { w.lead.session.append('compaction/end', { ...(error === undefined ? {} : { error }) }); return w.fail(w.lead, [1, 2], { failure }) }
  assert.equal(await w.fail(w.lead, [1, 2], { failure }), undefined, 'no compaction was tried')
  assert.equal((await after('503: {"message":"overloaded"}'))?.kind, 'retry')
  assert.deepEqual(retries(w.lead).map(r => r.failure), [{ code: 'SERVER', message: '503: {"message":"overloaded"}' }])
  assert.equal((await after('Connection error.: connect ECONNREFUSED 127.0.0.1:1'))?.kind, 'retry')
  for (const error of [undefined, '401: invalid api key', 'summary is not smaller than the shadowed content']) assert.equal(await after(error), undefined, error)
})

test('a message that stood in the queue for a minute belongs to the work, a newer one gets its answer at once', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 })
  const w = world()
  w.open(w.lead, 1, 'user')
  w.answer(w.lead)
  w.queue(w.lead, 'old')
  t.mock.timers.tick(30_000)
  w.queue(w.lead, 'back')
  t.mock.timers.tick(30_000)
  w.open(w.lead, 2, 'user', 'old')
  assert.equal((await w.fail(w.lead, [2, 1]))?.kind, 'retry')
  // Its age counts when it is read, not when a slow request fails at last.
  w.open(w.lead, 3, 'user', 'back')
  t.mock.timers.tick(600_000)
  assert.equal(await w.fail(w.lead, [3, 1]), undefined)
  // One that a turn could not read comes back with its age. One of several that is new is enough for an answer.
  w.queue(w.lead, 'returned')
  w.queue(w.lead, 'with')
  t.mock.timers.tick(59_000)
  w.queue(w.lead, 'returned')
  w.queue(w.lead, 'new')
  t.mock.timers.tick(1_000)
  w.open(w.lead, 4, 'user', 'returned')
  assert.equal((await w.fail(w.lead, [4, 1]))?.kind, 'retry')
  w.open(w.lead, 5, 'user', 'with')
  w.lead.session.append('user/message', { id: 'new', source: { kind: 'user' } })
  assert.equal(await w.fail(w.lead, [5, 1]), undefined)
})

test('another recovery, a policy of the user and a lasting cause decide alone', async () => {
  const w = world()
  w.open(w.lead, 1, 'user')
  w.answer(w.lead)
  const retry = { kind: 'retry' }
  assert.equal(await w.fail(w.lead, [1, 2], {}, async () => retry), retry)
  for (const policy of [{ ...RUNTIME_POLICY, maxRetries: 0 }, { ...RUNTIME_POLICY, maxDelayMs: 60_000 }, { mode: 'always', initialDelayMs: 500, maxDelayMs: 10_000, jitterRatio: 0.1 }, undefined]) {
    assert.equal(await w.fail(w.lead, [1, 2], { retryPolicy: policy }), undefined, JSON.stringify(policy))
  }
  assert.equal(await w.fail(w.lead, [1, 2], { failure: { code: 'AUTH', message: '401' } }), undefined)
  assert.equal(retries(w.lead).length, 0)
})

test('a longer pause the server asks for is kept, unless it is longer than the total', async () => {
  const w = world()
  w.open(w.lead, 1, 'user')
  w.answer(w.lead)
  const limit = (ms: number) => ({ failure: { code: 'RATE_LIMIT', message: '429', providerRetryAfterMs: ms } })
  assert.equal((await w.fail(w.lead, [1, 2], limit(60)))?.kind, 'retry')
  assert.equal(retries(w.lead)[0].delayMs, 66)
  assert.equal(await w.fail(w.lead, [1, 3], limit(101)), undefined)
})

test('Stop and the end of the plugin end the wait at once, a person\'s message too, and nothing else does', async () => {
  const w = world({ firstMs: 60_000, longestMs: 60_000, totalMs: 120_000 })
  w.open(w.lead, 1, 'user')
  w.answer(w.lead)
  const stop = new AbortController()
  const stopped = w.fail(w.lead, [1, 2], { signal: stop.signal })
  await new Promise(resolve => setTimeout(resolve, 5))
  stop.abort()
  assert.equal(await stopped, undefined)
  assert.ok(!w.lead.log.some(e => e.type === 'llm/retry-started'))

  const written = w.fail(w.lead, [1, 3])
  await new Promise(resolve => setTimeout(resolve, 5))
  w.on['agent/inbox/inserted']!({ agent: w.helper, message: { source: { kind: 'user' } } })
  w.on['agent/inbox/inserted']!({ agent: w.lead, message: { source: { kind: 'agent-message' } } })
  assert.equal(await Promise.race([written, new Promise(resolve => setTimeout(resolve, 20, 'waits'))]), 'waits')
  w.on['agent/inbox/inserted']!({ agent: w.lead, message: { source: { kind: 'user' } } })
  assert.equal((await written)?.kind, 'retry')

  const closed = w.fail(w.lead, [1, 4])
  await new Promise(resolve => setTimeout(resolve, 5))
  w.dispose()
  assert.equal(await closed, undefined)
})

test('the waits from the environment, or the product\'s', () => {
  assert.deepEqual(readWaits({ OS_OPTICS_MODEL_WAIT_MS: '10,20,0' }), { firstMs: 10, longestMs: 20, totalMs: 0 })
  for (const bad of ['', '10', '20,10,30', 'a,b,c', '10,20,-1', '1,2,3,4']) assert.equal(readWaits({ OS_OPTICS_MODEL_WAIT_MS: bad }), WAITS, bad)
})

test('the run status says that the work waits, only while it does', () => {
  const p = modelWaitProjection
  const wait = p.apply(false, { type: 'llm/retry', data: { delayMs: 15_000 } })
  assert.equal(wait, true)
  assert.equal(p.apply(false, { type: 'llm/retry', data: { delayMs: 500 } }), false)
  for (const type of ['llm/retry-started', 'turn/end']) assert.equal(p.apply(true, { type, data: {} }), false)
  const facts = { needsInput: false, running: true, error: false, used: true, outcome: null, waiting: true }
  assert.equal(sessionRunStatus(facts), 'waiting')
  assert.equal(sessionRunStatus({ ...facts, needsInput: true }), 'needs-input')
  assert.equal(sessionRunStatus({ ...facts, running: false }), 'ready')
})
