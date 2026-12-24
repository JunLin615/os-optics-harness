/**
 * The low-memory notice against the real runtime: nothing while the Host reports enough memory (its real reading), and
 * one notice, over the Start view and the conversation alike, once a stand-in answer says memory is nearly used up.
 */
import { test, expect } from '@playwright/test'
import { openWorkbench, startRuntime, type Runtime } from './support.ts'
import { en, zh } from '../../src/client/locales.ts'
import { MEMORY_PATH } from '../../src/memory-contract.ts'

let rt: Runtime
test.beforeAll(async () => { rt = await startRuntime('low-memory') })
test.afterAll(async () => { await rt?.stop() })

for (const [locale, dict, colorScheme] of [['en-US', en, 'light'], ['zh-CN', zh, 'dark']] as const) {
  test(`short memory shows one notice, and Dismiss closes it (${locale})`, async ({ browser }, testInfo) => {
    const context = await browser.newContext({ locale, colorScheme, viewport: { width: 1000, height: 760 } })
    const page = await context.newPage()
    let asked = 0
    let short = false
    await page.route(url => url.pathname === MEMORY_PATH, async (route) => {
      asked += 1
      if (short) await route.fulfill({ json: { memory: { available: 2 ** 28, total: 2 ** 34 } } })
      else await route.continue()
    })
    const notice = page.locator('[data-os-optics-memory-notice]')
    const real = page.waitForResponse(r => new URL(r.url()).pathname === MEMORY_PATH)
    await openWorkbench(page, rt)
    expect(await (await real).json()).toEqual({ memory: { available: expect.any(Number), total: expect.any(Number) } })
    await expect(notice).toBeEmpty()

    short = true
    await page.reload()
    await expect(notice).toContainText(dict['memory.short'], { timeout: 30_000 })
    // Two readings, a few seconds apart, before anything is said.
    expect(asked).toBeGreaterThanOrEqual(3)
    const stage = (await page.locator('[data-os-optics-stage]').boundingBox())!
    const box = (await notice.boundingBox())!
    expect(box.y + box.height, 'the notice covers nothing of the stage').toBeLessThanOrEqual(stage.y + 1)
    await testInfo.attach(`low-memory-${locale}`, { body: await page.screenshot({ path: testInfo.outputPath(`low-memory-${locale}.png`) }), contentType: 'image/png' })
    await notice.getByRole('button', { name: dict['memory.dismiss'] }).click()
    await expect(notice).toBeEmpty()
    await context.close()
  })
}
