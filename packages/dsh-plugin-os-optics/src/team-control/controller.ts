/**
 * The policy of one managed run, independent of the runtime that hosts it: who may do what, when a model call may
 * start, what a reviewer sees, what a numerical job is charged, and the events that report all of it.
 *
 * `install.ts` calls it at the runtime's real dispatch points and implements {@link TeamHost}. Every decision is taken
 * and reported here before its side effect.
 */
import { CallGate, type Admission } from './call-gate.ts'
import { canonicalDigest, canonicalJson, frozenCopy, sha256, sortedJson } from './canonical.ts'
import { RESERVED_POSTS, SECRETARY, type Capabilities } from './capabilities.ts'
import {
  DIGEST, HOST_ACTOR, JOB_KINDS, PROVIDER_GRACE_MS, PUBLIC_TEXT_MAX, RunControlError, TOKEN,
  type Coverage, type DeliveryProvider, type DeliveryStart, type DesignPost, type DiagnosticArgs, type FrozenPackets, type JobKind, type LedgerArgs,
  type NumericalProvider, type NumericalRequest, type Observe, type RecordPart, type Receipt, type ReviewKind, type ReviewPacketProvider, type Role, type RunEvent, type RunManifest, type RunReport,
} from './contract.ts'
import { buildPackets, checkPackets, PacketError, ranked, RUNTIME_OMITS, runtimeOmits, validReadings, type Evidence, type Material, type Packets } from './review-packet.ts'

/** What the controller needs from the runtime. */
export interface TeamHost {
  /** Monotonic microseconds from any fixed origin. */
  now(): number
  /** An identity for a fresh instance that nothing used before. */
  newInstance(): string
  /** Start a fresh instance. `done` settles when it has ended. */
  start(spec: { instance: string; name: string; label: string; kind: 'post' | 'review'; prompt: string; signal: AbortSignal }):
    Promise<{ done: Promise<unknown> }>
  /** Deliver a message to an instance and wake it if it is idle. */
  send(from: string, to: string, text: string, signal: AbortSignal): Promise<void>
  /** Stop an instance for good and wait until it does nothing any more. */
  retire(instance: string): Promise<void>
  /** Stop these instances. It resolves once each has ended and the lead has the notice of it. */
  dismiss(instances: readonly string[]): Promise<void>
  /** Stop every agent of the run. */
  stopAll(reason: string): void
}

export interface Route { readonly provider: string; readonly model: string; readonly effort: string | null; readonly purpose: string }

/** What one request hands to the model, as text. */
export interface Outbound {
  readonly system: string
  readonly tools: readonly string[]
  readonly messages: readonly { readonly role: string; readonly text: string }[]
  /** Digest of the whole request. */
  readonly sha256: string
}

/** One admitted model call. */
export interface Call {
  readonly id: string
  readonly instance: string
  /** The request about to go out. For a reviewer it throws when the request is not exactly what that stage may show. */
  sends(request: Outbound): void
  /** @param failed - the model or the way to it failed, and `outcome` is the code of that. A call that was stopped did not fail. */
  end(outcome: string, failed?: boolean): void
}

export interface HistoryEntry { readonly seq: number; readonly from: string; readonly kind: string; readonly text: string }

type Verdict = LedgerArgs['judgment']['verdict']
type Stage = LedgerArgs['judgment']['stage']

interface Instance {
  readonly id: string
  readonly role: Role
  readonly name: string
  readonly review?: Review
  live: boolean
  lastEvent?: string
  /** The event that gave it its post. */
  assigned?: string
  /** Its latest call in the conversation, which is its current step. */
  step?: string
  /** Receipts whose results it has read, and those of them that no `observe` names yet. */
  readonly read: Set<string>
  readonly unreported: Set<string>
  /** Why its last model call failed. Absent once the model has answered it again. */
  modelFailure?: string
  /** `observe` events since the last step in which it started a job. */
  observed: string[]
  /** That step, and what it had observed before. */
  decided?: { readonly step: string | undefined; readonly basis: readonly string[] }
}
interface Post { instance: string | null; dissolved: boolean }
interface Task { readonly id: string; post: DesignPost; readonly brief: string; /** What the lead added to it since. */ readonly followUps: string[]; done: boolean; event: string }
interface Job { readonly id: string; readonly kind: JobKind; readonly event: string; readonly task: string | undefined; terminal: boolean; charged: number
  /** Whether the provider has reported anything of it. Until then it may still wait for a free place. */
  started: boolean
  /** Aborts when the job lost its task before it started. */
  readonly withdrawn: AbortController }
/** What is known of one attempt. */
interface Track {
  /** The highest counters seen, which are charged. */
  readonly counted: Record<'started_us' | 'user_us' | 'system_us' | 'wall_us', number>
  /** The last valid receipt, and the last one reported. */
  latest?: Receipt
  receipt?: Receipt
  last: string
  failed?: Error
}
/** What a numerical job acts on, fixed before anything is prepared for it. No other task ever takes its place. */
export interface JobTicket { readonly instance: string; /** Absent for the owner's own work. */ readonly task?: { readonly id: string } }
export type JobInput = Pick<NumericalRequest, 'kind' | 'input_sha256' | 'input_document' | 'inputs' | 'environment' | 'argv' | 'launch' | 'cwd'>
  & { readonly source?: Pick<DiagnosticArgs['job-source'], 'call' | 'launched' | 'designs'> }

/** Only a directly named operation gets an exclusive charge. Never infer it from a script name or the team's job label. */
export function jobOperation(argv: readonly string[]): string {
  const [program, command, subcommand] = argv
  if (argv.some(word => ['--plan-only', '--verify-seed', '--describe', '--help', '-h'].includes(word))) return 'other'
  if (program === 'os-optics' && command === 'project' && subcommand === 'evaluate') return 'nominal'
  if (program !== 'os-optics-kit') return 'other'
  if (command === 'dfx' && subcommand === 'check') return 'dfx'
  if (command === 'tolerance') {
    if (argv.includes('--draw-only')) return 'tolerance-sampling'
    return argv.includes('--replay-samples') ? 'tolerance-evaluation' : 'mixed'
  }
  if (command === 'edit') return 'edit'
  if (command === 'study' && subcommand === 'imaging' && argv[3] === 'evaluate') return 'nominal'
  // A search can include tolerance and other internal evaluations. Its receipt cannot partition their costs.
  if (command === 'optimize' || command === 'sweep') return 'mixed'
  return 'other'
}
interface Judgment { readonly stage: Stage; readonly verdict: Verdict; readonly finding: string }
interface Review {
  readonly id: string
  readonly kind: ReviewKind
  /** Empty until they are ready. */
  packets: Partial<Record<Stage, string>>
  /** The runtime's own line beside a provider's packet. */
  supplement?: string
  readonly cut: string | null
  readonly source: 'runtime' | 'provider'
  omits: readonly string[]
  readonly delivered: Partial<Record<Stage, string>>
  readonly judgments: Judgment[]
  readonly late: string[]
  readonly invite: string
}
interface OpenCall { readonly id: string; readonly instance: string; readonly start: string; readonly admission: Admission; streamed?: string
                     /** The stage whose material this call's request holds, until the outcome is known. */
                     material?: { readonly stage: Stage; readonly sha256: string; readonly request: string } }

export const NEUTRAL_REPLY = 'User unavailable.'
const POST_NAME = /^[a-z][a-z0-9-]{0,31}$/

const denied = (code: string, message: string): RunControlError => new RunControlError(code, message)
/** A text that fits, or its start with a note that says it was cut. */
function fit(text: string): string {
  if (text.length <= PUBLIC_TEXT_MAX) return text
  const note = `\n[cut: the whole text has ${text.length} characters]`
  return text.slice(0, PUBLIC_TEXT_MAX - note.length).replace(/[\uD800-\uDBFF]$/, '') + note
}

/** `work`, or an error once `signal` has aborted and `graceMs` more have passed. What the work does later is ignored. */
function within<T>(work: Promise<T>, signal: AbortSignal, graceMs: number, late: () => Error): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let timer: NodeJS.Timeout | undefined
    const stopped = (): void => { timer = setTimeout(() => { reject(late()) }, graceMs) }
    const clear = (): void => { clearTimeout(timer); signal.removeEventListener('abort', stopped) }
    work.then((value) => { clear(); resolve(value) }, (error: unknown) => { clear(); reject(error as Error) })
    if (signal.aborted) stopped()
    else signal.addEventListener('abort', stopped, { once: true })
  })
}

const enroll = (id: string, role: Role, name: string, more: Partial<Instance> = {}): Instance =>
  ({ id, role, name, live: true, read: new Set(), unreported: new Set(), observed: [], ...more })

const token = (text: string): string => text.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[^A-Za-z0-9]+/, '').slice(0, 128) || 'unknown'

