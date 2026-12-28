/**
 * Fold an observed stream into the run's first stop, its CPU account and its coverage. Reading only: the same fold
 * serves a live observer and a replay, starts nothing and holds no portfolio.
 *
 * The rules for boundaries, receipts and signals are the Kit's (`os_optics_kit/delivery/observations.py` and
 * `resources.py`), so a report and the ledger agree. What the Kit would refuse is listed under `problems` here.
 */
import {
  BOUNDARY_FLAGS, DIGEST, HOST_ACTIONS, SIGNAL_KINDS, canonical, isMicros, isObject, isToken, type BoundaryFlag, type Channel, type EndRecord,
  type GapRecord, type ObservationRecord, type RefusalRecord, type SourceInfo, type StreamHeader, type StreamRecord,
} from './contract.ts'

export type StopKind = 'fatal_fault' | 'hard_boundary' | 'authority_ended' | 'terminal_request' | 'other_return' | 'closed'
export type BoundaryResult = 'running' | 'unknown' | StopKind
export type Flags = Readonly<Record<BoundaryFlag, boolean | null>>

const STOP_OF: Readonly<Record<Exclude<BoundaryFlag, 'pending'>, StopKind>> = Object.freeze({
  fatal: 'fatal_fault', hard: 'hard_boundary', authority_ended: 'authority_ended', waiting: 'terminal_request', returned: 'other_return',
})

/**
 * The first flag that decides. `pending` is what the fold itself knows to be outstanding, whatever the flag says, and
 * `waits` tells whether the boundary names a recorded request that no person answered.
 */
export function classifyBoundary(flags: Flags, facts: { pending: boolean; waits: boolean }): BoundaryResult {
  for (const flag of BOUNDARY_FLAGS) {
    const value = flag === 'pending' && facts.pending ? true : flags[flag]
    if (value === null) return 'unknown'
    if (!value) continue
    if (flag === 'pending') return 'running'
    if (flag === 'waiting' && !facts.waits) return 'unknown'
    return STOP_OF[flag]
  }
  return 'running'
}

/** The flags of a boundary's arguments, or undefined when one is missing or neither boolean nor null. */
export function boundaryFlags(args: Readonly<Record<string, unknown>>): Flags | undefined {
  const known = BOUNDARY_FLAGS.every(flag => args[flag] === null || typeof args[flag] === 'boolean')
  return known ? Object.fromEntries(BOUNDARY_FLAGS.map(flag => [flag, args[flag]])) as Flags : undefined
}

const ACTIVE: ReadonlySet<string> = new Set(['pending', 'running', 'cancelling'])
const TERMINAL: ReadonlySet<string> = new Set(['succeeded', 'failed', 'cancelled', 'transient'])

/** An optional field that is null counts as absent. */
const given = (value: unknown): boolean => value !== undefined && value !== null
const READING: ReadonlySet<string> = new Set(['quantity', 'unit', 'value', 'field', 'axis', 'wavelength_nm'])
/** Typed raw readings. The Kit also knows the unit of each quantity and has the last word. */
const readings = (value: unknown): boolean => Array.isArray(value) && value.every(item => isObject(item) && Object.keys(item).every(key => READING.has(key))
  && typeof item.quantity === 'string' && typeof item.unit === 'string' && (item.value === null || typeof item.value === 'number'))

interface Job { status: string; attempt: number; execution: string | null; input: string | null; /** End of the first attempt. */ ready?: number }
interface Execution { job: string; attempt: number; started: number; user: number; system: number; wall: number; status: string }
interface Call { /** Null when the host reported the call without its caller. */ actor: string | null; model: string | null; started_us: number; ended_us: number | null; provider_us: number | null }
interface Logical { kind: string; body: string; request: string | null; sender: string | null; at_us: number; transmissions: number }

export interface Stop { readonly kind: StopKind; readonly source_id: string; readonly at_us: number; readonly spent_us: number }
export interface Problem { readonly source_id: string | null; readonly code: string }

