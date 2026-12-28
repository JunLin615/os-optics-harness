/**
 * The conversation's requirement in the workbench, as the user sees it:
 *
 * - the header names the focused conversation's requirement by its name and its solution, and its menu continues
 *   another requirement, starts a new one, starts another solution from the current one, edits the name and statement
 *   and browses every requirement in the Viewer; a refusal (the conversation is working) reads as a sentence; ids and
 *   paths are never shown; an unbound conversation shows a quiet "Choose requirement" only when the workspace has
 *   requirements to continue, and a runtime without the route shows nothing;
 * - a Viewer that announces `design-scope` gets the bound requirement and the scope in `os-optics.select` (`workspace`
 *   while browsing); an earlier Viewer gets the earlier select only;
 * - the Command Center shows the lead's activity before the first scene, from the Host's status answer, and Chat Only
 *   shows nothing (it has no Viewer pool).
 *
 * The Host's design-binding route belongs to another lane: it is answered here by a page route (`page.route`) that
 * speaks the contract (`src/design-binding-contract.ts`), so only the workbench is under test.
 */
import { test, expect, type Page, type Route } from '@playwright/test'
import { openWorkbench, startRuntime, submitBrief, type Runtime } from './support.ts'
// @ts-expect-error -- plain ESM fixture without declarations
import { scriptMarker } from '../fixtures/mock-model/server.mjs'
import { designBindingEn, designBindingZh } from '../../src/client/design-binding-locales.ts'

test.describe.configure({ mode: 'serial' })
test.setTimeout(180_000)

const D1 = 'd-0123456789ab'
const D2 = 'd-ba9876543210'
const D3 = 'd-00000000c0de'
const SCHEMA = { schema: 'os-optics.design-binding', v: 1 }

interface Design { id: string; title: string; spec: string; status: string }


/** A contract-speaking stand-in for the Host route: one conversation state per root, every request recorded. */
function fakeHost(initial: { design?: Design; variant?: string; designs?: Design[] } = {}) {
  const designs: Design[] = initial.designs ?? [
    { id: D1, title: '50 mm portrait lens', spec: 'f = 50 mm, F/1.4', status: 'idle' },
    { id: D2, title: 'Relay for the bench', spec: '', status: 'idle' },
  ]
  let bound: Design | undefined = initial.design
  let variant: string | undefined = initial.variant
  let origin = 'user'
  let busy = false
  /** The runtime's last resort registers this requirement just before the next action arrives. */
  let settling: Design | undefined
  /** The assistant is refused every write until a requirement is chosen (the Host's `choice`). */
  let choice: { refusals: number; limit: number } | undefined
  const requests: Record<string, unknown>[] = []
  const summary = (d: Design) => ({ ...d, updated_at: '2026-12-17T10:00:00Z', source: null })
  const state = (kind: string, root: string) => ({
    ...SCHEMA, kind, rootSessionId: root,
    ...(bound === undefined ? {} : {
      binding: { workspace: '/w', design: bound.id, origin, bound_at: '2026-12-17T10:00:00Z', ...(variant === undefined ? {} : { variant }) },
      design: summary(bound),
    }),
    ...(bound === undefined && choice !== undefined ? { choice } : {}),
  })
  const handler = async (route: Route) => {
    const request = route.request().postDataJSON() as Record<string, unknown>
    requests.push(request)
    const root = String(request.rootSessionId)
    const json = (status: number, body: unknown) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })
    if (busy && request.action !== 'status' && request.action !== 'list') {
      return json(409, { ...SCHEMA, error: { code: 'DESIGN_BUSY', message: 'busy' } })
    }
    if (settling !== undefined && request.action !== 'status' && request.action !== 'list') {
      designs.push(bound = settling)
      settling = undefined
      variant = 's1'
      origin = 'auto'
      return json(409, { ...state('continue', root), error: { code: 'CHOICE_SETTLED', message: 'settled' } })
    }
    switch (request.action) {
      case 'status': return json(200, state('status', root))
      case 'list': return json(200, { ...state('list', root), designs: designs.map(summary) })
      case 'continue': {
        bound = designs.find(d => d.id === request.design)
        variant = undefined
        origin = 'user'
        return bound === undefined ? json(404, { ...SCHEMA, error: { code: 'DESIGN_NOT_FOUND', message: 'x' } }) : json(200, state('continue', root))
      }
      case 'new': {
        // Without a name: the person's "Start a new requirement" (the Host names it from the first message).
        bound = { id: D3, title: request.name === undefined ? 'Named from the first message' : String(request.name), spec: String(request.statement ?? ''), status: 'active' }
        designs.push(bound)
        variant = undefined
        origin = 'user'
        return json(200, state('new', root))
      }
      case 'solution': variant = 'variant-1'; return json(200, state('solution', root))
      case 'rename': {
        // As the Host: the requirement the request names (the bound one when it names none).
        const target = request.design === undefined ? bound : designs.find(d => d.id === request.design)
        if (target === undefined) return json(404, { ...SCHEMA, error: { code: 'DESIGN_NOT_FOUND', message: 'x' } })
        target.title = String(request.name)
        target.spec = String(request.statement ?? '')
        return json(200, state('rename', root))
      }
      default: return json(400, { ...SCHEMA, error: { code: 'DESIGN_INVALID', message: 'x' } })
    }
  }
  return {
    handler, requests, designs,
    setBusy: (on: boolean) => { busy = on },
    settleNext: (design: Design) => { settling = design },
    actions: () => requests.filter(r => r.action !== 'status'),
    /** The conversation has no requirement and its assistant is refused until one is chosen (or not: `undefined`). */
    ask: (pending: { refusals: number; limit: number } | undefined) => {
      bound = undefined
      variant = undefined
      choice = pending
    },
    /** The conversation's binding changes outside the page: the assistant's own switch, or the runtime's registration. */
    bind: (design: Design, solution: string, by: 'agent' | 'auto' | 'user') => {
      if (!designs.includes(design)) designs.push(design)
      bound = design
      variant = solution
      origin = by
    },
  }
}

