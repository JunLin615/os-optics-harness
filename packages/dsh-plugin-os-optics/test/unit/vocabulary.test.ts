/**
 * The vocabulary of the requirement tree (plan section 8, "half-renamed vocabulary"): in everything a person reads,
 * the container is a requirement (需求) and a line of development a solution (方案). The earlier container word, "design"
 * (设计), stays only where it means the optical design itself, the design tree, the design mode, the design team or the
 * act of designing. This test reads every dictionary of the workbench (and the Host's own few strings a person reads)
 * and fails on any other use, so a new string cannot bring the old word back unnoticed.
 *
 * A legitimate new use is added to `PHRASES` (a fixed phrase) or to `ALLOWED` (one key, with its reason).
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { en, zh } from '../../src/client/locales.ts'
import { startEn, startZh } from '../../src/client/start-locales.ts'
import { projectViewerEn, projectViewerZh } from '../../src/client/project-viewer-locales.ts'
import { brandEn, brandZh } from '../../src/client/brand-locales.ts'
import { designBindingEn, designBindingZh } from '../../src/client/design-binding-locales.ts'
import { headerEn, headerZh } from '../../src/client/workbench-locales.ts'
import { HISTORY_NAME, SWITCH_SUMMARY } from '../../src/design-binding.ts'

const PKG = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const meta = (name: string): Record<string, string> => {
  const doc = JSON.parse(readFileSync(join(PKG, 'locale', name), 'utf8')) as { meta: Record<string, string> }
  return Object.fromEntries(Object.entries(doc.meta).map(([key, text]) => [`meta.${key}`, text]))
}

/** Everything a person reads, by language. */
const ENGLISH: Record<string, string> = {
  ...en, ...startEn, ...projectViewerEn, ...brandEn, ...meta('en.json'),
  ...Object.fromEntries(Object.entries(SWITCH_SUMMARY.en).map(([key, text]) => [`marker.${key}`, text])), 'history.name': HISTORY_NAME,
}
const CHINESE: Record<string, string> = {
  ...zh, ...startZh, ...projectViewerZh, ...brandZh, ...meta('zh.json'),
  ...Object.fromEntries(Object.entries(SWITCH_SUMMARY.zh).map(([key, text]) => [`marker.${key}`, text])),
}

/** Fixed phrases in which the word is never the container. */
const PHRASES: Readonly<Record<'en' | 'zh', readonly RegExp[]>> = {
  en: [/\bdesign trees?\b/gi, /\bdesign mode\b/gi, /\bdesign team\b/gi, /\boptical designs?\b/gi, /\bdesign(?:s it|ed|ing)\b/gi],
  zh: [/设计树/g, /设计模式/g, /设计团队/g, /光学设计/g],
}
const WORD: Readonly<Record<'en' | 'zh', RegExp>> = { en: /design/i, zh: /设计/ }

/** Keys whose text uses the word outside the fixed phrases, each for a reason that is not the container. */
const ALLOWED: Readonly<Record<string, string>> = {
  // The act of designing, or the design work of a conversation.
  'start.subtitle': 'a verb: design, import and analyze optical systems',
  'home.subtitle': 'a verb: design, import and analyze optical systems',
  'home.subtitleViewer': 'a verb: design, import and analyze optical systems',
  'design.autonomous': 'the name of a design mode (zh: 自主设计)',
  'design.autonomousHint': 'the agent leads the design: the work, not a container',
  'model.unusable': 'a design session: a conversation in which designing happens',
  'local.context': 'long designs: long design work in one conversation',
  'begin.newHint': 'zh: 由助手完成设计 (the assistant does the designing)',
  'act.newHint': 'zh: 由助手完成设计 (the assistant does the designing)',
  'mdl.none': 'zh: 进行设计 (designing needs a model)',
  'view.workspaceHint': 'the design controls of the Engineering View',
  // The optical design itself: what the Viewer shows and what a project file holds.
  'viewer.no-endpoint': 'the assistant runs or shows a design: the optical design in the Viewer',
  'viewer.no-endpoint-project': 'the assistant runs or shows a design: the optical design in the Viewer',
  'viewer.restarting': 'your design comes back: the optical design in the Viewer',
  'viewer.disconnected': 'the assistant runs or shows a design: the optical design in the Viewer',
  'begin.open': 'an existing design: a project file or a lens prescription',
  'begin.analyze': 'analyze a design: the optical design',
  'begin.analyzeHint': 'the current design: the optical design',
  'begin.exampleHint': 'a finished example design in the Viewer',
  'begin.viewerHint': 'the workspace\'s starter design: a project file',
  'draft.prescription': 'do not change the design: the optical design of the imported file',
  'draft.project': 'do not change the design: the optical design of the opened project',
  'draft.analyze': 'the current design: the optical design',
  'example.hint': 'a finished design opens in the Viewer',
  'example.viewerHeading': 'your design in the 3D Viewer',
  'act.analyze': 'the current design: the optical design',
  'projects.where': 'a project\'s requirements with their designs: the optical designs of its nodes and files',
  'placeholder.continue': 'ask about or change the design: the optical design under way',
  // The Kit's Live channel calls what it publishes a Live design.
  'res.keptLive.one': 'the Kit\'s Live design (a name of the Live channel)',
  'res.keptLive.other': 'the Kit\'s Live designs (a name of the Live channel)',
  // "Stop whole design" stops one conversation's design work (its lead and helpers), never a requirement.
  'stop.whole': 'the design work of this conversation',
  'stop.wholeHint': 'the design work of this conversation',
  'stop.stopped': 'the design work of this conversation',
  'stop.stoppedCount.one': 'the design work of this conversation',
  'stop.stoppedCount.other': 'the design work of this conversation',
}

