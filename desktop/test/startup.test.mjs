/**
 * The startup window (series patch 21, apps/desktop/src/oso-startup.ts): the app shows an OS Optics window right
 * after the single-instance lock, before the login shell, the launcher and the Host, and keeps that same window until
 * the workspace opens in it. A failure before then turns the page into an OS Optics error state with the details and
 * the log folder. The module runs from the series with Node's type stripping and stand-in windows; with the applied
 * tree (OSO_DESKTOP_TREE) the main-process wiring, the preload and the generated product files are checked too.
 */
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import { osoDesktopMarkSource, osoProductSource, parseOsoMark, readDesktopFile } from '../scripts/lib/apply.mjs'
import { productIconPath, readProduct } from '../scripts/lib/paths.mjs'
import { appliedTree, seriesNewFile, temporaryDirectory, treeSkip } from './support.mjs'

const typeStripping = Boolean(process.features.typescript)
const skip = typeStripping ? false : 'this Node runs no TypeScript (needs type stripping, Node 22.18+ or 23.6+)'
const product = readProduct()
const icon = readDesktopFile(productIconPath(product)).toString('utf8')
const SOURCE = ['apps', 'desktop', 'src']
/** What the startup window must never say: the runtime product, its short name or its vendor, or the old boot words. */
const RUNTIME = /DeepSeek|Harness|HARNESS|\bDSH\b|深度求索|Loading plugins|Failed to load plugins/u

/** @returns the startup module (with the generated product and mark files and the supervisor) in a temporary folder. */
async function startupModules(t) {
  const directory = temporaryDirectory(t, 'oso-desktop-startup-')
  for (const name of ['oso-startup.ts', 'oso-startup-ipc.ts', 'oso-supervisor.ts']) {
    writeFileSync(join(directory, name), seriesNewFile(SOURCE.concat(name).join('/')))
  }
  writeFileSync(join(directory, 'oso-product.ts'), osoProductSource(product))
  writeFileSync(join(directory, 'oso-mark.ts'), osoDesktopMarkSource(icon))
  const load = name => import(pathToFileURL(join(directory, name)).href)
  return { startup: await load('oso-startup.ts'), ipc: await load('oso-startup-ipc.ts'), supervisor: await load('oso-supervisor.ts') }
}

/** @returns the HTML of a data: URL page, and what it says as `kind` (its data-oso-startup) and `lang`. */
function page(url) {
  const prefix = 'data:text/html;charset=utf-8,'
  assert.ok(url.startsWith(prefix), url.slice(0, 40))
  const html = decodeURIComponent(url.slice(prefix.length))
  const root = /<html lang="([^"]*)" data-oso-startup="([a-z]+)">/u.exec(html)
  assert.ok(root, 'the page names its language and state on <html>')
  return { html, lang: root[1], kind: root[2] }
}

