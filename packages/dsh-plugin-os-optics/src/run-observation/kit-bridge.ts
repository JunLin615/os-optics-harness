/**
 * From observations to the OS Optics Kit's delivery ledger, and back. The bridge proposes submissions in the ledger's
 * own vocabulary. It holds no authority: the host instance the ledger designates submits them, one writer per
 * transition. Membership stays in the ledger and is read through the Kit's replay.
 */
import { BOUNDARY_FLAGS, HOST_ACTIONS, ObservationError, canonical, isObject, type ObservationRecord } from './contract.ts'
import type { ReadStream } from './replay.ts'
import { report, type RunReport } from './report.ts'
import { RunState, boundaryFlags, classifyBoundary, type BoundaryResult } from './state.ts'

/** Fields of each ledger event the bridge may propose. Everything else an observation carries stays in the stream. */
const FIELDS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  record: ['kind', 'sha256'],
  assign: ['post', 'previous', 'instance'], delegate: ['task_id', 'post'], reassign: ['task_id', 'post'], 'finish-task': ['task_id'],
  'call-start': ['call', 'model', 'started_us', 'task_id', 'inputs'], 'call-end': ['call', 'ended_us', 'provider_us'],
  decision: ['decision', 'task_id', 'call'], observe: ['task_id', 'call'], job: ['job', 'kind', 'input_sha256', 'task_id', 'revises', 'call'],
  cancel: ['job'], retry: ['job'], invite: ['review', 'kind', 'instance', 'rules', 'rank', 'explanations'], packet: ['review', 'stage', 'fresh'],
  judgment: ['review', 'stage', 'delivery_sha256', 'verdict', 'finding'],
  signal: ['kind', 'logical_id', 'transmission', 'recipient', 'text', 'request_id', 'sender'], boundary: [...BOUNDARY_FLAGS, 'request_id'], settle: ['pending'],
  receipt: ['run_id', 'job', 'attempt', 'execution', 'input_sha256', 'status', 'verified', 'started_us', 'wall_us', 'user_us', 'system_us', 'result_sha256',
    'measurements', 'step', 'reconciled'],
})
/** Selection belongs to the designer or lead, who writes it with the Kit directly. */
const MEMBERSHIP: ReadonlySet<string> = new Set(['init', 'add', 'remove', 'replace', 'restore', 'close', 'candidate'])
const AFTER_STOP: ReadonlySet<string> = new Set(['receipt', 'call-end', 'signal', 'settle'])
const NULLABLE: ReadonlySet<string> = new Set([...BOUNDARY_FLAGS, 'previous', 'provider_us'])
const DECIDED_BY: ReadonlySet<string> = new Set(['observe', 'delegate', 'reassign', 'judgment', 'decision'])
/** Team actions that change what the ledger makes of a later host event. */
const ORDERED: ReadonlySet<string> = new Set(['call-start', 'call-end', 'job', 'cancel', 'retry'])
/** The member that identifies a team event. The ledger takes each value once, whoever wrote it and whatever it cites. */
const IDENTITY: Readonly<Record<string, string>> = Object.freeze({
  assign: 'instance', delegate: 'task_id', 'finish-task': 'task_id', 'call-start': 'call', 'call-end': 'call', decision: 'decision', job: 'job', cancel: 'job', retry: 'job', invite: 'review',
})
/** Problems that leave a claim usable for the ledger. */
const TOLERATED: ReadonlySet<string> = new Set(['CAUSE_MISSING', 'EARLIER_STOP', 'EARLIER_CHARGE', 'STOP_CONTRADICTED'])

