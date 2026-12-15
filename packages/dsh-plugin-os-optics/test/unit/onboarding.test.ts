import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  DRAFT_KINDS, INITIAL_START, PI_AI_CARD_KEY, draftText, failureKeys, requestConnectionTest, routeViewOf, startVisible, withRoute,
  type RouteView,
} from '../../src/client/onboarding.ts'
import { CONNECTION_TEST_ROUTE, CONNECTION_TEST_SCHEMA, FAILURE_CLASSES } from '../../src/connection-check.ts'
import { en, zh, type WorkbenchDict } from '../../src/client/locales.ts'

const ready: RouteView = { state: 'ready', provider: 'p', model: 'm', routable: ['p'] }
const none: RouteView = { state: 'none', provider: 'p', model: 'm' }

test('ready means the default selection is routable, as the composer\'s model selector decides', () => {
  const groups = [{ id: 'p', models: [{ id: 'm' }] }]
  assert.equal(routeViewOf({ default: { provider: 'p', model: 'm' }, routableProviders: [], groups: [] }).state, 'none')
  assert.deepEqual(routeViewOf({ default: { provider: 'p', model: 'm' }, routableProviders: ['p'], groups }), ready)
  assert.equal(routeViewOf({}).state, 'none')
  // The shipped default without a key next to a working custom route: new Sessions would still fail.
  assert.deepEqual(
    routeViewOf({ default: { provider: 'deepseek-official', model: 'deepseek-flash' }, routableProviders: ['probe-ok'], groups: [{ id: 'probe-ok', models: [{ id: 'x' }] }] }),
    { state: 'unusable', provider: 'deepseek-official', model: 'deepseek-flash', routable: ['probe-ok'] },
  )
  // The default provider routes, but does not list the default model.
  assert.equal(routeViewOf({ default: { provider: 'p', model: 'gone' }, routableProviders: ['p'], groups }).state, 'unusable')
  // No default at all, while a route works.
  assert.equal(routeViewOf({ routableProviders: ['p'], groups }).state, 'unusable')
  // A catalog without groups cannot prove the default model.
  assert.equal(routeViewOf({ default: { provider: 'p', model: 'm' }, routableProviders: ['p'] }).state, 'unusable')
})

test('an unusable default shows the Start view like a missing route', () => {
  const unusable: RouteView = { state: 'unusable', provider: 'd', model: 'm', routable: ['p'] }
  const shown = withRoute(INITIAL_START, unusable)
  assert.equal(startVisible(shown), true)
  assert.equal(startVisible(withRoute(withRoute(INITIAL_START, none), unusable)), true)
  // Fixed while open: it stays for the user.
  assert.equal(startVisible(withRoute(shown, ready)), true)
  // Fixed before the view showed: it does not pop up.
  assert.equal(startVisible(withRoute(INITIAL_START, ready)), false)
  assert.equal(startVisible(withRoute({ ...shown, open: false }, unusable)), false)
})

test('the texts for an unusable default and the Viewer entry exist in en and zh', () => {
  for (const key of ['model.unusable', 'model.working', 'model.unusableHint', 'setup.makeDefault', 'begin.viewer', 'begin.viewerHint'] as const) {
    for (const dict of [en, zh] as WorkbenchDict[]) assert.ok(dict[key].trim() !== '', key)
  }
  // The Viewer entry does not claim an example.
  assert.doesNotMatch(en['begin.viewer'] + en['begin.viewerHint'], /finished example/i)
})

test('the Start view shows itself only for a missing route, and the user decides after that', () => {
  assert.equal(startVisible(INITIAL_START), false, 'not while the catalog loads')
  assert.equal(startVisible(withRoute(INITIAL_START, ready)), false)
  assert.equal(startVisible(withRoute(INITIAL_START, { state: 'error', message: 'x' })), false, 'an unreadable catalog does not pop it up')
  const shown = withRoute(INITIAL_START, none)
  assert.equal(startVisible(shown), true)
  // A key saved meanwhile: the view the user is working in stays.
  assert.equal(startVisible(withRoute(shown, ready)), true)
  // Closed by the user: it stays closed, even without a route.
  assert.equal(startVisible(withRoute({ ...shown, open: false }, none)), false)
  // Opened by the user with a working route.
  assert.equal(startVisible({ ...withRoute(INITIAL_START, ready), open: true }), true)
})

test('every failure class has a short message and a hint in en and zh', () => {
  for (const failure of FAILURE_CLASSES) {
    const { title, hint } = failureKeys(failure)
    for (const dict of [en, zh] as WorkbenchDict[]) {
      assert.ok(Object.hasOwn(dict, title) && dict[title].trim() !== '', `${failure} title`)
      assert.ok(Object.hasOwn(dict, hint) && dict[hint].trim() !== '', `${failure} hint`)
      assert.notEqual(dict[title], dict[hint])
    }
  }
})

test('drafts exist in both languages and the project draft names the picked folder', () => {
  for (const kind of DRAFT_KINDS) {
    for (const dict of [en, zh]) {
      const text = draftText(kind, k => dict[k])
      assert.ok(text.trim().length > 20, `${kind}`)
      assert.ok(!text.includes('{path}'))
    }
  }
  const folder = '/work/lens-project'
  assert.ok(draftText('project', k => en[k], { path: folder }).includes(folder))
  assert.ok(draftText('project', k => zh[k]).includes(zh['draft.pathPlaceholder']))
})

test('Test connection posts the route only, never a key, and accepts only a result', async () => {
  const sent: { url: string; init: RequestInit }[] = []
  const body = { schema: CONNECTION_TEST_SCHEMA, v: 1, ok: true, steps: [], ms: 3 }
  const fetcher = (async (url: string, init: RequestInit) => {
    sent.push({ url, init })
    return Response.json(body)
  }) as unknown as typeof fetch
  const outcome = await requestConnectionTest(fetcher, { provider: 'p' })
  assert.deepEqual(outcome, { state: 'done', result: body })
  assert.equal(sent[0]?.url, CONNECTION_TEST_ROUTE)
  assert.deepEqual(JSON.parse(String(sent[0]?.init.body)), { provider: 'p' })
  const answer = (response: Response | Error) => (async () => { if (response instanceof Error) throw response; return response }) as unknown as typeof fetch
  assert.deepEqual(await requestConnectionTest(answer(new Response('nope', { status: 404 })), {}), { state: 'unavailable', status: 404 })
  assert.deepEqual(await requestConnectionTest(answer(Response.json({ hello: 1 })), {}), { state: 'unavailable', status: 200 })
  assert.deepEqual(await requestConnectionTest(answer(new Error('offline')), {}), { state: 'unavailable', status: undefined })
})

test('the provider-card key is the Models page pi-ai adapter namespace', () => {
  const store = readFileSync(join(import.meta.dirname, '../../node_modules/@deepseek-ai/dsh-client-ui-settings-models/lib/types/client/store.d.ts'), 'utf8')
  assert.equal(/PI_AI_ADAPTER_NS = "([^"]+)"/.exec(store)?.[1], PI_AI_CARD_KEY)
})
