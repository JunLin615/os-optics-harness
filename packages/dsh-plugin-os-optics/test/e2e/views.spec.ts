/**
 * The three workbench views (owner decision, Dec 2026) against the real runtime and the Viewer stub:
 *
 * - a workspace with no stored choice opens as Command Center (`presentation`); Engineering View is kept across a
 *   reload; the agent's `ui.layout` events never change the view;
 * - Chat Only releases the workbench's Viewer: no Viewer frame in the page (DOM and frame tree), no request to the
 *   Viewer and no endpoint read for more than 10 s while a chat message is answered and the agent lays the chat out,
 *   none after a reload either;
 * - back to Command Center there is exactly one authenticated frame, on the Viewer that is current now (it was
 *   restarted while the workbench was in Chat Only), and another Chat Only cycle leaves no more frames, documents or
 *   listeners than the first;
 * - another workspace keeps its own choice (none: the default), and the switch stays without a Viewer.
 *
 * Full-window screenshots and the lifecycle numbers go to OS_OPTICS_VIEWS_EVIDENCE when set, else to the test's
 * output folder.
 */
import { test, expect, type Browser, type Page } from '@playwright/test'
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { openWorkbench, startRuntime, submitBrief, viewerDocument, type Runtime, type ViewerHandle } from './support.ts'
import { en as wbEn, zh as wbZh } from '../../src/client/locales.ts'
import { EVENTS_PATH } from '../../src/client/layout-events.ts'
import { LAYOUT_CAPABILITY, VIEWER_LAYOUT_STORAGE_KEY, workspaceKey } from '../../src/client/viewer-layout.ts'

interface WorkspaceHandle { readonly name: string; readonly path: string; readonly workspaceId: string; readonly viewer: ViewerHandle }
type MultiRuntime = Runtime & { addWorkspace(options: { name: string }): Promise<WorkspaceHandle> }

function evidenceDir(fallback: string): string {
  const dir = process.env.OS_OPTICS_VIEWS_EVIDENCE ?? fallback
  mkdirSync(dir, { recursive: true })
  return dir
}
const shotPath = (name: string, fallback: string): string => join(evidenceDir(fallback), `${name}.png`)

const QUIET_MS = 10_500
/** Lets the page finish a switch (unmounts, late renders) before its listeners and metrics are counted. */
const SETTLE_MS = 1500
/** The page's frames while a Viewer is shown: the boundary iframe in the page, and the Viewer inside it. */
const ONE_VIEWER = { dom: 1, tree: 2, viewerTree: 1 }
const NO_VIEWER = { dom: 0, tree: 0, viewerTree: 0 }

let rt: MultiRuntime
/** Every Viewer stub this file started (the runtime's is restarted while in Chat Only). */
const viewers: ViewerHandle[] = []
let eventSeq = 0

test.describe.configure({ mode: 'serial' })
test.setTimeout(240_000)

test.beforeAll(async () => {
  rt = await startRuntime('views') as MultiRuntime
  // A Viewer like the Kit's Live page: it takes the layout.
  viewers.push(await rt.restartViewer({ capabilities: ['context', LAYOUT_CAPABILITY] }))
  rt.writeViewerEndpoint()
})
test.afterAll(async () => { await rt?.stop() })

async function newPage(browser: Browser, options: { locale?: string; colorScheme?: 'light' | 'dark'; stored?: [string, string][] } = {}): Promise<Page> {
  const context = await browser.newContext({
    locale: options.locale ?? 'en-US', colorScheme: options.colorScheme ?? 'light', viewport: { width: 1280, height: 792 },
    // A choice made earlier in this browser profile, there before the first script runs.
    ...(options.stored === undefined
      ? {}
      : { storageState: { cookies: [], origins: [{ origin: rt.origin, localStorage: [{ name: VIEWER_LAYOUT_STORAGE_KEY, value: JSON.stringify(options.stored) }] }] } }),
  })
  // Every iframe the page ever creates, from its first script on (also across reloads).
  await context.addInitScript(() => {
    if (window !== window.top) return
    const w = window as unknown as { __viewFrames: string[] }
    w.__viewFrames = []
    new MutationObserver((records) => {
      for (const r of records) {
        for (const n of r.addedNodes) {
          if (!(n instanceof Element)) continue
          for (const f of [n, ...n.querySelectorAll('iframe')]) {
            if (f instanceof HTMLIFrameElement) w.__viewFrames.push(f.dataset.osOpticsViewerUrl ?? f.getAttribute('src') ?? '?')
          }
        }
      }
    }).observe(document, { childList: true, subtree: true })
  })
  return await context.newPage()
}

