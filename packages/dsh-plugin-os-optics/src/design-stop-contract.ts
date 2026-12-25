/**
 * The "Stop all work in this conversation" route shared by the plugin Host (`design-stop.ts`) and the workbench
 * (`client/design-stop.ts`).
 * Browser-safe: no Node or DOM API here.
 *
 * One exact route on the runtime's authenticated `/api` channel, POST only, JSON body `{ action, rootSessionId }`:
 *
 * - `status`: whether the conversation's lead (`rootSessionId`, a top-level Session) runs, which of its own helpers
 *   (subagent descendants) are still inside a turn, and whether the user stopped all its work (held until the user
 *   sends the conversation a new message; also by "Stop and archive"), since when (`stoppedAt`, durable), how many
 *   background jobs of the conversation still run then, and how many commands that the shell tool moved to the
 *   background at the time limit are still running.
 * - `stop`: stops every active helper of that conversation (deepest first) with the runtime's user interrupt, and the
 *   lead with the user's own Stop, ends their commands that the shell tool moved to the background at the time limit,
 *   and answers per helper what happened. Idempotent: a second stop answers `already-finished` for everything that no
 *   longer runs.
 */

export const DESIGN_STOP_PATH = '/api/os-optics.design-stop'
/** Browser-relative form of {@link DESIGN_STOP_PATH} (the page's base resolves it, in a browser and in Desktop). */
export const DESIGN_STOP_ROUTE = DESIGN_STOP_PATH.slice(1)
export const DESIGN_STOP_SCHEMA = 'os-optics.design-stop'
/** At most this many helpers are named in one answer (the counts are always complete). */
export const DESIGN_STOP_MAX_ROWS = 64

export type DesignStopAction = 'status' | 'stop'

export interface DesignStopRequest {
  readonly action: DesignStopAction
  readonly rootSessionId: string
}

/** One helper of the conversation (a subagent descendant of its lead). */
export interface DesignHelper {
  readonly id: string
  /** The helper's name as the team knows it (`commander/reviewer`), or its creation label; absent when it has none. */
  readonly name?: string
  /** Edge distance from the lead: direct helpers are 1. */
  readonly depth: number
}

export interface DesignStatusAnswer {
  readonly schema: typeof DESIGN_STOP_SCHEMA
  readonly v: 1
  readonly kind: 'status'
  readonly rootSessionId: string
  /** The lead is inside a turn. */
  readonly rootRunning: boolean
  /** The helpers inside a turn now (at most {@link DESIGN_STOP_MAX_ROWS}, deepest first). */
  readonly active: readonly DesignHelper[]
  /** How many helpers are inside a turn now. */
  readonly activeCount: number
  /** The user stopped all work in the conversation and has not sent it a new message since. */
  readonly stopped: boolean
  /**
   * When that stop was recorded (ISO 8601), while `stopped`. Durable: it survives an archive and its undo, reopening
   * the conversation and an app restart, so a later short turn (a wake the stop held) is never read as completion.
   */
  readonly stoppedAt?: string
  /** Jobs of the lead and its helpers that have not ended, while `stopped` (additive). */
  readonly backgroundJobs?: number
  /**
   * Commands of the lead and its helpers that began as ordinary calls and that the shell tool moved to the background
   * at its time limit, still running, without an open Viewer (additive; absent: none).
   */
  readonly movedCommands?: number
  /** Helpers inside a turn that wait for a model that is away (`model-patience.ts`; additive; absent: none). */
  readonly waitingCount?: number
}

/**
 * What happened to one agent: `stopped` (it was running and ended), `already-finished` (it was not running),
 * `stopping` (the stop was delivered but it was still running when the answer was written), `failed` (the runtime
 * refused the stop; `error` says why).
 */
export type StopOutcome = 'stopped' | 'already-finished' | 'stopping' | 'failed'
export const STOP_OUTCOMES: readonly StopOutcome[] = ['stopped', 'already-finished', 'stopping', 'failed']

export interface StopRow extends DesignHelper {
  readonly outcome: StopOutcome
  readonly error?: string
}

export interface DesignStopAnswer {
  readonly schema: typeof DESIGN_STOP_SCHEMA
  readonly v: 1
  readonly kind: 'stop'
  readonly rootSessionId: string
  /** The lead's own outcome. */
  readonly root: StopOutcome
  readonly rootError?: string
  /** Every helper that was running or is still running (at most {@link DESIGN_STOP_MAX_ROWS}, deepest first). */
  readonly helpers: readonly StopRow[]
  /** Counts over every helper of the conversation, by outcome (complete, also beyond the named rows). */
  readonly counts: Readonly<Record<StopOutcome, number>>
  /** Always true: the design stays stopped until the user sends the conversation a new message. */
  readonly stopped: true
}

