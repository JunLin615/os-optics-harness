/**
 * "Use for new chats" (contract C5-model): the Start view's model picker sets the default model for new sessions
 * without a chat. One exact Fetch route on the runtime's authenticated `/api` channel; the Host writes the
 * `agent-default-model` settings row (`ctx.settings.update`), which emits `settings/document-updated`, so the Start
 * view and every blank composer re-read the new default.
 *
 * The Host enforces the rule itself: it sets a model only when Test connection passed for exactly that provider and
 * model a short while ago (the check runs on this Host, see `connection-test.ts`), or when the user explicitly chose
 * to use it without a test (`confirm`).
 *
 * GET on the same route says whether the default is still the runtime's own (`chosen: false`: no profile layer names
 * a provider or model, so nobody chose it), so the Start view asks the user to choose a model instead of reporting
 * that a default they never picked cannot be used.
 */
import {
  DEFAULT_MODEL_PATH, parseDefaultModelRequest, type DefaultModelAnswer, type DefaultModelRequest,
} from './import-contract.ts'

/** How long a passed connection test vouches for its route. */
export const PASS_VALID_MS = 15 * 60_000
/** Settings row whose `{provider, model}` is the default for new sessions. */
export const DEFAULT_MODEL_ENTRY = 'agent-default-model'

/** Connection tests that passed on this Host, by provider and model. */
export class RecentPasses {
  private readonly passes = new Map<string, number>()
  private readonly now: () => number
  constructor(now: () => number = Date.now) { this.now = now }
  private static key(provider: string, model: string): string { return `${provider}\u0000${model}` }
  /** Record one test result (only a pass for a named provider and model counts). */
  record(result: { ok: boolean; provider?: string | undefined; model?: string | undefined }): void {
    if (!result.ok || result.provider === undefined || result.model === undefined) return
    this.passes.set(RecentPasses.key(result.provider, result.model), this.now())
    // Bounded: keep the newest few.
    if (this.passes.size > 64) this.passes.delete(this.passes.keys().next().value!)
  }
  passed(provider: string, model: string): boolean {
    const at = this.passes.get(RecentPasses.key(provider, model))
    return at !== undefined && this.now() - at <= PASS_VALID_MS
  }
}

export interface DefaultModelDeps {
  readonly llm: {
    listProviders(): readonly { id: string }[]
    listModels(provider: string): Promise<readonly { id: string }[]>
  }
  readonly settings: {
    describe(): readonly { ns: string; value: unknown; user?: unknown }[]
    update(ns: string, patch: object): Promise<void>
    mutate?(ns: string, ops: readonly ({ op: 'set'; path: readonly string[]; value: unknown } | { op: 'unset'; path: readonly string[] })[]): Promise<void>
  }
  readonly passes: RecentPasses
}

/**
 * Set the default model for new sessions.
 * @param deps - runtime services and the record of passed tests.
 * @param request - provider, model and whether the user confirmed without a test.
 * @returns the outcome.
 */
export async function setDefaultModel(deps: DefaultModelDeps, request: DefaultModelRequest): Promise<DefaultModelAnswer> {
  if (request.confirm !== true && !deps.passes.passed(request.provider, request.model)) return { ok: false, error: 'not-tested' }
  if (!deps.llm.listProviders().some(p => p.id === request.provider)) return { ok: false, error: 'unknown-route' }
  let models: readonly { id: string }[]
  try {
    models = await deps.llm.listModels(request.provider)
  } catch {
    // A route that cannot list its models now is only accepted after a test or an explicit confirmation.
    models = []
  }
  if (models.length > 0 && !models.some(m => m.id === request.model)) return { ok: false, error: 'unknown-model' }
  const previous = deps.settings.describe().find(row => row.ns === DEFAULT_MODEL_ENTRY)?.value as { model?: unknown; reasoningEffort?: unknown } | undefined
  try {
    await deps.settings.update(DEFAULT_MODEL_ENTRY, { provider: request.provider, model: request.model })
    // A reasoning effort chosen for another model need not exist for this one: the runtime then uses the model's own default.
    if (previous?.reasoningEffort !== undefined && previous.model !== request.model && deps.settings.mutate !== undefined) {
      await deps.settings.mutate(DEFAULT_MODEL_ENTRY, [{ op: 'unset', path: ['reasoningEffort'] }])
    }
  } catch {
    return { ok: false, error: 'failed' }
  }
  return { ok: true, provider: request.provider, model: request.model }
}

/**
 * Whether the default model for new chats was chosen (by the user, the Models page, an import or this route): the
 * profile's own layer of the `agent-default-model` row names a provider or a model. The runtime's composition default
 * alone is not a choice.
 * @param settings - the settings service.
 * @returns true once chosen.
 */
export function defaultModelChosen(settings: Pick<DefaultModelDeps['settings'], 'describe'>): boolean {
  const row = settings.describe().find(r => r.ns === DEFAULT_MODEL_ENTRY)
  const user = row?.user as { provider?: unknown; model?: unknown } | undefined
  return (typeof user?.provider === 'string' && user.provider !== '') || (typeof user?.model === 'string' && user.model !== '')
}

interface FetchRoute {
  readonly path: string
  readonly methods: readonly ('GET' | 'POST')[]
  readonly requestBody: 'buffered'
  readonly fetch: (request: Request) => Promise<Response>
}

export interface DefaultModelHostContext {
  inject(names: string[], callback: (ctx: {
    connection: { fetch: { register(route: FetchRoute): () => Promise<void> } }
    llm: DefaultModelDeps['llm']
    settings: DefaultModelDeps['settings']
    effect(execute: () => () => void): unknown
  }) => void): unknown
}

/**
 * Register the route while the connection, model and settings services run.
 * @param ctx - the plugin's Host context.
 * @param passes - passed connection tests (shared with the test route).
 */
export function installDefaultModel(ctx: DefaultModelHostContext, passes: RecentPasses): void {
  ctx.inject(['connection', 'llm', 'settings'], (child) => {
    const json = (status: number, body: unknown): Response => Response.json(body, { status, headers: { 'cache-control': 'no-store' } })
    child.effect(() => {
      const dispose = child.connection.fetch.register({
        path: DEFAULT_MODEL_PATH,
        methods: ['GET', 'POST'],
        requestBody: 'buffered',
        fetch: async (request) => {
          if (request.method === 'GET') return json(200, { chosen: defaultModelChosen(child.settings) })
          let body: unknown
          try { body = await request.json() } catch { return json(400, { error: 'body is not JSON' }) }
          const parsed = parseDefaultModelRequest(body)
          if (!parsed.ok) return json(400, { error: parsed.reason })
          const answer = await setDefaultModel({ llm: child.llm, settings: child.settings, passes }, parsed.request)
          return json(answer.ok ? 200 : answer.error === 'not-tested' ? 409 : answer.error === 'failed' ? 500 : 422, answer)
        },
      })
      return () => { void dispose() }
    })
  })
}
