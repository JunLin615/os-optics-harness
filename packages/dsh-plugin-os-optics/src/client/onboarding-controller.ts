/**
 * The Start view's runtime half: reads route readiness from the model
 * catalog (refreshed on the runtime's own model, credential and settings
 * events), runs Test connection through the plugin's Host route, prepares
 * unsent drafts through the host's workspace navigation, and shows the
 * no-model example in the Viewer. Settings stay in the upstream Models page;
 * nothing here stores a key or a second copy of any setting.
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { UiWorkspace } from '@deepseek-ai/dsh-client-ui-workspace/client'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace/types'
import type { ConnectionTestRequest } from '../connection-check.ts'
import { cell, type Observable } from './observable.ts'
import {
  EXAMPLES_CAPABILITY, INITIAL_START, draftText, requestConnectionTest, routeViewOf, startVisible, withRoute,
  type DraftKind, type StartState, type TestOutcome,
} from './onboarding.ts'
import { AUTH_TIMEOUT_MS, PROBE_TIMEOUT_MAX_MS, type PoolEntry, type ViewerPool } from './viewer-pool.ts'
import { BRIDGE_VERSION } from './viewer-auth.ts'
import type { WorkbenchDict } from './locales.ts'

/** One Workspace the entry points can open. */
export interface WorkspaceChoice {
  readonly workspaceId: string
  readonly title: string
  readonly path: string
}

/** A provider the runtime can configure (the Models page's own catalog), for the cloud guidance. */
export interface ProviderChoice {
  readonly provider: string
  readonly displayName: string
  /** Settings namespace of the route (the Models page keys its provider-card extension by it). */
  readonly settingsNs: string
  /** Hand-declared routes (gateways, local servers) are not catalog providers. */
  readonly declared: boolean
}

export type DraftOutcome = 'drafted' | 'unavailable'
export type ExampleOutcome = 'shown' | 'revealed' | 'unavailable'

/** What the Start view and the provider-card button use. */
export interface OnboardingControls {
  readonly start: Observable<StartState>
  readonly test: Observable<TestOutcome | undefined>
  readonly workspaces: Observable<readonly WorkspaceChoice[]>
  readonly providers: Observable<readonly ProviderChoice[]>
  /** Display names of provider routes, by route id (from the catalog). */
  readonly routeNames: Observable<Readonly<Record<string, string>>>
  setOpen(open: boolean): void
  /** Re-read the model catalog now. */
  refresh(): void
  /** Test a route (empty: the default route); the Start view's result is kept in `test`. */
  testConnection(request?: ConnectionTestRequest, options?: { readonly record?: boolean }): Promise<TestOutcome>
  /** Open (or focus) the Workspace's blank Session with an unsent draft. Never submits. */
  draft(kind: DraftKind, workspaceId: string | undefined, vars?: { readonly path?: string }): DraftOutcome
  /** The Host's directory picker; `unavailable` when the runtime offers none. */
  pickFolder(): Promise<string | null | 'unavailable'>
  /** Show an example design in the Viewer without any model call. */
  showExample(workspaceId: string | undefined): Promise<ExampleOutcome>
}

export interface OnboardingDeps {
  readonly t: (key: keyof WorkbenchDict) => string
  readonly pool: () => ViewerPool | undefined
  /** Workspace directory of the focused Session, if any. */
  readonly focusedWorkspacePath: () => string | undefined
  /** Keep the workbench shown through the host navigation an entry point starts. */
  readonly keepWorkbench: () => void
  readonly fetcher?: typeof fetch
}

const REFRESH_EVENTS = [
  'llm/adapters-updated', 'llm/models-updated', 'credentials/record-updated', 'credentials/reference-updated',
  'settings/document-updated',
] as const

/**
 * Install the onboarding controller.
 * @param ctx - client root context.
 * @param deps - workbench pieces it needs.
 * @returns the controls.
 */
