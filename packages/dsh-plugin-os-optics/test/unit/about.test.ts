import { test } from 'node:test'
import assert from 'node:assert/strict'
import { aboutView, type AboutInput } from '../../src/client/about.ts'
import { en, zh, type WorkbenchDict } from '../../src/client/locales.ts'
import { RUNTIME_NAME, parseProductInfo } from '../../src/product-contract.ts'
import type { ProductState } from '../../src/client/product-client.ts'

const tEn = (key: keyof WorkbenchDict): string => en[key]
const tZh = (key: keyof WorkbenchDict): string => zh[key]

function ready(version: string | null, runtime: string | null = '0.3.0-rc.2'): ProductState {
  const info = parseProductInfo({
    schema: 'os-optics.product', v: 1, name: 'OS Optics', version, runtime: { name: RUNTIME_NAME, version: runtime }, defaultWorkspace: null,
  })
  assert.ok(info !== undefined)
  return { state: 'ready', info }
}

const BASE: AboutInput = {
  product: ready('1.1.0-rc.1'),
  pluginVersion: '0.3.0',
  viewerState: 'connected',
  refusal: undefined,
  viewerInstance: '0123456789abcdef0123456789abcdef',
  kitVersion: '0.9.0+git.abc1234',
}

const value = (facts: readonly { key: string; value: string }[], key: string): string | undefined => facts.find(f => f.key === key)?.value

test('About shows the product version and the Viewer status by default; the rest is technical detail', () => {
  const view = aboutView(BASE, tEn)
  assert.deepEqual(view.main.map(f => f.key), ['product-version', 'viewer-status'])
  assert.deepEqual(view.technical.map(f => f.key), ['runtime-version', 'plugin-version', 'kit-version', 'viewer-instance'])
  // The product version is the Host's, pre-release suffix included, exactly.
  assert.equal(value(view.main, 'product-version'), '1.1.0-rc.1')
  assert.equal(value(view.main, 'viewer-status'), en['viewer.state.connected'])
  assert.equal(view.viewerNote, undefined)
  // The runtime is attributed truthfully, with its version, in the details only.
  assert.equal(value(view.technical, 'runtime-version'), `${RUNTIME_NAME} 0.3.0-rc.2`)
  assert.equal(value(view.technical, 'plugin-version'), '0.3.0')
  assert.equal(value(view.technical, 'kit-version'), '0.9.0+git.abc1234')
  assert.equal(value(view.technical, 'viewer-instance'), '0123456789abcdef0123456789abcdef')
  for (const fact of view.main) assert.doesNotMatch(fact.value, /DeepSeek|Harness/, 'the default view does not promote the runtime')
})

test('a version the product does not know is never made up', () => {
  // Not started by the OS Optics launcher: a development build.
  assert.equal(value(aboutView({ ...BASE, product: ready(null) }, tEn).main, 'product-version'), en['about.developmentBuild'])
  // Still loading, unreadable, or no brand wired: not known.
  for (const product of [{ state: 'loading' }, { state: 'unavailable' }, undefined] as const) {
    const view = aboutView({ ...BASE, product }, tEn)
    assert.equal(value(view.main, 'product-version'), en['about.unknown'])
    assert.equal(value(view.technical, 'runtime-version'), `${RUNTIME_NAME} (${en['about.unknown']})`)
  }
  // A runtime version the Host could not read: the name stays, the version is not known.
  assert.equal(value(aboutView({ ...BASE, product: ready('1.1.0', null) }, tEn).technical, 'runtime-version'), `${RUNTIME_NAME} (${en['about.unknown']})`)
  const none = aboutView({ ...BASE, viewerState: 'no-endpoint', viewerInstance: undefined, kitVersion: undefined }, tEn)
  assert.equal(value(none.main, 'viewer-status'), en['viewer.state.no-endpoint'])
  assert.equal(value(none.technical, 'kit-version'), en['about.unknown'])
  assert.equal(value(none.technical, 'viewer-instance'), en['about.unknown'])
})

test('a refused Viewer says why, in the user\'s language', () => {
  const view = aboutView({ ...BASE, viewerState: 'refused', refusal: 'not-loopback' }, tZh)
  assert.equal(value(view.main, 'viewer-status'), zh['viewer.state.refused'])
  assert.equal(view.viewerNote, 'refusal.not-loopback')
  assert.equal(aboutView({ ...BASE, viewerState: 'refused', refusal: 'something-new' }, tZh).viewerNote, 'viewer.refused')
  assert.equal(aboutView({ ...BASE, viewerState: 'connecting' }, tZh).viewerNote, undefined)
})

test('every About label exists in English and Chinese', () => {
  const view = aboutView({ ...BASE, viewerState: 'refused', refusal: 'auth-failed' }, tEn)
  for (const key of [...view.main, ...view.technical].map(f => f.label).concat(['about.details', 'about.copy', 'about.close', 'about.copyHint', 'product.name', 'product.workbench'])) {
    assert.ok(en[key].trim() !== '' && zh[key].trim() !== '', key)
  }
  assert.notEqual(en['about.details'], zh['about.details'])
})
