/**
 * Project Viewers (contract C10), shared by the plugin Host (`workspace-viewer.ts`) and the workbench client
 * (`client/workspace-viewer-client.ts`). No Node or DOM API here.
 *
 * The OS Optics launcher (os-optics-agent `packaging/launcher/oso_launcher.py`, `ProjectViewers`) starts and stops
 * the Kit Viewer of each project (a workspace other than the OS Optics workspace) the workbench shows. The plugin
 * never starts a process: while a workbench window shows a conversation of a project in a view with the Viewer, the
 * client holds a lease on that project (the focused Session's workspace folder) through one Host route; the Host
 * resolves the folder in the runtime's own workspace list (an unknown folder is refused) and writes the list of leased projects to `oso/run/viewer-requests.json` in the data folder
 * (newest first, at most VIEWER_REQUEST_MAX). The launcher's loop starts a Viewer for each listed project (the bundled
 * Kit: `os-optics-kit view ... --tree <project> --live --embed --ensure --port 0 --parent-origin <workbench origin>`),
 * verifies its descriptor at `<project>/.os-optics/run/viewer.json`, stops it when the project leaves the list, and
 * says what it does in `oso/run/viewer-status.json`, which the Host reads back for the Viewer pane. The workbench
 * then reads and checks that descriptor exactly like any other (viewer-endpoint.ts, viewer-auth.ts).
 */

/** Browser-relative route on the runtime's authenticated `/api` channel (exact path, owner only). */
export const WORKSPACE_VIEWER_PATH = '/api/os-optics.workspace-viewer'

/** The launcher's request and status files, relative to the data folder (`OS_OPTICS_DATA_DIR`). */
export const VIEWER_REQUESTS_REL = 'oso/run/viewer-requests.json'
export const VIEWER_REQUESTS_SCHEMA = 'os-optics-agent.viewer-requests'
export const VIEWER_STATUS_REL = 'oso/run/viewer-status.json'
export const VIEWER_STATUS_SCHEMA = 'os-optics-agent.viewer-status'

/** At most this many projects are listed (the launcher's PROJECT_VIEWERS_MAX); a newer lease drops the oldest. */
export const VIEWER_REQUEST_MAX = 3
/** A client renews its lease this often while it shows the project. */
export const LEASE_RENEW_MS = 30_000
/** A lease nobody renewed for this long ends (the window closed, or left the project): its Viewer is stopped. */
export const LEASE_TTL_MS = 120_000
/** While the project's Viewer is still coming (or not yet known), the client asks again this often. */
export const LEASE_POLL_MS = 2_000

/** A lease holder: one Viewer pool (one window while it shows a view with the Viewer). */
export const HOLDER = /^[A-Za-z0-9_-]{8,64}$/

/**
 * What the launcher does about a listed project (`viewer-status.json`), plus the Host's own answers:
 * - `requested`: listed, the launcher has not taken it up yet;
 * - `starting`, `running`, `reused` (a healthy Viewer of the same project and input the Kit reused);
 * - `off`: the Kit refused the folder (`code`, e.g. EMBED_ENDPOINT_UNPROTECTED, and a plain `reason`);
 * - `refused`: not a project folder (`PROJECT_TOO_WIDE`, `PROJECT_PRIVATE`, `PROJECT_MISSING`);
 * - `failed`: the Viewer did not start (or kept stopping) after a few tries;
 * - `startup`: the OS Optics workspace, served by the launcher's own Viewer;
 * - `released`: the lease was given back.
 */
export type ProjectViewerState =
  | 'requested' | 'starting' | 'running' | 'reused' | 'off' | 'refused' | 'failed' | 'startup' | 'released'

/** The Host's answer to a lease request. */
export interface ProjectViewerAnswer {
  /** `running`: a launcher serves project Viewers; `none`: no launcher does here (a plain runtime). */
  readonly service: 'running' | 'none'
  readonly state?: ProjectViewerState
  readonly code?: string
  readonly reason?: string
}

/** Refusal codes a lease request can end with (HTTP 4xx). */
export type LeaseRefusal = 'bad-request' | 'unknown-workspace' | 'unavailable'

/**
 * Whether two folder paths name the same folder, in the spelling rules of the platform that wrote them (Windows: any
 * separator, any letter case).
 * @param a - one path.
 * @param b - another.
 * @param windows - compare as Windows paths.
 * @returns true when they are the same.
 */
export function samePlace(a: string, b: string, windows: boolean): boolean {
  const norm = (p: string): string => {
    const s = windows ? p.replace(/\//g, '\\').replace(/\\+$/, '') : p.replace(/\/+$/, '')
    return windows ? s.toLowerCase() : s
  }
  return norm(a) === norm(b) && a !== '' && b !== ''
}
