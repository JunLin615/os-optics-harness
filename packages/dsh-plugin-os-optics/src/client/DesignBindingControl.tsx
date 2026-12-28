/**
 * The header's requirement control (state: `design-binding.ts`): the focused conversation's requirement by its name,
 * the solution it works on, and a small menu with the user's own choices: continue another requirement of the
 * workspace, start a new requirement, start another solution from the current one, correct the name and statement, and
 * browse every requirement in the Viewer (read-only).
 *
 * Unbound conversations show a quiet "Choose requirement" button and nothing else (no setup per turn); a runtime
 * without the binding route shows nothing. Names only: requirement ids and paths are never shown, except the project
 * folder that is not where it was. (The `data-*` hooks
 * keep the earlier word "design": they are identifiers, not text.)
 */
import { useEffect, useRef, useState, useSyncExternalStore, type FormEvent, type ReactNode } from 'react'
import { CHOICE_OFFERED, STATEMENT_MAX, TITLE_MAX, boundSolutionOf, otherDesigns, type DesignBindingControls, type DesignBindingView } from './design-binding.ts'
import { bindingErrorKey, type DesignBindingDict } from './design-binding-locales.ts'

export type DesignBindingT = (key: keyof DesignBindingDict) => string

type Panel = 'menu' | 'list' | 'new' | 'rename'

function useView(controls: DesignBindingControls): DesignBindingView {
  return useSyncExternalStore(controls.view.subscribe, controls.view.getSnapshot, controls.view.getSnapshot)
}

/**
 * The line over the chat about the focused conversation's requirement, always in view (the transcript's own marker is
 * folded with the turn's work by the compact transcript):
 *
 * - **the choice**: the conversation has no requirement and the assistant is refused every write until one is chosen.
 *   The person can settle it here: the most recently changed requirements by name (one click continues that one),
 *   "More" (the header menu's list) and "Start a new requirement" (one click). Shown while the choice is pending.
 * - **lost**: the project folder is not where it was (or another one is in its place). Shown until it is back.
 * - **a switch**: the conversation moved to another requirement or solution (the assistant's own switch, or the
 *   user's), shown until the user closes it or opens another conversation. When the runtime started the requirement
 *   itself because nobody chose (`unanswered`), the existing requirements are offered: "This belongs to ... instead".
 * @param onMore - opens the header's requirement menu at its list of requirements.
 */