export class RunController {
  readonly gate: CallGate
  /** Aborts when the run closes. */
  readonly stopped = new AbortController()
  private readonly instances = new Map<string, Instance>()
  private readonly posts = new Map<DesignPost, Post>()
  private readonly tasks = new Map<string, Task>()
  /** Reviews in progress. */
  private readonly reviews = new Map<string, Review>()
  private readonly jobs = new Map<string, Job>()
  /** The attempt each execution ID belongs to. A program measured once cannot stand for two jobs. */
  private readonly executions = new Map<string, string>()
  /** Every settled job, in order. */
  private readonly evidence: Evidence[] = []
  /** What the review packets of this run leave out, so far. */
  private readonly omits = new Set<string>()
  /** Tasks that left an instance's post, by instance and task: it learns of them at its next step. */
  private readonly notices = new Map<string, Set<string>>()
  private readonly events: RunEvent[] = []
  private readonly history: HistoryEntry[] = []
  /** What the secretary keeps. */
  private readonly records = new Map<RecordPart, string>()
  /** The receipt behind a history entry, by its seq. No agent sees it. */
  private readonly receipts = new Map<number, string>()
  private readonly calls = new Map<string, OpenCall>()
  private readonly missing = new Set<string>()
  private readonly sinks = new Set<Observe>()
  private readonly counters = new Map<string, number>()
  private observer: Coverage['observer'] = 'absent'
  private numerical: NumericalProvider | undefined
  private packets: ReviewPacketProvider | undefined
  private delivery: DeliveryProvider | undefined
  /** The owner has closed the delivery. */
  private delivered = false
  /** Set while a call that closes the delivery runs. */
  private closing: Promise<void> | undefined
  /** Resolve at the next end of a model call. */
  private waiting: (() => void)[] = []
  /** Why a connected plugin does not let this run start. */
  private refusal: Error | undefined
  private route: Pick<Route, 'provider' | 'model' | 'effort'> | undefined
  private seeded = false
  private brief = ''
  private zero: number | undefined
  private at = 0
  private spent = 0
  private closed: RunControlError | undefined
  /** Set at the end; nothing is reported after it. */
  private finished = false
  private failed = false
  private membership: Promise<unknown> = Promise.resolve()

  readonly manifest: RunManifest
  readonly rights: Capabilities
  private readonly host: TeamHost

  constructor(manifest: RunManifest, rights: Capabilities, host: TeamHost) {
    this.manifest = manifest
    this.rights = rights
    this.host = host
    this.gate = new CallGate(rights.maxCalls)
    for (const post of rights.posts) this.posts.set(post, { instance: null, dissolved: false })
  }

  get metered(): boolean { return this.manifest.meter !== 'manual' }
  /** Whether a delivery ledger is connected. */
  get delivers(): boolean { return this.delivery !== undefined }
  get stop(): RunControlError | undefined { return this.closed }

  // ---- connections

  /** Attach a passive sink. It first receives everything reported so far. */
  observe(sink: Observe): () => void {
    if (this.observer !== 'failed') this.observer = 'attached'
    this.sinks.add(sink)
    for (const event of [...this.events]) this.deliver(sink, event)
    return () => {
      if (this.sinks.delete(sink) && this.sinks.size === 0 && this.observer === 'attached' && !this.finished) this.observer = 'detached'
    }
  }

  provideNumerical(provider: NumericalProvider): void {
    if (!this.metered) throw denied('PROVIDER_UNEXPECTED', 'this run has meter "manual"')
    if (provider.meter !== this.manifest.meter) {
      throw denied('PROVIDER_MISMATCH', `the run needs a ${this.manifest.meter} meter, but ${provider.name} is ${provider.meter}`)
    }
    if (this.numerical !== undefined) throw denied('PROVIDER_EXISTS', 'a numerical provider is already connected')
    this.numerical = provider
  }

  providePackets(provider: ReviewPacketProvider): void {
    if (this.packets !== undefined) throw denied('PROVIDER_EXISTS', 'a review packet provider is already connected')
    this.packets = provider
  }

  provideDelivery(provider: DeliveryProvider): void {
    if (!this.metered) throw denied('PROVIDER_UNEXPECTED', 'this run has meter "manual"')
    if (this.delivery !== undefined) throw denied('PROVIDER_EXISTS', 'a delivery provider is already connected')
    this.delivery = provider
  }

  /** A plugin that this run needs cannot do its part, so the run must not start. */
  refuseStart(error: unknown): void { this.refusal ??= error instanceof Error ? error : new Error('a plugin refused the run') }

  /** Get the providers ready before time zero. `start` is asked for only when a delivery has to be issued. */
  async prepare(start: () => Promise<DeliveryStart>): Promise<void> {
    this.assertReady()
    await this.numerical?.prepare?.()
    if (this.delivery !== undefined) await this.delivery.issue(await start())
  }

  /** Fail before any model call when a control the manifest requires is not there. */
  assertReady(): void {
    if (this.refusal !== undefined) throw this.refusal
    if (this.metered && this.numerical === undefined) {
      throw denied('NUMERICAL_PROVIDER_REQUIRED', `meter "${this.manifest.meter}" needs a numerical provider, and none is connected`)
    }
  }

  private deliver(sink: Observe, event: RunEvent): void {
    const failed = (): void => {
      this.sinks.delete(sink)
      this.observer = 'failed'
    }
    try {
      const result = sink(event)
      if (result !== undefined) void Promise.resolve(result).catch(failed)
    } catch {
      failed()
    }
  }

  private next(prefix: string): string {
    const n = (this.counters.get(prefix) ?? 0) + 1
    this.counters.set(prefix, n)
    return `${prefix}${n}`
  }

  private time(): number {
    if (this.zero === undefined) return 0
    this.at = Math.max(this.at, Math.floor(this.host.now() - this.zero))
    return this.at
  }

  private emit<A extends RunEvent['action']>(action: A, args: (LedgerArgs & DiagnosticArgs)[A],
                                             options: { actor?: string; causes?: (string | undefined)[] } = {}): string {
    const actor = options.actor ?? HOST_ACTOR
    const event = frozenCopy({
      run_id: this.manifest.run_id, source_id: this.next('e'), at_us: this.time(), actor,
      role: this.instances.get(actor)?.role ?? 'host', action, args,
      causes: [...new Set((options.causes ?? []).filter(cause => cause !== undefined))],
    }) as unknown as RunEvent
    this.events.push(event)
    for (const sink of [...this.sinks]) this.deliver(sink, event)
    return event.source_id
  }

  private authorize(actor: string, operation: string, target?: string): string {
    return this.emit('authorize', { operation, allowed: true, ...(target === undefined ? {} : { target: token(target) }) },
      { actor, causes: [this.instances.get(actor)?.lastEvent] })
  }

  private refuse(actor: string, operation: string, code: string, message: string, target?: string): RunControlError {
    this.emit('authorize', { operation, allowed: false, code, ...(target === undefined ? {} : { target: token(target) }) },
      { actor, causes: [this.instances.get(actor)?.lastEvent] })
    return denied(code, message)
  }

  /** @param receipt - the event of the verified result the entry holds. */
  private record(from: string, kind: string, text: string, receipt?: string): void {
    const seq = this.history.push({ seq: this.history.length + 1, from, kind, text })
    if (receipt !== undefined) this.receipts.set(seq, receipt)
  }

  // ---- the run

  /** Register the top-level conversation. It holds the owner's post for the whole run. */
  adoptRoot(instance: string): void {
    if (this.posts.get(this.rights.owner)!.instance !== null) throw denied('ROOT_EXISTS', 'a managed run has one top-level conversation')
    this.instances.set(instance, enroll(instance, this.rights.owner, 'lead'))
    this.posts.get(this.rights.owner)!.instance = instance
  }

  /** The assignment reaches the team now: time zero. */
  commission(brief: string): void {
    this.assertReady()
    const root = this.posts.get(this.rights.owner)!.instance
    if (root === null) throw denied('ROOT_MISSING', 'no top-level conversation')
    this.brief = brief
    this.zero = this.host.now()
    const start = this.emit('run-start', {
      utc: new Date().toISOString(), clock: 'process-monotonic', arm: this.manifest.arm, owner: this.rights.owner,
      posts: [...this.posts.keys()], max_calls: { requested: this.manifest.max_calls, effective: this.gate.limit },
      model_ref: this.manifest.model_ref, coverage: this.coverage(),
      ...(this.manifest.assignment === undefined ? {} : { assignment: { requested: this.manifest.assignment, effective: {
        roster: this.manifest.assignment.roster, execution: this.rights.ownerExecutes ? 'owner' as const : 'posts' as const, reviews: this.rights.reviews,
        secretary: this.rights.secretary, reorganize: this.rights.reorganize } } }),
    })
    const owner = this.instances.get(root)!
    owner.lastEvent = owner.assigned = this.emit('assign', { post: this.rights.owner, previous: null, instance: root }, { causes: [start] })
  }

  /** A native compaction may precede the first live conversation. Pin both to the launcher's selection. */
  historyLoaded(receipt: DiagnosticArgs['history-loaded'], route: Pick<Route, 'provider' | 'model' | 'effort'>): void {
    this.route = route
    this.seeded = true
    this.emit('history-loaded', receipt)
  }

  callInput(call: Call, refs: () => Omit<DiagnosticArgs['call-input'], 'call'>): void {
    if (this.seeded) this.emit('call-input', { call: call.id, ...refs() }, { actor: call.instance })
  }

  /** Stop all work for good. The first reason stands. */
  close(code: string, message: string): void {
    if (this.closed !== undefined) return
    this.closed = denied(code, message)
    const denial = this.emit('authorize', { operation: 'continue', allowed: false, code })
    // For the CPU budget the receipt that reached it is the evidence.
    if (code !== 'CPU_BUDGET_REACHED') {
      this.emit('run-state', { fatal: false, hard: true, pending: this.busy, authority_ended: null, waiting: false, returned: false, reason: code }, { causes: [denial] })
    }
    this.gate.close(this.closed)
    this.stopped.abort(this.closed)
    this.host.stopAll(message)
  }

  /** Whether a job or a model call is open. */
  private get busy(): boolean { return this.jobs.size > 0 || this.calls.size > 0 }

  /** The top-level conversation handed back control, with its closing answer if it has one. */
  finish(failed: boolean, answer = ''): RunReport {
    this.failed = failed || this.closed !== undefined
    for (const call of [...this.calls.values()]) this.endCall(call, 'unfinished')
    if (!this.failed && answer.trim() !== '') {
      this.emit('signal', { kind: 'final', logical_id: this.next('answer'), transmission: this.next('tx'), recipient: 'user', text: fit(answer) })
    }
    // A model that is gone is the fault that ended the run. What any other failure means is for the reader of the run to say.
    const gone = this.modelFailure !== null && this.closed === undefined
    const unknown = failed && this.closed === undefined && !gone
    this.emit('run-state', {
      fatal: unknown ? null : gone, hard: this.closed !== undefined, pending: this.jobs.size > 0, authority_ended: unknown ? null : false, waiting: false, returned: true,
      reason: this.closed?.code ?? (gone ? 'model-failed' : failed ? 'ended-with-error' : 'returned'),
    })
    this.finished = true
    return this.report()
  }

