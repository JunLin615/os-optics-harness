/** The host plugin of a managed run on a stand-in for the Kit's process. The real Kit is in test/integration/run-host.test.ts. */
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { NumericalRequest, RunManifest } from '../../src/team-control/contract.ts'
import { sha256 } from '../../src/team-control/canonical.ts'
import type { StreamHeader, StreamRecord } from '../../src/run-observation/contract.ts'
import { createObserver } from '../../src/run-observation/observer.ts'
import { CONTROL_SOURCE } from '../../src/run-observation/plugin.ts'
import { PLACE_FILE, apply, checkConfig, resume } from '../../src/run-host/index.ts'
import { KitLedger } from '../../src/run-host/ledger.ts'
import { KitMeter } from '../../src/run-host/numerical.ts'

const python = fileURLToPath(new URL('../fixtures/run-host/fake-kit.mjs', import.meta.url))
const skip = process.platform === 'win32' ? 'the stand-in is a script with a shebang' : false
const manifest: RunManifest = { schema: 'os-optics.run.v1', run_id: 'r1', task: 't1', arm: 'B0', capacity: 2, budget_us: 1000, wall_limit_us: 60_000_000,
  physical_cores: 1, max_calls: 4, model_ref: 'm', meter: 'host' }
const digest = 'a'.repeat(64)
const FLAGS = { fatal: false, hard: false, pending: false, authority_ended: false, waiting: false, returned: false, reason: 'x' }

function folder(t: TestContext): string {
  const root = mkdtempSync(join(tmpdir(), 'oso-run-host-'))
  t.after(() => { rmSync(root, { recursive: true, force: true }) })
  return root
}

test('a setting that could only fail during the run is refused before it', (t) => {
  const root = folder(t)
  const observation = { stream: join(root, 's'), report: join(root, 'r') }
  const numerical = { python, state: join(root, 'state') }
  const delivery = { python, seed: join(root, 'seed.json') }
  assert.ok(checkConfig({ observation, numerical, delivery }))
  writeFileSync(join(root, 'old'), '')
  for (const [config, why] of [
    [{}, /stream/], [{ observation: { ...observation, stream: 'relative' } }, /absolute/], [{ observation: { ...observation, report: join(root, 'old') } }, /exists/],
    [{ observation, delivery }, /needs numerical/], [{ observation, numerical: { ...numerical, boundary: 'weak' } }, /boundary/],
    [{ observation, numerical: { ...numerical, budget: 1 } }, /unknown setting/], [{ observation, extra: {} }, /unknown part/],
  ] as const) assert.throws(() => checkConfig(config), why)
})

const request = (job: string, behaviour: string, more: Partial<NumericalRequest> = {}): NumericalRequest => ({ run_id: 'r1', job, attempt: 1, kind: 'optics',
  input_sha256: digest, remaining_us: 1000, deadline_us: 60_000_000, now_us: 7, origin_us: 0, physical_cores: 1, argv: ['the agent\'s words'], launch: [behaviour], cwd: tmpdir(),
  input_document: '{}', inputs: [], environment: {}, ...more })

