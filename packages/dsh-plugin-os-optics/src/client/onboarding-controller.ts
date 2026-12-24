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
import type { ISessions } from '@deepseek-ai/dsh-api-session-controller/client'
import type {} from '@deepseek-ai/dsh-api-workspace-controller/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { UiWorkspace } from '@deepseek-ai/dsh-client-ui-workspace/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace/types'
import type { ConnectionTestRequest } from '../connection-check.ts'
import { cell, type Observable } from './observable.ts'
import {
  EXAMPLES_CAPABILITY, INITIAL_START, draftText, holdsDraft, modelGroupsOf, requestConnectionTest, routeViewOf, startVisible,
  usableSelection, withRoute,
  type DraftKind, type ModelGroup, type StartState, type TestOutcome,
} from './onboarding.ts'
import { createImportControls, importLang, readDefaultModelChosen, requestDefaultModel, type ImportControls } from './import-client.ts'
import type { DefaultModelAnswer } from '../import-contract.ts'
import type { StartDict } from './start-locales.ts'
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
/** Translate over the workbench and Start view dictionaries (one locale namespace). */
export type StartT = (key: keyof WorkbenchDict | keyof StartDict) => string
/** Which part of the Start view is unfolded. */
export type StartPanel = 'none' | 'projects' | 'import' | 'model'
export type ExampleOutcome = 'shown' | 'revealed' | 'unavailable'

/** What the Start view and the provider-card button use. */
export interface OnboardingControls {
  readonly start: Observable<StartState>
  readonly test: Observable<TestOutcome | undefined>
  readonly workspaces: Observable<readonly WorkspaceChoice[]>
  readonly providers: Observable<readonly ProviderChoice[]>
  /** Display names of provider routes, by route id (from the catalog). */
  readonly routeNames: Observable<Readonly<Record<string, string>>>
  /** Routes that can serve a model now, with their models (the model picker). */
  readonly groups: Observable<readonly ModelGroup[]>
  /** The unfolded part of the Start view. */
  readonly panel: Observable<StartPanel>
  /** The in-app import. */
  readonly imports: ImportControls
  /** Strings of the Start view (workbench and Start dictionaries). */
  readonly t: StartT
  /** The UI language as the launcher's message language. */
  lang(): 'en' | 'zh-CN'
  setOpen(open: boolean): void
  /** Show the Start view with one part unfolded (the import entry of other menus uses `import`). */
  openPanel(panel: StartPanel): void
  /** Make a model the default for new chats (the Host requires a passed test, or `confirm`). */
  setDefault(provider: string, model: string, confirm?: boolean): Promise<DefaultModelAnswer>
  /** Workspace directory of the focused Session (where the user is now). */
  readonly focusedPath: Observable<string | undefined>
  /** Open a conversation (a continued older one) in the workbench. */
  openConversation(sessionId: string): boolean
  /** The model a conversation uses next, when that model can serve now (undefined: it cannot, or it is not known). */
  usableModelOf(sessionId: string): Promise<{ readonly provider: string; readonly model: string } | undefined>
  /** Set one conversation to the model for new chats, as its own chat box's model menu does. Sends nothing. */
  useDefaultIn(sessionId: string): Promise<boolean>
  /** Open a known project (Workspace) in the workbench. */
  openProject(workspaceId: string): Promise<boolean>
  /** Register a folder as a project and open it. */
  openFolder(path: string): Promise<boolean>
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
  readonly t: StartT
  /** The host's active locale. */
  readonly locale?: () => string
  readonly pool: () => ViewerPool | undefined
  /** Workspace directory of the focused Session, if any. */
  readonly focusedWorkspacePath: () => string | undefined
  /**
   * Show the workbench before the host navigation an entry point starts: it leaves a global page (Plugins, Schedules)
   * and does nothing on the Conversation seat, where every Session navigation lands anyway.
   */
  readonly showWorkbench: () => void
  /** The focused Session's workspace directory, observed (defaults to a snapshot of `focusedWorkspacePath`). */
  readonly focusedPath?: Observable<string | undefined>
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
  const groups = cell<readonly ModelGroup[]>([])
  const panel = cell<StartPanel>('none')
  const fetcher = deps.fetcher ?? ((input, init) => globalThis.fetch(input, init))
  const imports = createImportControls(fetcher)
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
        groups.set(modelGroupsOf(response.value))
        start.update(s => withRoute(s, routeViewOf(response.value)))
        // Whether that default was ever chosen (a default nobody picked is a choice to make, not an error).
        void readDefaultModelChosen(fetcher).then((chosen) => {
          if (mine === generation && chosen !== undefined) start.update(s => (s.defaultChosen === chosen ? s : { ...s, defaultChosen: chosen }))
        })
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

