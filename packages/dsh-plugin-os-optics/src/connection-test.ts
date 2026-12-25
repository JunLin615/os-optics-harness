/**
 * Host half of "Test connection" (see `connection-check.ts` for the contract and the failure classes).
 *
 * The plugin registers one exact Fetch route on the runtime's authenticated `/api` channel
 * (`ctx.connection.fetch.register`, the extension point the runtime's own feature routes use). Only the owner reaches
 * it, through the same trust and authentication fence as every Remote call, in a browser and in Desktop alike. The
 * check reads the route's settings to find its endpoint, asks the runtime's model discovery and makes one tiny model
 * request with the stored credential; the browser never sees the key.
 */
import {
  CHECK_TOOL, CONNECTION_TEST_PATH, CONNECTION_TEST_SCHEMA, DEFAULT_COMPLETION_TIMEOUT_MS, classifyFailure, endpointOrigin, failureDetail, parseRequest,
  MIN_CONTEXT_TOKENS, rawFailureOf, stepTimeout, type ConnectionFailure, type ConnectionTestRequest, type ConnectionTestResult,
  type FailureClass, type ModelContext, type RawFailure, type StepResult,
} from './connection-check.ts'
import { servedContext } from './server-context.ts'

/** The parts of the runtime's `ctx.llm` the check uses. */
export interface LlmFace {
  listProviders(): readonly { id: string; name: string }[]
  listConfigurableProviders(): readonly {
    provider: string
    settingsNs: string
    settingsPath: readonly string[]
    declared?: boolean
    defaultBaseURL?: string
  }[]
  listModels(provider: string): Promise<readonly { id: string }[]>
  discoverModels(settingsNs: string, request: { provider?: string; baseURL?: string; api?: string }, signal?: AbortSignal):
    Promise<readonly { id: string; contextWindow?: number }[]>
  /** The model as the runtime uses it: its context length is the provider card's, or the adapter's own number. */
  resolveModelInfo?(provider: string, model: string): Promise<{ context?: { contextWindow?: number } | undefined }>
  stream(options: {
    provider: string
    model: string
    system?: string
    messages: { role: 'user'; content: { type: 'text'; text: string }[] }[]
    tools?: { name: string; description: string; parameters: Record<string, unknown> }[]
    maxTokens?: number
    signal?: AbortSignal
  }): AsyncIterable<StreamChunkFace>
}

/** The stream chunks the check reads (a subset of the runtime's `StreamChunk`). */
export type StreamChunkFace =
  | { type: 'tool-call-delta'; name?: string }
  | { type: 'block-end'; block: { type: string; name?: string } }
  | { type: 'finish'; reason: { kind: string; failure?: { code: string; message: string; status?: number } } }
  | { type: string }

/** The part of the runtime's Host settings service the check reads (redacted values; keys live in credentials). */
export interface SettingsFace {
  describe(): readonly { ns: string; value: unknown }[]
}

export interface ConnectionTestDeps {
  readonly llm: LlmFace
  readonly settings?: SettingsFace | undefined
  readonly env?: Readonly<Record<string, string | undefined>>
  readonly now?: () => number
  /** Asks a local server for the context length it runs the model with. */
  readonly servedContext?: (baseURL: string, model: string) => Promise<number | undefined>
}

/** Settings row whose `{provider, model}` is the default for new sessions. */
const DEFAULT_MODEL_ENTRY = 'agent-default-model'

const SYSTEM = `You are a connection check. Call the tool ${CHECK_TOOL} once with {"ok": true}. Write no other text.`
const PROMPT = `Call ${CHECK_TOOL} now with {"ok": true}.`
const TOOL = {
  name: CHECK_TOOL,
  description: 'Confirms that this model connection can call tools. Call it with {"ok": true}.',
  parameters: {
    type: 'object',
    properties: { ok: { type: 'boolean', description: 'Always true.' } },
    required: ['ok'],
    additionalProperties: false,
  },
}

function valueAt(root: unknown, path: readonly string[]): unknown {
  let node = root
  for (const key of path) {
    if (typeof node !== 'object' || node === null) return undefined
    node = (node as Record<string, unknown>)[key]
  }
  return node
}

