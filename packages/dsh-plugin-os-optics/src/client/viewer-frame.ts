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
 * `window.parent` at `location.ancestorOrigins[0]`. Its parent is now the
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
 * A network failure without a violation means `dead`.
 *
 * Paths are not part of the boundary: CSP source matching ignores paths after
 * a redirect, so the enforced unit is scheme, host and port.
 *
 * IPv6 loopback. Chromium's CSP host-source grammar has no IPv6 literal, so
 * `http://[::1]:port` cannot be named in `frame-src` or `connect-src`. Such a
 * descriptor is framed and probed at `http://localhost:port` instead (same
 * port, path and query; viewer-endpoint.ts `frameUrl`), with the boundary on
 * that exact origin. Chromium resolves `localhost` itself, never through the
 * OS hosts file or DNS, to the loopback addresses with `::1` first. A new
 * connection falls back to `127.0.0.1` on the same port only when `::1` does
 * not accept, but a connection that fell back can stay pooled and be reused.
 * The destination is therefore loopback port `port` only. The pool uses the
 * alias only while nothing answers at `http://127.0.0.1:port/` (probed with
 * its own exact boundary), requires `instance_id`, and shows and messages each
 * document only after a `ready` naming that instance (viewer-pool.ts). A
 * hostile local process can still defeat this (README, Known limits).
 */

/** Probe outcome for one Viewer URL. */
export type ProbeResult = 'alive' | 'dead' | 'redirect'

/** Name of the relay function the boundary document defines. */
export const RELAY_NAME = '__osOpticsRelay'

// A serialized origin omits the default port, so `http://127.0.0.1` is port 80
// (a CSP source without a port matches exactly the scheme's default port).
const BOUNDABLE_ORIGIN = /^http:\/\/(?:127\.0\.0\.1|localhost)(?::[0-9]{1,5})?$/

/**
 * The CSP source expression for an origin, when the browser can enforce it.
 * @param origin - serialized Viewer origin.
 * @returns the exact source expression, or undefined (for example an IPv6 literal).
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
 * @param timeoutMs - request timeout.
 * @returns `alive`, `dead` or `redirect`.
 */
export async function probeViewer(url: string, signal: AbortSignal, timeoutMs = 2500): Promise<ProbeResult> {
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
  const loaded = waitLoad(frame, signal)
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
        signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]),
      })
      return 'alive'
    } catch {
      // The violation event is queued separately from the rejection; give it a moment.
      if (!violated && !signal.aborted) await Promise.race([violation, new Promise(r => setTimeout(r, 250))])
      return violated ? 'redirect' : 'dead'
    }
  } catch {
    return 'dead'
  } finally {
    frame.remove()
  }
}

/** Callbacks for one mounted boundary. */
export interface BoundaryCallbacks {
  /** The browser blocked a navigation of the Viewer iframe; `blocked` is what it reported (origin or empty). */
  onBlocked(blocked: string): void
  /** A message delivered to the boundary window. */
  onMessage(event: MessageEvent, receiver: Window): void
  /** The Viewer iframe finished loading a document (once per navigation). */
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
  // Every document the Viewer iframe loads, including ones the Viewer navigates to itself.
  frame.addEventListener('load', () => { callbacks.onLoad() })
  frame.title = title
  frame.name = 'os-optics-viewer'
  frame.setAttribute('sandbox', FRAME_SANDBOX)
  frame.setAttribute('credentialless', '')
  frame.referrerPolicy = 'no-referrer'
  frame.setAttribute('allow', '')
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