  // ---- One conversation's own model (after an undo took its route away) ----
  let sessionModel: Pick<OnboardingControls, 'usableModelOf' | 'useDefaultIn'> | undefined
  ctx.inject(['remote.models', 'remote.session'], (child) => {
    sessionModel = {
      usableModelOf: async (sessionId) => {
        const response = await child.remote.session.projections({ sessionId: sessionId as SessionId })
        return response.ok ? usableSelection(response.value?.values.modelSelection, groups.getSnapshot()) : undefined
      },
      useDefaultIn: async (sessionId) => {
        const catalog = await child.remote.models.catalog()
        if (!catalog.ok || routeViewOf(catalog.value).state !== 'ready') return false
        // The whole default selection (its reasoning effort too): the runtime saves the choice as the default again.
        return (await child.remote.session.selectModel({ sessionId: sessionId as SessionId, ...catalog.value.default })).ok
      },
    }
    child.effect(() => () => { sessionModel = undefined }, 'os-optics: conversation models')
  })

  let createWorkspace: ((input: { path: string }) => Promise<{ workspaceId: string }>) | undefined
  ctx.inject(['workspaces'], (child) => {
    createWorkspace = input => child.workspaces.create(input) as Promise<{ workspaceId: string }>
    child.effect(() => () => { createWorkspace = undefined }, 'os-optics: project folders')
  })

  let navigation: Pick<UiWorkspace, 'startSession' | 'openWorkspace' | 'pickDirectory' | 'openSession'> | undefined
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

  const openProject = async (workspaceId: string): Promise<boolean> => {
    const target = known(workspaceId)
    if (target === undefined || navigation === undefined) return false
    deps.showWorkbench()
    try {
      await navigation.openWorkspace(target)
    } catch {
      return false
    }
    start.update(s => ({ ...s, open: false }))
    return true
  }

  return {
    start,
    test,
    workspaces,
    providers,
    routeNames,
    groups,
    panel,
    imports,
    t: deps.t,
    lang: () => importLang(deps.locale?.() ?? 'en'),
    setOpen: (open) => {
      // The default can change outside the events read above (the composer's model menu saves it): re-read on open.
      if (open) { refreshNow(); void imports.refresh() }
      start.update(s => (s.open === open ? s : { ...s, open }))
    },
    openPanel: (next) => {
      panel.set(next)
      refreshNow()
      void imports.refresh()
      start.update(s => (s.open === true ? s : { ...s, open: true }))
    },
    setDefault: async (provider, model, confirm = false) => {
      const answer = await requestDefaultModel(fetcher, { provider, model, ...(confirm ? { confirm: true } : {}) })
      if (answer.ok) refreshNow()
      return answer
    },
    focusedPath: deps.focusedPath ?? cell<string | undefined>(deps.focusedWorkspacePath()),
    openConversation: (sessionId) => {
      if (navigation === undefined) return false
      deps.showWorkbench()
      navigation.openSession(sessionId as Parameters<UiWorkspace['openSession']>[0])
      start.update(s => ({ ...s, open: false }))
      return true
    },
    usableModelOf: async (sessionId) => {
      try { return await sessionModel?.usableModelOf(sessionId) } catch { return undefined }
    },
    useDefaultIn: async (sessionId) => {
      try { return await sessionModel?.useDefaultIn(sessionId) ?? false } catch { return false }
    },
    openProject,
    openFolder: async (path) => {
      if (createWorkspace === undefined) return false
      let created: { workspaceId: string }
      try {
        created = await createWorkspace({ path })
      } catch {
        return false
      }
      // The list may not carry the new Workspace yet: wait for it briefly so navigation knows it.
      for (let i = 0; i < 20 && !workspaces.getSnapshot().some(w => w.workspaceId === created.workspaceId); i++) {
        await new Promise(resolve => setTimeout(resolve, 100))
      }
      return openProject(created.workspaceId)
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
      deps.showWorkbench()
      const prompt = draftText(kind, deps.t, vars)
      const target = known(workspaceId)
      // `append` never discards text the user already typed into that Session's composer.
      const options = { prompt, whenDraftExists: 'append' } as const
      const conversation = ctx.get('conversation')
      if (target === undefined || conversation === undefined) navigation.startSession(target, options)
      else {
        // As `startSession` does it, except that a chat box that holds this draft already is only shown.
        const runtime = navigation
        let refused = false
        void runtime.openWorkspace(target, (sessionId) => {
          const binding = (ctx.sessions as unknown as ISessions).binding(sessionId)
          if (binding !== undefined && holdsDraft(conversation.input.for(binding.ctx).state.getSnapshot().draft, prompt)) return
          refused = binding === undefined || conversation.input.requestDraftInitialization(binding, options) === 'blocked'
          if (refused) throw new Error('the chat box takes no text now')
        }).catch((error: unknown) => {
          console.warn('[os-optics] draft not prepared', error)
          // The runtime tries once more, or tells the user that the draft could not be prepared.
          if (refused) runtime.startSession(target, options)
        })
      }
      start.update(s => ({ ...s, open: false }))
      return 'drafted'
    },
    pickFolder: async () => {
      // Desktop: the window's own folder chooser (the same bridge the runtime's native picker uses).
      const desktop = (globalThis as { __DSH_DIRECTORY_PICKER__?: { pick?: () => Promise<string | null> } }).__DSH_DIRECTORY_PICKER__
      if (typeof desktop?.pick === 'function') {
        try {
          return await desktop.pick()
        } catch {
          // Fall back to the Host's chooser.
        }
      }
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
        deps.showWorkbench()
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
