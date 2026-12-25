/**
 * The Start view against the real runtime: it shows itself without a usable
 * model route, the model picker tests a model and makes it the default for new
 * chats without a chat, Test connection reports each failure class in the
 * user's language (from the Host route, through the real runtime's model stack
 * and the loopback mock's connection probes), the entry points leave unsent
 * drafts only, and the example needs no model call. Model routes are the
 * loopback mock's fixtures, never a real provider.
 */
import { test, expect, type Browser, type Page } from '@playwright/test'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { MOCK_LATE_KEY_REF, openWorkbench, startRuntime, type Runtime } from './support.ts'
import { en, zh, type WorkbenchDict } from '../../src/client/locales.ts'
import { CHECK_TOOL, FAILURE_CLASSES, type FailureClass } from '../../src/connection-check.ts'
import { draftText } from '../../src/client/onboarding.ts'
import { startEn, startZh, type StartDict } from '../../src/client/start-locales.ts'

/** The Host check's per-step limit in these runs, and a probe that answers well after it. */
const STEP_TIMEOUT_MS = 2000
const SLOW = `slow-${STEP_TIMEOUT_MS * 5}`

/** Probe route -> the class the user must be told (the mock's probes, see PROBES there). */
const PROBE_CLASSES: Readonly<Record<string, FailureClass | 'ok'>> = {
  ok: 'ok',
  auth: 'auth',
  nomodel: 'unknown-model',
  notools: 'no-tool-calls',
  toolsrefused: 'no-tool-calls',
  webpage: 'wrong-address',
  [SLOW]: 'timeout',
  ratelimit: 'rate-limit',
  refused: 'unreachable',
}

/** Screenshots for review go to OS_OPTICS_HO_EVIDENCE when set, else to the test's output folder. */
function shotPath(name: string, fallback: string): string {
  const dir = process.env.OS_OPTICS_HO_EVIDENCE ?? fallback
  mkdirSync(dir, { recursive: true })
  return join(dir, `${name}.png`)
}

const tr = (dict: WorkbenchDict, key: keyof WorkbenchDict): string => dict[key]
const ts = (dict: StartDict, key: keyof StartDict): string => dict[key]

async function startPage(browser: Browser, rt: Runtime, options: { locale?: string; colorScheme?: 'light' | 'dark' } = {}): Promise<Page> {
  const context = await browser.newContext({ locale: options.locale ?? 'en-US', colorScheme: options.colorScheme ?? 'light', viewport: { width: 1400, height: 900 } })
  const page = await context.newPage()
  await openWorkbench(page, rt, { viewer: 'any' })
  return page
}

/**
 * Mock requests that belong to a model turn. Connection checks are not turns: the probe routes, model listings,
 * and completions that offer only the check's own tool.
 */
function turnRequests(rt: Runtime): unknown[] {
  return rt.mock.requests().filter(r => r.classification !== 'probe' && r.method !== 'GET'
    && !(r.toolNames?.length === 1 && r.toolNames[0] === CHECK_TOOL))
}

