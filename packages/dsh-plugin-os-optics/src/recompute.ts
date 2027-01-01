/**
 * Host half of the Live page's "Recompute in the app" (os-optics-kit#250; `recompute-contract.ts`): one exact route on
 * the runtime's authenticated `/api` channel (owner only), through which the workbench client asks whether a
 * recomputation could run now (`check`), starts it once the user confirmed (`start`) and follows it to its end
 * (`status`).
 *
 * What the Host runs is the Kit's own `live run` for one finished attempt, with the request's argument list: the
 * packaged app's own Kit (`resolveKitCommand`, as the team observer's Kit calls), started directly with the list as
 * its arguments (no shell, so no word of it is ever read as shell syntax), in the folder of the workspace the Viewer
 * serves. Nothing in the request is trusted: the list must be a `live run` the contract's allow-list accepts, the
 * workspace must be one the runtime lists, and every path in the list (the Project, the run directory, the channel,
 * the Engine's output file, catalog and pattern folder) must stay inside that workspace as the OS resolves it: no path
 * may hold a `..` segment (the OS follows a link before it applies `..`), and the deepest part of each path that
 * exists is resolved with its links followed, a link that points nowhere counting as outside. `start` checks all of
 * this again, right before the Kit starts, whatever `check` found. A `--session` in the list must be the workbench's
 * own conversation. One recomputation
 * runs at a time (`BUSY`). The Host refuses with `WORKSPACE_READ_ONLY` while the focused conversation's permission mode
 * is Read Only, while the workbench browses every design read-only, or when the workspace folder cannot be written;
 * with `KIT_UNAVAILABLE` when there is no Kit to run.
 *
 * A run that exits 0 has `finished`; so has one that exits 1 or 2 after its Engine calculation completed (a target
 * that is not met: the new attempt's own result says so). Any other end is `failed`, with the Kit's refusal or the
 * last line it printed as the message.
 *
 * What the Host does not check (harness#170), because the route is the owner's own: the confirmation is the workbench
 * client's dialog, and `start` needs no earlier `check` and carries no token from one, so a caller of the route can
 * start a recomputation the user never saw (only the owner reaches the route, and the owner can run the Kit). `start`
 * checks everything `check` does again. `browsing` is the client's word: the Host cannot see what the workbench
 * shows, so it can only refuse more (the permission mode and the folder's writability are the Host's own checks). The
 * paths are resolved right before the Kit starts, but the Kit resolves them again itself: something that can write
 * in the workspace and swaps a folder for a link in that moment can still race it.
 */
import { spawn } from 'node:child_process'
import { constants } from 'node:fs'
import { access, lstat as fsLstat, realpath as fsRealpath } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import {
  RECOMPUTE_ARG_MAX, RECOMPUTE_ARGV_MAX, RECOMPUTE_PATH, REQUEST_ID, SESSION_ID, goesUp, parseRunArguments, statusMessage,
  type RecomputeAnswer, type RunArguments,
} from './recompute-contract.ts'
import { kitProcessEnv, resolveKitCommand, type KitCommand, type KitLaunch } from './team-observer.ts'
import { workspaceDirectory, type EnvironmentsFace, type RegistryWorkspace } from './workspace-directory.ts'

/** How long one recomputation may run before it is stopped. */
export const RECOMPUTE_TIMEOUT_MS = 60 * 60_000
/** Ended runs whose state is kept for `status`. */
const KEPT = 16
/** Most bytes of stdout read for the run's summary, and of stderr kept for its message. */
const STDOUT_MAX = 8 * 1024 * 1024
const STDERR_MAX = 64 * 1024

/** How one run ended. */
export interface ProcessEnd { readonly exit: number | string | null; readonly stdout: string; readonly stderr: string }
/** Starts one program without a shell; `stop` ends it. */
export type RunProcess = (file: string, args: readonly string[], options: { cwd: string; env: NodeJS.ProcessEnv; timeoutMs: number }) =>
  { readonly done: Promise<ProcessEnd>; stop(): void }

type WorkspaceFace = RegistryWorkspace
/** The runtime's workspace list. */
export interface RegistryFace {
  /** Rejects when the folder is not there. */
  resolveByPath(path: string): Promise<WorkspaceFace | undefined>
  readonly environments: EnvironmentsFace
}

