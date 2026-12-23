/**
 * Conversation attribution of the Live view (prd17 C2). Covers:
 * - A -> B waiting -> B published -> A -> B in one workspace: every focus change names the focused Session to the
 *   Viewer (`os-optics.select` `session`), a Live page with the `scope` capability shows that conversation's design
 *   (the stub stands in for it: its runs are "published" through a test hook), a new conversation waits for its first
 *   visualization instead of showing the earlier one's result, and the workbench reflects the echoed scope;
 * - cross-workspace: a Session in another workspace speaks only to that workspace's Viewer, and returning keeps each
 *   workspace's design;
 * - an earlier Live page without `scope` gets a header chip saying it shows every design of the workspace (English and
 *   Chinese), gone once the Viewer announces `scope`.
 * Focus always changes through the host's session rows and New session control.
 */
import { expect, test, type Browser, type Frame, type Page } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { leaveSidebar, openWorkbench, startRuntime, submitBrief, type Runtime, type ViewerReport } from './support.ts'
import { headerEn, headerZh } from '../../src/client/workbench-locales.ts'

interface WorkspaceHandle {
  readonly name: string
  readonly path: string
  readonly workspaceId: string
  readonly viewer: { readonly url: string; reports(): ViewerReport[] }
  writeViewerEndpoint?(overrides?: Record<string, unknown>): string
}
type AttributionRuntime = Runtime & {
  addWorkspace(options: { name: string; viewerOptions?: { capabilities?: string[]; page?: string } }): Promise<WorkspaceHandle>
}

/** What the Kit's Live page announces now (the stub stands in for it, page 'live'). */
const LIVE_CAPABILITIES = ['scope', 'layout', 'examples']

let rt: AttributionRuntime
let other: WorkspaceHandle
const primary = (): WorkspaceHandle => ({
  name: 'workspace', path: rt.workspace, workspaceId: rt.registration.workspace.workspaceId, viewer: rt.viewer,
})

test.describe.configure({ mode: 'serial' })
test.setTimeout(180_000)

test.beforeAll(async () => {
  rt = await startRuntime('attribution') as AttributionRuntime
  await rt.restartViewer({ capabilities: LIVE_CAPABILITIES, page: 'live' })
  rt.writeViewerEndpoint()
  other = await rt.addWorkspace({ name: 'other-bench', viewerOptions: { capabilities: LIVE_CAPABILITIES, page: 'live' } })
})
test.afterAll(async () => { await rt?.stop() })

// ---- helpers ----

async function expandWorkspace(page: Page, ws: WorkspaceHandle): Promise<void> {
  const row = page.locator(`[data-row-key="workspace:${ws.workspaceId}"]`)
  await expect(row).toBeVisible()
  if (await row.getAttribute('aria-expanded') === 'false') await row.click()
  await expect(row).toHaveAttribute('aria-expanded', 'true')
}

async function focusSession(page: Page, ws: WorkspaceHandle, sessionId: string): Promise<void> {
  await expandWorkspace(page, ws)
  await page.locator(`[data-row-key="session:${sessionId}"]`).click()
  await leaveSidebar(page)
  await expect(page.locator('[data-os-optics-workbench]')).toHaveAttribute('data-session-id', sessionId)
}

/** A brief in the focused Session, to its end (a blank Session is not listed, and New session would reuse it). */
async function brief(page: Page, sessionId: string, tag: string): Promise<void> {
  await submitBrief(page, `Design the ${tag}. [os-optics-mock-tag:${tag}]`)
  await rt.waitForTrace(sessionId, r => r.some(x => x.type === 'turn/end'), { timeoutMs: 60_000 })
}

async function newSessionIn(page: Page, ws: WorkspaceHandle): Promise<string> {
  const before = await page.locator('[data-os-optics-workbench]').getAttribute('data-session-id')
  await expandWorkspace(page, ws)
  await page.locator(`[data-row-key="workspace:${ws.workspaceId}"]`).hover()
  await page.locator(`button[aria-label="New session in ${ws.name}"]`).click()
  await leaveSidebar(page)
  const workbench = page.locator('[data-os-optics-workbench]')
  await expect(workbench).not.toHaveAttribute('data-session-id', before ?? '')
  await expect(workbench).not.toHaveAttribute('data-session-id', '')
  return (await workbench.getAttribute('data-session-id'))!
}

