/**
 * The focused conversation's requirement in the workbench header: which requirement and solution the conversation is
 * bound to, and the user's own binding actions (continue another requirement, start a new one, start another solution
 * from the current one, correct the name and statement). The file and the wire names keep the earlier word "design"
 * (`../design-binding-contract.ts`).
 *
 * The plugin Host's binding route is the source of truth; the page asks it when the focused conversation changes, when
 * the runtime's Session status shows a change in that conversation's tree (a first write binds an unbound
 * conversation), and every so often while the page is visible (more often while the conversation works, so a switch
 * the assistant makes reaches the Viewer soon). A runtime without the route (an earlier Host: 404, or no answer) shows
 * nothing.
 *
 * "Browse all requirements" is a Viewer choice only (the Viewer's `workspace` scope, read-only): it never changes a
 * binding, and it ends when the conversation or its requirement changes.
 */
import {
  DESIGN_BINDING_ACTIONS, DESIGN_BINDING_ROUTE, DESIGN_BINDING_SCHEMA, DESIGN_ID_PATTERN, solutionOf, type BindingOrigin,
  type DesignBinding, type DesignBindingAction, type DesignSource, type DesignSummary, type RequirementChoice,
} from '../design-binding-contract.ts'
import { teamText, treeActivity, type DesignStopClientFaces } from './design-stop.ts'
import type { DesignStopDict } from './design-stop-locales.ts'
import type { Cell, Observable } from './observable.ts'

/** What the header shows for the focused conversation. */
export type DesignBindingView =
  | { readonly state: 'hidden' }
  | {
    readonly state: 'ready'
    readonly rootSessionId: string
    /** The conversation's binding; absent = unbound. */
    readonly binding?: DesignBinding | undefined
    /** The bound requirement's summary. */
    readonly design?: DesignSummary | undefined
    /** The bound requirement is not in its workspace (the project folder is gone, or another one is in its place). */
    readonly lost?: true | undefined
    /** The workspace's requirements from the last `list` (absent until asked). */
    readonly designs?: readonly DesignSummary[] | undefined
    /** An action is in flight. */
    readonly busy: boolean
    /** The last action's refusal code (`DESIGN_BUSY`, `DESIGN_NOT_FOUND`, ..., `UNAVAILABLE`). */
    readonly error?: string | undefined
    /** The user browses every requirement of the workspace in the Viewer (read-only). */
    readonly browsing: boolean
    /**
     * The conversation moved to another requirement or solution while this page showed it (the assistant's switch or
     * the user's own): shown as one line over the chat until the user closes it or opens another conversation.
     */
    readonly switched?: BindingSwitch | undefined
    /**
     * The conversation has no requirement and the assistant is refused every write until one is chosen (the Host's
     * `choice`): the line over the chat offers the choice to the person.
     */
    readonly choice?: RequirementChoice | undefined
  }

/**
 * A switch of the focused conversation: to another requirement, to another solution of the same one, or (`unanswered`)
 * to a new requirement the runtime started itself because the conversation was asked to choose one and chose none.
 */
export interface BindingSwitch {
  readonly kind: 'requirement' | 'solution' | 'unanswered'
  /** The requirement's name after the switch. */
  readonly name: string
  readonly solution: string
}

export const HIDDEN: DesignBindingView = { state: 'hidden' }

/** Re-read while the page is visible and nothing else asked for a while. */
export const BINDING_REFRESH_MS = 15_000
/** Re-read this often while the conversation works: the assistant may switch its requirement or solution. */
export const RUNNING_REFRESH_MS = 4000
/** Longest name and statement the page sends (the Host validates them again). */
export const TITLE_MAX = 60
export const STATEMENT_MAX = 4000
/** Most requirements the line over the chat offers by name (the most recently changed ones; "more" opens the menu). */
export const CHOICE_OFFERED = 3