const button = (page: Page, v: string) => page.locator(`[data-os-optics-view-button="${v}"]`)
const layoutsSent = (viewer: ViewerHandle) => viewer.reports()
  .filter(r => r.kind === 'received' && (r.message as { type?: string }).type === 'os-optics.layout')
  .map(r => (r.message as { layout: string }).layout)
const shownByViewer = async (page: Page) => await (await viewerDocument(page)).evaluate(() => document.body.dataset.layout ?? null)
const stored = (page: Page) => page.evaluate(k => JSON.parse(localStorage.getItem(k) ?? '[]') as [string, string][], VIEWER_LAYOUT_STORAGE_KEY)
const requestCounts = () => viewers.map(v => v.requests().length)
const documentLoads = (v: ViewerHandle) => v.requests().filter(r => r.dest === 'iframe').length
const diagnostics = (page: Page) => page.evaluate(() => globalThis.__OS_OPTICS_WORKBENCH__!.diagnostics())

/** At a wide window every view's name shows, on one header row; a screenshot there, then the usual size again. */
async function wideShot(page: Page, name: string, outputDir: string): Promise<void> {
  await page.setViewportSize({ width: 1720, height: 900 })
  for (const v of ['presentation', 'workspace', 'chat']) await expect(button(page, v).locator('.osw-btn-text')).toBeVisible()
  expect((await page.locator('[data-os-optics-header]').boundingBox())!.height).toBeLessThan(60)
  await page.screenshot({ path: shotPath(name, outputDir) })
  await page.setViewportSize({ width: 1280, height: 792 })
}

async function expectView(page: Page, v: 'presentation' | 'workspace' | 'chat'): Promise<void> {
  await expect(page.locator('[data-os-optics-workbench]')).toHaveAttribute('data-os-optics-view', v)
  for (const other of ['presentation', 'workspace', 'chat']) await expect(button(page, other)).toHaveAttribute('aria-pressed', String(other === v))
}

/** Iframes in the page's DOM, and frames of the frame tree (Chromium's, as CDP reports it) other than the page itself. */
async function frameCounts(page: Page): Promise<{ dom: number; tree: number; viewerTree: number }> {
  const cdp = await page.context().newCDPSession(page)
  try {
    const { frameTree } = await cdp.send('Page.getFrameTree') as { frameTree: { frame: { url: string }; childFrames?: unknown[] } }
    const all: string[] = []
    const walk = (node: { frame: { url: string }; childFrames?: unknown[] }): void => {
      all.push(node.frame.url)
      for (const c of node.childFrames ?? []) walk(c as never)
    }
    walk(frameTree)
    return {
      dom: await page.locator('iframe').count(),
      tree: all.length - 1,
      viewerTree: all.filter(u => viewers.some(v => u.startsWith(v.origin))).length,
    }
  } finally {
    await cdp.detach()
  }
}

/** After a garbage collection: the page's frames, documents, JS listeners and heap (CDP Performance.getMetrics). */
async function pageMetrics(page: Page): Promise<Record<string, number>> {
  const cdp = await page.context().newCDPSession(page)
  try {
    await cdp.send('HeapProfiler.collectGarbage')
    await cdp.send('Performance.enable')
    const { metrics } = await cdp.send('Performance.getMetrics') as { metrics: { name: string; value: number }[] }
    const keep = ['Frames', 'Documents', 'JSEventListeners', 'Nodes', 'JSHeapUsedSize', 'LayoutObjects']
    return Object.fromEntries(metrics.filter(m => keep.includes(m.name)).map(m => [m.name, m.value]))
  } finally {
    await cdp.detach()
  }
}

