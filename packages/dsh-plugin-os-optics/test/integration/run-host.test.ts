/**
 * A managed run with the real OS Optics Kit: its meter runs and measures the jobs, and its delivery ledger records the run
 * through the one host writer (src/run-host). The model is scripted. Needs `OS_OPTICS_KIT_BIN_DIR`, a folder that holds
 * `os-optics-kit` beside the Python it is installed in (on Windows also the `Scripts` folder of that installation), of a
 * Kit with numerical jobs and delivery portfolios.
 *
 * On Windows the Kit has no boundary to measure jobs in (os-optics-kit docs/en/numerical-jobs.md), so the tests that
 * measure jobs are not defined there; one test instead shows that a managed run is refused before its first model call,
 * and fails once the Kit can measure jobs on Windows. The blind reader needs no meter and runs everywhere.
 */
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync, type ChildProcess } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { RunManifest } from '../../src/team-control/contract.ts'
import { Bridge } from '../../src/run-host/bridge.ts'
import type { HostReport } from '../../src/run-host/index.ts'
import { KitMeter } from '../../src/run-host/numerical.ts'
import { sha256 } from '../../src/team-control/canonical.ts'
import type { LedgerSummary } from '../../src/run-host/ledger.ts'
import { sh, WINDOWS } from '../support/agent-shell.ts'
import { kitProgram, kitPython } from '../support/kit-bin.ts'
import { fixture, type Row } from '../support/headless-run.ts'
// @ts-expect-error -- plain ESM harness without declarations
import { PKG_DIR, readJsonl } from '../harness/runtime.mjs'
// @ts-expect-error -- plain ESM mock
import { scriptMarker } from '../fixtures/mock-model/server.mjs'

const BIN = process.env.OS_OPTICS_KIT_BIN_DIR ?? ''
const PYTHON = kitPython(BIN)
const kit = BIN === '' ? 'set OS_OPTICS_KIT_BIN_DIR to a folder holding a real os-optics-kit and its Python' : false
/** What the Kit's meter can measure here (`numerical_jobs probe`). */
const probe = (): { exit: number | null; output: string; local?: { available?: boolean; gaps?: string[] } } => {
  const { status, stdout, stderr } = spawnSync(PYTHON, ['-I', '-m', 'os_optics_kit.numerical_jobs', 'probe'], { encoding: 'utf8' })
  try { return { ...JSON.parse(stdout), exit: status, output: stderr } } catch { return { exit: status, output: `${stdout}${stderr}` } }
}
const usable = (): string | false => kit || (probe().local?.available === true ? false : 'this Kit cannot measure jobs here')
const skip = WINDOWS ? kit : usable()
/** A test that measures jobs: not defined on Windows, where the Kit cannot (see above). */
const measured = (WINDOWS ? () => {} : test) as typeof test
const HOST = join(PKG_DIR, 'lib/os-optics-run-host.mjs')
const MANIFEST: RunManifest = { schema: 'os-optics.run.v1', run_id: 'demo-01', task: 'neutral', arm: 'B0', capacity: 2, budget_us: 60_000_000,
  wall_limit_us: 100_000_000, physical_cores: 1, max_calls: 4, model_ref: 'local-fixture', meter: 'host' }
/** A public case of the Kit. Its source comes first. */
function seed(root: string, name = 'beam-expander'): Row {
  const { status, stderr } = spawnSync(kitProgram(BIN, 'os-optics-kit'), ['cases', 'copy', name, '--dest', join(root, 'case')], { cwd: root, encoding: 'utf8' })
  assert.equal(status, 0, stderr)
  const file = (readdirSync(join(root, 'case'), { recursive: true }) as string[]).find(file => file.endsWith('project.json'))!
  return JSON.parse(readFileSync(join(root, 'case', file), 'utf8'))
}

test('an explicit assignment reaches the Kit ledger before any computation', { skip: kit }, async t => {
  const root = mkdtempSync(join(tmpdir(), 'oso-roles-'))
  const bridge = await Bridge.start('ledger', PYTHON, { cwd: root })
  t.after(async () => { await bridge.close(); rmSync(root, { recursive: true, force: true }) })
  const file = join(root, 'seed.json')
  writeFileSync(file, JSON.stringify(seed(root)))
  const assignment = { schema: 'os-optics.assignment.v1', roster: 'fixed', execution: 'posts', secretary: true, reviews: [] }
  const { path, run_id } = await bridge.call<{ path: string; run_id: string }>('issue', { instance: 'lead-1', seed: file,
    config: { task: 'neutral', arm: 'B1', assignment, host: 'host-1', meter: 'synthetic', capacity: 2, budget_us: 10000 } })
  const init = JSON.parse(readFileSync(path, 'utf8')).events[0]
  const config = init.args.config
  if (!config.assignment) {
    assert.equal(config.arm, 'Full')
    return
  }
  assert.deepEqual([config.arm, config.assignment], ['B1', assignment])
  const write = (instance: string, action: string, data: object, causes: string[] = []) =>
    bridge.call<Row>('write', { instance, fresh: false, action, data, causes })
  await write('lead-1', 'assign', { post: 'secretary', previous: null, instance: 'sec-1' })
  const data = { kind: 'brief', sha256: 'a'.repeat(64) }
  const row = await write('sec-1', 'record', data)
  assert.deepEqual([row.accepted, row.args], [true, data])
  await write('lead-1', 'assign', { post: 'executor', previous: null, instance: 'ex-1' })
  await write('lead-1', 'delegate', { post: 'executor', task_id: 't1' })
  const decision = await write('ex-1', 'decision', { decision: 'd1' }, [init.id])
  const attribution = { action: 'call-1', origin: 'team', operation: 'other', design_sha256: data.sha256 }
  const job = { job: 'j1', input_sha256: data.sha256 }
  const started = await write('ex-1', 'job', { ...job, kind: 'optics', attribution, task_id: 't1' }, [decision.id])
  assert.deepEqual([started.accepted, started.args.attribution], [true, attribution])
  await write('host-1', 'receipt', { ...job, run_id, execution: 'exec-1', status: 'succeeded', attempt: 1, started_us: 1,
    user_us: 5, system_us: 0, wall_us: 10, verified: true, result_sha256: 'b'.repeat(64) })
  await bridge.call('replay', { path, cuts: [50, 100] })
})

