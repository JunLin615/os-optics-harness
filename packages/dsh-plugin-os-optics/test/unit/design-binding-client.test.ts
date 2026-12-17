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
  bindDesignBinding, boundDesignOf, HIDDEN, otherDesigns, parseBindingReply, teamActivityText, viewerScopeOf, type DesignBindingView,
} from '../../src/client/design-binding.ts'
import { bindDesignStop, designActivity, designStopView, HIDDEN as STOP_HIDDEN, type DesignActivity, type DesignStopView } from '../../src/client/design-stop.ts'
import { bindingErrorKey, designBindingEn, designBindingZh } from '../../src/client/design-binding-locales.ts'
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
  const host = route((request) => {
    if (request.action === 'status') return { body: answer('status', request.rootSessionId, { binding: bindingOf(design), design: summary(design, design === D1 ? 'Doublet' : 'Triplet') }) }
    if (request.action === 'list') return { body: answer('list', request.rootSessionId, { designs: [summary(D1, 'Doublet'), summary(D2, 'Triplet')] }) }
    if (request.action === 'continue' && request.design === 'busy') return { status: 409, body: refusal('DESIGN_BUSY') }
    if (request.action === 'continue') { design = request.design; return { body: answer('continue', request.rootSessionId, { binding: bindingOf(design), design: summary(design, 'Triplet') }) } }
    if (request.action === 'variant') return { body: answer('variant', request.rootSessionId, { binding: bindingOf(design, 'v1'), design: summary(design, 'Doublet') }) }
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
  // Every request named the focused conversation; titles and specs are trimmed and bounded.
  await b.bound.create('   ', 'x')
  await b.bound.create(`  ${'L'.repeat(200)} `, ' f = 50 mm ')
  const created = host.requests.find(r => r.action === 'new')
  assert.equal(created.title.length, 60, 'bounded by the Host limit (TITLE_MAX)')
  assert.equal(created.spec, 'f = 50 mm')
  assert.ok(host.requests.every(r => r.rootSessionId === 'S1'))
  await b.bound.variant()
  assert.deepEqual(host.requests.find(r => r.action === 'variant'), { action: 'variant', design: D2, rootSessionId: 'S1' })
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
