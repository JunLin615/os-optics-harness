import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import {
  CHECKPOINT_KIND, CHILD_FAILED_KIND, CORRECTIVE_KIND, CORRECTIVE_LABEL, FIRST_MESSAGE_SOURCE, NOTICE_KINDS, REVIEW_CHECK_KIND,
  STAFF_PRESET, bindingOf, checkpointText, conversationFocus, ownKitHelp, childFailedText, classify, correctiveDecision, correctiveText, dispatchDecision,
  PACKAGED_KIT_PREFIX, findOnPath, kitAnswer, kitProcessEnv, limitReason, resolveKitCommand, runKitProcess, limitText, presetChoices, installTeamObserver, isolationDenial, journalFacts,
  recordedEnd, reviewCheckText, storedShellCalls, wantsCheckpoint, type BoundHelper, type CorrectiveFacts,
  type CorrectiveLimit, type KitRun, type ObserverContext, type ObserverOptions, type ShellCall, type Signal,
} from '../../src/team-observer.ts'
import { PLUGIN_NOTICE_KINDS, unattendedViolations } from '../support/unattended-audit.ts'
import { HARD_TEXT, packagedRoot, plantGlobalKit } from '../support/packaged-kit.ts'
import { contextOf, hostCallEnv, identityVariables, rootSessionId, type HeaderLike } from '../../src/identity-env.ts'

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

function fakeRuntime(mode: 'autonomous' | 'user-directed' = 'autonomous', priorEvents: unknown[] = [],
                     extra: { services?: Record<string, unknown>; options?: Partial<ObserverOptions> } = {}):
Fake & { observer: ReturnType<typeof installTeamObserver> } {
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
    ...extra.services,
  }
  const ctx: ObserverContext = {
    get: (name: string) => services[name],
    on: ((event: string, listener: (...args: any[]) => any) => { listeners.set(event, listener) }) as ObserverContext['on'],
  }
  // No Kit on PATH unless a test gives one: the corrective review then names that limit.
  const observer = installTeamObserver(ctx, { modeInForce: async () => mode, env: { PATH: '' }, ...extra.options })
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
  // The checkpoint is never repeated (the ignored checkpoint leads to the one corrective notice, tested below).
  for (const command of ['os-optics-kit tolerance r', 'os-optics-kit optimize s', 'os-optics-kit node commit --branch c']) {
    await call(f, 'S-lead', command)
  }
  assert.deepEqual((await step(f, 'S-lead')).map(m => m.source.kind), [CORRECTIVE_KIND])
  await call(f, 'S-lead', 'os-optics-kit dfx check p')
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
  assert.ok((await step(f, 'S-lead')).every(m => m.source.kind !== CHECKPOINT_KIND))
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

// ---- the corrective review: the host starts one independent review when the checkpoint is ignored

const unmet: Signal = { kind: 'unmet-after-optimisation', detail: 'an optimize run left a requirement unmet' }

test('corrective decision: only an ignored, delivered checkpoint of an Autonomous root lead with no help, once', () => {
  const base: CorrectiveFacts = {
    mode: 'autonomous', preset: 'os-optics-lead', isRoot: true, signal: unmet, checkpoint: 'delivered',
    attempted: false, decided: false, helpers: 0, kitHelp: 0,
  }
  assert.deepEqual(correctiveDecision(base), { act: true })
  // The outcome about to be written counts as a costly signal too.
  assert.deepEqual(correctiveDecision({ ...base, signal: { kind: 'terminal', detail: 'the outcome is about to be written' } }), { act: true })
  const cases: [Partial<CorrectiveFacts>, string][] = [
    [{ mode: 'user-directed' }, 'mode'],
    [{ preset: 'standard' }, 'preset'],
    [{ preset: undefined }, 'preset'],
    [{ isRoot: false }, 'not-root'],
    [{ signal: undefined }, 'no-signal'],
    [{ checkpoint: 'none' }, 'no-checkpoint'],
    [{ checkpoint: 'queued' }, 'not-delivered'],
    [{ attempted: true }, 'attempted'],
    [{ decided: true }, 'decided'],
    [{ helpers: 1 }, 'help-exists'],
    [{ kitHelp: 1 }, 'help-exists'],
  ]
  for (const [change, why] of cases) assert.deepEqual(correctiveDecision({ ...base, ...change }), { act: false, why }, why)
})