export function RequirementSwitchLine({ controls, t, onMore }: {
  readonly controls: DesignBindingControls
  readonly t: DesignBindingT
  readonly onMore?: (() => void) | undefined
}): ReactNode {
  const view = useView(controls)
  if (view.state !== 'ready') return null
  const others = otherDesigns(view.designs, view.binding?.design)
  /** The requirements offered by name, each one click away, then "More". */
  const offers = (label: 'binding.choice.continue' | 'binding.switched.belongs', showName: boolean): ReactNode => (
    <>
      {others.slice(0, CHOICE_OFFERED).map((d, i) => {
        const full = t(label).replace('{name}', () => d.title)
        return (
          <button
            key={d.id}
            type="button"
            className="osw-reset osw-switch-option"
            data-os-optics-requirement-choice-option={i}
            disabled={view.busy}
            aria-label={full}
            title={d.spec === '' ? full : `${full} · ${d.spec}`}
            onClick={() => { void controls.continueWith(d.id) }}
          >
            {showName ? d.title : full}
          </button>
        )
      })}
      {others.length > CHOICE_OFFERED && onMore !== undefined
        ? <button type="button" className="osw-reset" data-os-optics-requirement-choice-more="" disabled={view.busy} onClick={onMore}>{t('binding.choice.more')}</button>
        : null}
    </>
  )
  const refusal = view.error === undefined ? null
    : <span className="osw-binding-error osw-switch-error" role="alert" data-os-optics-requirement-choice-error={view.error}>{t(bindingErrorKey(view.error))}</span>
  if (view.binding === undefined) {
    if (view.choice === undefined || others.length === 0) return null
    return (
      <div className="osw-switch" role="group" aria-label={t('binding.choice.ask')} data-os-optics-requirement-choice="">
        <span className="osw-switch-text" role="status" aria-live="polite">{t('binding.choice.ask')}</span>
        <span className="osw-switch-actions">
          {offers('binding.choice.continue', true)}
          <button type="button" className="osw-reset" data-os-optics-requirement-choice-new="" disabled={view.busy} onClick={() => { void controls.startNew() }}>
            {t('binding.choice.new')}
          </button>
        </span>
        {refusal}
      </div>
    )
  }
  if (view.lost === true) {
    return (
      <div className="osw-switch" role="status" aria-live="polite" data-os-optics-requirement-lost="">
        <span className="osw-switch-text">{t('binding.lost').replace('{folder}', () => view.binding!.workspace)}</span>
      </div>
    )
  }
  if (view.switched === undefined) return null
  const { kind, name, solution } = view.switched
  const text = t(kind === 'solution' ? 'binding.switched.solution' : kind === 'unanswered' ? 'binding.switched.unanswered' : 'binding.switched.requirement')
    .replace('{solution}', () => solution).replace('{name}', () => name)
  return (
    <div className="osw-switch" role="status" aria-live="polite" data-os-optics-requirement-switch={kind}>
      <span className="osw-switch-text" title={text}>{text}</span>
      <span className="osw-switch-actions">
        {kind === 'unanswered' ? offers('binding.switched.belongs', false) : null}
        <button type="button" className="osw-reset" data-os-optics-requirement-switch-close="" aria-label={t('binding.switched.close')} onClick={() => { controls.acknowledge() }}>
          {t('binding.switched.close')}
        </button>
      </span>
      {kind === 'unanswered' ? refusal : null}
    </div>
  )
}

