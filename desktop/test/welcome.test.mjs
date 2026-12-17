/**
 * The desktop welcome (series patches 6 and 19): it greets with OS Optics, names neither the runtime nor its vendor
 * (the runtime is credited in the About dialog, Settings and the licence notices), and shows once per userData: Get
 * started opening the workspace marks it, and later starts open the workspace directly. The modules run from the
 * series itself with Node's type stripping; with the applied tree (OSO_DESKTOP_TREE) the shipped dictionaries, the
 * welcome page and the main-process wiring are checked too.
 */
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import { osoProductSource } from '../scripts/lib/apply.mjs'
import { readProduct } from '../scripts/lib/paths.mjs'
import { appliedTree, seriesNewFile, temporaryDirectory, treeSkip } from './support.mjs'

const typeStripping = Boolean(process.features.typescript)
const skip = typeStripping ? false : 'this Node runs no TypeScript (needs type stripping, Node 22.18+ or 23.6+)'
const product = readProduct()
const SOURCE = ['apps', 'desktop', 'src']
/** What the welcome must not say: the runtime product, its short name, or its vendor. */
const RUNTIME = /DeepSeek|Harness|\bDSH\b|深度求索/u
const LANGUAGES = ['en', 'zh', 'ja', 'es', 'fr', 'de', 'ru', 'pt']

/** @returns a module the series creates, written with the generated product file into a temporary folder. */
async function seriesModule(t, name) {
  const directory = temporaryDirectory(t, 'oso-desktop-welcome-')
  writeFileSync(join(directory, name), seriesNewFile(SOURCE.concat(name).join('/')))
  writeFileSync(join(directory, 'oso-product.ts'), osoProductSource(product))
  return import(pathToFileURL(join(directory, name)).href)
}

test('the welcome copy names OS Optics and no runtime; the About line still credits the runtime and its version', { skip }, async (t) => {
  const { osoDictionaries } = await seriesModule(t, 'oso-locale.ts')
  const upstream = { welcomeTitle: 'DeepSeek Harness', welcomeDescription: 'Sign in to DeepSeek Harness', about: 'About DeepSeek Harness' }
  const copy = osoDictionaries({ en: upstream, zh: upstream, ja: upstream })
  for (const [language, messages] of Object.entries(copy)) {
    assert.equal(Object.hasOwn(messages, 'osoBuiltOn'), false, `${language}: no welcome footer copy`)
    for (const key of ['welcomeTitle', 'welcomeBrand', 'welcomeTaglineBefore', 'welcomeTaglineBrand', 'welcomeTaglineAfter',
      'welcomeDescription', 'osoGetStarted', 'welcomeContinueFailed']) {
      assert.equal(typeof messages[key], 'string', `${language}.${key}`)
      assert.doesNotMatch(messages[key], RUNTIME, `${language}.${key}`)
    }
    assert.equal(messages.about, `About ${product.productName}`, `${language}: other strings name the product`)
    // The About dialog keeps the credit: the runtime by name, with its version.
    assert.match(messages.osoBuiltOnVersion, /\{version\}/u, `${language}: About line has the runtime version`)
    assert.match(messages.osoBuiltOnVersion, /DeepSeek Harness/u, `${language}: About line names the runtime`)
  }
  assert.ok(copy.en.osoBuiltOnVersion.startsWith(product.attribution), 'the English About line is the product attribution')
  assert.notEqual(copy.zh.osoGetStarted, copy.en.osoGetStarted, 'Chinese has its own welcome copy')
})

/** @returns the `{m.key}` names used inside the JSX element that opens with `opening` (up to its closing tag). */
function messageKeysOf(page, opening) {
  const start = page.indexOf(opening)
  assert.notEqual(start, -1, `the welcome page has ${opening}`)
  const end = page.indexOf('</div>', start)
  return [...page.slice(start, end).matchAll(/\bm\.(\w+)/gu)].map(match => match[1])
}

