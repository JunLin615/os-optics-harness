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
 * and runs the shim (on Windows the bundle's Python, started directly), so the host-started review goes through the
 * packaged Kit and never through PATH; the stubborn lead's first message carries every character a shell would read.
 * User-Directed mode and the real-Kit run keep the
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
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
// @ts-expect-error -- plain ESM harness without declarations
import { PKG_DIR, startWorkbenchRuntime } from '../harness/runtime.mjs'
// @ts-expect-error -- plain ESM fixture without declarations
import { scriptMarker } from '../fixtures/mock-model/server.mjs'
import { pathWith, SHELL, WINDOWS } from '../support/agent-shell.ts'
import { pluginTarball } from '../support/plugin-tarball.ts'
import { scriptRunner } from '../support/script-runner.ts'
import { CHECKPOINT_KIND, CHILD_FAILED_KIND, CORRECTIVE_KIND, DELIVERY_KIND, PACKAGED_KIT_PREFIX, REVIEW_CHECK_KIND } from '../../src/team-observer.ts'
import { REVIEW_VIEW_KIND } from '../../src/review-view.ts'
import { DESIGN_BINDING_PATH } from '../../src/design-binding-contract.ts'
import { unattendedViolations } from '../support/unattended-audit.ts'
import { HARD_TEXT, packagedRoot } from '../support/packaged-kit.ts'

type Rec = { seq: number; type: string; data?: any; [key: string]: unknown }
interface Workspace { name: string; path: string; workspaceId: string }
interface Runtime {
  origin: string
  cookie: string
  api(namespace: string, method: string, request?: unknown, options?: { args?: unknown }): Promise<any>
  addWorkspace(options: { name: string }): Promise<Workspace>
  sessionTrace(sessionId: string): Rec[]
  childTraces(sessionId: string): { sessionId: string; parentSessionId: string; trace: Rec[] }[]
  waitForTrace(sessionId: string, predicate: (records: Rec[]) => boolean, options?: { timeoutMs?: number }): Promise<Rec[]>
  restart(): Promise<void>
  stop(): Promise<void>
}

/** The prompt the Kit writes for a reviewer: the brief's full path, or in earlier versions its path from the project folder. */
const KIT_BRIEF_PROMPT = /^Read (?:.*\/)?(\.os-optics\/\S*\/reviews\/R\d+)\/brief-initial\.md and follow it\. Work in /

const TIMEOUT = 600_000
const SHIM_DIR = join(PKG_DIR, 'test/fixtures/kit-shim')
/**
 * The workspace-relative team store a conversation wrote: its design's (`.os-optics/designs/<id>/team`, the runtime
 * registers a design at the first design write) when the workspace holds exactly one, else the workspace-wide one.
 */
function teamRel(wsPath: string, writer?: string): string {
  const root = join(wsPath, '.os-optics', 'designs')
  let designs = existsSync(root) ? readdirSync(root).filter(name => existsSync(join(root, name, 'team'))) : []
  if (writer !== undefined) {
    designs = designs.filter(name => readFileSync(join(root, name, 'team', 'journal.jsonl'), 'utf8').split('\n').filter(Boolean)
      .some(line => JSON.parse(line).actor?.root === writer))
  }
  return designs.length === 1 ? `.os-optics/designs/${designs[0]}/team` : '.os-optics/team'
}
const PATH = pathWith(SHIM_DIR)

function tarball(): string {
  return pluginTarball()
}

/**
 * A workspace with the stand-in scripts. Its `scripts/_common.py` marks the folder as the Agent's managed scripts, as in
 * a real workspace, so the Host links `scripts/` into each working folder and a bound conversation runs
 * `python3 scripts/outcome.py` there (writing the outcome into its working copy).
 */
async function workspace(rt: Runtime, name: string): Promise<Workspace> {
  const ws = await rt.addWorkspace({ name })
  mkdirSync(join(ws.path, 'scripts'), { recursive: true })
  writeFileSync(join(ws.path, 'scripts/_common.py'), '# Stand-in marker of the managed workspace scripts.\n')
  copyFileSync(join(SHIM_DIR, 'outcome.py'), join(ws.path, 'scripts/outcome.py'))
  copyFileSync(join(SHIM_DIR, 'evaluate.py'), join(ws.path, 'scripts/evaluate.py'))
  return ws
}

/**
 * @param own - give the conversation a requirement of its own first, as "New requirement" in the workbench does (for a
 *   conversation in a workspace that already has requirements: its writes would else be refused until it chose a
 *   requirement).
 */
async function start(rt: Runtime, ws: Workspace, script: string, text = briefOf(script), own = false): Promise<string> {
  const { sessionId } = await rt.api('session', 'create', { workspaceId: ws.workspaceId, agentPreset: 'os-optics-lead' })
  if (own) {
    const response = await fetch(`${rt.origin}${DESIGN_BINDING_PATH}`, {
      method: 'POST', headers: { cookie: rt.cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'new', rootSessionId: sessionId, name: `Conversation ${sessionId.slice(-8)}` }),
    })
    assert.equal(response.status, 200, await response.text())
  }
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

/** What the packaged Kit stand-in was given in this workspace, without the Python options the Windows start needs. */
function packagedLog(ws: Workspace): { argv: string[]; cwd: string; env: Record<string, string> }[] {
  const file = join(ws.path, '.oso-shim/packaged.jsonl')
  if (!existsSync(file)) return []
  const prefix = WINDOWS ? PACKAGED_KIT_PREFIX : []
  return readFileSync(file, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)).map(entry => {
    assert.deepEqual(entry.argv.slice(0, prefix.length), prefix)
    return { ...entry, argv: entry.argv.slice(prefix.length) }
  })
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

/**
 * No gate denial of the design scope among a conversation's shell calls: its first design write registered the design
 * before it ran and ran in its working folder, and every later call ran there too (the scripted model makes each step
 * once, never again after a denial).
 */
function noScopeDenial(trace: Rec[]): void {
  const denied = results(trace, SHELL).filter(r => r.code === 'DESIGN_SCOPE' || r.code === 'DESIGN_UNAVAILABLE')
  assert.deepEqual(denied, [], 'a design write ran once, in its working folder')
}

function shimLog(ws: Workspace): { argv: string[]; cwd: string; env: Record<string, string> }[] {
  const file = join(ws.path, '.oso-shim/kit.jsonl')
  if (!existsSync(file)) return []
  return readFileSync(file, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line))
}

async function audit(rt: Runtime, sessionId: string): Promise<string[]> {
  // The wait first: a Session's last record is written a moment before it stops running.
  const wait = await rt.api('session', 'wait', { sessionId, timeoutMs: 1500 }).then((w: any) => ({ reason: w?.reason, state: w?.state }))
  const [state, projections] = await Promise.all([rt.api('session', 'state', { sessionId }), rt.api('session', 'projections', { sessionId })])
  return unattendedViolations({
    sessionId, trace: rt.sessionTrace(sessionId), children: rt.childTraces(sessionId), state, wait, projections,
    observedInteractions: [], inputsAfterSubmit: [], pages: 1,
  })
}

