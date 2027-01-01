/**
 * OS Optics copy over the runtime's agent-preset surfaces (issue #8), in every profile, the web one included.
 *
 * The runtime's agent-preset plugin (`@deepseek-ai/dsh-client-ui-agent-preset`) speaks for the runtime product: in
 * Settings → Agent presets the section intro, Creator mode's description and guide, and the Plugins page's "Create
 * plugin" entry name "DSH" ("Customize DSH through conversation"), and Chat mode is described as "close to DeepSeek
 * Chat on the web". Its `settings.agentPreset` dictionaries cannot be overridden: a namespace's texts have one owner,
 * and a second registration of a namespace and language throws (`dsh-client-locale` `register`). Every surface of that
 * plugin reads its copy through the `t` prop the slot renderer hands its component, so OS Optics shadows each of those
 * registrations at a lower priority (lowest renders) with the same component, inject face, order and label, and a `t`
 * that translates the runtime's text into OS Optics copy:
 *
 * - every "DSH" names OS Optics instead (in English, "a DSH plugin" takes the article the new name needs). `dsh-doc`,
 *   a skill name, is not the product and stays;
 * - Chat mode is described by what it does, without the comparison with the runtime vendor's web chat;
 * - Standard mode's guide paragraph on the dsh-doc skill says what that skill documents (the runtime OS Optics is
 *   built on), so it does not send questions about OS Optics there.
 *
 * Text with parameters (`{name}` filled from a preset's own name) is passed through untouched, so a name the user
 * chose is never rewritten; none of those templates names the runtime (`test/unit/preset-copy.test.ts`). The copy is
 * the one the desktop app's patch 12 puts into the dictionaries themselves (desktop/README.md), and translating text
 * that already names OS Optics changes nothing, so both can apply.
 *
 * A pure module: the slot side (which registrations are shadowed, and when) is {@link installPresetCopy}, the React
 * wrapper is `preset-copy-slots.tsx`.
 */
import { PRODUCT_NAME } from '../product-contract.ts'

/** The runtime's agent-preset dictionary namespace. */
export const PRESET_COPY_NS = 'settings.agentPreset'

/** Shadowing rank of the OS Optics registrations: below the runtime's 0, so they render instead. */
export const PRESET_COPY_PRIORITY = -1

/** One runtime registration in that namespace: its slot and the cell it occupies (`id` for list slots). */
export interface PresetCopySlot {
  readonly name: string
  readonly id?: string
}

/**
 * The runtime's agent-preset surfaces (`dsh-client-ui-agent-preset` `src/client/index.ts`, 0.3.0-rc.2): the Settings
 * section, the new-session chip, the composer chip, the session-header label and the Plugins page's Create plugin
 * entry. Each reads the namespace's copy through its `t` prop.
 */
export const PRESET_COPY_SLOTS: readonly PresetCopySlot[] = [
  { name: 'settings.section', id: 'agent-presets' },
  { name: 'conversation.hero.agentPreset' },
  { name: 'conversation.input.left', id: 'agent-preset' },
  { name: 'conversation.session.header.actions', id: 'agent-preset' },
  { name: 'plugins.add.actions', id: 'create-plugin' },
]

/** The upstream product as these dictionaries name it (`dsh-doc`, a skill name, is not matched). */
const UPSTREAM_PRODUCT = /\bDSH\b/gu
/** English "a DSH plugin": the article follows the name that replaces it. */
const ENGLISH_ARTICLE = /\b(a|A) DSH\b/gu

/** Chat mode by what it does, without the comparison with the runtime vendor's web chat. */
export const CHAT_DESCRIPTION: Readonly<Record<string, string>> = {
  en: 'A conversation that searches the web and reads links as needed. It does not read or change files or run commands.',
  zh: '日常对话：按需联网搜索、阅读链接后作答。不读写文件，也不运行命令。',
  ja: '会話のためのモードです。必要に応じてウェブ検索やリンクの読み取りを行って回答します。ファイルの読み書きやコマンドの実行は行いません。',
  es: 'Una conversación con búsqueda web. El agente busca en la web y lee enlaces cuando hace falta; no lee ni modifica archivos ni ejecuta comandos.',
  fr: "Une conversation avec recherche sur le web. L'agent recherche sur le web et lit des liens au besoin ; il ne lit ni ne modifie de fichiers et n'exécute aucune commande.",
  de: 'Eine Unterhaltung mit Websuche. Der Agent sucht bei Bedarf im Web und liest Links; er liest und ändert keine Dateien und führt keine Befehle aus.',
  ru: 'Диалог с поиском в интернете. Агент при необходимости ищет в интернете и читает ссылки; он не читает и не изменяет файлы и не выполняет команды.',
  pt: 'Uma conversa com pesquisa na web. O agente pesquisa na web e lê links quando necessário; ele não lê nem altera arquivos e não executa comandos.',
}
/** The dictionary key {@link CHAT_DESCRIPTION} replaces. */
const CHAT_KEY = 'presetChatDescription'

