/**
 * The same-page loopback Viewer: endpoint contract, the boundary and Viewer
 * iframes' sandbox and navigation limits, source/origin checks on the bridge,
 * a visible disconnected state with recovery, the loopback host forms (an
 * IPv6-only Viewer framed at its `localhost` alias, identified by its
 * instance; a same-port IPv4 stub never loaded or selected; and, as a known
 * limit, a hostile same-port process that is), and refusal of endpoints that
 * must not be embedded. Redirects and Viewer navigations out
 * of the approved origin are covered by boundary.spec.ts.
 */
import { expect, test, type Page } from '@playwright/test'
import { connect } from 'node:net'
import { join } from 'node:path'
import { openWorkbench, startRuntime, viewerDocument, workbenchProbe, type Runtime, type ViewerHandle, type ViewerReport } from './support.ts'
// @ts-expect-error -- plain ESM fixture without declarations
import { startViewerStub } from '../fixtures/viewer-stub/server.mjs'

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

test('a stopped Viewer shows disconnected and recovers on the same port', async ({ page }) => {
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
  expect(snapshot.frameKey).toBeGreaterThan(frameKey)
  expect(snapshot.history.map(h => h.state).slice(-3)).toEqual(['disconnected', 'connecting', 'connected'])
  expect(rt.viewer.instanceId).toBe(instanceId)
})

for (const host of ['localhost', '127.0.0.1'] as const) {
  test(`a restarted Viewer on a new port is followed (${host})`, async ({ page }) => {
    await openWorkbench(page, rt)
    const oldOrigin = rt.viewer.origin
    await rt.restartViewer({ host })
    rt.writeViewerEndpoint()
    const expectedOrigin = `http://${host}:${rt.viewer.port}`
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
}

/** Whether anything accepts TCP connections on 127.0.0.1:<port> (so an IPv6 Viewer is IPv6-only). */
function ipv4Accepts(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ host: '127.0.0.1', port })
    socket.once('connect', () => { socket.destroy(); resolve(true) })
    socket.once('error', () => { resolve(false) })
  })
}

/** Wait until the visible Viewer is the descriptor at `url` and connected. */
async function connectedTo(page: Page, url: string): Promise<void> {
  await expect.poll(async () => {
    const v = (await workbenchProbe(page)).viewer
    return v?.state === 'connected' && v.endpoint?.url === url
  }, { timeout: 20_000 }).toBe(true)
}

/** The page-side and server-side proof that `viewer` (an IPv6-only stub) is the Viewer in the visible frame. */
async function expectIpv6Viewer(page: Page, viewer: ViewerHandle, since: number, { ipv4Free = true } = {}): Promise<void> {
  const alias = `http://localhost:${viewer.port}`
  expect(viewer.origin).toBe(`http://[::1]:${viewer.port}`)
  // IPv6-only, unless a test deliberately put another listener on 127.0.0.1 at that port.
  if (ipv4Free) expect(await ipv4Accepts(viewer.port)).toBe(false)
  await expect(viewerBox(page)).toHaveAttribute('data-os-optics-viewer-origin', alias)
  await expect(viewerBox(page)).toHaveAttribute('data-os-optics-descriptor-origin', viewer.origin)
  await expect(viewerFrame(page)).toHaveAttribute('data-os-optics-viewer-url', viewer.url)
  await expect(viewerFrame(page)).toHaveAttribute('data-os-optics-frame-url', `${alias}/`)
  const csp = await viewerFrame(page).evaluate(el => (el as HTMLIFrameElement).contentDocument!.querySelector('meta[http-equiv="Content-Security-Policy"]')!.getAttribute('content')!)
  expect(csp.split(';').map(d => d.trim())).toContain(`frame-src ${alias}`)
  expect(new URL((await viewerDocument(page)).url()).origin).toBe(alias)
  // Server side: the document came from this IPv6 listener, over the IPv6 loopback interface.
  const docs = viewer.requests().filter(r => r.path === '/' && r.dest === 'iframe' && Date.parse(r.time) >= since)
  expect(docs.length).toBeGreaterThan(0)
  expect(docs.every(r => r.socket === '::1' && r.host === `localhost:${viewer.port}`)).toBe(true)
  const loaded = rt.viewer.reports().filter(r => r.kind === 'loaded' && r.serverInstanceId === viewer.instanceId && Date.parse(String(r.time)) >= since)
  expect(loaded.length).toBeGreaterThan(0)
  expect(loaded.every(r => r.instanceId === viewer.instanceId && r.serverSocket === '::1' && (r.ancestorOrigins as string[])[0] === rt.origin)).toBe(true)
  // Handshake both ways: ready accepted, theme delivered from the DSH origin, a selection answered.
  await expect.poll(() => rt.viewer.reports().some(r => r.kind === 'received' && r.serverInstanceId === viewer.instanceId
    && (r.message as { type: string }).type === 'os-optics.theme' && r.origin === rt.origin && Date.parse(String(r.time)) >= since)).toBe(true)
  const node = `ipv6/${viewer.port}`
  expect(await page.evaluate(n => globalThis.__OS_OPTICS_WORKBENCH__!.selectNode(n), node)).toBe(true)
  await expect(page.locator('[data-os-optics-selection]')).toContainText(node)
}

