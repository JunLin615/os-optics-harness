/**
 * "Stop all work in this conversation" (`src/design-stop.ts`, `src/design-stop-contract.ts`,
 * `src/client/design-stop.ts`, `src/client/DesignStopBar.tsx`): the Host record, gate and lift, the stop over a fake
 * runtime (membership, order, outcomes, idempotence, refusals), the route, and the workbench state and words. The
 * real runtime is exercised by `test/integration/design-stop.test.ts`.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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
        remove(id) {
          for (const queue of [a.inbox.nextTurn, a.inbox.nextStep]) {
            const at = queue.findIndex(m => m.id === id)
            if (at !== -1) { queue.splice(at, 1); return true }
          }
          return false
        },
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

test('a lead that the notice of its ended command wakes for a moment is reported as stopped', async () => {
  const rt = runtime()
  const lead = rt.agent('lead')
  let waits = 0
  lead.whenIdle = async () => {
    waits += 1
    if (waits > 1) return
    lead.status = 'running'
    setTimeout(() => { lead.status = 'idle' }, 5)
  }
  const answer = (await stopDesign({ ...rt.deps, settleMs: 2000 }, 'lead')).body as DesignStopAnswer
  assert.equal(answer.root, 'stopped')
})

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
  // An answer to a question left open is the user's word too, unless it was already waiting at the stop.
  stops.stop('lead', [], ['answer-1'])
  assert.equal(stops.observeInserted(['lead'], { id: 'answer-1', source: { kind: 'user-question-reply' } }), 'none')
  assert.equal(stops.observeInserted(['lead'], { id: 'answer-2', source: { kind: 'user-question-reply' } }), 'lifted')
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
  rt.deps.subagents.waitForTreeWork = async root => {
    await Promise.resolve()
    rt.calls.push('settle ' + root.id)
    return true
  }
  const body = (await stopDesign(rt.deps, 'lead')).body as DesignStopAnswer
  assert.deepEqual(rt.calls, ['interrupt c1 user recorded=true', 'settle lead'])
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

test('a helper that waits for the model is counted, in the answer, the view and the words', async () => {
  const rt = runtime()
  rt.agent('lead', undefined, 'idle')
  for (const id of ['c1', 'c2']) rt.child('lead', id)
  rt.child('lead', 'done', undefined, 'idle')
  const seen = async (waits: string[]) => {
    const answer = parseDesignStopAnswer((await designStatus({ ...rt.deps, waits: agent => waits.includes(agent.id) }, 'lead')).body) as DesignStatusAnswer
    const view = designStopView(answer, undefined, false, false)
    return [answer.waitingCount, designStopText(view, k => designStopEn[k]), designStopText(view, k => designStopZh[k])]
  }
  assert.deepEqual(await seen(['done']), [undefined, '2 helpers are still working', '还有 2 个协作助手在工作'])
  assert.deepEqual(await seen(['c1']), [1, '2 helpers are still working (1 helper waits for the model)', '还有 2 个协作助手在工作（其中 1 个协作助手在等待模型恢复）'])
  assert.deepEqual(await seen(['c1', 'c2']), [2, '2 helpers are waiting for the model', '2 个协作助手正在等待模型恢复'])
  rt.agent('lead')
  assert.deepEqual(await seen(['c1', 'c2']), [2, 'The lead and 2 helpers are working (2 helpers wait for the model)', '主助手和 2 个协作助手正在工作（其中 2 个协作助手在等待模型恢复）'])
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

test('a command moved to the background at its time limit is stopped; one started there on purpose keeps running and is counted', async () => {
  const rt = runtime()
  const log = (...calls: [callId: string, args: string, jobId?: string][]) => async (from = 0) => calls.flatMap(([callId, args, jobId]) => [
    { type: 'tool/call', data: { callId, name: 'bash', arguments: args } },
    ...(jobId === undefined ? [] : [{ type: 'job/registered', data: { jobId, toolCall: { callId } } }]),
  ]).slice(from)
  const started = '{"command":"os-optics-kit view","run_in_background":true}'
  const ordinary = '{"command":"python optimize.py"}'
  // `c1` numbers its calls anew in every turn: the job belongs to the call just before it.
  Object.assign(rt.agent('lead').session, { readEvents: log(['call_0', started, 'view'], ['call_1', '{oops', 'odd']) })
  Object.assign(rt.child('lead', 'c1').session, { readEvents: log(['call_0', started], ['call_0', ordinary, 'moved'], ['call_1', ordinary, 'stuck']) })
  rt.agent('other')
  const jobs = [
    { id: 'view', kind: 'bash', owner: 'lead', status: 'running' }, { id: 'odd', kind: 'bash', owner: 'lead', status: 'running' },
    { id: 'moved', kind: 'bash', owner: 'c1', status: 'running' }, { id: 'stuck', kind: 'pwsh', owner: 'c1', status: 'running' },
    { id: 'old', kind: 'bash', owner: 'c1', status: 'completed' }, { id: 'nobody', kind: 'bash', status: 'running' },
    { id: 'foreign', kind: 'bash', owner: 'other', status: 'running' },
  ]
  const killed: string[] = []
  const deps: StopDeps = { ...rt.deps, jobs: {
    list: caller => jobs.filter(j => j.owner === undefined || j.owner === caller),
    kill: (id, caller) => {
      if (id === 'stuck') throw new Error('refused')
      killed.push(`${caller} ${id}`)
      jobs.find(j => j.id === id)!.status = 'killed'
    },
  } }
  assert.equal((await stopDesign(deps, 'lead')).status, 200)
  assert.deepEqual(killed, ['c1 moved'])
  const after = (await designStatus(deps, 'lead')).body
  assert.equal((after as DesignStatusAnswer).backgroundJobs, 3)
  const view = designStopView(parseDesignStopAnswer(after) as DesignStatusAnswer, undefined, false, false)
  assert.equal((view as { backgroundJobs?: number }).backgroundJobs, 3, 'the bar says so')
})

test('a Viewer that is open keeps running however it was started; a command that has not come to its Viewer yet is stopped', async () => {
  const page = '{"kind":"viewer","url":"http://127.0.0.1:40123/"}\n'
  const rows: [id: string, kind: 'bash' | 'pwsh', command: string, output: string, stopped: boolean][] = [
    ['kit', 'bash', 'os-optics-kit view run --no-open', page, false],
    ['quiet', 'bash', 'cd lens && os-optics-kit view run > view.log 2>&1', '', false],
    ['windows', 'pwsh', '& "C:\\kit\\os-optics-kit.exe" view run', '', false],
    ['variable', 'bash', 'K="uv run os-optics-kit"; $K view run > view.log', '', false],
    ['windows-variable', 'pwsh', "$kit = 'C:\\kit\\os-optics-kit.exe'; & $kit view run", '', false],
    ['demo', 'bash', 'os-optics-kit live demo --no-open', '{"status":"READY","url":"http://127.0.0.1:40125/"}', false],
    ['live-run', 'bash', 'os-optics-kit live run p.json --out-dir r', '', true],
    ['engine', 'bash', 'os-optics project run p.json --out-dir r && os-optics view r', '{"view_kind": "optical", "url": "http://127.0.0.1:40124/x/"}', false],
    ['calculating', 'bash', 'os-optics project run p.json --out-dir r && os-optics view r', 'running', true],
    ['other-url', 'bash', 'python serve.py', page, true],
    ['named', 'bash', 'grep -r "os-optics-kit view" .', '', true],
  ]
  const rt = runtime()
  Object.assign(rt.agent('lead').session, { readEvents: async (from = 0) => rows.flatMap(([id, kind, command]) => [
    { type: 'tool/call', data: { callId: id, arguments: JSON.stringify({ command }) } },
    { type: 'job/registered', data: { jobId: id, kind, toolCall: { callId: id } } },
  ]).slice(from) })
  const killed: string[] = []
  await stopDesign({ ...rt.deps, jobs: {
    list: () => rows.map(([id, kind]) => ({ id, kind, owner: 'lead', status: 'running' })),
    kill: (id) => { killed.push(id) },
    readAt: id => ({ chunks: [{ text: rows.find(row => row[0] === id)![3] }] }),
  } }, 'lead')
  assert.deepEqual(killed, rows.filter(row => row[4]).map(row => row[0]))
})

test('a command of a lead that works alone counts once the shell tool moved it to the background, and the log is read only once', async () => {
  const rt = runtime()
  const events: { type: string; data: unknown; surfaceOp?: unknown }[] = []
  const reads: number[] = []
  const lead = rt.agent('lead')
  Object.assign(lead.session, { readEvents: async (from = 0) => { reads.push(from); return events.slice(from) } })
  const jobs: { id: string; kind: string; owner: string; status: string }[] = []
  const output = new Map<string, string>()
  const start = (callId: string, id: string, args: object) => {
    events.push({ type: 'tool/call', data: { callId, name: 'bash', arguments: JSON.stringify(args) } }, { type: 'job/registered', data: { jobId: id, kind: 'bash', toolCall: { callId } } })
    jobs.push({ id, kind: 'bash', owner: 'lead', status: 'running' })
  }
  const returns = (callId: string, surfaceOp: unknown = 'append') => { events.push({ type: 'tool/result', surfaceOp, data: { message: { toolCallId: callId } } }) }
  const end = (id: string) => { jobs.splice(jobs.findIndex(job => job.id === id), 1); events.push({ type: 'job/settled', data: { jobId: id } }) }
  const deps: StopDeps = { ...rt.deps, jobs: { list: () => jobs, kill: (id) => { end(id) }, readAt: id => ({ chunks: [{ text: output.get(id) ?? '' }] }) } }
  const seen = async () => ((await designStatus(deps, 'lead')).body as DesignStatusAnswer).movedCommands
  // Nothing runs: the log is not read at all.
  events.push(...Array.from({ length: 50 }, () => ({ type: 'assistant/message', data: {} })))
  assert.deepEqual([await seen(), reads], [undefined, []])
  // An ordinary call of the turn, also while an old result with the same call id is put into another form.
  start('call_0', 'moved', { command: 'os-optics-kit optimize s.json' })
  returns('call_0', { op: 'replace' })
  assert.equal(await seen(), undefined)
  returns('call_0')
  assert.equal(await seen(), 1)
  lead.status = 'idle'
  const [one, two] = await Promise.all([seen(), seen()])
  assert.deepEqual([one, two, reads.slice(-2)], [1, 1, [events.length, events.length]])
  assert.equal(reads.filter(from => from === 0).length, 1, 'only what was added since is read')
  // Started in the background on purpose, and an open Viewer.
  start('call_1', 'purpose', { command: 'python serve.py', run_in_background: true })
  returns('call_1')
  start('call_1', 'view', { command: 'os-optics-kit view run' })
  returns('call_1')
  start('call_2', 'run-and-view', { command: 'os-optics project run p.json --out-dir r && os-optics view r' })
  returns('call_2')
  assert.equal(await seen(), 2, 'it still calculates')
  output.set('run-and-view', '{"url": "http://127.0.0.1:40124/x/"}')
  assert.equal(await seen(), 1)
  end('moved')
  assert.equal(await seen(), undefined)
  // The button ends it.
  start('call_3', 'again', { command: 'python optimize.py' })
  returns('call_3')
  assert.equal(await seen(), 1)
  await stopDesign(deps, 'lead')
  const after = parseDesignStopAnswer((await designStatus(deps, 'lead')).body) as DesignStatusAnswer
  assert.deepEqual([after.movedCommands, after.backgroundJobs, after.stopped], [undefined, 3, true])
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
  installDesignStop(ctx as never, rt.stops, {})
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

test('the gate holds lead messages, ends late helper assignments and lets other trees pass', async () => {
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
  // A helper accepted during stop must not park its assignment for a later wake.
  const helper = h.rt.agents.get('c1')!
  const task = { id: 'late', source: { kind: 'agent-message' } }
  assert.deepEqual(await preStep({ agent: helper, messages: [task], signal: new AbortController().signal }, next), { kind: 'reject' })
  assert.deepEqual(helper.inbox.nextTurn, [])
  // An unrelated conversation is not touched.
  assert.deepEqual(await preStep({ agent: other, messages: [], signal: new AbortController().signal }, next), { kind: 'enter', messages: [] })
  assert.equal(nextCalls, 1)
  // The user's new message to the lead lifts the stop: the next step enters with the held report.
  inserted({ agent: lead, message: { id: 'user-2', source: { kind: 'user' } } })
  assert.equal(h.rt.stops.isStopped('lead'), false)
  assert.deepEqual(await preStep({ agent: lead, messages: [report], signal: new AbortController().signal }, next), { kind: 'enter', messages: [] })
  assert.deepEqual(h.warnings, [])
})

test('only the stopped helper claim is cancelled, at idle or on resume of an older session', async () => {
  const task = { id: 'task', source: { kind: 'user' } }
  const queued = { id: 'queued', source: { kind: 'user' } }
  const fresh = { id: 'fresh', source: { kind: 'user' } }
  const splice = (start: number, inserted: Msg[], removedCount = 0) => ({
    type: 'agent/inbox/spliced', data: { target: 'next-turn', start, inserted, removedCount },
  })
  for (const source of ['startup', 'resume']) {
    for (const cause of ['user', 'parent', 'disposed']) {
      const h = host()
      const agent = h.rt.agent('worker', 'lead')
      const events = [
        splice(0, [task, queued]), { type: 'turn/start' }, splice(0, [], 1),
        splice(1, [fresh]), splice(0, [task]),
        { type: 'turn/end', data: { reason: { kind: 'aborted', reason: { kind: cause } } } },
      ]
      agent.session.readEvents = async () => [...events, { type: 'session/end-seed', data: {} }]
      agent.inbox.nextTurn.push(task, queued, fresh)
      h.rt.stops.stop('lead', [agent.id], [queued.id])
      await h.listeners.get('agent/created')!({ agent, source })
      if (source === 'startup') {
        for (const event of events.slice(0, -1)) h.listeners.get('session/event')!(agent.session, event)
        h.listeners.get('agent/inbox/inserted')!({ agent, message: task })
        assert.equal(h.rt.stops.gate([agent.id]), 'reject', 'the returned claim is not new user input')
        h.listeners.get('session/event')!(agent.session, events.at(-1))
        assert.equal(agent.inbox.nextTurn.length, 3)
        h.listeners.get('agent/status')!({ agent, status: 'idle' })
      }
      assert.deepEqual(agent.inbox.nextTurn, cause === 'disposed' ? [task, queued, fresh] : [queued, fresh])
    }
  }
})

test('a restored helper cancels the old returned task before admitting a new status request', async () => {
  const task = { id: 'original', source: { kind: 'user' } }
  const status = { id: 'status', source: { kind: 'user' } }
  for (const inherited of [false, true]) {
    const h = host()
    const agent = h.rt.agent('worker', 'lead', 'idle')
    // Legacy helper events 6–11. DSH has already appended the marker when agent/created runs.
    agent.session.readEvents = async () => [
      { type: 'agent/inbox/spliced', data: { target: 'next-turn', start: 0, inserted: [task] } },
      { type: 'turn/start' },
      { type: 'agent/inbox/spliced', data: { target: 'next-turn', start: 0, removedCount: 1, inserted: [] } },
      { type: 'agent/inbox/spliced', data: { target: 'next-turn', start: 0, inserted: [task] } },
      { type: 'turn/end', data: { reason: { kind: 'aborted', reason: { kind: 'user' } } } },
      { type: 'session/end-seed', data: inherited ? { inherited: true } : {} },
    ]
    agent.inbox.nextTurn.push(task)
    await h.listeners.get('agent/created')!({ agent, source: 'resume' })
    agent.inbox.nextTurn.push(status)
    assert.deepEqual(agent.inbox.nextTurn, inherited ? [task, status] : [status])
  }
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
  // A command that went on in the background, whatever the lead does.
  for (const rootRunning of [true, false]) {
    const command = designStopView(status({ rootRunning, movedCommands: 1 }), undefined, false, false)
    assert.deepEqual([command.state, designStopText(command, k => designStopEn[k]), designStopText(command, k => designStopZh[k])],
      ['working', '1 command is still running in the background', '还有 1 个命令在后台运行'])
  }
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
  assert.equal(designStopText({ ...working(0, true), commands: 2 } as DesignStopView, tEn), '2 commands are still running in the background')
  assert.equal(designStopText({ ...working(0, false), busy: true } as DesignStopView, tEn), 'Stopping…')
  assert.equal(designStopText({ state: 'stopped', rootSessionId: 'r', stoppedHelpers: 2 }, tEn), 'All work in this conversation stopped: 2 helpers stopped. Send a message to continue.')
  assert.equal(designStopText({ state: 'stopped', rootSessionId: 'r', stoppedHelpers: 1 }, tZh), '本对话的全部工作已停止：已停止 1 个协作助手。发送消息即可继续。')
  assert.equal(designStopText({ state: 'stopped', rootSessionId: 'r', stoppedHelpers: undefined }, tEn), 'All work in this conversation stopped. Send a message to continue.')
  assert.equal(designStopText({ state: 'stopped', rootSessionId: 'r', stoppedHelpers: undefined }, tZh), '本对话的全部工作已停止。发送消息即可继续。')
  // The button names what it stops: the conversation's work, its lead and helpers (harness#53, decided 2026-12-20).
  assert.deepEqual([designStopEn['stop.whole'], designStopZh['stop.whole']], ['Stop all work in this conversation', '停止本对话的全部工作'])
  assert.deepEqual([designStopEn['stop.wholeShort'], designStopZh['stop.wholeShort']], ['Stop all', '全部停止'])
  for (const dictionary of [designStopEn, designStopZh]) {
    // The pill's accessible name starts with the label it shows (WCAG 2.5.3, Label in Name).
    assert.ok(dictionary['stop.wholePill'].startsWith(dictionary['stop.wholeShort']))
    for (const [key, text] of Object.entries(dictionary)) assert.doesNotMatch(text, /whole design|整个设计/i, key)
  }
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
    // The Host's durable record says since when (an additive field the view carries for the run status).
    const { stoppedAt, ...rest } = view.getSnapshot() as { stoppedAt?: string }
    assert.deepEqual(rest, { state: 'stopped', rootSessionId: 'lead', stoppedHelpers: 1 })
    assert.match(String(stoppedAt), /^\d{4}-\d\d-\d\dT/)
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

test('a stop in flight belongs to its conversation: another one opened meanwhile shows its own state', async () => {
  let answerStop: (r: Response) => void = () => undefined
  const stops: string[] = []
  const fetcher = (async (_input: string, init?: RequestInit) => {
    const { action, rootSessionId } = JSON.parse(String(init?.body))
    if (action === 'stop') { stops.push(rootSessionId); return await new Promise<Response>((resolve) => { answerStop = resolve }) }
    return Response.json(status({ rootSessionId, ...(rootSessionId !== 'solo' ? { activeCount: 1, active: [{ id: 'c1', depth: 1 }] } : {}) }))
  }) as unknown as typeof fetch
  const view = cell<DesignStopView>(HIDDEN)
  const root = cell<string | undefined>('lead')
  const bound = bindDesignStop({ fetcher, root, activity: cell({ key: '', running: false }), activeMs: 1000 }, view)
  try {
    await until(() => view.getSnapshot().state === 'working')
    const stopping = bound.stop()
    root.set('solo')
    await bound.refresh()
    assert.deepEqual(view.getSnapshot(), HIDDEN)
    answerStop(new Response('{}', { status: 503 }))
    await stopping
    assert.deepEqual(view.getSnapshot(), HIDDEN)
    // Back on it: the stop that failed meanwhile is said.
    root.set('lead')
    await until(() => view.getSnapshot().state === 'working')
    assert.equal((view.getSnapshot() as { error: boolean }).error, true)
    // Back on it before the answer: still stopping, and not asked twice.
    const again = bound.stop()
    root.set('solo')
    root.set('lead')
    await until(() => view.getSnapshot().state === 'working')
    assert.equal((view.getSnapshot() as { busy: boolean }).busy, true)
    await bound.stop()
    assert.deepEqual(stops, ['lead', 'lead'])
    answerStop(new Response('{}', { status: 503 }))
    await again
    assert.equal((view.getSnapshot() as { busy: boolean }).busy, false)
    assert.equal((view.getSnapshot() as { error: boolean }).error, true)
    // The failure is the first conversation's own: not shown on another one, still there on the way back.
    root.set('busy')
    await until(() => view.getSnapshot().state === 'working')
    assert.equal((view.getSnapshot() as { error: boolean }).error, false)
    root.set('lead')
    await until(() => view.getSnapshot().state === 'working')
    assert.equal((view.getSnapshot() as { error: boolean }).error, true)
  } finally {
    bound.dispose()
  }
})

// ---- Harness #38: the stop is durable, "Stop and archive" is a stop, and the status says since when

test('the record is durable: a restart (a new Host process) still holds the stop, its time, and the put-back messages', async () => {
  const { mkdtempSync, readFileSync, existsSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { designStopsFile, DESIGN_STOPS_SCHEMA } = await import('../../src/design-stop.ts')
  const data = mkdtempSync(join(tmpdir(), 'oso-stops-'))
  const file = designStopsFile({ OS_OPTICS_DATA_DIR: data })!
  assert.equal(file, join(data, 'oso', 'run', 'design-stops.json'))
  assert.equal(designStopsFile({}), undefined)
  assert.equal(designStopsFile({ OS_OPTICS_DATA_DIR: 'relative' }), undefined)
  let t = 1_765_000_000_000
  const first = new DesignStops(() => t)
  first.persistTo(file)
  first.stop('lead', ['c1'], ['q1'])
  first.remember('lead', ['q2'])
  first.stop('other-root', [], [])
  const doc = JSON.parse(readFileSync(file, 'utf8'))
  assert.equal(doc.schema, DESIGN_STOPS_SCHEMA)
  assert.deepEqual(doc.stops.lead, { at: t, members: ['c1'], known: ['q1', 'q2'], allowed: [] })
  // The next process reads it back.
  t += 5000
  const second = new DesignStops(() => t)
  second.persistTo(file)
  assert.equal(second.isStopped('lead'), true)
  assert.equal(second.stoppedAt('lead'), 1_765_000_000_000)
  assert.equal(second.gate(['c1', 'lead']), 'reject')
  assert.equal(second.observeInserted(['lead'], { id: 'q2', source: { kind: 'user' } }), 'none', 'a put-back message is not new')
  // A stop is per conversation (root): another conversation, even of the same design, is untouched by its lift.
  assert.equal(second.observeInserted(['lead'], { id: 'new', source: { kind: 'user' } }), 'lifted')
  assert.equal(second.isStopped('other-root'), true)
  const third = new DesignStops()
  third.persistTo(file)
  assert.equal(third.isStopped('lead'), false)
  assert.equal(third.isStopped('other-root'), true)
  // An unreadable file is no record (and is replaced on the next change); a write failure is only reported.
  const broken = join(data, 'broken.json')
  const { writeFileSync } = await import('node:fs')
  writeFileSync(broken, '{nope')
  const fourth = new DesignStops()
  fourth.persistTo(broken)
  assert.equal(fourth.empty, true)
  const warned: string[] = []
  const fifth = new DesignStops()
  fifth.persistTo(join(broken, 'not-a-folder', 'x.json'), m => { warned.push(m) })
  fifth.stop('x', [], [])
  assert.equal(fifth.isStopped('x'), true, 'kept in memory')
  assert.match(warned.at(-1) ?? '', /could not be written/)
  assert.equal(existsSync(join(broken, 'not-a-folder')), false)
})

test('two processes on one data folder keep each other\'s stops', (t) => {
  const data = mkdtempSync(join(tmpdir(), 'oso-stops-'))
  t.after(() => { rmSync(data, { recursive: true, force: true }) })
  const file = join(data, 'design-stops.json')
  const onDisk = (): string[] => Object.keys((JSON.parse(readFileSync(file, 'utf8')) as { stops: object }).stops).sort()
  const [workbench, headless] = [new DesignStops(), new DesignStops()]
  workbench.persistTo(file)
  headless.persistTo(file)
  workbench.stop('a', ['a1'], [])
  headless.stop('b', [], [])
  assert.deepEqual(onDisk(), ['a', 'b'])
  workbench.stop('c', [], [])
  assert.deepEqual(onDisk(), ['a', 'b', 'c'])
  // Lifted where it runs: the other process neither brings it back nor loses its own.
  assert.equal(headless.lift('b'), true)
  workbench.addMembers('a', ['a2'])
  assert.deepEqual(onDisk(), ['a', 'c'])
  assert.equal(workbench.isStopped('b'), false)
  // An unreadable file takes nothing away from the process that writes next.
  writeFileSync(file, '{nope')
  workbench.remember('a', ['q'])
  assert.deepEqual(onDisk(), ['a', 'c'])
})

test('the status says since when a conversation is stopped; the answer parser keeps that additive field', async () => {
  const rt = runtime()
  rt.agent('lead', undefined, 'idle')
  const t = Date.UTC(2026, 11, 17, 10, 0, 0)
  const stops = new DesignStops(() => t)
  const deps = { ...rt.deps, stops }
  const before = await designStatus(deps, 'lead')
  assert.equal((before.body as DesignStatusAnswer).stoppedAt, undefined)
  stops.stop('lead', [], [])
  const after = await designStatus(deps, 'lead')
  assert.equal((after.body as DesignStatusAnswer).stopped, true)
  assert.equal((after.body as DesignStatusAnswer).stoppedAt, '2026-12-17T10:00:00.000Z')
  assert.equal((parseDesignStopAnswer(after.body) as DesignStatusAnswer).stoppedAt, '2026-12-17T10:00:00.000Z')
  const base = { schema: 'os-optics.design-stop', v: 1, kind: 'status', rootSessionId: 'lead', rootRunning: false, active: [], activeCount: 0 }
  assert.equal((parseDesignStopAnswer({ ...base, stopped: true, stoppedAt: 'soon' }) as DesignStatusAnswer).stoppedAt, undefined)
  assert.equal((parseDesignStopAnswer({ ...base, stopped: false, stoppedAt: '2026-12-17T10:00:00Z' }) as DesignStatusAnswer).stoppedAt, undefined)
  assert.equal((parseDesignStopAnswer({ ...base, stopped: false }) as DesignStatusAnswer).stopped, false, 'an older Host: unchanged')
})

test('"Stop and archive" (workspace/session-stop) records a stop of the conversation that outlives the undo; the user\'s message lifts it', async () => {
  const h = host()
  h.rt.agent('lead', undefined, 'idle')
  h.rt.child('lead', 'c1', 'commander')
  h.rt.agents.get('lead')!.inbox.nextTurn.push({ id: 'held', source: { kind: 'user' } })
  const sessionStop = h.listeners.get('workspace/session-stop')!
  await sessionStop({ sessionIds: ['lead'] })
  assert.equal(h.rt.stops.isStopped('lead'), true)
  assert.deepEqual(h.rt.calls, [], 'the runtime stops the work itself; the record only holds it')
  assert.equal(h.rt.stops.gate(['c1', 'lead']), 'reject')
  // A helper's own id, or an unknown one, records nothing and never throws.
  await sessionStop({ sessionIds: ['c1'] })
  await sessionStop({ sessionIds: ['nobody'] })
  // A deletion names its whole set in one request, root first; only the root is recorded.
  await sessionStop({ sessionIds: ['c1', 'nobody'] })
  assert.equal(h.rt.stops.isStopped('c1'), false)
  assert.equal(h.rt.stops.isStopped('c1'), false)
  assert.equal(h.rt.stops.isStopped('nobody'), false)
  // Undo archive: no listener changes it; the status still says stopped (Harness #38: never "completed").
  const status = await h.post({ action: 'status', rootSessionId: 'lead' })
  assert.equal(status.body.stopped, true)
  assert.equal(typeof status.body.stoppedAt, 'string')
  // The message that was queued at the stop is not the user's new one; a new one lifts the stop.
  const inserted = h.listeners.get('agent/inbox/inserted')!
  inserted({ agent: h.rt.agents.get('lead'), message: { id: 'held', source: { kind: 'user' } } })
  assert.equal(h.rt.stops.isStopped('lead'), true)
  inserted({ agent: h.rt.agents.get('lead'), message: { id: 'new', source: { kind: 'user' } } })
  assert.equal(h.rt.stops.isStopped('lead'), false)
  // A second session-stop of an already stopped conversation keeps its record (and its time).
  h.rt.stops.stop('lead', [], [])
  const at = h.rt.stops.stoppedAt('lead')
  await sessionStop({ sessionIds: ['lead'] })
  assert.equal(h.rt.stops.stoppedAt('lead'), at)
  // A deletion for good drops the record.
  const deleted = host()
  deleted.rt.agent('gone', undefined, 'idle')
  await deleted.listeners.get('workspace/session-stop')!({ sessionIds: ['gone'] })
  assert.equal(deleted.rt.stops.isStopped('gone'), true)
  deleted.listeners.get('workspace/session-deleted')!({ sessionIds: ['gone'] })
  assert.equal(deleted.rt.stops.isStopped('gone'), false)
  // A failing runtime lookup is only logged.
  const broken = host()
  broken.rt.deps.subagents.listDescendants = async () => { throw new Error('gone') }
  broken.rt.agent('lead', undefined, 'idle')
  await broken.listeners.get('workspace/session-stop')!({ sessionIds: ['lead'] })
  assert.equal(broken.rt.stops.isStopped('lead'), true, 'membersOf tolerates an unreadable catalog')
})
