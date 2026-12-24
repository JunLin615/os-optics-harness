/**
 * Workbench plugin installation with the real package manager and the real Host CLI, in temporary synthetic profiles:
 * the patched tree's own `installOsoPlugin` (apps/desktop/src/oso-supervisor.ts of OSO_DESKTOP_TREE, run with Node's
 * type stripping) installs through
 *
 * - `pnpm`: the tree's pinned package manager (apps/desktop's `pnpm`, the version the desktop runtime carries), run in
 *   the profile as the plugin manager runs it. Needs OSO_DESKTOP_TREE (after the desktop `pnpm install`).
 * - `host`: the desktop Host CLI as the app runs it (`<node> --expose-internals
 *   resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js plugin --profile desktop add …`):
 *   the tree's apps/desktop-host/src/cli.ts with its types stripped, laid out as packaged, over the published runtime
 *   of the pinned tag (`@deepseek-ai/dsh` and its dependencies) and the tree's package manager as
 *   `resources/runtime/primary-runtime/dependencies/pnpm`. Needs OSO_DESKTOP_TREE and OSO_DESKTOP_DSH_MODULES (a
 *   node_modules folder holding `@deepseek-ai/dsh` of the pinned version, for example the portable bundle's
 *   `app/node_modules`); skipped without it, a failure with OSO_DESKTOP_REQUIRE_HOST_CLI=1.
 *
 * Synthetic workbench packages of the same name and version are used; OSO_DESKTOP_PLUGIN_TARBALL names a real
 * workbench tarball to use as the new build instead (and OSO_DESKTOP_PLUGIN_OLD_TARBALL a real earlier build;
 * otherwise the earlier build is the new one with other host code and one more file). Every HOME, XDG_*, DSH_HOME,
 * TMPDIR, npm user config and package store is a fresh temporary folder, and every command runs with --offline.
 */
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { readPin } from '../scripts/lib/paths.mjs'
import {
  hostEnvironment, packageTarball, pluginFiles, sha256, snapshot, tarballContents, writeDesktopProfile,
} from './plugin-install-support.mjs'
import { appliedTree, seriesNewFile, temporaryDirectory, treeSkip } from './support.mjs'

const PACKAGE = '@os-optics/dsh-plugin-os-optics'
const OTHER = '@oso-test/other-plugin'
const cliFixture = fileURLToPath(new URL('./plugin-install-cli.mjs', import.meta.url))
const pin = readPin()
const dshVersion = pin.tag.replace(/^dsh-v/u, '')
const typeStripping = Boolean(process.features.typescript)
const dshModules = process.env.OSO_DESKTOP_DSH_MODULES
const baseSkip = !typeStripping ? 'this Node runs no TypeScript (needs type stripping)' : treeSkip
const hostSkip = baseSkip !== false ? baseSkip
  : dshModules === undefined && process.env.OSO_DESKTOP_REQUIRE_HOST_CLI !== '1'
    ? 'OSO_DESKTOP_DSH_MODULES is not set (node_modules with the published @deepseek-ai/dsh of the pinned tag)'
    : false

/** The patched tree's supervisor module, checked to be the series' current one. */
async function treeSupervisor() {
  const tree = appliedTree ?? assert.fail('OSO_DESKTOP_TREE is required (OSO_DESKTOP_REQUIRE_TREE=1)')
  const source = join(tree, 'apps', 'desktop', 'src', 'oso-supervisor.ts')
  assert.equal(readFileSync(source, 'utf8'), seriesNewFile('apps/desktop/src/oso-supervisor.ts'),
    'the applied tree carries the current series (apply it again after changing patch 0005)')
  return import(pathToFileURL(source).href)
}

/** @returns the tree's package manager entry, the pinned version. */
function treePnpm() {
  const directory = realpathSync(join(appliedTree, 'apps', 'desktop', 'node_modules', 'pnpm'))
  assert.equal(JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8')).version, pin.pnpm, 'the tree\'s pnpm is the pinned one')
  return { directory, entry: join(directory, 'bin', 'pnpm.mjs') }
}

