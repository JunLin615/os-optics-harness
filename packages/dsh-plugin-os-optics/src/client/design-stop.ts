/**
 * "Stop all work in this conversation" in the workbench: what the focused conversation's team is doing, and the
 * stop for all of it.
 *
 * The conversation is the focused Session's top-level conversation (a helper Session shows its lead's design). The
 * Host route (`../design-stop-contract.ts`) is the source of truth: it lists the helpers still inside a turn and stops
 * them. The page asks it when the focused conversation changes, when the runtime's own Session status shows a change
 * in that conversation's tree, and every few seconds while something in it runs or the stop is in force (rarely
 * otherwise), only while the page is visible.
 *
 * The bar shows only while a helper works, while a command runs that the shell tool moved to the background at its time
 * limit (or right after a stop): a lead that works alone keeps the runtime's one-click Stop and nothing else.
 */
import {
  DESIGN_STOP_ROUTE, parseDesignStopAnswer, type DesignHelper, type DesignStatusAnswer, type DesignStopAnswer,
} from '../design-stop-contract.ts'
import type { Cell, Observable } from './observable.ts'
import type { DesignStopDict } from './design-stop-locales.ts'

/** What the workbench shows for the focused conversation. */
export type DesignStopView =
  | { readonly state: 'hidden' }
  | {
    /** Helpers are working, or a command they or the lead left in the background: the bar offers "Stop all work in this conversation". */
    readonly state: 'working'
    readonly rootSessionId: string
    readonly rootRunning: boolean
    readonly activeCount: number
    readonly names: readonly string[]
    /** Commands still running that the shell tool moved to the background at their time limit (absent: none). */
    readonly commands?: number
    /** Of the helpers, those that wait for a model that is away (absent: none). */
    readonly waitingCount?: number
    /** The stop request is in flight. */
    readonly busy: boolean
    /** The last stop left this many helpers running (still stopping or refused). */
    readonly notStopped: number
    /** The last stop request could not be made (network, Host refusal). */
    readonly error: boolean
  }
  | {
    /** The design is stopped and nothing runs: held until the user sends the conversation a new message. */
    readonly state: 'stopped'
    readonly rootSessionId: string
    /** Helpers the last stop from this page ended (undefined after a reload: the count is not known here). */
    readonly stoppedHelpers: number | undefined
    /** When the Host recorded the stop (a durable stop names it; absent from an earlier Host). */
    readonly stoppedAt?: string | undefined
    /** Background jobs of the conversation that still run (absent: none). */
    readonly backgroundJobs?: number
  }

/**
 * What the conversation's team is doing now, from the same status answer (the Command Center's activity line):
 * whether the lead is inside a turn and how many helpers are. Never inferred from anything else.
 */
export interface DesignActivity {
  readonly rootSessionId: string
  readonly rootRunning: boolean
  readonly activeCount: number
  readonly names: readonly string[]
  /** Of the helpers, those that wait for a model that is away (absent: none). */
  readonly waitingCount?: number
}

/** The status answer, with the durable stop time an answer may carry (`stoppedAt`, additive). */
export type StatusWithTime = DesignStatusAnswer & { readonly stoppedAt?: string | undefined }

/**
 * The activity a status answer reports, or undefined when nothing in the conversation runs.
 * @param status - the last status answer.
 */
export function designActivity(status: DesignStatusAnswer | undefined): DesignActivity | undefined {
  if (status === undefined || (!status.rootRunning && status.activeCount === 0)) return undefined
  return { rootSessionId: status.rootSessionId, rootRunning: status.rootRunning, activeCount: status.activeCount, names: helperNames(status.active), ...waitingOf(status) }
}

const waitingOf = ({ waitingCount }: DesignStatusAnswer): { waitingCount?: number } => (waitingCount === undefined ? {} : { waitingCount })

export const HIDDEN: DesignStopView = { state: 'hidden' }

/** Fast re-read while something in the conversation runs or the stop is in force. */
export const ACTIVE_REFRESH_MS = 2000
/** Safety re-read otherwise (a helper the Session list does not show). */
export const IDLE_REFRESH_MS = 15_000

/**
 * The view from the Host's last answers.
 * @param status - the last status answer for the focused conversation.
 * @param stop - this page's last stop answer for the same conversation, if any.
 * @param busy - a stop request is in flight.
 * @param error - the last stop request failed.
 */
