/** The passive sink, the fold and the report, on synthetic events. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { inspect } from 'node:util'
import { BOUNDARY_FLAGS, type ObservationRecord, type StreamRecord } from '../../src/run-observation/contract.ts'
import { createObserver, ndjsonFile, shareRecord } from '../../src/run-observation/observer.ts'
import { readStream, replayReport } from '../../src/run-observation/replay.ts'
import { shared } from '../../src/run-observation/sanitize.ts'
import type { Coverage } from '../../src/team-control/contract.ts'
import { INPUT, RUN, boundary, event, manifest, receipt, reportOf, runOf, signal, text } from '../support/observed-run.ts'

const STOPS = { fatal: 'fatal_fault', hard: 'hard_boundary', authority_ended: 'authority_ended', waiting: 'terminal_request', returned: 'other_return' } as const
const ask = () => signal('request', 'q1')

test('each boundary flag outranks every later one, and an unknown flag hides them all', () => {
  for (const [index, flag] of BOUNDARY_FLAGS.entries()) {
    const later = Object.fromEntries(BOUNDARY_FLAGS.slice(index).map(name => [name, true]))
    const settled = flag === 'pending' ? null : STOPS[flag]
    const known = reportOf([ask(), boundary({ ...later, request_id: 'q1' })])
    assert.equal(known.first_stop, settled, flag)
    const unknown = reportOf([ask(), boundary({ ...later, [flag]: null, request_id: 'q1' })])
    assert.equal(unknown.first_stop, null, flag)
    assert.equal(unknown.status, 'unknown')
    assert.equal(unknown.coverage.unknown_boundaries, 1)
    assert.equal(unknown.coverage.complete, false)
  }
})

test('a run without stop evidence stays unknown', () => {
  for (const events of [[], [receipt('succeeded', 50)], [boundary()], [boundary({ pending: true })], [event('turn-end', { reason: 'completed' })]]) {
    const result = reportOf(events)
    assert.deepEqual([result.status, result.first_stop, result.stop_spent_us, result.wall_us], ['unknown', null, null, null])
  }
})

test('a question asked while work continues is recorded without stopping the run', () => {
  const result = reportOf([
    receipt('running', 20),
    event('authorize', { operation: 'ask_user_question', allowed: false, code: 'USER_UNAVAILABLE' }, { actor: 'lead-1', role: 'lead' }),
    ask(), signal('reply', 'r1', { sender: 'host', request_id: 'q1' }),
    // The host claims to wait, but one job still runs.
    boundary({ waiting: true, request_id: 'q1' }),
    receipt('succeeded', 60), boundary({ returned: true }),
  ])
  assert.deepEqual([result.status, result.first_stop, result.spent_us], ['settled', 'other_return', 60])
  assert.deepEqual([result.interventions.requests, result.interventions.host_replies, result.interventions.human_replies], [1, 1, 0])
})

test('a terminal wait needs a recorded request that no person answered', () => {
  const wait = (request?: string) => boundary({ waiting: true, ...request ? { request_id: request } : {} })
  assert.equal(reportOf([ask(), wait('q1')]).first_stop, 'terminal_request')
  assert.equal(reportOf([ask(), signal('reply', 'r1', { sender: 'host', request_id: 'q1' }), wait('q1')]).first_stop, 'terminal_request')
  assert.equal(reportOf([ask(), signal('reply', 'r1', { sender: 'human', request_id: 'q1' }), wait('q1')]).first_stop, null)
  assert.equal(reportOf([ask(), wait()]).first_stop, null)
  assert.equal(reportOf([wait('q1')]).first_stop, null)
  // An offer in a finished answer is no wait.
  const offer = reportOf([signal('final', 'f1', { text: 'Done. I can also compare a second glass.' }), boundary({ returned: true })])
  assert.deepEqual([offer.first_stop, offer.interventions.requests, offer.interventions.final_offers], ['other_return', 0, 1])
})

test('a mirrored request counts once and an independent one again', () => {
  const result = reportOf([
    ask(), signal('request', 'q1', { transmission: 'mirror-tx' }), signal('request', 'q1', { transmission: 'mirror-tx' }, { source_id: 'again' }),
    signal('request', 'q2'), boundary({ returned: true }),
  ])
  assert.deepEqual([result.interventions.requests, result.interventions.mirrors], [2, 1])
  // Known stop, but nobody metered the run.
  assert.deepEqual([result.status, result.first_stop], ['stopped', 'other_return'])
  const changed = reportOf([ask(), signal('request', 'q1', { transmission: 'other', text: 'Another question?' }), boundary({ returned: true })])
  assert.equal(changed.interventions.requests, 1)
  assert.equal(changed.status, 'unknown')
  assert.deepEqual(changed.coverage.problems.map(item => item.code), ['SIGNAL_CONFLICT'])
})

test('one blocked branch can continue while another stays blocked', () => {
  const result = reportOf([ask(), signal('request', 'q2'), signal('blocked', 'k1', { request_id: 'q1' }), signal('blocked', 'k2', { request_id: 'q2' }),
    signal('unblocked', 'u1', { request_id: 'q1' }), signal('blocked', 'k3', { request_id: 'none' }), boundary({ returned: true })])
  assert.deepEqual([result.interventions.blocked, result.interventions.still_blocked], [2, 1])
})

test('one execution is charged once, whatever is delivered twice', () => {
  const running = receipt('running', 240)
  const result = reportOf([running, running, receipt('running', 300), receipt('cancelled', 350), boundary({ returned: true })])
  assert.deepEqual([result.spent_us, result.stop_spent_us, result.coverage.accounting], [350, 350, 'reconciled'])
  const reused = reportOf([receipt('running', 100), receipt('succeeded', 100, { job: 'job-2', input_sha256: 'c'.repeat(64) })])
  assert.equal(reused.coverage.charged_us, 100)
  assert.deepEqual([reused.spent_us, reused.coverage.accounting], [null, 'partial'])
  const second = reportOf([receipt('transient', 40), receipt('succeeded', 60, { attempt: 2, execution: 'exec-2', started_us: 100 }), boundary({ returned: true })])
  assert.equal(second.spent_us, 100)
})

test('refused counters are not charged', () => {
  for (const [name, args] of Object.entries({
    UNMETERED: { verified: false }, RUN_MISMATCH: { run_id: 'other' }, INPUT_CHANGED: { input_sha256: 'c'.repeat(64) }, SPEND_INVALID: { user_us: 5 },
    RECEIPT_INVALID: { user_us: -1 }, ATTEMPT_INVALID: { attempt: 2 },
  })) {
    const result = reportOf([receipt('running', 10), receipt('running', 500, args)])
    assert.equal(result.coverage.charged_us, 10, name)
    assert.deepEqual(result.coverage.problems.map(item => item.code), [name])
  }
})

test('late accounting raises the spend and keeps the first stop and its cut', () => {
  const late = [receipt('running', 700), receipt('running', 1100), receipt('cancelled', 1150)]
  const open = reportOf(late.slice(0, 2))
  assert.deepEqual([open.status, open.first_stop, open.stop_spent_us, open.spent_us], ['stopped', 'hard_boundary', 1000, 1100])
  const done = reportOf([...late, boundary({ hard: true })])
  assert.deepEqual([done.status, done.first_stop, done.stop_spent_us, done.spent_us, done.wall_us], ['settled', 'hard_boundary', 1000, 1150, late[1]!.at_us])
  // A host meter leaves outside work unknown until the host reports its scheduler.
  assert.equal(reportOf(late, { meter: 'host' }).status, 'stopped')
  assert.equal(reportOf([...late, event('settle', { pending: false })], { meter: 'host' }).status, 'settled')
})

test('at one instant a fault outranks the limit in either order', () => {
  const at_us = 900_000
  const crossing = () => receipt('failed', 1200, {}, { at_us, source_id: 'crossing' })
  const fault = () => boundary({ fatal: true }, { at_us, source_id: 'fault' })
  for (const events of [[crossing(), fault()], [fault(), crossing()]]) {
    const result = reportOf([receipt('running', 400), ...events])
    assert.deepEqual([result.first_stop, result.stop_spent_us, result.spent_us], ['fatal_fault', 400, 1200])
  }
  const later = reportOf([receipt('running', 400), crossing(), boundary({ fatal: true }, { at_us: at_us + 1, source_id: 'fault' })])
  assert.deepEqual([later.first_stop, later.stop_spent_us], ['hard_boundary', 1000])
})

test('a stop observed after a later one leaves the first stop open', () => {
  const result = reportOf([boundary({ returned: true }, { at_us: 500, source_id: 'late' }), boundary({ authority_ended: true }, { at_us: 400, source_id: 'early' })])
  assert.deepEqual([result.status, result.first_stop], ['unknown', null])
  assert.equal(result.stop_evidence?.certain, false)
})

test('a canceled child ends its call without ending the run', () => {
  const child = { actor: 'staff-1', role: 'staff' }
  const events = [
    receipt('succeeded', 5),
    event('call-start', { call: 'c1', model: 'mock', started_us: 1 }, child),
    boundary({ returned: true }),
    event('call-end', { call: 'c1', ended_us: 9, provider_us: null }, child),
    event('child-end', { run: 'r1', stop_reason: 'canceled' }, child),
    boundary({ returned: true }),
  ]
  const result = reportOf(events)
  assert.deepEqual([result.status, result.first_stop, result.wall_us], ['settled', 'other_return', events[5]!.at_us])
})

test('lost, refused or contradictory evidence before the stop makes it uncertain', () => {
  const sources = [{ name: 'host', clock: 'monotonic', channels: ['boundary', 'receipts'] }] as const
  const lossy = createObserver({ runId: RUN, manifest: manifest(), sources })
  lossy.gap('host', 'QUEUE_OVERFLOW', 'boundary')
  lossy.observe(boundary({ returned: true }))
  lossy.end()
  assert.deepEqual([lossy.report().status, lossy.report().first_stop], ['unknown', null])
  const harmless = createObserver({ runId: RUN, manifest: manifest(), sources })
  harmless.gap('host', 'QUEUE_OVERFLOW', 'messages')
  harmless.observe(boundary({ returned: true }))
  harmless.end()
  assert.deepEqual([harmless.report().status, harmless.report().coverage.complete], ['settled', false])
  const missing = runOf([receipt('failed', 10, {}, { causes: ['never-seen'] }), boundary({ returned: true })])
  assert.deepEqual((missing.records[0] as ObservationRecord).missing_causes, ['never-seen'])
  assert.equal(replayReport(text(missing)).status, 'unknown')
})

test('the same id for another event, or another run, invalidates the run', () => {
  const first = boundary({ pending: true }, { source_id: 'b1' })
  for (const other of [boundary({ returned: true }, { source_id: 'b1' }), { ...boundary({ returned: true }), run_id: 'other' }]) {
    const result = reportOf([first, other, boundary({ returned: true })])
    assert.deepEqual([result.status, result.first_stop], ['invalid', null])
  }
})

test('a member of the team attests neither spend, nor a stop, nor a human answer', () => {
  const lead = { actor: 'lead-1', role: 'lead' }
  const result = reportOf([ask(), receipt('succeeded', 1100, {}, lead), boundary({ returned: true }, lead), boundary({ returned: true }, lead, 'run-state'),
    signal('reply', 'r1', { sender: 'human', request_id: 'q1' }, lead), boundary({ waiting: true, request_id: 'q1' })])
  assert.deepEqual([result.first_stop, result.coverage.charged_us, result.interventions.human_replies], ['terminal_request', 0, 0])
  assert.deepEqual(result.coverage.problems.map(item => item.code), Array(4).fill('HOST_REQUIRED'))
})

test('only the owner closes a delivery, and only the caller or the host ends a call', () => {
  const work = [receipt('running', 100), receipt('failed', 200)]
  for (const role of ['mission', 'staff', 'host']) {
    const result = reportOf([receipt('failed', 100), event('close', {}, { actor: 'x-1', role }), receipt('failed', 300, { job: 'job-2', execution: 'exec-2' }), boundary({ returned: true })])
    assert.deepEqual([result.first_stop, result.stop_spent_us, result.coverage.problems.map(item => item.code)], ['other_return', 400, ['OWNER_REQUIRED']], role)
  }
  assert.equal(reportOf([...work, event('close', {}, { actor: 'lead-1', role: 'lead' })]).first_stop, 'closed')
  // A close that work overlaps is no stop here, and then nobody knows whether a later one was the first.
  const overlapped = reportOf([receipt('running', 100), event('close', {}, { actor: 'lead-1', role: 'lead' }), receipt('succeeded', 200), boundary({ returned: true })])
  assert.notEqual(overlapped.stop_evidence?.certain, true)

  const lead = { actor: 'lead-1', role: 'lead' }
  const end = (who: object) => reportOf([event('call-start', { call: 'c1', model: 'mock', started_us: 1 }, lead), event('call-end', { call: 'c1', ended_us: 9, provider_us: null }, who), boundary({ returned: true })])
  assert.deepEqual([end({ actor: 'staff-1', role: 'staff' }).first_stop, end({ actor: 'staff-1', role: 'staff' }).coverage.problems.map(item => item.code)], [null, ['CALL_INVALID']])
  assert.deepEqual([end(lead).first_stop, end({}).first_stop], ['other_return', 'other_return'])
})

test('a second attempt cannot start before the first one ended', () => {
  const again = (started_us: number) => reportOf([receipt('transient', 50), receipt('failed', 5, { attempt: 2, execution: 'exec-2', started_us }), boundary({ returned: true })])
  assert.deepEqual([again(51).status, again(51).spent_us], ['settled', 55])
  assert.deepEqual([again(50).status, again(50).coverage.problems.map(item => item.code)], ['unknown', ['INTERVAL_INVALID']])
})

test('a first receipt after a quiet stop contradicts it, and later work is no part of it', () => {
  const after = (args: Record<string, unknown>) => reportOf([boundary({ returned: true }, { at_us: 43_000 }), receipt('failed', 24, args, { at_us: 950_000 })])
  const codes = (result: ReturnType<typeof after>) => [result.status, result.first_stop, result.stop_spent_us, result.spent_us, result.coverage.problems.map(item => item.code)]
  assert.deepEqual(codes(after({ started_us: 1000, wall_us: 50_000 })), ['unknown', null, null, 24, ['STOP_CONTRADICTED']])
  assert.deepEqual(codes(after({ started_us: 1000, wall_us: 2000 })), ['stopped', 'other_return', null, 24, ['EARLIER_CHARGE']])
  assert.deepEqual(codes(after({ started_us: 43_000, wall_us: 2000 })), ['stopped', 'other_return', null, null, ['AFTER_STOP']])
  const issued = reportOf([event('job', { job: 'job-1', input_sha256: INPUT }, { at_us: 42_000 }), boundary({ hard: true }, { at_us: 43_000 }), receipt('cancelled', 24, { started_us: 43_500, wall_us: 10 }, { at_us: 950_000 }), boundary({ hard: true })])
  assert.deepEqual(codes(issued), ['settled', 'hard_boundary', 0, 24, []])
  const again = reportOf([receipt('transient', 5), receipt('failed', 5, { attempt: 2, execution: 'exec-1', started_us: 900 }), boundary({ returned: true })])
  assert.equal(again.coverage.accounting, 'partial', 'the refused second attempt leaves the first one ended')
})

test('work the host reports after the stop reopens the accounting, not the stop', () => {
  const stop = [receipt('succeeded', 1100)]
  for (const pending of [true, null]) {
    for (const after of [boundary({ hard: true, pending }), event('settle', { pending })]) {
      const open = reportOf([...stop, after])
      assert.deepEqual([open.status, open.first_stop, open.coverage.accounting], ['stopped', 'hard_boundary', 'outstanding'])
    }
    assert.equal(reportOf([...stop, boundary({ hard: true, pending }), boundary({ hard: true })]).status, 'settled')
  }
})

test('a charge that belongs before the stop but arrives later leaves its cut unknown', () => {
  const before = [boundary({ returned: true }, { at_us: 100, source_id: 'stop' })]
  const small = reportOf([...before, receipt('failed', 400, {}, { at_us: 90, source_id: 'late' })])
  assert.deepEqual([small.status, small.first_stop, small.stop_spent_us, small.spent_us], ['stopped', 'other_return', null, 400])
  const limit = reportOf([...before, receipt('failed', 1200, {}, { at_us: 90, source_id: 'late' })])
  assert.deepEqual([limit.status, limit.first_stop, limit.stop_spent_us], ['unknown', null, null])
})

test('a declared quiet channel differs from one nobody observes', () => {
  const observer = createObserver({ runId: RUN, sources: [{ name: 'host', clock: 'monotonic', channels: ['boundary', 'signals', 'receipts'] }] })
  observer.observe(event('run-start', { coverage: { numerical: 'unmetered' } }))
  observer.observe(boundary({ returned: true }))
  const { coverage, spent_us, stop_spent_us, first_stop } = observer.report()
  assert.deepEqual([coverage.channels.boundary, coverage.channels.signals, coverage.channels.tools], ['observed', 'none', 'unavailable'])
  // Nobody meters, so no zero is claimed.
  assert.deepEqual([coverage.channels.receipts, coverage.accounting, spent_us, stop_spent_us, first_stop], ['unavailable', 'unavailable', null, null, 'other_return'])
})

test('evidence arrival, reading and decision stay apart', () => {
  const observer = createObserver({ runId: RUN, sources: [] })
  const done = receipt('succeeded', 10)
  observer.observe(done)
  const seen = event('observe', { call: 'c1' }, { actor: 'lead-1', role: 'lead', causes: [done.source_id] })
  observer.observe(seen)
  assert.equal(observer.state.evidence.get(done.source_id)?.decided, null)
  const decision = event('decision', { decision: 'use' }, { actor: 'lead-1', role: 'lead', causes: [seen.source_id] })
  observer.observe(decision)
  assert.deepEqual(observer.state.evidence.get(done.source_id), { evidence: done.source_id, arrived_us: done.at_us,
    read: { source_id: seen.source_id, at_us: seen.at_us }, decided: { source_id: decision.source_id, at_us: decision.at_us } })
})

test('credentials, reasoning and machine paths never enter a record, free text never the shared one', () => {
  const records: StreamRecord[] = []
  const observer = createObserver({ runId: RUN, sources: [], workspace: '/work/lens', record: record => { records.push(record) } })
  const secret = 'sk-' + 'Z9'.repeat(12)
  observer.observe(event('message', { text: `Private note, key ${secret} in /home/someone/keys.txt and /work/lens/a.json, mail a@example.org`,
    reasoning: 'hidden chain', headers: { Authorization: 'Bearer abcdefghijklmnop' }, output_tokens: 12 }))
  observer.observe(signal('request', 'q1', { text: `Is ${secret} valid?` }))
  observer.observe(signal('internal', 'i1', { text: 'private team message' }))
  const local = JSON.stringify(records)
  for (const absent of [secret, 'hidden chain', '/home/someone', 'abcdefghijklmnop', 'a@example.org']) assert.ok(!local.includes(absent), absent)
  assert.ok(local.includes('Private note') && local.includes('<workspace>/a.json'))
  const open = JSON.stringify(records.map(shareRecord))
  assert.ok(!open.includes('Private note') && !open.includes('private team message') && !open.includes('"local"'))
  assert.ok(open.includes('Is <credential> valid?') && open.includes('"output_tokens":12'))
  assert.ok((records[1] as ObservationRecord).redacted?.reasoning)
})

/** Text of a local record after one event with this content. */
const recorded = (args: Record<string, unknown>) => {
  const outcome = createObserver({ runId: RUN, sources: [] }).submit('host', event('tool-result', args))
  assert.equal(outcome.status, 'recorded')
  const record = (outcome as { record: ObservationRecord }).record
  return { local: JSON.stringify(record), open: JSON.stringify(shareRecord(record)) }
}

