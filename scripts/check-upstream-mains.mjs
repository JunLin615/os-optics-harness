#!/usr/bin/env node
// Check this Harness against sources of the Engine, the Kit and the Lens library (normally their current `main`),
// without a published package: build a wheel of each, install the three into a new environment, prove that
// environment holds exactly those wheels, and run the plugin's checks with every Kit switch set. A Kit test that
// skips fails the run. Nothing in the checkouts, in a release lock or in the runtime pin changes.
//
//   node scripts/check-upstream-mains.mjs [--sources <file>] [--engine <os-optics>] [--kit <os-optics-kit>]
//        [--lens <os-optics-lens>] [--agent <os-optics-agent>] [--python <python3.11+>] [--out <new dir>]
//        [--plan] [--checks <name>[,<name>...]] [--e2e]
//
//   --sources a file of selected commits, and optionally of wheels built from them (scripts/source-set.mjs). Each
//             commit is checked out into --out; a wheel it records is verified and installed instead of a new build
//   --engine, --kit, --lens  a clean checkout, used where it is; takes the place of the file's entry and wheel.
//             Without --sources all three are needed
//   --agent   also run the launcher's project Viewers with the real Kit; without it those tests may skip. An
//             os-optics-agent commit of --sources does the same
//   --python  the interpreter of the new environment (default: python3)
//   --out     a new or empty folder for wheels, the environment, logs, plan.json, sources.json and summary.json
//             (default: a new folder in the temporary directory)
//   --plan    resolve the inputs, write plan.json, print it, and stop: nothing is fetched, built or installed
//   --checks  what to run once the environment is proven: build, typecheck, unit, smoke, integration, e2e (default:
//             all but e2e; the others build the plugin first), or install to stop at the environment
//   --e2e     also run the Playwright suite (needs `npx playwright install chromium`)
//
// First run `npm ci` in packages/dsh-plugin-os-optics (not for --plan or --checks install). Every checkout, this one
// too, must be clean: its commit is the record of what was tested. OPENSCI_CATALOG_DIR, when set, names the Engine's catalog store; otherwise the run
// downloads the public catalog into its own folder. POSIX only, like the real-Kit tests. Exit 0: every check passed and
// no Kit test skipped; 1: a check failed; 2: refused (usage, a dirty checkout, a source or wheel that is not as recorded, a used --out).
import { spawn, spawnSync } from 'node:child_process'
import { copyFileSync, createWriteStream, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { PLUGIN_DIR } from './check-runtime-pins.mjs'
import { COMPONENTS, git, materialise, readSourceSet, Refused, selectSource, sha256 } from './source-set.mjs'

const ROLES = ['engine', 'kit', 'lens']
const LAUNCHER = join('packaging', 'launcher', 'oso_launcher.py')
const CHECKS = ['build', 'typecheck', 'unit', 'smoke', 'integration', 'e2e']

export { Refused }

export function parse(argv) {
  const options = { python: 'python3', plan: false, checks: CHECKS.filter(name => name !== 'e2e') }
  let e2e = false
  for (let i = 0; i < argv.length; i++) {
    const name = argv[i].slice(2)
    if (argv[i] === '--e2e') { e2e = true; continue }
    if (argv[i] === '--plan') { options.plan = true; continue }
    if (!argv[i].startsWith('--') || ![...ROLES, 'agent', 'sources', 'checks', 'python', 'out'].includes(name)) throw new Refused(`unknown argument ${argv[i]}`)
    const value = argv[++i]
    if (value === undefined || value.startsWith('--')) throw new Refused(`--${name} needs a value`)
    options[name] = name === 'python' ? value : name === 'checks' ? chosenChecks(value) : resolve(value)
  }
  if (e2e) options.checks = CHECKS.filter(name => name === 'e2e' || name === 'build' || options.checks.includes(name))
  if (options.sources !== undefined) return options
  const missing = ROLES.filter(role => options[role] === undefined)
  if (missing.length > 0) throw new Refused(`missing ${missing.map(role => `--${role}`).join(', ')}`)
  return options
}

/** The plugin checks of a --checks value, in the order they run. All read the built plugin; `install` alone is none. */
function chosenChecks(value) {
  const names = value.split(',')
  const unknown = names.filter(name => name !== 'install' && !CHECKS.includes(name))
  if (unknown.length > 0) throw new Refused(`--checks has no ${unknown.join(', ')}; it has install, ${CHECKS.join(', ')}`)
  return names.every(name => name === 'install') ? [] : CHECKS.filter(name => name === 'build' || names.includes(name))
}

/**
 * What each role is taken from: the checkout given for it, else the entry of the sources file. The agent is optional.
 * A checkout replaces the wheel of the file too, which was not built from it.
 */
export function resolveInputs(options, set) {
  const inputs = {}
  for (const [role, component] of Object.entries(COMPONENTS)) {
    if (options[role] !== undefined) inputs[role] = { component, commit: cleanCommit(role, options[role]), checkout: options[role] }
    else if (set !== undefined && (role !== 'agent' || set.commits[component])) inputs[role] = selectSource(set, component, options.sources)
  }
  return inputs
}

/** Why pip refused the wheels, when a requirement between them excludes a selected version. */
export function rangeConflict(log) {
  const [, declares] = log.match(/^\s*(os-optics\S* \S+ depends on os-optics.*)$/m) ?? []
  if (declares === undefined || !/ResolutionImpossible|conflicting dependencies/.test(log)) return undefined
  return `${declares.trim()}, which excludes the selected version. The requirement is part of that source, so this check `
    + 'does not relax it. Build wheels that agree with each other and name them in "builds" of the --sources file.'
}

/** Whether `folder` (which may not exist yet) is `root` or lies in it, links followed. */
export function insideCheckout(root, folder) {
  let known = folder
  while (!existsSync(known) && dirname(known) !== known) known = dirname(known)
  const path = relative(realpathSync(root), join(realpathSync(known), relative(known, folder)))
  return path === '' || (path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path))
}