export interface Submission {
  readonly source_id: string
  /** The instance the ledger must see. The Kit checks it against the host-bound session. */
  readonly instance: string
  readonly authority: 'host' | 'actor'
  readonly action: string
  /** Event data with this run's identifiers. {@link resolveSubmission} turns them into the ledger's. */
  readonly data: Readonly<Record<string, unknown>>
  /** Earlier submissions this one follows from, by `source_id`. */
  readonly causes: readonly string[]
  /** What the ledger must make of a boundary. Another answer means that it lacks an earlier event. */
  readonly boundary?: BoundaryResult
  /** Earlier work that the ledger lacks and this plan cannot supply. Until it is there, this event comes too soon. */
  readonly waits_for?: string
  /** The run's own report does not support the stop or the settlement that this event would commit. */
  readonly uncertain?: true
  /** A live counter that a later one of the same job contains, with no other event between them. The ledger does not need it. */
  readonly superseded?: true
  /** The start of the owner. The ledger holds it in its issue event. */
  readonly root?: true
}
export interface Withheld { readonly source_id: string; readonly action: string; readonly reason: string }
export interface Plan {
  readonly submissions: readonly Submission[]
  readonly withheld: readonly Withheld[]
  /** The first withheld job, call or charge that the ledger could still take. */
  readonly waits_for: string | null
  /** Set when the report is settled: its stop, and whether the ledger may lack a later charge. */
  readonly settled: { readonly stop: string; readonly uncertain: boolean } | null
}

export interface PlanOptions {
  /** The issue event carries the assignment, so the Kit accepts secretary records and job attribution. */
  readonly assigned?: boolean
  /** Jobs the ledger already holds, for example those a designer issued with the Kit, those dispatched again, and calls. */
  readonly ledgerJobs?: Iterable<string>
  readonly ledgerRetries?: Iterable<string>
  readonly ledgerCalls?: Iterable<string>
}

/** At one instant a fault outranks the limit. The ledger applies events in order, so the fault has to arrive first. */
function ordered(run: ReadStream): ObservationRecord[] {
  const records = run.records.filter((record): record is ObservationRecord => record.type === 'event')
  const state = new RunState(run.header)
  for (const [index, record] of records.entries()) {
    const before = state.stop
    state.apply(record)
    if (before?.kind === 'hard_boundary' && state.stop?.kind === 'fatal_fault') {
      const limit = records.findIndex(item => item.source_id === before.source_id)
      const after = new Set(records.slice(limit, index).map(item => item.source_id))
      const fault = { ...record, causes: record.causes.filter(cause => !after.has(cause)) }
      return [...records.slice(0, limit), fault, ...records.slice(limit, index), ...records.slice(index + 1)]
    }
  }
  return records
}

/**
 * The ledger events a recorded run supports, in order, and why each other candidate is withheld. A plan is stable once
 * the instant it covers is complete: an incremental host waits for the next `at_us` before it submits.
 */
