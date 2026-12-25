/**
 * The in-app import of an older OS Optics folder (contract C3): folder choice and preflight, a confirm dialog that
 * says OS Optics restarts and the older folder is only read, the pending request, and the localized result panel
 * (conversations carried over, model and provider conflicts, keys and sign-ins by name, design tree, Live history,
 * Undo import). The import itself runs in the launcher at the next start; nothing here touches the older folder.
 */
import { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore } from 'react'
import type { KeyboardEvent, ReactNode } from 'react'
import type {
  ByOutcome, ContinuationState, ImportStatusView, LatestImport, ModelRef, PreflightResult, RequestAnswer,
  ReportSummary, UndoModelRepair,
} from '../import-contract.ts'
import {
  HELPER_FAULT_STATUSES, localizeOlderTitle, olderEntryListsConversations, refusalKey, rejectedKey, resultKey,
} from '../import-contract.ts'
import type { OnboardingControls, StartT } from './onboarding-controller.ts'
import type { Observable } from './observable.ts'
import type { StartDict } from './start-locales.ts'
import { countedKey, errorKey, fill } from './start-locales.ts'
import { keptChangedText, keptLiveText } from './undo-words.ts'
import { TestResultView } from './TestResult.tsx'
import { undoModelLine, type TestOutcome } from './onboarding.ts'

function useObservable<V>(source: Observable<V>): V {
  return useSyncExternalStore(source.subscribe, source.getSnapshot, source.getSnapshot)
}

/** Enter pressed to go on, not to accept what an input method (Chinese, Japanese) is composing. */
export function enterPressed(event: KeyboardEvent): boolean {
  return event.key === 'Enter' && !event.nativeEvent.isComposing
}

/** A modal confirmation: focus moves into it, Escape cancels, focus returns to the opener. */
function Confirm({ title, children, go, cancel, onGo, onCancel, busy }: {
  title: string; children: ReactNode; go: string; cancel: string; onGo: () => void; onCancel: () => void; busy?: boolean
}): ReactNode {
  const titleId = useId()
  const goRef = useRef<HTMLButtonElement | null>(null)
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null
    goRef.current?.focus()
    return () => { opener?.focus?.() }
  }, [])
  return (
    <div className="oss-dialog-backdrop" onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); onCancel() } }}>
      <div className="oss-dialog" role="dialog" aria-modal="true" aria-labelledby={titleId} data-os-optics-confirm="">
        <h3 id={titleId}>{title}</h3>
        {children}
        <div className="oss-row oss-row-end">
          <button type="button" className="osw-reset" data-os-optics-confirm-cancel="" onClick={onCancel}>{cancel}</button>
          <button type="button" className="osw-primary" ref={goRef} data-os-optics-confirm-go="" disabled={busy === true} onClick={onGo}>{go}</button>
        </div>
      </div>
    </div>
  )
}

function Found({ preflight, t }: { preflight: PreflightResult; t: StartT }): ReactNode {
  const c = preflight.counts
  const items = [
    preflight.version === undefined ? undefined : fill(t('imp.foundVersion'), { version: preflight.version }),
    c === undefined ? undefined : fill(t('imp.foundConversations'), { n: c.conversations }),
    c === undefined || !(c.otherConversations > 0) ? undefined : fill(t('imp.foundOtherConversations'), { n: c.otherConversations }),
    c === undefined || c.skills === 0 ? undefined : fill(t('imp.foundSkills'), { n: c.skills }),
    c?.designTree === true ? t('imp.foundTree') : undefined,
    c?.credentials === true ? t('imp.foundCredentials') : undefined,
  ].filter((x): x is string => x !== undefined)
  return (
    <div className="oss-found" data-os-optics-import-found="">
      <p className="oss-strong">{t('imp.found')}</p>
      <ul className="oss-inline-list">{items.map(item => <li key={item}>{item}</li>)}</ul>
      <p className="oss-path" title={preflight.data}>{preflight.data}</p>
    </div>
  )
}

function Pending({ view, controls, failed, onWithdraw }: {
  view: ImportStatusView; controls: OnboardingControls; failed: boolean; onWithdraw: () => void
}): ReactNode {
  const { t } = controls
  const pending = view.pending!
  const desktop = view.shell === 'desktop'
  const rollback = pending.action === 'rollback'
  const deferred = pending.deferred === true
  const text = deferred
    ? t(rollback ? 'imp.deferredRollback' : 'imp.err.IMPORT_DEFERRED')
    : rollback
      ? t(desktop ? 'imp.pendingRollbackDesktop' : 'imp.pendingRollbackPortable')
      : t(desktop ? 'imp.pendingDesktop' : 'imp.pendingPortable')
  return (
    <div
      className="oss-pending"
      role="status"
      data-os-optics-import-pending={pending.action}
      data-os-optics-shell={view.shell}
      data-os-optics-import-deferred={deferred ? '' : undefined}
    >
      <p className="oss-strong">{text}</p>
      {deferred
        ? <p className="oss-note">{t(desktop ? 'imp.deferredDesktopHint' : 'imp.deferredPortableHint')}</p>
        : desktop ? <p className="oss-note">{t('imp.pendingDesktopHint')}</p> : null}
      {pending.source !== undefined ? <p className="oss-path">{fill(t('imp.pendingFrom'), { source: pending.source })}</p> : null}
      <div className="oss-row">
        <button type="button" className="osw-reset" data-os-optics-import-withdraw="" onClick={onWithdraw}>{t('imp.withdraw')}</button>
      </div>
      {failed ? <p className="oss-warn" role="alert" data-os-optics-import-withdraw-failed="">{t('imp.withdrawFailed')}</p> : null}
    </div>
  )
}

