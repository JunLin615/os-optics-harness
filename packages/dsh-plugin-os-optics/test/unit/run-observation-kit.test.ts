/**
 * The Kit bridge. `fixtures/run-observation` holds one neutral run, the delivery ledger that the Kit wrote from its plan
 * and the Kit's replay of it (Kit commit in the README there). OS_OPTICS_KIT_DELIVERY="COMMAND ARG ..." also replays
 * the ledger with a real Kit.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { ledgerWork, membershipReference, nextSubmission, planSubmissions, reconcile, resolveSubmission, type LedgerDocument } from '../../src/run-observation/kit-bridge.ts'
import { foldStream, readRun } from '../../src/run-observation/replay.ts'
import { report } from '../../src/run-observation/report.ts'
import { INPUT, RUN, boundary, event, receipt, runOf, signal } from '../support/observed-run.ts'

const FIXTURES = new URL('../fixtures/run-observation/', import.meta.url)
const CLI = fileURLToPath(new URL('../../src/run-observation/cli.ts', import.meta.url))
const path = (name: string): string => fileURLToPath(new URL(name, FIXTURES))
const load = (name: string): any => JSON.parse(readFileSync(path(name), 'utf8'))
const run = () => readRun(readFileSync(path('run.json'), 'utf8'))
const ledger = (): LedgerDocument & Record<string, any> => load('ledger.json')
const plans = (events: readonly unknown[], over = {}) => {
  const plan = planSubmissions(runOf(events, over), { ledgerJobs: ['job-1'] })
  return { sent: plan.submissions.map(item => `${item.action}:${item.source_id}`), held: plan.withheld.map(item => `${item.reason}:${item.source_id}`), plan }
}
const at = (source_id: string, causes: string[] = []) => ({ source_id, causes })
const cli = (...args: string[]) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' })

test('only a ledger with an assignment receives record hashes and job attribution', () => {
  const attribution = { action: 'read1', operation: 'tolerance-sampling', origin: 'team', design_sha256: INPUT }
  const stream = runOf([
    event('delegate', { post: 'executor', task_id: 't1' }, { actor: 'root', role: 'lead', ...at('task') }),
    event('decision', { decision: 'd1', task_id: 't1' }, { actor: 'ex', role: 'executor', ...at('decision', ['task']) }),
    event('job', { job: 'job-9', kind: 'optics', input_sha256: INPUT, task_id: 't1', attribution },
      { actor: 'ex', role: 'executor', ...at('job', ['decision']) }),
    event('record', { kind: 'brief', sha256: INPUT }, { actor: 'sec', role: 'secretary' }),
  ])
  const planned = (assigned: boolean, action: string) => planSubmissions(stream, { assigned }).submissions.find(row => row.action === action)?.data
  assert.deepEqual(planned(true, 'job')?.attribution, attribution)
  assert.deepEqual(planned(true, 'record'), { kind: 'brief', sha256: INPUT })
  assert.equal(planned(false, 'job')?.attribution, undefined)
  assert.equal(planned(false, 'record'), undefined)
})

test('the plan of the recorded run is what the Kit committed', () => {
  const document = ledger()
  const plan = planSubmissions(run(), ledgerWork(document))
  const { committed, pending } = reconcile(plan, document)
  assert.deepEqual([pending, plan.withheld], [[], []])
  assert.equal(committed.size, plan.submissions.length)
  assert.ok(document.events.some(item => item.action === 'add' && item.accepted), 'an edit by the designer lies between them')
})

test('an interruption after any commit continues with the next one and repeats none', () => {
  const document = ledger()
  const plan = planSubmissions(run(), ledgerWork(document))
  const host = document.events.filter(item => item.instance === 'host-1')
  for (let count = 0; count <= host.length; count++) {
    const cut = count === 0 ? document.events.indexOf(host[0]!) : document.events.indexOf(host[count - 1]!) + 1
    const partial = { ...document, events: document.events.slice(0, cut) }
    const { pending, committed, ledgerRunId } = reconcile(plan, partial)
    assert.equal(pending.length, host.length - count)
    if (!pending[0]) continue
    const next = resolveSubmission(pending[0], committed, ledgerRunId)
    assert.deepEqual([next.action, next.data], [host[count]!.action, host[count]!.args])
    assert.deepEqual(next.causes, host[count]!.causes)
  }
})

test('a ledger that says something else is refused', () => {
  const document = ledger()
  const plan = planSubmissions(run(), ledgerWork(document))
  const change = (edit: (host: any[], events: any[]) => void) => { const copy = structuredClone(document) as any; edit(copy.events.filter((item: any) => item.instance === 'host-1'), copy.events); return copy }
  assert.throws(() => reconcile(plan, change(host => { host[0].args.user_us++ })), { code: 'LEDGER_DIVERGED' })
  assert.throws(() => reconcile(plan, change((host, events) => { events.push({ ...host[0], id: 'd'.repeat(64) }) })), { code: 'LEDGER_DIVERGED' })
  assert.throws(() => reconcile(plan, { events: [] }), { code: 'LEDGER_INVALID' })
})

test('membership comes from the Kit replay by reference', () => {
  const view = load('replay.json')
  const reference = membershipReference(view, report(foldStream(run())), run().header.budget_us)
  assert.deepEqual(reference.differences, [])
  assert.equal(reference.head, ledger().head)
  for (const [cut, item] of Object.entries(reference.cuts)) {
    assert.deepEqual([item.seq, item.members], [view.snapshots[cut].seq, view.snapshots[cut].keys.length], cut)
  }
  // The edit at 60 % of the budget is not in force at 50 %.
  assert.deepEqual([reference.cuts['50']!.members, reference.cuts['60']!.members, reference.cuts['100']!.members], [1, 2, 2])
  assert.ok(!JSON.stringify(reference).includes(view.keys[0]), 'no member is copied')
  assert.deepEqual(membershipReference({ ...view, stop: 'fatal_fault', spent_us: 1 }, report(foldStream(run())), run().header.budget_us).differences, ['stop', 'spent_us'])
  // The cuts are shares of the ledger's budget, so a run with another one is no agreed run.
  for (const budget of [80_000, null]) assert.deepEqual(membershipReference(view, report(foldStream(run())), budget).differences, ['budget_us'])
  assert.throws(() => membershipReference({ status: 'FAILED' }, report(foldStream(run())), run().header.budget_us), { code: 'REPLAY_INVALID' })
})

test('denials and diagnostics never become ledger events, and causes pass through them', () => {
  const { plan, held } = plans([
    event('call-start', { call: 'c1', model: 'mock', started_us: 1 }, { ...at('call'), actor: 'lead-1', role: 'lead' }),
    event('authorize', { operation: 'ask_user_question', allowed: false, code: 'USER_UNAVAILABLE' }, at('deny', ['call'])),
    signal('request', 'q1', {}, at('ask', ['deny'])),
    event('remove', { key: INPUT }, at('edit')),
    event('job', { job: 'job-9', kind: 'optics', input_sha256: INPUT }, { ...at('job', ['deny']), actor: 'lead-1', role: 'lead' }),
    event('receipt', { ...receipt('running', 5).args, job: 'job-9' }, at('r9')),
  ])
  assert.deepEqual(plan.submissions.map(item => [item.source_id, item.authority, item.causes]), [['call', 'actor', []], ['ask', 'host', ['call']]])
  assert.deepEqual(held, ['MEMBERSHIP_OWNER:edit', 'DECISION_MISSING:job', 'JOB_UNCOMMITTED:r9'])
})

test('after the stop only late accounting and one settlement remain', () => {
  const { sent, held } = plans([
    receipt('running', 1100, {}, at('limit')), boundary({ pending: true }, at('b1')), receipt('cancelled', 1150, {}, at('final')),
    boundary({ hard: true }, at('b2')), boundary({ hard: true }, at('b3')), event('settle', { pending: false }, at('s2')),
  ], { meter: 'host' })
  assert.deepEqual(sent, ['receipt:limit', 'receipt:final', 'settle:b2'])
  assert.deepEqual(held, ['AFTER_STOP:b1', 'AFTER_STOP:b3', 'ALREADY_RECONCILED:s2'])
})

test('of the live counters of a job the ledger needs the last one before another event', () => {
  const live = (cpu: number, id: string, job = 'job-1') => receipt('running', cpu, { job, execution: `exec-${job}` }, at(id))
  const needed = (events: readonly unknown[], held: string[] = []) => {
    const plan = planSubmissions(runOf(events), { ledgerJobs: ['job-1', 'job-2'] })
    const ledger: LedgerDocument = { head: '', events: [{ id: 'i0', action: 'init', args: { config: { run_id: 'ledger-run' } } }, ...plan.submissions.filter(item => held.includes(item.source_id))
      .map(item => ({ id: item.source_id, action: 'receipt', args: { ...item.data, run_id: 'ledger-run' } }))].map(item => ({ instance: 'host-1', accepted: true, causes: [], ...item })) }
    const { pending, committed } = reconcile(plan, ledger)
    assert.equal(committed.size, held.length)
    return pending.map(item => item.source_id)
  }
  const events = [live(10, 'a1'), live(10, 'b1', 'job-2'), live(20, 'a2'), live(20, 'b2', 'job-2'), signal('request', 'q1', {}, at('ask')), live(30, 'a3'), live(40, 'a4')]
  assert.deepEqual(needed(events), ['a2', 'b2', 'ask', 'a4'])
  // A writer that already sent one of them goes on from there.
  assert.deepEqual(needed(events, ['a1']), ['a2', 'b2', 'ask', 'a4'])
  assert.deepEqual(needed(events, ['a1', 'b1', 'a2']), ['b2', 'ask', 'a4'])
  // The counter that reaches the limit is the stop, with the charge of the other job as it was then.
  assert.deepEqual(needed([live(100, 'a1'), live(300, 'b1', 'job-2'), live(950, 'a2'), live(400, 'b2', 'job-2'), live(990, 'a3')]), ['b1', 'a2', 'b2', 'a3'])
})

test('a fault at the instant of the limit reaches the ledger first', () => {
  const at_us = 900_000
  const { sent } = plans([receipt('running', 400, {}, at('r1')), receipt('failed', 1200, {}, { ...at('r2', ['r1']), at_us }),
    boundary({ fatal: true }, { ...at('fault', ['r2']), at_us })])
  assert.deepEqual(sent, ['receipt:r1', 'boundary:fault', 'receipt:r2'])
})

test('a retry cites the receipt it follows, a mirror and private text stay out', () => {
  const lead = { actor: 'lead-1', role: 'lead' }
  const { plan, held } = plans([
    receipt('transient', 10, {}, at('r1')), event('retry', { job: 'job-1' }, { ...at('again'), ...lead }), receipt('failed', 5, { attempt: 2, execution: 'exec-2', started_us: 100 }, at('r2')),
    signal('request', 'q1', {}, at('q1')), signal('request', 'q1', {}, at('same-transmission')), signal('internal', 'i1', { text: 'private' }, at('i1')),
  ])
  assert.deepEqual(plan.submissions.find(item => item.source_id === 'again')?.causes, ['r1'])
  assert.deepEqual(held, ['TRANSMISSION_SEEN:same-transmission'])
  assert.ok(!JSON.stringify(plan).includes('private'))
})

test('a host event waits for the team events it builds on', () => {
  const lead = { actor: 'lead-1', role: 'lead' }
  const { plan } = plans([event('call-start', { call: 'c1', model: 'mock', started_us: 1 }, { ...at('start'), ...lead }),
    event('call-end', { call: 'c1', ended_us: 9, provider_us: null }, { ...at('end', ['start']), ...lead }), boundary({ returned: true }, at('stop'))])
  const entry = (id: string, action: string, args: object, over = {}) => ({ id, action, instance: 'lead-1', accepted: true, args, causes: [], ...over })
  const init = entry('i0', 'init', { config: { run_id: 'ledger-run' } })
  const started = entry('i1', 'call-start', { call: 'c1', model: 'mock', started_us: 1 })
  const open = reconcile(plan, { events: [init, started], head: 'i1' })
  // Sent now, the ledger would take the return for a running call and never stop.
  assert.deepEqual(nextSubmission(open), { next: null, blocked_by: 'end', reason: 'EVENT_MISSING' })
  const ended = entry('i2', 'call-end', { call: 'c1', ended_us: 9, provider_us: null }, { causes: ['i1'] })
  assert.equal(nextSubmission(reconcile(plan, { events: [init, started, ended], head: 'i2' })).next?.action, 'boundary')
  const early = entry('i2', 'boundary', plan.submissions.at(-1)!.data, { instance: 'host-1', boundary: 'running' })
  assert.throws(() => reconcile(plan, { events: [init, started, early], head: 'i2' }), { code: 'LEDGER_DIVERGED' })
})

test('no host event overtakes work or a charge that the ledger lacks', () => {
  const lead = { actor: 'lead-1', role: 'lead' }
  const entry = (id: string, action: string, args: Record<string, unknown>, over = {}) => ({ id, action, instance: 'lead-1', accepted: true, args, causes: [] as string[], ...over })
  const init = entry('i0', 'init', { config: { run_id: 'ledger-run' } })
  const next = (events: readonly unknown[], ledger: LedgerDocument) => { const plan = planSubmissions(runOf(events), ledgerWork(ledger)); return { plan, ...nextSubmission(reconcile(plan, ledger)) } }
  // Committed now, the return would close the ledger at 0 us, and it takes no job after a stop.
  const events = [event('job', { job: 'job-1', kind: 'optics', input_sha256: INPUT }, { ...at('job'), ...lead }), receipt('succeeded', 24, {}, at('paid')), signal('request', 'q1', {}, at('ask')), boundary({ returned: true }, at('stop'))]
  const early = next(events, { events: [init], head: 'i0' })
  assert.deepEqual([early.next, early.blocked_by], [null, 'job'])
  assert.deepEqual(early.plan.submissions.map(item => [item.source_id, item.waits_for]), [['ask', 'job'], ['stop', 'job']])
  const issued = next(events, { events: [init, entry('i1', 'job', { job: 'job-1' })], head: 'i1' })
  assert.deepEqual([issued.next?.action, issued.blocked_by, issued.plan.submissions.some(item => item.waits_for)], ['receipt', null, false])
  assert.equal(next([receipt('failed', 24, {}, at('paid')), boundary({ returned: true }, at('stop'))], { events: [init], head: 'i0' }).blocked_by, 'paid')
  // The same for a second attempt that no design post dispatched, and for a call reported by the host.
  const { plan } = plans([receipt('transient', 10, {}, at('r1')), event('retry', { job: 'job-1' }, at('again')), boundary({ returned: true }, at('b'))])
  assert.deepEqual(plan.submissions.map(item => [item.source_id, item.waits_for]), [['r1', undefined], ['b', 'again']])
  assert.equal(plans([event('call-start', { call: 'c1', model: 'mock', started_us: 1 }, at('call')), boundary({ returned: true }, at('b'))]).plan.submissions[0]?.waits_for, 'call')
})

test('the ledger is offered no stop that the report does not support', () => {
  const init = { id: 'i0', action: 'init', instance: 'lead-1', accepted: true, args: { config: { run_id: 'ledger-run' } }, causes: [] }
  const held = { events: [init, { ...init, id: 'i1', action: 'job', args: { job: 'job-1', input_sha256: INPUT } }], head: 'i1' }
  const stop = boundary({ returned: true }, at('stop'))
  const next = (events: readonly unknown[], ledger: LedgerDocument = held) => {
    const stream = runOf(events)
    const { blocked_by, reason } = nextSubmission(reconcile(planSubmissions(stream, ledgerWork(ledger)), ledger))
    return [blocked_by, reason, report(foldStream(stream)).status]
  }
  for (const bad of [{ verified: false }, { user_us: -1 }, { started_us: 1.5 }]) {
    assert.deepEqual(next([receipt('failed', 24, bad), stop]), ['stop', 'STOP_UNCERTAIN', 'unknown'])
    assert.deepEqual(next([receipt('failed', 24, bad), stop], { events: [init], head: 'i0' }), ['stop', 'STOP_UNCERTAIN', 'unknown'])
  }
  const twice = event('authorize', { operation: 'a', allowed: true })
  assert.deepEqual(next([twice, { ...twice, args: { operation: 'b', allowed: true } }, stop]), ['stop', 'STOP_UNCERTAIN', 'invalid'])
  const lost = runOf([stop])
  const gap = { type: 'gap', source: 'events', channel: 'receipts', code: 'LOST', count: 1 } as const
  assert.equal(nextSubmission(reconcile(planSubmissions({ ...lost, records: [gap, ...lost.records] }), { events: [init], head: 'i0' })).reason, 'STOP_UNCERTAIN')
  // The ledger knows of open work that this run never showed, and the first receipt after the stop proves it.
  assert.deepEqual(next([stop]), ['job job-1', 'WORK_OPEN', 'stopped'])
  assert.deepEqual(next([{ ...stop, at_us: 43_000 }, receipt('failed', 24, { started_us: 1000, wall_us: 49_000 }, { at_us: 50_000 })]), ['stop', 'STOP_UNCERTAIN', 'unknown'])
})

test('a boundary is left out when the ledger, ahead of the run, would end on it', () => {
  const lead = { actor: 'lead-1', role: 'lead' }
  const entry = (id: string, action: string, args: Record<string, unknown>, over = {}) => ({ id, action, instance: 'lead-1', accepted: true, args, causes: [] as string[], ...over })
  const call = [event('call-start', { call: 'c1', model: 'mock', started_us: 1 }, { ...at('c'), ...lead }), boundary({ returned: true }, at('early'))]
  const rest = [event('call-end', { call: 'c1', ended_us: 9, provider_us: null }, { ...at('e', ['c']), ...lead }), signal('request', 'q1', {}, at('ask')), boundary({ returned: true }, at('stop'))]
  const events = [entry('i0', 'init', { config: { run_id: 'ledger-run' } }), entry('i1', 'call-start', { call: 'c1', model: 'mock', started_us: 1 }), entry('i2', 'call-end', { call: 'c1', ended_us: 9, provider_us: null })]
  const state = (seen: readonly unknown[], ledger: readonly LedgerDocument['events'][number][]) => reconcile(planSubmissions(runOf(seen)), { events: ledger, head: ledger.at(-1)!.id })
  assert.equal(nextSubmission(state(call, events)).next, null)
  assert.equal(nextSubmission(state(call, events.slice(0, 2))).next?.action, 'boundary', 'with the call still open the ledger goes on, too')
  const all = [...call, ...rest]
  const asked = nextSubmission(state(all, events)).next!
  assert.equal(asked.action, 'signal')
  const after = state(all, [...events, entry('i3', 'signal', asked.data, { instance: 'host-1' })])
  assert.deepEqual(after.pending.map(item => item.source_id), ['stop'])
  assert.equal(nextSubmission(after).next?.action, 'boundary')
  // A ledger that ended on its own takes no other stop, and one that is settled needs no settlement.
  assert.equal(nextSubmission(state(all, [...events, entry('i3', 'signal', asked.data, { instance: 'host-1' }), entry('i4', 'close', {}, { stop: 'closed' })])).reason, 'STOP_UNCERTAIN')
})

test('a ledger that ended without the word that nothing is pending is offered its settlement', () => {
  const lead = { actor: 'lead-1', role: 'lead' }
  const entry = (id: string, action: string, args: Record<string, unknown>, over = {}) => ({ id, action, instance: 'lead-1', accepted: true, args, causes: [] as string[], ...over })
  const seen = [event('call-start', { call: 'c1', model: 'mock', started_us: 1 }, { ...at('c'), ...lead }), boundary({ returned: true }, at('early')),
    event('call-end', { call: 'c1', ended_us: 9, provider_us: null }, { ...at('e', ['c']), ...lead }), receipt('succeeded', 1100, {}, at('limit')), event('settle', { pending: false }, at('drained')), signal('reply', 'r1', {}, at('note'))]
  const plan = (more: readonly unknown[] = []) => planSubmissions(runOf([...seen, ...more], { meter: 'host' }), { ledgerJobs: ['job-1'] })
  const charge = plan().submissions.find(item => item.source_id === 'limit')!
  const base = [entry('i0', 'init', { config: { run_id: 'ledger-run', host: 'host-1', meter: 'host' } }), entry('i1', 'job', { job: 'job-1', input_sha256: INPUT }),
    entry('i2', 'call-start', { call: 'c1', model: 'mock', started_us: 1 }), entry('i3', 'call-end', { call: 'c1', ended_us: 9, provider_us: null })]
  const host = { instance: 'host-1' }
  const limit = entry('i4', 'receipt', { ...charge.data, run_id: 'ledger-run' }, { ...host, stop: 'hard_boundary' })
  const next = (events: readonly LedgerDocument['events'][number][], more: readonly unknown[] = []) => nextSubmission(reconcile(plan(more), { events, head: 'x' }))
  // The early boundary was left out here, because the ledger already held the end of the call.
  const settle = next([...base, limit]).next!
  assert.deepEqual(settle, { source_id: null, instance: 'host-1', action: 'settle', data: { pending: false }, causes: [] })
  const settled = [...base, limit, entry('i5', 'settle', { ...settle.data }, host)]
  assert.deepEqual(next(settled), { next: null, blocked_by: null, reason: null })
  // Host events after it are matched past the settlement, in either order.
  const late = signal('request', 'q2', {}, at('late'))
  const ask = next(settled, [late]).next!
  assert.equal(ask.action, 'signal')
  assert.equal(next([...settled, entry('i6', 'signal', ask.data, host)], [late]).next, null)
  assert.equal(next([...base, limit, entry('i5', 'signal', ask.data, host)], [late]).next?.action, 'settle')
  // What comes to light later can unsettle the report, but not the settlement that the ledger accepted.
  for (const more of [event('run-state', { fatal: false, hard: false, pending: true, authority_ended: null, waiting: null, returned: false }, at('m')), boundary({ pending: null }, at('m')), { ...receipt('running', 5), at_us: -1 },
    event('job', { job: 'job-7', kind: 'optics', input_sha256: INPUT }, { ...at('m'), ...lead }), receipt('running', 9, { job: 'job-7', execution: 'exec-7', verified: false }, at('m')),
    receipt('failed', 9, { job: 'job-7', execution: 'exec-7', started_us: 1_900_000 }, at('m'))]) {
    assert.equal(next(settled, [more, late]).next?.action, 'signal', JSON.stringify(more))
  }
  assert.equal(next([...base, limit, entry('i5', 'call-start', { call: 'c7', model: 'mock', started_us: 1 })]).reason, 'WORK_OPEN')
})

test('a cause that the ledger will never hold holds nothing back', () => {
  const lead = { actor: 'lead-1', role: 'lead' }
  const entry = (id: string, action: string, args: Record<string, unknown>, over = {}) => ({ id, action, instance: 'lead-1', accepted: true, args, causes: [] as string[], ...over })
  const next = (seen: readonly unknown[], events: LedgerDocument['events']) => { const ledger = { events, head: 'x' }; return nextSubmission(reconcile(planSubmissions(runOf(seen), ledgerWork(ledger)), ledger)) }
  const init = entry('i0', 'init', { config: { run_id: 'ledger-run' } })
  // The first boundary is left out, the second one cites it.
  const seen = [event('call-start', { call: 'c1', model: 'mock', started_us: 1 }, { ...at('c'), ...lead }), boundary({ returned: true }, at('early', ['c'])),
    event('call-end', { call: 'c1', ended_us: 9, provider_us: null }, { ...at('e', ['c']), ...lead }), boundary({ returned: true }, at('stop', ['early']))]
  const held = [init, entry('i1', 'call-start', { call: 'c1', model: 'mock', started_us: 1 }), entry('i2', 'call-end', { call: 'c1', ended_us: 9, provider_us: null })]
  const stop = next(seen, held).next!
  assert.deepEqual([stop.action, stop.causes], ['boundary', ['i1']])
  const host = { instance: 'host-1', causes: stop.causes, boundary: 'other_return', stop: 'other_return' }
  assert.equal(next(seen, [...held, entry('i3', 'boundary', stop.data, host)]).reason, null)
  assert.throws(() => next(seen, [...held, entry('i3', 'boundary', stop.data, { ...host, causes: ['i2'] })]), { code: 'LEDGER_DIVERGED' }, 'not an ancestor')

  // Team events that the posts wrote with other causes, late, or not at all.
  const team = [event('delegate', { task_id: 't1', post: 'lens-designer' }, { ...at('d'), ...lead }), event('reassign', { task_id: 't1', post: 'imaging-optimizer' }, { ...at('m', ['d']), ...lead }),
    event('invite', { review: 'v1', kind: 'optical', instance: 'rev-1' }, { ...at('v', ['m']), ...lead }), signal('request', 'q1', {}, at('ask', ['v', 'm']))]
  const started = entry('i1', 'delegate', { task_id: 't1', post: 'lens-designer' })
  const invited = entry('i2', 'invite', { review: 'v1', kind: 'optical', instance: 'rev-1' }, { causes: ['i0'] })
  assert.deepEqual(next(team, [init]).next?.causes, [])
  assert.deepEqual(next(team, [init, started]).next?.causes, ['i1'])
  const ask = next(team, [init, started, invited]).next!
  assert.deepEqual(ask.causes, ['i2', 'i1'])
  const web = Array.from({ length: 80 }, (_, index) => event('delegate', { task_id: `w${index}`, post: 'lens-designer' }, { ...at(`w${index}`, index > 1 ? [`w${index - 1}`, `w${index - 2}`] : []), ...lead }))
  assert.deepEqual(next([...web, signal('request', 'q1', {}, at('ask', ['w79']))], [init]).next?.causes, [], 'each ancestor is visited once')
  // What the ledger lacked when the host wrote may arrive afterwards.
  assert.equal(next(team, [init, started, entry('i3', 'signal', ask.data, { instance: 'host-1', causes: ['i1'] }), invited]).next, null)
})

test('a mirror does not reopen an answered request', () => {
  const entry = (id: string, action: string, args: Record<string, unknown>) => ({ id, action, instance: 'host-1', accepted: true, args, causes: [] as string[] })
  const events = [entry('i0', 'init', { config: { run_id: 'ledger-run' } }), entry('i1', 'signal', { kind: 'request', logical_id: 'q1' }), entry('i2', 'signal', { kind: 'reply', sender: 'human', request_id: 'q1' }), entry('i3', 'signal', { kind: 'request', logical_id: 'q1' })]
  assert.throws(() => reconcile(planSubmissions(runOf([])), { events, head: 'i3' }), { code: 'LEDGER_DIVERGED' })
  const { ledger } = reconcile({ submissions: events.slice(1).map((item, index) => ({ source_id: `s${index}`, instance: 'host-1', authority: 'host', action: 'signal', data: item.args, causes: [] })), withheld: [], waits_for: null, settled: null }, { events, head: 'i3' })
  assert.equal(ledger.requests.size, 0)
})

test('a long chain of diagnostics still leads to its cause', () => {
  const chain = Array.from({ length: 6000 }, (_, index) => event('authorize', { operation: 'a', allowed: true }, at(`d${index}`, [index ? `d${index - 1}` : 'c'])))
  const { plan } = plans([event('call-start', { call: 'c1', model: 'mock', started_us: 1 }, { ...at('c'), actor: 'lead-1', role: 'lead' }), ...chain, signal('request', 'q1', {}, at('ask', ['d5999']))])
  assert.deepEqual(plan.submissions.at(-1)?.causes, ['c'])
})

test('work that the ledger holds, or can never take, blocks nothing', () => {
  const lead = { actor: 'lead-1', role: 'lead' }
  const entry = (id: string, action: string, args: Record<string, unknown>, over = {}) => ({ id, action, instance: 'lead-1', accepted: true, args, causes: [] as string[], ...over })
  const init = entry('i0', 'init', { config: { run_id: 'ledger-run' } })
  const next = (events: readonly unknown[], ledger: LedgerDocument) => nextSubmission(reconcile(planSubmissions(runOf(events), ledgerWork(ledger)), ledger))
  const started = event('call-start', { call: 'c1', model: 'mock', started_us: 1 }, at('call'))
  const ended = event('call-end', { call: 'c1', ended_us: 9, provider_us: null }, at('end', ['call']))
  const stop = boundary({ returned: true }, at('stop'))
  const calling = [init, entry('i1', 'call-start', { call: 'c1', model: 'other', started_us: 1 })]
  assert.equal(next([started, ended, stop], { events: [...calling, entry('i2', 'call-end', { call: 'c1', ended_us: 9, provider_us: null })], head: 'i2' }).next?.action, 'boundary')
  assert.equal(next([started, ended, stop], { events: calling, head: 'i1' }).next?.action, 'call-end', 'the host reported the end, so it submits it')

  // The ledger's decision also cites the issue event, which no run contains.
  const events = [receipt('succeeded', 5, {}, at('r1')), event('observe', {}, { ...at('seen', ['r1']), ...lead }), event('decision', { decision: 'd2' }, { ...at('d', ['seen']), ...lead }),
    event('job', { job: 'job-2', kind: 'optics', input_sha256: INPUT }, { ...at('j2', ['d']), ...lead }), receipt('failed', 5, { job: 'job-2', execution: 'exec-2' }, at('r2')), stop]
  const first = planSubmissions(runOf(events), { ledgerJobs: ['job-1'] }).submissions[0]!
  const document = [init, entry('i1', 'job', { job: 'job-1', input_sha256: INPUT }), entry('i2', 'receipt', { ...first.data, run_id: 'ledger-run' }, { instance: 'host-1' }), entry('i3', 'observe', {}, { causes: ['i2'] }),
    entry('i4', 'decision', { decision: 'd2' }, { causes: ['i0', 'i3'] }), entry('i5', 'job', { job: 'job-2', input_sha256: INPUT }, { causes: ['i4'] })]
  assert.deepEqual(next(events, { events: document, head: 'i5' }).next?.data.job, 'job-2')
  assert.throws(() => next(events, { events: [...document.slice(0, 5), entry('i5', 'job', { job: 'job-2', input_sha256: 'c'.repeat(64) })], head: 'i5' }), { code: 'LEDGER_DIVERGED' })

  // Its `job` event was never observed, but the ledger holds the job.
  assert.deepEqual(plans([boundary({ hard: true }, { ...at('limit'), at_us: 960_000 }), receipt('cancelled', 5, { started_us: 960_005 }, at('last'))]).sent, ['boundary:limit', 'receipt:last'])
  const { plan, held } = plans([receipt('running', 1100, {}, at('limit')), event('call-start', { call: 'c9', model: 'mock', started_us: 1 }, { ...at('late'), ...lead }),
    event('call-end', { call: 'c9', ended_us: 9, provider_us: null }, { ...at('late-end'), ...lead }), receipt('cancelled', 1150, {}, at('final'))])
  assert.deepEqual([plan.submissions.map(item => item.source_id), held, plan.waits_for], [['limit', 'final'], ['AFTER_STOP:late', 'CALL_UNCOMMITTED:late-end'], null])
})

test('equal team events are matched by what caused them', () => {
  const lead = { actor: 'lead-1', role: 'lead' }
  const { plan } = plans([receipt('succeeded', 5, {}, at('r1')), event('observe', {}, { ...at('oA', ['r1']), ...lead }), event('observe', {}, { ...at('oB', ['r1', 'oA']), ...lead }),
    event('observe', {}, { ...at('none'), ...lead }), event('decision', { decision: 'd' }, { ...at('bare'), ...lead })])
  assert.deepEqual(plan.withheld.map(item => `${item.reason}:${item.source_id}`), ['CAUSE_MISSING:none', 'CAUSE_MISSING:bare'])
  const receiptEvent = { id: 'l1', action: 'receipt', instance: 'host-1', accepted: true, args: { ...plan.submissions[0]!.data, run_id: 'ledger-run' }, causes: ['elsewhere'] }
  const init = { id: 'l0', action: 'init', instance: 'lead-1', accepted: true, args: { config: { run_id: 'ledger-run' } }, causes: [] }
  assert.throws(() => reconcile(plan, { events: [init, receiptEvent], head: 'l1' }), { code: 'LEDGER_DIVERGED' })
})

test('only a design post can dispatch again', () => {
  const { held } = plans([receipt('transient', 10, {}, at('r1')), event('retry', { job: 'job-1' }, at('again')),
    receipt('failed', 5, { attempt: 2, execution: 'exec-2', started_us: 100 }, at('r2'))])
  assert.deepEqual(held, ['POST_REQUIRED:again', 'RETRY_UNCOMMITTED:r2'])
})

test('the command line reads a run and names what it cannot do', () => {
  const file = path('run.json')
  const shown = cli('report', file)
  assert.equal(shown.status, 0, shown.stderr)
  assert.deepEqual(JSON.parse(shown.stdout), report(foldStream(run())))
  const planned = JSON.parse(cli('plan', file, '--ledger', path('ledger.json')).stdout)
  assert.deepEqual([planned.pending, planned.next, planned.blocked_by], [[], null, null])
  for (const [code, args] of [['USAGE', ['report']], ['USAGE', ['unknown', file]], ['ENOENT', ['report', path('absent.json')]],
    ['KIT_UNSUPPORTED', ['membership', file, '--ledger', path('ledger.json'), '--kit', process.execPath, '-e', 'process.exit(2)']]] as const) {
    const failed = cli(...args)
    assert.deepEqual([failed.status, JSON.parse(failed.stderr).error.code], [1, code])
    assert.equal(failed.stdout, '')
  }
})

const kit = process.env.OS_OPTICS_KIT_DELIVERY?.split(' ').filter(Boolean)
test('a real Kit replays the recorded ledger to the same reference', { skip: !kit && 'set OS_OPTICS_KIT_DELIVERY to a Kit with delivery portfolios' }, () => {
  const done = cli('membership', path('run.json'), '--ledger', path('ledger.json'), '--head', ledger().head, '--cuts', '50,60,100', '--kit', ...kit!)
  assert.equal(done.status, 0, done.stderr)
  assert.deepEqual(JSON.parse(done.stdout), membershipReference(load('replay.json'), report(foldStream(run())), run().header.budget_us))
  const other = cli('membership', path('run.json'), '--ledger', path('ledger.json'), '--head', '0'.repeat(64), '--kit', ...kit!)
  assert.equal(JSON.parse(other.stderr).error.code, 'LEDGER_REFUSED')
})

test('the fixture belongs to this run', () => { assert.equal(run().header.run_id, RUN) })
