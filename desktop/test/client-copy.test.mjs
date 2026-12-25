/**
 * Three small copy patches: the Models page's API key field starts with pasting a key and mentions an environment
 * variable only when one was found (patch 27, ui-settings-models `oso-copy.ts`), the recommended automations name
 * OS Optics (patch 28, ui-schedule `oso-copy.ts`), and so does the note under an interrupted turn (patch 31, ui-chat
 * `oso-copy.ts`). With the applied tree (OSO_DESKTOP_TREE) the upstream dictionaries
 * of every language are checked as shipped.
 */
import assert from 'node:assert/strict'
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import { osoClientProductSource } from '../scripts/lib/apply.mjs'
import { readProduct } from '../scripts/lib/paths.mjs'
import { appliedTree, seriesNewFile, temporaryDirectory, treeSkip } from './support.mjs'

const skip = process.features.typescript ? false : 'this Node runs no TypeScript (needs type stripping, Node 22.18+ or 23.6+)'
const product = readProduct()
const LANGUAGES = ['en', 'zh', 'ja', 'es', 'fr', 'de', 'ru', 'pt']
const KEY_FIELDS = ['keyPlaceholderFallback', 'keyFallbackMissing', 'keyFallbackUnchecked', 'keyFallbackDetected', 'keyFallbackDetectedHidden']

/** @returns the `oso-copy.ts` a patch adds to a client package, loaded from the series itself. */
async function copyModule(t, client) {
  const directory = temporaryDirectory(t, 'oso-desktop-client-copy-')
  writeFileSync(join(directory, 'oso-copy.ts'), seriesNewFile(`packages/client/${client}/src/client/oso-copy.ts`))
  writeFileSync(join(directory, 'oso-product.ts'), osoClientProductSource(product))
  return import(pathToFileURL(join(directory, 'oso-copy.ts')).href)
}

test('the API key field asks for a key; an environment variable is mentioned only when one was found', { skip }, async (t) => {
  const { osoModelsDictionaries } = await copyModule(t, 'ui-settings-models')
  const upstream = {
    keyPlaceholder: 'Enter your API key', keyPlaceholderFallback: 'Leave blank to use env as auth ({hint})',
    keyFallbackMissing: 'Env var not detected. Configure {hint} in your env.', keyFallbackUnchecked: 'Not confirmed.',
    keyFallbackDetected: 'Env var detected. ({hint})', keyFallbackDetectedHidden: 'Env var detected.', add: 'Add provider',
  }
  const input = Object.fromEntries([...LANGUAGES, 'xx'].map(language => [language, { ...upstream }]))
  const frozen = structuredClone(input)
  const copy = osoModelsDictionaries(input)
  assert.deepEqual(input, frozen, 'the upstream dictionaries are not modified')
  assert.deepEqual(copy.xx, upstream, 'a language without copy keeps the upstream strings')
  for (const language of LANGUAGES) {
    const strings = copy[language]
    assert.deepEqual(Object.keys(strings), Object.keys(upstream), language)
    assert.equal(strings.keyPlaceholderFallback, upstream.keyPlaceholder, `${language}: the placeholder asks for the key`)
    assert.equal(strings.keyFallbackMissing, strings.keyFallbackUnchecked, language)
    assert.doesNotMatch(strings.keyFallbackMissing, /\{hint\}|\benv/iu, `${language}: no variable to configure`)
    assert.ok(strings.keyFallbackDetected.includes('{hint}'), `${language}: a found variable is named`)
    assert.doesNotMatch(strings.keyFallbackDetectedHidden, /\{hint\}/u, language)
    assert.equal(strings.add, upstream.add)
  }
  assert.equal(new Set(LANGUAGES.map(language => copy[language].keyFallbackMissing)).size, LANGUAGES.length, 'each language has its own copy')
})