  /** Why the owner's last model call failed, in a run that ended without a completed answer. */
  private get modelFailure(): string | null {
    return this.failed ? this.instances.get(this.posts.get(this.rights.owner)?.instance ?? '')?.modelFailure ?? null : null
  }

  /** Let the provider settle its ledger after the last event. */
  async settleDelivery(limitMs = DELIVERY_FINISH_MS): Promise<void> {
    if (this.delivery === undefined) return
    const limit = new AbortController()
    const timer = setTimeout(() => { limit.abort() }, limitMs)
    await within(Promise.resolve().then(() => this.delivery!.finish()), limit.signal, 0, () => denied('PROVIDER_UNRESPONSIVE', 'the delivery ledger was not settled in time'))
      .catch(() => { this.missing.add(LEDGER) })
    clearTimeout(timer)
  }

  // ---- the delivery ledger

  /**
   * While the owner closes the delivery nothing new may begin: the Kit has perhaps closed it already, and would refuse the event. Work
   * that others ask for meanwhile waits for the outcome.
   */
  async whileOpen(signal?: AbortSignal): Promise<void> {
    while (this.closing !== undefined && signal?.aborted !== true && !this.stopped.signal.aborted) await this.closing
  }

  /**
   * Bring the ledger up to date before a call that uses the Kit and keep it still until the returned function is called. A
   * provider that fails or stays silent does not stop the call. The run is then not qualified.
   * @param closes - the owner is about to close the delivery, so the ledger has to know what is still open.
   */
  async enterDelivery(actor: string, closes: boolean, signal: AbortSignal): Promise<() => Promise<void>> {
    const provider = this.delivery
    if (provider === undefined) return async () => {}
    const stop = AbortSignal.any([signal, this.stopped.signal])
    let closed = (): void => {}
    if (closes) {
      const closing = new Promise<void>((resolve) => { closed = resolve }).then(() => { if (this.closing === closing) this.closing = undefined })
      this.closing = closing
      // The Kit closes nothing while a call is open. Those in flight end by themselves, and no other one starts now.
      await within(this.callsOfOthers(actor), stop, 0, () => denied('RUN_ENDED', 'This run has ended.')).catch(() => {})
      this.emit('run-state', { fatal: false, hard: false, pending: this.busy, authority_ended: false, waiting: false, returned: false, reason: 'delivery-close' },
        { causes: [this.instances.get(actor)?.lastEvent] })
    }
    const wait = <T>(work: () => Promise<T>): Promise<T | undefined> => within(Promise.resolve().then(work), stop, PROVIDER_GRACE_MS,
      () => denied('PROVIDER_UNRESPONSIVE', 'the delivery provider did not answer in time')).catch(() => { this.missing.add(LEDGER); return undefined })
    let gone = false
    const entered = await wait(async () => {
      await provider.enter()
      // Nobody waits for it any more, so it must not hold the ledger.
      if (gone) await provider.leave()
      return true
    })
    if (entered === undefined) {
      gone = true
      closed()
      return async () => {}
    }
    return async () => {
      const left = await wait(() => provider.leave())
      try {
        if (left?.closed !== true || this.delivered || this.closed !== undefined || this.finished) return
        this.delivered = true
        const owner = this.posts.get(this.rights.owner)!.instance!
        this.emit('close', {}, { actor: owner, causes: [this.instances.get(owner)?.lastEvent] })
      } finally { closed() }
      await this.dismiss(stop)
    }
  }

  private async callsOfOthers(actor: string): Promise<void> {
    while ([...this.calls.values()].some(call => call.instance !== actor)) await new Promise<void>((resolve) => { this.waiting.push(resolve) })
  }

  /**
   * After the closing nothing that the others do counts. Left alone, a long command would hold up the end of the run, and the
   * failure of its post would wake the lead after its closing answer, for one more answer in its place.
   */
  private async dismiss(signal: AbortSignal): Promise<void> {
    // A change of the team that is under way comes first. Every later one is refused.
    await within(this.change(async () => {
      const others = [...this.instances.values()].filter(({ id, live }) => live && !this.isOwner(id)).map(({ id }) => id)
      if (others.length > 0) await this.host.dismiss(others)
    }), signal, 0, () => denied('RUN_ENDED', 'This run has ended.')).catch(() => {})
  }

  private coverage(): Coverage {
    return {
      observer: this.observer, numerical: this.metered ? 'provider' : 'unmetered',
      review_packets: this.rights.reviews.length === 0 ? 'not-applicable' : this.packets === undefined ? 'runtime' : 'provider',
      review_omits: this.rights.reviews.length > 0 && this.packets === undefined ? [...new Set([...RUNTIME_OMITS, ...this.omits])] : [...this.omits],
      delivery: this.delivery === undefined ? 'absent' : 'ledger', external_information: 'tools-disabled', physical_cores: 'not-enforced-here', capacity: 'not-enforced-here',
    }
  }

  report(): RunReport {
    const missing = [...this.missing]
    if (this.observer !== 'attached') missing.unshift(`observer ${this.observer}`)
    return {
      run_id: this.manifest.run_id, arm: this.manifest.arm, ...(this.manifest.assignment === undefined ? {} : { assignment: this.manifest.assignment }), qualified: missing.length === 0, missing, coverage: this.coverage(),
      events: this.events.length, calls: this.counters.get('call-') ?? 0, spent_us: this.metered ? this.spent : null,
      stop: this.closed?.code ?? null, failed: this.failed, model_failure: this.modelFailure,
    }
  }

  // ---- instances

  /** Whether a new or reopened session belongs to this run. */
  admits(instance: string): boolean { return this.instances.get(instance)?.live === true && this.closed === undefined }
  roleOf(instance: string): Role | undefined { return this.instances.get(instance)?.role }
  isReviewer(instance: string): boolean { return this.instances.get(instance)?.review !== undefined }
  isOwner(instance: string): boolean { return this.posts.get(this.rights.owner)?.instance === instance }
  isSecretary(instance: string): boolean { return this.rights.secretary && this.roleOf(instance) === SECRETARY }
  /** Whether a member edits designs and scripts and runs numerical work. */
  executes(instance: string): boolean { return this.isOwner(instance) ? this.rights.ownerExecutes : !this.isSecretary(instance) }

  /** Refuse an operation by an agent that is not a live member. */
  private member(actor: string, operation: string): Instance {
    const instance = this.instances.get(actor)
    if (this.closed !== undefined) throw this.refuse(actor, operation, this.closed.code, 'This run has ended.')
    if (instance === undefined) throw this.refuse(actor, operation, 'NOT_A_MEMBER', 'This agent is not part of the managed team.')
    if (!instance.live) throw this.refuse(actor, operation, 'INSTANCE_RETIRED', 'Another instance has taken over this post.')
    return instance
  }

  private owner(actor: string, operation: string, target?: string): Instance {
    const instance = this.member(actor, operation)
    if (!this.isOwner(actor)) throw this.refuse(actor, operation, 'OWNER_ONLY', `Only the ${this.rights.owner} may do this.`, target)
    this.undelivered(actor, operation, target)
    return instance
  }

  /** Refuse further work once the owner has closed the delivery. Only its closing answer is left. */
  private undelivered(actor: string, operation: string, target?: string): void {
    if (this.delivered) throw this.refuse(actor, operation, 'DELIVERY_CLOSED', 'The delivery is closed. No further work can change it.', target)
  }

  /** Run membership changes one at a time. */
  private change<T>(work: () => Promise<T>): Promise<T> {
    const run = this.membership.then(work, work)
    this.membership = run.catch(() => undefined)
    return run
  }

  /** Refuse a tool call the policy handles as a whole. Team tools check the rest themselves. */
  checkTool(actor: string, operation: string, refusal: { code: string; reason: string } | undefined): void {
    this.member(actor, operation)
    if (refusal !== undefined) throw this.refuse(actor, operation, refusal.code, refusal.reason)
  }

  // ---- model calls

  /** The reasoning effort of the run, once its first call has set it. */
  get effort(): string | null { return this.route?.effort ?? null }