/** The commit of a clean checkout; a changed or untracked file would make that commit a false record. */
export function cleanCommit(role, checkout) {
  const status = spawnSync('git', ['-C', checkout, 'status', '--porcelain'], { encoding: 'utf8' })
  if (status.status !== 0) throw new Refused(`${role} ${checkout} is no git checkout`)
  if (status.stdout.trim() !== '') throw new Refused(`${role} ${checkout} has uncommitted changes`)
  return git(checkout, ['rev-parse', 'HEAD'], role).trim()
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

/** The tests of a TAP report that failed and are marked `todo`: the runner counts them neither as failed nor in its exit code. */
export function failedTodos(tap) {
  return [...tap.matchAll(/^ *not ok \d+ - (.*?) # TODO\b.*$/gm)].map(([, name]) => name)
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
  const chosen = name => options.checks.includes(name)
  if (!options.plan && chosen('build') && !existsSync(join(plugin, 'node_modules'))) throw new Refused(`run npm ci in ${PLUGIN_DIR} first`)
  const harness = cleanCommit('harness', root)
  const set = options.sources === undefined ? undefined : readSourceSet(options.sources)
  const inputs = resolveInputs(options, set)
  const named = set?.commits['os-optics-harness']
  const other = named?.commit ?? named
  if (other && other !== harness) console.error(`note: this checkout is tested, ${harness}, not the os-optics-harness commit of --sources, ${other}`)
  const sources = Object.fromEntries(Object.entries(inputs).map(([role, input]) => [role, input.commit]))
  // A plan may be followed by its run in the same folder.
  if (options.out !== undefined && existsSync(options.out) && readdirSync(options.out).some(name => name !== 'plan.json')) throw new Refused(`--out ${options.out} is not empty`)
  // Its files would count as local edits of this checkout at the end of the run.
  if (options.out !== undefined && insideCheckout(root, options.out)) throw new Refused(`--out ${options.out} is inside this checkout; name a folder outside it`)
  const out = options.out ?? mkdtempSync(join(tmpdir(), 'os-optics-mains-'))
  const notRun = CHECKS.filter(name => !chosen(name))
  const plan = {
    harness: { commit: harness, checkout: root }, inputs, python: options.python,
    steps: [...Object.entries(inputs).filter(([, input]) => input.checkout === undefined).map(([role]) => `checkout-${role}`),
      'environment', ...ROLES.filter(role => inputs[role].wheel === undefined).map(role => `build-${role}`),
      'install', 'sources', 'catalog', ...options.checks],
    not_run: notRun,
  }
  mkdirSync(out, { recursive: true })
  writeFileSync(join(out, 'plan.json'), `${JSON.stringify(plan, null, 2)}\n`)
  if (options.plan) {
    console.log(JSON.stringify(plan, null, 2))
    console.error(`plan only, nothing was checked: ${join(out, 'plan.json')}`)
    return 0
  }
  for (const [role, input] of Object.entries(inputs)) {
    if (input.checkout !== undefined) continue
    options[role] = join(out, 'src', role)
    input.read_from = materialise(input, options[role])
    console.log(`ok     checkout-${role} ${input.commit.slice(0, 12)} from ${input.read_from}`)
  }
  if (options.agent !== undefined && !existsSync(join(options.agent, LAUNCHER))) throw new Refused(`agent ${options.agent} has no ${LAUNCHER}`)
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
    const built = await Promise.all(ROLES.filter(role => inputs[role].wheel === undefined).map(role => step(`build-${role}`, python,
      ['-m', 'pip', 'wheel', '--no-deps', '--no-cache-dir', '--wheel-dir', folder(role), options[role]])))
    if (!built.every(row => row.ok)) return false
    const wheels = ROLES.map((role) => {
      const { wheel } = inputs[role]
      if (wheel === undefined) return join(folder(role), readdirSync(folder(role)).find(file => file.endsWith('.whl')))
      const copy = join(folder(role), basename(wheel.path))
      mkdirSync(folder(role), { recursive: true })
      copyFileSync(wheel.path, copy)
      if (sha256(copy) !== wheel.sha256) throw new Refused(`${role}: ${wheel.path} changed during the run`)
      return copy
    })
    // The wheels are named requirements, so pip takes the three from them; only their dependencies come from the index.
    const install = await step('install', python, ['-m', 'pip', 'install', ...wheels])
    if (!install.ok) {
      install.reason = rangeConflict(readFileSync(join(out, 'logs', 'install.log'), 'utf8'))
      if (install.reason !== undefined) console.log(`FAILED install: ${install.reason}`)
    }
    return install.ok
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
    const todos = failedTodos(report)
    if (todos.length > 0) {
      Object.assign(row, { ok: false, failed_todo: todos })
      console.log(`FAILED ${name}: ${todos.length} failing tests are marked todo: ${todos.join('; ')}`)
    }
    skipped.push(...unexpectedSkips(report, options).map(skip => ({ suite: name, ...skip })))
  }
  if (await prepare() && chosen('build') && (await npm('build', 'build')).ok) {
    // The integration and browser suites build the plugin again, so they wait for the checks that read this build.
    await Promise.all([chosen('typecheck') && npm('typecheck', 'typecheck'), chosen('unit') && suite('unit'), chosen('smoke') && npm('smoke', 'test:smoke')])
    if (chosen('integration')) await suite('integration')
    if (chosen('e2e')) {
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
  const summary = { ok, harness, sources, inputs, moved, steps, not_run: notRun, skipped }
  writeFileSync(join(out, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`)
  for (const { suite, name, reason } of skipped) console.log(`SKIPPED ${suite}: ${name} (${reason})`)
  console.log(`${ok ? 'PASS' : 'FAIL'}: ${Object.entries(sources).map(([role, commit]) => `${role} ${commit.slice(0, 12)}`).join(', ')}; ${notRun.length > 0 ? `not run: ${notRun.join(', ')}; ` : ''}${join(out, 'summary.json')}`)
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