/** One piece of evidence: when it arrived, who read it first and the first decision that rests on it. */
export interface EvidenceUse {
  readonly evidence: string
  readonly arrived_us: number
  read: { source_id: string; at_us: number } | null
  decided: { source_id: string; at_us: number } | null
}

const CHANNEL_OF: Readonly<Record<string, Channel>> = Object.freeze({
  'history-loaded': 'messages', 'call-input': 'model-calls', 'model-context': 'model-calls',
  authorize: 'authorization', signal: 'signals', 'question-text': 'signals', boundary: 'boundary', 'run-state': 'boundary', settle: 'boundary', receipt: 'receipts',
  job: 'team', cancel: 'team', retry: 'team', 'job-source': 'team', 'job-design': 'team', 'job-unsettled': 'team', record: 'team', 'kit-command': 'tools',
  assign: 'team', delegate: 'team', reassign: 'team', 'finish-task': 'team', task: 'team', 'call-start': 'model-calls', 'call-end': 'model-calls',
  invite: 'reviews', packet: 'reviews', judgment: 'reviews', init: 'delivery', add: 'delivery', remove: 'delivery', replace: 'delivery',
  restore: 'delivery', close: 'delivery', candidate: 'delivery', decision: 'delivery', observe: 'delivery',
  'call-route': 'model-calls', 'call-outcome': 'model-calls', 'call-wait': 'queue', 'review-material': 'reviews', 'review-late': 'reviews', 'model-request': 'model-calls',
  'model-response': 'model-calls', 'model-attempt': 'model-calls', 'model-retry': 'retries',
  'model-retry-started': 'retries', message: 'messages', 'tool-call': 'tools', 'tool-result': 'tools', queue: 'queue',
  'host-job': 'queue', compaction: 'compression', 'child-start': 'children', 'child-end': 'children', 'child-registered': 'children',
  artifact: 'artifacts',
})
/** Records with no channel of their own. */
const CONTEXT: ReadonlySet<string> = new Set(['run-start', 'session', 'turn-start', 'turn-end', 'step-start', 'agent-status', 'approval', 'command'])

const HOST_ONLY: ReadonlySet<string> = new Set([...HOST_ACTIONS, 'run-state'])
/** The post that owns the portfolio, alone or as the head of a team. */
const OWNERS: ReadonlySet<string> = new Set(['designer', 'lead'])
/** Work that nobody may begin once the run has ended. */
const BEGINS: ReadonlySet<string> = new Set(['job', 'retry', 'call-start'])
const EVIDENCE: ReadonlySet<string> = new Set(['receipt', 'tool-result'])
const READERS: ReadonlySet<string> = new Set(['observe', 'model-response'])
const DECISIONS: ReadonlySet<string> = new Set(['decision', 'tool-call', 'message'])

export class RunState {
  readonly runId: string
  readonly budget: number | null
  readonly wallLimit: number | null
  readonly sources: SourceInfo[]
  readonly records = new Map<string, ObservationRecord>()
  readonly jobs = new Map<string, Job>()
  readonly executions = new Map<string, Execution>()
  readonly calls = new Map<string, Call>()
  readonly signals = new Map<string, Logical>()
  readonly transmissions = new Set<string>()
  readonly problems: Problem[] = []
  readonly gaps: GapRecord[] = []
  readonly refused: RefusalRecord[] = []
  readonly evidence = new Map<string, EvidenceUse>()
  readonly unrecognized = new Map<string, number>()
  readonly denials: { source_id: string; actor: string; operation: string | null; code: string | null }[] = []
  readonly artifacts: { kind: string; sha256: string; source_id: string }[] = []
  /** Boundary readings in order, the unknown ones included. */
  readonly boundaries: { source_id: string; at_us: number; result: BoundaryResult }[] = []
  private readonly seen = new Map<Channel, number>()
  private externalPending: boolean | null
  private scheduler: BoundaryResult | 'settled' | null = null
  /** Lost or contradictory evidence recorded before the first stop: it could have been an earlier stop. */
  private readonly doubts: Problem[] = []
  /** Charge committed before the record that ended the run, for a fault that shares the instant of a limit. */
  private chargedBefore = 0
  charged = 0
  /** After the stop the host reported outstanding or unknown work. The ledger takes no such event, the report does. */
  reopened = false
  /** Work charged at an instant before the stop arrived after it, so the charge at the stop is not known. */
  cutUnknown = false
  /** The host said that nobody meters numerical work in this run. */
  private unmetered = false
  stop: Stop | null = null
  ended = false
  lastAt = 0

