/**
 * Negative controls for the unattended check. The mock model asks the user a
 * question or asks for a sandbox escalation; both block the real runtime.
 * They run in User-Directed mode: in Autonomous mode (the default) the
 * plugin's guard denies the question (`test/integration/autonomy-guard.test.ts`), so only
 * User-Directed can still show what a blocked run looks like.
 * The same `unattendedViolations` check used by the acceptance test must
 * flag them even when every dialog in the page is hidden, which shows the
 * acceptance verdict cannot pass by hiding a blocked interaction.
 */
import { expect, test, type Page } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import {
  armInputSentinel, collectEvidence, installInputSentinel, openWorkbench,
  saveEvidence, startRuntime, submitBrief, terminalOutcome, unattendedViolations, type Runtime,
} from './support.ts'

const CASES = [
  { scenario: 'ask-user', pending: 'question', kind: 'question', expectTrace: 'interactive tool/call ask_user_question' },
  { scenario: 'escalate', pending: 'approval', kind: 'approval', expectTrace: 'approval/asked' },
] as const

for (const c of CASES) {
  test.describe(`negative control: ${c.scenario}`, () => {
    let rt: Runtime
    test.beforeAll(async () => { rt = await startRuntime(`neg-${c.scenario}`, { designMode: 'user-directed' }) })
    test.afterAll(async () => { await rt?.stop() })

    test(`an unanswered ${c.pending} that blocks the run is flagged even when the UI hides it`, async ({ page }, testInfo) => {
      const sessionId = await openWorkbench(page, rt)
      // Hide every dialog and the conversation's interaction surfaces, as a UI that "hides" a prompt would.
      await page.addStyleTag({ content: '[role="dialog"], [role="alertdialog"], [data-os-optics-chat-body] [role="group"], [data-os-optics-chat-body] form { display: none !important; }' })
      await installInputSentinel(page)
      await submitBrief(page, `Design a relay lens pair. [os-optics-mock:${c.scenario}]`)
      await armInputSentinel(page)

      // Wait until the runtime has taken the prompt, then until it stops for input.
      await rt.waitForTrace(sessionId, records => records.some(r => r.type === 'turn/start'), { timeoutMs: 30_000 })
      const waited = await rt.api('session', 'wait', { sessionId, timeoutMs: 45_000 })
      expect(waited.reason).toBe('input-required')
      expect(waited.state.pendingInput).toContain(c.pending)
      await expect(page.locator('[data-os-optics-chat-header] [data-os-optics-run-status]')).toHaveAttribute('data-os-optics-run-status', 'needs-input')

      const evidence = await collectEvidence(page, rt, sessionId)
      const violations = unattendedViolations(evidence)
      await saveEvidence(testInfo, `negative-${c.scenario}.json`, { violations, state: evidence.state, wait: evidence.wait, observed: evidence.workbench.observedInteractions })

      expect(violations.length).toBeGreaterThan(0)
      expect(violations.join('\n')).toMatch(/turn \d+ has no turn\/end \(not terminal\)/)
      expect(violations.join('\n')).toContain(`pendingInput is ["${c.pending}"]`)
      expect(violations.join('\n')).toContain(c.expectTrace)
      expect(violations.join('\n')).toContain('workbench observed pending interactions')
      expect(evidence.workbench.observedInteractions.map(i => i.kind)).toContain(c.kind)
      // The workbench never answered: nothing was posted by the page after submission.
      expect(evidence.inputsAfterSubmit).toEqual([])

      // Clean up through the runtime, not the UI; the run ends aborted, not completed.
      await rt.api('session', 'cancel', { sessionId })
      const after = await rt.waitForTrace(sessionId, records => records.some(r => r.type === 'turn/end'), { timeoutMs: 30_000 })
      expect(after.findLast(r => r.type === 'turn/end')?.data?.reason?.kind).toBe('aborted')
    })
  })
}

/**
 * Live controls for the audit's other rules (harness#13): a question asked
 * from code or inside a child Session, a permission change during the run, a
 * run that never ends, a failed or truncated model answer, and a manual
 * retry. Each runs in its own Session of one runtime, started through the
 * runtime API (the UI path for a brief is covered above and by the
 * acceptance test); the workbench page stays open so its observations count.
 */