/** Burns `seconds` of CPU time and prints a reading of the design it was given. */
const PROGRAM = `import json, sys, time
design = json.load(open(sys.argv[1])); seconds = float(sys.argv[2])
while time.process_time() < seconds: pass
source = design["components"][0]["source_model"]
print(json.dumps({"measurements": [{"quantity": "mtf", "unit": "1", "value": source["waist_radius_mm"] / 10, "field": 0}],
                  "conditions": {"cutoff_lp_mm": 50}}))
`
const job = (seconds: number | string) => ({ tool: 'numerical_job', args: { kind: 'optics', command: ['python3', 'measure.py', 'project.json', String(seconds)] } })
const KIT = 'os-optics-kit node portfolio'
const PREPARE = sh(`cat > measure.py <<'EOF'\n${PROGRAM}EOF\n`)

async function managed(t: TestContext, change: Partial<RunManifest> = {}, settings: { numerical?: object; delivery?: object } = {}) {
  const setup = await fixture(t, { kit: BIN, rows: `- insert:
    - id: os-optics-run-host
      name: ${JSON.stringify(HOST)}
      config: !!js JSON.parse(process.getBuiltinModule('node:fs').readFileSync(process.env.HOME + '/host.json', 'utf8'))
` })
  const { root } = setup
  const at = (name: string): string => join(root, name)
  const design = seed(root)
  writeFileSync(at('seed.json'), JSON.stringify(design))
  writeFileSync(at('host.json'), JSON.stringify({
    observation: { stream: at('stream.ndjson'), local: at('local.ndjson'), report: at('report.json') },
    numerical: { python: PYTHON, state: at('meter'), boundary: 'local', accept: ['local'], ...settings.numerical },
    delivery: { python: PYTHON, seed: at('seed.json'), export: at('export'), ...settings.delivery },
  }))
  writeFileSync(at('run.json'), JSON.stringify({ ...MANIFEST, ...change }))
  return {
    ...setup, at, design,
    /** A script for the lead and the reviewers, or a task that carries the script of each agent. */
    async start(script: object | string, started?: (proc: ChildProcess) => void) {
      if (typeof script !== 'string') setup.mock.script(script)
      const run = await setup.run(typeof script === 'string' ? `Design a lens. ${script}` : 'Design a lens.', { manifest: at('run.json'), started })
      const report = existsSync(at('report.json')) ? JSON.parse(readFileSync(at('report.json'), 'utf8')) as HostReport : undefined
      const delivery = report?.delivery as LedgerSummary | undefined
      const stream: Row[] = existsSync(at('stream.ndjson')) ? readJsonl(at('stream.ndjson')) : []
      const ledger: Row[] = delivery?.ledger === undefined ? [] : JSON.parse(readFileSync(delivery.ledger, 'utf8')).events
      const control = JSON.parse(/OS Optics managed run: (\{.*\})/.exec(run.stderr)?.[1] ?? 'null') as Row | null
      return { ...run, report, delivery, stream, ledger, control, why: `${run.diagnostic}\n${JSON.stringify(delivery, null, 1)}` }
    },
  }
}
const results = (trace: readonly Row[]): string[] => trace.filter(row => row.type === 'tool/result')
  .map(row => row.data.message.content.map((block: { text?: string }) => block.text ?? '').join(''))
const wrong = (ledger: readonly Row[]): Row[] => ledger.filter(event => !event.accepted)