  constructor(header: Pick<StreamHeader, 'run_id' | 'budget_us' | 'wall_limit_us' | 'meter' | 'sources'>) {
    this.runId = header.run_id
    this.budget = header.budget_us
    this.wallLimit = header.wall_limit_us
    this.sources = [...header.sources]
    // As in the Kit: only a real host meter leaves outside work unknown until the host reports its scheduler.
    this.externalPending = header.meter === 'host' ? null : false
  }

  /** Work the stream itself shows as outstanding. */
  get pending(): boolean {
    return [...this.jobs.values()].some(job => ACTIVE.has(job.status)) || [...this.calls.values()].some(call => call.ended_us === null)
  }

  get reconciled(): boolean {
    return !this.pending && this.externalPending === false && this.scheduler !== 'unknown'
  }

  /** Whether a request was recorded and no person answered it. */
  waits(request: unknown): boolean {
    return typeof request === 'string' && this.signals.get(request)?.kind === 'request'
      && ![...this.signals.values()].some(signal => signal.request === request && signal.sender === 'human')
  }

  apply(record: StreamRecord): void {
    if (record.type === 'run') return
    if (record.type === 'end') { this.ended = true; return }
    if (record.type === 'gap') { this.gaps.push(record); this.lost(record); return }
    if (record.type === 'refused') { this.refused.push(record); this.doubt(record.source_id, record.code); return }
    this.observe(record)
  }

  /** Lost evidence can only hide a stop if it could have carried one. */
  private lost(record: GapRecord): void {
    if (record.channel === null || record.channel === 'boundary' || record.channel === 'receipts' || record.channel === 'signals') this.doubt(null, record.code)
  }

  private doubt(source_id: string | null, code: string): void {
    if (!this.stop) this.doubts.push({ source_id, code })
  }

  /** A record the Kit would not accept. Its claim counts for nothing. */
  private problem(record: ObservationRecord, code: string, doubtful = true): void {
    this.problems.push({ source_id: record.source_id, code })
    if (doubtful) this.doubt(record.source_id, code)
  }