test('corrective notices: what was started and why, or the concrete reason nothing was', () => {
  const text = correctiveText(unmet, { name: 'optical-reviewer', review: 'R1' })
  assert.match(text, /team checkpoint got no decision/)
  assert.match(text, /an optimize run left a requirement unmet/)
  assert.match(text, /Kit review R1, reviewer `optical-reviewer`/)
  assert.match(text, new RegExp(STAFF_PRESET))
  assert.match(text, /You keep strategic control/)
  assert.match(text, /starts no other helper/)
  const limits: [CorrectiveLimit, RegExp][] = [
    [{ code: 'KIT_NOT_FOUND', path: '/usr/bin:/bin' }, /`os-optics-kit` is not on the host's PATH \(\/usr\/bin:\/bin\)/],
    [{ code: 'KIT_FAILED', command: 'os-optics-kit team review start optical', exit: 4, kitCode: 'TEAM_LOCKED', message: 'busy' },
      /`os-optics-kit team review start optical` failed \(exit 4, TEAM_LOCKED: busy\)/],
    [{ code: 'KIT_FAILED', command: 'os-optics-kit team init --text "..."', exit: 'ETIMEDOUT' }, /failed \(exit ETIMEDOUT\)/],
    [{ code: 'NO_USER_BRIEF' }, /no first user message .* does not invent one/],
    [{ code: 'NO_WORKSPACE' }, /workspace folder is unknown/],
    [{ code: 'STAFF_PRESET_UNAVAILABLE', detail: 'Unknown agent preset: os-optics-staff' }, /os-optics-staff preset is not available \(Unknown agent preset/],
    [{ code: 'NO_FRESH_PROVIDER', detail: 'provider "spawn" is not registered' }, /no fresh-context subagent provider/],
    [{ code: 'CAPACITY_FULL', running: 8, limit: 8 }, /all 8 helper slots .* in use \(8 running\)/],
    [{ code: 'DEPTH_LIMIT', maxDepth: 0 }, /delegation depth setting \(0\) allows no helper/],
    [{ code: 'START_FAILED', errorCode: 'DRAINING', message: 'subagents are draining' }, /did not start the reviewer \(DRAINING: subagents are draining\)/],
  ]
  for (const [limit, reason] of limits) {
    assert.match(limitReason(limit), reason, limit.code)
    const notice = limitText(unmet, limit)
    assert.match(notice, reason, limit.code)
    assert.match(notice, /Nothing was started, and OS Optics will not try again/)
    assert.match(notice, /never call the work reviewed/)
  }
})

test('the Kit answer is the last JSON object line; a refusal is read the same way', () => {
  assert.deepEqual(kitAnswer('warning: x\n{"status":"COMPLETED","id":"R1"}\n'), { status: 'COMPLETED', id: 'R1' })
  assert.deepEqual(kitAnswer('{"error": {"code": "X", "message": "m"}}\n'), { error: { code: 'X', message: 'm' } })
  assert.equal(kitAnswer('Traceback ...\nValueError'), undefined)
  assert.equal(kitAnswer('[1,2]'), undefined)
})

test('the Kit is found on PATH only as an executable file', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'oso-path-'))
  writeFileSync(join(dir, 'os-optics-kit'), '#!/bin/sh\n', { mode: 0o644 })
  assert.equal(await findOnPath('os-optics-kit', dir, 'linux'), undefined, 'not executable')
  const bin = mkdtempSync(join(tmpdir(), 'oso-path-'))
  writeFileSync(join(bin, 'os-optics-kit'), '#!/bin/sh\n', { mode: 0o755 })
  assert.equal(await findOnPath('os-optics-kit', `${dir}:${bin}`, 'linux'), join(bin, 'os-optics-kit'))
  assert.equal(await findOnPath('os-optics-kit', '', 'linux'), undefined)
})

/** A fake Kit and subagent service for the corrective runtime path. */
function correctiveRuntime(opts: {
  mode?: 'autonomous' | 'user-directed'; prior?: unknown[]; kit?: (args: readonly string[]) => KitRun
  descendants?: unknown[]; capacity?: { running: number; limit: number }; start?: (spec: any) => Promise<any>
  presets?: (id: string) => Promise<{ broken?: unknown }>; firstMessage?: string | null; options?: Partial<ObserverOptions>
} = {}) {
  const kitCalls: { args: readonly string[]; cwd: string; env: NodeJS.ProcessEnv }[] = []
  const starts: any[] = []
  const first = opts.firstMessage === undefined ? 'Design a 4f relay for 532 nm.' : opts.firstMessage
  const userMessage = first === null ? [] : [{ type: 'user/message', data: { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: first }] } }]
  const kitDir = mkdtempSync(join(tmpdir(), 'oso-kitbin-'))
  writeFileSync(join(kitDir, 'os-optics-kit'), '#!/bin/sh\n', { mode: 0o755 })
  const f = fakeRuntime(opts.mode ?? 'autonomous', [...userMessage, ...(opts.prior ?? [])], {
    services: {
      agentPresets: { composedPreset: () => undefined, resolve: opts.presets ?? (async (id: string) => ({ id })) },
      subagents: {
        listDescendants: async () => opts.descendants ?? [], resolveName: async () => 'S-x', namesOf: () => ({ self: 'x' }),
        getProvider: (name: string) => (name === 'spawn' ? { name, inheritsParentContext: false, capabilities: { agentPreset: true } } : undefined),
        capacityOf: () => opts.capacity ?? { running: 0, limit: 8 },
        resolveMaxDepth: () => 3,
        startActivation: async (spec: any) => { starts.push(spec); return opts.start ? opts.start(spec) : { name: spec.name, childId: 'S-review' } },
      },
    },
    options: {
      env: { PATH: kitDir, DSH_SESSION_ID: 'S-stale', DSH_OSO_PRESET: 'stale', HOME: '/home/x' },
      runKit: async (_bin, args, options) => {
        kitCalls.push({ args, cwd: options.cwd, env: options.env })
        return opts.kit?.(args) ?? (args[1] === 'review'
          ? { exit: 0, stdout: '{"status":"COMPLETED","id":"R1","prompt":"Read .os-optics/team/reviews/R1/brief-initial.md and follow it. Work in /w."}\n', stderr: '' }
          : { exit: 0, stdout: '{"status":"COMPLETED","id":"L1"}\n', stderr: '' })
      },
      ...opts.options,
    },
  })
  return { ...f, kitCalls, starts }
}

