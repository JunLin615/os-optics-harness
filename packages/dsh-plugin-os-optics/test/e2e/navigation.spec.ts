/**
 * One navigation rule (contract C6): the workbench is the Conversation seat, so every host navigation that shows a
 * Session lands in it, with no OS Optics entry to click and no panel selection by the plugin. Against the real pinned
 * runtime, through the host's own controls only:
 *
 * 1. startup, reload and a second window of the profile open on the workbench, the current Session row selected, the
 *    view kept per workspace;
 * 2. clicking the active Session row keeps the workbench, the same Viewer iframe (no reload) and an expanded step;
 * 3. the expanded step and the composer draft survive the view switch; the switch is there in every view;
 * 4. New session reusing the current blank keeps the workbench; another workspace opens in its stored Chat Only,
 *    without a Viewer frame or endpoint read;
 * 5. an older Session opened from the sidebar search shows in the workbench;
 * 6. Plugins and Settings are never taken over (no Viewer work behind Plugins); a Session row returns to the workbench
 *    and the same Viewer document, which was out of reach of the keyboard meanwhile;
 * 7. there is no "OS Optics" panel row; the More menu's import shows the workbench from Plugins;
 * 8. archiving the current Session leaves the workbench (no Session), not the runtime's own conversation;
 * 9. (in 3) the view switch in all three views;
 * 10. a file reference opens the runtime's right panel beside the workbench, which stays usable; closing it gives the
 *     Viewer its width back with the same iframe;
 * and a narrow window (< 768 px): the sidebar opener does not cover the workbench header.
 *
 * Screenshots go to OS_OPTICS_NAV_EVIDENCE when set, else to the test's output folder.
 */
import { test, expect, type Browser, type Locator, type Page } from '@playwright/test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { expectNoViewerPool, leaveSidebar, openWorkbench, startRuntime, submitBrief, watchEndpointReads, type EndpointRead, type EndpointReadWatch, type Runtime, type ViewerHandle } from './support.ts'
import { en as wbEn } from '../../src/client/locales.ts'
import { VIEWER_LAYOUT_STORAGE_KEY, workspaceKey } from '../../src/client/viewer-layout.ts'

interface WorkspaceHandle { readonly name: string; readonly path: string; readonly workspaceId: string; readonly viewer: ViewerHandle }
type MultiRuntime = Runtime & { addWorkspace(options: { name: string }): Promise<WorkspaceHandle> }

let rt: MultiRuntime
let beta: WorkspaceHandle
let gamma: WorkspaceHandle

test.describe.configure({ mode: 'serial' })
test.setTimeout(180_000)

test.beforeAll(async () => {
  rt = await startRuntime('navigation') as MultiRuntime
  beta = await rt.addWorkspace({ name: 'beta' })
  gamma = await rt.addWorkspace({ name: 'gamma' })
})
test.afterAll(async () => { await rt?.stop() })

function shotPath(name: string, fallback: string): string {
  const dir = process.env.OS_OPTICS_NAV_EVIDENCE ?? fallback
  mkdirSync(dir, { recursive: true })
  return join(dir, `${name}.png`)
}

async function newPage(browser: Browser, viewport = { width: 1400, height: 860 }): Promise<Page> {
  const context = await browser.newContext({ locale: 'en-US', colorScheme: 'light', viewport })
  return await context.newPage()
}

const workbench = (page: Page) => page.locator('[data-os-optics-workbench]')
const viewButton = (page: Page, v: string) => page.locator(`[data-os-optics-view-button="${v}"]`)
const sessionRow = (page: Page, sessionId: string) => page.locator(`[data-row-key="session:${sessionId}"]`)
const visibleFrame = (page: Page) => page.locator('[data-os-optics-pool-entry][data-visible="true"] iframe')
const loads = (viewer: ViewerHandle) => viewer.reports().filter(r => r.kind === 'loaded').length
const composer = (page: Page) => page.locator('[data-os-optics-chat] [data-composer-input]')
const composerText = (page: Page) => composer(page).evaluate(el => (el as HTMLTextAreaElement).value ?? (el as HTMLElement).innerText)
/** The turn's process disclosure ("Completed in …"): a step the user expanded. */
const processStep = (page: Page) => page.locator('[data-os-optics-chat] button[data-turn-process]').first()

