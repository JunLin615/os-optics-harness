/**
 * Settings -> Agent presets copy in the OS Optics app (patch 12, packages/client/ui-agent-preset/src/client/oso-copy.ts):
 * strings that name the runtime product name OS Optics, Chat mode is described without the runtime vendor's web chat,
 * and every language keeps its own copy and every key. The module runs from the series itself with Node's type
 * stripping; with the applied tree (OSO_DESKTOP_TREE) the upstream dictionaries as shipped are checked too.
 */
import assert from 'node:assert/strict'
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import { osoClientProductSource } from '../scripts/lib/apply.mjs'
import { readProduct } from '../scripts/lib/paths.mjs'
import { appliedTree, seriesNewFile, temporaryDirectory, treeSkip } from './support.mjs'

const typeStripping = Boolean(process.features.typescript)
const skip = typeStripping ? false : 'this Node runs no TypeScript (needs type stripping, Node 22.18+ or 23.6+)'
const product = readProduct()
const CLIENT = ['packages', 'client', 'ui-agent-preset', 'src', 'client']
/** What the copy must not say: the runtime product's short name, or its vendor. */
const UPSTREAM = /\bDSH\b|DeepSeek|深度求索/u
/** The upstream dsh-doc claim with the product as its subject ("for questions about X", "对于 X 相关问题"). */
const QUESTIONS_ABOUT_PRODUCT = new RegExp(`questions about ${product.productName}|${product.productName} 相关问题`, 'u')

/** @returns the copy module, written from the series with the generated product name into a temporary folder. */
async function copyModule(t, directory = temporaryDirectory(t, 'oso-desktop-preset-copy-')) {
  writeFileSync(join(directory, 'oso-copy.ts'), seriesNewFile(CLIENT.concat('oso-copy.ts').join('/')))
  writeFileSync(join(directory, 'oso-product.ts'), osoClientProductSource(product))
  return import(pathToFileURL(join(directory, 'oso-copy.ts')).href)
}

test('the product name replaces the runtime\'s, with the English article it needs; other text is untouched', { skip }, async (t) => {
  const { osoPresetDictionaries } = await copyModule(t)
  const article = /^[aeiou]/iu.test(product.productName) ? 'an' : 'a'
  const upstream = {
    en: {
      sectionIntro: 'Use Standard mode for everyday tasks, or Creator mode to add capabilities to DSH.',
      createPlugin: 'Create a DSH plugin that adds a sidebar entry. A DSH plugin can be included.',
      guideSkill: 'For questions about DSH, the dsh-doc skill guides the agent.',
      guideStandardExplanation: ['### How it works', 'The agent calls tools.', 'For questions about DSH and plugin or preset work you request, the dsh-doc skill guides the agent to the installed documentation and source.', 'Start here.'].join('\n\n'),
      presetChatDescription: 'A conversation close to DeepSeek Chat on the web.',
      untouched: 'Standard mode',
    },
    pt: {
      guide: 'Um plug-in adiciona recursos a DSH.',
      guideStandardExplanation: 'Para perguntas sobre DSH, a skill dsh-doc orienta o agente.',
      presetChatDescription: 'Uma conversa parecida com a do DeepSeek na web.',
    },
    zh: {
      intro: '扩展 DSH 的能力用「创造模式」。',
      other: '标准模式',
      guideStandardExplanation: ['### 工作方式', '对于 DSH 相关问题以及你要求的插件或预设工作，dsh-doc skill 引导 Agent 查阅已安装的文档和源码。', '### 什么时候选'].join('\n\n'),
    },
    xx: { presetChatDescription: 'close to DeepSeek', note: 'DSH' },
  }
  const frozen = structuredClone(upstream)
  const copy = osoPresetDictionaries(upstream)
  assert.deepEqual(upstream, frozen, 'the upstream dictionaries are not modified')
  assert.deepEqual(Object.keys(copy), Object.keys(upstream))
  for (const language of Object.keys(upstream)) assert.deepEqual(Object.keys(copy[language]), Object.keys(upstream[language]), language)
  assert.equal(copy.en.sectionIntro, `Use Standard mode for everyday tasks, or Creator mode to add capabilities to ${product.productName}.`)
  assert.equal(copy.en.createPlugin, `Create ${article} ${product.productName} plugin that adds a sidebar entry. ${article[0].toUpperCase()}${article.slice(1)} ${product.productName} plugin can be included.`)
  assert.equal(copy.en.guideSkill, `For questions about ${product.productName}, the dsh-doc skill guides the agent.`, 'a skill name is not the product')
  // Standard mode's guide: the dsh-doc skill documents the runtime, so its paragraph is not a plain rename that would
  // send questions about the product there. Every other paragraph is the renamed upstream one.
  for (const language of ['en', 'zh']) {
    const before = upstream[language].guideStandardExplanation.split('\n\n')
    const after = copy[language].guideStandardExplanation.split('\n\n')
    assert.equal(after.length, before.length, `${language}: same paragraphs`)
    before.forEach((paragraph, index) => {
      if (!/\bdsh-doc\b/u.test(paragraph)) return assert.equal(after[index], paragraph, `${language}: paragraph ${index}`)
      assert.match(after[index], /\bdsh-doc\b/u, `${language}: still names the skill`)
      assert.notEqual(after[index], paragraph.replaceAll('DSH', product.productName), `${language}: not a plain rename`)
      assert.doesNotMatch(after[index], QUESTIONS_ABOUT_PRODUCT, `${language}: no questions about the product sent to the runtime's documentation`)
      assert.doesNotMatch(after[index], UPSTREAM, language)
    })
  }
  // A language without a replacement paragraph keeps its own, renamed.
  assert.equal(copy.pt.guideStandardExplanation, `Para perguntas sobre ${product.productName}, a skill dsh-doc orienta o agente.`)
  assert.equal(copy.en.untouched, upstream.en.untouched)
  assert.equal(copy.pt.guide, `Um plug-in adiciona recursos a ${product.productName}.`, 'only English articles change')
  assert.equal(copy.zh.intro, `扩展 ${product.productName} 的能力用「创造模式」。`)
  assert.equal(copy.zh.other, upstream.zh.other)
  for (const language of ['en', 'pt']) {
    assert.doesNotMatch(copy[language].presetChatDescription, UPSTREAM, language)
    assert.notEqual(copy[language].presetChatDescription, '')
  }
  // A language the module has no Chat copy for keeps its own (renamed) strings; nothing is invented.
  assert.equal(copy.xx.presetChatDescription, upstream.xx.presetChatDescription)
  assert.equal(copy.xx.note, product.productName)
})

