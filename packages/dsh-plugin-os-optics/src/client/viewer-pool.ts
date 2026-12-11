/**
 * Per-window Viewer pool. It follows the focused Session, reads that
 * Session's `.os-optics/run/viewer.json` through an injected reader, and
 * keeps up to `capacity` Viewer iframes keyed by validated URL so a cached
 * Viewer is shown again without a remount. Only the visible entry is probed,
 * receives outbound messages, and may report a selection.
 *
 * React is only a view over the snapshot, so the logic runs under `node --test`.
 *
 *   focus(session) ─▶ read descriptor ─▶ no-endpoint | refused | endpoint(url)
 *                                                               │
 *          pool[url] (create, or reuse without remount; evict LRU hidden entry)
 *                                                               ▼
 *                      connecting ──ready──▶ connected ──probe fails──▶ disconnected
 *                          ▲                                               │
 *                          └───────────── probe recovers (reload) ─────────┘
 */
import { cell, type Cell, type Observable } from './observable.ts'
import { parseViewerEndpoint, sameViewer, type ViewerEndpoint, type ViewerEndpointRefusal } from './viewer-endpoint.ts'
import {
  acceptViewerMessage, type ViewerContextMessage, type ViewerMessageLike, type ViewerOutbound, type ViewerRejection,
} from './viewer-protocol.ts'

/** Connection state shown for the focused Session. */
export type ViewerState = 'no-session' | 'no-endpoint' | 'refused' | 'connecting' | 'connected' | 'disconnected'

/** Liveness of one pooled Viewer. */
export type EntryState = 'connecting' | 'connected' | 'disconnected'

/** Result of reading the endpoint file. */
export type EndpointRead =
  | { readonly kind: 'ok'; readonly text: string }
  | { readonly kind: 'missing'; readonly code?: string }
  | { readonly kind: 'too-large' }
  | { readonly kind: 'error'; readonly message: string }

/** What the workbench knows about the focused Session (sent as Viewer context). */
export interface FocusTarget {
  readonly sessionId: string
  readonly workspaceId?: string | undefined
  readonly workspacePath?: string | undefined
  readonly workspaceName?: string | undefined
  /** Current working directory when it differs from the workspace (e.g. a worktree). */
  readonly workingDirectory?: string | undefined
  readonly branch?: string | undefined
}

/** One pooled Viewer iframe. */
export interface PoolEntry {
  readonly url: string
  readonly origin: string
  readonly endpoint: ViewerEndpoint
  /** Iframe generation; a change remounts this entry's iframe (reload). */
  readonly frameKey: number
  readonly state: EntryState
  readonly readyInstanceId: string | undefined
  /** Counts accepted `ready` messages; a new one means the Viewer (re)loaded and needs theme, insets and context again. */
  readonly readySeq: number
  readonly lastUsed: number
  /** Context id last sent to this Viewer, if any. */
  readonly contextId: string | undefined
}

/** Immutable pool snapshot. */
export interface PoolSnapshot {
  readonly focus: FocusTarget | undefined
  /** Increments on every focus change; reads and messages from older generations are ignored. */
  readonly generation: number
  /** Context id for the current focus (stable while the focus does not change). */
  readonly contextId: string | undefined
  /** State shown for the focused Session. */
  readonly state: ViewerState
  readonly refusal: { readonly reason: ViewerEndpointRefusal; readonly detail?: string } | undefined
  /** URL of the visible entry, if the focused Session has a usable endpoint. */
  readonly visibleUrl: string | undefined
  /** Entries in insertion order (render order never changes, so iframes never move in the DOM). */
  readonly entries: readonly PoolEntry[]
  readonly capacity: number
  /** Last node the visible Viewer reported for the current focus. */
  readonly selection: string | null | undefined
  readonly accepted: number
  readonly rejected: Readonly<Partial<Record<ViewerRejection, number>>>
  /** Outcome of the last endpoint read (`ok`, `missing:<code>`, `error:<message>`), for diagnostics. */
  readonly lastRead: string | undefined
  /** Reads whose result was discarded because the focus changed while they ran. */
  readonly staleReads: number
  readonly evictions: readonly { readonly url: string; readonly at: number }[]
  /** Bounded state history for diagnostics and tests. */
  readonly history: readonly { readonly state: ViewerState; readonly at: number; readonly sessionId: string | undefined }[]
}