/**
 * Standard mode's guide paragraph about the dsh-doc skill, by language. Upstream it reads "For questions about DSH and
 * plugin or preset work you request, the dsh-doc skill guides the agent to the installed documentation and source".
 * With the product name in place of DSH it would send optics questions to the runtime's documentation, which does not
 * document OS Optics: here it covers plugin and preset work and names what it documents. A language without an entry
 * keeps its own paragraph, renamed like every other string.
 */
export const DSH_DOC_PARAGRAPH: Readonly<Record<string, string>> = {
  en: `For plugin or preset work you request, the dsh-doc skill guides the agent to the installed documentation and source of the agent runtime ${PRODUCT_NAME} is built on. Its instructions load only when requested or relevant; loading it does not change files, tools, or the profile.`,
  zh: `对于你要求的插件或预设工作，dsh-doc skill 引导 Agent 查阅 ${PRODUCT_NAME} 所基于的 Agent 运行时的已安装文档和源码。其指令仅在被要求加载或与当前任务相关时加载；加载该 skill 不会改变文件、工具或 profile。`,
  // The runtime's Russian guide names the runtime in this paragraph since DSH 0.4.0.
  ru: `Когда вы просите поработать над плагином или пресетом, навык dsh-doc направляет агента к установленной документации и исходному коду среды выполнения агентов, на которой построен ${PRODUCT_NAME}. Его инструкции загружаются только по запросу или когда они относятся к текущей задаче; загрузка навыка не изменяет ни файлы, ни инструменты, ни профиль.`,
}
/** The dictionary key whose dsh-doc paragraph {@link DSH_DOC_PARAGRAPH} replaces. */
const DSH_DOC_KEY = 'guideStandardExplanation'
/** A paragraph that names the dsh-doc skill. */
const DSH_DOC_SKILL = /\bdsh-doc\b/u

/**
 * The dictionary language of an active locale id: its primary subtag (`zh-CN` → `zh`), as the runtime's dictionaries
 * are keyed. A language pack's own id (`it`) has none of the replacements, so its text is only renamed.
 * @param locale - the active locale id.
 * @returns the dictionary language.
 */
export function presetCopyLanguage(locale: string): string {
  return (locale.split('-')[0] ?? '').toLowerCase()
}

/**
 * Standard mode's guide with the OS Optics dsh-doc paragraph (paragraphs are separated by a blank line).
 * @param text - upstream guide text.
 * @param language - dictionary language.
 * @returns the guide with that paragraph replaced, or `text` unchanged when the language has no replacement.
 */
export function dshDocGuide(text: string, language: string): string {
  const paragraph = DSH_DOC_PARAGRAPH[language]
  if (paragraph === undefined) return text
  return text.split('\n\n').map((part) => (DSH_DOC_SKILL.test(part) ? paragraph : part)).join('\n\n')
}

/**
 * One string with the product name in place of the runtime's. In English, "a DSH plugin" takes the article the name
 * needs; other languages keep their words around the name (Portuguese "a DSH" is a preposition, not an article).
 * @param text - upstream string.
 * @param language - dictionary language.
 * @returns the string naming OS Optics.
 */
export function renameProduct(text: string, language: string): string {
  const an = /^[aeiou]/iu.test(PRODUCT_NAME)
  const articled = language === 'en'
    ? text.replace(ENGLISH_ARTICLE, (_match: string, article: string) =>
      `${article === 'A' ? (an ? 'An' : 'A') : (an ? 'an' : 'a')} ${PRODUCT_NAME}`)
    : text
  return articled.replace(UPSTREAM_PRODUCT, PRODUCT_NAME)
}

/**
 * The OS Optics copy of one agent-preset text.
 * @param key - the dictionary key the text was looked up by.
 * @param text - the runtime's text for that key in the active language.
 * @param language - dictionary language ({@link presetCopyLanguage}).
 * @returns the text naming OS Optics.
 */
export function presetCopyText(key: string, text: string, language: string): string {
  if (key === CHAT_KEY) {
    const chat = CHAT_DESCRIPTION[language]
    if (chat !== undefined) return chat
  }
  return renameProduct(key === DSH_DOC_KEY ? dshDocGuide(text, language) : text, language)
}

/** The renderer's translate function for one namespace (`t(key, params?)`). */
export type PresetTranslate = (key: string, params?: Record<string, unknown>) => string

/**
 * A translate function over the runtime's that returns OS Optics copy.
 * @param t - the runtime's `t` for {@link PRESET_COPY_NS}.
 * @param locale - reads the active locale id at call time.
 * @returns `t` with OS Optics copy; a call with parameters is the runtime's own.
 */
