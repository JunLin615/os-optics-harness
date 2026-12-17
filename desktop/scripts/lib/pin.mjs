/**
 * The pinned upstream tag and its consistency with the harness runtime pin.
 *
 * desktop/upstream.json names the DeepSeek Harness tag the patch series applies to. The harness has one runtime pin,
 * the `@deepseek-ai/dsh` version in dsh/package.json; the desktop tag must be `dsh-v<that version>`, so moving the
 * runtime pin without re-pinning (and rebasing) the desktop series fails here instead of shipping a desktop app
 * that runs a different Harness than the web product.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { harnessRoot, readPin } from './paths.mjs'

export const RUNTIME_PACKAGE = '@deepseek-ai/dsh'

/** @returns the `@deepseek-ai/dsh` version pinned by dsh/package.json. */
export function readRuntimePin(root = harnessRoot()) {
  const manifest = JSON.parse(readFileSync(join(root, 'dsh', 'package.json'), 'utf8'))
  const version = manifest.dependencies?.[RUNTIME_PACKAGE]
  if (typeof version !== 'string' || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) {
    throw new Error(`dsh/package.json: ${RUNTIME_PACKAGE} must be an exact version, got ${JSON.stringify(version)}`)
  }
  return version
}

/** @returns the upstream tag that corresponds to one runtime version. */
export function tagForRuntime(version) {
  return `dsh-v${version}`
}

/**
 * Check the pin record itself against the runtime pin.
 * @returns a list of problems; empty when consistent.
 */
export function checkPinRecord(pin, runtimeVersion) {
  const problems = []
  if (pin.tag !== tagForRuntime(runtimeVersion)) {
    problems.push(`desktop/upstream.json tag ${pin.tag} does not match dsh/package.json ${RUNTIME_PACKAGE} ${runtimeVersion}`
      + ` (expected ${tagForRuntime(runtimeVersion)}); re-pin the desktop series (desktop/README.md, "Re-pinning")`)
  }
  if (!/^[0-9a-f]{40}$/.test(pin.commit ?? '')) problems.push('desktop/upstream.json commit must be a full 40-hex commit')
  if (!/^\d+\.\d+\.\d+$/.test(pin.pnpm ?? '')) problems.push('desktop/upstream.json pnpm must be an exact version')
  if (!/^\d+\.\d+\.\d+$/.test(pin.electron ?? '')) problems.push('desktop/upstream.json electron must be an exact version')
  return problems
}

/** @returns the pnpm version named by the export's root `packageManager`. */
export function treePnpmVersion(tree) {
  const value = JSON.parse(readFileSync(join(tree, 'package.json'), 'utf8')).packageManager
  const match = /^pnpm@(\d+\.\d+\.\d+)/.exec(value ?? '')
  if (match === null) throw new Error(`${tree}/package.json: packageManager is not pnpm@<version>`)
  return match[1]
}

/** @returns the Electron version the export's lockfile resolves for apps/desktop. */
export function treeElectronVersion(tree) {
  const lock = readFileSync(join(tree, 'pnpm-lock.yaml'), 'utf8')
  const importer = /\n {2}apps\/desktop:\n([\s\S]*?)(?:\n {2}\S|\n\S)/.exec(lock)?.[1]
  const version = importer === undefined ? undefined : /\n {6}electron:\n {8}specifier: [^\n]*\n {8}version: (\d+\.\d+\.\d+)/.exec(`\n${importer}`)?.[1]
  if (version === undefined) throw new Error(`${tree}/pnpm-lock.yaml: no electron resolution for apps/desktop`)
  return version
}

/**
 * Check the pin record against an exported upstream tree.
 * @returns a list of problems; empty when consistent.
 */
export function checkPinTree(pin, tree) {
  const problems = []
  const pnpm = treePnpmVersion(tree)
  if (pnpm !== pin.pnpm) problems.push(`desktop/upstream.json pnpm ${pin.pnpm} differs from ${pin.tag} packageManager pnpm@${pnpm}`)
  const electron = treeElectronVersion(tree)
  if (electron !== pin.electron) problems.push(`desktop/upstream.json electron ${pin.electron} differs from ${pin.tag} lockfile electron ${electron}`)
  return problems
}

/** @returns the pin, after failing loudly when it disagrees with the runtime pin. */
export function requireConsistentPin(desktop, root) {
  const pin = readPin(desktop)
  const problems = checkPinRecord(pin, readRuntimePin(root))
  if (problems.length > 0) throw new Error(problems.join('\n'))
  return pin
}
