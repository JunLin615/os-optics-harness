/**
 * After Undo import: what the result panel says about the model for new chats, against the real runtime. The live
 * default (the catalog route and whether it was ever chosen, as the model card beside it reads it) decides; the
 * launcher's record (`default_model_restored` {from, to}, or IMPORT_UNDO_DEFAULT_MODEL_UNUSABLE) only words it while
 * the live default is still the one the undo left. In every case the panel and the model card agree, before and after
 * the user picks a working model. Records are the launcher's own fixtures (test/fixtures/launcher-import); models are
 * the mock's.
 */
import { test, expect, type Browser, type Page } from '@playwright/test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openWorkbench, startRuntime, type Runtime } from './support.ts'
import { startEn, startZh } from '../../src/client/start-locales.ts'
import { DEFAULT_MODEL_PATH } from '../../src/import-contract.ts'

const LAUNCHER = join(import.meta.dirname, '..', 'fixtures', 'launcher-import')
const launcherFile = (name: string): any => JSON.parse(readFileSync(join(LAUNCHER, name), 'utf8'))
const report = launcherFile('import-done.report.json')
/** The route the import brought and the older folder's default (the report's `default_model.older`). */
const OLDER = report.default_model.older as { provider: string; model: string }

function shotPath(name: string, fallback: string): string {
  const dir = process.env.OS_OPTICS_HO_EVIDENCE ?? fallback
  mkdirSync(dir, { recursive: true })
  return join(dir, `${name}.png`)
}

/** A profile row naming the default model for new chats (a chosen default). */
const defaultRow = (provider: string, model: string): string => `- id: agent-default-model
  config:
    provider: ${provider}
    model: ${model}
`

async function startPage(browser: Browser, rt: Runtime, o: { locale?: string; colorScheme?: 'light' | 'dark' } = {}): Promise<Page> {
  const context = await browser.newContext({ locale: o.locale ?? 'en-US', colorScheme: o.colorScheme ?? 'light', viewport: { width: 1280, height: 792 } })
  const page = await context.newPage()
  await openWorkbench(page, rt, { viewer: 'any' })
  return page
}

