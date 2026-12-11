/**
 * OS Optics workbench React surface: the root `main` panel, its
 * session-maybe child holding the Viewer iframe and the one embedded
 * Conversation occurrence, and the sidebar icon.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { CSSProperties, PointerEvent as ReactPointerEvent, KeyboardEvent as ReactKeyboardEvent, ReactNode } from 'react'
import type { PropsRenderFactories, PropsRenderSlots, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import { clampDockWidth, clampFloat, type ChatMode, type FloatRect, type WorkbenchLayoutState } from './layout.ts'
import type { ViewerConnection, ViewerSnapshot } from './viewer-connection.ts'
import { computeInsets, type Box } from './viewer-protocol.ts'
import type { Observable } from './observable.ts'
import type { WorkbenchDict } from './locales.ts'

/** Slot key of the session-maybe child declared by the workbench `main` entry. */
export const SESSION_SLOT = 'osOptics.workbench.session'

/** Run status shown in the chat header and the minimized pill. */
export type RunStatus = 'no-session' | 'ready' | 'running' | 'needs-input' | 'finished' | 'failed'

/** Translate function over the workbench dictionary. */
export type WorkbenchT = (key: keyof WorkbenchDict) => string

/** Plain callbacks and sources the apply world hands to the surface. */
export interface WorkbenchControls {
  readonly layout: Observable<WorkbenchLayoutState>
  readonly scheme: Observable<'light' | 'dark'>
  setMode(mode: ChatMode): void
  setDockWidth(width: number): void
  setFloat(rect: FloatRect): void
  createViewer(sessionId: string | undefined): ViewerConnection
  publishViewer(connection: ViewerConnection | undefined, sessionId: string | undefined): void
  noteRunStatus(sessionId: string | undefined, status: RunStatus): void
  readonly t: WorkbenchT
}

/** Owner props the panel passes to its session child. */
export interface WorkbenchSessionOwnerProps {
  /** Marker field: the child derives everything from standard props and its inject face. */
  readonly children?: never
}

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface SlotMap {
    /** OS Optics workbench body bound to the current main Session (or none). */
    'osOptics.workbench.session': { kind: 'single'; scope: 'session-maybe'; owner: WorkbenchSessionOwnerProps }
  }
}

function useObservable<T>(source: Observable<T>): T {
  return useSyncExternalStore(source.subscribe, source.getSnapshot, source.getSnapshot)
}

/** OS Optics mark: a biconvex lens on an optical axis. */
export function OsOpticsMark({ size }: { size: number }): ReactNode {
  return (
    <svg width={size} height={size} viewBox="0 0 36 36" aria-hidden="true" focusable="false">
      <path d="M18 3c5 4 7.5 9 7.5 15S23 29 18 33c-5-4-7.5-9-7.5-15S13 7 18 3z" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinejoin="round" />
      <path d="M2 18h32" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
      <circle cx="18" cy="18" r="2.6" fill="currentColor" />
    </svg>
  )
}

/** Sidebar panel icon (the sidebar owns the button and its label). */
export function WorkbenchPanelIcon({ size }: PropsRuntime<'sidebar.panellist'>): ReactNode {
  return <OsOpticsMark size={size} />
}

/** Root `main` occupant: renders the session child, which inherits the current main Session. */
export function WorkbenchPanel({ renderSlot }: PropsRuntime<'main'> & PropsRenderSlots<'osOptics.workbench.session'>): ReactNode {
  return renderSlot(SESSION_SLOT, {})
}

type SurfaceProps = PropsRuntime<'osOptics.workbench.session'> & PropsRenderFactories & { readonly controls: WorkbenchControls }

function boxOf(element: Element | null): Box | undefined {
  if (element === null) return undefined
  const r = element.getBoundingClientRect()
  if (r.width === 0 && r.height === 0) return undefined
  return { left: r.left, top: r.top, right: r.right, bottom: r.bottom }
}

