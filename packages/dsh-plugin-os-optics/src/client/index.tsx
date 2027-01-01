/**
 * OS Optics workbench, browser half. Registers the workbench as the
 * Conversation seat (the root `main` slot's reserved `conversation` key, below
 * the runtime's own conversation panel; see `workbench-seat.ts`), declares one
 * session-maybe child that inherits the current main Session, and renders the
 * shipped `conversation.content` Factory there beside a same-page loopback
 * Viewer iframe.
 *
 * Everything else reaches the runtime through injected Cordis services; no
 * other Harness client package is imported at runtime.
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type {} from '@deepseek-ai/dsh-client-ui-session-status/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-theme/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-api-gateway/client'
import type {} from '@deepseek-ai/dsh-api-workspace-files/remote'
import type { ISessions } from '@deepseek-ai/dsh-api-session-controller/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { UiWorkspace } from '@deepseek-ai/dsh-client-ui-workspace/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { MessageId } from '@deepseek-ai/dsh-llm/types'
import { cell } from './observable.ts'
import { keepPendingLocale } from './locale-preference.ts'
import {
  parseUiLayout, persistedLayout, resetLayout, restoreLayout, withMode,
  type ApplyUiLayoutResult, type ChatMode, type FloatRect, type WorkbenchLayoutState,
} from './layout.ts'
import { saveViewerFile } from './save-file.ts'
import { ViewerPool, type EndpointRead, type FocusTarget, type PoolSnapshot } from './viewer-pool.ts'
import { publicEndpoint, viewerEndpointPath, workspaceFilePath, type PublicViewerEndpoint } from './viewer-endpoint.ts'
import { EVENTS_PATH, LayoutFollower, LayoutTail, type LayoutFollowState, type TailFiles, type TailStats } from './layout-events.ts'
import { probeViewer } from './viewer-frame.ts'
import { ViewerFrames } from './viewer-frames.ts'
import { ViewerKeep } from './viewer-keep.ts'
import { selectMessage, viewerLocale, type ViewerLocale } from './viewer-protocol.ts'
import { NS, en, zh, type WorkbenchDict } from './locales.ts'
import { WORKBENCH_CSS } from './styles.ts'
import { diagnosticsText } from './diagnostics.ts'
import { layoutStorage, readViewerLayout } from './viewer-layout.ts'
import {
  OsOpticsBrandMark, OsOpticsBrandName, SESSION_SLOT, WorkbenchPanel, WorkbenchSession,
  type FocusReport, type WorkbenchControls,
} from './Workbench.tsx'
import { bindDesignMode, type DesignMode, type DesignModeView } from './design-mode.ts'
import type {} from '@deepseek-ai/dsh-client-ui-settings-models/client'
import { installOnboarding, type OnboardingControls, type StartPanel, type StartT } from './onboarding-controller.ts'
import { PI_AI_CARD_KEY, startVisible, type StartState, type TestOutcome } from './onboarding.ts'
import { ProviderCardTest } from './StartView.tsx'
import type {} from '@deepseek-ai/dsh-client-ui-chat/client'
import { ModelRetryRow } from './ModelRetry.tsx'
import { TurnErrorRow } from './TurnError.tsx'
import { READ_MEANWHILE } from './waiting-message.ts'
import { WAITING_ORDER, WaitingMessage } from './WaitingMessage.tsx'
import { ImportMenuRow, ImportSettingsSection } from './ImportView.tsx'
import type { ConnectionTestRequest } from '../connection-check.ts'
import { unseenImportKey, type ImportStatusView } from '../import-contract.ts'
import { startEn, startZh, type StartDict } from './start-locales.ts'
import { START_CSS } from './start-styles.ts'
import { confirmRecompute, recomputeHandler } from './recompute-client.ts'
import { registerBrand } from './brand.tsx'
import { registerPresetCopy } from './preset-copy-slots.tsx'
import { HIDDEN as DESIGN_STOP_HIDDEN, installDesignStopClient, type DesignActivity, type DesignStopClientFaces, type DesignStopView } from './design-stop.ts'
import { HIDDEN as DESIGN_BINDING_HIDDEN, boundDesignOf, installDesignBindingClient, type DesignBindingControls, type DesignBindingView } from './design-binding.ts'
import { DESIGN_STOP_CSS } from './design-stop-styles.ts'
import { DESIGN_BINDING_CSS } from './design-binding-styles.ts'
import { bindMemoryNotice, type MemoryNoticeControls } from './memory-notice.ts'
import { showWorkbench, shownPanel, workbenchMainEntry } from './workbench-seat.ts'
import type { RunStatus } from './run-status.ts'
import { WorkspaceViewerLease, type ProjectViewerStatus } from './workspace-viewer-client.ts'
import { startAfterNewSession, watchNewSession, watchPickedSession } from './new-session.ts'
import { followNamedStart, type NamedStartFaces } from './named-start.ts'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    'osOptics.workbench': keyof WorkbenchDict | keyof StartDict
  }
}

/** Brand slot priority: below the official brand occupant's 0, so OS Optics renders whether or not a profile turns it off. */
const BRAND_PRIORITY = -1
/** Settings page of the in-app import (Settings → Older OS Optics). */
const IMPORT_SECTION_ID = 'os-optics-import'
/** The import's row in the sidebar's More menu. */
const IMPORT_MENU_ID = 'os-optics-import'

