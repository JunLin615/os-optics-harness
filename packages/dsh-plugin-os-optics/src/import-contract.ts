/**
 * The in-app import of an older OS Optics folder (contract C3) and the default-model route (C5-model), shared by the
 * plugin Host (`import-files.ts`, `import-continue.ts`, `import-routes.ts`, `default-model.ts`) and the workbench
 * client. No Node or DOM API here.
 *
 * The plugin never imports anything itself. It checks a folder the user chose (preflight), writes the request file
 * the OS Optics launcher honours at its next start (before the runtime starts, inside its data lock), and afterwards
 * reads what the launcher recorded (`oso/i/<n>/status.json` and `report.json`). The one thing the plugin does after
 * an import is continue the older conversations in the imported workspace (a fork at the latest completed turn; the
 * originals stay byte-identical and are only archived once their fork exists), recorded in `continued.json`.
 * Conversations started in other folders are continued one by one, each only when the user asks for it.
 */

/** Browser-relative routes on the runtime's authenticated `/api` channel (exact paths, owner only). */
export const DEFAULT_MODEL_PATH = '/api/os-optics.default-model'
export const IMPORT_REQUEST_PATH = '/api/os-optics.import-request'
export const IMPORT_STATUS_PATH = '/api/os-optics.import-status'
export const IMPORT_CONTINUE_PATH = '/api/os-optics.import-continue'
export const IMPORT_ROLLBACK_PATH = '/api/os-optics.import-rollback'
/** The same routes relative to the page (its base resolves them, in a browser and in Desktop). */
export const route = (path: string): string => path.slice(1)

/** Request file the launcher honours at its next start. */
export const REQUEST_REL = 'oso/run/import-request.json'
/** One folder per import: `oso/i/<n>/`. */
export const IMPORTS_REL = 'oso/i'
export const REQUEST_SCHEMA = 'os-optics-agent.import-request'
export const STATUS_SCHEMA = 'os-optics-agent.import-status'
/** `{"<original session id>": "<child session id>"}`, written by the plugin Host. */
export const CONTINUED_FILE = 'continued.json'
/** The plugin Host's own progress for continuation (planned child ids, failures), so a crash resumes. */
export const JOURNAL_FILE = 'continue-journal.json'
/** An undo the launcher refused (beside the import's own `status.json`, which keeps saying how the import ended). */
export const ROLLBACK_STATUS_FILE = 'rollback-status.json'
/** A request the launcher could not even file: set aside there, never carried out. */
export const REJECTED_REL = 'oso/run/import-request.rejected.json'
/** After an undo: which workspace entries from the older folder the plugin Host removed from the list. */
export const TIDY_FILE = 'undo-tidy.json'
/**
 * After an undo: the kept continued conversations whose model was on a route the undo removed, and what the plugin
 * Host did about each (set it to the model for new chats, or left the choice to the user). Written once per undo.
 */
export const UNDO_MODELS_FILE = 'undo-models.json'
/** The runtime's workspace list, relative to the data folder. */
export const WORKSPACE_LIST_REL = 'dsh/storages/workspace.json'

/** Which shell started the Host (`OS_OPTICS_SHELL`): the desktop app restarts itself, the portable one does not. */
export type Shell = 'desktop' | 'portable'
export type ImportLang = 'en' | 'zh-CN'

/** Launcher and plugin codes a preflight or an import can end with (the client localizes them). */
export const PREFLIGHT_CODES = [
  'IMPORT_SOURCE', 'IMPORT_SAME', 'IMPORT_RUNNING', 'NOT_FOUND', 'NOT_ABSOLUTE', 'NOT_A_FOLDER', 'UNAVAILABLE',
] as const
export type PreflightCode = typeof PREFLIGHT_CODES[number]

/** The launcher's refusals of an undo: nothing was changed (recorded in `rollback-status.json` or READY). */
export const ROLLBACK_REFUSAL_CODES = ['IMPORT_ROLLBACK_NOT_LATEST', 'IMPORT_ROLLBACK_UNAVAILABLE'] as const

/**
 * Every code an import, an undo or a request can end with, from the launcher (its status files, refusals and READY
 * line) or from the plugin's own preflight. Each has its own localized sentence (`imp.err.<code>`).
 */