measured('one designer: measured jobs, a second design and the owner\'s closure in one ledger', { skip }, async (t) => {
  const { start, at, base, design } = await managed(t)
  const second = structuredClone(design)
  second.components[0].source_model.waist_radius_mm = 0.5
  const outside = at('outside')
  const run = await start({ lead: { steps: [
    [PREPARE],
    [job(0.3), { tool: 'numerical_job', args: { kind: 'optics', command: ['touch', outside] } }],
    [{ tool: 'ask_user_question', args: { questions: [{ id: 'q', header: 'Form', question: 'Which form?', options: [{ label: 'A', description: 'a' }, { label: 'B', description: 'b' }], multi_select: false }] } }, job(0.6)],
    [sh(`cat > project.json <<'EOF'\n${JSON.stringify(second)}\nEOF\nos-optics-kit node commit project.json`)],
    [sh(`${KIT} add s1 --expect 0`)],
    [sh(`${KIT} snapshot`), sh(`${KIT} event boundary '{}'`)],
    [sh(`${KIT} close --expect 1`)],
  ], final: 'Two designs are delivered.' } })
  run.ok()
  assert.deepEqual(results(run.trace).filter(text => /\[exit code: |moved to background/.test(text)), [], 'every shell step took effect before the next one')
  assert.equal(run.report?.status, 'settled', run.why)
  assert.deepEqual([run.report?.first_stop, run.delivery?.stop, run.delivery?.state], ['closed', 'closed', 'settled'], run.why)
  assert.deepEqual(run.delivery?.membership.differences, [])
  assert.deepEqual([run.control?.qualified, run.control?.missing], [true, []], run.why)
  assert.deepEqual(wrong(run.ledger), [])
  // The Kit's own numbers, no estimate: each program burnt the time it was told to.
  const receipts = run.ledger.filter(event => event.action === 'receipt' && event.args.status === 'succeeded')
  assert.equal(receipts.length, 2)
  assert.ok(receipts[0]!.args.user_us + receipts[0]!.args.system_us >= 300_000 && receipts[1]!.args.user_us + receipts[1]!.args.system_us >= 600_000)
  assert.equal(run.report?.spent_us, run.ledger.at(-1)!.spent_us)
  assert.deepEqual(run.report?.numerical, { boundaries: ['local'], coverage: ['waited_descendants'] })
  assert.ok(!existsSync(outside), 'a job cannot write where the agent\'s shell cannot')
  // The question changed nothing: a neutral answer from the host, work went on, and nobody counts as a person.
  assert.ok(results(run.trace).includes('User unavailable.'))
  assert.deepEqual([run.report?.interventions.requests, run.report?.interventions.human_replies, run.report?.interventions.automatic_continuations], [1, 0, 0])
  assert.equal(run.delivery?.membership.cuts['100']?.members, 2)
  assert.equal(run.delivery?.export?.projects, 2)
  assert.ok(existsSync(join(at('export'), 'ledger.json')))
  assert.ok(!readFileSync(at('stream.ndjson'), 'utf8').includes('waist_radius_mm'), 'the shared stream has no tool input')
  // The recorded stream alone gives the same report.
  const again = spawnSync(process.execPath, [HOST, 'report', at('stream.ndjson')], { encoding: 'utf8', env: base as NodeJS.ProcessEnv })
  const { numerical: _numerical, delivery: _delivery, ...observed } = run.report!
  assert.deepEqual(JSON.parse(again.stdout), observed)
})

measured('a model that fails for good ends the run as a fault: the ledger settles and the finished designs are exported', { skip }, async (t) => {
  const { start, at, design } = await managed(t)
  const second = structuredClone(design)
  second.components[0].source_model.waist_radius_mm = 0.5
  const run = await start({ lead: { steps: [
    [PREPARE],
    [job(0.2)],
    [sh(`cat > project.json <<'EOF'\n${JSON.stringify(second)}\nEOF\nos-optics-kit node commit project.json`)],
    [sh(`${KIT} add s1 --expect 0`)],
    [{ http: 503 }],
  ] } })
  assert.equal(run.code, 1)
  assert.deepEqual([run.control?.failed, run.control?.stop, run.control?.model_failure], [true, null, 'SERVER'], run.why)
  assert.deepEqual([run.report?.status, run.report?.first_stop, run.delivery?.stop, run.delivery?.state], ['settled', 'fatal_fault', 'fatal_fault', 'settled'], run.why)
  assert.deepEqual([run.control?.qualified, run.control?.missing], [true, []], run.why)
  assert.deepEqual([run.delivery?.export?.projects, existsSync(join(at('export'), 'ledger.json'))], [2, true])
  assert.ok(run.report!.spent_us! >= 200_000)
})

measured('a Kit command that outlasts the time limit of the shell, or is sent to the background, still ends before its call', { skip }, async (t) => {
  const { start } = await managed(t)
  const slow = (command: string, more: object) => ({ tool: 'bash', args: { command: `sleep 2; ${command}`, description: 'Use the Kit', ...more } })
  const run = await start({ lead: { steps: [
    [slow(`${KIT} snapshot`, { timeoutMs: 500 })],
    [slow(`${KIT} close --expect 7`, { run_in_background: true })],
    [slow(`${KIT} close --expect 0`, { timeoutMs: 500 })],
  ], final: 'Closed.' } })
  run.ok()
  const [snapshot, refused, closed] = results(run.trace)
  assert.match(snapshot!, /"snapshots"/)
  assert.match(refused!, /REVISION_CHANGED[^]*\[exit code: \d+\]/)
  assert.match(closed!, /"action":\s*"close"/)
  assert.deepEqual([run.report?.status, run.report?.first_stop, run.delivery?.stop, run.delivery?.state], ['settled', 'closed', 'closed', 'settled'], run.why)
  assert.deepEqual([run.control?.qualified, run.control?.missing], [true, []], run.why)
})

measured('a team with a mission review reads the ledger\'s own packets, the disclosure after its first judgement', { skip }, async (t) => {
  const { start, mock } = await managed(t, { arm: 'Full' })
  const submit = (stage: string, verdict: string, finding: string) => ({ tool: 'review_submit', args: { stage, verdict, finding } })
  const run = await start({
    lead: { steps: [
      [PREPARE],
      [job(0.2)],
      // A text that no record keeps whole costs nothing but another request.
      [{ tool: 'team_review', args: { kind: 'mission', rules: 'See /srv/rules.md', explanations: 'WHY-TEXT', ranking: ['job-1'] } }],
      [{ tool: 'team_review', args: { kind: 'mission', rules: 'RULE-TEXT', explanations: 'WHY-TEXT', ranking: ['job-1'] } }, job(0.4)],
    ], final: 'Delivered.' },
    reviewer: { steps: [[submit('initial', 'unknown', 'One reading only.')], [submit('disclosure', 'reject', 'The rule is no evidence.')]], final: 'Over.' },
  })
  run.ok()
  assert.deepEqual([run.report?.status, run.delivery?.state, run.delivery?.stop], ['settled', 'settled', 'other_return'], run.why)
  assert.deepEqual([run.control?.qualified, run.control?.missing], [true, []], run.why)
  assert.ok(results(run.trace).some(text => /The rules hold something.*srv\/rules/.test(text)))
  assert.deepEqual(wrong(run.ledger), [])
  const order = run.ledger.filter(event => ['invite', 'packet', 'judgment'].includes(event.action)).map(event => event.args.stage === undefined ? event.action : `${event.action} ${event.args.stage}`)
  assert.deepEqual(order, ['invite', 'packet initial', 'judgment initial', 'packet disclosure', 'judgment disclosure'])
  const asked: any[] = mock.bodies().filter((body: any) => JSON.stringify(body.tools ?? []).includes('review_submit'))
  const [first, later] = [JSON.stringify(asked[0].messages), JSON.stringify(asked.at(-1).messages)]
  assert.ok(first.includes('waist_radius_mm') && first.includes('cutoff_lp_mm'), 'the first view has the prescription and the conditions')
  for (const hidden of ['RULE-TEXT', 'WHY-TEXT', 'job-1', 'project.json']) assert.ok(!first.includes(hidden), hidden)
  assert.ok(later.includes('RULE-TEXT') && later.includes('WHY-TEXT'))
  assert.deepEqual(asked[0].tools.map((tool: any) => tool.function.name), ['review_submit'])
})

measured('a team: overlapping work, a failed job, a successor whose predecessor\'s job is cancelled, and nothing left out of the ledger', { skip }, async (t) => {
  const { start, base, workspace } = await managed(t, { arm: 'B1', physical_cores: 2 })
  const delegate = (post: string, task_id: string, steps: object[]) => ({ tool: 'team_delegate', args: { post, task_id, brief: scriptMarker({ steps, final: 'Reported.' }) } })
  const finish = (task_id: string) => ({ tool: 'team_finish_task', args: { task_id, result: 'Done.' } })
  const wait = { tool: 'wait_agent', args: { timeout_ms: 10_000 } }
  const run = await start(scriptMarker({ steps: [
    [PREPARE],
    // Both instances of the first post get this task. The lead replaces the first one while its job runs.
    [delegate('lens-designer', 'form', [[job(5)], [finish('form')]]),
      delegate('imaging-optimizer', 'focus', [[job('none')], [sh(`${KIT} add s1 --expect 0`)], [finish('focus')]])],
    [{ tool: 'ask_user_question', delayMs: 2500, args: { questions: [{ id: 'q', header: 'Form', question: 'Which form?', options: [{ label: 'A', description: 'a' }, { label: 'B', description: 'b' }], multi_select: false }] } }],
    [{ tool: 'team_replace', args: { post: 'lens-designer', handoff: 'Mind the edge field.' } }],
    [wait], [wait],
  ], final: 'Handed over.' }))
  run.ok()
  assert.deepEqual([run.report?.status, run.report?.first_stop, run.delivery?.state, run.delivery?.membership.differences], ['settled', 'other_return', 'settled', []], run.why)
  assert.deepEqual([run.control?.qualified, run.control?.missing], [true, []], run.why)
  assert.deepEqual(wrong(run.ledger), [])
  const of = (action: string): Row[] => run.ledger.filter(event => event.action === action)
  const ends = of('receipt').filter(event => event.args.status !== 'running')
  assert.deepEqual(ends.map(event => event.args.status).sort(), ['cancelled', 'failed', 'succeeded'], run.why)
  assert.ok(ends.every(event => event.args.verified && event.args.reconciled))
  assert.equal(run.report?.spent_us, ends.reduce((sum, event) => sum + event.args.user_us + event.args.system_us, 0), 'a cancelled and a failed job cost what they used')
  const [first, second] = of('assign').filter(event => event.args.post === 'lens-designer')
  assert.equal(second!.args.previous, first!.args.instance)
  // The question was asked while a job ran. It stopped nothing, and the host's answer is no person's.
  const at = (test: (event: Row) => boolean): number => run.ledger.findIndex(test)
  const asked = at(event => event.action === 'signal' && event.args.kind === 'request')
  assert.ok(at(event => event.action === 'receipt' && event.args.status === 'running') < asked && asked < at(event => event.action === 'receipt' && event.args.status === 'cancelled'))
  assert.deepEqual([run.report?.interventions.requests, run.report?.interventions.human_replies, run.report?.interventions.automatic_continuations], [1, 0, 0])
  // Only the owner changes the delivery.
  assert.ok(run.stream.some(row => row.action === 'authorize' && row.args.allowed === false && row.args.code === 'OWNER_ONLY'))
  assert.equal(of('add').length, 0)
  // Another process of the Kit reads the same from the ledger alone.
  const replay = spawnSync(kitProgram(BIN, 'os-optics-kit'), ['node', 'portfolio', 'replay', run.delivery!.ledger!], { cwd: workspace, encoding: 'utf8', env: base as NodeJS.ProcessEnv })
  assert.equal(replay.status, 0, replay.stderr)
})

const delegate = (post: string, task_id: string, steps: object[]) => ({ tool: 'team_delegate', args: { post, task_id, brief: scriptMarker({ steps, final: 'Reported.' }) } })
const finish = (task_id: string) => ({ tool: 'team_finish_task', args: { task_id, result: 'Done.' } })
const wait = { tool: 'wait_agent', args: { timeout_ms: 20_000 } }

measured('a post that the lead adds, and one that gets a second task later, are in the ledger and in a complete record', { skip }, async (t) => {
  const { start } = await managed(t, { arm: 'Full' })
  const run = await start(scriptMarker({ steps: [
    [{ tool: 'team_reorganize', args: { action: 'add-post', post: 'thermal-check' } }],
    [delegate('thermal-check', 'heat', [[PREPARE], [job(0.2)], [finish('heat')]])], [wait],
    [delegate('thermal-check', 'heat-2', [[job(0.2)], [finish('heat-2')]])], [wait],
    [sh(`${KIT} close --expect 0`)],
  ], final: 'Handed over.' }))
  run.ok()
  assert.deepEqual([run.control?.qualified, run.control?.missing, run.delivery?.state, run.report?.first_stop], [true, [], 'settled', 'closed'], run.why)
  assert.deepEqual([run.report?.coverage.complete, run.report?.coverage.problems], [true, []], run.why)
  assert.deepEqual(run.ledger.filter(event => event.action === 'delegate').map(event => event.args), [{ task_id: 'heat', post: 'thermal-check' }, { task_id: 'heat-2', post: 'thermal-check' }])
  assert.equal(run.ledger.filter(event => event.action === 'job').length, 2)
})

measured('a lead that only directs: posts compute and keep the record, the lead selects, reviews and closes, and the ledger agrees', { skip }, async (t) => {
  const assignment = { schema: 'os-optics.assignment.v1', roster: 'fixed', execution: 'posts', reviews: ['optical', 'mission'], secretary: true } as const
  const { start, design } = await managed(t, { arm: 'B1', assignment })
  const second = structuredClone(design)
  second.components[0].source_model.waist_radius_mm = 0.5
  const submit = (stage: string) => ({ tool: 'review_submit', args: { stage, verdict: 'accept', finding: 'Fine.' } })
  const run = await start(scriptMarker({ steps: [
    [delegate('secretary', 'notes', [[{ tool: 'team_record', args: { brief: 'The goal.', decisions: 'None yet.' } }], [finish('notes')]])], [wait],
    [PREPARE, job(0.2), { tool: 'team_reorganize', args: { action: 'move-task', post: 'secretary', task_id: 'notes' } }],
    // A design in a note is still the lead's own work.
    [{ tool: 'write', args: { file_path: 'plan.md', content: JSON.stringify(second) } }], [sh('os-optics-kit node commit plan.md')],
    [delegate('executor', 't1', [[PREPARE], [job(0.2)], [sh(`cat > project.json <<'EOF'\n${JSON.stringify(second)}\nEOF\nos-optics-kit node commit project.json`)], [job(0.3)], [finish('t1')]])], [wait],
    [sh(`${KIT} add s1 --expect 0`)],
    [{ tool: 'team_review', args: { kind: 'mission', rules: 'The larger value.', explanations: 'Two results.', ranking: ['job-2', 'job-1'] } }],
    [sh(`${KIT} close --expect 1`)],
  ], final: 'Handed over.', reviewer: { steps: [[submit('initial')], [submit('disclosure')]], final: 'Over.' } }))
  run.ok()
  assert.deepEqual([run.control?.qualified, run.control?.missing, run.delivery?.state, run.report?.first_stop], [true, [], 'settled', 'closed'], run.why)
  assert.deepEqual([run.report?.coverage.complete, run.report?.coverage.problems, wrong(run.ledger)], [true, [], []], run.why)
  const refused = run.stream.filter(row => row.action === 'authorize' && !row.args.allowed).map(row => row.args.code)
  assert.deepEqual(refused.sort(), ['CAPABILITY_ABSENT', 'EXECUTION_RESERVED', 'EXECUTION_RESERVED', 'EXECUTION_RESERVED'])
  assert.ok(!JSON.stringify(run.stream).includes('"key-'), 'the shared stream knows every field of this run')
  const assigned = run.ledger[0]!.args.config.assignment
  assert.deepEqual(run.delivery?.organization, assigned ? { arm: 'B1', enforced_by: 'ledger' } : { arm: 'Full', enforced_by: 'host' })
  if (assigned) assert.deepEqual(assigned, assignment)
  assert.deepEqual(run.ledger.filter(event => event.action === 'record').map(event => event.args.kind), assigned ? ['brief', 'decisions'] : [])
  assert.equal(run.delivery?.membership.cuts['100']?.members, 2)
  // One file name, two designs, each reading with its own.
  const designs = run.stream.filter(row => row.action === 'job-design').map(row => row.args.design)
  const inputs = run.stream.filter(row => row.action === 'job-source').map(row => row.args.designs)
  const sources = run.stream.filter(row => row.action === 'job-source')
  assert.deepEqual(run.ledger.filter(event => event.action === 'job').map(event => event.args.attribution),
    sources.map(row => assigned ? { action: row.args.call, origin: 'team', operation: 'other', design_sha256: row.args.designs[0] } : undefined))
  assert.deepEqual([designs.length, new Set(designs).size, inputs], [2, 2, designs.map(design => [design])], run.why)
  assert.deepEqual(run.stream.filter(row => row.action === 'record').map(row => row.args.kind), ['brief', 'decisions'])
})

measured('the lead closes the delivery while one post waits for a command and another one thinks, and both stop', { skip }, async (t) => {
  const { start } = await managed(t, { arm: 'B1' })
  const run = await start(scriptMarker({ steps: [
    [delegate('lens-designer', 't1', [[PREPARE], [job(0.2)], [sh('sleep 40')], [finish('t1')]]),
      delegate('imaging-optimizer', 't2', [[{ ...finish('t2'), delayMs: 9000 }]])],
    [{ ...sh(`os-optics-kit node log > /dev/null; ${KIT} close --expect 0`), delayMs: 6000 }],
  ], final: 'Handed over.' }))
  run.ok()
  assert.equal(run.delivery?.refused, undefined, run.why)
  assert.deepEqual([run.report?.first_stop, run.delivery?.state, wrong(run.ledger)], ['closed', 'settled', []], run.why)
  assert.deepEqual([run.control?.qualified, run.control?.missing], [true, []], run.why)
  assert.equal(run.trace.filter(row => row.type === 'turn/start').length, 1, 'nothing wakes the lead after its closing answer')
  assert.ok(run.stream.findLast(row => row.action === 'run-state')!.at_us < 35_000_000, 'the run does not wait for the command')
})

measured('a flexible team without reviews adds a post and moves a task in the ledger', { skip }, async (t) => {
  const { start } = await managed(t, { arm: 'Full', assignment: { schema: 'os-optics.assignment.v1', roster: 'flexible', execution: 'posts', reviews: [], secretary: false } })
  const run = await start(scriptMarker({ steps: [
    [{ tool: 'team_reorganize', args: { action: 'add-post', post: 'helper' } }],
    [delegate('helper', 'help', [[PREPARE], [finish('help')]])], [wait],
    [delegate('executor', 't1', [[job(0.2)]])], [wait],
    [{ tool: 'team_reorganize', args: { action: 'move-task', post: 'helper', task_id: 't1' } }], [wait],
    [sh(`${KIT} close --expect 0`)],
  ], final: 'Handed over.' }))
  run.ok()
  assert.deepEqual([run.control?.qualified, run.control?.missing, run.delivery?.state, run.report?.first_stop], [true, [], 'settled', 'closed'], run.why)
  assert.deepEqual([run.report?.coverage.complete, wrong(run.ledger)], [true, []], run.why)
  assert.deepEqual(run.ledger.filter(event => event.action === 'reassign').map(event => event.args), [{ task_id: 't1', post: 'helper' }], run.why)
})

measured('a command whose exit code is a verdict keeps its result, and any other nonzero code is a failure', { skip }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'oso-verdict-'))
  const meter = new KitMeter({ python: PYTHON, state: join(root, 'meter'), boundary: 'local', accept: ['local'] }, MANIFEST)
  // Its folder goes once its process has: Windows keeps the folder that a process works in.
  t.after(async () => { await meter.close(); rmSync(root, { recursive: true, force: true }) })
  await meter.prepare()
  const origin_us = Number(process.hrtime.bigint() / 1000n)
  const input_document = '{}'
  const run = (job: string, argv: string[]) => meter.run({ run_id: MANIFEST.run_id, job, attempt: 1, kind: 'optics', input_sha256: sha256(input_document), remaining_us: 60_000_000,
    deadline_us: 100_000_000, now_us: 1, origin_us, physical_cores: 1, argv, cwd: root, input_document, inputs: [], environment: {},
    launch: [PYTHON, '-c', `print('{"measurements": [{"quantity": "mtf", "unit": "1", "value": 0.2}]}'); raise SystemExit(1)`] },
  { signal: new AbortController().signal, onReceipt: () => {} })
  const verdict = await run('j1', ['os-optics-kit', 'study', 'imaging', 'evaluate', 'project.json'])
  assert.deepEqual([verdict.receipt.status, verdict.receipt.measurements?.length], ['succeeded', 1])
  assert.match(verdict.output!, /exit code 1, which is its verdict/)
  assert.equal((await run('j2', ['python3', 'evaluate.py'])).receipt.status, 'failed')
})

