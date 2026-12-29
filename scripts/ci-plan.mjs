#!/usr/bin/env node
// Which workbench tests cover a change, and whether every job of the workbench workflow passed. The workflow is started
// by hand and runs everything (docs/ci.md); the choice by changed path is for local use. No dependencies: it runs before
// `npm ci`.
//
//   node scripts/ci-plan.mjs [--base <ref>] [--landing] [--json]   plan the change <base>...HEAD (default origin/main)
//   node scripts/ci-plan.mjs --gate                                check the finished jobs ($NEEDS: `toJSON(needs)`,
//                                                                  $PLATFORM: the run's `platform` input)
//
// Build, types, unit tests and the pin smoke always run. Integration tests run for anything but prose. Browser specs
// run by area; a module without a rule runs one spec of every host or interface feature. A path no rule names, or a
// change that cannot be read, runs every spec. Deleted files and both names of a renamed file count.
import { execFileSync } from 'node:child_process'
import { appendFileSync, existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

export const ROOT = resolve(fileURLToPath(import.meta.url), '../..')
const PLUGIN = 'packages/dsh-plugin-os-optics/'
const SPEC_DIR = `${PLUGIN}test/e2e`

/**
 * Seconds each spec file keeps one Playwright worker busy on the hosted runner, runtime start included (run
 * 51376351655, 2026-12-23). They only balance the shards and feed the printed estimate; a spec not listed counts
 * as DEFAULT_SECONDS.
 */
const SECONDS = {
  attribution: 28, boundary: 133, 'capability-error': 13, 'chat-errors': 75, 'design-binding': 141, 'design-mode': 25, 'design-stop': 45,
  'header-brand': 150, 'header-popovers': 17, import: 51, 'import-undo-conversations': 17, 'import-undo-model': 37,
  'low-memory': 30,
  'multi-session': 78, navigation: 58, 'negative-control': 45, onboarding: 37, presentation: 30,
  'progress-updates': 66, 'project-skills': 10, 'requirement-tree': 59, 'start-view': 43, 'transcript-default': 26,
  unattended: 12, 'viewer-pane': 121, 'viewer-project': 17, viewer: 40, views: 53,
}
const DEFAULT_SECONDS = 60
const WORKERS = 2
/** One browser job takes at most this many worker-seconds of specs; more is split over parallel jobs. */
const SHARD_SECONDS = 720
/** Runner seconds of the fixed work of each job: checks without and with integration, one browser job, plan and gate. */
const FIXED = { checks: 55, integration: 100, browser: 80, plan: 20 }

/** Any product change: the plugin loads, a brief runs unattended to its end, and the Viewer and chat work together. */
export const CORE = ['unattended', 'capability-error', 'project-skills', 'viewer', 'presentation']
const START = ['start-view', 'onboarding', 'header-popovers']
const IMPORT = ['import', 'import-undo-conversations', 'import-undo-model']
const HEADER = ['header-brand', 'header-popovers']
const DESIGN = ['design-binding', 'requirement-tree']
const VIEWER = ['boundary', 'viewer-pane', 'viewer-project', 'attribution', 'views', 'multi-session']
const LOOK = [...HEADER, 'views', 'navigation', 'start-view', 'design-stop']
/** Wiring every host feature passes through: one spec per feature, without those that only measure the interface. */
const HOST = ['negative-control', 'progress-updates', 'design-mode', 'design-stop', 'requirement-tree', 'attribution', 'onboarding', 'import-undo-conversations']
/** Wiring every part of the interface passes through. */
const CLIENT = [...LOOK, 'onboarding', 'import-undo-conversations', 'requirement-tree', 'attribution', 'viewer-project', 'multi-session']

const src = (pattern) => new RegExp(`^${PLUGIN}src/(?:${pattern})$`)
const pkg = (pattern) => new RegExp(`^${PLUGIN}(?:${pattern})$`)
const repo = (pattern) => new RegExp(`^(?:${pattern})$`)

/**
 * The first matching rule decides a path. `specs`: the browser specs it adds to CORE; 'all': every spec; 'none': no
 * browser. `prose`: no integration tests either. `elsewhere`: another workflow, or none, covers it. `unlessUnused`:
 * no browser when the browser specs never load it (browserSupport).
 */
const RULES = [
  // ---- not this workflow's: they arrive here only beside other files
  { area: 'other workflows', elsewhere: true,
    match: repo('(?:desktop|docs)/.*|README\\.md|LICENSE|dsh/(?:README\\.md|test/.*|examples/magpie/.*)|\\.github/workflows/(?:desktop|model-access)\\.yml') },
  // NOTICE.md is prose, but the package must ship it (scripts/pack.mjs): the integration tests pack the plugin.
  { area: 'packaged notices', specs: 'none', match: pkg('NOTICE\\.md') },
  { area: 'prose', prose: true, specs: 'none', match: pkg('README\\.md|\\.gitignore|test/.*README\\.md') },
  // ---- what everything else depends on
  { area: 'this workflow and its selection', specs: 'all', match: repo('\\.github/workflows/workbench\\.yml|scripts/(?:test/)?ci-plan.*') },
  { area: 'provider examples built into the Start view', specs: START, match: repo('dsh/examples/providers/.*') },
  { area: 'product composition', specs: [...HOST, 'transcript-default'], match: repo('dsh/(?:composition|scripts)/.*') },
  { area: 'runtime pin', specs: 'all', match: repo('dsh/.*') },
  { area: 'pin scripts', specs: 'none', match: repo('scripts/.*') },
  { area: 'package, lockfile and build', specs: 'all',
    match: pkg('package\\.json|package-lock\\.json|runtime-history\\.json|cordis\\.patch\\.yml|playwright\\.config\\.ts|scripts/(?:build|pack|generate-bundle-patch|platform-modules)\\.mjs') },
  { area: 'shared browser harness', specs: 'all', match: pkg('test/e2e/(?:support|global-setup)\\.ts|test/harness/.*') },
  { area: 'mock model', specs: HOST, match: pkg('test/fixtures/mock-model/.*') },
  { area: 'Viewer stub', specs: VIEWER, match: pkg('test/fixtures/viewer-stub/.*') },
  // ---- host
  { area: 'command-line runs', specs: [], match: pkg('src/headless\\.ts|scripts/headless-patch\\.mjs') },
  { area: 'agent control', specs: ['negative-control', 'progress-updates', 'design-stop'],
    match: src('autonomy-guard\\.ts|team-observer\\.ts|delivery-review\\.ts|farema\\.ts|progress-updates\\.ts') },
  { area: 'design binding', specs: [...DESIGN, 'attribution'], match: src('design-binding(?:-contract)?\\.ts') },
  { area: 'stop', specs: ['design-stop'], match: src('design-stop(?:-contract)?\\.ts') },
  { area: 'run status', specs: ['run-status', 'design-stop'], match: src('run-outcome\\.ts|client/run-status\\.ts') },
  { area: 'policy', specs: ['design-mode', 'progress-updates', 'negative-control'], match: src('policy(?:-contract|-host)?\\.ts') },
  { area: 'run publication', specs: ['attribution', 'viewer-pane'], match: src('run-publish\\.ts') },
  { area: 'model connection', specs: [...START, 'chat-errors', 'import-undo-model'], match: src('connection-(?:check|test)\\.ts|server-context\\.ts|default-model\\.ts') },
  { area: 'import', specs: IMPORT, match: src('import-(?:continue|contract|files|routes)\\.ts') },
  { area: 'product identity', specs: HEADER, match: src('product-(?:contract|info)\\.ts') },
  { area: 'project Viewers', specs: ['viewer-project', 'viewer-pane', 'start-view'], match: src('workspace-viewer(?:-contract)?\\.ts') },
  { area: 'project skills', specs: [], match: src('project-skills\\.ts') },
  // ---- browser client
  { area: 'Start view', specs: START,
    match: src('client/(?:StartView|OpticsPreview|TestResult)\\.tsx|client/(?:onboarding(?:-controller)?|start-locales|start-styles|local-presets)\\.ts') },
  { area: 'failed turns', specs: ['chat-errors'], match: src('client/TurnError\\.tsx|client/turn-error\\.ts') },
  { area: 'import view', specs: IMPORT, match: src('client/ImportView\\.tsx|client/(?:import-client|undo-words)\\.ts') },
  { area: 'header and brand', specs: HEADER,
    match: new RegExp(`${src('client/brand\\.tsx|client/(?:brand-locales|brand-logic|mark|about|product-client|diagnostics)\\.ts').source}|${pkg('icon\\.svg').source}`) },
  { area: 'design header', specs: DESIGN,
    match: src('client/DesignBindingControl\\.tsx|client/design-binding(?:-locales|-styles)?\\.ts') },
  { area: 'low-memory notice', specs: ['low-memory'], match: src('memory(?:-contract)?\\.ts|client/MemoryNotice\\.tsx|client/memory-notice(?:-locales)?\\.ts') },
  { area: 'stop bar', specs: ['design-stop'], match: src('client/DesignStopBar\\.tsx|client/design-stop(?:-locales|-styles)?\\.ts') },
  { area: 'waiting message', specs: ['waiting-message'], match: src('client/WaitingMessage\\.tsx|client/waiting-message\\.ts') },
  { area: 'design mode', specs: ['design-mode'], match: src('client/design-mode\\.ts') },
  { area: 'Viewer pane, pool and boundary', specs: VIEWER,
    match: src('client/(?:viewer-(?:auth|endpoint|frame|pool|protocol)|project-viewer-(?:pane|locales)|workspace-viewer-client|save-file)\\.ts') },
  { area: 'navigation', specs: ['navigation', 'viewer-project', 'multi-session'], match: src('client/(?:new-session|workbench-seat)\\.ts') },
  { area: 'layout and shared look', specs: LOOK,
    match: src('client/(?:styles|layout|layout-events|viewer-layout|locales|workbench-locales)\\.ts') },
  // ---- the entries, shared modules, and any module without a rule of its own
  { area: 'host wiring, or a host module without its own rule', specs: HOST, match: src('(?!client/).*') },
  { area: 'interface wiring, or an interface module without its own rule', specs: CLIENT, match: src('client/.*') },
  // ---- tests and their fixtures
  { area: 'browser specs', own: true, match: pkg('test/e2e/[\\w-]+\\.spec\\.ts') },
  { area: 'import fixtures', specs: IMPORT, match: pkg('test/fixtures/launcher-import/.*') },
  { area: 'layout fixtures', specs: ['presentation'], match: pkg('test/fixtures/ui-layout/.*') },
  { area: 'unattended audit', specs: ['negative-control'], match: pkg('test/support/unattended-audit\\.ts') },
  { area: 'project Viewer support', specs: ['viewer-project'], match: pkg('test/support/project-viewers\\.(?:ts|py)') },
  { area: 'unit, smoke and integration tests', specs: 'none', match: pkg('test/(?:unit|integration|smoke)/.*|scripts/smoke-pin\\.mjs') },
  { area: 'test support', specs: 'all', unlessUnused: true, match: pkg('test/(?:support|fixtures)/.*') },
]

/** Host files that speak to the Kit: hosted CI has no Kit, so only the local check in docs/ci.md covers these. */
const KIT_FACING = src('(?:design-binding|run-publish|team-observer|delivery-review|farema|headless|workspace-viewer)(?:-contract)?\\.ts|(?:run-host|run-observation|team-control)/.*|client/(?:viewer-(?:auth|endpoint|pool|protocol)|layout-events)\\.ts')

const seconds = (spec) => SECONDS[spec] ?? DEFAULT_SECONDS
const total = (specs) => specs.reduce((sum, spec) => sum + seconds(spec), 0)

/** Split specs over as few browser jobs as SHARD_SECONDS allows, longest first onto the least loaded job. */
function shards(specs) {
  const count = Math.max(1, Math.ceil(total(specs) / SHARD_SECONDS))
  const jobs = Array.from({ length: count }, () => ({ specs: [], load: 0 }))
  for (const spec of [...specs].sort((a, b) => seconds(b) - seconds(a) || a.localeCompare(b))) {
    const job = jobs.reduce((least, candidate) => (candidate.load < least.load ? candidate : least))
    job.specs.push(spec)
    job.load += seconds(spec)
  }
  return jobs.map(({ specs: names, load }, i) => ({
    name: `${i + 1}/${count}`, id: i + 1, load,
    files: names.sort().map((name) => `test/e2e/${name}.spec.ts`).join(' '),
  }))
}

/**
 * The plan for a list of changed paths; `files: undefined` means they could not be read.
 * @param {{ files?: string[], specs: string[], support?: Set<string>, reach?: Map<string, Set<string>>, problem?: string, landing?: boolean, retest?: boolean }} input
 *   specs: the spec names that exist. support: what browserSupport() found (unknown: all of it counts). reach: the
 *   files each spec imports, directly or through other files (specReach); a changed one adds that spec. landing: the
 *   run after the merge, which adds the specs the pull request skipped. retest: the merged tree is not the one the
 *   pull request tested, so nothing it ran counts.
 */
export function plan({ files, specs, support, reach, problem, landing = false, retest = false }) {
  const reasons = []
  const wanted = new Set() // by the rules
  const own = new Set() // changed spec files
  let everything = false
  let product = false
  let prose = false
  let kit = false
  const all = (why) => { everything = true; reasons.push(why) }

  if (files === undefined || files.length === 0) all(`every spec: ${problem ?? 'no changed file was found'}`)
  const byArea = new Map()
  for (const file of files ?? []) {
    kit ||= KIT_FACING.test(file)
    const rule = RULES.find(({ match }) => match.test(file))
    const area = rule?.area ?? 'a path no rule names'
    byArea.set(area, [...(byArea.get(area) ?? []), file])
    if (rule?.elsewhere) continue
    if (rule?.prose) { prose = true; continue }
    product = true
    // Whatever the rules say, a spec that imports the changed file runs: it asserts on what that file exports.
    for (const [spec, imported] of reach ?? []) if (imported.has(file)) { wanted.add(spec); for (const core of CORE) wanted.add(core) }
    if (rule?.unlessUnused && support !== undefined && !support.has(supportEntry(file))) continue
    if (rule === undefined || rule.specs === 'all') everything = true
    else if (rule.own) own.add(file.slice(SPEC_DIR.length + 1, -'.spec.ts'.length))
    else if (rule.specs !== 'none') for (const spec of [...CORE, ...rule.specs]) wanted.add(spec)
  }
  for (const [area, paths] of byArea) reasons.push(`${area}: ${paths.slice(0, 5).join(', ')}${paths.length > 5 ? ` and ${paths.length - 5} more` : ''}`)

  // A rule that names a spec which was renamed or removed must not quietly select less.
  const missing = [...wanted].filter((spec) => !specs.includes(spec))
  if (missing.length > 0) all(`every spec: the rules in scripts/ci-plan.mjs name specs that do not exist (${missing.join(', ')})`)

  let chosen = everything ? [...specs] : specs.filter((spec) => wanted.has(spec) || own.has(spec))
  if (landing && (everything || wanted.size > 0)) {
    if (retest || files === undefined) {
      chosen = [...specs]
      reasons.push('landing: the merged tree is not the pull request\'s own tree, so every spec runs')
    } else {
      const tested = new Set(chosen)
      chosen = specs.filter((spec) => !tested.has(spec) || CORE.includes(spec))
      reasons.push('landing: the core specs and those the pull request skipped')
    }
  }
  const integration = everything || product
  const browser = chosen.length > 0
  const jobs = browser ? shards(chosen) : []
  const checks = FIXED.checks + (integration ? FIXED.integration : 0)
  const browserSeconds = jobs.map((job) => FIXED.browser + job.load / WORKERS)
  const skipped = specs.filter((spec) => !chosen.includes(spec))
  const skips = []
  if (!integration) skips.push(`integration tests: ${prose ? 'only prose changed' : 'nothing of the plugin changed'}`)
  if (skipped.length > 0) {
    skips.push(`browser specs ${skipped.join(', ')}: ${landing && browser ? 'the pull request ran them on this tree' : browser ? 'no changed path selects them' : 'no product file changed'}`)
  }
  skips.push(`tests against a real Kit: this workflow has none${kit ? '. THIS CHANGE TOUCHES THE KIT BOUNDARY: only scripts/check-upstream-mains.mjs covers it (docs/ci.md)' : ''}`)
  return {
    integration, browser, shards: jobs, specs: chosen, skipped, kit, reasons, skips,
    estimate: {
      runnerMinutes: round((FIXED.plan + checks + browserSeconds.reduce((a, b) => a + b, 0)) / 60),
      wallMinutes: round((FIXED.plan + Math.max(checks, ...browserSeconds)) / 60),
    },
  }
}
const round = (minutes) => Math.round(minutes * 10) / 10

/** The workflow's `platform` input: the values that run the gate, and the platform jobs each of them chooses. */
export const PLATFORM_JOBS = {
  linux: [],
  'linux-kit': ['linux-kit'],
  all: ['windows', 'windows-kit', 'linux-kit'],
}
const OPTIONAL_JOBS = ['windows', 'windows-kit', 'linux-kit']

/**
 * The jobs that must have run and passed, and those that must have been skipped, against what happened.
 * `platform`: the run's `platform` input, which chooses the Windows and the real-Kit jobs.
 */
export function gate(needs, platform) {
  const problems = []
  const result = (job) => needs?.[job]?.result ?? 'missing'
  if (result('plan') !== 'success') problems.push(`plan: ${result('plan')}, so nothing says what had to run`)
  if (result('checks') !== 'success') problems.push(`checks: ${result('checks')}, expected success`)
  const chosen = Object.hasOwn(PLATFORM_JOBS, platform ?? '') ? PLATFORM_JOBS[platform] : undefined
  if (chosen === undefined) problems.push(`platform: ${JSON.stringify(platform)}, expected one of ${Object.keys(PLATFORM_JOBS).join(', ')}`)
  else {
    for (const job of OPTIONAL_JOBS) {
      const expected = chosen.includes(job) ? 'success' : 'skipped'
      if (result(job) !== expected) problems.push(`${job}: ${result(job)}, expected ${expected} for platform ${platform}`)
    }
  }
  const integration = needs?.plan?.outputs?.integration
  if (integration !== 'true' && integration !== 'false') problems.push(`plan: its integration output is ${JSON.stringify(integration)}`)
  const browser = needs?.plan?.outputs?.browser
  if (browser !== 'true' && browser !== 'false') problems.push(`plan: its browser output is ${JSON.stringify(browser)}`)
  else {
    const expected = browser === 'true' ? 'success' : 'skipped'
    if (result('browser') !== expected) problems.push(`browser: ${result('browser')}, expected ${expected}`)
  }
  return problems
}

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 1 << 28 })

