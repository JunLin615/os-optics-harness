/**
 * The same-page loopback Viewer: endpoint contract, the boundary and Viewer
 * iframes' sandbox and navigation limits, source/origin checks on the bridge,
 * a visible disconnected state with recovery, reconnection at a new
 * OS-assigned port, and refusal of endpoints that must not be embedded
 * (including `localhost` and `[::1]`: v1 accepts only `http://127.0.0.1:<port>/`). Redirects and Viewer navigations out
 * of the approved origin are covered by boundary.spec.ts.
 */
import { expect, test, type Page } from '@playwright/test'
import { openWorkbench, startRuntime, viewerDocument, workbenchProbe, type Runtime, type ViewerReport } from './support.ts'

let rt: Runtime
test.beforeAll(async () => { rt = await startRuntime('viewer') })
test.afterAll(async () => { await rt?.stop() })
test.describe.configure({ mode: 'serial' })

const viewerBox = (page: Page) => page.locator('[data-os-optics-viewer-state]')
const viewerFrame = (page: Page) => page.locator('[data-os-optics-viewer-frame]')

async function viewerState(page: Page, state: string, timeout = 20_000): Promise<void> {
  await expect(viewerBox(page)).toHaveAttribute('data-os-optics-viewer-state', state, { timeout })
}

function reportsOf(kind: string, since = 0): ViewerReport[] {
  return rt.viewer.reports().filter(r => r.kind === kind && Date.parse(String(r.time)) >= since)
}

type BridgeMessage = { type?: string; locale?: string }
const localeOf = (r: ViewerReport | undefined): string | undefined => (r?.message as BridgeMessage | undefined)?.locale

/** Viewer-stub reports about `os-optics.locale` messages. */
function localeReports(kind: string, since = 0): ViewerReport[] {
  return reportsOf(kind, since).filter(r => (r.message as BridgeMessage | undefined)?.type === 'os-optics.locale')
}

/**
 * Every `os-optics.locale` the Viewer saw since `since` arrived after that page load
 * had answered its challenge (never refused as unauthenticated), from the DSH origin
 * into the Viewer origin, and the latest one names `expected`.
 */
function expectLocaleAfterAuth(expected: string, since = 0): void {
  expect(localeReports('rejected', since)).toEqual([])
  const received = localeReports('received', since)
  expect(received.length).toBeGreaterThan(0)
  for (const r of received) {
    expect(r.origin).toBe(rt.origin)
    expect(r.pageOrigin).toBe(rt.viewer.origin)
    const ready = rt.viewer.reports().find(x => x.kind === 'ready-posted' && x.pageLoadId === r.pageLoadId)
    expect(ready, 'the locale follows the proof and ready of the same page load').toBeDefined()
    expect(Number(r.pageSeq)).toBeGreaterThan(Number(ready!.pageSeq))
  }
  expect(localeOf(received.at(-1))).toBe(expected)
}