/** The workbench body: header, Viewer frame and the single conversation occurrence. */
export function WorkbenchSurface(props: SurfaceProps): ReactNode {
  const { sessionId, useSession, useConversation, useSessions, useSessionStatus, renderFactorySlot, controls } = props
  const { t } = controls
  const layout = useObservable(controls.layout)
  const scheme = useObservable(controls.scheme)

  // ---- Conversation phase (mirrors the shipped main/embedded hosts) ----
  const session = useSession(s => s)
  const conversation = useConversation(s => s)
  const summaryBlank = useSessions(s => (sessionId === undefined ? undefined : s.byId[sessionId]?.blank))
  const pending = useSessionStatus(s => (sessionId === undefined ? undefined : s.get(sessionId)?.pendingInteraction))
  const shell = session === undefined || conversation === undefined
    ? 'blank'
    : conversation.activeTargets.size > 0 || (!session.blank && !session.awaitingFirstTurn) || session.running
      ? 'active'
      : session.promptAttempted ? 'engaging' : 'blank'
  const settling = sessionId !== undefined && shell === 'blank' && session?.openState === 'loading' && summaryBlank !== true
  // The workbench shows the transcript and composer directly; the centered
  // hero (with its product artwork) is only needed to pick a workspace.
  const hero = sessionId === undefined
  const phase = settling ? 'settling' : hero ? 'hero' : 'active'

  const status: RunStatus = sessionId === undefined
    ? 'no-session'
    : pending !== undefined
      ? 'needs-input'
      : session?.running === true
        ? 'running'
        : session?.lastAgentError != null
          ? 'failed'
          : session !== undefined && !session.blank && !session.awaitingFirstTurn ? 'finished' : 'ready'
  useEffect(() => { controls.noteRunStatus(sessionId, status) }, [controls, sessionId, status])

  // ---- Viewer connection (one per bound Session/workspace) ----
  const [connection, setConnection] = useState<ViewerConnection | undefined>(undefined)
  useEffect(() => {
    const created = controls.createViewer(sessionId)
    setConnection(created)
    controls.publishViewer(created, sessionId)
    const onMessage = (event: MessageEvent): void => { created.handleMessage(event) }
    window.addEventListener('message', onMessage)
    created.start()
    return () => {
      window.removeEventListener('message', onMessage)
      created.dispose()
      controls.publishViewer(undefined, sessionId)
    }
  }, [controls, sessionId])

  // ---- Geometry ----
  const stageRef = useRef<HTMLDivElement | null>(null)
  const chatRef = useRef<HTMLElement | null>(null)
  const viewerRef = useRef<HTMLDivElement | null>(null)
  const [stage, setStage] = useState<{ width: number; height: number } | undefined>(undefined)
  useLayoutEffect(() => {
    const el = stageRef.current
    if (el === null) return
    const measure = (): void => {
      const r = el.getBoundingClientRect()
      setStage(prev => (prev !== undefined && prev.width === r.width && prev.height === r.height ? prev : { width: r.width, height: r.height }))
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => { observer.disconnect() }
  }, [])
  const dockWidth = clampDockWidth(layout.dockWidth, stage?.width)
  const float = clampFloat(layout.float, stage)

  const style = {
    '--osw-dock-width': `${dockWidth}px`,
    '--osw-float-x': `${float.x}px`,
    '--osw-float-y': `${float.y}px`,
    '--osw-float-w': `${float.width}px`,
    '--osw-float-h': `${float.height}px`,
  } as CSSProperties

  // ---- Dock separator drag / keyboard ----
  const onSeparatorPointerDown = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return
    const target = event.currentTarget
    target.setPointerCapture(event.pointerId)
    const startX = event.clientX
    const startWidth = dockWidth
    const move = (e: PointerEvent): void => { controls.setDockWidth(clampDockWidth(startWidth + e.clientX - startX, stageRef.current?.getBoundingClientRect().width)) }
    const up = (): void => {
      target.removeEventListener('pointermove', move)
      target.removeEventListener('pointerup', up)
      target.removeEventListener('pointercancel', up)
    }
    target.addEventListener('pointermove', move)
    target.addEventListener('pointerup', up)
    target.addEventListener('pointercancel', up)
    event.preventDefault()
  }, [controls, dockWidth])
  const onSeparatorKey = useCallback((event: ReactKeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? 64 : 16
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      controls.setDockWidth(clampDockWidth(dockWidth + (event.key === 'ArrowRight' ? step : -step), stage?.width))
      event.preventDefault()
    }
  }, [controls, dockWidth, stage])

  // ---- Floating card move / resize ----
  const startFloatGesture = useCallback((event: ReactPointerEvent<HTMLElement>, kind: 'move' | 'resize') => {
    if (event.button !== 0 || layout.mode !== 'floating') return
    if (kind === 'move' && (event.target as Element).closest('button') !== null) return
    const target = event.currentTarget
    target.setPointerCapture(event.pointerId)
    const start = { x: event.clientX, y: event.clientY, rect: float }
    const move = (e: PointerEvent): void => {
      const dx = e.clientX - start.x
      const dy = e.clientY - start.y
      const next: FloatRect = kind === 'move'
        ? { ...start.rect, x: start.rect.x + dx, y: start.rect.y + dy }
        : { ...start.rect, width: start.rect.width + dx, height: start.rect.height + dy }
      const r = stageRef.current?.getBoundingClientRect()
      controls.setFloat(clampFloat(next, r === undefined ? undefined : { width: r.width, height: r.height }))
    }
    const up = (): void => {
      target.removeEventListener('pointermove', move)
      target.removeEventListener('pointerup', up)
      target.removeEventListener('pointercancel', up)
    }
    target.addEventListener('pointermove', move)
    target.addEventListener('pointerup', up)
    target.addEventListener('pointercancel', up)
    event.preventDefault()
  }, [controls, float, layout.mode])

  // ---- Viewer bridge: theme and insets ----
  const viewer = connection === undefined ? undefined : <ViewerFrame connection={connection} t={t} viewerRef={viewerRef} />
  const viewerSnapshot = useOptionalObservable(connection?.snapshot)
  const connected = viewerSnapshot?.state === 'connected'
  useEffect(() => {
    if (connected) connection?.post({ type: 'os-optics.theme', scheme })
  }, [connected, connection, scheme, viewerSnapshot?.frameKey])
  const lastInsets = useRef('')
  useEffect(() => {
    lastInsets.current = ''
  }, [viewerSnapshot?.frameKey])
  useLayoutEffect(() => {
    if (!connected || connection === undefined) return
    const frame = boxOf(viewerRef.current)
    if (frame === undefined) return
    const chat = layout.mode === 'docked' ? undefined : boxOf(chatRef.current)
    const insets = computeInsets(layout.mode, frame, chat)
    const key = JSON.stringify(insets)
    if (key === lastInsets.current) return
    lastInsets.current = key
    connection.post({ type: 'os-optics.insets', ...insets })
  })

  const viewerState = viewerSnapshot?.state ?? (sessionId === undefined ? 'no-session' : 'no-endpoint')
  const restoreMode = layout.expandedMode
  return (
    <div
      className="osw-root"
      data-os-optics-workbench=""
      data-presentation={layout.mode}
      data-layout-source={layout.source}
      data-layout-revision={layout.revision}
      data-session-id={sessionId ?? ''}
      style={style}
    >
      <header className="osw-header" data-os-optics-header="">
        <div className="osw-brand" data-os-optics-brand="">
          <OsOpticsMark size={22} />
          <span className="osw-brand-name">{t('product.name')}</span>
          <span className="osw-brand-sub">{t('product.workbench')}</span>
        </div>
        <span className="osw-spacer" />
        {viewerSnapshot?.selection != null
          ? <span className="osw-selection" data-os-optics-selection={viewerSnapshot.selection}>{`${t('viewer.selection')}: ${viewerSnapshot.selection}`}</span>
          : null}
        <span className="osw-badge" role="status" data-os-optics-viewer-badge={viewerState}>
          <span className="osw-dot" />
          {t(`viewer.state.${viewerState}` as keyof WorkbenchDict)}
        </span>
        <div className="osw-modes" role="group" aria-label={t('mode.group')} data-os-optics-modes="">
          {(['docked', 'floating', 'minimized'] as const).map(mode => (
            <button
              key={mode}
              type="button"
              aria-pressed={layout.mode === mode}
              data-os-optics-mode-button={mode}
              onClick={() => { controls.setMode(mode) }}
            >
              {t(`mode.${mode}`)}
            </button>
          ))}
        </div>
      </header>
      <div className="osw-stage" ref={stageRef} data-os-optics-stage="">
        <aside className="osw-chat" ref={chatRef} data-os-optics-chat="" data-presentation={layout.mode} aria-label={t('chat.title')}>
          <div className="osw-chat-header" data-os-optics-chat-header="" onPointerDown={e => { startFloatGesture(e, 'move') }} title={layout.mode === 'floating' ? t('mode.move') : undefined}>
            <span className="osw-chat-title">{t('chat.title')}</span>
            <span className="osw-spacer" />
            <span className="osw-badge" role="status" aria-live="polite" data-os-optics-run-status={status}>
              <span className="osw-dot" />
              {t(`status.${status}`)}
            </span>
          </div>
          <div className="osw-pill" data-os-optics-pill="" data-os-optics-run-status={status} role="status" aria-live="polite">
            <OsOpticsMark size={16} />
            <span className="osw-dot" />
            <span>{`${t('product.name')} · ${t(`status.${status}`)}`}</span>
            <button type="button" data-os-optics-restore="" onClick={() => { controls.setMode(restoreMode) }}>{t('mode.restore')}</button>
          </div>
          <div className="osw-chat-body" data-os-optics-chat-body="">
            {renderFactorySlot('conversation.content', { variant: 'embedded', phase, hero })}
          </div>
          <div className="osw-corner" data-os-optics-resize="corner" title={t('mode.resizeCard')} onPointerDown={e => { startFloatGesture(e, 'resize') }} />
        </aside>
        <div
          className="osw-separator"
          role="separator"
          tabIndex={0}
          aria-orientation="vertical"
          aria-label={t('mode.resize')}
          aria-valuenow={dockWidth}
          data-os-optics-resize="dock"
          onPointerDown={onSeparatorPointerDown}
          onKeyDown={onSeparatorKey}
        />
        {viewer ?? <div className="osw-viewer" ref={viewerRef} data-os-optics-viewer-state={viewerState} />}
      </div>
    </div>
  )
}