/** What the Host needs from its surroundings (injected, so it runs under `node --test`). */
export interface RecomputeDeps {
  readonly registry: () => RegistryFace | undefined
  /** The Host environment (PATH, OS_OPTICS_ROOT). */
  readonly env: NodeJS.ProcessEnv
  readonly platform?: NodeJS.Platform
  /** How the Kit is started; `resolveKitCommand` by default. */
  readonly kit?: () => Promise<KitCommand>
  readonly run?: RunProcess
  /** Whether a Session runs read-only (its permission mode); never by default. */
  readonly readOnly?: (sessionId: string | undefined) => boolean
  /** Whether a folder can be written; `access(W_OK)` by default. */
  readonly writable?: (dir: string) => Promise<boolean>
  readonly realpath?: (path: string) => Promise<string>
  /** Whether something (also a link that points nowhere) is at a path; `lstat` by default. Rejects when nothing is. */
  readonly lstat?: (path: string) => Promise<unknown>
  readonly timeoutMs?: number
  readonly log?: (message: string) => void
}

/** A request the Host could run: checked, with what it runs. */
interface Prepared {
  readonly requestId: string
  readonly cwd: string
  readonly run: RunArguments
  readonly argv: readonly string[]
  readonly launch: KitLaunch
  readonly session: string | undefined
}

const refused = (reason: string, message?: string): RecomputeAnswer => {
  const text = statusMessage(message)
  return { state: 'refused', reason, ...(text === undefined ? {} : { message: text }) }
}

const ENV_DROPPED = /^(?:DSH_SESSION_ID|DSH_OSO_.*|OS_OPTICS_KIT_LIVE_.*)$/

/** Whether `child` lies strictly inside `root` (both resolved, same spelling rules). */
function within(root: string, child: string): boolean {
  const rel = relative(root, child)
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
}

/** The Kit's refusal (`{"error": {"code", "message"}}`) or the last line it printed. */
function endMessage(stderr: string): string | undefined {
  const lines = stderr.trim().split(/\r?\n/).filter(l => l.trim() !== '')
  for (let i = lines.length - 1; i >= 0 && i >= lines.length - 20; i--) {
    try {
      const doc = JSON.parse(lines[i]!) as { error?: { code?: unknown; message?: unknown } }
      if (doc?.error !== undefined && typeof doc.error === 'object') {
        const code = typeof doc.error.code === 'string' ? `${doc.error.code}: ` : ''
        return `${code}${typeof doc.error.message === 'string' ? doc.error.message : ''}`
      }
    } catch { /* not a JSON line */ }
  }
  return lines.at(-1)
}

