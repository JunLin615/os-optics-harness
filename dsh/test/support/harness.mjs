// Runs the pinned DeepSeek Harness runtime the way the OS Optics launcher does, in
// a fresh OS Optics-owned test home, and collects everything a test asserts on:
// the --json event stream, the persisted session trace, the stderr diagnostics and
// an outbound-network log.

import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const here = path.dirname(fileURLToPath(import.meta.url))

export const PACKAGE_DIR = path.resolve(here, '..', '..')
export const COMPOSITION_DIR = path.join(PACKAGE_DIR, 'composition')
export const EXAMPLES_DIR = path.join(PACKAGE_DIR, 'examples')
export const SUPPORT_DIR = here
// The single source of the runtime version: this package's exact dependency. Everything the suite compares
// (lockfile, installed tree, `dsh --version`, the User-Agent on the wire) is checked against it.
export const PINNED_RUNTIME = JSON.parse(fs.readFileSync(path.join(PACKAGE_DIR, 'package.json'), 'utf8')).dependencies['@deepseek-ai/dsh']
export const DSH_BIN = path.join(path.dirname(require.resolve('@deepseek-ai/dsh/package.json')), 'lib', 'bin.js')
export const LAUNCHER = JSON.parse(fs.readFileSync(path.join(COMPOSITION_DIR, 'launcher-environment.json'), 'utf8'))
export const PROBE_PATCH = path.join(SUPPORT_DIR, 'catalog-probe.patch.yml')
export const PROBE_PATCH_WEB = path.join(SUPPORT_DIR, 'catalog-probe-web.patch.yml')
export const NETLOG_PRELOAD = new URL('./netlog.mjs', import.meta.url).href

/** Overlay files for the given launcher overlay groups, in the contract's order. */
export function overlays(...groups) {
  return LAUNCHER.overlayOrder
    .filter((group) => groups.includes(group))
    .flatMap((group) => LAUNCHER.overlays[group].map((file) => path.join(COMPOSITION_DIR, file)))
}

/**
 * Create a fresh OS Optics-owned test home laid out by the launcher contract, plus
 * an empty workspace. Nothing is shared with the invoking user's home or any DSH
 * installation.
 */
export function createTestHome(label) {
  // Outside os.tmpdir(): the runtime's file sandbox always treats /tmp and TMPDIR
  // as writable, so a test home there could not hold an out-of-scope target.
  // Outside any git checkout: the runtime reads AGENTS.md and skills up the
  // workspace's ancestor chain.
  const base = process.env.OSO_TEST_ROOT || path.join(os.homedir(), '.cache', 'os-optics-model-access-tests')
  fs.mkdirSync(base, { recursive: true })
  const root = fs.mkdtempSync(path.join(base, `${label}-`))
  const dirs = Object.fromEntries(Object.entries(LAUNCHER.paths).map(([name, rel]) => [name, path.join(root, rel)]))
  for (const dir of Object.values(dirs)) fs.mkdirSync(dir, { recursive: true })
  const workspace = path.join(root, 'workspace')
  fs.mkdirSync(workspace)
  return {
    root,
    workspace,
    home: dirs.HOME,
    dshHome: dirs.DSH_HOME,
    env: dirs,
    /** Write the profile's own user layer, the file Settings -> Models edits. */
    writeProfileLayer(profile, yaml) {
      const dir = path.join(dirs.DSH_HOME, 'profiles', profile)
      fs.mkdirSync(dir, { recursive: true })
      fs.writeFileSync(path.join(dir, 'cordis.patch.yml'), yaml)
    },
    /** Write the runtime's stored credential file, as the Models page does. */
    writeStoredCredentials(refs) {
      const lines = ['version: 1', '', 'refs:', ...Object.entries(refs).map(([k, v]) => `  ${k}: ${v}`), '']
      fs.writeFileSync(path.join(dirs.DSH_HOME, '.credentials.yaml'), lines.join('\n'), { mode: 0o600 })
    },
    /** Write the runtime home .env, the headless profile's documented key fallback. */
    writeHomeDotEnv(vars) {
      fs.writeFileSync(path.join(dirs.DSH_HOME, '.env'), Object.entries(vars).map(([k, v]) => `${k}=${v}\n`).join(''))
    },
    remove() {
      if (!process.env.OSO_KEEP_TEST_HOMES) fs.rmSync(root, { recursive: true, force: true })
    },
  }
}

/** Launcher environment: a clean slate, never the invoking user's environment. */
export function launcherEnv(testHome, extra = {}) {
  const env = {
    PATH: [path.dirname(process.execPath), '/usr/local/bin', '/usr/bin', '/bin'].join(path.delimiter),
    LANG: 'C.UTF-8',
    ...testHome.env,
    ...LAUNCHER.set,
    ...extra,
  }
  for (const name of LAUNCHER.unset) if (!(name in extra)) delete env[name]
  return env
}

/**
 * Run the runtime once and wait for it to exit on its own. stdin is /dev/null, so
 * the process has no channel through which a person could answer anything.
 */
