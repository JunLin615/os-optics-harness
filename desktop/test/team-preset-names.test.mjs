/**
 * The design-team presets in the app's language (series patch 20, packages/client/ui-agent-preset/src/client/
 * oso-team-copy.ts). Every preset name and description on screen goes through `presetDisplayText`; for the four team
 * presets it reads dictionary copy (Chinese in a Chinese app) while the preset still publishes the English text the
 * composition declares, and leaves every other preset, and a team id publishing other text, to the upstream fold.
 * The module runs from the series with Node's type stripping (the upstream fold replaced by a stand-in); with the
 * applied tree (OSO_DESKTOP_TREE) it runs over the real fold and the shipped dictionaries.
 */
import assert from 'node:assert/strict'
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import { harnessRoot } from '../scripts/lib/paths.mjs'
import { appliedTree, seriesNewFile, temporaryDirectory, treeSkip } from './support.mjs'

const typeStripping = Boolean(process.features.typescript)
const skip = typeStripping ? false : 'this Node runs no TypeScript (needs type stripping, Node 22.18+ or 23.6+)'
const CLIENT = ['packages', 'client', 'ui-agent-preset', 'src', 'client']
const FOLD = '@deepseek-ai/dsh-agent-preset-registry/display'
/** The role words of the English names, which a Chinese name must not keep. */
const ENGLISH_ROLE = /\b(lead|staff|commander|secretary)\b/iu

/** A stand-in for the upstream fold: marks what it resolved, so delegation is visible. */
const STAND_IN_FOLD = `export function presetDisplayText(preset, t) {
  if (preset.name === undefined && preset.id === 'standard') return { name: t('presetStandardName'), description: t('presetStandardDescription') }
  return { name: preset.name ?? preset.id, ...preset.description === undefined ? {} : { description: preset.description } }
}
`

/**
 * @param fold - source of the upstream fold module the copy imports.
 * @returns the team copy module, written from the series into a temporary folder.
 */
async function teamCopy(t, fold = STAND_IN_FOLD) {
  const directory = temporaryDirectory(t, 'oso-desktop-team-copy-')
  const source = seriesNewFile(CLIENT.concat('oso-team-copy.ts').join('/'))
  assert.ok(source.includes(`from '${FOLD}'`), 'the copy wraps the upstream fold')
  writeFileSync(join(directory, 'oso-team-copy.ts'), source.replace(`from '${FOLD}'`, "from './display.ts'"))
  writeFileSync(join(directory, 'display.ts'), fold)
  return import(pathToFileURL(join(directory, 'oso-team-copy.ts')).href)
}

/** @returns a YAML scalar on one line: plain, single-quoted ('' is a quote) or double-quoted. */
function scalar(text) {
  const value = text.trim()
  if (value.startsWith("'")) return value.slice(1, -1).replaceAll("''", "'")
  if (value.startsWith('"')) return JSON.parse(value)
  return value
}

/** @returns the team presets the generated composition declares: id -> { name, description }. */
function declaredTeam() {
  const layer = readFileSync(join(harnessRoot(), 'dsh', 'composition', 'os-optics-team-gui.patch.yml'), 'utf8')
  const declared = {}
  for (const block of layer.split(/\n(?= {4}- id: )/u)) {
    const id = /^ {4}- id: preset-(os-optics-[\w-]+)\n/u.exec(block)?.[1]
    if (id === undefined) continue
    const config = /\n {6}config:\n {8}id: ([^\n]+)\n(?: {8}order: [^\n]+\n)? {8}name: ([^\n]+)\n {8}description: ([^\n]+)\n/u.exec(block)
    assert.ok(config, `preset-${id} declares an id, a name and a description on one line each`)
    assert.equal(scalar(config[1]), id)
    declared[id] = { name: scalar(config[2]), description: scalar(config[3]) }
  }
  return declared
}

/** @returns a lookup over one dictionary that, like the client's, answers a missing key with the key itself. */
const lookupIn = dictionary => key => dictionary[key] ?? key

test('the copy guards exactly the team presets the composition declares, with their published English text', { skip }, async (t) => {
  const { OSO_TEAM_COPY } = await teamCopy(t)
  const declared = declaredTeam()
  assert.deepEqual(Object.keys(OSO_TEAM_COPY).sort(), Object.keys(declared).sort(), 'one entry per declared team preset')
  assert.equal(Object.keys(declared).length, 4)
  for (const [id, published] of Object.entries(declared)) {
    assert.deepEqual(OSO_TEAM_COPY[id].en, published, `${id}: English copy is what the composition publishes`)
    const zh = OSO_TEAM_COPY[id].zh
    assert.ok(zh.name.startsWith('OS Optics ') && zh.name.length > 'OS Optics '.length, `${id}: zh name keeps the product name`)
    assert.doesNotMatch(zh.name, ENGLISH_ROLE, `${id}: zh name`)
    assert.doesNotMatch(zh.description, ENGLISH_ROLE, `${id}: zh description`)
    assert.match(zh.description, /\p{Script=Han}/u, `${id}: zh description is Chinese`)
  }
  assert.deepEqual(Object.values(OSO_TEAM_COPY).map(copy => copy.zh.name),
    ['OS Optics 主智能体', 'OS Optics 参谋', 'OS Optics 战术指挥官', 'OS Optics 智能秘书'])
})