test('secrets are found by their name in text, headers, flags and objects', () => {
  const S = 'Zx81value'
  const leaks = [
    `Authorization: token ${S}`, `curl -H "Authorization: ApiKey ${S}" x`, `Cookie: theme=dark; session=${S}; id=${S}`, `{\\"api_key\\":\\"${S}\\"}`,
    `{"password":"ab\\"${S}"}`, `DB_PASS=${S}`, `GITHUB_PAT=${S}`, `mysql --password ${S} -h db`, `curl -u bob:${S} x`, `redis://:${S}@h/0`, `sk_live_${S}`,
    `-----BEGIN PGP PRIVATE KEY BLOCK-----\n${S}\n-----END PGP PRIVATE KEY BLOCK-----`, `password: |\n  ${S}\nuser: x`, `client_secret = '${S}'`,
    `{"reasoning_content":"${S} \\"quoted\\" more"}`, `os.environ["API_KEY"] = "${S}"`, `apiKey => "${S}"`, `AccountKey=${S};x`, `https://h/b?sv=1&sig=${S}`,
    `npm_${S}abcdefghijk`, `pypi-${S}abcdefghijk`, `ya29.${S}abcdefghijk`, `SG.${S}abcdefghijk.${S}abcdefghijk`,
  ].map(output => ({ output }))
  const objects = [{ input: { password: 81818181 } }, { input: { credentials: { value: S } } }, { input: { secrets: [S] } },
    { input: { headers: [{ name: 'Authorization', value: S }] } }, { input: { argv: ['x', '--password', S] } },
    { message: { content: [{ type: 'reasoning', text: S }, { type: 'reasoning-delta', text: S }] } }]
  for (const args of [...leaks, ...objects]) assert.ok(!/Zx81value|81818181/.test(recorded(args).local), JSON.stringify(args))
  const kept = 'The secretary wrote: tokens 512, max_tokens=4096. Reasoning: the crown element is stronger. Basic optics.'
  assert.ok(recorded({ output: kept }).local.includes(kept))
})

