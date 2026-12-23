/**
 * The binding on the actual one-shot driver: a private profile, a scripted loopback model, no inference. The same task
 * runs with and without the observer, so its passivity is measured on what the model, the workspace and the caller see.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { ObservationRecord, StreamRecord } from '../../src/run-observation/contract.ts'
import { createObserver } from '../../src/run-observation/observer.ts'
import { foldStream, readStream } from '../../src/run-observation/replay.ts'
import { report } from '../../src/run-observation/report.ts'
import { observeStored, sessionSource, type SessionEvent, type SessionHeader } from '../../src/run-observation/session-source.ts'
import { packagedRoot } from '../support/packaged-kit.ts'
// @ts-expect-error -- plain ESM harness without declarations
import { compositionOverlays, DSH_BIN, listSessionHeaders, PKG_DIR, profilePatch, readJsonl } from '../harness/runtime.mjs'
// @ts-expect-error -- plain ESM mock
import { scriptMarker, startMockModel } from '../fixtures/mock-model/server.mjs'

type Row = { [key: string]: any }
const SECRET = 'sk-' + 'Q7'.repeat(12)
const TASK = scriptMarker({
  steps: [
    [{ tool: 'ask_user_question', args: { questions: [{ id: 'q', header: 'Glass', question: 'Which glass should the front element use?',
      options: [{ label: 'Crown', description: 'Low dispersion.' }, { label: 'Flint', description: 'High dispersion.' }], multi_select: false }] } }],
    [{ tool: 'subagent', args: { name: 'second', description: 'Read the objective facts', agent_preset: 'os-optics-staff',
      prompt: scriptMarker({ steps: [], final: 'An independent judgement.' }) } }],
    // The delay lets the background helper finish first, so that two runs take the same steps.
    [{ delayMs: 2500, tool: 'todo_write', args: { todos: [{ content: `Never publish ${SECRET}`, status: 'completed' }] } }],
  ],
  final: 'Finished. I can also compare a second glass.',
})

async function launch(observe: boolean) {
  const root = mkdtempSync(join(tmpdir(), 'oso-observed-'))
  const home = join(root, 'private')
  const workspace = join(root, 'workspace')
  const profile = join(home, 'profiles/headless')
  const output = join(root, 'record', 'demo-01.ndjson')
  for (const folder of [workspace, profile, dirname(output), join(root, 'tmp'), join(root, 'data')]) mkdirSync(folder, { recursive: true })
  const mock = await startMockModel()
  try {
    writeFileSync(join(profile, 'cordis.patch.yml'), profilePatch(mock.baseURL, { gui: false }))
    const row = join(root, 'observe.patch.yml')
    writeFileSync(row, JSON.stringify([{ insert: [{ id: 'os-optics-run-observation', name: pathToFileURL(join(PKG_DIR, 'src/run-observation/plugin.ts')).href,
      config: { runId: 'demo-01', output } }] }]))
    const windows = process.platform === 'win32'
    const env = {
      HOME: root, USERPROFILE: root, DSH_HOME: home, DSH_AGENTS_HOME: join(root, 'agents'), OS_OPTICS_DATA_DIR: join(root, 'data'),
      OS_OPTICS_MOCK_API_KEY: 'test-only', DSH_TELEMETRY_DISABLED: '1', DSH_TELEMETRY_MODE: 'DISABLED',
      TMPDIR: join(root, 'tmp'), TEMP: join(root, 'tmp'), TMP: join(root, 'tmp'), TERM: 'dumb', NO_COLOR: '1', LANG: 'C.UTF-8',
      PATH: [join(PKG_DIR, 'test/fixtures/kit-shim'), dirname(process.execPath), ...windows ? [process.env.PATH] : ['/usr/local/bin', '/usr/bin', '/bin']].join(delimiter),
      ...windows ? { SystemRoot: process.env.SystemRoot, ComSpec: process.env.ComSpec, PATHEXT: process.env.PATHEXT }
        : { OS_OPTICS_ROOT: packagedRoot(join(root, 'packaged'), 'posix') },
    }
    const patches: string[] = [...compositionOverlays(['common', 'headless']), ...observe ? [row] : []]
    const proc = spawn(process.execPath, [DSH_BIN, '--profile', 'headless', ...patches.flatMap(path => ['--patch', path]), '--json', TASK],
      { cwd: workspace, env, timeout: 120_000 })
    let stdout = ''
    let stderr = ''
    proc.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk })
    proc.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk })
    proc.stdin.end()
    const code = await new Promise<number | null>((resolve, reject) => { proc.on('error', reject); proc.on('close', resolve) })
    const lines: Row[] = stdout.trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
    const logs = (listSessionHeaders(join(home, 'sessions')) as { file: string; header: SessionHeader }[])
      .map(({ file, header }) => ({ header, events: (readJsonl(file) as unknown[]).slice(1) as SessionEvent[] }))
    return { code, lines, stderr, logs, requests: mock.requests() as Row[], record: existsSync(output) ? readFileSync(output, 'utf8') : null,
      mode: existsSync(output) ? statSync(output).mode & 0o777 : null }
  } finally {
    await mock.stop()
    rmSync(root, { recursive: true, force: true, maxRetries: 4 })
  }
}

test('a real headless run is recorded live and behaves as without the observer', async () => {
  const plain = await launch(false)
  const seen = await launch(true)
  assert.equal(plain.code, 0, plain.stderr)
  assert.equal(seen.code, 0, seen.stderr)
  assert.equal(plain.record, null)
  // Same calls to the model with the same tools, same kinds of output, same Session events, same answer.
  const calls = (run: typeof seen) => run.requests.map(item => [item.osRole, item.toolNames]).sort()
  assert.deepEqual(calls(seen), calls(plain))
  assert.deepEqual(seen.lines.map(item => item.type), plain.lines.map(item => item.type))
  assert.equal(seen.lines.at(-1)?.text, plain.lines.at(-1)?.text)
  const types = (run: typeof seen) => run.logs.map(log => log.events.map(item => item.type).join()).sort()
  assert.deepEqual(types(seen), types(plain))

  const text = seen.record!
  if (process.platform !== 'win32') assert.equal(seen.mode, 0o600)
  const stream = readStream(text)
  const events = stream.records.filter((item): item is ObservationRecord => item.type === 'event')
  const of = (action: string) => events.filter(item => item.action === action)
  assert.deepEqual(stream.records.filter(item => item.type === 'gap' || item.type === 'refused'), [])
  assert.equal(stream.records.at(-1)?.type, 'end')

  // The question is recorded before the guard refuses it, and the work goes on.
  const [request, reply] = of('signal')
  assert.deepEqual([request?.args.kind, reply?.args.kind, reply?.args.sender], ['request', 'reply', 'host'])
  assert.match(String(request!.args.text), /Which glass should the front element use\?/)
  assert.ok(events.some(item => item.action === 'tool-call' && item.seq > reply!.seq))
  // The instance, role and model are the runtime's own.
  assert.deepEqual(new Set(of('model-response').map(item => item.role)), new Set(['lead', 'staff']))
  assert.ok(of('model-response').every(item => item.args.model === 'os-optics-mock-model'))
  assert.equal(of('model-response').length, seen.requests.length)
  assert.equal(of('child-registered').length, 1)
  assert.deepEqual([of('child-start').length, of('child-end').length], [1, 1])

  const result = report(foldStream(stream))
  assert.deepEqual([result.interventions.requests, result.interventions.host_replies, result.interventions.human_replies], [1, 1, 0])
  // This source sees no scheduler, so exit code 0 and a finished turn prove no stop, and nothing was metered.
  assert.deepEqual([result.status, result.first_stop, result.spent_us, result.coverage.channels.boundary], ['unknown', null, null, 'unavailable'])
  assert.equal(result.coverage.closed, true)
  assert.ok(!text.includes(SECRET))
  assert.ok(text.includes('Never publish <credential>'))

  // The stored logs give the same events again, except for the notices that no log holds and the observation time.
  const again: StreamRecord[] = []
  const observer = createObserver({ runId: 'demo-01', sources: [sessionSource({ signals: true })], record: record => { again.push(record) } })
  observeStored(observer, seen.logs, { startedMs: Date.parse(stream.header.started_utc!), signals: true })
  const comparable = (items: readonly StreamRecord[]) => items.flatMap(item => item.type === 'event' && !item.source_id.startsWith('live-')
    ? [JSON.stringify({ ...item, seq: 0, times: { ...item.times, observed_us: null } })] : []).sort()
  assert.deepEqual(comparable(again), comparable(events))
})
