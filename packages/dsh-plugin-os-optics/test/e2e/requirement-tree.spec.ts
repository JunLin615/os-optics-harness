/**
 * The requirement tree as the user sees it, on a real `dsh web` runtime with the plugin's own Host (no stand-in route),
 * the deterministic mock model and the Viewer stub (announcing `design-scope`): the four scenarios of the plan
 * (section 2.4).
 *
 * | Scenario | In the page |
 * |---|---|
 * | 1. One conversation, one requirement | nothing to choose in an empty workspace; after the first change the header names the requirement the assistant named, on solution s1, and the Viewer is told it |
 * | 4. One conversation, several requirements | the assistant starts another requirement: the chat shows one marker line, the header follows, the Viewer's select names the new requirement |
 * | 2. Several conversations, one requirement | a second conversation runs read-only until it chooses: its first write is blocked and the result carries the choice; it continues the requirement on its own solution: the header shows the same requirement and that solution |
 * | 3. Several conversations, several requirements | an unbound conversation shows "Choose requirement"; the user starts a new one there, and the assistant's first write lands in it without a refusal |
 * | The person settles the choice | the assistant's writes are blocked (read-only) until a requirement is chosen; the line over the chat offers the requirements by name; one click binds the conversation while it works, the assistant is told, and its next write lands there |
 *
 * The scripted assistant is the mock model's per-conversation script (`scriptMarker`). Files are read from the
 * runtime's workspace; nothing outside the run root is touched.
 */
import { test, expect, type Page } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { leaveSidebar, openWorkbench, startRuntime, submitBrief, type Runtime } from './support.ts'
// @ts-expect-error -- plain ESM fixture without declarations
import { scriptMarker } from '../fixtures/mock-model/server.mjs'
import { designBindingEn } from '../../src/client/design-binding-locales.ts'

test.describe.configure({ mode: 'serial' })
test.setTimeout(240_000)

let rt: Runtime
test.beforeAll(async () => {
  rt = await startRuntime('requirement-tree')
  await rt.restartViewer({ capabilities: ['scope', 'design-scope', 'layout'], page: 'live' })
  rt.writeViewerEndpoint()
})
test.afterAll(async () => { await rt?.stop() })

const SWITCH_KIND = 'os-optics-requirement-switch'
const control = (page: Page) => page.locator('[data-os-optics-header] [data-os-optics-design-binding]')
const title = (page: Page) => control(page).locator('[data-os-optics-design-title]')
const solutionTag = (page: Page) => control(page).locator('[data-os-optics-design-solution]')
const chat = (page: Page) => page.locator('[data-os-optics-chat]')
const menu = (page: Page) => page.locator('[data-os-optics-design-menu]')
const selects = () => rt.viewer.reports()
  .filter(r => r.kind === 'received' && (r.message as { type?: string }).type === 'os-optics.select')
  .map(r => r.message as { session?: string; design?: string | null; scope?: string })
const sh = (command: string) => ({ tool: 'bash', args: { description: 'OS Optics design step', command } })
const requirement = (args: Record<string, string>) => ({ tool: 'requirement', args })
/** What a command's result gets when the read-only sandbox blocked a write of a conversation that has not chosen. */
const BLOCKED = '[os-optics: this conversation has not chosen a requirement, so its commands run read-only; the write above was blocked]'
const WRITE = sh('printf \'{"v":1}\\n\' > project.json && echo "WROTE:$DSH_OSO_DESIGN_ID:$DSH_OSO_DESIGN_VARIANT:"')

interface Bound { design: string | undefined; solution: string | undefined; name: string | undefined }
/** The focused conversation's binding, as the workbench holds it. */
async function bound(page: Page): Promise<Bound> {
  return await page.evaluate(() => {
    const view = globalThis.__OS_OPTICS_WORKBENCH__!.designBinding()
    return view.state === 'ready'
      ? { design: view.binding?.design, solution: view.binding?.variant, name: view.design?.title }
      : { design: undefined, solution: undefined, name: undefined }
  })
}

/** The registrations of the runtime's workspace, oldest first. */
function requirements(): any[] {
  const dir = join(rt.workspace, '.os-optics', 'designs')
  if (!existsSync(dir)) return []
  return readdirSync(dir).map(id => JSON.parse(readFileSync(join(dir, id, 'design.json'), 'utf8')))
    .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)))
}

