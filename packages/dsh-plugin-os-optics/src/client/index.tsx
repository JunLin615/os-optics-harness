/**
 * OS Optics workbench, browser half. Registers a root `main` panel and its
 * `sidebar.panellist` entry, declares one session-maybe child that inherits
 * the current main Session, and renders the shipped `conversation.content`
 * Factory there beside a same-page loopback Viewer iframe.
 *
 * Everything else reaches the runtime through injected Cordis services; no
 * other Harness client package is imported at runtime.
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-theme/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-api-gateway/client'
import type {} from '@deepseek-ai/dsh-api-workspace-files/remote'
import type {} from '@deepseek-ai/dsh-api-session-controller/client'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { cell } from './observable.ts'
import {
  parseUiLayout, persistedLayout, restoreLayout, withMode,
  type ApplyUiLayoutResult, type ChatMode, type FloatRect, type WorkbenchLayoutState,
} from './layout.ts'
import { ViewerPool, type EndpointRead, type PoolSnapshot } from './viewer-pool.ts'
import { VIEWER_ENDPOINT_PATH } from './viewer-endpoint.ts'
import { selectMessage } from './viewer-protocol.ts'
import { NS, en, zh, type WorkbenchDict } from './locales.ts'
import { WORKBENCH_CSS } from './styles.ts'
import {
  SESSION_SLOT, WorkbenchPanel, WorkbenchPanelIcon, WorkbenchSession,
  type FocusReport, type RunStatus, type WorkbenchControls,
} from './Workbench.tsx'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    'osOptics.workbench': keyof WorkbenchDict
  }
}

/** Main-panel key and sidebar list id (they must match). */
export const PANEL_ID = 'os-optics'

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

/** Viewer view returned by `viewer()`: the focused Session's state, its visible entry and the pool. */
export interface WorkbenchViewerView extends Omit<PoolSnapshot, 'entries' | 'focus'> {
  readonly sessionId: string | undefined
  readonly focus: PoolSnapshot['focus']
  /** The visible entry's endpoint, iframe generation and announced instance. */
  readonly endpoint: PoolSnapshot['entries'][number]['endpoint'] | undefined
  readonly frameKey: number
  readonly readyInstanceId: string | undefined
  readonly pool: readonly { readonly url: string; readonly origin: string; readonly frameKey: number; readonly state: string; readonly visible: boolean; readonly lastUsed: number; readonly contextId: string | undefined }[]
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
  /** Send `os-optics.select` to the connected Viewer. */
  selectNode(nodeId: string): boolean
  /** Every pending interaction (approval, question, plan review) observed since page load. */
  observedInteractions(): readonly ObservedInteraction[]
  /** Run-status transitions the workbench displayed since page load. */
  runStatusHistory(): readonly { readonly sessionId: string | undefined; readonly status: RunStatus; readonly at: number }[]
}

declare global {
  // eslint-disable-next-line no-var
  var __OS_OPTICS_WORKBENCH__: OsOpticsWorkbenchApi | undefined
}

export const inject = ['slots', 'layout', 'locale', 'uiSession', 'sessions', 'remote', 'remote.workspaceFiles', 'theme']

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
 * Resolve true when any HTTP response arrives (opaque no-cors responses
 * included), false on a network failure. Loopback only: the URL was validated.
 */
async function probeLoopback(url: string, signal: AbortSignal): Promise<boolean> {
  try {
    await fetch(url, {
      mode: 'no-cors',
      cache: 'no-store',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      signal: AbortSignal.any([signal, AbortSignal.timeout(2500)]),
    })
    return true
  } catch {
    return false
  }
}

/**
 * Client plugin body.
 * @param ctx - Client root context.
 */