export function installOnboarding(ctx: Context, deps: OnboardingDeps): OnboardingControls {
  const start = cell<StartState>(INITIAL_START)
  const test = cell<TestOutcome | undefined>(undefined)
  const workspaces = cell<readonly WorkspaceChoice[]>([])
  const providers = cell<readonly ProviderChoice[]>([])
  const routeNames = cell<Readonly<Record<string, string>>>({})
  const fetcher = deps.fetcher ?? ((input, init) => globalThis.fetch(input, init))
  let catalogNames: Readonly<Record<string, string>> = {}
  // A provider without a key may be absent from the catalog: fall back to the Models page's own display name.
  const publishNames = (): void => {
    const names: Record<string, string> = {}
    for (const p of providers.getSnapshot()) names[p.provider] = p.displayName
    routeNames.set({ ...names, ...catalogNames })
  }

  // ---- Route readiness: models/catalog, re-read on the runtime's own change events ----
  let refreshNow: () => void = () => undefined
  ctx.inject(['remote.models', 'remote.llm'], (child) => {
    let generation = 0
    let timer: ReturnType<typeof setTimeout> | undefined
    const load = (): void => {
      const mine = ++generation
      void child.remote.models.catalog().then((response) => {
        if (mine !== generation) return
        if (!response.ok) {
          start.update(s => withRoute(s, { state: 'error', message: response.error.code }))
          return
        }
        // Names of every catalog route, the failed ones too, so a default that cannot run is still named.
        const names: Record<string, string> = {}
        for (const failure of response.value.failures) names[failure.id] = failure.name
        for (const group of response.value.groups) names[group.id] = group.name
        catalogNames = names
        publishNames()
        start.update(s => withRoute(s, routeViewOf(response.value)))
      }, (error: unknown) => {
        if (mine === generation) start.update(s => withRoute(s, { state: 'error', message: String(error) }))
      })
      void child.remote.llm.listConfigurableProviders().then((response) => {
        if (mine !== generation || !response.ok) return
        providers.set(response.value.map(p => ({
          provider: p.provider, displayName: p.displayName, settingsNs: p.settingsNs, declared: p.declared === true,
        })))
        publishNames()
      }, () => undefined)
    }
    // Several events arrive together for one save; read once after they settle.
    const schedule = (): void => {
      if (timer !== undefined) clearTimeout(timer)
      timer = setTimeout(() => { timer = undefined; load() }, 150)
    }
    refreshNow = load
    for (const event of REFRESH_EVENTS) child.remote.$on(event, schedule)
    child.on('connection/reset', schedule)
    load()
    child.effect(() => () => {
      generation += 1
      if (timer !== undefined) clearTimeout(timer)
      refreshNow = () => undefined
    }, 'os-optics: model route readiness')
  })

  // ---- Workspaces the entry points can open ----
  ctx.inject(['workspaces'], (child) => {
    const read = (): void => {
      const items = child.workspaces.list.getSnapshot().items
      workspaces.set(items.map(w => ({ workspaceId: w.workspaceId, title: w.title, path: w.path })))
    }
    read()
    child.effect(() => child.workspaces.list.subscribe(read), 'os-optics: workspace choices')
  })

  let navigation: Pick<UiWorkspace, 'startSession' | 'openWorkspace' | 'pickDirectory'> | undefined
  ctx.inject(['uiWorkspace'], (child) => {
    navigation = child.uiWorkspace
    child.effect(() => () => { navigation = undefined }, 'os-optics: onboarding navigation')
  })

  const focusedWorkspaceId = (): string | undefined => {
    const path = deps.focusedWorkspacePath()
    return path === undefined ? undefined : workspaces.getSnapshot().find(w => w.path === path)?.workspaceId
  }
  const known = (workspaceId: string | undefined): WorkspaceId | undefined => {
    const id = workspaceId ?? focusedWorkspaceId()
    return id !== undefined && workspaces.getSnapshot().some(w => w.workspaceId === id) ? id as WorkspaceId : undefined
  }

  return {
    start,
    test,
    workspaces,
    providers,
    routeNames,
    setOpen: (open) => {
      // The default can change outside the events read above (the composer's model menu saves it): re-read on open.
      if (open) refreshNow()
      start.update(s => (s.open === open ? s : { ...s, open }))
    },
    refresh: () => { refreshNow() },
    testConnection: async (request = {}, { record = true } = {}) => {
      if (record) test.set({ state: 'running', provider: request.provider })
      const outcome = await requestConnectionTest(fetcher, request)
      if (record) test.set(outcome)
      return outcome
    },
    draft: (kind, workspaceId, vars) => {
      if (navigation === undefined) return 'unavailable'
      // `append` never discards text the user already typed into that Session's composer.
      deps.keepWorkbench()
      navigation.startSession(known(workspaceId), { prompt: draftText(kind, deps.t, vars), whenDraftExists: 'append' })
      start.update(s => ({ ...s, open: false }))
      return 'drafted'
    },
    pickFolder: async () => {
      if (navigation === undefined) return 'unavailable'
      try {
        return await navigation.pickDirectory()
      } catch {
        return 'unavailable'
      }
    },
    showExample: async (workspaceId) => {
      const target = known(workspaceId)
      // The Viewer belongs to a Workspace's Session: open one when none is focused (no draft, no model call).
      if (deps.focusedWorkspacePath() === undefined && target !== undefined && navigation !== undefined) {
        deps.keepWorkbench()
        try { await navigation.openWorkspace(target) } catch { return 'unavailable' }
      }
      const pool = deps.pool()
      if (pool === undefined) return 'unavailable'
      const visible = await settledViewer(pool, VIEWER_SETTLE_MS)
      if (visible?.state === 'connected' && visible.authed && visible.capabilities.includes(EXAMPLES_CAPABILITY)) {
        // An older proof withholds the message and challenges the Viewer again: send once it has answered.
        const message = { type: 'os-optics.example.show', v: BRIDGE_VERSION } as const
        if (pool.post(message) || (await reproved(pool, visible, VIEWER_SETTLE_MS) && pool.post(message))) {
          start.update(x => ({ ...x, open: false }))
          return 'shown'
        }
      }
      // Without the capability the Viewer still shows the Workspace's starter design until a project is delivered.
      if (visible !== undefined && (visible.state === 'connected' || visible.state === 'connecting')) {
        start.update(x => ({ ...x, open: false }))
        return 'revealed'
      }
      return 'unavailable'
    },
  }
}