/** Tool result texts of a conversation's trace, of one tool. */
function results(sessionId: string, tool: string): string[] {
  const trace = rt.sessionTrace(sessionId) as { type: string; data?: any }[]
  const calls = new Map<string, string>()
  for (const r of trace) if (r.type === 'tool/call') calls.set(r.data?.callId, r.data?.name)
  return trace.filter(r => r.type === 'tool/result' && calls.get(r.data?.message?.toolCallId) === tool)
    .map(r => (r.data?.message?.content ?? []).map((c: { text?: string }) => c.text ?? '').join(''))
}
const markers = (sessionId: string): string[] => (rt.sessionTrace(sessionId) as { type: string; data?: any }[])
  .filter(r => r.type === 'user/message' && r.data?.source?.kind === SWITCH_KIND).map(r => String(r.data.source.summary))

/** A conversation the page does not show yet: created and prompted through the runtime's API. */
async function background(text: string, steps: unknown[][], final: string): Promise<string> {
  const { sessionId } = await rt.api('session', 'create', { workspaceId: rt.registration.workspace.workspaceId })
  if (steps.length > 0) {
    await rt.api('session', 'prompt', { requestId: randomUUID(), sessionId, mode: 'queue', content: [{ type: 'text', text: `${text} ${scriptMarker({ steps, final })}` }] })
    await rt.waitForTrace(sessionId, t => t.some(r => r.type === 'turn/end') && JSON.stringify(t).includes(final), { timeoutMs: 120_000 })
  }
  return sessionId
}

/** Switch the page to a conversation with the host's session row. */
async function focus(page: Page, sessionId: string): Promise<void> {
  const workspace = page.locator(`[data-row-key="workspace:${rt.registration.workspace.workspaceId}"]`)
  await expect(workspace).toBeVisible()
  if (await workspace.getAttribute('aria-expanded') === 'false') await workspace.click()
  await page.locator(`[data-row-key="session:${sessionId}"]`).click()
  await leaveSidebar(page)
  await expect(page.locator('[data-os-optics-workbench]')).toHaveAttribute('data-session-id', sessionId)
}

let firstRequirement = ''

test('scenarios 1 and 4: the first change creates the requirement the assistant names; a switch shows in the chat and the Viewer follows', async ({ page }) => {
  const session = await openWorkbench(page, rt)
  // An empty workspace: nothing to choose, nothing in the header.
  await page.waitForTimeout(1500)
  await expect(control(page)).toHaveCount(0)
  await expect.poll(() => selects().at(-1)).toMatchObject({ session, design: null, scope: 'conversation' })

  // ---- scenario 1 ----
  await submitBrief(page, `Design a 2x beam expander for 780 nm. ${scriptMarker({
    steps: [[WRITE], [requirement({ action: 'rename', name: '780 nm 2x beam expander', statement: '2x beam expander, 780 nm, 3 mm input beam' })]], final: 'S1 DONE.' })}`)
  await expect(chat(page).getByText('S1 DONE.')).toBeVisible({ timeout: 90_000 })
  await expect(title(page)).toHaveText('780 nm 2x beam expander', { timeout: 30_000 })
  await expect(solutionTag(page)).toHaveText(`${designBindingEn['binding.solution']} s1`)
  const first = await bound(page)
  expect(first.design).toMatch(/^d-[0-9a-f]{12}$/)
  firstRequirement = first.design!
  expect(results(session, 'bash')[0]).toContain(`WROTE:${first.design}:s1:`)
  expect(results(session, 'bash').join('\n')).not.toContain('has not chosen a requirement')
  const [record] = requirements()
  expect([record.id, record.name, record.requirement, record.created_by.root]).toEqual([first.design, '780 nm 2x beam expander', '2x beam expander, 780 nm, 3 mm input beam', session])
  expect(readFileSync(join(rt.workspace, ...record.workdir.split('/'), 's1', 'project.json'), 'utf8')).toBe('{"v":1}\n')
  expect(markers(session)).toEqual([])
  // The Viewer is told the conversation's requirement.
  await expect.poll(() => selects().at(-1)).toMatchObject({ session, design: first.design, scope: 'design' })
  // The header's words: the requirement and its solution; the menu edits its name and statement.
  await control(page).click()
  await expect(menu(page).locator('[data-os-optics-design-action="rename"]')).toContainText(designBindingEn['binding.rename'])
  await menu(page).locator('[data-os-optics-design-action="rename"]').click()
  await expect(menu(page).locator('[data-os-optics-design-input="spec"]')).toHaveValue('2x beam expander, 780 nm, 3 mm input beam')
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await expect(menu(page)).toHaveCount(0)

  // ---- scenario 4: the user raises another requirement in the same conversation ----
  await submitBrief(page, `Now something else: a telescope objective. ${scriptMarker({
    steps: [[requirement({ action: 'new', name: '200 mm F/8 objective', statement: 'Achromatic objective, f = 200 mm, F/8' })], [WRITE]], final: 'S4 DONE.' })}`)
  await expect(chat(page).getByText('S4 DONE.')).toBeVisible({ timeout: 90_000 })
  await expect(title(page)).toHaveText('200 mm F/8 objective', { timeout: 30_000 })
  const second = await bound(page)
  expect(second.design).not.toBe(first.design)
  expect(results(session, 'bash').at(-1)).toContain(`WROTE:${second.design}:s1:`)
  // The switch is shown: one line over the chat, in the workbench's language, until the user closes it. (The transcript
  // records the same words as a marker beside the call that switched; the compact transcript folds that with the turn's
  // work, so the line over the chat is what stays in view.)
  expect(markers(session)).toEqual(['Now working on requirement "200 mm F/8 objective", solution s1'])
  await expect(chat(page).locator('[data-context-summary]').filter({ hasText: 'Now working on requirement "200 mm F/8 objective"' })).toHaveCount(1)
  const line = page.locator('[data-os-optics-requirement-switch]')
  await expect(line).toBeVisible()
  await expect(line).toHaveAttribute('data-os-optics-requirement-switch', 'requirement')
  await expect(line.locator('.osw-switch-text')).toHaveText(designBindingEn['binding.switched.requirement'].replace('{name}', '200 mm F/8 objective').replace('{solution}', 's1'))
  await line.locator('[data-os-optics-requirement-switch-close]').click()
  await expect(line).toHaveCount(0)
  // The Viewer follows: its select names the new requirement.
  await expect.poll(() => selects().at(-1), { timeout: 30_000 }).toMatchObject({ session, design: second.design, scope: 'design' })
  expect(requirements().map(r => r.name)).toEqual(['780 nm 2x beam expander', '200 mm F/8 objective'])
})

