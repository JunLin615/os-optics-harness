/**
 * The header's popovers (About, the agent's reason) over the Start view, against the real runtime: they hang below
 * the toolbar over the stage, and the Start view covers that stage. A popover that opens must be the topmost thing at
 * its own place (hit-tested at its centre and corners, and closed by a real click), in English and Chinese, while the
 * Start view is shown; and the Start view's own modal dialog (the import confirmation) still covers the header and
 * its open popover. Full-window screenshots go to OS_OPTICS_HO_EVIDENCE when set, else to the test's output folder.
 */
import { test, expect, type Browser, type Locator, type Page } from '@playwright/test'
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openWorkbench, startRuntime, type Runtime } from './support.ts'
import { en, zh } from '../../src/client/locales.ts'
import { EVENTS_PATH } from '../../src/client/layout-events.ts'

function shotPath(name: string, fallback: string): string {
  const dir = process.env.OS_OPTICS_HO_EVIDENCE ?? fallback
  mkdirSync(dir, { recursive: true })
  return join(dir, `${name}.png`)
}

async function newPage(browser: Browser, locale: string, colorScheme: 'light' | 'dark'): Promise<Page> {
  const context = await browser.newContext({ locale, colorScheme, viewport: { width: 1280, height: 792 } })
  return await context.newPage()
}

/**
 * What the browser finds on top at the centre and near each corner of an element: for each point, whether the
 * topmost element there is inside `owner` (a selector).
 */
async function topmostInside(target: Locator, owner: string): Promise<Record<string, boolean>> {
  const box = await target.boundingBox()
  expect(box, 'the element is laid out').not.toBeNull()
  const inset = 8
  const points: Record<string, [number, number]> = {
    centre: [box!.x + box!.width / 2, box!.y + box!.height / 2],
    topLeft: [box!.x + inset, box!.y + inset],
    topRight: [box!.x + box!.width - inset, box!.y + inset],
    bottomLeft: [box!.x + inset, box!.y + box!.height - inset],
    bottomRight: [box!.x + box!.width - inset, box!.y + box!.height - inset],
  }
  return await target.page().evaluate(({ points, owner }) => Object.fromEntries(Object.entries(points).map(([name, [x, y]]) => {
    const hit = document.elementFromPoint(x, y)
    return [name, hit?.closest(owner) != null]
  })), { points, owner })
}

const everywhere = (r: Record<string, boolean>): boolean => Object.values(r).every(Boolean)
const nowhere = (r: Record<string, boolean>): boolean => Object.values(r).every(v => !v)

/** Show the Start view (it may already be open on a first start). */
async function showStart(page: Page): Promise<Locator> {
  const workbench = page.locator('[data-os-optics-workbench]')
  if (await workbench.getAttribute('data-os-optics-start-visible') !== 'true') await page.locator('[data-os-optics-start-toggle]').click()
  await expect(workbench).toHaveAttribute('data-os-optics-start-visible', 'true')
  const start = page.locator('[data-os-optics-start]')
  await expect(start).toBeVisible()
  return start
}

