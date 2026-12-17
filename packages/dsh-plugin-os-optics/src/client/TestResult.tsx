/** The result of one Test connection (Start view, provider cards, the import result panel). */
import type { ReactNode } from 'react'
import type { StepResult } from '../connection-check.ts'
import { failureKeys, type TestOutcome } from './onboarding.ts'
import type { WorkbenchDict } from './locales.ts'
import { PLAIN_TEST_HINT, type StartDict } from './start-locales.ts'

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
  if (result.ok) {
    return (
      <div className="osw-test-result" role="status" aria-live="polite" data-os-optics-test-state="ok">
        <p className="osw-test-title">{t('test.ok')}</p>
        <details className="osw-test-details">
          <summary>{t('test.details')}</summary>
          <StepList steps={result.steps} t={t} />
        </details>
      </div>
    )
  }
  const failure = result.failure?.class ?? 'other'
  const keys = failureKeys(failure)
  const detail = [result.failure?.code, result.failure?.detail].filter(x => x !== undefined && x !== '').join(': ')
  // Hints that name settings by their environment variable read in plain words here; the exact names stay in the details.
  const plainKey = PLAIN_TEST_HINT[failure]
  const tStart = t as unknown as (key: keyof StartDict) => string
  return (
    <div className="osw-test-result" role="status" aria-live="polite" data-os-optics-test-state="failed" data-os-optics-test-class={failure}>
      <p className="osw-test-title">{t(keys.title)}</p>
      <p className="osw-test-hint">{plainKey === undefined ? t(keys.hint) : tStart(plainKey)}</p>
      <details className="osw-test-details">
        <summary>{t('test.details')}</summary>
        {plainKey === undefined ? null : <p className="osw-test-hint" data-os-optics-test-technical="">{tStart('test.technical')}: {t(keys.hint)}</p>}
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