test('named reasoning and secrets are removed from printed objects, whole', () => {
  const S = 'SECRETTHOUGHT hide it'
  const long = `${S}\n`.repeat(12)
  const messages = [{ role: 'a', reasoning_content: S, content: 'kept-1' }, { reasoning: long, content: 'kept-1' }, { reasoningContent: `it's "${S}"`, content: 'kept-1' },
    { password: long, content: 'kept-1' }, { reasoning_details: [{ text: `it's "${S}" }` }], content: 'kept-1' }, { note: 1, thinking: `it's ${S}`, content: 'kept-1' }]
  const python = [`{'reasoning_content': 'We compare first. The '\n                      'second ${S} '\n                      "it's ${S}",\n 'content': 'kept-1'}`,
    `{'password': 'one '\r\n             'two ${S}',\r\n 'content': 'kept-1'}`, `{'password': b'one ${S}', 'content': 'kept-1'}`, `Message(reasoning_content='one ${S}', content='kept-1')`]
  for (const output of [...messages.flatMap(item => [item, { choices: [{ message: item }] }, [item]]).flatMap(item => [inspect(item, { depth: 9 }), inspect(item, { depth: 9, compact: false }), inspect(item, { depth: 9, breakLength: Infinity })]),
    ...python, ...python.map(text => JSON.stringify({ stdout: text }))]) {
    const text = recorded({ output }).local
    assert.ok(!text.includes('SECRETTHOUGHT') && text.includes('kept-1'), `${output}\n=> ${text}`)
  }
  assert.ok(!recorded({ output: `gap 5" log {"stdout":"{\\n  reasoning: '${S}',\\n  answer: 1\\n}"}` }).local.includes('SECRETTHOUGHT'), 'a stray quote')
  assert.ok(!recorded({ text: `<think>${S}</think>kept <think>a ${S}</think>` }).local.includes('SECRETTHOUGHT'))
  assert.ok(recorded({ text: 'A <think> tag, never closed' }).local.includes('never closed'))
  assert.ok(recorded({ output: `{\n  'password': 'x'\n  "visible": "y" }` }).local.includes('visible'), 'the next name is no piece of the value')
  for (const kept of ['reasoning: the crown is cheaper', 'My reasoning: "crown" first', '{ reasoning: null, thinking: 3 }']) {
    assert.ok(recorded({ output: kept }).local.includes(JSON.stringify(kept).slice(1, -1)), kept)
  }
})

