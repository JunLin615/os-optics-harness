import { test } from 'node:test'
import assert from 'node:assert/strict'
import { SHORT_HEADROOM_TOKENS, shortHeadroom } from '../../src/model-context.ts'

test('a short context gets room of its own, a long one keeps the runtime\'s rule', () => {
  const rule = { thresholdRatio: 0.8, headroomTokens: 65_536 }
  const cases: [window: number, answer: number, headroom: number | undefined][] = [
    [32_768, 8192, SHORT_HEADROOM_TOKENS],
    [32_768, 0, SHORT_HEADROOM_TOKENS],
    [65_536, 8192, SHORT_HEADROOM_TOKENS],
    [131_072, 8192, SHORT_HEADROOM_TOKENS],
    // The answer alone takes so much that a conversation would be shortened at every step.
    [32_768, 16_384, undefined],
    [200_000, 32_000, undefined],
    [1_000_000, 128_000, undefined],
  ]
  for (const [window, answer, headroom] of cases) assert.equal(shortHeadroom(window, answer, rule), headroom, `${window} ${answer}`)
  assert.equal(shortHeadroom(32_768, 8192, { ...rule, headroomTokens: 1024 }), undefined, 'a composition that already fits')
})
