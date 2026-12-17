/**
 * Pure decisions behind the plugin's runtime brand surfaces (contract C5); `brand.tsx` wires them to the runtime.
 */
import { brandEn, brandZh } from './brand-locales.ts'
import { localizeOlderTitle } from '../import-contract.ts'
import { workspaceKey } from './viewer-layout.ts'
import type { ViewerLocale } from './viewer-protocol.ts'

/** The title the runtime gives `<data>/workspace` when the launcher registers it (the folder's own name). */
export const RUNTIME_DEFAULT_TITLE = 'workspace'

/** The default workspace's display name per Viewer locale (the plugin's own titles). */
export const DEFAULT_WORKSPACE_TITLES: Readonly<Record<ViewerLocale, string>> = {
  en: brandEn['workspace.default'],
  'zh-CN': brandZh['workspace.default'],
}

/** Titles the plugin may replace: the runtime's default and its own localized ones. Anything else is the user's. */
export const KNOWN_DEFAULT_TITLES: readonly string[] = [RUNTIME_DEFAULT_TITLE, ...Object.values(DEFAULT_WORKSPACE_TITLES)]

export interface WorkspaceRow {
  readonly workspaceId: string
  readonly path: string
  readonly title: string
}

/**
 * Whether two folder paths name the same folder as the workspace registry stores them.
 * @param a - one path.
 * @param b - the other.
 * @returns whether they are the same folder.
 */
export function samePath(a: string | undefined | null, b: string | undefined | null): boolean {
  const ka = workspaceKey(a ?? undefined)
  return ka !== undefined && ka === workspaceKey(b ?? undefined)
}

/**
 * The one rename the plugin makes: the record whose folder is the OS Optics default workspace and whose title is a
 * known default gets the active locale's display name. A user's own title, any other folder, and a name another
 * workspace already uses (titles are unique) are left alone.
 * @param rows - the workspace registry.
 * @param defaultPath - the OS Optics default workspace folder, if known.
 * @param locale - the active UI locale.
 * @returns the rename to request, or undefined.
 */
export function defaultWorkspaceRename(
  rows: readonly WorkspaceRow[], defaultPath: string | null | undefined, locale: ViewerLocale,
): { readonly workspaceId: string; readonly title: string } | undefined {
  if (defaultPath === null || defaultPath === undefined) return undefined
  const target = DEFAULT_WORKSPACE_TITLES[locale]
  const row = rows.find(r => samePath(r.path, defaultPath) && KNOWN_DEFAULT_TITLES.includes(r.title))
  if (row === undefined || row.title === target) return undefined
  if (rows.some(r => r.workspaceId !== row.workspaceId && r.title === target)) return undefined
  return { workspaceId: row.workspaceId, title: target }
}

/** Why the keeper asks for a rename. */
export type RenameReason = 'runtime-default' | 'start' | 'locale-change'

export interface DefaultTitleRename {
  readonly workspaceId: string
  readonly title: string
  readonly reason: RenameReason
}

/**
 * When one client renames the default workspace. The registry is shared by every client of the runtime (the desktop
 * window, a Remote-connection browser, two browser windows), and each client may show another language, so a client
 * never reacts to a title another client wrote between the plugin's own localized titles: that would rename back and
 * forth without end. A client renames
 *
 * - the runtime's own title (`workspace`), once per record per page;
 * - once when it starts (the first registry it sees that lists the default folder), so the name follows a language
 *   changed between runs;
 * - once per language switch in this client (`locale/change`, which the runtime emits only when the active language
 *   changes: a Settings choice, or the stored preference replacing the browser's language at start).
 *
 * Any other registry change (another client's rename included) is only shown. Clients started at the same time each
 * rename at most once; the last write wins and nothing follows.
 */
export class DefaultTitleKeeper {
  private started = false
  private localeRequested = false
  private readonly fromRuntime = new Set<string>()

  /** This client's language changed: the next registry seen may switch between the plugin's titles once. */
  localeChanged(): void {
    this.localeRequested = true
  }

