/**
 * "Stop all work in this conversation" as the user sees it (src/client/DesignStopBar.tsx, src/design-stop.ts), with the
 * product composition and the mock model (a lead starts a real helper whose shell call blocks; no paid calls):
 *
 * - while the lead and a helper work, the chat card says so and offers **Stop all work in this conversation**; the
 *   runtime's own "Stop generating" stops only the lead, in one click, and the bar then says honestly that the helper
 *   still works;
 * - **Stop all work in this conversation** (keyboard) stops the helper too: the bar reports it, the helper's turn ends,
 *   and its late result starts no new step; the run status reads "Stopped" (also after a reload), never "Finished"
 *   (Harness #38); the user's next message continues and the bar goes away;
 * - Chinese, dark, a compact window and the minimized pill: the same, with Chinese words;
 * - a lead that works alone gets no bar, also beside a job it started in the background on purpose, and its Stop stays
 *   one click without any dialog; once the shell tool has moved a command of it to the background at the time limit, the
 *   bar and the minimized pill offer the same stop until that command has ended.
 */
import { test, expect, type Browser, type Page } from '@playwright/test'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { openWorkbench, pluginTarball, submitBrief, type Runtime, type TraceRecord } from './support.ts'
// @ts-expect-error -- plain ESM harness without declarations
import { startWorkbenchRuntime } from '../harness/runtime.mjs'
// @ts-expect-error -- plain ESM fixture without declarations
import { scriptMarker } from '../fixtures/mock-model/server.mjs'
import { designStopEn, designStopZh } from '../../src/client/design-stop-locales.ts'
import { designBindingEn, designBindingZh } from '../../src/client/design-binding-locales.ts'

test.describe.configure({ mode: 'serial' })
test.setTimeout(240_000)

const sh = (command: string, extra: Record<string, unknown> = {}) => ({ tool: 'bash', args: { description: 'OS Optics design step', command, ...extra } })
const helperCall = (name: string, seconds: number) => ({
  tool: 'subagent',
  args: {
    description: `Team helper ${name}`, name, agent_preset: 'os-optics-commander',
    prompt: `Run the ${name} step. ${scriptMarker({ steps: [[sh(`sleep ${seconds}`)]], final: `${name.toUpperCase()} DONE.` })}`,
  },
})
/** The lead starts one helper, then blocks in a shell call itself. */
const teamBrief = (word: string) => `Design a relay (${word}). ${scriptMarker({ steps: [[helperCall('sleeper', 300)], [sh('sleep 300')]], final: 'LEAD DONE.' })}`

const running = (trace: readonly TraceRecord[]) =>
  trace.filter(r => r.type === 'turn/start').length > trace.filter(r => r.type === 'turn/end').length
const stepsAfter = (trace: readonly TraceRecord[], seq: number) => trace.filter(r => r.type === 'step/start' && (r as { seq: number }).seq > seq)
const lastSeq = (trace: readonly TraceRecord[]) => (trace.at(-1) as { seq?: number } | undefined)?.seq ?? 0

async function newPage(browser: Browser, options: { locale: string; colorScheme: 'light' | 'dark'; width: number; height: number }): Promise<Page> {
  const context = await browser.newContext({ locale: options.locale, colorScheme: options.colorScheme, viewport: { width: options.width, height: options.height } })
  return await context.newPage()
}
async function shot(page: Page, name: string) {
  const dir = test.info().outputPath('design-stop')
  mkdirSync(dir, { recursive: true })
  await page.screenshot({ path: join(dir, `${name}.png`) })
}

