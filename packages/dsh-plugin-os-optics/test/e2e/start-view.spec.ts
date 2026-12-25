/**
 * The Start view's first screen against the real runtime, at the window sizes the product ships for (1280x792, the
 * desktop default, and 1024x700), in en and zh-CN, light and dark: the optics preview and the first actions in order
 * (the working no-key example first; open an existing project; import from an older OS Optics folder; start a
 * design), a compact model status, no environment-variable names, nothing cut off or overlapping. Full-window
 * screenshots go to OS_OPTICS_HO_EVIDENCE (else the test output). Model routes are the loopback mock's fixtures.
 */
import { test, expect, type Browser, type Locator, type Page } from '@playwright/test'
import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { openWorkbench, startRuntime, type Runtime } from './support.ts'
import { fill, startEn, startZh } from '../../src/client/start-locales.ts'

function shotPath(name: string, fallback: string): string {
  const dir = process.env.OS_OPTICS_HO_EVIDENCE ?? fallback
  mkdirSync(dir, { recursive: true })
  return join(dir, `${name}.png`)
}

type Size = { width: number; height: number }
const SIZES: readonly Size[] = [{ width: 1280, height: 792 }, { width: 1024, height: 700 }]
const LOCALES = [['en-US', startEn, 'en'], ['zh-CN', startZh, 'zh']] as const

async function startPage(browser: Browser, rt: Runtime, o: { locale: string; colorScheme: 'light' | 'dark'; size: Size; init?: string }): Promise<Page> {
  const context = await browser.newContext({ locale: o.locale, colorScheme: o.colorScheme, viewport: o.size })
  const page = await context.newPage()
  if (o.init !== undefined) await page.addInitScript(o.init)
  await openWorkbench(page, rt, { viewer: 'any' })
  return page
}

/** Elements inside `scope` whose text is clipped (wider or taller than their box). */
async function clipped(scope: Locator): Promise<string[]> {
  return await scope.evaluate((root) => {
    const out: string[] = []
    for (const el of root.querySelectorAll<HTMLElement>('button, h1, h2, h3, summary, label, .oss-action-title, .oss-action-hint, .oss-note, p')) {
      if (el.offsetParent === null) continue
      const style = getComputedStyle(el)
      if (style.overflow === 'visible' && style.textOverflow !== 'ellipsis') {
        // Visible overflow still overlaps what follows: compare against the parent box instead.
        const parent = el.parentElement!.getBoundingClientRect()
        const box = el.getBoundingClientRect()
        if (box.right > parent.right + 1 || box.left < parent.left - 1) out.push(`${el.tagName}.${el.className}: ${el.textContent?.slice(0, 40)}`)
        continue
      }
      if (el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1) out.push(`${el.tagName}.${el.className}: ${el.textContent?.slice(0, 40)}`)
    }
    return out
  })
}

async function box(l: Locator): Promise<{ x: number; y: number; width: number; height: number }> {
  const b = await l.boundingBox()
  expect(b, 'element has a box').not.toBeNull()
  return b!
}
const overlaps = (a: { x: number; y: number; width: number; height: number }, b: typeof a): boolean =>
  a.x < b.x + b.width - 1 && b.x < a.x + a.width - 1 && a.y < b.y + b.height - 1 && b.y < a.y + a.height - 1

/** An environment-variable name: upper case words joined by underscores. */
const ENV_NAME = /\b[A-Z][A-Z0-9]*_[A-Z0-9_]+\b/

/** What the Kit's Live page announces (kit embed-bridge.js): selections with context, bundled examples, the layout. */
const KIT_CAPABILITIES = ['context', 'examples', 'layout']

/** A new Viewer with these capabilities, announced to the workspace (its endpoint file names the new address). */
async function viewerWith(rt: Runtime, capabilities: string[]): Promise<void> {
  await rt.restartViewer({ capabilities })
  rt.writeViewerEndpoint()
}

