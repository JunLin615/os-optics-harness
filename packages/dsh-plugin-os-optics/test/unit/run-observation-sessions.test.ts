/** Session log events as observations: what is taken, what is left out, and what a replay of the log gives. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ObservationRecord, ObservedEvent, StreamRecord } from '../../src/run-observation/contract.ts'
import { createObserver } from '../../src/run-observation/observer.ts'
import { CONTROL, apply, type ObservationHost } from '../../src/run-observation/plugin.ts'
import { readRun, replayReport } from '../../src/run-observation/replay.ts'
import { connectSessions, observeStored, sessionSource, type SessionEvent, type SessionHeader, type SessionHost } from '../../src/run-observation/session-source.ts'
import { RUN, boundary, event } from '../support/observed-run.ts'

const START = Date.parse('2026-01-01T00:00:00.000Z')
const LEAD: SessionHeader = { id: 'session-lead', agentPreset: 'os-optics-lead' }

/** A log in which each entry is one millisecond later than the one before. */
function log(entries: readonly (readonly [string, unknown] | readonly [string, unknown, unknown])[], from = START): SessionEvent[] {
  return entries.map(([type, data, surfaceOp], seq) => ({ type, seq, time: from + seq, data, ...surfaceOp ? { surfaceOp } : {} }))
}
const answer = (content: unknown[], extra: Record<string, unknown> = {}) => ['assistant/message', { turn: 1, step: 1, message: { id: 'm1', content,
  source: { provider: 'mock', model: 'org/mock-model:1' } }, usage: { inputTokens: 5, outputTokens: 7 }, stream: [], ...extra }] as const
const call = (id: string, name: string, args: unknown) => ['tool/call', { turn: 1, step: 1, callId: id, name, arguments: JSON.stringify(args) }] as const
const result = (id: string, text: string, error?: Record<string, unknown>) =>
  ['tool/result', { turn: 1, step: 1, message: { toolCallId: id, content: [{ type: 'text', text }], isError: error !== undefined }, ...error ? { error } : {} }] as const
const user = (text: string, kind = 'user') => ['user/message', { id: `u-${kind}`, content: [{ type: 'text', text }], source: { kind } }] as const

function observed(sessions: { header: SessionHeader; events: readonly SessionEvent[] }[], signals = true) {
  const records: StreamRecord[] = []
  const observer = createObserver({ runId: RUN, sources: [sessionSource({ signals })], record: record => { records.push(record) } })
  observeStored(observer, sessions, { startedMs: START, signals })
  const events = records.filter((record): record is ObservationRecord => record.type === 'event')
  return { observer, records, events, of: (action: string) => events.filter(item => item.action === action) }
}

test('a refused question is a request with a host reply, recorded before the refusal', () => {
  const { of, events, observer } = observed([{ header: LEAD, events: log([
    ['turn/start', { turn: 1 }], user('Design a lens.'), ['step/start', { turn: 1, step: 1 }],
    answer([{ type: 'reasoning', text: 'hidden chain' }, { type: 'tool-call' }]),
    call('c1', 'ask_user_question', { questions: [{ question: 'Which glass?', options: [{ label: 'A' }, { label: 'B' }] }, { question: 'Which mount?' }] }),
    result('c1', 'No user in this run.', { name: 'OsOpticsAutonomousMode', code: 'USER_INPUT_UNAVAILABLE' }),
    ['step/start', { turn: 1, step: 2 }], answer([{ type: 'text', text: 'Continuing.' }]), ['turn/end', { turn: 1, reason: { kind: 'completed' } }],
  ]) }])
  const signals = of('signal')
  assert.deepEqual(signals.map(item => [item.args.kind, item.args.sender ?? null]), [['request', null], ['request', null], ['reply', 'host'], ['reply', 'host']])
  assert.match(String(signals[0]!.args.text), /^Which glass\?\n- A\n- B$/)
  assert.notEqual(signals[0]!.args.transmission, signals[1]!.args.transmission)
  assert.ok(events.indexOf(signals[1]!) < events.findIndex(item => item.action === 'tool-result'))
  assert.equal(of('tool-result')[0]!.args.denied, true)
  // The host attests the question. Its cause names the agent that asked.
  assert.equal(signals[0]!.role, 'host')
  assert.deepEqual([signals[0]!.causes, of('tool-call')[0]!.role], [[of('tool-call')[0]!.source_id], 'lead'])
  // Work went on, and a finished turn is no proof that the run stopped.
  assert.equal(of('step-start').length, 2)
  assert.deepEqual([observer.report().status, observer.report().first_stop], ['unknown', null])
  assert.ok(!JSON.stringify(events).includes('hidden chain'))
  assert.equal(of('model-response')[0]!.args.withheld_blocks, 1)
  assert.equal(of('model-response')[0]!.args.model, 'org/mock-model:1')
})