let rt: Runtime

test.beforeAll(async () => {
  rt = await startRuntime('design-binding')
  await rt.restartViewer({ capabilities: ['scope', 'design-scope', 'layout'], page: 'live' })
  rt.writeViewerEndpoint()
})
test.afterAll(async () => { await rt?.stop() })

const control = (page: Page) => page.locator('[data-os-optics-header] [data-os-optics-design-binding]')
const selects = () => rt.viewer.reports()
  .filter(r => r.kind === 'received' && (r.message as { type?: string }).type === 'os-optics.select')
  .map(r => r.message as { session?: string; design?: string | null; scope?: string })

test('no route (an earlier Host): nothing in the header', async ({ page }) => {
  // An earlier Host has no design-binding route (404): the control stays away, and so does any error.
  await page.route('**/api/os-optics.design-binding', route => route.fulfill({ status: 404, contentType: 'text/plain', body: 'not found' }))
  await openWorkbench(page, rt)
  await page.waitForTimeout(2500)
  await expect(control(page)).toHaveCount(0)
  expect(await page.evaluate(() => globalThis.__OS_OPTICS_WORKBENCH__!.designBinding().state)).toBe('hidden')
})

test('unbound in a workspace with no requirement: nothing in the header (no setup step); the Viewer is told there is none', async ({ page }) => {
  const host = fakeHost({ designs: [] })
  await page.route('**/api/os-optics.design-binding', host.handler)
  const session = await openWorkbench(page, rt)
  await expect.poll(() => host.requests.some(r => r.action === 'list')).toBe(true)
  await page.waitForTimeout(1000)
  await expect(control(page)).toHaveCount(0)
  await expect.poll(() => selects().at(-1)).toMatchObject({ session, design: null, scope: 'conversation' })
})

