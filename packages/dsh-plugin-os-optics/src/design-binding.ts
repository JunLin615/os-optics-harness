/**
 * The design binding on the plugin Host (`design-binding-contract.ts`): which optical design each conversation writes.
 *
 * - **The store** (`DesignBindings`, the process-wide `designBindings`): the binding of every Session that has one of
 *   its own (a lead's, a helper's variant, a rewind or side child's inherited copy), kept in memory and written
 *   atomically to `<OS_OPTICS_DATA_DIR>/oso/designs/bindings.json` (no data folder: memory only). A helper has no
 *   binding of its own until it takes a variant: it writes its lead's design (and variant). `bindingFor` answers
 *   synchronously (the shell environment needs that); `ensureBinding` first walks a cold lineage through the stored
 *   Session headers (`sessionPersistence.stat`): a subagent follows its parent, a rewind child takes a copy of its
 *   source's binding, a side child the same design without the variant (a new entry point).
 * - **Registrations**: `<workspace>/.os-optics/designs/<id>/design.json`, written here only (atomically). The Kit keeps
 *   the design's tree and team store in the same folder.
 * - **The gate** (`tools/pre-execute`): a shell command may not set or clear a `DSH_OSO_DESIGN_*` variable itself; and
 *   right before the first design write of a conversation that has no design (a Kit, Engine or workspace-script
 *   command that changes something, or a file tool writing inside the workspace), the runtime registers a NEW design
 *   (title from the conversation's first user message) and binds the conversation to it, so the write lands in it.
 *   A question that is only answered never creates a design.
 * - **The model tool `design`**: current, list, new, continue, variant, derive, show (`designTool`).
 * - **The route** `DESIGN_BINDING_PATH` for the workbench: status, list, new, continue, variant, derive.
 *
 * A binding never changes under running work: rebinding a conversation whose lead or helpers are inside a turn (other
 * than the caller's own step) is refused `DESIGN_BUSY`. Browsing, listing and `show` never change a binding.
 */
import { randomBytes } from 'node:crypto'
import { copyFileSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { writeJsonAtomic } from './import-files.ts'
import { hostCallEnv, isSubagent, useBindingSource, type HeaderLike } from './identity-env.ts'
import { currentMode, type DesignMode } from './policy.ts'
import {
  DESIGN_BINDING_PATH, DESIGN_BINDING_SCHEMA, DESIGN_FILE, DESIGN_ID_PATTERN, DESIGN_SCHEMA, DESIGN_STORE_DIR,
  DESIGN_TOOL, DESIGNS_DIR, LEGACY_DESIGN, NODE_ID_PATTERN, SPEC_MAX, TITLE_MAX, bindingEnv, parseDesignBindingRequest,
  type BindingEnvKey, type BindingOrigin, type DesignBinding, type DesignBindingAnswer, type DesignBindingError,
  type DesignBindingErrorCode, type DesignBindingRequest, type DesignRecord, type DesignSource, type DesignSummary,
} from './design-binding-contract.ts'

export const BINDINGS_SCHEMA = 'os-optics.design-bindings'
/** The store file, relative to the data folder. */
export const BINDINGS_FILE: readonly string[] = Object.freeze(['oso', 'designs', 'bindings.json'])
export const DENIAL_INFO_NAME = 'OsOpticsDesignBinding'
/** Most rows a list or a refusal names. */
export const MAX_ROWS = 50

// ------------------------------------------------------------------------------------------------ text

/** NFKC, whitespace collapsed, trimmed. */
export function normalizeText(value: unknown): string {
  return typeof value === 'string' ? value.normalize('NFKC').replace(/\s+/g, ' ').trim() : ''
}

/** `value` normalized and cut to `max` characters (code points), the last one an ellipsis when cut. */
export function clip(value: unknown, max: number): string {
  const chars = [...normalizeText(value)]
  return chars.length <= max ? chars.join('') : `${chars.slice(0, max - 1).join('').trimEnd()}…`
}

const key = (value: unknown): string => normalizeText(value).toLowerCase()

// ------------------------------------------------------------------------------------------------ registrations

/** `<workspace>/.os-optics/designs/<id>`: the design's tree root and the parent of its team store. */
export function designDir(workspace: string, id: string): string {
  return join(workspace, DESIGN_STORE_DIR, DESIGNS_DIR, id)
}

function readJson(file: string): unknown {
  try { return JSON.parse(readFileSync(file, 'utf8')) as unknown } catch { return undefined }
}

function isSource(value: unknown): value is DesignSource {
  if (value === null || typeof value !== 'object') return false
  const record = value as Record<string, unknown>
  if (record.node !== undefined && typeof record.node !== 'string') return false
  return record.legacy === true || (typeof record.design === 'string' && DESIGN_ID_PATTERN.test(record.design))
}

/** A design's registration, or undefined when absent, unreadable or not a registration of that id. */
export function readDesign(workspace: string, id: string): DesignRecord | undefined {
  if (!DESIGN_ID_PATTERN.test(id)) return undefined
  const doc = readJson(join(designDir(workspace, id), DESIGN_FILE)) as Partial<DesignRecord> | undefined
  if (doc === undefined || doc === null || typeof doc !== 'object' || doc.schema !== DESIGN_SCHEMA || doc.id !== id) return undefined
  if (typeof doc.title !== 'string' || typeof doc.created_at !== 'string') return undefined
  return {
    schema: DESIGN_SCHEMA, v: 1, id, title: doc.title, spec: typeof doc.spec === 'string' ? doc.spec : '',
    created_at: doc.created_at, updated_at: typeof doc.updated_at === 'string' ? doc.updated_at : doc.created_at,
    created_by: { root: typeof doc.created_by?.root === 'string' ? doc.created_by.root : '' },
    source: isSource(doc.source) ? doc.source : null,
  }
}

/** Every registered design of a workspace, oldest first (folders without a valid registration are skipped). */
export function listDesigns(workspace: string): DesignRecord[] {
  let names: string[]
  try {
    names = readdirSync(join(workspace, DESIGN_STORE_DIR, DESIGNS_DIR), { withFileTypes: true })
      .filter(entry => entry.isDirectory() && DESIGN_ID_PATTERN.test(entry.name)).map(entry => entry.name)
  } catch {
    return []
  }
  return names.map(name => readDesign(workspace, name)).filter((r): r is DesignRecord => r !== undefined)
    .sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id))
}

/** A fresh runtime design id: `d-` and 12 lowercase hex digits. */
export function newDesignId(random: (size: number) => Uint8Array = randomBytes): string {
  return `d-${Buffer.from(random(6)).toString('hex')}`
}

/** Whether anything besides the registration was written to the design's folder (its tree or team store). */
export function hasWrites(workspace: string, id: string): boolean {
  try {
    return readdirSync(designDir(workspace, id)).some(name => name !== DESIGN_FILE && !name.endsWith('.tmp'))
  } catch {
    return false
  }
}

/** Whether the workspace holds unscoped (pre-binding) Kit records: the workspace-wide tree or team store. */
export function legacyExists(workspace: string): boolean {
  // Real history only: a team record, or a node in the workspace-wide tree. An empty tree is no history (the
  // launcher creates one for every project Viewer it starts).
  const store = join(workspace, DESIGN_STORE_DIR)
  try { if (statSync(join(store, 'team', 'journal.jsonl')).isFile()) return true } catch { /* absent */ }
  try { return readdirSync(join(store, 'nodes')).some(name => name.endsWith('.json')) } catch { return false }
}

