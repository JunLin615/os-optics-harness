/** Which messages of the user were not read yet, for the line above the composer (`WaitingMessage.tsx`). */
import type { InboxState } from '@deepseek-ai/dsh-agent/types'
import type { SessionSnapshot } from '@deepseek-ai/dsh-api-session-controller/client'
import type { MessageId } from '@deepseek-ai/dsh-llm/types'

/** The runtime's refusals of a steer that need no word: the turn ended or the message was read a moment before. */
export const READ_MEANWHILE: ReadonlySet<string> = new Set(['session/steer-unavailable', 'session/queue-item-not-found'])

/**
 * The user's messages that were not read, in the order in which they will be. While a turn runs, those that wait for its
 * end: one sent now is read at the next step. While nothing runs, that one waits too (the turn was stopped before it).
 * A message the chat already shows as the one that opens a turn is on its way (the runtime's strip leaves it out too).
 */
export function waitingMessages(inbox: InboxState | undefined, pending: SessionSnapshot['pendingSubmissions'], running: boolean): MessageId[] {
  if (inbox === undefined) return []
  const opening = new Set<unknown>(pending.filter(p => p.placement === 'transcript').map(p => p.requestId))
  return [...running ? [] : inbox['next-step'], ...inbox['next-turn']]
    .filter(({ source }) => source.kind === 'user' && !('rpcId' in source && opening.has(source.rpcId)))
    .map(({ id }) => id)
}
