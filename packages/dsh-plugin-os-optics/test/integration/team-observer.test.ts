/**
 * The team observer and host identity in a real `dsh web` runtime with the product composition (the OS Optics lead,
 * commander and staff presets), the plugin tarball and the deterministic mock model (no browser).
 *
 * Each conversation runs one scripted lead (`SCRIPTS` in the mock) in its own workspace. A PATH shim stands in for
 * `os-optics-kit` (it logs argv and the `DSH_*` identity and keeps the few journal events the observer reads) and a
 * stand-in `scripts/outcome.py` writes an outcome with a given review status. Checked here, as P4 §8 lists them:
 * an uncooperative solo lead that ignores its one checkpoint gets ONE independent review started by the host (the Kit
 * run with the lead's attested identity, then one real fresh `os-optics-staff` child of the lead with the Kit's prompt
 * verbatim) and one notice saying so, still finishes unattended, and never gets a second child (also not after a
 * restart); when the Kit refuses, the lead gets one notice naming the reason and nothing is started or retried; simple
 * direct work gets nothing; User-Directed mode gets nothing; a lead that records "continue alone" is not asked again
 * and gets no host-started review, nor does a lead that delegates after its checkpoint;
 * a lead that delegated a design branch (which satisfies its checkpoint) and then answers after more consequential
 * work without an outcome gets, before its answer stands, one delivery check that starts fresh optical and mission
 * reviewers (two real staff children, each with its own Kit review), never repeated; with its recorded decision or
 * Agent Teams off it gets the unreviewed scope named instead and no helper; a cancelled turn gets nothing;
 * helpers run as distinct agents with their own attested identity; a running helper is never doubled; review briefs
 * go only to fresh staff, who cannot open the team record before their first judgement; a failed bound helper gets
 * its starter one notice; and after an app restart the checkpoint is not repeated, a re-dispatch is refused once and
 * `send_message` resumes the same helper.
 *
 * In Autonomous mode the runtime runs as the packaged app does: `OS_OPTICS_ROOT` names a representative POSIX bundle
 * folder (spaces, parentheses and Unicode in its path) whose `bin/os-optics-kit` stand-in records what the host gave it
 * and runs the shim, so the host-started review goes through the packaged Kit and never through PATH; the stubborn
 * lead's first message carries every character a shell would read. (The Windows layout, the bundle's Python started
 * directly, is executed in test/unit/team-observer.test.ts.) User-Directed mode and the real-Kit run keep the
 * standalone PATH lookup.
 *
 * The plugin tarball comes from `OS_OPTICS_WB_TARBALL`, else this test builds and packs it. With
 * `OS_OPTICS_KIT_BIN_DIR` naming a folder that holds a real `os-optics-kit`, one more test runs the corrective review
 * against that Kit (prepended to PATH instead of the shim).
 */
import { after, before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
// @ts-expect-error -- plain ESM harness without declarations
import { PKG_DIR, startWorkbenchRuntime } from '../harness/runtime.mjs'
import { CHECKPOINT_KIND, CHILD_FAILED_KIND, CORRECTIVE_KIND, DELIVERY_KIND, REVIEW_CHECK_KIND } from '../../src/team-observer.ts'
import { unattendedViolations } from '../support/unattended-audit.ts'
import { HARD_TEXT, packagedRoot } from '../support/packaged-kit.ts'

type Rec = { seq: number; type: string; data?: any; [key: string]: unknown }
interface Workspace { name: string; path: string; workspaceId: string }
interface Runtime {
  api(namespace: string, method: string, request?: unknown, options?: { args?: unknown }): Promise<any>
  addWorkspace(options: { name: string }): Promise<Workspace>
  sessionTrace(sessionId: string): Rec[]
  childTraces(sessionId: string): { sessionId: string; parentSessionId: string; trace: Rec[] }[]
  waitForTrace(sessionId: string, predicate: (records: Rec[]) => boolean, options?: { timeoutMs?: number }): Promise<Rec[]>
  restart(): Promise<void>
  stop(): Promise<void>
}

const TIMEOUT = 600_000
const SHIM_DIR = join(PKG_DIR, 'test/fixtures/kit-shim')
const PATH = [SHIM_DIR, dirname(process.execPath), '/usr/local/bin', '/usr/bin', '/bin'].join(':')

function tarball(): string {
  const given = process.env.OS_OPTICS_WB_TARBALL
  if (given !== undefined && given !== '') return given
  execFileSync(process.execPath, ['scripts/build.mjs'], { cwd: PKG_DIR, stdio: ['ignore', 'ignore', 'inherit'] })
  const out = execFileSync(process.execPath, ['scripts/pack.mjs'], { cwd: PKG_DIR, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] })
  const path = out.trim().split('\n').at(-1) ?? ''
  if (!existsSync(path)) throw new Error(`pack did not produce a tarball: ${out}`)
  process.env.OS_OPTICS_WB_TARBALL = path
  return path
}

async function workspace(rt: Runtime, name: string): Promise<Workspace> {
  const ws = await rt.addWorkspace({ name })
  mkdirSync(join(ws.path, 'scripts'), { recursive: true })
  copyFileSync(join(SHIM_DIR, 'outcome.py'), join(ws.path, 'scripts/outcome.py'))
  copyFileSync(join(SHIM_DIR, 'evaluate.py'), join(ws.path, 'scripts/evaluate.py'))
  return ws
}

async function start(rt: Runtime, ws: Workspace, script: string, text = briefOf(script)): Promise<string> {
  const { sessionId } = await rt.api('session', 'create', { workspaceId: ws.workspaceId, agentPreset: 'os-optics-lead' })
  await prompt(rt, sessionId, script, text)
  return sessionId
}

