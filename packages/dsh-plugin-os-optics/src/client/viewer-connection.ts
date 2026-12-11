/**
 * Viewer connection state machine. It polls the endpoint file through an
 * injected reader, checks loopback liveness through an injected probe, owns
 * the iframe generation (`frameKey`) and validates bridge messages. React is
 * only a view over its snapshot, so the logic runs under `node --test`.
 *
 *   no-session ──▶ no-endpoint ◀──▶ refused
 *                      │ endpoint published
 *                      ▼
 *                 connecting ──ready──▶ connected
 *                      ▲                    │ probe fails
 *                      └──probe recovers── disconnected
 */
import { cell, type Cell, type Observable } from './observable.ts'
import { parseViewerEndpoint, sameViewer, type ViewerEndpoint, type ViewerEndpointRefusal } from './viewer-endpoint.ts'
import { acceptViewerMessage, type ViewerMessageLike, type ViewerOutbound, type ViewerRejection } from './viewer-protocol.ts'

/** Connection state shown by the workbench. */
export type ViewerState = 'no-session' | 'no-endpoint' | 'refused' | 'connecting' | 'connected' | 'disconnected'

/** Result of reading the endpoint file. */
export type EndpointRead =
  | { readonly kind: 'ok'; readonly text: string }
  | { readonly kind: 'missing'; readonly code?: string }
  | { readonly kind: 'too-large' }
  | { readonly kind: 'error'; readonly message: string }

/** Immutable connection snapshot. */
export interface ViewerSnapshot {
  readonly state: ViewerState
  readonly endpoint: ViewerEndpoint | undefined
  readonly refusal: { readonly reason: ViewerEndpointRefusal; readonly detail?: string } | undefined
  /** Iframe generation; a change remounts the iframe (reload). */
  readonly frameKey: number
  /** Instance id the Viewer announced in its last `os-optics.ready`. */
  readonly readyInstanceId: string | undefined
  /** Last node the Viewer reported through `os-optics.selection`. */
  readonly selection: string | null | undefined
  /** Accepted inbound messages since start. */
  readonly accepted: number
  /** Dropped inbound messages by reason. */
  readonly rejected: Readonly<Partial<Record<ViewerRejection, number>>>
  /** Outcome of the last endpoint read (`ok`, `missing:<code>`, `error:<message>`), for diagnostics. */
  readonly lastRead: string | undefined
  /** Bounded state history for diagnostics and tests. */
  readonly history: readonly { readonly state: ViewerState; readonly at: number }[]
}

/** Everything the controller needs from its environment. */
export interface ViewerConnectionDeps {
  /** Read the endpoint file, or undefined when no Session/workspace is bound. */
  readonly readEndpoint: ((signal: AbortSignal) => Promise<EndpointRead>) | undefined
  /** Resolve true when an HTTP response arrives from the URL (any status), false on a network failure. */
  readonly probe: (url: string, signal: AbortSignal) => Promise<boolean>
  readonly now?: () => number
  /** Poll interval in ms. */
  readonly pollMs?: number
  /** Reload the frame if no `ready` arrives within this many ms while the Viewer answers HTTP. */
  readonly readyTimeoutMs?: number
}

const HISTORY_LIMIT = 64

/** Owns one workspace's Viewer connection. */
export class ViewerConnection {
  readonly snapshot: Observable<ViewerSnapshot>
  private readonly cell: Cell<ViewerSnapshot>
  private readonly now: () => number
  private readonly pollMs: number
  private readonly readyTimeoutMs: number
  private frameWindow: unknown = null
  private connectingSince = 0
  private timer: ReturnType<typeof setTimeout> | undefined
  private readonly abort = new AbortController()
  private running = false
  private readonly deps: ViewerConnectionDeps

  constructor(deps: ViewerConnectionDeps) {
    this.deps = deps
    this.now = deps.now ?? Date.now
    this.pollMs = deps.pollMs ?? 1000
    this.readyTimeoutMs = deps.readyTimeoutMs ?? 10_000
    const initial: ViewerState = deps.readEndpoint === undefined ? 'no-session' : 'no-endpoint'
    this.cell = cell<ViewerSnapshot>({
      state: initial,
      endpoint: undefined,
      refusal: undefined,
      frameKey: 0,
      readyInstanceId: undefined,
      selection: undefined,
      accepted: 0,
      rejected: {},
      lastRead: undefined,
      history: [{ state: initial, at: this.now() }],
    })
    this.snapshot = this.cell
  }

  /** Start polling. Idempotent. */
  start(): void {
    if (this.running || this.abort.signal.aborted || this.deps.readEndpoint === undefined) return
    this.running = true
    void this.loop()
  }

  /** Stop polling and abort in-flight reads. */
  dispose(): void {
    this.abort.abort()
    if (this.timer !== undefined) clearTimeout(this.timer)
    this.frameWindow = null
  }

  /**
   * Bind the current iframe window (or null when it unmounts).
   * @param win - the iframe's `contentWindow`.
   */
  attachFrame(win: unknown): void {
    this.frameWindow = win ?? null
  }