test('reasoning blocks printed by a tool are removed, what surrounds them stays', () => {
  const S = 'Zx81value'
  const block = { type: 'reasoning', text: `${S} "quoted" } ] \\ it's\n${S}`, meta: { a: [S] } }
  const session = JSON.stringify({ type: 'assistant/message', data: { content: [{ type: 'text', text: 'kept-1' }, block, { type: 'text', text: 'kept-2' }] } })
  const last = JSON.stringify({ a: 'kept-1', content: [{ text: `${S} { [`, id: 'x', type: 'redacted_thinking' }], b: 'kept-2' })
  const outputs = [session, last, `$ cat log\nkept-1\n${session}\n${last}\nkept-2`, JSON.stringify({ out: session, b: 'kept-2' }), JSON.stringify([JSON.stringify([session, last])]),
    `kept-1 {'type': 'thinking', 'text': "it's ${S}", 'n': ['${S}']} kept-2`, `kept-1 { type: 'reasoning-delta', delta: '${S} }' } kept-2`,
    `kept-1\n${S}","type":"reasoning"}\nkept-2`, `kept-1 kept-2 {"type":"reasoning","text":"${S}`]
  for (const output of outputs) {
    const { local } = recorded({ output })
    assert.ok(!local.includes(S), `${output} -> ${local}`)
    assert.ok(local.includes('kept-1') && local.includes('kept-2'), `${output} -> ${local}`)
  }
  // Text inside text, a member that holds an object, and a block whose mark lies beyond the cut.
  const inner = JSON.stringify({ reasoning_content: `Try "crown" first. ${S}`, content: 'kept-1', password: `ab"${S}`, credentials: { value: S } })
  const pretty = JSON.stringify({ a: 'kept-1', reasoning: { text: S, more: [S] }, reasoning_details: [{ text: `${S} "]}` }], b: 'kept-2' }, null, 2)
  const deep = { a: 'kept-1', in: { in: { in: { content: [{ text: `${S} "\n`, type: 'reasoning' }] } } }, z: 'kept-2' }
  for (const output of [JSON.stringify(deep, null, 4), JSON.stringify(deep, null, 8), JSON.stringify({ deep: JSON.stringify(deep, null, 1) }), JSON.stringify({ body: inner, b: 'kept-2' }), JSON.stringify([JSON.stringify({ body: inner, b: 'kept-2' })]), pretty, JSON.stringify({ pretty }),
    `{"a":"kept-1","reasoning_content":null,"b":"kept-2"}`, `kept-1 {"text":"${`${S} `.repeat(9000)}","type":"reasoning"} kept-2`]) {
    const { local } = recorded({ output })
    assert.ok(!local.includes(S) && local.includes('kept-1') && local.includes('kept-2'), `${output.slice(0, 200)} -> ${local.slice(0, 400)}`)
  }
  assert.ok(recorded({ output: 'x'.repeat(9 << 20) }).local.includes('<omitted>'))
  for (const kept of ['The "type":"reasoning" member marks a block, others stay.', 'type: reasoning, then answer', '{"type":"text","text":"reasoning"}']) {
    assert.ok(JSON.parse(recorded({ output: kept }).local).local?.output === kept || recorded({ output: kept }).local.includes(JSON.stringify(kept)), kept)
  }
})