/** Set the default model for new chats the way the model setup does (the plugin's own route, confirmed). */
async function chooseDefault(page: Page, provider: string, model: string): Promise<void> {
  const status = await page.evaluate(async ({ path, body }) => {
    const r = await fetch(path.replace(/^\//, ''), { credentials: 'same-origin', method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    return r.status
  }, { path: DEFAULT_MODEL_PATH, body: { provider, model, confirm: true } })
  expect(status).toBe(200)
}

interface Scenario {
  readonly name: string
  /** The undo's own record of the default model (the launcher's status fields). */
  readonly status: Record<string, unknown>
  /** Runtime options: which routes exist and which default is chosen. */
  readonly runtime: (model: string) => { modelRoute?: boolean; probes: string[]; profileRows?: string }
}

const SCENARIOS: readonly Scenario[] = [
  {
    // The undo left the older folder's default in place but took its route out: the live default is that one.
    name: 'unusable',
    status: { default_model_restored: null, default_model_error: { code: 'IMPORT_UNDO_DEFAULT_MODEL_UNUSABLE', params: { route: OLDER.provider, model: OLDER.model } } },
    runtime: () => ({ modelRoute: false, probes: ['ok', 'notools'], profileRows: defaultRow(OLDER.provider, OLDER.model) }),
  },
  {
    // The undo cleared the default (none was chosen before): the app's own default applies, and it cannot run here.
    name: 'cleared',
    status: { default_model_restored: { from: OLDER, to: null }, default_model_error: null },
    runtime: () => ({ modelRoute: false, probes: ['ok', 'notools'] }),
  },
  {
    // The undo put the earlier default back, and it works.
    name: 'restored',
    status: { default_model_restored: { from: OLDER, to: { provider: 'probe-ok', model: '{model}' } }, default_model_error: null },
    runtime: model => ({ modelRoute: false, probes: ['ok', 'notools'], profileRows: defaultRow('probe-ok', model) }),
  },
]

for (const scenario of SCENARIOS) {
  test.describe(`undo result, default model ${scenario.name}`, () => {
    test.describe.configure({ mode: 'serial' })
    let rt: Runtime
    let scratch: string
    let model: string
    test.beforeAll(async () => {
      scratch = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), `oso-undo-model-${scenario.name}-`))
      const dataDir = join(scratch, 'here', 'data')
      const dir = join(dataDir, 'oso', 'i', '1')
      mkdirSync(dir, { recursive: true })
      // The mock's model id, as every probe route lists it.
      model = 'os-optics-mock-model'
      const status = JSON.parse(JSON.stringify(scenario.status).replaceAll('{model}', model))
      writeFileSync(join(dir, 'request.json'), JSON.stringify(launcherFile('import-done.request.json')))
      writeFileSync(join(dir, 'report.json'), JSON.stringify({ ...report, status: 'rolled-back' }))
      writeFileSync(join(dir, 'status.json'), JSON.stringify({ ...launcherFile('undo-after-continuation.status.json'), ...status }))
      rt = await startRuntime(`undo-model-${scenario.name}`, { ...scenario.runtime(model), env: { OS_OPTICS_DATA_DIR: dataDir, OS_OPTICS_SHELL: 'portable' } })
      const catalog = await rt.api('models', 'catalog')
      for (const id of ['probe-ok', 'probe-notools']) {
        expect(catalog.groups.find((g: { id: string }) => g.id === id)?.models.map((m: { id: string }) => m.id)).toContain(model)
      }
    })
    test.afterAll(async () => {
      await rt?.stop()
      if (scratch !== undefined) rmSync(scratch, { recursive: true, force: true })
    })

    test('the panel follows the live default, before and after the user picks a working model', async ({ browser }, testInfo) => {
      for (const [locale, dict, scheme, tag] of [['en-US', startEn, 'light', 'en-light'], ['zh-CN', startZh, 'dark', 'zh-dark']] as const) {
        const page = await startPage(browser, rt, { locale, colorScheme: scheme })
        const start = page.locator('[data-os-optics-start]')
        const result = start.locator('[data-os-optics-import-result]')
        await expect(result).toHaveAttribute('data-os-optics-import-result', 'rolled-back', { timeout: 30_000 })
        const card = start.locator('[data-os-optics-model-status]')
        const line = result.locator('[data-os-optics-undo-model]')
        if (scenario.name === 'unusable') {
          // Still the default the undo made unusable: the undo's warning, in words, with the way out.
          await expect(card).toHaveAttribute('data-os-optics-model-status', 'unusable', { timeout: 30_000 })
          await expect(line).toHaveAttribute('data-os-optics-undo-model', 'unusable')
          await expect(line).toHaveAttribute('data-os-optics-undo-model-cause', 'undo')
          await expect(line).toContainText(dict['res.undoModelUnusable'].split('{label}')[0]!)
          await expect(line).not.toContainText('IMPORT_UNDO_DEFAULT_MODEL_UNUSABLE')
        } else if (scenario.name === 'cleared') {
          // The app's own default, which nobody chose, cannot run: a choice to make, said as the card says it.
          await expect(card).toHaveAttribute('data-os-optics-model-status', 'choose', { timeout: 30_000 })
          await expect(line).toHaveAttribute('data-os-optics-undo-model', 'choose')
          await expect(line.locator('p')).toHaveText(dict['mdl.choose'])
          await expect(card).toContainText(dict['mdl.choose'])
        } else {
          await expect(card).toHaveAttribute('data-os-optics-model-status', 'ready', { timeout: 30_000 })
          await expect(line).toHaveAttribute('data-os-optics-undo-model', 'restored')
          // The same model the card names.
          const named = (await card.locator('[data-os-optics-route-label]').textContent())!.replace(dict['mdl.ready'].replace('{label}', ''), '')
          expect(named.length).toBeGreaterThan(0)
          await expect(line).toContainText(named)
        }
        await line.scrollIntoViewIfNeeded()
        await page.screenshot({ path: shotPath(`undo-model-${scenario.name}-before-${tag}`, testInfo.outputDir) })
        if (scenario.name !== 'restored') {
          // "Choose a model" opens the model setup.
          await line.locator('[data-os-optics-undo-choose-model]').click()
          await expect(start.locator('[data-os-optics-model-setup]')).toBeVisible()
        }
        await page.context().close()
      }

      // The user picks another working model for new chats.
      const page = await startPage(browser, rt)
      const start = page.locator('[data-os-optics-start]')
      const result = start.locator('[data-os-optics-import-result]')
      await expect(result).toHaveAttribute('data-os-optics-import-result', 'rolled-back', { timeout: 30_000 })
      await chooseDefault(page, 'probe-notools', model)
      const card = start.locator('[data-os-optics-model-status]')
      await expect(card).toHaveAttribute('data-os-optics-model-status', 'ready', { timeout: 30_000 })
      // Nothing stale beside the card: no warning, no "again, as before the import".
      await expect(result.locator('[data-os-optics-undo-model]')).toHaveCount(0)
      await expect(result).not.toContainText(startEn['res.undoModelCleared'])
      await expect(result).not.toContainText(startEn['res.undoModelRestored'].split('{label}')[0]!)
      await result.scrollIntoViewIfNeeded()
      await page.screenshot({ path: shotPath(`undo-model-${scenario.name}-after-en-light`, testInfo.outputDir) })
      await page.context().close()
      // A fresh browser agrees.
      const fresh = await startPage(browser, rt, { locale: 'zh-CN', colorScheme: 'dark' })
      const freshResult = fresh.locator('[data-os-optics-start] [data-os-optics-import-result]')
      await expect(freshResult).toHaveAttribute('data-os-optics-import-result', 'rolled-back', { timeout: 30_000 })
      await expect(fresh.locator('[data-os-optics-start] [data-os-optics-model-status]')).toHaveAttribute('data-os-optics-model-status', 'ready', { timeout: 30_000 })
      await expect(freshResult.locator('[data-os-optics-undo-model]')).toHaveCount(0)
      await fresh.context().close()
    })
  })
}