/** The changed paths of base...HEAD, or why they are unknown. `merge`: HEAD must be a merge commit, as in CI. */
export function changedFiles({ cwd = ROOT, base, merge = false }) {
  try {
    if (merge && git(cwd, 'rev-list', '--parents', '-n', '1', 'HEAD').trim().split(' ').length !== 3) {
      return { problem: 'HEAD is not a merge commit, so its base is unknown' }
    }
    // --no-renames: a rename is its old and its new path, and each selects its own checks.
    return { files: git(cwd, 'diff', '--no-renames', '--name-only', '-z', `${base}...HEAD`).split('\0').filter(Boolean) }
  } catch (error) {
    return { problem: `git could not compare HEAD with ${base} (${String(error.stderr ?? error.message).trim().split('\n')[0]})` }
  }
}

/** Whether the merge kept the pull request's own tree: its head already held everything on the base branch. */
export function headTreeLanded(cwd = ROOT) {
  try { return git(cwd, 'rev-parse', 'HEAD^{tree}') === git(cwd, 'rev-parse', 'HEAD^2^{tree}') } catch { return false }
}

export const existingSpecs = (root = ROOT) => readdirSync(join(root, SPEC_DIR))
  .filter((name) => /^[\w-]+\.spec\.ts$/.test(name)).map((name) => name.slice(0, -'.spec.ts'.length)).sort()

