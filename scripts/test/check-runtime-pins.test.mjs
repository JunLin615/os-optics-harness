// Unit tests of scripts/check-runtime-pins.mjs on generated fixture trees. The fixtures never use the real pinned
// version: a consistent tree at any version passes, and each single mismatch fails with the check that names it.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { dirname, join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import {
  APP_BOOT, DSH_DIR, HISTORY_FILE, PLUGIN_DIR, RUNTIME, baseReader, checkRuntimePins, floors, formatVersion, isExact,
  satisfies,
} from '../check-runtime-pins.mjs'
import { PEER, VERSION, spec, tree, write } from './fixture-tree.mjs'

const CHECKER = join(dirname(fileURLToPath(import.meta.url)), '..', 'check-runtime-pins.mjs')
const failures = (findings) => findings.filter((f) => !f.ok)
const failedIds = (findings) => [...new Set(failures(findings).map((f) => f.id))].sort()

function run(t, mutate = () => {}, options = {}) {
  const s = spec()
  mutate(s)
  return checkRuntimePins(tree(t, s), { requireInstalled: ['dsh', 'plugin'], ...options })
}

test('a consistent tree at any version passes, including an exactly pinned prerelease', (t) => {
  for (const version of [VERSION, '12.0.3', '0.0.1-alpha.7']) {
    const findings = checkRuntimePins(tree(t, spec(version)), { requireInstalled: ['dsh', 'plugin'] })
    assert.deepEqual(failures(findings), [], version)
    assert.ok(findings.length > 20, `${version}: ${findings.length} checks ran`)
  }
})

test('the CLI exits 0 on a consistent tree and 1 on a mismatch', (t) => {
  const ok = tree(t, spec())
  assert.equal(execFileSync(process.execPath, [CHECKER, '--root', ok, '--require-installed', 'dsh'], { encoding: 'utf8' }).includes('PASS:'), true)
  const s = spec()
  s.pluginPkg.engines.dsh = '9.9.9-rc.2'
  const bad = tree(t, s)
  assert.throws(() => execFileSync(process.execPath, [CHECKER, '--root', bad], { stdio: 'pipe' }), (error) => error.status === 1)
})

const MISMATCHES = {
  'source is a range': [(s) => { s.dshPkg.dependencies[RUNTIME] = `^${VERSION}` }, ['pin']],
  'plugin engines.dsh differs (manifest)': [(s) => { s.pluginPkg.engines.dsh = '9.9.9-rc.2' }, ['engines-dsh', 'plugin-version']],
  'plugin engines.dsh is a range': [(s) => { s.pluginPkg.engines.dsh = `>=${VERSION}`; s.history.versions['3.1.0'] = `>=${VERSION}` }, ['engines-dsh']],
  'a plugin client devDependency is left behind (manifest)': [(s) => { s.pluginPkg.devDependencies['@deepseek-ai/dsh-client-store'] = '9.9.9-rc.0' }, ['plugin-deps', 'plugin-lock']],
  'dsh lockfile resolves another version (lock version)': [(s) => { s.dshLock.packages[`node_modules/${RUNTIME}`].version = '9.9.9-rc.0' }, ['dsh-lock', 'lock-agree']],
  'plugin lockfile resolves another dsh-app-boot (lock version)': [(s) => { s.pluginLock.packages[`node_modules/${APP_BOOT}`].version = '9.9.9-rc.0' }, ['lock-agree', 'plugin-lock']],
  'lockfiles disagree on integrity': [(s) => { s.pluginLock.packages[`node_modules/${RUNTIME}`].integrity = 'sha512-other' }, ['lock-agree']],
  'installed runtime is not the locked tarball (integrity)': [(s) => { s.installedIntegrity = { dsh: { [RUNTIME]: 'sha512-other' } } }, ['installed']],
  'a shared @deepseek-ai package drifts between the lockfiles': [(s) => { s.pluginLock.packages['node_modules/@deepseek-ai/dsh-client-store'].integrity = 'sha512-other' }, ['lock-agree']],
  'installed dsh-app-boot differs (installed)': [(s) => { s.installed.dsh[APP_BOOT] = '9.9.9-rc.0' }, ['installed']],
  'installed runtime missing': [(s) => { delete s.installed.plugin }, ['installed']],
  'dsh engines.node floor below the runtime (node floor)': [(s) => { s.dshPkg.engines.node = '>=30.0.0' }, ['node-floor']],
  'plugin engines.node admits an unsupported major (node floor)': [(s) => { s.pluginPkg.engines.node = '^30.4.1 || >=31.0.0' }, ['node-floor']],
  'a workflow runs a Node below the runtime (node floor)': [(s) => { s.workflowNode = '30' }, ['node-floor']],
  'a devDependency outside a runtime peer range (peers)': [(s) => { s.pluginPkg.devDependencies[PEER] = '4.6.0' }, ['peers']],
  'engines.dsh moved without a history row (plugin version)': [(s) => { delete s.history }, ['plugin-version']],
  'composition header names another runtime': [(s) => { s.headers['optional/extra.patch.yml'] = '9.9.9-rc.0' }, ['composition']],
  'composition overlay without a header': [(s) => { s.headers['bare.patch.yml'] = null }, ['composition']],
  'launcher contract names another runtime': [(s) => { s.launcherRuntime = `${RUNTIME}@9.9.9-rc.0` }, ['composition']],
}

