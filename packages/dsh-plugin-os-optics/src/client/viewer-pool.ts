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
 *        pool[url]? ── none ──▶ probe ── dead ──▶ disconnected (pool untouched)
 *            │                    ├── redirect ──▶ refused: redirect (pool untouched, redirect not followed)
 *            │                    └── alive ──▶ add entry (evict LRU hidden entry)
 *            └── cached ──▶ same Viewer ─▶ show without remount
 *                           live instance named ─▶ adopt descriptor, show
 *                           older descriptor ─▶ refused: stale-descriptor
 *                           iframe announced another instance ─▶ refused: wrong-instance
 *                           newer/unordered ─▶ probe ─▶ reload entry
 *                                                               ▼
 *                      connecting ──ready──▶ connected ──probe fails──▶ disconnected
 *                          ▲                                               │
 *                          └───────────── probe recovers (reload) ─────────┘
 *
 * A dead or stale descriptor never creates an entry, evicts a cached Viewer
 * or reloads a live one, and an iframe is shown only for a descriptor whose
 * instance it has not contradicted.
 *
 * IPv6 loopback (see viewer-frame.ts): an `[::1]` descriptor is framed at its
 * `localhost` alias. It needs `instance_id`, is refused as `alias-ambiguous`
 * while anything answers on `127.0.0.1` at its port, and every document its
 * frame loads must announce that instance before it is shown or messaged.
 *
 * Destination boundary (see viewer-frame.ts): a probe that is redirected out
 * of the Viewer origin refuses the descriptor (`redirect`) without following
 * it, and a Viewer iframe navigation the browser blocked refuses its
 * descriptor (`navigation-blocked`) until a newer descriptor restarts it. A
 * blocked entry is never reloaded for the same descriptor, so a Viewer that
 * keeps navigating away cannot make the pool retry in a loop.
 */
import { cell, type Cell, type Observable } from './observable.ts'
import { boundarySource, type ProbeResult, type ViewerFrameHandle } from './viewer-frame.ts'
import { parseViewerEndpoint, sameViewer, type ViewerEndpoint, type ViewerEndpointRefusal } from './viewer-endpoint.ts'
import {
  acceptViewerMessage, type ViewerContextMessage, type ViewerMessageLike, type ViewerOutbound, type ViewerRejection,
} from './viewer-protocol.ts'

/** Connection state shown for the focused Session. */
export type ViewerState = 'no-session' | 'no-endpoint' | 'refused' | 'connecting' | 'connected' | 'disconnected'

/** Liveness of one pooled Viewer. */
export type EntryState = 'connecting' | 'connected' | 'disconnected'

/** Why the focused Session's Viewer is not shown. */
export type PoolRefusal =
  | ViewerEndpointRefusal
  /** The descriptor is older than the one the cached Viewer at its URL was loaded for. */
  | 'stale-descriptor'
  /** The iframe at the descriptor's URL announced a different instance than the descriptor names. */
  | 'wrong-instance'
  /** The URL redirected out of its origin when probed; the redirect was not followed. */
  | 'redirect'
  /** The browser blocked a navigation of the Viewer iframe out of the approved origin. */
  | 'navigation-blocked'
  /** The boundary document could not be set up, so the Viewer is not loaded. */
  | 'boundary-unavailable'
  /**
   * An `[::1]` descriptor while something answers on `127.0.0.1` at its port.
   * Its `localhost` alias could reach either listener, so nothing is loaded,
   * shown or messaged until `127.0.0.1` on that port is free again.
   */
  | 'alias-ambiguous'
  /**
   * An `[::1]` descriptor without `instance_id`. Its Viewer is framed at the
   * `localhost` alias, which can also reach `127.0.0.1` on that port, so only
   * an announced instance can prove which Viewer answered.
   */
  | 'instance-required'
  /** The descriptor names the workbench page's own origin, which a frame boundary cannot contain. */
  | 'host-origin'

