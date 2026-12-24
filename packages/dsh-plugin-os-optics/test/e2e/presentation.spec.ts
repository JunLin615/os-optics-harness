/**
 * Manual presentation controls, kept apart from the unattended run: the three
 * chat presentations, docking/float geometry, one composer that survives
 * every presentation change, draft and Session persistence through a reload,
 * and the fixture-fed `applyUiLayout` handler.
 */
import { expect, test, type Locator, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { armInputSentinel, installInputSentinel, openWorkbench, readInputSentinel, startRuntime, workbenchProbe, type Runtime } from './support.ts'

const LAYOUT_FIXTURE = JSON.parse(readFileSync(new URL('../fixtures/ui-layout/requests.json', import.meta.url), 'utf8')) as {
  requests: { request: unknown; expect: Record<string, unknown> }[]
}

let rt: Runtime
test.beforeAll(async () => { rt = await startRuntime('presentation') })
test.afterAll(async () => { await rt?.stop() })
test.describe.configure({ mode: 'serial' })

const workbench = (page: Page): Locator => page.locator('[data-os-optics-workbench]')
const chat = (page: Page): Locator => page.locator('[data-os-optics-chat]')
const frame = (page: Page): Locator => page.locator('[data-os-optics-viewer-frame]')
const stage = (page: Page): Locator => page.locator('[data-os-optics-workbench] .osw-stage')
const composer = (page: Page): Locator => page.locator('[data-os-optics-chat] [data-composer-input]')

async function box(locator: Locator): Promise<{ x: number; y: number; width: number; height: number }> {
  const b = await locator.boundingBox()
  if (b === null) throw new Error('element has no box')
  return b
}

async function choose(page: Page, mode: 'docked' | 'floating' | 'minimized'): Promise<void> {
  await page.locator(`[data-os-optics-mode-button="${mode}"]`).click()
  await expect(workbench(page)).toHaveAttribute('data-presentation', mode)
  await expect(page.locator(`[data-os-optics-mode-button="${mode}"]`)).toHaveAttribute('aria-pressed', 'true')
}

async function composerText(page: Page): Promise<string> {
  return await composer(page).evaluate(el => (el as HTMLTextAreaElement).value ?? (el as HTMLElement).innerText)
}

async function drag(page: Page, handle: Locator, dx: number, dy: number): Promise<void> {
  const b = await box(handle)
  const at = { x: Math.min(b.width / 2, 40), y: b.height / 2 }
  await handle.hover({ position: at, trial: true, timeout: 5000 }) // fails if something covers the handle
  const x = b.x + at.x
  const y = b.y + at.y
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + dx / 2, y + dy / 2, { steps: 4 })
  await page.mouse.move(x + dx, y + dy, { steps: 4 })
  await page.mouse.up()
}

function insetsReports(): { left: number; top: number; right: number; bottom: number }[] {
  return rt.viewer.reports()
    .filter(r => r.kind === 'received' && (r.message as { type?: string })?.type === 'os-optics.insets')
    .map(r => r.message as { left: number; top: number; right: number; bottom: number })
}

test('OS Optics identity, one composer, and the docked column resizes the Viewer', async ({ page }) => {
  await openWorkbench(page, rt)
  await expect(page.locator('[data-os-optics-brand]')).toContainText('OS Optics')
  await expect(page.locator('[data-os-optics-modes] [data-os-optics-mode-button]')).toHaveCount(3)
  await expect(page.locator('[data-composer-input]')).toHaveCount(1)
  await expect(workbench(page)).toHaveAttribute('data-presentation', 'docked')

  const chatBefore = await box(chat(page))
  const frameBefore = await box(frame(page))
  expect(frameBefore.x).toBeGreaterThanOrEqual(chatBefore.x + chatBefore.width - 1)

  await drag(page, page.locator('[data-os-optics-resize="dock"]'), 120, 0)
  const chatAfter = await box(chat(page))
  const frameAfter = await box(frame(page))
  expect(chatAfter.width - chatBefore.width).toBeGreaterThan(100)
  expect(frameBefore.width - frameAfter.width).toBeGreaterThan(100)
  expect(frameAfter.x).toBeGreaterThanOrEqual(chatAfter.x + chatAfter.width - 1)

  // Keyboard resizing on the separator, and the Viewer always keeps room.
  await page.locator('[data-os-optics-resize="dock"]').focus()
  await page.keyboard.press('ArrowLeft')
  expect((await box(chat(page))).width).toBeLessThan(chatAfter.width)
  await drag(page, page.locator('[data-os-optics-resize="dock"]'), 4000, 0)
  expect((await box(frame(page))).width).toBeGreaterThanOrEqual(239)
  const layout = (await workbenchProbe(page)).layout
  expect(layout.source).toBe('manual')

  // Control for the unattended test's input sentinel: a real click is recorded.
  await installInputSentinel(page)
  await armInputSentinel(page)
  await page.locator('[data-os-optics-mode-button="docked"]').click()
  const seen = (await readInputSentinel(page)).map(e => e.type)
  expect(seen).toEqual(expect.arrayContaining(['pointerdown', 'mousedown', 'click']))
  // Input inside the Viewer counts as well, although it never reaches the DSH document.
  await armInputSentinel(page)
  await frame(page).click()
  await expect.poll(async () => (await readInputSentinel(page)).map(e => e.type)).toEqual(expect.arrayContaining(['pointerdown', 'click']))
})