export function planSubmissions(run: ReadStream, options: PlanOptions = {}): Plan {
  const state = new RunState(run.header)
  const jobs = new Set(options.ledgerJobs ?? [])
  const retried = new Set(options.ledgerRetries ?? [])
  const calls = new Set(options.ledgerCalls ?? [])
  const whole = new RunState(run.header)
  for (const record of run.records) whole.apply(record)
  const { first_stop, coverage } = report(whole)
  const supported = { stop: first_stop !== null && !whole.cutUnknown, settle: first_stop !== null && coverage.accounting === 'reconciled' }
  const lastReceipt = new Map<string, string>()
  const submissions = new Map<string, Submission>()
  const withheld: Withheld[] = []
  let rooted = false
  /** A cause can be a diagnostic, which the ledger does not hold. What caused the diagnostic stands in for it. */
  const causesOf = new Map<string, string[]>()
  /** First job, call or charge that counts in the run and is missing in the ledger. */
  let lacking: string | undefined
  let chargesLost = false
  /** The last live counter of each job since the last other event. */
  const live = new Map<string, string>()
  for (const record of ordered(run)) {
    const { source_id, args: open } = record
    causesOf.set(source_id, [...new Set(record.causes.flatMap(id => (submissions.has(id) ? [id] : causesOf.get(id) ?? [])))])
    const args = record.local ?? open
    const stopped = state.stop !== null
    const reconciled = state.reconciled
    const problems = state.problems.length
    const repeated = record.action === 'signal' && state.transmissions.has(String(open.transmission))
    state.apply(record)
    // The ledger takes a late receipt of a job it holds, even if this run never showed who issued the job.
    const held = record.action === 'receipt' && jobs.has(String(args.job))
    const problem = state.problems.slice(problems).find(item => !TOLERATED.has(item.code) && !(held && item.code === 'AFTER_STOP'))
    let action = record.action === 'run-state' ? 'boundary' : record.action
    // After the stop the ledger takes no boundary. Evidence that the scheduler drained is its `settle`.
    if (action === 'boundary' && stopped && open.pending === false && !reconciled && state.reconciled) action = 'settle'
    if (!FIELDS[action] && !MEMBERSHIP.has(action)) continue
    if (action === 'record' && !options.assigned) continue
    const hold = (reason: string): void => { withheld.push({ source_id, action, reason }) }
    // After the stop the ledger takes no more work, so nothing can wait for it.
    const lack = (reason: string): void => {
      hold(reason)
      if (!stopped) lacking ??= source_id
      else if (action === 'receipt') chargesLost = true
    }
    if (MEMBERSHIP.has(action)) { hold('MEMBERSHIP_OWNER'); continue }
    if (problem) { hold(problem.code); continue }
    if (stopped && !AFTER_STOP.has(action)) { hold('AFTER_STOP'); continue }
    if (repeated) { hold('TRANSMISSION_SEEN'); continue }
    if (action === 'settle' && reconciled) { hold('ALREADY_RECONCILED'); continue }
    const host = (HOST_ACTIONS as readonly string[]).includes(action)
    // The ledger takes an optional field or none, never null. Only these are nullable there.
    const data: Record<string, unknown> = action === 'settle' ? { pending: false }
      : Object.fromEntries(FIELDS[action]!.map((key): [string, unknown] => [key, key === 'text' ? open[key] : args[key]])
        .filter(([key, value]) => value !== undefined && (value !== null || NULLABLE.has(key))))
    let causes = causesOf.get(source_id)!
    const kindOf = (id: string): string => submissions.get(id)!.action
    if (!host && record.role === 'host' && action !== 'assign' && action !== 'call-end') {
      const there = action === 'call-start' ? calls.has(String(data.call)) : action === 'job' ? jobs.has(String(data.job)) : action === 'retry' ? retried.has(String(data.job)) : true
      if (there) hold('POST_REQUIRED')
      else lack('POST_REQUIRED')
      continue
    }
    if (action === 'decision' || action === 'observe') {
      causes = causes.filter(id => (action === 'decision' ? DECIDED_BY.has(kindOf(id)) || submissions.get(id)!.root === true : kindOf(id) === 'receipt' && submissions.get(id)!.data.status === 'succeeded'))
      if (causes.length === 0) { hold('CAUSE_MISSING'); continue }
    }
    if (action === 'job') {
      if (options.assigned && isObject(args.attribution)) data.attribution = args.attribution
      causes = causes.filter(id => kindOf(id) === 'decision')
      if (causes.length !== 1) {
        if (jobs.has(String(data.job))) hold('DECISION_MISSING')
        else lack('DECISION_MISSING')
        continue
      }
      jobs.add(String(data.job))
    }
    if ((action === 'cancel' || action === 'retry' || action === 'receipt') && !jobs.has(String(data.job))) { lack('JOB_UNCOMMITTED'); continue }
    if (action === 'receipt' && Number(data.attempt) > 1 && !retried.has(String(data.job))) { lack('RETRY_UNCOMMITTED'); continue }
    if (action === 'call-start') calls.add(String(data.call))
    if (action === 'call-end' && !calls.has(String(data.call))) { hold('CALL_UNCOMMITTED'); continue }
    if (action === 'retry') {
      causes = [lastReceipt.get(String(data.job))].filter(id => id !== undefined)
      retried.add(String(data.job))
    }
    // A reviewer cites nothing but its own packets.
    if (record.role === 'mission' || record.role === 'optical') causes = []
    if (action === 'receipt') lastReceipt.set(String(data.job), source_id)
    // The charge has to be right at every event that acts on it, and at the counter that reaches the limit.
    if (action === 'receipt') {
      const earlier = live.get(String(data.job))
      if (earlier !== undefined) submissions.set(earlier, { ...submissions.get(earlier)!, superseded: true })
      live.set(String(data.job), source_id)
    }
    if (action !== 'receipt' || data.status !== 'running' || (!stopped && state.stop !== null)) live.clear()
    const authority = host || (action === 'call-end' && record.role === 'host') ? 'host' : 'actor'
    const root: boolean = action === 'assign' && record.role === 'host' && data.previous === null && !rooted
    rooted ||= root
    submissions.set(source_id, { source_id, instance: record.actor, authority, action, data, causes, ...root ? { root } : {},
      ...action === 'boundary' ? { boundary: state.boundaries.at(-1)!.result } : {}, ...lacking !== undefined ? { waits_for: lacking } : {},
      ...(action === 'settle' ? !supported.settle || chargesLost : !stopped && state.stop !== null && !supported.stop) ? { uncertain: true } : {} })
  }
  return { submissions: [...submissions.values()], withheld, waits_for: lacking ?? null,
    settled: supported.settle ? { stop: whole.stop!.source_id, uncertain: chargesLost } : null }
}