  /** Admit one model call: wait for a slot, then report its start. Rejects when the call must not happen. */
  async startCall(actor: string, route: Route, signal?: AbortSignal): Promise<Call> {
    const instance = this.member(actor, 'model-call')
    if (!this.isOwner(actor)) this.undelivered(actor, 'model-call')
    if (this.route === undefined && route.purpose === 'conversation') {
      this.route = { provider: route.provider, model: route.model, effort: route.effort }
    }
    const locked = this.route
    if (locked === undefined || route.provider !== locked.provider || route.model !== locked.model
        || route.effort !== locked.effort) {
      throw this.refuse(actor, 'model-call', 'MODEL_LOCKED', 'Every call of this run uses the model settings it started with.')
    }
    this.settleCall(actor)
    // A design post is one seat, whichever instance sits on it. Each reviewer has a seat of its own.
    const asked = this.time()
    const admission = await this.gate.acquire(instance.review === undefined ? instance.role : actor, signal)
    try {
      if (this.closing !== undefined) await this.whileOpen(signal)
      this.member(actor, 'model-call')
      if (!this.isOwner(actor)) this.undelivered(actor, 'model-call')
    } catch (error) {
      admission.release()
      throw error
    }
    const id = this.next('call-')
    const open = instance.review === undefined ? [...this.tasks.values()].filter(task => task.post === instance.role && !task.done) : []
    const review = instance.review
    const start = this.emit('call-start', {
      call: id, model: token(route.model), started_us: this.time(), ...(open.length === 1 ? { task_id: open[0]!.id } : {}),
    }, { actor, causes: review === undefined ? [instance.lastEvent, open.length === 1 ? open[0]!.event : undefined] : [review.invite] })
    instance.lastEvent = start
    if (route.purpose === 'conversation') {
      instance.step = id
      if (instance.unreported.size > 0) {
        instance.observed.push(this.emit('observe', { call: id }, { actor, causes: [...instance.unreported] }))
        instance.unreported.clear()
      }
    }
    this.emit('call-route', { call: id, provider: route.provider, model: route.model, reasoning_effort: route.effort, purpose: route.purpose },
      { causes: [start] })
    if (admission.waitedFor !== undefined) {
      this.emit('call-wait', { call: id, waited_us: this.time() - asked, reason: admission.waitedFor }, { causes: [start] })
    }
    const call: OpenCall = { id, instance: actor, start, admission }
    this.calls.set(id, call)
    return {
      id, instance: actor,
      sends: (request) => { if (review !== undefined && route.purpose === 'conversation') this.checkMaterial(instance, review, call, request) },
      // A reviewer seals its judgment in the tool call that follows its answer, so its call stays open until the step ends.
      end: (outcome, failed) => {
        if (call.streamed !== undefined || !this.calls.has(id)) return
        if (failed === true) instance.modelFailure = outcome
        else if (outcome === 'completed') delete instance.modelFailure
        if (review === undefined || outcome !== 'completed') return this.endCall(call, outcome)
        call.streamed = outcome
        this.settleMaterial(call, outcome)
      },
    }
  }

  /** End a call that was kept open for the rest of its step. */
  settleCall(actor: string): void {
    for (const call of [...this.calls.values()]) {
      if (call.instance === actor && call.streamed !== undefined) this.endCall(call, call.streamed)
    }
  }

  private endCall(call: OpenCall, outcome: string): void {
    if (!this.calls.has(call.id)) return
    this.settleMaterial(call, outcome)
    this.calls.delete(call.id)
    const end = this.emit('call-end', { call: call.id, ended_us: this.time(), provider_us: null }, { actor: call.instance, causes: [call.start] })
    this.emit('call-outcome', { call: call.id, outcome: token(outcome) }, { causes: [end] })
    const instance = this.instances.get(call.instance)
    if (instance !== undefined) instance.lastEvent = end
    call.admission.release()
    for (const resolve of this.waiting.splice(0)) resolve()
  }

  // ---- questions

  /**
   * Report the questions of one tool call before anything filters them, each as a request of its own with the host's
   * neutral answer. The agent gets that answer once.
   */
  question(actor: string, questions: readonly string[]): string {
    const refusal = this.emit('authorize', { operation: 'question', allowed: false, code: 'USER_UNAVAILABLE' },
      { actor, causes: [this.instances.get(actor)?.lastEvent] })
    for (const text of questions.length === 0 ? [''] : questions) {
      const logical = this.next('q')
      const request = this.emit('signal', {
        kind: 'request', logical_id: logical, transmission: this.next('tx'), recipient: 'user', text: text.trim() === '' ? '(no text)' : fit(text),
      }, { causes: [refusal] })
      if (text.length > PUBLIC_TEXT_MAX) this.emit('question-text', { logical_id: logical, text }, { causes: [request] })
      this.emit('signal', {
        kind: 'reply', logical_id: this.next('reply'), transmission: this.next('tx'), recipient: 'team', text: NEUTRAL_REPLY, sender: 'host',
        request_id: logical,
      }, { causes: [request] })
    }
    return NEUTRAL_REPLY
  }

  // ---- the team

  private post(actor: string, operation: string, name: string): Post {
    const post = this.posts.get(name)
    if (post === undefined || post.dissolved) {
      throw this.refuse(actor, operation, 'POST_UNKNOWN', `There is no post ${JSON.stringify(name)}. Posts: ${this.openPosts().join(', ')}.`, name)
    }
    if (name === this.rights.owner) throw this.refuse(actor, operation, 'OWNER_POST', `The ${name}'s post cannot be a target.`, name)
    return post
  }

  private openPosts(): string[] { return [...this.posts].filter(([, post]) => !post.dissolved).map(([name]) => name) }

  /** Runtime names are unique in the run, so a successor gets a number that no instance or post has. */
  private runtimeName(post: string): string {
    const used = new Set([...this.instances.values()].map(instance => instance.name))
    for (let n = 1, name = post; ; name = `${post.slice(0, 27)}-${++n}`) {
      if (!used.has(name) && (n === 1 || !this.posts.has(name))) return name
    }
  }

  private async seat(actor: string, name: string, post: Post, prompt: string, label: string, cause: string, signal: AbortSignal): Promise<string> {
    const id = this.host.newInstance()
    const previous = post.instance
    const instance = enroll(id, name, this.runtimeName(name))
    this.instances.set(id, instance)
    post.instance = id
    instance.lastEvent = instance.assigned = this.emit('assign', { post: name, previous, instance: id }, { actor, causes: [cause] })
    try {
      await this.host.start({ instance: id, name: instance.name, label, kind: 'post', prompt, signal })
    } catch (error) {
      instance.live = false
      throw error
    }
    return id
  }

  /** Give a post work: to its current instance if it has one, else to a fresh one. */
  private async dispatch(actor: string, name: string, post: Post, task: Task, text: string, cause: string, signal: AbortSignal): Promise<void> {
    const current = post.instance === null ? undefined : this.instances.get(post.instance)
    if (current?.live === true) return this.host.send(actor, current.id, text, signal)
    await this.seat(actor, name, post, this.briefing(name, text, [...this.tasks.values()].filter(t => t.post === name && !t.done && t !== task)),
      `${name}: ${task.id}`, cause, signal)
  }

  /** The first message of a fresh instance. */
  private briefing(post: string, text: string, others: readonly Task[] = []): string {
    return [`You hold the post ${post}. The lead assigns your work and decides what the team delivers.`,
      ...(this.brief === '' ? [] : ['', 'The assignment, as the team received it:', this.brief]),
      ...(this.records.size === 0 ? [] : ['', 'The team\'s record:', ...[...this.records].map(([part, kept]) => `${part}: ${kept}`)]),
      '', text,
      ...others.flatMap(task => ['', taskText(task)])].join('\n')
  }

  delegate(actor: string, input: { post: string; task_id: string; brief: string }, signal: AbortSignal): Promise<string> {
    return this.change(async () => {
      this.owner(actor, 'delegate', input.post)
      if (!this.rights.delegate) throw this.refuse(actor, 'delegate', 'CAPABILITY_ABSENT', 'This run has a single designer.')
      const post = this.post(actor, 'delegate', input.post)
      if (!TOKEN.test(input.task_id)) throw this.refuse(actor, 'delegate', 'TASK_INVALID', 'task_id must be a short identifier.')
      const known = this.tasks.get(input.task_id)
      if (known?.done === true) throw this.refuse(actor, 'delegate', 'TASK_DONE', 'That task is finished. Use a new task_id.', input.task_id)
      if (known !== undefined && known.post !== input.post) {
        throw this.refuse(actor, 'delegate', 'TASK_OWNED', `That task belongs to ${known.post}.`, input.task_id)
      }
      const cause = this.authorize(actor, 'delegate', input.post)
      const text = `Task ${input.task_id}:\n${input.brief}`
      if (known !== undefined) {
        this.record(this.rights.owner, `follow-up on ${known.id} for ${input.post}`, input.brief)
        const holder = post.instance === null ? undefined : this.instances.get(post.instance)
        // A fresh instance has not seen the task itself.
        await this.dispatch(actor, input.post, post, known, holder?.live === true ? text : taskText(known, input.brief), cause, signal)
        known.followUps.push(input.brief)
        return `Sent to ${input.post} as a follow-up on ${known.id}.`
      }
      const event = this.emit('delegate', { task_id: input.task_id, post: input.post }, { actor, causes: [cause] })
      const task: Task = { id: input.task_id, post: input.post, brief: input.brief, followUps: [], done: false, event }
      this.tasks.set(task.id, task)
      this.record(this.rights.owner, `task ${task.id} for ${input.post}`, input.brief)
      await this.dispatch(actor, input.post, post, task, text, event, signal)
      return `${input.post} has task ${task.id}. Its result arrives as a message.`
    })
  }

  /** Put a fresh instance on a post. The post keeps its tasks. */
  replace(actor: string, input: { post: string; handoff?: string }, signal: AbortSignal): Promise<string> {
    return this.change(async () => {
      this.owner(actor, 'replace', input.post)
      if (!this.rights.replace) throw this.refuse(actor, 'replace', 'CAPABILITY_ABSENT', 'This run does not replace instances.', input.post)
      const post = this.post(actor, 'replace', input.post)
      if (post.instance === null) throw this.refuse(actor, 'replace', 'POST_VACANT', 'Nobody holds that post yet. Delegate a task to it.', input.post)
      const cause = this.authorize(actor, 'replace', input.post)
      await this.retire(post.instance)
      const open = [...this.tasks.values()].filter(task => task.post === input.post && !task.done)
      this.record(this.rights.owner, `replacement on ${input.post}`, input.handoff ?? '')
      if (open.length === 0) return `${input.post} is free. The next task starts a fresh instance.`
      const text = ['You take over this post from an earlier instance. Its unfinished tasks are yours now. Work already in the files stays valid.',
        ...(input.handoff ? ['', 'Handoff from the lead:', input.handoff] : []),
        ...open.flatMap(task => ['', taskText(task)])].join('\n')
      await this.seat(actor, input.post, post, this.briefing(input.post, text), `${input.post}: takes over ${open.length} task(s)`, cause, signal)
      return `A fresh instance holds ${input.post} and has ${open.map(task => task.id).join(', ')}.`
    })
  }

