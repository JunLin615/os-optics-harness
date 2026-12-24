/**
 * The design mode in the real, pinned runtime with the product composition (the OS Optics team presets): the
 * workbench header shows the user's `os-optics-kit mode` (Autonomous by default), a change there is saved only in the
 * Kit's settings file, it survives a reload, a change made with the Kit command shows up in the header, and the
 * default preset for new sessions follows the mode without ever replacing a preset the user picked.
 */
import { expect, test } from '@playwright/test'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { openWorkbench, pluginTarball, type Runtime } from './support.ts'
// @ts-expect-error -- plain ESM harness without declarations
import { startWorkbenchRuntime } from '../harness/runtime.mjs'

let rt: Runtime
test.beforeAll(async () => {
  rt = await startWorkbenchRuntime({ label: 'design-mode', pluginTarball: pluginTarball(), composition: true }) as Runtime
})
test.afterAll(async () => { await rt?.stop() })

const settingsFile = (): string => join(rt.root, 'userhome', '.os-optics', 'settings.json')
const savedMode = (): string | undefined => existsSync(settingsFile())
  ? JSON.parse(readFileSync(settingsFile(), 'utf8')).design_mode
  : undefined

async function row(ns: string): Promise<Record<string, unknown> | undefined> {
  const view = await rt.api('settings', 'describe', undefined, { args: {} })
  return (view.namespaces as { ns: string; value?: Record<string, unknown> }[]).find(n => n.ns === ns)?.value
}
/** The agent-preset registry's selected default (`selectedDefault`), or undefined. */
const selectedPreset = async (): Promise<string | undefined> => (await row('agent-preset-registry'))?.selectedDefault as string | undefined

test('the header design mode is the Kit setting, persists, and picks the default preset', async ({ page }) => {
  await openWorkbench(page, rt, { viewer: 'any' })
  const control = page.locator('[data-os-optics-design-mode]')
  const select = page.locator('[data-os-optics-design-mode-select]')
  await expect(control).toHaveAttribute('data-os-optics-design-mode', 'autonomous', { timeout: 30_000 })
  await expect(select).toHaveValue('autonomous')
  await expect(select).toBeEnabled()
  expect(existsSync(settingsFile()), 'the default needs no file: the Kit reads a missing setting as autonomous').toBe(false)
  await expect.poll(selectedPreset, { message: 'Autonomous starts new sessions with the lead' }).toBe('os-optics-lead')

  // A save that gets no answer goes back to the mode in force, and says so.
  await page.route('**/api/os-optics.design-mode', route => (route.request().method() === 'POST' ? route.abort() : route.continue()))
  await select.selectOption('user-directed')
  await expect(page.locator('[data-os-optics-design-mode-notice]')).toHaveText('The design mode was not saved. Try again.')
  await expect(select).toHaveValue('autonomous')
  await page.unroute('**/api/os-optics.design-mode')

  await select.selectOption('user-directed')
  await expect(control).toHaveAttribute('data-os-optics-design-mode', 'user-directed')
  await expect.poll(savedMode).toBe('user-directed')
  const settings = JSON.parse(readFileSync(settingsFile(), 'utf8'))
  expect(settings.schema).toBe('os-optics-kit.settings')
  expect(settings.schema_version).toBe(1)
  await expect.poll(selectedPreset, { message: 'User-Directed gives the default preset back' }).toBeUndefined()
  // One store: the plugin keeps no copy of the mode in the profile.
  expect((await row('os-optics-workbench'))?.designMode).toBeUndefined()

  await page.reload()
  await openWorkbench(page, rt, { viewer: 'any' })
  await expect(page.locator('[data-os-optics-design-mode]')).toHaveAttribute('data-os-optics-design-mode', 'user-directed', { timeout: 30_000 })

  // A change made with `os-optics-kit mode set autonomous` (the same file) reaches the header.
  mkdirSync(join(rt.root, 'userhome', '.os-optics'), { recursive: true })
  writeFileSync(settingsFile(), JSON.stringify({ ...settings, design_mode: 'autonomous', other: 1 }, null, 2) + '\n')
  await expect(page.locator('[data-os-optics-design-mode]')).toHaveAttribute('data-os-optics-design-mode', 'autonomous', { timeout: 15_000 })
  await expect.poll(selectedPreset).toBe('os-optics-lead')

  // A header switch rewrites only design_mode: the Kit's other settings are kept.
  await page.locator('[data-os-optics-design-mode-select]').selectOption('user-directed')
  await expect.poll(savedMode).toBe('user-directed')
  expect(JSON.parse(readFileSync(settingsFile(), 'utf8')).other, 'other keys are kept').toBe(1)
  await expect.poll(selectedPreset).toBeUndefined()
  expect(rt.dshLog()).not.toMatch(/os-optics policy/)
})

test('a default preset the user picked survives every switch of the design mode', async ({ page }) => {
  await openWorkbench(page, rt, { viewer: 'any' })
  const select = page.locator('[data-os-optics-design-mode-select]')
  await expect(select).toBeEnabled({ timeout: 30_000 })
  await select.selectOption('autonomous')
  await expect.poll(selectedPreset).toBe('os-optics-lead')
  // Settings -> Agent presets -> Make default: Standard.
  await rt.api('settings', 'mutate', undefined,
    { args: { ns: 'agent-preset-registry', ops: [{ op: 'set', path: ['selectedDefault'], value: 'standard' }] } })
  for (const mode of ['user-directed', 'autonomous', 'user-directed', 'autonomous']) {
    await select.selectOption(mode)
    await expect.poll(savedMode).toBe(mode)
    await page.waitForTimeout(1_500) // the Host's preset check runs every second
    expect(await selectedPreset(), `a deliberate standard survives the switch to ${mode}`).toBe('standard')
  }
})

test.describe('in Chinese', () => {
  test.use({ locale: 'zh-CN' })
  test('the setting reads 设计模式 with both modes named', async ({ page }) => {
    await openWorkbench(page, rt, { viewer: 'any' })
    await expect(page.locator('[data-os-optics-design-mode]')).toContainText('设计模式', { timeout: 30_000 })
    const options = await page.locator('[data-os-optics-design-mode-select] option').allInnerTexts()
    expect(options).toEqual(['自主设计', '用户主导'])
  })
})