export function apply(ctx: Context): void {
  const version = typeof __OS_OPTICS_WORKBENCH_VERSION__ === 'string' ? __OS_OPTICS_WORKBENCH_VERSION__ : 'dev'
  ctx.effect(() => ctx.locale.register(NS, { en, zh }), 'os-optics: locale')
  const t = ctx.locale.bind(NS) as (key: keyof WorkbenchDict) => string

  ctx.effect(() => {
    const style = document.createElement('style')
    style.dataset.plugin = '@os-optics/dsh-plugin-os-optics'
    style.textContent = WORKBENCH_CSS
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

  // ---- Theme for the Viewer bridge ----
  const scheme = cell<'light' | 'dark'>(ctx.theme.getTheme().active.colorScheme)
  ctx.on('theme/change', (snapshot) => { scheme.set(snapshot.active.colorScheme) })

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
  const readEndpoint = async (sessionId: string, signal: AbortSignal): Promise<EndpointRead> => {
    const files = ctx.remote.workspaceFiles
    const result = await files.read(sessionId as SessionId, VIEWER_ENDPOINT_PATH, { offset: 1, limit: 400 }, signal)
    if (result.ok) {
      return result.value.eof ? { kind: 'ok', text: result.value.text } : { kind: 'too-large' }
    }
    const code = (result.error as { code?: string }).code
    if (code === 'workspace-file/not-found') return { kind: 'missing', code }
    if (code === 'workspace-file/too-large') return { kind: 'too-large' }
    if (code === 'workspace-file/not-regular-file' || code === 'workspace-file/not-text') return { kind: 'missing', code }
    return { kind: 'error', message: `${code ?? 'error'}` }
  }

  let pool: ViewerPool | undefined
  const focus = cell<FocusReport>({ target: undefined, status: 'no-session' })

  const controls: WorkbenchControls = {
    layout,
    scheme,
    focus,
    t,
    setMode: (mode) => { setMode(mode, 'manual') },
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
    createPool: () => new ViewerPool({ readEndpoint, probe: probeLoopback }),
    publishPool: (next) => { pool = next },
  }

  const viewerView = (p: ViewerPool): WorkbenchViewerView => {
    const s = p.snapshot.getSnapshot()
    const visible = s.entries.find(e => e.url === s.visibleUrl)
    const { entries, ...rest } = s
    return {
      ...rest,
      sessionId: s.focus?.sessionId,
      endpoint: visible?.endpoint,
      frameKey: visible?.frameKey ?? 0,
      readyInstanceId: visible?.readyInstanceId,
      pool: entries.map(e => ({
        url: e.url, origin: e.origin, frameKey: e.frameKey, state: e.state,
        visible: e.url === s.visibleUrl, lastUsed: e.lastUsed, contextId: e.contextId,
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
    selectNode: (nodeId) => {
      const message = selectMessage(nodeId)
      return message !== undefined && pool !== undefined && pool.post(message)
    },
    observedInteractions: () => [...interactions],
    runStatusHistory: () => [...runHistory],
  }
  ctx.effect(() => {
    globalThis.__OS_OPTICS_WORKBENCH__ = Object.freeze(api)
    return () => {
      if (globalThis.__OS_OPTICS_WORKBENCH__ === api) delete globalThis.__OS_OPTICS_WORKBENCH__
    }
  }, 'os-optics: api')

  // ---- Slots ----
  let openedOnStart = false
  ctx.slots.inject('main', function* () {
    yield ctx.slots.register({
      name: 'main',
      key: PANEL_ID,
      children: { [SESSION_SLOT]: { kind: 'single', scope: 'session-maybe' } },
      inject: () => ({ controls }),
    }, WorkbenchPanel)
    yield ctx.slots.register({
      name: SESSION_SLOT,
      inject: () => ({ controls }),
    }, WorkbenchSession)
    // OS Optics opens on its workbench once per page load; later navigation is the user's.
    if (!openedOnStart) {
      openedOnStart = true
      queueMicrotask(() => {
        try {
          if (ctx.layout.panelInfo.getSnapshot().activePanelId === null) ctx.layout.selectPanel(PANEL_ID as MainPanelId)
        } catch (error) {
          console.warn('[os-optics] could not open the workbench panel', error)
        }
      })
    }
  })
  // ---- Follow host navigation ----
  // Host session navigation (a session row, New session) moves the `mainView`
  // retention to the target Session and then resets the main panel, which
  // would hide (and unmount) the workbench. When the reset follows a change of
  // the main Session in the same task, the workbench re-selects itself in the
  // same notification, so it stays mounted and its Viewer iframes survive.
  // Toggling the panel without a Session change is left to the user.
  const mainSessionIds = (): string => Object.values(ctx.sessions.list.getSnapshot().byId)
    .filter(row => (row.retainedBy.mainView ?? 0) > 0)
    .map(row => row.id)
    .sort()
    .join(',')
  ctx.effect(() => {
    let previousPanel = ctx.layout.panelInfo.getSnapshot().activePanelId
    let lastMain = mainSessionIds()
    let mainChangedInTask = false
    let pending: { shown: string | undefined; deadline: number } | undefined
    const evaluatePending = (): void => {
      if (pending === undefined) return
      if (ctx.layout.panelInfo.getSnapshot().activePanelId !== null || Date.now() > pending.deadline) {
        pending = undefined
        return
      }
      const main = mainSessionIds()
      if (main === '' || main.includes(',') || main === pending.shown) return
      pending = undefined
      ctx.layout.selectPanel(PANEL_ID as MainPanelId)
    }
    const offList = ctx.sessions.list.subscribe(() => {
      const main = mainSessionIds()
      if (main !== lastMain) {
        lastMain = main
        mainChangedInTask = true
        setTimeout(() => { mainChangedInTask = false }, 0)
      }
      evaluatePending()
    })
    const offPanel = ctx.layout.panelInfo.subscribe(() => {
      const next = ctx.layout.panelInfo.getSnapshot().activePanelId
      const was = previousPanel
      previousPanel = next
      if (was !== PANEL_ID || next !== null) return
      if (mainChangedInTask) {
        previousPanel = PANEL_ID as MainPanelId
        ctx.layout.selectPanel(PANEL_ID as MainPanelId)
        return
      }
      // The main Session may not be listed yet (a brand-new Session): decide once it is.
      pending = { shown: focus.getSnapshot().target?.sessionId, deadline: Date.now() + 2000 }
      queueMicrotask(evaluatePending)
    })
    return () => { offPanel(); offList() }
  }, 'os-optics: follow host navigation')

  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist',
    id: PANEL_ID,
    order: -10,
    label: () => t('panel.label'),
  }, WorkbenchPanelIcon))

}
