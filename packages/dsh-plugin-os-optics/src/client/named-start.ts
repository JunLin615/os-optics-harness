/**
 * A start that names a folder (`launch.sh --workspace DIR`) opens that folder's workspace.
 *
 * The runtime's page restores the conversation this browser showed last, which can belong to another project. The OS
 * Optics launcher registers DIR and marks the link it opens: `#os-optics-open=<workspace id>.<this start>`
 * (`workspace_link` in os-optics-agent `oso_launcher.py`). The browser keeps that fragment over the sign-in's redirect,
 * so only the page of that link has it: a tab that was already open, a second tab and a start without `--workspace`
 * have none. The page takes the mark out of its address, so a reload stays where the user is, and remembers it, so the
 * same link followed again from the browser's history does not jump either.
 */

/** Marks this browser followed, newest first. */
export const FOLLOWED_KEY = 'osOptics.namedStarts'
const FOLLOWED_MAX = 50
/** The runtime's saved selection, which it restores at page load (`dsh-client-ui-workspace`, `restoreSelection`). */
const SELECTION_KEY = 'dsh.sessions.current'
const MARK = /^#os-optics-open=(([A-Za-z0-9_-]{1,64})\.[A-Za-z0-9_-]{8,64})$/

interface SessionRow {
  readonly blank: boolean
  readonly updatedAt: number
  readonly origin?: string | undefined
  readonly parentId?: string | undefined
}
interface Lists {
  readonly workspaces: {
    readonly phase: string
    readonly items: readonly { readonly workspaceId: string; readonly sessionIds: readonly string[] }[]
    readonly archivedSessionIds: readonly string[]
  }
  readonly sessions: { readonly phase: string; readonly byId: Readonly<Record<string, SessionRow | undefined>> }
}
interface Source<T> { getSnapshot(): T; subscribe(listener: () => void): () => void }

/** What a named start needs of the page and the runtime. */
export interface NamedStartFaces {
  readonly hash: () => string
  /** Take the fragment out of the address, without a history entry. */
  readonly clearHash: () => void
  readonly storage: Pick<Storage, 'getItem' | 'setItem'> | undefined
  readonly workspaces: Source<Lists['workspaces']>
  readonly sessions: Source<Lists['sessions']>
  readonly openSession: (sessionId: string) => void
  /** Open the workspace's new conversation. */
  readonly openWorkspace: (workspaceId: string) => void
}

function readJson(storage: NamedStartFaces['storage'], key: string): unknown {
  try { return JSON.parse(storage?.getItem(key) ?? 'null') as unknown } catch { return undefined }
}

/** Whether this browser follows the mark for the first time; it is remembered. */
function firstTime(storage: NamedStartFaces['storage'], mark: string): boolean {
  const read = readJson(storage, FOLLOWED_KEY)
  const followed = Array.isArray(read) ? read as unknown[] : []
  if (followed.includes(mark)) return false
  try { storage?.setItem(FOLLOWED_KEY, JSON.stringify([mark, ...followed].slice(0, FOLLOWED_MAX))) } catch { /* the address is still cleared */ }
  return true
}

/**
 * Where a named start goes.
 * @param workspaceId - the named workspace.
 * @param restored - the conversation the runtime restores, if any.
 * @param lists - the runtime's workspaces and Sessions.
 * @returns the conversation to open, `new` for a new one, or undefined to stay (it is already there, or is gone).
 */
export function namedDestination(workspaceId: string, restored: string | undefined, { workspaces, sessions }: Lists): { readonly sessionId: string } | 'new' | undefined {
  const workspace = workspaces.items.find(w => w.workspaceId === workspaceId)
  if (workspace === undefined) return undefined
  const usable = workspace.sessionIds.filter(id => sessions.byId[id] !== undefined && !workspaces.archivedSessionIds.includes(id))
  // A helper's conversation belongs to the workspace of the conversation that started it.
  let shown = restored
  for (const seen = new Set<string>(); shown !== undefined && !seen.has(shown);) {
    if (usable.includes(shown)) return undefined
    seen.add(shown)
    shown = sessions.byId[shown]?.parentId
  }
  let latest: { readonly sessionId: string; readonly at: number } | undefined
  for (const sessionId of usable) {
    const row = sessions.byId[sessionId]!
    if (row.blank || row.origin === 'subagent' || row.origin === 'side') continue
    if (latest === undefined || row.updatedAt > latest.at) latest = { sessionId, at: row.updatedAt }
  }
  return latest === undefined ? 'new' : { sessionId: latest.sessionId }
}

/**
 * Follow the mark of this page's address, once the runtime has its lists. The runtime restores its conversation at the
 * same moment and notifies the lists while it does, so this runs after the current call stack: by then the restoration
 * has set its conversation or sent its request, and this navigation supersedes either.
 * @param faces - the page and the runtime.
 * @returns the disposer.
 */
export function followNamedStart(faces: NamedStartFaces): () => void {
  const [, mark, workspaceId] = MARK.exec(faces.hash()) ?? []
  if (mark === undefined || workspaceId === undefined) return () => undefined
  let state: 'waiting' | 'following' | 'stopped' = 'waiting'
  let off: (() => void)[] = []
  const follow = (): void => {
    if (state === 'stopped') return
    const lists: Lists = { workspaces: faces.workspaces.getSnapshot(), sessions: faces.sessions.getSnapshot() }
    faces.clearHash()
    if (!firstTime(faces.storage, mark)) return
    const saved = (readJson(faces.storage, SELECTION_KEY) as { sessionId?: unknown } | null | undefined)?.sessionId
    const to = namedDestination(workspaceId, typeof saved === 'string' ? saved : undefined, lists)
    if (to === 'new') faces.openWorkspace(workspaceId)
    else if (to !== undefined) faces.openSession(to.sessionId)
  }
  const check = (): void => {
    if (state !== 'waiting' || faces.workspaces.getSnapshot().phase !== 'ready' || faces.sessions.getSnapshot().phase !== 'ready') return
    state = 'following'
    for (const f of off.splice(0)) f()
    queueMicrotask(follow)
  }
  off = [faces.workspaces.subscribe(check), faces.sessions.subscribe(check)]
  check()
  return () => {
    state = 'stopped'
    for (const f of off.splice(0)) f()
  }
}
