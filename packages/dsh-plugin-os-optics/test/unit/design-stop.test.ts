/**
 * "Stop whole design" (`src/design-stop.ts`, `src/design-stop-contract.ts`, `src/client/design-stop.ts`,
 * `src/client/DesignStopBar.tsx`): the Host record, gate and lift, the stop over a fake runtime (membership, order,
 * outcomes, idempotence, refusals), the route, and the workbench state and words. The real runtime is exercised by
 * `test/integration/design-stop.test.ts`.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  DesignStops, designStatus, installDesignStop, isDesignStopped, designStops, stopDesign, ancestryOf,
  type StopAgent, type StopDeps,
} from '../../src/design-stop.ts'
import {
  DESIGN_STOP_PATH, DESIGN_STOP_ROUTE, parseDesignStopAnswer, parseDesignStopRequest, type DesignStatusAnswer, type DesignStopAnswer,
} from '../../src/design-stop-contract.ts'
import { bindDesignStop, designStopText, designStopView, treeActivity, HIDDEN, type DesignStopView } from '../../src/client/design-stop.ts'
import { designStopEn, designStopZh } from '../../src/client/design-stop-locales.ts'
import { en, zh } from '../../src/client/locales.ts'
import { cell } from '../../src/client/observable.ts'

type Msg = { id: string; source: { kind: string } }

interface Fake extends StopAgent {
  status: string
  readonly inbox: StopAgent['inbox'] & { nextTurn: Msg[]; nextStep: Msg[] }
}

/** A tiny runtime: Agents by id, the user interrupt, the catalogs, and a call log. */
function runtime() {
  const agents = new Map<string, Fake>()
  const calls: string[] = []
  const catalogs = new Map<string, { kind: 'child'; id: string; depth: number; path?: string }[]>()
  let refuse: Set<string> = new Set()
  let ignore: Set<string> = new Set()
  const stops = new DesignStops()
  const agent = (id: string, parent?: string, status = 'running'): Fake => {
    const a: Fake = {
      id, status,
      session: { header: { id, ...(parent === undefined ? {} : { origin: 'subagent', parentSession: parent }) } },
      inbox: {
        nextTurn: [] as Msg[], nextStep: [] as Msg[],
        splice(target, start, deleteCount, inserted) {
          const list = target === 'next-turn' ? a.inbox.nextTurn : a.inbox.nextStep
          list.splice(start, deleteCount, ...(inserted as Msg[]))
          return []
        },
      },
      cancel(cause, options) {
        // The record is written before any stop is issued.
        calls.push(`cancel ${id} ${cause.kind} keepInbox=${String(options?.keepInbox)} recorded=${String(stops.stoppedRootOf([id]) !== undefined)}`)
        if (!ignore.has(id)) a.status = 'idle'
      },
      whenIdle: async () => undefined,
    }
    agents.set(id, a)
    return a
  }
  const deps: StopDeps = {
    agents: { get: id => agents.get(id), list: () => [...agents.values()] },
    subagents: {
      interrupt(id, authority) {
        calls.push(`interrupt ${id} ${authority.kind} recorded=${String(stops.stoppedRootOf([id]) !== undefined)}`)
        if (refuse.has(id)) throw new Error(`refused ${id}`)
        const a = agents.get(id)
        if (a !== undefined && !ignore.has(id)) a.status = 'idle'
      },
      listDescendants: async (root) => {
        const out: { kind: 'child'; id: string; depth: number; path?: string }[] = []
        const walk = (parent: string, depth: number, prefix: string): void => {
          for (const row of catalogs.get(parent) ?? []) {
            const path = row.path === undefined ? undefined : prefix === '' ? row.path : `${prefix}/${row.path}`
            out.push({ ...row, depth, ...(path === undefined ? {} : { path }) })
            walk(row.id, depth + 1, path ?? '')
          }
        }
        walk(root, 1, '')
        return out
      },
      rootOf(a) {
        let cur = a as Fake
        while (cur.session.header.origin === 'subagent') cur = agents.get(cur.session.header.parentSession!)!
        return cur
      },
    },
    stops,
    settleMs: 10,
    sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
  }
  const child = (parent: string, id: string, path?: string, status = 'running'): Fake => {
    const list = catalogs.get(parent) ?? []
    list.push({ kind: 'child', id, depth: 0, ...(path === undefined ? {} : { path }) })
    catalogs.set(parent, list)
    return agent(id, parent, status)
  }
  return {
    agents, calls, deps, stops, agent, child,
    refuse: (ids: string[]) => { refuse = new Set(ids) },
    ignore: (ids: string[]) => { ignore = new Set(ids) },
  }
}