/** The workbench is what the main cell shows: no global page, not the runtime's own conversation panel. */
async function expectWorkbench(page: Page, sessionId?: string): Promise<void> {
  await expect(workbench(page)).toBeVisible()
  await expect(page.locator('[data-global-panel]')).toHaveCount(0)
  await expect(page.locator('[data-slot="main.conversation"]')).toHaveCount(0)
  if (sessionId !== undefined) {
    await expect(workbench(page)).toHaveAttribute('data-session-id', sessionId)
    await expect(page.locator('[data-composer-input]')).toHaveCount(1)
  }
}

async function expectView(page: Page, v: 'presentation' | 'workspace' | 'chat'): Promise<void> {
  await expect(workbench(page)).toHaveAttribute('data-os-optics-view', v)
  // The switch is there in every view.
  for (const other of ['presentation', 'workspace', 'chat']) {
    await expect(viewButton(page, other)).toBeVisible()
    await expect(viewButton(page, other)).toHaveAttribute('aria-pressed', String(other === v))
  }
}

async function finished(page: Page): Promise<void> {
  await expect(page.locator('[data-os-optics-chat-header] [data-os-optics-run-status]')).toHaveAttribute('data-os-optics-run-status', 'finished', { timeout: 60_000 })
}

async function expandWorkspace(page: Page, ws: { workspaceId: string }): Promise<void> {
  const row = page.locator(`[data-row-key="workspace:${ws.workspaceId}"]`)
  await expect(row).toBeVisible({ timeout: 20_000 })
  if (await row.getAttribute('aria-expanded') === 'false') await row.click()
  await expect(row).toHaveAttribute('aria-expanded', 'true')
}

/** The sidebar's "New session in <name>" (the host may reuse that workspace's blank Session). */
async function newSessionIn(page: Page, ws: WorkspaceHandle): Promise<void> {
  await expandWorkspace(page, ws)
  await page.locator(`[data-row-key="workspace:${ws.workspaceId}"]`).hover()
  await page.locator(`button[aria-label="New session in ${ws.name}"]`).click()
  await leaveSidebar(page)
  await expect(page.locator('[data-os-optics-context]')).toHaveAttribute('title', `${wbEn['header.workspace']}: ${ws.path}`)
}

/**
 * A read the outgoing Viewer had in flight when the workbench switched is seen within this time after the switch; a
 * Viewer that keeps polling (every second) is not: its next read comes later.
 */
const TEARDOWN_GRACE_MS = 500

/**
 * Watch endpoint reads while leaving a workbench whose Viewer polls the endpoint for `sessionId`. The watch starts while
 * that Viewer still polls, so the last read it sent before the navigation took it down may be seen (see
 * `leftWithoutReads`). Positive control first: the watch sees the showing Viewer's reads, attributed to its Session.
 * The page then records when its workbench stops showing `sessionId` (left, or shows another Session): the switch the
 * user sees, whatever the product does with its Viewer afterwards.
 */
async function watchLeaving(page: Page, sessionId: string): Promise<EndpointReadWatch> {
  const reads = watchEndpointReads(page)
  await expect.poll(() => reads.count(), { message: 'the watch sees the showing Viewer\'s endpoint reads', timeout: 15_000 }).toBeGreaterThan(0)
  expect(reads.reads()[0], 'the showing Viewer\'s read is attributed to its Session').toMatchObject({ sessionId })
  await page.evaluate((sid) => {
    const g = globalThis as { __osoLeftAt?: number }
    delete g.__osoLeftAt
    const left = (): boolean => document.querySelector('[data-os-optics-workbench]')?.getAttribute('data-session-id') !== sid
    const observer = new MutationObserver(() => {
      if (g.__osoLeftAt === undefined && left()) { g.__osoLeftAt = Date.now(); observer.disconnect() }
    })
    observer.observe(document.body, { subtree: true, childList: true, attributes: true })
  }, sessionId)
  return reads
}

