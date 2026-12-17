/**
 * Automatic publication of ordinary Engine runs to the Live view (os-optics-agent#31, the Host side).
 *
 * The normal OS Optics workflow runs the Engine itself (`os-optics project run P.json --out-dir D`, or the Engine
 * module through a Python, `python -m os_optics project run ...`), not the Kit's `live run` wrapper, so nothing told the
 * workspace's Live channel about the run and the connected Command Center kept waiting. After such a shell call
 * succeeds (exit 0), the Host hands the finished run directory to the Kit's own publisher, the internal module entry
 * point `python -m os_optics_kit.live.adopt D [--project P]` (no public CLI change), run with the calling agent's
 * attested identity (`hostCallEnv`) and its design binding. The Kit decides everything about the run: it publishes only
 * a finished, successful, current run of that Project inside the bound workspace, exactly like a `live run` attempt
 * (so the Viewer verifies it), skips anything else with a reason, and is idempotent by the run's manifest identity
 * (an explicit publication of the same run, or a `live run` of it, never duplicates).
 *
 * The call is never delayed or changed: publication is fire-and-forget after the result, bounded by a timeout, at most
 * one in flight per run directory (a second request while one runs is dropped: the Kit's idempotence covers a later
 * one). A failed, cancelled or timed-out call, a background start and an Engine call without `--out-dir` publish
 * nothing. Any failure here is logged only.
 *
 * The Kit's Python: `OS_OPTICS_KIT_PYTHON` when set; else in the packaged app the bundle's own Python (with the flags
 * and environment its Kit wrapper uses); else the Python beside the `os-optics-kit` executable found on PATH (its
 * sibling `python`, or the interpreter its script names).
 */
import { execFile } from 'node:child_process'
import { readFile, realpath } from 'node:fs/promises'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { hostCallEnv, rootSessionId, type AgentLike, type HeaderLike } from './identity-env.ts'
import {
  KIT_COMMAND, PACKAGED_ROOT_ENV, bindingOfAgent, findOnPath, kitAnswer, kitProcessEnv, resolveKitCommand, withBinding, type BindingSource, type KitFileCheck, type KitLaunch, type KitRunner,
} from './team-observer.ts'

/** The Kit module that publishes a finished run directory (os-optics-kit `live/adopt.py`). */
export const ADOPT_MODULE = 'os_optics_kit.live.adopt'
/** The Kit interpreter override (an absolute Python that can import `os_optics_kit`). */
export const KIT_PYTHON_ENV = 'OS_OPTICS_KIT_PYTHON'
/** How long one publication may take before it is abandoned (the run itself is unaffected). */
export const PUBLISH_TIMEOUT_MS = 60_000

/** One run the command line asked the Engine to write: its directory and its Project, both absolute. */
export interface PublishRequest {
  readonly runDir: string
  readonly project?: string
}

// ---- the command line

/** Options of `os-optics project run` that take a value (everything else is a flag or the Project). */
const VALUE_OPTIONS: ReadonlySet<string> = new Set(['--out-dir', '-o', '--output', '--pattern-dir', '--status-contract',
  '--pupil-rays', '--ray-data', '--progress', '--max-memory-mib', '--max-artifact-mib', '--catalog', '--model-kind',
  '--configuration'])
const SEPARATORS: ReadonlySet<string> = new Set([';', '&&', '||', '|', '&', '\n'])
const ESCAPABLE = ' \t"\'\\$`;&|<>()'

type Token = { readonly word: string } | { readonly op: string }

/**
 * Split a shell command line into words and operators (`;`, `&&`, `||`, `|`, `&`, newline, redirections). Quotes are
 * removed; a backslash escapes only a shell-special next character, so a Windows path keeps its backslashes. Enough to
 * find an Engine call's arguments; never used to run anything.
 */