test('the record: written by a stop, gates the tree, lifted only by the user\'s new message to the lead', () => {
  const stops = new DesignStops(() => 42)
  stops.stop('lead', ['c1', 'g1'], ['queued-1'])
  assert.equal(stops.isStopped('lead'), true)
  assert.equal(stops.stoppedAt('lead'), 42)
  assert.equal(stops.gate(['lead']), 'reject')
  assert.equal(stops.gate(['c1', 'lead']), 'reject')
  // A helper whose parent Session is not loaded is still known by the recorded membership.
  assert.equal(stops.gate(['g1']), 'reject')
  assert.equal(stops.gate(['other']), 'pass')
  assert.equal(stops.gate(['x', 'other']), 'pass')
  // Not user input, or input that was there at the stop, or put back by the gate: nothing changes.
  assert.equal(stops.observeInserted(['lead'], { id: 'r1', source: { kind: 'subagent-settled' } }), 'none')
  assert.equal(stops.observeInserted(['lead'], { id: 'queued-1', source: { kind: 'user' } }), 'none')
  stops.remember('lead', ['held'])
  assert.equal(stops.observeInserted(['lead'], { id: 'held', source: { kind: 'user' } }), 'none')
  assert.equal(stops.observeInserted(['other'], { id: 'u0', source: { kind: 'user' } }), 'none')
  assert.equal(stops.isStopped('lead'), true)
  // The user writes to one helper: that helper may work, the lead and the others stay stopped.
  assert.equal(stops.observeInserted(['c1', 'lead'], { id: 'u1', source: { kind: 'user' } }), 'allowed')
  assert.equal(stops.gate(['c1', 'lead']), 'pass')
  assert.equal(stops.gate(['g1', 'c1', 'lead']), 'reject')
  assert.equal(stops.gate(['lead']), 'reject')
  // The user writes to the lead: the stop is over.
  assert.equal(stops.observeInserted(['lead'], { id: 'u2', source: { kind: 'user' } }), 'lifted')
  assert.equal(stops.isStopped('lead'), false)
  assert.equal(stops.gate(['g1']), 'pass')
  // A later stop is a fresh record (the helper's allowance is gone).
  stops.stop('lead', ['c1'], [])
  assert.equal(stops.gate(['c1', 'lead']), 'reject')
  stops.addMembers('lead', ['late'])
  assert.equal(stops.gate(['late']), 'reject')
  assert.equal(stops.lift('lead'), true)
  assert.equal(stops.lift('lead'), false)
})

test('isDesignStopped reads the process-wide record', () => {
  designStops.stop('root-x', [], [])
  try {
    assert.equal(isDesignStopped('root-x'), true)
    assert.equal(isDesignStopped('root-y'), false)
  } finally {
    designStops.lift('root-x')
  }
  assert.equal(isDesignStopped('root-x'), false)
})

test('ancestry follows subagent parents only, through loaded Sessions, and ends on a fork or a cycle', () => {
  const rt = runtime()
  rt.agent('lead')
  rt.child('lead', 'c1')
  const g = rt.child('c1', 'g1')
  assert.deepEqual(ancestryOf(g, rt.deps), ['g1', 'c1', 'lead'])
  rt.agents.delete('c1')
  assert.deepEqual(ancestryOf(g, rt.deps), ['g1', 'c1'])
  assert.deepEqual(ancestryOf(g, { ...rt.deps, sessions: { get: id => (id === 'c1' ? { header: { origin: 'subagent', parentSession: 'lead' } } : undefined) } }),
    ['g1', 'c1', 'lead'])
  const fork = { id: 'f', session: { header: { origin: 'fork', parentSession: 'lead' } } }
  assert.deepEqual(ancestryOf(fork, rt.deps), ['f'])
  const loop = { id: 'a', session: { header: { origin: 'subagent', parentSession: 'a' } } }
  assert.deepEqual(ancestryOf(loop, rt.deps), ['a'])
})