/** Shadowing rank of the provider-card Test connection: above the default, so an adapter's own entry wins. */
const CARD_PRIORITY = 100

/** The chat's failed-turn and repeated-request rows: below the runtime's own rows at 0 (lowest renders). */
const TURN_ERROR_PRIORITY = -1

/** Package version, stamped at build time. */
declare const __OS_OPTICS_WORKBENCH_VERSION__: string

const LAYOUT_STORAGE_KEY = 'osOptics.workbench.layout'

/** One pending interaction the workbench observed in any Session. */
export interface ObservedInteraction {
  readonly sessionId: string
  readonly kind: string
  readonly key: string
  readonly at: number
}

/** Viewer view returned by `viewer()`: the focused Session's state, its visible entry and the pool (never a secret). */
export interface WorkbenchViewerView extends Omit<PoolSnapshot, 'entries' | 'focus'> {
  readonly sessionId: string | undefined
  readonly focus: PoolSnapshot['focus']
  /** The visible entry's endpoint (without its credential), iframe generation and proved instance. */
  readonly endpoint: PublicViewerEndpoint | undefined
  readonly frameKey: number
  readonly verifiedInstanceId: string | undefined
  /** The visible Viewer's current document answered the latest challenge. */
  readonly authenticated: boolean
  /** Page kind the visible Viewer announced. */
  readonly page: string | undefined
  readonly pool: readonly {
    readonly url: string; readonly origin: string; readonly frameKey: number; readonly state: string; readonly visible: boolean
    readonly lastUsed: number; readonly contextId: string | undefined; readonly blocked: string | undefined
    readonly authenticated: boolean; readonly verifiedInstanceId: string | undefined; readonly authFailure: string | undefined
    /** Bridge capabilities the Viewer announced. */
    readonly capabilities: readonly string[]
  }[]
}

/** `ui.layout` follower view returned by `layoutFollow()`. */
export interface WorkbenchLayoutFollowView extends LayoutFollowState {
  /** Session whose workspace events file is tailed, if any. */
  readonly tailedSessionId: string | undefined
  readonly tail: TailStats | undefined
}

/** The workbench's programmatic face (fixtures, tests and the product launcher). */
export interface OsOpticsWorkbenchApi {
  readonly version: string
  /** Apply a `ui.layout`-shaped presentation request: `{ chat_mode: 'docked' | 'floating' | 'minimized' }`. */
  applyUiLayout(request: unknown): ApplyUiLayoutResult
  /** Current presentation state. */
  layout(): WorkbenchLayoutState
  /** Viewer state for the focused Session plus the window's iframe pool, or undefined while the panel is not mounted. */
  viewer(): WorkbenchViewerView | undefined
  /** The OS Optics launcher's view of the focused project's own Viewer (C10), or undefined while not known. */
  projectViewer(): ProjectViewerStatus | undefined
  /** Send `os-optics.select` (with the focused Session's branch and working context) to the authenticated Viewer. */
  selectNode(nodeId: string): boolean
  /** `ui.layout` follower state (pin, followed event, counters). */
  layoutFollow(): WorkbenchLayoutFollowView
  /** The "Follow agent" button: unpin and follow the newest fresh agent event. */
  followAgent(): void
  /** Every pending interaction (approval, question, plan review) observed since page load. */
  observedInteractions(): readonly ObservedInteraction[]
  /** Run-status transitions the workbench displayed since page load. */
  runStatusHistory(): readonly { readonly sessionId: string | undefined; readonly status: RunStatus; readonly at: number }[]
  /** The About panel's "Copy diagnostics" text (redacted: no secret, nonce, token or proof; the home directory as `~`). */
  diagnostics(): string
  /** Start view state: route readiness, whether it is shown, the last Test connection outcome. */
  start(): { readonly visible: boolean; readonly state: StartState; readonly test: TestOutcome | undefined }
  /** Show or hide the Start view (the header's Start button). */
  setStartOpen(open: boolean): void
  /** Run Test connection (empty request: the default route), as the Start view's button does. */
  testConnection(request?: ConnectionTestRequest): Promise<TestOutcome>
  /** Show the Start view with one part unfolded (`import`: the in-app import of an older OS Optics folder). */
  openStartPanel(panel: StartPanel): void
  /** The in-app import's status as last read from the Host (undefined before the first read). */
  importStatus(): ImportStatusView | undefined
  /** The "Stop all work in this conversation" bar's state for the focused conversation (`design-stop.ts`). */
  designStop(): DesignStopView
  /** The header's design control state for the focused conversation (`design-binding.ts`). */
  designBinding(): DesignBindingView
  /** What the focused conversation's lead and helpers are doing now (the Command Center's activity line). */
  designActivity(): DesignActivity | undefined
}

