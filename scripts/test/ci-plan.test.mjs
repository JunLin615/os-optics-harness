import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { CORE, PLATFORM_JOBS, ROOT, browserSupport, changedFiles, existingSpecs, gate as gateOf, headTreeLanded, plan, specReach, unlistedSpecs } from '../ci-plan.mjs'

const P = 'packages/dsh-plugin-os-optics/'
const specs = existingSpecs()
const support = browserSupport()
const of = (files, more = {}) => plan({ files, specs, support, ...more })
const has = (p, ...names) => { for (const name of names) assert.ok(p.specs.includes(name), `${name} is missing from ${p.specs.join(', ')}`) }
const every = (p, message) => { assert.deepEqual(p.specs, specs, message); assert.equal(p.integration, true, message) }

test('prose runs no integration and no browser test, and says so', () => {
  const p = of([`${P}README.md`, `${P}test/harness/README.md`, 'docs/ci.md'])
  assert.deepEqual([p.integration, p.browser, p.shards], [false, false, []])
  assert.match(p.skips.join('\n'), /integration tests: only prose/)
  assert.match(p.skips.join('\n'), /viewer/)
})

test('a host change runs the integration tests, the core specs and the specs of its area, not the whole suite', () => {
  const p = of([`${P}src/team-observer.ts`, `${P}test/unit/team-observer.test.ts`])
  assert.equal(p.integration, true)
  has(p, ...CORE, 'negative-control', 'progress-updates')
  assert.ok(!p.specs.includes('boundary'))
  assert.match(p.skips.join('\n'), /boundary.*no changed path selects them/)
  assert.ok(p.kit && /KIT BOUNDARY/.test(p.skips.join('\n')), 'the missing Kit coverage is named')
  for (const file of ['run-host/bridge.ts', 'run-host/bridge.py', 'run-observation/kit-bridge.ts', 'team-control/controller.ts']) {
    const q = plan({ files: [`${P}src/${file}`], specs })
    assert.ok(q.kit && q.integration && q.specs.length > CORE.length, `${file}: host specs and the Kit note`)
  }
})

test('an interface change runs the specs that look at it', () => {
  has(of([`${P}src/client/mark.ts`]), ...CORE, 'header-brand')
  has(of([`${P}icon.svg`]), 'header-brand')
  has(of([`${P}src/client/styles.ts`]), 'header-brand', 'views', 'navigation', 'start-view')
  has(of([`${P}src/client/viewer-pool.ts`]), 'boundary', 'multi-session', 'viewer-pane')
  has(of([`${P}src/client/ImportView.tsx`]), 'import', 'import-undo-model')
  has(of(['dsh/examples/providers/ollama.patch.yml']), 'start-view', 'onboarding')
})

test('areas add up', () => {
  const both = of([`${P}src/client/mark.ts`, `${P}src/import-files.ts`])
  has(both, 'header-brand', 'import')
})

test('wiring, and a module without a rule, run one spec of every feature on their side', () => {
  for (const file of ['src/index.ts', 'src/runtime.ts', 'src/some-new-module.ts', 'src/new-area/tools.ts', 'test/fixtures/mock-model/server.mjs']) {
    const p = of([P + file])
    assert.equal(p.integration, true)
    has(p, ...CORE, 'negative-control', 'progress-updates', 'design-mode', 'design-stop', 'requirement-tree', 'onboarding')
  }
  has(of(['dsh/composition/os-optics.patch.yml']), 'design-mode', 'transcript-default')
  for (const file of ['Workbench.tsx', 'index.tsx', 'SomethingNew.tsx', 'new/part.ts']) {
    has(of([`${P}src/client/${file}`]), ...CORE, 'header-brand', 'views', 'navigation', 'start-view', 'design-stop', 'multi-session')
  }
})

test('pins, shared harness, unknown and unreadable changes run everything', () => {
  for (const file of [`${P}package-lock.json`, `${P}test/harness/runtime.mjs`, 'dsh/package.json', '.github/workflows/workbench.yml', 'scripts/ci-plan.mjs', 'odd']) {
    every(of([file]), file)
    every(of([`${P}README.md`, file]), `${file} beside prose`)
  }
  every(of(undefined, { problem: 'no base' }), 'no base')
  assert.match(of(undefined, { problem: 'no base' }).reasons.join(), /no base/)
  every(of([]), 'an empty change')
})

test('a changed spec runs itself; a deleted one is not asked for, and a rule that still names it runs everything', () => {
  assert.deepEqual(of([`${P}test/e2e/navigation.spec.ts`]).specs, ['navigation'])
  const left = specs.filter((spec) => spec !== 'header-brand')
  assert.deepEqual(plan({ files: [`${P}test/e2e/header-brand.spec.ts`], specs: left }).specs, [])
  assert.deepEqual(plan({ files: [`${P}src/client/mark.ts`], specs: left }).specs, left)
  const together = plan({ files: [`${P}src/client/mark.ts`, `${P}test/e2e/header-brand.spec.ts`], specs: left })
  assert.deepEqual(together.specs, left, 'deleting the spec beside the change does not hide it')
})

