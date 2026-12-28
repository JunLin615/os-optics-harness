/**
 * The interchange of an opt-in managed run: the host's run manifest in, observation events out.
 *
 * A host names one manifest (`os-optics.run.v1`) at launch. The runtime then enforces the organization it selects on
 * every real dispatch (`controller.ts`) and reports what it decided and did through a synchronous `observe(event)`
 * callback. This file has no runtime dependency, so a consumer can copy or import the types alone.
 *
 * An event's `args` carry exactly the fields the OS Optics Kit's delivery ledger expects for that action, so an adapter
 * maps them without guessing. Identifiers are this run's own `source_id`s: the adapter owns the mapping to ledger event
 * IDs. Events whose action is in {@link DIAGNOSTIC_ACTIONS} describe the runtime (a refusal, a wait, coverage) and are
 * never ledger transitions.
 */

export const RUN_SCHEMA = 'os-optics.run.v1'
/** Absolute path of the manifest file. Read once at launch, then removed from the process environment. */
export const RUN_ENV = 'OS_OPTICS_RUN_MANIFEST'
export const ARMS = Object.freeze(['B0', 'B1', 'Full'] as const)
export type Arm = typeof ARMS[number]
/** Who measures optical CPU. `manual` means nobody does, so numerical work is neither routed nor charged here. */
export const METERS = Object.freeze(['manual', 'host', 'synthetic'] as const)
export type Meter = typeof METERS[number]

/**
 * Who does what in one run, as choices that do not depend on each other. With it `arm` selects no rights. It only has to fit
 * the roster, for readers that know nothing else.
 */
export const ASSIGNMENT_SCHEMA = 'os-optics.assignment.v1'
export const ROSTERS = Object.freeze({ single: 'B0', fixed: 'B1', flexible: 'Full' } as const)
export interface Assignment {
  readonly schema: typeof ASSIGNMENT_SCHEMA
  /** One designer, a lead with posts that stay, or a lead who may add and dissolve posts and move tasks. */
  readonly roster: keyof typeof ROSTERS
  /** `posts`: the lead edits, measures and optimizes nothing itself. It directs, inspects, selects and closes. */
  readonly execution: 'owner' | 'posts'
  /** Independent reviews that may be asked for. */
  readonly reviews: readonly ReviewKind[]
  /** A post that keeps the brief, the decisions and the open items on record. */
  readonly secretary: boolean
}

export interface RunManifest {
  readonly schema: typeof RUN_SCHEMA
  readonly run_id: string
  readonly task: string
  readonly arm: Arm
  readonly capacity: number
  readonly budget_us: number
  readonly wall_limit_us: number
  readonly physical_cores: number
  readonly max_calls: number
  readonly model_ref: string
  readonly meter: Meter
  readonly assignment?: Assignment
}

/** Short opaque ASCII identifier, as the Kit's ledger accepts it. */
export const TOKEN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/
export const DIGEST = /^[a-f0-9]{64}$/
/** Most characters of public text one event or review stage carries, as in the Kit's ledger. */
export const PUBLIC_TEXT_MAX = 16_384

export class RunControlError extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(`${code}: ${message}`)
    this.name = 'RunControlError'
    this.code = code
  }
}

const KEYS = ['schema', 'run_id', 'task', 'arm', 'capacity', 'budget_us', 'wall_limit_us', 'physical_cores', 'max_calls',
  'model_ref', 'meter'] as const