test('stop: every running helper deepest first by the user interrupt, then the lead by the user\'s Stop; unrelated work untouched', async () => {
  const rt = runtime()
  const lead = rt.agent('lead')
  lead.inbox.nextTurn.push({ id: 'queued', source: { kind: 'user' } })
  rt.child('lead', 'c1', 'commander')
  rt.child('c1', 'g1', 'reviewer')
  rt.child('lead', 'c2', 'optical', 'idle')
  rt.agent('other')
  rt.child('other', 'oc', 'theirs')
  const answer = await stopDesign(rt.deps, 'lead')
  assert.equal(answer.status, 200)
  const body = answer.body as DesignStopAnswer
  assert.deepEqual(rt.calls, [
    'interrupt g1 user recorded=true',
    'interrupt c1 user recorded=true',
    'cancel lead user keepInbox=true recorded=true',
  ])
  assert.equal(body.root, 'stopped')
  assert.deepEqual(body.helpers.map(h => [h.id, h.depth, h.name, h.outcome]), [
    ['g1', 2, 'commander/reviewer', 'stopped'],
    ['c1', 1, 'commander', 'stopped'],
  ])
  assert.deepEqual(body.counts, { 'stopped': 2, 'already-finished': 1, 'stopping': 0, 'failed': 0 })
  assert.equal(rt.agents.get('other')!.status, 'running')
  assert.equal(rt.agents.get('oc')!.status, 'running')
  assert.equal(rt.stops.isStopped('lead'), true)
  assert.equal(rt.stops.isStopped('other'), false)
  // The lead's queued message is kept and is not taken for a new user message.
  assert.deepEqual(lead.inbox.nextTurn.map(m => m.id), ['queued'])
  assert.equal(rt.stops.observeInserted(['lead'], { id: 'queued', source: { kind: 'user' } }), 'none')
  assert.ok(parseDesignStopAnswer(JSON.parse(JSON.stringify(body))) !== undefined, 'the answer passes the client parser')

  // Idempotent: nothing runs any more, nothing is stopped again.
  rt.calls.length = 0
  const again = (await stopDesign(rt.deps, 'lead')).body as DesignStopAnswer
  assert.deepEqual(rt.calls, [])
  assert.equal(again.root, 'already-finished')
  assert.deepEqual(again.helpers, [])
  assert.deepEqual(again.counts, { 'stopped': 0, 'already-finished': 3, 'stopping': 0, 'failed': 0 })
})

test('stop with only helpers running (the lead already stopped) stops the helpers and reports the lead as finished', async () => {
  const rt = runtime()
  rt.agent('lead', undefined, 'idle')
  rt.child('lead', 'c1', 'commander')
  const body = (await stopDesign(rt.deps, 'lead')).body as DesignStopAnswer
  assert.deepEqual(rt.calls, ['interrupt c1 user recorded=true'])
  assert.equal(body.root, 'already-finished')
  assert.deepEqual(body.helpers.map(h => h.outcome), ['stopped'])
})

test('a live helper not yet in a catalog is found by its ancestry', async () => {
  const rt = runtime()
  rt.agent('lead')
  rt.agent('fresh', 'lead')
  const status = (await designStatus(rt.deps, 'lead')).body as DesignStatusAnswer
  assert.deepEqual(status.active.map(h => [h.id, h.depth]), [['fresh', 1]])
  await stopDesign(rt.deps, 'lead')
  assert.ok(rt.calls.includes('interrupt fresh user recorded=true'))
})

