/**
 * Destination boundary of the embedded Viewer, in the pinned `dsh web` on
 * Playwright Chromium.
 *
 * - Liveness probe: a descriptor URL that redirects out of its origin is
 *   refused as `redirect`; the redirect is never followed.
 * - Frame navigation: a server redirect served only to the iframe navigation
 *   (the probe sees a normal page), and navigations the Viewer starts itself
 *   (location, meta refresh, link), are blocked by the boundary document's
 *   `frame-src` before any request, and shown as refused `navigation-blocked`
 *   without a reload loop.
 * - No popup, no credentials, nothing requested from the hostile destinations.
 *   A loopback trap server records every request it gets. The "external" host
 *   name is mapped to that trap by Chromium's host resolver rules, so even a
 *   followed redirect hop to it stays local (and is recorded) and no DNS query
 *   leaves the machine. Every direct non-loopback request from the browser
 *   context is also intercepted and aborted. Each detector is checked with a
 *   control.
 * - Direct loopback Viewers still load, talk both ways and reconnect.
 */
import { expect, test, type Page } from '@playwright/test'
import { createServer, type Server } from 'node:http'
import { join } from 'node:path'
import { openWorkbench, startRuntime, viewerDocument, workbenchProbe, type Runtime, type ViewerHandle, type ViewerReport } from './support.ts'
// @ts-expect-error -- plain ESM fixture without declarations
import { startViewerStub } from '../fixtures/viewer-stub/server.mjs'

let rt: Runtime
let trap: Server
let trapOrigin = ''
const trapHits: { method: string; host: string; path: string; cookie: boolean; dest: string | null }[] = []
/** Direct non-loopback requests the browser context attempted (all intercepted and aborted). */
const external: string[] = []
const EXTERNAL_HOST = 'hostile.os-optics.invalid'
/** `http://hostile.os-optics.invalid:<trap port>`: resolved to the loopback trap, never to the network. */
let EXTERNAL = ''
const LOOPBACK = /^(127\.0\.0\.1|localhost|\[::1\])$/
/**
 * An IPv6-only Viewer, framed at its `localhost` alias. Nothing listens on 127.0.0.1 at its port: while
 * something does, the workbench does not load the alias at all (viewer.spec.ts), so a navigation toward
 * 127.0.0.1 on that port is proven blocked by the browser's own violation report naming it.
 */
let v6: ViewerHandle

test.use({ launchOptions: { args: [`--host-resolver-rules=MAP ${EXTERNAL_HOST} 127.0.0.1`] } })
test.describe.configure({ mode: 'serial' })
test.beforeAll(async () => {
  rt = await startRuntime('boundary')
  trap = createServer((req, res) => {
    trapHits.push({ method: req.method ?? '', host: req.headers.host ?? '', path: req.url ?? '', cookie: typeof req.headers.cookie === 'string', dest: (req.headers['sec-fetch-dest'] as string | undefined) ?? null })
    res.writeHead(200, { 'content-type': 'text/html', 'access-control-allow-origin': '*' })
    res.end('<p>trap</p>')
  })
  await new Promise<void>(resolve => trap.listen(0, '127.0.0.1', resolve))
  const trapPort = (trap.address() as { port: number }).port
  trapOrigin = `http://127.0.0.1:${trapPort}`
  EXTERNAL = `http://${EXTERNAL_HOST}:${trapPort}`
  v6 = await startViewerStub({ host: '::1', reportFile: join(rt.logsDir, 'viewer-reports-boundary-v6.jsonl') })
})
test.afterAll(async () => {
  await rt?.stop()
  await v6?.stop()
  await new Promise(resolve => trap?.close(resolve))
})
test.beforeEach(async ({ context }) => {
  await context.route(url => !LOOPBACK.test(url.hostname), async (route) => {
    external.push(route.request().url())
    await route.abort('blockedbyclient')
  })
})

const enc = encodeURIComponent
const viewerFrame = (page: Page) => page.locator('[data-os-optics-viewer-frame]')
const reportsOf = (kind: string, since = 0): ViewerReport[] =>
  rt.viewer.reports().filter(r => r.kind === kind && Date.parse(String(r.time)) >= since)