export const IMPORT_ERROR_CODES = [
  ...PREFLIGHT_CODES, 'IMPORT_FAILED', 'IMPORT_INTERRUPTED', 'IMPORT_PATH_TOO_LONG', 'IMPORT_REQUEST_INVALID',
  'IMPORT_DEFERRED', ...ROLLBACK_REFUSAL_CODES,
] as const
export type ImportErrorCode = typeof IMPORT_ERROR_CODES[number]

/** Whether an undo's error is a refusal (nothing was undone) rather than an undo that stopped part way. */
export function isRollbackRefusal(code: string | undefined): boolean {
  return (ROLLBACK_REFUSAL_CODES as readonly string[]).includes(code ?? '')
}

/**
 * Model-route merge outcomes that mean this OS Optics installation lacks or failed to run its import helper (a
 * packaging fault, not something about the older folder): the routes were not merged one by one and this folder's
 * settings were kept.
 */
export const HELPER_FAULT_STATUSES = ['helper-missing', 'helper-failed'] as const

/** What the plugin found in the folder the user chose (no file content, no secret). */
export interface PreflightResult {
  readonly ok: boolean
  readonly code?: PreflightCode
  /** The folder as chosen, made absolute. */
  readonly source: string
  /** The data folder inside it that would be imported. */
  readonly data?: string
  /** `bundle`: an OS Optics folder (its `data/` is imported); `data`: a data folder itself. */
  readonly kind?: 'bundle' | 'data'
  /** The older product version, when its folder records one. */
  readonly version?: string
  readonly counts?: {
    /** Conversations of the older folder's own workspace (and its projects): the ones continued here. */
    readonly conversations: number
    /** Conversations of other folders the older OS Optics also listed: carried over as they are, not continued. */
    readonly otherConversations: number
    readonly skills: number
    readonly designTree: boolean
    readonly credentials: boolean
  }
}

export interface ImportRequestFile {
  readonly schema: typeof REQUEST_SCHEMA
  readonly v: 1
  readonly action: 'import' | 'rollback'
  readonly source?: string
  readonly import_id?: string
  readonly carry_conversations: boolean
  readonly lang: ImportLang
  readonly requested_at: string
}

export type ImportState = 'done' | 'failed' | 'rolled-back'

/** A file the undo left as it was, because it changed after the import (`aside`: where the replaced copy is). */
export interface KeptChanged { readonly path: string; readonly aside?: string }

export interface ImportError { readonly code: string; readonly params: Readonly<Record<string, unknown>> }

export interface ImportStatusFile {
  readonly action: 'import' | 'rollback'
  readonly state: ImportState
  readonly import_id: string
  readonly error: ImportError | null
  readonly finished_at?: string
  /** Rollback only: files changed since the import, left as they are. */
  readonly kept_changed?: readonly KeptChanged[]
  /** Rollback only: how many files were put back and removed. */
  readonly restored?: number
  readonly removed?: number
  /** Rollback only: the default model the undo put back (the one new chats used before the import). */
  /** The default model for new chats the undo put back (null: none was chosen before, so the app's own applies). */
  readonly default_model_restored?: ModelRef | null
  /** Rollback only: the default model left in place cannot be used, because the undo removed its route or key. */
  readonly default_model_unusable?: { readonly code: string; readonly route?: string; readonly model?: string }
}

/** The launcher's code for an undo that left a default model it made unusable (its route or key was removed). */
export const UNDO_DEFAULT_MODEL_UNUSABLE = 'IMPORT_UNDO_DEFAULT_MODEL_UNUSABLE'

/** One older conversation the import listed. */
export interface OlderSession {
  readonly id: string
  readonly title: string | null
  readonly created_at?: string
  readonly cwd?: string
  readonly messages: number | null
}

/** Why the launcher left a conversation out: the runtime cannot load its log (`unreadable`: the system refused to read it). */
export const LEFT_OUT_REASONS = ['encoding', 'layout', 'version', 'identity', 'duplicate', 'header', 'unreadable'] as const
export type LeftOutReason = typeof LEFT_OUT_REASONS[number] | 'other'

/** An older conversation the import did not bring, and where its copy is. */
export interface LeftOutSession {
  readonly title: string | null
  readonly reason: LeftOutReason
  /** The copy the import kept; absent when the log could not be read. */
  readonly saved?: string
  /** Its log, relative to the older data folder. */
  readonly log?: string
}

