/**
 * Host half of the project Viewers (contract C10, `workspace-viewer-contract.ts`): one exact route on the runtime's
 * authenticated `/api` channel (owner only, like Test connection) through which each workbench window holds a lease
 * on the project it shows, and the list of leased projects the OS Optics launcher serves
 * (`oso/run/viewer-requests.json`).
 *
 * - A lease names the focused Session's workspace folder; the Host resolves it in the runtime's own workspace list
 *   and lists that record's folder (and id), so only a folder the user opened as a workspace is ever listed.
 * - A lease ends when its window gives it back (Chat Only), when nobody renewed
 *   it for LEASE_TTL_MS (the window closed or shows another project), or when its workspace leaves the list. A
 *   project is listed while any lease on it lasts; at most VIEWER_REQUEST_MAX, the most recently renewed first.
 * - The launcher takes a project it gave up on (`failed`, `off`, `refused`) up again only after it saw it off the list.
 *   So a retry, or a new lease on such a project, keeps it off the list until the launcher's status has dropped it.
 * - The Host writes the list atomically and reads the launcher's status back; it starts, stops and reads no process.
 *   Without a data folder (a plain runtime without the OS Optics launcher) or without a running launcher, the answer
 *   says `service: 'none'`.
 * - A plugin refresh keeps the list: the next Host adopts it, and leases that are not renewed end as usual.
 */