test('honest outcomes: a refused interrupt is failed, one still running after the wait is stopping, never stopped', async () => {
  const rt = runtime()
  rt.agent('lead')
  rt.child('lead', 'c1', 'refuses')
  rt.child('lead', 'c2', 'slow')
  rt.refuse(['c1'])
  rt.ignore(['c2', 'lead'])
  const body = (await stopDesign(rt.deps, 'lead')).body as DesignStopAnswer
  const by = Object.fromEntries(body.helpers.map(h => [h.id, h]))
  assert.equal(by.c1!.outcome, 'failed')
  assert.match(by.c1!.error!, /refused c1/)
  assert.equal(by.c2!.outcome, 'stopping')
  assert.equal(body.root, 'stopping')
  assert.deepEqual(body.counts, { 'stopped': 0, 'already-finished': 0, 'stopping': 1, 'failed': 1 })
  // The status says what still runs.
  const status = (await designStatus(rt.deps, 'lead')).body as DesignStatusAnswer
  assert.equal(status.activeCount, 2)
  assert.equal(status.stopped, true)
})

test('only a conversation\'s own lead can be stopped: a helper id or an unknown id is refused and nothing stops', async () => {
  const rt = runtime()
  rt.agent('lead')
  rt.child('lead', 'c1')
  const helper = await stopDesign(rt.deps, 'c1')
  assert.equal(helper.status, 400)
  assert.equal((helper.body as { error: string }).error, 'not-a-root')
  const unknown = await stopDesign(rt.deps, 'nobody')
  assert.equal(unknown.status, 404)
  assert.deepEqual(rt.calls, [])
  assert.equal(rt.stops.isStopped('c1'), false)
  // A stored (not loaded) conversation is known through persistence.
  const stored = await designStatus({ ...rt.deps, persistence: { stat: async id => (id === 'old' ? { header: { id: 'old' } } : undefined) } }, 'old')
  assert.equal(stored.status, 200)
  const storedHelper = await designStatus({ ...rt.deps, persistence: { stat: async () => ({ header: { origin: 'subagent', parentSession: 'old' } }) } }, 'old-child')
  assert.equal(storedHelper.status, 400)
})

/** installDesignStop over a fake Host context: the route, the gate and the lift. */
function host() {
  const rt = runtime()
  let route: { path: string; methods: readonly string[]; fetch(request: Request): Promise<Response> } | undefined
  const listeners = new Map<string, (...args: any[]) => any>()
  const warnings: string[] = []
  const ctx = {
    logger: { warn: (...args: unknown[]) => { warnings.push(args.join(' ')) } },
    get: () => undefined,
    inject: (names: string[], callback: (child: any) => void) => {
      assert.deepEqual(names, ['connection', 'agents', 'subagents'])
      callback({
        connection: { fetch: { register: (r: typeof route) => { route = r; return async () => undefined } } },
        agents: rt.deps.agents,
        subagents: rt.deps.subagents,
        effect: (execute: () => () => void) => { execute() },
        on: (event: string, listener: (...args: any[]) => any) => { listeners.set(event, listener) },
      })
    },
  }
  installDesignStop(ctx as never, rt.stops)
  const post = async (body: unknown) => {
    const response = await route!.fetch(new Request(`http://127.0.0.1${DESIGN_STOP_PATH}`, { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body) }))
    return { status: response.status, body: await response.json() as any }
  }
  return { rt, route: () => route!, listeners, post, warnings }
}

