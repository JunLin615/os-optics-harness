import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  CHECKPOINT_KIND, CHILD_FAILED_KIND, NOTICE_KINDS, REVIEW_CHECK_KIND, STAFF_PRESET, bindingOf, checkpointText,
  childFailedText, classify, dispatchDecision, presetChoices, installTeamObserver, isolationDenial, journalFacts, recordedEnd,
  reviewCheckText, storedShellCalls, wantsCheckpoint, type BoundHelper, type ObserverContext, type ShellCall, type Signal,
} from '../../src/team-observer.ts'
import { PLUGIN_NOTICE_KINDS, unattendedViolations } from '../support/unattended-audit.ts'

const ok = (command: string, output = '{"status":"COMPLETED"}'): ShellCall => ({ command, ok: true, output })
const none = new Set<string>()

test('the classifier maps design work to signal classes', () => {
  const cases: [ShellCall, ReadonlySet<string>, string | undefined][] = [
    [ok('os-optics-kit node commit --branch relay -m "relay"'), new Set(['main']), 'routes'],
    [ok('python scripts/evaluate.py --branch=b2 cases/x'), new Set(['b1']), 'routes'],
    [ok('os-optics-kit team route open relay --intent "try a relay"'), none, 'routes'],
    [ok('os-optics-kit team ledger add criterion "RMS spot < 5 um"'), none, 'criteria'],
    [ok('os-optics-kit optimize spec.json', '{"outcome":"PASS"}'), none, 'criteria'],
    [ok('os-optics-kit study run plan.json'), none, 'criteria'],
    [ok('os-optics-kit optimize spec.json', '{"outcome":"FAIL","targets":[{"assessment":"UNMET"}]}'), none, 'unmet-after-optimisation'],
    [ok('os-optics-kit sweep spec.json', '{"requirement_outcome":"UNKNOWN"}'), none, 'unmet-after-optimisation'],
    [ok('os-optics-kit tolerance run.json'), none, 'manufacturing'],
    [ok('os-optics-kit sensitivity run.json'), none, 'manufacturing'],
    [ok('os-optics-kit dfx check project.json'), none, 'manufacturing'],
    [ok('os-optics-kit cad export project.json --step out.step'), none, 'manufacturing'],
    [ok('os-optics-kit candidates --requirement r.json'), none, 'manufacturing'],
    [ok('os-optics-lens query --focal 50'), none, 'manufacturing'],
    [ok('python scripts/outcome.py write --status DELIVERED', '{"status":"WRITTEN","review":"UNREVIEWED"}'), none, 'terminal'],
    // Plain work is no signal.
    [ok('os-optics-kit node commit -m "first"'), none, undefined],
    [ok('os-optics-kit case run lens.json'), none, undefined],
    [ok('ls -la'), none, undefined],
    [ok('python scripts/outcome.py write --status DELIVERED', '{"status":"REFUSED"}'), none, undefined],
  ]
  for (const [call, seen, expected] of cases) {
    assert.equal(classify(call, seen).signal?.kind, expected, call.command)
  }
})

test('a failed call gives no signal; a branch seen before gives no new routes signal', () => {
  assert.equal(classify({ command: 'os-optics-kit tolerance x', ok: false, output: '' }, none).signal, undefined)
  const first = classify(ok('os-optics-kit node commit --branch a'), none)
  assert.equal(first.signal, undefined)
  assert.deepEqual(first.branches, ['a'])
  assert.equal(classify(ok('os-optics-kit node commit --branch a'), new Set(['a'])).signal, undefined)
  assert.equal(classify(ok('os-optics-kit node commit --branch b'), new Set(['a'])).signal?.kind, 'routes')
})

const routes: Signal = { kind: 'routes', detail: 'a second design branch (b)' }

test('the checkpoint goes only to the root lead, in Autonomous mode, once, for a non-terminal signal', () => {
  const base = { mode: 'autonomous' as const, preset: 'os-optics-lead', isRoot: true, alreadyNotified: false, signal: routes }
  assert.equal(wantsCheckpoint(base), true)
  assert.equal(wantsCheckpoint({ ...base, mode: 'user-directed' }), false)
  assert.equal(wantsCheckpoint({ ...base, preset: 'standard' }), false)
  assert.equal(wantsCheckpoint({ ...base, preset: undefined }), false)
  assert.equal(wantsCheckpoint({ ...base, isRoot: false }), false)
  assert.equal(wantsCheckpoint({ ...base, alreadyNotified: true }), false)
  assert.equal(wantsCheckpoint({ ...base, signal: undefined }), false)
  assert.equal(wantsCheckpoint({ ...base, signal: { kind: 'terminal', detail: 'x' } }), false)
})

