/** Shared test helpers: temporary directories, the optional applied upstream tree and files the series creates. */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readDesktopFile, readSeries } from '../scripts/lib/apply.mjs'
import { desktopDirectory, patchesDirectory } from '../scripts/lib/paths.mjs'

/** @returns a new temporary directory removed after the calling test. */
export function temporaryDirectory(t, prefix = 'oso-desktop-test-') {
  const path = mkdtempSync(join(tmpdir(), prefix))
  t.after(() => rmSync(path, { recursive: true, force: true }))
  return path
}

/**
 * The applied upstream tree (desktop/scripts/apply-patches.mjs output; builder-config tests also need its
 * `pnpm install`). Absent locally, the tests that need it are skipped; CI sets OSO_DESKTOP_REQUIRE_TREE=1 so a
 * missing tree fails instead.
 */
export const appliedTree = process.env.OSO_DESKTOP_TREE
export const treeSkip = appliedTree === undefined
  ? (process.env.OSO_DESKTOP_REQUIRE_TREE === '1' ? false : 'OSO_DESKTOP_TREE is not set (an applied export of the pinned tag)')
  : false
export function requireTree() {
  if (appliedTree === undefined) throw new Error('OSO_DESKTOP_TREE is required (OSO_DESKTOP_REQUIRE_TREE=1)')
  return appliedTree
}

/**
 * The contents of a file the patch series creates (`new file mode` in one patch), read from the patches themselves,
 * so tests of a new module run without the applied tree. Refuses a file a later patch modifies: such a test needs
 * the applied tree (OSO_DESKTOP_TREE).
 * @param {string} path - Repository path, for example `apps/desktop/src/oso-supervisor.ts`.
 * @returns {string} File text.
 */
export function seriesNewFile(path) {
  let text
  for (const name of readSeries(desktopDirectory())) {
    const patch = readDesktopFile(join(patchesDirectory(), name)).toString('utf8')
    for (const section of patch.split(/^(?=diff --git )/m)) {
      const header = /^diff --git a\/(\S+) b\/(\S+)\n/.exec(section)
      if (header === null || header[2] !== path) continue
      if (text !== undefined || !/^new file mode /m.test(section)) {
        throw new Error(`${path} is changed by ${name} after it was created; test it in the applied tree`)
      }
      const body = section.slice(section.search(/^@@ /m))
      const lines = []
      for (const line of body.split('\n').slice(1)) {
        if (line.startsWith('+')) lines.push(line.slice(1))
        else if (line.startsWith('\\')) lines.push(undefined)
        else if (line.startsWith('@@ ') || line === '' || line.startsWith('-- ')) continue
        else break
      }
      const noNewline = lines.at(-1) === undefined
      text = lines.filter(line => line !== undefined).join('\n') + (noNewline ? '' : '\n')
    }
  }
  if (text === undefined) throw new Error(`no patch in the series creates ${path}`)
  return text
}
