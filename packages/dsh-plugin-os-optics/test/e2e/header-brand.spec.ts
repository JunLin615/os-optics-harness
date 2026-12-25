/**
 * The workbench header and the plugin's identity in the runtime's own surfaces, against the real runtime:
 *
 * - the header keeps every word whole and every control usable (named, at least 24px, inside the window, not
 *   overlapping) at desktop and laptop widths, at device scale factors 1.5 and 2, in English and Chinese, light and
 *   dark, with the sidebar as the runtime lays it out; the current view is named in the switch at every size, and Chat
 *   Only shows no control that lays out the chat card (its presentations, Reset layout, the agent's reason, Follow
 *   agent) and no gap in their place;
 * - the view switch: Command Center (the Viewer's `presentation` layout, contract C4) by default, Engineering View
 *   (`workspace`) by choice, kept per workspace across a reload; the layout is sent only to a Viewer that announced
 *   `layout`;
 * - About: OS Optics, its version (pre-release suffix included) and the Viewer's status by default; the plugin and Kit
 *   versions and the Viewer instance under "Technical details", collapsed until opened (keyboard too), in English and
 *   Chinese, light and dark, at a compact width; Copy diagnostics keeps its line keys. Neither the panel (collapsed or
 *   expanded) nor the copied diagnostics names the runtime or shows the runtime's version;
 * - the composer's text speaks about optics (contract C5), the Settings version row names OS Optics only (no "Built on
 *   DeepSeek Harness" line, no runtime version), and the default workspace is named in the user's language while a
 *   title the user chose stays;
 * - Settings → Agent presets (the runtime's page) names OS Optics, not the runtime or its vendor, in English and
 *   Chinese, Creator mode's guide included (issue #8, `src/client/preset-copy.ts`);
 * - every OS Optics mark in the app (header, sidebar brand, About) is the glyph of `icon.svg` (#06) in the text colour.
 *
 * Full-window screenshots go to OS_OPTICS_HO_EVIDENCE when set, else to the test's output folder.
 */
import { test, expect, type Browser, type Page } from '@playwright/test'
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { openWorkbench, startRuntime, submitBrief, viewerDocument, type Runtime } from './support.ts'
import { brandEn, brandZh } from '../../src/client/brand-locales.ts'
import { en as wbEn, zh as wbZh } from '../../src/client/locales.ts'
import { EVENTS_PATH, LAYOUT_REASON_MAX } from '../../src/client/layout-events.ts'
import { DEFAULT_WORKSPACE_TITLES } from '../../src/client/brand-logic.ts'
import { DEFAULT_VIEWER_LAYOUT, LAYOUT_CAPABILITY } from '../../src/client/viewer-layout.ts'
import { OS_OPTICS_MARK_PATHS, OS_OPTICS_MARK_VIEWBOX } from '../../src/client/mark.ts'
import { CHAT_DESCRIPTION } from '../../src/client/preset-copy.ts'
import { PRODUCT_NAME } from '../../src/product-contract.ts'

const PRODUCT_VERSION = '1.1.0-rc.1'
/** The plugin's manifest: its version (About's details) and the runtime it is pinned to (`engines.dsh`, never shown). */
const MANIFEST = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { version: string; engines: { dsh: string } }
/** The runtime's product line, in both languages: the product interface must not show it (negative regression). */
const REMOVED_RUNTIME_PROMOTION = [/DeepSeek Harness/i, /Built on/i, /基于[^\n]*构建/, /\bDSH\b/]

/** What a user reads names no runtime: none of its product line and not its version (the plugin's `engines.dsh`). */
function expectNoRuntime(text: string, tag: string): void {
  for (const removed of REMOVED_RUNTIME_PROMOTION) expect(text, `${tag}: ${removed}`).not.toMatch(removed)
  expect(text.includes(MANIFEST.engines.dsh), `${tag}: the runtime version ${MANIFEST.engines.dsh} is not shown\n${text}`).toBe(false)
}
/** The diagnostics line keys the Agent's GUI check parses (os-optics-agent `tools/oso_gui_check.py`). */
const DIAGNOSTICS_KEYS = ['OS Optics workbench plugin', 'Host locale', 'Theme', 'Viewer state', 'Viewer instance', 'Kit version', 'Viewer page', 'Workspace']

function shotPath(name: string, fallback: string): string {
  const dir = process.env.OS_OPTICS_HO_EVIDENCE ?? fallback
  mkdirSync(dir, { recursive: true })
  return join(dir, `${name}.png`)
}

interface Size { readonly width: number; readonly height: number; readonly scale: number }
/** A desktop window, a laptop, a narrow window, and 1920x1080 / 2560x1440-class screens at 150% and 200%. */
const SIZES: readonly Size[] = [
  { width: 1280, height: 792, scale: 1 },
  { width: 1024, height: 700, scale: 1 },
  { width: 900, height: 700, scale: 1 },
  { width: 1280, height: 720, scale: 1.5 },
  { width: 1280, height: 720, scale: 2 },
  { width: 960, height: 540, scale: 2 },
]

async function newPage(browser: Browser, options: { locale?: string; colorScheme?: 'light' | 'dark'; size?: Size; clipboard?: boolean } = {}): Promise<Page> {
  const size = options.size ?? SIZES[0]!
  const context = await browser.newContext({
    locale: options.locale ?? 'en-US', colorScheme: options.colorScheme ?? 'light',
    viewport: { width: size.width, height: size.height }, deviceScaleFactor: size.scale,
    ...(options.clipboard === true ? { permissions: ['clipboard-read', 'clipboard-write'] } : {}),
  })
  return await context.newPage()
}

/** Wait until the visible Viewer authenticated and announced these capabilities. */
async function viewerAnnounced(page: Page, capability: string): Promise<void> {
  await expect.poll(() => page.evaluate(() => globalThis.__OS_OPTICS_WORKBENCH__!.viewer()?.state), { timeout: 30_000 }).toBe('connected')
  await expect.poll(() => page.evaluate(() => (globalThis.__OS_OPTICS_WORKBENCH__!.viewer()?.pool as { visible: boolean; capabilities?: string[] }[] | undefined)
    ?.find(e => e.visible)?.capabilities ?? []), { timeout: 30_000 }).toContain(capability)
}

/**
 * Everything wrong with the header as laid out now: clipped or ellipsized text, a control without a name or smaller
 * than 24px, anything outside the header or the window, overlapping items, text under 11px, and a brand mark that
 * shrank. An empty list is a header a user can read and operate.
 */
