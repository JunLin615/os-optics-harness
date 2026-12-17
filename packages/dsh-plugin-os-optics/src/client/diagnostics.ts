/**
 * The About panel's "Copy diagnostics" text: a plain-text summary of the
 * plugin and the visible Viewer for a support request. Framework-free so it
 * runs under `node --test`.
 *
 * It is built from an allow-list of public fields (never the endpoint's
 * credential), and the finished text is redacted again as a second line of
 * defence: anything that looks like a secret, nonce, token or proof is
 * replaced, URLs lose their userinfo, query values and fragment, and the
 * user's home directory becomes `~`.
 */

/** What the summary may say. Every field is public; paths are redacted on output. */
export interface DiagnosticsInput {
  readonly pluginVersion: string
  readonly generatedAt: string
  readonly hostLocale: string | undefined
  readonly viewerLocale: string
  readonly theme: string
  readonly presentation: string
  /** The workbench view: `presentation` (Command Center), `workspace` (Engineering View) or `chat` (Chat Only). */
  readonly view: string
  /** What the main cell shows: `workbench` (the Conversation seat) or the key of a global page such as `plugins`. */
  readonly panel?: string | undefined
  readonly layoutPinned: boolean
  readonly runStatus: string
  readonly workspacePath?: string | undefined
  readonly workingDirectory?: string | undefined
  readonly branch?: string | undefined
  readonly viewer: {
    readonly state: string
    readonly refusal?: string | undefined
    readonly refusalDetail?: string | undefined
    readonly origin?: string | undefined
    readonly instanceId?: string | undefined
    readonly verifiedInstanceId?: string | undefined
    readonly authenticated: boolean
    readonly kitVersion?: string | undefined
    readonly page?: string | undefined
    readonly startedAt?: string | undefined
    readonly poolSize: number
    readonly capacity: number
    readonly lastRead?: string | undefined
    readonly rejected: Readonly<Record<string, number | undefined>>
  }
  readonly userAgent?: string | undefined
}

/** What a redacted value is replaced with. */
export const REDACTED = '[redacted]'