/** Lay out the desktop Host CLI as the packaged app has it; returns its cli.js. */
function packagedHostCli(root) {
  const modules = dshModules ?? assert.fail('OSO_DESKTOP_DSH_MODULES is required (OSO_DESKTOP_REQUIRE_HOST_CLI=1)')
  const published = JSON.parse(readFileSync(join(modules, '@deepseek-ai', 'dsh', 'package.json'), 'utf8')).version
  assert.equal(published, dshVersion, 'OSO_DESKTOP_DSH_MODULES holds the runtime of the pinned tag')
  const resources = join(root, 'resources')
  const host = join(resources, 'app.asar', 'dsh', 'node_modules', '@deepseek-ai', 'dsh-desktop-host')
  mkdirSync(join(host, 'lib'), { recursive: true })
  writeFileSync(join(host, 'package.json'), readFileSync(join(appliedTree, 'apps', 'desktop-host', 'package.json')))
  const source = readFileSync(join(appliedTree, 'apps', 'desktop-host', 'src', 'cli.ts'), 'utf8')
  writeFileSync(join(host, 'lib', 'cli.js'), stripTypeScriptTypes(source, { mode: 'strip' }))
  const link = process.platform === 'win32' ? 'junction' : 'dir'
  symlinkSync(realpathSync(join(modules, '@deepseek-ai', 'dsh')), join(host, '..', 'dsh'), link)
  mkdirSync(join(resources, 'runtime', 'primary-runtime', 'dependencies'), { recursive: true })
  symlinkSync(treePnpm().directory, join(resources, 'runtime', 'primary-runtime', 'dependencies', 'pnpm'), link)
  mkdirSync(join(resources, 'runtime', 'bin'), { recursive: true })
  if (process.platform !== 'win32') symlinkSync(process.execPath, join(resources, 'runtime', 'bin', 'node'))
  return join(host, 'lib', 'cli.js')
}

/** The workbench builds: the new one and an earlier one of the same name and version. */
function workbenchBuilds() {
  const real = process.env.OSO_DESKTOP_PLUGIN_TARBALL
  if (real === undefined) {
    return {
      label: 'synthetic',
      next: packageTarball(pluginFiles(PACKAGE, '0.3.0', dshVersion, 'new build with more host code')),
      earlier: packageTarball({ ...pluginFiles(PACKAGE, '0.3.0', dshVersion, 'earlier candidate'), 'lib/old-chunk.js': 'export const stale = true\n' }),
    }
  }
  const next = readFileSync(real)
  if (process.env.OSO_DESKTOP_PLUGIN_OLD_TARBALL !== undefined) {
    return { label: 'real new and earlier builds', next, earlier: readFileSync(process.env.OSO_DESKTOP_PLUGIN_OLD_TARBALL) }
  }
  const files = Object.fromEntries(tarballContents(next))
  files['lib/index.js'] = Buffer.concat([files['lib/index.js'].subarray(0, files['lib/index.js'].length - 2000), Buffer.from('\n// earlier candidate\n')])
  files['lib/old-chunk.js'] = Buffer.from('export const stale = true\n')
  return { label: 'real new build, derived earlier build', next, earlier: packageTarball(files) }
}

