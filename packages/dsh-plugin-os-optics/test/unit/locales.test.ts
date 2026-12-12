import { test } from 'node:test'
import assert from 'node:assert/strict'
import { REFUSAL_TEXT, en, refusalTextKey, zh } from '../../src/client/locales.ts'

test('en and zh carry the same keys, none of them empty', () => {
  assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort())
  for (const [key, text] of [...Object.entries(en), ...Object.entries(zh)]) assert.ok(text.trim() !== '', key)
})

test('every refusal code maps to a plain sentence in en and zh, not to the raw code', () => {
  const codes = Object.keys(REFUSAL_TEXT)
  assert.equal(codes.length, 25)
  for (const code of codes) {
    const key = refusalTextKey(code)
    assert.equal(key, `refusal.${code}`)
    for (const dict of [en, zh]) {
      const sentence = dict[key]
      assert.ok(sentence.length > 10, `${code}: ${sentence}`)
      assert.ok(!new RegExp(`\\b${code}\\b`).test(sentence), `${code} is shown separately, not in the sentence`)
    }
  }
  assert.equal(en[refusalTextKey('unsupported-host')], 'The Viewer must use the address 127.0.0.1; localhost and [::1] are not embedded.')
  assert.equal(zh[refusalTextKey('auth-failed')], '查看器无法证明它就是此工作区启动的查看器。')
})

test('an unknown or missing refusal code falls back to the generic sentence', () => {
  assert.equal(refusalTextKey('something-new'), 'viewer.refused')
  assert.equal(refusalTextKey(undefined), 'viewer.refused')
  assert.equal(refusalTextKey('toString'), 'viewer.refused', 'inherited object members are not codes')
})