async function headerProblems(page: Page): Promise<string[]> {
  return await page.evaluate(() => {
    const problems: string[] = []
    const header = document.querySelector<HTMLElement>('[data-os-optics-header]')
    if (header === null) return ['no header']
    const hr = header.getBoundingClientRect()
    const vw = document.documentElement.clientWidth
    const label = (el: Element) => `${el.tagName.toLowerCase()}.${[...el.classList].join('.')}${el.textContent?.trim() ? ` "${el.textContent.trim().slice(0, 30)}"` : ''}`
    const visible = (el: Element) => {
      const r = el.getBoundingClientRect()
      const cs = getComputedStyle(el)
      return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none'
    }
    const all = [...header.querySelectorAll('*')].filter(visible).filter(el => !el.closest('[data-os-optics-about-panel]'))
    for (const el of all) {
      const r = el.getBoundingClientRect()
      const cs = getComputedStyle(el)
      if (r.left < hr.left - 0.5 || r.right > hr.right + 0.5 || r.top < hr.top - 0.5 || r.bottom > hr.bottom + 0.5) problems.push(`outside the header: ${label(el)}`)
      if (r.left < -0.5 || r.right > vw + 0.5) problems.push(`outside the window: ${label(el)}`)
      if (el instanceof HTMLElement && el.scrollWidth > el.clientWidth + 1 && (cs.overflowX !== 'visible' || cs.textOverflow === 'ellipsis')) problems.push(`clipped: ${label(el)}`)
      if (cs.textOverflow === 'ellipsis' && el instanceof HTMLElement && el.scrollWidth > el.clientWidth) problems.push(`ellipsized: ${label(el)}`)
      const ownText = [...el.childNodes].some(n => n.nodeType === Node.TEXT_NODE && (n.textContent ?? '').trim() !== '')
      if (ownText && parseFloat(cs.fontSize) < 11) problems.push(`text under 11px: ${label(el)}`)
    }
    const controls = all.filter(el => el.matches('button, select, a[href], [role="button"]'))
    for (const el of controls) {
      const r = el.getBoundingClientRect()
      const labelled = el.id !== '' ? document.querySelector(`label[for="${el.id}"]`)?.textContent?.trim() : undefined
      const name = el.getAttribute('aria-label')?.trim() || (el.getAttribute('aria-labelledby') ? 'labelledby' : '') || labelled
        || [...el.querySelectorAll('*')].concat(el).filter(visible).map(e => [...e.childNodes].filter(n => n.nodeType === Node.TEXT_NODE).map(n => n.textContent).join('')).join('').trim()
      if (!name) problems.push(`control without a name: ${label(el)}`)
      if (r.width < 24 || r.height < 24) problems.push(`control under 24px (${Math.round(r.width)}x${Math.round(r.height)}): ${label(el)}`)
    }
    // Items a user reads or presses must not overlap: controls, the brand, the workspace, the selection, the badge.
    const items = all.filter(el => el.matches('button, select, .osw-brand, [data-os-optics-context], .osw-selection, .osw-badge, .osw-layout-reason, .osw-design-label'))
      .filter((el, _, list) => !list.some(other => other !== el && other.contains(el)))
    for (let i = 0; i < items.length; i++) {
      for (let j = i + 1; j < items.length; j++) {
        const a = items[i]!.getBoundingClientRect()
        const b = items[j]!.getBoundingClientRect()
        const w = Math.min(a.right, b.right) - Math.max(a.left, b.left)
        const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top)
        if (w > 0.5 && h > 0.5) problems.push(`overlap: ${label(items[i]!)} / ${label(items[j]!)}`)
      }
    }
    const mark = header.querySelector('.osw-brand > svg')
    const name = header.querySelector('.osw-brand-name')
    if (mark === null || mark.getBoundingClientRect().width < 16 || mark.getBoundingClientRect().height < 16) problems.push('the brand mark shrank')
    if (name === null || !visible(name)) problems.push('the product name is hidden')
    return problems
  })
}

/** Whether the text is cut: the element or an ancestor that clips it (within the composer) is narrower than its text. */
async function textCut(page: Page, selector: string): Promise<boolean> {
  return await page.locator(selector).evaluate((el) => {
    for (let node: Element | null = el, depth = 0; node !== null && depth < 6; node = node.parentElement, depth++) {
      const cs = getComputedStyle(node)
      const clips = cs.overflowX !== 'visible' || cs.textOverflow === 'ellipsis' || cs.webkitLineClamp !== 'none'
      if (clips && node instanceof HTMLElement && (node.scrollWidth > node.clientWidth + 1 || node.scrollHeight > node.clientHeight + 1)) return true
    }
    return false
  })
}

/**
 * The view switch names the current view on screen (the others may show their icon only), and every view keeps its name
 * for a screen reader and its tooltip.
 */
async function expectViewNamed(page: Page, view: 'presentation' | 'workspace' | 'chat', words: typeof wbEn, tag: string): Promise<void> {
  for (const v of ['presentation', 'workspace', 'chat'] as const) {
    const button = page.getByRole('group', { name: words['view.group'], exact: true }).getByRole('button', { name: words[`view.${v}`], exact: true })
    await expect(button, `${tag} ${v}`).toHaveAttribute('aria-pressed', String(v === view))
    await expect(button, `${tag} ${v}`).toHaveAttribute('title', words[`view.${v}Hint`])
    if (v === view) await expect(button.locator('.osw-btn-text'), `${tag}: the current view is named`).toBeVisible()
  }
}

/** Chat Only, in the header: nothing that lays out a chat card, and the view switch right beside About. */
async function expectChatOnlyHeader(page: Page, words: typeof wbEn, tag: string): Promise<void> {
  await expectViewNamed(page, 'chat', words, tag)
  for (const gone of ['modes', 'reset-layout', 'layout-reason', 'layout-reason-panel', 'follow-agent', 'viewer-badge']) {
    await expect(page.locator(`[data-os-optics-${gone}]`), `${tag} ${gone}`).toHaveCount(0)
  }
  const [views, about] = await Promise.all([page.locator('[data-os-optics-views]').boundingBox(), page.locator('[data-os-optics-about]').boundingBox()])
  expect(about!.x - (views!.x + views!.width), `${tag}: no gap before About`).toBeLessThanOrEqual(12)
  expect(await headerProblems(page), tag).toEqual([])
  expect(await headerRows(page), tag).toBe(1)
}

async function headerRows(page: Page): Promise<number> {
  return await page.evaluate(() => {
    // Groups whose vertical centres lie within half a control of each other share a row.
    const centres = [...document.querySelectorAll('[data-os-optics-header] > .osw-hgroup')]
      .map(g => { const r = g.getBoundingClientRect(); return r.top + r.height / 2 }).sort((a, b) => a - b)
    let rows = 0
    let last = -Infinity
    for (const c of centres) { if (c - last > 14) rows++; last = c }
    return rows
  })
}