/** Branch a, branch b (checkpoint), the lead's next step (delivered), then one more costly signal. */
async function ignoreCheckpoint(f: Fake): Promise<string[]> {
  await call(f, 'S-lead', 'os-optics-kit node commit --branch a')
  await call(f, 'S-lead', 'os-optics-kit node commit --branch b')
  assert.deepEqual((await step(f, 'S-lead')).map(m => m.source.kind), [CHECKPOINT_KIND])
  await call(f, 'S-lead', 'os-optics-kit optimize s', '{"outcome":"FAIL"}')
  return (await step(f, 'S-lead')).map(m => m.source.kind)
}

test('runtime: an ignored checkpoint starts one fresh staff reviewer through the Kit and the subagent service, once', async () => {
  const f = correctiveRuntime()
  assert.deepEqual(await ignoreCheckpoint(f), [CORRECTIVE_KIND])
  // The Kit ran as the lead would: init with the user's first message verbatim, then an optical review.
  assert.deepEqual(f.kitCalls.map(c => c.args), [
    ['team', 'init', '--text', 'Design a 4f relay for 532 nm.', '--source', FIRST_MESSAGE_SOURCE],
    ['team', 'review', 'start', 'optical'],
  ])
  for (const c of f.kitCalls) {
    assert.equal(c.cwd, f.workspace)
    assert.equal(c.env.DSH_SESSION_ID, 'S-lead')
    assert.equal(c.env.DSH_OSO_ROOT_SESSION_ID, 'S-lead')
    assert.equal(c.env.DSH_OSO_PRESET, 'os-optics-lead')
    assert.equal(c.env.DSH_OSO_CONTEXT, 'root')
    assert.equal(c.env.HOME, '/home/x')
  }
  // One child: fresh provider, staff preset, the Kit's prompt verbatim, the live lead as parent, result to the lead.
  assert.equal(f.starts.length, 1)
  const spec = f.starts[0]
  assert.equal(spec.provider, 'spawn')
  assert.equal(spec.agentPreset, STAFF_PRESET)
  assert.equal(spec.label, CORRECTIVE_LABEL)
  assert.equal(spec.parent, f.agents.get('S-lead'))
  assert.equal(spec.delivery, 'parent')
  assert.equal(spec.maxDepth, 3)
  assert.deepEqual(spec.prompt, [{ type: 'text', text: 'Read .os-optics/team/reviews/R1/brief-initial.md and follow it. Work in /w.' }])
  // The child is bound to the review, so a second dispatch of the same brief is refused.
  const bindings = (f.observer as unknown as { bindings: Map<string, Promise<any>> }).bindings
  assert.equal((await bindings.get('S-review'))?.key, 'review:R1')
  // Further signals, and the outcome about to be written: nothing more.
  await call(f, 'S-lead', 'os-optics-kit tolerance r')
  await f.listeners.get('tools/pre-execute')!({ name: 'bash', arguments: { command: 'python scripts/outcome.py write' }, agent: f.agents.get('S-lead') }, async () => ({ kind: 'allow' }))
  assert.deepEqual(await step(f, 'S-lead'), [])
  assert.equal(f.starts.length, 1)
  assert.equal(f.kitCalls.length, 2)
})

test('runtime: the outcome about to be written is the last moment for the corrective review', async () => {
  const f = correctiveRuntime()
  await call(f, 'S-lead', 'os-optics-kit node commit --branch a')
  await call(f, 'S-lead', 'os-optics-kit node commit --branch b')
  await step(f, 'S-lead')
  const decision = await f.listeners.get('tools/pre-execute')!({ name: 'bash', arguments: { command: 'python scripts/outcome.py write' }, agent: f.agents.get('S-lead') }, async () => ({ kind: 'allow' }))
  assert.equal(decision.kind, 'allow', 'the write itself is never blocked')
  assert.equal(f.starts.length, 1)
  assert.deepEqual((await step(f, 'S-lead')).map(m => m.source.kind), [CORRECTIVE_KIND])
})

