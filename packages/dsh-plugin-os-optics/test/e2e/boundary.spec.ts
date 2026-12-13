/**
 * Destination boundary of the embedded Viewer, in the pinned `dsh web` on
 * Playwright Chromium.
 *
 * - Endpoint: only `http://127.0.0.1:<port>/` descriptors are used (the v1
 *   contract). `localhost`, `[::1]` and non-loopback descriptors are refused
 *   before the probe or frame requests anything from them.
 * - Liveness probe: a descriptor URL that redirects out of its origin (to
 *   another 127.0.0.1 port, `localhost`, `[::1]` or an external name) is
 *   refused as `redirect`; the redirect is never followed.
 * - Frame navigation: a server redirect served only to the iframe navigation
 *   (the probe sees a normal page), and navigations the Viewer starts itself
 *   (location, meta refresh, link), are blocked by the boundary document's
 *   `frame-src` before any request, and shown as refused `navigation-blocked`
 *   without a reload loop.
 * - No popup, no credentials, nothing requested from the hostile destinations.
 *   Loopback trap servers (on 127.0.0.1 and on ::1, sharing one OS-assigned
 *   port) record every request they get, so a request to `localhost:<trap
 *   port>` reaches a trap with that Host header whichever address is used. The "external" host
 *   name is mapped to that trap by Chromium's host resolver rules, so even a
 *   followed redirect hop to it stays local (and is recorded) and no DNS query
 *   leaves the machine. Every direct non-loopback request from the browser
 *   context is also intercepted and aborted. Each detector is checked with a
 *   control.
 * - Direct 127.0.0.1 Viewers still load, talk both ways and reconnect, on the
 *   same port and on a new OS-assigned port.
 */
import { expect, test, type Page } from '@playwright/test'
import { createServer, type Server } from 'node:http'
import { openWorkbench, startRuntime, viewerDocument, workbenchProbe, type Runtime, type ViewerReport } from './support.ts'

let rt: Runtime
let trap: Server
let trap6: Server
let trapOrigin = ''
let trapPort = 0
/** `http://[::1]:<port>`: the IPv6 loopback trap. */
let trap6Origin = ''
const trapHits: { method: string; host: string; path: string; cookie: boolean; dest: string | null; local: string }[] = []
/** Direct non-loopback requests the browser context attempted (all intercepted and aborted). */
const external: string[] = []
const EXTERNAL_HOST = 'hostile.os-optics.invalid'
/** `http://hostile.os-optics.invalid:<trap port>`: resolved to the loopback trap, never to the network. */
let EXTERNAL = ''
const LOOPBACK = /^(127\.0\.0\.1|localhost|\[::1\])$/

test.use({ launchOptions: { args: [`--host-resolver-rules=MAP ${EXTERNAL_HOST} 127.0.0.1`] } })
test.describe.configure({ mode: 'serial' })
test.beforeAll(async () => {
  rt = await startRuntime('boundary')
  const record = (req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse) => {
    trapHits.push({
      method: req.method ?? '', host: req.headers.host ?? '', path: req.url ?? '', cookie: typeof req.headers.cookie === 'string',
      dest: (req.headers['sec-fetch-dest'] as string | undefined) ?? null, local: `${req.socket.localAddress}:${req.socket.localPort}`,
    })
    res.writeHead(200, { 'content-type': 'text/html', 'access-control-allow-origin': '*' })
    res.end('<p>trap</p>')
  }
  // Both traps share one OS-assigned port, so `localhost:<trap port>` lands on a trap whichever
  // address (::1 first, then 127.0.0.1) Chromium connects to.
  const listen = (server: Server, port: number, host: string) => new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, host, () => { server.off('error', reject); resolve() })
  })
  for (let attempt = 1; ; attempt++) {
    trap = createServer(record)
    await listen(trap, 0, '127.0.0.1')
    trapPort = (trap.address() as { port: number }).port
    trap6 = createServer(record)
    try {
      await listen(trap6, trapPort, '::1')
      break
    } catch (error) {
      await new Promise(resolve => trap.close(resolve))
      if (attempt === 10) throw error
    }
  }
  trapOrigin = `http://127.0.0.1:${trapPort}`
  EXTERNAL = `http://${EXTERNAL_HOST}:${trapPort}`
  trap6Origin = `http://[::1]:${trapPort}`
})
test.afterAll(async () => {
  await rt?.stop()
  await new Promise(resolve => trap?.close(resolve))
  await new Promise(resolve => trap6?.close(resolve))
})
test.beforeEach(async ({ context }) => {
  await context.route(url => !LOOPBACK.test(url.hostname), async (route) => {
    external.push(route.request().url())
    await route.abort('blockedbyclient')
  })
})