const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
const text = (value: unknown, max = 300): string | undefined => (typeof value === 'string' ? value.slice(0, max) : undefined)
const ORIGINS: readonly BindingOrigin[] = ['user', 'agent', 'auto', 'inherited']
const STATUSES: readonly DesignSummary['status'][] = ['active', 'idle', 'delivered', 'historical']

function parseSource(value: unknown): DesignSource | null {
  if (!isObject(value)) return null
  const node = text(value.node, 200)
  if (value.legacy === true) return { legacy: true, ...(node === undefined ? {} : { node }) }
  if (typeof value.design === 'string' && DESIGN_ID_PATTERN.test(value.design)) return { design: value.design, ...(node === undefined ? {} : { node }) }
  return null
}

/**
 * A requirement summary as the Host sends it, checked.
 * @param value - one row.
 * @returns the summary, or undefined.
 */
export function parseSummary(value: unknown): DesignSummary | undefined {
  if (!isObject(value) || typeof value.id !== 'string' || value.id === '' || value.id.length > 200) return undefined
  const title = text(value.title, 200)
  if (title === undefined || !STATUSES.includes(value.status as DesignSummary['status'])) return undefined
  const statement = text(value.statement, STATEMENT_MAX)
  return {
    id: value.id, title, spec: text(value.spec) ?? '', ...(statement === undefined ? {} : { statement }),
    status: value.status as DesignSummary['status'], updated_at: text(value.updated_at, 64) ?? '', source: parseSource(value.source),
  }
}

/**
 * A binding as the Host sends it, checked.
 * @param value - the `binding` member.
 * @returns the binding, or undefined.
 */
export function parseBinding(value: unknown): DesignBinding | undefined {
  if (!isObject(value) || typeof value.design !== 'string' || !DESIGN_ID_PATTERN.test(value.design)) return undefined
  if (typeof value.workspace !== 'string' || value.workspace === '') return undefined
  const origin = ORIGINS.includes(value.origin as BindingOrigin) ? value.origin as BindingOrigin : 'user'
  const variant = typeof value.variant === 'string' && DESIGN_ID_PATTERN.test(value.variant) ? value.variant : undefined
  const base = text(value.base, 200)
  return {
    workspace: value.workspace, design: value.design, origin, bound_at: text(value.bound_at, 64) ?? '',
    ...(variant === undefined ? {} : { variant }), ...(base === undefined ? {} : { base }),
  }
}

/** One parsed route answer. */
export type BindingReply =
  | {
    readonly kind: 'answer'
    readonly action: DesignBindingAction
    readonly rootSessionId: string
    readonly binding: DesignBinding | undefined
    readonly design: DesignSummary | undefined
    readonly designs: readonly DesignSummary[] | undefined
    readonly choice: RequirementChoice | undefined
    readonly lost?: true
  }
  | {
    readonly kind: 'error'
    readonly code: string
    readonly candidates: readonly DesignSummary[]
    /** What the conversation is bound to now, when the refusal says so (`CHOICE_SETTLED`, `DESIGN_BUSY`). */
    readonly binding?: DesignBinding | undefined
    readonly design?: DesignSummary | undefined
  }
  /** The route does not exist here (an earlier Host). */
  | { readonly kind: 'absent' }
  /** Nothing usable came back (network, malformed). */
  | { readonly kind: 'unreadable' }

/**
 * Check a route answer body.
 * @param body - parsed JSON.
 * @returns the answer or refusal, or undefined for anything else.
 */