/** Why an entry is held back for the descriptor it was loaded for. */
export interface EntryBlock {
  readonly endpoint: ViewerEndpoint
  readonly reason: 'redirect' | 'navigation-blocked' | 'boundary-unavailable'
  readonly detail: string
}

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
  /** Descriptor URL: the pool key. */
  readonly url: string
  /** URL the iframe loads (`endpoint.frameUrl`; the `localhost` alias for an `[::1]` descriptor). */
  readonly frameUrl: string
  /** Origin of `frameUrl`: the frame boundary and the only accepted message origin. */
  readonly origin: string
  readonly endpoint: ViewerEndpoint
  /** Iframe generation; a change remounts this entry's iframe (reload). */
  readonly frameKey: number
  readonly state: EntryState
  /** Instance the loaded iframe announced in its last `ready` (may differ from `endpoint.instanceId`). */
  readonly readyInstanceId: string | undefined
  /** Counts accepted `ready` messages; a new one means the Viewer (re)loaded and needs theme, insets and context again. */
  readonly readySeq: number
  readonly lastUsed: number
  /** Context id last sent to this Viewer, if any. */
  readonly contextId: string | undefined
  /**
   * The Viewer echoes `context_id` (its `ready` listed the `context` capability,
   * or it echoed one). From then on a selection without `context_id` is refused.
   */
  readonly contextAware: boolean
  /** Last descriptor a matching `ready` confirmed for this frame. */
  readonly confirmed: ViewerEndpoint | undefined
  /** Descriptors a `ready` from the live instance contradicted; never reloaded for again while that instance answers. */
  readonly refuted: readonly { readonly endpoint: ViewerEndpoint; readonly instance: string }[]
  /** Set while this entry is refused for `blocked.endpoint` (redirecting probe, blocked navigation). */
  readonly blocked: EntryBlock | undefined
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
  readonly refusal: { readonly reason: PoolRefusal; readonly detail?: string } | undefined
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
  /** Navigations and probes stopped at the destination boundary (bounded). */
  readonly boundaryBlocks: readonly { readonly url: string; readonly kind: 'redirect' | 'navigation-blocked' | 'boundary-unavailable'; readonly blocked: string; readonly at: number }[]
  /** Bounded state history for diagnostics and tests. */
  readonly history: readonly { readonly state: ViewerState; readonly at: number; readonly sessionId: string | undefined }[]
}

/** Everything the pool needs from its environment. */
export interface ViewerPoolDeps {
  /** Reader for one Session's endpoint file. */
  readonly readEndpoint: (sessionId: string, signal: AbortSignal) => Promise<EndpointRead>
  /**
   * `alive` when an HTTP response arrives from the URL's own origin (any status),
   * `redirect` when the URL redirected out of its origin (never followed), `dead` on a network failure.
   */
  readonly probe: (url: string, signal: AbortSignal) => Promise<ProbeResult>
  readonly now?: () => number
  readonly pollMs?: number
  /** Reload the visible frame if no `ready` arrives within this many ms while the Viewer answers HTTP. */
  readonly readyTimeoutMs?: number
  /** Maximum pooled iframes, including the visible one. */
  readonly capacity?: number
  /** Origin of the page hosting the pool; a descriptor naming it is refused (`host-origin`). */
  readonly hostOrigin?: string
}

/** Default and maximum pool size from the brief. */
export const VIEWER_POOL_CAPACITY = 4
const HISTORY_LIMIT = 64
const EVICTION_LIMIT = 32
const BLOCK_LIMIT = 32

