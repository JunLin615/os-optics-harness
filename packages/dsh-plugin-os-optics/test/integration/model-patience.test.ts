/**
 * Work that waits for a model that is away (src/model-patience.ts), in the real pinned runtime with the product
 * composition, the runtime's own retry policy and the mock model. No browser, no paid calls. The waits are shortened;
 * the runtime's own five retries take their 15 seconds first. That a provider policy of the user decides alone is
 * covered in `test/e2e/chat-errors.spec.ts`, where the same outage ends the turn.
 */
import { after, before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
// @ts-expect-error -- plain ESM harness without declarations
import { startWorkbenchRuntime } from '../harness/runtime.mjs'
import { sh } from '../support/agent-shell.ts'
import { pluginTarball } from '../support/plugin-tarball.ts'
// @ts-expect-error -- plain ESM fixture without declarations
import { scriptMarker } from '../fixtures/mock-model/server.mjs'
import { WAITS_ENV } from '../../src/model-patience.ts'
import { MODEL_WAIT_KEY, RUN_OUTCOME_KEY } from '../../src/run-outcome.ts'
import { DESIGN_STOP_PATH } from '../../src/design-stop-contract.ts'
import { LEAD_PRESET } from '../../src/policy.ts'

type Rec = { seq: number; time: number; type: string; data?: any }
interface Answer { only: string; status?: number; message?: string; headers?: Record<string, string>; partial?: string }
interface Runtime {
  origin: string
  cookie: string
  api(namespace: string, method: string, request?: unknown): Promise<any>
  addWorkspace(options: { name: string }): Promise<{ workspaceId: string; path: string }>
  sessionTrace(sessionId: string): Rec[]
  childTraces(sessionId: string): { sessionId: string; trace: Rec[] }[]
  waitForTrace(sessionId: string, predicate: (records: Rec[]) => boolean, options?: { timeoutMs?: number }): Promise<Rec[]>
  mock: { outage(on: boolean, answer?: Answer): void; bodies(): unknown[] }
  restart(options?: { crash?: boolean }): Promise<void>
  stop(): Promise<void>
}
const TIMEOUT = 300_000
/** The runtime gives up after this many retries. */
const THEIRS = 5
const endings = (trace: Rec[]) => trace.filter(r => r.type === 'turn/end').map(r => r.data?.reason?.kind)
const retries = (trace: Rec[]) => trace.filter(r => r.type === 'llm/retry').map(r => r.data)
const waits = (trace: Rec[]) => retries(trace).some(r => r.retry > THEIRS)
const answers = (trace: Rec[]) => trace.filter(r => r.type === 'assistant/message').map(r => JSON.stringify(r.data.message.content))
/** What the commands of a conversation printed, in order. */
const printed = (trace: Rec[]) => trace.filter(r => r.type === 'tool/result').map(r => /\b(one|two|helped)\b/.exec(JSON.stringify(r.data.message.content))?.[0])

describe('a model that is away for a while', { timeout: TIMEOUT }, () => {
  let rt: Runtime
  before(async () => {
    rt = await startWorkbenchRuntime({
      label: 'model-patience', pluginTarball: pluginTarball(), composition: true, runtimeRetry: true, env: { [WAITS_ENV]: '3000,6000,120000' },
    }) as Runtime
  }, { timeout: TIMEOUT })
  after(async () => { await rt?.stop() })

  const say = (sessionId: string, text: string) =>
    rt.api('session', 'prompt', { requestId: randomUUID(), sessionId, mode: 'queue', content: [{ type: 'text', text }] })
  const start = async (name: string, script: unknown): Promise<string> => {
    const { workspaceId } = await rt.addWorkspace({ name: name.toLowerCase() })
    const { sessionId } = await rt.api('session', 'create', { workspaceId, agentPreset: LEAD_PRESET })
    await say(sessionId, `${name}: design a relay. ${scriptMarker(script)}`)
    return sessionId
  }
  const until = (id: string, ok: (trace: Rec[]) => boolean) => rt.waitForTrace(id, ok, { timeoutMs: 90_000 })
  const calls = (trace: Rec[]) => trace.filter(r => r.type === 'tool/call').length
  const design = (action: 'status' | 'stop', rootSessionId: string) => fetch(`${rt.origin}${DESIGN_STOP_PATH}`, {
    method: 'POST', headers: { cookie: rt.cookie, 'content-type': 'application/json' }, body: JSON.stringify({ action, rootSessionId }),
  })
  const projection = async (sessionId: string, key: string) => (await rt.api('session', 'projections', { sessionId })).values[key]
  /** Two commands; the first leaves time to take the model away. */
  const work = (name: string) => ({ steps: [[sh('sleep 3; echo one')], [sh('echo two')]], final: `MOCK-FINAL: ${name} is done.` })
  /** Start work, and take the model away from it during its first command. */
  const interrupted = async (name: string, answer: Omit<Answer, 'only'> = {}) => {
    const id = await start(name, work(name))
    await until(id, t => calls(t) === 1)
    rt.mock.outage(true, { only: name, ...answer })
    return id
  }
  /** The work went on by itself: one turn, each command once, one chain of retries, the answer once. */
  const wentOn = async (name: string, id: string, turns = 1) => {
    const trace = await until(id, t => endings(t).length === turns)
    assert.deepEqual(endings(trace), Array(turns).fill('completed'), name)
    assert.deepEqual([calls(trace), printed(trace)], [2, ['one', 'two']], name)
    assert.equal(new Set(retries(trace).map(r => r.retryId)).size, 1, name)
    assert.deepEqual(retries(trace).map(r => r.retry), retries(trace).map((_, i) => i + 1), name)
    assert.equal(answers(trace).filter(a => a.includes(`${name} is done`)).length, turns, name)
    return trace
  }

  test('the work goes on by itself, a person who has just written is told, and a refused key ends the turn', async () => {
    rt.mock.outage(true, { only: 'HELPER-BRIEF' })
    rt.mock.outage(true, { only: 'JUST-WRITTEN' })
    const [middle, limited, broken, refused, team] = await Promise.all([
      interrupted('MIDDLE'),
      interrupted('LIMITED', { status: 429, message: 'slow down', headers: { 'retry-after': '12' } }),
      interrupted('BROKEN', { partial: 'HALF-AN-ANSWER' }),
      interrupted('REFUSED', { status: 401, message: 'invalid api key' }),
      start('TEAM', { steps: [[{ tool: 'subagent', args: { description: 'Team helper', name: 'helper', agent_preset: 'os-optics-commander',
        prompt: `HELPER-BRIEF: run the step. ${scriptMarker({ steps: [[sh('echo helped')]], final: 'HELPER DONE.' })}` } }]], final: 'NOTED.' }),
    ])
    const written = await start('JUST-WRITTEN', work('JUST-WRITTEN'))

    assert.deepEqual(endings(await until(refused, t => endings(t).length > 0)), ['error'])
    assert.deepEqual(retries(rt.sessionTrace(refused)), [])
    const told = await until(written, t => endings(t).length > 0)
    assert.deepEqual([endings(told), retries(told).length], [['error'], THEIRS])

    await until(middle, waits)
    assert.equal(await projection(middle, RUN_OUTCOME_KEY), null)
    await say(middle, 'QUEUED-MEANWHILE: also check the stop.')
    await until(broken, waits)
    const child = () => rt.childTraces(team)[0]!
    await until(child().sessionId, waits)
    // The lead's conversation says that its helper waits. (Between two waits it asks, for a moment.)
    let waiting: unknown
    for (let i = 0; waiting === undefined && i < 20; i++) {
      waiting = (await (await design('status', team)).json() as { waitingCount?: number }).waitingCount
      if (waiting === undefined) await new Promise(resolve => setTimeout(resolve, 200))
    }
    assert.equal(waiting, 1)
    await until(limited, t => retries(t).length > 0)
    rt.mock.outage(false)

    await wentOn('MIDDLE', middle, 2)
    assert.ok(rt.mock.bodies().some(b => JSON.stringify(b).includes('QUEUED-MEANWHILE')), 'the message is read')
    const pause = retries(await wentOn('LIMITED', limited))[0]
    assert.deepEqual([pause.retry, pause.delayMs >= 12_000, pause.delayMs < 15_000], [1, true, true], 'the server\'s own pause is kept')
    assert.ok(!answers(await wentOn('BROKEN', broken)).some(a => a.includes('HALF')), 'no half answer stays')
    // The helper reports, and its report wakes the lead for its last turn.
    const lead = await until(team, t => endings(t).length === 2)
    assert.deepEqual([endings(child().trace), printed(child().trace), endings(lead)], [['completed'], ['helped'], ['completed', 'completed']])
  })

  test('a stop ends the wait at once, and a crash of the app leaves no work that seems to wait', async () => {
    const [stopped, crashed] = await Promise.all([interrupted('STOPPED'), interrupted('CRASHED')])
    await Promise.all([stopped, crashed].map(id => until(id, waits)))
    // Within a long wait: the second and every later one takes about 6 seconds.
    await until(crashed, t => retries(t).length === THEIRS + 2)
    assert.equal(await projection(crashed, MODEL_WAIT_KEY), true)
    const from = Date.now()
    await design('stop', stopped)
    const trace = await until(stopped, t => endings(t).length === 1)
    assert.deepEqual(endings(trace), ['aborted'])
    assert.ok(trace.at(-1)!.time - from < 2000, 'at once')

    await rt.restart({ crash: true })
    rt.mock.outage(false)
    for (const id of [stopped, crashed]) {
      assert.deepEqual([await projection(id, MODEL_WAIT_KEY), await projection(id, RUN_OUTCOME_KEY)], [false, 'stopped'])
    }
    await say(crashed, 'continue')
    const later = await until(crashed, t => endings(t).at(-1) === 'completed')
    assert.deepEqual([calls(later), printed(later)], [2, ['one', 'two']])
  })
})