for (const [name, [mutate, ids]] of Object.entries(MISMATCHES)) {
  test(`fails: ${name}`, (t) => {
    const findings = run(t, mutate)
    assert.deepEqual(failedIds(findings), ids, JSON.stringify(failures(findings), null, 1))
  })
}

test('installed checks run only where a tree is installed, unless it is required', (t) => {
  const s = spec()
  delete s.installed.plugin
  const root = tree(t, s)
  assert.deepEqual(failures(checkRuntimePins(root, { requireInstalled: ['dsh'] })), [])
  assert.deepEqual(failedIds(checkRuntimePins(root, { requireInstalled: ['plugin'] })), ['installed'])
})

test('plugin version: against a base, engines.dsh may move only with a version bump, and history is append-only', (t) => {
  const baseSpec = spec('9.9.8')
  baseSpec.pluginPkg.version = '3.0.5'
  baseSpec.history = { versions: { '3.0.0': '1.0.0', '3.0.5': '9.9.8' } }
  const base = tree(t, baseSpec)
  const check = (mutate) => {
    const s = spec()
    s.history.versions['3.0.5'] = '9.9.8'
    mutate(s)
    return checkRuntimePins(tree(t, s), { requireInstalled: ['dsh', 'plugin'], base: baseReader({ baseDir: base }) })
  }
  // A real bump: new runtime, new plugin version, one appended row.
  assert.deepEqual(failures(check(() => {})), [])
  // The runtime moved but the plugin kept its version (the row rewritten to match): caught only against the base.
  const kept = check((s) => {
    s.pluginPkg.version = '3.0.5'
    s.history.versions = { '3.0.0': '1.0.0', '3.0.5': VERSION }
  })
  assert.deepEqual(failedIds(kept), ['plugin-version'])
  assert.equal(failures(kept).length, 2, 'a rewritten row and an unchanged version')
  // A released row is removed.
  assert.deepEqual(failedIds(check((s) => { delete s.history.versions['3.0.0'] })), ['plugin-version'])
  // No change of runtime: the same plugin version is fine.
  const same = spec('9.9.8')
  same.pluginPkg.version = '3.0.5'
  same.history = baseSpec.history
  assert.deepEqual(failures(checkRuntimePins(tree(t, same), { requireInstalled: ['dsh', 'plugin'], base: baseReader({ baseDir: base }) })), [])
  // A base without the history file (before it existed) only needs the version to move.
  const legacy = structuredClone(baseSpec)
  delete legacy.history
  const legacyBase = tree(t, legacy)
  const s = spec()
  assert.deepEqual(failures(checkRuntimePins(tree(t, s), { requireInstalled: ['dsh', 'plugin'], base: baseReader({ baseDir: legacyBase }) })), [])
})

test('plugin version: a git ref works as the base', (t) => {
  const root = tree(t, spec('9.9.8'))
  const git = (...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  git('init', '-q')
  git('-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', 'add', '-A')
  git('-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-q', '-m', 'base')
  // Move the runtime in the working tree without bumping the plugin version.
  const s = spec()
  s.history.versions['3.1.0'] = VERSION
  write(root, `${DSH_DIR}/package.json`, s.dshPkg)
  write(root, `${PLUGIN_DIR}/package.json`, s.pluginPkg)
  write(root, HISTORY_FILE, s.history)
  const findings = checkRuntimePins(root, { base: baseReader({ root, baseRef: 'HEAD' }) })
  assert.ok(failures(findings).some((f) => f.id === 'plugin-version' && /changes when engines.dsh changes/.test(f.check)))
  assert.ok(failures(checkRuntimePins(root, { base: baseReader({ root, baseRef: 'no-such-ref' }) })).some((f) => f.id === 'plugin-version'))
})

test('semver subset: exact versions, npm ranges, prerelease rule and floors', () => {
  assert.ok(isExact('1.2.3') && isExact('0.3.0-rc.2') && !isExact('^1.2.3') && !isExact('>=1') && !isExact('1.2'))
  for (const [version, range, expected] of [
    ['24.23.0', '^24.22.3 || >=26.13.1', true], ['24.9.0', '^24.22.3 || >=26.13.1', false], ['25.0.0', '^24.22.3 || >=26.13.1', false],
    ['26.13.1', '^24.22.3 || >=26.13.1', true], ['3.20.0', '~3.20.0', true], ['3.19.0', '~3.20.0', false], ['3.21.0', '~3.20.0', false],
    ['0.2.5', '^0.2.3', true], ['0.3.0', '^0.2.3', false], ['1.4.0', '1.x', true], ['2.0.0', '1.x', false], ['5.0.0', '*', true],
    ['1.2.3', '1.0.0 - 1.2.3', true], ['1.2.4', '1.0.0 - 1.2.3', false], ['1.3.0-rc.1', '>=1.2.0', false], ['1.3.0-rc.1', '>=1.3.0-rc.0', true],
  ]) assert.equal(satisfies(version, range), expected, `${version} in ${range}`)
  assert.equal(satisfies('1.3.0-rc.1', '>=1.2.0', { includePrerelease: true }), true)
  assert.deepEqual(floors('^24.22.3 || >=26.13.1').map(formatVersion), ['24.22.3', '26.13.1'])
  assert.deepEqual(floors('>=24.9.0').map(formatVersion), ['24.9.0'])
  assert.deepEqual(floors('24').map(formatVersion), ['24.0.0'])
  assert.deepEqual(floors('<30').map(formatVersion), ['0.0.0'])
})