test('bound: the name and the solution in the header, the menu\'s choices reach the Host, a refusal reads as a sentence, no id is shown', async ({ page }) => {
  const host = fakeHost({ design: { id: D1, title: '50 mm portrait lens', spec: 'f = 50 mm, F/1.4', status: 'idle' } })
  await page.route('**/api/os-optics.design-binding', host.handler)
  const session = await openWorkbench(page, rt)
  await expect(control(page)).toHaveAttribute('data-os-optics-design-binding', 'bound')
  // A binding made before solutions names none: the baseline, shown as the solution main.
  await expect(control(page).locator('[data-os-optics-design-title]')).toHaveText('50 mm portrait lens')
  await expect(control(page).locator('[data-os-optics-design-solution]')).toHaveText(`${designBindingEn['binding.solution']} main`)
  expect(host.requests[0]).toEqual({ action: 'status', rootSessionId: session, locale: 'en' })

  // The Viewer (design-scope) is told the requirement and the default scope.
  await expect.poll(() => selects().at(-1)).toMatchObject({ session, design: D1, scope: 'design' })

  // Continue another requirement: the list offers the other one by its name.
  await control(page).click()
  const menu = page.locator('[data-os-optics-design-menu]')
  await expect(menu).toBeVisible()
  await expect(page.locator('[data-os-optics-header]')).toHaveAttribute('data-os-optics-popover', 'open')
  await menu.locator('[data-os-optics-design-action="continue"]').click()
  await expect(menu.locator('[data-os-optics-design-option]')).toHaveCount(1)
  await expect(menu.locator('[data-os-optics-design-option]')).toContainText('Relay for the bench')
  // A conversation that is working is refused: the binding stays, and the sentence says why.
  host.setBusy(true)
  await menu.locator('[data-os-optics-design-option="0"]').click()
  await expect(menu.locator('[data-os-optics-design-error]')).toHaveText(designBindingEn['binding.error.DESIGN_BUSY'])
  await expect(control(page).locator('[data-os-optics-design-title]')).toHaveText('50 mm portrait lens')
  host.setBusy(false)
  await menu.locator('[data-os-optics-design-option="0"]').click()
  await expect(menu).toHaveCount(0)
  await expect(control(page).locator('[data-os-optics-design-title]')).toHaveText('Relay for the bench')
  await expect.poll(() => selects().at(-1)).toMatchObject({ session, design: D2, scope: 'design' })
  // The switch is said over the chat, until closed.
  const switched = page.locator('[data-os-optics-requirement-switch]')
  await expect(switched.locator('.osw-switch-text')).toHaveText('Now working on requirement "Relay for the bench", solution main')
  await switched.locator('[data-os-optics-requirement-switch-close]').click()
  await expect(switched).toHaveCount(0)

  // Browse all requirements: a Viewer choice only (no binding change), then back.
  await control(page).click()
  await menu.locator('[data-os-optics-design-action="browse"]').click()
  await expect.poll(() => selects().at(-1)).toMatchObject({ session, design: D2, scope: 'workspace' })
  expect(selects().at(-1)).not.toHaveProperty('user_choice')
  await expect(control(page)).toHaveAttribute('data-os-optics-design-browsing', 'true')
  await control(page).click()
  await menu.locator('[data-os-optics-design-action="back"]').click()
  await expect.poll(() => selects().at(-1)).toMatchObject({ session, design: D2, scope: 'design' })

  // New requirement (keyboard for the name): a name and the statement, which may have several lines.
  await control(page).click()
  await expect(menu.locator('[data-os-optics-design-action="new"]')).toContainText(designBindingEn['binding.new'])
  await menu.locator('[data-os-optics-design-action="new"]').click()
  await page.keyboard.type('Wide-field eyepiece')
  await menu.locator('[data-os-optics-design-input="spec"]').fill('60° apparent field\n20 mm eye relief')
  // Refused while the assistant works: the reason is shown and what was typed stays, to send again.
  host.setBusy(true)
  await menu.locator('[data-os-optics-design-create]').click()
  await expect(menu.locator('[data-os-optics-design-error]')).toHaveText(designBindingEn['binding.error.DESIGN_BUSY'])
  await expect(menu.locator('[data-os-optics-design-input="title"]')).toHaveValue('Wide-field eyepiece')
  await expect(menu.locator('[data-os-optics-design-input="spec"]')).toHaveValue('60° apparent field\n20 mm eye relief')
  host.setBusy(false)
  await menu.locator('[data-os-optics-design-create]').click()
  await expect(control(page).locator('[data-os-optics-design-title]')).toHaveText('Wide-field eyepiece')
  // New solution from this one: the header names the solution.
  await control(page).click()
  await expect(menu.locator('[data-os-optics-design-action="solution"]')).toContainText(designBindingEn['binding.copy'])
  await menu.locator('[data-os-optics-design-action="solution"]').click()
  await expect(control(page).locator('[data-os-optics-design-solution]')).toHaveText(`${designBindingEn['binding.solution']} variant-1`)
  // Edit name and statement: the form holds the current ones; saving renames the requirement in the header.
  await control(page).click()
  await menu.locator('[data-os-optics-design-action="rename"]').click()
  await expect(menu.locator('[data-os-optics-design-form="rename"]')).toBeVisible()
  await expect(menu.locator('[data-os-optics-design-input="title"]')).toHaveValue('Wide-field eyepiece')
  await expect(menu.locator('[data-os-optics-design-input="spec"]')).toHaveValue('60° apparent field\n20 mm eye relief')
  await menu.locator('[data-os-optics-design-input="title"]').fill('Eyepiece, 60° field')
  await menu.locator('[data-os-optics-design-create]').click()
  await expect(menu).toHaveCount(0)
  await expect(control(page).locator('[data-os-optics-design-title]')).toHaveText('Eyepiece, 60° field')
  // Escape closes the menu and returns to the control.
  await control(page).click()
  await page.keyboard.press('Escape')
  await expect(menu).toHaveCount(0)
  await expect(control(page)).toBeFocused()

  expect(host.actions().map(r => r.action)).toEqual(['list', 'continue', 'continue', 'new', 'new', 'solution', 'rename'])
  expect(host.actions().every(r => r.rootSessionId === session)).toBe(true)
  expect(host.actions().find(r => r.action === 'new')).toEqual({ action: 'new', name: 'Wide-field eyepiece', statement: '60° apparent field\n20 mm eye relief', rootSessionId: session, locale: 'en' })
  expect(host.actions().find(r => r.action === 'solution')).toEqual({ action: 'solution', from: 'current', rootSessionId: session, locale: 'en' })
  expect(host.actions().find(r => r.action === 'rename')).toEqual({ action: 'rename', design: D3, name: 'Eyepiece, 60° field', statement: '60° apparent field\n20 mm eye relief', rootSessionId: session, locale: 'en' })
  // Ids and paths are data only: never on screen. The words are the new ones: no "design" for the container.
  const header = await page.locator('[data-os-optics-header]').innerText()
  for (const hidden of [D1, D2, D3, '/w']) expect(header).not.toContain(hidden)
  await control(page).click()
  const words = await menu.innerText()
  expect(words).toContain('requirement')
  expect(words).not.toMatch(/design|variant|working copy/i)
  await page.keyboard.press('Escape')
})