/** The About panel lies inside the window horizontally, below the header, and nothing in it is cut or overflows. */
async function assertPanelFits(page: Page, size: Size, tag: string): Promise<void> {
  const panel = page.locator('[data-os-optics-about-panel]')
  const [box, header] = await Promise.all([panel.boundingBox(), page.locator('[data-os-optics-header]').boundingBox()])
  expect(box!.y, `${tag} below the header`).toBeGreaterThanOrEqual(header!.y + header!.height - 1)
  expect(box!.x, `${tag} left edge`).toBeGreaterThanOrEqual(0)
  expect(box!.x + box!.width, `${tag} right edge`).toBeLessThanOrEqual(size.width)
  const problems = await panel.evaluate((root) => {
    const out: string[] = []
    const r = root.getBoundingClientRect()
    for (const el of [root, ...root.querySelectorAll<HTMLElement>('*')]) {
      if (!(el instanceof HTMLElement) || el.offsetParent === null && el !== root) continue
      const b = el.getBoundingClientRect()
      if (b.width === 0 || b.height === 0) continue
      if (b.left < r.left - 0.5 || b.right > r.right + 0.5) out.push(`outside the panel: ${el.tagName} ${el.textContent?.slice(0, 30)}`)
      if (el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflowX !== 'visible') out.push(`clipped: ${el.tagName} ${el.textContent?.slice(0, 30)}`)
      if (el.matches('button, summary') && (b.height < 24 || b.width < 24)) out.push(`control under 24px: ${el.textContent}`)
    }
    return out
  })
  expect(problems, tag).toEqual([])
}

/** The agent's longest kind of reason (just under the follower's cap, so it is shown whole), per UI language. */
const LONG_REASON: Readonly<Record<'en-US' | 'zh-CN', string>> = {
  'en-US': 'Docking the chat beside the Viewer so the spot diagram, the ray fan and both expander variants stay in view while I compare their 780 nm spot sizes with your 50 mm length budget.',
  'zh-CN': '把对话停靠在查看器旁边，这样在对比两片式和三片式扩束方案在 780 nm 下的光斑尺寸与 50 mm 总长预算时，点列图、光线扇形图和两个方案都能同时看到；你随时可以改回浮动或最小化。',
}
let eventSeq = 0
/** Append one fresh agent `ui.layout` event to the workspace's events file (the follower tails it). */
function writeAgentLayout(rt: Runtime, reason: string): void {
  mkdirSync(join(rt.workspace, '.os-optics'), { recursive: true })
  const line = { type: 'ui.layout', seq: ++eventSeq, t: new Date().toISOString(), chat_mode: 'docked', source: 'agent', ttl_s: 3600, reason }
  appendFileSync(join(rt.workspace, EVENTS_PATH), `${JSON.stringify(line)}\n`)
}

