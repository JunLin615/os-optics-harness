/**
 * The client's boot page (series patch 22, packages/client/web boot-page.ts and boot-copy.ts): the first frame of
 * the application in the app window, after the startup window (patch 21) and before any plugin loads. It shows the
 * OS Optics mark and name, says what is happening in the app's language (Chinese or English), follows the app's theme
 * and, when something fails, names the failure as OS Optics's with the details selectable and copyable. Upstream drew
 * "HARNESS", "Loading plugins…" and an English-only "Failed to load plugins" here.
 *
 * boot-copy.ts runs from the series with Node's type stripping. With the applied tree (OSO_DESKTOP_TREE) the boot
 * page itself runs over a small stand-in DOM (the desktop tests have no DOM library), and the stylesheet, the web entry
 * and the generated product file are checked.
 */
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import { osoWebProductSource, parseOsoMark, readDesktopFile } from '../scripts/lib/apply.mjs'
import { productIconPath, readProduct } from '../scripts/lib/paths.mjs'
import { appliedTree, seriesNewFile, temporaryDirectory, treeSkip } from './support.mjs'

const typeStripping = Boolean(process.features.typescript)
const skip = typeStripping ? false : 'this Node runs no TypeScript (needs type stripping, Node 22.18+ or 23.6+)'
const product = readProduct()
const icon = readDesktopFile(productIconPath(product)).toString('utf8')
const WEB = ['packages', 'client', 'web', 'src']
/** Upstream's boot words and the runtime's names: none of them may be on the boot page. */
const OLD = /HARNESS|Harness|DeepSeek|\bDSH\b|Loading plugins|Failed to load plugins|深度求索/u
const CJK = /[一-鿿]/u

/** @returns boot-copy.ts (from the series, or from `tree`) with the generated product file, imported. */
async function bootCopyModule(t, tree) {
  const directory = temporaryDirectory(t, 'oso-desktop-boot-')
  const source = tree === undefined ? seriesNewFile(WEB.concat('boot-copy.ts').join('/')) : readFileSync(join(tree, ...WEB, 'boot-copy.ts'), 'utf8')
  writeFileSync(join(directory, 'boot-copy.ts'), source)
  writeFileSync(join(directory, 'oso-product.ts'), osoWebProductSource(product, icon))
  return import(pathToFileURL(join(directory, 'boot-copy.ts')).href)
}

test('the boot copy is OS Optics in Chinese and English; the app\'s language decides before the browser\'s', { skip }, async (t) => {
  const { bootCopy, bootLanguage } = await bootCopyModule(t)
  const en = bootCopy('en')
  const zh = bootCopy('zh-CN')
  assert.equal(en.lang, 'en')
  assert.equal(zh.lang, 'zh-CN')
  for (const copy of [en, zh]) {
    assert.equal(copy.product, product.productName)
    for (const [key, value] of Object.entries(copy)) assert.doesNotMatch(value, OLD, `${copy.lang}.${key}`)
    assert.ok(copy.starting.includes(product.productName) && copy.failedTitle.includes(product.productName), copy.lang)
  }
  assert.equal(en.starting, `Starting ${product.productName}…`)
  assert.equal(en.failedTitle, `${product.productName} could not open the workspace`)
  for (const key of ['starting', 'loading', 'failedTitle', 'failedLead', 'failedEntries', 'details', 'copy', 'copied', 'copyFailed']) {
    assert.match(zh[key], CJK, `zh-CN.${key} is Chinese`)
    assert.notEqual(zh[key], en[key], key)
    assert.doesNotMatch(en[key], CJK, `en.${key} is English`)
  }
  // The desktop app's language first, then the browser's; Chinese variants read Chinese, every other language English.
  assert.equal(bootLanguage(['zh-CN', 'en-US']), 'zh-CN')
  assert.equal(bootLanguage(['en', 'zh-CN']), 'en', 'the app speaks English on a Chinese system')
  assert.equal(bootLanguage([undefined, 'zh-TW', 'en']), 'zh-CN', 'no app language: the browser decides')
  assert.equal(bootLanguage(['', 'zh']), 'zh-CN')
  assert.equal(bootLanguage(['ja', 'zh-CN']), 'en')
  assert.equal(bootLanguage([]), 'en')
})

