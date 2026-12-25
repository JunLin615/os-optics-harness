/**
 * Conversations with a model that has a short context, such as a local model with 32,768 or 65,536 tokens.
 *
 * The runtime shortens a long conversation (compaction) once it fills 80 % of the context, but it always keeps 65,536
 * tokens free besides the answer (`headroomTokens` of `dsh-compaction-basic`). In a context of that size nothing is left, so
 * its rule never starts there, and a conversation cannot be switched to such a model at all. Its engine takes a policy
 * for one exact model, and it gets one here before each step, for the model of that step: only where the runtime's own
 * rule leaves less than half of the context, and only when the user's composition names no policy for that model.
 *
 * A request that is too long for the model all the same is refused by the server, and the runtime then shortens the
 * conversation and asks again, if it knows the server's words for it. It misses those of vLLM's engine and of Ollama.
 */
import { MIN_CONTEXT_TOKENS } from './connection-check.ts'

/** Kept free besides the answer in a short context: the estimate of the length is not exact. */
export const SHORT_HEADROOM_TOKENS = 2048
/** Kept free for the answer when the provider card names no `maxTokens`: each request then gets the room that is left. */
export const UNSTATED_ANSWER_TOKENS = 8192

interface Route { readonly provider: string; readonly model: string }
interface Policy extends Route { readonly headroomTokens?: number }
interface Rule {
  readonly thresholdRatio: number
  readonly headroomTokens: number
  readonly modelPolicies: readonly Policy[]
}

/**
 * The room to keep free besides the answer.
 * @param window - the model's context length.
 * @param answer - tokens reserved for the answer, 0 when the card names none.
 * @param rule - the runtime's rule.
 * @returns tokens, or undefined when the runtime's own rule stands.
 */
export function shortHeadroom(window: number, answer: number, rule: Pick<Rule, 'thresholdRatio' | 'headroomTokens'>): number | undefined {
  const start = (headroom: number): number => Math.min(window * rule.thresholdRatio, window - answer - headroom)
  if (start(rule.headroomTokens) >= window / 2 || rule.headroomTokens <= SHORT_HEADROOM_TOKENS) return undefined
  // Below the length of a conversation's first request it would shorten the conversation at every step.
  const unstated = answer > 0 ? 0 : Math.max(0, Math.min(UNSTATED_ANSWER_TOKENS, window - SHORT_HEADROOM_TOKENS - MIN_CONTEXT_TOKENS))
  const headroom = SHORT_HEADROOM_TOKENS + unstated
  return start(headroom) >= MIN_CONTEXT_TOKENS ? headroom : undefined
}

// vLLM: "The decoder prompt (length 35000) is longer than the maximum model length of 32768." or "... (length 32768) plus
// the number of requested output tokens (at least 1) is longer than ...". Ollama: "the prompt is longer than the context
// length currently available to the model".
const TOO_LONG = /\bprompt\b.{0,90}\blonger than the (?:maximum model|context) length\b/i

type Finish = { type: 'finish'; reason: { kind: string; failure?: { code: string; message: string } } }
type Chunk = { type: string } | Finish

/** A failed request whose prompt was too long, under the code the runtime acts on. */
export function namedOverflow(chunk: Chunk): Chunk {
  if (chunk.type !== 'finish') return chunk
  const { reason } = chunk as Finish
  const { failure } = reason
  if (reason.kind !== 'error' || failure?.code !== 'INVALID_REQUEST' || !TOO_LONG.test(failure.message)) return chunk
  const renamed: Finish = { type: 'finish', reason: { ...reason, failure: { ...failure, code: 'CONTEXT_WINDOW_EXCEEDED' } } }
  return renamed
}

interface Agent {
  readonly ctx: { get(name: 'compaction'): unknown }
  readonly session: { requestHeader(): { readonly config: { readonly maxTokens?: number } } | undefined }
}
interface ModelInfo { readonly context?: { readonly contextWindow: number }; readonly defaultMaxTokens?: number }
export interface ModelContextHost {
  readonly logger: { warn(message: string, ...args: unknown[]): void }
  inject(names: string[], callback: (ctx: {
    readonly agentPresets: { serviceFor(agent: Agent, name: 'compaction'): unknown }
    readonly llm: { resolveModelInfo(provider: string, model: string, signal?: AbortSignal): Promise<ModelInfo> }
    on(event: 'agent/pre-step', listener: (step: { agent: Agent; modelSelection: Route; signal: AbortSignal }, next: () => Promise<unknown>) => Promise<unknown>,
       options: { prepend: true }): unknown
    on(event: 'llm/stream', listener: (options: unknown, next: () => AsyncIterable<Chunk>) => AsyncIterable<Chunk>): unknown
  }) => void): unknown
}

/** A service itself: what a context hands out for it is a view that keeps a changed property to itself. */
const ORIGINAL = Symbol.for('cordis.original')
const itself = (service: unknown): unknown => (service as { [ORIGINAL]?: unknown } | undefined)?.[ORIGINAL] ?? service

function ruleOf(engine: unknown): Rule | undefined {
  const rule = (engine as { config?: Partial<Rule> } | undefined)?.config
  return typeof rule?.headroomTokens === 'number' && typeof rule.thresholdRatio === 'number' && Array.isArray(rule.modelPolicies) ? rule as Rule : undefined
}

export function installModelContext(ctx: ModelContextHost): void {
  /** Our own policies: any other one is the user's. */
  const ours = new WeakSet<Policy>()
  let warned = false
  ctx.inject(['agentPresets', 'llm'], (scope) => {
    // First in the chain, because the runtime's engine decides in the same event.
    scope.on('agent/pre-step', async ({ agent, modelSelection: { provider, model }, signal }, next) => {
      try {
        // The preset's own, or on the command line the one of the host.
        const engine = itself(scope.agentPresets.serviceFor(agent, 'compaction') ?? agent.ctx.get('compaction'))
        const info = await scope.llm.resolveModelInfo(provider, model, signal)
        // Read after the wait: another agent on the same engine may have changed it meanwhile.
        const rule = ruleOf(engine)
        const current = rule?.modelPolicies.find(policy => policy.provider === provider && policy.model === model)
        if (rule !== undefined && (current === undefined || ours.has(current))) {
          const answer = info.defaultMaxTokens ?? agent.session.requestHeader()?.config.maxTokens ?? 0
          const headroomTokens = info.context === undefined ? undefined : shortHeadroom(info.context.contextWindow, answer, rule)
          if (headroomTokens !== current?.headroomTokens) {
            const policy = headroomTokens === undefined ? [] : [{ provider, model, headroomTokens }]
            for (const own of policy) ours.add(own)
            ;(engine as { config: Rule }).config = { ...rule, modelPolicies: [...rule.modelPolicies.filter(other => other !== current), ...policy] }
          }
        }
      } catch (error) {
        if (!warned && !signal.aborted) ctx.logger.warn(`os-optics: no compaction rule for a short context: ${error instanceof Error ? error.message : String(error)}`)
        warned = true
      }
      return next()
    }, { prepend: true })
    scope.on('llm/stream', async function* (_options, next) {
      for await (const chunk of next()) yield namedOverflow(chunk)
    })
  })
}