export { startVisible }

/** How long the example waits for a Viewer still connecting: one endpoint probe plus the pool's proof wait. */
const VIEWER_SETTLE_MS = PROBE_TIMEOUT_MAX_MS + AUTH_TIMEOUT_MS

/**
 * Whether the Viewer answered a new challenge (its `readySeq` moved on) within `ms`.
 * @param pool - the window's Viewer pool.
 * @param before - the visible entry when the message was withheld.
 * @param ms - longest wait.
 * @returns true once it has.
 */
async function reproved(pool: ViewerPool, before: PoolEntry, ms: number): Promise<boolean> {
  const answered = (): boolean => {
    const s = pool.snapshot.getSnapshot()
    const now = s.entries.find(e => e.url === before.url)
    return now !== undefined && now.url === s.visibleUrl && now.authed && now.readySeq > before.readySeq
  }
  if (answered()) return true
  return await new Promise((resolve) => {
    const timer = setTimeout(() => { off(); resolve(answered()) }, ms)
    const off = pool.snapshot.subscribe(() => {
      if (!answered()) return
      clearTimeout(timer)
      off()
      resolve(true)
    })
  })
}

/**
 * The visible Viewer once it is connected, authenticated and announced, or whatever it is when `ms` runs out.
 * @param pool - the window's Viewer pool.
 * @param ms - longest wait.
 * @returns the visible entry, if any.
 */
async function settledViewer(pool: ViewerPool, ms: number): Promise<PoolEntry | undefined> {
  const visible = (): PoolEntry | undefined => {
    const s = pool.snapshot.getSnapshot()
    return s.entries.find(e => e.url === s.visibleUrl)
  }
  // `announced`: its `ready` (with the capabilities) arrived, which follows the proof.
  const done = (e: PoolEntry | undefined): boolean => e !== undefined && e.state === 'connected' && e.authed && e.announced
  if (done(visible())) return visible()
  return await new Promise((resolve) => {
    const timer = setTimeout(() => { off(); resolve(visible()) }, ms)
    const off = pool.snapshot.subscribe(() => {
      if (!done(visible())) return
      clearTimeout(timer)
      off()
      resolve(visible())
    })
  })
}
