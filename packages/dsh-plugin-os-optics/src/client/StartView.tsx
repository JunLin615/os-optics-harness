/**
 * The OS Optics Start view: an optics preview with the working no-key example first, then the first actions (open
 * an existing project, import from an older OS Optics folder, start a design), and a compact model status whose
 * setup unfolds on demand: a model picker built from the runtime's model catalog, Test for the chosen model and
 * "Use for new chats" (set on the Host after a passed test or an explicit confirmation), the guides to add a model,
 * and the full upstream Models page under "Advanced" (the same `settings.section.view` occurrence the Settings panel
 * uses, so there is one settings store).
 *
 * The view is user-initiated UI only: it never sends a prompt (entry points leave an unsent draft) and never blocks
 * a run.
 */
import { useEffect, useId, useState, useSyncExternalStore } from 'react'
import type { ReactNode } from 'react'
import type { RenderFactorySlot } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import {
  choiceKey, initialChoice, modelCardState, parseChoice, type DraftKind, type ModelGroup, type RouteView, type TestOutcome,
} from './onboarding.ts'
import type { OnboardingControls, StartPanel, StartT } from './onboarding-controller.ts'
import { LOCAL_KINDS, PROTOCOL_LABELS, localPresets, type LocalKind, type LocalPreset } from './local-presets.ts'
import type { WorkbenchDict } from './locales.ts'
import { FIRST_MESSAGE_TOKENS, RECOMMENDED_CONTEXT_TOKENS } from '../connection-check.ts'
import type { Observable } from './observable.ts'
import type { ViewerExample } from './viewer-protocol.ts'
import { fill, type StartDict } from './start-locales.ts'
import { OpticsPreview } from './OpticsPreview.tsx'
import { ImportSection, enterPressed } from './ImportView.tsx'
import { TestResultView } from './TestResult.tsx'

export { TestResultView }

type T = (key: keyof WorkbenchDict) => string

function useObservable<V>(source: Observable<V>): V {
  return useSyncExternalStore(source.subscribe, source.getSnapshot, source.getSnapshot)
}

/** Route label: the catalog's display name when known, and the model. */
function routeLabel(names: Readonly<Record<string, string>>, provider: string | undefined, model: string | undefined): string {
  const name = provider === undefined ? undefined : names[provider] ?? provider
  return [name, model].filter((x): x is string => x !== undefined && x !== '').join(' · ')
}

function CopyValue({ value, t, field }: { value: string; t: StartT; field: string }): ReactNode {
  // The value that was copied: another server's value in the same place is not on the clipboard.
  const [copied, setCopied] = useState<string | undefined>(undefined)
  return (
    <span className="osw-copy">
      <code data-os-optics-preset-value={field}>{value}</code>
      <button
        type="button"
        className="osw-reset"
        onClick={() => {
          void globalThis.navigator?.clipboard?.writeText(value).then(() => { setCopied(value) }, () => undefined)
        }}
      >
        {copied === value ? t('copied') : t('copy')}
      </button>
    </span>
  )
}

function LocalGuide({ t }: { t: StartT }): ReactNode {
  const presets = localPresets()
  const [kind, setKind] = useState<LocalKind>(LOCAL_KINDS[0])
  const preset: LocalPreset | undefined = presets.find(p => p.kind === kind)
  const contextText = (key: keyof WorkbenchDict): string => fill(t(key), { min: FIRST_MESSAGE_TOKENS, n: RECOMMENDED_CONTEXT_TOKENS })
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
          {t('add.local2')}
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
        <li>{t('add.local3')}</li>
      </ol>
      <p className="oss-note">{t('local.lan')}</p>
      <div className="oss-note" data-os-optics-local-context="">
        <p>{contextText('local.context')}</p>
        <ul>
          <li>{contextText('local.context.ollama')}</li>
          <li>{contextText('local.context.lmstudio')}</li>
          <li>{contextText('local.context.vllm')}</li>
        </ul>
      </div>
    </div>
  )
}

