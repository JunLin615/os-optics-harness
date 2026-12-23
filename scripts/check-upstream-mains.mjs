#!/usr/bin/env node
// Check this Harness against source checkouts of the Engine, the Kit and the Lens library (normally their current
// `main`), without a published package: build a wheel of each checkout, install the three into a new environment,
// prove that environment holds exactly those wheels, and run the plugin's checks with every Kit switch set. A Kit
// test that skips fails the run. Nothing in the checkouts, in a release lock or in the runtime pin changes.
//
//   node scripts/check-upstream-mains.mjs --engine <os-optics> --kit <os-optics-kit> --lens <os-optics-lens>
//        [--agent <os-optics-agent>] [--python <python3.11+>] [--out <new dir>] [--e2e]
//
//   --agent  also run the launcher's project Viewers with the real Kit; without it those tests may skip
//   --python the interpreter of the new environment (default: python3)
//   --out    a new or empty folder for wheels, the environment, logs, sources.json and summary.json
//            (default: a new folder in the temporary directory)
//   --e2e    also run the Playwright suite (needs `npx playwright install chromium`)
//
// First run `npm ci` in packages/dsh-plugin-os-optics. Every checkout, this one too, must be clean: its commit is the
// record of what was tested. OPENSCI_CATALOG_DIR, when set, names the Engine's catalog store; otherwise the run
// downloads the public catalog into its own folder. POSIX only, like the real-Kit tests. Exit 0: every check passed and
// no Kit test skipped; 1: a check failed; 2: refused (usage, a dirty checkout, a used --out).
import { spawn, spawnSync } from 'node:child_process'
import { createWriteStream, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { PLUGIN_DIR } from './check-runtime-pins.mjs'

const ROLES = ['engine', 'kit', 'lens']
const LAUNCHER = join('packaging', 'launcher', 'oso_launcher.py')

export class Refused extends Error {}

export function parse(argv) {
  const options = { python: 'python3', e2e: false }
  for (let i = 0; i < argv.length; i++) {
    const name = argv[i].slice(2)
    if (argv[i] === '--e2e') { options.e2e = true; continue }
    if (!argv[i].startsWith('--') || ![...ROLES, 'agent', 'python', 'out'].includes(name)) throw new Refused(`unknown argument ${argv[i]}`)
    const value = argv[++i]
    if (value === undefined || value.startsWith('--')) throw new Refused(`--${name} needs a value`)
    options[name] = name === 'python' ? value : resolve(value)
  }
  const missing = ROLES.filter(role => options[role] === undefined)
  if (missing.length > 0) throw new Refused(`missing ${missing.map(role => `--${role}`).join(', ')}`)
  return options
}

/** The commit of a clean checkout; a changed or untracked file would make that commit a false record. */
export function cleanCommit(role, checkout) {
  const git = (...args) => spawnSync('git', ['-C', checkout, ...args], { encoding: 'utf8' })
  const status = git('status', '--porcelain')
  if (status.status !== 0) throw new Refused(`${role} ${checkout} is no git checkout`)
  if (status.stdout.trim() !== '') throw new Refused(`${role} ${checkout} has uncommitted changes`)
  return git('rev-parse', 'HEAD').stdout.trim()
}

/**
 * The tests a TAP report skipped and this run had to execute. A test for another platform may skip, and so may the
 * launcher's project Viewers when no agent checkout was given.
 */
export function unexpectedSkips(tap, { agent }) {
  return [...tap.matchAll(/^\s*ok \d+ - (.*?) # SKIP ?(.*)$/gm)]
    .map(([, name, reason]) => ({ name, reason }))
    .filter(({ reason }) => reason !== 'Windows only' && !(agent === undefined && reason.startsWith('OSO_AGENT_REPO ')))
}

/** The browser tests a Playwright report did not run and this run had to: without an agent, the project Viewers may skip. */
export function unexpectedBrowserSkips(report, { agent }) {
  const skips = []
  const walk = (suite, file) => {
    for (const spec of suite.specs ?? []) {
      if (spec.tests.some(test => test.status === 'skipped')) skips.push({ name: spec.title, reason: spec.file ?? file })
    }
    for (const child of suite.suites ?? []) walk(child, child.file ?? file)
  }
  for (const suite of report.suites ?? []) walk(suite, suite.file)
  return skips.filter(({ reason }) => !(agent === undefined && reason.endsWith('viewer-project.spec.ts')))
}

/** The environment of the plugin's checks: the Kit switches of its README, and none of the caller's that could shadow them. */
export function kitEnvironment(base, options, venv) {
  const env = { ...base }
  for (const name of ['NODE_TEST_CONTEXT', 'PYTHONPATH', 'PYTHONHOME', 'OS_OPTICS_KIT_PYTHONPATH', 'OS_OPTICS_WB_TARBALL', 'OSO_AGENT_REPO']) delete env[name]
  const bin = join(venv, 'bin')
  return Object.assign(env, {
    PATH: [bin, base.PATH ?? ''].join(delimiter),
    OS_OPTICS_KIT_VENV: venv, OS_OPTICS_KIT_BIN_DIR: bin, OS_OPTICS_KIT_PYTHON: join(bin, 'python'),
    OS_OPTICS_KIT_PROJECT: join(options.kit, 'cases', 'detector-measurements', 'project.json'),
    OS_OPTICS_KIT_SOURCE: join(options.kit, 'tools', 'os_optics_kit'),
    OS_OPTICS_KIT_DELIVERY: 'os-optics-kit', // a command line split at spaces, so by its name on PATH
    ...options.agent === undefined ? {} : { OSO_AGENT_REPO: options.agent },
  })
}

async function main(argv) {
  if (process.platform === 'win32') throw new Refused('POSIX only, like the real-Kit tests')
  const options = parse(argv)
  const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
  const plugin = join(root, PLUGIN_DIR)
  if (!existsSync(join(plugin, 'node_modules'))) throw new Refused(`run npm ci in ${PLUGIN_DIR} first`)
  if (options.agent !== undefined && !existsSync(join(options.agent, LAUNCHER))) throw new Refused(`--agent ${options.agent} has no ${LAUNCHER}`)
  const harness = cleanCommit('harness', root)
  const sources = Object.fromEntries([...ROLES, ...options.agent === undefined ? [] : ['agent']].map(role => [role, cleanCommit(role, options[role])]))
  if (options.out !== undefined && existsSync(options.out) && readdirSync(options.out).length > 0) throw new Refused(`--out ${options.out} is not empty`)
  const out = options.out ?? mkdtempSync(join(tmpdir(), 'os-optics-mains-'))
  const venv = join(out, 'env')
  const python = join(venv, 'bin', 'python')
  for (const folder of ['logs', 'tmp', 'catalog']) mkdirSync(join(out, folder), { recursive: true })
  const env = kitEnvironment(process.env, options, venv)
  env.TMPDIR = join(out, 'tmp')
  env.OPENSCI_CATALOG_DIR ??= join(out, 'catalog')

  const steps = []
  const step = async (name, command, args, { cwd = root, extra = {} } = {}) => {
    const row = { name, ok: false, seconds: 0 }
    steps.push(row)
    const started = Date.now()
    const log = join(out, 'logs', `${name}.log`)
    row.ok = await new Promise((done) => {
      const file = createWriteStream(log)
      const child = spawn(command, args, { cwd, env: { ...env, ...extra }, stdio: ['ignore', 'pipe', 'pipe'] })
      for (const stream of [child.stdout, child.stderr]) stream.pipe(file, { end: false })
      let failure
      child.on('error', (error) => { failure = error })
      child.on('close', (code) => { file.end(failure === undefined ? '' : `${failure}\n`, () => { done(code === 0) }) })
    })
    row.seconds = Math.round((Date.now() - started) / 1000)
    console.log(`${row.ok ? 'ok    ' : 'FAILED'} ${name} (${row.seconds} s)`)
    if (!row.ok) console.log(readFileSync(log, 'utf8').trim().split('\n').slice(-15).join('\n'))
    return row
  }

  const prepare = async () => {
    if (!(await step('environment', options.python, ['-m', 'venv', venv])).ok) return false
    const folder = role => join(out, 'wheels', role)
    const built = await Promise.all(ROLES.map(role => step(`build-${role}`, python,
      ['-m', 'pip', 'wheel', '--no-deps', '--no-cache-dir', '--wheel-dir', folder(role), options[role]])))
    if (!built.every(row => row.ok)) return false
    const wheels = ROLES.map(role => join(folder(role), readdirSync(folder(role)).find(file => file.endsWith('.whl'))))
    // The wheels are named requirements, so pip takes the three from them; only their dependencies come from the index.
    return (await step('install', python, ['-m', 'pip', 'install', ...wheels])).ok
      && (await step('sources', python, [join(options.kit, 'scripts', 'mains_provenance.py'), ...ROLES.flatMap(role => [`--${role}`, options[role]]),
        ...wheels.flatMap(wheel => ['--wheel', wheel]), '--out', join(out, 'sources.json')])).ok
      && (await step('catalog', python, ['-m', 'os_optics', 'catalog', 'list'])).ok
  }
  const skipped = []
  // A runner that finds no test file, or writes no report, may still exit 0.
  const requireTests = (row) => {
    if (row.pass > 0) return
    row.ok = false
    console.log(`FAILED ${row.name}: no test passed`)
  }
  const npm = (name, script) => step(name, 'npm', ['run', script], { cwd: plugin })
  const suite = async (name) => {
    const tap = join(out, 'logs', `${name}.tap`)
    const row = await step(name, process.execPath, ['--test', '--test-reporter=spec', '--test-reporter-destination=stdout',
      '--test-reporter=tap', `--test-reporter-destination=${tap}`, `test/${name}/*.test.ts`], { cwd: plugin })
    const report = existsSync(tap) ? readFileSync(tap, 'utf8') : ''
    for (const key of ['tests', 'pass', 'fail', 'skipped']) row[key] = Number(report.match(new RegExp(`^# ${key} (\\d+)$`, 'm'))?.[1] ?? NaN)
    requireTests(row)
    skipped.push(...unexpectedSkips(report, options).map(skip => ({ suite: name, ...skip })))
  }
  if (await prepare() && (await npm('build', 'build')).ok) {
    // The integration and browser suites build the plugin again, so they wait for the checks that read this build.
    await Promise.all([npm('typecheck', 'typecheck'), suite('unit'), npm('smoke', 'test:smoke')])
    await suite('integration')
    if (options.e2e) {
      const report = join(out, 'logs', 'e2e.json')
      const row = await step('e2e', 'npx', ['playwright', 'test', '--reporter=json'], { cwd: plugin, extra: { PLAYWRIGHT_JSON_OUTPUT_NAME: report } })
      const results = existsSync(report) ? JSON.parse(readFileSync(report, 'utf8')) : { stats: {} }
      const stats = results.stats
      Object.assign(row, { pass: stats.expected, fail: stats.unexpected, skipped: stats.skipped, flaky: stats.flaky })
      requireTests(row)
      skipped.push(...unexpectedBrowserSkips(results, options).map(skip => ({ suite: 'e2e', ...skip })))
    }
  }
  // The tests read the checkouts too, so each must still be the commit recorded at the start.
  const moved = Object.entries({ harness, ...sources }).filter(([role, commit]) => {
    try { return cleanCommit(role, role === 'harness' ? root : options[role]) !== commit } catch { return true }
  }).map(([role]) => role)
  if (moved.length > 0) console.log(`CHANGED during the run: ${moved.join(', ')}`)
  const ok = steps.every(row => row.ok) && skipped.length === 0 && moved.length === 0
  const summary = { ok, harness, sources, moved, steps, skipped }
  writeFileSync(join(out, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`)
  for (const { suite, name, reason } of skipped) console.log(`SKIPPED ${suite}: ${name} (${reason})`)
  console.log(`${ok ? 'PASS' : 'FAIL'}: ${Object.entries(sources).map(([role, commit]) => `${role} ${commit.slice(0, 12)}`).join(', ')}; ${join(out, 'summary.json')}`)
  return ok ? 0 : 1
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    process.exitCode = await main(process.argv.slice(2))
  } catch (error) {
    if (!(error instanceof Refused)) throw error
    console.error(`check-upstream-mains: ${error.message}`)
    process.exitCode = 2
  }
}
