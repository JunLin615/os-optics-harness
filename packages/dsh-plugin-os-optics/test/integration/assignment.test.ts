/**
 * Runs with an assignment through the actual one-shot driver: who may edit, compute, reorganize, review and keep records.
 * The model is a script and the numerical provider is synthetic.
 */
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { copyFileSync, existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { ROSTERS, type Assignment, type RunEvent, type RunReport } from '../../src/team-control/contract.ts'
import { either, sh, SHELL } from '../support/agent-shell.ts'
import { fixture, type Row } from '../support/headless-run.ts'
// @ts-expect-error -- plain ESM harness without declarations
import { PKG_DIR, readJsonl } from '../harness/runtime.mjs'
// @ts-expect-error -- plain ESM mock
import { scriptMarker } from '../fixtures/mock-model/server.mjs'

type Step = { tool: string; args?: unknown; delayMs?: number }[]
const marker = (steps: Step[], final: string, reviewer?: { steps: Step[]; final: string }): string => scriptMarker({ steps, final, ...(reviewer ? { reviewer } : {}) })
const write = (file_path: string, content = '{"components": []}') => ({ tool: 'write', args: { file_path, content } })
const job = (...command: string[]) => ({ tool: 'numerical_job', args: { kind: 'optics', command: ['synthetic', 'ok', '0', ...command] } })
const delegate = (post: string, task_id: string, brief: string) => ({ tool: 'team_delegate', args: { post, task_id, brief } })
const move = (post: string, task_id: string) => ({ tool: 'team_reorganize', args: { action: 'move-task', post, task_id } })
const wait = { tool: 'wait_agent', args: { timeout_ms: 30_000 } }
const submit = (stage: string) => ({ tool: 'review_submit', args: { stage, verdict: 'accept', finding: 'Fine.' } })

async function start(t: TestContext, choice: Partial<Assignment>, task: string) {
  const assignment: Assignment = { schema: 'os-optics.assignment.v1', roster: 'fixed', execution: 'posts', reviews: [], secretary: false, ...choice }
  const setup = await fixture(t, { rows: `- insert:
    - id: run-probe
      name: ./run-probe.mjs
      config:
        events: !!js process.env.HOME + "/events.ndjson"
        jobs: !!js process.env.HOME + "/jobs.ndjson"
        meter: synthetic
` })
  copyFileSync(join(PKG_DIR, 'test/fixtures/run-probe/index.mjs'), join(setup.profile, 'run-probe.mjs'))
  const manifest = join(setup.root, 'run.json')
  writeFileSync(manifest, JSON.stringify({ schema: 'os-optics.run.v1', run_id: 'demo-01', task: 'neutral', arm: ROSTERS[assignment.roster], capacity: 3, budget_us: 10_000_000,
    wall_limit_us: 100_000_000, physical_cores: 1, max_calls: 4, model_ref: 'local-fixture', meter: 'synthetic', assignment }))
  const run = await setup.run(task, { manifest })
  run.ok()
  const log: RunEvent[] = readJsonl(join(setup.root, 'events.ndjson'))
  const report = JSON.parse(/OS Optics managed run: (\{.*\})/.exec(run.stderr)![1]!) as RunReport
  // The synthetic provider shows a reviewer no design, and the run says so.
  assert.deepEqual(report.missing.filter(item => !item.startsWith('review evidence: ')), [])
  const roles = new Map(log.flatMap(event => event.action === 'assign' ? [[event.args.instance, event.args.post]] : []))
  return { ...run, log, workspace: setup.workspace, of: (action: string): any[] => log.filter(event => event.action === action),
    denied: (): string[] => log.flatMap(event => event.action === 'authorize' && !event.args.allowed ? [`${roles.get(event.actor)} ${event.args.operation} ${event.args.code}`] : []) }
}
const toolsOf = (run: { requests: Row[] }): string[] => run.requests[0]!.toolNames
/** Every project file below the workspace. */
const files = (folder: string): string[] => existsSync(folder) ? (readdirSync(folder, { recursive: true }) as string[]).filter(name => /(?:project\.json|\.py|notes\.md)$/.test(name)) : []

test('a single designer edits and computes, in parallel', async t => {
  const run = await start(t, { roster: 'single', execution: 'owner' }, marker([[write('project.json')], [job('project.json'), job('project.json')],
    [{ tool: 'subagent', args: { name: 'x', description: 'x', prompt: 'x' } }]], 'Done.'))
  assert.deepEqual([run.of('job').length, run.children.length, run.denied()], [2, 0, ['designer tool:subagent TOOL_DISABLED']])
  assert.equal(run.of('job-source')[0].args.designs.length, 1)
})

test('a lead without execution cannot do the executor\'s work by any path, and selects its result', async t => {
  const executor = marker([[write('project.json'), write('run.py', 'print(1)')], [job('project.json'), sh(`echo '{"components": [1]}' > project.json`)],
    [job('project.json')], [{ tool: 'team_finish_task', args: { task_id: 't1', result: 'Two results.' } }]], 'The work is done.')
  const run = await start(t, {}, marker([
    [write('project.json'), write('lead.py', 'x'), { tool: 'edit', args: { file_path: 'project.json', old_string: 'a', new_string: 'b' } },
      { tool: 'apply_patch', args: { input: '*** Begin Patch\n*** Add File: lead.py\n+x\n*** End Patch\n' } }, job(), sh('python3 -c "print(1)"'), sh('echo {} > project.json')],
    [sh('os-optics-kit dfx project.json'), sh('cp a.json project.json'), { tool: 'subagent', args: { name: 'x', description: 'x', prompt: 'x' } }, delegate('helper', 't0', 'x'),
      { tool: 'document_convert', args: { input: 'a' } }, write('notes.md', 'The plan.')],
    [delegate('executor', 't1', executor)], [wait],
    [sh(either('cat notes.md | head -3', '$n = Get-Content notes.md -Raw; $n.Trim()')), sh(either('os-optics-kit node log | head -5', '$o = os-optics-kit node log; $o | Select-Object -First 5')),
      sh(either('for f in *.md; do cp "$f" project.json; done', 'Get-ChildItem *.md | ForEach-Object { Copy-Item $_ project.json }'))],
    [sh('os-optics-kit node show HEAD'), sh('os-optics-kit node commit project.json --message pick'), sh('os-optics-kit node portfolio list')],
  ], 'Selected.'))
  const denied = run.denied()
  assert.deepEqual(denied.filter(line => line.startsWith('lead')), ['tool:write', 'tool:write', 'tool:edit', 'tool:apply_patch', 'tool:numerical_job', ...Array<string>(4).fill(`tool:${SHELL}`)]
    .map(name => `lead ${name} EXECUTION_RESERVED`).concat(['lead tool:subagent TOOL_DISABLED', 'lead delegate POST_UNKNOWN', 'lead tool:document_convert EXECUTION_RESERVED', `lead tool:${SHELL} EXECUTION_RESERVED`]))
  assert.equal(denied.length, 13, 'the executor was refused nothing')
  assert.ok(!toolsOf(run).includes('numerical_job') && !toolsOf(run).includes('team_review') && !toolsOf(run).includes('team_reorganize'))
  assert.equal(run.children.length, 1)
  assert.deepEqual(files(run.workspace).map(name => name.split(/[\\/]/).at(-1)).sort(), ['notes.md', 'project.json', 'run.py'])
  const executorId = run.of('assign').find(event => event.args.post === 'executor').args.instance
  assert.deepEqual(run.of('job').map(event => [event.actor, event.args.task_id]), [[executorId, 't1'], [executorId, 't1']])
  const [first, second] = run.of('job-source').map(event => event.args)
  assert.ok(first.designs.length === 1 && second.designs.length === 1 && first.designs[0] !== second.designs[0], 'the same file name, another design')
  assert.ok(first.call !== null && first.call !== second.call)
  assert.deepEqual(run.of('kit-command').map(event => event.args.launched.slice(1)), [['node', 'log'], ['node', 'show'], ['node', 'commit'], ['node', 'portfolio', 'list']])
})

test('reviews and secretary are there when they are assigned, and nobody has to use them', async t => {
  const choices: [Partial<Assignment>, string[]][] = [[{ reviews: ['optical', 'mission'] }, ['team_review']], [{ secretary: true }, []], [{ reviews: ['optical'], secretary: true }, ['team_review']]]
  const runs = await Promise.all(choices.map(([choice]) => start(t, choice, marker([[sh('ls'), delegate('executor', 't1', marker([[job()], [{ tool: 'team_finish_task', args: { task_id: 't1', result: 'r' } }]], 'Over.'))], [wait]], 'Done.'))))
  for (const [i, run] of runs.entries()) {
    assert.deepEqual(['team_review', 'team_reorganize', 'team_record'].filter(name => toolsOf(run).includes(name)), choices[i]![1])
    assert.deepEqual([run.of('invite').length, run.of('record').length, run.children.length, run.denied()], [0, 0, 1, []])
    assert.deepEqual(run.of('run-start')[0].args.posts, ['lead', 'executor', ...(choices[i]![0].secretary ? ['secretary'] : [])])
  }
})

test('with equal support a fixed team refuses the move that a flexible one makes', async t => {
  const secretary = marker([[{ tool: 'team_record', args: { brief: 'The goal.', decisions: 'None yet.' } }, write('project.json'), job(), sh('touch x')],
    [{ tool: 'team_finish_task', args: { task_id: 'notes', result: 'Kept.' } }]], 'Kept.')
  const executor = marker([[job()]], 'Measured.')
  const task = marker([[delegate('secretary', 'notes', secretary)], [wait], [delegate('executor', 't1', executor)], [wait], [move('secretary', 't1')],
    [{ tool: 'team_review', args: { kind: 'mission', rules: 'The larger value.', explanations: 'One result.', ranking: ['job-1'] } }]], 'Done.',
  { steps: [[submit('initial')], [submit('disclosure')]], final: 'Over.' })
  const support = { reviews: ['optical', 'mission'], secretary: true } as const
  const [fixed, flexible] = await Promise.all([start(t, support, task), start(t, { ...support, roster: 'flexible' }, task)])
  for (const run of [fixed, flexible]) {
    assert.deepEqual(run.of('record').map(event => event.args.kind), ['brief', 'decisions'])
    assert.deepEqual(run.of('judgment').map(event => event.args.stage), ['initial', 'disclosure'])
    // In the flexible team the secretary also gets the moved task, and may not compute for it either.
    assert.equal(run.denied().filter(line => line.startsWith('secretary') && line.endsWith('EXECUTION_RESERVED')).length, run === fixed ? 3 : 4)
  }
  assert.deepEqual(fixed.of('reassign'), [])
  assert.ok(fixed.denied().includes('lead tool:team_reorganize CAPABILITY_ABSENT'))
  assert.deepEqual(flexible.of('reassign').map(event => event.args), [{ task_id: 't1', post: 'secretary' }])
  // The tool that reorganizes and its text are the only difference in what the lead gets.
  assert.deepEqual(toolsOf(flexible).filter(name => name !== 'team_reorganize').sort(), [...toolsOf(fixed)].sort())
})

test('nothing is added to a conversation after a tolerance or manufacturing command', async t => {
  const prompts = (run: { trace: Row[] }): string[] => run.trace.map(row => String(row.type)).filter(type => !type.startsWith('tool/'))
  const task = (command: string[]) => marker([[{ tool: 'numerical_job', args: { kind: 'tolerance', command: ['synthetic', 'ok', '0', ...command] } }], [sh('os-optics-kit node log')]], 'Done.')
  const single = { roster: 'single', execution: 'owner' } as const
  const [checked, plain] = await Promise.all([start(t, single, task(['os-optics-kit', 'tolerance', 'x'])), start(t, single, task([]))])
  assert.deepEqual([checked.requests.length, prompts(checked)], [plain.requests.length, prompts(plain)])
  assert.equal(checked.requests.length, 3)
  assert.equal(prompts(checked).filter(type => type === 'turn/start').length, 1, prompts(checked).join(' '))
})