/** A small stand-in DOM: elements with children, attributes, dataset, text, style properties and click listeners. */
class StandInElement {
  constructor(tagName, namespace) {
    this.tagName = tagName
    this.namespaceURI = namespace
    this.children = []
    this.parentElement = null
    this.attributes = new Map()
    this.dataset = {}
    this.ownText = ''
    this.listeners = {}
    this.properties = new Map()
    this.style = { setProperty: (name, value) => { this.properties.set(name, value) } }
    this.className = ''
    this.lang = ''
    this.tabIndex = -1
    this.type = ''
  }
  setAttribute(name, value) { this.attributes.set(name, String(value)) }
  getAttribute(name) { return this.attributes.get(name) ?? null }
  set textContent(text) { this.children.forEach((child) => { child.parentElement = null }); this.children = []; this.ownText = text }
  get textContent() { return this.ownText + this.children.map(child => child.textContent).join('') }
  append(...nodes) { for (const node of nodes) { node.parentElement?.removeChild(node); node.parentElement = this; this.children.push(node) } }
  removeChild(node) { this.children = this.children.filter(child => child !== node); node.parentElement = null }
  replaceChildren(...nodes) { for (const child of this.children) child.parentElement = null; this.children = []; this.append(...nodes) }
  remove() { this.parentElement?.removeChild(this) }
  addEventListener(event, listener) { (this.listeners[event] ??= []).push(listener) }
  click() { for (const listener of this.listeners.click ?? []) listener() }
  /** @returns every element below this one, in document order. */
  *descendants() { for (const child of this.children) { yield child; yield* child.descendants() } }
  find(predicate) { for (const element of this.descendants()) if (predicate(element)) return element; return undefined }
  /** The text a reader gets: the element texts, one per line. */
  get lines() { return [...this.descendants()].filter(element => element.ownText !== '').map(element => element.ownText) }
}

/**
 * @param tree - The applied tree.
 * @returns the tree's boot page module, its stylesheet imported as a stand-in that maps every class to its own name.
 */
async function bootPageModule(t, tree) {
  const directory = temporaryDirectory(t, 'oso-desktop-boot-page-')
  const page = readFileSync(join(tree, ...WEB, 'boot-page.ts'), 'utf8')
  const cssImport = "import css from './boot-page.module.css'"
  assert.ok(page.includes(cssImport), 'the page styles itself with its CSS module')
  writeFileSync(join(directory, 'boot-page.ts'), page.replace(cssImport, "import css from './boot-page.css.ts'"))
  writeFileSync(join(directory, 'boot-page.css.ts'), 'export default new Proxy({}, { get: (_target, name) => typeof name === \'string\' ? name : undefined })\n')
  writeFileSync(join(directory, 'boot-copy.ts'), readFileSync(join(tree, ...WEB, 'boot-copy.ts'), 'utf8'))
  writeFileSync(join(directory, 'oso-product.ts'), readFileSync(join(tree, ...WEB, 'oso-product.ts'), 'utf8'))
  return import(pathToFileURL(join(directory, 'boot-page.ts')).href)
}

/** Run `body` with a stand-in document and navigator (the browser's languages, its clipboard). */
async function withDom(t, { languages = ['en-US'], clipboard } = {}, body) {
  const saved = Object.getOwnPropertyDescriptors(globalThis)
  const document = {
    createElement: tag => new StandInElement(tag, 'http://www.w3.org/1999/xhtml'),
    createElementNS: (namespace, tag) => new StandInElement(tag, namespace),
  }
  Object.defineProperty(globalThis, 'document', { value: document, configurable: true, writable: true })
  Object.defineProperty(globalThis, 'navigator', { value: { languages, language: languages[0], clipboard }, configurable: true, writable: true })
  t.after(() => {
    for (const name of ['document', 'navigator']) {
      if (saved[name] === undefined) delete globalThis[name]
      else Object.defineProperty(globalThis, name, saved[name])
    }
  })
  return body()
}

