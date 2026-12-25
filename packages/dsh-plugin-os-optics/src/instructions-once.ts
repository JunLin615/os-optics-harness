/**
 * The workspace instructions (AGENTS.md) once per conversation.
 *
 * The runtime ties the instructions a conversation holds to the way from its folder to the project root. A conversation
 * that binds a requirement goes on in its solution's folder (design-binding.ts), so its next step sends every
 * instruction file a second time, with the same content. Here that repeated baseline becomes one line (`NOTE`), with
 * the runtime's record of it as it was, so the runtime goes on comparing the files with what the conversation holds.
 * A baseline that differs in any file from the last instructions the conversation got goes through unchanged.
 *
 * A compaction may fold the first baseline into its summary and keep the line. The conversation then gets the first
 * baseline again.
 */
import { randomUUID } from 'node:crypto'

export const NOTE = 'The workspace instructions you already have still apply unchanged.'

/** What the runtime records of one instruction file (dsh-agent-instructions `AgentInstructionChange`). */
interface InstructionChange { readonly action: string; readonly scope: string; readonly digest?: string }
interface MessageLike {
  readonly content?: readonly { readonly type: string; readonly text?: string }[]
  readonly source?: { readonly kind?: string; readonly baseline?: boolean; readonly changes?: readonly InstructionChange[] }
}
interface SessionLike {
  readonly surface: { readonly nodes: readonly number[] }
  eventAt(seq: number): { readonly type: string; readonly data: unknown } | undefined
}
interface StepLike { readonly kind: string; readonly messages?: readonly MessageLike[] }
export interface InstructionsContext {
  on(event: 'agent/pre-step', listener: (payload: { agent: { session: SessionLike } }, next: () => Promise<StepLike>) => Promise<StepLike>,
     options?: { prepend?: boolean }): unknown
}

const isBaseline = (message: MessageLike): boolean => message.source?.kind === 'agent-instructions' && message.source.baseline === true
const isNote = (message: MessageLike): boolean => message.content?.length === 1 && message.content[0]!.text === NOTE

/** The instruction message at `seq`, if there is one. */
function instructionsAt(session: SessionLike, seq: number): MessageLike | undefined {
  const event = session.eventAt(seq)
  const message = event?.type === 'user/message' ? event.data as MessageLike : undefined
  return message?.source?.kind === 'agent-instructions' ? message : undefined
}

/** Whether `baseline` holds the files, with their content, of the last instructions in `shown`, themselves a baseline. After
 *  an update of single files it does not: a later compaction could not bring back all that the line stands for. */
function repeats(baseline: MessageLike, shown: readonly MessageLike[]): boolean {
  const last = shown.findLast(message => !isNote(message))
  if (last === undefined || !isBaseline(last)) return false
  const files = new Map((last.source!.changes ?? []).map(change => [change.scope, change.digest]))
  const changes = baseline.source!.changes ?? []
  return changes.length === files.size && changes.every(change => change.digest !== undefined && files.get(change.scope) === change.digest)
}

/** The messages of a step as the conversation gets them. */
export function instructionsOnce<M extends MessageLike>(session: SessionLike, messages: readonly M[]): readonly M[] {
  const shown = session.surface.nodes.flatMap(seq => instructionsAt(session, seq) ?? [])
  if (messages.some(isBaseline)) {
    return messages.map(message => (isBaseline(message) && repeats(message, shown) ? { ...message, content: [{ type: 'text', text: NOTE }] } : message))
  }
  const note = shown.some(message => isBaseline(message) && !isNote(message)) ? undefined : shown.findLast(isBaseline)
  if (note === undefined) return messages
  // The text the line stands for, with the line's record: a file that changed since gets the runtime's own update next.
  for (let seq = Math.max(...session.surface.nodes); seq >= 0; seq--) {
    const first = instructionsAt(session, seq)
    if (first === undefined || !isBaseline(first) || isNote(first)) continue
    return [...messages, { ...first, id: randomUUID(), source: note.source } as unknown as M]
  }
  return messages
}

/** Outside the runtime's own listener, which adds the baseline to the step. */
export function installInstructionsOnce(ctx: InstructionsContext): void {
  ctx.on('agent/pre-step', async ({ agent }, next) => {
    const decision = await next()
    if (decision.kind !== 'enter' || decision.messages === undefined) return decision
    const messages = instructionsOnce(agent.session, decision.messages)
    return messages === decision.messages ? decision : { ...decision, messages }
  }, { prepend: true })
}