test('a job is reported as the meter measured it, and what never started costs nothing', { skip }, async (t) => {
  const root = folder(t)
  const meter = new KitMeter({ python, state: join(root, 'state') }, manifest)
  t.after(() => meter.close())
  await meter.prepare()
  const design = join(root, 'design.json')
  const project = (glass: number): string => JSON.stringify({ components: [], glass })
  writeFileSync(design, project(1))
  const run = (job: string, behaviour: string, more: Partial<NumericalRequest> = {}, signal = new AbortController().signal, onReceipt = (): void => {}) =>
    meter.run(request(job, behaviour, more), { signal, onReceipt })

  const measured = await run('j1', 'readings', { inputs: [design] })
  assert.equal(measured.receipt.status, 'succeeded')
  assert.deepEqual(measured.receipt.measurements, [{ quantity: 'mtf', unit: '1', value: 0.4 }])
  writeFileSync(design, project(2))
  const record = meter.records.get('j1')!
  assert.deepEqual(record.conditions, { cutoff: 50 })
  const kept = (job: string): string[] => meter.records.get(job)!.files.map(file => readFileSync(file, 'utf8'))
  assert.deepEqual(kept('j1'), [project(1)], 'a later review describes the design that was computed')
  // A second attempt of the same job, and then another job with the same file: each has a copy of its own.
  await run('j1', 'readings', { inputs: [design], attempt: 2 })
  writeFileSync(design, project(3))
  await run('j1b', 'readings', { inputs: [design] })
  assert.deepEqual([kept('j1'), kept('j1b')], [[project(2)], [project(3)]])

  // The design an optimizer started from is not the one it measured. Only the program can name that.
  const blind = await run('o1', 'readings', { inputs: [design], kind: 'optimizer' })
  assert.deepEqual([blind.receipt.status, kept('o1')], ['succeeded', []])
  assert.match(blind.output!, /Name its file in "design"/)
  writeFileSync(join(root, 'better.json'), project(4))
  assert.doesNotMatch((await run('o2', 'names better.json', { inputs: [design], kind: 'optimizer', cwd: root })).output!, /design/)
  assert.deepEqual(kept('o2'), [project(4)])
  mkdirSync(join(root, 'inner'))
  await run('o3', 'names ../better.json', { cwd: join(root, 'inner') })
  assert.deepEqual(kept('o3'), [], 'only a file of its own folder')

  const claimed = await run('j2', 'sentence')
  assert.equal(claimed.receipt.measurements, undefined)
  assert.match(claimed.output!, /not on record as readings/)
  assert.equal(meter.records.get('j2')!.conditions, undefined, 'an opinion is no condition')

  const told = await run('j2b', 'conditions {"frequency_cyc_per_mm":50,"pupil_samples":[64,128],"preferred_design":"refocused","lead_verdict":"rebent-is-worse-drop-it","spent_percent":53,"focus_mm":"best"}')
  assert.deepEqual(meter.records.get('j2b')!.conditions, { frequency_cyc_per_mm: 50, pupil_samples: [64, 128] }, 'settings only, under the name of a setting')
  assert.match(told.output!, /Some conditions are not on record/)

  // Only the command itself has a verdict in its exit code. The job log of the stand-in shows what the Kit was asked for.
  const asked = async (job: string, argv: string[]): Promise<unknown> => JSON.parse((await run(job, 'exits', { argv })).output!)
  assert.deepEqual(await asked('v1', ['os-optics-kit', 'study', 'imaging', 'evaluate', 'a.json']), [1, 2, 3])
  assert.deepEqual(await asked('v2', ['python3', '-m', 'os_optics', 'project', 'run', 'project.json']), [1, 2], 'code 3 says that it did not complete')
  for (const [i, argv] of [['bash', '-c', 'os-optics project run project.json; python3 measure.py'], ['python3', 'driver.py', 'os-optics', 'project', 'run'],
    ['os-optics', 'project', 'run', 'project.json', '--status-contract', 'execution'], ['./os-optics', 'project', 'run', 'project.json']].entries()) assert.deepEqual(await asked(`w${i}`, argv), [])

  // A job inherits the contract of this process, and another contract gives the codes other meanings.
  const before = process.env.OS_OPTICS_STATUS_CONTRACT
  t.after(() => { if (before === undefined) delete process.env.OS_OPTICS_STATUS_CONTRACT; else process.env.OS_OPTICS_STATUS_CONTRACT = before })
  for (const [contract, exits] of [['execution', []], ['aggregate', []], ['Requirements', [1, 2]], ['', [1, 2]]] as const) {
    process.env.OS_OPTICS_STATUS_CONTRACT = contract
    assert.deepEqual(await asked(`c-${contract}`, ['os-optics', 'project', 'run', 'project.json']), exits, contract)
  }
  delete process.env.OS_OPTICS_STATUS_CONTRACT

  const refused = await run('j3', 'refused')
  assert.deepEqual([refused.receipt.status, refused.receipt.user_us, refused.receipt.system_us, refused.receipt.verified], ['failed', 0, 0, true])
  await assert.rejects(run('j4', 'lost'), { code: 'STATE_CORRUPT' }, 'an unknown charge is never reported as none')

  const attempts: number[] = []
  await meter.run(request('j6', 'late', { attempt: 2 }), { signal: new AbortController().signal, onReceipt: (receipt) => { attempts.push(receipt.attempt) } })
  assert.deepEqual(attempts, [2], 'a late counter of the first attempt is none of the second')

  const stop = new AbortController()
  const cancelled = await run('j5', 'wait', {}, stop.signal, () => { stop.abort() })
  assert.equal(cancelled.receipt.status, 'cancelled')
  assert.deepEqual(meter.quality, { boundaries: ['local'], coverage: ['waited_descendants'] })
})