  private async retire(id: string): Promise<void> {
    const instance = this.instances.get(id)
    if (instance === undefined || !instance.live) return
    instance.live = false
    await this.host.retire(id)
    for (const call of [...this.calls.values()]) if (call.instance === id) this.endCall(call, 'retired')
  }

  /** What an instance has to know before its next model call, once, as things stand now. */
  takeNotice(id: string): string | undefined {
    const instance = this.instances.get(id)
    const moved = [...this.notices.get(id) ?? []].map(task => this.tasks.get(task)!).filter(task => task.post !== instance?.role)
    this.notices.delete(id)
    if (instance?.live !== true || moved.length === 0) return undefined
    const open = [...this.tasks.values()].filter(task => task.post === instance.role && !task.done)
    return [...moved.map(task => `Task ${task.id} has moved from your post to ${task.post}. Do no more work on it.`),
      open.length > 0 ? `Your unfinished tasks: ${open.map(task => task.id).join(', ')}.`
        : 'You have no unfinished task, so you cannot start numerical jobs until the lead gives you one.'].join('\n')
  }

  /** Add or dissolve a post, or move a live task. */
  reorganize(actor: string, input: { action: 'add-post' | 'dissolve-post' | 'move-task'; post: string; task_id?: string }, signal: AbortSignal): Promise<string> {
    return this.change(async () => {
      this.owner(actor, input.action, input.post)
      if (!this.rights.reorganize) {
        throw this.refuse(actor, input.action, 'CAPABILITY_ABSENT', 'The posts and their tasks are fixed in this run.', input.post)
      }
      if (input.action === 'move-task' && !this.rights.moveTasks) {
        throw this.refuse(actor, input.action, 'CAPABILITY_ABSENT', 'A task stays with the post that started it in this run.', input.post)
      }
      if (input.action === 'add-post') {
        if (!POST_NAME.test(input.post) || RESERVED_POSTS.has(input.post) || (this.manifest.assignment !== undefined && input.post === SECRETARY && !this.rights.secretary)) {
          throw this.refuse(actor, input.action, 'POST_INVALID', 'A post name has at most 32 lower-case letters, digits and hyphens.', input.post)
        }
        const known = this.posts.get(input.post)
        if (known === undefined && [...this.instances.values()].some(instance => instance.name === input.post)) {
          throw this.refuse(actor, input.action, 'POST_INVALID', 'An instance has that name. Choose another one.', input.post)
        }
        if (known?.dissolved === false) throw this.refuse(actor, input.action, 'POST_EXISTS', 'That post exists.', input.post)
        this.authorize(actor, input.action, input.post)
        if (known === undefined) this.posts.set(input.post, { instance: null, dissolved: false })
        else known.dissolved = false
        return `The team has the post ${input.post}. Its first task starts an instance.`
      }
      const post = this.post(actor, input.action, input.post)
      if (input.action === 'dissolve-post') {
        const open = [...this.tasks.values()].filter(task => task.post === input.post && !task.done)
        if (open.length > 0) {
          throw this.refuse(actor, input.action, 'TASKS_OPEN',
            `${this.rights.moveTasks ? 'Move or finish its tasks' : 'Its tasks must be finished'} first: ${open.map(task => task.id).join(', ')}.`, input.post)
        }
        this.authorize(actor, input.action, input.post)
        post.dissolved = true
        if (post.instance !== null) await this.retire(post.instance)
        return `The post ${input.post} is dissolved.`
      }
      const task = this.tasks.get(input.task_id ?? '')
      if (task === undefined || task.done) throw this.refuse(actor, input.action, 'TASK_UNKNOWN', 'There is no unfinished task with that task_id.', input.task_id)
      if (task.post === input.post) throw this.refuse(actor, input.action, 'TASK_OWNED', 'That post already has the task.', input.task_id)
      const cause = this.authorize(actor, input.action, task.id)
      const from = task.post
      task.post = input.post
      task.event = this.emit('reassign', { task_id: task.id, post: input.post }, { actor, causes: [cause, task.event] })
      this.record(this.rights.owner, `task ${task.id} moved from ${from} to ${input.post}`, '')
      const former = this.instances.get(this.posts.get(from)?.instance ?? '')
      if (former?.live === true) this.notices.set(former.id, (this.notices.get(former.id) ?? new Set()).add(task.id))
      const running = this.withdraw(task).map(job => job.id)
      await this.dispatch(actor, input.post, post, task, `This task moves to you from ${from}.\n${taskText(task)}`, task.event, signal)
      return `${input.post} has task ${task.id}. ${from} no longer holds it and can start no more jobs for it.`
        + (running.length === 0 ? '' : ` Jobs ${from} had already started for it go on: ${running.join(', ')}.`)
    })
  }

  finishTask(actor: string, input: { task_id: string; result: string }): string {
    const instance = this.member(actor, 'finish-task')
    this.undelivered(actor, 'finish-task', input.task_id)
    const task = this.tasks.get(input.task_id)
    if (task === undefined || task.done) throw this.refuse(actor, 'finish-task', 'TASK_UNKNOWN', 'There is no unfinished task with that task_id.', input.task_id)
    if (task.post !== instance.role) throw this.refuse(actor, 'finish-task', 'TASK_OWNED', `That task belongs to ${task.post}.`, input.task_id)
    const cause = this.authorize(actor, 'finish-task', task.id)
    task.done = true
    this.withdraw(task)
    this.emit('finish-task', { task_id: task.id }, { actor, causes: [cause, task.event] })
    this.record(task.post, `task ${task.id} finished`, input.result)
    return `Task ${task.id} is finished.`
  }

  /** Replace parts of the team's record. */
  keepRecord(actor: string, parts: Partial<Record<RecordPart, string>>): string {
    this.member(actor, 'record')
    if (!this.isSecretary(actor)) throw this.refuse(actor, 'record', 'SECRETARY_ONLY', 'Only the secretary writes the team\'s record.')
    const given = Object.entries(parts).filter(([, text]) => text !== undefined) as [RecordPart, string][]
    if (given.length === 0 || given.some(([, text]) => text.length > PUBLIC_TEXT_MAX)) {
      throw this.refuse(actor, 'record', 'RECORD_INVALID', `Give at least one part, each with at most ${PUBLIC_TEXT_MAX} characters.`)
    }
    const cause = this.authorize(actor, 'record')
    for (const [kind, text] of given) {
      this.records.set(kind, text)
      this.emit('record', { kind, sha256: sha256(text) }, { actor, causes: [cause] })
      this.record(SECRETARY, `record of ${kind}`, text)
    }
    return `Kept: ${given.map(([kind]) => kind).join(', ')}. Everybody finds it in team_history, and a new instance starts with it.`
  }

  /** A shell call uses the Kit without a job. */
  kitCommand(actor: string, call: string | null, launched: readonly string[]): void {
    this.emit('kit-command', { call, launched }, { actor, causes: [this.instances.get(actor)?.lastEvent] })
  }

  /** A message between members, which is part of the shared history. Reviewers send and receive none. */
  message(actor: string, target: string, text: string): void {
    const sender = this.member(actor, 'message')
    if (!this.rights.delegate) throw this.refuse(actor, 'message', 'CAPABILITY_ABSENT', 'This run has a single designer.')
    const to = [...this.instances.values()].find(instance => instance.name === target || instance.id === target)
    if (to === undefined || to.review !== undefined || !to.live) {
      const holder = this.instances.get(this.posts.get(to?.role ?? target)?.instance ?? '')
      throw this.refuse(actor, 'message', 'RECIPIENT_UNKNOWN', holder?.live === true && to?.review === undefined
        ? `The post ${holder.role} is now held by ${holder.name}. Send the message to that name.` : 'Message a post that has a live instance.', target)
    }
    this.record(sender.role, `message to ${to.role}`, text)
  }

  /** The closing answer of an instance, as its team sees it. */
  reported(id: string, text: string): void {
    const instance = this.instances.get(id)
    if (instance !== undefined && instance.review === undefined && text !== '') this.record(instance.role, 'report', text)
  }

  status(actor: string): object {
    this.member(actor, 'status')
    return {
      you: this.roleOf(actor),
      posts: this.openPosts().map(name => ({ post: name, held: this.instances.get(this.posts.get(name)!.instance ?? '')?.live === true })),
      tasks: [...this.tasks.values()].map(({ id, post, done }) => ({ task_id: id, post, done })),
      calls: { active: this.gate.active, limit: this.gate.limit },
      ...(this.metered ? { numerical: { spent_us: this.spent, budget_us: this.manifest.budget_us, running_jobs: [...this.jobs.keys()] } } : {}),
      elapsed_us: this.time(), wall_limit_us: this.manifest.wall_limit_us,
    }
  }

  /** The entries after a seq, as many as one tool result holds. {@link historyLength} tells whether more follow. */
  readHistory(actor: string, after = 0): readonly HistoryEntry[] {
    const instance = this.member(actor, 'history')
    if (!this.rights.sharedHistory) throw this.refuse(actor, 'history', 'CAPABILITY_ABSENT', 'This run has a single designer.')
    const page: HistoryEntry[] = []
    let size = 0
    for (const entry of this.history) {
      if (entry.seq <= after) continue
      // An agent gets long texts shortened. A reviewer reads the whole record.
      const shown = { ...entry, text: fit(entry.text) }
      size += JSON.stringify(shown).length + 1
      if (page.length > 0 && size > TOOL_RESULT_MAX) break
      page.push(shown)
      this.gave(instance, this.receipts.get(entry.seq))
    }
    return page
  }

  /** The seq of the last entry. */
  get historyLength(): number { return this.history.length }

  // ---- numerical work

  /** An instance reads the result of a receipt now. Its next call can use it. */
  private gave(instance: Instance, receipt: string | undefined): void {
    if (receipt === undefined || instance.review !== undefined || instance.read.has(receipt)) return
    instance.read.add(receipt)
    instance.unreported.add(receipt)
  }