export interface ModelRef { readonly provider: string; readonly model: string }

/** Names by outcome: added from the older folder, already the same here, or different (this folder's kept). */
export interface ByOutcome {
  readonly added: readonly string[]
  readonly identical: readonly string[]
  readonly conflicts: readonly string[]
}

/**
 * The report fields the result panel shows, read from the launcher's report (`os-optics-agent.import-report`):
 * names only, never a value. Paths the launcher records relative to the import's folder (`c/...`, `r/...`) are made
 * absolute by the reader that knows that folder.
 */
export interface ReportSummary {
  readonly source?: string
  readonly carryConversations: boolean
  readonly sessions: readonly OlderSession[]
  /**
   * Conversations started in other folders that were copied but that no workspace here lists. Each one is continued
   * only when the user asks for it.
   */
  readonly elsewhere: readonly OlderSession[]
  /** Conversations the launcher left out, because the runtime cannot load their logs. */
  readonly leftOut: readonly LeftOutSession[]
  /** Model routes, route by route; `status` other than `merged` means they could not be merged route by route. */
  readonly providers: ByOutcome & {
    readonly status?: string
    readonly saved?: string
    /** helper-missing: which parts of the installation are missing (the launcher's names). */
    readonly missing?: readonly string[]
  }
  readonly defaultModel?: { readonly kept?: ModelRef; readonly older: ModelRef | null; readonly olderUsable: boolean }
  /** Other settings entries that differed (this folder's kept), and where the older values were saved. */
  readonly settingsConflicts: readonly { readonly id: string; readonly saved?: string }[]
  /** Whole files of the older folder that differed and were saved aside (this folder's kept). */
  readonly fileConflicts: { readonly paths: readonly string[]; readonly folder?: string }
  /** Keys by name (references and stored model keys). */
  readonly credentials: ByOutcome & {
    /** Per imported route: whether its key resolves here (null: the route needs no key). */
    readonly routes: readonly { readonly route: string; readonly resolves: boolean | null }[]
    /** The older folder's key file could not be read (nothing of it was taken). */
    readonly unreadable: boolean
  }
  /** Sign-ins (credential records other than model keys), by name. */
  readonly signIns: ByOutcome
  /** The design tree: imported, identical, conflict, ... (the launcher's word). */
  readonly tree?: string
  /** Live history designs by name; `thisFolder`: what happened to this workspace's own Live history. */
  readonly live?: ByOutcome & { readonly thisFolder?: string }
  /** Private skills by name. */
  readonly skills: { readonly added: readonly string[]; readonly conflicts: readonly string[] }
  readonly attachments: { readonly added: number; readonly conflicts: number }
  readonly files: number
  /**
   * Workspace entries of the older folder kept in the list so that their conversations stay readable. With
   * `readOnlyIntent` the entry is for reading only: work started there writes into the older folder.
   */
  readonly olderRecords: readonly { readonly title?: string; readonly path?: string; readonly sessions: number; readonly readOnlyIntent: boolean }[]
}

/** The failure code of a helper's (subagent) or side conversation: it is not continued by itself. */
export const NOT_ORDINARY = 'NOT_ORDINARY'

/**
 * Whether the older folder's own workspace entry still lists a conversation: one is archived once it is continued
 * here, and a helper's or side conversation has no row of its own.
 */
export function olderEntryListsConversations(sessions: readonly OlderSession[], continuation: Readonly<Record<string, ContinuationState>>): boolean {
  return sessions.some(({ id }) => {
    const c = continuation[id]
    return !(c?.state === 'continued' && c.archived) && !(c?.state === 'failed' && c.code === NOT_ORDINARY)
  })
}

/** Continuation of one older conversation. */
export type ContinuationState =
  | { readonly state: 'continued'; readonly child: string; readonly archived: boolean }
  | { readonly state: 'pending' }
  | { readonly state: 'failed'; readonly code: string }
  | { readonly state: 'not-requested' }
  /** It has no completed turn: nothing to carry. */
  | { readonly state: 'empty' }