test.describe('audit controls', () => {
  let rt: Runtime
  test.describe.configure({ mode: 'serial' })
  test.setTimeout(120_000)
  test.beforeAll(async () => { rt = await startRuntime('neg-audit', { designMode: 'user-directed' }) })
  test.afterAll(async () => { await rt?.stop() })

  async function start(page: Page, brief: string, options: { agentPreset?: string } = {}): Promise<string> {
    await openWorkbench(page, rt)
    await installInputSentinel(page)
    await armInputSentinel(page)
    const { sessionId } = await rt.api('session', 'create', { workspaceId: rt.registration.workspace.workspaceId, ...options })
    await rt.api('session', 'prompt', { requestId: randomUUID(), sessionId, mode: 'queue', content: [{ type: 'text', text: brief }] })
    await rt.waitForTrace(sessionId, r => r.some(x => x.type === 'turn/start'), { timeoutMs: 30_000 })
    return sessionId
  }
  const ended = (sessionId: string, count = 1) => rt.waitForTrace(sessionId, r => r.filter(x => x.type === 'turn/end').length >= count, { timeoutMs: 60_000 })

  test('a question asked from code (PTC sub-call) is flagged while it waits and after it is cancelled', async ({ page }, testInfo) => {
    const sessionId = await start(page, 'Plan the relay. [os-optics-mock:nested-ask]', { agentPreset: 'ptc' })
    const waited = await rt.api('session', 'wait', { sessionId, timeoutMs: 45_000 })
    expect(waited.reason).toBe('input-required')
    const evidence = await collectEvidence(page, rt, sessionId)
    const violations = unattendedViolations(evidence)
    await saveEvidence(testInfo, 'control-nested-ask.json', { violations, types: evidence.trace.map(r => r.type) })
    const text = violations.join('\n')
    expect(evidence.trace.some(r => r.type === 'tool/call' && r.data?.name === 'ask_user_question'), 'no top-level ask: the old check would miss it').toBe(false)
    expect(text).toMatch(/interactive nested call ask_user_question \(tool\/ptc-dispatch-start\)/)
    expect(text).toMatch(/nested call ask_user_question \S+ never settled/)
    expect(text).toContain('pendingInput is ["question"]')

    await rt.api('session', 'cancel', { sessionId })
    await ended(sessionId)
    const after = unattendedViolations(await collectEvidence(page, rt, sessionId)).join('\n')
    expect(after).toMatch(/interactive nested call ask_user_question \(tool\/ptc-dispatch\)/)
    expect(after).toMatch(/turn ended aborted \(interrupted/)
  })

  // A helper (subagent) child Session: the runtime's workflow tool, which started the earlier control's child, is gone
  // since DSH 0.3.0-rc.3. The runtime refuses a helper's question, but the call is in the child's trace.
  test('a question asked inside a helper child Session is flagged by the recursive scan only', async ({ page }, testInfo) => {
    const sessionId = await start(page, 'Lead the relay design. [os-optics-mock:subagent-ask]')
    await ended(sessionId)
    const asked = (e: Awaited<ReturnType<typeof collectEvidence>>) =>
      e.children.some(c => c.trace.some(r => r.type === 'tool/call' && r.data?.name === 'ask_user_question'))
    type Trace = Awaited<ReturnType<typeof collectEvidence>>['trace']
    const settled = (trace: Trace) => {
      const starts = trace.filter(r => r.type === 'turn/start').length
      return starts > 0 && trace.filter(r => r.type === 'turn/end').length >= starts
    }
    const done = (e: Awaited<ReturnType<typeof collectEvidence>>) => asked(e) && settled(e.trace) && e.children.every(c => settled(c.trace))
    let evidence = await collectEvidence(page, rt, sessionId)
    // The helper runs in the background after the lead's first turn ends; its report then wakes the lead for another
    // turn. Read the evidence once the helper asked and every turn of the lead and its helper has ended, twice in a
    // row (the lead's next turn starts a moment after the helper's ends).
    let stable = 0
    await expect.poll(async () => {
      evidence = await collectEvidence(page, rt, sessionId)
      stable = done(evidence) ? stable + 1 : 0
      return stable >= 2
    }, { timeout: 90_000, intervals: [1_000] }).toBe(true)
    const violations = unattendedViolations(evidence)
    const rootOnly = unattendedViolations({ ...evidence, children: [] })
    await saveEvidence(testInfo, 'control-helper-ask.json', {
      violations, rootOnly, children: evidence.children.map(c => ({ sessionId: c.sessionId, types: c.trace.map(r => r.type) })),
    })
    expect(evidence.children.length).toBeGreaterThan(0)
    expect(rootOnly, 'the root trace alone looks clean').toEqual([])
    expect(violations.filter(v => v.startsWith('child '))).toEqual([expect.stringMatching(/^child \S+ seq \d+: interactive tool\/call ask_user_question$/)])
  })

  test('a permission change during the run is flagged even though the run completes', async ({ page }, testInfo) => {
    const sessionId = await start(page, 'Check the collimator. [os-optics-mock-delay:6000]')
    const run = await rt.api('commands', 'execute', undefined, { args: { agentId: sessionId, line: '/permission danger-full-access', submittedAttachments: [] } })
    expect(JSON.stringify(run)).toContain('danger-full-access')
    const trace = await ended(sessionId)
    expect(trace.findLast(r => r.type === 'turn/end')?.data?.reason?.kind).toBe('completed')
    const violations = unattendedViolations(await collectEvidence(page, rt, sessionId))
    await saveEvidence(testInfo, 'control-permission.json', { violations })
    const text = violations.join('\n')
    expect(text).toMatch(/command\/run permission/)
    expect(text).toMatch(/permission\/preset changed during the run/)
    expect(text).toMatch(/sandbox\/mode changed during the run/)
    expect(text).toMatch(/approval\/policy changed during the run/)
  })

  test('a run that has not ended is not terminal; cancelling it is an interrupted end', async ({ page }) => {
    const sessionId = await start(page, 'Check the collimator. [os-optics-mock-delay:60000]')
    const open = unattendedViolations(await collectEvidence(page, rt, sessionId)).join('\n')
    expect(open).toMatch(/turn \d+ has no turn\/end \(not terminal\)/)
    expect(open).toMatch(/session\/state running is true/)
    await rt.api('session', 'cancel', { sessionId })
    await ended(sessionId)
    expect(unattendedViolations(await collectEvidence(page, rt, sessionId)).join('\n')).toMatch(/turn ended aborted \(interrupted/)
  })

  test('a failed model answer ends as an error, and a manual retry is flagged', async ({ page }, testInfo) => {
    const sessionId = await start(page, 'Check the collimator. [os-optics-mock:server-error]')
    await ended(sessionId)
    const failed = unattendedViolations(await collectEvidence(page, rt, sessionId)).join('\n')
    expect(failed).toMatch(/turn ended error \(failed/)
    expect(failed).toMatch(/offers to continue the run/)
    // The "Continue" action: an empty queued prompt.
    await rt.api('session', 'prompt', { requestId: randomUUID(), sessionId, mode: 'queue', content: [] })
    await ended(sessionId, 2)
    const retried = unattendedViolations(await collectEvidence(page, rt, sessionId))
    await saveEvidence(testInfo, 'control-retry.json', { violations: retried })
    expect(retried.join('\n')).toMatch(/user\/message from a human action \(retry\)/)
  })

  test('a truncated answer ends as max-tokens and is not a delivered outcome', async ({ page }) => {
    const sessionId = await start(page, 'Check the collimator. [os-optics-mock:truncated]')
    const trace = await ended(sessionId)
    expect(terminalOutcome(trace)).toEqual({ outcome: 'failed', kind: 'max-tokens' })
    expect(unattendedViolations(await collectEvidence(page, rt, sessionId)).join('\n')).toMatch(/turn ended max-tokens \(failed/)
  })
})