/** Strictly parse a manifest: every field, no other field, this major version only. */
export function parseManifest(value: unknown): RunManifest {
  const bad = (why: string): never => { throw new RunControlError('RUN_MANIFEST_INVALID', why) }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return bad('expected a JSON object')
  const record = value as Record<string, unknown>
  if (record.schema !== RUN_SCHEMA) return bad(`expected schema ${RUN_SCHEMA}`)
  for (const key of Object.keys(record)) if (key !== 'assignment' && !(KEYS as readonly string[]).includes(key)) bad(`unknown field ${JSON.stringify(key)}`)
  for (const key of KEYS) if (!Object.hasOwn(record, key)) bad(`missing field ${key}`)
  for (const key of ['run_id', 'task', 'model_ref'] as const) {
    if (typeof record[key] !== 'string' || !TOKEN.test(record[key])) bad(`${key} must be a short opaque identifier`)
  }
  for (const key of ['capacity', 'budget_us', 'wall_limit_us', 'physical_cores', 'max_calls'] as const) {
    if (!Number.isSafeInteger(record[key]) || (record[key] as number) < 1) bad(`${key} must be a positive integer`)
  }
  if (!ARMS.includes(record.arm as Arm)) bad(`arm must be one of ${ARMS.join(', ')}`)
  if (!METERS.includes(record.meter as Meter)) bad(`meter must be one of ${METERS.join(', ')}`)
  return Object.freeze({ ...record, ...(Object.hasOwn(record, 'assignment') ? { assignment: parseAssignment(record.assignment, record.arm as Arm) } : {}) }) as unknown as RunManifest
}

function parseAssignment(value: unknown, arm: Arm): Assignment {
  const bad = (why: string): never => { throw new RunControlError('RUN_MANIFEST_INVALID', `assignment: ${why}`) }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return bad('expected a JSON object')
  const { schema, roster, execution, reviews, secretary, ...rest } = value as Record<string, unknown>
  if (schema !== ASSIGNMENT_SCHEMA) bad(`expected schema ${ASSIGNMENT_SCHEMA}`)
  if (Object.keys(rest).length > 0) bad(`unknown field ${JSON.stringify(Object.keys(rest)[0])}`)
  if (typeof roster !== 'string' || !Object.hasOwn(ROSTERS, roster)) bad(`roster must be one of ${Object.keys(ROSTERS).join(', ')}`)
  if (execution !== 'owner' && execution !== 'posts') bad('execution must be owner or posts')
  if (!Array.isArray(reviews) || new Set(reviews).size !== reviews.length || !reviews.every(kind => kind === 'optical' || kind === 'mission')) {
    bad('reviews must list optical, mission, both or neither')
  }
  if (typeof secretary !== 'boolean') bad('secretary must be true or false')
  if (arm !== ROSTERS[roster as Assignment['roster']]) bad(`roster ${String(roster)} needs arm ${ROSTERS[roster as Assignment['roster']]}`)
  if (roster === 'single' && (execution !== 'owner' || (reviews as unknown[]).length > 0 || secretary)) bad('a single designer executes alone, without reviews and secretary')
  return Object.freeze({ schema, roster, execution, reviews: Object.freeze([...reviews as ReviewKind[]]), secretary }) as Assignment
}

// ---- events

export type DesignPost = string
export type ReviewKind = 'optical' | 'mission'
export type Role = 'host' | ReviewKind | DesignPost
export type JobKind = 'optics' | 'external' | 'optimizer' | 'proxy' | 'tolerance' | 'cache'
export const JOB_KINDS: readonly JobKind[] = Object.freeze(['optics', 'external', 'optimizer', 'proxy', 'tolerance', 'cache'])

/** The quantities a reading may have, with the unit of each, as in the Kit's ledger. */
export const READING_UNITS = Object.freeze({
  mtf: '1', illumination: '1', distortion: '1', ttl: 'mm', rear: 'mm', efl: 'mm', f_number: '1', yield: '1', throughput: '1',
} as const)

/** One raw reading that may enter a blind review packet: typed numbers only, no names or free text. */
export interface Reading {
  readonly quantity: keyof typeof READING_UNITS
  readonly unit: string
  readonly value: number | null
  readonly field?: number
  readonly axis?: 'radial' | 'perpendicular' | 'x' | 'y'
  readonly wavelength_nm?: number
}