export function designStopView(status: StatusWithTime | undefined, stop: DesignStopAnswer | undefined,
  busy: boolean, error: boolean): DesignStopView {
  if (status === undefined) return HIDDEN
  const lastStop = stop !== undefined && stop.rootSessionId === status.rootSessionId ? stop : undefined
  const commands = status.movedCommands ?? 0
  if (status.activeCount > 0 || commands > 0 || busy) {
    return {
      state: 'working', rootSessionId: status.rootSessionId, rootRunning: status.rootRunning,
      activeCount: status.activeCount, names: helperNames(status.active), busy, error,
      ...(commands === 0 ? {} : { commands }), ...waitingOf(status),
      notStopped: lastStop === undefined ? 0 : lastStop.counts.stopping + lastStop.counts.failed,
    }
  }
  if (status.stopped) {
    return {
      state: 'stopped', rootSessionId: status.rootSessionId, stoppedHelpers: lastStop?.counts.stopped,
      ...(status.stoppedAt === undefined ? {} : { stoppedAt: status.stoppedAt }),
      ...((status.backgroundJobs ?? 0) > 0 ? { backgroundJobs: status.backgroundJobs! } : {}),
    }
  }
  return HIDDEN
}

/** Up to three helper names for the bar's tooltip (the count is always complete). */
export function helperNames(active: readonly DesignHelper[]): string[] {
  return active.map(h => h.name).filter((n): n is string => n !== undefined).slice(0, 3)
}

export interface DesignStopDeps {
  readonly fetcher: typeof fetch
  /** The focused conversation (top-level Session id), or undefined. */
  readonly root: Observable<string | undefined>
  /**
   * A fingerprint of the runtime's own client-side view of the conversation's tree (who runs); a change re-reads the
   * Host at once, and a tree that runs keeps the fast re-read.
   */
  readonly activity: Observable<{ readonly key: string; readonly running: boolean }>
  readonly visible?: () => boolean
  readonly activeMs?: number
  readonly idleMs?: number
  /** Timer seam for tests. */
  readonly now?: () => number
}

async function call(fetcher: typeof fetch, action: 'status' | 'stop', rootSessionId: string):
  Promise<StatusWithTime | DesignStopAnswer | undefined> {
  try {
    const response = await fetcher(DESIGN_STOP_ROUTE, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action, rootSessionId }),
      credentials: 'same-origin',
      cache: 'no-store',
    })
    if (!response.ok) return undefined
    const body: unknown = await response.json()
    const answer = parseDesignStopAnswer(body)
    // A durable stop's time (additive field): kept beside the checked answer.
    const at = (body as { stoppedAt?: unknown } | null)?.stoppedAt
    return answer?.kind === 'status' && typeof at === 'string' && at.length <= 64 ? { ...answer, stoppedAt: at } : answer
  } catch {
    return undefined
  }
}

export interface DesignStopControls {
  readonly view: Observable<DesignStopView>
  /** What the focused conversation's lead and helpers are doing now (undefined: nothing runs, or not known). */
  readonly activity?: Observable<DesignActivity | undefined>
  /** Stop all work in the focused conversation (no-op while a stop runs or when nothing is focused). */
  stop(): Promise<void>
}

/**
 * Follow the focused conversation's team into `target`.
 * @returns the controls, `refresh` and `dispose`.
 */