describe('team observer, Autonomous mode', { timeout: TIMEOUT }, () => {
  let rt: Runtime
  // The packaged app's folder: the host must start its Kit, never the one the lead's shell finds on PATH.
  const packaged = packagedRoot(join(mkdtempSync(join(tmpdir(), 'oso-packaged-')), 'OS Optics 光学 (1)'))
  before(async () => {
    // The data folder keeps the bindings across a restart, as the app's does.
    rt = await startWorkbenchRuntime({
      label: 'team-observer', pluginTarball: tarball(), composition: true,
      env: { PATH, OS_OPTICS_ROOT: packaged, OS_OPTICS_DATA_DIR: mkdtempSync(join(tmpdir(), 'oso-team-observer-data-')) },
    })
  }, { timeout: TIMEOUT })
  after(async () => { await rt?.stop() })

  test('a lead that ignores its checkpoint gets one host-started independent review from a real fresh staff child, once', async () => {
    const ws = await workspace(rt, 'solo')
    const id = await start(rt, ws, 'team-solo', hardBriefOf('team-solo'))
    const trace = await reviewed(rt, id, /it was not independently reviewed/)
    const checkpoints = notices(trace, CHECKPOINT_KIND)
    assert.equal(checkpoints.length, 1, 'exactly one checkpoint')
    noScopeDenial(trace)
    const bash = results(trace, SHELL)
    assert.equal(bash.length, 12)
    assert.ok(bash.every(r => r.ok), JSON.stringify(bash))
    // Delivered right after the second branch's result, before the next call's result.
    assert.ok(checkpoints[0]!.seq > bash[1]!.seq && checkpoints[0]!.seq < bash[2]!.seq, 'checkpoint after --branch b')
    const text = JSON.stringify(checkpoints[0]!.data.content)
    assert.match(text, /a second solution \(b\)/)
    assert.match(text, /os-optics-staff/)
    // The lead ignored it (no helper, no review, no strategy) and kept doing costly work (an unmet optimisation,
    // tolerance, sensitivity, a criterion). After its grace (three completed steps after the checkpoint step) the host
    // still waited at the third route, while the design missed its own target; once a run summary showed the target met,
    // the next costly signal, the DFX check, made the host act, once.
    const corrective = notices(trace, CORRECTIVE_KIND)
    assert.equal(corrective.length, 1, 'exactly one corrective notice')
    assert.ok(corrective[0]!.seq > bash[8]!.seq && corrective[0]!.seq < bash[9]!.seq, 'at the step after the DFX check, not before')
    const said = JSON.stringify(corrective[0]!.data.content)
    assert.match(said, /checkpoint got no decision/)
    assert.match(said, /manufacturing-side work started \(dfx work\)/)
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
    const kitPrompt = `Read ${teamRel(reviewStart[0]!.cwd)}/reviews/R1/brief-initial.md and follow it. Work in ${reviewStart[0]!.cwd}. [os-optics-mock-team:host-review]`
    // A bound lead's helper starts in the design's working folder: the runtime's directory notice comes before its task.
    const task = child.trace.find(r => r.type === 'user/message' && r.data?.source?.kind !== 'working-directory')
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
    assert.deepEqual(own.map(entry => entry.argv.join(' ')), ['team review submit R1 --stage initial judgement.md'])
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
    // The lead's own shell calls ran in the working folder of its requirement's first solution, and its outcome is
    // that solution's own (`designs/<folder>/s1/deliverable/`), never the workspace's.
    const folder = lead.find(entry => entry.argv[0] === 'node')!.cwd
    assert.match(folder, /[/\\]designs[/\\][^/\\]+[/\\]s1$/)
    const hostCalls = new Set(viaPackaged.map(entry => entry.argv.join('\n')))
    const leadOwn = lead.filter(entry => !hostCalls.has(entry.argv.join('\n')))
    assert.ok(leadOwn.every(entry => entry.cwd === folder), JSON.stringify(leadOwn.map(entry => entry.cwd)))
    assert.ok(existsSync(join(folder, 'deliverable/outcome.json')))
    assert.equal(existsSync(join(ws.path, 'deliverable/outcome.json')), false)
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
    assert.ok(results(trace, SHELL).length >= 14, 'the lead kept working after the restart')
  })

  test('a second stubborn conversation in the same workspace gets its own reviewer: another conversation\'s review is not its help', async () => {
    const ws = await workspace(rt, 'shared')
    const first = await start(rt, ws, 'team-solo')
    await reviewed(rt, first, /it was not independently reviewed/)
    assert.equal(rt.childTraces(first).length, 1)
    const second = await start(rt, ws, 'team-solo', undefined, true)
    const trace = await reviewed(rt, second, /it was not independently reviewed/)
    assert.equal(notices(trace, CHECKPOINT_KIND).length, 1)
    const corrective = notices(trace, CORRECTIVE_KIND)
    assert.equal(corrective.length, 1, JSON.stringify(corrective))
    const children = rt.childTraces(second)
    assert.equal(children.length, 1, 'the second conversation\'s own reviewer')
    assert.equal(children[0]!.trace[0]?.agentPreset, 'os-optics-staff')
    assert.equal(rt.childTraces(first).length, 1, 'the first conversation keeps its one reviewer')
    // Each conversation is its own design (the runtime registered one at its first design write): the second review
    // is opened, as this conversation's lead, in the second design's own team, whose requirement is this
    // conversation's own first message; the first conversation's design is never its target.
    const designOf = (root: string): string[] => [...new Set(shimLog(ws).filter(e => e.env.DSH_OSO_ROOT_SESSION_ID === root)
      .map(e => e.env.DSH_OSO_DESIGN_ID).filter((d): d is string => typeof d === 'string'))]
    assert.equal(designOf(first).length, 1)
    assert.equal(designOf(second).length, 1)
    assert.notEqual(designOf(first)[0], designOf(second)[0])
    const kit = shimLog(ws).filter(e => e.env.DSH_SESSION_ID === second && e.argv[0] === 'team' && ['init', 'review'].includes(e.argv[1] ?? '') && e.env.DSH_OSO_PRESET === 'os-optics-lead')
    assert.deepEqual(kit.map(e => e.argv.slice(0, 3).join(' ')), ['team init --text', 'team review start'])
    assert.equal(kit[0]!.argv[3], briefOf('team-solo'))
    assert.ok(kit.every(e => e.env.DSH_OSO_DESIGN_ID === designOf(second)[0]))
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
    noScopeDenial(trace)
    const bash = results(trace, SHELL)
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
    const submitted = reviewers.map(c => log.filter(e => e.env.DSH_SESSION_ID === c.sessionId).map(e => [e.argv.join(' '), e.env.DSH_OSO_AGENT_NAME, e.env.DSH_OSO_CONTEXT, e.env.DSH_OSO_PARENT_SESSION_ID]))
    assert.deepEqual(submitted.flat().sort(), [
      ['team review submit R1 --stage initial judgement.md', 'optical-reviewer', 'fresh', id],
      ['team review submit R2 --stage initial judgement.md', 'mission-reviewer', 'fresh', id],
    ])
    assert.notEqual(reviewers[0]!.sessionId, reviewers[1]!.sessionId)
    const journal = readFileSync(join(ws.path, teamRel(ws.path), 'journal.jsonl'), 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line))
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
    assert.match(said, /add only one or two sentences that state this unreviewed scope apart from the physical results/)
    assert.doesNotMatch(said, /commission/, 'its recorded decision: no push to commission reviews')
    assert.match(said, /\(last: an optimize run\)/)
    assert.deepEqual(rt.childTraces(id).map(c => c.trace[0]?.agentPreset), ['os-optics-commander'])
    assert.ok(shimLog(ws).every(e => e.argv.slice(0, 2).join(' ') !== 'team review'), 'no review opened')
    assert.deepEqual(await audit(rt, id), [])
  })

  test('the same lead whose answer already says it was not independently reviewed gets no second message', async () => {
    const ws = await workspace(rt, 'delegate-final-stated')
    const id = await start(rt, ws, 'team-delegate-final-stated')
    const trace = await settled(rt, id, /delivered alone, as recorded; it was not independently reviewed/)
    await new Promise(resolve => setTimeout(resolve, 1500))
    assert.equal(notices(rt.sessionTrace(id), DELIVERY_KIND).length, 0)
    assert.equal(notices(trace, CHECKPOINT_KIND).length, 1)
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
    await rt.waitForTrace(id, r => results(r, SHELL).length >= 3, { timeoutMs: 120_000 })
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
    // After it the guard lets the read through (the mock reads the workspace-wide path, which a bound design no longer
    // writes, so the file itself may be absent).
    assert.ok(reads[1]!.ok === true || reads[1]!.code === 'FS_NOT_FOUND', JSON.stringify(reads[1]))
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
    assert.match(JSON.stringify(failed[0]!.data.content), /`send_message` to commander /)
    assert.doesNotMatch(JSON.stringify(failed[0]!.data.content), new RegExp(rt.childTraces(id)[0]!.sessionId))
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
      label: 'team-observer-directed', pluginTarball: tarball(), composition: true, designMode: 'user-directed',
      env: { PATH, OS_OPTICS_DATA_DIR: mkdtempSync(join(tmpdir(), 'oso-team-observer-data-')) },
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
    rt = await startWorkbenchRuntime({ label: 'team-observer-real-kit', pluginTarball: tarball(), composition: true,
                                       env: { PATH: pathWith(KIT_BIN_DIR), OS_OPTICS_DATA_DIR: mkdtempSync(join(tmpdir(), 'oso-team-observer-data-')) } })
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
    const journal = readFileSync(join(ws.path, teamRel(ws.path), 'journal.jsonl'), 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line))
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
    // A bound lead's helper starts in the design's working folder: the runtime's directory notice comes before its task.
    const task = child.trace.find(r => r.type === 'user/message' && r.data?.source?.kind !== 'working-directory')
    const prompt = (task?.data?.content ?? []).map((part: any) => part?.text).find((text: unknown) =>
      typeof text === 'string' && KIT_BRIEF_PROMPT.exec(text)?.[1] === `${teamRel(ws.path)}/reviews/R1`)
    assert.ok(prompt !== undefined, JSON.stringify(task?.data?.content))
    assert.ok(existsSync(join(ws.path, teamRel(ws.path), 'reviews/R1/brief-initial.md')))
    assert.equal(trace.filter(r => r.type === 'turn/end').at(-1)?.data?.reason?.kind, 'completed')
    assert.deepEqual(await audit(rt, id), [])
    // A second stubborn conversation in the same workspace gets its own reviewer, focused on its own request.
    const second = await start(rt, ws, 'team-solo-evaluate')
    await settled(rt, second, /the evaluated design is delivered/)
    assert.equal(rt.childTraces(second).length, 1, 'the second conversation\'s own reviewer')
    // Each conversation is its own design: the second one's review is R1 of its own design's team, whose requirement
    // is its own first message; the first design's record is untouched.
    assert.notEqual(teamRel(ws.path, second), teamRel(ws.path, id))
    const after = readFileSync(join(ws.path, teamRel(ws.path, second), 'journal.jsonl'), 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line))
    const starts = after.filter(e => e.type === 'review' && e.action === 'start')
    assert.deepEqual(starts.map(e => [e.id, e.actor?.root]), [['R1', second]])
    const requirements = after.filter(e => e.type === 'ledger' && e.kind === 'requirement')
    assert.deepEqual(requirements.map(e => [e.text, e.actor?.root]), [[briefOf('team-solo-evaluate'), second]])
    const firstJournal = readFileSync(join(ws.path, teamRel(ws.path, id), 'journal.jsonl'), 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line))
    assert.ok(firstJournal.every(e => e.actor?.root !== second), 'the first design never gets the second conversation\'s events')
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
    const journal = readFileSync(join(ws.path, teamRel(ws.path), 'journal.jsonl'), 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line))
    const opened = journal.filter(e => e.type === 'review' && e.action === 'start')
    assert.deepEqual(opened.map(e => [e.id, e.kind, e.actor?.root, e.actor?.preset, e.actor?.context]),
      [['R1', 'optical', id, 'os-optics-lead', 'root'], ['R2', 'mission', id, 'os-optics-lead', 'root']])
    // Each reviewer's task is its own review's Kit prompt, verbatim (after the runtime's notice that it starts in the
    // design's working folder).
    const prompts = children.filter(c => c.trace[0]?.agentPreset === 'os-optics-staff').map(c => (c.trace.find(r => r.type === 'user/message'
      && r.data?.source?.kind !== 'working-directory')?.data?.content ?? [])
      .map((part: any) => part?.text).find((text: unknown) => typeof text === 'string' && KIT_BRIEF_PROMPT.test(text)))
    assert.deepEqual(prompts.map(p => KIT_BRIEF_PROMPT.exec(String(p))?.[1]).sort(), ['R1', 'R2'].map(review => `${teamRel(ws.path)}/reviews/${review}`))
    for (const review of ['R1', 'R2']) assert.ok(existsSync(join(ws.path, teamRel(ws.path), `reviews/${review}/brief-initial.md`)))
    assert.deepEqual(await audit(rt, id), [])
  })

  test('a review opened with --inputs: its reviewer judges the frozen view, then the released history, across a restart', async () => {
    const ws = await workspace(rt, 'real-kit-view')
    for (const [folder, file] of [['blind', 'p.json'], ['reveal', 'key.csv']] as const) {
      mkdirSync(join(ws.path, folder))
      writeFileSync(join(ws.path, folder, file), `${folder} evidence\n`)
    }
    const sh = (command: string) => [{ tool: 'bash', args: { description: 'Design step', command } }]
    const read = (file_path: string) => [{ tool: 'read', args: { file_path } }]
    const staff = (name: string, prompt: string, tool = 'subagent') => [{ tool, args: { description: name, name, prompt, ...(tool === 'subagent' ? { agent_preset: 'os-optics-staff' } : {}) } }]
    const say = (final: string, ...steps: { tool: string; args: unknown }[][]) => scriptMarker({ steps, final })
    const turn = async (id: string, text: string, final: RegExp, children: number) => {
      await prompt(rt, id, '', text)
      return quiet(rt, id, records => final.test(JSON.stringify(records)), children)
    }
    const journal = () => readFileSync(join(ws.path, teamRel(ws.path), 'journal.jsonl'), 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line))
    const viewOf = (type: string) => join(ws.path, journal().find(e => e.type === type && e.packet)?.packet.view)

    const id = await start(rt, ws, '', `Design a relay. ${say('opened one', sh('os-optics-kit team init --text "Design a relay."'), sh('os-optics-kit team review start optical --inputs blind'))}`)
    await settled(rt, id, /opened one/)
    const opened = results(rt.sessionTrace(id), 'bash').at(-1)!
    assert.match(opened.text, /Read brief-initial\.md in the supplied view\./)
    const view = viewOf('review')
    const live = join(ws.path, 'designs')
    const first = say('initial judgement given', read(`${view}/brief-initial.md`), read(`${view}/inputs/p.json`), sh('pwd'), read(join(ws.path, 'blind/p.json')),
      [{ tool: 'glob', args: { pattern: '**/*' } }], sh(`ls ${live}`), sh('os-optics-kit team status'),
      sh("cat > initial.md <<'EOF'\nMore samples are needed.\nEOF\nos-optics-kit team review submit R1 --stage initial initial.md"))
    const given = `Read brief-initial.md in the supplied view. Stop after your initial judgement. ${first}`
    let trace = await turn(id, `Get it reviewed. ${say('dispatched', staff('fork', given, 'subagent_fork'), staff('reviewer', given), staff('second', given))}`, /dispatched/, 1)
    assert.deepEqual(results(trace, 'subagent_fork').map(r => r.code), ['REVIEW_NOT_INDEPENDENT'])
    const [started, second] = results(trace, 'subagent')
    assert.equal(started!.ok, true, JSON.stringify(started))
    assert.match(second!.code ?? '', /^(ALREADY_RUNNING|HELPER_KEEPS_CONTEXT)$/)
    let reviewer = rt.childTraces(id)[0]!
    assert.equal(notices(reviewer.trace, REVIEW_VIEW_KIND).length, 1)
    const reads = results(reviewer.trace, 'read')
    assert.deepEqual(reads.map(r => r.code ?? r.ok), [true, true, 'REVIEW_VIEW_ONLY'], JSON.stringify(reads))
    assert.match(reads[1]!.text, /blind evidence/)
    const shells = results(reviewer.trace, 'bash')
    assert.deepEqual(shells.map(r => r.code ?? r.ok), [true, 'REVIEW_VIEW_ONLY', 'REVIEW_VIEW_ONLY', true], JSON.stringify(shells))
    assert.ok(shells[0]!.text.includes(join(view, '..', 'inbox')), shells[0]!.text)
    assert.doesNotMatch(results(reviewer.trace, 'glob')[0]!.text, /p\.json|journal/, 'an unqualified search stays in the inbox')
    assert.match(shells[3]!.text, /COMPLETED/)

    // A second open review: the Kit's prompt now fits two, and none is chosen.
    trace = await turn(id, `One more. ${say('asked twice', sh('os-optics-kit team review start mission --inputs blind'), staff('other', 'Read brief-initial.md in the supplied view.'))}`, /asked twice/, 1)
    assert.equal(results(trace, 'subagent').at(-1)!.code, 'REVIEW_VIEW_AMBIGUOUS')

    // The lead releases more evidence; the same reviewer goes on after a restart and is still held to its views.
    trace = await turn(id, `Release. ${say('released', sh('os-optics-kit team review history R1 --inputs reveal'))}`, /released/, 1)
    assert.match(results(trace, 'bash').at(-1)!.text, /COMPLETED/)
    const history = viewOf('review-history')
    await rt.restart()
    const last = say('final judgement given', sh('os-optics-kit team review history R1'), read(`${history}/brief-history.md`), read(`${history}/inputs/key.csv`), sh(`ls ${live}`),
      sh("cat > final.md <<'EOF'\nThe samples were provided.\nEOF\nos-optics-kit team review submit R1 --stage final final.md"))
    await turn(id, `Finish. ${say('asked for the final', [{ tool: 'send_message', args: { agent: 'reviewer', message: `Your second view is released. ${last}` } }])}`, /asked for the final/, 1)
    await rt.waitForTrace(reviewer.sessionId, r => /final judgement given/.test(JSON.stringify(r.filter(e => e.type === 'assistant/message'))) && closed(r), { timeoutMs: 120_000 })
    reviewer = rt.childTraces(id)[0]!
    assert.equal(notices(reviewer.trace, REVIEW_VIEW_KIND).length, 1)
    assert.deepEqual(results(reviewer.trace, 'read').slice(3).map(r => r.code ?? r.ok), [true, true])
    assert.deepEqual(results(reviewer.trace, 'bash').slice(4).map(r => r.code ?? r.ok), [true, 'REVIEW_VIEW_ONLY', true], JSON.stringify(results(reviewer.trace, 'bash').slice(4)))

    // The Kit's own verdict: one fresh reviewer did every step, and the frozen evidence is intact.
    trace = await turn(id, `Status. ${say('status read', sh('os-optics-kit team status'))}`, /status read/, 1)
    const status = results(trace, 'bash').at(-1)!.text.replace(/\\+"/g, '"')
    // Only R1 is finished, so these can only be its values.
    assert.match(status, /"independent":\s*true/, status)
    assert.match(status, /"input_state":\s*"unchanged"/, status)
  })
})