/** A temporary Host environment, desktop profile, payload path, another plugin and user files, for one CLI kind. */
function setup(t, kind) {
  const root = temporaryDirectory(t, `oso-desktop-plugin-${kind}-`)
  const { environment, dshHome, profile } = hostEnvironment(root)
  const hostCli = kind === 'host' ? packagedHostCli(join(root, 'Program Files', 'OS Optics')) : undefined
  if (kind === 'host') {
    // As the app's createPluginProfile does: initProfile with the web template's bundles and the desktop Host.
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', [
      'const [modules, dir] = process.argv.slice(1)',
      "const { pathToFileURL } = await import('node:url'); const { join } = await import('node:path')",
      "const boot = await import(pathToFileURL(join(modules, '@deepseek-ai/dsh-app-boot/lib/index.js')).href)",
      "const bundles = await import(pathToFileURL(join(modules, '@deepseek-ai/dsh-official-bundles/lib/index.js')).href)",
      "boot.initProfile(dir, [...bundles.PROFILE_TEMPLATES.web.bundles, '@deepseek-ai/dsh-desktop-host'])",
    ].join('\n'), dshModules, profile], { encoding: 'utf8', env: environment })
    assert.equal(result.status, 0, result.stderr)
  } else {
    writeDesktopProfile(profile)
  }
  assert.match(readFileSync(join(profile, 'pnpm-workspace.yaml'), 'utf8'), /nodeLinker: hoisted/u)
  const tarballPath = join(root, 'Program Files', 'OS Optics', 'resources', 'payload', 'plugins', 'dsh-plugin-os-optics-0.3.0.tgz')
  mkdirSync(dirname(tarballPath), { recursive: true })
  const cliLog = join(root, 'cli-runs.jsonl')
  writeFileSync(cliLog, '')
  const cliEnvironment = {
    ...environment, OSO_TEST_CLI_MODE: kind, OSO_TEST_CLI_LOG: cliLog,
    ...(kind === 'host' ? { OSO_TEST_HOST_CLI: hostCli } : { OSO_TEST_PNPM: treePnpm().entry }),
  }
  const options = { profile, tarball: tarballPath, node: process.execPath, cli: cliFixture, environment: cliEnvironment, logDirectory: join(root, 'userData', 'logs') }
  /** The CLI as installOsoPlugin starts it, with other arguments. */
  const cli = (...args) => spawnSync(process.execPath, ['--expose-internals', cliFixture, 'plugin', '--profile', 'desktop', ...args],
    { cwd: profile, env: { ...cliEnvironment, ELECTRON_RUN_AS_NODE: '1' }, encoding: 'utf8' })
  const runs = () => readFileSync(cliLog, 'utf8').split('\n').filter(Boolean).length
  const packageDirectory = join(profile, 'node_modules', ...PACKAGE.split('/'))
  const markerPath = join(profile, '.os-optics-plugin.sha256')
  const marker = () => (existsSync(markerPath) ? readFileSync(markerPath, 'utf8').trim() : null)
  // Another plugin the user installed, and the user's settings, credentials, skill and workspace files.
  const otherTarball = join(root, 'user plugins', 'other-plugin-1.0.0.tgz')
  mkdirSync(dirname(otherTarball), { recursive: true })
  writeFileSync(otherTarball, packageTarball(pluginFiles(OTHER, '1.0.0', dshVersion, 'other')))
  writeFileSync(join(profile, 'cordis.patch.yml'), `${readFileSync(join(profile, 'cordis.patch.yml'), 'utf8')}# user layer (dummy model settings)\n`)
  writeFileSync(join(dshHome, '.credentials.yaml'), 'version: 1\nrecords:\n  dummy: {secret: not-a-real-key}\n')
  mkdirSync(join(environment.DSH_AGENTS_HOME, 'skills', 'dummy'), { recursive: true })
  writeFileSync(join(environment.DSH_AGENTS_HOME, 'skills', 'dummy', 'SKILL.md'), '---\nname: dummy\n---\nDummy skill.\n')
  mkdirSync(join(root, 'workspace'), { recursive: true })
  writeFileSync(join(root, 'workspace', 'design.json'), '{"lens": 1}\n')
  const manifest = () => JSON.parse(readFileSync(join(profile, 'package.json'), 'utf8'))
  const keep = () => ({
    other: existsSync(join(profile, 'node_modules', ...OTHER.split('/'))) ? snapshot(join(profile, 'node_modules', ...OTHER.split('/'))) : undefined,
    otherSpec: manifest().dependencies?.[OTHER],
    bundles: manifest().dsh?.profile?.bundles,
    overlay: sha256(readFileSync(join(profile, 'cordis.patch.yml'))),
    workspaceYaml: sha256(readFileSync(join(profile, 'pnpm-workspace.yaml'))),
    credentials: sha256(readFileSync(join(dshHome, '.credentials.yaml'))),
    skill: snapshot(join(environment.DSH_AGENTS_HOME, 'skills')),
    workspace: snapshot(join(root, 'workspace')),
  })
  const addOther = () => {
    const result = cli('add', `file:${otherTarball}`, '--offline', '--ignore-scripts')
    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
  }
  /** The other plugin's `add` or `remove` as a separate operation that runs beside the caller; resolves to its exit code and output. */
  const startOther = async (command) => {
    const args = command === 'add' ? ['add', `file:${otherTarball}`, '--offline', '--ignore-scripts'] : ['remove', OTHER, '--config.offline=true']
    const child = spawn(process.execPath, ['--expose-internals', cliFixture, 'plugin', '--profile', 'desktop', ...args],
      { cwd: profile, env: { ...cliEnvironment, ELECTRON_RUN_AS_NODE: '1' } })
    let output = ''
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => { output += String(chunk) })
    const [code] = await once(child, 'close')
    return { code, output }
  }
  return { root, profile, tarballPath, options, cli, runs, packageDirectory, marker, keep, addOther, startOther }
}