/** A cumulative execution counter, as the numerical provider measured it. Field names are the Kit ledger's. */
export interface Receipt {
  readonly run_id: string
  readonly job: string
  readonly attempt: number
  /** Unique in the run: one attempt of one job. */
  readonly execution: string
  readonly input_sha256: string
  readonly status: 'running' | 'succeeded' | 'failed' | 'cancelled' | 'transient'
  readonly verified: boolean
  readonly started_us: number
  readonly user_us: number
  readonly system_us: number
  readonly wall_us: number
  /** True on a terminal receipt. Absent or false while the job runs. */
  readonly reconciled?: boolean
  /** Required on, and only allowed with, `succeeded`. */
  readonly result_sha256?: string
  /** Only with `succeeded`. Those of an unverified receipt are reported as such and reach no history, packet or ranking. */
  readonly measurements?: readonly Reading[]
  readonly step?: number
}

/** `args` by ledger action. */
export interface LedgerArgs {
  assign: { post: DesignPost; previous: string | null; instance: string }
  delegate: { task_id: string; post: DesignPost }
  reassign: { task_id: string; post: DesignPost }
  'finish-task': { task_id: string }
  /** `model` is the observed model id as a token; the exact route is in the `call-route` diagnostic. */
  'call-start': { call: string; model: string; started_us: number; task_id?: string }
  /** `provider_us` is null: the pinned runtime reports no provider-side time. */
  'call-end': { call: string; ended_us: number; provider_us: number | null }
  /** `rank` lists `source_id`s of `receipt` events, best first. */
  invite: { review: string; kind: ReviewKind; instance: string; rules?: string; explanations?: string; rank?: readonly string[] }
  packet: { review: string; stage: 'initial' | 'disclosure'; fresh: true }
  judgment: { review: string; stage: 'initial' | 'disclosure'; delivery_sha256: string
              verdict: 'accept' | 'reject' | 'unknown'; finding: string }
  /**
   * An agent was given the results it cites, in the request of `call`. A decision to run a job cites the mandate it acts on
   * and the results that agent had been given since its last decision. It says what the agent could know, not why it decided.
   */
  observe: { call: string }
  decision: { decision: string; task_id?: string }
  job: { job: string; kind: JobKind; input_sha256: string; task_id?: string
         attribution?: { action: string; origin: 'team'; operation: string; design_sha256?: string } }
  cancel: { job: string }
  retry: { job: string }
  receipt: Receipt
  signal: { kind: 'request'; logical_id: string; transmission: string; recipient: 'user'; text: string }
    | { kind: 'reply'; logical_id: string; transmission: string; recipient: 'team'; text: string; sender: 'host'; request_id: string }
    /** The closing answer of the top-level conversation. It is no evidence about how the run ended. */
    | { kind: 'final'; logical_id: string; transmission: string; recipient: 'user'; text: string }
  /** The owner closed the delivery with the Kit, and its ledger accepted that. */
  close: Record<string, never>
}

interface MessageRefs { messages: number; ids: readonly (string | null)[]; digests: readonly string[] }