test('a plugin that was set up wrongly refuses the run, whatever its meter', (t) => {
  const root = folder(t)
  const refusal = (config: object, meter: RunManifest['meter']): string[] => {
    const refused: string[] = []
    const control = { manifest: { ...manifest, meter }, observe: () => () => {}, report: () => ({}), provideNumerical() { throw new Error('unexpected') },
      provideReviewPackets() {}, provideDelivery() { throw new Error('unexpected') }, refuse(error: Error) { refused.push(error.message) } }
    apply({ inject: (_names: string[], use: (scope: object) => void) => { use({ osOpticsRunControl: control }) }, effect() {}, on() {}, get: () => undefined } as never, config)
    return refused
  }
  assert.match(refusal({ observation: { stream: 'relative', report: join(root, 'r') } }, 'manual')[0]!, /absolute/)
  assert.match(refusal({ observation: { stream: join(root, 's'), report: join(root, 'r') }, numerical: { python, state: join(root, 'state') } }, 'manual')[0]!, /meter "host"/)
})

test('a boundary that this machine lacks refuses the run instead of a weaker one', { skip }, async (t) => {
  const meter = new KitMeter({ python, state: join(folder(t), 'state'), boundary: 'strict' }, manifest)
  t.after(() => meter.close())
  await assert.rejects(meter.prepare(), { code: 'BOUNDARY_UNAVAILABLE' })
  // Its jobs would all fail, because they start in a sandbox of their own.
  const nested = new KitMeter({ python: '/nowhere', state: join(folder(t), 'state'), boundary: 'strict' }, manifest, () => true)
  await assert.rejects(nested.prepare(), /file sandbox/)
})

test('an answer that is no JSON fails the job, not the host', { skip }, async (t) => {
  const meter = new KitMeter({ python, state: join(folder(t), 'state') }, manifest)
  t.after(() => meter.close())
  await meter.prepare()
  await assert.rejects(meter.run(request('j1', 'garbage'), { signal: new AbortController().signal, onReceipt: () => {} }), { code: 'KIT_UNAVAILABLE' })
})

/** One run, reported by hand. */
async function delivery(t: TestContext, environment: Record<string, string> = {}, design = '{"glass":1}', warn?: (message: string) => void) {
  const root = folder(t)
  const work = join(root, 'work')
  mkdirSync(work)
  const seen: StreamRecord[] = []
  let header: StreamHeader | undefined
  let ledger: KitLedger | undefined
  const observer = createObserver({ runId: 'r1', manifest: manifest as never, startedUtc: '2026-01-01T00:00:00.000Z', sources: [CONTROL_SOURCE], now: () => 0, record: (record) => {
    if (record.type === 'run') header = record
    else seen.push(record)
    ledger?.notify(record)
  } })
  const file = join(root, 'design.json')
  writeFileSync(file, design)
  ledger = new KitLedger({ python, seed: file }, manifest, () => ({ header: header!, records: seen }), new Map([['j1', { files: [file], conditions: { cutoff: 50 } }]]),
    (place) => { writeFileSync(join(root, PLACE_FILE), JSON.stringify(place)) }, warn)
  t.after(() => ledger!.finish().catch(() => {}))
  await ledger.issue({ instance: 'owner', brief: 'Design a lens.', folder: work, environment })
  let next = 0
  const say = (at_us: number, actor: string, role: string, action: string, args: object, causes: string[] = []): string => {
    const source_id = `s${next++}`
    assert.equal(observer.submit(CONTROL_SOURCE.name, { run_id: 'r1', source_id, at_us, actor, role, action, args, causes }).status, 'recorded')
    return source_id
  }
  const written = (): { action: string; instance: string; causes: string[]; id: string }[] => JSON.parse(readFileSync(join(work, 'delivery.json'), 'utf8')).events
  const assign = say(0, 'host-1', 'host', 'assign', { post: 'designer', previous: null, instance: 'owner' })
  /** A decision, its job and the result. */
  const work1 = (): string => {
    const decision = say(1, 'owner', 'designer', 'decision', { decision: 'd1' }, [assign])
    const job = say(2, 'owner', 'designer', 'job', { job: 'j1', kind: 'optics', input_sha256: digest }, [decision])
    return say(50, 'host-1', 'host', 'receipt', { run_id: 'r1', job: 'j1', attempt: 1, execution: 'x1', input_sha256: digest, status: 'succeeded', verified: true, reconciled: true,
      started_us: 3, user_us: 30, system_us: 5, wall_us: 40, result_sha256: digest, measurements: [{ quantity: 'mtf', unit: '1', value: 0.4 }] }, [job])
  }
  return { root, ledger, say, written, work1, observer, stream: () => ({ header: header!, records: seen }) }
}