/** Requests that reached the trap for `path`, under either host name. */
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

/** Everything a blocked destination must not have caused; `reports` reads the Viewer under test (default: the runtime's). */
async function expectNothingEscaped(page: Page, appUrl: string, trapPath: string, externalPath: string, since: number, reports = reportsOf): Promise<void> {
  expect(hitsTo(trapPath)).toEqual([])
  expect(externalTo(externalPath)).toEqual([])
  expect(page.context().pages()).toHaveLength(1)
  expect(page.url()).toBe(appUrl)
  expect(reports('escaped', since)).toEqual([])
  expect(reports('cookie-received', since)).toEqual([])
}

test('detector controls: the trap records requests, direct external requests are intercepted, external redirect hops reach the trap', async ({ page }) => {
  await openWorkbench(page, rt)
  await page.evaluate(async ([trapUrl, extUrl, hopUrl]) => {
    await fetch(trapUrl!, { mode: 'no-cors' }).catch(() => {})
    await fetch(extUrl!, { mode: 'no-cors' }).catch(() => {})
    await fetch(hopUrl!, { mode: 'no-cors' }).catch(() => {})
  }, [`${trapOrigin}/control-direct`, `${EXTERNAL}/control-external`, `${rt.viewer.origin}/redirect?when=always&to=${enc(`${EXTERNAL}/control-hop`)}`])
  await expect.poll(() => hitsTo('/control-direct').map(h => h.host)).toEqual([new URL(trapOrigin).host])
  await expect.poll(() => externalTo('/control-external').length).toBe(1)
  expect(hitsTo('/control-external')).toEqual([])
  // Request interception does not see redirect hops; the resolver mapping does.
  await expect.poll(() => hitsTo('/control-hop').map(h => h.host)).toEqual([new URL(EXTERNAL).host])
})

