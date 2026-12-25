/**
 * The OS Optics agent-preset copy (issue #8, `src/client/preset-copy.ts`) against the pinned runtime, read from the
 * installed packages the plugin is pinned to (never a copy), so a runtime upgrade that moves the copy or its surfaces
 * fails here instead of bringing "DSH" or "DeepSeek Chat on the web" back to Settings → Agent presets:
 *
 * - every string of the pinned `settings.agentPreset` dictionaries, in every shipped language, names neither the
 *   runtime nor its vendor once translated, keeps the runtime's text where it named neither, and the strings that do
 *   name the runtime take no parameters (the translation passes parameterized text through untouched);
 * - the pinned agent-preset plugin registers exactly the surfaces the copy shadows, each with that namespace and
 *   without child slots, a store or a chain selector, and reads the namespace nowhere else but the Settings nav label;
 * - with the pinned slot core, the shadow is the entry the Settings section renders, and the runtime's own
 *   registration renders again once the plugin unloads.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { transformSync } from 'esbuild'
import {
  DSH_DOC_PARAGRAPH, PRESET_COPY_NS, PRESET_COPY_PRIORITY, PRESET_COPY_SLOTS, installPresetCopy, presetCopyText,
  type PresetCopyEntry, type PresetCopySlots,
} from '../../src/client/preset-copy.ts'
import { PRODUCT_NAME } from '../../src/product-contract.ts'

const PKG = join(import.meta.dirname, '..', '..')
const plugin = JSON.parse(readFileSync(join(PKG, 'package.json'), 'utf8')) as { engines: { dsh: string } }
/** Resolve from the runtime the plugin runs on (`@deepseek-ai/dsh`), as its own dependencies are installed. */
const runtime = createRequire(createRequire(join(PKG, 'package.json')).resolve('@deepseek-ai/dsh/package.json'))
const AGENT_PRESET = '@deepseek-ai/dsh-client-ui-agent-preset'
const LANGUAGES = ['zh', 'en', 'ja', 'es', 'fr', 'de', 'ru', 'pt'] as const
/** What the copy must not say: the runtime product's short name, or its vendor. */
const UPSTREAM = /\bDSH\b|DeepSeek|深度求索/u
const QUESTIONS_ABOUT_PRODUCT = new RegExp(`questions about ${PRODUCT_NAME}|${PRODUCT_NAME} 相关问题`, 'u')

type Dict = Readonly<Record<string, string>>

/** The pinned agent-preset plugin's source folder, checked to be the pinned version. */
function agentPresetSource(): string {
  const manifest = runtime.resolve(`${AGENT_PRESET}/package.json`)
  assert.equal((JSON.parse(readFileSync(manifest, 'utf8')) as { version: string }).version, plugin.engines.dsh, `${AGENT_PRESET} is the pinned runtime version`)
  return join(dirname(manifest), 'src', 'client')
}

/** A TypeScript module as a `data:` URL (type-stripped by esbuild). */
function moduleUrl(source: string): string {
  const { code } = transformSync(source, { loader: 'ts', format: 'esm' })
  return `data:text/javascript;base64,${Buffer.from(code).toString('base64')}`
}

/** The pinned `settings.agentPreset` dictionaries by language, loaded from the installed TypeScript source. */
async function pinnedDictionaries(): Promise<Record<string, Dict>> {
  const folder = agentPresetSource()
  const guides = moduleUrl(readFileSync(join(folder, 'guide-locales.ts'), 'utf8'))
  // locales.ts re-exports the display fold from the preset registry package, which a data: module cannot resolve; the
  // dictionaries themselves import only guide-locales.ts.
  const locales = readFileSync(join(folder, 'locales.ts'), 'utf8')
    .split('\n').filter(line => !/^export (?:type )?\{[^}]*\} from '@deepseek-ai\//u.test(line)).join('\n')
    .replace(/from '\.\/guide-locales\.ts'/gu, `from '${guides}'`)
  const mod = await import(moduleUrl(locales)) as Record<string, Dict | undefined>
  return Object.fromEntries(LANGUAGES.map((language) => {
    const dictionary = mod[language]
    assert.ok(dictionary !== undefined, `${AGENT_PRESET} has a ${language} dictionary`)
    return [language, dictionary]
  }))
}