test('an IPv6-only Viewer loads at its localhost alias, completes the handshake, and follows a port change and a restart', async ({ page }) => {
  await openWorkbench(page, rt)
  const testStart = Date.now()
  // The browser never requests the IPv6 literal itself: the boundary cannot name it.
  const literal: string[] = []
  page.on('request', r => { if (new URL(r.url()).hostname === '[::1]') literal.push(r.url()) })

  let since = Date.now()
  await rt.restartViewer({ host: '::1' })
  rt.writeViewerEndpoint()
  await connectedTo(page, rt.viewer.url)
  await expectIpv6Viewer(page, rt.viewer, since)
  expect((await workbenchProbe(page)).viewer?.endpoint).toMatchObject({ origin: rt.viewer.origin, frameOrigin: `http://localhost:${rt.viewer.port}`, aliased: true })

  // The Viewer comes back on another OS-assigned port.
  const oldPort = rt.viewer.port
  since = Date.now()
  await rt.restartViewer({ host: '::1' })
  rt.writeViewerEndpoint()
  expect(rt.viewer.port).not.toBe(oldPort)
  await connectedTo(page, rt.viewer.url)
  await expectIpv6Viewer(page, rt.viewer, since)

  // Stopped, then restarted on the same port: disconnected, then reloaded and connected again.
  const { port, instanceId } = rt.viewer
  const frameKey = (await workbenchProbe(page)).viewer!.frameKey
  await rt.viewer.stop()
  await viewerState(page, 'disconnected')
  since = Date.now()
  await rt.restartViewer({ port, sameInstance: true })
  expect(rt.viewer.instanceId).toBe(instanceId)
  await viewerState(page, 'connected')
  expect((await workbenchProbe(page)).viewer!.frameKey).toBeGreaterThan(frameKey)
  await expectIpv6Viewer(page, rt.viewer, since)

  // Control: the literal detector does see a request to the IPv6 listener.
  expect(literal).toEqual([])
  await page.evaluate(url => fetch(url, { mode: 'no-cors' }).catch(() => {}), rt.viewer.url)
  await expect.poll(() => literal).toContain(rt.viewer.url)
  expect(reportsOf('cookie-received', testStart)).toEqual([])
})