/** The bar's problems as laid out now: clipped text, a control under 24px, outside the chat card. */
async function barProblems(page: Page): Promise<string[]> {
  return await page.evaluate(() => {
    const out: string[] = []
    const bar = document.querySelector<HTMLElement>('.osw-stopbar')
    const chat = document.querySelector<HTMLElement>('[data-os-optics-chat]')
    if (bar === null || chat === null) return ['no bar']
    const b = bar.getBoundingClientRect()
    const c = chat.getBoundingClientRect()
    if (b.left < c.left - 0.5 || b.right > c.right + 0.5) out.push(`bar outside the card: ${b.left}-${b.right} vs ${c.left}-${c.right}`)
    for (const el of bar.querySelectorAll<HTMLElement>('*')) {
      if (el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflow === 'hidden') out.push(`clipped: ${el.className}`)
    }
    const button = bar.querySelector<HTMLElement>('button')
    if (button !== null && button.getBoundingClientRect().height < 24) out.push(`button ${button.getBoundingClientRect().height}px high`)
    return out
  })
}

test('lead and helper: the runtime\'s Stop stops the lead in one click, the bar says the helper still works, Stop all work stops it', async ({ browser }) => {
  const rt = await startWorkbenchRuntime({ label: 'design-stop-en', pluginTarball: pluginTarball(), composition: true }) as Runtime
  try {
    const page = await newPage(browser, { locale: 'en-US', colorScheme: 'light', width: 1280, height: 792 })
    const lead = await openWorkbench(page, rt)
    const bar = page.locator('[data-os-optics-design-stop]')
    await expect(bar).toHaveCount(0)
    await submitBrief(page, teamBrief('en'))
    await expect(bar).toHaveAttribute('data-os-optics-design-stop', 'working', { timeout: 60_000 })
    await expect(bar).toContainText(designStopEn['stop.teamWorking.one'])
    const stopAll = bar.getByRole('button', { name: designStopEn['stop.whole'] })
    await expect(stopAll).toBeVisible()
    await expect(stopAll).toHaveAttribute('title', designStopEn['stop.wholeHint'])
    expect(await barProblems(page)).toEqual([])
    await shot(page, 'en-lead-and-helper')

    // The runtime's own Stop: one click, no dialog, the lead stops; the helper keeps working and the bar says so.
    const child = rt.childTraces(lead)[0]!
    await page.locator('[data-os-optics-chat]').getByRole('button', { name: 'Stop generating' }).click()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(page.getByRole('alertdialog')).toHaveCount(0)
    await expect.poll(() => running(rt.sessionTrace(lead)), { timeout: 30_000 }).toBe(false)
    await expect(bar).toContainText(designStopEn['stop.helpersStill.one'], { timeout: 15_000 })
    expect(running(rt.sessionTrace(child.sessionId))).toBe(true)
    // The run is not shown as over while the helper works.
    const runStatus = page.locator('[data-os-optics-chat-header] [data-os-optics-run-status]')
    await expect(runStatus).toHaveAttribute('data-os-optics-run-status', 'running')
    await shot(page, 'en-helper-still-working')

    // Stop all work in this conversation, by keyboard.
    const leadMark = lastSeq(rt.sessionTrace(lead))
    await stopAll.focus()
    await page.keyboard.press('Enter')
    await expect(bar).toHaveAttribute('data-os-optics-design-stop', 'stopped', { timeout: 30_000 })
    await expect(bar).toContainText(designStopEn['stop.stoppedCount.one'])
    await expect(bar.getByRole('button')).toHaveCount(0)
    // Harness #38: a stopped design reads "Stopped", never "Finished".
    await expect(runStatus).toHaveAttribute('data-os-optics-run-status', 'stopped')
    await expect(runStatus).toHaveText(designBindingEn['status.stopped'])
    await expect.poll(() => running(rt.sessionTrace(child.sessionId)), { timeout: 30_000 }).toBe(false)
    const childEnd = rt.sessionTrace(child.sessionId).filter(r => r.type === 'turn/end').at(-1) as { data?: { reason?: unknown } }
    expect(childEnd.data?.reason).toEqual({ kind: 'aborted', reason: { kind: 'user' } })
    // The helper's late result reached the lead: no step followed.
    await expect.poll(() => rt.sessionTrace(lead).some(r => r.type === 'turn/end' && (r as { data?: { reason?: { kind?: string } } }).data?.reason?.kind === 'blocked'), { timeout: 30_000 }).toBe(true)
    await page.waitForTimeout(4000)
    expect(stepsAfter(rt.sessionTrace(lead), leadMark)).toEqual([])
    expect(await page.evaluate(() => globalThis.__OS_OPTICS_WORKBENCH__!.designStop().state)).toBe('stopped')
    await expect(runStatus).toHaveAttribute('data-os-optics-run-status', 'stopped')
    await shot(page, 'en-stopped')
    // Reopened (a reload of the workbench): still "Stopped", not "Finished".
    await page.reload()
    await expect(page.locator('[data-os-optics-workbench]')).toHaveAttribute('data-session-id', lead, { timeout: 30_000 })
    await expect(runStatus).toHaveAttribute('data-os-optics-run-status', 'stopped', { timeout: 15_000 })

    // The next message continues the design; the bar goes away.
    const resumeMark = lastSeq(rt.sessionTrace(lead))
    await submitBrief(page, 'Carry on.')
    await expect(bar).toHaveCount(0, { timeout: 30_000 })
    await expect(runStatus).not.toHaveAttribute('data-os-optics-run-status', 'stopped')
    await expect.poll(() => stepsAfter(rt.sessionTrace(lead), resumeMark).length, { timeout: 30_000 }).toBeGreaterThan(0)
    await page.context().close()
  } finally {
    await rt.stop()
  }
})

