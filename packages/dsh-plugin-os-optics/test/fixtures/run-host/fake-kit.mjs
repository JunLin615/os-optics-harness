#!/usr/bin/env node
// Stands in for a Python with the Kit (src/run-host/bridge.py) in tests without one. `argv[0]` of a job names its behaviour.
// The ledger keeps what it is given and refuses an action named in OS_OPTICS_TEST_REFUSE.
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

const send = value => process.stdout.write(JSON.stringify(value) + '\n')
const FILE = join(process.cwd(), 'delivery.json')
const waiting = new Map()

const receipt = ({ run_id, job, attempt, input_sha256 }, more) => ({ run_id, job, attempt, execution: `x-${job}`, input_sha256, verified: true,
  reconciled: true, started_us: 1, user_us: 30, system_us: 5, wall_us: 40, ...more })
const result = 'b'.repeat(64)
const done = (request, measurements, conditions, design) => ({ receipt: receipt(request, { status: 'succeeded', result_sha256: result }), reason: null, boundary: 'local',
  coverage: 'waited_descendants', output: 'text', result: { measurements, conditions, design } })

const STOPS = [['fatal', 'fatal_fault'], ['hard', 'hard_boundary'], ['pending', null], ['returned', 'other_return']]
function append(event) {
  const document = existsSync(FILE) ? JSON.parse(readFileSync(FILE, 'utf8')) : { events: [] }
  const entry = { id: `e${document.events.length}`, accepted: true, causes: [], stop: document.events.at(-1)?.stop ?? null, ...event }
  if (event.action === 'boundary') {
    const kind = STOPS.find(([flag]) => event.args[flag])?.[1]
    entry.boundary = kind ?? 'running'
    entry.stop ??= kind ?? null
  }
  document.events.push(entry)
  writeFileSync(FILE, JSON.stringify({ ...document, head: entry.id }))
  return entry
}

const ops = {
  probe: ({ boundary }) => { if (boundary === 'strict') throw Object.assign(new Error('no such boundary here'), { code: 'BOUNDARY_UNAVAILABLE' }) },
  open: () => ({}),
  run(request, id) {
    const [behaviour] = request.argv
    if (behaviour === 'readings') return done(request, [{ quantity: 'mtf', unit: '1', value: 0.4 }], { cutoff: 50 })
    if (behaviour.startsWith('names ')) return done(request, [{ quantity: 'mtf', unit: '1', value: 0.5 }], undefined, behaviour.slice(6))
    if (behaviour.startsWith('conditions ')) return done(request, [{ quantity: 'mtf', unit: '1', value: 0.5 }], JSON.parse(behaviour.slice(11)))
    if (behaviour === 'exits') return { ...done(request), output: JSON.stringify(request.result_exits ?? []) }
    if (behaviour === 'garbage') return process.stdout.write('{"id":NaN}\n')
    if (behaviour === 'late') {
      for (const attempt of [1, 2]) send({ receipt: { ...receipt(request, { status: 'running', reconciled: undefined }), attempt } })
      return done(request)
    }
    if (behaviour === 'sentence') return done(request, [{ quantity: 'mtf', unit: '1', value: 0.4, note: 'my best' }], { note: 'This is my best design.' })
    if (behaviour === 'refused') throw Object.assign(new Error('the inputs changed'), { code: 'INPUT_CHANGED', admitted: false })
    if (behaviour === 'lost') throw Object.assign(new Error('no final counter'), { code: 'STATE_CORRUPT', admitted: true })
    send({ receipt: receipt(request, { status: 'running', reconciled: undefined }) })
    return new Promise(resolve => { waiting.set(id, () => resolve({ receipt: receipt(request, { status: 'cancelled' }), reason: 'cancel_requested', boundary: 'local', coverage: 'waited_descendants' })) })
  },
  cancel: ({ job }) => { waiting.get(job)?.(); return true },
  issue({ instance, config }) {
    append({ action: 'init', instance, args: { config: { ...config, run_id: 'ledger-run' } } })
    return { path: FILE }
  },
  write({ instance, action, data, causes }) {
    if (action === process.env.OS_OPTICS_TEST_REFUSE) throw Object.assign(new Error('refused'), { code: 'DELIVERY_DENIED' })
    return append({ action, instance, args: data, causes })
  },
  packets() {
    const found = JSON.parse(readFileSync(FILE, 'utf8')).events.filter(event => event.args.measurements)
    return { packets: { initial: { raw: found.map((event, index) => ({ case: `case-${index}`, readings: event.args.measurements })) } },
      receipts: Object.fromEntries(found.map((event, index) => [`case-${index}`, event.id])) }
  },
  neutral: ({ files }) => {
    const project = JSON.parse(readFileSync(files[0], 'utf8'))
    return project.refuse ? { project: null, refused: ['design.json: PROJECT_INCOMPLETE: the Engine could not lower the entire Project'] } : { project, refused: [] }
  },
  replay() {
    const { events, head } = JSON.parse(readFileSync(FILE, 'utf8'))
    const last = new Map(events.filter(event => event.action === 'receipt').map(({ args }) => [args.job, args.user_us + args.system_us]))
    const spent = [...last.values()].reduce((sum, value) => sum + value, 0)
    const { stop } = events.at(-1)
    return { event_id: head, run_id: 'ledger-run', budget_us: 1000, revision: 0, snapshots: {}, stop, stop_spent: stop && spent, spent_us: spent }
  },
}

send({ id: 0, value: true })
createInterface({ input: process.stdin }).on('line', async (line) => {
  const { id, op, args } = JSON.parse(line)
  try { send({ id, value: await ops[op](args, id) ?? null }) } catch ({ code, message, admitted }) { send({ id, error: { code, message, admitted } }) }
}).on('close', () => { process.exit(0) })
