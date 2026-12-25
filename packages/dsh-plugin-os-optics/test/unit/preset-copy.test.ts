/**
 * Settings → Agent presets in OS Optics, in every profile (issue #8; `src/client/preset-copy.ts`): the runtime's
 * agent-preset copy names OS Optics instead of the runtime ("Customize DSH through conversation"), Chat mode is
 * described without the runtime vendor's web chat ("close to DeepSeek Chat on the web"), Standard mode's dsh-doc
 * paragraph does not send questions about OS Optics to the runtime's documentation, and the runtime's surfaces render
 * with that copy through shadows of their own registrations. The pinned runtime itself (its dictionaries, its slot
 * core and where it registers) is checked in `preset-copy-runtime.test.ts`.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  CHAT_DESCRIPTION, DSH_DOC_PARAGRAPH, PRESET_COPY_NS, PRESET_COPY_PRIORITY, PRESET_COPY_SLOTS, installPresetCopy, presetCopyLanguage,
  presetCopyText, presetCopyTranslate, type PresetCopyEntry, type PresetCopySlots,
} from '../../src/client/preset-copy.ts'
import { PRODUCT_NAME } from '../../src/product-contract.ts'

/** What the copy must not say: the runtime product's short name, or its vendor. */
const UPSTREAM = /\bDSH\b|DeepSeek|深度求索/u
/** The upstream dsh-doc claim with the product as its subject. */
const QUESTIONS_ABOUT_PRODUCT = new RegExp(`questions about ${PRODUCT_NAME}|${PRODUCT_NAME} 相关问题`, 'u')

/** Runtime-shaped strings (`dsh-client-ui-agent-preset` 0.3.0-rc.2, abridged). */
const RUNTIME = {
  en: {
    sectionIntro: 'Choose the agent’s tools and how it works. Use Standard mode for everyday tasks, or Creator mode to add capabilities to DSH.',
    presetChatDescription: 'A conversation close to DeepSeek Chat on the web. It searches the web and reads links as needed, and does not read or change files or run commands.',
    presetCordisDescription: 'Customize DSH through conversation. Let the agent write plugins that add features or UI, or combine tools and prompts to create your own mode.',
    createPluginDescription: 'Enter Creator mode and make your own DSH plugin',
    guideCordisUsage: '### Add a UI\n\n> Create a DSH plugin that adds a project notes entry to the sidebar.',
    guideStandardExplanation: ['### How it works', 'The agent calls tools.', 'For questions about DSH and plugin or preset work you request, the dsh-doc skill guides the agent to the installed documentation and source. Its instructions load only when requested or relevant; loading it does not change files, tools, or the profile.', 'Start here.'].join('\n\n'),
    composerSeatLabel: 'Agent preset: {name}',
    presetStandardName: 'Standard mode',
  },
  zh: {
    sectionIntro: '选择 Agent 的工具和工作方式。日常任务用「标准模式」，扩展 DSH 的能力用「创造模式」。',
    presetChatDescription: '接近 DeepSeek 网页端的对话体验：按需联网搜索、阅读链接后作答。不读写文件，也不运行命令。',
    presetCordisDescription: '用对话定制 DSH：让 Agent 编写插件，添加新功能或界面；也能组合工具和提示词，创建自己的模式。',
    createPluginDescription: '进入创造模式，制作属于你的 DSH 插件',
    guideStandardExplanation: ['### 工作方式', '对于 DSH 相关问题以及你要求的插件或预设工作，dsh-doc skill 引导 Agent 查阅已安装的文档和源码。', '### 什么时候选'].join('\n\n'),
    presetStandardName: '标准模式',
  },
  pt: {
    guideCordisExplanation: 'Um plug-in adiciona recursos a DSH.',
    presetChatDescription: 'Uma conversa parecida com a do DeepSeek na web.',
  },
} as const