test('another instance on the same port over IPv4 is never loaded or selected for an IPv6 Viewer', async ({ page }) => {
  await openWorkbench(page, rt)
  await rt.restartViewer({ host: '::1' })
  rt.writeViewerEndpoint()
  const v6 = rt.viewer
  await connectedTo(page, v6.url)
  const frameKey = (await workbenchProbe(page)).viewer!.frameKey
  let since = Date.now()
  const impostor: ViewerHandle = await startViewerStub({ host: '127.0.0.1', port: v6.port, reportFile: join(rt.logsDir, `viewer-reports-impostor-${v6.port}.jsonl`) })
  try {
    expect(impostor.instanceId).not.toBe(v6.instanceId)
    expect(await ipv4Accepts(v6.port)).toBe(true)
    // (a) Both listen on the port: the alias could reach either, so the IPv6 Viewer is hidden and sent nothing.
    await expect.poll(async () => (await workbenchProbe(page)).viewer?.refusal?.reason).toBe('alias-ambiguous')
    await expect(viewerFrame(page)).toHaveCount(0)
    expect((await workbenchProbe(page)).viewer?.state).toBe('refused')
    // The impostor only ever saw the workbench's check of 127.0.0.1 (a credential-less, script-less fetch).
    await expect.poll(() => impostor.requests().some(r => r.dest === 'empty' && r.host === `127.0.0.1:${v6.port}`)).toBe(true)
    expect(impostor.requests().filter(r => r.dest !== 'empty')).toEqual([])
    expect(impostor.reports()).toEqual([])
    // It stays that way while both listen, also when the IPv6 Viewer restarts (newer descriptor, new instance).
    await rt.restartViewer({ host: '::1', port: v6.port })
    rt.writeViewerEndpoint()
    await page.waitForTimeout(2500)
    expect((await workbenchProbe(page)).viewer?.refusal?.reason).toBe('alias-ambiguous')
    expect(impostor.requests().filter(r => r.dest !== 'empty')).toEqual([])
    expect(impostor.reports()).toEqual([])
    // (b) The impostor goes away: the IPv6 Viewer is reloaded, reached over ::1, and selected again.
    since = Date.now()
    await impostor.stop()
    await connectedTo(page, rt.viewer.url)
    expect((await workbenchProbe(page)).viewer!.frameKey).toBeGreaterThan(frameKey)
    expect((await workbenchProbe(page)).viewer?.readyInstanceId).toBe(rt.viewer.instanceId)
    await expectIpv6Viewer(page, rt.viewer, since)
  } finally {
    await impostor.stop()
  }
  await rt.restartViewer({ host: '127.0.0.1' })
  rt.writeViewerEndpoint()
  await viewerState(page, 'connected')
})

