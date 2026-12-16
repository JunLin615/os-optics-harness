/**
 * Progress updates (src/progress-updates.ts) as the user sees them: an update the model writes in the same reply as
 * a tool call stays readable in the embedded conversation in all three workbench views (Command Center, Engineering
 * View, Chat Only) and all four work-details modes, while the turn is running and after its work group has folded,
 * and the final answer follows. The runtime has the product composition, so a new Session starts on the
 * `os-optics-lead` preset (Autonomous).
 */
import { test, expect, type Page } from '@playwright/test'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { openWorkbench, pluginTarball, submitBrief, type Runtime } from './support.ts'
// @ts-expect-error -- plain ESM harness without declarations
import { startWorkbenchRuntime } from '../harness/runtime.mjs'
// @ts-expect-error -- plain ESM fixture without declarations
import { SCENARIOS } from '../fixtures/mock-model/server.mjs'

const UPDATE: string = SCENARIOS['progress-update'].update
const FINAL: string = SCENARIOS['progress-update'].final
const MODES = ['compact', 'standard', 'detailed', 'verbose'] as const
const VIEWS = ['presentation', 'workspace', 'chat'] as const
let rt: Runtime
let ns: string

test.describe.configure({ mode: 'serial' })
test.setTimeout(240_000)
test.beforeAll(async () => {
  rt = await startWorkbenchRuntime({ label: 'progress-view', pluginTarball: pluginTarball(), composition: true }) as Runtime
  // The chat settings row (its form has `foldedReplies`): work-details mode and "Replies after collapse".
  const view = await rt.api('settings', 'describe', undefined, { args: {} }) as { namespaces: { ns: string; schema?: unknown }[] }
  const found = view.namespaces.find(n => JSON.stringify(n.schema ?? {}).includes('foldedReplies'))
  if (found === undefined) throw new Error('no chat settings namespace')
  ns = found.ns
})
test.afterAll(async () => { await rt?.stop() })

const chatSettings = (patch: Record<string, string>) => rt.api('settings', 'update', undefined, { args: { ns, patch } })

async function showView(page: Page, view: string) {
  await page.locator(`[data-os-optics-view-button="${view}"]`).click()
  await expect(page.locator('[data-os-optics-view]')).toHaveAttribute('data-os-optics-view', view)
}

async function shot(page: Page, name: string) {
  const dir = test.info().outputPath('progress')
  mkdirSync(dir, { recursive: true })
  await page.screenshot({ path: join(dir, `${name}.png`) })
}

test('the update is readable while the turn runs, in every view and work-details mode', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 792 })
  await chatSettings({ transcriptView: 'standard', foldedReplies: 'all' })
  const sessionId = await openWorkbench(page, rt)
  // The final answer is held back long enough to walk every view and mode while the turn is still running.
  await submitBrief(page, '[os-optics-mock:progress-update] [os-optics-mock-delay:45000] [os-optics-mock-tag:live] Design a doublet.')
  const chat = page.locator('[data-os-optics-chat]')
  const status = page.locator('[data-os-optics-chat-header] [data-os-optics-run-status]')
  await expect(chat.getByText(UPDATE)).toBeVisible({ timeout: 30_000 })
  for (const mode of MODES) {
    await chatSettings({ transcriptView: mode })
    for (const view of VIEWS) {
      await showView(page, view)
      await expect(chat.getByText(UPDATE), `${mode} / ${view}`).toBeVisible()
      await expect(status, `${mode} / ${view}: still running`).toHaveAttribute('data-os-optics-run-status', 'running')
      await expect(chat.getByText(`${FINAL} [task live]`)).toHaveCount(0)
      await shot(page, `running-${mode}-${view}`)
    }
  }
  await expect(chat.getByText(`${FINAL} [task live]`)).toBeVisible({ timeout: 60_000 })
  // The Session the workbench started is the lead, and the lead's requests carried the guidance.
  expect((rt.sessionTrace(sessionId)[0] as { agentPreset?: string } | undefined)?.agentPreset).toBe('os-optics-lead')
  const requests = rt.mock.requests().filter(r => r.classification !== 'title' && String(r.brief ?? '').includes('mock-tag:live'))
  expect(requests.length).toBeGreaterThanOrEqual(2)
  for (const r of requests) expect(r.progressCount).toBe(1)
})

test('after the turn, the update stays above the final answer beside the folded work, in every view and mode', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 792 })
  await chatSettings({ transcriptView: 'standard', foldedReplies: 'all' })
  // A new page shows the host's choice of Session; either way this brief's update is the last one on the page.
  await openWorkbench(page, rt)
  await submitBrief(page, '[os-optics-mock:progress-update] [os-optics-mock-tag:done] Design a singlet.')
  const chat = page.locator('[data-os-optics-chat]')
  const final = chat.getByText(`${FINAL} [task done]`)
  const update = chat.getByText(UPDATE).last()
  await expect(final).toBeVisible({ timeout: 60_000 })
  for (const mode of MODES) {
    await chatSettings({ transcriptView: mode })
    for (const view of VIEWS) {
      await showView(page, view)
      await expect(update, `${mode} / ${view}`).toBeVisible()
      await expect(final).toBeVisible()
      const updateBox = await update.boundingBox()
      const finalBox = await final.boundingBox()
      expect(updateBox!.y, `${mode} / ${view}: update above the final answer`).toBeLessThan(finalBox!.y)
      await shot(page, `done-${mode}-${view}`)
    }
  }
  // In the default modes the tool work is folded into one group, and the update stays outside it.
  for (const mode of ['compact', 'standard'] as const) {
    await chatSettings({ transcriptView: mode })
    await expect(chat.getByText(/Completed in/).last(), `${mode}: the work group is folded`).toBeVisible()
    await expect(update).toBeVisible()
  }
  // "Replies after collapse: Final answer only" is the user's own choice: it hides the update, and only it does.
  await chatSettings({ transcriptView: 'standard', foldedReplies: 'final' })
  await expect(update).toBeHidden()
  await expect(final).toBeVisible()
  await shot(page, 'final-answer-only')
  await chatSettings({ foldedReplies: 'all' })
  await expect(update).toBeVisible()
})
