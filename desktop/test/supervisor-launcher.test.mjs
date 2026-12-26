/**
 * The desktop supervisor with the REAL launcher and the real Kit: the app's own start path (patch 0005,
 * `OsoSupervisor.start`: `<payload>/runtime/python/python(.exe) -I -B <payload>/app/launcher/oso_launcher.py
 * --desktop-supervisor ...` with its stdin pipe) on a payload laid out like a bundle, whose launcher is os-optics-agent's
 * `packaging/launcher/oso_launcher.py` and whose Python is an installation with the current Engine and Kit. The workbench
 * lists a project for a Viewer (`oso/run/viewer-requests.json`, as the plugin's Host writes it); the supervisor starts
 * that project's Kit Viewer and reports it `running`, stops it when the project is taken off the list, and ends cleanly
 * when its stdin closes. On Windows this is the path that broke every project Viewer (os-optics-agent#32).
 *
 * Needs two variables (as test/support/project-viewers.ts of the plugin):
 *
 *   OSO_AGENT_REPO       an os-optics-agent checkout
 *   OS_OPTICS_KIT_VENV   a virtual environment with the Kit and the Engine; on Windows a whole Python installation,
 *                        whose `python.exe` is at its top as in the bundle
 */
import assert from 'node:assert/strict'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import { osoProductSource } from '../scripts/lib/apply.mjs'
import { readProduct } from '../scripts/lib/paths.mjs'
import { seriesNewFile, temporaryDirectory } from './support.mjs'

const WINDOWS = process.platform === 'win32'
const AGENT = process.env.OSO_AGENT_REPO
const VENV = process.env.OS_OPTICS_KIT_VENV
const LAUNCHER = AGENT === undefined ? '' : join(AGENT, 'packaging', 'launcher')

const skip = !process.features.typescript ? 'this Node runs no TypeScript (needs type stripping, Node 22.18+ or 23.6+)'
  : AGENT === undefined || !existsSync(join(LAUNCHER, 'oso_launcher.py')) ? 'OSO_AGENT_REPO names no os-optics-agent checkout'
    : VENV === undefined || !existsSync(WINDOWS ? join(VENV, 'python.exe') : join(VENV, 'pyvenv.cfg')) ? 'OS_OPTICS_KIT_VENV names no Python with the Kit'
      : false

/** @returns the supervisor module, written from the series into a temporary folder and imported. */
async function supervisorModule(t) {
  const directory = temporaryDirectory(t, 'oso-desktop-supervisor-')
  writeFileSync(join(directory, 'oso-supervisor.ts'), seriesNewFile('apps/desktop/src/oso-supervisor.ts'))
  writeFileSync(join(directory, 'oso-product.ts'), osoProductSource(readProduct()))
  return import(pathToFileURL(join(directory, 'oso-supervisor.ts')).href)
}

/**
 * The bundle's Python: on Windows the installation itself (a junction, as `runtime\python` is a whole installation in
 * the bundle); on POSIX `bin/python3` (the venv's base interpreter), its pyvenv.cfg and its site-packages.
 */
function bundlePython(payload) {
  const python = join(payload, 'runtime', 'python')
  mkdirSync(join(payload, 'runtime'), { recursive: true })
  if (WINDOWS) {
    symlinkSync(VENV, python, 'junction')
    return
  }
  const cfg = readFileSync(join(VENV, 'pyvenv.cfg'), 'utf8')
  const home = /^home\s*=\s*(.+)$/m.exec(cfg)?.[1]?.trim()
  assert.ok(home, 'the venv names its base interpreter')
  const base = readdirSync(home).filter(name => /^python3\.\d+$/.test(name)).sort().at(-1)
  const lib = readdirSync(join(VENV, 'lib')).filter(name => /^python3\.\d+$/.test(name)).sort().at(-1)
  assert.ok(base && lib, 'the venv\'s base interpreter and its site-packages')
  mkdirSync(join(python, 'bin'), { recursive: true })
  symlinkSync(join(home, base), join(python, 'bin', 'python3'))
  copyFileSync(join(VENV, 'pyvenv.cfg'), join(python, 'pyvenv.cfg'))
  mkdirSync(join(python, 'lib', lib), { recursive: true })
  symlinkSync(join(VENV, 'lib', lib, 'site-packages'), join(python, 'lib', lib, 'site-packages'), 'dir')
}

/** A payload laid out like a bundle (no SHA256SUMS: the launcher takes it as a source tree), with the real launcher. */
function payloadWithLauncher(root) {
  const payload = join(root, 'OS Optics 程序')
  const files = {
    'versions.lock.json': JSON.stringify({ product: { version: '0.0.0-test' } }),
    'plugins/dsh-plugin-os-optics-0.0.0.tgz': 'not opened by the supervisor',
    'data/dsh/.env': '# defaults\n',
    'workspace/AGENTS.md': 'OS Optics workspace\n',
  }
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(payload, path, '..'), { recursive: true })
    writeFileSync(join(payload, path), text)
  }
  mkdirSync(join(payload, 'app', 'launcher'), { recursive: true })
  for (const name of readdirSync(LAUNCHER).filter(name => /^oso_.*\.(py|cjs)$/.test(name))) {
    copyFileSync(join(LAUNCHER, name), join(payload, 'app', 'launcher', name))
  }
  bundlePython(payload)
  return payload
}

