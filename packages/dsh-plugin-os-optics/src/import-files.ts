/**
 * Files of the in-app import (contract C3) on the plugin Host: the preflight of a folder the user chose, the request
 * file written atomically for the launcher, and the status, report and continuation records read back afterwards.
 *
 * The older folder is only ever read here (a few directory listings and `versions.lock.json`); no credential file is
 * opened. Everything the plugin writes lives in this OS Optics' own data folder: the request under `oso/run/`, and
 * `continued.json` plus its journal (and after an undo `undo-tidy.json`, `undo-models.json`) under `oso/i/<n>/`.
 */
import { randomUUID } from 'node:crypto'
import {
  closeSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, realpathSync, renameSync, rmSync,
  statSync, writeFileSync,
} from 'node:fs'
import { basename, dirname, isAbsolute, join, normalize, relative, resolve, sep } from 'node:path'
import {
  CONTINUED_FILE, IMPORT_ID, IMPORTS_REL, JOURNAL_FILE, NOT_ORDINARY, REJECTED_REL, REQUEST_REL, REQUEST_SCHEMA, ROLLBACK_STATUS_FILE,
  SESSION_ID, TIDY_FILE, UNDO_MODELS_FILE, WORKSPACE_LIST_REL, isRollbackRefusal, parseRollbackRefusal, parseStatus, parseUndoModels,
  reportWorkspace, summarizeReport,
  type ContinuationState, type ImportLang, type ImportRequestFile, type ImportStatusFile, type ImportStatusView,
  type LatestImport, type PreflightResult, type Shell,
} from './import-contract.ts'

/** A headless record older than this was left behind (the launcher's HEADLESS_STALE_S). */
const HEADLESS_STALE_MS = 600_000

export interface ImportEnv {
  /** `OS_OPTICS_DATA_DIR`: this OS Optics' data folder; without it the import is unavailable. */
  readonly dataDir: string | undefined
  readonly shell: Shell
}

/**
 * The Host environment the launcher sets for the plugin.
 * @param env - process environment.
 * @returns the data folder (absolute) and the shell.
 */
export function importEnv(env: Readonly<Record<string, string | undefined>>): ImportEnv {
  const raw = env.OS_OPTICS_DATA_DIR
  const dataDir = raw !== undefined && raw !== '' && isAbsolute(raw) ? resolve(raw) : undefined
  return { dataDir, shell: env.OS_OPTICS_SHELL === 'desktop' ? 'desktop' : 'portable' }
}

function readJson(file: string): unknown {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as unknown
  } catch {
    return undefined
  }
}

/** How often a rename over a file another process has open is tried again on Windows, and how long between tries. */
export const RENAME_RETRIES = 10
export const RENAME_RETRY_MS = 25
/** What Windows answers a rename over a file that another process has open without delete sharing (as Python opens files). */
const SHARING_CODES: ReadonlySet<string> = new Set(['EPERM', 'EACCES', 'EBUSY'])

/** How {@link writeJsonAtomic} replaces the target (the platform's own calls by default; tests pass theirs). */
export interface AtomicWriteOptions {
  readonly platform?: NodeJS.Platform
  readonly rename?: (from: string, to: string) => void
  /** Blocks for `ms` milliseconds. */
  readonly wait?: (ms: number) => void
  /** Flushes the new file to the disk; `false`: do not wait for the disk (a file a restart makes anew). */
  readonly sync?: ((fd: number) => void) | false
}

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

/**
 * Write JSON atomically: a temporary file in the same folder, then a rename over the target, so a reader (the
 * launcher's 1 s loop, or a start) sees either the old file or the complete new one. The new file is on the disk before
 * it takes the name: otherwise a power loss soon after can leave an empty file, or one of NUL bytes, and the old is gone.
 *
 * On Windows the rename fails while another process has the target open for reading (a Kit command or the Viewer
 * reading `design.json`; the Kit retries its own replaces for the same reason): it is tried again a few times,
 * `RENAME_RETRY_MS` apart, before the error is given up.
 * @param file - target path.
 * @param value - JSON value.
 */
