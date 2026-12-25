/**
 * "Test connection" for a model route: the wire contract between the workbench (browser) and the plugin's Host
 * route, and the classification of what went wrong. Framework-free, so it runs under `node --test` and in both
 * bundles.
 *
 * The check runs on the Host, where the route's stored key lives (the browser never holds it), in up to three steps:
 *
 * 1. **route**: the runtime has the provider route registered (it is configured and its adapter accepted it);
 * 2. **listing**: the model is listed. For a route the adapter does not describe itself (a company gateway, Ollama,
 *    vLLM, SGLang) the endpoint's own model listing is asked through the runtime's model discovery, with the stored
 *    key and headers: this checks reachability, TLS and the key over the network. A server without a readable list,
 *    or one that does not list the model (Ollama lists `llama3:latest` for `llama3`), may still serve it: the next
 *    step decides. For a route the adapter ships (DeepSeek, the cloud catalog) the adapter's own catalog answers
 *    without a network call;
 * 3. **completion**: one tiny model request that offers one tool and asks the model to call it. It checks the key,
 *    the model and that the model returns a tool call, which every OS Optics design run needs.
 *
 * Nothing secret crosses back: the answer carries the step results, a failure class, the provider's failure code
 * and HTTP status, the endpoint's origin, and a short redacted detail for support. The model's text is discarded.
 */
import { redactDiagnostics, REDACTED } from './client/diagnostics.ts'

/** The Host route, below the runtime's authenticated `/api` channel (owner principal only). */
export const CONNECTION_TEST_PATH = '/api/os-optics.connection-test'
/** Browser-relative form of {@link CONNECTION_TEST_PATH} (the page's base resolves it, in a browser and in Desktop). */
export const CONNECTION_TEST_ROUTE = CONNECTION_TEST_PATH.slice(1)
export const CONNECTION_TEST_SCHEMA = 'os-optics.connection-test'
/** Name of the one tool the completion step offers. */
export const CHECK_TOOL = 'os_optics_connection_check'

/** Per-step time limit when the request names none (each network step gets its own). */
export const DEFAULT_STEP_TIMEOUT_MS = 30_000
/** The model request may first load a large local model; a server that is not there fails long before. */
export const DEFAULT_COMPLETION_TIMEOUT_MS = 120_000
export const MIN_STEP_TIMEOUT_MS = 500
export const MAX_STEP_TIMEOUT_MS = 120_000
/** Host environment override of the default step limit (diagnostics and tests). */
export const TIMEOUT_ENV = 'OS_OPTICS_CONNECTION_TEST_TIMEOUT_MS'

/**
 * Tokens the first request of a conversation takes before the user has written much: the system prompt, the
 * descriptions of all 37 tools, the workspace instructions and the list of skills. An estimate: the product
 * composition in the Agent's workspace sends 62,500 characters of JSON, and a request of the same kind counted with
 * the tokenizers of Qwen3 and o200k (gpt-oss) had 4.2 characters per token.
 */
export const FIRST_MESSAGE_TOKENS = 15_000
/**
 * The shortest context a conversation can start in: the runtime keeps 4096 tokens of it free on every request
 * (pi-ai), so below this length nothing is left for an answer.
 */
export const MIN_CONTEXT_TOKENS = FIRST_MESSAGE_TOKENS + 4096
/** The context length of the documented local routes (`dsh/examples/providers`), as the hints recommend it. */
export const RECOMMENDED_CONTEXT_TOKENS = 32_768

/** The code of a turn that ended because the model repeated its calls (`weak-model.ts`). */
export const REPEATED_CALLS = 'REPEATED_CALLS'
/** How the failure for a tool call written as text begins (`weak-model.ts`). */
export const CALL_AS_TEXT = 'The model wrote a tool call as text'

/** What went wrong, as the workbench explains it. */
export type FailureClass =
  | 'no-route'
  | 'not-configured'
  | 'missing-key'
  | 'auth'
  | 'unknown-model'
  | 'wrong-address'
  | 'unreachable'
  | 'timeout'
  | 'tls'
  | 'proxy'
  | 'no-tool-calls'
  | 'context'
  | 'cut-off'
  | 'unusable'
  | 'repeats'
  | 'rate-limit'
  | 'server'
  | 'other'

export const FAILURE_CLASSES: readonly FailureClass[] = [
  'no-route', 'not-configured', 'missing-key', 'auth', 'unknown-model', 'wrong-address', 'unreachable', 'timeout', 'tls',
  'proxy', 'no-tool-calls', 'context', 'cut-off', 'unusable', 'repeats',
  'rate-limit', 'server', 'other',
]