/** Everything the pool needs from its environment. */
export interface ViewerPoolDeps {
  /** Reader for one Session's endpoint file. */
  readonly readEndpoint: (sessionId: string, signal: AbortSignal) => Promise<EndpointRead>
  /** Resolve true when an HTTP response arrives from the URL (any status), false on a network failure. */
  readonly probe: (url: string, signal: AbortSignal) => Promise<boolean>
  readonly now?: () => number
  readonly pollMs?: number
  /** Reload the visible frame if no `ready` arrives within this many ms while the Viewer answers HTTP. */
  readonly readyTimeoutMs?: number
  /** Maximum pooled iframes, including the visible one. */
  readonly capacity?: number
}

/** Default and maximum pool size from the brief. */
export const VIEWER_POOL_CAPACITY = 4
const HISTORY_LIMIT = 64
const EVICTION_LIMIT = 32

/** Owns one window's Viewer iframes. */
export class ViewerPool {
  readonly snapshot: Observable<PoolSnapshot>
  private readonly cell: Cell<PoolSnapshot>
  private readonly deps: ViewerPoolDeps
  private readonly now: () => number
  private readonly pollMs: number
  private readonly readyTimeoutMs: number
  private readonly windows = new Map<string, unknown>()
  private readonly connectingSince = new Map<string, number>()
  /** Consecutive ready timeouts per URL, for reload backoff. */
  private readonly readyTimeouts = new Map<string, number>()
  /** Consecutive failed probes per URL; one miss is tolerated before showing disconnected. */
  private readonly probeFailures = new Map<string, number>()
  private readonly abort = new AbortController()
  private focusAbort: AbortController | undefined
  private timer: ReturnType<typeof setTimeout> | undefined
  private running = false
  private ticking: Promise<void> | undefined
  private contextCounter = 0

  constructor(deps: ViewerPoolDeps) {
    this.deps = deps
    this.now = deps.now ?? Date.now
    this.pollMs = deps.pollMs ?? 1000
    this.readyTimeoutMs = deps.readyTimeoutMs ?? 10_000
    const capacity = Math.max(1, Math.min(VIEWER_POOL_CAPACITY, deps.capacity ?? VIEWER_POOL_CAPACITY))
    this.cell = cell<PoolSnapshot>({
      focus: undefined,
      generation: 0,
      contextId: undefined,
      state: 'no-session',
      refusal: undefined,
      visibleUrl: undefined,
      entries: [],
      capacity,
      selection: undefined,
      accepted: 0,
      rejected: {},
      lastRead: undefined,
      staleReads: 0,
      evictions: [],
      history: [{ state: 'no-session', at: this.now(), sessionId: undefined }],
    })
    this.snapshot = this.cell
  }

  /** Start polling. Idempotent. */
  start(): void {
    if (this.running || this.abort.signal.aborted) return
    this.running = true
    void this.loop()
  }

  /** Stop polling and abort in-flight reads. */
  dispose(): void {
    this.abort.abort()
    this.focusAbort?.abort()
    if (this.timer !== undefined) clearTimeout(this.timer)
    this.windows.clear()
  }

  /**
   * Follow a new focused Session (or none). The visible Viewer is hidden until
   * the new Session's descriptor is read; cached entries stay mounted.
   * @param target - the focused Session and its workspace context.
   */
  focus(target: FocusTarget | undefined): void {
    const current = this.cell.getSnapshot()
    if (sameFocus(current.focus, target)) return
    const sessionChanged = current.focus?.sessionId !== target?.sessionId
    if (!sessionChanged) {
      // Same Session, richer context (e.g. the workspace arrived): keep the view, refresh context.
      this.cell.update(s => ({ ...s, focus: target, contextId: this.nextContextId() }))
      this.sendContext()
      return
    }
    this.focusAbort?.abort()
    this.focusAbort = new AbortController()
    const state: ViewerState = target === undefined ? 'no-session' : 'no-endpoint'
    this.cell.update(s => ({
      ...s,
      focus: target,
      generation: s.generation + 1,
      contextId: target === undefined ? undefined : this.nextContextId(),
      visibleUrl: undefined,
      refusal: undefined,
      selection: undefined,
      lastRead: undefined,
    }))
    this.setState(state)
    if (target !== undefined && this.running) {
      // A tick already in flight belongs to the previous focus and will be discarded; read again right after it.
      const generation = this.cell.getSnapshot().generation
      void this.tick().then(() => {
        if (this.cell.getSnapshot().generation === generation && this.cell.getSnapshot().lastRead === undefined) return this.tick()
        return undefined
      })
    }
  }