/**
 * After leaving the workbench of `sessionId` (see `watchLeaving`): wait until the page has no Viewer pool (`released`),
 * watch 3 s more; then no read may be for another Session (the workspace now shown or hidden) at any time, no read may
 * come later than TEARDOWN_GRACE_MS after the switch the user saw (polling into Chat Only or behind Plugins, however
 * late the product tears its Viewer down), and none once the outgoing Viewer is gone.
 */
async function leftWithoutReads(page: Page, reads: EndpointReadWatch, sessionId: string, what: string, released = expectNoViewerPool): Promise<void> {
  const leftAt = await page.evaluate(() => (globalThis as { __osoLeftAt?: number }).__osoLeftAt)
  expect(leftAt, 'the page saw its workbench switch away from the outgoing Session').toBeDefined()
  const switched = leftAt! - reads.started
  await released(page)
  const gone = reads.count()
  await page.waitForTimeout(3000)
  reads.stop()
  const all = reads.reads()
  const describe = (list: readonly EndpointRead[]) => list.map(r => ({ ...r, outgoing: r.sessionId === sessionId, afterSwitchMs: r.at - switched }))
  expect(describe(all.filter(r => r.sessionId !== sessionId)), `no endpoint read for another Session ${what}`).toEqual([])
  expect(describe(all.filter(r => r.at > switched + TEARDOWN_GRACE_MS)),
         `no endpoint read ${what} later than ${TEARDOWN_GRACE_MS} ms after the switch`).toEqual([])
  expect(describe(all.slice(gone)), `no endpoint read ${what} once the outgoing Viewer is gone`).toEqual([])
}

const overlaps = (a: { x: number; y: number; width: number; height: number }, b: { x: number; y: number; width: number; height: number }) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height

async function boxes(locator: Locator): Promise<{ x: number; y: number; width: number; height: number }[]> {
  const out = []
  for (const el of await locator.all()) {
    const box = await el.boundingBox()
    if (box !== null && box.width > 0 && box.height > 0) out.push(box)
  }
  return out
}

// ---- scenarios ----

test('startup, reload and a second window open on the workbench, the current Session row selected, the view kept per workspace', async ({ browser }, info) => {
  const page = await newPage(browser)
  const sessionId = await openWorkbench(page, rt)
  await expectWorkbench(page, sessionId)
  await expect(sessionRow(page, sessionId)).toHaveAttribute('aria-selected', 'true')
  await expectView(page, 'presentation')
  expect(await page.evaluate(() => globalThis.__OS_OPTICS_WORKBENCH__!.diagnostics())).toMatch(/^Panel: workbench$/m)
  await page.screenshot({ path: shotPath('nav-01-startup', info.outputDir) })

  await viewButton(page, 'workspace').click()
  await expectView(page, 'workspace')
  await page.reload()
  await expect(workbench(page)).toBeVisible({ timeout: 30_000 })
  await expectWorkbench(page, sessionId)
  await expectView(page, 'workspace')
  await expect(sessionRow(page, sessionId)).toHaveAttribute('aria-selected', 'true')

  // Another window of the same profile (the desktop app reopening its window is a fresh page load too).
  const second = await page.context().newPage()
  await second.goto(rt.url)
  await expectWorkbench(second, sessionId)
  await expectView(second, 'workspace')
  await expect(sessionRow(second, sessionId)).toHaveAttribute('aria-selected', 'true')
  await page.context().close()
})