test('user names in paths do not stay', () => {
  for (const path of ['PATH=/usr/bin:/home/alice/bin', 'err:/home/alice/x.txt', '2>/home/alice/log', '-I/home/alice/include', '/home/alicé/plan/x.json', '~/alice/x',
    'C:\\Users\\Jane alice\\Plan b\\a.docx', 'C:/Users/alice/a', '\\\\srv\\alice\\x', '\\\\\\\\srv\\\\alice\\\\x', 'file:///home/alice/x']) {
    const { local } = recorded({ output: `see ${path} now` })
    assert.ok(!/alic/.test(local), `${path} -> ${local}`)
    assert.ok(local.includes('now'), path)
  }
  const kept = 'https://example.org/docs/a and 3 mm/s and and/or'
  assert.ok(recorded({ output: kept }).local.includes(kept))
})

test('the shared tier opens fields by name, never by how a value looks', () => {
  const { open } = recorded({ text: 'Hunter2Secret', output: '9f86d081884c7d659a2feaa0c55ad015', input: { operation: 'buy acme corp', model: 'alice/private', 'Merger.docx': 1 },
    operation: 'Dr. Jane Doe is leaving: tell no one', label: 'Acme-takeover', invented: 'Acme-field', 'Private-key-name': 3, call: 'c-1', model: 'org/m:1' })
  assert.ok(!/Hunter2|9f86d0818|acme|alice|Merger|Jane|Acme|Private-key/i.test(open), open)
  assert.ok(open.includes('"call":"c-1"') && open.includes('"model":"org/m:1"') && open.includes('sha256'))
})

