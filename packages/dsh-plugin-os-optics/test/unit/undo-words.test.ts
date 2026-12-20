/**
 * The undo's result in words (NEW-3 of the wave-3 verification): counts read as English and Chinese say them ("1 other
 * file", never "1 other files"), and a Live design the user went on with after the import is said in words, as kept
 * because it was continued, not only as a raw path under "Which files".
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { keptChangedText, keptLiveDesign, keptLiveText } from '../../src/client/undo-words.ts'
import { countedKey, fill, startEn, startZh, type StartDict } from '../../src/client/start-locales.ts'

const tOf = (dict: StartDict) => (key: string): string => (dict as Record<string, string>)[key] ?? key
const en = tOf(startEn)
const zh = tOf(startZh)

const LIVE = 'workspace/.os-optics/live/designs/older-live'

test('a counted string has a singular and a plural form in each language, and the count picks it', () => {
  for (const base of ['res.files', 'res.keptOther', 'res.keptLive'] as const) {
    for (const dict of [startEn, startZh]) {
      for (const form of ['one', 'other'] as const) assert.ok(dict[`${base}.${form}`].length > 0, `${base}.${form}`)
    }
    assert.equal(countedKey(base, 1, 'en'), `${base}.one`)
    for (const n of [0, 2, 5]) assert.equal(countedKey(base, n, 'en'), `${base}.other`)
    // Chinese has one grammatical form, but exactly one thing is said as 它 (the singular wording), more as 它们.
    assert.equal(countedKey(base, 1, 'zh-CN'), `${base}.one`)
    for (const n of [0, 2]) assert.equal(countedKey(base, n, 'zh-CN'), `${base}.other`)
  }
  assert.equal(fill(en(countedKey('res.keptOther', 1, 'en')), { n: 1 }), '1 other file')
  assert.equal(fill(en(countedKey('res.keptOther', 2, 'en')), { n: 2 }), '2 other files')
  assert.equal(fill(en(countedKey('res.files', 1, 'en')), { n: 1 }), '1 file placed in this OS Optics')
})

test('the undo panel names one other file in the singular, in English and Chinese', () => {
  const kept = [{ path: 'dsh/storages/workspace.json', aside: 'r/dsh/storages/workspace.json' }, { path: 'workspace/notes.md', aside: 'r/workspace/notes.md' }]
  const english = keptChangedText(en, kept, 'en')!
  assert.match(english, /the workspace list/)
  assert.match(english, /\b1 other file\b/)
  assert.doesNotMatch(english, /1 other files/)
  assert.match(keptChangedText(zh, kept, 'zh-CN')!, /其他 1 个文件/)
})

test('a Live design kept because it was continued is said in words, apart from the other files', () => {
  const kept = [
    { path: 'dsh/storages/workspace.json', aside: 'r/dsh/storages/workspace.json' },
    { path: LIVE },
  ]
  assert.equal(keptLiveDesign({ path: LIVE }), 'older-live')
  assert.equal(keptLiveDesign({ path: `${LIVE}/case.json` }), undefined, 'a file inside a design is a file')
  assert.equal(keptLiveDesign({ path: LIVE, aside: 'r/x' }), undefined, 'a replaced folder is not the kept design')
  const english = keptLiveText(en, kept, 'en')!
  assert.match(english, /“older-live”/)
  assert.match(english, /kept because you continued it/)
  const chinese = keptLiveText(zh, kept, 'zh-CN')!
  assert.match(chinese, /“older-live”/)
  assert.match(chinese, /继续使用了它/)
  // The design is not also counted as "other files".
  assert.equal(keptChangedText(en, kept, 'en'), 'the workspace list')
  // Two designs: the plural sentence.
  assert.match(keptLiveText(en, [{ path: LIVE }, { path: 'workspace/.os-optics/live/designs/relay' }], 'en')!, /designs “older-live”, “relay” stay .* continued them/)
  // Only Live designs kept: no file list at all.
  assert.equal(keptChangedText(en, [{ path: LIVE }], 'en'), undefined)
  assert.equal(keptLiveText(en, [{ path: 'workspace/notes.md' }], 'en'), undefined)
})
