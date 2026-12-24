/**
 * OS Optics workbench React surface.
 *
 * - The root `main` occupant is the Conversation seat (the reserved
 *   `conversation` key, shadowing the runtime's conversation panel; see
 *   `workbench-seat.ts`), so every host navigation that shows a Session shows
 *   it. It owns the window-level chrome: header, view switch (in every view),
 *   presentation controls, chat card geometry, run status and the Viewer
 *   iframe pool. It never remounts when the focused Session changes, so
 *   cached Viewers keep their documents (and WebGL state); only a global page
 *   (Plugins, Schedules) replaces it, and it mounts again when a Session is
 *   picked. A view chosen while no Session is bound (no workspace) is kept in
 *   component state only.
 * - Its session-maybe child follows the host's focused main Session and holds
 *   only the one embedded Conversation occurrence; it reports the focused
 *   Session and its run status up to the panel.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { CSSProperties, PointerEvent as ReactPointerEvent, KeyboardEvent as ReactKeyboardEvent, ReactNode } from 'react'
import type { PropsRenderFactories, PropsRenderSlots, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type { WorkspaceSelectedHandler } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import { clampDockWidth, clampFloat, DOCK_MIN_WIDTH, FLOAT_MIN_WIDTH, floatMaxWidth, resizeFloatByKey, type ChatMode, type FloatRect, type WorkbenchLayoutState } from './layout.ts'
import { frameDisplayable, VIEWER_POOL_CAPACITY, ViewerPool, type FocusTarget, type PoolEntry, type PoolSnapshot, type ViewerState } from './viewer-pool.ts'
import { BRIDGE_VERSION } from './viewer-auth.ts'
import { computeInsets, DESIGN_SCOPE_CAPABILITY, LINEAGE_MAX, liveConversation, rewindLineage, SCOPE_CAPABILITY, selectionLabel, type Box, type ViewerLocale } from './viewer-protocol.ts'
import type { LayoutFollowState } from './layout-events.ts'
import { boundaryDocument, FRAME_SANDBOX, mountViewer } from './viewer-frame.ts'
import type { Observable } from './observable.ts'
import { trackRefusal, viewerPane, viewerRestarting, VIEWER_RESTART_GRACE_MS, type RefusalTrack, type WorkbenchDict } from './locales.ts'
import { DESIGN_MODES, type DesignMode, type DesignModeView } from './design-mode.ts'
import type { OnboardingControls } from './onboarding-controller.ts'
import { EXAMPLES_CAPABILITY, startVisible } from './onboarding.ts'
import { StartView } from './StartView.tsx'
import { OS_OPTICS_MARK_PATHS, OS_OPTICS_MARK_VIEWBOX } from './mark.ts'
import {
  acceptsLayout, declinedLayout, layoutMessage, layoutStorage, readViewerLayout, VIEWER_LAYOUT_STORAGE_KEY, viewShowsViewer, WORKBENCH_VIEWS,
  writeViewerLayout, type PostedLayout, type WorkbenchView,
} from './viewer-layout.ts'
import { samePath, workspaceTitleOf, type WorkspaceTitles } from './brand-logic.ts'
import type { ProductState } from './product-client.ts'
import { aboutView, type AboutFact } from './about.ts'
import { HIDDEN as DESIGN_STOP_HIDDEN, type DesignActivity, type DesignStopControls, type DesignStopView } from './design-stop.ts'
import { boundDesignOf, HIDDEN as DESIGN_BINDING_HIDDEN, teamActivityText, viewerScopeOf, type DesignBindingControls, type DesignBindingView } from './design-binding.ts'
import { DesignBindingControl, RequirementSwitchLine } from './DesignBindingControl.tsx'
import { DesignStopBar } from './DesignStopBar.tsx'
import { MemoryNotice } from './MemoryNotice.tsx'
import type { MemoryNoticeControls } from './memory-notice.ts'
import type { ProjectViewerStatus, WorkspaceViewerLease } from './workspace-viewer-client.ts'
import { PROJECT_SLOW_MS, projectViewerPane } from './project-viewer-pane.ts'
import { conversationRunStatus, sessionRunStatus, type RunStatus } from './run-status.ts'
import { RUN_OUTCOME_KEY, type RunOutcome } from '../run-outcome.ts'

/** Slot key of the session-maybe child declared by the workbench `main` entry. */
export const SESSION_SLOT = 'osOptics.workbench.session'

/** Translate function over the workbench dictionary. */
export type WorkbenchT = (key: keyof WorkbenchDict) => string

/** The focused Session as reported by the session child. */
export interface FocusReport {
  readonly target: FocusTarget | undefined
  readonly status: RunStatus
}

