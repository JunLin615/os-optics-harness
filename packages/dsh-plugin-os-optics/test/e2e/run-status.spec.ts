/**
 * The run status in the chat header tells how the conversation's work ended, also after it is reopened (Harness #38;
 * src/run-outcome.ts, src/client/run-status.ts), with the product composition and the mock model (no paid calls):
 *
 * - the runtime's own "Stop generating" reads Stopped, never Finished, after a reload and after an app restart too;
 * - a helper that finishes later wakes the stopped lead for one short turn of its own: that turn completes, the
 *   conversation still reads Stopped;
 * - a failed answer reads Failed after a reload, and a finished one Finished;
 * - the user's next message is new work: once it is answered, the conversation reads Finished.
 */
import { test, expect, type Page } from '@playwright/test'
import { leaveSidebar, openWorkbench, pluginTarball, submitBrief, type Runtime } from './support.ts'
// @ts-expect-error -- plain ESM harness without declarations
import { startWorkbenchRuntime } from '../harness/runtime.mjs'
// @ts-expect-error -- plain ESM fixture without declarations
import { scriptMarker } from '../fixtures/mock-model/server.mjs'

test.describe.configure({ mode: 'serial' })
test.setTimeout(240_000)

const sh = (command: string) => ({ tool: 'bash', args: { description: 'OS Optics design step', command } })
const runStatus = (page: Page) => page.locator('[data-os-optics-chat-header] [data-os-optics-run-status]')
const reads = (page: Page, status: string) => expect(runStatus(page)).toHaveAttribute('data-os-optics-run-status', status, { timeout: 30_000 })
const endings = (rt: Runtime, sessionId: string) =>
  rt.sessionTrace(sessionId).filter(r => r.type === 'turn/end').map(r => (r as { data?: { reason?: { kind?: string } } }).data?.reason?.kind)

/** Load the page again and read the status the reopened conversation shows, once it is the one shown and settled. */
async function reopened(page: Page, sessionId: string, status: string): Promise<void> {
  await page.reload()
  await expect(page.locator('[data-os-optics-workbench]')).toHaveAttribute('data-session-id', sessionId, { timeout: 30_000 })
  await reads(page, status)
  await page.waitForTimeout(1500)
  await reads(page, status)
}

let rt: Runtime & { restart(): Promise<void> }
test.beforeAll(async () => {
  rt = await startWorkbenchRuntime({ label: 'run-status', pluginTarball: pluginTarball(), composition: true }) as typeof rt
})
test.afterAll(async () => { await rt?.stop() })

test('a stopped lead reads Stopped after its helper reports, a reload and a restart; the next message finishes it', async ({ page }) => {
  const lead = await openWorkbench(page, rt)
  const helper = scriptMarker({ steps: [[sh('sleep 12')]], final: 'HELPER DONE.' })
  await submitBrief(page, `Design a relay. ${scriptMarker({
    steps: [[{ tool: 'subagent', args: { description: 'Team helper', name: 'helper', agent_preset: 'os-optics-commander', prompt: `Run the step. ${helper}` } }], [sh('sleep 300')]],
    final: 'NOTED.',
  })}`)
  await expect.poll(() => rt.sessionTrace(lead).some(r => r.type === 'tool/call' && (r as { data?: { name?: string } }).data?.name === 'bash'), { timeout: 60_000 }).toBe(true)
  await page.locator('[data-os-optics-chat]').getByRole('button', { name: 'Stop generating' }).click()
  await expect.poll(() => endings(rt, lead), { timeout: 30_000 }).toEqual(['aborted'])
  // The helper goes on, reports, and the lead answers the report by itself.
  await expect.poll(() => endings(rt, lead), { timeout: 60_000 }).toEqual(['aborted', 'completed'])
  await reads(page, 'stopped')
  await reopened(page, lead, 'stopped')

  await rt.restart()
  // The restarted app has a new address, so the page starts on a new conversation: reopen this one from the sidebar.
  expect(await openWorkbench(page, rt)).not.toBe(lead)
  await page.locator(`[data-row-key="session:${lead}"]`).click()
  await expect(page.locator('[data-os-optics-workbench]')).toHaveAttribute('data-session-id', lead, { timeout: 30_000 })
  await reads(page, 'stopped')
  await leaveSidebar(page)

  await submitBrief(page, 'Carry on. [os-optics-mock:harmless-tool]')
  await expect.poll(() => endings(rt, lead).length, { timeout: 60_000 }).toBe(3)
  await reads(page, 'finished')
  await reopened(page, lead, 'finished')
})

test('a failed answer reads Failed after a reload', async ({ page }) => {
  const failed = await openWorkbench(page, rt)
  expect(endings(rt, failed)).toEqual([])
  await submitBrief(page, 'Check the collimator. [os-optics-mock:server-error]')
  await expect.poll(() => endings(rt, failed), { timeout: 90_000 }).toEqual(['error'])
  await reads(page, 'failed')
  await reopened(page, failed, 'failed')
})
