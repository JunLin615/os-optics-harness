/**
 * OS Optics project skills: a `ctx.skills` provider for `<project>/.os-optics/skills`.
 *
 * Skills that OS Optics keeps private to one project live in `.os-optics/skills`. An ordinary DeepSeek Harness
 * opening the same folder does not load this plugin and so never sees them; it reads only the shared project
 * folders `.dsh/skills` and `.agents/skills`.
 *
 * Lookup order inside OS Optics (the pinned runtime; observed on @deepseek-ai/dsh 0.2.2-rc.5 and 0.3.0-rc.2): the runtime's local provider is
 * mounted in every agent preset, and a preset's own layer wins a duplicate name outright over this Host-level
 * provider. Inside the Host (global) layer, this provider's rank comes after the runtime's bundled rank, so the
 * runtime's own bundled skills (Office and the like) win too, and so would a Host-level local provider in another
 * composition. A name therefore resolves, first match wins, to
 *
 *   1. the shared project folders `.dsh/skills`, then `.agents/skills`;
 *   2. the agent preset's own skills (its custom skill folder);
 *   3. the OS Optics user folders `$DSH_HOME/skills`, then `$DSH_AGENTS_HOME/skills` (inside the OS Optics data
 *      folder, never the user's own `~/.dsh` or `~/.agents`);
 *   4. the official skills shipped with OS Optics (`$DSH_BUNDLED_SKILL_DIR`);
 *   5. the runtime's own bundled skills (Office and the like);
 *   6. this project's private `.os-optics/skills`.
 *
 * So a private project skill never replaces a shared, user-maintained or official one: it is used under its own,
 * unused name. When a private skill's name is already taken, the provider logs a warning naming the folder that
 * wins (see `shadowingRoots`).
 *
 * Discovery follows the local provider's rules: a directory bundle `<name>/SKILL.md` or a flat `<name>.md`, YAML
 * frontmatter with `name` and `description`, kebab-case names, and the `disable-model-invocation` and
 * `user-invocable` keys. The project root follows the runtime's rule (the nearest ancestor of the lookup cwd that
 * holds a `.git` entry, else the cwd itself) with one OS Optics addition: a `.git` at the user's home folder does
 * not count, so a home-folder repository never makes every project share one private folder. A skill file whose real path leaves the folder (through a
 * symbolic link) is skipped, so nothing outside the project's skill folder reaches the model through it.
 */
import { readFile, readdir, realpath, stat } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { parse } from 'yaml'

export const PROVIDER_NAME = 'os-optics-project'
export const PROJECT_SKILL_SOURCE = 'project-os-optics'
/** After the runtime's bundled rank (600), so every built-in skill of the same layer wins a duplicate name. */
export const PROJECT_SKILL_RANK = 700
export const PROJECT_SKILL_DIR = join('.os-optics', 'skills')
/** Most project roots whose skill folder is checked for changes at one time. */
export const MAX_WATCHED_ROOTS = 32
/** Milliseconds between two checks of a watched skill folder. */
export const POLL_INTERVAL_MS = 2000

const SKILL_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

export interface InvocationPolicy {
  readonly modelInvocable: boolean
  readonly userInvocable: boolean
}

export interface Locator {
  readonly path: string
  readonly directory: string
  /** The skill folder the file must stay inside. */
  readonly root: string
}

export interface Candidate {
  readonly name: string
  readonly description: string
  readonly whenToUse?: string
  readonly invocation: InvocationPolicy
  readonly provider: string
  readonly source: string
  readonly rank: number
  readonly locator: Locator
  readonly resourceBase: { readonly kind: 'directory'; readonly path: string }
  readonly path: string
  readonly metadata?: Readonly<Record<string, unknown>>
}

export interface Definition extends Omit<Candidate, 'rank' | 'locator'> {
  readonly content: string
}

export interface LookupOptions {
  readonly cwd?: string | undefined
  readonly signal?: AbortSignal | undefined
}

export interface Logger {
  warn(message: string): void
}

export interface Control {
  readonly signal: AbortSignal
  readonly invalidate: () => void
}

