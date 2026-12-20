#!/usr/bin/env node
/**
 * Export the pinned upstream tag and apply the OS Optics desktop series to it.
 *
 *   node desktop/scripts/apply-patches.mjs --tree <new directory> [--upstream <local clone or git URL>]
 *
 * --upstream defaults to the repository named in desktop/upstream.json. The run fails, naming the patch, when any
 * hunk does not apply, when the tag no longer names the pinned commit, or when the pin disagrees with the tree.
 */
import { isAbsolute, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { applyDesktop } from './lib/apply.mjs'
import { desktopDirectory, harnessRoot } from './lib/paths.mjs'
import { checkPinTree, requireConsistentPin } from './lib/pin.mjs'
import { exportUpstream } from './lib/upstream.mjs'

const { values } = parseArgs({ options: { tree: { type: 'string' }, upstream: { type: 'string' } } })
if (values.tree === undefined) {
  console.error('usage: apply-patches.mjs --tree <new directory> [--upstream <local clone or git URL>]')
  process.exit(2)
}
const tree = isAbsolute(values.tree) ? values.tree : resolve(values.tree)
try {
  const desktop = desktopDirectory()
  const pin = requireConsistentPin(desktop, harnessRoot(desktop))
  exportUpstream(pin, tree, values.upstream)
  const problems = checkPinTree(pin, tree)
  if (problems.length > 0) throw new Error(problems.join('\n'))
  const record = applyDesktop(tree, desktop, pin)
  console.log(`applied ${record.patches.length} patches and ${record.brand_files} brand files to ${pin.tag} in ${tree}`)
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error))
  process.exit(1)
}