/** The runtime's own facts, never ledger transitions. */
export interface DiagnosticArgs {
  'history-loaded': MessageRefs & { sha256: string; seqs: readonly number[]; estimated_tokens: number | null }
  'call-input': MessageRefs & { call: string; purpose: string }
  /** First event. `utc` is the wall clock at `at_us` 0; `clock` names the source of every `at_us`. */
  'run-start': { utc: string; clock: 'process-monotonic'; arm: Arm; owner: DesignPost; posts: readonly DesignPost[]
                 max_calls: { requested: number; effective: number }; model_ref: string; coverage: Coverage
                 /** What the host asked for and what is in force, if the manifest has an assignment. */
                 assignment?: { requested: Assignment; effective: Omit<Assignment, 'schema'> & { reorganize: boolean } } }
  /** The decision on a gated operation, recorded before any side effect. An admitted model call shows as `call-start`. */
  authorize: { operation: string; allowed: boolean; code?: string; target?: string }
  /** The exact route of a call, and why it was made (`conversation`, `compaction`, ...). */
  'call-route': { call: string; provider: string; model: string; reasoning_effort: string | null; purpose: string }
  /** How the call ended: `completed`, a failure code, or why the runtime cut it. */
  'call-outcome': { call: string; outcome: string }
  /** A call that waited for an inference slot, reported when it got one. */
  'call-wait': { call: string; waited_us: number; reason: 'shared-limit' | 'post-busy' }
  /**
   * The material of one review stage in a request the reviewer's model got. `sha256` is the digest of the packet found in
   * that request, `request_sha256` of the whole request. With `delivered` false the call failed, so the stage is not
   * delivered and no `packet` event exists for this attempt. `omits` names evidence the packet lacks. It holds nothing newer than
   * `cut`; `review-late` names results that came after.
   */
  'review-material': { review: string; stage: 'initial' | 'disclosure'; call: string; delivered: boolean; sha256: string; request_sha256: string
                       cut: string | null; source: 'runtime' | 'provider'; omits: readonly string[] }
  /** `receipt` is the event that names the later result: its receipt, or the job when no usable receipt came. */
  'review-late': { review: string; receipt: string }
  /** A job that ended without an accepted final receipt. `charged_us` is all that was charged for it so far, also what
   *  no `receipt` shows. */
  'job-unsettled': { job: string; charged_us: number }
  /**
   * What a job was asked to run, beside its `job`. `call` is the tool call that asked. `launched` has only words of the command
   * trees of the Kit and the Engine, or `python` or `other`: what was started, not why. `designs` are the SHA-256 digests of the
   * project files among its inputs, so a file that changed under the same name is another design.
   */
  'job-source': { job: string; call: string | null; origin: 'team'; launched: readonly string[]; designs: readonly string[] }
  /** The project file the readings of a job belong to, by the digest of its content. Null when that is not known. */
  'job-design': { job: string; execution: string; design: string | null }
  /** A shell call used the Kit without a job, for example to read a record. Its CPU time is not metered. A line with several
   *  different OS Optics commands gives one event for each, with the same `call`. */
  'kit-command': { call: string | null; launched: readonly string[] }
  /** The secretary replaced one part of the team's record. */
  record: { kind: RecordPart; sha256: string }
  /** The whole text of a question whose `signal` had to be cut to {@link PUBLIC_TEXT_MAX} characters. */
  'question-text': { logical_id: string; text: string }
  /**
   * Runtime state when a limit other than the CPU budget stops the run, before the owner closes the delivery, and at the end.
   * Null is unknown. Flag names match the Kit's `boundary`. `waiting` is false: no operation of this runtime ends the run with
   * a request to the user, and a text that asks for something is not taken for one.
   */
  'run-state': { fatal: boolean | null; hard: boolean | null; pending: boolean | null; authority_ended: boolean | null
                 waiting: boolean | null; returned: boolean | null; reason: string }
}

/** The parts of the team's record. */
export const RECORD_PARTS = Object.freeze(['brief', 'decisions', 'open_items'] as const)
export type RecordPart = typeof RECORD_PARTS[number]

export type LedgerAction = keyof LedgerArgs
export type DiagnosticAction = keyof DiagnosticArgs
export const DIAGNOSTIC_ACTIONS: readonly DiagnosticAction[] = Object.freeze(['run-start', 'authorize', 'call-route', 'call-outcome', 'call-wait', 'history-loaded', 'call-input',
  'review-material', 'review-late', 'job-unsettled', 'job-source', 'job-design', 'kit-command', 'record', 'question-text', 'run-state'])

type ArgsOf = LedgerArgs & DiagnosticArgs
export type RunEvent = { readonly [A in keyof ArgsOf]: {
  readonly run_id: string
  /** Unique in the run. A repeated delivery repeats it with the same content. */
  readonly source_id: string
  /** Integer microseconds since the assignment reached the team; earlier setup is at 0. */
  readonly at_us: number
  /** The live instance (a Session id), or {@link HOST_ACTOR}. */
  readonly actor: string
  readonly role: Role
  readonly action: A
  readonly args: ArgsOf[A]
  /** Earlier `source_id`s this event follows from. */
  readonly causes: readonly string[]
} }[keyof ArgsOf]

/**
 * The passive sink, called synchronously at the policy boundary. A sink that throws or whose promise rejects is dropped and
 * leaves the run unqualified. It never stops the run.
 */