test('the pinned agent-preset copy names OS Optics in every shipped language once translated', async () => {
  const dictionaries = await pinnedDictionaries()
  for (const [language, dictionary] of Object.entries(dictionaries)) {
    // What the copy exists for: the runtime's own text names the runtime and its vendor (issue #8's examples).
    for (const key of ['sectionIntro', 'presetCordisDescription', 'presetChatDescription', 'createPluginDescription']) {
      assert.match(dictionary[key] ?? '', UPSTREAM, `${language}.${key}: the runtime's text names the runtime`)
    }
    for (const [key, text] of Object.entries(dictionary)) {
      const copy = presetCopyText(key, text, language)
      assert.doesNotMatch(copy, UPSTREAM, `${language}.${key}`)
      if (!UPSTREAM.test(text)) assert.equal(copy, text, `${language}.${key} stays the runtime's`)
      else {
        assert.doesNotMatch(text, /\{\w+\}/u, `${language}.${key}: text that names the runtime takes no parameters (those pass through untranslated)`)
        if (key !== 'presetChatDescription') assert.ok(copy.includes(PRODUCT_NAME), `${language}.${key} names the product`)
      }
    }
    // Standard mode's guide: where the dsh-doc paragraph names the runtime, it is replaced in English and Chinese.
    const standard = dictionary.guideStandardExplanation!.split('\n\n')
    const shipped = presetCopyText('guideStandardExplanation', dictionary.guideStandardExplanation!, language).split('\n\n')
    assert.equal(shipped.length, standard.length, `${language}: Standard guide keeps its paragraphs`)
    standard.forEach((paragraph, index) => {
      if (!(/\bdsh-doc\b/u.test(paragraph) && UPSTREAM.test(paragraph))) return
      assert.ok(DSH_DOC_PARAGRAPH[language] !== undefined, `${language}: a dsh-doc paragraph naming the runtime needs its own OS Optics paragraph`)
      assert.equal(shipped[index], DSH_DOC_PARAGRAPH[language])
      assert.doesNotMatch(shipped[index]!, QUESTIONS_ABOUT_PRODUCT, language)
    })
  }
})

/** `ctx.slots.register({ ... }, Component)` calls of the pinned plugin's client entry: their name, id and fields. */
function pinnedRegistrations(): { name: string; id?: string; fields: string }[] {
  const source = readFileSync(join(agentPresetSource(), 'index.ts'), 'utf8')
  const calls = [...source.matchAll(/\.slots\.register\(\{([\s\S]*?)\n\s*\}, (\w+)\)/gu)]
  assert.ok(calls.length > 0, 'the pinned client registers slot entries')
  return calls.map(([, body]) => {
    const name = /name: '([^']+)'/u.exec(body!)?.[1]
    assert.ok(name !== undefined, `a registration names its slot: ${body}`)
    const id = /\bid: '([^']+)'/u.exec(body!)?.[1]
    return { name, ...id === undefined ? {} : { id }, fields: body! }
  })
}

test('the copy shadows exactly the pinned agent-preset plugin\'s registrations in its namespace', () => {
  const inNamespace = pinnedRegistrations().filter(r => r.fields.includes(`locale: '${PRESET_COPY_NS}'`))
  assert.deepEqual(
    inNamespace.map(r => `${r.name}#${r.id ?? ''}`).sort(),
    PRESET_COPY_SLOTS.map(s => `${s.name}#${s.id ?? ''}`).sort(),
  )
  for (const r of inNamespace) {
    assert.doesNotMatch(r.fields, /\b(?:children|store|select|key|priority):/u, `${r.name}: a plain entry the shadow can restate`)
  }
  // The one read of the namespace outside a component's `t`: the Settings nav label, which names neither.
  const source = readFileSync(join(agentPresetSource(), 'index.ts'), 'utf8')
  const binds = [...source.matchAll(/locale\.bind\('settings\.agentPreset'\)\('(\w+)'\)/gu)].map(m => m[1])
  assert.deepEqual(binds, ['nav'])
  for (const file of ['AgentPresetSection.tsx', 'AgentPresetSeat.tsx', 'AgentPresetComposerSeat.tsx', 'AgentPresetLabel.tsx', 'CreatePluginMenuItem.tsx', 'PresetPicker.tsx', 'PresetGuideDialog.tsx', 'ComposerPresetNotice.tsx']) {
    const text = readFileSync(join(agentPresetSource(), file), 'utf8')
    assert.doesNotMatch(text, /locale\.bind|useTranslation|\.locale\./u, `${file} reads its copy through the t prop`)
  }
})