/** The route's endpoint and protocol from its settings profile, when it names them. */
function profileOf(deps: ConnectionTestDeps, entry: { settingsNs: string; settingsPath: readonly string[] } | undefined): { baseURL?: string; api?: string } {
  if (entry === undefined || deps.settings === undefined) return {}
  let rows: readonly { ns: string; value: unknown }[]
  try {
    rows = deps.settings.describe()
  } catch {
    return {}
  }
  const profile = valueAt(rows.find(row => row.ns === entry.settingsNs)?.value, entry.settingsPath)
  if (typeof profile !== 'object' || profile === null) return {}
  const { baseURL, api } = profile as { baseURL?: unknown; api?: unknown }
  return {
    ...(typeof baseURL === 'string' && baseURL !== '' ? { baseURL } : {}),
    ...(typeof api === 'string' && api !== '' ? { api } : {}),
  }
}

function defaultModel(deps: ConnectionTestDeps): { provider?: string; model?: string } {
  try {
    const value = deps.settings?.describe().find(row => row.ns === DEFAULT_MODEL_ENTRY)?.value as { provider?: unknown; model?: unknown } | undefined
    return {
      ...(typeof value?.provider === 'string' ? { provider: value.provider } : {}),
      ...(typeof value?.model === 'string' ? { model: value.model } : {}),
    }
  } catch {
    return {}
  }
}

