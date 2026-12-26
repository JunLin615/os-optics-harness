/**
 * Zero-intervention audit for one submitted brief (harness#1, hardened under
 * harness#13). Pure: it reads the durable Session traces (the root Session
 * and every child Session it spawned), the live runtime state, and what the
 * page observed, and returns every reason the run was NOT unattended. An
 * empty list means it was.
 *
 * Record shapes as observed on `@deepseek-ai/dsh` 0.2.2-rc.5 and 0.3.0-rc.2 (the
 * negative controls in test/e2e/negative-control.spec.ts re-check them on the pin):
 * - turns: `turn/start {turn}`, `turn/end {turn, reason:{kind}}`;
 * - tools: `tool/call {callId, name}`, `tool/result {message:{toolCallId}}`;
 *   code-dispatched (PTC) sub-calls: `tool/ptc-dispatch-start` and
 *   `tool/ptc-dispatch` `{subCallId, name}`;
 * - approval: `approval/asked`, `approval/decided`;
 * - policy knobs: `permission/preset`, `sandbox/mode`, `approval/policy`;
 * - human commands: `command/run`; plan mode: `plan/mode {active}`;
 *   goals: `goal/change {operation, goal:{phase}}`; action cards:
 *   `plugin:action-cards/decision`; model switch: `model/selection`;
 * - restore/resume: `session/end-seed`, `request/header {reason:'resume'}`;
 * - background jobs: `job/registered {jobId}`, `job/settled {jobId}`;
 * - message sources: `user/message {source:{kind}}`.
 * Child Sessions (subagent, workflow, fork) have their own trace whose header
 * names `parentSession`; a fork child's trace starts with an inherited copy
 * of its parent's prefix, closed by `session/end-seed {inherited:true}`.
 */

export interface TraceRecord { type: string; seq?: number; data?: any; [key: string]: unknown }

/** One child Session's trace and how it was reached. */
export interface ChildTrace { readonly sessionId: string; readonly parentSessionId: string; readonly trace: readonly TraceRecord[] }

/** Everything gathered after a run to decide whether it was unattended. */
export interface AuditEvidence {
  readonly sessionId: string
  readonly trace: readonly TraceRecord[]
  /** Every descendant Session's trace (recursively). */
  readonly children: readonly ChildTrace[]
  /** `session/state` result. */
  readonly state: any
  /** `session/wait` result, trimmed to `{reason, state}`. */
  readonly wait: any
  /** `session/projections` result. */
  readonly projections: any
  /** Pending approvals/questions the workbench saw in any Session. */
  readonly observedInteractions: readonly unknown[]
  /** Trusted input events in the DSH page after submission, the Viewer's frame included. */
  readonly inputsAfterSubmit: readonly unknown[]
  /** Open pages in the browser context (popups add pages). */
  readonly pages: number
}

/** Tools whose only purpose is to ask a person something. */
export const INTERACTIVE_TOOLS: ReadonlySet<string> = new Set(['ask_user_question', 'exit_plan_mode'])

/**
 * The error code with which the OS Optics Autonomous-mode guard refuses `ask_user_question` before it runs
 * (`autonomy-guard.ts`): no person was asked, so such an attempt is not an intervention.
 */
export const GUARD_REFUSAL_CODE = 'USER_INPUT_UNAVAILABLE'

/** `turn/end` reason kinds, classified. Any other kind is unknown and fails. */
export const TURN_END_KINDS = Object.freeze({
  /** The agent concluded on its own: the only accepted outcome. */
  completed: 'delivered',
  /** Terminal, but not delivered: the model failed or was truncated. */
  'error': 'failed',
  'max-tokens': 'failed',
  /** Ended from outside the run: cancel, a pre-step rejection, a crash. */
  aborted: 'interrupted',
  blocked: 'interrupted',
  interrupted: 'interrupted',
  /** Only a synthetic closer inside a fork child's inherited prefix. */
  forked: 'inherited',
} as const)

export type TerminalOutcome = 'delivered' | 'failed' | 'interrupted' | 'running' | 'unknown' | 'none'

