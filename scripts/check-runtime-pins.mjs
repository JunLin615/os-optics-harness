#!/usr/bin/env node
// Runtime pin cross-check for this repository: every place that names the DeepSeek Harness runtime agrees with
// the single source, the exact `@deepseek-ai/dsh` dependency in dsh/package.json. No dependencies (it runs before
// `npm ci` and from either workflow), so it carries its own small semver reader.
//
//   node scripts/check-runtime-pins.mjs [--root <dir>] [--require-installed dsh|plugin]... [--base-ref <git ref> | --base-dir <dir>] [--json]
//
// Checked relationships (each failure names the file to fix):
//   pin           dsh/package.json pins an exact version (the source)
//   dsh-lock      dsh/package-lock.json records the pin and resolves @deepseek-ai/dsh and dsh-app-boot to it
//   plugin-deps   every @deepseek-ai/dsh* devDependency of the workbench plugin == the pin
//   engines-dsh   the plugin's engines.dsh == the pin (exact policy: the plugin ships pinned to one runtime)
//   plugin-lock   the plugin lockfile records those devDependencies and resolves dsh and dsh-app-boot to the pin
//   lock-agree    both lockfiles resolve every shared @deepseek-ai/* package to the same version and integrity
//   installed     an installed tree (node_modules) holds the locked dsh and dsh-app-boot (version and integrity);
//                 dsh-app-boot is what the runtime's plugin gate compares engines.dsh with
//   node-floor    the lowest Node each package's engines.node (and each workflow's node-version) admits satisfies
//                 the runtime's own engines.node
//   peers         a package's own (dev)dependency that a locked @deepseek-ai package declares as a peer satisfies
//                 that peer range (a mismatch makes npm nest copies silently)
//   plugin-version the plugin version changes whenever engines.dsh changes: runtime-history.json records the
//                 engines.dsh of every plugin version, append-only; with a base, a version whose engines.dsh moved fails
//   composition   every composition overlay's "# Pinned runtime:" header and launcher-environment.json `runtime`
//                 name the pin
import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

export const RUNTIME = '@deepseek-ai/dsh'
export const APP_BOOT = '@deepseek-ai/dsh-app-boot'
export const DSH_DIR = 'dsh'
export const PLUGIN_DIR = 'packages/dsh-plugin-os-optics'
export const HISTORY_FILE = `${PLUGIN_DIR}/runtime-history.json`
const RUNTIME_PACKAGES = /^@deepseek-ai\/dsh(?:-|$)/
const HEADER = /^# Pinned runtime: @deepseek-ai\/dsh (\S+)/m

// ---------------------------------------------------------------- semver (the subset npm ranges here use)

const VERSION = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/

/** Parse an exact version, or undefined. */
export function parseVersion(text) {
  const m = VERSION.exec(String(text).trim())
  if (m === null) return undefined
  return { major: +m[1], minor: +m[2], patch: +m[3], pre: m[4] === undefined ? [] : m[4].split('.') }
}

/** Whether text is one exact version (no range operators). */
export const isExact = (text) => typeof text === 'string' && parseVersion(text) !== undefined && !/^[v=]/.test(text.trim())

function comparePre(a, b) {
  if (a.length === 0 || b.length === 0) return a.length === b.length ? 0 : a.length === 0 ? 1 : -1
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if (a[i] === undefined) return -1
    if (b[i] === undefined) return 1
    const na = /^\d+$/.test(a[i])
    const nb = /^\d+$/.test(b[i])
    if (na && nb && +a[i] !== +b[i]) return +a[i] < +b[i] ? -1 : 1
    if (na !== nb) return na ? -1 : 1
    if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1
  }
  return 0
}

/** Semver precedence of two parsed versions: -1, 0 or 1. */
export function compare(a, b) {
  for (const k of ['major', 'minor', 'patch']) if (a[k] !== b[k]) return a[k] < b[k] ? -1 : 1
  return comparePre(a.pre, b.pre)
}