/** Owns one window's Viewer iframes. */
export class ViewerPool {
  readonly snapshot: Observable<PoolSnapshot>
  private readonly cell: Cell<PoolSnapshot>
  private readonly deps: ViewerPoolDeps
  private readonly now: () => number
  private readonly pollMs: number
  private readonly readyTimeoutMs: number
  private readonly frames = new Map<string, ViewerFrameHandle>()
  private readonly connectingSince = new Map<string, number>()
  /** Consecutive ready timeouts per URL, for reload backoff. */
  private readonly readyTimeouts = new Map<string, number>()
  /** Consecutive failed probes per URL; one miss is tolerated before showing disconnected. */
  private readonly probeFailures = new Map<string, number>()
  /** Whether a `ready` naming an instance arrived since the entry's Viewer iframe last loaded. */
  private readonly readySinceLoad = new Map<string, boolean>()
  /**
   * Per frame generation: whether its Viewer announces before its load event
   * (`before`, a synchronous `ready`) or after it (`after`), learnt from the
   * generation's first document.
   */
  private readonly announceOrder = new Map<string, 'before' | 'after'>()
  /** Hidden reloads of an aliased entry refused as `wrong-instance`, per URL and descriptor. */
  private readonly aliasRetries = new Map<string, { endpoint: ViewerEndpoint; attempts: number }>()
  private readonly abort = new AbortController()
  private focusAbort: AbortController | undefined
  private timer: ReturnType<typeof setTimeout> | undefined
  private running = false
  private ticking: Promise<void> | undefined
  private contextCounter = 0
  /** Descriptor last read for the current focus. */
  private focusEndpoint: ViewerEndpoint | undefined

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
      boundaryBlocks: [],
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
    this.running = false
    this.abort.abort()
    this.focusAbort?.abort()
    if (this.timer !== undefined) clearTimeout(this.timer)
    this.frames.clear()
  }

  /**
   * Follow a new focused Session (or none). The visible Viewer is hidden until
   * the new Session's descriptor is read; cached entries stay mounted.
   * @param target - the focused Session and its workspace context.
   */
  focus(target: FocusTarget | undefined): void {
    if (this.abort.signal.aborted) return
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
    this.focusEndpoint = undefined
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
   * Bind one entry's mounted boundary (or unbind it with null when it unmounts).
   * @param url - the entry URL.
   * @param frameKey - the iframe generation the handle belongs to; a stale generation is ignored.
   * @param handle - the Viewer window, the boundary window it posts to, and the relay.
   */
  attachFrame(url: string, frameKey: number, handle: ViewerFrameHandle | null): void {
    const entry = this.cell.getSnapshot().entries.find(e => e.url === url)
    if (handle === null) {
      if (entry === undefined || entry.frameKey === frameKey) this.frames.delete(url)
      return
    }
    if (entry === undefined || entry.frameKey !== frameKey || this.abort.signal.aborted) return
    this.frames.set(url, handle)
  }

  /**
   * The Viewer iframe of an entry loaded a document. The Viewer announces
   * every document it loads with a `ready`. For an aliased entry, a new
   * document may have come from another listener on the port (the `localhost`
   * alias reaches `127.0.0.1` when `::1` does not accept), so a connected
   * entry drops to `connecting`, hidden and sent nothing, until a `ready`
   * names the descriptor's instance again. A Viewer that announces before
   * its load event has already done so for this document if a `ready` came
   * since the previous load; one that announces after it has not yet. Which
   * of the two the Viewer does is learnt from the generation's first document.
   * @param url - the entry URL.
   * @param frameKey - the iframe generation that loaded.
   */
  frameLoaded(url: string, frameKey: number): void {
    if (this.abort.signal.aborted) return
    const entry = this.cell.getSnapshot().entries.find(e => e.url === url)
    if (entry === undefined || entry.frameKey !== frameKey) return
    const announced = this.readySinceLoad.get(url) === true
    this.readySinceLoad.set(url, false)
    const first = !this.announceOrder.has(url)
    if (first) this.announceOrder.set(url, announced ? 'before' : 'after')
    if (!entry.endpoint.aliased || entry.state !== 'connected') return
    if (this.announceOrder.get(url) === 'after' ? !first : !announced) this.demote(url)
  }

  /** Hide a connected entry until its Viewer announces itself again; it gets nothing meanwhile. */
  private demote(url: string): void {
    this.updateEntry(url, { state: 'connecting', readyInstanceId: undefined, contextId: undefined, contextAware: false })
    this.connectingSince.set(url, this.now())
    if (this.cell.getSnapshot().visibleUrl === url) {
      this.cell.update(s => ({ ...s, selection: undefined }))
      this.setState('connecting')
    }
  }

  /**
   * The browser stopped a navigation of an entry's Viewer iframe, or its
   * boundary could not be set up. The entry is refused for its current
   * descriptor and is not reloaded until a newer descriptor restarts it.
   * @param url - the entry URL.
   * @param frameKey - the iframe generation that reported it.
   * @param kind - what happened.
   * @param blocked - what the browser reported as the blocked destination (or a reason).
   */
  frameBlocked(url: string, frameKey: number, kind: 'navigation-blocked' | 'boundary-unavailable', blocked: string): void {
    if (this.abort.signal.aborted) return
    const entry = this.cell.getSnapshot().entries.find(e => e.url === url)
    if (entry === undefined || entry.frameKey !== frameKey) return
    const detail = kind === 'navigation-blocked'
      ? `${url} navigated toward ${blocked === '' ? 'a non-network URL' : blocked.slice(0, 200)}`
      : `${url}: ${blocked.slice(0, 200)}`
    this.recordBlock(url, kind, blocked)
    // The iframe now holds the browser's error page (or nothing): it is no longer that Viewer.
    this.updateEntry(url, {
      state: 'disconnected', readyInstanceId: undefined, contextId: undefined,
      blocked: { endpoint: entry.endpoint, reason: kind, detail },
    })
    if (this.cell.getSnapshot().visibleUrl === url) this.refuse({ reason: kind, detail })
  }

  /**
   * Validate one window message and apply it.
   * @param event - the received message event.
   * @param receiver - the window the message was delivered to (a boundary window, or the DSH window).
   * @returns whether it was accepted.
   */
  handleMessage(event: ViewerMessageLike, receiver: unknown): boolean {
    let url: string | undefined
    for (const [key, frame] of this.frames) {
      if (frame.window === event.source) { url = key; break }
    }
    const snapshot = this.cell.getSnapshot()
    const entry = url === undefined ? undefined : snapshot.entries.find(e => e.url === url)
    if (entry === undefined) return this.reject('wrong-source')
    const frame = this.frames.get(entry.url)!
    // The protocol posts to `window.parent`, which is the entry's boundary window.
    if (frame.receiver !== receiver) return this.reject('wrong-receiver')
    const result = acceptViewerMessage(event, { window: frame.window, origin: entry.origin })
    if (!result.ok) return this.reject(result.reason)
    const message = result.message
    if (message.type === 'os-optics.ready') {
      // An aliased frame may have reached another listener on the port; only a named instance can show which.
      if (entry.endpoint.aliased && message.instanceId === undefined) {
        if (entry.state === 'connected') this.demote(entry.url)
        return this.reject('missing-instance')
      }
      // A cached entry may finish loading while hidden; its liveness is still tracked.
      // The announced instance is recorded even when it is not the one the
      // descriptor names, so that Viewer's own descriptor can reuse the frame.
      this.readyTimeouts.delete(entry.url)
      // This document announced itself (possibly as another instance): its load is not a new, silent document.
      this.readySinceLoad.set(entry.url, true)
      const expected = entry.endpoint.instanceId
      const contradicted = expected !== undefined && message.instanceId !== undefined && message.instanceId !== expected
      // Refutations hold only while the same instance answers.
      const refuted = entry.refuted.filter(r => r.instance === message.instanceId)
      this.updateEntry(entry.url, {
        state: 'connected',
        readyInstanceId: message.instanceId,
        readySeq: entry.readySeq + 1,
        contextId: undefined,
        contextAware: message.capabilities.includes('context'),
        ...(contradicted
          ? {
            refuted: [...refuted.filter(r => !sameViewer(r.endpoint, entry.endpoint)), { endpoint: entry.endpoint, instance: message.instanceId! }].slice(-8),
            // Go back to the descriptor this instance was confirmed for, so
            // later descriptors are compared with the Viewer actually there.
            ...(entry.confirmed !== undefined && entry.confirmed.instanceId === message.instanceId ? { endpoint: entry.confirmed } : {}),
          }
          : { refuted, confirmed: entry.endpoint }),
      })
      if (contradicted) {
        // Not the Viewer the descriptor names (e.g. a stale descriptor whose port
        // another Viewer now serves): it is never shown or messaged for that descriptor.
        if (entry.url === this.cell.getSnapshot().visibleUrl) {
          this.refuse({ reason: 'wrong-instance', detail: `${entry.url} announced ${message.instanceId}, not ${expected}` })
        }
        return this.reject('wrong-instance')
      }
      this.aliasRetries.delete(entry.url)
      this.cell.update(s => ({ ...s, accepted: s.accepted + 1 }))
      if (entry.url === this.cell.getSnapshot().visibleUrl) {
        this.setState('connected')
        this.sendContext()
      }
      return true
    }
    // Selection: only the visible Viewer, and only for the current focus context.
    if (entry.url !== snapshot.visibleUrl) return this.reject('not-focused')
    // A (re)loading frame has not yet proved which Viewer instance it is.
    if (entry.state !== 'connected') return this.reject('not-ready')
    if (message.contextId === undefined) {
      // A context-aware Viewer always echoes the context; a bare selection may predate the current one.
      if (entry.contextAware) return this.reject('missing-context')
    } else if (message.contextId !== snapshot.contextId || entry.contextId !== snapshot.contextId) {
      return this.reject('stale-context')
    } else if (!entry.contextAware) {
      this.updateEntry(entry.url, { contextAware: true })
    }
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
    const frame = this.frames.get(entry.url)
    if (frame === undefined) return false
    return frame.post(message, entry.origin)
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

  /** Make the cached entry at `url` the visible one, optionally adopting a descriptor that names its live instance. */
  private reveal(url: string, adopt?: ViewerEndpoint): void {
    const now = this.now()
    this.cell.update(x => ({
      ...x,
      selection: x.visibleUrl === url ? x.selection : undefined,
      visibleUrl: url,
      refusal: undefined,
      entries: x.entries.map(e => (e.url !== url ? e : { ...e, ...(adopt === undefined ? {} : { endpoint: adopt, confirmed: adopt }), lastUsed: now })),
    }))
    const entry = this.cell.getSnapshot().entries.find(e => e.url === url)!
    this.setState(entry.state)
    if (entry.state === 'connected') this.sendContext()
  }

  /** Reload the cached entry at the descriptor's URL for a restarted Viewer and show it. */
  private restartEntry(endpoint: ViewerEndpoint): void {
    const now = this.now()
    this.cell.update(x => ({
      ...x,
      selection: x.visibleUrl === endpoint.url ? x.selection : undefined,
      visibleUrl: endpoint.url,
      refusal: undefined,
      entries: x.entries.map(e => (e.url !== endpoint.url
        ? e
        : {
          ...e, endpoint, frameUrl: endpoint.frameUrl, origin: endpoint.frameOrigin, frameKey: e.frameKey + 1, state: 'connecting',
          readyInstanceId: undefined, contextId: undefined, contextAware: false, lastUsed: now, blocked: undefined,
        })),
    }))
    this.frames.delete(endpoint.url)
    this.readySinceLoad.delete(endpoint.url)
    this.announceOrder.delete(endpoint.url)
    this.connectingSince.set(endpoint.url, now)
    this.readyTimeouts.delete(endpoint.url)
    this.probeFailures.delete(endpoint.url)
    this.setState('connecting')
  }

  /** Add an entry for a live descriptor and show it, evicting the least recently used hidden entries at capacity. */
  private addEntry(endpoint: ViewerEndpoint): void {
    const s = this.cell.getSnapshot()
    const now = this.now()
    let entries = s.entries
    const evictions = [...s.evictions]
    while (entries.length >= s.capacity) {
      const victim = entries.filter(e => e.url !== s.visibleUrl).sort((a, b) => a.lastUsed - b.lastUsed)[0]
        ?? [...entries].sort((a, b) => a.lastUsed - b.lastUsed)[0]!
      entries = entries.filter(e => e !== victim)
      this.frames.delete(victim.url)
      this.connectingSince.delete(victim.url)
      this.readyTimeouts.delete(victim.url)
      this.aliasRetries.delete(victim.url)
      this.readySinceLoad.delete(victim.url)
      this.announceOrder.delete(victim.url)
      this.probeFailures.delete(victim.url)
      evictions.push({ url: victim.url, at: now })
    }
    const entry: PoolEntry = {
      url: endpoint.url, frameUrl: endpoint.frameUrl, origin: endpoint.frameOrigin, endpoint, frameKey: 1, state: 'connecting',
      readyInstanceId: undefined, readySeq: 0, lastUsed: now, contextId: undefined, contextAware: false,
      confirmed: undefined, refuted: [], blocked: undefined,
    }
    this.connectingSince.set(endpoint.url, now)
    this.cell.update(x => ({
      ...x,
      selection: undefined,
      visibleUrl: endpoint.url,
      refusal: undefined,
      entries: [...entries, entry],
      evictions: evictions.slice(-EVICTION_LIMIT),
    }))
    this.setState('connecting')
  }

  /** Show nothing for the focused Session without touching the pool. */
  private hide(): void {
    this.cell.update(s => ({ ...s, visibleUrl: undefined, refusal: undefined, selection: undefined }))
  }

  /**
   * An aliased frame that announced another instance reached a different
   * listener on the port: the browser falls back to `127.0.0.1` while `::1`
   * does not accept, and later loads reuse that connection while it stays
   * open, even after that listener stops accepting new connections (so the
   * `alias-ambiguous` check no longer sees it) and the named Viewer is back on
   * `::1`. While the descriptor is unchanged and the port answers, the entry
   * is reloaded hidden with backoff (ready timeout, doubled up to 60 s). A
   * frame that again announces another instance is refused again; nothing is
   * shown or messaged until a ready names the descriptor's instance. An
   * instance confirmed for another descriptor of the URL (another Session's
   * Viewer) is not retried.
   */
  private async retryAlias(endpoint: ViewerEndpoint, signal: AbortSignal, stale: () => boolean): Promise<void> {
    const prior = this.aliasRetries.get(endpoint.url)
    const attempts = prior !== undefined && sameViewer(prior.endpoint, endpoint) ? prior.attempts : 0
    // Measured from the entry's last load.
    const wait = Math.min(this.readyTimeoutMs * 2 ** attempts, Math.max(this.readyTimeoutMs, 60_000))
    if (this.now() - (this.connectingSince.get(endpoint.url) ?? this.now()) < wait) return
    const reachable = await this.deps.probe(endpoint.frameUrl, signal).catch((): ProbeResult => 'dead')
    if (stale() || reachable !== 'alive') return
    const current = this.cell.getSnapshot().entries.find(e => e.url === endpoint.url)
    if (current === undefined || current.blocked !== undefined || decide(current, endpoint) !== 'mismatch') return
    // The answering instance was confirmed for another descriptor of this URL (another Session's Viewer): not a stray listener.
    if (current.confirmed !== undefined && current.readyInstanceId === current.confirmed.instanceId) return
    this.aliasRetries.set(endpoint.url, { endpoint, attempts: attempts + 1 })
    this.restartEntry(endpoint)
  }

  private readyTimeoutFor(url: string): number {
    const attempts = this.readyTimeouts.get(url) ?? 0
    return Math.min(this.readyTimeoutMs * 2 ** attempts, Math.max(this.readyTimeoutMs, 60_000))
  }

  private reload(url: string): void {
    this.connectingSince.set(url, this.now())
    const entry = this.cell.getSnapshot().entries.find(e => e.url === url)
    if (entry === undefined) return
    this.frames.delete(url)
    this.readySinceLoad.delete(url)
    this.announceOrder.delete(url)
    this.updateEntry(url, { frameKey: entry.frameKey + 1, state: 'connecting', readyInstanceId: undefined, contextId: undefined })
    if (url === this.cell.getSnapshot().visibleUrl) this.setState('connecting')
  }

  private recordBlock(url: string, kind: 'redirect' | 'navigation-blocked' | 'boundary-unavailable', blocked: string): void {
    const at = this.now()
    const value = blocked.slice(0, 200)
    const last = this.cell.getSnapshot().boundaryBlocks.at(-1)
    // A descriptor that keeps redirecting is recorded once, not on every poll.
    if (last !== undefined && last.url === url && last.kind === kind && last.blocked === value) return
    this.cell.update(s => ({ ...s, boundaryBlocks: [...s.boundaryBlocks, { url, kind, blocked: value, at }].slice(-BLOCK_LIMIT) }))
  }

  private async loop(): Promise<void> {
    if (this.abort.signal.aborted) return
    await this.tick()
    if (this.abort.signal.aborted) return
    this.timer = setTimeout(() => { void this.loop() }, this.pollMs)
  }

  private async tick(): Promise<void> {
    if (this.abort.signal.aborted) return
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
      this.focusEndpoint = undefined
      this.hide()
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
    this.focusEndpoint = endpoint
    if (this.deps.hostOrigin !== undefined && (endpoint.origin === this.deps.hostOrigin || endpoint.frameOrigin === this.deps.hostOrigin)) {
      // Same origin as the page itself: a frame there could script the host, so no boundary could contain it.
      this.refuse({ reason: 'host-origin', detail: `${endpoint.frameOrigin} is the workbench page's own origin` })
      return
    }
    if (boundarySource(endpoint.frameOrigin) === undefined) {
      // Nothing is requested from an origin the frame boundary cannot name.
      this.refuse({ reason: 'boundary-unavailable', detail: `${endpoint.frameOrigin} cannot be named in the browser's frame-src policy` })
      return
    }
    if (endpoint.aliased && endpoint.instanceId === undefined) {
      this.refuse({ reason: 'instance-required', detail: `${endpoint.url} is framed as ${endpoint.frameOrigin}; without instance_id the answering Viewer cannot be verified` })
      return
    }
    if (endpoint.twinUrl !== undefined) {
      // The alias reaches 127.0.0.1 on the port when ::1 does not accept. While anything answers
      // there, the alias could load either listener: nothing is loaded, shown or messaged.
      const twin = await this.deps.probe(endpoint.twinUrl, signal).catch((): ProbeResult => 'dead')
      if (stale()) return
      if (twin !== 'dead') {
        const cached = this.cell.getSnapshot().entries.find(e => e.url === endpoint.url)
        // Whatever document it holds may no longer be that Viewer's: it must announce itself again once usable.
        if (cached !== undefined && cached.state !== 'disconnected') {
          this.updateEntry(cached.url, { state: 'disconnected', readyInstanceId: undefined, contextId: undefined })
        }
        this.refuse({ reason: 'alias-ambiguous', detail: `${endpoint.url} is framed as ${endpoint.frameOrigin}, and ${new URL(endpoint.twinUrl).host} also answers` })
        return
      }
    }
    let existing = this.cell.getSnapshot().entries.find(e => e.url === endpoint.url)
    if (existing?.blocked !== undefined && sameViewer(existing.blocked.endpoint, endpoint)) {
      const block = existing.blocked
      // A blocked navigation or an unusable boundary holds until a newer descriptor restarts the entry.
      if (block.reason !== 'redirect') { this.refuse({ reason: block.reason, detail: block.detail }); return }
      // A redirecting probe: show nothing until the URL answers from its own origin again.
      const again = await this.deps.probe(endpoint.frameUrl, signal).catch((): ProbeResult => 'dead')
      if (stale()) return
      // The entry may have changed while the probe ran (a blocked navigation, a ready, an eviction):
      // only the block this probe was about is cleared, and the rest is decided on the current entry.
      const current = this.cell.getSnapshot().entries.find(e => e.url === endpoint.url)
      if (current?.blocked !== block) return
      if (again === 'redirect') { this.refuse({ reason: 'redirect', detail: block.detail }); return }
      if (again === 'dead') { this.hide(); this.setState('disconnected'); return }
      this.updateEntry(current.url, { blocked: undefined })
      existing = this.cell.getSnapshot().entries.find(e => e.url === endpoint.url)
    }
    const decision = existing === undefined ? 'new' : decide(existing, endpoint)
    if (decision === 'stale') {
      this.refuse({ reason: 'stale-descriptor', detail: `${endpoint.url} started ${endpoint.startedAt ?? '?'}, cached Viewer started ${existing?.endpoint.startedAt ?? '?'}` })
      return
    }
    if (decision === 'mismatch') {
      this.refuse({ reason: 'wrong-instance', detail: `${endpoint.url} announced ${existing?.readyInstanceId ?? '?'}, not ${endpoint.instanceId ?? '?'}` })
      if (endpoint.aliased) await this.retryAlias(endpoint, signal, stale)
      return
    }
    if (decision === 'new' || decision === 'restart') {
      // Probe before touching the pool: a dead descriptor must neither evict a
      // cached Viewer nor reload one that another Session still shows.
      const reachable = await this.deps.probe(endpoint.frameUrl, signal).catch((): ProbeResult => 'dead')
      if (stale()) return
      if (reachable === 'redirect') {
        // Not followed: the descriptor is refused and the pool (and any cached frame at this URL) is untouched.
        this.recordBlock(endpoint.url, 'redirect', endpoint.url)
        this.refuse({ reason: 'redirect', detail: `${endpoint.frameUrl} redirected out of ${endpoint.frameOrigin}` })
        return
      }
      if (reachable === 'dead') {
        this.hide()
        this.setState('disconnected')
        return
      }
      if (decision === 'new') this.addEntry(endpoint)
      else this.restartEntry(endpoint)
      return
    }
    if (decision === 'adopt' || this.cell.getSnapshot().visibleUrl !== endpoint.url) {
      this.reveal(endpoint.url, decision === 'adopt' ? endpoint : undefined)
    }
    const probed = await this.deps.probe(endpoint.frameUrl, signal).catch((): ProbeResult => 'dead')
    if (stale()) return
    const after = this.cell.getSnapshot()
    if (after.visibleUrl !== endpoint.url) return
    const entry = after.entries.find(e => e.url === endpoint.url)
    if (entry === undefined) return
    if (probed === 'redirect') {
      // The URL now redirects elsewhere: hide this Viewer, keep its frame as is, never follow.
      const detail = `${endpoint.frameUrl} redirected out of ${endpoint.frameOrigin}`
      this.recordBlock(entry.url, 'redirect', endpoint.url)
      this.updateEntry(entry.url, { blocked: { endpoint: entry.endpoint, reason: 'redirect', detail } })
      this.refuse({ reason: 'redirect', detail })
      return
    }
    if (probed === 'dead') {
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

  private refuse(refusal: { readonly reason: PoolRefusal; readonly detail?: string }): void {
    const s = this.cell.getSnapshot()
    if (s.state === 'refused' && s.visibleUrl === undefined && s.refusal?.reason === refusal.reason && s.refusal.detail === refusal.detail) return
    this.cell.update(s => ({ ...s, visibleUrl: undefined, refusal, selection: undefined }))
    this.setState('refused')
  }
}

/**
 * How a descriptor relates to the cached entry at its URL.
 * - `show`: the entry was loaded for this descriptor.
 * - `adopt`: the iframe announced the instance this descriptor names; reuse it without a reload.
 * - `mismatch`: the iframe announced a different instance than this descriptor names
 *   (now, or after an earlier reload for it while the same instance answers).
 * - `stale`: this descriptor started no later than the one the entry was loaded for.
 * - `restart`: a newer (or unordered) descriptor; reload the entry once the URL answers.
 */
function decide(entry: PoolEntry, endpoint: ViewerEndpoint): 'show' | 'adopt' | 'mismatch' | 'stale' | 'restart' {
  const live = entry.readyInstanceId
  const named = endpoint.instanceId
  if (live !== undefined && entry.refuted.some(r => r.instance === live && sameViewer(r.endpoint, endpoint))) return 'mismatch'
  if (sameViewer(entry.endpoint, endpoint)) return live !== undefined && named !== undefined && live !== named ? 'mismatch' : 'show'
  if (live !== undefined && named !== undefined && live === named) return 'adopt'
  const started = Date.parse(endpoint.startedAt ?? '')
  const cached = Date.parse(entry.endpoint.startedAt ?? '')
  if (!Number.isNaN(started) && !Number.isNaN(cached) && started <= cached) return 'stale'
  return 'restart'
}

function sameFocus(a: FocusTarget | undefined, b: FocusTarget | undefined): boolean {
  if (a === undefined || b === undefined) return a === b
  return a.sessionId === b.sessionId && a.workspaceId === b.workspaceId && a.workspacePath === b.workspacePath
    && a.workspaceName === b.workspaceName && a.workingDirectory === b.workingDirectory && a.branch === b.branch
}
