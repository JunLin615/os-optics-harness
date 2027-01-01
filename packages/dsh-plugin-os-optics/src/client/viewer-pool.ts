/**
 * Per-window Viewer pool. It follows the focused Session, reads that
 * Session's `.os-optics/run/viewer.json` through an injected reader, and
 * keeps up to `capacity` Viewer iframes keyed by validated URL so a cached
 * Viewer is shown again without a remount. Only the visible entry receives
 * outbound messages and may report a selection. Hidden entries whose Viewer has
 * stopped are removed (`releaseStopped`).
 *
 * React is only a view over the snapshot, so the logic runs under `node --test`.
 *
 *   focus(session) ─▶ read descriptor ─▶ no-endpoint | refused | endpoint(url)
 *                                                               │
 *        pool[url]? ── none ──▶ probe ── dead ──▶ disconnected (pool untouched)
 *            │                    ├── redirect ──▶ refused: redirect (pool untouched, redirect not followed)
 *            │                    └── alive ──▶ add entry (evict LRU hidden entry)
 *            └── cached ──▶ same Viewer ─▶ show without remount (fresh challenge)
 *                           verified instance, same secret ─▶ adopt descriptor, show
 *                           older descriptor ─▶ refused: stale-descriptor
 *                           frame proved another instance ─▶ refused: wrong-instance
 *                           proof failed or timed out ─▶ refused: auth-failed | auth-timeout (reload with backoff)
 *                           newer/unordered ─▶ probe ─▶ reload entry
 *                                                               ▼
 *     connecting ──document load──▶ challenge ──verified proof──▶ connected ──Viewer lost──▶ disconnected
 *          ▲                                                            ▲                         │
 *          │                                                            └── verified proof ── re-challenge (same document)
 *          └────── reload: no proven document, proof failed or timed out, frame replaced ◀──────────┘ (probe answers again)
 *
 * Slow is not dead. A probe that times out is a miss, but the
 * Viewer counts as lost only after SLOW_MISSES_BEFORE_DISCONNECT misses in a row
 * and SLOW_GRACE_MS since its last answer; a refused connection (a fast `dead`)
 * still counts as lost after REFUSALS_BEFORE_DISCONNECT. While probes keep timing
 * out, their timeout grows from PROBE_TIMEOUT_MS to PROBE_TIMEOUT_MAX_MS. When a
 * lost Viewer answers again, the document it still shows, if that same document
 * proved the same descriptor before, is challenged again instead of reloaded; it
 * is `connected` (and messaged) again only once a fresh proof verifies for its
 * current frame, load and epoch. A probe timeout leaves that challenge pending
 * (`authTimeoutMs` decides); a refusal or a changed descriptor withdraws it. A
 * challenge left unanswered past `authTimeoutMs` is asked again on a later
 * answered probe, at most RECOVERY_RECHALLENGES times, before a reload. A bad
 * proof, a replaced document or a changed descriptor reloads as before.
 *
 * Identity (viewer-auth.ts). Every document the Viewer iframe loads gets a
 * fresh `os-optics.auth.challenge` for the entry's descriptor. The entry is
 * `connected` (shown, messaged, its messages accepted) only once a proof for
 * that exact nonce verified with the descriptor's secret, from the iframe's
 * own window at the exact Viewer origin, before the challenge timed out; each
 * nonce is accepted once. When the entry was confirmed for an earlier
 * descriptor, a second "witness" challenge names that one, so a frame that is
 * still the earlier Viewer is recognized (`wrong-instance`) without a reload
 * loop. Each focus change that shows a cached Viewer sends a new challenge:
 * selections the Viewer posted before answering it (for the previous Session)
 * arrive before its proof and are refused, and workspace context goes out
 * only after it. Every challenge starts a new per-entry epoch, and a verdict
 * counts only while its challenge's epoch is current, so a proof still being
 * verified when a newer challenge went out authenticates nothing. Outbound
 * messages also need the last proof to be at most `proofTtlMs` old; the
 * visible Viewer is challenged again before that (PROOF_TTL_MS).
 *
 * Slow is not refused. A document that already proved the entry's descriptor
 * and is asked again only because its proof aged (`refresh`) or the focus
 * moved (`epoch`) is still the proven one (a navigation would have been seen
 * as a load): while that renewal is unanswered nothing is sent to it, and for
 * `epoch` nothing is taken from it, but it stays shown and is not refused at
 * `authTimeoutMs`. Its proof, when it comes, counts if it verifies for the
 * same nonce, frame, load and epoch (the Kit bridge answers only the latest
 * challenge, so the pool does not re-ask meanwhile). Only a renewal left
 * unanswered for the ready timeout (`readyTimeoutMs`, backing off as a missing
 * ready does) takes the document for hung: it is reloaded, never refused. A
 * Viewer in a process of its own (the Kit's Origin-Agent-Cluster) on a
 * CPU-starved machine answers this way.
 *
 * A dead or stale descriptor never creates an entry, evicts a cached Viewer
 * or reloads a live one, and an iframe is shown only for a descriptor whose
 * instance and secret it proved.
 *
 * Destination boundary (see viewer-frame.ts): a probe that is redirected out
 * of the Viewer origin refuses the descriptor (`redirect`) without following
 * it, and a Viewer iframe navigation the browser blocked refuses its
 * descriptor (`navigation-blocked`) until a newer descriptor restarts it. A
 * blocked entry is never reloaded for the same descriptor, so a Viewer that
 * keeps navigating away cannot make the pool retry in a loop.
 */
import { cell, type Cell, type Observable } from './observable.ts'
import { BRIDGE_VERSION, newNonce } from './viewer-auth.ts'
import type { ViewerLayout } from './viewer-layout.ts'
import { boundarySource, PROBE_TIMEOUT_MS, type ProbeResult, type ViewerFrameHandle } from './viewer-frame.ts'
import { parseViewerEndpoint, sameViewer, type ViewerEndpoint, type ViewerEndpointRefusal } from './viewer-endpoint.ts'
import {
  DOWNLOADS_ANNOUNCED,
  acceptViewerMessage, DESIGN_SCOPE_CAPABILITY, selectMessage,
  type SelectionDetail, type ViewerContextMessage, type ViewerDownload, type ViewerExample, type ViewerInbound, type ViewerMessageLike,
  type ViewerOutbound, type ViewerRecomputeStatus, type ViewerRejection, type ViewerScope,
} from './viewer-protocol.ts'
import { RECOMPUTE_ACTION, RECOMPUTE_CAPABILITY, type RecomputeRequest } from '../recompute-contract.ts'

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
  /** The descriptor names the workbench page's own origin, which a frame boundary cannot contain. */
  | 'host-origin'
  /** The frame answered no challenge for the descriptor before the timeout. */
  | 'auth-timeout'
  /** A proof did not verify with the descriptor's secret (or the frame proved the same instance with another secret). */
  | 'auth-failed'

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
  /**
   * Sessions the focused one was rewound from, nearest first (at most LINEAGE_MAX): a Live page with the `scope`
   * capability takes their runs as this Session's design too (C2).
   */
  readonly lineage?: readonly string[] | undefined
  /**
   * The top-level conversation when the focused Session is a helper it started (`liveConversation`): the Live page
   * is scoped to that conversation's design. Absent when the Session is its own conversation.
   */
  readonly conversationId?: string | undefined
  /** The conversation's bound design (round 8), sent to a Viewer that announced `design-scope`. */
  readonly design?: string | undefined
  /** The user's Viewer scope choice (`workspace`: browse every design); absent = the default for `design`. */
  readonly scope?: ViewerScope | undefined
}

/** Why the descriptor an entry was loaded for could not be verified. */
export interface AuthFailure {
  readonly endpoint: ViewerEndpoint
  readonly reason: 'auth-timeout' | 'auth-failed'
  readonly at: number
}

