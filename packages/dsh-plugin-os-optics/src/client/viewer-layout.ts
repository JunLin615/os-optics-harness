/**
 * The workbench view (owner decision, Dec 2026), chosen in the header and kept per workspace folder in this browser
 * profile (`localStorage`, like the chat presentation), so each project opens the way it was last used:
 *
 * - `presentation`, **Command Center**: the Kit's broadcast-style Live page (the default);
 * - `workspace`, **Engineering View**: the Live page's engineering workspace, the optical model and design controls
 *   first and diagnostics on demand;
 * - `chat`, **Chat Only**: the conversation alone at full width. Host-side only: the workbench closes its Viewer
 *   frames and stops watching the Viewer until another view is chosen.
 *
 * Only the user changes the view: activity, the design mode, parallel work, the agent's `ui.layout` events and a
 * Viewer reconnecting never do. The default is stored as absence, so a workspace without a stored choice (also every
 * workspace that had the old default, `workspace`, stored as absence) opens as Command Center.
 *
 * The two Viewer layouts reach the Viewer as `os-optics.layout {layout}` (contract C4), sent only to an authenticated
 * Viewer whose `ready` announced the `layout` capability (the Kit's Live page); a Viewer that did not (an older Kit,
 * the classic or audit page) is never sent it.
 */
import { BRIDGE_VERSION } from './viewer-auth.ts'

/** The layouts the Viewer itself shows (the bridge's `os-optics.layout`). */
export const VIEWER_LAYOUTS = ['workspace', 'presentation'] as const
export type ViewerLayout = typeof VIEWER_LAYOUTS[number]

/** The header's views, in the order shown: the two Viewer layouts and the host-only Chat Only. */
export const WORKBENCH_VIEWS = ['presentation', 'workspace', 'chat'] as const
export type WorkbenchView = typeof WORKBENCH_VIEWS[number]

/** The default view, and the Viewer layout it shows: Command Center. */
export const DEFAULT_VIEWER_LAYOUT = 'presentation' satisfies ViewerLayout & WorkbenchView
/** Bridge capability a Viewer announces in `ready` when it accepts `os-optics.layout`. */
export const LAYOUT_CAPABILITY = 'layout'
export const VIEWER_LAYOUT_STORAGE_KEY = 'osOptics.workbench.viewerLayout'
/** Workspaces remembered at most; the least recently chosen is forgotten first. */
export const VIEWER_LAYOUT_MAX_ENTRIES = 64

export interface ViewerLayoutMessage {
  readonly type: 'os-optics.layout'
  readonly v: 1
  readonly layout: ViewerLayout
}

/** Minimal `Storage` face (tests pass a Map-backed one). */
export interface LayoutStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

export function isViewerLayout(value: unknown): value is ViewerLayout {
  return typeof value === 'string' && (VIEWER_LAYOUTS as readonly string[]).includes(value)
}

export function isWorkbenchView(value: unknown): value is WorkbenchView {
  return typeof value === 'string' && (WORKBENCH_VIEWS as readonly string[]).includes(value)
}

/** Whether the view shows the Viewer at all (Chat Only does not). */
export function viewShowsViewer(view: WorkbenchView): view is ViewerLayout {
  return isViewerLayout(view)
}

/** This window's `localStorage`, when the page may use it. */
export function layoutStorage(): LayoutStorage | undefined {
  try {
    return globalThis.localStorage ?? undefined
  } catch {
    return undefined
  }
}

/**
 * The key a workspace folder is remembered under: separators unified and a trailing one dropped, so `C:\a\` and
 * `C:/a` are one workspace; Windows drive paths compare case-insensitively.
 * @param path - the workspace folder.
 * @returns the key, or undefined without a folder.
 */
export function workspaceKey(path: string | undefined): string | undefined {
  if (path === undefined || path === '') return undefined
  let key = path.replace(/\\/g, '/')
  if (key.length > 1) key = key.replace(/\/+$/, '')
  if (key === '') key = '/'
  return /^[A-Za-z]:(\/|$)/.test(key) || path.startsWith('\\\\') ? key.toLowerCase() : key
}

function readAll(storage: LayoutStorage | undefined): [string, WorkbenchView][] {
  if (storage === undefined) return []
  let raw: string | null
  try {
    raw = storage.getItem(VIEWER_LAYOUT_STORAGE_KEY)
  } catch {
    return []
  }
  if (raw === null) return []
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter((e): e is [string, WorkbenchView] => Array.isArray(e) && e.length === 2 && typeof e[0] === 'string' && isWorkbenchView(e[1]))
  } catch {
    return []
  }
}

/**
 * The view remembered for a workspace, else the default (Command Center).
 * @param storage - where choices are kept (undefined: none, e.g. storage is unavailable).
 * @param path - the workspace folder.
 * @returns the view.
 */