/** Folder choice, preflight, confirm and request. */
export function ImportPanel({ controls }: { controls: OnboardingControls }): ReactNode {
  const { t } = controls
  const status = useObservable(controls.imports.status)
  const [path, setPath] = useState('')
  const [checking, setChecking] = useState(false)
  const [answer, setAnswer] = useState<RequestAnswer | 'error' | undefined>(undefined)
  const [carry, setCarry] = useState(true)
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const [noChooser, setNoChooser] = useState(false)
  // Kept here: the pending notice itself is gone once the request is withdrawn.
  const [withdrawal, setWithdrawal] = useState<'done' | 'failed' | undefined>(undefined)
  const latestCheck = useRef(0)
  const inputId = useId()
  const view = status.state === 'ready' ? status.view : undefined
  useEffect(() => { void controls.imports.refresh() }, [controls])

  if (view !== undefined && !view.available) {
    return <p className="oss-note" data-os-optics-import-unavailable="">{t('imp.unavailable')}</p>
  }
  if (view?.pending !== undefined) {
    const withdraw = (): void => {
      setWithdrawal(undefined)
      void controls.imports.withdraw().then((ok) => { setWithdrawal(ok ? 'done' : 'failed') })
    }
    return <Pending view={view} controls={controls} failed={withdrawal === 'failed'} onWithdraw={withdraw} />
  }

  const check = async (source: string): Promise<void> => {
    const mine = ++latestCheck.current
    setChecking(true)
    setAnswer(undefined)
    setFailed(false)
    setNoChooser(false)
    setWithdrawal(undefined)
    const found = await controls.imports.preflight(source) ?? 'error'
    // The path was changed or checked again meanwhile: this answer is about another folder.
    if (mine !== latestCheck.current) return
    setAnswer(found)
    setChecking(false)
  }
  const choose = async (): Promise<void> => {
    const picked = await controls.pickFolder()
    if (typeof picked === 'string' && picked !== 'unavailable') {
      setPath(picked)
      await check(picked)
    } else {
      setNoChooser(picked === 'unavailable')
    }
  }
  const go = async (): Promise<void> => {
    if (answer === undefined || answer === 'error' || !answer.preflight.ok) return
    setBusy(true)
    try {
      const done = await controls.imports.request(answer.preflight.source, carry, controls.lang())
      if (done?.written !== true) setFailed(true)
      if (done !== undefined && !done.preflight.ok) setAnswer(done)
      setConfirming(false)
    } finally {
      setBusy(false)
    }
  }
  const preflight = answer !== undefined && answer !== 'error' ? answer.preflight : undefined
  const desktop = (view?.shell ?? 'portable') === 'desktop'
  return (
    <div className="oss-import" data-os-optics-import-panel="">
      <p className="oss-note">{t('imp.intro')}</p>
      <div className="oss-row oss-wrap">
        <button type="button" className="osw-reset" data-os-optics-import-choose="" onClick={() => { void choose() }}>{t('imp.choose')}</button>
        <label className="oss-field" htmlFor={inputId}>
          <span className="oss-visually-hidden">{t('imp.pathLabel')}</span>
          <input
            id={inputId}
            type="text"
            value={path}
            spellCheck={false}
            placeholder={t('imp.pathPlaceholder')}
            data-os-optics-import-path=""
            onChange={(e) => { setPath(e.currentTarget.value); setAnswer(undefined); latestCheck.current += 1; setChecking(false) }}
            onKeyDown={(e) => { if (enterPressed(e) && path.trim() !== '') void check(path) }}
          />
        </label>
        <button type="button" className="osw-reset" data-os-optics-import-check="" disabled={checking || path.trim() === ''} onClick={() => { void check(path) }}>{t('imp.check')}</button>
      </div>
      {withdrawal === 'done' ? <p className="oss-note" role="status" data-os-optics-import-withdrawn="">{t('imp.withdrawn')}</p> : null}
      {noChooser ? <p className="oss-warn" role="alert" data-os-optics-no-chooser="">{t('projects.noChooser')}</p> : null}
      {checking ? <p className="oss-note" role="status">{t('imp.checking')}</p> : null}
      {answer === 'error' || failed ? <p className="oss-warn" role="alert" data-os-optics-import-error="request">{t('imp.requestFailed')}</p> : null}
      {preflight !== undefined && !preflight.ok
        ? <p className="oss-warn" role="alert" data-os-optics-import-error={preflight.code}>{t(errorKey(preflight.code))}</p>
        : null}
      {preflight?.ok === true
        ? (
          <>
            <Found preflight={preflight} t={t} />
            <label className="oss-check">
              <input type="checkbox" checked={carry} data-os-optics-import-carry="" onChange={(e) => { setCarry(e.currentTarget.checked) }} />
              <span>
                <span className="oss-strong">{t('imp.carry')}</span>
                <span className="oss-note oss-block">{t('imp.carryHint')}</span>
              </span>
            </label>
            <div className="oss-row">
              <button type="button" className="osw-primary" data-os-optics-import-start="" onClick={() => { setConfirming(true) }}>{t('imp.start')}</button>
            </div>
          </>
        )
        : null}
      {confirming
        ? (
          <Confirm
            title={t('imp.confirmTitle')}
            go={t(desktop ? 'imp.goDesktop' : 'imp.goPortable')}
            cancel={t('imp.cancel')}
            busy={busy}
            onCancel={() => { setConfirming(false) }}
            onGo={() => { void go() }}
          >
            <p>{t(desktop ? 'imp.confirmDesktop' : 'imp.confirmPortable')}</p>
            <p className="oss-note">{t('imp.confirmReadOnly')}</p>
          </Confirm>
        )
        : null}
    </div>
  )
}