test('runtime: no correction when the checkpoint is not ignored, in User-Directed mode, or before it was delivered', async () => {
  // The lead records its decision after the checkpoint.
  const decided = correctiveRuntime()
  await call(decided, 'S-lead', 'os-optics-kit node commit --branch a')
  await call(decided, 'S-lead', 'os-optics-kit node commit --branch b')
  await step(decided, 'S-lead')
  await call(decided, 'S-lead', 'os-optics-kit team ledger add strategy "continue alone"')
  await call(decided, 'S-lead', 'os-optics-kit tolerance r')
  assert.deepEqual(await step(decided, 'S-lead'), [])
  // A helper already exists, or the team record has a review or task this conversation opened.
  const helped = correctiveRuntime({ descendants: [{ kind: 'child', id: 'S-c', path: 'commander' }] })
  assert.deepEqual(await ignoreCheckpoint(helped), [])
  const recorded = correctiveRuntime()
  mkdirSync(join(recorded.workspace, '.os-optics/team'), { recursive: true })
  writeFileSync(join(recorded.workspace, '.os-optics/team/journal.jsonl'),
    `${JSON.stringify({ schema: 'os-optics-kit.team.event', schema_version: 1, type: 'task', action: 'open', name: 'relay', actor: { session: 'S-lead', root: 'S-lead' } })}\n`)
  assert.deepEqual(await ignoreCheckpoint(recorded), [])
  // Another conversation's task in a shared workspace is not this conversation's help: it is corrected.
  const shared = correctiveRuntime()
  mkdirSync(join(shared.workspace, '.os-optics/team'), { recursive: true })
  writeFileSync(join(shared.workspace, '.os-optics/team/journal.jsonl'),
    `${JSON.stringify({ schema: 'os-optics-kit.team.event', schema_version: 1, type: 'task', action: 'open', name: 'relay', actor: { session: 'S-other', root: 'S-other' } })}\n`)
  assert.deepEqual(await ignoreCheckpoint(shared), [CORRECTIVE_KIND])
  assert.equal(shared.starts.length, 1)
  // User-Directed mode: no checkpoint, no correction.
  const directed = correctiveRuntime({ mode: 'user-directed' })
  for (const command of ['os-optics-kit node commit --branch a', 'os-optics-kit node commit --branch b', 'os-optics-kit tolerance r']) {
    await call(directed, 'S-lead', command)
    assert.deepEqual(await step(directed, 'S-lead'), [])
  }
  // A signal right after the checkpoint was queued, before the lead saw it: nothing yet.
  const early = correctiveRuntime()
  await call(early, 'S-lead', 'os-optics-kit node commit --branch a')
  await call(early, 'S-lead', 'os-optics-kit node commit --branch b')
  await call(early, 'S-lead', 'os-optics-kit tolerance r')
  assert.deepEqual((await step(early, 'S-lead')).map(m => m.source.kind), [CHECKPOINT_KIND])
  for (const f of [decided, helped, recorded, directed, early]) assert.equal(f.starts.length + f.kitCalls.length, 0)
})

test('runtime: when the review cannot be started the lead gets the concrete reason once, and nothing is retried', async () => {
  const refused = correctiveRuntime({
    kit: args => (args[1] === 'review'
      ? { exit: 4, stdout: '', stderr: '{"error": {"code": "TEAM_LOCKED", "message": "another writer holds the team lock"}}\n' }
      : { exit: 0, stdout: '{"status":"COMPLETED"}\n', stderr: '' }),
  })
  assert.deepEqual(await ignoreCheckpoint(refused), [CORRECTIVE_KIND])
  await call(refused, 'S-lead', 'os-optics-kit tolerance r')
  assert.deepEqual(await step(refused, 'S-lead'), [])
  assert.equal(refused.kitCalls.length, 2)
  assert.equal(refused.starts.length, 0)

  const cases: [Parameters<typeof correctiveRuntime>[0], RegExp][] = [
    [{ firstMessage: null }, /no first user message/],
    [{ capacity: { running: 8, limit: 8 } }, /all 8 helper slots/],
    [{ presets: async () => { throw new Error('Unknown agent preset: os-optics-staff') } }, /os-optics-staff preset is not available/],
    [{ presets: async () => ({ broken: { message: 'plugin failed' } }) }, /os-optics-staff preset is not available \(broken/],
    [{ start: async () => { throw Object.assign(new Error('subagents are draining'), { code: 'DRAINING' }) } }, /DRAINING: subagents are draining/],
  ]
  for (const [opts, reason] of cases) {
    const f = correctiveRuntime(opts)
    await call(f, 'S-lead', 'os-optics-kit node commit --branch a')
    await call(f, 'S-lead', 'os-optics-kit node commit --branch b')
    await step(f, 'S-lead')
    await call(f, 'S-lead', 'os-optics-kit optimize s')
    const notices = await step(f, 'S-lead') as unknown as { source: { kind: string }; content: { text: string }[] }[]
    assert.deepEqual(notices.map(m => m.source.kind), [CORRECTIVE_KIND], String(reason))
    assert.match(notices[0]!.content[0]!.text, reason)
    await call(f, 'S-lead', 'os-optics-kit tolerance r')
    assert.deepEqual(await step(f, 'S-lead'), [], `${reason}: not retried`)
    assert.ok(f.starts.length <= 1)
  }
  // No Kit on the host's PATH.
  const missing = fakeRuntime('autonomous', [{ type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'x' }] } }], {
    services: { agentPresets: { composedPreset: () => undefined, resolve: async () => ({}) },
                subagents: { listDescendants: async () => [], getProvider: () => ({ capabilities: { agentPreset: true } }), startActivation: async () => ({}) } },
    options: { env: { PATH: '/nonexistent-oso' } },
  })
  await call(missing, 'S-lead', 'os-optics-kit node commit --branch a')
  await call(missing, 'S-lead', 'os-optics-kit node commit --branch b')
  await step(missing, 'S-lead')
  await call(missing, 'S-lead', 'os-optics-kit optimize s')
  const notice = await step(missing, 'S-lead') as unknown as { source: { kind: string }; content: { text: string }[] }[]
  assert.deepEqual(notice.map(m => m.source.kind), [CORRECTIVE_KIND])
  assert.match(notice[0]!.content[0]!.text, /`os-optics-kit` is not on the host's PATH \(\/nonexistent-oso\)/)
})

