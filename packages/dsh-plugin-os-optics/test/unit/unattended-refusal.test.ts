/** What an agent reads when the sandbox blocked it and nobody can approve wider access (os-optics-harness#7). */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { NOBODY_ASKED, NOBODY_ASKED_TOOL, NO_WIDER_ACCESS, installUnattendedRefusal, refusalDecision, type RefusalContext } from '../../src/unattended-refusal.ts'

const text = (value: string) => [{ type: 'text', text: value }]
const INVITATION = '[sandbox: escalation available — retry this exact command once with sandbox_permissions (the narrowest wider mode that suffices) + justification; the approval prompt asks the user]'
const DENIED = '[sandbox: file access denied under workspace-write mode]'
const bash = { name: 'bash', arguments: { command: 'printf x > ../x' }, agent: { session: 's' } }
const ran = { isError: false, content: text(`sh: ../x: Read-only file system\n${DENIED}\n${INVITATION}`) }
const refused = (code: string, value: string) => ({ isError: true, content: text(value), error: { info: { name: 'SandboxEscalationError', code } } })

test('a blocked command says that nobody can approve more, and keeps its own output', () => {
  const decision = refusalDecision(bash, ran, { kind: 'accept' })
  assert.deepEqual(decision, { kind: 'accept', content: text(`sh: ../x: Read-only file system\n${DENIED}\n${NO_WIDER_ACCESS}`) })
  // What another listener made of the result is what counts.
  const rewritten = refusalDecision(bash, ran, { kind: 'accept', content: text('Choose a requirement.'), additionalContexts: [1] })
  assert.deepEqual(rewritten, { kind: 'accept', content: text('Choose a requirement.'), additionalContexts: [1] })
})

test('a refused request and a blocked file write stay errors with their code', () => {
  const rejected = refused('SANDBOX_ESCALATION_REJECTED', 'the user rejected escalating this command to "danger-full-access"; it stays denied, so stop and explain')
  const wider = { ...bash, arguments: { ...bash.arguments, sandbox_permissions: 'danger-full-access', justification: 'why' } }
  assert.deepEqual(refusalDecision(wider, rejected, { kind: 'accept' }),
    { kind: 'block', feedback: text(NOBODY_ASKED), info: { name: 'SandboxEscalationError', code: 'SANDBOX_ESCALATION_REJECTED' } })
  const write = { ...bash, name: 'write', arguments: { file_path: '/x' } }
  assert.deepEqual(refusalDecision(write, refused('FS_SANDBOX_DENIED', `${DENIED}\n${INVITATION}`), { kind: 'accept' }).feedback,
    text(`${DENIED}\n${NO_WIDER_ACCESS}`))
  const blocked = { kind: 'block', feedback: text('Choose a requirement.') }
  assert.equal(refusalDecision(bash, rejected, blocked), blocked)
})

test('a tool that needs approval for every call is not told to run without a parameter it does not have', () => {
  const manager = { ...bash, name: 'plugin_manager', arguments: { action: 'list_plugins' } }
  const rejected = refused('SANDBOX_ESCALATION_REJECTED', 'the user rejected escalating this plugin management operation to "danger-full-access"')
  assert.deepEqual(refusalDecision(manager, rejected, { kind: 'accept' }).feedback, text(NOBODY_ASKED_TOOL))
  // The runtime's own approval gate, for a tool an installed plugin guards.
  const gated = { isError: true, content: text('Error: the user rejected tool "deploy"'), error: { info: { name: 'ApprovalError', code: 'APPROVAL_REJECTED' } } }
  assert.deepEqual(refusalDecision({ ...bash, name: 'deploy', arguments: {} }, gated, { kind: 'accept' }),
    { kind: 'block', feedback: text(NOBODY_ASKED_TOOL), info: { name: 'ApprovalError', code: 'APPROVAL_REJECTED' } })
})

test('nothing else changes: other results, a file that contains the words, and a conversation that asks', async () => {
  const accept = { kind: 'accept' }
  assert.equal(refusalDecision(bash, { isError: false, content: text('done') }, accept), accept)
  assert.equal(refusalDecision(bash, refused('ENOENT', INVITATION), accept), accept)
  assert.equal(refusalDecision({ ...bash, name: 'read', arguments: { file_path: 'notes.md' } }, { isError: false, content: text(INVITATION) }, accept), accept)
  let listener: ((exec: typeof bash, result: typeof ran, next: () => Promise<typeof accept>) => Promise<{ kind: string }>) | undefined
  installUnattendedRefusal({ inject: (names, callback) => {
    assert.deepEqual(names, ['approval'])
    callback({ approval: { effectivePolicy: session => (session === 's' ? 'never' : 'ask') }, on: (_event, given, options) => { assert.equal(options?.prepend, true); listener = given as typeof listener } })
  } } satisfies RefusalContext)
  assert.notEqual(await listener!(bash, ran, async () => accept), accept)
  assert.equal(await listener!({ ...bash, agent: { session: 'asks' } }, ran, async () => accept), accept)
})