test('Settings → Agent presets copy names OS Optics in English and Chinese, not the runtime or its vendor', () => {
  const article = /^[aeiou]/iu.test(PRODUCT_NAME) ? 'an' : 'a'
  const en = (key: keyof typeof RUNTIME.en) => presetCopyText(key, RUNTIME.en[key], 'en')
  const zh = (key: keyof typeof RUNTIME.zh) => presetCopyText(key, RUNTIME.zh[key], 'zh')
  assert.equal(en('presetCordisDescription'), `Customize ${PRODUCT_NAME} through conversation. Let the agent write plugins that add features or UI, or combine tools and prompts to create your own mode.`)
  assert.equal(en('sectionIntro'), `Choose the agent’s tools and how it works. Use Standard mode for everyday tasks, or Creator mode to add capabilities to ${PRODUCT_NAME}.`)
  assert.equal(en('createPluginDescription'), `Enter Creator mode and make your own ${PRODUCT_NAME} plugin`)
  assert.equal(en('guideCordisUsage'), `### Add a UI\n\n> Create ${article} ${PRODUCT_NAME} plugin that adds a project notes entry to the sidebar.`, 'the English article follows the name')
  assert.equal(en('presetChatDescription'), CHAT_DESCRIPTION.en)
  assert.equal(zh('presetCordisDescription'), `用对话定制 ${PRODUCT_NAME}：让 Agent 编写插件，添加新功能或界面；也能组合工具和提示词，创建自己的模式。`)
  assert.equal(zh('sectionIntro'), `选择 Agent 的工具和工作方式。日常任务用「标准模式」，扩展 ${PRODUCT_NAME} 的能力用「创造模式」。`)
  assert.equal(zh('createPluginDescription'), `进入创造模式，制作属于你的 ${PRODUCT_NAME} 插件`)
  assert.equal(zh('presetChatDescription'), CHAT_DESCRIPTION.zh)
  for (const [language, dictionary] of [['en', RUNTIME.en], ['zh', RUNTIME.zh]] as const) {
    for (const [key, text] of Object.entries(dictionary)) {
      const copy = presetCopyText(key, text, language)
      assert.doesNotMatch(copy, UPSTREAM, `${language}.${key}`)
      if (!UPSTREAM.test(text)) assert.equal(copy, text, `${language}.${key}: text that names neither stays the runtime's`)
    }
  }
})

test('Standard mode\'s dsh-doc paragraph is replaced, not renamed: no questions about OS Optics go to the runtime\'s documentation', () => {
  for (const language of ['en', 'zh'] as const) {
    const before = RUNTIME[language].guideStandardExplanation.split('\n\n')
    const after = presetCopyText('guideStandardExplanation', RUNTIME[language].guideStandardExplanation, language).split('\n\n')
    assert.equal(after.length, before.length, `${language}: same paragraphs`)
    before.forEach((paragraph, index) => {
      if (!/\bdsh-doc\b/u.test(paragraph)) return assert.equal(after[index], paragraph, `${language}: paragraph ${index}`)
      assert.equal(after[index], DSH_DOC_PARAGRAPH[language])
      assert.match(after[index]!, /\bdsh-doc\b/u, `${language}: still names the skill`)
      assert.doesNotMatch(after[index]!, QUESTIONS_ABOUT_PRODUCT, language)
      assert.doesNotMatch(after[index]!, UPSTREAM, language)
    })
  }
  // The paragraph is only replaced under its own key; elsewhere the skill name is just a word.
  assert.equal(presetCopyText('guideSkill', 'For questions about DSH, the dsh-doc skill guides the agent.', 'en'), `For questions about ${PRODUCT_NAME}, the dsh-doc skill guides the agent.`)
})

test('other languages: renamed in their own words, Chat described without the vendor; a language pack keeps its own text', () => {
  assert.equal(presetCopyText('guideCordisExplanation', RUNTIME.pt.guideCordisExplanation, 'pt'), `Um plug-in adiciona recursos a ${PRODUCT_NAME}.`, 'Portuguese "a" is no article')
  for (const language of ['zh', 'en', 'ja', 'es', 'fr', 'de', 'ru', 'pt']) {
    const chat = CHAT_DESCRIPTION[language]
    assert.ok(chat !== undefined && chat.trim() !== '', language)
    assert.doesNotMatch(chat, UPSTREAM, language)
  }
  // A language with no Chat copy here keeps its own (renamed) strings; nothing is invented.
  assert.equal(presetCopyText('presetChatDescription', 'vicino a DeepSeek', 'it'), 'vicino a DeepSeek')
  assert.equal(presetCopyText('note', 'DSH', 'it'), PRODUCT_NAME)
  assert.equal(presetCopyLanguage('zh-CN'), 'zh')
  assert.equal(presetCopyLanguage('pt-BR'), 'pt')
  assert.equal(presetCopyLanguage('EN'), 'en')
})

test('the copy is idempotent, so text the desktop app\'s patch already renamed passes through unchanged', () => {
  for (const [language, dictionary] of Object.entries(RUNTIME)) {
    for (const [key, text] of Object.entries(dictionary)) {
      const once = presetCopyText(key, text, language)
      assert.equal(presetCopyText(key, once, language), once, `${language}.${key}`)
    }
  }
})

