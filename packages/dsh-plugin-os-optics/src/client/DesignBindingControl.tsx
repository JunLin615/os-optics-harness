/**
 * The header's design control (state: `design-binding.ts`): the focused conversation's design by its title, and a
 * small menu with the user's own choices: continue another design of the workspace, start a new design, copy the
 * current design as a variant (a working copy), and browse every design in the Viewer (read-only).
 *
 * Unbound conversations show a quiet "No design yet" button and nothing else (no setup per turn); a runtime without
 * the design-binding route shows nothing. Titles only: design ids, branch names and paths are never shown.
 */
import { useEffect, useRef, useState, useSyncExternalStore, type FormEvent, type ReactNode } from 'react'
import { TITLE_MAX, otherDesigns, type DesignBindingControls, type DesignBindingView } from './design-binding.ts'
import { bindingErrorKey, type DesignBindingDict } from './design-binding-locales.ts'

export type DesignBindingT = (key: keyof DesignBindingDict) => string

type Panel = 'menu' | 'list' | 'new'

function useView(controls: DesignBindingControls): DesignBindingView {
  return useSyncExternalStore(controls.view.subscribe, controls.view.getSnapshot, controls.view.getSnapshot)
}

export function DesignBindingControl({ controls, t, open, setOpen, canBrowse }: {
  readonly controls: DesignBindingControls
  readonly t: DesignBindingT
  readonly open: boolean
  readonly setOpen: (open: boolean) => void
  /** The visible Viewer scopes by design (`design-scope`): "Browse all designs" is offered. */
  readonly canBrowse: boolean
}): ReactNode {
  const view = useView(controls)
  const [panel, setPanel] = useState<Panel>('menu')
  const [title, setTitle] = useState('')
  const [spec, setSpec] = useState('')
  const buttonRef = useRef<HTMLButtonElement | null>(null)
  const panelRef = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    if (!open) { setPanel('menu'); controls.dismiss() }
  }, [open, controls])
  useEffect(() => {
    if (open) panelRef.current?.querySelector<HTMLElement>('button, input')?.focus()
  }, [open, panel])
  if (view.state === 'hidden') return null
  const bound = view.binding
  // An unbound conversation gets the control only when the workspace has a design it could continue: no setup step,
  // and nothing in the header of a first conversation (the assistant registers its design at its first change).
  if (bound === undefined && otherDesigns(view.designs, undefined).length === 0) return null
  const name = view.design?.title ?? (bound === undefined ? undefined : t('binding.menu'))
  const label = name ?? t('binding.none')
  const variant = bound?.variant !== undefined
  const close = (): void => { setOpen(false); buttonRef.current?.focus() }
  const done = async (action: Promise<void>): Promise<void> => {
    await action
    const after = controls.view.getSnapshot()
    if (after.state === 'ready' && after.error === undefined) close()
  }
  const onCreate = (event: FormEvent): void => {
    event.preventDefault()
    if (title.trim() === '') return
    void done(controls.create(title, spec)).then(() => { setTitle(''); setSpec('') })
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
        data-os-optics-design-browsing={view.browsing ? 'true' : undefined}
        aria-haspopup="true"
        aria-expanded={open}
        aria-controls={open ? 'os-optics-design-menu' : undefined}
        aria-label={`${t('binding.menu')}: ${label}${variant ? ` (${t('binding.variant')})` : ''}`}
        title={bound === undefined ? t('binding.noneHint') : `${t('binding.currentHint')}: ${label}${view.design?.spec ? ` · ${view.design.spec}` : ''}`}
        onClick={() => { setOpen(!open) }}
      >
        <span className="osw-binding-name" data-os-optics-design-title="">{label}</span>
        {variant ? <span className="osw-binding-tag">{t('binding.variant')}</span> : null}
        {view.browsing ? <span className="osw-binding-tag" data-os-optics-design-browse-tag="">{t('binding.browse')}</span> : null}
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
              if (event.key !== 'Escape') return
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
                  {view.browsing
                    ? (
                      <>
                        <p className="osw-binding-note">{t('binding.browsing')}</p>
                        {item('back', t('binding.back'), t('binding.currentHint'), () => { controls.browse(false); close() })}
                      </>
                    )
                    : null}
                  {item('continue', t('binding.continue'), t('binding.continueHint'), () => { setPanel('list'); void controls.list() })}
                  {item('new', t('binding.new'), t('binding.newHint'), () => { setPanel('new') })}
                  {bound === undefined ? null : item('variant', t('binding.copy'), t('binding.copyHint'), () => { void done(controls.variant()) })}
                  {canBrowse && !view.browsing ? item('browse', t('binding.browse'), t('binding.browseHint'), () => { controls.browse(true); close() }) : null}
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
            {panel === 'new'
              ? (
                <form className="osw-binding-form" data-os-optics-design-form="" onSubmit={onCreate}>
                  <p className="osw-binding-note">{t('binding.newHint')}</p>
                  <label>
                    <span>{t('binding.title')}</span>
                    <input value={title} maxLength={TITLE_MAX} required data-os-optics-design-input="title" onChange={(e) => { setTitle(e.currentTarget.value) }} />
                  </label>
                  <label>
                    <span>{t('binding.spec')}</span>
                    <input value={spec} maxLength={300} data-os-optics-design-input="spec" onChange={(e) => { setSpec(e.currentTarget.value) }} />
                  </label>
                  <div className="osw-binding-actions">
                    <button type="submit" className="osw-reset" data-os-optics-design-create="" disabled={view.busy || title.trim() === ''}>{t('binding.create')}</button>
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