test('scenario 2: a second conversation is refused until it chooses, continues the requirement on its own solution; the header shows both', async ({ page }) => {
  expect(firstRequirement).not.toBe('')
  const other = await background('Continue the beam expander with an aspheric lens.', [
    [WRITE],
    [requirement({ action: 'continue', requirement: firstRequirement })],
    [requirement({ action: 'solution', solution: 'asphere', from: 'requirement' })],
    [WRITE],
  ], 'S2 DONE.')
  const ran = results(other, 'bash')
  expect(ran).toHaveLength(2)
  expect(ran[0]).toContain('[sandbox: file access denied under read-only mode]')
  expect(ran[0]).toContain(BLOCKED)
  expect(ran[0]).not.toContain('WROTE:')
  expect(ran[0]).not.toContain('escalation available')
  expect(ran[0]).toContain(`${firstRequirement} "780 nm 2x beam expander": 2x beam expander, 780 nm, 3 mm input beam [`)
  expect(ran[0]).toContain('`requirement` {"action":"continue","requirement":"<id from the list>"}')
  expect(ran[1]).toContain(`WROTE:${firstRequirement}:asphere:`)
  expect(requirements()).toHaveLength(2)
  expect(markers(other)).toEqual(['Switched to solution asphere of requirement "780 nm 2x beam expander"'])
  // In the page: the same requirement, its own solution; the Viewer is told that requirement.
  await openWorkbench(page, rt)
  await focus(page, other)
  await expect(title(page)).toHaveText('780 nm 2x beam expander', { timeout: 30_000 })
  await expect(solutionTag(page)).toHaveText(`${designBindingEn['binding.solution']} asphere`)
  await expect.poll(() => selects().at(-1), { timeout: 30_000 }).toMatchObject({ session: other, design: firstRequirement, scope: 'design' })
  const record = requirements().find(r => r.id === firstRequirement)
  expect(readFileSync(join(rt.workspace, ...record.workdir.split('/'), 'asphere', 'project.json'), 'utf8')).toBe('{"v":1}\n')
})