test.describe('header and Viewer layout', () => {
  let rt: Runtime
  test.beforeAll(async () => {
    rt = await startRuntime('header-brand', { env: { OS_OPTICS_VERSION: PRODUCT_VERSION } })
    // A Viewer like the Kit's Live page: it echoes selections with their context and takes the layout.
    await rt.restartViewer({ capabilities: ['context', LAYOUT_CAPABILITY] })
    rt.writeViewerEndpoint()
  })
  test.afterAll(async () => { await rt?.stop() })

  for (const [locale, colorScheme] of [['en-US', 'light'], ['zh-CN', 'light'], ['en-US', 'dark'], ['zh-CN', 'dark']] as const) {
    test(`every header word is whole and every control usable (${locale}, ${colorScheme})`, async ({ browser }, info) => {
      test.setTimeout(420_000)
      const reason = LONG_REASON[locale]
      const words = locale === 'zh-CN' ? wbZh : wbEn
      expect([...reason].length).toBeLessThan(LAYOUT_REASON_MAX)
      // The agent laid the chat out and said why: every page below replays this event (it stays fresh for an hour).
      writeAgentLayout(rt, reason)
      for (const size of SIZES) {
        const page = await newPage(browser, { locale, colorScheme, size })
        await openWorkbench(page, rt)
        await viewerAnnounced(page, LAYOUT_CAPABILITY)
        // The longest state the header has: a selection from the Viewer and the view switch.
        expect(await page.evaluate(() => globalThis.__OS_OPTICS_WORKBENCH__!.selectNode('lens-group/L1-front-doublet'))).toBe(true)
        await expect(page.locator('[data-os-optics-selection]')).toHaveCount(1)
        await expect(page.locator('[data-os-optics-viewer-layout]')).toBeVisible()
        await page.evaluate(() => document.fonts.ready)
        const tag = `header-${locale}-${colorScheme}-${size.width}x${size.height}@${size.scale}x`
        await page.screenshot({ path: shotPath(tag, info.outputDir), fullPage: false })
        expect(await headerProblems(page), tag).toEqual([])
        await expectViewNamed(page, 'presentation', words, tag)
        // At a desktop window with the sidebar open the header is one toolbar row, as the runtime's own.
        if (size.width >= 1280) expect(await headerRows(page), tag).toBe(1)

        // The agent's reason: one short control in the toolbar, the whole text on demand below it.
        const reasonButton = page.locator('[data-os-optics-layout-reason]')
        await expect(reasonButton).toBeVisible({ timeout: 30_000 })
        expect(await reasonButton.getAttribute('aria-label')).toContain(reason)
        expect(await headerProblems(page), `${tag} reason`).toEqual([])
        if (size.width >= 1280) expect(await headerRows(page), `${tag} reason`).toBe(1)
        await reasonButton.click()
        const panel = page.locator('[data-os-optics-layout-reason-panel]')
        await expect(panel).toBeVisible()
        await expect(panel.locator('.osw-reason-text')).toHaveText(reason)
        const [panelBox, headerBox] = await Promise.all([panel.boundingBox(), page.locator('[data-os-optics-header]').boundingBox()])
        expect(panelBox!.y, `${tag} reason panel below the header`).toBeGreaterThanOrEqual(headerBox!.y + headerBox!.height - 1)
        expect(panelBox!.x).toBeGreaterThanOrEqual(0)
        expect(panelBox!.x + panelBox!.width).toBeLessThanOrEqual(size.width)
        expect(panelBox!.y + panelBox!.height).toBeLessThanOrEqual(size.height)
        await page.screenshot({ path: shotPath(`${tag}-reason`, info.outputDir), fullPage: false })
        await reasonButton.press('Escape')
        await expect(panel).toHaveCount(0)

        // Chat Only with the reason open: the reason goes with the chat card it is about, and stays closed on the return.
        const view = (v: string) => page.locator(`[data-os-optics-view-button="${v}"]`)
        await reasonButton.click()
        await expect(panel).toBeVisible()
        await view('chat').click()
        await expectChatOnlyHeader(page, words, `${tag} chat after a reason`)
        await view('presentation').click()
        await expect(reasonButton).toBeVisible()
        await expect(panel).toHaveCount(0)
        await expect(page.locator('[data-os-optics-mode-button]')).toHaveCount(3)

        // The user chose the presentation: the agent is paused and "Follow agent" takes the reason's place.
        await page.locator('[data-os-optics-mode-button="docked"]').click()
        await expect(page.locator('[data-os-optics-follow-agent]')).toBeVisible()
        await expect(page.locator('[data-os-optics-follow-agent]')).toHaveText(words['layout.follow'])
        await expect(reasonButton).toHaveCount(0)
        expect(await headerProblems(page), `${tag} follow`).toEqual([])
        if (size.width >= 1280) expect(await headerRows(page), `${tag} follow`).toBe(1)
        await page.screenshot({ path: shotPath(`${tag}-follow`, info.outputDir), fullPage: false })

        // Chat Only after a manual chat position: Follow agent has nothing to lay out either, and is back with the card.
        await view('chat').click()
        await expectChatOnlyHeader(page, words, `${tag} chat after a manual position`)
        await page.screenshot({ path: shotPath(`${tag}-chat`, info.outputDir), fullPage: false })
        await view('workspace').click()
        await expectViewNamed(page, 'workspace', words, `${tag} engineering`)
        await expect(page.locator('[data-os-optics-follow-agent]')).toBeVisible()
        expect(await headerProblems(page), `${tag} engineering`).toEqual([])
        if (size.width >= 1280) expect(await headerRows(page), `${tag} engineering`).toBe(1)
        await page.context().close()
      }
    })
  }

  test('every OS Optics mark in the app is mark #06, drawn in the text colour and at full size', async ({ browser }, info) => {
    for (const colorScheme of ['light', 'dark'] as const) {
      const page = await newPage(browser, { colorScheme, size: SIZES[0] })
      await openWorkbench(page, rt)
      await expect(page.locator('[data-os-optics-header] .osw-brand > svg[data-os-optics-mark="06"]')).toHaveCount(1)
      // The sidebar's brand slot draws the plugin's mark: without it the runtime would draw its own fallback there.
      await expect.poll(async () => await page.locator('svg[data-os-optics-mark="06"]').count()).toBeGreaterThanOrEqual(2)
      await page.locator('[data-os-optics-about]').click()
      await expect(page.locator('[data-os-optics-about-panel] .osw-about-title > svg[data-os-optics-mark="06"]')).toHaveCount(1)
      const marks = await page.evaluate(() => [...document.querySelectorAll('svg[data-os-optics-mark]')].map(svg => {
        const r = svg.getBoundingClientRect()
        const glyph = (svg as SVGSVGElement).getBBox()
        return {
          viewBox: svg.getAttribute('viewBox'), hidden: svg.getAttribute('aria-hidden'), size: [r.width, r.height],
          paths: [...svg.querySelectorAll('path')].map(p => ({ d: p.getAttribute('d'), fill: getComputedStyle(p).fill })),
          color: getComputedStyle(svg).color, glyph: [glyph.x, glyph.y, glyph.width, glyph.height],
        }
      }))
      for (const mark of marks) {
        expect(mark.viewBox).toBe(OS_OPTICS_MARK_VIEWBOX)
        expect(mark.hidden).toBe('true')
        expect(mark.paths.map(p => p.d)).toEqual([...OS_OPTICS_MARK_PATHS])
        // currentColor: the glyph takes the colour of the text around it, in light and dark alike.
        for (const p of mark.paths) expect(p.fill).toBe(mark.color)
      }
      // The glyph fills the crop (60 units) of every mark on screen (the minimized pill's is not displayed here).
      const shown = marks.filter(mark => (mark.size[0] ?? 0) > 0 && (mark.size[1] ?? 0) > 0)
      expect(shown.length, 'header, sidebar and About marks on screen').toBeGreaterThanOrEqual(3)
      for (const mark of shown) expect(mark.glyph[3]).toBeGreaterThan(54)
      // No earlier mark and no runtime fallback (the DeepSeek fish) anywhere in the document.
      const html = await page.content()
      expect(html).not.toContain('M18 3c5 4 7.5 9 7.5 15')
      expect(html).not.toContain('M22.9168 1.43018')
      await page.screenshot({ path: shotPath(`mark-06-${colorScheme}`, info.outputDir) })
      await page.context().close()
    }
  })

  test('the About panel opens below the header and inside the window', async ({ browser }, info) => {
    for (const locale of ['en-US', 'zh-CN']) {
      const page = await newPage(browser, { locale, size: SIZES[2] })
      await openWorkbench(page, rt)
      await page.locator('[data-os-optics-about]').click()
      const panel = page.locator('[data-os-optics-about-panel]')
      await expect(panel).toBeVisible()
      await expect(panel.locator('[data-os-optics-about-fact]').first()).toBeVisible()
      const [box, header] = await Promise.all([panel.boundingBox(), page.locator('[data-os-optics-header]').boundingBox()])
      expect(box!.y).toBeGreaterThanOrEqual(header!.y + header!.height - 1)
      expect(box!.x).toBeGreaterThanOrEqual(0)
      expect(box!.x + box!.width).toBeLessThanOrEqual(SIZES[2]!.width)
      await page.screenshot({ path: shotPath(`about-${locale}-900x700`, info.outputDir) })
      await page.context().close()
    }
  })

  /** A laptop window and a narrow 480 px window (the narrowest at which the header still shows About; the panel is 360 px wide). */
  const ABOUT_SIZES: readonly Size[] = [SIZES[2]!, { width: 480, height: 760, scale: 1 }]
  for (const [locale, colorScheme] of [['en-US', 'light'], ['zh-CN', 'light'], ['en-US', 'dark'], ['zh-CN', 'dark']] as const) {
    test(`About: OS Optics by default, technical details on demand, by keyboard (${locale}, ${colorScheme})`, async ({ browser }, info) => {
      test.setTimeout(240_000)
      const words = locale === 'zh-CN' ? wbZh : wbEn
      for (const size of ABOUT_SIZES) {
        const tag = `about-${locale}-${colorScheme}-${size.width}x${size.height}`
        const page = await newPage(browser, { locale, colorScheme, size, clipboard: true })
        await openWorkbench(page, rt)
        await page.evaluate(() => document.fonts.ready)

        // The About button opens the panel from the keyboard; Copy diagnostics takes the focus.
        const aboutButton = page.locator('[data-os-optics-about]')
        await expect(aboutButton, `${tag} About is reachable in the window`).toBeInViewport({ ratio: 1 })
        await aboutButton.focus()
        await page.keyboard.press('Enter')
        const panel = page.locator('[data-os-optics-about-panel]')
        await expect(panel).toBeVisible()
        await expect(aboutButton).toHaveAttribute('aria-expanded', 'true')
        const copy = panel.locator('[data-os-optics-copy-diagnostics]')
        await expect(copy).toBeFocused()
        await expect(copy).toHaveAccessibleName(words['about.copy'])
        await expect(copy).toHaveAccessibleDescription(words['about.copyHint'])

        // By default: OS Optics, its version as the launcher gave it, the Viewer's status, and the support controls.
        await expect(panel).toHaveAccessibleName(words['product.name'])
        await expect(panel.locator('[data-os-optics-about-product]')).toHaveText(words['product.name'])
        await expect(panel.locator('[data-os-optics-about-fact="product-version"]')).toHaveText(PRODUCT_VERSION)
        await expect(panel.locator('[data-os-optics-about-fact="viewer-status"]')).toHaveText(words['viewer.state.connected'])
        await expect(panel.locator('[data-os-optics-about-close]')).toBeVisible()
        const details = panel.locator('[data-os-optics-about-details]')
        const toggle = details.locator('[data-os-optics-about-details-toggle]')
        await expect(toggle).toHaveText(words['about.details'])
        await expect(details).not.toHaveAttribute('open', /.*/)
        for (const key of ['plugin-version', 'kit-version', 'viewer-instance']) {
          await expect(panel.locator(`[data-os-optics-about-fact="${key}"]`), `${tag} ${key} collapsed`).toBeHidden()
        }
        // What a user reads before opening the details: the OS Optics version, and no runtime name or version.
        const collapsedText = await panel.innerText()
        expect(collapsedText, tag).toContain(PRODUCT_VERSION)
        expect(collapsedText, tag).toContain(words['about.productVersion'])
        expectNoRuntime(collapsedText, `${tag} collapsed`)
        await assertPanelFits(page, size, tag)
        await page.screenshot({ path: shotPath(`${tag}-default`, info.outputDir) })

        // Tab: Copy diagnostics, Close, then the details toggle; Enter opens it.
        await page.keyboard.press('Tab')
        await expect(panel.locator('[data-os-optics-about-close]')).toBeFocused()
        await page.keyboard.press('Tab')
        await expect(toggle).toBeFocused()
        await page.keyboard.press('Enter')
        await expect(details).toHaveAttribute('open', '')
        const pluginFact = panel.locator('[data-os-optics-about-fact="plugin-version"]')
        await expect(pluginFact).toBeVisible()
        await expect(pluginFact).toHaveText(MANIFEST.version)
        await expect(panel.locator('[data-os-optics-about-fact="kit-version"]')).toHaveText('fixture')
        await expect(panel.locator('[data-os-optics-about-fact="viewer-instance"]')).toHaveText(rt.viewer.instanceId)
        for (const label of ['about.pluginVersion', 'about.kitVersion', 'about.viewerInstance'] as const) {
          await expect(details.locator('dt', { hasText: words[label] }), `${tag} ${label}`).toBeVisible()
        }
        // The technical details are exactly these three: no runtime row, under any name.
        await expect(details.locator('dt')).toHaveCount(3)
        // The whole expanded panel: the OS Optics version and the remaining facts, and no runtime name or version.
        const expandedText = await panel.innerText()
        for (const fact of [PRODUCT_VERSION, MANIFEST.version, 'fixture', rt.viewer.instanceId]) expect(expandedText, `${tag} ${fact}`).toContain(fact)
        expectNoRuntime(expandedText, `${tag} expanded`)
        await assertPanelFits(page, size, tag)
        await page.screenshot({ path: shotPath(`${tag}-details`, info.outputDir) })
        // Space closes and opens it again; the focus stays on the toggle.
        await page.keyboard.press('Space')
        await expect(details).not.toHaveAttribute('open', /.*/)
        await expect(pluginFact).toBeHidden()
        await page.keyboard.press('Space')
        await expect(details).toHaveAttribute('open', '')
        await expect(toggle).toBeFocused()

        // Copy diagnostics (by keyboard): the same redacted text as the diagnostics() hook, with the same line keys.
        await copy.focus()
        await page.keyboard.press('Enter')
        await expect(panel.locator('[data-os-optics-copy-state]')).toHaveAttribute('data-os-optics-copy-state', 'copied')
        await expect(panel.locator('[data-os-optics-copy-state]')).toHaveText(words['about.copied'])
        const copied = await page.evaluate(() => navigator.clipboard.readText())
        const hook = await page.evaluate(() => globalThis.__OS_OPTICS_WORKBENCH__!.diagnostics())
        const keys = (text: string) => text.trim().split('\n').map(line => line.slice(0, line.indexOf(':')))
        expect(keys(copied), tag).toEqual(keys(hook))
        for (const key of DIAGNOSTICS_KEYS) expect(keys(copied), `${tag} ${key}`).toContain(key)
        // Line for line the hook's text (only the time it was generated differs).
        const timeless = (text: string) => text.split('\n').filter(line => !line.startsWith('Generated: '))
        expect(timeless(copied), tag).toEqual(timeless(hook))
        expect(copied).toMatch(/^Kit version: fixture$/m)
        expect(copied).toMatch(new RegExp(`^Host locale: ${locale.slice(0, 2)}`, 'm'))
        expect(copied).toMatch(new RegExp(`^Theme: ${colorScheme}$`, 'm'))
        // The support summary names no runtime and no runtime version either.
        expectNoRuntime(copied, `${tag} copied diagnostics`)
        // Still redacted: neither the launch token nor the Viewer's secret.
        const token = new URL(rt.url).searchParams.get('token')
        if (token !== null && token !== '') expect(copied).not.toContain(token)
        const secret = (rt.viewer as unknown as { secret?: string }).secret
        if (secret !== undefined) expect(copied).not.toContain(secret)

        // Escape from inside the panel closes it and gives the focus back to About.
        await toggle.focus()
        await page.keyboard.press('Escape')
        await expect(panel).toHaveCount(0)
        await expect(aboutButton).toBeFocused()
        await expect(aboutButton).toHaveAttribute('aria-expanded', 'false')
        // Opened again, the details start collapsed.
        await page.keyboard.press('Enter')
        await expect(panel.locator('[data-os-optics-about-details]')).not.toHaveAttribute('open', /.*/)
        await page.context().close()
      }
    })
  }

  test('the Viewer opens as Command Center; Engineering View is the user\'s choice, kept across a reload', async ({ browser }, info) => {
    const layoutsSent = () => rt.viewer.reports()
      .filter(r => r.kind === 'received' && (r.message as { type?: string }).type === 'os-optics.layout')
      .map(r => (r.message as { layout: string }).layout)
    const viewerLayout = async (page: Page) => await (await viewerDocument(page)).evaluate(() => document.body.dataset.layout ?? null)
    const page = await newPage(browser)
    await openWorkbench(page, rt)
    await viewerAnnounced(page, LAYOUT_CAPABILITY)
    const views = page.locator('[data-os-optics-viewer-layout]')
    const engineering = page.locator('[data-os-optics-view-button="workspace"]')
    const commandCenter = page.locator('[data-os-optics-view-button="presentation"]')
    expect(DEFAULT_VIEWER_LAYOUT).toBe('presentation')
    await expect(views).toHaveAttribute('data-os-optics-viewer-layout', DEFAULT_VIEWER_LAYOUT)
    await expect(commandCenter).toHaveAttribute('aria-pressed', 'true')
    await expect(engineering).toHaveAttribute('aria-pressed', 'false')
    await expect.poll(() => viewerLayout(page)).toBe(DEFAULT_VIEWER_LAYOUT)
    expect(layoutsSent().at(-1)).toBe(DEFAULT_VIEWER_LAYOUT)

    await engineering.click()
    await expect(engineering).toHaveAttribute('aria-pressed', 'true')
    await expect.poll(() => viewerLayout(page)).toBe('workspace')
    expect(layoutsSent().at(-1)).toBe('workspace')
    await page.screenshot({ path: shotPath('layout-engineering-1280x792', info.outputDir) })

    // A reload (a new Viewer connection) restores the choice for this workspace.
    const before = layoutsSent().length
    await page.reload()
    await openWorkbench(page, rt)
    await viewerAnnounced(page, LAYOUT_CAPABILITY)
    await expect(engineering).toHaveAttribute('aria-pressed', 'true')
    await expect.poll(() => viewerLayout(page)).toBe('workspace')
    expect(layoutsSent().slice(before)).not.toContain(DEFAULT_VIEWER_LAYOUT)

    // Back to Command Center; the next reload opens there again.
    await commandCenter.click()
    await expect.poll(() => viewerLayout(page)).toBe(DEFAULT_VIEWER_LAYOUT)
    await page.reload()
    await openWorkbench(page, rt)
    await viewerAnnounced(page, LAYOUT_CAPABILITY)
    await expect(commandCenter).toHaveAttribute('aria-pressed', 'true')
    await expect.poll(() => viewerLayout(page)).toBe(DEFAULT_VIEWER_LAYOUT)
    await page.context().close()
  })

  test('a Viewer that keeps its own layout is shown as it is, and a press sends the choice again', async ({ browser }, info) => {
    const layoutsSent = () => rt.viewer.reports()
      .filter(r => r.kind === 'received' && (r.message as { type?: string }).type === 'os-optics.layout')
      .map(r => (r.message as { layout: string }).layout)
    const page = await newPage(browser)
    await openWorkbench(page, rt)
    await viewerAnnounced(page, LAYOUT_CAPABILITY)
    const views = page.locator('[data-os-optics-viewer-layout]')
    const engineering = page.locator('[data-os-optics-view-button="workspace"]')
    const commandCenter = page.locator('[data-os-optics-view-button="presentation"]')
    const frame = await viewerDocument(page)
    const stub = (call: 'keep' | 'take' | 'announce') => frame.evaluate((c) => {
      const s = (window as unknown as { __osViewerStub: { keepLayout(k: boolean): boolean; announce(): boolean } }).__osViewerStub
      return c === 'announce' ? s.announce() : s.keepLayout(c === 'keep')
    }, call)
    const shown = () => frame.evaluate(() => document.body.dataset.layout ?? null)
    await expect(commandCenter).toHaveAttribute('aria-pressed', 'true')
    await expect.poll(shown).toBe(DEFAULT_VIEWER_LAYOUT)

    // An older Kit, or one keeping its own choice: it takes the message and stays as it was.
    await stub('keep')
    await engineering.click()
    await expect.poll(() => layoutsSent().at(-1)).toBe('workspace')
    expect(await shown()).toBe(DEFAULT_VIEWER_LAYOUT)
    // Until the Viewer says otherwise the switch shows the choice. One ready that names another layout may be outdated,
    // so the choice is sent again; the ready after that settles it.
    const sent = layoutsSent().length
    expect(await stub('announce')).toBe(true)
    await expect.poll(() => layoutsSent().length).toBeGreaterThan(sent)
    expect(await stub('announce')).toBe(true)
    await expect(views).toHaveAttribute('data-os-optics-viewer-layout', DEFAULT_VIEWER_LAYOUT)
    await expect(commandCenter).toHaveAttribute('aria-pressed', 'true')
    await expect(engineering).toHaveAttribute('aria-pressed', 'false')
    await expect(views).toHaveAttribute('data-os-optics-viewer-layout-kept', 'viewer')
    await page.screenshot({ path: shotPath('layout-viewer-kept-1280x792', info.outputDir) })

    // The Viewer takes layouts again: a press sends the choice again, though it was stored already.
    await stub('take')
    const before = layoutsSent().length
    await engineering.click()
    await expect.poll(() => layoutsSent().length).toBeGreaterThan(before)
    expect(layoutsSent().at(-1)).toBe('workspace')
    await expect.poll(shown).toBe('workspace')
    expect(await stub('announce')).toBe(true)
    await expect(engineering).toHaveAttribute('aria-pressed', 'true')
    await expect(views).not.toHaveAttribute('data-os-optics-viewer-layout-kept', /./)
    await page.context().close()
  })

  test('a Viewer that did not announce the layout is sent none; the view switch stays the user\'s', async ({ browser }) => {
    await rt.restartViewer({ capabilities: ['context'] })
    rt.writeViewerEndpoint()
    try {
      const before = rt.viewer.reports().length
      const page = await newPage(browser)
      await openWorkbench(page, rt)
      await viewerAnnounced(page, 'context')
      // The switch is the workbench's own (Chat Only needs no Viewer), so it is there; pressing it sends nothing.
      await expect(page.locator('[data-os-optics-views]')).toBeVisible()
      await page.locator('[data-os-optics-view-button="workspace"]').click()
      await expect(page.locator('[data-os-optics-view-button="workspace"]')).toHaveAttribute('aria-pressed', 'true')
      await page.waitForTimeout(1000)
      expect(rt.viewer.reports().slice(before).filter(r => (r.message as { type?: string } | undefined)?.type === 'os-optics.layout')).toEqual([])
      expect(rt.viewer.reports().slice(before).filter(r => r.kind === 'rejected')).toEqual([])
      expect(await headerProblems(page)).toEqual([])
      await page.context().close()
    } finally {
      await rt.restartViewer({ capabilities: ['context', LAYOUT_CAPABILITY] })
      rt.writeViewerEndpoint()
    }
  })

  test('the composer speaks about optics in the user\'s language, before and after the first turn', async ({ browser }, info) => {
    test.setTimeout(240_000)
    const selector = '[data-os-optics-chat] [data-os-optics-placeholder]'
    for (const [locale, dict, size] of [['en-US', brandEn, SIZES[0]!], ['zh-CN', brandZh, SIZES[2]!]] as const) {
      const page = await newPage(browser, { locale, size })
      await openWorkbench(page, rt)
      const placeholder = page.locator(selector)
      await expect(placeholder).toHaveAttribute('data-os-optics-placeholder', 'start')
      await expect(placeholder).toHaveText(dict['placeholder.start'])
      expect(await textCut(page, selector)).toBe(false)
      await page.screenshot({ path: shotPath(`composer-start-${locale}-${size.width}x${size.height}`, info.outputDir) })
      await submitBrief(page, 'Lay out a 2x beam expander for 780 nm.')
      await expect(placeholder).toHaveAttribute('data-os-optics-placeholder', 'continue', { timeout: 60_000 })
      await expect(placeholder).toHaveText(dict['placeholder.continue'])
      // The composer of a Session with turns shows one line: the text fits it whole.
      expect(await textCut(page, selector)).toBe(false)
      await page.screenshot({ path: shotPath(`composer-continue-${locale}-${size.width}x${size.height}`, info.outputDir) })
      await page.context().close()
    }
  })

  test('plan mode keeps the runtime\'s own composer text', async ({ browser }, info) => {
    const selector = '[data-os-optics-chat] [data-os-optics-placeholder]'
    const page = await newPage(browser)
    await openWorkbench(page, rt)
    const placeholder = page.locator(selector)
    await expect(placeholder).toHaveAttribute('data-os-optics-placeholder', 'start')
    // The runtime's own command: typed, picked from the command list, and run.
    await submitBrief(page, '/plan')
    await page.keyboard.press('Enter')
    await expect(placeholder).toHaveAttribute('data-os-optics-placeholder', 'plan')
    const text = (await placeholder.textContent())?.trim() ?? ''
    expect(text).not.toBe('')
    expect([brandEn['placeholder.start'], brandEn['placeholder.continue']]).not.toContain(text)
    await page.screenshot({ path: shotPath('composer-plan-en-US', info.outputDir) })
    await page.context().close()
  })

  test('Settings names the product version only: no "Built on DeepSeek Harness" line, no runtime version', async ({ browser }, info) => {
    for (const [locale, dict] of [['en-US', brandEn], ['zh-CN', brandZh]] as const) {
      for (const colorScheme of ['light', 'dark'] as const) {
        const page = await newPage(browser, { locale, colorScheme })
        await openWorkbench(page, rt, { viewer: 'any' })
        // Settings is the first entry of the sidebar's account menu (signed out here).
        await page.locator('button[data-signed-out]').click()
        await page.getByRole('menuitem').first().click()
        const row = page.locator('[data-os-optics-version-row]')
        await expect(row).toHaveAttribute('data-os-optics-version-row', 'ready')
        await expect(row.locator('[data-os-optics-product-version]')).toHaveText(dict['version.product'].replace('{version}', PRODUCT_VERSION))
        // The whole row is the product version (pre-release suffix included): no runtime name or version.
        await expect(row).toHaveText(dict['version.product'].replace('{version}', PRODUCT_VERSION))
        await expect(row.locator('[data-os-optics-runtime-version], .osw-version-secondary')).toHaveCount(0)
        // The version row's group (Updates) names no runtime and shows no runtime version. The whole General page has no
        // attribution line and no runtime version either; its other runtime rows (DeepSeek chat import, the DSH
        // recommendation row) are the composition's, which this test runtime does not apply (the Agent's GUI check
        // covers them in the shipped profiles).
        const groupText = await row.evaluate(el => (el.parentElement?.parentElement as HTMLElement | null)?.innerText ?? '')
        expect(groupText, `${locale} ${colorScheme}`).toContain(PRODUCT_VERSION)
        expectNoRuntime(groupText, `Settings → General → Updates ${locale} ${colorScheme}`)
        const dialogText = await page.locator('[role="dialog"]').last().innerText()
        for (const removed of [/Built on/i, /基于[^\n]*构建/]) expect(dialogText, `${locale} ${colorScheme}`).not.toMatch(removed)
        expect(dialogText.includes(MANIFEST.engines.dsh), `${locale} ${colorScheme}: no runtime version in Settings → General`).toBe(false)
        // One version row: the runtime's own is shadowed, not shown beside it.
        await expect(row).toHaveCount(1)
        expect(await row.evaluate(el => el.parentElement?.parentElement?.querySelectorAll('[data-os-optics-version-row]').length)).toBe(1)
        await row.scrollIntoViewIfNeeded()
        await page.screenshot({ path: shotPath(`settings-version-${locale}-${colorScheme}`, info.outputDir) })
        await page.context().close()
      }
    }
  })

  test('Settings → Agent presets names OS Optics, not the runtime or its vendor, in English and Chinese (issue #8)', async ({ browser }, info) => {
    // The runtime's own Settings nav label for the section (`settings.agentPreset` `nav`, which names neither).
    const NAV = { 'en-US': 'Agent presets', 'zh-CN': 'Agent 预设' } as const
    const CREATOR = {
      'en-US': `Customize ${PRODUCT_NAME} through conversation.`,
      'zh-CN': `用对话定制 ${PRODUCT_NAME}：`,
    } as const
    for (const [locale, language] of [['en-US', 'en'], ['zh-CN', 'zh']] as const) {
      const page = await newPage(browser, { locale })
      await openWorkbench(page, rt, { viewer: 'any' })
      await page.locator('button[data-signed-out]').click()
      await page.getByRole('menuitem').first().click()
      const dialog = page.locator('[role="dialog"]').last()
      await dialog.getByText(NAV[locale], { exact: true }).first().click()
      // The section itself: the dialog's other pages and nav rows are the runtime's (some are the composition's to drop).
      const section = dialog.locator('section').filter({ has: page.getByRole('heading', { level: 2, name: NAV[locale] }) }).first()
      const chat = section.locator('[data-agent-preset-id="chat"]')
      await expect(chat).toBeVisible()
      await expect(chat).toContainText(CHAT_DESCRIPTION[language]!)
      const cordis = section.locator('[data-agent-preset-id="cordis"]')
      await expect(cordis).toContainText(CREATOR[locale])
      const text = await section.innerText()
      for (const removed of [/\bDSH\b/, /DeepSeek/, /深度求索/]) expect(text, `Settings → Agent presets ${locale}`).not.toMatch(removed)
      expect(text, locale).toContain(PRODUCT_NAME)
      // Creator mode's guide, opened from its card's first help button (after the card's own button), names OS Optics
      // too: the guide dialog reads the same copy.
      await cordis.getByRole('button').nth(1).click()
      const guide = page.locator('[role="dialog"]').last()
      await expect(guide).toContainText(PRODUCT_NAME)
      for (const removed of [/\bDSH\b/, /DeepSeek/]) expect(await guide.innerText(), `Creator mode guide ${locale}`).not.toMatch(removed)
      await page.screenshot({ path: shotPath(`settings-agent-presets-${locale}`, info.outputDir) })
      await page.context().close()
    }
  })
})