export type Observe = (event: RunEvent) => unknown
export const HOST_ACTOR = 'host-1'

// ---- coverage

/** What this runtime enforces, observes or leaves to somebody else in one run. */
export interface Coverage {
  /** `detached`: the last sink left before the end. */
  readonly observer: 'attached' | 'absent' | 'detached' | 'failed'
  readonly numerical: 'provider' | 'unmetered'
  readonly review_packets: 'runtime' | 'provider' | 'not-applicable'
  /** Evidence the review packets leave out. A provider's packets are judged as they come, so its list can grow. */
  readonly review_omits: readonly string[]
  /** `ledger`: a connected provider keeps the run's delivery ledger. */
  readonly delivery: 'ledger' | 'absent'
  /** No agent has a web, MCP or desktop tool. A shell or a numerical program can still reach the network. */
  readonly external_information: 'tools-disabled'
  /** Neither is enforced by this plugin; the host or the numerical provider must do it. */
  readonly physical_cores: 'not-enforced-here'
  readonly capacity: 'not-enforced-here'
}

export interface RunReport {
  readonly run_id: string
  readonly arm: Arm
  readonly assignment?: Assignment
  /** Whether every control the manifest requires was present and working for the whole run. */
  readonly qualified: boolean
  readonly missing: readonly string[]
  readonly coverage: Coverage
  readonly events: number
  readonly calls: number
  readonly spent_us: number | null
  /** The limit that stopped the run. */
  readonly stop: string | null
  /** Whether the conversation ended without a completed answer: by a limit, an error or an interruption. */
  readonly failed: boolean
  /** Why the lead's last model call failed, such as `SERVER`, if the run ended without a completed answer while its model was away. */
  readonly model_failure: string | null
}

// ---- the numerical provider

export const PROVIDER_GRACE_MS = 5000

/** One authorized execution. `argv` and `cwd` stay on this machine and are never part of an event. */
export interface NumericalRequest {
  readonly run_id: string
  readonly job: string
  readonly attempt: number
  readonly kind: JobKind
  readonly input_sha256: string
  /** Team-wide optical CPU left at admission. */
  readonly remaining_us: number
  /** Run-relative deadline, on the clock of `now_us`. */
  readonly deadline_us: number
  readonly now_us: number
  /** What the machine's monotonic clock (`process.hrtime`) read at time zero, in microseconds. */
  readonly origin_us: number
  readonly physical_cores: number
  /** The command as the agent gave it. */
  readonly argv: readonly string[]
  /**
   * What to start: `argv` inside the file sandbox that the agent's shell commands get, or `argv` itself without one. A provider
   * that starts `argv` lets the agent write where its shell cannot.
   */
  readonly launch: readonly string[]
  readonly cwd: string
  /**
   * What `input_sha256` covers, by the Kit's rule for input files: the digest of `input_document` if there are no `inputs`, else
   * the canonical digest of the list of file digests, `input_document` first. The document is JSON that names the command and
   * the inputs. A provider compares them again right before the command starts.
   */
  readonly input_document: string
  /** Absolute paths. */
  readonly inputs: readonly string[]
  /** The managed `DSH_*` variables of the calling agent's shell. */
  readonly environment: Readonly<Record<string, string>>
}
export interface NumericalResult {
  /** The terminal, reconciled receipt. */
  readonly receipt: Receipt
  /** SHA-256 of the project file its readings belong to, if that is known. */
  readonly design_sha256?: string
  /** Text for the calling agent: the result of a job that succeeded, or the diagnostics of one that failed. */
  readonly output?: string
}
/**
 * Whoever runs and measures numerical work. The runtime checks authority and limits before it calls `run`. When `signal`
 * aborts, the provider stops the work and returns its final receipt within {@link PROVIDER_GRACE_MS}. After that the run
 * goes on without it and reports the receipt as missing.
 */