/** `message` and `storage` listeners on the page's window (CDP), to see that a cycle leaves none behind. */
async function windowListeners(page: Page): Promise<Record<string, number>> {
  const cdp = await page.context().newCDPSession(page)
  try {
    const { result } = await cdp.send('Runtime.evaluate', { expression: 'window' }) as { result: { objectId: string } }
    const { listeners } = await cdp.send('DOMDebugger.getEventListeners', { objectId: result.objectId }) as { listeners: { type: string }[] }
    const count: Record<string, number> = {}
    for (const l of listeners) if (l.type === 'message' || l.type === 'storage') count[l.type] = (count[l.type] ?? 0) + 1
    return count
  } finally {
    await cdp.detach()
  }
}

/** Endpoint reads (the workbench reads `.os-optics/run/viewer.json` through the runtime) seen from now on. */
function watchEndpointReads(page: Page): { count(): number; stop(): void } {
  let n = 0
  const onRequest = (r: { postData(): string | null; url(): string }): void => { if ((r.postData() ?? '').includes('viewer.json') || r.url().includes('viewer.json')) n += 1 }
  const sockets: { off(event: 'framesent', fn: (f: { payload: string | Buffer }) => void): void }[] = []
  const onFrame = (f: { payload: string | Buffer }): void => { if (String(f.payload).includes('viewer.json')) n += 1 }
  const onSocket = (ws: { on(event: 'framesent', fn: (f: { payload: string | Buffer }) => void): void; off(event: 'framesent', fn: (f: { payload: string | Buffer }) => void): void }): void => {
    ws.on('framesent', onFrame)
    sockets.push(ws)
  }
  page.on('request', onRequest)
  page.on('websocket', onSocket as never)
  return {
    count: () => n,
    stop: () => {
      page.off('request', onRequest)
      page.off('websocket', onSocket as never)
      for (const s of sockets) s.off('framesent', onFrame)
    },
  }
}

/** The agent lays the chat out, and names a view and a Viewer layout (fields the workbench does not take). */
function agentLayout(chatMode: 'docked' | 'floating' | 'minimized', view: string): void {
  mkdirSync(join(rt.workspace, '.os-optics'), { recursive: true })
  appendFileSync(join(rt.workspace, EVENTS_PATH), `${JSON.stringify({
    type: 'ui.layout', seq: ++eventSeq, t: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'), chat_mode: chatMode, source: 'agent', ttl_s: 3600,
    reason: 'Show the stage', layout: view, view,
  })}\n`)
}

/** Open a workspace with the host's per-workspace control (the sidebar's "New session in <name>"; the host may reuse a blank one). */
async function openWorkspace(page: Page, ws: { workspaceId: string; name: string; path: string }): Promise<void> {
  const row = page.locator(`[data-row-key="workspace:${ws.workspaceId}"]`)
  await expect(row).toBeVisible({ timeout: 20_000 })
  if (await row.getAttribute('aria-expanded') === 'false') await row.click()
  await row.hover()
  await page.locator(`button[aria-label="New session in ${ws.name}"]`).click()
  await expect(page.locator('[data-os-optics-context]')).toHaveAttribute('title', `${wbEn['header.workspace']}: ${ws.path}`)
}