/** `text` without the fixed phrases. */
function stripped(text: string, language: 'en' | 'zh'): string {
  let out = text
  for (const phrase of PHRASES[language]) out = out.replace(phrase, ' ')
  return out
}

test('the old container word appears in user-visible strings only where it means the optical design, never the container', () => {
  const offending: string[] = []
  for (const [language, dictionary] of [['en', ENGLISH], ['zh', CHINESE]] as const) {
    for (const [key, text] of Object.entries(dictionary)) {
      if (WORD[language].test(stripped(text, language)) && !Object.hasOwn(ALLOWED, key)) offending.push(`${language} ${key}: ${text}`)
    }
  }
  assert.deepEqual(offending, [], 'a string names the container "design" (设计): say requirement (需求), or add it to PHRASES or ALLOWED with its reason')
})

test('the allow-list holds no stale entry: every key exists and still uses the word in one of the languages', () => {
  for (const key of Object.keys(ALLOWED)) {
    const texts = [[ENGLISH[key], 'en'], [CHINESE[key], 'zh']] as const
    assert.ok(texts.some(([text]) => text !== undefined), `${key} is in no dictionary`)
    assert.ok(texts.some(([text, language]) => text !== undefined && WORD[language].test(stripped(text, language))), `${key} no longer needs its entry`)
  }
})

test('the requirement control, the Viewer scope note, the markers and History never say design, variant or working copy', () => {
  const strict: Record<string, string>[] = [
    Object.fromEntries(Object.entries(designBindingEn).filter(([key]) => key.startsWith('binding.'))),
    Object.fromEntries(Object.entries(designBindingZh).filter(([key]) => key.startsWith('binding.'))),
    { a: headerEn['viewer.unscoped'], b: headerEn['viewer.unscopedHint'], c: headerZh['viewer.unscoped'], d: headerZh['viewer.unscopedHint'] },
    SWITCH_SUMMARY.en, SWITCH_SUMMARY.zh, { history: HISTORY_NAME },
  ]
  for (const dictionary of strict) {
    for (const [key, text] of Object.entries(dictionary)) {
      assert.doesNotMatch(text.replace(/what is to be designed/gi, ''), /design|设计/i, key)
    }
  }
  // The earlier words for a solution are gone everywhere.
  for (const [key, text] of [...Object.entries(ENGLISH), ...Object.entries(CHINESE)]) {
    assert.doesNotMatch(text, /\bvariants?\b|working cop(?:y|ies)|变体|工作副本/i, key)
  }
  // The new words are there, in both languages.
  assert.deepEqual([designBindingEn['binding.menu'], designBindingZh['binding.menu']], ['Requirement', '需求'])
  assert.deepEqual([designBindingEn['binding.solution'], designBindingZh['binding.solution']], ['Solution', '方案'])
  assert.deepEqual([designBindingEn['binding.browse'], designBindingZh['binding.browse']], ['Browse all requirements', '浏览全部需求'])
  assert.deepEqual([designBindingEn['binding.new'], designBindingZh['binding.new']], ['New requirement', '新建需求'])
  assert.deepEqual([en['begin.new'], zh['begin.new'], startEn['act.new'], startZh['act.new']], ['New requirement', '新建需求', 'Start a new requirement', '开始新需求'])
  assert.deepEqual([SWITCH_SUMMARY.zh.requirement, SWITCH_SUMMARY.zh.solution], ['现在处理需求「{name}」，方案 {solution}', '已切换到需求「{name}」的方案 {solution}'])
  assert.deepEqual(Object.keys(designBindingZh).sort(), Object.keys(designBindingEn).sort())
})
