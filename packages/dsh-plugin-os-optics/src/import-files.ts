/**
 * Files of the in-app import (contract C3) on the plugin Host: the preflight of a folder the user chose, the request
 * file written atomically for the launcher, and the status, report and continuation records read back afterwards.
 *
 * The older folder is only ever read here (a few directory listings and `versions.lock.json`); no credential file is
 * opened. Everything the plugin writes lives in this OS Optics' own data folder: the request under `oso/run/`, and
 * `continued.json` plus its journal under `oso/i/<n>/`.
 */
import { randomUUID } from 'node:crypto'
import {
  existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync,
} from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import {
  CONTINUED_FILE, IMPORT_ID, IMPORTS_REL, JOURNAL_FILE, REJECTED_REL, REQUEST_REL, REQUEST_SCHEMA, ROLLBACK_STATUS_FILE,
  SESSION_ID, TIDY_FILE, isRollbackRefusal, parseRollbackRefusal, parseStatus, reportWorkspace, summarizeReport,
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

/**
 * Write JSON atomically: a temporary file in the same folder, then a rename over the target, so a reader (the
 * launcher's 1 s loop, or a start) sees either the old file or the complete new one.
 * @param file - target path.
 * @param value - JSON value.
 */
export function writeJsonAtomic(file: string, value: unknown): void {
  mkdirSync(dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`
  try {
    writeFileSync(tmp, `${JSON.stringify(value, null, 1)}\n`, { encoding: 'utf8', flag: 'wx' })
    renameSync(tmp, file)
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

/** Older conversations: session folders under `dsh/sessions/<project>/` (listing only). */
function countConversations(data: string): number {
  const root = join(data, 'dsh', 'sessions')
  let total = 0
  let projects: string[] = []
  try { projects = readdirSync(root) } catch { return 0 }
  for (const project of projects) total += countEntries(join(root, project), (name, full) => SESSION_ID.test(name) && isDir(full))
  return total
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
  const counts = {
    conversations: countConversations(found.data),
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
    const report = record.report === undefined ? undefined : summarizeReport(record.report, record.request, rel => join(dir, ...rel.split('/')))
    const continued = readContinued(dir)
    const journal = readJournal(dir)
    const carry = carriesConversations(record)
    const continuation: Record<string, ContinuationState> = {}
    for (const s of report?.sessions ?? []) {
      const child = continued[s.id]
      continuation[s.id] = child !== undefined
        ? { state: 'continued', child, archived: journal.archived.includes(s.id) }
        : journal.empty.includes(s.id)
          ? { state: 'empty' }
          : journal.failed[s.id] !== undefined
            ? { state: 'failed', code: journal.failed[s.id]! }
            : carry ? { state: 'pending' } : { state: 'not-requested' }
    }
    const refusal = parseRollbackRefusal(readJson(join(dir, ROLLBACK_STATUS_FILE)))
    const tidy = readJson(join(dir, TIDY_FILE)) as { removed?: unknown } | undefined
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
      ...(report === undefined ? {} : { report }),
      ...(status.state === 'done' ? { workspace: importedWorkspace(env.dataDir, record) } : {}),
      continuation,
      canRollback: canUndo(status, record.id, undoable),
      ...(refusal === undefined ? {} : { rollbackRefused: refusal }),
      ...(Array.isArray(tidy?.removed) ? { tidied: tidy.removed.filter((x): x is string => typeof x === 'string') } : {}),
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