  /**
   * Decide on the registry as it is now.
   * @param rows - the workspace registry.
   * @param defaultPath - the OS Optics default workspace folder, if known.
   * @param locale - this client's UI locale.
   * @returns the rename to request now, or undefined.
   */
  next(rows: readonly WorkspaceRow[], defaultPath: string | null | undefined, locale: ViewerLocale): DefaultTitleRename | undefined {
    if (defaultPath === null || defaultPath === undefined) return undefined
    // Not listed yet (the registry is still loading): decide nothing, keep the start and any language request.
    if (!rows.some(r => samePath(r.path, defaultPath))) return undefined
    let reason: RenameReason | undefined
    const runtimeNamed = rows.find(r => samePath(r.path, defaultPath) && r.title === RUNTIME_DEFAULT_TITLE)
    if (runtimeNamed !== undefined && !this.fromRuntime.has(runtimeNamed.workspaceId)) {
      this.fromRuntime.add(runtimeNamed.workspaceId)
      reason = 'runtime-default'
    } else if (!this.started) {
      reason = 'start'
    } else if (this.localeRequested) {
      reason = 'locale-change'
    }
    if (reason === undefined) return undefined
    this.started = true
    this.localeRequested = false
    const rename = defaultWorkspaceRename(rows, defaultPath, locale)
    return rename === undefined ? undefined : { ...rename, reason }
  }
}

/**
 * When one client puts the older-folder entries' titles in its language. The launcher marks the workspace entry it
 * keeps for an older OS Optics folder ("<name> (older OS Optics folder)", OLDER_TITLE_SUFFIX) in the language of the
 * import; this client shows that mark in its own language, by the rules of {@link DefaultTitleKeeper}: once when it
 * starts and once per language switch of this client, never in reaction to another client's rename. Only the mark
 * changes; a title without it (the user's own) is never touched, nor one whose new name another entry already has.
 */
export class OlderTitleKeeper {
  private due = true
  private readonly tried = new Set<string>()

  /** This client's language changed: put the marks in it once more. */
  localeChanged(): void {
    this.due = true
    this.tried.clear()
  }

  /**
   * @param rows - the workspace registry.
   * @param locale - this client's UI locale.
   * @returns the next rename to request, or undefined.
   */
  next(rows: readonly WorkspaceRow[], locale: ViewerLocale): { readonly workspaceId: string; readonly title: string } | undefined {
    if (!this.due || rows.length === 0) return undefined
    for (const row of rows) {
      if (this.tried.has(row.workspaceId)) continue
      const title = localizeOlderTitle(row.title, locale)
      if (title === row.title || rows.some(r => r.workspaceId !== row.workspaceId && r.title === title)) continue
      this.tried.add(row.workspaceId)
      return { workspaceId: row.workspaceId, title }
    }
    this.due = false
    this.tried.clear()
    return undefined
  }
}

/** Workspace display titles by folder (the registry's titles), for the workbench header. */
export type WorkspaceTitles = ReadonlyMap<string, string>

/**
 * Index the registry's titles by folder.
 * @param rows - the workspace registry.
 * @returns titles keyed by {@link workspaceKey}.
 */
export function workspaceTitles(rows: readonly WorkspaceRow[]): WorkspaceTitles {
  const out = new Map<string, string>()
  for (const r of rows) {
    const key = workspaceKey(r.path)
    if (key !== undefined && r.title.trim() !== '') out.set(key, r.title)
  }
  return out
}

/**
 * The display title of a folder: the registry's title, else the folder's own name.
 * @param titles - the registry's titles.
 * @param path - the folder.
 * @param fallback - the folder's name.
 * @returns the title.
 */
export function workspaceTitleOf(titles: WorkspaceTitles | undefined, path: string | undefined, fallback: string): string {
  const key = workspaceKey(path)
  return (key === undefined ? undefined : titles?.get(key)) ?? fallback
}

/** Which composer text the plugin shows: the runtime's own in plan mode, else start or continue. */
export type PlaceholderKind = 'plan' | 'start' | 'continue'

/**
 * @param state - the Session's plan mode and whether it has had a turn.
 * @returns which text to show.
 */
export function placeholderKind(state: { readonly planActive: boolean; readonly blank: boolean }): PlaceholderKind {
  if (state.planActive) return 'plan'
  return state.blank ? 'start' : 'continue'
}