test('clicking the active Session row keeps the workbench, its Viewer iframe and an expanded step; views keep both', async ({ browser }, info) => {
  const page = await newPage(browser)
  const sessionId = await openWorkbench(page, rt)
  await submitBrief(page, `Survey the bench. [os-optics-mock-tag:nav-${randomUUID().slice(0, 8)}]`)
  await finished(page)
  const step = processStep(page)
  await step.click()
  await expect(step).toHaveAttribute('aria-expanded', 'true')
  await expect(page.locator('[data-os-optics-viewer-state]')).toHaveAttribute('data-os-optics-viewer-state', 'connected', { timeout: 20_000 })
  await visibleFrame(page).evaluate((el) => { (el as unknown as { __osMark: string }).__osMark = 'kept' })
  const loadedBefore = loads(rt.viewer)

  await sessionRow(page, sessionId).click()
  await leaveSidebar(page)
  // Longer than any settle time a follower would need: what shows now is what stays.
  await page.waitForTimeout(2500)
  await expectWorkbench(page, sessionId)
  await expect(sessionRow(page, sessionId)).toHaveAttribute('aria-selected', 'true')
  expect(await visibleFrame(page).evaluate(el => (el as unknown as { __osMark?: string }).__osMark), 'the same iframe element').toBe('kept')
  expect(loads(rt.viewer), 'no Viewer reload').toBe(loadedBefore)
  await expect(step).toHaveAttribute('aria-expanded', 'true')

  // Across the views: the expanded step and an unsent draft stay; the switch is there in every view.
  const draft = `Draft kept across views ${randomUUID().slice(0, 6)}`
  await composer(page).click()
  await page.keyboard.type(draft)
  for (const v of ['workspace', 'chat', 'presentation'] as const) {
    await viewButton(page, v).click()
    await expectView(page, v)
    await expect(step).toHaveAttribute('aria-expanded', 'true')
    expect(await composerText(page)).toContain(draft)
    await page.screenshot({ path: shotPath(`nav-02-expanded-${v}`, info.outputDir) })
  }
  await expectWorkbench(page, sessionId)
  await page.context().close()
})

test('New session reusing the blank keeps the workbench; another workspace opens in its stored Chat Only without a Viewer', async ({ browser }, info) => {
  const page = await newPage(browser)
  const before = await openWorkbench(page, rt, { viewer: 'any' })
  // Whatever Session the host restored, it is not blank once it has a turn.
  await submitBrief(page, `Survey the bench first. [os-optics-mock-tag:nav-new-${randomUUID().slice(0, 8)}]`)
  await finished(page)
  // The runtime's New session button, and its sidebar brand (OS Optics), which is New session too.
  const newSession = page.getByRole('button', { name: 'New session', exact: true }).filter({ hasText: 'New Session' })
  const brand = page.getByRole('button', { name: 'New session', exact: true }).filter({ hasText: 'OS Optics' })
  await newSession.click()
  await expect(workbench(page)).not.toHaveAttribute('data-session-id', before)
  await expect(workbench(page)).not.toHaveAttribute('data-session-id', '')
  const blank = (await workbench(page).getAttribute('data-session-id'))!
  await expectWorkbench(page, blank)
  // Again, with each control: the host reuses the current blank Session (no Session change); the workbench stays.
  for (const control of [newSession, brand]) {
    await control.click()
    await page.waitForTimeout(2500)
    await expectWorkbench(page, blank)
  }
  await expect(sessionRow(page, blank)).toHaveAttribute('aria-selected', 'true')

  // Beta was left in Chat Only in this profile: it opens that way, with no Viewer frame and no endpoint read.
  await page.evaluate(([key, entry]) => {
    const kept = JSON.parse(localStorage.getItem(key) ?? '[]') as [string, string][]
    localStorage.setItem(key, JSON.stringify([...kept.filter(([k]) => k !== entry), [entry, 'chat']]))
  }, [VIEWER_LAYOUT_STORAGE_KEY, workspaceKey(beta.path)!] as const)
  // The blank Session's workspace still shows its Viewer, which polls its own endpoint until the navigation takes it
  // down: only reads for beta's Session, or any read once that Viewer is gone, are beta's.
  const betaViewerRequests = beta.viewer.requests().length
  const reads = await watchLeaving(page, blank)
  await newSessionIn(page, beta)
  await expectWorkbench(page)
  await expectView(page, 'chat')
  expect(await workbench(page).getAttribute('data-session-id')).not.toBe(blank)
  await leftWithoutReads(page, reads, blank, 'in beta\'s Chat Only')
  await expect(page.locator('iframe')).toHaveCount(0)
  expect(beta.viewer.requests().slice(betaViewerRequests), 'beta\'s Viewer is never probed nor loaded').toEqual([])
  await page.screenshot({ path: shotPath('nav-04-beta-chat-only', info.outputDir) })
  await page.context().close()
})