export function readViewerLayout(storage: LayoutStorage | undefined, path: string | undefined): WorkbenchView {
  const key = workspaceKey(path)
  if (key === undefined) return DEFAULT_VIEWER_LAYOUT
  return readAll(storage).find(([k]) => k === key)?.[1] ?? DEFAULT_VIEWER_LAYOUT
}

/**
 * Remember a workspace's view. The default (Command Center) is stored by forgetting the workspace; Engineering View
 * and Chat Only are stored; at most {@link VIEWER_LAYOUT_MAX_ENTRIES} workspaces are kept, the most recent choice last.
 * @param storage - where choices are kept.
 * @param path - the workspace folder.
 * @param layout - the chosen view.
 */
export function writeViewerLayout(storage: LayoutStorage | undefined, path: string | undefined, layout: WorkbenchView): void {
  const key = workspaceKey(path)
  if (storage === undefined || key === undefined) return
  const kept = readAll(storage).filter(([k]) => k !== key)
  if (layout !== DEFAULT_VIEWER_LAYOUT) kept.push([key, layout])
  try {
    storage.setItem(VIEWER_LAYOUT_STORAGE_KEY, JSON.stringify(kept.slice(-VIEWER_LAYOUT_MAX_ENTRIES)))
  } catch {
    // Storage can be unavailable (private mode, quota); the choice still applies for this page.
  }
}

/** The bridge message. */
export function layoutMessage(layout: ViewerLayout): ViewerLayoutMessage {
  return { type: 'os-optics.layout', v: BRIDGE_VERSION, layout }
}

/**
 * Whether a Viewer takes the layout message: its current document proved itself and its `ready` announced it.
 * @param entry - the visible pool entry's capabilities and authentication.
 * @returns whether to send and show the control.
 */
export function acceptsLayout(entry: { readonly authed: boolean; readonly announced: boolean; readonly capabilities: readonly string[] } | undefined): boolean {
  return entry !== undefined && entry.authed && entry.announced && entry.capabilities.includes(LAYOUT_CAPABILITY)
}

/** One Viewer document (pool entry URL, iframe generation, load) and how many `ready`s the entry had taken. */
export interface ViewerDocumentRef {
  readonly url: string
  readonly frameKey: number
  readonly loadSeq: number
  readonly announceSeq: number
}

/** What the workbench last posted, and to which document. */
export interface PostedLayout extends ViewerDocumentRef {
  readonly layout: ViewerLayout
  /** A `ready` already named another layout after an earlier post of this one (see {@link nextPost}). */
  readonly doubted?: boolean
}

/**
 * The layout the Viewer itself reports when it did not take the one the workbench posted: a `ready` the same document
 * sent after that post (a renewed authentication or a focus change) names another layout. The Kit names the layout in
 * force in each `ready`; an older Kit, or one that keeps its own choice, may name another. The echo in the `ready`
 * that came before the post, a `ready` without a layout, and another document say nothing about the post.
 * @param posted - the last post, if any.
 * @param visible - the visible Viewer's document and its last echoed layout.
 * @returns the Viewer's layout when it differs from the post, else undefined.
 */
export function declinedLayout(
  posted: PostedLayout | undefined,
  visible: (ViewerDocumentRef & { readonly layout: ViewerLayout | undefined }) | undefined,
): ViewerLayout | undefined {
  if (posted === undefined || visible === undefined || visible.layout === undefined) return undefined
  if (posted.url !== visible.url || posted.frameKey !== visible.frameKey || posted.loadSeq !== visible.loadSeq) return undefined
  if (visible.announceSeq <= posted.announceSeq) return undefined
  return visible.layout === posted.layout ? undefined : visible.layout
}

/**
 * What to remember of the next post, and the Viewer's own layout once it is certain. One differing `ready` proves
 * nothing: a Viewer that is being challenged again ignores the layout sent meanwhile, and a `ready` can cross it. The
 * workbench posts again after each `ready`, so a Viewer that names another layout after that too keeps its own.
 * @param posted - the last post, if any.
 * @param doc - the visible Viewer's document and its last echoed layout.
 * @param layout - the layout about to be posted.
 * @returns the post to remember, and the layout the Viewer kept, if it did.
 */
export function nextPost(
  posted: PostedLayout | undefined,
  doc: ViewerDocumentRef & { readonly layout: ViewerLayout | undefined },
  layout: ViewerLayout,
): { readonly post: PostedLayout; readonly kept: ViewerLayout | undefined } {
  const other = declinedLayout(posted, doc)
  const same = posted !== undefined && posted.layout === layout && posted.url === doc.url
    && posted.frameKey === doc.frameKey && posted.loadSeq === doc.loadSeq
  const waiting = same && posted.doubted === true && posted.announceSeq === doc.announceSeq
  const { url, frameKey, loadSeq, announceSeq } = doc
  return {
    post: { url, frameKey, loadSeq, announceSeq, layout, doubted: waiting || (same && other !== undefined) },
    kept: same && posted.doubted === true ? other : undefined,
  }
}
