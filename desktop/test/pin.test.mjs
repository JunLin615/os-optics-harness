import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { desktopDirectory, harnessRoot, readPin } from '../scripts/lib/paths.mjs'
import { checkPinRecord, checkPinTree, readRuntimePin, RUNTIME_PACKAGE, tagForRuntime, treeElectronVersion, treePnpmVersion } from '../scripts/lib/pin.mjs'
import { appliedTree, temporaryDirectory, treeSkip } from './support.mjs'

const pin = readPin()
const runtime = readRuntimePin()

/** A different, valid runtime version derived from the current pin. */
function otherVersion(version) {
  const [major, minor, patch] = version.split(/[.-]/)
  return `${major}.${minor}.${Number(patch) + 1}`
}

test('the desktop tag follows the single runtime pin in dsh/package.json', () => {
  assert.equal(pin.tag, tagForRuntime(runtime))
  assert.deepEqual(checkPinRecord(pin, runtime), [])
})

test('a runtime pin the desktop tag does not match is reported', () => {
  const moved = otherVersion(runtime)
  const problems = checkPinRecord(pin, moved)
  assert.equal(problems.length, 1)
  assert.match(problems[0], new RegExp(tagForRuntime(moved).replaceAll('.', '\\.')))
})

test('check-pin.mjs exits 1 when dsh/package.json moves without the desktop pin', (t) => {
  const root = temporaryDirectory(t)
  cpSync(join(desktopDirectory(), 'scripts'), join(root, 'desktop', 'scripts'), { recursive: true })
  cpSync(join(desktopDirectory(), 'upstream.json'), join(root, 'desktop', 'upstream.json'))
  const manifest = JSON.parse(readFileSync(join(harnessRoot(), 'dsh', 'package.json'), 'utf8'))
  mkdirSync(join(root, 'dsh'))
  const write = version => writeFileSync(join(root, 'dsh', 'package.json'),
    JSON.stringify({ ...manifest, dependencies: { ...manifest.dependencies, [RUNTIME_PACKAGE]: version } }))
  const check = () => spawnSync(process.execPath, [join(root, 'desktop', 'scripts', 'check-pin.mjs')], { encoding: 'utf8' })

  write(runtime)
  const consistent = check()
  assert.equal(consistent.status, 0, consistent.stderr)

  write(otherVersion(runtime))
  const moved = check()
  assert.equal(moved.status, 1)
  assert.match(moved.stderr, /does not match dsh\/package\.json/)
})

test('the tree checks read packageManager and the apps/desktop Electron resolution', (t) => {
  const tree = temporaryDirectory(t)
  const lock = electron => `lockfileVersion: '9.0'\n\nimporters:\n\n  .:\n    devDependencies:\n      typescript:\n        specifier: ^6\n        version: 6.0.3\n\n`
    + `  apps/desktop:\n    devDependencies:\n      electron:\n        specifier: ^${electron}\n        version: ${electron}(supports-color@9.4.0)\n\n  apps/web:\n    dependencies:\n      electron:\n        specifier: ^1.0.0\n        version: 1.0.0\n`
  writeFileSync(join(tree, 'package.json'), JSON.stringify({ packageManager: `pnpm@${pin.pnpm}+sha512.abc` }))
  writeFileSync(join(tree, 'pnpm-lock.yaml'), lock(pin.electron))
  assert.equal(treePnpmVersion(tree), pin.pnpm)
  assert.equal(treeElectronVersion(tree), pin.electron)
  assert.deepEqual(checkPinTree(pin, tree), [])

  writeFileSync(join(tree, 'package.json'), JSON.stringify({ packageManager: `pnpm@${otherVersion(pin.pnpm)}` }))
  writeFileSync(join(tree, 'pnpm-lock.yaml'), lock(otherVersion(pin.electron)))
  assert.equal(checkPinTree(pin, tree).length, 2)
})

test('the pinned tag export matches the pnpm and Electron pins', { skip: treeSkip }, () => {
  assert.deepEqual(checkPinTree(pin, appliedTree), [])
})