export interface LedgerEvent {
  readonly id: string
  readonly action: string
  readonly instance: string
  readonly accepted: boolean
  readonly args: Readonly<Record<string, unknown>>
  readonly causes: readonly string[]
  readonly boundary?: string
  readonly stop?: string | null
}
export interface LedgerDocument { readonly events: readonly LedgerEvent[]; readonly head: string }

function checkLedger(document: unknown): { document: LedgerDocument; runId: string } {
  const events = isObject(document) ? document.events : undefined
  const first = Array.isArray(events) ? events[0] as LedgerEvent | undefined : undefined
  const runId = first?.action === 'init' ? (first.args.config as { run_id?: unknown } | undefined)?.run_id : undefined
  if (typeof runId !== 'string') throw new ObservationError('LEDGER_INVALID', 'the ledger has no issue event')
  return { document: document as LedgerDocument, runId }
}

const stops = (result: string | undefined): boolean => result !== undefined && result !== 'running' && result !== 'unknown'

/** Put the ledger's run id and event ids in place of this run's. `ids` maps a `source_id` to its committed event. */
export function resolveSubmission(submission: Submission, ids: ReadonlyMap<string, string>, ledgerRunId: string):
{ action: string; data: Record<string, unknown>; causes: string[] } {
  const event = (id: string): string => ids.get(id) ?? (() => { throw new ObservationError('CAUSE_UNCOMMITTED', `${id} is not in the ledger yet`) })()
  const data = { ...submission.data }
  if (submission.action === 'receipt') data.run_id = ledgerRunId
  if (submission.action === 'invite' && Array.isArray(data.rank)) data.rank = data.rank.map(id => event(String(id)))
  return { action: submission.action, data, causes: submission.causes.map(event) }
}

export interface Reconciliation {
  readonly ledgerRunId: string
  /** Committed ledger event of each submission. */
  readonly committed: ReadonlyMap<string, string>
  readonly pending: readonly Submission[]
  /** The planned causes of each submission. */
  readonly causesOf: ReadonlyMap<string, readonly string[]>
  readonly waits_for: string | null
  readonly settled: Plan['settled']
  readonly ledger: LedgerWork
}
/** What the ledger will judge the next boundary by. The design posts write to it too, so it can be behind the run or ahead of it. */
export interface LedgerWork {
  /** Open jobs and calls. */
  readonly open: readonly string[]
  /** Requests that no person answered. */
  readonly requests: ReadonlySet<string>
  readonly ended: boolean
  readonly settled: boolean
  /** The instance that may write host events. */
  readonly host: string | null
}
/** `next` is null when nothing is left, or when it is too early: `blocked_by` then names the event, job or call, and `reason` the cause. */
export interface NextSubmission {
  /** `source_id` is null for a settlement that answers to no single event. */
  readonly next: ReturnType<typeof resolveSubmission> & { source_id: string | null; instance: string } | null
  readonly blocked_by: string | null
  readonly reason: 'WORK_MISSING' | 'WORK_OPEN' | 'EVENT_MISSING' | 'STOP_UNCERTAIN' | null
}

