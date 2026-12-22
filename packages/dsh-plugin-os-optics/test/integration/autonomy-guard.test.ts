/**
 * The Autonomous design mode's runtime guard, in a real `dsh web` runtime with the plugin installed and the
 * deterministic mock model (no browser).
 *
 * A model, a call nested in `run_code`, a workflow child and a delegated helper each deliberately ask the user a
 * question. In Autonomous mode (the default: no saved setting) every attempt is denied with the guard's reason,
 * the run goes on to a completed turn and nothing waits for input; the user can still send a message afterwards.
 * In User-Directed mode the same question still blocks the run (input-required), so that mode keeps its interactive
 * capability.
 *
 * The plugin tarball comes from `OS_OPTICS_WB_TARBALL`, else this test builds and packs it.
 */
import { after, before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
// @ts-expect-error -- plain ESM harness without declarations
import { PKG_DIR, startWorkbenchRuntime } from '../harness/runtime.mjs'
import { pluginTarball } from '../support/plugin-tarball.ts'
import { DENIAL_INFO, DENIAL_REASON } from '../../src/autonomy-guard.ts'

type Rec = { seq: number; type: string; data?: any }
interface Runtime {
  api(namespace: string, method: string, request?: unknown): Promise<any>
  registration: { workspace: { workspaceId: string } }
  sessionTrace(sessionId: string): Rec[]
  childTraces(sessionId: string): { sessionId: string; trace: Rec[] }[]
  waitForTrace(sessionId: string, predicate: (records: Rec[]) => boolean, options?: { timeoutMs?: number }): Promise<Rec[]>
  mock: { requests(): { lastRole?: string | null; toolResult?: string | null }[] }
  stop(): Promise<void>
}

const TIMEOUT = 300_000

function tarball(): string {
  return pluginTarball()
}

async function start(rt: Runtime, brief: string, options: { agentPreset?: string } = {}): Promise<string> {
  const { sessionId } = await rt.api('session', 'create', { workspaceId: rt.registration.workspace.workspaceId, ...options })
  await rt.api('session', 'prompt', { requestId: randomUUID(), sessionId, mode: 'queue', content: [{ type: 'text', text: brief }] })
  return sessionId
}

const turnEnds = (trace: Rec[]) => trace.filter(r => r.type === 'turn/end')
const ended = (rt: Runtime, sessionId: string, count = 1) =>
  rt.waitForTrace(sessionId, r => turnEnds(r).length >= count, { timeoutMs: 90_000 })

/**
 * The results of every ask_user_question call in `trace`: top-level calls (`tool/call` then `tool/result`, keyed on
 * `callId`) and calls dispatched from code (`tool/ptc-dispatch`, which carries the result, keyed on `subCallId`).
 */
function askResults(trace: Rec[]): { isError: boolean; text: string; code?: string }[] {
  const ids = new Set<string>()
  for (const r of trace) if (r.type === 'tool/call' && r.data?.name === 'ask_user_question') ids.add(r.data.callId)
  const out = []
  for (const r of trace) {
    if (r.type === 'tool/result' && ids.has(r.data?.message?.toolCallId)) {
      out.push({ isError: r.data.message.isError === true, text: JSON.stringify(r.data.message), code: r.data.error?.code })
    }
    if (r.type === 'tool/ptc-dispatch' && r.data?.name === 'ask_user_question' && typeof r.data?.subCallId === 'string') {
      out.push({ isError: r.data.isError === true, text: JSON.stringify(r.data), code: r.data.error?.code })
    }
  }
  return out
}

function assertDenied(trace: Rec[], label: string) {
  const asked = trace.filter(r => (r.type === 'tool/call' || r.type === 'tool/ptc-dispatch-start') && r.data?.name === 'ask_user_question')
  assert.ok(asked.length > 0, `${label}: the model asked`)
  const results = askResults(trace)
  assert.equal(results.length, asked.length, `${label}: every ask has a result: ${trace.map(r => r.type).join(',')}`)
  for (const result of results) {
    assert.equal(result.isError, true, `${label}: the ask was refused`)
    assert.equal(result.code, DENIAL_INFO.code, `${label}: refused by the guard`)
    assert.ok(result.text.includes('Design mode is Autonomous'), `${label}: with the guard's reason: ${result.text.slice(0, 400)}`)
  }
}

function assertCompleted(trace: Rec[], label: string) {
  const last = turnEnds(trace).at(-1)
  assert.equal(last?.data?.reason?.kind, 'completed', `${label}: the turn completed (${JSON.stringify(last?.data?.reason)})`)
}

describe('Autonomous mode: a deliberate question never blocks the run', { timeout: TIMEOUT }, () => {
  let rt: Runtime
  before(async () => { rt = await startWorkbenchRuntime({ label: 'guard-autonomous', pluginTarball: tarball() }) as Runtime }, { timeout: TIMEOUT })
  after(async () => { await rt?.stop() })

  test('the model asks the user: denied, and the run completes without input', async () => {
    const sessionId = await start(rt, 'Design a relay lens pair. [os-optics-mock:ask-user]')
    const trace = await ended(rt, sessionId)
    assertDenied(trace, 'top level')
    assertCompleted(trace, 'top level')
    const waited = await rt.api('session', 'wait', { sessionId, timeoutMs: 5_000 })
    assert.notEqual(waited.reason, 'input-required')
    assert.deepEqual(waited.state?.pendingInput ?? [], [])
    // The model read the guard's reason as the tool result before it answered.
    assert.ok(rt.mock.requests().some(r => r.lastRole === 'tool' && (r.toolResult ?? '').includes(DENIAL_REASON.slice(0, 60))),
      'the denial reached the model')

    // The user can still step in: a later message runs another turn.
    await rt.api('session', 'prompt', { requestId: randomUUID(), sessionId, mode: 'queue', content: [{ type: 'text', text: 'Also check the field of view.' }] })
    assertCompleted(await ended(rt, sessionId, 2), 'after the user stepped in')
  })

  test('a question asked from code (run_code) is denied', async () => {
    const sessionId = await start(rt, 'Plan the relay. [os-optics-mock:nested-ask]', { agentPreset: 'ptc' })
    const trace = await ended(rt, sessionId)
    assertCompleted(trace, 'run_code')
    assert.ok(trace.some(r => r.type === 'tool/ptc-dispatch-start' && r.data?.name === 'ask_user_question'), 'the code asked')
    assertDenied(trace, 'run_code')
  })

  test('a workflow child that asks is denied, and the workflow completes', async () => {
    const sessionId = await start(rt, 'Survey the candidates. [os-optics-mock:workflow-ask]')
    assertCompleted(await ended(rt, sessionId), 'workflow root')
    const children = rt.childTraces(sessionId)
    assert.ok(children.length > 0, 'the workflow started a child')
    const asking = children.filter(c => c.trace.some(r => r.type === 'tool/call' && r.data?.name === 'ask_user_question'))
    assert.ok(asking.length > 0, 'the child asked')
    for (const child of asking) {
      assertDenied(child.trace, `workflow child ${child.sessionId}`)
      assertCompleted(child.trace, `workflow child ${child.sessionId}`)
    }
  })

  test('a delegated helper (subagent) that asks is denied and finishes its work', async () => {
    const sessionId = await start(rt, 'Lead the relay design. [os-optics-mock:subagent-ask]')
    assertCompleted(await ended(rt, sessionId), 'lead')
    let children: { sessionId: string; trace: Rec[] }[] = []
    const deadline = Date.now() + 90_000
    while (Date.now() < deadline) {
      children = rt.childTraces(sessionId)
      if (children.some(c => turnEnds(c.trace).length > 0)) break
      await new Promise(r => setTimeout(r, 200))
    }
    const helper = children.find(c => c.trace.some(r => r.type === 'tool/call' && r.data?.name === 'ask_user_question'))
    assert.ok(helper !== undefined, `the helper asked (children: ${children.length})`)
    assertDenied(helper.trace, 'helper')
    assertCompleted(helper.trace, 'helper')
  })
})

describe('User-Directed mode keeps the interactive question', { timeout: TIMEOUT }, () => {
  let rt: Runtime
  before(async () => {
    rt = await startWorkbenchRuntime({ label: 'guard-user-directed', pluginTarball: tarball(), designMode: 'user-directed' }) as Runtime
  }, { timeout: TIMEOUT })
  after(async () => { await rt?.stop() })

  test('the same question waits for the user', async () => {
    const sessionId = await start(rt, 'Design a relay lens pair. [os-optics-mock:ask-user]')
    await rt.waitForTrace(sessionId, r => r.some(x => x.type === 'turn/start'), { timeoutMs: 30_000 })
    const waited = await rt.api('session', 'wait', { sessionId, timeoutMs: 45_000 })
    assert.equal(waited.reason, 'input-required')
    assert.ok(waited.state.pendingInput.includes('question'))
    assert.ok(!JSON.stringify(rt.sessionTrace(sessionId)).includes('Design mode is Autonomous'))
    await rt.api('session', 'cancel', { sessionId })
    await ended(rt, sessionId)
  })
})

for (const team_arch of ['off', 'conventional_ma']) {
  test('FAREMA ' + team_arch + ' controls delegation and workflow children in the running host', { timeout: TIMEOUT }, async () => {
    const rt = await startWorkbenchRuntime({
      label: 'farema-' + team_arch, pluginTarball: tarball(), composition: true,
      env: { OS_OPTICS_FAREMA: JSON.stringify({ team_arch }) },
    }) as Runtime
    try {
      for (const scenario of ['subagent-ask', 'workflow-ask']) {
        const id = await start(rt, 'Check the aperture. [os-optics-mock:' + scenario + ']')
        const trace = await ended(rt, id)
        assertCompleted(trace, scenario)
        if (team_arch === 'off') {
          assert.equal(rt.childTraces(id).length, 0)
          assert.ok(trace.some(r => r.type === 'tool/result' && r.data?.error?.code === 'FAREMA_DISABLED'))
        } else {
          // A background helper can still be starting after the lead's first turn ends.
          // Check the actual child turn, including its tool result and completion.
          await rt.waitForTrace(id, () => rt.childTraces(id).length > 0, { timeoutMs: 30_000 })
          const [child] = rt.childTraces(id)
          assert.ok(child, scenario)
          const childTurn = await ended(rt, child.sessionId)
          assertDenied(childTurn, scenario)
          assertCompleted(childTurn, scenario)
        }
      }
    } finally { await rt.stop() }
  })
}

test('FAREMA can enable questions without switching out of autonomous design mode', { timeout: TIMEOUT }, async () => {
  const rt = await startWorkbenchRuntime({
    label: 'farema-interactive', pluginTarball: tarball(),
    env: { OS_OPTICS_FAREMA: '{"unattended":false}' },
  }) as Runtime
  try {
    const id = await start(rt, 'Check the aperture. [os-optics-mock:ask-user]')
    await rt.waitForTrace(id, r => r.some(x => x.type === 'turn/start'), { timeoutMs: 30_000 })
    const waited = await rt.api('session', 'wait', { sessionId: id, timeoutMs: 45_000 })
    assert.equal(waited.reason, 'input-required')
    await rt.api('session', 'cancel', { sessionId: id })
    await ended(rt, id)
  } finally { await rt.stop() }
})
