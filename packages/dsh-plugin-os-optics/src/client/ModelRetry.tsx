/**
 * A model request that failed and is repeated (the runtime's keyed `conversation.chat.node` seat, kind `model-retry`):
 * one row for all tries of one request, whoever repeats it (`dsh-llm-retry` or `model-patience.ts`). While it waits, the
 * row names the cause and the time of the next try. Afterwards it says only that the request was sent again: the runtime's
 * node does not tell an answer that goes on from a request without one.
 */
import { useEffect, useState, type ReactNode } from 'react'
import type { ChatNodeViewProps } from '@deepseek-ai/dsh-client-ui-chat/client'
import type { WorkbenchDict } from './locales.ts'
import { fill } from './start-locales.ts'
import { failureText, turnFailure } from './turn-error.ts'

/** Longer than any wait of the runtime's own policy. The step keeps its model, so a new choice needs a new turn. */
const LONG_WAIT_MS = 10_000

export interface ModelRetryInjected { readonly tos: (key: keyof WorkbenchDict) => string }

/** `75000` as `1:15`. */
export function clock(ms: number): string {
  const seconds = Math.ceil(ms / 1000)
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}

/** What is left of a wait. The app may run on another computer, whose clock differs: never more than the whole wait. */
function useLeft(from: number, delayMs: number, active: boolean): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!active) return undefined
    setNow(Date.now())
    const timer = setInterval(() => { setNow(Date.now()) }, 1000)
    return () => { clearInterval(timer) }
  }, [from, active])
  return Math.min(Math.max(0, from + delayMs - now), delayMs)
}

export function ModelRetryRow({ node, tos }: ChatNodeViewProps<'model-retry'> & ModelRetryInjected): ReactNode {
  const { retryState, failure: raw, retry, time, delayMs } = node.data.current
  const waiting = retryState === 'scheduled'
  const left = useLeft(time, delayMs, waiting)
  const failure = turnFailure(raw.code, raw.message)
  const words = failure?.class === undefined ? undefined : failureText(failure.class, tos)
  const detail = [raw.code, failure?.detail].filter(x => x !== undefined && x !== '').join(': ')
  return (
    <div className="osw-turn-error" data-os-optics-model-retry={retryState}>
      <div role="status">
        {waiting
          ? <p>{words === undefined ? null : <strong>{words.title}</strong>}{tos('modelRetry.waiting')}</p>
          : <p>{retryState === 'cancelled' ? tos('modelRetry.stopped') : retry === 1 ? tos('modelRetry.sentOnce') : fill(tos('modelRetry.sent'), { n: retry })}</p>}
      </div>
      {waiting ? <p className="osw-turn-error-hint" data-os-optics-model-retry-next="">{left < 1000 ? tos('modelRetry.now') : fill(tos('modelRetry.next'), { time: clock(left) })}</p> : null}
      {waiting && delayMs > LONG_WAIT_MS ? <p className="osw-turn-error-hint">{tos('modelRetry.other')}</p> : null}
      <details className="osw-test-details">
        <summary>{tos('test.details')}</summary>
        {waiting && words !== undefined ? <p className="osw-turn-error-hint">{words.hint}</p> : null}
        <code>{detail}</code>
      </details>
    </div>
  )
}