test('one writer records the team and the host in order and settles the ledger', { skip }, async (t) => {
  const { ledger, say, written, work1 } = await delivery(t)
  const receipt = work1()
  await ledger.enter()
  assert.deepEqual(written().map(({ action, instance }) => `${action} ${instance}`), ['init owner', 'decision owner', 'job owner', 'receipt host-1'])
  assert.deepEqual(written()[1]!.causes, ['e0'], 'the mandate is the issue of the delivery')
  const call = say(60, 'owner', 'designer', 'call-start', { call: 'c1', model: 'm', started_us: 60 })
  say(61, 'owner', 'designer', 'observe', { call: 'c1' }, [receipt])
  say(70, 'owner', 'designer', 'call-end', { call: 'c1', ended_us: 70, provider_us: null }, [call])
  await new Promise(resolve => setTimeout(resolve, 60))
  assert.equal(written().length, 4, 'nothing is written while an agent edits')
  await ledger.enter()
  assert.equal(written().length, 7, 'another agent does not wait for the first one')
  assert.deepEqual([await ledger.leave(), await ledger.leave()], [{ closed: false }, { closed: false }])
  say(80, 'host-1', 'host', 'run-state', { ...FLAGS, returned: true })
  await ledger.finish()
  assert.deepEqual(written().slice(4).map(({ action }) => action), ['call-start', 'observe', 'call-end', 'boundary'])
  assert.equal(ledger.result?.state, 'settled')
  assert.equal(ledger.result?.stop, 'other_return')
  assert.deepEqual(ledger.result?.membership.differences, [])
})

test('a review gets the ledger\'s packets with the run\'s own names for the results', { skip }, async (t) => {
  const { ledger, work1 } = await delivery(t)
  const receipt = work1()
  const { receipts, evidence } = await ledger.freeze({ review: 'v1' })
  assert.deepEqual(receipts, { 'case-0': receipt })
  assert.deepEqual(evidence, { 'case-0': { prescription: { glass: 1 }, conditions: { cutoff: 50 } } })
  await ledger.finish().catch(() => {})
})

test('a prescription the Kit refuses to show is left out, and the host\'s log says why', { skip }, async (t) => {
  const warnings: string[] = []
  const { ledger, work1 } = await delivery(t, {}, '{"refuse":true}', (message) => { warnings.push(message) })
  work1()
  const { evidence } = await ledger.freeze({ review: 'v1' })
  assert.deepEqual(evidence, { 'case-0': { conditions: { cutoff: 50 } } })
  assert.equal(warnings.length, 1)
  assert.match(warnings[0]!, /case-0 of job j1: the Kit refused design\.json: PROJECT_INCOMPLETE/)
  await ledger.finish().catch(() => {})
})

