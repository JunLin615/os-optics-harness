/**
 * "Stop all work in this conversation" in the real pinned runtime with the product composition and the
 * deterministic mock model. No browser, no paid calls.
 *
 * A lead starts a real helper whose shell call blocks (`sleep`), and itself blocks in a shell call, so both are inside
 * a turn; the user also queued a message to the lead. An unrelated conversation works in a shell call, and another
 * unrelated conversation has a helper of its own working in the background. Then the route stops the first design:
 *
 * - every helper of that conversation and its lead end (`turn/end` aborted by the user), the answer says so per helper,
 *   the status route sees nothing active, and nothing is archived;
 * - the helper's late result reaches the lead and the queued message wakes it, but no step and no model request
 *   follows (the turn ends `blocked`), also after a wait;
 * - the unrelated conversation and the unrelated background helper keep running and finish normally;
 * - a second stop is idempotent; a helper's id is refused (`not-a-root`);
 * - the user's next message to the lead continues the design: the held result and the queued message are read then.
 *
 * Then, in another conversation, commands that outlive their calls: those moved to the background at their time limit
 * (the lead's and a helper's) end with their child processes, one started in the background on purpose goes on. The
 * status counts such a command of a lead that works alone, but not its running call or its job started on purpose.
 *
 * The plugin tarball comes from `OS_OPTICS_WB_TARBALL`, else this test builds and packs it.
 */
