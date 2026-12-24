/**
 * What the Viewer pane says for a project (a workspace other than the OS Optics workspace) whose own Viewer the OS
 * Optics launcher serves (contract C10): starting, or why it cannot run there, in that project. It never sends the
 * user back to the OS Optics workspace. Framework-free so it runs under `node --test`.
 */
import type { ProjectViewerStatus } from './workspace-viewer-client.ts'
import type { ViewerState } from './viewer-pool.ts'
import type { ProjectViewerKey } from './project-viewer-locales.ts'

/** The pane for a project's Viewer. */
export interface ProjectPane {
  /** The sentence; undefined: the pool's own sentence stands (without the way back home). */
  readonly text?: ProjectViewerKey
  /** The launcher's code, folded away for support. */
  readonly code?: string
  /** The launcher's plain reason (English), folded away with the code. */
  readonly reason?: string
  /** Another try can help: the pane offers it. */
  readonly retry?: true
}

/** A start that takes longer than this gets a word that it is still being tried (the launcher allows each try 120 s). */
export const PROJECT_SLOW_MS = 45_000

const REFUSED: Readonly<Record<string, ProjectViewerKey>> = {
  PROJECT_TOO_WIDE: 'project.tooWide',
  PROJECT_PRIVATE: 'project.private',
  PROJECT_MISSING: 'project.missing',
}

/**
 * The pane for the focused project, or undefined when the launcher's view of it does not apply: not known yet, about
 * another workspace, the OS Optics workspace itself (its Viewer keeps its own sentences), no launcher serving project
 * Viewers here (`service: 'none'`), or a Viewer state the pool explains by itself (connected, connecting, refused).
 * @param state - the pool's state.
 * @param status - the launcher's view of the focused project (the lease's).
 * @param workspacePath - the focused Session's workspace folder.
 * @returns the pane, or undefined.
 */
export function projectViewerPane(state: ViewerState, status: ProjectViewerStatus | undefined, workspacePath: string | undefined): ProjectPane | undefined {
  if (status === undefined || workspacePath === undefined || status.workspacePath !== workspacePath || status.state === 'startup') return undefined
  // No launcher serves project Viewers here (a plain runtime, or a host without them): the pool's own sentences stand.
  if (status.service === 'none') return undefined
  if (state !== 'no-endpoint' && state !== 'disconnected') return undefined
  const folded = { ...(status.code === undefined ? {} : { code: status.code }), ...(status.reason === undefined ? {} : { reason: status.reason }) }
  switch (status.state) {
    case 'requested':
    case 'starting':
      // A code here is the last failed try's: the launcher is at its next one.
      return status.code === undefined ? { text: 'project.starting' } : { text: 'project.startingAgain', ...folded }
    case 'running':
    case 'reused':
      // Running, and its descriptor not read yet (it is published once the Viewer is ready): it is still coming.
      return state === 'no-endpoint' ? { text: 'project.starting' } : {}
    case 'refused':
      return { text: REFUSED[status.code ?? ''] ?? 'project.off', ...folded, ...(status.code === 'PROJECT_MISSING' ? { retry: true as const } : {}) }
    case 'off':
      return { text: status.code === 'EMBED_ENDPOINT_UNPROTECTED' ? 'project.unprotected' : 'project.off', ...folded, retry: true }
    case 'failed':
      return { text: 'project.failed', ...folded, retry: true }
    default:
      return {}
  }
}
