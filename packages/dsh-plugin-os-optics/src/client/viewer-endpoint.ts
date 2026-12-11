/**
 * Viewer endpoint file reader: validates the `.os-optics/run/viewer.json`
 * shape published by the Kit Viewer (os-optics-kit#143) before the workbench
 * frames anything. Framework-free so it runs under `node --test`.
 *
 * v1 endpoint contract: the embedded Viewer binds the literal `127.0.0.1` on
 * an OS-assigned port and publishes `http://127.0.0.1:<port>/…`. That is the
 * only accepted form. `localhost` (which a browser resolves to `::1` and/or
 * `127.0.0.1`), `[::1]` and every other host are refused here, before the
 * pool probes or frames anything. `instance_id` is a public correlation and
 * readiness marker, not proof of the Viewer's identity (see README).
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
  /** Explicit TCP port (the one the OS assigned to the Viewer). */
  readonly port: number
  /**
   * Viewer process instance; a change means the Viewer restarted. A public
   * correlation and readiness marker only: anything that can read the
   * descriptor or the Viewer's page can name it, so it proves no identity.
   */
  readonly instanceId: string | undefined
  readonly pid: number | undefined
  readonly kitVersion: string | undefined
  readonly channel: string | undefined
  readonly treeRoot: string | undefined
  readonly startedAt: string | undefined
}

/** Why an endpoint was refused. */
export type ViewerEndpointRefusal =
  | 'too-large'
  | 'not-json'
  | 'not-object'
  | 'missing-url'
  | 'not-embeddable'
  | 'not-http'
  | 'not-loopback'
  /** A loopback name other than the literal `127.0.0.1` (`localhost`, `[::1]`): outside the v1 contract. */
  | 'unsupported-host'
  | 'no-explicit-port'
  /** Port 0, out of range, or a scheme default port (80, 443): see `checkViewerUrl`. */
  | 'bad-port'
  | 'credentials-in-url'
  | 'bad-url'

/** Result of reading an endpoint document. */
export type ViewerEndpointResult =
  | { readonly ok: true; readonly endpoint: ViewerEndpoint }
  | { readonly ok: false; readonly reason: ViewerEndpointRefusal; readonly detail?: string }

// Scheme, then the literal host 127.0.0.1, then an explicit decimal port,
// then the end of the authority. Matching the raw text matters: WHATWG URL
// parsing would normalize `127.1`, `0x7f.0.0.1` or `2130706433` to 127.0.0.1
// and drop a default `:80`, so the raw form decides.
const AUTHORITY = /^http:\/\/127\.0\.0\.1:([0-9]{1,5})(?=[/?#]|$)/i

/** Loopback names a browser could route somewhere other than 127.0.0.1 (`localhost` may resolve to `::1`). */
const OTHER_LOOPBACK_NAMES = new Set(['localhost', '[::1]'])

// Default ports. `http://127.0.0.1:80` serializes to the port-less origin
// `http://127.0.0.1`, and a port-less CSP source also admits the scheme
// upgrade to `https://127.0.0.1` (port 443, another listener), so the
// boundary could not pin it. An OS-assigned Viewer port is never either.
const DEFAULT_PORTS = new Set([80, 443])

/**
 * Validate one Viewer URL: plain HTTP, the literal host `127.0.0.1`, an explicit port.
 * @param raw - URL text from the endpoint file.
 * @returns the normalized parts, or the refusal reason.
 */
export function checkViewerUrl(raw: string):
  | { ok: true; url: string; origin: string; port: number }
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
  const host = parsed.hostname.toLowerCase()
  // `localhost` and `[::1]` (in any spelling the URL parser accepts, a trailing
  // dot, or a `*.localhost` name the browser also maps to loopback) are refused whatever their port.
  const bare = host.replace(/\.$/, '')
  if (OTHER_LOOPBACK_NAMES.has(bare) || bare.endsWith('.localhost')) return { ok: false, reason: 'unsupported-host' }
  const match = AUTHORITY.exec(raw)
  if (match === null) {
    // 127.0.0.1 without its own explicit port (or a default port that the
    // parser elided) is a port problem; anything else is not the v1 host.
    return { ok: false, reason: host === '127.0.0.1' && !/:[0-9]+(?=[/?#]|$)/.test(authorityOf(raw)) ? 'no-explicit-port' : 'not-loopback' }
  }
  const port = Number(match[1])
  if (!Number.isInteger(port) || port < 1 || port > 65535 || DEFAULT_PORTS.has(port)) return { ok: false, reason: 'bad-port' }
  if (host !== '127.0.0.1') return { ok: false, reason: 'not-loopback' }
  return { ok: true, url: parsed.href, origin: parsed.origin, port }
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
  return {
    ok: true,
    endpoint: {
      url: checked.url,
      origin: checked.origin,
      port: checked.port,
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
 * Whether two endpoints address the same Viewer process at the same URL.
 * @param a - previous endpoint.
 * @param b - next endpoint.
 * @returns true when no reload is needed.
 */
export function sameViewer(a: ViewerEndpoint | undefined, b: ViewerEndpoint | undefined): boolean {
  if (a === undefined || b === undefined) return a === b
  return a.url === b.url && a.instanceId === b.instanceId && a.pid === b.pid && a.startedAt === b.startedAt
}