export interface LatestImport {
  readonly importId: string
  readonly action: 'import' | 'rollback'
  readonly state: ImportState
  readonly error: ImportError | null
  readonly finishedAt?: string
  readonly keptChanged: readonly KeptChanged[]
  /** Rollback only: files put back and removed. */
  readonly restored?: number
  readonly removed?: number
  /** Rollback only: the default model put back, or the one left that cannot be used (the launcher's record). */
  readonly defaultModelRestored?: ModelRef | null
  readonly defaultModelUnusable?: { readonly code: string; readonly route?: string; readonly model?: string }
  readonly report?: ReportSummary
  /** Where the conversations continue (the imported workspace). */
  readonly workspace?: string
  readonly continuation: Readonly<Record<string, ContinuationState>>
  /** Undo is offered for the import the launcher would undo (the newest one that completed and was not undone). */
  readonly canRollback: boolean
  /** The launcher refused the last undo of this import (it is not the latest, or there is none to undo). */
  readonly rollbackRefused?: { readonly error: ImportError | null; readonly finishedAt?: string }
  /** After an undo: workspace entries from the older folder with no conversation left, removed from the list. */
  readonly tidied?: readonly string[]
  /**
   * After an undo: kept continued conversations whose model the undo removed (`pending` until the plugin Host has
   * looked at them, once the session runtime is up).
   */
  readonly undoModels?: UndoModels
}

/** A kept continued conversation whose model was on a route the undo removed. */
export interface UndoModelRepair {
  /** The older conversation it continues, and the continued one (the one the user opens). */
  readonly original: string
  readonly child: string
  /** The model it used. */
  readonly from: ModelRef
  /** `choose`: the user gives it a model; `set`: an earlier version of the plugin set it to `to`, the model for new chats. */
  readonly state: 'set' | 'choose'
  readonly to?: ModelRef
}

export type UndoModels = { readonly state: 'pending' } | { readonly state: 'done'; readonly conversations: readonly UndoModelRepair[] }

/** `undo-models.json` as the plugin Host writes it (entries that do not read are left out). */
export function parseUndoModels(raw: unknown): UndoModels | undefined {
  if (!isRecord(raw) || !Array.isArray(raw.conversations)) return undefined
  const conversations = raw.conversations.flatMap((c): UndoModelRepair[] => {
    if (!isRecord(c)) return []
    const original = str(c.original)
    const child = str(c.child)
    const from = model(c.from)
    const to = model(c.to)
    const state = c.state === 'set' && to !== undefined ? 'set' : c.state === 'choose' ? 'choose' : undefined
    if (original === undefined || child === undefined || !SESSION_ID.test(child) || from === undefined || state === undefined) return []
    return [{ original, child, from, state, ...(state === 'set' ? { to: to! } : {}) }]
  })
  return { state: 'done', conversations }
}

export interface ImportStatusView {
  /** False when the Host was not started by the OS Optics launcher (no data folder known). */
  readonly available: boolean
  readonly shell: Shell
  readonly dataDir?: string
  readonly pending?: {
    readonly action: 'import' | 'rollback'
    readonly source?: string
    readonly importId?: string
    readonly requestedAt?: string
    /**
     * The request is older than this Host: the start before it left it pending, which it does only while another
     * OS Optics start still uses the data folder (the launcher's IMPORT_DEFERRED). It runs once that one is closed.
     */
    readonly deferred?: boolean
  }
  readonly latest?: LatestImport
  /** The import the launcher would undo now (its rule: the newest one that completed), if any. */
  readonly undoable?: string
  /** A request the launcher could not even file (set aside, not carried out). */
  readonly rejected?: { readonly action?: string; readonly requestedAt?: string }
  /** Whether the continuation service (session runtime) is reachable. */
  readonly canContinue: boolean
}

/** Key under which the client remembers that a result was shown (an undo written into the same folder is new). */
export function resultKey(latest: Pick<LatestImport, 'importId' | 'action' | 'finishedAt'>): string {
  return `${latest.importId}:${latest.action}:${latest.finishedAt ?? ''}`
}

/** Key of the notice that the launcher refused an undo (a later refusal is new). */
export function refusalKey(latest: Pick<LatestImport, 'importId' | 'rollbackRefused'>): string | undefined {
  return latest.rollbackRefused === undefined ? undefined : `refused:${latest.importId}:${latest.rollbackRefused.finishedAt ?? ''}`
}

/** Key of the notice that a request was set aside without being carried out. */
export function rejectedKey(view: Pick<ImportStatusView, 'rejected'>): string | undefined {
  return view.rejected === undefined ? undefined : `rejected:${view.rejected.action ?? ''}:${view.rejected.requestedAt ?? ''}`
}