  private observe(record: ObservationRecord): void {
    const { source_id, at_us, action, args, actor } = record
    this.records.set(source_id, record)
    this.lastAt = Math.max(this.lastAt, at_us)
    const channel = CHANNEL_OF[action]
    if (channel) this.seen.set(channel, (this.seen.get(channel) ?? 0) + 1)
    else if (!CONTEXT.has(action)) this.unrecognized.set(action, (this.unrecognized.get(action) ?? 0) + 1)
    if (record.missing_causes) this.problem(record, 'CAUSE_MISSING')
    // Nobody in the team can attest its own spend, stop or answer. Such a claim is listed and changes nothing.
    if (HOST_ONLY.has(action) && record.role !== 'host') return this.problem(record, 'HOST_REQUIRED', false)
    // The conversation that closed the delivery still says so in one more answer.
    if (this.stop && BEGINS.has(action) && !(action === 'call-start' && this.stop.kind === 'closed')) this.problem(record, 'AFTER_STOP', false)
    this.link(record)
    const text = (key: string): string | null => (typeof args[key] === 'string' ? args[key] as string : null)
    switch (action) {
      case 'run-start':
        if ((args.coverage as { numerical?: unknown } | undefined)?.numerical === 'unmetered') this.unmetered = true
        break
      case 'authorize':
        if (args.allowed === false) this.denials.push({ source_id, actor, operation: text('operation'), code: text('code') })
        break
      case 'job':
        if (!isToken(args.job) || this.jobs.has(args.job)) this.problem(record, 'JOB_INVALID')
        else this.jobs.set(args.job, { status: 'pending', attempt: 1, execution: null, input: text('input_sha256') })
        break
      case 'cancel': {
        const job = this.jobs.get(text('job') ?? '')
        if (job && ACTIVE.has(job.status) && job.status !== 'cancelling') job.status = 'cancelling'
        else this.problem(record, 'ATTEMPT_INVALID', false)
        break
      }
      case 'retry': {
        const job = this.jobs.get(text('job') ?? '')
        if (job && job.status === 'transient' && job.attempt === 1) Object.assign(job, { status: 'pending', attempt: 2, execution: null })
        else this.problem(record, 'RETRY_DENIED', false)
        break
      }
      case 'call-start':
        if (!isToken(args.call) || !isMicros(args.started_us) || this.calls.has(args.call)) this.problem(record, 'CALL_INVALID')
        else this.calls.set(args.call, { actor: record.role === 'host' ? null : actor, model: text('model'), started_us: args.started_us, ended_us: null, provider_us: null })
        break
      case 'call-end': {
        const call = this.calls.get(text('call') ?? '')
        // Only the caller or the host can say that a call is over.
        if (!call || (call.actor !== null && call.actor !== actor && record.role !== 'host') || call.ended_us !== null || !isMicros(args.ended_us) || args.ended_us < call.started_us) this.problem(record, 'CALL_INVALID')
        else { call.ended_us = args.ended_us; call.provider_us = isMicros(args.provider_us) ? args.provider_us : null }
        break
      }
      case 'receipt': this.receipt(record); break
      case 'signal': this.signal(record); break
      case 'boundary': case 'run-state': this.boundary(record); break
      case 'settle':
        if (this.stop && args.pending !== undefined) this.reopened = args.pending !== false
        if (!this.stop || args.pending !== false || this.pending) this.problem(record, 'WORK_PENDING', false)
        else { this.externalPending = false; this.scheduler = 'settled' }
        break
      case 'close':
        if (!OWNERS.has(record.role ?? '')) this.problem(record, 'OWNER_REQUIRED', false)
        else if (this.stop) break
        else if (this.reconciled) this.end(record, 'closed')
        // The delivery may have ended here, so no later stop is certain to be the first.
        else this.problem(record, 'WORK_PENDING')
        break
      case 'candidate': {
        const member = args.candidate as { key?: unknown } | undefined
        this.artifact('prescription', member?.key, source_id)
        break
      }
      case 'packet': case 'judgment': this.artifact('review-packet', args.delivery_sha256, source_id); break
      case 'artifact': this.artifact(text('kind') ?? 'file', args.sha256, source_id); break
      default:
    }
  }

  private artifact(kind: string, sha256: unknown, source_id: string): void {
    if (typeof sha256 !== 'string' || !DIGEST.test(sha256)) return
    if (!this.artifacts.some(item => item.kind === kind && item.sha256 === sha256)) this.artifacts.push({ kind, sha256, source_id })
  }

  private link(record: ObservationRecord): void {
    const at = { source_id: record.source_id, at_us: record.at_us }
    if (READERS.has(record.action)) {
      for (const cause of record.causes) {
        const use = this.evidence.get(cause)
        if (use) use.read ??= at
      }
    } else if (DECISIONS.has(record.action)) {
      for (const use of this.evidence.values()) if (use.read && !use.decided && record.causes.includes(use.read.source_id)) use.decided = at
    }
    const live = record.action === 'receipt' && record.args.status === 'running'
    if (EVIDENCE.has(record.action) && !live) {
      this.evidence.set(record.source_id, { evidence: record.source_id, arrived_us: record.at_us, read: null, decided: null })
    }
  }