const label = (names: Readonly<Record<string, string>>, ref: ModelRef): string => `${names[ref.provider] ?? ref.provider} · ${ref.model}`
const list = (items: readonly string[]): string => items.join(', ')

/** `elsewhere`: it was started in another folder, which is named; it is carried over only when the user asks. */
function ConversationRow({ session, state, controls, importId, elsewhere }: {
  session: ReportSummary['sessions'][number]; state: ContinuationState | undefined; controls: OnboardingControls; importId: string; elsewhere?: boolean
}): ReactNode {
  const { t } = controls
  const [busy, setBusy] = useState(false)
  const [refused, setRefused] = useState(false)
  const s = state ?? { state: 'not-requested' as const }
  const stateText = s.state === 'continued' ? t('res.convContinued')
    : s.state === 'pending' ? t('res.convPending')
      : s.state === 'failed' ? t('res.convFailed')
        : s.state === 'empty' ? t('res.convEmpty') : t('res.convNotRequested')
  return (
    <li className="oss-conv" data-os-optics-conversation={session.id} data-state={s.state}>
      <span className="oss-conv-title">{session.title ?? t('res.convUntitled')}</span>
      {session.messages !== null ? <span className="oss-note">{fill(t('res.convMessages'), { n: session.messages })}</span> : null}
      {elsewhere === true && s.state === 'not-requested' ? null : <span className="oss-chip" data-state={s.state}>{stateText}</span>}
      {s.state === 'continued'
        ? <button type="button" className="osw-reset" data-os-optics-conversation-open={s.child} onClick={() => { controls.openConversation(s.child) }}>{t('res.convOpen')}</button>
        : s.state === 'failed' || s.state === 'not-requested'
          ? (
            <button
              type="button"
              className="osw-reset"
              disabled={busy}
              data-os-optics-conversation-continue={session.id}
              onClick={() => {
                setBusy(true)
                setRefused(false)
                void controls.imports.continueSession(importId, session.id).then((ok) => { setRefused(!ok) }).finally(() => { setBusy(false) })
              }}
            >
              {t('res.convContinue')}
            </button>
          )
          : null}
      {refused && s.state === 'not-requested' ? <span className="oss-warn" role="alert" data-os-optics-conversation-refused="">{t('res.convFailed')}</span> : null}
      {s.state === 'failed' ? <details className="oss-details"><summary>{t('imp.details')}</summary><code>{s.code}</code></details> : null}
      {elsewhere === true
        ? <span className="oss-path oss-conv-line">{session.cwd === undefined ? t('res.elsewhereNoFolder') : fill(t('res.elsewhereFolder'), { path: session.cwd })}</span>
        : null}
    </li>
  )
}

/** A conversation the import left out: why, and where its copy is. */
function LeftOutRow({ session, t }: { session: ReportSummary['leftOut'][number]; t: StartT }): ReactNode {
  const where = session.saved !== undefined ? fill(t('res.leftOutSaved'), { path: session.saved })
    : session.log !== undefined ? fill(t('res.leftOutLog'), { path: session.log }) : undefined
  return (
    <li className="oss-conv" data-os-optics-left-out={session.reason}>
      <span className="oss-conv-title">{session.title ?? t('res.convUntitled')}</span>
      <span className="oss-note oss-conv-line">{t(`res.leftOut.${session.reason}`)}</span>
      {where !== undefined ? <span className="oss-path oss-conv-line">{where}</span> : null}
    </li>
  )
}

/**
 * "Use the older folder's model": test it, then set it; a failed test offers "use without testing". Once it is the
 * default, the models line above says so (it follows the default as it is now).
 */
function UseOlderModel({ older, controls, onUsed }: { older: ModelRef; controls: OnboardingControls; onUsed: () => void }): ReactNode {
  const { t } = controls
  const names = useObservable(controls.routeNames)
  const [outcome, setOutcome] = useState<TestOutcome | undefined>(undefined)
  const [done, setDone] = useState<'used' | 'failed' | undefined>(undefined)
  const [confirming, setConfirming] = useState(false)
  const use = async (confirm: boolean): Promise<void> => {
    const answer = await controls.setDefault(older.provider, older.model, confirm)
    setDone(answer.ok ? 'used' : 'failed')
    if (answer.ok) onUsed()
  }
  const run = async (): Promise<void> => {
    setDone(undefined)
    setOutcome({ state: 'running', provider: older.provider })
    const result = await controls.testConnection({ provider: older.provider, model: older.model }, { record: false })
    setOutcome(result)
    if (result.state === 'done' && result.result.ok) await use(false)
  }
  const failedTest = outcome?.state === 'unavailable' || (outcome?.state === 'done' && !outcome.result.ok)
  return (
    <div className="oss-use-older" data-os-optics-use-older="">
      <div className="oss-row oss-wrap">
        {done === 'used' ? null : <button type="button" className="osw-reset" data-os-optics-use-older-button="" disabled={outcome?.state === 'running'} onClick={() => { void run() }}>{t('res.modelsUseOlder')}</button>}
        {failedTest ? <button type="button" className="oss-link" data-os-optics-use-older-untested="" onClick={() => { setConfirming(true) }}>{t('pick.useUntested')}</button> : null}
      </div>
      {failedTest ? <p className="oss-warn">{t('res.modelsTestFailed')}</p> : null}
      <TestResultView outcome={outcome} t={t} />
      {done === 'failed' ? <p className="oss-warn" role="alert">{t('pick.failed')}</p> : null}
      {confirming
        ? (
          <Confirm
            title={t('res.modelsUseOlder')}
            go={t('pick.confirm')}
            cancel={t('pick.cancel')}
            onCancel={() => { setConfirming(false) }}
            onGo={() => { setConfirming(false); void use(true) }}
          >
            <p>{fill(t('pick.confirmUntested'), { label: label(names, older) })}</p>
          </Confirm>
        )
        : null}
    </div>
  )
}