async function expectVisibleViewer(page: Page, ws: WorkspaceHandle): Promise<void> {
  await expect(page.locator('[data-os-optics-viewer-frame]')).toHaveAttribute('data-os-optics-viewer-url', ws.viewer.url)
  await expect(page.locator('[data-os-optics-viewer-state]')).toHaveAttribute('data-os-optics-viewer-state', 'connected', { timeout: 20_000 })
  await expect(page.locator('[data-os-optics-viewer-state]')).toHaveAttribute('data-os-optics-viewer-authenticated', 'true', { timeout: 20_000 })
}

async function stubFrame(page: Page, ws: WorkspaceHandle): Promise<Frame> {
  const boundary = await (await page.locator(`[data-os-optics-pool-entry="${ws.viewer.url}"] iframe`).elementHandle())?.contentFrame()
  const frame = boundary?.childFrames()[0]
  if (frame === undefined) throw new Error(`no Viewer frame for ${ws.viewer.url}`)
  return frame
}

/** The scope the stub's Live page shows: the conversation it was given, its state and the case it features. */
const scopeOf = (frame: Frame) => frame.evaluate(() => {
  const s = (window as unknown as { __osViewerStub: { scope(): { session: string | null; lineage: string[]; state: string; case?: string | null } } }).__osViewerStub.scope()
  return { session: s.session, state: s.state, case: s.case ?? null }
})
const publish = (frame: Frame, session: string, caseKey: string) => frame.evaluate(([s, c]) => {
  (window as unknown as { __osViewerStub: { publish(s: string, c: string): unknown } }).__osViewerStub.publish(s!, c!)
}, [session, caseKey])
/** The sessions every `os-optics.select` a workspace's Viewer received named, in order. */
const selectSessions = (ws: WorkspaceHandle) => ws.viewer.reports()
  .filter(r => r.kind === 'received' && (r.message as { type?: string }).type === 'os-optics.select')
  .map(r => (r.message as { session?: string }).session)

async function expectScope(page: Page, frame: Frame, want: { session: string; state: string; case: string | null }): Promise<void> {
  await expect.poll(() => scopeOf(frame), { timeout: 20_000 }).toEqual(want)
  const root = page.locator('[data-os-optics-workbench]')
  await expect(root).toHaveAttribute('data-os-optics-scope', want.state)
  if (want.case === null) await expect(page.locator('[data-os-optics-selection]')).toHaveCount(0)
  else await expect(page.locator('[data-os-optics-selection]')).toHaveAttribute('data-os-optics-selection', want.case)
}

/** A finished Session created through the API (setup only; focus always changes through the UI). */
async function finishedSession(ws: WorkspaceHandle, tag: string): Promise<string> {
  const { sessionId } = await rt.api('session', 'create', { workspaceId: ws.workspaceId })
  await rt.api('session', 'prompt', { requestId: randomUUID(), sessionId, mode: 'queue', content: [{ type: 'text', text: `Survey the bench. [os-optics-mock-tag:${tag}]` }] })
  await rt.waitForTrace(sessionId, r => r.some(x => x.type === 'turn/end'), { timeoutMs: 60_000 })
  return sessionId
}

// ---- scenarios ----

test('A -> B waiting -> B published -> A -> B: the Live view shows the focused conversation\'s design only', async ({ page }) => {
  const ws = primary()
  await openWorkbench(page, rt)
  const a = await newSessionIn(page, ws)
  await expectVisibleViewer(page, ws)
  await brief(page, a, 'expander')
  const frame = await stubFrame(page, ws)
  // A's expansion case is published and shown as A's.
  await expect.poll(() => scopeOf(frame).then(s => s.session)).toBe(a)
  await publish(frame, a, 'expansion')
  await expectScope(page, frame, { session: a, state: 'own', case: 'expansion' })
  await expect(page.locator('[data-os-optics-unscoped]')).toHaveCount(0)

  // New session B in the same workspace: it waits for its own first visualization; A's result is not presented as B's.
  const b = await newSessionIn(page, ws)
  await expectVisibleViewer(page, ws)
  await expectScope(page, frame, { session: b, state: 'waiting', case: null })
  await brief(page, b, 'relay')
  await expectScope(page, frame, { session: b, state: 'waiting', case: null })

  // B publishes: its own design replaces the waiting state.
  await publish(frame, b, 'relay')
  await expectScope(page, frame, { session: b, state: 'own', case: 'relay' })

  // Back to A: A's design as it was. And to B again.
  await focusSession(page, ws, a)
  await expectVisibleViewer(page, ws)
  await expectScope(page, frame, { session: a, state: 'own', case: 'expansion' })
  await focusSession(page, ws, b)
  await expectVisibleViewer(page, ws)
  await expectScope(page, frame, { session: b, state: 'own', case: 'relay' })

  // Every focus named its Session, in order (repeats only for re-sent contexts).
  const named = selectSessions(ws).filter((s, i, all) => i === 0 || s !== all[i - 1])
  expect(named.slice(-4)).toEqual([a, b, a, b])
  // A finished Session focused from the list names itself too.
  const c = await finishedSession(ws, 'finished-c')
  await focusSession(page, ws, c)
  await expectVisibleViewer(page, ws)
  await expectScope(page, frame, { session: c, state: 'waiting', case: null })
})

