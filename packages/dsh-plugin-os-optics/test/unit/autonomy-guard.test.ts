import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  BLOCKING_TOOLS, DENIAL_INFO, DENIAL_REASON, decide, installAutonomyGuard, modeInForce, type GuardContext,
} from '../../src/autonomy-guard.ts'

const none = () => undefined

test('autonomous denies the blocking question tool and nothing else', () => {
  assert.deepEqual(decide('ask_user_question', 'autonomous'), { kind: 'deny', reason: DENIAL_REASON, info: DENIAL_INFO })
  for (const tool of ['bash', 'subagent', 'run_code', 'exit_plan_mode', 'todo_write', 'read']) {
    assert.deepEqual(decide(tool, 'autonomous'), { kind: 'allow' }, tool)
  }
})

test('user-directed keeps the question tool', () => {
  assert.deepEqual(decide('ask_user_question', 'user-directed'), { kind: 'allow' })
})

test('the denial tells the model to decide and continue, and keeps the user in charge', () => {
  for (const words of ['nobody is waiting to answer', 'Do not wait', 'record it as an assumption', 'continue the design',
    'helper', 'only an action the user alone may authorise', 'Instructions the user sends at any time still apply']) {
    assert.ok(DENIAL_REASON.includes(words), words)
  }
})

test('mode in force: env override, then the synced mode; before the first sync, the file, then the saved value', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'oso-guard-'))
  const settings = join(dir, 'settings.json')
  const env = { OS_OPTICS_USER_SETTINGS: settings }
  // No file: autonomous, whatever the header saved (the first sync resets the header to the default).
  assert.equal(await modeInForce({ env, synced: none, saved: none }), 'autonomous')
  assert.equal(await modeInForce({ env, synced: none, saved: () => 'user-directed' }), 'autonomous')
  writeFileSync(settings, JSON.stringify({ schema: 'os-optics-kit.settings', schema_version: 1, design_mode: 'user-directed' }))
  assert.equal(await modeInForce({ env, synced: none, saved: none }), 'user-directed')
  // A readable file decides over the header's saved value, as the first sync does.
  assert.equal(await modeInForce({ env, synced: none, saved: () => 'autonomous' }), 'user-directed')
  writeFileSync(settings, JSON.stringify({ schema: 'os-optics-kit.settings', schema_version: 1 }))
  assert.equal(await modeInForce({ env, synced: none, saved: () => 'user-directed' }), 'autonomous')
  // Once synced, the synced mode decides.
  assert.equal(await modeInForce({ env, synced: () => 'user-directed', saved: () => 'autonomous' }), 'user-directed')
  assert.equal(await modeInForce({ env: { ...env, OS_OPTICS_DESIGN_MODE: '自主设计' }, synced: () => 'user-directed', saved: none }),
    'autonomous')
  // A value that is not a mode is ignored, as the Kit does.
  assert.equal(await modeInForce({ env: { ...env, OS_OPTICS_DESIGN_MODE: 'auto' }, synced: () => 'user-directed', saved: none }),
    'user-directed')
  // An unreadable file: the header's saved value stands in, else autonomous.
  writeFileSync(settings, '{not json')
  assert.equal(await modeInForce({ env, synced: none, saved: none }), 'autonomous')
  assert.equal(await modeInForce({ env, synced: none, saved: () => 'user-directed' }), 'user-directed')
})

/** A fake runtime with the real waterfall shape: the guard runs first; `next()` reaches the rest of the chain. */
function harness(mode: () => 'autonomous' | 'user-directed') {
  let listener: Parameters<GuardContext['on']>[1] | undefined
  let options: { prepend?: boolean } | undefined
  const ctx: GuardContext = { on: (_event, l, o) => { listener = l; options = o } }
  installAutonomyGuard(ctx, { env: {}, synced: mode, saved: none })
  assert.equal(options?.prepend, true, 'the guard runs before every other gate')
  let reached = 0
  return {
    reached: () => reached,
    call: (name: string) => listener!({ name }, async () => { reached += 1; return { kind: 'allow' } }),
  }
}

test('a deliberate question in autonomous mode is denied before the rest of the chain runs', async () => {
  let mode: 'autonomous' | 'user-directed' = 'autonomous'
  const h = harness(() => mode)
  assert.deepEqual(await h.call('ask_user_question'), { kind: 'deny', reason: DENIAL_REASON, info: DENIAL_INFO })
  assert.equal(h.reached(), 0)
  assert.deepEqual(await h.call('bash'), { kind: 'allow' })
  assert.equal(h.reached(), 1)
  // The user switches to User-Directed mid-session: the next question goes through.
  mode = 'user-directed'
  assert.deepEqual(await h.call('ask_user_question'), { kind: 'allow' })
  assert.equal(h.reached(), 2)
})

test('the blocking tool list is the question tool', () => {
  assert.deepEqual([...BLOCKING_TOOLS], ['ask_user_question'])
})
