#!/usr/bin/env node
// Move every hand-maintained runtime pin of this repository to one DeepSeek Harness version, so a bump starts from a
// consistent tree. It edits files only; installing, regenerating and testing are the next steps it prints (or what
// scripts/rehearse-runtime-pin.mjs runs in a scratch copy).
//
//   node scripts/set-runtime-pin.mjs <version> [--root <dir>] [--node <range>] [--plugin-version <version>]
//                                    [--desktop-upstream <clone or URL>] [--no-desktop]
//
// - dsh/package.json: the `@deepseek-ai/dsh` dependency (the single source) and engines.node
// - the workbench plugin: every @deepseek-ai/dsh* devDependency, engines.dsh, engines.node, and, when engines.dsh
//   changes, the plugin version (next minor unless --plugin-version) with a new runtime-history.json row
// - dsh/composition: the "# Pinned runtime:" headers of the hand-written overlays and launcher-environment.json
//   `runtime` (the generated layers get theirs from `npm run generate`)
// - desktop/upstream.json (when the checkout has the desktop shell): `tag` dsh-v<version>, `commit` the commit that tag
//   names in the upstream repository, `pnpm` the tag's own packageManager and `electron` the version its lockfile
//   resolves for apps/desktop, read with the parsers desktop/scripts/check-pin.mjs uses (that script stays the guard).
//   The repository is upstream.json `repository` unless --desktop-upstream names a clone or URL; --no-desktop leaves
//   the record alone (check-pin then fails until it is re-pinned). The desktop patch series still has to be rebased
//   onto the new tag by hand (desktop/README.md, "Re-pinning and rebasing the series").
// engines.node is the runtime's own engines.node (`npm view`), unless --node gives one. Everything that needs the
// network (npm view, the upstream tag) is resolved before any file is written, and only files whose content changes
// are rewritten and listed.
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DSH_DIR, HISTORY_FILE, PLUGIN_DIR, RUNTIME, isExact, parseVersion } from './check-runtime-pins.mjs'
import { tagForRuntime, treeElectronVersion, treePnpmVersion } from '../desktop/scripts/lib/pin.mjs'

const RUNTIME_PACKAGES = /^@deepseek-ai\/dsh(?:-|$)/
export const DESKTOP_PIN_FILE = 'desktop/upstream.json'

function readJson(file) {
  return JSON.parse(readFileSync(file, 'utf8'))
}

/** Write text only when it differs; @returns whether the file changed. */
function writeText(file, text) {
  if (existsSync(file) && readFileSync(file, 'utf8') === text) return false
  writeFileSync(file, text)
  return true
}

/** Rewrite a JSON file keeping two-space indentation and a final newline (npm's own format). */
function writeJson(file, value) {
  return writeText(file, `${JSON.stringify(value, null, 2)}\n`)
}

function git(args, options = {}) {
  const run = spawnSync('git', args, { encoding: 'utf8', maxBuffer: 1 << 28, ...options })
  if (run.error !== undefined) throw run.error
  if (run.status !== 0) throw new Error(`git ${args.join(' ')} failed (${run.status}): ${String(run.stderr).trim()}`)
  return run.stdout
}

/** A fetchable URL for a local clone path, or a URL unchanged (a shallow fetch needs file:// for a local path). */
function gitSource(source) {
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(source)) return source
  const path = resolve(source)
  if (!existsSync(path)) throw new Error(`desktop upstream ${source} does not exist`)
  return `file://${path}`
}

/**
 * The desktop upstream record for one runtime version: the tag dsh-v<version>, the commit it names in the upstream
 * repository, and the pnpm and Electron versions read from that commit (only the two files they come from are read).
 * @param pin - the current desktop/upstream.json; its other fields are kept.
 * @param source - local clone or URL; defaults to pin.repository.
 */
