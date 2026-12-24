import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { cleanCommit, failedTodos, insideCheckout, kitEnvironment, parse, rangeConflict, Refused, resolveInputs, unexpectedBrowserSkips, unexpectedSkips } from '../check-upstream-mains.mjs'
import { describeCheckout, materialise, selectSource, sha256 } from '../source-set.mjs'

/** A repository with one commit of `file.py`; `git` runs in it. */
function repo(t) {
  const folder = mkdtempSync(join(tmpdir(), 'oso-source-'))
  t.after(() => { rmSync(folder, { recursive: true, force: true }) })
  const git = (...args) => execFileSync('git', ['-C', folder, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { encoding: 'utf8' }).trim()
  git('init', '-q')
  const commit = (text) => {
    writeFileSync(join(folder, 'file.py'), text)
    git('add', '-A')
    git('commit', '-q', '-m', text)
    return git('rev-parse', 'HEAD')
  }
  return { folder, git, commit }
}

test('the three source checkouts are required, and an unknown or valueless argument is refused', () => {
  assert.throws(() => parse(['--engine', 'e', '--kit', 'k']), /missing --lens/)
  assert.throws(() => parse(['--engine', 'e', '--kit', '--lens', 'l']), /--kit needs a value/)
  assert.throws(() => parse(['--version', '0.18.0']), Refused)
  const options = parse(['--engine', 'e', '--kit', 'k', '--lens', 'l', '--e2e'])
  assert.deepEqual([options.engine, options.python, options.checks.includes('e2e'), options.agent], [resolve('e'), 'python3', true, undefined])
  assert.ok(!parse(['--sources', 's.json']).checks.includes('e2e'))
})

test('--checks stops at the environment or runs the named checks on a built plugin', () => {
  const checks = (...args) => parse(['--sources', 's.json', ...args]).checks
  assert.deepEqual(checks('--checks', 'install'), [])
  assert.deepEqual(checks('--checks', 'unit'), ['build', 'unit'])
  assert.deepEqual(checks('--checks', 'install', '--e2e'), ['build', 'e2e'])
  assert.throws(() => checks('--checks', 'unit,lint'), /no lint/)
})

test('a selected commit is checked out clean from a checkout that has moved on and is dirty, else from its repository', (t) => {
  const { folder, git, commit } = repo(t)
  const selected = commit('one')
  commit('two')
  writeFileSync(join(folder, 'file.py'), 'edited')
  const source = { component: 'os-optics', commit: selected, repo: join(folder, 'none'), path: folder }
  const out = join(folder, '.git', 'out')
  assert.equal(materialise(source, join(out, 'a')), folder)
  assert.equal(cleanCommit('engine', join(out, 'a')), selected)
  assert.equal(readFileSync(join(out, 'a', 'file.py'), 'utf8'), 'one')
  assert.equal(materialise({ ...source, repo: folder, path: join(folder, 'none') }, join(out, 'b')), folder)
  assert.throws(() => materialise({ ...source, commit: '0'.repeat(40) }, join(out, 'c')), /os-optics 0{40} could not be read/)
  assert.equal(git('status', '--porcelain'), 'M file.py')
})

test('a missing component, local edits, a partial commit and a wheel that is not the recorded one are refused', (t) => {
  const { folder } = repo(t)
  const wheel = join(folder, 'os_optics-1.0+git.1111111-py3-none-any.whl')
  writeFileSync(wheel, 'wheel')
  const commit = '1'.repeat(40)
  const select = (entry, build) => selectSource({ commits: { 'os-optics': entry }, builds: { 'os-optics': build } }, 'os-optics', join(folder, 's.json'))
  const build = { commit, version: '1.0+git.1111111', path: wheel, sha256: sha256(wheel) }
  assert.equal(select(commit).commit, commit)
  assert.equal(select({ commit }, build).wheel.path, wheel)
  assert.throws(() => select(undefined), /no commit of os-optics/)
  assert.throws(() => select({ commit: '1111111' }), /no full commit id/)
  assert.throws(() => select({ commit, path: folder, local_edits: ['a.py'] }), /local edits \(a\.py\)/)
  assert.throws(() => select({ commit }, { ...build, commit: '2'.repeat(40) }), /wheel was built from 2{40}/)
  assert.throws(() => select({ commit }, { ...build, path: `${wheel}.none` }), /no wheel at/)
  writeFileSync(wheel, 'tampered')
  assert.throws(() => select({ commit }, build), /does not have the recorded SHA-256/)
})

test('a checkout given for a role takes the place of its entry and wheel; the agent of the file is optional', (t) => {
  const { folder, commit } = repo(t)
  const head = commit('one')
  const other = '1'.repeat(40)
  const set = { commits: { 'os-optics': other, 'os-optics-kit': other, 'os-optics-lens': other }, builds: { 'os-optics': { commit: other, path: 'none.whl' } } }
  const inputs = resolveInputs({ sources: 's.json', engine: folder }, set)
  assert.deepEqual(inputs.engine, { component: 'os-optics', commit: head, checkout: folder })
  assert.deepEqual([inputs.kit.commit, inputs.agent], [other, undefined])
  assert.throws(() => resolveInputs({ sources: 's.json' }, set), /no wheel at/)
})

test('a requirement that excludes the selected Engine is named; another install failure is not explained that way', () => {
  const log = [
    'ERROR: Cannot install os-optics-kit==0.18.0 and os-optics 0.19.0 (from /w/os_optics-0.19.0-py3-none-any.whl) because these package versions have conflicting dependencies.',
    'The conflict is caused by:', '    The user requested os-optics 0.19.0 (from /w/os_optics-0.19.0-py3-none-any.whl)',
    '    os-optics-kit 0.18.0 depends on os-optics<0.19 and >=0.18',
  ].join('\n')
  assert.match(rangeConflict(log), /^os-optics-kit 0\.18\.0 depends on os-optics<0\.19 and >=0\.18,/)
  assert.equal(rangeConflict('ERROR: No matching distribution found for ezdxf'), undefined)
})

test('the present contents of a checkout are described, untracked files included, without changing its index', (t) => {
  const { folder, git, commit } = repo(t)
  const head = commit('one')
  const clean = describeCheckout('os-optics-harness', folder)
  assert.deepEqual([clean.commit, clean.tree, clean.local_edits], [head, git('rev-parse', 'HEAD^{tree}'), undefined])
  mkdirSync(join(folder, 'new'))
  writeFileSync(join(folder, 'new', 'a.py'), '')
  writeFileSync(join(folder, 'file.py'), 'edited')
  const edited = describeCheckout('os-optics-harness', folder)
  assert.deepEqual(edited.local_edits, ['file.py', 'new/a.py'])
  assert.equal(git('status', '--porcelain'), 'M file.py\n?? new/')
  git('add', '-A')
  assert.equal(edited.tree, git('write-tree'))
  commit('two')
  writeFileSync(join(folder, '.gitignore'), '*.out\n')
  commit('three')
  writeFileSync(join(folder, 'b.out'), '')
  assert.equal(describeCheckout('os-optics-harness', folder).local_edits, undefined)
  git('add', '--force', 'b.out')
  const staged = describeCheckout('os-optics-harness', folder)
  assert.deepEqual([staged.local_edits, staged.tree], [['b.out'], git('write-tree')])
})

test('a checkout that its commit does not describe is refused', (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'oso-mains-'))
  t.after(() => { rmSync(folder, { recursive: true, force: true }) })
  assert.throws(() => cleanCommit('kit', join(folder, 'none')), /is no git checkout/)
  const git = (...args) => execFileSync('git', ['-C', folder, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { encoding: 'utf8' })
  git('init', '-q')
  git('commit', '-q', '--allow-empty', '-m', 'one')
  assert.equal(cleanCommit('kit', folder), git('rev-parse', 'HEAD').trim())
  writeFileSync(join(folder, 'new.py'), '')
  assert.throws(() => cleanCommit('kit', folder), /has uncommitted changes/)
})