const briefOf = (script: string) => `Design the optics. [os-optics-mock-team:${script}]`
/** A user request with every character a shell or cmd.exe would read (the mock reads only the marker). */
const hardBriefOf = (script: string) => `${HARD_TEXT} [os-optics-mock-team:${script}]`

async function prompt(rt: Runtime, sessionId: string, script: string, text = briefOf(script)): Promise<void> {
  await rt.api('session', 'prompt', {
    requestId: randomUUID(), sessionId, mode: 'queue', content: [{ type: 'text', text }],
  })
}

/** What the packaged Kit stand-in (`<OS_OPTICS_ROOT>/bin/os-optics-kit`) was given in this workspace. */
function packagedLog(ws: Workspace): { argv: string[]; cwd: string; env: Record<string, string> }[] {
  const file = join(ws.path, '.oso-shim/packaged.jsonl')
  if (!existsSync(file)) return []
  return readFileSync(file, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line))
}

/** Wait until the conversation's root said `final` and every helper's turn ended. */
async function settled(rt: Runtime, sessionId: string, final: RegExp, timeoutMs = 120_000): Promise<Rec[]> {
  const said = (records: Rec[]) => records.some(r => r.type === 'turn/end') && JSON.stringify(records).match(final) !== null
  await rt.waitForTrace(sessionId, said, { timeoutMs })
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const trace = rt.sessionTrace(sessionId)
    const open = rt.childTraces(sessionId).filter(c => !closed(c.trace))
    if (closed(trace) && open.length === 0) return trace
    if (Date.now() > deadline) throw new Error(`not settled: ${open.length} helper(s) still open`)
    await new Promise(resolve => setTimeout(resolve, 200))
  }
}

/**
 * `settled`, and also wait until the host-started reviewer's result reached the lead and the lead's turn for it (if
 * any) ended, so the trace is final.
 */
async function reviewed(rt: Runtime, sessionId: string, final: RegExp, timeoutMs = 120_000): Promise<Rec[]> {
  await settled(rt, sessionId, final, timeoutMs)
  await rt.waitForTrace(sessionId, records => JSON.stringify(records).includes('initial judgement submitted') && closed(records), { timeoutMs })
  return settled(rt, sessionId, final, timeoutMs)
}

/**
 * Wait until `done(trace)` holds, the conversation has `children` helpers, and the root and every helper are closed
 * (a woken turn included), then return the root trace.
 */
async function quiet(rt: Runtime, sessionId: string, done: (records: Rec[]) => boolean, children: number, timeoutMs = 120_000): Promise<Rec[]> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const trace = rt.sessionTrace(sessionId)
    const kids = rt.childTraces(sessionId)
    if (done(trace) && kids.length === children && closed(trace) && kids.every(c => closed(c.trace))) {
      // Settled twice in a row, so a result just delivered has started its turn.
      await new Promise(resolve => setTimeout(resolve, 1500))
      const again = rt.sessionTrace(sessionId)
      if (again.length === trace.length && closed(again)) return again
      continue
    }
    if (Date.now() > deadline) throw new Error(`not quiet: ${kids.length} helper(s), root closed ${closed(trace)}`)
    await new Promise(resolve => setTimeout(resolve, 200))
  }
}

function closed(trace: Rec[]): boolean {
  const starts = trace.filter(r => r.type === 'turn/start').length
  return starts > 0 && trace.filter(r => r.type === 'turn/end').length >= starts
}

const notices = (trace: Rec[], kind: string) => trace.filter(r => r.type === 'user/message' && r.data?.source?.kind === kind)

/** The results of the calls to `tool`, in order: `{ ok, code, text }`. */
function results(trace: Rec[], tool: string): { ok: boolean; code?: string; text: string; seq: number }[] {
  const ids = new Set(trace.filter(r => r.type === 'tool/call' && r.data?.name === tool).map(r => r.data.callId))
  return trace.filter(r => r.type === 'tool/result' && ids.has(r.data?.message?.toolCallId)).map(r => ({
    ok: r.data.message.isError !== true, code: r.data.error?.code ?? r.data.error?.info?.code,
    text: JSON.stringify(r.data.message.content), seq: r.seq,
  }))
}

function shimLog(ws: Workspace): { argv: string[]; cwd: string; env: Record<string, string> }[] {
  const file = join(ws.path, '.oso-shim/kit.jsonl')
  if (!existsSync(file)) return []
  return readFileSync(file, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line))
}

async function audit(rt: Runtime, sessionId: string): Promise<string[]> {
  const [state, wait, projections] = await Promise.all([
    rt.api('session', 'state', { sessionId }),
    rt.api('session', 'wait', { sessionId, timeoutMs: 1500 }).then((w: any) => ({ reason: w?.reason, state: w?.state })),
    rt.api('session', 'projections', { sessionId }),
  ])
  return unattendedViolations({
    sessionId, trace: rt.sessionTrace(sessionId), children: rt.childTraces(sessionId), state, wait, projections,
    observedInteractions: [], inputsAfterSubmit: [], pages: 1,
  })
}

