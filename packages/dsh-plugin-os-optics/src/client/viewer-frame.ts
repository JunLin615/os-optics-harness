/**
 * Browser-enforced destination boundary for the embedded Viewer and its
 * liveness probe.
 *
 * Frame. Each pooled Viewer sits inside a `srcdoc` boundary document:
 *
 *   DSH page ─ boundary iframe (srcdoc, same origin as DSH, sandboxed, credentialless)
 *                 └─ Viewer iframe (approved loopback origin, sandboxed, credentialless)
 *
 * The boundary document carries `Content-Security-Policy: frame-src <origin>`
 * for the exact approved Viewer origin. Chromium checks that policy on every
 * navigation of the Viewer iframe: the initial load, each server redirect hop,
 * and navigations the Viewer starts itself (location, meta refresh, links,
 * `data:` URLs; form submission is already disabled by the sandbox). A
 * destination outside the origin is blocked before its request is sent, the
 * iframe gets the browser's error page, and a `securitypolicyviolation` event
 * fires on the boundary document, which the workbench turns into a
 * `navigation-blocked` refusal.
 *
 * The Viewer protocol (os-optics-kit#143) expects messages from
 * `window.parent` at `location.ancestorOrigins[0]`, and its frame policy
 * (`frame-ancestors`) must admit every ancestor: the boundary document has
 * the DSH page's origin, so the Viewer's `--parent-origin` is that origin. Its parent is now the
 * boundary document, so outbound messages are posted by a nonce-allowed relay
 * function that lives in the boundary document's realm (the browser reports
 * the realm of the calling script as `event.source`), and inbound messages
 * are received on the boundary window. The Viewer cannot script the boundary
 * because it is cross-origin to it; a descriptor naming the page's own origin
 * is refused by the pool (`host-origin`) for that reason.
 *
 * Probe. The probe runs inside a script-less `srcdoc` document whose policy is
 * `connect-src <origin>`. A response from the origin means `alive`. A redirect
 * that leaves the origin is blocked by the browser before the next request is
 * sent (a `securitypolicyviolation` for `connect-src`), which means `redirect`.
 * No answer within the timeout (the probe document's load and the request
 * together) means `timeout`: the Viewer may only be slow (a busy machine), and
 * the pool weighs it differently from `dead`, a network failure (connection
 * refused) without a violation that arrived before the timeout.
 *
 * Paths are not part of the boundary: CSP source matching ignores paths after
 * a redirect, so the enforced unit is scheme, host and port.
 *
 * Only the v1 endpoint form `http://127.0.0.1:<port>` is boundable. The pool
 * never sees another host: the endpoint parser refuses `localhost`, `[::1]` and
 * everything else before anything is requested.
 */

/** Probe outcome for one Viewer URL (`timeout`: no answer in time, which may only mean slow). */
export type ProbeResult = 'alive' | 'dead' | 'redirect' | 'timeout'

/** Default bound on one liveness probe (document load and request). */
export const PROBE_TIMEOUT_MS = 2500

/** Name of the relay function the boundary document defines. */
export const RELAY_NAME = '__osOpticsRelay'

// Only an explicit, non-default port. A port-less source (`http://127.0.0.1`,
// the serialized form of port 80) also admits `https://127.0.0.1` on port 443
// through Chromium's scheme upgrade, so it would not pin one listener.
const BOUNDABLE_ORIGIN = /^http:\/\/127\.0\.0\.1:[0-9]{1,5}$/

/**
 * The CSP source expression for an origin, when the browser can enforce it.
 * @param origin - serialized Viewer origin.
 * @returns the exact source expression, or undefined for any other origin.
 */
export function boundarySource(origin: string): string | undefined {
  return BOUNDABLE_ORIGIN.test(origin) ? origin : undefined
}

function requireSource(origin: string): string {
  const source = boundarySource(origin)
  if (source === undefined) throw new Error(`no enforceable frame boundary for ${JSON.stringify(origin)}`)
  return source
}