test('a requirement the runtime started is said over the chat (not in the minimized pill); the solution stays readable beside a long name; the name form saves into the requirement it was opened for', async ({ page }) => {
  const host = fakeHost()
  await page.route('**/api/os-optics.design-binding', host.handler)
  const session = await openWorkbench(page, rt)
  await expect(control(page)).toHaveAttribute('data-os-optics-design-binding', 'unbound')
  // The assistant wrote again without choosing: the runtime registered a requirement named from the user's message
  // (the longest name there is) and bound the conversation to it. The page re-reads the binding by itself.
  const auto: Design = { id: D3, title: 'Continue the beam expander with an aspheric lens and keep i…', spec: 'Continue the beam expander with an aspheric lens and keep it short', status: 'active' }
  host.bind(auto, 's1', 'auto')
  const line = page.locator('[data-os-optics-requirement-switch]')
  await expect(line).toHaveAttribute('data-os-optics-requirement-switch', 'unanswered', { timeout: 40_000 })
  await expect(line.locator('.osw-switch-text')).toHaveText(designBindingEn['binding.switched.unanswered'].replace('{name}', auto.title).replace('{solution}', 's1'))
  // The header: the name is what gives way; the solution tag is whole, and the tooltip names the solution too.
  const tag = control(page).locator('[data-os-optics-design-solution]')
  await expect(tag).toHaveText(`${designBindingEn['binding.solution']} s1`)
  const fit = await control(page).evaluate((button) => {
    const cut = (el: Element | null): boolean => el !== null && el.scrollWidth > el.clientWidth + 1
    return { tag: cut(button.querySelector('[data-os-optics-design-solution]')), name: cut(button.querySelector('[data-os-optics-design-title]')) }
  })
  expect(fit).toEqual({ tag: false, name: true })
  await expect(control(page)).toHaveAttribute('title', `${designBindingEn['binding.currentHint']}: ${auto.title} · ${designBindingEn['binding.solution']} s1 · ${auto.spec}`)
  // Minimized: the pill stays one row; the line is not in it, and is there again when the chat is opened.
  await page.locator('[data-os-optics-mode-button="minimized"]').click()
  await expect(page.locator('[data-os-optics-workbench]')).toHaveAttribute('data-presentation', 'minimized')
  await expect(line).toBeHidden()
  const pill = await page.locator('[data-os-optics-chat]').boundingBox()
  expect(pill!.height).toBeLessThan(60)
  await page.locator('[data-os-optics-mode-button="docked"]').click()
  await expect(page.locator('[data-os-optics-workbench]')).toHaveAttribute('data-presentation', 'docked')
  await expect(line).toBeVisible()
  await line.locator('[data-os-optics-requirement-switch-close]').click()
  await expect(line).toHaveCount(0)

  // The user opens the name and statement form on this requirement; meanwhile the assistant moves the conversation to
  // another one. Save changes the requirement the form was opened for, not the one the conversation is on now.
  await control(page).click()
  const menu = page.locator('[data-os-optics-design-menu]')
  await menu.locator('[data-os-optics-design-action="rename"]').click()
  await expect(menu.locator('[data-os-optics-design-input="title"]')).toHaveValue(auto.title)
  host.bind(host.designs.find(d => d.id === D1)!, 'main', 'agent')
  await expect(control(page).locator('[data-os-optics-design-title]')).toHaveText('50 mm portrait lens', { timeout: 40_000 })
  await expect(menu.locator('[data-os-optics-design-form="rename"]')).toBeVisible()
  await menu.locator('[data-os-optics-design-input="title"]').fill('Aspheric beam expander')
  await menu.locator('[data-os-optics-design-create]').click()
  await expect(menu).toHaveCount(0)
  expect(host.actions().filter(r => r.action === 'rename')).toEqual([
    { action: 'rename', design: D3, name: 'Aspheric beam expander', statement: auto.spec, rootSessionId: session, locale: 'en' }])
  expect(host.designs.map(d => [d.id, d.title])).toEqual([[D1, '50 mm portrait lens'], [D2, 'Relay for the bench'], [D3, 'Aspheric beam expander']])
  await expect(control(page).locator('[data-os-optics-design-title]')).toHaveText('50 mm portrait lens')
})

