import { test } from 'node:test'
import assert from 'node:assert/strict'
import { IDLE_STEPS, LoopWatch, meantTool, usableAnswer, writtenCall, type Chunk, type Request } from '../../src/weak-model.ts'

const tools = ['bash', 'read', 'requirement']

test('a tool call written as text is told from words about one', () => {
  const calls: [string, string][] = [
    ['<tool_call>\n{"name": "bash", "arguments": {"command": "ls"}}\n</tool_call>', 'bash'],
    ['I will look first.\n<tool_call>{"name":"read","arguments":{}}', 'read'],
    ['[TOOL_CALLS][{"name": "bash", "arguments": {"command": "ls"}}]', 'bash'],
    ['[TOOL_CALLS]bash[ARGS]{"command": "ls"}', 'bash'],
    ['<tool_call>\n<function=bash>\n<parameter=command>\nls\n</parameter>\n</function>\n</tool_call>', 'bash'],
    ['<|python_tag|>{"name": "bash", "parameters": {"command": "ls"}}', 'bash'],
    ['{"name": "requirement", "arguments": {"action": "list"}}', 'requirement'],
    ['```json\n{"name": "bash", "arguments": {"command": "ls"}}\n```', 'bash'],
  ]
  for (const [text, tool] of calls) assert.equal(writtenCall(text, tools), tool, text)
  for (const text of [
    '', 'Done. The lens has an f-number of 2.', 'I would call bash with {"command": "ls"}.', '{"name": "Cooke triplet", "arguments": {}}',
    '{"name": "bash"}', '[1, 2]', '<tool_call>{"name": "unknown", "arguments": {}}</tool_call>',
    'Qwen writes a call like this:\n```\n<tool_call>{"name": "bash", "arguments": {}}</tool_call>\n```\nThe server reads it.',
  ]) assert.equal(writtenCall(text, tools), undefined, text)
})

test('a tool name in another case means the one tool that has it', () => {
  assert.deepEqual(['Bash', 'READ', 'bash', 'run_shell'].map(name => meantTool(name, tools)), ['bash', 'read', 'bash', 'run_shell'])
  assert.equal(meantTool('read', ['Read', 'READ']), 'read', 'two tools could be meant')
})

test('an answer of thoughts alone is unusable only while the person waits for a word', async () => {
  const message = (role: string, text?: string, kind?: string) => ({ role, ...(kind === undefined ? {} : { source: { kind } }), content: text === undefined ? [] : [{ type: 'text', text }] })
  const end = async (messages: Request['messages'], ...blocks: { type: string; text?: string }[]) => {
    const chunks = async function* (): AsyncIterable<Chunk> {
      for (const block of blocks) yield { type: 'block-end', block }
      yield { type: 'finish', reason: { kind: 'stop' } }
    }
    let last: Chunk | undefined
    for await (const chunk of usableAnswer({ messages, tools: tools.map(name => ({ name })) }, chunks())) last = chunk
    return last?.reason?.failure?.code
  }
  const asked = message('user', 'Design a lens.', 'user')
  const thought = { type: 'reasoning', text: 'I should start.' }
  assert.equal(await end([asked], thought), 'EMPTY_RESPONSE')
  assert.equal(await end([asked, message('assistant'), message('tool', 'ok'), message('user', 'folder', 'runtime-context')], thought), 'EMPTY_RESPONSE')
  assert.equal(await end([asked], thought, { type: 'text', text: 'Yes.' }), undefined)
  // A lead that has answered may have nothing to add to a helper's late report.
  assert.equal(await end([asked, message('assistant', 'Done.'), message('user', 'Helper ended.', 'subagent')], thought), undefined)
  assert.equal(await end([asked], { type: 'tool-call' }), undefined)
})

test('a loop is steps that bring nothing new, not work and not waiting', () => {
  let id = 0
  let time = 0
  const run = (steps: { call: string; result?: string; ms?: number }[][], before: (step: number) => { type: string; data?: unknown } | undefined = () => undefined) => {
    const watch = new LoopWatch()
    watch.observe('s', { type: 'turn/start' })
    let ended: number | undefined
    steps.forEach((calls, step) => {
      if (ended === undefined && watch.stuck('s') !== undefined) ended = step
      const event = before(step)
      if (event !== undefined) watch.observe('s', event)
      for (const { call, result = 'same', ms = 10 } of calls) {
        const callId = String(id++)
        watch.observe('s', { type: 'tool/call', time, data: { callId, name: 'bash', arguments: call } })
        time += ms
        watch.observe('s', { type: 'tool/result', time, data: { message: { toolCallId: callId, content: [{ type: 'text', text: result }] } } })
      }
      watch.observe('s', { type: 'step/end' })
    })
    return ended
  }
  const steps = Array.from({ length: 40 }, (_, i) => i)
  assert.equal(run(steps.map(() => [{ call: 'a' }])), IDLE_STEPS + 1)
  assert.equal(run(steps.map(i => [{ call: 'abc'[i % 3]! }])), IDLE_STEPS + 3, 'a cycle of calls is a loop too')
  assert.equal(run(steps.map(() => Array(20).fill({ call: 'a' }))), IDLE_STEPS + 1, 'steps count, not calls')
  assert.equal(run(steps.map(i => [{ call: 'a', result: String(i) }])), undefined, 'the result changes')
  assert.equal(run(steps.map(i => [{ call: 'test' }, { call: `edit ${i}` }])), undefined, 'something else changes')
  assert.equal(run(steps.map(() => [{ call: 'a', ms: 30_000 }])), undefined, 'a wait')
  assert.equal(run(steps.map(() => [{ call: 'cat run.log\nsleep 2', ms: 2000 }])), undefined, 'a wait in short sleeps')
  assert.equal(run(steps.map(() => [{ call: 'a', result: 'half done\n[status: running]' }])), undefined, 'a background job that still runs')
  const same = steps.map(() => [{ call: 'a' }])
  const notice = (kind: string, text: string) => ({ type: 'user/message', data: { source: { kind }, content: [{ type: 'text', text }] } })
  assert.equal(run(same, step => (step === 10 ? { type: 'compaction/end' } : undefined)), 10 + IDLE_STEPS + 1, 'after the conversation was shortened, the model may look again')
  assert.equal(run(same, step => notice('subagent', `helper ${step} ended`)), undefined, 'helpers report one after the other')
  assert.equal(run(same, step => notice('repeat-tool-reminder', `consecutive_calls: ${step}`)), IDLE_STEPS + 1, 'a reminder of the loop is no news')
  assert.equal(run(same, step => (step === 10 ? notice('user', 'Go on.') : undefined)), 10 + IDLE_STEPS, 'the person said something')
})