/**
 * Test files below test/e2e that Playwright's default testMatch would run but existingSpecs does not list (another
 * extension, a subfolder, an odd name). The browser jobs pass files by name, so these would never run.
 */
export const unlistedSpecs = (root = ROOT) => readdirSync(join(root, SPEC_DIR), { recursive: true })
  .map((name) => String(name).split(sep).join('/'))
  .filter((name) => /(?:^|\/)[^/]*\.(?:spec|test)\.[cm]?[jt]sx?$/.test(name) && !/^[\w-]+\.spec\.ts$/.test(name))

const IMPORTS = /(?:\bfrom|\bimport)\s*\(?\s*['"`](\.{1,2}\/[^'"`]+)['"`]/g
const CODE = /\.(?:[cm]?[jt]sx?)$/

/** The repository paths each spec imports, directly or through the files it imports (relative imports only). */
export function specReach(root = ROOT, specs = existingSpecs(root)) {
  const resolveImport = (from, path) => {
    const base = resolve(dirname(from), path)
    for (const candidate of [base, base.replace(/\.js$/, '.ts'), base.replace(/\.js$/, '.tsx'), `${base}.ts`, `${base}.tsx`, `${base}.mjs`, `${base}.js`]) {
      if (existsSync(candidate) && statSync(candidate).isFile()) return candidate
    }
    return undefined
  }
  const reach = new Map()
  for (const spec of specs) {
    const seen = new Set()
    const visit = (file) => {
      const path = relative(root, file).split(sep).join('/')
      if (seen.has(path) || path.startsWith('..')) return
      seen.add(path)
      if (!CODE.test(file)) return
      for (const [, imported] of readFileSync(file, 'utf8').matchAll(IMPORTS)) {
        const target = resolveImport(file, imported)
        if (target !== undefined) visit(target)
      }
    }
    visit(join(root, SPEC_DIR, `${spec}.spec.ts`))
    // A fixture folder is one unit: its server reads and serves its other files (viewer-stub/page.js) unimported.
    const folders = new Set([...seen].map((path) => /^(.*\/test\/fixtures\/[^/]+)\//.exec(path)?.[1]).filter(Boolean))
    for (const folder of folders) {
      for (const name of readdirSync(join(root, folder), { recursive: true })) {
        const file = join(root, folder, String(name))
        if (statSync(file).isFile()) visit(file)
      }
    }
    reach.set(spec, seen)
  }
  return reach
}

/** `support/<name>` or `fixtures/<folder>` of a path below test/, without the extension. */
const supportEntry = (path) => /(?:^|\/)((?:support|fixtures)\/[\w-]+)/.exec(path.replaceAll('\\', '/'))?.[1]

/**
 * The test support files and fixture folders the browser specs load, directly or through each other. Undefined when
 * a loaded file builds such a path from a name it does not write out (`join(dir, 'fixtures', name)`): then nobody
 * knows what it loads, and every support change counts as used.
 */
export function browserSupport(root = ROOT) {
  const test = join(root, PLUGIN, 'test')
  const files = readdirSync(test, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
  const found = new Set()
  let unknown = false
  const read = (paths) => {
    for (const file of paths.filter((path) => /\.(?:[cm]?[jt]sx?|py)$/.test(path))) {
      const text = readFileSync(file, 'utf8')
      const named = [...text.matchAll(/(?:support|fixtures)\/[\w-]+/g)].map(([name]) => name)
      // join(..., 'fixtures', 'name'): the folder and its name as separate strings; without a written name it is unknown.
      for (const [, folder, name] of text.matchAll(/['"`](support|fixtures)['"`](?:\s*,\s*['"`]([\w-]+)['"`])?/g)) {
        if (name === undefined) unknown = true
        else named.push(`${folder}/${name}`)
      }
      const relative = [...text.matchAll(/['"`](\.{1,2}\/[^'"`]+)/g)].map(([, path]) => supportEntry(join(dirname(file), path).slice(test.length)))
      for (const entry of [...named, ...relative]) {
        if (entry === undefined || found.has(entry)) continue
        found.add(entry)
        read(files.filter((path) => supportEntry(path.slice(test.length)) === entry))
      }
    }
  }
  read(files.filter((path) => /^[\\/](?:e2e|harness)[\\/]/.test(path.slice(test.length))))
  return unknown ? undefined : found
}