test('the checkpoint names the signal, offers the three choices with exact commands, and leaves the user in charge', () => {
  const text = checkpointText(routes, { helpers: 0, reviews: 0, team: false })
  for (const words of ['a second design branch (b)', 'Decide now', 'team task open', 'team brief tactical-commander',
    'agent_preset: "os-optics-commander"', 'team review start optical', `agent_preset: "${STAFF_PRESET}"`,
    'subagent_fork', 'team ledger add strategy', 'team init', 'decision from the user', 'will not be repeated']) {
    assert.ok(text.includes(words), words)
  }
  // Helpers and reviews already exist: no delegation lecture.
  const organised = checkpointText(routes, { helpers: 2, reviews: 1, team: true })
  assert.ok(!organised.includes('team task open'))
  assert.ok(!organised.includes('team init'))
  assert.ok(organised.includes('2 helper(s)'))
})

test('the delivery check speaks for UNREVIEWED and PARTIAL only, and names the scope', () => {
  const outcome = (status: string) => ({ schema_version: 2, status: 'DELIVERED', review: { status, unreviewed_scope: ['no mission review'] } })
  for (const status of ['UNREVIEWED', 'PARTIAL']) {
    const text = reviewCheckText(outcome(status), 'abcdef0123456789') ?? ''
    assert.ok(text.includes(status) && text.includes('no mission review') && text.includes('(outcome abcdef0123456789)'))
    assert.ok(text.includes('never call the work reviewed') && text.includes('apart from the physical results'))
  }
  for (const status of ['REVIEWED', 'NOT_REQUIRED', 'WAIVED']) assert.equal(reviewCheckText(outcome(status), 'x'), undefined)
  assert.equal(reviewCheckText({ schema_version: 1, status: 'DELIVERED' }, 'x'), undefined)
  assert.equal(reviewCheckText(null, 'x'), undefined)
})

test('a prompt binds to the Kit task, review or brief it hands over', () => {
  assert.deepEqual(bindingOf('Read .os-optics/team/briefs/tactical-commander-relay-1.md and follow it. Work in /w.'), {
    key: 'task:relay', path: '.os-optics/team/briefs/tactical-commander-relay-1.md', role: 'tactical-commander', task: 'relay',
  })
  assert.equal(bindingOf('Read .os-optics/team/briefs/secretary-records-2.md and follow it.')?.key, 'task:records')
  assert.equal(bindingOf('Read .os-optics/team/reviews/R3/brief-initial.md and follow it.')?.key, 'review:R3')
  assert.equal(bindingOf('Read .os-optics/team/briefs/optical-staff-1.md and follow it.')?.key, 'brief:briefs/optical-staff-1.md')
  assert.equal(bindingOf('Check the relay lens and report.'), undefined)
})

const task = bindingOf('Read .os-optics/team/briefs/tactical-commander-relay-1.md and follow it.')!
const review = bindingOf('Read .os-optics/team/reviews/R1/brief-initial.md and follow it.')!
const helper = (over: Partial<BoundHelper> = {}): BoundHelper => ({ id: 'S-c', name: 'cmd', busy: false, ended: false, ...over })
const guard = (over: Partial<Parameters<typeof dispatchDecision>[0]> = {}) => dispatchDecision({
  tool: 'subagent', binding: task, agentPreset: 'os-optics-commander', staffOffered: true, inFlight: false,
  bound: [], deniedOnce: new Set(), ...over,
})

test('dispatch guard: a running helper is never doubled; an idle one is refused once, then allowed', () => {
  assert.deepEqual(guard(), { kind: 'allow' })
  const running = guard({ bound: [helper({ busy: true })] })
  assert.equal(running.kind, 'deny')
  assert.ok(running.kind === 'deny' && running.reason.includes('send_message') && running.once === undefined)
  assert.equal(guard({ inFlight: true }).kind, 'deny')
  const idle = guard({ bound: [helper()] })
  assert.ok(idle.kind === 'deny' && idle.once === 'S-c' && idle.reason.includes('task instance relay cmd --end'))
  assert.deepEqual(guard({ bound: [helper()], deniedOnce: new Set(['S-c']) }), { kind: 'allow' })
  assert.deepEqual(guard({ bound: [helper({ ended: true })] }), { kind: 'allow' })
})