test('what a managed run enforces is readable in the shared tier', () => {
  const coverage: Coverage = { observer: 'attached', numerical: 'provider', review_packets: 'provider', review_omits: ['prescriptions'], delivery: 'ledger',
    external_information: 'tools-disabled', physical_cores: 'not-enforced-here', capacity: 'not-enforced-here' }
  assert.deepEqual(shared('run-start', { coverage }), { coverage })
})

test('the recorder answers quickly on hostile text and shared references', () => {
  const size = 1 << 20
  const texts = ['0123456789abcdef', '-', 'a-', 'a.', 'a@a.', 'password', 'password=\\', '"', '/a', '\\', 'eyJaaaaaaaaa-', 'Basic ', ' ', 'type":"reasoning"}', '{"type":"reasoning",', '"type":"thinking",', 'type\\', '\\"'].map(part => part.repeat(Math.ceil(size / part.length)))
  let nested: unknown = 'leaf'
  for (let depth = 0; depth < 31; depth++) nested = [nested, nested]
  const cycle: Record<string, unknown> = {}
  Object.assign(cycle, { a: cycle, b: cycle })
  const numbers = Object.fromEntries(Array.from({ length: 300_000 }, (_, index) => [`member-${index}`, index]))
  for (const output of [...texts, nested, cycle, numbers]) {
    const from = performance.now()
    recorded({ output })
    const took = performance.now() - from
    // Far above what it takes on a loaded machine, far below what a quadratic pattern needs.
    assert.ok(took < 10_000, `${typeof output === 'string' ? output.slice(0, 12) : 'object'}: ${Math.round(took)} ms`)
  }
})