declare global {
  // eslint-disable-next-line no-var
  var __OS_OPTICS_WORKBENCH__: OsOpticsWorkbenchApi | undefined
}

export const inject = ['slots', 'layout', 'locale', 'uiSession', 'uiSession.sessionStatus', 'sessions', 'remote', 'remote.workspaceFiles', 'theme']

/**
 * Presentation state is per tab/window: `sessionStorage` keeps it across a
 * reload of the same tab, and `localStorage` only seeds a new tab with the
 * last presentation used anywhere. Other tabs are never updated live.
 */
function readLayoutStorage(key: string): string | null {
  try {
    return globalThis.sessionStorage?.getItem(key) ?? globalThis.localStorage?.getItem(key) ?? null
  } catch {
    return null
  }
}

function writeLayoutStorage(key: string, value: string): void {
  try {
    globalThis.sessionStorage?.setItem(key, value)
    globalThis.localStorage?.setItem(key, value)
  } catch {
    // Storage can be unavailable (private mode, quota); presentation still works in memory.
  }
}

/**
 * Client plugin body.
 * @param ctx - Client root context.
 */
export function apply(ctx: Context): void {
  const version = typeof __OS_OPTICS_WORKBENCH_VERSION__ === 'string' ? __OS_OPTICS_WORKBENCH_VERSION__ : 'dev'
  // The workbench's and the Start view's strings share one namespace (separate source files per lane).
  ctx.effect(() => ctx.locale.register(NS, { en: { ...en, ...startEn }, zh: { ...zh, ...startZh } }), 'os-optics: locale')
  const tStart = ctx.locale.bind(NS) as StartT
  const t = tStart as (key: keyof WorkbenchDict) => string

  ctx.effect(() => {
    const style = document.createElement('style')
    style.dataset.plugin = '@os-optics/dsh-plugin-os-optics'
    style.textContent = `${WORKBENCH_CSS}\n${START_CSS}\n${DESIGN_STOP_CSS}\n${DESIGN_BINDING_CSS}`
    document.head.appendChild(style)
    return () => { style.remove() }
  }, 'os-optics: styles')

  // ---- Presentation state (shared across mounts, persisted) ----
  const layout = cell<WorkbenchLayoutState>(restoreLayout(readLayoutStorage(LAYOUT_STORAGE_KEY)))
  ctx.effect(() => layout.subscribe(() => { writeLayoutStorage(LAYOUT_STORAGE_KEY, persistedLayout(layout.getSnapshot())) }), 'os-optics: persist layout')
  const setMode = (mode: ChatMode, source: 'manual' | 'layout'): boolean => {
    const before = layout.getSnapshot()
    layout.set(withMode(before, mode, source))
    return layout.getSnapshot() !== before
  }

  // ---- ui.layout events: page-wide follower, tail of the focused Session's workspace ----
  const follower = new LayoutFollower({
    currentMode: () => layout.getSnapshot().mode,
    apply: (mode) => { setMode(mode, 'layout') },
  })
  ctx.effect(() => () => { follower.dispose() }, 'os-optics: layout follower')

  // ---- Theme for the Viewer bridge ----
  const scheme = cell<'light' | 'dark'>(ctx.theme.getTheme().active.colorScheme)
  ctx.on('theme/change', (snapshot) => { scheme.set(snapshot.active.colorScheme) })

  // ---- Locale for the Viewer bridge (os-optics.locale), sent like the theme ----
  ctx.effect(() => keepPendingLocale(ctx.locale), 'os-optics: keep the pending language choice')
  const hostLocale = (): string => ctx.locale.getLocale().active
  const locale = cell<ViewerLocale>(viewerLocale(hostLocale()))
  ctx.on('locale/change', (snapshot) => { locale.set(viewerLocale(snapshot.active)) })

  // ---- Interaction observation (evidence only; never answers anything) ----
  const interactions: ObservedInteraction[] = []
  const seenKeys = new Set<string>()
  const runHistory: { sessionId: string | undefined; status: RunStatus; at: number }[] = []
  const observeStatus = (): void => {
    for (const [sessionId, status] of ctx.uiSession.sessionStatus.getSnapshot()) {
      const pending = status.pendingInteraction
      if (pending === undefined) continue
      const id = `${sessionId}\u0000${pending.key}`
      if (seenKeys.has(id)) continue
      seenKeys.add(id)
      interactions.push({ sessionId, kind: pending.kind, key: pending.key, at: Date.now() })
    }
  }
  ctx.effect(() => {
    observeStatus()
    return ctx.uiSession.sessionStatus.subscribe(observeStatus)
  }, 'os-optics: observe pending interactions')

  // ---- Viewer endpoint reader over the existing workspace-files Remote ----
  // The file under the Session's workspace registration root: branch Sessions share their workspace's Viewer.
  const readEndpoint = async (target: FocusTarget, signal: AbortSignal): Promise<EndpointRead> => {
    const files = ctx.remote.workspaceFiles
    // The Remote takes absolute paths only (0.4.0): without a known root there is nothing to read yet. Transient (a
    // Session's folder is briefly unknown while its row loads, as when the user switches conversations): the pool keeps
    // what it shows, so a Viewer already on screen is not hidden and recreated.
    if (target.workspacePath === undefined || target.workspacePath === '') return { kind: 'error', message: 'no-root' }
    const path = viewerEndpointPath(target.workspacePath)
    const result = await files.read(target.sessionId as SessionId, { path }, { offset: 1, limit: 400 }, signal)
    if (result.ok) {
      return result.value.eof ? { kind: 'ok', text: result.value.text } : { kind: 'too-large' }
    }
    const code = (result.error as { code?: string }).code
    if (code === 'workspace-file/not-found') return { kind: 'missing', code }
    if (code === 'workspace-file/too-large') return { kind: 'too-large' }
    if (code === 'workspace-file/not-regular-file' || code === 'workspace-file/not-text') return { kind: 'missing', code }
    return { kind: 'error', message: `${code ?? 'error'}` }
  }

  const pageVisible = (): boolean => typeof document === 'undefined' || document.visibilityState !== 'hidden'
  const onPageVisible = (listener: () => void): (() => void) => {
    if (typeof document === 'undefined') return () => undefined
    const onChange = (): void => { if (document.visibilityState !== 'hidden') listener() }
    document.addEventListener('visibilitychange', onChange)
    return () => { document.removeEventListener('visibilitychange', onChange) }
  }

  // ---- The low-memory notice, from the Host's memory readings ----
  const memoryShown = cell(false)
  let memoryNotice: MemoryNoticeControls | undefined
  ctx.effect(() => {
    const bound = bindMemoryNotice({ fetcher: (input, init) => globalThis.fetch(input, init), visible: pageVisible, onVisible: onPageVisible }, memoryShown)
    memoryNotice = bound
    return () => { bound.dispose(); memoryNotice = undefined }
  }, 'os-optics: low-memory notice')

  // ---- The user's design mode: the Kit settings file, through the plugin Host's design-mode route ----
  const designMode = cell<DesignModeView>({ state: 'unavailable' })
  let setDesignMode: (mode: DesignMode) => void = () => undefined
  ctx.effect(() => {
    const bound = bindDesignMode({
      fetcher: (input, init) => globalThis.fetch(input, init),
      visible: pageVisible,
      onVisible: onPageVisible,
    }, designMode)
    setDesignMode = bound.set
    return () => {
      bound.dispose()
      designMode.set({ state: 'unavailable' })
      setDesignMode = () => undefined
    }
  }, 'os-optics: design mode')

  // ---- Hero workspace picks: the host's own navigation opens the Workspace's Session as the main Session ----
  let workspaceNavigation: Pick<UiWorkspace, 'openWorkspace'> | undefined
  ctx.inject(['uiWorkspace'], (child) => {
    workspaceNavigation = child.uiWorkspace
    child.effect(() => () => { workspaceNavigation = undefined }, 'os-optics: workspace navigation')
    // An explicit New session shows that conversation in the chosen view, also when Start covered it (new-session.ts).
    child.effect(() => watchNewSession(child.uiWorkspace, () => { newSessionRequested() }), 'os-optics: new session')
    // So does a conversation picked in the sidebar: under a covering Start view the click would change nothing in sight.
    let naming = false
    child.effect(() => watchPickedSession(child.uiWorkspace, () => {
      // A start that names a folder is no pick: like the runtime's own restoration it leaves the Start view alone.
      if (!naming && startVisible(onboarding.start.getSnapshot())) onboarding.setOpen(false)
    }), 'os-optics: picked conversation')
    child.inject(['workspaces'], (named) => {
      named.effect(() => followNamedStart({
        hash: () => location.hash,
        clearHash: () => { history.replaceState(history.state, '', `${location.pathname}${location.search}`) },
        storage: layoutStorage(),
        workspaces: named.workspaces.list,
        sessions: ctx.sessions.list as unknown as NamedStartFaces['sessions'],
        openSession: (id) => {
          naming = true
          try { child.uiWorkspace.openSession(id as SessionId) } finally { naming = false }
        },
        openWorkspace: (id) => {
          child.uiWorkspace.openWorkspace(id as WorkspaceId).catch((error: unknown) => { console.warn('[os-optics] the named workspace did not open', error) })
        },
      }), 'os-optics: named start')
    })
  })
  const newSessionRequested = (): void => {
    const now = onboarding.start.getSnapshot()
    if (startAfterNewSession(now) !== now) onboarding.setOpen(false)
  }

  // ---- The window's Viewer, kept while a global page covers the workbench; these are what the panel shows now ----
  let pool: ViewerPool | undefined
  let viewerLease: WorkspaceViewerLease | undefined
  const viewer = new ViewerKeep(() => {
    // A file the Viewer hands over (C8) is saved from this page: the Viewer frames may not download themselves.
    // A recomputation the Live page asks for (os-optics-kit#250) runs on the plugin Host after the user confirms it here.
    const made = new ViewerPool({
      readEndpoint, probe: probeViewer, hostOrigin: location.origin, save: (file) => { saveViewerFile(file) },
      recompute: recomputeHandler({ fetcher: (input, init) => globalThis.fetch(input, init), confirm: view => confirmRecompute(view, locale.getSnapshot()) }),
    })
    return { pool: made, frames: new ViewerFrames(made), lease: new WorkspaceViewerLease({ fetcher: (input, init) => globalThis.fetch(input, init) }) }
  }, (shown) => { pool = shown?.pool; viewerLease = shown?.lease })
  ctx.effect(() => () => { viewer.close() }, 'os-optics: Viewer')
  const focus = cell<FocusReport>({ target: undefined, status: 'no-session' })

  // ---- Start view: model route readiness, Test connection, drafts, example ----
  // An entry point navigates the host to a Workspace Session, which lands on the workbench (the Conversation seat).
  // The Start view's "Open now" follows the focused Session's workspace.
  const focusedPath = cell<string | undefined>(undefined)
  ctx.effect(() => focus.subscribe(() => { focusedPath.set(focus.getSnapshot().target?.workspacePath) }), 'os-optics: focused workspace')
  // OS Optics identity in the runtime's own surfaces (composer text, version row, default workspace name).
  const brand = registerBrand(ctx)
  // Settings → Agent presets and the runtime's other agent-preset surfaces name OS Optics (preset-copy.ts).
  registerPresetCopy(ctx)
  const onboarding: OnboardingControls = installOnboarding(ctx, {
    t: tStart,
    locale: hostLocale,
    focusedPath,
    pool: () => pool,
    focusedWorkspacePath: () => focus.getSnapshot().target?.workspacePath,
    showWorkbench: () => { showWorkbench(ctx.layout) },
  })

  // ---- "Stop all work in this conversation": the focused conversation's helpers and the stop for all of them ----
  // (design-stop.ts)
  const designStopView = cell<DesignStopView>(DESIGN_STOP_HIDDEN)
  const designActivity = cell<DesignActivity | undefined>(undefined)
  let stopDesign: () => Promise<void> = async () => undefined
  const teamFaces = (): DesignStopClientFaces => ({
    fetcher: (input, init) => globalThis.fetch(input, init),
    focus,
    sessions: ctx.sessions.list as unknown as DesignStopClientFaces['sessions'],
    sessionStatus: ctx.uiSession.sessionStatus as unknown as DesignStopClientFaces['sessionStatus'],
    visible: pageVisible,
    cell,
  })
  ctx.effect(() => {
    const bound = installDesignStopClient(teamFaces())
    const off = bound.view.subscribe(() => { designStopView.set(bound.view.getSnapshot()) })
    const offActivity = bound.activity?.subscribe(() => { designActivity.set(bound.activity?.getSnapshot()) })
    stopDesign = () => bound.stop()
    return () => {
      off(); offActivity?.(); bound.dispose(); designStopView.set(DESIGN_STOP_HIDDEN); designActivity.set(undefined)
      stopDesign = async () => undefined
    }
  }, 'os-optics: design stop')

  // ---- The focused conversation's design (header control; `design-binding.ts`) ----
  const designBindingView = cell<DesignBindingView>(DESIGN_BINDING_HIDDEN)
  let binding: DesignBindingControls | undefined
  ctx.effect(() => {
    const bound = installDesignBindingClient({ ...teamFaces(), locale: () => locale.getSnapshot() })
    binding = bound
    const off = bound.view.subscribe(() => { designBindingView.set(bound.view.getSnapshot()) })
    return () => { off(); bound.dispose(); binding = undefined; designBindingView.set(DESIGN_BINDING_HIDDEN) }
  }, 'os-optics: design binding')
  const designBinding: DesignBindingControls = {
    view: designBindingView,
    list: () => binding?.list() ?? Promise.resolve(),
    continueWith: (design) => binding?.continueWith(design) ?? Promise.resolve(),
    create: (name, statement) => binding?.create(name, statement) ?? Promise.resolve(),
    startNew: () => binding?.startNew() ?? Promise.resolve(),
    solution: () => binding?.solution() ?? Promise.resolve(),
    rename: (name, statement, design) => binding?.rename(name, statement, design) ?? Promise.resolve(),
    browse: (on) => { binding?.browse(on) },
    dismiss: () => { binding?.dismiss() },
    acknowledge: () => { binding?.acknowledge() },
  }

  // ---- Events tail over the same Remote; read-only, never written back ----
  const tailFiles = (sessionId: SessionId, path: string): TailFiles => {
    const files = ctx.remote.workspaceFiles
    const missing = (error: unknown): boolean => {
      const code = (error as { code?: string }).code
      return code === 'workspace-file/not-found' || code === 'workspace-file/not-regular-file'
    }
    const fail = (error: unknown): never => { throw new Error((error as { code?: string }).code ?? 'workspace-file/error') }
    return {
      stat: async (signal) => {
        const result = await files.stat(sessionId, { path }, signal)
        if (!result.ok) return missing(result.error) ? { kind: 'absent' } : fail(result.error)
        if (result.value.bytes !== undefined) return { kind: 'ok', size: result.value.bytes }
        const probe = await files.readBytes(sessionId, { path }, { range: { offset: 0, length: 1 } }, signal)
        if (!probe.ok) return missing(probe.error) ? { kind: 'absent' } : fail(probe.error)
        if (probe.value.bytes === undefined) throw new Error('workspace-file/size-unknown')
        return { kind: 'ok', size: probe.value.bytes }
      },
      readBytes: async (offset, length, signal) => {
        const result = await files.readBytes(sessionId, { path }, { range: { offset, length } }, signal)
        if (!result.ok) return missing(result.error) ? { kind: 'absent' } : fail(result.error)
        return { kind: 'ok', data: result.value.data, eof: result.value.eof }
      },
      changes: (signal) => files.changes(sessionId, { path }, signal),
    }
  }
  let tail: { key: string; sessionId: string; tail: LayoutTail } | undefined
  const followTail = (): void => {
    const target = focus.getSnapshot().target
    // A conversation bound to a design reads its hints from that design's tree journal (the Kit journals a bound
    // `node layout` there); an unbound one from the workspace journal.
    const design = boundDesignOf(designBindingView.getSnapshot())
    // Under the Session's sandbox root, where the Remote resolved the relative path before it took absolute paths
    // only (0.4.0): its working directory (a worktree Session's worktree), else its workspace.
    const root = target?.workingDirectory ?? target?.workspacePath
    const path = workspaceFilePath(root, design === undefined ? EVENTS_PATH : `.os-optics/designs/${design}/events.jsonl`)
    // Without a known root the Remote refuses every read: no tail until the Session names one.
    const key = target === undefined ? '' : `${target.sessionId}\u0000${target.workspacePath ?? ''}\u0000${path}`
    if (tail?.key === key) return
    tail?.tail.dispose()
    tail = undefined
    follower.detach()
    if (target === undefined || root === undefined || root === '') return
    // Duplicate `seq`s are recognised per events file: Sessions of one workspace share it, other workspaces do not.
    const scope = `${target.workspacePath ?? `session:${target.sessionId}`}\u0000${path}`
    const next = new LayoutTail(tailFiles(target.sessionId as SessionId, path), (lines, done) => { follower.receive(lines, done, scope) })
    tail = { key, sessionId: target.sessionId, tail: next }
    next.start()
  }
  ctx.effect(() => {
    const off = focus.subscribe(followTail)
    const offDesign = designBindingView.subscribe(followTail)
    followTail()
    return () => { off(); offDesign(); tail?.tail.dispose(); tail = undefined }
  }, 'os-optics: tail ui.layout events')

  const controls: WorkbenchControls = {
    layout,
    scheme,
    locale,
    focus,
    layoutFollow: follower.state,
    t,
    setMode: (mode) => { follower.manual(); setMode(mode, 'manual') },
    followAgent: () => { follower.followAgent() },
    // A manual choice like the mode buttons: it pins the presentation.
    resetLayout: () => { follower.manual(); layout.update(resetLayout) },
    setDockWidth: (width) => { layout.update(s => (s.dockWidth === width ? s : { ...s, dockWidth: width, source: 'manual', revision: s.revision + 1 })) },
    setFloat: (rect: FloatRect) => {
      layout.update(s => (s.float.x === rect.x && s.float.y === rect.y && s.float.width === rect.width && s.float.height === rect.height
        ? s
        : { ...s, float: rect, source: 'manual', revision: s.revision + 1 }))
    },
    reportFocus: (report) => {
      const before = focus.getSnapshot()
      if (before.target === report.target && before.status === report.status) return
      focus.set(report)
      const sessionId = report.target?.sessionId
      const last = runHistory.at(-1)
      if (last !== undefined && last.sessionId === sessionId && last.status === report.status) return
      runHistory.push({ sessionId, status: report.status, at: Date.now() })
      if (runHistory.length > 200) runHistory.shift()
    },
    designMode,
    setDesignMode: (mode) => { setDesignMode(mode) },
    // Without the host's workspace navigation a pick cannot open anything: reject, so the Hero drops it.
    openWorkspace: (workspaceId, adopt) => (workspaceNavigation === undefined
      ? Promise.reject(new Error('os-optics: workspace navigation unavailable'))
      : workspaceNavigation.openWorkspace(workspaceId, adopt)),
    version,
    diagnostics: () => diagnostics(),
    viewer,
    onboarding,
    workspaceTitles: brand.workspaceTitles,
    product: brand.product,
    designStop: { view: designStopView, activity: designActivity, stop: () => stopDesign() },
    designBinding,
    memory: { shown: memoryShown, dismiss: () => { memoryNotice?.dismiss() } },
  }

  const diagnostics = (): string => {
    const s = pool?.snapshot.getSnapshot()
    const visible = s?.entries.find(e => e.url === s.visibleUrl)
    const { target, status } = focus.getSnapshot()
    return diagnosticsText({
      pluginVersion: version,
      generatedAt: new Date().toISOString(),
      hostLocale: hostLocale(),
      viewerLocale: locale.getSnapshot(),
      theme: scheme.getSnapshot(),
      presentation: layout.getSnapshot().mode,
      // The focused workspace's view, as the workbench reads it (Chat Only: no Viewer pool, so `not-mounted` below).
      view: readViewerLayout(layoutStorage(), target?.workspacePath),
      // `workbench` on the Conversation seat; a global page's key (Plugins, Schedules) while one covers it.
      panel: shownPanel(ctx.layout.panelInfo.getSnapshot().activePanelId),
      layoutPinned: follower.state.getSnapshot().pinned,
      runStatus: status,
      workspacePath: target?.workspacePath,
      workingDirectory: target?.workingDirectory,
      branch: target?.branch,
      viewer: {
        state: s?.state ?? 'not-mounted',
        refusal: s?.refusal?.reason,
        refusalDetail: s?.refusal?.detail,
        origin: visible?.origin,
        instanceId: visible?.endpoint.instanceId,
        verifiedInstanceId: visible?.verifiedInstanceId,
        authenticated: visible?.authed ?? false,
        kitVersion: visible?.endpoint.kitVersion,
        page: visible?.page,
        startedAt: visible?.endpoint.startedAt,
        poolSize: s?.entries.length ?? 0,
        capacity: s?.capacity ?? 0,
        lastRead: s?.lastRead,
        rejected: s?.rejected ?? {},
      },
      userAgent: globalThis.navigator?.userAgent,
    })
  }

  const viewerView = (p: ViewerPool): WorkbenchViewerView => {
    const s = p.snapshot.getSnapshot()
    const visible = s.entries.find(e => e.url === s.visibleUrl)
    const { entries, ...rest } = s
    return {
      ...rest,
      sessionId: s.focus?.sessionId,
      endpoint: visible === undefined ? undefined : publicEndpoint(visible.endpoint),
      frameKey: visible?.frameKey ?? 0,
      verifiedInstanceId: visible?.verifiedInstanceId,
      authenticated: visible?.authed ?? false,
      page: visible?.page,
      pool: entries.map(e => ({
        url: e.url, origin: e.origin, frameKey: e.frameKey, state: e.state,
        visible: e.url === s.visibleUrl, lastUsed: e.lastUsed, contextId: e.contextId, blocked: e.blocked?.reason,
        authenticated: e.authed, verifiedInstanceId: e.verifiedInstanceId, authFailure: e.authFailure?.reason,
        capabilities: e.capabilities,
      })),
    }
  }

  const api: OsOpticsWorkbenchApi = {
    version,
    applyUiLayout: (request) => {
      const parsed = parseUiLayout(request)
      if (!parsed.ok) return { applied: false, reason: parsed.reason }
      const changed = setMode(parsed.chatMode, 'layout')
      return { applied: true, chat_mode: parsed.chatMode, changed }
    },
    layout: () => layout.getSnapshot(),
    viewer: () => (pool === undefined ? undefined : viewerView(pool)),
    projectViewer: () => viewerLease?.status.getSnapshot(),
    selectNode: (nodeId) => {
      const target = focus.getSnapshot().target
      const message = selectMessage(nodeId, { branch: target?.branch, context: target?.workingDirectory ?? target?.workspacePath })
      return message !== undefined && pool !== undefined && pool.post(message)
    },
    layoutFollow: () => ({ ...follower.state.getSnapshot(), tailedSessionId: tail?.sessionId, tail: tail?.tail.diagnostics() }),
    followAgent: () => { follower.followAgent() },
    observedInteractions: () => [...interactions],
    runStatusHistory: () => [...runHistory],
    diagnostics,
    start: () => {
      const state = onboarding.start.getSnapshot()
      return { visible: startVisible(state), state, test: onboarding.test.getSnapshot() }
    },
    setStartOpen: (open) => { onboarding.setOpen(open) },
    testConnection: request => onboarding.testConnection(request),
    openStartPanel: (panel) => { onboarding.openPanel(panel) },
    importStatus: () => {
      const s = onboarding.imports.status.getSnapshot()
      return s.state === 'ready' ? s.view : undefined
    },
    designStop: () => designStopView.getSnapshot(),
    designBinding: () => designBindingView.getSnapshot(),
    designActivity: () => designActivity.getSnapshot(),
  }
  ctx.effect(() => {
    globalThis.__OS_OPTICS_WORKBENCH__ = Object.freeze(api)
    return () => {
      if (globalThis.__OS_OPTICS_WORKBENCH__ === api) delete globalThis.__OS_OPTICS_WORKBENCH__
    }
  }, 'os-optics: api')

  // ---- Slots ----
  // The workbench is the Conversation seat: it shadows the runtime's conversation panel under the reserved key, so
  // every host navigation that shows a Session (startup, reload, a Session or history row, New session, a workspace,
  // archive) lands here with no follower, timer or panel selection of ours. A global page the user opens (Plugins,
  // Schedules) stays until the user picks a Session, the runtime's own rule.
  ctx.slots.inject('main', function* () {
    yield ctx.slots.register(workbenchMainEntry(SESSION_SLOT, () => ({ controls })), WorkbenchPanel)
    yield ctx.slots.register({
      name: SESSION_SLOT,
      inject: () => ({ controls }),
    }, WorkbenchSession)
  })

  // ---- Test connection on the Models page's provider cards (Settings panel and the Start view alike) ----
  // The card extension is keyed by the serving adapter's namespace; one entry per namespace the runtime
  // reports. A high shadowing rank leaves the seat to an adapter's own companion plugin when one registers.
  let cardKeys = ''
  let disposeCards: () => void = () => undefined
  const registerCards = (): void => {
    const keys = [...new Set([PI_AI_CARD_KEY, ...onboarding.providers.getSnapshot().map(p => p.settingsNs)])].sort()
    const signature = keys.join('\u0000')
    if (signature === cardKeys) return
    cardKeys = signature
    disposeCards()
    disposeCards = ctx.slots.inject('settings.models.provider-card', function* () {
      for (const key of keys) {
        yield ctx.slots.register({
          name: 'settings.models.provider-card',
          key,
          priority: CARD_PRIORITY,
          inject: () => ({ controls: onboarding, t }),
        }, ProviderCardTest)
      }
    })
  }
  ctx.effect(() => {
    registerCards()
    const off = onboarding.providers.subscribe(registerCards)
    return () => { off(); disposeCards(); cardKeys = '' }
  }, 'os-optics: provider card test')

  // ---- A failed turn in the chat says what to do, as Test connection does ----
  ctx.slots.inject('conversation.chat.node', () => ctx.slots.register({
    name: 'conversation.chat.node',
    key: 'turn-error',
    priority: TURN_ERROR_PRIORITY,
    locale: 'chat',
    inject: () => ({ controls: onboarding, tos: t }),
  }, TurnErrorRow))
  // ---- A request the model did not answer is repeated: the cause, and that the work waits for it ----
  ctx.slots.inject('conversation.chat.node', () => ctx.slots.register({
    name: 'conversation.chat.node',
    key: 'model-retry',
    priority: TURN_ERROR_PRIORITY,
    locale: 'chat',
    inject: () => ({ tos: t }),
  }, ModelRetryRow))
  // ---- A message the user sent during a turn waits in the queue: say so, and offer to send it now ----
  ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
    name: 'conversation.input.dock',
    id: 'os-optics.waiting',
    order: WAITING_ORDER,
    inject: (sessionId: SessionId) => ({
      tos: t,
      steer: async (id: MessageId) => {
        const result = await (ctx.sessions as unknown as ISessions).binding(sessionId)?.session.updateQueue(id, { kind: 'steer' })
        return result !== undefined && (result.ok || READ_MEANWHILE.has(result.error.code))
      },
    }),
  }, WaitingMessage))

  // ---- In-app import: the Start view shows itself for a pending request or a result not seen yet ----
  ctx.effect(() => {
    let shownFor: string | undefined
    const off = onboarding.imports.status.subscribe(() => {
      const s = onboarding.imports.status.getSnapshot()
      if (s.state !== 'ready') return
      const key = unseenImportKey(s.view, k => onboarding.imports.seen(k))
      if (key === undefined || key === shownFor) return
      shownFor = key
      onboarding.openPanel('import')
    })
    void onboarding.imports.refresh()
    return off
  }, 'os-optics: import status')

  // Settings → "Older OS Optics": the same import panel, reachable from the runtime's own Settings.
  ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section',
    id: IMPORT_SECTION_ID,
    order: 90,
    label: () => tStart('settings.nav'),
    inject: () => ({ controls: onboarding }),
  }, ImportSettingsSection))

  // The sidebar's More menu: "Import from an older OS Optics folder…" shows the workbench (leaving a global page such
  // as Plugins) with its Start view on the import.
  ctx.slots.inject('sidebar.panellist.actions', () => ctx.slots.register({
    name: 'sidebar.panellist.actions',
    id: IMPORT_MENU_ID,
    order: 900,
    inject: () => ({
      label: () => tStart('menu.import'),
      open: () => {
        showWorkbench(ctx.layout)
        onboarding.openPanel('import')
      },
    }),
  }, ImportMenuRow))

  // ---- Brand: OS Optics in the runtime's brand slots ----
  // These are single slots. The desktop profile turns the official DeepSeek brand row off, but a profile that keeps it
  // (the web profile, `dsh web` with this plugin) has its occupant at priority 0, and a second registration there
  // throws and stops the whole plugin. Shadowing at a lower priority (lowest renders) works in both.
  ctx.slots.inject('sidebar.brand.mark', () => ctx.slots.register({ name: 'sidebar.brand.mark', priority: BRAND_PRIORITY }, OsOpticsBrandMark))
  ctx.slots.inject('sidebar.brand.name', () => ctx.slots.register({
    name: 'sidebar.brand.name',
    priority: BRAND_PRIORITY,
    inject: () => ({ t }),
  }, OsOpticsBrandName))
  ctx.slots.inject('conversation.hero.brand.mark', () => ctx.slots.register({ name: 'conversation.hero.brand.mark', priority: BRAND_PRIORITY }, OsOpticsBrandMark))
}