test('team presets read the app language; other presets and changed declarations show what they publish', { skip }, async (t) => {
  const { OSO_TEAM_COPY, osoTeamDictionaries, presetDisplayText } = await teamCopy(t)
  const upstream = {
    en: { presetStandardName: 'Standard mode', presetStandardDescription: 'Everyday tasks.' },
    zh: { presetStandardName: '标准模式', presetStandardDescription: '日常任务。' },
    ja: { presetStandardName: '標準モード' },
  }
  const frozen = structuredClone(upstream)
  const dictionaries = osoTeamDictionaries(upstream)
  assert.deepEqual(upstream, frozen, 'the input dictionaries are not modified')
  assert.deepEqual(Object.keys(dictionaries), Object.keys(upstream))
  const added = Object.keys(dictionaries.en).filter(key => !(key in upstream.en))
  assert.equal(added.length, 8, 'a name and a description per team preset')
  for (const language of Object.keys(upstream)) {
    for (const [key, value] of Object.entries(upstream[language])) assert.equal(dictionaries[language][key], value, `${language}.${key} stays`)
    assert.deepEqual(Object.keys(dictionaries[language]).filter(key => !(key in upstream[language])), added, `${language}: same team keys`)
  }
  const zh = lookupIn(dictionaries.zh)
  const en = lookupIn(dictionaries.en)
  const ja = lookupIn(dictionaries.ja)
  for (const [id, copy] of Object.entries(OSO_TEAM_COPY)) {
    const preset = { id, ...copy.en }
    assert.deepEqual(presetDisplayText(preset, zh), copy.zh, `${id} in Chinese`)
    assert.deepEqual(presetDisplayText(preset, en), copy.en, `${id} in English`)
    assert.deepEqual(presetDisplayText(preset, ja), copy.en, `${id}: a language without its own copy reads English`)
    // Dictionaries not registered (the key comes back): what the preset publishes.
    assert.deepEqual(presetDisplayText(preset, key => key), copy.en, `${id} without dictionaries`)
  }
  const lead = OSO_TEAM_COPY['os-optics-lead']
  // A declaration that publishes other text keeps it, field by field.
  assert.deepEqual(presetDisplayText({ id: 'os-optics-lead', name: 'My lead', description: lead.en.description }, zh),
    { name: 'My lead', description: lead.zh.description })
  assert.deepEqual(presetDisplayText({ id: 'os-optics-lead', name: lead.en.name, description: 'Mine.' }, zh),
    { name: lead.zh.name, description: 'Mine.' })
  assert.deepEqual(presetDisplayText({ id: 'os-optics-lead', name: lead.en.name }, zh), { name: lead.zh.name })
  assert.deepEqual(presetDisplayText({ id: 'os-optics-lead' }, zh), { name: 'os-optics-lead' }, 'an unnamed row shows its id, as upstream')
  // The English name under another id is someone else's preset.
  assert.deepEqual(presetDisplayText({ id: 'my-lead', ...lead.en }, zh), lead.en)
  // Other presets are the upstream fold's.
  assert.deepEqual(presetDisplayText({ id: 'standard' }, zh), { name: '标准模式', description: '日常任务。' })
  assert.deepEqual(presetDisplayText({ id: 'custom', name: 'Custom', description: 'x' }, zh), { name: 'Custom', description: 'x' })
})

test('the shipped client shows the team presets through the wrapped fold and registers their copy', { skip: skip || treeSkip }, async (t) => {
  const fold = readFileSync(join(appliedTree, 'packages', 'preset', 'agent-preset-registry', 'src', 'display.ts'), 'utf8')
  const { OSO_TEAM_COPY, osoTeamDictionaries, presetDisplayText } = await teamCopy(t, fold)
  // The shipped dictionaries (as in preset-copy.test.mjs, without the re-export lines this folder cannot resolve).
  const directory = temporaryDirectory(t, 'oso-desktop-team-locales-')
  const source = join(appliedTree, ...CLIENT)
  copyFileSync(join(source, 'guide-locales.ts'), join(directory, 'guide-locales.ts'))
  const localesSource = readFileSync(join(source, 'locales.ts'), 'utf8')
  // Every surface imports the fold from locales.ts: its presetDisplayText is the wrapper.
  assert.match(localesSource, /^export \{ presetDisplayText \} from '\.\/oso-team-copy\.ts'$/mu)
  assert.doesNotMatch(localesSource, /^export \{[^}]*\bpresetDisplayText\b[^}]*\} from '@deepseek-ai\//mu)
  writeFileSync(join(directory, 'locales.ts'), localesSource.split('\n').filter(line => !/^export \{[^}]*\} from '/u.test(line)).join('\n'))
  const locales = await import(pathToFileURL(join(directory, 'locales.ts')).href)
  const dictionaries = osoTeamDictionaries(Object.fromEntries(['zh', 'en', 'ja', 'es', 'fr', 'de', 'ru', 'pt'].map(language => [language, locales[language]])))
  for (const [id, copy] of Object.entries(OSO_TEAM_COPY)) {
    assert.deepEqual(presetDisplayText({ id, ...copy.en }, lookupIn(dictionaries.zh)), copy.zh, `${id} in Chinese`)
    assert.deepEqual(presetDisplayText({ id, ...copy.en }, lookupIn(dictionaries.de)), copy.en, `${id} in German`)
  }
  // Shipped presets still resolve through their own keys.
  assert.equal(presetDisplayText({ id: 'standard' }, lookupIn(dictionaries.zh)).name, locales.zh.presetStandardName)
  const index = readFileSync(join(source, 'index.ts'), 'utf8')
  const registrations = [...index.matchAll(/ctx\.locale\.register\('settings\.agentPreset', ([^\n]*)\)/gu)].map(match => match[1])
  assert.equal(registrations.length, 1)
  assert.match(registrations[0], /^osoTeamDictionaries\(osoPresetDictionaries\(\{[^}]*\}\)\)/u)
})