test('cross-workspace: each workspace\'s Viewer hears only its own Sessions and keeps their designs', async ({ page }) => {
  const ws = primary()
  await openWorkbench(page, rt)
  const mine = await finishedSession(ws, 'telescope')
  await focusSession(page, ws, mine)
  await expectVisibleViewer(page, ws)
  const frame = await stubFrame(page, ws)
  await publish(frame, mine, 'telescope')
  await expectScope(page, frame, { session: mine, state: 'own', case: 'telescope' })

  // A Session in the other workspace: that workspace's Viewer, waiting for its design; the first Viewer never hears it.
  const theirs = await newSessionIn(page, other)
  await expectVisibleViewer(page, other)
  await brief(page, theirs, 'spectrometer')
  const otherFrame = await stubFrame(page, other)
  await expectScope(page, otherFrame, { session: theirs, state: 'waiting', case: null })
  expect(selectSessions(ws)).not.toContain(theirs)
  expect(selectSessions(other)).not.toContain(mine)
  await publish(otherFrame, theirs, 'spectrometer')
  await expectScope(page, otherFrame, { session: theirs, state: 'own', case: 'spectrometer' })

  // Back: the first workspace's design, unchanged.
  await focusSession(page, ws, mine)
  await expectVisibleViewer(page, ws)
  await expectScope(page, frame, { session: mine, state: 'own', case: 'telescope' })
  await focusSession(page, other, theirs)
  await expectVisibleViewer(page, other)
  await expectScope(page, otherFrame, { session: theirs, state: 'own', case: 'spectrometer' })
})

test('an earlier Live page without scope is labelled as showing every design of the workspace', async ({ browser }) => {
  await rt.restartViewer({ capabilities: ['layout', 'examples'], page: 'live' })
  rt.writeViewerEndpoint()
  try {
    for (const [locale, dict] of [['en-US', headerEn], ['zh-CN', headerZh]] as const) {
      const page = await openPage(browser, locale)
      try {
        await openWorkbench(page, rt)
        await focusSession(page, primary(), await finishedSession(primary(), `chip-${locale}`))
        await expectVisibleViewer(page, primary())
        const chip = page.locator('[data-os-optics-unscoped]')
        await expect(chip).toBeVisible()
        await expect(chip).toHaveText(dict['viewer.unscoped'])
        await expect(chip).toHaveAttribute('title', dict['viewer.unscopedHint'])
      } finally {
        await page.context().close()
      }
    }
  } finally {
    await rt.restartViewer({ capabilities: LIVE_CAPABILITIES, page: 'live' })
    rt.writeViewerEndpoint()
  }
  // With the capability again: no chip.
  const page = await openPage(browser, 'en-US')
  try {
    await openWorkbench(page, rt)
    await focusSession(page, primary(), await finishedSession(primary(), 'chip-scoped'))
    await expectVisibleViewer(page, primary())
    await expect(page.locator('[data-os-optics-workbench]')).toHaveAttribute('data-os-optics-scope', 'waiting')
    await expect(page.locator('[data-os-optics-unscoped]')).toHaveCount(0)
  } finally {
    await page.context().close()
  }
})

async function openPage(browser: Browser, locale: string): Promise<Page> {
  const context = await browser.newContext({ locale, viewport: { width: 1400, height: 900 } })
  return context.newPage()
}