  /** Report the decision to run a job: the mandate it acts on, and what the instance observed since its last deciding step. */
  private decide(instance: Instance, task: Task | undefined, authorized: string): string {
    if (instance.decided === undefined || instance.decided.step !== instance.step) {
      instance.decided = { step: instance.step, basis: instance.observed }
      instance.observed = []
    }
    return this.emit('decision', { decision: this.next('d'), ...(task === undefined ? {} : { task_id: task.id }) },
      { actor: instance.id, causes: [authorized, task === undefined ? instance.assigned : task.event, ...instance.decided.basis] })
  }

  /** The unfinished task a job serves. Only the owner computes without one: a post acts on a mandate the lead gave it. */
  private mandate(instance: Instance, named: string | undefined): Task | undefined {
    const open = [...this.tasks.values()].filter(task => task.post === instance.role && !task.done)
    if (named !== undefined) {
      const task = open.find(item => item.id === named)
      if (task === undefined) throw this.refuse(instance.id, 'numerical-job', 'TASK_UNKNOWN', 'Your post has no unfinished task with that task_id.', named)
      return task
    }
    if (this.isOwner(instance.id)) return undefined
    if (open.length === 1) return open[0]
    throw this.refuse(instance.id, 'numerical-job', 'TASK_REQUIRED', open.length === 0
      ? 'Your post has no unfinished task, so it cannot start numerical work. Tell the lead what you would compute.'
      : `Name the task this job serves in task_id: ${open.map(task => task.id).join(', ')}.`)
  }

  /** Take back the jobs of a task that have not started. Returns those that have. */
  private withdraw(task: Task): Job[] {
    const open = [...this.jobs.values()].filter(job => job.task === task.id && !job.terminal)
    for (const job of open) if (!job.started) job.withdrawn.abort()
    return open.filter(job => job.started)
  }

  /** Whether an instance may still spend on a task it started a job for. */
  private holds(instance: Instance, task: Task | undefined): boolean {
    return instance.live && (task === undefined || (!task.done && task.post === instance.role))
  }

  /** Refuse a job its caller has no mandate for, before anything is prepared for it. The ticket holds the mandate it has. */
  checkJob(actor: string, task_id: string | undefined): JobTicket {
    const instance = this.member(actor, 'numerical-job')
    if (instance.review !== undefined) throw this.refuse(actor, 'numerical-job', 'REVIEWER_READ_ONLY', 'A reviewer cannot run numerical work.')
    if (!this.executes(actor)) throw this.refuse(actor, 'numerical-job', 'EXECUTION_RESERVED', 'You run no numerical work in this run. A post that executes does.')
    this.undelivered(actor, 'numerical-job')
    const task = this.mandate(instance, task_id)
    return { instance: actor, ...(task === undefined ? {} : { task }) }
  }

  /** Run one numerical job under the mandate of its ticket. The command never enters an event. */
  async runJob(ticket: JobTicket, input: JobInput, signal: AbortSignal): Promise<{ job: string; receipt: Receipt; output?: string; charged_us: number }> {
    const actor = ticket.instance
    if (this.closing !== undefined) await this.whileOpen(signal)
    const instance = this.member(actor, 'numerical-job')
    this.undelivered(actor, 'numerical-job')
    const provider = this.numerical
    if (provider === undefined) throw this.refuse(actor, 'numerical-job', 'NUMERICAL_PROVIDER_REQUIRED', 'No numerical provider is connected.')
    if (!JOB_KINDS.includes(input.kind) || !DIGEST.test(input.input_sha256)) throw this.refuse(actor, 'numerical-job', 'JOB_INVALID', 'Invalid job kind or input digest.')
    const task = ticket.task === undefined ? undefined : this.tasks.get(ticket.task.id)!
    if (!this.holds(instance, task)) {
      throw this.refuse(actor, 'numerical-job', 'TASK_MOVED', `Task ${task!.id} is finished or has left your post since you asked for this job, so it did not start.`, task!.id)
    }
    const cause = this.decide(instance, task, this.authorize(actor, 'numerical-job'))
    const id = this.next('job-')
    const event = this.emit('job', {
      job: id, kind: input.kind, input_sha256: input.input_sha256, ...(task === undefined ? {} : { task_id: task.id }),
      ...this.manifest.assignment === undefined || !input.source ? {} : { attribution: {
        action: input.source.call && TOKEN.test(input.source.call) ? input.source.call : cause,
        origin: 'team' as const, operation: jobOperation(input.argv),
        ...input.source.designs.length === 1 ? { design_sha256: input.source.designs[0] } : {},
      } },
    }, { actor, causes: [cause] })
    if (input.source !== undefined) this.emit('job-source', { job: id, origin: 'team', ...input.source }, { actor, causes: [event] })
    const job: Job = { id, kind: input.kind, event, task: task?.id, terminal: false, charged: 0, started: false, withdrawn: new AbortController() }
    this.jobs.set(id, job)
    const withdrawn = job.withdrawn.signal
    const stop = AbortSignal.any([signal, this.stopped.signal, withdrawn])
    const cancel = (): void => {
      if (!job.terminal) this.emit('cancel', { job: id }, { actor: this.closed === undefined && !this.delivered && !withdrawn.aborted ? actor : HOST_ACTOR, causes: [event] })
    }
    stop.addEventListener('abort', cancel, { once: true })
    if (stop.aborted) cancel()
    let abandoned = false
    let last = event
    let settled = false
    try {
      for (let attempt = 1; ; attempt++) {
        const track: Track = { last, counted: { started_us: 0, user_us: 0, system_us: 0, wall_us: 0 } }
        // A copy, because a provider may update and send the same object again.
        const accept = (receipt: Receipt, returned: boolean): void => {
          this.receive(job, attempt, input.input_sha256, track, structuredClone(receipt), returned)
        }
        const running = provider.run({
          run_id: this.manifest.run_id, job: id, attempt, kind: input.kind, input_sha256: input.input_sha256,
          remaining_us: Math.max(0, this.manifest.budget_us - this.spent), deadline_us: this.manifest.wall_limit_us, now_us: this.time(),
          origin_us: this.zero ?? 0, physical_cores: this.manifest.physical_cores, argv: [...input.argv], launch: [...input.launch], cwd: input.cwd,
          input_document: input.input_document, inputs: [...input.inputs], environment: { ...input.environment },
        }, {
          signal: stop,
          // A provider's own loop must not break on a bad receipt; the job fails when `run` returns.
          onReceipt: (receipt) => { try { accept(receipt, false) } catch (error) { track.failed ??= error as Error } },
        })
        const result = await within(running, stop, PROVIDER_GRACE_MS, () => {
          abandoned = true
          this.missing.add(`numerical receipt of ${id}`)
          return denied('PROVIDER_UNRESPONSIVE', 'The numerical provider did not stop in time, so the cost of this job is unknown.')
        })
        accept(result.receipt, true)
        if (track.failed !== undefined) throw track.failed
        last = track.last
        if (track.receipt === undefined) throw this.closed ?? denied('RUN_ENDED', 'This run has ended.')
        const receipt: Receipt = track.receipt
        if (receipt.status === 'running') throw this.badReceipt(id, 'the provider returned without a terminal receipt')
        // One repeat, and only of an attempt whose cost is settled and that left nothing behind, by who still has the task.
        if (receipt.status === 'transient' && attempt === 1 && receipt.result_sha256 === undefined
            && receipt.measurements === undefined && !stop.aborted && this.holds(instance, task)) {
          last = this.emit('retry', { job: id }, { actor, causes: [last] })
          job.terminal = false
          continue
        }
        settled = true
        this.publish(job, instance.role, last, receipt)
        if (receipt.measurements !== undefined && !this.finished) this.emit('job-design', { job: id, execution: receipt.execution, design: result.design_sha256 ?? null }, { causes: [last] })
        if (withdrawn.aborted && receipt.status === 'cancelled' && !signal.aborted && this.closed === undefined) {
          throw this.refuse(actor, 'numerical-job', 'TASK_MOVED', `Task ${task!.id} is finished or has left your post, so this job was withdrawn before it ran.`, task!.id)
        }
        if (receipt.status === 'succeeded' && receipt.verified) this.gave(instance, last)
        const told = receipt.status !== 'cancelled' && this.closed === undefined && result.output !== undefined
        return { job: id, receipt, charged_us: job.charged, ...(told ? { output: result.output } : {}) }
      }
    } catch (error) {
      if (!settled) {
        // Whatever ended it, also the run's own limit: nobody knows what this job cost in the end.
        this.missing.add(`numerical receipt of ${id}`)
        if (!this.finished) this.emit('job-unsettled', { job: id, charged_us: job.charged }, { causes: [last] })
        this.publish(job, instance.role, event)
      }
      throw error
    } finally {
      stop.removeEventListener('abort', cancel)
      // A job whose provider went silent may still run, so it stays pending.
      if (!abandoned) this.jobs.delete(id)
    }
  }

  /** Report a job that was refused before it had an input digest. */
  invalidJob(actor: string, error: unknown): unknown {
    return error instanceof RunControlError ? this.refuse(actor, 'numerical-job', error.code, error.message.slice(error.code.length + 2)) : error
  }

  private badReceipt(job: string, why: string): RunControlError {
    this.missing.add(`numerical receipt of ${job}`)
    return this.refuse(HOST_ACTOR, 'receipt', 'RECEIPT_INVALID', why, job)
  }