for (const target of ['loopback', 'external'] as const) {
  test(`liveness probe: a Viewer URL redirecting to another ${target} origin is refused and the target is never requested`, async ({ page }) => {
    await openWorkbench(page, rt)
    const appUrl = page.url()
    const since = Date.now()
    const path = `/probe-${target}`
    const to = target === 'loopback' ? `${trapOrigin}${path}` : `${EXTERNAL}${path}`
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

  test(`frame navigation: a redirect to another ${target} origin served only to the iframe is blocked before it is requested`, async ({ page }) => {
    await openWorkbench(page, rt)
    const appUrl = page.url()
    const since = Date.now()
    const path = `/frame-${target}`
    const to = target === 'loopback' ? `${trapOrigin}${path}` : `${EXTERNAL}${path}`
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
  { via: 'location', target: 'data' },
] as const

for (const { via, target } of SELF_NAVIGATIONS) {
  test(`frame navigation: a Viewer navigating itself (${via}) to ${target === 'data' ? 'a data: URL' : `another ${target} origin`} is blocked before it is requested`, async ({ page }) => {
    await openWorkbench(page, rt)
    const appUrl = page.url()
    const since = Date.now()
    const path = `/self-${via}-${target}`
    const to = target === 'loopback' ? `${trapOrigin}${path}` : target === 'external' ? `${EXTERNAL}${path}` : `data:text/html,<p id="escaped">${path}</p>`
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

test('a same-origin redirect stays inside the boundary; a direct Viewer reconnects after a restart', async ({ page }) => {
  await openWorkbench(page, rt)
  const since = Date.now()
  // The boundary is the origin (scheme, host, port): a redirect within it is followed by probe and frame.
  const url = `${rt.viewer.origin}/redirect?when=always&to=${enc(`${rt.viewer.url}?via=same-origin-redirect`)}`
  rt.writeViewerEndpoint({ url })
  await connectedTo(page, url)
  expect(reportsOf('redirect-served', since).some(r => r.secFetchDest === 'iframe')).toBe(true)
  expect(new URL((await viewerDocument(page)).url()).search).toBe('?via=same-origin-redirect')

  // Direct endpoint, stopped and restarted on the same port: disconnected, then reconnected by a reload.
  rt.writeViewerEndpoint()
  await connectedTo(page, rt.viewer.url)
  const { port } = rt.viewer
  const frameKey = (await workbenchProbe(page)).viewer!.frameKey
  await rt.viewer.stop()
  await expect.poll(() => refusal(page)).toMatchObject({ state: 'disconnected' })
  await rt.restartViewer({ port, sameInstance: true })
  await expect.poll(() => refusal(page), { timeout: 20_000 }).toMatchObject({ state: 'connected' })
  expect((await workbenchProbe(page)).viewer!.frameKey).toBeGreaterThan(frameKey)
  expect(await page.evaluate(() => globalThis.__OS_OPTICS_WORKBENCH__!.selectNode('boundary/reconnected'))).toBe(true)
  await expect(page.locator('[data-os-optics-selection]')).toContainText('boundary/reconnected')
  expect(reportsOf('cookie-received', since)).toEqual([])
  expect(trapHits.filter(h => !h.path.startsWith('/control-'))).toEqual([])
})

// ---- The same boundary for an IPv6-only Viewer, framed and probed at http://localhost:<port> ----

const v6ReportsOf = (kind: string, since = 0): ViewerReport[] =>
  v6.reports().filter(r => r.kind === kind && Date.parse(String(r.time)) >= since)
const writeV6 = (path: string) => rt.writeViewerEndpoint({ url: `${v6.origin}${path}`, instance_id: v6.instanceId, started_at: new Date().toISOString() })

test('IPv6 Viewer: the liveness probe refuses a redirect out of the alias origin without following it', async ({ page }) => {
  await openWorkbench(page, rt)
  const appUrl = page.url()
  const since = Date.now()
  const path = '/v6-probe'
  const url = `${v6.origin}/redirect?when=always&to=${enc(`${trapOrigin}${path}`)}`
  writeV6(`/redirect?when=always&to=${enc(`${trapOrigin}${path}`)}`)
  await expect.poll(() => refusal(page)).toMatchObject({ state: 'refused', reason: 'redirect' })
  expect((await refusal(page)).detail).toContain(`http://localhost:${v6.port}`)
  await expect(viewerFrame(page)).toHaveCount(0)
  expect(await poolEntry(page, url)).toBeUndefined()
  // The probe reached the IPv6 listener through the alias, and got the 302.
  const served = v6ReportsOf('redirect-served', since)
  expect(served.length).toBeGreaterThan(0)
  expect(served.every(r => r.secFetchDest === 'empty' && r.serverSocket === '::1')).toBe(true)
  expect(v6.requests().filter(r => Date.parse(r.time) >= since).every(r => r.host === `localhost:${v6.port}`)).toBe(true)
  await page.waitForTimeout(2500)
  await expectNothingEscaped(page, appUrl, path, path, since, v6ReportsOf)
  rt.writeViewerEndpoint()
  await connectedTo(page, rt.viewer.url)
})

const V6_FRAME_TARGETS = [
  { name: 'another loopback port', to: () => `${trapOrigin}/v6-frame-trap`, hits: () => hitsTo('/v6-frame-trap') },
  // Nothing listens there (see above); the browser's violation report names it (checked below).
  { name: '127.0.0.1 on the same port', to: () => `http://127.0.0.1:${v6.port}/v6-frame-v4`, hits: () => [] },
  { name: 'the IPv6 literal on the same port', to: () => `${v6.origin}/v6-frame-literal`, hits: () => v6.requests().filter(r => r.path.startsWith('/v6-frame-literal')) },
  { name: 'an external host', to: () => `${EXTERNAL}/v6-frame-ext`, hits: () => [...hitsTo('/v6-frame-ext'), ...externalTo('/v6-frame-ext')] },
] as const

for (const target of V6_FRAME_TARGETS) {
  test(`IPv6 Viewer: a redirect to ${target.name} served only to the iframe is blocked before it is requested`, async ({ page }) => {
    await openWorkbench(page, rt)
    const appUrl = page.url()
    const since = Date.now()
    const to = target.to()
    const url = `${v6.origin}/redirect?when=navigate&to=${enc(to)}`
    writeV6(`/redirect?when=navigate&to=${enc(to)}`)
    await expect.poll(() => refusal(page)).toMatchObject({ state: 'refused', reason: 'navigation-blocked' })
    expect(v6ReportsOf('redirect-skipped', since).some(r => r.secFetchDest === 'empty')).toBe(true)
    expect(v6ReportsOf('redirect-served', since).filter(r => r.secFetchDest === 'iframe' && r.serverSocket === '::1')).toHaveLength(1)
    await expect(viewerFrame(page)).toHaveCount(0)
    const entry = await poolEntry(page, url)
    expect(entry).toMatchObject({ state: 'disconnected', blocked: 'navigation-blocked' })
    await page.waitForTimeout(3000)
    expect(await poolEntry(page, url)).toMatchObject({ frameKey: entry!.frameKey })
    expect(target.hits()).toEqual([])
    // The browser's own report names the destination it blocked.
    expect((await refusal(page)).detail).toContain(new URL(to).host)
    expect(page.context().pages()).toHaveLength(1)
    expect(page.url()).toBe(appUrl)
    expect(v6ReportsOf('escaped', since)).toEqual([])
    expect(v6ReportsOf('cookie-received', since)).toEqual([])
    rt.writeViewerEndpoint()
    await connectedTo(page, rt.viewer.url)
  })
}

test('IPv6 Viewer: navigating itself to 127.0.0.1 on the same port or another origin is blocked; a direct IPv6 Viewer connects', async ({ page }) => {
  await openWorkbench(page, rt)
  const appUrl = page.url()
  for (const [label, to] of [['v4-same-port', `http://127.0.0.1:${v6.port}/v6-self-v4`], ['external', `${EXTERNAL}/v6-self-ext`]] as const) {
    const since = Date.now()
    const path = `/?probe=navigate&via=location&to=${enc(to)}&case=${label}`
    writeV6(path)
    await expect.poll(() => v6ReportsOf('navigate-attempt', since).filter(r => r.to === to).length).toBe(1)
    await expect.poll(() => refusal(page)).toMatchObject({ state: 'refused', reason: 'navigation-blocked' })
    expect((await refusal(page)).detail).toContain(new URL(to).host)
    const url = `${v6.origin}${path}`
    const entry = await poolEntry(page, url)
    expect(entry).toMatchObject({ state: 'disconnected', blocked: 'navigation-blocked' })
    await page.waitForTimeout(2000)
    // Not reloaded: one document loaded for this descriptor, and the entry kept its generation.
    expect(await poolEntry(page, url)).toMatchObject({ frameKey: entry!.frameKey })
    expect(v6ReportsOf('loaded', since).filter(r => String(r.href).includes(`case=${label}`))).toHaveLength(1)
    expect([...hitsTo('/v6-self-ext'), ...externalTo('/v6-self-ext')]).toEqual([])
    expect(v6ReportsOf('escaped', since)).toEqual([])
    expect(v6ReportsOf('cookie-received', since)).toEqual([])
    expect(page.context().pages()).toHaveLength(1)
    expect(page.url()).toBe(appUrl)
  }
  // The plain IPv6 Viewer: connected at the alias, served over ::1, and it answers a selection.
  const since = Date.now()
  writeV6('/')
  await connectedTo(page, `${v6.origin}/`)
  expect(new URL((await viewerDocument(page)).url()).origin).toBe(`http://localhost:${v6.port}`)
  expect(v6.requests().filter(r => r.path === '/' && r.dest === 'iframe' && Date.parse(r.time) >= since).every(r => r.socket === '::1')).toBe(true)
  expect(await page.evaluate(() => globalThis.__OS_OPTICS_WORKBENCH__!.selectNode('boundary/v6'))).toBe(true)
  await expect(page.locator('[data-os-optics-selection]')).toContainText('boundary/v6')
  rt.writeViewerEndpoint()
  await connectedTo(page, rt.viewer.url)
})
