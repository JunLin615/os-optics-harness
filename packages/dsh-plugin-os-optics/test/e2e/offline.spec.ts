/**
 * The workbench on a computer with no network (the browser reports `navigator.onLine === false`) and a model on the
 * same computer: the page still talks to its own Host, so a conversation runs.
 */
import { test, expect } from '@playwright/test'
import { openWorkbench, startRuntime, submitBrief, type Runtime } from './support.ts'

let rt: Runtime
test.beforeAll(async () => { rt = await startRuntime('offline', { composition: true }) })
test.afterAll(async () => { await rt?.stop() })

test('a conversation runs while the browser reports no network', async ({ page }) => {
  await page.addInitScript(() => { Object.defineProperty(Navigator.prototype, 'onLine', { get: () => false }) })
  const sessionId = await openWorkbench(page, rt, { viewer: 'any' })
  await submitBrief(page, 'Say hello. [os-optics-mock:harmless-tool]')
  await rt.waitForTrace(sessionId, records => records.some(r => r.type === 'turn/end'), { timeoutMs: 60_000 })
  await expect(page.getByRole('button', { name: /Disconnected/ })).toHaveCount(0)
})
