/**
 * The focused conversation's design in the workbench header (round 8): which design the conversation is bound to,
 * and the user's own binding actions (continue another design, start a new one, copy the current one as a variant).
 *
 * The plugin Host's design-binding route (`../design-binding-contract.ts`) is the source of truth; the page asks it
 * when the focused conversation changes, when the runtime's Session status shows a change in that conversation's tree
 * (a first design write binds an unbound conversation), and every so often while the page is visible. A runtime
 * without the route (an earlier Host: 404, or no answer) shows nothing.
 *
 * "Browse all designs" is a Viewer choice only (the Viewer's `workspace` scope, read-only): it never changes a
 * binding, and it ends when the conversation or its design changes.
 */
import {
  DESIGN_BINDING_ROUTE, DESIGN_BINDING_SCHEMA, DESIGN_ID_PATTERN, type BindingOrigin, type DesignBinding, type DesignBindingAction,
  type DesignSource, type DesignSummary,
} from '../design-binding-contract.ts'
import { treeActivity, type DesignStopClientFaces } from './design-stop.ts'
import type { Cell, Observable } from './observable.ts'

/** What the header shows for the focused conversation. */
export type DesignBindingView =
  | { readonly state: 'hidden' }
  | {
    readonly state: 'ready'
    readonly rootSessionId: string
    /** The conversation's binding; absent = unbound. */
    readonly binding?: DesignBinding | undefined
    /** The bound design's summary. */
    readonly design?: DesignSummary | undefined
    /** The workspace's designs from the last `list` (absent until asked). */
    readonly designs?: readonly DesignSummary[] | undefined
    /** An action is in flight. */
    readonly busy: boolean
    /** The last action's refusal code (`DESIGN_BUSY`, `DESIGN_NOT_FOUND`, ..., `UNAVAILABLE`). */
    readonly error?: string | undefined
    /** The user browses every design of the workspace in the Viewer (read-only). */
    readonly browsing: boolean
  }

export const HIDDEN: DesignBindingView = { state: 'hidden' }

/** Re-read while the page is visible and nothing else asked for a while. */
export const BINDING_REFRESH_MS = 15_000
/** Longest title and spec the page sends (the Host validates them again). */
export const TITLE_MAX = 60
export const SPEC_MAX = 300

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
 * A design summary as the Host sends it, checked.
 * @param value - one row.
 * @returns the summary, or undefined.
 */
export function parseSummary(value: unknown): DesignSummary | undefined {
  if (!isObject(value) || typeof value.id !== 'string' || value.id === '' || value.id.length > 200) return undefined
  const title = text(value.title, 200)
  if (title === undefined || !STATUSES.includes(value.status as DesignSummary['status'])) return undefined
  return {
    id: value.id, title, spec: text(value.spec) ?? '', status: value.status as DesignSummary['status'],
    updated_at: text(value.updated_at, 64) ?? '', source: parseSource(value.source),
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
  }
  | { readonly kind: 'error'; readonly code: string; readonly candidates: readonly DesignSummary[] }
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
    return { kind: 'error', code, candidates }
  }
  const actions: readonly DesignBindingAction[] = ['status', 'list', 'new', 'continue', 'variant', 'derive']
  if (!actions.includes(body.kind as DesignBindingAction) || typeof body.rootSessionId !== 'string') return undefined
  const binding = body.binding === undefined || body.binding === null ? undefined : parseBinding(body.binding)
  if (body.binding !== undefined && body.binding !== null && binding === undefined) return undefined
  const design = binding === undefined ? undefined : parseSummary(body.design)
  const designs = Array.isArray(body.designs) ? body.designs.map(parseSummary).filter((d): d is DesignSummary => d !== undefined) : undefined
  return { kind: 'answer', action: body.kind as DesignBindingAction, rootSessionId: body.rootSessionId, binding, design, designs }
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
}

