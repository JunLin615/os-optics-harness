import { test } from 'node:test'
import assert from 'node:assert/strict'
import { IDLE_STEPS, LoopWatch } from '../../src/weak-model.ts'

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
  assert.equal(run(steps.map(() => [{ call: 'a', result: 'half done\n[status: running]' }])), undefined, 'a background job that still runs')
  const same = steps.map(() => [{ call: 'a' }])
  const notice = (kind: string, text: string) => ({ type: 'user/message', data: { source: { kind }, content: [{ type: 'text', text }] } })
  assert.equal(run(same, step => (step === 10 ? { type: 'compaction/end' } : undefined)), 10 + IDLE_STEPS + 1, 'after the conversation was shortened, the model may look again')
  assert.equal(run(same, step => notice('subagent', `helper ${step} ended`)), undefined, 'helpers report one after the other')
  assert.equal(run(same, step => notice('repeat-tool-reminder', `consecutive_calls: ${step}`)), IDLE_STEPS + 1, 'a reminder of the loop is no news')
  assert.equal(run(same, step => (step === 10 ? notice('user', 'Go on.') : undefined)), 10 + IDLE_STEPS, 'the person said something')
})