/** A refusal: `bad-request` (body), `not-a-root` (a helper's id: stop its conversation instead), `not-found`, `unavailable`. */
export interface DesignStopError {
  readonly error: 'bad-request' | 'not-a-root' | 'not-found' | 'unavailable'
  readonly rootSessionId?: string
  readonly message?: string
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
/** Session ids are short opaque tokens; anything else is refused before it reaches the runtime. */
export const isSessionIdText = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= 200 && /^[\w.:-]+$/.test(value)

/**
 * Validate a POST body.
 * @param body - parsed JSON.
 * @returns the request, or undefined.
 */
export function parseDesignStopRequest(body: unknown): DesignStopRequest | undefined {
  if (!isObject(body)) return undefined
  if (body.action !== 'status' && body.action !== 'stop') return undefined
  if (!isSessionIdText(body.rootSessionId)) return undefined
  return { action: body.action, rootSessionId: body.rootSessionId }
}

function parseHelper(value: unknown): DesignHelper | undefined {
  if (!isObject(value) || !isSessionIdText(value.id)) return undefined
  if (typeof value.depth !== 'number' || !Number.isSafeInteger(value.depth) || value.depth < 1) return undefined
  const name = typeof value.name === 'string' && value.name !== '' ? value.name.slice(0, 200) : undefined
  return { id: value.id, depth: value.depth, ...(name === undefined ? {} : { name }) }
}

/**
 * Validate the Host's answer.
 * @param body - parsed JSON.
 * @returns the status or stop answer, or undefined for anything else.
 */
export function parseDesignStopAnswer(body: unknown): DesignStatusAnswer | DesignStopAnswer | undefined {
  if (!isObject(body) || body.schema !== DESIGN_STOP_SCHEMA || body.v !== 1 || !isSessionIdText(body.rootSessionId)) return undefined
  if (body.kind === 'status') {
    if (typeof body.rootRunning !== 'boolean' || typeof body.stopped !== 'boolean') return undefined
    if (!Array.isArray(body.active) || typeof body.activeCount !== 'number' || !Number.isSafeInteger(body.activeCount)) return undefined
    const active = body.active.map(parseHelper)
    if (active.some(row => row === undefined) || body.activeCount < active.length) return undefined
    return {
      schema: DESIGN_STOP_SCHEMA, v: 1, kind: 'status', rootSessionId: body.rootSessionId, rootRunning: body.rootRunning,
      active: active as DesignHelper[], activeCount: body.activeCount, stopped: body.stopped,
      ...(body.stopped && typeof body.stoppedAt === 'string' && !Number.isNaN(Date.parse(body.stoppedAt))
        ? { stoppedAt: body.stoppedAt } : {}),
      ...(body.stopped && Number.isSafeInteger(body.backgroundJobs) ? { backgroundJobs: body.backgroundJobs as number } : {}),
      ...(Number.isSafeInteger(body.movedCommands) && (body.movedCommands as number) > 0 ? { movedCommands: body.movedCommands as number } : {}),
      ...(Number.isSafeInteger(body.waitingCount) && (body.waitingCount as number) > 0 ? { waitingCount: body.waitingCount as number } : {}),
    }
  }
  if (body.kind === 'stop') {
    if (!STOP_OUTCOMES.includes(body.root as StopOutcome) || body.stopped !== true || !Array.isArray(body.helpers)) return undefined
    const helpers: StopRow[] = []
    for (const raw of body.helpers) {
      const helper = parseHelper(raw)
      if (helper === undefined || !isObject(raw) || !STOP_OUTCOMES.includes(raw.outcome as StopOutcome)) return undefined
      const error = typeof raw.error === 'string' ? raw.error.slice(0, 300) : undefined
      helpers.push({ ...helper, outcome: raw.outcome as StopOutcome, ...(error === undefined ? {} : { error }) })
    }
    if (!isObject(body.counts)) return undefined
    const counts = {} as Record<StopOutcome, number>
    for (const outcome of STOP_OUTCOMES) {
      const n = body.counts[outcome]
      if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < 0) return undefined
      counts[outcome] = n
    }
    const rootError = typeof body.rootError === 'string' ? body.rootError.slice(0, 300) : undefined
    return {
      schema: DESIGN_STOP_SCHEMA, v: 1, kind: 'stop', rootSessionId: body.rootSessionId, root: body.root as StopOutcome,
      ...(rootError === undefined ? {} : { rootError }), helpers, counts, stopped: true,
    }
  }
  return undefined
}
