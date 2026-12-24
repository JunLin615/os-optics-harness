/**
 * A project the user adds (contract C10, and the New session rule of the Start view), against the real pinned runtime
 * through the host's own controls:
 *
 * 1. With the Start view covering the workbench, the sidebar's New session of a second, user-created workspace (a new
 *    folder: no endpoint, no Viewer, no prompt) lands in that conversation in Command Center; the Start view is gone.
 *    With the launcher's project Viewers the pane speaks about that project and never offers the way back to the OS
 *    Optics workspace (without them, a plain runtime, it keeps its plain sentences).
 * 2. With the OS Optics launcher's project Viewers and the real Kit (OSO_AGENT_REPO and OS_OPTICS_KIT_VENV, see
 *    test/support/project-viewers.ts): that project gets its own Kit Viewer by itself; the workbench verifies and shows
 *    it (the Kit's Live page, scoped to this conversation), not the other workspace's: it waits honestly, then shows
 *    the conversation's own run once its agent runs one (`os-optics-kit live run ... --session`), whose figure studio
 *    saves its image and layout as workbench downloads, and is still open after a visit to Plugins. Chat Only gives it
 *    back (the process stops, its descriptor goes); Command Center brings a new one; the first workspace still shows
 *    its own.
 * 3. A folder the launcher does not serve (one of OS Optics' own folders) is explained in that project, with what to
 *    do; no Viewer is started for it and the pane never sends the user back to the OS Optics workspace.
 *    A project whose Viewer could not run offers Try again, and gets its Viewer once the cause is gone.
 * 4. First-run onboarding stays: the Start view a first start shows by itself (no model yet) is kept by New session.
 *
 * Screenshots go to OS_OPTICS_PROJECT_EVIDENCE when set, else to the test's output folder.
 */
import { test, expect, type Page } from '@playwright/test'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { leaveSidebar, openWorkbench, startRuntime, type Runtime } from './support.ts'
import { en as wbEn } from '../../src/client/locales.ts'
import { alive, kitLiveRun, projectViewersUnavailable, startProjectViewers, type ProjectViewersService } from '../support/project-viewers.ts'

interface Project { readonly name: string; readonly path: string; readonly workspaceId: string }

const workbench = (page: Page) => page.locator('[data-os-optics-workbench]')
const pane = (page: Page) => page.locator('.osw-viewer')
const start = (page: Page) => page.locator('[data-os-optics-start]')

async function addProject(rt: Runtime, name: string): Promise<Project> {
  const path = join(rt.root, 'projects', name)
  mkdirSync(path, { recursive: true })
  const created = await rt.api('workspace', 'create', { path })
  return { name, path: created.workspace.path, workspaceId: created.workspace.workspaceId }
}

/** The sidebar's "New session in <name>". */
async function newSessionIn(page: Page, ws: { name: string; workspaceId: string }): Promise<void> {
  const row = page.locator(`[data-row-key="workspace:${ws.workspaceId}"]`)
  await expect(row).toBeVisible({ timeout: 20_000 })
  if (await row.getAttribute('aria-expanded') === 'false') await row.click()
  await row.hover()
  await page.locator(`button[aria-label="New session in ${ws.name}"]`).click()
  await leaveSidebar(page)
}

function shot(name: string, fallback: string): string {
  const dir = process.env.OS_OPTICS_PROJECT_EVIDENCE ?? fallback
  mkdirSync(dir, { recursive: true })
  return join(dir, `${name}.png`)
}