test('Chinese, dark, a compact window and the minimized pill', async ({ browser }) => {
  const rt = await startWorkbenchRuntime({ label: 'design-stop-zh', pluginTarball: pluginTarball(), composition: true }) as Runtime
  try {
    const page = await newPage(browser, { locale: 'zh-CN', colorScheme: 'dark', width: 900, height: 700 })
    const lead = await openWorkbench(page, rt)
    const bar = page.locator('.osw-stopbar')
    await submitBrief(page, teamBrief('zh'))
    await expect(bar).toContainText(designStopZh['stop.teamWorking.one'], { timeout: 60_000 })
    await expect(bar.getByRole('button', { name: designStopZh['stop.whole'] })).toBeVisible()
    expect(await barProblems(page)).toEqual([])
    await shot(page, 'zh-dark-900')

    // Minimized: the pill carries the compact control (its accessible name starts with the visible label).
    await page.locator('[data-os-optics-mode-button="minimized"]').click()
    const pill = page.locator('[data-os-optics-pill] [data-os-optics-stop-design]')
    await expect(pill).toBeVisible()
    await expect(pill).toHaveText(designStopZh['stop.wholeShort'])
    await expect(pill).toHaveAttribute('aria-label', designStopZh['stop.wholePill'])
    await expect(bar).toBeHidden()
    await shot(page, 'zh-dark-pill')
    await pill.click()
    await expect.poll(() => rt.childTraces(lead).every(c => !running(c.trace)) && !running(rt.sessionTrace(lead)), { timeout: 30_000 }).toBe(true)
    await expect(pill).toHaveCount(0, { timeout: 15_000 })

    await page.locator('[data-os-optics-restore]').click()
    await expect(bar).toContainText(designStopZh['stop.stoppedCount.one'], { timeout: 15_000 })
    await expect(page.locator('[data-os-optics-chat-header] [data-os-optics-run-status]')).toHaveText(designBindingZh['status.stopped'])
    await shot(page, 'zh-dark-stopped')
    await page.context().close()
  } finally {
    await rt.stop()
  }
})

