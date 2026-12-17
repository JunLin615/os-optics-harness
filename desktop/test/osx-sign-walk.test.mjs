/**
 * The macOS signing walk (series patch 14): electron-builder signs the app through @electron/osx-sign, whose walkAsync
 * reads the head of every file in the app. Upstream it did so for every child of a folder at once, and the mac-arm64
 * build with the payload inside the app failed with EMFILE. Needs OSO_DESKTOP_TREE after `pnpm install`: the test runs
 * the @electron/osx-sign the tree's electron-builder loads, in a Node process whose open-file limit (soft and hard,
 * so Node cannot raise it at startup) is far below the number of files in one folder.
 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import test from 'node:test'
import { appliedTree, temporaryDirectory, treeSkip } from './support.mjs'

const LIMIT = 128
const FILES_PER_FOLDER = 600

/** @returns the @electron/osx-sign entry electron-builder's app-builder-lib resolves in the applied tree. */
function osxSignEntry() {
  const desktop = createRequire(join(appliedTree, 'apps', 'desktop', 'package.json'))
  const builder = createRequire(desktop.resolve('electron-builder/package.json'))
  const lib = createRequire(builder.resolve('app-builder-lib/package.json'))
  return lib.resolve('@electron/osx-sign')
}

/** An app bundle with folders of many small text files, a few binaries and a leftover codesign temporary file. */
function appBundle(root) {
  const contents = join(root, 'OS Optics.app', 'Contents')
  const binaries = []
  const binary = Buffer.from([0xcf, 0xfa, 0xed, 0xfe, 0, 0, 0, 0, 0, 0, 0, 0])
  for (const folder of ['a', 'b', 'c']) {
    const directory = join(contents, 'Resources', 'payload', folder, 'locale')
    mkdirSync(directory, { recursive: true })
    for (let index = 0; index < FILES_PER_FOLDER; index += 1) writeFileSync(join(directory, `${index}.json`), '{"text": "x"}\n')
    writeFileSync(join(directory, 'native.node'), binary)
    binaries.push(join(directory, 'native.node'))
  }
  const framework = join(contents, 'Frameworks', 'Example.framework')
  mkdirSync(framework, { recursive: true })
  writeFileSync(join(framework, 'Example'), binary)
  binaries.push(join(framework, 'Example'), framework)
  writeFileSync(join(contents, 'Resources', 'leftover.cstemp'), binary)
  return { contents, expected: binaries.sort() }
}

const CHILD = `
const { readFileSync, existsSync, readdirSync, statSync } = require('node:fs')
const { open } = require('node:fs/promises')
const { join } = require('node:path')
const [entry, contents] = process.argv.slice(1)
const limits = existsSync('/proc/self/limits') ? /^Max open files\\s+(\\d+)/m.exec(readFileSync('/proc/self/limits', 'utf8'))[1] : null
const files = []
const list = dir => { for (const name of readdirSync(dir)) { const path = join(dir, name); statSync(path).isDirectory() ? list(path) : files.push(path) } }
;(async () => {
  list(contents)
  // Control: opening every file at once does exceed this process's limit.
  const opened = await Promise.allSettled(files.map(file => open(file, 'r')))
  const control = opened.filter(r => r.status === 'rejected').map(r => r.reason.code)[0] ?? null
  await Promise.all(opened.filter(r => r.status === 'fulfilled').map(r => r.value.close()))
  let walked = null, error = null
  try { walked = await require(entry).walkAsync(contents) } catch (e) { error = e.code ?? String(e) }
  process.stdout.write(JSON.stringify({ limits, control, walked, error, cstemp: existsSync(join(contents, 'Resources', 'leftover.cstemp')) }))
})()
`

test('the macOS signing walk reads a large app with a low open-file limit and finds the same binaries', { skip: treeSkip || (process.platform === 'win32' ? 'needs a POSIX /bin/sh' : false) }, (t) => {
  const { contents, expected } = appBundle(temporaryDirectory(t))
  const result = spawnSync('/bin/sh', ['-c', `ulimit -n ${LIMIT} && exec "$@"`, 'sh', process.execPath, '-e', CHILD, osxSignEntry(), contents],
    { encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
  const report = JSON.parse(result.stdout)
  if (report.limits !== null) assert.equal(report.limits, String(LIMIT), 'the child runs with the lowered limit')
  assert.equal(report.control, 'EMFILE', 'opening every file at once exceeds the limit, so the walk is really bounded')
  assert.equal(report.error, null, `walkAsync failed: ${report.error}`)
  assert.deepEqual([...report.walked].sort(), expected)
  assert.equal(report.cstemp, false, 'a leftover .cstemp file is still removed')
})
