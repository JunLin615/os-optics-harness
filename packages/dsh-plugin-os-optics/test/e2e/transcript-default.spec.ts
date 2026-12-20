/**
 * Work details compact by default (round 8 item 4), as far as a browser runtime shows it:
 *
 * - nothing in OS Optics sets the work-details mode: a fresh profile has no saved choice and no composition layer
 *   names one, so the client's own fallback decides (Compact in the OS Optics desktop app: desktop series patch 23,
 *   checked by `desktop/test/transcript-default.test.mjs`; this runtime runs the published web client);
 * - in Compact, the model's progress paragraph stays readable while the turn runs, after it, and after the
 *   conversation is reopened, while the tool work folds into one group that opens on a click;
 * - a choice the user saves is kept across a reopen.
 */
import { test, expect, type Page } from '@playwright/test'
import { openWorkbench, pluginTarball, submitBrief, type Runtime } from './support.ts'
// @ts-expect-error -- plain ESM harness without declarations
import { startWorkbenchRuntime } from '../harness/runtime.mjs'
// @ts-expect-error -- plain ESM fixture without declarations
import { SCENARIOS } from '../fixtures/mock-model/server.mjs'

const UPDATE: string = SCENARIOS['progress-update'].update
const FINAL: string = SCENARIOS['progress-update'].final
/** The runtime's row for the scenario's tool call (todo_write), inside the work group. */
const TOOL_ROW = 'Updated the plan'
let rt: Runtime
let ns: string

test.describe.configure({ mode: 'serial' })
test.setTimeout(180_000)
test.beforeAll(async () => {
  rt = await startWorkbenchRuntime({ label: 'transcript-default', pluginTarball: pluginTarball(), composition: true }) as Runtime
  const view = await rt.api('settings', 'describe', undefined, { args: {} }) as { namespaces: { ns: string; schema?: unknown }[] }
  const found = view.namespaces.find(n => JSON.stringify(n.schema ?? {}).includes('foldedReplies'))
  if (found === undefined) throw new Error('no chat settings namespace')
  ns = found.ns
})
test.afterAll(async () => { await rt?.stop() })

/** The chat settings row as the runtime describes it now (value, and the user's own layer). */
async function chatRow(): Promise<{ value?: Record<string, unknown>; user?: Record<string, unknown>; base?: Record<string, unknown> }> {
  const view = await rt.api('settings', 'describe', undefined, { args: {} }) as { namespaces: { ns: string; value?: unknown; user?: unknown; base?: unknown }[] }
  const row = view.namespaces.find(n => n.ns === ns)!
  return { value: row.value as never, user: row.user as never, base: row.base as never }
}
const setChat = (patch: Record<string, string>) => rt.api('settings', 'update', undefined, { args: { ns, patch } })

async function reopen(page: Page, sessionId: string): Promise<void> {
  await page.reload()
  await expect(page.locator('[data-os-optics-workbench]')).toHaveAttribute('data-session-id', sessionId, { timeout: 30_000 })
}

test('a fresh profile has no saved work-details mode and no layer sets one: the client\'s fallback decides', async () => {
  const row = await chatRow()
  for (const layer of [row.value, row.user, row.base]) expect(layer?.transcriptView, JSON.stringify(row)).toBeUndefined()
  // "Replies after collapse" is the runtime's default, every reply: progress paragraphs are never folded away.
  expect(row.user?.foldedReplies).toBeUndefined()
  expect(row.value?.foldedReplies).toBe('all')
})

test('Compact: the progress paragraph is readable during the turn, after it and after a reopen; the tool work folds and opens', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 792 })
  // The desktop app's fallback (series patch 23); a browser runtime takes it as a setting.
  await setChat({ transcriptView: 'compact' })
  const sessionId = await openWorkbench(page, rt)
  const chat = page.locator('[data-os-optics-chat]')
  await submitBrief(page, '[os-optics-mock:progress-update] [os-optics-mock-delay:8000] [os-optics-mock-tag:compact] Design a doublet.')
  // During the turn: the update is there before the final answer.
  await expect(chat.getByText(UPDATE)).toBeVisible({ timeout: 30_000 })
  await expect(chat.getByText(`${FINAL} [task compact]`)).toHaveCount(0)
  // After it: the update stays above the final answer, and the work is one folded group.
  const final = chat.getByText(`${FINAL} [task compact]`)
  await expect(final).toBeVisible({ timeout: 60_000 })
  await expect(chat.getByText(UPDATE)).toBeVisible()
  expect((await chat.getByText(UPDATE).boundingBox())!.y).toBeLessThan((await final.boundingBox())!.y)
  const group = chat.locator('button[data-turn-process]').last()
  await expect(group).toBeVisible()
  await expect(group).toHaveAttribute('aria-expanded', 'false')
  await expect(chat.getByRole('button', { name: TOOL_ROW })).toHaveCount(0)
  // The detail is still there, one click away.
  await group.click()
  await expect(group).toHaveAttribute('aria-expanded', 'true')
  await expect(chat.getByRole('button', { name: TOOL_ROW })).toBeVisible()
  await group.click()
  // Reopened: the same.
  await reopen(page, sessionId)
  await expect(chat.getByText(UPDATE)).toBeVisible({ timeout: 30_000 })
  await expect(chat.getByText(`${FINAL} [task compact]`)).toBeVisible()
  await expect(chat.locator('button[data-turn-process]').last()).toHaveAttribute('aria-expanded', 'false')
  await expect(chat.getByRole('button', { name: TOOL_ROW })).toHaveCount(0)
})

test('a choice the user saves is kept across a reopen', async ({ page }) => {
  await setChat({ transcriptView: 'detailed' })
  const sessionId = await openWorkbench(page, rt)
  await reopen(page, sessionId)
  expect((await chatRow()).user?.transcriptView).toBe('detailed')
  expect((await chatRow()).value?.transcriptView).toBe('detailed')
})