test('the Viewer is a same-page sandboxed loopback iframe and the bridge works both ways', async ({ page }) => {
  await openWorkbench(page, rt)
  const frame = viewerFrame(page)
  await expect(frame).toHaveCount(1)
  await expect(frame).toHaveAttribute('sandbox', 'allow-scripts allow-same-origin')
  await expect(frame).toHaveAttribute('referrerpolicy', 'no-referrer')
  await expect(frame).toHaveAttribute('allow', '')
  await expect(frame).toHaveAttribute('credentialless', '')
  expect(await frame.evaluate(el => (el as HTMLIFrameElement & { credentialless?: boolean }).credentialless)).toBe(true)
  await expect(frame).toHaveAttribute('data-os-optics-viewer-url', rt.viewer.url)
  // The boundary document is same-origin with DSH (the Viewer cannot script it),
  // allows frames from exactly the Viewer origin, and holds the Viewer iframe
  // with the same sandbox, credential and referrer limits.
  const boundary = await frame.evaluate((el) => {
    const doc = (el as HTMLIFrameElement).contentDocument!
    const inner = doc.querySelector('iframe')!
    return {
      csp: doc.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute('content'),
      frames: doc.querySelectorAll('iframe').length,
      src: inner.getAttribute('src'),
      sandbox: inner.getAttribute('sandbox'),
      credentialless: (inner as HTMLIFrameElement & { credentialless?: boolean }).credentialless,
      referrerpolicy: inner.getAttribute('referrerpolicy'),
      allow: inner.getAttribute('allow'),
    }
  })
  expect(boundary.frames).toBe(1)
  expect(boundary.src).toBe(rt.viewer.url)
  expect(boundary.sandbox).toBe('allow-scripts allow-same-origin')
  expect(boundary.credentialless).toBe(true)
  expect(boundary.referrerpolicy).toBe('no-referrer')
  expect(boundary.allow).toBe('')
  expect(boundary.csp?.split(';').map(d => d.trim())).toContain(`frame-src ${rt.viewer.origin}`)
  const viewerDoc = await viewerDocument(page)
  expect(new URL(viewerDoc.url()).origin).toBe(rt.viewer.origin)
  await expect(viewerBox(page)).toHaveAttribute('data-os-optics-viewer-origin', rt.viewer.origin)
  // The iframe lives in the dsh page itself, not a popup or another tab.
  expect(page.context().pages()).toHaveLength(1)
  const loaded = reportsOf('loaded').at(-1)
  expect(loaded?.framed).toBe(true)
  expect((loaded?.ancestorOrigins as string[])[0]).toBe(rt.origin)
  const probe = await workbenchProbe(page)
  expect(probe.viewer?.state).toBe('connected')

  // Host -> Viewer: theme and selection, delivered only to the Viewer's origin.
  await expect.poll(() => reportsOf('received').some(r => (r.message as { type: string }).type === 'os-optics.theme')).toBe(true)
  // The UI language goes the same way, only once the Viewer has authenticated (Playwright's default locale is en-US).
  await expect.poll(() => localeReports('received').length).toBeGreaterThan(0)
  expectLocaleAfterAuth('en')
  expect(await page.evaluate(() => globalThis.__OS_OPTICS_WORKBENCH__!.selectNode('lens-group/L1'))).toBe(true)
  // Viewer -> host: the stub answers with os-optics.selection.
  await expect(page.locator('[data-os-optics-selection]')).toContainText('lens-group/L1')
  expect((await workbenchProbe(page)).viewer?.selection).toBe('lens-group/L1')
  for (const r of reportsOf('received')) expect(r.origin).toBe(rt.origin)
  // The DSH session cookie (host 127.0.0.1, any port) never reached the Viewer.
  expect(reportsOf('cookie-received')).toEqual([])
  // Control: an ordinary iframe to the same loopback origin does carry the DSH cookie,
  // so the empty result above is the workbench's doing, not the detector's blindness.
  await page.evaluate((src) => {
    const f = document.createElement('iframe')
    f.src = src
    f.dataset.cookieControl = ''
    document.body.append(f)
  }, `${rt.viewer.origin}/favicon.ico`)
  await expect.poll(() => reportsOf('cookie-received').map(r => r.path)).toContain('/favicon.ico')
  expect(reportsOf('cookie-received').flatMap(r => r.cookieNames as string[]).some(n => n.startsWith('dsh-auth'))).toBe(true)
  await page.evaluate(() => document.querySelector('[data-cookie-control]')?.remove())
  // Invalid node ids are never sent.
  expect(await page.evaluate(() => globalThis.__OS_OPTICS_WORKBENCH__!.selectNode('../../etc'))).toBe(false)
})