test('a failing recorder and a malformed event never reach the host', () => {
  const observer = createObserver({ runId: RUN, sources: [], record() { throw new Error('disk full') } })
  const hostile = new Proxy({}, { get() { throw new Error('trap') } })
  for (const value of [undefined, null, 7, 'text', [], {}, hostile, { ...boundary(), at_us: 1.5 }, { ...boundary(), args: null }]) {
    assert.doesNotThrow(() => observer.observe(value as never))
  }
  observer.observe(boundary({ returned: true }))
  const { status, coverage } = observer.report()
  assert.equal(status, 'unknown')
  assert.ok(coverage.problems.some(item => item.code === 'RECORD_FAILED') && coverage.problems.some(item => item.code === 'EVENT_INVALID'))
})

test('nothing follows a record that could not be stored', () => {
  const stored: StreamRecord[] = []
  let calls = 0
  const observer = createObserver({ runId: RUN, sources: [], record(record) { calls++; if (calls === 3) throw new Error('disk full'); stored.push(record) } })
  for (let count = 0; count < 4; count++) observer.observe(boundary())
  observer.end()
  assert.deepEqual(stored.map(record => record.type), ['run', 'event'])
  assert.equal(observer.report().coverage.problems.filter(item => item.code === 'RECORD_FAILED').length, 1)
})

