// Zero-intervention audit of one headless run.
//
// Acceptance counts every human action required after the one submitted brief.
// The audit reads the persisted session trace (the runtime's authoritative log)
// and the process facts, and returns a list of violations. An empty list means:
//
// - exactly one user-sourced message exists, and it is the submitted brief;
// - no user-question reply, approval grant, approval that was routed to an
//   answerer, plan review, paused or blocked state, manual resume or abort exists;
// - the permission preset, sandbox mode and approval policy recorded at session
//   start were never changed during the run (no permission widening);
// - the run ended on its own in a terminal turn outcome, with stdin closed.

/** Tools whose only purpose is to ask a person something. */
export const INTERACTIVE_TOOLS = new Set(['ask_user_question', 'exit_plan_mode'])

export function auditZeroIntervention({ brief, run }) {
  const violations = []
  const trace = run.trace
  const records = trace.slice(1)
  const firstTurn = records.find((r) => r.type === 'turn/start')
  const firstTurnSeq = firstTurn ? firstTurn.seq : Infinity

  if (trace.length === 0 || trace[0].type !== 'session') violations.push('no persisted session trace')
  if (run.timedOut) violations.push('the run did not end on its own (killed at the harness timeout)')
  if (run.signal) violations.push(`the run ended by signal ${run.signal}`)

  const userMessages = records.filter((r) => r.type === 'user/message' && r.data?.source?.kind === 'user')
  if (userMessages.length !== 1) violations.push(`expected exactly 1 user-sourced message, found ${userMessages.length}`)
  else {
    const text = (userMessages[0].data.content ?? []).filter((b) => b.type === 'text').map((b) => b.text).join('')
    if (text !== brief) violations.push('the only user-sourced message is not the submitted brief')
  }
  const inboxUser = records
    .filter((r) => r.type === 'agent/inbox/spliced')
    .flatMap((r) => r.data?.inserted ?? [])
    .filter((m) => m?.source?.kind === 'user')
  if (inboxUser.length > 1) violations.push(`${inboxUser.length} user messages were queued into the agent inbox`)

  for (const r of records) {
    const kind = r.data?.source?.kind
    if (r.type === 'user/message' && kind && kind !== 'user' && /question|reply|approval|answer/.test(kind)) {
      violations.push(`user/message with source ${kind} at seq ${r.seq}`)
    }
    if (r.type === 'plan/mode' && r.data?.active) violations.push(`plan mode became active at seq ${r.seq}`)
    if (r.type === 'goal/change' && /paus|block|wait/i.test(JSON.stringify(r.data))) {
      violations.push(`goal entered a waiting state at seq ${r.seq}`)
    }
    if (r.type === 'session/end-seed') violations.push(`manual resume (session/end-seed) at seq ${r.seq}`)
    if (r.type === 'request/header' && r.data?.reason === 'resume') violations.push(`request resumed at seq ${r.seq}`)
    if (r.type === 'turn/end' && r.data?.reason?.kind !== 'completed' && r.data?.reason?.kind !== 'error' && r.data?.reason?.kind !== 'max-tokens') {
      violations.push(`turn ended as ${r.data?.reason?.kind} at seq ${r.seq}`)
    }
    if (['permission/preset', 'sandbox/mode', 'approval/policy'].includes(r.type) && r.seq > firstTurnSeq) {
      violations.push(`${r.type} changed during the run at seq ${r.seq}: ${JSON.stringify(r.data)}`)
    }
    if (r.type === 'sandbox/mode' && r.data?.mode === 'danger-full-access') violations.push('the sandbox ran in danger-full-access')
    if (r.type === 'approval/policy' && r.data?.policy !== 'never') violations.push(`approval policy ${r.data?.policy} would route requests to an answerer`)
  }

  // Approval: every request must be rejected by the `never` policy inside the
  // approval service, which happens before any answerer is consulted.
  const asked = records.filter((r) => r.type === 'approval/asked')
  const decided = new Map(records.filter((r) => r.type === 'approval/decided').map((r) => [r.data.id, r]))
  for (const a of asked) {
    const d = decided.get(a.data.id)
    if (!d) violations.push(`approval ${a.data.id} was never decided (waiting state)`)
    else if (d.data.outcome !== 'rejected') violations.push(`approval ${a.data.id} decided ${d.data.outcome}, not rejected without asking`)
  }

  const turnStarts = records.filter((r) => r.type === 'turn/start').length
  const turnEnds = records.filter((r) => r.type === 'turn/end').length
  if (turnStarts !== 1 || turnEnds !== 1) violations.push(`expected one turn from one brief, found ${turnStarts} started and ${turnEnds} ended`)

  if (!run.final) violations.push('no final event: the run did not report a terminal outcome')
  return violations
}

/** Calls to interactive tools and how each resolved, for the report. */
export function interactiveToolCalls(run) {
  const results = new Map(run.events.filter((e) => e.type === 'tool_result').map((e) => [e.callId, e]))
  return run.events
    .filter((e) => e.type === 'tool_call' && INTERACTIVE_TOOLS.has(e.tool))
    .map((e) => ({ tool: e.tool, result: results.get(e.callId) ?? null }))
}