export function shellTokens(command: string): Token[] {
  const out: Token[] = []
  let word = ''
  let inWord = false
  const flush = (): void => { if (inWord) out.push({ word }); word = ''; inWord = false }
  for (let i = 0; i < command.length; i++) {
    const c = command[i]!
    if (c === "'") {
      const end = command.indexOf("'", i + 1)
      word += end < 0 ? command.slice(i + 1) : command.slice(i + 1, end)
      inWord = true
      i = end < 0 ? command.length : end
    } else if (c === '"') {
      inWord = true
      for (i++; i < command.length && command[i] !== '"'; i++) {
        if (command[i] === '\\' && i + 1 < command.length && '"\\$`'.includes(command[i + 1]!)) i++
        word += command[i]!
      }
    } else if (c === '\\' && i + 1 < command.length && ESCAPABLE.includes(command[i + 1]!)) {
      word += command[++i]!
      inWord = true
    } else if (c === ' ' || c === '\t' || c === '\r') {
      flush()
    } else if (c === '\n' || c === ';' || c === '|' || c === '&' || c === '<' || c === '>') {
      // `2>` / `2>&1`: a digit word right before a redirection is its descriptor, not an argument.
      if ((c === '<' || c === '>') && inWord && /^\d+$/.test(word)) { word = ''; inWord = false }
      flush()
      const two = command.slice(i, i + 2)
      if (two === '&&' || two === '||' || two === '>>' || two === '>&' || two === '&>') { out.push({ op: two }); i++ }
      else out.push({ op: c })
    } else {
      word += c
      inWord = true
    }
  }
  flush()
  return out
}

/** Commands, each with the operator that joined it to the previous one; redirection targets are dropped. */
function segments(tokens: readonly Token[]): { words: string[]; joinedBy: string }[] {
  const out: { words: string[]; joinedBy: string }[] = [{ words: [], joinedBy: '' }]
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!
    if ('word' in token) { out.at(-1)!.words.push(token.word); continue }
    if (SEPARATORS.has(token.op)) { out.push({ words: [], joinedBy: token.op }); continue }
    // A redirection: its target (`> log`, `2>&1`) is no argument of the command.
    const next = tokens[i + 1]
    if (next !== undefined && 'word' in next) i++
  }
  return out.filter(segment => segment.words.length > 0)
}

const base = (word: string): string => word.replace(/\\/g, '/').split('/').at(-1)!.toLowerCase()

/** The arguments after `project run` when `words` run the Engine CLI or the Engine module; undefined otherwise. */
function engineRunArgs(words: readonly string[]): string[] | undefined {
  let i = 0
  while (i < words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i]!)) i++ // VAR=value prefixes
  const program = words[i]
  if (program === undefined) return undefined
  const name = base(program)
  if (name === 'os-optics' || name === 'os-optics.exe') i++
  else if (/^(python[\d.]*|py)(\.exe)?$/.test(name)) {
    // A Python's own flags, then `-m os_optics`.
    for (i++; i < words.length && words[i] !== '-m' && words[i]!.startsWith('-'); i++) { /* -s, -P, -3, -X ... */ }
    if (words[i] !== '-m' || words[i + 1] !== 'os_optics') return undefined
    i += 2
  } else {
    return undefined
  }
  if (words[i] !== 'project' || words[i + 1] !== 'run') return undefined
  return words.slice(i + 2)
}

/**
 * The runs a successful shell command line wrote with `os-optics project run ... --out-dir D` (or the Engine module
 * through a Python), resolved against the call's working directory `cwd` (and a `cd DIR` earlier on the line).
 */
export function publishRequests(command: string, cwd: string): PublishRequest[] {
  const out: PublishRequest[] = []
  let here = cwd
  for (const { words } of segments(shellTokens(command))) {
    if ((words[0] === 'cd' || words[0] === 'pushd' || words[0] === 'Set-Location') && words.length === 2) {
      here = resolve(here, words[1]!)
      continue
    }
    const args = engineRunArgs(words)
    if (args === undefined) continue
    let runDir: string | undefined
    let project: string | undefined
    for (let i = 0; i < args.length; i++) {
      const arg = args[i]!
      if (arg === '--out-dir') { runDir = args[i + 1]; i++; continue }
      if (arg.startsWith('--out-dir=')) { runDir = arg.slice('--out-dir='.length); continue }
      if (VALUE_OPTIONS.has(arg)) { i++; continue }
      if (arg.startsWith('-')) continue
      project ??= arg
    }
    if (runDir === undefined || runDir === '') continue
    out.push({ runDir: resolve(here, runDir), ...(project === undefined || project === '-' ? {} : { project: resolve(here, project) }) })
  }
  return out
}