test('an event changed by its host after delivery stays as it was recorded', () => {
  const observer = createObserver({ runId: RUN, sources: [] })
  const args = { operation: 'job', allowed: false, code: 'DENIED' }
  const outcome = observer.submit('host', event('authorize', args))
  args.allowed = true
  assert.equal(outcome.status === 'recorded' && outcome.record.args.allowed, false)
})

test('a recorded stream replays to the same report, and an interrupted one says so', t => {
  const root = mkdtempSync(join(tmpdir(), 'oso-observe-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const path = join(root, 'run.ndjson')
  const file = ndjsonFile(path)
  let now = 0
  const observer = createObserver({ runId: RUN, manifest: manifest(), startedUtc: '2026-01-01T00:00:00.000Z', now: () => now += 7,
    sources: [{ name: 'host', clock: 'monotonic', channels: ['receipts', 'boundary', 'signals'] }], record: record => file.write(record) })
  for (const item of [receipt('running', 20), ask(), receipt('succeeded', 90), boundary({ returned: true })]) observer.observe(item)
  const unclosed = readFileSync(path, 'utf8')
  observer.end()
  file.close()
  if (process.platform !== 'win32') assert.equal(statSync(path).mode & 0o777, 0o600)
  assert.throws(() => ndjsonFile(path), { code: 'EEXIST' })
  const whole = readFileSync(path, 'utf8')
  assert.deepEqual(replayReport(whole), observer.report())
  assert.deepEqual(readStream(whole).records.flatMap(record => record.type === 'event' ? [record.times.observed_us] : []), [7, 14, 21, 28])
  assert.equal(replayReport(unclosed).coverage.closed, false)
  // Cut inside the last boundary: the stop is gone, not guessed.
  const torn = replayReport(unclosed.slice(0, -20))
  assert.deepEqual([torn.status, torn.first_stop], ['unknown', null])
  assert.ok(torn.coverage.problems.some(item => item.code === 'TORN_RECORD'))
})

test('a stream with another version, order or cause statement is refused', () => {
  const run = text(runOf([receipt('running', 20), receipt('failed', 30), boundary({ returned: true })]))
  const lines = run.trimEnd().split('\n')
  const join = (...items: string[]): string => items.join('\n') + '\n'
  assert.throws(() => readStream(run.replace('run-observation.v1', 'run-observation.v2')), { code: 'SCHEMA_UNSUPPORTED' })
  assert.throws(() => readStream(join(lines[0]!, lines[2]!, lines[1]!, ...lines.slice(3))), { code: 'STREAM_INVALID' })
  assert.throws(() => readStream(join(lines[0]!, ...lines.slice(2))), { code: 'STREAM_INVALID' })
  assert.throws(() => readStream(join(...lines.slice(1))), { code: 'STREAM_INVALID' })
  assert.throws(() => readStream(run.replace('"causes":[]', '"causes":["gone"]')), { code: 'STREAM_INVALID' })
  assert.throws(() => readStream(join(lines[0]!, '{not json', ...lines.slice(1))), { code: 'STREAM_INVALID' })
})

test('the input digest is no artifact, a finished result is', () => {
  const result = reportOf([receipt('succeeded', 10), boundary({ returned: true })])
  assert.ok(!JSON.stringify(result.artifact_refs).includes(INPUT))
  assert.equal(result.artifact_refs[0]?.sha256, 'b'.repeat(64))
})
