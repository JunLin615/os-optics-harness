/**
 * The plugin's copy names controls of the runtime's own UI (the Models settings page, the sidebar, Settings): "press
 * Add model provider", 点击“添加模型提供商”. Those words must be the runtime's labels, in each language, or the user
 * looks for a button that does not exist. The labels are read here from the installed runtime packages the plugin is
 * pinned to (their locale dictionaries, never a copy), so a runtime upgrade that renames a control fails this test
 * instead of leaving the steps wrong.
 *
 * - Every string below names the runtime labels listed for it: in Chinese quoted (“…”, a path “设置 → 模型” by part)
 *   or as a field name (“…：”),
 *   in English as the same words.
 * - Every quoted label in the plugin's Chinese and English dictionaries is accounted for: a runtime label listed for
 *   that string, a label of the plugin's own UI, a placeholder, or a document title.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { transformSync } from 'esbuild'
import { startEn, startZh } from '../../src/client/start-locales.ts'
import { en as wbEn, zh as wbZh } from '../../src/client/locales.ts'
import { brandEn, brandZh } from '../../src/client/brand-locales.ts'

const PKG = join(import.meta.dirname, '..', '..')
const plugin = JSON.parse(readFileSync(join(PKG, 'package.json'), 'utf8')) as { engines: { dsh: string } }
/** Resolve from the runtime the plugin runs on (`@deepseek-ai/dsh`), as its own dependencies are installed. */
const runtime = createRequire(createRequire(join(PKG, 'package.json')).resolve('@deepseek-ai/dsh/package.json'))

type Dict = Readonly<Record<string, string>>
interface Pair { readonly en: Dict; readonly zh: Dict }

