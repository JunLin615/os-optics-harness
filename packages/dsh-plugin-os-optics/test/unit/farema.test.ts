import { test } from 'node:test'
import assert from 'node:assert/strict'
import { installAutonomyGuard, policySources, type GuardContext } from '../../src/autonomy-guard.ts'
import { DEFAULT_POLICY, FAREMA_ENV, SHELL_TRIAL, installTrial, readTrial, trialText } from '../../src/farema.ts'

const digest = [
  "820938d946a424aae2e20e58d80d12fad85bb5e1cb7117627ac2da2c34ba6fc1",
  "f7d08a297b69b44143a9a8247ef342671f8799e434a7dcb623f424b350bf4cd4",
  "b1c5f87bc5a1af22f7a188333684f95d8286363fd5eb5300f317d9db86087a1a",
  "b2042860f1e72d431981dce0a658b897604ee67913818df50286291059b79c4b"
]
const profile = (params: object) => readTrial({ [FAREMA_ENV]: JSON.stringify(params) })!

test('FAREMA matches the four Kit digests and masks team controls only outside the architecture', () => {
  assert.equal(readTrial({}), undefined)
  assert.deepEqual(profile({}).effective, DEFAULT_POLICY)
  const assignments = [{ team_arch: 'off' }, { team_arch: 'conventional_ma' }, {}, { mission_review: 'full_history' }]
  assert.deepEqual(assignments.map(settings => profile(settings).sha256), digest)
  assert.deepEqual(profile(assignments[3]!).effective, { ...profile({}).effective, mission_review: 'full_history' })
  assert.equal(readTrial({ [FAREMA_ENV]: '\ufeff{ "unattended": true }' })?.sha256, digest[2])
  for (const params of assignments.slice(0, 2)) {
    const t = profile(params)
    assert.equal(t.requested.host_guard, true)
    assert.equal(t.effective.host_guard, false)
    assert.equal(t.effective.mission_review, 'off')
    assert.equal(t.effective.unattended, true)
  }
})

test('FAREMA rejects malformed JSON, non-booleans, unknown values, escaped duplicates and typos', () => {
  for (const raw of ['', '{', 'true', 'null', '[]', '{"hostguard":false}', '{"unattended":"true"}',
    '{"team_arch":"team"}', '{"optical_review":1}', '{"mission_review":false}', '{"role_isolation":null}',
    '{"team_arch":{"x":true}}', '{"__proto__":{}}', '{"host_guard":true,"host_gu\\u0061rd":false}']) {
    assert.throws(() => readTrial({ [FAREMA_ENV]: raw }), /OS_OPTICS_FAREMA/)
  }
})

test('FAREMA forwards the requested snapshot to shells and effective guidance to the prompt', () => {
  const t = profile({ team_arch: 'off' })
  let env: Record<string, string> = {}
  let guidance = ''
  const child = {
    shellEnv: { register(c: { resolve(): Record<string, string> }) { env = c.resolve() } },
    systemPrompt: { section(c: { text(): string }) { guidance = c.text() } },
  }
  installTrial({ inject: (_names: string[], callback: (tools: unknown) => void) => callback(child) } as unknown as Parameters<typeof installTrial>[0], t)
  assert.ok(SHELL_TRIAL.startsWith('DSH_'))
  assert.deepEqual(JSON.parse(env[SHELL_TRIAL]!), t.requested)
  assert.equal(guidance, trialText(t))
  assert.match(guidance, /Work alone/)
})

function gate(params: object, preset = 'os-optics-lead') {
  const env = { [FAREMA_ENV]: JSON.stringify(params), OS_OPTICS_DESIGN_MODE: 'autonomous' }
  let run: Parameters<GuardContext['on']>[1] | undefined
  // The guard also takes `user-questions/request` (computer-use approvals); these tests read the tool gate only.
  installAutonomyGuard({ on: (event: string, listener: unknown) => {
    if (event === 'tools/pre-execute') run = listener as typeof run
  } } as GuardContext, policySources(env, () => preset))
  return async (tool: string, args: object = {}) =>
    (await run!({ name: tool, arguments: args, agent: {} }, async () => ({ kind: 'allow' }))).kind
}

test('FAREMA L0 blocks all built-in helper routes while L1 can still share ordinary work', async () => {
  const solo = gate({ team_arch: 'off' })
  const conventional = gate({ team_arch: 'conventional_ma' })
  for (const name of ['subagent', 'subagent_fork', 'workflow', 'team_task_create', 'send_message', 'wait_agent']) {
    assert.equal(await solo(name), 'deny', name)
    assert.equal(await conventional(name), 'allow', name)
  }
  for (const name of ['bash', 'pwsh', 'read', 'run_code']) assert.equal(await solo(name), 'allow')
  assert.equal(await conventional('subagent', { agent_preset: 'os-optics-commander' }), 'deny')
  assert.equal(await solo('ask_user_question'), 'deny')
  assert.equal(await conventional('ask_user_question'), 'deny')
})

test('FAREMA question, board, secretary, private methods and reminder controls are independent', async () => {
  const silent = gate({ host_guard: false }, 'os-optics-staff')
  assert.equal(await silent('ask_user_question'), 'deny')
  assert.equal(await silent('team_task_list'), 'deny')
  assert.equal(await gate({ role_isolation: false }, 'os-optics-staff')('team_task_list'), 'allow')
  assert.equal(await gate({ unattended: false })('ask_user_question'), 'allow')
  assert.equal(await gate({ secretary_handoff: false })('subagent', { agent_preset: 'os-optics-secretary' }), 'deny')
  assert.equal(await gate({ task_persistence: false })('subagent', { agent_preset: 'os-optics-secretary' }), 'allow')
  assert.match(trialText(profile({ method_inheritance: false })), /private methods/)
})