/** A localized word for a launcher state (`res.state.<word>`), else the word itself. */
function stateText(t: StartT, state: string): string {
  const key = `res.state.${state}` as keyof StartDict
  const text = t(key)
  return text === key ? state : text
}

/** A settings entry by a name people know (`res.setting.<id>`), else its id. */
function settingName(t: StartT, id: string): string {
  const key = `res.setting.${id}` as keyof StartDict
  const text = t(key)
  return text === key ? id : text
}

/** Why the launcher refused an undo, in words. */
function refusalText(t: StartT, code: string | undefined): string {
  const key = `res.refused.${code ?? 'other'}` as keyof StartDict
  const text = t(key)
  return text === key ? t('res.refused.other') : text
}

/** One line per non-empty group of names (added / already here / conflict). */
function OutcomeLines({ names, keys, kind }: {
  names: ByOutcome; keys: { added: string; identical: string; conflicts: string }; kind: string
}): ReactNode {
  return (
    <>
      {names.added.length > 0 ? <li data-os-optics-outcome={`${kind}-added`}>{fill(keys.added, { list: list(names.added) })}</li> : null}
      {names.identical.length > 0 ? <li data-os-optics-outcome={`${kind}-identical`}>{fill(keys.identical, { list: list(names.identical) })}</li> : null}
      {names.conflicts.length > 0 ? <li data-os-optics-outcome={`${kind}-conflicts`}>{fill(keys.conflicts, { list: list(names.conflicts) })}</li> : null}
    </>
  )
}