describe('team observer, Autonomous mode', { timeout: TIMEOUT }, () => {
  let rt: Runtime
  // The packaged app's folder: the host must start its Kit, never the one the lead's shell finds on PATH.
  const packaged = packagedRoot(join(mkdtempSync(join(tmpdir(), 'oso-packaged-')), 'OS Optics 光学 (1)'), 'posix')
  before(async () => {
    rt = await startWorkbenchRuntime({
      label: 'team-observer', pluginTarball: tarball(), composition: true, env: { PATH, OS_OPTICS_ROOT: packaged },
    })
  }, { timeout: TIMEOUT })
  after(async () => { await rt?.stop() })

  test('a lead that ignores its checkpoint gets one host-started independent review from a real fresh staff child, once', async () => {
    const ws = await workspace(rt, 'solo')
    const id = await start(rt, ws, 'team-solo', hardBriefOf('team-solo'))
    const trace = await reviewed(rt, id, /it was not independently reviewed/)
    const checkpoints = notices(trace, CHECKPOINT_KIND)
    assert.equal(checkpoints.length, 1, 'exactly one checkpoint')
    const bash = results(trace, 'bash')
    assert.equal(bash.length, 11)
    assert.ok(bash.every(r => r.ok), JSON.stringify(bash))
    // Delivered right after the second branch's result, before the next call's result.
    assert.ok(checkpoints[0]!.seq > bash[1]!.seq && checkpoints[0]!.seq < bash[2]!.seq, 'checkpoint after --branch b')
    const text = JSON.stringify(checkpoints[0]!.data.content)
    assert.match(text, /second design branch \(b\)/)
    assert.match(text, /os-optics-staff/)
    // The lead ignored it (no helper, no review, no strategy) and ran an unmet optimisation: the host acted, once.
    const corrective = notices(trace, CORRECTIVE_KIND)
    assert.equal(corrective.length, 1, 'exactly one corrective notice')
    assert.ok(corrective[0]!.seq > bash[2]!.seq && corrective[0]!.seq < bash[3]!.seq, 'at the step after the optimisation')
    const said = JSON.stringify(corrective[0]!.data.content)
    assert.match(said, /checkpoint got no decision/)
    assert.match(said, /an optimize run left a requirement unmet/)
    assert.match(said, /Kit review R1, reviewer `optical-reviewer`/)
    assert.match(said, /You keep strategic control/)
    // Exactly one real child Session: the staff preset, the Kit's prompt verbatim as its task.
    const children = rt.childTraces(id)
    assert.equal(children.length, 1, 'exactly one host-started child')
    const child = children[0]!
    assert.equal(child.parentSessionId, id)
    assert.equal(child.trace[0]?.agentPreset, 'os-optics-staff')
    const log = shimLog(ws)
    const lead = log.filter(entry => entry.env.DSH_SESSION_ID === id)
    const init = lead.filter(entry => entry.argv[0] === 'team' && entry.argv[1] === 'init')
    const reviewStart = lead.filter(entry => entry.argv.slice(0, 4).join(' ') === 'team review start optical')
    assert.equal(init.length, 1, 'team init once (no record existed)')
    assert.deepEqual(init[0]!.argv, ['team', 'init', '--text', hardBriefOf('team-solo'), '--source', "the user's first message (recorded by the OS Optics host)"])
    assert.equal(reviewStart.length, 1, 'one review start')
    // Both host calls went through the packaged app's own Kit (argv as given, in the workspace, as the lead); the
    // lead's own shell calls used PATH.
    const viaPackaged = packagedLog(ws)
    assert.deepEqual(viaPackaged.map(entry => entry.argv), [init[0]!.argv, reviewStart[0]!.argv])
    for (const entry of viaPackaged) {
      assert.equal(entry.cwd, reviewStart[0]!.cwd)
      assert.equal(entry.env.DSH_SESSION_ID, id)
      assert.equal(entry.env.DSH_OSO_PRESET, 'os-optics-lead')
      assert.equal(entry.env.OS_OPTICS_ROOT, packaged)
    }
    const kitPrompt = `Read .os-optics/team/reviews/R1/brief-initial.md and follow it. Work in ${reviewStart[0]!.cwd}. [os-optics-mock-team:host-review]`
    const task = child.trace.find(r => r.type === 'user/message')
    assert.ok((task?.data?.content ?? []).some((part: any) => part?.text === kitPrompt), JSON.stringify(task?.data?.content))
    // The host's Kit calls carry the lead's attested identity, like the lead's own calls.
    for (const entry of lead) {
      assert.equal(entry.env.DSH_OSO_ROOT_SESSION_ID, id)
      assert.equal(entry.env.DSH_OSO_PRESET, 'os-optics-lead')
      assert.equal(entry.env.DSH_OSO_CONTEXT, 'root')
      assert.equal(entry.env.DSH_OSO_PARENT_SESSION_ID, undefined)
    }
    assert.equal(lead[0]!.env.DSH_OSO_REVIEW_EXPECTED, undefined)
    assert.equal(lead.at(-1)!.env.DSH_OSO_REVIEW_EXPECTED, '1')
    // The reviewer's own Kit call: a fresh staff helper of the same conversation, not the starter.
    const own = log.filter(entry => entry.env.DSH_SESSION_ID === child.sessionId)
    assert.deepEqual(own.map(entry => entry.argv.slice(0, 5).join(' ')), ['team review submit R1 initial'])
    for (const entry of own) {
      assert.equal(entry.env.DSH_OSO_PRESET, 'os-optics-staff')
      assert.equal(entry.env.DSH_OSO_CONTEXT, 'fresh')
      assert.equal(entry.env.DSH_OSO_ROOT_SESSION_ID, id)
      assert.equal(entry.env.DSH_OSO_PARENT_SESSION_ID, id)
      assert.equal(entry.env.DSH_OSO_AGENT_NAME, 'optical-reviewer')
    }
    assert.deepEqual([...new Set(log.map(entry => entry.env.DSH_SESSION_ID))].sort(), [id, child.sessionId].sort())
    // It is bound to review R1: before its first judgement it could not open the team record.
    const reads = results(child.trace, 'read')
    assert.equal(reads.length, 1)
    assert.equal(reads[0]!.code, 'REVIEW_STAGE_ONE', JSON.stringify(reads[0]))
    // The lead kept working to the end (every further signal: no second child, no second notice), and the reviewer's
    // result reached it.
    assert.equal(notices(trace, REVIEW_CHECK_KIND).length, 1, 'exactly one review check')
    assert.match(JSON.stringify(notices(trace, REVIEW_CHECK_KIND)[0]!.data.content), /UNREVIEWED/)
    // The outcome path is the review check's: no delivery check at the answer.
    assert.equal(notices(trace, DELIVERY_KIND).length, 0)
    assert.ok(JSON.stringify(trace).includes('host-started review R1: initial judgement submitted'), 'the review result reached the lead')
    assert.equal(trace.filter(r => r.type === 'turn/end').at(-1)?.data?.reason?.kind, 'completed')
    assert.deepEqual(await audit(rt, id), [])
  })

  test('when the Kit refuses to open the review, the lead gets one notice with the reason; nothing starts or retries', async () => {
    const ws = await workspace(rt, 'refused')
    mkdirSync(join(ws.path, '.oso-shim'), { recursive: true })
    writeFileSync(join(ws.path, '.oso-shim/refuse-review-start'), '')
    const id = await start(rt, ws, 'team-solo')
    const trace = await settled(rt, id, /it was not independently reviewed/)
    assert.equal(notices(trace, CHECKPOINT_KIND).length, 1)
    const corrective = notices(trace, CORRECTIVE_KIND)
    assert.equal(corrective.length, 1)
    const said = JSON.stringify(corrective[0]!.data.content)
    assert.match(said, /`os-optics-kit team review start optical` failed \(exit 4, FIXTURE_REVIEW_REFUSED: the fixture refuses to open a review\)/)
    assert.match(said, /Nothing was started, and OS Optics will not try again/)
    assert.equal(rt.childTraces(id).length, 0, 'no child')
    const starts = shimLog(ws).filter(entry => entry.argv.slice(0, 3).join(' ') === 'team review start')
    assert.equal(starts.length, 1, 'never retried on the later signals')
    assert.equal(trace.filter(r => r.type === 'turn/end').at(-1)?.data?.reason?.kind, 'completed')
    assert.deepEqual(await audit(rt, id), [])
  })

  test('after an app restart the host-started reviewer is not doubled and its notice not repeated', async () => {
    const ws = await workspace(rt, 'corrective-restart')
    const id = await start(rt, ws, 'team-solo')
    await reviewed(rt, id, /it was not independently reviewed/)
    const [reviewer] = rt.childTraces(id)
    assert.ok(reviewer !== undefined)
    await rt.restart()
    await prompt(rt, id, 'team-solo-more')
    const trace = await settled(rt, id, /more solo work after the restart/)
    assert.equal(notices(trace, CHECKPOINT_KIND).length, 1, 'no second checkpoint')
    assert.equal(notices(trace, CORRECTIVE_KIND).length, 1, 'no second corrective notice')
    assert.deepEqual(rt.childTraces(id).map(c => c.sessionId), [reviewer.sessionId], 'still the one reviewer')
    assert.equal(shimLog(ws).filter(entry => entry.argv.slice(0, 3).join(' ') === 'team review start').length, 1)
    assert.ok(results(trace, 'bash').length >= 14, 'the lead kept working after the restart')
  })

  test('a second stubborn conversation in the same workspace gets its own reviewer: another conversation\'s review is not its help', async () => {
    const ws = await workspace(rt, 'shared')
    const first = await start(rt, ws, 'team-solo')
    await reviewed(rt, first, /it was not independently reviewed/)
    assert.equal(rt.childTraces(first).length, 1)
    const second = await start(rt, ws, 'team-solo')
    const trace = await reviewed(rt, second, /it was not independently reviewed/)
    assert.equal(notices(trace, CHECKPOINT_KIND).length, 1)
    const corrective = notices(trace, CORRECTIVE_KIND)
    assert.equal(corrective.length, 1, JSON.stringify(corrective))
    const children = rt.childTraces(second)
    assert.equal(children.length, 1, 'the second conversation\'s own reviewer')
    assert.equal(children[0]!.trace[0]?.agentPreset, 'os-optics-staff')
    assert.equal(rt.childTraces(first).length, 1, 'the first conversation keeps its one reviewer')
    // The workspace's requirement is the first conversation's: the second review is focused on this conversation's
    // own first message, verbatim, and is opened as this conversation's lead; no second init.
    const kit = shimLog(ws).filter(e => e.env.DSH_SESSION_ID === second && e.argv[0] === 'team' && ['init', 'review'].includes(e.argv[1] ?? '') && e.env.DSH_OSO_PRESET === 'os-optics-lead')
    assert.deepEqual(kit.map(e => e.argv.slice(0, 4).join(' ')), ['team review start optical'])
    const focus = kit[0]!.argv[kit[0]!.argv.indexOf('--focus') + 1] ?? ''
    assert.ok(focus.endsWith(briefOf('team-solo')), focus)
    assert.match(focus, /quoted verbatim by OS Optics/)
    assert.deepEqual(await audit(rt, second), [])
  })

  test('a lead that delegates after its checkpoint gets no host-started review', async () => {
    const ws = await workspace(rt, 'checkpoint-delegate')
    const id = await start(rt, ws, 'team-checkpoint-delegate')
    const trace = await settled(rt, id, /the lead delegated after its checkpoint/)
    assert.equal(notices(trace, CHECKPOINT_KIND).length, 1)
    assert.equal(notices(trace, CORRECTIVE_KIND).length, 0)
    assert.equal(notices(trace, DELIVERY_KIND).length, 0, 'it delivered through outcome.py: the review check owns that')
    assert.deepEqual(rt.childTraces(id).map(c => c.trace[0]?.agentPreset), ['os-optics-commander'])
    assert.ok(shimLog(ws).every(entry => entry.argv.slice(0, 2).join(' ') !== 'team review'))
  })

  test('a lead that delegated a design branch and answers after more work gets fresh optical and mission reviews before its answer stands, once', async () => {
    const ws = await workspace(rt, 'delegate-final')
    const id = await start(rt, ws, 'team-delegate-final')
    await rt.waitForTrace(id, r => notices(r, DELIVERY_KIND).length > 0, { timeoutMs: 120_000 })
    // Both reviewers' results reach the lead and every turn ends.
    const trace = await quiet(rt, id, r => /R1: initial judgement submitted/.test(JSON.stringify(r)) && /R2: initial judgement submitted/.test(JSON.stringify(r)), 3)
    assert.equal(notices(trace, CHECKPOINT_KIND).length, 1)
    // The design helper satisfied the checkpoint, so no corrective review came; no outcome was written.
    assert.equal(notices(trace, CORRECTIVE_KIND).length, 0)
    assert.equal(notices(trace, REVIEW_CHECK_KIND).length, 0)
    assert.equal(existsSync(join(ws.path, 'deliverable/outcome.json')), false)
    const delivery = notices(trace, DELIVERY_KIND)
    assert.equal(delivery.length, 1, 'exactly one delivery check, also after the turns the reviewers woke')
    // At the answer: after the last design step's result and the lead's first final text.
    const bash = results(trace, 'bash')
    assert.equal(bash.length, 5)
    const firstFinal = trace.find(r => r.type === 'assistant/message' && JSON.stringify(r.data).includes('the delegated design is delivered'))
      ?? trace.find(r => JSON.stringify(r.data ?? '').includes('the delegated design is delivered'))
    assert.ok(delivery[0]!.seq > bash.at(-1)!.seq, 'after the final simulation')
    assert.ok(firstFinal !== undefined && delivery[0]!.seq > firstFinal.seq, 'steered in after the answer, before the turn closed')
    const said = JSON.stringify(delivery[0]!.data.content)
    assert.match(said, /optical review R1 by `optical-reviewer`, mission review R2 by `mission-reviewer`/)
    assert.match(said, /A design helper's work is not a review/)
    assert.match(said, /never call the work reviewed before then/)
    // The lead answered again in the same turn after reading it.
    const turnOf = (seq: number) => trace.filter(r => r.type === 'turn/start' && r.seq < seq).length
    assert.equal(turnOf(delivery[0]!.seq), turnOf(firstFinal.seq))
    // One commander and two distinct fresh staff reviewers, each with its own Kit review.
    const children = rt.childTraces(id)
    assert.deepEqual(children.map(c => c.trace[0]?.agentPreset).sort(), ['os-optics-commander', 'os-optics-staff', 'os-optics-staff'])
    const log = shimLog(ws)
    const host = log.filter(e => e.env.DSH_SESSION_ID === id && e.argv[0] === 'team' && ['init', 'review'].includes(e.argv[1] ?? ''))
    assert.deepEqual(host.map(e => e.argv.slice(0, 4).join(' ')), ['team init --text Design the optics. [os-optics-mock-team:team-delegate-final]', 'team review start optical', 'team review start mission'])
    for (const e of host) assert.equal(e.env.DSH_OSO_PRESET, 'os-optics-lead')
    const reviewers = children.filter(c => c.trace[0]?.agentPreset === 'os-optics-staff')
    const submitted = reviewers.map(c => log.filter(e => e.env.DSH_SESSION_ID === c.sessionId).map(e => [e.argv.slice(0, 5).join(' '), e.env.DSH_OSO_AGENT_NAME, e.env.DSH_OSO_CONTEXT, e.env.DSH_OSO_PARENT_SESSION_ID]))
    assert.deepEqual(submitted.flat().sort(), [
      ['team review submit R1 initial', 'optical-reviewer', 'fresh', id], ['team review submit R2 initial', 'mission-reviewer', 'fresh', id],
    ])
    assert.notEqual(reviewers[0]!.sessionId, reviewers[1]!.sessionId)
    const journal = readFileSync(join(ws.path, '.os-optics/team/journal.jsonl'), 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line))
    assert.deepEqual(journal.filter(e => e.type === 'review' && e.action === 'start').map(e => [e.id, e.kind, e.actor?.root]), [['R1', 'optical', id], ['R2', 'mission', id]])
    assert.equal(trace.filter(r => r.type === 'turn/end').at(-1)?.data?.reason?.kind, 'completed')
    assert.deepEqual(await audit(rt, id), [])
  })

  test('a delegating lead that recorded its decision gets its unreviewed scope named at the answer, and no helper', async () => {
    const ws = await workspace(rt, 'delegate-final-opt-out')
    const id = await start(rt, ws, 'team-delegate-final-opt-out')
    await rt.waitForTrace(id, r => notices(r, DELIVERY_KIND).length > 0, { timeoutMs: 120_000 })
    const trace = await quiet(rt, id, () => true, 1)
    const delivery = notices(trace, DELIVERY_KIND)
    assert.equal(delivery.length, 1)
    const said = JSON.stringify(delivery[0]!.data.content)
    assert.match(said, /Unreviewed: no optical review; no mission review\. You recorded your decision/)
    assert.match(said, /state the unreviewed scope apart from the physical results/)
    assert.deepEqual(rt.childTraces(id).map(c => c.trace[0]?.agentPreset), ['os-optics-commander'])
    assert.ok(shimLog(ws).every(e => e.argv.slice(0, 2).join(' ') !== 'team review'), 'no review opened')
    assert.deepEqual(await audit(rt, id), [])
  })

  test('with Agent Teams switched off by the user, the delegating lead gets the scope named and no helper is started', async () => {
    const ws = await workspace(rt, 'delegate-final-teams-off')
    const { sessionId: id } = await rt.api('session', 'create', { workspaceId: ws.workspaceId, agentPreset: 'os-optics-lead' })
    await rt.api('agentTeams', 'setEnabled', undefined, { args: { agentId: id, enabled: false } })
    await prompt(rt, id, 'team-delegate-final')
    await rt.waitForTrace(id, r => notices(r, DELIVERY_KIND).length > 0, { timeoutMs: 120_000 })
    const trace = await quiet(rt, id, () => true, 1)
    const delivery = notices(trace, DELIVERY_KIND)
    assert.equal(delivery.length, 1)
    assert.match(JSON.stringify(delivery[0]!.data.content), /Agent Teams is off for this conversation/)
    assert.deepEqual(rt.childTraces(id).map(c => c.trace[0]?.agentPreset), ['os-optics-commander'])
    assert.ok(shimLog(ws).every(e => e.argv.slice(0, 2).join(' ') !== 'team review'))
  })

  test('a turn the user cancels gets no delivery check and no review work', async () => {
    const ws = await workspace(rt, 'delegate-cancel')
    const id = await start(rt, ws, 'team-delegate-cancel')
    // The commander is done and the optimisation ran; the last step is slow: cancel then.
    await rt.waitForTrace(id, r => results(r, 'bash').length >= 3, { timeoutMs: 120_000 })
    await rt.waitForTrace(rt.childTraces(id)[0]?.sessionId ?? id, closed, { timeoutMs: 60_000 })
    await rt.api('session', 'cancel', { sessionId: id })
    const trace = await rt.waitForTrace(id, r => r.some(x => x.type === 'turn/end' && x.data?.reason?.kind === 'aborted'), { timeoutMs: 60_000 })
    await new Promise(resolve => setTimeout(resolve, 3000))
    const after = rt.sessionTrace(id)
    assert.ok(trace.length > 0)
    assert.equal(notices(after, DELIVERY_KIND).length, 0)
    assert.deepEqual(rt.childTraces(id).map(c => c.trace[0]?.agentPreset), ['os-optics-commander'])
    assert.ok(shimLog(ws).every(e => e.argv.slice(0, 2).join(' ') !== 'team review'))
  })

  test('simple direct work gets no notice', async () => {
    const ws = await workspace(rt, 'simple')
    const id = await start(rt, ws, 'team-simple')
    const trace = await settled(rt, id, /the simple design is delivered/)
    for (const kind of [CHECKPOINT_KIND, REVIEW_CHECK_KIND, CHILD_FAILED_KIND, CORRECTIVE_KIND, DELIVERY_KIND]) assert.equal(notices(trace, kind).length, 0, kind)
    assert.equal(rt.childTraces(id).length, 0)
    assert.ok(shimLog(ws).every(entry => entry.env.DSH_OSO_REVIEW_EXPECTED === undefined))
  })

  test('a lead that records "continue alone" is not asked again; a NOT_REQUIRED outcome gets no review check', async () => {
    const ws = await workspace(rt, 'opt-out')
    const id = await start(rt, ws, 'team-opt-out')
    const trace = await settled(rt, id, /delivered alone, as recorded/)
    assert.equal(notices(trace, CHECKPOINT_KIND).length, 1)
    assert.equal(notices(trace, REVIEW_CHECK_KIND).length, 0)
    assert.ok(shimLog(ws).some(entry => entry.argv.join(' ').startsWith('team ledger add strategy')))
    // Its recorded decision is respected: no host-started review (the outcome reports its own review status).
    assert.equal(notices(trace, CORRECTIVE_KIND).length, 0)
    assert.equal(rt.childTraces(id).length, 0)
  })

  test('helpers are distinct agents; a running one is not doubled; reviews go only to fresh staff, who judge before they read', async () => {
    const ws = await workspace(rt, 'delegate')
    const id = await start(rt, ws, 'team-delegate')
    const trace = await settled(rt, id, /the team is working/, 180_000)
    const spawned = results(trace, 'subagent')
    // commander: started; commander-2 (same brief, commander still running): refused with the send_message hint.
    assert.equal(spawned[0]!.ok, true, JSON.stringify(spawned[0]))
    assert.equal(spawned[1]!.ok, false)
    assert.equal(spawned[1]!.code, 'ALREADY_RUNNING', JSON.stringify(spawned[1]))
    assert.match(spawned[1]!.text, /send_message/)
    // The review through a fork, and through `subagent` without the staff preset, is refused; with it, allowed.
    const fork = results(trace, 'subagent_fork')
    assert.equal(fork.length, 1)
    assert.equal(fork[0]!.code, 'REVIEW_NOT_INDEPENDENT', JSON.stringify(fork[0]))
    assert.equal(spawned[2]!.code, 'REVIEW_NEEDS_STAFF', JSON.stringify(spawned[2]))
    assert.equal(spawned[3]!.ok, true, JSON.stringify(spawned[3]))
    const children = rt.childTraces(id)
    assert.equal(children.length, 2, 'one commander and one reviewer')
    const presets = children.map(c => c.trace[0]?.agentPreset).sort()
    assert.deepEqual(presets, ['os-optics-commander', 'os-optics-staff'])
    // Three distinct agents in the shim log, each with its own attested identity.
    const log = shimLog(ws)
    const sessions = new Set(log.map(entry => entry.env.DSH_SESSION_ID))
    assert.equal(sessions.size, 3, JSON.stringify([...sessions]))
    for (const child of children) {
      const own = log.filter(entry => entry.env.DSH_SESSION_ID === child.sessionId)
      assert.ok(own.length > 0, child.sessionId)
      for (const entry of own) {
        assert.equal(entry.env.DSH_OSO_ROOT_SESSION_ID, id)
        assert.equal(entry.env.DSH_OSO_PARENT_SESSION_ID, id)
        assert.equal(entry.env.DSH_OSO_CONTEXT, 'fresh')
        assert.equal(entry.env.DSH_OSO_PRESET, child.trace[0]?.agentPreset)
        assert.ok(['commander', 'reviewer'].includes(entry.env.DSH_OSO_AGENT_NAME ?? ''), entry.env.DSH_OSO_AGENT_NAME)
      }
    }
    // The reviewer's read of the team journal before its first judgement is refused; after it, allowed.
    const reviewer = children.find(c => c.trace[0]?.agentPreset === 'os-optics-staff')!
    const reads = results(reviewer.trace, 'read')
    assert.equal(reads.length, 2)
    assert.equal(reads[0]!.ok, false)
    assert.equal(reads[0]!.code, 'REVIEW_STAGE_ONE', JSON.stringify(reads[0]))
    assert.equal(reads[1]!.ok, true, JSON.stringify(reads[1]))
    // Helpers never get a checkpoint.
    for (const child of children) assert.equal(notices(child.trace, CHECKPOINT_KIND).length, 0)
  })

  test('a bound helper that fails gets its starter one notice: the mandate stays open', async () => {
    const ws = await workspace(rt, 'fails')
    const id = await start(rt, ws, 'team-child-fails')
    await settled(rt, id, /the lead noted the helper outcome/)
    const trace = await rt.waitForTrace(id, r => notices(r, CHILD_FAILED_KIND).length > 0, { timeoutMs: 60_000 })
    const failed = notices(trace, CHILD_FAILED_KIND)
    assert.equal(failed.length, 1)
    assert.match(JSON.stringify(failed[0]!.data.content), /mandate stays open/)
    assert.match(JSON.stringify(failed[0]!.data.content), /send_message/)
  })

  test('after an app restart the checkpoint is not repeated, a re-dispatch is refused once, and send_message resumes the same helper', async () => {
    const ws = await workspace(rt, 'restart')
    const id = await start(rt, ws, 'team-restart-1')
    const before = await settled(rt, id, /the commander is on the relay task/)
    assert.equal(notices(before, CHECKPOINT_KIND).length, 1)
    const [commander] = rt.childTraces(id)
    assert.ok(commander !== undefined)
    await rt.restart()
    await prompt(rt, id, 'team-restart-2')
    const trace = await settled(rt, id, /resumed the commander after the restart/)
    assert.equal(notices(trace, CHECKPOINT_KIND).length, 1, 'no second checkpoint')
    const spawned = results(trace, 'subagent')
    assert.equal(spawned.length, 2)
    assert.equal(spawned[1]!.ok, false)
    assert.equal(spawned[1]!.code, 'HELPER_KEEPS_CONTEXT', JSON.stringify(spawned[1]))
    assert.match(spawned[1]!.text, /send_message/)
    const sent = results(trace, 'send_message')
    assert.equal(sent.length, 1)
    assert.equal(sent[0]!.ok, true, JSON.stringify(sent[0]))
    const children = rt.childTraces(id)
    assert.equal(children.length, 1, 'still one commander')
    assert.equal(children[0]!.sessionId, commander.sessionId)
    const resumed = children[0]!.trace.filter(r => r.type === 'user/message' && /after the restart/.test(JSON.stringify(r.data)))
    assert.equal(resumed.length, 1, 'the same helper got the message')
  })
})