type Choice = 'cloud' | 'gateway' | 'local'
const CHOICES: readonly Choice[] = ['cloud', 'gateway', 'local']

/** How to add a model route: the three ways, each with its steps; the upstream Models page under Advanced. */
function AddModel({ controls, renderFactorySlot }: { controls: OnboardingControls; renderFactorySlot: RenderFactorySlot }): ReactNode {
  const { t } = controls
  const [chosen, setChosen] = useState<Choice | undefined>(undefined)
  const [advanced, setAdvanced] = useState(false)
  const providers = useObservable(controls.providers)
  const catalog = providers.filter(p => !p.declared)
  // A LAN-only installation has no DeepSeek card to paste a key into: it offers the gateway and local ways only.
  const lanOnly = catalog.length > 0 && !catalog.some(p => p.provider === 'deepseek-official')
  const choices = lanOnly ? CHOICES.filter(c => c !== 'cloud') : CHOICES
  const choice = chosen ?? (lanOnly ? 'local' : 'cloud')
  return (
    <>
      <h3 className="oss-h3">{t('add.heading')}</h3>
      <div className="osw-choices" role="group" aria-label={t('add.heading')}>
        {choices.map(c => (
          <button key={c} type="button" className="osw-choice" aria-pressed={choice === c} data-os-optics-setup-choice={c} onClick={() => { setChosen(c) }}>
            <span className="osw-choice-title">{t(`add.${c}` as keyof StartDict)}</span>
            <span className="osw-choice-hint">{t(`add.${c}Hint` as keyof StartDict)}</span>
          </button>
        ))}
      </div>
      <div className="osw-guide" data-os-optics-setup-guide={choice}>
        {choice === 'cloud'
          ? (
            <>
              <ol className="osw-steps"><li>{t('add.cloud1')}</li><li>{t('add.cloud2')}</li><li>{t('add.cloud3')}</li></ol>
              {catalog.length > 0
                ? (
                  <details className="oss-details">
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
                <ol className="osw-steps"><li>{t('add.gateway1')}</li><li>{t('add.gateway2')}</li><li>{t('add.gateway3')}</li></ol>
                <p className="oss-note">{t('add.gatewayProxy')}</p>
              </>
            )
            : <LocalGuide t={t} />}
      </div>
      <details
        className="oss-advanced"
        data-os-optics-models-advanced=""
        open={advanced}
        onToggle={(e) => { setAdvanced(e.currentTarget.open) }}
      >
        <summary>{t('adv.summary')}</summary>
        {advanced
          ? (
            <div className="osw-start-models" data-os-optics-models-embed="">
              {renderFactorySlot('settings.section.view', { id: 'models', close: () => undefined }, {
                fallback: <p className="oss-note" data-os-optics-models-unavailable="">{t('models.unavailable')}</p>,
              })}
            </div>
          )
          : null}
      </details>
    </>
  )
}

/** Pick a model, test it, and make it the default for new chats, without a chat. */
function ModelPicker({ controls, route }: { controls: OnboardingControls; route: RouteView }): ReactNode {
  const { t } = controls
  const groups: readonly ModelGroup[] = useObservable(controls.groups)
  const outcome = useObservable(controls.test)
  const names = useObservable(controls.routeNames)
  const [chosen, setChosen] = useState<string | undefined>(undefined)
  const [tested, setTested] = useState<string | undefined>(undefined)
  const [confirming, setConfirming] = useState(false)
  const [message, setMessage] = useState<{ kind: 'used' | 'failed'; label: string } | undefined>(undefined)
  const [busy, setBusy] = useState(false)
  const selectId = useId()
  const valid = chosen !== undefined && groups.some(g => g.models.some(m => choiceKey(g.id, m.id) === chosen))
  const current = valid ? chosen : initialChoice(groups, route)
  const pick = current === undefined ? undefined : parseChoice(current)
  if (groups.length === 0 || pick === undefined) {
    return <p className="oss-note" data-os-optics-model-picker-empty="">{t('pick.none')}</p>
  }
  const pickLabel = routeLabel(names, pick.provider, pick.model)
  // The option's own text (route and model names), in full.
  const pickedGroup = groups.find(g => g.id === pick.provider)
  const pickedName = `${pickedGroup?.name ?? pick.provider} · ${pickedGroup?.models.find(m => m.id === pick.model)?.name ?? pick.model}`
  const isDefault = route.state === 'ready' && route.provider === pick.provider && route.model === pick.model
  const shown = tested === current ? outcome : undefined
  const passed = shown?.state === 'done' && shown.result.ok
  const use = async (confirm: boolean): Promise<void> => {
    setBusy(true)
    try {
      const answer = await controls.setDefault(pick.provider, pick.model, confirm)
      setMessage({ kind: answer.ok ? 'used' : 'failed', label: pickLabel })
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="oss-picker" data-os-optics-model-picker-wrap="">
      <div className="oss-row oss-wrap">
        <label className="oss-field oss-grow" htmlFor={selectId}>
          <span className="oss-field-label">{t('pick.label')}</span>
          <select
            id={selectId}
            value={current}
            title={pickedName}
            data-os-optics-model-picker=""
            onChange={(e) => { setChosen(e.currentTarget.value); setMessage(undefined); setConfirming(false) }}
          >
            {groups.map(g => (
              <optgroup key={g.id} label={g.name}>
                {g.models.map(m => (
                  <option key={m.id} value={choiceKey(g.id, m.id)}>
                    {/* The closed select shows only the option: name the route too (two routes may serve a same-named model). */}
                    {`${g.name} · ${m.name}${route.state === 'ready' && route.provider === g.id && route.model === m.id ? ` (${t('pick.current')})` : ''}`}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
          {/* A narrow pane cuts the closed select's text: the full name of the choice, wrapped, under it. */}
          <span className="oss-picked" data-os-optics-model-picked="">{fill(t('pick.full'), { label: pickedName })}</span>
        </label>
        <button
          type="button"
          className="osw-reset"
          data-os-optics-test-connection=""
          disabled={outcome?.state === 'running'}
          onClick={() => { setTested(current); setMessage(undefined); void controls.testConnection({ provider: pick.provider, model: pick.model }) }}
        >
          {t('pick.test')}
        </button>
      </div>
      <TestResultView outcome={shown} t={t} />
      {!isDefault
        ? (
          <div className="oss-row oss-wrap">
            <button type="button" className="osw-primary" data-os-optics-use-model="" disabled={!passed || busy} onClick={() => { void use(false) }}>{t('pick.use')}</button>
            {!passed ? <button type="button" className="oss-link" data-os-optics-use-untested="" onClick={() => { setConfirming(true) }}>{t('pick.useUntested')}</button> : null}
          </div>
        )
        : null}
      {!isDefault ? <p className="oss-note">{t('pick.useHint')}</p> : null}
      {confirming
        ? (
          <div className="oss-inline-confirm" role="alertdialog" aria-label={t('pick.useUntested')} data-os-optics-use-untested-confirm="">
            <p>{fill(t('pick.confirmUntested'), { label: pickLabel })}</p>
            <div className="oss-row">
              <button type="button" className="osw-reset" onClick={() => { setConfirming(false) }}>{t('pick.cancel')}</button>
              <button type="button" className="osw-primary" data-os-optics-use-untested-go="" disabled={busy} onClick={() => { setConfirming(false); void use(true) }}>{t('pick.confirm')}</button>
            </div>
          </div>
        )
        : null}
      {message !== undefined
        ? (
          <p className={message.kind === 'used' ? 'oss-ok' : 'oss-warn'} role="status" data-os-optics-use-model-result={message.kind}>
            {message.kind === 'used' ? fill(t('pick.used'), { label: message.label }) : t('pick.failed')}
          </p>
        )
        : null}
    </div>
  )
}

/** Compact model status; the setup unfolds on demand. */
function ModelCard({ controls, route, defaultChosen, panel, exampleCapable, renderFactorySlot }: {
  controls: OnboardingControls; route: RouteView; defaultChosen: boolean | undefined; panel: StartPanel; exampleCapable: boolean; renderFactorySlot: RenderFactorySlot
}): ReactNode {
  const { t } = controls
  const names = useObservable(controls.routeNames)
  const open = panel === 'model'
  const known = route.state !== 'loading' && route.state !== 'error'
  const label = known ? routeLabel(names, route.provider, route.model) : ''
  // A default nobody chose (the runtime's own) that cannot serve is a choice to make, not an error.
  const state = modelCardState(route, defaultChosen)
  const line = state === 'loading' ? t('mdl.loading')
    : state === 'error' ? t('mdl.error')
      : state === 'ready' ? fill(t('mdl.ready'), { label })
        : state === 'choose' ? t('mdl.choose')
          : state === 'unusable' ? fill(t('mdl.unusable'), { label: label === '' ? '—' : label })
            : t(exampleCapable ? 'mdl.none' : 'mdl.noneViewer')
  return (
    <section className="oss-card oss-model" data-os-optics-model-card="" data-open={open ? 'true' : 'false'}>
      <h2 className="oss-h2">{t('mdl.heading')}</h2>
      <p className="oss-status" data-os-optics-model-status={state}>
        <span className="oss-dot" data-state={state} />
        <span data-os-optics-route-label="">{line}</span>
      </p>
      {state === 'unusable' ? <p className="oss-note">{t('mdl.unusableHint')}</p> : null}
      {state === 'choose' ? <p className="oss-note">{t('mdl.chooseHint')}</p> : null}
      <button
        type="button"
        className={route.state === 'ready' || open ? 'osw-reset' : 'osw-primary'}
        aria-expanded={open}
        data-os-optics-model-setup-toggle=""
        onClick={() => { controls.openPanel(open ? 'none' : 'model') }}
      >
        {open ? t('mdl.hide') : route.state === 'ready' ? t('mdl.change') : t('mdl.setup')}
      </button>
      {open
        ? (
          <div className="oss-model-setup" data-os-optics-model-setup="">
            <ModelPicker controls={controls} route={route} />
            <AddModel controls={controls} renderFactorySlot={renderFactorySlot} />
          </div>
        )
        : null}
    </section>
  )
}

/** Where the user's projects are, and opening one (or another folder). */
function ProjectsPanel({ controls }: { controls: OnboardingControls }): ReactNode {
  const { t } = controls
  const workspaces = useObservable(controls.workspaces)
  const focused = useObservable(controls.focusedPath)
  const [path, setPath] = useState('')
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const [noChooser, setNoChooser] = useState(false)
  const inputId = useId()
  const open = async (run: () => Promise<boolean>): Promise<void> => {
    setBusy(true)
    setFailed(false)
    setNoChooser(false)
    try {
      if (!await run()) setFailed(true)
    } finally {
      setBusy(false)
    }
  }
  const choose = async (): Promise<void> => {
    const picked = await controls.pickFolder()
    if (typeof picked === 'string' && picked !== 'unavailable') {
      setPath(picked)
      await open(() => controls.openFolder(picked))
    } else {
      setNoChooser(picked === 'unavailable')
    }
  }
  return (
    <div className="oss-projects" data-os-optics-projects="">
      <p className="oss-note">{t('projects.where')}</p>
      {workspaces.length === 0
        ? <p className="oss-note">{t('projects.none')}</p>
        : (
          <ul className="oss-project-list">
            {workspaces.map(w => (
              <li key={w.workspaceId} className="oss-project" data-os-optics-project={w.workspaceId}>
                <span className="oss-project-text">
                  <span className="oss-strong">{w.title}</span>
                  <span className="oss-path" title={w.path}>{w.path}</span>
                </span>
                {focused === w.path
                  ? <span className="oss-chip" data-state="current">{t('projects.current')}</span>
                  : <button type="button" className="osw-reset" disabled={busy} data-os-optics-project-open={w.workspaceId} onClick={() => { void open(() => controls.openProject(w.workspaceId)) }}>{t('projects.open')}</button>}
              </li>
            ))}
          </ul>
        )}
      <p className="oss-strong oss-mt">{t('projects.other')}</p>
      <div className="oss-row oss-wrap">
        <button type="button" className="osw-reset" disabled={busy} data-os-optics-project-choose="" onClick={() => { void choose() }}>{t('projects.choose')}</button>
        <label className="oss-field" htmlFor={inputId}>
          <span className="oss-visually-hidden">{t('projects.pathLabel')}</span>
          <input
            id={inputId}
            type="text"
            value={path}
            spellCheck={false}
            placeholder={t('projects.pathPlaceholder')}
            data-os-optics-project-path=""
            onChange={(e) => { setPath(e.currentTarget.value); setFailed(false) }}
            onKeyDown={(e) => { if (enterPressed(e) && !busy && path.trim() !== '') void open(() => controls.openFolder(path.trim())) }}
          />
        </label>
        <button type="button" className="osw-reset" disabled={busy || path.trim() === ''} data-os-optics-project-add="" onClick={() => { void open(() => controls.openFolder(path.trim())) }}>
          {busy ? t('projects.busy') : t('projects.add')}
        </button>
      </div>
      {noChooser ? <p className="oss-warn" role="alert" data-os-optics-no-chooser="">{t('projects.noChooser')}</p> : null}
      {failed ? <p className="oss-warn" role="alert" data-os-optics-project-failed="">{t('projects.failed')}</p> : null}
    </div>
  )
}

function ActionRow({ id, title, hint, expanded, onClick, children }: {
  id: string; title: string; hint: string; expanded?: boolean; onClick: () => void; children?: ReactNode
}): ReactNode {
  return (
    <li className="oss-action" data-expanded={expanded === true ? 'true' : 'false'}>
      <button type="button" className="oss-action-button" data-os-optics-entry={id} {...(expanded === undefined ? {} : { 'aria-expanded': expanded })} onClick={onClick}>
        <span className="oss-action-text">
          <span className="oss-action-title">{title}</span>
          <span className="oss-action-hint">{hint}</span>
        </span>
        <span className="oss-action-chevron" aria-hidden="true">{expanded === undefined ? '→' : expanded ? '▾' : '▸'}</span>
      </button>
      {expanded === true ? <div className="oss-action-body">{children}</div> : null}
    </li>
  )
}

/** The Start view, over the workbench stage. */
export function StartView({ controls, renderFactorySlot, Mark, exampleCapable, example: announced }: {
  controls: OnboardingControls
  /** The visible Viewer announced the `examples` capability. */
  exampleCapable: boolean
  /**
   * The example that Viewer's `os-optics.example.show` (no case) opens, as it announced it in `ready` (C9): the card
   * describes that one; without it, the card describes no particular design.
   */
  example?: ViewerExample | undefined
  /** Unused: the view reads its strings from `controls.t` (workbench and Start dictionaries). */
  t?: unknown
  renderFactorySlot: RenderFactorySlot
  Mark: (props: { size: number }) => ReactNode
}): ReactNode {
  const { t } = controls
  const start = useObservable(controls.start)
  const panel = useObservable(controls.panel)
  const named = exampleCapable && announced !== undefined
    ? (controls.lang() === 'zh-CN' ? announced.titleZh : announced.title)
    : undefined
  const workspaces = useObservable(controls.workspaces)
  const focused = useObservable(controls.focusedPath)
  const route = start.route
  const [notice, setNotice] = useState<keyof WorkbenchDict | undefined>(undefined)
  const [busy, setBusy] = useState(false)
  useEffect(() => { void controls.imports.refresh() }, [controls])
  const current = workspaces.find(w => w.path === focused)
  const toggle = (next: StartPanel): void => { controls.openPanel(panel === next ? 'none' : next) }
  const draft = (kind: DraftKind): void => {
    setNotice(controls.draft(kind, current?.workspaceId) === 'drafted' ? undefined : 'begin.unavailable')
  }
  const example = async (): Promise<void> => {
    setBusy(true)
    try {
      const outcome = await controls.showExample(current?.workspaceId)
      setNotice(outcome === 'unavailable' ? 'begin.exampleUnavailable' : undefined)
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="osw-start oss-start" data-os-optics-start="" data-os-optics-route={route.state} data-os-optics-start-panel={panel} aria-labelledby="os-optics-start-title">
      <div className="oss-inner">
        <header className="oss-hero">
          <span className="oss-mark"><Mark size={36} /></span>
          <div className="oss-heading">
            <h1 id="os-optics-start-title">{t('start.title')}</h1>
            <p>{t(exampleCapable ? 'home.subtitle' : 'home.subtitleViewer')}</p>
          </div>
          <button type="button" className="osw-reset" data-os-optics-start-close="" onClick={() => { controls.setOpen(false) }}>{t('home.back')}</button>
        </header>
        <div className="oss-grid">
          <div className="oss-main">
            <section className="oss-card oss-example" data-os-optics-begin-card="">
              <div className="oss-preview" data-os-optics-example-name={named !== undefined ? announced?.name : undefined}>
                <OpticsPreview
                  label={named !== undefined ? fill(t('example.previewNamed'), { title: named }) : t('example.preview')}
                  caption={named}
                />
              </div>
              <div className="oss-example-text">
                <h2 className="oss-h2">{t(exampleCapable ? 'example.heading' : 'example.viewerHeading')}</h2>
                <p className="oss-note" data-os-optics-example-hint="">
                  {named !== undefined ? fill(t('example.named'), { title: named }) : t(exampleCapable ? 'example.hint' : 'begin.viewerHint')}
                </p>
                <div className="oss-row oss-wrap">
                  {/* Only a Viewer that announces `examples` shows a bundled example; otherwise the entry only reveals the Viewer and says so. */}
                  <button
                    type="button"
                    className="osw-primary"
                    data-os-optics-entry="example"
                    data-os-optics-example-mode={exampleCapable ? 'example' : 'viewer'}
                    disabled={busy}
                    onClick={() => { void example() }}
                  >
                    {t(exampleCapable ? 'example.button' : 'example.viewerButton')}
                  </button>
                </div>
                <p className="oss-note">{t('example.back')}</p>
              </div>
            </section>
            {notice !== undefined ? <p className="oss-warn" role="status" data-os-optics-start-notice={notice}>{t(notice)}</p> : null}
            <ul className="oss-actions" aria-label={t('act.heading')}>
              <ActionRow id="open" title={t('act.open')} hint={t('act.openHint')} expanded={panel === 'projects'} onClick={() => { toggle('projects') }}>
                <ProjectsPanel controls={controls} />
              </ActionRow>
              <ActionRow id="import" title={t('act.import')} hint={t('act.importHint')} expanded={panel === 'import'} onClick={() => { toggle('import') }}>
                <ImportSection controls={controls} />
              </ActionRow>
              <ActionRow id="new" title={t('act.new')} hint={t('act.newHint')} onClick={() => { draft('new') }} />
            </ul>
            <details className="oss-more">
              <summary>{t('act.more')}</summary>
              <div className="oss-row oss-wrap">
                <button type="button" className="osw-reset" data-os-optics-entry="prescription" onClick={() => { draft('prescription') }}>{t('act.prescription')}</button>
                <button type="button" className="osw-reset" data-os-optics-entry="analyze" onClick={() => { draft('analyze') }}>{t('act.analyze')}</button>
              </div>
              <p className="oss-note">{t('begin.draftNote')}</p>
            </details>
          </div>
          <aside className="oss-side">
            <ModelCard controls={controls} route={route} defaultChosen={start.defaultChosen} panel={panel} exampleCapable={exampleCapable} renderFactorySlot={renderFactorySlot} />
            <section className="oss-card oss-where" data-os-optics-where="">
              {current !== undefined
                ? (
                  <>
                    <p className="oss-strong">{fill(t('home.where'), { name: current.title })}</p>
                    <p className="oss-path" title={current.path}>{current.path}</p>
                  </>
                )
                : null}
              <p className="oss-note">{t('home.returnHint')}</p>
            </section>
          </aside>
        </div>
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