test('dispatch guard: a review goes to a fresh staff helper, never through a fork', () => {
  const fork = guard({ tool: 'subagent_fork', binding: review, agentPreset: undefined })
  assert.ok(fork.kind === 'deny' && fork.info.code === 'REVIEW_NOT_INDEPENDENT')
  const bare = guard({ binding: review, agentPreset: undefined })
  assert.ok(bare.kind === 'deny' && bare.info.code === 'REVIEW_NEEDS_STAFF' && bare.reason.includes(STAFF_PRESET))
  assert.deepEqual(guard({ binding: review, agentPreset: STAFF_PRESET }), { kind: 'allow' })
  // A tool that does not offer the staff preset cannot be asked for it (no endless refusal).
  assert.deepEqual(guard({ binding: review, agentPreset: undefined, staffOffered: false }), { kind: 'allow' })
})

test('the staff preset is read from either parameter shape', () => {
  assert.deepEqual(presetChoices({ agent_preset: { type: 'string', enum: [STAFF_PRESET] } }), [STAFF_PRESET])
  assert.deepEqual(presetChoices({ type: 'object', properties: { agent_preset: { enum: [STAFF_PRESET, 'x'] } } }), [STAFF_PRESET, 'x'])
  assert.deepEqual(presetChoices({ prompt: { type: 'string' } }), [])
  assert.deepEqual(presetChoices(undefined), [])
})

const event = (e: Record<string, unknown>) => JSON.stringify({ schema: 'os-optics-kit.team.event', schema_version: 1, ...e })

test('the team record shows an end: a task instance end or close, a final review', () => {
  const facts = journalFacts([
    event({ type: 'task', action: 'instance', name: 'relay', label: 'cmd', phase: 'end' }),
    event({ type: 'task', action: 'close', name: 'other', result: 'done' }),
    event({ type: 'review', action: 'start', id: 'R1', kind: 'optical' }),
    event({ type: 'review', action: 'submit', id: 'R1', stage: 'initial' }),
    JSON.stringify({ schema: 'something-else', type: 'review', action: 'submit', id: 'R1', stage: 'final' }),
    '{torn',
  ].join('\n'))
  assert.equal(facts.exists, true)
  assert.equal(recordedEnd(task, { id: 'S-c', name: 'cmd' }, facts), true)
  assert.equal(recordedEnd(task, { id: 'S-d', name: 'lead/cmd-2' }, facts), false)
  assert.equal(recordedEnd(bindingOf('.os-optics/team/briefs/tactical-commander-other-1.md')!, { id: 'x', name: 'y' }, facts), true)
  assert.equal(recordedEnd(review, { id: 'S-s', name: 'staff' }, facts), false)
  assert.equal(facts.reviews.get('R1')?.stages.has('initial'), true)
  assert.equal(journalFacts(undefined).exists, false)
})

test('before its first judgement a review helper cannot open the team record, but may read its own brief', () => {
  const r = { id: 'R1', kind: 'mission', brief: '.os-optics/team/reviews/R1/brief-initial.md' }
  assert.ok(isolationDenial('read', { file_path: '/w/.os-optics/team/journal.jsonl' }, r)?.includes('not a sandbox'))
  assert.equal(isolationDenial('read', { file_path: '/w/.os-optics/team/reviews/R1/brief-initial.md' }, r), undefined)
  assert.equal(isolationDenial('read', { file_path: '/w/lens.json' }, r), undefined)
  assert.ok(isolationDenial('grep', { pattern: 'x', path: '.os-optics/team' }, r))
  assert.ok(isolationDenial('bash', { command: 'cat .os-optics/team/ledger.md' }, r))
  assert.ok(isolationDenial('bash', { command: 'os-optics-kit team status' }, r))
  assert.ok(isolationDenial('bash', { command: 'os-optics-kit team review history R1' }, r))
  assert.equal(isolationDenial('bash', { command: 'os-optics-kit team review submit R1 initial --file j.md' }, r), undefined)
  assert.equal(isolationDenial('bash', { command: 'cat .os-optics/team/reviews/R1/brief-initial.md' }, r), undefined)
  assert.ok(isolationDenial('bash', { command: 'os-optics-kit node log' }, r))
  assert.equal(isolationDenial('bash', { command: 'os-optics-kit node log --project lens.json' }, r), undefined)
  assert.equal(isolationDenial('bash', { command: 'os-optics-kit node log' }, { ...r, kind: 'optical' }), undefined)
})

test('a failed helper notice keeps the mandate open and names both ways on', () => {
  const text = childFailedText('cmd', task, 'error')
  for (const words of ['cmd', 'task relay', 'error', 'mandate stays open', 'send_message', 'task instance relay cmd --end']) {
    assert.ok(text.includes(words), words)
  }
})