export type StepId = 'route' | 'listing' | 'completion'
/**
 * `catalog`: the adapter's own catalog answered (no network); `skipped`: the server offers no readable list;
 * `unlisted`: it lists models, but not this one.
 */
export type StepStatus = 'pass' | 'fail' | 'catalog' | 'skipped' | 'unlisted'

export interface StepResult {
  readonly id: StepId
  readonly status: StepStatus
  readonly ms?: number
}

export interface ConnectionTestRequest {
  readonly provider?: string
  readonly model?: string
  readonly timeoutMs?: number
}

export interface ConnectionFailure {
  readonly class: FailureClass
  /** The runtime's failure code (`AUTH`, `HTTP_404`, `DISCOVERY_FAILED`, ...) or the network error code. */
  readonly code?: string
  readonly status?: number
  /** Short, redacted text for support; never shown as the main message. */
  readonly detail?: string
}

/** How many tokens the model takes in and gives out together, as far as the check could learn it. */
export interface ModelContext {
  /** What the model really has: the smaller of the provider card's number and the server's own. */
  readonly tokens: number
  /** The provider card's number, when the server runs the model with less. */
  readonly declared?: number
}

export interface ConnectionTestResult {
  readonly schema: typeof CONNECTION_TEST_SCHEMA
  readonly v: 1
  readonly ok: boolean
  readonly provider?: string
  readonly model?: string
  /** Scheme, host and port of the endpoint, when the route names one. */
  readonly endpoint?: string
  readonly steps: readonly StepResult[]
  readonly failure?: ConnectionFailure
  readonly context?: ModelContext
  readonly ms: number
}

/**
 * Validate the request body the browser sent.
 * @param body - the parsed JSON body.
 * @returns the request, or a reason it was refused.
 */
export function parseRequest(body: unknown): { ok: true; request: ConnectionTestRequest } | { ok: false; reason: string } {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return { ok: false, reason: 'body must be an object' }
  const { provider, model, timeoutMs, ...rest } = body as Record<string, unknown>
  if (Object.keys(rest).length > 0) return { ok: false, reason: `unknown field ${Object.keys(rest)[0]}` }
  const id = (value: unknown): boolean => value === undefined || (typeof value === 'string' && value.length > 0 && value.length <= 200)
  if (!id(provider)) return { ok: false, reason: 'provider must be a short string' }
  if (!id(model)) return { ok: false, reason: 'model must be a short string' }
  if (timeoutMs !== undefined && (typeof timeoutMs !== 'number' || !Number.isFinite(timeoutMs))) return { ok: false, reason: 'timeoutMs must be a number' }
  return {
    ok: true,
    request: {
      ...(provider === undefined ? {} : { provider: provider as string }),
      ...(model === undefined ? {} : { model: model as string }),
      ...(timeoutMs === undefined ? {} : { timeoutMs: timeoutMs as number }),
    },
  }
}

/**
 * The time limit of one network step.
 * @param requested - the request's `timeoutMs`, if any.
 * @param env - the Host environment (for {@link TIMEOUT_ENV}).
 * @param standard - the step's own limit when neither names one.
 * @returns milliseconds, clamped to the allowed range.
 */
export function stepTimeout(
  requested: number | undefined, env: Readonly<Record<string, string | undefined>> = {}, standard = DEFAULT_STEP_TIMEOUT_MS,
): number {
  const fromEnv = Number(env[TIMEOUT_ENV])
  const base = requested ?? (Number.isFinite(fromEnv) && fromEnv > 0 ? fromEnv : standard)
  return Math.min(MAX_STEP_TIMEOUT_MS, Math.max(MIN_STEP_TIMEOUT_MS, Math.round(base)))
}