export function parseBindingReply(body: unknown): Extract<BindingReply, { kind: 'answer' | 'error' }> | undefined {
  if (!isObject(body) || body.schema !== DESIGN_BINDING_SCHEMA || body.v !== 1) return undefined
  if (isObject(body.error)) {
    const code = text(body.error.code, 64)
    if (code === undefined || code === '') return undefined
    const candidates = Array.isArray(body.candidates) ? body.candidates.map(parseSummary).filter((d): d is DesignSummary => d !== undefined) : []
    const binding = parseBinding(body.binding)
    return { kind: 'error', code, candidates, ...(binding === undefined ? {} : { binding, design: parseSummary(body.design) }) }
  }
  if (!DESIGN_BINDING_ACTIONS.includes(body.kind as DesignBindingAction) || typeof body.rootSessionId !== 'string') return undefined
  const binding = body.binding === undefined || body.binding === null ? undefined : parseBinding(body.binding)
  if (body.binding !== undefined && body.binding !== null && binding === undefined) return undefined
  const design = binding === undefined ? undefined : parseSummary(body.design)
  const designs = Array.isArray(body.designs) ? body.designs.map(parseSummary).filter((d): d is DesignSummary => d !== undefined) : undefined
  const count = (value: unknown): number | undefined => (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined)
  const asked = isObject(body.choice) ? { refusals: count(body.choice.refusals), limit: count(body.choice.limit) } : undefined
  // A pending choice belongs to a conversation without a requirement only.
  const choice = binding === undefined && asked?.refusals !== undefined && asked.limit !== undefined ? { refusals: asked.refusals, limit: asked.limit } : undefined
  return { kind: 'answer', action: body.kind as DesignBindingAction, rootSessionId: body.rootSessionId, binding, design, designs, choice,
           ...(binding !== undefined && body.lost === true ? { lost: true as const } : {}) }
}

async function call(fetcher: typeof fetch, request: Record<string, unknown>): Promise<BindingReply> {
  try {
    const response = await fetcher(DESIGN_BINDING_ROUTE, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(request),
      credentials: 'same-origin',
      cache: 'no-store',
    })
    let body: unknown
    try { body = await response.json() } catch { body = undefined }
    const reply = parseBindingReply(body)
    if (reply !== undefined) return reply
    return response.status === 404 || response.status === 405 ? { kind: 'absent' } : { kind: 'unreadable' }
  } catch {
    return { kind: 'unreadable' }
  }
}

export interface DesignBindingDeps {
  readonly fetcher: typeof fetch
  /** The focused conversation (top-level Session id), or undefined. */
  readonly root: Observable<string | undefined>
  /** The runtime's client-side fingerprint of the conversation's tree (who runs): a change re-reads the Host. */
  readonly activity: Observable<{ readonly key: string; readonly running: boolean }>
  readonly visible?: () => boolean
  readonly refreshMs?: number
  /** The interval while the conversation works (default `RUNNING_REFRESH_MS`, never above `refreshMs`). */
  readonly runningRefreshMs?: number
  /** The workbench's language (`zh`, `en`): sent with every request, so the Host writes the chat's switch marker in it. */
  readonly locale?: () => string
}

export interface DesignBindingControls {
  readonly view: Observable<DesignBindingView>
  /** Load the workspace's requirements into the view (`designs`). */
  list(): Promise<void>
  /** Bind the conversation to another requirement of the workspace. */
  continueWith(design: string): Promise<void>
  /** Bind the conversation to a new requirement. */
  create(name: string, statement: string): Promise<void>
  /**
   * The person's answer "Start a new requirement" to a pending choice: a new requirement named from the conversation's
   * first message (the Host names it; the assistant corrects the name and statement).
   */
  startNew(): Promise<void>
  /** Start another solution of the bound requirement from the current one's newest state and bind the conversation to it. */
  solution(): Promise<void>
  /**
   * Change a requirement's name and statement.
   * @param design - the requirement the form was opened for (default: the one bound now). The conversation may have
   *   moved to another requirement since: the edit still belongs to the one it was made for.
   */
  rename(name: string, statement: string, design?: string): Promise<void>
  /** Browse every requirement of the workspace in the Viewer (read-only), or stop browsing. */
  browse(on: boolean): void
  /** Forget the last refusal. */
  dismiss(): void
  /** Close the line that says the conversation switched. */
  acknowledge(): void
}

/**
 * Follow the focused conversation's binding into `target`.
 * @returns the controls, `refresh` and `dispose`.
 */
