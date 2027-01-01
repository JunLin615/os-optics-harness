/**
 * Managed runs through the actual one-shot driver: real sessions, model calls, tool dispatch and helper starts, with a
 * scripted loopback model. The numerical provider is synthetic (test/fixtures/run-probe): its counters are fixed numbers.
 */
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { copyFileSync, existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { canonicalDigest } from '../../src/team-control/canonical.ts'
import type { RunEvent, RunManifest, RunReport } from '../../src/team-control/contract.ts'
import { either, PYTHON, sh, SHELL } from '../support/agent-shell.ts'
import { fixture, type Row } from '../support/headless-run.ts'
// @ts-expect-error -- plain ESM harness without declarations
import { PKG_DIR, readJsonl } from '../harness/runtime.mjs'
// @ts-expect-error -- plain ESM mock
import { scriptMarker } from '../fixtures/mock-model/server.mjs'

const MANIFEST: RunManifest = {
  schema: 'os-optics.run.v1', run_id: 'demo-01', task: 'neutral', arm: 'B1', capacity: 10, budget_us: 10_000_000, wall_limit_us: 100_000_000,
  physical_cores: 1, max_calls: 4, model_ref: 'local-fixture', meter: 'synthetic',
}
type Step = { tool: string; args?: unknown; delayMs?: number }[]
const script = (steps: Step[], final: string, reviewer?: { steps: Step[]; final: string }): string => scriptMarker({ steps, final, ...(reviewer ? { reviewer } : {}) })
const job = (mode: string, ms = 0) => ({ tool: 'numerical_job', args: { kind: 'optics', command: ['synthetic', mode, String(ms)] } })
const delegate = (post: string, task_id: string, brief: string) => ({ tool: 'team_delegate', args: { post, task_id, brief } })
const question = { tool: 'ask_user_question', args: { questions: [{ id: 'q', header: 'Choice', question: 'Which form do you want?',
  options: [{ label: 'Short', description: 'a' }, { label: 'Long', description: 'b' }], multi_select: false }] } }
const wait = { tool: 'wait_agent', args: { timeout_ms: 30_000 } }

const WEB_ROWS = `- id: web
  config:
    searchProvider: probe
    fetchProvider: http
- insert:
    - id: web-probe
      name: ./web-probe.mjs
      config:
        uses: !!js process.env.HOME + "/web.txt"
        serverAfterMs: 1500
`
const packetIn = (text: string): any => JSON.parse(text.slice(text.lastIndexOf('\n') + 1))

async function managed(t: TestContext, change: Partial<RunManifest> = {},
                       { probe = true, observe = true, rejects = 'null', delivery = false, refuses = 'null', web = false, patch = (text: string) => text } = {}) {
  const manifest = { ...MANIFEST, ...change }
  let events = ''
  const setup = await fixture(t, { patch, rows: (web ? WEB_ROWS : '') + (probe ? `- insert:
    - id: run-probe
      name: ./run-probe.mjs
      config:
        events: ${observe ? '!!js process.env.HOME + "/events.ndjson"' : 'null'}
        jobs: !!js process.env.HOME + "/jobs.ndjson"
        rejects: ${rejects}
        delivery: ${delivery ? '!!js process.env.HOME + "/delivery.ndjson"' : 'null'}
        refuses: ${refuses}
        meter: ${manifest.meter === 'manual' ? 'null' : manifest.meter}
` : '') })
  if (web) copyFileSync(join(PKG_DIR, 'test/fixtures/run-probe/web.mjs'), join(setup.profile, 'web-probe.mjs'))
  events = join(setup.root, 'events.ndjson')
  if (probe) copyFileSync(join(PKG_DIR, 'test/fixtures/run-probe/index.mjs'), join(setup.profile, 'run-probe.mjs'))
  const file = join(setup.root, 'run.json')
  writeFileSync(file, JSON.stringify(manifest))
  return {
    ...setup, file,
    async start(task: string, options: { trial?: string; resume?: string; history?: string } = {}) {
      const result = await setup.run(task, { ...options, manifest: file })
      const log: RunEvent[] = existsSync(events) ? readJsonl(events) : []
      const line = /OS Optics managed run: (\{.*\})/.exec(result.stderr)?.[1]
      const save = process.env.OS_OPTICS_SAVE_RUN_EVENTS
      if (save && log.length > 0) copyFileSync(events, join(save, `real-${manifest.arm}-${t.name.replace(/[^a-z0-9]+/gi, '-').slice(0, 40)}.ndjson`))
      return { ...result, log, report: line === undefined ? undefined : JSON.parse(line) as RunReport,
               of: (action: string): any[] => log.filter(event => event.action === action),
               denied: (): string[] => log.flatMap(event => event.action === 'authorize' && !event.args.allowed ? [`${event.args.operation} ${event.args.code}`] : []) }
    },
  }
}

// Since DSH 0.4.0 pressure compaction no longer prunes tool results (the runtime prunes only to recover from an
// overflow), so a long tool result enters the first request unchanged too.
for (const long of [false, true]) test('a settled history enters the first native request unchanged' + (long ? ', a long tool result too' : ''), async t => {
  const { root, start, mock } = await managed(t, { arm: 'B0' })
  mock.limitContext(128_000, 'context')
  mock.script({ lead: { steps: [], final: 'The next decision.' } })
  const history = join(root, 'history.json')
  const task = 'Inspect the evidence.'
  const messages = [
    { role: 'user', text: task },
    { role: 'assistant', text: 'Inspect the evidence.', calls: [{ id: 'prior-1', name: 'read', arguments: { file_path: 'prior.json' } }] },
    { role: 'tool', id: 'prior-1', name: 'read', text: 'prior result ' + (long ? 'x'.repeat(300000) : 'ready') },
    { role: 'assistant', calls: [{ id: 'prior-2', name: 'read', arguments: { file_path: 'next.json' } }] },
    { role: 'tool', id: 'prior-2', name: 'read', text: 'last result ' + (long ? 'x'.repeat(100) : 'ready') },
  ]
  writeFileSync(history, JSON.stringify({ schema: 'os-optics.run-history.v1', messages }))
  const run = await start(task, { history })
  run.ok()
  assert.equal(run.requests.length, 1)
  assert.equal(run.events.at(-1)?.text, 'The next decision.')
  assert.equal(run.trace.filter(row => row.type === 'user/message' && row.data.source.kind === 'user').length, 1)
  assert.equal(run.trace.filter(row => row.type === 'tool/call').length, 0)
  assert.equal(run.trace.filter(row => row.type === 'compaction/prune').length, 0, run.diagnostic)
  assert.deepEqual(run.of('job'), [])
  const initial = run.of('history-loaded')[0].args
  const first = run.of('call-input')[0].args
  assert.equal(first.purpose, 'conversation')
  assert.equal(initial.messages, 5)
  assert.ok(initial.estimated_tokens > 0)
  for (const [index, id] of initial.ids.entries()) {
    const at = first.ids.indexOf(id)
    assert.ok(at >= 0)
    assert.equal(initial.digests[index], first.digests[at])
  }
  assert.ok(!JSON.stringify(run.log).includes('prior.json'))
  consistent(run.log)
})

test('a settled history can trigger a native summary before the first live decision', async t => {
  const { root, start, mock } = await managed(t, { arm: 'B0' })
  mock.limitContext(128_000, 'context')
  mock.script({ lead: { steps: [], final: 'The next decision.' } })
  const history = join(root, 'history.json')
  const task = 'Inspect the evidence.'
  // Past the runtime's compaction line (90 % of the 128,000-token context, or 32,768 tokens before its end: 95,232
  // since DSH 0.4.0), inside the server's context.
  const messages = [{ role: 'user', text: task }, ...Array.from({ length: 50 }, (_, index) => {
    const id = 'prior-' + index
    return [
      { role: 'assistant', calls: [{ id, name: 'read', arguments: { file_path: 'prior.json' } }] },
      { role: 'tool', id, name: 'read', text: 'x'.repeat(8000) },
    ]
  }).flat()]
  writeFileSync(history, JSON.stringify({ schema: 'os-optics.run-history.v1', messages }))
  const run = await start(task, { history })
  run.ok()
  assert.deepEqual(run.of('call-input').map(row => row.args.purpose), ['compaction', 'conversation'], run.diagnostic)
  assert.equal(run.trace.filter(row => row.type === 'compaction/summary').length, 1)
  assert.equal(run.trace.filter(row => row.type === 'compaction/prune').length, 0)
  const loaded = run.of('history-loaded')[0].args
  const next = run.of('call-input')[1].args
  assert.equal(next.ids.includes(loaded.ids[0]), false)
  assert.equal(next.ids.includes(loaded.ids.at(-1)), true)
  const checkpoint = run.trace.find(row => row.type === 'user/message' && row.surfaceOp?.op === 'replace')
  assert.ok(next.ids.includes(checkpoint?.data.id))
  assert.equal(run.report?.calls, 2)
  assert.equal(run.report?.spent_us, 0)
  consistent(run.log)
})

/** Every ledger-relevant rule that must hold for any managed run. */
function consistent(log: readonly RunEvent[]): void {
  const seen = new Set<string>()
  let at = 0
  for (const event of log) {
    assert.ok(!seen.has(event.source_id), 'unique source_id')
    for (const cause of event.causes) assert.ok(seen.has(cause), `${event.source_id} names an earlier cause`)
    assert.ok(event.at_us >= at, 'time does not go back')
    seen.add(event.source_id)
    at = event.at_us
  }
}

/** The largest number of model calls in flight, for all and for one role. */
function overlap(log: readonly RunEvent[]): { total: number; role: number } {
  const open = new Map<string, string>()
  let [total, role] = [0, 0]
  for (const event of log) {
    if (event.action === 'call-start') {
      open.set(event.args.call, event.role)
      total = Math.max(total, open.size)
      role = Math.max(role, [...open.values()].filter(name => name === event.role).length)
    }
    if (event.action === 'call-end') open.delete(event.args.call)
  }
  assert.equal(open.size, 0, 'every call ended')
  return { total, role }
}

const toolResults = (trace: readonly Row[]): string[] => trace.filter(row => row.type === 'tool/result')
  .map(row => row.data.message.content.map((block: { text?: string }) => block.text ?? '').join(''))

test('ordinary file work in the shell runs in a metered run, and a program inside it is refused', async t => {
  const { start } = await managed(t, { arm: 'B0' })
  const run = await start(script([
    [sh(either("cat > notes.md <<'EOF'\nWe ran python here.\nEOF", "@'\nWe ran python here.\n'@ | Set-Content -Encoding utf8 notes.md")),
      sh(either(`echo '{"components": [1, 2]}' > lens.json && cp lens.json copy.json`, `Set-Content lens.json '{"components": [1, 2]}'\nCopy-Item lens.json \`\n  -Destination copy.json`))],
    [sh(either('for f in *.json; do echo "file $f"; done | sort', 'Get-ChildItem *.json | Where-Object { $_.Length -gt 5 } | Sort-Object Name | ForEach-Object { "file $($_.Name)" }')),
      sh(either('grep -c components copy.json', '"$((Get-Content copy.json -Raw | ConvertFrom-Json).components.Count)"')), sh(either('grep python notes.md', "Select-String -Path *.md -Pattern 'python' | % { $_.Line }"))],
    [sh(either('for f in *.json; do python3 solve.py "$f"; done', 'Get-ChildItem *.json | ForEach-Object { python solve.py $_.Name }')), sh(either(`bash -c "${PYTHON} solve.py"`, `cmd /c "${PYTHON} solve.py"`)),
      sh(either('rm copy.json && ls', 'if (Test-Path copy.json) { Remove-Item copy.json }; (Get-ChildItem).Name'))],
  ], 'Done.'))
  run.ok()
  assert.deepEqual(run.denied(), Array(2).fill(`tool:${SHELL} NUMERICAL_ROUTE_REQUIRED`), toolResults(run.trace).join('\n---\n'))
  const results = toolResults(run.trace)
  assert.match(results[2]!, /file copy\.json\r?\nfile lens\.json/)
  assert.equal(results[3]!.trim()[0], either('1', '2'))
  assert.match(results[4]!, /We ran python here\./)
  assert.ok(results[7]!.includes('lens.json') && results[7]!.includes('notes.md') && !results[7]!.includes('copy.json'), results[7])
})

test('B0 works alone: denied delegation, parallel jobs under serial calls, a neutral answer to a question', async t => {
  const { start } = await managed(t, { arm: 'B0' })
  const run = await start(script([
    [{ tool: 'subagent', args: { name: 'x', description: 'x', prompt: 'x' } }, { tool: 'team_delegate', args: { post: 'lens-designer', task_id: 't', brief: 'x' } },
      { tool: 'send_message', args: { agent: 'x', message: 'x' } }],
    [job('ok', 700), job('ok', 700)],
    [question, sh('python3 -c "print(1)"'),
      { tool: 'numerical_job', args: { kind: 'optics', command: ['synthetic'], inputs: ['../run.json'] } }],
  ], 'The design is delivered.'))
  run.ok()
  consistent(run.log)
  assert.equal(run.children.length, 0)
  assert.equal(run.events.at(-1)?.text, 'The design is delivered.')
  assert.deepEqual(run.denied(), ['tool:subagent TOOL_DISABLED', 'tool:team_delegate CAPABILITY_ABSENT', 'tool:send_message CAPABILITY_ABSENT',
    'question USER_UNAVAILABLE', `tool:${SHELL} NUMERICAL_ROUTE_REQUIRED`, 'numerical-job JOB_INVALID'])
  for (const name of ['subagent', 'subagent_fork', 'workflow', 'create_goal', 'send_message', 'wait_agent', 'team_delegate', 'team_review', 'review_submit']) {
    assert.ok(!run.requests[0]?.toolNames.includes(name), name)
  }
  assert.ok(['numerical_job', 'team_status', SHELL, 'write', 'read'].every(name => run.requests[0]?.toolNames.includes(name)))
  assert.deepEqual(run.of('run-start')[0].args.max_calls, { requested: 4, effective: 1 })
  assert.deepEqual(overlap(run.log), { total: 1, role: 1 })
  const costs = toolResults(run.trace).filter(text => text.startsWith('{"job"')).map(text => JSON.parse(text).charged_us)
  assert.deepEqual(costs, [35_000, 35_000], 'each job reports its own cost')
  const receipts = run.of('receipt').map(event => [event.args.job, event.args.status])
  assert.deepEqual(receipts.slice(0, 2), [['job-1', 'running'], ['job-2', 'running']], 'both jobs run at once')
  assert.equal(run.report?.spent_us, 70_000)
  assert.ok(toolResults(run.trace).includes('User unavailable.'))
  assert.equal(run.requests.length, 4, 'nothing continues the run after its answer')
  assert.deepEqual([run.report?.qualified, run.report?.missing, run.report?.calls], [true, [], 4])
  assert.deepEqual(run.log.at(-1)?.args, { fatal: false, hard: false, pending: false, authority_ended: false, waiting: false, returned: true, reason: 'returned' })
  // Jobs of one step are two decisions on the same grounds, and the next call names the results it could see.
  const decisions = run.of('decision')
  assert.deepEqual(decisions.map(event => event.causes.slice(1)), Array(2).fill([run.of('assign')[0].source_id]))
  assert.deepEqual(run.of('job').map(event => event.causes), decisions.map(event => [event.source_id]))
  const [observe] = run.of('observe')
  assert.deepEqual([observe.args.call, run.of('observe').length], [run.of('call-start')[2].args.call, 1])
  assert.deepEqual([...observe.causes].sort(), run.of('receipt').filter(event => event.args.status === 'succeeded').map(event => event.source_id).sort())
  assert.deepEqual(run.of('signal').at(-1).args, { kind: 'final', logical_id: 'answer1', transmission: run.of('signal').at(-1).args.transmission, recipient: 'user', text: 'The design is delivered.' })
})

const B1 = script([
  [delegate('lens-designer', 'form', script([
    [job('ok', 3000)],
    [{ tool: 'team_delegate', args: { post: 'imaging-optimizer', task_id: 'mine', brief: 'x' } },
      sh('os-optics-kit node portfolio replace a b'),
      { tool: 'team_history', args: {} }],
    [{ tool: 'team_finish_task', args: { task_id: 'form', result: 'Form found.' } }],
  ], 'Form report.')),
  delegate('imaging-optimizer', 'focus', script([[{ tool: 'todo_write', args: { todos: [] }, delayMs: 1500 }]], 'Focus report.'))],
  [{ ...question, delayMs: 1500 }],
  [wait], [wait],
  [delegate('imaging-optimizer', 'focus', script([[{ tool: 'team_finish_task', args: { task_id: 'focus', result: 'Better focus.' } }]], 'Focus done.')),
    { tool: 'team_review', args: { kind: 'optical' } }, { tool: 'team_reorganize', args: { action: 'add-post', post: 'thermal' } }],
  [wait],
], 'The team delivered.')

test('B1 delegates repeatedly to fixed posts, calls overlap, and a question leaves a pending job alone', async t => {
  const { start } = await managed(t)
  const run = await start(B1)
  run.ok()
  consistent(run.log)
  assert.equal(run.children.length, 2, 'a follow-up reaches the same instance')
  assert.ok(run.children.every(child => child.header.agentPreset === 'standard'))
  assert.deepEqual(run.of('assign').map(event => [event.args.post, event.args.previous]), [['lead', null], ['lens-designer', null], ['imaging-optimizer', null]])
  assert.deepEqual(run.of('delegate').map(event => event.args), [{ task_id: 'form', post: 'lens-designer' }, { task_id: 'focus', post: 'imaging-optimizer' }])
  assert.deepEqual(run.of('finish-task').map(event => [event.role, event.args.task_id]), [['lens-designer', 'form'], ['imaging-optimizer', 'focus']])
  assert.deepEqual(run.denied().sort(), ['question USER_UNAVAILABLE', `tool:${SHELL} OWNER_ONLY`,
    'tool:team_delegate OWNER_ONLY', 'tool:team_reorganize CAPABILITY_ABSENT', 'tool:team_review CAPABILITY_ABSENT'])
  const calls = overlap(run.log)
  assert.ok(calls.total >= 2 && calls.total <= 4, `calls overlap: ${calls.total}`)
  assert.equal(calls.role, 1)
  const at = (test: (event: RunEvent) => boolean): number => run.log.findIndex(test)
  const asked = at(event => event.action === 'signal')
  assert.ok(at(event => event.action === 'receipt' && event.args.status === 'running') < asked)
  assert.ok(asked < at(event => event.action === 'receipt' && event.args.status === 'succeeded'), 'the job was pending')
  assert.equal(run.of('cancel').length, 0)
  const designer = run.children.find(child => run.log.some(event => event.actor === child.header.id && event.role === 'lens-designer'))!
  assert.ok(toolResults(readJsonl(designer.file)).some(text => text.includes('task focus for imaging-optimizer')), 'the history is shared')
  assert.ok(run.report?.qualified, JSON.stringify(run.report))
})

test('the same team with one call at a time never overlaps', async t => {
  const { start } = await managed(t, { max_calls: 1 })
  const run = await start(B1)
  run.ok()
  assert.deepEqual(overlap(run.log), { total: 1, role: 1 })
  assert.ok(run.of('call-wait').some(event => event.args.reason === 'shared-limit' && event.args.waited_us > 0))
  assert.equal(run.of('finish-task').length, 2)
})

test('a successor takes over the post and its task, and the replaced instance is out', async t => {
  const { start } = await managed(t)
  const run = await start(script([
    // Both instances get this task. Its answer takes long enough for the lead to replace the first one meanwhile.
    [delegate('lens-designer', 'form', script([[{ tool: 'team_finish_task', args: { task_id: 'form', result: 'Form found.' }, delayMs: 8000 }]], 'Form report.'))],
    [{ tool: 'team_replace', args: { post: 'lens-designer', handoff: 'Mind the edge field.' }, delayMs: 1000 }],
    [wait],
  ], 'Handed over.'))
  run.ok()
  consistent(run.log)
  const assigns = run.of('assign').filter(event => event.args.post === 'lens-designer')
  assert.equal(assigns.length, 2)
  assert.equal(assigns[1].args.previous, assigns[0].args.instance)
  assert.notEqual(assigns[1].args.instance, assigns[0].args.instance)
  const after = run.log.slice(run.log.indexOf(assigns[1]))
  assert.ok(!after.some(event => event.actor === assigns[0].args.instance), 'the old instance does nothing more')
  assert.equal(run.of('delegate').length, 1, 'the task is not issued again')
  const [finish] = run.of('finish-task')
  assert.deepEqual([finish.actor, finish.args.task_id], [assigns[1].args.instance, 'form'])
})

test('Full: a mission reviewer judges raw evidence first, in a session that can do nothing else', async t => {
  const { start, workspace } = await managed(t, { arm: 'Full' })
  writeFileSync(join(workspace, 'AGENTS.md'), 'WORKSPACE-NOTE: we already prefer form two.\n')
  const submit = (stage: string, verdict: string, finding: string) => ({ tool: 'review_submit', args: { stage, verdict, finding } })
  const run = await start('Improve the lens. ' + script([
    [{ tool: 'team_reorganize', args: { action: 'add-post', post: 'thermal' } }, job('ok')],
    [job('ok', 100), job('ok', 100)],
    [{ tool: 'team_review', args: { kind: 'mission', rules: 'RULE-TEXT', explanations: 'WHY-TEXT', ranking: ['job-3', 'job-1', 'job-2'] } }, job('ok')],
    [{ tool: 'team_review', args: { kind: 'optical' } }],
  ], 'Reviewed and delivered.', { steps: [
    [submit('disclosure', 'accept', 'too early'), { tool: 'write', args: { file_path: 'x.txt', content: 'x' } }, sh('ls'), job('ok'),
      { tool: 'team_history', args: {} }],
    [submit('initial', 'unknown', 'Evidence is thin.')],
    [submit('disclosure', 'reject', 'The ranking rests on one field.')],
  ], final: 'Review over.' }))
  run.ok()
  consistent(run.log)
  assert.equal(run.children.length, 2)
  assert.ok(!existsSync(join(workspace, 'x.txt')))
  const mission = run.of('invite').find(event => event.args.kind === 'mission')
  const child = run.children.find(item => item.header.id === mission.args.instance)!
  assert.equal(child.header.isSeeded, false)
  const trace: Row[] = readJsonl(child.file)
  const sealed = trace.findIndex(row => row.type === 'tool/result' && JSON.stringify(row).includes('first judgment is sealed'))
  assert.ok(sealed > 0)
  const seen = JSON.stringify(trace.slice(0, sealed).filter(row => ['system/message', 'user/message', 'tool/result', 'request/context'].includes(row.type)))
  assert.ok(seen.includes('Improve the lens.') && seen.includes('case-2'))
  for (const hidden of ['RULE-TEXT', 'WHY-TEXT', 'WORKSPACE-NOTE', 'job-1', 'spent_us', 'lens-designer', 'working directory', workspace]) {
    assert.ok(!seen.includes(hidden), `the first view has no ${hidden}`)
  }
  assert.ok(JSON.stringify(trace[sealed]).includes('RULE-TEXT'))
  const reviewer = run.requests.filter(row => row.toolNames.includes('review_submit'))
  assert.ok(!JSON.stringify(trace.filter(row => row.type === 'user/message')).includes('working directory'), 'the runtime\'s own notices stay out')
  assert.ok(reviewer.length > 0 && reviewer.every(row => row.toolNames.length === 1))
  const own = run.log.filter(event => event.actor === child.header.id)
  assert.deepEqual(own.flatMap(event => event.action === 'authorize' ? [event.args.operation + ' ' + event.args.code] : []),
    ['judgment DISCLOSURE_DENIED', 'tool:write REVIEWER_READ_ONLY', `tool:${SHELL} REVIEWER_READ_ONLY`, 'tool:numerical_job REVIEWER_READ_ONLY', 'tool:team_history REVIEWER_READ_ONLY'])
  assert.deepEqual(own.flatMap(event => event.action === 'packet' || event.action === 'judgment' ? [`${event.action} ${event.args.stage}`] : []),
    ['packet initial', 'judgment initial', 'packet disclosure', 'judgment disclosure'])
  const answers = toolResults(run.trace).filter(text => text.includes('"complete"')).map(text => JSON.parse(text))
  assert.deepEqual(answers.map(answer => [answer.kind, answer.complete]), [['mission', true], ['optical', true]])
  assert.deepEqual(answers[0].results_after_the_cut, ['job-4'])
  assert.ok(overlap(run.log).total <= 4)
  // The reviewers judged receipts alone. Nothing in this run could show them the designs, so it is not a qualified one.
  assert.deepEqual([run.report?.qualified, run.report?.missing], [false, OMITTED.map(item => `review evidence: ${item}`)])
})
const OMITTED = ['prescriptions', 'measurement conditions beyond field, axis and wavelength']

test('a reviewer\'s real request holds the frozen material and nothing else, and only an answered one is a delivery', async t => {
  const { start, mock, workspace } = await managed(t, { arm: 'Full' }, { patch: text => text.replace('maxRetries: 0', 'maxRetries: 3') })
  writeFileSync(join(workspace, 'AGENTS.md'), 'WORKSPACE-NOTE: we already prefer form two.\n')
  // The scripts stay with the mock server, so the requests are the ones a real model would get.
  const [rules, explanations] = ['RULE-TEXT 规则 '.repeat(1200), 'WHY-TEXT 解释 '.repeat(1300)]
  mock.script({ reviewerFailures: 1, lead: { steps: [
    [job('ok'), job('fail'), job('loose')],
    [{ tool: 'team_review', args: { kind: 'mission', rules, explanations, ranking: ['job-1'] } }, { ...job('fail', 300) }],
  ], final: 'Delivered.' }, reviewer: { steps: [
    [{ tool: 'review_submit', args: { stage: 'initial', verdict: 'unknown', finding: 'One result, one failure.' } }],
    [{ tool: 'review_submit', args: { stage: 'disclosure', verdict: 'reject', finding: 'The explanation skips the failure.' } }],
  ], final: 'Over.' } })
  const run = await start('Improve the lens for the edge of the field.')
  run.ok()
  consistent(run.log)
  const requests: any[] = mock.bodies().filter((body: any) => JSON.stringify(body.tools ?? []).includes('review_submit'))
  assert.equal(requests.length, 4, 'one failed attempt, its repeat, the second stage and the end')
  const text = (message: any): string => typeof message.content === 'string' ? message.content : message.content.map((part: any) => part.text ?? '').join('')
  for (const body of requests.slice(0, 2)) {
    assert.deepEqual(body.tools.map((tool: any) => tool.function.name), ['review_submit'])
    assert.deepEqual(body.messages.map((message: any) => message.role), ['system', 'user'])
    assert.equal(text(body.messages[0]), 'You are an independent reviewer. You judge the material you are given and you change nothing.')
    const packet = packetIn(text(body.messages[1]))
    assert.deepEqual(Object.keys(packet), ['brief', 'constraints', 'not_included', 'raw'])
    assert.equal(packet.brief, 'Improve the lens for the edge of the field.')
    assert.deepEqual(packet.raw.map((row: any) => [row.status, row.readings.length]).sort(), [['failed', 0], ['succeeded', 1], ['unknown', 0]])
    assert.deepEqual(packet.not_included, OMITTED)
    for (const hidden of ['RULE-TEXT', 'WHY-TEXT', 'WORKSPACE-NOTE', 'job-', 'spent', 'designer', 'demo-01', 'Full', workspace]) assert.ok(!JSON.stringify(body).includes(hidden), hidden)
  }
  const first = packetIn(text(requests[1].messages[1]))
  const second = packetIn(text(requests[2].messages.at(-1)))
  assert.deepEqual([second.rules, second.explanations, second.initial_sha256], [rules, explanations, canonicalDigest(first)])
  const material = run.of('review-material').map(event => [event.args.stage, event.args.delivered, event.args.sha256])
  assert.deepEqual(material, [['initial', false, canonicalDigest(first)], ['initial', true, canonicalDigest(first)], ['disclosure', true, canonicalDigest(second)]])
  assert.deepEqual(run.of('packet').map(event => event.args.stage), ['initial', 'disclosure'])
  assert.deepEqual(run.of('judgment').map(event => event.args.delivery_sha256), [canonicalDigest(first), canonicalDigest(second)])
  const failed = run.of('call-outcome').find(event => event.args.outcome === 'SERVER')
  assert.equal(run.of('review-material')[0].args.call, failed.args.call)
  assert.ok(run.report?.missing.includes('numerical receipt of job-3'), 'the refused receipt keeps the run unqualified')
})

test('a reviewer whose model keeps failing leaves an incomplete review, and the lead goes on', async t => {
  const { start, mock } = await managed(t, { arm: 'Full' })
  mock.script({ reviewerFailures: 9, lead: { steps: [[job('ok')], [{ tool: 'team_review', args: { kind: 'optical' } }]], final: 'Delivered.' } })
  const run = await start('Improve the lens.')
  run.ok()
  consistent(run.log)
  const [review] = toolResults(run.trace).filter(text => text.includes('"review-1"')).map(text => JSON.parse(text))
  assert.deepEqual([review.complete, review.judgments], [false, []])
  assert.match(review.note, /model request failed \(\w+\).*Do not report this review as done/)
  assert.deepEqual(run.of('review-material').map(event => event.args.delivered), [false])
  assert.deepEqual([run.of('packet').length, run.report?.stop], [0, null])
  assert.ok(run.report?.missing.includes('initial view of review-1'))
})

test('a review of unmetered work says that the reviewer had no results, and the run is not qualified', async t => {
  const { start, mock } = await managed(t, { arm: 'Full', meter: 'manual' })
  const submit = (stage: string) => ({ tool: 'review_submit', args: { stage, verdict: 'unknown', finding: 'Nothing to judge.' } })
  mock.script({ lead: { steps: [[{ tool: 'team_review', args: { kind: 'mission', rules: 'r', explanations: 'e', ranking: [] } }]], final: 'Delivered.' },
    reviewer: { steps: [[submit('initial')], [submit('disclosure')]], final: 'Over.' } })
  const run = await start('Improve the lens.')
  run.ok()
  const [review] = toolResults(run.trace).filter(text => text.includes('"review-1"')).map(text => JSON.parse(text))
  assert.deepEqual([review.complete, review.evidence_the_reviewer_did_not_have], [true, ['numerical results', ...OMITTED]])
  assert.deepEqual([run.report?.qualified, run.report?.missing.length], [false, 3])
})

test('a post whose task moved away stays, is told at its next step and can start no job', async t => {
  const { start } = await managed(t, { arm: 'Full' })
  const run = await start(script([
    // Both posts get this brief. The first one is still thinking when the lead moves the task.
    [delegate('lens-designer', 'form', script([[{ tool: 'todo_write', args: { todos: [] }, delayMs: 3000 }], [job('ok')]], 'Report.'))],
    [{ tool: 'team_reorganize', args: { action: 'move-task', post: 'imaging-optimizer', task_id: 'form' }, delayMs: 500 }],
    [wait], [wait],
  ], 'Delivered.'))
  run.ok()
  consistent(run.log)
  const [former, holder] = ['lens-designer', 'imaging-optimizer'].map(post => run.of('assign').find(event => event.args.post === post).args.instance)
  assert.deepEqual(run.of('job').map(event => [event.actor, event.args.task_id]), [[holder, 'form']])
  assert.deepEqual(run.log.flatMap(event => event.action === 'authorize' && !event.args.allowed ? [[event.actor, event.args.code]] : []), [[former, 'TASK_REQUIRED']])
  const child = run.children.find(item => item.header.id === former)!
  assert.match(JSON.stringify(readJsonl(child.file).filter((row: Row) => row.type === 'user/message')), /Task form has moved from your post to imaging-optimizer/)
  assert.equal(run.of('assign').length, 3, 'nobody was replaced')
})

test('two questions of one call are two requests, and a running job goes on', async t => {
  const { start } = await managed(t)
  const questions = [{ id: 'a', header: 'Form', question: 'Which form?', options: [{ label: 'Short', description: 'fits the housing' }, { label: 'Long', description: 'sharper' }], multi_select: true },
    { id: 'b', header: 'Glass', question: 'Which glass?', options: [{ label: 'N-BK7', description: 'cheap' }, { label: 'N-SF6', description: 'dense' }], multi_select: false }]
  const run = await start(script([[delegate('lens-designer', 'form', script([[job('ok', 3000)]], 'Report.'))],
    [{ tool: 'ask_user_question', args: { questions }, delayMs: 1500 }], [wait]], 'Done.'))
  run.ok()
  const signals = run.of('signal').map(event => event.args)
  assert.deepEqual(signals.map(args => args.kind), ['request', 'reply', 'request', 'reply', 'final'])
  assert.equal(signals[0].text, '[Form]\nWhich form?\n- Short: fits the housing\n- Long: sharper\n(more than one may be chosen)')
  assert.equal(signals[2].text, '[Glass]\nWhich glass?\n- N-BK7: cheap\n- N-SF6: dense')
  assert.equal(new Set([signals[0].logical_id, signals[2].logical_id]).size, 2)
  assert.equal(toolResults(run.trace).filter(result => result === 'User unavailable.').length, 1, 'one neutral answer')
  const at = (test: (event: RunEvent) => boolean): number => run.log.findIndex(test)
  assert.ok(at(event => event.action === 'receipt' && event.args.status === 'running') < at(event => event.action === 'signal'))
  assert.ok(run.log.findLastIndex(event => event.action === 'signal' && event.args.kind !== 'final') < at(event => event.action === 'receipt' && event.args.status === 'succeeded'))
  assert.equal(run.of('cancel').length, 0)
})

test('a managed run takes no answers from the web, though the profile has it ready', async t => {
  const web = [{ tool: 'web_search', args: { queries: ['50 mm lens patent'] } }, { tool: 'web_fetch', args: { url: 'http://127.0.0.1:9/' } }, { tool: 'mcp__catalog__find', args: {} }]
  const { start, root } = await managed(t, {}, { web: true })
  const run = await start(script([[{ tool: 'todo_write', args: { todos: [] }, delayMs: 3000 }], web, [delegate('lens-designer', 'form', script([web], 'Report.'))], [wait]], 'Done.'))
  run.ok()
  assert.ok(run.requests.length > 3 && run.requests.every(row => !row.toolNames.some((name: string) => /^(?:web_|mcp__)/.test(name))))
  assert.deepEqual(run.denied(), [...web, ...web].map(({ tool }) => `tool:${tool} EXTERNAL_INFORMATION`))
  assert.ok(!existsSync(join(root, 'web.txt')))
  // The same profile without a manifest keeps its tools.
  const { run: ordinary, profile } = await fixture(t, { rows: WEB_ROWS })
  copyFileSync(join(PKG_DIR, 'test/fixtures/run-probe/web.mjs'), join(profile, 'web-probe.mjs'))
  const plain = await ordinary(script([[{ tool: 'todo_write', args: { todos: [] }, delayMs: 3000 }]], 'Done.'))
  plain.ok()
  assert.ok(['web_search', 'web_fetch', 'mcp__catalog__find'].every(name => plain.requests.at(-1)?.toolNames.includes(name)))
})

test('the first job registers the design and runs in its folder, not in the workspace', async t => {
  const { start, workspace, root } = await managed(t, { arm: 'B0' })
  const run = await start(script([[job('ok', 200), job('ok', 200)], [{ tool: 'write', args: { file_path: 'lens.json', content: '{}' } }], [job('ok')]], 'Done.'))
  run.ok()
  assert.deepEqual(run.denied(), [])
  const folders = readFileSync(join(root, 'jobs.ndjson'), 'utf8').trim().split('\n').map(line => relative(workspace, JSON.parse(line).cwd))
  assert.equal(folders.length, 3)
  assert.equal(new Set(folders).size, 1)
  assert.match(folders[0]!.split(sep).join('/'), /^designs\/[^/]+\/s1$/)
  assert.ok(existsSync(join(workspace, folders[0]!, 'lens.json')), 'the files of the design are in the same folder')
  assert.equal(readdirSync(join(workspace, '.os-optics/designs')).length, 1)
})

test('a job without a mandate is refused before a design is registered for it', async t => {
  const { start, workspace, root } = await managed(t)
  const stray = { tool: 'numerical_job', args: { ...job('ok').args, task_id: 'other' } }
  const run = await start(script([[delegate('lens-designer', 'form', script([[stray]], 'Report.'))], [wait]], 'Done.'))
  run.ok()
  assert.deepEqual(run.denied(), ['numerical-job TASK_UNKNOWN'])
  assert.ok(!existsSync(join(root, 'jobs.ndjson')) && !existsSync(join(workspace, '.os-optics/designs')))
})

test('Full can finish without any review, and the host starts none', async t => {
  const { start } = await managed(t, { arm: 'Full', meter: 'manual' })
  const run = await start(script([[sh('python3 -c "print(6*7)" || true')]], 'Delivered without review.'))
  run.ok()
  assert.equal(run.of('invite').length, 0)
  assert.equal(run.children.length, 0)
  assert.equal(run.requests.length, 2)
  assert.deepEqual(run.denied(), [])
  assert.ok(!run.requests[0]?.toolNames.includes('numerical_job'))
  assert.equal(run.report?.spent_us, null)
})

test('the time limit cuts a model call in flight and starts nothing more', async t => {
  const { start } = await managed(t, { arm: 'B0', wall_limit_us: 2_000_000 })
  const before = performance.now()
  const run = await start(script([[{ tool: 'todo_write', args: { todos: [] }, delayMs: 60_000 }]], 'Too late.'))
  assert.ok(performance.now() - before < 50_000, 'the request is closed, so the process does not wait for the answer')
  assert.equal(run.code, 1)
  assert.equal(run.requests.length, 1)
  assert.equal(run.report?.stop, 'WALL_LIMIT_REACHED')
  assert.deepEqual(overlap(run.log), { total: 1, role: 1 })
  assert.equal((run.log.at(-1)?.args as any).hard, true)
  assert.ok(run.log.at(-1)!.at_us < 10_000_000)
})

/** A provider policy that waits only a moment between attempts. */
const retry = (policy: string) => (text: string): string => text.replace(/mode: normal\n\s+maxRetries: 0/, `${policy}\n          backoff: { initialDelayMs: 100, maxDelayMs: 200 }`)

test('a model that is away for a while is asked again as often as the provider\'s policy allows', async t => {
  const { start, mock } = await managed(t, { arm: 'Full' }, { patch: retry('mode: normal\n          maxRetries: 4') })
  mock.script({ reviewerFailures: 4, lead: { steps: [[job('ok')], [{ tool: 'team_review', args: { kind: 'optical' } }]], final: 'Delivered.' },
    reviewer: { steps: [[{ tool: 'review_submit', args: { stage: 'initial', verdict: 'unknown', finding: 'One result.' } }]], final: 'Over.' } })
  const run = await start('Improve the lens.')
  run.ok()
  assert.equal(run.of('call-outcome').filter(event => event.args.outcome === 'SERVER').length, 4)
  assert.ok(toolResults(run.trace).some(text => text.includes('"review-1"') && text.includes('"complete":true')))
})

test('a model that stays away ends the run after the attempts of that policy, and an empty answer is repeated once', async t => {
  const { start } = await managed(t, { arm: 'B0' }, { patch: retry('mode: normal\n          maxRetries: 3') })
  const away = await start('[os-optics-mock:server-error]')
  assert.equal(away.code, 1)
  assert.equal(away.requests.length, 4)
  const empty = await start(scriptMarker({ steps: [], final: '' }))
  assert.equal(empty.code, 1)
  assert.deepEqual(empty.of('call-outcome').slice(-2).map(event => event.args.outcome), ['EMPTY_RESPONSE', 'EMPTY_RESPONSE'])
  assert.equal(empty.requests.length, 2)
})

test('compaction keeps the reasoning effort of the run', async t => {
  const { start } = await managed(t, { arm: 'B0' }, { patch: text => text.replace('reasoningEfforts: false', 'reasoningEfforts: { high: high }')
    .replace(/(- id: agent-default-model\n\s+config:\n)/, '$1    reasoningEffort: high\n') })
  const step: Step = [{ tool: 'todo_write', args: { todos: [] } }]
  const run = await start(scriptMarker({ steps: [step, step, step], final: 'Done.', overflow: true }))
  const routes = run.of('call-route').map(event => [event.args.purpose, event.args.reasoning_effort])
  assert.ok(routes.some(([purpose]) => purpose === 'compaction'), JSON.stringify(routes))
  assert.ok(routes.every(([, effort]) => effort === 'high'), JSON.stringify(routes))
  assert.ok(run.requests.filter(row => row.model !== undefined).every(row => row.effort === 'high'))
})

test('a refused credential is not repeated, even when the provider would always retry', async t => {
  const { start } = await managed(t, { arm: 'B0', wall_limit_us: 20_000_000 }, { patch: text => text
    .replace(/baseURL: (\S+)\/v1/, 'baseURL: $1/probe/auth/v1')
    .replace(/mode: normal\n\s+maxRetries: 0/, 'mode: always\n          backoff: { initialDelayMs: 100, maxDelayMs: 200 }') })
  const run = await start('Design.')
  assert.equal(run.code, 1)
  assert.deepEqual(run.of('call-outcome').map(event => event.args.outcome), ['AUTH'])
  assert.deepEqual([run.report?.stop, run.report?.failed], [null, true])
})

test('the time limit ends the run although a provider ignores it, and the report says what is missing', async t => {
  const { start } = await managed(t, { arm: 'B0', wall_limit_us: 3_000_000 })
  const before = performance.now()
  const run = await start(script([[job('silent', 60_000)]], 'Too late.'))
  assert.ok(performance.now() - before < 50_000, 'the process does not wait for the program of the provider')
  assert.equal(run.code, 1)
  assert.deepEqual([run.report?.stop, run.report?.qualified, run.report?.failed, run.report?.missing],
    ['WALL_LIMIT_REACHED', false, true, ['numerical receipt of job-1']])
  assert.equal((run.log.at(-1)?.args as any).pending, true)
})

test('an approval asked inside a tool is a question to the user as well', async t => {
  const { start } = await managed(t, { arm: 'B0' }, { rejects: 'signal' })
  const run = await start(script([[sh('touch x.txt', { sandbox_permissions: 'danger-full-access', justification: 'May I write outside the workspace?' })]], 'Done.'))
  run.ok()
  assert.deepEqual(run.denied(), ['question USER_UNAVAILABLE'])
  assert.match(run.of('signal')[0].args.text, /May I write outside the workspace\?/)
  assert.deepEqual(toolResults(run.trace), ['User unavailable.'])
  // The second sink's promise rejected on that signal. The run went on and says so.
  assert.deepEqual([run.report?.qualified, run.report?.missing], [false, ['observer failed']])
})

test('a run whose required controls are missing or conflict is refused before any model call', async t => {
  const { start, file } = await managed(t, {}, { probe: false })
  const refused = async (pattern: RegExp, options = {}): Promise<void> => {
    const run = await start('Design.', options)
    assert.equal(run.code, 1)
    assert.match(run.stdout, pattern)
    assert.equal(run.requests.length, 0)
  }
  await refused(/NUMERICAL_PROVIDER_REQUIRED/)
  await refused(/RUN_POLICY_CONFLICT/, { trial: '{"team_arch":"off"}' })
  await refused(/RESUME_UNSUPPORTED/, { resume: 'session-1' })
  writeFileSync(file, JSON.stringify({ ...MANIFEST, schema: 'os-optics.run.v2' }))
  await refused(/RUN_MANIFEST_INVALID/)
})

test('the delivery has a requirement before the first call, is held for Kit calls only, and its closing ends the work', async t => {
  const { start, workspace, root } = await managed(t, { arm: 'B0' }, { delivery: true })
  const kit = (command: string) => sh(`os-optics-kit ${command}`)
  const task = 'Improve the lens. ' + script([
    [job('ok'), sh('ls')],
    [kit('node log')],
    [{ tool: 'numerical_job', args: { kind: 'optics', command: ['os-optics-kit', 'optimize'] } }],
    [kit('node portfolio close')],
    [job('ok')],
  ], 'The set is closed.')
  const run = await start(task)
  run.ok()
  consistent(run.log)
  const steps: any[] = readJsonl(join(root, 'delivery.ndjson'))
  const [{ start: issued, after }] = steps
  assert.deepEqual([steps[0].step, after, issued.instance, issued.brief], ['issue', null, run.id, task], 'issued before time zero')
  const [design] = readdirSync(join(workspace, '.os-optics/designs'))
  assert.equal(JSON.parse(readFileSync(join(workspace, '.os-optics/designs', design!, 'design.json'), 'utf8')).title, 'neutral')
  assert.deepEqual([issued.environment.DSH_OSO_DESIGN_ID, issued.environment.DSH_SESSION_ID], [design, run.id])
  assert.match(relative(workspace, issued.folder).split(sep).join('/'), /^designs\/[^/]+\/s1$/)
  const jobs: any[] = readJsonl(join(root, 'jobs.ndjson'))
  assert.ok(jobs.length === 2 && jobs.every(row => row.cwd === issued.folder && row.environment.DSH_OSO_DESIGN_ID === design))
  // The Kit's shell call, the job that uses the Kit, and the closing. A job gives the ledger back before it starts.
  assert.deepEqual(steps.slice(1).map(item => [item.step, item.closed]), [['enter', undefined], ['leave', false], ['enter', undefined], ['leave', false],
    ['enter', undefined], ['leave', true], ['finish', undefined]])
  assert.ok(steps[4].after !== 'job' && steps[5].after === 'run-state' && steps[7].after === 'run-state')
  const close = run.of('close')
  assert.deepEqual([close.length, close[0].actor], [1, run.id])
  const before = run.log.slice(0, run.log.indexOf(close[0])).findLast(event => event.action === 'run-state')!
  // The call that asked for it has ended and no job runs.
  assert.deepEqual(before.args, { fatal: false, hard: false, pending: false, authority_ended: false, waiting: false, returned: false, reason: 'delivery-close' })
  assert.deepEqual(run.denied(), ['numerical-job DELIVERY_CLOSED'])
  assert.deepEqual([run.report?.qualified, run.report?.coverage.delivery, run.events.at(-1)?.text], [true, 'ledger', 'The set is closed.'])
})

for (const [how, more] of [['outlasts its time limit', { timeoutMs: 300 }], ['is sent to the background', { run_in_background: true }]] as const) {
  test(`a closing that ${how} is known before its call returns`, async t => {
    const { start, root } = await managed(t, { arm: 'B0' }, { delivery: true })
    const close = sh('sleep 2; os-optics-kit node portfolio close')
    const run = await start('Improve the lens. ' + script([
      [{ ...close, args: { ...close.args, ...more } }],
      [job('ok')],
    ], 'The set is closed.'))
    run.ok()
    consistent(run.log)
    assert.deepEqual(readJsonl(join(root, 'delivery.ndjson')).slice(1).map((item: any) => [item.step, item.closed]),
      [['enter', undefined], ['leave', true], ['finish', undefined]])
    assert.ok(!/background/.test(toolResults(run.trace)[0]!), 'the agent reads the ordinary result')
    assert.deepEqual(run.denied(), ['numerical-job DELIVERY_CLOSED'])
    assert.deepEqual([run.report?.qualified, run.report?.missing], [true, []])
  })
}

test('a Kit command that the line sends to the background is refused with what to do, and every Kit command of a line is reported', async t => {
  const { start } = await managed(t, { arm: 'B0' }, { delivery: true })
  const run = await start('Improve the lens. ' + script([
    [sh('os-optics-kit node log &')],
    [sh('os-optics-kit node log; os-optics-kit node show HEAD')],
  ], 'Done.'))
  run.ok()
  assert.match(toolResults(run.trace)[0]!, /Run it without the `&`/)
  assert.deepEqual(run.denied(), [`tool:${SHELL} KIT_IN_BACKGROUND`])
  assert.deepEqual(run.of('kit-command').map(event => event.args.launched.join(' ')), ['os-optics-kit node log', 'os-optics-kit node show'])
})

test('closing the delivery ends the work of the others, and the closing answer is the last one', async t => {
  const { start } = await managed(t, {}, { delivery: true })
  const run = await start(script([
    [delegate('lens-designer', 'form', script([[job('ok', 40_000)]], 'Report.')),
      delegate('imaging-optimizer', 'focus', script([[sh('sleep 40')]], 'Report.'))],
    [{ ...sh('os-optics-kit node portfolio close'), delayMs: 2500 }],
  ], 'The set is closed.'))
  run.ok()
  consistent(run.log)
  assert.ok(run.log.at(-1)!.at_us < 20_000_000, 'the run does not wait for a job that cannot count')
  assert.deepEqual(run.of('receipt').map(event => event.args.status), ['running', 'cancelled'])
  assert.equal(run.of('close').length, 1)
  const lead = run.trace.filter(row => ['turn/start', 'user/message'].includes(row.type))
  assert.equal(lead.filter(row => row.type === 'turn/start').length, 1, 'nothing wakes the lead after its closing answer')
  assert.equal(lead.filter(row => JSON.stringify(row).includes('was stopped before it finished')).length, 2)
  assert.deepEqual([run.report?.qualified, run.report?.missing], [true, []])
})

test('a delivery that cannot be issued refuses the run before any model call', async t => {
  const { start } = await managed(t, { arm: 'B0' }, { delivery: true, refuses: '"the start cannot be delivered"' })
  const run = await start('Design.')
  assert.equal(run.code, 1)
  assert.match(run.stderr, /the start cannot be delivered/)
  assert.deepEqual([run.requests.length, run.log.length], [0, 0])
})

test('without an observer the run works and says that it is not qualified', async t => {
  const { start } = await managed(t, { arm: 'B0' }, { observe: false })
  const run = await start(script([[job('ok')]], 'Done.'))
  run.ok()
  assert.deepEqual([run.report?.qualified, run.report?.missing], [false, ['observer absent']])
})

test('an observer that fails on the very last event is still reported', async t => {
  const { start } = await managed(t, { arm: 'B0' }, { rejects: 'run-state' })
  const run = await start(script([], 'Done.'))
  run.ok()
  assert.equal(run.of('run-state').length, 1)
  assert.equal(run.log.at(-1)?.action, 'run-state')
  assert.deepEqual([run.report?.qualified, run.report?.missing], [false, ['observer failed']])
})

test('without a manifest an ordinary run has no trace of any of this', async t => {
  const { run } = await fixture(t)
  const result = await run('[os-optics-mock:harmless-tool]')
  result.ok()
  assert.ok(!result.stderr.includes('managed run'))
  const names: string[] = result.requests.flatMap(row => row.toolNames)
  assert.ok(names.includes('subagent'))
  assert.ok(!names.includes('workflow'), 'the runtime removed its workflow tool (0.3.0-rc.3)')
  assert.deepEqual(names.filter(name => /^(?:team_(?!task)|review_submit|numerical_job)/.test(name)), [])
  assert.ok(!JSON.stringify(result.trace).includes('You are the sole designer'))
})