export function resolveDesktopPin(pin, version, source = pin.repository) {
  const tag = tagForRuntime(version)
  const scratch = mkdtempSync(join(tmpdir(), 'oso-repin-desktop-'))
  try {
    const gitDir = join(scratch, 'git')
    git(['init', '-q', '--bare', gitDir])
    try {
      git(['--git-dir', gitDir, 'fetch', '-q', '--depth', '1', '--no-tags', gitSource(source), `+refs/tags/${tag}:refs/tags/${tag}`])
    } catch (error) {
      throw new Error(`could not fetch tag ${tag} from ${source} (no such tag yet, or the repository is unreachable); nothing was`
        + ` changed. Wait for the tag, name a clone with --desktop-upstream, or pass --no-desktop and re-pin the desktop later.\n${error.message}`)
    }
    const commit = git(['--git-dir', gitDir, 'rev-parse', `refs/tags/${tag}^{commit}`]).trim()
    const files = join(scratch, 'tree')
    mkdirSync(files)
    for (const file of ['package.json', 'pnpm-lock.yaml']) {
      const text = git(['--git-dir', gitDir, 'show', `${commit}:${file}`])
      writeText(join(files, file), text)
    }
    return { ...pin, tag, commit, pnpm: treePnpmVersion(files), electron: treeElectronVersion(files) }
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

function nextMinor(version) {
  const v = parseVersion(version)
  if (v === undefined) throw new Error(`plugin version ${JSON.stringify(version)} is not a version; pass --plugin-version`)
  return `${v.major}.${v.minor + 1}.0`
}

function overlays(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const file = join(dir, name)
    if (statSync(file).isDirectory()) overlays(file, out)
    else if (name.endsWith('.patch.yml')) out.push(file)
  }
  return out
}

/**
 * Set the runtime pin across the repository.
 * @param options.node - the runtime's engines.node range.
 * @param options.pluginVersion - the plugin version to use when engines.dsh moves (default: next minor).
 * @param options.desktop - false to leave desktop/upstream.json alone; else `{ source }` (clone or URL, default the
 *   record's repository) or `{ resolve(pin, version) }` returning the new record (tests).
 * @returns the list of changed files (relative) and what was decided.
 */
export function setRuntimePin(root, version, { node, pluginVersion, desktop = {} } = {}) {
  if (!isExact(version)) throw new Error(`${JSON.stringify(version)} is not one exact version`)
  if (node === undefined) throw new Error('the runtime engines.node range is required')
  const changed = []
  const decided = []
  const note = (file, didChange) => { if (didChange) changed.push(relative(root, file)) }

  // Resolve the desktop record first: it needs the upstream repository, and a missing tag must stop the re-pin before
  // any file is written.
  const desktopFile = join(root, DESKTOP_PIN_FILE)
  let desktopPin
  if (desktop !== false && existsSync(desktopFile)) {
    const current = readJson(desktopFile)
    desktopPin = desktop.resolve !== undefined ? desktop.resolve(current, version) : resolveDesktopPin(current, version, desktop.source ?? current.repository)
    decided.push(desktopPin.tag === current.tag && desktopPin.commit === current.commit
      ? `desktop keeps ${current.tag} (${current.commit})`
      : `desktop ${current.tag} -> ${desktopPin.tag} (${desktopPin.commit}); rebase desktop/patches onto it`)
  } else if (existsSync(desktopFile)) {
    decided.push(`desktop left at ${readJson(desktopFile).tag} (--no-desktop); desktop/scripts/check-pin.mjs fails until it is re-pinned`)
  }

  const dshFile = join(root, DSH_DIR, 'package.json')
  const dsh = readJson(dshFile)
  dsh.dependencies[RUNTIME] = version
  dsh.engines = { ...dsh.engines, node }
  note(dshFile, writeJson(dshFile, dsh))

  const pluginFile = join(root, PLUGIN_DIR, 'package.json')
  const plugin = readJson(pluginFile)
  const previous = plugin.engines?.dsh
  for (const name of Object.keys(plugin.devDependencies ?? {})) if (RUNTIME_PACKAGES.test(name)) plugin.devDependencies[name] = version
  plugin.engines = { ...plugin.engines, dsh: version, node }
  let pluginDecision = `plugin ${plugin.version} keeps engines.dsh ${version}`
  if (previous !== version) {
    const next = pluginVersion ?? nextMinor(plugin.version)
    const historyFile = join(root, HISTORY_FILE)
    const history = readJson(historyFile)
    if (history.versions[next] !== undefined && history.versions[next] !== version) {
      throw new Error(`${HISTORY_FILE} already records plugin ${next} for runtime ${history.versions[next]}; pick another --plugin-version`)
    }
    history.versions[next] = version
    note(historyFile, writeJson(historyFile, history))
    pluginDecision = `plugin ${plugin.version} -> ${next} (engines.dsh ${previous} -> ${version})`
    plugin.version = next
  }
  decided.unshift(pluginDecision)
  note(pluginFile, writeJson(pluginFile, plugin))

  const composition = join(root, DSH_DIR, 'composition')
  for (const file of overlays(composition)) {
    const text = readFileSync(file, 'utf8')
    // Generated layers carry the web-app version too; `npm run generate` rewrites them from the installed runtime.
    if (/^# GENERATED by /m.test(text)) continue
    note(file, writeText(file, text.replace(/^(# Pinned runtime: @deepseek-ai\/dsh )\S+/m, `$1${version}`)))
  }
  const launcherFile = join(composition, 'launcher-environment.json')
  const launcher = readJson(launcherFile)
  launcher.runtime = `${RUNTIME}@${version}`
  note(launcherFile, writeJson(launcherFile, launcher))

  if (desktopPin !== undefined) note(desktopFile, writeJson(desktopFile, desktopPin))
  return { changed, decided: decided.join('; ') }
}

/** The runtime's engines.node from the registry (`npm view`). */
export function registryNodeRange(version) {
  const out = execFileSync('npm', ['view', `${RUNTIME}@${version}`, 'engines.node', '--json'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim()
  const value = out === '' ? undefined : JSON.parse(out)
  if (typeof value !== 'string') throw new Error(`npm view ${RUNTIME}@${version} engines.node returned ${out || 'nothing'}; pass --node`)
  return value
}

function main(argv) {
  const options = { root: resolve(fileURLToPath(new URL('..', import.meta.url))) }
  const positional = []
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--root') options.root = resolve(argv[++i])
    else if (arg === '--node') options.node = argv[++i]
    else if (arg === '--plugin-version') options.pluginVersion = argv[++i]
    else if (arg === '--desktop-upstream') options.desktopUpstream = argv[++i]
    else if (arg === '--no-desktop') options.noDesktop = true
    else if (arg.startsWith('--')) throw new Error(`unknown argument ${arg}`)
    else positional.push(arg)
  }
  if (positional.length !== 1) {
    throw new Error('usage: node scripts/set-runtime-pin.mjs <version> [--root <dir>] [--node <range>] [--plugin-version <version>]'
      + ' [--desktop-upstream <clone or URL>] [--no-desktop]')
  }
  if (options.noDesktop && options.desktopUpstream !== undefined) throw new Error('--no-desktop and --desktop-upstream exclude each other')
  const [version] = positional
  const node = options.node ?? registryNodeRange(version)
  const desktop = options.noDesktop ? false : { source: options.desktopUpstream }
  const { changed, decided } = setRuntimePin(options.root, version, { node, pluginVersion: options.pluginVersion, desktop })
  console.log(`${RUNTIME} ${version} (engines.node ${node}); ${decided}`)
  console.log(changed.length === 0 ? '  no file changed' : changed.map((file) => `  edited ${file}`).join('\n'))
  console.log(`Next:
  (cd ${DSH_DIR} && npm install --ignore-scripts && npm run generate)
  (cd ${PLUGIN_DIR} && npm install)
  node scripts/check-runtime-pins.mjs --require-installed dsh --require-installed plugin
  node desktop/scripts/check-pin.mjs, then rebase the desktop series if its tag moved (desktop/README.md)
  then the suites (dsh/README.md "Changing the pinned runtime"), or rehearse all of it first:
  node scripts/rehearse-runtime-pin.mjs ${version}`)
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main(process.argv.slice(2))
  } catch (error) {
    console.error(`set-runtime-pin: ${error?.message ?? error}`)
    process.exitCode = 2
  }
}