const sleep = ms => new Promise((resolve) => { setTimeout(resolve, ms) })

/** Waits up to `ms` for `probe` to return something other than undefined. */
async function until(ms, probe, what) {
  for (const deadline = Date.now() + ms; ; await sleep(250)) {
    const found = await probe()
    if (found !== undefined) return found
    assert.ok(Date.now() < deadline, what())
  }
}

/** Whether something answers HTTP at `url`. */
async function answers(url) {
  try {
    await fetch(url, { signal: AbortSignal.timeout(5_000) })
    return true
  } catch {
    return false
  }
}

test('the real launcher as the desktop supervisor starts a listed project\'s Kit Viewer, stops it, and ends when its stdin closes',
  { skip, timeout: 300_000 }, async (t) => {
    const { OsoSupervisor } = await supervisorModule(t)
    const root = mkdtempSync(join(tmpdir(), 'oso-desktop-real-'))
    let supervisor
    let stopped = false
    // Removed once the supervisor and its Viewers have gone (Windows keeps open folders); the bundle's Python is a link.
    t.after(async () => {
      if (supervisor !== undefined && !stopped) await supervisor.stop(5_000)
      await supervisor?.exited
      // The link first, by itself: a removal must never reach into the Kit's own installation.
      const python = join(root, 'OS Optics 程序', 'runtime', 'python')
      if (WINDOWS && existsSync(python)) rmdirSync(python)
      rmSync(root, { recursive: true, force: true, maxRetries: 10 })
    })
    const payload = payloadWithLauncher(root)
    const logs = join(root, 'logs')
    // The desktop data folder: %LOCALAPPDATA%\OS Optics, $XDG_DATA_HOME/os-optics.
    const environment = { ...process.env, ...(WINDOWS ? { LOCALAPPDATA: join(root, 'local') } : { XDG_DATA_HOME: join(root, 'xdg') }) }
    supervisor = await OsoSupervisor.start(payload, environment, { parentOrigin: 'dsh-app://app', logDirectory: logs, timeoutMs: 180_000 })
    const log = () => (existsSync(join(logs, 'supervisor.log')) ? readFileSync(join(logs, 'supervisor.log'), 'utf8').slice(-4000) : '')
    const data = supervisor.ready.data_dir
    assert.ok(realpathSync(data).startsWith(realpathSync(root)), `the data folder is the one this test gave: ${data}`)

    // A project the workbench shows: listed as the plugin's Host lists it, written whole.
    const project = join(root, '项目 lens')
    mkdirSync(project)
    const requests = join(data, 'oso', 'run', 'viewer-requests.json')
    const list = (workspaces) => {
      mkdirSync(join(requests, '..'), { recursive: true })
      writeFileSync(`${requests}.tmp`, JSON.stringify({ schema: 'os-optics-agent.viewer-requests', v: 1, workspaces }))
      renameSync(`${requests}.tmp`, requests)
    }
    const status = () => {
      try { return JSON.parse(readFileSync(join(data, 'oso', 'run', 'viewer-status.json'), 'utf8')) } catch { return undefined }
    }
    const entry = () => status()?.workspaces?.find(item => item.path === project)
    list([{ path: project, workspace_id: 'test-project' }])
    const running = await until(150_000, () => {
      const found = entry()
      assert.ok(found?.state !== 'failed' && found?.state !== 'refused' && found?.state !== 'off', `the project Viewer: ${JSON.stringify(found)}\n${log()}`)
      return found?.state === 'running' ? found : undefined
    }, () => `the project Viewer is not running: ${JSON.stringify(status())}\n${log()}`)
    assert.match(running.url, /^http:\/\/127\.0\.0\.1:\d+\//)
    assert.ok(existsSync(join(project, '.os-optics', 'run', 'viewer.json')), 'the Kit published the project\'s Viewer descriptor')
    assert.ok(await answers(running.url), `the project Viewer answers at ${running.url}`)
    assert.equal(await Promise.race([supervisor.exited.then(() => 'ended'), sleep(0).then(() => 'running')]), 'running')

    // Taken off the list: the supervisor stops that Viewer.
    list([])
    await until(60_000, async () => (entry() === undefined && !(await answers(running.url)) ? true : undefined),
      () => `the project Viewer still runs: ${JSON.stringify(status())}\n${log()}`)

    // The app's stop: stdin closes, the launcher ends by itself.
    await supervisor.stop(20_000)
    stopped = true
    await supervisor.exited
    const ended = await until(10_000, () => (/supervisor exited/.test(log()) ? log() : undefined), () => log())
    assert.match(ended, /supervisor exited 0$/m, 'the launcher ended by itself, not by a signal')
  })