test('a conversation without helpers: no bar, also beside a job started in the background on purpose, and its Stop stays one click without a dialog', async ({ browser }) => {
  const rt = await startWorkbenchRuntime({ label: 'design-stop-solo', pluginTarball: pluginTarball(), composition: true }) as Runtime
  try {
    const page = await newPage(browser, { locale: 'en-US', colorScheme: 'light', width: 1280, height: 792 })
    const lead = await openWorkbench(page, rt)
    await submitBrief(page, `Solo work. ${scriptMarker({ steps: [[sh('sleep 300', { run_in_background: true })], [sh('sleep 300')]], final: 'SOLO DONE.' })}`)
    await expect.poll(() => rt.sessionTrace(lead).filter(r => r.type === 'tool/call').length === 2, { timeout: 60_000 }).toBe(true)
    // Give the bar time to appear if it wrongly would.
    await page.waitForTimeout(5000)
    await expect(page.locator('[data-os-optics-design-stop]')).toHaveCount(0)
    await page.locator('[data-os-optics-chat]').getByRole('button', { name: 'Stop generating' }).click()
    await expect.poll(() => running(rt.sessionTrace(lead)), { timeout: 30_000 }).toBe(false)
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(page.getByRole('alertdialog')).toHaveCount(0)
    await page.waitForTimeout(3000)
    await expect(page.locator('[data-os-optics-design-stop]')).toHaveCount(0)
    const end = rt.sessionTrace(lead).filter(r => r.type === 'turn/end').at(-1) as { data?: { reason?: unknown } }
    expect(end.data?.reason).toEqual({ kind: 'aborted', reason: { kind: 'user' } })
    await page.context().close()
  } finally {
    await rt.stop()
  }
})

test('a lead that works alone: a command moved to the background at its time limit shows the bar and the pill with the stop', async ({ browser }) => {
  const rt = await startWorkbenchRuntime({ label: 'design-stop-command', pluginTarball: pluginTarball(), composition: true }) as Runtime
  try {
    const page = await newPage(browser, { locale: 'en-US', colorScheme: 'light', width: 1280, height: 792 })
    const lead = await openWorkbench(page, rt)
    const bar = page.locator('[data-os-optics-design-stop]')
    const runStatus = page.locator('[data-os-optics-chat-header] [data-os-optics-run-status]')
    await submitBrief(page, `Solo work. ${scriptMarker({ steps: [[sh('sleep 300', { timeoutMs: 8000 })]], final: 'SOLO DONE.' })}`)
    await expect.poll(() => rt.sessionTrace(lead).some(r => r.type === 'job/registered'), { timeout: 60_000 }).toBe(true)
    // An ordinary call, longer than the page takes to ask twice.
    await page.waitForTimeout(5000)
    await expect(bar).toHaveCount(0)
    await expect.poll(() => rt.sessionTrace(lead).some(r => r.type === 'turn/end'), { timeout: 30_000 }).toBe(true)
    await expect(bar).toContainText(designStopEn['stop.commands.one'], { timeout: 15_000 })
    await expect(bar.getByRole('button', { name: designStopEn['stop.whole'] })).toBeVisible()
    await expect(runStatus).toHaveAttribute('data-os-optics-run-status', 'running')
    expect(await barProblems(page)).toEqual([])
    await shot(page, 'en-command')

    await page.locator('[data-os-optics-mode-button="minimized"]').click()
    const pill = page.locator('[data-os-optics-pill] [data-os-optics-stop-design]')
    await expect(pill).toHaveText(designStopEn['stop.wholeShort'])
    await shot(page, 'en-command-pill')
    await pill.click()
    await expect.poll(() => rt.sessionTrace(lead).some(r => r.type === 'job/settled'), { timeout: 30_000 }).toBe(true)
    await expect(pill).toHaveCount(0, { timeout: 15_000 })
    await page.locator('[data-os-optics-restore]').click()
    await expect(bar).toContainText(designStopEn['stop.stopped'])
    await expect(bar.getByRole('button')).toHaveCount(0)
    await expect(runStatus).toHaveAttribute('data-os-optics-run-status', 'stopped')
    await page.context().close()
  } finally {
    await rt.stop()
  }
})
