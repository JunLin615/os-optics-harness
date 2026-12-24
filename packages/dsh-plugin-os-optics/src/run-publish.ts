/**
 * Automatic publication of ordinary Engine runs to the Live view (os-optics-agent#31, the Host side).
 *
 * The normal OS Optics workflow runs the Engine itself (`os-optics project run P.json --out-dir D`, also through
 * `os-optics.cmd` / `.exe` / `.bat` / `.ps1` by any path, the PowerShell call operator, one level of `cmd /c`,
 * `powershell -Command` or `pwsh -c`, or the Engine module through a Python, `python -m os_optics project run ...`), not
 * the Kit's `live run` wrapper, so nothing told the workspace's Live channel about the run and the connected Command
 * Center kept waiting. After such a shell call wrote a run, the Host hands the run directory to the Kit's own
 * publisher, the internal module entry point `python -m os_optics_kit.live.adopt D [--project P]` (no public CLI
 * change), run with the calling agent's attested identity (`hostCallEnv`) and the design binding the call ran under.
 * The Kit decides everything about the run: it publishes only a finished, current run of that Project inside the bound
 * workspace, exactly like a `live run` attempt (so the Viewer verifies it, and its record carries the run's exit code,
 * a missed target included), skips anything else with a reason, and is idempotent by the run's manifest identity (an
 * explicit publication of the same run, or a `live run` of it, never duplicates).
 *
 * Which calls are handed over (`RunPublisher`): only a run whose manifest the call itself wrote (a snapshot before the
 * call, compared after it), after exit 0, or after exit 1 / 2 under the `requirements` status contract when the
 * calculation completed (a target missed or undetermined, shown as such); never a real error, a cancelled or timed-out
 * call, a background start, an Engine call without `--out-dir`, an earlier run left in a reused folder, or a bound
 * call's run outside its working folder.
 *
 * The call is never delayed or changed beyond reading the run's manifest before it: publication is fire-and-forget
 * after the result, bounded by a timeout, at most one in flight per run directory (a second request while one runs is
 * dropped: the Kit's idempotence covers a later one). Any failure here is logged only.
 *
 * The Kit's Python: `OS_OPTICS_KIT_PYTHON` when set; else in the packaged app the bundle's own Python (with the flags
 * and environment its Kit wrapper uses); else the Python beside the `os-optics-kit` executable found on PATH (its
 * sibling `python`, or the interpreter its script names).
 */
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFile, realpath, stat } from 'node:fs/promises'
import { dirname, isAbsolute, join, posix, win32 } from 'node:path'
import { hostCallEnv, rootSessionId, type AgentLike, type HeaderLike } from './identity-env.ts'
import type { DesignBinding } from './design-binding-contract.ts'
import { UNKNOWN, powershellCommands } from './powershell-line.ts'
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
  /** The `--status-contract` the command line named (absent: the Engine's default, `requirements`). */
  readonly statusContract?: string
}

// ---- the command line

/** Longest command line that is parsed at all (a longer one publishes nothing). */
export const MAX_COMMAND_CHARS = 8 * 1024
/** Tokens examined per command line (a wrapped command's own line counts again); a command cut there is dropped. */
export const MAX_TOKENS = 64
/** The Engine's status contract variable, and the one contract under which exit 1 and 2 mean "a target was not met"
 *  and "a target is undetermined" of a completed calculation (os-optics `cli_exit`). */
export const STATUS_CONTRACT_ENV = 'OS_OPTICS_STATUS_CONTRACT'
export const REQUIREMENTS_CONTRACT = 'requirements'

/** Options of `os-optics project run` that take a value (everything else is a flag or the Project). */
const VALUE_OPTIONS: ReadonlySet<string> = new Set(['--out-dir', '-o', '--output', '--pattern-dir', '--status-contract',
  '--pupil-rays', '--ray-data', '--progress', '--max-memory-mib', '--max-artifact-mib', '--catalog', '--model-kind',
  '--configuration'])
/** The Engine CLI's names: the console script, its Windows launchers and a PowerShell script. */
const ENGINE_PROGRAMS: ReadonlySet<string> = new Set(['os-optics', 'os-optics.exe', 'os-optics.cmd', 'os-optics.bat',
  'os-optics.ps1'])