test('the route: POST status and stop on the authenticated /api channel, refusals with their status', async () => {
  const h = host()
  assert.equal(h.route().path, '/api/os-optics.design-stop')
  assert.deepEqual(h.route().methods, ['POST'])
  assert.equal(DESIGN_STOP_ROUTE, 'api/os-optics.design-stop')
  h.rt.agent('lead')
  h.rt.child('lead', 'c1', 'commander')
  const status = await h.post({ action: 'status', rootSessionId: 'lead' })
  assert.equal(status.status, 200)
  assert.deepEqual([status.body.kind, status.body.rootRunning, status.body.activeCount, status.body.stopped], ['status', true, 1, false])
  const stop = await h.post({ action: 'stop', rootSessionId: 'lead' })
  assert.equal(stop.status, 200)
  assert.deepEqual([stop.body.kind, stop.body.root, stop.body.counts.stopped], ['stop', 'stopped', 1])
  assert.equal((await h.post('not json')).status, 400)
  assert.equal((await h.post({ action: 'archive', rootSessionId: 'lead' })).status, 400)
  assert.equal((await h.post({ action: 'stop', rootSessionId: '../etc' })).status, 400)
  assert.equal((await h.post({ action: 'stop', rootSessionId: 'c1' })).body.error, 'not-a-root')
})

test('the gate: a stopped tree enters no step, its claimed messages go back to the inbox; others pass', async () => {
  const h = host()
  const lead = h.rt.agent('lead', undefined, 'idle')
  h.rt.child('lead', 'c1', 'commander', 'idle')
  const other = h.rt.agent('other', undefined, 'idle')
  await h.post({ action: 'stop', rootSessionId: 'lead' })
  const preStep = h.listeners.get('agent/pre-step')!
  const inserted = h.listeners.get('agent/inbox/inserted')!
  let nextCalls = 0
  const next = async () => { nextCalls++; return { kind: 'enter', messages: [] } }
  // A helper's late report wakes the lead: rejected, and the report waits in the inbox.
  const report: Msg = { id: 'report-1', source: { kind: 'subagent-settled' } }
  assert.deepEqual(await preStep({ agent: lead, messages: [report], signal: new AbortController().signal }, next), { kind: 'reject' })
  assert.deepEqual(lead.inbox.nextTurn.map(m => m.id), ['report-1'])
  // The put-back insertion is not the user's message.
  inserted({ agent: lead, message: report })
  assert.equal(h.rt.stops.isStopped('lead'), true)
  // An aborted turn returns its own claim: not put back twice.
  const aborted = new AbortController()
  aborted.abort()
  assert.deepEqual(await preStep({ agent: lead, messages: [{ id: 'x', source: { kind: 'user' } }], signal: aborted.signal }, next), { kind: 'reject' })
  assert.deepEqual(lead.inbox.nextTurn.map(m => m.id), ['report-1'])
  // A helper of the stopped tree too.
  assert.deepEqual(await preStep({ agent: h.rt.agents.get('c1'), messages: [], signal: new AbortController().signal }, next), { kind: 'reject' })
  // An unrelated conversation is not touched.
  assert.deepEqual(await preStep({ agent: other, messages: [], signal: new AbortController().signal }, next), { kind: 'enter', messages: [] })
  assert.equal(nextCalls, 1)
  // The user's new message to the lead lifts the stop: the next step enters with the held report.
  inserted({ agent: lead, message: { id: 'user-2', source: { kind: 'user' } } })
  assert.equal(h.rt.stops.isStopped('lead'), false)
  assert.deepEqual(await preStep({ agent: lead, messages: [report], signal: new AbortController().signal }, next), { kind: 'enter', messages: [] })
  assert.deepEqual(h.warnings, [])
})

test('contract: requests and answers are validated', () => {
  assert.deepEqual(parseDesignStopRequest({ action: 'stop', rootSessionId: 'a1-b2' }), { action: 'stop', rootSessionId: 'a1-b2' })
  assert.equal(parseDesignStopRequest({ action: 'stop' }), undefined)
  assert.equal(parseDesignStopRequest({ action: 'stop', rootSessionId: 'a b' }), undefined)
  assert.equal(parseDesignStopRequest([]), undefined)
  assert.equal(parseDesignStopAnswer({ schema: 'os-optics.design-stop', v: 2, kind: 'status' }), undefined)
  assert.equal(parseDesignStopAnswer({ schema: 'os-optics.design-stop', v: 1, kind: 'status', rootSessionId: 'r', rootRunning: false,
    active: [{ id: 'c', depth: 0 }], activeCount: 1, stopped: false }), undefined)
  assert.equal(parseDesignStopAnswer({ schema: 'os-optics.design-stop', v: 1, kind: 'status', rootSessionId: 'r', rootRunning: false,
    active: [{ id: 'c', depth: 1 }], activeCount: 0, stopped: false }), undefined, 'a count below the named rows is refused')
})