test('Command Center by default, Engineering View kept across a reload, the agent never switches', async ({ browser }, info) => {
  const page = await newPage(browser)
  await openWorkbench(page, rt)
  await expectView(page, 'presentation')
  await expect(button(page, 'presentation')).toHaveText(wbEn['view.presentation'])
  await expect(button(page, 'workspace')).toHaveText(wbEn['view.workspace'])
  await expect(button(page, 'chat')).toHaveText(wbEn['view.chat'])
  await expect.poll(() => shownByViewer(page)).toBe('presentation')
  expect(layoutsSent(rt.viewer).at(-1)).toBe('presentation')
  expect(await stored(page)).toEqual([])
  // The About panel's diagnostics keep the chat presentation's line and say the view.
  expect(await diagnostics(page)).toMatch(/^Presentation: docked/m)
  expect(await diagnostics(page)).toMatch(/^View: presentation$/m)
  await page.screenshot({ path: shotPath('01-command-center-default-en-light', info.outputDir) })
  // A wide window names every view in the switch, on one header row.
  await wideShot(page, '01b-command-center-default-en-light-wide', info.outputDir)

  // Keyboard: the switch is reachable and operable without a pointer.
  await button(page, 'workspace').focus()
  await page.keyboard.press('Enter')
  await expectView(page, 'workspace')
  await expect.poll(() => shownByViewer(page)).toBe('workspace')
  expect(await stored(page)).toEqual([[workspaceKey(rt.workspace), 'workspace']])
  expect(await diagnostics(page)).toMatch(/^View: workspace$/m)
  await page.screenshot({ path: shotPath('02-engineering-view-en-light', info.outputDir) })

  // A reload opens Engineering View again, and the Viewer is never told to show the Command Center meanwhile.
  const before = layoutsSent(rt.viewer).length
  await page.reload()
  await openWorkbench(page, rt)
  await expectView(page, 'workspace')
  await expect.poll(() => shownByViewer(page)).toBe('workspace')
  expect(layoutsSent(rt.viewer).slice(before)).not.toContain('presentation')

  // The agent lays the chat out (and names a view): the chat moves, the view stays, nothing is stored.
  agentLayout('floating', 'presentation')
  await expect(page.locator('[data-os-optics-workbench]')).toHaveAttribute('data-presentation', 'floating', { timeout: 20_000 })
  await expectView(page, 'workspace')
  expect(layoutsSent(rt.viewer).slice(before)).not.toContain('presentation')
  expect(await stored(page)).toEqual([[workspaceKey(rt.workspace), 'workspace']])
  await page.locator('[data-os-optics-mode-button="docked"]').click()
  await page.context().close()
})

test('Chat Only closes the Viewer: no frame, no Viewer request, no endpoint read; it stays closed across a reload', async ({ browser }, info) => {
  const page = await newPage(browser)
  await openWorkbench(page, rt)
  await expectView(page, 'presentation')
  // Positive control: while a view shows the Viewer, endpoint reads are seen by this watcher.
  const control = watchEndpointReads(page)
  await expect.poll(() => control.count(), { timeout: 15_000 }).toBeGreaterThan(0)
  control.stop()
  expect(await frameCounts(page)).toEqual(ONE_VIEWER)
  const shown = await pageMetrics(page)

  await button(page, 'chat').click()
  await expectView(page, 'chat')
  await expect(page.locator('[data-os-optics-viewer-state]')).toHaveCount(0)
  await expect(page.locator('[data-os-optics-viewer-badge]')).toHaveCount(0)
  await expect(page.locator('[data-os-optics-resize="dock"]')).toHaveCount(0)
  expect(await frameCounts(page)).toEqual(NO_VIEWER)
  expect(await page.evaluate(() => globalThis.__OS_OPTICS_WORKBENCH__!.viewer())).toBeUndefined()
  expect(await diagnostics(page)).toMatch(/^View: chat$/m)
  expect(await diagnostics(page)).toMatch(/^Viewer state: not-mounted$/m)
  expect(await stored(page)).toEqual([[workspaceKey(rt.workspace), 'chat']])
  // The conversation takes the stage's width; the switch and the run status stay.
  const [chatBox, stageBox] = await Promise.all([page.locator('[data-os-optics-chat]').boundingBox(), page.locator('[data-os-optics-stage]').boundingBox()])
  expect(Math.abs(chatBox!.width - stageBox!.width)).toBeLessThanOrEqual(1)
  expect(Math.abs(chatBox!.x - stageBox!.x)).toBeLessThanOrEqual(1)
  await expect(page.locator('[data-os-optics-chat-header] [data-os-optics-run-status]')).toBeVisible()
  await expect(page.locator('[data-os-optics-chat] [data-composer-input]')).toBeVisible()

  // More than 10 s with a chat message answered and the agent laying the chat out: nothing reaches the Viewer,
  // nothing reads its endpoint, no frame is created.
  const reads = watchEndpointReads(page)
  const requestsBefore = requestCounts()
  const started = Date.now()
  await submitBrief(page, `Survey the bench in Chat Only. [os-optics-mock-tag:chat-only-${randomUUID().slice(0, 8)}]`)
  agentLayout('floating', 'presentation')
  await expect(page.locator('[data-os-optics-workbench]')).toHaveAttribute('data-presentation', 'floating', { timeout: 20_000 })
  await expect(page.locator('[data-os-optics-chat-header] [data-os-optics-run-status]')).toHaveAttribute('data-os-optics-run-status', 'finished', { timeout: 60_000 })
  await expect(page.locator('[data-os-optics-chat]').getByText('MOCK-FINAL', { exact: false }).first()).toBeVisible({ timeout: 60_000 })
  await page.waitForTimeout(Math.max(0, QUIET_MS - (Date.now() - started)))
  reads.stop()
  const quietMs = Date.now() - started
  expect(quietMs).toBeGreaterThanOrEqual(10_000)
  expect(reads.count()).toBe(0)
  expect(requestCounts()).toEqual(requestsBefore)
  expect(await frameCounts(page)).toEqual(NO_VIEWER)
  await expectView(page, 'chat')
  // Still the conversation alone at full width, though the agent asked for the floating card.
  const wide = await page.locator('[data-os-optics-chat]').boundingBox()
  expect(Math.abs(wide!.width - stageBox!.width)).toBeLessThanOrEqual(1)
  const chat = await pageMetrics(page)
  await page.screenshot({ path: shotPath('03-chat-only-en-light', info.outputDir) })

  // A reload in Chat Only never creates a frame, nor reads the endpoint, nor asks the Viewer.
  const afterReload = watchEndpointReads(page)
  const beforeReload = requestCounts()
  await page.reload()
  await openWorkbench(page, rt, { viewer: 'any' })
  await expectView(page, 'chat')
  await page.waitForTimeout(5000)
  afterReload.stop()
  const framesEver = await page.evaluate(() => (window as unknown as { __viewFrames: string[] }).__viewFrames)
  expect(framesEver).toEqual([])
  expect(afterReload.count()).toBe(0)
  expect(requestCounts()).toEqual(beforeReload)
  expect(await frameCounts(page)).toEqual(NO_VIEWER)
  writeFileSync(join(evidenceDir(info.outputDir), 'chat-only.json'), `${JSON.stringify({
    quietMs, endpointReadsInChatOnly: reads.count(), viewerRequestsInChatOnly: beforeReload.map((n, i) => n - requestsBefore[i]!),
    framesCreatedAfterReload: framesEver, endpointReadsAfterReload: afterReload.count(), metrics: { commandCenter: shown, chatOnly: chat },
  }, null, 2)}\n`)
  await page.context().close()
})