import { after, before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
// @ts-expect-error -- plain ESM harness without declarations
import { PKG_DIR, startWorkbenchRuntime } from '../harness/runtime.mjs'
import { program, sh, SHELL } from '../support/agent-shell.ts'
import { pluginTarball } from '../support/plugin-tarball.ts'
// @ts-expect-error -- plain ESM fixture without declarations
import { scriptMarker } from '../fixtures/mock-model/server.mjs'
import { DESIGN_STOP_PATH } from '../../src/design-stop-contract.ts'
import { LEAD_PRESET } from '../../src/policy.ts'

type Rec = { seq: number; time: number; type: string; data?: any }
interface Runtime {
  origin: string
  cookie: string
  api(namespace: string, method: string, request?: unknown, options?: { args?: unknown }): Promise<any>
  registration: { workspace: { workspaceId: string } }
  addWorkspace(options: { name: string }): Promise<{ workspaceId: string; path: string }>
  sessionTrace(sessionId: string): Rec[]
  childTraces(sessionId: string): { sessionId: string; parentSessionId: string; trace: Rec[] }[]
  waitForTrace(sessionId: string, predicate: (records: Rec[]) => boolean, options?: { timeoutMs?: number; intervalMs?: number }): Promise<Rec[]>
  mock: { requests(): { seq: number; classification: string }[]; bodies(): { messages?: { role: string }[] }[] }
  restart(): Promise<void>
  dshLog(): string
  stop(): Promise<void>
}

const TIMEOUT = 600_000

function tarball(): string {
  return pluginTarball()
}

/**
 * A new conversation of the lead preset.
 * @param own - in a workspace of its own. The conversations of this file would else share one workspace, and the first
 *   writes of every conversation after the first would be refused until it chose a requirement, which is not
 *   what these tests are about.
 */
async function create(rt: Runtime, own?: string): Promise<string> {
  const workspaceId = own === undefined ? rt.registration.workspace.workspaceId : (await rt.addWorkspace({ name: own })).workspaceId
  const { sessionId } = await rt.api('session', 'create', { workspaceId, agentPreset: LEAD_PRESET })
  return sessionId
}
async function prompt(rt: Runtime, sessionId: string, text: string): Promise<void> {
  await rt.api('session', 'prompt', { requestId: randomUUID(), sessionId, mode: 'queue', content: [{ type: 'text', text }] })
}
async function until<T>(read: () => Promise<T> | T, ok: (value: T) => boolean, label: string, ms = 60_000): Promise<T> {
  const deadline = Date.now() + ms
  for (;;) {
    const value = await read()
    if (ok(value)) return value
    if (Date.now() > deadline) throw new Error(`${label}: still ${JSON.stringify(value)?.slice(0, 2000)}`)
    await new Promise(r => setTimeout(r, 200))
  }
}
async function route(rt: Runtime, action: 'status' | 'stop', rootSessionId: string): Promise<{ status: number; body: any }> {
  const response = await fetch(`${rt.origin}${DESIGN_STOP_PATH}`, {
    method: 'POST', headers: { cookie: rt.cookie, 'content-type': 'application/json' }, body: JSON.stringify({ action, rootSessionId }),
  })
  return { status: response.status, body: await response.json() }
}

/** A helper (subagent of the lead) whose only step is a long shell call, then a final report. */
function helperCall(name: string, seconds: number, final: string) {
  const child = scriptMarker({ steps: [[sh(`sleep ${seconds}`)]], final })
  return { tool: 'subagent', args: { description: `Team helper ${name}`, name, agent_preset: 'os-optics-commander', prompt: `Run the ${name} step. ${child}` } }
}
const turnStarts = (trace: Rec[]) => trace.filter(r => r.type === 'turn/start').length
const steps = (trace: Rec[], fromSeq: number) => trace.filter(r => r.type === 'step/start' && r.seq > fromSeq)
const ends = (trace: Rec[], fromSeq = -1) => trace.filter(r => r.type === 'turn/end' && r.seq > fromSeq).map(r => r.data?.reason)
const lastSeqOf = (trace: Rec[]) => trace.at(-1)?.seq ?? 0
const running = (trace: Rec[]) => turnStarts(trace) > trace.filter(r => r.type === 'turn/end').length
const userTexts = (trace: Rec[], fromSeq: number) => trace.filter(r => r.type === 'user/message' && r.seq > fromSeq)
  .map(r => JSON.stringify(r.data?.content ?? r.data))

describe('Stop all work in this conversation in the product composition', { timeout: TIMEOUT }, () => {
  let rt: Runtime
  before(async () => {
    rt = await startWorkbenchRuntime({ label: 'design-stop', pluginTarball: tarball(), composition: true }) as Runtime
  }, { timeout: TIMEOUT })
  after(async () => { await rt?.stop() })

  test('stops the lead and its helpers, holds late wakes, leaves unrelated work running, and continues on the next message', async () => {
    // ---- the design to stop: a lead that blocks in a shell call while its helper blocks in one too ----
    const lead = await create(rt)
    await prompt(rt, lead, `Design a relay. ${scriptMarker({
      steps: [[helperCall('sleeper', 300, 'SLEEPER DONE.')], [sh('sleep 300')]],
      final: 'LEAD DONE.',
    })}`)
    // ---- unrelated: a conversation working in a shell call, and one whose helper works in the background ----
    const busy = await create(rt, 'unrelated-busy')
    await prompt(rt, busy, `Unrelated work. ${scriptMarker({ steps: [[sh('sleep 25')]], final: 'BUSY DONE.' })}`)
    const background = await create(rt, 'unrelated-team')
    await prompt(rt, background, `Unrelated team. ${scriptMarker({ steps: [[helperCall('worker', 25, 'WORKER DONE.')]], final: 'BACKGROUND LEAD DONE.' })}`)

    const child = await until(() => rt.childTraces(lead).find(c => c.trace.some(r => r.type === 'tool/call' && r.data?.name === SHELL)),
      c => c !== undefined, 'the helper is in its shell call')
    await until(() => rt.sessionTrace(lead), t => t.filter(r => r.type === 'tool/call' && r.data?.name === SHELL).length === 1, 'the lead is in its shell call')
    const worker = await until(() => rt.childTraces(background).find(c => c.trace.some(r => r.type === 'tool/call' && r.data?.name === SHELL)),
      c => c !== undefined, 'the unrelated helper is in its shell call')
    await until(() => rt.sessionTrace(busy), t => t.some(r => r.type === 'tool/call' && r.data?.name === SHELL), 'the unrelated conversation is in its shell call')
    // The user queued a message while the lead works.
    await prompt(rt, lead, 'QUEUED-BY-USER: also check the stop.')

    const status = await route(rt, 'status', lead)
    assert.equal(status.status, 200)
    assert.equal(status.body.rootRunning, true)
    assert.equal(status.body.activeCount, 1)
    assert.equal(status.body.active[0].id, child!.sessionId)
    assert.equal(status.body.active[0].name, 'sleeper')
    assert.equal(status.body.stopped, false)
    // A helper is not a conversation: refused, nothing stops.
    const refused = await route(rt, 'stop', child!.sessionId)
    assert.deepEqual([refused.status, refused.body.error], [400, 'not-a-root'])
    assert.equal(running(rt.sessionTrace(child!.sessionId)), true)

    // ---- Stop all work in this conversation ----
    const leadMark = lastSeqOf(rt.sessionTrace(lead))
    const childMark = lastSeqOf(rt.sessionTrace(child!.sessionId))
    const stop = await route(rt, 'stop', lead)
    assert.equal(stop.status, 200, JSON.stringify(stop.body))
    assert.equal(stop.body.root, 'stopped')
    assert.deepEqual(stop.body.helpers.map((h: any) => [h.id, h.name, h.outcome]), [[child!.sessionId, 'sleeper', 'stopped']])
    assert.deepEqual(stop.body.counts, { 'stopped': 1, 'already-finished': 0, 'stopping': 0, 'failed': 0 })

    // Every member ended, aborted by the user.
    const childTrace = await rt.waitForTrace(child!.sessionId, t => !running(t), { timeoutMs: 30_000 })
    assert.deepEqual(ends(childTrace, childMark).at(-1), { kind: 'aborted', reason: { kind: 'user' } })
    // The lead's turn ended as the user's Stop ends it; then the helper's late result and the queued message woke it,
    // and each wake ended `blocked` without a step: no model request.
    const leadTrace = await rt.waitForTrace(lead, t => ends(t, leadMark).filter(r => r?.kind === 'blocked').length >= 1 && !running(t), { timeoutMs: 30_000 })
    assert.deepEqual(ends(leadTrace, leadMark)[0], { kind: 'aborted', reason: { kind: 'user' } })
    // Wait long enough for anything late to arrive, then check again.
    await new Promise(r => setTimeout(r, 6000))
    const leadLater = rt.sessionTrace(lead)
    const childLater = rt.sessionTrace(child!.sessionId)
    assert.deepEqual(steps(leadLater, leadMark), [], 'the lead made no model step after the stop')
    assert.deepEqual(steps(childLater, childMark), [], 'the helper made no model step after the stop')
    assert.equal(running(leadLater), false)
    assert.equal(running(childLater), false)
    assert.ok(ends(leadLater, leadMark).slice(1).every(r => r?.kind === 'blocked'), JSON.stringify(ends(leadLater, leadMark)))
    // No helper was started after the stop.
    assert.equal(rt.childTraces(lead).length, 1)
    const after = await route(rt, 'status', lead)
    assert.deepEqual([after.body.rootRunning, after.body.activeCount, after.body.stopped], [false, 0, true])
    // Not archived.
    const workspaces = await rt.api('workspace', 'list', undefined, { args: {} }).catch(() => undefined)
    if (workspaces !== undefined) assert.ok(!JSON.stringify(workspaces).includes(`"archivedSessionIds":["${lead}`), 'the conversation is not archived')

    // ---- unrelated work kept running and finishes normally ----
    assert.equal(running(rt.sessionTrace(busy)), true, 'the unrelated conversation still runs')
    assert.equal(running(rt.sessionTrace(worker!.sessionId)), true, 'the unrelated background helper still runs')
    const busyTrace = await rt.waitForTrace(busy, t => ends(t).length >= 1 && !running(t), { timeoutMs: 90_000 })
    assert.deepEqual(ends(busyTrace).at(-1), { kind: 'completed' })
    assert.ok(JSON.stringify(busyTrace).includes('BUSY DONE.'))
    const workerTrace = await rt.waitForTrace(worker!.sessionId, t => ends(t).length >= 1 && !running(t), { timeoutMs: 90_000 })
    assert.deepEqual(ends(workerTrace).at(-1), { kind: 'completed' })
    assert.ok(JSON.stringify(workerTrace).includes('WORKER DONE.'))

    // ---- idempotent ----
    const again = await route(rt, 'stop', lead)
    assert.equal(again.status, 200)
    assert.equal(again.body.root, 'already-finished')
    assert.deepEqual(again.body.helpers, [])
    assert.deepEqual(again.body.counts, { 'stopped': 0, 'already-finished': 1, 'stopping': 0, 'failed': 0 })
    assert.deepEqual(steps(rt.sessionTrace(lead), leadMark), [])

    // ---- the user's next message continues the design, with the held result and the queued message ----
    const resumeMark = lastSeqOf(rt.sessionTrace(lead))
    await prompt(rt, lead, 'CONTINUE-BY-USER: carry on.')
    const resumed = await rt.waitForTrace(lead, t => steps(t, resumeMark).length >= 1 && !running(t)
      && userTexts(t, resumeMark).some(x => x.includes('CONTINUE-BY-USER')), { timeoutMs: 60_000 })
    const read = userTexts(resumed, resumeMark).join('\n')
    assert.ok(read.includes('QUEUED-BY-USER'), 'the queued message was kept and is read now')
    assert.ok(read.includes('SLEEPER') || read.includes('sleeper'), `the helper's held result is read now: ${read.slice(0, 2000)}`)
    assert.equal((await route(rt, 'status', lead)).body.stopped, false)
  })

  test('stop before first step releases capacity and delivers only the new instruction live and after restart', async () => {
    const original = 'CANCELLED-ASSIGNMENT'
    const task = original + ' ' + scriptMarker({
      steps: [[{ tool: 'todo_write', args: { todos: [{ content: 'old marker', status: 'completed' }] } }]], final: 'OLD DONE.',
    })
    const helper = (name: string, prompt: string) => ({
      tool: 'subagent', args: { name, description: name, agent_preset: 'os-optics-staff', prompt },
    })
    const list = { tool: 'list_agents', args: {} }
    // Race actual admission, with a larger batch if the host has already entered the steps.
    for (const count of [6, 12, 16]) {
      const lead = await create(rt)
      await prompt(rt, lead, scriptMarker({
        steps: [Array.from({ length: count }, (_, i) => helper('prior' + i, task))], final: 'LAUNCHED.',
      }))
      const accepted = await rt.waitForTrace(lead, t => t.filter(r => r.type === 'tool/result').length >= count, { intervalMs: 2 })
      const stop = await route(rt, 'stop', lead)
      assert.equal(stop.status, 200)
      assert.ok(accepted.filter(r => r.type === 'tool/result').every(r => !r.data.message.isError))
      assert.equal((await route(rt, 'status', lead)).body.activeCount, 0)
      const children = rt.childTraces(lead)
      const early = children.filter(c => steps(c.trace, -1).length === 0 && ends(c.trace).at(-1)?.kind === 'aborted')
      if (early.length < 2) continue

      const statusOnly = async (childSessionId: string) => {
        const mark = rt.mock.bodies().length
        const text = 'STATUS-ONLY. Do not resume or call tools. ' + scriptMarker({ steps: [], final: 'STATUS.' })
        await rt.api('subagents', 'prompt', {
          requestId: randomUUID(), childSessionId, delivery: 'queue', content: [{ type: 'text', text }],
        })
        const trace = await rt.waitForTrace(childSessionId, t => !running(t) && userTexts(t, -1).some(s => s.includes('STATUS-ONLY')))
        const requests = rt.mock.bodies().slice(mark)
          .map(b => JSON.stringify(b.messages?.filter(m => m.role === 'user') ?? []))
          .filter(s => s.includes(original) || s.includes('STATUS-ONLY'))
        assert.match(requests[0] ?? '', /STATUS-ONLY/)
        assert.ok(!requests.some(s => s.includes(original)))
        assert.ok(!trace.some(r => r.type === 'tool/call'))
        assert.equal(ends(trace).at(-1)?.kind, 'completed')
      }
      const fresh = helper('fresh', scriptMarker({ steps: [], final: 'FRESH DONE.' }))
      await prompt(rt, lead, scriptMarker({ steps: [[list], [fresh]], final: 'CHECKED.' }))
      const checked = await rt.waitForTrace(lead, t => t.filter(r => r.type === 'tool/result').length >= count + 2 && !running(t))
      assert.match(JSON.stringify(checked.filter(r => r.type === 'tool/result').at(count)?.data), /running=0, limit=/)
      await until(() => rt.childTraces(lead), rows => rows.some(c => !children.some(old => old.sessionId === c.sessionId)
        && ends(c.trace).at(-1)?.kind === 'completed' && JSON.stringify(c.trace).includes('FRESH DONE.')), 'replacement finished')
      await statusOnly(early[0]!.sessionId)

      const id = early[1]!.sessionId
      const before = rt.sessionTrace(id)
      assert.equal(steps(before, -1).length, 0)
      await rt.restart()
      await prompt(rt, lead, scriptMarker({ steps: [[list]], final: 'REOPENED.' }))
      await rt.waitForTrace(lead, t => !running(t) && t.some(r => r.type === 'assistant/message' && JSON.stringify(r).includes('REOPENED.')))
      assert.deepEqual(rt.sessionTrace(id).slice(0, before.length), before)
      await statusOnly(id)
      return
    }
    assert.fail('missed the stop-before-first-step window')
  })

  test('a command moved to the background at its time limit ends with its child process; one started there on purpose goes on', async () => {
    const { workspaceId, path: dir } = await rt.addWorkspace({ name: 'moved-commands' })
    const { sessionId: lead } = await rt.api('session', 'create', { workspaceId, agentPreset: LEAD_PRESET })
    // A shell command whose child process, not the command itself, writes the marks.
    const mark = (name: string): string => join(dir, name)
    writeFileSync(join(dir, 'mark.mjs'), "import { appendFileSync } from 'node:fs'\nsetInterval(() => appendFileSync(process.argv[2], '.'), 100)\n")
    writeFileSync(join(dir, 'work.mjs'), "import { spawn } from 'node:child_process'\nimport { join } from 'node:path'\n"
      + "spawn(process.execPath, [join(import.meta.dirname, 'mark.mjs'), process.argv[2]], { stdio: 'ignore' })\nsetInterval(() => {}, 1000)\n")
    const work = (name: string, extra: Record<string, unknown>) =>
      sh(`${program(process.execPath)} "${join(dir, 'work.mjs')}" "${mark(name)}"`, extra)
    const size = (name: string): number => (existsSync(mark(name)) ? statSync(mark(name)).size : 0)
    const child = scriptMarker({ steps: [[work('helper', { timeoutMs: 2000 })], [sh('sleep 300')]], final: 'HELPER DONE.' })
    await prompt(rt, lead, `Optimize. ${scriptMarker({
      steps: [[{ tool: 'subagent', args: { description: 'Team helper optimizer', name: 'optimizer', agent_preset: 'os-optics-commander', prompt: `Optimize. ${child}` } }],
        [work('viewer', { run_in_background: true })], [work('lead', { timeoutMs: 2000 })], [sh('sleep 300')]],
      final: 'LEAD DONE.',
    })}`)
    const names = ['helper', 'viewer', 'lead']
    await until(() => [rt.sessionTrace(lead), ...rt.childTraces(lead).map(c => c.trace)],
      traces => traces.filter(t => t.some(r => r.type === 'tool/call' && r.data?.arguments?.includes('sleep 300'))).length === 2, 'both went on to their next command')
    await until(() => names.map(size), sizes => sizes.every(n => n > 0), 'all three commands work')

    assert.equal((await route(rt, 'status', lead)).body.movedCommands, 2)
    const stop = await route(rt, 'stop', lead)
    assert.equal(stop.body.root, 'stopped', JSON.stringify(stop.body))
    const after = await until(() => route(rt, 'status', lead), s => !s.body.rootRunning && s.body.backgroundJobs === 1,
      'the lead ended, and only the job started on purpose still runs', 30_000)
    assert.deepEqual([after.body.stopped, after.body.movedCommands], [true, undefined])
    const before = names.map(size)
    await until(() => size('viewer'), n => n > before[1]!, 'the job started on purpose still works')
    await new Promise(r => setTimeout(r, 1000))
    assert.deepEqual([size('helper'), size('lead')], [before[0], before[2]], 'the child processes ended too')
    // The next message starts from the truth: the lead is told that its command was stopped.
    await prompt(rt, lead, 'CONTINUE-BY-USER: carry on.')
    await until(() => userTexts(rt.sessionTrace(lead), 0).join('\n'), texts => /the user stopped all work in this conversation/.test(texts), 'the lead reads that its command was stopped')
  })

  test('a lead that works alone: its command counts once it was moved to the background, and the stop ends it', async () => {
    const lead = await create(rt, 'alone')
    await prompt(rt, lead, `Optimize. ${scriptMarker({ steps: [[sh('sleep 300', { run_in_background: true })], [sh('sleep 300', { timeoutMs: 5000 })]], final: 'LEAD DONE.' })}`)
    const registered = (trace: Rec[]) => trace.filter(r => r.type === 'job/registered').length
    await rt.waitForTrace(lead, t => registered(t) === 2, { timeoutMs: 60_000 })
    const during = await route(rt, 'status', lead)
    assert.deepEqual([during.body.rootRunning, during.body.movedCommands], [true, undefined], 'an ordinary call')
    await rt.waitForTrace(lead, t => ends(t).length === 1, { timeoutMs: 60_000 })
    const after = await route(rt, 'status', lead)
    assert.deepEqual([after.body.rootRunning, after.body.activeCount, after.body.movedCommands], [false, 0, 1])
    await route(rt, 'stop', lead)
    const stopped = await until(() => route(rt, 'status', lead), s => s.body.backgroundJobs === 1, 'the command ended')
    assert.deepEqual([stopped.body.stopped, stopped.body.movedCommands], [true, undefined])
  })

  test('Harness #38: Stop, then Stop and archive, undo and reopen: the stop holds, no observer wake, never a completed design', async () => {
    // A lead with a helper bound to a Kit task (so the team observer would notify the lead when it stops) that blocks
    // in a shell call, and the lead itself blocks in one.
    const lead = await create(rt, 'harness-38')
    const child = scriptMarker({ steps: [[sh('sleep 300')]], final: 'TASK DONE.' })
    await prompt(rt, lead, `Design a relay. ${scriptMarker({
      steps: [[{ tool: 'subagent', args: { description: 'Team helper relay', name: 'relay', agent_preset: 'os-optics-commander',
        prompt: `Read .os-optics/team/briefs/tactical-commander-relay-1.md and follow it. ${child}` } }], [sh('sleep 300')]],
      final: 'LEAD DONE.',
    })}`)
    const helper = await until(() => rt.childTraces(lead).find(c => c.trace.some(r => r.type === 'tool/call' && r.data?.name === SHELL)),
      c => c !== undefined, 'the helper is in its shell call')
    await until(() => rt.sessionTrace(lead), t => t.filter(r => r.type === 'tool/call' && r.data?.name === SHELL).length === 1, 'the lead is in its shell call')
    // 1. The runtime's own Stop on the lead: its turn ends, the helper keeps working.
    const stopMark = lastSeqOf(rt.sessionTrace(lead))
    await rt.api('session', 'cancel', { sessionId: lead })
    await rt.waitForTrace(lead, t => ends(t, stopMark).length >= 1 && !running(t), { timeoutMs: 30_000 })
    assert.equal(running(rt.sessionTrace(helper!.sessionId)), true, 'the helper still works after the lead\'s Stop')
    // 2. Stop and archive: the runtime stops the helper; the plugin records a user stop of the conversation.
    const archiveMark = lastSeqOf(rt.sessionTrace(lead))
    await rt.api('workspace', 'archiveSession', { sessionId: lead, stopActivity: true })
    await rt.waitForTrace(helper!.sessionId, t => !running(t), { timeoutMs: 30_000 })
    await new Promise(r => setTimeout(r, 4000))
    const archived = rt.sessionTrace(lead)
    const wakes = ends(archived, archiveMark)
    process.stdout.write(`# #38 evidence: lead turns after Stop and archive: ${JSON.stringify(wakes)}; plugin notices: ${
      JSON.stringify(archived.filter(r => r.seq > archiveMark && r.type === 'user/message').map(r => r.data?.source?.kind))}\n`)
    // Any later turn is a held wake (`blocked`, no step, no model request); none comes from the team observer's
    // "helper stopped" notice (it never wakes an archived or stopped conversation).
    assert.deepEqual(steps(archived, archiveMark), [])
    assert.ok(wakes.every(r => r?.kind === 'blocked'), JSON.stringify(wakes))
    assert.ok(wakes.length <= 1, `at most the runtime's own settlement wake: ${JSON.stringify(wakes)}`)
    assert.equal(JSON.stringify(archived.slice(archived.findIndex(r => r.seq > archiveMark))).includes('os-optics-team-child-failed'), false)
    const held = await route(rt, 'status', lead)
    assert.equal(held.body.stopped, true)
    assert.equal(typeof held.body.stoppedAt, 'string')
    // 3. Undo archive and reopen later: still stopped (never "completed"), nothing woke.
    const undoMark = lastSeqOf(rt.sessionTrace(lead))
    await rt.api('workspace', 'unarchiveSession', { sessionId: lead })
    await new Promise(r => setTimeout(r, 3000))
    assert.deepEqual(ends(rt.sessionTrace(lead), undoMark), [], 'no turn after the undo')
    const reopened = await route(rt, 'status', lead)
    assert.deepEqual([reopened.body.stopped, reopened.body.stoppedAt, reopened.body.rootRunning], [true, held.body.stoppedAt, false])
    // 4. The user's next message continues the conversation.
    const resumeMark = lastSeqOf(rt.sessionTrace(lead))
    await prompt(rt, lead, 'CONTINUE-AFTER-UNDO: carry on.')
    await rt.waitForTrace(lead, t => steps(t, resumeMark).length >= 1 && !running(t), { timeoutMs: 60_000 })
    assert.equal((await route(rt, 'status', lead)).body.stopped, false)
  })
})