measured('a host that is killed leaves an interrupted run, which is never reported as settled', { skip }, async (t) => {
  const { start, at, base } = await managed(t)
  const run = await start({ lead: { steps: [[PREPARE], [job(0.2)], [job(60)]], final: 'Never said.' } }, (proc) => {
    const watch = setInterval(() => {
      const rows: Row[] = existsSync(at('stream.ndjson')) ? readFileSync(at('stream.ndjson'), 'utf8').split('\n').slice(0, -1).map(line => JSON.parse(line)) : []
      const receipts = rows.filter(row => row.action === 'receipt').map(row => row.args.status)
      if (receipts.includes('succeeded') && receipts.at(-1) === 'running') proc.kill('SIGKILL')
    }, 100)
    proc.on('close', () => { clearInterval(watch) })
  })
  assert.deepEqual([run.code, run.report, run.control], [null, undefined, null])
  const reconcile = (): Row => {
    const { status, stdout, stderr } = spawnSync(process.execPath, [HOST, 'reconcile', at('local.ndjson'), at('meter')], { encoding: 'utf8', env: base as NodeJS.ProcessEnv })
    assert.equal(status, 1, stderr)
    return JSON.parse(stdout)
  }
  const summary = reconcile()
  assert.deepEqual([summary.state, summary.stop], ['open', null], JSON.stringify(summary, null, 1))
  const events: Row[] = JSON.parse(readFileSync(summary.ledger, 'utf8')).events
  assert.deepEqual(wrong(events), [])
  assert.ok(events.some(event => event.action === 'receipt' && event.args.status === 'succeeded'), 'what was measured is kept')
  assert.equal(reconcile().head, summary.head, 'a second pass adds nothing')
  const again = JSON.parse(spawnSync(process.execPath, [HOST, 'report', at('stream.ndjson')], { encoding: 'utf8', env: base as NodeJS.ProcessEnv }).stdout)
  assert.notEqual(again.status, 'settled')
  assert.equal(again.first_stop, null)
})