test('a form left open does not follow the user to another conversation; what was typed is there again', async ({ page }) => {
  const host = fakeHost({ design: { id: D1, title: '50 mm portrait lens', spec: '', status: 'idle' } })
  await page.route('**/api/os-optics.design-binding', host.handler)
  const first = await openWorkbench(page, rt)
  await submitBrief(page, 'hello')
  await expect(page.locator('[data-os-optics-chat-header] [data-os-optics-run-status]')).toHaveAttribute('data-os-optics-run-status', 'finished', { timeout: 60_000 })
  await control(page).click()
  const menu = page.locator('[data-os-optics-design-menu]')
  await menu.locator('[data-os-optics-design-action="new"]').click()
  await menu.locator('[data-os-optics-design-input="title"]').fill('Wide-field eyepiece')
  await menu.locator('[data-os-optics-design-input="spec"]').fill('60° apparent field')
  // Another conversation: the form would have moved that one to the new requirement.
  await page.locator('button', { hasText: 'New Session' }).first().click()
  await expect(page.locator('[data-os-optics-workbench]')).not.toHaveAttribute('data-session-id', first)
  await expect(control(page)).toBeVisible()
  await expect(menu).toHaveCount(0)
  await control(page).click()
  await menu.locator('[data-os-optics-design-action="new"]').click()
  await expect(menu.locator('[data-os-optics-design-input="title"]')).toHaveValue('Wide-field eyepiece')
  await expect(menu.locator('[data-os-optics-design-input="spec"]')).toHaveValue('60° apparent field')
  expect(host.actions()).toEqual([])
})