interface Parsed {
  name: string
  description: string
  whenToUse?: string
  invocation: InvocationPolicy
  metadata?: Record<string, unknown>
  path: string
  content: string
}

/** The project root of a lookup: the nearest ancestor holding `.git` (not the home folder), else the cwd itself. */
export async function findProjectRoot(cwd: string): Promise<string> {
  return await gitRoot(resolve(cwd), true)
}

/** The private skill folder of the project that holds `cwd`. */
export async function projectSkillRoot(cwd: string): Promise<string> {
  return join(await findProjectRoot(cwd), PROJECT_SKILL_DIR)
}

export class ProjectSkillProvider {
  readonly name = PROVIDER_NAME
  private readonly watched = new Map<string, string>()
  private timer: ReturnType<typeof setInterval> | undefined
  private polling = false
  private readonly warned = new Set<string>()
  private readonly logger: Logger
  private readonly control: Control
  private readonly pollIntervalMs: number

  constructor(logger: Logger, control: Control, pollIntervalMs = POLL_INTERVAL_MS) {
    this.logger = logger
    this.control = control
    this.pollIntervalMs = pollIntervalMs
    control.signal.addEventListener('abort', () => this.dispose(), { once: true })
  }

  async list(options: LookupOptions): Promise<Candidate[]> {
    if (options.cwd === undefined) return []
    const root = await projectSkillRoot(options.cwd)
    options.signal?.throwIfAborted()
    // Take the signature first, so a change that lands during discovery is seen by the next poll.
    const signature = await folderSignature(root)
    const candidates = await discover(root, this.logger)
    options.signal?.throwIfAborted()
    await this.warnShadowed(candidates, options.cwd)
    this.watch(root, signature)
    return candidates
  }

  /** Log once per skill file when a folder that comes first already uses its name. */
  private async warnShadowed(candidates: Candidate[], cwd: string): Promise<void> {
    if (candidates.length === 0) return
    const roots = await shadowingRoots(cwd, process.env)
    const names = new Map<string, Set<string>>()
    for (const root of roots) names.set(root, await skillNames(root))
    for (const candidate of candidates) {
      for (const root of roots) {
        if (names.get(root)?.has(candidate.name) !== true) continue
        const key = `${candidate.path}\0${root}`
        if (!this.warned.has(key)) {
          this.warned.add(key)
          this.logger.warn(`OS Optics project skill "${candidate.name}" (${candidate.path}) is not used: ` +
            `${root} already has a skill of that name, and it comes first. Give the project skill another name.`)
        }
        break
      }
    }
  }

  async get(candidate: Candidate, options: LookupOptions): Promise<Definition | undefined> {
    options.signal?.throwIfAborted()
    const parsed = await parseSkillFile(candidate.locator.path, this.logger, candidate.locator.root)
    if (parsed === undefined) return undefined
    return {
      name: parsed.name,
      description: parsed.description,
      ...(parsed.whenToUse !== undefined ? { whenToUse: parsed.whenToUse } : {}),
      invocation: parsed.invocation,
      provider: this.name,
      source: PROJECT_SKILL_SOURCE,
      resourceBase: { kind: 'directory', path: candidate.locator.directory },
      path: parsed.path,
      ...(parsed.metadata !== undefined ? { metadata: parsed.metadata } : {}),
      content: parsed.content,
    }
  }

  /** A model-facing write or edit landed on `path`: refresh the catalog when it is inside a project skill folder. */
  observeMutation(path: string): void {
    // Only skill files change the catalog; resources such as `references/` do not.
    if (!path.toLowerCase().endsWith('.md')) return
    const normalized = resolve(path)
    for (const root of this.watched.keys()) {
      if (normalized === root || isInside(root, normalized)) {
        this.control.invalidate()
        return
      }
    }
  }

  dispose(): void {
    if (this.timer !== undefined) clearInterval(this.timer)
    this.timer = undefined
    this.watched.clear()
  }