  /** Make a settled job known to the team and its reviewers. Without an accepted final receipt its outcome is unknown. */
  private publish(job: Job, role: Role, event: string, receipt?: Receipt): void {
    if (this.finished) return
    const readings = receipt?.verified === true ? receipt.measurements ?? [] : []
    this.evidence.push({ event, job: job.id, kind: job.kind, status: receipt === undefined ? 'unknown' : receipt.status as Exclude<Receipt['status'], 'running'>,
                         verified: receipt?.verified === true, readings })
    this.record(role, `job ${job.id} (${job.kind}) ${receipt?.status ?? 'without a usable receipt'}`, readings.length === 0 ? '' : canonicalJson(readings),
      receipt?.status === 'succeeded' && receipt.verified ? event : undefined)
    for (const review of this.reviews.values()) {
      review.late.push(job.id)
      this.emit('review-late', { review: review.id, receipt: event }, { causes: [event] })
    }
  }

  /**
   * Take one receipt of a job. Its cost is charged first, whatever is wrong with the rest, unless it names another job or its
   * counters are unusable. A terminal receipt is reported only once the provider has `returned` it: until then the job can still fail.
   */
  private receive(job: Job, attempt: number, input: string, track: Track, receipt: Receipt, returned: boolean): void {
    if (this.finished) return
    const bad = (why: string): never => { throw this.badReceipt(job.id, why) }
    if (receipt === null || typeof receipt !== 'object') bad('a receipt is not an object')
    if (receipt.run_id !== this.manifest.run_id || receipt.job !== job.id || receipt.attempt !== attempt || receipt.input_sha256 !== input) {
      bad('a receipt names another job')
    }
    job.started = true
    let forward = true
    for (const key of ['started_us', 'user_us', 'system_us', 'wall_us'] as const) {
      const [value, before] = [receipt[key], track.counted[key]]
      if (!Number.isSafeInteger(value) || value < before) { forward = false; continue }
      track.counted[key] = value
      if (key !== 'user_us' && key !== 'system_us') continue
      job.charged += value - before
      this.spent += value - before
    }
    if (receipt.status !== 'running') job.terminal = true
    try {
      if (track.failed !== undefined) throw track.failed
      const repeated = track.latest !== undefined && canonicalJson(track.latest) === canonicalJson(receipt)
      if (!repeated) {
        this.checkReceipt(track, receipt, forward, bad)
        const owner = `${job.id}#${attempt}`
        if ((this.executions.get(receipt.execution) ?? owner) !== owner) bad('every attempt needs one execution ID of its own')
        this.executions.set(receipt.execution, owner)
        track.latest = receipt
      }
      if (track.receipt === track.latest || (receipt.status !== 'running' && !returned)) return
      track.receipt = track.latest!
      if (!receipt.verified) this.missing.add('verified numerical receipts')
      track.last = this.emit('receipt', receipt, { causes: [track.last] })
    } finally {
      if (this.spent >= this.manifest.budget_us) this.close('CPU_BUDGET_REACHED', 'The optical CPU budget is used up.')
    }
  }

  private checkReceipt(track: Track, receipt: Receipt, forward: boolean, bad: (why: string) => never): void {
    const known = ['run_id', 'job', 'attempt', 'execution', 'input_sha256', 'status', 'verified', 'started_us', 'user_us', 'system_us',
      'wall_us', 'reconciled', 'result_sha256', 'measurements', 'step']
    if (Object.keys(receipt).some(key => !known.includes(key))) bad('a receipt has an unknown field')
    if (typeof receipt.execution !== 'string' || !TOKEN.test(receipt.execution)
        || (track.latest !== undefined && receipt.execution !== track.latest.execution)) bad('every attempt needs one execution ID of its own')
    if (!['running', 'succeeded', 'failed', 'cancelled', 'transient'].includes(receipt.status) || typeof receipt.verified !== 'boolean') bad('a receipt has an invalid status')
    if (!forward) bad('a cumulative counter is invalid or went backwards')
    if (track.latest !== undefined && track.latest.status !== 'running') bad('a receipt followed the terminal one')
    if (receipt.status !== 'running') {
      if (receipt.reconciled !== true) bad('the job ended, but its meter could not account for all of its CPU time')
    } else if ((receipt.reconciled ?? false) !== false || receipt.result_sha256 !== undefined || receipt.measurements !== undefined) {
      bad('only a terminal receipt is reconciled and carries a result')
    }
    if ((receipt.status === 'succeeded') !== (receipt.result_sha256 !== undefined)
        || (receipt.result_sha256 !== undefined && (typeof receipt.result_sha256 !== 'string' || !DIGEST.test(receipt.result_sha256)))) {
      bad('a succeeded receipt, and no other, names the digest of its result')
    }
    if (receipt.measurements !== undefined && (receipt.status !== 'succeeded' || !validReadings(receipt.measurements))) {
      bad('readings must be typed numbers of a succeeded job')
    }
    if (receipt.step !== undefined && !Number.isSafeInteger(receipt.step)) bad('a receipt has an invalid step')
  }

  // ---- reviews

  /**
   * Run one independent review. The reviewer is a fresh session whose only tool seals its judgment. A mission reviewer
   * first sees the brief, the outcome of every settled job and its raw readings alone; rules, ranking, explanations and spend
   * follow once that judgment is sealed. Both stages keep the evidence cut of the request.
   */
  async review(actor: string, input: { kind: ReviewKind; rules?: string; explanations?: string; ranking?: readonly string[] },
               signal: AbortSignal): Promise<object> {
    this.owner(actor, 'review', input.kind)
    if (!this.rights.reviews.includes(input.kind)) {
      throw this.refuse(actor, 'review', 'CAPABILITY_ABSENT', `This run has no independent ${input.kind} review.`, input.kind)
    }
    const cut = [...this.evidence]
    const mission = input.kind === 'mission'
    let rank: string[] | undefined
    if (mission) {
      if (!input.rules?.trim() || !input.explanations?.trim()) throw this.refuse(actor, 'review', 'REVIEW_INVALID', 'A mission review needs rules and explanations.', input.kind)
      if (input.rules.length > PUBLIC_TEXT_MAX || input.explanations.length > PUBLIC_TEXT_MAX) {
        throw this.refuse(actor, 'review', 'REVIEW_INVALID', `Rules and explanations have at most ${PUBLIC_TEXT_MAX} characters each.`, input.kind)
      }
      const unusable = this.packets?.unusable?.({ rules: input.rules, explanations: input.explanations })
      if (unusable !== undefined) throw this.refuse(actor, 'review', 'REVIEW_TEXT', unusable, input.kind)
      const jobs = ranked(cut).map(item => item.job)
      const ranking = input.ranking ?? []
      if (ranking.length !== jobs.length || new Set(ranking).size !== jobs.length || !ranking.every(job => jobs.includes(job))) {
        throw this.refuse(actor, 'review', 'REVIEW_INVALID', `Rank every job that has readings exactly once: ${jobs.join(', ') || 'none'}.`, input.kind)
      }
      rank = ranking.map(job => cut.find(item => item.job === job)!.event)
    } else if (input.rules !== undefined || input.explanations !== undefined || input.ranking !== undefined) {
      throw this.refuse(actor, 'review', 'REVIEW_INVALID', 'An optical review takes no rules, ranking or explanations. It reads the technical history.', input.kind)
    }
    const provider = this.packets
    const texts = mission ? { rules: input.rules!, explanations: input.explanations!, rank: rank! } : {}
    const material: Material = { brief: this.brief, manifest: this.manifest, cut, kind: input.kind, spent: this.metered ? this.spent : null,
      history: [...this.history], ...texts }
    const own = written(buildPackets(material))
    this.checkDisclosure(actor, input.kind, own)
    const cause = this.authorize(actor, 'review', input.kind)
    const id = this.next('review-')
    const reviewer = this.host.newInstance()
    const lastCut = this.events.at(-1)!.source_id
    const stated = { review: id, kind: input.kind, instance: reviewer, ...texts }
    // Nothing is awaited since the cut, so every later result counts as late.
    const invite = this.emit('invite', stated, { actor, causes: [cause, ...(rank ?? [])] })
    const review: Review = { id, kind: input.kind, cut: lastCut, source: provider === undefined ? 'runtime' : 'provider', packets: {}, omits: [],
      delivered: {}, judgments: [], late: [], invite }
    const instance = enroll(reviewer, input.kind, id, { review, live: false, lastEvent: invite })
    this.reviews.set(id, review)
    this.instances.set(reviewer, instance)
    const stop = AbortSignal.any([signal, this.stopped.signal])
    const complete = (): boolean => review.judgments.length > 0 && review.judgments.length === Object.keys(review.packets).length
    try {
      if (provider === undefined) Object.assign(review, { packets: own, omits: runtimeOmits(cut) })
      else {
        Object.assign(review, await this.frozenPackets(actor, provider, { ...stated, cut: lastCut }, material, stop))
        this.checkDisclosure(actor, input.kind, review.packets)
        this.owner(actor, 'review', input.kind)
      }
      for (const item of review.omits) {
        this.omits.add(item)
        this.missing.add(`review evidence: ${item}`)
      }
      instance.live = true
      const run = await this.host.start({ instance: reviewer, name: id, label: `${input.kind} review`, kind: 'review', prompt: reviewPrompt(review), signal })
      await Promise.race([run.done.catch(() => undefined), new Promise<void>((resolve) => {
        if (stop.aborted) resolve()
        else stop.addEventListener('abort', () => resolve(), { once: true })
      })])
    } finally {
      // Material the reviewer's model never answered was no review. What the reviewer does with it is its own affair.
      const open = review.packets.initial === undefined ? 'initial' : this.openStage(review)
      if (open !== undefined && review.delivered[open] === undefined && !this.stopped.signal.aborted) this.missing.add(`${open} view of ${id}`)
      this.reviews.delete(id)
      this.record(input.kind, `review ${id}${complete() ? '' : ' (incomplete)'}`, review.judgments.map(j => `${j.stage}: ${j.verdict}. ${j.finding}`).join('\n'))
      await this.retire(reviewer)
    }
    const why = instance.modelFailure === undefined ? 'The reviewer ended without sealing every stage.'
      : `The reviewer's model request failed (${instance.modelFailure}), so it could not seal every stage.`
    return {
      review: id, kind: input.kind, complete: complete(), judgments: review.judgments,
      ...(review.late.length === 0 ? {} : { results_after_the_cut: [...new Set(review.late)] }),
      ...(review.omits.length === 0 ? {} : { evidence_the_reviewer_did_not_have: review.omits }),
      ...(complete() ? {} : { note: `${why} Do not report this review as done.` }),
    }
  }