test('back from Chat Only: one authenticated frame on the current Viewer; another cycle accumulates nothing', async ({ browser }, info) => {
  const page = await newPage(browser, { locale: 'zh-CN', colorScheme: 'dark', stored: [[workspaceKey(rt.workspace)!, 'chat']] })
  await openWorkbench(page, rt, { viewer: 'any' })
  await expectView(page, 'chat')
  await expect(button(page, 'presentation')).toHaveText(wbZh['view.presentation'])
  await expect(button(page, 'workspace')).toHaveText(wbZh['view.workspace'])
  await expect(button(page, 'chat')).toHaveText(wbZh['view.chat'])
  expect(await frameCounts(page)).toEqual(NO_VIEWER)
  await page.screenshot({ path: shotPath('04-chat-only-zh-dark', info.outputDir) })
  await wideShot(page, '04b-chat-only-zh-dark-wide', info.outputDir)

  // While the workbench shows no Viewer, the Kit's Viewer is restarted (a new instance, newer data): the return shows
  // that one, not a stale frame.
  const current = await rt.restartViewer({ capabilities: ['context', LAYOUT_CAPABILITY] })
  viewers.push(current)
  rt.writeViewerEndpoint()

  const cycle = async (n: number) => {
    const loads = documentLoads(current)
    await button(page, 'presentation').click()
    await expectView(page, 'presentation')
    await expect(page.locator('[data-os-optics-viewer-state]')).toHaveAttribute('data-os-optics-viewer-state', 'connected', { timeout: 30_000 })
    await expect(page.locator('[data-os-optics-viewer-state]')).toHaveAttribute('data-os-optics-viewer-authenticated', 'true')
    // Asked of the Viewer itself (its report), not by reaching into its frame: Playwright's own handles in the frame
    // would add listeners and nodes to the page between cycles.
    await expect.poll(() => layoutsSent(current).at(-1)).toBe('presentation')
    const view = await page.evaluate(() => globalThis.__OS_OPTICS_WORKBENCH__!.viewer())
    expect(view?.pool.length).toBe(1)
    expect(view?.authenticated).toBe(true)
    expect(view?.verifiedInstanceId).toBe(current.instanceId)
    expect(view?.endpoint?.origin).toBe(current.origin)
    const frames = await frameCounts(page)
    expect(frames).toEqual(ONE_VIEWER)
    // One fresh Viewer document per return, no more.
    expect(documentLoads(current) - loads).toBe(1)
    await page.waitForTimeout(SETTLE_MS)
    const listeners = await windowListeners(page)
    const metrics = await pageMetrics(page)
    await page.screenshot({ path: shotPath(`05-command-center-after-chat-only-${n}-zh-dark`, info.outputDir) })
    await button(page, 'chat').click()
    await expectView(page, 'chat')
    expect(await frameCounts(page)).toEqual(NO_VIEWER)
    await page.waitForTimeout(SETTLE_MS)
    return { frames, listeners, metrics, chatListeners: await windowListeners(page), chatMetrics: await pageMetrics(page) }
  }
  const first = await cycle(1)
  const secondCycle = await cycle(2)
  writeFileSync(join(evidenceDir(info.outputDir), 'cycles.json'), `${JSON.stringify({ first, second: secondCycle }, null, 2)}\n`)
  expect(secondCycle.frames).toEqual(first.frames)
  expect(secondCycle.listeners).toEqual(first.listeners)
  expect(secondCycle.chatListeners).toEqual(first.chatListeners)
  // In Chat Only the window holds one `message` listener fewer: the pool's own.
  expect(first.chatListeners.message ?? 0).toBe((first.listeners.message ?? 0) - 1)
  // CDP Performance.getMetrics after a collection: frames, documents and JS listeners do not grow from one cycle to the
  // next. (Chromium may keep one detached frame object until a later collection; the live frame tree above is empty.)
  for (const key of ['Frames', 'Documents', 'JSEventListeners'] as const) {
    expect(secondCycle.metrics[key], `${key} with the Viewer`).toBeLessThanOrEqual(first.metrics[key]!)
    expect(secondCycle.chatMetrics[key], `${key} in Chat Only`).toBeLessThanOrEqual(first.chatMetrics[key]!)
  }
  expect(secondCycle.chatMetrics.Frames!).toBeLessThan(secondCycle.metrics.Frames!)
  await page.context().close()
})