test('scenario 3: an unbound conversation shows "Choose requirement"; the user starts a new one, and the assistant writes there without a refusal', async ({ page }) => {
  const fresh = await background('', [], '')
  await openWorkbench(page, rt)
  await focus(page, fresh)
  // Unbound in a workspace with requirements: the quiet control, in the new words.
  await expect(control(page)).toHaveAttribute('data-os-optics-design-binding', 'unbound', { timeout: 30_000 })
  await expect(control(page)).toHaveText(designBindingEn['binding.none'])
  await control(page).click()
  // Continue offers the workspace's requirements by name.
  await menu(page).locator('[data-os-optics-design-action="continue"]').click()
  await expect(menu(page).locator('[data-os-optics-design-option]')).toHaveCount(2)
  await expect(menu(page)).toContainText('780 nm 2x beam expander')
  await expect(menu(page)).toContainText('200 mm F/8 objective')
  await menu(page).locator('[data-os-optics-design-cancel]').click()
  // A new requirement, typed by the user.
  await menu(page).locator('[data-os-optics-design-action="new"]').click()
  await menu(page).locator('[data-os-optics-design-input="title"]').fill('Bench relay')
  await menu(page).locator('[data-os-optics-design-input="spec"]').fill('1:1 relay for the bench\n532 nm')
  await menu(page).locator('[data-os-optics-design-create]').click()
  await expect(title(page)).toHaveText('Bench relay', { timeout: 30_000 })
  await expect(solutionTag(page)).toHaveText(`${designBindingEn['binding.solution']} s1`)
  const mine = await bound(page)
  expect([firstRequirement, undefined]).not.toContain(mine.design)
  // The assistant's first write in this conversation: no question, it lands in the user's requirement.
  await submitBrief(page, `Start the relay. ${scriptMarker({ steps: [[WRITE]], final: 'S3 DONE.' })}`)
  await expect(chat(page).getByText('S3 DONE.')).toBeVisible({ timeout: 90_000 })
  const ran = results(fresh, 'bash')
  expect(ran).toHaveLength(1)
  expect(ran[0]).toContain(`WROTE:${mine.design}:s1:`)
  const record = requirements().find(r => r.id === mine.design)
  expect([record.name, record.requirement, record.created_by.root]).toEqual(['Bench relay', '1:1 relay for the bench\n532 nm', fresh])
  expect(requirements()).toHaveLength(3)
  expect(markers(fresh)).toEqual([])
  await expect.poll(() => selects().at(-1), { timeout: 30_000 }).toMatchObject({ session: fresh, design: mine.design, scope: 'design' })
})

test('the choice in the line over the chat: the assistant is refused until a requirement is chosen; one click on a name binds the conversation while it works, and the assistant is told', async ({ page }) => {
  expect(firstRequirement).not.toBe('')
  const fresh = await background('', [], '')
  await openWorkbench(page, rt)
  await focus(page, fresh)
  await expect(control(page)).toHaveAttribute('data-os-optics-design-binding', 'unbound', { timeout: 30_000 })
  const line = page.locator('[data-os-optics-requirement-choice]')
  // Nobody was refused yet: no line.
  await expect(line).toHaveCount(0)
  // The assistant writes without choosing (blocked: it runs read-only), then thinks for a while; meanwhile the person answers in the line.
  await submitBrief(page, `Continue the beam expander with a second solution. ${scriptMarker({ steps: [
    [WRITE],
    [{ ...requirement({ action: 'current' }), delayMs: 30_000 }],
    [WRITE],
  ], final: 'S5 DONE.' })}`)
  await expect(line).toBeVisible({ timeout: 20_000 })
  await expect(line.locator('.osw-switch-text')).toHaveText(designBindingEn['binding.choice.ask'])
  await expect(line.locator('[data-os-optics-requirement-choice-option]')).toHaveCount(3)
  await expect(line.locator('[data-os-optics-requirement-choice-new]')).toHaveText(designBindingEn['binding.choice.new'])
  expect(await line.innerText()).not.toMatch(/d-[0-9a-f]{12}/)
  // One click on the name: the existing route binds the conversation although it is working.
  await line.locator('[data-os-optics-requirement-choice-option]', { hasText: '780 nm 2x beam expander' }).click()
  await expect(title(page)).toHaveText('780 nm 2x beam expander', { timeout: 15_000 })
  await expect(line).toHaveCount(0)
  const chosen = await bound(page)
  expect(chosen.design).toBe(firstRequirement)
  // The assistant's next step brings it the switch notice, and its write lands in the chosen requirement.
  await expect(chat(page).getByText('S5 DONE.')).toBeVisible({ timeout: 120_000 })
  const ran = results(fresh, 'bash')
  expect(ran).toHaveLength(2)
  expect(ran[0]).toContain(BLOCKED)
  expect(ran[0]).not.toContain('WROTE:')
  expect(ran[1]).toContain(`WROTE:${firstRequirement}:${chosen.solution}:`)
  expect(markers(fresh)).toEqual([`Now working on requirement "780 nm 2x beam expander", solution ${chosen.solution}`])
  const notice = (rt.sessionTrace(fresh) as { type: string; data?: any }[]).find(r => r.type === 'user/message' && r.data?.source?.kind === SWITCH_KIND)
  expect(JSON.stringify(notice?.data?.content ?? [])).toContain('The user chose this in the workbench.')
  expect(requirements()).toHaveLength(3)
  await expect.poll(() => selects().at(-1), { timeout: 30_000 }).toMatchObject({ session: fresh, design: firstRequirement, scope: 'design' })
})