test('the shipped welcome entry page shows no runtime footer in any language; About keeps its credit', { skip: skip || treeSkip }, async () => {
  const source = join(appliedTree, ...SOURCE)
  const { resolveDesktopLocale } = await import(pathToFileURL(join(source, 'locale.ts')).href)
  const page = readFileSync(join(source, 'client', 'WelcomePage.tsx'), 'utf8')
  assert.ok(!/oso-attribution|\bm\.osoBuiltOn\b/u.test(page), 'the welcome page has no attribution footer')
  assert.ok(!/\.oso-attribution\b/u.test(readFileSync(join(appliedTree, 'apps', 'desktop', 'renderer', 'welcome.css'), 'utf8')),
    'the welcome style has no attribution footer')
  // What the first page shows: the brand, the tagline and the entry actions.
  const shown = ['welcomeBrand', ...messageKeysOf(page, 'id="tagline"'), ...messageKeysOf(page, 'id="entry-actions"')]
  assert.ok(shown.includes('osoGetStarted') && shown.includes('welcomeDescription'), shown.join(', '))
  for (const language of LANGUAGES) {
    const { messages } = resolveDesktopLocale(language)
    for (const key of shown) {
      assert.equal(typeof messages[key], 'string', `${language}.${key}`)
      assert.doesNotMatch(messages[key], RUNTIME, `${language}.${key}`)
    }
  }
  const main = readFileSync(join(source, 'main.ts'), 'utf8')
  const about = main.slice(main.indexOf('const showAbout = async'), main.indexOf('const showAbout = async') + 600)
  assert.match(about, /formatDesktopMessage\(locale\.messages\.osoBuiltOnVersion, \{ version: /u, 'the About dialog keeps the runtime credit')
})

test('the welcome shows until Get started has marked it in userData', { skip }, async (t) => {
  const { markOsoWelcomeSeen, osoWelcomeSeen } = await seriesModule(t, 'oso-welcome.ts')
  const userData = join(temporaryDirectory(t, 'oso-desktop-userdata-'), 'OS Optics')
  assert.equal(osoWelcomeSeen(userData), false, 'a new userData shows the welcome')
  markOsoWelcomeSeen(userData)
  assert.equal(osoWelcomeSeen(userData), true, 'Get started was pressed: later starts skip it')
  markOsoWelcomeSeen(userData)
  assert.equal(osoWelcomeSeen(userData), true, 'marking again is harmless')
  if (process.platform !== 'win32') {
    assert.equal(statSync(join(userData, 'desktop', 'oso-welcome-seen')).mode & 0o777, 0o600)
    assert.equal(statSync(join(userData, 'desktop')).mode & 0o777, 0o700)
  }
  assert.equal(osoWelcomeSeen(join(userData, 'another profile')), false, 'the mark belongs to one userData')
})

test('a welcome mark that cannot be written or read shows the welcome again, never fails the start', { skip }, async (t) => {
  const { markOsoWelcomeSeen, osoWelcomeSeen } = await seriesModule(t, 'oso-welcome.ts')
  const root = temporaryDirectory(t, 'oso-desktop-userdata-')
  const warnings = []
  t.mock.method(console, 'warn', (...args) => { warnings.push(args) })
  // userData is a file: the marker folder cannot be created.
  const blocked = join(root, 'blocked')
  writeFileSync(blocked, '')
  assert.doesNotThrow(() => markOsoWelcomeSeen(blocked))
  assert.equal(osoWelcomeSeen(blocked), false)
  // The marker path is a folder: it cannot be read as a file.
  const odd = join(root, 'odd')
  mkdirSync(join(odd, 'desktop', 'oso-welcome-seen'), { recursive: true })
  assert.equal(osoWelcomeSeen(odd), false)
  if (process.platform !== 'win32' && process.getuid?.() !== 0) {
    const locked = join(root, 'locked')
    mkdirSync(locked)
    chmodSync(locked, 0o500) // stays empty, so the temporary folder is still removed afterwards
    assert.doesNotThrow(() => markOsoWelcomeSeen(locked))
    assert.equal(existsSync(join(locked, 'desktop')), false)
    assert.equal(osoWelcomeSeen(locked), false)
  }
  assert.ok(warnings.length >= 2, 'failures are logged')
})

test('the shipped app asks for the welcome only while it was not marked, and Get started marks it', { skip: treeSkip }, () => {
  const main = readFileSync(join(appliedTree, ...SOURCE, 'main.ts'), 'utf8')
  assert.ok(/^import \{[^}]*\bosoWelcomeSeen\b[^}]*\} from '\.\/oso-welcome\.ts'$/mu.test(main), 'main imports the welcome mark')
  const initial = main.slice(main.indexOf('const openInitialWindow = async'), main.indexOf('focusPrimaryWindow = () =>'))
  const gate = /if \((!enteredWorkspace && needsWelcome\([^)]*\)[^{]*)\) \{\n[^]*?await showWelcome\(\)/u.exec(initial)
  assert.ok(gate, 'openInitialWindow decides between the welcome and the workspace')
  assert.match(gate[1], /&& !osoWelcomeSeen\(app\.getPath\('userData'\)\)/u, 'a marked userData opens the workspace directly')
  const welcome = main.slice(main.indexOf('const showWelcome = ('), main.indexOf('const openInitialWindow = async'))
  const skipAction = /\n {8}skip: async \(\) => \{\n([^]*?)\n {8}\},\n/u.exec(welcome)
  assert.ok(skipAction, 'Get started has its own action')
  assert.match(skipAction[1], /await enterWorkspace\(\)[^]*markOsoWelcomeSeen\(app\.getPath\('userData'\)\)/u,
    'the mark is written once the workspace opened')
})
