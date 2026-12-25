/**
 * The requirement binding on the plugin Host (`design-binding-contract.ts`): which requirement and which solution each
 * conversation writes. (The file, the store and the wire names keep the earlier word "design"; see the contract.)
 *
 * - **The store** (`DesignBindings`, the process-wide `designBindings`): the binding of every Session that has one of
 *   its own (a lead's, a helper's own solution, a rewind or side child's inherited copy), kept in memory and written
 *   atomically to `<OS_OPTICS_DATA_DIR>/oso/designs/bindings.json` (no data folder: memory only). A helper has no
 *   binding of its own until it starts a solution: it writes its lead's requirement and solution. `bindingFor` answers
 *   synchronously (the shell environment needs that); `ensureBinding` first walks a cold lineage through the stored
 *   Session headers (`sessionPersistence.stat`): a subagent follows its parent, a rewind child takes a copy of its
 *   source's binding, a side child the same requirement and solution (a new entry point).
 * - **Registrations**: `<workspace>/.os-optics/designs/<id>/design.json` (`name`, `requirement`, `revisions`, `original`,
 *   with `title` and `spec` kept in step for earlier readers), written here (atomically) for a bound conversation; the Kit
 *   writes one only outside a host, and such a record lists and binds like any other (it gets its working folder on its
 *   first binding). The Kit keeps the requirement's tree, solutions, marks and team store in the same folder.
 * - **The gate** (`tools/pre-execute`, `tools/post-execute`): a shell command may not set or clear a `DSH_OSO_DESIGN_*`
 *   variable itself; and for a conversation that has no requirement:
 *   - in a workspace without requirements the runtime registers a NEW requirement right before the first write (any
 *     shell command that is not a clearly read-only lookup, `readOnlyCommand`, or a file tool writing inside the
 *     workspace; fallback name and statement from the conversation's first user message) and binds the conversation to
 *     it, so the same call runs in its working folder. A wrong guess only registers a little early or late;
 *   - in a workspace that already has requirements the choice is the lead's (which requirement a conversation serves is
 *     a strategic decision, made from the user's words and the record; a task outlives the conversation that started
 *     it, so taking an existing requirement up again is the normal case). Until it has chosen, its Sessions run in the
 *     runtime's read-only sandbox (`setSandboxMode`, switched only from Workspace Write, never over the person's own
 *     Read Only or Full access, and not again once the person changed it; remembered in the bindings file with the mode
 *     before, which every binding restores, the lead first): commands run and read as usual, and nothing is guessed. A
 *     write the sandbox blocked gets the choice in its result instead of the runtime's escalation hint; a file tool's
 *     write and a call that asks for escalation are refused before they run (`REQUIREMENT_CHOICE`). The lead gets the
 *     list, the two exact answers (continue one, or a new one with a name and a statement), what it may read first and
 *     how to decide in the design mode in force (ask the user and end the turn in User-Directed mode; decide from the
 *     user's words in Autonomous mode); a helper the instruction to tell its lead and stop writing, while the lead is
 *     sent the choice as a notice (once). The route tells the workbench that a choice is pending
 *     (`DesignBindingAnswer.choice`), so the person can settle it there. The last resort: a lead whose writes were
 *     refused or blocked in `CHOICE_REFUSALS_AUTONOMOUS` (3) or `CHOICE_REFUSALS_USER_DIRECTED` (6) separate model
 *     steps and writes again gets a new requirement started by the runtime (fallback fields), which never changes an
 *     existing one, and the lead and the person are told. The pending choice and its count are kept with the
 *     bindings (`PendingChoice`), so both are still there after a restart.
 *   A question that is only answered, or only looked up (the Kit's read-only tree commands included,
 *   `KIT_COMMANDS`), never creates a requirement. A registration or working folder
 *   that cannot be made refuses the call (`DESIGN_UNAVAILABLE`); nothing runs in the workspace root.
 * - **Working folders**: every solution has its own user-visible folder, `<workspace>/designs/<folder>/<solution>`
 *   (`DesignRecord.workdir` fixed at registration, `-2`, `-3`, ... when the folder is the user's own). Folders made
 *   before solutions keep working: `<folder>/main` (the solution `main`) and `<folder>/variants/<name>`. The binding's
 *   `dir` is that folder (`DSH_OSO_DESIGN_DIR`). The Host creates it on the first binding to that solution and seeds it
 *   once (a solution started from a node: that node; a derived requirement: its source node; through the Kit's
 *   `os_optics_kit.design_seed`), and links the workspace's `scripts/` and `schemas/` into it.
 * - **The effective folder** (`effectiveFolder`): the runtime's `workingDirectory.ensure`, which every shell call
 *   without a workdir, every relative file path and the file search resolve against, answers a bound Session's working
 *   folder (the `working-directory/access` listener). `workingDirectory.get` (the sandbox and authorization root, the
 *   directory the runtime context names) stays the conversation's workspace; nothing moves it.
 *   A helper a bound lead starts begins in the lead's folder (the runtime starts it in `ensure(parent)`); the
 *   conversation's workspace is granted to it as a writable root, so it still writes the store and its own solution.
 * - **The scope gate** (bound Sessions): every shell call runs inside the binding's folder (no workdir, or a relative
 *   one: in it), and every file write lands inside it (symlinks of the existing part resolved), else `DESIGN_SCOPE`; a
 *   working folder that is missing and cannot be made again refuses the call (`DESIGN_UNAVAILABLE`); a conversation
 *   whose solution another conversation took over later by an explicit `continue`/`solution` may read but not write
 *   (`DESIGN_TAKEN_OVER`, derived from the bindings file) until its own explicit `continue`/`solution` takes it back.
 *   One solution has one writer at a time.
 * - **The model tool `requirement`** (alias `design`): current, list, new, continue, solution (alias variant), derive,
 *   show, rename (`runAction`). `solution` starts a solution through the Kit (`os-optics-kit node solution start`, a
 *   host call) and binds to the name the Kit returned; a Kit without that command gets the Host's own fallback.
 *   `continue` without a solution lands on the solution the conversation last worked on in that requirement, else the
 *   chosen one, else the most recently changed one that is not abandoned (`defaultSolution`; the Kit's marks give the
 *   statuses), and never takes a solution from a conversation that is working on it right now: the caller then gets a
 *   solution of its own, started from that solution's newest node (`ownSolution`). Every solution name follows the
 *   Kit's branch grammar (`solutionNameProblem`), wherever it enters.
 * - **The session context** (`systemPrompt.context`): a bound agent is told its requirement, solution and working
 *   folder; an unbound one the workspace's requirements and the rule to bind first (and to ask when unsure).
 * - **Switch markers**: a change of requirement or solution inside a conversation is told to its lead as a notice
 *   message (`SWITCH_KIND`), which the chat shows as one line; the Viewer follows through the binding route.
 * - **The route** `DESIGN_BINDING_PATH` for the workbench: status, list, new, continue, solution, variant, derive,
 *   rename.
 *
 * A binding never changes under running work: rebinding a conversation whose lead or helpers are inside a turn (other
 * than the caller's own step) is refused `DESIGN_BUSY`. Browsing, listing and `show` never change a binding.
 */
import { randomBytes, randomUUID } from 'node:crypto'
import {
  copyFileSync, cpSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync, rmdirSync,
  statSync, symlinkSync, unlinkSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, posix, relative, resolve, win32 } from 'node:path'
import { asksForHelp, engineWrites, kitWrites } from './command-tables.ts'
import { writeJsonAtomic } from './import-files.ts'
import { SESSION_KEY, hostCallEnv, isSubagent, useBindingSource, type HeaderLike } from './identity-env.ts'
import { currentMode, type DesignMode } from './policy.ts'
import { resolveKitPython } from './run-publish.ts'
import { boundedProcess, kitAnswer, kitLacksCommand, kitProcessEnv, type KitRunner } from './team-observer.ts'
import {
  CHOICE_REFUSALS_AUTONOMOUS, CHOICE_REFUSALS_USER_DIRECTED,
  BASELINE_DIR, DESIGN_BINDING_PATH, DESIGN_BINDING_SCHEMA, DESIGN_FILE, DESIGN_ID_PATTERN, DESIGN_SCHEMA,
  DESIGN_STORE_DIR, DESIGN_TOOL, DESIGNS_DIR, FIRST_SOLUTION, LEGACY_DESIGN, NAME_MAX, NODE_ID_PATTERN,
  REQUIREMENT_TOOL, RESERVED_SOLUTIONS, REVISIONS_MAX, SPEC_MAX, STATEMENT_MAX, VARIANTS_DIR, WORK_ROOT, bindingEnv,
  designFolderName, parseDesignBindingRequest, solutionOf, solutionRel, workingCopyRel,
  type BindingEnvKey, type BindingOrigin, type DesignBinding, type DesignBindingAnswer, type DesignBindingError,
  type DesignBindingErrorCode, type DesignBindingRequest, type DesignGateCode, type DesignRecord, type DesignSource,
  type DesignSummary, type RequirementChoice, type RequirementOriginal, type RequirementRevision, type StatementAuthor,
} from './design-binding-contract.ts'
import { samePlace } from './workspace-viewer-contract.ts'

export const BINDINGS_SCHEMA = 'os-optics.design-bindings'
/** The store file, relative to the data folder. */
export const BINDINGS_FILE: readonly string[] = Object.freeze(['oso', 'designs', 'bindings.json'])
export const DENIAL_INFO_NAME = 'OsOpticsDesignBinding'
/** Most switch markers kept for a lead that has not taken its next step yet. */
export const MAX_PENDING_MARKERS = 5
/** How long the session context's list of a workspace's requirements is reused. */
export const CONTEXT_ROWS_TTL_MS = 3000
/** Most rows a list or a refusal names. */
export const MAX_ROWS = 50
/** Most requirements the store remembers a conversation's last solution of. */
export const MAX_LAST_SOLUTIONS = 32
/** Largest `marks.jsonl` the Host reads for solution statuses (a larger one reads as no marks, as in the Kit). */
export const MAX_MARKS_BYTES = 16 * 1024 * 1024

// ------------------------------------------------------------------------------------------------ text

/** NFKC with the ellipsis kept (NFKC alone turns it into three dots, so a text cut once would be cut again). */
function nfkc(value: string): string {
  return value.split('…').map(part => part.normalize('NFKC')).join('…')
}

/** NFKC, whitespace collapsed, trimmed. */
export function normalizeText(value: unknown): string {
  return typeof value === 'string' ? nfkc(value).replace(/\s+/g, ' ').trim() : ''
}

/** `value` normalized and cut to `max` characters (code points), the last one an ellipsis when cut. */
export function clip(value: unknown, max: number): string {
  const chars = [...normalizeText(value)]
  return chars.length <= max ? chars.join('') : `${chars.slice(0, max - 1).join('').trimEnd()}…`
}

const key = (value: unknown): string => normalizeText(value).toLowerCase()

/**
 * A requirement statement as it is kept: NFKC, line ends as `\n`, trailing blanks of each line and blank lines at both
 * ends removed, cut to `max` characters (code points), the last one an ellipsis when cut. Line breaks stay.
 */
export function statementText(value: unknown, max: number = STATEMENT_MAX): string {
  if (typeof value !== 'string') return ''
  const text = nfkc(value).replace(/\r\n?/g, '\n').split('\n').map(line => line.trimEnd()).join('\n')
    .replace(/\n{3,}/g, '\n\n').trim()
  const chars = [...text]
  return chars.length <= max ? text : `${chars.slice(0, max - 1).join('').trimEnd()}…`
}

/** A requirement's name: `name`, else `title` (a record written before names). */
export function nameOf(record: Pick<DesignRecord, 'name' | 'title'>): string {
  return record.name !== undefined && record.name !== '' ? record.name : record.title
}

/** A requirement's statement: `requirement`, else `spec` (a record written before statements). */
export function statementOf(record: Pick<DesignRecord, 'requirement' | 'spec'>): string {
  return record.requirement !== undefined && record.requirement !== '' ? record.requirement : record.spec
}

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

/** `by` of an entry that records it. A missing author is never guessed. */
const authorIn = (entry: { readonly by?: unknown }): { readonly by?: StatementAuthor } => entry.by === 'user' || entry.by === 'assistant' ? { by: entry.by } : {}

function revisionsOf(value: unknown): RequirementRevision[] {
  if (!Array.isArray(value)) return []
  return value.filter((r): r is RequirementRevision => r !== null && typeof r === 'object'
    && typeof (r as RequirementRevision).at === 'string' && typeof (r as RequirementRevision).requirement === 'string')
    .map(r => ({ at: r.at, requirement: r.requirement, ...authorIn(r) })).slice(-REVISIONS_MAX)
}

/**
 * The first statement of a registration, by the Kit's rule (`design_scope.requirement_original`): `original`, else, in a
 * record written before that field, the oldest of its `revisions` or the statement itself. Undefined once entries may have
 * been dropped, and without a statement.
 */
function originalOf(doc: Partial<Record<keyof DesignRecord, unknown>>): RequirementOriginal | undefined {
  const kept = doc.original as Partial<RequirementOriginal> | null | undefined
  if (typeof kept?.requirement === 'string' && kept.requirement.trim() !== '') return { requirement: kept.requirement, ...authorIn(kept) }
  const revisions = revisionsOf(doc.revisions)
  const listed = doc.revisions ?? []
  if (!Array.isArray(listed) || listed.length !== revisions.length || listed.length >= REVISIONS_MAX) return undefined
  const first = revisions[0]?.requirement ?? [doc.requirement, doc.spec].find(text => typeof text === 'string' && text !== '') as string | undefined
  return first === undefined || first === '' ? undefined : { requirement: first }
}

/** Who wrote the statement a requirement has now, where its record tells. */
const statementAuthor = (record: DesignRecord): StatementAuthor | undefined => (record.revisions?.at(-1) ?? record.original)?.by

/**
 * A requirement's registration, or undefined when absent, unreadable or not a registration of that id. A record the Kit
 * wrote outside a host reads the same (no `workdir`, `created_by.root` the session or `"kit"`); one that carries only
 * `name` (no `title`) or only `requirement` (no `spec`) is completed from the other.
 */
export function readDesign(workspace: string, id: string): DesignRecord | undefined {
  if (!DESIGN_ID_PATTERN.test(id)) return undefined
  const doc = readJson(join(designDir(workspace, id), DESIGN_FILE)) as Partial<DesignRecord> | undefined
  if (doc === undefined || doc === null || typeof doc !== 'object' || doc.schema !== DESIGN_SCHEMA || doc.id !== id) return undefined
  const name = typeof doc.name === 'string' && doc.name.trim() !== '' ? doc.name : undefined
  const title = typeof doc.title === 'string' && doc.title !== '' ? doc.title : name
  if (title === undefined || typeof doc.created_at !== 'string') return undefined
  const statement = typeof doc.requirement === 'string' ? doc.requirement : undefined
  const revisions = revisionsOf(doc.revisions)
  const original = originalOf(doc)
  return {
    schema: DESIGN_SCHEMA, v: 1, id, title,
    spec: typeof doc.spec === 'string' ? doc.spec : statement === undefined ? '' : clip(statement, SPEC_MAX),
    ...(name === undefined ? {} : { name }), ...(statement === undefined ? {} : { requirement: statement }),
    ...(revisions.length === 0 ? {} : { revisions }), ...(original === undefined ? {} : { original }),
    created_at: doc.created_at, updated_at: typeof doc.updated_at === 'string' ? doc.updated_at : doc.created_at,
    created_by: { root: typeof doc.created_by?.root === 'string' ? doc.created_by.root : '' },
    source: isSource(doc.source) ? doc.source : null,
    ...(validWorkdir(doc.workdir) ? { workdir: doc.workdir } : {}),
  }
}

/** Every registered requirement of a workspace, oldest first (folders without a valid registration are skipped). */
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

/** The newest node of a solution of a requirement's tree (`refs/heads/<solution>`), or undefined. */
export function solutionHead(workspace: string, id: string, solution: string): string | undefined {
  if (!DESIGN_ID_PATTERN.test(solution)) return undefined
  let node: string
  try { node = readFileSync(join(designDir(workspace, id), 'refs', 'heads', solution), 'utf8').trim() } catch { return undefined }
  return NODE_ID_PATTERN.test(node) ? node : undefined
}

/** A solution's status, as the Kit's marks give it (`marks.jsonl`, `solution.status`); none recorded: `active`. */
export type SolutionStatus = 'active' | 'abandoned' | 'chosen'
const SOLUTION_STATUSES: readonly SolutionStatus[] = ['active', 'abandoned', 'chosen']

/** One solution of a requirement, as the Host sees it without the Kit: its files only. */
export interface SolutionRow {
  readonly name: string
  /** Its newest node (`refs/heads/<name>`). */
  readonly head?: string
  /** Its working folder, when it exists. */
  readonly dir?: string
  /** When it last changed (its ref, else its record, else its folder). */
  readonly updated_at?: string
  /** `active`, `abandoned` or `chosen` ({@link solutionStatuses}). */
  readonly status: SolutionStatus
  /** It has a solution record (`solutions/<name>.json`). */
  readonly registered?: true
}

/**
 * The status of every solution a requirement's marks name (`<design dir>/marks.jsonl`), folded as the Kit folds them
 * (`tree/solutions.py`): the newest `solution.status` record of a solution wins, and at most one solution is `chosen`
 * (the newest `chosen` record; an earlier chosen solution reads `active` again). A solution without a record is not in
 * the map (it is `active`). A missing, unreadable, oversized or damaged file, and any line that is not a usable
 * record, read as nothing.
 */
export function solutionStatuses(workspace: string, id: string): Map<string, SolutionStatus> {
  const out = new Map<string, SolutionStatus>()
  let text: string
  try {
    const file = join(designDir(workspace, id), 'marks.jsonl')
    if (statSync(file).size > MAX_MARKS_BYTES) return out
    text = readFileSync(file, 'utf8')
  } catch {
    return out
  }
  let chosen: string | undefined
  // The part after the last newline is an unfinished line.
  for (const line of text.split('\n').slice(0, -1)) {
    let mark: Record<string, unknown> | null
    try { mark = JSON.parse(line) as Record<string, unknown> | null } catch { continue }
    if (mark === null || typeof mark !== 'object' || mark.v !== 1 || mark.kind !== 'solution.status' || typeof mark.at !== 'string') continue
    const { solution, status } = mark
    if (typeof solution !== 'string' || !DESIGN_ID_PATTERN.test(solution) || !SOLUTION_STATUSES.includes(status as SolutionStatus)) continue
    out.set(solution, status as SolutionStatus)
    if (status === 'chosen') chosen = solution
    else if (chosen === solution) chosen = undefined
  }
  for (const [name, status] of out) if (status === 'chosen' && name !== chosen) out.set(name, 'active')
  return out
}

/** The node a registered solution starts from (`solutions/<name>.json`, `from.node`), or undefined (the requirement). */
export function solutionStart(workspace: string, id: string, solution: string): string | undefined {
  if (!DESIGN_ID_PATTERN.test(solution)) return undefined
  const doc = readJson(join(designDir(workspace, id), 'solutions', `${solution}.json`)) as { from?: { node?: unknown } | null } | undefined
  const node = doc !== null && typeof doc === 'object' ? doc.from?.node : undefined
  return typeof node === 'string' && NODE_ID_PATTERN.test(node) ? node : undefined
}

/**
 * The solutions of a requirement, by name: every branch of its tree (`refs/heads`), every solution record
 * (`solutions/<name>.json`) and every working folder (`<workdir>/<name>`, and the earlier `<workdir>/variants/<name>`),
 * each with its status. Only names a solution may have (`solutionNameProblem`). Read-only and never throwing; at most
 * `MAX_ROWS`.
 */
export function listSolutions(workspace: string, record: DesignRecord): SolutionRow[] {
  const root = designDir(workspace, record.id)
  const names = new Set<string>()
  const dirNames = (dir: string, files: boolean, strip = ''): string[] => {
    try {
      return readdirSync(dir, { withFileTypes: true }).filter(e => (files ? e.isFile() : e.isDirectory()))
        .map(e => (strip !== '' && e.name.endsWith(strip) ? e.name.slice(0, -strip.length) : strip === '' ? e.name : ''))
        .filter(name => solutionRule(name) === undefined)
    } catch { return [] }
  }
  for (const name of dirNames(join(root, 'refs', 'heads'), true)) names.add(name)
  for (const name of dirNames(join(root, 'solutions'), true, '.json')) names.add(name)
  if (record.workdir !== undefined) {
    const folder = join(workspace, ...record.workdir.split('/'))
    for (const name of dirNames(folder, false)) names.add(name)
    for (const name of dirNames(join(folder, VARIANTS_DIR), false)) names.add(name)
  }
  const statuses = solutionStatuses(workspace, record.id)
  return [...names].sort().slice(0, MAX_ROWS).map((name) => {
    const head = solutionHead(workspace, record.id, name)
    const dir = record.workdir === undefined ? undefined : workingCopyDir(workspace, record.workdir, name)
    const registered = mtimeIso(join(root, 'solutions', `${name}.json`))
    const at = mtimeIso(join(root, 'refs', 'heads', name)) ?? registered ?? (dir === undefined ? undefined : mtimeIso(dir))
    return {
      name, ...(head === undefined ? {} : { head }), ...(dir !== undefined && isDir(dir) ? { dir } : {}),
      ...(at === undefined ? {} : { updated_at: at }), status: statuses.get(name) ?? 'active',
      ...(registered === undefined ? {} : { registered: true as const }),
    }
  })
}

/**
 * The solution a conversation continues when it names none, in this order:
 *
 * 1. `last`: the solution this conversation last worked on in the requirement, when it still exists;
 * 2. the solution marked `chosen`;
 * 3. the most recently changed solution that is not `abandoned`: of those that have nodes, else of those that are
 *    registered (a solution record, nothing committed yet), else of those that are only a working folder (the first
 *    solution `s1`, or the baseline `main` of a requirement made before solutions, before any other);
 * 4. every solution abandoned: the branch HEAD names, else the most recently changed one;
 * 5. a requirement without any: `FIRST_SOLUTION`.
 *
 * HEAD is only the last resort: under the Host every command carries its solution, so the Kit writes HEAD once, at the
 * tree's first commit, and it stays on the first solution whatever happens to that solution later.
 * @param rows - the requirement's solutions when the caller has them (default: {@link listSolutions}).
 */
export function defaultSolution(workspace: string, record: DesignRecord, last?: string,
                                rows: readonly SolutionRow[] = listSolutions(workspace, record)): string {
  if (last !== undefined && rows.some(r => r.name === last)) return last
  const chosen = rows.find(r => r.status === 'chosen')
  if (chosen !== undefined) return chosen.name
  const newest = (list: readonly SolutionRow[]): string | undefined =>
    [...list].sort((x, y) => (y.updated_at ?? '').localeCompare(x.updated_at ?? '') || x.name.localeCompare(y.name))[0]?.name
  const open = rows.filter(r => r.status !== 'abandoned')
  const known = newest(open.filter(r => r.head !== undefined)) ?? newest(open.filter(r => r.registered === true))
  if (known !== undefined) return known
  for (const name of [FIRST_SOLUTION, BASELINE_DIR]) if (open.some(r => r.name === name)) return name
  const folder = newest(open)
  if (folder !== undefined) return folder
  const head = headOf(workspace, record.id)
  if (head?.branch !== undefined && head.node !== undefined && rows.some(r => r.name === head.branch)) return head.branch
  return newest(rows) ?? FIRST_SOLUTION
}

/** HEAD of a requirement's tree (or of the workspace-wide tree for `legacy`), read from its ref files. */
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

/** When a requirement last changed: its registration, its tree journal or its team journal, whichever is newest. */
export function updatedAt(workspace: string, record: DesignRecord): string {
  const dir = designDir(workspace, record.id)
  const times = [record.updated_at, mtimeIso(join(dir, 'events.jsonl')), mtimeIso(join(dir, 'team', 'journal.jsonl'))]
  return times.filter((t): t is string => t !== undefined).sort().at(-1) ?? record.updated_at
}

/**
 * The requirements a query names. One id or exact name wins; otherwise every requirement whose name and statement
 * together contain every word of the query. One result is a reliable match; several are ambiguous.
 */