test('back from Chat Only with the chat card floating: the new Viewer document gets its insets', async ({ browser }) => {
  // The Viewer the previous test left current (its document after a return repeats the old one's url/frame/ready count).
  const current = viewers.at(-1)!
  const page = await newPage(browser)
  await openWorkbench(page, rt, { viewer: 'any' })
  await expectView(page, 'presentation')
  await page.locator('[data-os-optics-mode-button="floating"]').click()
  await expect(page.locator('[data-os-optics-workbench]')).toHaveAttribute('data-presentation', 'floating')
  const insetsSent = () => current.reports()
    .filter(r => r.kind === 'received' && (r.message as { type?: string }).type === 'os-optics.insets')
    .map(r => r.message as { left: number; right: number })
  await expect.poll(() => insetsSent().some(i => i.left > 0 || i.right > 0), { timeout: 10_000 }).toBe(true)
  const shownInsets = async () => await (await viewerDocument(page)).evaluate(() => document.getElementById('insets')?.textContent ?? '')
  await expect.poll(shownInsets).not.toBe('(none)')
  for (let n = 0; n < 2; n++) {
    await button(page, 'chat').click()
    await expectView(page, 'chat')
    expect(await frameCounts(page)).toEqual(NO_VIEWER)
    const sent = insetsSent().length
    const loads = documentLoads(current)
    await button(page, 'presentation').click()
    await expectView(page, 'presentation')
    await expect(page.locator('[data-os-optics-workbench]')).toHaveAttribute('data-presentation', 'floating')
    await expect(page.locator('[data-os-optics-viewer-state]')).toHaveAttribute('data-os-optics-viewer-authenticated', 'true', { timeout: 30_000 })
    expect(documentLoads(current) - loads).toBe(1)
    // The new document is told where the card is: an insets message after the return, shown by that document.
    await expect.poll(() => insetsSent().slice(sent).some(i => i.left > 0 || i.right > 0), { timeout: 10_000 }).toBe(true)
    await expect.poll(shownInsets, { timeout: 10_000 }).not.toBe('(none)')
  }
  await page.locator('[data-os-optics-mode-button="docked"]').click()
  await page.context().close()
})

