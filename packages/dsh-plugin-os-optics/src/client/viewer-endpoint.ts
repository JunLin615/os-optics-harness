/**
 * Viewer endpoint file reader: validates the `.os-optics/run/viewer.json`
 * shape published by the Kit Viewer (os-optics-kit#143) before the workbench
 * frames anything. Framework-free so it runs under `node --test`.
 */

/** Workspace-relative path of the endpoint file the Viewer publishes. */
export const VIEWER_ENDPOINT_PATH = '.os-optics/run/viewer.json'

/** Largest endpoint file the workbench reads (the real file is a few hundred bytes). */
export const VIEWER_ENDPOINT_MAX_BYTES = 16 * 1024

/** Validated Viewer endpoint. Unknown fields in the file are ignored. */
export interface ViewerEndpoint {
  /** Exact URL the iframe loads. */
  readonly url: string
  /** Serialized origin every message must match, e.g. `http://127.0.0.1:43123`. */
  readonly origin: string
  /** Host form as written in the file: `127.0.0.1`, `localhost` or `[::1]`. */
  readonly host: LoopbackHost
  /** Explicit TCP port. */
  readonly port: number
  /**
   * URL the iframe and the liveness probe load. It is `url` itself, except for
   * an `[::1]` descriptor: the browser's frame boundary (CSP) cannot name an
   * IPv6 literal, so that Viewer is loaded at the same port, path and query
   * under the browser-reserved name `localhost`, which Chromium resolves
   * internally to loopback with `::1` first (see viewer-frame.ts).
   */
  readonly frameUrl: string
  /** Origin of `frameUrl`: the frame boundary, and the origin every Viewer message must carry. */
  readonly frameOrigin: string
  /**
   * `frameUrl` is the `localhost` alias of an `[::1]` descriptor. The alias may
   * also reach `127.0.0.1` on that port, so such a Viewer is used only while
   * nothing answers at `twinUrl`, and accepted only once its `ready` names the
   * descriptor's `instance_id`.
   */
  readonly aliased: boolean
  /** For an aliased descriptor, `http://127.0.0.1:<port>/`: the other address the alias can reach. */
  readonly twinUrl: string | undefined
  /** Viewer process instance; a change means the Viewer restarted. */
  readonly instanceId: string | undefined
  readonly pid: number | undefined
  readonly kitVersion: string | undefined
  readonly channel: string | undefined
  readonly treeRoot: string | undefined
  readonly startedAt: string | undefined
}

/** Loopback host forms the workbench accepts. */
export type LoopbackHost = '127.0.0.1' | 'localhost' | '[::1]'

/** Why an endpoint was refused. */
export type ViewerEndpointRefusal =
  | 'too-large'
  | 'not-json'
  | 'not-object'
  | 'missing-url'
  | 'not-embeddable'
  | 'not-http'
  | 'not-loopback'
  | 'no-explicit-port'
  | 'bad-port'
  | 'credentials-in-url'
  | 'bad-url'

/** Result of reading an endpoint document. */
export type ViewerEndpointResult =
  | { readonly ok: true; readonly endpoint: ViewerEndpoint }
  | { readonly ok: false; readonly reason: ViewerEndpointRefusal; readonly detail?: string }

