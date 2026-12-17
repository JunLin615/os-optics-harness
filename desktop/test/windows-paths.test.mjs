/**
 * The Windows path budget of the installed app (lib/windows-paths.mjs). Expected values are derived from
 * desktop/product.json and the launcher's rule (folder length <= WINDOWS_MAX_PATH - 1 - deepest relative path).
 */
import assert from 'node:assert/strict'
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { readProduct } from '../scripts/lib/paths.mjs'
import {
  deepestRelativePath, PROFILE, WINDOWS_MAX_PATH, windowsBudgetProblem, windowsInstallDirectoryName, windowsInstallRoot,
  windowsPathBudget, windowsPayloadRoot,
} from '../scripts/lib/windows-paths.mjs'
import { temporaryDirectory } from './support.mjs'

const product = readProduct()
const fixed = windowsPayloadRoot(product, '').length
const deep = length => ({ length, path: `${'d/'.repeat(Math.floor((length - 1) / 2))}${'f'.repeat(length - 2 * Math.floor((length - 1) / 2))}` })

test('the installed payload folder is the per-user NSIS folder plus resources\\<payloadResource>', () => {
  const profile = 'x'.repeat(product.windowsProfileNameBudget)
  assert.equal(windowsInstallRoot(product, profile), `C:\\Users\\${profile}\\AppData\\Local\\Programs\\${product.productName}`)
  assert.equal(windowsPayloadRoot(product, profile), `${windowsInstallRoot(product, profile)}\\resources\\${product.payloadResource}`)
  assert.equal(windowsPayloadRoot(product, profile).length, fixed + profile.length)
  assert.ok(windowsPayloadRoot(product).includes(PROFILE))
  // electron-builder falls back to the package name for a product name that is not plain ASCII.
  assert.equal(windowsInstallDirectoryName({ ...product, productName: 'OS 光学' }), product.packageName)
})

test('a payload exactly as deep as the required profile name allows fits; one character deeper does not', () => {
  const required = product.windowsProfileNameBudget
  const edge = WINDOWS_MAX_PATH - 1 - fixed - required
  const fits = windowsPathBudget(product, { payload: deep(edge) })
  assert.equal(fits.max_profile_name, required)
  assert.equal(fits.fits, true)
  assert.equal(windowsBudgetProblem(fits), undefined)
  // The launcher's rule at the required name length: the payload folder is exactly at its limit.
  assert.equal(windowsPayloadRoot(product, 'x'.repeat(required)).length, fits.payload_root_limit)

  const over = windowsPathBudget(product, { payload: deep(edge + 1) })
  assert.equal(over.max_profile_name, required - 1)
  assert.equal(over.fits, false)
  assert.equal(over.binding, 'payload')
  const problem = windowsBudgetProblem(over)
  assert.match(problem, new RegExp(`at most ${required - 1} characters`))
  assert.ok(problem.includes(over.payload_deepest_path.replaceAll('/', '\\')))
})

test('observed on OSO 1.0.0 win-x64: the 178-character payload path leaves the launcher a 20-character profile name', () => {
  // OSO-1.0.0-win-x64.zip: deepest path app/node_modules/@deepseek-ai/dsh-experimental-inspector/... (178 characters).
  const budget = windowsPathBudget(product, { payload: deep(178) })
  assert.equal(budget.max_profile_name, WINDOWS_MAX_PATH - 1 - 178 - fixed)
  assert.equal(budget.fits, budget.max_profile_name >= product.windowsProfileNameBudget)
  if (product.payloadResource === 'payload' && product.productName === 'OS Optics') assert.equal(budget.max_profile_name, 20)
})

test('the unpacked app binds the budget when it is deeper than the payload', () => {
  const required = product.windowsProfileNameBudget
  const installFixed = windowsInstallRoot(product, '').length
  const budget = windowsPathBudget(product, { payload: deep(10), app: deep(WINDOWS_MAX_PATH - 1 - installFixed - required + 1) })
  assert.equal(budget.binding, 'app')
  assert.equal(budget.max_profile_name, required - 1)
  assert.match(windowsBudgetProblem(budget), /below the install folder/)
})

test('a longer resource folder or product name costs the profile name one character each', () => {
  const base = windowsPathBudget(product, { payload: deep(100) })
  const longer = windowsPathBudget({ ...product, payloadResource: `${product.payloadResource}x`, productName: `${product.productName}x` }, { payload: deep(100) })
  assert.equal(longer.max_profile_name, base.max_profile_name - 2)
  assert.throws(() => windowsPathBudget({ ...product, windowsProfileNameBudget: 0 }, { payload: deep(1) }), /windowsProfileNameBudget/)
})

test('the deepest path is measured over files and links, without following linked folders', (t) => {
  const root = temporaryDirectory(t)
  mkdirSync(join(root, 'a', 'bb', 'ccc'), { recursive: true })
  writeFileSync(join(root, 'a', 'bb', 'ccc', 'file.txt'), '')
  writeFileSync(join(root, 'top'), '')
  symlinkSync(join(root, 'a'), join(root, 'linked-folder-with-a-long-name'))
  const deepest = deepestRelativePath(root)
  assert.equal(deepest.path, 'linked-folder-with-a-long-name')
  assert.equal(deepest.length, 'linked-folder-with-a-long-name'.length)
  assert.equal(deepest.files, 3)
})