// Network error codes Node (undici) and the OS report when nothing answers at the address.
const UNREACHABLE_CODES = new Set([
  'ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH', 'EHOSTDOWN', 'ECONNRESET', 'EPIPE',
  'UND_ERR_SOCKET', 'UND_ERR_CONNECT_TIMEOUT', 'ENETDOWN', 'EADDRNOTAVAIL',
])
const TLS_TEXT = /\b(?:certificate|cert_|self[- ]signed|unable to verify|unable_to_get_issuer|ssl|tls|handshake|depth_zero|err_tls|altname)\b/i
const PROXY_TEXT = /\bproxy\b|\b407\b/i
const UNREACHABLE_TEXT = /\b(?:could not reach|fetch failed|connection error|connect econnrefused|econnrefused|enotfound|getaddrinfo|network ?error|socket hang up|ehostunreach|enetunreach|other side closed)\b/i
const TIMEOUT_TEXT = /\b(?:timed? ?out|timeout|etimedout|und_err_headers_timeout|und_err_body_timeout)\b/i
const RATE_TEXT = /\b(?:rate.?limit|too many requests|quota|429)\b/i
const AUTH_TEXT = /\b(?:401|403|unauthori[sz]ed|forbidden|invalid[ _-]?api[ _-]?key|incorrect api key|authentication|check the api key)\b/i
const MODEL_TEXT = /\b(?:model[ _-]?not[ _-]?found|does not exist|unknown model|no such model|not a valid model|invalid model)\b/i
// An error to a request that offers a tool, about tool support: Ollama's "... does not support tools", vLLM's
// '"auto" tool choice requires ... --tool-call-parser', OpenRouter's "No endpoints found that support tool use".
const NO_TOOLS_TEXT = /support\w*.{0,40}(?<![a-z])(?:tool|function[ _-]?call)|(?<![a-z])(?:tool|function[ _-]?call).{0,60}(?:support|parser)/i
// The runtime's model discovery got an answer that is no model list: a web page, or another service.
const NOT_A_LIST_TEXT = /did not answer with JSON|model listing has (?:neither|no) /i
// The connection was made and the answer stopped before its end: the server went away, or never spoke the protocol.
const CUT_OFF_TEXT = /ended without finish_reason|\bpremature close\b|^terminated\b/i
const MISSING_KEY_TEXT = /\b(?:no api key|missing[ _-]?credential|api key is required|not configured)\b/i

/** One failure as the runtime or the network reported it. */
export interface RawFailure {
  readonly code?: string | undefined
  readonly status?: number | undefined
  readonly message?: string | undefined
  /** Codes and messages of the `cause` chain (network errors live there). */
  readonly causes?: readonly { readonly code?: string | undefined; readonly message?: string | undefined }[]
}

/**
 * Collect a thrown value's code, status, message and cause chain.
 * @param error - anything thrown.
 * @returns the facts {@link classifyFailure} reads.
 */
export function rawFailureOf(error: unknown): RawFailure {
  const pick = (value: unknown): { code?: string; message?: string; status?: number } => {
    if (typeof value !== 'object' || value === null) return { message: String(value) }
    const v = value as { code?: unknown; message?: unknown; status?: unknown; failure?: { code?: unknown; status?: unknown; message?: unknown } }
    const code = typeof v.failure?.code === 'string' ? v.failure.code : typeof v.code === 'string' ? v.code : undefined
    const status = typeof v.failure?.status === 'number' ? v.failure.status : typeof v.status === 'number' ? v.status : undefined
    const message = typeof v.failure?.message === 'string' ? v.failure.message : typeof v.message === 'string' ? v.message : undefined
    return { ...(code === undefined ? {} : { code }), ...(message === undefined ? {} : { message }), ...(status === undefined ? {} : { status }) }
  }
  const top = pick(error)
  const causes: { code?: string; message?: string }[] = []
  let cause = (error as { cause?: unknown } | null | undefined)?.cause
  for (let depth = 0; cause !== undefined && cause !== null && depth < 6; depth++) {
    const c = pick(cause)
    causes.push({ ...(c.code === undefined ? {} : { code: c.code }), ...(c.message === undefined ? {} : { message: c.message }) })
    // AggregateError (happy eyeballs) keeps the real errors in `errors`.
    const errors = (cause as { errors?: unknown }).errors
    if (Array.isArray(errors)) {
      for (const inner of errors.slice(0, 4)) {
        const e = pick(inner)
        causes.push({ ...(e.code === undefined ? {} : { code: e.code }), ...(e.message === undefined ? {} : { message: e.message }) })
      }
    }
    cause = (cause as { cause?: unknown }).cause
  }
  return { ...top, ...(causes.length > 0 ? { causes } : {}) }
}

/** What the Host knows about the network path to the endpoint, for telling a proxy failure apart. */
export interface NetworkContext {
  /** The endpoint's host name, when known. */
  readonly host?: string | undefined
  /** Whether the endpoint is an `http:` one (then `HTTPS_PROXY` does not apply); undefined when not known. */
  readonly plain?: boolean | undefined
  /** The Host process environment (proxy variables). */
  readonly env?: Readonly<Record<string, string | undefined>>
}