/** HEAD of a design's tree (or of the workspace-wide tree for `legacy`), read from its ref files. */
export function headOf(workspace: string, id: string | undefined): { branch?: string; node?: string } | undefined {
  const root = id === undefined ? join(workspace, DESIGN_STORE_DIR) : designDir(workspace, id)
  let head: string
  try { head = readFileSync(join(root, 'refs', 'HEAD'), 'utf8').trim() } catch { return undefined }
  if (head.startsWith('ref: refs/heads/')) {
    const branch = head.slice('ref: refs/heads/'.length)
    let node: string | undefined
    try { node = readFileSync(join(root, 'refs', 'heads', branch), 'utf8').trim() } catch { node = undefined }
    return { branch, ...(node !== undefined && NODE_ID_PATTERN.test(node) ? { node } : {}) }
  }
  return NODE_ID_PATTERN.test(head) ? { node: head } : undefined
}

function mtimeIso(file: string): string | undefined {
  try { return statSync(file).mtime.toISOString() } catch { return undefined }
}

/** When a design last changed: its registration, its tree journal or its team journal, whichever is newest. */
export function updatedAt(workspace: string, record: DesignRecord): string {
  const dir = designDir(workspace, record.id)
  const times = [record.updated_at, mtimeIso(join(dir, 'events.jsonl')), mtimeIso(join(dir, 'team', 'journal.jsonl'))]
  return times.filter((t): t is string => t !== undefined).sort().at(-1) ?? record.updated_at
}

/**
 * The designs a query names. One id or exact title wins; otherwise every design whose title and spec together contain
 * every word of the query. One result is a reliable match; several are ambiguous.
 */
export function matchDesigns(records: readonly DesignRecord[], query: string): DesignRecord[] {
  const q = key(query)
  if (q === '') return []
  const byId = records.filter(r => r.id === query.trim())
  if (byId.length > 0) return byId
  const byTitle = records.filter(r => key(r.title) === q)
  if (byTitle.length > 0) return byTitle
  const words = q.split(/[\s,，;；:：/|、]+/).filter(w => w !== '')
  return records.filter((r) => {
    const hay = key(`${r.title} ${r.spec}`)
    return words.every(word => hay.includes(word))
  })
}

// ------------------------------------------------------------------------------------------------ the store

interface StoreOptions {
  /** `OS_OPTICS_DATA_DIR` (absolute); without it the store is memory only. */
  readonly dataDir?: string | undefined
  /** A loaded Session's header (synchronous). */
  readonly header?: (id: string) => HeaderLike | undefined
  /** A stored Session's header (cold Sessions). */
  readonly stat?: (id: string) => Promise<HeaderLike | undefined>
  readonly warn?: (message: string) => void
}

interface AgentRef { readonly id: string; readonly session: { readonly header: HeaderLike } }

/** Whether two bindings name the same design (same workspace and id; the variant may differ). */
function sameDesign(a: DesignBinding, b: DesignBinding): boolean {
  return a.workspace === b.workspace && a.design === b.design
}

function isBinding(value: unknown): value is DesignBinding {
  if (value === null || typeof value !== 'object') return false
  const b = value as Record<string, unknown>
  return typeof b.workspace === 'string' && isAbsolute(b.workspace) && typeof b.design === 'string'
    && DESIGN_ID_PATTERN.test(b.design) && (b.variant === undefined || (typeof b.variant === 'string' && DESIGN_ID_PATTERN.test(b.variant)))
    && (b.base === undefined || typeof b.base === 'string') && typeof b.origin === 'string' && typeof b.bound_at === 'string'
}

/** The Host's design bindings, by Session id. */
export class DesignBindings {
  private readonly own = new Map<string, DesignBinding>()
  private readonly parents = new Map<string, string>()
  private readonly resolved = new Set<string>()
  private readonly sources = new Map<string, DesignSource | null>()
  private options: StoreOptions = {}
  private file: string | undefined

  /** Point the store at its file (loaded now) and at the runtime's Session headers. */
  configure(options: StoreOptions): this {
    this.options = options
    this.own.clear()
    this.parents.clear()
    this.resolved.clear()
    this.sources.clear()
    this.file = options.dataDir === undefined ? undefined : join(options.dataDir, ...BINDINGS_FILE)
    if (this.file !== undefined) this.load(this.file)
    return this
  }

  private load(file: string): void {
    let text: string
    try { text = readFileSync(file, 'utf8') } catch { return }
    let doc: unknown
    try { doc = JSON.parse(text) } catch { doc = undefined }
    const sessions = (doc as { schema?: unknown; sessions?: unknown } | undefined)
    if (sessions?.schema !== BINDINGS_SCHEMA || sessions.sessions === null || typeof sessions.sessions !== 'object') {
      // Keep what cannot be read beside the file before the next write replaces it.
      try { copyFileSync(file, `${file}.unreadable`) } catch { /* best effort */ }
      this.options.warn?.(`os-optics design binding: ${file} is not a bindings file; starting empty`)
      return
    }
    for (const [id, binding] of Object.entries(sessions.sessions as Record<string, unknown>)) {
      if (isBinding(binding)) this.own.set(id, binding)
    }
  }

  private save(): void {
    if (this.file === undefined) return
    try {
      writeJsonAtomic(this.file, { schema: BINDINGS_SCHEMA, v: 1, sessions: Object.fromEntries(this.own) })
    } catch (error) {
      this.options.warn?.(`os-optics design binding: could not write ${this.file}: ${errorText(error)}`)
    }
  }

  /** The parent a subagent Session continues (its conversation goes on there), when known. */
  private parentOf(id: string): string | undefined {
    const known = this.parents.get(id)
    if (known !== undefined) return known
    let header: HeaderLike | undefined
    try { header = this.options.header?.(id) } catch { header = undefined }
    return header !== undefined && isSubagent(header) ? header.parentSession : undefined
  }

  /**
   * A Session's binding: its own, else (a helper) its parent's, up the subagent chain. Synchronous. A helper's own
   * binding (its variant) counts only while it is of the design its conversation is bound to: once the conversation
   * moved to another design, the helper follows it (it never keeps writing the old design).
   */
  bindingFor(sessionId: string): DesignBinding | undefined {
    const chain: string[] = []
    let current: string | undefined = sessionId
    for (let depth = 0; current !== undefined && depth < 64 && !chain.includes(current); depth++) {
      chain.push(current)
      current = this.parentOf(current)
    }
    const root = this.own.get(chain.at(-1)!)
    for (const id of chain) {
      const own = this.own.get(id)
      if (own === undefined) continue
      if (root !== undefined && own !== root && !sameDesign(own, root)) continue
      return own
    }
    return undefined
  }

  /** The Session's own binding (not inherited from a parent). */
  ownBinding(sessionId: string): DesignBinding | undefined { return this.own.get(sessionId) }

  /** The conversation (lead Session) a Session belongs to: up the subagent chain. */
  rootOf(sessionId: string): string {
    let current = sessionId
    const seen = new Set([current])
    for (let depth = 0; depth < 64; depth++) {
      const parent = this.parentOf(current)
      if (parent === undefined || seen.has(parent)) return current
      seen.add(parent)
      current = parent
    }
    return current
  }

