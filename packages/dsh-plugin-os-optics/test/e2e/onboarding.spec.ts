/**
 * The Start view against the real runtime: it shows itself without a usable
 * model route, Test connection reports each failure class in the user's
 * language (from the Host route, through the real runtime's model stack and
 * the loopback mock's connection probes), the entry points leave unsent
 * drafts only, and the example needs no model call.
 */
import { test, expect, type Browser, type Page } from '@playwright/test'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { MOCK_LATE_KEY_REF, openWorkbench, startRuntime, type Runtime } from './support.ts'
import { en, zh, type WorkbenchDict } from '../../src/client/locales.ts'
import { CHECK_TOOL, FAILURE_CLASSES, type FailureClass } from '../../src/connection-check.ts'
import { draftText } from '../../src/client/onboarding.ts'

/** The Host check's per-step limit in these runs, and a probe that answers well after it. */
const STEP_TIMEOUT_MS = 2000
const SLOW = `slow-${STEP_TIMEOUT_MS * 5}`

/** Probe route -> the class the user must be told (the mock's probes, see PROBES there). */
const PROBE_CLASSES: Readonly<Record<string, FailureClass | 'ok'>> = {
  ok: 'ok',
  auth: 'auth',
  nomodel: 'unknown-model',
  notools: 'no-tool-calls',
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

  test('the Start view shows itself, names the missing key, and stays for the user once a key is saved', async ({ browser }) => {
    const page = await startPage(browser, rt)
    const start = page.locator('[data-os-optics-start]')
    await expect(start).toBeVisible()
    await expect(start).toHaveAttribute('data-os-optics-route', 'none')
    await expect(page.locator('[data-os-optics-start-toggle]')).toHaveAttribute('aria-pressed', 'true')
    // The upstream Models page is embedded, not a copy of it.
    await expect(page.locator('[data-os-optics-models-embed]')).not.toBeEmpty()
    await expect(page.locator('[data-os-optics-models-unavailable]')).toHaveCount(0)

    await page.locator('.osw-start-actions [data-os-optics-test-connection]').click()
    const result = page.locator('.osw-start-actions + .osw-test-result')
    await expect(result).toHaveAttribute('data-os-optics-test-state', 'failed')
    await expect(result).toHaveAttribute('data-os-optics-test-class', 'missing-key')
    await expect(result.locator('.osw-test-title')).toHaveText(tr(en, 'test.fail.missing-key'))
    await expect(result.locator('.osw-test-hint')).toHaveText(tr(en, 'test.hint.missing-key'))

    // The user saves a key (as the Models page does): the route becomes usable and the view stays put.
    const secret = `late-${Date.now().toString(36)}-not-shown`
    await rt.api('credentials', 'set', undefined, { args: { ref: MOCK_LATE_KEY_REF, value: secret } })
    await expect(start).toHaveAttribute('data-os-optics-route', 'ready', { timeout: 30_000 })
    await expect(start).toBeVisible()
    await page.locator('.osw-start-actions [data-os-optics-test-connection]').click()
    await expect(result).toHaveAttribute('data-os-optics-test-state', 'ok')
    await expect(result.locator('.osw-test-title')).toHaveText(tr(en, 'test.ok'))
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

test.describe('default model unusable while another route works', () => {
  // The shipped default (DeepSeek, no key) next to one working custom route: what the gateway and local guides lead to.
  let rt: Runtime
  test.beforeAll(async () => { rt = await startRuntime('onboarding-default', { modelRoute: false, probes: ['ok'] }) })
  test.afterAll(async () => { await rt?.stop() })

  test('the Start view says the default cannot run, in zh dark', async ({ browser }, testInfo) => {
    const page = await startPage(browser, rt, { locale: 'zh-CN', colorScheme: 'dark' })
    const start = page.locator('[data-os-optics-start]')
    await expect(start).toBeVisible()
    await expect(start).toHaveAttribute('data-os-optics-route', 'unusable')
    await expect(start.locator('[data-os-optics-route-unusable]')).toHaveText(tr(zh, 'model.unusable'))
    await expect(start.locator('.osw-start-ok')).toHaveCount(0)
    await page.screenshot({ path: shotPath('start-default-unusable-zh-dark', testInfo.outputDir) })
    await page.context().close()
  })

  test('the Start view shows itself, does not say ready, and turns ready once a working model is chosen', async ({ browser }, testInfo) => {
    const page = await startPage(browser, rt)
    const start = page.locator('[data-os-optics-start]')
    await expect(start).toBeVisible()
    await expect(start).toHaveAttribute('data-os-optics-route', 'unusable')
    await expect(page.locator('[data-os-optics-workbench]')).toHaveAttribute('data-os-optics-start-visible', 'true')
    // Not "Model ready": the warning, the default named by its display name, and what works now.
    await expect(start.locator('.osw-start-ok')).toHaveCount(0)
    await expect(start.locator('[data-os-optics-route-unusable]')).toHaveText(tr(en, 'model.unusable'))
    const label = await start.locator('[data-os-optics-route-label]').textContent()
    expect(label).toContain('deepseek-flash')
    expect(label).not.toMatch(/^deepseek-official/)
    await expect(start.locator('[data-os-optics-route-working]')).toHaveText('Probe ok')
    await expect(start.locator('[data-os-optics-make-default]')).toHaveText(tr(en, 'setup.makeDefault'))
    const state = await page.evaluate(() => globalThis.__OS_OPTICS_WORKBENCH__!.start())
    expect(state.visible).toBe(true)
    expect(state.state.route).toMatchObject({ state: 'unusable', provider: 'deepseek-official', routable: ['probe-ok'] })

    // Test connection checks the same default and agrees.
    await page.locator('.osw-start-actions [data-os-optics-test-connection]').click()
    const result = page.locator('.osw-start-actions + .osw-test-result')
    await expect(result).toHaveAttribute('data-os-optics-test-class', 'missing-key', { timeout: 30_000 })
    await page.screenshot({ path: shotPath('start-default-unusable-en-light', testInfo.outputDir) })

    // The fix the view names: open a session and pick the working model in the chat box's model menu.
    const sessionId = await page.locator('[data-os-optics-workbench]').getAttribute('data-session-id')
    await page.locator('[data-os-optics-entry="new"]').click()
    await expect(start).toHaveCount(0)
    const trigger = page.locator('[data-os-optics-chat] button[aria-haspopup="menu"][aria-label^="Select model"]')
    await trigger.click()
    await page.locator('[data-model-menu] [role="menuitemradio"]:has([data-provider-id="probe-ok"])').first().click()
    await expect.poll(async () => (await rt.api('models', 'catalog'))?.default?.provider, { timeout: 30_000 }).toBe('probe-ok')
    await page.locator('[data-os-optics-start-toggle]').click()
    await expect(start).toHaveAttribute('data-os-optics-route', 'ready', { timeout: 30_000 })
    await expect(start.locator('.osw-start-ok [data-os-optics-route-label]')).toContainText('Probe ok')
    await page.locator('.osw-start-actions [data-os-optics-test-connection]').click()
    await expect(result).toHaveAttribute('data-os-optics-test-state', 'ok', { timeout: 30_000 })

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
      await page.locator('.osw-start-change > summary').click()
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

    await open()
    await page.locator('[data-os-optics-entry="analyze"]').click()
    await expect(composer).toContainText(firstLine(draftText('analyze', t)))
    // `append`: the earlier draft is kept.
    await expect(composer).toContainText(firstLine(draftText('new', t)))

    await open()
    await page.locator('[data-os-optics-entry="open"]').click()
    await page.locator('[data-os-optics-entry="prescription"]').click()
    await expect(composer).toContainText(firstLine(draftText('prescription', t)))

    // Nothing was sent: no turn in the Session, no model request.
    await page.waitForTimeout(1000)
    expect(rt.sessionTrace(sessionId!).filter(r => r.type === 'turn/start')).toEqual([])
    expect(turnRequests(rt)).toEqual([])

    // Example, without the Viewer capability: the entry says it only shows the Viewer (the workspace's starter design).
    await open()
    const exampleEntry = page.locator('[data-os-optics-entry="example"]')
    await expect(exampleEntry).toHaveAttribute('data-os-optics-example-mode', 'viewer')
    await expect(exampleEntry.locator('.osw-choice-title')).toHaveText(t('begin.viewer'))
    await expect(exampleEntry.locator('.osw-choice-hint')).toHaveText(t('begin.viewerHint'))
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
    await expect(exampleEntry.locator('.osw-choice-title')).toHaveText(t('begin.example'))
    await expect(exampleEntry.locator('.osw-choice-hint')).toHaveText(t('begin.exampleHint'))
    await exampleEntry.click()
    await expect(page.locator('[data-os-optics-start]')).toHaveCount(0)
    await expect.poll(() => rt.viewer.reports().filter(r => r.kind === 'received' && (r.message as { type?: string }).type === 'os-optics.example.show').length).toBe(1)
    expect(rt.sessionTrace(sessionId!).filter(r => r.type === 'turn/start')).toEqual([])
    expect(turnRequests(rt)).toEqual([])
    await page.context().close()
  })
})

test.describe('first start screenshots', () => {
  let rt: Runtime
  test.beforeAll(async () => { rt = await startRuntime('onboarding-first-start', { modelRoute: false }) })
  test.afterAll(async () => { await rt?.stop() })

  for (const [locale, dict, tag] of [['en-US', en, 'en'], ['zh-CN', zh, 'zh']] as const) {
    for (const colorScheme of ['light', 'dark'] as const) {
      test(`Start view, ${tag}, ${colorScheme}`, async ({ browser }, testInfo) => {
        const page = await startPage(browser, rt, { locale, colorScheme })
        const start = page.locator('[data-os-optics-start]')
        await expect(start).toBeVisible()
        await expect(start.locator('h1')).toHaveText(tr(dict, 'start.title'))
        await expect(page.locator('[data-os-optics-start-toggle]')).toHaveText(tr(dict, 'start.open'))
        await page.screenshot({ path: shotPath(`start-${tag}-${colorScheme}`, testInfo.outputDir) })
        await page.locator('[data-os-optics-setup-choice="local"]').click()
        await page.locator('[data-os-optics-local-guide]').scrollIntoViewIfNeeded()
        await page.screenshot({ path: shotPath(`start-local-${tag}-${colorScheme}`, testInfo.outputDir) })
        await page.locator('[data-os-optics-begin-card]').scrollIntoViewIfNeeded()
        await page.screenshot({ path: shotPath(`start-begin-${tag}-${colorScheme}`, testInfo.outputDir) })
        await page.context().close()
      })
    }
  }
})