/** The installed package equals the tarball, and so do the host code and client bundle the Host loads from it. */
function assertInstalled(module, s, archive, message) {
  assert.deepEqual(module.osoPackageDifferences(module.osoTarballFiles(archive), s.packageDirectory), [], message)
  const expected = tarballContents(archive)
  const installed = JSON.parse(readFileSync(join(s.packageDirectory, 'package.json'), 'utf8'))
  const hostCode = installed.main.replace(/^\.\//u, '')
  const client = installed.exports['./client'].replace(/^\.\//u, '')
  assert.ok(readFileSync(join(s.packageDirectory, ...hostCode.split('/'))).equals(expected.get(hostCode)), `${message}: host code ${hostCode}`)
  assert.ok(readFileSync(join(s.packageDirectory, ...client.split('/'))).equals(expected.get(client)), `${message}: client ${client}`)
  assert.equal(s.marker(), sha256(archive), `${message}: the marker records this package`)
  assert.equal(module.osoProfileRecordsTarball(s.profile, s.tarballPath, archive), true, `${message}: manifest and lockfile name it`)
  assert.deepEqual(readdirSync(s.profile).filter(name => name.startsWith('.os-optics-plugin-replaced-')), [], `${message}: nothing left aside`)
}

/** A healthy start: no CLI run, nothing changed, quick. */
async function assertHealthyStart(t, module, s, label) {
  const runs = s.runs()
  const before = snapshot(s.profile)
  const started = performance.now()
  assert.equal(await module.installOsoPlugin(s.options), 'unchanged', label)
  const elapsed = performance.now() - started
  assert.equal(s.runs(), runs, `${label}: no CLI run`)
  assert.deepEqual(snapshot(s.profile), before, `${label}: nothing in the profile changed`)
  assert.ok(elapsed < 2000, `${label}: ${elapsed.toFixed(0)} ms`)
  t.diagnostic(`${label}: unchanged in ${elapsed.toFixed(0)} ms without a CLI run`)
}

for (const kind of ['pnpm', 'host']) {
  const skip = kind === 'host' ? hostSkip : baseSkip
  const builds = skip === false ? workbenchBuilds() : undefined
  test(`${kind}: an upgrade to a rebuilt package of the same name, version and path ends with the new files; other state is kept`,
    { skip, timeout: 240_000 }, async (t) => {
      const module = await treeSupervisor()
      const s = setup(t, kind)
      t.diagnostic(`workbench builds: ${builds.label}`)
      writeFileSync(s.tarballPath, builds.earlier)
      assert.equal(await module.installOsoPlugin(s.options), 'installed')
      assertInstalled(module, s, builds.earlier, 'earlier build installed')
      s.addOther()
      const kept = s.keep()
      writeFileSync(s.tarballPath, builds.next)
      const started = performance.now()
      const outcome = await module.installOsoPlugin(s.options)
      t.diagnostic(`upgrade: ${outcome} in ${(performance.now() - started).toFixed(0)} ms`)
      assertInstalled(module, s, builds.next, 'after the upgrade')
      assert.equal(outcome, 'replaced')
      assert.equal(existsSync(join(s.packageDirectory, 'lib', 'old-chunk.js')), false, 'the earlier build\'s own file is gone')
      assert.deepEqual(s.keep(), kept, 'the other plugin, its registration, the bundle order, settings, credentials, skills and workspace are kept')
      await assertHealthyStart(t, module, s, 'next start')
      // The profile is consistent for the package manager: a frozen offline install keeps the new files.
      const frozen = s.cli('install', '--frozen-lockfile', '--offline', '--ignore-scripts')
      assert.equal(frozen.status, 0, `${frozen.stdout}\n${frozen.stderr}`)
      assertInstalled(module, s, builds.next, 'after a frozen install')
      assert.deepEqual(s.keep(), kept)
      // The same build installed at another path updates the manifest with one add, then starts are healthy again.
      const moved = join(s.root, 'Other Place', 'OS Optics', 'dsh-plugin-os-optics-0.3.0.tgz')
      mkdirSync(dirname(moved), { recursive: true })
      writeFileSync(moved, builds.next)
      const movedOptions = { ...s.options, tarball: moved }
      assert.equal(await module.installOsoPlugin(movedOptions), 'installed')
      assertInstalled(module, { ...s, tarballPath: moved }, builds.next, 'after moving the app')
      await assertHealthyStart(t, module, { ...s, options: movedOptions }, 'start after moving the app')
    })

  test(`${kind}: a profile left with the new marker over the earlier files is repaired by a normal start`, { skip, timeout: 240_000 }, async (t) => {
    const module = await treeSupervisor()
    const s = setup(t, kind)
    writeFileSync(s.tarballPath, builds.earlier)
    await module.installOsoPlugin(s.options)
    s.addOther()
    // What the earlier code did at the upgrade: the same add, success taken from the exit code, the marker rewritten.
    writeFileSync(s.tarballPath, builds.next)
    const add = s.cli('add', `file:${s.tarballPath}`, '--offline', '--ignore-scripts')
    assert.equal(add.status, 0, `${add.stdout}\n${add.stderr}`)
    writeFileSync(join(s.profile, '.os-optics-plugin.sha256'), `${sha256(builds.next)}\n`)
    const stale = module.osoPackageDifferences(module.osoTarballFiles(builds.next), s.packageDirectory)
    if (stale.length > 0) {
      t.diagnostic(`the add exited 0 and kept the earlier files (${stale.slice(0, 3).join(', ')}): the reported defect`)
    } else {
      // A package manager that replaces the files itself: put the earlier files back to make the reported state.
      t.diagnostic('this package manager placed the new files itself; the earlier files are put back to test the repair')
      rmSync(s.packageDirectory, { recursive: true })
      for (const [path, bytes] of tarballContents(builds.earlier)) {
        mkdirSync(dirname(join(s.packageDirectory, path)), { recursive: true })
        writeFileSync(join(s.packageDirectory, path), bytes)
      }
    }
    assert.equal(s.marker(), sha256(builds.next))
    assert.notDeepEqual(module.osoPackageDifferences(module.osoTarballFiles(builds.next), s.packageDirectory), [])
    const kept = s.keep()
    const runs = s.runs()
    const outcome = await module.installOsoPlugin(s.options)
    assertInstalled(module, s, builds.next, 'after the repair')
    assert.equal(outcome, 'replaced')
    assert.equal(s.runs(), runs + 1, 'one CLI run repairs it')
    assert.deepEqual(s.keep(), kept)
    await assertHealthyStart(t, module, s, 'start after the repair')
  })

  test(`${kind}: a failed install throws PLUGIN_INSTALL, leaves no marker and keeps the installed package folder`, { skip, timeout: 240_000 }, async (t) => {
    const module = await treeSupervisor()
    const s = setup(t, kind)
    writeFileSync(s.tarballPath, builds.next)
    assert.equal(await module.installOsoPlugin(s.options), 'installed')
    s.addOther()
    const placed = snapshot(s.packageDirectory)
    const kept = s.keep()
    const failed = async (label, options, reason) => {
      const runs = s.runs()
      await assert.rejects(module.installOsoPlugin(options), (error) => {
        assert.equal(error.code, 'PLUGIN_INSTALL', `${label}: ${String(error)}`)
        assert.match(error.message, reason, label)
        assert.match(error.message, /plugin-install\.log/u, label)
        return true
      }, label)
      assert.equal(s.marker(), null, `${label}: no success marker`)
      assert.deepEqual(snapshot(s.packageDirectory), placed, `${label}: the installed package folder is as it was`)
      assert.deepEqual(readdirSync(s.profile).filter(name => name.startsWith('.os-optics-plugin-replaced-')), [], `${label}: nothing left aside`)
      assert.deepEqual(s.keep(), kept, `${label}: other state kept`)
      return s.runs() - runs
    }
    writeFileSync(s.tarballPath, builds.next.subarray(0, Math.floor(builds.next.length / 2)))
    assert.equal(await failed('a corrupt tarball', s.options, /cannot be read/u), 0, 'the CLI is not run for an unreadable package')
    writeFileSync(s.tarballPath, builds.earlier)
    await failed('a failing CLI', { ...s.options, environment: { ...s.options.environment, OSO_TEST_CLI_FAIL: '1' } }, /failed \(9\)/u)
    // A package of the same name and version that the real installer refuses.
    const refused = kind === 'host'
      ? Object.fromEntries(Object.entries(pluginFiles(PACKAGE, '0.3.0', dshVersion, 'no bundle patch')).filter(([path]) => path !== 'cordis.patch.yml'))
      : { ...pluginFiles(PACKAGE, '0.3.0', dshVersion, 'broken manifest'), 'package.json': '{ "name": "@os-optics/dsh-plugin-os-optics", ' }
    writeFileSync(s.tarballPath, packageTarball(refused))
    assert.ok(await failed(`a package the ${kind === 'host' ? 'plugin manager' : 'package manager'} refuses`, s.options, /failed/u) >= 1)
    // The next start with the good package works, and the one after it runs nothing.
    writeFileSync(s.tarballPath, builds.next)
    const recovered = await module.installOsoPlugin(s.options)
    assert.ok(recovered === 'unchanged' || recovered === 'installed', recovered)
    t.diagnostic(`first start with the good package after the failures: ${recovered}`)
    assertInstalled(module, s, builds.next, 'recovered')
    assert.deepEqual(s.keep(), kept)
    await assertHealthyStart(t, module, s, 'start after recovering')
  })
}

test('host: replacements overlapped with the real plugin manager adding and removing another plugin lose neither change',
  { skip: hostSkip, timeout: 240_000 }, async (t) => {
    const module = await treeSupervisor()
    const s = setup(t, 'host')
    const builds = workbenchBuilds()
    writeFileSync(s.tarballPath, builds.earlier)
    await module.installOsoPlugin(s.options)
    const duration = async (run) => { const started = performance.now(); await run(); return performance.now() - started }
    const { otherSpec: _, other: __, ...kept } = (s.addOther(), s.keep())
    const alone = await duration(async () => {
      const { code, output } = await s.startOther('remove')
      assert.equal(code, 0, output)
    })
    // The other operation starts first, at the same time and at points through the replacement.
    const offsets = [-0.6, -0.3, 0, 0.3, 0.6, 1]
    for (const [index, share] of offsets.entries()) {
      const label = `other operation ${String(Math.round(share * alone))} ms after the replacement`
      const archive = index % 2 === 0 ? builds.next : builds.earlier
      const command = index % 2 === 0 ? 'add' : 'remove'
      writeFileSync(s.tarballPath, archive)
      const after = milliseconds => new Promise(resolve => { setTimeout(resolve, Math.max(0, milliseconds)) })
      const [install, other] = await Promise.allSettled([
        after(-share * alone).then(() => module.installOsoPlugin(s.options)),
        after(share * alone).then(() => s.startOther(command)),
      ])
      assert.equal(install.status, 'fulfilled', `${label}: ${String(install.reason)}`)
      assert.equal(other.value?.code, 0, `${label}: ${other.value?.output ?? String(other.reason)}`)
      assertInstalled(module, s, archive, label)
      const { otherSpec, other: files, ...rest } = s.keep()
      assert.equal(otherSpec !== undefined, command === 'add', `${label}: the other plugin's registration`)
      assert.equal(files !== undefined && 'package.json' in files, command === 'add', `${label}: the other plugin's files`)
      // The plugin manager lists and unlists the other plugin in the bundle order; the rest is as it was.
      const own = bundles => bundles?.filter(name => name !== OTHER)
      assert.deepEqual({ ...rest, bundles: own(rest.bundles) }, { ...kept, bundles: own(kept.bundles) }, `${label}: other state kept`)
      assert.deepEqual(readdirSync(s.profile).filter(name => name.includes('.lock')), [], `${label}: no lock left`)
    }
    await assertHealthyStart(t, module, s, 'start after the overlaps')
    // The runtime reads this module's lock record: one left by a start that is gone holds nothing up.
    const gone = spawnSync(process.execPath, ['-e', '']).pid
    writeFileSync(join(s.profile, 'package.json.lock'), `${String(gone).padStart(12, '0')}\n`)
    s.addOther()
  })
