// A build never leaves lib/ without one of its files: another test file, or a running `os-optics-headless`, may be
// reading it (headless.test.ts failed that way while a parallel file's build had emptied the folder).
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..')
const LIB = join(ROOT, 'lib')
const BUILD = ['scripts/build.mjs']

test('a rebuild keeps every file of lib/ readable and whole', { timeout: 120_000 }, async () => {
  execFileSync(process.execPath, BUILD, { cwd: ROOT, stdio: 'pipe' })
  const before = new Map(readdirSync(LIB).map(name => [name, readFileSync(join(LIB, name), 'utf8')]))
  assert.ok(before.has('index.js') && before.has('os-optics-headless.patch.yml'))

  const child = spawn(process.execPath, BUILD, { cwd: ROOT, stdio: 'ignore' })
  const exit = new Promise<number | null>(resolve => child.once('close', resolve))
  let running = true
  void exit.then(() => { running = false })
  let reads = 0
  while (running) {
    for (const [name, content] of before) assert.ok(readFileSync(join(LIB, name), 'utf8') === content, `${name} changed while it was built`)
    reads++
    await new Promise(resolve => setImmediate(resolve))
  }
  assert.equal(await exit, 0)
  assert.ok(reads > 10, `${reads} passes over lib/ during the build`)
  assert.deepEqual(readdirSync(LIB).sort(), [...before.keys()].sort())
})