export function bindDesignBinding(deps: DesignBindingDeps, target: Cell<DesignBindingView>):
  DesignBindingControls & { refresh(): Promise<void>; dispose(): void } {
  let disposed = false
  let absent = false
  let root = deps.root.getSnapshot()
  let current: Extract<DesignBindingView, { state: 'ready' }> | undefined
  let generation = 0
  const set = (next: DesignBindingView): void => {
    if (disposed) return
    if (JSON.stringify(next) !== JSON.stringify(target.getSnapshot())) target.set(next)
  }
  const publish = (): void => { set(current !== undefined && current.rootSessionId === root ? current : HIDDEN) }
  const ask = (request: Record<string, unknown>): Promise<BindingReply> => {
    let locale: string | undefined
    try { locale = deps.locale?.() } catch { locale = undefined }
    return call(deps.fetcher, typeof locale === 'string' && locale !== '' ? { ...request, locale } : request)
  }
  const apply = (reply: Omit<Extract<BindingReply, { kind: 'answer' }>, 'kind' | 'action'>): void => {
    const was = current?.binding
    const before = was?.design
    const sameDesign = before === reply.binding?.design
      && (was === undefined ? undefined : solutionOf(was)) === (reply.binding === undefined ? undefined : solutionOf(reply.binding))
    // A switch: bound before and bound now, to another requirement or another solution (a first binding is none).
    const name = reply.design?.title ?? ''
    // The runtime started a requirement itself: the page had read this conversation as unbound in a workspace that
    // has requirements, and it is now bound by the runtime (`auto`). Nobody chose it, so it is said too.
    const unanswered = current !== undefined && was === undefined && reply.binding?.origin === 'auto'
      && otherDesigns(current.designs, reply.binding.design).length > 0
    const switched: BindingSwitch | undefined = reply.binding === undefined || name === '' ? current?.switched
      : unanswered ? { kind: 'unanswered', name, solution: solutionOf(reply.binding) }
        : was === undefined || sameDesign ? current?.switched
          : { kind: before === reply.binding.design ? 'solution' : 'requirement', name, solution: solutionOf(reply.binding) }
    current = {
      state: 'ready', rootSessionId: reply.rootSessionId, binding: reply.binding, design: reply.design,
      designs: reply.designs ?? current?.designs, busy: current?.busy ?? false, error: current?.error,
      // Browsing ends when the conversation's requirement or solution changes.
      browsing: sameDesign ? current?.browsing ?? false : false,
      ...(switched === undefined ? {} : { switched }),
      ...(reply.choice === undefined ? {} : { choice: reply.choice }),
      ...(reply.lost === undefined ? {} : { lost: reply.lost }),
    }
  }
  const refresh = async (): Promise<void> => {
    const asked = root
    if (disposed || asked === undefined || absent) return
    const mine = ++generation
    lastRefresh = Date.now()
    const reply = await ask({ action: 'status', rootSessionId: asked })
    if (disposed || mine !== generation || root !== asked) return
    if (reply.kind === 'absent') { absent = true; current = undefined; publish(); return }
    // An unreadable answer or a refusal keeps the last view.
    if (reply.kind !== 'answer' || reply.rootSessionId !== asked) return
    apply(reply)
    if (reply.binding === undefined) {
      // Unbound: the control is offered only when the workspace has requirements to continue (else nothing to choose).
      const listed = await ask({ action: 'list', rootSessionId: asked })
      if (disposed || mine !== generation || root !== asked || current === undefined) return
      if (listed.kind === 'answer' && listed.rootSessionId === asked) current = { ...current, designs: listed.designs ?? current.designs }
    }
    publish()
  }
  const act = async (request: Record<string, unknown>): Promise<void> => {
    const asked = root
    if (disposed || asked === undefined || absent || current === undefined || current.busy) return
    const mine = ++generation
    const unbound = current.binding === undefined
    current = { ...current, busy: true, error: undefined }
    publish()
    const reply = await ask({ ...request, rootSessionId: asked })
    if (disposed || root !== asked || current === undefined) return
    current = { ...current, busy: false }
    if (reply.kind === 'answer' && reply.rootSessionId === asked) {
      // `list` answers the requirements only (it names no binding); a superseded answer is read again below.
      if (mine === generation && reply.action !== 'list') apply(reply)
      else current = { ...current, designs: reply.designs ?? current.designs }
    } else if (reply.kind === 'error' && reply.binding !== undefined && unbound) {
      // The person chose for a conversation without a requirement, which got one before the click arrived: the line
      // says which (the runtime's last resort, with "This belongs to ... instead"; or the assistant's own choice, unless
      // it is what the person picked). No refusal to read, and nothing to try again.
      if (current.binding === undefined) {
        apply({ rootSessionId: asked, binding: reply.binding, design: reply.design, designs: undefined, choice: undefined })
        if (current.switched === undefined && reply.design !== undefined && reply.binding.design !== request.design) {
          current = { ...current, switched: { kind: 'requirement', name: reply.design.title, solution: solutionOf(reply.binding) } }
        }
      }
    } else if (reply.kind === 'error') {
      current = { ...current, error: reply.code, ...(reply.candidates.length > 0 ? { designs: reply.candidates } : {}) }
    } else {
      current = { ...current, error: 'UNAVAILABLE' }
    }
    publish()
    // A change of binding: read the whole state again (the requirement's summary, its status).
    if (reply.kind === 'answer' ? reply.action !== 'list' : reply.kind === 'error' && reply.binding !== undefined && unbound) void refresh()
  }
  const offRoot = deps.root.subscribe(() => {
    const next = deps.root.getSnapshot()
    if (next === root) return
    root = next
    absent = false
    current = undefined
    generation++
    publish()
    void refresh()
  })
  let lastKey = deps.activity.getSnapshot().key
  const offActivity = deps.activity.subscribe(() => {
    const key = deps.activity.getSnapshot().key
    if (key === lastKey) return
    lastKey = key
    void refresh()
  })
  // One timer at the shorter interval: every tick while the conversation works, else once `refreshMs` passed.
  const idleMs = deps.refreshMs ?? BINDING_REFRESH_MS
  const runningMs = Math.min(deps.runningRefreshMs ?? RUNNING_REFRESH_MS, idleMs)
  let lastRefresh = 0
  const timer = setInterval(() => {
    if (disposed || root === undefined || !(deps.visible?.() ?? true)) return
    if (deps.activity.getSnapshot().running || Date.now() - lastRefresh >= idleMs - 50) void refresh()
  }, runningMs)
  void refresh()
  const fields = (name: string, statement: string): { name: string; statement: string } | undefined => {
    const n = name.trim().slice(0, TITLE_MAX)
    return n === '' ? undefined : { name: n, statement: statement.trim().slice(0, STATEMENT_MAX) }
  }
  return {
    view: target,
    refresh,
    list: () => act({ action: 'list' }),
    continueWith: (design) => act({ action: 'continue', design }),
    create: (name, statement) => {
      const given = fields(name, statement)
      return given === undefined ? Promise.resolve() : act({ action: 'new', ...given })
    },
    startNew: () => (current === undefined || current.binding !== undefined || current.choice === undefined ? Promise.resolve() : act({ action: 'new' })),
    solution: () => (current?.binding === undefined ? Promise.resolve() : act({ action: 'solution', from: 'current' })),
    rename: (name, statement, design) => {
      const given = fields(name, statement)
      const target = design ?? current?.binding?.design
      return given === undefined || target === undefined ? Promise.resolve() : act({ action: 'rename', design: target, ...given })
    },
    browse: (on) => {
      if (current === undefined || current.browsing === on) return
      current = { ...current, browsing: on }
      publish()
    },
    dismiss: () => {
      if (current?.error === undefined) return
      current = { ...current, error: undefined }
      publish()
    },
    acknowledge: () => {
      if (current?.switched === undefined) return
      const { switched: _closed, ...rest } = current
      current = rest
      publish()
    },
    dispose: () => {
      disposed = true
      clearInterval(timer)
      offRoot()
      offActivity()
    },
  }
}