const LOOPBACK = /^(?:localhost|127(?:\.\d{1,3}){3}|0\.0\.0\.0|::1)$/

/**
 * Whether requests to `host` go through a proxy the environment names. As the runtime routes them: this computer's
 * own addresses never do, `NO_PROXY` exempts others, and the proxy variable depends on the endpoint's scheme.
 * @param host - endpoint host name or address.
 * @param env - process environment.
 * @param plain - whether the endpoint is an `http:` one.
 * @returns the proxy decision.
 */
export function proxied(host: string | undefined, env: Readonly<Record<string, string | undefined>> = {}, plain?: boolean): boolean {
  const named = (name: string): string | undefined => [env[name], env[name.toUpperCase()]].find(v => v !== undefined && v.trim() !== '')
  const http = named('http_proxy')
  const proxy = plain === true ? http ?? named('all_proxy') : named('https_proxy') ?? named('all_proxy') ?? http
  if (proxy === undefined) return false
  if (host === undefined) return true
  const bare = host.replace(/^\[|\]$/g, '').toLowerCase()
  if (LOOPBACK.test(bare)) return false
  const exempt = (named('no_proxy') ?? '').split(',').map(s => s.trim().toLowerCase()).filter(s => s !== '')
  // An entry may carry a port (`host:8080`, `[::1]:8080`); a bare IPv6 address has more than one colon.
  const hostOf = (entry: string): string => (entry.startsWith('[')
    ? entry.slice(1, entry.indexOf(']') < 0 ? undefined : entry.indexOf(']'))
    : entry.split(':').length === 2 ? entry.replace(/:\d+$/, '') : entry)
  return !exempt.some((raw) => {
    const entry = hostOf(raw)
    return entry === '*' || entry === bare || (entry.startsWith('.') ? bare.endsWith(entry) : bare.endsWith(`.${entry}`))
  })
}

/**
 * Classify one failure. Codes decide first, then HTTP status, then the network error codes of the cause chain,
 * then the message text.
 * @param raw - the failure facts.
 * @param network - the endpoint host and environment.
 * @returns the class the workbench explains.
 */