describe('team observer, User-Directed mode', { timeout: TIMEOUT }, () => {
  let rt: Runtime
  before(async () => {
    rt = await startWorkbenchRuntime({
      label: 'team-observer-directed', pluginTarball: tarball(), composition: true, designMode: 'user-directed', env: { PATH },
    })
  }, { timeout: TIMEOUT })
  after(async () => { await rt?.stop() })

  test('the same solo lead gets no checkpoint, no review check and no host-started review', async () => {
    const ws = await workspace(rt, 'directed')
    const id = await start(rt, ws, 'team-solo')
    const trace = await settled(rt, id, /it was not independently reviewed/)
    assert.equal(notices(trace, CHECKPOINT_KIND).length, 0)
    assert.equal(notices(trace, REVIEW_CHECK_KIND).length, 0)
    assert.equal(notices(trace, CORRECTIVE_KIND).length, 0)
    assert.equal(notices(trace, DELIVERY_KIND).length, 0)
    assert.equal(rt.childTraces(id).length, 0)
    // The identity is attested in every mode.
    assert.ok(shimLog(ws).every(entry => entry.env.DSH_OSO_PRESET === 'os-optics-lead'))
  })

  test('after an app restart the conversation still expects a review: the first shell call already says so', async () => {
    const ws = await workspace(rt, 'directed-restart')
    const id = await start(rt, ws, 'team-directed-restart-1')
    await settled(rt, id, /two routes are open/)
    // The second branch is the signal; it shows from the next shell call on.
    assert.ok(shimLog(ws).every(entry => entry.env.DSH_OSO_REVIEW_EXPECTED === undefined))
    await rt.restart()
    await prompt(rt, id, 'team-directed-restart-2')
    const trace = await settled(rt, id, /the status after the restart/)
    assert.equal(notices(trace, CHECKPOINT_KIND).length, 0)
    const log = shimLog(ws)
    assert.deepEqual(log.at(-1)!.argv, ['status'])
    assert.equal(log.at(-1)!.env.DSH_OSO_REVIEW_EXPECTED, '1', 'seeded from the stored calls before the first call ran')
  })
})