/** @returns the applied tree's agent-preset dictionaries and the copy module, loaded from a temporary folder. */
async function shippedDictionaries(t) {
  const directory = temporaryDirectory(t, 'oso-desktop-preset-locales-')
  const source = join(appliedTree, ...CLIENT)
  for (const name of ['guide-locales.ts', 'oso-copy.ts', 'oso-product.ts']) copyFileSync(join(source, name), join(directory, name))
  // locales.ts re-exports the display fold from the preset registry package (patch 20 wraps it in oso-team-copy.ts),
  // which this folder does not have; the dictionaries themselves import only guide-locales.ts.
  const locales = readFileSync(join(source, 'locales.ts'), 'utf8')
    .split('\n').filter(line => !/^export \{[^}]*\} from '(?:@deepseek-ai\/|\.\/oso-team-copy\.ts')/u.test(line)).join('\n')
  writeFileSync(join(directory, 'locales.ts'), locales)
  return {
    locales: await import(pathToFileURL(join(directory, 'locales.ts')).href),
    copy: await import(pathToFileURL(join(directory, 'oso-copy.ts')).href),
  }
}

test('the shipped agent-preset copy names OS Optics in every language and keeps every key', { skip: skip || treeSkip }, async (t) => {
  const generated = readFileSync(join(appliedTree, ...CLIENT, 'oso-product.ts'), 'utf8')
  assert.equal(generated, osoClientProductSource(product), 'the apply script wrote the product name the copy uses')
  const { locales, copy } = await shippedDictionaries(t)
  const upstream = Object.fromEntries(['zh', 'en', 'ja', 'es', 'fr', 'de', 'ru', 'pt'].map(language => [language, locales[language]]))
  const result = copy.osoPresetDictionaries(upstream)
  for (const [language, dictionary] of Object.entries(upstream)) {
    // What this patch exists for: the upstream copy of every language names the runtime product and its vendor.
    const naming = Object.entries(dictionary).filter(([, value]) => UPSTREAM.test(value))
    assert.ok(naming.some(([key]) => key === 'sectionIntro'), `${language}: the upstream section intro names the runtime`)
    assert.ok(naming.some(([key]) => key === 'presetChatDescription'), `${language}: the upstream Chat copy names the vendor`)
    assert.deepEqual(Object.keys(result[language]), Object.keys(dictionary), `${language}: every key stays`)
    for (const [key, value] of Object.entries(result[language])) {
      assert.equal(typeof value, 'string', `${language}.${key}`)
      assert.doesNotMatch(value, UPSTREAM, `${language}.${key}`)
      if (!UPSTREAM.test(dictionary[key])) assert.equal(value, dictionary[key], `${language}.${key} is the upstream copy`)
      else if (key !== 'presetChatDescription') assert.ok(value.includes(product.productName), `${language}.${key} names the product`)
    }
    assert.notEqual(result[language].presetChatDescription, '', `${language}: Chat mode is still described`)
    // Standard mode's guide: where the upstream dsh-doc paragraph names the runtime product, the shipped copy replaces
    // it (a new pin that adds one in another language fails here until it gets its own paragraph).
    const standard = dictionary.guideStandardExplanation.split('\n\n')
    const shipped = result[language].guideStandardExplanation.split('\n\n')
    assert.equal(shipped.length, standard.length, `${language}: Standard guide keeps its paragraphs`)
    standard.forEach((paragraph, index) => {
      if (/\bdsh-doc\b/u.test(paragraph) && UPSTREAM.test(paragraph)) {
        assert.notEqual(shipped[index], copy.osoRename(paragraph, language), `${language}: the dsh-doc paragraph is replaced, not renamed`)
        assert.match(shipped[index], /\bdsh-doc\b/u, `${language}: the paragraph still names the skill`)
        assert.doesNotMatch(shipped[index], QUESTIONS_ABOUT_PRODUCT, `${language}: no questions about the product sent to the runtime's documentation`)
      }
    })
  }
  // The client registers the copy, not the upstream dictionaries, as the settings.agentPreset namespace (patch 20 adds
  // the team presets' keys around it: team-preset-names.test.mjs).
  const index = readFileSync(join(appliedTree, ...CLIENT, 'index.ts'), 'utf8')
  const registrations = [...index.matchAll(/ctx\.locale\.register\('settings\.agentPreset', ([^\n]*)\)/gu)].map(match => match[1])
  assert.equal(registrations.length, 1)
  assert.match(registrations[0], /^(?:osoTeamDictionaries\()?osoPresetDictionaries\(\{[^}]*\}\)/u)
})