test('a later input is never taken for a person, and a host continuation is a signal of its own', () => {
  const { of } = observed([{ header: LEAD, events: log([
    ['turn/start', { turn: 1 }], user('Design a lens.'), ['turn/end', { turn: 1, reason: { kind: 'completed' } }],
    ['turn/start', { turn: 2 }], user('Continue.'), ['turn/start', { turn: 3 }], user('Check the review.', 'os-optics-team-checkpoint'),
  ]) }])
  assert.deepEqual(of('message').map(item => item.args.attribution), ['assignment', 'unattributed', null])
  assert.deepEqual(of('signal').map(item => item.args.kind), ['automatic-continuation'])
  assert.equal(of('signal').some(item => item.args.sender === 'human'), false)
})

test('a finished answer that the host continues in the same turn is a continuation, a notice during work is none', () => {
  const steered = (content: unknown[]) => observed([{ header: LEAD, events: log([['turn/start', { turn: 1 }], user('Design a lens.'), ['step/start', { turn: 1, step: 1 }],
    answer(content), ['step/start', { turn: 1, step: 2 }], user('State what nobody reviewed.', 'os-optics-delivery-review'), answer([{ type: 'text', text: 'Added.' }])]) }])
  assert.equal(steered([{ type: 'text', text: 'Done.' }]).observer.report().interventions.automatic_continuations, 1)
  assert.equal(steered([{ type: 'tool-call' }]).observer.report().interventions.automatic_continuations, 0)
})

test('an answered question and input to a helper stay visible as unattributed', () => {
  const answered = observed([{ header: LEAD, events: log([['turn/start', { turn: 1 }], user('Design a lens.'), call('c1', 'ask_user_question', { questions: [{ question: 'Which glass?' }] }),
    result('c1', '{"answers":["Crown"]}')]) }])
  const { interventions } = answered.observer.report()
  assert.deepEqual([interventions.requests, interventions.human_replies, interventions.host_replies, interventions.unattributed_inputs], [1, 0, 0, 1])
  const helper = observed([{ header: { id: 'child', parentSession: 'session-lead', origin: 'subagent' }, events: log([['turn/start', { turn: 1 }], user('Read the facts.', 'agent-message'),
    ['turn/start', { turn: 2 }], user('Use my design instead.')]) }])
  assert.deepEqual(helper.of('message').map(item => item.args.attribution), [null, 'unattributed'])
})

test('finished nested calls are no cause, long ids stay apart and a clock step is a gap', () => {
  const { of } = observed([{ header: LEAD, events: log([['turn/start', { turn: 1 }], call('p', 'run_code', {}),
    ['tool/ptc-dispatch-start', { subCallId: 'n', parentCallId: 'p', name: 'subagent', arguments: {} }], ['tool/ptc-dispatch', { subCallId: 'n', isError: false, content: [] }],
    result('p', 'ok'), call('d', 'subagent', {}), ['subagent/catalog', { childId: 'child-b' }]]) }])
  assert.deepEqual(of('child-registered')[0]!.causes, [of('tool-call').at(-1)!.source_id])
  const long = 'x'.repeat(100)
  const two = observed(['a', 'b'].map(end => ({ header: { id: long + end }, events: log([['turn/start', { turn: 1 }]]) })))
  assert.deepEqual([two.of('turn-start').length, two.observer.report().status], [2, 'unknown'])
  const events = log([['turn/start', { turn: 1 }], call('c1', 'ask_user_question', { questions: [{ question: 'Lost?' }] })])
  const back = observed([{ header: LEAD, events: [events[0]!, { ...events[1]!, time: START - 1 }] }])
  assert.deepEqual(back.observer.report().coverage.problems.map(item => item.code), ['TIME_INVALID'])
})

