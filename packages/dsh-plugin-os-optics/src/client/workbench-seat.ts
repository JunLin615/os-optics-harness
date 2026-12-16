/**
 * Where the workbench sits in the runtime's layout (contract C6). Framework-free, so it runs under `node --test`.
 *
 * The workbench is the Conversation seat: it registers into the root `main` keyed slot under the runtime's reserved key
 * `conversation` at a priority below ui-conversation's own entry (0). The keyed slot renders the lowest priority, so
 * every runtime navigation that shows a Session (`selectPanel(null)`: startup, reload, a Session or history row, New
 * session, a workspace, archive) shows the workbench, with no navigation follower in this plugin. If the workbench entry
 * crashes, the slot falls back to the runtime's own conversation; disposing the plugin restores it too.
 */
import type { ILayout } from '@deepseek-ai/dsh-client-ui-layout/client'

/** The runtime's reserved `main` key for the Conversation (`selectPanel(null)` shows it). */
export const WORKBENCH_MAIN_KEY = 'conversation'
/** Below ui-conversation's default 0: the workbench shadows the runtime's conversation panel in that cell. */
export const WORKBENCH_MAIN_PRIORITY = -1

/**
 * The workbench's `main` registration options, minus its component.
 * @param sessionSlot - name of the session-maybe child that follows the host's main Session.
 * @param inject - the entry's injected props.
 * @returns options for `ctx.slots.register`.
 */
export function workbenchMainEntry<const S extends string, I>(sessionSlot: S, inject: () => I) {
  return {
    name: 'main',
    key: WORKBENCH_MAIN_KEY,
    priority: WORKBENCH_MAIN_PRIORITY,
    children: { [sessionSlot]: { kind: 'single', scope: 'session-maybe' } } as { [K in S]: { kind: 'single'; scope: 'session-maybe' } },
    inject,
  } as const
}

/**
 * Show the workbench for a user-initiated entry (the More menu's import, a Start view entry point). It only leaves a
 * global page (Plugins, Schedules) the user is on; on the Conversation seat it does nothing, so it never aborts a
 * navigation the entry point starts.
 * @param layout - the runtime's `ctx.layout`.
 * @returns whether it left a global page.
 */
export function showWorkbench(layout: Pick<ILayout, 'panelInfo' | 'selectPanel'>): boolean {
  if (layout.panelInfo.getSnapshot().activePanelId === null) return false
  layout.selectPanel(null)
  return true
}

/**
 * What the main cell shows, for diagnostics: `workbench` on the Conversation seat, else the global page's key.
 * @param activePanelId - the runtime's selected global panel, or null.
 * @returns the name for the diagnostics' `Panel` line.
 */
export function shownPanel(activePanelId: string | null): string {
  return activePanelId ?? 'workbench'
}