  /** Whether `ancestor` is `sessionId` itself or one of its subagent ancestors. */
  descendsFrom(sessionId: string, ancestor: string): boolean {
    let current: string | undefined = sessionId
    for (let depth = 0; current !== undefined && depth < 64; depth++) {
      if (current === ancestor) return true
      current = this.parentOf(current)
    }
    return false
  }

  /**
   * Resolve an agent's lineage (cold parents and fork sources through the stored headers), then answer its binding.
   * A rewind child takes a copy of its source's binding, a side child the source's design as a new entry point.
   */
  async ensureBinding(agent: AgentRef): Promise<DesignBinding | undefined> {
    await this.resolve(agent.id, agent.session.header, 0)
    return this.bindingFor(agent.id)
  }

  private async headerOf(id: string): Promise<HeaderLike | undefined> {
    try {
      return this.options.header?.(id) ?? await this.options.stat?.(id)
    } catch {
      return undefined
    }
  }

  private async resolve(id: string, header: HeaderLike | undefined, depth: number): Promise<void> {
    if (this.resolved.has(id) || depth > 32) return
    const known = header ?? await this.headerOf(id)
    if (known === undefined) return
    this.resolved.add(id)
    const parent = known.parentSession
    if (typeof parent !== 'string' || parent === '' || parent === id) return
    if (isSubagent(known)) {
      this.parents.set(id, parent)
      await this.resolve(parent, undefined, depth + 1)
      return
    }
    if ((known.origin === 'rewind' || known.origin === 'side') && !this.own.has(id)) {
      await this.resolve(parent, undefined, depth + 1)
      const source = this.bindingFor(parent)
      if (source === undefined) return
      const copy: DesignBinding = known.origin === 'rewind'
        ? { ...source, origin: 'inherited', bound_at: new Date().toISOString() }
        : { workspace: source.workspace, design: source.design, origin: 'inherited', bound_at: new Date().toISOString() }
      this.bind(id, copy)
    }
  }

  private registrar: ((agent: AgentRef) => Promise<DesignBinding | undefined>) | undefined

  /** How {@link ensureDesign} registers a design (set by `installDesignBinding`). */
  useRegistrar(registrar: ((agent: AgentRef) => Promise<DesignBinding | undefined>) | undefined): void { this.registrar = registrar }

  /**
   * The agent's binding, registering a new design for its conversation first when it has none: for design work the
   * Host itself starts on a conversation's behalf (a host-started review), exactly as the gate does before an
   * agent's first design write. Without the Host wiring (unit tests): `ensureBinding`.
   */
  async ensureDesign(agent: AgentRef): Promise<DesignBinding | undefined> {
    const bound = await this.ensureBinding(agent)
    if (bound !== undefined || this.registrar === undefined) return bound
    return this.registrar(agent)
  }

  /** Record a Session's own binding (persisted). */
  bind(sessionId: string, binding: DesignBinding): void {
    this.own.set(sessionId, binding)
    // Helpers below it that hold a variant of another design are stale now: they follow this binding again.
    for (const [id, own] of [...this.own]) {
      if (id !== sessionId && !sameDesign(own, binding) && this.descendsFrom(id, sessionId)) this.own.delete(id)
    }
    this.resolved.add(sessionId)
    this.save()
  }

  /** Every Session with a binding of its own. */
  entries(): IterableIterator<[string, DesignBinding]> { return this.own.entries() }

  /** `<workspace>/.os-optics/designs/<id>`. */
  designDirOf(binding: DesignBinding): string { return designDir(binding.workspace, binding.design) }

  /** The design's team journal: `<design dir>/team/journal.jsonl`. */
  teamJournalOf(binding: DesignBinding): string { return join(this.designDirOf(binding), 'team', 'journal.jsonl') }

  /** The shell environment of a binding (`BINDING_ENV`; nothing when unbound). */
  envOf(binding: DesignBinding | undefined): Partial<Record<BindingEnvKey, string>> {
    if (binding === undefined) return {}
    const cacheKey = `${binding.workspace}\n${binding.design}`
    let source = this.sources.get(cacheKey)
    if (source === undefined) {
      const record = readDesign(binding.workspace, binding.design)
      source = record?.source ?? null
      if (record !== undefined) this.sources.set(cacheKey, source)
    }
    return bindingEnv(binding, source)
  }
}

/** The one store of this Host process (the team observer, the run publisher and identity-env read it). */
export const designBindings = new DesignBindings()

// ------------------------------------------------------------------------------------------------ design writes

const SEP = String.raw`(?:^|[\s;&|(\x60'"/\\=])`
const KIT_CALL = new RegExp(String.raw`${SEP}(?:os-optics-kit(?:\.exe|\.cmd)?|os_optics_kit(?:\.[\w.]+)?)(?=[\s;&|)'"]|$)([^;&|\n]*)`, 'g')
const ENGINE_CALL = new RegExp(String.raw`${SEP}(?:os-optics(?:\.exe|\.cmd)?|-m\s+os_optics)(?=[\s;&|)'"]|$)([^;&|\n]*)`, 'g')
const SCRIPT_CALL = new RegExp(String.raw`${SEP}(evaluate|merit|outcome|post|sweep)\.py(?=[\s;&|)'"]|$)([^;&|\n]*)`, 'g')
const HELP = /(?:^|\s)(?:-h|--help|--version|help)(?=\s|$)/

/** Kit commands that change nothing of a design (any other command, or an unknown one, is a design write). */
const KIT_READ_ONLY: ReadonlySet<string> = new Set(['', 'doctor', 'skills', 'summary', 'compare', 'view', 'contrib',
  'mode', 'dfx', 'schema', 'version'])
const KIT_READ_ONLY_SUB: Readonly<Record<string, ReadonlySet<string>>> = {
  node: new Set(['log', 'show', 'diff', 'schema']),
  team: new Set(['status']),
  cases: new Set(['list', 'show', 'verify']),
  live: new Set(['demo']),
}
/** Engine command groups whose commands change a design (others read or concern the device, catalog or account). */
const ENGINE_WRITES: ReadonlySet<string> = new Set(['project', 'workspace', 'assembly'])
const ENGINE_READ_ONLY_SUB: ReadonlySet<string> = new Set(['status', 'history', 'select', 'show', 'describe', 'schema',
  'validate', 'check', 'paraxial', 'pupil', 'cavity', 'solids'])