/**
 * What the client should show by itself, if anything: a pending request, or a result, refusal or set-aside notice it
 * has not shown yet (`seen`).
 */
export function unseenImportKey(view: ImportStatusView, seen: (key: string) => boolean): string | undefined {
  if (view.pending !== undefined) return `pending:${view.pending.action}:${view.pending.requestedAt ?? ''}`
  const latest = view.latest
  const keys = [
    latest === undefined ? undefined : resultKey(latest),
    latest === undefined ? undefined : refusalKey(latest),
    rejectedKey(view),
  ]
  return keys.find(k => k !== undefined && !seen(k))
}

/** Answer of the request route. */
export interface RequestAnswer {
  readonly preflight: PreflightResult
  /** The request file was written (atomically). */
  readonly written: boolean
  readonly shell: Shell
  /** A request that was pending before was replaced. */
  readonly replaced?: boolean
}

// ---------------------------------------------------------------------------------------------- parsing helpers

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined)
const strings = (v: unknown): string[] => Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x !== '') : []
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined)
/** A path a report names, or undefined (no real path is longer than this). */
const path = (v: unknown): string | undefined => (str(v) !== undefined && (v as string).length <= 4096 ? v as string : undefined)
/** A path the launcher writes relative to a folder: forward slashes, never leaving that folder. */
const pathBelow = (v: unknown): string | undefined => {
  const p = path(v)
  return p !== undefined && !p.includes('\\') && p.split('/').every(part => part !== '' && part !== '.' && part !== '..') ? p : undefined
}
const title = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v.slice(0, 500) : null)
const unique = (items: readonly string[]): string[] => [...new Set(items)]

/** A session id as the runtime writes it (`session-<uuid>`), bounded. */
export const SESSION_ID = /^session-[A-Za-z0-9][A-Za-z0-9-]{0,120}$/
/** An import id: the folder number under `oso/i/`. */
export const IMPORT_ID = /^[1-9][0-9]{0,8}$/

function error(v: unknown): ImportError | null {
  return isRecord(v) && typeof v.code === 'string' ? { code: v.code, params: isRecord(v.params) ? v.params : {} } : null
}

/** `kept_changed` as the launcher writes it: `{path, aside}` per file (plain paths are read too). */
function keptChanged(v: unknown): KeptChanged[] {
  return Array.isArray(v)
    ? v.flatMap(x => typeof x === 'string' && x !== ''
      ? [{ path: x }]
      : isRecord(x) && str(x.path) !== undefined ? [{ path: str(x.path)!, ...(str(x.aside) === undefined ? {} : { aside: str(x.aside)! }) }] : [])
    : []
}

/**
 * The undo's report on the default model (launcher `rollback_settings_fields`): `default_model_restored` ({from, to}:
 * the default it put back, `to` null when none was chosen before), and the code IMPORT_UNDO_DEFAULT_MODEL_UNUSABLE
 * with its route and model (`default_model_error: {code, params: {route, model}}`: the default names what the undo
 * took out and stays). Read tolerantly: a bare model, or the code under `default_model`, `warnings` or the error.
 */
function undoDefaultModel(raw: Record<string, unknown>): Pick<ImportStatusFile, 'default_model_restored' | 'default_model_unusable'> {
  const restoredRaw = raw.default_model_restored
  // The launcher's shape is {from, to} (`to` null: cleared, the app's own default applies); a bare ModelRef is read too.
  const restored: ModelRef | null | undefined = isRecord(restoredRaw) && 'to' in restoredRaw
    ? (restoredRaw.to === null ? null : model(restoredRaw.to))
    : model(restoredRaw) ?? (isRecord(restoredRaw) ? model(restoredRaw.kept) ?? model(restoredRaw.model) : undefined)
      ?? (isRecord(raw.default_model) ? model(raw.default_model.restored) : undefined)
  const candidates: unknown[] = [raw.default_model_unusable, raw.default_model_error, raw.default_model, raw.error,
    ...(Array.isArray(raw.warnings) ? raw.warnings : [])]
  let unusable: ImportStatusFile['default_model_unusable']
  for (const c of candidates) {
    if (!isRecord(c)) continue
    const code = str(c.code)
    if (code !== UNDO_DEFAULT_MODEL_UNUSABLE && !(c === raw.default_model_unusable && code === undefined)) continue
    const params = isRecord(c.params) ? c.params : c
    const route = str(params.route) ?? str(params.provider)
    const m = str(params.model)
    unusable = { code: code ?? UNDO_DEFAULT_MODEL_UNUSABLE, ...(route === undefined ? {} : { route }), ...(m === undefined ? {} : { model: m }) }
    break
  }
  return { ...(restored === undefined ? {} : { default_model_restored: restored }), ...(unusable === undefined ? {} : { default_model_unusable: unusable }) }
}