  /**
   * Bind one entry's iframe window (or null when it unmounts).
   * @param url - the entry URL.
   * @param win - the iframe's `contentWindow`.
   */
  attachFrame(url: string, win: unknown): void {
    if (win === null || win === undefined) this.windows.delete(url)
    else this.windows.set(url, win)
  }

  /**
   * Validate one window message and apply it.
   * @param event - the received message event.
   * @returns whether it was accepted.
   */
  handleMessage(event: ViewerMessageLike): boolean {
    let url: string | undefined
    for (const [key, win] of this.windows) {
      if (win === event.source) { url = key; break }
    }
    const snapshot = this.cell.getSnapshot()
    const entry = url === undefined ? undefined : snapshot.entries.find(e => e.url === url)
    if (entry === undefined) return this.reject('wrong-source')
    const result = acceptViewerMessage(event, { window: this.windows.get(entry.url), origin: entry.origin })
    if (!result.ok) return this.reject(result.reason)
    const message = result.message
    if (message.type === 'os-optics.ready') {
      // A Viewer that announces a different instance than the descriptor names is
      // not the focused workspace's Viewer (e.g. a stale descriptor whose port was reused).
      const expected = entry.endpoint.instanceId
      if (expected !== undefined && message.instanceId !== undefined && message.instanceId !== expected) {
        return this.reject('wrong-instance')
      }
      // A cached entry may finish loading while hidden; its liveness is still tracked.
      this.readyTimeouts.delete(entry.url)
      this.updateEntry(entry.url, { state: 'connected', readyInstanceId: message.instanceId, readySeq: entry.readySeq + 1, contextId: undefined })
      this.cell.update(s => ({ ...s, accepted: s.accepted + 1 }))
      if (entry.url === this.cell.getSnapshot().visibleUrl) {
        this.setState('connected')
        this.sendContext()
      }
      return true
    }
    // Selection: only the visible Viewer, and only for the current focus context.
    if (entry.url !== snapshot.visibleUrl) return this.reject('not-focused')
    if (message.contextId !== undefined && message.contextId !== snapshot.contextId) return this.reject('stale-context')
    this.cell.update(s => ({ ...s, selection: message.nodeId, accepted: s.accepted + 1 }))
    return true
  }

  /**
   * Post one message to the visible, connected Viewer at its exact origin.
   * @param message - outbound message.
   * @returns whether it was sent.
   */
  post(message: ViewerOutbound): boolean {
    const { visibleUrl, entries } = this.cell.getSnapshot()
    const entry = entries.find(e => e.url === visibleUrl)
    if (entry === undefined || entry.state !== 'connected') return false
    const win = this.windows.get(entry.url) as { postMessage?: (data: unknown, targetOrigin: string) => void } | undefined
    if (win === undefined || typeof win.postMessage !== 'function') return false
    win.postMessage(message, entry.origin)
    return true
  }

  /** Force one poll now. */
  async pollNow(): Promise<void> {
    await this.tick()
  }

  // ---- internals ----

  private nextContextId(): string {
    this.contextCounter += 1
    return `ctx-${this.contextCounter}`
  }

  private reject(reason: ViewerRejection): false {
    this.cell.update(s => ({ ...s, rejected: { ...s.rejected, [reason]: (s.rejected[reason] ?? 0) + 1 } }))
    return false
  }

  private setState(state: ViewerState): void {
    this.cell.update((s) => {
      if (s.state === state && s.history.at(-1)?.sessionId === s.focus?.sessionId) return s
      const history = [...s.history, { state, at: this.now(), sessionId: s.focus?.sessionId }].slice(-HISTORY_LIMIT)
      return { ...s, state, history }
    })
  }

  private updateEntry(url: string, changes: Partial<PoolEntry>): void {
    this.cell.update(s => ({ ...s, entries: s.entries.map(e => (e.url === url ? { ...e, ...changes } : e)) }))
  }