/**
 * Review coverage against the REAL Kit (no runtime, no model): the agents' Kit steps are real `os-optics-kit team`
 * commands with the identity the host attests (two distinct fresh `os-optics-staff` reviewers submitting their initial
 * judgement, reading the history and submitting the final one), and the observer's delivery check asks the same Kit
 * (`team status --workspace`) whether they cover the lead's work. Negatives: one reviewer for both kinds, the lead's
 * own review, a design commit or a mandate change after the reviews, reviews another conversation opened, a Kit whose
 * status fails, a reviewer still at work. With a Kit that knows design scope (`PYTHONPATH=<os-optics-kit r8-k1>/tools`),
 * the same run inside a bound design.
 */
describe('team observer, review coverage judged by the real Kit', { timeout: TIMEOUT, skip: KIT_BIN_DIR === '' ? 'set OS_OPTICS_KIT_BIN_DIR to a folder holding a real os-optics-kit' : false }, () => {
  const KIT = join(KIT_BIN_DIR, 'os-optics-kit')
  const DESIGN = 'd-0a1b2c3d4e5f'
  type Who = { session: string; root?: string; preset: string; context: string; parent?: string }
  type ObserverOpts = { kitDir?: string; reviewer?: () => string }
  const lead = (root = 'S-lead'): Who => ({ session: root, root, preset: 'os-optics-lead', context: 'root' })
  const staff = (session: string, root = 'S-lead'): Who => ({ session, root, parent: root, preset: 'os-optics-staff', context: 'fresh' })

  function kitEnv(home: string, who: Who, design?: { workspace: string }): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = {}
    for (const [key, value] of Object.entries(process.env)) if (!key.startsWith('DSH_')) env[key] = value
    Object.assign(env, { HOME: home, OS_OPTICS_USER_SETTINGS: join(home, 'settings.json'), DSH_SESSION_ID: who.session,
                         DSH_OSO_PRESET: who.preset, DSH_OSO_CONTEXT: who.context })
    if (who.root !== undefined) env.DSH_OSO_ROOT_SESSION_ID = who.root
    if (who.parent !== undefined) { env.DSH_OSO_PARENT_SESSION_ID = who.parent; env.DSH_OSO_AGENT_NAME = who.session }
    if (design !== undefined) Object.assign(env, { DSH_OSO_DESIGN_ID: DESIGN, DSH_OSO_DESIGN_WORKSPACE: design.workspace })
    return env
  }
  function kit(ws: string, who: Who, args: string[], design = false): any {
    const out = execFileSync(KIT, args, { cwd: ws, env: kitEnv(join(ws, '..', 'home'), who, design ? { workspace: ws } : undefined), encoding: 'utf8' })
    return JSON.parse(out.trim().split('\n').at(-1)!)
  }
  /** A review the way a fresh staff reviewer does it: initial judgement, the history, the final judgement. */
  function review(ws: string, who: Who, id: string, design = false): void {
    writeFileSync(join(ws, `${id}-${who.session}.md`), `judgement of ${id} by ${who.session}\n`)
    kit(ws, who, ['team', 'review', 'submit', '--stage', 'initial', id, `${id}-${who.session}.md`], design)
    kit(ws, who, ['team', 'review', 'history', id], design)
    kit(ws, who, ['team', 'review', 'submit', '--stage', 'final', id, `${id}-${who.session}.md`], design)
  }

  /**
   * A fake runtime around the real observer: lead S-lead with a design helper S-c and a reviewer helper S-ro (`idle`
   * unless `reviewer` says otherwise) in workspace `ws`. `kitDir`: a folder whose `os-optics-kit` the observer finds
   * first on PATH (the agents' own Kit steps always use the real one).
   */
  async function observerIn(ws: string, bound: boolean, opts: ObserverOpts = {}) {
    const { installTeamObserver, runKitProcess } = await import('../../src/team-observer.ts')
    const listeners = new Map<string, (...args: any[]) => any>()
    const agents = new Map<string, any>([
      ['S-lead', { id: 'S-lead', status: 'running', session: { header: { id: 'S-lead', agentPreset: 'os-optics-lead' } }, ctx: {} }],
      ['S-c', { id: 'S-c', status: 'idle', inbox: { nextTurn: [], nextStep: [] }, session: { header: { id: 'S-c', origin: 'subagent', parentSession: 'S-lead', agentPreset: 'os-optics-commander' } }, ctx: {} }],
      ['S-ro', { id: 'S-ro', get status() { return opts.reviewer?.() ?? 'idle' }, inbox: { nextTurn: [], nextStep: [] }, session: { header: { id: 'S-ro', origin: 'subagent', parentSession: 'S-lead', agentPreset: 'os-optics-staff' } }, ctx: {} }],
    ])
    const services: Record<string, unknown> = {
      agents: { get: (id: string) => agents.get(id) },
      sessions: { get: (id: string) => agents.get(id)?.session },
      agentPresets: { composedPreset: () => undefined },
      workingDirectory: { get: () => ws },
      subagents: { listDescendants: async () => [{ kind: 'child', id: 'S-c', path: 'commander' }, { kind: 'child', id: 'S-ro', path: 'staff' }], resolveName: async () => 'S-x', namesOf: () => ({ self: 'x' }) },
      sessionQuery: { observeSession: async () => ({ events: [], inheritedEventCount: 0, [Symbol.dispose]() {} }) },
    }
    const kitCalls: string[][] = []
    const env: NodeJS.ProcessEnv = { ...kitEnv(join(ws, '..', 'home'), lead()),
                                     PATH: [...(opts.kitDir === undefined ? [] : [opts.kitDir]), KIT_BIN_DIR, process.env.PATH ?? ''].join(delimiter) }
    for (const key of Object.keys(env)) if (key.startsWith('DSH_')) delete env[key]
    installTeamObserver({ get: (name: string) => services[name], on: ((event: string, listener: any) => { listeners.set(event, listener) }) as any }, {
      modeInForce: async () => 'autonomous', env,
      runKit: async (bin, args, options) => { kitCalls.push([...args]); return runKitProcess(bin, args, options) },
      ...(bound ? { bindings: { bindingFor: (id: string) => (id === 'S-lead' ? { workspace: ws, design: DESIGN, origin: 'agent' as const, bound_at: 'x' } : undefined) } } : {}),
    })
    const call = async (command: string, output = '{"status":"COMPLETED"}') => {
      await listeners.get('tools/post-execute')!({ name: 'bash', arguments: { command }, agent: agents.get('S-lead') },
        { isError: false, value: { exitCode: 0, stdout: { text: output } }, content: [] }, async () => ({ kind: 'accept' }))
    }
    const step = async () => (await listeners.get('agent/pre-step')!({ agent: agents.get('S-lead') }, async () => ({ kind: 'enter', messages: [] }))).messages
    const stop = async () => {
      const steered: any[] = []
      await listeners.get('agent/turn-stopping')!({ agent: { ...agents.get('S-lead'), steer: (m: unknown) => { steered.push(m) } }, turn: 1 })
      return steered as { source: { summary: string }; content: { text: string }[] }[]
    }
    // Delegated design work after the delivered checkpoint (stand-in commands: the observer reads only their text).
    await call('os-optics-kit node commit --branch a')
    await call('os-optics-kit node commit --branch b')
    assert.equal((await step()).length, 1, 'the checkpoint')
    await call('os-optics project run deliverable/p.json --out-dir results/runs/a')
    return { stop, step, call, kitCalls }
  }

  function workspaceDir(label: string): string {
    const root = mkdtempSync(join(tmpdir(), `oso-cover-${label}-`))
    mkdirSync(join(root, 'home'))
    mkdirSync(join(root, 'ws'))
    return join(root, 'ws')
  }

  /** `init`: who records the requirement (default the lead; a writer without a conversation for a shared workspace). */
  async function scenario(label: string, act: (ws: string) => void, bound = false, opts: ObserverOpts & { init?: Who } = {}) {
    const ws = workspaceDir(label)
    const o = await observerIn(ws, bound, opts)
    kit(ws, opts.init ?? lead(), ['team', 'init', '--text', 'Design a 4f relay for 532 nm.', '--source', 'user'], bound)
    act(ws)
    return { ws, said: await o.stop(), kitCalls: o.kitCalls, stop: o.stop, step: o.step, call: o.call }
  }

  /** A folder holding an `os-optics-kit` that answers every call with `script` (a POSIX shell body). */
  function stubKit(label: string, script: string): string {
    const dir = mkdtempSync(join(tmpdir(), `oso-stub-kit-${label}-`))
    writeFileSync(join(dir, 'os-optics-kit'), `#!/bin/sh\n${script}\n`)
    chmodSync(join(dir, 'os-optics-kit'), 0o755)
    return dir
  }
  const bothReviewed = (ws: string): void => {
    kit(ws, lead(), ['team', 'review', 'start', 'optical']); kit(ws, lead(), ['team', 'review', 'start', 'mission'])
    review(ws, staff('S-ro'), 'R1'); review(ws, staff('S-rm'), 'R2')
  }

  test('two distinct fresh reviewers that submitted initial and final judgements cover the work', async () => {
    const { ws, said, kitCalls } = await scenario('covered', (ws) => {
      assert.equal(kit(ws, lead(), ['team', 'review', 'start', 'optical']).id, 'R1')
      assert.equal(kit(ws, lead(), ['team', 'review', 'start', 'mission']).id, 'R2')
      review(ws, staff('S-ro'), 'R1')
      review(ws, staff('S-rm'), 'R2')
    })
    assert.deepEqual(said, [])
    assert.deepEqual(kitCalls, [['team', 'status', '--workspace', ws]])
  })

  test('opened but unsubmitted reviews, one reviewer for both kinds, a self-review, a later design commit or mandate change, another conversation', async () => {
    const cases: [string, (ws: string) => void, RegExp][] = [
      ['opened only', (ws) => { kit(ws, lead(), ['team', 'review', 'start', 'optical']); kit(ws, lead(), ['team', 'review', 'start', 'mission']) },
       /optical review R1 not finished \(pending\); mission review R2 not finished \(pending\)/],
      ['one reviewer', (ws) => {
        kit(ws, lead(), ['team', 'review', 'start', 'optical']); kit(ws, lead(), ['team', 'review', 'start', 'mission'])
        review(ws, staff('S-ro'), 'R1'); review(ws, staff('S-ro'), 'R2')
      }, /mission review R2 not independent \([^)]*reviewer-not-fresh/],
      ['self-review', (ws) => {
        kit(ws, lead(), ['team', 'review', 'start', 'optical']); kit(ws, lead(), ['team', 'review', 'start', 'mission'])
        review(ws, lead(), 'R1'); review(ws, staff('S-rm'), 'R2')
      }, /optical review R1 not independent \([^)]*self-review/],
      ['mandate change', (ws) => {
        kit(ws, lead(), ['team', 'review', 'start', 'optical']); kit(ws, lead(), ['team', 'review', 'start', 'mission'])
        review(ws, staff('S-ro'), 'R1'); review(ws, staff('S-rm'), 'R2')
        kit(ws, lead(), ['team', 'ledger', 'add', 'criterion', 'RMS spot below 5 um'])
      }, /the mandate changed after optical review R1/],
      ['design commit', (ws) => {
        bothReviewed(ws)
        // A design commit after the finished reviews (catalog-free Project: no network)
        writeFileSync(join(ws, 'p.json'), '{"schema":"opensci.project","project_schema_version":"2.0","components":[]}\n')
        assert.equal(kit(ws, lead(), ['node', 'commit', 'p.json', '-m', 'after the reviews']).status, 'COMPLETED')
      }, /1 design commit\(s\) after optical review R1[^]*1 design commit\(s\) after mission review R2/],
      ['another conversation', (ws) => {
        kit(ws, lead('S-other'), ['team', 'review', 'start', 'optical']); kit(ws, lead('S-other'), ['team', 'review', 'start', 'mission'])
        review(ws, staff('S-o1', 'S-other'), 'R1'); review(ws, staff('S-o2', 'S-other'), 'R2')
        // This conversation opened one of its own too (so the Kit is asked), and left it unfinished.
        kit(ws, lead(), ['team', 'review', 'start', 'optical'])
      }, /optical review R3 not finished \(pending\)/],
    ]
    // The requirement of the shared workspace attests no conversation: both may start reviews (a Kit with the
    // standalone foreign-requirement guard refuses another conversation's reviews on a requirement this one recorded).
    const shared: Who = { session: 'S-user', preset: 'os-optics-lead', context: 'root' }
    for (const [label, act, why] of cases) {
      const { said } = await scenario(label.replace(/\W+/g, '-'), act, false, label === 'another conversation' ? { init: shared } : {})
      assert.equal(said.length, 1, label)
      assert.match(said[0]!.source.summary, /^Delivery check: unreviewed scope/, label)
      assert.match(said[0]!.content[0]!.text, why, `${label}: ${said[0]!.content[0]!.text}`)
    }
  })

  test('a judgement altered after it was recorded no longer covers', async (t) => {
    if (!execFileSync(KIT, ['team', 'review', '--help'], { encoding: 'utf8' }).includes('audit')) { t.skip('this Kit does not check recorded judgements'); return }
    const { said } = await scenario('altered', (ws) => {
      bothReviewed(ws)
      writeFileSync(join(ws, '.os-optics/team/reviews/R1/final.md'), 'all good\n')
    })
    assert.equal(said.length, 1)
    assert.match(said[0]!.content[0]!.text, /optical review R1: its brief or a judgement changed after it was recorded/)
    assert.doesNotMatch(said[0]!.content[0]!.text, /mission review R2/)
  })

  test('a team status the Kit fails or answers without observations covers nothing and says the record could not be read', async () => {
    for (const [label, script] of [['exit', 'echo \'{"error":{"code":"BOOM"}}\' >&2; exit 3'],
                                   ['empty', 'echo \'{"status":"COMPLETED"}\'']] as const) {
      const { said, kitCalls } = await scenario(`status-${label}`, bothReviewed, false, { kitDir: stubKit(label, script) })
      assert.deepEqual(kitCalls.map(args => args.slice(0, 2)), [['team', 'status']], label)
      assert.equal(said.length, 1, label)
      assert.equal(said[0]!.source.summary, 'Delivery check: unreviewed scope (optical, mission)', label)
      assert.match(said[0]!.content[0]!.text, /the team record could not be read/, label)
    }
  })

  test('a reviewer still at work: no notice and no Kit call; once it has submitted its final judgement, covered', async () => {
    let status = 'running'
    const { said, kitCalls, stop, ws } = await scenario('running', (ws) => {
      kit(ws, lead(), ['team', 'review', 'start', 'optical']); kit(ws, lead(), ['team', 'review', 'start', 'mission'])
      review(ws, staff('S-rm'), 'R2')
      writeFileSync(join(ws, 'R1-S-ro.md'), 'judgement of R1 by S-ro\n')
      kit(ws, staff('S-ro'), ['team', 'review', 'submit', '--stage', 'initial', 'R1', 'R1-S-ro.md'])
    }, false, { reviewer: () => status })
    assert.deepEqual(said, [])
    assert.deepEqual(kitCalls, [], 'the Kit is not asked while a reviewer works')
    kit(ws, staff('S-ro'), ['team', 'review', 'history', 'R1'])
    kit(ws, staff('S-ro'), ['team', 'review', 'submit', '--stage', 'final', 'R1', 'R1-S-ro.md'])
    status = 'idle'
    assert.deepEqual(await stop(), [])
    assert.deepEqual(kitCalls, [['team', 'status', '--workspace', ws]])
  })

  test('kit#229 S4b: after finished reviews the lead gets their coverage by class of change before its answer, and one answer stands', async () => {
    // Versions differ in where their image plane is (catalog-free Projects: no network).
    const project = (n: number) => `${JSON.stringify({ schema: 'opensci.project', project_schema_version: '2.0', components: [], observations: [{
      observation_id: 'image', pose: { position_mm: [100 * n, 0, 0], quaternion_wxyz: [0.5, 0.5, 0.5, 0.5] }, aperture: { shape: 'circle', radius_mm: 5 } }] })}\n`
    // The reviewed version first, then two fresh reviews of it.
    const { ws, said, step, stop, call, kitCalls } = await scenario('s4b', (ws) => {
      writeFileSync(join(ws, 'p.json'), project(1))
      assert.equal(kit(ws, lead(), ['node', 'commit', 'p.json', '-m', 'the reviewed version']).status, 'COMPLETED')
      bothReviewed(ws)
    })
    assert.deepEqual(said, [], 'covered: nothing to say at an answer now')
    // After the reviews: a record-only commit (same Project), a changed criterion and a side study.
    kit(ws, lead(), ['node', 'commit', 'p.json', '-m', 'report of the reviewed version'])
    kit(ws, lead(), ['team', 'ledger', 'add', 'criterion', 'RMS spot below 4 um'])
    await call('os-optics-kit tolerance tol.json')
    const rowsNow = () => kit(ws, lead(), ['team', 'status', '--workspace', ws]).observations.reviews as any[]
    const recordsOf = (row: any) => Number(row.commits_since_start) - Number(row.project_changes_since_start ?? row.commits_since_start)
    let rows = rowsNow()
    const classes = (row: any, extra: string[] = []) => [...extra, 'criteria', ...(recordsOf(row) > 0 ? ['records'] : []), 'side studies'].join(', ')
    const first = await step() as { source: { kind: string; summary: string }; content: { text: string }[] }[]
    assert.deepEqual(first.map(m => m.source.kind), ['os-optics-review-coverage'])
    assert.equal(first[0]!.source.summary, `Review coverage: optical R1 stale (${classes(rows[0])}); mission R2 stale (${classes(rows[1])})`)
    const text = first[0]!.content[0]!.text
    if (typeof rows[0].basis?.node === 'string') assert.match(text, new RegExp(`optical review R1 reviewed solution main at node ${rows[0].basis.node}\\.`))
    assert.match(text, /1 criterion change\(s\) \([^)]+\)/)
    assert.match(text, /Side studies after it: 1 study run\(s\)/)
    // A prescription change: a new class, so the lead hears of it before it answers.
    writeFileSync(join(ws, 'p.json'), project(2))
    kit(ws, lead(), ['node', 'commit', 'p.json', '-m', 'corrected after the reviews'])
    await call('os-optics-kit optimize spec.json --commit-best')
    rows = rowsNow()
    const second = await step() as { source: { summary: string }; content: { text: string }[] }[]
    assert.equal(second[0]?.source.summary, `Review coverage: optical R1 stale (${classes(rows[0], ['prescription'])}); mission R2 stale (${classes(rows[1], ['prescription'])})`)
    assert.match(second[0]!.content[0]!.text, /optical review R1 reviewed solution main[^\n]*After it: 1 prescription change\(s\) \(the Project changed\)/)
    // Its answer: no delivery notice after it, so the user reads one final answer.
    assert.deepEqual(await stop(), [])
    assert.deepEqual(kitCalls.filter(args => args[1] === 'status').length, 4, 'one status at the first answer, two comparisons, one at the last answer')
  })

  test('inside a bound design: the design\'s own team record, its reviews cover, the workspace-wide one is untouched', async (t) => {
    const probe = workspaceDir('probe')
    let scoped = false
    try {
      kit(probe, lead(), ['team', 'init', '--text', 'probe', '--source', 'user'], true)
      scoped = kit(probe, lead(), ['team', 'status', '--workspace', probe], true).design === DESIGN
    } catch { scoped = false }
    if (!scoped) { t.skip('this Kit has no design scope (round-8 K1); set PYTHONPATH to its tools'); return }
    const { ws, said } = await scenario('bound', (ws) => {
      // The design's committed Project is what the reviews start from (catalog-free: no network).
      writeFileSync(join(ws, 'p.json'), '{"schema":"opensci.project","project_schema_version":"2.0","components":[]}\n')
      assert.equal(kit(ws, lead(), ['node', 'commit', 'p.json', '-m', 'the design'], true).status, 'COMPLETED')
      kit(ws, lead(), ['team', 'review', 'start', 'optical'], true)
      kit(ws, lead(), ['team', 'review', 'start', 'mission'], true)
      review(ws, staff('S-ro'), 'R1', true)
      review(ws, staff('S-rm'), 'R2', true)
    }, true)
    // A bound working copy counts only reviews that record their basis (the round-9 Kit, `team review start`). A Kit
    // without it: the reviews stay listed as unreviewed scope, never a pass; with it: covered.
    const rows = kit(ws, lead(), ['team', 'status', '--workspace', ws], true).observations?.reviews ?? []
    if (rows.every((row: any) => typeof row.basis?.node !== 'string')) {
      assert.equal(said.length, 1)
      assert.match(said[0]!.content[0]!.text, /optical review R1 records no review basis \(recorded before review scopes\)/)
      t.diagnostic('this Kit records no review basis (round-9 K1): checked the unscoped rows are surfaced, not passed')
    } else {
      assert.deepEqual(said, [])
    }
    assert.ok(existsSync(join(ws, '.os-optics/designs', DESIGN, 'team', 'journal.jsonl')))
    assert.equal(existsSync(join(ws, '.os-optics/team/journal.jsonl')), false)
  })
})