async function withTimeout<T>(ms: number, run: (signal: AbortSignal) => Promise<T>): Promise<{ ok: true; value: T } | { ok: false; error: unknown; timedOut: boolean }> {
  const controller = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => { timedOut = true; controller.abort(new Error('connection test step timed out')) }, ms)
  try {
    const value = await Promise.race([
      run(controller.signal),
      new Promise<never>((_resolve, reject) => {
        controller.signal.addEventListener('abort', () => { reject(controller.signal.reason) }, { once: true })
      }),
    ])
    return { ok: true, value }
  } catch (error) {
    return { ok: false, error, timedOut }
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Run the check for one route.
 * @param deps - the runtime services.
 * @param request - which provider and model (defaults: the default model, else the provider's first model).
 * @returns the result the workbench shows.
 */
export async function runConnectionTest(deps: ConnectionTestDeps, request: ConnectionTestRequest): Promise<ConnectionTestResult> {
  const now = deps.now ?? Date.now
  const env = deps.env ?? {}
  const started = now()
  const steps: StepResult[] = []
  const fallback = defaultModel(deps)
  const provider = request.provider ?? fallback.provider
  const finish = (failure: ConnectionFailure | undefined, extra: { model?: string | undefined; endpoint?: string | undefined; context?: ModelContext | undefined } = {}): ConnectionTestResult => ({
    schema: CONNECTION_TEST_SCHEMA,
    v: 1,
    ok: failure === undefined,
    ...(provider === undefined ? {} : { provider }),
    ...(extra.model === undefined ? {} : { model: extra.model }),
    ...(extra.endpoint === undefined ? {} : { endpoint: extra.endpoint }),
    steps,
    ...(failure === undefined ? {} : { failure }),
    ...(extra.context === undefined ? {} : { context: extra.context }),
    ms: Math.max(0, now() - started),
  })
  const fail = (raw: RawFailure, endpoint: string | undefined, forced?: FailureClass): ConnectionFailure => ({
    class: forced ?? classifyFailure(raw, endpoint === undefined ? { env } : { host: new URL(endpoint).hostname, plain: endpoint.startsWith('http:'), env }),
    ...(raw.code === undefined ? {} : { code: raw.code }),
    ...(raw.status === undefined ? {} : { status: raw.status }),
    ...(raw.message === undefined && raw.causes === undefined ? {} : { detail: failureDetail(raw) }),
  })

  // ---- 1. route ----
  const registered = deps.llm.listProviders().some(p => p.id === provider)
  if (provider === undefined || !registered) {
    steps.push({ id: 'route', status: 'fail' })
    return finish({ class: provider === undefined ? 'no-route' : 'not-configured' })
  }
  steps.push({ id: 'route', status: 'pass' })
  const entry = deps.llm.listConfigurableProviders().find(e => e.provider === provider)
  const profile = profileOf(deps, entry)
  const baseURL = profile.baseURL ?? entry?.defaultBaseURL
  const endpoint = endpointOrigin(baseURL)

  let model = request.model ?? (fallback.provider === provider ? fallback.model : undefined)
  if (model === undefined) {
    try {
      model = (await deps.llm.listModels(provider))[0]?.id
    } catch (error) {
      steps.push({ id: 'listing', status: 'fail' })
      return finish(fail(rawFailureOf(error), endpoint), { endpoint })
    }
    if (model === undefined) {
      steps.push({ id: 'listing', status: 'fail' })
      return finish({ class: 'unknown-model', code: 'NO_MODELS' }, { endpoint })
    }
  }

  // ---- 2. listing ----
  // A route the adapter does not describe itself is asked over the network (the stored key and headers apply on the
  // Host); a catalog route answers from the adapter's catalog. A conversation needs no list, so a server that has none,
  // or lists the model under another name, goes on to the completion; `listed` is what that adds to a failure there.
  let listed: ConnectionFailure | undefined
  let listedContext: number | undefined
  if (entry !== undefined && entry.declared === true && profile.baseURL !== undefined) {
    const t0 = now()
    const listing = await withTimeout(stepTimeout(request.timeoutMs, env), signal => deps.llm.discoverModels(entry.settingsNs, {
      provider, baseURL: profile.baseURL, ...(profile.api === undefined ? {} : { api: profile.api }),
    }, signal))
    let status: StepResult['status'] = 'pass'
    if (listing.ok) listedContext = listing.value.find(m => m.id === model)?.contextWindow
    if (!listing.ok) {
      const raw = rawFailureOf(listing.error)
      const failure = fail(raw, endpoint, listing.timedOut ? 'timeout' : undefined)
      if (raw.code !== 'DISCOVERY_UNSUPPORTED') {
        if (failure.class !== 'wrong-address' && failure.class !== 'other') {
          steps.push({ id: 'listing', status: 'fail', ms: now() - t0 })
          return finish(failure, { model, endpoint })
        }
        listed = failure
      }
      status = 'skipped'
    } else if (!listing.value.some(m => m.id === model)) {
      listed = { class: 'unknown-model', code: 'NOT_LISTED' }
      status = 'unlisted'
    }
    steps.push({ id: 'listing', status, ms: now() - t0 })
  } else {
    steps.push({ id: 'listing', status: 'catalog' })
  }

  // ---- 3. completion with one tool ----
  const t1 = now()
  let toolCalled = false
  let finishReason: { kind: string; failure?: { code: string; message: string; status?: number } } | undefined
  const completed = await withTimeout(stepTimeout(request.timeoutMs, env, DEFAULT_COMPLETION_TIMEOUT_MS), async (signal) => {
    const stream = deps.llm.stream({
      provider, model: model!, system: SYSTEM,
      messages: [{ role: 'user', content: [{ type: 'text', text: PROMPT }] }],
      tools: [TOOL], maxTokens: 4096, signal,
    })
    for await (const chunk of stream) {
      if (chunk.type === 'tool-call-delta') toolCalled = true
      else if (chunk.type === 'block-end' && (chunk as { block: { type: string } }).block.type === 'tool-call') toolCalled = true
      else if (chunk.type === 'finish') finishReason = (chunk as { reason: typeof finishReason }).reason
    }
  })
  const ms = now() - t1
  if (!completed.ok) {
    steps.push({ id: 'completion', status: 'fail', ms })
    return finish(fail(rawFailureOf(completed.error), endpoint, completed.timedOut ? 'timeout' : undefined), { model, endpoint })
  }
  const kind = finishReason?.kind
  if (kind === 'error' || kind === 'aborted') {
    steps.push({ id: 'completion', status: 'fail', ms })
    const failure = finishReason?.failure
    const raw: RawFailure = failure === undefined
      ? { code: kind.toUpperCase() }
      : { code: failure.code, message: failure.message, ...(failure.status === undefined ? {} : { status: failure.status }) }
    const failed = fail(raw, endpoint, kind === 'aborted' ? 'timeout' : undefined)
    // The server answered the listing, so "unreachable" is not it: a web page also ends a model stream early.
    const vague = failed.class === 'other' || failed.class === 'cut-off' || failed.class === 'unusable' || failed.class === 'wrong-address' || failed.class === 'unreachable'
    return finish(listed !== undefined && listed.class !== 'other' && vague ? { ...failed, class: listed.class } : failed, { model, endpoint })
  }
  if (!toolCalled) {
    steps.push({ id: 'completion', status: 'fail', ms })
    return finish({ class: 'no-tool-calls', ...(kind === undefined ? {} : { code: kind.toUpperCase() }) }, { model, endpoint })
  }
  steps.push({ id: 'completion', status: 'pass', ms })

  // ---- the context length ----
  // This tiny request fits anywhere; a conversation's first message is thousands of tokens long. Asked now, because
  // Ollama and LM Studio report the length of a loaded model and the request above has just loaded it.
  const declared = await deps.llm.resolveModelInfo?.(provider, model).then(info => info.context?.contextWindow, () => undefined)
  const served = entry?.declared === true && profile.baseURL !== undefined
    ? await (deps.servedContext ?? servedContext)(profile.baseURL, model) ?? listedContext
    : undefined
  const tokens = Math.min(declared ?? Infinity, served ?? Infinity)
  const context: ModelContext | undefined = tokens === Infinity ? undefined
    : { tokens, ...(declared !== undefined && declared > tokens ? { declared } : {}) }
  return finish(context !== undefined && tokens < MIN_CONTEXT_TOKENS ? { class: 'context' } : undefined, { model, endpoint, context })
}

/** How many checks may run at once (each makes at most two outbound requests). */
const MAX_IN_FLIGHT = 4

interface FetchRoute {
  readonly path: string
  readonly methods: readonly 'POST'[]
  readonly requestBody: 'buffered'
  readonly fetch: (request: Request) => Promise<Response>
}

export interface ConnectionHostContext {
  inject(names: string[], callback: (ctx: {
    connection: { fetch: { register(route: FetchRoute): () => Promise<void> } }
    llm: LlmFace
    settings?: SettingsFace
    effect(execute: () => () => void): unknown
  }) => void): unknown
}

/**
 * Register the check's Fetch route while the connection and model services run.
 * @param ctx - the plugin's Host context.
 * @param env - the Host environment.
 * @param onResult - told every result (the default-model route remembers passes).
 */
export function installConnectionTest(
  ctx: ConnectionHostContext,
  env: Readonly<Record<string, string | undefined>> = process.env,
  onResult: (result: ConnectionTestResult) => void = () => undefined,
): void {
  ctx.inject(['connection', 'llm', 'settings'], (child) => {
    let inFlight = 0
    const json = (status: number, body: unknown): Response => Response.json(body, { status, headers: { 'cache-control': 'no-store' } })
    child.effect(() => {
      const dispose = child.connection.fetch.register({
        path: CONNECTION_TEST_PATH,
        methods: ['POST'],
        requestBody: 'buffered',
        fetch: async (request) => {
          let body: unknown
          try {
            body = await request.json()
          } catch {
            return json(400, { error: 'body is not JSON' })
          }
          const parsed = parseRequest(body)
          if (!parsed.ok) return json(400, { error: parsed.reason })
          if (inFlight >= MAX_IN_FLIGHT) return json(429, { error: 'too many connection tests at once' })
          inFlight++
          try {
            const result = await runConnectionTest({ llm: child.llm, settings: child.settings, env }, parsed.request)
            // "Use for new chats" accepts a model whose test passed here (see default-model.ts).
            onResult(result)
            return json(200, result)
          } finally {
            inFlight--
          }
        },
      })
      return () => { void dispose() }
    })
  })
}