test('runtime: a corrective notice already in the root Session (before a restart) is never repeated', async () => {
  const prior = [
    { type: 'user/message', data: { source: { kind: CHECKPOINT_KIND, form: 'notice', summary: 's' }, content: [] } },
    { type: 'user/message', data: { source: { kind: CORRECTIVE_KIND, form: 'notice', summary: 's' }, content: [] } },
  ]
  const f = correctiveRuntime({ prior })
  await call(f, 'S-lead', 'os-optics-kit tolerance r')
  await call(f, 'S-lead', 'os-optics-kit dfx check p')
  assert.deepEqual(await step(f, 'S-lead'), [])
  assert.equal(f.starts.length + f.kitCalls.length, 0)
  // A strategy the lead recorded after its checkpoint (before the restart) is still its decision.
  const strategy = [
    { type: 'user/message', data: { source: { kind: CHECKPOINT_KIND, form: 'notice', summary: 's' }, content: [] } },
    { type: 'tool/call', data: { name: 'bash', callId: 'c1', arguments: { command: 'os-optics-kit team ledger add strategy "alone"' } } },
    { type: 'tool/result', surfaceOp: 'append', data: { message: { toolCallId: 'c1', isError: false, content: [{ type: 'text', text: '{}' }] } } },
  ]
  const g = correctiveRuntime({ prior: strategy })
  await call(g, 'S-lead', 'os-optics-kit tolerance r')
  assert.deepEqual(await step(g, 'S-lead'), [])
  assert.equal(g.starts.length + g.kitCalls.length, 0)
})

// ---- the reviewer's identity (lane A contract: an attested fresh staff helper of the lead's conversation)

test('a reviewer the host starts through the fresh provider is fresh, rooted at the lead, with its own preset', () => {
  const lead: HeaderLike = { id: 'S-lead', agentPreset: 'os-optics-lead', isSeeded: false }
  // Started with the `spawn` provider (recorded from subagent/start), like the subagent tool's children.
  const reviewer: HeaderLike = { id: 'S-rev', origin: 'subagent', parentSession: 'S-lead', agentPreset: STAFF_PRESET, isSeeded: false }
  assert.equal(contextOf(reviewer, 'spawn'), 'fresh')
  assert.equal(contextOf(reviewer, undefined), 'fresh', 'no provider recorded: the unseeded Session decides')
  const vars = identityVariables({ header: reviewer, root: rootSessionId(reviewer, id => (id === 'S-lead' ? lead : undefined)), provider: 'spawn' })
  assert.deepEqual(vars, {
    DSH_OSO_ROOT_SESSION_ID: 'S-lead', DSH_OSO_PRESET: STAFF_PRESET, DSH_OSO_PARENT_SESSION_ID: 'S-lead', DSH_OSO_CONTEXT: 'fresh',
  })
})

test('a Kit command the host runs for the lead carries exactly the lead\'s identity, never an inherited one', () => {
  const env = hostCallEnv({ PATH: '/bin', DSH_SESSION_ID: 'S-host', DSH_OSO_PRESET: 'stale', DSH_OSO_AGENT_NAME: 'stale', DSH_HOME: '/h' },
    { header: { id: 'S-lead', agentPreset: 'os-optics-lead' }, root: 'S-lead', preset: 'os-optics-lead', reviewExpected: true })
  assert.deepEqual(env, {
    PATH: '/bin', DSH_HOME: '/h', DSH_SESSION_ID: 'S-lead', DSH_OSO_ROOT_SESSION_ID: 'S-lead', DSH_OSO_PRESET: 'os-optics-lead',
    DSH_OSO_CONTEXT: 'root', DSH_OSO_REVIEW_EXPECTED: '1',
  })
})