export function writeJsonAtomic(file: string, value: unknown, options: AtomicWriteOptions = {}): void {
  mkdirSync(dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`
  const rename = options.rename ?? renameSync
  const tries = (options.platform ?? process.platform) === 'win32' ? RENAME_RETRIES : 1
  try {
    const text = `${JSON.stringify(value, null, 1)}\n`
    const fd = openSync(tmp, 'wx')
    try {
      writeFileSync(fd, text, 'utf8')
      if (options.sync !== false) (options.sync ?? fsyncSync)(fd)
    } finally {
      closeSync(fd)
    }
    for (let attempt = 1; ; attempt++) {
      try {
        rename(tmp, file)
        break
      } catch (error) {
        if (attempt >= tries || !SHARING_CODES.has(String((error as NodeJS.ErrnoException).code))) throw error
        ;(options.wait ?? sleepSync)(RENAME_RETRY_MS)
      }
    }
  } catch (error) {
    rmSync(tmp, { force: true })
    throw error
  }
}

const isDir = (p: string): boolean => {
  try { return statSync(p).isDirectory() } catch { return false }
}
const isFile = (p: string): boolean => {
  try { return statSync(p).isFile() } catch { return false }
}

/** Path comparison as the platform sees it (case-insensitive on Windows and macOS default volumes is not assumed). */
function canonical(p: string): string {
  let real: string
  try { real = realpathSync.native(p) } catch { real = resolve(p) }
  return process.platform === 'win32' ? real.toLowerCase() : real
}

/** Whether `child` is `parent` or lies inside it (a name such as `..old` directly inside is inside). */
function within(child: string, parent: string): boolean {
  const rel = relative(parent, child)
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))
}

/** Whether `a` and `b` are the same folder or one contains the other. */
export function sameOrNested(a: string, b: string): boolean {
  const x = canonical(a)
  const y = canonical(b)
  return within(x, y) || within(y, x)
}

/**
 * The data folder of a chosen folder, by the launcher's own rule (`import_source_data`): an OS Optics folder (with
 * `versions.lock.json`, `app/` and `data/`) imports its `data/`; a data folder has `dsh/` and `oso/` or `agents/`.
 * @param source - absolute folder.
 * @returns the data folder and which kind the choice was, or undefined.
 */
export function importSourceData(source: string): { data: string; kind: 'bundle' | 'data' } | undefined {
  let data = source
  let kind: 'bundle' | 'data' = 'data'
  if (isFile(join(source, 'versions.lock.json')) && isDir(join(source, 'data')) && isDir(join(source, 'app'))) {
    data = join(source, 'data')
    kind = 'bundle'
  }
  if (isDir(data) && isDir(join(data, 'dsh')) && (isDir(join(data, 'oso')) || isDir(join(data, 'agents')))) return { data, kind }
  return undefined
}

function alive(pid: unknown): boolean {
  const n = typeof pid === 'number' ? pid : typeof pid === 'string' ? Number(pid) : NaN
  if (!Number.isSafeInteger(n) || n <= 0 || n === process.pid) return false
  try {
    process.kill(n, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/**
 * Whether an OS Optics start seems to run from a data folder: its workbench record names two live processes, or a
 * fresh headless record names a live one (the launcher's `data_in_use`, without the HTTP probe; the launcher checks
 * again before it imports).
 * @param data - data folder.
 * @returns true when it seems in use.
 */
export function dataInUse(data: string): boolean {
  const run = join(data, 'oso', 'run')
  const record = readJson(join(run, 'launcher.json')) as { pid?: unknown; workbench_pid?: unknown } | undefined
  if (record !== undefined && alive(record.pid) && alive(record.workbench_pid)) return true
  let names: string[] = []
  try { names = readdirSync(run) } catch { return false }
  for (const name of names) {
    const m = /^headless-(\d+)\.json$/.exec(name)
    if (m === null) continue
    try {
      const age = Date.now() - statSync(join(run, name)).mtimeMs
      if (age < HEADLESS_STALE_MS && alive(Number(m[1]))) return true
    } catch { /* gone */ }
  }
  return false
}

function countEntries(dir: string, test: (name: string, full: string) => boolean): number {
  try { return readdirSync(dir).filter(name => test(name, join(dir, name))).length } catch { return 0 }
}

/** A session log the runtime writes (`session.v<n>.jsonl`, `.zstd` when compressed); the highest generation is in use. */
const SESSION_LOG = /^session\.v([0-9]+)\.jsonl(\.zstd)?$/
/** How much of a log is read for its header line (the first line). */
const HEADER_BYTES = 64 * 1024

/** The header line of a plain session log (only its first bytes are read), or undefined. */
function logHeader(file: string): { cwd?: unknown } | undefined {
  let fd: number | undefined
  try {
    fd = openSync(file, 'r')
    const buffer = Buffer.alloc(HEADER_BYTES)
    const n = readSync(fd, buffer, 0, HEADER_BYTES, 0)
    const text = buffer.subarray(0, n).toString('utf8')
    const end = text.indexOf('\n')
    if (end < 0) return undefined
    const parsed = JSON.parse(text.slice(0, end)) as { type?: unknown; cwd?: unknown }
    return parsed.type === 'session' ? parsed : undefined
  } catch {
    return undefined
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

/**
 * Where a stored conversation was started (its immutable header `cwd`): from its plain log, else (a compressed one)
 * the runtime's projection cache of it, as the launcher reads it. `null`: the folder holds no log, so it is no
 * conversation (the launcher skips it too).
 */
function conversationFolder(data: string, sessionDir: string, sessionId: string): string | undefined | null {
  let logs: { gen: number; name: string }[] = []
  try {
    logs = readdirSync(sessionDir).flatMap((name) => {
      const m = SESSION_LOG.exec(name)
      return m === null ? [] : [{ gen: Number(m[1]), name }]
    })
  } catch { return undefined }
  const log = logs.sort((a, b) => b.gen - a.gen)[0]
  if (log === undefined) return null
  if (!log.name.endsWith('.zstd')) {
    const cwd = logHeader(join(sessionDir, log.name))?.cwd
    if (typeof cwd === 'string' && cwd !== '') return cwd
  }
  const cache = readJson(join(data, 'dsh', 'storages', 'session_projcache', 'sessions', `${sessionId}.json`)) as
    { record?: { identity?: { cwd?: unknown } } } | undefined
  const cwd = cache?.record?.identity?.cwd
  return typeof cwd === 'string' && cwd !== '' ? cwd : undefined
}

/** The launcher's record of the places a data folder's own workspace has had (WORKSPACE_LOCATIONS). */
const WORKSPACE_LOCATIONS_REL = 'oso/workspace-locations.json'
/** Workspace list versions the launcher reads (WORKSPACE_STORAGE_VERSIONS); any other is imported as a plain file. */
/** Version 3 (DSH 0.4.0): a record names its default environment, whose first resource is its folder. */
const WORKSPACE_LIST_VERSIONS: readonly unknown[] = [2, 3]

/** A path's comparison key, as the launcher's `_path_key` (normalized; case-insensitive on Windows). */
function pathKey(p: string): string {
  const n = isAbsolute(p) ? resolve(p) : normalize(p)
  return process.platform === 'win32' ? n.toLowerCase() : n
}

/** The launcher's `os.path.realpath` (links resolved as far as the path exists). */
function realPath(p: string): string {
  try { return realpathSync.native(p) } catch { /* not there: resolve its parent */ }
  const parent = dirname(resolve(p))
  return parent === resolve(p) ? resolve(p) : join(realPath(parent), basename(p))
}

function lexists(p: string): boolean {
  try { lstatSync(p); return true } catch { return false }
}

/** The places a data folder's own workspace has had, newest first (the launcher's `workspace_locations`). */
function workspaceLocations(data: string): string[] {
  const found = (readJson(join(data, WORKSPACE_LOCATIONS_REL)) as { locations?: unknown } | undefined)?.locations
  return Array.isArray(found) ? found.filter((p): p is string => typeof p === 'string' && p !== '') : []
}

/**
 * The record paths of a workspace list in the launcher's order (`_workspace_records`): `workspaceIds` first, then
 * the rest. Undefined for a file that is not the known format (the launcher then imports it as a plain file).
 */
function workspaceListPaths(doc: unknown): string[] | undefined {
  const d = doc as { unit?: { name?: unknown; version?: unknown }; tables?: { workspaces?: unknown; environments?: unknown }; global?: { workspaceIds?: unknown } } | undefined
  const records = d?.tables?.workspaces
  if (typeof d !== 'object' || d === null || typeof d.unit !== 'object' || d.unit === null || d.unit.name !== 'workspace'
    || !WORKSPACE_LIST_VERSIONS.includes(d.unit.version) || typeof records !== 'object' || records === null || Array.isArray(records)
    || typeof d.global !== 'object' || d.global === null) return undefined
  const table = records as Record<string, unknown>
  const environments = (d.unit.version === 3 ? d.tables?.environments : undefined) as Record<string, unknown> | undefined
  /** A record's folder: its own `path` (version 2, or a record the runtime rewrites at its next start), else its environment's first resource. */
  const folderOf = (rec: { path?: unknown; defaultEnvironmentId?: unknown }): string | undefined => {
    if (typeof rec.path === 'string') return rec.path
    const environment = typeof rec.defaultEnvironmentId === 'string' && typeof environments === 'object' && environments !== null
      ? environments[rec.defaultEnvironmentId] as { resources?: unknown } | undefined : undefined
    const first = Array.isArray(environment?.resources) ? environment.resources[0] as { kind?: unknown; path?: unknown } | undefined : undefined
    return first?.kind === 'dir' && typeof first.path === 'string' ? first.path : undefined
  }
  const folders: Record<string, string> = {}
  for (const [id, r] of Object.entries(table)) {
    const rec = r as { path?: unknown; defaultEnvironmentId?: unknown; sessionIds?: unknown } | null
    if (typeof rec !== 'object' || rec === null || (rec.sessionIds !== undefined && !Array.isArray(rec.sessionIds))) return undefined
    const folder = folderOf(rec)
    if (folder === undefined) return undefined
    folders[id] = folder
  }
  const ids = Array.isArray(d.global.workspaceIds) ? d.global.workspaceIds.filter((i): i is string => typeof i === 'string' && i in table) : []
  const order = [...ids, ...Object.keys(table).filter(i => !ids.includes(i))]
  return order.map(i => folders[i]!)
}

/**
 * Earlier places of a data folder's own workspace that no record names (`missing_places`; data folders of OS Optics
 * 1.0 keep no WORKSPACE_LOCATIONS): list records whose folder no longer exists and whose last two names are
 * `<data folder name>/workspace` (a moved or renamed OS Optics folder), less the `known` keys (which it extends).
 */
function missingPlaces(paths: readonly string[], folder: string, known: Set<string>): string[] {
  const tail = [pathKey(basename(folder)), pathKey('workspace')]
  const found: string[] = []
  for (const path of paths) {
    const names = resolve(path).split(sep).filter(n => n !== '')
    if (isAbsolute(path) && names.length >= 2 && !known.has(pathKey(path))
      && pathKey(names[names.length - 2]!) === tail[0] && pathKey(names[names.length - 1]!) === tail[1] && !lexists(path)) {
      found.push(path)
      known.add(pathKey(path))
    }
  }
  return found
}

/**
 * Which older conversations the import continues here, by the launcher's own rule (`summarize_import` with
 * `workspace_list_places` and `older_sessions`): a conversation belongs when its folder lies in an older root (the
 * older data folder, and the OS Optics folder around a `data` folder with `versions.lock.json` beside it), or is an
 * earlier place of a workspace that no longer exists (recorded in either data folder's WORKSPACE_LOCATIONS, or a
 * workspace-list record ending in `<data folder name>/workspace` whose folder is gone: a moved or renamed OS Optics
 * folder). As in the launcher, the roots are only the older data folder, and no earlier place applies, when the
 * import cannot merge the workspace lists (the older folder has none, or either is not the known format).
 * @param target - this OS Optics' data folder.
 * @param source - the older data folder.
 * @returns whether a conversation started in a folder is continued here.
 */
export function olderConversationRule(target: string, source: string): (cwd: string) => boolean {
  const fallback = [realPath(source)]
  const incoming = isFile(join(source, WORKSPACE_LIST_REL)) ? workspaceListPaths(readJson(join(source, WORKSPACE_LIST_REL))) : undefined
  const targetFile = join(target, WORKSPACE_LIST_REL)
  const targetExists = isFile(targetFile)
  const targetPaths = targetExists ? workspaceListPaths(readJson(targetFile)) : undefined
  let roots = fallback
  const places = new Set<string>()
  if (incoming !== undefined && (!targetExists || targetPaths !== undefined)) {
    roots = [...fallback, ...(basename(source) === 'data' && isFile(join(dirname(source), 'versions.lock.json')) ? [realPath(dirname(source))] : [])]
    const known = new Set([pathKey(realPath(join(target, 'workspace'))), pathKey(realPath(join(source, 'workspace')))])
    const gone = (list: readonly string[]): string[] => {
      const out = list.filter(p => !known.has(pathKey(p)) && !lexists(p))
      for (const p of out) known.add(pathKey(p))
      return out
    }
    const sourcePlaces = gone(workspaceLocations(source))
    const dataPlaces = gone(workspaceLocations(target))
    const guessedSource = missingPlaces(incoming, source, known)
    const guessedData = targetPaths === undefined ? [] : missingPlaces(targetPaths, target, known)
    for (const p of [...sourcePlaces, ...dataPlaces, ...guessedSource, ...guessedData]) places.add(pathKey(p))
  }
  return cwd => roots.some(r => insideFolder(cwd, r)) || places.has(pathKey(cwd))
}

/**
 * Older conversations: those the import continues here (`belongs`, the launcher's rule) and the rest (other folders
 * the older OS Optics also worked in), which are carried over as they are but not continued. A log whose folder
 * cannot be read counts with the rest.
 */
function countConversations(data: string, belongs: (cwd: string) => boolean): { here: number; other: number } {
  const root = join(data, 'dsh', 'sessions')
  const counts = { here: 0, other: 0 }
  let projects: string[] = []
  try { projects = readdirSync(root) } catch { return counts }
  for (const project of projects) {
    let names: string[] = []
    try { names = readdirSync(join(root, project)) } catch { continue }
    for (const name of names) {
      const dir = join(root, project, name)
      if (!SESSION_ID.test(name) || !isDir(dir)) continue
      const cwd = conversationFolder(data, dir, name)
      if (cwd === null) continue
      if (cwd !== undefined && belongs(cwd)) counts.here += 1
      else counts.other += 1
    }
  }
  return counts
}

/**
 * Check a folder the user chose, without writing anything.
 * @param env - this data folder and shell.
 * @param source - the folder as typed or picked.
 * @returns what was found, or the reason it cannot be imported.
 */
export function preflight(env: ImportEnv, source: string): PreflightResult {
  const given = source.trim()
  if (env.dataDir === undefined) return { ok: false, code: 'UNAVAILABLE', source: given }
  if (given === '' || !isAbsolute(given)) return { ok: false, code: 'NOT_ABSOLUTE', source: given }
  const abs = resolve(given)
  if (!existsSync(abs)) return { ok: false, code: 'NOT_FOUND', source: abs }
  if (!isDir(abs)) return { ok: false, code: 'NOT_A_FOLDER', source: abs }
  const found = importSourceData(abs)
  if (found === undefined) return { ok: false, code: 'IMPORT_SOURCE', source: abs }
  if (sameOrNested(found.data, env.dataDir)) return { ok: false, code: 'IMPORT_SAME', source: abs, data: found.data, kind: found.kind }
  const lock = readJson(join(found.kind === 'bundle' ? abs : join(found.data, '..'), 'versions.lock.json')) as { product?: { version?: unknown } } | undefined
  const version = typeof lock?.product?.version === 'string' ? lock.product.version : undefined
  const conversations = countConversations(found.data, olderConversationRule(env.dataDir, found.data))
  const counts = {
    conversations: conversations.here,
    otherConversations: conversations.other,
    skills: countEntries(join(found.data, 'dsh', 'skills'), (_name, full) => isFile(join(full, 'SKILL.md'))),
    designTree: isDir(join(found.data, 'workspace', '.os-optics')),
    credentials: isFile(join(found.data, 'dsh', '.credentials.yaml')),
  }
  const base = { source: abs, data: found.data, kind: found.kind, ...(version === undefined ? {} : { version }), counts }
  if (dataInUse(found.data)) return { ok: false, code: 'IMPORT_RUNNING', ...base }
  return { ok: true, ...base }
}

const requestFile = (dataDir: string): string => join(dataDir, ...REQUEST_REL.split('/'))

/** The pending request, if one waits for the next start. */
export function readPending(dataDir: string): ImportRequestFile | undefined {
  const raw = readJson(requestFile(dataDir)) as Partial<ImportRequestFile> | undefined
  if (raw?.schema !== REQUEST_SCHEMA || (raw.action !== 'import' && raw.action !== 'rollback')) return undefined
  return raw as ImportRequestFile
}

/**
 * Write the import request (after a passing preflight).
 * @returns whether an earlier pending request was replaced.
 */
export function writeImportRequest(dataDir: string, request: { source: string; carry: boolean; lang: ImportLang }, now = new Date()): { replaced: boolean } {
  const replaced = readPending(dataDir) !== undefined
  const file: ImportRequestFile = {
    schema: REQUEST_SCHEMA, v: 1, action: 'import', source: request.source,
    carry_conversations: request.carry, lang: request.lang, requested_at: now.toISOString(),
  }
  writeJsonAtomic(requestFile(dataDir), file)
  return { replaced }
}

/**
 * When the pending request was made: its `requested_at`, else the request file's modification time.
 * @returns milliseconds since the epoch, or undefined without a request.
 */
export function pendingRequestedAt(dataDir: string, pending: Pick<ImportRequestFile, 'requested_at'>): number | undefined {
  const stated = Date.parse(pending.requested_at ?? '')
  if (Number.isFinite(stated)) return stated
  try { return statSync(requestFile(dataDir)).mtimeMs } catch { return undefined }
}

/** When this Host process started (the plugin Host runs inside it). */
export function hostStartedAt(): number {
  return Date.now() - process.uptime() * 1000
}

/** Write a rollback request for an import. */
export function writeRollbackRequest(dataDir: string, importId: string, lang: ImportLang, now = new Date()): { replaced: boolean } {
  const replaced = readPending(dataDir) !== undefined
  const file: ImportRequestFile = {
    schema: REQUEST_SCHEMA, v: 1, action: 'rollback', import_id: importId,
    carry_conversations: false, lang, requested_at: now.toISOString(),
  }
  writeJsonAtomic(requestFile(dataDir), file)
  return { replaced }
}

/** Withdraw a pending request (nothing has happened yet). */
export function cancelPending(dataDir: string): boolean {
  if (readPending(dataDir) === undefined) return false
  rmSync(requestFile(dataDir), { force: true })
  return true
}

/** One recorded import: its folder and files. */
export interface ImportRecord {
  readonly id: string
  readonly dir: string
  readonly status: ImportStatusFile | undefined
  readonly request: Record<string, unknown> | undefined
  readonly report: unknown
}

/** Every `oso/i/<n>/` folder, highest number first. */
export function importIds(dataDir: string): string[] {
  let names: string[] = []
  try { names = readdirSync(join(dataDir, ...IMPORTS_REL.split('/'))) } catch { return [] }
  return names.filter(n => IMPORT_ID.test(n)).sort((a, b) => Number(b) - Number(a))
}

export function readImport(dataDir: string, id: string): ImportRecord {
  const dir = join(dataDir, ...IMPORTS_REL.split('/'), id)
  const request = readJson(join(dir, 'request.json'))
  return {
    id, dir,
    status: parseStatus(readJson(join(dir, 'status.json'))),
    request: typeof request === 'object' && request !== null ? request as Record<string, unknown> : undefined,
    report: readJson(join(dir, 'report.json')),
  }
}

/** The latest import that has a status (in-app imports and rollbacks, and imports from the command line). */
export function latestRecord(dataDir: string): ImportRecord | undefined {
  for (const id of importIds(dataDir)) {
    const record = readImport(dataDir, id)
    if (record.status !== undefined) return record
  }
  return undefined
}

/**
 * The import the launcher would undo now, by its own rule (`latest_import`): the newest `oso/i/<n>` whose report says
 * it completed (an import that failed, or one already undone, is passed over).
 */
export function undoableImport(dataDir: string): string | undefined {
  for (const id of importIds(dataDir)) {
    const report = readJson(join(dataDir, ...IMPORTS_REL.split('/'), id, 'report.json')) as { status?: unknown } | undefined
    if (report?.status === 'complete') return id
  }
  return undefined
}

/** A request the launcher set aside without carrying it out (it could not be read or filed). */
export function readRejected(dataDir: string): { action?: string; requestedAt?: string } | undefined {
  const raw = readJson(join(dataDir, ...REJECTED_REL.split('/')))
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return existsSync(join(dataDir, ...REJECTED_REL.split('/'))) ? {} : undefined
  const r = raw as Record<string, unknown>
  return {
    ...(typeof r.action === 'string' ? { action: r.action } : {}),
    ...(typeof r.requested_at === 'string' ? { requestedAt: r.requested_at } : {}),
  }
}

/** `continued.json`: original session id -> child session id. */
export function readContinued(dir: string): Record<string, string> {
  const raw = readJson(join(dir, CONTINUED_FILE))
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return {}
  return Object.fromEntries(Object.entries(raw).filter(([k, v]) => SESSION_ID.test(k) && typeof v === 'string' && SESSION_ID.test(v))) as Record<string, string>
}

/**
 * Whether an undone import still has its kept continued conversations to look at (once): their model may be on a
 * route the undo removed (`undo-models.json` records what was found and done).
 */
export function needsModelRepair(record: Pick<ImportRecord, 'dir' | 'status'> | undefined): boolean {
  return record?.status?.action === 'rollback' && record.status.state === 'rolled-back'
    && !existsSync(join(record.dir, UNDO_MODELS_FILE)) && Object.keys(readContinued(record.dir)).length > 0
}

export function writeContinued(dir: string, continued: Record<string, string>): void {
  writeJsonAtomic(join(dir, CONTINUED_FILE), continued)
}

/** The plugin's own progress: the child id planned for each original before its fork, failures, archived originals. */
export interface Journal {
  planned: Record<string, string>
  failed: Record<string, string>
  archived: string[]
  empty: string[]
}

export function readJournal(dir: string): Journal {
  const raw = readJson(join(dir, JOURNAL_FILE)) as Partial<Journal> | undefined
  const map = (v: unknown): Record<string, string> => typeof v === 'object' && v !== null && !Array.isArray(v)
    ? Object.fromEntries(Object.entries(v).filter(([k, x]) => SESSION_ID.test(k) && typeof x === 'string')) as Record<string, string>
    : {}
  const list = (v: unknown): string[] => Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && SESSION_ID.test(x)) : []
  return { planned: map(raw?.planned), failed: map(raw?.failed), archived: list(raw?.archived), empty: list(raw?.empty) }
}

export function writeJournal(dir: string, journal: Journal): void {
  writeJsonAtomic(join(dir, JOURNAL_FILE), journal)
}

/** Where the record's conversations continue: the report's imported workspace, else `<data>/workspace`. */
export function importedWorkspace(dataDir: string, record: ImportRecord): string {
  return reportWorkspace(record.report) ?? join(dataDir, 'workspace')
}

/** Whether the record's older conversations are to be continued here. */
export function carriesConversations(record: ImportRecord): boolean {
  if (record.status?.state !== 'done' || record.status.action !== 'import') return false
  const report = record.report as { carry_conversations?: unknown } | undefined
  if (typeof report?.carry_conversations === 'boolean') return report.carry_conversations
  return record.request?.carry_conversations === true
}

/**
 * Whether the latest record can be undone (again): an import that completed, or an undo of it that stopped part way
 * on an error (the launcher keeps the import's report "complete", so the undo can be asked for again). A refused undo
 * is never such a record (the launcher writes refusals beside it), but its codes are excluded here as well. Either
 * way only the import the launcher would undo (`undoable`).
 */
export function canUndo(status: ImportStatusFile, id: string, undoable: string | undefined): boolean {
  if (undoable !== id) return false
  if (status.action === 'import') return status.state === 'done'
  return status.state === 'failed' && !isRollbackRefusal(status.error?.code)
}

/** The conversations the workspace list of this data folder names now (the runtime may have added some since an import). */
function listedConversations(dataDir: string): Set<unknown> {
  const doc = readJson(join(dataDir, WORKSPACE_LIST_REL)) as { tables?: { workspaces?: Record<string, { sessionIds?: unknown } | null> } } | undefined
  return new Set(Object.values(doc?.tables?.workspaces ?? {}).flatMap(w => Array.isArray(w?.sessionIds) ? w.sessionIds : []))
}

/**
 * The status the client shows.
 * @param env - data folder and shell.
 * @param canContinue - the continuation service is reachable.
 * @param startedAt - when this Host started (a request older than that was deferred by the start before it).
 * @returns the view.
 */
export function statusView(env: ImportEnv, canContinue: boolean, startedAt: number = hostStartedAt()): ImportStatusView {
  if (env.dataDir === undefined) return { available: false, shell: env.shell, canContinue: false }
  const pending = readPending(env.dataDir)
  const record = latestRecord(env.dataDir)
  const undoable = undoableImport(env.dataDir)
  const rejected = readRejected(env.dataDir)
  let latest: LatestImport | undefined
  if (record !== undefined && record.status !== undefined) {
    const dir = record.dir
    const continued = readContinued(dir)
    const journal = readJournal(dir)
    const summary = record.report === undefined ? undefined : summarizeReport(record.report, record.request, rel => join(dir, ...rel.split('/')))
    // A helper's or a side conversation is part of the conversation that started it: no row of its own.
    const ordinary = (s: { readonly id: string }): boolean => journal.failed[s.id] !== NOT_ORDINARY
    const listed = (summary?.elsewhere.length ?? 0) > 0 ? listedConversations(env.dataDir) : new Set()
    const report = summary === undefined
      ? undefined
      : { ...summary, sessions: summary.sessions.filter(ordinary), elsewhere: summary.elsewhere.filter(s => ordinary(s) && (continued[s.id] !== undefined || !listed.has(s.id))) }
    const carry = carriesConversations(record)
    const continuation: Record<string, ContinuationState> = {}
    const onRequest = new Set(report?.elsewhere.map(s => s.id))
    for (const s of [...report?.sessions ?? [], ...report?.elsewhere ?? []]) {
      const child = continued[s.id]
      continuation[s.id] = child !== undefined
        ? { state: 'continued', child, archived: journal.archived.includes(s.id) }
        : journal.empty.includes(s.id)
          ? { state: 'empty' }
          : journal.failed[s.id] !== undefined
            ? { state: 'failed', code: journal.failed[s.id]! }
            : carry && !onRequest.has(s.id) ? { state: 'pending' } : { state: 'not-requested' }
    }
    const refusal = parseRollbackRefusal(readJson(join(dir, ROLLBACK_STATUS_FILE)))
    const tidy = readJson(join(dir, TIDY_FILE)) as { removed?: unknown } | undefined
    const undoModels = needsModelRepair(record) ? { state: 'pending' as const } : parseUndoModels(readJson(join(dir, UNDO_MODELS_FILE)))
    const status = record.status
    latest = {
      importId: record.id,
      action: status.action,
      state: status.state,
      error: status.error,
      ...(status.finished_at === undefined ? {} : { finishedAt: status.finished_at }),
      keptChanged: (status.kept_changed ?? []).map(k => (k.aside === undefined ? k : { ...k, aside: join(dir, ...k.aside.split('/')) })),
      ...(status.restored === undefined ? {} : { restored: status.restored }),
      ...(status.removed === undefined ? {} : { removed: status.removed }),
      ...(status.default_model_restored === undefined ? {} : { defaultModelRestored: status.default_model_restored }),
      ...(status.default_model_unusable === undefined ? {} : { defaultModelUnusable: status.default_model_unusable }),
      ...(report === undefined ? {} : { report }),
      ...(status.state === 'done' ? { workspace: importedWorkspace(env.dataDir, record) } : {}),
      continuation,
      canRollback: canUndo(status, record.id, undoable),
      ...(refusal === undefined ? {} : { rollbackRefused: refusal }),
      ...(Array.isArray(tidy?.removed) ? { tidied: tidy.removed.filter((x): x is string => typeof x === 'string') } : {}),
      ...(undoModels === undefined || status.state !== 'rolled-back' ? {} : { undoModels }),
    }
  }
  const requestedAt = pending === undefined ? undefined : pendingRequestedAt(env.dataDir, pending)
  return {
    available: true,
    shell: env.shell,
    dataDir: env.dataDir,
    ...(pending === undefined ? {} : {
      pending: {
        action: pending.action,
        ...(requestedAt !== undefined && requestedAt < startedAt ? { deferred: true } : {}),
        ...(pending.source === undefined ? {} : { source: pending.source }),
        ...(pending.import_id === undefined ? {} : { importId: String(pending.import_id) }),
        ...(pending.requested_at === undefined ? {} : { requestedAt: pending.requested_at }),
      },
    }),
    ...(latest === undefined ? {} : { latest }),
    ...(undoable === undefined ? {} : { undoable }),
    ...(rejected === undefined ? {} : { rejected }),
    canContinue,
  }
}

/** Whether a path lies inside a folder (both resolved as the platform sees them). */
export function insideFolder(path: string, folder: string): boolean {
  return within(canonical(path), canonical(folder))
}