export interface DesignBindingControls {
  readonly view: Observable<DesignBindingView>
  /** Load the workspace's designs into the view (`designs`). */
  list(): Promise<void>
  /** Bind the conversation to another design of the workspace. */
  continueWith(design: string): Promise<void>
  /** Bind the conversation to a new design. */
  create(title: string, spec: string): Promise<void>
  /** Copy the bound design as a variant (a working copy on its own branch) and bind the conversation to it. */
  variant(): Promise<void>
  /** Browse every design of the workspace in the Viewer (read-only), or stop browsing. */
  browse(on: boolean): void
  /** Forget the last refusal. */
  dismiss(): void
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
  const apply = (reply: Extract<BindingReply, { kind: 'answer' }>): void => {
    const before = current?.binding?.design
    const sameDesign = before === reply.binding?.design && current?.binding?.variant === reply.binding?.variant
    current = {
      state: 'ready', rootSessionId: reply.rootSessionId, binding: reply.binding, design: reply.design,
      designs: reply.designs ?? current?.designs, busy: current?.busy ?? false, error: current?.error,
      // Browsing ends when the conversation's design changes.
      browsing: sameDesign ? current?.browsing ?? false : false,
    }
  }
  const refresh = async (): Promise<void> => {
    const asked = root
    if (disposed || asked === undefined || absent) return
    const mine = ++generation
    const reply = await call(deps.fetcher, { action: 'status', rootSessionId: asked })
    if (disposed || mine !== generation || root !== asked) return
    if (reply.kind === 'absent') { absent = true; current = undefined; publish(); return }
    // An unreadable answer or a refusal keeps the last view.
    if (reply.kind !== 'answer' || reply.rootSessionId !== asked) return
    apply(reply)
    if (reply.binding === undefined) {
      // Unbound: the control is offered only when the workspace has designs to continue (else nothing to choose).
      const listed = await call(deps.fetcher, { action: 'list', rootSessionId: asked })
      if (disposed || mine !== generation || root !== asked || current === undefined) return
      if (listed.kind === 'answer' && listed.rootSessionId === asked) current = { ...current, designs: listed.designs ?? current.designs }
    }
    publish()
  }
  const act = async (request: Record<string, unknown>): Promise<void> => {
    const asked = root
    if (disposed || asked === undefined || absent || current === undefined || current.busy) return
    const mine = ++generation
    current = { ...current, busy: true, error: undefined }
    publish()
    const reply = await call(deps.fetcher, { ...request, rootSessionId: asked })
    if (disposed || root !== asked || current === undefined) return
    current = { ...current, busy: false }
    if (reply.kind === 'answer' && reply.rootSessionId === asked) {
      // `list` answers the designs only (it names no binding); a superseded answer is read again below.
      if (mine === generation && reply.action !== 'list') apply(reply)
      else current = { ...current, designs: reply.designs ?? current.designs }
    } else if (reply.kind === 'error') {
      current = { ...current, error: reply.code, ...(reply.candidates.length > 0 ? { designs: reply.candidates } : {}) }
    } else {
      current = { ...current, error: 'UNAVAILABLE' }
    }
    publish()
    // A change of binding: read the whole state again (the design's summary, its status).
    if (reply.kind === 'answer' && reply.action !== 'list') void refresh()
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
  const timer = setInterval(() => {
    if (!disposed && root !== undefined && (deps.visible?.() ?? true)) void refresh()
  }, deps.refreshMs ?? BINDING_REFRESH_MS)
  void refresh()
  return {
    view: target,
    refresh,
    list: () => act({ action: 'list' }),
    continueWith: (design) => act({ action: 'continue', design }),
    create: (title, spec) => {
      const t = title.trim().slice(0, TITLE_MAX)
      if (t === '') return Promise.resolve()
      return act({ action: 'new', title: t, spec: spec.trim().slice(0, SPEC_MAX) })
    },
    variant: () => (current?.binding === undefined ? Promise.resolve() : act({ action: 'variant', design: current.binding.design })),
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
    dispose: () => {
      disposed = true
      clearInterval(timer)
      offRoot()
      offActivity()
    },
  }
}

/**
 * Wire the header's binding state to the focused conversation (the same faces as "Stop whole design").
 * @returns the controls and `dispose`.
 */
export function installDesignBindingClient(faces: DesignStopClientFaces): DesignBindingControls & { dispose(): void } {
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
  const bound = bindDesignBinding({ fetcher: faces.fetcher, root, activity, ...(faces.visible === undefined ? {} : { visible: faces.visible }) }, view)
  return {
    view,
    list: () => bound.list(),
    continueWith: (design) => bound.continueWith(design),
    create: (title, spec) => bound.create(title, spec),
    variant: () => bound.variant(),
    browse: (on) => { bound.browse(on) },
    dismiss: () => { bound.dismiss() },
    dispose: () => {
      for (const off of offs) off()
      bound.dispose()
      view.set(HIDDEN)
    },
  }
}

/** The Viewer scope a view asks for: `workspace` while browsing; otherwise the default (absent). */
export function viewerScopeOf(view: DesignBindingView): 'workspace' | undefined {
  return view.state === 'ready' && view.browsing ? 'workspace' : undefined
}

/** The bound design id a view names, if any. */
export function boundDesignOf(view: DesignBindingView): string | undefined {
  return view.state === 'ready' ? view.binding?.design : undefined
}

/** The designs offered by "Continue another design": the workspace's own designs other than the bound one. */
export function otherDesigns(designs: readonly DesignSummary[] | undefined, bound: string | undefined): DesignSummary[] {
  return (designs ?? []).filter(d => d.status !== 'historical' && d.id !== bound)
}

/**
 * The Command Center's team activity line (state: `design-stop.ts` `DesignActivity`): what the lead and its helpers
 * are doing now, from the Host's status answer only. Shown before the conversation's first scene; separate from the
 * Viewer's connection state and the simulation's own counters.
 */
export function teamActivityText(activity: { readonly rootRunning: boolean; readonly activeCount: number },
  t: (key: 'activity.lead' | 'stop.teamWorking.one' | 'stop.teamWorking.other' | 'stop.helpersStill.one' | 'stop.helpersStill.other') => string): string {
  if (activity.activeCount === 0) return t('activity.lead')
  const n = activity.activeCount
  const key = activity.rootRunning ? (n === 1 ? 'stop.teamWorking.one' : 'stop.teamWorking.other') : (n === 1 ? 'stop.helpersStill.one' : 'stop.helpersStill.other')
  return t(key).replace('{n}', String(n))
}