const SEPARATORS: ReadonlySet<string> = new Set([';', '&&', '||', '|', '&', '\n'])
const ESCAPABLE = ' \t"\'\\$`;&|<>()'
/** PowerShell options that take a value (skipped before `-Command`). */
const PWSH_VALUE_OPTIONS: ReadonlySet<string> = new Set(['-executionpolicy', '-ep', '-ex', '-windowstyle', '-w',
  '-outputformat', '-of', '-o', '-inputformat', '-if', '-inp', '-workingdirectory', '-wd', '-configurationname', '-config',
  '-version', '-v', '-psconsolefile', '-settingsfile'])

type Token = { readonly word: string } | { readonly op: string }
/** A token and where it stands in the command text (`end` exclusive). */
interface Placed { readonly token: Token; readonly start: number; readonly end: number }

/**
 * Split a command line into words and operators (`;`, `&&`, `||`, `|`, `&`, newline, redirections), at most `max`
 * tokens (`truncated` when there was more). Quotes are removed; a backslash escapes only a shell-special next character,
 * so a Windows path keeps its backslashes. Enough to find an Engine call's arguments; never used to run anything.
 */
function tokenize(command: string, max: number): { tokens: Placed[]; truncated: boolean } {
  const out: Placed[] = []
  let word = ''
  let inWord = false
  let from = 0
  let truncated = false
  const push = (token: Token, start: number, end: number): void => {
    if (out.length >= max) { truncated = true; return }
    out.push({ token, start, end })
  }
  const flush = (end: number): void => { if (inWord) push({ word }, from, end); word = ''; inWord = false }
  const begin = (at: number): void => { if (!inWord) { from = at; inWord = true } }
  for (let i = 0; i < command.length && !truncated; i++) {
    const c = command[i]!
    if (c === "'") {
      begin(i)
      const end = command.indexOf("'", i + 1)
      word += end < 0 ? command.slice(i + 1) : command.slice(i + 1, end)
      i = end < 0 ? command.length : end
    } else if (c === '"') {
      begin(i)
      for (i++; i < command.length && command[i] !== '"'; i++) {
        if (command[i] === '\\' && i + 1 < command.length && '"\\$`'.includes(command[i + 1]!)) i++
        word += command[i]!
      }
    } else if (c === '\\' && i + 1 < command.length && ESCAPABLE.includes(command[i + 1]!)) {
      begin(i)
      word += command[++i]!
    } else if (c === ' ' || c === '\t' || c === '\r') {
      flush(i)
    } else if (c === '\n' || c === ';' || c === '|' || c === '&' || c === '<' || c === '>') {
      // `2>` / `2>&1`: a digit word right before a redirection is its descriptor, not an argument.
      if ((c === '<' || c === '>') && inWord && /^\d+$/.test(word)) { word = ''; inWord = false }
      flush(i)
      const two = command.slice(i, i + 2)
      if (two === '&&' || two === '||' || two === '>>' || two === '>&' || two === '&>') { push({ op: two }, i, i + 2); i++ }
      else push({ op: c }, i, i + 1)
    } else {
      begin(i)
      word += c
    }
  }
  if (!truncated) flush(command.length)
  return { tokens: out, truncated }
}

/** {@link tokenize} without positions, at most {@link MAX_TOKENS} tokens (tests). */
export function shellTokens(command: string): Token[] {
  return tokenize(command, MAX_TOKENS).tokens.map(placed => placed.token)
}

interface Segment { readonly words: string[]; readonly starts: number[]; readonly ends: number[] }

