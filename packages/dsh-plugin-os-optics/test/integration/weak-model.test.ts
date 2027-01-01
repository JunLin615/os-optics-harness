/** Work with a small local model: its context, its loops and its unusable answers, on the real one-shot driver. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { SHELL, either, sh } from '../support/agent-shell.ts'
import { pluginTarball } from '../support/plugin-tarball.ts'
import { fixture, type Row } from '../support/headless-run.ts'
// @ts-expect-error -- plain ESM harness without declarations
import { startWorkbenchRuntime } from '../harness/runtime.mjs'
// @ts-expect-error -- plain ESM mock
import { scriptMarker } from '../fixtures/mock-model/server.mjs'

/** The profile of a local model: 32,768 tokens, and the runtime's own retries (short here). */
const local = (text: string): string => text.replace('contextWindow: 128000', 'contextWindow: 32768').replace('maxTokens: 4096', 'maxTokens: 8192')
  .replace('maxRetries: 0', 'maxRetries: 2\n          backoff: { initialDelayMs: 50 }\n          retryableCodes: [EMPTY_RESPONSE, INVALID_TOOL_ARGUMENTS]')
const ends = (trace: Row[]) => trace.filter(row => row.type === 'turn/end').map(row => row.data.reason.error?.code ?? row.data.reason.kind)
const compactions = (trace: Row[]) => trace.filter(row => row.type === 'compaction/end').map(row => row.data.error)
/** `count` commands that print about 3 KB each. */
const work = (count: number) => Array.from({ length: count }, (_, i) => [sh(either(`echo step ${i}; head -c 3000 /dev/zero | tr '\\0' x | fold -w 80`, `'step ${i}'; ,('x' * 80) * 38`))])

test('a long conversation is shortened before it fills a context of 32,768 tokens', async t => {
  const { run, mock } = await fixture(t, { patch: local })
  mock.limitContext(32_768, 'too long')
  const result = await run(`Design a lens. ${scriptMarker({ steps: work(40), final: 'All done.' })}`)
  result.ok()
  assert.ok(!result.requests.some(row => row.classification === 'overflow'), 'no request was too long')
  assert.ok(compactions(result.trace).length > 0 && compactions(result.trace).every(error => error === undefined))
})

test('in the workbench too, where each preset has an engine of its own, and for a helper', { timeout: 300_000 }, async t => {
  const rt = await startWorkbenchRuntime({ label: 'weak-model', pluginTarball: pluginTarball(), composition: true, patch: local })
  t.after(() => rt.stop())
  // The workbench offers more tools than the command line, so there is less room for the work.
  rt.mock.limitContext(32_768, 'too long')
  const { sessionId } = await rt.api('session', 'create', { workspaceId: rt.registration.workspace.workspaceId, agentPreset: 'os-optics-lead' })
  const helper = { tool: 'subagent', args: { name: 'second', description: 'Look', agent_preset: 'os-optics-commander', prompt: scriptMarker({ steps: work(30), final: 'Looked.' }) } }
  const text = `Design a lens. ${scriptMarker({ steps: [[helper], ...work(30)], final: 'All done.' })}`
  await rt.api('session', 'prompt', { requestId: randomUUID(), sessionId, mode: 'queue', content: [{ type: 'text', text }] })
  await rt.waitForTrace(sessionId, (trace: Row[]) => ends(trace).length > 0, { timeoutMs: 120_000 })
  const child = rt.childTraces(sessionId)[0]
  await rt.waitForTrace(child.sessionId, (trace: Row[]) => ends(trace).length > 0, { timeoutMs: 120_000 })
  for (const id of [sessionId, child.sessionId]) {
    const trace: Row[] = rt.sessionTrace(id)
    assert.equal(ends(trace)[0], 'completed')
    assert.ok(compactions(trace).length > 0 && compactions(trace).every(error => error === undefined), JSON.stringify(compactions(trace)))
  }
  assert.ok(!rt.mock.requests().some((row: Row) => row.classification === 'overflow'), 'no request was too long')
})