test.describe('a project the user adds', () => {
  test.describe.configure({ mode: 'serial' })
  test.setTimeout(240_000)
  let rt: Runtime
  let service: ProjectViewersService | undefined
  let orbit: Project
  let page: Page
  let scratch: string
  let data: string
  const pids: number[] = []
  const withViewers = projectViewersUnavailable() === undefined

  test.beforeAll(async ({ browser }) => {
    const base = process.env.OS_OPTICS_WB_RUNTIME_DIR ?? process.env.TMPDIR ?? '/tmp'
    mkdirSync(base, { recursive: true })
    scratch = mkdtempSync(join(base, 'vp-'))
    data = join(scratch, 'data')
    mkdirSync(data)
    rt = await startRuntime('viewer-project', { env: { OS_OPTICS_DATA_DIR: data } })
    if (withViewers) service = await startProjectViewers(data, rt.origin, join(scratch, 'launcher'), rt.workspace)
    page = await (await browser.newContext({ locale: 'en-US', colorScheme: 'light', viewport: { width: 1400, height: 860 } })).newPage()
  })
  test.afterAll(async () => {
    await page?.context().close()
    await service?.stop()
    for (const pid of pids) expect(alive(pid), `Viewer process ${pid} is gone after the launcher stopped`).toBe(false)
    await rt?.stop()
  })

  test('New session in a user-created workspace leaves the Start view for that conversation, in its own Viewer pane', async ({}, info) => {
    const first = await openWorkbench(page, rt)
    // The user adds a new folder as a workspace while the app runs (no endpoint, no Viewer, nothing in it).
    orbit = await addProject(rt, 'orbit')
    await page.locator('[data-os-optics-start-toggle]').click()
    await expect(start(page)).toBeVisible()
    await newSessionIn(page, orbit)
    await expect(start(page)).toHaveCount(0)
    await expect(workbench(page)).toBeVisible()
    await expect(workbench(page)).not.toHaveAttribute('data-session-id', first)
    await expect(page.locator('[data-os-optics-context]')).toHaveAttribute('title', `${wbEn['header.workspace']}: ${orbit.path}`)
    await expect(workbench(page)).toHaveAttribute('data-os-optics-view', 'presentation')
    if (!withViewers) {
      // No launcher serves project Viewers here (a plain runtime, no OS Optics workspace in its data folder): the pane
      // keeps its plain sentence.
      await expect(pane(page)).toHaveAttribute('data-os-optics-project-viewer', 'none:')
      await expect(page.locator('[data-os-optics-viewer-text]')).toHaveText(wbEn['viewer.no-endpoint'])
    } else {
      // Starting, then running (the next test): the launcher took the project up. Never "Back to OS Optics workspace"
      // for a project the launcher serves: its own Viewer, or why not.
      await expect(pane(page)).toHaveAttribute('data-os-optics-project-viewer', /^running:(requested|starting|running)$/, { timeout: 15_000 })
      await expect(page.locator('[data-os-optics-viewer-home]')).toHaveCount(0)
    }
    await page.screenshot({ path: shot('project-new-session', info.outputDir) })
  })

  test('the project gets its own real Kit Viewer; Chat Only gives it back; the first workspace keeps its own', async ({}, info) => {
    test.skip(!withViewers, projectViewersUnavailable() ?? '')
    const descriptor = join(orbit.path, '.os-optics', 'run', 'viewer.json')
    await expect(pane(page)).toHaveAttribute('data-os-optics-project-viewer', 'running:running', { timeout: 120_000 })
    await expect(pane(page)).toHaveAttribute('data-os-optics-viewer-state', 'connected', { timeout: 60_000 })
    await expect(pane(page)).toHaveAttribute('data-os-optics-viewer-authenticated', 'true')
    await expect(page.locator('[data-os-optics-viewer-home]')).toHaveCount(0)
    const doc = JSON.parse(readFileSync(descriptor, 'utf8')) as { origin: string; pid: number; instance_id: string; tree_root: string }
    pids.push(doc.pid)
    expect(doc.tree_root).toBe(orbit.path)
    await expect(pane(page)).toHaveAttribute('data-os-optics-viewer-origin', doc.origin) // this project's, not the stub's
    expect(doc.origin).not.toBe(rt.viewer.origin)
    const view = await page.evaluate(() => (globalThis as any).__OS_OPTICS_WORKBENCH__.viewer())
    expect(view.endpoint.url).toBe(`${doc.origin}/`)
    expect(view.page).toBe('live') // the Kit's Live page, scoped to this conversation by the workbench
    // The Kit's own page, inside the shown pool entry's boundary frame.
    const kit = page.locator(`[data-os-optics-pool-entry="${doc.origin}/"] iframe`).contentFrame().locator('iframe').contentFrame()
    await expect(kit.locator('#live-app')).toHaveAttribute('data-scope', 'waiting', { timeout: 30_000 }) // honest: nothing yet
    await page.screenshot({ path: shot('project-viewer-connected', info.outputDir) })

    // The conversation's agent runs a design in the project, as the Kit skill tells it to: it shows up by itself.
    const session = await workbench(page).getAttribute('data-session-id')
    mkdirSync(join(orbit.path, 'design'))
    copyFileSync(join(orbit.path, '.os-optics', 'run', 'viewer-home.json'), join(orbit.path, 'design', 'project.json'))
    await kitLiveRun(orbit.path, join('design', 'project.json'), join('runs', 'first'), session!, join(scratch, 'agent'))
    await expect(kit.locator('#live-app')).toHaveAttribute('data-scope', 'own', { timeout: 60_000 })
    await page.screenshot({ path: shot('project-viewer-activity', info.outputDir) })

    // Its figure studio (a frame inside the Kit's page) saves through the workbench, the only way out of the sandbox.
    await expect(kit.locator('#open-figure')).toBeEnabled({ timeout: 30_000 })
    await kit.locator('#open-figure').click()
    const studio = kit.locator('iframe[src*="figure.html"]').contentFrame()
    await expect(studio.locator('#save-png')).toBeEnabled({ timeout: 30_000 })
    await page.screenshot({ path: shot('project-viewer-figure', info.outputDir) })
    const figure = page.waitForEvent('download')
    await studio.locator('#save-png').click()
    expect((await figure).suggestedFilename()).toMatch(/\.png$/)
    expect(readFileSync(await (await figure).path()).subarray(0, 8)).toEqual(Buffer.from('89504e470d0a1a0a', 'hex'))
    await page.waitForTimeout(1100) // one save a second
    const layout = page.waitForEvent('download')
    await studio.locator('#save-layout').click()
    expect((await layout).suggestedFilename()).toMatch(/\.layout\.json$/)
    expect(typeof JSON.parse(readFileSync(await (await layout).path(), 'utf8'))).toBe('object')
    expect((await page.evaluate(() => (globalThis as any).__OS_OPTICS_WORKBENCH__.viewer())).rejected).toEqual({})
    expect(page.context().pages(), 'no new window').toHaveLength(1)

    // A global page and back: the same document, with its open studio and what was typed there.
    await studio.locator('#label').evaluate((el) => { (el as HTMLInputElement).value = 'my own label' })
    await page.getByRole('button', { name: 'Plugins', exact: true }).click()
    await expect(page.locator('[data-global-panel]')).toBeVisible()
    await expect(workbench(page)).toHaveCount(0)
    await page.locator(`[data-row-key="session:${session}"]`).click()
    await leaveSidebar(page)
    await expect(pane(page)).toHaveAttribute('data-os-optics-viewer-state', 'connected')
    await expect(studio.locator('#label')).toHaveValue('my own label')
    await studio.locator('body').press('Escape')

    // Chat Only: this window's lease is given back at once, and the launcher stops the Viewer.
    await page.locator('[data-os-optics-view-button="chat"]').click()
    await expect.poll(() => existsSync(descriptor) || alive(doc.pid), { timeout: 20_000 }).toBe(false)

    // Command Center again: a new Viewer for the same project.
    await page.locator('[data-os-optics-view-button="presentation"]').click()
    await expect(pane(page)).toHaveAttribute('data-os-optics-viewer-state', 'connected', { timeout: 120_000 })
    const again = JSON.parse(readFileSync(descriptor, 'utf8')) as { pid: number; instance_id: string }
    pids.push(again.pid)
    expect(again.instance_id).not.toBe(doc.instance_id)

    // Back to the first workspace: its own Viewer (the stub), not the project's.
    await newSessionIn(page, { name: 'workspace', workspaceId: rt.registration.workspace.workspaceId })
    await expect(page.locator('[data-os-optics-context]')).toHaveAttribute('title', `${wbEn['header.workspace']}: ${rt.workspace}`)
    await expect(pane(page)).toHaveAttribute('data-os-optics-viewer-origin', rt.viewer.origin, { timeout: 30_000 })
    await expect(pane(page)).toHaveAttribute('data-os-optics-viewer-state', 'connected')
  })

  test('a folder of OS Optics itself gets the reason in place, and no Viewer', async ({}, info) => {
    test.skip(!withViewers, projectViewersUnavailable() ?? '')
    const path = join(data, 'oso', 'notes')
    mkdirSync(path, { recursive: true })
    const created = await rt.api('workspace', 'create', { path })
    const own = { name: 'notes', path: created.workspace.path as string, workspaceId: created.workspace.workspaceId as string }
    await newSessionIn(page, own)
    await expect(page.locator('[data-os-optics-context]')).toHaveAttribute('title', `${wbEn['header.workspace']}: ${own.path}`)
    await expect(pane(page)).toHaveAttribute('data-os-optics-project-viewer', 'running:refused', { timeout: 30_000 })
    await expect(page.locator('[data-os-optics-viewer-text]')).toHaveText(wbEn['project.private'])
    await expect(page.locator('[data-os-optics-viewer-home]')).toHaveCount(0)
    expect(existsSync(join(own.path, '.os-optics')), 'nothing was started or written there').toBe(false)
    await page.screenshot({ path: shot('project-refused-private', info.outputDir) })
  })

  test('a project whose Viewer could not run gets it with Try again, once the cause is gone', async ({}, info) => {
    test.skip(!withViewers || process.platform === 'win32', projectViewersUnavailable() ?? 'POSIX folder permissions')
    const shared = join(rt.root, 'shared')
    mkdirSync(join(shared, 'bench'), { recursive: true })
    chmodSync(shared, 0o777) // others can change it: the Kit refuses to keep a private address below it
    const created = await rt.api('workspace', 'create', { path: join(shared, 'bench') })
    await newSessionIn(page, { name: 'bench', workspaceId: created.workspace.workspaceId as string })
    const retry = page.locator('[data-os-optics-project-retry]')
    await expect(page.locator('[data-os-optics-viewer-text]')).toHaveText(wbEn['project.unprotected'], { timeout: 60_000 })
    await expect(retry).toHaveText(wbEn['project.retry'])
    await page.locator('.osw-overlay-details summary').click()
    await expect(page.locator('[data-os-optics-project-reason]')).toBeVisible()
    await page.screenshot({ path: shot('project-retry', info.outputDir) })
    chmodSync(shared, 0o755)
    await retry.click()
    await expect(pane(page)).toHaveAttribute('data-os-optics-viewer-state', 'connected', { timeout: 60_000 })
    await expect(retry).toHaveCount(0)
    pids.push((JSON.parse(readFileSync(join(shared, 'bench', '.os-optics', 'run', 'viewer.json'), 'utf8')) as { pid: number }).pid)
  })
})

test.describe('first-run onboarding', () => {
  test.setTimeout(180_000)
  test('the Start view a first start shows by itself stays through New session', async ({ browser }) => {
    const rt = await startRuntime('viewer-project-first-run', { modelRoute: false })
    try {
      const project = await addProject(rt, 'atlas')
      const page = await (await browser.newContext({ locale: 'en-US', viewport: { width: 1400, height: 860 } })).newPage()
      await page.goto(rt.url)
      await expect(start(page)).toBeVisible({ timeout: 30_000 })
      await newSessionIn(page, project)
      await expect(page.locator('[data-os-optics-context]')).toHaveAttribute('title', `${wbEn['header.workspace']}: ${project.path}`, { timeout: 30_000 })
      await expect(start(page)).toBeVisible()
      await page.context().close()
    } finally {
      await rt.stop()
    }
  })
})
