/** Shared test helpers: temporary directories and the optional applied upstream tree. */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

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