const enc = encodeURIComponent

/** Destinations outside the approved Viewer origin, all recorded by a detector. */
const TARGETS = ['loopback', 'localhost', 'ipv6', 'external'] as const
type Target = typeof TARGETS[number]
const TARGET_LABEL: Record<Target, string> = {
  loopback: 'another 127.0.0.1 port', localhost: 'localhost', ipv6: 'IPv6 loopback ([::1])', external: 'an external name',
}
/** A URL at `target` whose request would reach a trap (or the interception list, for the external name). */
function targetUrl(target: Target, path: string): string {
  switch (target) {
    case 'loopback': return `${trapOrigin}${path}`
    case 'localhost': return `http://localhost:${trapPort}${path}`
    case 'ipv6': return `${trap6Origin}${path}`
    case 'external': return `${EXTERNAL}${path}`
  }
}
const viewerFrame = (page: Page) => page.locator('[data-os-optics-viewer-frame]')
const reportsOf = (kind: string, since = 0): ViewerReport[] =>
  rt.viewer.reports().filter(r => r.kind === kind && Date.parse(String(r.time)) >= since)
/** Requests that reached a trap for `path`, under any host name. */
const hitsTo = (path: string) => trapHits.filter(h => h.path.startsWith(path))
/** Direct requests to the external name for `path` (intercepted before the network). */
const externalTo = (path: string) => external.filter(u => u.startsWith(`${EXTERNAL}${path}`))

async function refusal(page: Page): Promise<{ state?: string; reason?: string; detail?: string }> {
  const v = (await workbenchProbe(page)).viewer as { state?: string; refusal?: { reason: string; detail?: string } } | undefined
  return { state: v?.state, reason: v?.refusal?.reason, detail: v?.refusal?.detail }
}

/** Wait until the visible Viewer is the one at `url` and connected. */
async function connectedTo(page: Page, url: string): Promise<void> {
  await expect.poll(async () => {
    const v = (await workbenchProbe(page)).viewer
    return v?.state === 'connected' && v.endpoint?.url === url
  }, { timeout: 20_000 }).toBe(true)
}

async function poolEntry(page: Page, url: string): Promise<{ frameKey: number; state: string; blocked?: string } | undefined> {
  const pool = (await workbenchProbe(page)).viewer?.pool as { url: string; frameKey: number; state: string; blocked?: string }[] | undefined
  return pool?.find(e => e.url === url)
}

/** Everything a blocked destination must not have caused. */
async function expectNothingEscaped(page: Page, appUrl: string, trapPath: string, externalPath: string, since: number): Promise<void> {
  expect(hitsTo(trapPath)).toEqual([])
  expect(externalTo(externalPath)).toEqual([])
  expect(page.context().pages()).toHaveLength(1)
  expect(page.url()).toBe(appUrl)
  expect(reportsOf('escaped', since)).toEqual([])
  expect(reportsOf('cookie-received', since)).toEqual([])
}

test('detector controls: the traps record direct requests and redirect hops for every target, direct external requests are intercepted', async ({ page }) => {
  await openWorkbench(page, rt)
  const urls = [`${EXTERNAL}/control-external`]
  for (const target of TARGETS) {
    urls.push(targetUrl(target, `/control-direct-${target}`))
    urls.push(`${rt.viewer.origin}/redirect?when=always&to=${enc(targetUrl(target, `/control-hop-${target}`))}`)
  }
  await page.evaluate(async (list) => { for (const u of list) await fetch(u, { mode: 'no-cors' }).catch(() => {}) }, urls)
  await expect.poll(() => externalTo('/control-external').length).toBe(1)
  expect(hitsTo('/control-external')).toEqual([])
  const hostOf: Record<Target, string> = {
    loopback: new URL(trapOrigin).host, localhost: `localhost:${trapPort}`, ipv6: new URL(trap6Origin).host, external: new URL(EXTERNAL).host,
  }
  for (const target of TARGETS) {
    // Request interception does not see redirect hops; the resolver mapping and the traps do.
    await expect.poll(() => hitsTo(`/control-hop-${target}`).map(h => h.host), { message: target }).toEqual([hostOf[target]])
    if (target === 'external') continue // the direct request was intercepted above
    await expect.poll(() => hitsTo(`/control-direct-${target}`).map(h => h.host), { message: target }).toEqual([hostOf[target]])
  }
  expect(hitsTo('/control-hop-ipv6').map(h => h.local)).toEqual([`::1:${new URL(trap6Origin).port}`])
})