// ---- the Kit's Python

/** How the Host starts the Kit's Python: the file, its flags before `-m`, and the environment changes. */
export type KitPython = Pick<KitLaunch, 'file' | 'args' | 'unsetEnv' | 'setEnv' | 'defaultEnv'>

const plain = (file: string, args: readonly string[] = []): KitPython => ({ file, args, unsetEnv: [], setEnv: {}, defaultEnv: {} })

/**
 * The Python the Kit runs in (module docstring), or undefined when there is none to find.
 * @param input.readText - reads a script's first bytes (tests); the file system by default.
 */
export async function resolveKitPython(input: {
  env: NodeJS.ProcessEnv; platform?: NodeJS.Platform; exists?: KitFileCheck; readText?: (file: string) => Promise<string>
}): Promise<KitPython | undefined> {
  const platform = input.platform ?? process.platform
  const given = input.env[KIT_PYTHON_ENV]
  if (typeof given === 'string' && given !== '' && isAbsolute(given)) return plain(given)
  const command = await resolveKitCommand({ env: input.env, platform, ...(input.exists === undefined ? {} : { exists: input.exists }) })
  if ('missing' in command) return undefined
  if (command.via === 'packaged') {
    // The bundle's Python, with the flags its Kit wrapper uses (`-s -P -m os_optics_kit`), minus the module.
    const flags = command.args.slice(0, Math.max(0, command.args.indexOf('-m')))
    if (platform === 'win32') return { ...command, args: flags }
    const root = command.root ?? input.env[PACKAGED_ROOT_ENV] ?? ''
    const file = join(root, 'runtime', 'python', 'bin', 'python3')
    const data = input.env.OS_OPTICS_DATA !== undefined && input.env.OS_OPTICS_DATA !== '' ? input.env.OS_OPTICS_DATA : join(root, 'data')
    return {
      file, args: ['-s', '-P'], unsetEnv: ['PYTHONHOME', 'PYTHONPATH'], setEnv: { PYTHONNOUSERSITE: '1' },
      defaultEnv: {
        OPENSCI_CATALOG_DIR: join(data, 'opensci', 'catalog'), OPENSCI_CATALOG_CHECK_INTERVAL: '0', MPLBACKEND: 'Agg',
        MPLCONFIGDIR: join(data, 'mpl'), OS_OPTICS_USER_SKILLS: join(data, 'dsh', 'skills'),
        OS_OPTICS_USER_SETTINGS: join(data, 'oso', 'settings.json'),
      },
    }
  }
  // A Kit on PATH: the Python of its environment (a venv's `bin/` or `Scripts\`), also through a symlink.
  const names = platform === 'win32' ? ['python.exe'] : ['python', 'python3']
  let real = command.file
  try { real = await realpath(command.file) } catch { /* as found */ }
  for (const dir of new Set([dirname(command.file), dirname(real)])) {
    const found = await findOnPath(names[0]!, dir, platform, '.EXE', input.exists) ?? (names[1] === undefined ? undefined
      : await findOnPath(names[1], dir, platform, '.EXE', input.exists))
    if (found !== undefined) return plain(found)
  }
  // A pip console script names its interpreter on its first line.
  try {
    const head = (await (input.readText ?? (file => readFile(file, 'utf8')))(real)).split('\n', 1)[0] ?? ''
    const shebang = /^#!\s*(\S+)\s*$/.exec(head)?.[1]
    if (shebang !== undefined && isAbsolute(shebang) && /python[\d.]*(\.exe)?$/i.test(shebang)) return plain(shebang)
  } catch { /* no script */ }
  return undefined
}