export function matchDesigns(records: readonly DesignRecord[], query: string): DesignRecord[] {
  const q = key(query)
  if (q === '') return []
  const byId = records.filter(r => r.id === query.trim())
  if (byId.length > 0) return byId
  const byTitle = records.filter(r => key(nameOf(r)) === q)
  if (byTitle.length > 0) return byTitle
  const words = q.split(/[\s,，;；:：/|、]+/).filter(w => w !== '')
  return records.filter((r) => {
    const hay = key(`${nameOf(r)} ${r.spec} ${statementOf(r)}`)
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
  const workdir = freeWorkdir(workspace, nameOf(record), id)
  writeJsonAtomic(file, { ...raw, workdir })
  return workdir
}

/**
 * The absolute working folder of a solution: `<workspace>/<workdir>/<solution>`. A folder made before solutions is
 * still used where it is: `<workdir>/variants/<solution>` when that folder exists, and `<workdir>/main` for a binding
 * that names no solution (the baseline, the solution `main`).
 */
export function workingCopyDir(workspace: string, workdir: string, solution?: string): string {
  if (solution !== undefined && solution !== '') {
    const earlier = join(workspace, ...workingCopyRel(workdir, solution).split('/'))
    if (isDir(earlier)) return earlier
  }
  return join(workspace, ...solutionRel(workdir, solution).split('/'))
}

/** The link type of a managed workspace link: a junction on Windows (no privilege needed), a directory symlink elsewhere. */
export function linkType(platform: NodeJS.Platform): 'dir' | 'junction' {
  return platform === 'win32' ? 'junction' : 'dir'
}

/** Creates a link (`fs.symlinkSync`'s signature; injectable in tests). */
export type LinkMaker = (target: string, path: string, type: 'dir' | 'junction') => void

/**
 * Whether `path` is a managed link that another place of the workspace left behind (the workspace was moved, or copied
 * with its links): it leads nowhere, or to the managed folder of that place, whose scripts refuse to work here.
 */
function staleLink(path: string, target: string): boolean {
  try { if (!lstatSync(path).isSymbolicLink()) return false } catch { return false }
  let real: string
  try { real = realpathSync.native(path) } catch { return true }
  return basename(real) === basename(target) && real !== realpathSync.native(target)
    && isFile(join(dirname(real), 'scripts', '_common.py'))
}

/**
 * Link the workspace's managed `scripts/` (when `scripts/_common.py` exists) and `schemas/` (a folder) into a working
 * folder, where nothing has that name yet. Never copied; only a stale managed link is replaced. A link that cannot be
 * made is reported to `warn` and skipped (the folder works without it).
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
    if (!present) continue
    try {
      if (staleLink(path, join(workspace, name))) unlinkSync(path)
      if (occupied(path)) continue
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
    const done = await (options.run ?? boundedProcess(options.timeoutMs ?? SEED_TIMEOUT_MS))(python.file, args, { cwd: request.workspace, env: childEnv })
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
 * The first contents of a working folder that does not exist yet.
 *
 * A binding that names a solution: the node it started from (`base`, required: a failure refuses the binding); else
 * the solution's own newest node (a solution that already has nodes but no folder here, best effort); else, for the
 * first solution of a derived requirement (nothing committed yet), the source node (else the newest node of the
 * source's current solution, `defaultSolution`), or a copy of the source's working folder; else empty (a solution that
 * starts from the requirement).
 *
 * A binding made before solutions (no solution named, the baseline `main`): a derived requirement as above; a
 * requirement adopted from the unscoped records, or a new one: empty; a baseline registered before working folders
 * existed whose tree has nodes: its HEAD node, best effort.
 */
export function seedPlan(binding: DesignBinding, record: DesignRecord): SeedPlan {
  const workspace = binding.workspace
  const source = record.source
  const derived = (): SeedPlan | undefined => {
    if (source === null || !('design' in source)) return undefined
    const sourceRecord = readDesign(workspace, source.design)
    const from = sourceRecord === undefined ? undefined : defaultSolution(workspace, sourceRecord)
    const node = source.node ?? (from === undefined ? undefined : solutionHead(workspace, source.design, from))
      ?? headOf(workspace, source.design)?.node
    if (node !== undefined && NODE_ID_PATTERN.test(node)) return { kind: 'node', design: source.design, node, required: true }
    const folder = sourceRecord?.workdir === undefined ? undefined : workingCopyDir(workspace, sourceRecord.workdir, from)
    const baseline = folder !== undefined && isDir(folder) ? folder
      : sourceRecord?.workdir === undefined ? undefined : workingCopyDir(workspace, sourceRecord.workdir)
    return baseline !== undefined && isDir(baseline) ? { kind: 'copy', from: baseline } : { kind: 'empty' }
  }
  if (binding.variant !== undefined && binding.variant !== '') {
    if (binding.base !== undefined && NODE_ID_PATTERN.test(binding.base)) {
      return { kind: 'node', design: binding.design, node: binding.base, required: true }
    }
    const own = solutionHead(workspace, binding.design, binding.variant)
    if (own !== undefined) return { kind: 'node', design: binding.design, node: own, required: false }
    // Nothing committed in this requirement yet: its first solution starts from what it was derived from.
    return listSolutions(workspace, record).some(row => row.head !== undefined) ? { kind: 'empty' } : derived() ?? { kind: 'empty' }
  }
  const fromSource = derived()
  if (fromSource !== undefined) return fromSource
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
  /** The first contents, when the caller decides them (default: {@link seedPlan}). */
  readonly plan?: SeedPlan | undefined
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
  const plan = options.plan ?? seedPlan(binding, record)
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
        const why = `could not start this working folder from node ${plan.node} of ${plan.design}: ${result.message}`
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

/**
 * Tools that run one program without a shell, with an array `command` (a managed run's `numerical_job`). It gets the file
 * sandbox of the agent's shell, but what it writes cannot be told beforehand, so every call counts as a write.
 */
export const PROGRAM_TOOLS: ReadonlySet<string> = new Set(['numerical_job'])

/** The command text of a shell or program call. */
function commandText(tool: string, args: unknown): string | undefined {
  const command = (args as { command?: unknown } | null)?.command
  return typeof command === 'string' ? command : PROGRAM_TOOLS.has(tool) && Array.isArray(command) ? command.map(String).join(' ') : undefined
}

/** Whether a call runs in a folder like a shell call (`SHELL_TOOLS`, `PROGRAM_TOOLS`, or any other tool with a string
 *  `command` that is not a file tool). */
export function isShellCall(tool: string, args: unknown): boolean {
  if (SHELL_TOOLS.has(tool) || PROGRAM_TOOLS.has(tool)) return true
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

/** How a text names a binding's requirement and solution: `requirement d-... ("name"), solution s1`. */
function boundText(binding: DesignBinding, title: string | undefined): string {
  return `requirement ${binding.design}${title === undefined ? '' : ` (${JSON.stringify(title)})`}, solution ${solutionOf(binding)}`
}

/** The denial text of a call outside the working folder. */
export function scopeMessage(binding: DesignBinding, title: string | undefined, why: string, registered = false): string {
  const lead = registered
    ? `This conversation had no requirement yet, so the runtime registered ${boundText(binding, title)} for this write and bound the conversation to it; this call did not run. `
    : `This conversation works on ${boundText(binding, title)}. `
  return `${lead}Its working folder is ${binding.dir}: ${why}. Shell commands without a workdir and relative file paths `
    + `run in that folder: leave the workdir out (or keep it inside ${JSON.stringify(binding.dir)}) and write files only `
    + `inside the folder. The workspace ${binding.workspace} stays readable by absolute path.`
}

/** The denial text of a conversation whose solution another conversation took over. */
export function takenOverMessage(binding: DesignBinding, by: TakeOver): string {
  const solution = solutionOf(binding)
  return `Another conversation (${by.root}${by.elsewhere === true ? ', in another OS Optics with a data folder of its own' : ''}) took over solution ${solution} of requirement ${binding.design} `
    + `(${binding.dir ?? 'its working folder'}) at ${by.bound_at}, after this conversation bound it. One solution has one `
    + 'writer at a time: this conversation may still read it, but runs no command and writes no file there. To go on, '
    + `start a solution of this conversation's own from the same node: \`${REQUIREMENT_TOOL}\` {"action":"solution","from":"current"} `
    + '(the runtime names it), then run this call again. Only when the user asks to take solution '
    + `${solution} itself back from the other conversation: \`${REQUIREMENT_TOOL}\` {"action":"solution","solution":${JSON.stringify(solution)}}.`
}

/**
 * The denial text of a Session bound to a solution whose name cannot be used (a binding made before the name rule,
 * `solutionNameProblem`: the Kit refuses the name, and on Windows a device name's folder cannot be entered), or
 * undefined when the name is fine. It names the call that leaves it.
 */
export function unusableSolutionMessage(binding: DesignBinding): string | undefined {
  const name = solutionOf(binding)
  const rule = solutionRule(name)
  if (rule === undefined) return undefined
  return `This conversation is bound to solution ${JSON.stringify(name)} of requirement ${binding.design}, and that name cannot be used `
    + `(${rule}): no Kit command works there. Nothing ran and no file was changed. Move this conversation to a solution with a valid name: `
    + `\`${REQUIREMENT_TOOL}\` {"action":"solution","from":"current"} (the runtime names it and copies this solution's files); if that is `
    + `refused, \`${REQUIREMENT_TOOL}\` {"action":"solution","from":"requirement"} starts an empty one. Then run this call again.`
}

/** The conversation that took a solution over, and when. */
export interface TakeOver { readonly root: string; readonly session: string; readonly bound_at: string
  /** It belongs to another OS Optics (another data folder) that works in the same project folder. */
  readonly elsewhere?: true }

/** The same solution of the same requirement (a binding without a solution is the baseline `main`). */
const sameCopy = (a: DesignBinding, b: DesignBinding): boolean =>
  a.workspace === b.workspace && a.design === b.design && solutionOf(a) === solutionOf(b)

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

/** The runtime's file-sandbox modes (`dsh-sandbox`'s `SandboxMode`). */
export type SandboxMode = 'read-only' | 'workspace-write' | 'danger-full-access'
const SANDBOX_MODES: ReadonlySet<string> = new Set(['read-only', 'workspace-write', 'danger-full-access'])
const isSandboxMode = (value: unknown): value is SandboxMode => typeof value === 'string' && SANDBOX_MODES.has(value)

/**
 * A Session the plugin switched to `read-only` because its conversation has not chosen a requirement (in a workspace
 * that has requirements): its conversation (`root`) and the override it had before (`null`: none), which a binding
 * restores. Kept with the bindings file, so a restart restores it at the Session's next call.
 */
export interface SandboxHold {
  readonly root: string
  readonly before: SandboxMode | null
}

/**
 * A conversation (by its lead's Session id) that has no requirement and was refused a write until the lead chooses.
 * `refusals` and `mode` are kept with the bindings file, so after a restart the workbench still offers the choice and
 * the last resort comes when it would have; both go once the conversation is bound.
 */
export interface PendingChoice {
  /** The separate steps of the lead that were refused (0: only a helper was). */
  readonly refusals: number
  /** The design mode of the last refusal: the count is per mode, so a change of mode starts it again and the lead
   *  reads the text of the mode in force before the last resort comes. */
  readonly mode?: DesignMode | undefined
  /** This process only: the last refused step (every write of that step gets the same refusal). */
  readonly step?: number | undefined
  /** This process only: the choice sent to the lead when a helper was refused (once; after a restart, once more). */
  readonly notice?: unknown
}

/** Whether two bindings name the same requirement (same workspace and id; the solution may differ). */
function sameDesign(a: DesignBinding, b: DesignBinding): boolean {
  return a.workspace === b.workspace && a.design === b.design
}

export function isBinding(value: unknown): value is DesignBinding {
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
  return `The runtime could not prepare a working folder for this write: ${cause}. ${todo}; nothing ran and no file `
    + 'was changed.'
}

/** Whether neither a bound requirement nor its working folder is in its workspace: the project folder was moved, renamed
 *  or deleted, its drive is away, or another folder is in its place (the runtime makes a missing one again, empty). */
export function requirementLost(binding: DesignBinding): boolean {
  return !(binding.dir && isDir(binding.dir)) && !isDir(designDir(binding.workspace, binding.design))
}

/** Whether a workspace lost its requirements: conversations are bound in it, and it is gone or holds none. */
export function workspaceLost(store: DesignBindings, workspace: string): boolean {
  if (isDir(join(workspace, DESIGN_STORE_DIR, DESIGNS_DIR))) return false
  for (const [, bound] of store.entries()) if (samePlace(bound.workspace, workspace, process.platform === 'win32') && requirementLost(bound)) return true
  return false
}

/** The denial text of a call whose requirement is lost ({@link requirementLost}). */
export function lostMessage(binding: DesignBinding): string {
  return `The work of this conversation is not at ${binding.workspace}: that folder is missing, or it does not hold requirement ${binding.design}. `
    + 'The project folder was moved, renamed, deleted or replaced (by an older copy, for example), or its drive is not connected. Nothing ran and no file was changed. '
    + 'Do not make the folder or start the work again there: a new copy would be in the way of the real one. Tell the user: this conversation goes on '
    + 'once the folder is back in its place (an empty folder that is there now can be removed) or its drive is connected; if the folder has a new place, add it there as a '
    + 'workspace and continue the requirement in a new conversation.'
}

/** What a requirement that the Host registers is called and says. */
export interface RequirementFields { readonly name: string; readonly statement: string }
type DesignRegistrar = (agent: AgentRef, fields?: RequirementFields) => Promise<DesignBinding | undefined>

/**
 * `<workspace>/.os-optics/run/writers/<design>/<solution>.json`: the Session that bound a solution last. A second OS
 * Optics (another data folder) in one project folder knows the other's conversations only by it. The `run` folder holds
 * this machine's state: no import, copy or commit takes it along.
 */
const writerFile = (binding: DesignBinding): string =>
  join(binding.workspace, DESIGN_STORE_DIR, 'run', 'writers', binding.design, `${solutionOf(binding)}.json`)

/** Record a Session that was bound just now as the writer of its solution, and no longer of the one it left
 *  (`before`). Best effort: a folder that cannot be written has no record. */
function recordWriter(session: string, binding: DesignBinding, before: DesignBinding | undefined): void {
  if (before !== undefined && !sameCopy(before, binding) && readWriter(before)?.session === session) {
    try { unlinkSync(writerFile(before)) } catch { /* it stays */ }
  }
  if (!isDir(designDir(binding.workspace, binding.design))) return
  try {
    const run = join(binding.workspace, DESIGN_STORE_DIR, 'run')
    mkdirSync(run, { recursive: true, mode: 0o700 }) // as the Kit makes it for its Viewer
    try { writeFileSync(join(run, '.gitignore'), '*\n', { flag: 'wx', mode: 0o600 }) } catch { /* it has one */ }
    writeJsonAtomic(writerFile(binding), { session, bound_at: binding.bound_at }, { sync: false })
  } catch { /* no record */ }
}

function readWriter(binding: DesignBinding): { session: string; bound_at: string } | undefined {
  try {
    const doc = JSON.parse(readFileSync(writerFile(binding), 'utf8')) as { session?: unknown; bound_at?: unknown } | null
    return typeof doc?.session === 'string' && typeof doc.bound_at === 'string' ? { session: doc.session, bound_at: doc.bound_at } : undefined
  } catch { return undefined }
}

/** What tells one version of a file from the next (each write replaces the file), or undefined without one. */
function fileStamp(file: string): string | undefined {
  try {
    const { ino, mtimeMs, size } = statSync(file)
    return `${ino} ${mtimeMs} ${size}`
  } catch { return undefined }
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
  /** The solution each Session last bound itself to, per requirement (`<workspace>\n<id>`), oldest first. */
  private readonly last = new Map<string, Map<string, string>>()
  private readonly preparing = new Map<string, Promise<Prepared>>()
  /** Sessions the plugin holds read-only until their conversation chooses (`SandboxHold`, by Session id). */
  private readonly holds = new Map<string, SandboxHold>()
  /** Conversations (lead Session ids) whose person changed the mode the plugin had set: it is never switched again. */
  private readonly ownMode = new Set<string>()
  /** The conversations that must choose a requirement (`PendingChoice`, by their lead's Session id). */
  private readonly choices = new Map<string, PendingChoice>()
  /** What this process recorded, by Session id. The rest is the file's: another Host on the same data folder (a
   *  headless run beside the workbench) writes it too. */
  private readonly mine = { own: new Set<string>(), holds: new Set<string>(), choices: new Set<string>() }
  /** The file as it was last read (`fileStamp`). */
  private stamp: string | undefined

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
    this.last.clear()
    this.holds.clear()
    this.ownMode.clear()
    this.choices.clear()
    for (const ids of Object.values(this.mine)) ids.clear()
    this.stamp = undefined
    this.file = options.dataDir === undefined ? undefined : join(options.dataDir, ...BINDINGS_FILE)
    this.refresh()
    return this
  }

  /** Take over what another Host wrote to the file since it was last read; what this process recorded stands. */
  private refresh(): void {
    if (this.file === undefined) return
    const stamp = fileStamp(this.file)
    if (stamp === undefined || stamp === this.stamp) return
    this.stamp = stamp
    this.load(this.file)
  }

  private load(file: string): void {
    let text: string
    try { text = readFileSync(file, 'utf8') } catch { this.stamp = undefined; return }
    let doc: unknown
    try { doc = JSON.parse(text) } catch { doc = undefined }
    const sessions = (doc as { schema?: unknown; sessions?: unknown } | undefined)
    if (sessions?.schema !== BINDINGS_SCHEMA || sessions.sessions === null || typeof sessions.sessions !== 'object') {
      // Keep what cannot be read beside the file before the next write replaces it.
      try { copyFileSync(file, `${file}.unreadable`) } catch { /* best effort */ }
      this.options.warn?.(`os-optics design binding: ${file} is not a bindings file; ${this.own.size === 0 ? 'starting empty' : 'keeping what is known'}`)
      return
    }
    for (const id of this.own.keys()) if (!this.mine.own.has(id)) { this.own.delete(id); this.last.delete(id) }
    for (const id of this.holds.keys()) if (!this.mine.holds.has(id)) this.holds.delete(id)
    for (const id of this.choices.keys()) if (!this.mine.choices.has(id)) this.choices.delete(id)
    for (const [id, binding] of Object.entries(sessions.sessions as Record<string, unknown>)) {
      if (!isBinding(binding)) continue
      if (this.mine.own.has(id)) {
        // The conversation was bound again in the other Host after this one bound it: the later binding counts.
        if (!(binding.bound_at > (this.own.get(id)?.bound_at ?? binding.bound_at))) continue
        this.mine.own.delete(id)
      }
      // A folder outside its workspace is never used: it is computed again from the registration.
      const { dir, ...rest } = binding
      this.own.set(id, dir === undefined || inside(binding.workspace, dir) ? binding : rest)
    }
    // The solutions each conversation last worked on (absent in a file written before this was kept: what it is bound
    // to now is the only one known).
    const last = (doc as { last?: unknown }).last
    for (const [id, rows] of Object.entries(last !== null && typeof last === 'object' && !Array.isArray(last) ? last as Record<string, unknown> : {})) {
      if (this.mine.own.has(id)) continue
      for (const row of Array.isArray(rows) ? rows as { workspace?: unknown; design?: unknown; solution?: unknown }[] : []) {
        if (row !== null && typeof row === 'object' && typeof row.workspace === 'string' && typeof row.design === 'string' && typeof row.solution === 'string') {
          this.remember(id, { workspace: row.workspace, design: row.design, variant: row.solution })
        }
      }
    }
    for (const [id, binding] of this.own) if (!this.mine.own.has(id) && binding.origin !== 'inherited') this.remember(id, binding)
    // The Sessions held read-only and the conversations whose person chose their own mode (absent in earlier files).
    const sandbox = (doc as { sandbox?: { holds?: unknown; own_mode?: unknown } }).sandbox
    const holds = sandbox?.holds
    for (const [id, hold] of Object.entries(holds !== null && typeof holds === 'object' && !Array.isArray(holds) ? holds as Record<string, unknown> : {})) {
      if (this.mine.holds.has(id)) continue
      const row = hold as { root?: unknown; before?: unknown } | null
      if (row !== null && typeof row === 'object' && typeof row.root === 'string' && (row.before === null || isSandboxMode(row.before))) {
        this.holds.set(id, { root: row.root, before: row.before })
      }
    }
    for (const root of Array.isArray(sandbox?.own_mode) ? sandbox.own_mode : []) if (typeof root === 'string') this.ownMode.add(root)
    // The choices still pending (absent in earlier files).
    const choices = (doc as { choices?: unknown }).choices
    for (const [root, value] of Object.entries(choices !== null && typeof choices === 'object' && !Array.isArray(choices) ? choices as Record<string, unknown> : {})) {
      if (this.mine.choices.has(root)) continue
      const row = value as { refusals?: unknown; mode?: unknown } | null
      if (row === null || typeof row !== 'object' || !Number.isSafeInteger(row.refusals) || (row.refusals as number) < 0 || this.own.has(root)) continue
      const mode = row.mode === 'autonomous' || row.mode === 'user-directed' ? row.mode : undefined
      this.choices.set(root, { refusals: row.refusals as number, ...(mode === undefined ? {} : { mode }) })
    }
  }

  /** The choice a conversation has pending, if any. */
  choiceOf(root: string): PendingChoice | undefined { return this.choices.get(root) }

  /** Record a conversation's pending choice (its count and mode persisted). */
  noteChoice(root: string, choice: PendingChoice): void {
    const before = this.choices.get(root)
    this.choices.set(root, choice)
    this.mine.choices.add(root)
    if (before?.refusals !== choice.refusals || before.mode !== choice.mode) this.save()
  }

  /** Forget a conversation's pending choice (it is made); persisted. */
  settleChoice(root: string): void {
    if (!this.choices.delete(root)) return
    this.mine.choices.add(root)
    this.save()
  }

  /** The plugin's read-only hold of a Session, if it has one. */
  holdOf(sessionId: string): SandboxHold | undefined { return this.holds.get(sessionId) }

  /** Every hold (Session id, hold). */
  heldSessions(): [string, SandboxHold][] { return [...this.holds] }

  /** Record that the plugin switched a Session to read-only (persisted). */
  hold(sessionId: string, hold: SandboxHold): void {
    this.holds.set(sessionId, hold)
    this.mine.holds.add(sessionId)
    this.save()
  }

  /** Forget a Session's hold (restored, or its mode changed by the person); persisted. */
  release(sessionId: string): void {
    if (!this.holds.delete(sessionId)) return
    this.mine.holds.add(sessionId)
    this.save()
  }

  /** Whether the person chose this conversation's mode over the plugin's read-only (it is not switched again). */
  ownModeOf(root: string): boolean { return this.ownMode.has(root) }

  /** Record that the person chose this conversation's mode (persisted). */
  keepOwnMode(root: string): void {
    if (this.ownMode.has(root)) return
    this.ownMode.add(root)
    this.save()
  }

  /** Note the solution a Session bound itself to (the newest per requirement; at most `MAX_LAST_SOLUTIONS` each). */
  private remember(sessionId: string, binding: Pick<DesignBinding, 'workspace' | 'design' | 'variant'>): void {
    const rows = this.last.get(sessionId) ?? new Map<string, string>()
    const slot = `${binding.workspace}\n${binding.design}`
    rows.delete(slot)
    rows.set(slot, solutionOf(binding))
    while (rows.size > MAX_LAST_SOLUTIONS) rows.delete(rows.keys().next().value!)
    this.last.set(sessionId, rows)
  }

  /**
   * The solution of requirement `design` a Session last bound itself to (by `continue`, `new`, `solution`, `derive`,
   * the first write or the workbench; never a binding it only inherited), or undefined. Kept with the bindings file.
   */
  lastSolution(sessionId: string, workspace: string, design: string): string | undefined {
    return this.last.get(sessionId)?.get(`${workspace}\n${design}`)
  }

  private save(): void {
    if (this.file === undefined) return
    this.refresh()
    try {
      const last = Object.fromEntries([...this.last].map(([id, rows]) => [id, [...rows].map(([slot, solution]) => {
        const [workspace = '', design = ''] = slot.split('\n')
        return { workspace, design, solution }
      })]))
      const sandbox = this.holds.size === 0 && this.ownMode.size === 0 ? {}
        : { sandbox: { holds: Object.fromEntries(this.holds), own_mode: [...this.ownMode] } }
      const choices = this.choices.size === 0 ? {}
        : { choices: Object.fromEntries([...this.choices].map(([root, { refusals, mode }]) => [root, { refusals, ...(mode === undefined ? {} : { mode }) }])) }
      writeJsonAtomic(this.file, { schema: BINDINGS_SCHEMA, v: 1, sessions: Object.fromEntries(this.own), last, ...sandbox, ...choices })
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
      this.mine.own.add(id)
      this.save()
    }
    this.checked.set(id, filled)
    return filled
  }

  /**
   * Make sure a binding's working folder exists (created and seeded once; concurrent calls share one attempt).
   * @param strict - a required seeding that fails throws instead of starting the folder empty.
   */
  async prepare(binding: DesignBinding, options: { strict?: boolean; record?: DesignRecord; seed?: DesignSeeder | undefined
    plan?: SeedPlan | undefined } = {}): Promise<Prepared> {
    const dir = binding.dir
    if (dir === undefined || dir === '') return { created: false }
    const pending = this.preparing.get(dir)
    if (pending !== undefined) return pending
    const record = options.record ?? readDesign(binding.workspace, binding.design)
    if (record === undefined) return { created: false }
    const attempt = prepareWorkingCopy(binding, record, {
      seed: options.seed ?? this.copies.seed, platform: this.copies.platform, link: this.copies.link, strict: options.strict === true,
      plan: options.plan, warn: message => this.options.warn?.(`os-optics design binding: ${message}`),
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
   * it. Same-conversation helpers never take over their lead. Derived from the stored bindings, and for a conversation
   * of another OS Optics (another data folder) in this project from the solution's `writerFile`.
   */
  async takenOver(sessionId: string): Promise<TakeOver | undefined> {
    this.refresh()
    const mine = this.bindingFor(sessionId)
    if (mine === undefined) return undefined
    const candidates = [...this.own].filter(([id, other]) => id !== sessionId && (other.origin === 'user' || other.origin === 'agent')
      && sameCopy(other, mine) && other.bound_at > mine.bound_at)
    const writer = readWriter(mine)
    let latest: TakeOver | undefined = writer === undefined || this.own.has(writer.session) || this.last.has(writer.session) || writer.bound_at <= mine.bound_at
      ? undefined : { root: writer.session, session: writer.session, bound_at: writer.bound_at, elsewhere: true }
    const root = this.rootOf(sessionId)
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

  /** The Session a Session was made from (a helper's parent, a rewind or side child's source), when known. */
  sourceOf(id: string): string | undefined {
    const parent = this.parentOf(id)
    if (parent !== undefined) return parent
    let header: HeaderLike | undefined
    try { header = this.options.header?.(id) } catch { header = undefined }
    const source = header?.parentSession
    return typeof source === 'string' && source !== '' && source !== id ? source : undefined
  }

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
   * A rewind child takes a copy of its source's binding, a side child the source's requirement and solution as a new
   * entry point (inherited: it never takes the solution over until its own explicit `continue` or `solution`).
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
        : { workspace: source.workspace, design: source.design, ...(source.variant === undefined ? {} : { variant: source.variant }),
            origin: 'inherited', bound_at: new Date().toISOString() }
      this.bind(id, copy)
    }
  }

  private registrar: DesignRegistrar | undefined

  /** How {@link ensureDesign} registers a design (set by `installDesignBinding`). */
  useRegistrar(registrar: DesignRegistrar | undefined): void { this.registrar = registrar }

  /**
   * The agent's binding, registering a new design for its conversation first when it has none: for design work the
   * Host itself starts on a conversation's behalf (a host-started review), exactly as the gate does before an
   * agent's first design write. Without the Host wiring (unit tests): `ensureBinding`.
   * @param fields - the name and statement of a new design (default: from the conversation's first message).
   */
  async ensureDesign(agent: AgentRef, fields?: RequirementFields): Promise<DesignBinding | undefined> {
    const bound = await this.ensureBinding(agent)
    if (bound !== undefined || this.registrar === undefined) return bound
    return this.registrar(agent, fields)
  }

  /** Record a Session's own binding (persisted). */
  bind(sessionId: string, binding: DesignBinding): void {
    this.refresh()
    this.own.set(sessionId, binding)
    this.mine.own.add(sessionId)
    this.mine.choices.add(sessionId) // settled by the caller, which still asks what was pending
    if (binding.origin !== 'inherited') this.remember(sessionId, binding)
    // Helpers below it that hold a variant of another design are stale now: they follow this binding again.
    for (const [id, own] of [...this.own]) {
      if (id !== sessionId && !sameDesign(own, binding) && this.descendsFrom(id, sessionId)) {
        this.own.delete(id)
        this.mine.own.add(id)
      }
    }
    this.resolved.add(sessionId)
    this.save()
  }

  /** Every Session with a binding of its own. */
  entries(): IterableIterator<[string, DesignBinding]> {
    this.refresh()
    return this.own.entries()
  }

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
  'measure-object', 'select-object', 'where-object', 'sort-object', 'convertfrom-json', 'convertto-json', 'get-filehash',
  'out-string'])
/** `os-optics-lens` commands: they print, and have no option that writes a file (`project` and `index` do). */
const LENS_LOOKUPS: ReadonlySet<string> = new Set(['info', 'facets', 'fields', 'search', 'compare', 'inspect', 'help'])
/**
 * A PowerShell assignment of a plain value to a variable of the session (the masked segment): a quoted string, a number,
 * `$true`, `$false` or `$null`. Not `$env:X` (the programs after it read that) and nothing that runs a command.
 */
const PLAIN_ASSIGNMENT = /^\s*\$\w+\s*=\s*(?:'_*'|"_*"|-?\d+(?:\.\d+)?|\$true|\$false|\$null)\s*$/i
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

/**
 * One shell word as the shell builds it: adjacent quoted and unquoted pieces glued into one word (`"p"';w x'` is the one
 * word `p;w x`), quotes removed, and outside PowerShell backslash escapes resolved (a backslash-newline removed).
 * `glued`: a quoted piece touches another piece (`"p"';w x'`, `-F','`, `$'...'`); `quoteFirst`: the word starts with a
 * quoted piece and goes on after it (where PowerShell may pass two arguments, `'-de'lete`); `expands`: a `$` outside
 * single quotes (a variable, `$_`, `${...}`, `$'...'`), whose value the classifier cannot see.
 */
interface ShellWord { text: string; glued: boolean; quoteFirst: boolean; expands: boolean }

/** The shell words of one segment (separators already split off): bash rules, or PowerShell's with `pwsh`. */
function shellWords(text: string, pwsh: boolean): ShellWord[] {
  const out: ShellWord[] = []
  let word = ''
  let active = false
  let quoted = false
  let firstQuoted = false
  let pieces = 0
  let plain = false
  let expands = false
  const end = (): void => {
    if (active) out.push({ text: word, glued: quoted && pieces > 1, quoteFirst: firstQuoted && pieces > 1, expands })
    word = ''; active = false; quoted = false; firstQuoted = false; pieces = 0; plain = false; expands = false
  }
  // A `$` the shell expands: one that starts a name, a digit, a special parameter, `${`, `$(` (bash and PowerShell
  // alike, `$_` and `$^` included), or, outside quotes, bash's `$'...'` / `$"..."`. A `$` before a closing quote, a
  // `/`, a `)` or the end of the word is a plain character (`rg "error$"`, `sed -n "/x$/p"`).
  const dollar = (i: number, inQuotes = false): boolean => {
    if (text[i] !== '$' || i + 1 >= text.length) return false
    const n = text[i + 1]!
    return /[A-Za-z0-9_{(@*#?!$^-]/.test(n) || (!inQuotes && !pwsh && (n === '\'' || n === '"'))
  }
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!
    if (c === ' ' || c === '\t' || c === '\n' || c === '\r') { end(); continue }
    if (c === '\'' || c === '"') {
      if (pieces === 0) firstQuoted = true
      active = true; quoted = true; pieces++; plain = false
      for (i++; i < text.length; i++) {
        const d = text[i]!
        if (d === c) {
          if (pwsh && text[i + 1] === c) { word += c; i++; continue } // PowerShell: a doubled quote is one quote
          break
        }
        if (c === '"' && dollar(i, true)) expands = true
        if (c === '"' && d === '\\' && !pwsh && i + 1 < text.length && '$`"\\\n'.includes(text[i + 1]!)) {
          i++
          if (text[i] !== '\n') word += text[i]
          continue
        }
        word += d
      }
      continue
    }
    if (c === '\\' && !pwsh && i + 1 < text.length) {
      i++
      if (text[i] === '\n') continue // a line continuation: nothing
      if (!plain) { pieces++; plain = true }
      active = true
      word += text[i]
      continue
    }
    if (!plain) { pieces++; plain = true }
    active = true
    if (dollar(i)) expands = true
    word += c
  }
  end()
  return out
}

/**
 * The command line with the text of every quoted string (and, outside PowerShell, every backslash-escaped character)
 * replaced by `_`, and every comment (`#` at the start of a word, up to the end of the line) by spaces, the same
 * length: what is left is what the shell itself reads as separators, redirections and blocks. Undefined when a quote
 * is not closed (the line is then no lookup).
 */
function unquoted(command: string, pwsh: boolean): string | undefined {
  let out = ''
  let quote: '"' | '\'' | undefined
  for (let i = 0; i < command.length; i++) {
    const c = command[i]!
    if (quote === undefined) {
      if (c === '\\' && !pwsh && i + 1 < command.length) { out += '__'; i++; continue }
      // A comment: `#` at the start of a word (after an unescaped blank or `;`, `|`, `&`; an escaped one is `_` here).
      if (c === '#' && (out === '' || /[\s;|&]/.test(out.at(-1)!))) {
        while (i < command.length && command[i] !== '\n' && command[i] !== '\r') { out += ' '; i++ }
        i--
        continue
      }
      if (c === '"' || c === '\'') quote = c
      out += c
      continue
    }
    if (c === quote) { quote = undefined; out += c; continue }
    // Bash: a backslash escapes the next character inside double quotes (PowerShell's escape, the backtick, is refused).
    if (c === '\\' && quote === '"' && !pwsh && i + 1 < command.length) { out += '__'; i++; continue }
    out += '_'
  }
  return quote === undefined ? out : undefined
}

/** Shell words without input redirections (`< file`, `<file`, `<<< text`): what a program reads, not what it is given. */
function withoutInput(args: readonly string[]): string[] {
  const out: string[] = []
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!
    if (/^<+$/.test(arg)) { i++; continue }
    if (arg.startsWith('<')) continue
    out.push(arg)
  }
  return out
}

/** A `sed` script that only prints: commands p, P, =, l, q, Q, d, n, N and s///[gpiImM0-9] (no w, W, e, r, R, {}). */
function printingSedScript(script: string): boolean {
  let i = 0
  const n = script.length
  const regex = (delimiter: string): boolean => {
    // At the opening delimiter: skip to the closing one (backslash escapes), true when found.
    for (i++; i < n; i++) {
      if (script[i] === '\\') { i++; continue }
      if (script[i] === '\n') return false
      if (script[i] === delimiter) { i++; return true }
    }
    return false
  }
  const address = (): boolean => {
    if (/\d/.test(script[i] ?? '')) {
      while (/\d/.test(script[i] ?? '')) i++
      if (script[i] === '~') { i++; while (/\d/.test(script[i] ?? '')) i++ }
      return true
    }
    if (script[i] === '$') { i++; return true }
    if (script[i] === '/') {
      if (!regex('/')) return false
      while (script[i] === 'I' || script[i] === 'M') i++
      return true
    }
    return true // no address
  }
  while (i < n) {
    while (i < n && /[\s;]/.test(script[i]!)) i++
    if (i >= n) break
    if (!address()) return false
    if (script[i] === ',') {
      i++
      if (script[i] === '+' || script[i] === '~') { i++; if (!/\d/.test(script[i] ?? '')) return false; while (/\d/.test(script[i] ?? '')) i++ }
      else if (!address()) return false
    }
    while (script[i] === ' ' || script[i] === '\t') i++
    if (script[i] === '!') { i++; while (script[i] === ' ' || script[i] === '\t') i++ }
    const command = script[i]
    i++
    if (command === undefined) return false
    if (command === 's') {
      const delimiter = script[i]
      if (delimiter === undefined || /[\w\s\\]/.test(delimiter)) return false
      if (!regex(delimiter)) return false
      i-- // the closing delimiter of the pattern opens the replacement
      if (!regex(delimiter)) return false
      while (i < n && /[gpiImM0-9]/.test(script[i]!)) i++
    } else if (command === 'q' || command === 'Q') {
      while (/\d/.test(script[i] ?? '')) i++
    } else if (!'pP=ldnN'.includes(command)) {
      return false
    }
    while (script[i] === ' ' || script[i] === '\t') i++
    if (i < n && script[i] !== ';' && script[i] !== '\n') return false
  }
  return true
}

/** GNU/POSIX `sed` options that change nothing but how the input is read or the output printed. */
const SED_FLAGS = /^-[nErsuz]+$/
const SED_LONG: ReadonlySet<string> = new Set(['--quiet', '--silent', '--regexp-extended', '--separate', '--null-data',
  '--unbuffered', '--posix', '--sandbox', '--debug'])

/** `sed -n` that prints only: no -i/--in-place, no -f, every script printing-only (`printingSedScript`). */
function printingSed(args: readonly string[]): boolean {
  const scripts: string[] = []
  const files: string[] = []
  let quiet = false
  let options = true
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!
    if (!options || arg === '-' || !arg.startsWith('-')) { files.push(arg); continue }
    if (arg === '--') { options = false; continue }
    if (arg === '-e') { if (i + 1 >= args.length) return false; scripts.push(args[++i]!); continue }
    if (arg.startsWith('--expression=')) { scripts.push(arg.slice('--expression='.length)); continue }
    if (SED_FLAGS.test(arg)) { if (arg.includes('n')) quiet = true; continue }
    if (SED_LONG.has(arg)) { if (arg === '--quiet' || arg === '--silent') quiet = true; continue }
    return false // -i, --in-place, -f, --file, -l, and anything unknown
  }
  if (scripts.length === 0) {
    const script = files.shift()
    if (script === undefined) return false
    scripts.push(script)
  }
  return quiet && scripts.every(printingSedScript)
}

/**
 * `awk` that cannot write or run anything: options -F and -v only (no -f, -i, -l, -E or long options), and a program
 * without `>` (no output to a file, and so no comparisons with `>` either), `|` (no pipe to or from a command), `system`
 * and `@` (gawk's `@load` and `@include`).
 */
function quietAwk(args: readonly string[]): boolean {
  let i = 0
  for (; i < args.length; i++) {
    const arg = args[i]!
    if (arg === '--') { i++; break }
    if (arg === '-F' || arg === '-v') { i++; continue }
    if (/^-[Fv]./.test(arg)) continue
    if (arg.startsWith('-')) return false
    break
  }
  const program = args[i]
  return program !== undefined && !/[>|@]|system/.test(program)
}

/** `python -m json.tool` options; `--indent` takes a value. */
const JSON_TOOL_FLAGS: ReadonlySet<string> = new Set(['--sort-keys', '--no-ensure-ascii', '--json-lines', '--tab', '--no-indent', '--compact'])

/**
 * `python -m json.tool` with at most one file (a second one is the file it writes), whose name has no blank (a shell
 * that splits it would pass two).
 */
function jsonToolRead(args: readonly string[]): boolean {
  const files: string[] = []
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!
    if (arg === '--indent') { i++; continue }
    if (arg.startsWith('--indent=') || JSON_TOOL_FLAGS.has(arg)) continue
    if (arg.startsWith('-') && arg !== '-') return false
    files.push(arg)
  }
  return files.length <= 1 && files.every(file => !/\s/.test(file))
}

/**
 * Programs whose arguments decide whether they write or run something (each is checked below): a `$` expansion in
 * their words is refused, since its value (`$_` is the previous command's last word) is not on the line.
 */
const ARGUMENTS_MATTER: ReadonlySet<string> = new Set(['sed', 'awk', 'gawk', 'mawk', 'jq', 'find', 'sort', 'git', 'rg',
  'tree', 'file', 'printf'])
/** Of those, the ones whose words may not glue a quoted piece to anything (`"p"';w x'`, `-F','`, `$'...'`). */
const NO_GLUED_WORDS: ReadonlySet<string> = new Set(['sed', 'awk', 'gawk', 'mawk', 'jq', 'find'])
/**
 * A token of a PowerShell script block (the quote mask: quoted text is `_`) that only reads: a variable or a property
 * of one (`$_.Length`), an operator (`-gt`, `-like`, `-and`), a quoted string, a number (`1MB`), `!`. Anything else, a
 * bare word (a command or an alias such as `ri`), `.` or `&` (an invocation), is refused.
 */
const BLOCK_TOKEN = /^(?:!?\$\w+(?:\.\w+)*|-[a-z]+|(?:'_*')+|(?:"_*")+|\d+(?:\.\d+)?(?:kb|mb|gb|tb|pb)?|!)$/i

/** Whether a PowerShell script block (its masked and its own text) only compares values. */
function readingBlock(masked: string, body: string): boolean {
  if (/[(=]/.test(masked)) return false
  if (!masked.split(/\s+/).filter(token => token !== '').every(token => BLOCK_TOKEN.test(token))) return false
  // A cmdlet name anywhere in it, quoted ones included (`. 'Remove-Item' $_`), must be a lookup.
  return [...body.matchAll(CMDLET_NAME)].every(name => LOOKUP_CMDLETS.has(name[0].toLowerCase()) || /^format-/i.test(name[0]))
}

/** Whether one segment of a command line (no `;`, `&&`, `||`, `|`, `&` or newline inside) is a read-only lookup. */
function lookupSegment(segment: string, mask: string, pwsh: boolean, alsoKit?: (args: readonly string[]) => boolean): boolean {
  const shell = shellWords(segment, pwsh)
  const all = shell.map(word => word.text)
  if (all.length === 0) return true
  if (pwsh && PLAIN_ASSIGNMENT.test(mask)) return true
  const [first = '', ...rest] = all
  const base = first.split(/[\\/]/).at(-1) ?? first
  const lower = base.toLowerCase()
  const plain = lower.replace(/\.(?:exe|cmd|bat|ps1|com)$/, '')
  const bare = !/[\\/]/.test(first)
  // A script block (an unquoted `{...}`; a quoted `{` is text). PowerShell: only comparisons of values count as a
  // lookup (`readingBlock`); bash: a brace expansion, or a group whose first word `{` is no lookup anyway.
  for (const block of mask.matchAll(/\{([^}]*)\}?/g)) {
    const masked = block[1] ?? ''
    if (pwsh) {
      const from = block.index + 1
      if (!readingBlock(masked, segment.slice(from, from + masked.length))) return false
      continue
    }
    if (/[(=]/.test(masked)) return false
    if ([...masked.matchAll(CMDLET_NAME)].some(name => !LOOKUP_CMDLETS.has(name[0].toLowerCase()) && !/^format-/i.test(name[0]))) return false
  }
  // `<program> --help`, `-h` or `--version` (`-V` for Python) as the only argument.
  if (rest.length === 1 && (ONLY_HELP.has(rest[0]!) || (PYTHON.test(plain) && rest[0] === '-V'))) return true
  // A program whose arguments are checked: no word whose value the line does not show (a `$` expansion), none that
  // PowerShell may split in two (`'-de'lete`), and for sed, awk, jq and find no quoted piece glued to anything.
  const name = pwsh ? lower : base
  if ((ARGUMENTS_MATTER.has(name) || PYTHON.test(plain) || plain === 'os-optics-kit' || plain === 'os-optics')
      && shell.some(word => word.expands || (pwsh && word.quoteFirst) || (NO_GLUED_WORDS.has(name) && word.glued))) return false
  // The read-only verbs of the Kit and the Engine (any launcher of theirs), and `scripts/outcome.py` without `write`.
  let kit: string[] | undefined
  let engine: string[] | undefined
  if (plain === 'os-optics-kit') kit = rest
  else if (plain === 'os-optics') engine = rest
  else if (PYTHON.test(plain) && rest[0] === '-m' && rest[1] === 'os_optics_kit') kit = rest.slice(2)
  else if (PYTHON.test(plain) && rest[0] === '-m' && rest[1] === 'os_optics') engine = rest.slice(2)
  if (kit !== undefined) return !kitWrites(kit) || alsoKit?.(kit) === true
  if (engine !== undefined) return !engineWrites(engine)
  if (PYTHON.test(plain) && rest[0] !== undefined && /(?:^|[\\/])outcome\.py$/.test(rest[0])) {
    return asksForHelp(rest.slice(1)) || rest.slice(1).find(word => !word.startsWith('-')) !== 'write'
  }
  if (plain === 'os-optics-lens') return LENS_LOOKUPS.has(rest[0] ?? '')
  if (!bare) return false
  // Only with one block, which was checked above: `ForEach-Object Delete` calls a method of what it is given.
  if (pwsh && (lower === 'foreach-object' || lower === '%')) return /^\s*\S+\s*\{[^{}]*\}\s*$/.test(mask)
  if (PYTHON.test(plain) && rest[0] === '-m' && rest[1] === 'json.tool') return jsonToolRead(withoutInput(rest.slice(2)))
  if (LOOKUP_CMDLETS.has(lower) || /^format-[a-z]+$/.test(lower)) return true
  if (name === 'jq') return true
  if (name === 'sed') return printingSed(withoutInput(rest))
  if (name === 'awk' || name === 'gawk' || name === 'mawk') return quietAwk(withoutInput(rest))
  if (name === 'find') return !rest.some(arg => FIND_WRITES.test(arg))
  if (name === 'sort') return !rest.some(arg => /^-[^-]*o/.test(arg) || arg.startsWith('--output') || arg.startsWith('--compress-program'))
  // rg --pre runs a program on every file; tree -o and file -C write a file; printf -v sets a shell variable.
  if (name === 'rg') return !rest.some(arg => arg === '--pre' || arg.startsWith('--pre='))
  if (name === 'tree') return !rest.some(arg => /^-[^-]*o/.test(arg) || arg.startsWith('--output'))
  if (name === 'file') return !rest.some(arg => /^-[^-]*C/.test(arg) || arg === '--compile')
  if (name === 'printf') return !rest.some(arg => arg.startsWith('-v'))
  if (name === 'git') {
    const [sub = '', ...more] = rest
    if (GIT_LOOKUPS.has(sub)) return !more.some(arg => arg.startsWith('--output'))
    return sub === 'branch' && more.every(arg => GIT_BRANCH_LIST.has(arg))
  }
  return LOOKUP_PROGRAMS.has(name)
}

/**
 * Whether a shell command is clearly a read-only lookup: an unbound conversation runs it without a design. Conservative:
 * every segment (split on unquoted `;`, `&&`, `||`, `|`, `&` and newlines) must be a lookup (`lookupSegment`: simple
 * lookups such as ls/cat/grep/find without actions, PowerShell `Get-*`/`Select-*`/`Format-*` lookups, `git status|log|
 * diff|show|rev-parse|ls-files` and a listing `git branch`, `<program> --help|-h|--version`, the read-only Kit and Engine
 * verbs, `scripts/outcome.py` without `write`, `jq`, a printing `sed -n`, an `awk` that cannot write or run anything,
 * `python -m json.tool` with at most one file, the `os-optics-lens` searches, a PowerShell variable set to a plain value);
 * words as the shell glues them (`"p"';w x'` is one word), and for the
 * programs whose arguments are checked no `$` expansion, and for sed, awk, jq and find no glued quoted piece; a
 * PowerShell `{...}` block only comparing values (no command, alias, `.` or `&`); no unquoted output redirection (but
 * `2>&1` and `>/dev/null`, `>$null`, `>NUL`), no unquoted `(` (a PowerShell subexpression, a bash process substitution),
 * no unclosed quote (a comment is not looked at), no `$(`, no `${name=...}`, no backticks, no `Set-Content`/`Out-File`/
 * `Add-Content`/`tee`. Anything else, an unknown program included, is a write.
 * It decides only in a workspace that has no requirement yet (whether a command registers the first one); it never
 * refuses anything.
 * @param options - `pwsh`: PowerShell (program names are case-insensitive). `alsoKit`: other Kit commands that may run, by their words.
 */
export function readOnlyCommand(command: string, options: { pwsh?: boolean; alsoKit?: (args: readonly string[]) => boolean } = {}): boolean {
  const pwsh = options.pwsh === true
  if (command.includes('$(') || command.includes('`') || WRITERS.test(command)) return false
  const mask = unquoted(command, pwsh)
  if (mask === undefined) return false
  // Harmless redirections blanked, in the mask and in the text alike (the same length: positions stay).
  const cleaned = mask.replace(HARMLESS_REDIRECT, found => ' '.repeat(found.length))
  // Unquoted: an output redirection, or a subexpression / process substitution (`(...)` runs what it holds in
  // PowerShell arguments, `<(...)` in bash).
  if (cleaned.includes('>') || cleaned.includes('(')) return false
  // `${name=value}`, `${name:=value}`: an assignment inside an argument (bash; PowerShell's `${...}` names a variable).
  if (/\$\{[^}]*=/.test(command)) return false
  // The text of each segment: the command with the blanked redirections and comments blanked too.
  let text = ''
  for (let i = 0; i < command.length; i++) text += cleaned[i] === ' ' ? ' ' : command[i]
  const segments: [string, string][] = []
  let start = 0
  for (const separator of cleaned.matchAll(/&&|\|\||[;|&\n\r]/g)) {
    segments.push([text.slice(start, separator.index), cleaned.slice(start, separator.index)])
    start = separator.index + separator[0].length
  }
  segments.push([text.slice(start), cleaned.slice(start)])
  return segments.every(([segment, segmentMask]) => lookupSegment(segment, segmentMask, pwsh, options.alsoKit))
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
 * clearly read-only lookup (`readOnlyCommand`), a program call (`PROGRAM_TOOLS`), or a file tool writing inside the
 * workspace (relative paths from `cwd`). Without a workspace nothing does.
 */
export function isDesignWrite(tool: string, args: unknown, workspace: string | undefined, cwd: string | undefined): boolean {
  if (workspace === undefined) return false
  if (PROGRAM_TOOLS.has(tool)) return true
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
  // PowerShell: an assignment to `$env:NAME` or `${env:NAME}`, and any cmdlet on the `Env:` drive.
  String.raw`\$\{?env:DSH_OSO_DESIGN_\w*\}?\s*[-+*/%]?=`,
  String.raw`(?<!\$\{?)env:[\\/]?DSH_OSO_DESIGN_`,
].join('|'), 'i')

export function overridesBindingEnv(command: string): boolean { return ENV_OVERRIDE.test(command) }

/**
 * The denial words of the runtime's sandbox backends on stderr (bwrap, Landlock, Seatbelt, the Windows ACL runner),
 * in English: the runtime marks a denial only when the command also failed, and only from these.
 */
export const SANDBOX_DENIAL_WORDS: readonly string[] = Object.freeze(['read-only file system', 'permission denied', 'operation not permitted',
  'access is denied', 'access to the path'])
/**
 * Denial markers that do not depend on the system's language: the .NET exception, Python's and Windows' error numbers,
 * the POSIX error names and the Kit's own refusal code (matched as whole words, any case).
 */
export const DENIAL_MARKERS: readonly string[] = Object.freeze(['UnauthorizedAccessException', '[WinError 5]', '[Errno 13]', '[Errno 30]',
  'EACCES', 'EPERM', 'EROFS', 'WRITE_DENIED'])
/**
 * The same denials in Chinese (Windows' "access is denied", Linux's "permission denied" and "read-only file system").
 * They help only where the output really is UTF-8 (a shell in a zh_CN.UTF-8 locale, a program that writes UTF-8). A
 * read-only Windows PowerShell on a Chinese system writes its messages in the console's code page (GBK: its UTF-8
 * preamble fails there), and the runtime reads them as UTF-8, so these words arrive as U+FFFD. Detection there rests
 * on the ASCII markers above (`UnauthorizedAccessException` in the record's details) and, at exit 0, on the workspace
 * path the record's message names (`deniedPaths`).
 */
export const DENIAL_PHRASES_ZH: readonly string[] = Object.freeze(['拒绝访问', '访问被拒绝', '权限不够', '只读文件系统'])
/** The file tools' refusals by the file sandbox (and an escalation that could not be approved). */
const SANDBOX_REFUSALS: ReadonlySet<string> = new Set(['FS_SANDBOX_DENIED', 'SANDBOX_ESCALATION_REJECTED'])

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const MARKER_PATTERN = new RegExp(DENIAL_MARKERS.map(marker => `(?<![\\w])${escapeRegExp(marker)}(?![\\w])`).join('|'), 'i')

/** Whether a text names a denial: an English word, a marker or a Chinese phrase. PowerShell wraps its error records at
 *  the console width (`Unauthorized \r\n   AccessException`, `的访问\r\n被拒绝`), so wrapped lines are joined too. */
export function namesDenial(text: string): boolean {
  const spaced = text.replace(/[ \t]*\r?\n[ \t]*/g, ' ').toLowerCase()
  const joined = text.replace(/[ \t]*\r?\n[ \t]*/g, '')
  return SANDBOX_DENIAL_WORDS.some(word => spaced.includes(word)) || MARKER_PATTERN.test(text) || MARKER_PATTERN.test(joined)
    || DENIAL_PHRASES_ZH.some(phrase => joined.includes(phrase))
}

/** A stream of a shell result as text (`{text}` or a plain string). */
function streamText(stream: unknown): string {
  if (typeof stream === 'string') return stream
  const text = (stream as { text?: unknown } | null | undefined)?.text
  return typeof text === 'string' ? text : ''
}

const QUOTED_PATH = /'([^'\r\n]+)'|"([^"\r\n]+)"|“([^”\r\n]+)”|‘([^’\r\n]+)’/g
/** An absolute Windows path in a message whose quotes were lost (GBK read as UTF-8: they became U+FFFD, and so did the
 *  text around the path; the path's ASCII stays). */
const ABSOLUTE_PATH = /(?:[A-Za-z]:[\\/]|\\\\)[^\uFFFD\r\n:*?"<>|“”‘’]+/g
/** How a shell's own denial starts, after the path it names (`x: Permission denied`). */
const SHELL_DENIAL_START = /^(?:read-only file system|permission denied|operation not permitted|access is denied|只读文件系统|权限不够|拒绝访问)/i
/** The position line of a Windows PowerShell error record ends in two numbers (`At line:1 char:129`, `At C:\x.ps1:3
 *  char:1`, `所在位置 行:1 字符: 129`, also garbled); the record's source line (`+ ...`, column 0) follows it. */
const RECORD_POSITION = /\d+\D+\d+\s*$/
/** The first line of a cmdlet's error record (`Set-Content : `, `out-file : `). */
const RECORD_START = /^[A-Za-z][\w-]*(?:\.\w+)? : /
/** At most this many lines of a record's message (a long path wraps over several). */
const RECORD_MESSAGE_LINES = 8
/** `os-optics-kit ... 2>&1` in Windows PowerShell: the Kit's error line as a record's message, wrapped at the console
 *  width over at most this many lines. */
const KIT_RECORD_START = /^[A-Za-z][\w-]*(?:\.\w+)? : \{\s*"error"/
const KIT_RECORD_LINES = 60
/** The target of a record's `CategoryInfo` detail, `(<target>:<type>) [<cmdlet>]`. */
const RECORD_TARGET = /\+ CategoryInfo\s*:\s*\w+: \((.+):[A-Za-z][\w.]*\) \[[A-Za-z]+-[A-Za-z]+\]/
/** An unquoted absolute path before a colon in a record's message (`Cannot remove item C:\\x\\y: Access to the path is denied.`). */
const PATH_BEFORE_COLON = /(?:[A-Za-z]:[\\/]|\\\\)[^\uFFFD\r\n:*?"<>|“”‘’]+(?=: )/g
/** PowerShell's words around a .NET method's exception (`Exception calling "WriteAllText" with "2" argument(s): "..."`):
 *  its quotes hold the method, the number of arguments and the whole message, so only the full paths in it count. */
const NET_CALL = /\bException calling "|个参数调用“/
const QUOTED_FULL_PATH = /['"“‘]((?:[A-Za-z]:[\\/]|\\\\)[^'"”’\r\n]+)['"”’]/g
/** The detail line Node prints below an error's message and stack (`  code: 'EPERM',`). */
const NODE_CODE_LINE = /^\s+code: '(EPERM|EACCES|EROFS)',?\s*$/

/** A Windows PowerShell error record in a stderr's lines: its message (`first` up to `position`), its position line
 *  and its detail lines (source, caret, `+ CategoryInfo`, `+ FullyQualifiedErrorId`, up to `last`). */
interface ErrorRecord { readonly first: number; readonly position: number; readonly last: number }

function errorRecords(lines: readonly string[]): ErrorRecord[] {
  const records: ErrorRecord[] = []
  let floor = 0
  for (let p = 1; p + 1 < lines.length; p++) {
    if (!/^\+ /.test(lines[p + 1]!) || /^\s*\+/.test(lines[p]!) || !RECORD_POSITION.test(lines[p]!)) continue
    let first = p
    while (first > floor && p - first < RECORD_MESSAGE_LINES && lines[first - 1]!.trim() !== '' && !/^\s*\+/.test(lines[first - 1]!)) {
      first--
      if (RECORD_START.test(lines[first]!)) break
    }
    if (first === p) continue
    if (!RECORD_START.test(lines[first]!)) {
      for (let k = first; k > floor && p - k <= KIT_RECORD_LINES && lines[k]!.trim() !== ''; k--) {
        if (KIT_RECORD_START.test(lines[k - 1]!)) { first = k - 1; break }
      }
    }
    // The detail lines: `+ ...` at column 0, indented ones, and the wrapped rest of an indented one.
    let last = p + 1
    while (last + 1 < lines.length && lines[last + 1]!.trim() !== '' && /^(?:\+|\s)/.test(lines[last + 1]!)) last++
    records.push({ first, position: p, last })
    floor = last + 1
    p = last
  }
  return records
}

/** A Kit refusal line (`{"error": {"code": ..., "message": ..., "path": ...}}`, one line on stderr): the `path` it names,
 *  else its message (read as any other denial line); undefined for a line that is not one. */
function kitRefusal(line: string): { readonly path: string } | { readonly message: string } | undefined {
  const text = line.trim()
  if (!/^\{\s*"error"\s*:/.test(text) || !text.endsWith('}')) return undefined
  let error: unknown
  try { error = (JSON.parse(text) as { error?: unknown } | null)?.error } catch { return undefined }
  if (error === null || typeof error !== 'object' || typeof (error as { code?: unknown }).code !== 'string') return undefined
  const { path, message } = error as { path?: unknown; message?: unknown }
  if (typeof path === 'string' && path.trim() !== '' && path !== 'a file') return { path }
  return { message: typeof message === 'string' ? message : '' }
}

/** Whether line `at` is Node's `code: 'EPERM'` detail of an error whose first line names the same code and a path. */
function nodeCodeDetail(lines: readonly string[], at: number): boolean {
  const code = NODE_CODE_LINE.exec(lines[at]!)?.[1]
  if (code === undefined) return false
  let head = at - 1
  while (head >= 0 && /^\s+\S/.test(lines[head]!)) head--
  return head >= 0 && new RegExp(`\\b${code}: .*'[^']+'`).test(lines[head]!)
}

/** One denial of a stderr. */
interface Denial {
  /** The paths it names (none: it names no path). */
  readonly paths: readonly string[]
  /** Whether the paths came through intact (not garbled by GBK read as UTF-8, not read from unquoted text). */
  readonly intact: boolean
  /** Its message, a PowerShell record's wrapped lines joined. */
  readonly message: string
  /** What a PowerShell record's `CategoryInfo` names, when its message names no path. PowerShell shortens a target of
   *  more than 40 characters to its first 15, `...` and its last 15. */
  readonly target?: string | undefined
}

/**
 * The denials of a stderr, each with the paths it names (none: it names no path): a Windows PowerShell error record, a
 * Kit refusal (its `path`), or another denial line. Quoted paths (Python, PowerShell, Node, coreutils: `'x'`, `"x"`,
 * `“x”`) and otherwise the one a shell puts before the denial (`bash: line 1: x: Read-only file system`). Python's
 * doubled backslashes are undone.
 *
 * A Windows PowerShell error record is read as one message: PowerShell wraps it at the console width, so its quoted
 * path often starts on the next line or runs over several (`Access to the path \r\n'C:\...\des\r\nigns\...' is
 * denied.`); the message lines are joined up to the record's position line. The record names a denial in its message
 * or in its details (`UnauthorizedAccessException`), and in its message only its path: where the quotes were garbled
 * (a zh-CN console's GBK read as UTF-8), the absolute path in the message. A Kit refusal that PowerShell wrapped in a
 * record (`os-optics-kit ... 2>&1`) is read as the Kit's line.
 */
function readDenials(stderr: string): Denial[] {
  const lines = stderr.split(/\r?\n/)
  const found: Denial[] = []
  const plain = (path: string): string => (path.includes('\\\\') ? path.replace(/\\\\/g, '\\') : path)
  const unit = (message: string, paths: readonly string[], options: { intact?: boolean; target?: string | undefined } = {}): void => {
    const named: string[] = []
    for (const path of paths.map(plain)) if (path.trim() !== '' && !named.includes(path)) named.push(path)
    found.push({ message, paths: named, target: options.target,
      intact: options.intact !== false && !named.some(path => path.includes('\uFFFD')) })
  }
  const quotes = (text: string): string[] => [...text.matchAll(NET_CALL.test(text) ? QUOTED_FULL_PATH : QUOTED_PATH)].map(match => match.slice(1).find(group => group !== undefined)!)
  const inRecord = new Set<number>()
  for (const record of errorRecords(lines)) {
    for (let k = record.first; k <= record.last; k++) inRecord.add(k)
    const message = lines.slice(record.first, record.position)
    const details = lines.slice(record.position + 1, record.last + 1).join('\n')
    if (!namesDenial(message.join('\n')) && !namesDenial(details)) continue
    const joined = message.join('')
    const kit = kitRefusal(joined.replace(RECORD_START, ''))
    if (kit !== undefined) {
      unit(joined, 'path' in kit ? [kit.path] : quotes(kit.message))
      continue
    }
    const quoted = quotes(joined)
    // `Cannot remove item C:\x\y.txt: Access to the path 'y.txt' is denied.` (`-Recurse`): the quoted name is that path's.
    const whole = quoted.length !== 1 ? undefined
      : [...joined.matchAll(PATH_BEFORE_COLON)].map(match => match[0].trimEnd()).find(path => path.endsWith(`\\${quoted[0]!}`))
    if (quoted.length > 0) {
      unit(joined, whole === undefined ? quoted : [whole], { intact: whole === undefined })
      continue
    }
    const unquoted = [...joined.matchAll(joined.includes('\uFFFD') ? ABSOLUTE_PATH : PATH_BEFORE_COLON)].map(match => match[0].trimEnd())
    // A wrapped detail goes on after ` \r\n` and three spaces.
    const target = unquoted.length > 0 ? undefined : RECORD_TARGET.exec(details.replace(/ ?\n {3}(?=\S)/g, ''))?.[1]
    unit(joined, unquoted, { intact: unquoted.length === 0, target })
  }
  for (let i = 0; i < lines.length; i++) {
    if (inRecord.has(i)) continue
    let line = lines[i]!
    const next = lines[i + 1] ?? ''
    // A wrapped Chinese phrase ends on the next line: that pair is one denial line.
    if (!namesDenial(line) && !(namesDenial(`${line}\n${next}`) && !namesDenial(next))) continue
    if (nodeCodeDetail(lines, i)) continue
    const kit = kitRefusal(line)
    if (kit !== undefined && 'path' in kit) {
      unit(line, [kit.path])
      continue
    }
    if (kit !== undefined) line = kit.message
    const opens = /['"“‘]/.test(line)
    // A quoted path the console wrapped onto the next line is joined again (a console breaks at the width, no indent).
    const quoted = quotes(line).length > 0 || !opens || kit !== undefined ? quotes(line) : quotes(`${line}${next}`)
    if (quoted.length > 0) {
      unit(line, quoted)
      continue
    }
    // A quote that does not close, or a detail line of a PowerShell error record (`+ CategoryInfo : ...`): no guess.
    if (opens || /^\s*\+ /.test(line)) {
      unit(line, [])
      continue
    }
    // `<shell>: [line N: ]<path>: <denial>`: the part before the one that starts with the denial.
    const parts = line.split(': ')
    const at = parts.findIndex((part, index) => index > 0 && SHELL_DENIAL_START.test(part) && !namesDenial(parts.slice(0, index).join(': ')))
    const before = at > 0 ? parts[at - 1]!.trim() : ''
    if (before === '' || /^line \d+$/.test(before) || /^\d+$/.test(before)) {
      unit(line, [])
      continue
    }
    // `cannot create x` (dash): the path is the last word, unless the part is a path itself.
    unit(line, [/^(?:[/~.]|[A-Za-z]:[\\/]|\\\\)/.test(before) ? before : before.split(/\s+/).at(-1)!])
  }
  return found
}

/**
 * The paths each denial of a stderr names (`readDenials`).
 * @param options - `trusted`: a denial whose path did not come through intact counts as naming none: a garbled path may
 *   be cut short or point elsewhere.
 */
export function denials(stderr: string, options: { readonly trusted?: boolean } = {}): string[][] {
  return readDenials(stderr).map(({ paths, intact }) => (options.trusted === true && !intact ? [] : [...paths]))
}

/** The paths the denials of a stderr name (`denials`), each once. */
export function deniedPaths(stderr: string): string[] {
  const paths: string[] = []
  for (const path of denials(stderr).flat()) if (!paths.includes(path)) paths.push(path)
  return paths
}

/** Where a shell command ran, for telling whether what it was denied lies inside the workspace. */
export interface DenialPlace {
  readonly workspace: string
  /** The command's folder (relative paths resolve against it); default: the workspace. */
  readonly cwd?: string | undefined
  readonly platform?: NodeJS.Platform
  /** The temp folder the conversation's commands write to (`os.tmpdir()`): choosing a requirement makes it writable. */
  readonly temp?: string | undefined
  /** The command's own text: what a shortened or a garbled path is compared with. */
  readonly command?: string | undefined
}

let gbkBytes: Map<string, readonly [number, number]> | undefined
/** What a text reads like after a Chinese console wrote it in GBK and the runtime decoded the bytes as UTF-8; undefined
 *  for a text GBK cannot write. */
export function gbkReadAsUtf8(text: string): string | undefined {
  if (gbkBytes === undefined) {
    const pairs: [number, number][] = []
    for (let lead = 0x81; lead <= 0xFE; lead++) for (let trail = 0x40; trail <= 0xFE; trail++) if (trail !== 0x7F) pairs.push([lead, trail])
    const characters = new TextDecoder('gbk').decode(Uint8Array.from(pairs.flatMap(pair => [...pair, 0x0A]))).split('\n')
    gbkBytes = new Map()
    for (const [index, pair] of pairs.entries()) {
      const character = characters[index]!
      if (character.length === 1 && character !== '\uFFFD' && !gbkBytes.has(character)) gbkBytes.set(character, pair)
    }
  }
  const bytes: number[] = []
  for (const character of text) {
    if (character <= '\x7F') bytes.push(character.charCodeAt(0))
    else {
      const pair = gbkBytes.get(character)
      if (pair === undefined) return undefined
      bytes.push(...pair)
    }
  }
  return Buffer.from(bytes).toString('utf8')
}

/** How often `name` stands in a text as a whole name between separators, quotes or spaces. */
function namedTimes(text: string, name: string): number {
  return [...text.matchAll(new RegExp(`(?<![^\\s\\\\/'",;=()])${escapeRegExp(name)}(?![^\\s\\\\/'",;()])`, 'gi'))].length
}

/**
 * Whether a garbled message names a path below the workspace: it holds the workspace's path garbled the same way. Two
 * Chinese names of one length often garble alike, so this counts only when the command's text is known and names no
 * other folder that reads like one of the workspace's.
 */
function garbledInside(message: string, workspace: string, command: string | undefined): boolean {
  const garbled = gbkReadAsUtf8(workspace)
  const typed = command === undefined ? undefined : gbkReadAsUtf8(command)
  if (command === undefined || garbled === undefined || typed === undefined || !garbled.includes('\uFFFD')) return false
  if (!message.replace(/\\\\/g, '\\').toLowerCase().includes(`${garbled.replace(/[\\/]+$/, '')}\\`.toLowerCase())) return false
  return workspace.split(/[\\/]/).filter(name => /[^\x00-\x7F]/.test(name))
    .every(name => namedTimes(typed, gbkReadAsUtf8(name)!) <= namedTimes(command, name))
}

/** A command that changes its folder, after which a relative word no longer resolves against the starting folder. */
const CHANGES_FOLDER = /(?<![\w-])(?:cd|chdir|sl|pushd|popd|(?:set|push|pop)-location)(?![\w-])/i

/**
 * Whether a record's `CategoryInfo` target (`Denial.target`) lies inside the workspace: a full path itself, or the
 * shortened form of paths the command names, all of them inside. PowerShell shortens the full path, so the start and the
 * end alone would not tell the workspace from a folder beside it.
 */
function targetInside(target: string, command: string | undefined, resolved: (path: string) => string, inWorkspace: (path: string) => boolean): boolean {
  if (/^(?:[A-Za-z]:[\\/]|\\\\)/.test(target) && target.length <= 40 && !target.includes('...') && !target.includes('\uFFFD')) return inWorkspace(target)
  const mask = command === undefined ? undefined : unquoted(command, true)
  if (command === undefined || mask === undefined || CHANGES_FOLDER.test(mask)) return false
  // The separators of the command line and of a list of paths, outside quotes, become spaces.
  let text = ''
  for (let i = 0; i < command.length; i++) text += /[;|&,(){}\r\n]/.test(mask[i]!) ? ' ' : command[i]
  const named = shellWords(text, true).filter(word => !word.expands && !word.text.startsWith('-')).map(word => resolved(word.text))
  const same = named.filter((path) => {
    const shown = path.length <= 40 ? path : `${path.slice(0, 15)}...${path.slice(-15)}`
    return [shown, gbkReadAsUtf8(shown)].some(form => form?.toLowerCase() === target.toLowerCase())
  })
  return same.length > 0 && same.every(inWorkspace)
}

/** Whether `path` may lie in `folder` when a part of either is a Windows short name (`ADMINI~1`), judged by the names
 *  alone: a short name keeps at least the first two characters of an ordinary long one. */
function insideByShortName(folder: string, path: string): boolean {
  const parts = (text: string): string[] => text.toLowerCase().split(/[\\/]+/).filter(part => part !== '')
  const alias = (short: string, long: string): boolean => {
    if (!/~\d/.test(short)) return false
    const start = long.replace(/[ .]/g, '').slice(0, 2)
    return /[^a-z0-9_-]/.test(start) || short.startsWith(start)
  }
  const inner = parts(path)
  const outer = parts(folder)
  return inner.length >= outer.length && outer.every((part, index) => part === inner[index] || alias(part, inner[index]!) || alias(inner[index]!, part))
}

/** A program's own words that it could not make a temporary folder (Matplotlib's config fallback, Python's `tempfile`):
 *  the denial it names before (the user's config folder) is then not the whole story, temp is refused too. */
const TEMP_UNAVAILABLE = /temporary (?:directory|folder) could not be created|no usable temporary directory|no temporary directory can be written/i

/** How a read-only shell result stands: `blocked` (a write that choosing a requirement lets through), `outside` (a
 *  failed command whose every denial names paths, all outside the workspace and temp: choosing would not help), `none`. */
export type ShellDenial = 'blocked' | 'outside' | 'none'

/**
 * What a shell command's result (`bash`, `pwsh`: `{exitCode, stderr, sandbox: {mode, denied}}`) shows of a write the
 * read-only sandbox blocked:
 * - a failed command: the runtime's denial, or a denial on stderr in any language (`namesDenial`: the runtime knows
 *   the English words only), is `blocked`; it is `outside` when every denial names a path (`denials`: a quoted path,
 *   a PowerShell record's, a Kit refusal's `path`) and each lies outside the workspace and outside temp (`place`),
 *   such as the Kit's settings file for `mode set`: that stays refused after choosing too. A denial that names no
 *   path (or only a garbled one: GBK read as UTF-8), one inside the workspace or temp, or a program that says it could not make a temporary folder either
 *   (Matplotlib for a fresh user: its config folder, then temp), is `blocked`, as without `place`; so is a path that
 *   may lie in one of them under a Windows short name (`insideByShortName`);
 * - a command that exited 0 (it went on after the blocked write): `blocked` only when a path its denial names lies
 *   inside the workspace (`place`); for a denial without a path the target PowerShell shows (`Move-Item`,
 *   `targetInside`), and for a garbled one the workspace's path garbled the same way (`garbledInside`). A warning about
 *   a cache outside it (Matplotlib's font cache) is a read that went well (`none`).
 */
export function shellDenial(value: unknown, place?: DenialPlace): ShellDenial {
  const result = value as { exitCode?: unknown; stderr?: unknown; sandbox?: { mode?: unknown; denied?: unknown } } | null | undefined
  if (result?.sandbox?.mode !== 'read-only') return 'none'
  const text = streamText(result.stderr)
  if (place === undefined) return result.exitCode !== 0 && (result.sandbox.denied === true || namesDenial(text)) ? 'blocked' : 'none'
  const platform = place.platform ?? process.platform
  const api = pathApi(platform)
  const cwd = api.resolve(place.workspace, place.cwd ?? place.workspace)
  const inWorkspace = (path: string): boolean => insideFolder(place.workspace, api.resolve(cwd, path), platform)
  if (result.exitCode === 0) {
    const workspace = api.resolve(place.workspace)
    const inside = readDenials(text).some(({ paths, intact, message, target }) =>
      // A garbled path cut at the workspace's own name may be a folder beside it (`D:\\ws` of `D:\\ws的备份`).
      paths.some(path => inWorkspace(path) && (intact || api.resolve(cwd, path) !== workspace || /[\\/]$/.test(path)))
      || (platform === 'win32' && message.includes('\uFFFD') && garbledInside(message, workspace, place.command))
      || (platform === 'win32' && target !== undefined && targetInside(target, place.command, path => api.resolve(cwd, path), inWorkspace)))
    return inside ? 'blocked' : 'none'
  }
  if (result.sandbox.denied !== true && !namesDenial(text)) return 'none'
  if (TEMP_UNAVAILABLE.test(text.replace(/\s+/g, ' '))) return 'blocked'
  // Only paths that came through intact decide `outside`: a garbled one (a CJK workspace on a zh-CN console) may be
  // cut at its first CJK folder, which would put a workspace write outside.
  const found = denials(text, { trusted: true })
  const temp = place.temp
  const outside = (path: string): boolean => {
    const target = api.resolve(cwd, path)
    return [place.workspace, ...temp === undefined ? [] : [temp]].every(folder =>
      !insideFolder(folder, target, platform) && !(platform === 'win32' && insideByShortName(api.resolve(folder), target)))
  }
  return found.length > 0 && found.every(paths => paths.length > 0 && paths.every(outside)) ? 'outside' : 'blocked'
}

/** Whether a shell command's result shows a write that choosing a requirement lets through (`shellDenial`). */
export function blockedWrite(value: unknown, place?: DenialPlace): boolean {
  return shellDenial(value, place) === 'blocked'
}

/** The same two refusals in PowerShell 7's one-line form, the first lines of a stderr (`NO_COLOR` drops the colours). */
const PREAMBLE_7_LINE = String.raw`(?:\x1b\[[\d;]*m)*InvalidOperation: (?:\x1b\[[\d;]*m)*Cannot create type\. Only core types are supported in this language mode\.(?:\x1b\[[\d;]*m)*`
const PREAMBLE_7 = new RegExp(String.raw`(^|\[stderr\]\r?\n)${PREAMBLE_7_LINE}\r?\n${PREAMBLE_7_LINE}\r?(?:\n|$)`)

/**
 * Windows PowerShell's error records for the runtime's own UTF-8 preamble (`[Console]::OutputEncoding = ...;
 * $OutputEncoding = ...;`, line 1 at char 1 and char 70), which a read-only sandbox's ConstrainedLanguage refuses
 * before every command: `CannotCreateTypeConstrainedLanguage`, in any display language. The command's own errors stay
 * (its text starts after the preamble, so never at those places). PowerShell 7 writes one line for each, without a
 * place: there the first two lines of the stderr go. Unchanged text is returned as it came.
 */
export function withoutPreambleErrors(text: string): string {
  if (PREAMBLE_7.test(text)) return text.replace(PREAMBLE_7, '$1')
  if (!text.includes('CannotCreateTypeConstrainedLanguage')) return text
  const lines = text.split(/(?<=\n)/)
  const drop = new Set<number>()
  for (let i = 0; i < lines.length; i++) {
    if (!/^\s*\+ FullyQualifiedErrorId\s*:\s*CannotCreateTypeConstrainedLanguage\s*$/.test(lines[i]!)) continue
    // Back to the position line (`At line:1 char:1`, `所在位置 行:1 字符: 1`): the source, caret and category lines
    // between start with `+`.
    let at = i - 1
    while (at > 0 && i - at <= 5 && /^\s*\+/.test(lines[at]!)) at--
    if (at < 1 || i - at > 5 || !/[:：]\s*1\D*?[:：]\s*(?:1|70)\s*$/.test(lines[at]!.trimEnd()) || drop.has(at - 1)) continue
    for (let k = at - 1; k <= i; k++) drop.add(k)
    // The blank line PowerShell writes after a record.
    if (i + 1 < lines.length && lines[i + 1]!.trim() === '') drop.add(i + 1)
  }
  if (drop.size === 0) return text
  return lines.filter((_line, index) => !drop.has(index)).join('')
}

/** The runtime's marker lines after a shell result's output (the pwsh tool's, a promoted call's, `job_output`'s). */
const RESULT_MARKER = String.raw`\[(?:sandbox|exit code|timed out|stopped|killed by signal|still running after|status:|some output was dropped)`
const EMPTY_STDERR = new RegExp(String.raw`\[stderr\]\r?\n(?=(?:${RESULT_MARKER}[^\n]*\]\r?\n?)*$)`)
const STARTS_WITH_MARKER = new RegExp(`^${RESULT_MARKER}`)

/**
 * A PowerShell result's text without the preamble's error records (`withoutPreambleErrors`); a `[stderr]` section
 * left empty goes, and a text left with markers only says `empty` before them, as the runtime renders one (`(no
 * output)` for a finished call, `(no new output)` for `job_output`, nothing for a call moved to the background).
 */
export function withoutPreambleText(text: string, empty = '(no output)'): string {
  const stripped = withoutPreambleErrors(text)
  if (stripped === text) return text
  const tidy = stripped.replace(EMPTY_STDERR, '')
  if (tidy.trim() === '') return empty
  return empty !== '' && STARTS_WITH_MARKER.test(tidy) ? `${empty}\n${tidy}` : tidy
}

/** A PowerShell result's content blocks without the preamble's error records (`withoutPreambleText`); the same array
 *  when nothing changed. */
export function withoutPreambleContent(content: readonly ContentBlockLike[], empty?: string): readonly ContentBlockLike[] {
  let changed = false
  const out = content.map((block) => {
    if (typeof block.text !== 'string') return block
    const text = withoutPreambleText(block.text, empty)
    if (text === block.text) return block
    changed = true
    return { ...block, text }
  })
  return changed ? out : content
}

/** The completion notices of background jobs (dsh-tool-jobs) among a step's messages, without the preamble's error
 *  records; the same array when nothing changed. A changed notice keeps its id. */
export function withoutPreambleNotices(messages: readonly unknown[]): readonly unknown[] {
  let changed = false
  const out = messages.map((message) => {
    const notice = message as { source?: { kind?: unknown } | null; content?: unknown } | null
    if (notice?.source?.kind !== 'tool-jobs' || !Array.isArray(notice.content)) return message
    const content = (notice.content as ContentBlockLike[]).map((block) => {
      const text = typeof block.text === 'string' ? withoutPreambleText(block.text, '') : undefined
      // Nothing else was printed: as the runtime says it.
      return text === undefined || text === block.text ? block : { ...block, text: text.replace(/\. Output:\s*$/, '. No new output.') }
    })
    if (content.every((block, index) => block === (notice.content as ContentBlockLike[])[index])) return message
    changed = true
    return { ...notice, content }
  })
  return changed ? out : messages
}

/** The tools whose results carry a PowerShell's output: `pwsh` (finished, or moved to the background) and `job_output`. */
const PREAMBLE_TOOLS: ReadonlySet<string> = new Set(['pwsh', 'job_output'])

/**
 * `tools/post-execute`'s decision for a call's result without the PowerShell preamble's error records
 * (`withoutPreambleContent`): the same decision when nothing matched, or when another listener blocked the call.
 */
export function withoutPreambleResult(tool: string, result: ExecutionResultLike, decision: PostDecision): PostDecision {
  if (decision.kind !== 'accept' || result.isError || !PREAMBLE_TOOLS.has(tool)) return decision
  const content = decision.content ?? result.content
  const kind = (result.value as { kind?: unknown } | null | undefined)?.kind
  const stripped = withoutPreambleContent(content, tool === 'job_output' ? '(no new output)' : kind === 'promoted' ? '' : '(no output)')
  return stripped === content ? decision : { ...decision, content: [...stripped] }
}

/** The runtime's escalation hint (`[sandbox: escalation available — ...]`): nobody can approve one for a conversation that
 *  has not chosen, so its result drops it (the choice is the way on). */
export function withoutEscalationHint(content: readonly ContentBlockLike[]): ContentBlockLike[] {
  return content.map(block => (typeof block.text !== 'string' ? block
    : { ...block, text: block.text.split('\n').filter(line => !line.startsWith('[sandbox: escalation available')).join('\n') }))
}

export const ENV_DENIAL = 'The runtime binds this conversation to its requirement and solution and sets '
  + 'DSH_OSO_DESIGN_* for every command itself; a command may not set or clear them. Run the command without them; to '
  + `work on another requirement or solution, use the \`${REQUIREMENT_TOOL}\` tool (continue, new, solution, derive).`

// ------------------------------------------------------------------------------------------------ actions

/** `variant` is the earlier name of `solution` (a new solution that starts from the bound solution's newest node). */
export type ToolAction = 'current' | 'list' | 'new' | 'continue' | 'solution' | 'variant' | 'derive' | 'show' | 'rename'
/** The actions the `requirement` tool offers. */
export const TOOL_ACTIONS: readonly ToolAction[] = Object.freeze(['current', 'list', 'new', 'continue', 'solution', 'derive', 'show', 'rename'])
/** Every action a call may name: the offered ones and the earlier `variant`. */
export const ACCEPTED_ACTIONS: readonly ToolAction[] = Object.freeze([...TOOL_ACTIONS, 'variant'])

/** One action. The earlier parameter names still work: `design`, `title`, `spec`, `base`, and `name` for a solution. */
export interface ActionRequest {
  readonly action: ToolAction
  /** continue / show / rename: a requirement id. */
  readonly requirement?: string | undefined
  /** Earlier name of `requirement`. */
  readonly design?: string | undefined
  readonly query?: string | undefined
  /** new / derive / rename: the requirement's name. solution / variant: the solution's name (earlier spelling). */
  readonly name?: string | undefined
  /** Earlier name of `name` (new / derive). */
  readonly title?: string | undefined
  /** new / derive / rename: the statement. */
  readonly statement?: string | undefined
  /** Earlier name of `statement`. */
  readonly spec?: string | undefined
  /** solution: the solution to start or return to; new / continue / derive: the solution to work on. */
  readonly solution?: string | undefined
  /** solution: where a new solution starts: `requirement`, `current` or a node id. */
  readonly from?: string | undefined
  /** Earlier name of `from` (a node id); derive: the source's node. */
  readonly base?: string | undefined
  readonly source?: string | undefined
  /** new, without a name: take the name and the statement from the conversation's first message (the person answered
   *  a pending choice with "Start a new requirement"; the lead corrects them). */
  readonly fallbackName?: boolean | undefined
}

/** One head node as `show` reports it. */
export interface HeadNode {
  readonly node_id: string
  readonly branch?: string
  readonly message?: string | null
  readonly t?: string
  readonly nodes?: number
}

/** What the `solution` action did. */
export interface SolutionOutcome {
  /** The solution the caller is bound to now. */
  readonly name: string
  /** Started now (false: an existing solution the caller returned to). */
  readonly started: boolean
  /** Who registered a started solution: the Kit (`node solution start`), or the Host (a Kit without that command). */
  readonly via?: 'kit' | 'host'
  /** The name asked for, when the solution got another one (the name was taken). */
  readonly requested?: string
}

export type ActionResult =
  | { readonly ok: true; readonly action: ToolAction; readonly binding: DesignBinding | null; readonly design?: DesignSummary
      readonly designs?: readonly DesignSummary[]; readonly head?: HeadNode | null; readonly reused?: boolean
      readonly note?: string
      readonly solutions?: readonly SolutionRow[]; readonly solution?: SolutionOutcome }
  | { readonly ok: false; readonly action: ToolAction; readonly error: { readonly code: DesignBindingErrorCode; readonly message: string }
      readonly candidates?: readonly DesignSummary[]; readonly choices?: readonly string[]; readonly solutions?: readonly SolutionRow[] }

/** Who asks: the calling Session, its conversation, and what the runtime knows of its state. */
export interface Caller {
  readonly id: string
  readonly header: HeaderLike
  /** The conversation's lead (the caller itself for a lead). */
  readonly root: string
  /** The folder of a new requirement: the conversation's workspace. */
  readonly workspace: string | undefined
}

/**
 * The Kit's answer to `node solution start`: the name it registered (the asked one, or one with a suffix when that was
 * taken), or its refusal. A Kit that is missing or has no such command is `undefined` (the Host's own fallback).
 */
export type KitSolutionAnswer = { readonly solution: string } | { readonly refused: { readonly code?: string; readonly message: string } }

/** A change of a Session's binding, as `bindTo` reports it. */
export interface BindingChange {
  readonly sessionId: string
  readonly before: DesignBinding | undefined
  readonly after: DesignBinding
  readonly origin: BindingOrigin
  /** The runtime started this requirement itself after the conversation was asked to choose and chose nothing. */
  readonly unanswered: boolean
  /**
   * The requirement was started by this very binding with a name and statement taken from the conversation's first
   * message (the person's "Start a new requirement" in the line over the chat): a placeholder for the lead to correct.
   * Absent or false: its name and statement are what somebody wrote, the user's requirement.
   */
  readonly placeholder?: boolean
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
   * The Kit's head node of a requirement (`node log`), host-run with the caller's identity and that requirement's
   * binding (no binding: the workspace's unscoped tree); undefined when unavailable.
   */
  kitHead?(workspace: string, binding: DesignBinding | undefined, caller: Caller): Promise<HeadNode | undefined>
  /**
   * `os-optics-kit node solution start NAME --from NODE|requirement`, host-run with the caller's identity and its
   * binding `binding` (the requirement the solution belongs to).
   * @param from - the node the solution starts from; undefined: the requirement.
   */
  kitSolution?(binding: DesignBinding, name: string, from: string | undefined, caller: Caller): Promise<KitSolutionAnswer | undefined>
  /** The conversation's first user message (the fallback statement of `new`). */
  firstMessage?(root: string): Promise<string | undefined>
  /** Seeds a new working folder from a tree node (default: the store's seeder). */
  readonly seed?: DesignSeeder | undefined
  /** Told after a Session's binding was recorded (the switch marker). */
  switched?(change: BindingChange): void
}

type Fail = Extract<ActionResult, { ok: false }>
const fail = (action: ToolAction, code: DesignBindingErrorCode, message: string,
              extra: Partial<Pick<Fail, 'candidates' | 'choices' | 'solutions'>> = {}): Fail => ({ ok: false, action, error: { code, message }, ...extra })

/** The exact calls that bind a conversation (every refusal that needs one quotes them). */
export const CONTINUE_CALL = `\`${REQUIREMENT_TOOL}\` {"action":"continue","requirement":"<id from the list>"}`
export const NEW_CALL = `\`${REQUIREMENT_TOOL}\` {"action":"new","name":"<short name, at most ${NAME_MAX} characters>","statement":"<what is to be designed, in the user's words, with its numbers and units>"}`
const LIST_CALL = `\`${REQUIREMENT_TOOL}\` {"action":"list"}`
const NOT_BOUND = `no requirement is bound yet: start one (${NEW_CALL}) or continue one (${CONTINUE_CALL}; ${LIST_CALL} shows them) first`
/** What a helper of a conversation without a requirement is told: no call of this tool helps it (only its lead binds). */
const HELPER_UNBOUND = 'this conversation has no requirement yet, and only its lead can bind one: for a helper `continue`, `new` and '
  + '`solution` are refused until then, so stop calling this tool. Report to your lead that it must choose or start a requirement first, '
  + 'and wait for its instruction'

/**
 * Metadata of one requirement (never its chats, judgements or files).
 * @param full - also the full statement (the answers about one requirement).
 */
export function summaryOf(workspace: string, record: DesignRecord, deps: Pick<ActionDeps, 'store' | 'running'>, full = false): DesignSummary {
  const active = deps.running().some(id => deps.store.bindingFor(id)?.design === record.id
    && deps.store.bindingFor(id)?.workspace === workspace)
  const delivered = deliverableFolders(workspace, record).some((folder) => {
    const outcome = readJson(join(folder, 'outcome.json')) as { design?: unknown; status?: unknown } | undefined
    return outcome?.design === record.id && outcome.status === 'DELIVERED'
  })
  return {
    id: record.id, title: nameOf(record), spec: record.spec !== '' ? record.spec : clip(statementOf(record), SPEC_MAX),
    ...(full ? { statement: statementOf(record) } : {}),
    status: active ? 'active' : delivered ? 'delivered' : 'idle', updated_at: updatedAt(workspace, record), source: record.source,
  }
}

/** Where a requirement's delivery records are: each solution's `deliverable/` (and the workspace's, written before
 *  working folders existed). */
function deliverableFolders(workspace: string, record: DesignRecord): string[] {
  const folders = [join(workspace, 'deliverable')]
  if (record.workdir === undefined) return folders
  const seen = new Set<string>()
  for (const dir of [workingCopyDir(workspace, record.workdir), ...listSolutions(workspace, record).map(row => row.dir)]) {
    if (dir === undefined || seen.has(dir)) continue
    seen.add(dir)
    folders.push(join(dir, 'deliverable'))
  }
  return folders
}

/** The name of the one `historical` row. */
export const HISTORY_NAME = 'History (read-only)'

/** The one `historical` row: the workspace's unscoped records (made before requirements), read-only. */
export function legacySummary(workspace: string): DesignSummary | undefined {
  if (!legacyExists(workspace)) return undefined
  const times = ['events.jsonl', join('team', 'journal.jsonl'), 'VERSION']
    .map(name => mtimeIso(join(workspace, DESIGN_STORE_DIR, name))).filter((t): t is string => t !== undefined).sort()
  return { id: LEGACY_DESIGN, title: HISTORY_NAME, spec: '', status: 'historical', updated_at: times.at(-1) ?? '', source: null }
}

/** Every requirement of the workspace, most recently changed first, then the historical row (when there is one). */
export function summaries(workspace: string, deps: Pick<ActionDeps, 'store' | 'running'>): DesignSummary[] {
  const rows = listDesigns(workspace).map(record => summaryOf(workspace, record, deps))
    .sort((a, b) => b.updated_at.localeCompare(a.updated_at) || a.id.localeCompare(b.id))
  const legacy = legacySummary(workspace)
  return legacy === undefined ? rows : [...rows, legacy]
}

/** The fields of a new registration. `title` and `spec` are the earlier spellings of `name` and `statement`. */
export interface NewRequirement {
  readonly name?: string
  readonly statement?: string
  readonly title?: string
  readonly spec?: string
  /** Who wrote the statement, when that is known. */
  readonly by?: StatementAuthor | undefined
  readonly root: string
  readonly source: DesignSource | null
}

/**
 * Register a new requirement in `workspace` (its `design.json`, atomically): `name` and `requirement` as given, with
 * `title` = the name and `spec` = the statement cut to one line, for earlier readers.
 */
export function createDesign(deps: Pick<ActionDeps, 'now' | 'newId'>, workspace: string, fields: NewRequirement, write = true): DesignRecord {
  let id = deps.newId()
  for (let attempt = 0; readDesign(workspace, id) !== undefined && attempt < 8; attempt++) id = deps.newId()
  const at = deps.now().toISOString()
  const name = clip(fields.name ?? fields.title, NAME_MAX)
  const statement = statementText(fields.statement ?? fields.spec)
  const record: DesignRecord = {
    schema: DESIGN_SCHEMA, v: 1, id, title: name, spec: clip(statement, SPEC_MAX), name, requirement: statement,
    ...(statement === '' ? {} : { original: { requirement: statement, ...authorIn(fields) } }),
    created_at: at, updated_at: at, created_by: { root: fields.root }, source: fields.source,
    workdir: freeWorkdir(workspace, name, id),
  }
  if (write) writeRecord(workspace, record)
  return record
}

/** Counts the registrations this Host wrote: a list read before the last one is not reused (the session context). */
let registrations = 0

function writeRecord(workspace: string, record: DesignRecord): void {
  writeJsonAtomic(join(designDir(workspace, record.id), DESIGN_FILE), record)
  registrations++
}

/** Remove a registration whose binding was given up, unless something was written to it or a conversation works in it. */
function discardRecord(deps: ActionDeps, workspace: string, id: string): void {
  if (hasWrites(workspace, id)) return
  for (const [, bound] of deps.store.entries()) if (bound.workspace === workspace && bound.design === id) return
  try { rmSync(designDir(workspace, id), { recursive: true, force: true }) } catch { /* it stays listed */ }
  registrations++
}

/**
 * Change a requirement's name and/or statement (its `design.json`, atomically; every other field kept, unknown ones
 * included). A changed statement moves the earlier one to `revisions` (dated now, with who made the change, oldest first,
 * at most `REVISIONS_MAX`; the entries there stay as they are) and leaves the first one in `original`, as the Kit does
 * (its `docs/design-tree/README.md`). `title` and `spec` follow. Its id and working folder never change.
 * @returns the new record, or undefined when the requirement is not registered.
 */
export function renameDesign(deps: Pick<ActionDeps, 'now'>, workspace: string, id: string,
                             fields: { name?: string | undefined; statement?: string | undefined; by?: StatementAuthor }): DesignRecord | undefined {
  const record = readDesign(workspace, id)
  if (record === undefined) return undefined
  const file = join(designDir(workspace, id), DESIGN_FILE)
  const raw = (readJson(file) ?? {}) as Record<string, unknown>
  const name = fields.name === undefined ? nameOf(record) : clip(fields.name, NAME_MAX)
  const before = statementOf(record)
  const statement = fields.statement === undefined ? before : statementText(fields.statement)
  const at = deps.now().toISOString()
  const revisions: unknown[] = Array.isArray(raw.revisions) ? [...raw.revisions as unknown[]] : []
  let original = record.original
  if (statement !== before) {
    // A cleared statement is a revision too: the next one can have another author.
    if (before !== '' || revisions.length > 0) revisions.push({ at, requirement: before, ...authorIn(fields) })
    else original = { requirement: statement, ...authorIn(fields) }
  }
  const changed = name !== nameOf(record) || statement !== before || record.name === undefined || record.requirement === undefined
  if (!changed) return record
  writeJsonAtomic(file, {
    ...raw, title: name, spec: clip(statement, SPEC_MAX), name, requirement: statement,
    ...(revisions.length === 0 ? {} : { revisions: revisions.slice(-REVISIONS_MAX) }),
    ...(raw.original != null || original === undefined || statement === before ? {} : { original }), updated_at: at,
  })
  registrations++
  return readDesign(workspace, id)
}

/**
 * Whether the caller may change its binding now: a helper never rebinds its conversation (only starts a solution for
 * itself), and nobody rebinds while one of its own helpers runs (a conversation that has no requirement yet has
 * nothing to rebind: its lead may choose at any time).
 */
function busy(deps: ActionDeps, caller: Caller, scope: 'conversation' | 'self'): string | undefined {
  if (scope === 'conversation' && caller.id !== caller.root) {
    // The `solution` call is offered only where it works: in a conversation that has a requirement.
    if (deps.store.bindingFor(caller.id) === undefined) return `a helper cannot choose the requirement of the conversation it works in: ${HELPER_UNBOUND}`
    return 'a helper cannot change the requirement of the conversation it works in; the lead decides (a helper may start a solution for itself: '
      + `\`${REQUIREMENT_TOOL}\` {"action":"solution","solution":"<name>","from":"current"})`
  }
  // The first requirement of a conversation that has none changes nothing under running work: its helpers were
  // refused every write until now, and they inherit what the lead chooses.
  if (scope === 'conversation' && deps.store.bindingFor(caller.id) === undefined) return undefined
  const others = deps.running().filter(id => id !== caller.id && deps.store.descendsFrom(id, caller.id))
  return others.length > 0 ? `${others.length} helper(s) of this agent are still working; wait for them before changing the requirement or solution` : undefined
}

/**
 * Bind a Session to a solution of a requirement: its folder made (and seeded once) first, then the binding recorded.
 * @param design - the requirement id, or its registration (`write`: not on disk yet; written once the folder is ready).
 * A solution that is registered and has no node yet is bound with the node its record names as `base`
 * ({@link solutionStart}), so a folder made now is seeded from it.
 * @param options - `strict`: a solution that must start from a node is refused when seeding fails; `plan`: the first
 *   contents of a new folder when the caller decides them; `unanswered`, `placeholder`: see {@link BindingChange}.
 * @throws BoundMeanwhile - the Session had no binding when this began and got one while its folder was prepared (the
 *   person in the workbench, the last resort or another call of its conversation): that binding is never overwritten.
 *   A folder made for this one is removed again and a `write` registration is not written.
 */
async function bindTo(deps: ActionDeps, sessionId: string, workspace: string, design: string | DesignRecord, origin: BindingOrigin,
                      extra: { variant?: string; base?: string } = {},
                      options: { strict?: boolean; write?: boolean; plan?: SeedPlan; unanswered?: boolean; placeholder?: boolean } = {}): Promise<DesignBinding> {
  const record = typeof design === 'string' ? undefined : design
  const id = record?.id ?? (design as string)
  const workdir = record?.workdir ?? ensureWorkdir(workspace, id)
  const before = deps.store.bindingFor(sessionId)
  // A solution that was registered (`node solution start`, by this Host earlier or in a shell) and has no node yet
  // starts from the node its record names: its folder is seeded from that node, as the Kit parents its first commit.
  const base = extra.base ?? (extra.variant === undefined || solutionHead(workspace, id, extra.variant) !== undefined
    ? undefined : solutionStart(workspace, id, extra.variant))
  const binding: DesignBinding = {
    workspace, design: id, ...(extra.variant === undefined ? {} : { variant: extra.variant }),
    ...(base === undefined ? {} : { base }), origin, bound_at: deps.now().toISOString(),
    ...(workdir === undefined ? {} : { dir: workingCopyDir(workspace, workdir, extra.variant) }),
  }
  const prepared = await deps.store.prepare(binding, { strict: options.strict === true, ...(record === undefined ? {} : { record }),
                                                       seed: deps.seed, plan: options.plan })
  /** The folder made for this binding now, removed again (never one another binding uses). */
  const drop = (keep?: DesignBinding): void => {
    if (!prepared.created || binding.dir === undefined || binding.dir === keep?.dir) return
    for (const [, other] of deps.store.entries()) if (other.dir === binding.dir) return
    rmSync(binding.dir, { recursive: true, force: true })
    try { rmdirSync(dirname(binding.dir)) } catch { /* not empty */ }
  }
  const appeared = before === undefined ? deps.store.bindingFor(sessionId) : undefined
  if (appeared !== undefined) {
    drop(appeared)
    throw new BoundMeanwhile(appeared)
  }
  if (record !== undefined && options.write === true) {
    try {
      writeRecord(workspace, record)
    } catch (error) {
      // No registration: the folder made for it now does not stay either.
      drop()
      throw error
    }
  }
  deps.store.bind(sessionId, binding)
  recordWriter(sessionId, binding, before) // not in `bind`: an import binds, too, as long ago as the older folder did
  try {
    deps.switched?.({ sessionId, before, after: binding, origin, unanswered: options.unanswered === true,
                      ...(options.placeholder === true ? { placeholder: true } : {}) })
  } catch { /* a marker only */ }
  return binding
}

/** A Session that had no binding got one while another was being prepared for it (`bindTo`): the first one stays. */
export class BoundMeanwhile extends Error {
  readonly binding: DesignBinding
  constructor(binding: DesignBinding) {
    super(`this conversation was bound to requirement ${binding.design}, solution ${solutionOf(binding)} meanwhile`)
    this.name = 'BoundMeanwhile'
    this.binding = binding
  }
}

/**
 * A working folder or a registration that could not be made: the action is refused and nothing was bound. The cause is
 * in the workspace, not in the call, so the text says not to repeat the call as it is.
 */
function unavailable(action: ToolAction, error: unknown): Fail {
  if (error instanceof BoundMeanwhile) {
    const by = error.binding.origin === 'user' ? 'the user, in the workbench' : error.binding.origin === 'auto' ? 'the runtime' : 'another call of this conversation'
    return fail(action, 'CHOICE_SETTLED', `while this call ran, ${by} bound this conversation to requirement ${error.binding.design}, solution ${solutionOf(error.binding)}; `
      + 'this call changed nothing. Work there, or call again to move the conversation')
  }
  return fail(action, 'UNAVAILABLE', `${errorText(error)}; nothing changed. The same call would fail the same way: tell the user what could not be made, or choose another start point or name`)
}

const NEW_CHOICE = 'new'

/** Windows device names: a file or folder whose name before the first `.` is one of them cannot be used there. */
const DEVICE_STEMS: ReadonlySet<string> = new Set(['con', 'prn', 'aux', 'nul',
  ...Array.from({ length: 9 }, (_, i) => `com${i + 1}`), ...Array.from({ length: 9 }, (_, i) => `lpt${i + 1}`)])

/**
 * Which rule of the solution grammar `name` breaks, or undefined. The one rule for every place a solution name enters
 * (`new`, `continue`, `derive`, `solution`, the route, a name the Kit returned): the Kit's `branch_problem`
 * (`tree/store.py`) and the Host's own reserved folder names. A name that passes is a branch the Kit accepts and a
 * folder every platform can use. (The Kit also refuses 64 hex characters, a node id; the pattern's 63 already does.)
 */
function solutionRule(name: string): string | undefined {
  if (!DESIGN_ID_PATTERN.test(name)) return 'use lowercase letters, digits and . _ - (at most 63 characters, starting with a letter or digit)'
  if (name.includes('..') || /(?:\.|\.lock|\.tmp)$/.test(name)) return 'a solution name has no ".." and does not end in ".", ".lock" or ".tmp"'
  if (DEVICE_STEMS.has(name.split('.', 1)[0]!)) return 'the part before the first "." cannot be a Windows device name (con, prn, aux, nul, com1-9, lpt1-9)'
  if (name === 'head') return '"head" would clash with the tree\'s HEAD'
  if (RESERVED_SOLUTIONS.includes(name)) return 'it is a folder name of the earlier layout'
  return undefined
}

/** A valid solution name close to `name` (`b2` when nothing of it can be kept). */
export function suggestSolutionName(name: string): string {
  let out = name.normalize('NFKD').replace(/\p{M}+/gu, '').toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/\.{2,}/g, '.').replace(/^[^a-z0-9]+/, '')
  for (let again = true; again;) {
    const cut = out.replace(/(?:\.lock|\.tmp|[._-])$/, '')
    again = cut !== out
    out = cut
  }
  out = out.slice(0, 40).replace(/[._-]+$/, '')
  if (out !== '' && solutionRule(out) !== undefined) out = `s-${out}`.slice(0, 40).replace(/[._-]+$/, '')
  return out !== '' && solutionRule(out) === undefined ? out : 'b2'
}

/** Why `name` cannot name a solution (with a valid name to use instead), or undefined. */
export function solutionNameProblem(name: string): string | undefined {
  const rule = solutionRule(name)
  if (rule === undefined) return undefined
  return `${JSON.stringify(name)} cannot name a solution: ${rule}. Choose another solution name, for example ${JSON.stringify(suggestSolutionName(name))}`
}

/** `binding` without its solution and folder: the requirement alone (its commands then carry the solution `main`). */
function requirementOnly(binding: DesignBinding): DesignBinding {
  const { variant: _solution, base: _base, dir: _dir, ...rest } = binding
  return rest
}

/**
 * The conversation (its lead's Session id) that runs a turn on solution `solution` of a requirement right now, other
 * than the caller's own; undefined when none does. A Session whose solution another conversation took over does not
 * count: it may not write there.
 */
async function runningElsewhere(deps: ActionDeps, caller: Caller, workspace: string, design: string, solution: string): Promise<string | undefined> {
  for (const id of deps.running()) {
    const root = deps.store.rootOf(id)
    if (root === caller.root) continue
    const bound = deps.store.bindingFor(id)
    if (bound === undefined || bound.workspace !== workspace || bound.design !== design || solutionOf(bound) !== solution) continue
    if (await deps.store.takenOver(id) === undefined) return root
  }
  return undefined
}

/** Solution names being started right now (`<workspace>\n<requirement>\n<name>`), until they are bound or given up. */
const startingSolutions = new Set<string>()
const startingSlot = (workspace: string, design: string, name: string): string => `${workspace}\n${design}\n${name}`

/** The next unused generated solution name: `s2`, `s3`, ... */
function nextSolutionName(taken: ReadonlySet<string>): string {
  for (let n = Math.max(2, taken.size + 1); n < 100_000; n++) if (!taken.has(`s${n}`)) return `s${n}`
  return `s-${randomBytes(3).toString('hex')}`
}

/**
 * Whether the Host holds a solution name that the Kit may not know (the Kit sees its records and branches only): the
 * solution's working folder exists (made before its first commit, or with a Kit that could not register it), a
 * conversation is bound to it, or it is being started now.
 */
function heldByHost(deps: ActionDeps, workspace: string, design: string, name: string): boolean {
  if (startingSolutions.has(startingSlot(workspace, design, name))) return true
  for (const [, bound] of deps.store.entries()) {
    if (bound.workspace === workspace && bound.design === design && solutionOf(bound) === name) return true
  }
  const workdir = readDesign(workspace, design)?.workdir
  return workdir !== undefined && [solutionRel(workdir, name), workingCopyRel(workdir, name)].some(rel => occupied(join(workspace, ...rel.split('/'))))
}

/**
 * Register a new solution of the caller's requirement under the first free of `NAME`, `NAME-2`, `NAME-3`, ...: neither
 * in the tree nor held by the Host ({@link heldByHost}), so no two conversations get one folder. The Kit registers it
 * (`node solution start`, which gives a name taken meanwhile a suffix); without a Kit that can, the Host's own folder
 * does. The name is reserved in this process until `release` is called.
 */
async function startSolution(deps: ActionDeps, caller: Caller, current: DesignBinding, requested: string, from: string | undefined,
                             taken: ReadonlySet<string>): Promise<{ name: string; via: 'kit' | 'host'; release(): void } | { refused: string }> {
  // A caller bound to a solution whose name the Kit refuses (a binding made before the name rule) could never leave
  // it through the Kit: the Kit is then asked under the requirement alone.
  const context = solutionRule(solutionOf(current)) === undefined ? current : requirementOnly(current)
  const held = (name: string): boolean => heldByHost(deps, current.workspace, current.design, name)
  const reserve = (name: string): (() => void) => {
    const slot = startingSlot(current.workspace, current.design, name)
    startingSolutions.add(slot)
    return () => { startingSolutions.delete(slot) }
  }
  for (let n = 1; n < 1000; n++) {
    // The stem is cut, as the Kit does, so that a long name still gets a suffix.
    const suffix = n === 1 ? '' : `-${n}`
    const candidate = n === 1 ? requested : `${requested.slice(0, 63 - suffix.length).replace(/[._-]+$/, '')}${suffix}`
    if (taken.has(candidate) || held(candidate) || solutionNameProblem(candidate) !== undefined) continue
    const release = reserve(candidate)
    let answer: KitSolutionAnswer | undefined
    try { answer = await deps.kitSolution?.(context, candidate, from, caller) } catch { answer = undefined }
    if (answer !== undefined && 'refused' in answer) {
      release()
      return { refused: `the Kit refused to start solution ${candidate}: ${answer.refused.code === undefined ? '' : `${answer.refused.code}: `}${answer.refused.message}` }
    }
    if (answer === undefined || solutionNameProblem(answer.solution) !== undefined) return { name: candidate, via: 'host', release }
    if (answer.solution === candidate) return { name: candidate, via: 'kit', release }
    release()
    if (!held(answer.solution)) return { name: answer.solution, via: 'kit', release: reserve(answer.solution) }
  }
  return { refused: `no free name for solution ${requested}; choose a shorter or another name` }
}

/**
 * `continue` of a requirement whose solution `held` another conversation (`holder`) is working on right now: the
 * caller is bound to a new solution of its own, started from the newest node of `held` (nothing recorded there yet: a
 * copy of its working files), and the answer says so. `held`, its folder and its writer are untouched.
 */
async function ownSolution(deps: ActionDeps, caller: Caller, action: ToolAction, origin: BindingOrigin, workspace: string, record: DesignRecord,
                           rows: readonly SolutionRow[], held: string, holder: string,
                           done: (binding: DesignBinding | undefined, extra?: Omit<Extract<ActionResult, { ok: true }>, 'ok' | 'action' | 'binding'>) => ActionResult): Promise<ActionResult> {
  const takeOver = `\`${REQUIREMENT_TOOL}\` {"action":"continue","requirement":${JSON.stringify(record.id)},"solution":${JSON.stringify(held)}}`
  const base = solutionHead(workspace, record.id, held)
  const folder = record.workdir === undefined ? undefined : workingCopyDir(workspace, record.workdir, held)
  const plan: SeedPlan | undefined = base !== undefined ? undefined
    : folder !== undefined && isDir(folder) ? { kind: 'copy', from: folder } : { kind: 'empty' }
  const taken = new Set(rows.map(row => row.name))
  const requested = nextSolutionName(taken)
  // The Kit is asked under the requirement and the held solution (the tree the new solution belongs to).
  const context: DesignBinding = { workspace, design: record.id, variant: held, origin, bound_at: deps.now().toISOString() }
  const started = await startSolution(deps, caller, context, requested, base, taken)
  const inUse = `olution ${held} of requirement ${record.id} is being worked on by another conversation (${holder}) right now`
  const instead = `Start a new requirement instead: ${NEW_CALL}; or, only when the user asks to take solution ${held} from the other conversation: ${takeOver}`
  if ('refused' in started) {
    return fail(action, 'DESIGN_INVALID', `s${inUse}, and a solution of this conversation's own could not be started (${started.refused}); nothing changed. ${instead}`, { solutions: rows })
  }
  try {
    const binding = await bindTo(deps, caller.id, workspace, record, origin, { variant: started.name, ...(base === undefined ? {} : { base }) },
      { strict: true, ...(plan === undefined ? {} : { plan }) })
    const from = base !== undefined ? `node ${base}, the newest node of solution ${held}`
      : plan?.kind === 'copy' ? `a copy of the files of solution ${held} (it has no node yet)` : `nothing (solution ${held} has no node and no files yet)`
    return done(binding, {
      solution: { name: started.name, started: true, via: started.via }, solutions: listSolutions(workspace, record),
      note: `S${inUse}, so it is left to that conversation: one solution has one writer at a time. This conversation now works on `
        + `its own new solution ${started.name} of the same requirement, started from ${from}, in ${binding.dir ?? 'its working folder'}. Solution ${held} was not changed. `
        + `(Only when the user asks to take solution ${held} itself from the other conversation: ${takeOver}.)`,
    })
  } catch (error) {
    if (error instanceof BoundMeanwhile) return unavailable(action, error)
    if (started.via !== 'kit') {
      return fail(action, 'UNAVAILABLE', `s${inUse}, and the working folder of a solution of this conversation's own could not be made: ${errorText(error)}; nothing changed. ${instead}`, { solutions: rows })
    }
    return fail(action, 'UNAVAILABLE', `s${inUse}; solution ${started.name} was registered for this conversation, but its working folder could not be made: ${errorText(error)}. `
      + `To enter solution ${started.name} without registering another name: \`${REQUIREMENT_TOOL}\` {"action":"continue","requirement":${JSON.stringify(record.id)},"solution":${JSON.stringify(started.name)}}`,
    { solutions: listSolutions(workspace, record) })
  } finally {
    started.release()
  }
}

/**
 * Run one action for a caller.
 * @param origin - `agent` (the model tool) or `user` (the workbench route).
 * @param interactive - for `continue` with several matches (always `DESIGN_AMBIGUOUS` with the candidates and a `new`
 *   choice, nothing bound): true says to ask (the person in the workbench), false that nobody can be asked; undefined
 *   follows the design mode.
 */
export async function runAction(deps: ActionDeps, caller: Caller, request: ActionRequest, origin: BindingOrigin,
                                interactive?: boolean): Promise<ActionResult> {
  const action = request.action
  const current = deps.store.bindingFor(caller.id)
  const workspace = current?.workspace ?? caller.workspace
  const wantedId = (request.requirement ?? request.design)?.trim()
  const givenName = request.name ?? request.title
  const givenStatement = request.statement ?? request.spec
  const author: StatementAuthor = origin === 'user' ? 'user' : 'assistant'
  const summary = (b: DesignBinding | undefined): DesignSummary | undefined => {
    if (b === undefined) return undefined
    const record = readDesign(b.workspace, b.design)
    return record === undefined ? undefined : summaryOf(b.workspace, record, deps, true)
  }
  const done = (binding: DesignBinding | undefined, extra: Omit<Extract<ActionResult, { ok: true }>, 'ok' | 'action' | 'binding'> = {}): ActionResult => {
    const design = summary(binding)
    return { ok: true, action, binding: binding ?? null, ...(design === undefined ? {} : { design }), ...extra }
  }

  if (action === 'current') {
    if (current !== undefined) return done(current)
    if (caller.id !== caller.root) return done(undefined, { note: `No requirement is bound: ${HELPER_UNBOUND}.` })
    const known = workspace === undefined || !isAbsolute(workspace) ? 0 : listDesigns(workspace).length
    return done(undefined, { note: known === 0
      ? `No requirement is bound, and this workspace has none yet. Before the first write, call ${NEW_CALL}.`
      : `No requirement is bound. This workspace has ${known}: ${LIST_CALL} shows them; then call ${CONTINUE_CALL}, or ${NEW_CALL}.` })
  }
  if (workspace === undefined || !isAbsolute(workspace)) return fail(action, 'DESIGN_INVALID', 'this conversation has no workspace folder')
  const all = (): DesignSummary[] => summaries(workspace, deps).slice(0, MAX_ROWS)
  if (action === 'list') return done(current, { designs: all() })

  if (action === 'show') {
    const id = (wantedId ?? current?.design ?? '').trim()
    if (id === LEGACY_DESIGN) {
      const legacy = legacySummary(workspace)
      if (legacy === undefined) return fail(action, 'DESIGN_NOT_FOUND', 'this workspace has no History (records made before requirements)')
      return {
        ok: true, action, binding: current ?? null, design: legacy, head: await head(deps, workspace, undefined, caller),
        note: `History is read-only. To build on it, adopt it as a new requirement: \`${REQUIREMENT_TOOL}\` {"action":"derive","source":"${LEGACY_DESIGN}","name":"<short name>","statement":"<what is to be designed>"}.`,
      }
    }
    const record = readDesign(workspace, id)
    if (record === undefined) {
      return fail(action, 'DESIGN_NOT_FOUND', id === '' ? `show needs a requirement id (${LIST_CALL} shows them); ${NOT_BOUND}`
        : `no requirement ${JSON.stringify(id)} in this workspace; ${LIST_CALL} shows them`, { candidates: all() })
    }
    const shown: DesignBinding = { workspace, design: record.id, origin: 'inherited', bound_at: record.created_at }
    return { ok: true, action, binding: current ?? null, design: summaryOf(workspace, record, deps, true),
             head: await head(deps, workspace, shown, caller), solutions: listSolutions(workspace, record) }
  }

  if (action === 'rename') {
    if (caller.id !== caller.root) return fail(action, 'NOT_A_CONVERSATION', 'a helper cannot rename the requirement of the conversation it works in; tell the lead the better name or statement')
    const id = (wantedId ?? current?.design ?? '').trim()
    if (id === LEGACY_DESIGN) return fail(action, 'DESIGN_INVALID', 'History is read-only and has no name to change')
    if (id === '') return fail(action, 'DESIGN_NOT_FOUND', `rename needs a requirement: ${NOT_BOUND}`)
    const name = givenName === undefined ? undefined : clip(givenName, NAME_MAX)
    const statement = givenStatement === undefined ? undefined : statementText(givenStatement)
    if ((name === undefined || name === '') && statement === undefined) {
      return fail(action, 'DESIGN_INVALID', `rename needs a name, a statement or both: \`${REQUIREMENT_TOOL}\` {"action":"rename","name":"<short name>","statement":"<what is to be designed>"}`)
    }
    let renamed: DesignRecord | undefined
    try {
      renamed = renameDesign(deps, workspace, id, { ...(name === undefined || name === '' ? {} : { name }), ...(statement === undefined ? {} : { statement }), by: author })
    } catch (error) {
      return unavailable(action, error)
    }
    if (renamed === undefined) return fail(action, 'DESIGN_NOT_FOUND', `no requirement ${JSON.stringify(id)} in this workspace; ${LIST_CALL} shows them`, { candidates: all() })
    return { ok: true, action, binding: current ?? null, design: summaryOf(workspace, renamed, deps, true) }
  }

  if (action === 'solution' || action === 'variant') {
    if (current === undefined) return fail(action, 'DESIGN_NOT_FOUND', caller.id === caller.root ? NOT_BOUND : HELPER_UNBOUND)
    const why = busy(deps, caller, 'self')
    if (why !== undefined) return fail(action, 'DESIGN_BUSY', why)
    const record = readDesign(current.workspace, current.design)
    if (record === undefined) return fail(action, 'DESIGN_NOT_FOUND', `requirement ${current.design} is no longer registered in this workspace; ${NOT_BOUND}`)
    const rows = listSolutions(current.workspace, record)
    const mine = solutionOf(current)
    const taken = new Set([...rows.map(row => row.name), mine])
    const asked = (request.solution ?? request.name)?.trim() || undefined
    if (asked !== undefined) {
      const problem = solutionNameProblem(asked)
      if (problem !== undefined) return fail(action, 'DESIGN_INVALID', problem, { solutions: rows })
    }
    const start = (request.from ?? request.base)?.trim() || undefined
    // Where a new solution would start: the requirement (nothing), the solution the caller is on, or a node.
    const startFrom = start ?? (action === 'variant' ? 'current' : 'requirement')
    let base: string | undefined
    let plan: SeedPlan | undefined
    if (startFrom === 'current') {
      base = solutionHead(current.workspace, current.design, mine) ?? (current.variant === undefined ? headOf(current.workspace, current.design)?.node : undefined)
      // Nothing recorded yet on the current solution: its own files are what the new one starts from.
      if (base === undefined) plan = current.dir !== undefined && isDir(current.dir) ? { kind: 'copy', from: current.dir } : { kind: 'empty' }
    } else if (startFrom !== 'requirement') {
      if (!NODE_ID_PATTERN.test(startFrom)) {
        return fail(action, 'DESIGN_INVALID', `${JSON.stringify(startFrom)} is not a start point: "from" is "requirement" (start from nothing), "current" (the newest node of solution ${mine}) or a node id`)
      }
      base = startFrom
    } else {
      plan = { kind: 'empty' }
    }
    // The same start asked again for a solution that was registered and got no folder (its working folder could not
    // be made the first time): it is entered, not registered a second time under NAME-2. Not one that somebody else is
    // starting at this moment.
    const unfinished = asked === undefined ? undefined : rows.find(row => row.name === asked && row.registered === true && row.head === undefined && row.dir === undefined)
    const again = unfinished !== undefined && start !== undefined && plan?.kind !== 'copy'
      && (unfinished.name === mine || !heldByHost(deps, current.workspace, current.design, unfinished.name))
      && solutionStart(current.workspace, current.design, unfinished.name) === base
    // An existing solution and no start point: the caller returns to it (and takes it back when it was taken over). One
    // that is being started at this moment does not exist yet (the Kit may have recorded it already): the caller asked
    // for a new one too.
    const starting = asked !== undefined && startingSolutions.has(startingSlot(current.workspace, current.design, asked))
    if (asked !== undefined && !starting && (start === undefined || again) && taken.has(asked)) {
      const own = deps.store.ownBinding(caller.id)
      const keep = own !== undefined && own.origin !== 'inherited' && own.design === current.design && own.workspace === current.workspace
        && solutionOf(own) === asked && await deps.store.takenOver(caller.id) === undefined
      try {
        // Strict: a registered solution that has no node yet is entered with the files of the node it starts from, or
        // not at all (an empty folder there would be committed as a continuation of that node).
        const binding = keep ? deps.store.bindingFor(caller.id) ?? own
          : await bindTo(deps, caller.id, current.workspace, current.design, origin, { variant: asked }, { strict: true })
        return done(binding, { solution: { name: asked, started: false }, solutions: listSolutions(current.workspace, record) })
      } catch (error) {
        return fail(action, 'UNAVAILABLE', `solution ${asked} could not be entered: ${errorText(error)}; nothing changed, this conversation still works on solution ${mine}. `
          + `Do not ask for solution ${asked} again. Start another solution instead: \`${REQUIREMENT_TOOL}\` {"action":"solution","from":"requirement"} (from nothing: `
          + `this cannot fail the same way), or \`${REQUIREMENT_TOOL}\` {"action":"solution","from":"<another node id>"}`, { solutions: rows })
      }
    }
    // A new solution.
    const requested = asked ?? nextSolutionName(taken)
    const started = await startSolution(deps, caller, current, requested, base, taken)
    if ('refused' in started) {
      return fail(action, 'DESIGN_INVALID', `${started.refused}; nothing changed. Start it from another point or under another name: `
        + `\`${REQUIREMENT_TOOL}\` {"action":"solution","from":"current"} (from where this conversation is), or \`${REQUIREMENT_TOOL}\` {"action":"solution","from":"requirement"} (from nothing)`, { solutions: rows })
    }
    try {
      const binding = await bindTo(deps, caller.id, current.workspace, current.design, origin,
        { variant: started.name, ...(base === undefined ? {} : { base }) }, { strict: true, ...(plan === undefined ? {} : { plan }) })
      return done(binding, {
        solution: { name: started.name, started: true, via: started.via, ...(started.name === requested ? {} : { requested }) },
        ...(started.name === requested ? {} : { note: `the name ${requested} was taken, so this solution is ${started.name}; ${requested} is untouched` }),
      })
    } catch (error) {
      if (started.via !== 'kit') return unavailable(action, error)
      // The Kit registered the name before its folder could be made: say so, and give the call that enters it without
      // registering another name (the same request again would get NAME-2, NAME-3, ...).
      return fail(action, 'UNAVAILABLE', `solution ${started.name} is registered, but its working folder could not be made: ${errorText(error)}. `
        + `This conversation still works on solution ${mine}. To enter solution ${started.name} without registering another name: `
        + `\`${REQUIREMENT_TOOL}\` {"action":"solution","solution":${JSON.stringify(started.name)}}`, { solutions: listSolutions(current.workspace, record) })
    } finally {
      started.release()
    }
  }

  // new, continue, derive: they change the conversation's requirement.
  const why = busy(deps, caller, 'conversation')
  if (why !== undefined) return fail(action, 'DESIGN_BUSY', why)
  const records = listDesigns(workspace)
  const firstSolution = request.solution?.trim() || undefined
  if (firstSolution !== undefined) {
    const problem = solutionNameProblem(firstSolution)
    if (problem !== undefined) return fail(action, 'DESIGN_INVALID', problem)
  }

  if (action === 'new') {
    let name = clip(givenName, NAME_MAX)
    let statement = statementText(givenStatement)
    let by = author
    // The person's "Start a new requirement" in the line: named from the first message, a placeholder for the lead.
    const placeholder = name === '' && request.fallbackName === true
    if (placeholder) {
      let first: string | undefined
      try { first = await deps.firstMessage?.(caller.root) } catch { first = undefined }
      const fields = autoFields(first, deps.now())
      name = fields.name
      if (statement === '') [statement, by] = [fields.statement, 'user']
    }
    if (name === '') return fail(action, 'DESIGN_INVALID', `a new requirement needs a name: ${NEW_CALL}`)
    // The statement is the assistant's to write; the conversation's first message is only the fallback.
    if (statement === '' && origin === 'agent') {
      try { [statement, by] = [statementText(await deps.firstMessage?.(caller.root)), 'user'] } catch { statement = '' }
    }
    // The same request again before anything was written: the same requirement (a retried call, not a second one).
    const same = records.filter(r => r.created_by.root === caller.root && key(nameOf(r)) === key(name)
      && (key(statementOf(r)) === key(statement) || key(r.spec) === key(statement)) && !hasWrites(workspace, r.id)).at(-1)
    let made: DesignRecord | undefined
    try {
      if (same !== undefined) {
        const solution = firstSolution ?? (current?.design === same.id ? solutionOf(current) : defaultSolution(workspace, same))
        const binding = current?.design === same.id && current.workspace === workspace && solutionOf(current) === solution
          ? current : await bindTo(deps, caller.id, workspace, same, origin, { variant: solution }, { placeholder })
        return done(binding, { reused: true })
      }
      // Registered at once, so the same call made twice in one step finds it; removed again when nothing is bound.
      made = createDesign(deps, workspace, { name, statement, by, root: caller.root, source: null })
      return done(await bindTo(deps, caller.id, workspace, made, origin, { variant: firstSolution ?? FIRST_SOLUTION }, { placeholder }))
    } catch (error) {
      if (made !== undefined) discardRecord(deps, workspace, made.id)
      return unavailable(action, error)
    }
  }

  if (action === 'derive') {
    const raw = (request.source ?? wantedId ?? '').trim()
    const [sourceId = '', atNode] = raw.split('@')
    const node = (atNode ?? request.base)?.trim() || undefined
    if (node !== undefined && !NODE_ID_PATTERN.test(node)) return fail(action, 'DESIGN_INVALID', `${JSON.stringify(node)} is not a node id`)
    let source: DesignSource
    let sourceRecord: DesignRecord | undefined
    if (sourceId === LEGACY_DESIGN) {
      if (!legacyExists(workspace)) return fail(action, 'DESIGN_NOT_FOUND', 'this workspace has no History (records made before requirements)')
      source = { legacy: true, ...(node === undefined ? {} : { node }) }
    } else {
      sourceRecord = readDesign(workspace, sourceId)
      if (sourceRecord === undefined) {
        return fail(action, 'DESIGN_NOT_FOUND', sourceId === '' ? `derive needs a source: \`${REQUIREMENT_TOOL}\` {"action":"derive","source":"<requirement id, optionally id@node, or ${LEGACY_DESIGN}>","name":"<short name>"}`
          : `no requirement ${JSON.stringify(sourceId)} in this workspace; ${LIST_CALL} shows them`, { candidates: all() })
      }
      source = { design: sourceRecord.id, ...(node === undefined ? {} : { node }) }
    }
    const name = clip(givenName, NAME_MAX)
    if (name === '') return fail(action, 'DESIGN_INVALID', `a derived requirement needs a name: \`${REQUIREMENT_TOOL}\` {"action":"derive","source":${JSON.stringify(raw)},"name":"<short name>","statement":"<what is to be designed>"}`)
    const inherited = givenStatement === undefined ? sourceRecord : undefined
    const statement = inherited === undefined ? statementText(givenStatement) : statementOf(inherited)
    const by = inherited === undefined ? author : statementAuthor(inherited)
    // Registered only once its folder holds the source version: a failed seeding leaves no half-made requirement.
    const record = createDesign(deps, workspace, { name, statement, by, root: caller.root, source }, false)
    try {
      return done(await bindTo(deps, caller.id, workspace, record, origin, { variant: firstSolution ?? FIRST_SOLUTION }, { strict: true, write: true }))
    } catch (error) {
      return unavailable(action, error)
    }
  }

  // continue
  const wanted = wantedId
  const query = request.query?.trim()
  let matches: DesignRecord[]
  if (wanted !== undefined && wanted !== '') {
    if (wanted === LEGACY_DESIGN) {
      return fail(action, 'DESIGN_INVALID', `History is read-only: adopt it as a new requirement with \`${REQUIREMENT_TOOL}\` {"action":"derive","source":"${LEGACY_DESIGN}","name":"<short name>","statement":"<what is to be designed>"}`)
    }
    matches = records.filter(r => r.id === wanted)
    if (matches.length === 0) return fail(action, 'DESIGN_NOT_FOUND', `no requirement ${JSON.stringify(wanted)} in this workspace; pick an id from the candidates, or start a new one: ${NEW_CALL}`, { candidates: all() })
  } else if (query !== undefined && query !== '') {
    matches = matchDesigns(records, query)
    if (matches.length === 0) return fail(action, 'DESIGN_NOT_FOUND', `no requirement matches ${JSON.stringify(query)}; pick an id from the candidates (${CONTINUE_CALL}), or start a new one: ${NEW_CALL}`, { candidates: all() })
  } else {
    return fail(action, 'DESIGN_INVALID', `continue needs a requirement id or a query: ${CONTINUE_CALL} (${LIST_CALL} shows the ids)`, { candidates: all() })
  }
  if (matches.length === 1) {
    const only = matches[0]!
    const rows = listSolutions(workspace, only)
    if (firstSolution !== undefined && !rows.some(row => row.name === firstSolution)) {
      return fail(action, 'DESIGN_NOT_FOUND', `requirement ${only.id} has no solution ${JSON.stringify(firstSolution)}: leave "solution" out to continue its current one, pick one of its solutions, or continue first and then start a new one with \`${REQUIREMENT_TOOL}\` {"action":"solution","solution":${JSON.stringify(firstSolution)}}`,
        { solutions: rows })
    }
    const own = deps.store.ownBinding(caller.id)
    // Without a solution named: the one this conversation already holds of that requirement, else the one it last
    // worked on there, the chosen one, the most recently changed one (`defaultSolution`). A name the Kit refuses (a
    // binding made before the name rule) is never continued.
    const held = own !== undefined && own.origin !== 'inherited' && own.design === only.id && own.workspace === workspace
      && solutionRule(solutionOf(own)) === undefined ? solutionOf(own) : undefined
    const solution = firstSolution ?? held ?? defaultSolution(workspace, only, deps.store.lastSolution(caller.id, workspace, only.id), rows)
    // Continuing what this conversation already holds keeps it, unless another conversation took it over since: then
    // this explicit continue takes it back (a new binding time). A binding it only inherited (a side conversation
    // opened from another one) is not its own: an explicit continue binds it anew, so it takes the solution over.
    const keep = held === solution && await deps.store.takenOver(caller.id) === undefined
    // Without a solution named, a solution another conversation is working on right now is never taken from it: this
    // conversation gets a solution of its own, started from that solution's newest node (each conversation on its own
    // solution, one writer each). Taking a solution over needs its name.
    const holder = firstSolution !== undefined || keep ? undefined : await runningElsewhere(deps, caller, workspace, only.id, solution)
    if (holder !== undefined) return ownSolution(deps, caller, action, origin, workspace, only, rows, solution, holder, done)
    try {
      const binding = keep ? deps.store.bindingFor(caller.id) ?? own : await bindTo(deps, caller.id, workspace, only, origin, { variant: solution })
      const others = listSolutions(workspace, only)
      return done(binding, others.length > 1 ? { solutions: others } : {})
    } catch (error) {
      return unavailable(action, error)
    }
  }
  // Several match: which one the user means is the lead's (or the person's) decision, never the runtime's. Nothing is
  // created or bound, and a bound conversation stays where it is; the candidates and the exact calls come back.
  const candidates = matches.map(r => summaryOf(workspace, r, deps)).slice(0, MAX_ROWS)
  const ask = interactive ?? (await deps.mode()) === 'user-directed'
  return fail(action, 'DESIGN_AMBIGUOUS', ambiguousMessage(matches.length, ask), { candidates, choices: [...candidates.map(c => c.id), NEW_CHOICE] })
}

/**
 * The refusal of a `continue` whose query matches several requirements (`DESIGN_AMBIGUOUS`; the candidates come with
 * it). Nothing changed.
 * @param ask - somebody can be asked (User-Directed mode, or the person in the workbench).
 */
export function ambiguousMessage(count: number, ask: boolean): string {
  return ask
    ? `${count} requirements match; nothing was bound or changed. Ask the user which one to continue, or whether to start a new requirement, then call ${CONTINUE_CALL} or ${NEW_CALL}`
    : `${count} requirements match; nothing was bound or changed. Nobody can be asked now: pick the one the user means from the candidates by its id and call ${CONTINUE_CALL}, `
      + `or, if the user means none of them, start a new one: ${NEW_CALL}`
}

async function head(deps: ActionDeps, workspace: string, binding: DesignBinding | undefined, caller: Caller): Promise<HeadNode | null> {
  let files = headOf(workspace, binding?.design)
  if (files?.node === undefined && binding !== undefined) {
    // HEAD names no existing solution (a tree made before solutions were named, or nothing committed on HEAD's): the
    // requirement's current solution answers.
    const record = readDesign(workspace, binding.design)
    const solution = record === undefined ? undefined : defaultSolution(workspace, record)
    const node = solution === undefined ? undefined : solutionHead(workspace, binding.design, solution)
    if (solution !== undefined && node !== undefined) files = { branch: solution, node }
  }
  if (files?.node === undefined) return null
  const base: HeadNode = { node_id: files.node, ...(files.branch === undefined ? {} : { branch: files.branch }) }
  try {
    const kit = await deps.kitHead?.(workspace, binding, caller)
    // Only the Kit's answer for this very node (an older Kit reads another tree: its answer is not this requirement's).
    if (kit !== undefined && kit.node_id === files.node) return { ...kit, ...base }
  } catch { /* the files' answer stands */ }
  return base
}

// ------------------------------------------------------------------------------------------------ automatic registration

/**
 * The fallback fields of a requirement nobody named: the conversation's first user message, cut to a name
 * (`NAME_MAX`), kept as the statement (`STATEMENT_MAX`) and cut to its one-line summary (`title`, `spec`: the earlier
 * names of the name and the summary).
 */
export function autoFields(firstMessage: string | undefined, now: Date): { title: string; spec: string; name: string; statement: string } {
  const text = normalizeText(firstMessage)
  if (text === '') {
    const name = `Requirement ${now.toISOString().slice(0, 16).replace('T', ' ')}`
    return { title: name, spec: '', name, statement: '' }
  }
  const name = clip(text, NAME_MAX)
  return { title: name, spec: clip(text, SPEC_MAX), name, statement: statementText(firstMessage) }
}

/**
 * Before a write of an unbound conversation: register a new requirement for it (fallback fields) and bind its lead to
 * the requirement's first solution (`auto`).
 * @param unanswered - the conversation was asked to choose a requirement and wrote again without choosing.
 * @param given - the name and statement, when the Host knows them.
 */
export async function autoRegister(deps: ActionDeps, caller: Caller, firstMessage: () => Promise<string | undefined>,
                                   unanswered = false, given?: RequirementFields): Promise<DesignBinding | undefined> {
  const existing = deps.store.bindingFor(caller.id)
  if (existing !== undefined) return existing
  if (caller.workspace === undefined || !isAbsolute(caller.workspace)) return undefined
  const fields = given ?? autoFields(await firstMessage(), deps.now())
  // Bound while the first message was read (the person chose in the workbench, or the lead did): that choice stands.
  const chosen = deps.store.bindingFor(caller.id)
  if (chosen !== undefined) return chosen
  // Registered only once its working folder is ready: a folder that cannot be made leaves no registration behind; nor
  // does a binding that appears while it is made (then that one stands, and nothing of this one is left).
  const record = createDesign(deps, caller.workspace, { name: fields.name, statement: fields.statement,
    by: given === undefined ? 'user' : undefined, root: caller.root, source: null }, false)
  try {
    return await bindTo(deps, caller.root, caller.workspace, record, 'auto', { variant: FIRST_SOLUTION }, { write: true, unanswered })
  } catch (error) {
    if (error instanceof BoundMeanwhile) return error.binding
    throw error
  }
}

// ------------------------------------------------------------------------------------------------ the choice before the first write

/** Most requirements a refusal or the session context lists. */
export const CHOICE_ROWS = 12

/**
 * What an unbound conversation can do in a workspace that has requirements, as the refusals and notices say it: its
 * commands run in the runtime's read-only sandbox until it has chosen.
 */
export const READ_ONLY_RULE = 'Until it has chosen, this conversation\'s commands run read-only: reading works as usual; nothing can be written.'
/** What else read-only changes where PowerShell starts in ConstrainedLanguage (it cannot write its policy probe to
 *  temp): the runtime's UTF-8 setting fails and cmdlets print in the console's code page. The published runtime does
 *  this on Windows; the desktop app and the portable bundle give the probe a folder (desktop/patches, "Read-only
 *  PowerShell"). So the texts say it only once a result has shown it (`withoutPreambleResult`). */
export const CONSTRAINED_NOTE = 'PowerShell runs in constrained language then: cmdlets work, .NET method calls do not, '
  + 'and non-ASCII text printed by cmdlets may come out garbled; the Kit\'s JSON and the `requirement` tool are unaffected.'
/** `READ_ONLY_RULE`, with `CONSTRAINED_NOTE` where PowerShell is constrained. */
export function readOnlyRule(constrained = false): string {
  return constrained ? `${READ_ONLY_RULE} ${CONSTRAINED_NOTE}` : READ_ONLY_RULE
}
/**
 * The refusal of a file tool's write outside the workspace of a conversation that has not chosen (`DESIGN_SCOPE`): the
 * file sandbox refused it, and choosing would not change that (a bound conversation writes inside its working folder
 * only), so it counts for nothing and the text does not send the model to choose for it. `binding`: the conversation
 * chose while the call ran (its result came after), so the text names the working folder it has now.
 */
export function outsideWriteText(paths: readonly string[], workspace: string, binding?: Pick<DesignBinding, 'dir'>): string {
  const named = paths.length === 0 ? 'This file' : paths.map(path => `'${path}'`).join(', ')
  const head = `${named} ${paths.length > 1 ? 'are' : 'is'} outside this conversation's workspace ${workspace}; nothing was written. `
  if (binding !== undefined) {
    return `${head}This conversation's file tools may not write outside its working folder${binding.dir === undefined ? '' : ` ${binding.dir}`}: `
      + 'write the file inside it, or leave it out.'
  }
  return `${head}This conversation's file tools may not write outside its working folder, and that stays so after it has chosen a `
    + 'requirement, so choosing one would not make this call work. Write the file inside the working folder once this conversation '
    + 'has a requirement, or leave it out.'
}
/** The same where the person chose the conversation's mode themselves (Workspace Write or Full access): the plugin
 *  holds nothing read-only there, and only the file tools are refused. */
export const OWN_MODE_RULE = 'Until it has chosen, this conversation\'s file writes are refused; its commands run in the permission mode the user chose.'
/** The line an unbound conversation's shell result gets when the read-only sandbox blocked a write in it. */
export const BLOCKED_LINE = '[os-optics: this conversation has not chosen a requirement, so its commands run read-only; the write above was blocked]'
/** The same for a helper of such a conversation. */
export const HELPER_BLOCKED_LINE = '[os-optics: the lead of this conversation has not chosen a requirement, so its commands run read-only; the write above was blocked]'
const STATUS_WORDS: Readonly<Record<DesignSummary['status'], string>> = Object.freeze({
  active: 'in progress', idle: 'idle', delivered: 'delivered', historical: 'read-only',
})

function choiceRow(row: DesignSummary, index: number, detail: boolean): string {
  const statement = clip(row.spec, 160)
  const tail = detail ? ` [${STATUS_WORDS[row.status]}; last activity ${row.updated_at === '' ? 'unknown' : row.updated_at.slice(0, 16).replace('T', ' ')} UTC]` : ''
  return `${index + 1}. ${row.id} ${JSON.stringify(row.title)}${statement === '' ? '' : `: ${statement}`}${tail}`
}

/** The refused steps of a lead after which the runtime starts a new requirement itself (`CHOICE_REFUSALS_*`). */
export function choiceLimit(mode: DesignMode | undefined): number {
  return mode === 'autonomous' ? CHOICE_REFUSALS_AUTONOMOUS : CHOICE_REFUSALS_USER_DIRECTED
}

const requirementCount = (rows: readonly DesignSummary[]): string => {
  const own = rows.filter(row => row.status !== 'historical').length
  return own === 1 ? 'one' : String(own)
}

/**
 * What a lead needs to choose: the list (name, statement summary, status, last activity), the two exact answers, what
 * it may read first, what runs until it has chosen, and how to decide in the design mode in force.
 * @param options - `short`: for a command's result (no reading advice and no rule: the result's own line says it);
 *   `readOnly`: false where the person chose the conversation's mode (`OWN_MODE_RULE`).
 */
function choiceBody(rows: readonly DesignSummary[], mode: DesignMode | undefined, options: { short?: boolean; readOnly?: boolean; constrained?: boolean } = {}): string[] {
  const own = rows.filter(row => row.status !== 'historical')
  const shown = own.slice(0, CHOICE_ROWS)
  const lines = shown.map((row, index) => choiceRow(row, index, true))
  if (own.length > shown.length) lines.push(`(${own.length - shown.length} more: ${LIST_CALL} shows all.)`)
  if (rows.some(row => row.status === 'historical')) {
    lines.push(`(The workspace also has History, read-only records made before requirements; \`${REQUIREMENT_TOOL}\` {"action":"derive","source":"${LEGACY_DESIGN}","name":"<short name>"} adopts it as a new requirement.)`)
  }
  lines.push(`To continue one of them, call ${CONTINUE_CALL}`)
  lines.push('Continuing a requirement that another conversation is working on right now gives this conversation its own solution of it; the other conversation keeps its solution.')
  lines.push(`To start a new requirement, call ${NEW_CALL}`)
  if (options.short !== true) {
    lines.push(`You may read before you choose: \`${REQUIREMENT_TOOL}\` {"action":"show","requirement":"<id from the list>"} gives a requirement's statement, `
      + 'solutions and newest node; for one that has nodes, `os-optics-kit node status --requirement <id>` gives its solutions, milestones and metrics.')
    lines.push(options.readOnly === false ? OWN_MODE_RULE : readOnlyRule(options.constrained))
  }
  const decide = 'Decide from the user\'s own words and the record. Taking an existing requirement up again is normal: a task outlives the conversation that started it.'
  lines.push(mode === 'user-directed'
    ? `${decide} If the user's message does not settle which one, ask the user one short question and end your turn with it; the user can also choose in the workbench.`
    : mode === 'autonomous'
      ? `${decide} Nobody can be asked now: continue the requirement the user means, otherwise start a new one.`
      : `${decide} If the user's message does not settle which one: in User-Directed mode ask the user one short question and end your turn with it; in Autonomous mode continue the requirement the user means, otherwise start a new one.`)
  return lines
}

/**
 * The refusal of a write of a conversation's lead that has not chosen a requirement, in a workspace that already has
 * requirements (`REQUIREMENT_CHOICE`). The same text at every refusal, until the lead chooses.
 * @param rows - the workspace's requirements, most recently changed first (the historical row included, if any).
 * @param options - `mode`: the design mode in force; `readOnly`: false where the person chose the conversation's mode;
 *   `constrained`: read-only PowerShell is constrained on this Host (`CONSTRAINED_NOTE`).
 */
export function choiceMessage(rows: readonly DesignSummary[], options: { mode?: DesignMode | undefined; readOnly?: boolean; constrained?: boolean } = {}): string {
  return [
    `This conversation has not chosen a requirement yet, and this workspace already has ${requirementCount(rows)}. Nothing ran and no file was changed. `
      + 'Which requirement this conversation serves is your decision as its lead; choose before writing:',
    ...choiceBody(rows, options.mode, { readOnly: options.readOnly !== false, constrained: options.constrained === true }),
    'Then run this call again. Writes are refused until this conversation has a requirement.',
  ].join('\n')
}

/**
 * The refusal of a helper's write in a conversation whose lead has not chosen a requirement (`REQUIREMENT_CHOICE`). A
 * helper can make neither answer, so the text holds no call: only what to tell its lead, and to stop writing.
 */
export function helperChoiceMessage(rows: readonly DesignSummary[], options: { readOnly?: boolean; constrained?: boolean } = {}): string {
  return [
    `The lead of this conversation has not chosen a requirement yet, and this workspace already has ${requirementCount(rows)}. Nothing ran and no file was changed.`,
    HELPER_TOLD,
    options.readOnly === false ? OWN_MODE_RULE : readOnlyRule(options.constrained),
  ].join('\n')
}

/** What a helper is told to do about a conversation without a requirement: no call (it could make none of them). */
const HELPER_TOLD = `You are a helper: you cannot make this choice, and the \`${REQUIREMENT_TOOL}\` tool refuses it for a helper. Tell your lead that it must choose a requirement before `
  + 'anything can be written, and stop writing until it has. The runtime has given your lead the list.'

/**
 * What a shell command's result gets when the read-only sandbox of a conversation without a requirement blocked a
 * write in it (after the command's own output, instead of the runtime's escalation hint): the lead the list and the
 * two exact calls, shortened for a result; a helper what to tell its lead. `lastResort`: the runtime has just started a
 * requirement for the conversation (its notice follows); `bound`: the conversation chose while the command ran.
 */
export function blockedWriteText(rows: readonly DesignSummary[], options: { mode?: DesignMode | undefined; helper?: boolean
  outcome?: 'choose' | 'last-resort' | 'bound'; subject?: 'command' | 'call' } = {}): string {
  const outcome = options.outcome ?? 'choose'
  const subject = options.subject ?? 'command'
  if (outcome === 'last-resort') {
    return '[os-optics: this conversation had not chosen a requirement, so its commands ran read-only and the write above was blocked. '
      + 'As the last resort the runtime has now started a new requirement for it, named from the user\'s first message (the notice that follows says '
      + `how to correct that), and its commands can write again: run the ${subject} again]`
  }
  if (outcome === 'bound') {
    return `[os-optics: this conversation had not chosen a requirement when this ${subject} ran, so it ran read-only and the write was blocked. `
      + `It has a requirement now and its commands can write again: run the ${subject} again]`
  }
  if (options.helper === true) return [HELPER_BLOCKED_LINE, HELPER_TOLD].join('\n')
  return [BLOCKED_LINE, ...choiceBody(rows, options.mode, { short: true }), 'Then run the command again.'].join('\n')
}

/**
 * The notice a lead gets, once, when a helper of its conversation was refused a write because the conversation has no
 * requirement: the choice is the lead's, so the list and the answers go to it.
 */
export function choiceNotice(rows: readonly DesignSummary[], mode: DesignMode | undefined, locale: MarkerLocale, constrained = false): unknown {
  const text = [
    `OS Optics requirement choice: a helper of this conversation tried to write, but this conversation has no requirement yet, so nothing was written. This workspace already has ${requirementCount(rows)}. `
      + 'Only you, its lead, can choose; your helpers cannot write until you have:',
    ...choiceBody(rows, mode, { constrained }),
    'Then tell your helpers to go on. Writes of this conversation, your helpers\' included, are refused until it has a requirement.',
  ].join('\n')
  return noticeOf(text, SWITCH_SUMMARY[locale].choice)
}

// ------------------------------------------------------------------------------------------------ the session context and the switch marker

/** The runtime-context entry naming the requirement, solution and working folder (right after the runtime's working directory). */
export const FOLDER_CONTEXT = 'os-optics:design-working-folder'
export const FOLDER_CONTEXT_ORDER_AFTER = 'WORKING_DIRECTORY'

/**
 * The runtime-context text of an agent. Bound: its requirement, solution and working folder. Unbound: the workspace's
 * requirements (`rows`: id, name and statement summary; no status or time, so the text only changes when the list
 * does) and the rule to bind first.
 * @param rows - the workspace's requirements for an unbound agent (undefined: unknown, the short rule only).
 * @param options - `helper`: a helper of the conversation; `readOnly`: false where the person chose the conversation's
 *   mode (its commands do not run read-only); `constrained`: read-only PowerShell is constrained on this Host (`CONSTRAINED_NOTE`).
 */
export function folderContextText(store: DesignBindings, agentId: string | undefined, rows?: readonly DesignSummary[],
                                  options: { helper?: boolean; readOnly?: boolean; constrained?: boolean } = {}): string {
  if (agentId === undefined) return ''
  try {
    const binding = store.bindingFor(agentId)
    const dir = effectiveFolder(store, agentId)
    if (binding !== undefined && dir !== undefined) {
      const record = readDesign(binding.workspace, binding.design)
      return `Requirement: ${binding.design}${record === undefined ? '' : ` (${JSON.stringify(nameOf(record))})`}, solution ${solutionOf(binding)}. `
        + `Working folder: ${dir}. Shell commands without a workdir and relative file paths run there; the `
        + `workspace ${binding.workspace} stays readable by absolute path.`
    }
    if (binding !== undefined) return ''
    const folder = 'Design work runs in the working folder of the bound solution; leave the shell workdir out and use relative paths for project files.'
    const constrained = options.constrained === true ? ` ${CONSTRAINED_NOTE}` : ''
    if (options.helper === true) {
      const rule = rows !== undefined && rows.some(row => row.status !== 'historical') && options.readOnly !== false
        ? ` Until then its commands run read-only: reading works as usual; nothing can be written.${constrained}` : ''
      return `This conversation has no requirement yet; its lead binds one with the \`${REQUIREMENT_TOOL}\` tool before design work is written.${rule} ${folder}`
    }
    const own = (rows ?? []).filter(row => row.status !== 'historical')
    if (rows === undefined || own.length === 0) {
      return `This conversation has no requirement yet${rows === undefined ? '' : ', and this workspace has none'}. Before the first command or file write of design work, `
        + `bind one: ${NEW_CALL}. A first write without it registers a requirement named from the user's first message. ${folder}`
    }
    const shown = own.slice(0, CHOICE_ROWS)
    return [
      `This conversation has no requirement yet. Requirements of this workspace (${own.length}):`,
      ...shown.map((row, index) => choiceRow(row, index, false)),
      ...(own.length > shown.length ? [`(${own.length - shown.length} more: ${LIST_CALL} shows all.)`] : []),
      (options.readOnly === false
        ? 'Until this conversation has chosen, its file writes are refused. '
        : `Until this conversation has chosen, its commands run read-only: reading works as usual, the Kit's read commands included; nothing can be written.${constrained} `)
        + `To write, choose with the \`${REQUIREMENT_TOOL}\` tool: ${CONTINUE_CALL} to continue the one the user means, or ${NEW_CALL} for a new one. `
        + `When it is unclear which one the user means, ask the user; when nobody can be asked (Autonomous mode), start a new one. ${folder}`,
    ].join('\n')
  } catch {
    return ''
  }
}

/** The source kind of the switch marker (a notice message of the conversation's lead). */
export const SWITCH_KIND = 'os-optics-requirement-switch'

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    /** The conversation moved to another requirement or solution, the runtime started a requirement for it, or its
     *  lead must choose one (a helper was refused a write). */
    'os-optics-requirement-switch': { kind: 'os-optics-requirement-switch'; form: 'notice'; summary: string }
  }
}

/** The languages the marker's one line is written in (the workbench tells the Host which one it shows). */
export type MarkerLocale = 'en' | 'zh'

/**
 * The marker's one line, as the chat shows it. The only Host strings a person reads; `test/unit/vocabulary.test.ts`
 * checks them with the client's dictionaries.
 */
export const SWITCH_SUMMARY: Readonly<Record<MarkerLocale, Readonly<Record<'requirement' | 'solution' | 'unanswered' | 'choice', string>>>> = Object.freeze({
  en: Object.freeze({
    requirement: 'Now working on requirement "{name}", solution {solution}',
    solution: 'Switched to solution {solution} of requirement "{name}"',
    unanswered: 'No requirement was chosen: started the new requirement "{name}", solution {solution}',
    choice: 'A requirement must be chosen before this conversation can write',
  }),
  zh: Object.freeze({
    requirement: '现在处理需求「{name}」，方案 {solution}',
    solution: '已切换到需求「{name}」的方案 {solution}',
    unanswered: '未选择需求：已新建需求「{name}」，方案 {solution}',
    choice: '此对话需要先选定需求才能写入',
  }),
})

/** A notice message of the lead (the chat shows `summary` as one line). */
function noticeOf(text: string, summary: string): unknown {
  const message = { role: 'user', id: randomUUID(), content: [Object.freeze({ type: 'text', text })], source: Object.freeze({ kind: SWITCH_KIND, form: 'notice', summary }) }
  Object.freeze(message.content)
  return Object.freeze(message)
}

/** What a binding change is to the chat: nothing, another solution of the same requirement, or another requirement. */
export function switchKind(change: Pick<BindingChange, 'before' | 'after' | 'unanswered'>): 'requirement' | 'solution' | 'unanswered' | undefined {
  if (change.unanswered) return 'unanswered'
  const { before, after } = change
  if (before === undefined) return undefined
  if (before.workspace !== after.workspace || before.design !== after.design) return 'requirement'
  return solutionOf(before) === solutionOf(after) ? undefined : 'solution'
}

/**
 * The switch marker of a binding change, or undefined when it is none (a first binding the assistant made itself, or
 * the same solution bound again).
 * @param names - the names of the requirements before and after (their ids when unknown).
 * @param options - `answered`: the person chose in the workbench for a conversation that had no requirement and was
 *   asked to choose or is inside its turn: the lead is told, although a first binding is otherwise no switch.
 */
export function switchNotice(change: BindingChange, names: { before?: string | undefined; after?: string | undefined }, locale: MarkerLocale,
                             options: { answered?: boolean } = {}): unknown {
  const answered = options.answered === true && change.before === undefined && change.origin === 'user'
  const kind = switchKind(change) ?? (answered ? 'requirement' : undefined)
  if (kind === undefined) return undefined
  const { before, after } = change
  const name = names.after ?? after.design
  const solution = solutionOf(after)
  const summary = SWITCH_SUMMARY[locale][kind].replace('{solution}', () => solution).replace('{name}', () => name)
  const now = `requirement ${after.design} (${JSON.stringify(name)}), solution ${solution}`
  const folder = after.dir === undefined ? '' : ` Its working folder is ${after.dir}: shell commands without a workdir and relative file paths run there.`
  const who = change.origin === 'user' ? ' The user chose this in the workbench.' : ''
  let text: string
  const rename = `\`${REQUIREMENT_TOOL}\` {"action":"rename","name":"<short name>","statement":"<what is to be designed>"}`
  if (kind === 'unanswered') {
    text = `OS Optics requirement: this conversation kept writing without choosing a requirement, so as the last resort the runtime started a new one: ${now}, `
      + `named from the user's first message. Nobody chose it, so it may be the wrong one; the existing requirements are untouched.${folder} `
      + `If the user's request belongs to an existing requirement, continue that one now: ${CONTINUE_CALL} (${LIST_CALL} shows them). `
      + `If it is new, give it a proper name and statement: ${rename}.`
  } else {
    const was = before === undefined ? '' : ` Before, it worked on requirement ${before.design}${names.before === undefined ? '' : ` (${JSON.stringify(names.before)})`}, solution ${solutionOf(before)}, which stays as it is.`
    // A requirement the person just started from the line has a placeholder name and statement (the first message);
    // one the person picked or wrote is the user's requirement, and no notice invites the lead to rewrite it.
    const correct = !answered ? ''
      : change.placeholder === true ? ` It was started with the user's first message as its name and statement: if they do not say what is to be designed, correct them: ${rename}.`
        : ' Its statement is the user\'s requirement and is changed only when the user asks.'
    text = `OS Optics requirement switch: this conversation now works on ${now}.${who}${folder} Every command and file write from here on belongs to it.${was}${correct}`
  }
  return noticeOf(text, summary)
}

// ------------------------------------------------------------------------------------------------ the model tool

/** The `requirement` tool's parameters (JSON Schema, the runtime's supported subset). */
export const TOOL_PARAMETERS = {
  type: 'object',
  properties: {
    action: { type: 'string', enum: [...TOOL_ACTIONS], description: 'What to do.' },
    requirement: { type: 'string', description: 'continue/show/rename: a requirement id from list (show and rename default to the bound one).' },
    query: { type: 'string', description: 'continue: words of the requirement the user means (its name or statement).' },
    name: { type: 'string', description: `new/derive/rename: a short name the user would recognise (at most ${NAME_MAX} characters).` },
    statement: { type: 'string', description: `new/derive/rename: what is to be designed, in full: the user's requirements with their numbers and units (at most ${STATEMENT_MAX} characters).` },
    solution: { type: 'string', description: 'solution: the name of the solution to start or to return to (lowercase letters, digits, . _ -; optional). new/continue/derive: the solution to work on (optional).' },
    from: { type: 'string', description: 'solution: where a new solution starts: "requirement" (from nothing, the default), "current" (the newest node of the solution you are on) or a node id.' },
    source: { type: 'string', description: 'derive: the requirement id to start from (optionally id@node), or "legacy" for the workspace\'s History (read-only records made before requirements).' },
  },
  required: ['action'],
} as const

export const TOOL_DESCRIPTION = 'The requirement this conversation works on, and its solution. A requirement is what is to be '
  + 'designed (a short name and the full statement); it owns one design tree. A solution is a named line of development '
  + 'answering it, with its own working folder; a node is one recorded state of a solution. Every Kit, Engine and '
  + 'workspace-script command you run already works in the bound requirement and writes the bound solution (the runtime '
  + 'sets DSH_OSO_DESIGN_*; never set them yourself) and runs in the solution\'s working folder (binding.working_folder, '
  + 'also DSH_OSO_DESIGN_DIR; scripts/ is linked there): leave the shell workdir out and write files only inside that '
  + 'folder. Reading the tree: a bare `os-optics-kit node log`, `HEAD` and `HEAD~n` mean your bound solution\'s own '
  + 'line (before its first node: the node it starts from and that node\'s ancestors, which belong to the solution it was '
  + 'started from; nothing when it starts from the requirement); name another solution to read it (`node log <solution>`). '
  + 'Bind before the first write: in a workspace that already has requirements the writes of an unbound '
  + 'conversation are refused with the list until its lead has chosen (file reads and the lookups the refusal names are '
  + 'not; any other shell command counts as a write); in an empty workspace the first '
  + 'write registers a requirement named from the user\'s first message. Answering a question needs no requirement. '
  + 'Actions: current; list (the workspace\'s '
  + 'requirements: name, statement, status); new {name, statement, solution?} (always a new requirement, even for a '
  + 'familiar statement; you name it and record the statement in full); continue {requirement | query, solution?} (an '
  + 'existing requirement the user means; without "solution" you get the solution you last worked on there, else the '
  + 'chosen or most recently changed one, and when another conversation is working on that solution right now you get a '
  + 'new solution of your own started from its newest node, as the answer says; when several requirements match nothing '
  + 'is bound and you get the candidates: in User-Directed mode ask the user one short question, in Autonomous mode '
  + 'continue the one the user means by its id, or start a new one when the user means none of them); solution '
  + '{solution?, from?} (start a new solution of the bound requirement from "requirement", from "current" or from a node '
  + 'id, or return to an existing one by its name; a taken name comes back with a suffix; one solution has one writer at a '
  + 'time); derive {source, name, statement?} (a new requirement built on another one or on "legacy", the workspace\'s '
  + 'History, keeping provenance); rename {name?, statement?, requirement?} (correct the name or the statement; an '
  + 'earlier statement is kept as a dated revision); show {requirement?} (read-only summary, solutions and newest node; '
  + 'never changes the binding).'

/** The alias tool's parameters: the same, plus the earlier action and parameter names. */
export const ALIAS_PARAMETERS = {
  type: 'object',
  properties: {
    ...TOOL_PARAMETERS.properties,
    action: { type: 'string', enum: [...ACCEPTED_ACTIONS], description: 'What to do (variant: the earlier name of solution with from "current").' },
    design: { type: 'string', description: 'Earlier name of requirement.' },
    title: { type: 'string', description: 'Earlier name of name (new/derive).' },
    spec: { type: 'string', description: 'Earlier name of statement.' },
    base: { type: 'string', description: 'Earlier name of from (a node id).' },
  },
  required: ['action'],
} as const

export const ALIAS_DESCRIPTION = `Earlier name of the \`${REQUIREMENT_TOOL}\` tool, kept for one release: the same actions and `
  + `answers. Use \`${REQUIREMENT_TOOL}\`.`

const ARGUMENT_NAMES = ['requirement', 'design', 'query', 'name', 'title', 'statement', 'spec', 'solution', 'from', 'base', 'source'] as const

function argsOf(args: unknown): ActionRequest | string {
  const record = (args ?? {}) as Record<string, unknown>
  const action = record.action
  if (!ACCEPTED_ACTIONS.includes(action as ToolAction)) return `action must be one of ${TOOL_ACTIONS.join(', ')}`
  const out: Record<string, unknown> = { action }
  for (const name of ARGUMENT_NAMES) {
    const value = record[name]
    if (value === undefined || value === null) continue
    if (typeof value !== 'string') return `${name} must be a string`
    if (value.length > (name === 'statement' || name === 'spec' ? 2 * STATEMENT_MAX : 2000)) return `${name} is too long`
    out[name] = value
  }
  return out as unknown as ActionRequest
}

/**
 * What the model reads of an action's result: the same facts in the words Requirement, Solution and Node only (the
 * route's answer keeps its wire names).
 */
export function toolDocument(value: unknown): unknown {
  if (value === null || typeof value !== 'object' || typeof (value as { action?: unknown }).action !== 'string') return value
  const result = value as ActionResult
  const row = (d: DesignSummary): Record<string, unknown> => ({
    id: d.id, name: d.title, statement: d.statement ?? d.spec, status: STATUS_WORDS[d.status], updated_at: d.updated_at,
    ...(d.source === null ? {} : { derived_from: 'design' in d.source ? `${d.source.design}${d.source.node === undefined ? '' : `@${d.source.node}`}` : `${LEGACY_DESIGN}${d.source.node === undefined ? '' : `@${d.source.node}`}` }),
  })
  const solutions = (rows: readonly SolutionRow[] | undefined): Record<string, unknown> => (rows === undefined ? {} : {
    solutions: rows.map(r => ({ name: r.name, status: r.status, newest_node: r.head ?? null, ...(r.updated_at === undefined ? {} : { updated_at: r.updated_at }) })),
  })
  const action = result.action === 'variant' ? 'solution' : result.action
  if (!result.ok) {
    return {
      ok: false, action, error: result.error,
      ...(result.candidates === undefined ? {} : { requirements: result.candidates.map(row) }),
      ...(result.choices === undefined ? {} : { choices: result.choices }), ...solutions(result.solutions),
    }
  }
  const b = result.binding
  return {
    ok: true, action,
    binding: b === null ? null : {
      requirement: b.design, solution: solutionOf(b), ...(b.base === undefined ? {} : { from_node: b.base }),
      working_folder: b.dir ?? null, workspace: b.workspace, bound_by: b.origin, bound_at: b.bound_at,
    },
    ...(result.design === undefined ? {} : { requirement: row(result.design) }),
    ...(result.designs === undefined ? {} : { requirements: result.designs.map(row) }),
    ...solutions(result.solutions),
    ...(result.head === undefined ? {} : { newest_node: result.head === null ? null : {
      node_id: result.head.node_id, ...(result.head.branch === undefined ? {} : { solution: result.head.branch }),
      ...(result.head.message === undefined ? {} : { message: result.head.message }), ...(result.head.t === undefined ? {} : { t: result.head.t }),
      ...(result.head.nodes === undefined ? {} : { nodes: result.head.nodes }),
    } }),
    ...(result.solution === undefined ? {} : { started: result.solution.started, ...(result.solution.requested === undefined ? {} : { requested_solution: result.solution.requested }) }),
    ...(result.reused === true ? { reused: true } : {}),
    ...(result.note === undefined ? {} : { note: result.note }),
  }
}

// ------------------------------------------------------------------------------------------------ Host wiring

interface LiveAgent extends AgentRef { readonly status?: string; readonly ctx?: unknown }
interface ExecutionLike { readonly name: string; readonly arguments: unknown; readonly agent?: LiveAgent; readonly signal?: AbortSignal }
type PreDecision = { kind: 'allow' } | { kind: 'deny'; reason: string; info?: { name: string; code: string } }
  | { kind: 'cancel' } | { kind: 'ask'; reason?: string }
/** `tools/post-execute`'s decision, the part used here (dsh-tools `PostToolDecision`). */
type ContentBlockLike = { type: string; text?: string; [key: string]: unknown }
type PostDecision = { kind: 'accept'; content?: ContentBlockLike[]; value?: unknown; additionalContexts?: unknown[] }
  | { kind: 'block'; feedback: ContentBlockLike[]; info?: { name: string; code: string }; additionalContexts?: unknown[] }
/** A tool call's normalized result (dsh-tools `ToolExecutionResult`), the part used here. */
interface ExecutionResultLike {
  readonly isError: boolean
  readonly value?: unknown
  readonly content: readonly ContentBlockLike[]
  readonly error?: { readonly message?: string; readonly info?: { readonly name?: string; readonly code?: string } }
}
/** The sandbox-policy service (`ctx.sandboxPolicy`, dsh-sandbox-policy), the part used here. */
interface SandboxPolicyLike {
  readonly defaultMode?: string
  overrideOf?(session: unknown): string | undefined
  registerWritableRoot?(session: unknown, directory: string): () => void
}
type StepDecision = { kind: 'reject' } | { kind: 'enter'; messages: unknown[]; [key: string]: unknown }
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
  on(event: 'tools/post-execute', listener: (exec: ExecutionLike, result: ExecutionResultLike, next: () => Promise<PostDecision>) => Promise<PostDecision>): unknown
  on(event: 'working-directory/access', listener: (request: DirectoryAccess, next: () => Promise<string>) => Promise<string>): unknown
  on(event: 'agent/pre-step', listener: (payload: { agent: AgentRef; signal?: AbortSignal },
                                        next: () => Promise<StepDecision>) => Promise<StepDecision>): unknown
  inject(names: string[], callback: (ctx: {
    tools: { register(tool: ToolDefinitionLike): () => void }
    connection: { fetch: { register(route: FetchRoute): () => Promise<void> } }
    systemPrompt?: { context?(context: PromptContextLike): () => void; getContextOrder?(name: string): number }
    effect(execute: () => () => void): unknown
  }) => void): unknown
}

/** How the Host runs the Kit for `show` (from the team observer's launcher; absent: the ref files answer alone). */
export type KitHeadRunner = (workspace: string, env: NodeJS.ProcessEnv) => Promise<{ exit: number | string | null; stdout: string }>
/** How the Host runs one Kit command (`os-optics-kit <args>`) in a workspace, without a shell. */
export type KitHostRunner = (args: readonly string[], workspace: string, env: NodeJS.ProcessEnv) =>
  Promise<{ exit: number | string | null; stdout: string; stderr?: string }>

/**
 * Read the Kit's answer to `node solution start`: `{"solution": NAME, ...}` on stdout (exit 0), or a refusal
 * (`{"error": {"code", "message"}}`, on stderr). No answer at all, or a Kit that lacks the command: undefined.
 */
export function kitSolutionAnswer(done: { exit: number | string | null; stdout: string; stderr?: string }): KitSolutionAnswer | undefined {
  const answer = kitAnswer(done.stdout)
  if (done.exit === 0 && typeof answer?.solution === 'string') return { solution: answer.solution }
  const error = (kitAnswer(done.stderr ?? '')?.error ?? answer?.error) as { code?: unknown; message?: unknown } | undefined
  if (error === undefined || error === null || typeof error.message !== 'string' || kitLacksCommand(error)) return undefined
  return { refused: { ...(typeof error.code === 'string' ? { code: error.code } : {}), message: error.message.slice(0, 300) } }
}

export interface DesignBindingOptions {
  /** The design mode in force (`currentMode`). */
  mode?(): Promise<DesignMode>
  /** Runs `os-optics-kit node log HEAD --workspace <workspace>` with `env`. */
  kitLog?: KitHeadRunner
  /** Runs one Kit command with `env` (`node solution start`); absent: the Host registers solutions itself. */
  kit?: KitHostRunner
  readonly store?: DesignBindings
  now?(): Date
  newId?(): string
  /** Seeds new working folders (default: the Kit's `design_seed` module, `kitSeeder`). */
  readonly seed?: DesignSeeder
  /** The platform whose path rules the gate and the links follow (default: this process's). */
  readonly platform?: NodeJS.Platform
  /** Makes the managed links (default: `fs.symlinkSync`). */
  readonly link?: LinkMaker
  /** The temp folder of the conversations' commands (default: `os.tmpdir()`, which the runtime gives them). */
  readonly temp?: string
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
 * Register the store, the gate, the `requirement` tool (and its alias `design`), the session context and the route.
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
  const temp = options.temp ?? tmpdir()
  // A result has shown that read-only PowerShell runs in constrained language on this Host (`CONSTRAINED_NOTE`).
  let constrained = false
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
      // The shown requirement's binding (none: the unscoped tree), never the caller's own.
      const facts = { header: caller.header, root: caller.root, designEnv: store.envOf(binding) }
      const done = await options.kitLog!(workspace, hostCallEnv(env, facts))
      return done.exit === 0 ? kitLogHead(done.stdout) : undefined
    },
    kitSolution: options.kit === undefined ? undefined : async (binding, name, from, caller) => {
      // A host call in the caller's bound environment: its identity and the requirement the solution belongs to.
      const facts = { header: caller.header, root: caller.root, designEnv: store.envOf(binding) }
      const done = await options.kit!(['node', 'solution', 'start', name, '--from', from ?? 'requirement'], binding.workspace, hostCallEnv(env, facts))
      return kitSolutionAnswer(done)
    },
    firstMessage: root => firstMessage(root),
    switched: (change) => { onSwitch(change) },
  }
  // The workbench's language, as its last route request said (the marker's one line is written in it).
  let markerLocale: MarkerLocale | undefined
  const notices = new Map<string, unknown[]>()
  /** A lead's change of requirement or solution becomes one notice of its next step (the chat's marker). */
  const onSwitch = (change: BindingChange): void => {
    // The conversation is bound now: what the plugin held read-only gets its mode back, the lead first.
    try { restoreHeld(change.sessionId) } catch (error) { ctx.logger?.warn(`os-optics design binding: mode of ${change.sessionId}: ${errorText(error)}`) }
    // The choice is made (by the lead, by the person, or by the last resort): nothing of it stays pending.
    const asked = store.choiceOf(change.sessionId)
    store.settleChoice(change.sessionId)
    if (asked?.notice !== undefined) {
      const left = (notices.get(change.sessionId) ?? []).filter(notice => notice !== asked.notice)
      if (left.length > 0) notices.set(change.sessionId, left)
      else notices.delete(change.sessionId)
    }
    // The person chose in the workbench for a conversation without a requirement that was asked to choose, or whose lead
    // is inside its turn now (its plan may be another choice): the lead is told, although a first binding is no switch.
    const answered = change.before === undefined && change.origin === 'user'
      && (asked !== undefined || deps.running().includes(change.sessionId))
    if (store.rootOf(change.sessionId) !== change.sessionId || (switchKind(change) === undefined && !answered)) return
    const nameIn = (binding: DesignBinding | undefined): string | undefined => {
      if (binding === undefined) return undefined
      const record = readDesign(binding.workspace, binding.design)
      return record === undefined ? undefined : nameOf(record)
    }
    const after = nameIn(change.after)
    const notice = switchNotice(change, { before: nameIn(change.before), after }, localeFor(after), { answered })
    if (notice === undefined) return
    notices.set(change.sessionId, [...(notices.get(change.sessionId) ?? []), notice].slice(-MAX_PENDING_MARKERS))
  }
  /** The language of a marker: the workbench's, else that of the name it shows. */
  const localeFor = (name: string | undefined): MarkerLocale => markerLocale ?? (/[\u3400-\u9fff]/.test(name ?? '') ? 'zh' : 'en')
  const steps = new Map<string, number>()
  /** The pending choice of a conversation without a requirement, as the route tells the workbench. */
  const pendingChoice = async (root: string): Promise<RequirementChoice | undefined> => {
    const asked = store.choiceOf(root)
    if (asked === undefined || store.bindingFor(root) !== undefined) return undefined
    let mode: DesignMode | undefined
    try { mode = await deps.mode() } catch { mode = undefined }
    return { refusals: asked.refusals > 0 && asked.mode !== mode ? 0 : asked.refusals, limit: choiceLimit(mode) }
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
  /**
   * Conversations without a requirement whose binding the person is changing in the workbench right now (the route's
   * action, settled either way): the last resort waits for it, and the route waits for a registration in flight, so
   * neither overwrites the other.
   */
  const routing = new Map<string, Promise<void>>()
  // One registration per conversation, even when two of its agents (or the Host) write at once.
  const register = async (caller: Caller, unanswered = false, given?: RequirementFields): Promise<DesignBinding | undefined> => {
    let pending = registering.get(caller.root)
    if (pending === undefined) {
      pending = autoRegister(deps, caller, () => firstMessage(caller.root), unanswered, given).finally(() => registering.delete(caller.root))
      registering.set(caller.root, pending)
    }
    const bound = await pending
    if (bound !== undefined) {
      ctx.logger?.info?.(`os-optics design binding: conversation ${caller.root} is bound to requirement ${bound.design}, solution ${solutionOf(bound)}`)
    }
    return bound
  }
  store.useRegistrar(async (agent, fields) => register(callerOf(agent as LiveAgent), false, fields))

  const deny = (code: DesignGateCode | 'DESIGN_ENV_RESERVED', reason: string): PreDecision =>
    ({ kind: 'deny', reason, info: { name: DENIAL_INFO_NAME, code } })
  const titleOf = (binding: DesignBinding): string | undefined => {
    const record = readDesign(binding.workspace, binding.design)
    return record === undefined ? undefined : nameOf(record)
  }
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
    if (requirementLost(binding)) return deny('DESIGN_UNAVAILABLE', lostMessage(binding))
    if (dir === undefined || dir === '') {
      const file = join(designDir(binding.workspace, binding.design), DESIGN_FILE)
      return deny('DESIGN_UNAVAILABLE', unavailableMessage(binding.workspace, [file],
        `requirement ${binding.design} has no working folder (its registration ${file} is missing or unreadable); bind a requirement again: ${CONTINUE_CALL}, or ${NEW_CALL}`))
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
  // `ensure(parent)`), so its sandbox root (`workingDirectory.get`) is that folder. It still writes the requirement's
  // store (`<workspace>/.os-optics/designs/<id>/`) and may start a solution (`<workspace>/designs/<folder>/<solution>`),
  // as a helper did before: the conversation's workspace is granted to it as a writable root, once per live Session.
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

  // ---- the read-only hold: a conversation that has not chosen a requirement, in a workspace that has some, runs its
  // commands in the runtime's read-only sandbox until it chooses (os-optics-harness#49). Reads work as usual; a write
  // is blocked by the sandbox, and its result carries the choice. The Session's mode is the runtime's own override
  // (`setSandboxMode`, one `sandbox/mode` event), so the person's permission control shows it as Read Only.
  const sandboxPolicy = (): SandboxPolicyLike | undefined => service<SandboxPolicyLike>('sandboxPolicy')
  /** A Session's override (undefined: none, or no sandbox policy to ask). */
  const overrideOf = (session: unknown): SandboxMode | undefined => {
    try {
      const mode = sandboxPolicy()?.overrideOf?.(session)
      return isSandboxMode(mode) ? mode : undefined
    } catch { return undefined }
  }
  const defaultMode = (): SandboxMode | undefined => {
    const mode = sandboxPolicy()?.defaultMode
    return isSandboxMode(mode) ? mode : undefined
  }
  /** `setSandboxMode` of dsh-sandbox-policy: one `sandbox/mode` event on the Session's log (its next confined call). */
  const setMode = (id: string, session: unknown, mode: SandboxMode): boolean => {
    const append = (session as { append?: unknown } | null | undefined)?.append
    if (typeof append !== 'function') return false
    try {
      append.call(session, 'sandbox/mode', { mode })
      return true
    } catch (error) {
      ctx.logger?.warn(`os-optics design binding: could not switch ${id} to ${mode}: ${errorText(error)}`)
      return false
    }
  }
  /** A Session the plugin can switch: the live Agent's, else the loaded one's. */
  const sessionOf = (id: string): unknown => {
    let session: unknown
    try { session = agents()?.get(id)?.session } catch { session = undefined }
    if (session === undefined) {
      try { session = service<{ get(id: string): unknown }>('sessions')?.get(id) } catch { session = undefined }
    }
    return typeof (session as { append?: unknown } | undefined)?.append === 'function' ? session : undefined
  }
  const canHold = (): boolean => typeof sandboxPolicy()?.overrideOf === 'function'
  /**
   * Hold an unbound Session read-only before its call runs: only from `workspace-write` (the person's Read Only and
   * Full access stay theirs), never again in a conversation whose person changed the mode the plugin set, and a
   * read-only copied from a held Session (a helper at its start, a rewind or side child) is held as that Session's.
   * @returns whether the Session is held now.
   */
  const holdReadOnly = (agent: LiveAgent, root: string): boolean => {
    if (!canHold()) return false
    const id = agent.id
    const current = overrideOf(agent.session)
    if (store.holdOf(id) !== undefined) {
      if (current === 'read-only') return true
      // The person changed it (the composer's permission control): their choice stands for the conversation.
      store.release(id)
      store.keepOwnMode(root)
      ctx.logger?.info?.(`os-optics design binding: the permission mode of ${id} was changed to ${current ?? 'the default'}; conversation ${root} is not held read-only again`)
      return false
    }
    if (store.ownModeOf(root)) return false
    if (current === 'read-only') {
      const source = store.sourceOf(id)
      const from = source === undefined ? undefined : store.holdOf(source)
      if (from === undefined) return false
      store.hold(id, { root, before: from.before })
      return true
    }
    if ((current ?? defaultMode()) !== 'workspace-write') return false
    if (!setMode(id, agent.session, 'read-only')) return false
    store.hold(id, { root, before: current ?? null })
    ctx.logger?.info?.(`os-optics design binding: ${id} runs read-only until conversation ${root} chooses a requirement`)
    return true
  }
  /** Whether an unbound Session's commands run read-only (held now, or from its next call): what its texts say. */
  const readOnlyFor = (agent: AgentRef, root: string): boolean => {
    if (store.holdOf(agent.id) !== undefined) return true
    if (!canHold() || store.ownModeOf(root)) return false
    const mode = overrideOf(agent.session) ?? defaultMode()
    return mode === 'workspace-write' || mode === 'read-only'
  }
  /** A held Session gets its earlier mode back, unless the person changed it meanwhile. One that cannot be reached now
   *  keeps its hold until its next call. */
  const restoreSession = (id: string, hold: SandboxHold, session: unknown): void => {
    if (session === undefined) return
    if (overrideOf(session) === 'read-only') {
      const mode = hold.before ?? defaultMode() ?? 'workspace-write'
      if (!setMode(id, session, mode)) return
      ctx.logger?.info?.(`os-optics design binding: ${id} is back in ${mode}`)
    }
    store.release(id)
  }
  /** On binding (every path ends in `bindTo`): the lead first, so a helper started from now on copies its mode, then
   *  every helper the plugin held and every live helper that copied the lead's read-only at its start. */
  const restoreConversation = (root: string): void => {
    const lead = store.holdOf(root)
    const held = store.heldSessions().filter(([id, hold]) => hold.root === root && id !== root)
    if (lead === undefined && held.length === 0) return
    if (lead !== undefined) restoreSession(root, lead, sessionOf(root))
    for (const [id, hold] of held) restoreSession(id, hold, sessionOf(id))
    if (lead === undefined) return
    let live: readonly LiveAgent[] = []
    try { live = agents()?.list() ?? [] } catch { live = [] }
    for (const agent of live) {
      if (agent.id === root || store.rootOf(agent.id) !== root || held.some(([id]) => id === agent.id)) continue
      if (overrideOf(agent.session) === 'read-only') restoreSession(agent.id, { root, before: lead.before }, agent.session)
    }
  }
  const restoreHeld = (sessionId: string): void => {
    const root = store.rootOf(sessionId)
    if (store.bindingFor(root) !== undefined) restoreConversation(root)
  }

  /**
   * One refused write of a conversation without a requirement, in a workspace that has some: a helper's (it is told to
   * tell its lead; the lead is sent the choice once; it counts for nothing), or the lead's, counted per model step and
   * per design mode. `last-resort`: the lead was refused in `choiceLimit` separate steps and writes again.
   */
  const refuseWrite = (agent: LiveAgent, caller: Caller, rows: readonly DesignSummary[], mode: DesignMode | undefined): 'helper' | 'lead' | 'last-resort' => {
    let asked: PendingChoice = store.choiceOf(caller.root) ?? { refusals: 0 }
    if (caller.id !== caller.root) {
      if (asked.notice === undefined) {
        const notice = choiceNotice(rows, mode, localeFor(rows[0]?.title), constrained)
        store.noteChoice(caller.root, { ...asked, notice })
        notices.set(caller.root, [...(notices.get(caller.root) ?? []), notice].slice(-MAX_PENDING_MARKERS))
        ctx.logger?.info?.(`os-optics design binding: a helper of conversation ${caller.root} was refused a write; its lead is sent the choice of a requirement`)
      }
      return 'helper'
    }
    // Refused under another mode: that text told the lead something else (ask the user, or decide alone), so the
    // count starts again and the lead reads this mode's text at least once before the last resort.
    if (asked.refusals > 0 && asked.mode !== mode) {
      ctx.logger?.info?.(`os-optics design binding: the design mode of conversation ${caller.root} changed since its lead was refused; the count of refusals starts again`)
      asked = { ...asked, refusals: 0, step: undefined }
    }
    const step = steps.get(agent.id)
    const sameStep = asked.refusals > 0 && step !== undefined && asked.step === step
    if (sameStep || asked.refusals < choiceLimit(mode)) {
      if (!sameStep) {
        asked = { ...asked, refusals: asked.refusals + 1, step, mode }
        store.noteChoice(caller.root, asked)
        ctx.logger?.info?.(`os-optics design binding: the lead of conversation ${caller.root} is refused a write until it chooses a requirement (${asked.refusals} of ${choiceLimit(mode)})`)
      }
      return 'lead'
    }
    ctx.logger?.info?.(`os-optics design binding: the lead of conversation ${caller.root} wrote again after ${asked.refusals} refusals without choosing; a new requirement is started for it`)
    return 'last-resort'
  }
  const modeNow = async (): Promise<DesignMode | undefined> => { try { return await deps.mode() } catch { return undefined } }
  /** Whether a conversation without a requirement must choose: its workspace has requirements (and no registration of
   *  its own is under way). */
  const mustChoose = (caller: Caller): boolean => caller.workspace !== undefined && registering.get(caller.root) === undefined
    && listDesigns(caller.workspace).length > 0

  /** The calls that passed the gate while their Session was held (they run read-only), until their result comes. */
  const heldCalls = new WeakSet<object>()

  // The gate: no command sets the binding itself. A conversation without a requirement in a workspace that has some
  // runs read-only (above) until its lead chooses: its commands run, a file tool's write and a call that asks for
  // escalation are refused with the choice, a write the sandbox blocked gets it in its result (`tools/post-execute`).
  // In a workspace without requirements the first write registers one before it runs. A bound Session runs and writes
  // inside its working folder only, and not at all in a solution taken over. A folder that cannot be registered or made
  // refuses the call; nothing falls back to the workspace root.
  ctx.on('tools/pre-execute', async (exec, next) => {
    const command = (exec.arguments as { command?: unknown } | null)?.command
    const text = commandText(exec.name, exec.arguments)
    if (text !== undefined && overridesBindingEnv(text)) return deny('DESIGN_ENV_RESERVED', ENV_DENIAL)
    const agent = exec.agent
    if (agent === undefined) return next()
    try { await store.ensureBinding(agent) } catch (error) { ctx.logger?.warn(`os-optics design binding: lineage of ${agent.id}: ${errorText(error)}`) }
    const writes = FILE_WRITE_TOOLS.has(exec.name)
    const shell = isShellCall(exec.name, exec.arguments)
    const program = PROGRAM_TOOLS.has(exec.name)
    const bound = store.bindingFor(agent.id)
    if (bound !== undefined) {
      // Held read-only before a restart, or bound while it could not be reached: its mode comes back first.
      restoreHeld(agent.id)
      grantWorkspace(agent, bound)
      if (!shell && !writes) return next()
      if (shell || writtenPaths(exec.name, exec.arguments).length > 0) {
        const unusable = unusableSolutionMessage(bound)
        if (unusable !== undefined) return deny('DESIGN_UNAVAILABLE', unusable)
        const by = await store.takenOver(agent.id)
        if (by !== undefined) return deny('DESIGN_TAKEN_OVER', takenOverMessage(bound, by))
        const missing = await ready(bound)
        if (missing !== undefined) return missing
      }
      return outOfScope(exec, agent, bound, false) ?? next()
    }
    let caller: Caller | undefined
    try {
      caller = callerOf(agent)
    } catch (error) {
      ctx.logger?.warn(`os-optics design binding: no conversation for ${agent.id}: ${errorText(error)}`)
    }
    // The choice of a requirement, in a workspace that already has some: it is the lead's, made from the user's words
    // and the record. Until then the conversation's commands run read-only, and its writes are refused:
    // - A helper cannot choose: it is told to tell its lead and to stop writing, and the first time the lead is sent
    //   the choice as a notice of its next step. A helper's refusals count for nothing.
    // - The lead gets the list and the exact answers at every refusal. Every write of one model step gets the same
    //   refusal (a model that wrote several calls at once); each further step that writes without choosing is one
    //   more refusal.
    // - The last resort: the lead was refused in `choiceLimit` separate steps and writes again without choosing. The
    //   runtime then starts a new requirement, which changes no existing one, and says so to the lead and the person.
    if (caller !== undefined && mustChoose(caller)) {
      // Switched before its first confined call (a command or a file write), so a conversation that only answers or
      // chooses first is never switched at all.
      const held = (shell || writes) && holdReadOnly(agent, caller.root)
      const escalates = held && (exec.arguments as { sandbox_permissions?: unknown } | null)?.sandbox_permissions !== undefined
      // A program cannot run read-only as a shell command can, so it waits for the choice like a file write.
      const fileWrite = (writes || program) && isDesignWrite(exec.name, exec.arguments, caller.workspace, workingDirectory(agent, agent.session.header))
      if (!escalates && !fileWrite) {
        const decision = await next()
        // It runs read-only: its result is the hold's, also when the conversation chooses before the result comes back.
        if (held && decision.kind === 'allow') heldCalls.add(exec)
        return decision
      }
      const decision = await next()
      if (decision.kind === 'deny' || decision.kind === 'cancel' || exec.signal?.aborted === true) return decision
      const mode = await modeNow()
      // Bound meanwhile (another call of this conversation chose while this one waited): as a bound call.
      const late = store.bindingFor(agent.id)
      if (late !== undefined) return await ready(late) ?? outOfScope(exec, agent, late, false) ?? decision
      const rows = summaries(caller.workspace!, deps)
      const readOnly = held || readOnlyFor(agent, caller.root)
      const kind = refuseWrite(agent, caller, rows, mode)
      if (kind === 'helper') return deny('REQUIREMENT_CHOICE', helperChoiceMessage(rows, { readOnly, constrained }))
      if (kind === 'lead') return deny('REQUIREMENT_CHOICE', choiceMessage(rows, { mode, readOnly, constrained }))
      return lastResort(exec, agent, caller, decision)
    }
    // A workspace without requirements: nothing to choose, so nothing runs read-only. The first write registers a
    // requirement before it runs (`readOnlyCommand` tells a shell command that only reads, which registers nothing).
    const candidate = writes || program || (shell && typeof command === 'string' && !readOnlyCommand(command, { pwsh: exec.name === 'pwsh' }))
    if (!candidate || caller === undefined) return next()
    const decision = await next()
    if (decision.kind === 'deny' || decision.kind === 'cancel' || exec.signal?.aborted === true) return decision
    if (!isDesignWrite(exec.name, exec.arguments, caller.workspace, workingDirectory(agent, agent.session.header))) return decision
    const late = store.bindingFor(agent.id)
    if (late !== undefined) return await ready(late) ?? outOfScope(exec, agent, late, false) ?? decision
    return lastResort(exec, agent, caller, decision, false)
  })

  /**
   * Register a requirement for a conversation before a call runs: the last resort (`unanswered`), or the first one of a
   * workspace without requirements. The person choosing in the workbench right now comes first: the runtime starts
   * nothing over it. The call is then checked against the new folder.
   */
  const lastResort = async (exec: ExecutionLike, agent: LiveAgent, caller: Caller, decision: PreDecision, unanswered = true): Promise<PreDecision> => {
    const choosing = routing.get(caller.root)
    if (choosing !== undefined) {
      await choosing
      const chosen = store.bindingFor(agent.id)
      if (chosen !== undefined) return await ready(chosen) ?? outOfScope(exec, agent, chosen, false) ?? decision
    }
    let registered: DesignBinding | undefined
    try {
      registered = await register(caller, unanswered)
    } catch (error) {
      ctx.logger?.warn(`os-optics design binding: automatic registration for ${agent.id} failed: ${errorText(error)}`)
      const ws = caller.workspace!
      return deny('DESIGN_UNAVAILABLE', unavailableMessage(ws, [join(ws, WORK_ROOT), join(ws, DESIGN_STORE_DIR, DESIGNS_DIR)],
        `no requirement could be registered for it (${errorText(error)})`))
    }
    if (registered === undefined) return decision
    // With no workdir and relative paths the call runs in the new folder (the effective folder); an explicit workdir or
    // path outside it is denied, naming the folder.
    const now = store.bindingFor(agent.id) ?? registered
    return await ready(now) ?? outOfScope(exec, agent, now, now.origin === 'auto') ?? decision
  }

  // Every PowerShell result, whatever the hold: in a read-only sandbox (the plugin's hold, the person's own Read Only)
  // Windows PowerShell runs in ConstrainedLanguage, so the runtime's UTF-8 preamble fails before every command, and its
  // two error records go from the result (`withoutPreambleErrors`): a finished call's, one moved to the background at
  // its timeout (`promoted`), and its later `job_output` reads. Everything else stays; elsewhere nothing matches.
  //
  // A held conversation's result. The call ran read-only (marked before it ran, `heldCalls`; or its Session is still
  // held): its conversation may have chosen meanwhile (the lead's own `continue` in the same step, the person's click),
  // which gives the mode back before the result comes here.
  // - A shell command whose write the read-only sandbox blocked (`blockedWrite`: a failed command with a denial in any
  //   language; an exit 0 only for a path inside the workspace), or a file tool the file sandbox refused: the runtime's
  //   escalation hint goes (nobody can approve it), the choice comes in its place, and the write counts as one refused
  //   step, as a refusal before the call does. A file write outside the workspace (temp) is refused after choosing too:
  //   its own text, and it counts for nothing.
  // - A failed shell command whose every denial names paths outside the workspace and temp (`shellDenial`: the Kit's
  //   `mode set` refused the person's settings file) would be refused after choosing too: the command's own text stays
  //   (only the escalation hint goes), and it counts for nothing.
  ctx.on('tools/post-execute', async (exec, result, next) => {
    const decision = await next()
    const agent = exec.agent
    const ranHeld = heldCalls.delete(exec)
    const clean = withoutPreambleResult(exec.name, result, decision)
    if (clean !== decision) constrained = true
    if (agent === undefined || (!ranHeld && store.holdOf(agent.id) === undefined)) return clean
    if (decision.kind !== 'accept' || decision.content !== undefined || decision.value !== undefined) return clean
    const shell = isShellCall(exec.name, exec.arguments)
    const confined = shell && !result.isError && (result.value as { sandbox?: { mode?: unknown } } | undefined)?.sandbox?.mode === 'read-only'
    const content = clean.kind === 'accept' && clean.content !== undefined ? clean.content : result.content
    const more = decision.additionalContexts === undefined ? {} : { additionalContexts: decision.additionalContexts }
    let caller: Caller
    try { caller = callerOf(agent) } catch { return clean }
    const workspace = caller.workspace
    if (workspace === undefined) return clean
    const api = pathApi(platform)
    const own = workingDirectory(agent, agent.session.header) ?? workspace
    let blocked = false
    let outside: string[] = []
    if (shell) {
      const workdir = (exec.arguments as { workdir?: unknown } | null)?.workdir
      const cwd = typeof workdir === 'string' && workdir.trim() !== '' ? api.resolve(own, workdir) : own
      const command = (exec.arguments as { command?: unknown } | null)?.command
      const denial = confined ? shellDenial(result.value, { workspace, cwd, platform, temp, command: typeof command === 'string' ? command : undefined }) : 'none'
      if (denial === 'outside') {
        const kept = withoutEscalationHint(content)
        return kept.some((block, index) => block.text !== content[index]?.text) ? { kind: 'accept', content: kept, ...more } : clean
      }
      blocked = denial === 'blocked'
    } else if (result.isError && FILE_WRITE_TOOLS.has(exec.name) && SANDBOX_REFUSALS.has(String(result.error?.info?.code ?? ''))) {
      blocked = true
      const paths = writtenPaths(exec.name, exec.arguments)
      if (paths.length > 0 && paths.every(path => !insideFolder(workspace, api.resolve(own, path), platform))) outside = paths
    }
    if (!blocked) return clean
    if (outside.length > 0) {
      return { kind: 'block', feedback: [{ type: 'text', text: outsideWriteText(outside, workspace, store.bindingFor(agent.id)) }], info: { name: DENIAL_INFO_NAME, code: 'DESIGN_SCOPE' }, ...more }
    }
    const subject = shell ? 'command' : 'call'
    const answer = (text: string): PostDecision => (shell
      ? { kind: 'accept', content: [...withoutEscalationHint(content), { type: 'text', text: `\n${text}` }], ...more }
      : { kind: 'block', feedback: [{ type: 'text', text }], info: { name: DENIAL_INFO_NAME, code: 'REQUIREMENT_CHOICE' }, ...more })
    if (store.bindingFor(agent.id) !== undefined) return answer(blockedWriteText([], { outcome: 'bound', subject }))
    const mode = await modeNow()
    const rows = summaries(workspace, deps)
    const kind = refuseWrite(agent, caller, rows, mode)
    if (kind === 'helper') return answer(shell ? blockedWriteText(rows, { helper: true }) : helperChoiceMessage(rows, { constrained }))
    if (kind === 'lead') return answer(shell ? blockedWriteText(rows, { mode }) : choiceMessage(rows, { mode, constrained }))
    // The last resort, after the write was blocked: the conversation gets a requirement now, and the call is run again.
    const choosing = routing.get(caller.root)
    if (choosing !== undefined) await choosing
    if (store.bindingFor(agent.id) !== undefined) return answer(blockedWriteText([], { outcome: 'bound', subject }))
    try {
      if (await register(caller, true) !== undefined) return answer(blockedWriteText([], { outcome: 'last-resort', subject }))
    } catch (error) {
      ctx.logger?.warn(`os-optics design binding: automatic registration for ${agent.id} failed: ${errorText(error)}`)
    }
    return answer(shell ? blockedWriteText(rows, { mode }) : choiceMessage(rows, { mode, constrained }))
  })

  // Each step of an agent: its number (the choice above is asked within one step), and a lead's pending switch markers.
  ctx.on('agent/pre-step', async (payload, next) => {
    const decision = await next()
    const id = payload.agent.id
    if (decision.kind !== 'enter') return decision
    steps.set(id, (steps.get(id) ?? 0) + 1)
    // A background PowerShell's completion notice carries its output, as `job_output` would (`withoutPreambleResult`).
    const messages = withoutPreambleNotices(decision.messages)
    const pending = notices.get(id)
    if (pending === undefined || pending.length === 0 || payload.signal?.aborted === true) {
      return messages === decision.messages ? decision : { ...decision, messages: [...messages] }
    }
    notices.delete(id)
    return { ...decision, messages: [...messages, ...pending] }
  })

  // The session context: a bound agent's requirement, solution and working folder; an unbound one's workspace list
  // (id, name, statement summary, newest first: the text changes only when the list does) and the rule to bind first.
  const contextRows = new Map<string, { at: number; version: number; rows: DesignSummary[] }>()
  const rowsOf = (workspace: string): DesignSummary[] => {
    const cached = contextRows.get(workspace)
    const now = Date.now()
    // Reused for a few seconds (a request reads it at every step), never across a registration this Host wrote.
    if (cached !== undefined && cached.version === registrations && now - cached.at < CONTEXT_ROWS_TTL_MS) return cached.rows
    const rows = listDesigns(workspace).reverse().map((record): DesignSummary => ({
      id: record.id, title: nameOf(record), spec: record.spec !== '' ? record.spec : clip(statementOf(record), SPEC_MAX),
      status: 'idle', updated_at: '', source: record.source,
    }))
    contextRows.set(workspace, { at: now, version: registrations, rows })
    return rows
  }
  const contextText = (agent: AgentRef | undefined): string => {
    if (agent === undefined) return ''
    try {
      if (store.bindingFor(agent.id) !== undefined) return folderContextText(store, agent.id)
      const caller = callerOf(agent as LiveAgent)
      const rows = caller.workspace === undefined ? undefined : rowsOf(caller.workspace)
      return folderContextText(store, agent.id, rows, { helper: caller.id !== caller.root, readOnly: readOnlyFor(agent, caller.root), constrained })
    } catch {
      return folderContextText(store, agent.id)
    }
  }
  ctx.inject(['systemPrompt'], (child) => {
    const prompt = child.systemPrompt
    if (typeof prompt?.context !== 'function') return
    let order = 105
    try { order = (prompt.getContextOrder?.(FOLDER_CONTEXT_ORDER_AFTER) ?? 100) + 5 } catch { /* the default */ }
    prompt.context({ name: FOLDER_CONTEXT, order, interpolate: false, text: context => contextText(context.agent) })
  })

  // The model tool, under its name `requirement` and its earlier name `design` (the same actions; what the model reads
  // of an answer is `toolDocument`, in the words Requirement, Solution and Node).
  ctx.inject(['tools'], (child) => {
    const execute = async (args: unknown, exec: ExecutionLike): Promise<unknown> => {
      const agent = exec.agent
      const parsed = argsOf(args)
      const action = (typeof parsed === 'string' ? 'current' : parsed.action)
      if (agent === undefined) return fail(action, 'NOT_A_CONVERSATION', `the ${REQUIREMENT_TOOL} tool works for an agent of a conversation`)
      if (typeof parsed === 'string') return fail(action, 'DESIGN_INVALID', `${parsed}; for example ${LIST_CALL}`)
      await store.ensureBinding(agent)
      return runAction(deps, callerOf(agent), parsed, 'agent')
    }
    const render = (_args: unknown, value: unknown): { type: 'text'; text: string }[] => [{ type: 'text', text: JSON.stringify(toolDocument(value)) }]
    child.tools.register({ name: DESIGN_TOOL, description: ALIAS_DESCRIPTION, parameters: ALIAS_PARAMETERS as unknown as Record<string, unknown>,
                           output: { schema: {}, render }, execute })
    child.tools.register({ name: REQUIREMENT_TOOL, description: TOOL_DESCRIPTION, parameters: TOOL_PARAMETERS as unknown as Record<string, unknown>,
                           output: { schema: {}, render }, execute })
  })

  ctx.inject(['connection'], (child) => {
    const json = (status: number, body: unknown): Response => Response.json(body, { status, headers: { 'cache-control': 'no-store' } })
    const refuse = (status: number, code: DesignBindingErrorCode, message: string, candidates?: readonly DesignSummary[],
                    state: Pick<DesignBindingError, 'binding' | 'design'> = {}): Response =>
      json(status, { schema: DESIGN_BINDING_SCHEMA, v: 1, error: { code, message }, ...(candidates === undefined ? {} : { candidates }), ...state } satisfies DesignBindingError)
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
          if (parsed.locale !== undefined) markerLocale = /^zh/i.test(parsed.locale) ? 'zh' : 'en'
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
      // A new name or statement changes no binding: it is taken while the conversation works too. So is the first
      // requirement of a conversation that has none: nothing changes under running work, and a person who answers
      // the pending choice must not have to wait for the turn to end.
      const mutating = request.action !== 'status' && request.action !== 'list' && request.action !== 'rename'
      const wasUnbound = store.bindingFor(id) === undefined
      // The last resort is registering a requirement for this conversation right now: the request is answered against
      // the binding that registration leaves (a click never overwrites it, nor it the click).
      const inFlight = mutating ? registering.get(id) : undefined
      if (inFlight !== undefined) {
        try { await inFlight } catch { /* the registration failed: the conversation is still unbound */ }
      }
      const unbound = store.bindingFor(id) === undefined
      const name = request.name ?? request.title
      /** What the conversation is bound to now, as the answers and the refusals tell the page. */
      const state = (): Pick<DesignBindingAnswer, 'binding' | 'design' | 'lost'> => {
        const binding = store.bindingFor(id)
        if (binding === undefined) return {}
        if (requirementLost(binding)) return { binding, lost: true }
        return { binding, design: summaryOf(binding.workspace, readDesign(binding.workspace, binding.design)
          ?? { schema: DESIGN_SCHEMA, v: 1, id: binding.design, title: binding.design, spec: '', created_at: binding.bound_at,
               updated_at: binding.bound_at, created_by: { root: '' }, source: null }, deps, true) }
      }
      // A click made for a conversation without a requirement that has one now: it came after the last resort's
      // registration, or it is the nameless "Start a new requirement" of a page that has not seen the binding yet.
      if (mutating && !unbound && (wasUnbound || (request.action === 'new' && name === undefined))) {
        return refuse(409, 'CHOICE_SETTLED', 'this conversation got a requirement before this request; nothing else was changed', undefined, state())
      }
      if (mutating && !unbound && (live?.status === 'running' || deps.running().some(other => other !== id && store.descendsFrom(other, id)))) {
        return refuse(409, 'DESIGN_BUSY', 'the conversation is working; change its requirement or solution between turns', undefined, state())
      }
      const statement = request.statement ?? request.spec
      const action: ActionRequest = request.action === 'status' ? { action: 'current' }
        : request.action === 'variant' ? { action: 'variant', solution: request.variant ?? request.solution, from: request.from ?? request.base }
          : request.action === 'solution' ? { action: 'solution', solution: request.solution ?? request.variant, from: request.from ?? request.base }
            : request.action === 'derive' ? { action: 'derive', source: request.design, name, statement, base: request.base, solution: request.solution }
              : request.action === 'rename' ? { action: 'rename', requirement: request.design, name, statement }
                : { action: request.action, requirement: request.design, name, statement, solution: request.solution,
                    // "Start a new requirement" as the person's answer to a pending choice: named from the first message.
                    ...(request.action === 'new' && name === undefined && unbound && store.choiceOf(id) !== undefined ? { fallbackName: true } : {}) }
      // While an unbound conversation's binding is chosen here, its last resort waits (see `routing`).
      const pending = mutating && unbound ? runAction(deps, caller, action, 'user', true) : undefined
      if (pending !== undefined) {
        const settled = pending.then(() => undefined, () => undefined).finally(() => { if (routing.get(id) === settled) routing.delete(id) })
        routing.set(id, settled)
      }
      const result = await (pending ?? runAction(deps, caller, action, 'user', true))
      if (!result.ok) {
        const { code, message } = result.error
        const settled = code === 'CHOICE_SETTLED'
        const status = code === 'DESIGN_NOT_FOUND' ? 404 : settled || code === 'DESIGN_BUSY' || code === 'DESIGN_AMBIGUOUS' ? 409 : 400
        return refuse(status, code, message, result.candidates, settled || code === 'DESIGN_BUSY' ? state() : {})
      }
      const answer: DesignBindingAnswer = {
        schema: DESIGN_BINDING_SCHEMA, v: 1, kind: request.action, rootSessionId: id,
        ...state(),
        ...(request.action === 'list' ? { designs: result.designs ?? [] } : {}),
      }
      const choice = await pendingChoice(id)
      return json(200, choice === undefined ? answer : { ...answer, choice })
    }
  })
  return store
}