export function classifyFailure(raw: RawFailure, network: NetworkContext = {}): FailureClass {
  const code = (raw.code ?? '').toUpperCase()
  // The runtime's model discovery reports the HTTP status only in its words ("<url> answered 401").
  const named = /^HTTP_(\d{3})$/.exec(code) ?? (code === 'DISCOVERY_FAILED' ? /\banswered (\d{3})\b/.exec(raw.message ?? '') : null)
  // A failed turn keeps the code and the message only; the message then starts with the status ("404 404 page not found").
  const leading = raw.status === undefined && named === null ? /^\s*([45]\d\d)(?=[\s:]|$)/.exec(raw.message ?? '') : null
  const status = raw.status ?? (named === null ? (leading === null ? undefined : Number(leading[1])) : Number(named[1]))
  const causeCodes = (raw.causes ?? []).map(c => (c.code ?? '').toUpperCase())
  const text = [raw.message ?? '', ...(raw.causes ?? []).map(c => `${c.code ?? ''} ${c.message ?? ''}`)].join(' \n ')
    // An address is no reason: a gateway called `llm-proxy` that refuses a key has no proxy problem.
    .replace(/\bhttps?:\/\/[^\s"'<>]+/gi, '')

  if (code === 'MISSING_CREDENTIAL' || code === 'NO_CREDENTIAL_STORE') return 'missing-key'
  if (code === 'AUTH' || code === 'INVALID_CREDENTIAL' || code === 'ACCOUNT_TOKEN_INVALID' || code === 'ACCOUNT_SIGN_IN_REQUIRED') return 'auth'
  if (code === 'UNKNOWN_MODEL' || code === 'MODEL_UNSUPPORTED') return 'unknown-model'
  if (code === 'CONTEXT_WINDOW_EXCEEDED') return 'context'
  if (code === 'NO_ADAPTER') return 'not-configured'
  if (code === REPEATED_CALLS) return 'repeats'
  if (code === 'INVALID_TOOL_ARGUMENTS' || code === 'EMPTY_RESPONSE') return raw.message?.startsWith(CALL_AS_TEXT) === true ? 'no-tool-calls' : 'unusable'
  if (code === 'RATE_LIMIT' || code === 'QUOTA' || code === 'ACCOUNT_QUOTA') return 'rate-limit'
  if (code === 'TIMEOUT' || code === 'ABORTED') return 'timeout'
  if (status === 407) return 'proxy'
  if (status === 401 || status === 403) return 'auth'
  if (status !== undefined && NO_TOOLS_TEXT.test(text)) return 'no-tool-calls'
  // The server's words tell a model it does not have from an address it does not serve ("404 page not found").
  if (status === 404) return /\bmodels?\b/i.test(text) ? 'unknown-model' : 'wrong-address'
  if (status === 405 || (code === 'DISCOVERY_FAILED' && NOT_A_LIST_TEXT.test(text))) return 'wrong-address'
  if (status === 408 || status === 504) return 'timeout'
  if (status === 429 || status === 402) return 'rate-limit'
  if (causeCodes.some(c => c.startsWith('ERR_TLS') || c.includes('CERT') || c.startsWith('ERR_SSL') || c === 'DEPTH_ZERO_SELF_SIGNED_CERT')) return 'tls'
  if (causeCodes.some(c => c === 'ETIMEDOUT' || c === 'UND_ERR_HEADERS_TIMEOUT' || c === 'UND_ERR_BODY_TIMEOUT' || c === 'ABORT_ERR' || c === 'TIMEOUT_ERR')) return 'timeout'
  if (causeCodes.some(c => UNREACHABLE_CODES.has(c))) return proxied(network.host, network.env, network.plain) ? 'proxy' : 'unreachable'
  if (code === 'PI_AI_ERROR' && MISSING_KEY_TEXT.test(text)) return 'missing-key'
  if (TLS_TEXT.test(text)) return 'tls'
  if (PROXY_TEXT.test(text)) return 'proxy'
  if (TIMEOUT_TEXT.test(text)) return 'timeout'
  if (RATE_TEXT.test(text)) return 'rate-limit'
  if (AUTH_TEXT.test(text)) return 'auth'
  if (MODEL_TEXT.test(text)) return 'unknown-model'
  if (code === 'STREAM_CLOSED' || CUT_OFF_TEXT.test(text)) return 'cut-off'
  if (UNREACHABLE_TEXT.test(text) || code === 'TRANSPORT') return proxied(network.host, network.env, network.plain) ? 'proxy' : 'unreachable'
  if (MISSING_KEY_TEXT.test(text)) return 'missing-key'
  if (code === 'SERVER' || (status !== undefined && status >= 500)) return 'server'
  return 'other'
}

// API keys of the common providers that are shorter than the generic long-token rule (`sk-...`, `gsk_...`).
const KEY_LIKE = /\b(?:sk|pk|rk|ak|gsk|xai|key)[-_][A-Za-z0-9_-]{8,}/gi

/**
 * Support text for one failure: its message and the cause chain, redacted (no key, token, query value or home
 * folder) and cut short.
 * @param raw - the failure facts.
 * @param secrets - literal values that must never appear (for example a key the check had in hand).
 * @param limit - longest text.
 * @returns at most `limit` characters.
 */
export function failureDetail(raw: RawFailure, secrets: readonly string[] = [], limit = 300): string {
  let text = [raw.message ?? '', ...(raw.causes ?? []).map(c => [c.code, c.message].filter(Boolean).join(': '))]
    .filter(part => part !== '')
    .join(' <- ')
  for (const secret of secrets) if (secret.length >= 4) text = text.split(secret).join(REDACTED)
  text = redactDiagnostics(text.replace(KEY_LIKE, REDACTED)).replace(/\s+/g, ' ').trim()
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text
}

/**
 * The scheme, host and port of an endpoint URL (no path, query, user or fragment).
 * @param baseURL - the route's endpoint, if known.
 * @returns the origin, or undefined when it does not parse.
 */
export function endpointOrigin(baseURL: string | undefined): string | undefined {
  if (baseURL === undefined || baseURL === '') return undefined
  try {
    const url = new URL(baseURL)
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.origin : undefined
  } catch {
    return undefined
  }
}

/**
 * Check a Host answer before the workbench shows it.
 * @param value - parsed JSON.
 * @returns the result, or undefined when it is not one.
 */
export function parseResult(value: unknown): ConnectionTestResult | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const v = value as Partial<ConnectionTestResult>
  if (v.schema !== CONNECTION_TEST_SCHEMA || v.v !== 1 || typeof v.ok !== 'boolean' || !Array.isArray(v.steps)) return undefined
  if (v.failure !== undefined && !FAILURE_CLASSES.includes(v.failure.class)) return undefined
  return v as ConnectionTestResult
}