import { existsSync, readFileSync, unlinkSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import {
  HOLDER, LEASE_TTL_MS, VIEWER_REQUEST_MAX, VIEWER_REQUESTS_REL, VIEWER_REQUESTS_SCHEMA, VIEWER_STATUS_REL, VIEWER_STATUS_SCHEMA,
  WORKSPACE_VIEWER_PATH, samePlace, type ProjectViewerAnswer, type ProjectViewerState,
} from './workspace-viewer-contract.ts'
import { importEnv, writeJsonAtomic } from './import-files.ts'
import { workspaceDirectory, type EnvironmentsFace, type RegistryWorkspace } from './workspace-directory.ts'

/** How often leases are checked for their end (and workspaces for their removal). */
export const SWEEP_MS = 15_000

/** One leased project. */
interface Leased {
  readonly workspaceId: string
  readonly path: string
  /** Lease holder -> when it last renewed (ms). */
  readonly holders: Map<string, number>
}

/** What the list keeper needs from its surroundings (injected, so it runs under `node --test`). */
export interface LeaseDeps {
  /** The data folder, or undefined without one. */
  readonly dataDir: string | undefined
  readonly now?: () => number
  /** Compare paths as Windows paths. */
  readonly windows?: boolean
  /** Whether a process runs (the launcher's pid); `process.kill(pid, 0)` by default. */
  readonly alive?: (pid: number) => boolean
  /** Whether a workspace id is still in the runtime's list (undefined: unknown, keep). */
  readonly registered?: (workspaceId: string) => boolean | undefined
}

/** A status entry as the launcher writes it. */
interface StatusEntry { readonly path: string; readonly state: string; readonly code?: string; readonly reason?: string }

/** The launcher does nothing more about a project in one of these states while it stays listed. */
const GIVEN_UP = new Set<string>(['failed', 'off', 'refused'])

const STATUS_STATES = new Set<ProjectViewerState>(['starting', 'running', 'reused', 'off', 'refused', 'failed'])

function readJson(file: string): unknown {
  try { return JSON.parse(readFileSync(file, 'utf8')) as unknown } catch { return undefined }
}

const defaultAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/** The leases of this Host and the request file they make. */
export class ProjectLeases {
  private readonly leased = new Map<string, Leased>()
  /** Leased projects kept off the list until the launcher's status has dropped them (see `retry`). */
  private readonly withheld = new Set<string>()
  private written: string | undefined
  private readonly deps: LeaseDeps

  constructor(deps: LeaseDeps) {
    this.deps = deps
  }

  private now(): number { return (this.deps.now ?? Date.now)() }
  private get windows(): boolean { return this.deps.windows ?? process.platform === 'win32' }
  private key(path: string): string { return this.windows ? path.replace(/\//g, '\\').toLowerCase() : path }

  /**
   * Take over the list a previous Host of this app run wrote (a plugin refresh): each listed project gets one lease
   * that ends after LEASE_TTL_MS unless a window renews it.
   */
  adopt(): void {
    if (this.deps.dataDir === undefined) return
    const doc = readJson(join(this.deps.dataDir, VIEWER_REQUESTS_REL)) as { schema?: unknown; v?: unknown; workspaces?: unknown } | undefined
    if (doc?.schema !== VIEWER_REQUESTS_SCHEMA || doc.v !== 1 || !Array.isArray(doc.workspaces)) return
    const at = this.now()
    for (const item of doc.workspaces.slice(0, VIEWER_REQUEST_MAX) as Array<{ path?: unknown; workspace_id?: unknown }>) {
      if (typeof item?.path !== 'string' || !isAbsolute(item.path) || typeof item.workspace_id !== 'string') continue
      this.leased.set(this.key(item.path), { workspaceId: item.workspace_id, path: item.path, holders: new Map([['adopted', at]]) })
    }
    this.written = this.serialize()
  }

  /**
   * Renew (or start) a holder's lease on a workspace.
   * @param workspaceId - the workspace id.
   * @param path - its folder, from the runtime's list.
   * @param holder - the lease holder.
   */
  want(workspaceId: string, path: string, holder: string): void {
    const key = this.key(path)
    let entry = this.leased.get(key)
    if (entry === undefined) {
      entry = { workspaceId, path, holders: new Map() }
      this.leased.set(key, entry)
      // The launcher may not have seen yet that the last lease ended: its old answer must not stand for this one.
      if (this.givenUp(path)) this.withheld.add(key)
    }
    entry.holders.set(holder, this.now())
    // The newest leases win: the least recently renewed project leaves the list.
    while (this.leased.size > VIEWER_REQUEST_MAX) {
      const oldest = [...this.leased.entries()].sort((a, b) => last(a[1]) - last(b[1]))[0]!
      this.leased.delete(oldest[0])
    }
    this.flush()
  }

  /**
   * Renew a lease and have the launcher try again, when it gave up on this project.
   * @param workspaceId - the workspace id.
   * @param path - its folder, from the runtime's list.
   * @param holder - the lease holder.
   */
  retry(workspaceId: string, path: string, holder: string): void {
    if (this.givenUp(path)) this.withheld.add(this.key(path))
    this.want(workspaceId, path, holder)
  }

  private givenUp(path: string): boolean {
    return GIVEN_UP.has(this.launcherStatus()?.of(path)?.state ?? '')
  }

  /**
   * Give a holder's lease back (Chat Only, its pool went away). Other holders keep the project listed.
   * @param path - the workspace folder.
   * @param holder - the lease holder.
   */
  release(path: string, holder: string): void {
    const entry = this.leased.get(this.key(path))
    if (entry === undefined) return
    entry.holders.delete(holder)
    if (entry.holders.size === 0) this.leased.delete(this.key(path))
    this.flush()
  }

  /** End leases nobody renewed and drop workspaces that left the runtime's list. */
  sweep(): void {
    const now = this.now()
    for (const [key, entry] of this.leased) {
      for (const [holder, at] of entry.holders) if (now - at >= LEASE_TTL_MS) entry.holders.delete(holder)
      if (entry.holders.size === 0 || this.deps.registered?.(entry.workspaceId) === false) this.leased.delete(key)
    }
    this.flush()
  }

  /** Whether a workspace folder is listed now. */
  listed(path: string): boolean { return this.leased.has(this.key(path)) && !this.withheld.has(this.key(path)) }

  /** The folders listed now, newest lease first. */
  list(): string[] {
    return this.entries().map(e => e.path)
  }

  private entries(): Leased[] {
    return [...this.leased].filter(([key]) => !this.withheld.has(key)).map(([, entry]) => entry).sort((a, b) => last(b) - last(a))
  }

  private serialize(): string {
    return JSON.stringify(this.entries().map(e => ({ path: e.path, workspace_id: e.workspaceId })))
  }

  private flush(): void {
    const dataDir = this.deps.dataDir
    if (dataDir === undefined) return
    if (this.withheld.size > 0) {
      const status = this.launcherStatus()
      for (const key of this.withheld) {
        const entry = this.leased.get(key)
        if (entry === undefined || status?.of(entry.path) === undefined) this.withheld.delete(key)
      }
    }
    const text = this.serialize()
    const file = join(dataDir, VIEWER_REQUESTS_REL)
    // Unchanged list: nothing to write, unless the launcher removed the file meanwhile (a start clears an earlier
    // start's list, which this Host may have adopted), so a listed project is always on file.
    const empty = text === '[]'
    if (text === this.written && (empty || existsSync(file))) return
    if (empty) {
      try { unlinkSync(file) } catch { /* nothing listed */ }
    } else {
      writeJsonAtomic(file, { schema: VIEWER_REQUESTS_SCHEMA, v: 1, workspaces: JSON.parse(text) as unknown }, { sync: false })
    }
    this.written = text
  }

  /** The running launcher's status file, or undefined without a running launcher. */
  private launcherStatus(): { readonly startup: unknown; of(path: string): StatusEntry | undefined } | undefined {
    const dataDir = this.deps.dataDir
    if (dataDir === undefined) return undefined
    const doc = readJson(join(dataDir, VIEWER_STATUS_REL)) as { schema?: unknown; v?: unknown; pid?: unknown; startup?: unknown; workspaces?: unknown } | undefined
    if (doc?.schema !== VIEWER_STATUS_SCHEMA || doc.v !== 1 || typeof doc.pid !== 'number' || !(this.deps.alive ?? defaultAlive)(doc.pid)) {
      return undefined
    }
    const entries = Array.isArray(doc.workspaces) ? doc.workspaces as StatusEntry[] : []
    return { startup: doc.startup, of: path => entries.find(w => typeof w?.path === 'string' && samePlace(w.path, path, this.windows)) }
  }

  /**
   * What the launcher says about a workspace folder.
   * @param path - the workspace folder.
   * @returns the answer for the client.
   */
  answer(path: string): ProjectViewerAnswer {
    const status = this.launcherStatus()
    if (status === undefined) return { service: 'none' }
    if (typeof status.startup === 'string' && samePlace(status.startup, path, this.windows)) return { service: 'running', state: 'startup' }
    if (this.withheld.has(this.key(path))) return { service: 'running', state: 'requested' }
    const found = status.of(path)
    if (found === undefined || !STATUS_STATES.has(found.state as ProjectViewerState)) {
      return { service: 'running', state: this.listed(path) ? 'requested' : 'released' }
    }
    return {
      service: 'running',
      state: found.state as ProjectViewerState,
      ...(typeof found.code === 'string' ? { code: found.code.slice(0, 80) } : {}),
      ...(typeof found.reason === 'string' ? { reason: found.reason.slice(0, 500) } : {}),
    }
  }
}

function last(entry: Leased): number {
  let latest = 0
  for (const at of entry.holders.values()) latest = Math.max(latest, at)
  return latest
}

type Method = 'GET' | 'POST'
interface FetchRoute {
  readonly path: string
  readonly methods: readonly Method[]
  readonly requestBody: 'buffered'
  readonly fetch: (request: Request) => Promise<Response>
}
type WorkspaceFace = RegistryWorkspace
interface RegistryFace {
  get(id: string): WorkspaceFace | undefined
  /** Rejects when the folder is not there. */
  resolveByPath(path: string): Promise<WorkspaceFace | undefined>
  list?(): readonly WorkspaceFace[]
  readonly environments: EnvironmentsFace
}
interface Child {
  connection: { fetch: { register(route: FetchRoute): () => Promise<void> } }
  workspaceRegistry: RegistryFace
  effect(execute: () => () => void): unknown
}

export interface WorkspaceViewerHostContext {
  inject(names: string[], callback: (ctx: Child) => void): unknown
  effect(execute: () => () => void): unknown
  readonly logger?: { warn(message: string): void }
}

const json = (status: number, body: unknown): Response => Response.json(body, { status, headers: { 'cache-control': 'no-store' } })

/**
 * Answer one lease request (`POST {workspace_path, holder, want, retry?}`).
 * @param leases - the list keeper.
 * @param registry - the runtime's workspace list, when available.
 * @param request - the request.
 * @param lost - whether a workspace folder no longer holds the work of its conversations.
 * @returns the response.
 */
export async function leaseRequest(leases: ProjectLeases, registry: RegistryFace | undefined, request: Request,
  lost: (workspace: string) => boolean = () => false): Promise<Response> {
  let b: unknown
  try { b = await request.json() } catch { return json(400, { error: 'bad-request' }) }
  const body = b as { workspace_path?: unknown; holder?: unknown; want?: unknown; retry?: unknown } | null
  if (body === null || typeof body !== 'object' || typeof body.workspace_path !== 'string' || body.workspace_path.length > 4096
    || !isAbsolute(body.workspace_path) || typeof body.holder !== 'string' || !HOLDER.test(body.holder) || typeof body.want !== 'boolean'
    || (body.retry !== undefined && typeof body.retry !== 'boolean')) {
    return json(400, { error: 'bad-request' })
  }
  if (registry === undefined) return json(409, { error: 'unavailable' })
  const asked = body.workspace_path
  let workspace: WorkspaceFace | undefined
  let missing = false
  try { workspace = await registry.resolveByPath(asked) } catch {
    workspace = registry.list?.().find((w) => {
      const folder = workspaceDirectory(registry.environments, w)
      return folder !== undefined && samePlace(folder, asked, process.platform === 'win32')
    })
    missing = true
  }
  const folder = workspaceDirectory(registry.environments, workspace)
  if (workspace === undefined || folder === undefined || !isAbsolute(folder) || typeof workspace.id !== 'string') {
    return json(404, { error: 'unknown-workspace' })
  }
  const path = resolve(folder)
  // The OS Optics workspace has the launcher's own Viewer: it never takes one of the project slots.
  if (body.want && leases.answer(path).state === 'startup') return json(200, leases.answer(path))
  // A project folder that is gone, or that is there without its designs (made again empty, another one in its place), is
  // not listed: its Viewer would fill it with an empty store and say nothing about where the designs are.
  if (body.want && (missing || lost(path))) {
    leases.release(path, body.holder)
    const answer = leases.answer(path)
    return json(200, answer.service === 'none' ? answer : { service: 'running', state: 'refused', code: 'PROJECT_MISSING' } satisfies ProjectViewerAnswer)
  }
  if (body.want && body.retry === true) leases.retry(workspace.id, path, body.holder)
  else if (body.want) leases.want(workspace.id, path, body.holder)
  else leases.release(path, body.holder)
  return json(200, leases.answer(path))
}

/**
 * Install the route and the list keeper.
 * @param ctx - the plugin's Host context.
 * @param env - the Host environment (`OS_OPTICS_DATA_DIR`).
 * @param lost - whether a workspace folder no longer holds the work of its conversations.
 * @returns the list keeper.
 */
export function installWorkspaceViewer(ctx: WorkspaceViewerHostContext, env: Readonly<Record<string, string | undefined>>,
  lost?: (workspace: string) => boolean): ProjectLeases {
  let registry: RegistryFace | undefined
  const leases = new ProjectLeases({
    dataDir: importEnv(env).dataDir,
    registered: id => (registry === undefined ? undefined : registry.get(id) !== undefined),
  })
  leases.adopt()
  ctx.effect(() => {
    const timer = setInterval(() => {
      // An error here would end the whole Host. The list is written again with the next sweep or lease.
      try { leases.sweep() } catch (error) {
        ctx.logger?.warn(`os-optics project Viewers: the list could not be written: ${error instanceof Error ? error.message : String(error)}`)
      }
    }, SWEEP_MS)
    timer.unref?.()
    return () => { clearInterval(timer) }
  })
  ctx.inject(['workspaceRegistry'], (child) => {
    child.effect(() => {
      registry = child.workspaceRegistry
      return () => { if (registry === child.workspaceRegistry) registry = undefined }
    })
  })
  ctx.inject(['connection'], (child) => {
    child.effect(() => {
      const dispose = child.connection.fetch.register({
        path: WORKSPACE_VIEWER_PATH,
        methods: ['POST'],
        requestBody: 'buffered',
        fetch: request => leaseRequest(leases, registry, request, lost),
      })
      return () => { void dispose() }
    })
  })
  return leases
}