test('unit and integration tests alone need no browser', () => {
  const p = of([`${P}test/unit/mark.test.ts`, `${P}test/integration/headless.test.ts`, `${P}test/fixtures/kit-shim/outcome.py`])
  assert.deepEqual([p.integration, p.browser], [true, false])
})

test('test support counts for the browser only when a browser spec loads it, directly or through another file', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'oso-ci-support-'))
  t.after(() => { rmSync(root, { recursive: true, force: true }) })
  const write = (file, text) => { mkdirSync(dirname(join(root, P, 'test', file)), { recursive: true }); writeFileSync(join(root, P, 'test', file), text) }
  write('e2e/a.spec.ts', "import { x } from '../support/direct.ts'")
  write('harness/runtime.mjs', "join(PKG_DIR, 'test/fixtures/served')")
  write('support/direct.ts', "import './indirect.ts'")
  write('support/indirect.ts', '')
  write('support/other.ts', "join(here, '../fixtures/unused')")
  write('fixtures/served/server.mjs', '')
  const loaded = browserSupport(root)
  assert.deepEqual([...loaded].sort(), ['fixtures/served', 'support/direct', 'support/indirect'])
  const run = (file, more = { support: loaded }) => plan({ files: [`${P}test/${file}`], specs, ...more })
  assert.deepEqual(run('support/indirect.ts').specs, specs)
  assert.deepEqual([run('support/other.ts').browser, run('support/other.ts').integration], [false, true])
  assert.equal(run('fixtures/unused/data.json').browser, false)
  assert.deepEqual(run('fixtures/unused/data.json', {}).specs, specs, 'unknown use counts as use')
  // A folder named in separate strings is found; a name the file does not write out makes the whole answer unknown.
  write('support/joined.ts', "join(import.meta.dirname, '..', 'fixtures', 'joined')")
  write('e2e/b.spec.ts', "import '../support/joined.ts'")
  assert.ok(browserSupport(root).has('fixtures/joined'))
  write('support/joined.ts', "join(import.meta.dirname, '..', 'fixtures', folder)")
  assert.equal(browserSupport(root), undefined)
  assert.ok(support.has('fixtures/mock-model') && support.has('fixtures/viewer-stub') && !support.has('fixtures/kit-shim'))
})

test('every existing spec is reached by a full run, once, over the browser jobs', () => {
  const p = of(['odd'])
  const files = p.shards.flatMap((shard) => shard.files.split(' '))
  assert.deepEqual([...files].sort(), specs.map((spec) => `test/e2e/${spec}.spec.ts`).sort())
  const loads = p.shards.map((shard) => shard.load)
  assert.ok(Math.max(...loads) < 1.25 * Math.min(...loads), `uneven jobs: ${loads}`)
})

test('the run after a merge adds what the pull request skipped, and repeats everything when the tree is another one', () => {
  const files = [`${P}src/client/mark.ts`]
  const pr = of(files)
  const landing = of(files, { landing: true })
  assert.deepEqual([...new Set([...pr.specs, ...landing.specs])].sort(), specs, 'together they are the whole suite')
  assert.ok(!landing.specs.includes('header-brand'), 'the pull request ran it on this tree')
  has(landing, ...CORE)
  assert.deepEqual(of(['odd'], { landing: true }).specs, specs.filter((spec) => CORE.includes(spec)))
  every(of(files, { landing: true, retest: true }))
  every(plan({ files: undefined, specs, landing: true, problem: 'no base' }))
  assert.equal(of([`${P}README.md`], { landing: true, retest: true }).browser, false, 'prose stays prose')
})