interface SlotCoreLike {
  register(options: Record<string, unknown>, component: unknown): () => void
  entries(key: string): readonly PresetCopyEntry[]
  entriesOfSlot(key: string): readonly PresetCopyEntry[]
  subscribe(key: string, fn: () => void): () => void
}

/** The pinned `@deepseek-ai/dsh-client-ui-slots` browser bundle's `SlotCore`, loaded through its module-loader seam. */
async function pinnedSlotCore(): Promise<new () => SlotCoreLike> {
  const require = createRequire(import.meta.url)
  const file = join(dirname(require.resolve('@deepseek-ai/dsh-client-ui-slots/package.json')), 'lib/client.js')
  const g = globalThis as { window?: unknown }
  const before = g.window
  let exported: { SlotCore?: new () => SlotCoreLike } | undefined
  g.window = { __ModuleLoader__: { load: ({ factory }: { factory: (req: () => unknown) => unknown }) => { exported = factory(() => ({})) as never } } }
  try {
    await import(pathToFileURL(file).href)
  } finally {
    g.window = before
  }
  assert.ok(exported?.SlotCore, `${file} exports SlotCore`)
  return exported.SlotCore
}

/** Let the core's microtask-batched notifications run. */
const settle = () => new Promise(resolve => setImmediate(resolve))

test('with the pinned slot core, Settings renders the OS Optics shadow of the runtime\'s preset section, and the runtime\'s once the plugin unloads', async () => {
  const SlotCore = await pinnedSlotCore()
  const core = new SlotCore()
  core.register({ name: 'root', children: { 'settings.section': { kind: 'list', scope: 'root' } } }, () => 'Root')
  const Section = () => 'Section'
  const inject = () => ({})
  core.register({ name: 'settings.section', id: 'models', order: 10, locale: 'settings.models' }, () => 'Models')
  const disposers: (() => void)[] = []
  const slots: PresetCopySlots = {
    entries: name => core.entries(name),
    subscribe: (name, fn) => core.subscribe(name, fn),
    register: (options, component) => core.register(options, component),
  }
  const Wrapped = () => 'Wrapped'
  installPresetCopy(slots, (body) => { disposers.push(body()) }, c => (c === Section ? Wrapped : c), PRESET_COPY_SLOTS.filter(s => s.name === 'settings.section'))
  // The runtime's section registers after the plugin (either order works: the shadow follows the registry).
  core.register({ name: 'settings.section', id: 'agent-presets', order: 20, label: () => 'Agent presets', locale: PRESET_COPY_NS, inject }, Section)
  await settle()
  const section = () => core.entriesOfSlot('settings.section').find(e => e.options.id === 'agent-presets')
  assert.equal(section()?.component, Wrapped)
  assert.equal(section()?.options.priority, PRESET_COPY_PRIORITY)
  assert.equal(section()?.inject, inject)
  assert.equal(core.entriesOfSlot('settings.section').length, 2, 'one cell per section')
  assert.throws(() => core.register({ name: 'settings.section', id: 'agent-presets', locale: PRESET_COPY_NS }, Section), /priority/, 'the runtime\'s priority is taken: the shadow needs its own')
  for (const dispose of disposers.splice(0)) dispose()
  assert.equal(section()?.component, Section)
})
