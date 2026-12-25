/**
 * A start that names a folder (`launch.sh --workspace DIR`), against the real pinned runtime: the link the launcher
 * opens carries `#os-optics-open=<workspace id>.<start>` over the runtime's own sign-in redirect (named-start.ts).
 */
import { randomUUID } from 'node:crypto'
import { expect, test, type Page } from '@playwright/test'
import { leaveSidebar, openWorkbench, startRuntime, type Runtime } from './support.ts'

interface Added { readonly name: string; readonly path: string; readonly workspaceId: string }
type NamedRuntime = Runtime & { addWorkspace(options: { name: string }): Promise<Added> }

let rt: NamedRuntime
test.beforeAll(async () => { rt = await startRuntime('named-start') as NamedRuntime })
test.afterAll(async () => { await rt?.stop() })

const workbench = (page: Page) => page.locator('[data-os-optics-workbench]')
const shows = async (page: Page, sessionId: string): Promise<void> => {
  await expect(workbench(page)).toHaveAttribute('data-session-id', sessionId, { timeout: 30_000 })
}
/** What the page shows once nothing moves it any more: a late jump would come within this time. */
const staysOn = async (page: Page, sessionId: string): Promise<void> => {
  await shows(page, sessionId)
  await page.waitForTimeout(1500)
  await shows(page, sessionId)
}
const named = (ws: { workspaceId: string }): string => `${rt.url}#os-optics-open=${ws.workspaceId}.${randomUUID()}`

async function conversation(workspaceId: string, text: string): Promise<string> {
  const { sessionId } = await rt.api('session', 'create', { workspaceId })
  await rt.api('session', 'prompt', { requestId: randomUUID(), sessionId, mode: 'queue', content: [{ type: 'text', text }] })
  await rt.waitForTrace(sessionId, r => r.some(x => x.type === 'turn/end'), { timeoutMs: 60_000 })
  return sessionId
}

async function pick(page: Page, workspaceId: string, sessionId: string): Promise<void> {
  const row = page.locator(`[data-row-key="workspace:${workspaceId}"]`)
  await expect(row).toBeVisible({ timeout: 20_000 })
  if (await row.getAttribute('aria-expanded') === 'false') await row.click()
  await page.locator(`[data-row-key="session:${sessionId}"]`).click()
  await leaveSidebar(page)
  await shows(page, sessionId)
}

test('a named start opens that workspace once and leaves every other page where it is', async ({ browser }) => {
  test.setTimeout(240_000)
  const home = rt.registration.workspace.workspaceId
  const b = await rt.addWorkspace({ name: 'collimator' })
  const empty = await rt.addWorkspace({ name: 'expander' })
  const older = await conversation(b.workspaceId, 'Survey the bench.')
  const latest = await conversation(b.workspaceId, 'Survey the bench again.')
  const inA = await conversation(home, 'Survey the first bench.')

  const context = await browser.newContext({ locale: 'en-US', viewport: { width: 1400, height: 860 } })
  const first = await context.newPage()
  await openWorkbench(first, rt, { viewer: 'any' })
  await pick(first, home, inA)

  // The browser would restore the conversation in A; the start names B.
  const link = named(b)
  const page = await context.newPage()
  await page.goto(link)
  await staysOn(page, latest)
  expect(page.url()).toBe(`${rt.origin}/`)
  await shows(first, inA) // the tab that was open keeps its conversation

  // The user moves on: a reload, a second tab and the same link again (the browser's history) do not go back to B.
  await pick(page, home, inA)
  await page.reload()
  await staysOn(page, inA)
  const second = await context.newPage()
  await second.goto(rt.url)
  await staysOn(second, inA)
  await second.goto(link)
  await staysOn(second, inA)

  // A restored conversation of the named workspace is kept, also when it is not the most recent one.
  await pick(second, b.workspaceId, older)
  await second.goto('about:blank')
  await second.goto(named(b))
  await staysOn(second, older)

  // A workspace without a conversation gets a new one, which the next named start keeps too.
  await page.goto('about:blank')
  await page.goto(named(empty))
  await expect(page.locator('[data-os-optics-context]')).toHaveAttribute('title', new RegExp(`${empty.name}$`), { timeout: 30_000 })
  const fresh = (await workbench(page).getAttribute('data-session-id'))!
  expect([inA, older, latest]).not.toContain(fresh)
  await page.reload()
  await staysOn(page, fresh)

  // The browser is still restoring that unsent conversation (a request to the Host) when the next start names B.
  await page.goto('about:blank')
  await page.goto(named(b))
  await staysOn(page, latest)

  // B's unsent new conversation is what the browser shows last: kept, although B has others.
  const row = page.locator(`[data-row-key="workspace:${b.workspaceId}"]`)
  await row.hover()
  await page.locator(`button[aria-label="New session in ${b.name}"]`).click()
  await expect(workbench(page)).not.toHaveAttribute('data-session-id', latest) // the page showed B before the click too
  await expect(page.locator('[data-os-optics-context]')).toHaveAttribute('title', new RegExp(`${b.name}$`))
  const blank = (await workbench(page).getAttribute('data-session-id'))!
  expect([older, latest]).not.toContain(blank)
  await page.goto('about:blank')
  await page.goto(named(b))
  await staysOn(page, blank)
  await context.close()
})