// ---- the workbench ----

const status = (over: Partial<DesignStatusAnswer> = {}): DesignStatusAnswer => ({
  schema: 'os-optics.design-stop', v: 1, kind: 'status', rootSessionId: 'lead', rootRunning: false, active: [], activeCount: 0, stopped: false, ...over,
})
const stopAnswer = (counts: Partial<DesignStopAnswer['counts']>): DesignStopAnswer => ({
  schema: 'os-optics.design-stop', v: 1, kind: 'stop', rootSessionId: 'lead', root: 'stopped', helpers: [],
  counts: { 'stopped': 0, 'already-finished': 0, 'stopping': 0, 'failed': 0, ...counts }, stopped: true,
})

test('the bar shows only while helpers work or right after a stop; a solo conversation gets nothing', () => {
  assert.deepEqual(designStopView(undefined, undefined, false, false), HIDDEN)
  assert.deepEqual(designStopView(status({ rootRunning: true }), undefined, false, false), HIDDEN, 'solo: the runtime\'s Stop alone')
  const working = designStopView(status({ activeCount: 2, active: [{ id: 'c1', depth: 1, name: 'commander' }, { id: 'c2', depth: 1 }] }), undefined, false, false)
  assert.deepEqual(working, { state: 'working', rootSessionId: 'lead', rootRunning: false, activeCount: 2, names: ['commander'], busy: false, notStopped: 0, error: false })
  const left = designStopView(status({ activeCount: 1, stopped: true }), stopAnswer({ stopped: 1, stopping: 1 }), false, false)
  assert.equal(left.state === 'working' && left.notStopped, 1)
  assert.deepEqual(designStopView(status({ stopped: true }), stopAnswer({ stopped: 2 }), false, false), { state: 'stopped', rootSessionId: 'lead', stoppedHelpers: 2 })
  assert.deepEqual(designStopView(status({ stopped: true }), undefined, false, false), { state: 'stopped', rootSessionId: 'lead', stoppedHelpers: undefined })
  // Another conversation's stop answer is not this one's.
  assert.deepEqual(designStopView(status({ stopped: true }), { ...stopAnswer({ stopped: 2 }), rootSessionId: 'x' }, false, false),
    { state: 'stopped', rootSessionId: 'lead', stoppedHelpers: undefined })
})

test('the bar\'s words in English and Chinese, singular and plural', () => {
  const tEn = (k: keyof typeof designStopEn) => designStopEn[k]
  const tZh = (k: keyof typeof designStopZh) => designStopZh[k]
  const working = (n: number, rootRunning: boolean): DesignStopView => ({ state: 'working', rootSessionId: 'r', rootRunning, activeCount: n, names: [], busy: false, notStopped: 0, error: false })
  assert.equal(designStopText(working(1, false), tEn), '1 helper is still working')
  assert.equal(designStopText(working(3, false), tEn), '3 helpers are still working')
  assert.equal(designStopText(working(2, true), tEn), 'The lead and 2 helpers are working')
  assert.equal(designStopText(working(1, false), tZh), '还有 1 个协作助手在工作')
  assert.equal(designStopText({ state: 'stopped', rootSessionId: 'r', stoppedHelpers: 2 }, tEn), 'Whole design stopped: 2 helpers stopped. Send a message to continue.')
  assert.equal(designStopText({ state: 'stopped', rootSessionId: 'r', stoppedHelpers: undefined }, tZh), '整个设计已停止。发送消息即可继续。')
  assert.equal(designStopText(HIDDEN, tEn), '')
  // Both baselines carry every key, and the workbench dictionary has them.
  assert.deepEqual(Object.keys(designStopZh).sort(), Object.keys(designStopEn).sort())
  for (const key of Object.keys(designStopEn)) {
    assert.equal((en as Record<string, string>)[key], (designStopEn as Record<string, string>)[key])
    assert.equal((zh as Record<string, string>)[key], (designStopZh as Record<string, string>)[key])
  }
})