test.describe('without a usable model route', () => {
  let rt: Runtime
  test.beforeAll(async () => { rt = await startRuntime('onboarding-keyless', { modelRoute: 'keyless' }) })
  test.afterAll(async () => { await rt?.stop() })

  test('the Start view shows itself, says no model is connected, and stays for the user once a key is saved', async ({ browser }) => {
    const page = await startPage(browser, rt)
    const start = page.locator('[data-os-optics-start]')
    await expect(start).toBeVisible()
    await expect(start).toHaveAttribute('data-os-optics-route', 'none')
    await expect(page.locator('[data-os-optics-start-toggle]')).toHaveAttribute('aria-pressed', 'true')
    await expect(start.locator('[data-os-optics-model-status]')).toHaveAttribute('data-os-optics-model-status', 'none')
    await expect(start.locator('[data-os-optics-model-status]')).toHaveText(ts(startEn, 'mdl.noneViewer'))
    // Progressive: the setup and the upstream Models page unfold only on demand.
    await expect(start.locator('[data-os-optics-model-setup]')).toHaveCount(0)
    await start.locator('[data-os-optics-model-setup-toggle]').click()
    await expect(start.locator('[data-os-optics-model-picker-empty]')).toHaveText(ts(startEn, 'pick.none'))
    await expect(page.locator('[data-os-optics-models-embed]')).toHaveCount(0)
    await start.locator('[data-os-optics-models-advanced] > summary').click()
    // The upstream Models page is embedded, not a copy of it.
    await expect(page.locator('[data-os-optics-models-embed]')).not.toBeEmpty()
    await expect(page.locator('[data-os-optics-models-unavailable]')).toHaveCount(0)

    // The user saves a key (as the Models page does): the route becomes usable and the view stays put.
    const secret = `late-${Date.now().toString(36)}-not-shown`
    await rt.api('credentials', 'set', undefined, { args: { ref: MOCK_LATE_KEY_REF, value: secret } })
    await expect(start).toHaveAttribute('data-os-optics-route', 'ready', { timeout: 30_000 })
    await expect(start).toBeVisible()
    const picker = start.locator('[data-os-optics-model-picker]')
    await expect(picker).toBeVisible()
    await start.locator('[data-os-optics-model-picker-wrap] [data-os-optics-test-connection]').click()
    const result = start.locator('[data-os-optics-model-picker-wrap] .osw-test-result')
    await expect(result).toHaveAttribute('data-os-optics-test-state', 'ok', { timeout: 30_000 })
    await expect(result.locator('.osw-test-title')).toHaveText(tr(en, 'test.ok'))
    // The chosen model is already the default: nothing to switch.
    await expect(start.locator('[data-os-optics-use-model]')).toHaveCount(0)
    expect(await page.content(), 'no secret reaches the page').not.toContain(secret)
    const outcome = await page.evaluate(() => globalThis.__OS_OPTICS_WORKBENCH__!.start().test)
    expect(JSON.stringify(outcome)).not.toContain(secret)

    // A later page load with a usable route does not show it; the header button still does.
    await page.reload()
    await expect(page.locator('[data-os-optics-workbench]')).toHaveAttribute('data-os-optics-start-visible', 'false')
    await expect.poll(() => page.evaluate(() => globalThis.__OS_OPTICS_WORKBENCH__!.start().state.route.state)).toBe('ready')
    await expect(start).toHaveCount(0)
    await page.locator('[data-os-optics-start-toggle]').click()
    await expect(start).toBeVisible()
    await page.locator('[data-os-optics-start-close]').click()
    await expect(start).toHaveCount(0)
    expect(turnRequests(rt), 'onboarding sent no model turn').toEqual([])
    await page.context().close()
  })
})

test.describe('a LAN-only installation', () => {
  let rt: Runtime
  test.beforeAll(async () => { rt = await startRuntime('onboarding-lan', { modelRoute: false, composition: ['common', 'gui', 'lanOnly', 'lanOnlyGui'] }) })
  test.afterAll(async () => { await rt?.stop() })

  test('the setup starts with a local server and names no DeepSeek card', async ({ browser }) => {
    const page = await startPage(browser, rt)
    await page.locator('[data-os-optics-model-setup-toggle]').click()
    const setup = page.locator('[data-os-optics-model-setup]')
    await expect(setup.locator('[data-os-optics-setup-guide]')).toHaveAttribute('data-os-optics-setup-guide', 'local')
    await expect(setup.locator('[data-os-optics-setup-choice]')).toHaveCount(2)
    await setup.locator('[data-os-optics-models-advanced] > summary').click()
    await expect(page.locator('[data-os-optics-models-embed]')).not.toBeEmpty()
    await expect(setup).not.toContainText('DeepSeek')
    await page.context().close()
  })
})

