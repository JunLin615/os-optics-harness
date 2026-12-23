/**
 * Wire format of a run's observations: what a host callback hands over, what the observer records, and the identifiers
 * and limits both sides check. Types and pure checks only, with no DeepSeek Harness import, so a client can read a
 * recorded stream without the runtime.
 */

/** Schema of the recorded stream. A reader refuses another major version. */
export const STREAM_SCHEMA = 'os-optics.run-observation.v1'
/** Schema of the run manifest a launcher may supply (budget, wall limit, model reference). */
export const MANIFEST_SCHEMA = 'os-optics.run.v1'

/** Opaque identifier, the same grammar as the Kit's delivery ledger. */
export const TOKEN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/
export const DIGEST = /^[a-f0-9]{64}$/

/** What the Kit's delivery ledger accepts from the designated host instance, and from nobody else. */
export const HOST_ACTIONS = ['signal', 'boundary', 'receipt', 'settle'] as const
export type HostAction = typeof HOST_ACTIONS[number]
export const SIGNAL_KINDS = ['request', 'blocked', 'unblocked', 'reply', 'automatic-continuation', 'queue', 'final', 'internal'] as const
export type SignalKind = typeof SIGNAL_KINDS[number]
/** Boundary evidence in the order it decides. An unknown (null) flag hides every flag after it. */
export const BOUNDARY_FLAGS = ['fatal', 'hard', 'pending', 'authority_ended', 'waiting', 'returned'] as const
export type BoundaryFlag = typeof BOUNDARY_FLAGS[number]

/** One observation as a host hands it to `observe(event)`. `causes` names earlier `source_id`s of the same run. */
export interface ObservedEvent {
  readonly run_id: string
  /** Unique within the run. The same event delivered again is ignored; another event under the same id is refused. */
  readonly source_id: string
  /** Run-relative monotonic time in integer microseconds, on the emitting host's clock. */
  readonly at_us: number
  /** The live instance that acted. */
  readonly actor: string
  readonly role: string | null
  readonly action: string
  readonly args: Readonly<Record<string, unknown>>
  readonly causes: readonly string[]
}

export type Observe = (event: ObservedEvent) => unknown

/**
 * What a source can report. A channel nobody declared is `unavailable`, which differs from a declared channel on which
 * nothing happened.
 */
export const CHANNELS = ['authorization', 'team', 'signals', 'boundary', 'receipts', 'reviews', 'delivery',
  'model-calls', 'messages', 'tools', 'queue', 'retries', 'compression', 'children', 'artifacts'] as const
export type Channel = typeof CHANNELS[number]

/** How an event's `at_us` was obtained. `wall-derived` is a wall clock minus the run's UTC start, never re-measured. */
export type Clock = 'monotonic' | 'wall-derived'

export interface SourceInfo {
  readonly name: string
  readonly clock: Clock
  readonly channels: readonly Channel[]
}

/** The three times an observation can have. Each one is null unless a source or the observer measured it. */
export interface Times {
  readonly generated_us: number | null
  readonly delivered_us: number | null
  readonly observed_us: number | null
}

export interface RunManifest {
  readonly schema: typeof MANIFEST_SCHEMA
  readonly run_id: string
  readonly budget_us?: number
  readonly wall_limit_us?: number
  readonly meter?: string
  readonly [key: string]: unknown
}

/** First record of a stream. */
export interface StreamHeader {
  readonly type: 'run'
  readonly schema: typeof STREAM_SCHEMA
  readonly run_id: string
  /** UTC start of the run, or null when no host supplied one. Never the time of the replay. */
  readonly started_utc: string | null
  readonly budget_us: number | null
  readonly wall_limit_us: number | null
  readonly meter: string | null
  readonly sources: readonly SourceInfo[]
  /** `shared` carries no message text, tool input or output. `local` does and stays with the authorised run owner. */
  readonly tier: 'local' | 'shared'
}