export function bindDesignStop(deps: DesignStopDeps, target: Cell<DesignStopView>, activityTarget?: Cell<DesignActivity | undefined>):
  DesignStopControls & { refresh(): Promise<void>; dispose(): void } {
  let disposed = false
  let status: StatusWithTime | undefined
  /** What became of each conversation's stop request: the user may open another conversation before the answer. */
  const stops = new Map<string, { readonly busy: boolean; readonly answer?: DesignStopAnswer | undefined; readonly error: boolean }>()
  let generation = 0
  let lastRead = 0
  const now = deps.now ?? Date.now
  const publish = (): void => {
    if (disposed) return
    const root = deps.root.getSnapshot()
    const last = root === undefined ? undefined : stops.get(root)
    const next = status !== undefined && status.rootSessionId === root
      ? designStopView(status, last?.answer, last?.busy ?? false, last?.error ?? false) : HIDDEN
    if (JSON.stringify(next) !== JSON.stringify(target.getSnapshot())) target.set(next)
    if (activityTarget !== undefined) {
      const activity = status !== undefined && status.rootSessionId === root ? designActivity(status) : undefined
      if (JSON.stringify(activity) !== JSON.stringify(activityTarget.getSnapshot())) activityTarget.set(activity)
    }
  }
  const refresh = async (): Promise<void> => {
    const root = deps.root.getSnapshot()
    if (disposed || root === undefined) return
    const asked = ++generation
    lastRead = now()
    const answer = await call(deps.fetcher, 'status', root)
    // A newer read or a stop decides; an unreadable answer keeps the last one.
    if (disposed || asked !== generation || answer?.kind !== 'status' || deps.root.getSnapshot() !== root) return
    status = answer
    // The outcome belongs to this stop only: once the user wrote again, it is history.
    if (!answer.stopped && answer.activeCount === 0 && stops.get(root)?.busy !== true) stops.delete(root)
    publish()
  }
  const stop = async (): Promise<void> => {
    const root = deps.root.getSnapshot()
    if (disposed || root === undefined || stops.get(root)?.busy === true) return
    const before = stops.get(root)?.answer
    stops.set(root, { busy: true, answer: before, error: false })
    generation++
    publish()
    const answer = await call(deps.fetcher, 'stop', root)
    stops.set(root, answer?.kind === 'stop' ? { busy: false, answer, error: false } : { busy: false, answer: before, error: true })
    if (disposed || deps.root.getSnapshot() !== root) return
    publish()
    await refresh()
  }
  const offRoot = deps.root.subscribe(() => {
    status = undefined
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
  const tick = (): void => {
    if (disposed || deps.root.getSnapshot() === undefined || !(deps.visible?.() ?? true)) return
    const hot = stops.get(deps.root.getSnapshot()!)?.busy === true || deps.activity.getSnapshot().running || status?.rootRunning === true
      || (status?.activeCount ?? 0) > 0 || (status?.movedCommands ?? 0) > 0 || status?.stopped === true
    if (hot || now() - lastRead >= (deps.idleMs ?? IDLE_REFRESH_MS)) void refresh()
  }
  const timer = setInterval(tick, deps.activeMs ?? ACTIVE_REFRESH_MS)
  void refresh()
  return {
    view: target,
    ...(activityTarget === undefined ? {} : { activity: activityTarget }),
    stop,
    refresh,
    dispose: () => {
      disposed = true
      clearInterval(timer)
      offRoot()
      offActivity()
    },
  }
}

/** One Session row as the runtime's client Session list keeps it (the subset read here). */
export interface TreeRow { readonly origin?: string; readonly parentId?: string; readonly running?: boolean }

/**
 * The client-side fingerprint of a conversation's tree: which of its Sessions (the lead and every Session whose
 * subagent parents lead to it) the runtime's client shows running. Only a hint for when to ask the Host.
 * @param root - the conversation.
 * @param byId - the client Session list's rows.
 * @param runningOf - the live Session status (undefined: not known), which wins over the row.
 */
export function treeActivity(root: string | undefined, byId: Readonly<Record<string, TreeRow | undefined>>,
  runningOf: (id: string) => boolean | undefined): { key: string; running: boolean } {
  if (root === undefined) return { key: '', running: false }
  const ids: string[] = []
  for (const id of Object.keys(byId)) {
    if (id === root || rootOf(id, byId) === root) {
      if (runningOf(id) ?? byId[id]?.running === true) ids.push(id)
    }
  }
  ids.sort()
  return { key: `${root}|${ids.join(',')}`, running: ids.length > 0 }
}

function rootOf(id: string, byId: Readonly<Record<string, TreeRow | undefined>>): string {
  const seen = new Set<string>([id])
  let current = id
  let row = byId[current]
  while (row !== undefined && row.origin === 'subagent' && typeof row.parentId === 'string' && row.parentId !== ''
    && !seen.has(row.parentId)) {
    current = row.parentId
    seen.add(current)
    row = byId[current]
  }
  return current
}

/** The runtime faces the workbench client hands to {@link installDesignStopClient}. */
export interface DesignStopClientFaces {
  readonly fetcher: typeof fetch
  /** The focused Session and its conversation (`conversationId`: the top-level Session of a helper). */
  readonly focus: Observable<{ readonly target?: { readonly sessionId: string; readonly conversationId?: string } | undefined }>
  /** The runtime's client Session list (`ctx.sessions.list`). */
  readonly sessions: Observable<{ readonly byId: Readonly<Record<string, TreeRow | undefined>> }>
  /** The runtime's live Session status (`ctx.uiSession.sessionStatus`). */
  readonly sessionStatus: Observable<ReadonlyMap<string, { readonly running?: boolean | undefined }>>
  readonly visible?: () => boolean
  readonly cell: <T>(initial: T) => Cell<T>
}

/**
 * Wire the bar's state to the focused conversation: its root follows the focus, its activity hint follows the
 * runtime's Session list and status.
 * @returns the controls and `dispose`.
 */
export function installDesignStopClient(faces: DesignStopClientFaces): DesignStopControls & { dispose(): void } {
  const rootNow = (): string | undefined => {
    const target = faces.focus.getSnapshot().target
    return target === undefined ? undefined : target.conversationId ?? target.sessionId
  }
  const root = faces.cell<string | undefined>(rootNow())
  const activityNow = () => treeActivity(root.getSnapshot(), faces.sessions.getSnapshot().byId,
    id => faces.sessionStatus.getSnapshot().get(id)?.running)
  const activity = faces.cell(activityNow())
  const syncActivity = (): void => {
    const next = activityNow()
    const current = activity.getSnapshot()
    if (next.key !== current.key || next.running !== current.running) activity.set(next)
  }
  const offs = [
    faces.focus.subscribe(() => { root.set(rootNow()); syncActivity() }),
    faces.sessions.subscribe(syncActivity),
    faces.sessionStatus.subscribe(syncActivity),
  ]
  const view = faces.cell<DesignStopView>(HIDDEN)
  const team = faces.cell<DesignActivity | undefined>(undefined)
  const bound = bindDesignStop({ fetcher: faces.fetcher, root, activity, ...(faces.visible === undefined ? {} : { visible: faces.visible }) }, view, team)
  return {
    view,
    activity: team,
    stop: () => bound.stop(),
    dispose: () => {
      for (const off of offs) off()
      bound.dispose()
      view.set(HIDDEN)
      team.set(undefined)
    },
  }
}

export type DesignStopT = (key: keyof DesignStopDict) => string

export const plural = (t: DesignStopT, base: 'stop.teamWorking' | 'stop.helpersStill' | 'stop.notStopped' | 'stop.stoppedCount' | 'stop.background' | 'stop.commands' | 'stop.waiting' | 'stop.someWait', n: number): string =>
  t(`${base}.${n === 1 ? 'one' : 'other'}` as keyof DesignStopDict).replace('{n}', String(n))

type Team = Pick<DesignActivity, 'rootRunning' | 'activeCount' | 'waitingCount'>
/** Whether helpers are all that runs, and each waits for the model. */
export const teamWaits = ({ rootRunning, activeCount, waitingCount = 0 }: Team): boolean => !rootRunning && waitingCount > 0 && waitingCount >= activeCount

/** What the lead and its helpers do, for the bar and the Command Center's activity line. */
export function teamText(team: Team, t: DesignStopT): string {
  const { rootRunning, activeCount, waitingCount = 0 } = team
  if (teamWaits(team)) return plural(t, 'stop.waiting', waitingCount)
  const text = plural(t, rootRunning ? 'stop.teamWorking' : 'stop.helpersStill', activeCount)
  return waitingCount === 0 ? text : text + plural(t, 'stop.someWait', waitingCount)
}

/** The bar's sentence for a view (exported for tests). */
export function designStopText(view: DesignStopView, t: DesignStopT): string {
  switch (view.state) {
    case 'hidden': return ''
    case 'working':
      if (view.activeCount > 0) return teamText(view, t)
      // (nothing left while the stop is still answering)
      return view.commands === undefined ? t('stop.stopping') : plural(t, 'stop.commands', view.commands)
    case 'stopped': return view.stoppedHelpers === undefined || view.stoppedHelpers === 0
      ? t('stop.stopped')
      : plural(t, 'stop.stoppedCount', view.stoppedHelpers)
  }
}