  /** A provider's packets, checked, with the runtime's own line beside them. A refusal ends the review without a reviewer. */
  private async frozenPackets(actor: string, provider: ReviewPacketProvider, request: Parameters<ReviewPacketProvider['freeze']>[0],
                              material: Material, stop: AbortSignal): Promise<Pick<Review, 'packets' | 'supplement' | 'omits'>> {
    try {
      const frozen = await within(Promise.resolve().then(() => provider.freeze(structuredClone(request), { signal: stop })), stop, 0,
        () => denied('REVIEW_STOPPED', 'The review ended before its material was ready.'))
      // What is checked is what the reviewer will read: the packets as JSON.
      const plain = JSON.parse(sortedJson(frozen)) as FrozenPackets
      const { supplement, omits } = checkPackets(plain, material, this.names())
      return { packets: written(plain), supplement: sortedJson(supplement), omits }
    } catch (error) {
      if (stop.aborted) throw error
      this.missing.add(`usable review packet from ${token(provider.name)}`)
      const why = error instanceof PacketError ? error.message : `${token(provider.name)} failed`
      throw this.refuse(actor, 'review', 'REVIEW_INVALID', `The review packet cannot be used: ${why}.`, request.kind)
    }
  }

  private checkDisclosure(actor: string, kind: ReviewKind, { disclosure = '' }: Review['packets']): void {
    if (disclosure.length <= TOOL_RESULT_MAX) return
    throw this.refuse(actor, 'review', 'REVIEW_INVALID', `Rules, explanations and ranking are too long together: ${disclosure.length} of at most ${TOOL_RESULT_MAX} characters.`, kind)
  }

  /** Identifiers that would tell a blind reviewer who worked on the evidence. */
  private names(): string[] {
    return [this.manifest.run_id, ...[...this.instances.values()].flatMap(({ id, name }) => [id, name]), ...this.posts.keys()]
      .filter(name => /[-\d]/.test(name))
  }

  /** The stage a reviewer may judge next. */
  private openStage(review: Review): Stage | undefined {
    const stage: Stage = review.judgments.some(judgment => judgment.stage === 'initial') ? 'disclosure' : 'initial'
    return review.packets[stage] === undefined || review.judgments.some(judgment => judgment.stage === stage) ? undefined : stage
  }

  /**
   * Compare a reviewer's request with what its open stage may show. The first view is the reviewer's one instruction, its one
   * tool, the packet and its own answers. The second adds the disclosure as the answer to its sealed judgment.
   */
  private checkMaterial(instance: Instance, review: Review, call: OpenCall, request: Outbound): void {
    const stage = this.openStage(review)
    if (stage === undefined) return
    const refuse = (code: string, why: string): never => {
      this.missing.add(`${stage} view of ${review.id}`)
      throw this.refuse(instance.id, 'model-call', code, why, review.id)
    }
    const users = request.messages.filter(message => message.role === 'user').map(message => message.text.replace(SENDER, ''))
    if (request.system.trim() !== REVIEWER_PERSONA || request.tools.length !== 1 || request.tools[0] !== 'review_submit'
        || users.length !== 1 || users[0] !== reviewPrompt(review)
        || request.messages.some(message => !['user', 'assistant', 'tool'].includes(message.role))) {
      refuse('REVIEW_CONTAMINATED', 'The request holds something other than the material of this review.')
    }
    const text = stage === 'initial' ? users[0]! : request.messages.findLast(message => message.role === 'tool' && message.text.startsWith(DISCLOSURE_OPENING))?.text
    const sha256 = text === undefined ? undefined : packetDigest(text)
    if (sha256 === undefined || sha256 !== canonicalDigest(JSON.parse(review.packets[stage]!))) {
      return refuse('REVIEW_MATERIAL_LOST', 'The request does not hold the whole material of this stage.')
    }
    call.material = { stage, sha256, request: request.sha256 }
  }

  /** Report what a reviewer's request held once it is known whether the model answered it. Only an answered one is a delivery. */
  private settleMaterial(call: OpenCall, outcome: string): void {
    const { material } = call
    const review = this.instances.get(call.instance)?.review
    if (material === undefined || review === undefined) return
    delete call.material
    const { stage, sha256 } = material
    const delivered = outcome === 'completed'
    if (delivered && review.delivered[stage] !== undefined) return
    let cause = call.start
    if (delivered) {
      review.delivered[stage] = sha256
      cause = this.emit('packet', { review: review.id, stage, fresh: true }, { actor: call.instance, causes: [call.start] })
    }
    this.emit('review-material', { review: review.id, stage, call: call.id, delivered, sha256, request_sha256: material.request, cut: review.cut,
      source: review.source, omits: review.omits }, { causes: [cause] })
  }

  /** Seal one stage. The answer to a sealed first mission judgment is the disclosure. */
  submit(actor: string, input: { stage: Stage; verdict: Verdict; finding: string }): string {
    const instance = this.member(actor, 'judgment')
    const review = instance.review
    if (review === undefined) throw this.refuse(actor, 'judgment', 'REVIEWER_ONLY', 'Only a reviewer seals a judgment.')
    const stage = input.stage
    if (review.packets[stage] === undefined || review.delivered[stage] === undefined) {
      throw this.refuse(actor, 'judgment', 'DISCLOSURE_DENIED', 'That stage is not open. Judge the material you have.', review.id)
    }
    if (review.judgments.some(judgment => judgment.stage === stage)) {
      throw this.refuse(actor, 'judgment', 'JUDGMENT_SEALED', 'That judgment is sealed and cannot change.', review.id)
    }
    if (input.finding.trim() === '' || input.finding.length > PUBLIC_TEXT_MAX) {
      throw this.refuse(actor, 'judgment', 'REVIEW_INVALID', `A finding needs 1 to ${PUBLIC_TEXT_MAX} characters.`, review.id)
    }
    review.judgments.push({ stage, verdict: input.verdict, finding: input.finding })
    this.emit('judgment', { review: review.id, stage, delivery_sha256: review.delivered[stage], verdict: input.verdict, finding: input.finding }, { actor })
    if (stage === 'initial' && review.packets.disclosure !== undefined) {
      return DISCLOSURE_OPENING + ' Below are the team\'s rules, ranking, explanations and spend at the same evidence cut. '
        + 'Judge again: say what you keep, what you change and why. Then submit stage "disclosure".\n\n' + review.packets.disclosure
    }
    return 'Your judgment is sealed. The review is complete.'
  }
}

/** The packets as the reviewer reads them, each on one line. */
const written = ({ initial, disclosure }: Packets): Review['packets'] =>
  ({ initial: sortedJson(initial), ...(disclosure === undefined ? {} : { disclosure: sortedJson(disclosure) }) })

const LEDGER = 'reconciled delivery ledger'
const DELIVERY_FINISH_MS = 30_000

/** A task as somebody who has not seen it needs it. */
const taskText = (task: Task, ...more: string[]): string =>
  [`Task ${task.id}:\n${task.brief}`, ...[...task.followUps, ...more].map(text => `Follow-up:\n${text}`)].join('\n\n')

/** The whole system instruction of a reviewer. */
export const REVIEWER_PERSONA = 'You are an independent reviewer. You judge the material you are given and you change nothing.'
/** The line the runtime puts before a message from another agent. */
const SENDER = /^Agent \S+ sent a message: /
/** The runtime cuts the middle out of a longer tool result (12 500 tokens of 4 characters). A disclosure is one, and so is a page of the history. */
const TOOL_RESULT_MAX = 48_000
const DISCLOSURE_OPENING = 'Your first judgment is sealed.'
/** First line of every reviewer's first message. */
export const REVIEW_OPENING = 'Independent review. Judge only the material in this message.'

/** Whether a message is the one that starts a reviewer. */
export const isReviewPrompt = (text: string): boolean => text.replace(SENDER, '').startsWith(REVIEW_OPENING)

/** A provider's packet stays the last line. The line before it is the runtime's own. */
function reviewPrompt(review: Review): string {
  const mission = review.kind === 'mission'
  return [REVIEW_OPENING, mission
    ? 'You see the original brief, the public limits and every settled job under a neutral case name: its outcome and its raw readings. State whether the readings meet the goal, what is doubtful, what evidence is missing and what could be done.'
    : 'You see the original brief, the public limits, every settled job with its outcome and raw readings, and the technical history. Judge the optical reasoning and name tests that would tell competing explanations apart.',
  ...(review.omits.length === 0 ? [] : [`This material does not include: ${review.omits.join('; ')}. Say so where it limits your judgment.`]),
  'Seal your judgment with review_submit, stage "initial". It cannot change afterwards.'
    + (mission ? ' More material follows after that.' : ''),
  ...(review.supplement === undefined ? [] : ['The material is two lines of JSON. The first is the runtime\'s record: the public limits, the kind and outcome of every case and of '
    + `every job without readings${mission ? '' : ', and the team\'s technical history'}, and what is known about how each case was computed. The second is the packet with the brief and the raw readings.`]),
  '', ...(review.supplement === undefined ? [] : [review.supplement]), review.packets.initial].join('\n')
}

/** The digest of the packet on the last line of a reviewer's message. */
function packetDigest(text: string): string | undefined {
  try {
    return canonicalDigest(JSON.parse(text.slice(text.lastIndexOf('\n') + 1)))
  } catch {
    return undefined
  }
}