export function workOf(events: readonly LedgerEvent[]): LedgerWork {
  const open = new Set<string>()
  const requests = new Set<string>()
  /** A mirror of a request does not ask again. */
  const asked = new Set<string>()
  let ended = false
  // As in the Kit: outside work is unknown to a host meter until its first boundary.
  const { meter, host } = events[0]!.args.config as { meter?: unknown; host?: unknown }
  let quiet = meter !== 'host'
  for (const { action, args, boundary, stop } of events) {
    if (action === 'job' || action === 'retry') open.add(`job ${String(args.job)}`)
    if (action === 'receipt' && args.status !== 'running') open.delete(`job ${String(args.job)}`)
    if (action === 'call-start') open.add(`call ${String(args.call)}`)
    if (action === 'call-end') open.delete(`call ${String(args.call)}`)
    if (action === 'signal' && args.kind === 'request' && !asked.has(String(args.logical_id))) {
      asked.add(String(args.logical_id))
      requests.add(String(args.logical_id))
    }
    if (action === 'signal' && args.sender === 'human') requests.delete(String(args.request_id))
    if (action === 'boundary') quiet = args.pending === false && boundary !== 'unknown'
    if (action === 'settle') quiet = true
    ended ||= stops(boundary) || (stop !== undefined && stop !== null)
  }
  return { open: [...open], requests, ended, settled: ended && quiet && open.size === 0, host: typeof host === 'string' ? host : null }
}

/**
 * What an interrupted host already committed. The ledger is the only journal: the host's own accepted events must be a
 * prefix of the plan, so nothing is sent twice. A ledger that says something else is refused.
 */
export function reconcile(plan: Plan, ledger: unknown): Reconciliation {
  const { document, runId } = checkLedger(ledger)
  const committed = new Map<string, string>()
  const causesOf = new Map(plan.submissions.map(item => [item.source_id, item.causes]))
  /** A host commits with the causes that the ledger holds by then, so they need only be among the event's ancestors. */
  const descends = (submission: Submission, event: LedgerEvent): boolean => {
    const cited = new Set(event.causes)
    const ahead = new Set(submission.causes)
    for (const id of ahead) {
      if (cited.size === 0) break
      cited.delete(committed.get(id) ?? '')
      for (const cause of causesOf.get(id) ?? []) ahead.add(cause)
    }
    return cited.size === 0
  }
  const same = (submission: Submission, event: LedgerEvent): boolean => {
    if (event.action !== submission.action || event.instance !== submission.instance) return false
    try {
      const { data, causes } = resolveSubmission(submission.authority === 'host' ? { ...submission, causes: [] } : submission, committed, runId)
      return canonical(data) === canonical(event.args)
        && (submission.authority === 'host' ? descends(submission, event) : canonical([...causes].sort()) === canonical([...event.causes].sort()))
        && (event.boundary === undefined || submission.boundary === event.boundary || !(stops(submission.boundary) || stops(event.boundary)))
    } catch { return false }
  }
  const accepted = document.events.filter(event => event.accepted)
  const claimed = new Set<string>()
  const hostEvents = accepted.filter(event => (HOST_ACTIONS as readonly string[]).includes(event.action))
  let next = 0
  /** The ledger can end or settle without these, so the host may have left one out. */
  const optional = ({ action, boundary, superseded }: Submission): boolean => superseded === true || action === 'settle' || (action === 'boundary' && !stops(boundary))
  /** A settlement can answer to no single event, and later events can change the report. The ledger has checked it. */
  const passSettle = (): void => { while (hostEvents[next]?.action === 'settle') next++ }
  /** Submissions up to the last committed host event. An optional one among them that is missing was left out. */
  let passed = 0
  for (const [index, submission] of plan.submissions.entries()) {
    if (submission.root) {
      if (submission.data.instance === document.events[0]!.instance) committed.set(submission.source_id, document.events[0]!.id)
      continue
    }
    const key = IDENTITY[submission.action]
    if (key !== undefined) {
      const event = accepted.find(item => item.action === submission.action && item.args[key] === submission.data[key])
      if (!event) continue
      if (event.args.input_sha256 !== submission.data.input_sha256 || (submission.action === 'job'
          && canonical(event.args.attribution ?? null) !== canonical(submission.data.attribution ?? null))) {
        throw new ObservationError('LEDGER_DIVERGED', `the ledger's job is not ${submission.source_id}`)
      }
      committed.set(submission.source_id, event.id)
    } else if (submission.authority === 'host') {
      if (submission.action !== 'settle') passSettle()
      const event = hostEvents[next]
      if (!event) continue
      if (!same(submission, event)) {
        if (optional(submission)) continue
        throw new ObservationError('LEDGER_DIVERGED', `the ledger's host event ${next} is not ${submission.source_id}`)
      }
      committed.set(submission.source_id, event.id)
      next++
      passed = index
    } else {
      const event = accepted.find(item => !claimed.has(item.id) && same(submission, item))
      if (event) { claimed.add(event.id); committed.set(submission.source_id, event.id) }
    }
  }
  passSettle()
  if (next < hostEvents.length) throw new ObservationError('LEDGER_DIVERGED', 'the ledger holds host events this run did not observe')
  const left = (submission: Submission, index: number): boolean => submission.superseded === true || (index < passed && optional(submission))
  return { ledgerRunId: runId, committed, pending: plan.submissions.filter((submission, index) => !committed.has(submission.source_id) && !left(submission, index)),
    causesOf, waits_for: plan.waits_for, settled: plan.settled, ledger: workOf(accepted) }
}