test('the client fingerprint covers the conversation\'s tree only', () => {
  const byId = {
    lead: { running: false }, c1: { origin: 'subagent', parentId: 'lead', running: true }, g1: { origin: 'subagent', parentId: 'c1' },
    other: { running: true }, side: { origin: 'side', parentId: 'lead', running: true },
  }
  assert.deepEqual(treeActivity('lead', byId, () => undefined), { key: 'lead|c1', running: true })
  assert.deepEqual(treeActivity('lead', byId, id => (id === 'g1' ? true : id === 'c1' ? false : undefined)), { key: 'lead|g1', running: true })
  assert.deepEqual(treeActivity(undefined, byId, () => undefined), { key: '', running: false })
})

const tick = () => new Promise(resolve => setTimeout(resolve, 5))
async function until(check: () => boolean): Promise<void> {
  for (let i = 0; i < 400 && !check(); i++) await tick()
  assert.ok(check())
}

test('the workbench reads the Host, stops on request and shows the outcome until the user writes again', async () => {
  const h = host()
  h.rt.agent('lead', undefined, 'idle')
  h.rt.child('lead', 'c1', 'commander')
  const bodies: unknown[] = []
  const fetcher = (async (input: string, init?: RequestInit) => {
    assert.equal(input, DESIGN_STOP_ROUTE)
    bodies.push(JSON.parse(String(init?.body)))
    return h.route().fetch(new Request(`http://127.0.0.1/${input}`, init))
  }) as unknown as typeof fetch
  const root = cell<string | undefined>('lead')
  const activity = cell({ key: 'lead|c1', running: true })
  const view = cell<DesignStopView>(HIDDEN)
  const bound = bindDesignStop({ fetcher, root, activity, activeMs: 10, idleMs: 1000 }, view)
  try {
    await until(() => view.getSnapshot().state === 'working')
    assert.deepEqual(view.getSnapshot(), { state: 'working', rootSessionId: 'lead', rootRunning: false, activeCount: 1, names: ['commander'], busy: false, notStopped: 0, error: false })
    const stopping = bound.stop()
    assert.equal((view.getSnapshot() as { busy: boolean }).busy, true)
    await stopping
    assert.deepEqual(view.getSnapshot(), { state: 'stopped', rootSessionId: 'lead', stoppedHelpers: 1 })
    assert.ok(bodies.some(b => (b as { action: string }).action === 'stop'))
    // The user writes to the lead: the stop is over and the bar goes away.
    h.listeners.get('agent/inbox/inserted')!({ agent: h.rt.agents.get('lead'), message: { id: 'u', source: { kind: 'user' } } })
    await until(() => view.getSnapshot().state === 'hidden')
    // Another conversation in focus: its own state (solo: nothing).
    h.rt.agent('solo')
    root.set('solo')
    await tick()
    assert.deepEqual(view.getSnapshot(), HIDDEN)
  } finally {
    bound.dispose()
  }
})

test('a failed stop request says so and keeps the button', async () => {
  let calls = 0
  const fetcher = (async (_input: string, init?: RequestInit) => {
    calls++
    const action = JSON.parse(String(init?.body)).action
    if (action === 'stop') return new Response('{}', { status: 503 })
    return Response.json(status({ activeCount: 1, active: [{ id: 'c1', depth: 1 }] }))
  }) as unknown as typeof fetch
  const view = cell<DesignStopView>(HIDDEN)
  const bound = bindDesignStop({ fetcher, root: cell<string | undefined>('lead'), activity: cell({ key: '', running: false }), activeMs: 1000 }, view)
  try {
    await until(() => view.getSnapshot().state === 'working')
    await bound.stop()
    const v = view.getSnapshot()
    assert.equal(v.state === 'working' && v.error, true)
    assert.ok(calls >= 3)
  } finally {
    bound.dispose()
  }
})