/** One pooled Viewer iframe. */
export interface PoolEntry {
  readonly url: string
  readonly origin: string
  readonly endpoint: ViewerEndpoint
  /** Iframe generation; a change remounts this entry's iframe (reload). */
  readonly frameKey: number
  readonly state: EntryState
  /**
   * Instance the current document proved with a verified proof (normally
   * `endpoint.instanceId`; a witness proof can name the earlier one).
   */
  readonly verifiedInstanceId: string | undefined
  /** Documents the iframe loaded; a load invalidates the authentication. */
  readonly loadSeq: number
  /** The current document answered the latest challenge (cleared by a new one, a load or a loss). */
  readonly authed: boolean
  /** Counts verified proofs; a new one means the Viewer needs theme, insets and context again. */
  readonly readySeq: number
  /**
   * The document (iframe generation and load) that last answered a challenge
   * naming its descriptor. Kept when the Viewer is lost or a focus change asks
   * it again, so that same document may stay displayed (dimmed); cleared when
   * it fails a challenge or is blocked. See `frameDisplayable`.
   */
  readonly proven: { readonly frameKey: number; readonly loadSeq: number } | undefined
  /** Set while the descriptor `endpoint` could not be verified. */
  readonly authFailure: AuthFailure | undefined
  /** Page kind the Viewer announced in its last `ready` (`live`, `audit`, `classic`, ...). */
  readonly page: string | undefined
  /** Bridge capabilities the Viewer announced in its last `ready` (feature checks such as `examples`). */
  readonly capabilities: readonly string[]
  /** The Viewer posted `ready` since this entry's document was (re)created, so `page` and `capabilities` are its own. */
  readonly announced: boolean
  /** The example its default `os-optics.example.show` opens, as its last `ready` named it (C9). */
  readonly example: ViewerExample | undefined
  /** The layout the Viewer echoed in its last `ready` (contract C4), if it named one. */
  readonly layout: ViewerLayout | undefined
  /** Counts the `ready` messages this entry took (any document); with `layout`, tells a new echo from an old one. */
  readonly announceSeq: number
  /** Context id the focus context was last sent for through `os-optics.select`. */
  readonly selectContextId: string | undefined
  readonly lastUsed: number
  /** Context id last sent to this Viewer as `os-optics.context` (fixture extension), if any. */
  readonly contextId: string | undefined
  /**
   * The Viewer echoes `context_id` (its `ready` listed the `context` capability,
   * or it echoed one). From then on a selection without `context_id` is refused.
   */
  readonly contextAware: boolean
  /** Last descriptor a verified proof confirmed for this frame. */
  readonly confirmed: ViewerEndpoint | undefined
  /** Descriptors the live instance's proof contradicted; never reloaded for again while that instance answers. */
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
  /** The rest of that selection (page, case, attempt, ...). */
  readonly selectionDetail: SelectionDetail | undefined
  readonly accepted: number
  /** Renewal proofs (refresh, focus change) of a proven document that verified after `authTimeoutMs` and were kept. */
  readonly lateProofs: number
  readonly rejected: Readonly<Partial<Record<ViewerRejection, number>>>
  /**
   * Saves the user asked for from the visible Viewer that were not made (a third one while one waited for its turn,
   * or the Viewer stopped being shown or connected before its turn): the pane says so briefly (C8, never silent).
   */
  readonly savesNotMade: number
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
  /** Reader for the endpoint file of the focused Session's workspace (`viewerEndpointPath`). */
  readonly readEndpoint: (focus: FocusTarget, signal: AbortSignal) => Promise<EndpointRead>
  /**
   * `alive` when an HTTP response arrives from the URL's own origin (any status),
   * `redirect` when the URL redirected out of its origin (never followed), `dead` on a network failure
   * (connection refused), `timeout` when nothing answered within `timeoutMs`.
   */
  readonly probe: (url: string, signal: AbortSignal, timeoutMs: number) => Promise<ProbeResult>
  readonly now?: () => number
  readonly pollMs?: number
  /** Reload the visible frame if no `ready` arrives within this many ms while the Viewer answers HTTP. */
  readonly readyTimeoutMs?: number
  /** Maximum pooled iframes, including the visible one. */
  readonly capacity?: number
  /** A challenge not answered by a verified proof within this many ms has failed. */
  readonly authTimeoutMs?: number
  /** Nonce source (tests); defaults to NONCE_BYTES from the platform CSPRNG. */
  readonly nonce?: () => string
  /** Origin of the page hosting the pool; a descriptor naming it is refused (`host-origin`). */
  readonly hostOrigin?: string
  /**
   * Outbound messages need a proof whose challenge was issued at most this
   * many ms ago; an older one is refreshed (and, while it is, nothing is sent).
   */
  readonly proofTtlMs?: number
  /**
   * Save a file the visible, authenticated Viewer handed over (C8, `os-optics.download`, already checked); without
   * it such messages are refused.
   */
  readonly save?: (file: ViewerDownload) => void
  /**
   * Handle a recomputation the visible, authenticated Live page asked for (os-optics-kit#250, `os-optics.recompute`,
   * shape already checked); with it every challenge lists `actions: ["recompute"]`, without it none does and such
   * messages are refused. `reply` posts one `os-optics.recompute.status` to the very document that asked, at its exact
   * origin, while that document is still the authenticated one (false when it was not sent); after a final state
   * (anything but `started`) it sends nothing more.
   */
  readonly recompute?: (request: RecomputeRequest, context: RecomputeContext, reply: (status: ViewerRecomputeStatus) => boolean) => void
  /** Run `fn` after `ms` (tests pass a manual one); returns a cancel function. Defaults to setTimeout. */
  readonly schedule?: (fn: () => void, ms: number) => () => void
}

/** Where a recomputation was asked for: the focused Session then, and the workspace the Viewer's descriptor names. */
export interface RecomputeContext {
  readonly focus: FocusTarget | undefined
  /** The workspace folder the endpoint file was read from (the focused Session's workspace registration root). */
  readonly workspacePath: string | undefined
}

/**
 * While a recomputation the page asked for has no final answer yet, the visible Viewer is not challenged again only
 * because its proof is getting old: the Kit bridge forgets every request at a new challenge, so the page would never
 * hear how its run ended. A challenge that is needed (a message to send with an old proof, a focus change, a reload)
 * still goes out. At most this long after the request.
 */
export const RECOMPUTE_HOLD_MS = 65 * 60_000

/** The bridge capability of a Viewer page that hands files to the workbench to save (C8). */
export const DOWNLOAD_CAPABILITY = 'download'
/**
 * One save per this many ms at most: a Viewer cannot open a run of save dialogs. A save asked for sooner waits for its
 * turn (one at a time); a further one meanwhile is not made, and the pane says so.
 */
export const DOWNLOAD_MIN_INTERVAL_MS = 1000

/** Default and maximum pool size from the brief. */
export const VIEWER_POOL_CAPACITY = 4
const HISTORY_LIMIT = 64
const EVICTION_LIMIT = 32
const BLOCK_LIMIT = 32
/** Default bound on one challenge: the Kit answers within one loopback round trip. */
export const AUTH_TIMEOUT_MS = 5000
/** Messages held while a proof of the same frame is being verified. */
const VERIFY_QUEUE_LIMIT = 16
/**
 * Default freshness of a proof for outbound messages. A document that replaced
 * the proven one by a same-origin navigation is caught at its `load` event; until
 * then it could receive at most what is posted within this window of the last
 * proof. The visible Viewer is challenged again once half of it has passed.
 */
export const PROOF_TTL_MS = 10_000
/**
 * Liveness: slow is not dead. A busy machine can take far longer than the probe
 * timeout to answer an idle Viewer, and treating each timeout as a loss used to
 * cost a full reload (itself slow there) for every hiccup.
 *
 * How many refused connections (`dead` probes) in a row mark a connected Viewer
 * lost; an entry that is not connected is marked lost at the first one.
 */
export const REFUSALS_BEFORE_DISCONNECT = 2
/** How often hidden Viewers are asked whether they still run (`releaseStopped`). */
export const HIDDEN_PROBE_MS = 30_000
/** Timed-out probes in a row before the Viewer may count as lost... */
export const SLOW_MISSES_BEFORE_DISCONNECT = 3
/** ...and only once its last answered probe is at least this old. */
export const SLOW_GRACE_MS = 15_000
/**
 * Bound the probe timeout grows to (doubling from PROBE_TIMEOUT_MS) while probes keep timing out.
 * With a 2.5 s, 5 s, 5 s run of timeouts, a hung Viewer (port open, no answer) is shown
 * disconnected about SLOW_GRACE_MS (15 s) after its last answer.
 */
export const PROBE_TIMEOUT_MAX_MS = 5000
/**
 * Recovery challenges a lost entry's kept document may get after the first one
 * timed out (no valid proof within `authTimeoutMs`) before the entry reloads.
 * Each is issued only on a probe that answered, with a fresh nonce and epoch,
 * and is answered only by a proof the Viewer server signs; a bad proof reloads
 * at once. On a CPU-starved machine signing can take longer than one timeout.
 */
export const RECOVERY_RECHALLENGES = 2

/** What a document that has not (yet) answered a challenge holds: nothing proved, nothing sent. */
const UNVERIFIED = {
  verifiedInstanceId: undefined,
  authed: false,
  contextId: undefined,
  selectContextId: undefined,
} as const satisfies Partial<PoolEntry>

/** One outstanding challenge. */
interface Challenge {
  readonly nonce: string
  /** The descriptor whose instance and secret the proof must match. */
  readonly endpoint: ViewerEndpoint
  /**
   * `identify`: a new document; `epoch`: a focus change on a verified document;
   * `refresh`: a verified document whose proof is getting old; `witness`: the entry's earlier descriptor;
   * `recover`: a lost entry's same, earlier proven document, now that its Viewer answers again.
   */
  readonly purpose: 'identify' | 'epoch' | 'refresh' | 'witness' | 'recover'
  readonly frameKey: number
  readonly loadSeq: number
  /** The entry's challenge epoch when it was issued; a verdict counts only while it is current. */
  readonly epoch: number
  readonly issuedAt: number
}

