import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  BLOCKING_TOOLS, DENIAL_INFO, DENIAL_REASON, STAFF_DENIAL_INFO, decide, decideRole, installAutonomyGuard, policySources,
  type GuardContext,
} from '../../src/autonomy-guard.ts'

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

test('the guard reads the policy\'s mode at each question: the Kit file, the environment, an unreadable file', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'oso-guard-'))
  const settings = join(dir, 'settings.json')
  const env = { OS_OPTICS_USER_SETTINGS: settings }
  const sources = policySources(env)
  assert.equal(await sources.mode(), 'autonomous', 'no file: the default')
  writeFileSync(settings, JSON.stringify({ schema: 'os-optics-kit.settings', schema_version: 1, design_mode: 'user-directed' }))
  assert.equal(await sources.mode(), 'user-directed', 'a change with os-optics-kit mode applies at once')
  assert.equal(await policySources({ ...env, OS_OPTICS_DESIGN_MODE: '自主设计' }).mode(), 'autonomous')
  // An unreadable file: the default, as the Kit tells the agent (no older copy of the setting stands in).
  writeFileSync(settings, '{not json')
  assert.equal(await sources.mode(), 'autonomous')
})

test('staff are kept off the shared task board, whatever the mode; every other role keeps it', () => {
  for (const tool of ['team_task_create', 'team_task_get', 'team_task_list', 'team_task_update']) {
    const denied = decideRole(tool, 'os-optics-staff')
    assert.equal(denied.kind, 'deny', tool)
    assert.deepEqual(denied.kind === 'deny' && denied.info, STAFF_DENIAL_INFO)
    for (const preset of ['os-optics-lead', 'os-optics-commander', 'os-optics-secretary', 'standard', undefined]) {
      assert.deepEqual(decideRole(tool, preset), { kind: 'allow' }, `${preset} ${tool}`)
    }
  }
  assert.deepEqual(decideRole('read', 'os-optics-staff'), { kind: 'allow' })
})

/** A fake runtime with the real waterfall shape: the guard runs first; `next()` reaches the rest of the chain. */
function harness(mode: () => 'autonomous' | 'user-directed') {
  let listener: Parameters<GuardContext['on']>[1] | undefined
  let options: { prepend?: boolean } | undefined
  const ctx: GuardContext = { on: (_event, l, o) => { listener = l; options = o } }
  installAutonomyGuard(ctx, { mode: async () => mode(), presetOf: agent => (agent as { preset?: string }).preset })
  assert.equal(options?.prepend, true, 'the guard runs before every other gate')
  let reached = 0
  return {
    reached: () => reached,
    call: (name: string, preset?: string) =>
      listener!({ name, agent: { preset } }, async () => { reached += 1; return { kind: 'allow' } }),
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

test('a staff member\'s board call is denied before the rest of the chain runs; the lead\'s goes through', async () => {
  const h = harness(() => 'user-directed')
  const denied = await h.call('team_task_list', 'os-optics-staff')
  assert.equal(denied.kind, 'deny')
  assert.equal(h.reached(), 0)
  assert.deepEqual(await h.call('team_task_list', 'os-optics-lead'), { kind: 'allow' })
  assert.equal(h.reached(), 1)
})

test('the blocking tool list is the question tool', () => {
  assert.deepEqual([...BLOCKING_TOOLS], ['ask_user_question'])
})