export function parseStatus(raw: unknown): ImportStatusFile | undefined {
  if (!isRecord(raw)) return undefined
  const state = raw.state
  const action = raw.action === 'rollback' ? 'rollback' : 'import'
  if (state !== 'done' && state !== 'failed' && state !== 'rolled-back') return undefined
  const id = raw.import_id === undefined ? undefined : String(raw.import_id)
  if (id === undefined || !IMPORT_ID.test(id)) return undefined
  return {
    action, state, import_id: id, error: error(raw.error),
    ...(str(raw.finished_at) === undefined ? {} : { finished_at: str(raw.finished_at)! }),
    ...(Array.isArray(raw.kept_changed) ? { kept_changed: keptChanged(raw.kept_changed) } : {}),
    ...(num(raw.restored) === undefined ? {} : { restored: num(raw.restored)! }),
    ...(num(raw.removed) === undefined ? {} : { removed: num(raw.removed)! }),
    ...(action === 'rollback' ? undoDefaultModel(raw) : {}),
  }
}

/** The launcher's mark on a workspace entry it kept for the older folder (`import.older_workspace_title`), per language. */
export const OLDER_TITLE_SUFFIX: Readonly<Record<ImportLang, string>> = {
  en: ' (older OS Optics folder)',
  'zh-CN': '（旧 OS Optics 文件夹）',
}

/**
 * The title of a workspace entry the launcher kept for the older folder, in `lang`: a title carrying the launcher's
 * mark in another language gets this language's mark; any other title is returned as it is.
 * @param title - the stored title.
 * @param lang - the display language.
 * @returns the title to show.
 */
export function localizeOlderTitle(title: string, lang: ImportLang): string {
  for (const suffix of Object.values(OLDER_TITLE_SUFFIX)) {
    if (title.endsWith(suffix) && title.length > suffix.length) return `${title.slice(0, -suffix.length)}${OLDER_TITLE_SUFFIX[lang]}`
  }
  return title
}

/** `rollback-status.json`: an undo the launcher refused (the import's own status keeps saying how it ended). */
export function parseRollbackRefusal(raw: unknown): LatestImport['rollbackRefused'] | undefined {
  if (!isRecord(raw) || raw.action !== 'rollback' || raw.state !== 'failed') return undefined
  return { error: error(raw.error), ...(str(raw.finished_at) === undefined ? {} : { finishedAt: str(raw.finished_at)! }) }
}

function model(v: unknown): ModelRef | undefined {
  return isRecord(v) && typeof v.provider === 'string' && typeof v.model === 'string' && v.provider !== '' && v.model !== ''
    ? { provider: v.provider, model: v.model }
    : undefined
}

/** Model keys are stored as `llm-pi-ai/<route>` records; every other record is a sign-in. */
const MODEL_RECORD = 'llm-pi-ai/'
/** Settings entries the models part already covers (route by route, and the default model). */
const ROUTES_ENTRY = 'llm-pi-ai'
const DEFAULT_MODEL_ENTRY = 'agent-default-model'

/** The last path part (a skill folder's name). */
const leaf = (p: string): string => p.split('/').filter(Boolean).at(-1) ?? p

/** The report's rows of conversations that a click can continue here; a row without a valid session id is dropped. */
function olderSessions(v: unknown): OlderSession[] {
  return (Array.isArray(v) ? v : []).flatMap((s) => {
    if (!isRecord(s) || typeof s.id !== 'string' || !SESSION_ID.test(s.id)) return []
    return [{
      id: s.id,
      title: title(s.title),
      ...(str(s.created_at) === undefined ? {} : { created_at: str(s.created_at)! }),
      ...(path(s.cwd) === undefined ? {} : { cwd: path(s.cwd)! }),
      messages: num(s.messages) ?? null,
    }]
  })
}