  /** Send the focus context to the visible Viewer once per context id. */
  private sendContext(): void {
    const s = this.cell.getSnapshot()
    const entry = s.entries.find(e => e.url === s.visibleUrl)
    if (entry === undefined || entry.state !== 'connected' || s.focus === undefined || s.contextId === undefined) return
    if (entry.contextId === s.contextId) return
    const f = s.focus
    const message: ViewerContextMessage = {
      type: 'os-optics.context',
      context_id: s.contextId,
      session_id: f.sessionId,
      ...(f.workspaceId === undefined ? {} : { workspace_id: f.workspaceId }),
      ...(f.workspacePath === undefined ? {} : { workspace_path: f.workspacePath }),
      ...(f.workspaceName === undefined ? {} : { workspace_name: f.workspaceName }),
      ...(f.workingDirectory === undefined ? {} : { working_directory: f.workingDirectory }),
      ...(f.branch === undefined ? {} : { branch: f.branch }),
    }
    if (this.post(message)) this.updateEntry(entry.url, { contextId: s.contextId })
  }

  /** Show `endpoint` for the focused Session: reuse its entry or add one, evicting the LRU hidden entry. */
  private show(endpoint: ViewerEndpoint): void {
    const s = this.cell.getSnapshot()
    const now = this.now()
    const existing = s.entries.find(e => e.url === endpoint.url)
    if (existing !== undefined) {
      const restarted = !sameViewer(existing.endpoint, endpoint)
      this.cell.update(x => ({
        ...x,
        visibleUrl: endpoint.url,
        refusal: undefined,
        entries: x.entries.map(e => (e.url !== endpoint.url
          ? e
          : restarted
            ? { ...e, endpoint, origin: endpoint.origin, frameKey: e.frameKey + 1, state: 'connecting', readyInstanceId: undefined, contextId: undefined, lastUsed: now }
            : { ...e, lastUsed: now })),
      }))
      if (restarted) {
        this.connectingSince.set(endpoint.url, now)
        this.readyTimeouts.delete(endpoint.url)
      }
      const entry = this.cell.getSnapshot().entries.find(e => e.url === endpoint.url)!
      this.setState(entry.state)
      if (entry.state === 'connected') this.sendContext()
      return
    }
    let entries = s.entries
    const evictions = [...s.evictions]
    while (entries.length >= s.capacity) {
      const victim = entries.filter(e => e.url !== s.visibleUrl).sort((a, b) => a.lastUsed - b.lastUsed)[0]
        ?? [...entries].sort((a, b) => a.lastUsed - b.lastUsed)[0]!
      entries = entries.filter(e => e !== victim)
      this.windows.delete(victim.url)
      this.connectingSince.delete(victim.url)
      this.readyTimeouts.delete(victim.url)
      this.probeFailures.delete(victim.url)
      evictions.push({ url: victim.url, at: now })
    }
    const entry: PoolEntry = {
      url: endpoint.url, origin: endpoint.origin, endpoint, frameKey: 1, state: 'connecting',
      readyInstanceId: undefined, readySeq: 0, lastUsed: now, contextId: undefined,
    }
    this.connectingSince.set(endpoint.url, now)
    this.cell.update(x => ({
      ...x,
      visibleUrl: endpoint.url,
      refusal: undefined,
      entries: [...entries, entry],
      evictions: evictions.slice(-EVICTION_LIMIT),
    }))
    this.setState('connecting')
  }

  private readyTimeoutFor(url: string): number {
    const attempts = this.readyTimeouts.get(url) ?? 0
    return Math.min(this.readyTimeoutMs * 2 ** attempts, Math.max(this.readyTimeoutMs, 60_000))
  }

  private reload(url: string): void {
    this.connectingSince.set(url, this.now())
    const entry = this.cell.getSnapshot().entries.find(e => e.url === url)
    if (entry === undefined) return
    this.updateEntry(url, { frameKey: entry.frameKey + 1, state: 'connecting', readyInstanceId: undefined, contextId: undefined })
    if (url === this.cell.getSnapshot().visibleUrl) this.setState('connecting')
  }

  private async loop(): Promise<void> {
    if (this.abort.signal.aborted) return
    await this.tick()
    if (this.abort.signal.aborted) return
    this.timer = setTimeout(() => { void this.loop() }, this.pollMs)
  }

  private async tick(): Promise<void> {
    if (this.ticking !== undefined) return this.ticking
    this.ticking = this.tickOnce().finally(() => { this.ticking = undefined })
    return this.ticking
  }