test.describe('default model unusable while another route works', () => {
  // The shipped default (DeepSeek, no key) next to one working custom route: what the gateway and local guides lead to.
  let rt: Runtime
  test.beforeAll(async () => { rt = await startRuntime('onboarding-default', { modelRoute: false, probes: ['ok'] }) })
  test.afterAll(async () => { await rt?.stop() })

  test('Add provider under Advanced shows both of its tabs whole at the app\'s usual window size', async ({ browser }, testInfo) => {
    for (const [locale, add] of [['en-US', 'Add model provider'], ['zh-CN', '添加模型提供商']] as const) {
      const page = await startPage(browser, rt, { locale })
      await page.setViewportSize({ width: 1280, height: 792 })
      await page.locator('[data-os-optics-model-setup-toggle]').click()
      await page.locator('[data-os-optics-models-advanced] > summary').click()
      const embed = page.locator('[data-os-optics-models-embed]')
      await embed.getByRole('button', { name: add, exact: true }).click()
      const tabs = embed.getByRole('tab')
      await expect(tabs).toHaveCount(2)
      const cut = await tabs.evaluateAll(all => all.flatMap((tab) => {
        const box = tab.getBoundingClientRect()
        const card = tab.closest('[role="tablist"]')!.parentElement!.getBoundingClientRect()
        const whole = tab.scrollWidth <= tab.clientWidth && tab.scrollHeight <= tab.clientHeight && box.left >= card.left - 0.5 && box.right <= card.right + 0.5
        return whole ? [] : [{ text: tab.textContent, left: box.left, right: box.right, card: [card.left, card.right] }]
      }))
      expect(cut).toEqual([])
      await tabs.last().click()
      await expect(tabs.last()).toHaveAttribute('aria-selected', 'true')
      await tabs.last().scrollIntoViewIfNeeded()
      await page.screenshot({ path: shotPath(`add-provider-tabs-${locale}`, testInfo.outputDir) })
      await page.context().close()
    }
  })

  test('the Start view asks for a model for new chats (the default nobody chose cannot run), in zh dark', async ({ browser }, testInfo) => {
    const page = await startPage(browser, rt, { locale: 'zh-CN', colorScheme: 'dark' })
    const start = page.locator('[data-os-optics-start]')
    await expect(start).toBeVisible()
    await expect(start).toHaveAttribute('data-os-optics-route', 'unusable')
    // M1: the runtime's own default was never chosen, so this is a choice to make, not an error about it.
    const status = start.locator('[data-os-optics-model-status]')
    await expect(status).toHaveAttribute('data-os-optics-model-status', 'choose')
    await expect(status).toHaveText(ts(startZh, 'mdl.choose'))
    await expect(status).not.toContainText('deepseek-flash')
    await page.screenshot({ path: shotPath('start-default-unusable-zh-dark', testInfo.outputDir), fullPage: true })
    await page.context().close()
  })

  test('the Start view shows itself, does not say ready, and turns ready once a tested model is used for new chats', async ({ browser }, testInfo) => {
    const page = await startPage(browser, rt)
    const start = page.locator('[data-os-optics-start]')
    await expect(start).toBeVisible()
    await expect(start).toHaveAttribute('data-os-optics-route', 'unusable')
    await expect(page.locator('[data-os-optics-workbench]')).toHaveAttribute('data-os-optics-start-visible', 'true')
    // Not "ready", and not an error about a default nobody chose: a choice to make (M1).
    const status = start.locator('[data-os-optics-model-status]')
    await expect(status).toHaveAttribute('data-os-optics-model-status', 'choose')
    await expect(status).toHaveText(ts(startEn, 'mdl.choose'))
    const state = await page.evaluate(() => globalThis.__OS_OPTICS_WORKBENCH__!.start())
    expect(state.visible).toBe(true)
    expect(state.state.route).toMatchObject({ state: 'unusable', provider: 'deepseek-official', routable: ['probe-ok'] })

    // The picker lists what works now (the catalog's routes), starting on it since the default is not listed.
    await start.locator('[data-os-optics-model-setup-toggle]').click()
    const catalog = await rt.api('models', 'catalog')
    const working = catalog.groups.find((g: { id: string }) => g.id === 'probe-ok')
    const picker = start.locator('[data-os-optics-model-picker]')
    await expect(picker.locator('optgroup')).toHaveCount(catalog.groups.length)
    await expect(picker.locator('optgroup').first()).toHaveAttribute('label', working.name)
    // "Use for new chats" waits for a passed test.
    const use = start.locator('[data-os-optics-use-model]')
    await expect(use).toBeDisabled()
    await start.locator('[data-os-optics-model-picker-wrap] [data-os-optics-test-connection]').click()
    const result = start.locator('[data-os-optics-model-picker-wrap] .osw-test-result')
    await expect(result).toHaveAttribute('data-os-optics-test-state', 'ok', { timeout: 30_000 })
    await expect(use).toBeEnabled()
    await page.screenshot({ path: shotPath('start-picker-tested-en-light', testInfo.outputDir), fullPage: true })
    const sessionId = await page.locator('[data-os-optics-workbench]').getAttribute('data-session-id')
    await use.click()
    await expect(start.locator('[data-os-optics-use-model-result]')).toHaveAttribute('data-os-optics-use-model-result', 'used')
    await expect.poll(async () => (await rt.api('models', 'catalog'))?.default, { timeout: 30_000 })
      .toMatchObject({ provider: 'probe-ok', model: working.models[0].id })
    await expect(start).toHaveAttribute('data-os-optics-route', 'ready', { timeout: 30_000 })
    await expect(status).toContainText(working.name)
    await expect(use).toHaveCount(0)

    // A later load with a working default does not show it by itself.
    await page.reload()
    await expect.poll(() => page.evaluate(() => globalThis.__OS_OPTICS_WORKBENCH__!.start().state.route.state), { timeout: 30_000 }).toBe('ready')
    await expect(page.locator('[data-os-optics-workbench]')).toHaveAttribute('data-os-optics-start-visible', 'false')
    if (sessionId !== null) expect(rt.sessionTrace(sessionId).filter(r => r.type === 'turn/start')).toEqual([])
    expect(turnRequests(rt), 'choosing a model sent no turn').toEqual([])
    await page.context().close()
  })
})

