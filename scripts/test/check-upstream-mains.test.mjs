import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { cleanCommit, kitEnvironment, parse, Refused, unexpectedBrowserSkips, unexpectedSkips } from '../check-upstream-mains.mjs'

test('the three source checkouts are required, and an unknown or valueless argument is refused', () => {
  assert.throws(() => parse(['--engine', 'e', '--kit', 'k']), /missing --lens/)
  assert.throws(() => parse(['--engine', 'e', '--kit', '--lens', 'l']), /--kit needs a value/)
  assert.throws(() => parse(['--version', '0.18.0']), Refused)
  const options = parse(['--engine', 'e', '--kit', 'k', '--lens', 'l', '--e2e'])
  assert.deepEqual([options.engine, options.python, options.e2e, options.agent], [resolve('e'), 'python3', true, undefined])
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