/** Plain callbacks and sources the apply world hands to the panel and its child. */
export interface WorkbenchControls {
  readonly layout: Observable<WorkbenchLayoutState>
  readonly scheme: Observable<'light' | 'dark'>
  /** The host locale, mapped to the Viewer's (`os-optics.locale`). */
  readonly locale: Observable<ViewerLocale>
  readonly focus: Observable<FocusReport>
  /** `ui.layout` follower state: pin, the followed event and its reason. */
  readonly layoutFollow: Observable<LayoutFollowState>
  /** The user's design mode (autonomous or user-directed), saved on the Host. */
  readonly designMode: Observable<DesignModeView>
  setDesignMode(mode: DesignMode): void
  /** Manual mode change (pins the presentation). */
  setMode(mode: ChatMode): void
  /** Unpin and follow the agent's newest fresh layout event. */
  followAgent(): void
  /** Back to the default docked layout (pins the presentation, like a manual mode change). */
  resetLayout(): void
  setDockWidth(width: number): void
  setFloat(rect: FloatRect): void
  /** Called by the session child whenever the focused Session, its context or its status changes. */
  reportFocus(report: FocusReport): void
  /**
   * A Workspace picked in the embedded Conversation's Hero: open its blank Session as the main Session, which
   * the workbench shows, moving the draft with `adopt` (the host's own `uiWorkspace` navigation).
   */
  openWorkspace: WorkspaceSelectedHandler
  createPool(): ViewerPool
  publishPool(pool: ViewerPool | undefined): void
  /** A lease on the focused project's own Viewer, served by the OS Optics launcher (contract C10); one per pool. */
  createViewerLease?(): WorkspaceViewerLease
  publishViewerLease?(lease: WorkspaceViewerLease | undefined): void
  readonly t: WorkbenchT
  /** Plugin package version. */
  readonly version: string
  /** The redacted plain-text diagnostics summary (About panel). */
  diagnostics(): string
  /** The Start view: route readiness, Test connection, drafts and the example. */
  readonly onboarding: OnboardingControls
  /** Workspace display titles by folder (`registerBrand`); without them the header shows the folder's name. */
  readonly workspaceTitles?: Observable<WorkspaceTitles>
  /** The product identity from the plugin Host (`registerBrand`), shown in About. */
  readonly product?: Observable<ProductState>
  /** "Stop all work in this conversation" for the focused conversation's helpers (`design-stop.ts`,
   * `DesignStopBar.tsx`). */
  readonly designStop?: DesignStopControls
  /** The focused conversation's requirement in the header (`design-binding.ts`, `DesignBindingControl.tsx`). */
  readonly designBinding?: DesignBindingControls
  /** The low-memory notice (`memory-notice.ts`, `MemoryNotice.tsx`). */
  readonly memory?: MemoryNoticeControls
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

const NO_TITLES: Observable<WorkspaceTitles | undefined> = { getSnapshot: () => undefined, subscribe: () => () => undefined }
const NO_PRODUCT: Observable<ProductState | undefined> = { getSnapshot: () => undefined, subscribe: () => () => undefined }
/** What the header and About read while Chat Only has no Viewer pool. */
const NO_VIEWER_SNAPSHOT: PoolSnapshot = {
  focus: undefined, generation: 0, contextId: undefined, state: 'no-session', refusal: undefined, visibleUrl: undefined, entries: [],
  capacity: VIEWER_POOL_CAPACITY, selection: undefined, selectionDetail: undefined, accepted: 0, rejected: {}, savesNotMade: 0,
  lastRead: undefined, staleReads: 0, evictions: [], boundaryBlocks: [], history: [],
}
const NO_VIEWER: Observable<PoolSnapshot> = { getSnapshot: () => NO_VIEWER_SNAPSHOT, subscribe: () => () => undefined }
const NO_DESIGN_STOP: Observable<DesignStopView> = { getSnapshot: () => DESIGN_STOP_HIDDEN, subscribe: () => () => undefined }
const NO_PROJECT_VIEWER: Observable<ProjectViewerStatus | undefined> = { getSnapshot: () => undefined, subscribe: () => () => undefined }
const NO_BINDING: Observable<DesignBindingView> = { getSnapshot: () => DESIGN_BINDING_HIDDEN, subscribe: () => () => undefined }
const NO_ACTIVITY: Observable<DesignActivity | undefined> = { getSnapshot: () => undefined, subscribe: () => () => undefined }

/** 16-px line icons for the header's compact controls (the text label stays the accessible name). */
const ICON_PATHS = {
  docked: <><rect x="2" y="3" width="12" height="10" rx="2" /><path d="M6.5 3v10" /></>,
  floating: <><rect x="2" y="3" width="12" height="10" rx="2" /><rect x="7.5" y="7" width="4.5" height="4" rx="1" /></>,
  minimized: <><rect x="2" y="3" width="12" height="10" rx="2" /><path d="M4.5 10.8h4" strokeWidth="1.8" /></>,
  reset: <><path d="M3.6 8.2a4.6 4.6 0 1 0 1.4-3.4" /><path d="M3.4 2.8v2.6H6" /></>,
  about: <><circle cx="8" cy="8" r="6" /><path d="M8 7.3v3.7" /><circle cx="8" cy="5.1" r=".55" fill="currentColor" stroke="none" /></>,
  presentation: <><rect x="2" y="2.8" width="12" height="8.6" rx="1.6" /><path d="M8 11.4V14M5.6 14h4.8" /><path d="M6.9 5.4v3.6l2.9-1.8z" fill="currentColor" stroke="none" /></>,
  workspace: <><rect x="2" y="3" width="12" height="10" rx="2" /><path d="M2 6.2h12M6.2 6.2V13" /></>,
  chat: <><path d="M3 4.2A1.7 1.7 0 0 1 4.7 2.5h6.6A1.7 1.7 0 0 1 13 4.2v4.6a1.7 1.7 0 0 1-1.7 1.7H7.2L4.4 13v-2.5A1.7 1.7 0 0 1 3 8.8z" /><path d="M5.8 5.8h4.4M5.8 7.8h2.8" /></>,
  selection: <><circle cx="8" cy="8" r="5" /><circle cx="8" cy="8" r="1.6" fill="currentColor" stroke="none" /></>,
  agent: <><rect x="3" y="5.2" width="10" height="7.8" rx="2" /><path d="M8 2.6v2.6" /><circle cx="6.1" cy="9.1" r=".8" fill="currentColor" stroke="none" /><circle cx="9.9" cy="9.1" r=".8" fill="currentColor" stroke="none" /></>,
} as const

function HeaderIcon({ name }: { name: keyof typeof ICON_PATHS }): ReactNode {
  return (
    <svg className="osw-hicon" width={16} height={16} viewBox="0 0 16 16" aria-hidden="true" focusable="false"
      fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
      {ICON_PATHS[name]}
    </svg>
  )
}

/**
 * OS Optics mark (#06): the glyph of the package's `icon.svg` (two arcs and two offset bars) in `currentColor`,
 * without the app icon's dark tile, cropped to the glyph (see `mark.ts`). Decorative: the product name beside it,
 * or the slot's own label, carries the text.
 */
export function OsOpticsMark({ size }: { size: number }): ReactNode {
  return (
    <svg width={size} height={size} viewBox={OS_OPTICS_MARK_VIEWBOX} aria-hidden="true" focusable="false" data-os-optics-mark="06">
      {OS_OPTICS_MARK_PATHS.map(d => <path key={d} d={d} fill="currentColor" />)}
    </svg>
  )
}

/**
 * OS Optics in the runtime's brand slots (sidebar mark and name, the empty conversation's mark). Without them the
 * runtime draws its own fallbacks there: the DeepSeek fish and "DSH Local Build" (observed on 0.3.0-rc.2).
 */
export function OsOpticsBrandMark({ size }: { size: number }): ReactNode {
  return <OsOpticsMark size={size} />
}

/** The product name beside the sidebar mark (`data-os-optics-brand` stays the workbench header's own). */
export function OsOpticsBrandName({ t }: { readonly t: (key: 'product.name') => string }): ReactNode {
  return <span className="osw-brand-name" data-os-optics-sidebar-brand="">{t('product.name')}</span>
}

function boxOf(element: Element | null): Box | undefined {
  if (element === null) return undefined
  const r = element.getBoundingClientRect()
  if (r.width === 0 && r.height === 0) return undefined
  return { left: r.left, top: r.top, right: r.right, bottom: r.bottom }
}

type PanelProps = PropsRuntime<'main'> & PropsRenderSlots<'osOptics.workbench.session'> & PropsRenderFactories & { readonly controls: WorkbenchControls }

/** Root `main` occupant: the workbench chrome, the Viewer pool and the session child. */
export function WorkbenchPanel({ renderSlot, renderFactorySlot, controls }: PanelProps): ReactNode {
  const { t } = controls
  const layout = useObservable(controls.layout)
  const scheme = useObservable(controls.scheme)
  const locale = useObservable(controls.locale)
  const focus = useObservable(controls.focus)
  const follow = useObservable(controls.layoutFollow)
  const design = useObservable(controls.designMode)
  const modeNotSaved = design.state === 'ready' && design.notSaved
  const start = useObservable(controls.onboarding.start)
  const showStart = startVisible(start)
  const sessionId = focus.target?.sessionId
  const helpers = useObservable(controls.designStop?.view ?? NO_DESIGN_STOP)
  const status = conversationRunStatus(focus.status, helpers.state)
  const team = useObservable(controls.designStop?.activity ?? NO_ACTIVITY)
  // ---- The conversation's design (header control) and what the Viewer is asked to show ----
  const binding = useObservable(controls.designBinding?.view ?? NO_BINDING)
  const [bindingOpen, setBindingOpen] = useState(false)
  const [bindingList, setBindingList] = useState(0)
  const boundDesign = boundDesignOf(binding)
  const viewerScope = viewerScopeOf(binding)
  const viewerTarget = useMemo(() => (focus.target === undefined || (boundDesign === undefined && viewerScope === undefined)
    ? focus.target
    : { ...focus.target, ...(boundDesign === undefined ? {} : { design: boundDesign }), ...(viewerScope === undefined ? {} : { scope: viewerScope }) }),
  [focus.target, boundDesign, viewerScope])

  // ---- View (owner decision): Command Center by default, Engineering View or Chat Only by choice, per workspace ----
  // Only the user changes it (the header switch, or the same Viewer layout chosen in another window of this profile;
  // Chat Only chosen there releases that window's Viewer only, and this window's Chat Only is left only here).
  const workspacePath = focus.target?.workspacePath
  const [viewerLayout, setViewerLayoutState] = useState<{ readonly path: string | undefined; readonly layout: WorkbenchView }>(
    () => ({ path: workspacePath, layout: readViewerLayout(layoutStorage(), workspacePath) }))
  const activeLayout = viewerLayout.path === workspacePath ? viewerLayout.layout : readViewerLayout(layoutStorage(), workspacePath)
  useEffect(() => {
    setViewerLayoutState({ path: workspacePath, layout: readViewerLayout(layoutStorage(), workspacePath) })
    // Another window of this profile may choose a Viewer layout for the same workspace; Chat Only there (or here) is
    // that window's (this window's) own: it never closes or reopens the Viewer of another window.
    const onStorage = (event: StorageEvent): void => {
      if (event.key !== null && event.key !== VIEWER_LAYOUT_STORAGE_KEY) return
      const next = readViewerLayout(layoutStorage(), workspacePath)
      setViewerLayoutState(current => (current.path === workspacePath && (current.layout === 'chat' || next === 'chat')
        ? current
        : { path: workspacePath, layout: next }))
    }
    window.addEventListener('storage', onStorage)
    return () => { window.removeEventListener('storage', onStorage) }
  }, [workspacePath])
  // Each press asks for a post, also when the stored choice does not change (the Viewer had kept its own layout).
  const [layoutRequest, setLayoutRequest] = useState(0)
  const setViewerLayout = useCallback((next: WorkbenchView) => {
    writeViewerLayout(layoutStorage(), workspacePath, next)
    setViewerLayoutState({ path: workspacePath, layout: next })
    setLayoutRequest(n => n + 1)
  }, [workspacePath])
  // Chat Only is not a cover over the Viewer: this window then has no Viewer pool at all. Its frames (and the WebGL
  // contexts, frame loops and nested Inspect frames inside them) unmount, its endpoint polling, probes and proof
  // timers stop with `dispose`, and nothing (a focus change, a timer, a reconnect, a late promise) can mount a frame,
  // because there is no pool to mount it. Another view creates one pool, which reads the endpoint and opens one frame.
  const chatOnly = !viewShowsViewer(activeLayout)

  // ---- Viewer pool: one per mounted panel (per window) while a view shows the Viewer ----
  const pool = useMemo(() => (chatOnly ? undefined : controls.createPool()), [controls, chatOnly])
  useEffect(() => {
    if (pool === undefined) return undefined
    controls.publishPool(pool)
    // Viewers post to their boundary window, never here: whatever arrives here
    // (forgeries, other frames, a Viewer posting to `top`) is counted and dropped.
    const onMessage = (event: MessageEvent): void => { pool.handleMessage(event, window) }
    window.addEventListener('message', onMessage)
    pool.start()
    return () => {
      window.removeEventListener('message', onMessage)
      pool.dispose()
      controls.publishPool(undefined)
    }
  }, [controls, pool])
  useEffect(() => { pool?.focus(viewerTarget) }, [pool, viewerTarget])
  const viewer = useObservable(pool?.snapshot ?? NO_VIEWER)
  // ---- Project Viewer lease (C10): held with the pool, so Chat Only gives it back at once ----
  const lease = useMemo(() => (pool === undefined ? undefined : controls.createViewerLease?.()), [controls, pool])
  useEffect(() => {
    if (lease === undefined) return undefined
    controls.publishViewerLease?.(lease)
    return () => { lease.dispose(); controls.publishViewerLease?.(undefined) }
  }, [controls, lease])
  useEffect(() => { lease?.focus(focus.target) }, [lease, focus.target])
  const projectViewer = useObservable(lease?.status ?? NO_PROJECT_VIEWER)
  const visible = viewer.entries.find(e => e.url === viewer.visibleUrl)

  // ---- About / diagnostics panel ----
  const [aboutOpen, setAboutOpen] = useState(false)
  const [reasonOpen, setReasonOpen] = useState(false)
  const aboutButtonRef = useRef<HTMLButtonElement | null>(null)
  const restoreRef = useRef<HTMLButtonElement | null>(null)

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
  // What the Start view covers takes no keyboard focus: Tab goes on to the Start view, and nothing typed lands (or is
  // sent) in a chat box out of sight. Set on the elements, which stay mounted.
  useLayoutEffect(() => {
    for (const el of stageRef.current?.children ?? []) {
      if (!el.hasAttribute('data-os-optics-start')) el.toggleAttribute('inert', showStart)
    }
  }, [showStart, pool])
  const dockWidth = clampDockWidth(layout.dockWidth, stage?.width)
  const float = clampFloat(layout.float, stage)
  const floatMax = floatMaxWidth(stage)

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

  // ---- Floating card move / resize (Chat Only has no card: the conversation fills the stage) ----
  const cardMode: ChatMode = chatOnly ? 'docked' : layout.mode
  const startFloatGesture = useCallback((event: ReactPointerEvent<HTMLElement>, kind: 'move' | 'resize') => {
    if (event.button !== 0 || cardMode !== 'floating') return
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
  }, [controls, float, cardMode])

  // ---- Floating card keyboard: resize from the corner handle, Escape minimizes ----
  const onCornerKey = useCallback((event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (cardMode !== 'floating') return
    const next = resizeFloatByKey(float, event.key, event.shiftKey, stage)
    if (next === undefined) return
    controls.setFloat(next)
    event.preventDefault()
  }, [controls, float, cardMode, stage])
  // Escape on the card's own chrome (its header or resize handle) minimizes it,
  // like the Minimized button; inside the conversation, Escape stays the host's.
  const onChatKey = useCallback((event: ReactKeyboardEvent<HTMLElement>) => {
    if (event.key !== 'Escape' || event.defaultPrevented || cardMode !== 'floating') return
    const target = event.target as Element
    // Only the card's own DOM: not the conversation, nor a host popover portalled out of it.
    if (!event.currentTarget.contains(target) || target.closest('[data-os-optics-chat-body]') !== null) return
    controls.setMode('minimized')
    event.preventDefault()
    // The focused handle is hidden now: keep the keyboard on the pill's Restore button.
    requestAnimationFrame(() => { restoreRef.current?.focus() })
  }, [controls, cardMode])
  const dockMax = stage === undefined ? undefined : clampDockWidth(Number.POSITIVE_INFINITY, stage.width)

  // ---- Viewer bridge: theme, locale and insets for the visible, authenticated Viewer ----
  // Each is sent again on every verified proof (`readySeq`: first proof, focus
  // change, reload or reconnect) and whenever its own value changes.
  const connected = visible?.state === 'connected' && visible.authed
  useEffect(() => {
    if (connected) pool?.post({ type: 'os-optics.theme', v: BRIDGE_VERSION, theme: scheme })
  }, [connected, pool, scheme, visible?.url, visible?.frameKey, visible?.readySeq])
  useEffect(() => {
    if (connected) pool?.post({ type: 'os-optics.locale', v: BRIDGE_VERSION, locale })
  }, [connected, pool, locale, visible?.url, visible?.frameKey, visible?.readySeq])
  // Keyed by the Viewer document and its pool, so a reloaded or re-announced Viewer gets its insets again, and so does
  // the new pool's document after Chat Only (it may repeat the old one's url/frameKey/readySeq).
  const lastInsets = useRef<{ readonly pool: ViewerPool | undefined; readonly key: string }>({ pool: undefined, key: '' })
  useLayoutEffect(() => {
    if (!connected) return
    const frame = boxOf(viewerRef.current)
    if (frame === undefined) return
    const chat = layout.mode === 'docked' ? undefined : boxOf(chatRef.current)
    const insets = computeInsets(layout.mode, frame, chat)
    const key = JSON.stringify([visible?.url, visible?.frameKey, visible?.readySeq, insets])
    if (lastInsets.current.pool === pool && key === lastInsets.current.key) return
    lastInsets.current = { pool, key }
    pool?.post({ type: 'os-optics.insets', v: BRIDGE_VERSION, ...insets })
  })

  // ---- Viewer layout (C4): the view's layout goes to the visible Viewer that takes it ----
  const layoutCapable = connected && acceptsLayout(visible)
  // What was last posted, and the layout the Viewer reported instead (a later `ready` of the same document naming
  // another layout): the toggle then shows what the Viewer shows, and a press sends the choice again.
  const postedLayout = useRef<PostedLayout | undefined>(undefined)
  const [viewerKept, setViewerKept] = useState<PostedLayout | undefined>(undefined)
  // Sent after every `ready` that announced the capability (readySeq/announced/announceSeq), and on every change.
  useEffect(() => {
    if (!layoutCapable || visible === undefined || pool === undefined || !viewShowsViewer(activeLayout)) return
    const doc = { url: visible.url, frameKey: visible.frameKey, loadSeq: visible.loadSeq, announceSeq: visible.announceSeq }
    const kept = declinedLayout(postedLayout.current, { ...doc, layout: visible.layout })
    setViewerKept(kept === undefined ? undefined : { ...doc, layout: kept })
    if (pool.post(layoutMessage(activeLayout))) postedLayout.current = { ...doc, layout: activeLayout }
  }, [layoutCapable, pool, activeLayout, layoutRequest, visible?.url, visible?.frameKey, visible?.loadSeq, visible?.readySeq, visible?.announced, visible?.announceSeq, visible?.layout])
  const shownLayout: WorkbenchView = !chatOnly && viewerKept !== undefined && visible !== undefined && viewerKept.url === visible.url
    && viewerKept.frameKey === visible.frameKey && viewerKept.loadSeq === visible.loadSeq
    ? viewerKept.layout
    : activeLayout

  const titles = useObservable(controls.workspaceTitles ?? NO_TITLES)
  const product = useObservable(controls.product ?? NO_PRODUCT)
  const viewerState = viewer.state
  const restoreMode = layout.expandedMode
  const selection = selectionLabel(viewer.selection ?? null, viewer.selectionDetail)
  // An earlier Kit's Live page cannot tell whose design a result is (no `scope` capability, C2): say so, so another
  // conversation's result is not read as this one's
  const unscoped = !chatOnly && visible !== undefined && visible.state === 'connected' && visible.authed && visible.announced
    && visible.page === 'live' && !visible.capabilities.includes(SCOPE_CAPABILITY)
  const workspaceTitle = focus.target?.workspaceName === undefined
    ? undefined
    : workspaceTitleOf(titles, focus.target.workspacePath, focus.target.workspaceName)
  const viewerStateText = t(`viewer.state.${viewerState}` as keyof WorkbenchDict)
  // Shown as plain text only (React escapes it); the follower already stripped controls and capped it.
  const agentReason = follow.active?.reason
  // Chat Only has no chat card to lay out: neither the agent's reason nor Follow agent could change what is shown.
  const showReason = agentReason !== undefined && !follow.pinned && !chatOnly
  const showFollow = follow.pinned && !chatOnly
  // The reason's panel closes with its control, and does not open by itself when the control comes back.
  useEffect(() => { if (!showReason) setReasonOpen(false) }, [showReason])
  // Command Center, before this conversation's own first scene: what its lead and helpers are doing now (the Host's
  // status answer only; nothing is shown while nothing runs). The Viewer's connection state stays its own.
  const root = focus.target === undefined ? undefined : focus.target.conversationId ?? focus.target.sessionId
  const ownScene = viewer.selectionDetail?.scope === 'own'
  const activityText = activeLayout === 'presentation' && team !== undefined && team.rootSessionId === root && !ownScene
    ? teamActivityText(team, t)
    : undefined
  return (
    <div
      className="osw-root"
      data-os-optics-workbench=""
      data-presentation={layout.mode}
      data-os-optics-view={activeLayout}
      data-layout-source={layout.source}
      data-layout-revision={layout.revision}
      data-layout-pinned={follow.pinned ? 'true' : 'false'}
      data-session-id={sessionId ?? ''}
      data-os-optics-scope={viewer.selectionDetail?.scope}
      data-os-optics-start-visible={showStart ? 'true' : 'false'}
      style={style}
    >
      <header
        className="osw-header"
        data-os-optics-header=""
        // A header popover (About, the agent's reason) hangs over the stage: the header layer then rises above the Start
        // view and every stage overlay (styles.ts, "Layers").
        data-os-optics-popover={aboutOpen || bindingOpen || (showReason && reasonOpen) ? 'open' : undefined}
      >
        <div className="osw-hgroup osw-hlead">
          <div className="osw-brand" data-os-optics-brand="" title={t('product.workbench')}>
            <OsOpticsMark size={22} />
            <span className="osw-brand-name">{t('product.name')}</span>
            <span className="osw-brand-sub">{t('product.workbench')}</span>
          </div>
          {workspaceTitle !== undefined
            ? (
              <span className="osw-context" data-os-optics-context="" title={`${t('header.workspace')}: ${focus.target?.workspacePath ?? ''}`}>
                {focus.target?.branch === undefined ? workspaceTitle : `${workspaceTitle} · ${focus.target.branch}`}
              </span>
            )
            : null}
          <button
            type="button"
            className="osw-hbtn osw-start-toggle"
            data-os-optics-start-toggle=""
            aria-pressed={showStart}
            title={t('start.openHint')}
            onClick={() => { controls.onboarding.setOpen(!showStart) }}
          >
            {t('start.open')}
          </button>
        </div>
        <div className="osw-hgroup osw-hstatus">
          {controls.designBinding === undefined
            ? null
            : (
              <DesignBindingControl
                controls={controls.designBinding}
                t={t}
                open={bindingOpen}
                setOpen={(open) => { setBindingOpen(open); if (open) { setAboutOpen(false); setReasonOpen(false) } }}
                listRequest={bindingList}
                canBrowse={!chatOnly && connected === true && visible?.capabilities.includes(DESIGN_SCOPE_CAPABILITY) === true}
              />
            )}
          {selection !== null
            ? (
              <span className="osw-selection" data-os-optics-selection={selection} title={`${t('viewer.selection')}: ${selection}`}>
                <HeaderIcon name="selection" />
                <span className="osw-selection-label">{`${t('viewer.selection')}: `}</span>
                <span className="osw-selection-value">{selection}</span>
              </span>
            )
            : null}
          {unscoped
            ? (
              <span className="osw-selection" data-os-optics-unscoped="" title={t('viewer.unscopedHint')}>
                <HeaderIcon name="selection" />
                <span className="osw-selection-value">{t('viewer.unscoped')}</span>
              </span>
            )
            : null}
          {showReason
            ? (
              // The agent's reason is up to 200 characters: one short control in the toolbar, the whole text on demand
              // (and as its accessible name and tooltip), so the header keeps its height.
              <button
                type="button"
                className="osw-hbtn osw-layout-reason"
                data-os-optics-layout-reason=""
                aria-expanded={reasonOpen}
                aria-controls={reasonOpen ? 'os-optics-layout-reason' : undefined}
                aria-label={`${t('layout.reason')}: ${agentReason}`}
                title={`${t('layout.reason')}: ${agentReason}`}
                onClick={() => { setReasonOpen(open => !open); setAboutOpen(false); setBindingOpen(false) }}
                onKeyDown={(event) => { if (event.key === 'Escape' && reasonOpen) { event.preventDefault(); setReasonOpen(false) } }}
              >
                <HeaderIcon name="agent" />
                <span className="osw-btn-text">{t('layout.byAgent')}</span>
              </button>
            )
            : null}
          {showFollow
            ? (
              <button
                type="button"
                className="osw-hbtn osw-follow"
                data-os-optics-follow-agent=""
                data-held={follow.held ? 'true' : 'false'}
                aria-label={t('layout.follow')}
                title={t('layout.followHint')}
                onClick={() => { controls.followAgent() }}
              >
                <HeaderIcon name="agent" />
                <span className="osw-btn-text">{t('layout.follow')}</span>
              </button>
            )
            : null}
          {chatOnly
            ? null
            : (
              <span
                className="osw-badge"
                role="status"
                data-os-optics-viewer-badge={viewerState}
                title={`${t('viewer.statusLabel')}: ${viewerStateText}`}
                aria-label={`${t('viewer.statusLabel')}: ${viewerStateText}`}
              >
                <span className="osw-dot" />
                <span className="osw-badge-text">{viewerStateText}</span>
              </span>
            )}
        </div>
        <div className="osw-hgroup osw-htools">
          {design.state === 'ready'
            ? (
              <label className="osw-design" data-os-optics-design-mode={design.mode} title={design.saving ? t('design.saving') : t(`design.${design.mode}Hint`)}>
                <span className="osw-design-label">{t('design.label')}</span>
                <select
                  value={design.mode}
                  disabled={!design.writable}
                  aria-busy={design.saving}
                  aria-label={t('design.label')}
                  data-os-optics-design-mode-select=""
                  onChange={(event) => { controls.setDesignMode(event.currentTarget.value as DesignMode) }}
                >
                  {DESIGN_MODES.map(mode => <option key={mode} value={mode} title={t(`design.${mode}Hint`)}>{t(`design.${mode}`)}</option>)}
                </select>
              </label>
            )
            : null}
          {/* Chat Only has no chat card to dock, float, minimize or reset. These sit before the view switch, so the
              switch keeps its place beside About when they go. */}
          {chatOnly
            ? null
            : (
              <>
                <div className="osw-modes" role="group" aria-label={t('mode.group')} data-os-optics-modes="">
                  {(['docked', 'floating', 'minimized'] as const).map(mode => (
                    <button
                      key={mode}
                      type="button"
                      aria-pressed={layout.mode === mode}
                      aria-label={t(`mode.${mode}`)}
                      title={t(`mode.${mode}`)}
                      data-os-optics-mode-button={mode}
                      onClick={() => { controls.setMode(mode) }}
                    >
                      <HeaderIcon name={mode} />
                      <span className="osw-btn-text">{t(`mode.${mode}`)}</span>
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  className="osw-hbtn osw-hbtn-icon"
                  data-os-optics-reset-layout=""
                  aria-label={t('layout.reset')}
                  title={t('layout.resetHint')}
                  onClick={() => { controls.resetLayout() }}
                >
                  <HeaderIcon name="reset" />
                  <span className="osw-btn-text">{t('layout.reset')}</span>
                </button>
              </>
            )}
          {/* The view switch: always there (also without a Viewer), the user's choice only. */}
          <div
            className="osw-views"
            data-os-optics-views=""
            role="group"
            aria-label={t('view.group')}
            data-os-optics-viewer-layout={shownLayout}
            data-os-optics-viewer-layout-kept={shownLayout === activeLayout ? undefined : 'viewer'}
          >
            {WORKBENCH_VIEWS.map(view => (
              <button
                key={view}
                type="button"
                aria-pressed={shownLayout === view}
                aria-label={t(`view.${view}`)}
                title={t(`view.${view}Hint`)}
                data-os-optics-view-button={view}
                onClick={() => { setViewerLayout(view) }}
              >
                <HeaderIcon name={view} />
                <span className="osw-btn-text">{t(`view.${view}`)}</span>
              </button>
            ))}
          </div>
          <button
            type="button"
            className="osw-hbtn osw-hbtn-icon"
            ref={aboutButtonRef}
            data-os-optics-about=""
            aria-label={t('about.open')}
            title={t('about.title')}
            aria-expanded={aboutOpen}
            aria-controls={aboutOpen ? 'os-optics-about' : undefined}
            onClick={() => { setAboutOpen(open => !open); setReasonOpen(false); setBindingOpen(false) }}
          >
            <HeaderIcon name="about" />
            <span className="osw-btn-text">{t('about.open')}</span>
          </button>
        </div>
        {showReason && reasonOpen
          ? (
            <div className="osw-reason-panel" id="os-optics-layout-reason" role="note" data-os-optics-layout-reason-panel="">
              <p className="osw-reason-title">{t('layout.reason')}</p>
              <p className="osw-reason-text">{agentReason}</p>
            </div>
          )
          : null}
        {aboutOpen
          ? (
            <AboutPanel
              t={t}
              version={controls.version}
              product={product}
              snapshot={viewer}
              visible={visible}
              diagnostics={controls.diagnostics}
              onClose={() => { setAboutOpen(false); aboutButtonRef.current?.focus() }}
            />
          )
          : null}
      </header>
      {controls.memory === undefined ? null : <MemoryNotice controls={controls.memory} t={t} />}
      <div role="status" data-os-optics-design-mode-notice="" className={modeNotSaved ? 'osw-memory' : undefined}>
        {modeNotSaved ? <span className="osw-memory-text">{t('design.notSaved')}</span> : null}
      </div>
      <div className="osw-stage" ref={stageRef} data-os-optics-stage="">
        <aside className="osw-chat" ref={chatRef} data-os-optics-chat="" data-presentation={cardMode} aria-label={t('chat.title')} onKeyDown={onChatKey}>
          <div className="osw-chat-header" data-os-optics-chat-header="" onPointerDown={e => { startFloatGesture(e, 'move') }} title={cardMode === 'floating' ? t('mode.move') : undefined}>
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
            {controls.designStop === undefined ? null : <DesignStopBar controls={controls.designStop} t={t} variant="pill" />}
            <button type="button" ref={restoreRef} data-os-optics-restore="" onClick={() => { controls.setMode(restoreMode) }}>{t('mode.restore')}</button>
          </div>
          {controls.designStop === undefined ? null : <DesignStopBar controls={controls.designStop} t={t} variant="banner" />}
          {controls.designBinding === undefined
            ? null
            : (
              <RequirementSwitchLine
                controls={controls.designBinding}
                t={t}
                onMore={() => { setBindingOpen(true); setAboutOpen(false); setReasonOpen(false); setBindingList(n => n + 1) }}
              />
            )}
          <div className="osw-chat-body" data-os-optics-chat-body="">
            {renderSlot(SESSION_SLOT, {})}
          </div>
          <div
            className="osw-corner"
            data-os-optics-resize="corner"
            title={t('mode.resizeCard')}
            {...(cardMode === 'floating'
              ? {
                role: 'separator',
                tabIndex: 0,
                'aria-label': t('mode.resizeCard'),
                // No aria-orientation: the corner resizes both ways. The value is the width.
                'aria-valuemin': floatMax === undefined ? FLOAT_MIN_WIDTH : Math.min(FLOAT_MIN_WIDTH, floatMax),
                ...(floatMax === undefined ? {} : { 'aria-valuemax': floatMax }),
                'aria-valuenow': float.width,
                'aria-valuetext': `${float.width} × ${float.height}`,
              }
              : { 'aria-hidden': true })}
            onPointerDown={e => { startFloatGesture(e, 'resize') }}
            onKeyDown={onCornerKey}
          />
        </aside>
        {pool === undefined
          ? null
          : (
            <>
              <div
                className="osw-separator"
                role="separator"
                tabIndex={0}
                aria-orientation="vertical"
                aria-label={t('mode.resize')}
                aria-valuemin={DOCK_MIN_WIDTH}
                {...(dockMax === undefined ? {} : { 'aria-valuemax': dockMax })}
                aria-valuenow={dockWidth}
                data-os-optics-resize="dock"
                onPointerDown={onSeparatorPointerDown}
                onKeyDown={onSeparatorKey}
              />
              <ViewerPoolView
                pool={pool}
                snapshot={viewer}
                visible={visible}
                t={t}
                viewerRef={viewerRef}
                home={product?.state === 'ready' ? product.info.defaultWorkspace ?? undefined : undefined}
                onboarding={controls.onboarding}
                project={projectViewer}
                onProjectRetry={lease === undefined ? undefined : () => { lease.retry() }}
                activity={activityText}
              />
            </>
          )}
        {showStart ? <StartView controls={controls.onboarding} t={t} renderFactorySlot={renderFactorySlot} Mark={OsOpticsMark} exampleCapable={visible?.capabilities.includes(EXAMPLES_CAPABILITY) === true} example={visible?.capabilities.includes(EXAMPLES_CAPABILITY) === true ? visible.example : undefined} /> : null}
      </div>
    </div>
  )
}

type SessionChildProps = PropsRuntime<'osOptics.workbench.session'> & PropsRenderFactories & { readonly controls: WorkbenchControls }

/** Session child: the one embedded Conversation occurrence for the focused Session. */
export function WorkbenchSession(props: SessionChildProps): ReactNode {
  const { sessionId, useSession, useConversation, useSessions, useSessionStatus, useProjection, renderFactorySlot, controls } = props

  // ---- Conversation phase (mirrors the shipped main/embedded hosts) ----
  const session = useSession(s => s)
  const conversation = useConversation(s => s)
  const summaryBlank = useSessions(s => (sessionId === undefined ? undefined : s.byId[sessionId]?.blank))
  const cwd = useSessions(s => (sessionId === undefined ? undefined : s.byId[sessionId]?.cwd))
  // A helper Session shows its conversation's design: the conversation it rolls up to, and the Sessions that one was
  // rewound from, as one string so the selector result compares by value.
  const conversationId = useSessions(s => (sessionId === undefined ? undefined : liveConversation(sessionId, s.byId)))
  const lineageKey = useSessions(s => (conversationId === undefined ? '' : rewindLineage(conversationId, s.byId).join('\n')))
  const pending = useSessionStatus(s => (sessionId === undefined ? undefined : s.get(sessionId)?.pendingInteraction))
  const shell = session === undefined || conversation === undefined
    ? 'blank'
    : conversation.activeTargets.size > 0 || (!session.blank && !session.awaitingFirstTurn) || session.running
      ? 'active'
      : session.promptAttempted ? 'engaging' : 'blank'
  const settling = sessionId !== undefined && shell === 'blank' && session?.openState === 'loading' && summaryBlank !== true
  // Same rule as the shipped embedded conversation: a blank Session gets the
  // hero, whose options slot carries host Session options such as the forge
  // bundle's "New worktree" toggle and base-branch picker.
  const hero = sessionId === undefined || (shell === 'blank' && (session?.openState === 'open' || summaryBlank === true))
  const phase = settling ? 'settling' : hero ? 'hero' : 'active'

  // How the work ended (run-outcome.ts), then optional context: the working directory projection, and the experimental
  // forge bundle's worktree projection (absent unless that bundle is enabled).
  const readProjection = useProjection as unknown as <S>(key: string, selector: (value: unknown) => S) => S
  const outcome = readProjection(RUN_OUTCOME_KEY, v => v as RunOutcome | null | undefined)
  const status = sessionRunStatus(sessionId === undefined ? undefined : {
    needsInput: pending !== undefined,
    running: session?.running === true,
    error: session?.lastAgentError != null,
    used: session !== undefined && !session.blank && !session.awaitingFirstTurn,
    outcome,
  })
  const workingDirectory = readProjection('workingDirectory', v => (typeof v === 'string' ? v : undefined))
  const branch = readProjection('forgeWorktree', v => {
    const b = (v as { branch?: unknown } | null | undefined)?.branch
    return typeof b === 'string' && b !== '' ? b : undefined
  })
  const target = useMemo<FocusTarget | undefined>(
    () => (sessionId === undefined ? undefined : focusTarget(sessionId, cwd, workingDirectory, branch, lineageKey === '' ? [] : lineageKey.split('\n'), conversationId)),
    [sessionId, cwd, workingDirectory, branch, lineageKey, conversationId],
  )
  useEffect(() => { controls.reportFocus({ target, status }) }, [controls, target, status])

  // The blank-session headline names the workbench (the runtime's default is its own tagline with a Preview badge).
  return renderFactorySlot('conversation.content', {
    variant: 'embedded', phase, hero, onWorkspaceSelected: controls.openWorkspace, headline: controls.t('product.workbench'),
  })
}

/**
 * Focus context from what the host exposes for a Session: its workspace
 * directory and name, its current working directory when that differs (a
 * worktree), the worktree branch when the runtime reports one, and the
 * Sessions it was rewound from.
 */
export function focusTarget(sessionId: string, cwd: string | undefined, workingDirectory?: string, branch?: string, lineage?: readonly string[], conversationId?: string): FocusTarget {
  const base: { -readonly [K in keyof FocusTarget]: FocusTarget[K] } = { sessionId }
  if (cwd !== undefined && cwd !== '') {
    const name = cwd.replace(/[\\/]+$/, '').split(/[\\/]/).at(-1)
    base.workspacePath = cwd
    base.workspaceName = name === undefined || name === '' ? cwd : name
  }
  if (workingDirectory !== undefined && workingDirectory !== '' && workingDirectory !== cwd) base.workingDirectory = workingDirectory
  if (branch !== undefined) base.branch = branch
  if (lineage !== undefined && lineage.length > 0) base.lineage = lineage.slice(0, LINEAGE_MAX)
  if (conversationId !== undefined && conversationId !== sessionId) base.conversationId = conversationId
  return base
}

/**
 * About OS Optics: the product version and the visible Viewer's status, the support controls (Copy diagnostics,
 * Close), and "Technical details" (the plugin version, the Kit version and the Viewer instance), collapsed until the
 * user opens it (a native disclosure: Enter or Space on its summary). Nothing in it names the runtime.
 * Escape or Close dismisses the panel and returns focus to the About button.
 */
function AboutPanel({ t, version, product, snapshot, visible, diagnostics, onClose }: {
  t: WorkbenchT
  version: string
  product: ProductState | undefined
  snapshot: PoolSnapshot
  visible: PoolEntry | undefined
  diagnostics: () => string
  onClose: () => void
}): ReactNode {
  const [copy, setCopy] = useState<{ readonly state: 'idle' | 'copied' } | { readonly state: 'failed'; readonly text: string }>({ state: 'idle' })
  const copyRef = useRef<HTMLButtonElement | null>(null)
  useEffect(() => { copyRef.current?.focus() }, [])
  const onCopy = (): void => {
    const text = diagnostics()
    const clipboard = globalThis.navigator?.clipboard
    if (clipboard === undefined) {
      setCopy({ state: 'failed', text })
      return
    }
    clipboard.writeText(text).then(() => { setCopy({ state: 'copied' }) }, () => { setCopy({ state: 'failed', text }) })
  }
  const view = aboutView({
    product,
    pluginVersion: version,
    viewerState: snapshot.state,
    refusal: snapshot.refusal?.reason,
    viewerInstance: visible?.endpoint.instanceId,
    kitVersion: visible?.endpoint.kitVersion,
  }, t)
  const facts = (list: readonly AboutFact[], className: string): ReactNode => (
    <dl className={`osw-about-facts ${className}`}>
      {list.map(({ key, label, value }) => (
        <div key={key}>
          <dt>{t(label)}</dt>
          <dd data-os-optics-about-fact={key}>{value}</dd>
        </div>
      ))}
    </dl>
  )
  return (
    <section
      className="osw-about"
      id="os-optics-about"
      aria-labelledby="os-optics-about-title"
      data-os-optics-about-panel=""
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          onClose()
        }
      }}
    >
      <h2 className="osw-about-title" id="os-optics-about-title" data-os-optics-about-product="">
        <OsOpticsMark size={20} />
        <span>{t('product.name')}</span>
      </h2>
      <p className="osw-about-subtitle">{t('product.workbench')}</p>
      {facts(view.main, 'osw-about-main')}
      {view.viewerNote === undefined ? null : <p className="osw-about-note" data-os-optics-about-viewer-note="">{t(view.viewerNote)}</p>}
      <p className="osw-about-hint" id="os-optics-about-copy-hint">{t('about.copyHint')}</p>
      <div className="osw-about-actions">
        <button
          type="button"
          className="osw-reset"
          ref={copyRef}
          data-os-optics-copy-diagnostics=""
          aria-describedby="os-optics-about-copy-hint"
          onClick={onCopy}
        >
          {t('about.copy')}
        </button>
        <button type="button" className="osw-reset" data-os-optics-about-close="" onClick={onClose}>{t('about.close')}</button>
      </div>
      <p className="osw-about-status" role="status" aria-live="polite" data-os-optics-copy-state={copy.state}>
        {copy.state === 'copied' ? t('about.copied') : copy.state === 'failed' ? t('about.copyFailed') : ''}
      </p>
      {copy.state === 'failed'
        ? <textarea className="osw-about-text" readOnly value={copy.text} aria-label={t('about.copy')} onFocus={e => { e.currentTarget.select() }} />
        : null}
      <details className="osw-about-details" data-os-optics-about-details="">
        <summary data-os-optics-about-details-toggle="">{t('about.details')}</summary>
        {facts(view.technical, 'osw-about-technical')}
      </details>
    </section>
  )
}

/** How long the pane says that a save from the Viewer was not made. */
const SAVE_NOTICE_MS = 6000

/**
 * The per-window pool of same-page loopback iframes plus the state overlay.
 * Entries render in insertion order and are only hidden, never moved, so a
 * cached Viewer keeps its document when it becomes visible again.
 */
function ViewerPoolView({ pool, snapshot, visible, t, viewerRef, home, onboarding, project, onProjectRetry, activity }: {
  pool: ViewerPool
  snapshot: PoolSnapshot
  visible: PoolEntry | undefined
  t: WorkbenchT
  viewerRef: { current: HTMLDivElement | null }
  /** The OS Optics workspace folder (product info), when known. */
  home: string | undefined
  onboarding: OnboardingControls
  /** What the OS Optics launcher says about the focused project's own Viewer (C10), when known. */
  project?: ProjectViewerStatus | undefined
  /** Have the launcher try that Viewer again. */
  onProjectRetry?: (() => void) | undefined
  /** The team activity line (Command Center, before the first scene), when something runs. */
  activity?: string | undefined
}): ReactNode {
  const { state } = snapshot
  const workspaces = useSyncExternalStore(onboarding.workspaces.subscribe, onboarding.workspaces.getSnapshot)
  // Workspaces whose Viewer was connected earlier in this page, and since when it is gone (only the OS Optics
  // workspace's Viewer is restarted, by the launcher; see viewerRestarting).
  const seen = useRef(new Set<string>())
  const lostAt = useRef(new Map<string, number>())
  const place = snapshot.focus?.workspacePath ?? snapshot.focus?.workspaceId
  if (place !== undefined) {
    if (state === 'connected') {
      seen.current.add(place)
      lostAt.current.delete(place)
    } else if (seen.current.has(place) && !lostAt.current.has(place)) {
      lostAt.current.set(place, Date.now())
    }
  }
  const homeRow = home === undefined ? undefined : workspaces.find(w => samePath(w.path, home))
  const focusPath = snapshot.focus?.workspacePath
  const isHome = home !== undefined && focusPath !== undefined && samePath(focusPath, home)
  const elsewhere = homeRow !== undefined && focusPath !== undefined && !isHome
  const lost = place === undefined ? undefined : lostAt.current.get(place)
  const restarting = viewerRestarting(state, place !== undefined && seen.current.has(place), isHome, lost === undefined ? undefined : Date.now() - lost)
  // When the grace runs out, the pane says what the state says (re-rendered then).
  const [, setExpired] = useState(0)
  useEffect(() => {
    if (!restarting || lost === undefined) return undefined
    const timer = setTimeout(() => { setExpired(n => n + 1) }, Math.max(0, lost + VIEWER_RESTART_GRACE_MS - Date.now()) + 50)
    return () => { clearTimeout(timer) }
  }, [restarting, lost])
  // Refusals since this workspace's Viewer was last connected: the pool retries some by itself (refused, connecting,
  // refused ...), and the pane says so steadily instead of flipping its sentence with every attempt.
  const tracks = useRef(new Map<string, RefusalTrack>())
  const previous = place === undefined ? undefined : tracks.current.get(place)
  const track = trackRefusal(previous, state, state === 'refused' ? snapshot.refusal?.reason : undefined)
  if (place !== undefined) tracks.current.set(place, track)
  // A refusal reads as a plain sentence; its raw code stays available for support, folded away.
  const poolPane = viewerPane(state, snapshot.refusal?.reason, track, restarting, elsewhere, isHome)
  // A project (not the OS Optics workspace) the launcher reports on (C10). When it serves project Viewers, the project
  // gets its own Viewer, or the reason why not, in that project: never the way back to the OS Optics workspace. With
  // `none` (no launcher serves projects here) the pane keeps its plain sentences and the way back home.
  const aboutProject = project !== undefined && project.workspacePath === snapshot.focus?.workspacePath && project.state !== 'startup'
  const ownViewer = aboutProject && project.service === 'running'
  const projectPane = projectViewerPane(state, project, snapshot.focus?.workspacePath)
  const pane = projectPane?.text !== undefined
    ? { text: projectPane.text, offerHome: false, ...(projectPane.code === undefined ? {} : { code: projectPane.code }) }
    : ownViewer ? { ...poolPane, offerHome: false, hint: undefined } : poolPane
  const coming = projectPane?.text === 'project.starting' || projectPane?.text === 'project.startingAgain'
  const [slowFor, setSlowFor] = useState<string | undefined>(undefined)
  useEffect(() => {
    if (!coming) return undefined
    const timer = setTimeout(() => { setSlowFor(focusPath) }, PROJECT_SLOW_MS)
    return () => { clearTimeout(timer); setSlowFor(undefined) }
  }, [coming, focusPath])
  const slow = coming && slowFor !== undefined && slowFor === focusPath
  const overlay = pane.text === undefined ? undefined : t(pane.text)
  const refusal = pane.code
  const offerHome = pane.offerHome
  // A save the user asked for that was not made (C8): said for a few seconds, then gone.
  const [noticeShown, setNoticeShown] = useState(false)
  const notMade = useRef(snapshot.savesNotMade)
  useEffect(() => {
    if (snapshot.savesNotMade === notMade.current) return undefined
    notMade.current = snapshot.savesNotMade
    setNoticeShown(true)
    const timer = setTimeout(() => { setNoticeShown(false) }, SAVE_NOTICE_MS)
    return () => { clearTimeout(timer) }
  }, [snapshot.savesNotMade])
  return (
    <div
      className="osw-viewer"
      ref={viewerRef}
      data-os-optics-viewer-state={state}
      data-os-optics-viewer-authenticated={visible?.authed === true ? 'true' : 'false'}
      data-os-optics-viewer-origin={visible?.origin ?? ''}
      data-os-optics-frame-key={visible?.frameKey ?? 0}
      data-os-optics-pool-size={snapshot.entries.length}
      data-os-optics-project-viewer={aboutProject ? `${project.service}:${project.state ?? ''}` : ''}
    >
      {snapshot.entries.map(entry => (
        <PoolFrame key={entry.url} pool={pool} entry={entry} selected={entry.url === visible?.url} t={t} />
      ))}
      <p className="osw-save-notice" role="status" data-os-optics-save-notice="" hidden={!noticeShown}>{noticeShown ? t('viewer.saveNotMade') : ''}</p>
      {activity === undefined
        ? null
        : (
          <p className="osw-activity" role="status" aria-label={`${t('activity.region')}: ${activity}`} data-os-optics-activity="">
            <span className="osw-dot" />
            <span>{activity}</span>
          </p>
        )}
      <div className="osw-viewer-overlay" data-os-optics-viewer-overlay={state} hidden={overlay === undefined} aria-live="polite">
        <span className="osw-overlay-text" data-os-optics-viewer-text="">{overlay}</span>
        {pane.retry !== undefined
          ? (
            <span className="osw-overlay-status" role="status" data-os-optics-viewer-retry={pane.retry.n} data-os-optics-viewer-retry-phase={pane.retry.key === 'viewer.retryingNow' ? 'now' : 'waiting'}>
              {t(pane.retry.key).replace('{n}', String(pane.retry.n))}
            </span>
          )
          : null}
        {pane.hint !== undefined ? <span className="osw-overlay-hint" data-os-optics-viewer-hint="">{t(pane.hint)}</span> : null}
        {slow ? <span className="osw-overlay-status" role="status" data-os-optics-project-slow="">{t('project.slow')}</span> : null}
        {projectPane?.retry === true && onProjectRetry !== undefined
          ? <button type="button" className="osw-reset" data-os-optics-project-retry="" onClick={onProjectRetry}>{t('project.retry')}</button>
          : null}
        {offerHome && homeRow !== undefined
          ? (
            <button type="button" className="osw-reset" data-os-optics-viewer-home="" onClick={() => { void onboarding.openProject(homeRow.workspaceId) }}>
              {t('viewer.backHome')}
            </button>
          )
          : null}
        {refusal !== undefined
          ? (
            <details className="osw-overlay-details">
              <summary>{t('viewer.details')}</summary>
              <code className="osw-overlay-code" data-os-optics-refusal-code={refusal}>{`${t('viewer.refusalCode')}: ${refusal}`}</code>
              {projectPane?.reason !== undefined ? <code className="osw-overlay-code" data-os-optics-project-reason="">{`${t('project.reason')}: ${projectPane.reason}`}</code> : null}
            </details>
          )
          : null}
      </div>
    </div>
  )
}

function relayNonce(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(18))
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')
}