  private receipt(record: ObservationRecord): void {
    const { args } = record
    const { job: name, execution: key, attempt, status, input_sha256: input, started_us: started } = args
    if (args.verified !== true) return this.problem(record, 'UNMETERED')
    if (args.run_id !== this.runId) return this.problem(record, 'RUN_MISMATCH')
    if (!isToken(name) || !isToken(key) || !isMicros(attempt) || attempt < 1 || typeof input !== 'string' || !DIGEST.test(input)
      || !isMicros(started) || !isMicros(args.user_us) || !isMicros(args.system_us) || !isMicros(args.wall_us)
      || (given(args.step) && !isMicros(args.step)) || (given(args.result_sha256) && !(typeof args.result_sha256 === 'string' && DIGEST.test(args.result_sha256)))
      || (given(args.measurements) && !readings(args.measurements))) {
      return this.problem(record, 'RECEIPT_INVALID')
    }
    const terminal = TERMINAL.has(status as string)
    if ((!terminal && status !== 'running') || (given(args.reconciled) && args.reconciled !== terminal)
      || (status === 'transient' && (args.reconciled !== true || given(args.result_sha256)))
      || (status === 'running' && given(args.result_sha256)) || (given(args.measurements) && status !== 'succeeded')
      || (status === 'succeeded' && !given(args.result_sha256))) {
      return this.problem(record, 'ATTEMPT_INVALID')
    }
    const job: Job = { status: 'pending', attempt: 1, execution: null, input, ...this.jobs.get(name) }
    const issued = this.jobs.has(name) && job.attempt === attempt
    // The dispatch of a second attempt may come from a source nobody connected. The receipt still proves the spend.
    if (job.status === 'transient' && job.attempt === 1 && attempt === 2) Object.assign(job, { status: 'pending', attempt: 2, execution: null })
    if (!ACTIVE.has(job.status) || job.attempt !== attempt) return this.problem(record, 'ATTEMPT_INVALID')
    if (job.input !== null && job.input !== input) return this.problem(record, 'INPUT_CHANGED')
    if (job.ready !== undefined && started < job.ready) return this.problem(record, 'INTERVAL_INVALID')
    const before = this.executions.get(key)
    if (before ? job.execution !== key || before.job !== name || before.attempt !== attempt || before.started !== started || before.status !== 'running'
      : job.execution !== null) return this.problem(record, 'EXECUTION_REUSED')
    const now = { user: args.user_us, system: args.system_us, wall: args.wall_us }
    if (before && (now.user < before.user || now.system < before.system || now.wall < before.wall)) return this.problem(record, 'SPEND_INVALID')
    const charge = now.user + now.system - (before ? before.user + before.system : 0)
    this.executions.set(key, { job: name, attempt, started, ...now, status: status as string })
    job.execution = key
    if (terminal || job.status !== 'cancelling') job.status = status as string
    if (status === 'transient') job.ready = started + now.wall
    this.jobs.set(name, job)
    this.charged += charge
    if (this.stop && charge > 0 && record.at_us < this.stop.at_us) {
      this.cutUnknown = true
      this.problems.push({ source_id: record.source_id, code: 'EARLIER_CHARGE' })
      // The limit may have ended the run before the stop that was recorded first.
      if (this.budget !== null && this.charged >= this.budget && this.stop.kind !== 'hard_boundary') this.doubts.push({ source_id: record.source_id, code: 'EARLIER_STOP' })
    }
    // Issued before a limit or fault, an execution may still start after it.
    if (this.stop && !before && !issued && started >= this.stop.at_us) this.problem(record, 'AFTER_STOP', false)
    // A stop other than a fault or a limit says that nothing was outstanding. A first receipt after it can disprove that.
    if (this.stop && !before && started < this.stop.at_us && this.stop.kind !== 'fatal_fault' && this.stop.kind !== 'hard_boundary') {
      if (!terminal || Math.min(record.at_us, started + now.wall) > this.stop.at_us) {
        this.problems.push({ source_id: record.source_id, code: 'STOP_CONTRADICTED' })
        this.doubts.push({ source_id: record.source_id, code: 'STOP_CONTRADICTED' })
      } else if (charge > 0 && !this.cutUnknown) {
        this.cutUnknown = true
        this.problems.push({ source_id: record.source_id, code: 'EARLIER_CHARGE' })
      }
    }
    if (status === 'succeeded') this.artifact('result', args.result_sha256, record.source_id)
    if (this.budget !== null && this.charged >= this.budget && !this.stop) this.end(record, 'hard_boundary', this.charged - charge)
  }