// Scheme, then exactly one allowed loopback host spelling, then an explicit
// decimal port, then the end of the authority. Matching the raw text matters:
// WHATWG URL parsing would normalize `127.1`, `0x7f.0.0.1` or `2130706433`
// to 127.0.0.1 and drop a default `:80`, so the raw form decides.
const AUTHORITY = /^http:\/\/(127\.0\.0\.1|localhost|\[::1\]):([0-9]{1,5})(?=[/?#]|$)/i

/**
 * Validate one Viewer URL: plain HTTP, a loopback host form, an explicit port.
 * @param raw - URL text from the endpoint file.
 * @returns the normalized parts, or the refusal reason.
 */
export function checkViewerUrl(raw: string):
  | { ok: true; url: string; origin: string; host: LoopbackHost; port: number }
  | { ok: false; reason: ViewerEndpointRefusal } {
  const trimmed = raw.trim()
  if (trimmed !== raw || /[\s\\]/.test(raw)) return { ok: false, reason: 'bad-url' }
  let parsed: URL
  try {
    parsed = new URL(raw)
  } catch {
    return { ok: false, reason: 'bad-url' }
  }
  if (parsed.protocol !== 'http:') return { ok: false, reason: 'not-http' }
  if (parsed.username !== '' || parsed.password !== '' || /^http:\/\/[^/?#]*@/i.test(raw)) {
    return { ok: false, reason: 'credentials-in-url' }
  }
  const match = AUTHORITY.exec(raw)
  if (match === null) {
    const host = parsed.hostname.toLowerCase()
    const loopbackName = host === '127.0.0.1' || host === 'localhost' || host === '[::1]'
    // A loopback name without its own explicit port (or a default port that
    // the parser elided) is a port problem; anything else is not loopback.
    return { ok: false, reason: loopbackName && !/:[0-9]+(?=[/?#]|$)/.test(authorityOf(raw)) ? 'no-explicit-port' : 'not-loopback' }
  }
  const port = Number(match[2])
  if (!Number.isInteger(port) || port < 1 || port > 65535) return { ok: false, reason: 'bad-port' }
  const host = match[1]!.toLowerCase() as LoopbackHost
  if (parsed.hostname.toLowerCase() !== host) return { ok: false, reason: 'not-loopback' }
  return { ok: true, url: parsed.href, origin: parsed.origin, host, port }
}

function authorityOf(raw: string): string {
  const rest = raw.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '')
  const end = rest.search(/[/?#]/)
  return end === -1 ? rest : rest.slice(0, end)
}

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length <= 512 ? value : undefined
}

/**
 * Parse and validate the endpoint file text.
 * @param text - file content.
 * @returns the endpoint or the refusal reason.
 */
export function parseViewerEndpoint(text: string): ViewerEndpointResult {
  if (text.length > VIEWER_ENDPOINT_MAX_BYTES) return { ok: false, reason: 'too-large' }
  let doc: unknown
  try {
    doc = JSON.parse(text)
  } catch {
    return { ok: false, reason: 'not-json' }
  }
  if (doc === null || typeof doc !== 'object' || Array.isArray(doc)) return { ok: false, reason: 'not-object' }
  const record = doc as Record<string, unknown>
  if (typeof record.url !== 'string' || record.url === '') return { ok: false, reason: 'missing-url' }
  // A Viewer started without --embed keeps its default frame policy; framing it would only fail.
  if (record.embed === false) return { ok: false, reason: 'not-embeddable' }
  const checked = checkViewerUrl(record.url)
  if (!checked.ok) return { ok: false, reason: checked.reason, detail: record.url.slice(0, 200) }
  const pid = typeof record.pid === 'number' && Number.isInteger(record.pid) ? record.pid : undefined
  const frame = frameTargetOf(checked.url, checked.host)
  return {
    ok: true,
    endpoint: {
      url: checked.url,
      origin: checked.origin,
      host: checked.host,
      port: checked.port,
      frameUrl: frame.url,
      frameOrigin: frame.origin,
      aliased: frame.aliased,
      twinUrl: frame.twinUrl,
      instanceId: optionalString(record.instance_id),
      pid,
      kitVersion: optionalString(record.kit_version),
      channel: optionalString(record.channel),
      treeRoot: optionalString(record.tree_root),
      startedAt: optionalString(record.started_at),
    },
  }
}

/**
 * The URL a validated Viewer URL is framed and probed at.
 * @param url - normalized Viewer URL.
 * @param host - its host form.
 * @returns the URL, its origin, whether it is the `localhost` alias of an `[::1]` URL, and then the
 *   `127.0.0.1` URL on the same port that the alias could also reach.
 */
export function frameTargetOf(url: string, host: LoopbackHost): { url: string; origin: string; aliased: boolean; twinUrl: string | undefined } {
  const parsed = new URL(url)
  if (host !== '[::1]') return { url: parsed.href, origin: parsed.origin, aliased: false, twinUrl: undefined }
  // Same scheme, port, path, query and fragment; only the host spelling changes.
  parsed.hostname = 'localhost'
  const twin = new URL(parsed.origin)
  twin.hostname = '127.0.0.1'
  return { url: parsed.href, origin: parsed.origin, aliased: true, twinUrl: twin.href }
}

/**
 * Whether two endpoints address the same Viewer process at the same URL.
 * @param a - previous endpoint.
 * @param b - next endpoint.
 * @returns true when no reload is needed.
 */
export function sameViewer(a: ViewerEndpoint | undefined, b: ViewerEndpoint | undefined): boolean {
  if (a === undefined || b === undefined) return a === b
  return a.url === b.url && a.instanceId === b.instanceId && a.pid === b.pid && a.startedAt === b.startedAt
}