test.describe('header popovers over the Start view', () => {
  test.describe.configure({ mode: 'serial' })
  let rt: Runtime
  let scratch: string
  let older: string
  let eventSeq = 0

  test.beforeAll(async () => {
    scratch = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'oso-popover-e2e-'))
    const dataDir = join(scratch, 'here', 'data')
    for (const d of ['dsh', 'oso']) mkdirSync(join(dataDir, d), { recursive: true })
    // The smallest older OS Optics folder the import accepts (enough to reach its confirmation dialog).
    older = join(scratch, 'older')
    for (const d of ['app', 'data/dsh', 'data/oso', 'data/workspace']) mkdirSync(join(older, d), { recursive: true })
    writeFileSync(join(older, 'versions.lock.json'), JSON.stringify({ product: { version: '0.9.0' } }))
    rt = await startRuntime('header-popovers', { env: { OS_OPTICS_DATA_DIR: dataDir, OS_OPTICS_SHELL: 'portable' } })
  })
  test.afterAll(async () => {
    await rt?.stop()
    if (scratch !== undefined) rmSync(scratch, { recursive: true, force: true })
  })

  for (const [locale, dict, scheme, tag] of [['en-US', en, 'light', 'en-light'], ['zh-CN', zh, 'dark', 'zh-dark']] as const) {
    test(`About and the agent's reason open above the Start view and close by a click (${tag})`, async ({ browser }, info) => {
      // The agent laid the chat out and said why: the header shows its reason control.
      mkdirSync(join(rt.workspace, '.os-optics'), { recursive: true })
      appendFileSync(join(rt.workspace, EVENTS_PATH), `${JSON.stringify({
        type: 'ui.layout', seq: ++eventSeq, t: new Date().toISOString(), chat_mode: 'docked', source: 'agent', ttl_s: 3600,
        reason: locale === 'zh-CN' ? '并排显示对话和查看器，便于对照光路。' : 'Chat and Viewer side by side to compare the ray paths.',
      })}\n`)
      const page = await newPage(browser, locale, scheme)
      await openWorkbench(page, rt, { viewer: 'any' })
      await showStart(page)

      // About: the panel is what the pointer reaches at its centre and corners, not the Start view below it.
      await page.locator('[data-os-optics-about]').click()
      const about = page.locator('[data-os-optics-about-panel]')
      await expect(about).toBeVisible()
      // Its heading is the product (#35); the About button keeps its descriptive tooltip.
      await expect(about.locator('.osw-about-title')).toHaveText(dict['product.name'])
      await expect(page.locator('[data-os-optics-about]')).toHaveAttribute('title', dict['about.title'])
      const aboutHits = await topmostInside(about, '[data-os-optics-about-panel]')
      expect(aboutHits, 'About is on top of the Start view').toEqual(Object.fromEntries(Object.keys(aboutHits).map(k => [k, true])))
      await page.screenshot({ path: shotPath(`popover-about-over-start-${tag}`, info.outputDir) })
      // A real click on its Close button reaches it (a hidden panel would leave the click to the Start view).
      const close = about.locator('[data-os-optics-about-close]')
      const closeBox = (await close.boundingBox())!
      await page.mouse.click(closeBox.x + closeBox.width / 2, closeBox.y + closeBox.height / 2)
      await expect(about).toHaveCount(0)
      await expect(page.locator('[data-os-optics-start]'), 'the Start view stays').toBeVisible()

      // The agent's reason, the same way.
      const reasonButton = page.locator('[data-os-optics-layout-reason]')
      await expect(reasonButton).toBeVisible({ timeout: 30_000 })
      await reasonButton.click()
      const reason = page.locator('[data-os-optics-layout-reason-panel]')
      await expect(reason).toBeVisible()
      expect(everywhere(await topmostInside(reason, '[data-os-optics-layout-reason-panel]')), 'the reason is on top of the Start view').toBe(true)
      await page.screenshot({ path: shotPath(`popover-reason-over-start-${tag}`, info.outputDir) })
      await reasonButton.press('Escape')
      await expect(reason).toHaveCount(0)

      // Closed again, the Start view is what the pointer reaches where the panel was.
      expect(await page.evaluate(() => {
        const start = document.querySelector('[data-os-optics-start]')!.getBoundingClientRect()
        return document.elementFromPoint(start.right - 40, start.top + 60)?.closest('[data-os-optics-start]') != null
      })).toBe(true)
      await page.context().close()
    })
  }

  test('the Start view\'s modal dialog still covers the header and an open About panel', async ({ browser }, info) => {
    const page = await newPage(browser, 'en-US', 'light')
    await openWorkbench(page, rt, { viewer: 'any' })
    const start = await showStart(page)
    await start.locator('[data-os-optics-entry="import"]').click()
    const panel = start.locator('[data-os-optics-import-panel]')
    await panel.locator('[data-os-optics-import-path]').fill(older)
    await panel.locator('[data-os-optics-import-check]').click()
    const go = panel.locator('[data-os-optics-import-start]')
    await expect(go).toBeEnabled({ timeout: 30_000 })

    await page.locator('[data-os-optics-about]').click()
    const about = page.locator('[data-os-optics-about-panel]')
    await expect(about).toBeVisible()
    expect(everywhere(await topmostInside(about, '[data-os-optics-about-panel]'))).toBe(true)

    await go.click()
    const dialog = page.locator('[data-os-optics-confirm]')
    await expect(dialog).toBeVisible()
    // The modal's backdrop is on top everywhere, the header and the About panel included.
    expect(nowhere(await topmostInside(about, '[data-os-optics-about-panel]')), 'About is under the modal').toBe(true)
    expect(nowhere(await topmostInside(page.locator('[data-os-optics-header]'), '[data-os-optics-header]')), 'the header is under the modal').toBe(true)
    expect(everywhere(await topmostInside(dialog, '[data-os-optics-confirm]'))).toBe(true)
    await page.screenshot({ path: shotPath('popover-modal-over-header-en-light', info.outputDir) })

    await dialog.locator('[data-os-optics-confirm-cancel]').click()
    await expect(dialog).toHaveCount(0)
    // Without the modal, the still open About panel is on top again.
    expect(everywhere(await topmostInside(about, '[data-os-optics-about-panel]'))).toBe(true)
    await page.context().close()
  })
})
