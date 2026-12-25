/**
 * The workbench side of round 8: the header's design binding state (`src/client/design-binding.ts`), the Viewer's
 * design-scoped select through the pool (`viewer-pool.ts`), the team activity and the durable stop time from the
 * design-stop status answer (`design-stop.ts`), and the activity line's words. Fakes only: no runtime, no Host.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, createHmac } from 'node:crypto'
import { DESIGN_BINDING_ROUTE } from '../../src/design-binding-contract.ts'
import { DESIGN_STOP_ROUTE } from '../../src/design-stop-contract.ts'
import {
  bindDesignBinding, boundDesignOf, boundSolutionOf, CHOICE_OFFERED, HIDDEN, otherDesigns, parseBindingReply, teamActivityText, viewerScopeOf, type DesignBindingView,
} from '../../src/client/design-binding.ts'
import { bindDesignStop, designActivity, designStopView, HIDDEN as STOP_HIDDEN, type DesignActivity, type DesignStopView } from '../../src/client/design-stop.ts'
import { bindingErrorKey, designBindingEn, designBindingZh } from '../../src/client/design-binding-locales.ts'
import { DESIGN_BINDING_CSS } from '../../src/client/design-binding-styles.ts'
import { en, zh } from '../../src/client/locales.ts'
import { cell } from '../../src/client/observable.ts'
import { ViewerPool } from '../../src/client/viewer-pool.ts'

const tick = (): Promise<void> => new Promise(r => { setImmediate(r) })
const settle = async (): Promise<void> => { for (let i = 0; i < 6; i++) await tick() }

const D1 = 'd-0123456789ab'
const D2 = 'd-ba9876543210'
const summary = (id: string, title: string, status = 'idle', spec = '') => ({ id, title, spec, status, updated_at: '2026-12-17T10:00:00Z', source: null })
const bindingOf = (design: string, variant?: string) => ({ workspace: '/w', design, origin: 'user', bound_at: '2026-12-17T10:00:00Z', ...(variant === undefined ? {} : { variant }) })
const answer = (kind: string, root: string, extra: Record<string, unknown> = {}) => ({ schema: 'os-optics.design-binding', v: 1, kind, rootSessionId: root, ...extra })
const refusal = (code: string) => ({ schema: 'os-optics.design-binding', v: 1, error: { code, message: code } })

/** A fake Host route: `reply(request)` answers each POST; every request is recorded. */
function route(reply: (request: any) => { status?: number; body: unknown } | Promise<{ status?: number; body: unknown }>) {
  const requests: any[] = []
  const fetcher = (async (input: unknown, init?: { body?: string }) => {
    assert.equal(input, DESIGN_BINDING_ROUTE)
    const request = JSON.parse(init?.body ?? '{}')
    requests.push(request)
    const { status = 200, body } = await reply(request)
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
  return { fetcher, requests }
}

/** Every bench is disposed after the test, also when an assertion failed (its re-read timer would keep the run alive). */
const benches: { dispose(): void }[] = []
test.afterEach(() => { for (const b of benches.splice(0)) b.dispose() })

function bench(fetcher: typeof fetch, root = 'S1') {
  const rootCell = cell<string | undefined>(root)
  const activity = cell({ key: `${root}|`, running: false })
  const view = cell<DesignBindingView>(HIDDEN)
  const bound = bindDesignBinding({ fetcher, root: rootCell, activity, refreshMs: 1_000_000 }, view)
  benches.push(bound)
  return { root: rootCell, activity, view, bound, ready: () => view.getSnapshot() as Extract<DesignBindingView, { state: 'ready' }> }
}

test('replies: answers and refusals are checked; ids and paths stay data, never shown text', () => {
  const ok = parseBindingReply(answer('status', 'S1', { binding: bindingOf(D1, 'wide-field'), design: summary(D1, '50 mm portrait lens') }))
  assert.equal(ok?.kind, 'answer')
  assert.deepEqual(ok?.kind === 'answer' ? [ok.binding?.design, ok.binding?.variant, ok.design?.title] : [], [D1, 'wide-field', '50 mm portrait lens'])
  const unbound = parseBindingReply(answer('status', 'S1'))
  assert.deepEqual(unbound?.kind === 'answer' ? [unbound.binding, unbound.design] : 'x', [undefined, undefined])
  assert.deepEqual(parseBindingReply(refusal('DESIGN_BUSY')), { kind: 'error', code: 'DESIGN_BUSY', candidates: [] })
  // A binding outside the id grammar is not a binding; another schema is not this route's answer.
  assert.equal(parseBindingReply(answer('status', 'S1', { binding: bindingOf('../../etc') })), undefined)
  assert.equal(parseBindingReply({ ...answer('status', 'S1'), schema: 'other' }), undefined)
  assert.equal(parseBindingReply(answer('delete', 'S1')), undefined)
  // `list` rows: historical and the bound design are not offered by "Continue another design".
  const list = parseBindingReply(answer('list', 'S1', { designs: [summary(D1, 'A'), summary(D2, 'B', 'active'), summary('legacy', 'History', 'historical'), { id: 7 }] }))
  assert.equal(list?.kind === 'answer' ? list.designs?.length : 0, 3)
  assert.deepEqual(otherDesigns(list?.kind === 'answer' ? list.designs : [], D1).map(d => d.title), ['B'])
})

test('status: a bound conversation shows its design; an unbound one shows the quiet control; no route shows nothing', async () => {
  const bound = bench(route(() => ({ body: answer('status', 'S1', { binding: bindingOf(D1), design: summary(D1, 'Doublet') }) })).fetcher)
  await settle()
  assert.equal(bound.ready().design?.title, 'Doublet')
  assert.equal(boundDesignOf(bound.view.getSnapshot()), D1)
  assert.equal(viewerScopeOf(bound.view.getSnapshot()), undefined)
  bound.bound.dispose()

  const unbound = bench(route(() => ({ body: answer('status', 'S1') })).fetcher)
  await settle()
  assert.equal(unbound.view.getSnapshot().state, 'ready')
  assert.equal(boundDesignOf(unbound.view.getSnapshot()), undefined)
  unbound.bound.dispose()

  // An earlier Host: 404 without this route's answer. Hidden, and not asked again until the conversation changes.
  const old = route(() => ({ status: 404, body: { error: 'not found' } }))
  const absent = bench(old.fetcher)
  await settle()
  assert.deepEqual(absent.view.getSnapshot(), HIDDEN)
  absent.activity.set({ key: 'S1|S1', running: true })
  await absent.bound.refresh()
  await settle()
  assert.equal(old.requests.length, 1)
  absent.root.set('S2')
  await settle()
  assert.equal(old.requests.length, 2)
  assert.deepEqual(absent.view.getSnapshot(), HIDDEN)
  absent.bound.dispose()
})

test('actions: continue binds, a busy conversation is refused with its code and keeps its design, browsing ends with the design', async () => {
  let design = D1
  let solution: string | undefined
  const host = route((request) => {
    if (request.action === 'solution') solution = 'v1'
    if (request.action === 'status') return { body: answer('status', request.rootSessionId, { binding: bindingOf(design, solution), design: summary(design, design === D1 ? 'Doublet' : 'Triplet') }) }
    if (request.action === 'list') return { body: answer('list', request.rootSessionId, { designs: [summary(D1, 'Doublet'), summary(D2, 'Triplet')] }) }
    if (request.action === 'continue' && request.design === 'busy') return { status: 409, body: refusal('DESIGN_BUSY') }
    if (request.action === 'continue') { design = request.design; return { body: answer('continue', request.rootSessionId, { binding: bindingOf(design), design: summary(design, 'Triplet') }) } }
    if (request.action === 'solution') return { body: answer('solution', request.rootSessionId, { binding: bindingOf(design, 'v1'), design: summary(design, 'Doublet') }) }
    if (request.action === 'rename') return { body: answer('rename', request.rootSessionId, { binding: bindingOf(design, 'v1'), design: summary(design, request.name) }) }
    return { status: 400, body: refusal('DESIGN_INVALID') }
  })
  const b = bench(host.fetcher)
  await settle()
  await b.bound.list()
  assert.deepEqual(b.ready().designs?.map(d => d.title), ['Doublet', 'Triplet'])
  b.bound.browse(true)
  assert.equal(viewerScopeOf(b.view.getSnapshot()), 'workspace')
  await b.bound.continueWith('busy')
  await settle()
  assert.equal(b.ready().error, 'DESIGN_BUSY')
  assert.equal(boundDesignOf(b.view.getSnapshot()), D1, 'a refusal never changes the binding')
  assert.equal(viewerScopeOf(b.view.getSnapshot()), 'workspace', 'nor the browse choice')
  b.bound.dismiss()
  assert.equal(b.ready().error, undefined)
  await b.bound.continueWith(D2)
  await settle()
  assert.equal(boundDesignOf(b.view.getSnapshot()), D2)
  assert.equal(b.ready().design?.title, 'Triplet')
  assert.equal(viewerScopeOf(b.view.getSnapshot()), undefined, 'browsing ends when the design changes')
  assert.equal(b.ready().busy, false)
  // Every request named the focused conversation; names and statements are trimmed and bounded.
  await b.bound.create('   ', 'x')
  await b.bound.create(`  ${'L'.repeat(200)} `, ` f = 50 mm ${'x'.repeat(5000)}`)
  const created = host.requests.find(r => r.action === 'new')
  assert.equal(created.name.length, 60, 'bounded by the Host limit (NAME_MAX)')
  assert.equal(created.statement.length, 4000, 'bounded by the Host limit (STATEMENT_MAX)')
  assert.ok(created.statement.startsWith('f = 50 mm '))
  assert.deepEqual([created.title, created.spec], [undefined, undefined], 'the earlier field names are not sent')
  assert.ok(host.requests.every(r => r.rootSessionId === 'S1'))
  // A new solution from the current one, and a new name and statement for the bound requirement.
  await b.bound.solution()
  await settle()
  assert.deepEqual(host.requests.find(r => r.action === 'solution'), { action: 'solution', from: 'current', rootSessionId: 'S1' })
  assert.equal(boundSolutionOf(b.view.getSnapshot()), 'v1')
  await b.bound.rename('  ', 'ignored')
  assert.equal(host.requests.some(r => r.action === 'rename'), false, 'a rename needs a name')
  await b.bound.rename(' Apochromat ', ' f = 80 mm, three wavelengths ')
  await settle()
  assert.deepEqual(host.requests.find(r => r.action === 'rename'),
    { action: 'rename', design: D2, name: 'Apochromat', statement: 'f = 80 mm, three wavelengths', rootSessionId: 'S1' })
  b.bound.dispose()
})

test('a conversation change hides the last answer at once, and a late answer for the earlier conversation is dropped', async () => {
  let release!: () => void
  const gate = new Promise<void>(r => { release = r })
  const host = route(async (request) => {
    if (request.rootSessionId === 'S1') await gate
    return { body: answer('status', request.rootSessionId, request.rootSessionId === 'S1' ? { binding: bindingOf(D1), design: summary(D1, 'Doublet') } : {}) }
  })
  const b = bench(host.fetcher)
  await tick()
  b.root.set('S2')
  await settle()
  assert.equal(b.ready().rootSessionId, 'S2')
  release()
  await settle()
  assert.equal(b.ready().rootSessionId, 'S2')
  assert.equal(boundDesignOf(b.view.getSnapshot()), undefined)
  b.root.set(undefined)
  await settle()
  assert.deepEqual(b.view.getSnapshot(), HIDDEN)
  b.bound.dispose()
})

test('team activity and a durable stop come from the design-stop status answer only', async () => {
  const status = (extra: Record<string, unknown>) => ({
    schema: 'os-optics.design-stop', v: 1, kind: 'status', rootSessionId: 'S1', rootRunning: false, active: [], activeCount: 0, stopped: false, ...extra,
  })
  assert.equal(designActivity(undefined), undefined)
  assert.equal(designActivity(status({}) as never), undefined, 'nothing runs: no activity, never a made-up one')
  assert.deepEqual(designActivity(status({ rootRunning: true }) as never), { rootSessionId: 'S1', rootRunning: true, activeCount: 0, names: [] })
  // An answer with the durable stop time keeps it; an earlier Host's answer without it still reads as stopped.
  assert.deepEqual(designStopView(status({ stopped: true, stoppedAt: '2026-12-17T10:00:00Z' }) as never, undefined, false, false),
    { state: 'stopped', rootSessionId: 'S1', stoppedHelpers: undefined, stoppedAt: '2026-12-17T10:00:00Z' })
  assert.deepEqual(designStopView(status({ stopped: true }) as never, undefined, false, false), { state: 'stopped', rootSessionId: 'S1', stoppedHelpers: undefined })

  let next: Record<string, unknown> = status({ rootRunning: true, active: [{ id: 'H1', depth: 1, name: 'lead/optics' }], activeCount: 1 })
  const fetcher = (async (input: unknown) => {
    assert.equal(input, DESIGN_STOP_ROUTE)
    return new Response(JSON.stringify(next), { status: 200 })
  }) as typeof fetch
  const view = cell<DesignStopView>(STOP_HIDDEN)
  const activity = cell<DesignActivity | undefined>(undefined)
  const bound = bindDesignStop({ fetcher, root: cell<string | undefined>('S1'), activity: cell({ key: 'S1|S1', running: true }), activeMs: 1_000_000 }, view, activity)
  benches.push(bound)
  await settle()
  assert.deepEqual(activity.getSnapshot(), { rootSessionId: 'S1', rootRunning: true, activeCount: 1, names: ['lead/optics'] })
  assert.equal(bound.activity, activity)
  next = status({ stopped: true, stoppedAt: '2026-12-17T10:01:00Z' })
  await bound.refresh()
  assert.equal(activity.getSnapshot(), undefined)
  assert.deepEqual(view.getSnapshot(), { state: 'stopped', rootSessionId: 'S1', stoppedHelpers: undefined, stoppedAt: '2026-12-17T10:01:00Z' })
  bound.dispose()
})

test('words: the activity line, the stopped status and every refusal read in English and Chinese', () => {
  const t = (key: keyof typeof en) => en[key]
  assert.equal(teamActivityText({ rootRunning: true, activeCount: 0 }, t), 'The lead is working')
  assert.equal(teamActivityText({ rootRunning: true, activeCount: 2 }, t), 'The lead and 2 helpers are working')
  assert.equal(teamActivityText({ rootRunning: false, activeCount: 1 }, t), '1 helper is still working')
  assert.equal(teamActivityText({ rootRunning: false, activeCount: 1, waitingCount: 1 }, t), '1 helper is waiting for the model')
  assert.equal(en['status.stopped'], 'Stopped')
  assert.equal(zh['status.stopped'], '已停止')
  assert.notEqual(zh['status.stopped'], zh['status.finished'])
  assert.deepEqual(Object.keys(designBindingZh).sort(), Object.keys(designBindingEn).sort())
  assert.equal(bindingErrorKey('DESIGN_BUSY'), 'binding.error.DESIGN_BUSY')
  assert.equal(bindingErrorKey('SOMETHING_NEW'), 'binding.error.other')
  assert.equal(bindingErrorKey('toString'), 'binding.error.other')
  // No shown string names an id, a branch or a path.
  for (const text of [...Object.values(designBindingEn), ...Object.values(designBindingZh)]) {
    assert.doesNotMatch(text, /\bd-[0-9a-f]{12}\b|\.os-optics|\/|\\/, text)
  }
})

// ---- The pool: a design-scoped Viewer gets `design` and `scope` in its select, an earlier Viewer does not ----

const secretFor = (instance: string): string => createHash('sha256').update(`secret:${instance}`).digest('base64url')
const proofFor = (secret: string, nonce: string, instance: string, origin: string): string =>
  createHmac('sha256', Buffer.from(secret, 'base64url')).update(JSON.stringify(['os-optics.viewer-auth.v1', nonce, instance, origin]), 'utf8').digest('base64url')

/** One Viewer at `url` announcing `capabilities` after each proof (the Kit bridge order: proof, then ready). */
function poolBench(capabilities: string[]) {
  const url = 'http://127.0.0.1:47001/'
  const origin = new URL(url).origin
  const instance = 'viewer-1'
  const posted: any[] = []
  const win = { viewer: url }
  const receiver = { boundary: url }
  const pool = new ViewerPool({
    readEndpoint: async () => ({ kind: 'ok', text: JSON.stringify({ url, instance_id: instance, secret: secretFor(instance), embed: true }) }),
    probe: async () => 'alive',
    pollMs: 1_000_000,
    readyTimeoutMs: 5000,
    authTimeoutMs: 3000,
  })
  benches.push(pool)
  const handle = {
    window: win,
    receiver,
    post: (data: any) => {
      posted.push(data)
      if (data?.type === 'os-optics.auth.challenge') {
        queueMicrotask(() => {
          const proof = { type: 'os-optics.auth.proof', v: 1, nonce: data.nonce, instance_id: instance, proof: proofFor(secretFor(instance), data.nonce, instance, origin) }
          pool.handleMessage({ source: win, origin, data: proof }, receiver)
          pool.handleMessage({ source: win, origin, data: { type: 'os-optics.ready', v: 1, instance_id: instance, page: 'live', capabilities } }, receiver)
        })
      }
      return true
    },
  }
  const settlePool = async () => { for (let i = 0; i < 6; i++) { await tick(); await pool.idle() } }
  return {
    pool, url, posted,
    selects: () => posted.filter(p => p.type === 'os-optics.select'),
    mount: async () => {
      await pool.pollNow()
      await settlePool()
      const entry = pool.snapshot.getSnapshot().entries.find(e => e.url === url)!
      pool.attachFrame(url, entry.frameKey, handle as never)
      pool.frameLoaded(url, entry.frameKey)
      await settlePool()
    },
    settle: settlePool,
  }
}

test('pool: a design-scope Viewer gets the bound design and the scope, again after it announces the capability and on every scope change', async () => {
  const b = poolBench(['scope', 'design-scope'])
  b.pool.start()
  b.pool.focus({ sessionId: 'S1', workspacePath: '/w', design: D1 })
  await b.mount()
  // The select right after the proof predates `ready`: it is sent again with the design once the capability is known.
  assert.deepEqual(b.selects().at(-1), { type: 'os-optics.select', v: 1, context: '/w', session: 'S1', design: D1, scope: 'design' })
  assert.equal(b.selects().filter(s => s.design !== undefined).length, 1)
  // Browse all designs: the same conversation, a new select naming the workspace scope.
  b.pool.focus({ sessionId: 'S1', workspacePath: '/w', design: D1, scope: 'workspace' })
  await b.settle()
  assert.deepEqual(b.selects().at(-1), { type: 'os-optics.select', v: 1, context: '/w', session: 'S1', design: D1, scope: 'workspace' })
  // The conversation binds another design: the Viewer is told at once.
  b.pool.focus({ sessionId: 'S1', workspacePath: '/w', design: D2 })
  await b.settle()
  assert.deepEqual(b.selects().at(-1), { type: 'os-optics.select', v: 1, context: '/w', session: 'S1', design: D2, scope: 'design' })
  b.pool.dispose()
})

test('pool: an earlier Viewer (no design-scope) gets exactly the earlier select, whatever the binding', async () => {
  const b = poolBench(['scope'])
  b.pool.start()
  b.pool.focus({ sessionId: 'S1', workspacePath: '/w', design: D1, scope: 'workspace' })
  await b.mount()
  assert.ok(b.selects().length >= 1)
  for (const s of b.selects()) assert.deepEqual(s, { type: 'os-optics.select', v: 1, context: '/w', session: 'S1' })
  b.pool.dispose()
})

test('a conversation whose project folder is gone says so while it lasts, and shows its requirement again once it is back', async () => {
  let lost = true
  const host = route(request => ({ body: answer(request.action, request.rootSessionId, {
    binding: bindingOf(D1, 's1'), ...(lost ? { lost: true } : { design: summary(D1, 'Expander') }),
  }) }))
  const view = cell<DesignBindingView>(HIDDEN)
  const bound = bindDesignBinding({ fetcher: host.fetcher, root: cell<string | undefined>('S1'), activity: cell({ key: 'S1|', running: true }),
    refreshMs: 10_000, runningRefreshMs: 15, locale: () => 'en' }, view)
  benches.push(bound)
  const ready = () => view.getSnapshot() as Extract<DesignBindingView, { state: 'ready' }>
  await settle()
  assert.deepEqual([ready().lost, ready().design, ready().switched], [true, undefined, undefined])
  lost = false
  await new Promise(r => { setTimeout(r, 60) })
  assert.deepEqual([ready().lost, ready().design?.title, ready().switched], [undefined, 'Expander', undefined])
  for (const dict of [designBindingEn, designBindingZh]) assert.ok(dict['binding.lost'].includes('{folder}'))
})

test('requirement tree: every request carries the workbench language; a working conversation is re-read sooner, so the Viewer follows a switch', async () => {
  let solution = 's1'
  let design = D1
  const host = route(request => ({ body: answer(request.action, request.rootSessionId, {
    binding: bindingOf(design, solution), design: { ...summary(design, 'Expander'), statement: 'A 2x expander.\nShortest length.' },
    ...(request.action === 'list' ? { designs: [summary(D1, 'Expander'), summary(D2, 'Telescope')] } : {}),
  }) }))
  const rootCell = cell<string | undefined>('S1')
  const activity = cell({ key: 'S1|', running: false })
  const view = cell<DesignBindingView>(HIDDEN)
  let language = 'zh-CN'
  const bound = bindDesignBinding({ fetcher: host.fetcher, root: rootCell, activity, refreshMs: 10_000, runningRefreshMs: 15, locale: () => language }, view)
  benches.push(bound)
  await settle()
  assert.deepEqual(host.requests[0], { action: 'status', rootSessionId: 'S1', locale: 'zh-CN' })
  const ready = (): Extract<DesignBindingView, { state: 'ready' }> => view.getSnapshot() as Extract<DesignBindingView, { state: 'ready' }>
  assert.equal(ready().design?.statement, 'A 2x expander.\nShortest length.', 'the full statement of the bound requirement')
  assert.equal(boundSolutionOf(view.getSnapshot()), 's1')
  language = 'en'
  await bound.list()
  assert.equal(host.requests.at(-1).locale, 'en')
  // Idle: nothing is asked for a long while.
  const idle = host.requests.length
  await new Promise(r => { setTimeout(r, 60) })
  assert.equal(host.requests.length, idle)
  // The conversation works: the binding is re-read at the short interval, and a switch the assistant made shows.
  bound.browse(true)
  activity.set({ key: 'S1|S1', running: true })
  await settle()
  solution = 'achromat'
  await new Promise(r => { setTimeout(r, 80) })
  assert.ok(host.requests.length >= idle + 3, `${host.requests.length - idle} re-reads while working`)
  assert.equal(boundSolutionOf(view.getSnapshot()), 'achromat')
  assert.equal(viewerScopeOf(view.getSnapshot()), undefined, 'browsing ends when the solution changes')
  // The switch is kept for the line over the chat, until the user closes it; re-reading the same binding keeps it.
  assert.deepEqual(ready().switched, { kind: 'solution', name: 'Expander', solution: 'achromat' })
  await new Promise(r => { setTimeout(r, 40) })
  assert.deepEqual(ready().switched, { kind: 'solution', name: 'Expander', solution: 'achromat' })
  bound.acknowledge()
  assert.equal(ready().switched, undefined)
  design = D2
  await new Promise(r => { setTimeout(r, 60) })
  assert.equal(boundDesignOf(view.getSnapshot()), D2, 'the Viewer\'s select follows the new requirement')
  assert.deepEqual(ready().switched, { kind: 'requirement', name: 'Expander', solution: 'achromat' })
  // Another conversation: nothing of the earlier one's switch.
  rootCell.set('S2')
  await settle()
  assert.equal(ready().switched, undefined)
  rootCell.set('S1')
  await settle()
  assert.equal(ready().switched, undefined, 'a first reading of a conversation is no switch')
  // A binding made before solutions reads as the solution main; an unbound view has none.
  assert.equal(boundSolutionOf({ state: 'ready', rootSessionId: 'S1', binding: bindingOf(D1) as never, busy: false, browsing: false }), 'main')
  assert.equal(boundSolutionOf({ state: 'ready', rootSessionId: 'S1', busy: false, browsing: false }), undefined)
  assert.equal(boundSolutionOf(HIDDEN), undefined)
  // The new answer kinds are read; an unknown one is not.
  for (const kind of ['solution', 'rename', 'variant']) assert.equal(parseBindingReply(answer(kind, 'S1'))?.kind, 'answer', kind)
  assert.equal(parseBindingReply(answer('drop', 'S1')), undefined)
  bound.dispose()
})

test('gate-and-binding-7: the name and statement form saves into the requirement it was opened for, also after the conversation moved on', async () => {
  let design = D1
  const host = route(request => ({ body: answer(request.action, request.rootSessionId, { binding: bindingOf(design, 's1'), design: summary(design, design === D1 ? 'X expander' : 'Y telescope') }) }))
  const b = bench(host.fetcher)
  await settle()
  assert.equal(b.ready().design?.title, 'X expander')
  // The user opens the form on X (the control keeps X's id with the form); the assistant then switches to Y.
  const opened = b.ready().binding!.design
  design = D2
  await b.bound.refresh()
  assert.equal(boundDesignOf(b.view.getSnapshot()), D2)
  await b.bound.rename('X expander, corrected', 'X: 2x beam expander for 780 nm', opened)
  assert.deepEqual(host.requests.at(-2), { action: 'rename', design: D1, name: 'X expander, corrected', statement: 'X: 2x beam expander for 780 nm', rootSessionId: 'S1' },
    'the edit goes to X, never to the requirement the conversation happens to be on at Save')
  // Without an id (no form): the bound requirement, as before. Unbound and no id: nothing is sent.
  await b.bound.rename('Y telescope, corrected', '')
  assert.deepEqual(host.requests.at(-2), { action: 'rename', design: D2, name: 'Y telescope, corrected', statement: '', rootSessionId: 'S1' })
  const unbound = bench(route(request => ({ body: answer(request.action, request.rootSessionId, request.action === 'list' ? { designs: [summary(D1, 'X expander')] } : {}) })).fetcher)
  await settle()
  await unbound.bound.rename('Name', 'x')
  assert.equal(unbound.ready().binding, undefined)
})

test('words-and-client-6: a requirement the runtime started because nobody chose is said in the line over the chat', async () => {
  let bound: { design: string; origin: string } | undefined
  const host = route(request => ({ body: answer(request.action, request.rootSessionId, {
    ...(bound === undefined ? {} : { binding: { ...bindingOf(bound.design, 's1'), origin: bound.origin }, design: summary(bound.design, 'continue the beam expander') }),
    ...(request.action === 'list' ? { designs: [summary(D1, '780 nm 2x beam expander')] } : {}),
  }) }))
  const b = bench(host.fetcher)
  await settle()
  assert.deepEqual([b.ready().binding, b.ready().switched, otherDesigns(b.ready().designs, undefined).length], [undefined, undefined, 1])
  // The assistant wrote again without choosing: the runtime registered a new requirement, named from the message.
  bound = { design: D2, origin: 'auto' }
  await b.bound.refresh()
  assert.deepEqual(b.ready().switched, { kind: 'unanswered', name: 'continue the beam expander', solution: 's1' })
  // It stays until closed, like any switch.
  await b.bound.refresh()
  assert.equal(b.ready().switched?.kind, 'unanswered')
  b.bound.acknowledge()
  assert.equal(b.ready().switched, undefined)
  // The words exist in both languages, with the same placeholders, and are the Host marker's own.
  for (const dict of [designBindingEn, designBindingZh]) {
    assert.ok(dict['binding.switched.unanswered'].includes('{name}') && dict['binding.switched.unanswered'].includes('{solution}'))
  }
  assert.equal(designBindingEn['binding.switched.unanswered'], 'No requirement was chosen: started the new requirement "{name}", solution {solution}')
  assert.equal(designBindingZh['binding.switched.unanswered'], '未选择需求：已新建需求「{name}」，方案 {solution}')
  // No line when somebody chose: the assistant's own `new` or `continue`, or the user's.
  for (const origin of ['agent', 'user']) {
    bound = undefined
    const chosen = bench(host.fetcher, `S-${origin}`)
    await settle()
    bound = { design: D2, origin }
    await chosen.bound.refresh()
    assert.equal(chosen.ready().switched, undefined, origin)
  }
  // Nor in a workspace that had nothing to choose from (the first requirement of an empty workspace).
  bound = undefined
  const empty = route(request => ({ body: answer(request.action, request.rootSessionId, {
    ...(bound === undefined ? {} : { binding: { ...bindingOf(bound.design, 's1'), origin: bound.origin }, design: summary(bound.design, 'First') }),
    ...(request.action === 'list' ? { designs: [] } : {}),
  }) }))
  const first = bench(empty.fetcher)
  await settle()
  bound = { design: D2, origin: 'auto' }
  await first.bound.refresh()
  assert.deepEqual([boundDesignOf(first.view.getSnapshot()), first.ready().switched], [D2, undefined])
})

test('a click that comes after the choice was settled: the line says what the conversation works on now, without a refusal', async () => {
  let settled: { design: string; origin: string; title: string } | undefined
  let code = 'CHOICE_SETTLED'
  const designs = [summary(D1, '780 nm 2x beam expander'), summary(D2, 'Relay for the bench')]
  const state = (): Record<string, unknown> => (settled === undefined ? {} : { binding: { ...bindingOf(settled.design, 's1'), origin: settled.origin }, design: summary(settled.design, settled.title) })
  let next: typeof settled
  const host = route((request) => {
    if (request.action === 'status' || request.action === 'list') {
      return { body: answer(request.action, request.rootSessionId, { ...state(), ...(request.action === 'list' ? { designs } : {}), ...(settled === undefined ? { choice: { refusals: 3, limit: 3 } } : {}) }) }
    }
    settled = next
    return { status: 409, body: { ...refusal(code), ...state() } }
  })
  const click = async (session: string, then: typeof settled, act: (b: ReturnType<typeof bench>) => Promise<void>) => {
    settled = undefined
    next = then
    const b = bench(host.fetcher, session)
    await settle()
    assert.deepEqual(b.ready().choice, { refusals: 3, limit: 3 })
    await act(b)
    const shown = b.ready()
    await settle()
    assert.deepEqual(b.ready().switched, shown.switched, 'reading the state again keeps the line')
    return shown
  }
  const auto = { design: 'd-00000000c0de', origin: 'auto', title: 'Continue the relay' }
  // The runtime's last resort came first, also when the Host only knows a conversation at work.
  for (const answered of ['CHOICE_SETTLED', 'DESIGN_BUSY']) {
    code = answered
    const lost = await click(`S-${answered}`, auto, b => b.bound.continueWith(D2))
    assert.deepEqual([lost.error, lost.choice, lost.busy, lost.binding?.design, lost.switched],
      [undefined, undefined, false, auto.design, { kind: 'unanswered', name: 'Continue the relay', solution: 's1' }], answered)
    assert.deepEqual(otherDesigns(lost.designs, lost.binding?.design).map(d => d.id), [D1, D2], 'the others are still offered')
  }
  code = 'CHOICE_SETTLED'
  assert.equal((await click('S-new', auto, b => b.bound.startNew())).switched?.kind, 'unanswered')
  // The assistant's own choice came first: said when it is another requirement than the one clicked.
  const other = await click('S-other', { design: D1, origin: 'agent', title: '780 nm 2x beam expander' }, b => b.bound.continueWith(D2))
  assert.deepEqual([other.error, other.switched], [undefined, { kind: 'requirement', name: '780 nm 2x beam expander', solution: 's1' }])
  const same = await click('S-same', { design: D2, origin: 'agent', title: 'Relay for the bench' }, b => b.bound.continueWith(D2))
  assert.deepEqual([same.error, same.binding?.design, same.switched], [undefined, D2, undefined])
})

test('words-and-client-4 and -5: the solution tag never gives way to the name, and the switch line is not in the minimized chat', () => {
  // The tag is not a flex item that shrinks: only the requirement's name is cut, the solution stays readable.
  const tag = /\.osw-binding-tag \{([^}]*)\}/.exec(DESIGN_BINDING_CSS)?.[1] ?? ''
  assert.match(tag, /flex: none;/)
  assert.match(tag, /max-width: 16ch; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;/)
  assert.doesNotMatch(tag, /flex: 0 1 auto|min-width: 0/)
  assert.match(/\.osw-binding-name \{([^}]*)\}/.exec(DESIGN_BINDING_CSS)?.[1] ?? '', /min-width: 0; overflow: hidden; text-overflow: ellipsis/)
  // The line over the chat follows the stop bar's rule: hidden in the minimized pill, shown in the chat view.
  assert.ok(DESIGN_BINDING_CSS.includes('[data-presentation="minimized"] .osw-chat > .osw-switch { display: none; }'))
  assert.ok(DESIGN_BINDING_CSS.includes('[data-os-optics-view="chat"] .osw-chat > .osw-switch { display: flex; }'))
  assert.ok(DESIGN_BINDING_CSS.indexOf('[data-presentation="minimized"] .osw-chat > .osw-switch') > DESIGN_BINDING_CSS.indexOf('.osw-switch {'), 'after the base rule, so it wins')
})