test('floating card moves and resizes inside the panel; the Viewer gets the whole stage and side insets', async ({ page }) => {
  await openWorkbench(page, rt)
  await choose(page, 'floating')
  const stageBox = await box(stage(page))
  const frameBox = await box(frame(page))
  expect(frameBox.width).toBeGreaterThan(stageBox.width - 4)

  const before = await box(chat(page))
  await drag(page, page.locator('[data-os-optics-chat-header]'), 260, 90)
  const moved = await box(chat(page))
  expect(moved.x - before.x).toBeGreaterThan(230)
  expect(moved.y - before.y).toBeGreaterThan(60)
  expect(moved.width).toBeCloseTo(before.width, 0)

  await drag(page, page.locator('[data-os-optics-resize="corner"]'), 80, 60)
  const resized = await box(chat(page))
  expect(resized.width - moved.width).toBeGreaterThan(60)
  expect(resized.height - moved.height).toBeGreaterThan(40)

  // Dragging far out is clamped: the card stays inside the panel.
  await drag(page, page.locator('[data-os-optics-chat-header]'), 5000, 5000)
  const clamped = await box(chat(page))
  expect(clamped.x + clamped.width).toBeLessThanOrEqual(stageBox.x + stageBox.width + 1)
  expect(clamped.y + clamped.height).toBeLessThanOrEqual(stageBox.y + stageBox.height + 1)

  // The Viewer is told which side the card covers.
  await expect.poll(() => insetsReports().some(i => i.left > 0 || i.right > 0), { timeout: 10_000 }).toBe(true)
})

test('minimized shows compact run status, frees the Viewer and restores the previous presentation', async ({ page }) => {
  await openWorkbench(page, rt)
  await choose(page, 'floating')
  await choose(page, 'minimized')
  const pill = page.locator('[data-os-optics-pill]')
  await expect(pill).toBeVisible()
  await expect(pill).toHaveAttribute('data-os-optics-run-status', /ready|finished/)
  await expect(pill).toContainText('OS Optics')
  await expect(page.locator('[data-os-optics-chat-body]')).toBeHidden()
  const stageBox = await box(stage(page))
  expect((await box(frame(page))).width).toBeGreaterThan(stageBox.width - 4)
  expect((await box(chat(page))).height).toBeLessThan(80)
  await expect.poll(() => insetsReports().some(i => i.bottom > 0 && i.left === 0 && i.right === 0), { timeout: 10_000 }).toBe(true)

  await page.locator('[data-os-optics-restore]').click()
  await expect(workbench(page)).toHaveAttribute('data-presentation', 'floating')
  await expect(page.locator('[data-os-optics-chat-body]')).toBeVisible()
  await choose(page, 'docked')
})

test('the one composer and its draft survive every presentation change and a reload', async ({ page }) => {
  const sessionId = await openWorkbench(page, rt)
  const draft = 'Draft: f/4 achromat, 50 mm focal length, 486-656 nm'
  await composer(page).click()
  await page.keyboard.type(draft)
  // Tag the composer node: a remount would lose the tag.
  await composer(page).evaluate(el => { (el as unknown as { __osMark?: string }).__osMark = 'kept' })

  for (const mode of ['floating', 'minimized', 'docked', 'floating', 'docked'] as const) {
    await choose(page, mode)
    await expect(page.locator('[data-composer-input]')).toHaveCount(1)
    expect(await composer(page).evaluate(el => (el as unknown as { __osMark?: string }).__osMark)).toBe('kept')
    expect(await composerText(page)).toContain(draft)
    await expect(workbench(page)).toHaveAttribute('data-session-id', sessionId)
  }

  await choose(page, 'floating')
  const floatBox = await box(chat(page))
  await page.waitForTimeout(500) // let the composer's debounced draft write land
  await page.reload()
  const again = await openWorkbench(page, rt)
  expect(again).toBe(sessionId)
  await expect(workbench(page)).toHaveAttribute('data-presentation', 'floating')
  const restored = await box(chat(page))
  expect(Math.abs(restored.x - floatBox.x)).toBeLessThan(2)
  expect(Math.abs(restored.width - floatBox.width)).toBeLessThan(2)
  await expect.poll(() => composerText(page)).toContain(draft)
  await choose(page, 'docked')
})

test('a finished Session stays bound to the workbench across a reload', async ({ page }) => {
  const sessionId = await openWorkbench(page, rt)
  await composer(page).click()
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.press('Delete')
  await page.keyboard.type('Check the expander collimation.')
  await page.keyboard.press('Enter')
  await rt.waitForTrace(sessionId, records => records.some(r => r.type === 'turn/end'), { timeoutMs: 60_000 })
  await expect(chat(page)).toContainText('MOCK-FINAL')
  await page.reload()
  expect(await openWorkbench(page, rt)).toBe(sessionId)
  await expect(chat(page)).toContainText('MOCK-FINAL')
  await expect(chat(page)).toContainText('Check the expander collimation.')
})

test('applyUiLayout follows only the chat_mode enum from the fixture', async ({ page }) => {
  await openWorkbench(page, rt)
  for (const { request, expect: expected } of LAYOUT_FIXTURE.requests) {
    const before = await workbenchProbe(page)
    const result = await page.evaluate(r => globalThis.__OS_OPTICS_WORKBENCH__!.applyUiLayout(r), request)
    expect(result).toMatchObject(expected)
    const after = await workbenchProbe(page)
    if (expected.applied === true) {
      await expect(workbench(page)).toHaveAttribute('data-presentation', String(expected.chat_mode))
      await expect(workbench(page)).toHaveAttribute('data-layout-source', 'layout')
      expect(after.layout.mode).toBe(expected.chat_mode)
    } else {
      // A refused request changes nothing.
      expect(after.layout).toEqual(before.layout)
    }
  }
  // Manual controls stay independent: a click after a layout request wins.
  await choose(page, 'minimized')
  await expect(workbench(page)).toHaveAttribute('data-layout-source', 'manual')
  await choose(page, 'docked')
})