test('the result fails unless each chosen job passed and only the others were skipped', () => {
  const gate = (needs) => gateOf(needs, 'linux')
  const needs = (browserOutput, plan, checks, browser) => ({
    plan: { result: plan, outputs: { browser: browserOutput, integration: 'true' } }, checks: { result: checks }, browser: { result: browser },
    windows: { result: 'skipped' },
    'windows-kit': { result: 'skipped' },
    'linux-kit': { result: 'skipped' },
  })
  assert.deepEqual(gate(needs('true', 'success', 'success', 'success')), [])
  assert.deepEqual(gate(needs('false', 'success', 'success', 'skipped')), [])
  for (const bad of ['failure', 'cancelled', 'skipped', undefined]) {
    assert.notDeepEqual(gate(needs('true', 'success', 'success', bad)), [], `browser ${bad}`)
    assert.notDeepEqual(gate(needs('true', 'success', bad, 'success')), [], `checks ${bad}`)
    assert.notDeepEqual(gate(needs('true', bad, 'success', 'success')), [], `plan ${bad}`)
  }
  assert.notDeepEqual(gate(needs('false', 'success', 'success', 'success')), [], 'a job nobody chose ran')
  assert.notDeepEqual(gate(needs(undefined, 'success', 'success', 'skipped')), [], 'the plan said nothing')
  assert.notDeepEqual(gate({}), [])
  // Each platform job passes where the run's platform chose it, and is skipped everywhere else.
  const jobs = ['windows', 'windows-kit', 'linux-kit']
  for (const platform of ['linux', 'linux-kit', 'all']) {
    const run = (job, result) => gateOf({ ...needs('true', 'success', 'success', 'success'),
      ...Object.fromEntries(jobs.map((name) => [name, { result: PLATFORM_JOBS[platform].includes(name) ? 'success' : 'skipped' }])),
      ...job === undefined ? {} : { [job]: { result } } }, platform)
    assert.deepEqual(run(), [], platform)
    for (const job of jobs) {
      const chosen = PLATFORM_JOBS[platform].includes(job)
      for (const bad of ['failure', 'cancelled', undefined, chosen ? 'skipped' : 'success']) {
        assert.notDeepEqual(run(job, bad), [], `${platform}: ${job} ${bad}`)
      }
    }
  }
  assert.deepEqual(PLATFORM_JOBS['linux-kit'], ['linux-kit'])
  assert.deepEqual([...PLATFORM_JOBS.all].sort(), [...jobs].sort())
  for (const platform of ['windows', '', undefined, 'constructor']) {
    assert.notDeepEqual(gateOf(needs('true', 'success', 'success', 'success'), platform), [], `platform ${platform}`)
  }
  const quiet = needs('true', 'success', 'success', 'success')
  delete quiet.plan.outputs.integration
  assert.notDeepEqual(gate(quiet), [], 'the plan said nothing about the integration tests')
  const script = join(ROOT, 'scripts/ci-plan.mjs')
  const run = (value, platform = 'linux') => spawnSync(process.execPath, [script, '--gate'], { env: { ...process.env, NEEDS: JSON.stringify(value), PLATFORM: platform } }).status
  assert.deepEqual([run(needs('true', 'success', 'success', 'success')), run(needs('true', 'success', 'success', 'failure'))], [0, 1])
  assert.equal(run(needs('true', 'success', 'success', 'success'), 'all'), 1, 'platform all with no Windows or real-Kit job')
})

test('the workflow gives the gate every job, and each job name the gate reads exists', () => {
  const workflow = readFileSync(join(ROOT, '.github/workflows/workbench.yml'), 'utf8').split('\njobs:\n')[1]
  const jobs = [...workflow.matchAll(/^ {2}([\w-]+):$/gm)].map((match) => match[1])
  const needed = /needs: \[([^\]]+)\]\n {4}if: always\(\)/.exec(workflow)[1].split(',').map((name) => name.trim())
  assert.deepEqual(needed.sort(), jobs.filter((job) => job !== 'workbench').sort())
  const passed = Object.fromEntries(needed.map((job) => [job, { result: 'success', outputs: { browser: 'true', integration: 'true' } }]))
  assert.deepEqual(gateOf(passed, 'all'), [])
  for (const job of needed) assert.notDeepEqual(gateOf({ ...passed, [job]: { ...passed[job], result: 'failure' } }, 'all'), [], job)
  // The input's choices are the platforms the gate knows, and Windows alone, which runs no gate.
  const head = readFileSync(join(ROOT, '.github/workflows/workbench.yml'), 'utf8').split('\njobs:\n')[0]
  const choices = /^ {8}options: \[([^\]]+)\]$/m.exec(head)[1].split(',').map((name) => name.trim())
  assert.deepEqual(choices.sort(), [...Object.keys(PLATFORM_JOBS), 'windows'].sort())
  assert.match(workflow, /^ {2}workbench:\n(?: {4}.*\n)*? {4}if: always\(\) && inputs\.platform != 'windows'\n/m)
  assert.match(workflow, /^ {6}- name: Every chosen job passed\n {8}env:\n(?: {10}.*\n)*? {10}PLATFORM: \$\{\{ inputs\.platform \}\}\n/m)
  // Each platform job runs exactly for the platforms that choose it.
  for (const job of ['windows', 'windows-kit', 'linux-kit']) {
    const condition = new RegExp(`^ {2}${job}:\\n(?: {4}.*\\n)*? {4}if: (.*)$`, 'm').exec(workflow)?.[1]
    const platforms = [...(condition ?? '').matchAll(/inputs\.platform == '([\w-]+)'/g)].map((match) => match[1]).sort()
    const expected = [...Object.entries(PLATFORM_JOBS).filter(([, chosen]) => chosen.includes(job)).map(([name]) => name),
      ...job.startsWith('windows') ? ['windows'] : []].sort()
    assert.deepEqual(platforms, expected, `${job}: ${condition}`)
    assert.doesNotMatch(condition ?? '', /!=|&&/, `${job}: only == alternatives`)
  }
})