export function presetCopyTranslate(t: PresetTranslate, locale: () => string): PresetTranslate {
  return (key, params) => (params === undefined
    ? presetCopyText(key, t(key), presetCopyLanguage(locale()))
    : t(key, params))
}

/** The parts of a registered slot entry the shadow reads (`dsh-client-ui-slots` `StoredEntry`). */
export interface PresetCopyEntry {
  readonly component: unknown
  readonly options: { readonly id?: string; readonly key?: string; readonly order?: number; readonly label?: unknown; readonly priority?: number }
  readonly inject?: unknown
  readonly locale?: string
  readonly children?: unknown
  readonly store?: unknown
  readonly select?: unknown
}

/** The slot registry calls the shadow makes (`ctx.slots`). */
export interface PresetCopySlots {
  entries(name: string): readonly PresetCopyEntry[]
  subscribe(name: string, listener: () => void): () => void
  register(options: Record<string, unknown>, component: unknown): () => void
}

/**
 * The runtime's registration in one cell: in the agent-preset namespace, at the default priority, and a plain entry
 * (no child slots, store or chain selector, which a shadow would have to restate). Never one of the shadows.
 * @param entries - the slot's registered entries.
 * @param slot - the cell.
 * @param ours - whether a component is one of the OS Optics wrappers.
 * @returns the entry to shadow, if the runtime registered one.
 */
export function upstreamPresetEntry(
  entries: readonly PresetCopyEntry[], slot: PresetCopySlot, ours: (component: unknown) => boolean,
): PresetCopyEntry | undefined {
  return entries.find(entry => entry.locale === PRESET_COPY_NS
    && (entry.options.priority ?? 0) === 0
    && entry.options.id === slot.id
    && entry.options.key === undefined
    && entry.children === undefined && entry.store === undefined && entry.select === undefined
    && !ours(entry.component))
}

/**
 * Shadow each runtime agent-preset registration with the same component under OS Optics copy, for as long as the
 * runtime's registration lives: a registration that goes (its plugin unloads, its slot collapses) takes the shadow
 * with it, and a new one gets a new shadow.
 * @param slots - the slot registry.
 * @param effect - the plugin's effect scope (`ctx.effect`): the shadows end with the plugin.
 * @param wrap - the OS Optics wrapper of a runtime component (stable per component).
 * @param slotList - the registrations to shadow.
 * @param onError - a shadow the registry refused (the runtime's copy then stays).
 */
export function installPresetCopy(
  slots: PresetCopySlots,
  effect: (body: () => () => void, label: string) => unknown,
  wrap: (component: unknown) => unknown,
  slotList: readonly PresetCopySlot[] = PRESET_COPY_SLOTS,
  onError: (error: unknown, slot: PresetCopySlot) => void = (error, slot) => {
    console.warn(`os-optics: the agent-preset copy for ${slot.name} could not be registered`, error)
  },
): void {
  const wrappers = new WeakSet<object>()
  const ours = (component: unknown): boolean => typeof component === 'function' && wrappers.has(component)
  for (const slot of slotList) {
    effect(() => {
      let current: { readonly entry: PresetCopyEntry; readonly dispose: () => void } | undefined
      let stopped = false
      let busy = false
      let again = false
      // A registration notifies the slot's listeners, this one included: a notification while a step runs (a registry
      // that notifies synchronously) runs one more step after it instead of nesting.
      const reconcile = (): void => {
        if (stopped) return
        if (busy) { again = true; return }
        busy = true
        try {
          do { again = false; step() } while (again && !stopped)
        } finally { busy = false }
      }
      const step = (): void => {
        const upstream = upstreamPresetEntry(slots.entries(slot.name), slot, ours)
        if (upstream === current?.entry) return
        current?.dispose()
        current = undefined
        if (upstream === undefined) return
        const component = wrap(upstream.component)
        if (typeof component === 'function') wrappers.add(component)
        const { order, label } = upstream.options
        let dispose: () => void
        try {
          dispose = slots.register({
            name: slot.name,
            ...slot.id === undefined ? {} : { id: slot.id },
            ...order === undefined ? {} : { order },
            ...label === undefined ? {} : { label },
            priority: PRESET_COPY_PRIORITY,
            locale: PRESET_COPY_NS,
            ...upstream.inject === undefined ? {} : { inject: upstream.inject },
          }, component)
        } catch (error) {
          // The runtime's own copy stays on screen; a refused shadow must not stop the rest of the plugin.
          onError(error, slot)
          return
        }
        current = { entry: upstream, dispose }
      }
      const unsubscribe = slots.subscribe(slot.name, reconcile)
      reconcile()
      return () => {
        stopped = true
        unsubscribe()
        current?.dispose()
        current = undefined
      }
    }, `os-optics: agent-preset copy (${slot.name}${slot.id === undefined ? '' : `#${slot.id}`})`)
  }
}