function useOptionalObservable<T>(source: Observable<T> | undefined): T | undefined {
  const subscribe = useCallback((listener: () => void) => (source === undefined ? () => {} : source.subscribe(listener)), [source])
  const get = useCallback(() => source?.getSnapshot(), [source])
  return useSyncExternalStore(subscribe, get, get)
}

const OVERLAY_TEXT: Record<ViewerSnapshot['state'], keyof WorkbenchDict> = {
  'no-session': 'viewer.no-session',
  'no-endpoint': 'viewer.no-endpoint',
  'refused': 'viewer.refused',
  'connecting': 'viewer.connecting',
  'connected': 'viewer.connected',
  'disconnected': 'viewer.disconnected',
}

/** The same-page loopback iframe plus its state overlay. */
function ViewerFrame({ connection, t, viewerRef }: {
  connection: ViewerConnection
  t: WorkbenchT
  viewerRef: { current: HTMLDivElement | null }
}): ReactNode {
  const snapshot = useObservable(connection.snapshot)
  const { state, endpoint, frameKey } = snapshot
  const attach = useCallback((element: HTMLIFrameElement | null) => {
    connection.attachFrame(element?.contentWindow ?? null)
  }, [connection])
  const overlay = state === 'connected'
    ? undefined
    : state === 'refused'
      ? `${t('viewer.refused')}: ${snapshot.refusal?.reason ?? ''}`
      : t(OVERLAY_TEXT[state])
  return (
    <div
      className="osw-viewer"
      ref={viewerRef}
      data-os-optics-viewer-state={state}
      data-os-optics-viewer-origin={endpoint?.origin ?? ''}
      data-os-optics-frame-key={frameKey}
    >
      {endpoint !== undefined
        ? (
          <iframe
            key={`${frameKey}:${endpoint.url}`}
            ref={attach}
            src={endpoint.url}
            title={t('viewer.title')}
            name="os-optics-viewer"
            data-os-optics-viewer-frame=""
            // Own origin (needed for the origin check) and scripts only: no
            // popups, no top navigation, no forms, no modals.
            sandbox="allow-scripts allow-same-origin"
            referrerPolicy="no-referrer"
            allow=""
          />
        )
        : null}
      <div className="osw-viewer-overlay" data-os-optics-viewer-overlay={state} hidden={overlay === undefined} aria-live="polite">
        {overlay}
      </div>
    </div>
  )
}
