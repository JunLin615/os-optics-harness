#!/usr/bin/env node
// What this checkout gives to a build that hosts the workbench: the Harness commit (and local edits), the plugin and
// the composition; and, apart from those first-party inputs, the external runtime they were written for. It changes no
// pin and no tracked file.
//
//   node scripts/host-inputs.mjs [--pack <dir>]
//
//   --pack   also build and pack the plugin (its build and pack:plugin scripts; run `npm ci` in
//            packages/dsh-plugin-os-optics first), and copy the tarball into <dir>
//
// Prints one JSON document on stdout. `commits` has the form of a sources file (scripts/source-set.mjs). Exit 0; 1: the
// plugin could not be packed; 2: refused (usage, no git checkout).
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { desktopFileDigest, readSeries } from '../desktop/scripts/lib/apply.mjs'
import { DSH_DIR, PLUGIN_DIR, RUNTIME } from './check-runtime-pins.mjs'
import { describeCheckout, Refused, sha256 } from './source-set.mjs'

const COMPONENT = 'os-optics-harness'
const readJson = file => JSON.parse(readFileSync(file, 'utf8'))

/** The runtime this checkout is pinned to, the Node it admits, and the patches of the desktop app built from it. */
export function externalRuntime(root) {
  const manifest = readJson(join(root, DSH_DIR, 'package.json'))
  const { note: _, schema: __, schema_version: ___, ...upstream } = readJson(join(root, 'desktop', 'upstream.json'))
  return {
    package: RUNTIME, version: manifest.dependencies[RUNTIME],
    integrity: readJson(join(root, DSH_DIR, 'package-lock.json')).packages[`node_modules/${RUNTIME}`].integrity,
    node: { engines: manifest.engines.node, used: process.versions.node },
    desktop: { ...upstream, patches: readSeries(join(root, 'desktop')).map(name => ({ name, sha256: desktopFileDigest(join(root, 'desktop', 'patches', name)) })) },
  }
}

/** Build and pack the plugin with its own scripts; their output goes to stderr. Returns the tarball's copy in `folder`. */
function pack(plugin, folder) {
  if (!existsSync(join(plugin, 'node_modules'))) throw new Refused(`run npm ci in ${PLUGIN_DIR} first`)
  let output = ''
  for (const script of ['build', 'pack:plugin']) {
    const done = spawnSync('npm', ['run', script], { cwd: plugin, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], shell: process.platform === 'win32' })
    process.stderr.write(done.stdout ?? '')
    if (done.status !== 0) throw new Error(`npm run ${script} failed`)
    output = done.stdout
  }
  const packed = output.trim().split('\n').at(-1).trim()
  mkdirSync(folder, { recursive: true })
  const copy = join(folder, basename(packed))
  copyFileSync(packed, copy)
  return copy
}

export function hostInputs(root, { packTo } = {}) {
  const checkout = describeCheckout(COMPONENT, root)
  const directory = join(root, PLUGIN_DIR)
  const { name, version, engines } = readJson(join(directory, 'package.json'))
  const plugin = { name, version, engines, path: directory }
  if (packTo !== undefined) {
    const tarball = pack(directory, packTo)
    if (describeCheckout(COMPONENT, root).tree !== checkout.tree) throw new Error('the checkout changed while the plugin was packed')
    Object.assign(plugin, { tarball, sha256: sha256(tarball) })
  }
  return {
    commits: { [COMPONENT]: checkout }, plugin,
    composition: { path: join(root, DSH_DIR, 'composition') },
    runtime: externalRuntime(root),
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const args = process.argv.slice(2)
    if (args.length > 0 && (args.length !== 2 || args[0] !== '--pack' || args[1].startsWith('--'))) throw new Refused('usage: host-inputs.mjs [--pack <dir>]')
    const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
    console.log(JSON.stringify(hostInputs(root, args.length > 0 ? { packTo: resolve(args[1]) } : {}), null, 2))
  } catch (error) {
    console.error(`host-inputs: ${error.message}`)
    process.exitCode = error instanceof Refused ? 2 : 1
  }
}