test('endpoint: localhost, [::1] and non-loopback descriptors are refused and nothing is requested from them', async ({ page }) => {
  await openWorkbench(page, rt)
  const since = Date.now()
  const requested: string[] = []
  page.on('request', r => { if (r.url().includes('/endpoint-')) requested.push(r.url()) })
  const cases = [
    // localhost on the live Viewer's own port, and on the trap's: either listener would log the request.
    { url: `http://localhost:${rt.viewer.port}/endpoint-localhost-viewer`, reason: 'unsupported-host' },
    { url: targetUrl('localhost', '/endpoint-localhost'), reason: 'unsupported-host' },
    { url: targetUrl('ipv6', '/endpoint-ipv6'), reason: 'unsupported-host' },
    { url: `http://[0:0:0:0:0:0:0:1]:${new URL(trap6Origin).port}/endpoint-ipv6-long`, reason: 'unsupported-host' },
    { url: targetUrl('external', '/endpoint-external'), reason: 'not-loopback' },
  ]
  for (const c of cases) {
    // A sentinel with another reason first, so each case's refusal is a fresh read of its own descriptor.
    rt.writeViewerEndpoint({ embed: false })
    await expect.poll(() => refusal(page)).toMatchObject({ state: 'refused', reason: 'not-embeddable' })
    rt.writeViewerEndpoint({ url: c.url })
    await expect.poll(() => refusal(page), { message: c.url }).toMatchObject({ state: 'refused', reason: c.reason })
    await expect(viewerFrame(page)).toHaveCount(0)
    expect(await poolEntry(page, new URL(c.url).href)).toBeUndefined()
    await page.waitForTimeout(2000) // several poll cycles
    expect((await refusal(page)).reason).toBe(c.reason)
  }
  expect(requested).toEqual([])
  expect(trapHits.filter(h => h.path.startsWith('/endpoint-'))).toEqual([])
  expect(externalTo('/endpoint-')).toEqual([])
  expect(rt.viewer.requests().filter(r => r.path.startsWith('/endpoint-') || (r.host ?? '').startsWith('localhost'))).toEqual([])
  expect(reportsOf('loaded', since)).toEqual([])

  rt.writeViewerEndpoint()
  await connectedTo(page, rt.viewer.url)

  // Controls: the same URLs, fetched by the page itself, do reach each detector.
  await page.evaluate(async (list) => { for (const u of list) await fetch(u, { mode: 'no-cors' }).catch(() => {}) }, cases.map(c => c.url))
  await expect.poll(() => requested.length).toBe(cases.length)
  await expect.poll(() => rt.viewer.requests().filter(r => r.path === '/endpoint-localhost-viewer').map(r => r.host)).toEqual([`localhost:${rt.viewer.port}`])
  await expect.poll(() => hitsTo('/endpoint-localhost').filter(h => h.path === '/endpoint-localhost').map(h => h.host)).toEqual([`localhost:${trapPort}`])
  await expect.poll(() => hitsTo('/endpoint-ipv6').map(h => h.local)).toEqual([`::1:${new URL(trap6Origin).port}`, `::1:${new URL(trap6Origin).port}`])
  await expect.poll(() => externalTo('/endpoint-external').length).toBe(1)
})

