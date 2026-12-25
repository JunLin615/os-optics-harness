/**
 * How a conversation's work ended (src/run-outcome.ts) and the run status shown for it (src/client/run-status.ts), over
 * synthetic Session logs (Harness #38). The same folds over the real runtime's logs: test/integration/run-outcome.test.ts.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runOutcomeProjection as projection, type RunOutcomeState } from '../../src/run-outcome.ts'
import { HIDDEN, type DesignStopView } from '../../src/client/design-stop.ts'
import { conversationRunStatus, sessionRunStatus, type SessionFacts } from '../../src/client/run-status.ts'

/** One turn: who woke it (undefined: no message was read), and how it ended (undefined: still open). */
const turn = (source: string | undefined, end: string | undefined) => [
  { type: 'turn/start', data: { turn: 1 } },
  ...(source === undefined ? [] : [{ type: 'step/start' }, { type: 'user/message', data: { source: { kind: source } } }, { type: 'user/message', data: { source: { kind: 'runtime-context' } } }]),
  ...(end === undefined ? [] : [{ type: 'turn/end', data: { turn: 1, reason: { kind: end } } }]),
]
const fold = (turns: readonly (readonly [string | undefined, string | undefined])[], header: { origin?: string } = {}): RunOutcomeState =>
  turns.flatMap(([source, end]) => turn(source, end)).reduce<RunOutcomeState>((state, event) => projection.apply(state, event), projection.init(header))
const outcome = (...turns: (readonly [string | undefined, string | undefined])[]) => projection.wire.view(fold(turns))

test('the ending of the user\'s turn is the outcome: completed, stopped and failed stay apart', () => {
  assert.equal(outcome(), null)
  assert.equal(outcome(['user', undefined]), null)
  assert.equal(outcome(['user', 'completed']), 'completed')
  assert.equal(outcome(['user', 'max-tokens']), 'completed')
  assert.equal(outcome(['user', 'aborted']), 'stopped')
  assert.equal(outcome(['user', 'interrupted']), 'stopped')
  assert.equal(outcome(['user', 'forked']), 'stopped')
  assert.equal(outcome(['user', 'error']), 'failed')
  assert.equal(outcome([undefined, 'aborted']), 'stopped', 'stopped before the message was read')
  assert.equal(outcome(['user', 'completed'], ['user', 'aborted']), 'stopped')
  assert.equal(outcome(['user', 'completed'], ['user', 'something-new']), 'completed', 'an ending this version does not know changes nothing')
})

test('a later turn nobody asked for never completes stopped or failed work', () => {
  for (const [end, kept] of [['aborted', 'stopped'], ['interrupted', 'stopped'], ['error', 'failed']] as const) {
    for (const source of ['subagent-settled', 'agent-message', 'tool-jobs', 'os-optics-team', undefined]) {
      assert.equal(outcome(['user', end], [source, 'completed']), kept, `${end}, then ${source}`)
      assert.equal(outcome(['user', end], [source, 'completed'], [source, 'completed']), kept)
    }
    assert.equal(outcome(['user', end], [undefined, 'blocked']), kept)
    for (const source of ['user', 'user-question-reply', 'retry', 'schedule', 'goal']) assert.equal(outcome(['user', end], [source, 'completed']), 'completed', `${end}, then ${source}`)
  }
  assert.equal(outcome(['user', 'aborted'], ['subagent-settled', 'error']), 'failed')
  assert.equal(outcome(['user', 'completed'], ['subagent-settled', 'completed']), 'completed')
  assert.equal(outcome(['user', 'completed'], ['subagent-settled', 'aborted']), 'stopped')
})

test('a held turn did nothing: it changes no outcome, and alone it is no completion', () => {
  assert.equal(outcome(['user', 'completed'], [undefined, 'blocked']), 'completed')
  assert.equal(outcome([undefined, 'blocked']), 'stopped')
})

test('in a helper its lead\'s message is the request', () => {
  const turns = [['agent-message', 'aborted'], ['agent-message', 'completed']] as const
  assert.equal(fold(turns, { origin: 'subagent' }).outcome, 'completed')
  assert.equal(fold(turns).outcome, 'stopped')
})

test('a stored state gives the same outcome as the whole log, and a damaged one is refused', () => {
  const before = fold([['user', 'aborted'], ['subagent-settled', undefined]])
  const stored = projection.stateSchema.parse(JSON.parse(JSON.stringify(before)))
  assert.deepEqual(stored, before)
  assert.equal(projection.apply(stored, { type: 'turn/end', data: { reason: { kind: 'completed' } } }).outcome, 'stopped')
  for (const bad of [null, {}, { ...before, outcome: 'done' }, { ...before, helper: 1 }]) assert.throws(() => projection.stateSchema.parse(bad), TypeError)
  assert.throws(() => projection.wire.viewSchema.parse(undefined), TypeError)
})

test('events that change nothing keep the state\'s identity, so nothing is sent', () => {
  const state = fold([['user', 'completed']])
  for (const event of [{ type: 'assistant/message', data: {} }, { type: 'step/end' }, { type: 'user/message', data: { source: { kind: 'user' } } }]) {
    assert.equal(projection.apply(state, event), state, event.type)
  }
})

const idle: SessionFacts = { needsInput: false, running: false, error: false, used: true, outcome: 'completed' }
test('the run status: idle work reads as it ended, never finished without a completed outcome', () => {
  const status = (facts: Partial<SessionFacts>) => sessionRunStatus({ ...idle, ...facts })
  assert.equal(sessionRunStatus(undefined), 'no-session')
  assert.equal(status({}), 'finished')
  assert.equal(status({ outcome: 'stopped' }), 'stopped')
  assert.equal(status({ outcome: 'failed' }), 'failed')
  assert.equal(status({ outcome: null }), 'ready')
  assert.equal(status({ outcome: undefined }), 'ready')
  assert.equal(status({ error: true, outcome: null }), 'failed')
  assert.equal(status({ used: false, outcome: null }), 'ready')
  assert.equal(status({ running: true, outcome: 'stopped' }), 'running')
  assert.equal(status({ running: true, needsInput: true }), 'needs-input')
})

test('the conversation runs while its helpers work, and is stopped after a whole stop', () => {
  const team = (over = {}): DesignStopView => (
    { state: 'working', rootSessionId: 'r', rootRunning: false, activeCount: 2, names: [], busy: false, notStopped: 0, error: false, ...over })
  const [working, stopped] = [team(), { state: 'stopped', rootSessionId: 'r', stoppedHelpers: 2 } as const]
  for (const lead of ['finished', 'stopped', 'ready'] as const) {
    assert.equal(conversationRunStatus(lead, working), 'running')
    assert.equal(conversationRunStatus(lead, stopped), 'stopped')
    assert.equal(conversationRunStatus(lead, HIDDEN), lead)
    // It waits when every helper waits for the model, and nothing else runs.
    assert.equal(conversationRunStatus(lead, team({ waitingCount: 2 })), 'waiting')
    for (const over of [{ waitingCount: 1 }, { waitingCount: 2, commands: 1 }]) assert.equal(conversationRunStatus(lead, team(over)), 'running')
  }
  for (const lead of ['running', 'needs-input', 'failed', 'no-session'] as const) {
    assert.equal(conversationRunStatus(lead, working), lead)
    assert.equal(conversationRunStatus(lead, team({ waitingCount: 2 })), lead)
    assert.equal(conversationRunStatus(lead, stopped), lead)
  }
})
