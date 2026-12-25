/**
 * The requirement and solution of an imported conversation. The runtime stores them by conversation id in the data
 * folder (`oso/designs/bindings.json`), and the import does not copy that file: its paths are the older folder's, and
 * a continued conversation has a new id. Without them a continued conversation would start in the workspace's root,
 * with an empty Viewer, and its next design work would open a second requirement.
 *
 * The older folder is only read, and may be gone (deleted after the import): the conversation is then left unbound,
 * and the assistant asks which requirement it goes on with.
 */
import { readFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { BINDINGS_FILE, isBinding, readDesign } from './design-binding.ts'
import type { DesignBinding } from './design-binding-contract.ts'
import type { ImportRecord } from './import-files.ts'

/** The part of the bindings store this uses (`DesignBindings`). */
export interface BindingStore {
  entries(): Iterable<[string, DesignBinding]>
  bind(sessionId: string, binding: DesignBinding): void
}

interface Report {
  readonly source?: unknown
  readonly workspace_list?: { readonly older_workspace?: unknown; readonly moves?: unknown }
  readonly sessions_elsewhere?: unknown
}

const text = (value: unknown): value is string => typeof value === 'string' && value !== ''

/** A folder path to compare by: links resolved where it exists, case-insensitive on Windows. */
function placeKey(path: string): string {
  let real = path
  try { real = realpathSync.native(path) } catch { /* as written */ }
  return process.platform === 'win32' ? real.toLowerCase() : real
}

/** The bindings of the older folder, by conversation id (empty when it is gone or has none). */
function olderBindings(report: Report): Record<string, unknown> {
  if (!text(report.source)) return {}
  try {
    const doc = JSON.parse(readFileSync(join(report.source, ...BINDINGS_FILE), 'utf8')) as { sessions?: unknown } | null
    return doc !== null && typeof doc.sessions === 'object' && doc.sessions !== null ? doc.sessions as Record<string, unknown> : {}
  } catch {
    return {}
  }
}

/** The places of the older folder's own workspace, now and before it was moved. */
function olderWorkspaces(report: Report): Set<string> {
  const { older_workspace: older, moves } = report.workspace_list ?? {}
  const places = [older, ...(Array.isArray(moves) ? moves.flat() : []), text(report.source) ? join(report.source, 'workspace') : undefined]
  return new Set(places.filter(text).map(placeKey))
}

/**
 * Bind conversation `as` to what the older conversation `original` worked on, when it has no binding here and the
 * requirement exists here (an older design tree kept aside by the import does not).
 * @param workspace - the imported workspace, for a requirement of the older folder's own one. A requirement of
 *   another folder stays where it is.
 */
export function carryBinding(store: BindingStore, record: ImportRecord, original: string, as: string, workspace: string): boolean {
  const report = (record.report ?? {}) as Report
  const older = olderBindings(report)[original]
  if (!isBinding(older) || [...store.entries()].some(([id]) => id === as)) return false
  // The working folder is found again from the requirement's own record.
  const { dir: _dir, ...rest } = older
  const binding = olderWorkspaces(report).has(placeKey(older.workspace)) ? { ...rest, workspace } : rest
  if (readDesign(binding.workspace, binding.design) === undefined) return false
  store.bind(as, binding)
  return true
}

/** The conversations of other folders, which the import brings under their own ids, keep their bindings. */
export function carryBindingsElsewhere(store: BindingStore, record: ImportRecord, workspace: string): void {
  const rows = ((record.report ?? {}) as Report).sessions_elsewhere
  for (const row of Array.isArray(rows) ? rows as ({ id?: unknown } | null)[] : []) {
    if (text(row?.id)) carryBinding(store, record, row.id, row.id, workspace)
  }
}