test('retry, queue, compression, child and artifact records keep identity without private content', () => {
  const { of, observer } = observed([{ header: LEAD, events: log([
    ['turn/start', { turn: 1 }], user('Design a lens.'), ['step/start', { turn: 1, step: 1 }],
    ['request/header', { header: { config: { provider: 'mock', model: 'm-1' }, system: 'secret system prompt' }, reason: 'initial' }],
    ['llm/retry', { turn: 1, step: 1, retryId: 'r1', retry: 1, maxRetries: 2, delayMs: 5, failure: { code: 'overloaded', status: 529 } }],
    ['llm/retry-started', { turn: 1, step: 1, retryId: 'r1', retry: 1 }],
    answer([{ type: 'tool-call' }]), call('c1', 'subagent', { prompt: 'Read the facts.' }), ['subagent/catalog', { childId: 'child-1', mode: 'fresh', name: 'second' }],
    ['agent/inbox/spliced', { target: 'step', inserted: [{ id: 'u-late' }], removedCount: 0 }],
    ['request/context', { provider: 'mock', model: 'fixture', contextWindow: 128000 }],
    ['compaction/end', { turn: 1, compactionId: 'k1', shadowedSeqs: [1, 2], shadowedTokenCount: 900 }],
    ['user/message', { id: 'u-late', content: [{ type: 'text', text: 'A finding.' }], source: { kind: 'subagent', senderSessionId: 'child-1' } }],
    ['deliverables/presented', { callId: 'c1', files: [{ path: 'report.md' }] }],
  ]) }], false)
  assert.equal(of('model-retry')[0]!.args.http_status, 529)
  assert.equal(of('model-response')[0]!.args.requested_model, 'm-1')
  assert.deepEqual(of('child-registered')[0]!.causes, [of('tool-call')[0]!.source_id])
  assert.equal(of('compaction')[0]!.args.replaced_events, 2)
  assert.deepEqual(of('compaction')[0]!.args.shadowed_seqs, [1, 2])
  assert.equal(of('model-context')[0]!.args.context_window, 128000)
  // Queued at one instant, delivered at another. Neither is measured by a replay.
  const late = of('message').at(-1)!
  assert.ok(late.times.generated_us! < late.times.delivered_us!)
  assert.equal(late.times.observed_us, null)
  assert.equal(of('artifact')[0]!.args.sha256, null)
  assert.deepEqual(observer.report().artifact_refs, [])
  assert.ok(!JSON.stringify([...observer.state.records.values()]).includes('secret system prompt'))
})

test('setup before the start, inherited history and lost events are told apart', () => {
  const setup = observed([{ header: LEAD, events: log([['session/start', {}], user('Design a lens.'), ['turn/start', { turn: 1 }]], START - 2) }])
  assert.equal(setup.of('session')[0]!.args.before_start, 2)
  assert.deepEqual(setup.events.map(item => item.action), ['session', 'turn-start'])
  const fork = observed([{ header: { id: 'fork', parentSession: 'session-lead' }, events: log([call('c0', 'ask_user_question', { questions: [{ question: 'Copied?' }] }),
    ['session/end-seed', { inherited: true }], ['turn/start', { turn: 1 }]]) }])
  assert.equal(fork.of('signal').length, 0)
  const events = log([['turn/start', { turn: 1 }], user('Design a lens.'), ['turn/end', { turn: 1, reason: { kind: 'completed' } }]])
  const gap = observed([{ header: LEAD, events: [events[0]!, events[2]!] }])
  assert.deepEqual(gap.records.filter(item => item.type === 'gap').map(item => item.type === 'gap' && item.code), ['SEQUENCE_GAP'])
})