function requireNonce(nonce: string): string {
  if (!/^[A-Za-z0-9]{16,64}$/.test(nonce)) throw new Error('relay nonce must be 16-64 alphanumerics')
  return nonce
}

/**
 * The boundary document around one Viewer iframe.
 * @param origin - approved Viewer origin (from a validated endpoint).
 * @param nonce - per-document script nonce for the relay.
 * @returns srcdoc HTML.
 */
export function boundaryDocument(origin: string, nonce: string): string {
  const source = requireSource(origin)
  const n = requireNonce(nonce)
  const policy = [
    "default-src 'none'",
    `frame-src ${source}`,
    `script-src 'nonce-${n}'`,
    "style-src 'unsafe-inline'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ')
  // The relay only ever posts to this document's own child frame.
  const relay = `window.${RELAY_NAME}=function(m,o){var f=document.querySelector('iframe');if(!f||!f.contentWindow)return false;f.contentWindow.postMessage(m,o);return true};`
  return '<!doctype html><html><head><meta charset="utf-8">'
    + `<meta http-equiv="Content-Security-Policy" content="${policy}">`
    + '<meta name="referrer" content="no-referrer">'
    + '<style>html,body{margin:0;height:100%;overflow:hidden;background:transparent}iframe{display:block;width:100%;height:100%;border:0}</style>'
    + `<script nonce="${n}">${relay}</script>`
    + '</head><body></body></html>'
}

/**
 * The script-less document the liveness probe runs in.
 * @param origin - approved Viewer origin.
 * @returns srcdoc HTML.
 */
export function probeDocument(origin: string): string {
  const source = requireSource(origin)
  return '<!doctype html><html><head><meta charset="utf-8">'
    + `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; connect-src ${source}">`
    + '</head><body></body></html>'
}

/** Attributes the boundary iframe and the Viewer iframe both carry. */
export const FRAME_SANDBOX = 'allow-scripts allow-same-origin'

/** What the pool needs from one mounted boundary. */
export interface ViewerFrameHandle {
  /** The Viewer iframe's window: the only accepted `event.source`. */
  readonly window: unknown
  /** The boundary window: the only window Viewer messages are accepted on. */
  readonly receiver: unknown
  /** Post through the boundary realm's relay; false when it could not be posted. */
  post(message: unknown, targetOrigin: string): boolean
}

function waitLoad(frame: HTMLIFrameElement, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) { reject(signal.reason); return }
    const done = (): void => { signal.removeEventListener('abort', abort); resolve() }
    const abort = (): void => { frame.removeEventListener('load', done); reject(signal.reason) }
    frame.addEventListener('load', done, { once: true })
    signal.addEventListener('abort', abort, { once: true })
  })
}

/**
 * Liveness probe that never follows a redirect out of the Viewer origin.
 * @param url - Viewer URL from a validated endpoint.
 * @param signal - aborts the probe (focus change, dispose).
 * @param timeoutMs - bound on the probe document's load and the request together.
 * @returns `alive`, `dead`, `redirect`, or `timeout` when nothing answered within `timeoutMs`.
 */