// `/home/<user>`, `/var/home/<user>`, `/Users/<user>`, WSL's `/mnt/<drive>/Users/<user>`, `/root`,
// and `C:\Users\<user>` (either slash). Only at the start of a path, so `/srv/data/home/x` is left alone.
const POSIX_HOME = /(?<![\w.~/-])(?:\/var|\/mnt\/[A-Za-z])?\/(?:home|Users)\/[^/\s"'`<>,;:()]+|(?<![\w.~/-])\/root(?=[/\s"'`<>,;:()]|$)/g
const WINDOWS_HOME = /(?<![\w.~/\\-])[A-Za-z]:[\\/]+(?:Users|Documents and Settings)[\\/]+[^\\/\s"'`<>,;:()]+/gi
// `secret=…`, `"nonce": "…"`, `token: …`, and the same words at the end of a longer key such as
// `access_token=`, `client_secret=` or `X-Auth-Token:`. Only a key followed by `:` or `=` counts, so a
// code such as `bad-proof` stays; `bad-proof=2` (a hyphenated code with a small count) is kept by `secretField`.
const SECRET_FIELD = /(?<![A-Za-z0-9])((?:secret|nonce|token|proof|password|passwd|credential|authorization|api[_-]?key|access[_-]?key)s?["']?\s*[:=]\s*["']?)([^\s"',;&]+)/gi
const BEARER = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/g
// 43 or more base64url characters: the size of a 32-byte secret, nonce or proof. Instance ids (32 hex) are shorter.
const LONG_TOKEN = /[A-Za-z0-9_-]{43,}/g
// An absolute URL with an authority, up to the next whitespace, quote or angle bracket.
const URL_WITH_AUTHORITY = /\b([A-Za-z][A-Za-z0-9+.-]*:\/\/)([^\s"'`<>]*)/g

/**
 * Redact the parts of one URL that can carry a credential: the userinfo (`user:pass@`, `user@`), every
 * query value and the fragment. The scheme, host, port and path stay, as do query keys.
 * @param scheme - `http://` and the like.
 * @param rest - everything after the `//`.
 * @returns the redacted URL.
 */
function redactUrl(scheme: string, rest: string): string {
  const authorityEnd = rest.search(/[/?#]/)
  let authority = authorityEnd === -1 ? rest : rest.slice(0, authorityEnd)
  let tail = authorityEnd === -1 ? '' : rest.slice(authorityEnd)
  const at = authority.lastIndexOf('@')
  if (at !== -1) {
    authority = `${REDACTED}@${authority.slice(at + 1)}`
  } else if (authorityEnd === -1 && /^[^:[\]]*:(?!\d*$)/.test(authority)) {
    // Cut off before its `@` (details are truncated): `alice:hunter2` is not a host and port.
    authority = REDACTED
  }
  const hash = tail.indexOf('#')
  const fragment = hash === -1 ? '' : `#${REDACTED}`
  if (hash !== -1) tail = tail.slice(0, hash)
  const question = tail.indexOf('?')
  if (question !== -1) {
    const query = tail.slice(question + 1)
    const redacted = query === '' ? '' : query.split('&').map(part => {
      if (part === '') return part
      const eq = part.indexOf('=')
      return eq === -1 ? REDACTED : `${part.slice(0, eq)}=${REDACTED}`
    }).join('&')
    tail = `${tail.slice(0, question)}?${redacted}`
  }
  return `${scheme}${authority}${tail}${fragment}`
}

/** The SECRET_FIELD replacement; keeps a hyphenated code with a small count, such as `bad-proof=2`. */
function secretField(match: string, key: string, value: string, offset: number, whole: string): string {
  if (whole[offset - 1] === '-' && /^\d{1,5}$/.test(value)) return match
  return `${key}${REDACTED}`
}

/**
 * Replace the user's home directory with `~`.
 * @param text - any text.
 * @returns the text with home-directory prefixes replaced.
 */
export function redactHome(text: string): string {
  return text.replace(WINDOWS_HOME, '~').replace(POSIX_HOME, '~')
}

/**
 * Replace anything that looks like a credential, and the home directory.
 * @param text - any text.
 * @returns the redacted text.
 */
export function redactDiagnostics(text: string): string {
  return redactHome(text.replace(URL_WITH_AUTHORITY, (_match, scheme: string, rest: string) => redactUrl(scheme, rest)))
    .replace(BEARER, (_match, scheme: string) => `${scheme} ${REDACTED}`)
    .replace(SECRET_FIELD, secretField)
    .replace(LONG_TOKEN, REDACTED)
}

/**
 * The plain-text diagnostics summary.
 * @param input - public facts about the plugin and the visible Viewer.
 * @returns one `label: value` line each, redacted.
 */
export function diagnosticsText(input: DiagnosticsInput): string {
  const v = input.viewer
  const rejected = Object.entries(v.rejected)
    .filter((entry): entry is [string, number] => typeof entry[1] === 'number' && entry[1] > 0)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([reason, count]) => `${reason}=${count}`)
    .join(', ')
  const lines: [string, string | undefined][] = [
    ['OS Optics workbench plugin', input.pluginVersion],
    ['Generated', input.generatedAt],
    ['Host locale', input.hostLocale],
    ['Viewer locale', input.viewerLocale],
    ['Theme', input.theme],
    ['Presentation', `${input.presentation}${input.layoutPinned ? ' (pinned)' : ''}`],
    ['View', input.view],
    ['Panel', input.panel],
    ['Run status', input.runStatus],
    ['Workspace', input.workspacePath],
    ['Working directory', input.workingDirectory],
    ['Branch', input.branch],
    ['Viewer state', v.state],
    ['Refusal', v.refusal],
    ['Refusal detail', v.refusalDetail],
    ['Viewer origin', v.origin],
    ['Viewer instance', v.instanceId],
    ['Verified instance', v.verifiedInstanceId],
    ['Authenticated', v.authenticated ? 'yes' : 'no'],
    ['Kit version', v.kitVersion],
    ['Viewer page', v.page],
    ['Viewer started', v.startedAt],
    ['Pool', `${v.poolSize}/${v.capacity}`],
    ['Last endpoint read', v.lastRead],
    ['Rejected messages', rejected === '' ? undefined : rejected],
    ['User agent', input.userAgent],
  ]
  const text = lines
    .filter((line): line is [string, string] => line[1] !== undefined && line[1] !== '')
    .map(([label, value]) => `${label}: ${value.replace(/[\r\n]+/g, ' ')}`)
    .join('\n')
  return `${redactDiagnostics(text)}\n`
}