// ---- the publisher

interface ExecutionLike {
  readonly name: string
  readonly arguments: unknown
  readonly agent?: AgentLike
}
interface ResultLike { readonly isError: boolean; readonly value?: unknown }

/** What one publication answered (the Kit's one JSON line), or why it did not run. */
export type PublishOutcome =
  | { readonly runDir: string; readonly answer: Record<string, unknown> }
  | { readonly runDir: string; readonly failed: string }

export interface RunPublishOptions {
  /** The Host process environment (finds the Kit); `process.env` by default. */
  readonly env?: NodeJS.ProcessEnv
  readonly platform?: NodeJS.Platform
  /** Design bindings (H1's `designBindings`); absent: every call unbound. */
  readonly bindings?: BindingSource
  /** Runs the Kit's Python; a child process (with its own timeout) by default. */
  readonly run?: KitRunner
  readonly exists?: KitFileCheck
  readonly timeoutMs?: number
  /** Each finished publication (tests and diagnostics). */
  readonly onPublished?: (outcome: PublishOutcome) => void
}

export interface RunPublishContext {
  get(name: string): unknown
  on(event: 'tools/post-execute', listener: (exec: ExecutionLike, result: ResultLike, next: () => Promise<unknown>) => Promise<unknown>): unknown
  readonly logger?: { warn(message: string, ...args: unknown[]): void; info?(message: string, ...args: unknown[]): void }
}

/** Publishes the runs successful Engine calls wrote; one in flight per run directory. */
export class RunPublisher {
  private readonly inFlight = new Map<string, Promise<void>>()
  private readonly ctx: RunPublishContext
  private readonly options: RunPublishOptions

  constructor(ctx: RunPublishContext, options: RunPublishOptions = {}) {
    this.ctx = ctx
    this.options = options
  }

  /** Every publication in flight has ended (tests). */
  async idle(): Promise<void> {
    while (this.inFlight.size > 0) await Promise.allSettled([...this.inFlight.values()])
  }

  /** Run directories being published now. */
  get running(): readonly string[] { return [...this.inFlight.keys()] }

  /**
   * After a tool call: start the publication of each run a successful Engine call wrote. Returns at once; never throws.
   */
  afterCall(exec: ExecutionLike, result: ResultLike): void {
    try {
      const command = (exec.arguments as { command?: unknown } | null)?.command
      if (typeof command !== 'string' || exec.agent === undefined || result.isError) return
      const value = result.value as { exitCode?: unknown; cwd?: unknown; aborted?: unknown; timedOut?: unknown } | undefined
      if (value?.exitCode !== 0 || value.aborted === true || value.timedOut === true) return
      const workdir = (exec.arguments as { workdir?: unknown }).workdir
      const cwd = typeof value.cwd === 'string' && value.cwd !== '' ? value.cwd
        : typeof workdir === 'string' && isAbsolute(workdir) ? workdir : undefined
      if (cwd === undefined) return
      for (const request of publishRequests(command, cwd)) this.start(exec.agent, request, cwd)
    } catch (error) {
      this.ctx.logger?.warn(`os-optics run publish: ${errorText(error)}`)
    }
  }

  private start(agent: AgentLike, request: PublishRequest, cwd: string): void {
    const key = process.platform === 'win32' ? request.runDir.toLowerCase() : request.runDir
    if (this.inFlight.has(key)) return
    const done = this.publish(agent, request, cwd)
      .then((outcome) => {
        if ('failed' in outcome) this.ctx.logger?.warn(`os-optics run publish: ${outcome.runDir}: ${outcome.failed}`)
        else this.ctx.logger?.info?.(`os-optics run publish: ${outcome.runDir}: ${String(outcome.answer.status)}${typeof outcome.answer.reason === 'string' ? ` (${outcome.answer.reason})` : ''}`)
        this.options.onPublished?.(outcome)
      })
      .catch((error: unknown) => { this.ctx.logger?.warn(`os-optics run publish: ${request.runDir}: ${errorText(error)}`) })
      .finally(() => { this.inFlight.delete(key) })
    this.inFlight.set(key, done)
  }