/** One serialized observation. */
export interface ObservationRecord extends ObservedEvent {
  readonly type: 'event'
  /** Observation order: 0, 1, 2 … */
  readonly seq: number
  readonly source: string
  readonly times: Times
  /** Causes the observer had not seen when the event arrived. */
  readonly missing_causes?: readonly string[]
  /** What was withheld or shortened, by reason. */
  readonly redacted?: Readonly<Record<string, number>>
  /** Local tier only: visible text and tool data, credentials removed. */
  readonly local?: Readonly<Record<string, unknown>>
}

/** An event the observer refused, kept so that the gap is visible. It holds no arguments. */
export interface RefusalRecord {
  readonly type: 'refused'
  readonly source: string
  readonly source_id: string | null
  readonly code: string
}

/** A source's own statement that it lost events. */
export interface GapRecord {
  readonly type: 'gap'
  readonly source: string
  readonly channel: Channel | null
  readonly code: string
  readonly count: number
}

/** Closes a stream whose owner stopped observing. It says nothing about how the run ended. */
export interface EndRecord { readonly type: 'end'; readonly events: number }

export type StreamRecord = StreamHeader | ObservationRecord | RefusalRecord | GapRecord | EndRecord

export class ObservationError extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.name = 'ObservationError'
    this.code = code
  }
}

export function fail(code: string, message: string): never { throw new ObservationError(code, message) }

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
export const isToken = (value: unknown): value is string => typeof value === 'string' && TOKEN.test(value)
export const isMicros = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0

/** Check one callback event. Fields outside the contract are not copied. */
export function checkEvent(value: unknown, runId: string): ObservedEvent {
  if (!isObject(value)) fail('EVENT_INVALID', 'expected an event object')
  const { run_id, source_id, at_us, actor, role, action, args, causes } = value
  if (!isToken(run_id) || !isToken(source_id) || !isToken(actor) || !isToken(action)) {
    fail('EVENT_INVALID', 'run_id, source_id, actor and action must be short opaque identifiers')
  }
  if (run_id !== runId) fail('RUN_MISMATCH', 'the event belongs to another run')
  if (role !== null && !isToken(role)) fail('EVENT_INVALID', 'role must be an identifier or null')
  if (!isMicros(at_us)) fail('TIME_INVALID', 'at_us must be a non-negative safe integer')
  if (!isObject(args)) fail('EVENT_INVALID', 'args must be an object')
  if (!Array.isArray(causes) || !causes.every(isToken)) fail('EVENT_INVALID', 'causes must be a list of source ids')
  if (causes.includes(source_id)) fail('CAUSE_INVALID', 'an event cannot cause itself')
  return { run_id, source_id, at_us, actor, role, action, args, causes: [...new Set(causes as string[])] }
}

/** Check a launcher's manifest. Only the limits the observer needs are read. */
export function checkManifest(value: unknown): RunManifest {
  if (!isObject(value) || value.schema !== MANIFEST_SCHEMA) fail('MANIFEST_INVALID', `expected ${MANIFEST_SCHEMA}`)
  if (!isToken(value.run_id)) fail('MANIFEST_INVALID', 'run_id must be an opaque identifier')
  for (const key of ['budget_us', 'wall_limit_us'] as const) {
    if (value[key] !== undefined && (!isMicros(value[key]) || value[key] === 0)) fail('MANIFEST_INVALID', `invalid ${key}`)
  }
  if (value.meter !== undefined && !isToken(value.meter)) fail('MANIFEST_INVALID', 'invalid meter')
  return value as unknown as RunManifest
}

/** JSON text with sorted keys, so equal values compare equal. */
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(item => canonical(item)).join(',')}]`
  if (isObject(value)) {
    return `{${Object.keys(value).filter(key => value[key] !== undefined).sort()
      .map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`
  }
  return JSON.stringify(value) ?? 'null'
}