test('a skipped Kit test fails the check, a nested one too; another platform\'s and an absent agent\'s do not', () => {
  const tap = [
    'ok 1 - passes', 'ok 2 - ACL runner # SKIP Windows only',
    'ok 3 - run publication # SKIP set OS_OPTICS_KIT_BIN_DIR to a folder holding os-optics and os-optics-kit',
    '    ok 1 - scoped review # SKIP this Kit has no design scope',
    'ok 4 - project Viewers # SKIP OSO_AGENT_REPO names no os-optics-agent checkout',
    'ok 5 - classified # SKIP', '# skipped 5',
  ].join('\n')
  assert.deepEqual(unexpectedSkips(tap, {}).map(skip => skip.name), ['run publication', 'scoped review', 'classified'])
  assert.deepEqual(unexpectedSkips(tap, { agent: '/a' }).map(skip => skip.name), ['run publication', 'scoped review', 'project Viewers', 'classified'])
})

test('a failing test marked todo is named; a passing one and a plain failure are not', () => {
  const tap = ['ok 1 - passes', 'ok 2 - later # TODO', 'not ok 3 - broken', '    not ok 1 - nested # TODO with a reason', 'not ok 4 - known # TODO'].join('\n')
  assert.deepEqual(failedTodos(tap), ['nested', 'known'])
})

