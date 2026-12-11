/**
 * Multi-session focus. Covers:
 * - independently running tasks in different workspaces, and on two branches
 *   (worktrees) of one workspace, switched through the host's own session
 *   controls;
 * - the workbench and its Viewer pool following the focused Session;
 * - drafts surviving focus and layout changes, and cached Viewers returning
 *   as the same iframe;
 * - eviction at the pool cap;
 * - independent focus and layout in two tabs.
 */
import { expect, test, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { openWorkbench, startRuntime, submitBrief, workbenchProbe, type Runtime, type TraceRecord, type ViewerReport } from './support.ts'

interface WorkspaceHandle {
  readonly name: string
  readonly path: string
  readonly workspaceId: string
  readonly viewer: { readonly url: string; readonly origin: string; reports(): ViewerReport[] }
}
type MultiRuntime = Runtime & { addWorkspace(options: { name: string; path?: string; shareViewerWith?: WorkspaceHandle }): Promise<WorkspaceHandle> }

let rt: MultiRuntime
let primary: WorkspaceHandle
let alpha: WorkspaceHandle
let beta: WorkspaceHandle
let gamma: WorkspaceHandle
let repo: WorkspaceHandle
/** Sessions created by earlier tests, reused by later ones. */
const sessions: Record<string, string> = {}

test.describe.configure({ mode: 'serial' })
test.setTimeout(180_000)

test.beforeAll(async () => {
  rt = await startRuntime('multi-session') as MultiRuntime
  primary = { name: 'workspace', path: rt.workspace, workspaceId: rt.registration.workspace.workspaceId, viewer: rt.viewer }
  alpha = await rt.addWorkspace({ name: 'alpha' })
  beta = await rt.addWorkspace({ name: 'beta' })
  gamma = await rt.addWorkspace({ name: 'gamma' })
  // A git repository whose branches run as worktrees of one workspace (the
  // runtime's experimental forge bundle provides session worktrees).
  const repoPath = join(rt.root, 'workspaces', 'optics-repo')
  mkdirSync(repoPath, { recursive: true })
  const git = (...args: string[]): void => {
    execFileSync('git', ['-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'init.defaultBranch=main', ...args], { cwd: repoPath, stdio: 'ignore' })
  }
  git('init', '-q')
  writeFileSync(join(repoPath, 'README.md'), '# optics fixture repo\n')
  writeFileSync(join(repoPath, '.gitignore'), '.os-optics/\n.agents/\n')
  git('add', '-A')
  git('commit', '-q', '-m', 'fixture')
  repo = await rt.addWorkspace({ name: 'optics-repo', path: repoPath })
  const enabled = await rt.api('pluginManager', 'setBundleEnabled', undefined, { args: { name: '@deepseek-ai/dsh-experimental-forge-bundle', enabled: true } })
  expect(enabled.application).toBe('applied')
})
test.afterAll(async () => { await rt?.stop() })

// ---- helpers ----

async function promptViaApi(sessionId: string, text: string): Promise<void> {
  await rt.api('session', 'prompt', { requestId: randomUUID(), sessionId, mode: 'queue', content: [{ type: 'text', text }] })
  await rt.waitForTrace(sessionId, r => r.some(x => x.type === 'turn/end'), { timeoutMs: 60_000 })
}

/** A finished Session created through the API (setup only; focus always changes through the UI). */
async function finishedSession(ws: WorkspaceHandle, tag: string): Promise<string> {
  const { sessionId } = await rt.api('session', 'create', { workspaceId: ws.workspaceId })
  await promptViaApi(sessionId, `Survey the bench. [os-optics-mock-tag:${tag}]`)
  return sessionId
}

async function expandWorkspace(page: Page, ws: WorkspaceHandle): Promise<void> {
  const row = page.locator(`[data-row-key="workspace:${ws.workspaceId}"]`)
  await expect(row).toBeVisible()
  if (await row.getAttribute('aria-expanded') === 'false') await row.click()
  await expect(row).toHaveAttribute('aria-expanded', 'true')
}

/** Switch focus with the host's session row; the workbench must follow without being reopened by hand. */
async function focusSession(page: Page, ws: WorkspaceHandle, sessionId: string): Promise<void> {
  await expandWorkspace(page, ws)
  await page.locator(`[data-row-key="session:${sessionId}"]`).click()
  await expect(page.locator('[data-os-optics-workbench]')).toHaveAttribute('data-session-id', sessionId)
}

/** Start a new Session with the host's per-workspace control; returns its id. */
async function newSessionIn(page: Page, ws: WorkspaceHandle): Promise<string> {
  const before = await page.locator('[data-os-optics-workbench]').getAttribute('data-session-id')
  await expandWorkspace(page, ws)
  const button = page.locator(`button[aria-label="New session in ${ws.name}"]`)
  await page.locator(`[data-row-key="workspace:${ws.workspaceId}"]`).hover()
  await button.click()
  const workbench = page.locator('[data-os-optics-workbench]')
  await expect(workbench).not.toHaveAttribute('data-session-id', before ?? '')
  await expect(workbench).not.toHaveAttribute('data-session-id', '')
  return (await workbench.getAttribute('data-session-id'))!
}

async function expectVisibleViewer(page: Page, ws: WorkspaceHandle): Promise<void> {
  await expect(page.locator('[data-os-optics-viewer-frame]')).toHaveAttribute('src', ws.viewer.url)
  await expect(page.locator('[data-os-optics-viewer-state]')).toHaveAttribute('data-os-optics-viewer-state', 'connected', { timeout: 20_000 })
  await expect(page.locator('[data-composer-input]')).toHaveCount(1)
}

const frameOf = (page: Page, ws: WorkspaceHandle) => page.locator(`[data-os-optics-pool-entry="${ws.viewer.url}"] iframe`)
const markFrame = (page: Page, ws: WorkspaceHandle, mark: string) => frameOf(page, ws).evaluate((el, m) => { (el as unknown as { __osMark: string }).__osMark = m }, mark)
const frameMark = (page: Page, ws: WorkspaceHandle) => frameOf(page, ws).evaluate(el => (el as unknown as { __osMark?: string }).__osMark)
const loads = (ws: WorkspaceHandle) => ws.viewer.reports().filter(r => r.kind === 'loaded').length
const contexts = (ws: WorkspaceHandle) => ws.viewer.reports()
  .filter(r => r.kind === 'received' && (r.message as { type?: string }).type === 'os-optics.context')
  .map(r => r.message as { context_id: string; session_id: string; workspace_name?: string; branch?: string; working_directory?: string })
const composerText = (page: Page) => page.locator('[data-os-optics-chat] [data-composer-input]').evaluate(el => (el as HTMLTextAreaElement).value ?? (el as HTMLElement).innerText)
const turnTime = (trace: TraceRecord[], type: string) => Number((trace.find(r => r.type === type) as { time?: number } | undefined)?.time)

// ---- scenarios ----

test('overlapping tasks in two workspaces keep running unfocused while the workbench and Viewer follow focus', async ({ page }) => {
  await openWorkbench(page, rt)

  // Task A in workspace alpha, started from the workbench's composer.
  const a = await newSessionIn(page, alpha)
  await expectVisibleViewer(page, alpha)
  await markFrame(page, alpha, 'alpha-frame')
  const alphaLoads = loads(alpha)
  await submitBrief(page, 'Design the alpha relay. [os-optics-mock-delay:7000] [os-optics-mock-tag:alpha]')
  await rt.waitForTrace(a, r => r.some(x => x.type === 'turn/start'))

  // Task B in workspace beta while A is still running.
  const b = await newSessionIn(page, beta)
  await expectVisibleViewer(page, beta)
  await markFrame(page, beta, 'beta-frame')
  const betaLoads = loads(beta)
  await submitBrief(page, 'Design the beta expander. [os-optics-mock-delay:7000] [os-optics-mock-tag:beta]')
  const bStart = await rt.waitForTrace(b, r => r.some(x => x.type === 'turn/start'))
  expect(rt.sessionTrace(a).some(r => r.type === 'turn/end'), 'A is still running when B starts').toBe(false)
  expect(bStart.some(r => r.type === 'turn/end')).toBe(false)
  // A draft in B (not submitted) and a presentation change before leaving.
  await page.locator('[data-os-optics-chat] [data-composer-input]').click()
  await page.keyboard.type('Beta draft: check the 4f spacing')
  await page.locator('[data-os-optics-mode-button="floating"]').click()

  // Back to A: same Viewer iframe element, not reloaded; the one composer is A's.
  await focusSession(page, alpha, a)
  await expectVisibleViewer(page, alpha)
  expect(await frameMark(page, alpha)).toBe('alpha-frame')
  expect(loads(alpha)).toBe(alphaLoads)
  await expect(page.locator('[data-os-optics-workbench]')).toHaveAttribute('data-presentation', 'floating')
  expect(await composerText(page)).not.toContain('Beta draft')

  // B finishes while A is focused; A finishes too.
  const bTrace = await rt.waitForTrace(b, r => r.some(x => x.type === 'turn/end'), { timeoutMs: 60_000 })
  expect(await page.locator('[data-os-optics-workbench]').getAttribute('data-session-id')).toBe(a)
  const aTrace = await rt.waitForTrace(a, r => r.some(x => x.type === 'turn/end'), { timeoutMs: 60_000 })
  await expect(page.locator('[data-os-optics-chat]')).toContainText('[task alpha]')
  await expect(page.locator('[data-os-optics-chat]')).not.toContainText('[task beta]')
  // The two runs overlapped in time.
  expect(turnTime(aTrace, 'turn/start')).toBeLessThan(turnTime(bTrace, 'turn/start'))
  expect(turnTime(bTrace, 'turn/start')).toBeLessThan(turnTime(aTrace, 'turn/end'))
  for (const t of [aTrace, bTrace]) expect(t.findLast(r => r.type === 'turn/end')?.data?.reason?.kind).toBe('completed')

  // Back to B: its draft survived focus and layout changes; its Viewer iframe is the cached one.
  await focusSession(page, beta, b)
  await expectVisibleViewer(page, beta)
  expect(await frameMark(page, beta)).toBe('beta-frame')
  expect(loads(beta)).toBe(betaLoads)
  await expect.poll(() => composerText(page)).toContain('Beta draft: check the 4f spacing')
  await expect(page.locator('[data-os-optics-chat]')).toContainText('[task beta]')
  await page.locator('[data-os-optics-mode-button="docked"]').click()
  await expect.poll(() => composerText(page)).toContain('Beta draft: check the 4f spacing')

  // Each Viewer got the context of the Session that focused it.
  expect(contexts(alpha).map(c => c.session_id)).toContain(a)
  expect(contexts(beta).map(c => c.session_id)).toContain(b)
  expect(contexts(alpha).map(c => c.session_id)).not.toContain(b)
  const probe = await workbenchProbe(page)
  expect(probe.viewer?.state).toBe('connected')
  expect(page.context().pages()).toHaveLength(1)
  for (const ws of [primary, alpha, beta]) expect(ws.viewer.reports().filter(r => r.kind === 'cookie-received')).toEqual([])
  sessions.a = a
  sessions.b = b
})

test('two branches of one workspace share one Viewer iframe and switch its context', async ({ page }) => {
  await openWorkbench(page, rt)
  const main = await newSessionIn(page, repo)
  await expectVisibleViewer(page, repo)
  await markFrame(page, repo, 'repo-frame')
  const repoLoads = loads(repo)
  await submitBrief(page, 'Review the main branch design. [os-optics-mock-tag:main]')
  await rt.waitForTrace(main, r => r.some(x => x.type === 'turn/end'), { timeoutMs: 60_000 })

  // A second Session of the same workspace, started on a new worktree branch.
  const feature = await newSessionIn(page, repo)
  expect(feature).not.toBe(main)
  await rt.api('forgePanel', 'requestWorktree', undefined, { args: { sessionId: feature, from: null } })
  await submitBrief(page, 'Try a cemented doublet on a branch. [os-optics-mock-tag:feature]')
  const featureTrace = await rt.waitForTrace(feature, r => r.some(x => x.type === 'turn/end'), { timeoutMs: 60_000 })
  const created = featureTrace.find(r => r.type === 'plugin:worktree/created')
  const branch = String(created?.data?.branch ?? '')
  expect(branch).not.toBe('')

  // Same Viewer URL: the very same iframe, no reload, a new context naming the branch.
  await expectVisibleViewer(page, repo)
  await expect(page.locator('[data-os-optics-context]')).toContainText(branch)
  expect(await frameMark(page, repo)).toBe('repo-frame')
  await expect.poll(() => contexts(repo).some(c => c.session_id === feature && c.branch === branch)).toBe(true)
  const featureContext = contexts(repo).findLast(c => c.session_id === feature)!
  expect(featureContext.workspace_name).toBe('optics-repo')
  expect(featureContext.working_directory).toContain(branch)

  await focusSession(page, repo, main)
  await expectVisibleViewer(page, repo)
  expect(await frameMark(page, repo)).toBe('repo-frame')
  expect(loads(repo)).toBe(repoLoads)
  await expect.poll(() => contexts(repo).at(-1)?.session_id).toBe(main)
  const mainContext = contexts(repo).at(-1)!
  expect(mainContext.branch).toBeUndefined()
  expect(mainContext.context_id).not.toBe(featureContext.context_id)
  const probe = await workbenchProbe(page)
  expect(probe.viewer?.pool?.filter(e => e.url === repo.viewer.url)).toHaveLength(1)

  // Selection is tied to the current context: the stub echoes it and the workbench accepts it.
  expect(await page.evaluate(() => globalThis.__OS_OPTICS_WORKBENCH__!.selectNode('lens/L2'))).toBe(true)
  await expect(page.locator('[data-os-optics-selection]')).toContainText('lens/L2')
  await expect(page.locator('[data-os-optics-chat]')).toContainText('[task main]')
  sessions.main = main
  sessions.feature = feature
})

test('the pool keeps four Viewers and evicts the least recently used hidden one', async ({ page }) => {
  const p = await finishedSession(primary, 'primary')
  const g = await finishedSession(gamma, 'gamma')
  await page.addInitScript((id) => {
    if (sessionStorage.getItem('os-optics-test-seeded') === null) {
      sessionStorage.setItem('os-optics-test-seeded', '1')
      localStorage.setItem('dsh.sessions.current', JSON.stringify({ sessionId: id }))
    }
  }, p)
  await page.goto(rt.url)
  await expect(page.locator('[data-os-optics-workbench]')).toHaveAttribute('data-session-id', p, { timeout: 30_000 })
  await expectVisibleViewer(page, primary)
  const primaryLoads = loads(primary)

  await focusSession(page, alpha, sessions.a!)
  await expectVisibleViewer(page, alpha)
  await markFrame(page, alpha, 'alpha-kept')
  await focusSession(page, beta, sessions.b!)
  await expectVisibleViewer(page, beta)
  await focusSession(page, repo, sessions.main!)
  await expectVisibleViewer(page, repo)
  let probe = await workbenchProbe(page)
  expect(probe.viewer?.pool?.map(e => e.url)).toEqual([primary.viewer.url, alpha.viewer.url, beta.viewer.url, repo.viewer.url])

  // A fifth Viewer evicts the least recently used hidden one (primary), never the visible one.
  await focusSession(page, gamma, g)
  await expectVisibleViewer(page, gamma)
  probe = await workbenchProbe(page)
  expect(probe.viewer?.pool).toHaveLength(4)
  expect(probe.viewer?.evictions?.map(e => e.url)).toEqual([primary.viewer.url])
  await expect(frameOf(page, primary)).toHaveCount(0)
  expect(await frameMark(page, alpha)).toBe('alpha-kept')
  await expect(page.locator('[data-os-optics-viewer-state]')).toHaveAttribute('data-os-optics-pool-size', '4')

  // Returning to the evicted Viewer loads it afresh and evicts the next LRU (alpha).
  await focusSession(page, primary, p)
  await expectVisibleViewer(page, primary)
  await expect.poll(() => loads(primary)).toBe(primaryLoads + 1)
  probe = await workbenchProbe(page)
  expect(probe.viewer?.evictions?.map(e => e.url)).toEqual([primary.viewer.url, alpha.viewer.url])
  expect(page.context().pages()).toHaveLength(1)
})

test('two tabs keep independent focus, Viewer and presentation', async ({ context }) => {
  const seed = async (page: Page, id: string): Promise<void> => {
    await page.addInitScript((sid) => {
      if (sessionStorage.getItem('os-optics-test-seeded') === null) {
        sessionStorage.setItem('os-optics-test-seeded', '1')
        localStorage.setItem('dsh.sessions.current', JSON.stringify({ sessionId: sid }))
      }
    }, id)
  }
  const one = await context.newPage()
  await seed(one, sessions.a!)
  await one.goto(rt.url)
  await expect(one.locator('[data-os-optics-workbench]')).toHaveAttribute('data-session-id', sessions.a!, { timeout: 30_000 })
  await expectVisibleViewer(one, alpha)
  await one.locator('[data-os-optics-mode-button="floating"]').click()

  const two = await context.newPage()
  await seed(two, sessions.b!)
  await two.goto(rt.url)
  await expect(two.locator('[data-os-optics-workbench]')).toHaveAttribute('data-session-id', sessions.b!, { timeout: 30_000 })
  await expectVisibleViewer(two, beta)
  await expect(two.locator('[data-os-optics-workbench]')).toHaveAttribute('data-presentation', 'floating') // seeded from the last layout
  await two.locator('[data-os-optics-mode-button="minimized"]').click()

  // Focus and layout changes in tab two leave tab one alone, and vice versa.
  await two.locator('[data-os-optics-restore]').click()
  await two.locator('[data-os-optics-mode-button="docked"]').click()
  await focusSession(two, repo, sessions.main!)
  await expectVisibleViewer(two, repo)
  await expect(one.locator('[data-os-optics-workbench]')).toHaveAttribute('data-session-id', sessions.a!)
  await expect(one.locator('[data-os-optics-workbench]')).toHaveAttribute('data-presentation', 'floating')
  await expectVisibleViewer(one, alpha)
  await one.locator('[data-os-optics-mode-button="minimized"]').click()
  await expect(two.locator('[data-os-optics-workbench]')).toHaveAttribute('data-presentation', 'docked')
  await expect(two.locator('[data-os-optics-workbench]')).toHaveAttribute('data-session-id', sessions.main!)

  // A reload keeps each tab's own presentation.
  await one.reload()
  await expect(one.locator('[data-os-optics-workbench]')).toHaveAttribute('data-presentation', 'minimized', { timeout: 30_000 })
  await two.reload()
  await expect(two.locator('[data-os-optics-workbench]')).toHaveAttribute('data-presentation', 'docked', { timeout: 30_000 })
  expect(context.pages()).toHaveLength(2)
})