measured('a job that prints NaN has no readings and harms nothing else', { skip }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'oso-nan-'))
  const meter = new KitMeter({ python: PYTHON, state: join(root, 'meter'), boundary: 'local', accept: ['local'] }, MANIFEST)
  // Its folder goes once its process has: Windows keeps the folder that a process works in.
  t.after(async () => { await meter.close(); rmSync(root, { recursive: true, force: true }) })
  await meter.prepare()
  const origin_us = Number(process.hrtime.bigint() / 1000n)
  const input_document = '{}'
  const run = (job: string, value: string) => meter.run({ run_id: MANIFEST.run_id, job, attempt: 1, kind: 'optics', input_sha256: sha256(input_document), remaining_us: 60_000_000,
    deadline_us: 100_000_000, now_us: 1, origin_us, physical_cores: 1, argv: [], cwd: root, input_document, inputs: [], environment: {},
    launch: [PYTHON, '-c', `print('{"measurements": [{"quantity": "mtf", "unit": "1", "value": ${value}}], "conditions": {"cutoff": 50}}')`] },
  { signal: new AbortController().signal, onReceipt: () => {} })
  for (const [job, value] of [['j1', 'NaN'], ['j2', '1e999']] as const) {
    const { receipt, output } = await run(job, value)
    assert.deepEqual([receipt.status, receipt.measurements, receipt.reconciled], ['succeeded', undefined, true])
    assert.match(output!, /not on record as readings/)
  }
  assert.deepEqual((await run('j3', '0.4')).receipt.measurements, [{ quantity: 'mtf', unit: '1', value: 0.4 }])
})