test('P2.1 (points 3 and 5): a pending choice reaches the view, and the line\'s answers go through the route: continue one, or start a new one', async () => {
  let bound: { design: string; origin: string } | undefined
  let choice: { refusals: number; limit: number } | undefined = { refusals: 1, limit: 6 }
  const designs = [summary(D1, '780 nm 2x beam expander'), summary(D2, 'Relay for the bench')]
  const host = route((request) => {
    if (request.action === 'continue') { bound = { design: request.design, origin: 'user' }; choice = undefined }
    if (request.action === 'new') { bound = { design: 'd-00000000c0de', origin: 'user' }; choice = undefined }
    return { body: answer(request.action, request.rootSessionId, {
      ...(bound === undefined ? {} : { binding: { ...bindingOf(bound.design, 's1'), origin: bound.origin }, design: summary(bound.design, bound.design === D2 ? 'Relay for the bench' : 'Named from the first message') }),
      ...(request.action === 'list' ? { designs } : {}),
      ...(bound === undefined && choice !== undefined ? { choice } : {}),
    }) }
  })
  const b = bench(host.fetcher)
  await settle()
  // The assistant is refused until a requirement is chosen: the view says so, with the requirements to offer.
  assert.deepEqual([b.ready().binding, b.ready().choice, otherDesigns(b.ready().designs, undefined).map(d => d.title)],
    [undefined, { refusals: 1, limit: 6 }, ['780 nm 2x beam expander', 'Relay for the bench']])
  assert.equal(CHOICE_OFFERED, 3)
  // The person clicks a requirement: the existing `continue`; the choice is settled.
  await b.bound.continueWith(D2)
  assert.deepEqual(host.requests.find(r => r.action === 'continue'), { action: 'continue', design: D2, rootSessionId: 'S1' })
  assert.deepEqual([boundDesignOf(b.view.getSnapshot()), b.ready().choice, b.ready().switched], [D2, undefined, undefined])
  // Bound: "Start a new requirement" of the line does nothing (it is the answer to a pending choice only).
  await b.bound.startNew()
  assert.equal(host.requests.some(r => r.action === 'new'), false)
  // Another conversation, the other answer: one request, without a name (the Host names it from the first message).
  bound = undefined
  choice = { refusals: 0, limit: 3 }
  const other = bench(host.fetcher, 'S2')
  await settle()
  assert.deepEqual(other.ready().choice, { refusals: 0, limit: 3 }, 'pending also when only a helper was refused')
  await other.bound.startNew()
  assert.deepEqual(host.requests.find(r => r.action === 'new'), { action: 'new', rootSessionId: 'S2' })
  assert.deepEqual([boundDesignOf(other.view.getSnapshot()), other.ready().design?.title, other.ready().choice], ['d-00000000c0de', 'Named from the first message', undefined])
  // No choice pending: nothing is sent.
  bound = undefined
  choice = undefined
  const quiet = bench(host.fetcher, 'S3')
  await settle()
  assert.equal(quiet.ready().choice, undefined)
  const sent = host.requests.length
  await quiet.bound.startNew()
  assert.equal(host.requests.length, sent)
  // The answer is checked: a choice belongs to a conversation without a requirement, and its numbers are numbers.
  const parsed = (extra: Record<string, unknown>): unknown => {
    const reply = parseBindingReply(answer('status', 'S1', extra))
    return reply?.kind === 'answer' ? reply.choice : 'not an answer'
  }
  assert.deepEqual(parsed({ choice: { refusals: 2, limit: 6 } }), { refusals: 2, limit: 6 })
  assert.equal(parsed({ choice: { refusals: 2, limit: 6 }, binding: bindingOf(D1, 's1'), design: summary(D1, 'X') }), undefined)
  for (const bad of [{ refusals: '2', limit: 6 }, { refusals: -1, limit: 6 }, { limit: 6 }, 'yes', null]) assert.equal(parsed({ choice: bad }), undefined, JSON.stringify(bad))
  // The line's words, in both languages, in the round's vocabulary.
  for (const key of ['binding.choice.ask', 'binding.choice.continue', 'binding.choice.more', 'binding.choice.new', 'binding.switched.belongs'] as const) {
    assert.ok(designBindingEn[key] !== '' && designBindingZh[key] !== '' && designBindingEn[key] !== designBindingZh[key], key)
    assert.equal(designBindingEn[key].includes('{name}'), designBindingZh[key].includes('{name}'), key)
  }
  assert.deepEqual([designBindingEn['binding.choice.new'], designBindingZh['binding.choice.new']], ['Start a new requirement', '开始新需求'])
  assert.equal(designBindingEn['binding.switched.belongs'], 'This belongs to "{name}" instead')
  // The line may hold several buttons: it wraps, and a long name is cut inside its button.
  assert.ok(DESIGN_BINDING_CSS.includes('.osw-switch { flex-wrap: wrap; }'))
  assert.match(/\.osw-switch \.osw-switch-option \{([^}]*)\}/.exec(DESIGN_BINDING_CSS)?.[1] ?? '', /max-width: 32ch; overflow: hidden; text-overflow: ellipsis;/)
})