/** Whether the run's summary (stdout) says that its Engine calculation completed. */
export function calculationCompleted(stdout: string): boolean {
  const text = stdout.trim()
  try {
    const doc = JSON.parse(text) as { execution?: { complete?: unknown } }
    return doc?.execution?.complete === true
  } catch {
    // A summary cut at STDOUT_MAX: its `execution` member, when it came before the cut.
    return /"execution"\s*:\s*\{[^{}]*"complete"\s*:\s*true/.test(text)
  }
}

/** Run one program without a shell, reading its output within bounds. */
export const runProcess: RunProcess = (file, args, options) => {
  let stdout = ''
  let stderr = ''
  let stopped = false
  const child = spawn(file, [...args], { cwd: options.cwd, env: options.env, shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
  child.stdout.setEncoding('utf8')
  child.stderr.setEncoding('utf8')
  child.stdout.on('data', (chunk: string) => { if (stdout.length < STDOUT_MAX) stdout += chunk.slice(0, STDOUT_MAX - stdout.length) })
  child.stderr.on('data', (chunk: string) => { stderr = (stderr + chunk).slice(-STDERR_MAX) })
  const stop = (): void => {
    if (stopped || child.exitCode !== null || child.signalCode !== null) return
    stopped = true
    child.kill('SIGTERM')
  }
  const timer = setTimeout(() => {
    stop()
    stderr += `\nit took longer than ${Math.round(options.timeoutMs / 60_000)} min and was stopped`
  }, options.timeoutMs)
  timer.unref?.()
  const done = new Promise<ProcessEnd>((resolveEnd) => {
    child.once('error', (error) => { clearTimeout(timer); resolveEnd({ exit: null, stdout, stderr: `${stderr}\n${error.message}` }) })
    child.once('close', (code, signal) => { clearTimeout(timer); resolveEnd({ exit: code ?? signal, stdout, stderr }) })
  })
  return { done, stop }
}

/** The recomputations of this Host: at most one running, the last few remembered. */
export class Recomputations {
  private readonly deps: RecomputeDeps
  private running: { readonly requestId: string; stop(): void } | undefined
  private readonly ended = new Map<string, RecomputeAnswer>()

  constructor(deps: RecomputeDeps) {
    this.deps = deps
  }

  /** Whether a recomputation runs now. */
  get busy(): boolean { return this.running !== undefined }

  /**
   * Answer one request body.
   * @param body - the parsed JSON body.
   * @returns the answer.
   */
  async answer(body: unknown): Promise<RecomputeAnswer> {
    const b = body as Record<string, unknown> | null
    if (b === null || typeof b !== 'object' || Array.isArray(b) || typeof b.request_id !== 'string' || !REQUEST_ID.test(b.request_id)) {
      return refused('INVALID_REQUEST', 'The request is not well formed.')
    }
    if (b.op === 'status') return this.status(b.request_id)
    if (b.op !== 'check' && b.op !== 'start') return refused('INVALID_REQUEST', 'The request is not well formed.')
    const prepared = await this.prepare(b)
    if ('state' in prepared) return prepared
    if (b.op === 'check') return { state: 'ok', engine_args: prepared.run.engineArgs }
    return this.start(prepared)
  }

  /** Stop a running recomputation (the Host goes away). */
  dispose(): void {
    this.running?.stop()
  }

  private status(requestId: string): RecomputeAnswer {
    if (this.running?.requestId === requestId) return { state: 'started' }
    return this.ended.get(requestId)
      ?? { state: 'failed', message: 'The app does not know this recomputation any more (it may have restarted).' }
  }

  private async prepare(b: Record<string, unknown>): Promise<Prepared | RecomputeAnswer> {
    const requestId = b.request_id as string
    const { workspace_path: workspacePath, session_id: sessionId, focused_id: focusedId, browsing, run_dir: runDir } = b
    if (typeof workspacePath !== 'string' || workspacePath.length > 4096 || !isAbsolute(workspacePath)
      || (sessionId !== undefined && (typeof sessionId !== 'string' || !SESSION_ID.test(sessionId)))
      || (focusedId !== undefined && (typeof focusedId !== 'string' || !SESSION_ID.test(focusedId)))
      || (browsing !== undefined && typeof browsing !== 'boolean')
      || typeof runDir !== 'string' || runDir.length === 0 || runDir.length > RECOMPUTE_ARG_MAX
      || !Array.isArray(b.argv) || b.argv.length > RECOMPUTE_ARGV_MAX) {
      return refused('INVALID_REQUEST', 'The request is not well formed.')
    }
    const parsed = parseRunArguments(b.argv)
    if (!parsed.ok) return refused(parsed.refusal.code, parsed.refusal.message)
    const registry = this.deps.registry()
    if (registry === undefined) return refused('UNAVAILABLE', 'The app cannot look up its workspaces now. Try again in a moment.')
    let workspace: WorkspaceFace | undefined
    try { workspace = await registry.resolveByPath(workspacePath) } catch { workspace = undefined }
    const folder = workspaceDirectory(registry.environments, workspace)
    if (workspace === undefined || folder === undefined || !isAbsolute(folder)) {
      return refused('UNKNOWN_WORKSPACE', 'The workspace this Viewer serves is not one of the app\'s workspaces.')
    }
    const root = resolve(folder)
    if (browsing === true) {
      return refused('WORKSPACE_READ_ONLY', 'The workbench shows every design of this workspace read-only. Switch back to this conversation\'s design to recompute.')
    }
    if (this.deps.readOnly?.(typeof focusedId === 'string' ? focusedId : undefined) === true) {
      return refused('WORKSPACE_READ_ONLY', 'This conversation\'s permission mode is Read Only, so the app does not write to the workspace.')
    }
    const writable = this.deps.writable ?? (async (dir: string) => { try { await access(dir, constants.W_OK); return true } catch { return false } })
    if (!(await writable(root))) return refused('WORKSPACE_READ_ONLY', 'The workspace folder cannot be written.')
    const session = typeof sessionId === 'string' ? sessionId : undefined
    if (parsed.run.session !== undefined && parsed.run.session !== session) {
      return refused('INVALID_REQUEST', 'The arguments name another conversation (--session) than the one the workbench shows.')
    }
    if (goesUp(runDir) || resolve(root, runDir) !== resolve(root, parsed.run.outDir)) {
      return refused('INVALID_REQUEST', 'The run directory does not match the arguments.')
    }
    const command = await (this.deps.kit ?? (() => resolveKitCommand({ env: this.deps.env, ...(this.deps.platform === undefined ? {} : { platform: this.deps.platform }) })))()
    if ('missing' in command) {
      return refused('KIT_UNAVAILABLE', command.missing === 'packaged' ? `The app's own Kit is missing (${command.file}).` : 'No os-optics-kit was found on PATH.')
    }
    // The paths last, so that `start` runs the Kit right after they were found inside (nothing else awaited between).
    const real = this.deps.realpath ?? fsRealpath
    let realRoot: string
    try { realRoot = await real(root) } catch { return refused('UNKNOWN_WORKSPACE', 'The workspace folder is not there.') }
    const outside: string[] = []
    for (const path of parsed.run.paths) {
      if (!(await this.inside(root, realRoot, resolve(root, path), real))) outside.push(path)
    }
    if (outside.length > 0) {
      return refused('INVALID_REQUEST', `The recomputation would read or write outside the workspace: ${outside[0]!.slice(0, 160)}`)
    }
    if (this.running !== undefined) return refused('BUSY', 'The app is already recomputing a result. Try again once it ends.')
    return { requestId, cwd: root, run: parsed.run, argv: b.argv as string[], launch: command, session }
  }

  /**
   * `path` (absolute, no `..` segment) lies inside the workspace, lexically and as the OS resolves it: the deepest
   * part of it that exists, with every link followed, and the rest (which does not exist, so holds no link) after it.
   * Something there that cannot be resolved (a link that points nowhere or in a loop, a folder that cannot be read)
   * counts as outside: the run could create the link's target wherever it points.
   */
  private async inside(root: string, realRoot: string, path: string, real: (p: string) => Promise<string>): Promise<boolean> {
    // Lexically inside the folder as the runtime lists it or as it resolves (the Kit names its channel resolved).
    if (goesUp(path) || (!within(root, path) && !within(realRoot, path))) return false
    const there = this.deps.lstat ?? fsLstat
    const rest: string[] = []
    let probe = path
    for (;;) {
      try {
        const found = await real(probe)
        return within(realRoot, rest.length === 0 ? found : join(found, ...rest.reverse()))
      } catch (error) {
        const code = (error as NodeJS.ErrnoException | null)?.code
        if (code !== undefined && code !== 'ENOENT') return false
        // ENOENT also comes for a link whose target is missing: only walk up when nothing at all is there.
        try { await there(probe); return false } catch (missing) {
          const missingCode = (missing as NodeJS.ErrnoException | null)?.code
          if (missingCode !== undefined && missingCode !== 'ENOENT') return false
        }
        const parent = dirname(probe)
        if (parent === probe) return false
        rest.push(basename(probe))
        probe = parent
      }
    }
  }

  private start(p: Prepared): RecomputeAnswer {
    // Checked again here, synchronously: another start may have begun while this one was being prepared.
    if (this.running !== undefined) return refused('BUSY', 'The app is already recomputing a result. Try again once it ends.')
    const platform = this.deps.platform ?? process.platform
    const base: NodeJS.ProcessEnv = {}
    for (const [key, value] of Object.entries(this.deps.env)) {
      if (!ENV_DROPPED.test(platform === 'win32' ? key.toUpperCase() : key)) base[key] = value
    }
    if (p.session !== undefined) base.OS_OPTICS_KIT_LIVE_SESSION = p.session
    const env = kitProcessEnv(base, p.launch, platform)
    let handle: ReturnType<RunProcess>
    try {
      handle = (this.deps.run ?? runProcess)(p.launch.file, [...p.launch.args, ...p.argv], { cwd: p.cwd, env, timeoutMs: this.deps.timeoutMs ?? RECOMPUTE_TIMEOUT_MS })
    } catch (error) {
      return refused('KIT_UNAVAILABLE', `The Kit did not start: ${error instanceof Error ? error.message : String(error)}`)
    }
    this.running = { requestId: p.requestId, stop: () => { handle.stop() } }
    this.deps.log?.(`os-optics recompute ${p.requestId}: started os-optics-kit ${p.argv.slice(0, 4).join(' ')} ... in ${p.cwd}`)
    void handle.done.then((end) => {
      const finished = end.exit === 0 || ((end.exit === 1 || end.exit === 2) && calculationCompleted(end.stdout))
      const message = finished ? undefined : statusMessage(endMessage(end.stderr) ?? `The Kit ended with ${String(end.exit)}.`)
      this.finish(p.requestId, finished ? { state: 'finished' } : { state: 'failed', ...(message === undefined ? {} : { message }) })
      this.deps.log?.(`os-optics recompute ${p.requestId}: ${finished ? 'finished' : 'failed'} (exit ${String(end.exit)})`)
    }, (error: unknown) => {
      this.finish(p.requestId, { state: 'failed', message: statusMessage(error instanceof Error ? error.message : String(error)) ?? 'The run failed.' })
    })
    return { state: 'started' }
  }

  private finish(requestId: string, answer: RecomputeAnswer): void {
    if (this.running?.requestId === requestId) this.running = undefined
    this.ended.set(requestId, answer)
    while (this.ended.size > KEPT) this.ended.delete(this.ended.keys().next().value!)
  }
}

interface FetchRoute {
  readonly path: string
  readonly methods: readonly ('GET' | 'POST')[]
  readonly requestBody: 'buffered'
  readonly fetch: (request: Request) => Promise<Response>
}
interface SandboxPolicyFace { readonly defaultMode?: string; overrideOf?(session: unknown): string | undefined }
interface Child {
  connection: { fetch: { register(route: FetchRoute): () => Promise<void> } }
  workspaceRegistry: RegistryFace
  effect(execute: () => () => void): unknown
}

export interface RecomputeHostContext {
  get(name: string): unknown
  inject(names: string[], callback: (ctx: Child) => void): unknown
  effect(execute: () => () => void): unknown
  readonly logger?: { warn(message: string): void; info?(message: string): void }
}

const json = (status: number, body: unknown): Response => Response.json(body, { status, headers: { 'cache-control': 'no-store' } })

/**
 * Answer one route request.
 * @param runs - the Host's recomputations.
 * @param request - the request.
 * @returns the response (200 with the answer; 400 for a body that is not JSON).
 */
export async function recomputeRequest(runs: Recomputations, request: Request): Promise<Response> {
  let body: unknown
  try { body = await request.json() } catch { return json(400, { state: 'refused', reason: 'INVALID_REQUEST' }) }
  return json(200, await runs.answer(body))
}

/**
 * Install the route.
 * @param ctx - the plugin's Host context.
 * @param env - the Host environment.
 * @returns the Host's recomputations.
 */
export function installRecompute(ctx: RecomputeHostContext, env: NodeJS.ProcessEnv): Recomputations {
  const service = <T>(name: string): T | undefined => { try { return ctx.get(name) as T | undefined } catch { return undefined } }
  let registry: RegistryFace | undefined
  const runs = new Recomputations({
    registry: () => registry,
    env,
    readOnly: (id) => {
      const policy = service<SandboxPolicyFace>('sandboxPolicy')
      if (policy === undefined) return false
      let mode: string | undefined
      if (id !== undefined) {
        try {
          const session = service<{ get(id: string): { session?: unknown } | undefined }>('agents')?.get(id)?.session
            ?? service<{ get(id: string): unknown }>('sessions')?.get(id)
          mode = session === undefined ? undefined : policy.overrideOf?.(session)
        } catch { mode = undefined }
      }
      return (mode ?? policy.defaultMode) === 'read-only'
    },
    log: message => ctx.logger?.info?.(message),
  })
  ctx.effect(() => () => { runs.dispose() })
  ctx.inject(['workspaceRegistry'], (child) => {
    child.effect(() => {
      registry = child.workspaceRegistry
      return () => { if (registry === child.workspaceRegistry) registry = undefined }
    })
  })
  ctx.inject(['connection'], (child) => {
    child.effect(() => {
      const dispose = child.connection.fetch.register({
        path: RECOMPUTE_PATH,
        methods: ['POST'],
        requestBody: 'buffered',
        fetch: request => recomputeRequest(runs, request),
      })
      return () => { void dispose() }
    })
  })
  return runs
}
