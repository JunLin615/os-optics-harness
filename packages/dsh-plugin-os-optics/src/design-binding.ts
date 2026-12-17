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
 *   right before the first write of a conversation that has no design (any shell command that is not a clearly
 *   read-only lookup, `readOnlyCommand`, or a file tool writing inside the workspace), the runtime registers a NEW
 *   design (title from the conversation's first user message) and binds the conversation to it, so the same call runs
 *   in its working folder. A question that is only answered, or only looked up, never creates a design. A registration
 *   or working folder that cannot be made refuses the call (`DESIGN_UNAVAILABLE`); nothing runs in the workspace root.
 * - **Working folders**: every working copy (a design's baseline, each variant) has its own user-visible folder,
 *   `<workspace>/designs/<folder>/main` and `<workspace>/designs/<folder>/variants/<variant>` (`DesignRecord.workdir`
 *   fixed at registration, `-2`, `-3`, ... when the folder is the user's own). The binding's `dir` is that folder
 *   (`DSH_OSO_DESIGN_DIR`). The Host creates it on the first binding to that working copy and seeds it once (a variant
 *   from its base node, a derived design from its source node, through the Kit's `os_optics_kit.design_seed`), and
 *   links the workspace's `scripts/` and `schemas/` into it.
 * - **The effective folder** (`effectiveFolder`): the runtime's `workingDirectory.ensure`, which every shell call
 *   without a workdir, every relative file path and the file search resolve against, answers a bound Session's working
 *   folder (the `working-directory/access` listener). `workingDirectory.get` (the sandbox and authorization root, the
 *   directory the runtime context names) stays the conversation's workspace; nothing moves it.
 *   A helper a bound lead starts begins in the lead's folder (the runtime starts it in `ensure(parent)`); the
 *   conversation's workspace is granted to it as a writable root, so it still writes the design store and variants.
 * - **The scope gate** (bound Sessions): every shell call runs inside the binding's folder (no workdir, or a relative
 *   one: in it), and every file write lands inside it (symlinks of the existing part resolved), else `DESIGN_SCOPE`; a
 *   working folder that is missing and cannot be made again refuses the call (`DESIGN_UNAVAILABLE`); a conversation
 *   whose working copy another conversation took over later by an explicit `continue`/`variant` may read but not write
 *   (`DESIGN_TAKEN_OVER`, derived from the bindings file) until its own explicit `continue`/`variant` takes it back.
 * - **The model tool `design`**: current, list, new, continue, variant, derive, show (`designTool`).
 * - **The route** `DESIGN_BINDING_PATH` for the workbench: status, list, new, continue, variant, derive.
 *
 * A binding never changes under running work: rebinding a conversation whose lead or helpers are inside a turn (other
 * than the caller's own step) is refused `DESIGN_BUSY`. Browsing, listing and `show` never change a binding.
 */
import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import {
  copyFileSync, cpSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync, rmdirSync,
  statSync, symlinkSync,
} from 'node:fs'
import { dirname, isAbsolute, join, posix, relative, resolve, win32 } from 'node:path'
import { writeJsonAtomic } from './import-files.ts'
import { SESSION_KEY, hostCallEnv, isSubagent, useBindingSource, type HeaderLike } from './identity-env.ts'
import { currentMode, type DesignMode } from './policy.ts'
import { resolveKitPython } from './run-publish.ts'
import { kitAnswer, kitProcessEnv, type KitRunner } from './team-observer.ts'
import {
  BASELINE_DIR, DESIGN_BINDING_PATH, DESIGN_BINDING_SCHEMA, DESIGN_FILE, DESIGN_ID_PATTERN, DESIGN_SCHEMA,
  DESIGN_STORE_DIR, DESIGN_TOOL, DESIGNS_DIR, LEGACY_DESIGN, NODE_ID_PATTERN, SPEC_MAX, TITLE_MAX, VARIANTS_DIR,
  WORK_ROOT, bindingEnv, designFolderName, parseDesignBindingRequest, workingCopyRel,
  type BindingEnvKey, type BindingOrigin, type DesignBinding, type DesignBindingAnswer, type DesignBindingError,
  type DesignBindingErrorCode, type DesignBindingRequest, type DesignGateCode, type DesignRecord, type DesignSource,
  type DesignSummary,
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
    ...(validWorkdir(doc.workdir) ? { workdir: doc.workdir } : {}),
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

// ------------------------------------------------------------------------------------------------ working folders

/** A design's folder, workspace-relative POSIX: `designs/<lowercase ASCII, digits, ->` (never `..`, never nested). */
const WORKDIR_PATTERN = new RegExp(`^${WORK_ROOT}/[a-z0-9][a-z0-9-]{0,80}$`)

function validWorkdir(value: unknown): value is string {
  return typeof value === 'string' && WORKDIR_PATTERN.test(value)
}

/** Whether anything (a file, a folder, a link, even a dangling one) is at `path`. */
function occupied(path: string): boolean {
  try { lstatSync(path); return true } catch { return false }
}

const isFile = (path: string): boolean => { try { return statSync(path).isFile() } catch { return false } }
const isDir = (path: string): boolean => { try { return statSync(path).isDirectory() } catch { return false } }

/**
 * The workspace whose design working folders (`<workspace>/designs/...`, next to the design store
 * `<workspace>/.os-optics/designs`) contain `path`, or undefined when `path` is not inside one.
 */
export function designWorkspaceOf(path: string, platform: NodeJS.Platform = process.platform): string | undefined {
  const api = platform === 'win32' ? win32 : posix
  if (!api.isAbsolute(path)) return undefined
  const start = api.resolve(path)
  let current = start
  for (;;) {
    const parent = api.dirname(current)
    if (parent === current) return undefined
    const name = api.basename(current)
    const work = platform === 'win32' ? name.toLowerCase() === WORK_ROOT : name === WORK_ROOT
    if (work && current !== start && isDir(api.join(parent, DESIGN_STORE_DIR, DESIGNS_DIR))) return parent
    current = parent
  }
}

/**
 * The folder a new registration gets: `designs/<designFolderName(title, id)>`, else the first of `-2`, `-3`, ... that
 * is neither on disk (the user's own folder) nor claimed by another registered design.
 */
export function freeWorkdir(workspace: string, title: string, id: string,
                            records: readonly DesignRecord[] = listDesigns(workspace)): string {
  const base = `${WORK_ROOT}/${designFolderName(title, id)}`
  const claimed = new Set(records.filter(r => r.id !== id && r.workdir !== undefined).map(r => r.workdir))
  for (let n = 1; n < 1000; n++) {
    const candidate = n === 1 ? base : `${base}-${n}`
    if (!claimed.has(candidate) && !occupied(join(workspace, ...candidate.split('/')))) return candidate
  }
  throw new Error(`no free folder for ${base} in ${workspace}`)
}

/**
 * A registered design's folder (`DesignRecord.workdir`). A registration without one (written before working folders
 * existed) gets one now: `design.json` is rewritten atomically with every other field kept.
 * @returns the workdir, or undefined when the design is not registered.
 */
export function ensureWorkdir(workspace: string, id: string): string | undefined {
  const record = readDesign(workspace, id)
  if (record === undefined) return undefined
  if (record.workdir !== undefined) return record.workdir
  const file = join(designDir(workspace, id), DESIGN_FILE)
  const raw = readJson(file) as Record<string, unknown>
  const workdir = freeWorkdir(workspace, record.title, id)
  writeJsonAtomic(file, { ...raw, workdir })
  return workdir
}

/** The absolute folder of a working copy: `<workspace>/<workdir>/main` or `<workspace>/<workdir>/variants/<variant>`. */
export function workingCopyDir(workspace: string, workdir: string, variant?: string): string {
  return join(workspace, ...workingCopyRel(workdir, variant).split('/'))
}

/** The link type of a managed workspace link: a junction on Windows (no privilege needed), a directory symlink elsewhere. */
export function linkType(platform: NodeJS.Platform): 'dir' | 'junction' {
  return platform === 'win32' ? 'junction' : 'dir'
}

/** Creates a link (`fs.symlinkSync`'s signature; injectable in tests). */
export type LinkMaker = (target: string, path: string, type: 'dir' | 'junction') => void

/**
 * Link the workspace's managed `scripts/` (when `scripts/_common.py` exists) and `schemas/` (a folder) into a working
 * folder, where nothing has that name yet. Never copied, never replaced. A link that cannot be made is reported to
 * `warn` and skipped (the folder works without it).
 * @returns the links made.
 */
export function ensureLinks(workspace: string, dir: string, platform: NodeJS.Platform = process.platform,
                            link: LinkMaker = (target, path, type) => { symlinkSync(target, path, type) },
                            warn?: (message: string) => void): string[] {
  const made: string[] = []
  const wanted: [string, boolean][] = [
    ['scripts', isFile(join(workspace, 'scripts', '_common.py'))],
    ['schemas', isDir(join(workspace, 'schemas'))],
  ]
  for (const [name, present] of wanted) {
    const path = join(dir, name)
    if (!present || occupied(path)) continue
    try {
      link(join(workspace, name), path, linkType(platform))
      made.push(path)
    } catch (error) {
      warn?.(`could not link ${path} to ${join(workspace, name)}: ${errorText(error)}`)
    }
  }
  return made
}

/** Top-level entries of a working folder never copied into another one (outputs, deliverables, a stray store). */
const NOT_COPIED: ReadonlySet<string> = new Set(['results', 'deliverable', DESIGN_STORE_DIR])

/**
 * Copy a working folder's own files into `to` (an existing folder): everything except `results/`, `deliverable/`,
 * links (the managed `scripts`/`schemas` links included) and run directories (a folder holding `manifest.json`).
 */
export function copyWorkingFiles(from: string, to: string): void {
  cpSync(from, to, {
    recursive: true, force: false, errorOnExist: false,
    filter: (source) => {
      const rel = relative(from, source)
      if (rel === '') return true
      let entry
      try { entry = lstatSync(source) } catch { return false }
      if (entry.isSymbolicLink()) return false
      if (!rel.includes('/') && !rel.includes('\\') && NOT_COPIED.has(rel)) return false
      return !(entry.isDirectory() && isFile(join(source, 'manifest.json')))
    },
  })
}

/** One seeding request: write `node` of `design`'s tree (its Project and resources) into `outDir`. */
export interface SeedRequest { readonly workspace: string; readonly design: string; readonly node: string; readonly outDir: string }
export type SeedResult = { readonly ok: true; readonly files: readonly string[] } | { readonly ok: false; readonly message: string }
/** How the Host seeds a working copy from a tree node (the Kit's `design_seed` module by default; a fake in tests). */
export type DesignSeeder = (request: SeedRequest) => Promise<SeedResult>

/** The Kit's internal seeding module (`python -m os_optics_kit.design_seed`). */
export const SEED_MODULE = 'os_optics_kit.design_seed'
export const SEED_TIMEOUT_MS = 120_000

function boundedRun(timeoutMs: number): KitRunner {
  return (bin, args, options) => new Promise((done) => {
    execFile(bin, [...args], { cwd: options.cwd, env: options.env, timeout: timeoutMs, maxBuffer: 1024 * 1024, windowsHide: true,
                               shell: false, encoding: 'utf8' }, (error, stdout, stderr) => {
      const failure = error as (NodeJS.ErrnoException & { code?: number | string; signal?: string | null }) | null
      const exit = failure === null ? 0 : typeof failure.code === 'number' ? failure.code
        : failure.signal ?? (typeof failure.code === 'string' ? failure.code : null)
      done({ exit, stdout: String(stdout ?? ''), stderr: String(stderr ?? (failure?.message ?? '')) })
    })
  })
}

/**
 * The Kit seeder: `<Kit Python> -m os_optics_kit.design_seed --workspace WS --design ID --node NODE --out-dir DIR`, run
 * with the Kit's own Python (`resolveKitPython`), without any binding or Session variable (it reads the design store
 * `--design` names). Its answer: one JSON object, `{"status":"COMPLETED","files":[...]}` or `{"status":"FAILED",
 * "error":{"code","message"}}` with exit 1.
 */
export function kitSeeder(env: NodeJS.ProcessEnv, options: { platform?: NodeJS.Platform; run?: KitRunner; timeoutMs?: number } = {}): DesignSeeder {
  const platform = options.platform ?? process.platform
  return async (request) => {
    const python = await resolveKitPython({ env, platform })
    if (python === undefined) return { ok: false, message: 'the OS Optics Kit is not available (no Kit Python)' }
    const base: NodeJS.ProcessEnv = {}
    for (const [name, value] of Object.entries(env)) if (name !== SESSION_KEY && !name.startsWith('DSH_OSO_')) base[name] = value
    const childEnv = kitProcessEnv(base, { ...python, via: 'path' }, platform)
    const args = [...python.args, '-m', SEED_MODULE, '--workspace', request.workspace, '--design', request.design,
      '--node', request.node, '--out-dir', request.outDir]
    const done = await (options.run ?? boundedRun(options.timeoutMs ?? SEED_TIMEOUT_MS))(python.file, args, { cwd: request.workspace, env: childEnv })
    const answer = kitAnswer(done.stdout)
    if (done.exit === 0 && answer?.status === 'COMPLETED') {
      const files = Array.isArray(answer.files) ? answer.files.filter((f): f is string => typeof f === 'string') : []
      return { ok: true, files }
    }
    const error = answer?.error as { code?: unknown; message?: unknown } | undefined
    const why = typeof error?.message === 'string' ? `${typeof error.code === 'string' ? `${error.code}: ` : ''}${error.message}`
      : `exit ${String(done.exit)}: ${done.stderr.trim().split('\n').at(-1)?.slice(0, 300) ?? ''}`
    return { ok: false, message: why.slice(0, 500) }
  }
}

/** Where a new working folder's first contents come from. */
export type SeedPlan =
  | { readonly kind: 'empty' }
  /** A tree node through the seeder; `required`: a failure refuses the binding (else the folder starts empty). */
  | { readonly kind: 'node'; readonly design: string; readonly node: string; readonly required: boolean }
  | { readonly kind: 'copy'; readonly from: string }

/**
 * The first contents of a working copy that has no folder yet. A variant: its base node (else the design's HEAD
 * node), or a copy of the baseline folder when the tree has no node. A derived design: the source node (else the
 * source's HEAD node), or a copy of the source's baseline folder. A design adopted from the unscoped records, or a new
 * one: empty. A baseline registered before working folders existed whose tree has nodes: its HEAD node, best effort.
 */
export function seedPlan(binding: DesignBinding, record: DesignRecord): SeedPlan {
  const workspace = binding.workspace
  if (binding.variant !== undefined && binding.variant !== '') {
    const node = binding.base ?? headOf(workspace, binding.design)?.node
    if (node !== undefined && NODE_ID_PATTERN.test(node)) return { kind: 'node', design: binding.design, node, required: true }
    const baseline = record.workdir === undefined ? undefined : workingCopyDir(workspace, record.workdir)
    return baseline !== undefined && isDir(baseline) ? { kind: 'copy', from: baseline } : { kind: 'empty' }
  }
  const source = record.source
  if (source !== null && 'design' in source) {
    const node = source.node ?? headOf(workspace, source.design)?.node
    if (node !== undefined && NODE_ID_PATTERN.test(node)) return { kind: 'node', design: source.design, node, required: true }
    const from = readDesign(workspace, source.design)?.workdir
    const baseline = from === undefined ? undefined : workingCopyDir(workspace, from)
    return baseline !== undefined && isDir(baseline) ? { kind: 'copy', from: baseline } : { kind: 'empty' }
  }
  if (source !== null) return { kind: 'empty' }
  const head = headOf(workspace, record.id)?.node
  return head === undefined ? { kind: 'empty' } : { kind: 'node', design: record.id, node: head, required: false }
}

/** What preparing a working folder did. */
export interface Prepared {
  /** The folder was created now (and seeded per `plan`). */
  readonly created: boolean
  readonly plan?: SeedPlan
  /** A best-effort seeding that failed: the folder started empty. */
  readonly warning?: string
}

export class SeedError extends Error {}

export interface PrepareOptions {
  readonly seed?: DesignSeeder | undefined
  readonly platform?: NodeJS.Platform | undefined
  readonly link?: LinkMaker | undefined
  /** A required seeding that fails throws (`SeedError`) instead of starting empty. */
  readonly strict?: boolean
  readonly warn?: ((message: string) => void) | undefined
}

/**
 * Make sure a binding's working folder exists: created once and seeded once ({@link seedPlan}), never re-seeded or
 * overwritten (a folder that exists is used as it is); a seeding that fails leaves no folder behind when `strict`, else
 * an empty one. The managed links are added when missing.
 */
export async function prepareWorkingCopy(binding: DesignBinding, record: DesignRecord, options: PrepareOptions = {}): Promise<Prepared> {
  const dir = binding.dir
  if (dir === undefined || dir === '') return { created: false }
  const platform = options.platform ?? process.platform
  const links = (): void => { ensureLinks(binding.workspace, dir, platform, options.link, options.warn) }
  if (occupied(dir)) {
    links()
    return { created: false }
  }
  const plan = seedPlan(binding, record)
  const parent = dirname(dir)
  const madeParent = !occupied(parent)
  mkdirSync(parent, { recursive: true })
  try {
    mkdirSync(dir)
  } catch (error) {
    // Made meanwhile by someone else: theirs stands.
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') { links(); return { created: false } }
    throw error
  }
  let warning: string | undefined
  try {
    if (plan.kind === 'node') {
      let result: SeedResult
      try {
        result = options.seed === undefined ? { ok: false, message: 'no seeder (the OS Optics Kit) is available' }
          : await options.seed({ workspace: binding.workspace, design: plan.design, node: plan.node, outDir: dir })
      } catch (error) {
        result = { ok: false, message: errorText(error) }
      }
      if (!result.ok) {
        const why = `could not start this working copy from node ${plan.node} of ${plan.design}: ${result.message}`
        if (plan.required && options.strict === true) throw new SeedError(why)
        warning = why
        rmSync(dir, { recursive: true, force: true })
        mkdirSync(dir)
      }
    } else if (plan.kind === 'copy') {
      copyWorkingFiles(plan.from, dir)
    }
  } catch (error) {
    // Nothing half-made stays (no link is made before this point).
    rmSync(dir, { recursive: true, force: true })
    if (madeParent) { try { rmdirSync(parent) } catch { /* not empty */ } }
    throw error
  }
  links()
  return { created: true, plan, ...(warning === undefined ? {} : { warning }) }
}

// ------------------------------------------------------------------------------------------------ the scope gate

/** The shell tools of the product composition (`tool-bash`, `tool-pwsh`); background calls are the same tools. */
export const SHELL_TOOLS: ReadonlySet<string> = new Set(['bash', 'pwsh'])

const pathApi = (platform: NodeJS.Platform): typeof posix => (platform === 'win32' ? win32 : posix)

/**
 * Whether `target` is `folder` or below it (both absolute, already resolved). Case-insensitive on Windows.
 */
export function insideFolder(folder: string, target: string, platform: NodeJS.Platform = process.platform): boolean {
  const api = pathApi(platform)
  let f = api.resolve(folder)
  let t = api.resolve(target)
  if (platform === 'win32') { f = f.toLowerCase(); t = t.toLowerCase() }
  const rel = api.relative(f, t)
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${api.sep}`) && !api.isAbsolute(rel))
}

/**
 * `path` with the symlinks (junctions) of its existing part resolved; the part that does not exist yet kept as is. A
 * dangling link on the way is followed to where it points (a write through it lands there).
 */
export function realExisting(path: string, platform: NodeJS.Platform = process.platform,
                             realpath: (path: string) => string = realpathSync.native): string {
  const api = pathApi(platform)
  const tail: string[] = []
  let current = api.resolve(path)
  for (let depth = 0; depth < 4096; depth++) {
    try {
      const real = realpath(current)
      return tail.length === 0 ? real : api.join(real, ...[...tail].reverse())
    } catch {
      let link: string | undefined
      try { link = lstatSync(current).isSymbolicLink() ? readlinkSync(current) : undefined } catch { link = undefined }
      if (link !== undefined) {
        current = api.resolve(api.dirname(current), link)
        continue
      }
      const parent = api.dirname(current)
      if (parent === current) break
      tail.push(api.basename(current))
      current = parent
    }
  }
  return api.resolve(path)
}

/**
 * The paths an `apply_patch` input writes: its `*** Add File:`, `*** Update File:`, `*** Delete File:` and `*** Move
 * to:` headers (the runtime's patch grammar: headers trimmed, a `Move to` only right after an `Update File`).
 */
export function patchPaths(input: string): string[] {
  const out: string[] = []
  let mode: 'none' | 'add' | 'update' | 'update-body' = 'none'
  for (const raw of input.split(/\r?\n/u)) {
    const line = mode === 'update' || mode === 'update-body' ? raw.trimEnd() : raw.trim()
    const header = /^\*\*\* (Add File|Update File|Delete File): (.+)$/u.exec(line)
    if (header !== null) {
      out.push(header[2]!.trim())
      mode = header[1] === 'Add File' ? 'add' : header[1] === 'Update File' ? 'update' : 'none'
      continue
    }
    if (mode === 'update') {
      const move = /^\*\*\* Move to: (.+)$/u.exec(line)
      if (move !== null) { out.push(move[1]!.trim()); mode = 'update-body'; continue }
      if (line !== '') mode = 'update-body'
    }
  }
  return out
}

/** What one tool call of a bound Session touches: a shell call's `workdir`, or the files a file tool writes. */
export interface ScopeInput {
  readonly tool: string
  readonly args: unknown
  /** The binding's working folder. */
  readonly dir: string
  /** The Session's effective folder (`effectiveFolder`): a missing workdir, relative workdirs and relative paths resolve
   *  against it. */
  readonly cwd: string
  readonly platform?: NodeJS.Platform
  readonly realpath?: (path: string) => string
}

/** Whether a call is a shell call (`SHELL_TOOLS`, or any other tool with a string `command` that is not a file tool). */
export function isShellCall(tool: string, args: unknown): boolean {
  if (SHELL_TOOLS.has(tool)) return true
  return !FILE_WRITE_TOOLS.has(tool) && typeof (args as { command?: unknown } | null)?.command === 'string'
}

/**
 * Why a bound Session's call leaves its working folder, or undefined when it stays inside (or reads only).
 * @returns a short reason naming the offending workdir or path.
 */
export function scopeViolation(input: ScopeInput): string | undefined {
  const platform = input.platform ?? process.platform
  const api = pathApi(platform)
  const real = (path: string): string => realExisting(path, platform, input.realpath)
  const folder = real(input.dir)
  if (isShellCall(input.tool, input.args)) {
    const workdir = (input.args as { workdir?: unknown } | null)?.workdir
    const given = typeof workdir === 'string' && workdir.trim() !== ''
    const target = given ? api.resolve(input.cwd, workdir) : api.resolve(input.cwd)
    if (!given) return insideFolder(folder, real(target), platform) ? undefined : `the call would run in ${target}`
    return insideFolder(folder, real(target), platform) ? undefined : `workdir ${JSON.stringify(workdir)} is outside it`
  }
  if (!FILE_WRITE_TOOLS.has(input.tool)) return undefined
  for (const path of writtenPaths(input.tool, input.args)) {
    const target = api.resolve(input.cwd, path)
    if (insideFolder(folder, real(target), platform)) continue
    const through = insideFolder(input.dir, target, platform) ? ' (through a link out of it)' : ''
    return `${JSON.stringify(path)} is outside it${through}`
  }
  return undefined
}

/** The denial text of a call outside the working folder. */
export function scopeMessage(binding: DesignBinding, title: string | undefined, why: string, registered = false): string {
  const copy = binding.variant === undefined ? 'its baseline' : `its working copy ${binding.variant}`
  const lead = registered
    ? `This conversation had no design yet, so the runtime registered design ${binding.design}${title === undefined ? '' : ` (${JSON.stringify(title)})`} for this write and bound the conversation to it; this call did not run. `
    : `This conversation works on design ${binding.design}${title === undefined ? '' : ` (${JSON.stringify(title)})`}, ${copy}. `
  return `${lead}Its working folder is ${binding.dir}: ${why}. Shell commands without a workdir and relative file paths `
    + `run in that folder: leave the workdir out (or keep it inside ${JSON.stringify(binding.dir)}) and write files only `
    + `inside the folder. The workspace ${binding.workspace} stays readable by absolute path.`
}

/** The denial text of a conversation whose working copy another conversation took over. */
export function takenOverMessage(binding: DesignBinding, by: TakeOver): string {
  const copy = binding.variant === undefined ? `the baseline of design ${binding.design}` : `working copy ${binding.variant} of design ${binding.design}`
  const back = binding.variant === undefined ? `\`${DESIGN_TOOL}\` continue (design ${binding.design})` : `\`${DESIGN_TOOL}\` variant (name ${binding.variant})`
  return `Another conversation (${by.root}) took over ${copy} (${binding.dir ?? 'its working folder'}) at ${by.bound_at}, after this `
    + `conversation bound it. This conversation may still read it, but runs no command and writes no file there. ${back} takes it `
    + `back; \`${DESIGN_TOOL}\` variant with a new name makes this conversation its own copy.`
}

/** The conversation that took a working copy over, and when. */
export interface TakeOver { readonly root: string; readonly session: string; readonly bound_at: string }

const sameCopy = (a: DesignBinding, b: DesignBinding): boolean =>
  a.workspace === b.workspace && a.design === b.design && (a.variant ?? '') === (b.variant ?? '')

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
    && (b.dir === undefined || (typeof b.dir === 'string' && isAbsolute(b.dir)))
}

/** How the store makes working folders (set by `installDesignBinding`; unit tests pass their own). */
export interface WorkingCopyOptions {
  readonly seed?: DesignSeeder | undefined
  readonly platform?: NodeJS.Platform | undefined
  readonly link?: LinkMaker | undefined
}

/**
 * The effective folder of a Session: its binding's working folder (`dir`, a helper's inherited binding included) when
 * that is an existing directory, else undefined (unbound, or no folder yet). The one answer the runtime's
 * `workingDirectory.ensure` (the `working-directory/access` listener), the scope gate and the run publisher share.
 */
export function effectiveFolder(source: { bindingFor(sessionId: string): DesignBinding | undefined } | undefined,
                                sessionId: string): string | undefined {
  let binding: DesignBinding | undefined
  try { binding = source?.bindingFor(sessionId) } catch { return undefined }
  const dir = binding?.dir
  return dir !== undefined && dir !== '' && isAbsolute(dir) && isDir(dir) ? dir : undefined
}

/** Where something in the way of a folder is: the first existing non-directory on the way from `workspace` to `target`. */
export function blockingFile(workspace: string, target: string): string | undefined {
  const rel = relative(workspace, target)
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) return undefined
  let current = workspace
  for (const part of rel.split(/[\\/]/).filter(p => p !== '')) {
    current = join(current, part)
    if (!occupied(current)) return undefined
    if (!isDir(current)) return current
  }
  return undefined
}

/**
 * The denial text of a write whose working folder could not be registered, made or prepared (`DESIGN_UNAVAILABLE`).
 * @param targets - the folders it needed (the first file in the way of one of them is named).
 */
export function unavailableMessage(workspace: string, targets: readonly string[], cause: string): string {
  const blocker = targets.map(target => blockingFile(workspace, target)).find(path => path !== undefined)
  const todo = blocker !== undefined
    ? `Move or rename the file ${blocker} (a folder of that name is needed), then retry`
    : `Make sure ${targets.join(' and ')} can be created as folders and are writable, then retry`
  return `The runtime could not prepare a working folder for this design write: ${cause}. ${todo}; nothing ran and no file `
    + 'was changed.'
}

/** The Host's design bindings, by Session id. */
export class DesignBindings {
  private readonly own = new Map<string, DesignBinding>()
  private readonly parents = new Map<string, string>()
  private readonly resolved = new Set<string>()
  private readonly sources = new Map<string, DesignSource | null>()
  private options: StoreOptions = {}
  private file: string | undefined
  private copies: WorkingCopyOptions = {}
  /** Bindings whose folder was checked against their registration (by Session id). */
  private readonly checked = new Map<string, DesignBinding>()
  private readonly preparing = new Map<string, Promise<Prepared>>()

  /** How working folders are seeded and linked. */
  useWorkingCopies(options: WorkingCopyOptions): this { this.copies = options; return this }

  /** The seeder in use (the actions use it unless they bring their own). */
  get seeder(): DesignSeeder | undefined { return this.copies.seed }

  /** Point the store at its file (loaded now) and at the runtime's Session headers. */
  configure(options: StoreOptions): this {
    this.options = options
    this.own.clear()
    this.checked.clear()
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
      if (!isBinding(binding)) continue
      // A folder outside its workspace is never used: it is computed again from the registration.
      const { dir, ...rest } = binding
      this.own.set(id, dir === undefined || inside(binding.workspace, dir) ? binding : rest)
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
      return this.withDir(id, own)
    }
    return undefined
  }

  /**
   * A binding with its working folder, checked once against its design's registration: a binding written before
   * working folders existed gets one, a stored folder that is not its working copy's is replaced (both persisted).
   */
  private withDir(id: string, binding: DesignBinding): DesignBinding {
    if (this.checked.get(id) === binding) return binding
    let workdir: string | undefined
    try {
      workdir = ensureWorkdir(binding.workspace, binding.design)
    } catch (error) {
      this.options.warn?.(`os-optics design binding: no working folder for ${binding.design}: ${errorText(error)}`)
      return binding
    }
    if (workdir === undefined) return binding
    const dir = workingCopyDir(binding.workspace, workdir, binding.variant)
    const filled: DesignBinding = binding.dir === dir ? binding : { ...binding, dir }
    if (filled !== binding && this.own.get(id) === binding) {
      this.own.set(id, filled)
      this.save()
    }
    this.checked.set(id, filled)
    return filled
  }

  /**
   * Make sure a binding's working folder exists (created and seeded once; concurrent calls share one attempt).
   * @param strict - a required seeding that fails throws instead of starting the folder empty.
   */
  async prepare(binding: DesignBinding, options: { strict?: boolean; record?: DesignRecord; seed?: DesignSeeder | undefined } = {}): Promise<Prepared> {
    const dir = binding.dir
    if (dir === undefined || dir === '') return { created: false }
    const pending = this.preparing.get(dir)
    if (pending !== undefined) return pending
    const record = options.record ?? readDesign(binding.workspace, binding.design)
    if (record === undefined) return { created: false }
    const attempt = prepareWorkingCopy(binding, record, {
      seed: options.seed ?? this.copies.seed, platform: this.copies.platform, link: this.copies.link, strict: options.strict === true,
      warn: message => this.options.warn?.(`os-optics design binding: ${message}`),
    }).then((done) => {
      if (done.warning !== undefined) this.options.warn?.(`os-optics design binding: ${dir}: ${done.warning}`)
      return done
    }).finally(() => this.preparing.delete(dir))
    this.preparing.set(dir, attempt)
    return attempt
  }

  /**
   * Whether another conversation took the Session's working copy over: it bound the same working copy (design and
   * variant) later, explicitly (`continue`/`variant` of the user or an agent; never an inherited copy), and still holds
   * it. Same-conversation helpers never take over their lead. Derived from the stored bindings only.
   */
  async takenOver(sessionId: string): Promise<TakeOver | undefined> {
    const mine = this.bindingFor(sessionId)
    if (mine === undefined) return undefined
    const candidates = [...this.own].filter(([id, other]) => id !== sessionId && (other.origin === 'user' || other.origin === 'agent')
      && sameCopy(other, mine) && other.bound_at > mine.bound_at)
    if (candidates.length === 0) return undefined
    const root = this.rootOf(sessionId)
    let latest: TakeOver | undefined
    for (const [id, other] of candidates) {
      await this.resolve(id, undefined, 0)
      const effective = this.bindingFor(id)
      if (effective === undefined || effective.bound_at !== other.bound_at || !sameCopy(effective, other)) continue
      const otherRoot = this.rootOf(id)
      if (otherRoot === root) continue
      if (latest === undefined || other.bound_at > latest.bound_at) latest = { root: otherRoot, session: id, bound_at: other.bound_at }
    }
    return latest
  }

  /** The Session's own binding (not inherited from a parent). */
  ownBinding(sessionId: string): DesignBinding | undefined { return this.own.get(sessionId) }

  /** The Session's effective folder ({@link effectiveFolder}). */
  effectiveFolder(sessionId: string): string | undefined { return effectiveFolder(this, sessionId) }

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
    const binding = this.bindingFor(agent.id)
    if (binding?.dir !== undefined) {
      try {
        await this.prepare(binding)
      } catch (error) {
        this.options.warn?.(`os-optics design binding: working folder ${binding.dir}: ${errorText(error)}`)
      }
    }
    return binding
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
const KIT_CALL = new RegExp(String.raw`${SEP}(?:os-optics-kit(?:\.exe|\.cmd|\.bat|\.ps1)?|os_optics_kit(?:\.[\w.]+)?)(?=[\s;&|)'"]|$)([^;&|\n]*)`, 'g')
const ENGINE_CALL = new RegExp(String.raw`${SEP}(?:os-optics(?:\.exe|\.cmd|\.bat|\.ps1)?|-m\s+os_optics)(?=[\s;&|)'"]|$)([^;&|\n]*)`, 'g')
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

/** Whether one Engine invocation (the text after `os-optics`) changes a design. */
function engineWrites(args: string): boolean {
  if (HELP.test(args)) return false
  const [group = '', sub = ''] = words(args)
  return ENGINE_WRITES.has(group) && !ENGINE_READ_ONLY_SUB.has(sub)
}

/** Whether a shell command invokes the Kit, the Engine or a workspace script to change a design. */
export function designCommand(command: string): boolean {
  for (const match of command.matchAll(KIT_CALL)) if (kitWrites(match[1] ?? '')) return true
  for (const match of command.matchAll(ENGINE_CALL)) if (engineWrites(match[1] ?? '')) return true
  for (const match of command.matchAll(SCRIPT_CALL)) {
    const args = match[2] ?? ''
    if (HELP.test(args)) continue
    if (match[1] === 'outcome' && words(args)[0] !== 'write') continue
    return true
  }
  return false
}

// ------------------------------------------------------------------------------------------------ read-only lookups

/**
 * Programs whose every use is a lookup (POSIX names; matched exactly, or case-insensitively in PowerShell). Only bare
 * names count: `./ls` or `/opt/x/cat` is somebody's program.
 */
const LOOKUP_PROGRAMS: ReadonlySet<string> = new Set(['ls', 'dir', 'cat', 'type', 'head', 'tail', 'wc', 'pwd', 'echo',
  'printf', 'which', 'where', 'whoami', 'date', 'uname', 'file', 'stat', 'tree', 'du', 'df', 'cd', 'true', 'grep', 'egrep',
  'fgrep', 'rg', 'cut', 'tr', 'nl', 'diff', 'cmp', 'sha256sum', 'md5sum'])
/** PowerShell lookups (cmdlets and their aliases), always case-insensitive; `Format-*` too. */
const LOOKUP_CMDLETS: ReadonlySet<string> = new Set(['get-content', 'gc', 'get-childitem', 'gci', 'get-item', 'gi',
  'get-location', 'gl', 'select-string', 'sls', 'test-path', 'resolve-path', 'get-command', 'write-output', 'write-host',
  'measure-object', 'select-object', 'where-object', 'sort-object', 'convertfrom-json', 'convertto-json', 'get-filehash'])
/** `find` actions that change files or write their own output. */
const FIND_WRITES = /^-(?:delete|exec|execdir|ok|okdir|fprint|fprint0|fprintf|fls)$/
const GIT_LOOKUPS: ReadonlySet<string> = new Set(['status', 'log', 'diff', 'show', 'rev-parse', 'ls-files'])
/** `git branch` flags that only list. */
const GIT_BRANCH_LIST: ReadonlySet<string> = new Set(['-a', '-r', '-l', '-v', '-vv', '--all', '--remotes', '--list',
  '--show-current', '--verbose', '--no-color'])
const ONLY_HELP: ReadonlySet<string> = new Set(['--help', '-h', '--version'])
const PYTHON = /^(?:python(?:\d+(?:\.\d+)?)?|pythonw|py)$/
/** Output a lookup may discard or merge: `2>&1`, `>/dev/null`, `2>/dev/null`, `&>/dev/null`, `>$null`, `>NUL`. */
const HARMLESS_REDIRECT = /(?:\d|&)?>>?&\d|(?:\d|&)?>>?\s*(?:\/dev\/null|\$null|nul)(?![\w.\/\\:-])/gi
/** Cmdlets and programs that write wherever they appear. */
const WRITERS = /(?:^|[^\w-])(?:set-content|out-file|add-content|tee|tee-object)(?![\w-])/i
/** A PowerShell `Verb-Noun` name. */
const CMDLET_NAME = /\b[a-z]+-[a-z]+\b/gi

/** Shell words: quotes removed (a quoted word stays one word). */
function shellWords(text: string): string[] {
  const out: string[] = []
  for (const match of text.matchAll(/"((?:[^"\\]|\\.)*)"|'([^']*)'|(\S+)/g)) out.push(match[1] ?? match[2] ?? match[3] ?? '')
  return out
}

/** Whether one segment of a command line (no `;`, `&&`, `||`, `|`, `&` or newline inside) is a read-only lookup. */
function lookupSegment(segment: string, pwsh: boolean): boolean {
  const all = shellWords(segment)
  if (all.length === 0) return true
  const [first = '', ...rest] = all
  const base = first.split(/[\\/]/).at(-1) ?? first
  const lower = base.toLowerCase()
  const plain = lower.replace(/\.(?:exe|cmd|bat|ps1|com)$/, '')
  const bare = !/[\\/]/.test(first)
  // A PowerShell script block may hold anything: only plain comparisons count as a lookup.
  for (const block of segment.matchAll(/\{([^}]*)\}?/g)) {
    const body = block[1] ?? ''
    if (/[(=]/.test(body)) return false
    if ([...body.matchAll(CMDLET_NAME)].some(name => !LOOKUP_CMDLETS.has(name[0].toLowerCase()) && !/^format-/i.test(name[0]))) return false
  }
  // `<program> --help`, `-h` or `--version` (`-V` for Python) as the only argument.
  if (rest.length === 1 && (ONLY_HELP.has(rest[0]!) || (PYTHON.test(plain) && rest[0] === '-V'))) return true
  // The read-only verbs of the Kit and the Engine (any launcher of theirs), and `scripts/outcome.py` without `write`.
  let kit: string[] | undefined
  let engine: string[] | undefined
  if (plain === 'os-optics-kit') kit = rest
  else if (plain === 'os-optics') engine = rest
  else if (PYTHON.test(plain) && rest[0] === '-m' && rest[1] === 'os_optics_kit') kit = rest.slice(2)
  else if (PYTHON.test(plain) && rest[0] === '-m' && rest[1] === 'os_optics') engine = rest.slice(2)
  if (kit !== undefined) return !kitWrites(kit.join(' '))
  if (engine !== undefined) return !engineWrites(engine.join(' '))
  if (PYTHON.test(plain) && rest[0] !== undefined && /(?:^|[\\/])outcome\.py$/.test(rest[0])) {
    return HELP.test(rest.slice(1).join(' ')) || words(rest.slice(1).join(' '))[0] !== 'write'
  }
  if (!bare) return false
  if (LOOKUP_CMDLETS.has(lower) || /^format-[a-z]+$/.test(lower)) return true
  const name = pwsh ? lower : base
  if (name === 'find') return !rest.some(arg => FIND_WRITES.test(arg))
  if (name === 'sort') return !rest.some(arg => /^-[^-]*o/.test(arg) || arg.startsWith('--output'))
  if (name === 'git') {
    const [sub = '', ...more] = rest
    if (GIT_LOOKUPS.has(sub)) return !more.some(arg => arg.startsWith('--output'))
    return sub === 'branch' && more.every(arg => GIT_BRANCH_LIST.has(arg))
  }
  return LOOKUP_PROGRAMS.has(name)
}

/**
 * Whether a shell command is clearly a read-only lookup: an unbound conversation runs it without a design. Conservative:
 * every segment (split on `;`, `&&`, `||`, `|`, `&` and newlines) must be a lookup (`lookupSegment`: simple lookups such
 * as ls/cat/grep/find without actions, PowerShell `Get-*`/`Select-*`/`Format-*` lookups, `git status|log|diff|show|
 * rev-parse|ls-files` and a listing `git branch`, `<program> --help|-h|--version`, the read-only Kit and Engine verbs,
 * `scripts/outcome.py` without `write`); no output redirection (but `2>&1` and `>/dev/null`, `>$null`, `>NUL`), no `$(`,
 * no backticks, no `Set-Content`/`Out-File`/`Add-Content`/`tee`. Anything else, an unknown program included, is a write.
 * @param options - `pwsh`: PowerShell (program names are case-insensitive).
 */
export function readOnlyCommand(command: string, options: { pwsh?: boolean } = {}): boolean {
  if (command.includes('$(') || command.includes('`') || WRITERS.test(command)) return false
  const rest = command.replace(HARMLESS_REDIRECT, ' ')
  if (rest.includes('>')) return false
  return rest.split(/&&|\|\||[;|&\n\r]/).every(segment => lookupSegment(segment, options.pwsh === true))
}

const FILE_WRITE_TOOLS: ReadonlySet<string> = new Set(['write', 'edit', 'str_replace_editor', 'apply_patch'])

/** The files a file tool call writes (absolute or relative as given). */
export function writtenPaths(tool: string, args: unknown): string[] {
  const record = (args ?? {}) as Record<string, unknown>
  if (tool === 'write' || tool === 'edit') return typeof record.file_path === 'string' ? [record.file_path] : []
  if (tool === 'str_replace_editor') {
    return typeof record.path === 'string' && record.command !== 'view' ? [record.path] : []
  }
  if (tool === 'apply_patch' && typeof record.input === 'string') return patchPaths(record.input)
  return []
}

function inside(folder: string, path: string): boolean {
  const rel = relative(folder, path)
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

/**
 * Whether a tool call of a conversation working in `workspace` needs a design first: a shell command that is not a
 * clearly read-only lookup (`readOnlyCommand`), or a file tool writing inside the workspace (relative paths from
 * `cwd`). Without a workspace nothing does.
 */
export function isDesignWrite(tool: string, args: unknown, workspace: string | undefined, cwd: string | undefined): boolean {
  if (workspace === undefined) return false
  const command = (args as { command?: unknown } | null)?.command
  if (typeof command === 'string' && !FILE_WRITE_TOOLS.has(tool)) return !readOnlyCommand(command, { pwsh: tool === 'pwsh' })
  if (!FILE_WRITE_TOOLS.has(tool)) return false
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
  /** Seeds a new working folder from a tree node (default: the store's seeder). */
  readonly seed?: DesignSeeder | undefined
}

type Fail = Extract<ActionResult, { ok: false }>
const fail = (action: ToolAction, code: DesignBindingErrorCode, message: string,
              extra: Partial<Pick<Fail, 'candidates' | 'choices'>> = {}): Fail => ({ ok: false, action, error: { code, message }, ...extra })

/** Metadata of one design (never its chats, judgements or files). */
export function summaryOf(workspace: string, record: DesignRecord, deps: Pick<ActionDeps, 'store' | 'running'>): DesignSummary {
  const active = deps.running().some(id => deps.store.bindingFor(id)?.design === record.id
    && deps.store.bindingFor(id)?.workspace === workspace)
  const delivered = deliverableFolders(workspace, record).some((folder) => {
    const outcome = readJson(join(folder, 'outcome.json')) as { design?: unknown; status?: unknown } | undefined
    return outcome?.design === record.id && outcome.status === 'DELIVERED'
  })
  return {
    id: record.id, title: record.title, spec: record.spec,
    status: active ? 'active' : delivered ? 'delivered' : 'idle', updated_at: updatedAt(workspace, record), source: record.source,
  }
}

/** Where a design's delivery records are: each working copy's `deliverable/` (and the workspace's, written before
 *  working folders existed). */
function deliverableFolders(workspace: string, record: DesignRecord): string[] {
  const folders = [join(workspace, 'deliverable')]
  if (record.workdir === undefined) return folders
  folders.push(join(workingCopyDir(workspace, record.workdir), 'deliverable'))
  const variants = join(workspace, ...record.workdir.split('/'), VARIANTS_DIR)
  try {
    for (const name of readdirSync(variants).filter(n => DESIGN_ID_PATTERN.test(n)).slice(0, MAX_ROWS)) {
      folders.push(join(variants, name, 'deliverable'))
    }
  } catch { /* no variants */ }
  return folders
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
                             fields: { title: string; spec: string; root: string; source: DesignSource | null }, write = true): DesignRecord {
  let id = deps.newId()
  for (let attempt = 0; readDesign(workspace, id) !== undefined && attempt < 8; attempt++) id = deps.newId()
  const at = deps.now().toISOString()
  const record: DesignRecord = {
    schema: DESIGN_SCHEMA, v: 1, id, title: fields.title, spec: fields.spec, created_at: at, updated_at: at,
    created_by: { root: fields.root }, source: fields.source, workdir: freeWorkdir(workspace, fields.title, id),
  }
  if (write) writeRecord(workspace, record)
  return record
}

function writeRecord(workspace: string, record: DesignRecord): void {
  writeJsonAtomic(join(designDir(workspace, record.id), DESIGN_FILE), record)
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

/**
 * Bind a Session to a working copy: its folder made (and seeded once) first, then the binding recorded.
 * @param design - the design id, or its registration (`write`: not on disk yet; written once the folder is ready).
 * @param options - `strict`: a working copy that must start from a node is refused when seeding fails.
 */
async function bindTo(deps: ActionDeps, sessionId: string, workspace: string, design: string | DesignRecord, origin: BindingOrigin,
                      extra: { variant?: string; base?: string } = {}, options: { strict?: boolean; write?: boolean } = {}): Promise<DesignBinding> {
  const record = typeof design === 'string' ? undefined : design
  const id = record?.id ?? (design as string)
  const workdir = record?.workdir ?? ensureWorkdir(workspace, id)
  const binding: DesignBinding = {
    workspace, design: id, ...(extra.variant === undefined ? {} : { variant: extra.variant }),
    ...(extra.base === undefined ? {} : { base: extra.base }), origin, bound_at: deps.now().toISOString(),
    ...(workdir === undefined ? {} : { dir: workingCopyDir(workspace, workdir, extra.variant) }),
  }
  const prepared = await deps.store.prepare(binding, { strict: options.strict === true, ...(record === undefined ? {} : { record }), seed: deps.seed })
  if (record !== undefined && options.write === true) {
    try {
      writeRecord(workspace, record)
    } catch (error) {
      // No registration: the folder made for it now does not stay either.
      if (prepared.created && binding.dir !== undefined) {
        rmSync(binding.dir, { recursive: true, force: true })
        try { rmdirSync(dirname(binding.dir)) } catch { /* not empty */ }
      }
      throw error
    }
  }
  deps.store.bind(sessionId, binding)
  return binding
}

/** A working folder that could not be made: the action is refused and nothing was bound. */
function unavailable(action: ToolAction, error: unknown): Fail {
  return fail(action, 'UNAVAILABLE', `${errorText(error)}; nothing changed`)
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
    try {
      return done(await bindTo(deps, caller.id, current.workspace, current.design, origin, { variant: name, ...(base === undefined ? {} : { base }) },
        { strict: true }))
    } catch (error) {
      return unavailable(action, error)
    }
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
    try {
      if (same !== undefined) {
        const binding = current?.design === same.id && current.workspace === workspace && current.variant === undefined
          ? current : await bindTo(deps, caller.id, workspace, same, origin)
        return done(binding, { reused: true })
      }
      const record = createDesign(deps, workspace, { title, spec, root: caller.root, source: null })
      return done(await bindTo(deps, caller.id, workspace, record, origin))
    } catch (error) {
      return unavailable(action, error)
    }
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
    // Registered only once its folder holds the source version: a failed seeding leaves no half-made design.
    const record = createDesign(deps, workspace, { title, spec, root: caller.root, source }, false)
    try {
      return done(await bindTo(deps, caller.id, workspace, record, origin, {}, { strict: true, write: true }))
    } catch (error) {
      return unavailable(action, error)
    }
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
    // Continuing what this conversation already holds keeps it, unless another conversation took it over since: then
    // this explicit continue takes it back (a new binding time). A binding it only inherited (a side conversation
    // opened from another one) is not its own: an explicit continue binds it anew, so it takes the working copy over.
    const keep = own !== undefined && own.origin !== 'inherited' && own.design === only.id
      && own.workspace === workspace && own.variant === undefined && await deps.store.takenOver(caller.id) === undefined
    try {
      return done(keep ? deps.store.bindingFor(caller.id) ?? own : await bindTo(deps, caller.id, workspace, only, origin))
    } catch (error) {
      return unavailable(action, error)
    }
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
  try {
    return done(await bindTo(deps, caller.id, workspace, record, origin), {
      suggestions: candidates,
      note: 'several designs matched and nobody can be asked now, so this conversation works on a new design; the matching designs are untouched (derive from one later to build on it)',
    })
  } catch (error) {
    return unavailable(action, error)
  }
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
  // Registered only once its working folder is ready: a folder that cannot be made leaves no registration behind.
  const record = createDesign(deps, caller.workspace, { ...fields, root: caller.root, source: null }, false)
  return bindTo(deps, caller.root, caller.workspace, record, 'auto', {}, { write: true })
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
  + 'yourself). A bound conversation works in its working folder (binding.dir, also DSH_OSO_DESIGN_DIR; scripts/ is '
  + 'linked there): run every shell command with that folder as workdir and write files only inside it. Answering a '
  + 'question needs no design; the first design write of an unbound conversation registers a '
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

/** The runtime's `working-directory/access` request (`workingDirectory.ensure`: `path` null; `set`: the new path). */
export interface DirectoryAccess { readonly agent: AgentRef; readonly path: string | null; readonly signal?: AbortSignal }
/** A runtime-context entry (`systemPrompt.context`), the part used here. */
interface PromptContextLike {
  readonly name: string
  readonly order: number
  readonly interpolate?: boolean
  readonly text: (context: { readonly agent?: AgentRef }) => string
}

export interface DesignBindingHostContext {
  readonly logger?: { warn(message: string, ...args: unknown[]): void; info?(message: string, ...args: unknown[]): void }
  get(name: string): unknown
  on(event: 'tools/pre-execute', listener: (exec: ExecutionLike, next: () => Promise<PreDecision>) => Promise<PreDecision>): unknown
  on(event: 'working-directory/access', listener: (request: DirectoryAccess, next: () => Promise<string>) => Promise<string>): unknown
  inject(names: string[], callback: (ctx: {
    tools: { register(tool: ToolDefinitionLike): () => void }
    connection: { fetch: { register(route: FetchRoute): () => Promise<void> } }
    systemPrompt?: { context?(context: PromptContextLike): () => void; getContextOrder?(name: string): number }
    effect(execute: () => () => void): unknown
  }) => void): unknown
}

/** The runtime-context entry naming the design working folder (right after the runtime's working directory). */
export const FOLDER_CONTEXT = 'os-optics:design-working-folder'
export const FOLDER_CONTEXT_ORDER_AFTER = 'WORKING_DIRECTORY'

/** The runtime-context line of an agent: its working folder when bound, else how the first design write picks one. */
export function folderContextText(store: DesignBindings, agentId: string | undefined): string {
  if (agentId === undefined) return ''
  try {
    const binding = store.bindingFor(agentId)
    const dir = effectiveFolder(store, agentId)
    if (binding !== undefined && dir !== undefined) {
      return `Design working folder: ${dir}. Shell commands without a workdir and relative file paths run there; the `
        + `workspace ${binding.workspace} stays readable by absolute path.`
    }
    if (binding !== undefined) return ''
    return 'Design work runs in a per-design folder chosen at the first design write; leave the shell workdir out and '
      + 'use relative paths for project files.'
  } catch {
    return ''
  }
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
  /** Seeds new working folders (default: the Kit's `design_seed` module, `kitSeeder`). */
  readonly seed?: DesignSeeder
  /** The platform whose path rules the gate and the links follow (default: this process's). */
  readonly platform?: NodeJS.Platform
  /** Makes the managed links (default: `fs.symlinkSync`). */
  readonly link?: LinkMaker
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
  const platform = options.platform ?? process.platform
  const seed = options.seed ?? kitSeeder(env, { platform })
  store.useWorkingCopies({ seed, platform, link: options.link })
  // Every shell call of an agent and every host-run Kit call carries its binding (identity-env.ts).
  useBindingSource(id => store.envOf(store.bindingFor(id)))
  const agents = (): { get(id: string): LiveAgent | undefined; list(): readonly LiveAgent[] } | undefined => service('agents')
  const deps: ActionDeps = {
    store,
    mode: options.mode ?? (() => currentMode(env)),
    now: options.now ?? (() => new Date()),
    newId: options.newId ?? (() => newDesignId()),
    seed,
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

  const deny = (code: DesignGateCode | 'DESIGN_ENV_RESERVED', reason: string): PreDecision =>
    ({ kind: 'deny', reason, info: { name: DENIAL_INFO_NAME, code } })
  const titleOf = (binding: DesignBinding): string | undefined => readDesign(binding.workspace, binding.design)?.title
  /** A bound call outside its working folder, as a denial (undefined: inside, or a read). Its cwd is the effective
   *  folder, as the runtime resolves it (`working-directory/access` below). */
  const outOfScope = (exec: ExecutionLike, agent: LiveAgent, binding: DesignBinding, registered: boolean): PreDecision | undefined => {
    if (binding.dir === undefined || binding.dir === '') return undefined
    const cwd = effectiveFolder(store, agent.id) ?? workingDirectory(agent, agent.session.header) ?? binding.workspace
    const why = scopeViolation({ tool: exec.name, args: exec.arguments, dir: binding.dir, cwd, platform })
    return why === undefined ? undefined : deny('DESIGN_SCOPE', scopeMessage(binding, titleOf(binding), why, registered))
  }
  /** A bound call's working folder, made again (strictly) when it is missing; a denial when it cannot be. */
  const ready = async (binding: DesignBinding): Promise<PreDecision | undefined> => {
    const dir = binding.dir
    if (dir !== undefined && dir !== '' && isDir(dir)) return undefined
    if (dir === undefined || dir === '') {
      const file = join(designDir(binding.workspace, binding.design), DESIGN_FILE)
      return deny('DESIGN_UNAVAILABLE', unavailableMessage(binding.workspace, [file],
        `design ${binding.design} has no working folder (its registration ${file} is missing or unreadable); use the \`${DESIGN_TOOL}\` tool (new or continue) to bind a design`))
    }
    let cause = `${dir} is not a folder`
    try {
      await store.prepare(binding, { strict: true })
    } catch (error) {
      cause = errorText(error)
    }
    if (isDir(dir)) return undefined
    ctx.logger?.warn(`os-optics design binding: working folder ${dir}: ${cause}`)
    return deny('DESIGN_UNAVAILABLE', unavailableMessage(binding.workspace, [dir], cause))
  }

  // A helper a bound lead started begins in the lead's working folder (the runtime's subagent manager starts a child in
  // `ensure(parent)`), so its sandbox root (`workingDirectory.get`) is that folder. It still writes the design's store
  // (`<workspace>/.os-optics/designs/<id>/`) and may take a variant (`<workspace>/designs/<folder>/variants/<v>`), as a
  // helper did before: the conversation's workspace is granted to it as a writable root, once per live Session.
  // (The access listener below moves such a helper back to the workspace; this grant covers a move it could not make.)
  const granted = new WeakSet<object>()
  const grantWorkspace = (agent: LiveAgent, binding: DesignBinding): void => {
    const session = agent.session as unknown as object
    if (granted.has(session)) return
    const own = workingDirectory(agent, agent.session.header)
    if (own === undefined || own === resolve(binding.workspace) || !insideFolder(binding.workspace, own, platform)) return
    const policy = service<{ registerWritableRoot?(session: unknown, directory: string): () => void }>('sandboxPolicy')
    if (typeof policy?.registerWritableRoot !== 'function') return
    try {
      policy.registerWritableRoot(agent.session, binding.workspace)
      granted.add(session)
    } catch (error) {
      ctx.logger?.warn(`os-optics design binding: could not grant ${binding.workspace} to ${agent.id}: ${errorText(error)}`)
    }
  }

  // The effective folder: every `workingDirectory.ensure` of a bound Session (a shell call's default cwd, relative file
  // paths, the file search, the project instructions, a helper's start folder) answers its working folder. `get` stays
  // the workspace: the sandbox root and the directory the runtime context names.
  ctx.on('working-directory/access', async (request, next) => {
    const current = await next()
    if (request.path !== null) {
      // A Host move into a design working folder (a helper the runtime starts in `ensure(parent)`) would make that
      // folder the helper's sandbox root; on Windows the process sandbox grants that root only. The conversation's
      // workspace stays the authorization boundary: the move is followed by one back to the workspace (queued behind
      // this one), and the helper's tools still run in its working folder through `ensure`.
      const workspace = designWorkspaceOf(current, platform)
      const directories = service<{ set(agent: unknown, path: string): Promise<string> }>('workingDirectory')
      if (workspace !== undefined && typeof directories?.set === 'function') {
        directories.set(request.agent, workspace).catch((error: unknown) => {
          ctx.logger?.warn(`os-optics design binding: could not keep ${workspace} as the working directory of ${request.agent.id}: ${errorText(error)}`)
        })
      }
      return current
    }
    return effectiveFolder(store, request.agent.id) ?? current
  })

  // The gate: no command sets the binding itself; the first write of an unbound conversation registers a design before
  // it runs; a bound Session runs and writes inside its working folder only, and not at all in a working copy taken
  // over. A folder that cannot be registered or made refuses the call; nothing falls back to the workspace root.
  ctx.on('tools/pre-execute', async (exec, next) => {
    const command = (exec.arguments as { command?: unknown } | null)?.command
    if (typeof command === 'string' && overridesBindingEnv(command)) return deny('DESIGN_ENV_RESERVED', ENV_DENIAL)
    const agent = exec.agent
    if (agent === undefined) return next()
    try { await store.ensureBinding(agent) } catch (error) { ctx.logger?.warn(`os-optics design binding: lineage of ${agent.id}: ${errorText(error)}`) }
    const writes = FILE_WRITE_TOOLS.has(exec.name)
    const shell = isShellCall(exec.name, exec.arguments)
    const bound = store.bindingFor(agent.id)
    if (bound !== undefined) {
      grantWorkspace(agent, bound)
      if (!shell && !writes) return next()
      if (shell || writtenPaths(exec.name, exec.arguments).length > 0) {
        const by = await store.takenOver(agent.id)
        if (by !== undefined) return deny('DESIGN_TAKEN_OVER', takenOverMessage(bound, by))
        const missing = await ready(bound)
        if (missing !== undefined) return missing
      }
      return outOfScope(exec, agent, bound, false) ?? next()
    }
    const candidate = writes || (shell && typeof command === 'string' && !readOnlyCommand(command, { pwsh: exec.name === 'pwsh' }))
    if (!candidate) return next()
    const decision = await next()
    if (decision.kind === 'deny' || decision.kind === 'cancel' || exec.signal?.aborted === true) return decision
    let caller: Caller
    try {
      caller = callerOf(agent)
    } catch (error) {
      ctx.logger?.warn(`os-optics design binding: no conversation for ${agent.id}: ${errorText(error)}`)
      return decision
    }
    if (!isDesignWrite(exec.name, exec.arguments, caller.workspace, workingDirectory(agent, agent.session.header))) return decision
    let registered: DesignBinding | undefined
    try {
      registered = await register(caller)
    } catch (error) {
      ctx.logger?.warn(`os-optics design binding: automatic registration for ${agent.id} failed: ${errorText(error)}`)
      const ws = caller.workspace!
      return deny('DESIGN_UNAVAILABLE', unavailableMessage(ws, [join(ws, WORK_ROOT), join(ws, DESIGN_STORE_DIR, DESIGNS_DIR)],
        `no design could be registered for it (${errorText(error)})`))
    }
    if (registered === undefined) return decision
    // The same call is checked against the new folder: with no workdir and relative paths it runs there (the effective
    // folder); an explicit workdir or path outside it is denied, naming the folder.
    const now = store.bindingFor(agent.id) ?? registered
    return await ready(now) ?? outOfScope(exec, agent, now, true) ?? decision
  })

  // One runtime-context line: where design work runs (bound), or how its folder is chosen (unbound).
  ctx.inject(['systemPrompt'], (child) => {
    const prompt = child.systemPrompt
    if (typeof prompt?.context !== 'function') return
    let order = 105
    try { order = (prompt.getContextOrder?.(FOLDER_CONTEXT_ORDER_AFTER) ?? 100) + 5 } catch { /* the default */ }
    prompt.context({ name: FOLDER_CONTEXT, order, interpolate: false, text: context => folderContextText(store, context.agent?.id) })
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
