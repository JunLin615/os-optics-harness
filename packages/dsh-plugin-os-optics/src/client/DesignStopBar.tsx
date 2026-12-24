/**
 * The "Stop all work in this conversation" bar of the focused conversation (state: `design-stop.ts`).
 *
 * - `banner`: in the chat card, right under its header (docked, floating, Chat Only): "N helpers are still working"
 *   (or "The lead and N helpers are working") with **Stop all work in this conversation**; without working helpers, "1 command
 *   is still running in the background" while the shell tool has moved one there at its time limit; after a stop, "All work in
 *   this conversation stopped: N helpers stopped. Send a message to continue.", and how many background jobs still run.
 *   It is a polite live region, so a screen reader hears it appear.
 * - `pill`: the minimized pill's compact **Stop all** (its accessible name starts with that label and names the whole scope).
 *
 * Nothing else shows it: for a lead that works alone the runtime's one-click Stop stays the only control then.
 */
import { useSyncExternalStore, type ReactNode } from 'react'
import { designStopText, plural, type DesignStopControls, type DesignStopT, type DesignStopView } from './design-stop.ts'

function useView(controls: DesignStopControls): DesignStopView {
  return useSyncExternalStore(controls.view.subscribe, controls.view.getSnapshot, controls.view.getSnapshot)
}

function StopIcon(): ReactNode {
  return (
    <svg className="osw-hicon" width={14} height={14} viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <rect x="3.5" y="3.5" width="9" height="9" rx="1.6" fill="currentColor" />
    </svg>
  )
}

export function DesignStopBar({ controls, t, variant }: {
  readonly controls: DesignStopControls
  readonly t: DesignStopT
  readonly variant: 'banner' | 'pill'
}): ReactNode {
  const view = useView(controls)
  if (view.state === 'hidden') return null
  const text = designStopText(view, t)
  const names = view.state === 'working' && view.names.length > 0 ? ` (${view.names.join(', ')})` : ''
  const button = view.state === 'working'
    ? (
      <button
        type="button"
        className="osw-stopall"
        data-os-optics-stop-design=""
        aria-busy={view.busy}
        disabled={view.busy}
        aria-label={view.busy ? t('stop.stopping') : t(variant === 'pill' ? 'stop.wholePill' : 'stop.whole')}
        title={t('stop.wholeHint')}
        onClick={() => { void controls.stop() }}
      >
        <StopIcon />
        <span>{view.busy ? t('stop.stopping') : variant === 'pill' ? t('stop.wholeShort') : t('stop.whole')}</span>
      </button>
    )
    : null
  if (variant === 'pill') {
    return view.state === 'working'
      ? <span className="osw-stopall-pill" data-os-optics-design-stop-pill={view.state} title={`${text}${names}`}>{button}</span>
      : null
  }
  const note = view.state === 'working'
    ? (view.error ? t('stop.failed') : view.notStopped > 0 ? plural(t, 'stop.notStopped', view.notStopped) : undefined)
    : view.backgroundJobs === undefined ? undefined : plural(t, 'stop.background', view.backgroundJobs)
  return (
    <div
      className="osw-stopbar"
      role="status"
      aria-live="polite"
      aria-label={t('stop.region')}
      data-os-optics-design-stop={view.state}
      data-active-helpers={view.state === 'working' ? view.activeCount : 0}
    >
      <span className="osw-dot" aria-hidden="true" />
      <span className="osw-stopbar-text" title={`${text}${names}`}>
        {text}
        {note === undefined ? null : <span className="osw-stopbar-note" data-os-optics-design-stop-note="">{` ${note}`}</span>}
      </span>
      {button}
    </div>
  )
}
