import { test } from 'node:test'
import assert from 'node:assert/strict'
import { choiceKey, failureKeys, initialChoice, modelGroupsOf, parseChoice, routeViewOf } from '../../src/client/onboarding.ts'
import { PLAIN_TEST_HINT, fill, startEn, startZh } from '../../src/client/start-locales.ts'
import { en, zh } from '../../src/client/locales.ts'
import { FAILURE_CLASSES } from '../../src/connection-check.ts'
import { PREFLIGHT_CODES } from '../../src/import-contract.ts'

test('the model picker lists the catalog\'s routes with their models, by name where the catalog has one', () => {
  const groups = modelGroupsOf({
    groups: [
      { id: 'lan', name: 'Lab server', models: [{ id: 'm1', name: 'Model one' }, { id: 'm2' }] } as never,
      { id: 'empty', models: [] },
      { id: '', models: [{ id: 'x' }] },
      { id: 'cloud', models: [{ id: '' }, { id: 'c1' }] },
    ],
  })
  assert.deepEqual(groups, [
    { id: 'lan', name: 'Lab server', models: [{ id: 'm1', name: 'Model one' }, { id: 'm2', name: 'm2' }] },
    { id: 'cloud', name: 'cloud', models: [{ id: 'c1', name: 'c1' }] },
  ])
  // A choice round-trips, also with separators that are legal in provider or model ids.
  for (const [p, m] of [['lan', 'm1'], ['a/b', 'c:d/e'], ['x', 'y\u0001z']] as const) assert.deepEqual(parseChoice(choiceKey(p, m)), { provider: p, model: m })
  assert.equal(parseChoice('no-separator'), undefined)
  assert.equal(parseChoice(choiceKey('', 'm')), undefined)
  assert.equal(parseChoice(choiceKey('p', '')), undefined)
})

test('the picker starts on the current default when it is listed, else on the first listed model', () => {
  const catalog = { default: { provider: 'cloud', model: 'c1' }, routableProviders: ['lan', 'cloud'], groups: [{ id: 'lan', models: [{ id: 'm1' }] }, { id: 'cloud', models: [{ id: 'c1' }] }] }
  const groups = modelGroupsOf(catalog)
  assert.equal(initialChoice(groups, routeViewOf(catalog)), choiceKey('cloud', 'c1'))
  const unlisted = { ...catalog, default: { provider: 'deepseek-official', model: 'deepseek-flash' } }
  assert.equal(initialChoice(groups, routeViewOf(unlisted)), choiceKey('lan', 'm1'))
  assert.equal(initialChoice([], routeViewOf({})), undefined)
})

test('the Start view strings exist in en and zh-CN with the same keys and placeholders, and add to the workbench strings', () => {
  assert.deepEqual(Object.keys(startZh).sort(), Object.keys(startEn).sort())
  const vars = (s: string) => [...s.matchAll(/\{([a-zA-Z]+)\}/g)].map(m => m[1]).sort()
  for (const key of Object.keys(startEn) as (keyof typeof startEn)[]) {
    assert.ok(startEn[key].trim() !== '' && startZh[key].trim() !== '', key)
    assert.deepEqual(vars(startZh[key]), vars(startEn[key]), `placeholders of ${key}`)
  }
  // Registered beside the workbench strings in one namespace: none replaces a workbench string.
  for (const key of Object.keys(startEn)) assert.ok(!Object.hasOwn(en, key), `${key} is also a workbench key`)
  // Every preflight code reads as a sentence, not the code.
  for (const code of PREFLIGHT_CODES) {
    for (const dict of [startEn, startZh] as Record<string, string>[]) {
      const text = dict[`imp.err.${code}`]
      assert.ok(text !== undefined && !text.includes(code), `imp.err.${code}`)
    }
  }
})

test('the first screen names no environment variable', () => {
  // An environment-variable name: upper case words joined by underscores (HTTPS_PROXY, NODE_EXTRA_CA_CERTS, *_API_KEY).
  const envName = /\b[A-Z][A-Z0-9]*_[A-Z0-9_]+\b/
  for (const dict of [startEn, startZh] as Record<string, string>[]) {
    for (const [key, text] of Object.entries(dict)) assert.ok(!envName.test(text), `${key}: ${text}`)
  }
  // The hint a failed Test connection shows first, for every failure class, in both languages.
  for (const failure of FAILURE_CLASSES) {
    const plain = PLAIN_TEST_HINT[failure]
    for (const [workbench, start] of [[en, startEn], [zh, startZh]] as const) {
      const shown = plain === undefined ? workbench[failureKeys(failure).hint] : start[plain]
      assert.ok(shown !== undefined && !envName.test(shown), `${failure}: ${shown}`)
    }
  }
})

test('fill puts values into placeholders and leaves unknown ones visible', () => {
  assert.equal(fill('{n} of {total}', { n: 2, total: 5 }), '2 of 5')
  assert.equal(fill('{missing} here', {}), '{missing} here')
  assert.equal(fill('{toString}', {}), '{toString}', 'inherited members are not values')
})
