/**
 * The Viewer pane in the user's words, and saving a file the Viewer hands over (contract C8), against the real
 * runtime with the plugin Host started as the OS Optics launcher starts it (`OS_OPTICS_DATA_DIR`: its `workspace`
 * folder is the OS Optics workspace):
 * - a project with no Viewer says what makes one appear and offers the way back to the OS Optics workspace;
 * - the OS Optics workspace's Viewer that stops after it was shown reads as restarting (the launcher restarts it), not as
 *   never started; a project's Viewer that stops is restarted by nobody, so its pane never says restarting;
 * - a Viewer that does not prove itself in time is explained without its code (the code only behind a disclosure); in a
 *   project the pane keeps the way back home through the pool's retries, at home it says it keeps retrying and what helps;
 * - a download the visible, authenticated Viewer asks for is saved from the workbench page, once, with its name and
 *   bytes; a Viewer that did not announce `download` gets nothing saved.
 */
import { test, expect, type Browser, type Page } from '@playwright/test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { leaveSidebar, openWorkbench, startRuntime, viewerDocument, workbenchProbe, type Runtime } from './support.ts'
import { en, zh } from '../../src/client/locales.ts'

function shotPath(name: string, fallback: string): string {
  const dir = process.env.OS_OPTICS_HO_EVIDENCE ?? fallback
  mkdirSync(dir, { recursive: true })
  return join(dir, `${name}.png`)
}

const overlay = (page: Page) => page.locator('[data-os-optics-viewer-overlay]')
const overlayText = (page: Page) => page.locator('[data-os-optics-viewer-text]')
const viewerState = (page: Page) => page.locator('[data-os-optics-viewer-state]')

/** Open the workbench and make sure it shows the OS Optics workspace (the newest workspace may be focused first). */
async function openHome(page: Page, rt: Runtime): Promise<void> {
  await openWorkbench(page, rt, { viewer: 'any' })
  const home = page.locator('[data-os-optics-viewer-home]')
  await expect(viewerState(page)).toHaveAttribute('data-os-optics-viewer-state', /connected|no-endpoint/, { timeout: 30_000 })
  if (await home.count() > 0) await home.click()
  await expect(viewerState(page)).toHaveAttribute('data-os-optics-viewer-state', 'connected', { timeout: 30_000 })
}

async function newPage(browser: Browser, o: { locale: string; colorScheme: 'light' | 'dark'; init?: string }): Promise<Page> {
  const context = await browser.newContext({ locale: o.locale, colorScheme: o.colorScheme, viewport: { width: 1280, height: 792 }, acceptDownloads: true })
  if (o.init !== undefined) await context.addInitScript(o.init)
  return await context.newPage()
}