/** The parts of a finished import: conversations, models, settings, keys and sign-ins, tree, Live, skills. */
function ReportParts({ latest, report, controls }: { latest: LatestImport; report: ReportSummary; controls: OnboardingControls }): ReactNode {
  const { t } = controls
  const names = useObservable(controls.routeNames)
  const route = useObservable(controls.start).route
  const [usedOlder, setUsedOlder] = useState(false)
  const states = report.sessions.map(s => latest.continuation[s.id]?.state ?? 'not-requested')
  const continuations = Object.values(latest.continuation)
  const anyArchived = continuations.some(c => c.state === 'continued' && c.archived)
  const dm = report.defaultModel
  const defaultDiffers = dm?.older != null && dm.kept !== undefined && (dm.older.provider !== dm.kept.provider || dm.older.model !== dm.kept.model)
  const providersStatus = report.providers.status
  const helperFault = (HELPER_FAULT_STATUSES as readonly string[]).includes(providersStatus ?? '')
  const routeName = (id: string): string => names[id] ?? id
  const readOnlyEntries = report.olderRecords.filter(r => r.readOnlyIntent)
  // What new chats use now (the default may have changed since the import: "Use the older folder's model", or
  // elsewhere), else what the import kept.
  const current: ModelRef | undefined = (route.state === 'ready' || route.state === 'unusable' || route.state === 'none')
    && route.provider !== undefined && route.model !== undefined ? { provider: route.provider, model: route.model } : dm?.kept
  const nowOlder = dm?.older != null && (usedOlder || (current !== undefined && current.provider === dm.older.provider && current.model === dm.older.model))
  const lang = controls.lang()
  return (
    <>
      {report.files > 0 ? <p className="oss-note">{fill(t(countedKey('res.files', report.files, lang)), { n: report.files })}</p> : null}
      <h4 className="oss-h4">{t('res.conv')}</h4>
      {report.sessions.length === 0
        ? report.elsewhere.length + report.leftOut.length > 0 ? null : <p className="oss-note">{t('res.convNone')}</p>
        : (
          <>
            <ul className="oss-convs" data-os-optics-conversations="">
              {report.sessions.map(s => <ConversationRow key={s.id} session={s} state={latest.continuation[s.id]} controls={controls} importId={latest.importId} />)}
            </ul>
            {states.includes('not-requested') ? <p className="oss-note" data-os-optics-conv-note="not-requested">{t('res.convNotRequestedNote')}</p> : null}
          </>
        )}
      {report.elsewhere.length > 0
        ? (
          <div data-os-optics-elsewhere={report.elsewhere.length}>
            <p className="oss-note">{t('res.elsewhere')}</p>
            <ul className="oss-convs">
              {report.elsewhere.map(s => <ConversationRow key={s.id} session={s} state={latest.continuation[s.id]} controls={controls} importId={latest.importId} elsewhere />)}
            </ul>
          </div>
        )
        : null}
      {anyArchived ? <p className="oss-note" data-os-optics-conv-note="archived">{t('res.convArchived')}</p> : null}
      {continuations.some(c => c.state === 'failed') ? <p className="oss-note" data-os-optics-conv-note="failed">{t('res.convRetry')}</p> : null}
      {report.leftOut.length > 0
        ? (
          <div data-os-optics-left-out-list={report.leftOut.length}>
            <p className="oss-note">{t('res.leftOut')}</p>
            <ul className="oss-convs">{report.leftOut.map((s, i) => <LeftOutRow key={i} session={s} t={t} />)}</ul>
          </div>
        )
        : null}
      {readOnlyEntries.length > 0
        ? (
          <p className="oss-note" data-os-optics-older-records={readOnlyEntries.length}>
            {fill(t(olderEntryListsConversations(report.sessions, latest.continuation) ? 'res.olderEntry' : 'res.olderEntryNoConv'), {
              list: list(readOnlyEntries.map(r => `“${r.title === undefined ? r.path ?? t('res.convUntitled') : localizeOlderTitle(r.title, lang)}”`)),
            })}
          </p>
        )
        : null}
      <h4 className="oss-h4">{t('res.models')}</h4>
      <div data-os-optics-import-models="" data-os-optics-providers-status={providersStatus ?? ''}>
        {providersStatus === 'unreadable'
          ? <p className="oss-warn" data-os-optics-providers-note="unreadable">{t('res.modelsUnreadable')}</p>
          : helperFault
            ? (
              <div className="oss-warn" role="note" data-os-optics-providers-note="packaging">
                <p>{t('res.modelsHelperFault')}</p>
                <details className="oss-details">
                  <summary>{t('imp.details')}</summary>
                  <code>{`providers.status ${providersStatus}${(report.providers.missing ?? []).length > 0 ? ` missing ${list(report.providers.missing ?? [])}` : ''}`}</code>
                </details>
              </div>
            )
            : providersStatus !== undefined && providersStatus !== 'merged'
              ? <p className="oss-note" data-os-optics-providers-note="not-merged">{t('res.modelsNotMerged')}</p>
              : null}
        {report.providers.added.length > 0 ? <p>{fill(t('res.modelsAdded'), { list: list(report.providers.added.map(routeName)) })}</p> : null}
        {report.providers.identical.length > 0 ? <p className="oss-note">{fill(t('res.modelsIdentical'), { list: list(report.providers.identical.map(routeName)) })}</p> : null}
        {report.providers.conflicts.length > 0 ? <p data-os-optics-provider-conflicts="">{fill(t('res.modelsConflicts'), { list: list(report.providers.conflicts.map(routeName)) })}</p> : null}
        {defaultDiffers
          ? (
            <>
              {nowOlder
                ? <p className="oss-ok" role="status" data-os-optics-default-conflict="" data-os-optics-use-older-done="">{fill(t('res.modelsDefaultNowOlder'), { older: label(names, dm.older!) })}</p>
                : <p data-os-optics-default-conflict="">{fill(t('res.modelsDefault'), { kept: label(names, current ?? dm.kept!), older: label(names, dm.older!) })}</p>}
              {dm.olderUsable
                ? (nowOlder && !usedOlder ? null : <UseOlderModel older={dm.older!} controls={controls} onUsed={() => { setUsedOlder(true) }} />)
                : <p className="oss-note">{fill(t('res.modelsOlderUnusable'), { older: label(names, dm.older!) })}</p>}
            </>
          )
          : null}
        {report.providers.saved !== undefined && (report.providers.conflicts.length > 0 || defaultDiffers || (providersStatus !== undefined && providersStatus !== 'merged'))
          ? <p className="oss-path" data-os-optics-providers-saved="">{fill(t('res.modelsSaved'), { path: report.providers.saved })}</p>
          : null}
      </div>
      {report.settingsConflicts.length > 0 || report.fileConflicts.paths.length > 0
        ? (
          <>
            <h4 className="oss-h4">{t('res.settings')}</h4>
            <ul className="oss-plain" data-os-optics-settings-conflicts="">
              {report.settingsConflicts.map(c => (
                <li key={c.id} data-os-optics-setting-conflict={c.id}>
                  {c.saved === undefined ? fill(t('res.settingsKept'), { id: settingName(t, c.id) }) : fill(t('res.settingsSaved'), { id: settingName(t, c.id), path: c.saved })}
                </li>
              ))}
            </ul>
            {report.fileConflicts.paths.length > 0
              ? (
                <details className="oss-details" data-os-optics-files-aside="">
                  <summary>{fill(t('res.filesAside'), { n: report.fileConflicts.paths.length })}</summary>
                  <ul className="oss-plain">{report.fileConflicts.paths.map(p => <li key={p}><code>{p}</code></li>)}</ul>
                  {report.fileConflicts.folder !== undefined ? <p className="oss-path">{fill(t('res.filesAsideWhere'), { path: report.fileConflicts.folder })}</p> : null}
                </details>
              )
              : null}
          </>
        )
        : null}
      <h4 className="oss-h4">{t('res.cred')}</h4>
      <ul className="oss-plain" data-os-optics-import-credentials="">
        {report.credentials.unreadable ? <li className="oss-warn-text">{t('res.credUnreadable')}</li> : null}
        <OutcomeLines names={report.credentials} kind="cred" keys={{ added: t('res.credAdded'), identical: t('res.credIdentical'), conflicts: t('res.credConflicts') }} />
        {report.credentials.routes.filter(r => r.resolves === false).map(r => <li key={r.route} className="oss-warn-text" data-os-optics-key-missing={r.route}>{fill(t('res.credMissing'), { route: routeName(r.route) })}</li>)}
        <OutcomeLines names={report.signIns} kind="sign-in" keys={{ added: t('res.signIns'), identical: t('res.signInsIdentical'), conflicts: t('res.signInsConflicts') }} />
      </ul>
      <ul className="oss-plain" data-os-optics-import-data="">
        {report.tree !== undefined ? <li data-os-optics-tree={report.tree}>{fill(t('res.tree'), { state: stateText(t, report.tree) })}</li> : null}
        {report.live !== undefined
          ? (
            <>
              <OutcomeLines names={report.live} kind="live" keys={{ added: t('res.liveAdded'), identical: t('res.liveIdentical'), conflicts: t('res.liveConflicts') }} />
              {report.live.thisFolder === 'kept' ? <li>{t('res.liveThisKept')}</li> : report.live.thisFolder === 'aside' ? <li>{t('res.liveThisAside')}</li> : null}
            </>
          )
          : null}
        {report.skills.added.length > 0 ? <li data-os-optics-outcome="skills-added">{fill(t('res.skillsAdded'), { list: list(report.skills.added) })}</li> : null}
        {report.skills.conflicts.length > 0 ? <li data-os-optics-outcome="skills-conflicts">{fill(t('res.skillsConflicts'), { list: list(report.skills.conflicts) })}</li> : null}
        {report.attachments.added > 0 ? <li data-os-optics-outcome="attachments-added">{fill(t('res.attachments'), { n: report.attachments.added })}</li> : null}
        {report.attachments.conflicts > 0 ? <li data-os-optics-outcome="attachments-conflicts">{fill(t('res.attachmentsConflicts'), { n: report.attachments.conflicts })}</li> : null}
      </ul>
    </>
  )
}

