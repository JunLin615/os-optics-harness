/**
 * The OS Optics Start view: identity, model setup with Test connection, and
 * the optics entry points. Model settings are the upstream Models page,
 * rendered here as the same `settings.section.view` occurrence the Settings
 * panel and the Plugins page use, so there is one settings store.
 *
 * The view is user-initiated UI only: it never sends a prompt (entry points
 * leave an unsent draft) and never blocks a run.
 */
import { useState, useSyncExternalStore } from 'react'
import type { ReactNode } from 'react'
import type { RenderFactorySlot } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type { StepResult } from '../connection-check.ts'
import { failureKeys, type DraftKind, type RouteView, type TestOutcome } from './onboarding.ts'
import type { OnboardingControls } from './onboarding-controller.ts'
import { LOCAL_KINDS, PROTOCOL_LABELS, localPresets, type LocalKind, type LocalPreset } from './local-presets.ts'
import type { WorkbenchDict } from './locales.ts'
import type { Observable } from './observable.ts'

type T = (key: keyof WorkbenchDict) => string

function useObservable<V>(source: Observable<V>): V {
  return useSyncExternalStore(source.subscribe, source.getSnapshot, source.getSnapshot)
}

/** Route label: the catalog's display name when known, and the model. */
function routeLabel(names: Readonly<Record<string, string>>, provider: string | undefined, model: string | undefined): string {
  const name = provider === undefined ? undefined : names[provider] ?? provider
  return [name, model].filter((x): x is string => x !== undefined && x !== '').join(' · ')
}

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
        <StepList steps={result.steps} t={t} />
      </div>
    )
  }
  const failure = result.failure?.class ?? 'other'
  const keys = failureKeys(failure)
  const detail = [result.failure?.code, result.failure?.detail].filter(x => x !== undefined && x !== '').join(': ')
  return (
    <div className="osw-test-result" role="status" aria-live="polite" data-os-optics-test-state="failed" data-os-optics-test-class={failure}>
      <p className="osw-test-title">{t(keys.title)}</p>
      <p className="osw-test-hint">{t(keys.hint)}</p>
      <details className="osw-test-details">
        <summary>{t('test.details')}</summary>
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

function CopyValue({ value, t, field }: { value: string; t: T; field: string }): ReactNode {
  const [copied, setCopied] = useState(false)
  return (
    <span className="osw-copy">
      <code data-os-optics-preset-value={field}>{value}</code>
      <button
        type="button"
        className="osw-reset"
        onClick={() => {
          void globalThis.navigator?.clipboard?.writeText(value).then(() => { setCopied(true) }, () => undefined)
        }}
      >
        {copied ? t('copied') : t('copy')}
      </button>
    </span>
  )
}

function LocalGuide({ t }: { t: T }): ReactNode {
  const presets = localPresets()
  const [kind, setKind] = useState<LocalKind>(LOCAL_KINDS[0])
  const preset: LocalPreset | undefined = presets.find(p => p.kind === kind)
  return (
    <div data-os-optics-local-guide={kind}>
      <div className="osw-segment" role="group" aria-label={t('local.server')}>
        {presets.map(p => (
          <button key={p.kind} type="button" aria-pressed={p.kind === kind} data-os-optics-local-kind={p.kind} onClick={() => { setKind(p.kind) }}>
            {p.displayName}
          </button>
        ))}
      </div>
      <ol className="osw-steps">
        <li>{t('local.step1')}</li>
        <li>
          {t('local.step2')}
          {preset !== undefined
            ? (
              <dl className="osw-preset">
                <div><dt>{t('local.field.route')}</dt><dd><CopyValue value={preset.route} field="route" t={t} /></dd></div>
                <div><dt>{t('local.field.endpoint')}</dt><dd><CopyValue value={preset.localBaseURL} field="endpoint" t={t} /></dd></div>
                <div><dt>{t('local.field.api')}</dt><dd><code data-os-optics-preset-value="api">{PROTOCOL_LABELS[preset.api] ?? preset.api}</code></dd></div>
                <div><dt>{t('local.field.key')}</dt><dd>{t('local.keyValue')}</dd></div>
                <div><dt>{t('local.field.model')}</dt><dd><CopyValue value={preset.model} field="model" t={t} /></dd></div>
              </dl>
            )
            : null}
        </li>
        <li>{t('local.step3')}</li>
      </ol>
      <p className="osw-start-note">{t('local.lan')}</p>
      {preset?.contextWindow !== undefined
        ? <p className="osw-start-note">{t('local.context').replace('{n}', String(preset.contextWindow))}</p>
        : null}
    </div>
  )
}

type Choice = 'cloud' | 'gateway' | 'local'
const CHOICES: readonly Choice[] = ['cloud', 'gateway', 'local']

function SetupGuide({ controls, t, renderFactorySlot }: { controls: OnboardingControls; t: T; renderFactorySlot: RenderFactorySlot }): ReactNode {
  const [choice, setChoice] = useState<Choice>('cloud')
  const providers = useObservable(controls.providers)
  const catalog = providers.filter(p => !p.declared)
  return (
    <>
      <h3 className="osw-start-h3">{t('choice.heading')}</h3>
      <div className="osw-choices" role="group" aria-label={t('choice.heading')}>
        {CHOICES.map(c => (
          <button key={c} type="button" className="osw-choice" aria-pressed={choice === c} data-os-optics-setup-choice={c} onClick={() => { setChoice(c) }}>
            <span className="osw-choice-title">{t(`choice.${c}` as keyof WorkbenchDict)}</span>
            <span className="osw-choice-hint">{t(`choice.${c}Hint` as keyof WorkbenchDict)}</span>
          </button>
        ))}
      </div>
      <div className="osw-guide" data-os-optics-setup-guide={choice}>
        {choice === 'cloud'
          ? (
            <>
              <ol className="osw-steps"><li>{t('cloud.step1')}</li><li>{t('cloud.step2')}</li><li>{t('cloud.step3')}</li></ol>
              {catalog.length > 0
                ? (
                  <details className="osw-start-note">
                    <summary>{`${t('cloud.providers')} (${catalog.length})`}</summary>
                    <p data-os-optics-cloud-providers="">{catalog.map(p => p.displayName).join(', ')}</p>
                  </details>
                )
                : null}
            </>
          )
          : choice === 'gateway'
            ? (
              <>
                <ol className="osw-steps"><li>{t('gateway.step1')}</li><li>{t('gateway.step2')}</li><li>{t('gateway.step3')}</li></ol>
                <p className="osw-start-note">{t('gateway.proxy')}</p>
              </>
            )
            : <LocalGuide t={t} />}
        <p className="osw-start-note" data-os-optics-make-default="">{t('setup.makeDefault')}</p>
      </div>
      <div className="osw-start-models" data-os-optics-models-embed="">
        {renderFactorySlot('settings.section.view', { id: 'models', close: () => undefined }, {
          fallback: <p className="osw-start-note" data-os-optics-models-unavailable="">{t('models.unavailable')}</p>,
        })}
      </div>
    </>
  )
}

function ModelStatus({ route, names, t }: { route: RouteView; names: Readonly<Record<string, string>>; t: T }): ReactNode {
  switch (route.state) {
    case 'loading':
      return <p className="osw-start-status">{t('model.loading')}</p>
    case 'error':
      return <p className="osw-start-status">{t('model.error')}</p>
    case 'none': {
      const label = routeLabel(names, route.provider, route.model)
      return (
        <>
          <p className="osw-start-status">{t('model.none')}</p>
          {label !== '' ? <p className="osw-start-note">{`${t('model.default')}: ${label}`}</p> : null}
        </>
      )
    }
    case 'unusable': {
      const label = routeLabel(names, route.provider, route.model)
      const working = route.routable.map(id => names[id] ?? id).join(', ')
      return (
        <>
          <p className="osw-start-status osw-start-warn" data-os-optics-route-unusable="">{t('model.unusable')}</p>
          {label !== '' ? <p className="osw-start-note">{`${t('model.default')}: `}<span data-os-optics-route-label="">{label}</span></p> : null}
          <p className="osw-start-note">{`${t('model.working')}: `}<span data-os-optics-route-working="">{working}</span></p>
          <p className="osw-start-note">{t('model.unusableHint')}</p>
        </>
      )
    }
    case 'ready':
      return (
        <p className="osw-start-status osw-start-ok">
          <span className="osw-dot" />
          {`${t('model.ready')}: `}
          <span data-os-optics-route-label="">{routeLabel(names, route.provider, route.model)}</span>
        </p>
      )
  }
}

/** Entry points: each prepares an unsent draft, except the example, which needs no model at all. */
function EntryPoints({ controls, t, route, exampleCapable }: { controls: OnboardingControls; t: T; route: RouteView; exampleCapable: boolean }): ReactNode {
  const workspaces = useObservable(controls.workspaces)
  const [workspaceId, setWorkspaceId] = useState<string | undefined>(undefined)
  const [openMenu, setOpenMenu] = useState(false)
  const [notice, setNotice] = useState<keyof WorkbenchDict | undefined>(undefined)
  const [busy, setBusy] = useState(false)
  const selected = workspaceId !== undefined && workspaces.some(w => w.workspaceId === workspaceId) ? workspaceId : undefined
  const draft = (kind: DraftKind, vars?: { path?: string }): void => {
    setNotice(controls.draft(kind, selected, vars) === 'drafted' ? undefined : 'begin.unavailable')
  }
  const pickProject = async (): Promise<void> => {
    setBusy(true)
    try {
      const picked = await controls.pickFolder()
      if (picked === null) return
      if (picked === 'unavailable') {
        setNotice('begin.pickerUnavailable')
        draft('project')
        return
      }
      draft('project', { path: picked })
    } finally {
      setBusy(false)
    }
  }
  const example = async (): Promise<void> => {
    setBusy(true)
    try {
      const outcome = await controls.showExample(selected)
      setNotice(outcome === 'unavailable' ? 'begin.exampleUnavailable' : undefined)
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      {workspaces.length > 1
        ? (
          <label className="osw-start-workspace">
            <span>{t('begin.workspace')}</span>
            <select
              value={selected ?? ''}
              data-os-optics-start-workspace=""
              onChange={(event) => { setWorkspaceId(event.currentTarget.value === '' ? undefined : event.currentTarget.value) }}
            >
              <option value="">{'—'}</option>
              {workspaces.map(w => <option key={w.workspaceId} value={w.workspaceId} title={w.path}>{w.title}</option>)}
            </select>
          </label>
        )
        : null}
      <div className="osw-entries">
        <button type="button" className="osw-entry" data-os-optics-entry="new" onClick={() => { draft('new') }}>
          <span className="osw-choice-title">{t('begin.new')}</span>
          <span className="osw-choice-hint">{t('begin.newHint')}</span>
        </button>
        <div className="osw-entry-wrap">
          <button type="button" className="osw-entry" aria-expanded={openMenu} data-os-optics-entry="open" onClick={() => { setOpenMenu(o => !o) }}>
            <span className="osw-choice-title">{t('begin.open')}</span>
            <span className="osw-choice-hint">{t('begin.openHint')}</span>
          </button>
          {openMenu
            ? (
              <div className="osw-entry-menu" data-os-optics-open-menu="">
                <button type="button" className="osw-reset" data-os-optics-entry="prescription" onClick={() => { draft('prescription') }}>{t('begin.openPrescription')}</button>
                <button type="button" className="osw-reset" data-os-optics-entry="project" disabled={busy} onClick={() => { void pickProject() }}>{t('begin.openProject')}</button>
              </div>
            )
            : null}
        </div>
        <button type="button" className="osw-entry" data-os-optics-entry="analyze" onClick={() => { draft('analyze') }}>
          <span className="osw-choice-title">{t('begin.analyze')}</span>
          <span className="osw-choice-hint">{t('begin.analyzeHint')}</span>
        </button>
        {/* Only a Viewer that announces `examples` shows a bundled example; otherwise the entry only reveals the Viewer and says so. */}
        <button
          type="button"
          className="osw-entry"
          data-os-optics-entry="example"
          data-os-optics-example-mode={exampleCapable ? 'example' : 'viewer'}
          disabled={busy}
          onClick={() => { void example() }}
        >
          <span className="osw-choice-title">{t(exampleCapable ? 'begin.example' : 'begin.viewer')}</span>
          <span className="osw-choice-hint">{t(exampleCapable ? 'begin.exampleHint' : 'begin.viewerHint')}</span>
        </button>
      </div>
      <p className="osw-start-note">{t('begin.draftNote')}</p>
      {route.state !== 'ready' ? <p className="osw-start-note">{t('begin.needsModel')}</p> : null}
      {notice !== undefined ? <p className="osw-start-notice" role="status" data-os-optics-start-notice={notice}>{t(notice)}</p> : null}
    </>
  )
}

/** The Start view, over the workbench stage. */
export function StartView({ controls, t, renderFactorySlot, Mark, exampleCapable }: {
  controls: OnboardingControls
  /** The visible Viewer announced the `examples` capability. */
  exampleCapable: boolean
  t: T
  renderFactorySlot: RenderFactorySlot
  Mark: (props: { size: number }) => ReactNode
}): ReactNode {
  const start = useObservable(controls.start)
  const outcome = useObservable(controls.test)
  const names = useObservable(controls.routeNames)
  const route = start.route
  const ready = route.state === 'ready'
  return (
    <section className="osw-start" data-os-optics-start="" data-os-optics-route={route.state} aria-labelledby="os-optics-start-title">
      <div className="osw-start-inner">
        <header className="osw-start-hero">
          <span className="osw-start-mark"><Mark size={44} /></span>
          <div className="osw-start-heading">
            <h1 id="os-optics-start-title">{t('start.title')}</h1>
            <p>{t('start.subtitle')}</p>
          </div>
          <button type="button" className="osw-reset" data-os-optics-start-close="" onClick={() => { controls.setOpen(false) }}>{t('start.close')}</button>
        </header>
        <section className="osw-start-card" data-os-optics-model-card="">
          <h2>{t('model.heading')}</h2>
          <ModelStatus route={route} names={names} t={t} />
          <div className="osw-start-actions">
            <button
              type="button"
              className="osw-primary"
              data-os-optics-test-connection=""
              disabled={outcome?.state === 'running' || route.state === 'loading'}
              onClick={() => { void controls.testConnection() }}
            >
              {t('test.button')}
            </button>
          </div>
          <TestResultView outcome={outcome} t={t} />
          {ready
            ? (
              <details className="osw-start-change">
                <summary>{t('model.change')}</summary>
                <SetupGuide controls={controls} t={t} renderFactorySlot={renderFactorySlot} />
              </details>
            )
            : <SetupGuide controls={controls} t={t} renderFactorySlot={renderFactorySlot} />}
        </section>
        <section className="osw-start-card" data-os-optics-begin-card="">
          <h2>{t('begin.heading')}</h2>
          <EntryPoints controls={controls} t={t} route={route} exampleCapable={exampleCapable} />
        </section>
      </div>
    </section>
  )
}

/** Test connection on one provider card of the Models page (configured rows with a key or native sign-in; never in the add draft). */
export function ProviderCardTest({ provider, configured, keyConfigured, controls, t }: {
  provider: { readonly provider: string; readonly nativeAuth?: unknown }
  configured: boolean
  keyConfigured: boolean
  controls: OnboardingControls
  t: T
}): ReactNode {
  const [outcome, setOutcome] = useState<TestOutcome | undefined>(undefined)
  // A card still asking for its key (the first-run setup card) has nothing to test yet.
  if (!configured || (!keyConfigured && provider.nativeAuth === undefined)) return null
  return (
    <div className="osw-card-test" data-os-optics-card-test={provider.provider}>
      <button
        type="button"
        className="osw-reset"
        data-os-optics-test-connection={provider.provider}
        disabled={outcome?.state === 'running'}
        onClick={() => {
          setOutcome({ state: 'running', provider: provider.provider })
          void controls.testConnection({ provider: provider.provider }, { record: false }).then(setOutcome)
        }}
      >
        {t('test.button')}
      </button>
      <TestResultView outcome={outcome} t={t} />
    </div>
  )
}
