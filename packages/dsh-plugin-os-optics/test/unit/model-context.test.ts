import { test } from 'node:test'
import assert from 'node:assert/strict'
import { SHORT_HEADROOM_TOKENS, UNSTATED_ANSWER_TOKENS, installModelContext, namedOverflow, shortHeadroom } from '../../src/model-context.ts'
import { MIN_CONTEXT_TOKENS } from '../../src/connection-check.ts'

test('a short context gets room of its own, a long one keeps the runtime\'s rule', () => {
  const rule = { thresholdRatio: 0.8, headroomTokens: 65_536 }
  const cases: [window: number, answer: number, headroom: number | undefined][] = [
    [32_768, 8192, SHORT_HEADROOM_TOKENS],
    // No `maxTokens` in the card: the answer gets what is left, so room is kept for it.
    [32_768, 0, SHORT_HEADROOM_TOKENS + UNSTATED_ANSWER_TOKENS],
    [24_576, 0, 24_576 - MIN_CONTEXT_TOKENS],
    [65_536, 8192, SHORT_HEADROOM_TOKENS],
    [131_072, 8192, SHORT_HEADROOM_TOKENS],
    // The answer alone takes so much that a conversation would be shortened at every step.
    [32_768, 16_384, undefined],
    [200_000, 32_000, undefined],
    [1_000_000, 128_000, undefined],
  ]
  for (const [window, answer, headroom] of cases) assert.equal(shortHeadroom(window, answer, rule), headroom, `${window} ${answer}`)
  assert.equal(shortHeadroom(32_768, 8192, { ...rule, headroomTokens: 1024 }), undefined, 'a composition that already fits')
})

test('the words of vLLM and Ollama for a request that is too long get the runtime\'s code', () => {
  const code = (message: string, was = 'INVALID_REQUEST') =>
    (namedOverflow({ type: 'finish', reason: { kind: 'error', failure: { code: was, message } } }) as { reason: { failure: { code: string } } }).reason.failure.code
  for (const message of [
    '400: {"message":"The decoder prompt (length 35000) is longer than the maximum model length of 32768. Make sure that `max_model_len` is no smaller than the number of text tokens."}',
    '400: {"message":"The decoder prompt (length 32768) plus the number of requested output tokens (at least 1) is longer than the maximum model length of 32768."}',
    '400: {"message":"the prompt is longer than the context length currently available to the model; shorten the prompt, adjust the context length in settings, or use a model with a longer context length"}',
  ]) assert.equal(code(message), 'CONTEXT_WINDOW_EXCEEDED', message)
  assert.equal(code('400: {"message":"the tool name is longer than 64 characters"}'), 'INVALID_REQUEST')
  assert.equal(code('the prompt is longer than the context length', 'SERVER'), 'SERVER')
})

test('two agents on one engine keep the rules of both their models', async () => {
  const own = { provider: 'p', model: 'own', headroomTokens: 1000 }
  const engine = { config: { thresholdRatio: 0.8, headroomTokens: 65_536, modelPolicies: [own] } }
  let step: (step: unknown, next: () => Promise<unknown>) => Promise<unknown> = async () => undefined
  const scope = {
    agentPresets: { serviceFor: () => engine },
    llm: { resolveModelInfo: async () => ({ context: { contextWindow: 32_768 }, defaultMaxTokens: 8192 }) },
    on: (event: string, listener: typeof step) => { if (event === 'agent/pre-step') step = listener },
  }
  installModelContext({ logger: { warn: assert.fail }, inject: (_names: string[], callback: (ctx: unknown) => void) => { callback(scope) } } as never)
  const agent = { ctx: { get: () => undefined }, session: { requestHeader: () => undefined } }
  await Promise.all(['a', 'b', 'own'].map(model => step({ agent, modelSelection: { provider: 'p', model }, signal: new AbortController().signal }, async () => undefined)))
  assert.deepEqual(engine.config.modelPolicies.map(policy => [policy.model, policy.headroomTokens]),
    [['own', 1000], ['a', SHORT_HEADROOM_TOKENS], ['b', SHORT_HEADROOM_TOKENS]])
})