  /** Watch a skill folder (existing or not) by polling a cheap signature, so files added outside the model count. */
  private watch(root: string, signature: string): void {
    if (this.control.signal.aborted) return
    this.watched.delete(root)
    this.watched.set(root, signature)
    let evicted = false
    while (this.watched.size > MAX_WATCHED_ROOTS) {
      const oldest = this.watched.keys().next().value
      if (oldest === undefined) break
      this.watched.delete(oldest)
      evicted = true
    }
    // A folder no longer polled must not keep a cached catalog: drop it, and the next lookup lists it again.
    if (evicted) this.control.invalidate()
    if (this.timer === undefined) {
      this.timer = setInterval(() => { void this.poll() }, this.pollIntervalMs)
      this.timer.unref?.()
    }
  }

  /** Compare every watched folder with its last signature; one change invalidates the catalog once. */
  async poll(): Promise<boolean> {
    if (this.polling || this.control.signal.aborted) return false
    this.polling = true
    try {
      let changed = false
      for (const [root, before] of [...this.watched]) {
        const after = await folderSignature(root)
        if (after !== before && this.watched.has(root)) {
          this.watched.set(root, after)
          changed = true
        }
      }
      if (changed && !this.control.signal.aborted) this.control.invalidate()
      return changed
    } finally {
      this.polling = false
    }
  }
}

/** Candidates of one skill folder, sorted by entry name; a missing folder has none. */
export async function discover(root: string, logger: Logger, provider = PROVIDER_NAME, contain = true): Promise<Candidate[]> {
  let entries
  try {
    entries = await readdir(root, { withFileTypes: true })
  } catch (error) {
    if (isAbsent(error)) return []
    throw error
  }
  const out: Candidate[] = []
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const full = join(root, entry.name)
    const kind = await entryKind(full, entry, logger)
    const locator: Locator | undefined = kind === 'directory' ? { path: join(full, 'SKILL.md'), directory: full, root }
      : kind === 'file' && entry.name.endsWith('.md') ? { path: full, directory: root, root } : undefined
    if (locator === undefined) continue
    const parsed = await parseSkillFile(locator.path, logger, contain ? root : undefined)
    if (parsed === undefined) continue
    out.push({
      name: parsed.name,
      description: parsed.description,
      ...(parsed.whenToUse !== undefined ? { whenToUse: parsed.whenToUse } : {}),
      invocation: parsed.invocation,
      provider,
      source: PROJECT_SKILL_SOURCE,
      rank: PROJECT_SKILL_RANK,
      locator,
      resourceBase: { kind: 'directory', path: locator.directory },
      path: parsed.path,
      ...(parsed.metadata !== undefined ? { metadata: parsed.metadata } : {}),
    })
  }
  return out
}

async function entryKind(full: string, entry: { isDirectory(): boolean; isFile(): boolean; isSymbolicLink(): boolean },
                         logger: Logger): Promise<'directory' | 'file' | undefined> {
  if (entry.isDirectory()) return 'directory'
  if (entry.isFile()) return 'file'
  if (!entry.isSymbolicLink()) return undefined
  try {
    const info = await stat(full)
    return info.isDirectory() ? 'directory' : info.isFile() ? 'file' : undefined
  } catch (error) {
    logger.warn(`skill entry ${full} ignored: failed to follow symbolic link: ${String(error)}`)
    return undefined
  }
}

/**
 * Parse one skill file. With `within`, a file whose real path is not inside the real path of that folder is skipped.
 * An unreadable entry is skipped with a warning, so one bad entry never hides the rest of the folder.
 */