/** Stand-in for the runtime: records listeners, dispatches synchronously. */
function host(control = false) {
  const listeners = new Map<string, ((...args: any[]) => void)[]>()
  const cleanups: (() => void)[] = []
  const sinks: ((event: ObservedEvent) => unknown)[] = []
  const ctx = {
    on(name: string, listener: (...args: any[]) => void) { listeners.set(name, [...listeners.get(name) ?? [], listener]) },
    effect(setup: () => () => void) { cleanups.push(setup()) },
    inject(_names: readonly string[], callback: (scope: any) => void) {
      if (control) callback({ [CONTROL]: { observe: (sink: (event: ObservedEvent) => unknown) => sinks.push(sink) } })
    },
  }
  return { ctx: ctx as unknown as ObservationHost & SessionHost, emit: (name: string, ...args: unknown[]) => listeners.get(name)?.forEach(run => run(...args)),
    control: (item: ObservedEvent) => sinks.forEach(sink => sink(item)), dispose: () => cleanups.splice(0).forEach(run => run()) }
}

test('live notifications and the stored log give the same events, and a broken one stays inside', () => {
  const events = log([['turn/start', { turn: 1 }], user('Design a lens.'), ['step/start', { turn: 1, step: 1 }], answer([{ type: 'text', text: 'Done.' }]),
    ['turn/end', { turn: 1, reason: { kind: 'completed' } }]])
  const records: StreamRecord[] = []
  const observer = createObserver({ runId: RUN, sources: [sessionSource({ signals: true })], now: () => 5, record: record => { records.push(record) } })
  const { ctx, emit } = host()
  connectSessions(ctx, observer, { startedMs: START, signals: true, now: () => 5 })
  for (const item of events) emit('session/event', { header: LEAD }, item)
  const bare = (items: readonly StreamRecord[]) => items.flatMap(item => item.type === 'event' ? [{ ...item, times: { ...item.times, observed_us: null } }] : [])
  assert.deepEqual(bare(records), bare(observed([{ header: LEAD, events }]).records))
  // A resumed Session: the runtime publishes the new events only. The earlier ones are missing, and a fork's are its parent's.
  const later = log([['turn/start', { turn: 2 }], user('New task.')]).map(item => ({ ...item, seq: item.seq + 40 }))
  for (const item of later) emit('session/event', { header: { id: 'session-resumed' } }, item)
  for (const item of later) emit('session/event', { header: { id: 'session-fork', isSeeded: true, origin: 'subagent' } }, item)
  assert.deepEqual(observer.state.gaps.map(gap => gap.code), ['HISTORY_UNSEEN'])
  // Opened again for its next task, a helper's log gets one marker that nobody is told of. Any other missing event is a gap.
  const again = (seq: number, firstLiveSeq: number): void => emit('session/event', { header: { id: 'session-again' }, firstLiveSeq }, { type: 'step/end', seq, time: START, data: {} })
  again(0, 0)
  again(2, 1)
  again(3, 1)
  assert.equal(observer.state.gaps.length, 1)
  for (const [seq, first] of [[5, 1], [8, 6], [10, 8]] as const) again(seq, first)
  assert.deepEqual(observer.state.gaps.slice(1).map(gap => gap.code), ['SEQUENCE_GAP', 'SEQUENCE_GAP', 'SEQUENCE_GAP'])
  observer.state.gaps.length = 1
  // Read back from its log, the earlier run's task is not this run's.
  const old = log([['agent-preset/selected', { agentPreset: 'os-optics-commander' }], ['turn/start', { turn: 1 }], user('Earlier task.'),
    ['turn/end', { turn: 1, reason: { kind: 'completed' } }]], START - 100)
  const stored = observed([{ header: LEAD, events: [...old, ...later.map(item => ({ ...item, seq: item.seq - 36 }))] }])
  assert.deepEqual(stored.of('message').map(item => [item.role, item.args.attribution]), [['commander', 'assignment']])
  assert.doesNotThrow(() => emit('session/event', undefined, undefined))
  assert.ok(observer.state.gaps.some(gap => gap.code === 'SOURCE_FAILED'))
  assert.equal(observer.report().status, 'unknown')
})