/**
 * Wire the header's binding state to the focused conversation (the same faces as "Stop all work in this conversation").
 * @returns the controls and `dispose`.
 */
export function installDesignBindingClient(faces: DesignStopClientFaces & { readonly locale?: () => string }): DesignBindingControls & { dispose(): void } {
  const rootNow = (): string | undefined => {
    const focused = faces.focus.getSnapshot().target
    return focused === undefined ? undefined : focused.conversationId ?? focused.sessionId
  }
  const root = faces.cell<string | undefined>(rootNow())
  const activityNow = () => treeActivity(root.getSnapshot(), faces.sessions.getSnapshot().byId,
    id => faces.sessionStatus.getSnapshot().get(id)?.running)
  const activity = faces.cell(activityNow())
  const sync = (): void => {
    const nextRoot = rootNow()
    if (nextRoot !== root.getSnapshot()) root.set(nextRoot)
    const next = activityNow()
    const before = activity.getSnapshot()
    if (next.key !== before.key || next.running !== before.running) activity.set(next)
  }
  const offs = [faces.focus.subscribe(sync), faces.sessions.subscribe(sync), faces.sessionStatus.subscribe(sync)]
  const view = faces.cell<DesignBindingView>(HIDDEN)
  const bound = bindDesignBinding({ fetcher: faces.fetcher, root, activity, ...(faces.visible === undefined ? {} : { visible: faces.visible }),
                                    ...(faces.locale === undefined ? {} : { locale: faces.locale }) }, view)
  return {
    view,
    list: () => bound.list(),
    continueWith: (design) => bound.continueWith(design),
    create: (name, statement) => bound.create(name, statement),
    startNew: () => bound.startNew(),
    solution: () => bound.solution(),
    rename: (name, statement, design) => bound.rename(name, statement, design),
    browse: (on) => { bound.browse(on) },
    dismiss: () => { bound.dismiss() },
    acknowledge: () => { bound.acknowledge() },
    dispose: () => {
      for (const off of offs) off()
      bound.dispose()
      view.set(HIDDEN)
    },
  }
}