  /**
   * Validate one window message and apply it.
   * @param event - the received message event.
   * @returns whether it was accepted.
   */
  handleMessage(event: ViewerMessageLike): boolean {
    const current = this.cell.getSnapshot()
    const result = acceptViewerMessage(event, { window: this.frameWindow, origin: current.endpoint?.origin })
    if (!result.ok) {
      // Messages that are not addressed to us at all (another frame, the app itself)
      // are counted too: the counters are diagnostics, not an error signal.
      this.cell.update(s => ({ ...s, rejected: { ...s.rejected, [result.reason]: (s.rejected[result.reason] ?? 0) + 1 } }))
      return false
    }
    const message = result.message
    if (message.type === 'os-optics.ready') {
      this.patch({ readyInstanceId: message.instanceId, accepted: current.accepted + 1 }, 'connected')
    } else {
      this.patch({ selection: message.nodeId, accepted: current.accepted + 1 })
    }
    return true
  }

  /**
   * Post one message to the connected Viewer at its exact origin.
   * @param message - outbound message.
   * @returns whether it was sent.
   */
  post(message: ViewerOutbound): boolean {
    const { state, endpoint } = this.cell.getSnapshot()
    const win = this.frameWindow as { postMessage?: (data: unknown, targetOrigin: string) => void } | null
    if (state !== 'connected' || endpoint === undefined || win === null || typeof win.postMessage !== 'function') return false
    win.postMessage(message, endpoint.origin)
    return true
  }

  /** Force one poll now (used after a file-change notification). */
  async pollNow(): Promise<void> {
    await this.tick()
  }

  private async loop(): Promise<void> {
    if (this.abort.signal.aborted) return
    await this.tick()
    if (this.abort.signal.aborted) return
    this.timer = setTimeout(() => { void this.loop() }, this.pollMs)
  }

  private ticking: Promise<void> | undefined

  private async tick(): Promise<void> {
    if (this.ticking !== undefined) return this.ticking
    this.ticking = this.tickOnce().finally(() => { this.ticking = undefined })
    return this.ticking
  }

  private async tickOnce(): Promise<void> {
    const read = this.deps.readEndpoint
    if (read === undefined) return
    const signal = this.abort.signal
    let result: EndpointRead
    try {
      result = await read(signal)
    } catch (error) {
      result = { kind: 'error', message: error instanceof Error ? error.message : String(error) }
    }
    if (signal.aborted) return
    const lastRead = result.kind === 'missing'
      ? `missing${result.code === undefined ? '' : `:${result.code}`}`
      : result.kind === 'error' ? `error:${result.message}` : result.kind
    if (this.cell.getSnapshot().lastRead !== lastRead) this.patch({ lastRead })
    const current = this.cell.getSnapshot()
    if (result.kind === 'missing') {
      if (current.state !== 'no-endpoint' || current.endpoint !== undefined) {
        this.patch({ endpoint: undefined, refusal: undefined, readyInstanceId: undefined }, 'no-endpoint')
      }
      return
    }
    if (result.kind === 'error') return // transient: keep the last known state
    if (result.kind === 'too-large') {
      this.patch({ endpoint: undefined, refusal: { reason: 'too-large' }, readyInstanceId: undefined }, 'refused')
      return
    }
    const parsed = parseViewerEndpoint(result.text)
    if (!parsed.ok) {
      if (current.state !== 'refused' || current.refusal?.reason !== parsed.reason) {
        this.patch({
          endpoint: undefined,
          refusal: parsed.detail === undefined ? { reason: parsed.reason } : { reason: parsed.reason, detail: parsed.detail },
          readyInstanceId: undefined,
        }, 'refused')
      }
      return
    }
    const endpoint = parsed.endpoint
    if (!sameViewer(current.endpoint, endpoint)) {
      this.reload({ endpoint, refusal: undefined })
    }
    const alive = await this.deps.probe(endpoint.url, signal).catch(() => false)
    if (signal.aborted) return
    const after = this.cell.getSnapshot()
    if (!sameViewer(after.endpoint, endpoint)) return
    if (!alive) {
      if (after.state === 'connected' || after.state === 'connecting') this.patch({ readyInstanceId: undefined }, 'disconnected')
      return
    }
    if (after.state === 'disconnected') {
      this.reload({})
    } else if (after.state === 'connecting' && this.now() - this.connectingSince > this.readyTimeoutMs) {
      this.reload({})
    }
  }

  private reload(changes: Partial<ViewerSnapshot>): void {
    this.connectingSince = this.now()
    const current = this.cell.getSnapshot()
    this.patch({ ...changes, frameKey: current.frameKey + 1, readyInstanceId: undefined }, 'connecting')
  }

  private patch(changes: Partial<ViewerSnapshot>, state?: ViewerState): void {
    this.cell.update((s) => {
      const nextState = state ?? s.state
      const history = nextState === s.state ? s.history : [...s.history, { state: nextState, at: this.now() }].slice(-HISTORY_LIMIT)
      return { ...s, ...changes, state: nextState, history }
    })
  }
}