  private signal(record: ObservationRecord): void {
    const { args, at_us } = record
    const { kind, logical_id: logical, transmission, recipient } = args
    if (!SIGNAL_KINDS.includes(kind as never) || !isToken(logical) || !isToken(transmission) || !['user', 'team', 'host'].includes(recipient as string)) {
      return this.problem(record, 'SIGNAL_INVALID')
    }
    const refers = kind === 'reply' || kind === 'blocked' || kind === 'unblocked'
    const speaks = ['request', 'reply', 'final', 'automatic-continuation'].includes(kind as string)
    if ((kind === 'request' && recipient !== 'user') || (kind === 'reply' && args.sender !== 'human' && args.sender !== 'host')
      || (kind !== 'reply' && given(args.sender)) || (!refers && given(args.request_id))
      || (speaks && (typeof args.text !== 'string' || args.text.trim() === '' || args.text.includes('\0')))
      || (refers && this.signals.get(args.request_id as string)?.kind !== 'request')) return this.problem(record, 'SIGNAL_INVALID')
    const { transmission: _transport, ...said } = args
    const body = canonical(said)
    const known = this.signals.get(logical)
    if (known && known.body !== body) return this.problem(record, 'SIGNAL_CONFLICT')
    // A transport unit carries one logical act. Seen twice, or mirrored under another transmission, it is still one.
    if (!known && this.transmissions.has(transmission)) return this.problem(record, 'TRANSMISSION_REUSED', false)
    if (!this.transmissions.has(transmission) && known) known.transmissions++
    this.transmissions.add(transmission)
    if (!known) {
      this.signals.set(logical, { kind: kind as string, body, request: refers ? args.request_id as string : null,
        sender: kind === 'reply' ? args.sender as string : null, at_us, transmissions: 1 })
    }
  }

  private boundary(record: ObservationRecord): void {
    const flags = boundaryFlags(record.args)
    if (!flags || (given(record.args.request_id) && !isToken(record.args.request_id))) return this.problem(record, 'BOUNDARY_INVALID')
    const { at_us, source_id } = record
    const result = classifyBoundary(flags, { pending: this.pending, waits: this.waits(record.args.request_id) })
    this.boundaries.push({ source_id, at_us, result })
    if (this.stop) {
      this.reopened = flags.pending !== false
      if (flags.pending === false && !this.pending && !this.reconciled) { this.externalPending = false; this.scheduler = 'settled' }
      // At one instant a fault outranks the limit, whichever of the two records was serialized first.
      if (result === 'fatal_fault' && this.stop.kind === 'hard_boundary' && at_us === this.stop.at_us) {
        this.stop = { kind: result, source_id, at_us, spent_us: this.chargedBefore }
        this.externalPending = flags.pending
      } else if (result !== 'running' && result !== 'unknown' && at_us < this.stop.at_us) {
        this.problems.push({ source_id, code: 'EARLIER_STOP' })
        this.doubts.push({ source_id, code: 'EARLIER_STOP' })
      }
      return
    }
    this.scheduler = result
    this.externalPending = flags.pending
    if (result === 'running' || result === 'unknown') return
    // The host denies a limit that the run's own clock had already passed.
    if (this.wallLimit !== null && at_us > this.wallLimit && flags.hard === false && result !== 'fatal_fault') this.problem(record, 'WALL_LIMIT_UNREPORTED')
    this.end(record, result)
  }

  private end(record: ObservationRecord, kind: StopKind, before = this.charged): void {
    this.stop = { kind, source_id: record.source_id, at_us: record.at_us, spent_us: this.charged }
    this.chargedBefore = before
  }

  channels(): Record<string, 'observed' | 'none' | 'unavailable'> {
    const declared = new Set(this.sources.flatMap(source => source.channels))
    const out: Record<string, 'observed' | 'none' | 'unavailable'> = {}
    for (const channel of new Set<Channel>([...Object.values(CHANNEL_OF), ...declared])) {
      out[channel] = this.seen.has(channel) ? 'observed' : declared.has(channel) && !(channel === 'receipts' && this.unmetered) ? 'none' : 'unavailable'
    }
    return out
  }

  get doubtful(): readonly Problem[] { return this.doubts }
}
