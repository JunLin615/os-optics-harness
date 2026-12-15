/** The build's own work folder: created inside the folder the caller names, and the only thing the build removes. */
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'

export const WORK_PREFIX = 'oso-desktop-build-'

/** @returns a new, empty folder `<parent>/oso-desktop-build-XXXXXX` (the parent is created when missing). */
export function createWorkDirectory(parent) {
  const base = resolve(parent)
  mkdirSync(base, { recursive: true })
  return mkdtempSync(join(base, WORK_PREFIX))
}

/**
 * Run `body` in a new work folder inside `parent`. After success the folder is removed unless `keep`; after a
 * failure it is kept for inspection. Nothing else in `parent` is touched.
 * @returns body's result.
 */
export async function withWorkDirectory(parent, keep, body) {
  const work = createWorkDirectory(parent)
  let succeeded = false
  try {
    const result = await body(work)
    succeeded = true
    return result
  } catch (error) {
    if (error instanceof Error) error.workDirectory = work
    throw error
  } finally {
    if (succeeded && !keep) rmSync(work, { recursive: true, force: true })
  }
}
