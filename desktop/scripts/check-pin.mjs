#!/usr/bin/env node
/**
 * Check desktop/upstream.json against the harness runtime pin, and optionally against an exported upstream tree.
 *
 *   node desktop/scripts/check-pin.mjs [--tree <export of the pinned tag>]
 *
 * Exits 1 with every problem listed when the desktop tag is not dsh-v<dsh/package.json @deepseek-ai/dsh>, or when
 * the tree's packageManager pnpm or lockfile Electron differ from the pin.
 */
import { parseArgs } from 'node:util'
import { checkPinRecord, checkPinTree, readRuntimePin } from './lib/pin.mjs'
import { readPin } from './lib/paths.mjs'

const { values } = parseArgs({ options: { tree: { type: 'string' } } })
const pin = readPin()
const problems = [...checkPinRecord(pin, readRuntimePin()), ...(values.tree === undefined ? [] : checkPinTree(pin, values.tree))]
if (problems.length > 0) {
  for (const problem of problems) console.error(`desktop pin: ${problem}`)
  process.exit(1)
}
console.log(`desktop pin: ${pin.tag} (${pin.commit}) pnpm ${pin.pnpm} electron ${pin.electron} is consistent`)