/**
 * After an undo: what new chats use now. The live default (route plus whether it was ever chosen, exactly as the
 * model card reads it) decides what is said; the launcher's record (the default it put back, or the code for a default
 * it made unusable) only words it while the live default is still the one the undo left (`undoModelLine`).
 */
function UndoModel({ latest, controls }: { latest: LatestImport; controls: OnboardingControls }): ReactNode {
  const { t } = controls
  const names = useObservable(controls.routeNames)
  const { route, defaultChosen } = useObservable(controls.start)
  const report = latest.report
  const line = undoModelLine({
    restored: latest.defaultModelRestored,
    unusable: latest.defaultModelUnusable,
    brought: provider => report !== undefined
      && (report.providers.added.includes(provider) || report.defaultModel?.older?.provider === provider),
  }, route, defaultChosen)
  if (line === undefined) return null
  if (line.kind === 'restored') {
    return <p className="oss-ok" data-os-optics-undo-model="restored">{fill(t('res.undoModelRestored'), { label: label(names, line) })}</p>
  }
  if (line.kind === 'cleared') return <p className="oss-ok" data-os-optics-undo-model="cleared">{t('res.undoModelCleared')}</p>
  const named = line.kind === 'undo-unusable' || line.kind === 'unusable'
    ? (line.provider === undefined ? undefined : line.model === undefined ? names[line.provider] ?? line.provider : label(names, { provider: line.provider, model: line.model }))
    : undefined
  const byUndo = line.kind === 'undo-unusable' || (line.kind === 'unusable' && line.byUndo)
  const text = line.kind === 'choose' ? t('mdl.choose')
    : line.kind === 'none' ? t('mdl.none')
      : byUndo
        ? (named === undefined ? t('res.undoModelUnusableNoName') : fill(t('res.undoModelUnusable'), { label: named }))
        : fill(t('mdl.unusable'), { label: named ?? '—' })
  return (
    <div className={line.kind === 'choose' ? 'oss-note' : 'oss-warn'} role={line.kind === 'choose' ? 'status' : 'alert'} data-os-optics-undo-model={line.kind === 'undo-unusable' ? 'unusable' : line.kind} data-os-optics-undo-model-cause={byUndo ? 'undo' : 'setup'}>
      <p>{text}</p>
      <div className="oss-row">
        <button type="button" className="osw-primary" data-os-optics-undo-choose-model="" onClick={() => { controls.openPanel('model') }}>{line.kind === 'none' ? t('mdl.setup') : t('res.undoChooseModel')}</button>
      </div>
    </div>
  )
}

/**
 * After an undo: the kept continued conversations whose model was on a route the undo removed. The user gives each one
 * a model again: the one for new chats with a click here, or any other in its own chat box. What each one uses now is
 * read from the conversation, so one that was already dealt with (here or there) says so. (`set`: an earlier version
 * of the plugin set them itself.)
 */
function UndoConversationModels({ latest, controls }: { latest: LatestImport; controls: OnboardingControls }): ReactNode {
  const { t } = controls
  const names = useObservable(controls.routeNames)
  const groups = useObservable(controls.groups)
  const { route } = useObservable(controls.start)
  const [now, setNow] = useState<Readonly<Record<string, ModelRef | undefined>>>({})
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState<string | undefined>(undefined)
  const conversations = latest.undoModels?.state === 'done' ? latest.undoModels.conversations : NO_REPAIRS
  const read = useCallback(async (): Promise<void> => {
    const rows = conversations.filter(c => c.state === 'choose')
    const found = await Promise.all(rows.map(async r => [r.child, await controls.usableModelOf(r.child)] as const))
    setNow(Object.fromEntries(found))
  }, [conversations, controls])
  // Again when the routes change: a model that could serve may be gone, or back.
  useEffect(() => { void read() }, [read, groups])
  if (conversations.length === 0) return null
  const use = async (child: string): Promise<void> => {
    setBusy(true)
    setFailed(undefined)
    try {
      if (!await controls.useDefaultIn(child)) setFailed(child)
      await read()
    } finally {
      setBusy(false)
    }
  }
  const titleOf = (original: string): string => [...latest.report?.sessions ?? [], ...latest.report?.elsewhere ?? []]
    .find(s => s.id === original)?.title ?? t('res.convUntitled')
  const byState = (['set', 'choose'] as const)
    .map(state => ({ state, rows: conversations.filter(c => c.state === state) }))
    .filter(g => g.rows.length > 0)
  return (
    <>
      {byState.map(({ state, rows }) => {
        const routes = list([...new Set(rows.map(r => names[r.from.provider] ?? r.from.provider))])
        const to = rows.find(r => r.to !== undefined)?.to
        const done = state === 'set' || rows.every(r => now[r.child] !== undefined)
        const text = state === 'set'
          ? fill(t('res.undoConvModelSet'), { routes, label: to === undefined ? '—' : label(names, to) })
          : fill(t(done ? 'res.undoConvModelDone' : route.state === 'ready' ? 'res.undoConvModelChooseHere' : 'res.undoConvModelChoose'), { routes })
        return (
          <div key={state} className={done ? 'oss-note' : 'oss-warn'} role="status" data-os-optics-undo-conv-models={state}>
            <p>{text}</p>
            <ul className="oss-convs">
              {rows.map((r) => {
                const uses = now[r.child]
                return (
                  <li key={r.child} className="oss-conv" data-os-optics-undo-conv-model={r.child}>
                    <span className="oss-conv-title">{titleOf(r.original)}</span>
                    {state === 'choose' && uses !== undefined
                      ? <span data-os-optics-undo-conv-now="">{fill(t('res.undoConvNow'), { label: label(names, uses) })}</span>
                      : state === 'choose' && route.state === 'ready'
                        ? (
                          <button type="button" className="osw-reset" data-os-optics-undo-conv-use={r.child} disabled={busy} onClick={() => { void use(r.child) }}>
                            {fill(t('res.undoConvUse'), { label: label(names, route) })}
                          </button>
                        )
                        : null}
                    <button type="button" className="osw-reset" data-os-optics-undo-conv-open={r.child} onClick={() => { controls.openConversation(r.child) }}>{t('res.convOpen')}</button>
                    {failed === r.child && uses === undefined ? <span role="alert" data-os-optics-undo-conv-failed="">{t('res.undoConvUseFailed')}</span> : null}
                  </li>
                )
              })}
            </ul>
          </div>
        )
      })}
    </>
  )
}
const NO_REPAIRS: readonly UndoModelRepair[] = []