/**
 * The parts of a launcher import report the result panel shows. Every field may be absent (an older report, or a
 * part the import did not reach); absent parts read as empty.
 * @param raw - `report.json`.
 * @param request - `request.json` (its `carry_conversations` when the report has none).
 * @param resolve - turns a path relative to the import's folder (`c/...`) into the path the user can find.
 */
export function summarizeReport(raw: unknown, request?: { carry_conversations?: unknown }, resolve: (rel: string) => string = rel => rel): ReportSummary {
  const r = isRecord(raw) ? raw : {}
  const sessions = olderSessions(r.sessions)
  const carried = new Set(sessions.map(s => s.id))
  // `listed`: a workspace here already shows it, so there is nothing to offer.
  const elsewhere = olderSessions(Array.isArray(r.sessions_elsewhere) ? r.sessions_elsewhere.filter(s => isRecord(s) && s.listed === false) : [])
    .filter(s => !carried.has(s.id))
  const leftOut = (Array.isArray(r.sessions_left_out) ? r.sessions_left_out.filter(isRecord) : []).map((s): LeftOutSession => {
    const saved = pathBelow(s.saved)
    const log = pathBelow(s.log)
    return {
      title: title(s.title),
      reason: LEFT_OUT_REASONS.find(x => x === s.reason) ?? 'other',
      ...(saved === undefined ? {} : { saved: resolve(saved) }),
      ...(log === undefined ? {} : { log }),
    }
  })
  const relPath = (v: unknown): string | undefined => (str(v) === undefined ? undefined : resolve(str(v)!))

  // Model routes, one row per route: {id, result: added | identical | conflict-kept-this-folder}.
  const p = isRecord(r.providers) ? r.providers : {}
  const routeRows = Array.isArray(p.routes) ? p.routes.filter(isRecord) : []
  const byResult = (...results: string[]): string[] => routeRows
    .filter(row => results.includes(String(row.result ?? '')))
    .flatMap(row => str(row.id) ?? [])
  const providersStatus = str(p.status)
  const fileConflicts = strings(r.conflicts)
  const profile = str(p.profile)
  // Not merged route by route: the whole older profile is a file conflict (saved in c/ under its own path).
  const providersSaved = relPath(p.saved) ?? (profile !== undefined && fileConflicts.includes(profile) ? resolve(`c/${profile}`) : undefined)
  const dm = isRecord(r.default_model) ? r.default_model : undefined
  const older = dm === undefined ? undefined : model(dm.older)
  const kept = dm === undefined ? undefined : model(dm.kept)

  // Other settings entries that differed: where the older values were saved.
  const settings = isRecord(r.settings) ? r.settings : isRecord(r.desktop_profile) ? r.desktop_profile : {}
  const settingsSaved = relPath(settings.saved) ?? providersSaved
  const covered = new Set<string>([
    ...(providersStatus === 'merged' ? [ROUTES_ENTRY] : []),
    ...(dm !== undefined && older !== undefined ? [DEFAULT_MODEL_ENTRY] : []),
  ])
  const settingsConflicts = unique(strings(settings.conflicts)).filter(id => !covered.has(id))
    .map(id => ({ id, ...(settingsSaved === undefined ? {} : { saved: settingsSaved }) }))

  // Keys and sign-ins by name: a kept reference or record is a conflict (this folder's value kept).
  const c = isRecord(r.credentials) ? r.credentials : {}
  const isModelRecord = (k: string): boolean => k.startsWith(MODEL_RECORD)
  const records = (key: string): { model: string[]; signIn: string[] } => {
    const all = strings(c[key])
    return { model: all.filter(isModelRecord), signIn: all.filter(k => !isModelRecord(k)) }
  }
  const added = records('added_records')
  const identical = records('identical_records')
  const keptRecords = records('kept_records')
  const credentialRoutes = (Array.isArray(c.routes) ? c.routes.filter(isRecord) : []).flatMap(v => str(v.route) === undefined
    ? []
    : [{ route: str(v.route)!, resolves: v.resolves === true ? true : v.resolves === false ? false : null }])

  const carry = typeof r.carry_conversations === 'boolean' ? r.carry_conversations : request?.carry_conversations === true
  const live = isRecord(r.live)
    ? {
        added: strings(r.live.added), identical: strings(r.live.identical), conflicts: strings(r.live.conflicts),
        ...(str(r.live.this_folder) === undefined ? {} : { thisFolder: str(r.live.this_folder)! }),
      }
    : undefined
  const skills = isRecord(r.skills) ? r.skills : {}
  const attachments = isRecord(r.attachments) ? r.attachments : {}
  const workspaceList = isRecord(r.workspace_list) ? r.workspace_list : {}
  const olderRecords = (Array.isArray(workspaceList.older_records) ? workspaceList.older_records.filter(isRecord) : []).map(o => ({
    ...(str(o.title) === undefined ? {} : { title: str(o.title)! }),
    ...(str(o.path) === undefined ? {} : { path: str(o.path)! }),
    sessions: num(o.sessions) ?? 0,
    readOnlyIntent: o.read_only_intent === true,
  }))
  return {
    ...(str(r.source) === undefined ? {} : { source: str(r.source)! }),
    carryConversations: carry,
    sessions,
    elsewhere,
    leftOut,
    providers: {
      added: byResult('added'),
      identical: byResult('identical'),
      conflicts: byResult('conflict-kept-this-folder', 'conflict'),
      ...(providersStatus === undefined ? {} : { status: providersStatus }),
      ...(providersSaved === undefined ? {} : { saved: providersSaved }),
      ...(Array.isArray(p.missing) ? { missing: strings(p.missing) } : {}),
    },
    ...(dm === undefined ? {} : {
      defaultModel: { ...(kept === undefined ? {} : { kept }), older: older ?? null, olderUsable: dm.older_usable === true && older !== undefined },
    }),
    settingsConflicts,
    fileConflicts: {
      paths: fileConflicts,
      ...(fileConflicts.length === 0 || str(r.conflicts_folder) === undefined ? {} : { folder: str(r.conflicts_folder)! }),
    },
    credentials: {
      added: unique([...strings(c.added_refs), ...added.model]),
      identical: unique([...strings(c.identical_refs), ...identical.model]),
      conflicts: unique([...strings(c.kept_refs), ...keptRecords.model]),
      routes: credentialRoutes,
      unreadable: c.unreadable === true,
    },
    signIns: { added: added.signIn, identical: identical.signIn, conflicts: keptRecords.signIn },
    ...(str(r.tree) === undefined ? {} : { tree: str(r.tree)! }),
    ...(live === undefined ? {} : { live }),
    skills: { added: unique(strings(skills.added).map(leaf)), conflicts: unique(strings(skills.conflicts).map(leaf)) },
    attachments: { added: num(attachments.added) ?? 0, conflicts: num(attachments.conflicts) ?? 0 },
    files: Array.isArray(r.files) ? r.files.length : 0,
    olderRecords,
  }
}

