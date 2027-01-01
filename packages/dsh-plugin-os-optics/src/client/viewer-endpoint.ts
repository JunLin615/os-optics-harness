/**
 * Viewer endpoint file reader: validates the `.os-optics/run/viewer.json`
 * descriptor published by `os-optics-kit view --embed` (os-optics-kit#143)
 * before the workbench probes or frames anything. Framework-free so it runs
 * under `node --test`.
 *
 * v1 endpoint contract: the embedded Viewer binds the literal `127.0.0.1` on
 * an OS-assigned port and publishes `http://127.0.0.1:<port>/`. `localhost`
 * (which a browser resolves to `::1` and/or `127.0.0.1`), `[::1]` and every
 * other host are refused here.
 *
 * A Kit descriptor (`schema: "os-optics-kit.viewer-endpoint"`, `schema_version: 1`)
 * must be exactly canonical: `url` is `http://127.0.0.1:<port>/` and its
 * `origin`, `host` and `port` members agree with it. A descriptor without
 * `schema` is the test-fixture form: the same authority rules, but a path or
 * query after it is tolerated (the boundary tests point it at redirecting and
 * self-navigating fixture pages). Either form must carry `instance_id` and the
 * per-instance `secret`, and either gets the same identity handshake
 * (viewer-auth.ts) before its frame is revealed. `instance_id` alone is a
 * public correlation marker, not proof of identity.
 */

import { ViewerCredential } from './viewer-auth.ts'

/** Workspace-relative path of the endpoint file the Viewer publishes. */
export const VIEWER_ENDPOINT_PATH = '.os-optics/run/viewer.json'

/**
 * A workspace-relative path under an absolute root, in the root's own spelling (POSIX or Windows).
 * The workspace-files Remote takes absolute paths only since DSH 0.4.0 (`WorkspaceLocation`); observed on
 * @deepseek-ai/dsh 0.4.0-rc.2. Without a known root the relative path is returned unchanged, and the Remote refuses it.
 * @param root - an absolute directory, POSIX or Windows spelling.
 * @param relative - a `/`-separated path under it.
 */
export function workspaceFilePath(root: string | undefined, relative: string): string {
  if (root === undefined || root === '') return relative
  const windows = /^[A-Za-z]:[\\/]|^\\\\/.test(root) || (root.includes('\\') && !root.includes('/'))
  const sep = windows ? '\\' : '/'
  // Trailing separators go; a filesystem root (`/`, `C:\`) gets its separator back below.
  const base = root.replace(/[\\/]+$/, '')
  return `${base}${sep}${relative.split('/').join(sep)}`
}

/**
 * Path the workbench reads a Session's endpoint file from: the file under the
 * Session's workspace registration root (the Session list's `cwd`), as an
 * absolute path, so every branch Session of one workspace shares that
 * workspace's Viewer (and gets its branch context through the bridge).
 *
 * A relative path used to resolve against the Session's sandbox workspace root (a worktree Session's worktree, where
 * no Viewer publishes; observed on @deepseek-ai/dsh 0.3.0-rc.2, `multi-session.spec.ts`), and the Remote takes
 * absolute paths only since 0.4.0. Without a known workspace root the relative path is returned and the read fails.
 * @param workspaceRoot - the Session's workspace registration root, POSIX or Windows spelling.
 * @returns an absolute path in the root's own spelling, or the workspace-relative path.
 */
export function viewerEndpointPath(workspaceRoot: string | undefined): string {
  return workspaceFilePath(workspaceRoot, VIEWER_ENDPOINT_PATH)
}

/** Largest endpoint file the workbench reads (the real file is about a kilobyte). */
export const VIEWER_ENDPOINT_MAX_BYTES = 16 * 1024

/** The Kit's descriptor schema (os-optics-kit `viewer/endpoint.py`). */
export const VIEWER_ENDPOINT_SCHEMA = 'os-optics-kit.viewer-endpoint'
export const VIEWER_ENDPOINT_SCHEMA_VERSION = 1

/** Instance ids the workbench accepts (the Kit draws 32 hex digits). */
const INSTANCE_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/

/**
 * Whether a string is an instance id the workbench accepts.
 * @param value - candidate.
 * @returns true for 1-128 characters of `[A-Za-z0-9._:-]`, starting alphanumeric.
 */
export function validInstanceId(value: unknown): value is string {
  return typeof value === 'string' && INSTANCE_ID.test(value)
}

