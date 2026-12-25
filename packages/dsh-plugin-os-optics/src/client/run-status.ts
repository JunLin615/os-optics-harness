/** The run status the chat header and the minimized pill show. */
import type { RunOutcome } from '../run-outcome.ts'
import { teamWaits, type DesignStopView } from './design-stop.ts'

export type RunStatus = 'no-session' | 'ready' | 'running' | 'waiting' | 'needs-input' | 'finished' | 'failed' | 'stopped'

/** What the runtime's client knows of the focused Session. */
export interface SessionFacts {
  readonly needsInput: boolean
  readonly running: boolean
  /** It waits to repeat a request to a model that is away (`model-patience.ts`). */
  readonly waiting?: boolean | undefined
  /** An error reached this page since the user's last message. */
  readonly error: boolean
  /** A turn was asked for: the conversation is not blank. */
  readonly used: boolean
  /** How its work ended (`run-outcome.ts`); undefined while the runtime has not said. */
  readonly outcome: RunOutcome | null | undefined
}

/** The status of one Session, from its own state. Idle alone never says how the work ended (Harness #38). */
export function sessionRunStatus(session: SessionFacts | undefined): RunStatus {
  if (session === undefined) return 'no-session'
  if (session.needsInput) return 'needs-input'
  if (session.running) return session.waiting === true ? 'waiting' : 'running'
  if (session.error) return 'failed'
  if (!session.used) return 'ready'
  switch (session.outcome) {
    case 'completed': return 'finished'
    case 'failed': return 'failed'
    case 'stopped': return 'stopped'
    default: return 'ready'
  }
}

/**
 * The status of the conversation: while its helpers or a command moved to the background work it runs, whatever the
 * lead's own turn did, or waits when all of them wait for the model; one the user stopped as a whole is stopped.
 */
export function conversationRunStatus(session: RunStatus, team: DesignStopView): RunStatus {
  if (session !== 'finished' && session !== 'ready' && session !== 'stopped') return session
  if (team.state === 'working') return teamWaits(team) && team.commands === undefined ? 'waiting' : 'running'
  return team.state === 'stopped' ? 'stopped' : session
}