test('Chat Only in one window leaves another window of the same workspace its Viewer', async ({ browser }) => {
  const a = await newPage(browser)
  await openWorkbench(a, rt)
  const b = await a.context().newPage()
  await openWorkbench(b, rt)
  await expectView(a, 'presentation')
  await expectView(b, 'presentation')
  const key = workspaceKey(rt.workspace)!
  // Chat Only in window a: a releases its Viewer; b (same profile, same workspace) keeps its view and its one frame.
  await button(a, 'chat').click()
  await expectView(a, 'chat')
  await expect.poll(async () => (await frameCounts(a)).dom).toBe(0)
  await expect.poll(() => stored(b)).toEqual([[key, 'chat']])
  await b.waitForTimeout(1_500)
  await expectView(b, 'presentation')
  expect((await frameCounts(b)).dom).toBe(1)
  await expect(b.locator('[data-os-optics-viewer-state]')).toHaveAttribute('data-os-optics-viewer-state', 'connected')
  // A Viewer layout chosen in b does not end a's Chat Only ...
  await button(b, 'workspace').click()
  await expectView(b, 'workspace')
  await expect.poll(() => stored(a)).toEqual([[key, 'workspace']])
  await a.waitForTimeout(1_500)
  await expectView(a, 'chat')
  expect((await frameCounts(a)).dom).toBe(0)
  // ... and a leaving Chat Only for a Viewer layout is followed by b, as Viewer layouts always were.
  await button(a, 'presentation').click()
  await expectView(a, 'presentation')
  await expectView(b, 'presentation')
  expect(await stored(a)).toEqual([])
  await a.context().close()
})

test('another workspace keeps its own choice; the switch stays without a Viewer', async ({ browser }, info) => {
  const second = await rt.addWorkspace({ name: 'second' })
  viewers.push(second.viewer)
  const page = await newPage(browser, { stored: [[workspaceKey(rt.workspace)!, 'workspace']] })
  await openWorkbench(page, rt, { viewer: 'any' })
  // Each workspace shows its own choice, whichever the host opens first; then the other one is opened from the sidebar.
  const first = { workspaceId: rt.registration.workspace.workspaceId, name: 'workspace', path: rt.workspace }
  const context = page.locator('[data-os-optics-context]')
  const opened = (await context.getAttribute('title')) === `${wbEn['header.workspace']}: ${second.path}` ? second : first
  for (const [i, ws] of (opened === second ? [second, first] : [first, second, first]).entries()) {
    if (i > 0) await openWorkspace(page, ws)
    await expect(context).toHaveAttribute('title', `${wbEn['header.workspace']}: ${ws.path}`)
    await expectView(page, ws === second ? 'presentation' : 'workspace')
  }
  expect(await stored(page)).toEqual([[workspaceKey(rt.workspace), 'workspace']])

  // No Viewer at all in the first workspace (its endpoint is gone; Chat Only and back makes the workbench look again): the switch is there
  // and works.
  rt.removeViewerEndpoint()
  await button(page, 'chat').click()
  await expectView(page, 'chat')
  await button(page, 'presentation').click()
  await expectView(page, 'presentation')
  await expect(page.locator('[data-os-optics-viewer-state]')).toHaveAttribute('data-os-optics-viewer-state', 'no-endpoint', { timeout: 30_000 })
  await expect(page.locator('[data-os-optics-views]')).toBeVisible()
  await page.screenshot({ path: shotPath('06-command-center-no-viewer-en-light', info.outputDir) })
  await button(page, 'chat').click()
  await expectView(page, 'chat')
  await expect(page.locator('[data-os-optics-chat-header] [data-os-optics-run-status]')).toBeVisible()
  await button(page, 'presentation').click()
  await expectView(page, 'presentation')
  expect(await stored(page)).toEqual([])
  rt.writeViewerEndpoint()
  await page.context().close()
})