export async function parseSkillFile(path: string, logger: Logger, within?: string): Promise<Parsed | undefined> {
  let resolved: string
  let raw: string
  try {
    resolved = await realpath(path)
    if (within !== undefined) {
      const base = await realpath(within)
      if (!isInside(base, resolved)) {
        logger.warn(`skill file ${path} ignored: it resolves outside ${within}`)
        return undefined
      }
    }
    raw = await readFile(resolved, 'utf8')
  } catch (error) {
    if (isAbsent(error)) return undefined
    logger.warn(`skill file ${path} ignored: ${String(error)}`)
    return undefined
  }
  let front: { data: Record<string, unknown>; body: string } | undefined
  try {
    front = parseFrontmatter(raw)
  } catch (error) {
    logger.warn(`skill file ${path} ignored: invalid YAML frontmatter: ${String(error)}`)
    return undefined
  }
  if (front === undefined) {
    logger.warn(`skill file ${path} ignored: missing YAML frontmatter`)
    return undefined
  }
  const name = stringField(front.data, 'name')
  const description = stringField(front.data, 'description')
  if (name === undefined || description === undefined) {
    logger.warn(`skill file ${path} ignored: frontmatter requires name and description`)
    return undefined
  }
  if (!SKILL_NAME.test(name)) {
    logger.warn(`skill file ${path} ignored: invalid skill name "${name}"`)
    return undefined
  }
  let invocation: InvocationPolicy
  try {
    invocation = invocationPolicy(front.data)
  } catch (error) {
    logger.warn(`skill file ${path} ignored: invalid invocation frontmatter: ${String(error)}`)
    return undefined
  }
  const whenToUse = stringField(front.data, 'whenToUse')
  const metadata = front.data.metadata
  return {
    name,
    description,
    ...(whenToUse !== undefined ? { whenToUse } : {}),
    invocation,
    ...(typeof metadata === 'object' && metadata !== null && !Array.isArray(metadata)
      ? { metadata: metadata as Record<string, unknown> } : {}),
    path: resolved,
    content: front.body.trim(),
  }
}

export function parseFrontmatter(raw: string): { data: Record<string, unknown>; body: string } | undefined {
  const firstEnd = raw.indexOf('\n')
  if (firstEnd < 0 || raw.slice(0, firstEnd).replace(/\r$/, '') !== '---') return undefined
  let lineStart = firstEnd + 1
  while (lineStart <= raw.length) {
    const next = raw.indexOf('\n', lineStart)
    const lineEnd = next < 0 ? raw.length : next
    if (raw.slice(lineStart, lineEnd).replace(/\r$/, '') === '---') {
      const data: unknown = parse(raw.slice(firstEnd + 1, lineStart))
      if (typeof data !== 'object' || data === null || Array.isArray(data)) return undefined
      return { data: data as Record<string, unknown>, body: raw.slice(next < 0 ? raw.length : next + 1) }
    }
    if (next < 0) break
    lineStart = next + 1
  }
  return undefined
}

function invocationPolicy(data: Record<string, unknown>): InvocationPolicy {
  for (const [legacy, canonical] of [['disableModelInvocation', 'disable-model-invocation'],
    ['modelInvocable', 'disable-model-invocation'], ['userInvocable', 'user-invocable']] as const) {
    if (Object.hasOwn(data, legacy)) throw new Error(`frontmatter field "${legacy}" is unsupported; use "${canonical}"`)
  }
  return {
    modelInvocable: frontmatterBoolean(data, 'disable-model-invocation') !== true,
    userInvocable: frontmatterBoolean(data, 'user-invocable') !== false,
  }
}

function frontmatterBoolean(data: Record<string, unknown>, key: string): boolean | undefined {
  if (!Object.hasOwn(data, key)) return undefined
  const value = data[key]
  if (typeof value === 'boolean') return value
  if (value === 1 || value === '1') return true
  if (value === 0 || value === '0') return false
  if (typeof value === 'string') {
    const lower = value.toLowerCase()
    if (lower === 'true' || lower === 'yes' || lower === 'on') return true
    if (lower === 'false' || lower === 'no' || lower === 'off') return false
  }
  throw new Error(`frontmatter field "${key}" must be a boolean`)
}