const ver = (major, minor, patch, pre = []) => ({ major, minor, patch, pre })

/** Expand one range token (`^1.2.3`, `~1.2`, `>=1`, `1.x`, `*`) into comparators `{ op, v }`. */
function comparators(token) {
  const m = /^(\^|~|>=|<=|>|<|=)?\s*v?(\*|x|X|\d+)(?:\.(\*|x|X|\d+))?(?:\.(\*|x|X|\d+))?(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(token)
  if (m === null) throw new Error(`unsupported range token ${JSON.stringify(token)}`)
  const op = m[1] ?? ''
  const wild = (p) => p === undefined || /^[*xX]$/.test(p)
  const [M, mi, pa] = [m[2], m[3], m[4]]
  const pre = m[5] === undefined ? [] : m[5].split('.')
  if (wild(M)) return op === '<' || op === '>' ? [{ op: '<', v: ver(0, 0, 0, ['0']) }] : []
  const major = +M
  if (wild(mi) || wild(pa)) {
    const minor = wild(mi) ? 0 : +mi
    const low = ver(major, minor, 0)
    const high = wild(mi) ? ver(major + 1, 0, 0, ['0']) : ver(major, minor + 1, 0, ['0'])
    switch (op) {
      case '': case '=': case '^': case '~':
        if (op === '^' && major === 0 && !wild(mi)) return [{ op: '>=', v: low }, { op: '<', v: ver(0, minor + 1, 0, ['0']) }]
        return [{ op: '>=', v: low }, { op: '<', v: high }]
      case '>=': return [{ op: '>=', v: low }]
      case '>': return [{ op: '>=', v: high }]
      case '<': return [{ op: '<', v: ver(low.major, low.minor, 0, ['0']) }]
      case '<=': return [{ op: '<', v: high }]
    }
  }
  const v = ver(major, +mi, +pa, pre)
  switch (op) {
    case '': case '=': return [{ op: '=', v }]
    case '^': {
      const high = v.major > 0 ? ver(v.major + 1, 0, 0, ['0']) : v.minor > 0 ? ver(0, v.minor + 1, 0, ['0']) : ver(0, 0, v.patch + 1, ['0'])
      return [{ op: '>=', v }, { op: '<', v: high }]
    }
    case '~': return [{ op: '>=', v }, { op: '<', v: ver(v.major, v.minor + 1, 0, ['0']) }]
    default: return [{ op, v }]
  }
}

/** Parse a range into comparator sets (OR of ANDs). */
export function parseRange(range) {
  const text = String(range ?? '').trim()
  return (text === '' ? ['*'] : text.split('||')).map((alternative) => {
    const hyphen = /^\s*(\S+)\s+-\s+(\S+)\s*$/.exec(alternative)
    if (hyphen !== null) return [...comparators(`>=${hyphen[1]}`), ...comparators(`<=${hyphen[2]}`)]
    return alternative.trim().replace(/(\^|~|>=|<=|>|<|=)\s+/g, '$1').split(/\s+/).filter(Boolean).flatMap(comparators)
  })
}

function test(v, { op, v: bound }) {
  const c = compare(v, bound)
  return op === '=' ? c === 0 : op === '>=' ? c >= 0 : op === '>' ? c > 0 : op === '<=' ? c <= 0 : c < 0
}

/** npm's `satisfies`: a prerelease matches only a comparator set that names a prerelease of the same version. */
export function satisfies(version, range, { includePrerelease = false } = {}) {
  const v = typeof version === 'string' ? parseVersion(version) : version
  if (v === undefined) return false
  return parseRange(range).some((set) => {
    if (!set.every((c) => test(v, c))) return false
    if (v.pre.length === 0 || includePrerelease) return true
    return set.some((c) => c.v.pre.length > 0 && c.v.major === v.major && c.v.minor === v.minor && c.v.patch === v.patch)
  })
}

/** The lowest version each alternative of a range admits (one floor per `||` alternative). */
export function floors(range) {
  return parseRange(range).map((set) => {
    let floor = ver(0, 0, 0)
    for (const c of set) {
      const lower = c.op === '>=' || c.op === '=' ? c.v : c.op === '>' ? ver(c.v.major, c.v.minor, c.v.patch + 1) : undefined
      if (lower !== undefined && compare(lower, floor) > 0) floor = lower
    }
    return floor
  })
}

export const formatVersion = (v) => `${v.major}.${v.minor}.${v.patch}${v.pre.length ? `-${v.pre.join('.')}` : ''}`

// ---------------------------------------------------------------- reading a tree

function readJson(file) {
  return JSON.parse(readFileSync(file, 'utf8'))
}

/** A lockfile entry for a package, preferring the hoisted copy; undefined when absent. */
function lockEntry(lock, name) {
  return lock?.packages?.[`node_modules/${name}`]
}

function walk(dir, out = []) {
  if (!existsSync(dir)) return out
  for (const name of readdirSync(dir)) {
    const file = join(dir, name)
    if (statSync(file).isDirectory()) walk(file, out)
    else out.push(file)
  }
  return out
}

/** `node-version:` values of the workflows (quoted or not), with their file. */
function workflowNodeVersions(root) {
  const out = []
  for (const file of walk(join(root, '.github/workflows')).filter((f) => /\.ya?ml$/.test(f))) {
    for (const m of readFileSync(file, 'utf8').matchAll(/^\s*node-version:\s*['"]?([^'"\s#]+)['"]?/gm)) {
      out.push({ file: relative(root, file), value: m[1] })
    }
  }
  return out
}

/** Reader for the base revision: a git ref of `root`, or an exported directory. */
export function baseReader({ root, baseRef, baseDir }) {
  if (baseDir !== undefined) {
    return { label: baseDir, read: (path) => (existsSync(join(baseDir, path)) ? readFileSync(join(baseDir, path), 'utf8') : undefined) }
  }
  if (baseRef !== undefined) {
    return {
      label: baseRef,
      read: (path) => {
        try {
          return execFileSync('git', ['-C', root, 'show', `${baseRef}:${path}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
        } catch (error) {
          // A path missing at the base is normal (a new file); an unknown ref is not.
          execFileSync('git', ['-C', root, 'rev-parse', '--verify', '--quiet', `${baseRef}^{commit}`], { stdio: 'ignore' })
          return undefined
        }
      },
    }
  }
  return undefined
}

// ---------------------------------------------------------------- the checks

/**
 * Run every check on a repository tree.
 * @param root - repository root.
 * @param options.requireInstalled - trees (`dsh`, `plugin`) whose node_modules must exist and match.
 * @param options.base - a baseReader() result for the plugin-version rule, or undefined.
 * @returns findings `{ id, ok, check, detail }`.
 */
export function checkRuntimePins(root, { requireInstalled = [], base } = {}) {
  const findings = []
  const record = (id, ok, check, detail = '') => { findings.push({ id, ok: Boolean(ok), check, detail }) }
  const guarded = (id, check, fn) => {
    try { fn() } catch (error) { record(id, false, check, `threw: ${error?.message ?? error}`) }
  }

  const dshPkgFile = join(root, DSH_DIR, 'package.json')
  const pluginPkgFile = join(root, PLUGIN_DIR, 'package.json')
  const dshPkg = readJson(dshPkgFile)
  const pluginPkg = readJson(pluginPkgFile)
  const dshLock = readJson(join(root, DSH_DIR, 'package-lock.json'))
  const pluginLock = readJson(join(root, PLUGIN_DIR, 'package-lock.json'))
  const pin = dshPkg.dependencies?.[RUNTIME]

  record('pin', isExact(pin), `${DSH_DIR}/package.json pins ${RUNTIME} to one exact version (the single source)`, `${JSON.stringify(pin)}`)
  if (!isExact(pin)) return findings

  guarded('dsh-lock', 'dsh lockfile', () => {
    const declared = dshLock.packages?.['']?.dependencies?.[RUNTIME]
    record('dsh-lock', declared === pin, `${DSH_DIR}/package-lock.json records the pin (run npm install in ${DSH_DIR})`, `lock root ${JSON.stringify(declared)}`)
    for (const name of [RUNTIME, APP_BOOT]) {
      const entry = lockEntry(dshLock, name)
      record('dsh-lock', entry?.version === pin, `${DSH_DIR}/package-lock.json resolves ${name} to the pin`, `${entry?.version ?? 'absent'}`)
    }
  })

  guarded('plugin-deps', 'plugin devDependencies', () => {
    const runtimeDeps = Object.entries(pluginPkg.devDependencies ?? {}).filter(([name]) => RUNTIME_PACKAGES.test(name))
    record('plugin-deps', runtimeDeps.some(([name]) => name === RUNTIME), `${PLUGIN_DIR}/package.json has a ${RUNTIME} devDependency`)
    for (const [name, value] of runtimeDeps) {
      record('plugin-deps', value === pin, `${PLUGIN_DIR}/package.json devDependency ${name} == the pin`, `${JSON.stringify(value)}`)
    }
  })

  guarded('engines-dsh', 'engines.dsh', () => {
    const engines = pluginPkg.engines?.dsh
    record('engines-dsh', isExact(engines) && engines === pin,
      `${PLUGIN_DIR}/package.json engines.dsh == the pin (exact: the runtime refuses the plugin on any other version)`, `${JSON.stringify(engines)}`)
  })

  guarded('plugin-lock', 'plugin lockfile', () => {
    const root = pluginLock.packages?.[''] ?? {}
    for (const [name, value] of Object.entries(pluginPkg.devDependencies ?? {}).filter(([n]) => RUNTIME_PACKAGES.test(n))) {
      const declared = root.devDependencies?.[name] ?? root.dependencies?.[name]
      record('plugin-lock', declared === value, `${PLUGIN_DIR}/package-lock.json records devDependency ${name} (run npm install in ${PLUGIN_DIR})`, `lock root ${JSON.stringify(declared)}`)
    }
    for (const name of [RUNTIME, APP_BOOT]) {
      const entry = lockEntry(pluginLock, name)
      record('plugin-lock', entry?.version === pin, `${PLUGIN_DIR}/package-lock.json resolves ${name} to the pin`, `${entry?.version ?? 'absent'}`)
    }
  })

  guarded('lock-agree', 'lockfiles agree', () => {
    for (const name of [RUNTIME, APP_BOOT]) {
      const a = lockEntry(dshLock, name)
      const b = lockEntry(pluginLock, name)
      record('lock-agree', a !== undefined && b !== undefined && a.version === b.version && a.integrity === b.integrity && typeof a.integrity === 'string',
        `both lockfiles resolve ${name} to the same version and integrity`, `${DSH_DIR}: ${a?.version} ${a?.integrity?.slice(0, 22)}…; plugin: ${b?.version} ${b?.integrity?.slice(0, 22)}…`)
    }
    const shared = Object.keys(dshLock.packages ?? {}).filter((key) => key.startsWith('node_modules/@deepseek-ai/') && pluginLock.packages?.[key] !== undefined)
    const drift = shared.filter((key) => dshLock.packages[key].version !== pluginLock.packages[key].version || dshLock.packages[key].integrity !== pluginLock.packages[key].integrity)
    record('lock-agree', drift.length === 0, 'every @deepseek-ai package both lockfiles hold has the same version and integrity',
      drift.length === 0 ? `${shared.length} shared` : drift.slice(0, 8).map((k) => `${k.slice('node_modules/'.length)} ${dshLock.packages[k].version} vs ${pluginLock.packages[k].version}`).join('; '))
  })

  for (const [tree, dir, lock] of [['dsh', DSH_DIR, dshLock], ['plugin', PLUGIN_DIR, pluginLock]]) {
    const modules = join(root, dir, 'node_modules')
    const required = requireInstalled.includes(tree)
    if (!existsSync(modules)) {
      if (required) record('installed', false, `${dir}/node_modules exists (run npm ci in ${dir})`)
      continue
    }
    guarded('installed', `${dir} installed tree`, () => {
      const hidden = existsSync(join(modules, '.package-lock.json')) ? readJson(join(modules, '.package-lock.json')) : undefined
      for (const name of [RUNTIME, APP_BOOT]) {
        const file = join(modules, name, 'package.json')
        const version = existsSync(file) ? readJson(file).version : undefined
        record('installed', version === pin, `${dir}/node_modules/${name} is the pin`, `installed ${version ?? 'absent'}`)
        const installedIntegrity = lockEntry(hidden, name)?.integrity
        const locked = lockEntry(lock, name)?.integrity
        record('installed', installedIntegrity !== undefined && installedIntegrity === locked,
          `${dir}/node_modules/${name} was installed from the locked tarball (integrity)`, `${installedIntegrity?.slice(0, 22) ?? 'unknown'}… vs lock ${locked?.slice(0, 22)}…`)
      }
    })
  }

  guarded('node-floor', 'Node floors', () => {
    const runtimeNode = lockEntry(dshLock, RUNTIME)?.engines?.node
      ?? (existsSync(join(root, DSH_DIR, 'node_modules', RUNTIME, 'package.json')) ? readJson(join(root, DSH_DIR, 'node_modules', RUNTIME, 'package.json')).engines?.node : undefined)
    if (runtimeNode === undefined) { record('node-floor', false, `the runtime's engines.node is known (${DSH_DIR}/package-lock.json)`, 'absent'); return }
    const sources = [
      { where: `${DSH_DIR}/package.json engines.node`, range: dshPkg.engines?.node },
      { where: `${PLUGIN_DIR}/package.json engines.node`, range: pluginPkg.engines?.node },
      ...workflowNodeVersions(root).map(({ file, value }) => ({ where: `${file} node-version`, range: value })),
    ]
    for (const { where, range } of sources) {
      if (range === undefined) { record('node-floor', false, `${where} is declared`, 'absent'); continue }
      const low = floors(range)
      const bad = low.filter((v) => !satisfies(v, runtimeNode))
      record('node-floor', bad.length === 0, `${where} admits no Node below the runtime's engines.node`,
        `${JSON.stringify(range)} (lowest ${low.map(formatVersion).join(', ')}) vs runtime ${JSON.stringify(runtimeNode)}`)
    }
  })

  for (const [dir, pkg, lock] of [[DSH_DIR, dshPkg, dshLock], [PLUGIN_DIR, pluginPkg, pluginLock]]) {
    guarded('peers', `${dir} peer ranges`, () => {
      const own = { ...pkg.dependencies, ...pkg.devDependencies }
      for (const [key, entry] of Object.entries(lock.packages ?? {})) {
        if (!key.includes('node_modules/@deepseek-ai/')) continue
        for (const [peer, range] of Object.entries(entry.peerDependencies ?? {})) {
          if (own[peer] === undefined || RUNTIME_PACKAGES.test(peer)) continue
          const version = isExact(own[peer]) ? own[peer] : lockEntry(lock, peer)?.version
          if (!satisfies(version, range, { includePrerelease: true })) {
            record('peers', false, `${dir}/package.json ${peer} satisfies the peer range of ${key.slice(key.lastIndexOf('node_modules/') + 13)}`, `${version} vs ${JSON.stringify(range)}`)
          }
        }
      }
      if (!findings.some((f) => f.id === 'peers' && f.check.startsWith(`${dir}/`) && !f.ok)) record('peers', true, `${dir}: own dependencies satisfy every @deepseek-ai peer range`)
    })
  }

  guarded('plugin-version', 'plugin version history', () => {
    const historyFile = join(root, HISTORY_FILE)
    const history = existsSync(historyFile) ? readJson(historyFile).versions ?? {} : {}
    const { version } = pluginPkg
    const engines = pluginPkg.engines?.dsh
    record('plugin-version', history[version] === engines,
      `${HISTORY_FILE} records engines.dsh for plugin ${version} (bump the plugin version and add a row when engines.dsh changes)`, `${JSON.stringify(history[version])} vs engines.dsh ${JSON.stringify(engines)}`)
    if (base === undefined) return
    const basePkgText = base.read(`${PLUGIN_DIR}/package.json`)
    const baseHistoryText = base.read(HISTORY_FILE)
    const baseHistory = baseHistoryText === undefined ? {} : JSON.parse(baseHistoryText).versions ?? {}
    const rewritten = Object.entries(baseHistory).filter(([v, e]) => history[v] !== e)
    record('plugin-version', rewritten.length === 0, `${HISTORY_FILE} keeps every row of the base (${base.label}): a released plugin version keeps its runtime`,
      rewritten.map(([v, e]) => `${v}: ${e} -> ${history[v]}`).join('; '))
    if (basePkgText === undefined) return
    const basePkg = JSON.parse(basePkgText)
    const moved = basePkg.engines?.dsh !== engines
    record('plugin-version', !moved || basePkg.version !== version,
      `the plugin version changes when engines.dsh changes (base ${base.label})`,
      `base ${basePkg.version} engines.dsh ${basePkg.engines?.dsh}; now ${version} engines.dsh ${engines}`)
  })

  guarded('composition', 'composition headers', () => {
    const dir = join(root, DSH_DIR, 'composition')
    for (const file of walk(dir).filter((f) => f.endsWith('.patch.yml'))) {
      const named = HEADER.exec(readFileSync(file, 'utf8'))?.[1]
      record('composition', named === pin, `${relative(root, file)} "# Pinned runtime:" header names the pin`, `${named ?? 'no header'}`)
    }
    const launcher = readJson(join(dir, 'launcher-environment.json')).runtime
    record('composition', launcher === `${RUNTIME}@${pin}`, `${DSH_DIR}/composition/launcher-environment.json runtime == ${RUNTIME}@<pin>`, `${JSON.stringify(launcher)}`)
  })

  return findings
}

// ---------------------------------------------------------------- CLI

function parseArgs(argv) {
  const options = { root: resolve(fileURLToPath(new URL('..', import.meta.url))), requireInstalled: [], json: false }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    const value = () => {
      if (argv[i + 1] === undefined) throw new Error(`${arg} needs a value`)
      return argv[++i]
    }
    if (arg === '--root') options.root = resolve(value())
    else if (arg === '--require-installed') options.requireInstalled.push(value())
    else if (arg === '--base-ref') options.baseRef = value()
    else if (arg === '--base-dir') options.baseDir = resolve(value())
    else if (arg === '--json') options.json = true
    else throw new Error(`unknown argument ${arg}`)
  }
  return options
}

export function main(argv = process.argv.slice(2)) {
  const options = parseArgs(argv)
  const base = baseReader(options)
  const findings = checkRuntimePins(options.root, { requireInstalled: options.requireInstalled, base })
  const failed = findings.filter((f) => !f.ok)
  if (options.json) {
    console.log(JSON.stringify({ ok: failed.length === 0, findings }, null, 1))
  } else {
    const pin = readJson(join(options.root, DSH_DIR, 'package.json')).dependencies?.[RUNTIME]
    console.log(`Runtime pin check: ${RUNTIME} ${pin} (source: ${DSH_DIR}/package.json)${base ? `, base ${base.label}` : ''}`)
    for (const f of findings) console.log(`${f.ok ? 'PASS' : 'FAIL'} (${f.id}) ${f.check}${f.detail ? `  [${f.detail}]` : ''}`)
    console.log(failed.length === 0 ? `PASS: ${findings.length} checks` : `FAIL: ${failed.length} of ${findings.length} checks`)
  }
  return failed.length === 0 ? 0 : 1
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    process.exitCode = main()
  } catch (error) {
    console.error(`check-runtime-pins: ${error?.message ?? error}`)
    process.exitCode = 2
  }
}