  private async publish(agent: AgentLike, request: PublishRequest, cwd: string): Promise<PublishOutcome> {
    const env = this.options.env ?? process.env
    const platform = this.options.platform ?? process.platform
    const python = await resolveKitPython({ env, platform, ...(this.options.exists === undefined ? {} : { exists: this.options.exists }) })
    if (python === undefined) return { runDir: request.runDir, failed: `no Python of the OS Optics Kit (${KIT_PYTHON_ENV} unset, no ${KIT_COMMAND})` }
    const header = agent.session.header
    const root = rootSessionId(header, id => this.header(id))
    const binding = await bindingOfAgent(this.options.bindings, agent, root)
    const identity = hostCallEnv(env, { header, root, preset: this.preset(agent) })
    const launch: KitLaunch = { ...python, via: 'path' }
    const childEnv = kitProcessEnv(withBinding(this.options.bindings, identity, binding), launch, platform)
    const args = [...python.args, '-m', ADOPT_MODULE, request.runDir, ...(request.project === undefined ? [] : ['--project', request.project])]
    const timeout = this.options.timeoutMs ?? PUBLISH_TIMEOUT_MS
    const run = this.options.run ?? boundedProcess(timeout)
    let timer: NodeJS.Timeout | undefined
    const expired = new Promise<'timeout'>((resolve) => { timer = setTimeout(() => resolve('timeout'), timeout); timer.unref?.() })
    try {
      const done = await Promise.race([run(python.file, args, { cwd, env: childEnv }), expired])
      if (done === 'timeout') return { runDir: request.runDir, failed: `no answer within ${timeout} ms` }
      const answer = kitAnswer(done.stdout)
      if (done.exit === 0 && answer !== undefined) return { runDir: request.runDir, answer }
      return { runDir: request.runDir, failed: `exit ${String(done.exit)}: ${done.stderr.trim().split('\n').at(-1)?.slice(0, 300) ?? ''}` }
    } finally {
      if (timer !== undefined) clearTimeout(timer)
    }
  }

  private header(id: string): HeaderLike | undefined {
    try { return (this.ctx.get('sessions') as { get(id: string): { header: HeaderLike } | undefined } | undefined)?.get(id)?.header } catch { return undefined }
  }

  private preset(agent: AgentLike): string | undefined {
    try {
      return (this.ctx.get('agentPresets') as { composedPreset(ctx: unknown): string | undefined } | undefined)?.composedPreset(agent.ctx)
        ?? agent.session.header.agentPreset
    } catch {
      return agent.session.header.agentPreset
    }
  }
}

/** Run a program without a shell, killed after `timeoutMs` (never throws). */
function boundedProcess(timeoutMs: number): KitRunner {
  return (bin, args, options) => new Promise((resolve) => {
    execFile(bin, [...args], { cwd: options.cwd, env: options.env, timeout: timeoutMs, maxBuffer: 1024 * 1024, windowsHide: true,
                               shell: false, encoding: 'utf8' }, (error, stdout, stderr) => {
      const failure = error as (NodeJS.ErrnoException & { code?: number | string; signal?: string | null }) | null
      const exit = failure === null ? 0 : typeof failure.code === 'number' ? failure.code
        : failure.signal ?? (typeof failure.code === 'string' ? failure.code : null)
      resolve({ exit, stdout: String(stdout ?? ''), stderr: String(stderr ?? (failure?.message ?? '')) })
    })
  })
}

function errorText(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, 300)
}

/**
 * Register the publisher on `tools/post-execute`: the call's own decision is returned untouched, and publication starts
 * after it (fire-and-forget).
 */
export function installRunPublish(ctx: RunPublishContext, options: RunPublishOptions = {}): RunPublisher {
  const publisher = new RunPublisher(ctx, options)
  ctx.on('tools/post-execute', async (exec, result, next) => {
    const decision = await next()
    publisher.afterCall(exec, result)
    return decision
  })
  return publisher
}