test.describe('Test connection failure classes', () => {
  let rt: Runtime
  test.beforeAll(async () => {
    rt = await startRuntime('onboarding-probes', {
      probes: Object.keys(PROBE_CLASSES),
      env: { OS_OPTICS_CONNECTION_TEST_TIMEOUT_MS: String(STEP_TIMEOUT_MS) },
    })
  })
  test.afterAll(async () => { await rt?.stop() })

  for (const [locale, dict, tag] of [['en-US', en, 'en'], ['zh-CN', zh, 'zh']] as const) {
    test(`each provider card reports its class in ${tag}`, async ({ browser }, testInfo) => {
      const page = await startPage(browser, rt, { locale, colorScheme: tag === 'zh' ? 'dark' : 'light' })
      // A usable route: the view stays closed until the user opens it.
      await expect(page.locator('[data-os-optics-workbench]')).toHaveAttribute('data-os-optics-start-visible', 'false')
      await page.locator('[data-os-optics-start-toggle]').click()
      await page.locator('[data-os-optics-model-setup-toggle]').click()
      await page.locator('[data-os-optics-models-advanced] > summary').click()
      for (const [probe, expected] of Object.entries(PROBE_CLASSES)) {
        const card = page.locator(`[data-os-optics-card-test="probe-${probe}"]`)
        await card.scrollIntoViewIfNeeded()
        await card.locator('button').click()
        const result = card.locator('.osw-test-result')
        if (expected === 'ok') {
          await expect(result).toHaveAttribute('data-os-optics-test-state', 'ok', { timeout: 30_000 })
          await expect(result.locator('.osw-test-title')).toHaveText(tr(dict, 'test.ok'))
        } else {
          await expect(result).toHaveAttribute('data-os-optics-test-class', expected, { timeout: 30_000 })
          await expect(result.locator('.osw-test-title')).toHaveText(tr(dict, `test.fail.${expected}`))
          await expect(result.locator('.osw-test-hint')).toHaveText(tr(dict, `test.hint.${expected}`))
        }
      }
      await page.locator('[data-os-optics-card-test="probe-auth"]').scrollIntoViewIfNeeded()
      await page.screenshot({ path: shotPath(`test-connection-${tag}-${tag === 'zh' ? 'dark' : 'light'}`, testInfo.outputDir) })
      // The mock's 401 names a masked key; the Host's detail shows the server's words, never a stored key.
      const details = await page.locator('[data-os-optics-test-detail]').allTextContents()
      for (const text of details) expect(text).not.toContain('mock-not-a-secret')
      expect(turnRequests(rt), 'tests are probes, not turns').toEqual([])
      await page.context().close()
    })
  }

  test('every failure class has its own message and hint in en and zh', () => {
    for (const failure of FAILURE_CLASSES) {
      for (const dict of [en, zh]) {
        expect(tr(dict, `test.fail.${failure}`)).not.toBe('')
        expect(tr(dict, `test.hint.${failure}`)).not.toBe('')
      }
    }
  })
})

