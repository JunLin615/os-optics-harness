import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { HISTORY_ENV, readHistory } from '../../src/team-control/history.ts'
import { sha256 } from '../../src/team-control/canonical.ts'
import { shared } from '../../src/run-observation/sanitize.ts'

test('only one matching brief and complete, ordered pairs enter a managed root', t => {
  const dir = mkdtempSync(join(tmpdir(), 'oso-history-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const cwd = join(dir, 'workspace')
  mkdirSync(cwd)
  const task = 'Read once.'
  const user = { role: 'user', text: task }
  const result = { role: 'tool', id: 'r1', name: 'read', text: 'private evidence' }
  const second = { ...result, id: 'r2', is_error: true }
  const assistant = { role: 'assistant', calls: [result, second].map(({ id, name }) => ({ id, name, arguments: {} })) }
  const valid = [user, assistant, result, second]
  const check = (messages: unknown[], managed = true, location = dir) => {
    const file = join(location, 'history.json')
    const data = JSON.stringify({ schema: 'os-optics.run-history.v1', messages })
    writeFileSync(file, data)
    const env: NodeJS.ProcessEnv = { [HISTORY_ENV]: file }
    const history = readHistory(env, managed, cwd, task, { provider: 'mock', model: 'local' })!
    assert.equal(env[HISTORY_ENV], undefined)
    assert.equal(history.receipt.sha256, sha256(data))
    const receipt = shared('history-loaded', history.receipt)
    assert.deepEqual(receipt.ids, history.receipt.ids)
    assert.doesNotMatch(JSON.stringify(receipt), /private evidence/)
    return history
  }
  assert.equal(check(valid).receipt.messages, 4)
  assert.throws(() => check(valid, false), /RUN_HISTORY_INVALID/)
  assert.throws(() => check(valid, true, cwd), /RUN_HISTORY_INVALID/)
  for (const messages of [
    [user, assistant, result], [user, assistant, second, result], [...valid, user], [...valid, assistant, result, second],
    [{ ...user, text: 'A different task' }, ...valid.slice(1)], [user, { ...assistant, reasoning: 'hidden' }, result, second],
    [user, assistant, { ...result, name: 'write' }, second], [user, assistant, result, { ...second, permissions: true }],
  ]) assert.throws(() => check(messages), /RUN_HISTORY_INVALID/)
})