test('an older Session opened from the sidebar search shows in the workbench', async ({ browser }) => {
  // Setup through the API: a finished Session in gamma (focus only ever changes through the UI).
  const finishedSession = async (tag: string): Promise<string> => {
    const { sessionId } = await rt.api('session', 'create', { workspaceId: gamma.workspaceId })
    await rt.api('session', 'prompt', { requestId: randomUUID(), sessionId, mode: 'queue', content: [{ type: 'text', text: `Survey the bench. [os-optics-mock-tag:${tag}]` }] })
    await rt.waitForTrace(sessionId, r => r.some(x => x.type === 'turn/end'), { timeoutMs: 60_000 })
    return sessionId
  }
  const older = await finishedSession('nav-history')
  const another = await finishedSession('nav-history-2')

  const page = await newPage(browser)
  const current = await openWorkbench(page, rt, { viewer: 'any' })
  expect(current).not.toBe(older)
  // Name it, so the search finds it alone (every mock Session has the same title).
  await expandWorkspace(page, gamma)
  await sessionRow(page, older).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Rename' }).click()
  const name = page.getByRole('textbox', { name: 'Session name', exact: true })
  await name.fill('Archived lens study')
  await name.press('Enter')
  await expect(sessionRow(page, older)).toContainText('Archived lens study')
  await expectWorkbench(page, current)

  await page.locator('button[aria-label="Search sessions"]').first().click()
  await page.keyboard.type('lens study')
  await page.locator('[role="treeitem"]', { hasText: 'Archived lens study' }).first().click()
  await expectWorkbench(page, older)

  // Under the Start view: a picked conversation is shown, another one and the current one alike.
  const start = page.locator('[data-os-optics-start]')
  for (const picked of [another, another]) {
    await page.locator('[data-os-optics-start-toggle]').click()
    await expect(start).toBeVisible()
    await sessionRow(page, picked).click()
    await expect(start).toHaveCount(0)
    await expectWorkbench(page, picked)
  }
  await page.context().close()
})

test('Plugins and Settings stay until the user leaves them, with no Viewer work behind Plugins; a Session row returns to the workbench', async ({ browser }, info) => {
  const page = await newPage(browser)
  await openWorkbench(page, rt, { viewer: 'any' })
  await newSessionIn(page, { name: 'workspace', path: rt.workspace, workspaceId: rt.registration.workspace.workspaceId, viewer: rt.viewer })
  const sessionId = (await workbench(page).getAttribute('data-session-id'))!
  await expect(page.locator('[data-os-optics-viewer-state]')).toHaveAttribute('data-os-optics-viewer-state', 'connected', { timeout: 20_000 })
  await visibleFrame(page).evaluate((el) => { (el as unknown as { __osMark: string }).__osMark = 'kept' })
  const loadedBefore = loads(rt.viewer)
  const size = await visibleFrame(page).boundingBox()
  // The workbench's Viewer polls until Plugins covers it; its last reads before that are not behind Plugins.
  const reads = await watchLeaving(page, sessionId)
  await page.getByRole('button', { name: 'Plugins', exact: true }).click()
  await expect(page.locator('[data-global-panel]')).toBeVisible()
  await expect(workbench(page)).toHaveCount(0)
  await leftWithoutReads(page, reads, sessionId, 'behind Plugins', async () => {
    await expect.poll(() => page.evaluate(() => globalThis.__OS_OPTICS_WORKBENCH__!.viewer() === undefined)).toBe(true)
  })
  await expect(page.locator('[data-global-panel]')).toBeVisible()
  await expect(workbench(page)).toHaveCount(0)
  // The Viewer waits off the screen at its size, and takes no focus.
  const parked = page.locator('[data-os-optics-viewer-parked]')
  await expect(parked).not.toBeInViewport()
  expect(await parked.boundingBox()).toMatchObject({ width: size!.width, height: size!.height })
  expect(await parked.locator('iframe').evaluate((el) => { el.focus(); return document.activeElement === el })).toBe(false)
  await page.screenshot({ path: shotPath('nav-06-plugins', info.outputDir) })

  await page.getByRole('button', { name: 'Account menu' }).click()
  await page.getByRole('menuitem', { name: /Settings/ }).first().click()
  const settings = page.locator('[data-shortcut-modal="settings"]')
  await expect(settings).toBeVisible()
  await page.waitForTimeout(1500)
  await expect(settings).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(settings).toHaveCount(0)
  await expect(page.locator('[data-global-panel]')).toBeVisible()

  await sessionRow(page, sessionId).click()
  await leaveSidebar(page)
  await expectWorkbench(page, sessionId)
  await expect(page.locator('[data-os-optics-viewer-state]')).toHaveAttribute('data-os-optics-viewer-authenticated', 'true')
  await expect(parked).toHaveCount(0)
  expect(await visibleFrame(page).evaluate(el => (el as unknown as { __osMark?: string }).__osMark), 'the same iframe element').toBe('kept')
  expect(loads(rt.viewer), 'no Viewer reload').toBe(loadedBefore)
  // It polls again, and Chat Only still releases it.
  await watchLeaving(page, sessionId)
  await viewButton(page, 'chat').click()
  await expectNoViewerPool(page)
  await page.context().close()
})