test('the change is read from the merge commit: deletions, both names of a rename, and odd names', (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'oso-ci-plan-'))
  t.after(() => { rmSync(cwd, { recursive: true, force: true }) })
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' })
  const write = (file, text) => { mkdirSync(dirname(join(cwd, file)), { recursive: true }); writeFileSync(join(cwd, file), text) }
  git('init', '-q', '-b', 'main')
  write('kept', 'a'); write('gone', 'b'); write('old/name', 'a long enough text to be seen as a rename\n')
  git('add', '-A'); git('commit', '-qm', 'base')
  git('checkout', '-qb', 'topic')
  rmSync(join(cwd, 'gone')); mkdirSync(join(cwd, 'new')); renameSync(join(cwd, 'old/name'), join(cwd, 'new/näme with space'))
  git('add', '-A'); git('commit', '-qm', 'topic')
  assert.match(changedFiles({ cwd, base: 'HEAD^1', merge: true }).problem, /not a merge commit/)
  assert.equal(headTreeLanded(cwd), false, 'no second parent')
  git('checkout', '-q', 'main'); git('merge', '-q', '--no-ff', '-m', 'merge', 'topic')
  assert.deepEqual(changedFiles({ cwd, base: 'HEAD^1', merge: true }).files.sort(), ['gone', 'new/näme with space', 'old/name'])
  assert.equal(headTreeLanded(cwd), true)
  assert.match(changedFiles({ cwd, base: 'no-such-ref' }).problem, /could not compare/)
  // main moved: the merged tree holds something the topic never had
  git('checkout', '-q', 'topic'); write('topic', 't'); git('add', '-A'); git('commit', '-qm', 'more')
  git('checkout', '-q', 'main'); write('main', 'm'); git('add', '-A'); git('commit', '-qm', 'moved')
  git('merge', '-q', '--no-ff', '-m', 'merge', 'topic')
  assert.deepEqual(changedFiles({ cwd, base: 'HEAD^1', merge: true }).files, ['topic'])
  assert.equal(headTreeLanded(cwd), false)
})

test('a spec runs when a file it imports changes, directly or through another file', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'oso-ci-reach-'))
  t.after(() => { rmSync(root, { recursive: true, force: true }) })
  const write = (file, text) => { mkdirSync(dirname(join(root, P, file)), { recursive: true }); writeFileSync(join(root, P, file), text) }
  write('test/e2e/a.spec.ts', "import { x } from '../../src/client/words.ts'\nimport {\n  y,\n} from '../fixtures/model/server.mjs'")
  write('test/e2e/b.spec.ts', "const m = await import('../../src/other.js')")
  write('src/client/words.ts', "export { z } from '../shared'")
  write('src/shared.ts', '')
  write('src/other.ts', '')
  write('test/fixtures/model/server.mjs', "readFileSync(join(HERE, 'page.js'))")
  write('test/fixtures/model/page.js', '')
  const reach = specReach(root, ['a', 'b'])
  assert.deepEqual([...reach.get('a')].sort(), [`${P}src/client/words.ts`, `${P}src/shared.ts`, `${P}test/e2e/a.spec.ts`,
    `${P}test/fixtures/model/page.js`, `${P}test/fixtures/model/server.mjs`], 'a served file of a loaded fixture counts')
  assert.deepEqual([...reach.get('b')].sort(), [`${P}src/other.ts`, `${P}test/e2e/b.spec.ts`])
  // In this repository: every file a spec imports, planned alone, selects that spec; so does the Viewer stub page.
  const page = `${P}test/fixtures/viewer-stub/page.js`
  assert.ok(['header-brand', 'design-binding', 'start-view'].every((spec) => specReach().get(spec).has(page)))
  const real = specReach()
  for (const [spec, files] of real) {
    for (const file of files) assert.ok(plan({ files: [file], specs, support, reach: real }).specs.includes(spec), `${file} selects ${spec}`)
  }
  write('test/e2e/nested/c.spec.ts', '')
  write('test/e2e/d.test.ts', '')
  assert.deepEqual(unlistedSpecs(root).sort(), ['d.test.ts', 'nested/c.spec.ts'])
  assert.deepEqual(unlistedSpecs(), [])
})