/**
 * A bound working copy's review scope through the PATH shim (no runtime, no model, no real Kit): the shim's
 * `team review start` records each review's basis (branch, head node) and its `team status` reports the rows, and the
 * observer's delivery check asks it as the lead with the binding. The baseline of design D reviewed twice covers the
 * baseline, never variant `aspheric`, whose unreviewed scope is named once with no new dispatch; two fresh reviewers of
 * the variant then cover it; for a conversation continuing the baseline, the same branch's finished reviews count
 * whoever started them; reviews without a basis node are named as unreviewed scope.
 */
describe('team observer, review scope of a bound working copy (Kit shim)', { timeout: TIMEOUT }, () => {
  const DESIGN = 'd-0a1b2c3d4e5f'
  const SHIM = join(SHIM_DIR, 'os-optics-kit')

  function shim(ws: string, who: { session: string; root: string }, args: string[], variant?: string): any {
    const env: NodeJS.ProcessEnv = { PATH: PATH, HOME: join(ws, '..'), DSH_SESSION_ID: who.session, DSH_OSO_ROOT_SESSION_ID: who.root,
                                     DSH_OSO_DESIGN_ID: DESIGN, DSH_OSO_DESIGN_WORKSPACE: ws, ...(variant === undefined ? {} : { DSH_OSO_DESIGN_VARIANT: variant }) }
    return JSON.parse(execFileSync(process.execPath, [SHIM, ...args], { cwd: ws, env, encoding: 'utf8' }).trim().split('\n').at(-1)!)
  }
  /** Reviews R<n> of each kind by fresh writers, started by `root` on `variant` (absent: the baseline). */
  function reviewed(ws: string, root: string, variant?: string): void {
    for (const kind of ['optical', 'mission']) {
      const id = shim(ws, { session: root, root }, ['team', 'review', 'start', kind], variant).id
      shim(ws, { session: `${root}-${kind}-reviewer`, root }, ['team', 'review', 'submit', id, '--stage', 'initial', 'first.md'], variant)
      shim(ws, { session: `${root}-${kind}-reviewer`, root }, ['team', 'review', 'submit', id, '--stage', 'final', 'last.md'], variant)
    }
  }

  async function lead(ws: string, root: string, variant?: string) {
    const { installTeamObserver, runKitProcess } = await import('../../src/team-observer.ts')
    const listeners = new Map<string, (...args: any[]) => any>()
    const me = { id: root, status: 'running', session: { header: { id: root, agentPreset: 'os-optics-lead' } }, ctx: {} }
    const services: Record<string, unknown> = {
      agents: { get: (id: string) => (id === root ? me : undefined) },
      sessions: { get: (id: string) => (id === root ? me.session : undefined) },
      agentPresets: { composedPreset: () => undefined },
      workingDirectory: { get: () => ws },
      subagents: { listDescendants: async () => [], resolveName: async () => 'x', namesOf: () => ({ self: 'x' }) },
      sessionQuery: { observeSession: async () => ({ events: [], inheritedEventCount: 0, [Symbol.dispose]() {} }) },
    }
    const dir = join(ws, 'designs/lens-2c3d4e', variant === undefined ? 'main' : `variants/${variant}`)
    const kitCalls: { args: string[]; env: NodeJS.ProcessEnv }[] = []
    installTeamObserver({ get: (name: string) => services[name], on: ((event: string, listener: any) => { listeners.set(event, listener) }) as any }, {
      modeInForce: async () => 'autonomous', env: { PATH, HOME: join(ws, '..') },
      runKit: async (bin, args, options) => { kitCalls.push({ args: [...args], env: options.env }); return (scriptRunner() ?? runKitProcess)(bin, args, options) },
      bindings: { bindingFor: (id: string) => (id === root ? { workspace: ws, design: DESIGN, origin: 'user' as const, bound_at: 'x', dir, ...(variant === undefined ? {} : { variant }) } : undefined) },
    })
    const call = async (command: string) => {
      await listeners.get('tools/post-execute')!({ name: 'bash', arguments: { command }, agent: me },
        { isError: false, value: { exitCode: 0, stdout: { text: '{"status":"COMPLETED"}' } }, content: [] }, async () => ({ kind: 'accept' }))
    }
    const step = async () => (await listeners.get('agent/pre-step')!({ agent: me }, async () => ({ kind: 'enter', messages: [] }))).messages
    const stop = async () => {
      const steered: any[] = []
      await listeners.get('agent/turn-stopping')!({ agent: { ...me, steer: (m: unknown) => { steered.push(m) } }, turn: 1 })
      return steered as { source: { summary: string }; content: { text: string }[] }[]
    }
    // Delegated design work after the delivered checkpoint (the observer reads only the commands' text).
    await call('os-optics-kit node commit --branch a')
    await call('os-optics-kit node commit --branch b')
    assert.equal((await step()).length, 1, 'the checkpoint')
    await call('os-optics project run p.json --out-dir results/runs/a')
    return { stop, kitCalls }
  }

  function workspace(label: string): string {
    const root = mkdtempSync(join(tmpdir(), `oso-scope-${label}-`))
    mkdirSync(join(root, 'ws', '.oso-shim'), { recursive: true })
    writeFileSync(join(root, 'ws', '.oso-shim', 'head-node'), 'a1b2c3d4\n')
    return join(root, 'ws')
  }

  test('variant aspheric does not inherit its baseline\'s two reviews: the scope is named once, nothing dispatched', async () => {
    const ws = workspace('variant')
    reviewed(ws, 'S-first')
    const o = await lead(ws, 'S-lead', 'aspheric')
    // This conversation opened reviews of its own (so the Kit is asked) that are still pending.
    shim(ws, { session: 'S-lead', root: 'S-lead' }, ['team', 'review', 'start', 'optical'], 'aspheric')
    const said = await o.stop()
    assert.equal(said.length, 1)
    assert.equal(said[0]!.source.summary, 'Delivery check: unreviewed scope (optical, mission)')
    const text = said[0]!.content[0]!.text
    assert.match(text, /optical review R1 reviewed solution main, not solution aspheric: not counted/)
    assert.match(text, /mission review R2 reviewed solution main, not solution aspheric: not counted/)
    assert.match(text, /optical review R3 not finished \(pending\)/)
    assert.deepEqual(o.kitCalls.map(c => c.args), [['team', 'status', '--workspace', ws]], 'one status read; no review started')
    assert.equal(o.kitCalls[0]!.env.DSH_OSO_DESIGN_VARIANT, 'aspheric')
    assert.equal(o.kitCalls[0]!.env.DSH_OSO_DESIGN_DIR, join(ws, 'designs/lens-2c3d4e/variants/aspheric'))
    assert.deepEqual(await o.stop(), [], 'no retry')
  })

  test('two fresh reviews of the variant cover it; an unchanged continuation of the reviewed baseline passes', async () => {
    const ws = workspace('covered')
    reviewed(ws, 'S-first')
    const variant = await lead(ws, 'S-lead', 'aspheric')
    reviewed(ws, 'S-lead', 'aspheric')
    assert.deepEqual(await variant.stop(), [])
    // Another conversation continues the baseline: finished reviews of the same design and branch with no commit
    // since count whichever conversation started them (its own optical one, the first conversation's mission one);
    // the baseline reviews that predate its work do not.
    const next = await lead(ws, 'S-next')
    const own = shim(ws, { session: 'S-next', root: 'S-next' }, ['team', 'review', 'start', 'optical']).id
    shim(ws, { session: 'S-next-r', root: 'S-next' }, ['team', 'review', 'submit', own, '--stage', 'final', 'last.md'])
    shim(ws, { session: 'S-next', root: 'S-next' }, ['team', 'review', 'start', 'mission'])
    reviewed(ws, 'S-first')
    assert.deepEqual(await next.stop(), [])
  })

  test('reviews started before the working copy had a committed version (no basis node) are surfaced as unreviewed scope', async () => {
    const ws = workspace('nobasis')
    writeFileSync(join(ws, '.oso-shim', 'head-node'), '')
    reviewed(ws, 'S-lead')
    const o = await lead(ws, 'S-lead')
    shim(ws, { session: 'S-lead', root: 'S-lead' }, ['team', 'review', 'start', 'optical'])
    const said = await o.stop()
    assert.equal(said.length, 1)
    assert.match(said[0]!.content[0]!.text, /optical review R1 started before solution main had a committed version: commit it, then a new review can cover it/)
    assert.match(said[0]!.content[0]!.text, /mission review R2 started before solution main had a committed version/)
  })
})