export function DesignBindingControl({ controls, t, open, setOpen, canBrowse, viewerBrowsing, onBrowse, listRequest }: {
  readonly controls: DesignBindingControls
  readonly t: DesignBindingT
  readonly open: boolean
  readonly setOpen: (open: boolean) => void
  /** Counts the requests to show the menu's list of requirements (the line over the chat's "More"). */
  readonly listRequest?: number | undefined
  /** The visible Viewer scopes by requirement (`design-scope`): "Browse all requirements" is offered. */
  readonly canBrowse: boolean
  readonly viewerBrowsing: boolean | undefined
  readonly onBrowse: (on: boolean) => void
}): ReactNode {
  const view = useView(controls)
  const [panel, setPanel] = useState<Panel>('menu')
  const [title, setTitle] = useState('')
  const [spec, setSpec] = useState('')
  /** The requirement the name and statement form was opened for (the conversation may move on while it is open). */
  const [renaming, setRenaming] = useState<string | undefined>(undefined)
  const buttonRef = useRef<HTMLButtonElement | null>(null)
  const panelRef = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    if (!open) { setPanel('menu'); controls.dismiss() }
  }, [open, controls])
  // The menu belongs to the conversation it was opened in: another one closes it, so a form or a list never acts on a
  // conversation the user did not open it for.
  const root = view.state === 'ready' ? view.rootSessionId : undefined
  const shownRoot = useRef(root)
  useEffect(() => {
    if (root === undefined || root === shownRoot.current) return
    if (shownRoot.current !== undefined && open) setOpen(false)
    shownRoot.current = root
  }, [root, open, setOpen])
  useEffect(() => {
    if (listRequest === undefined || listRequest === 0) return
    setPanel('list')
    void controls.list()
  }, [listRequest, controls])
  // Focus goes into the panel, to a control that can take it (the list's rows are disabled while it loads), so the
  // keyboard reaches the panel however it was opened: from the header, or from the line over the chat ("More").
  useEffect(() => {
    if (open) panelRef.current?.querySelector<HTMLElement>('button:not(:disabled), input:not(:disabled)')?.focus()
  }, [open, panel])
  if (view.state === 'hidden') return null
  const browsing = viewerBrowsing ?? view.browsing
  const bound = view.binding
  // An unbound conversation gets the control only when the workspace has a requirement it could continue: no setup
  // step, and nothing in the header of a first conversation (its first change registers its requirement).
  if (bound === undefined && otherDesigns(view.designs, undefined).length === 0) return null
  const name = view.design?.title ?? (bound === undefined ? undefined : t('binding.menu'))
  const label = name ?? t('binding.none')
  const solution = boundSolutionOf(view)
  const solutionLabel = solution === undefined ? undefined : `${t('binding.solution')} ${solution}`
  const statement = view.design?.statement ?? view.design?.spec ?? ''
  const close = (): void => { setOpen(false); buttonRef.current?.focus() }
  /** Close after an action that was carried out; a refused one keeps the panel, with the reason. */
  const done = async (action: Promise<void>): Promise<boolean> => {
    await action
    const after = controls.view.getSnapshot()
    const carriedOut = after.state === 'ready' && after.error === undefined
    if (carriedOut) close()
    return carriedOut
  }
  const onCreate = (event: FormEvent): void => {
    event.preventDefault()
    if (title.trim() === '') return
    // A refusal (the assistant is still working, for one) keeps what was typed, to send again.
    void done(panel === 'rename' ? controls.rename(title, spec, renaming) : controls.create(title, spec))
      .then((carriedOut) => { if (carriedOut) { setTitle(''); setSpec('') } })
  }
  const others = otherDesigns(view.designs, bound?.design)
  const item = (key: string, text: string, hint: string, onClick: () => void, disabled = false): ReactNode => (
    <button type="button" className="osw-binding-item" data-os-optics-design-action={key} title={hint} disabled={disabled || view.busy} onClick={onClick}>
      <span className="osw-binding-item-text">{text}</span>
      <span className="osw-binding-item-hint">{hint}</span>
    </button>
  )
  return (
    <>
      <button
        type="button"
        ref={buttonRef}
        className="osw-hbtn osw-binding"
        data-os-optics-design-binding={bound === undefined ? 'unbound' : 'bound'}
        data-os-optics-design-browsing={browsing ? 'true' : undefined}
        aria-haspopup="true"
        aria-expanded={open}
        aria-controls={open ? 'os-optics-design-menu' : undefined}
        aria-label={`${t('binding.menu')}: ${label}${solutionLabel === undefined ? '' : ` (${solutionLabel})`}`}
        title={bound === undefined ? t('binding.noneHint')
          : `${t('binding.currentHint')}: ${label}${solutionLabel === undefined ? '' : ` · ${solutionLabel}`}${view.design?.spec ? ` · ${view.design.spec}` : ''}`}
        onClick={() => { setOpen(!open) }}
      >
        <span className="osw-binding-name" data-os-optics-design-title="">{label}</span>
        {solutionLabel === undefined ? null : <span className="osw-binding-tag" data-os-optics-design-solution={solution}>{solutionLabel}</span>}
        {browsing ? <span className="osw-binding-tag" data-os-optics-design-browse-tag="">{t('binding.browse')}</span> : null}
      </button>
      {open
        ? (
          <div
            className="osw-binding-panel"
            id="os-optics-design-menu"
            ref={panelRef}
            role="group"
            aria-label={t('binding.menu')}
            data-os-optics-design-menu={panel}
            onKeyDown={(event) => {
              // Escape while an input method composes ends the composition only.
              if (event.key !== 'Escape' || event.nativeEvent.isComposing) return
              event.preventDefault()
              event.stopPropagation()
              if (panel === 'menu') close()
              else setPanel('menu')
            }}
          >
            {view.error !== undefined
              ? <p className="osw-binding-error" role="alert" data-os-optics-design-error={view.error}>{t(bindingErrorKey(view.error))}</p>
              : null}
            {panel === 'menu'
              ? (
                <>
                  {browsing
                    ? (
                      <>
                        <p className="osw-binding-note">{t('binding.browsing')}</p>
                        {item('back', t('binding.back'), t('binding.currentHint'), () => { onBrowse(false); close() })}
                      </>
                    )
                    : null}
                  {item('continue', t('binding.continue'), t('binding.continueHint'), () => { setPanel('list'); void controls.list() })}
                  {item('new', t('binding.new'), t('binding.newHint'), () => {
                    // A name and statement typed for a new requirement stay until it is created, also when the menu closed.
                    if (renaming !== undefined) { setTitle(''); setSpec(''); setRenaming(undefined) }
                    setPanel('new')
                  })}
                  {bound === undefined ? null : item('solution', t('binding.copy'), t('binding.copyHint'), () => { void done(controls.solution()) })}
                  {bound === undefined || view.design === undefined
                    ? null
                    : item('rename', t('binding.rename'), t('binding.renameHint'), () => { setTitle(view.design?.title ?? ''); setSpec(statement); setRenaming(bound.design); setPanel('rename') })}
                  {canBrowse && !browsing ? item('browse', t('binding.browse'), t('binding.browseHint'), () => { onBrowse(true); close() }) : null}
                </>
              )
              : null}
            {panel === 'list'
              ? (
                <>
                  <p className="osw-binding-note">{t('binding.continueHint')}</p>
                  {view.designs === undefined && view.busy ? <p className="osw-binding-note" role="status">{t('binding.loading')}</p> : null}
                  {view.designs !== undefined && others.length === 0 ? <p className="osw-binding-note" data-os-optics-design-empty="">{t('binding.empty')}</p> : null}
                  <ul className="osw-binding-list">
                    {others.map((d, i) => (
                      <li key={d.id}>
                        <button
                          type="button"
                          className="osw-binding-item"
                          data-os-optics-design-option={i}
                          disabled={view.busy}
                          title={d.spec === '' ? d.title : `${d.title} · ${d.spec}`}
                          onClick={() => { void done(controls.continueWith(d.id)) }}
                        >
                          <span className="osw-binding-item-text">{d.title}</span>
                          {d.spec === '' && d.status !== 'active' && d.status !== 'delivered'
                            ? null
                            : (
                              <span className="osw-binding-item-hint">
                                {[d.status === 'active' ? t('binding.status.active') : d.status === 'delivered' ? t('binding.status.delivered') : '', d.spec].filter(x => x !== '').join(' · ')}
                              </span>
                            )}
                        </button>
                      </li>
                    ))}
                  </ul>
                  <button type="button" className="osw-reset" data-os-optics-design-cancel="" onClick={() => { setPanel('menu') }}>{t('binding.cancel')}</button>
                </>
              )
              : null}
            {panel === 'new' || panel === 'rename'
              ? (
                <form className="osw-binding-form" data-os-optics-design-form={panel} onSubmit={onCreate}>
                  <p className="osw-binding-note">{t(panel === 'rename' ? 'binding.renameHint' : 'binding.newHint')}</p>
                  <label>
                    <span>{t('binding.title')}</span>
                    <input value={title} maxLength={TITLE_MAX} required data-os-optics-design-input="title" onChange={(e) => { setTitle(e.currentTarget.value) }} />
                  </label>
                  <label>
                    <span>{t('binding.spec')}</span>
                    <textarea value={spec} maxLength={STATEMENT_MAX} rows={panel === 'rename' ? 5 : 3} data-os-optics-design-input="spec" onChange={(e) => { setSpec(e.currentTarget.value) }} />
                  </label>
                  <div className="osw-binding-actions">
                    <button type="submit" className="osw-reset" data-os-optics-design-create="" disabled={view.busy || title.trim() === ''}>
                      {t(panel === 'rename' ? 'binding.save' : 'binding.create')}
                    </button>
                    <button type="button" className="osw-reset" data-os-optics-design-cancel="" onClick={() => { setPanel('menu') }}>{t('binding.cancel')}</button>
                  </div>
                </form>
              )
              : null}
          </div>
        )
        : null}
    </>
  )
}