test('help counts only what this conversation opened; the requirement remembers who recorded it', () => {
  const event = (body: Record<string, unknown>, root?: string) => JSON.stringify({
    schema: 'os-optics-kit.team.event', schema_version: 1, ...body, ...(root === undefined ? {} : { actor: { session: `${root}-s`, root } }),
  })
  const facts = journalFacts([
    event({ type: 'ledger', id: 'L1', kind: 'requirement', text: 'x' }, 'conv-1'),
    event({ type: 'review', action: 'start', id: 'R1', kind: 'optical' }, 'conv-1'),
    event({ type: 'task', action: 'open', name: 't1' }, 'conv-1'),
    event({ type: 'review', action: 'start', id: 'R2', kind: 'optical' }),
    event({ type: 'ledger', id: 'L2', kind: 'requirement', text: 'later' }, 'conv-2'),
  ].join('\n'))
  assert.equal(ownKitHelp(facts, 'conv-1'), 2)
  assert.equal(ownKitHelp(facts, 'conv-2'), 0, "another conversation's review and task, or an unattested one, are not its help")
  assert.deepEqual(facts.requirement, { root: 'conv-1' })
  // Without an attested root the session id stands for the conversation.
  const bare = journalFacts(JSON.stringify({ schema: 'os-optics-kit.team.event', schema_version: 1, type: 'review', action: 'start', id: 'R1', kind: 'optical', actor: { session: 'conv-3' } }))
  assert.equal(ownKitHelp(bare, 'conv-3'), 1)
})

test("a review focused on this conversation's request quotes it verbatim within the Kit's 2000-character limit", () => {
  const short = conversationFocus('Design a 4x expander at 1064 nm.', 'conv-2')
  assert.ok(short.endsWith('\n\nDesign a 4x expander at 1064 nm.'))
  assert.match(short, /quoted verbatim by OS Optics/)
  const long = conversationFocus('y'.repeat(5000), 'conv-2')
  assert.equal(long.length, 2000)
  assert.match(long, /\[cut here; the full message is the first message of conversation conv-2\]$/)
})

// ---- launching the Kit: the packaged app's own Kit (os-optics-agent bundle layout), else PATH

/** The stand-ins are `/bin/sh` scripts and POSIX modes decide what runs: those tests need a POSIX host. */
const POSIX_HOST = { skip: process.platform === 'win32' ? 'the Kit stand-ins are POSIX shell scripts' : false }

/** A fresh folder whose path has spaces, parentheses and Unicode, as an extracted "OS Optics 光学 (1)" archive. */
function hardFolder(): string {
  const parent = mkdtempSync(join(tmpdir(), 'oso-launch-'))
  return join(parent, 'OS Optics 光学 (1)')
}

test('packaged Windows app: the bundle Python with the .cmd wrapper\'s flags, never the .cmd or a global Kit', async () => {
  const root = packagedRoot(hardFolder(), 'win32')
  const global = plantGlobalKit(join(dirname(root), 'global bin'), 'os-optics-kit.exe')
  const env = { OS_OPTICS_ROOT: root, PATH: `${join(root, 'bin')};${dirname(global)}`, PATHEXT: '.COM;.EXE;.BAT;.CMD' }
  const python = join(root, 'runtime', 'python', 'python.exe')
  const resolved = await resolveKitCommand({ env, platform: 'win32' })
  assert.ok(!('missing' in resolved), JSON.stringify(resolved))
  assert.equal(resolved.file, python)
  assert.deepEqual(resolved.args, ['-s', '-P', '-m', 'os_optics_kit'])
  assert.deepEqual(resolved.args, PACKAGED_KIT_PREFIX)
  assert.equal(resolved.via, 'packaged')
  assert.equal(resolved.root, root)
  // Windows reads variable names in any spelling.
  const spelled = await resolveKitCommand({ env: { Os_Optics_Root: root, Path: dirname(global) }, platform: 'win32' })
  assert.equal('missing' in spelled ? undefined : spelled.file, python)
  // The same environment as the wrapper gives it: no PYTHONHOME or PYTHONPATH in any spelling, data defaults when
  // missing, the launcher's own values kept.
  const given = { PYTHONHOME: 'C:\\other', PythonPath: 'C:\\other\\lib', MPLBACKEND: 'QtAgg', DSH_SESSION_ID: 'S-lead',
                  OS_OPTICS_DATA: join(root, 'user data') }
  const withData = await resolveKitCommand({ env: { ...env, ...given }, platform: 'win32' })
  assert.ok(!('missing' in withData))
  const kitEnv = kitProcessEnv(given, withData, 'win32')
  assert.deepEqual(kitEnv, {
    MPLBACKEND: 'QtAgg', DSH_SESSION_ID: 'S-lead', OS_OPTICS_DATA: join(root, 'user data'), PYTHONNOUSERSITE: '1',
    OPENSCI_CATALOG_DIR: join(root, 'user data', 'opensci', 'catalog'), OPENSCI_CATALOG_CHECK_INTERVAL: '0',
    MPLCONFIGDIR: join(root, 'user data', 'mpl'), OS_OPTICS_USER_SKILLS: join(root, 'user data', 'dsh', 'skills'),
    OS_OPTICS_USER_SETTINGS: join(root, 'user data', 'oso', 'settings.json'),
  })
  assert.equal(kitProcessEnv({}, resolved, 'win32').MPLCONFIGDIR, join(root, 'data', 'mpl'), 'the folder\'s data by default')
})