export interface NumericalProvider {
  readonly name: string
  readonly meter: Exclude<Meter, 'manual'>
  /** Awaited before time zero. A rejection refuses the run before any model call. */
  prepare?(): Promise<void>
  run(request: NumericalRequest, host: { signal: AbortSignal; onReceipt(receipt: Receipt): void }): Promise<NumericalResult>
}

/** One settled job in a review packet, under a neutral name. */
export interface ReviewCase {
  /** `case-0`, `case-1`, ... in the order of the canonical digests of `readings`, which says nothing about the team's opinion. */
  readonly case: string
  readonly kind?: JobKind
  readonly status?: 'succeeded' | 'failed' | 'cancelled' | 'transient' | 'unknown'
  readonly verified?: boolean
  /** Empty for a job without an accepted result. */
  readonly readings: readonly Reading[]
  /** The design that was computed, as neutral data without names or paths. */
  readonly prescription?: object
  /** How it was measured. */
  readonly conditions?: object
}
/**
 * Supplies the packets of one review, for example those the Kit's delivery ledger froze for the same `invite`. By default the
 * runtime builds them. The `invite` is reported before `freeze` is called, so the cut lies before every later result.
 *
 * `initial` is `{ brief, constraints, raw: ReviewCase[] }`, for an optical review with `technical_history`. `disclosure`, for a
 * mission review only, is `{ initial_sha256, rules, rank, explanations, spent_us }`, where `rank` lists case names and
 * `spent_us` is the spend at the cut. The runtime compares these fields with its own record of the cut and refuses the review
 * when they differ or when a mission's first view names a member, a job, a path, a rule or a ranking. All cases state the
 * same fields. The reviewer reads the packet as supplied. Beside it the runtime states the public limits of the run, the kind
 * and outcome of every case and of every job without readings and, for an optical review, the team's own history.
 */
export interface ReviewPacketProvider {
  readonly name: string
  /** Asked before a mission review starts: why its texts cannot be used, for the agent to reword them. Nothing has happened then. */
  unusable?(texts: { readonly rules: string; readonly explanations: string }): string | undefined
  /** `cut` is the last event whose results belong into the packet. */
  freeze(request: { review: string; kind: ReviewKind; instance: string; cut: string; rules?: string; explanations?: string; rank?: readonly string[] },
         host: { signal: AbortSignal }): Promise<FrozenPackets>
}
export interface FrozenPackets {
  readonly initial: unknown
  readonly disclosure?: unknown
  /** The event that names the result of each case. Equal readings do not make two jobs the same, so this is never guessed. */
  readonly receipts: Readonly<Record<string, string>>
  /** What was computed in a case and how, as neutral data without names or paths. The reviewer reads it beside the packet. */
  readonly evidence?: Readonly<Record<string, { readonly prescription?: object; readonly conditions?: object }>>
}

// ---- the delivery

/** The run as it is just before time zero. */
export interface DeliveryStart {
  /** The top-level conversation, which owns the delivery. */
  readonly instance: string
  /** The assignment, word for word. */
  readonly brief: string
  /** The requirement's working folder. */
  readonly folder: string
  /** The managed `DSH_*` variables of the owner's shell. They name the requirement. */
  readonly environment: Readonly<Record<string, string>>
}
/**
 * Whoever keeps the run's delivery ledger. The team edits the set with the Kit's own commands. The provider issues it, records
 * what the runtime reports and is the only host writer.
 */
export interface DeliveryProvider {
  readonly name: string
  /** Issue the set with its removable start. Awaited before time zero. A rejection refuses the run before any model call. */
  issue(start: DeliveryStart): Promise<void>
  /**
   * Called before a tool call that uses the Kit. It resolves once the ledger holds everything reported so far that it can take.
   * Until the matching `leave`, the provider writes nothing more on its own, so what the call reads stays valid. Several calls
   * can be in at once. Each of them, a review and the end of the run still bring the ledger up to date.
   */
  enter(): Promise<void>
  /** `closed`: the owner has closed the delivery. */
  leave(): Promise<{ readonly closed: boolean }>
  /** Called after the last event. It rejects when the ledger could not be reconciled with the run. */
  finish(): Promise<void>
}
