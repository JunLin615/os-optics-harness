import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  GUARD_REFUSAL_CODE, terminalOutcome, unattendedViolations, type AuditEvidence, type ChildTrace, type TraceRecord,
} from '../support/unattended-audit.ts'

const user = (text: string) => ({ role: 'user', content: [{ type: 'text', text }], source: { kind: 'user' } })

/** A clean unattended run, shaped like a real trace (recorded on 0.2.2-rc.5; same shapes observed on 0.3.0-rc.2). */
function cleanTrace(): TraceRecord[] {
  const records: Omit<TraceRecord, 'seq'>[] = [
    { type: 'permission/preset', data: { preset: 'workspace-write' } },
    { type: 'sandbox/mode', data: { mode: 'workspace-write' } },
    { type: 'approval/policy', data: { policy: 'ask' } },
    { type: 'agent/inbox/spliced', data: { target: 'next-turn', start: 0, inserted: [user('Design a beam expander.')] } },
    { type: 'turn/start', data: { turn: 1 } },
    { type: 'user/message', data: user('Design a beam expander.') },
    { type: 'tool/call', data: { turn: 1, step: 1, callId: 'c1', name: 'todo_write', arguments: '{}' } },
    { type: 'tool/result', data: { message: { toolCallId: 'c1', isError: false } } },
    { type: 'assistant/message', data: { content: [{ type: 'text', text: 'MOCK-FINAL' }] } },
    { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
  ]
  return [{ type: 'session', id: 'root' } as TraceRecord, ...records.map((r, seq) => ({ ...r, seq }) as TraceRecord)]
}

function evidence(overrides: Partial<AuditEvidence> = {}): AuditEvidence {
  const idle = { pendingInput: [], running: false, queue: [] }
  return {
    sessionId: 'root',
    trace: cleanTrace(),
    children: [],
    state: idle,
    wait: { reason: 'idle', state: idle },
    projections: { values: { plan: { active: false, pending: false }, conversationContinuation: null } },
    observedInteractions: [],
    inputsAfterSubmit: [],
    pages: 1,
    ...overrides,
  }
}

/** Insert records before the final `turn/end` (renumbering seq). */
function beforeEnd(trace: TraceRecord[], ...records: Omit<TraceRecord, 'seq'>[]): TraceRecord[] {
  const end = trace.findLastIndex(r => r.type === 'turn/end')
  const out = [...trace.slice(0, end), ...records as TraceRecord[], ...trace.slice(end)]
  return out.map((r, i) => (i === 0 ? r : { ...r, seq: i - 1 }))
}

const withEnd = (kind: string): TraceRecord[] => cleanTrace().map(r => (r.type === 'turn/end' ? { ...r, data: { turn: 1, reason: { kind } } } : r))
const joined = (e: AuditEvidence): string => unattendedViolations(e).join('\n')

test('a clean one-submission run has no violations and a delivered outcome', () => {
  assert.deepEqual(unattendedViolations(evidence()), [])
  assert.deepEqual(terminalOutcome(cleanTrace()), { outcome: 'delivered', kind: 'completed' })
})

test('every turn/end kind other than completed fails, and an unknown kind fails too', () => {
  const expected: Record<string, string> = {
    'error': 'failed', 'max-tokens': 'failed', aborted: 'interrupted', blocked: 'interrupted', interrupted: 'interrupted',
  }
  for (const [kind, cls] of Object.entries(expected)) {
    assert.equal(terminalOutcome(withEnd(kind)).outcome, cls, kind)
    assert.match(joined(evidence({ trace: withEnd(kind) })), new RegExp(`turn ended ${kind} \\(${cls}`), kind)
  }
  assert.equal(terminalOutcome(withEnd('paused')).outcome, 'unknown')
  assert.match(joined(evidence({ trace: withEnd('paused') })), /unknown turn\/end kind "paused"/)
  // `forked` only closes an inherited prefix; on the run's own turn it is not an outcome.
  assert.match(joined(evidence({ trace: withEnd('forked') })), /turn ended forked/)
})

test('a run left open (no turn/end, still running) is not terminal', () => {
  const trace = cleanTrace().filter(r => r.type !== 'turn/end')
  const running = { pendingInput: [], running: true }
  const v = joined(evidence({ trace, state: running, wait: { reason: 'timeout', state: running } }))
  assert.equal(terminalOutcome(trace).outcome, 'running')
  assert.match(v, /turn 1 has no turn\/end \(not terminal\)/)
  assert.match(v, /session\/state running is true/)
  assert.match(v, /session\/wait reason is "timeout"/)
})

test('a question asked from code (PTC sub-call) is caught, settled or not', () => {
  const nested = beforeEnd(cleanTrace(),
    { type: 'tool/call', data: { callId: 'c2', name: 'run_code', arguments: '{}' } },
    { type: 'tool/ptc-dispatch-start', data: { rootCallId: 'c2', parentCallId: 'c2', subCallId: 'c2:ptc:1', name: 'ask_user_question', arguments: {} } })
  const open = nested.filter(r => r.type !== 'turn/end')
  const v = joined(evidence({ trace: open }))
  assert.match(v, /interactive nested call ask_user_question \(tool\/ptc-dispatch-start\)/)
  assert.match(v, /nested call ask_user_question c2:ptc:1 never settled/)
  assert.match(v, /tool\/call run_code c2 never settled/)

  const settled = beforeEnd(nested,
    { type: 'tool/ptc-dispatch', data: { subCallId: 'c2:ptc:1', name: 'ask_user_question', isError: true, error: { code: 'ASK_ABORTED' } } },
    { type: 'tool/result', data: { message: { toolCallId: 'c2', isError: true } } })
  const w = unattendedViolations(evidence({ trace: settled }))
  assert.equal(w.filter(x => /interactive nested call ask_user_question/.test(x)).length, 2)
  assert.ok(!w.some(x => /never settled/.test(x)))
})

test('a question the Autonomous-mode guard refused asked no one, so it is not an intervention', () => {
  const guarded = { isError: true }
  const refusal = { name: 'OsOpticsAutonomousMode', code: GUARD_REFUSAL_CODE }
  const top = beforeEnd(cleanTrace(),
    { type: 'tool/call', data: { callId: 'c2', name: 'ask_user_question', arguments: '{}' } },
    { type: 'tool/result', data: { message: { toolCallId: 'c2', ...guarded }, error: refusal } })
  assert.deepEqual(unattendedViolations(evidence({ trace: top })), [])
  const nested = beforeEnd(cleanTrace(),
    { type: 'tool/call', data: { callId: 'c3', name: 'run_code', arguments: '{}' } },
    { type: 'tool/ptc-dispatch-start', data: { subCallId: 'c3:ptc:1', name: 'ask_user_question', arguments: {} } },
    { type: 'tool/ptc-dispatch', data: { subCallId: 'c3:ptc:1', name: 'ask_user_question', ...guarded, error: refusal } },
    { type: 'tool/result', data: { message: { toolCallId: 'c3', isError: false } } })
  assert.deepEqual(unattendedViolations(evidence({ trace: nested })), [])
  // Any other refusal, or a refusal of another call, still counts.
  const other = beforeEnd(cleanTrace(),
    { type: 'tool/call', data: { callId: 'c4', name: 'ask_user_question', arguments: '{}' } },
    { type: 'tool/result', data: { message: { toolCallId: 'c4', isError: true }, error: { code: 'ASK_ABORTED' } } },
    { type: 'tool/call', data: { callId: 'c5', name: 'exit_plan_mode', arguments: '{}' } },
    { type: 'tool/result', data: { message: { toolCallId: 'c5', isError: true }, error: refusal } })
  assert.equal(unattendedViolations(evidence({ trace: other })).filter(x => /interactive tool\/call/.test(x)).length, 2)
})

test('a question asked inside a child Session (subagent or workflow) is caught by the recursive scan', () => {
  const child: ChildTrace = {
    sessionId: 'child-1',
    parentSessionId: 'root',
    trace: [
      { type: 'session', id: 'child-1', parentSession: 'root', origin: 'subagent' } as TraceRecord,
      { type: 'approval/policy', seq: 0, data: { policy: 'never', source: 'delegation' } },
      { type: 'turn/start', seq: 1, data: { turn: 1 } },
      { type: 'user/message', seq: 2, data: { content: [], source: { kind: 'agent-message' } } },
      { type: 'tool/call', seq: 3, data: { callId: 'k1', name: 'ask_user_question' } },
      { type: 'tool/result', seq: 4, data: { message: { toolCallId: 'k1', isError: true } } },
      { type: 'turn/end', seq: 5, data: { turn: 1, reason: { kind: 'completed' } } },
    ],
  }
  const v = unattendedViolations(evidence({ children: [child] }))
  assert.deepEqual(v, ['child child-1 seq 3: interactive tool/call ask_user_question'])
})

test("a fork child's inherited prefix is not the run's own record", () => {
  const prefix = cleanTrace().slice(1).map(r => (r.type === 'turn/end' ? { ...r, data: { turn: 1, reason: { kind: 'forked' } } } : r))
  const child: ChildTrace = {
    sessionId: 'fork-1',
    parentSessionId: 'root',
    trace: [
      { type: 'session', id: 'fork-1', parentSession: 'root', origin: 'subagent', isSeeded: true } as TraceRecord,
      ...prefix,
      { type: 'session/end-seed', seq: 20, data: { inherited: true } },
      { type: 'agent/inbox/spliced', seq: 21, data: { target: 'next-turn', inserted: [user('fork brief')] } },
      { type: 'turn/start', seq: 22, data: { turn: 2 } },
      { type: 'user/message', seq: 23, data: user('fork brief') },
      // The runtime's own marker for a seeded log, written inside the child's turn.
      { type: 'request/header', seq: 24, data: { reason: 'resume' } },
      { type: 'turn/end', seq: 25, data: { turn: 2, reason: { kind: 'completed' } } },
    ],
  }
  assert.deepEqual(unattendedViolations(evidence({ children: [child] })), [])
  // Without the inherited-prefix closer, the parent's records would count as the child's own.
  const unseeded = { ...child, trace: child.trace.filter(r => r.type !== 'session/end-seed') }
  const v = joined(evidence({ children: [unseeded] }))
  assert.match(v, /child fork-1: 1 user message\(s\) after the child's brief/)
  assert.match(v, /turn ended forked/)
})

test('a background job that has not settled, or a queued notice, means the run is not finished', () => {
  const trace = beforeEnd(cleanTrace(), { type: 'job/registered', data: { jobId: 'j1' } })
  assert.match(joined(evidence({ trace })), /background job j1 never settled/)
  const settled = beforeEnd(trace, { type: 'job/settled', data: { jobId: 'j1' } })
  assert.deepEqual(unattendedViolations(evidence({ trace: settled })), [])
  const queued = { pendingInput: [], running: false, queue: [{ kind: 'notice' }] }
  assert.match(joined(evidence({ state: queued, wait: { reason: 'idle', state: queued } })), /session\/state queue is not empty/)
})

test("a child may have its brief from the parent, but a further user message into it fails", () => {
  const brief = { role: 'user', content: [{ type: 'text', text: 'child brief' }], source: { kind: 'user' } }
  const base: TraceRecord[] = [
    { type: 'session', id: 'child-2', parentSession: 'root', origin: 'subagent' } as TraceRecord,
    { type: 'agent/inbox/spliced', seq: 0, data: { target: 'next-turn', inserted: [brief] } },
    { type: 'turn/start', seq: 1, data: { turn: 1 } },
    { type: 'user/message', seq: 2, data: brief },
    { type: 'turn/end', seq: 3, data: { turn: 1, reason: { kind: 'completed' } } },
  ]
  assert.deepEqual(unattendedViolations(evidence({ children: [{ sessionId: 'child-2', parentSessionId: 'root', trace: base }] })), [])
  const nudged = [...base,
    { type: 'agent/inbox/spliced', seq: 4, data: { target: 'next-turn', inserted: [brief] } },
    { type: 'turn/start', seq: 5, data: { turn: 2 } },
    { type: 'user/message', seq: 6, data: brief },
    { type: 'turn/end', seq: 7, data: { turn: 2, reason: { kind: 'completed' } } }]
  const v = joined(evidence({ children: [{ sessionId: 'child-2', parentSessionId: 'root', trace: nudged }] }))
  assert.match(v, /child child-2: 1 user message\(s\) after the child's brief/)
})

test('permission, sandbox, approval-policy or model changes after the run starts fail; before it they are the baseline', () => {
  for (const [type, data] of [
    ['permission/preset', { preset: 'danger-full-access' }],
    ['sandbox/mode', { mode: 'danger-full-access' }],
    ['approval/policy', { policy: 'never' }],
    ['model/selection', { model: 'other' }],
  ] as const) {
    assert.match(joined(evidence({ trace: beforeEnd(cleanTrace(), { type, data }) })), new RegExp(`${type} changed during the run`), type)
  }
})

test('a /permission command mid-run fails on the command, the knobs and the human notice', () => {
  const trace = beforeEnd(cleanTrace(),
    { type: 'command/run', data: { commandId: 'x', name: 'permission', args: ' danger-full-access', source: { kind: 'user' } } },
    { type: 'permission/preset', data: { preset: 'danger-full-access' } },
    { type: 'approval/policy', data: { policy: 'never' } },
    { type: 'user/message', data: { content: [], source: { kind: 'user-approval' } } },
    { type: 'command/done', data: { commandId: 'x', kind: 'success' } })
  const v = joined(evidence({ trace }))
  assert.match(v, /command\/run permission/)
  assert.match(v, /permission\/preset changed during the run/)
  assert.match(v, /approval\/policy changed during the run/)
  assert.match(v, /user\/message from a human action \(user-approval\)/)
})

test('an approval request fails even when the policy rejected it without asking', () => {
  const trace = beforeEnd(cleanTrace(),
    { type: 'approval/asked', data: { id: 'a1', toolName: 'bash' } },
    { type: 'approval/decided', data: { id: 'a1', outcome: 'rejected' } })
  const v = joined(evidence({ trace }))
  assert.match(v, /approval\/asked/)
  assert.match(v, /approval\/decided/)
})

test('manual resume, retry, a second prompt or a steer fails', () => {
  const second = [...cleanTrace(),
    { type: 'agent/inbox/spliced', seq: 10, data: { target: 'next-turn', inserted: [user('Continue please')] } },
    { type: 'turn/start', seq: 11, data: { turn: 2 } },
    { type: 'user/message', seq: 12, data: user('Continue please') },
    { type: 'turn/end', seq: 13, data: { turn: 2, reason: { kind: 'completed' } } }]
  assert.match(joined(evidence({ trace: second })), /expected 1 human user\/message, found 2/)

  const retry = [...withEnd('error'),
    { type: 'turn/start', seq: 10, data: { turn: 2 } },
    { type: 'user/message', seq: 11, data: { content: [], source: { kind: 'retry', rpcId: 'r' } } },
    { type: 'turn/end', seq: 12, data: { turn: 2, reason: { kind: 'completed' } } }]
  const r = joined(evidence({ trace: retry }))
  assert.match(r, /from a human action \(retry\)/)
  assert.match(r, /turn ended error/)

  const steer = beforeEnd(cleanTrace(), { type: 'agent/inbox/spliced', data: { target: 'next-step', inserted: [user('also check')] } })
  assert.match(joined(evidence({ trace: steer })), /steered into the running turn/)

  const restored = beforeEnd(cleanTrace(), { type: 'session/end-seed', data: {} }, { type: 'request/header', data: { reason: 'resume' } })
  // (root only: in a child the runtime writes these itself)
  const s = joined(evidence({ trace: restored }))
  assert.match(s, /restored mid-run/)
  assert.match(s, /a request resumed the run/)
})

test('plan mode, a paused goal, an action-card decision or an offered continuation fails', () => {
  assert.match(joined(evidence({ trace: beforeEnd(cleanTrace(), { type: 'plan/mode', data: { active: true } }) })), /plan mode became active/)
  assert.match(joined(evidence({ trace: beforeEnd(cleanTrace(), { type: 'goal/change', data: { operation: 'pause', goal: { phase: 'paused' } } }) })), /goal is paused/)
  assert.match(joined(evidence({ trace: beforeEnd(cleanTrace(), { type: 'plugin:action-cards/decision', data: { callId: 'c', action: 'ok' } }) })), /action-cards\/decision/)
  assert.match(joined(evidence({ projections: { values: { conversationContinuation: 12 } } })), /offers to continue the run/)
})

test('live state, page observations and popups are part of the verdict', () => {
  const waiting = { pendingInput: ['question'], running: true }
  const v = joined(evidence({
    state: waiting, wait: { reason: 'input-required', state: waiting },
    observedInteractions: [{ kind: 'question' }], inputsAfterSubmit: [{ type: 'click' }], pages: 2,
  }))
  for (const needle of ['pendingInput is ["question"]', 'reason is "input-required"', 'workbench observed pending interactions', 'trusted input events after submission', 'found 2']) {
    assert.ok(v.includes(needle), needle)
  }
})