function markdown(p) {
  const lines = [`### Workbench plan: about ${p.estimate.runnerMinutes} runner minutes, ${p.estimate.wallMinutes} min to finish`, '',
    `- Runs: build, types, unit tests, pin smoke${p.integration ? ', integration tests' : ''}${p.browser ? `, ${p.specs.length} browser specs in ${p.shards.length} job(s) (${p.specs.join(', ')})` : ''}`]
  for (const skip of p.skips) lines.push(`- Skips ${skip}`)
  lines.push('', 'Why:', '', ...p.reasons.map((reason) => `- ${reason}`), '')
  return lines.join('\n')
}

function main(argv) {
  if (argv.includes('--gate')) {
    const problems = gate(JSON.parse(process.env.NEEDS ?? '{}'), process.env.PLATFORM)
    for (const problem of problems) console.log(`::error title=workbench::${problem}`)
    if (problems.length === 0) console.log('every job the plan chose passed, and only the others were skipped')
    return problems.length === 0 ? 0 : 1
  }
  const at = argv.indexOf('--base')
  if (at >= 0 && argv[at + 1] === undefined) throw new Error('--base needs a ref')
  const landing = argv.includes('--landing')
  const ci = process.env.GITHUB_OUTPUT !== undefined
  // The browser jobs pass spec files by name, so a test Playwright would find under another name would never run.
  const unlisted = unlistedSpecs()
  if (unlisted.length > 0) {
    console.log(`::error title=workbench plan::test/e2e holds tests the plan cannot run (${unlisted.join(', ')}): name each <name>.spec.ts at the top of test/e2e`)
    return 1
  }
  const { files, problem } = changedFiles({ base: at >= 0 ? argv[at + 1] : 'origin/main', merge: ci })
  const p = plan({ files, problem, specs: existingSpecs(), support: browserSupport(), reach: specReach(), landing,
    retest: landing && !headTreeLanded() })
  if (problem !== undefined) console.log(`::warning title=workbench plan::${problem}; everything runs`)
  console.log(argv.includes('--json') ? JSON.stringify(p, null, 2) : markdown(p))
  if (ci) {
    const matrix = p.shards.map(({ name, id, files: list }) => ({ name, id, files: list }))
    appendFileSync(process.env.GITHUB_OUTPUT, `integration=${p.integration}\nbrowser=${p.browser}\nshards=${JSON.stringify(matrix)}\n`)
    if (process.env.GITHUB_STEP_SUMMARY !== undefined) appendFileSync(process.env.GITHUB_STEP_SUMMARY, markdown(p))
  }
  return 0
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2))