test.describe('entry points', () => {
  let rt: Runtime
  test.beforeAll(async () => { rt = await startRuntime('onboarding-entries') })
  test.afterAll(async () => { await rt?.stop() })

  test('each entry point leaves an unsent draft and the example needs no model', async ({ browser }) => {
    const page = await startPage(browser, rt)
    await expect(page.locator('[data-os-optics-viewer-state]')).toHaveAttribute('data-os-optics-viewer-state', 'connected', { timeout: 30_000 })
    const sessionId = await page.locator('[data-os-optics-workbench]').getAttribute('data-session-id')
    const composer = page.locator('[data-os-optics-chat] [data-composer-input]')
    const t = (key: keyof WorkbenchDict): string => en[key]
    const firstLine = (text: string): string => text.split('\n')[0]!

    const open = async (): Promise<void> => {
      await page.locator('[data-os-optics-start-toggle]').click()
      await expect(page.locator('[data-os-optics-start]')).toBeVisible()
    }
    await open()
    await page.locator('[data-os-optics-entry="new"]').click()
    await expect(page.locator('[data-os-optics-start]')).toHaveCount(0)
    await expect(composer).toContainText(firstLine(draftText('new', t)))
    // Pressed again: the draft is there once.
    await open()
    await page.locator('[data-os-optics-entry="new"]').click()
    await expect(page.locator('[data-os-optics-start]')).toHaveCount(0)
    await page.waitForTimeout(1000)
    expect((await composer.innerText()).split(firstLine(draftText('new', t))).length - 1).toBe(1)

    await open()
    await page.locator('.oss-more > summary').click()
    await page.locator('[data-os-optics-entry="analyze"]').click()
    await expect(composer).toContainText(firstLine(draftText('analyze', t)))
    // `append`: the earlier draft is kept.
    await expect(composer).toContainText(firstLine(draftText('new', t)))

    await open()
    await page.locator('.oss-more > summary').click()
    await page.locator('[data-os-optics-entry="prescription"]').click()
    await expect(composer).toContainText(firstLine(draftText('prescription', t)))

    // Nothing was sent: no turn in the Session, no model request.
    await page.waitForTimeout(1000)
    expect(rt.sessionTrace(sessionId!).filter(r => r.type === 'turn/start')).toEqual([])
    expect(turnRequests(rt)).toEqual([])

    // Example, without the Viewer capability: the entry says it only shows the Viewer (the workspace's starter design).
    await open()
    const exampleEntry = page.locator('[data-os-optics-entry="example"]')
    const exampleCard = page.locator('[data-os-optics-begin-card]')
    await expect(exampleEntry).toHaveAttribute('data-os-optics-example-mode', 'viewer')
    await expect(exampleCard.locator('h2')).toHaveText(startEn['example.viewerHeading'])
    await expect(exampleEntry).toHaveText(startEn['example.viewerButton'])
    await exampleEntry.click()
    await expect(page.locator('[data-os-optics-start]')).toHaveCount(0)
    expect(rt.viewer.reports().some(r => (r.message as { type?: string } | undefined)?.type === 'os-optics.example.show')).toBe(false)

    // With the capability, the Viewer is asked to show its own example.
    await rt.restartViewer({ capabilities: ['context', 'examples'] })
    rt.writeViewerEndpoint()
    await expect.poll(() => page.evaluate(() => globalThis.__OS_OPTICS_WORKBENCH__!.viewer()?.authenticated), { timeout: 30_000 }).toBe(true)
    await expect.poll(() => page.evaluate(() => globalThis.__OS_OPTICS_WORKBENCH__!.viewer()?.pool.find(e => e.visible)?.capabilities)).toContain('examples')
    await open()
    await expect(exampleEntry).toHaveAttribute('data-os-optics-example-mode', 'example')
    await expect(exampleCard.locator('h2')).toHaveText(startEn['example.heading'])
    await expect(exampleEntry).toHaveText(startEn['example.button'])
    await exampleEntry.click()
    await expect(page.locator('[data-os-optics-start]')).toHaveCount(0)
    await expect.poll(() => rt.viewer.reports().filter(r => r.kind === 'received' && (r.message as { type?: string }).type === 'os-optics.example.show').length).toBe(1)
    expect(rt.sessionTrace(sessionId!).filter(r => r.type === 'turn/start')).toEqual([])
    expect(turnRequests(rt)).toEqual([])
    await page.context().close()
  })
})
