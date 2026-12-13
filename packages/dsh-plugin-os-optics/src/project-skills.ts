/**
 * OS Optics project skills: a `ctx.skills` provider for `<project>/.os-optics/skills`.
 *
 * Skills that OS Optics keeps private to one project live in `.os-optics/skills`. An ordinary DeepSeek Harness
 * opening the same folder does not load this plugin and so never sees them; it reads only the shared project
 * folders `.dsh/skills` and `.agents/skills`.
 *
 * Lookup order inside OS Optics (the pinned runtime, @deepseek-ai/dsh 0.2.2-rc.5): the runtime's local provider is
 * mounted in every agent preset, and a preset's own layer wins a duplicate name outright over this Host-level
 * provider. A name therefore resolves, first match wins, to
 *
 *   1. the shared project folders `.dsh/skills`, then `.agents/skills`;
 *   2. the OS Optics user folders `$DSH_HOME/skills`, then `$DSH_AGENTS_HOME/skills` (inside the OS Optics data
 *      folder, never the user's own `~/.dsh` or `~/.agents`);
 *   3. the official skills shipped with OS Optics (`$DSH_BUNDLED_SKILL_DIR`);
 *   4. this project's private `.os-optics/skills`.
 *
 * So a private project skill never replaces a shared, user-maintained or official one: it is used under its own,
 * unused name. When a private skill's name is already taken, the provider logs a warning naming the folder that
 * wins (see `shadowingRoots`).
 *
 * Discovery follows the local provider's rules: a directory bundle `<name>/SKILL.md` or a flat `<name>.md`, YAML
 * frontmatter with `name` and `description`, kebab-case names, and the `disable-model-invocation` and
 * `user-invocable` keys. The project root is the nearest ancestor of the lookup cwd that holds a `.os-optics`
 * folder or a `.git` entry; without either it is the cwd itself.
 */
import { readFile, readdir, realpath, stat } from 'node:fs/promises'
import { dirname, join, resolve, sep } from 'node:path'
import { parse } from 'yaml'

export const PROVIDER_NAME = 'os-optics-project'
export const PROJECT_SKILL_SOURCE = 'project-os-optics'
export const PROJECT_SKILL_RANK = 50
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

/** The project root of a lookup: nearest ancestor holding `.os-optics/` or `.git`, else the cwd itself. */
export async function findProjectRoot(cwd: string): Promise<string> {
  const start = resolve(cwd)
  let current = start
  while (true) {
    if (await isDirectory(join(current, '.os-optics')) || await exists(join(current, '.git'))) return current
    const parent = dirname(current)
    if (parent === current) return start
    current = parent
  }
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
    const candidates = await discover(root, this.logger)
    options.signal?.throwIfAborted()
    await this.warnShadowed(candidates, options.cwd)
    await this.watch(root)
    return candidates
  }

  /** Log once per skill file when a folder that comes first already uses its name. */
  private async warnShadowed(candidates: Candidate[], cwd: string): Promise<void> {
    if (candidates.length === 0) return
    const roots = await shadowingRoots(cwd, process.env)
    for (const candidate of candidates) {
      for (const root of roots) {
        if (!await skillExists(root, candidate.name)) continue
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
    const parsed = await parseSkillFile(candidate.locator.path, this.logger)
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
    const normalized = resolve(path)
    for (const root of this.watched.keys()) {
      if (normalized === root || normalized.startsWith(root + sep)) {
        this.control.invalidate()
        return
      }
    }
    if (normalized.split(sep).join('/').includes('/.os-optics/skills/')) this.control.invalidate()
  }

  dispose(): void {
    if (this.timer !== undefined) clearInterval(this.timer)
    this.timer = undefined
    this.watched.clear()
  }

  /** Watch a skill folder (existing or not) by polling a cheap signature, so files added outside the model count. */
  private async watch(root: string): Promise<void> {
    if (this.control.signal.aborted) return
    const signature = await folderSignature(root)
    this.watched.delete(root)
    this.watched.set(root, signature)
    while (this.watched.size > MAX_WATCHED_ROOTS) {
      const oldest = this.watched.keys().next().value
      if (oldest === undefined) break
      this.watched.delete(oldest)
    }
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
export async function discover(root: string, logger: Logger, provider = PROVIDER_NAME): Promise<Candidate[]> {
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
    const locator: Locator | undefined = kind === 'directory' ? { path: join(full, 'SKILL.md'), directory: full }
      : kind === 'file' && entry.name.endsWith('.md') ? { path: full, directory: root } : undefined
    if (locator === undefined) continue
    const parsed = await parseSkillFile(locator.path, logger)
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

export async function parseSkillFile(path: string, logger: Logger): Promise<Parsed | undefined> {
  let resolved: string
  let raw: string
  try {
    resolved = await realpath(path)
    raw = await readFile(resolved, 'utf8')
  } catch (error) {
    if (isAbsent(error)) return undefined
    throw error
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
    const target = entry.isDirectory() || entry.isSymbolicLink() ? join(full, 'SKILL.md') : full
    try {
      const info = await stat(target)
      parts.push(`${entry.name}:${info.size}:${info.mtimeMs}`)
    } catch {
      parts.push(`${entry.name}:-`)
    }
  }
  return parts.join('|')
}

/** Folders whose skills come before `.os-optics/skills`, in lookup order (see the module comment). */
export async function shadowingRoots(cwd: string, env: Record<string, string | undefined>): Promise<string[]> {
  const project = await gitRoot(resolve(cwd))
  const home = env.HOME ?? env.USERPROFILE ?? ''
  const dshHome = nonBlank(env.DSH_HOME) ?? join(home, '.dsh')
  const agentsHome = nonBlank(env.DSH_AGENTS_HOME) ?? join(home, '.agents')
  const roots = [join(project, '.dsh', 'skills'), join(project, '.agents', 'skills'), join(dshHome, 'skills'),
    join(agentsHome, 'skills')]
  const bundled = nonBlank(env.DSH_BUNDLED_SKILL_DIR)
  if (bundled !== undefined) roots.push(resolve(bundled))
  return roots
}

/** The runtime's own project root: the nearest ancestor holding `.git`, else the cwd. */
async function gitRoot(start: string): Promise<string> {
  let current = start
  while (true) {
    if (await exists(join(current, '.git'))) return current
    const parent = dirname(current)
    if (parent === current) return start
    current = parent
  }
}

async function skillExists(root: string, name: string): Promise<boolean> {
  return await exists(join(root, name, 'SKILL.md')) || await exists(join(root, `${name}.md`))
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

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory()
  } catch {
    return false
  }
}

function isAbsent(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code
  return code === 'ENOENT' || code === 'ENOTDIR'
}
