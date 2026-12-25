import { test } from 'node:test'
import assert from 'node:assert/strict'
import { waitingMessages } from '../../src/client/waiting-message.ts'

const message = (id: string, source: object = { kind: 'user', rpcId: `rpc-${id}` }) => ({ id, source, role: 'user', content: [] })
const read = (next: { turn?: object[]; step?: object[] }, running: boolean, pending: object[] = []) =>
  waitingMessages({ 'next-turn': next.turn ?? [], 'next-step': next.step ?? [] } as never, pending as never, running)

test('during a turn only the user\'s queued messages wait, oldest first', () => {
  const notice = message('n', { kind: 'subagent-settled' })
  assert.deepEqual(read({ turn: [message('a'), notice, message('b')], step: [message('sent')] }, true), ['a', 'b'])
  assert.deepEqual(waitingMessages(undefined, [], true), [])
})

test('after a stop a message sent into the turn was not read either, and is read first', () => {
  assert.deepEqual(read({ turn: [message('a')], step: [message('sent')] }, false), ['sent', 'a'])
})

test('the message that opens a turn is on its way, not waiting', () => {
  assert.deepEqual(read({ turn: [message('a')] }, false, [{ requestId: 'rpc-a', placement: 'transcript' }]), [])
  assert.deepEqual(read({ turn: [message('a')] }, true, [{ requestId: 'rpc-a', placement: 'queued' }]), ['a'])
})