/** The result of the latest import (or of its undo). */
export function ImportResult({ latest, view, controls, onClose }: {
  latest: LatestImport; view: ImportStatusView; controls: OnboardingControls; onClose: () => void
}): ReactNode {
  const { t } = controls
  const [undoing, setUndoing] = useState(false)
  const [undoFailed, setUndoFailed] = useState(false)
  const report = latest.report
  const title = latest.state === 'done' ? t('res.done') : latest.state === 'rolled-back' ? t('res.rolledBack')
    : latest.action === 'rollback' ? t('res.undoStopped') : t('res.failed')
  const desktop = view.shell === 'desktop'
  // Undo: this import when the launcher would undo it; after a failed import, the earlier one it would undo.
  const undoTarget = latest.canRollback
    ? latest.importId
    : latest.action === 'import' && latest.state === 'failed' && view.undoable !== undefined ? view.undoable : undefined
  const continuedHere = Object.values(latest.continuation).filter((c): c is Extract<ContinuationState, { state: 'continued' }> => c.state === 'continued')
  const keptLive = keptLiveText(t, latest.keptChanged, controls.lang())
  const keptFiles = keptChangedText(t, latest.keptChanged, controls.lang())
  const continuedRows = [...report?.sessions ?? [], ...report?.elsewhere ?? []].flatMap((s) => {
    const c = latest.continuation[s.id]
    return c?.state === 'continued' ? [{ session: s, child: c.child }] : []
  })
  return (
    <section className="oss-result" data-os-optics-import-result={latest.state} data-os-optics-import-id={latest.importId} aria-label={title}>
      <div className="oss-row oss-between">
        <h3 className="oss-h3">{title}</h3>
        <button type="button" className="osw-reset" data-os-optics-import-result-close="" onClick={onClose}>{t('res.close')}</button>
      </div>
      {report?.source !== undefined ? <p className="oss-path">{fill(t('res.from'), { source: report.source })}</p> : null}
      {latest.state === 'failed'
        ? (
          <>
            <p className="oss-warn" role="alert" data-os-optics-import-error={latest.error?.code ?? 'other'}>{t(errorKey(latest.error?.code, latest.action === 'rollback'))}</p>
            {latest.error !== null
              ? <details className="oss-details"><summary>{t('imp.details')}</summary><code>{`${latest.error.code} ${JSON.stringify(latest.error.params)}`}</code></details>
              : null}
          </>
        )
        : null}
      {latest.rollbackRefused !== undefined && latest.state !== 'rolled-back'
        ? (
          <p className="oss-warn" role="status" data-os-optics-undo-refused={latest.rollbackRefused.error?.code ?? 'other'}>
            {fill(t('res.undoRefused'), { reason: refusalText(t, latest.rollbackRefused.error?.code) })}
          </p>
        )
        : null}
      {latest.state === 'rolled-back'
        ? (
          <div data-os-optics-undo-result="">
            {latest.restored !== undefined && latest.removed !== undefined
              ? <p className="oss-note">{fill(t('res.undoCounts'), { restored: latest.restored, removed: latest.removed })}</p>
              : null}
            <UndoModel latest={latest} controls={controls} />
            <UndoConversationModels latest={latest} controls={controls} />
            {latest.keptChanged.length > 0
              ? (
                <div data-os-optics-kept-changed="">
                  {keptLive !== undefined ? <p className="oss-note" data-os-optics-kept-live="">{keptLive}</p> : null}
                  {keptFiles !== undefined ? <p className="oss-note" data-os-optics-kept-files-text="">{fill(t('res.keptChanged'), { list: keptFiles })}</p> : null}
                  <details className="oss-details" data-os-optics-kept-files="">
                    <summary>{t('res.keptFiles')}</summary>
                    <ul className="oss-plain">{latest.keptChanged.map(k => <li key={k.path}><code>{k.path}</code></li>)}</ul>
                  </details>
                </div>
              )
              : null}
            {latest.tidied !== undefined && latest.tidied.length > 0
              ? <p className="oss-note" data-os-optics-tidied="">{fill(t('res.tidied'), { list: list(latest.tidied.map(title => localizeOlderTitle(title, controls.lang()))) })}</p>
              : null}
            {continuedRows.length > 0
              ? (
                <>
                  <p className="oss-note">{t('res.stayContinued')}</p>
                  <ul className="oss-convs" data-os-optics-conversations="">
                    {continuedRows.map(({ session, child }) => (
                      <li key={session.id} className="oss-conv" data-os-optics-conversation={session.id} data-state="continued">
                        <span className="oss-conv-title">{session.title ?? t('res.convUntitled')}</span>
                        <button type="button" className="osw-reset" data-os-optics-conversation-open={child} onClick={() => { controls.openConversation(child) }}>{t('res.convOpen')}</button>
                      </li>
                    ))}
                  </ul>
                </>
              )
              : null}
          </div>
        )
        : null}
      {latest.state === 'done' && report !== undefined ? <ReportParts latest={latest} report={report} controls={controls} /> : null}
      {undoTarget !== undefined
        ? (
          <div className="oss-row">
            <button type="button" className="osw-reset" data-os-optics-import-undo={undoTarget} onClick={() => { setUndoing(true) }}>
              {t(undoTarget === latest.importId ? 'res.undo' : 'res.undoEarlier')}
            </button>
          </div>
        )
        : null}
      {undoFailed ? <p className="oss-warn" role="alert">{t('res.undoFailed')}</p> : null}
      {undoing && undoTarget !== undefined
        ? (
          <Confirm
            title={t('res.undoTitle')}
            go={t(desktop ? 'res.undoGoDesktop' : 'res.undoGoPortable')}
            cancel={t('imp.cancel')}
            onCancel={() => { setUndoing(false) }}
            onGo={() => {
              setUndoing(false)
              void controls.imports.rollback(undoTarget, controls.lang()).then(ok => { setUndoFailed(!ok) })
            }}
          >
            <p>{t('res.undoBody')}</p>
            {undoTarget === latest.importId && continuedHere.length > 0
              ? <p data-os-optics-undo-continued="">{fill(t('res.undoContinued'), { n: continuedHere.length })}</p>
              : null}
            <p className="oss-note">{t('res.undoList')}</p>
            <p className="oss-note" data-os-optics-undo-restart="">{t(desktop ? 'res.undoRestartDesktop' : 'res.undoRestartPortable')}</p>
          </Confirm>
        )
        : null}
    </section>
  )
}