test('the boot page shows the OS Optics mark, name and what is happening, in the app\'s language', { skip: skip || treeSkip }, async (t) => {
  const { BootPage } = await bootPageModule(t, appliedTree)
  const { bootCopy } = await bootCopyModule(t, appliedTree)
  const mark = parseOsoMark(icon)
  await withDom(t, { languages: ['en-US'] }, () => {
    for (const [language, expected] of [[undefined, 'en'], ['zh-CN', 'zh-CN'], ['en', 'en'], ['ja', 'en']]) {
      const container = new StandInElement('div')
      const page = new BootPage(container, language === undefined ? {} : { language })
      const copy = bootCopy(expected)
      const [root] = container.children
      // The UI renderer hydrates from the root's class and inner HTML: nothing else on the root.
      assert.equal(root.className, 'boot')
      assert.deepEqual(Object.keys(root.dataset), ['dshBoot'])
      assert.equal(root.attributes.size, 0, `${String(language)}: the root has no other attribute`)
      const card = root.find(element => element.className === 'card')
      assert.equal(card.lang, expected, `${String(language)}: the card speaks ${expected}`)
      assert.deepEqual(root.lines, [product.productName, copy.starting], String(language))
      const status = root.find(element => element.getAttribute('role') === 'status')
      assert.equal(status.textContent, copy.starting)
      assert.equal(status.getAttribute('aria-live'), 'polite')
      const svg = root.find(element => element.tagName === 'svg')
      assert.equal(svg.getAttribute('viewBox'), mark.viewBox)
      assert.equal(svg.getAttribute('aria-hidden'), 'true')
      assert.deepEqual(svg.children.map(shape => shape.tagName), mark.shapes.map(shape => shape.tagName ?? shape.tag))
      const spinner = root.find(element => 'dshBootSpinner' in element.dataset)
      assert.equal(spinner.getAttribute('aria-hidden'), 'true')
      assert.ok('windowDrag' in root.children[0].dataset, 'the top band moves the window')
      // The client knows its plugins: the workspace is opening. Progress is an arc, never a number.
      page.setTotal(4)
      assert.deepEqual(root.lines, [product.productName, copy.loading])
      page.setState('a', 'active')
      page.setState('b', 'active')
      assert.equal(spinner.properties.get('--dsh-boot-arc'), `${String(Math.round(72 + 0.5 * 216))}deg`)
      assert.ok(root.lines.every(line => !OLD.test(line) && !/\d\s*%/u.test(line)), root.lines.join(' | '))
      page.dispose()
      assert.equal(container.children.length, 0)
    }
  })
  await withDom(t, { languages: ['zh-CN', 'en'] }, () => {
    const container = new StandInElement('div')
    void new BootPage(container)
    assert.equal(container.children[0].find(element => element.className === 'card').lang, 'zh-CN', 'no app language: the browser\'s')
  })
})

test('a boot failure is an OS Optics failure in the app\'s language, with the details selectable and copyable', { skip: skip || treeSkip }, async (t) => {
  const { BootPage } = await bootPageModule(t, appliedTree)
  const { bootCopy } = await bootCopyModule(t, appliedTree)
  const written = []
  const clipboard = { writeText: async (text) => { written.push(text) } }
  for (const language of ['en', 'zh-CN']) {
    const copy = bootCopy(language)
    await withDom(t, { languages: ['en-US'], clipboard }, async () => {
      const container = new StandInElement('div')
      const page = new BootPage(container, { language })
      page.setTotal(3)
      page.setState('@os-optics/workbench', 'failed')
      page.fail('TypeError: Failed to fetch dynamically imported module\n    at load (plugin.js:1)')
      const root = container.children[0]
      const report = root.find(element => element.getAttribute('role') === 'alert')
      assert.ok(report, `${language}: the failure is announced`)
      assert.equal(root.find(element => 'dshBootSpinner' in element.dataset), undefined, `${language}: no spinner next to the failure`)
      const title = report.find(element => element.tagName === 'h1')
      assert.equal(title.textContent, copy.failedTitle)
      assert.ok(report.lines.includes(copy.failedLead) && report.lines.includes(copy.failedEntries) && report.lines.includes('@os-optics/workbench'))
      const details = report.find(element => element.tagName === 'pre')
      assert.equal(details.tabIndex, 0, 'the details can be focused and selected')
      assert.equal(details.getAttribute('aria-label'), copy.details)
      assert.match(details.textContent, /dynamically imported module/u)
      assert.ok(root.lines.every(line => !OLD.test(line)), root.lines.join(' | '))
      if (language === 'zh-CN') assert.match(title.textContent, CJK, 'the heading is Chinese, not English only')
      const button = report.find(element => element.tagName === 'button')
      assert.equal(button.type, 'button')
      assert.equal(button.textContent, copy.copy)
      button.click()
      await new Promise(resolve => setImmediate(resolve))
      assert.equal(written.at(-1), '@os-optics/workbench\nTypeError: Failed to fetch dynamically imported module\n    at load (plugin.js:1)')
      assert.ok(report.lines.includes(copy.copied), `${language}: the copy is confirmed`)
    })
  }
  await withDom(t, { languages: ['en-US'], clipboard: undefined }, async () => {
    const container = new StandInElement('div')
    const page = new BootPage(container, { language: 'en' })
    page.fail('Host did not answer')
    const report = container.children[0].find(element => element.getAttribute('role') === 'alert')
    assert.equal(report.find(element => element.tagName === 'h1').textContent, bootCopy('en').failedTitle)
    report.find(element => element.tagName === 'button').click()
    await new Promise(resolve => setImmediate(resolve))
    assert.ok(report.lines.includes(bootCopy('en').copyFailed), 'without a clipboard the page says to copy by hand')
  })
})