test.describe('default workspace name', () => {
  let rt: Runtime
  let dataDir: string
  test.beforeAll(async () => {
    // The launcher's data folder: its `workspace` is the default workspace (here a link to the run's workspace, so
    // the folder is matched as the registry stores it).
    const base = resolve(process.env.OS_OPTICS_WB_RUNTIME_DIR || join(import.meta.dirname, '../../.e2e-runtime'))
    mkdirSync(base, { recursive: true })
    dataDir = mkdtempSync(join(base, 'oso-data-'))
    rt = await startRuntime('default-workspace', { env: { OS_OPTICS_VERSION: PRODUCT_VERSION, OS_OPTICS_DATA: dataDir } })
    symlinkSync(rt.workspace, join(dataDir, 'workspace'))
  })
  test.afterAll(async () => {
    await rt?.stop()
    if (dataDir !== undefined) rmSync(dataDir, { recursive: true, force: true })
  })

  /** Every place the runtime prints the title (sidebar, composer's workspace picker) besides the header. */
  const shown = (page: Page, title: string) => page.getByText(title, { exact: true })
  const context = (page: Page) => page.locator('[data-os-optics-context]')

  test('the runtime\'s folder name becomes the product name in the user\'s language; the user\'s own title stays', async ({ browser }, info) => {
    const id = rt.registration.workspace.workspaceId
    let page = await newPage(browser)
    await openWorkbench(page, rt)
    await expect(context(page)).toContainText(DEFAULT_WORKSPACE_TITLES.en)
    await expect.poll(() => shown(page, DEFAULT_WORKSPACE_TITLES.en).count()).toBeGreaterThan(1)
    await expect(shown(page, 'workspace')).toHaveCount(0)
    await page.screenshot({ path: shotPath('default-workspace-en-US', info.outputDir) })
    await page.context().close()

    page = await newPage(browser, { locale: 'zh-CN' })
    await openWorkbench(page, rt)
    await expect(context(page)).toContainText(DEFAULT_WORKSPACE_TITLES['zh-CN'])
    await expect.poll(() => shown(page, DEFAULT_WORKSPACE_TITLES['zh-CN']).count()).toBeGreaterThan(1)
    await page.screenshot({ path: shotPath('default-workspace-zh-CN', info.outputDir) })

    // The user names it: the plugin never renames it again, in either language.
    await rt.api('workspace', 'rename', { workspaceId: id, title: 'Interferometer bench' })
    await expect(context(page)).toContainText('Interferometer bench')
    await page.reload()
    await openWorkbench(page, rt)
    await page.waitForTimeout(1500)
    await expect(context(page)).toContainText('Interferometer bench')
    await page.context().close()
    page = await newPage(browser)
    await openWorkbench(page, rt)
    await page.waitForTimeout(1500)
    await expect(context(page)).toContainText('Interferometer bench')
    await page.context().close()
  })
})