/** Commands of a token list; redirection targets are dropped. A list cut at the token bound loses its last command. */
function segments(tokens: readonly Placed[], truncated: boolean): Segment[] {
  const out: Segment[] = [{ words: [], starts: [], ends: [] }]
  for (let i = 0; i < tokens.length; i++) {
    const { token, start, end } = tokens[i]!
    if ('word' in token) {
      const last = out.at(-1)!
      last.words.push(token.word); last.starts.push(start); last.ends.push(end)
      continue
    }
    if (SEPARATORS.has(token.op)) { out.push({ words: [], starts: [], ends: [] }); continue }
    // A redirection: its target (`> log`, `2>&1`) is no argument of the command.
    const next = tokens[i + 1]
    if (next !== undefined && 'word' in next.token) i++
  }
  if (truncated) out.pop()
  return out.filter(segment => segment.words.length > 0)
}

const base = (word: string): string => word.replace(/\\/g, '/').split('/').at(-1)!.toLowerCase()
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/

/** The arguments after `project run` when `words` run the Engine CLI or the Engine module; undefined otherwise. */
function engineRunArgs(words: readonly string[]): string[] | undefined {
  let i = 0
  while (i < words.length && ASSIGNMENT.test(words[i]!)) i++ // VAR=value prefixes
  const program = words[i]
  if (program === undefined) return undefined
  const name = base(program)
  if (ENGINE_PROGRAMS.has(name)) i++
  else if (/^(python[\d.]*|py)(\.exe)?$/.test(name) || program.includes(UNKNOWN)) {
    // `& $py -m os_optics ...` too: only a Python takes these words, whatever the variable holds.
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

/** The folder a `cd` / `pushd` / `Set-Location` command moves to (also `cd /d X`, `Set-Location -Path X`). */
function changedDirectory(words: readonly string[]): string | undefined {
  if (!['cd', 'chdir', 'pushd', 'set-location', 'sl'].includes(words[0]!.toLowerCase())) return undefined
  const rest = words.slice(1).filter(word => !/^\/d$/i.test(word) && !/^-(literal)?path$/i.test(word))
  return rest.length === 1 ? rest[0] : undefined
}

/**
 * A command that runs another command line: `cmd /c ...` (`/s`, `/q`, `/d` ... before it; `/k` too) and `powershell` /
 * `pwsh` with `-Command` (or any prefix of it, `-c`), after their other options. Returns the index of the wrapped
 * command's first word, whether PowerShell reads it, and the folder PowerShell's `-WorkingDirectory` names.
 */
function wrapper(words: readonly string[]): { from: number; pwsh: boolean; workdir?: string } | undefined {
  let i = 0
  while (i < words.length && ASSIGNMENT.test(words[i]!)) i++
  const name = base(words[i] ?? '')
  if (name === 'cmd' || name === 'cmd.exe') {
    for (i++; i < words.length && words[i]!.startsWith('/'); i++) {
      if (/^\/[ck]$/i.test(words[i]!)) return i + 1 < words.length ? { from: i + 1, pwsh: false } : undefined
    }
    return undefined
  }
  if (/^(powershell|pwsh)(\.exe)?$/.test(name)) {
    let workdir: string | undefined
    for (i++; i < words.length && words[i]!.startsWith('-'); i++) {
      const option = words[i]!.toLowerCase()
      if (/^-c(o(m(m(a(n(d)?)?)?)?)?)?$/.test(option)) {
        return i + 1 < words.length ? { from: i + 1, pwsh: true, ...(workdir === undefined ? {} : { workdir }) } : undefined
      }
      if (PWSH_VALUE_OPTIONS.has(option)) {
        if (option === '-workingdirectory' || option === '-wd') workdir = words[i + 1]
        i++
      }
    }
  }
  return undefined
}

/**
 * The command lines a wrapper may have been given: its one argument (a quoted command), the text as written, and that
 * text without its outer quotes (`cmd /s /c ""C:\\x y\\os-optics.cmd" project run ..."`).
 */
function wrappedLines(words: readonly string[], raw: string): string[] {
  const out: string[] = []
  if (words.length === 1) out.push(words[0]!)
  out.push(raw)
  if (raw.length >= 2 && raw.startsWith('"') && raw.endsWith('"')) out.push(raw.slice(1, -1))
  return [...new Set(out)]
}

/** Runs one line may name at most (a PowerShell loop names one per value). */
const MAX_REQUESTS = 64

function parseLine(command: string, cwd: string, platform: NodeJS.Platform, pwsh: boolean, depth: number, out: PublishRequest[]): void {
  const paths = platform === 'win32' ? win32 : posix
  const state = { folder: cwd, variables: new Map<string, string>() }
  /** `path` from the folder the line stands in; undefined when the line does not show it. */
  const at = (path: string): string | undefined => {
    if (path.includes(UNKNOWN)) return undefined
    if (paths.isAbsolute(path)) return paths.resolve(path)
    return state.folder === UNKNOWN ? undefined : paths.resolve(state.folder, path)
  }
  const visit = ({ words, starts, ends }: Segment): void => {
    if (words.length === 0) return
    const moved = changedDirectory(words)
    if (moved !== undefined) { state.folder = at(moved) ?? UNKNOWN; return }
    const wrapped = depth === 0 ? wrapper(words) : undefined
    if (wrapped !== undefined) {
      // One level: the wrapped line is parsed like a command line of its own, from this folder.
      const folder = wrapped.workdir === undefined ? state.folder : at(wrapped.workdir) ?? UNKNOWN
      const raw = command.slice(starts[wrapped.from], ends.at(-1))
      for (const line of wrappedLines(words.slice(wrapped.from), raw)) {
        const found: PublishRequest[] = []
        parseLine(line, folder, platform, pwsh && wrapped.pwsh, depth + 1, found)
        if (found.length > 0) { out.push(...found); break }
      }
      return
    }
    const args = engineRunArgs(words)
    if (args === undefined) return
    let runDir: string | undefined
    let project: string | undefined
    let contract: string | undefined
    for (let i = 0; i < args.length; i++) {
      const arg = args[i]!
      if (arg === '--out-dir') { runDir = args[i + 1]; i++; continue }
      if (arg.startsWith('--out-dir=')) { runDir = arg.slice('--out-dir='.length); continue }
      if (arg === '--status-contract') { contract = args[i + 1] ?? ''; i++; continue }
      if (arg.startsWith('--status-contract=')) { contract = arg.slice('--status-contract='.length); continue }
      if (VALUE_OPTIONS.has(arg)) { i++; continue }
      if (arg.startsWith('-')) continue
      project ??= arg
    }
    const folder = runDir === undefined || runDir === '' ? undefined : at(runDir)
    if (folder === undefined || out.length >= MAX_REQUESTS) return
    const file = project === undefined || project === '-' ? undefined : at(project)
    out.push({
      runDir: folder,
      ...(file === undefined ? {} : { project: file }),
      ...(contract === undefined ? {} : { statusContract: contract }),
    })
  }
  if (pwsh) { powershellCommands(command, state, visit); return }
  const { tokens, truncated } = tokenize(command, MAX_TOKENS)
  for (const segment of segments(tokens, truncated)) visit(segment)
}

/**
 * The runs a shell command line wrote with `os-optics project run ... --out-dir D` (the CLI by any path or Windows
 * launcher name, the PowerShell call operator, or the Engine module through a Python), resolved against the call's
 * working directory `cwd` (and a `cd DIR` earlier on the line). One level of `cmd /c`, `powershell -Command` and
 * `pwsh -c` is unwrapped. Bounded: a line longer than {@link MAX_COMMAND_CHARS} gives nothing.
 * @param platform - whose path rules resolve the folders (Windows paths on `win32`).
 * @param pwsh - the line is PowerShell's (`powershell-line.ts` says what is read of it): a backslash is a plain
 *   character, a backtick continues a line, and variables the line sets are followed. A run folder that the line does
 *   not show (`$env:X`, a command's output) names no run.
 */
export function publishRequests(command: string, cwd: string, platform: NodeJS.Platform = process.platform, pwsh = false): PublishRequest[] {
  if (command.length > MAX_COMMAND_CHARS) return []
  const out: PublishRequest[] = []
  parseLine(command, cwd, platform, pwsh, 0, out)
  return out
}

/**
 * Whether the command line leaves the Engine's status contract at `requirements` through its environment: every
 * mention of {@link STATUS_CONTRACT_ENV} (`VAR=...`, `export`, `set`, `$env:...`) assigns exactly `requirements`.
 */
export function commandKeepsRequirements(command: string): boolean {
  for (const match of command.matchAll(new RegExp(STATUS_CONTRACT_ENV, 'gi'))) {
    const rest = command.slice(match.index + STATUS_CONTRACT_ENV.length)
    if (!/^\s*=\s*(["']?)requirements\1(?![\w.-])/i.test(rest)) return false
  }
  return true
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

// ---- freshness: the run's manifest before and after the call

/** `<run dir>/manifest.json` as it was: absent, or its size, time and digest. */
export type ManifestSnapshot =
  | { readonly absent: true }
  | { readonly absent?: undefined; readonly size: number; readonly mtimeMs: number; readonly sha256: string; readonly bytes: Buffer }

export const MANIFEST = 'manifest.json'

/** Read `<runDir>/manifest.json` now (an unreadable one counts as absent). */
export async function manifestSnapshot(runDir: string): Promise<ManifestSnapshot> {
  const file = join(runDir, MANIFEST)
  try {
    const [info, bytes] = await Promise.all([stat(file), readFile(file)])
    if (!info.isFile()) return { absent: true }
    return { size: info.size, mtimeMs: info.mtimeMs, sha256: createHash('sha256').update(bytes).digest('hex'), bytes }
  } catch {
    return { absent: true }
  }
}

/** Whether the call wrote a manifest: one exists now and it is not the one that was there before the call. */
export function freshManifest(before: ManifestSnapshot, after: ManifestSnapshot): boolean {
  if (after.absent === true) return false
  if (before.absent === true) return true
  return before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.sha256 !== after.sha256
}

/**
 * The Engine's execution outcome of a run (`COMPLETED`, `PARTIAL`, `FAILED`, ...): `outcome.execution.outcome` of the
 * simulation result the manifest lists (the Kit's `live.adopt` reads it the same way), or undefined.
 */
export async function executionOutcome(runDir: string, manifest: Buffer): Promise<string | undefined> {
  let doc: unknown
  try { doc = JSON.parse(manifest.toString('utf8')) } catch { return undefined }
  const files = (doc as { files?: unknown } | null)?.files
  const listed = Array.isArray(files) ? files.filter((f): f is { name: string } => f !== null && typeof f === 'object'
    && (f as { role?: unknown }).role === 'simulation_result' && typeof (f as { name?: unknown }).name === 'string') : []
  for (const name of listed.length > 0 ? listed.map(f => f.name) : ['simulation_result.json']) {
    if (name.includes('/') || name.includes('\\')) continue
    let result: unknown
    try { result = JSON.parse(await readFile(join(runDir, name), 'utf8')) } catch { continue }
    for (const holder of [result, (result as { outcome?: unknown } | null)?.outcome]) {
      const value = ((holder as { execution?: unknown } | null)?.execution as { outcome?: unknown } | undefined)?.outcome
      if (typeof value === 'string') return value
    }
  }
  return undefined
}

/** Whether `path` lies in `folder` (or is it), after resolving symlinks of both; case-insensitive on Windows. */
async function within(path: string, folder: string, platform: NodeJS.Platform): Promise<boolean> {
  const real = async (p: string): Promise<string> => { try { return await realpath(p) } catch { return p } }
  const paths = platform === 'win32' ? win32 : posix
  const fold = (p: string): string => (platform === 'win32' ? p.toLowerCase() : p)
  const rel = paths.relative(fold(await real(folder)), fold(await real(path)))
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${paths.sep}`) && !paths.isAbsolute(rel))
}

// ---- the publisher

interface ExecutionLike {
  readonly name: string
  readonly arguments: unknown
  readonly agent?: AgentLike
  /** The model's call id (correlates pre- and post-execute). */
  readonly callId?: string
  readonly signal?: AbortSignal
}
interface ResultLike { readonly isError: boolean; readonly value?: unknown }

/** What one publication answered (the Kit's one JSON line), or why it did not run. */
export type PublishOutcome =
  | { readonly runDir: string; readonly answer: Record<string, unknown> }
  | { readonly runDir: string; readonly failed: string }

export interface RunPublishOptions {
  /** The Host process environment (finds the Kit; the shells inherit it); `process.env` by default. */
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
  /** Each run an Engine call named that is not handed over, with the reason (tests and diagnostics). */
  readonly onSkipped?: (skip: { runDir: string; reason: string }) => void
}

export interface RunPublishContext {
  get(name: string): unknown
  on(event: 'tools/pre-execute', listener: (exec: ExecutionLike, next: () => Promise<unknown>) => Promise<unknown>): unknown
  on(event: 'tools/post-execute', listener: (exec: ExecutionLike, result: ResultLike, next: () => Promise<unknown>) => Promise<unknown>): unknown
  readonly logger?: {
    warn(message: string, ...args: unknown[]): void; info?(message: string, ...args: unknown[]): void; debug?(message: string, ...args: unknown[]): void
  }
}

/** What pre-execute fixed for one call: its runs, their manifests before it, and the binding it runs under. */
interface Capture {
  readonly cwd: string
  readonly requests: readonly PublishRequest[]
  readonly before: ReadonlyMap<string, ManifestSnapshot>
  readonly binding: DesignBinding | undefined
  /** The command line leaves the status contract at `requirements` (its own environment assignments). */
  readonly keepsRequirements: boolean
}

/** Calls captured at once at most (a call another gate denies never reaches post-execute; the oldest are dropped). */
const MAX_CAPTURES = 256

/**
 * Publishes the runs Engine calls wrote; one in flight per run directory.
 *
 * Before a call (`beforeCall`, after every gate allowed it) the runs its command line names, each run's manifest as it
 * is, and the binding the call runs under are captured by call id. After it (`afterCall`) a run is handed to the Kit
 * only when the call wrote a new manifest there (fresh), and:
 * - exit 0: as before (the Kit verifies the run);
 * - exit 1 or 2: only under the `requirements` status contract (no other `--status-contract`, no other
 *   `OS_OPTICS_STATUS_CONTRACT` on the line or in the Host environment), when the fresh manifest's execution is
 *   `COMPLETED`: a completed calculation whose target was missed (1) or is undetermined (2);
 * - anything else (a real error, a cancelled or timed-out call, a background start): nothing.
 * A bound call's run outside its working folder (the captured binding's `dir`) is foreign and never handed over. The
 * publication runs under the captured binding even when the conversation's binding changed since.
 */
export class RunPublisher {
  private readonly inFlight = new Map<string, Promise<void>>()
  private readonly settling = new Set<Promise<void>>()
  private readonly captures = new Map<unknown, Capture>()
  private readonly ctx: RunPublishContext
  private readonly options: RunPublishOptions

  constructor(ctx: RunPublishContext, options: RunPublishOptions = {}) {
    this.ctx = ctx
    this.options = options
  }

  /** Every publication in flight has ended (tests). */
  async idle(): Promise<void> {
    while (this.inFlight.size > 0 || this.settling.size > 0) {
      await Promise.allSettled([...this.inFlight.values(), ...this.settling])
    }
  }

  /** Run directories being published now. */
  get running(): readonly string[] { return [...this.inFlight.keys()] }

  private get platform(): NodeJS.Platform { return this.options.platform ?? process.platform }

  private key(exec: ExecutionLike): unknown {
    return typeof exec.callId === 'string' && exec.callId !== '' ? `${exec.agent?.id ?? ''}\u0000${exec.callId}` : exec
  }

  /**
   * Before an allowed call: capture its runs, their manifests and its binding (only for a command line that runs the
   * Engine with `--out-dir`). Never throws.
   */
  async beforeCall(exec: ExecutionLike): Promise<void> {
    try {
      const args = exec.arguments as { command?: unknown; workdir?: unknown } | null
      const command = args?.command
      const agent = exec.agent
      if (typeof command !== 'string' || agent === undefined) return
      const cwd = this.callFolder(agent, args?.workdir)
      if (cwd === undefined) return
      const requests = publishRequests(command, cwd, this.platform, exec.name === 'pwsh')
      if (requests.length === 0) return
      const before = new Map<string, ManifestSnapshot>()
      for (const request of requests) before.set(request.runDir, await manifestSnapshot(request.runDir))
      const binding = await bindingOfAgent(this.options.bindings, agent, this.root(agent))
      this.captures.set(this.key(exec), { cwd, requests, before, binding, keepsRequirements: commandKeepsRequirements(command) })
      while (this.captures.size > MAX_CAPTURES) this.captures.delete(this.captures.keys().next().value)
    } catch (error) {
      this.ctx.logger?.warn(`os-optics run publish: ${errorText(error)}`)
    }
  }

  /**
   * After a tool call: start the publication of each run the call wrote that may be shown (class comment). Returns at
   * once; never throws.
   */
  afterCall(exec: ExecutionLike, result: ResultLike): void {
    try {
      const key = this.key(exec)
      const capture = this.captures.get(key)
      this.captures.delete(key)
      const command = (exec.arguments as { command?: unknown } | null)?.command
      const agent = exec.agent
      if (typeof command !== 'string' || agent === undefined || result.isError || exec.signal?.aborted === true) return
      const value = result.value as { exitCode?: unknown; cwd?: unknown; aborted?: unknown; timedOut?: unknown } | undefined
      if (value === undefined || value.aborted === true || value.timedOut === true) return
      const exit = value.exitCode
      if (exit !== 0 && exit !== 1 && exit !== 2) return
      if (exit !== 0 && capture === undefined) return
      const done = this.settle(agent, exit, command, exec.name === 'pwsh', value, capture)
        .catch((error: unknown) => { this.ctx.logger?.warn(`os-optics run publish: ${errorText(error)}`) })
        .finally(() => { this.settling.delete(done) })
      this.settling.add(done)
    } catch (error) {
      this.ctx.logger?.warn(`os-optics run publish: ${errorText(error)}`)
    }
  }

  private async settle(agent: AgentLike, exit: 0 | 1 | 2, command: string, pwsh: boolean,
                       value: { cwd?: unknown }, capture: Capture | undefined): Promise<void> {
    if (capture === undefined) {
      // A call pre-execute did not see (exit 0 only): the folder the result names, the binding of now; the Kit verifies.
      const workdir = value.cwd
      if (typeof workdir !== 'string' || workdir === '' || !(this.platform === 'win32' ? win32 : posix).isAbsolute(workdir)) return
      const binding = await bindingOfAgent(this.options.bindings, agent, this.root(agent))
      for (const request of publishRequests(command, workdir, this.platform, pwsh)) {
        if (await this.foreign(request, binding)) continue
        this.start(agent, request, workdir, binding)
      }
      return
    }
    const hostContract = (this.options.env ?? process.env)[STATUS_CONTRACT_ENV]?.trim().toLowerCase() ?? ''
    for (const request of capture.requests) {
      const after = await manifestSnapshot(request.runDir)
      if (!freshManifest(capture.before.get(request.runDir) ?? { absent: true }, after) || after.absent === true) {
        this.skip(request.runDir, after.absent === true ? 'no manifest after the call' : 'the manifest predates the call')
        continue
      }
      if (exit !== 0) {
        const contract = (request.statusContract ?? REQUIREMENTS_CONTRACT).trim().toLowerCase()
        if (contract !== REQUIREMENTS_CONTRACT || !capture.keepsRequirements || (hostContract !== '' && hostContract !== REQUIREMENTS_CONTRACT)) {
          this.skip(request.runDir, `exit ${exit} under a status contract other than ${REQUIREMENTS_CONTRACT}`)
          continue
        }
        const outcome = await executionOutcome(request.runDir, after.bytes)
        if (outcome !== 'COMPLETED') {
          this.skip(request.runDir, `exit ${exit} with execution ${outcome ?? 'not stated'}`)
          continue
        }
      }
      if (await this.foreign(request, capture.binding)) continue
      this.start(agent, request, capture.cwd, capture.binding)
    }
  }

  /** A bound call's run outside the binding's working folder (logged, never published). */
  private async foreign(request: PublishRequest, binding: DesignBinding | undefined): Promise<boolean> {
    if (binding?.dir === undefined || binding.dir === '') return false
    if (await within(request.runDir, binding.dir, this.platform)) return false
    this.skip(request.runDir, `outside the working folder ${binding.dir} of design ${binding.design}`)
    return true
  }

  private skip(runDir: string, reason: string): void {
    this.ctx.logger?.debug?.(`os-optics run publish: ${runDir}: not published (${reason})`)
    this.options.onSkipped?.({ runDir, reason })
  }

  /**
   * The call's folder: its absolute `workdir`, else the Session's effective folder (a bound Session's existing working
   * folder, design-binding.ts `effectiveFolder`, the folder the runtime runs it in; else its working directory), with a
   * relative `workdir` resolved against it. Called after the gate, so a registration of this very call is seen.
   */
  private callFolder(agent: AgentLike, workdir: unknown): string | undefined {
    const paths = this.platform === 'win32' ? win32 : posix
    if (typeof workdir === 'string' && workdir !== '' && paths.isAbsolute(workdir)) return paths.resolve(workdir)
    let session: unknown
    try { session = this.options.bindings?.effectiveFolder?.(agent.id) } catch { session = undefined }
    if (typeof session !== 'string' || session === '') {
      try { session = (this.ctx.get('workingDirectory') as { get(session: unknown): unknown } | undefined)?.get(agent.session) } catch { /* none */ }
    }
    if (typeof session !== 'string' || session === '' || !paths.isAbsolute(session)) return undefined
    return typeof workdir === 'string' && workdir !== '' ? paths.resolve(session, workdir) : session
  }

  private root(agent: AgentLike): string {
    try { return rootSessionId(agent.session.header, id => this.header(id)) } catch { return agent.id }
  }

  private start(agent: AgentLike, request: PublishRequest, cwd: string, binding: DesignBinding | undefined): void {
    const key = this.platform === 'win32' ? request.runDir.toLowerCase() : request.runDir
    if (this.inFlight.has(key)) return
    const done = this.publish(agent, request, cwd, binding)
      .then((outcome) => {
        if ('failed' in outcome) this.ctx.logger?.warn(`os-optics run publish: ${outcome.runDir}: ${outcome.failed}`)
        else this.ctx.logger?.info?.(`os-optics run publish: ${outcome.runDir}: ${String(outcome.answer.status)}${typeof outcome.answer.reason === 'string' ? ` (${outcome.answer.reason})` : ''}`)
        this.options.onPublished?.(outcome)
      })
      .catch((error: unknown) => { this.ctx.logger?.warn(`os-optics run publish: ${request.runDir}: ${errorText(error)}`) })
      .finally(() => { this.inFlight.delete(key) })
    this.inFlight.set(key, done)
  }

  private async publish(agent: AgentLike, request: PublishRequest, cwd: string, binding: DesignBinding | undefined): Promise<PublishOutcome> {
    const env = this.options.env ?? process.env
    const platform = this.platform
    const python = await resolveKitPython({ env, platform, ...(this.options.exists === undefined ? {} : { exists: this.options.exists }) })
    if (python === undefined) return { runDir: request.runDir, failed: `no Python of the OS Optics Kit (${KIT_PYTHON_ENV} unset, no ${KIT_COMMAND})` }
    const header = agent.session.header
    const identity = hostCallEnv(env, { header, root: this.root(agent), preset: this.preset(agent) })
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
 * Register the publisher: on `tools/pre-execute`, after every gate (the decision is returned untouched), it captures an
 * allowed Engine call; on `tools/post-execute` the call's own decision is returned untouched, and publication starts
 * after it (fire-and-forget).
 */
export function installRunPublish(ctx: RunPublishContext, options: RunPublishOptions = {}): RunPublisher {
  const publisher = new RunPublisher(ctx, options)
  ctx.on('tools/pre-execute', async (exec, next) => {
    const decision = await next()
    if ((decision as { kind?: unknown } | null)?.kind === 'allow') await publisher.beforeCall(exec)
    return decision
  })
  ctx.on('tools/post-execute', async (exec, result, next) => {
    const decision = await next()
    publisher.afterCall(exec, result)
    return decision
  })
  return publisher
}
