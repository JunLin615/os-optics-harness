#!/usr/bin/env node
// One-command local rehearsal of a runtime re-pin: copy this checkout to a scratch directory, move every pin there
// to <version> (scripts/set-runtime-pin.mjs), install the exact version in both packages, regenerate the GUI layers,
// and run the pin check and the suites. The checkout itself is never modified. Every step runs even after a failure,
// so the summary lists everything the bump breaks. No CI is triggered.
//
//   node scripts/rehearse-runtime-pin.mjs <version> [--out <dir>] [--e2e] [--netns] [--node <range>] [--plugin-version <v>]
//                                         [--desktop-upstream <clone or URL> | --no-desktop]
//
//   --out   scratch directory (default: $TMPDIR/os-optics-repin-<version>); logs and a composition diff land there
//   --e2e   also run the plugin's Playwright suite (needs `npx playwright install chromium`)
//   --netns also run the dsh suite in a loopback-only network namespace (needs bwrap)
//   --desktop-upstream / --no-desktop  passed to set-runtime-pin for desktop/upstream.json; the desktop pin check and
//           the desktop unit tests run either way (the patch series itself is rebased and built separately)
// The OS_OPTICS_KIT_* variables, if set, reach the plugin integration tests (see its README).
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DSH_DIR, PLUGIN_DIR } from './check-runtime-pins.mjs'

// Installed trees and git data anywhere; the plugin's build and test outputs at its root.
const SKIP_ANYWHERE = new Set(['node_modules', '.git'])
const SKIP_IN_PLUGIN = new Set(['lib', 'dist', '.e2e-runtime', 'test-results', 'playwright-report'])

/** A local clone path made absolute (set-runtime-pin runs in the copy), or a URL unchanged. */
function resolveSource(source) {
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(source) ? source : resolve(source)
}

function parse(argv) {
  const options = { root: resolve(fileURLToPath(new URL('..', import.meta.url))), e2e: false, netns: false }
  const positional = []
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--out') options.out = resolve(argv[++i])
    else if (arg === '--e2e') options.e2e = true
    else if (arg === '--netns') options.netns = true
    else if (arg === '--node') options.node = argv[++i]
    else if (arg === '--plugin-version') options.pluginVersion = argv[++i]
    else if (arg === '--desktop-upstream') options.desktopUpstream = resolveSource(argv[++i])
    else if (arg === '--no-desktop') options.noDesktop = true
    else if (arg.startsWith('--')) throw new Error(`unknown argument ${arg}`)
    else positional.push(arg)
  }
  if (positional.length !== 1) throw new Error('usage: node scripts/rehearse-runtime-pin.mjs <version> [--out <dir>] [--e2e] [--netns]')
  options.version = positional[0]
  options.out ??= join(tmpdir(), `os-optics-repin-${options.version}`)
  return options
}

function main() {
  const options = parse(process.argv.slice(2))
  const { root, version, out } = options
  if (out === root || `${out}${sep}`.startsWith(`${root}${sep}`)) throw new Error('--out must lie outside the checkout')
  const copy = join(out, 'repo')
  const logs = join(out, 'logs')
  rmSync(copy, { recursive: true, force: true })
  mkdirSync(logs, { recursive: true })
  cpSync(root, copy, {
    recursive: true,
    filter: (src) => {
      const rel = relative(root, src).split(sep)
      if (rel.some((part) => SKIP_ANYWHERE.has(part))) return false
      return !(rel.length === 3 && rel.slice(0, 2).join('/') === PLUGIN_DIR && SKIP_IN_PLUGIN.has(rel[2]))
    },
  })

  const results = []
  const step = (name, cwd, command, args, env = {}) => {
    const started = Date.now()
    const log = join(logs, `${String(results.length + 1).padStart(2, '0')}-${name.replace(/[^\w.-]+/g, '_')}.log`)
    const run = spawnSync(command, args, { cwd, env: { ...process.env, ...env }, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 })
    writeFileSync(log, `$ ${command} ${args.join(' ')}\n(cwd ${cwd})\n\n${run.stdout ?? ''}${run.stderr ?? ''}${run.error ? `\n${run.error}` : ''}`)
    const ok = run.status === 0
    results.push({ name, ok, seconds: Math.round((Date.now() - started) / 1000), log })
    console.log(`${ok ? 'PASS' : 'FAIL'} ${name} (${results.at(-1).seconds} s) ${relative(out, log)}`)
    return ok
  }
  const node = process.execPath
  const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm'
  const dsh = join(copy, DSH_DIR)
  const plugin = join(copy, PLUGIN_DIR)
  const testRoot = join(out, 'test-homes')
  mkdirSync(testRoot, { recursive: true })

  const pinArgs = [join(copy, 'scripts/set-runtime-pin.mjs'), version, ...(options.node ? ['--node', options.node] : []),
    ...(options.pluginVersion ? ['--plugin-version', options.pluginVersion] : []),
    ...(options.desktopUpstream ? ['--desktop-upstream', options.desktopUpstream] : []), ...(options.noDesktop ? ['--no-desktop'] : [])]
  if (!step('set-runtime-pin', copy, node, pinArgs)) return finish(results, out)
  step('dsh: npm install', dsh, npm, ['install', '--ignore-scripts', '--no-audit', '--no-fund'])
  step('dsh: npm run generate', dsh, npm, ['run', 'generate'])
  // What the regenerated layers changed: upstream preset changes a reviewer must read.
  const diff = spawnSync('git', ['diff', '--no-index', '--', join(root, DSH_DIR, 'composition'), join(dsh, 'composition')], { encoding: 'utf8' })
  writeFileSync(join(out, 'composition.diff'), diff.stdout ?? '')
  step('plugin: npm install', plugin, npm, ['install', '--no-audit', '--no-fund'])
  step('pin check', copy, node, [join(copy, 'scripts/check-runtime-pins.mjs'), '--require-installed', 'dsh', '--require-installed', 'plugin'])
  const desktop = join(copy, 'desktop')
  if (existsSync(desktop)) {
    step('desktop: check-pin', desktop, node, [join(desktop, 'scripts/check-pin.mjs')])
    step('desktop: npm test', desktop, npm, ['test'])
  }
  step('dsh: check:generated', dsh, npm, ['run', 'check:generated'])
  step('dsh: npm test', dsh, npm, ['test'], { OSO_TEST_ROOT: testRoot })
  if (options.netns) step('dsh: test:netns', dsh, npm, ['run', 'test:netns'], { OSO_TEST_ROOT: testRoot })
  for (const script of ['build', 'typecheck', 'test:unit', 'test:smoke', 'test:integration']) step(`plugin: ${script}`, plugin, npm, ['run', script])
  if (options.e2e) step('plugin: e2e', plugin, 'npx', ['playwright', 'test'], { CI: '1' })
  return finish(results, out)
}

function finish(results, out) {
  const failed = results.filter((r) => !r.ok)
  console.log(`\n${failed.length === 0 ? 'Rehearsal passed' : `Rehearsal: ${failed.length} of ${results.length} steps failed`}; logs in ${join(out, 'logs')}, composition diff in ${join(out, 'composition.diff')}`)
  if (existsSync(join(out, 'repo'))) console.log(`The re-pinned copy is ${join(out, 'repo')} (delete it when done).`)
  return failed.length === 0 ? 0 : 1
}

try {
  process.exitCode = main()
} catch (error) {
  console.error(`rehearse-runtime-pin: ${error?.message ?? error}`)
  process.exitCode = 2
}