test('the shipped Models page dictionaries change only the API key strings', { skip: skip || treeSkip }, async () => {
  const source = join(appliedTree, 'packages', 'client', 'ui-settings-models', 'src', 'client')
  const locales = await import(pathToFileURL(join(source, 'locales.ts')).href)
  const { osoModelsDictionaries } = await import(pathToFileURL(join(source, 'oso-copy.ts')).href)
  const upstream = Object.fromEntries(LANGUAGES.map(language => [language, locales[language]]))
  const shipped = osoModelsDictionaries(upstream)
  for (const language of LANGUAGES) {
    const changed = Object.keys(upstream[language]).filter(key => shipped[language][key] !== upstream[language][key])
    assert.deepEqual(changed.sort(), [...KEY_FIELDS].sort(), language)
  }
  assert.match(readFileSync(join(source, 'index.ts'), 'utf8'), /locale\.register\(NS, osoModelsDictionaries\(/u)
})

test('the shipped recommended automations name OS Optics in every language', { skip: skip || treeSkip }, async (t) => {
  const source = join(appliedTree, 'packages', 'client', 'ui-schedule', 'src', 'client')
  assert.equal(readFileSync(join(source, 'oso-product.ts'), 'utf8'), osoClientProductSource(product))
  const directory = temporaryDirectory(t, 'oso-desktop-client-copy-')
  copyFileSync(join(source, 'recommendation-locales.ts'), join(directory, 'recommendation-locales.ts'))
  const locales = await import(pathToFileURL(join(directory, 'recommendation-locales.ts')).href)
  const { osoScheduleDictionaries } = await copyModule(t, 'ui-schedule')
  const upstream = Object.fromEntries(LANGUAGES.map(l => [l, locales[`recommendation${l[0].toUpperCase()}${l.slice(1)}`]]))
  const shipped = osoScheduleDictionaries(upstream)
  for (const language of LANGUAGES) {
    assert.deepEqual(Object.keys(shipped[language]), Object.keys(upstream[language]), language)
    for (const [key, text] of Object.entries(shipped[language])) {
      assert.doesNotMatch(text, /\bDSH\b|DeepSeek/u, `${language}.${key}`)
      if (!/\bDSH\b/u.test(upstream[language][key])) assert.equal(text, upstream[language][key], `${language}.${key} is the upstream copy`)
    }
    for (const field of ['description', 'prompt']) assert.ok(shipped[language][`recommend.pluginCompat.${field}`].includes(product.productName), `${language}: ${field}`)
  }
  assert.match(readFileSync(join(source, 'index.ts'), 'utf8'), /const managerDictionaries = osoScheduleDictionaries\(\{/u)
})

test('the note under an interrupted turn names OS Optics in every language', { skip: skip || treeSkip }, async (t) => {
  const source = join(appliedTree, 'packages', 'client', 'ui-chat', 'src', 'client')
  assert.equal(readFileSync(join(source, 'oso-product.ts'), 'utf8'), osoClientProductSource(product))
  const directory = temporaryDirectory(t, 'oso-desktop-client-copy-')
  copyFileSync(join(source, 'locale.ts'), join(directory, 'locale.ts'))
  const locales = await import(pathToFileURL(join(directory, 'locale.ts')).href)
  const { osoChatDictionaries } = await copyModule(t, 'ui-chat')
  const upstream = Object.fromEntries(LANGUAGES.map(language => [language, locales[language]]))
  const shipped = osoChatDictionaries(upstream)
  for (const language of LANGUAGES) {
    const changed = Object.keys(upstream[language]).filter(key => shipped[language][key] !== upstream[language][key])
    assert.deepEqual(changed, ['message.failure.interrupted'], language)
    assert.ok(shipped[language]['message.failure.interrupted'].includes(product.productName), language)
    for (const [key, text] of Object.entries(shipped[language])) assert.doesNotMatch(text, /DSH/u, `${language}.${key}`)
  }
  assert.match(readFileSync(join(source, 'apply.ts'), 'utf8'), /const dictionaries = osoChatDictionaries\(\{ zh, en, ja, es, fr, de, ru, pt \}\)/u)
})
