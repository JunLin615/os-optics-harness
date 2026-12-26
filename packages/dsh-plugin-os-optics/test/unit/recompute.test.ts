/**
 * The Live page's "Recompute in the app" (os-optics-kit#250): the argument allow-list, the bridge message, the Host's
 * checks and run, and the client's confirmation and answers. The run with the real Kit is in
 * test/integration/recompute.test.ts.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseRunArguments, statusMessage, STATUS_MESSAGE_MAX } from '../../src/recompute-contract.ts'
import { Recomputations, calculationCompleted, recomputeRequest, runProcess, type ProcessEnd, type RecomputeDeps } from '../../src/recompute.ts'
import { acceptViewerMessage, recomputeStatus } from '../../src/client/viewer-protocol.ts'
import { recomputeHandler, type RecomputeConfirmation } from '../../src/client/recompute-client.ts'
import type { KitLaunch } from '../../src/team-observer.ts'
import type { RecomputeContext } from '../../src/client/viewer-pool.ts'

const KIT_ARGV = (w: string, extra: string[] = []) => ['live', 'run', `${w}/lens.json`, '--out-dir', `${w}/runs/old-recomputed`, '--case', 'stale',
  '--version', 'v2', '--channel', `${w}/.os-optics/live`, '--keep-current', ...extra]

// ---- the allow-list ----

test('a live run the Kit gives is accepted, with every path it names and the Engine arguments apart', () => {
  const parsed = parseRunArguments(KIT_ARGV('/w', ['--', '--ray-data', 'summary', '-o', '/w/v.json']))
  assert.equal(parsed.ok, true)
  if (!parsed.ok) return
  assert.equal(parsed.run.project, '/w/lens.json')
  assert.equal(parsed.run.outDir, '/w/runs/old-recomputed')
  assert.deepEqual(parsed.run.paths, ['/w/lens.json', '/w/runs/old-recomputed', '/w/.os-optics/live', '/w/v.json'])
  assert.deepEqual(parsed.run.engineArgs, ['--ray-data', 'summary', '-o', '/w/v.json'])
  const output = parseRunArguments([...KIT_ARGV('/w'), '--', '--output=/x/v.json'])
  assert.equal(output.ok && output.run.paths.at(-1), '/x/v.json', 'an Engine output file is a path to check')
  const short = parseRunArguments([...KIT_ARGV('/w'), '--', '-o/x/v.json'])
  assert.equal(short.ok && short.run.paths.at(-1), '/x/v.json')
})

test('anything but an exact live run is refused', () => {
  const refused = (argv: unknown, why: string) => {
    const parsed = parseRunArguments(argv)
    assert.equal(parsed.ok, false, why)
    if (!parsed.ok) assert.equal(parsed.refusal.code, 'INVALID_REQUEST')
  }
  refused(['view', 'run', '/w/p.json', '--out-dir', '/w/r'], 'another command')
  refused(['live', 'case', 'list'], 'another live action')
  refused('live run /w/p.json --out-dir /w/r', 'one string (a shell line)')
  refused(['live', 'run', '/w/p.json'], 'no run directory')
  refused(['live', 'run', '--out-dir', '/w/r'], 'no Project')
  refused(['live', 'run', '/w/p.json', '/w/q.json', '--out-dir', '/w/r'], 'two Projects')
  refused(['live', 'run', '/w/p.json', '--out-dir', '/w/r', '--out-dir', '/w/s'], 'an option twice')
  refused(['live', 'run', '/w/p.json', '--out-dir=/w/r'], '--opt=value')
  refused(['live', 'run', '/w/p.json', '--out-dir', '/w/r', '--chan', '/etc'], 'an abbreviation (argparse would take it)')
  refused(['live', 'run', '/w/p.json', '--out-dir', '/w/r', '--exec', 'x'], 'an option live run does not take')
  refused(['live', 'run', '/w/p.json', '--out-dir', '--case'], 'a value that is an option')
  refused(['live', 'run', '/w/p.json', '--out-dir', '/w/r\nrm -rf /'], 'a control character')
  refused(['live', 'run', '/w/p.json', '--out-dir', '/w/r\u0000'], 'NUL')
  refused(['live', 'run', '/w/p.json', '--out-dir', ''], 'an empty word')
  refused(['live', 'run', '/w/p.json', '--out-dir', 'x'.repeat(4097)], 'a word too long')
  refused(['live', 'run', ...Array.from({ length: 63 }, () => 'x')], 'too many words')
  for (const engine of ['--out-dir', '--out-dir=/x', '--out-d', '--o', '--out', '--progress', '--progress=text', '--prog', '--p']) {
    refused([...KIT_ARGV('/w'), '--', engine, 'none'], `the Engine argument ${engine} overrides what the Kit sets`)
  }
  refused([...KIT_ARGV('/w'), '--', '-o'], 'an Engine -o without a file')
})

test('a status message is cut to what the page shows; a reason must be a code', () => {
  assert.equal(statusMessage('x'.repeat(400))!.length, STATUS_MESSAGE_MAX)
  assert.equal(statusMessage('a\nb\u0007c'), 'a b c')
  assert.equal(statusMessage('  '), undefined)
  assert.deepEqual(recomputeStatus('r0123456789', 'refused', 'not a code', 'm'),
    { type: 'os-optics.recompute.status', v: 1, request_id: 'r0123456789', state: 'refused', message: 'm' })
  assert.deepEqual(recomputeStatus('r0123456789', 'refused', 'WORKSPACE_READ_ONLY'),
    { type: 'os-optics.recompute.status', v: 1, request_id: 'r0123456789', state: 'refused', reason: 'WORKSPACE_READ_ONLY' })
})

test('the bridge message is read field by field; a large one is not refused for its size alone', () => {
  const window = {}
  const accept = (data: unknown) => acceptViewerMessage({ origin: 'http://127.0.0.1:5000', source: window, data }, { window, origin: 'http://127.0.0.1:5000' })
  const base = { type: 'os-optics.recompute', v: 1, instance_id: 'i1', request_id: 'r0123456789abcdef', attempt: 'my.case/12', case: 'my.case',
                 argv: KIT_ARGV('/w'), command: 'os-optics-kit live run', run_dir: '/w/runs/old-recomputed' }
  const ok = accept(base)
  assert.equal(ok.ok, true)
  if (ok.ok && ok.message.type === 'os-optics.recompute') {
    assert.deepEqual(ok.message.request, { requestId: 'r0123456789abcdef', attempt: 'my.case/12', case: 'my.case', argv: KIT_ARGV('/w'),
                                           command: 'os-optics-kit live run', runDir: '/w/runs/old-recomputed' })
  }
  assert.equal(accept({ ...base, argv: [...KIT_ARGV('/w'), `--label`, 'x'.repeat(4000)] }).ok, true, 'over 4 KiB')
  for (const [bad, why] of [[{ v: 2 }, 'version'], [{ request_id: 'r 0123456789' }, 'id'], [{ attempt: 'my.case/0' }, 'attempt number'],
    [{ attempt: 'other/1' }, 'another case'], [{ argv: ['live'] }, 'too short'], [{ argv: ['live', 'run', 7] }, 'not text'],
    [{ run_dir: '' }, 'no run dir'], [{ command: 7 }, 'command'], [{ instance_id: '' }, 'instance'], [{ shell: true }, 'unknown member']] as const) {
    assert.equal(accept({ ...base, ...bad }).ok, false, why)
  }
})

// ---- the Host ----

function workspace() {
  const root = realpathSync(mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'oso-rc-')))
  const w = join(root, 'w')
  mkdirSync(join(w, '.os-optics', 'live'), { recursive: true })
  mkdirSync(join(w, 'runs'))
  writeFileSync(join(w, 'lens.json'), '{}')
  return { root, w, done: () => { rmSync(root, { recursive: true, force: true }) } }
}

const KIT: KitLaunch = { file: '/opt/oso/bin/os-optics-kit', args: ['-X', 'utf8'], via: 'packaged', root: '/opt/oso', unsetEnv: [], setEnv: {}, defaultEnv: {} }

function host(w: string, over: Partial<RecomputeDeps> = {}) {
  const started: { file: string; args: readonly string[]; cwd: string; env: NodeJS.ProcessEnv }[] = []
  const ends: ((end: ProcessEnd) => void)[] = []
  const runs = new Recomputations({
    registry: () => ({ resolveByPath: async (path: string) => (path === w || path === `${w}/` ? { id: 'w1', path: w } : undefined) }),
    env: { PATH: '/usr/bin', DSH_SESSION_ID: 'agent', DSH_OSO_ROOT_SESSION_ID: 'root', DSH_OSO_DESIGN_ID: 'd', OS_OPTICS_KIT_LIVE_AGENT: 'x', KEEP: 'y' },
    platform: 'linux',
    kit: async () => KIT,
    run: (file, args, options) => {
      started.push({ file, args, cwd: options.cwd, env: options.env })
      return { done: new Promise<ProcessEnd>((resolve) => { ends.push(resolve) }), stop: () => undefined }
    },
    ...over,
  })
  const body = (op: string, extra: Record<string, unknown> = {}) => ({
    op, request_id: 'r0123456789abcdef', workspace_path: w, session_id: 'conv-1', focused_id: 'conv-1', argv: KIT_ARGV(w),
    run_dir: `${w}/runs/old-recomputed`, ...extra,
  })
  return { runs, started, ends, body }
}

test('check, start and status: the Kit runs with the argument list in the workspace, the conversation named, and its end is told', async () => {
  const f = workspace()
  try {
    const h = host(f.w)
    assert.deepEqual(await h.runs.answer(h.body('check')), { state: 'ok', engine_args: [] })
    assert.equal(h.started.length, 0, 'a check starts nothing')
    assert.deepEqual(await h.runs.answer(h.body('start')), { state: 'started' })
    assert.equal(h.started.length, 1)
    const run = h.started[0]!
    assert.equal(run.file, KIT.file)
    assert.deepEqual(run.args, [...KIT.args, ...KIT_ARGV(f.w)], 'the list as it came, after the Kit\'s own arguments')
    assert.equal(run.cwd, f.w)
    assert.equal(run.env.OS_OPTICS_KIT_LIVE_SESSION, 'conv-1')
    assert.equal(run.env.KEEP, 'y')
    for (const gone of ['DSH_SESSION_ID', 'DSH_OSO_ROOT_SESSION_ID', 'DSH_OSO_DESIGN_ID', 'OS_OPTICS_KIT_LIVE_AGENT']) assert.equal(run.env[gone], undefined, gone)
    assert.deepEqual(await h.runs.answer(h.body('status')), { state: 'started' })
    const other = await h.runs.answer(h.body('start', { request_id: 'r-another-one-1' }))
    assert.equal(other.reason, 'BUSY')
    assert.equal((await h.runs.answer(h.body('check', { request_id: 'r-another-one-1' }))).reason, 'BUSY')
    h.ends[0]!({ exit: 0, stdout: '{}', stderr: '' })
    await new Promise(r => { setImmediate(r) })
    assert.deepEqual(await h.runs.answer(h.body('status')), { state: 'finished' })
    assert.equal(h.runs.busy, false)
    assert.equal((await h.runs.answer(h.body('status', { request_id: 'r-never-asked-1' }))).state, 'failed')
  } finally { f.done() }
})

test('a run that misses its target has finished; a refusal or a crash has failed, with the Kit\'s words', async () => {
  const f = workspace()
  try {
    const h = host(f.w)
    const end = async (id: string, result: ProcessEnd) => {
      await h.runs.answer(h.body('start', { request_id: id }))
      h.ends.at(-1)!(result)
      await new Promise(r => { setImmediate(r) })
      return h.runs.answer(h.body('status', { request_id: id }))
    }
    assert.deepEqual(await end('r-target-missed', { exit: 1, stdout: JSON.stringify({ execution: { complete: true } }, null, 1), stderr: '' }), { state: 'finished' })
    assert.deepEqual(await end('r-not-complete1', { exit: 1, stdout: JSON.stringify({ execution: { complete: false } }), stderr: 'boom' }),
      { state: 'failed', message: 'boom' })
    assert.deepEqual(await end('r-refused-00001', { exit: 4, stdout: '', stderr: 'warning\n{"error": {"code": "RUN_DIR_BUSY", "message": "another run writes it"}}\n' }),
      { state: 'failed', message: 'RUN_DIR_BUSY: another run writes it' })
    assert.equal(calculationCompleted(`{"execution": {"complete": true, "x": 1}, "rest": "${'x'.repeat(100)}`), true, 'a summary cut short')
  } finally { f.done() }
})

test('two starts at once run one Kit', async () => {
  const f = workspace()
  try {
    const h = host(f.w)
    const [a, b] = await Promise.all([h.runs.answer(h.body('start')), h.runs.answer(h.body('start', { request_id: 'r-another-one-1' }))])
    assert.deepEqual([a.state, b.state].sort(), ['refused', 'started'])
    assert.equal(h.started.length, 1)
  } finally { f.done() }
})

test('paths outside the workspace, also through a link, and a run directory other than the list\'s are refused', async () => {
  const f = workspace()
  try {
    const h = host(f.w)
    const reason = async (argv: string[], extra: Record<string, unknown> = {}) => {
      const answer = await h.runs.answer(h.body('start', { argv, ...extra }))
      return `${answer.state}:${answer.reason ?? ''}`
    }
    const outside = join(f.root, 'elsewhere')
    mkdirSync(outside)
    symlinkSync(outside, join(f.w, 'link'))
    const swap = (from: string, to: string) => KIT_ARGV(f.w).map(word => (word === from ? to : word))
    assert.equal(await reason(swap(`${f.w}/lens.json`, `${outside}/lens.json`)), 'refused:INVALID_REQUEST', 'a Project elsewhere')
    assert.equal(await reason(swap(`${f.w}/runs/old-recomputed`, `${f.w}/../escape`), { run_dir: `${f.w}/../escape` }), 'refused:INVALID_REQUEST', '..')
    assert.equal(await reason(swap(`${f.w}/runs/old-recomputed`, `${f.w}/link/run`), { run_dir: `${f.w}/link/run` }), 'refused:INVALID_REQUEST', 'through a link')
    assert.equal(await reason(swap(`${f.w}/runs/old-recomputed`, f.w), { run_dir: f.w }), 'refused:INVALID_REQUEST', 'the workspace itself')
    assert.equal(await reason(swap(`${f.w}/.os-optics/live`, '/tmp/channel')), 'refused:INVALID_REQUEST', 'a channel elsewhere')
    assert.equal(await reason([...KIT_ARGV(f.w), '--', '-o', '/etc/x.json']), 'refused:INVALID_REQUEST', 'an Engine output elsewhere')
    assert.equal(await reason(KIT_ARGV(f.w), { run_dir: `${f.w}/runs/other` }), 'refused:INVALID_REQUEST', 'another run directory')
    assert.equal(await reason(swap(`${f.w}/runs/old-recomputed`, 'runs/rel'), { run_dir: 'runs/rel' }), 'started:', 'a relative path inside the workspace')
    assert.equal(h.started.length, 1)
  } finally { f.done() }
})

test('read-only, browsing, an unknown workspace, no Kit and a malformed body are refused before anything runs', async () => {
  const f = workspace()
  try {
    const reason = async (h: ReturnType<typeof host>, extra: Record<string, unknown> = {}) => (await h.runs.answer(h.body('start', extra))).reason
    assert.equal(await reason(host(f.w, { readOnly: id => id === 'conv-1' })), 'WORKSPACE_READ_ONLY', 'the conversation is Read Only')
    assert.equal(await reason(host(f.w), { browsing: true }), 'WORKSPACE_READ_ONLY', 'browsing every design read-only')
    assert.equal(await reason(host(f.w, { writable: async () => false })), 'WORKSPACE_READ_ONLY', 'a folder that cannot be written')
    assert.equal(await reason(host(f.w, { kit: async () => ({ missing: 'path', path: '' }) })), 'KIT_UNAVAILABLE')
    assert.equal(await reason(host(f.w), { workspace_path: '/not/a/workspace' }), 'UNKNOWN_WORKSPACE')
    assert.equal(await reason(host(f.w, { registry: () => undefined })), 'UNAVAILABLE')
    for (const bad of [{ request_id: 'x' }, { workspace_path: 'relative' }, { session_id: 'bad id' }, { browsing: 'yes' }, { argv: 'live run' }, { run_dir: 7 }, { op: 'run' }]) {
      assert.equal(await reason(host(f.w), bad), 'INVALID_REQUEST', JSON.stringify(bad))
    }
    const h = host(f.w)
    assert.equal(await reason(h, { argv: ['live', 'run', `${f.w}/lens.json`, '--out-dir', `${f.w}/runs/old-recomputed`, '--exec', 'x'] }), 'INVALID_REQUEST')
    assert.equal(h.started.length, 0)
    const response = await recomputeRequest(h.runs, new Request('http://x/', { method: 'POST', body: 'not json' }))
    assert.equal(response.status, 400)
  } finally { f.done() }
})

test('the Kit gets its arguments without a shell: shell syntax arrives as plain text', async () => {
  const words = ['a b', '$(echo hi)', '`id`', '; rm -rf x', '"quoted"', "it's", '%PATH%', '*']
  const { done } = runProcess(process.execPath, ['-e', 'process.stdout.write(JSON.stringify(process.argv.slice(1)))', ...words],
    { cwd: process.cwd(), env: process.env, timeoutMs: 30_000 })
  const end = await done
  assert.equal(end.exit, 0)
  assert.deepEqual(JSON.parse(end.stdout), words)
})

test('a run that takes too long is stopped and says so', async () => {
  const { done } = runProcess(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { cwd: process.cwd(), env: process.env, timeoutMs: 200 })
  const end = await done
  assert.notEqual(end.exit, 0)
  assert.match(end.stderr, /was stopped/)
})

// ---- the client ----

function client(answers: Record<string, unknown[]>, confirm: (view: RecomputeConfirmation) => Promise<boolean> = async () => true) {
  const calls: any[] = []
  const replies: any[] = []
  const shown: RecomputeConfirmation[] = []
  const fetcher = (async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body))
    calls.push(body)
    const next = answers[body.op]?.shift()
    if (next === undefined) return new Response('', { status: 502 })
    return Response.json(next)
  }) as unknown as typeof fetch
  const handle = recomputeHandler({ fetcher, confirm: async (view) => { shown.push(view); return confirm(view) }, setTimer: (fn) => { setImmediate(fn) }, pollMs: 0 })
  const request = { requestId: 'r0123456789abcdef', attempt: 'stale/1', case: 'stale', argv: KIT_ARGV('/w', ['--', '--ray-data', 'summary']),
                    command: 'os-optics-kit live run ...', runDir: '/w/runs/old-recomputed' }
  const context = { focus: { sessionId: 'helper-1', conversationId: 'conv-1', staleReads: 0, workspacePath: '/w' } as any, workspacePath: '/w' }
  const ask = (over: Partial<typeof request> = {}, ctx: RecomputeContext = context) => handle({ ...request, ...over }, ctx, (status) => { replies.push(status); return true })
  const settle = async () => { for (let i = 0; i < 20; i++) await new Promise(r => { setImmediate(r) }) }
  return { calls, replies, shown, ask, settle }
}

test('the client checks, asks the user, starts and follows the run, answering with the request\'s own id', async () => {
  const c = client({ check: [{ state: 'ok', engine_args: ['--ray-data', 'summary'] }], start: [{ state: 'started' }],
                     status: [{ state: 'started' }, { state: 'finished' }] })
  c.ask()
  await c.settle()
  assert.deepEqual(c.calls.map(b => b.op), ['check', 'start', 'status', 'status'])
  assert.deepEqual(c.calls[0], { op: 'check', request_id: 'r0123456789abcdef', workspace_path: '/w', session_id: 'conv-1', focused_id: 'helper-1',
                                 browsing: false, argv: KIT_ARGV('/w', ['--', '--ray-data', 'summary']), run_dir: '/w/runs/old-recomputed' })
  assert.deepEqual(c.shown.map(v => v.engineArgs), [['--ray-data', 'summary']], 'the record\'s Engine arguments are shown')
  assert.deepEqual(c.replies.map(r => [r.type, r.request_id, r.state]), [
    ['os-optics.recompute.status', 'r0123456789abcdef', 'started'], ['os-optics.recompute.status', 'r0123456789abcdef', 'finished']])
})

test('the client answers DECLINED when the user cancels, the Host\'s refusal as it is, and BUSY while one is handled', async () => {
  const declined = client({ check: [{ state: 'ok', engine_args: [] }] }, async () => false)
  declined.ask()
  await declined.settle()
  assert.deepEqual(declined.calls.map(b => b.op), ['check'], 'nothing is started')
  assert.deepEqual(declined.replies.map(r => [r.state, r.reason]), [['refused', 'DECLINED']])

  const readOnly = client({ check: [{ state: 'refused', reason: 'WORKSPACE_READ_ONLY', message: 'The workspace folder cannot be written.' }] })
  readOnly.ask()
  await readOnly.settle()
  assert.equal(readOnly.shown.length, 0, 'no confirmation for what cannot run')
  assert.deepEqual(readOnly.replies, [{ type: 'os-optics.recompute.status', v: 1, request_id: 'r0123456789abcdef', state: 'refused',
                                        reason: 'WORKSPACE_READ_ONLY', message: 'The workspace folder cannot be written.' }])

  let release!: (yes: boolean) => void
  const busy = client({ check: [{ state: 'ok', engine_args: [] }] }, () => new Promise((r) => { release = r }))
  busy.ask()
  await busy.settle()
  busy.ask({ requestId: 'r-second-request' })
  await busy.settle()
  assert.deepEqual(busy.replies.map(r => [r.request_id, r.reason]), [['r-second-request', 'BUSY']])
  release(false)
  await busy.settle()

  const bad = client({})
  bad.ask({ argv: ['live', 'run', '/w/p.json', '--out-dir', '/w/r', '--exec', 'x'] })
  bad.ask({}, { focus: undefined, workspacePath: undefined })
  await bad.settle()
  assert.equal(bad.calls.length, 0, 'refused in the page already')
  assert.deepEqual(bad.replies.map(r => r.reason), ['INVALID_REQUEST', 'INVALID_REQUEST'])

  const silent = client({})
  silent.ask()
  await silent.settle()
  assert.deepEqual(silent.replies.map(r => [r.state, r.reason]), [['refused', 'UNAVAILABLE']])

  const browsing = client({ check: [{ state: 'refused', reason: 'WORKSPACE_READ_ONLY' }] })
  browsing.ask({}, { focus: { sessionId: 's', staleReads: 0, scope: 'workspace' } as any, workspacePath: '/w' })
  await browsing.settle()
  assert.equal(browsing.calls[0].browsing, true)
})

test('a run whose Host stops answering ends as failed after a while', async () => {
  const c = client({ check: [{ state: 'ok', engine_args: [] }], start: [{ state: 'started' }] })
  c.ask()
  for (let i = 0; i < 400 && c.replies.length < 2; i++) await new Promise(r => { setImmediate(r) })
  assert.deepEqual(c.replies.map(r => r.state), ['started', 'failed'])
})