test('a conversation can go on with a model that has a short context', async t => {
  const { run, profile } = await fixture(t)
  const task = `Say hello. ${scriptMarker({ steps: [], final: 'Hello.' })}`
  const first = await run(task)
  first.ok()
  const file = join(profile, 'cordis.patch.yml')
  const text = readFileSync(file, 'utf8')
  const model = /          - id: os-optics-mock-model\n(?: {12}.*\n)+/.exec(text)![0]
  const short = local(model.replace('id: os-optics-mock-model', 'id: short-model'))
  writeFileSync(file, text.replace(model, model + short).replace('    model: os-optics-mock-model', '    model: short-model'))
  const next = await run(task, { resume: first.id })
  next.ok()
  assert.equal(next.requests.at(-1)?.model, 'short-model')
})

test('a request that vLLM finds too long shortens the conversation and goes on', async t => {
  const { run, mock } = await fixture(t)
  // The server runs the model with less than the 128,000 tokens of the provider card.
  mock.limitContext(32_768, 'The decoder prompt (length 32900) is longer than the maximum model length of 32768. Make sure that `max_model_len` is no smaller than the number of text tokens.')
  const result = await run(`Design a lens. ${scriptMarker({ steps: work(40), final: 'All done.' })}`)
  result.ok()
  // A refusal is recovered by pruning long tool results or a compaction, which succeeds. The card says 128,000 tokens, so the runtime's
  // rule does not shorten the conversation first; since DSH 0.4.0 its checkpoint quotes the recent dialogue (up to 16 %
  // of the card's context), so a long run can fill the server's 32,768 tokens again (observed on 0.4.0-rc.2: 2 to 4
  // refusals in 40 steps).
  const overflows = result.requests.filter(row => row.classification === 'overflow').length
  assert.ok(overflows >= 1 && overflows <= 8, String(overflows))
  assert.ok(compactions(result.trace).length >= 1, JSON.stringify(compactions(result.trace)))
  assert.ok(compactions(result.trace).every(error => error === undefined))
})

test('a turn that repeats its calls ends with the cause', async t => {
  const { run } = await fixture(t, { patch: local })
  const loop = await run(scriptMarker({ steps: [[sh('echo again')]], repeat: true }))
  assert.equal(loop.code, 1)
  assert.deepEqual(ends(loop.trace), ['REPEATED_CALLS'])
  assert.ok(loop.requests.length < 20, String(loop.requests.length))
  assert.match(loop.stderr, /repeated the same calls \(last: (?:bash|pwsh)\)/)
})

test('an answer that does nothing ends the turn with the cause', async t => {
  const { run } = await fixture(t, { patch: local })
  const call = `<tool_call>\n{"name": "${SHELL}", "arguments": {"command": "echo hi"}}\n</tool_call>`
  const text = await run(scriptMarker({ steps: [[{ raw: { text: call } }]] }))
  assert.deepEqual([text.code, ends(text.trace), text.requests.length], [1, ['INVALID_TOOL_ARGUMENTS'], 3])
  assert.match(text.stderr, /wrote a tool call as text \((?:bash|pwsh)\), so nothing ran/)

  const thought = await run(scriptMarker({ steps: [[{ raw: { reasoning: 'I should compute the lens now.' } }]] }))
  assert.deepEqual([thought.code, ends(thought.trace)], [1, ['EMPTY_RESPONSE']])
  const cut = await run(scriptMarker({ steps: [[{ raw: { text: 'I write the file.', calls: [{ name: 'write', arguments: '{"file_path":"a.py","content":"imp' }], finish: 'length' } }]] }))
  assert.equal(cut.code, 1)
  assert.match(cut.stderr, /reached the output limit/)
})

test('a tool name in another case calls the tool', async t => {
  const { run } = await fixture(t, { patch: local })
  const result = await run(scriptMarker({ steps: [[{ raw: { calls: [{ name: 'Requirement', arguments: '{"action":"list"}' }] } }]], final: 'Done.' }))
  result.ok()
  assert.match(result.requests.at(-1)?.toolResult, /"ok":true/)
})