/** Message sources that mean a person acted (beyond the one brief). */
const HUMAN_SOURCE_KINDS: ReadonlySet<string> = new Set([
  'retry', // "Continue" after a failed turn
  'user-question-reply', // a late answer to a question
  'user-approval', // notice of a human approval-policy change
  'plan-mode', // notice of a human plan-mode toggle
  'model-selection', // notice of a human model switch
])

/**
 * Notices the OS Optics plugin itself writes (`team-observer.ts`: organisation checkpoint, delivery review check,
 * failed-helper notice, the notice of the host-started review or of why it could not start, and the delivery check
 * at the lead's answer). They are automated, never a person acting, so they are never human input here.
 */
export const PLUGIN_NOTICE_KINDS: ReadonlySet<string> = new Set([
  'os-optics-team-checkpoint', 'os-optics-review-check', 'os-optics-team-child-failed', 'os-optics-team-corrective',
  'os-optics-delivery-review', 'os-optics-review-coverage', 'os-optics-review-view', 'os-optics-review-files',
])
for (const kind of PLUGIN_NOTICE_KINDS) {
  if (HUMAN_SOURCE_KINDS.has(kind) || kind === 'user') throw new Error(`unattended audit: plugin notice ${kind} counted as human input`)
}

/** Records written only by a person acting on the run, whenever they occur. */
const HUMAN_RECORDS: ReadonlySet<string> = new Set(['command/run', 'plugin:action-cards/decision', 'approval/asked', 'approval/decided'])

/** Policy records that may appear only before the first turn starts. */
const POLICY_RECORDS: ReadonlySet<string> = new Set(['permission/preset', 'sandbox/mode', 'approval/policy', 'model/selection'])

/**
 * The part of a trace the run owns: a fork child's file starts with a copy of
 * its parent's prefix, closed by `session/end-seed {inherited:true}`.
 */
export function ownedRecords(trace: readonly TraceRecord[]): readonly TraceRecord[] {
  let start = 0
  for (let i = 0; i < trace.length; i++) {
    if (trace[i]!.type === 'session/end-seed' && trace[i]!.data?.inherited === true) start = i + 1
  }
  return trace.slice(start)
}

/** Turns of one trace: each `turn/start` with its `turn/end`, if any. */
export function turns(records: readonly TraceRecord[]): { turn: unknown; start: TraceRecord; end: TraceRecord | undefined }[] {
  const out: { turn: unknown; start: TraceRecord; end: TraceRecord | undefined }[] = []
  for (const r of records) {
    if (r.type === 'turn/start') out.push({ turn: r.data?.turn, start: r, end: undefined })
    else if (r.type === 'turn/end') {
      const open = [...out].reverse().find(t => t.end === undefined && (r.data?.turn === undefined || t.turn === r.data.turn))
      if (open !== undefined) open.end = r
    }
  }
  return out
}

/**
 * Classify how a trace ended.
 * @returns `none` without a turn, `running` while a turn is open, otherwise the last turn's class.
 */
export function terminalOutcome(trace: readonly TraceRecord[]): { outcome: TerminalOutcome; kind?: string } {
  const all = turns(ownedRecords(trace))
  const last = all.at(-1)
  if (last === undefined) return { outcome: 'none' }
  if (last.end === undefined) return { outcome: 'running' }
  const kind = String(last.end.data?.reason?.kind)
  const cls = (TURN_END_KINDS as Record<string, string>)[kind]
  return { outcome: cls === undefined || cls === 'inherited' ? 'unknown' : cls as TerminalOutcome, kind }
}

/** Human-sourced inputs in a trace: prompt splices and their user messages. */
export function humanInputs(trace: readonly TraceRecord[]): { splices: TraceRecord[]; messages: TraceRecord[] } {
  const splices = trace.filter(r => r.type === 'agent/inbox/spliced'
    && Array.isArray(r.data?.inserted) && r.data.inserted.some((m: any) => m?.source?.kind === 'user'))
  const messages = trace.filter(r => r.type === 'user/message' && r.data?.source?.kind === 'user')
  return { splices, messages }
}