test('the new notice kinds are not human input for the unattended audit', () => {
  assert.deepEqual([...PLUGIN_NOTICE_KINDS].sort(), [...NOTICE_KINDS].sort())
  const trace = [
    { type: 'session', id: 'S' },
    { type: 'agent/inbox/spliced', data: { inserted: [{ source: { kind: 'user' } }] } },
    { type: 'user/message', data: { source: { kind: 'user' } } },
    { type: 'turn/start', data: { turn: 1 } },
    ...NOTICE_KINDS.map(kind => ({ type: 'user/message', data: { role: 'user', source: { kind, form: 'notice', summary: 's' } } })),
    { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
  ]
  const violations = unattendedViolations({
    sessionId: 'S', trace, children: [], state: { status: 'idle' }, wait: { reason: 'idle' }, projections: {},
    observedInteractions: [], inputsAfterSubmit: [], pages: 1,
  })
  assert.deepEqual(violations.filter(v => /human|user message/i.test(v)), [])
})

// ---- the runtime binding, with fake services

interface Fake {
  ctx: ObserverContext
  listeners: Map<string, (...args: any[]) => any>
  agents: Map<string, any>
  workspace: string
}

function fakeRuntime(mode: 'autonomous' | 'user-directed' = 'autonomous', priorEvents: unknown[] = []): Fake & { observer: ReturnType<typeof installTeamObserver> } {
  const workspace = mkdtempSync(join(tmpdir(), 'oso-team-'))
  const listeners = new Map<string, (...args: any[]) => any>()
  const agents = new Map<string, any>()
  const lead = { id: 'S-lead', status: 'running', session: { header: { id: 'S-lead', agentPreset: 'os-optics-lead' } }, ctx: {} }
  agents.set('S-lead', lead)
  const services: Record<string, unknown> = {
    agents: { get: (id: string) => agents.get(id) },
    sessions: { get: (id: string) => agents.get(id)?.session },
    agentPresets: { composedPreset: () => undefined },
    workingDirectory: { get: () => workspace },
    subagents: { listDescendants: async () => [], resolveName: async () => 'S-x', namesOf: () => ({ self: 'x' }) },
    sessionQuery: {
      observeSession: async (id: string) => ({
        events: id === 'S-lead' ? priorEvents : [], inheritedEventCount: 0, [Symbol.dispose]() {},
      }),
    },
  }
  const ctx: ObserverContext = {
    get: (name: string) => services[name],
    on: ((event: string, listener: (...args: any[]) => any) => { listeners.set(event, listener) }) as ObserverContext['on'],
  }
  const observer = installTeamObserver(ctx, { modeInForce: async () => mode })
  return { ctx, listeners, agents, workspace, observer }
}

async function call(f: Fake, agentId: string, command: string, output = '{"status":"COMPLETED"}') {
  const exec = { name: 'bash', arguments: { command }, agent: f.agents.get(agentId) }
  const result = { isError: false, value: { exitCode: 0, stdout: { text: output } }, content: [] }
  await f.listeners.get('tools/post-execute')!(exec, result, async () => ({ kind: 'accept' }))
}

async function step(f: Fake, agentId: string): Promise<{ source: { kind: string } }[]> {
  const decision = await f.listeners.get('agent/pre-step')!({ agent: f.agents.get(agentId) }, async () => ({ kind: 'enter', messages: [] }))
  return decision.messages
}

test('runtime: one checkpoint at the first substantive signal, delivered at the lead\'s next step, never again', async () => {
  const f = fakeRuntime()
  await call(f, 'S-lead', 'os-optics-kit node commit --branch a')
  assert.deepEqual(await step(f, 'S-lead'), [])
  await call(f, 'S-lead', 'os-optics-kit node commit --branch b')
  const first = await step(f, 'S-lead')
  assert.deepEqual(first.map(m => m.source.kind), [CHECKPOINT_KIND])
  assert.equal(f.observer.reviewExpected('S-lead'), true)
  for (const command of ['os-optics-kit tolerance r', 'os-optics-kit optimize s', 'os-optics-kit node commit --branch c']) {
    await call(f, 'S-lead', command)
  }
  assert.deepEqual(await step(f, 'S-lead'), [])
})

test('runtime: User-Directed mode, another preset, and helpers get no checkpoint', async () => {
  const directed = fakeRuntime('user-directed')
  await call(directed, 'S-lead', 'os-optics-kit tolerance r')
  assert.deepEqual(await step(directed, 'S-lead'), [])
  const helperRun = fakeRuntime()
  helperRun.agents.set('S-c', { id: 'S-c', session: { header: { id: 'S-c', origin: 'subagent', parentSession: 'S-lead', agentPreset: 'os-optics-lead' } }, ctx: {} })
  await call(helperRun, 'S-c', 'os-optics-kit tolerance r')
  assert.deepEqual(await step(helperRun, 'S-c'), [])
  assert.deepEqual(await step(helperRun, 'S-lead'), [])
  // ...but the conversation did substantive work, so the delivery record expects a review.
  assert.equal(helperRun.observer.reviewExpected('S-lead'), true)
  const standard = fakeRuntime()
  standard.agents.get('S-lead').session.header.agentPreset = 'standard'
  await call(standard, 'S-lead', 'os-optics-kit tolerance r')
  assert.deepEqual(await step(standard, 'S-lead'), [])
})

test('runtime: a checkpoint already in the root Session (before a restart) is not repeated', async () => {
  const prior = [{ type: 'user/message', data: { source: { kind: CHECKPOINT_KIND, form: 'notice', summary: 's' }, content: [] } }]
  const f = fakeRuntime('autonomous', prior)
  await call(f, 'S-lead', 'os-optics-kit tolerance r')
  assert.deepEqual(await step(f, 'S-lead'), [])
  assert.equal(f.observer.reviewExpected('S-lead'), true)
})

test('runtime: one review check per outcome content, at most two per conversation', async () => {
  const f = fakeRuntime()
  mkdirSync(join(f.workspace, 'deliverable'))
  const write = async (status: string, note: string) => {
    writeFileSync(join(f.workspace, 'deliverable/outcome.json'), JSON.stringify({ schema_version: 2, note, review: { status, unreviewed_scope: ['no optical review'] } }))
    await call(f, 'S-lead', 'python scripts/outcome.py write', '{"status":"WRITTEN"}')
    return (await step(f, 'S-lead')).map(m => m.source.kind)
  }
  assert.deepEqual(await write('NOT_REQUIRED', 'a'), [])
  assert.deepEqual(await write('UNREVIEWED', 'b'), [REVIEW_CHECK_KIND])
  assert.deepEqual(await write('UNREVIEWED', 'b'), [])
  assert.deepEqual(await write('PARTIAL', 'c'), [REVIEW_CHECK_KIND])
  assert.deepEqual(await write('UNREVIEWED', 'd'), [])
})

test('runtime: a failed bound helper gets its starter one notice; an unbound or finished one none', async () => {
  const f = fakeRuntime()
  const end = f.listeners.get('subagent/end')!
  const bindings = (f.observer as unknown as { bindings: Map<string, Promise<unknown>> }).bindings
  bindings.set('S-c', Promise.resolve(task))
  end({ id: 'S-c', parentSessionId: 'S-lead', stopReason: 'completed' })
  end({ id: 'S-u', parentSessionId: 'S-lead', stopReason: 'error' })
  end({ id: 'S-c', parentSessionId: 'S-lead', stopReason: 'error' })
  end({ id: 'S-c', parentSessionId: 'S-lead', stopReason: 'aborted' })
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.deepEqual((await step(f, 'S-lead')).map(m => m.source.kind), [CHILD_FAILED_KIND])
})

test('storedShellCalls pairs stored shell calls with their appended results and reads a failed exit', () => {
  const call = (callId: string, command: unknown) => ({ type: 'tool/call', data: { name: 'bash', callId, arguments: { command } } })
  const result = (id: string, text: string, extra: Record<string, unknown> = {}) =>
    ({ type: 'tool/result', surfaceOp: 'append', data: { message: { toolCallId: id, isError: false, content: [{ type: 'text', text }], ...extra } } })
  const calls = storedShellCalls([
    call('c1', 'os-optics-kit node commit --branch a -m one'), result('c1', '{"status":"COMPLETED"}'),
    { type: 'tool/call', data: { name: 'bash', callId: 'c2', arguments: JSON.stringify({ command: 'os-optics-kit optimize spec.json' }) } },
    { ...result('c2', 'partial'), surfaceOp: 'replace' }, result('c2', '{"targets":[{"assessment":"UNMET"}]}'),
    call('c3', 'false'), result('c3', '[exit code: 1]'),
    call('c4', 'true'), result('c4', 'ok', { isError: true }),
    call('c5', 'echo ok'), result('c5', 'ok [exit code: 0]'),
    { type: 'tool/call', data: { name: 'read', callId: 'c6', arguments: { path: 'x' } } }, result('c6', 'text'),
  ])
  assert.deepEqual(calls.map(c => [c.command, c.ok]), [
    ['os-optics-kit node commit --branch a -m one', true],
    ['os-optics-kit optimize spec.json', true],
    ['false', false],
    ['true', false],
    ['echo ok', true],
  ])
  assert.match(calls[1]!.output, /UNMET/)
})