test('there is no OS Optics panel row; the More menu\'s import shows the workbench from Plugins', async ({ browser }) => {
  const page = await newPage(browser)
  await openWorkbench(page, rt, { viewer: 'any' })
  await expect(page.locator('nav button', { hasText: /^OS Optics$/ })).toHaveCount(0)
  await page.getByRole('button', { name: 'Plugins', exact: true }).click()
  await expect(page.locator('[data-global-panel]')).toBeVisible()
  await page.locator('nav button[aria-haspopup="menu"]').first().click()
  await expect(page.getByRole('menuitem', { name: /^OS Optics$/ })).toHaveCount(0)
  await page.locator('[data-os-optics-import-menu]').click()
  await expectWorkbench(page)
  const start = page.locator('[data-os-optics-start]')
  await expect(start).toBeVisible()
  await expect(start.locator('[data-os-optics-entry="import"]')).toHaveAttribute('aria-expanded', 'true')
  await page.context().close()
})

test('archiving the current Session leaves the workbench without a Session, not the runtime\'s own conversation', async ({ browser }) => {
  const page = await newPage(browser)
  await openWorkbench(page, rt, { viewer: 'any' })
  await newSessionIn(page, beta)
  const sessionId = (await workbench(page).getAttribute('data-session-id'))!
  await submitBrief(page, `Survey the bench before archiving. [os-optics-mock-tag:nav-archive]`)
  await finished(page)
  await sessionRow(page, sessionId).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Archive session' }).click()
  await expect(workbench(page)).toHaveAttribute('data-session-id', '')
  await page.waitForTimeout(2500)
  await expectWorkbench(page)
  await expect(workbench(page)).toHaveAttribute('data-session-id', '')
  await page.context().close()
})