test('the binding records a managed run on the controller clock and closes its file', t => {
  const root = mkdtempSync(join(tmpdir(), 'oso-binding-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const output = join(root, 'run.ndjson')
  const path = join(root, 'manifest.json')
  writeFileSync(path, JSON.stringify({ schema: 'os-optics.run.v1', run_id: RUN, budget_us: 1000 }))
  const { ctx, emit, control, dispose } = host(true)
  apply(ctx, { runId: RUN, output, manifest: path, control: true })
  // The assignment reaches the log before the controller's first event reaches the observer.
  for (const item of log([['session/start', {}], ['turn/start', { turn: 1 }], call('c1', 'ask_user_question', { questions: [{ question: 'Which glass?' }] })], START - 1)) {
    emit('session/event', { header: LEAD }, item)
  }
  control(event('run-start', { utc: new Date(START).toISOString(), coverage: { numerical: 'provider' } }, { at_us: 0, source_id: 'k1' }))
  control(event('signal', { kind: 'request', logical_id: 'q1', transmission: 't1', recipient: 'user', text: 'Which glass?' }, { source_id: 'k2' }))
  control(boundary({ returned: true, reason: 'completed' }, { source_id: 'k3' }, 'run-state'))
  dispose()
  const stream = readFileSync(output, 'utf8')
  const { header, records } = readRun(stream)
  assert.deepEqual([header.started_utc, header.budget_us], [new Date(START).toISOString(), 1000])
  const turn = records.find(item => item.type === 'event' && item.action === 'turn-start')
  assert.equal(turn?.type === 'event' && turn.at_us, 0)
  const report = replayReport(stream)
  // One question, although both sources saw it.
  assert.deepEqual([report.status, report.first_stop, report.interventions.requests, report.coverage.closed], ['settled', 'other_return', 1, true])
})

test('a missing controller or an unusable output is reported without disturbing the host', t => {
  const root = mkdtempSync(join(tmpdir(), 'oso-binding-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const output = join(root, 'run.ndjson')
  const absent = host()
  apply(absent.ctx, { runId: RUN, output, control: true })
  absent.dispose()
  const report = replayReport(readFileSync(output, 'utf8'))
  assert.deepEqual([report.status, report.coverage.problems.map(item => item.code)], ['unknown', ['SOURCE_ABSENT']])
  // Notifications are held for a controller, but not without limit.
  const many = join(root, 'many.ndjson')
  const crowded = host()
  apply(crowded.ctx, { runId: RUN, output: many, control: true })
  for (let seq = 0; seq <= 5_000; seq++) crowded.emit('session/event', { header: LEAD }, { type: 'step/end', seq, time: Date.now(), data: {} })
  assert.ok(readFileSync(many, 'utf8').includes('ORIGIN_UNKNOWN'))
  crowded.dispose()
  const said: string[] = []
  t.mock.method(process.stderr, 'write', (line: string) => { said.push(line); return true })
  const taken = host()
  assert.doesNotThrow(() => { apply(taken.ctx, { runId: RUN, output }); taken.emit('session/event', { header: LEAD }, log([['turn/start', {}]])[0]); taken.dispose() })
  assert.doesNotThrow(() => apply(host().ctx, { runId: RUN, output: 'relative.ndjson' }))
  assert.deepEqual(said.map(line => /unavailable: (\w+)/.exec(line)?.[1]), ['EEXIST', 'OUTPUT_INVALID'])
  assert.ok(said.every(line => !line.includes(root)))
})