export async function probeViewer(url: string, signal: AbortSignal, timeoutMs = PROBE_TIMEOUT_MS): Promise<ProbeResult> {
  const origin = new URL(url).origin
  if (boundarySource(origin) === undefined) return 'dead'
  const frame = document.createElement('iframe')
  frame.hidden = true
  frame.tabIndex = -1
  frame.setAttribute('aria-hidden', 'true')
  frame.setAttribute('sandbox', 'allow-same-origin')
  frame.setAttribute('credentialless', '')
  frame.referrerPolicy = 'no-referrer'
  frame.dataset.osOpticsProbe = ''
  frame.srcdoc = probeDocument(origin)
  // A timer of our own (not AbortSignal.timeout), so it is cleared as soon as the probe settles.
  const timeout = new AbortController()
  const timer = setTimeout(() => { timeout.abort(new DOMException('probe timed out', 'TimeoutError')) }, timeoutMs)
  const bounded = AbortSignal.any([signal, timeout.signal])
  const timedOut = (): boolean => timeout.signal.aborted && !signal.aborted
  const loaded = waitLoad(frame, bounded)
  document.body.append(frame)
  try {
    await loaded
    const win = frame.contentWindow as (Window & typeof globalThis) | null
    const doc = frame.contentDocument
    if (win === null || doc === null) return 'dead'
    let violated = false
    let wake: () => void = () => {}
    const violation = new Promise<void>((resolve) => { wake = resolve })
    doc.addEventListener('securitypolicyviolation', (event) => {
      if (event.effectiveDirective === 'connect-src') { violated = true; wake() }
    })
    try {
      // The probe document's realm owns this fetch, so its connect-src applies to every redirect hop.
      await win.fetch(url, {
        mode: 'no-cors',
        cache: 'no-store',
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        redirect: 'follow',
        signal: bounded,
      })
      return 'alive'
    } catch {
      // The violation event is queued separately from the rejection; give it a moment.
      if (!violated && !signal.aborted) await Promise.race([violation, new Promise(r => setTimeout(r, 250))])
      if (violated) return 'redirect'
      return timedOut() ? 'timeout' : 'dead'
    }
  } catch {
    return timedOut() ? 'timeout' : 'dead'
  } finally {
    clearTimeout(timer)
    frame.remove()
  }
}

/** Callbacks for one mounted boundary. */
export interface BoundaryCallbacks {
  /** The browser blocked a navigation of the Viewer iframe; `blocked` is what it reported (origin or empty). */
  onBlocked(blocked: string): void
  /** A message delivered to the boundary window. */
  onMessage(event: MessageEvent, receiver: Window): void
  /**
   * The Viewer iframe finished loading a document (the first one, or a
   * navigation within the approved origin). Each document must prove the
   * Viewer's identity again before it is shown or messaged.
   */
  onLoad(): void
}

/**
 * Build the Viewer iframe inside a loaded boundary iframe.
 * @param boundary - the loaded boundary iframe (its srcdoc is `boundaryDocument(origin, …)`).
 * @param url - Viewer URL.
 * @param title - accessible title.
 * @param callbacks - violation and message sinks.
 * @returns the handle for the pool, or a reason the boundary is unusable.
 */
export function mountViewer(boundary: HTMLIFrameElement, url: string, title: string, callbacks: BoundaryCallbacks):
  | { ok: true; handle: ViewerFrameHandle }
  | { ok: false; reason: string } {
  const win = boundary.contentWindow as (Window & Record<string, unknown>) | null
  const doc = boundary.contentDocument
  if (win === null || doc === null) return { ok: false, reason: 'boundary document not accessible' }
  if (doc.querySelector('iframe') !== null) return { ok: false, reason: 'boundary already mounted' }
  const relay = win[RELAY_NAME]
  if (typeof relay !== 'function') return { ok: false, reason: 'boundary relay did not run' }
  // Listeners first, so a blocked initial load or an early message is not missed.
  doc.addEventListener('securitypolicyviolation', (event) => {
    if (event.effectiveDirective === 'frame-src') callbacks.onBlocked(event.blockedURI)
  })
  win.addEventListener('message', (event) => { callbacks.onMessage(event, win) })
  const frame = doc.createElement('iframe')
  frame.title = title
  frame.name = 'os-optics-viewer'
  frame.setAttribute('sandbox', FRAME_SANDBOX)
  frame.setAttribute('credentialless', '')
  frame.referrerPolicy = 'no-referrer'
  frame.setAttribute('allow', '')
  frame.addEventListener('load', () => { callbacks.onLoad() })
  frame.src = url
  doc.body.append(frame)
  const viewerWindow = frame.contentWindow
  return {
    ok: true,
    handle: {
      window: viewerWindow,
      receiver: win,
      post: (message, targetOrigin) => (relay as (m: unknown, o: string) => boolean)(message, targetOrigin) === true,
    },
  }
}