export function runDsh({ testHome, args, env = {}, netlog = true, timeoutMs = 120_000 }) {
  const netlogFile = path.join(testHome.root, `netlog-${Date.now()}-${Math.random().toString(16).slice(2)}.jsonl`)
  const fullEnv = launcherEnv(testHome, env)
  if (netlog) {
    fullEnv.NODE_OPTIONS = `--import=${NETLOG_PRELOAD}`
    fullEnv.OSO_NETLOG = netlogFile
  }
  const started = Date.now()
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [DSH_BIN, ...args], {
      cwd: testHome.workspace,
      env: fullEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8').on('data', (d) => { stdout += d })
    child.stderr.setEncoding('utf8').on('data', (d) => { stderr += d })
    let timedOut = false
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL') }, timeoutMs)
    child.on('error', reject)
    child.on('close', (code, signal) => {
      clearTimeout(timer)
      resolve({
        code,
        signal,
        timedOut,
        durationMs: Date.now() - started,
        stdout,
        stderr,
        netlog: readJsonLines(netlogFile),
      })
    })
  })
}

/**
 * Submit one brief to the headless profile with the given overlays and return the
 * parsed --json events and the persisted session trace.
 */
export async function runBrief({ testHome, brief, patches = [], env = {}, timeoutMs }) {
  const composition = await dumpConfig({ testHome, patches, env })
  const run = await runDsh({
    testHome,
    args: ['--profile', 'headless', ...patches.flatMap((file) => ['--patch', file]), '--json', brief],
    env,
    timeoutMs,
  })
  const events = run.stdout.split('\n').filter(Boolean).map((line) => JSON.parse(line))
  const sessionId = events.find((e) => e.type === 'session')?.sessionId ?? null
  return {
    ...run,
    composition,
    events,
    sessionId,
    final: events.find((e) => e.type === 'final') ?? null,
    trace: sessionId ? readTrace(testHome, sessionId) : [],
  }
}

/**
 * Boot a profile with the read-only catalog probe and return its snapshot of the
 * effective model access. No model request is made.
 */
export async function runCatalogProbe({ testHome, profile = 'headless', patches = [], env = {}, timeoutMs }) {
  const probeFile = path.join(testHome.root, `catalog-probe-${profile}.json`)
  const probePatch = profile === 'headless' ? PROBE_PATCH : PROBE_PATCH_WEB
  const appArgs = profile === 'web' ? ['--no-open', '--host', '127.0.0.1', '--port', '0'] : []
  const composition = await dumpConfig({ testHome, profile, patches: [...patches, probePatch], env: { ...env, OSO_PROBE_OUT: probeFile } })
  const run = await runDsh({
    testHome,
    args: ['--profile', profile, ...[...patches, probePatch].flatMap((file) => ['--patch', file]), ...appArgs],
    env: { ...env, OSO_PROBE_OUT: probeFile },
    timeoutMs,
  })
  return { ...run, composition, probe: fs.existsSync(probeFile) ? JSON.parse(fs.readFileSync(probeFile, 'utf8')) : null }
}

/** Compose a profile without booting it (`--dump-config`). */
export function dumpConfig({ testHome, profile = 'headless', patches = [], env = {} }) {
  return runDsh({
    testHome,
    args: ['--profile', profile, ...patches.flatMap((file) => ['--patch', file]), '--dump-config'],
    env,
    netlog: true,
  })
}

/** Decode the session's persisted JSONL trace (zstd by default in this runtime). */
export function readTrace(testHome, sessionId) {
  const sessions = path.join(testHome.dshHome, 'sessions')
  if (!fs.existsSync(sessions)) return []
  for (const cwdDir of fs.readdirSync(sessions)) {
    const dir = path.join(sessions, cwdDir, sessionId)
    if (!fs.existsSync(dir)) continue
    for (const file of fs.readdirSync(dir)) {
      if (!/^session\.v\d+\.jsonl(\.zstd)?$/.test(file)) continue
      const bytes = fs.readFileSync(path.join(dir, file))
      const text = file.endsWith('.zstd') ? zlib.zstdDecompressSync(bytes).toString('utf8') : bytes.toString('utf8')
      return text.split('\n').filter(Boolean).map((line) => JSON.parse(line))
    }
  }
  return []
}

function readJsonLines(file) {
  if (!fs.existsSync(file)) return []
  return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line))
}

/**
 * Fail unless every row of the run's overlays and profile layer applied. The runtime reports a row it skipped only
 * on `--dump-config`, so `run.composition` is a dump of the same profile, overlays and environment.
 */
export function assertComposed(run) {
  assert.equal(run.composition.code, 0, run.composition.stderr)
  assert.equal(run.composition.stderr, '', 'composing the same overlays wrote diagnostics')
}

/** Outbound attempts other than loopback. */
export function nonLoopbackNetwork(netlog) {
  const loopback = (host) => host === 'localhost' || host === '::1' || /^127\./.test(host) || /^::ffff:127\./.test(host)
  return netlog.filter((entry) => {
    // A connect is local when it targets a socket path, or a port with no host
    // (Node then connects to localhost). Anything it cannot place fails closed.
    if (entry.kind === 'connect') {
      if (entry.path != null) return false
      if (entry.host == null || entry.host === '') return entry.port == null
      return !loopback(entry.host)
    }
    if (entry.kind === 'peer' || entry.kind === 'dns') return typeof entry.host !== 'string' || !loopback(entry.host)
    if (entry.kind === 'fetch') {
      try { return !loopback(new URL(entry.url).hostname.replace(/^\[|\]$/g, '')) } catch { return true }
    }
    return true
  })
}

/** Rewrite every `baseURL:` value of a provider example to the loopback stub. */
export function pointExampleAt(yaml, baseURL) {
  return yaml.replace(/^(\s*baseURL:\s*).*$/gm, `$1${baseURL}`)
}