function words(args: string): string[] {
  return args.trim().split(/\s+/).map(w => w.replace(/^['"]|['"]$/g, '')).filter(w => w !== '' && !w.startsWith('-'))
}

/** Whether one Kit invocation (the text after `os-optics-kit`) changes a design. */
function kitWrites(args: string): boolean {
  if (HELP.test(args)) return false
  const [command = '', sub = '', third = ''] = words(args)
  if (command.startsWith('.')) return true // `python -m os_optics_kit.<module>`: an internal entry point
  if (KIT_READ_ONLY.has(command)) return false
  const readOnly = KIT_READ_ONLY_SUB[command]
  if (readOnly !== undefined && readOnly.has(sub)) return false
  if (command === 'team' && (third === 'list' || third === 'show')) return false
  if (command === 'live' && sub === 'case' && (third === 'list' || third === 'show')) return false
  return true
}

/** Whether a shell command invokes the Kit, the Engine or a workspace script to change a design. */
export function designCommand(command: string): boolean {
  for (const match of command.matchAll(KIT_CALL)) if (kitWrites(match[1] ?? '')) return true
  for (const match of command.matchAll(ENGINE_CALL)) {
    const args = match[1] ?? ''
    if (HELP.test(args)) continue
    const [group = '', sub = ''] = words(args)
    if (ENGINE_WRITES.has(group) && !ENGINE_READ_ONLY_SUB.has(sub)) return true
  }
  for (const match of command.matchAll(SCRIPT_CALL)) {
    const args = match[2] ?? ''
    if (HELP.test(args)) continue
    if (match[1] === 'outcome' && words(args)[0] !== 'write') continue
    return true
  }
  return false
}

const FILE_WRITE_TOOLS: ReadonlySet<string> = new Set(['write', 'edit', 'str_replace_editor', 'apply_patch'])

/** The files a file tool call writes (absolute or relative as given). */
export function writtenPaths(tool: string, args: unknown): string[] {
  const record = (args ?? {}) as Record<string, unknown>
  if (tool === 'write' || tool === 'edit') return typeof record.file_path === 'string' ? [record.file_path] : []
  if (tool === 'str_replace_editor') {
    return typeof record.path === 'string' && record.command !== 'view' ? [record.path] : []
  }
  if (tool === 'apply_patch' && typeof record.input === 'string') {
    return [...record.input.matchAll(/^\*\*\* (?:Add File|Update File|Delete File|Move to): (.+)$/gm)].map(m => (m[1] ?? '').trim())
  }
  return []
}

function inside(folder: string, path: string): boolean {
  const rel = relative(folder, path)
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

/**
 * Whether a tool call is a design write of a conversation working in `workspace`: a shell command of the Kit, the
 * Engine or a workspace script that changes something, or a file tool writing inside the workspace (relative paths
 * from `cwd`).
 */
export function isDesignWrite(tool: string, args: unknown, workspace: string | undefined, cwd: string | undefined): boolean {
  const command = (args as { command?: unknown } | null)?.command
  if (typeof command === 'string' && !FILE_WRITE_TOOLS.has(tool)) return designCommand(command)
  if (!FILE_WRITE_TOOLS.has(tool) || workspace === undefined) return false
  return writtenPaths(tool, args).some(path => inside(workspace, resolve(cwd ?? workspace, path)))
}

/** A shell command that sets, exports or clears a binding variable itself (reading one is fine). */
const ENV_OVERRIDE = new RegExp([
  String.raw`(?<![$\w{])DSH_OSO_DESIGN_\w*\+?=`,
  String.raw`\b(?:unset|export|declare|typeset|readonly|local)\b[^;&|\n]*\bDSH_OSO_DESIGN_`,
  String.raw`\benv\b[^;&|\n]*\s-u\s*DSH_OSO_DESIGN_`,
  String.raw`\$env:DSH_OSO_DESIGN_\w*\s*=`,
  String.raw`env:[\\/]?DSH_OSO_DESIGN_`,
].join('|'), 'i')

export function overridesBindingEnv(command: string): boolean { return ENV_OVERRIDE.test(command) }

export const ENV_DENIAL = 'The runtime binds this conversation to its design and sets DSH_OSO_DESIGN_* for every '
  + 'command itself; a command may not set or clear them. Run the command without them; to work on another design or '
  + `a working copy, use the \`${DESIGN_TOOL}\` tool (continue, new, variant, derive).`

// ------------------------------------------------------------------------------------------------ actions

export type ToolAction = 'current' | 'list' | 'new' | 'continue' | 'variant' | 'derive' | 'show'
export const TOOL_ACTIONS: readonly ToolAction[] = Object.freeze(['current', 'list', 'new', 'continue', 'variant', 'derive', 'show'])

export interface ActionRequest {
  readonly action: ToolAction
  readonly design?: string | undefined
  readonly query?: string | undefined
  readonly title?: string | undefined
  readonly spec?: string | undefined
  readonly name?: string | undefined
  readonly base?: string | undefined
  readonly source?: string | undefined
}

/** One head node as `show` reports it. */
export interface HeadNode {
  readonly node_id: string
  readonly branch?: string
  readonly message?: string | null
  readonly t?: string
  readonly nodes?: number
}

export type ActionResult =
  | { readonly ok: true; readonly action: ToolAction; readonly binding: DesignBinding | null; readonly design?: DesignSummary
      readonly designs?: readonly DesignSummary[]; readonly head?: HeadNode | null; readonly reused?: boolean
      readonly suggestions?: readonly DesignSummary[]; readonly note?: string }
  | { readonly ok: false; readonly action: ToolAction; readonly error: { readonly code: DesignBindingErrorCode; readonly message: string }
      readonly candidates?: readonly DesignSummary[]; readonly choices?: readonly string[] }

/** Who asks: the calling Session, its conversation, and what the runtime knows of its state. */
export interface Caller {
  readonly id: string
  readonly header: HeaderLike
  /** The conversation's lead (the caller itself for a lead). */
  readonly root: string
  /** The folder of a new design: the conversation's workspace. */
  readonly workspace: string | undefined
}

/** What the actions need from the runtime (fakes in unit tests). */
export interface ActionDeps {
  readonly store: DesignBindings
  mode(): Promise<DesignMode>
  now(): Date
  newId(): string
  /** Session ids that run a turn now (live Agents with status `running`). */
  running(): readonly string[]
  /**
   * The Kit's head node of a design (`node log`), host-run with the caller's identity and that design's binding (no
   * binding: the workspace's unscoped tree); undefined when unavailable.
   */
  kitHead?(workspace: string, binding: DesignBinding | undefined, caller: Caller): Promise<HeadNode | undefined>
}

type Fail = Extract<ActionResult, { ok: false }>
const fail = (action: ToolAction, code: DesignBindingErrorCode, message: string,
              extra: Partial<Pick<Fail, 'candidates' | 'choices'>> = {}): Fail => ({ ok: false, action, error: { code, message }, ...extra })

/** Metadata of one design (never its chats, judgements or files). */
export function summaryOf(workspace: string, record: DesignRecord, deps: Pick<ActionDeps, 'store' | 'running'>): DesignSummary {
  const active = deps.running().some(id => deps.store.bindingFor(id)?.design === record.id
    && deps.store.bindingFor(id)?.workspace === workspace)
  const outcome = readJson(join(workspace, 'deliverable', 'outcome.json')) as { design?: unknown; status?: unknown } | undefined
  const delivered = outcome?.design === record.id && outcome.status === 'DELIVERED'
  return {
    id: record.id, title: record.title, spec: record.spec,
    status: active ? 'active' : delivered ? 'delivered' : 'idle', updated_at: updatedAt(workspace, record), source: record.source,
  }
}

/** The one `historical` row: the workspace's unscoped records. */
export function legacySummary(workspace: string): DesignSummary | undefined {
  if (!legacyExists(workspace)) return undefined
  const times = ['events.jsonl', join('team', 'journal.jsonl'), 'VERSION']
    .map(name => mtimeIso(join(workspace, DESIGN_STORE_DIR, name))).filter((t): t is string => t !== undefined).sort()
  return { id: LEGACY_DESIGN, title: 'Historical records', spec: '', status: 'historical', updated_at: times.at(-1) ?? '', source: null }
}

/** Every design of the workspace, most recently changed first, then the historical row (when there is one). */
export function summaries(workspace: string, deps: Pick<ActionDeps, 'store' | 'running'>): DesignSummary[] {
  const rows = listDesigns(workspace).map(record => summaryOf(workspace, record, deps))
    .sort((a, b) => b.updated_at.localeCompare(a.updated_at) || a.id.localeCompare(b.id))
  const legacy = legacySummary(workspace)
  return legacy === undefined ? rows : [...rows, legacy]
}

/** Register a new design in `workspace` (its `design.json`, atomically). */
export function createDesign(deps: Pick<ActionDeps, 'now' | 'newId'>, workspace: string,
                             fields: { title: string; spec: string; root: string; source: DesignSource | null }): DesignRecord {
  let id = deps.newId()
  for (let attempt = 0; readDesign(workspace, id) !== undefined && attempt < 8; attempt++) id = deps.newId()
  const at = deps.now().toISOString()
  const record: DesignRecord = {
    schema: DESIGN_SCHEMA, v: 1, id, title: fields.title, spec: fields.spec, created_at: at, updated_at: at,
    created_by: { root: fields.root }, source: fields.source,
  }
  writeJsonAtomic(join(designDir(workspace, id), DESIGN_FILE), record)
  return record
}

/**
 * Whether the caller may change its binding now: a helper never rebinds its conversation (only takes a variant for
 * itself), and nobody rebinds while one of its own helpers runs.
 */
function busy(deps: ActionDeps, caller: Caller, scope: 'conversation' | 'self'): string | undefined {
  if (scope === 'conversation' && caller.id !== caller.root) {
    return 'a helper cannot change the design of the conversation it works in; the lead decides (a helper may take a variant for itself)'
  }
  const others = deps.running().filter(id => id !== caller.id && deps.store.descendsFrom(id, caller.id))
  return others.length > 0 ? `${others.length} helper(s) of this agent are still working; wait for them before changing the design` : undefined
}

function bindTo(deps: ActionDeps, sessionId: string, workspace: string, design: string, origin: BindingOrigin,
                extra: { variant?: string; base?: string } = {}): DesignBinding {
  const binding: DesignBinding = {
    workspace, design, ...(extra.variant === undefined ? {} : { variant: extra.variant }),
    ...(extra.base === undefined ? {} : { base: extra.base }), origin, bound_at: deps.now().toISOString(),
  }
  deps.store.bind(sessionId, binding)
  return binding
}

const NEW_CHOICE = 'new'

/**
 * Run one action for a caller.
 * @param origin - `agent` (the model tool) or `user` (the workbench route).
 * @param interactive - for `continue` with several matches: true asks (`DESIGN_AMBIGUOUS` with candidates and a
 *   `new` choice), false starts a new design and returns the matches as `suggestions` (the originals are untouched).
 */
export async function runAction(deps: ActionDeps, caller: Caller, request: ActionRequest, origin: BindingOrigin,
                                interactive?: boolean): Promise<ActionResult> {
  const action = request.action
  const current = deps.store.bindingFor(caller.id)
  const workspace = current?.workspace ?? caller.workspace
  const summary = (b: DesignBinding | undefined): DesignSummary | undefined => {
    if (b === undefined) return undefined
    const record = readDesign(b.workspace, b.design)
    return record === undefined ? undefined : summaryOf(b.workspace, record, deps)
  }
  const done = (binding: DesignBinding | undefined, extra: Omit<Extract<ActionResult, { ok: true }>, 'ok' | 'action' | 'binding'> = {}): ActionResult => {
    const design = summary(binding)
    return { ok: true, action, binding: binding ?? null, ...(design === undefined ? {} : { design }), ...extra }
  }

  if (action === 'current') return done(current)
  if (workspace === undefined || !isAbsolute(workspace)) return fail(action, 'DESIGN_INVALID', 'this conversation has no workspace folder')
  const all = (): DesignSummary[] => summaries(workspace, deps).slice(0, MAX_ROWS)
  if (action === 'list') return done(current, { designs: all() })

  if (action === 'show') {
    const id = (request.design ?? current?.design ?? '').trim()
    if (id === LEGACY_DESIGN) {
      const legacy = legacySummary(workspace)
      if (legacy === undefined) return fail(action, 'DESIGN_NOT_FOUND', 'this workspace has no historical records')
      return { ok: true, action, binding: current ?? null, design: legacy, head: await head(deps, workspace, undefined, caller) }
    }
    const record = readDesign(workspace, id)
    if (record === undefined) return fail(action, 'DESIGN_NOT_FOUND', `no design ${JSON.stringify(id)} in this workspace`, { candidates: all() })
    const shown: DesignBinding = { workspace, design: record.id, origin: 'inherited', bound_at: record.created_at }
    return { ok: true, action, binding: current ?? null, design: summaryOf(workspace, record, deps), head: await head(deps, workspace, shown, caller) }
  }

  if (action === 'variant') {
    if (current === undefined) return fail(action, 'DESIGN_NOT_FOUND', 'no design is bound yet: start one (new) or continue one first')
    const why = busy(deps, caller, 'self')
    if (why !== undefined) return fail(action, 'DESIGN_BUSY', why)
    const name = (request.name ?? `v-${deps.newId().slice(-6)}`).trim()
    if (!DESIGN_ID_PATTERN.test(name)) return fail(action, 'DESIGN_INVALID', `${JSON.stringify(name)} is not a variant name ([a-z0-9][a-z0-9._-]{0,62})`)
    const headNow = headOf(current.workspace, current.design)
    const baseline = headNow?.branch ?? 'main'
    if (name === baseline) return fail(action, 'DESIGN_INVALID', `${name} is the design's baseline branch; a variant needs its own name`)
    const base = request.base?.trim() || headNow?.node
    if (base !== undefined && !NODE_ID_PATTERN.test(base)) return fail(action, 'DESIGN_INVALID', `${JSON.stringify(base)} is not a node id`)
    const binding = bindTo(deps, caller.id, current.workspace, current.design, origin, { variant: name, ...(base === undefined ? {} : { base }) })
    return done(binding)
  }

  // new, continue, derive: they change the conversation's design.
  const why = busy(deps, caller, 'conversation')
  if (why !== undefined) return fail(action, 'DESIGN_BUSY', why)
  const records = listDesigns(workspace)

  if (action === 'new') {
    const title = clip(request.title, TITLE_MAX)
    const spec = clip(request.spec, SPEC_MAX)
    if (title === '') return fail(action, 'DESIGN_INVALID', 'a new design needs a title')
    // The same request again before anything was written: the same design (a retried call, not a second design).
    const same = records.filter(r => r.created_by.root === caller.root && key(r.title) === key(title) && key(r.spec) === key(spec)
      && !hasWrites(workspace, r.id)).at(-1)
    if (same !== undefined) {
      const binding = current?.design === same.id && current.workspace === workspace && current.variant === undefined
        ? current : bindTo(deps, caller.id, workspace, same.id, origin)
      return done(binding, { reused: true })
    }
    const record = createDesign(deps, workspace, { title, spec, root: caller.root, source: null })
    return done(bindTo(deps, caller.id, workspace, record.id, origin))
  }

  if (action === 'derive') {
    const raw = (request.source ?? request.design ?? '').trim()
    const [sourceId = '', atNode] = raw.split('@')
    const node = (atNode ?? request.base)?.trim() || undefined
    if (node !== undefined && !NODE_ID_PATTERN.test(node)) return fail(action, 'DESIGN_INVALID', `${JSON.stringify(node)} is not a node id`)
    let source: DesignSource
    let sourceRecord: DesignRecord | undefined
    if (sourceId === LEGACY_DESIGN) {
      if (!legacyExists(workspace)) return fail(action, 'DESIGN_NOT_FOUND', 'this workspace has no historical records')
      source = { legacy: true, ...(node === undefined ? {} : { node }) }
    } else {
      sourceRecord = readDesign(workspace, sourceId)
      if (sourceRecord === undefined) return fail(action, 'DESIGN_NOT_FOUND', `no design ${JSON.stringify(sourceId)} in this workspace`, { candidates: all() })
      source = { design: sourceRecord.id, ...(node === undefined ? {} : { node }) }
    }
    const title = clip(request.title, TITLE_MAX)
    if (title === '') return fail(action, 'DESIGN_INVALID', 'a derived design needs a title')
    const spec = clip(request.spec ?? sourceRecord?.spec, SPEC_MAX)
    const record = createDesign(deps, workspace, { title, spec, root: caller.root, source })
    return done(bindTo(deps, caller.id, workspace, record.id, origin))
  }

  // continue
  const wanted = request.design?.trim()
  const query = request.query?.trim()
  let matches: DesignRecord[]
  if (wanted !== undefined && wanted !== '') {
    if (wanted === LEGACY_DESIGN) {
      return fail(action, 'DESIGN_INVALID', 'historical records are read-only: derive a new design from them (derive source=legacy)')
    }
    matches = records.filter(r => r.id === wanted)
    if (matches.length === 0) return fail(action, 'DESIGN_NOT_FOUND', `no design ${JSON.stringify(wanted)} in this workspace`, { candidates: all() })
  } else if (query !== undefined && query !== '') {
    matches = matchDesigns(records, query)
    if (matches.length === 0) return fail(action, 'DESIGN_NOT_FOUND', `no design matches ${JSON.stringify(query)}`, { candidates: all() })
  } else {
    return fail(action, 'DESIGN_INVALID', 'continue needs a design id or a query')
  }
  if (matches.length === 1) {
    const only = matches[0]!
    const own = deps.store.ownBinding(caller.id)
    const binding = own !== undefined && own.design === only.id && own.workspace === workspace && own.variant === undefined
      ? own : bindTo(deps, caller.id, workspace, only.id, origin)
    return done(binding)
  }
  const candidates = matches.map(r => summaryOf(workspace, r, deps)).slice(0, MAX_ROWS)
  const ask = interactive ?? (await deps.mode()) === 'user-directed'
  if (ask) {
    return fail(action, 'DESIGN_AMBIGUOUS', `${matches.length} designs match; ask the user which one to continue, or whether to start a new design`,
      { candidates, choices: [...candidates.map(c => c.id), NEW_CHOICE] })
  }
  // Autonomous: nobody answers now. A new design keeps every original untouched; the matches are suggestions.
  const title = clip(request.title ?? query ?? wanted, TITLE_MAX)
  const record = createDesign(deps, workspace, { title, spec: clip(request.spec, SPEC_MAX), root: caller.root, source: null })
  return done(bindTo(deps, caller.id, workspace, record.id, origin), {
    suggestions: candidates,
    note: 'several designs matched and nobody can be asked now, so this conversation works on a new design; the matching designs are untouched (derive from one later to build on it)',
  })
}

async function head(deps: ActionDeps, workspace: string, binding: DesignBinding | undefined, caller: Caller): Promise<HeadNode | null> {
  const files = headOf(workspace, binding?.design)
  if (files?.node === undefined) return null
  const base: HeadNode = { node_id: files.node, ...(files.branch === undefined ? {} : { branch: files.branch }) }
  try {
    const kit = await deps.kitHead?.(workspace, binding, caller)
    // Only the Kit's answer for this very node (an older Kit reads another tree: its answer is not this design's).
    if (kit !== undefined && kit.node_id === files.node) return { ...kit, ...base }
  } catch { /* the files' answer stands */ }
  return base
}

// ------------------------------------------------------------------------------------------------ automatic registration

/** The conversation's first user message, cut to a title (`TITLE_MAX`) and a spec (`SPEC_MAX`). */
export function autoFields(firstMessage: string | undefined, now: Date): { title: string; spec: string } {
  const text = normalizeText(firstMessage)
  if (text === '') return { title: `Design ${now.toISOString().slice(0, 16).replace('T', ' ')}`, spec: '' }
  return { title: clip(text, TITLE_MAX), spec: clip(text, SPEC_MAX) }
}

/** Before a design write of an unbound conversation: register a new design for it and bind its lead (`auto`). */
export async function autoRegister(deps: ActionDeps, caller: Caller, firstMessage: () => Promise<string | undefined>):
  Promise<DesignBinding | undefined> {
  const existing = deps.store.bindingFor(caller.id)
  if (existing !== undefined) return existing
  if (caller.workspace === undefined || !isAbsolute(caller.workspace)) return undefined
  const fields = autoFields(await firstMessage(), deps.now())
  const record = createDesign(deps, caller.workspace, { ...fields, root: caller.root, source: null })
  return bindTo(deps, caller.root, caller.workspace, record.id, 'auto')
}

// ------------------------------------------------------------------------------------------------ the model tool

/** The `design` tool's parameters (JSON Schema, the runtime's supported subset). */
export const TOOL_PARAMETERS = {
  type: 'object',
  properties: {
    action: { type: 'string', enum: [...TOOL_ACTIONS], description: 'What to do.' },
    design: { type: 'string', description: 'continue/show: a design id from list.' },
    query: { type: 'string', description: 'continue: words of the design the user means (its title or spec).' },
    title: { type: 'string', description: 'new/derive: a short name the user would recognise.' },
    spec: { type: 'string', description: 'new/derive: one line of the authorised requirements.' },
    name: { type: 'string', description: 'variant: the working copy\'s name (a branch name); optional.' },
    base: { type: 'string', description: 'variant: the node it starts from (default: the design\'s current head node).' },
    source: { type: 'string', description: 'derive: the design id to start from (optionally id@node), or "legacy" for the historical records.' },
  },
  required: ['action'],
} as const

export const TOOL_DESCRIPTION = 'The optical design this conversation works on. Every Kit, Engine and workspace-script '
  + 'command you run already reads and writes the bound design (the runtime sets DSH_OSO_DESIGN_*; never set them '
  + 'yourself). Answering a question needs no design; the first design write of an unbound conversation registers a '
  + 'new one automatically. Actions: current; list (designs of this workspace: title, spec, status); new {title, spec} '
  + '(always a new design, even for a familiar spec); continue {design | query} (an existing design the user means; '
  + 'when several match you get candidates: in User-Directed mode ask the user one short question, in Autonomous mode '
  + 'a new design is started and the originals stay untouched); variant {name?, base?} (your own working copy, a '
  + 'branch of the design from base; the baseline stays protected); derive {source, title, spec} (a new design built '
  + 'on another design or on "legacy" historical records, keeping provenance); show {design} (read-only summary and '
  + 'head node; never changes the binding).'

function argsOf(args: unknown): ActionRequest | string {
  const record = (args ?? {}) as Record<string, unknown>
  const action = record.action
  if (!TOOL_ACTIONS.includes(action as ToolAction)) return `action must be one of ${TOOL_ACTIONS.join(', ')}`
  const out: Record<string, unknown> = { action }
  for (const name of ['design', 'query', 'title', 'spec', 'name', 'base', 'source'] as const) {
    const value = record[name]
    if (value === undefined || value === null) continue
    if (typeof value !== 'string') return `${name} must be a string`
    if (value.length > 2000) return `${name} is too long`
    out[name] = value
  }
  return out as unknown as ActionRequest
}

// ------------------------------------------------------------------------------------------------ Host wiring

interface LiveAgent extends AgentRef { readonly status?: string; readonly ctx?: unknown }
interface ExecutionLike { readonly name: string; readonly arguments: unknown; readonly agent?: LiveAgent; readonly signal?: AbortSignal }
type PreDecision = { kind: 'allow' } | { kind: 'deny'; reason: string; info?: { name: string; code: string } }
  | { kind: 'cancel' } | { kind: 'ask'; reason?: string }
interface FetchRoute {
  readonly path: string
  readonly methods: readonly ('GET' | 'POST')[]
  readonly requestBody: 'buffered'
  readonly fetch: (request: Request) => Promise<Response>
}
interface ToolDefinitionLike {
  readonly name: string
  readonly description: string
  readonly parameters: Record<string, unknown>
  readonly output: { readonly schema: Record<string, unknown>; render(args: unknown, value: unknown): { type: 'text'; text: string }[] }
  execute(args: unknown, exec: ExecutionLike): Promise<unknown>
}

export interface DesignBindingHostContext {
  readonly logger?: { warn(message: string, ...args: unknown[]): void; info?(message: string, ...args: unknown[]): void }
  get(name: string): unknown
  on(event: 'tools/pre-execute', listener: (exec: ExecutionLike, next: () => Promise<PreDecision>) => Promise<PreDecision>): unknown
  inject(names: string[], callback: (ctx: {
    tools: { register(tool: ToolDefinitionLike): () => void }
    connection: { fetch: { register(route: FetchRoute): () => Promise<void> } }
    effect(execute: () => () => void): unknown
  }) => void): unknown
}

/** How the Host runs the Kit for `show` (from the team observer's launcher; absent: the ref files answer alone). */
export type KitHeadRunner = (workspace: string, env: NodeJS.ProcessEnv) => Promise<{ exit: number | string | null; stdout: string }>

export interface DesignBindingOptions {
  /** The design mode in force (`currentMode`). */
  mode?(): Promise<DesignMode>
  /** Runs `os-optics-kit node log HEAD --workspace <workspace>` with `env`. */
  kitLog?: KitHeadRunner
  readonly store?: DesignBindings
  now?(): Date
  newId?(): string
}

interface SessionEventLike { readonly type: string; readonly data?: unknown }

function errorText(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, 300)
}

function contentText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.map(part => (typeof (part as { text?: unknown })?.text === 'string' ? (part as { text: string }).text : '')).join('\n')
}

/** Parse `node log`'s answer: its first node (children before parents: the head). */
export function kitLogHead(stdout: string): HeadNode | undefined {
  const line = stdout.trim().split('\n').reverse().find(l => l.trim().startsWith('{'))
  if (line === undefined) return undefined
  let doc: unknown
  try { doc = JSON.parse(line) } catch { return undefined }
  const nodes = (doc as { nodes?: unknown } | null)?.nodes
  if (!Array.isArray(nodes) || nodes.length === 0) return undefined
  const first = nodes[0] as { node_id?: unknown; message?: unknown; t?: unknown }
  if (typeof first?.node_id !== 'string') return undefined
  return {
    node_id: first.node_id, ...(typeof first.message === 'string' || first.message === null ? { message: first.message as string | null } : {}),
    ...(typeof first.t === 'string' ? { t: first.t } : {}), nodes: nodes.length,
  }
}

/**
 * Register the store, the gate, the `design` tool and the route.
 * @param ctx - the plugin's Host context.
 * @param env - the Host environment (`OS_OPTICS_DATA_DIR`).
 */
export function installDesignBinding(ctx: DesignBindingHostContext, env: NodeJS.ProcessEnv,
                                     options: DesignBindingOptions = {}): DesignBindings {
  const store = options.store ?? designBindings
  const service = <T>(name: string): T | undefined => { try { return ctx.get(name) as T | undefined } catch { return undefined } }
  const raw = env.OS_OPTICS_DATA_DIR
  store.configure({
    dataDir: raw !== undefined && raw !== '' && isAbsolute(raw) ? resolve(raw) : undefined,
    header: id => service<{ get(id: string): { header: HeaderLike } | undefined }>('sessions')?.get(id)?.header,
    stat: async id => (await service<{ stat(id: string): Promise<{ header?: HeaderLike } | undefined> }>('sessionPersistence')?.stat(id))?.header,
    warn: message => ctx.logger?.warn(message),
  })
  // Every shell call of an agent and every host-run Kit call carries its binding (identity-env.ts).
  useBindingSource(id => store.envOf(store.bindingFor(id)))
  const agents = (): { get(id: string): LiveAgent | undefined; list(): readonly LiveAgent[] } | undefined => service('agents')
  const deps: ActionDeps = {
    store,
    mode: options.mode ?? (() => currentMode(env)),
    now: options.now ?? (() => new Date()),
    newId: options.newId ?? (() => newDesignId()),
    running: () => {
      try { return (agents()?.list() ?? []).filter(a => a.status === 'running').map(a => a.id) } catch { return [] }
    },
    kitHead: options.kitLog === undefined ? undefined : async (workspace, binding, caller) => {
      // The shown design's binding (none: the unscoped tree), never the caller's own.
      const facts = { header: caller.header, root: caller.root, designEnv: store.envOf(binding) }
      const done = await options.kitLog!(workspace, hostCallEnv(env, facts))
      return done.exit === 0 ? kitLogHead(done.stdout) : undefined
    },
  }
  const workingDirectory = (agent: LiveAgent | undefined, header: HeaderLike & { cwd?: unknown }): string | undefined => {
    let dir: unknown
    if (agent !== undefined) {
      try { dir = service<{ get(session: unknown): string }>('workingDirectory')?.get(agent.session) } catch { dir = undefined }
    }
    if (typeof dir !== 'string' || dir === '') dir = header.cwd
    return typeof dir === 'string' && dir !== '' && isAbsolute(dir) ? resolve(dir) : undefined
  }
  const callerOf = (agent: LiveAgent): Caller => {
    const root = store.rootOf(agent.id)
    const lead = root === agent.id ? agent : agents()?.get(root)
    return {
      id: agent.id, header: agent.session.header, root,
      workspace: workingDirectory(lead, lead?.session.header ?? { id: root }) ?? workingDirectory(agent, agent.session.header),
    }
  }
  const firstMessage = async (root: string): Promise<string | undefined> => {
    const query = service<{ observeSession(id: string, options: { projectionMode: 'none' }): Promise<{
      events: readonly SessionEventLike[]; [Symbol.dispose](): void }> }>('sessionQuery')
    if (query === undefined) return undefined
    try {
      const observation = await query.observeSession(root, { projectionMode: 'none' })
      try {
        for (const event of observation.events) {
          if (event.type !== 'user/message') continue
          const message = event.data as { source?: { kind?: unknown }; content?: unknown } | undefined
          if (message?.source !== undefined && message.source.kind !== 'user') continue
          const text = contentText(message?.content)
          if (text.trim() !== '') return text
        }
      } finally {
        observation[Symbol.dispose]()
      }
    } catch { /* no title source */ }
    return undefined
  }
  const registering = new Map<string, Promise<DesignBinding | undefined>>()
  // One registration per conversation, even when two of its agents (or the Host) write at once.
  const register = async (caller: Caller): Promise<DesignBinding | undefined> => {
    let pending = registering.get(caller.root)
    if (pending === undefined) {
      pending = autoRegister(deps, caller, () => firstMessage(caller.root)).finally(() => registering.delete(caller.root))
      registering.set(caller.root, pending)
    }
    const bound = await pending
    if (bound !== undefined) ctx.logger?.info?.(`os-optics design binding: conversation ${caller.root} is bound to design ${bound.design}`)
    return bound
  }
  store.useRegistrar(async agent => register(callerOf(agent as LiveAgent)))

  // The gate: no command sets the binding itself; the first design write of an unbound conversation registers one.
  ctx.on('tools/pre-execute', async (exec, next) => {
    const command = (exec.arguments as { command?: unknown } | null)?.command
    if (typeof command === 'string' && overridesBindingEnv(command)) {
      return { kind: 'deny', reason: ENV_DENIAL, info: { name: DENIAL_INFO_NAME, code: 'DESIGN_ENV_RESERVED' } }
    }
    const agent = exec.agent
    if (agent === undefined) return next()
    try { await store.ensureBinding(agent) } catch (error) { ctx.logger?.warn(`os-optics design binding: lineage of ${agent.id}: ${errorText(error)}`) }
    const candidate = FILE_WRITE_TOOLS.has(exec.name) || (typeof command === 'string' && designCommand(command))
    if (!candidate || store.bindingFor(agent.id) !== undefined) return next()
    const decision = await next()
    if (decision.kind === 'deny' || decision.kind === 'cancel' || exec.signal?.aborted === true) return decision
    try {
      const caller = callerOf(agent)
      if (!isDesignWrite(exec.name, exec.arguments, caller.workspace, workingDirectory(agent, agent.session.header))) return decision
      await register(caller)
    } catch (error) {
      ctx.logger?.warn(`os-optics design binding: automatic registration for ${agent.id} failed: ${errorText(error)}`)
    }
    return decision
  })

  ctx.inject(['tools'], (child) => {
    child.tools.register({
      name: DESIGN_TOOL,
      description: TOOL_DESCRIPTION,
      parameters: TOOL_PARAMETERS as unknown as Record<string, unknown>,
      output: { schema: {}, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
      async execute(args, exec) {
        const agent = exec.agent
        const parsed = argsOf(args)
        const action = (typeof parsed === 'string' ? 'current' : parsed.action)
        if (agent === undefined) return fail(action, 'NOT_A_CONVERSATION', 'the design tool works for an agent of a conversation')
        if (typeof parsed === 'string') return fail(action, 'DESIGN_INVALID', parsed)
        await store.ensureBinding(agent)
        return runAction(deps, callerOf(agent), parsed, 'agent')
      },
    })
  })

  ctx.inject(['connection'], (child) => {
    const json = (status: number, body: unknown): Response => Response.json(body, { status, headers: { 'cache-control': 'no-store' } })
    const refuse = (status: number, code: DesignBindingErrorCode, message: string, candidates?: readonly DesignSummary[]): Response =>
      json(status, { schema: DESIGN_BINDING_SCHEMA, v: 1, error: { code, message }, ...(candidates === undefined ? {} : { candidates }) } satisfies DesignBindingError)
    child.effect(() => {
      const dispose = child.connection.fetch.register({
        path: DESIGN_BINDING_PATH,
        methods: ['POST'],
        requestBody: 'buffered',
        fetch: async (request) => {
          let body: unknown
          try { body = await request.json() } catch { return refuse(400, 'DESIGN_INVALID', 'body is not JSON') }
          const parsed = parseDesignBindingRequest(body)
          if (parsed === undefined) return refuse(400, 'DESIGN_INVALID', 'not a design-binding request')
          try {
            return await routeAction(parsed)
          } catch (error) {
            ctx.logger?.warn(`os-optics design binding: ${parsed.action} failed for ${parsed.rootSessionId}: ${errorText(error)}`)
            return refuse(503, 'UNAVAILABLE', errorText(error))
          }
        },
      })
      return () => { void dispose() }
    })

    const routeAction = async (request: DesignBindingRequest): Promise<Response> => {
      const id = request.rootSessionId
      const live = agents()?.get(id)
      const header = live?.session.header ?? await (async () => {
        try {
          return service<{ get(id: string): { header: HeaderLike } | undefined }>('sessions')?.get(id)?.header
            ?? (await service<{ stat(id: string): Promise<{ header?: HeaderLike } | undefined> }>('sessionPersistence')?.stat(id))?.header
        } catch { return undefined }
      })()
      if (header === undefined) return refuse(404, 'NOT_A_CONVERSATION', 'no such conversation')
      if (isSubagent(header)) return refuse(400, 'NOT_A_CONVERSATION', 'this Session is a helper of a conversation')
      await store.ensureBinding({ id, session: { header } })
      const caller: Caller = { id, header, root: id, workspace: workingDirectory(live, header) }
      const mutating = request.action !== 'status' && request.action !== 'list'
      if (mutating && (live?.status === 'running' || deps.running().some(other => other !== id && store.descendsFrom(other, id)))) {
        return refuse(409, 'DESIGN_BUSY', 'the conversation is working; change its design between turns')
      }
      const action: ActionRequest = request.action === 'status' ? { action: 'current' }
        : request.action === 'variant' ? { action: 'variant', name: request.variant, base: request.base }
          : request.action === 'derive' ? { action: 'derive', source: request.design, title: request.title, spec: request.spec, base: request.base }
            : { action: request.action, design: request.design, title: request.title, spec: request.spec }
      const result = await runAction(deps, caller, action, 'user', true)
      if (!result.ok) {
        const status = result.error.code === 'DESIGN_NOT_FOUND' ? 404 : result.error.code === 'DESIGN_BUSY' || result.error.code === 'DESIGN_AMBIGUOUS' ? 409 : 400
        return refuse(status, result.error.code, result.error.message, result.candidates)
      }
      const binding = store.bindingFor(id)
      const design = binding === undefined ? undefined : summaryOf(binding.workspace, readDesign(binding.workspace, binding.design)
        ?? { schema: DESIGN_SCHEMA, v: 1, id: binding.design, title: binding.design, spec: '', created_at: binding.bound_at,
             updated_at: binding.bound_at, created_by: { root: '' }, source: null }, deps)
      const answer: DesignBindingAnswer = {
        schema: DESIGN_BINDING_SCHEMA, v: 1, kind: request.action, rootSessionId: id,
        ...(binding === undefined ? {} : { binding }), ...(design === undefined ? {} : { design }),
        ...(request.action === 'list' ? { designs: result.designs ?? [] } : {}),
      }
      return json(200, answer)
    }
  })
  return store
}