test('the boot page follows the app\'s theme from its first frame, in the startup window\'s colors', { skip: treeSkip }, () => {
  const css = readFileSync(join(appliedTree, ...WEB, 'boot-page.module.css'), 'utf8')
  const light = between(css, '.boot {', '}')
  assert.match(light, /--dsh-boot-canvas: #fff;/u)
  assert.match(light, /--dsh-boot-brand: #1f3b73;/u)
  // Before the client's theme bootstrap marks <html>, the system scheme decides (the desktop sets it to the app's theme).
  const system = between(css, '@media (prefers-color-scheme: dark) {', '\n}')
  assert.match(system, /:global\(html:not\(\[data-ds-theme-source\]\)\) \.boot \{[^}]*--dsh-boot-canvas: #151517;[^}]*color-scheme: dark;/u)
  assert.match(css, /:global\(body\[data-ds-dark-theme\]\) \.boot \{[^}]*--dsh-boot-canvas: #151517;[^}]*--dsh-boot-brand: #8fb4ff;/u)
  assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{\n {2}\.spinner \{ animation: none; \}/u)
  assert.match(css, /:global\(html\[data-platform='win32'\]\) \.drag,\n:global\(html\[data-platform='darwin'\]\) \.drag \{\n {2}-webkit-app-region: drag;/u)
  // The desktop entry hands the app's language to the page; a failure always shows on the page.
  const entry = readFileSync(join(appliedTree, 'apps', 'web', 'src', 'main.ts'), 'utf8')
  assert.match(entry, /new AppWebEntry\(el, undefined, \{ language: desktop\?\.language \}\)/u)
  const boot = readFileSync(join(appliedTree, ...WEB, 'boot.ts'), 'utf8')
  assert.match(boot, /this\.page\.fail\([^\n]*\)\n\s+if \(onFailure !== undefined\) onFailure\(reason\)/u, 'the page shows the failure even when the desktop reports it too')
  assert.equal(readFileSync(join(appliedTree, ...WEB, 'oso-product.ts'), 'utf8'), osoWebProductSource(product, icon))
  // Upstream's words are gone from the client's boot sources and its tests.
  for (const file of ['boot-page.ts', 'boot.ts', 'boot-copy.ts']) {
    assert.doesNotMatch(readFileSync(join(appliedTree, ...WEB, file), 'utf8'), /'HARNESS'|Loading plugins|Failed to load plugins/u, file)
  }
  for (const spec of ['settings-chrome.e2e.ts', 'preview-boot.e2e.ts', 'smoke-real.e2e.ts']) {
    assert.doesNotMatch(readFileSync(join(appliedTree, 'apps', 'web', 'tests', spec), 'utf8'), /Loading plugins|Failed to load plugins/u, spec)
  }
})

/** @returns the text of `source` from the first `from` to the next `to` after it. */
function between(source, from, to) {
  const start = source.indexOf(from)
  assert.notEqual(start, -1, from)
  const end = source.indexOf(to, start + from.length)
  assert.notEqual(end, -1, to)
  return source.slice(start, end + to.length)
}
