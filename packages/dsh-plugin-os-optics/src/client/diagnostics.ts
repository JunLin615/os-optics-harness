/**
 * The About panel's "Copy diagnostics" text: a plain-text summary of the
 * plugin and the visible Viewer for a support request. Framework-free so it
 * runs under `node --test`.
 *
 * It is built from an allow-list of public fields (never the endpoint's
 * credential), and the finished text is redacted again as a second line of
 * defence: anything that looks like a secret, nonce, token or proof is
 * replaced, and the user's home directory becomes `~`.
 */

/** What the summary may say. Every field is public; paths are redacted on output. */
export interface DiagnosticsInput {
  readonly pluginVersion: string
  readonly generatedAt: string
  readonly hostLocale: string | undefined
  readonly viewerLocale: string
  readonly theme: string
  readonly presentation: string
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

// `/home/<user>`, `/var/home/<user>`, `/Users/<user>`, `/root`, and `C:\Users\<user>` (either slash).
// Only at the start of a path, so `/srv/data/home/x` is left alone.
const POSIX_HOME = /(?<![\w.~/-])(?:\/var)?\/(?:home|Users)\/[^/\s"'`<>,;:()]+|(?<![\w.~/-])\/root(?=[/\s"'`<>,;:()]|$)/g
const WINDOWS_HOME = /(?<![\w.~/\\-])[A-Za-z]:[\\/]+(?:Users|Documents and Settings)[\\/]+[^\\/\s"'`<>,;:()]+/gi
// `secret=…`, `"nonce": "…"`, `token: …`; not when the word is part of a code such as `bad-proof`.
const SECRET_FIELD = /(?<![\w-])((?:secret|nonce|token|proof|password|passwd|credential|authorization|api[_-]?key|access[_-]?key)s?["']?\s*[:=]\s*["']?)([^\s"',;&]+)/gi
const BEARER = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/g
// 43 or more base64url characters: the size of a 32-byte secret, nonce or proof. Instance ids (32 hex) are shorter.
const LONG_TOKEN = /[A-Za-z0-9_-]{43,}/g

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
  return redactHome(text)
    .replace(BEARER, (_match, scheme: string) => `${scheme} ${REDACTED}`)
    .replace(SECRET_FIELD, (_match, key: string) => `${key}${REDACTED}`)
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