/**
 * Whether a pooled frame may be displayed: only while its current document
 * has answered the latest challenge, or, when the Viewer was lost or is being
 * asked again for a new focus, when that same document (same iframe
 * generation and load) was proven before. A document that never proved
 * itself is never displayed, not even dimmed.
 * @param entry - the pool entry.
 * @returns whether its iframe may be visible.
 */
export function frameDisplayable(entry: PoolEntry): boolean {
  if (entry.state === 'connecting') return false
  if (entry.authed) return true
  return entry.proven !== undefined && entry.proven.frameKey === entry.frameKey && entry.proven.loadSeq === entry.loadSeq
}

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
  /** Consecutive failed probes per URL (refused or timed out); see REFUSALS_BEFORE_DISCONNECT and SLOW_MISSES_BEFORE_DISCONNECT. */
  private readonly probeFailures = new Map<string, number>()
  /** Consecutive timed-out probes per URL; each doubles the next probe's timeout (PROBE_TIMEOUT_MAX_MS). */
  private readonly probeTimeouts = new Map<string, number>()
  /** Refused connections in a row per hidden entry (see `releaseStopped`), and when the hidden entries were last asked. */
  private readonly hiddenRefusals = new Map<string, number>()
  private lastRelease = 0
  /** When a probe of the URL last answered (or the entry was created or restarted after one did). */
  private readonly lastAnswered = new Map<string, number>()
  /** Recovery challenges per URL that ended without a valid proof in time, since the entry was lost (RECOVERY_RECHALLENGES). */
  private readonly recoveryTimeouts = new Map<string, number>()
  /** Outstanding challenges per entry URL (never in the snapshot). */
  private readonly challenges = new Map<string, Challenge[]>()
  /** Entries with a proof being verified, and the messages from their frame held meanwhile. */
  private readonly verifying = new Map<string, { event: ViewerMessageLike; receiver: unknown }[]>()
  /** Proof verifications in flight (see `idle`). */
  private readonly pending = new Set<Promise<void>>()
  private readonly pendingUrls = new WeakMap<Promise<void>, string>()
  private readonly authTimeoutMs: number
  private readonly proofTtlMs: number
  /** Current challenge epoch per entry URL; every new challenge, load or loss starts a new one. */
  private readonly epochs = new Map<string, number>()
  /** When the challenge last answered by a verified proof was issued, per entry URL. */
  private readonly provedAt = new Map<string, number>()
  /** Entries an outbound message was withheld from while their proof was refreshed. */
  private readonly withheld = new Set<string>()
  private readonly makeNonce: () => string
  private readonly abort = new AbortController()
  private focusAbort: AbortController | undefined
  private timer: ReturnType<typeof setTimeout> | undefined
  private running = false
  /** Counts `start` and `pause`: a loop goes on only while it is the last one. */
  private loops = 0
  private ticking: Promise<void> | undefined
  private contextCounter = 0
  /** Descriptor last read for the current focus. */
  private focusEndpoint: ViewerEndpoint | undefined

  constructor(deps: ViewerPoolDeps) {
    this.deps = deps
    this.now = deps.now ?? Date.now
    this.pollMs = deps.pollMs ?? 1000
    this.readyTimeoutMs = deps.readyTimeoutMs ?? 10_000
    this.authTimeoutMs = deps.authTimeoutMs ?? AUTH_TIMEOUT_MS
    this.proofTtlMs = deps.proofTtlMs ?? PROOF_TTL_MS
    this.makeNonce = deps.nonce ?? newNonce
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
      selectionDetail: undefined,
      accepted: 0,
      lateProofs: 0,
      rejected: {},
      savesNotMade: 0,
      lastRead: undefined,
      staleReads: 0,
      evictions: [],
      boundaryBlocks: [],
      history: [{ state: 'no-session', at: this.now(), sessionId: undefined }],
    })
    this.snapshot = this.cell
  }

  /** Start polling, or go on after `pause`. Idempotent. */
  start(): void {
    if (this.running || this.abort.signal.aborted) return
    this.running = true
    void this.loop(++this.loops)
  }

  /** Stop polling until `start`: the workbench panel is not mounted. The entries and their frames stay. */
  pause(): void {
    this.running = false
    this.loops++
    clearTimeout(this.timer)
  }

  /** Stop polling and abort in-flight reads. */
  dispose(): void {
    this.pause()
    this.abort.abort()
    this.focusAbort?.abort()
    this.pendingSave?.cancel()
    this.pendingSave = undefined
    this.frames.clear()
    this.challenges.clear()
    this.verifying.clear()
    this.provedAt.clear()
  }

  /** Resolves once no proof verification is in flight (tests, diagnostics). */
  async idle(): Promise<void> {
    while (this.pending.size > 0) await Promise.all([...this.pending])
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
      selectionDetail: undefined,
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
   * Bind one entry's mounted boundary.
   * @param url - the entry URL.
   * @param frameKey - the iframe generation the handle belongs to; a stale generation is ignored.
   * @param handle - the Viewer window, the boundary window it posts to, and the relay.
   */
  attachFrame(url: string, frameKey: number, handle: ViewerFrameHandle): void {
    const entry = this.cell.getSnapshot().entries.find(e => e.url === url)
    if (entry === undefined || entry.frameKey !== frameKey || this.abort.signal.aborted) return
    this.frames.set(url, handle)
  }

  /**
   * The entry's Viewer iframe finished loading a document (first load, reload,
   * or a navigation inside the Viewer origin). Whatever the frame proved
   * before is void: it is challenged again for the descriptor it was loaded
   * for (and, when that changed, for the one it was last confirmed for).
   * @param url - the entry URL.
   * @param frameKey - the iframe generation that loaded.
   */
  frameLoaded(url: string, frameKey: number): void {
    if (this.abort.signal.aborted) return
    const entry = this.cell.getSnapshot().entries.find(e => e.url === url)
    if (entry === undefined || entry.frameKey !== frameKey) return
    this.invalidate(url)
    const wasConnected = entry.state === 'connected'
    this.updateEntry(url, {
      loadSeq: entry.loadSeq + 1,
      ...UNVERIFIED,
      ...(wasConnected ? { state: 'connecting' } : {}),
    })
    if (wasConnected) this.connectingSince.set(url, this.now())
    if (this.cell.getSnapshot().visibleUrl === url) {
      this.cell.update(s => ({ ...s, selection: undefined, selectionDetail: undefined }))
      if (wasConnected) this.setState('connecting')
    }
    this.challenge(url, 'identify')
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
    this.invalidate(url)
    // The iframe now holds the browser's error page (or nothing): it is no longer that Viewer.
    this.updateEntry(url, {
      state: 'disconnected', ...UNVERIFIED, proven: undefined,
      blocked: { endpoint: entry.endpoint, reason: kind, detail },
    })
    if (this.cell.getSnapshot().visibleUrl === url) this.refuse({ reason: kind, detail })
  }

  /**
   * Validate one window message and apply it.
   * @param event - the received message event.
   * @param receiver - the window the message was delivered to (a boundary window, or the DSH window).
   * @returns whether it was accepted (a proof: accepted for verification).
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
    if (message.type === 'os-optics.auth.proof') return this.receiveProof(entry, message)
    const queue = this.verifying.get(entry.url)
    if (queue !== undefined) {
      // A proof of this frame is being verified; whatever it posted after it waits for the verdict.
      if (queue.length >= VERIFY_QUEUE_LIMIT) return this.reject('verify-queue-full')
      queue.push({ event, receiver })
      return true
    }
    if (!entry.authed) return this.reject('unauthenticated')
    if (message.type === 'os-optics.download') return this.receiveDownload(entry, snapshot, message)
    if (message.type === 'os-optics.recompute') return this.receiveRecompute(entry, snapshot, message)
    if (message.instanceId !== entry.verifiedInstanceId) return this.reject('wrong-instance')
    if (message.type === 'os-optics.ready') {
      const contextAware = entry.contextAware || message.capabilities.includes('context')
      // A select sent before this document announced `design-scope` lacked `design` and `scope`: send it again.
      const rescope = message.capabilities.includes(DESIGN_SCOPE_CAPABILITY)
        && !(entry.announced && entry.capabilities.includes(DESIGN_SCOPE_CAPABILITY))
      this.updateEntry(entry.url, {
        page: message.page, contextAware, capabilities: message.capabilities, announced: true, layout: message.layout,
        announceSeq: entry.announceSeq + 1, example: message.example, ...(rescope ? { selectContextId: undefined } : {}),
      })
      this.cell.update(s => ({ ...s, accepted: s.accepted + 1 }))
      if (entry.url === this.cell.getSnapshot().visibleUrl) this.sendContext()
      return true
    }
    // Selection: only the visible Viewer, and only for the current focus context.
    if (entry.url !== snapshot.visibleUrl) return this.reject('not-focused')
    if (entry.state !== 'connected') return this.reject('not-ready')
    if (message.contextId === undefined) {
      // A context-aware Viewer always echoes the context; a bare selection may predate the current one.
      if (entry.contextAware) return this.reject('missing-context')
    } else if (message.contextId !== snapshot.contextId || entry.contextId !== snapshot.contextId) {
      return this.reject('stale-context')
    } else if (!entry.contextAware) {
      this.updateEntry(entry.url, { contextAware: true })
    }
    this.cell.update(s => ({ ...s, selection: message.nodeId, selectionDetail: message.detail, accepted: s.accepted + 1 }))
    return true
  }

  /**
   * Post one message to the visible Viewer at its exact origin, only while
   * its current document has answered the latest challenge, and that
   * challenge is at most `proofTtlMs` old. With an older proof nothing is
   * sent: the Viewer is challenged again, and once it answers, `readySeq`
   * moves on so theme and insets are sent again (and any focus context not
   * yet delivered goes out).
   * @param message - outbound message.
   * @returns whether it was sent.
   */
  post(message: ViewerOutbound): boolean {
    const { visibleUrl, entries } = this.cell.getSnapshot()
    const entry = entries.find(e => e.url === visibleUrl)
    if (entry === undefined || entry.state !== 'connected' || !entry.authed) return false
    const frame = this.frames.get(entry.url)
    if (frame === undefined) return false
    if (!this.proofFresh(entry.url)) {
      this.withheld.add(entry.url)
      this.refresh(entry.url, true)
      return false
    }
    return frame.post(message, entry.origin)
  }

  /** Force one poll now. */
  async pollNow(): Promise<void> {
    await this.tick()
  }

  /**
   * Remove the hidden iframes whose Viewer has stopped: each holds its page, its 3D scene and graphics memory in this
   * window, and a Viewer that starts again gets a new document anyway. The OS Optics launcher stops a project's
   * Viewer about two minutes after the last window left the project. A Viewer counts as stopped when it refused the
   * connection REFUSALS_BEFORE_DISCONNECT times in a row; one that is only slow stays. The visible entry, and the one
   * the focused Session's descriptor names, are left to the poll.
   */
  async releaseStopped(): Promise<void> {
    const kept = (url: string): boolean => url === this.cell.getSnapshot().visibleUrl || url === this.focusEndpoint?.url
    await Promise.all(this.cell.getSnapshot().entries.filter(e => !kept(e.url)).map(async ({ url, frameKey }) => {
      const probed = await this.probe(url, this.abort.signal)
      if (this.abort.signal.aborted) return
      const refusals = probed === 'dead' ? (this.hiddenRefusals.get(url) ?? 0) + 1 : 0
      this.hiddenRefusals.set(url, refusals)
      const entry = this.cell.getSnapshot().entries.find(e => e.url === url)
      if (refusals < REFUSALS_BEFORE_DISCONNECT || entry?.frameKey !== frameKey || kept(url)) return
      this.forget(url)
      this.cell.update(s => ({
        ...s,
        entries: s.entries.filter(e => e.url !== url),
        evictions: [...s.evictions, { url, at: this.now() }].slice(-EVICTION_LIMIT),
      }))
    }))
  }

  // ---- internals ----

  /** Recomputations without a final answer, per entry URL: when each was asked for. */
  private readonly recomputing = new Map<string, Set<{ readonly at: number }>>()

  /**
   * A recomputation the Live page asks for: only from the visible, connected Viewer that proved itself, that announced
   * `recompute`, as the verified instance when it names one, and only when this workbench runs recomputations. The
   * request goes to `deps.recompute` with a `reply` bound to the document that asked.
   */
  private receiveRecompute(entry: PoolEntry, snapshot: PoolSnapshot, message: Extract<ViewerInbound, { type: 'os-optics.recompute' }>): boolean {
    if (message.instanceId !== undefined && message.instanceId !== entry.verifiedInstanceId) return this.reject('wrong-instance')
    if (entry.url !== snapshot.visibleUrl) return this.reject('not-focused')
    const run = this.deps.recompute
    if (run === undefined || !entry.capabilities.includes(RECOMPUTE_CAPABILITY)) return this.reject('recompute-refused')
    if (entry.state !== 'connected') return this.reject('not-ready')
    const asked = { url: entry.url, frameKey: entry.frameKey, loadSeq: entry.loadSeq, instance: entry.verifiedInstanceId }
    const hold = { at: this.now() }
    const holds = this.recomputing.get(asked.url) ?? new Set<{ readonly at: number }>()
    holds.add(hold)
    this.recomputing.set(asked.url, holds)
    let open = true
    const reply = (status: ViewerRecomputeStatus): boolean => {
      if (!open || status.request_id !== message.request.requestId) return false
      if (status.state !== 'started') {
        open = false
        holds.delete(hold)
        if (holds.size === 0 && this.recomputing.get(asked.url) === holds) this.recomputing.delete(asked.url)
      }
      const now = this.cell.getSnapshot().entries.find(e => e.url === asked.url)
      const frame = this.frames.get(asked.url)
      if (now === undefined || frame === undefined || now.frameKey !== asked.frameKey || now.loadSeq !== asked.loadSeq || !now.authed
        || now.verifiedInstanceId !== asked.instance) {
        return false
      }
      return frame.post(status, now.origin)
    }
    this.cell.update(s => ({ ...s, accepted: s.accepted + 1 }))
    run(message.request, { focus: snapshot.focus, workspacePath: snapshot.focus?.workspacePath }, reply)
    return true
  }

  /** A recomputation of this entry waits for its final answer (within RECOMPUTE_HOLD_MS). */
  private holdsRecompute(url: string): boolean {
    const holds = this.recomputing.get(url)
    if (holds === undefined) return false
    for (const hold of holds) if (this.now() - hold.at > RECOMPUTE_HOLD_MS) holds.delete(hold)
    if (holds.size === 0) this.recomputing.delete(url)
    return holds.size > 0
  }

  private lastSave = Number.NEGATIVE_INFINITY
  /** The one save waiting for its turn (DOWNLOAD_MIN_INTERVAL_MS after the last), and how to cancel its timer. */
  private pendingSave: { readonly url: string; readonly file: ViewerDownload; readonly cancel: () => void } | undefined

  /**
   * A file the Viewer hands over to be saved (C8): only from the visible, connected Viewer that proved itself, that
   * announced `download`, as the verified instance when it names one. Saves are at least DOWNLOAD_MIN_INTERVAL_MS
   * apart: one asked for sooner waits for its turn (and is made then if that Viewer is still the visible, connected
   * one); a further one meanwhile is refused. A save the user asked for from the visible Viewer that is not made is
   * counted in `savesNotMade`, which the pane shows: never silently dropped.
   */
  private receiveDownload(entry: PoolEntry, snapshot: PoolSnapshot, message: Extract<ViewerInbound, { type: 'os-optics.download' }>): boolean {
    if (message.instanceId !== undefined && message.instanceId !== entry.verifiedInstanceId) return this.reject('wrong-instance')
    if (entry.url !== snapshot.visibleUrl) return this.reject('not-focused')
    const save = this.deps.save
    if (save === undefined || !entry.capabilities.includes(DOWNLOAD_CAPABILITY)) return this.reject('download-refused')
    if (entry.state !== 'connected') return this.notMade('not-ready')
    const wait = this.lastSave + DOWNLOAD_MIN_INTERVAL_MS - this.now()
    if (wait <= 0 && this.pendingSave === undefined) {
      this.saveNow(save, message.file)
      return true
    }
    if (this.pendingSave !== undefined) return this.notMade('download-refused')
    const url = entry.url
    const cancel = this.schedule(() => { this.flushPendingSave() }, Math.max(0, wait))
    this.pendingSave = { url, file: message.file, cancel }
    this.cell.update(s => ({ ...s, accepted: s.accepted + 1 }))
    return true
  }

  /** The waiting save, at its turn: made if its Viewer is still the visible, connected, proved one. */
  private flushPendingSave(): void {
    const pending = this.pendingSave
    if (pending === undefined) return
    const wait = this.lastSave + DOWNLOAD_MIN_INTERVAL_MS - this.now()
    if (wait > 0) {
      this.pendingSave = { ...pending, cancel: this.schedule(() => { this.flushPendingSave() }, wait) }
      return
    }
    this.pendingSave = undefined
    const snapshot = this.cell.getSnapshot()
    const entry = snapshot.entries.find(e => e.url === pending.url)
    const save = this.deps.save
    if (save === undefined || entry === undefined || snapshot.visibleUrl !== pending.url || entry.state !== 'connected' || !entry.authed
      || !entry.capabilities.includes(DOWNLOAD_CAPABILITY)) {
      this.notMade('download-refused')
      return
    }
    this.saveNow(save, pending.file)
  }

  private saveNow(save: (file: ViewerDownload) => void, file: ViewerDownload): void {
    this.lastSave = this.now()
    this.cell.update(s => ({ ...s, accepted: s.accepted + 1 }))
    save(file)
  }

  /** A save the user asked for that is not made: refused, and counted for the pane's notice. */
  private notMade(reason: ViewerRejection): false {
    this.cell.update(s => ({ ...s, savesNotMade: s.savesNotMade + 1 }))
    return this.reject(reason)
  }

  private schedule(fn: () => void, ms: number): () => void {
    if (this.deps.schedule !== undefined) return this.deps.schedule(fn, ms)
    const timer = setTimeout(fn, ms)
    return () => { clearTimeout(timer) }
  }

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

  /**
   * Whatever the entry's frame was asked or proved is void (a load, a loss, a
   * block, a reload): outstanding challenges and held messages are dropped,
   * and a verdict still in flight lands in a past epoch and is ignored.
   */
  private invalidate(url: string): void {
    this.challenges.delete(url)
    this.verifying.delete(url)
    this.provedAt.delete(url)
    this.withheld.delete(url)
    this.epochs.set(url, (this.epochs.get(url) ?? 0) + 1)
  }

  /** Drop the outstanding challenges of one epoch (a challenge and its witness), keeping newer ones. */
  private settleEpoch(url: string, epoch: number): void {
    const rest = (this.challenges.get(url) ?? []).filter(c => c.epoch !== epoch)
    if (rest.length === 0) this.challenges.delete(url)
    else this.challenges.set(url, rest)
  }

  /** A challenge of the entry's current epoch is waiting for its proof. */
  private outstanding(url: string): boolean {
    const epoch = this.epochs.get(url)
    return (this.challenges.get(url) ?? []).some(c => c.epoch === epoch)
  }

  /**
   * The entry's last verified proof answers a challenge issued within
   * `proofTtlMs`, and no newer challenge is waiting for its answer (the Kit
   * bridge drops what it receives between a challenge and its proof).
   */
  private proofFresh(url: string): boolean {
    const at = this.provedAt.get(url)
    if (at === undefined || this.now() - at > this.proofTtlMs) return false
    return !this.outstanding(url)
  }

  /**
   * Challenge the visible, authenticated entry again when its proof is old
   * (`force`: past the TTL; otherwise past half of it), unless a challenge or
   * a verification is already under way. The frame stays displayed meanwhile.
   */
  private refresh(url: string, force = false): void {
    const entry = this.cell.getSnapshot().entries.find(e => e.url === url)
    if (entry === undefined || entry.state !== 'connected' || !entry.authed) return
    if (this.outstanding(url) || this.verifying.has(url)) return
    const at = this.provedAt.get(url)
    const age = at === undefined ? Number.POSITIVE_INFINITY : this.now() - at
    if (age <= (force ? this.proofTtlMs : this.proofTtlMs / 2)) return
    if (!force && this.holdsRecompute(url)) return
    this.challenge(url, 'refresh')
  }

  private updateEntry(url: string, changes: Partial<PoolEntry>): void {
    this.cell.update(s => ({ ...s, entries: s.entries.map(e => (e.url === url ? { ...e, ...changes } : e)) }))
  }

  /**
   * Send the focus context to the visible, authenticated Viewer once per
   * context id: the Session's branch, working directory, id and lineage
   * through `os-optics.select` (a Viewer without the `scope` capability
   * ignores the last two), and, to a Viewer that announced the `context`
   * capability, the full `os-optics.context`.
   */
  private sendContext(): void {
    const s = this.cell.getSnapshot()
    const entry = s.entries.find(e => e.url === s.visibleUrl)
    if (entry === undefined || entry.state !== 'connected' || !entry.authed || s.focus === undefined || s.contextId === undefined) return
    const f = s.focus
    if (entry.selectContextId !== s.contextId) {
      const select = selectMessage(undefined, {
        branch: f.branch, context: f.workingDirectory ?? f.workspacePath, session: f.conversationId ?? f.sessionId, lineage: f.lineage,
        designScope: entry.capabilities.includes(DESIGN_SCOPE_CAPABILITY), design: f.design, scope: f.scope,
      })
      if (select === undefined || this.post(select)) this.updateEntry(entry.url, { selectContextId: s.contextId })
    }
    if (!entry.contextAware || entry.contextId === s.contextId) return
    const message: ViewerContextMessage = {
      type: 'os-optics.context',
      v: BRIDGE_VERSION,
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

  /**
   * Challenge the entry's current document. `identify` and `epoch` name the
   * entry's descriptor; when the entry was last confirmed for another
   * descriptor, a `witness` challenge names that one too, so a frame that is
   * still the earlier Viewer is recognized rather than reloaded again.
   * Each call starts a new epoch: a verdict on an earlier challenge that is
   * still being verified no longer counts.
   * @param url - the entry URL.
   * @param purpose - `identify` for a new document, `epoch` for a focus change, `refresh` for an old proof,
   *   `recover` for a lost entry's proven document once its Viewer answers again.
   */
  private challenge(url: string, purpose: 'identify' | 'epoch' | 'refresh' | 'recover'): void {
    const entry = this.cell.getSnapshot().entries.find(e => e.url === url)
    const frame = this.frames.get(url)
    if (entry === undefined || frame === undefined || entry.loadSeq === 0) return
    const issuedAt = this.now()
    const epoch = (this.epochs.get(url) ?? 0) + 1
    this.epochs.set(url, epoch)
    const issue = (endpoint: ViewerEndpoint, kind: Challenge['purpose']): void => {
      const nonce = this.makeNonce()
      const list = this.challenges.get(url) ?? []
      list.push({ nonce, endpoint, purpose: kind, frameKey: entry.frameKey, loadSeq: entry.loadSeq, epoch, issuedAt })
      this.challenges.set(url, list.slice(-4))
      frame.post({
        type: 'os-optics.auth.challenge', v: BRIDGE_VERSION, nonce, instance_id: endpoint.instanceId,
        ...(this.deps.save === undefined ? {} : { downloads: DOWNLOADS_ANNOUNCED }),
        ...(this.deps.recompute === undefined ? {} : { actions: [RECOMPUTE_ACTION] }),
      }, entry.origin)
    }
    this.challenges.delete(url)
    // The bridge answers only the latest challenge for its own instance, so the witness goes first.
    if (entry.confirmed !== undefined && !sameViewer(entry.confirmed, entry.endpoint)) issue(entry.confirmed, 'witness')
    issue(entry.endpoint, purpose)
  }

  /** Check a proof against the challenge it answers; the verdict is applied asynchronously. */
  private receiveProof(entry: PoolEntry, message: Extract<ViewerInbound, { type: 'os-optics.auth.proof' }>): boolean {
    const list = this.challenges.get(entry.url) ?? []
    const index = list.findIndex(c => c.nonce === message.nonce)
    if (index < 0) return this.reject('unknown-challenge')
    const challenge = list[index]!
    // Each nonce is accepted once.
    list.splice(index, 1)
    if (list.length === 0) this.challenges.delete(entry.url)
    if (challenge.frameKey !== entry.frameKey || challenge.loadSeq !== entry.loadSeq
      || challenge.epoch !== this.epochs.get(entry.url)) return this.reject('unknown-challenge')
    const late = this.now() - challenge.issuedAt > this.authTimeoutMs
    if (late && !this.renewalPending(entry, challenge)) {
      this.authFailed(entry.url, challenge, 'auth-timeout')
      return this.reject('unknown-challenge')
    }
    if (message.instanceId !== challenge.endpoint.instanceId) {
      this.authFailed(entry.url, challenge, 'auth-failed')
      return this.reject('bad-proof')
    }
    if (!this.verifying.has(entry.url)) this.verifying.set(entry.url, [])
    const work = challenge.endpoint.credential
      .verify(message.nonce, message.instanceId, entry.origin, message.proof)
      .catch(() => false)
      .then((ok) => { this.verified(entry.url, challenge, ok, late) })
      .finally(() => {
        this.pending.delete(work)
        if (this.pendingFor(entry.url) > 0) return
        const held = this.verifying.get(entry.url) ?? []
        this.verifying.delete(entry.url)
        for (const m of held) this.handleMessage(m.event, m.receiver)
      })
    this.pending.add(work)
    this.pendingUrls.set(work, entry.url)
    return true
  }

  private pendingFor(url: string): number {
    let count = 0
    for (const work of this.pending) if (this.pendingUrls.get(work) === url) count += 1
    return count
  }

  /**
   * A challenge naming the entry's descriptor was answered wrongly or too
   * late: the document is not shown or messaged for that descriptor.
   */
  private authFailed(url: string, challenge: Challenge, reason: AuthFailure['reason']): void {
    // A failed witness says only that the frame is not the earlier Viewer either.
    if (challenge.purpose === 'witness') return
    const entry = this.cell.getSnapshot().entries.find(e => e.url === url)
    if (entry === undefined || entry.frameKey !== challenge.frameKey || entry.loadSeq !== challenge.loadSeq) return
    // A verdict on a challenge a newer one replaced says nothing about the document's answer to that one.
    if (challenge.epoch !== this.epochs.get(url)) return
    if (!sameCredentialed(entry.endpoint, challenge.endpoint)) return
    this.settleEpoch(url, challenge.epoch)
    if (challenge.purpose === 'recover') {
      // A late proof proves nothing; the next answered probe may ask again (RECOVERY_RECHALLENGES).
      if (reason === 'auth-timeout' && this.rechallengeAllowed(url)) return
      // A bad proof, or too many late ones: load the document afresh (the first load is challenged as usual).
      this.reload(url)
      return
    }
    this.provedAt.delete(url)
    this.withheld.delete(url)
    this.updateEntry(url, {
      state: entry.state === 'disconnected' ? 'disconnected' : 'connecting',
      ...UNVERIFIED,
      proven: undefined,
      authFailure: { endpoint: entry.endpoint, reason, at: this.now() },
    })
    if (this.cell.getSnapshot().visibleUrl === url) {
      this.refuse({ reason, detail: `${url} did not prove ${entry.endpoint.instanceId}` })
    }
  }

  /**
   * Apply a proof's verdict, if the document it was asked of is still there.
   * @param late - the proof came after `authTimeoutMs` (a renewal of the proven document: still taken).
   */
  private verified(url: string, challenge: Challenge, ok: boolean, late = false): void {
    if (this.abort.signal.aborted) return
    const entry = this.cell.getSnapshot().entries.find(e => e.url === url)
    if (entry === undefined || entry.frameKey !== challenge.frameKey || entry.loadSeq !== challenge.loadSeq) return
    if (challenge.epoch !== this.epochs.get(url)) {
      // A newer challenge (a focus change, a load, a loss) replaced this one while its proof was verified:
      // the frame has not answered the newer one, so this verdict authenticates nothing.
      this.reject('unknown-challenge')
      return
    }
    const visible = this.cell.getSnapshot().visibleUrl === url
    if (!ok) {
      this.reject('bad-proof')
      this.authFailed(url, challenge, 'auth-failed')
      return
    }
    this.settleEpoch(url, challenge.epoch)
    this.readyTimeouts.delete(url)
    if (late) this.cell.update(s => ({ ...s, lateProofs: s.lateProofs + 1 }))
    const instance = challenge.endpoint.instanceId
    const proven = { frameKey: entry.frameKey, loadSeq: entry.loadSeq }
    if (challenge.purpose === 'refresh') {
      // The same document, same descriptor, same focus: only the proof's age changes.
      if (!sameCredentialed(entry.endpoint, challenge.endpoint) || !entry.authed || entry.state !== 'connected') return
      this.provedAt.set(url, challenge.issuedAt)
      if (this.withheld.delete(url)) this.updateEntry(url, { readySeq: entry.readySeq + 1 })
      if (visible) this.sendContext()
      return
    }
    this.provedAt.set(url, challenge.issuedAt)
    this.withheld.delete(url)
    if (challenge.purpose === 'witness') {
      // Still the earlier Viewer: never shown or messaged for the newer descriptor.
      const refuted = [
        ...entry.refuted.filter(r => r.instance === instance && !sameViewer(r.endpoint, entry.endpoint)),
        { endpoint: entry.endpoint, instance },
      ].slice(-8)
      this.updateEntry(url, {
        state: 'connected', endpoint: challenge.endpoint, confirmed: challenge.endpoint, refuted, proven,
        verifiedInstanceId: instance, authed: true, authFailure: undefined, readySeq: entry.readySeq + 1,
        contextId: undefined, selectContextId: undefined,
      })
      this.reject('wrong-instance')
      if (visible) {
        const reason = entry.endpoint.instanceId === instance ? 'auth-failed' : 'wrong-instance'
        this.refuse({ reason, detail: `${url} proved ${instance}, not ${entry.endpoint.instanceId}` })
      }
      return
    }
    if (!sameCredentialed(entry.endpoint, challenge.endpoint)) return
    this.recoveryTimeouts.delete(url)
    if (entry.state === 'disconnected') this.probeTimeouts.delete(url)
    this.updateEntry(url, {
      state: 'connected', verifiedInstanceId: instance, confirmed: entry.endpoint, authed: true, authFailure: undefined, proven,
      readySeq: entry.readySeq + 1, contextId: undefined, selectContextId: undefined,
      // Refutations hold only while the same instance answers.
      refuted: entry.refuted.filter(r => r.instance === instance),
    })
    this.cell.update(s => ({ ...s, accepted: s.accepted + 1 }))
    if (visible) {
      this.setState('connected')
      this.sendContext()
    }
  }

  /** Make the cached entry at `url` the visible one, optionally adopting a descriptor that names its live instance. */
  private reveal(url: string, adopt?: ViewerEndpoint): void {
    const now = this.now()
    this.cell.update(x => ({
      ...x,
      selection: x.visibleUrl === url ? x.selection : undefined,
      visibleUrl: url,
      refusal: undefined,
      selectionDetail: x.visibleUrl === url ? x.selectionDetail : undefined,
      entries: x.entries.map(e => (e.url !== url
        ? e
        : {
          ...e,
          ...(adopt === undefined ? {} : { endpoint: adopt, confirmed: adopt }),
          lastUsed: now,
          // A new focus epoch: nothing is sent, and no selection is taken, until the frame answers again.
          ...UNVERIFIED,
          ...(e.state === 'connected' ? { verifiedInstanceId: e.verifiedInstanceId } : {}),
        })),
    }))
    const entry = this.cell.getSnapshot().entries.find(e => e.url === url)!
    this.setState(entry.state)
    if (entry.state !== 'disconnected') this.challenge(url, entry.state === 'connected' ? 'epoch' : 'identify')
  }

  /** Reload the cached entry at the descriptor's URL for a restarted Viewer and show it. */
  private restartEntry(endpoint: ViewerEndpoint): void {
    const now = this.now()
    this.cell.update(x => ({
      ...x,
      selection: undefined,
      selectionDetail: undefined,
      visibleUrl: endpoint.url,
      refusal: undefined,
      entries: x.entries.map(e => (e.url !== endpoint.url
        ? e
        : {
          ...e, endpoint, origin: endpoint.origin, frameKey: e.frameKey + 1, state: 'connecting',
          ...UNVERIFIED, proven: undefined, contextAware: false, page: undefined, capabilities: [], announced: false, example: undefined, layout: undefined, authFailure: undefined, lastUsed: now, blocked: undefined,
        })),
    }))
    this.frames.delete(endpoint.url)
    this.invalidate(endpoint.url)
    this.connectingSince.set(endpoint.url, now)
    this.readyTimeouts.delete(endpoint.url)
    this.probeFailures.delete(endpoint.url)
    this.probeTimeouts.delete(endpoint.url)
    this.recoveryTimeouts.delete(endpoint.url)
    this.lastAnswered.set(endpoint.url, now)
    this.setState('connecting')
  }

  /** Drop what is kept about an entry that leaves the pool. */
  private forget(url: string): void {
    this.frames.delete(url)
    this.connectingSince.delete(url)
    this.readyTimeouts.delete(url)
    this.probeFailures.delete(url)
    this.probeTimeouts.delete(url)
    this.lastAnswered.delete(url)
    this.recoveryTimeouts.delete(url)
    this.hiddenRefusals.delete(url)
    this.invalidate(url)
    this.epochs.delete(url)
    this.recomputing.delete(url)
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
      this.forget(victim.url)
      evictions.push({ url: victim.url, at: now })
    }
    const entry: PoolEntry = {
      url: endpoint.url, origin: endpoint.origin, endpoint, frameKey: 1, state: 'connecting',
      ...UNVERIFIED, proven: undefined, loadSeq: 0, readySeq: 0, authFailure: undefined, page: undefined, capabilities: [], announced: false, example: undefined, layout: undefined, announceSeq: 0, lastUsed: now, contextAware: false,
      confirmed: undefined, refuted: [], blocked: undefined,
    }
    this.connectingSince.set(endpoint.url, now)
    this.lastAnswered.set(endpoint.url, now)
    this.probeFailures.delete(endpoint.url)
    this.probeTimeouts.delete(endpoint.url)
    this.cell.update(x => ({
      ...x,
      selection: undefined,
      selectionDetail: undefined,
      visibleUrl: endpoint.url,
      refusal: undefined,
      entries: [...entries, entry],
      evictions: evictions.slice(-EVICTION_LIMIT),
    }))
    this.setState('connecting')
  }

  /** Show nothing for the focused Session without touching the pool. */
  private hide(): void {
    this.cell.update(s => ({ ...s, visibleUrl: undefined, refusal: undefined, selection: undefined, selectionDetail: undefined }))
  }

  /** The next probe's timeout: PROBE_TIMEOUT_MS, doubled per timed-out probe in a row, at most PROBE_TIMEOUT_MAX_MS. */
  private probeTimeoutFor(url: string): number {
    const misses = this.probeTimeouts.get(url) ?? 0
    return Math.min(PROBE_TIMEOUT_MS * 2 ** misses, PROBE_TIMEOUT_MAX_MS)
  }

  private probe(url: string, signal: AbortSignal): Promise<ProbeResult> {
    return this.deps.probe(url, signal, this.probeTimeoutFor(url)).catch((): ProbeResult => 'dead')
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
    this.invalidate(url)
    this.recoveryTimeouts.delete(url)
    this.updateEntry(url, { frameKey: entry.frameKey + 1, state: 'connecting', ...UNVERIFIED, proven: undefined, authFailure: undefined })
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

  private async loop(id: number): Promise<void> {
    await this.tick()
    if (id !== this.loops) return
    if (this.now() - this.lastRelease >= HIDDEN_PROBE_MS) {
      this.lastRelease = this.now()
      void this.releaseStopped()
    }
    this.timer = setTimeout(() => { void this.loop(id) }, this.pollMs)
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
      result = await this.deps.readEndpoint(focus, signal)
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
    if (this.deps.hostOrigin !== undefined && endpoint.origin === this.deps.hostOrigin) {
      // Same origin as the page itself: a frame there could script the host, so no boundary could contain it.
      this.refuse({ reason: 'host-origin', detail: `${endpoint.origin} is the workbench page's own origin` })
      return
    }
    if (boundarySource(endpoint.origin) === undefined) {
      // Defensive: the endpoint parser admits only 127.0.0.1, which the boundary can always name.
      this.refuse({ reason: 'boundary-unavailable', detail: `${endpoint.origin} cannot be named in the browser's frame-src policy` })
      return
    }
    let existing = this.cell.getSnapshot().entries.find(e => e.url === endpoint.url)
    if (existing !== undefined && !sameViewer(existing.endpoint, endpoint)) {
      // A recovery challenge names the descriptor the kept document proved. Under a changed descriptor it is
      // withdrawn (a verdict in flight lands in a past epoch), and the decision below restarts, adopts or refuses.
      this.withdrawRecovery(existing.url)
    }
    if (existing?.blocked !== undefined && sameViewer(existing.blocked.endpoint, endpoint)) {
      const block = existing.blocked
      // A blocked navigation or an unusable boundary holds until a newer descriptor restarts the entry.
      if (block.reason !== 'redirect') { this.refuse({ reason: block.reason, detail: block.detail }); return }
      // A redirecting probe: show nothing until the URL answers from its own origin again.
      const again = await this.probe(endpoint.url, signal)
      if (stale()) return
      // The entry may have changed while the probe ran (a blocked navigation, a ready, an eviction):
      // only the block this probe was about is cleared, and the rest is decided on the current entry.
      const current = this.cell.getSnapshot().entries.find(e => e.url === endpoint.url)
      if (current?.blocked !== block) return
      if (again === 'redirect') { this.refuse({ reason: 'redirect', detail: block.detail }); return }
      if (again !== 'alive') { this.hide(); this.setState('disconnected'); return }
      this.updateEntry(current.url, { blocked: undefined })
      existing = this.cell.getSnapshot().entries.find(e => e.url === endpoint.url)
    }
    const decision = existing === undefined ? 'new' : decide(existing, endpoint)
    if (decision === 'stale') {
      this.refuse({ reason: 'stale-descriptor', detail: `${endpoint.url} started ${endpoint.startedAt ?? '?'}, cached Viewer started ${existing?.endpoint.startedAt ?? '?'}` })
      return
    }
    if (decision === 'unverified') {
      const failure = existing!.authFailure!
      const alive = await this.probe(endpoint.url, signal)
      if (stale()) return
      const current = this.cell.getSnapshot().entries.find(e => e.url === endpoint.url)
      if (current?.authFailure !== failure) return
      if (alive === 'alive' && this.now() - failure.at > this.readyTimeoutFor(endpoint.url)) {
        // Try again, backing off like a missing ready: a Viewer may have been restarting.
        this.readyTimeouts.set(endpoint.url, (this.readyTimeouts.get(endpoint.url) ?? 0) + 1)
        this.cell.update(s => ({ ...s, visibleUrl: endpoint.url, refusal: undefined }))
        this.reload(endpoint.url)
        return
      }
      this.refuse({ reason: failure.reason, detail: `${endpoint.url} did not prove ${endpoint.instanceId}` })
      return
    }
    if (decision === 'mismatch') {
      this.refuse({ reason: 'wrong-instance', detail: `${endpoint.url} proved ${existing?.verifiedInstanceId ?? '?'}, not ${endpoint.instanceId}` })
      return
    }
    if (decision === 'new' || decision === 'restart') {
      // Probe before touching the pool: a dead descriptor must neither evict a
      // cached Viewer nor reload one that another Session still shows.
      const reachable = await this.probe(endpoint.url, signal)
      if (stale()) return
      if (reachable === 'redirect') {
        // Not followed: the descriptor is refused and the pool (and any cached frame at this URL) is untouched.
        this.recordBlock(endpoint.url, 'redirect', endpoint.url)
        this.refuse({ reason: 'redirect', detail: `${endpoint.url} redirected out of ${endpoint.origin}` })
        return
      }
      if (reachable !== 'alive') {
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
    const probed = await this.probe(endpoint.url, signal)
    if (stale()) return
    const after = this.cell.getSnapshot()
    if (after.visibleUrl !== endpoint.url) return
    const entry = after.entries.find(e => e.url === endpoint.url)
    if (entry === undefined) return
    if (probed === 'redirect') {
      // The URL now redirects elsewhere: hide this Viewer, keep its frame as is, never follow.
      const detail = `${endpoint.url} redirected out of ${endpoint.origin}`
      this.recordBlock(entry.url, 'redirect', endpoint.url)
      this.updateEntry(entry.url, { blocked: { endpoint: entry.endpoint, reason: 'redirect', detail } })
      this.refuse({ reason: 'redirect', detail })
      return
    }
    if (probed === 'dead' || probed === 'timeout') {
      const failures = (this.probeFailures.get(entry.url) ?? 0) + 1
      this.probeFailures.set(entry.url, failures)
      if (probed === 'timeout') this.probeTimeouts.set(entry.url, (this.probeTimeouts.get(entry.url) ?? 0) + 1)
      else this.probeTimeouts.delete(entry.url)
      if (entry.state === 'disconnected') {
        // Still lost. A refusal withdraws a pending recovery challenge (asked again on the next answer). A timeout
        // leaves it alone: a busy Viewer may still be signing the proof, and `authTimeoutMs` decides whether it was late.
        if (probed === 'dead') this.withdrawRecovery(entry.url)
        this.setState('disconnected')
        return
      }
      if (!this.lost(entry, probed, failures)) return
      // Viewer lost: whatever its document proved no longer holds, and nothing is sent to it until it proves itself again.
      this.invalidate(entry.url)
      this.recoveryTimeouts.delete(entry.url)
      this.updateEntry(entry.url, { state: 'disconnected', ...UNVERIFIED })
      this.setState('disconnected')
      return
    }
    this.probeFailures.delete(entry.url)
    // While a lost Viewer is being recovered, the probe keeps its grown timeout: one answer on a busy
    // machine does not make the next probe fast. It falls back once the entry is connected again.
    if (entry.state !== 'disconnected') this.probeTimeouts.delete(entry.url)
    this.lastAnswered.set(entry.url, this.now())
    const unanswered = entry.state === 'disconnected' ? undefined : this.unansweredChallenge(entry)
    if (unanswered !== undefined && this.renewal(entry, unanswered)) {
      if (!this.renewalPending(entry, unanswered)) {
        // The proven document has left its renewal unanswered for the ready timeout: hung, not refused. Reload it
        // (backing off like a missing ready); the new document is challenged as usual.
        this.readyTimeouts.set(entry.url, (this.readyTimeouts.get(entry.url) ?? 0) + 1)
        this.reload(entry.url)
        return
      }
      // Slow, not gone (a busy Viewer process may still be signing): it stays shown, nothing is sent to it meanwhile,
      // and it is not asked again, since the Kit bridge answers only its latest challenge.
    } else if (unanswered !== undefined) {
      // The frame answered no challenge in time: not shown for this descriptor.
      this.invalidate(entry.url)
      this.updateEntry(entry.url, {
        state: 'connecting', ...UNVERIFIED, proven: undefined,
        authFailure: { endpoint: entry.endpoint, reason: 'auth-timeout', at: this.now() },
      })
      this.refuse({ reason: 'auth-timeout', detail: `${entry.url} answered no challenge within ${this.authTimeoutMs} ms` })
      return
    }
    if (entry.state === 'disconnected') {
      this.recover(entry)
    } else if (entry.state === 'connecting' && this.now() - (this.connectingSince.get(entry.url) ?? 0) > this.readyTimeoutFor(entry.url)) {
      // Back off: each consecutive timeout doubles the wait (10 s, 20 s, 40 s, then 60 s).
      this.readyTimeouts.set(entry.url, (this.readyTimeouts.get(entry.url) ?? 0) + 1)
      this.reload(entry.url)
    } else {
      this.setState(entry.state)
      // Keep the visible Viewer's proof fresh, so outbound messages are rarely held back for it.
      this.refresh(entry.url)
    }
  }

  /**
   * Whether a failed probe means the visible entry's Viewer is lost. A refused
   * connection counts at once for an entry that is not connected, and after
   * REFUSALS_BEFORE_DISCONNECT in a row for a connected one. A timeout may only
   * mean a busy machine: it counts after SLOW_MISSES_BEFORE_DISCONNECT failures in
   * a row and only once the last answer is SLOW_GRACE_MS old.
   */
  private lost(entry: PoolEntry, probed: 'dead' | 'timeout', failures: number): boolean {
    if (probed === 'dead') return entry.state !== 'connected' || failures >= REFUSALS_BEFORE_DISCONNECT
    const since = this.now() - (this.lastAnswered.get(entry.url) ?? Number.NEGATIVE_INFINITY)
    return failures >= SLOW_MISSES_BEFORE_DISCONNECT && since >= SLOW_GRACE_MS
  }

  /**
   * A lost entry's Viewer answers its probe again. When the iframe still holds
   * the document that proved the entry's (unchanged) descriptor, that document
   * is challenged again rather than reloaded: the Viewer server signs the proof,
   * so a verified answer shows the same instance is back behind the same frame.
   * The entry stays `disconnected` (nothing sent, no selection taken) until that
   * proof verifies for the current frame, load and epoch. A probe that times out
   * meanwhile leaves the challenge alone (the proof may still be being signed); a
   * refusal or a changed descriptor withdraws it. A challenge that stays unanswered
   * (or is answered late) past `authTimeoutMs` is asked again, with a fresh nonce
   * and epoch, on a later answered probe, at most RECOVERY_RECHALLENGES times; then
   * the entry reloads. A bad proof, or a frame that cannot be asked (never proven,
   * replaced, unmounted, confirmed for another descriptor), reloads it at once.
   */
  private recover(entry: PoolEntry): void {
    const url = entry.url
    if (this.verifying.has(url)) return
    if (this.outstanding(url)) {
      const late = this.unansweredChallenge(entry)
      if (late === undefined) return
      // An unanswered identify (a replaced document) reloads; an unanswered recovery challenge may be re-asked.
      if (late.purpose !== 'recover' || !this.rechallengeAllowed(url)) {
        this.reload(url)
        return
      }
    }
    const proven = entry.proven
    const askable = this.frames.has(url) && entry.loadSeq > 0 && entry.blocked === undefined && entry.authFailure === undefined
      && proven !== undefined && proven.frameKey === entry.frameKey && proven.loadSeq === entry.loadSeq
      && entry.confirmed !== undefined && sameViewer(entry.confirmed, entry.endpoint)
    if (askable) this.challenge(url, 'recover')
    else this.reload(url)
  }

  /** The challenge (not a witness) of the current epoch to the entry's current document that is past the timeout, if any. */
  private unansweredChallenge(entry: PoolEntry): Challenge | undefined {
    if (this.verifying.has(entry.url)) return undefined
    const now = this.now()
    const epoch = this.epochs.get(entry.url)
    return (this.challenges.get(entry.url) ?? []).find(c => c.purpose !== 'witness' && c.epoch === epoch && c.frameKey === entry.frameKey
      && c.loadSeq === entry.loadSeq && now - c.issuedAt > this.authTimeoutMs)
  }

  /**
   * A recovery challenge ended without a valid proof in time (unanswered, or answered late). Counts it, and
   * says whether the kept document may be asked again (at most RECOVERY_RECHALLENGES more times since the
   * entry was lost) rather than reloaded.
   */
  private rechallengeAllowed(url: string): boolean {
    const count = (this.recoveryTimeouts.get(url) ?? 0) + 1
    this.recoveryTimeouts.set(url, count)
    return count <= RECOVERY_RECHALLENGES
  }

  /**
   * Withdraw a lost entry's pending recovery (an outstanding challenge, or a proof being verified): its
   * Viewer refused a connection, or its descriptor changed. A verdict still in flight lands in a past epoch.
   */
  private withdrawRecovery(url: string): void {
    const entry = this.cell.getSnapshot().entries.find(e => e.url === url)
    if (entry?.state !== 'disconnected') return
    if (this.outstanding(url) || this.verifying.has(url)) this.invalidate(url)
  }

  /**
   * Whether a challenge is a renewal of the entry's proven document: a `refresh` (its proof aged) or an `epoch` (a
   * focus change) asked of the connected entry's current document, which is the one that proved the entry's
   * descriptor (same frame and load: a navigation would have been seen as a load), for that descriptor's instance and
   * secret, with no block or failed proof since. Such a document may answer after `authTimeoutMs`.
   */
  private renewal(entry: PoolEntry, challenge: Challenge): boolean {
    if (challenge.purpose !== 'refresh' && challenge.purpose !== 'epoch') return false
    if (entry.state !== 'connected' || entry.blocked !== undefined || entry.authFailure !== undefined) return false
    const proven = entry.proven
    return proven !== undefined && proven.frameKey === entry.frameKey && proven.loadSeq === entry.loadSeq
      && challenge.frameKey === entry.frameKey && challenge.loadSeq === entry.loadSeq
      && entry.confirmed !== undefined && sameViewer(entry.confirmed, entry.endpoint) && sameCredentialed(entry.endpoint, challenge.endpoint)
  }

  /** A renewal of the proven document that is still within the ready timeout (`readyTimeoutFor`) of being asked. */
  private renewalPending(entry: PoolEntry, challenge: Challenge): boolean {
    return this.renewal(entry, challenge) && this.now() - challenge.issuedAt <= this.readyTimeoutFor(entry.url)
  }

  private refuse(refusal: { readonly reason: PoolRefusal; readonly detail?: string }): void {
    const s = this.cell.getSnapshot()
    if (s.state === 'refused' && s.visibleUrl === undefined && s.refusal?.reason === refusal.reason && s.refusal.detail === refusal.detail) return
    this.cell.update(s => ({ ...s, visibleUrl: undefined, refusal, selection: undefined, selectionDetail: undefined }))
    this.setState('refused')
  }
}

/**
 * How a descriptor relates to the cached entry at its URL.
 * - `show`: the entry was loaded for this descriptor.
 * - `adopt`: the frame proved the instance this descriptor names, with the
 *   same secret; reuse it without a reload (a fresh challenge still follows).
 * - `mismatch`: the frame proved a different instance than this descriptor names
 *   (now, or after an earlier reload for it while the same instance answers).
 * - `unverified`: the frame could not prove this descriptor (failed or timed-out challenge).
 * - `stale`: this descriptor started no later than the one the entry was loaded for.
 * - `restart`: a newer (or unordered) descriptor; reload the entry once the URL answers.
 */
function decide(entry: PoolEntry, endpoint: ViewerEndpoint): 'show' | 'adopt' | 'mismatch' | 'unverified' | 'stale' | 'restart' {
  const live = entry.verifiedInstanceId
  const named = endpoint.instanceId
  if (live !== undefined && entry.refuted.some(r => r.instance === live && sameViewer(r.endpoint, endpoint))) return 'mismatch'
  if (sameViewer(entry.endpoint, endpoint)) {
    if (live !== undefined && live !== named) return 'mismatch'
    if (entry.authFailure !== undefined && sameViewer(entry.authFailure.endpoint, endpoint)) return 'unverified'
    return 'show'
  }
  if (live !== undefined && live === named && entry.confirmed !== undefined && sameCredentialed(entry.confirmed, endpoint)) return 'adopt'
  const started = Date.parse(endpoint.startedAt ?? '')
  const cached = Date.parse(entry.endpoint.startedAt ?? '')
  if (!Number.isNaN(started) && !Number.isNaN(cached) && started <= cached) return 'stale'
  return 'restart'
}

/** Same instance and same secret: a proof for one is a proof for the other. */
function sameCredentialed(a: ViewerEndpoint, b: ViewerEndpoint): boolean {
  return a.instanceId === b.instanceId && a.credential.equals(b.credential)
}

function sameFocus(a: FocusTarget | undefined, b: FocusTarget | undefined): boolean {
  if (a === undefined || b === undefined) return a === b
  return a.sessionId === b.sessionId && a.workspaceId === b.workspaceId && a.workspacePath === b.workspacePath
    && a.workspaceName === b.workspaceName && a.workingDirectory === b.workingDirectory && a.branch === b.branch
    && (a.lineage ?? []).join('\n') === (b.lineage ?? []).join('\n')
    && a.conversationId === b.conversationId && a.design === b.design && a.scope === b.scope
}
