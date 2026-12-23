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
  for (const key of Object.keys(record)) if (!(KEYS as readonly string[]).includes(key)) bad(`unknown field ${JSON.stringify(key)}`)
  for (const key of KEYS) if (!Object.hasOwn(record, key)) bad(`missing field ${key}`)
  for (const key of ['run_id', 'task', 'model_ref'] as const) {
    if (typeof record[key] !== 'string' || !TOKEN.test(record[key])) bad(`${key} must be a short opaque identifier`)
  }
  for (const key of ['capacity', 'budget_us', 'wall_limit_us', 'physical_cores', 'max_calls'] as const) {
    if (!Number.isSafeInteger(record[key]) || (record[key] as number) < 1) bad(`${key} must be a positive integer`)
  }
  if (!ARMS.includes(record.arm as Arm)) bad(`arm must be one of ${ARMS.join(', ')}`)
  if (!METERS.includes(record.meter as Meter)) bad(`meter must be one of ${METERS.join(', ')}`)
  return Object.freeze({ ...record }) as unknown as RunManifest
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
  job: { job: string; kind: JobKind; input_sha256: string; task_id?: string }
  cancel: { job: string }
  retry: { job: string }
  receipt: Receipt
  signal: { kind: 'request'; logical_id: string; transmission: string; recipient: 'user'; text: string }
    | { kind: 'reply'; logical_id: string; transmission: string; recipient: 'team'; text: string; sender: 'host'; request_id: string }
}

/** The runtime's own facts, never ledger transitions. */
export interface DiagnosticArgs {
  /** First event. `utc` is the wall clock at `at_us` 0; `clock` names the source of every `at_us`. */
  'run-start': { utc: string; clock: 'process-monotonic'; arm: Arm; owner: DesignPost; posts: readonly DesignPost[]
                 max_calls: { requested: number; effective: number }; model_ref: string; coverage: Coverage }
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
  /** The whole text of a question whose `signal` had to be cut to {@link PUBLIC_TEXT_MAX} characters. */
  'question-text': { logical_id: string; text: string }
  /** Runtime state at a quiet point. Null is unknown. Flag names match the Kit's `boundary`. */
  'run-state': { fatal: boolean | null; hard: boolean | null; pending: boolean | null; authority_ended: boolean | null
                 waiting: boolean | null; returned: boolean | null; reason: string }
}

export type LedgerAction = keyof LedgerArgs
export type DiagnosticAction = keyof DiagnosticArgs
export const DIAGNOSTIC_ACTIONS: readonly DiagnosticAction[] = Object.freeze(['run-start', 'authorize', 'call-route', 'call-outcome', 'call-wait',
  'review-material', 'review-late', 'job-unsettled', 'question-text', 'run-state'])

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
  /** No agent has a web, MCP or desktop tool. A shell or a numerical program can still reach the network. */
  readonly external_information: 'tools-disabled'
  /** Neither is enforced by this plugin; the host or the numerical provider must do it. */
  readonly physical_cores: 'not-enforced-here'
  readonly capacity: 'not-enforced-here'
}

export interface RunReport {
  readonly run_id: string
  readonly arm: Arm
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
  readonly physical_cores: number
  readonly argv: readonly string[]
  readonly cwd: string
}
export interface NumericalResult {
  /** The terminal, reconciled receipt. */
  readonly receipt: Receipt
  /** Text returned to the calling agent, for a finished job only. */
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
 * Freezes the material of one review. The Kit's own packets can be supplied here; by default the runtime builds them.
 *
 * `initial` is `{ brief, constraints, raw: ReviewCase[], not_included? }`, for an optical review with `technical_history`.
 * `disclosure`, for a mission review only, is `{ initial_sha256, rules, rank, explanations, spent_us }`, where `rank` lists case
 * names and `spent_us` is the spend at the cut. The runtime compares these fields with its own record of the cut and refuses the
 * review when they differ or when a mission's first view names a member, a job, a path, a rule or a ranking. All cases state
 * the same fields, `technical_history` is the one of the request, and `not_included` lists exactly what is missing. A packet
 * without public limits, failed jobs, prescriptions or conditions is used, but the run is then not qualified. What
 * `constraints`, `prescription` and `conditions` say beyond that is the provider's responsibility.
 */
export interface ReviewPacketProvider {
  readonly name: string
  /** `cut` is the last event whose results belong into the packet. `technical_history` comes with an optical review only. */
  freeze(request: { review: string; kind: ReviewKind; instance: string; cut: string; rules?: string; explanations?: string; rank?: readonly string[];
                    technical_history?: readonly unknown[] },
         host: { signal: AbortSignal }): Promise<{ initial: unknown; disclosure?: unknown }>
}
