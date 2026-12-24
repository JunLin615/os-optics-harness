/** The result of one Test connection (Start view, provider cards, the import result panel). */
import type { ReactNode } from 'react'
import type { StepResult } from '../connection-check.ts'
import { type TestOutcome } from './onboarding.ts'
import type { WorkbenchDict } from './locales.ts'
import { fill } from './start-locales.ts'
import { failureText } from './turn-error.ts'

type T = (key: keyof WorkbenchDict) => string

/** The result of one Test connection: a short localized message, what to try, and the redacted detail. */
export function TestResultView({ outcome, t }: { outcome: TestOutcome | undefined; t: T }): ReactNode {
  if (outcome === undefined) return null
  if (outcome.state === 'running') {
    return <p className="osw-test-result" role="status" aria-live="polite" data-os-optics-test-state="running">{t('test.running')}</p>
  }
  if (outcome.state === 'unavailable') {
    return <p className="osw-test-result" role="status" aria-live="polite" data-os-optics-test-state="unavailable">{t('test.unavailable')}</p>
  }
  const { result } = outcome
  const context = result.context
  if (result.ok) {
    return (
      <div className="osw-test-result" role="status" aria-live="polite" data-os-optics-test-state="ok">
        <p className="osw-test-title">{t('test.ok')}</p>
        {context?.declared === undefined
          ? null
          : <p className="osw-test-hint" data-os-optics-test-context="less">{fill(t('test.context.less'), { n: context.tokens, m: context.declared })}</p>}
        <details className="osw-test-details">
          <summary>{t('test.details')}</summary>
          <StepList steps={result.steps} t={t} />
          {context === undefined ? null : <p className="osw-test-hint">{fill(t('test.context'), { n: context.tokens })}</p>}
        </details>
      </div>
    )
  }
  const failure = result.failure?.class ?? 'other'
  const text = failureText(failure, t)
  const detail = [result.failure?.code, result.failure?.detail].filter(x => x !== undefined && x !== '').join(': ')
  return (
    <div className="osw-test-result" role="status" aria-live="polite" data-os-optics-test-state="failed" data-os-optics-test-class={failure}>
      <p className="osw-test-title">{text.title}</p>
      {failure === 'context' && context !== undefined ? <p className="osw-test-hint" data-os-optics-test-context="small">{fill(t('test.context.has'), { n: context.tokens })}</p> : null}
      <p className="osw-test-hint">{text.hint}</p>
      <details className="osw-test-details">
        <summary>{t('test.details')}</summary>
        {text.technical === undefined ? null : <p className="osw-test-hint" data-os-optics-test-technical="">{text.technical}</p>}
        <StepList steps={result.steps} t={t} />
        {detail !== '' ? <code data-os-optics-test-detail="">{detail}</code> : null}
      </details>
    </div>
  )
}

function StepList({ steps, t }: { steps: readonly StepResult[]; t: T }): ReactNode {
  return (
    <ul className="osw-test-steps">
      {steps.map(step => (
        <li key={step.id} data-os-optics-test-step={step.id} data-status={step.status}>
          <span>{t(`test.step.${step.id}` as keyof WorkbenchDict)}</span>
          <span>{t(`test.status.${step.status}` as keyof WorkbenchDict)}</span>
        </li>
      ))}
    </ul>
  )
}