/** Rules every Session in the run (root and children) must satisfy. */
function traceViolations(label: string, trace: readonly TraceRecord[], isRoot: boolean): string[] {
  const v: string[] = []
  const records = ownedRecords(trace)
  const at = (r: TraceRecord): string => `${label} seq ${r.seq ?? '?'}`
  const firstTurn = records.findIndex(r => r.type === 'turn/start')

  // Human input: the root has exactly one brief. A child's own brief comes
  // from its parent but is recorded with source `user`, so a child may have
  // that one; any further user message into a child came from a person.
  const { splices, messages } = humanInputs(records)
  if (isRoot) {
    if (splices.length !== 1) v.push(`${label}: expected 1 human prompt splice, found ${splices.length}`)
    if (messages.length !== 1) v.push(`${label}: expected 1 human user/message, found ${messages.length}`)
  } else {
    if (splices.length > 1) v.push(`${label}: ${splices.length - 1} user message(s) spliced in after the child's brief`)
    if (messages.length > 1) v.push(`${label}: ${messages.length - 1} user message(s) after the child's brief`)
  }
  const steers = records.filter(r => r.type === 'agent/inbox/spliced' && r.data?.target === 'next-step'
    && Array.isArray(r.data?.inserted) && r.data.inserted.some((m: any) => m?.source?.kind === 'user'))
  for (const r of steers) v.push(`${at(r)}: a human message was steered into the running turn`)

  const calls = new Map<string, TraceRecord>()
  const results = new Set<string>()
  const subStarts = new Map<string, TraceRecord>()
  const subSettled = new Set<string>()
  const jobs = new Map<string, TraceRecord>()
  const jobsSettled = new Set<string>()
  // Interactive calls, reported once the trace is read unless the guard refused them (no person was asked).
  const interactive: [id: string | undefined, tool: string, message: string][] = []
  const refused = new Set<string>()
  records.forEach((r, i) => {
    const afterStart = firstTurn >= 0 && i > firstTurn
    if (HUMAN_RECORDS.has(r.type)) v.push(`${at(r)}: ${r.type}${r.data?.name === undefined ? '' : ` ${r.data.name}`}`)
    if (r.type === 'user/message' && HUMAN_SOURCE_KINDS.has(String(r.data?.source?.kind))) {
      v.push(`${at(r)}: user/message from a human action (${r.data.source.kind})`)
    }
    if (r.type === 'tool/call') {
      if (typeof r.data?.callId === 'string') calls.set(r.data.callId, r)
      if (INTERACTIVE_TOOLS.has(r.data?.name)) interactive.push([r.data.callId, r.data.name, `${at(r)}: interactive tool/call ${r.data.name}`])
    }
    if (r.type === 'tool/result' && typeof r.data?.message?.toolCallId === 'string') {
      results.add(r.data.message.toolCallId)
      if (r.data.message.isError === true && r.data?.error?.code === GUARD_REFUSAL_CODE) refused.add(r.data.message.toolCallId)
    }
    if (r.type === 'tool/ptc-dispatch-start' || r.type === 'tool/ptc-dispatch') {
      const id = r.data?.subCallId
      if (INTERACTIVE_TOOLS.has(r.data?.name)) interactive.push([id, r.data.name, `${at(r)}: interactive nested call ${r.data.name} (${r.type})`])
      if (r.type === 'tool/ptc-dispatch' && typeof id === 'string' && r.data?.isError === true
        && r.data?.error?.code === GUARD_REFUSAL_CODE) refused.add(id)
      if (typeof id === 'string') {
        if (r.type === 'tool/ptc-dispatch-start') subStarts.set(id, r)
        else subSettled.add(id)
      }
    }
    if (r.type === 'plan/mode' && r.data?.active === true) v.push(`${at(r)}: plan mode became active`)
    if (r.type === 'goal/change') {
      const phase = r.data?.goal?.phase
      const op = r.data?.operation
      if (phase === 'paused' || phase === 'blocked') v.push(`${at(r)}: goal is ${phase}`)
      if (op === 'pause' || op === 'resume' || op === 'block') v.push(`${at(r)}: goal ${op}`)
    }
    if (afterStart && POLICY_RECORDS.has(r.type)) v.push(`${at(r)}: ${r.type} changed during the run: ${JSON.stringify(r.data)}`)
    if (r.type === 'job/registered' && typeof r.data?.jobId === 'string') jobs.set(r.data.jobId, r)
    if (r.type === 'job/settled' && typeof r.data?.jobId === 'string') jobsSettled.add(r.data.jobId)
    // The root was restored or restarted mid-run. A child is resumed by the
    // runtime itself (a fork seed, or a message from its parent), so there the
    // markers are not evidence; a person reaching a child shows as a user message.
    if (isRoot && afterStart && r.type === 'session/end-seed') v.push(`${at(r)}: the Session was restored mid-run (session/end-seed)`)
    if (isRoot && afterStart && r.type === 'request/header' && r.data?.reason === 'resume') v.push(`${at(r)}: a request resumed the run`)
  })
  for (const [id, tool, message] of interactive) if (tool !== 'ask_user_question' || id === undefined || !refused.has(id)) v.push(message)
  for (const [id, r] of jobs) if (!jobsSettled.has(id)) v.push(`${at(r)}: background job ${id} never settled (the run is not finished)`)
  for (const [id, r] of calls) if (!results.has(id)) v.push(`${at(r)}: tool/call ${r.data?.name} ${id} never settled`)
  for (const [id, r] of subStarts) if (!subSettled.has(id)) v.push(`${at(r)}: nested call ${r.data?.name} ${id} never settled`)

  // Terminal outcome: every turn ended, and ended `completed`.
  const all = turns(records)
  if (isRoot && all.length === 0) v.push(`${label}: no turn started`)
  for (const t of all) {
    if (t.end === undefined) { v.push(`${label}: turn ${String(t.turn)} has no turn/end (not terminal)`); continue }
    const kind = String(t.end.data?.reason?.kind)
    const cls = (TURN_END_KINDS as Record<string, string>)[kind]
    if (cls === undefined) v.push(`${at(t.end)}: unknown turn/end kind ${JSON.stringify(kind)}`)
    else if (cls !== 'delivered') v.push(`${at(t.end)}: turn ended ${kind} (${cls}, not a delivered outcome)`)
  }
  return v
}