test('the translate wrapper reads the active language per call and leaves parameterized text (a preset\'s own name) alone', () => {
  let active = 'en'
  const calls: unknown[][] = []
  const dictionaries: Record<string, Record<string, string>> = { en: RUNTIME.en, zh: RUNTIME.zh }
  const runtimeT = (key: string, params?: Record<string, unknown>): string => {
    calls.push(params === undefined ? [key] : [key, params])
    const text = dictionaries[active]![key] ?? key
    return params === undefined ? text : text.replace(/\{(\w+)\}/gu, (_m, name: string) => String(params[name]))
  }
  const t = presetCopyTranslate(runtimeT, () => active)
  assert.equal(t('presetCordisDescription').startsWith(`Customize ${PRODUCT_NAME}`), true)
  active = 'zh'
  assert.equal(t('presetChatDescription'), CHAT_DESCRIPTION.zh, 'a language switch needs no new wrapper')
  active = 'en'
  assert.equal(t('composerSeatLabel', { name: 'My DSH preset' }), 'Agent preset: My DSH preset', 'a name the user chose is not rewritten')
  assert.deepEqual(calls.at(-1), ['composerSeatLabel', { name: 'My DSH preset' }], 'the runtime gets the same parameters')
  assert.equal(t('missingKey'), 'missingKey', 'the runtime\'s key fallback is kept')
})

/** A slot registry that keeps entries per slot and notifies on every change, as the runtime's does (sync here). */
function fakeSlots() {
  const entries = new Map<string, PresetCopyEntry[]>()
  const listeners = new Map<string, Set<() => void>>()
  const notify = (name: string): void => { for (const fn of [...listeners.get(name) ?? []]) fn() }
  const registered: { name: string; options: Record<string, unknown>; component: unknown }[] = []
  const slots: PresetCopySlots & { refuse?: boolean } = {
    entries: name => entries.get(name) ?? [],
    subscribe: (name, fn) => {
      const set = listeners.get(name) ?? new Set()
      listeners.set(name, set)
      set.add(fn)
      return () => { set.delete(fn) }
    },
    register: (options, component) => {
      if (slots.refuse === true && options.priority === PRESET_COPY_PRIORITY) throw new Error('occupied at priority -1')
      const { name, inject, locale, label, ...rest } = options as { name: string; inject?: unknown; locale?: string; label?: unknown }
      const entry: PresetCopyEntry = { component, options: { ...rest, ...label === undefined ? {} : { label } } as PresetCopyEntry['options'], ...inject === undefined ? {} : { inject }, ...locale === undefined ? {} : { locale } }
      entries.set(name, [...entries.get(name) ?? [], entry])
      registered.push({ name, options, component })
      notify(name)
      return () => {
        const before = entries.get(name) ?? []
        if (!before.includes(entry)) return
        entries.set(name, before.filter(e => e !== entry))
        notify(name)
      }
    },
  }
  /** The winner of a cell: lowest priority first, then registration order (as `entriesOfSlot`). */
  const shown = (name: string, id?: string) => [...entries.get(name) ?? []]
    .filter(e => e.options.id === id)
    .sort((a, b) => (a.options.priority ?? 0) - (b.options.priority ?? 0))[0]
  return { slots, entries, registered, shown }
}

/** A plugin effect scope: bodies run at once; `dispose` ends them all, as a plugin unload does. */
function effectScope() {
  const disposers: (() => void)[] = []
  return {
    effect: (body: () => () => void) => { disposers.push(body()) },
    dispose: () => { for (const d of disposers.splice(0)) d() },
  }
}