/** The visible text of a page (tags removed, entities decoded). */
function text(html) {
  return html.replace(/<style>[\s\S]*?<\/style>/u, '').replace(/<[^>]+>/gu, ' ')
    .replace(/&#(\d+);/gu, (_, code) => String.fromCharCode(Number(code))).replace(/\s+/gu, ' ').trim()
}

/** A stand-in BrowserWindow: records the pages it loads and what is done to it. */
class StandInWindow {
  loads = []
  visible = false
  minimized = false
  destroyed = false
  focused = 0
  readyListeners = []
  closeListeners = []
  loadError = undefined
  loadURL(url) {
    this.loads.push(url)
    return this.loadError === undefined ? Promise.resolve() : Promise.reject(this.loadError)
  }
  show() { this.visible = true; this.minimized = false }
  focus() { this.focused++ }
  hide() { this.visible = false }
  restore() { this.minimized = false }
  isMinimized() { return this.minimized }
  isVisible() { return this.visible }
  isDestroyed() { return this.destroyed }
  once(event, listener) { assert.equal(event, 'ready-to-show'); this.readyListeners.push(listener) }
  on(event, listener) { assert.equal(event, 'close'); this.closeListeners.push(listener) }
  removeListener(event, listener) { assert.equal(event, 'close'); this.closeListeners = this.closeListeners.filter(l => l !== listener) }
  /** The page painted: Electron's ready-to-show. */
  painted() { for (const listener of this.readyListeners.splice(0)) listener() }
  /** The user closes the window. @returns whether a listener prevented it. */
  close() {
    let prevented = false
    for (const listener of [...this.closeListeners]) listener({ preventDefault: () => { prevented = true } })
    if (!prevented) { this.destroyed = true; this.visible = false }
    return prevented
  }
  get current() { return page(this.loads.at(-1)) }
}

/** @returns a startup window controller over one stand-in window, with a timing on a stand-in clock. */
function feedbackOf(startup, { language = 'en', dark = false, clock = { now: 0 } } = {}) {
  const windows = []
  const lines = []
  const logs = []
  const timing = new startup.OsoStartupTiming({ environment: {}, now: () => clock.now, log: line => { lines.push(line) } })
  const feedback = new startup.OsoStartupFeedback({
    language,
    dark: () => dark,
    logDirectory: '/home/张三/.config/OS Optics/logs',
    createWindow: () => { const window = new StandInWindow(); windows.push(window); return window },
    timing,
    log: message => { logs.push(message) },
  })
  return { feedback, windows, timing, lines, logs, clock }
}

test('the startup window is on screen before a slow start finishes, and the same window becomes the app window', { skip }, async (t) => {
  const { startup } = await startupModules(t)
  const { feedback, windows, timing, clock } = feedbackOf(startup)
  clock.now = 310
  const window = feedback.show()
  assert.equal(windows.length, 1, 'one window')
  assert.equal(feedback.show(), window, 'show is idempotent')
  assert.equal(window.current.kind, 'starting', 'the window draws the starting page first')
  assert.equal(window.visible, false, 'shown only once the page is painted (no blank frame)')
  clock.now = 420
  window.painted()
  assert.equal(window.visible, true)
  // The slow part (login shell, launcher, Host) has not finished: the window is already on screen.
  let finishSlowStart
  const slowStart = new Promise((resolve) => { finishSlowStart = resolve })
  let started = false
  const start = slowStart.then(() => { started = true; clock.now = 6500; timing.mark('supervisor-ready') })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(started, false)
  assert.equal(feedback.window, window, 'the window carries the start')
  finishSlowStart()
  await start
  // The main window takes the same window over and the workspace opens in it.
  assert.equal(feedback.adopt(), window, 'the main window is the startup window')
  assert.equal(feedback.adopt(), undefined, 'taken over once')
  assert.equal(window.closeListeners.length, 0, 'the main window\'s own close handling replaces the startup one')
  clock.now = 7100
  timing.mark('app-mounted')
  feedback.finish()
  assert.equal(feedback.window, undefined, 'after the workspace opens the window is the app\'s, not the start\'s')
  assert.equal(feedback.fail(new Error('late')), false, 'a failure after the start is not drawn over the workspace')
  assert.equal(windows.length, 1, 'no second window at any point')
  const events = timing.records.map(record => record.event)
  assert.deepEqual(events, ['feedback-window-created', 'feedback-shown', 'supervisor-ready', 'app-mounted'])
  const at = Object.fromEntries(timing.records.map(record => [record.event, record.ms]))
  assert.ok(at['feedback-shown'] < at['supervisor-ready'], 'the first feedback comes before the slow step ends')
  assert.ok(at['feedback-shown'] < at['app-mounted'], 'first feedback and the usable window are separate milestones')
})

test('the starting page is OS Optics in the app\'s language and theme, with no script, request or percentage', { skip }, async (t) => {
  const { startup } = await startupModules(t)
  const mark = parseOsoMark(icon)
  const cases = [
    ['en', false, 'en', `Starting ${product.productName}…`, startup.OSO_STARTUP_COLORS.light],
    ['en', true, 'en', `Starting ${product.productName}…`, startup.OSO_STARTUP_COLORS.dark],
    ['zh-CN', false, 'zh-CN', `正在启动 ${product.productName}…`, startup.OSO_STARTUP_COLORS.light],
    ['zh-TW', true, 'zh-CN', `正在启动 ${product.productName}…`, startup.OSO_STARTUP_COLORS.dark],
    ['ja', false, 'en', `Starting ${product.productName}…`, startup.OSO_STARTUP_COLORS.light],
  ]
  for (const [language, dark, lang, status, colors] of cases) {
    const label = `${language} ${dark ? 'dark' : 'light'}`
    const { html, kind, lang: pageLang } = page(startup.osoStartupPageUrl({ kind: 'starting' }, { language, dark }))
    assert.equal(kind, 'starting', label)
    assert.equal(pageLang, lang, label)
    const words = text(html)
    assert.ok(words.includes(product.productName) && words.includes(status), `${label}: ${words}`)
    assert.doesNotMatch(words, RUNTIME, label)
    assert.doesNotMatch(words, /\d\s*%/u, `${label}: no percentage`)
    assert.match(html, /<main class="card" role="status" aria-live="polite">/u, `${label}: the status is announced`)
    assert.match(html, /<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">/u, label)
    assert.doesNotMatch(html, /<script|\bsrc=|\bhref=|url\(/iu, `${label}: nothing to run or fetch`)
    assert.ok(html.includes(`background:${colors.background};color:${colors.text}`), `${label}: the theme's colors`)
    assert.ok(html.includes(`color-scheme:${dark ? 'dark' : 'light'}`), label)
    assert.ok(html.includes(`<title>${product.productName}</title>`), `${label}: the window title`)
    assert.ok(html.includes(`viewBox="${mark.viewBox}"`), `${label}: the product mark`)
    assert.equal((html.match(/<(rect|path|circle|ellipse|line|polyline|polygon) /gu) ?? []).length, mark.shapes.length, label)
    assert.match(html, /prefers-reduced-motion:reduce\)\{\.spinner\{animation:none\}/u, `${label}: the spinner stops for reduced motion`)
    assert.match(html, /-webkit-app-region:drag/u, `${label}: the window can be moved by its top band`)
  }
  assert.notEqual(startup.osoStartupCopy('zh-CN').failedTitle, startup.osoStartupCopy('en').failedTitle)
  for (const language of ['en', 'zh-CN']) {
    for (const value of Object.values(startup.osoStartupCopy(language))) assert.doesNotMatch(value, RUNTIME, language)
  }
  // The colors are the boot page's fallbacks and the client's boot backgrounds: the hand-off does not flash.
  assert.equal(startup.OSO_STARTUP_COLORS.light.background, '#ffffff')
  assert.equal(startup.OSO_STARTUP_COLORS.dark.background, '#151517')
})

test('a failed start shows the OS Optics error state with the launcher\'s words, the details and the log folder', { skip }, async (t) => {
  const { startup, supervisor } = await startupModules(t)
  const { feedback, windows, timing } = feedbackOf(startup)
  const window = feedback.show()
  // The start fails before the starting page was even painted: the error is still shown.
  const error = new supervisor.OsoSupervisorError('launcher exited with status 3: <script>alert(1)</script>\ntraceback line',
    'payload-missing', 'The OS Optics files are incomplete.', 'Reinstall OS Optics.')
  assert.equal(feedback.fail(error), true)
  assert.equal(window.visible, true, 'the error is on screen even if the starting page never painted')
  assert.equal(feedback.hasFailed, true)
  const { html, kind, lang } = window.current
  assert.equal(kind, 'failed')
  assert.equal(lang, 'en')
  const words = text(html)
  for (const expected of [`${product.productName} could not start`, 'The OS Optics files are incomplete.', 'Reinstall OS Optics.',
    'Details', 'Log folder', '/home/张三/.config/OS Optics/logs', 'traceback line', 'restart or quit']) {
    assert.ok(words.includes(expected), `the error state says ${expected}: ${words}`)
  }
  assert.ok(!words.includes('Starting'), 'no starting state next to the error')
  assert.doesNotMatch(html, /class="spinner"/u, 'no spinner on the error state')
  assert.match(html, /<main class="card failed" role="alert">/u)
  assert.match(html, /<label for="details">Details<\/label><textarea id="details" readonly/u, 'the details can be selected and copied')
  assert.doesNotMatch(html, /<script/u, 'the error text is escaped')
  assert.ok(html.includes('&#60;script&#62;alert(1)&#60;/script&#62;'))
  assert.equal(feedback.fail(new Error('second')), false, 'the first failure stays on screen')
  assert.equal(window.loads.length, 2, 'starting, then failed')
  assert.ok(timing.records.some(record => record.event === 'startup-failed'))
  assert.equal(windows.length, 1)
})

test('the error state is Chinese in a Chinese app; plain errors, aggregate errors and long reports read well', { skip }, async (t) => {
  const { startup } = await startupModules(t)
  const { feedback, windows } = feedbackOf(startup, { language: 'zh-CN', dark: true })
  feedback.show()
  feedback.fail(new Error('spawn python ENOENT\n  at spawn'))
  const { html, lang } = windows[0].current
  assert.equal(lang, 'zh-CN')
  const words = text(html)
  for (const expected of [`${product.productName} 无法启动`, '详细信息', '日志文件夹', 'spawn python ENOENT']) {
    assert.ok(words.includes(expected), `${expected}: ${words}`)
  }
  assert.ok(html.includes(`background:${startup.OSO_STARTUP_COLORS.dark.background}`))
  const plain = startup.osoStartupFailure(new Error('first line\nsecond line'), '/logs')
  assert.deepEqual(plain, { summary: 'first line', hint: undefined, technical: 'first line\nsecond line', logDirectory: '/logs' })
  const aggregate = startup.osoStartupFailure(new AggregateError([new Error('a'), new Error('b')], 'both failed'), '/logs')
  assert.equal(aggregate.technical, 'both failed\na\nb')
  assert.equal(startup.osoStartupFailure(undefined, '/logs').summary, 'undefined')
  assert.equal(startup.osoStartupFailure(new Error(''), '/logs').summary, 'unknown error')
  const long = startup.osoStartupFailure(new Error(`start\n${'x'.repeat(7000)}\nthe cause`), '/logs')
  assert.ok(long.technical.startsWith('…') && long.technical.endsWith('the cause') && long.technical.length === 6001,
    'a long report keeps its end, where the cause is')
})

test('closing the startup window quits the start, except while an import runs; a second launch brings it forward', { skip }, async (t) => {
  const { startup } = await startupModules(t)
  {
    const { feedback, windows } = feedbackOf(startup)
    const window = feedback.show()
    window.painted()
    assert.equal(window.close(), false, 'closing during the start is not prevented: the app\'s only window closes and the app quits')
    assert.equal(feedback.window, undefined)
    assert.equal(feedback.adopt(), undefined, 'a closed window is not taken over')
    assert.equal(feedback.importing({ lang: 'en', title: 't', detail: 'd' }), false, 'no window: the caller shows its own notice')
    assert.equal(windows.length, 1)
  }
  {
    const { feedback } = feedbackOf(startup)
    const window = feedback.show()
    window.painted()
    const notice = { lang: 'en', title: 'Importing your earlier OS Optics data', detail: 'This can take a few minutes.' }
    assert.equal(feedback.importing(notice), true)
    assert.equal(feedback.importing(notice), true, 'progress lines repeat; the page loads once')
    assert.equal(window.loads.length, 2)
    const { html, kind } = window.current
    assert.equal(kind, 'importing')
    assert.ok(text(html).includes(notice.title) && text(html).includes(notice.detail))
    assert.equal(window.close(), true, 'an import is never interrupted: closing only hides the window')
    assert.equal(window.visible, false)
    // A second launch while it imports brings the window back.
    window.minimized = true
    feedback.focus()
    assert.equal(window.visible, true)
    assert.equal(window.minimized, false)
    assert.equal(window.focused, 1)
    feedback.ready()
    assert.equal(window.close(), false, 'once the launcher is ready, closing quits again')
  }
  {
    const { feedback } = feedbackOf(startup)
    const window = feedback.show()
    feedback.importing({ lang: 'en', title: 't', detail: 'd' })
    feedback.fail(new Error('import failed'))
    assert.equal(feedback.importing({ lang: 'en', title: 't', detail: 'd' }), false, 'the error stays')
    assert.equal(window.close(), false, 'after a failure the window closes (the app quits)')
  }
})

test('without a startup window nothing is drawn and the app creates its own window (a launch that does not own the app)', { skip }, async (t) => {
  const { startup } = await startupModules(t)
  const { feedback, windows } = feedbackOf(startup)
  assert.equal(feedback.window, undefined)
  assert.equal(feedback.adopt(), undefined, 'createMainWindow falls back to a new window')
  assert.equal(feedback.fail(new Error('x')), false)
  assert.equal(feedback.importing({ lang: 'en', title: 't', detail: 'd' }), false)
  feedback.focus()
  assert.equal(windows.length, 0, 'no window was created')
})

test('a page that another navigation replaced is not an error; any other load failure is logged', { skip }, async (t) => {
  const { startup } = await startupModules(t)
  const { feedback, windows, logs } = feedbackOf(startup)
  const window = feedback.show()
  window.loadError = Object.assign(new Error('ERR_ABORTED (-3) loading data:'), { code: 'ERR_ABORTED' })
  feedback.importing({ lang: 'en', title: 't', detail: 'd' })
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(logs, [])
  window.loadError = Object.assign(new Error('ERR_FAILED'), { code: 'ERR_FAILED' })
  feedback.fail(new Error('x'))
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(logs.length, 1)
  assert.match(logs[0], /startup page did not load/u)
  window.destroyed = true
  feedback.focus()
  assert.equal(windows[0].focused, 0, 'a destroyed window is left alone')
})

test('the theme the app last used is remembered for the next start\'s first frame; a broken cache only falls back', { skip }, async (t) => {
  const { startup } = await startupModules(t)
  const userData = join(temporaryDirectory(t, 'oso-desktop-userdata-'), 'OS Optics')
  assert.equal(startup.readOsoThemeCache(userData), undefined, 'no cache: the system decides')
  for (const source of ['dark', 'light', 'system']) {
    startup.writeOsoThemeCache(userData, source)
    assert.equal(startup.readOsoThemeCache(userData), source)
  }
  if (process.platform !== 'win32') {
    assert.equal(statSync(join(userData, 'desktop', 'oso-theme')).mode & 0o777, 0o600)
    assert.equal(statSync(join(userData, 'desktop')).mode & 0o777, 0o700)
  }
  writeFileSync(join(userData, 'desktop', 'oso-theme'), 'purple\n')
  assert.equal(startup.readOsoThemeCache(userData), undefined, 'an unknown value is ignored')
  assert.equal(startup.isOsoThemeSource('dark'), true)
  assert.equal(startup.isOsoThemeSource('Dark'), false)
  const warnings = []
  t.mock.method(console, 'warn', (...args) => { warnings.push(args) })
  const blocked = join(temporaryDirectory(t, 'oso-desktop-userdata-'), 'blocked')
  writeFileSync(blocked, '')
  assert.doesNotThrow(() => startup.writeOsoThemeCache(blocked, 'dark'))
  const odd = join(temporaryDirectory(t, 'oso-desktop-userdata-'), 'odd')
  mkdirSync(join(odd, 'desktop', 'oso-theme'), { recursive: true })
  assert.equal(startup.readOsoThemeCache(odd), undefined)
  assert.equal(warnings.length, 2, 'failures are logged')
})

test('OSO_DESKTOP_TIMING_FILE records each startup milestone once, as JSON lines; a bad path never fails the start', { skip }, async (t) => {
  const { startup } = await startupModules(t)
  const file = join(temporaryDirectory(t, 'oso-desktop-timing-'), 'timing.jsonl')
  let now = 0
  const lines = []
  const timing = new startup.OsoStartupTiming({ environment: { [startup.OSO_TIMING_ENV]: file }, now: () => now, log: line => { lines.push(line) } })
  now = 412.4
  timing.mark('feedback-shown')
  now = 900
  timing.mark('feedback-shown')
  now = 6789.6
  timing.mark('app-mounted', { attempt: 1 })
  const records = readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line))
  assert.deepEqual(records.map(({ schema, event, ms, pid, attempt }) => ({ schema, event, ms, pid, attempt })), [
    { schema: startup.OSO_TIMING_SCHEMA, event: 'feedback-shown', ms: 412, pid: process.pid, attempt: undefined },
    { schema: startup.OSO_TIMING_SCHEMA, event: 'app-mounted', ms: 6790, pid: process.pid, attempt: 1 },
  ])
  assert.ok(records.every(record => !Number.isNaN(Date.parse(record.at))))
  assert.deepEqual(lines, ['OS Optics desktop: startup feedback-shown at 412 ms', 'OS Optics desktop: startup app-mounted at 6790 ms'])
  // A relative path is not used (it would land wherever the app was started from); an unwritable one warns once.
  const relative = new startup.OsoStartupTiming({ environment: { [startup.OSO_TIMING_ENV]: 'timing.jsonl' }, log: () => {} })
  relative.mark('feedback-shown')
  assert.equal(relative.records.length, 1)
  const warnings = []
  t.mock.method(console, 'warn', (...args) => { warnings.push(args) })
  const unwritable = new startup.OsoStartupTiming({ environment: { [startup.OSO_TIMING_ENV]: join(file, 'not-a-folder', 'x') }, log: () => {} })
  unwritable.mark('a')
  unwritable.mark('b')
  assert.equal(warnings.length, 1)
  assert.deepEqual(unwritable.records.map(record => record.event), ['a', 'b'])
})

/** A stand-in document for the preload's boot hand-off watcher. */
function standInDocument(readyState, hasBoot) {
  const observers = []
  const listeners = []
  globalThis.MutationObserver = class {
    constructor(callback) { this.callback = callback; this.connected = false; observers.push(this) }
    observe() { this.connected = true }
    disconnect() { this.connected = false }
  }
  const document = {
    readyState,
    boot: hasBoot,
    documentElement: {},
    querySelector(selector) { assert.equal(selector, '[data-dsh-boot]'); return this.boot ? {} : null },
    addEventListener(event, listener, options) { assert.equal(event, 'DOMContentLoaded'); assert.deepEqual(options, { once: true }); listeners.push(listener) },
  }
  return { document, observers, listeners, mutate() { for (const observer of observers) if (observer.connected) observer.callback([]) } }
}

test('the preload reports the first usable frame once, when the application replaced the boot page', { skip }, async (t) => {
  const { ipc } = await startupModules(t)
  const saved = globalThis.MutationObserver
  t.after(() => { globalThis.MutationObserver = saved })
  assert.deepEqual(ipc.OSO_STARTUP_IPC, { language: 'oso-startup:language', mounted: 'oso-startup:mounted' })
  {
    const dom = standInDocument('loading', true)
    let mounted = 0
    ipc.watchOsoBootHandoff(dom.document, () => { mounted++ })
    assert.equal(dom.observers.length, 0, 'the preload runs before the document: it waits for DOMContentLoaded')
    dom.listeners[0]()
    dom.mutate()
    assert.equal(mounted, 0, 'the boot page is still there')
    dom.document.boot = false
    dom.mutate()
    dom.mutate()
    assert.equal(mounted, 1, 'reported once')
    assert.equal(dom.observers[0].connected, false, 'the watcher ends')
  }
  {
    const dom = standInDocument('interactive', false)
    let mounted = 0
    ipc.watchOsoBootHandoff(dom.document, () => { mounted++ })
    assert.equal(dom.observers.length, 0, 'a document without a boot page (the welcome) is not watched')
    assert.equal(mounted, 0)
  }
})

/** @returns the text of `source` between the first `from` and the next `to` after it. */
function between(source, from, to) {
  const start = source.indexOf(from)
  assert.notEqual(start, -1, from)
  const end = source.indexOf(to, start + from.length)
  assert.notEqual(end, -1, to)
  return source.slice(start, end)
}

test('the app shows the startup window right after the lock and before the slow work, and keeps it to the workspace', { skip: skip || treeSkip }, () => {
  const source = join(appliedTree, ...SOURCE)
  const main = readFileSync(join(source, 'main.ts'), 'utf8')
  // Only the instance that owns the app (single-instance lock) runs main(); main() shows the window first.
  // Since 0.4.0 the handler receives the second launch's data (a moved AppImage); every path ends in focusPrimaryWindow.
  const claim = main.indexOf('const ownsDesktopInstance = claimDesktopSingleInstance(app, (data) => {')
  assert.notEqual(claim, -1, 'the single-instance lock routes a second launch to focusPrimaryWindow')
  const handler = main.slice(claim, main.indexOf('}, launchIdentity)', claim))
  assert.deepEqual(handler.match(/focusPrimaryWindow\(true\)/gu)?.length, 2, handler)
  assert.doesNotMatch(handler, /adoptMovedAppImage|installLinuxAppImageEntry/u, 'no launch link of DeepSeek Harness Desktop is written')
  assert.ok(main.indexOf('if (ownsDesktopInstance) void app.whenReady().then(main)', claim) > claim)
  const start = between(main, 'async function main(): Promise<void> {', 'const firstSupervisor = await supervisorStart')
  const shown = start.indexOf('startupFeedback.show()')
  assert.notEqual(shown, -1)
  for (const slow of ['await readDesktopSettings(', 'await loginShell', 'OsoSupervisor.start(']) {
    const at = start.indexOf(slow)
    assert.ok(at > shown, `the window is shown before ${slow}`)
  }
  assert.equal((start.slice(0, shown).match(/\bawait\b/gu) ?? []).length, 0, 'nothing is awaited before the window shows')
  assert.match(start, /focusPrimaryWindow = \(\): void => \{\n[^}]*startupFeedback\?\.focus\(\)\n/u, 'a second launch during the start focuses it')
  assert.match(start, /app\.on\('before-quit', noteStartupQuit\)/u, 'a quit during the start is noted')
  assert.match(start, /if \(startupFeedback\?\.importing\(osoImportNotice\(osoLanguage, progress\.action\)\) === true\) return/u)
  assert.match(main, /startupTiming\.mark\('login-shell-read'\)\n {2}if \(startupQuitRequested\) return/u, 'a quit ends the start after the login shell')
  assert.match(main, /startupFeedback\?\.ready\(\)\n {2}startupTiming\.mark\('supervisor-ready'\)\n {2}if \(startupQuitRequested\) return/u)
  assert.match(main, /app\.on\('will-quit', quitWhileStarting\)/u, 'a quit while the launcher prepares stops it')
  // The main window is the startup window; closing it before the workspace quits instead of hiding.
  assert.match(main, /const window = startupFeedback\?\.adopt\(\) \?\? createWindow\(appPreload, false, true\)/u)
  assert.match(main, /if \(startupFeedback\?\.window === window && !recovery\.active\) \{ app\.quit\(\); return \}/u)
  const enter = between(main, 'const enterWorkspace = async', 'const wasInWorkspace')
  assert.ok(enter.indexOf('startupFeedback?.finish()') > enter.indexOf('window.show()'), 'the start ends when the workspace is on screen')
  assert.match(enter, /startupTiming\.mark\('workspace-shown'\)/u)
  assert.match(main, /if \(window === mainWindow && !enteredWorkspace\) \{ startupFeedback\?\.focus\(\); return \}/u)
  // A failure before the workspace shows on the window; a quit is never reported as a failure.
  assert.match(main, /if \(!shuttingDown && !startupQuitRequested && source !== 'web-boot'\) \{\n\s+startupFeedback\?\.fail\(osoOutOfMemoryStartupError\(error, /u)
  assert.match(main, /\.catch\(async \(error: unknown\) => \{\n {2}\/\/ [^\n]*\n {2}if \(startupQuitRequested\) \{ console\.warn\(/u)
  // The theme the app uses is remembered; the boot page gets the app's language; the first usable frame is timed.
  assert.equal((main.match(/rememberTheme\((source|state\.themePreference)\)/gu) ?? []).length, 2)
  assert.match(main, /ipcMain\.on\(OSO_STARTUP_IPC\.language, \(event\) => \{ event\.returnValue = windowsLanguage \?\? startupLanguage \}\)/u)
  assert.match(main, /ipcMain\.on\(OSO_STARTUP_IPC\.mounted, \(event\) => \{\n\s+if \(mainWindow !== undefined && event\.sender === mainWindow\.webContents && event\.senderFrame === mainWindow\.webContents\.mainFrame\)/u)
  for (const event of ['app-ready', 'login-shell-read', 'supervisor-ready', 'app-document-loaded', 'host-ready', 'app-mounted', 'workspace-shown']) {
    assert.ok(main.includes(`startupTiming.mark('${event}')`), event)
  }
  assert.doesNotMatch(main, /wasOpenedAsHidden/u, 'no hidden-launch path: the app has no hidden launch')
  const preload = readFileSync(join(source, 'preload-app.ts'), 'utf8')
  assert.match(preload, /language: process\.isMainFrame \? osoBootLanguage\(\) : undefined/u)
  assert.match(preload, /if \(process\.isMainFrame\) watchOsoBootHandoff\(document, \(\) => \{? ?ipcRenderer\.send\(OSO_STARTUP_IPC\.mounted\)/u)
  assert.doesNotMatch(preload, /from 'node:/u, 'the sandboxed preload imports no Node module')
  assert.doesNotMatch(readFileSync(join(source, 'oso-startup-ipc.ts'), 'utf8'), /^import /mu, 'the preload side imports nothing')
})

test('the single-instance lock: a second launch shows no window and brings the running app forward', { skip: skip || treeSkip }, async (t) => {
  const { startup } = await startupModules(t)
  const { claimDesktopSingleInstance } = await import(pathToFileURL(join(appliedTree, ...SOURCE, 'single-instance.ts')).href)
  // The running app: owns the lock; its startup window is up (and minimized by the user).
  const { feedback, windows } = feedbackOf(startup)
  const running = { listeners: [], quits: 0, requestSingleInstanceLock: () => true, quit() { this.quits++ }, on(event, listener) { assert.equal(event, 'second-instance'); this.listeners.push(listener) } }
  assert.equal(claimDesktopSingleInstance(running, () => { feedback.focus() }), true)
  const window = feedback.show()
  window.painted()
  window.minimized = true
  // The second launch: no lock, so it quits before main() and creates no window.
  const second = { listeners: [], quits: 0, requestSingleInstanceLock: () => false, quit() { this.quits++ }, on() { assert.fail('the second launch listens to nothing') } }
  assert.equal(claimDesktopSingleInstance(second, () => assert.fail('the second launch focuses nothing itself')), false)
  assert.equal(second.quits, 1)
  for (const listener of running.listeners) listener()
  assert.equal(window.minimized, false)
  assert.equal(window.visible, true)
  assert.equal(window.focused, 1)
  assert.equal(windows.length, 1)
})

test('the generated mark is the product icon\'s shapes, and the startup module reads only generated product values', { skip: treeSkip }, () => {
  assert.equal(readFileSync(join(appliedTree, ...SOURCE, 'oso-mark.ts'), 'utf8'), osoDesktopMarkSource(icon))
  const module = readFileSync(join(appliedTree, ...SOURCE, 'oso-startup.ts'), 'utf8')
  assert.doesNotMatch(module, /from 'electron'/u, 'no Electron import: the unit tests run it with stand-in windows')
  assert.doesNotMatch(module.replace(/^\s*(\*|\/\/).*$/gmu, ''), /'OS Optics'|"OS Optics"/u, 'the product name comes from product.json')
})
