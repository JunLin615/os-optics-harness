/**
 * What the user sees while the work waits for a model that is away (src/model-patience.ts), with the product
 * composition and the mock model: one row that names the cause and the next try, in English and Chinese, and a run
 * status that says so; both are over once the model answers. `test/integration/model-patience.test.ts` covers the rules.
 */
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { test, expect } from '@playwright/test'
import { en, zh } from '../../src/client/locales.ts'
import { WAITS_ENV } from '../../src/model-patience.ts'
import { sh } from '../support/agent-shell.ts'
import { openWorkbench, startRuntime, submitBrief, type Runtime } from './support.ts'
// @ts-expect-error -- plain ESM fixture without declarations
import { scriptMarker } from '../fixtures/mock-model/server.mjs'

test.setTimeout(180_000)
let rt: Runtime & { readonly mock: { outage(on: boolean): void } }
test.beforeAll(async () => {
  rt = await startRuntime('model-patience', { composition: true, runtimeRetry: true, env: { [WAITS_ENV]: '20000,20000,600000' } }) as typeof rt
})
test.afterAll(async () => { await rt?.stop() })

for (const [locale, t] of [['en-US', en], ['zh-CN', zh]] as const) {
  test(`the chat says that the work waits for the model, and goes on by itself (${locale})`, async ({ browser }, testInfo) => {
    const page = await (await browser.newContext({ locale, viewport: { width: 1400, height: 900 } })).newPage()
    const lead = await openWorkbench(page, rt, { viewer: 'any' })
    const count = (type: string) => rt.sessionTrace(lead).filter(r => r.type === type).length
    const before = count('tool/call')
    await submitBrief(page, `Design a relay. ${scriptMarker({ steps: [[sh('sleep 3')], [sh('echo two')]], final: 'MOCK-FINAL: the relay is designed.' })}`)
    await expect.poll(() => count('tool/call'), { timeout: 60_000 }).toBe(before + 1)
    rt.mock.outage(true)

    const row = page.locator('[data-os-optics-chat] [data-os-optics-model-retry]').last()
    const status = page.locator('[data-os-optics-chat-header] [data-os-optics-run-status]')
    const next = row.locator('[data-os-optics-model-retry-next]')
    // The runtime's own retries and the long wait share the row. The wait of 16 to 24 seconds is the long one.
    await expect(next).toContainText(/0:1[3-9]/, { timeout: 60_000 })
    await expect(row).toBeVisible()
    await expect(row).toContainText(t['test.fail.server'])
    await expect(row).toContainText(t['modelRetry.waiting'])
    await expect(row).toContainText(t['modelRetry.other'])
    await expect(status).toHaveAttribute('data-os-optics-run-status', 'waiting')
    await expect(status).toHaveText(t['status.waiting'])
    await expect(page.locator('[data-os-optics-activity]')).toContainText(t['status.waiting'])
    const dir = process.env.OS_OPTICS_HO_EVIDENCE ?? testInfo.outputDir
    mkdirSync(dir, { recursive: true })
    await page.screenshot({ path: join(dir, `model-patience-${locale}.png`) })
    const rows = await page.locator('[data-os-optics-chat] [data-os-optics-model-retry]').count()

    rt.mock.outage(false)
    // A message of the user ends the wait early.
    await page.locator('[data-os-optics-chat] [data-composer-input]').click()
    await page.keyboard.type('Is it done?')
    await page.keyboard.press('Enter')
    await expect.poll(() => count('tool/call'), { timeout: 8_000 }).toBe(before + 2)
    await expect(page.locator('[data-os-optics-chat]')).toContainText('MOCK-FINAL: the relay is designed.', { timeout: 60_000 })
    await expect(status).toHaveAttribute('data-os-optics-run-status', 'finished', { timeout: 60_000 })
    await expect(page.locator('[data-os-optics-chat] [data-os-optics-model-retry="scheduled"]')).toHaveCount(0)
    expect(await page.locator('[data-os-optics-chat] [data-os-optics-model-retry]').count()).toBeLessThanOrEqual(rows)
    await page.context().close()
  })
}
