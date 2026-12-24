/**
 * How a conversation's work ended (src/run-outcome.ts), as the real pinned runtime folds and serves it, with the
 * product composition and the mock model (Harness #38). No browser, no paid calls.
 *
 * - the user's Stop on a lead, then a helper that finishes by itself and wakes the lead for a turn that completes;
 * - a model that fails, a finished answer, and a finished helper;
 * - a restart, then a crash in the middle of a turn: every outcome is what it was, and the cut turn reads stopped;
 * - the user's next message completes the stopped conversation.
 */
import { after, before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
// @ts-expect-error -- plain ESM harness without declarations
import { startWorkbenchRuntime } from '../harness/runtime.mjs'
import { pluginTarball } from '../support/plugin-tarball.ts'
// @ts-expect-error -- plain ESM fixture without declarations
import { scriptMarker } from '../fixtures/mock-model/server.mjs'
import { RUN_OUTCOME_KEY } from '../../src/run-outcome.ts'
import { LEAD_PRESET } from '../../src/policy.ts'

type Rec = { seq: number; type: string; data?: any }
interface Runtime {
  api(namespace: string, method: string, request?: unknown): Promise<any>
  addWorkspace(options: { name: string }): Promise<{ workspaceId: string }>
  sessionTrace(sessionId: string): Rec[]
  childTraces(sessionId: string): { sessionId: string; trace: Rec[] }[]
  waitForTrace(sessionId: string, predicate: (records: Rec[]) => boolean, options?: { timeoutMs?: number }): Promise<Rec[]>
  restart(options?: { crash?: boolean }): Promise<void>
  stop(): Promise<void>
}
const TIMEOUT = 300_000
const sh = (command: string) => ({ tool: 'bash', args: { description: 'OS Optics design step', command } })
const endings = (trace: Rec[]) => trace.filter(r => r.type === 'turn/end').map(r => r.data?.reason?.kind)
const inShell = (trace: Rec[]) => trace.some(r => r.type === 'tool/call' && r.data?.name === 'bash')

describe('the outcome of a conversation in the product composition', { timeout: TIMEOUT }, () => {
  let rt: Runtime
  before(async () => { rt = await startWorkbenchRuntime({ label: 'run-outcome', pluginTarball: pluginTarball(), composition: true }) as Runtime }, { timeout: TIMEOUT })
  after(async () => { await rt?.stop() })

  const say = async (sessionId: string, text: string) => {
    await rt.api('session', 'prompt', { requestId: randomUUID(), sessionId, mode: 'queue', content: [{ type: 'text', text }] })
  }
  const start = async (name: string, text: string): Promise<string> => {
    const { workspaceId } = await rt.addWorkspace({ name })
    const { sessionId } = await rt.api('session', 'create', { workspaceId, agentPreset: LEAD_PRESET })
    await say(sessionId, text)
    return sessionId
  }
  const ended = (sessionId: string, kinds: string[]) =>
    rt.waitForTrace(sessionId, t => endings(t).length >= kinds.length, { timeoutMs: 90_000 }).then(t => { assert.deepEqual(endings(t), kinds) })
  const outcome = async (sessionId: string) => (await rt.api('session', 'projections', { sessionId })).values[RUN_OUTCOME_KEY]

  test('stopped, failed and completed survive later turns, a restart and a crash', async () => {
    const helper = scriptMarker({ steps: [[sh('sleep 8')]], final: 'HELPER DONE.' })
    const [stopped, failed, completed] = await Promise.all([
      start('stopped', `Design a relay. ${scriptMarker({
        steps: [[{ tool: 'subagent', args: { description: 'Team helper', name: 'helper', agent_preset: 'os-optics-commander', prompt: `Run the step. ${helper}` } }], [sh('sleep 300')]],
        final: 'NOTED.',
      })}`),
      start('failed', 'Check the collimator. [os-optics-mock:server-error]'),
      start('completed', 'Check the collimator. [os-optics-mock:harmless-tool]'),
    ])
    await rt.waitForTrace(stopped, inShell, { timeoutMs: 60_000 })
    await rt.api('session', 'cancel', { sessionId: stopped })
    // The helper's report wakes the lead, whose own short turn completes.
    await Promise.all([ended(stopped, ['aborted', 'completed']), ended(failed, ['error']), ended(completed, ['completed'])])
    const child = rt.childTraces(stopped)[0]!.sessionId
    const outcomes = () => Promise.all([stopped, failed, completed, child].map(outcome))
    assert.deepEqual(await outcomes(), ['stopped', 'failed', 'completed', 'completed'])

    await rt.restart()
    assert.deepEqual(await outcomes(), ['stopped', 'failed', 'completed', 'completed'])

    await say(completed, `Go on. ${scriptMarker({ steps: [[sh('sleep 300')]], final: 'LATE.' })}`)
    await rt.waitForTrace(completed, inShell, { timeoutMs: 60_000 })
    await rt.restart({ crash: true })
    assert.deepEqual(await outcomes(), ['stopped', 'failed', 'stopped', 'completed'])

    await say(stopped, 'Carry on. [os-optics-mock:harmless-tool]')
    await ended(stopped, ['aborted', 'completed', 'completed'])
    assert.equal(await outcome(stopped), 'completed')
  })
})
