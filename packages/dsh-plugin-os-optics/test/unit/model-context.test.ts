import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire, stripTypeScriptTypes } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { SHORT_HEADROOM_TOKENS, UNSTATED_ANSWER_TOKENS, installModelContext, namedOverflow, shortPolicy } from '../../src/model-context.ts'
import { MIN_CONTEXT_TOKENS } from '../../src/connection-check.ts'

/**
 * The pinned `dsh-compaction-basic` rule code (`src/config.ts`, `src/output-cap.ts`), which its package does not export:
 * copied out of node_modules (Node strips types only outside it) with its one runtime import resolved.
 */
async function pinnedRules() {
  const require = createRequire(import.meta.url)
  const source = join(dirname(require.resolve('@deepseek-ai/dsh-compaction-basic/package.json')), 'src')
  const values = pathToFileURL(createRequire(join(source, 'config.ts')).resolve('@deepseek-ai/dsh-util-values')).href
  const folder = mkdtempSync(join(tmpdir(), 'oso-compaction-rule-'))
  process.once('exit', () => { rmSync(folder, { recursive: true, force: true }) })
  for (const file of ['config.ts', 'output-cap.ts']) {
    const text = readFileSync(join(source, file), 'utf8').replace("from '@deepseek-ai/dsh-util-values'", `from '${values}'`)
    writeFileSync(join(folder, file.replace(/\.ts$/u, '.mjs')), stripTypeScriptTypes(text, { mode: 'transform' }).replaceAll("'./output-cap.ts'", "'./output-cap.mjs'"))
  }
  return await import(pathToFileURL(join(folder, 'config.mjs')).href)
}
const { resolveCompactSpec, resolveConfig, resolveTargetPolicy } = await pinnedRules()
/** The pinned runtime's own rule, as its engine holds it (`dsh-compaction-basic` with no configuration). */
const RUNTIME_RULE = resolveConfig({})
/** Whether the pinned runtime accepts a model of this context under a rule (it throws where it would refuse one). */
function accepted(window: number, policy?: object): boolean {
  const config = { ...RUNTIME_RULE, modelPolicies: policy === undefined ? [] : [{ provider: 'p', model: 'm', ...policy }] }
  try { resolveCompactSpec(resolveTargetPolicy(config as never, { provider: 'p', model: 'm' }), window, 0); return true } catch { return false }
}

test('a short context gets a rule of its own that the runtime accepts, a long one keeps the runtime\'s rule', () => {
  const rule = RUNTIME_RULE
  assert.equal(accepted(32_768), false, 'the runtime refuses a context of 32,768 tokens by itself (observed on 0.4.0-rc.2)')
  const cases: [window: number, answer: number, expected: { headroomTokens: number; minSummaryTokens: number } | undefined][] = [
    [32_768, 8192, { headroomTokens: SHORT_HEADROOM_TOKENS + 8192, minSummaryTokens: 4096 }],
    // No `maxTokens` in the card: the answer gets what is left, so room is kept for it.
    [32_768, 0, { headroomTokens: SHORT_HEADROOM_TOKENS + UNSTATED_ANSWER_TOKENS, minSummaryTokens: 4096 }],
    [24_576, 0, { headroomTokens: 24_576 - MIN_CONTEXT_TOKENS, minSummaryTokens: 3072 }],
    // The runtime's own rule already fits.
    [65_536, 8192, undefined],
    [131_072, 8192, undefined],
    [200_000, 32_000, undefined],
    [1_000_000, 128_000, undefined],
    // A card answer so large that keeping its room would shorten the conversation at every step: only the summary's room
    // is kept, and the runtime lowers the output cap of a request that leaves less.
    [32_768, 16_384, { headroomTokens: 5462, minSummaryTokens: 4096 }],
    // Too small for the first request of a conversation whatever is kept.
    [16_384, 4096, undefined],
  ]
  for (const [window, answer, expected] of cases) {
    const policy = shortPolicy(window, answer, rule)
    assert.deepEqual(policy, expected, `${window} ${answer}`)
    if (policy !== undefined) assert.ok(accepted(window, policy), `the runtime accepts the rule for ${window} ${answer}`)
    else if (window >= 65_536) assert.ok(accepted(window), `the runtime's own rule for ${window}`)
  }
  assert.equal(shortPolicy(32_768, 8192, { ...rule, headroomTokens: 8192, minSummaryTokens: 2048 }), undefined, 'a composition that already fits')
})

test('a separate summary model exempts a short context from the output check, but not the pressure budget', () => {
  const rule = resolveConfig({ summarizationProvider: 'other', summarizationModel: 'summary', headroomTokens: 8192 })
  const target = resolveTargetPolicy(rule, { provider: 'p', model: 'm' })
  assert.doesNotThrow(() => resolveCompactSpec(target, 32_768, 0))
  assert.equal(shortPolicy(32_768, 8192, rule), undefined)
  assert.ok(shortPolicy(32_768, 8192, { ...rule, summarizationProvider: '' }))
  const noRoom = { ...rule, headroomTokens: 32_768 }
  assert.throws(() => resolveCompactSpec({ ...target, headroomTokens: 32_768 }, 32_768, 0), /no pressure budget/)
  const fallback = shortPolicy(32_768, 8192, noRoom)
  assert.ok(fallback)
  assert.doesNotThrow(() => resolveCompactSpec({ ...target, ...fallback }, 32_768, 0))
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
  const engine = { config: { ...RUNTIME_RULE, modelPolicies: [own] } }
  let step: (step: unknown, next: () => Promise<unknown>) => Promise<unknown> = async () => undefined
  const scope = {
    agentPresets: { serviceFor: () => engine },
    llm: { resolveModelInfo: async () => ({ context: { contextWindow: 32_768 }, defaultMaxTokens: 8192 }) },
    on: (event: string, listener: typeof step) => { if (event === 'agent/pre-step') step = listener },
  }
  installModelContext({ logger: { warn: assert.fail }, inject: (_names: string[], callback: (ctx: unknown) => void) => { callback(scope) } } as never)
  const agent = { ctx: { get: () => undefined }, session: { requestHeader: () => undefined } }
  await Promise.all(['a', 'b', 'own'].map(model => step({ agent, modelSelection: { provider: 'p', model }, signal: new AbortController().signal }, async () => undefined)))
  assert.deepEqual(engine.config.modelPolicies.map((policy: { model: string; headroomTokens?: number }) => [policy.model, policy.headroomTokens]),
    [['own', 1000], ['a', SHORT_HEADROOM_TOKENS + 8192], ['b', SHORT_HEADROOM_TOKENS + 8192]])
})
