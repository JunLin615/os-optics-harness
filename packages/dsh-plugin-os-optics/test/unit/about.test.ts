import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { aboutView, type AboutInput, type AboutView } from '../../src/client/about.ts'
import { en, zh, type WorkbenchDict } from '../../src/client/locales.ts'
import { parseProductInfo } from '../../src/product-contract.ts'
import type { ProductState } from '../../src/client/product-client.ts'

const tEn = (key: keyof WorkbenchDict): string => en[key]
const tZh = (key: keyof WorkbenchDict): string => zh[key]

/** The runtime version the plugin is pinned to (`engines.dsh`): it must not appear anywhere in About. */
const PINNED_RUNTIME = (JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { engines: { dsh: string } }).engines.dsh
/** The runtime's product line in any form: its name, an attribution, a "Runtime" label. */
const RUNTIME_LINE = /DeepSeek|Harness|\bDSH\b|Built on|Runtime|基于|构建|运行时/i

function ready(version: string | null): ProductState {
  // An earlier Host also answered `runtime`; the client ignores it.
  const info = parseProductInfo({
    schema: 'os-optics.product', v: 1, name: 'OS Optics', version, runtime: { name: 'DeepSeek Harness', version: PINNED_RUNTIME }, defaultWorkspace: null,
  })
  assert.ok(info !== undefined)
  assert.ok(!('runtime' in info), 'the product identity carries no runtime')
  return { state: 'ready', info }
}

/** Every label and value the panel renders from `aboutView`, collapsed (main) and expanded (main + technical). */
function shownText(view: AboutView, t: (key: keyof WorkbenchDict) => string, expanded: boolean): string {
  const facts = expanded ? [...view.main, ...view.technical] : view.main
  return [t('product.name'), t('product.workbench'), ...facts.flatMap(f => [t(f.label), f.value]),
    ...(view.viewerNote === undefined ? [] : [t(view.viewerNote)]), t('about.copyHint'), t('about.copy'), t('about.close'),
    t('about.details')].join('\n')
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
  assert.deepEqual(view.technical.map(f => f.key), ['plugin-version', 'kit-version', 'viewer-instance'])
  // The product version is the Host's, pre-release suffix included, exactly.
  assert.equal(value(view.main, 'product-version'), '1.1.0-rc.1')
  assert.equal(value(view.main, 'viewer-status'), en['viewer.state.connected'])
  assert.equal(view.viewerNote, undefined)
  assert.equal(value(view.technical, 'plugin-version'), '0.3.0')
  assert.equal(value(view.technical, 'kit-version'), '0.9.0+git.abc1234')
  assert.equal(value(view.technical, 'viewer-instance'), '0123456789abcdef0123456789abcdef')
})

test('About names OS Optics only: no runtime name, attribution or runtime version, collapsed or expanded, en and zh', () => {
  assert.match(PINNED_RUNTIME, /^\d+\.\d+\.\d+/)
  for (const [t, dict] of [[tEn, en], [tZh, zh]] as const) {
    for (const product of [ready('1.1.0-rc.1'), ready(null), { state: 'loading' } as const, { state: 'unavailable' } as const, undefined]) {
      for (const viewerState of ['connected', 'refused', 'no-endpoint'] as const) {
        const view = aboutView({ ...BASE, product, viewerState, refusal: viewerState === 'refused' ? 'not-loopback' : undefined }, t)
        for (const expanded of [false, true]) {
          const text = shownText(view, t, expanded)
          assert.doesNotMatch(text, RUNTIME_LINE, `${dict['about.details']} expanded=${expanded}: ${text}`)
          assert.ok(!text.includes(PINNED_RUNTIME), `no runtime version ${PINNED_RUNTIME}: ${text}`)
        }
      }
    }
    // What stays: the OS Optics version with its pre-release suffix, the plugin and Kit versions and the Viewer instance.
    const expanded = shownText(aboutView(BASE, t), t, true)
    for (const fact of ['1.1.0-rc.1', '0.3.0', '0.9.0+git.abc1234', '0123456789abcdef0123456789abcdef',
      dict['about.productVersion'], dict['about.pluginVersion'], dict['about.kitVersion'], dict['about.viewerInstance']]) {
      assert.ok(expanded.includes(fact), fact)
    }
  }
  assert.ok(!('about.runtimeVersion' in en) && !('about.runtimeVersion' in zh), 'no runtime label in the dictionaries')
})

test('a version the product does not know is never made up', () => {
  // Not started by the OS Optics launcher: a development build.
  assert.equal(value(aboutView({ ...BASE, product: ready(null) }, tEn).main, 'product-version'), en['about.developmentBuild'])
  // Still loading, unreadable, or no brand wired: not known.
  for (const product of [{ state: 'loading' }, { state: 'unavailable' }, undefined] as const) {
    const view = aboutView({ ...BASE, product }, tEn)
    assert.equal(value(view.main, 'product-version'), en['about.unknown'])
  }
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
