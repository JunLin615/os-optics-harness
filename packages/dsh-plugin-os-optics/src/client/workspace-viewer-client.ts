/**
 * Browser half of the project Viewers (contract C10, `../workspace-viewer-contract.ts`): one lease per Viewer pool
 * (a window while it shows a view with the Viewer) on the project of the focused Session, held through the plugin
 * Host's route, and what the OS Optics launcher says about that project's Viewer for the Viewer pane.
 *
 * - `focus(target)`: the focused Session's workspace folder. It gets a lease at once, renewed every
 *   LEASE_RENEW_MS (and asked again every LEASE_POLL_MS while its Viewer is still coming). Moving to another
 *   workspace stops renewing the old lease, which ends by itself after LEASE_TTL_MS (a quick return finds the Viewer
 *   still running).
 * - `retry()`: the launcher gave up on this project's Viewer and the user asks for another try.
 * - `dispose()`: the pool goes away (Chat Only, the panel unmounts): the lease is given back at once, so this
 *   window's project Viewer stops unless another window still shows the project.
 *
 * Nothing here reads or trusts a Viewer: the pool still reads and verifies the descriptor the launcher's Viewer
 * publishes (viewer-endpoint.ts, viewer-auth.ts). No React here.
 */
import {
  LEASE_POLL_MS, LEASE_RENEW_MS, WORKSPACE_VIEWER_PATH, type ProjectViewerAnswer, type ProjectViewerState,
} from '../workspace-viewer-contract.ts'
import { route } from '../import-contract.ts'
import { cell, type Cell, type Observable } from './observable.ts'

/** What the pane knows about the focused project's Viewer: undefined while it is not known (or not asked). */
export interface ProjectViewerStatus {
  /** The workspace folder the status is about (the focused Session's `workspacePath`). */
  readonly workspacePath: string
  readonly service: 'running' | 'none'
  readonly state?: ProjectViewerState
  readonly code?: string
  readonly reason?: string
}

export interface LeaseDeps {
  readonly fetcher: typeof fetch
  /** The holder id (random by default). */
  readonly holder?: string
  readonly setTimer?: (fn: () => void, ms: number) => unknown
  readonly clearTimer?: (timer: unknown) => void
}

/** States after which the client only renews (nothing more is coming by itself). */
const SETTLED = new Set<ProjectViewerState>(['running', 'reused', 'off', 'refused', 'failed', 'startup'])

function randomHolder(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(12))
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')
}

/** One window's lease on the project it shows. */
export class WorkspaceViewerLease {
  readonly holder: string
  private readonly cell: Cell<ProjectViewerStatus | undefined> = cell<ProjectViewerStatus | undefined>(undefined)
  private readonly deps: LeaseDeps
  private workspacePath: string | undefined
  private timer: unknown
  private generation = 0
  private disposed = false

  constructor(deps: LeaseDeps) {
    this.deps = deps
    this.holder = deps.holder ?? randomHolder()
  }

  /** The focused project's Viewer, as the launcher reports it. */
  get status(): Observable<ProjectViewerStatus | undefined> { return this.cell }

  /**
   * Follow the focused Session's workspace.
   * @param target - the focused Session, or undefined.
   * @param target.workspacePath - the Session's workspace folder (its registration root).
   */
  focus(target: { readonly workspacePath?: string | undefined } | undefined): void {
    if (this.disposed) return
    const next = target?.workspacePath
    if (next === this.workspacePath) return
    this.stopTimer()
    this.generation++
    this.workspacePath = next
    this.cell.set(undefined)
    if (next !== undefined) void this.ask(next, this.generation)
  }

  /** Ask the launcher to try the focused project's Viewer again. */
  retry(): void {
    const path = this.workspacePath
    if (this.disposed || path === undefined) return
    this.stopTimer()
    void this.ask(path, ++this.generation, true)
  }

  /** Give the lease back and stop. */
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.stopTimer()
    this.generation++
    const path = this.workspacePath
    this.workspacePath = undefined
    if (path !== undefined) void this.call(path, false)
  }

  private stopTimer(): void {
    if (this.timer !== undefined) (this.deps.clearTimer ?? ((t) => { clearTimeout(t as ReturnType<typeof setTimeout>) }))(this.timer)
    this.timer = undefined
  }

  private async ask(workspacePath: string, generation: number, retry = false): Promise<void> {
    const answer = await this.call(workspacePath, true, retry)
    if (this.disposed || generation !== this.generation) return
    if (answer !== undefined) {
      const now = this.cell.getSnapshot()
      const same = now !== undefined && now.workspacePath === workspacePath && now.service === answer.service && now.state === answer.state
        && now.code === answer.code && now.reason === answer.reason
      if (!same) this.cell.set({ workspacePath, ...answer })
    }
    const settled = answer !== undefined && (answer.service === 'none' || (answer.state !== undefined && SETTLED.has(answer.state)))
    const wait = settled ? LEASE_RENEW_MS : answer === undefined ? LEASE_RENEW_MS : LEASE_POLL_MS
    this.timer = (this.deps.setTimer ?? setTimeout)(() => {
      this.timer = undefined
      if (!this.disposed && generation === this.generation) void this.ask(workspacePath, generation)
    }, wait)
  }

  private async call(workspacePath: string, want: boolean, retry = false): Promise<ProjectViewerAnswer | undefined> {
    try {
      const response = await this.deps.fetcher(route(WORKSPACE_VIEWER_PATH), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ workspace_path: workspacePath, holder: this.holder, want, ...(retry ? { retry } : {}) }),
        credentials: 'same-origin',
        cache: 'no-store',
        ...(want ? {} : { keepalive: true }),
      })
      if (!response.ok) return undefined
      const body = await response.json() as ProjectViewerAnswer
      if (body === null || typeof body !== 'object' || (body.service !== 'running' && body.service !== 'none')) return undefined
      return body
    } catch {
      return undefined
    }
  }
}