for (const target of TARGETS) {
  test(`liveness probe: a Viewer URL redirecting to ${TARGET_LABEL[target]} is refused and the target is never requested`, async ({ page }) => {
    await openWorkbench(page, rt)
    const appUrl = page.url()
    const since = Date.now()
    const path = `/probe-${target}`
    const to = targetUrl(target, path)
    const url = `${rt.viewer.origin}/redirect?when=always&to=${enc(to)}`
    rt.writeViewerEndpoint({ url })
    await expect.poll(() => refusal(page)).toMatchObject({ state: 'refused', reason: 'redirect' })
    await expect(viewerFrame(page)).toHaveCount(0)
    expect(await poolEntry(page, url)).toBeUndefined()
    // The probe got the 302 (a fetch, not a navigation) and did not follow it.
    const served = reportsOf('redirect-served', since)
    expect(served.length).toBeGreaterThan(0)
    expect(served.every(r => r.secFetchDest === 'empty' && r.to === to)).toBe(true)
    expect(reportsOf('loaded', since)).toEqual([])
    await page.waitForTimeout(2500) // several poll cycles
    expect((await refusal(page)).reason).toBe('redirect')
    expect(await poolEntry(page, url)).toBeUndefined()
    await expectNothingEscaped(page, appUrl, path, path, since)

    // A direct loopback Viewer still loads and talks both ways.
    rt.writeViewerEndpoint()
    await connectedTo(page, rt.viewer.url)
    expect(await page.evaluate(() => globalThis.__OS_OPTICS_WORKBENCH__!.selectNode('boundary/probe'))).toBe(true)
    await expect(page.locator('[data-os-optics-selection]')).toContainText('boundary/probe')
  })

  test(`frame navigation: a redirect to ${TARGET_LABEL[target]} served only to the iframe is blocked before it is requested`, async ({ page }) => {
    await openWorkbench(page, rt)
    const appUrl = page.url()
    const since = Date.now()
    const path = `/frame-${target}`
    const to = targetUrl(target, path)
    const url = `${rt.viewer.origin}/redirect?when=navigate&to=${enc(to)}`
    rt.writeViewerEndpoint({ url })
    await expect.poll(() => refusal(page)).toMatchObject({ state: 'refused', reason: 'navigation-blocked' })
    expect((await refusal(page)).detail).toContain(new URL(to).origin)
    // The probe saw the Viewer page, so the frame was created; its navigation got the 302.
    expect(reportsOf('redirect-skipped', since).some(r => r.secFetchDest === 'empty')).toBe(true)
    expect(reportsOf('redirect-served', since).filter(r => r.secFetchDest === 'iframe')).toHaveLength(1)
    await expect(viewerFrame(page)).toHaveCount(0)
    const entry = await poolEntry(page, url)
    expect(entry).toMatchObject({ state: 'disconnected', blocked: 'navigation-blocked' })
    await page.waitForTimeout(3000) // no reload loop: the blocked entry is not retried for this descriptor
    expect(await poolEntry(page, url)).toMatchObject({ frameKey: entry!.frameKey, blocked: 'navigation-blocked' })
    expect(reportsOf('redirect-served', since).filter(r => r.secFetchDest === 'iframe')).toHaveLength(1)
    expect((await refusal(page)).reason).toBe('navigation-blocked')
    await expectNothingEscaped(page, appUrl, path, path, since)

    rt.writeViewerEndpoint()
    await connectedTo(page, rt.viewer.url)
  })
}

const SELF_NAVIGATIONS = [
  { via: 'location', target: 'loopback' },
  { via: 'meta', target: 'loopback' },
  { via: 'anchor', target: 'external' },
  { via: 'location', target: 'external' },
  { via: 'location', target: 'localhost' },
  { via: 'location', target: 'ipv6' },
  { via: 'location', target: 'data' },
] as const

