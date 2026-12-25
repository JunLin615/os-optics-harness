/**
 * How the conversation's work ended, kept by the runtime with the Session (Harness #38).
 *
 * The runtime tells a client only whether a Session runs. An error reaches the page that was open when it happened and
 * a user's Stop reaches none, so a reopened conversation looked finished whatever had happened. The durable fact is in
 * the Session's log (`turn/end`), and the runtime folds registered projections over that log for live, reopened and
 * restarted Sessions alike. This module registers one.
 *
 * The last turn alone would not do: after a Stop or an error a helper's report or a background job's notice still wakes
 * the lead for a short turn of its own, which completes. Stopped or failed work therefore stays so until a turn carries
 * a request to work: the user's message, answer to an open question or Continue, a schedule, a goal round, or in a
 * helper its lead's message.
 */

export const RUN_OUTCOME_KEY = 'osOpticsRunOutcome'

const OUTCOMES = ['completed', 'stopped', 'failed'] as const
export type RunOutcome = (typeof OUTCOMES)[number]

export interface RunOutcomeState {
  /** The Session is a helper: its lead's messages are requests. */
  readonly helper: boolean
  /** The open turn carries a request to work. */
  readonly requested: boolean
  /** How the work ended, or null before the first turn has. */
  readonly outcome: RunOutcome | null
}

/** The subset of a runtime Session event read here. */
interface LogEvent {
  readonly type: string
  readonly data?: unknown
}

/** `session-auto-resume` (not in the product's composition) continues a turn a closed app cut off. */
const REQUESTS: ReadonlySet<unknown> = new Set(['user', 'user-question-reply', 'retry', 'schedule', 'goal', 'session-auto-resume'])

function ended(state: RunOutcomeState, kind: unknown): RunOutcome | null {
  switch (kind) {
    case 'completed':
    // The answer reached the model's length limit; the chat says so itself.
    case 'max-tokens':
      return state.requested || state.outcome === null ? 'completed' : state.outcome
    case 'error':
      return 'failed'
    // Held back before any step (a stopped or archived conversation): nothing was done, so nothing changes.
    case 'blocked':
      return state.outcome ?? 'stopped'
    // Cancelled, cut off when the app closed or crashed, or copied while it ran.
    case 'aborted':
    case 'interrupted':
    case 'forked':
      return 'stopped'
    default:
      return state.outcome
  }
}

/** The runtime validates a stored state and the value it sends with these. */
function parseOutcome(value: unknown): RunOutcome | null {
  if (value === null || OUTCOMES.includes(value as RunOutcome)) return value as RunOutcome | null
  throw new TypeError('not a run outcome')
}
function parseState(value: unknown): RunOutcomeState {
  const { helper, requested, outcome } = value as RunOutcomeState
  if (typeof helper !== 'boolean' || typeof requested !== 'boolean') throw new TypeError('not a run outcome state')
  return { helper, requested, outcome: parseOutcome(outcome) }
}

export const runOutcomeProjection = {
  key: RUN_OUTCOME_KEY,
  /** Raise it when the state or the rules change: the runtime then folds the log again. */
  stateVersion: 2,
  stateSchema: { parse: parseState },
  init: (header: { readonly origin?: string }): RunOutcomeState => ({ helper: header.origin === 'subagent', requested: false, outcome: null }),
  apply(state: RunOutcomeState, event: LogEvent): RunOutcomeState {
    if (event.type === 'turn/start') return state.requested ? { ...state, requested: false } : state
    if (event.type === 'user/message') {
      const kind = (event.data as { source?: { kind?: unknown } } | undefined)?.source?.kind
      return !state.requested && (REQUESTS.has(kind) || (state.helper && kind === 'agent-message')) ? { ...state, requested: true } : state
    }
    if (event.type !== 'turn/end') return state
    const outcome = ended(state, (event.data as { reason?: { kind?: unknown } } | undefined)?.reason?.kind)
    return outcome === state.outcome ? state : { ...state, outcome }
  },
  wire: { viewSchema: { parse: parseOutcome }, view: (state: RunOutcomeState): RunOutcome | null => state.outcome, summary: false },
}

/** Whether a Session waits to repeat a model request (`dsh-llm-retry`, `model-patience.ts`), for the run status. */
export const MODEL_WAIT_KEY = 'osOpticsModelWait'
/** A shorter pause passes before it can be read. */
const SHOWN_FROM_MS = 2000
const parseWait = (value: unknown): boolean => {
  if (typeof value !== 'boolean') throw new TypeError('not a model wait')
  return value
}
export const modelWaitProjection = {
  key: MODEL_WAIT_KEY,
  stateVersion: 1,
  stateSchema: { parse: parseWait },
  init: (): boolean => false,
  apply(state: boolean, event: LogEvent): boolean {
    if (event.type === 'llm/retry') return (event.data as { delayMs: number }).delayMs >= SHOWN_FROM_MS
    return event.type === 'llm/retry-started' || event.type === 'turn/end' || event.type === 'turn/start' ? false : state
  },
  wire: { viewSchema: { parse: parseWait }, view: (state: boolean): boolean => state, summary: false },
}

export interface RunOutcomeHostContext {
  inject(names: string[], callback: (ctx: { sessionProjections: { register(definition: typeof runOutcomeProjection | typeof modelWaitProjection): unknown } }) => void): unknown
}

/** Register the projections of the run status while the runtime's registry runs; they are released with the plugin. */
export function installRunOutcome(ctx: RunOutcomeHostContext): void {
  ctx.inject(['sessionProjections'], (child) => {
    void child.sessionProjections.register(runOutcomeProjection)
    void child.sessionProjections.register(modelWaitProjection)
  })
}