test('a file reference opens the runtime\'s right panel beside the workbench, which stays usable', async ({ browser }, info) => {
  writeFileSync(join(rt.workspace, 'notes.txt'), 'bench notes\n')
  const page = await newPage(browser)
  await openWorkbench(page, rt, { viewer: 'any' })
  await newSessionIn(page, { name: 'workspace', path: rt.workspace, workspaceId: rt.registration.workspace.workspaceId, viewer: rt.viewer })
  const sessionId = (await workbench(page).getAttribute('data-session-id'))!
  // The user's message names a file; the runtime turns the mention into a chip once the file is confirmed.
  await rt.api('session', 'prompt', { requestId: randomUUID(), sessionId, mode: 'queue', content: [{ type: 'text', text: 'Read @notes.txt please. [os-optics-mock-tag:nav-file]' }] })
  await finished(page)
  const chip = page.locator('[data-os-optics-chat] [data-ref-chip="file"][title="@notes.txt"]')
  await expect(chip).toBeVisible({ timeout: 20_000 })
  await expect(page.locator('[data-rightbar-collapsed]')).toHaveCount(1)
  await expect(page.locator('[data-os-optics-viewer-state]')).toHaveAttribute('data-os-optics-viewer-state', 'connected', { timeout: 20_000 })
  await visibleFrame(page).evaluate((el) => { (el as unknown as { __osMark: string }).__osMark = 'kept' })
  const loadedBefore = loads(rt.viewer)
  const viewerBefore = (await page.locator('[data-os-optics-viewer-frame]').boundingBox())!.width
  await chip.click()

  // Accepted (decision 2): the runtime's right panel shows the file beside the workbench.
  await expect(page.locator('[data-rightbar-collapsed]')).toHaveCount(0)
  const panel = page.locator(`[data-sidebar-right-panel][data-sidebar-right-session="${sessionId}"]`)
  await expect(panel).toBeVisible()
  await expect(panel).toContainText('notes.txt')
  await page.screenshot({ path: shotPath('nav-10-right-panel', info.outputDir) })
  await expectWorkbench(page, sessionId)
  await expectView(page, 'presentation')
  // The workbench stays usable beside it: every header control is on screen and the composer takes text.
  const viewport = page.viewportSize()!
  for (const box of await boxes(page.locator('[data-os-optics-header] button, [data-os-optics-header] select'))) {
    expect(box.x + box.width).toBeLessThanOrEqual(viewport.width)
  }
  await composer(page).click()
  await page.keyboard.type('still typing')
  expect(await composerText(page)).toContain('still typing')
  const viewerBeside = (await page.locator('[data-os-optics-viewer-frame]').boundingBox())?.width ?? 0
  const panelWidth = (await panel.boundingBox())!.width
  await info.attach('right-panel-widths.json', { body: JSON.stringify({ viewport, viewerBefore, viewerBeside, panelWidth }), contentType: 'application/json' })

  // Closed with its own control, the Viewer has its width back: the same iframe, never reloaded (no remount).
  await panel.locator('[data-sidebar-right-toggle]').click()
  await expect(page.locator('[data-rightbar-collapsed]')).toHaveCount(1)
  await expect.poll(async () => (await page.locator('[data-os-optics-viewer-frame]').boundingBox())?.width ?? 0).toBeGreaterThanOrEqual(viewerBefore - 1)
  expect(await visibleFrame(page).evaluate(el => (el as unknown as { __osMark?: string }).__osMark), 'the same iframe element').toBe('kept')
  expect(loads(rt.viewer), 'no Viewer reload').toBe(loadedBefore)
  await viewButton(page, 'chat').click()
  await expectView(page, 'chat')
  expect(await composerText(page)).toContain('still typing')
  await page.context().close()
})

test('at a narrow window (< 768 px) the sidebar opener does not cover the workbench header', async ({ browser }, info) => {
  const page = await newPage(browser, { width: 700, height: 760 })
  await openWorkbench(page, rt, { viewer: 'any' })
  await expect(page.locator('[data-sidebar-drawer]')).toHaveCount(1)
  await expectWorkbench(page)
  const seat = await boxes(page.locator('[data-slot="shell.leading"] button'))
  expect(seat.length, 'the runtime shows its sidebar opener').toBeGreaterThan(0)
  const header = await boxes(page.locator('[data-os-optics-header] button, [data-os-optics-header] select, [data-os-optics-brand], [data-os-optics-context]'))
  expect(header.length).toBeGreaterThan(3)
  for (const s of seat) for (const h of header) expect(overlaps(s, h), `opener ${JSON.stringify(s)} vs header control ${JSON.stringify(h)}`).toBe(false)
  const top = (await page.locator('[data-os-optics-header]').boundingBox())!
  expect(top.y).toBeGreaterThanOrEqual(0)
  await page.screenshot({ path: shotPath('nav-11-narrow', info.outputDir) })
  await page.context().close()
})