test('a pending choice is offered to the person in the line over the chat: a requirement by name, more, or a new one; one click binds the conversation', async ({ page }) => {
  const names = ['50 mm portrait lens', 'Relay for the bench', '780 nm 2x beam expander', 'Telescope objective, 200 mm F/8', 'Wide-field eyepiece with a very long name that does not fit a button']
  const ids = [D1, D2, 'd-00000000aa01', 'd-00000000aa02', 'd-00000000aa03']
  const host = fakeHost({ designs: names.map((title, i) => ({ id: ids[i]!, title, spec: i === 0 ? 'f = 50 mm, F/1.4' : '', status: 'idle' })) })
  await page.route('**/api/os-optics.design-binding', host.handler)
  const session = await openWorkbench(page, rt)
  const line = page.locator('[data-os-optics-requirement-choice]')
  const option = (i: number) => line.locator(`[data-os-optics-requirement-choice-option="${i}"]`)
  // Unbound and nobody refused yet: the quiet header control only.
  await expect(control(page)).toHaveAttribute('data-os-optics-design-binding', 'unbound')
  await expect(line).toHaveCount(0)
  // The assistant wrote without choosing and is refused until a requirement is chosen: the page learns it by itself.
  host.ask({ refusals: 1, limit: 6 })
  await expect(line).toBeVisible({ timeout: 40_000 })
  await expect(line.locator('.osw-switch-text')).toHaveText(designBindingEn['binding.choice.ask'])
  // The three most recently changed requirements by name, "More", and "Start a new requirement".
  await expect(line.locator('[data-os-optics-requirement-choice-option]')).toHaveCount(3)
  for (let i = 0; i < 3; i++) {
    await expect(option(i)).toHaveText(names[i]!)
    await expect(option(i)).toHaveAttribute('aria-label', designBindingEn['binding.choice.continue'].replace('{name}', names[i]!))
  }
  await expect(option(0)).toHaveAttribute('title', `${designBindingEn['binding.choice.continue'].replace('{name}', names[0]!)} · f = 50 mm, F/1.4`)
  await expect(line.locator('[data-os-optics-requirement-choice-new]')).toHaveText(designBindingEn['binding.choice.new'])
  // No id on screen, and the line stays inside the chat.
  expect(await line.innerText()).not.toMatch(/d-[0-9a-f]{12}/)
  const fits = await line.evaluate(el => el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().right <= el.parentElement!.getBoundingClientRect().right + 1)
  expect(fits).toBe(true)
  // "More": the header's menu, at its list of every requirement.
  await line.locator('[data-os-optics-requirement-choice-more]').click()
  const menu = page.locator('[data-os-optics-design-menu]')
  await expect(menu).toHaveAttribute('data-os-optics-design-menu', 'list')
  await expect(menu.locator('[data-os-optics-design-option]')).toHaveCount(5)
  // The keyboard is in the menu although it was opened from the line: Escape goes back to the menu, then closes it.
  await expect.poll(() => page.evaluate(() => document.activeElement?.closest('[data-os-optics-design-menu]') !== null)).toBe(true)
  await page.keyboard.press('Escape')
  await expect(menu).toHaveAttribute('data-os-optics-design-menu', 'menu')
  await page.keyboard.press('Escape')
  await expect(menu).toHaveCount(0)
  // One click on a name continues that requirement: the header names it, the line is gone.
  await option(1).click()
  await expect(control(page).locator('[data-os-optics-design-title]')).toHaveText('Relay for the bench')
  await expect(line).toHaveCount(0)
  expect(host.actions().filter(r => r.action === 'continue')).toEqual([{ action: 'continue', design: D2, rootSessionId: session, locale: 'en' }])
  await expect.poll(() => selects().at(-1)).toMatchObject({ session, design: D2, scope: 'design' })

  // Again without a requirement and refused: "Start a new requirement" is one click too (the Host names it).
  host.ask({ refusals: 2, limit: 6 })
  await expect(line).toBeVisible({ timeout: 40_000 })
  await line.locator('[data-os-optics-requirement-choice-new]').click()
  await expect(control(page).locator('[data-os-optics-design-title]')).toHaveText('Named from the first message')
  await expect(line).toHaveCount(0)
  expect(host.actions().filter(r => r.action === 'new')).toEqual([{ action: 'new', rootSessionId: session, locale: 'en' }])

  // The click that comes too late: the runtime started a requirement in the same moment. The line says so at once, in
  // place of a refusal.
  host.ask({ refusals: 6, limit: 6 })
  await expect(line).toBeVisible({ timeout: 40_000 })
  host.settleNext({ id: 'd-00000000aa08', title: 'Started just now', spec: '', status: 'active' })
  await option(1).click()
  const late = page.locator('[data-os-optics-requirement-switch="unanswered"]')
  await expect(late.locator('.osw-switch-text')).toHaveText(designBindingEn['binding.switched.unanswered'].replace('{name}', 'Started just now').replace('{solution}', 's1'))
  await expect(late.locator('[data-os-optics-requirement-choice-error]')).toHaveCount(0)
  await expect(line).toHaveCount(0)

  // The last resort: nobody chose, and the runtime started a requirement itself. The line says so and offers the
  // existing requirements: "This belongs to ... instead" continues that one.
  host.ask({ refusals: 6, limit: 6 })
  await expect(line).toBeVisible({ timeout: 40_000 })
  host.bind({ id: 'd-00000000aa09', title: 'Continue the relay', spec: '', status: 'active' }, 's1', 'auto')
  const started = page.locator('[data-os-optics-requirement-switch="unanswered"]')
  await expect(started).toBeVisible({ timeout: 40_000 })
  await expect(line).toHaveCount(0)
  await expect(started.locator('.osw-switch-text')).toHaveText(designBindingEn['binding.switched.unanswered'].replace('{name}', 'Continue the relay').replace('{solution}', 's1'))
  const belongs = started.locator('[data-os-optics-requirement-choice-option]')
  await expect(belongs).toHaveCount(3)
  await expect(belongs.nth(1)).toHaveText(designBindingEn['binding.switched.belongs'].replace('{name}', 'Relay for the bench'))
  // The conversation is working: the Host refuses, and the line says why in a sentence; then it is taken.
  host.setBusy(true)
  await belongs.nth(1).click()
  await expect(started.locator('[data-os-optics-requirement-choice-error]')).toHaveText(designBindingEn['binding.error.DESIGN_BUSY'])
  host.setBusy(false)
  await belongs.nth(1).click()
  await expect(control(page).locator('[data-os-optics-design-title]')).toHaveText('Relay for the bench')
  await expect(page.locator('[data-os-optics-requirement-switch="requirement"] .osw-switch-text'))
    .toHaveText(designBindingEn['binding.switched.requirement'].replace('{name}', 'Relay for the bench').replace('{solution}', 'main'))
})