test('after a refusal the writer stops, and the run does not count as recorded', { skip }, async (t) => {
  const { ledger, say, written, work1 } = await delivery(t, { OS_OPTICS_TEST_REFUSE: 'job' })
  work1()
  await assert.rejects(ledger.enter(), { code: 'DELIVERY_DENIED' })
  say(80, 'host-1', 'host', 'run-state', { ...FLAGS, returned: true })
  await assert.rejects(ledger.finish(), { code: 'DELIVERY_DENIED' })
  assert.deepEqual(written().map(({ action }) => action), ['init', 'decision'], 'no later event takes the place of the refused one')
  assert.equal(ledger.result?.state, 'open')
  assert.deepEqual(ledger.result?.refused, { action: 'job', code: 'DELIVERY_DENIED' })
})

test('live counters reach the ledger with the next other event, and only the last of each job', { skip }, async (t) => {
  const { ledger, say, written } = await delivery(t)
  const jobs = [1, 2, 3].map((n) => say(1, 'owner', 'designer', 'job', { job: `j${n}`, kind: 'optics', input_sha256: digest },
    [say(1, 'owner', 'designer', 'decision', { decision: `d${n}` }, ['s0'])]))
  await ledger.enter()
  await ledger.leave()
  await new Promise(resolve => setTimeout(resolve, 60))
  const issued = written().length
  const count = (status: string, at_us: number, n: number): string => say(at_us, 'host-1', 'host', 'receipt', { run_id: 'r1', job: `j${n + 1}`, attempt: 1, execution: `x${n}`, input_sha256: digest,
    status, verified: true, started_us: 1, user_us: at_us, system_us: 0, wall_us: at_us, ...status === 'running' ? {} : { reconciled: true } }, [jobs[n]!])
  for (let at = 2; at < 60; at++) for (const n of [0, 1, 2]) count('running', at, n)
  await new Promise(resolve => setTimeout(resolve, 60))
  assert.equal(written().length, issued, 'nothing else happened')
  await ledger.enter()
  assert.equal(written().length, issued + 3, 'an agent that uses the Kit reads the charge as it is')
  await ledger.leave()
  await new Promise(resolve => setTimeout(resolve, 60))
  for (let at = 60; at < 90; at++) for (const n of [0, 1, 2]) count('running', at, n)
  for (const n of [0, 1, 2]) count('failed', 90, n)
  say(95, 'host-1', 'host', 'run-state', { ...FLAGS, returned: true })
  await ledger.finish()
  assert.deepEqual([ledger.result?.state, ledger.result?.membership.differences, written().length], ['settled', [], issued + 3 + 2 + 3 + 1])
})

test('a review text that the record would change is refused with the part to reword', () => {
  const ledger = new KitLedger({ python, seed: '' }, manifest, () => { throw new Error('unexpected') }, new Map(), () => {})
  assert.equal(ledger.unusable({ rules: 'The MTF at 50 lp/mm is at least 0.3.', explanations: 'The third form is best.' }), undefined)
  assert.match(ledger.unusable({ rules: 'First.\nSee /srv/project/criteria.md', explanations: 'x' })!, /^The rules .*path.*criteria/)
  assert.match(ledger.unusable({ rules: 'x', explanations: 'Password: none' })!, /^The explanations .*credential/)
})

test('an interrupted writer goes on from its private stream and repeats nothing', { skip }, async (t) => {
  const { root, ledger, say, written, work1, stream } = await delivery(t)
  work1()
  await ledger.enter()
  say(80, 'host-1', 'host', 'run-state', { ...FLAGS, returned: true })
  const before = written().map(({ id }) => id)
  const { header, records } = stream()
  writeFileSync(join(root, 'local.ndjson'), [header, ...records].map(record => JSON.stringify(record) + '\n').join(''))
  const first = await resume(join(root, 'local.ndjson'), root)
  assert.deepEqual([first.state, first.stop], ['settled', 'other_return'])
  assert.deepEqual(written().slice(0, before.length).map(({ id }) => id), before)
  const after = written()
  assert.equal(after.length, before.length + 1)
  await resume(join(root, 'local.ndjson'), root)
  assert.deepEqual(written(), after)
  await ledger.finish()
  assert.deepEqual(written(), after)
})