/** A notice that a request was not carried out (set aside by the launcher), shown until dismissed. */
function RejectedNotice({ view, controls }: { view: ImportStatusView; controls: OnboardingControls }): ReactNode {
  const [, rerender] = useState(0)
  const key = rejectedKey(view)
  if (key === undefined || view.pending !== undefined || controls.imports.seen(key)) return null
  return (
    <div className="oss-row oss-wrap oss-notice" role="status" data-os-optics-import-rejected="">
      <p className="oss-warn">{controls.t('res.rejected')}</p>
      <button type="button" className="osw-reset" onClick={() => { controls.imports.markSeen(key); rerender(n => n + 1) }}>{controls.t('res.dismiss')}</button>
    </div>
  )
}

/** The import part of the Start view: the pending request, the latest result (until closed), or the panel. */
export function ImportSection({ controls }: { controls: OnboardingControls }): ReactNode {
  const status = useObservable(controls.imports.status)
  const [, rerender] = useState(0)
  const view = status.state === 'ready' ? status.view : undefined
  const latest = view?.latest
  const refused = latest === undefined ? undefined : refusalKey(latest)
  const showResult = view !== undefined && latest !== undefined && view.pending === undefined
    && (!controls.imports.seen(resultKey(latest)) || (refused !== undefined && !controls.imports.seen(refused)))
  const [reopened, setReopened] = useState(false)
  if (latest !== undefined && view !== undefined && view.pending === undefined && (showResult || reopened)) {
    return (
      <ImportResult
        latest={latest}
        view={view}
        controls={controls}
        onClose={() => {
          controls.imports.markSeen(resultKey(latest))
          if (refused !== undefined) controls.imports.markSeen(refused)
          setReopened(false)
          rerender(n => n + 1)
        }}
      />
    )
  }
  return (
    <>
      {view !== undefined ? <RejectedNotice view={view} controls={controls} /> : null}
      <ImportPanel controls={controls} />
      {latest !== undefined && view?.pending === undefined
        ? <button type="button" className="oss-link" data-os-optics-import-show-last="" onClick={() => { setReopened(true) }}>{controls.t('imp.showLast')}</button>
        : null}
    </>
  )
}

/**
 * Settings → "Import older OS Optics": the same import section on the runtime's own Settings menu. Opening a
 * continued conversation leaves Settings first.
 */
export function ImportSettingsSection({ controls, close }: { controls: OnboardingControls; close: () => void }): ReactNode {
  const scoped: OnboardingControls = {
    ...controls,
    openConversation: (sessionId) => { close(); return controls.openConversation(sessionId) },
    openPanel: (panel) => { close(); controls.openPanel(panel) },
  }
  return (
    <div className="oss-scope oss-settings" data-os-optics-import-settings="">
      <h2 className="oss-h2">{controls.t('imp.heading')}</h2>
      <ImportSection controls={scoped} />
    </div>
  )
}

/**
 * The import's row in the sidebar's More menu (the runtime's own menu, beside the workbench's panel row): it opens
 * the workbench's Start view on the import. A plain `menuitem` button, so it joins the menu's keyboard walk.
 */
export function ImportMenuRow({ onDismiss, label, open }: { onDismiss: () => void; label: () => string; open: () => void }): ReactNode {
  return (
    <button type="button" role="menuitem" className="oss-menu-row" data-os-optics-import-menu="" onClick={() => { onDismiss(); open() }}>
      <span className="oss-menu-icon" aria-hidden="true">
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
          <path d="M2 4.5h4l1.2 1.5H14v6.5H2z" />
          <path d="M8 7.5v3.5M6.3 9.4 8 11l1.7-1.6" />
        </svg>
      </span>
      <span className="oss-menu-label">{label()}</span>
    </button>
  )
}