/** Validated Viewer endpoint. Unknown fields in the file are ignored. */
export interface ViewerEndpoint {
  /** `kit-v1`: a canonical Kit descriptor; `fixture`: the schema-less test form. */
  readonly form: 'kit-v1' | 'fixture'
  /** Exact URL the iframe loads. */
  readonly url: string
  /** Serialized origin every message must match, e.g. `http://127.0.0.1:43123`. */
  readonly origin: string
  /** Explicit TCP port (the one the OS assigned to the Viewer). */
  readonly port: number
  /**
   * Viewer process instance; a change means the Viewer restarted. A public
   * correlation marker: the handshake proves it with `credential`.
   */
  readonly instanceId: string
  /**
   * The per-instance secret, opaque: it verifies proofs and never serializes.
   * Strip it (`publicEndpoint`) before an endpoint leaves the pool.
   */
  readonly credential: ViewerCredential
  readonly pid: number | undefined
  readonly kitVersion: string | undefined
  readonly channel: string | undefined
  readonly treeRoot: string | undefined
  readonly startedAt: string | undefined
  /** The workspace the Viewer serves, as the descriptor names it. */
  readonly workspace: string | undefined
}

/** An endpoint without its credential: what the programmatic API and the DOM may show. */
export type PublicViewerEndpoint = Omit<ViewerEndpoint, 'credential'>

/**
 * Copy an endpoint without its credential.
 * @param endpoint - validated endpoint.
 * @returns the same fields minus `credential`.
 */
export function publicEndpoint(endpoint: ViewerEndpoint): PublicViewerEndpoint {
  const { credential: _credential, ...rest } = endpoint
  return rest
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
  /** A `schema` other than the Kit's viewer-endpoint v1. */
  | 'unsupported-schema'
  /** A Kit descriptor whose `url` is not exactly `http://127.0.0.1:<port>/`, or whose `origin`, `host` or `port` disagree with it. */
  | 'not-canonical'
  /** No usable `instance_id`. */
  | 'missing-instance'
  /** No `secret`: the Viewer's identity could never be verified. */
  | 'no-secret'
  /** A `secret` that is not canonical unpadded base64url of at least 32 bytes. */
  | 'bad-secret'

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

function optionalString(value: unknown, max = 512): string | undefined {
  return typeof value === 'string' && value.length <= max ? value : undefined
}

function embedDisabled(embed: unknown): boolean {
  if (embed === false) return true
  return embed !== null && typeof embed === 'object' && (embed as Record<string, unknown>).enabled === false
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
  if (embedDisabled(record.embed)) return { ok: false, reason: 'not-embeddable' }
  const checked = checkViewerUrl(record.url)
  if (!checked.ok) return { ok: false, reason: checked.reason, detail: record.url.slice(0, 200) }
  let form: ViewerEndpoint['form'] = 'fixture'
  if (record.schema !== undefined || record.schema_version !== undefined) {
    if (record.schema !== VIEWER_ENDPOINT_SCHEMA || record.schema_version !== VIEWER_ENDPOINT_SCHEMA_VERSION) {
      return { ok: false, reason: 'unsupported-schema', detail: String(record.schema).slice(0, 80) }
    }
    form = 'kit-v1'
    // The Kit publishes exactly http://127.0.0.1:<port>/ (endpoint.py canonical_port).
    if (record.url !== `${checked.origin}/`) return { ok: false, reason: 'not-canonical', detail: record.url.slice(0, 200) }
  }
  // Whatever the form, members that restate the address must agree with the URL.
  if ((form === 'kit-v1' || record.origin !== undefined) && record.origin !== checked.origin) {
    return { ok: false, reason: 'not-canonical', detail: `origin ${String(record.origin).slice(0, 80)}` }
  }
  if ((form === 'kit-v1' || record.port !== undefined) && record.port !== checked.port) {
    return { ok: false, reason: 'not-canonical', detail: `port ${String(record.port).slice(0, 20)}` }
  }
  if ((form === 'kit-v1' || record.host !== undefined) && record.host !== '127.0.0.1') {
    return { ok: false, reason: 'not-canonical', detail: `host ${String(record.host).slice(0, 80)}` }
  }
  const instanceId = record.instance_id
  if (!validInstanceId(instanceId)) return { ok: false, reason: 'missing-instance' }
  const secret = ViewerCredential.fromDescriptor(record.secret)
  if (!secret.ok) return { ok: false, reason: secret.reason }
  const pid = typeof record.pid === 'number' && Number.isInteger(record.pid) ? record.pid : undefined
  return {
    ok: true,
    endpoint: {
      form,
      url: checked.url,
      origin: checked.origin,
      port: checked.port,
      instanceId,
      credential: secret.credential,
      pid,
      kitVersion: optionalString(record.kit_version),
      channel: optionalString(record.channel, 4096),
      treeRoot: optionalString(record.tree_root, 4096),
      startedAt: optionalString(record.started_at),
      workspace: optionalString(record.workspace, 4096),
    },
  }
}

/**
 * Whether two endpoints address the same Viewer process at the same URL with the same secret.
 * @param a - previous endpoint.
 * @param b - next endpoint.
 * @returns true when no reload is needed.
 */
export function sameViewer(a: ViewerEndpoint | undefined, b: ViewerEndpoint | undefined): boolean {
  if (a === undefined || b === undefined) return a === b
  return a.url === b.url && a.instanceId === b.instanceId && a.pid === b.pid && a.startedAt === b.startedAt
    && a.credential.equals(b.credential)
}
