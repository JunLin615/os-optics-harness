/**
 * "Recompute in the app" (os-optics-kit#250) with the real Engine and Kit: a finished `live run` attempt, the
 * arguments the real Kit Viewer's recompute route gives for it, and the plugin Host running them with the Kit it finds
 * (`resolveKitCommand`: `os-optics-kit` on PATH outside the packaged app) as an argument list, without a shell. The
 * new attempt then appears in the Viewer's case under the conversation the workbench named.
 *
 * The Kit is found like the other real-Kit tests (test/integration/kit-viewer.test.ts):
 *   OS_OPTICS_KIT_PYTHON  Python with os_optics_kit and os_optics (default: python3)
 *   OS_OPTICS_KIT_PYTHONPATH, OS_OPTICS_KIT_PROJECT
 * and the Host's Kit is `os-optics-kit` on PATH. Each part skips, saying why, when that is missing (the linux-kit job
 * fails on any skip).
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { Recomputations } from '../../src/recompute.ts'
import { resolveKitCommand } from '../../src/team-observer.ts'
import { installedRunOptions, tableDifferences } from '../support/engine-run-options.ts'
import { environments, workspace as record } from '../support/workspaces.ts'

const PYTHON = process.env.OS_OPTICS_KIT_PYTHON ?? 'python3'
const env = { ...process.env, ...(process.env.OS_OPTICS_KIT_PYTHONPATH === undefined ? {} : { PYTHONPATH: process.env.OS_OPTICS_KIT_PYTHONPATH }) }

function kit(args: string[], cwd?: string) {
  return spawnSync(PYTHON, ['-m', 'os_optics_kit', ...args], { env, cwd, encoding: 'utf8', timeout: 300_000 })
}

function projectFile(): string | undefined {
  if (process.env.OS_OPTICS_KIT_PROJECT !== undefined) return process.env.OS_OPTICS_KIT_PROJECT
  const where = spawnSync(PYTHON, ['-c', 'import os_optics_kit, pathlib; print(pathlib.Path(os_optics_kit.__file__).resolve().parents[2])'], { env, encoding: 'utf8' })
  if (where.status !== 0) return undefined
  const candidate = join(where.stdout.trim(), 'cases', 'detector-measurements', 'project.json')
  return existsSync(candidate) ? candidate : undefined
}

async function unavailable(): Promise<string | undefined> {
  const help = kit(['live', 'run', '--help'])
  if (help.error !== undefined) return `no Kit Python (${PYTHON}): ${help.error.message}`
  if (help.status !== 0) return 'os_optics_kit has no `live run` here (set OS_OPTICS_KIT_PYTHONPATH)'
  if (spawnSync(PYTHON, ['-c', 'import os_optics'], { env }).status !== 0) return 'no Engine (os_optics) beside the Kit'
  if (projectFile() === undefined) return 'no Project JSON to run (set OS_OPTICS_KIT_PROJECT)'
  const command = await resolveKitCommand({ env: process.env })
  if ('missing' in command) return 'no os-optics-kit on PATH for the Host to run'
  return undefined
}

const skip = await unavailable()

const noEngine = spawnSync(PYTHON, ['-c', 'import os_optics.cli'], { env }).status === 0 ? false : `no Engine (os_optics) for ${PYTHON}`

test('the installed Engine: the contract\'s Engine option table sorts every option of its project run', { skip: noEngine }, () => {
  const options = installedRunOptions(PYTHON, env)
  assert.equal(typeof options, 'object', String(options))
  // A difference: the Engine's project run changed; sort the option in src/recompute-contract.ts (and the pin in
  // test/support/engine-run-options.ts).
  assert.deepEqual(tableDifferences(options as Exclude<typeof options, string>), [])
})

async function startViewer(workspace: string, channel: string): Promise<{ proc: ChildProcess; url: string }> {
  const proc = spawn(PYTHON, ['-m', 'os_optics_kit', 'view', 'p.json', '--no-open', '--live', '--channel', channel],
                     { env, cwd: workspace, stdio: ['ignore', 'pipe', 'pipe'] })
  let stderr = ''
  proc.stderr!.on('data', (d) => { stderr += String(d) })
  const lines = createInterface({ input: proc.stdout! })
  const ready = await new Promise<Record<string, any>>((resolve, reject) => {
    const timer = setTimeout(() => { reject(new Error(`viewer did not start: ${stderr.slice(-2000)}`)) }, 120_000)
    lines.once('line', (line) => { clearTimeout(timer); resolve(JSON.parse(line)) })
    proc.once('exit', (code) => { clearTimeout(timer); reject(new Error(`viewer exited ${code}: ${stderr.slice(-2000)}`)) })
  })
  const url = typeof ready.live?.url === 'string' ? ready.live.url : ready.url
  return { proc, url: String(url).replace(/\/+$/, '') }
}

async function stop(proc: ChildProcess): Promise<void> {
  if (proc.exitCode !== null) return
  const exited = new Promise(resolve => { proc.once('exit', resolve) })
  proc.kill('SIGTERM')
  const timer = setTimeout(() => { proc.kill('SIGKILL') }, 20_000)
  await exited
  clearTimeout(timer)
}

/** Ask until `fn` gives something, or fail after `ms`. */
async function until<T>(what: string, ms: number, fn: () => Promise<T | undefined>): Promise<T> {
  const end = Date.now() + ms
  for (;;) {
    const value = await fn()
    if (value !== undefined) return value
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`)
    await new Promise(r => { setTimeout(r, 500) })
  }
}

test('the real Kit: the Viewer\'s recompute arguments run through the Host as a new attempt of the case, recorded for the conversation', { skip, timeout: 900_000 }, async () => {
  const root = realpathSync(mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'oso-recompute-')))
  const workspace = join(root, 'w')
  const channel = join(workspace, '.os-optics', 'live')
  mkdirSync(channel, { recursive: true })
  copyFileSync(projectFile()!, join(workspace, 'p.json'))
  let viewer: ChildProcess | undefined
  try {
    const first = kit(['live', 'run', 'p.json', '--out-dir', join(workspace, 'runs', 'one'), '--case', 'recompute-demo', '--channel', channel,
                       '--session', 'conv-original'], workspace)
    assert.ok(first.status === 0 || first.status === 1 || first.status === 2, `the first run: ${first.status} ${first.stderr.slice(-2000)}`)

    const started = await startViewer(workspace, channel)
    viewer = started.proc
    const get = async (path: string): Promise<any> => {
      const response = await fetch(`${started.url}${path}`, { redirect: 'error' })
      return response.ok ? response.json() : undefined
    }
    const caseKey = await until('the case in the Viewer', 60_000, async () => {
      const state = await get('/api/live/state')
      return (state?.cases as any[] | undefined)?.find(c => c.case_id === 'recompute-demo')?.case_key as string | undefined
    })
    const route = await until('the recompute route', 60_000, () => get(`/api/live/cases/${encodeURIComponent(caseKey)}/attempts/1/recompute`))
    assert.deepEqual(route.argv.slice(0, 2), ['live', 'run'])
    assert.equal(typeof route.run_dir, 'string')

    const runs = new Recomputations({
      registry: () => ({ environments, resolveByPath: async (path: string) => (path === workspace ? record('w1', workspace) : undefined) }),
      env: process.env,
    })
    const body = { request_id: 'r0123456789abcdef01234567', workspace_path: workspace, session_id: 'conv-recompute', focused_id: 'conv-recompute',
                   browsing: false, argv: route.argv, run_dir: route.run_dir }
    // Paths outside the workspace are refused before anything runs.
    const elsewhere = route.argv.map((word: string) => (word === route.run_dir ? join(root, 'outside') : word))
    assert.equal((await runs.answer({ op: 'start', ...body, argv: elsewhere, run_dir: join(root, 'outside') })).reason, 'INVALID_REQUEST')
    assert.equal(existsSync(join(root, 'outside')), false)

    assert.deepEqual(await runs.answer({ op: 'check', ...body }), { state: 'ok', engine_args: route.argv.includes('--') ? route.argv.slice(route.argv.indexOf('--') + 1) : [] })
    assert.deepEqual(await runs.answer({ op: 'start', ...body }), { state: 'started' })
    assert.equal((await runs.answer({ op: 'start', ...body, request_id: 'r-second-request-0001' })).reason, 'BUSY')
    const end = await until('the end of the recomputation', 600_000, async () => {
      const now = await runs.answer({ op: 'status', request_id: body.request_id })
      return now.state === 'started' ? undefined : now
    })
    assert.deepEqual(end, { state: 'finished' })
    assert.equal(existsSync(join(route.run_dir, 'manifest.json')), true, 'the new run directory holds the run')

    const attempt = await until('the new attempt in the Viewer', 60_000, async () => {
      const doc = await get(`/api/live/cases/${encodeURIComponent(caseKey)}`)
      return (doc?.attempts as any[] | undefined)?.find(a => a.run_dir === route.run_dir)
    })
    assert.equal(attempt.attempt, 2)
    assert.equal(attempt.session, 'conv-recompute', 'recorded for the conversation the workbench named')
  } finally {
    if (viewer !== undefined) await stop(viewer)
    rmSync(root, { recursive: true, force: true })
  }
})
