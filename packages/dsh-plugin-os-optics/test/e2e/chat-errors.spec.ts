/**
 * What the user sees when a model request fails in a conversation, with the product composition and the mock model:
 *
 * - the failed turn names the cause and what to try in the display language, with the provider's words under Technical
 *   details; Test connection answers in place, and Model setup opens the Start view's model part;
 * - a server whose context is too short for a first message fails Test connection, although its tiny request passes;
 * - a model that goes away in the middle of a design run: the work done so far, a helper's file, a background job, a
 *   message the user queued and the text in the chat box all survive, and "continue" goes on where the run stopped.
 */
import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { test, expect, type Browser, type Page } from '@playwright/test'
import { MIN_CONTEXT_TOKENS } from '../../src/connection-check.ts'
import { en, zh } from '../../src/client/locales.ts'
import { startEn, startZh } from '../../src/client/start-locales.ts'
import { failureText } from '../../src/client/turn-error.ts'
import { SHELL } from '../support/agent-shell.ts'
import { openWorkbench, startRuntime, submitBrief, type Runtime } from './support.ts'
// @ts-expect-error -- plain ESM fixture without declarations
import { MOCK_MODEL_ID, scriptMarker } from '../fixtures/mock-model/server.mjs'

test.describe.configure({ mode: 'serial' })
test.setTimeout(240_000)

const LANGUAGES = { 'en-US': { ...en, ...startEn }, 'zh-CN': { ...zh, ...startZh } } as const
type Locale = keyof typeof LANGUAGES
const row = (page: Page) => page.locator('[data-os-optics-chat] [data-os-optics-turn-error]')
const endings = (rt: Runtime, sessionId: string) =>
  rt.sessionTrace(sessionId).filter(r => r.type === 'turn/end').map(r => (r as { data?: { reason?: { kind?: string } } }).data?.reason?.kind)

/** The working route: `selectModel` also makes a probe route the default, so the last test asks for this one. */
let working: { provider: string; model: string }
let rt: Runtime & { readonly mock: { outage(on: boolean): void; bodies(): unknown[] } }
test.beforeAll(async () => {
  rt = await startRuntime('chat-errors', { composition: true, probes: ['toolsrefused', 'webpage', 'smallcontext', 'auth'] }) as typeof rt
  working = (await rt.api('models', 'catalog')).default
})
test.afterAll(async () => { await rt?.stop() })

/** A page on a conversation of its own that uses one probe route. */
async function conversationOn(browser: Browser, provider: string, locale: Locale): Promise<{ page: Page; sessionId: string }> {
  const context = await browser.newContext({ locale, viewport: { width: 1400, height: 900 } })
  const page = await context.newPage()
  const { sessionId } = await rt.api('session', 'create', { workspaceId: rt.registration.workspace.workspaceId })
  await rt.api('session', 'selectModel', { sessionId, provider, model: MOCK_MODEL_ID })
  await openWorkbench(page, rt, { viewer: 'any' })
  await page.locator(`[data-row-key="session:${sessionId}"]`).click()
  await expect(page.locator('[data-os-optics-workbench]')).toHaveAttribute('data-session-id', sessionId, { timeout: 30_000 })
  return { page, sessionId }
}

async function shot(page: Page, name: string, fallback: string): Promise<void> {
  const dir = process.env.OS_OPTICS_HO_EVIDENCE ?? fallback
  mkdirSync(dir, { recursive: true })
  await page.screenshot({ path: join(dir, `${name}.png`) })
}

const CASES = [
  { probe: 'toolsrefused', locale: 'en-US', failure: 'no-tool-calls', tested: 'no-tool-calls', words: 'does not support tools' },
  // The chat sees only an answer that broke off; the test, which asks for the model list too, knows it is a web page.
  { probe: 'webpage', locale: 'zh-CN', failure: 'cut-off', tested: 'wrong-address', words: 'finish_reason' },
  { probe: 'smallcontext', locale: 'zh-CN', failure: 'context', tested: 'context', words: 'maximum context length' },
  { probe: 'auth', locale: 'en-US', failure: 'auth', tested: 'auth', words: 'AUTH' },
] as const

for (const c of CASES) {
  test(`${c.probe}: the failed turn says what to do (${c.locale})`, async ({ browser }, testInfo) => {
    const { page, sessionId } = await conversationOn(browser, `probe-${c.probe}`, c.locale)
    const t = (key: keyof typeof LANGUAGES['en-US']): string => LANGUAGES[c.locale][key]
    await submitBrief(page, 'Hello.')
    await expect.poll(() => endings(rt, sessionId), { timeout: 60_000 }).toEqual(['error'])
    await expect(row(page)).toHaveAttribute('data-os-optics-turn-error', c.failure)
    const said = failureText(c.failure, t)
    await expect(row(page)).toContainText(said.title)
    await expect(row(page)).toContainText(said.hint)
    const detail = row(page).locator('[data-os-optics-turn-error-detail]')
    await expect(detail, 'the provider\'s words wait under the details').toBeHidden()
    await row(page).locator('details').last().locator('summary').click()
    await expect(detail).toContainText(c.words)
    await expect(row(page)).not.toContainText('mock-not-a-secret')

    await row(page).locator('[data-os-optics-turn-error-test]').click()
    await expect(row(page).locator('.osw-test-result')).toHaveAttribute('data-os-optics-test-class', c.tested, { timeout: 60_000 })
    await row(page).scrollIntoViewIfNeeded()
    await shot(page, `chat-error-${c.probe}-${c.locale}`, testInfo.outputDir)
    if (c.failure === 'context') await expect(row(page).locator('[data-os-optics-test-context]')).toContainText(/\d{4}/)

    await row(page).locator('[data-os-optics-turn-error-model]').click()
    await expect(page.locator('[data-os-optics-model-setup]')).toBeVisible()
    await page.context().close()
  })
}

