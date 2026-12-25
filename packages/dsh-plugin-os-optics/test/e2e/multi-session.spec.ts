/**
 * Multi-session focus. Covers:
 * - overlapping tasks in different workspaces, on the main checkout and a
 *   branch of one workspace, and on two worktree branches of one workspace at
 *   the same time, created with the host's New session and forge New worktree
 *   controls (and its branch naming dialog) and switched through the host's
 *   session rows;
 * - the workbench and its Viewer pool following the focused Session;
 * - drafts surviving focus and layout changes, and cached Viewers returning
 *   as the same iframe;
 * - late Viewer replies from a hidden iframe or an earlier context refused;
 * - eviction at the pool cap;
 * - independent focus and layout in two tabs;
 * - stale, mismatched and dead descriptors never showing the wrong Viewer.
 * The forge bundle is enabled once at setup through the plugin manager; no
 * worktree or Session focus is made through the API.
 */
import { expect, test, type Frame, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { createServer, type AddressInfo } from 'node:net'
import { leaveSidebar, openWorkbench, startRuntime, submitBrief, workbenchProbe, type Runtime, type TraceRecord, type ViewerReport } from './support.ts'

interface WorkspaceHandle {
  readonly name: string
  readonly path: string
  readonly workspaceId: string
  readonly viewer: { readonly url: string; readonly origin: string; readonly instanceId: string; reports(): ViewerReport[] }
  writeViewerEndpoint?(overrides?: Record<string, unknown>): string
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
  // A git repository whose branches run as worktrees of one workspace. The
  // runtime's experimental forge bundle (disabled by default) provides the
  // worktree service and its New worktree option; it is enabled once here.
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
  await leaveSidebar(page)
  await expect(page.locator('[data-os-optics-workbench]')).toHaveAttribute('data-session-id', sessionId)
}

/** Start a new Session with the host's per-workspace control; returns its id. */
async function newSessionIn(page: Page, ws: WorkspaceHandle): Promise<string> {
  const before = await page.locator('[data-os-optics-workbench]').getAttribute('data-session-id')
  await expandWorkspace(page, ws)
  const button = page.locator(`button[aria-label="New session in ${ws.name}"]`)
  await page.locator(`[data-row-key="workspace:${ws.workspaceId}"]`).hover()
  await button.click()
  await leaveSidebar(page)
  const workbench = page.locator('[data-os-optics-workbench]')
  await expect(workbench).not.toHaveAttribute('data-session-id', before ?? '')
  await expect(workbench).not.toHaveAttribute('data-session-id', '')
  return (await workbench.getAttribute('data-session-id'))!
}

async function expectVisibleViewer(page: Page, ws: WorkspaceHandle): Promise<void> {
  await expect(page.locator('[data-os-optics-viewer-frame]')).toHaveAttribute('data-os-optics-viewer-url', ws.viewer.url)
  await expect(page.locator('[data-os-optics-viewer-state]')).toHaveAttribute('data-os-optics-viewer-state', 'connected', { timeout: 20_000 })
  // Each focus change re-challenges a cached Viewer; it is messaged again once it has answered.
  await expect(page.locator('[data-os-optics-viewer-state]')).toHaveAttribute('data-os-optics-viewer-authenticated', 'true', { timeout: 20_000 })
  await expect(page.locator('[data-composer-input]')).toHaveCount(1)
}

/** The pooled boundary iframe element for a workspace's Viewer (the Viewer iframe is inside it). */
const frameOf = (page: Page, ws: WorkspaceHandle) => page.locator(`[data-os-optics-pool-entry="${ws.viewer.url}"] iframe`)
const markFrame = (page: Page, ws: WorkspaceHandle, mark: string) => frameOf(page, ws).evaluate((el, m) => { (el as unknown as { __osMark: string }).__osMark = m }, mark)
const frameMark = (page: Page, ws: WorkspaceHandle) => frameOf(page, ws).evaluate(el => (el as unknown as { __osMark?: string }).__osMark)
/** The Viewer stub's document inside a pool iframe (for its test hooks). */
async function stubFrame(page: Page, ws: WorkspaceHandle): Promise<Frame> {
  const boundary = await (await frameOf(page, ws).elementHandle())?.contentFrame()
  const frame = boundary?.childFrames()[0]
  if (frame === undefined) throw new Error(`no Viewer frame for ${ws.viewer.url}`)
  return frame
}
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
  // Replies alpha's Viewer builds now, for this focus, to be delivered late.
  const alphaFrame = await stubFrame(page, alpha)
  await expect.poll(() => alphaFrame.evaluate(() => (window as any).__osViewerStub.context()?.session_id)).toBe(a)
  const alphaLate = await alphaFrame.evaluate(() => (window as any).__osViewerStub.hold('late/alpha'))
  const alphaLateBare = await alphaFrame.evaluate(() => (window as any).__osViewerStub.hold('late/alpha-bare', true))
  const rejected = async (reason: string): Promise<number> => (await workbenchProbe(page)).viewer?.rejected[reason] ?? 0
  await submitBrief(page, 'Design the alpha relay. [os-optics-mock-delay:12000] [os-optics-mock-tag:alpha]')
  await rt.waitForTrace(a, r => r.some(x => x.type === 'turn/start'))

  // Task B in workspace beta while A is still running.
  const b = await newSessionIn(page, beta)
  await expectVisibleViewer(page, beta)
  await markFrame(page, beta, 'beta-frame')
  const betaLoads = loads(beta)
  await submitBrief(page, 'Design the beta expander. [os-optics-mock-delay:10000] [os-optics-mock-tag:beta]')
  await rt.waitForTrace(b, r => r.some(x => x.type === 'turn/start'))
  // A late reply from the previously focused (now hidden) iframe is refused.
  const notFocused = await rejected('not-focused')
  expect(await alphaFrame.evaluate(t => (window as any).__osViewerStub.release(t), alphaLate)).toBe(true)
  await expect.poll(() => rejected('not-focused')).toBe(notFocused + 1)
  expect(rt.sessionTrace(a).some(r => r.type === 'turn/end'), 'A is still running when B starts').toBe(false)
  // A draft in B (not submitted) and a presentation change before leaving.
  await page.locator('[data-os-optics-chat] [data-composer-input]').click()
  await page.keyboard.type('Beta draft: check the 4f spacing')
  await page.locator('[data-os-optics-mode-button="floating"]').click()

  // Back to A: same Viewer iframe element, not reloaded; the one composer is A's.
  expect(rt.sessionTrace(b).some(r => r.type === 'turn/end'), 'B is still running when it loses focus').toBe(false)
  await focusSession(page, alpha, a)
  expect(rt.sessionTrace(b).some(r => r.type === 'turn/end'), 'B keeps running after it lost focus').toBe(false)
  await expectVisibleViewer(page, alpha)
  expect(await frameMark(page, alpha)).toBe('alpha-frame')
  expect(loads(alpha)).toBe(alphaLoads)
  await expect(page.locator('[data-os-optics-workbench]')).toHaveAttribute('data-presentation', 'floating')
  // Visible again under a new context: the replies built for the earlier focus still cannot select.
  await expect.poll(() => contexts(alpha).filter(c => c.session_id === a).length).toBe(2)
  const [stale, missing] = [await rejected('stale-context'), await rejected('missing-context')]
  for (const token of [alphaLate, alphaLateBare]) expect(await alphaFrame.evaluate(t => (window as any).__osViewerStub.release(t), token)).toBe(true)
  await expect.poll(() => rejected('stale-context')).toBe(stale + 1)
  await expect.poll(() => rejected('missing-context')).toBe(missing + 1)
  expect((await workbenchProbe(page)).viewer?.selection ?? null).toBeNull()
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

test('two branch Sessions of one workspace, made with the host New session and New worktree controls, run overlapping tasks on one Viewer', async ({ page }) => {
  const gitOut = (...args: string[]): string => execFileSync('git', args, { cwd: repo.path, encoding: 'utf8' }).trim()
  const headBefore = `${gitOut('symbolic-ref', 'HEAD')} ${gitOut('rev-parse', 'HEAD')}`
  const refsBefore = gitOut('for-each-ref', '--format=%(refname) %(objectname)').split('\n')
  await openWorkbench(page, rt)
  const workbench = page.locator('[data-os-optics-workbench]')
  const worktreeToggle = workbench.getByRole('checkbox', { name: 'New worktree' })

  // Session on the main checkout: the host's New worktree option is offered in the workbench, and left off.
  const main = await newSessionIn(page, repo)
  await expect(worktreeToggle).toBeVisible()
  await expect(worktreeToggle).not.toBeChecked()
  await expectVisibleViewer(page, repo)
  await markFrame(page, repo, 'repo-frame')
  const repoLoads = loads(repo)
  await submitBrief(page, 'Review the main branch design. [os-optics-mock-delay:60000] [os-optics-mock-tag:main]')
  await rt.waitForTrace(main, r => r.some(x => x.type === 'turn/start'))
  await page.locator('[data-os-optics-chat] [data-composer-input]').click()
  await page.keyboard.type('Main draft: compare the field curvature')

  // Second Session of the same workspace, on a new worktree branch, through the same visible controls.
  const feature = await newSessionIn(page, repo)
  expect(feature).not.toBe(main)
  await expect(worktreeToggle).toBeVisible()
  await worktreeToggle.check()
  await expect(workbench.locator('[data-forge-worktree] button[aria-haspopup="menu"]')).toContainText('main')
  await submitBrief(page, 'Try a cemented doublet on a branch. [os-optics-mock-delay:60000] [os-optics-mock-tag:feature]')
  const featureStart = await rt.waitForTrace(feature, r => r.some(x => x.type === 'turn/start'), { timeoutMs: 30_000 })
  const created = featureStart.find(r => r.type === 'plugin:worktree/created')
  const branch = String(created?.data?.branch ?? '')
  expect(branch).toMatch(/^dsh-/)
  expect(String(created?.data?.path)).toContain(branch)
  expect(rt.sessionTrace(main).some(r => r.type === 'turn/end'), 'the main-checkout task is still running').toBe(false)

  // Same Viewer URL: the very same iframe, no reload, a new context naming the branch.
  await expectVisibleViewer(page, repo)
  await expect(page.locator('[data-os-optics-context]')).toContainText(branch)
  expect(await frameMark(page, repo)).toBe('repo-frame')
  await expect.poll(() => contexts(repo).some(c => c.session_id === feature && c.branch === branch)).toBe(true)
  const featureContext = contexts(repo).findLast(c => c.session_id === feature)!
  expect(featureContext.workspace_name).toBe('optics-repo')
  expect(featureContext.working_directory).toContain(`.agents/worktrees/${branch}`)

  // Replies the shared Viewer builds for the branch Session's context, delivered only after focus moves.
  const viewerFrame = await stubFrame(page, repo)
  await expect.poll(() => viewerFrame.evaluate(() => (window as any).__osViewerStub.context()?.session_id)).toBe(feature)
  const lateEcho = await viewerFrame.evaluate(() => (window as any).__osViewerStub.hold('late/feature'))
  const lateBare = await viewerFrame.evaluate(() => (window as any).__osViewerStub.hold('late/bare', true))

  // Focus the main-checkout Session through its row while both tasks still run.
  await page.locator('[data-os-optics-mode-button="floating"]').click()
  expect(rt.sessionTrace(feature).some(r => r.type === 'turn/end'), 'the branch task is still running when it loses focus').toBe(false)
  await focusSession(page, repo, main)
  expect(rt.sessionTrace(feature).some(r => r.type === 'turn/end'), 'the branch task keeps running after it lost focus').toBe(false)
  await expectVisibleViewer(page, repo)
  expect(await frameMark(page, repo)).toBe('repo-frame')
  await expect.poll(() => contexts(repo).at(-1)?.session_id).toBe(main)
  await expect.poll(() => viewerFrame.evaluate(() => (window as any).__osViewerStub.context()?.session_id)).toBe(main)
  expect(rt.sessionTrace(main).some(r => r.type === 'turn/end'), 'main still running after the focus change').toBe(false)
  await expect.poll(() => composerText(page)).toContain('Main draft: compare the field curvature')
  const mainContext = contexts(repo).at(-1)!
  expect(mainContext.branch).toBeUndefined()
  expect(mainContext.context_id).not.toBe(featureContext.context_id)

  const before = (await workbenchProbe(page)).viewer!
  for (const token of [lateEcho, lateBare]) expect(await viewerFrame.evaluate(t => (window as any).__osViewerStub.release(t), token)).toBe(true)
  await expect.poll(async () => (await workbenchProbe(page)).viewer?.rejected['stale-context'] ?? 0).toBe((before.rejected['stale-context'] ?? 0) + 1)
  await expect.poll(async () => (await workbenchProbe(page)).viewer?.rejected['missing-context'] ?? 0).toBe((before.rejected['missing-context'] ?? 0) + 1)
  expect((await workbenchProbe(page)).viewer?.selection ?? null).toBeNull()
  // The current Session's own selection is accepted, and later stale replies cannot overwrite it.
  expect(await page.evaluate(() => globalThis.__OS_OPTICS_WORKBENCH__!.selectNode('lens/L2'))).toBe(true)
  await expect(page.locator('[data-os-optics-selection]')).toContainText('lens/L2')
  await viewerFrame.evaluate(t => (window as any).__osViewerStub.release(t), lateEcho)
  await expect.poll(async () => (await workbenchProbe(page)).viewer?.rejected['stale-context'] ?? 0).toBe((before.rejected['stale-context'] ?? 0) + 2)
  expect((await workbenchProbe(page)).viewer?.selection).toBe('lens/L2')

  // Both tasks finish, neither interrupted by the focus changes, and they overlapped.
  rt.mock.release('feature')
  const featureTrace = await rt.waitForTrace(feature, r => r.some(x => x.type === 'turn/end'), { timeoutMs: 60_000 })
  rt.mock.release('main')
  const mainTrace = await rt.waitForTrace(main, r => r.some(x => x.type === 'turn/end'), { timeoutMs: 60_000 })
  for (const t of [mainTrace, featureTrace]) {
    expect(t.filter(r => r.type === 'turn/end').map(r => r.data?.reason?.kind)).toEqual(['completed'])
  }
  expect(turnTime(mainTrace, 'turn/start')).toBeLessThan(turnTime(featureTrace, 'turn/start'))
  expect(turnTime(featureTrace, 'turn/start')).toBeLessThan(turnTime(mainTrace, 'turn/end'))
  await expect(page.locator('[data-os-optics-chat]')).toContainText('[task main]')
  await expect(page.locator('[data-os-optics-chat]')).not.toContainText('[task feature]')
  await expect(page.locator('[data-composer-input]')).toHaveCount(1)

  // Back to the branch Session: its conversation, the same iframe, the branch context again.
  await focusSession(page, repo, feature)
  await expectVisibleViewer(page, repo)
  expect(await frameMark(page, repo)).toBe('repo-frame')
  await expect(page.locator('[data-os-optics-chat]')).toContainText('[task feature]')
  await expect(workbench).toHaveAttribute('data-presentation', 'floating')
  await page.locator('[data-os-optics-mode-button="docked"]').click()
  expect(loads(repo)).toBe(repoLoads)
  expect((await workbenchProbe(page)).viewer?.pool?.filter(e => e.url === repo.viewer.url)).toHaveLength(1)

  // No shared ref moved: the main checkout is where it was; the only new ref is the Session's own branch.
  expect(`${gitOut('symbolic-ref', 'HEAD')} ${gitOut('rev-parse', 'HEAD')}`).toBe(headBefore)
  const refsAfter = gitOut('for-each-ref', '--format=%(refname) %(objectname)').split('\n')
  expect(refsAfter.filter(r => !refsBefore.includes(r))).toEqual([`refs/heads/${branch} ${headBefore.split(' ')[1]}`])
  expect(refsBefore.filter(r => !refsAfter.includes(r))).toEqual([])
  expect(gitOut('status', '--porcelain')).toBe('')
  sessions.main = main
  sessions.feature = feature
})

test('two worktree branch Sessions, each made with the host New worktree control, run at the same time on one Viewer', async ({ page }) => {
  const gitOut = (...args: string[]): string => execFileSync('git', args, { cwd: repo.path, encoding: 'utf8' }).trim()
  const headBefore = `${gitOut('symbolic-ref', 'HEAD')} ${gitOut('rev-parse', 'HEAD')}`
  const refsBefore = gitOut('for-each-ref', '--format=%(refname) %(objectname)').split('\n')
  await openWorkbench(page, rt)
  const workbench = page.locator('[data-os-optics-workbench]')
  const worktreeToggle = workbench.getByRole('checkbox', { name: 'New worktree' })
  const baseMenu = workbench.locator('[data-forge-worktree] button[aria-haspopup="menu"]')
  const running = (id: string): boolean => !rt.sessionTrace(id).some(r => r.type === 'turn/end')
  /** The branch a Session's first prompt created, from the forge worktree service's own record. */
  const createdBranch = async (id: string): Promise<{ branch: string; path: string }> => {
    const trace = await rt.waitForTrace(id, r => r.some(x => x.type === 'turn/start') && r.some(x => x.type === 'plugin:worktree/created'), { timeoutMs: 30_000 })
    const created = trace.find(r => r.type === 'plugin:worktree/created')
    return { branch: String(created?.data?.branch ?? ''), path: String(created?.data?.path ?? '') }
  }

  // Branch one: New session in optics-repo, then the hero's New worktree checkbox with a generated branch name.
  const one = await newSessionIn(page, repo)
  await expect(worktreeToggle).toBeVisible()
  await expect(worktreeToggle).not.toBeChecked()
  await worktreeToggle.check()
  await expect(worktreeToggle).toBeChecked()
  await expect(baseMenu).toContainText('main')
  await expectVisibleViewer(page, repo)
  await markFrame(page, repo, 'repo-branches')
  const repoLoads = loads(repo)
  await submitBrief(page, 'Tolerance the triplet on branch one. [os-optics-mock-delay:60000] [os-optics-mock-tag:branch-one]')
  const first = await createdBranch(one)
  expect(first.branch).toMatch(/^dsh-/)
  expect(first.path).toContain(`.agents/worktrees/${first.branch}`)
  await expect(page.locator('[data-os-optics-context]')).toContainText(first.branch)
  await page.locator('[data-os-optics-chat] [data-composer-input]').click()
  await page.keyboard.type('Branch one draft: loosen the L3 wedge')

  // Branch two while branch one runs: the same controls, and the base menu's naming dialog names the branch.
  // DIAGNOSTIC (CI round 2): how long branch one takes to be listed, and what the page says if New session stays put.
  const consoleLines: string[] = []
  page.on('console', m => { if (m.type() === 'warning' || m.type() === 'error') consoleLines.push(`${m.type()}: ${m.text()}`.slice(0, 400)) })
  await expandWorkspace(page, repo)
  const listedFrom = Date.now()
  await expect(page.locator(`[data-row-key="session:${one}"]`)).toBeVisible({ timeout: 30_000 })
  console.log(`[diag] branch one row listed after ${Date.now() - listedFrom} ms`)
  let two = ''
  try {
    two = await newSessionIn(page, repo)
  } catch (error) {
    const rows = await page.locator('[data-row-key^="session:"]').evaluateAll(els => els.map(e => `${e.getAttribute('data-row-key')} ${(e.textContent ?? '').slice(0, 60)}`))
    const notices = await page.locator('[role="alert"], [role="status"]').allTextContents()
    console.log(`[diag] one=${one}\n[diag] rows=${JSON.stringify(rows)}\n[diag] notices=${JSON.stringify(notices)}\n[diag] console=${JSON.stringify(consoleLines.slice(-20))}\n[diag] dsh log tail:\n${rt.dshLog().split('\n').slice(-60).join('\n')}`)
    throw error
  }
  expect(two).not.toBe(one)
  expect(running(one), 'branch one keeps running after it lost focus').toBe(true)
  expect(await composerText(page)).not.toContain('Branch one draft')
  await expect(worktreeToggle).toBeVisible()
  await expect(worktreeToggle).not.toBeChecked()
  await worktreeToggle.check()
  await expect(baseMenu).toContainText('main')
  await baseMenu.click()
  await page.locator('button[role="menuitem"]:has([data-forge-worktree-name-entry])').click()
  const naming = page.getByRole('dialog', { name: 'Name the new branch' })
  await expect(naming).toBeVisible()
  await naming.getByRole('textbox', { name: 'Branch name' }).fill('optics-doublet-trial')
  await naming.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(naming).toHaveCount(0)
  await expect(baseMenu).toContainText('optics-doublet-trial')
  await submitBrief(page, 'Try a cemented doublet on branch two. [os-optics-mock-delay:60000] [os-optics-mock-tag:branch-two]')
  const second = await createdBranch(two)
  expect(second.branch).toBe('optics-doublet-trial')
  expect(second.path).toContain('.agents/worktrees/optics-doublet-trial')
  expect(running(one), 'branch one keeps running while branch two starts').toBe(true)

  // The one Viewer, the same iframe with no reload, now in branch two's context.
  await expectVisibleViewer(page, repo)
  await expect(page.locator('[data-os-optics-context]')).toContainText(second.branch)
  expect(await frameMark(page, repo)).toBe('repo-branches')
  await expect.poll(() => contexts(repo).some(c => c.session_id === two && c.branch === second.branch)).toBe(true)
  const twoContext = contexts(repo).findLast(c => c.session_id === two)!
  expect(twoContext.workspace_name).toBe('optics-repo')
  expect(twoContext.working_directory).toContain(`.agents/worktrees/${second.branch}`)
  const viewerFrame = await stubFrame(page, repo)
  await expect.poll(() => viewerFrame.evaluate(() => (window as any).__osViewerStub.context()?.session_id)).toBe(two)
  // A reply built for branch two's context, delivered only after focus moved to branch one.
  const lateTwo = await viewerFrame.evaluate(() => (window as any).__osViewerStub.hold('late/branch-two'))
  await page.locator('[data-os-optics-chat] [data-composer-input]').click()
  await page.keyboard.type('Branch two draft: check the cement bond')
  await page.locator('[data-os-optics-mode-button="floating"]').click()

  // Focus branch one through its row while both run: its conversation, its draft, its branch context on the same iframe.
  expect(running(two), 'branch two is still running when it loses focus').toBe(true)
  await focusSession(page, repo, one)
  expect(running(two), 'branch two keeps running after it lost focus').toBe(true)
  expect(running(one), 'branch one is still running after the focus change').toBe(true)
  await expectVisibleViewer(page, repo)
  expect(await frameMark(page, repo)).toBe('repo-branches')
  await expect(page.locator('[data-os-optics-context]')).toContainText(first.branch)
  await expect.poll(() => contexts(repo).at(-1)?.session_id).toBe(one)
  await expect.poll(() => viewerFrame.evaluate(() => (window as any).__osViewerStub.context()?.session_id)).toBe(one)
  const oneContext = contexts(repo).at(-1)!
  expect(oneContext.branch).toBe(first.branch)
  expect(oneContext.working_directory).toContain(`.agents/worktrees/${first.branch}`)
  expect(oneContext.context_id).not.toBe(twoContext.context_id)
  await expect.poll(() => composerText(page)).toContain('Branch one draft: loosen the L3 wedge')
  expect(await composerText(page)).not.toContain('Branch two draft')
  await expect(workbench).toHaveAttribute('data-presentation', 'floating')
  const before = (await workbenchProbe(page)).viewer!
  expect(await viewerFrame.evaluate(t => (window as any).__osViewerStub.release(t), lateTwo)).toBe(true)
  await expect.poll(async () => (await workbenchProbe(page)).viewer?.rejected['stale-context'] ?? 0).toBe((before.rejected['stale-context'] ?? 0) + 1)
  expect((await workbenchProbe(page)).viewer?.selection ?? null).toBeNull()

  // Back to branch two while both still run: its draft survived, and the Viewer follows to its branch.
  await focusSession(page, repo, two)
  expect(running(one), 'branch one keeps running after it lost focus again').toBe(true)
  expect(running(two), 'branch two is still running when it is focused again').toBe(true)
  await expectVisibleViewer(page, repo)
  expect(await frameMark(page, repo)).toBe('repo-branches')
  await expect(page.locator('[data-os-optics-context]')).toContainText(second.branch)
  await expect.poll(() => contexts(repo).at(-1)?.session_id).toBe(two)
  expect(contexts(repo).at(-1)?.branch).toBe(second.branch)
  await expect.poll(() => composerText(page)).toContain('Branch two draft: check the cement bond')
  expect(await composerText(page)).not.toContain('Branch one draft')
  await page.locator('[data-os-optics-mode-button="docked"]').click()
  await expect.poll(() => composerText(page)).toContain('Branch two draft: check the cement bond')

  // Both finish, neither interrupted by the focus changes, and they overlapped.
  rt.mock.release('branch-one')
  const oneTrace = await rt.waitForTrace(one, r => r.some(x => x.type === 'turn/end'), { timeoutMs: 60_000 })
  expect(await workbench.getAttribute('data-session-id')).toBe(two)
  rt.mock.release('branch-two')
  const twoTrace = await rt.waitForTrace(two, r => r.some(x => x.type === 'turn/end'), { timeoutMs: 60_000 })
  for (const t of [oneTrace, twoTrace]) {
    expect(t.filter(r => r.type === 'turn/end').map(r => r.data?.reason?.kind)).toEqual(['completed'])
  }
  expect(turnTime(oneTrace, 'turn/start')).toBeLessThan(turnTime(twoTrace, 'turn/start'))
  expect(turnTime(twoTrace, 'turn/start')).toBeLessThan(turnTime(oneTrace, 'turn/end'))
  await expect(page.locator('[data-os-optics-chat]')).toContainText('[task branch-two]')
  await expect(page.locator('[data-os-optics-chat]')).not.toContainText('[task branch-one]')
  await focusSession(page, repo, one)
  await expect(page.locator('[data-os-optics-chat]')).toContainText('[task branch-one]')
  await expect(page.locator('[data-os-optics-chat]')).not.toContainText('[task branch-two]')
  await expect(page.locator('[data-composer-input]')).toHaveCount(1)
  expect(await frameMark(page, repo)).toBe('repo-branches')
  expect(loads(repo)).toBe(repoLoads)
  expect((await workbenchProbe(page)).viewer?.pool?.filter(e => e.url === repo.viewer.url)).toHaveLength(1)
  expect(page.context().pages()).toHaveLength(1)

  // Two worktrees, one per branch; the main checkout and every existing ref stay where they were.
  const worktrees = gitOut('worktree', 'list', '--porcelain')
  for (const { branch } of [first, second]) expect(worktrees).toContain(`branch refs/heads/${branch}`)
  expect(`${gitOut('symbolic-ref', 'HEAD')} ${gitOut('rev-parse', 'HEAD')}`).toBe(headBefore)
  const refsAfter = gitOut('for-each-ref', '--format=%(refname) %(objectname)').split('\n')
  const head = headBefore.split(' ')[1]
  expect(refsAfter.filter(r => !refsBefore.includes(r)).sort()).toEqual([`refs/heads/${first.branch} ${head}`, `refs/heads/${second.branch} ${head}`].sort())
  expect(refsBefore.filter(r => !refsAfter.includes(r))).toEqual([])
  expect(gitOut('status', '--porcelain')).toBe('')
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
  sessions.p = p
  sessions.g = g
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

test('a stale, mismatched or dead descriptor never swaps in the wrong Viewer or evicts a live one', async ({ page }) => {
  // A workspace whose descriptor names alpha's Viewer URL but not alpha's Viewer.
  const delta = await rt.addWorkspace({ name: 'delta', shareViewerWith: alpha })
  delta.writeViewerEndpoint!({ instance_id: 'viewer-fixture-stale', started_at: '2026-01-01T00:00:00.000Z' })
  const d = await finishedSession(delta, 'delta')
  await page.addInitScript((id) => {
    if (sessionStorage.getItem('os-optics-test-seeded') === null) {
      sessionStorage.setItem('os-optics-test-seeded', '1')
      localStorage.setItem('dsh.sessions.current', JSON.stringify({ sessionId: id }))
    }
  }, sessions.a!)
  await page.goto(rt.url)
  await expect(page.locator('[data-os-optics-workbench]')).toHaveAttribute('data-session-id', sessions.a!, { timeout: 30_000 })
  await expectVisibleViewer(page, alpha)
  for (const [ws, id] of [[beta, sessions.b!], [gamma, sessions.g!], [repo, sessions.main!]] as const) {
    await focusSession(page, ws, id)
    await expectVisibleViewer(page, ws)
  }
  await focusSession(page, alpha, sessions.a!)
  await expectVisibleViewer(page, alpha)
  await markFrame(page, alpha, 'alpha-live')
  const poolUrls = [alpha.viewer.url, beta.viewer.url, gamma.viewer.url, repo.viewer.url]
  expect((await workbenchProbe(page)).viewer?.pool?.map(e => e.url)).toEqual(poolUrls)
  const alphaLoads = loads(alpha)
  const overlay = page.locator('[data-os-optics-viewer-overlay]')
  const deltaContexts = () => contexts(alpha).filter(c => c.session_id === d).length

  // 1. Older descriptor for a cached URL: refused, the live Viewer is neither shown nor reloaded.
  await focusSession(page, delta, d)
  await expect(overlay).toHaveAttribute('data-os-optics-viewer-overlay', 'refused')
  await expect(overlay).toContainText('stale-descriptor')
  await expect(page.locator('[data-os-optics-viewer-frame]')).toHaveCount(0)
  await page.waitForTimeout(2500) // a few polls
  expect(await frameMark(page, alpha)).toBe('alpha-live')
  expect(loads(alpha)).toBe(alphaLoads)
  expect(deltaContexts()).toBe(0)

  // 2. Unordered descriptor naming another instance: one reload, then the
  //    announced instance contradicts it, so the frame stays hidden and refused.
  delta.writeViewerEndpoint!({ instance_id: 'viewer-fixture-other', started_at: undefined })
  await expect(overlay).toContainText('wrong-instance', { timeout: 15_000 })
  await expect(page.locator('[data-os-optics-viewer-frame]')).toHaveCount(0)
  await page.waitForTimeout(2500)
  expect(loads(alpha)).toBe(alphaLoads + 1)
  expect(deltaContexts()).toBe(0)
  expect((await workbenchProbe(page)).viewer?.rejected['wrong-instance']).toBeGreaterThanOrEqual(1)

  // Alpha's own descriptor adopts the reloaded frame: no second reload.
  await focusSession(page, alpha, sessions.a!)
  await expectVisibleViewer(page, alpha)
  expect(loads(alpha)).toBe(alphaLoads + 1)
  await expect.poll(() => contexts(alpha).at(-1)?.session_id).toBe(sessions.a)
  await markFrame(page, alpha, 'alpha-adopted')
  // Refocusing the refuted Session: refused at once, the live Viewer is not reloaded again.
  await focusSession(page, delta, d)
  await expect(overlay).toContainText('wrong-instance')
  await page.waitForTimeout(2500)
  expect(loads(alpha)).toBe(alphaLoads + 1)
  expect(await frameMark(page, alpha)).toBe('alpha-adopted')
  await focusSession(page, alpha, sessions.a!)
  await expectVisibleViewer(page, alpha)
  expect(await frameMark(page, alpha)).toBe('alpha-adopted')

  // 3. Dead descriptor with a full pool: disconnected, nothing created, nothing evicted.
  const deadPort = await new Promise<number>((resolve, reject) => {
    const server = createServer()
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo
      server.close(() => resolve(port))
    })
    server.on('error', reject)
  })
  delta.writeViewerEndpoint!({ url: `http://127.0.0.1:${deadPort}/`, instance_id: 'viewer-fixture-dead', started_at: new Date().toISOString() })
  await focusSession(page, delta, d)
  await expect(page.locator('[data-os-optics-viewer-state]')).toHaveAttribute('data-os-optics-viewer-state', 'disconnected', { timeout: 15_000 })
  await page.waitForTimeout(2500)
  const probe = await workbenchProbe(page)
  expect(probe.viewer?.pool?.map(e => e.url)).toEqual(poolUrls)
  expect(probe.viewer?.evictions ?? []).toEqual([])
  await expect(page.locator('[data-os-optics-viewer-frame]')).toHaveCount(0)
  expect(await frameMark(page, alpha)).toBe('alpha-adopted')
  await focusSession(page, alpha, sessions.a!)
  await expectVisibleViewer(page, alpha)
  expect(await frameMark(page, alpha)).toBe('alpha-adopted')
  expect(loads(alpha)).toBe(alphaLoads + 1)
})