/** The open page's connected Viewer announces exactly these capabilities (so the card reads a live Viewer, not a gap). */
async function connectedWith(page: Page, capabilities: string[]): Promise<void> {
  await expect.poll(() => page.evaluate(() => globalThis.__OS_OPTICS_WORKBENCH__!.viewer()?.authenticated), { timeout: 30_000 }).toBe(true)
  await expect.poll(() => page.evaluate(() => globalThis.__OS_OPTICS_WORKBENCH__!.viewer()?.pool.find(e => e.visible)?.capabilities ?? []), { timeout: 30_000 })
    .toEqual(capabilities)
}

test.describe('first screen', () => {
  let rt: Runtime
  // A first start: no model route yet (the Start view opens by itself), and a Viewer that offers the bundled example
  // as the Kit does.
  test.beforeAll(async () => {
    rt = await startRuntime('start-view-first', { modelRoute: false })
    await viewerWith(rt, KIT_CAPABILITIES)
  })
  test.afterAll(async () => { await rt?.stop() })

  for (const size of SIZES) {
    for (const [locale, dict, tag] of LOCALES) {
      for (const colorScheme of ['light', 'dark'] as const) {
        test(`${size.width}x${size.height} ${tag} ${colorScheme}`, async ({ browser }, testInfo) => {
          const page = await startPage(browser, rt, { locale, colorScheme, size })
          const start = page.locator('[data-os-optics-start]')
          await expect(start).toBeVisible()
          await expect(start.locator('[data-os-optics-model-status]')).toHaveAttribute('data-os-optics-model-status', /none|unusable/)
          // The working no-key example: the Viewer announced it, so the card offers it by name.
          const example = start.locator('[data-os-optics-entry="example"]')
          await connectedWith(page, KIT_CAPABILITIES)
          await expect(example).toHaveAttribute('data-os-optics-example-mode', 'example', { timeout: 30_000 })
          await expect(example).toHaveText(dict['example.button'])
          await expect(start.locator('[data-os-optics-begin-card] h2')).toHaveText(dict['example.heading'])
          await expect(start.locator('[data-os-optics-begin-card]')).toContainText(dict['example.hint'])
          await expect(start).toContainText(dict['home.subtitle'])
          await page.screenshot({ path: shotPath(`start-${size.width}x${size.height}-${tag}-${colorScheme}`, testInfo.outputDir) })

          // The first actions, in this order: the example (with its preview), open, import, start a design.
          const preview = start.locator('[data-os-optics-preview]')
          const rows = ['open', 'import', 'new'].map(id => start.locator(`[data-os-optics-entry="${id}"]`))
          await expect(example).toBeVisible()
          await expect(rows[0]!).toContainText(dict['act.open'])
          await expect(rows[1]!).toContainText(dict['act.import'])
          await expect(rows[2]!).toContainText(dict['act.new'])
          const boxes = [await box(example), ...await Promise.all(rows.map(box))]
          for (let i = 1; i < boxes.length; i++) expect(boxes[i]!.y, `action ${i} below the one before`).toBeGreaterThan(boxes[i - 1]!.y)
          const previewBox = await box(preview)
          expect(previewBox.y).toBeLessThan(boxes[1]!.y)
          const status = await box(start.locator('[data-os-optics-model-status]'))
          if (size.width >= 1280) {
            // The whole first screen fits the window: preview, all four actions and the model status line.
            for (const b of [previewBox, ...boxes, status]) expect(b.y + b.height, 'inside the window').toBeLessThanOrEqual(size.height)
          } else {
            // Smaller window: the example and its preview come first and are fully visible.
            for (const b of [previewBox, boxes[0]!]) expect(b.y + b.height, 'inside the window').toBeLessThanOrEqual(size.height)
          }
          // The parts never overlap one another.
          const parts = await Promise.all(['[data-os-optics-begin-card]', '.oss-actions', '[data-os-optics-model-card]', '[data-os-optics-where]', '.oss-hero'].map(s => box(start.locator(s))))
          for (let i = 0; i < parts.length; i++) for (let j = i + 1; j < parts.length; j++) expect(overlaps(parts[i]!, parts[j]!), `parts ${i} and ${j} overlap`).toBe(false)
          // No horizontal scrolling, nothing clipped, and no environment-variable name.
          expect(await start.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
          expect(await clipped(start)).toEqual([])
          expect(await start.innerText()).not.toMatch(ENV_NAME)

          // The rest of the view (below the fold on smaller windows).
          await start.locator('[data-os-optics-where]').scrollIntoViewIfNeeded()
          await page.screenshot({ path: shotPath(`start-${size.width}x${size.height}-${tag}-${colorScheme}-end`, testInfo.outputDir) })
          await page.context().close()
        })
      }
    }
  }

  test('a Viewer without bundled examples: the card says it shows the Viewer, still first and inside the window', async ({ browser }, testInfo) => {
    await viewerWith(rt, ['context'])
    try {
      const size = SIZES[0]!
      const page = await startPage(browser, rt, { locale: 'en-US', colorScheme: 'light', size })
      const start = page.locator('[data-os-optics-start]')
      const example = start.locator('[data-os-optics-entry="example"]')
      await connectedWith(page, ['context'])
      await expect(example).toHaveAttribute('data-os-optics-example-mode', 'viewer', { timeout: 30_000 })
      await expect(example).toHaveText(startEn['example.viewerButton'])
      // Nothing on the page promises an example the Viewer does not have.
      await expect(start).toContainText(startEn['home.subtitleViewer'])
      await expect(start).not.toContainText(startEn['example.button'])
      await expect(start).not.toContainText(startEn['mdl.none'])
      const b = await box(example)
      expect(b.y + b.height).toBeLessThanOrEqual(size.height)
      expect(await clipped(start)).toEqual([])
      await page.screenshot({ path: shotPath('start-1280x792-en-light-viewer-only', testInfo.outputDir) })
      await page.context().close()
    } finally {
      await viewerWith(rt, KIT_CAPABILITIES)
    }
  })

  for (const [locale, dict, tag] of LOCALES) {
    const colorScheme = tag === 'zh' ? 'dark' : 'light'
    test(`unfolded panels at 1280x792, ${tag} ${colorScheme}`, async ({ browser }, testInfo) => {
      const size = SIZES[0]!
      const page = await startPage(browser, rt, { locale, colorScheme, size })
      const start = page.locator('[data-os-optics-start]')
      // Model setup: progressive (status, then the picker and the ways to add a model; the Models page under Advanced).
      await start.locator('[data-os-optics-model-setup-toggle]').click()
      await expect(start.locator('[data-os-optics-model-setup]')).toBeVisible()
      await expect(start.locator('[data-os-optics-models-advanced] > summary')).toHaveText(dict['adv.summary'])
      await expect(start.locator('[data-os-optics-models-embed]')).toHaveCount(0)
      expect(await clipped(start)).toEqual([])
      expect(await start.innerText()).not.toMatch(ENV_NAME)
      await page.screenshot({ path: shotPath(`start-model-setup-${tag}-${colorScheme}`, testInfo.outputDir) })
      // One panel at a time: opening the projects closes the model setup.
      await start.locator('[data-os-optics-entry="open"]').click()
      await expect(start.locator('[data-os-optics-model-setup]')).toHaveCount(0)
      await expect(start.locator('[data-os-optics-projects]')).toContainText(dict['projects.where'])
      expect(await clipped(start)).toEqual([])
      await page.screenshot({ path: shotPath(`start-projects-${tag}-${colorScheme}`, testInfo.outputDir) })
      await start.locator('[data-os-optics-entry="import"]').click()
      await expect(start.locator('[data-os-optics-projects]')).toHaveCount(0)
      // Not started by the OS Optics launcher here: the panel says so instead of offering a request it cannot honour.
      await expect(start.locator('[data-os-optics-import-unavailable]')).toHaveText(dict['imp.unavailable'])
      await page.screenshot({ path: shotPath(`start-import-unavailable-${tag}-${colorScheme}`, testInfo.outputDir) })
      await page.context().close()
    })
  }
})

test.describe('open an existing project', () => {
  let rt: Runtime
  let scratch: string
  test.beforeAll(async () => {
    rt = await startRuntime('start-view-projects', { env: { DISPLAY: '', WAYLAND_DISPLAY: '' } })
    scratch = mkdtempSync(join(rt.root, 'folders-'))
  })
  test.afterAll(async () => { await rt?.stop() })

  test('the projects are listed with their folders; one opens, a typed folder opens, and the desktop chooser is used', async ({ browser }) => {
    const other = await (rt as unknown as { addWorkspace(o: { name: string }): Promise<{ path: string; workspaceId: string }> }).addWorkspace({ name: 'older-lens' })
    const typed = join(scratch, 'typed-project')
    const picked = join(scratch, 'picked-project')
    mkdirSync(typed)
    mkdirSync(picked)
    // The desktop's folder chooser (the bridge the desktop shell installs), answering with one folder.
    const init = `globalThis.__DSH_DIRECTORY_PICKER__ = { pick: async () => ${JSON.stringify(picked)} }`
    const page = await startPage(browser, rt, { locale: 'en-US', colorScheme: 'light', size: SIZES[0]!, init })
    const start = page.locator('[data-os-optics-start]')
    const where = start.locator('[data-os-optics-where]')
    const reopen = async (): Promise<void> => {
      await page.locator('[data-os-optics-start-toggle]').click()
      await expect(start).toBeVisible()
      // The view keeps the panel the user had open.
      const entry = start.locator('[data-os-optics-entry="open"]')
      if (await entry.getAttribute('aria-expanded') !== 'true') await entry.click()
      await expect(entry).toHaveAttribute('aria-expanded', 'true')
    }
    await reopen()
    const projects = start.locator('[data-os-optics-project]')
    await expect(projects).toHaveCount(2)
    // The open project is marked (and named in "Open now"), the other can be opened; each shows its folder.
    const marked = start.locator('[data-os-optics-project]:has(.oss-chip)')
    await expect(marked).toHaveCount(1)
    await expect(marked.locator('.oss-chip')).toHaveText(startEn['projects.current'])
    const currentPath = await marked.locator('.oss-path').textContent()
    await expect(where.locator('.oss-path')).toHaveText(currentPath!)
    const paths = new Map([[rt.registration.workspace.workspaceId, rt.registration.workspace.path], [other.workspaceId, other.path]])
    const target = [...paths].find(([, path]) => path !== currentPath)!
    for (const [id, path] of paths) await expect(start.locator(`[data-os-optics-project="${id}"] .oss-path`)).toHaveText(path)
    await start.locator(`[data-os-optics-project-open="${target[0]}"]`).click()
    await expect(start).toHaveCount(0)
    await reopen()
    await expect(where.locator('.oss-path')).toHaveText(target[1])
    await expect(start.locator(`[data-os-optics-project="${target[0]}"] .oss-chip`)).toHaveText(startEn['projects.current'])

    // A folder by its path: it becomes a project and opens.
    await start.locator('[data-os-optics-project-path]').fill(typed)
    await start.locator('[data-os-optics-project-path]').press('Enter')
    await expect(start).toHaveCount(0)
    await reopen()
    await expect(where.locator('.oss-path')).toHaveText(realpathSync(typed))
    // The chooser: the desktop bridge's folder opens.
    await start.locator('[data-os-optics-project-choose]').click()
    await expect(start).toHaveCount(0)
    await reopen()
    await expect(where.locator('.oss-path')).toHaveText(realpathSync(picked))
    await expect(projects).toHaveCount(4)
    await page.context().close()
  })

  test('the keyboard reaches the Start view, never the chat box it covers', async ({ browser }) => {
    const page = await startPage(browser, rt, { locale: 'en-US', colorScheme: 'light', size: SIZES[0]! })
    const composer = page.locator('[data-os-optics-chat] [data-composer-input]')
    await composer.click()
    await page.locator('[data-os-optics-start-toggle]').click()
    await expect(page.locator('[data-os-optics-start]')).toBeVisible()
    await composer.evaluate((el: HTMLElement) => { el.focus() })
    await expect(composer).not.toBeFocused()
    await page.locator('[data-os-optics-about]').focus()
    await page.keyboard.press('Tab')
    await expect(page.locator('[data-os-optics-start-close]')).toBeFocused()
    // Closed again: the chat box takes the keyboard as before.
    await page.keyboard.press('Enter')
    await expect(page.locator('[data-os-optics-start]')).toHaveCount(0)
    await composer.click()
    await page.keyboard.type('hello')
    await expect(composer).toContainText('hello')
    await page.context().close()
  })

  test('where no folder window can open, Choose folder says so and asks for the path', async ({ browser }) => {
    const page = await startPage(browser, rt, { locale: 'zh-CN', colorScheme: 'light', size: SIZES[0]! })
    await page.locator('[data-os-optics-start-toggle]').click()
    const start = page.locator('[data-os-optics-start]')
    await start.locator('[data-os-optics-entry="open"]').click()
    await start.locator('[data-os-optics-project-choose]').click()
    await expect(start.locator('[data-os-optics-no-chooser]')).toHaveText(startZh['projects.noChooser'])
    await page.context().close()
  })

  test('the values for a local server: Copied is said of the value that was copied only', async ({ browser }) => {
    const page = await startPage(browser, rt, { locale: 'en-US', colorScheme: 'light', size: SIZES[0]! })
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
    await page.locator('[data-os-optics-start-toggle]').click()
    const card = page.locator('[data-os-optics-model-card]')
    await card.locator('[data-os-optics-model-setup-toggle]').click()
    await card.locator('[data-os-optics-setup-choice="local"]').click()
    const copy = card.locator('.osw-copy:has([data-os-optics-preset-value="endpoint"])')
    await copy.locator('button').click()
    await expect(copy.locator('button')).toHaveText('Copied')
    await card.locator('[data-os-optics-local-kind]').nth(1).click()
    await expect(copy.locator('button')).not.toHaveText('Copied')
    await copy.locator('button').click()
    await expect(copy.locator('button')).toHaveText('Copied')
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(await copy.locator('code').textContent())
    await page.context().close()
  })
})

test.describe('use a model for new chats without testing', () => {
  let rt: Runtime
  test.beforeAll(async () => { rt = await startRuntime('start-view-untested', { modelRoute: false, probes: ['auth', 'ok'] }) })
  test.afterAll(async () => { await rt?.stop() })

  test('a model whose test fails is used only after the user confirms', async ({ browser }, testInfo) => {
    const page = await startPage(browser, rt, { locale: 'zh-CN', colorScheme: 'dark', size: SIZES[0]! })
    const start = page.locator('[data-os-optics-start]')
    // M1: models were added, but the default for new chats is still the runtime's own, which nobody chose and which
    // cannot be used here: the card asks for a choice instead of reporting an error.
    const catalog = await rt.api('models', 'catalog')
    expect(catalog.routableProviders).not.toContain(catalog.default.provider)
    const status = start.locator('[data-os-optics-model-status]')
    await expect(status).toHaveAttribute('data-os-optics-model-status', 'choose', { timeout: 30_000 })
    await expect(status).toHaveText(startZh['mdl.choose'])
    await expect(start.locator('[data-os-optics-model-card]')).toContainText(startZh['mdl.chooseHint'])
    await expect(start.locator('[data-os-optics-model-card]')).not.toContainText(startZh['mdl.unusable'].split('（')[0]!)
    await start.locator('[data-os-optics-model-setup-toggle]').click()
    const picker = start.locator('[data-os-optics-model-picker]')
    const failing = catalog.groups.find((g: { id: string }) => g.id === 'probe-auth')
    await picker.selectOption({ value: `probe-auth\u0000${failing.models[0].id}` })
    // M3: the choice's full name, whatever the select's width cuts off.
    const full = `${failing.name ?? failing.id} · ${failing.models[0].name ?? failing.models[0].id}`
    await expect(start.locator('[data-os-optics-model-picked]')).toHaveText(fill(startZh['pick.full'], { label: full }))
    await expect(picker).toHaveAttribute('title', full)
    await page.screenshot({ path: shotPath('start-model-choose-zh-dark', testInfo.outputDir) })
    await start.locator('[data-os-optics-model-picker-wrap] [data-os-optics-test-connection]').click()
    const result = start.locator('[data-os-optics-model-picker-wrap] .osw-test-result')
    await expect(result).toHaveAttribute('data-os-optics-test-class', 'auth', { timeout: 30_000 })
    await expect(start.locator('[data-os-optics-use-model]')).toBeDisabled()
    // The Host refuses an untested model on its own as well.
    const refused = await page.evaluate(async (model) => {
      const r = await fetch('api/os-optics.default-model', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ provider: 'probe-auth', model }) })
      return { status: r.status, body: await r.json() }
    }, failing.models[0].id)
    expect(refused).toEqual({ status: 409, body: { ok: false, error: 'not-tested' } })
    await start.locator('[data-os-optics-use-untested]').click()
    await expect(start.locator('[data-os-optics-use-untested-confirm]')).toContainText(startZh['pick.confirm'])
    await page.screenshot({ path: shotPath('start-use-untested-confirm-zh-dark', testInfo.outputDir) })
    expect((await rt.api('models', 'catalog')).default.provider, 'nothing changed before the confirmation').not.toBe('probe-auth')
    await start.locator('[data-os-optics-use-untested-go]').click()
    await expect(start.locator('[data-os-optics-use-model-result]')).toHaveAttribute('data-os-optics-use-model-result', 'used')
    await expect.poll(async () => (await rt.api('models', 'catalog')).default).toMatchObject({ provider: 'probe-auth', model: failing.models[0].id })
    // Chosen now: a default that is chosen and works reads as ready.
    await expect(status).toHaveAttribute('data-os-optics-model-status', 'ready', { timeout: 30_000 })
    await page.context().close()
  })
})