test('packaged app without its Kit: the missing packaged file is named, and no other Kit on PATH is used', POSIX_HOST, async () => {
  const root = packagedRoot(hardFolder(), 'win32', { python: false })
  const global = plantGlobalKit(join(dirname(root), 'global'), 'os-optics-kit.exe')
  const resolved = await resolveKitCommand({ env: { OS_OPTICS_ROOT: root, PATH: dirname(global) }, platform: 'win32' })
  const python = join(root, 'runtime', 'python', 'python.exe')
  assert.deepEqual(resolved, { missing: 'packaged', file: python, root })
  const reason = limitReason({ code: 'KIT_NOT_FOUND', packaged: python })
  assert.ok(reason.includes(python), reason)
  assert.match(reason, /packaged with this app is missing/)
  assert.match(reason, /does not fall back to another installation on PATH/)
  assert.doesNotMatch(reason, /is not on the host's PATH/)
  // POSIX: the bundle's wrapper must be there and executable.
  const posix = packagedRoot(hardFolder(), 'posix')
  const wrapper = join(posix, 'bin', 'os-optics-kit')
  const other = plantGlobalKit(join(dirname(posix), 'usr bin'), 'os-optics-kit')
  chmodSync(wrapper, 0o644)
  assert.deepEqual(await resolveKitCommand({ env: { OS_OPTICS_ROOT: posix, PATH: dirname(other) }, platform: 'linux' }),
    { missing: 'packaged', file: wrapper, root: posix })
  rmSync(wrapper)
  assert.deepEqual(await resolveKitCommand({ env: { OS_OPTICS_ROOT: posix, PATH: dirname(other) }, platform: 'linux' }),
    { missing: 'packaged', file: wrapper, root: posix })
})

test('packaged POSIX app: the bundle\'s own wrapper, unchanged environment, never a Kit on PATH', POSIX_HOST, async () => {
  const root = packagedRoot(hardFolder(), 'posix')
  const other = plantGlobalKit(join(dirname(root), 'usr bin'), 'os-optics-kit')
  const resolved = await resolveKitCommand({ env: { OS_OPTICS_ROOT: root, PATH: `${dirname(other)}:${join(root, 'bin')}` }, platform: 'linux' })
  assert.deepEqual(resolved, { file: join(root, 'bin', 'os-optics-kit'), args: [], via: 'packaged', root, unsetEnv: [], setEnv: {}, defaultEnv: {} })
  assert.ok(!('missing' in resolved))
  assert.deepEqual(kitProcessEnv({ PYTHONPATH: '/x', A: 'b' }, resolved, 'linux'), { PYTHONPATH: '/x', A: 'b' }, 'the wrapper clears it itself')
})

test('standalone Harness (no OS_OPTICS_ROOT): the Kit on PATH as before; on Windows only an .exe or .com, never .cmd/.bat', POSIX_HOST, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'oso-standalone-'))
  const posix = plantGlobalKit(join(dir, 'posix bin'), 'os-optics-kit')
  for (const env of [{ PATH: `/nonexistent:${dirname(posix)}` }, { PATH: dirname(posix), OS_OPTICS_ROOT: '' }]) {
    assert.deepEqual(await resolveKitCommand({ env, platform: 'linux' }),
      { file: posix, args: [], via: 'path', unsetEnv: [], setEnv: {}, defaultEnv: {} })
  }
  assert.deepEqual(await resolveKitCommand({ env: { PATH: '/nonexistent-oso' }, platform: 'linux' }), { missing: 'path', path: '/nonexistent-oso' })
  // Windows: a folder with only the .cmd and .bat wrappers holds no Kit the host may start; an .exe later on PATH does.
  const wrappers = join(dir, 'OS Optics (1)', 'bin')
  mkdirSync(wrappers, { recursive: true })
  for (const name of ['os-optics-kit.cmd', 'os-optics-kit.bat']) writeFileSync(join(wrappers, name), '@echo off\r\n', { mode: 0o755 })
  const pathExt = '.COM;.EXE;.BAT;.CMD;.VBS;.JS'
  assert.deepEqual(await resolveKitCommand({ env: { Path: wrappers, PATHEXT: pathExt }, platform: 'win32' }), { missing: 'path', path: wrappers })
  // (PATHEXT spells the endings in capitals; Windows matches file names in any case, Linux does not.)
  const exe = plantGlobalKit(join(dir, 'Kit'), 'os-optics-kit.EXE')
  const found = await resolveKitCommand({ env: { Path: `${wrappers};${dirname(exe)}`, PATHEXT: pathExt }, platform: 'win32' })
  assert.deepEqual(found, { file: exe, args: [], via: 'path', unsetEnv: [], setEnv: {}, defaultEnv: {} })
  assert.equal(await findOnPath('os-optics-kit', wrappers, 'win32', pathExt), undefined)
})

