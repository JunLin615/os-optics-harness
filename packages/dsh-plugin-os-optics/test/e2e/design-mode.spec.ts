/**
 * The design mode in the real, pinned runtime: the workbench header shows the user's
 * `os-optics-kit mode` (Autonomous by default), a change there is saved to the Kit's
 * settings file and picks the default preset for new sessions, it survives a reload,
 * and a change made with the Kit command shows up in the header.
 */
import { expect, test } from '@playwright/test'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { openWorkbench, startRuntime, type Runtime } from './support.ts'

/** The test runtime composes no team presets; this adds a stand-in for the generated `os-optics-lead` row. */
const LEAD_ROW = `- insert:
    - id: preset-os-optics-lead
      name: '@deepseek-ai/dsh-agent-preset'
      config:
        id: os-optics-lead
        order: 20
        name: OS Optics lead
        description: Test stand-in for the design-team lead preset.
        plugins:
          - id: persona
            name: '@deepseek-ai/dsh-persona'
            config:
              prefix: You are the lead.
`

let rt: Runtime
test.beforeAll(async () => { rt = await startRuntime('design-mode', { profileRows: LEAD_ROW }) })
test.afterAll(async () => { await rt?.stop() })

const settingsFile = (): string => join(rt.root, 'userhome', '.os-optics', 'settings.json')
const savedMode = (): string | undefined => existsSync(settingsFile())
  ? JSON.parse(readFileSync(settingsFile(), 'utf8')).design_mode
  : undefined

/** The agent-preset registry's selected default (`selectedDefault`), or undefined. */
async function selectedPreset(): Promise<string | undefined> {
  const view = await rt.api('settings', 'describe', undefined, { args: {} })
  const row = (view.namespaces as { ns: string; value?: Record<string, unknown> }[])
    .find(n => n.ns === 'agent-preset-registry')
  return row?.value?.selectedDefault as string | undefined
}

test('the header design mode is the Kit setting, persists, and picks the default preset', async ({ page }) => {
  await openWorkbench(page, rt, { viewer: 'any' })
  const control = page.locator('[data-os-optics-design-mode]')
  const select = page.locator('[data-os-optics-design-mode-select]')
  await expect(control).toHaveAttribute('data-os-optics-design-mode', 'autonomous', { timeout: 30_000 })
  await expect(select).toHaveValue('autonomous')
  expect(existsSync(settingsFile()), 'the default needs no file: the Kit reads a missing setting as autonomous').toBe(false)
  await expect.poll(selectedPreset, { message: 'Autonomous starts new sessions with the lead' }).toBe('os-optics-lead')
  expect(rt.dshLog()).not.toMatch(/os-optics design mode/)

  await select.selectOption('user-directed')
  await expect(control).toHaveAttribute('data-os-optics-design-mode', 'user-directed')
  await expect.poll(savedMode).toBe('user-directed')
  const settings = JSON.parse(readFileSync(settingsFile(), 'utf8'))
  expect(settings.schema).toBe('os-optics-kit.settings')
  expect(settings.schema_version).toBe(1)
  await expect.poll(selectedPreset, { message: 'User-Directed gives the default preset back' }).toBeUndefined()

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

  // A default the user picks in Settings is theirs: the sync leaves it while the mode stays the same.
  await rt.api('settings', 'mutate', undefined,
    { args: { ns: 'agent-preset-registry', ops: [{ op: 'set', path: ['selectedDefault'], value: 'os-optics-lead' }] } })
  await page.waitForTimeout(3_000)
  expect(await selectedPreset(), 'a picked default survives the file polls').toBe('os-optics-lead')
  expect(rt.dshLog()).not.toMatch(/os-optics design mode/)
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