function stringField(data: Record<string, unknown>, key: string): string | undefined {
  const value = data[key]
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

/** Names, kinds, sizes and modification times of a folder's direct entries and of each bundle's SKILL.md. */
export async function folderSignature(root: string): Promise<string> {
  let entries
  try {
    entries = await readdir(root, { withFileTypes: true })
  } catch {
    return 'absent'
  }
  const parts: string[] = []
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const full = join(root, entry.name)
    try {
      const followed = entry.isSymbolicLink() ? await stat(full) : undefined
      const isDirectory = entry.isDirectory() || followed?.isDirectory() === true
      const info = await stat(isDirectory ? join(full, 'SKILL.md') : full)
      parts.push(`${entry.name}:${info.size}:${info.mtimeMs}`)
    } catch {
      parts.push(`${entry.name}:-`)
    }
  }
  return parts.join('|')
}

/**
 * Folders whose skills come before `.os-optics/skills`, in lookup order (see the module comment). Homes resolve as
 * the runtime resolves them (blank means unset, `~` expands, relative paths resolve against the process cwd). The
 * preset's own skill folder is added when the runtime's preset package can be found; the runtime's in-memory bundled
 * skills (Office and the like) are not folders, and the runtime itself logs when one of them wins.
 */
export async function shadowingRoots(cwd: string, env: Record<string, string | undefined>): Promise<string[]> {
  // The runtime's own walk (the home folder counts there), since these are the runtime's folders.
  const project = await gitRoot(resolve(cwd), false)
  const dshHome = homeRoot(env.DSH_HOME, '.dsh')
  const agentsHome = homeRoot(env.DSH_AGENTS_HOME, '.agents')
  const roots = [join(project, '.dsh', 'skills'), join(project, '.agents', 'skills')]
  const preset = presetSkillDir()
  if (preset !== undefined) roots.push(preset)
  roots.push(join(dshHome, 'skills'), join(agentsHome, 'skills'))
  const bundled = nonBlank(env.DSH_BUNDLED_SKILL_DIR)
  if (bundled !== undefined) roots.push(resolve(expandHome(bundled)))
  return roots
}

function homeRoot(configured: string | undefined, fallback: string): string {
  return resolve(expandHome(nonBlank(configured) ?? join(homedir(), fallback)))
}

function expandHome(path: string): string {
  if (path === '~') return homedir()
  if (path.startsWith('~/') || path.startsWith('~\\')) return join(homedir(), path.slice(2))
  return path
}

/** The preset package's `skills` folder (the runtime's custom skill dir), when it can be resolved; else undefined. */
function presetSkillDir(): string | undefined {
  for (const from of [import.meta.url, process.argv[1]]) {
    if (from === undefined || from === '') continue
    try {
      return join(dirname(createRequire(from).resolve('@deepseek-ai/dsh-agent-preset/package.json')), 'skills')
    } catch {
      // Not resolvable from here; try the next anchor.
    }
  }
  return undefined
}

/** The nearest ancestor holding `.git`, else `start`; with `skipHome`, a `.git` at the home folder does not count. */
async function gitRoot(start: string, skipHome: boolean): Promise<string> {
  const home = resolve(homedir())
  let current = start
  while (true) {
    if (!(skipHome && samePath(current, home)) && await exists(join(current, '.git'))) return current
    const parent = dirname(current)
    if (parent === current) return start
    current = parent
  }
}

const quiet: Logger = { warn: () => {} }

/** Names of the valid skills in one folder (the runtime's `.system` entry aside). */
async function skillNames(root: string): Promise<Set<string>> {
  // The runtime follows links out of its folders, so no containment here; and a folder that cannot be read only
  // loses its warnings, never the listing.
  try {
    const skills = await discover(root, quiet, PROVIDER_NAME, false)
    return new Set(skills.filter((skill) => !skill.locator.directory.endsWith(`${sep}.system`)).map((skill) => skill.name))
  } catch {
    return new Set()
  }
}

/** `path` lies strictly inside `base` (case-insensitively on Windows, as `path.relative` compares there). */
function isInside(base: string, path: string): boolean {
  const rel = relative(base, path)
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
}

function samePath(a: string, b: string): boolean {
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b
}

function nonBlank(value: string | undefined): string | undefined {
  return value !== undefined && value.trim() !== '' ? value : undefined
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path)
    return true
  } catch {
    return false
  }
}

function isAbsent(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code
  return code === 'ENOENT' || code === 'ENOTDIR'
}