test('packaged Windows launch, executed: the observer\'s corrective review reaches the bundle Python with argv byte-identical', POSIX_HOST, async () => {
  // The real launch path (resolveKitCommand, kitProcessEnv, runKitProcess through execFile without a shell) with the
  // Windows layout forced; the stand-in python.exe records what it got and answers through the Kit shim.
  const root = packagedRoot(hardFolder(), 'win32')
  const global = plantGlobalKit(join(dirname(root), 'global bin'), 'os-optics-kit.exe')
  const env = {
    OS_OPTICS_ROOT: root, PATH: `${join(root, 'bin')};${dirname(global)}`, PATHEXT: '.COM;.EXE;.BAT;.CMD',
    PYTHONHOME: '/elsewhere/python', PythonPath: '/elsewhere/lib', DSH_SESSION_ID: 'S-stale', DSH_OSO_PRESET: 'stale',
    OS_OPTICS_DATA: join(root, 'data'), HOME: '/home/x',
  }
  const f = correctiveRuntime({ firstMessage: HARD_TEXT, options: { env, platform: 'win32', runKit: runKitProcess } })
  assert.deepEqual(await ignoreCheckpoint(f), [CORRECTIVE_KIND])
  assert.equal(f.starts.length, 1, 'the reviewer started: the Kit answered through the packaged Python')
  const log = readFileSync(join(f.workspace, '.oso-shim', 'packaged.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line))
  assert.deepEqual(log.map(entry => entry.argv), [
    [...PACKAGED_KIT_PREFIX, 'team', 'init', '--text', HARD_TEXT, '--source', FIRST_MESSAGE_SOURCE],
    [...PACKAGED_KIT_PREFIX, 'team', 'review', 'start', 'optical'],
  ])
  for (const entry of log) {
    assert.equal(realpathSync(entry.cwd), realpathSync(f.workspace))
    assert.equal(entry.env.DSH_SESSION_ID, 'S-lead')
    assert.equal(entry.env.DSH_OSO_ROOT_SESSION_ID, 'S-lead')
    assert.equal(entry.env.DSH_OSO_PRESET, 'os-optics-lead')
    assert.equal(entry.env.DSH_OSO_CONTEXT, 'root')
    assert.equal(entry.env.OS_OPTICS_ROOT, root)
    assert.equal(entry.env.PYTHONNOUSERSITE, '1')
    assert.equal(entry.env.MPLCONFIGDIR, join(root, 'data', 'mpl'))
    for (const name of Object.keys(entry.env)) assert.doesNotMatch(name, /^PYTHON(HOME|PATH)$/i)
  }
  // The Kit shim got the same text after the prefix, and the global Kit never ran.
  const shim = readFileSync(join(f.workspace, '.oso-shim', 'kit.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line))
  assert.deepEqual(shim[0].argv, ['team', 'init', '--text', HARD_TEXT, '--source', FIRST_MESSAGE_SOURCE])
  assert.equal(existsSync(join(f.workspace, '.oso-shim', 'global-kit-ran')), false)

  // A workspace whose requirement another conversation recorded: the --focus quoting this request arrives verbatim.
  const g = correctiveRuntime({ firstMessage: HARD_TEXT, options: { env, platform: 'win32', runKit: runKitProcess } })
  mkdirSync(join(g.workspace, '.os-optics', 'team'), { recursive: true })
  writeFileSync(join(g.workspace, '.os-optics', 'team', 'journal.jsonl'), JSON.stringify({
    schema: 'os-optics-kit.team.event', schema_version: 1, type: 'ledger', id: 'L1', kind: 'requirement', text: 'other',
    actor: { session: 'S-other', root: 'S-other' },
  }) + '\n')
  assert.deepEqual(await ignoreCheckpoint(g), [CORRECTIVE_KIND])
  const focused = readFileSync(join(g.workspace, '.oso-shim', 'packaged.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line))
  assert.deepEqual(focused.map(entry => entry.argv), [
    [...PACKAGED_KIT_PREFIX, 'team', 'review', 'start', 'optical', '--focus', conversationFocus(HARD_TEXT, 'S-lead')],
  ])
  assert.ok(focused[0].argv.at(-1).endsWith(HARD_TEXT))
  assert.equal(existsSync(join(g.workspace, '.oso-shim', 'global-kit-ran')), false)
})

test('runtime: a packaged app whose Kit is missing names the packaged file in the notice and runs nothing', async () => {
  const root = packagedRoot(hardFolder(), 'win32', { python: false })
  const global = plantGlobalKit(join(dirname(root), 'global bin'), 'os-optics-kit.exe')
  const f = correctiveRuntime({ options: { env: { OS_OPTICS_ROOT: root, PATH: dirname(global) }, platform: 'win32', runKit: runKitProcess } })
  await call(f, 'S-lead', 'os-optics-kit node commit --branch a')
  await call(f, 'S-lead', 'os-optics-kit node commit --branch b')
  await step(f, 'S-lead')
  await call(f, 'S-lead', 'os-optics-kit optimize s')
  const notice = await step(f, 'S-lead') as unknown as { source: { kind: string }; content: { text: string }[] }[]
  assert.deepEqual(notice.map(m => m.source.kind), [CORRECTIVE_KIND])
  const text = notice[0]!.content[0]!.text
  assert.ok(text.includes(join(root, 'runtime', 'python', 'python.exe')), text)
  assert.doesNotMatch(text, /not on the host's PATH/)
  assert.equal(f.starts.length, 0)
  assert.equal(existsSync(join(f.workspace, '.oso-shim')), false, 'nothing ran')
})