test('text that the team wrote into a design does not reach a blind reader', { skip: kit }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'oso-neutral-'))
  const design = seed(root, 'achromatic-imaging')
  writeFileSync(join(root, 'case.json'), JSON.stringify(design))
  const [first, second] = design.model_materials
  Object.assign(first, { basis: 'Best of three candidates, see https://example.com/fit', display_name: 'Preferred glass',
    copied_from: { catalog_version: '2026-12-03.1', material_id: 'THE_BEST_GLASS', source_edition: 'datasheet' } })
  // The team names the second glass itself, and the lens uses it by that name: a Project the Engine can still lower
  // (material ids are upper case).
  const chosen = 'THE-SECOND-ONE-IS-BETTER'
  const renamed = second.material_id
  second.material_id = chosen
  for (const model of design.optical_models) {
    if (Array.isArray(model.model?.media)) model.model.media = model.model.media.map((medium: string) => medium === renamed ? chosen : medium)
  }
  assert.ok(JSON.stringify(design.optical_models).includes(chosen), 'the case uses its second glass in a lens')
  writeFileSync(join(root, 'design.json'), JSON.stringify(design))
  // A design whose observation names a medium that does not exist is refused by the Kit, and the reason comes back.
  const broken = structuredClone(design)
  broken.observations[0].medium = 'no-such-medium'
  writeFileSync(join(root, 'broken.json'), JSON.stringify(broken))
  const bridge = await Bridge.start('ledger', PYTHON, { cwd: root })
  t.after(async () => { await bridge.close(); rmSync(root, { recursive: true, force: true }) })
  type Neutral = { project: Row | null; refused: string[] }
  const control = await bridge.call<Neutral>('neutral', { files: [join(root, 'case.json')] })
  assert.ok(control.project !== null && control.refused.length === 0, `the Kit shows the case as it copied it: ${JSON.stringify(control.refused)}`)
  const refusal = await bridge.call<Neutral>('neutral', { files: [join(root, 'broken.json')] })
  assert.equal(refusal.project, null)
  assert.equal(refusal.refused.length, 1, JSON.stringify(refusal))
  assert.match(refusal.refused[0]!, /^broken\.json: /)

  const { project: shown, refused } = await bridge.call<Neutral>('neutral', { files: [join(root, 'design.json')] })
  assert.deepEqual(refused, [], `the Kit shows the design that the team edited: ${JSON.stringify(refused)}`)
  assert.notEqual(shown, null, 'the Kit makes the design anonymous')
  assert.doesNotMatch(JSON.stringify(shown), /Best of|example\.com|Preferred|datasheet|SECOND-ONE|THE_BEST_GLASS/)
  assert.deepEqual(shown!.model_materials[0].copied_from, { catalog_version: '2026-12-03.1' })
  assert.deepEqual(shown!.model_materials.map((material: Row) => material.material_id), design.model_materials.map((_: unknown, index: number) => `material-${index}`))
  assert.deepEqual(shown!.model_materials[0].dispersion, first.dispersion)
  const media: string[] = shown!.optical_models.flatMap((model: Row) => model.model.media ?? [])
  assert.ok(media.includes('material-0') && !media.includes(first.material_id), 'a renamed material is renamed wherever it is used')
  assert.ok(media.includes('material-1') && !media.includes(chosen), 'the name the team chose is renamed wherever it is used')
})