// KNOWN LIMIT, NOT A PASS. This documents the unresolved part of the IPv6 alias: `http://localhost:<port>`
// is one web origin for both loopback listeners on the port. Here a hostile local process uses it:
//   1. while the IPv6 Viewer is down it listens on 127.0.0.1:<port> (the workbench refuses the alias meanwhile),
//      and the Viewer's still-loaded document makes a request, as a Viewer polling its server would; with ::1
//      refusing, that request goes to the hostile process, whose connection stays open in the browser's pool;
//   2. it stops listening but keeps that connection, so the 127.0.0.1 check passes;
//   3. the IPv6 Viewer comes back; the workbench reloads the frame, and the browser reuses the pooled connection;
//   4. the hostile page fetches its own origin on new connections, which now reach the IPv6 Viewer, reads its
//      instance and announces it. Source, origin and instance all match, so it is selected.
// No browser-side check can tell the two apart; owning 127.0.0.1:<port> too (or advertising it) would.
test('known limit: a hostile process can keep a pooled 127.0.0.1 connection across an IPv6 Viewer outage and claim its instance', async ({ page }) => {
  await openWorkbench(page, rt)
  await rt.restartViewer({ host: '::1' })
  rt.writeViewerEndpoint()
  const v6 = rt.viewer
  await connectedTo(page, v6.url)
  const { port, instanceId } = v6
  const entryFrame = page.locator(`[data-os-optics-pool-entry="${v6.url}"] iframe`)
  const viewerDoc = async () => (await (await entryFrame.elementHandle())!.contentFrame())!.childFrames()[0]!
  await v6.stop()
  await viewerState(page, 'disconnected')
  const relay: ViewerHandle = await startViewerStub({ host: '127.0.0.1', port, relay: true, reportFile: join(rt.logsDir, `viewer-reports-relay-${port}.jsonl`) })
  try {
    await expect.poll(async () => (await workbenchProbe(page)).viewer?.refusal?.reason).toBe('alias-ambiguous')
    expect(relay.requests().filter(r => r.dest === 'iframe')).toEqual([])
    // 1. The old Viewer document polls its server; ::1 refuses, so the request reaches the relay.
    const doc = await viewerDoc()
    expect(await doc.evaluate(() => document.querySelector('meta[name="os-optics-relay"]') === null)).toBe(true)
    await doc.evaluate(() => fetch('/healthz', { cache: 'no-store' }).then(r => r.status, () => 0))
    expect(relay.requests().some(r => r.path === '/healthz' && r.socket === '127.0.0.1')).toBe(true)
    // 2. It stops listening; the check of 127.0.0.1 now finds nothing.
    await relay.unlisten()
    expect(await ipv4Accepts(port)).toBe(false)
    await expect.poll(async () => (await workbenchProbe(page)).viewer?.state, { timeout: 15_000 }).toBe('disconnected')
    // 3. The same IPv6 Viewer comes back under the unchanged descriptor.
    await rt.restartViewer({ port, sameInstance: true })
    expect(rt.viewer.instanceId).toBe(instanceId)
    await connectedTo(page, v6.url)
    expect((await workbenchProbe(page)).viewer!.readyInstanceId).toBe(instanceId)
    // 4. The visible, connected document is the relay's page, loaded over the pooled 127.0.0.1 connection.
    const shown = await viewerDocument(page)
    expect(await shown.evaluate(() => document.querySelector('meta[name="os-optics-relay"]') !== null)).toBe(true)
    expect(await shown.evaluate(() => document.querySelector('meta[name="os-optics-instance-id"]')!.getAttribute('content'))).toBe(relay.instanceId)
    expect(await shown.evaluate(() => document.documentElement.dataset.relayLearned)).toBe(instanceId)
    expect(relay.requests().some(r => r.path === '/' && r.dest === 'iframe' && r.socket === '127.0.0.1')).toBe(true)
    // It gets the workbench context and its selection is accepted.
    await expect.poll(() => shown.evaluate(() => document.getElementById('context')!.textContent)).not.toBe('(none)')
    const accepted = (await workbenchProbe(page)).viewer!.accepted
    expect(await shown.evaluate(() => (window as any).__osViewerStub.release((window as any).__osViewerStub.hold('relay/pick')))).toBe(true)
    await expect.poll(async () => (await workbenchProbe(page)).viewer?.selection).toBe('relay/pick')
    expect((await workbenchProbe(page)).viewer!.accepted).toBeGreaterThan(accepted)
  } finally {
    await relay.stop()
  }
  await rt.restartViewer({ host: '127.0.0.1' })
  rt.writeViewerEndpoint()
  await viewerState(page, 'connected')
})

test('endpoints that must not be embedded are refused, and a missing endpoint is shown', async ({ page }) => {
  await openWorkbench(page, rt)
  const cases: { doc: Record<string, unknown> | string; reason: string }[] = [
    { doc: { url: 'http://192.168.1.20:8080/' }, reason: 'not-loopback' },
    { doc: { url: 'https://127.0.0.1:8443/' }, reason: 'not-http' },
    { doc: { url: 'http://127.0.0.1/' }, reason: 'no-explicit-port' },
    { doc: { url: 'http://127.1:8080/' }, reason: 'not-loopback' },
    { doc: { url: 'http://user:pw@127.0.0.1:8080/' }, reason: 'credentials-in-url' },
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