/** A runtime package's locale dictionaries, loaded from its installed TypeScript source. */
async function runtimeDictionaries(name: string): Promise<Pair> {
  const manifest = JSON.parse(readFileSync(runtime.resolve(`${name}/package.json`), 'utf8')) as { version: string }
  assert.equal(manifest.version, plugin.engines.dsh, `${name} is the runtime version the plugin is pinned to`)
  const source = readFileSync(runtime.resolve(`${name}/src/client/locales.ts`), 'utf8')
  const { code } = transformSync(source, { loader: 'ts', format: 'esm' })
  const mod = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`) as { en?: Dict; zh?: Dict }
  assert.ok(mod.en !== undefined && mod.zh !== undefined, `${name} has en and zh dictionaries`)
  return { en: mod.en, zh: mod.zh }
}

/** The name the DeepSeek API provider card shows (the provider's display name, the same in every language). */
function deepSeekCardName(): string {
  const source = readFileSync(join(dirname(runtime.resolve('@deepseek-ai/dsh-llm-deepseek-api-key/package.json')), 'src', 'index.ts'), 'utf8')
  const match = /registerConfigurableProviders\(\[\s*\{[^}]*displayName:\s*'([^']+)'/.exec(source)
  assert.ok(match !== null, 'the DeepSeek API provider registers a display name')
  return match[1]!
}

const models = await runtimeDictionaries('@deepseek-ai/dsh-client-ui-settings-models')
const workspace = await runtimeDictionaries('@deepseek-ai/dsh-client-ui-workspace')
const general = await runtimeDictionaries('@deepseek-ai/dsh-client-ui-settings-general')
const conversation = await runtimeDictionaries('@deepseek-ai/dsh-client-ui-conversation')
const deepSeek = deepSeekCardName()

/** Runtime controls the copy names, by where the runtime defines their labels. */
const RUNTIME: Readonly<Record<string, readonly [Pair, string] | 'deepseek'>> = {
  modelsPage: [models, 'title'],
  apply: [models, 'apply'],
  addProvider: [models, 'add'],
  thirdParty: [models, 'addCatalog'],
  customApi: [models, 'addCustom'],
  providerId: [models, 'customRoute'],
  baseUrl: [models, 'baseUrl'],
  protocol: [models, 'customApi'],
  fetchModels: [models, 'fetchModels'],
  updateList: [models, 'fetchAdopt'],
  createProvider: [models, 'create'],
  apiKey: [models, 'keyInput'],
  modelId: [models, 'modelId'],
  workspaces: [workspace, 'section.workspaces'],
  archived: [workspace, 'row.archived'],
  settings: [general, 'title'],
  stopGenerating: [conversation, 'input.stop'],
  deepSeekCard: 'deepseek',
}

function label(control: string, lang: 'en' | 'zh'): string {
  const where = RUNTIME[control]
  assert.ok(where !== undefined, `${control} is a known runtime control`)
  if (where === 'deepseek') return deepSeek
  const text = where[0][lang][where[1]]
  assert.ok(typeof text === 'string' && text !== '', `the runtime defines ${lang} ${where[1]}`)
  return text
}

/** Which runtime controls each plugin string names (start-locales and locales keys). */
const NAMES: Readonly<Record<string, readonly string[]>> = {
  'add.cloud1': ['deepSeekCard', 'apply'],
  'add.cloud2': ['addProvider', 'thirdParty'],
  'add.gateway1': ['addProvider', 'customApi'],
  'add.gateway2': ['providerId', 'baseUrl', 'protocol'],
  'add.gateway3': ['fetchModels', 'updateList', 'createProvider'],
  'add.local2': ['addProvider', 'customApi'],
  'add.local3': ['createProvider'],
  'local.field.route': ['providerId'],
  'local.field.endpoint': ['baseUrl'],
  'local.field.api': ['protocol'],
  'local.field.key': ['apiKey'],
  'local.field.model': ['modelId'],
  'local.lan': ['baseUrl'],
  'act.openHint': ['workspaces'],
  'res.convArchived': ['archived'],
  'model.error': ['settings', 'modelsPage'],
  'models.unavailable': ['modelsPage', 'settings'],
  'model.unusableHint': ['modelsPage'],
  'test.hint.not-configured': ['modelsPage'],
  'test.hint.missing-key': ['modelsPage', 'apply'],
  'test.hint.unknown-model': ['fetchModels'],
  'stop.wholeHint': ['stopGenerating'],
}

/** Titles of documents the copy points to (not UI controls). */
const DOCUMENTS = new Set(['故障排除', 'Troubleshooting'])

const pluginEn: Dict = { ...wbEn, ...startEn, ...brandEn }
const pluginZh: Dict = { ...wbZh, ...startZh, ...brandZh }

/** The quoted labels of a string (“…”), a path like “设置 → 模型” split into its parts. */
function quoted(text: string): string[] {
  return [...text.matchAll(/“([^”]+)”/g)].flatMap(m => m[1]!.split(' → '))
}

test('the plugin is checked against the runtime it is pinned to', () => {
  const lock = JSON.parse(readFileSync(runtime.resolve('@deepseek-ai/dsh/package.json'), 'utf8')) as { version: string }
  assert.equal(lock.version, plugin.engines.dsh)
})

test('each step names the runtime\'s own labels, in Chinese (quoted or as a field name) and in English', () => {
  for (const [key, controls] of Object.entries(NAMES)) {
    const zhText = pluginZh[key]
    const enText = pluginEn[key]
    assert.ok(zhText !== undefined && enText !== undefined, `${key} exists in both languages`)
    for (const control of controls) {
      const zhLabel = label(control, 'zh')
      const named = zhText === zhLabel || quoted(zhText).includes(zhLabel) || zhText.startsWith(`${zhLabel}：`) || zhText.includes(`。${zhLabel}：`)
      assert.ok(named, `${key} (zh) names “${zhLabel}” (${control}): ${zhText}`)
      const enLabel = label(control, 'en')
      assert.ok(enText.includes(enLabel), `${key} (en) names "${enLabel}" (${control}): ${enText}`)
    }
  }
})

test('every quoted label in the plugin\'s copy is the runtime\'s, the plugin\'s own, a placeholder or a document', () => {
  for (const [lang, dict] of [['zh', pluginZh], ['en', pluginEn]] as const) {
    // The plugin's own labels: a whole value, or its head before a parenthesized explanation.
    const own = new Set(Object.values(dict).flatMap(v => [v, v.split(/\s*[（(]/)[0]!]))
    for (const [key, text] of Object.entries(dict)) {
      for (const part of quoted(text)) {
        const runtimeLabels = (NAMES[key] ?? []).map(control => label(control, lang))
        const ok = runtimeLabels.includes(part) || /^\{[A-Za-z]+\}$/.test(part) || DOCUMENTS.has(part)
          || (own.has(part) && dict[key] !== part)
        assert.ok(ok, `${lang} ${key}: “${part}” is not a known label (list the runtime control in NAMES if it is one): ${text}`)
      }
    }
  }
})