test.describe('the example the Viewer announces (C9)', () => {
  let rt: Runtime
  const EXAMPLE = { name: 'fixture-doublet', title: 'Achromatic doublet (fixture)', title_zh: '消色差双胶合透镜（测试）' }
  test.beforeAll(async () => {
    rt = await startRuntime('start-view-example', { modelRoute: false })
    await rt.restartViewer({ capabilities: KIT_CAPABILITIES, example: EXAMPLE })
    rt.writeViewerEndpoint()
  })
  test.afterAll(async () => { await rt?.stop() })

  for (const [locale, dict, tag] of LOCALES) {
    test(`the card and its preview name the example that opens, ${tag}`, async ({ browser }, testInfo) => {
      const page = await startPage(browser, rt, { locale, colorScheme: tag === 'en' ? 'light' : 'dark', size: SIZES[0]! })
      const start = page.locator('[data-os-optics-start]')
      await connectedWith(page, KIT_CAPABILITIES)
      const title = tag === 'en' ? EXAMPLE.title : EXAMPLE.title_zh
      const card = start.locator('[data-os-optics-begin-card]')
      await expect(card.locator('[data-os-optics-example-hint]')).toHaveText(fill(dict['example.named'], { title }), { timeout: 30_000 })
      await expect(card.locator('[data-os-optics-preview-caption]')).toHaveText(title)
      await expect(card.locator('[data-os-optics-preview]')).toHaveAttribute('aria-label', fill(dict['example.previewNamed'], { title }))
      // The card makes no promise about a particular design other than the one announced.
      await expect(card).not.toContainText(dict['example.hint'])
      expect(await clipped(start)).toEqual([])
      await page.screenshot({ path: shotPath(`start-example-named-1280x792-${tag}`, testInfo.outputDir) })
      // Opening it shows exactly that example in the Viewer.
      await start.locator('[data-os-optics-entry="example"]').click()
      await expect(start).toHaveCount(0)
      const viewerFrame = () => page.frames().find(f => f.url().startsWith(rt.viewer.url))
      await expect.poll(async () => viewerFrame()?.evaluate(() => document.body.dataset.example ?? null) ?? null, { timeout: 30_000 }).toBe(EXAMPLE.name)
      await page.context().close()
    })
  }
})
