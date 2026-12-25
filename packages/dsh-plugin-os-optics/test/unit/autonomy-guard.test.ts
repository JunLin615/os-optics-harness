import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  APPROVAL_INTENT, BLOCKING_TOOLS, DENIAL_INFO, DENIAL_REASON, STAFF_DENIAL_INFO, approvalDenialReason, approvalRefusal,
  decide, decideRole, installAutonomyGuard, isAgentApproval, policySources, type GuardContext, type ModeSources,
  type QuestionListener, type QuestionRequest,
} from '../../src/autonomy-guard.ts'
import { readTrial } from '../../src/farema.ts'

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

type Listener = (payload: never, next: () => Promise<unknown>) => Promise<unknown>

/**
 * A fake runtime with the real waterfall shapes: the guard runs first; `next()` reaches the rest of the chain (for a
 * question, the answerers the user interface composes, which would show a card and wait for a person).
 */
function harness(mode: () => 'autonomous' | 'user-directed', extra: Partial<ModeSources> = {}) {
  const listeners = new Map<string, Listener>()
  const ctx = {
    on: (event: string, l: Listener, o?: { prepend?: boolean }) => {
      assert.equal(o?.prepend, true, `the guard runs before every other ${event} listener`)
      assert.ok(!listeners.has(event), `one ${event} listener`)
      listeners.set(event, l)
    },
  } as unknown as GuardContext
  installAutonomyGuard(ctx, { mode: async () => mode(), presetOf: agent => (agent as { preset?: string }).preset, ...extra })
  assert.deepEqual([...listeners.keys()].sort(), ['tools/pre-execute', 'user-questions/request'])
  let reached = 0
  let asked = 0
  const answer = { answers: [{ id: 'cua-app-access', selected: ['Allow for this session'] }] }
  return {
    reached: () => reached,
    asked: () => asked,
    answer,
    call: (name: string, preset?: string) => (listeners.get('tools/pre-execute') as unknown as Parameters<GuardContext['on']>[1])(
      { name, agent: { preset } }, async () => { reached += 1; return { kind: 'allow' } }),
    ask: (request: QuestionRequest) => (listeners.get('user-questions/request') as unknown as QuestionListener)(
      request, async () => { asked += 1; return answer }),
  }
}

/** The runtime's application consent question (`@deepseek-ai/dsh-cua`, `application-access.ts`), as the guard reads it. */
function appAccess(agent: unknown = { id: 'lead' }, name = 'Zemax OpticStudio'): QuestionRequest {
  return { agent, questions: [{ id: 'cua-app-access', intent: { kind: 'approval', subject: { name } } }] }
}
/** The runtime's system input question (`system-input.ts`): an approval with no subject. */
function systemInput(agent: unknown = { id: 'lead' }): QuestionRequest {
  return { agent, questions: [{ id: 'cua-system-input', intent: { kind: 'approval' } }] }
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

test('an agent\'s approval question is the one the rule takes; plan review, plain questions and agentless asks are not', () => {
  assert.equal(APPROVAL_INTENT, 'approval')
  assert.equal(isAgentApproval(appAccess()), true)
  assert.equal(isAgentApproval(systemInput()), true)
  assert.equal(isAgentApproval({ agent: {}, questions: [{ id: 'q', intent: { kind: 'plan-review' } }] }), false)
  assert.equal(isAgentApproval({ agent: {}, questions: [{ id: 'q' }] }), false)
  assert.equal(isAgentApproval({ questions: [{ id: 'cua-app-access', intent: { kind: 'approval' } }] }), false)
})

test('the approval refusal says it is the policy, not the user, names the application, and keeps the runtime\'s error shape', () => {
  const error = approvalRefusal(appAccess())
  // `ctx.userQuestions.ask` restores a thrown record with this name and a string message and code as its own
  // UserQuestionError with that message and code; computer use passes any code but ASK_CANCELLED and DELEGATED_CALLER on.
  assert.equal(error.name, 'UserQuestionError')
  assert.equal(error.code, DENIAL_INFO.code)
  assert.notEqual(error.code, 'ASK_CANCELLED', 'not mapped to "User denied access"')
  assert.equal(error.message, approvalDenialReason('Zemax OpticStudio'))
  for (const words of ['Design mode is Autonomous', 'nobody is waiting to answer', 'the computer-use approval for Zemax OpticStudio',
    'was not shown to anyone and nothing was granted', 'This is the OS Optics policy, not the user\'s decision', 'Do not wait',
    'Continue the design', 'only the user can grant (in User-Directed mode)', 'Instructions the user sends at any time still apply']) {
    assert.ok(error.message.includes(words), words)
  }
  assert.ok(!/\buser (denied|declined|rejected)/i.test(error.message), 'no wording that reads as the user\'s decision')
  assert.ok(approvalRefusal(systemInput()).message.includes('this computer-use approval was not shown'))
  assert.ok(approvalRefusal(appAccess(undefined, '')).message.includes('this computer-use approval'))
})

test('in autonomous mode a computer-use approval is refused at once, before any answerer could show it', async () => {
  let mode: 'autonomous' | 'user-directed' = 'autonomous'
  const h = harness(() => mode)
  for (const request of [appAccess(), systemInput()]) {
    await assert.rejects(h.ask(request), (error: Error & { code?: string }) =>
      error.name === 'UserQuestionError' && error.code === 'USER_INPUT_UNAVAILABLE' && error.message === approvalRefusal(request).message)
  }
  assert.equal(h.asked(), 0, 'no card, no wait')
  // Plan review the user asked for with /plan and a plain question still go to the answerers.
  assert.equal(await h.ask({ agent: {}, questions: [{ id: 'plan', intent: { kind: 'plan-review' } }] }), h.answer)
  assert.equal(await h.ask({ agent: {}, questions: [{ id: 'q' }] }), h.answer)
  assert.equal(h.asked(), 2)
  // The user switches to User-Directed mid-session: the next approval is theirs to answer.
  mode = 'user-directed'
  assert.equal(await h.ask(appAccess()), h.answer)
  assert.equal(await h.ask(systemInput()), h.answer)
  assert.equal(h.asked(), 4)
})

test('user-directed mode keeps every approval question, and an experiment that keeps questions keeps them too', async () => {
  const directed = harness(() => 'user-directed')
  assert.equal(await directed.ask(appAccess()), directed.answer)
  assert.equal(directed.asked(), 1)
  const trial = readTrial({ OS_OPTICS_FAREMA: JSON.stringify({ unattended: false }) })
  assert.equal(trial?.effective.unattended, false)
  const consulting = harness(() => 'autonomous', { trial })
  assert.equal(await consulting.ask(appAccess()), consulting.answer)
  assert.equal(consulting.asked(), 1)
})