test('a model that goes away in the middle of a run loses nothing, and "continue" goes on', async ({ page }) => {
  const lead = await openWorkbench(page, rt)
  await rt.api('session', 'selectModel', { sessionId: lead, provider: working.provider, model: working.model })
  const slow = (seconds: number, file: string, extra = {}) => ({ tool: SHELL, args: { ...extra, description: 'Calculation', command: `sleep ${seconds}; echo done > "${join(rt.workspace, file)}"` } })
  const files = () => ['lead.txt', 'job.txt', 'helper.txt'].filter(f => existsSync(join(rt.workspace, f)))
  const helper = scriptMarker({ steps: [[slow(12, 'helper.txt')]], final: 'HELPER DONE.' })
  const calls = (trace: readonly { type: string }[]) => trace.filter(r => r.type === 'tool/call').length
  await submitBrief(page, `Design a relay. ${scriptMarker({
    steps: [[{ tool: 'subagent', args: { description: 'Team helper', name: 'helper', agent_preset: 'os-optics-commander', prompt: `Run the step. ${helper}` } }], [slow(14, 'job.txt', { run_in_background: true })], [slow(8, 'lead.txt')], [slow(0, 'after.txt')]],
    final: 'MOCK-FINAL: the relay is designed.',
  })}`)
  await expect.poll(() => [calls(rt.sessionTrace(lead)), rt.childTraces(lead).map(c => calls(c.trace))], { timeout: 60_000 }).toEqual([3, [1]])
  rt.mock.outage(true)
  const composer = page.locator('[data-os-optics-chat] [data-composer-input]')
  await composer.click()
  await page.keyboard.type('Make it F/4.')
  await page.keyboard.press('Enter')
  await expect(composer).not.toContainText('F/4')
  await page.keyboard.type('and keep it short')

  await expect.poll(() => endings(rt, lead)[0], { timeout: 60_000 }).toBe('error')
  await expect(row(page).first()).toHaveAttribute('data-os-optics-turn-error', 'server')
  await expect(row(page).first()).toContainText(en['chatError.kept'])
  await expect(page.locator('[data-os-optics-chat-header] [data-os-optics-run-status]')).toHaveAttribute('data-os-optics-run-status', 'failed')
  await expect(composer).toContainText('and keep it short')
  // The background job and the helper's calculation end although the model cannot be told about it now.
  await expect.poll(files, { timeout: 60_000 }).toEqual(['lead.txt', 'job.txt', 'helper.txt'])
  // The queued message and the helper's failure each start a turn that fails too. Wait until nothing runs any more.
  const count = (type: string) => rt.sessionTrace(lead).filter(r => r.type === type).length
  await expect.poll(() => JSON.stringify(rt.sessionTrace(lead)).includes('Subagent failure') && count('turn/start') === count('turn/end'), { timeout: 90_000 }).toBe(true)
  expect(new Set(endings(rt, lead))).toEqual(new Set(['error']))
  await expect(composer).toContainText('and keep it short')
  await shot(page, 'chat-error-outage', test.info().outputDir)

  rt.mock.outage(false)
  await composer.click()
  await page.keyboard.press('ControlOrMeta+A')
  await page.keyboard.type('continue')
  await page.keyboard.press('Enter')
  await expect.poll(() => endings(rt, lead).at(-1), { timeout: 60_000 }).toBe('completed')
  await expect(page.locator('[data-os-optics-chat]')).toContainText('MOCK-FINAL: the relay is designed.')
  // Only the step the outage prevented ran after it: the earlier results were still in the conversation.
  const commands = rt.sessionTrace(lead).filter(r => r.type === 'tool/call').map(r => JSON.stringify((r as { data?: unknown }).data))
  expect(commands.filter(c => c.includes('lead.txt'))).toHaveLength(1)
  expect(commands.filter(c => c.includes('after.txt'))).toHaveLength(1)
  const last = JSON.stringify(rt.mock.bodies().at(-1))
  expect(last, 'the message queued before the failure is read').toContain('Make it F/4.')
  expect(last, 'the lead knows that its helper did not finish').toContain('Subagent failure')
})

test('the threshold is what a first message takes', async () => {
  const first = rt.mock.bodies().find(b => Array.isArray((b as { tools?: unknown[] }).tools)) as { messages: unknown; tools: unknown }
  // Four characters a token is a low estimate for English prose with JSON schemas.
  expect(JSON.stringify([first.messages, first.tools]).length / 4).toBeLessThan(MIN_CONTEXT_TOKENS)
})