measured('the CPU limit is the first stop, and what still ran is cancelled and charged after it', { skip }, async (t) => {
  const { start } = await managed(t, { budget_us: 1_500_000, physical_cores: 2 })
  const run = await start({ lead: { steps: [[PREPARE], [job(60), job(60)]], final: 'Never said.' } })
  assert.equal(run.code, 1)
  assert.deepEqual([run.report?.first_stop, run.delivery?.stop, run.delivery?.state], ['hard_boundary', 'hard_boundary', 'settled'], run.why)
  assert.deepEqual(run.delivery?.membership.differences, [])
  const ends = run.ledger.filter(event => event.action === 'receipt' && event.args.status !== 'running')
  assert.deepEqual(ends.map(event => event.args.status), ['cancelled', 'cancelled'])
  assert.equal(run.report?.stop_spent_us, 1_500_000)
  assert.ok(run.report!.spent_us! >= 1_500_000 && run.report!.spent_us! < 6_000_000, String(run.report?.spent_us))
})

measured('a run that could not be measured or delivered is refused before the first model call', { skip }, async (t) => {
  await t.test('a boundary this machine lacks', async (part) => {
    const { start } = await managed(part, {}, { numerical: { boundary: 'cgroup', cgroup: '/nonexistent' } })
    const run = await start({ lead: { steps: [], final: 'Never said.' } })
    assert.notEqual(run.code, 0)
    assert.equal(run.requests.length, 0, run.why)
    assert.match(run.stderr, /cannot measure jobs in boundary cgroup/)
  })
  await t.test('the strict boundary around the sandbox of the agent\'s shell', async (part) => {
    const { start } = await managed(part, {}, { numerical: { boundary: 'strict' } })
    const run = await start({ lead: { steps: [], final: 'Never said.' } })
    assert.notEqual(run.code, 0)
    assert.equal(run.requests.length, 0, run.why)
    assert.match(run.stderr, /strict cannot hold a job that starts in the file sandbox/)
  })
  await t.test('a start that is no design', async (part) => {
    const { start } = await managed(part, {}, { delivery: { seed: join(PKG_DIR, 'package.json') } })
    const run = await start({ lead: { steps: [], final: 'Never said.' } })
    assert.notEqual(run.code, 0)
    assert.equal(run.requests.length, 0, run.why)
  })
})

if (WINDOWS) test('on Windows the Kit cannot measure jobs, so a managed run is refused before its first model call', { skip: kit }, async (t) => {
  const found = probe()
  assert.equal(found.exit, 0, found.output)
  assert.equal(found.local?.available, false, 'the Kit can measure jobs on Windows now: define the tests that measure jobs here too')
  const { start } = await managed(t)
  const run = await start({ lead: { steps: [], final: 'Never said.' } })
  assert.notEqual(run.code, 0)
  assert.equal(run.requests.length, 0, run.why)
  assert.match(run.stderr, /cannot measure jobs in boundary local/, run.why)
})