/**
 * The host's next ledger event, once the ledger holds every earlier job, call and charge it depends on. By default the design
 * posts and reviewers write their own events. With `everyone` the host is the only writer and also submits theirs, each
 * under the instance that the runtime observed.
 */
export function nextSubmission({ pending, committed, causesOf, ledgerRunId, waits_for, settled, ledger }: Reconciliation,
  { everyone = false }: { everyone?: boolean } = {}): NextSubmission {
  const wait = (blocked_by: string, reason: NextSubmission['reason']): NextSubmission => ({ next: null, blocked_by, reason })
  for (const submission of pending) {
    const { source_id, action, data } = submission
    if (submission.root) continue
    if (submission.authority === 'actor' && !everyone && !ORDERED.has(action)) continue
    if (action === 'settle' && ledger.settled) continue
    if (submission.waits_for !== undefined) return wait(submission.waits_for, 'WORK_MISSING')
    if (submission.authority === 'actor' && !everyone) return wait(source_id, 'EVENT_MISSING')
    if (submission.uncertain) return wait(source_id, 'STOP_UNCERTAIN')
    if (action === 'settle' && ledger.open[0] !== undefined) return wait(ledger.open[0], 'WORK_OPEN')
    if (action === 'boundary') {
      const judged = ledger.ended ? 'closed' : classifyBoundary(boundaryFlags(data)!, { pending: ledger.open.length > 0, waits: ledger.requests.has(String(data.request_id)) })
      if (judged !== submission.boundary && (stops(judged) || stops(submission.boundary))) {
        // The run went on here, but the ledger would end: a post already wrote what closed the open work. Leave this one out.
        if (!stops(submission.boundary)) continue
        return ledger.open[0] !== undefined ? wait(ledger.open[0], 'WORK_OPEN') : wait(source_id, 'STOP_UNCERTAIN')
      }
    }
    // A cause that the ledger lacks decides nothing there, and may never come. What led to it stands in.
    const ancestors = new Set(submission.causes)
    for (const id of ancestors) if (!committed.has(id)) for (const cause of causesOf.get(id) ?? []) ancestors.add(cause)
    const causes = [...ancestors].filter(id => committed.has(id))
    return { next: { source_id, instance: submission.instance, ...resolveSubmission({ ...submission, causes }, committed, ledgerRunId) }, blocked_by: null, reason: null }
  }
  if (waits_for !== null) return wait(waits_for, 'WORK_MISSING')
  // The run is settled. If the ledger is not, the boundary that said so was left out, or came before the ledger ended.
  if (settled && ledger.host !== null && !ledger.settled) {
    if (!ledger.ended) return wait(settled.stop, 'EVENT_MISSING')
    if (ledger.open[0] !== undefined) return wait(ledger.open[0], 'WORK_OPEN')
    if (settled.uncertain) return wait(settled.stop, 'STOP_UNCERTAIN')
    return { next: { source_id: null, instance: ledger.host, action: 'settle', data: { pending: false }, causes: [] }, blocked_by: null, reason: null }
  }
  return { next: null, blocked_by: null, reason: null }
}