test('each runtime agent-preset registration is shadowed by the same component, inject face, order and label under OS Optics copy', () => {
  const { slots, registered, shown } = fakeSlots()
  const scope = effectScope()
  const wrapped = new Map<unknown, unknown>()
  const wrap = (component: unknown) => {
    if (!wrapped.has(component)) wrapped.set(component, function Wrapped() { return component })
    return wrapped.get(component)
  }
  // The runtime registers first for some surfaces and after the plugin for others (load order is not fixed).
  const Section = () => 'Section'
  const sectionInject = () => ({ load: () => undefined })
  const sectionLabel = () => 'Agent presets'
  slots.register({ name: 'settings.section', id: 'agent-presets', order: 20, label: sectionLabel, locale: PRESET_COPY_NS, inject: sectionInject }, Section)
  slots.register({ name: 'settings.section', id: 'models', order: 10, locale: 'settings.models' }, () => 'Models')
  installPresetCopy(slots, scope.effect, wrap)
  const Chip = () => 'Chip'
  slots.register({ name: 'conversation.hero.agentPreset', locale: PRESET_COPY_NS }, Chip)
  const Create = () => 'Create'
  slots.register({ name: 'plugins.add.actions', id: 'create-plugin', locale: PRESET_COPY_NS }, Create)
  slots.register({ name: 'conversation.input.left', id: 'attach', locale: 'conversation' }, () => 'Attach')

  const section = shown('settings.section', 'agent-presets')!
  assert.equal(section.component, wrap(Section))
  assert.equal(section.options.priority, PRESET_COPY_PRIORITY)
  assert.equal(section.options.order, 20)
  assert.equal(section.options.label, sectionLabel)
  assert.equal(section.inject, sectionInject, 'the runtime\'s own inject face: the section keeps every action')
  assert.equal(section.locale, PRESET_COPY_NS, 'the renderer hands the wrapper the runtime\'s t, which it translates')
  assert.equal(shown('conversation.hero.agentPreset')!.component, wrap(Chip))
  assert.equal(shown('plugins.add.actions', 'create-plugin')!.component, wrap(Create))
  assert.equal(shown('settings.section', 'models')!.options.priority, undefined, 'another section is not touched')
  assert.equal(shown('conversation.input.left', 'attach')!.options.priority, undefined, 'another composer entry is not touched')
  assert.equal(registered.filter(r => r.options.priority === PRESET_COPY_PRIORITY).length, 3, 'one shadow per runtime registration, none of a shadow')
  scope.dispose()
  assert.equal(shown('settings.section', 'agent-presets')!.component, Section, 'unloading the plugin gives the runtime its surface back')
  assert.equal(shown('conversation.hero.agentPreset')!.component, Chip)
})

test('a shadow lives as long as the runtime registration: it goes with it and a new registration gets a new one', () => {
  const { slots, entries, shown } = fakeSlots()
  const scope = effectScope()
  installPresetCopy(slots, scope.effect, c => function Wrapped() { return c })
  const First = () => 'First'
  const off = slots.register({ name: 'settings.section', id: 'agent-presets', locale: PRESET_COPY_NS }, First)
  assert.equal(entries.get('settings.section')!.length, 2)
  off()
  assert.deepEqual(entries.get('settings.section'), [], 'no shadow left over an empty cell')
  const Second = () => 'Second'
  slots.register({ name: 'settings.section', id: 'agent-presets', locale: PRESET_COPY_NS }, Second)
  assert.equal((shown('settings.section', 'agent-presets')!.component as () => unknown)(), Second)
  assert.equal(entries.get('settings.section')!.length, 2)
  scope.dispose()
})

test('only plain runtime entries in the namespace are shadowed, and a refused shadow leaves the runtime\'s copy without stopping the plugin', () => {
  const { slots, shown } = fakeSlots()
  const scope = effectScope()
  const errors: string[] = []
  const Other = () => 'Other'
  slots.register({ name: 'settings.section', id: 'agent-presets', locale: 'someone.else' }, Other)
  slots.refuse = true
  const Section = () => 'Section'
  slots.register({ name: 'conversation.hero.agentPreset', locale: PRESET_COPY_NS }, Section)
  assert.doesNotThrow(() => installPresetCopy(slots, scope.effect, c => c === Section ? function Wrapped() { return c } : c, PRESET_COPY_SLOTS, (_e, slot) => { errors.push(slot.name) }))
  assert.equal(shown('settings.section', 'agent-presets')!.component, Other, 'a registration in another namespace is not the runtime\'s preset section')
  assert.equal(shown('conversation.hero.agentPreset')!.component, Section, 'the runtime\'s own surface stays')
  assert.deepEqual(errors, ['conversation.hero.agentPreset'])
  scope.dispose()
})

test('the shadowed surfaces are the runtime agent-preset plugin\'s five registrations', () => {
  assert.deepEqual(PRESET_COPY_SLOTS.map(s => `${s.name}${s.id === undefined ? '' : `#${s.id}`}`), [
    'settings.section#agent-presets',
    'conversation.hero.agentPreset',
    'conversation.input.left#agent-preset',
    'conversation.session.header.actions#agent-preset',
    'plugins.add.actions#create-plugin',
  ])
  assert.ok(PRESET_COPY_PRIORITY < 0, 'below the runtime\'s default priority, so the shadow renders')
})