for (const { via, target } of SELF_NAVIGATIONS) {
  test(`frame navigation: a Viewer navigating itself (${via}) to ${target === 'data' ? 'a data: URL' : TARGET_LABEL[target]} is blocked before it is requested`, async ({ page }) => {
    await openWorkbench(page, rt)
    const appUrl = page.url()
    const since = Date.now()
    const path = `/self-${via}-${target}`
    const to = target === 'data' ? `data:text/html,<p id="escaped">${path}</p>` : targetUrl(target, path)
    const url = `${rt.viewer.url}?probe=navigate&via=${via}&to=${enc(to)}`
    rt.writeViewerEndpoint({ url })
    // The Viewer loads, announces itself, then tries to leave.
    await expect.poll(() => reportsOf('navigate-attempt', since).filter(r => r.via === via && r.to === to).length).toBe(1)
    await expect.poll(() => refusal(page)).toMatchObject({ state: 'refused', reason: 'navigation-blocked' })
    expect((await refusal(page)).detail).toContain(target === 'data' ? 'a non-network URL' : new URL(to).origin)
    await expect(viewerFrame(page)).toHaveCount(0)
    const entry = await poolEntry(page, url)
    expect(entry).toMatchObject({ state: 'disconnected', blocked: 'navigation-blocked' })
    await page.waitForTimeout(3000)
    expect(await poolEntry(page, url)).toMatchObject({ frameKey: entry!.frameKey })
    expect(reportsOf('loaded', since).filter(r => String(r.href) === url)).toHaveLength(1)
    await expectNothingEscaped(page, appUrl, path, path, since)

    rt.writeViewerEndpoint()
    await connectedTo(page, rt.viewer.url)
  })
}

test('a same-origin redirect stays inside the boundary; a direct Viewer reconnects after a same-port and a new-port restart', async ({ page }) => {
  await openWorkbench(page, rt)
  const since = Date.now()
  // The boundary is the origin (scheme, host, port): a redirect within it is followed by probe and frame.
  const url = `${rt.viewer.origin}/redirect?when=always&to=${enc(`${rt.viewer.url}?via=same-origin-redirect`)}`
  rt.writeViewerEndpoint({ url })
  await connectedTo(page, url)
  expect(reportsOf('redirect-served', since).some(r => r.secFetchDest === 'iframe')).toBe(true)
  expect(new URL((await viewerDocument(page)).url()).search).toBe('?via=same-origin-redirect')

  // Direct endpoint, stopped and restarted on the same port (same instance): disconnected, then reconnected by a
  // fresh proof from the kept document, without a reload.
  rt.writeViewerEndpoint()
  await connectedTo(page, rt.viewer.url)
  const { port } = rt.viewer
  const frameKey = (await workbenchProbe(page)).viewer!.frameKey
  await rt.viewer.stop()
  await expect.poll(() => refusal(page)).toMatchObject({ state: 'disconnected' })
  await rt.restartViewer({ port, sameInstance: true })
  await expect.poll(() => refusal(page), { timeout: 20_000 }).toMatchObject({ state: 'connected' })
  expect((await workbenchProbe(page)).viewer!.frameKey).toBe(frameKey)
  expect(await page.evaluate(() => globalThis.__OS_OPTICS_WORKBENCH__!.selectNode('boundary/reconnected'))).toBe(true)
  await expect(page.locator('[data-os-optics-selection]')).toContainText('boundary/reconnected')

  // Restarted on a new OS-assigned port: the new descriptor is followed, and the boundary is re-pinned to it.
  const oldOrigin = rt.viewer.origin
  await rt.restartViewer()
  rt.writeViewerEndpoint()
  expect(rt.viewer.origin).toMatch(/^http:\/\/127\.0\.0\.1:[0-9]+$/)
  expect(rt.viewer.origin).not.toBe(oldOrigin)
  await connectedTo(page, rt.viewer.url)
  expect(await poolEntry(page, rt.viewer.url)).toMatchObject({ state: 'connected' })
  expect(new URL((await viewerDocument(page)).url()).origin).toBe(rt.viewer.origin)
  const boundaryPolicy = await page.locator('[data-os-optics-viewer-frame]').evaluate(el =>
    /<meta http-equiv="Content-Security-Policy" content="([^"]*)">/.exec((el as HTMLIFrameElement).srcdoc)?.[1] ?? '')
  expect(boundaryPolicy).toContain(`frame-src ${rt.viewer.origin};`)
  expect(boundaryPolicy).not.toContain(oldOrigin)
  expect(await page.evaluate(() => globalThis.__OS_OPTICS_WORKBENCH__!.selectNode('boundary/new-port'))).toBe(true)
  await expect(page.locator('[data-os-optics-selection]')).toContainText('boundary/new-port')
  expect(reportsOf('cookie-received', since)).toEqual([])
  // Only the detector controls (fetched by the page itself) ever reached a trap.
  expect(trapHits.filter(h => !h.path.startsWith('/control-') && !h.path.startsWith('/endpoint-'))).toEqual([])
})