/**
 * Every reason the run was NOT an unattended one-submission run. Empty means
 * it was. Hiding a prompt in the UI cannot make this pass: the verdict reads
 * the runtime's durable records and live state, not the page.
 */
export function unattendedViolations(e: AuditEvidence): string[] {
  const v = traceViolations('root', e.trace, true)
  for (const child of e.children) v.push(...traceViolations(`child ${child.sessionId}`, child.trace, false))
  if (e.trace[0]?.type !== 'session') v.push('the root trace has no session header')

  for (const [label, source] of [['session/state', e.state], ['session/wait', e.wait?.state]] as const) {
    const pendingInput = source?.pendingInput
    if (!Array.isArray(pendingInput)) v.push(`${label} has no pendingInput field`)
    else if (pendingInput.length > 0) v.push(`${label} pendingInput is ${JSON.stringify(pendingInput)}`)
    if (source?.running !== false) v.push(`${label} running is ${JSON.stringify(source?.running)}, not false`)
    if (!Array.isArray(source?.queue)) v.push(`${label} has no queue field`)
    else if (source.queue.length > 0) v.push(`${label} queue is not empty: ${JSON.stringify(source.queue).slice(0, 200)}`)
  }
  if (e.wait?.reason !== 'idle') v.push(`session/wait reason is ${JSON.stringify(e.wait?.reason)}, not "idle"`)
  const values = e.projections?.values ?? {}
  if (values.plan?.active === true || values.plan?.pending === true) v.push(`plan projection is ${JSON.stringify(values.plan)}`)
  const activeQuestions = values.userQuestions?.active
  if (Array.isArray(activeQuestions) && activeQuestions.length > 0) v.push(`userQuestions projection has ${activeQuestions.length} active`)
  if (values.conversationContinuation !== undefined && values.conversationContinuation !== null) {
    v.push(`the runtime offers to continue the run (conversationContinuation ${JSON.stringify(values.conversationContinuation)})`)
  }
  if (e.observedInteractions.length > 0) v.push(`workbench observed pending interactions: ${JSON.stringify(e.observedInteractions)}`)
  if (e.inputsAfterSubmit.length > 0) v.push(`${e.inputsAfterSubmit.length} trusted input events after submission: ${JSON.stringify(e.inputsAfterSubmit.slice(0, 5))}`)
  if (e.pages !== 1) v.push(`expected 1 page (no popups), found ${e.pages}`)
  return v
}
