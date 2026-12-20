// The packed plugin the integration tests install. `node --test` runs the test files in parallel, and each one used to
// build (which empties lib/) and pack on its own, so one file could pack while another had just emptied lib/ ("tarball
// … lacks lib/client.js"). Here the build and the pack run one at a time under a lock folder, and each test process
// gets its own copy of the tarball, so a later pack never rewrites a file another process is installing.
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const PKG_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')

const LOCK = join(PKG_DIR, 'dist', '.pack.lock')
const STALE_MS = 10 * 60_000 // a lock older than this was left by a process that died
const WAIT_MS = 15 * 60_000

function sleep(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

function lock(): void {
  mkdirSync(join(PKG_DIR, 'dist'), { recursive: true })
  const until = Date.now() + WAIT_MS
  for (;;) {
    try {
      mkdirSync(LOCK)
      return
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
      try {
        if (Date.now() - statSync(LOCK).mtimeMs > STALE_MS) rmSync(LOCK, { recursive: true, force: true })
      } catch { /* taken away meanwhile */ }
      if (Date.now() > until) throw new Error(`the plugin pack lock ${LOCK} was held for ${WAIT_MS / 60_000} minutes`)
      sleep(200)
    }
  }
}

/** The plugin tarball: `OS_OPTICS_WB_TARBALL` when given, else a fresh build and pack of this checkout. */
export function pluginTarball(): string {
  const given = process.env.OS_OPTICS_WB_TARBALL
  if (given !== undefined && given !== '') return given
  lock()
  let copy = ''
  try {
    execFileSync(process.execPath, ['scripts/build.mjs'], { cwd: PKG_DIR, stdio: ['ignore', 'ignore', 'inherit'] })
    const out = execFileSync(process.execPath, ['scripts/pack.mjs'], { cwd: PKG_DIR, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] })
    const path = out.trim().split('\n').at(-1) ?? ''
    if (!existsSync(path)) throw new Error(`pack did not produce a tarball: ${out}`)
    const folder = mkdtempSync(join(tmpdir(), 'oso-plugin-'))
    process.on('exit', () => rmSync(folder, { recursive: true, force: true }))
    copy = join(folder, basename(path))
    copyFileSync(path, copy)
  } finally {
    rmSync(LOCK, { recursive: true, force: true })
  }
  process.env.OS_OPTICS_WB_TARBALL = copy
  return copy
}