/**
 * One pooled Viewer: a boundary iframe (same origin as DSH, never scriptable
 * by the Viewer) whose CSP `frame-src` names only the approved Viewer origin,
 * and inside it the Viewer iframe. See viewer-frame.ts for what the browser
 * enforces there.
 */
function PoolFrame({ pool, entry, selected, t }: { pool: ViewerPool; entry: PoolEntry; selected: boolean; t: WorkbenchT }): ReactNode {
  const { url, origin, frameKey } = entry
  // A frame is displayed only once its current document proved the instance and
  // secret its descriptor names. A lost Viewer whose document had proved itself
  // stays visible, dimmed by the overlay; one that never did is not shown at all.
  const visible = selected && frameDisplayable(entry)
  // A fresh relay nonce for every boundary document (every frame generation).
  const srcDoc = useMemo(() => boundaryDocument(origin, relayNonce()), [origin, frameKey])
  const title = t('viewer.title')
  const onLoad = useCallback((event: { currentTarget: HTMLIFrameElement }) => {
    const boundary = event.currentTarget
    // Only the boundary document counts, never the initial about:blank before `srcdoc` is assigned (see `detach`).
    if (boundary.contentDocument?.URL !== 'about:srcdoc') return
    if (boundary.dataset.osOpticsMounted !== undefined) return
    boundary.dataset.osOpticsMounted = ''
    const mounted = mountViewer(boundary, url, title, {
      onBlocked: (blocked) => { pool.frameBlocked(url, frameKey, 'navigation-blocked', blocked) },
      onMessage: (message, receiver) => { pool.handleMessage(message, receiver) },
      // Every document the Viewer iframe loads is challenged again.
      onLoad: () => { pool.frameLoaded(url, frameKey) },
    })
    if (mounted.ok) pool.attachFrame(url, frameKey, mounted.handle)
    else pool.frameBlocked(url, frameKey, 'boundary-unavailable', mounted.reason)
  }, [pool, url, frameKey, title])
  const boundaryRef = useRef<HTMLIFrameElement | null>(null)
  const detach = useCallback((element: HTMLIFrameElement | null) => {
    boundaryRef.current = element
    if (element === null) {
      pool.attachFrame(url, frameKey, null)
      return
    }
    // Loopback ports share the DSH page's site and host cookies: the boundary
    // and every frame below it use an ephemeral, cookie-less partition, so the
    // DSH session cookie is never sent to (or readable by) whatever listens
    // there. `credentialless` is set through the DOM, as viewer-frame.ts does,
    // because React 18 renders it only as a string and React 19 only as a
    // boolean; and before `srcdoc`, because the browser reads it when a
    // navigation starts.
    if (!element.hasAttribute('credentialless')) element.setAttribute('credentialless', '')
    if (element.getAttribute('srcdoc') !== srcDoc) element.srcdoc = srcDoc
  }, [pool, url, frameKey, srcDoc])
  // The Viewer iframe is built once per boundary; keep its accessible title in step with the locale.
  useEffect(() => {
    const inner = boundaryRef.current?.contentDocument?.querySelector('iframe')
    if (inner != null && inner.title !== title) inner.title = title
  }, [title])
  return (
    <div className="osw-pool-slot" data-os-optics-pool-entry={url} data-visible={visible ? 'true' : 'false'} aria-hidden={!visible}>
      <iframe
        key={frameKey}
        ref={detach}
        onLoad={onLoad}
        title={title}
        tabIndex={visible ? undefined : -1}
        {...(selected ? { 'data-os-optics-viewer-frame': '' } : {})}
        data-os-optics-pool-frame={frameKey}
        data-os-optics-viewer-url={url}
        // Same flags as the Viewer iframe inside it, which can never exceed
        // them: own origin (needed for the origin check) and scripts only. No
        // popups, no top navigation, no forms, no modals.
        sandbox={FRAME_SANDBOX}
        // `credentialless` and `srcdoc` are set in `detach`, in that order.
        referrerPolicy="no-referrer"
        allow=""
      />
    </div>
  )
}