test('unbound, in Chinese, with requirements to continue: a quiet "选择需求", and the Viewer is told there is none', async ({ browser }) => {
  const context = await browser.newContext({ locale: 'zh-CN' })
  const page = await context.newPage()
  const host = fakeHost()
  await page.route('**/api/os-optics.design-binding', host.handler)
  const session = await openWorkbench(page, rt)
  await expect(control(page)).toHaveAttribute('data-os-optics-design-binding', 'unbound')
  await expect(control(page)).toHaveText(designBindingZh['binding.none'])
  await expect.poll(() => selects().at(-1)).toMatchObject({ session, design: null, scope: 'conversation' })
  await control(page).click()
  const menu = page.locator('[data-os-optics-design-menu]')
  // No new solution and no rename without a requirement; continue, new and browse are there, in the new words.
  await expect(menu.locator('[data-os-optics-design-action]')).toHaveCount(3)
  await expect(menu.locator('[data-os-optics-design-action="solution"]')).toHaveCount(0)
  await expect(menu.locator('[data-os-optics-design-action="rename"]')).toHaveCount(0)
  await expect(menu.locator('[data-os-optics-design-action="new"]')).toContainText('新建需求')
  await expect(menu.locator('[data-os-optics-design-action="continue"]')).toContainText('继续另一个需求')
  await expect(menu.locator('[data-os-optics-design-action="browse"]')).toContainText('浏览全部需求')
  expect(designBindingZh['binding.none']).toBe('选择需求')
  expect(host.requests[0]).toMatchObject({ action: 'status', locale: 'zh-CN' })
  expect(await menu.innerText()).not.toMatch(/设计|变体|工作副本/)
  await context.close()
})

