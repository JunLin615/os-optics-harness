/**
 * A failed turn in the chat (the runtime's keyed `conversation.chat.node` seat, kind `turn-error`): the cause and what
 * to try in the user's language, Test connection for the conversation's model right there, and the way to the model
 * setup. The provider's own words and the code stay under Technical details. A failure that is not the model's
 * (the app closed, a sign-out) reads as the runtime's own row does.
 */
import { useState, type ReactNode } from 'react'
import type { ChatNodeViewProps } from '@deepseek-ai/dsh-client-ui-chat/client'
import type { WorkbenchDict } from './locales.ts'
import type { OnboardingControls } from './onboarding-controller.ts'
import type { TestOutcome } from './onboarding.ts'
import { TestResultView } from './TestResult.tsx'
import { failureText, turnFailure } from './turn-error.ts'

export interface TurnErrorInjected {
  readonly controls: Pick<OnboardingControls, 'testConnection' | 'openPanel' | 'routeNames'>
  readonly tos: (key: keyof WorkbenchDict) => string
}

interface Route { readonly provider?: unknown; readonly model?: unknown }

/** The runtime's words for the failures it names itself. */
function runtimeText(code: string | undefined, message: string, t: ChatNodeViewProps<'turn-error'>['t']): { title: string; text: string } {
  if (code === 'INTERRUPTED') return { title: t('message.taskStopped'), text: t('message.failure.interrupted') }
  if (code === 'ACCOUNT_SIGNED_OUT') return { title: t('message.taskStopped'), text: t('message.failure.accountSignedOut') }
  if (code === 'ACCOUNT_SIGN_IN_REQUIRED') return { title: t('message.turnError'), text: t('message.failure.accountSignInRequired') }
  return { title: t('message.turnError'), text: message }
}

export function TurnErrorRow({ node, t, controls, tos, useProjection }: ChatNodeViewProps<'turn-error'> & TurnErrorInjected): ReactNode {
  const { code, message } = node.data
  const readProjection = useProjection as unknown as <S>(key: string, selector: (value: unknown) => S) => S
  // The model the conversation asks next: the one a test here has to answer for.
  const provider = readProjection('modelSelection', v => (v as { next?: Route | null } | undefined)?.next?.provider)
  const model = readProjection('modelSelection', v => (v as { next?: Route | null } | undefined)?.next?.model)
  const [outcome, setOutcome] = useState<TestOutcome | undefined>(undefined)
  const failure = turnFailure(code, message)
  if (failure === undefined) {
    const shown = runtimeText(code, message, t)
    return (
      <div className="osw-turn-error" role="status" data-os-optics-turn-error="">
        <p><strong>{shown.title}</strong> {shown.text}</p>
        {code !== undefined && code !== 'INTERRUPTED' ? <code>{code}</code> : null}
      </div>
    )
  }
  const words = failure.class === undefined ? undefined : failureText(failure.class, tos)
  const detail = [code, failure.detail].filter(x => x !== undefined && x !== '').join(': ')
  const test = (): void => {
    setOutcome({ state: 'running', provider: undefined })
    void controls.testConnection(
      typeof provider === 'string' && typeof model === 'string' ? { provider, model } : {}, { record: false },
    ).then(setOutcome)
  }
  return (
    <div className="osw-turn-error" data-os-optics-turn-error={failure.class ?? 'other'}>
      <div role="status">
        <p><strong>{t('message.turnError')}</strong> {words?.title ?? failure.detail}</p>
        {words === undefined ? null : <p className="osw-turn-error-hint">{words.hint}</p>}
        <p className="osw-turn-error-hint">{tos(failure.class === 'context' ? 'chatError.keptLong' : 'chatError.kept')}</p>
      </div>
      <div className="osw-turn-error-actions">
        <button type="button" className="osw-reset" data-os-optics-turn-error-test="" disabled={outcome?.state === 'running'} onClick={test}>{tos('test.button')}</button>
        <button type="button" className="osw-reset" data-os-optics-turn-error-model="" onClick={() => { controls.openPanel('model') }}>{tos('chatError.model')}</button>
      </div>
      <TestResultView outcome={outcome} t={tos} />
      <details className="osw-test-details">
        <summary>{tos('test.details')}</summary>
        {words?.technical === undefined ? null : <p className="osw-turn-error-hint">{words.technical}</p>}
        <code data-os-optics-turn-error-detail="">{detail}</code>
      </details>
    </div>
  )
}