  private async tickOnce(): Promise<void> {
    const start = this.cell.getSnapshot()
    const focus = start.focus
    if (focus === undefined) return
    const generation = start.generation
    const signal = AbortSignal.any([this.abort.signal, this.focusAbort?.signal ?? this.abort.signal])
    const stale = (): boolean => {
      if (this.abort.signal.aborted) return true
      if (this.cell.getSnapshot().generation === generation) return false
      this.cell.update(s => ({ ...s, staleReads: s.staleReads + 1 }))
      return true
    }
    let result: EndpointRead
    try {
      result = await this.deps.readEndpoint(focus.sessionId, signal)
    } catch (error) {
      result = { kind: 'error', message: error instanceof Error ? error.message : String(error) }
    }
    if (stale()) return
    const lastRead = result.kind === 'missing'
      ? `missing${result.code === undefined ? '' : `:${result.code}`}`
      : result.kind === 'error' ? `error:${result.message}` : result.kind
    if (this.cell.getSnapshot().lastRead !== lastRead) this.cell.update(s => ({ ...s, lastRead }))
    if (result.kind === 'error') {
      // Transient: keep the last known state, but a fresh focus with nothing shown stays no-endpoint.
      return
    }
    if (result.kind === 'missing') {
      this.cell.update(s => ({ ...s, visibleUrl: undefined, refusal: undefined, selection: undefined }))
      this.setState('no-endpoint')
      return
    }
    if (result.kind === 'too-large') {
      this.refuse({ reason: 'too-large' })
      return
    }
    const parsed = parseViewerEndpoint(result.text)
    if (!parsed.ok) {
      this.refuse(parsed.detail === undefined ? { reason: parsed.reason } : { reason: parsed.reason, detail: parsed.detail })
      return
    }
    const endpoint = parsed.endpoint
    const before = this.cell.getSnapshot()
    const visible = before.entries.find(e => e.url === before.visibleUrl)
    if (visible === undefined || visible.url !== endpoint.url || !sameViewer(visible.endpoint, endpoint)) {
      if (visible !== undefined && visible.url !== endpoint.url) this.cell.update(s => ({ ...s, selection: undefined }))
      this.show(endpoint)
    }
    const alive = await this.deps.probe(endpoint.url, signal).catch(() => false)
    if (stale()) return
    const after = this.cell.getSnapshot()
    if (after.visibleUrl !== endpoint.url) return
    const entry = after.entries.find(e => e.url === endpoint.url)
    if (entry === undefined) return
    if (!alive) {
      const failures = (this.probeFailures.get(entry.url) ?? 0) + 1
      this.probeFailures.set(entry.url, failures)
      // One missed probe (a busy Viewer, a slow loopback answer) does not tear down a connected frame.
      if (failures < 2 && entry.state === 'connected') return
      if (entry.state !== 'disconnected') {
        this.updateEntry(entry.url, { state: 'disconnected', readyInstanceId: undefined, contextId: undefined })
      }
      this.setState('disconnected')
      return
    }
    this.probeFailures.delete(entry.url)
    if (entry.state === 'disconnected') {
      this.reload(entry.url)
    } else if (entry.state === 'connecting' && this.now() - (this.connectingSince.get(entry.url) ?? 0) > this.readyTimeoutFor(entry.url)) {
      // Back off: each consecutive timeout doubles the wait (10 s, 20 s, 40 s, then 60 s).
      this.readyTimeouts.set(entry.url, (this.readyTimeouts.get(entry.url) ?? 0) + 1)
      this.reload(entry.url)
    } else {
      this.setState(entry.state)
    }
  }

  private refuse(refusal: { readonly reason: ViewerEndpointRefusal; readonly detail?: string }): void {
    this.cell.update(s => ({ ...s, visibleUrl: undefined, refusal, selection: undefined }))
    this.setState('refused')
  }
}

function sameFocus(a: FocusTarget | undefined, b: FocusTarget | undefined): boolean {
  if (a === undefined || b === undefined) return a === b
  return a.sessionId === b.sessionId && a.workspaceId === b.workspaceId && a.workspacePath === b.workspacePath
    && a.workspaceName === b.workspaceName && a.workingDirectory === b.workingDirectory && a.branch === b.branch
}
