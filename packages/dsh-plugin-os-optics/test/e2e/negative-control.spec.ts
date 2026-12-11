/**
 * Negative controls for the unattended check. The mock model asks the user a
 * question or asks for a sandbox escalation; both block the real runtime.
 * The same `unattendedViolations` check used by the acceptance test must
 * flag them even when every dialog in the page is hidden, which shows the
 * acceptance verdict cannot pass by hiding a blocked interaction.
 */
import { expect, test } from '@playwright/test'
import {
  armInputSentinel, collectEvidence, installInputSentinel, openWorkbench,
  saveEvidence, startRuntime, submitBrief, unattendedViolations, type Runtime,
} from './support.ts'

const CASES = [
  { scenario: 'ask-user', pending: 'question', kind: 'question', expectTrace: 'blocking tool/call ask_user_question' },
  { scenario: 'escalate', pending: 'approval', kind: 'approval', expectTrace: 'trace has approval/asked' },
] as const

for (const c of CASES) {
  test.describe(`negative control: ${c.scenario}`, () => {
    let rt: Runtime
    test.beforeAll(async () => { rt = await startRuntime(`neg-${c.scenario}`) })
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
      expect(violations.join('\n')).toContain('no turn/end in the trace')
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
