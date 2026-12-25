/**
 * One line above the runtime's queue strip while a message of the user waits there. The runtime queues what the user
 * sends during a turn and reads it when the turn ends, but a helper's report joins the running turn: a correction can
 * wait behind an hour of work on the wrong design. The line says so and offers **Send now**: the runtime's own steer of
 * the queued message, which moves it into the running turn, so it is read once, before the next model step, and nothing
 * that runs is interrupted. The composer's keys and the runtime's setting for them stay as they are.
 *
 * The runtime keeps a queued message after a stop or a failed turn and cannot steer it then: the line says when it is read.
 */
import { useState, type ReactNode } from 'react'
import type { InboxState } from '@deepseek-ai/dsh-agent/types'
import type { MessageId } from '@deepseek-ai/dsh-llm/types'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { WorkbenchDict } from './locales.ts'
import { fill } from './start-locales.ts'
import { waitingMessages } from './waiting-message.ts'

/** The order of the runtime's queue strip in the dock is 20: directly above it. */
export const WAITING_ORDER = 19

export interface WaitingMessageInjected {
  readonly tos: (key: keyof WorkbenchDict) => string
  /** The runtime's steer of one queued message. @returns false when it still waits and must be sent again. */
  readonly steer: (id: MessageId) => Promise<boolean>
}

export function WaitingMessage({ useSession, useProjection, tos, steer }:
  PropsRuntime<'conversation.input.dock'> & WaitingMessageInjected): ReactNode {
  const inbox = useProjection('inbox') as unknown as InboxState | undefined
  const pending = useSession(s => s.pendingSubmissions)
  const running = useSession(s => s.running)
  const [sending, setSending] = useState(false)
  const [failed, setFailed] = useState<MessageId>()
  const ids = waitingMessages(inbox, pending, running)
  if (ids.length === 0) return null
  const send = async (): Promise<void> => {
    setSending(true)
    setFailed(undefined)
    for (const id of ids) {
      if (await steer(id).catch(() => false)) continue
      setFailed(id)
      break
    }
    setSending(false)
  }
  const text = tos(running ? ids.length === 1 ? 'waiting.one' : 'waiting.other' : ids.length === 1 ? 'waiting.heldOne' : 'waiting.heldOther')
  return (
    <div className="osw-waiting" role="status" data-os-optics-waiting={running ? 'turn' : 'held'}>
      <span>{fill(text, { n: ids.length })}{running && failed !== undefined && ids.includes(failed) ? ` ${tos('waiting.failed')}` : ''}</span>
      {running
        ? <button type="button" className="osw-waiting-send" disabled={sending} title={tos('waiting.sendHint')} onClick={() => { void send() }}>{tos('waiting.send')}</button>
        : null}
    </div>
  )
}