test.describe('the Viewer pane', () => {
  test.describe.configure({ mode: 'serial' })
  let rt: Runtime
  let scratch: string
  let project: { name: string; path: string; workspaceId: string | undefined; endpointFile: string }

  test.beforeAll(async () => {
    scratch = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'oso-pane-e2e-'))
    const data = join(scratch, 'data')
    mkdirSync(data, { recursive: true })
    rt = await startRuntime('viewer-pane', { env: { OS_OPTICS_DATA_DIR: data, OS_OPTICS_SHELL: 'portable' } })
    // The launcher's OS Optics workspace is <data>/workspace: here, the runtime's own workspace.
    symlinkSync(rt.workspace, join(data, 'workspace'))
    const added = await (rt as unknown as { addWorkspace(o: { name: string }): Promise<typeof project> }).addWorkspace({ name: 'telescope' })
    project = added
    // An opened project where no Viewer runs: no endpoint file.
    rmSync(project.endpointFile, { force: true })
  })
  test.afterAll(async () => {
    await rt?.stop()
    if (scratch !== undefined) rmSync(scratch, { recursive: true, force: true })
  })

  for (const [locale, dict, scheme, tag] of [['en-US', en, 'light', 'en-light'], ['zh-CN', zh, 'dark', 'zh-dark']] as const) {
    test(`an opened project without a Viewer says what makes it appear and leads back, ${tag}`, async ({ browser }, testInfo) => {
      const page = await newPage(browser, { locale, colorScheme: scheme })
      await openWorkbench(page, rt, { viewer: 'any' })
      const { sessionId } = await rt.api('session', 'create', { workspaceId: project.workspaceId })
      await rt.api('session', 'prompt', { requestId: randomUUID(), sessionId, mode: 'queue', content: [{ type: 'text', text: 'Hello.' }] })
      await rt.waitForTrace(sessionId, r => r.some(x => x.type === 'turn/end'), { timeoutMs: 60_000 })
      const row = page.locator(`[data-row-key="workspace:${project.workspaceId}"]`)
      await expect(row).toBeVisible({ timeout: 30_000 })
      if (await row.getAttribute('aria-expanded') === 'false') await row.click()
      await page.locator(`[data-row-key="session:${sessionId}"]`).click()
      await leaveSidebar(page)
      await expect(page.locator('[data-os-optics-workbench]')).toHaveAttribute('data-session-id', sessionId)
      await expect(viewerState(page)).toHaveAttribute('data-os-optics-viewer-state', 'no-endpoint', { timeout: 30_000 })
      await expect(overlayText(page)).toHaveText(dict['viewer.no-endpoint-project'])
      await expect(overlay(page)).not.toContainText('viewer.json')
      await expect(overlay(page)).not.toContainText('.os-optics')
      const home = page.locator('[data-os-optics-viewer-home]')
      await expect(home).toHaveText(dict['viewer.backHome'])
      await page.screenshot({ path: shotPath(`viewer-pane-project-${tag}`, testInfo.outputDir) })
      await home.click()
      // Back in the OS Optics workspace: its Viewer is shown.
      await expect(viewerState(page)).toHaveAttribute('data-os-optics-viewer-state', 'connected', { timeout: 30_000 })
      expect((await workbenchProbe(page)).viewer?.endpoint?.origin).toBe(rt.viewer.origin)
      await page.context().close()
    })
  }

  test('a Viewer that stops after it was shown is restarting; it is back without a reload', async ({ browser }, testInfo) => {
    for (const [locale, dict, scheme, tag] of [['en-US', en, 'light', 'en-light'], ['zh-CN', zh, 'dark', 'zh-dark']] as const) {
      const page = await newPage(browser, { locale, colorScheme: scheme })
      await openHome(page, rt)
      // The supervisor's restart: the process is gone and its endpoint file with it, until the new one starts.
      await rt.viewer.stop()
      rt.removeViewerEndpoint()
      await expect(viewerState(page)).toHaveAttribute('data-os-optics-viewer-state', /no-endpoint|disconnected/, { timeout: 30_000 })
      await expect(overlayText(page)).toHaveText(dict['viewer.restarting'])
      await expect(overlay(page)).not.toContainText('viewer.json')
      await expect(page.locator('[data-os-optics-viewer-home]')).toHaveCount(0)
      await page.screenshot({ path: shotPath(`viewer-pane-restarting-${tag}`, testInfo.outputDir) })
      await rt.restartViewer()
      rt.writeViewerEndpoint()
      await expect(viewerState(page)).toHaveAttribute('data-os-optics-viewer-state', 'connected', { timeout: 30_000 })
      await page.context().close()
    }
  })

  test('a project\'s Viewer that stops is not said to restart (nobody restarts it); the pane leads back home', async ({ browser }, testInfo) => {
    for (const [locale, dict, scheme, tag] of [['en-US', en, 'light', 'en-light'], ['zh-CN', zh, 'dark', 'zh-dark']] as const) {
      // A project whose Viewer the assistant started: its own Viewer and endpoint file.
      const bench = await (rt as unknown as { addWorkspace(o: { name: string }): Promise<{ workspaceId: string; endpointFile: string; viewer: { stop(): Promise<void> } }> })
        .addWorkspace({ name: `bench-${tag}` })
      const page = await newPage(browser, { locale, colorScheme: scheme })
      await openWorkbench(page, rt, { viewer: 'any' })
      const { sessionId } = await rt.api('session', 'create', { workspaceId: bench.workspaceId })
      await rt.api('session', 'prompt', { requestId: randomUUID(), sessionId, mode: 'queue', content: [{ type: 'text', text: 'Hello.' }] })
      await rt.waitForTrace(sessionId, r => r.some(x => x.type === 'turn/end'), { timeoutMs: 60_000 })
      const row = page.locator(`[data-row-key="workspace:${bench.workspaceId}"]`)
      await expect(row).toBeVisible({ timeout: 30_000 })
      if (await row.getAttribute('aria-expanded') === 'false') await row.click()
      await page.locator(`[data-row-key="session:${sessionId}"]`).click()
      await leaveSidebar(page)
      await expect(page.locator('[data-os-optics-workbench]')).toHaveAttribute('data-session-id', sessionId)
      await expect(viewerState(page)).toHaveAttribute('data-os-optics-viewer-state', 'connected', { timeout: 30_000 })
      // The project's Viewer stops (nothing supervises it): the process and its endpoint file are gone.
      await bench.viewer.stop()
      rmSync(bench.endpointFile, { force: true })
      await expect(viewerState(page)).toHaveAttribute('data-os-optics-viewer-state', /no-endpoint|disconnected/, { timeout: 30_000 })
      await expect(overlayText(page)).toHaveText(dict['viewer.no-endpoint-project'])
      await expect(overlayText(page)).not.toHaveText(dict['viewer.restarting'])
      await expect(page.locator('[data-os-optics-viewer-home]')).toHaveText(dict['viewer.backHome'])
      await page.screenshot({ path: shotPath(`viewer-pane-project-stopped-${tag}`, testInfo.outputDir) })
      await page.context().close()
    }
  })

  test('a Viewer that does not prove itself in time is explained without its code', async ({ browser }, testInfo) => {
    for (const [locale, dict, scheme, tag] of [['en-US', en, 'light', 'en-light'], ['zh-CN', zh, 'dark', 'zh-dark']] as const) {
      // The stub keeps its proof (every frame of this browser gets the flag).
      const page = await newPage(browser, { locale, colorScheme: scheme, init: 'window.__osViewerStubHoldProof = true' })
      await openWorkbench(page, rt, { viewer: 'any' })
      const home = page.locator('[data-os-optics-viewer-home]')
      await expect(viewerState(page)).toHaveAttribute('data-os-optics-viewer-state', /refused|no-endpoint/, { timeout: 30_000 })
      if (await home.count() > 0) await home.click()
      await expect(viewerState(page)).toHaveAttribute('data-os-optics-viewer-state', 'refused', { timeout: 30_000 })
      await expect(overlayText(page)).toHaveText(dict['refusal.auth-timeout'])
      const code = page.locator('[data-os-optics-refusal-code]')
      await expect(code).toHaveAttribute('data-os-optics-refusal-code', 'auth-timeout')
      await expect(code, 'the code is folded away').toBeHidden()
      expect(await overlayText(page).innerText()).not.toContain('auth-timeout')
      await page.screenshot({ path: shotPath(`viewer-pane-auth-timeout-${tag}`, testInfo.outputDir) })
      await page.context().close()
    }
  })

  test('a Viewer refused in a project leads back home through every retry; at home the pane says it keeps retrying', async ({ browser }, testInfo) => {
    test.setTimeout(300_000)
    for (const [locale, dict, scheme, tag] of [['en-US', en, 'light', 'en-light'], ['zh-CN', zh, 'dark', 'zh-dark']] as const) {
      // A project whose Viewer runs but never proves itself to this window, as a Viewer started for another window
      // (its frame-ancestors name another origin) does: the stub keeps its proof (every frame of this browser).
      const bench = await (rt as unknown as { addWorkspace(o: { name: string }): Promise<{ workspaceId: string; endpointFile: string; viewer: { stop(): Promise<void> } }> })
        .addWorkspace({ name: `refused-${tag}` })
      const page = await newPage(browser, { locale, colorScheme: scheme, init: 'window.__osViewerStubHoldProof = true' })
      await openWorkbench(page, rt, { viewer: 'any' })
      const { sessionId } = await rt.api('session', 'create', { workspaceId: bench.workspaceId })
      await rt.api('session', 'prompt', { requestId: randomUUID(), sessionId, mode: 'queue', content: [{ type: 'text', text: 'Hello.' }] })
      await rt.waitForTrace(sessionId, r => r.some(x => x.type === 'turn/end'), { timeoutMs: 60_000 })
      const row = page.locator(`[data-row-key="workspace:${bench.workspaceId}"]`)
      await expect(row).toBeVisible({ timeout: 30_000 })
      if (await row.getAttribute('aria-expanded') === 'false') await row.click()
      await page.locator(`[data-row-key="session:${sessionId}"]`).click()
      await leaveSidebar(page)
      await expect(page.locator('[data-os-optics-workbench]')).toHaveAttribute('data-session-id', sessionId)
      await expect(viewerState(page)).toHaveAttribute('data-os-optics-viewer-state', 'refused', { timeout: 30_000 })
      // Record what the pane says from now on, at every change (the pool goes refused, connecting, refused ...).
      await page.evaluate(() => {
        const w = window as unknown as { __paneLog: { state: string; text: string; home: boolean; retry: string | null }[] }
        w.__paneLog = []
        const pane = document.querySelector('[data-os-optics-viewer-state]')!
        const record = (): void => {
          w.__paneLog.push({
            state: pane.getAttribute('data-os-optics-viewer-state') ?? '',
            text: pane.querySelector('[data-os-optics-viewer-text]')?.textContent ?? '',
            home: pane.querySelector('[data-os-optics-viewer-home]') !== null,
            retry: pane.querySelector('[data-os-optics-viewer-retry]')?.getAttribute('data-os-optics-viewer-retry') ?? null,
          })
        }
        record()
        new MutationObserver(record).observe(pane, { subtree: true, childList: true, attributes: true, characterData: true })
      })
      const home = page.locator('[data-os-optics-viewer-home]')
      await expect(home).toHaveText(dict['viewer.backHome'])
      await expect(overlayText(page)).toHaveText(dict['refusal.auth-timeout'])
      await expect(page.locator('[data-os-optics-viewer-retry]')).toHaveText(dict['viewer.retryWaiting'].replace('{n}', '1'))
      await expect(page.locator('[data-os-optics-viewer-hint]'), 'the way back home is the action here').toHaveCount(0)
      const code = page.locator('[data-os-optics-refusal-code]')
      await expect(code).toHaveAttribute('data-os-optics-refusal-code', 'auth-timeout')
      await expect(code, 'the code is folded away').toBeHidden()
      await page.screenshot({ path: shotPath(`viewer-pane-refused-project-${tag}`, testInfo.outputDir) })
      // The pool tries again (connecting) and is refused again: the pane keeps its sentence and the way home throughout.
      await expect(page.locator('[data-os-optics-viewer-retry]')).toHaveAttribute('data-os-optics-viewer-retry', '2', { timeout: 60_000 })
      await expect(viewerState(page)).toHaveAttribute('data-os-optics-viewer-state', 'refused', { timeout: 30_000 })
      const log = await page.evaluate(() => (window as unknown as { __paneLog: { state: string; text: string; home: boolean; retry: string | null }[] }).__paneLog)
      expect(log.some(e => e.state === 'connecting'), 'a retry happened while recording').toBe(true)
      for (const entry of log) {
        expect(entry.text, `${entry.state}: the sentence stays`).toBe(dict['refusal.auth-timeout'])
        expect(entry.home, `${entry.state}: the way home stays`).toBe(true)
        expect(entry.retry, `${entry.state}: the retry status stays`).not.toBeNull()
      }
      await page.screenshot({ path: shotPath(`viewer-pane-refused-project-retry-${tag}`, testInfo.outputDir) })

      // Back home: the OS Optics workspace's Viewer refuses too here (same browser flag). No way home is offered (it is
      // home); the pane says it keeps retrying and what helps when it does not.
      await home.click()
      await expect(page.locator('[data-os-optics-workbench]')).not.toHaveAttribute('data-session-id', sessionId)
      await expect(viewerState(page)).toHaveAttribute('data-os-optics-viewer-state', 'refused', { timeout: 30_000 })
      await expect(overlayText(page)).toHaveText(dict['refusal.auth-timeout'])
      await expect(page.locator('[data-os-optics-viewer-retry]')).toBeVisible()
      await expect(page.locator('[data-os-optics-viewer-hint]')).toHaveText(dict['viewer.retryHint'])
      await expect(page.locator('[data-os-optics-viewer-home]')).toHaveCount(0)
      await expect(page.locator('[data-os-optics-refusal-code]')).toBeHidden()
      await page.screenshot({ path: shotPath(`viewer-pane-refused-home-${tag}`, testInfo.outputDir) })
      await page.context().close()
      // This project's Viewer is done: later tests open the newest workspace first and must find no Viewer there.
      await bench.viewer.stop()
      rmSync(bench.endpointFile, { force: true })
    }
  })

  test('C8: a file the Viewer hands over is saved from the workbench page, once, with its name and bytes', async ({ browser }, testInfo) => {
    await rt.restartViewer({ capabilities: ['context', 'download'] })
    rt.writeViewerEndpoint()
    const page = await newPage(browser, { locale: 'en-US', colorScheme: 'light' })
    const popups: string[] = []
    page.context().on('page', p => { popups.push(p.url()) })
    await openHome(page, rt)
    await expect.poll(() => page.evaluate(() => globalThis.__OS_OPTICS_WORKBENCH__!.viewer()?.pool.find(e => e.visible)?.capabilities ?? [])).toContain('download')
    const viewer = await viewerDocument(page)
    const bytes = Buffer.from(Array.from({ length: 4096 }, (_, i) => i % 256))
    const file = { filename: 'Spot diagram (1).png', mime: 'image/png', data: bytes.toString('base64') }
    const saved = page.waitForEvent('download')
    expect(await viewer.evaluate(f => (globalThis as any).__osViewerStub.download(f), file)).toBe(true)
    const download = await saved
    expect(download.suggestedFilename()).toBe(file.filename)
    expect(readFileSync(await download.path())).toEqual(bytes)
    expect(popups, 'no new window').toEqual([])
    expect(page.context().pages()).toHaveLength(1)
    await page.screenshot({ path: shotPath('viewer-pane-download-en-light', testInfo.outputDir) })

    // Save PNG, then a CSV export at once: the CSV waits for its turn and is saved too; a third meanwhile is not, and
    // the pane says so in words.
    await page.waitForTimeout(1100)
    const csv = { filename: 'Ray fan.csv', mime: 'text/csv', data: Buffer.from('x,y\n1,2\n').toString('base64') }
    const names: string[] = []
    const both = new Promise<void>((done) => {
      page.on('download', (d) => { names.push(d.suggestedFilename()); if (names.length === 2) done() })
    })
    expect(await viewer.evaluate(([png, c]) => [png, c, { ...c, filename: 'third.csv' }]
      .map(f => (globalThis as any).__osViewerStub.download(f)), [file, csv] as const)).toEqual([true, true, true])
    const notice = page.locator('[data-os-optics-save-notice]')
    await expect(notice).toBeVisible()
    await expect(notice).toHaveText(en['viewer.saveNotMade'])
    await page.screenshot({ path: shotPath('viewer-pane-save-not-made-en-light', testInfo.outputDir) })
    await both
    expect(names).toEqual([file.filename, csv.filename])
    await expect(notice).toBeHidden({ timeout: 15_000 })
    expect(names, 'the third was not saved').toHaveLength(2)

    // Refused without a save: a type that does not match its name, another instance, and (on another Viewer) no capability.
    const refusedBefore = (await workbenchProbe(page)).viewer?.rejected ?? {}
    await page.waitForTimeout(1100)
    const none = page.waitForEvent('download', { timeout: 3000 }).then(() => 'saved', () => 'none')
    await viewer.evaluate(f => (globalThis as any).__osViewerStub.download({ ...f, mime: 'text/html' }), file)
    await viewer.evaluate(f => (globalThis as any).__osViewerStub.download(f, 'viewer-someone-else'), file)
    expect(await none).toBe('none')
    const refusedAfter = (await workbenchProbe(page)).viewer?.rejected ?? {}
    const total = (r: Record<string, number>) => Object.values(r).reduce((a, b) => a + b, 0)
    expect(total(refusedAfter)).toBeGreaterThanOrEqual(total(refusedBefore) + 2)

    await rt.restartViewer({ capabilities: ['context'] })
    rt.writeViewerEndpoint()
    await expect.poll(() => page.evaluate(() => globalThis.__OS_OPTICS_WORKBENCH__!.viewer()?.pool.find(e => e.visible)?.capabilities ?? []), { timeout: 30_000 }).toEqual(['context'])
    await expect(viewerState(page)).toHaveAttribute('data-os-optics-viewer-state', 'connected', { timeout: 30_000 })
    const plain = await viewerDocument(page)
    const nothing = page.waitForEvent('download', { timeout: 3000 }).then(() => 'saved', () => 'none')
    await plain.evaluate(f => (globalThis as any).__osViewerStub.download(f), file)
    expect(await nothing).toBe('none')
    expect((await workbenchProbe(page)).viewer?.rejected['download-refused']).toBeGreaterThanOrEqual(1)
    await page.context().close()
  })
})