test.describe('with the host in Chinese', () => {
  test.use({ locale: 'zh-CN' })

  // The harness has no hook to change the host's locale while the page runs (that is the
  // DSH settings Language row), so this loads the host in Chinese instead: any zh host
  // locale reaches the Viewer as zh-CN, after authentication, like the theme.
  test('the Viewer is told zh-CN', async ({ page }) => {
    const since = Date.now()
    await openWorkbench(page, rt)
    expect(await page.evaluate(() => navigator.language)).toBe('zh-CN')
    await expect.poll(() => localeOf(localeReports('received', since).at(-1))).toBe('zh-CN')
    expectLocaleAfterAuth('zh-CN', since)
    await expect((await viewerDocument(page)).locator('#locale')).toHaveText('zh-CN')
  })
})

test('messages from any other window are rejected, even from the Viewer origin', async ({ page }) => {
  await openWorkbench(page, rt)
  const before = await workbenchProbe(page)
  const since = Date.now()
  // A hostile page served from the Viewer's own origin posts forged selection/ready to its parent.
  await page.evaluate((src) => {
    const f = document.createElement('iframe')
    f.src = src
    f.style.display = 'none'
    f.dataset.hostile = ''
    document.body.append(f)
  }, `${rt.viewer.origin}/hostile`)
  await expect.poll(() => reportsOf('hostile-posted', since).length).toBe(1)
  // The page itself posts too.
  await page.evaluate(() => { window.postMessage({ type: 'os-optics.selection', node_id: 'forged-self' }, '*') })
  await expect.poll(async () => (await workbenchProbe(page)).viewer?.rejected['wrong-source'] ?? 0)
    .toBeGreaterThanOrEqual((before.viewer?.rejected['wrong-source'] ?? 0) + 3)
  // The real Viewer posting a well-formed selection to `top` instead of its parent (the boundary).
  expect(await (await viewerDocument(page)).evaluate(() => (window as any).__osViewerStub.postToTop('forged-top'))).toBe(true)
  await expect.poll(async () => (await workbenchProbe(page)).viewer?.rejected['wrong-receiver'] ?? 0)
    .toBe((before.viewer?.rejected['wrong-receiver'] ?? 0) + 1)
  const after = await workbenchProbe(page)
  expect(after.viewer?.selection).toBe(before.viewer?.selection)
  expect(after.viewer?.accepted).toBe(before.viewer?.accepted)
  expect(after.viewer?.frameKey).toBe(before.viewer?.frameKey)
  await page.evaluate(() => document.querySelector('[data-hostile]')?.remove())
})

test('the Viewer cannot open popups or navigate the workbench', async ({ page }) => {
  await openWorkbench(page, rt)
  const since = Date.now()
  const popups: string[] = []
  page.context().on('page', p => popups.push(p.url()))
  const appUrl = page.url()
  const probeUrl = `${rt.viewer.url}?probe=escape`
  rt.writeViewerEndpoint({ url: probeUrl })
  await expect(viewerFrame(page)).toHaveAttribute('data-os-optics-viewer-url', probeUrl)
  await viewerState(page, 'connected')
  await expect.poll(() => reportsOf('escape-attempt', since).length, { timeout: 15_000 }).toBe(4)
  await page.waitForTimeout(2000) // give any escaped navigation or popup time to report
  const attempts = Object.fromEntries(reportsOf('escape-attempt', since).map(r => [r.vector, r.outcome]))
  expect(attempts['window.open']).toBe('blocked (null)')
  expect(String(attempts['top-location'])).toMatch(/^threw/)
  expect(reportsOf('escaped', since)).toEqual([])
  expect(popups).toEqual([])
  expect(page.context().pages()).toHaveLength(1)
  expect(page.url()).toBe(appUrl)
  await expect(page.locator('[data-os-optics-workbench]')).toBeVisible()
  rt.writeViewerEndpoint()
  await viewerState(page, 'connected')
})

