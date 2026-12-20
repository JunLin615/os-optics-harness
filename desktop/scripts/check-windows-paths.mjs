#!/usr/bin/env node
/**
 * Report the Windows path budget of an installed OS Optics desktop app, on any host.
 *
 *   node desktop/scripts/check-windows-paths.mjs --payload <win-x64 portable bundle dir> [--app <win-unpacked dir>]
 *
 * Prints the budget as JSON (lib/windows-paths.mjs) and exits 1 when the longest Windows profile folder name it
 * supports is below desktop/product.json windowsProfileNameBudget. build.mjs runs the same check on win-x64 builds,
 * before packaging (payload) and after it (the unpacked app).
 */
import { resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { readProduct } from './lib/paths.mjs'
import { deepestRelativePath, windowsBudgetProblem, windowsPathBudget } from './lib/windows-paths.mjs'

const { values } = parseArgs({ options: { payload: { type: 'string' }, app: { type: 'string' } } })
if (values.payload === undefined) {
  console.error('check-windows-paths: --payload <portable bundle dir> is required')
  process.exit(2)
}
const budget = windowsPathBudget(readProduct(), {
  payload: deepestRelativePath(resolve(values.payload)),
  ...(values.app === undefined ? {} : { app: deepestRelativePath(resolve(values.app)) }),
})
console.log(JSON.stringify(budget, null, 2))
const problem = windowsBudgetProblem(budget)
if (problem !== undefined) {
  console.error(`check-windows-paths: ${problem}`)
  process.exitCode = 1
}
