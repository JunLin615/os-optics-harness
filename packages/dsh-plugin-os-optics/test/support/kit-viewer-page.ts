/**
 * The workbench's production Viewer bridge in a plain page, for `kit-viewer-browser.test.ts`: the window's ViewerPool,
 * its iframes (ViewerFrames: the srcdoc boundary and the sandboxed Viewer iframe) and the browser probe, wired as
 * `src/client/index.tsx` and `Workbench.tsx` wire them. Only the descriptor read differs: the workbench reads
 * `.os-optics/run/viewer.json` through the runtime's workspace-files Remote; this page asks the test's own server for
 * that same file (`/descriptor?workspace=`). Bundled by the test with esbuild; nothing here runs in Node.
 */
import { ViewerPool, type EndpointRead, type FocusTarget, type PoolSnapshot } from '../../src/client/viewer-pool.ts'
import { ViewerFrames } from '../../src/client/viewer-frames.ts'
import { probeViewer } from '../../src/client/viewer-frame.ts'
import { selectMessage } from '../../src/client/viewer-protocol.ts'

/** What the test reads of the pool (plain data: the descriptor's credential stays in the page). */
export interface PageView {
  readonly state: PoolSnapshot['state']
  readonly visibleUrl: string | undefined
  readonly contextId: string | undefined
  readonly selection: string | null | undefined
  readonly selectionDetail: PoolSnapshot['selectionDetail']
  readonly accepted: number
  readonly lateProofs: number
  readonly refusal: PoolSnapshot['refusal']
  readonly rejected: PoolSnapshot['rejected']
  readonly entries: readonly {
    readonly url: string
    readonly origin: string
    readonly instanceId: string
    readonly state: string
    readonly authed: boolean
    readonly verifiedInstanceId: string | undefined
    readonly page: string | undefined
    readonly capabilities: readonly string[]
    readonly frameKey: number
    readonly loadSeq: number
  }[]
}

export interface PageApi {
  focus(target: FocusTarget | undefined): void
  view(): PageView
  /** As the workbench's `selectNode`: the node with the focused Session's branch and working context. */
  selectNode(nodeId: string): boolean
}

const readEndpoint = async (target: FocusTarget, signal: AbortSignal): Promise<EndpointRead> => {
  const response = await fetch(`/descriptor?workspace=${encodeURIComponent(target.workspacePath ?? '')}`, { signal, cache: 'no-store' })
  if (response.status === 404) return { kind: 'missing', code: 'workspace-file/not-found' }
  if (!response.ok) return { kind: 'error', message: `HTTP ${response.status}` }
  return { kind: 'ok', text: await response.text() }
}

const pool = new ViewerPool({ readEndpoint, probe: probeViewer, hostOrigin: location.origin })
const frames = new ViewerFrames(pool)
frames.setTitle('OS Optics Viewer')
document.body.append(frames.element)
// Workbench.tsx: messages delivered to the DSH window itself go to the pool too (and are refused there).
window.addEventListener('message', (event) => { pool.handleMessage(event, window) })
pool.start()

const api: PageApi = {
  focus: (target) => { pool.focus(target) },
  view: () => {
    const s = pool.snapshot.getSnapshot()
    return {
      state: s.state,
      visibleUrl: s.visibleUrl,
      contextId: s.contextId,
      selection: s.selection,
      selectionDetail: s.selectionDetail,
      accepted: s.accepted,
      lateProofs: (s as { lateProofs?: number }).lateProofs ?? 0,
      refusal: s.refusal,
      rejected: s.rejected,
      entries: s.entries.map(e => ({
        url: e.url, origin: e.origin, instanceId: e.endpoint.instanceId, state: e.state, authed: e.authed,
        verifiedInstanceId: e.verifiedInstanceId, page: e.page, capabilities: e.capabilities, frameKey: e.frameKey, loadSeq: e.loadSeq,
      })),
    }
  },
  selectNode: (nodeId) => {
    const target = pool.snapshot.getSnapshot().focus
    const message = selectMessage(nodeId, { branch: target?.branch, context: target?.workingDirectory ?? target?.workspacePath })
    return message !== undefined && pool.post(message)
  },
}
;(window as unknown as { __wb: PageApi }).__wb = api