/** The solution a view's binding names, if any (a binding made before solutions: `main`). */
export function boundSolutionOf(view: DesignBindingView): string | undefined {
  return view.state === 'ready' && view.binding !== undefined ? solutionOf(view.binding) : undefined
}

/** The Viewer scope a view asks for: `workspace` while browsing; otherwise the default (absent). */
export function viewerScopeOf(view: DesignBindingView): 'workspace' | undefined {
  return view.state === 'ready' && view.browsing ? 'workspace' : undefined
}

/** The bound requirement id a view names, if any. */
export function boundDesignOf(view: DesignBindingView): string | undefined {
  return view.state === 'ready' ? view.binding?.design : undefined
}

/** The requirements offered by "Continue another requirement": the workspace's own ones other than the bound one. */
export function otherDesigns(designs: readonly DesignSummary[] | undefined, bound: string | undefined): DesignSummary[] {
  return (designs ?? []).filter(d => d.status !== 'historical' && d.id !== bound)
}

/**
 * The Command Center's team activity line (state: `design-stop.ts` `DesignActivity`): what the lead and its helpers
 * are doing now, from the Host's status answer only. Shown before the conversation's first scene; separate from the
 * Viewer's connection state and the simulation's own counters.
 */
export function teamActivityText(activity: Parameters<typeof teamText>[0], t: (key: 'activity.lead' | keyof DesignStopDict) => string): string {
  return activity.activeCount === 0 ? t('activity.lead') : teamText(activity, t)
}