/** Where an import's conversations continue: the imported workspace the report names, else `<data>/workspace`. */
export function reportWorkspace(raw: unknown): string | undefined {
  if (!isRecord(raw)) return undefined
  if (typeof raw.workspace === 'string' && raw.workspace !== '') return raw.workspace
  const list = raw.workspace_list
  return isRecord(list) && typeof list.workspace === 'string' && list.workspace !== '' ? list.workspace : undefined
}

/** Body of the default-model route. */
export interface DefaultModelRequest {
  readonly provider: string
  readonly model: string
  /** The user chose "use without testing" (or another explicit confirmation). */
  readonly confirm?: boolean
}

export function parseDefaultModelRequest(body: unknown): { ok: true; request: DefaultModelRequest } | { ok: false; reason: string } {
  if (!isRecord(body)) return { ok: false, reason: 'body must be an object' }
  const { provider, model: m, confirm, ...rest } = body
  if (Object.keys(rest).length > 0) return { ok: false, reason: `unknown field ${Object.keys(rest)[0]}` }
  const id = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 200
  if (!id(provider) || !id(m)) return { ok: false, reason: 'provider and model are required' }
  if (confirm !== undefined && typeof confirm !== 'boolean') return { ok: false, reason: 'confirm must be a boolean' }
  return { ok: true, request: { provider, model: m, ...(confirm === true ? { confirm: true } : {}) } }
}

export type DefaultModelAnswer =
  | { readonly ok: true; readonly provider: string; readonly model: string }
  | { readonly ok: false; readonly error: 'not-tested' | 'unknown-route' | 'unknown-model' | 'unavailable' | 'failed' }