const KIT_BIN_DIR = process.env.OS_OPTICS_KIT_BIN_DIR ?? ''

describe('team observer, corrective review with the real Kit', { timeout: TIMEOUT, skip: KIT_BIN_DIR === '' ? 'set OS_OPTICS_KIT_BIN_DIR to a folder holding a real os-optics-kit' : false }, () => {
  let rt: Runtime
  before(async () => {
    // The real Kit first on PATH, no shim: the lead's design steps are stand-in evaluate.py branches.
    const path = [KIT_BIN_DIR, dirname(process.execPath), '/usr/local/bin', '/usr/bin', '/bin'].join(':')
    rt = await startWorkbenchRuntime({ label: 'team-observer-real-kit', pluginTarball: tarball(), composition: true, env: { PATH: path } })
  }, { timeout: TIMEOUT })
  after(async () => { await rt?.stop() })

  test('the host records the brief and opens the review with the real Kit, as the lead, and starts its reviewer', async () => {
    assert.ok(existsSync(join(KIT_BIN_DIR, 'os-optics-kit')), `no os-optics-kit in ${KIT_BIN_DIR}`)
    const ws = await workspace(rt, 'real-kit')
    const id = await start(rt, ws, 'team-solo-evaluate')
    await settled(rt, id, /the evaluated design is delivered/)
    const children = rt.childTraces(id)
    assert.equal(children.length, 1, 'exactly one host-started child')
    await rt.waitForTrace(children[0]!.sessionId, closed, { timeoutMs: 120_000 })
    const trace = await settled(rt, id, /the evaluated design is delivered/)
    const corrective = notices(trace, CORRECTIVE_KIND)
    assert.equal(corrective.length, 1, JSON.stringify(corrective))
    assert.match(JSON.stringify(corrective[0]!.data.content), /Kit review R1, reviewer `optical-reviewer`/)
    const child = children[0]!
    assert.equal(child.trace[0]?.agentPreset, 'os-optics-staff')
    // The real Kit's journal: the requirement is the user's first message verbatim, recorded and opened by the lead.
    const journal = readFileSync(join(ws.path, '.os-optics/team/journal.jsonl'), 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line))
    const requirement = journal.find(e => e.type === 'ledger' && e.kind === 'requirement')
    assert.equal(requirement?.text, briefOf('team-solo-evaluate'))
    assert.equal(requirement?.source, "the user's first message (recorded by the OS Optics host)")
    const opened = journal.filter(e => e.type === 'review' && e.action === 'start')
    assert.equal(opened.length, 1)
    assert.equal(opened[0].id, 'R1')
    for (const event of [requirement, opened[0]]) {
      assert.deepEqual({ session: event.actor?.session, root: event.actor?.root, preset: event.actor?.preset, context: event.actor?.context },
        { session: id, root: id, preset: 'os-optics-lead', context: 'root' })
    }
    // The reviewer's task is the Kit's prompt, verbatim, and the brief it names exists.
    const task = child.trace.find(r => r.type === 'user/message')
    const prompt = (task?.data?.content ?? []).map((part: any) => part?.text).find((text: unknown) =>
      typeof text === 'string' && text.startsWith('Read .os-optics/team/reviews/R1/brief-initial.md and follow it. Work in '))
    assert.ok(prompt !== undefined, JSON.stringify(task?.data?.content))
    assert.ok(existsSync(join(ws.path, '.os-optics/team/reviews/R1/brief-initial.md')))
    assert.equal(trace.filter(r => r.type === 'turn/end').at(-1)?.data?.reason?.kind, 'completed')
    assert.deepEqual(await audit(rt, id), [])
    // A second stubborn conversation in the same workspace gets its own reviewer, focused on its own request.
    const second = await start(rt, ws, 'team-solo-evaluate')
    await settled(rt, second, /the evaluated design is delivered/)
    assert.equal(rt.childTraces(second).length, 1, 'the second conversation\'s own reviewer')
    const after = readFileSync(join(ws.path, '.os-optics/team/journal.jsonl'), 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line))
    const starts = after.filter(e => e.type === 'review' && e.action === 'start')
    assert.deepEqual(starts.map(e => [e.id, e.actor?.root]), [['R1', id], ['R2', second]])
    assert.ok(String(starts[1].focus ?? '').endsWith(briefOf('team-solo-evaluate')), JSON.stringify(starts[1]))
    assert.equal(after.filter(e => e.type === 'ledger' && e.kind === 'requirement').length, 1)
  })

  test('the delivery check opens an optical and a mission review with the real Kit, as the lead, for two fresh reviewers', async () => {
    const ws = await workspace(rt, 'real-kit-delivery')
    const id = await start(rt, ws, 'team-delegate-final-evaluate')
    await rt.waitForTrace(id, r => notices(r, DELIVERY_KIND).length > 0, { timeoutMs: 120_000 })
    const trace = await quiet(rt, id, () => true, 3)
    assert.equal(notices(trace, CORRECTIVE_KIND).length, 0, 'the design helper satisfied the checkpoint')
    const delivery = notices(trace, DELIVERY_KIND)
    assert.equal(delivery.length, 1)
    assert.match(JSON.stringify(delivery[0]!.data.content), /optical review R1 by `optical-reviewer`, mission review R2 by `mission-reviewer`/)
    const children = rt.childTraces(id)
    assert.deepEqual(children.map(c => c.trace[0]?.agentPreset).sort(), ['os-optics-commander', 'os-optics-staff', 'os-optics-staff'])
    const journal = readFileSync(join(ws.path, '.os-optics/team/journal.jsonl'), 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line))
    const opened = journal.filter(e => e.type === 'review' && e.action === 'start')
    assert.deepEqual(opened.map(e => [e.id, e.kind, e.actor?.root, e.actor?.preset, e.actor?.context]),
      [['R1', 'optical', id, 'os-optics-lead', 'root'], ['R2', 'mission', id, 'os-optics-lead', 'root']])
    // Each reviewer's task is its own review's Kit prompt, verbatim.
    const prompts = children.filter(c => c.trace[0]?.agentPreset === 'os-optics-staff').map(c => (c.trace.find(r => r.type === 'user/message')?.data?.content ?? [])
      .map((part: any) => part?.text).find((text: unknown) => typeof text === 'string' && text.startsWith('Read .os-optics/team/reviews/')))
    assert.deepEqual(prompts.map(p => /reviews\/(R\d)\//.exec(String(p))?.[1]).sort(), ['R1', 'R2'])
    for (const review of ['R1', 'R2']) assert.ok(existsSync(join(ws.path, `.os-optics/team/reviews/${review}/brief-initial.md`)))
    assert.deepEqual(await audit(rt, id), [])
  })
})
