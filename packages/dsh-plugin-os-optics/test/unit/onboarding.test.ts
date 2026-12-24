import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  DRAFT_KINDS, modelCardState, INITIAL_START, PI_AI_CARD_KEY, draftText, failureKeys, holdsDraft, requestConnectionTest, routeViewOf, startVisible, undoModelLine, usableSelection, withRoute,
  type RouteView, type UndoModelRecord,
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

test('a chat box holds a draft also after the user filled it in, and not when a part is missing', () => {
  const draft = draftText('new', k => en[k])
  assert.ok(holdsDraft(draft, draft))
  assert.ok(holdsDraft(`My notes.\n\n${draft.replace('Goal: ', 'Goal: a 50 mm relay').replaceAll('\n', '\n\n')}\nThanks`, draft))
  assert.equal(holdsDraft('', draft), false)
  assert.equal(holdsDraft(draftText('analyze', k => en[k]), draft), false)
  assert.equal(holdsDraft(draft.split('\n').slice(0, 2).join('\n'), draft), false)
  assert.equal(holdsDraft(draftText('project', k => en[k], { path: '/a' }), draftText('project', k => en[k], { path: '/b' })), false)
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

test('M1: a default nobody chose that cannot serve asks for a choice; a chosen one that cannot serve stays a warning', () => {
  const catalog = { default: { provider: 'deepseek-official', model: 'deepseek-flash' }, routableProviders: ['lan'], groups: [{ id: 'lan', models: [{ id: 'm1' }] }] }
  const route = routeViewOf(catalog)
  assert.equal(route.state, 'unusable')
  assert.equal(modelCardState(route, false), 'choose')
  assert.equal(modelCardState(route, true), 'unusable')
  assert.equal(modelCardState(route, undefined), 'unusable', 'until the Host says, the route decides')
  const ready = routeViewOf({ ...catalog, default: { provider: 'lan', model: 'm1' } })
  assert.equal(modelCardState(ready, false), 'ready')
  assert.equal(modelCardState(routeViewOf({}), false), 'none')
  // The Host's answer survives route updates.
  const known = { ...INITIAL_START, defaultChosen: false }
  assert.equal(withRoute(known, route).defaultChosen, false)
})

test('a conversation\'s own model counts only while a route can serve it now', () => {
  const groups = [{ id: 'mine', name: 'Mine', models: [{ id: 'm', name: 'M' }] }]
  assert.deepEqual(usableSelection({ lastUsed: null, next: { provider: 'mine', model: 'm', reasoningEffort: 'high' } }, groups), { provider: 'mine', model: 'm' })
  assert.equal(usableSelection({ next: { provider: 'gone', model: 'm' } }, groups), undefined, 'its route was removed')
  assert.equal(usableSelection({ next: { provider: 'mine', model: 'other' } }, groups), undefined)
  assert.equal(usableSelection({ lastUsed: { provider: 'mine', model: 'm' }, next: null }, groups), undefined)
  assert.equal(usableSelection(undefined, groups), undefined)
})

test('the undo result\'s model line follows the live default and only borrows the launcher\'s words while they hold', () => {
  const older = { provider: 'lab', model: 'lab-m' }
  const mine = { provider: 'mine', model: 'mine-m' }
  const brought = (p: string): boolean => p === older.provider
  const routeOf = (ref: { provider: string; model: string }, works: boolean): RouteView => works
    ? { state: 'ready', provider: ref.provider, model: ref.model, routable: [ref.provider, 'other'] }
    : { state: 'unusable', provider: ref.provider, model: ref.model, routable: ['other'] }
  const other = { provider: 'other', model: 'o' }
  const unusable: UndoModelRecord = { unusable: { route: older.provider, model: older.model }, brought }
  const cleared: UndoModelRecord = { restored: null, brought }
  const restored: UndoModelRecord = { restored: mine, brought }
  const kindOf = (r: UndoModelRecord, route: RouteView, chosen: boolean | undefined): string | undefined => undoModelLine(r, route, chosen)?.kind

  // The undo left a default it made unusable, and it is still the default: the undo's warning.
  assert.deepEqual(undoModelLine(unusable, routeOf(older, false), true), { kind: 'undo-unusable', provider: older.provider, model: older.model })
  // The user then picked a working model: nothing stale beside the card.
  assert.equal(kindOf(unusable, routeOf(other, true), true), undefined)
  // ... or picked another one that does not work either: said as the card says it, not as the undo's doing.
  assert.deepEqual(undoModelLine(unusable, routeOf(mine, false), true), { kind: 'unusable', provider: mine.provider, model: mine.model, byUndo: false })
  // The undo cleared the default; the app's own default, never chosen, cannot run: the card's "choose" (M1), not an error.
  const appOwn = { provider: 'app', model: 'app-m' }
  assert.equal(modelCardState(routeOf(appOwn, false), false), 'choose')
  assert.equal(kindOf(cleared, routeOf(appOwn, false), false), 'choose')
  // ... it works: "the app's own default again".
  assert.equal(kindOf(cleared, routeOf(appOwn, true), false), 'cleared')
  // ... the user chose a model since: no "app's own default again".
  assert.equal(kindOf(cleared, routeOf(other, true), true), undefined)
  // The undo put the earlier default back and it is still the default and works: "restored", with that model.
  assert.deepEqual(undoModelLine(restored, routeOf(mine, true), true), { kind: 'restored', ...mine })
  // ... the user changed it since: nothing.
  assert.equal(kindOf(restored, routeOf(other, true), true), undefined)
  // ... it is the default but cannot run now: the setup's words, not "restored".
  assert.equal(kindOf(restored, routeOf(mine, false), true), 'unusable')
  // A chosen default the import brought that cannot run, without a launcher code: still named as the undo's doing.
  assert.deepEqual(undoModelLine({ brought }, routeOf(older, false), true), { kind: 'unusable', provider: older.provider, model: older.model, byUndo: true })
  // No route at all.
  assert.equal(kindOf(cleared, { state: 'none', provider: undefined, model: undefined }, false), 'none')
  // Nothing said while the live state is loading; when it cannot be read, only the launcher's warning.
  assert.equal(kindOf(unusable, { state: 'loading' }, undefined), undefined)
  assert.equal(kindOf(unusable, { state: 'error', message: 'x' }, undefined), 'undo-unusable')
  assert.equal(kindOf(restored, { state: 'error', message: 'x' }, undefined), undefined)
  // Each line agrees with the model card: a warning never sits beside a working default, and a "works" line never
  // beside a default that cannot run.
  const routes = [routeOf(older, false), routeOf(older, true), routeOf(mine, false), routeOf(mine, true), routeOf(other, true), routeOf(appOwn, false)]
  for (const record of [unusable, cleared, restored, { brought }]) {
    for (const route of routes) {
      for (const chosen of [true, false, undefined]) {
        const kind = kindOf(record, route, chosen)
        if (route.state === 'ready') assert.ok(kind === undefined || kind === 'restored' || kind === 'cleared', `${kind} beside a working default`)
        else assert.ok(kind !== 'restored' && kind !== 'cleared', `${kind} beside a default that cannot run`)
        if (kind === 'choose') assert.equal(modelCardState(route, chosen), 'choose')
      }
    }
  }
})