test('a stopped Viewer shows disconnected and recovers on the same port without a reload', async ({ page }) => {
  await openWorkbench(page, rt)
  const { port, instanceId } = rt.viewer
  const frameKey = (await workbenchProbe(page)).viewer!.frameKey
  await rt.viewer.stop()
  await viewerState(page, 'disconnected')
  await expect(page.locator('[data-os-optics-viewer-overlay]')).toBeVisible()
  await expect(page.locator('[data-os-optics-viewer-badge]')).toHaveAttribute('data-os-optics-viewer-badge', 'disconnected')

  await rt.restartViewer({ port, sameInstance: true })
  await viewerState(page, 'connected')
  await expect(page.locator('[data-os-optics-viewer-overlay]')).toBeHidden()
  const snapshot = (await workbenchProbe(page)).viewer!
  // Same instance and secret behind the same port: the kept document proves itself again instead of being reloaded.
  expect(snapshot.frameKey).toBe(frameKey)
  expect(snapshot.history.map(h => h.state).slice(-2)).toEqual(['disconnected', 'connected'])
  expect(rt.viewer.instanceId).toBe(instanceId)
})

test('a restarted Viewer on a new OS-assigned port is followed', async ({ page }) => {
  await openWorkbench(page, rt)
  const oldOrigin = rt.viewer.origin
  await rt.restartViewer()
  rt.writeViewerEndpoint()
  const expectedOrigin = `http://127.0.0.1:${rt.viewer.port}`
  expect(rt.viewer.origin).toBe(expectedOrigin)
  expect(rt.viewer.origin).not.toBe(oldOrigin)
  await expect(viewerBox(page)).toHaveAttribute('data-os-optics-viewer-origin', expectedOrigin, { timeout: 20_000 })
  await viewerState(page, 'connected')
  await expect(viewerFrame(page)).toHaveAttribute('data-os-optics-viewer-url', rt.viewer.url)
  expect(new URL((await viewerDocument(page)).url()).origin).toBe(expectedOrigin)
  expect((await workbenchProbe(page)).viewer?.endpoint?.origin).toBe(expectedOrigin)
  expect(await page.evaluate(() => globalThis.__OS_OPTICS_WORKBENCH__!.selectNode('surface/S2'))).toBe(true)
  await expect(page.locator('[data-os-optics-selection]')).toContainText('surface/S2')
})

test('endpoints that must not be embedded are refused, and a missing endpoint is shown', async ({ page }) => {
  await openWorkbench(page, rt)
  const cases: { doc: Record<string, unknown> | string; reason: string }[] = [
    { doc: { url: 'http://192.168.1.20:8080/' }, reason: 'not-loopback' },
    { doc: { url: 'https://127.0.0.1:8443/' }, reason: 'not-http' },
    { doc: { url: 'http://127.0.0.1/' }, reason: 'no-explicit-port' },
    { doc: { url: 'http://127.1:8080/' }, reason: 'not-loopback' },
    // v1 accepts only the literal 127.0.0.1 (os-optics-kit#143); boundary.spec.ts checks nothing is requested from these.
    // No two adjacent cases share a reason, so each case is seen as a change.
    { doc: { url: `http://localhost:${rt.viewer.port}/` }, reason: 'unsupported-host' },
    { doc: { url: 'http://user:pw@127.0.0.1:8080/' }, reason: 'credentials-in-url' },
    { doc: { url: `http://[::1]:${rt.viewer.port}/` }, reason: 'unsupported-host' },
    { doc: { embed: false }, reason: 'not-embeddable' },
    // The DSH page's own origin: a frame there could script the workbench, so no boundary could contain it.
    { doc: { url: `${rt.origin}/` }, reason: 'host-origin' },
    { doc: '{ not json', reason: 'not-json' },
  ]
  for (const c of cases) {
    rt.writeViewerEndpoint(c.doc)
    await viewerState(page, 'refused')
    await expect.poll(async () => (await workbenchProbe(page)).viewer?.refusal?.reason).toBe(c.reason)
    await expect(viewerFrame(page)).toHaveCount(0)
  }
  rt.removeViewerEndpoint()
  await viewerState(page, 'no-endpoint')
  await expect(viewerFrame(page)).toHaveCount(0)
  rt.writeViewerEndpoint()
  await viewerState(page, 'connected')
  await expect(viewerFrame(page)).toHaveAttribute('data-os-optics-viewer-url', rt.viewer.url)
})