test('the header follows Live without sending its echo back, and a header click overrides the page', async ({ page }) => {
  await rt.restartViewer({ capabilities: ['scope', 'design-scope', 'scope-choice'], page: 'live' })
  rt.writeViewerEndpoint()
  const host = fakeHost()
  host.bind(host.designs.find(d => d.id === D1)!, 'main', 'agent')
  await page.route('**/api/os-optics.design-binding', host.handler)
  const session = await openWorkbench(page, rt)
  await expect.poll(() => selects().at(-1)).toMatchObject({ session, design: D1, scope: 'design' })
  const echo = (scope: string) => page.frameLocator('[data-os-optics-viewer-frame]').frameLocator('iframe').locator('body').evaluate((_, { scope, origin }) => {
    const instance_id = document.querySelector<HTMLMetaElement>('meta[name="os-optics-instance-id"]')!.content
    window.parent.postMessage({ type: 'os-optics.selection', v: 1, instance_id, page: 'live', scope }, origin)
  }, { scope, origin: new URL(page.url()).origin })
  const tag = control(page).locator('[data-os-optics-design-browse-tag]')
  const before = selects().length
  await echo('workspace')
  await expect(tag).toBeVisible()
  await echo('own')
  await expect(tag).toHaveCount(0)
  await echo('workspace')
  await expect(tag).toBeVisible()
  expect(selects().slice(before)).toEqual([])
  await control(page).click()
  await page.locator('[data-os-optics-design-action="back"]').click()
  await expect.poll(() => selects().at(-1)).toMatchObject({ session, design: D1, scope: 'design', user_choice: true })
  await expect(tag).toHaveCount(0)
  await control(page).click()
  await page.locator('[data-os-optics-design-action="browse"]').click()
  await expect.poll(() => selects().slice(before)).toContainEqual(expect.objectContaining({ scope: 'workspace', user_choice: true }))
  expect(host.actions().filter(r => r.action !== 'list')).toEqual([])
})

test('an earlier Viewer (no design-scope) gets the earlier select, without design or scope', async ({ page }) => {
  await rt.restartViewer({ capabilities: ['scope', 'layout'], page: 'live' })
  rt.writeViewerEndpoint()
  // The report file outlives a Viewer restart: only the selects from here on are the earlier Viewer's.
  const before = selects().length
  const host = fakeHost({ design: { id: D1, title: '50 mm portrait lens', spec: '', status: 'idle' } })
  await page.route('**/api/os-optics.design-binding', host.handler)
  const session = await openWorkbench(page, rt)
  await expect(control(page).locator('[data-os-optics-design-title]')).toHaveText('50 mm portrait lens')
  await expect.poll(() => selects().some(s => s.session === session)).toBe(true)
  await page.waitForTimeout(1500)
  expect(selects().length).toBeGreaterThan(before)
  for (const s of selects().slice(before)) {
    expect(s).not.toHaveProperty('design')
    expect(s).not.toHaveProperty('scope')
  }
  // Browsing all requirements needs a Viewer that can show them: not offered.
  await control(page).click()
  await expect(page.locator('[data-os-optics-design-action="browse"]')).toHaveCount(0)
})

test('Command Center: the lead\'s activity before the first scene, from the Host; Chat Only shows none', async ({ page }) => {
  const session = await openWorkbench(page, rt)
  await page.locator('[data-os-optics-view-button="presentation"]').click()
  const activity = page.locator('[data-os-optics-activity]')
  await expect(activity).toHaveCount(0)
  const sh = (command: string) => ({ tool: 'bash', args: { description: 'OS Optics design step', command } })
  await submitBrief(page, `Design a singlet. ${scriptMarker({ steps: [[sh('sleep 12')]], final: 'SINGLET DONE.' })}`)
  await expect(activity).toHaveText('The lead is working', { timeout: 30_000 })
  // Separate from the Viewer's own state (its badge and pane keep their words).
  await expect(page.locator('[data-os-optics-viewer-badge]')).toHaveCount(1)
  expect(await page.evaluate(() => globalThis.__OS_OPTICS_WORKBENCH__!.designActivity())).toMatchObject({ rootSessionId: session, rootRunning: true, activeCount: 0 })
  // Chat Only: no Viewer pool, so no activity line either.
  await page.locator('[data-os-optics-view-button="chat"]').click()
  await expect(activity).toHaveCount(0)
  await expect(page.locator('[data-os-optics-viewer-frame]')).toHaveCount(0)
  await page.locator('[data-os-optics-view-button="presentation"]').click()
  await expect(activity).toBeVisible()
  // When the run ends, the line goes: no made-up activity.
  await expect(page.locator('[data-os-optics-chat]').getByText('SINGLET DONE.')).toBeVisible({ timeout: 60_000 })
  await expect(activity).toHaveCount(0, { timeout: 15_000 })
})