test('an output folder inside the checkout is recognised before it exists and through a link', (t) => {
  const { folder } = repo(t)
  assert.equal(insideCheckout(folder, folder), true)
  assert.equal(insideCheckout(folder, join(folder, 'new', 'out')), true)
  assert.equal(insideCheckout(folder, `${folder}-out`), false)
  assert.equal(insideCheckout(folder, join(folder, '..', '..out')), false)
  const link = `${folder}-link`
  symlinkSync(folder, link)
  t.after(() => { rmSync(link) })
  assert.equal(insideCheckout(folder, join(link, 'out')), true)
})

test('a browser test that did not run fails the check and is named; without an agent the project Viewers may skip', () => {
  const spec = (title, status) => ({ title, tests: [{ status }] })
  const report = { suites: [
    { file: 'views.spec.ts', specs: [spec('shown', 'expected')], suites: [{ file: 'views.spec.ts', specs: [spec('nested', 'skipped')] }] },
    { file: 'viewer-project.spec.ts', specs: [spec('project', 'skipped')] },
  ] }
  assert.deepEqual(unexpectedBrowserSkips(report, {}).map(skip => skip.name), ['nested'])
  assert.deepEqual(unexpectedBrowserSkips(report, { agent: '/a' }).map(skip => skip.name), ['nested', 'project'])
})

test('the checks get the new environment\'s Kit, never one from an inherited Python path or tarball', () => {
  const env = kitEnvironment({ PATH: '/usr/bin', NODE_TEST_CONTEXT: 'child-v8', PYTHONPATH: '/old/tools', OS_OPTICS_KIT_PYTHONPATH: '/old/tools', OS_OPTICS_WB_TARBALL: '/old.tgz', OSO_AGENT_REPO: '/old', KEEP: '1' },
    { kit: '/src/kit' }, '/out/env')
  for (const name of ['NODE_TEST_CONTEXT', 'PYTHONPATH', 'OS_OPTICS_KIT_PYTHONPATH', 'OS_OPTICS_WB_TARBALL', 'OSO_AGENT_REPO']) assert.ok(!(name in env), name)
  assert.equal(env.OS_OPTICS_KIT_BIN_DIR, join('/out/env', 'bin'))
  assert.equal(env.OS_OPTICS_KIT_SOURCE, join('/src/kit', 'tools', 'os_optics_kit'))
  assert.ok(env.PATH.startsWith(join('/out/env', 'bin')))
  assert.equal(env.KEEP, '1')
})
