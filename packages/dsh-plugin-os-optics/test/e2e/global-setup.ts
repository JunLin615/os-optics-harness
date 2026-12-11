import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const PKG_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '../..')

/**
 * Build and pack the plugin once; the tarball path reaches the workers
 * through the environment. `OS_OPTICS_WB_TARBALL` set by the caller wins.
 */
export default function globalSetup(): void {
  const given = process.env.OS_OPTICS_WB_TARBALL
  if (given !== undefined && given !== '') {
    if (!existsSync(given)) throw new Error(`OS_OPTICS_WB_TARBALL does not exist: ${given}`)
    return
  }
  execFileSync(process.execPath, ['scripts/build.mjs'], { cwd: PKG_DIR, stdio: 'inherit' })
  const out = execFileSync(process.execPath, ['scripts/pack.mjs'], { cwd: PKG_DIR, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] })
  const tarball = out.trim().split('\n').at(-1) ?? ''
  if (!existsSync(tarball)) throw new Error(`pack did not produce a tarball: ${out}`)
  process.env.OS_OPTICS_WB_TARBALL = tarball
}