/** Jobs, retries and calls that the ledger holds, for {@link planSubmissions}. */
export function ledgerWork(ledger: unknown): PlanOptions {
  const { events } = checkLedger(ledger).document
  const named = (action: string, key: string): string[] => events.filter(event => event.accepted && event.action === action).map(event => String(event.args[key]))
  const config = events[0]!.args.config
  return { assigned: isObject(config) && config.assignment !== undefined,
    ledgerJobs: named('job', 'job'), ledgerRetries: named('retry', 'job'), ledgerCalls: named('call-start', 'call') }
}

export interface CutReference {
  readonly state: 'active' | 'empty' | 'unknown'
  /** Ledger sequence of the revision in force at the cut. The member keys are read there, not copied here. */
  readonly seq: number | null
  readonly spent_us: number | null
  readonly members: number | null
  /** How exactly the CPU trace locates the cut: a reading at it, readings around it, or none after it. */
  readonly cpu: { readonly state: string; readonly from_seq: number | null; readonly to_seq: number | null } | null
}
export interface MembershipReference {
  readonly run_id: string
  readonly ledger_run_id: string
  readonly head: string
  readonly budget_us: number
  readonly revision: number
  readonly cuts: Readonly<Record<string, CutReference>>
  /** Facts on which the observed run and the ledger differ. A reference with differences identifies no agreed run. */
  readonly differences: readonly string[]
}

/**
 * `view` is the output of the Kit's `node portfolio replay LEDGER --head HEAD --cuts …`, which verified the ledger.
 * @param budget_us - the budget of the recorded run. The cuts are shares of the ledger's budget.
 */
export function membershipReference(view: unknown, observed: RunReport, budget_us: number | null): MembershipReference {
  if (!isObject(view) || typeof view.event_id !== 'string' || typeof view.run_id !== 'string' || !isObject(view.snapshots) || typeof view.budget_us !== 'number') {
    throw new ObservationError('REPLAY_INVALID', 'expected the output of the Kit portfolio replay')
  }
  const trace = Array.isArray(view.cpu_intervals) ? view.cpu_intervals as { percent: number; state: string; from_seq: number | null; to_seq: number | null }[] : []
  const cuts = Object.fromEntries(Object.entries(view.snapshots as Record<string, { state: CutReference['state']; seq?: number; spent?: number; keys: unknown[] | null }>)
    .map(([percent, cut]): [string, CutReference] => {
      const at = trace.find(item => String(item.percent) === percent)
      return [percent, { state: cut.state, seq: cut.seq ?? null, spent_us: cut.spent ?? null, members: cut.keys?.length ?? null,
        cpu: at ? { state: at.state, from_seq: at.from_seq, to_seq: at.to_seq } : null }]
    }))
  const pairs: [string, unknown, unknown][] = [['stop', observed.first_stop, view.stop], ['stop_spent_us', observed.stop_spent_us, view.stop_spent],
    ['spent_us', observed.spent_us, view.spent_us], ['budget_us', budget_us, view.budget_us]]
  return { run_id: observed.run_id, ledger_run_id: view.run_id, head: view.event_id, budget_us: view.budget_us, revision: Number(view.revision), cuts,
    differences: pairs.filter(([, left, right]) => left !== (right ?? null)).map(([name]) => name) }
}