test.describe('default workspace name with two clients at once', () => {
  let rt: Runtime
  let dataDir: string
  test.beforeAll(async () => {
    const base = resolve(process.env.OS_OPTICS_WB_RUNTIME_DIR || join(import.meta.dirname, '../../.e2e-runtime'))
    mkdirSync(base, { recursive: true })
    dataDir = mkdtempSync(join(base, 'oso-data-'))
    rt = await startRuntime('default-workspace-two', { env: { OS_OPTICS_VERSION: PRODUCT_VERSION, OS_OPTICS_DATA: dataDir } })
    symlinkSync(rt.workspace, join(dataDir, 'workspace'))
  })
  test.afterAll(async () => {
    await rt?.stop()
    if (dataDir !== undefined) rmSync(dataDir, { recursive: true, force: true })
  })

  test('an English and a Chinese window open together: each renames at most once and the name then stays', async ({ browser }, info) => {
    test.setTimeout(180_000)
    const a = await newPage(browser, { locale: 'en-US' })
    const b = await newPage(browser, { locale: 'zh-CN' })
    // Every request a page makes that names the rename command.
    const renames: string[] = []
    for (const [name, page] of [['en', a], ['zh', b]] as const) {
      page.on('request', (r) => { if (/workspace[./]rename|"rename"|\brename\b/i.test(`${r.url()} ${r.postData() ?? ''}`)) renames.push(name) })
      page.on('websocket', ws => ws.on('framesent', (f) => { if (typeof f.payload === 'string' && /rename/i.test(f.payload)) renames.push(`${name}-ws`) }))
    }
    await Promise.all([openWorkbench(a, rt), openWorkbench(b, rt)])
    // Watch both windows for ten seconds: the title each shows (the registry's, as the sidebar shows it).
    const seen: Record<'en' | 'zh', string[]> = { en: [], zh: [] }
    for (let i = 0; i < 40; i++) {
      for (const [name, page] of [['en', a], ['zh', b]] as const) {
        const title = (await page.locator('[data-os-optics-context]').textContent())?.trim() ?? ''
        if (seen[name].at(-1) !== title) seen[name].push(title)
      }
      await a.waitForTimeout(250)
    }
    const final = seen.en.at(-1)!
    expect(Object.values(DEFAULT_WORKSPACE_TITLES)).toContain(final)
    expect(seen.zh.at(-1), 'both windows end on the same name').toBe(final)
    // The runtime's title was replaced (the count below is not empty because nothing was seen)...
    expect(renames.length, JSON.stringify(renames)).toBeGreaterThanOrEqual(1)
    // ...with at most one rename per window (the runtime's own title, or the window's start), never back and forth.
    expect(renames.filter(r => r.startsWith('en')).length, JSON.stringify(renames).slice(0, 300)).toBeLessThanOrEqual(1)
    expect(renames.filter(r => r.startsWith('zh')).length, JSON.stringify(renames).slice(0, 300)).toBeLessThanOrEqual(1)
    for (const name of ['en', 'zh'] as const) expect(seen[name].length, JSON.stringify(seen)).toBeLessThanOrEqual(3)
    console.log('two clients:', JSON.stringify({ seen, renames }))
    await a.screenshot({ path: shotPath('default-workspace-two-clients-en-US', info.outputDir) })
    await b.screenshot({ path: shotPath('default-workspace-two-clients-zh-CN', info.outputDir) })

    // The Chinese window's user chooses English in Settings (an explicit language switch, kept by the Host).
    const before = renames.length
    await b.locator('button[data-signed-out]').click()
    await b.getByRole('menuitem').first().click()
    await b.locator('button[aria-haspopup="menu"]').filter({ hasText: /中文/ }).click()
    await b.getByRole('menu').getByText('English', { exact: true }).click()
    await expect(a.locator('[data-os-optics-context]')).toContainText(DEFAULT_WORKSPACE_TITLES.en, { timeout: 15_000 })
    await a.waitForTimeout(4000)
    const afterSwitch = renames.slice(before)
    // One rename for the switch (by the window that switched, or by none if the name already matched), then quiet.
    expect(afterSwitch.length, JSON.stringify(afterSwitch)).toBeLessThanOrEqual(1)
    await expect(a.locator('[data-os-optics-context]')).toContainText(DEFAULT_WORKSPACE_TITLES.en)
    await b.screenshot({ path: shotPath('default-workspace-two-clients-switched-to-en', info.outputDir) })
    console.log('after the switch:', JSON.stringify(afterSwitch))
    await a.context().close()
    await b.context().close()
  })
})
