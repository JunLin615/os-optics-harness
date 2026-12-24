/**
 * Workbench plugin installation (patch 0005, `installOsoPlugin` and its helpers in apps/desktop/src/oso-supervisor.ts),
 * run from the series itself with Node's type stripping; no applied tree needed.
 *
 * The defect these tests keep fixed: the app installs the plugin tarball from its payload with the Host CLI's
 * `plugin add`. An upgrade over an earlier build ships a package of the same name and version at the same path, and the
 * package manager's hoisted linker then keeps the earlier package folder while the command succeeds; the app recorded
 * that as installed and never looked again. The install is now trusted only when the installed files equal the
 * tarball's. `plugin-install-cli.mjs` in `fake` mode reproduces the package manager's reuse here; the same scenarios
 * with the real package manager and the real Host CLI are in plugin-install-real.test.mjs.
 *
 * The overlap tests run the install against another plugin operation on the same profile: the stand-in holds the
 * profile's lock as the plugin manager does and puts a missing package back from its store, at a chosen point.
 */
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { chmodSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { gunzipSync, gzipSync } from 'node:zlib'
import { osoProductSource } from '../scripts/lib/apply.mjs'
import { readProduct } from '../scripts/lib/paths.mjs'
import {
  hostEnvironment, integrity, packageTarball, pluginFiles, sha256, snapshot, tarball, tarballContents, writeDesktopProfile,
} from './plugin-install-support.mjs'
import { seriesNewFile, temporaryDirectory } from './support.mjs'

const typeStripping = Boolean(process.features.typescript)
const skip = typeStripping ? false : 'this Node runs no TypeScript (needs type stripping, Node 22.18+ or 23.6+)'
const cliFixture = fileURLToPath(new URL('./plugin-install-cli.mjs', import.meta.url))
const PACKAGE = '@os-optics/dsh-plugin-os-optics'

/** @returns the supervisor module, written from the series into a temporary folder and imported. */
async function supervisorModule(t) {
  const directory = temporaryDirectory(t, 'oso-desktop-plugin-')
  writeFileSync(join(directory, 'oso-supervisor.ts'), seriesNewFile('apps/desktop/src/oso-supervisor.ts'))
  writeFileSync(join(directory, 'oso-product.ts'), osoProductSource(readProduct()))
  return import(pathToFileURL(join(directory, 'oso-supervisor.ts')).href)
}

const digests = files => new Map(Object.entries(files).map(([path, content]) => [path, sha256(Buffer.from(content))]))
const sorted = map => new Map([...map].sort(([left], [right]) => (left < right ? -1 : 1)))

test('osoTarballFiles reads ustar prefixes, pax and GNU long names, non-ASCII names and pax sizes; the first segment is dropped', { skip }, async (t) => {
  const { osoTarballFiles } = await supervisorModule(t)
  const long = `lib/${'d'.repeat(60)}/${'e'.repeat(70)}/${'f'.repeat(90)}.js`
  const files = {
    'package.json': '{"name":"x","version":"1.0.0"}\n',
    'lib/index.js': 'export {}\n',
    'lib/empty.js': '',
    [`lib/${'a'.repeat(80)}/${'b'.repeat(60)}.js`]: 'fits ustar name + prefix\n',
    'lib/光学 Ölçü 😀.js': 'non-ASCII name\n',
  }
  const withLong = { ...files, [long]: 'longer than ustar can hold\n' }
  for (const [format, set] of [['ustar', files], ['pax', withLong], ['gnu', withLong]]) {
    const usable = format === 'ustar' ? Object.fromEntries(Object.entries(set).filter(([path]) => /^[\x20-\x7e]*$/u.test(path))) : set
    assert.deepEqual(sorted(osoTarballFiles(packageTarball(usable, { format }))), sorted(digests(usable)), format)
  }
  assert.deepEqual(sorted(osoTarballFiles(packageTarball(withLong, { format: 'pax', paxSize: true }))), sorted(digests(withLong)), 'pax size records')
  // The package manager drops the first segment whatever it is named.
  const odd = tarball(Object.entries(files).map(([path, content]) => ({ path: `something-else/${path}`, content })))
  assert.deepEqual(sorted(osoTarballFiles(odd)), sorted(digests(files)))
})

test('osoTarballFiles skips folders and links, keeps the last copy of a path, and refuses what is not a package archive', { skip }, async (t) => {
  const { osoTarballFiles } = await supervisorModule(t)
  const archive = tarball([
    { path: 'package/', type: '5' },
    { path: 'package/lib/', type: '5' },
    { path: 'package/lib/index.js', content: 'first\n' },
    { path: 'package/lib/link.js', type: '2', linkname: 'index.js' },
    { path: 'package/lib/index.js', content: 'second\n' },
    { path: 'package/./lib//x.js', content: 'x\n' },
  ])
  assert.deepEqual(sorted(osoTarballFiles(archive)), sorted(digests({ 'lib/index.js': 'second\n', 'lib/x.js': 'x\n' })))

  const good = packageTarball({ 'package.json': '{}', 'lib/index.js': 'x'.repeat(3000) }, { format: 'ustar' })
  const raw = gunzipSync(good)
  const gzip = buffer => gzipSync(buffer)
  const badSum = Buffer.from(raw)
  badSum[0] ^= 1
  assert.throws(() => osoTarballFiles(gzip(badSum)), /checksum/u)
  assert.throws(() => osoTarballFiles(gzip(raw.subarray(0, 512 * 3))), /truncated/u, 'an entry cut short')
  assert.throws(() => osoTarballFiles(good.subarray(0, good.length - 20)), undefined, 'a cut gzip stream')
  assert.throws(() => osoTarballFiles(Buffer.from('not a tarball')), undefined, 'not gzip')
  assert.throws(() => osoTarballFiles(tarball([{ path: 'package/../outside.js', content: 'x' }])), /outside the package/u)
  assert.throws(() => osoTarballFiles(tarball([{ path: 'package/dev', type: '3' }])), /unsupported tar entry type 3/u)
})

test('osoPackageDifferences is empty for the tarball\'s bytes and names every changed, missing and extra file', { skip }, async (t) => {
  const { osoPackageDifferences, osoTarballFiles } = await supervisorModule(t)
  const root = temporaryDirectory(t)
  const files = { 'package.json': '{"version":"0.3.0"}\n', 'lib/index.js': 'new\n', 'lib/client.js': 'client\n', 'lib/empty.js': '' }
  const expected = osoTarballFiles(packageTarball(files))
  const directory = join(root, 'pkg')
  const place = () => {
    rmSync(directory, { recursive: true, force: true })
    for (const [path, content] of Object.entries(files)) {
      mkdirSync(join(directory, path, '..'), { recursive: true })
      writeFileSync(join(directory, path), content)
    }
  }
  place()
  // Dependencies placed inside the package folder are not the package's own files.
  mkdirSync(join(directory, 'node_modules', 'dep'), { recursive: true })
  writeFileSync(join(directory, 'node_modules', 'dep', 'index.js'), 'dep\n')
  assert.deepEqual(osoPackageDifferences(expected, directory), [])
  writeFileSync(join(directory, 'lib', 'index.js'), 'neW\n')
  rmSync(join(directory, 'lib', 'client.js'))
  writeFileSync(join(directory, 'lib', 'old-chunk.js'), 'stale\n')
  assert.deepEqual(osoPackageDifferences(expected, directory).sort(), ['changed lib/index.js', 'extra lib/old-chunk.js', 'missing lib/client.js'])
  place()
  writeFileSync(join(directory, 'lib', 'index.js'), 'new\n\n')
  assert.deepEqual(osoPackageDifferences(expected, directory), ['changed lib/index.js'], 'one more byte')
  const missing = osoPackageDifferences(expected, join(root, 'absent'))
  assert.equal(missing.length, 1)
  assert.match(missing[0], /^no package folder/u)
})

test('osoProfileRecordsTarball needs the manifest spec for this tarball path and the lockfile integrity of its bytes', { skip }, async (t) => {
  const { osoProfileRecordsTarball } = await supervisorModule(t)
  const root = temporaryDirectory(t)
  const profile = join(root, 'profile')
  writeDesktopProfile(profile)
  const tarballPath = join(root, 'payload dir', 'plugins', 'dsh-plugin-os-optics-0.3.0.tgz')
  mkdirSync(join(tarballPath, '..'), { recursive: true })
  const archive = packageTarball({ 'package.json': '{}' })
  writeFileSync(tarballPath, archive)
  const record = (spec, lockIntegrity, extra) => {
    const manifest = JSON.parse(readFileSync(join(profile, 'package.json'), 'utf8'))
    manifest.dependencies = { 'other-plugin': 'file:/elsewhere/other.tgz', [PACKAGE]: spec }
    writeFileSync(join(profile, 'package.json'), JSON.stringify(manifest))
    writeFileSync(join(profile, 'pnpm-lock.yaml'), [
      "lockfileVersion: '9.0'", '', 'packages:', '',
      "  other-plugin@file:../../elsewhere/other.tgz:", `    resolution: {integrity: ${integrity(Buffer.from('other'))}, tarball: file:x}`, '',
      `  '${PACKAGE}@file:../../payload dir/plugins/dsh-plugin-os-optics-0.3.0.tgz':`, extra,
      `    resolution: {integrity: ${lockIntegrity}, tarball: file:../../payload dir/plugins/dsh-plugin-os-optics-0.3.0.tgz}`,
      '    version: 0.3.0', '',
    ].filter(line => line !== undefined).join('\n'))
  }
  record(`file:${tarballPath}`, integrity(archive))
  assert.equal(osoProfileRecordsTarball(profile, tarballPath, archive), true, 'absolute spec')
  record('file:../payload dir/plugins/dsh-plugin-os-optics-0.3.0.tgz', integrity(archive))
  assert.equal(osoProfileRecordsTarball(profile, tarballPath, archive), true, 'spec relative to the profile')
  record(`file:${tarballPath}`, integrity(Buffer.from('an earlier build')))
  assert.equal(osoProfileRecordsTarball(profile, tarballPath, archive), false, 'the lockfile names other bytes')
  record(`file:${join(root, 'Other Place', 'dsh-plugin-os-optics-0.3.0.tgz')}`, integrity(archive))
  assert.equal(osoProfileRecordsTarball(profile, tarballPath, archive), false, 'the app was installed elsewhere')
  record('^0.3.0', integrity(archive))
  assert.equal(osoProfileRecordsTarball(profile, tarballPath, archive), false, 'not a file: spec')
  record(`file:${tarballPath}`, integrity(archive))
  rmSync(join(profile, 'pnpm-lock.yaml'))
  assert.equal(osoProfileRecordsTarball(profile, tarballPath, archive), false, 'no lockfile')
  writeFileSync(join(profile, 'package.json'), '{ not json')
  assert.equal(osoProfileRecordsTarball(profile, tarballPath, archive), false, 'unreadable manifest')
})

/**
 * A synthetic profile with the fake CLI: payload tarball path, Host environment, another plugin and user files.
 * @returns everything a scenario needs.
 */
function fakeSetup(t) {
  const root = temporaryDirectory(t, 'oso-desktop-plugin-flow-')
  const { environment, dshHome, profile } = hostEnvironment(root)
  writeDesktopProfile(profile)
  const tarballPath = join(root, 'Program Files', 'OS Optics', 'resources', 'payload', 'plugins', 'dsh-plugin-os-optics-0.3.0.tgz')
  mkdirSync(join(tarballPath, '..'), { recursive: true })
  const cliLog = join(root, 'cli-runs.jsonl')
  writeFileSync(cliLog, '')
  const logDirectory = join(root, 'userData', 'logs')
  // The user's own state, which the install must leave as it is.
  const other = join(profile, 'node_modules', '@oso-test', 'other-plugin')
  mkdirSync(join(other, 'lib'), { recursive: true })
  writeFileSync(join(other, 'package.json'), '{"name":"@oso-test/other-plugin","version":"1.0.0"}\n')
  writeFileSync(join(other, 'lib', 'index.js'), 'export const other = true\n')
  writeFileSync(join(profile, 'cordis.patch.yml'), '[]\n# user layer\n- id: dummy-setting\n  config: {model: dummy}\n')
  writeFileSync(join(dshHome, '.credentials.yaml'), 'records:\n  dummy: {secret: not-a-real-key}\n')
  mkdirSync(join(root, 'workspace'), { recursive: true })
  writeFileSync(join(root, 'workspace', 'design.json'), '{"lens": 1}\n')
  const keep = () => ({
    other: snapshot(other),
    overlay: sha256(readFileSync(join(profile, 'cordis.patch.yml'))),
    workspaceYaml: sha256(readFileSync(join(profile, 'pnpm-workspace.yaml'))),
    credentials: sha256(readFileSync(join(dshHome, '.credentials.yaml'))),
    workspace: snapshot(join(root, 'workspace')),
  })
  const options = {
    profile, tarball: tarballPath, node: process.execPath, cli: cliFixture, logDirectory,
    environment: { ...environment, OSO_TEST_CLI_MODE: 'fake', OSO_TEST_CLI_LOG: cliLog },
  }
  const runs = () => readFileSync(cliLog, 'utf8').split('\n').filter(Boolean).length
  const packageDirectory = join(profile, 'node_modules', ...PACKAGE.split('/'))
  const marker = () => (existsSync(join(profile, '.os-optics-plugin.sha256')) ? readFileSync(join(profile, '.os-optics-plugin.sha256'), 'utf8').trim() : null)
  return { root, profile, tarballPath, options, runs, keep, packageDirectory, marker, logDirectory }
}

const OLD = { ...pluginFiles(PACKAGE, '0.3.0', '0.3.0-rc.2', 'earlier candidate'), 'lib/old-chunk.js': 'export const stale = true\n' }
const NEW = pluginFiles(PACKAGE, '0.3.0', '0.3.0-rc.2', 'new build with more code')

test('a first install runs the CLI once and records the verified digest; a healthy start then runs nothing', { skip }, async (t) => {
  const { installOsoPlugin, osoPackageDifferences, osoTarballFiles } = await supervisorModule(t)
  const s = fakeSetup(t)
  const archive = packageTarball(NEW)
  writeFileSync(s.tarballPath, archive)
  assert.equal(await installOsoPlugin(s.options), 'installed')
  assert.equal(s.runs(), 1)
  assert.equal(s.marker(), sha256(archive))
  assert.deepEqual(osoPackageDifferences(osoTarballFiles(archive), s.packageDirectory), [])
  const before = snapshot(s.profile)
  const started = performance.now()
  assert.equal(await installOsoPlugin(s.options), 'unchanged')
  const elapsed = performance.now() - started
  assert.equal(s.runs(), 1, 'no CLI run on a healthy start')
  assert.deepEqual(snapshot(s.profile), before, 'a healthy start changes nothing in the profile')
  assert.ok(elapsed < 1000, `a healthy start is quick (${elapsed.toFixed(0)} ms)`)
  // A missing marker alone is no reason to install again; it is written back.
  rmSync(join(s.profile, '.os-optics-plugin.sha256'))
  assert.equal(await installOsoPlugin(s.options), 'unchanged')
  assert.equal(s.runs(), 1)
  assert.equal(s.marker(), sha256(archive))
})

test('an upgrade to a rebuilt package of the same name, version and path ends with the new files, once', { skip }, async (t) => {
  const { installOsoPlugin, osoPackageDifferences, osoTarballFiles } = await supervisorModule(t)
  const s = fakeSetup(t)
  writeFileSync(s.tarballPath, packageTarball(OLD))
  assert.equal(await installOsoPlugin(s.options), 'installed')
  const kept = s.keep()
  const archive = packageTarball(NEW)
  writeFileSync(s.tarballPath, archive)
  const outcome = await installOsoPlugin(s.options)
  assert.deepEqual(osoPackageDifferences(osoTarballFiles(archive), s.packageDirectory), [], 'the new build\'s files are installed')
  assert.equal(outcome, 'replaced')
  assert.equal(s.runs(), 2, 'one CLI run for the upgrade')
  assert.equal(existsSync(join(s.packageDirectory, 'lib', 'old-chunk.js')), false, 'the earlier build\'s own file is gone')
  assert.equal(readFileSync(join(s.packageDirectory, 'lib', 'index.js'), 'utf8'), NEW['lib/index.js'])
  assert.equal(s.marker(), sha256(archive))
  assert.deepEqual(s.keep(), kept, 'other plugins, settings, credentials and the workspace are byte-identical')
  assert.deepEqual(readdirSync(s.profile).filter(name => name.startsWith('.os-optics-plugin-replaced-')), [])
  assert.equal(await installOsoPlugin(s.options), 'unchanged')
  assert.equal(s.runs(), 2)
  const log = readFileSync(join(s.logDirectory, 'plugin-install.log'), 'utf8')
  assert.match(log, /installed files differ: changed lib\/index\.js/u)
  assert.match(log, /verified: the installed files equal the package/u)
})

test('a profile whose marker already names the new package over the earlier files is repaired at a normal start', { skip }, async (t) => {
  const { installOsoPlugin, osoPackageDifferences, osoTarballFiles } = await supervisorModule(t)
  const s = fakeSetup(t)
  writeFileSync(s.tarballPath, packageTarball(OLD))
  await installOsoPlugin(s.options)
  // What the earlier code left: the add ran, the package manager kept the earlier folder, the marker took the digest.
  const archive = packageTarball(NEW)
  writeFileSync(s.tarballPath, archive)
  const add = spawnSync(process.execPath, ['--expose-internals', cliFixture, 'plugin', '--profile', 'desktop',
    'add', `file:${s.tarballPath}`, '--offline', '--ignore-scripts'], { cwd: s.profile, env: s.options.environment, encoding: 'utf8' })
  assert.equal(add.status, 0, add.stderr)
  writeFileSync(join(s.profile, '.os-optics-plugin.sha256'), `${sha256(archive)}\n`)
  assert.notDeepEqual(osoPackageDifferences(osoTarballFiles(archive), s.packageDirectory), [], 'poisoned: the marker names the new build over the earlier files')
  const kept = s.keep()
  const runs = s.runs()
  const outcome = await installOsoPlugin(s.options)
  assert.deepEqual(osoPackageDifferences(osoTarballFiles(archive), s.packageDirectory), [], 'the new build\'s files are installed')
  assert.equal(outcome, 'replaced')
  assert.equal(s.runs(), runs + 1)
  assert.equal(s.marker(), sha256(archive))
  assert.deepEqual(s.keep(), kept)
  assert.equal(await installOsoPlugin(s.options), 'unchanged')
  assert.equal(s.runs(), runs + 1)
})

test('right files with a manifest or lockfile that names another archive run one add, not a replacement', { skip }, async (t) => {
  const { installOsoPlugin } = await supervisorModule(t)
  const s = fakeSetup(t)
  const archive = packageTarball(NEW)
  writeFileSync(s.tarballPath, archive)
  await installOsoPlugin(s.options)
  const lock = readFileSync(join(s.profile, 'pnpm-lock.yaml'), 'utf8')
  writeFileSync(join(s.profile, 'pnpm-lock.yaml'), lock.replace(integrity(archive), integrity(Buffer.from('a failed tarball'))))
  assert.equal(await installOsoPlugin(s.options), 'installed')
  assert.equal(s.runs(), 2)
  assert.equal(readFileSync(join(s.profile, 'pnpm-lock.yaml'), 'utf8'), lock)
  // The same build installed at another path: the manifest named the earlier path.
  const moved = join(s.root, 'Other Place', 'OS Optics', 'dsh-plugin-os-optics-0.3.0.tgz')
  mkdirSync(join(moved, '..'), { recursive: true })
  writeFileSync(moved, archive)
  assert.equal(await installOsoPlugin({ ...s.options, tarball: moved }), 'installed')
  assert.equal(JSON.parse(readFileSync(join(s.profile, 'package.json'), 'utf8')).dependencies[PACKAGE], `file:${moved}`)
  assert.equal(await installOsoPlugin({ ...s.options, tarball: moved }), 'unchanged')
  assert.equal(s.runs(), 3)
})

test('a failing CLI gives PLUGIN_INSTALL naming the log, leaves no marker and puts the earlier package folder back', { skip }, async (t) => {
  const { installOsoPlugin } = await supervisorModule(t)
  const s = fakeSetup(t)
  writeFileSync(s.tarballPath, packageTarball(OLD))
  await installOsoPlugin(s.options)
  const earlier = snapshot(s.packageDirectory)
  const kept = s.keep()
  writeFileSync(s.tarballPath, packageTarball(NEW))
  for (const [variable, reason] of [['OSO_TEST_CLI_FAIL', /failed \(9\)/u], ['OSO_TEST_CLI_BREAK', /the installed files differ from the package/u]]) {
    await assert.rejects(installOsoPlugin({ ...s.options, environment: { ...s.options.environment, [variable]: '1' } }), (error) => {
      assert.equal(error.code, 'PLUGIN_INSTALL')
      assert.match(error.message, reason)
      assert.ok(error.message.includes(join(s.logDirectory, 'plugin-install.log')), error.message)
      return true
    }, variable)
    assert.equal(s.marker(), null, `${variable}: no success marker`)
    assert.deepEqual(snapshot(s.packageDirectory), earlier, `${variable}: the earlier package folder is back exactly`)
    assert.deepEqual(readdirSync(s.profile).filter(name => name.startsWith('.os-optics-plugin-')), [], `${variable}: no folder left aside`)
    assert.deepEqual(s.keep(), kept)
  }
  // The next start with a working CLI installs the new build.
  assert.equal(await installOsoPlugin(s.options), 'replaced')
  assert.equal(readFileSync(join(s.packageDirectory, 'lib', 'index.js'), 'utf8'), NEW['lib/index.js'])
})

test('an unreadable package or a Host CLI that cannot start gives PLUGIN_INSTALL and no marker', { skip }, async (t) => {
  const { installOsoPlugin } = await supervisorModule(t)
  const s = fakeSetup(t)
  const archive = packageTarball(NEW)
  writeFileSync(s.tarballPath, archive)
  await installOsoPlugin(s.options)
  const placed = snapshot(s.packageDirectory)
  for (const bytes of [archive.subarray(0, 100), Buffer.from('not a tarball')]) {
    writeFileSync(s.tarballPath, bytes)
    await assert.rejects(installOsoPlugin(s.options), error => error.code === 'PLUGIN_INSTALL' && /cannot be read/u.test(error.message))
    assert.equal(s.marker(), null)
    assert.equal(s.runs(), 1, 'the CLI is not run for an unreadable package')
    assert.deepEqual(snapshot(s.packageDirectory), placed)
  }
  rmSync(s.tarballPath)
  await assert.rejects(installOsoPlugin(s.options), error => error.code === 'PLUGIN_INSTALL')
  writeFileSync(s.tarballPath, packageTarball(OLD))
  await assert.rejects(installOsoPlugin({ ...s.options, node: join(s.root, 'no-such-electron') }),
    error => error.code === 'PLUGIN_INSTALL' && /Host CLI did not start/u.test(error.message))
  assert.equal(s.marker(), null)
  assert.deepEqual(snapshot(s.packageDirectory), placed, 'the earlier folder is back')
})

test('a folder left aside by an interrupted replacement is removed at the next start', { skip }, async (t) => {
  const { installOsoPlugin } = await supervisorModule(t)
  const s = fakeSetup(t)
  const archive = packageTarball(NEW)
  writeFileSync(s.tarballPath, archive)
  await installOsoPlugin(s.options)
  // Interrupted after moving the package folder aside, before the add placed the new one.
  cpSync(s.packageDirectory, join(s.profile, '.os-optics-plugin-replaced-0badc0de'), { recursive: true })
  // Somebody's own folder with a similar name.
  mkdirSync(join(s.profile, '.os-optics-plugin-replaced-notes'))
  rmSync(s.packageDirectory, { recursive: true })
  assert.equal(await installOsoPlugin(s.options), 'installed')
  assert.deepEqual(readdirSync(s.profile).filter(name => name.startsWith('.os-optics-plugin-replaced-')), ['.os-optics-plugin-replaced-notes'])
  assert.equal(s.marker(), sha256(archive))
  assert.equal(resolve(s.packageDirectory), resolve(join(s.profile, 'node_modules', '@os-optics', 'dsh-plugin-os-optics')))
  assert.deepEqual([...tarballContents(archive).keys()].sort(), Object.keys(snapshot(s.packageDirectory)).sort())
})

const unreadableSkip = skip || (process.platform === 'win32' ? 'POSIX file modes' : process.getuid?.() === 0 ? 'root reads any file' : false)

test('an installed file that cannot be read is a difference, and a normal start replaces the package', { skip: unreadableSkip }, async (t) => {
  const { installOsoPlugin, osoPackageDifferences, osoTarballFiles } = await supervisorModule(t)
  const s = fakeSetup(t)
  writeFileSync(s.tarballPath, packageTarball(OLD))
  assert.equal(await installOsoPlugin(s.options), 'installed')
  const locked = join(s.packageDirectory, 'lib', 'index.js')
  chmodSync(locked, 0o000)
  t.after(() => { try { chmodSync(locked, 0o644) } catch { /* replaced */ } })
  const archive = packageTarball(NEW)
  writeFileSync(s.tarballPath, archive)
  assert.ok(osoPackageDifferences(osoTarballFiles(archive), s.packageDirectory).some(d => /^unreadable lib\/index\.js \(EACCES\)$/u.test(d)))
  const kept = s.keep()
  assert.equal(await installOsoPlugin(s.options), 'replaced')
  assert.deepEqual(osoPackageDifferences(osoTarballFiles(archive), s.packageDirectory), [], 'the new build\'s files are installed')
  assert.equal(s.marker(), sha256(archive))
  assert.deepEqual(s.keep(), kept)
})

const OTHER = '@oso-test/second-plugin'

/** An installed earlier build, the new build at its path, and a second plugin's tarball for another operation to add. */
async function overlapSetup(t, installOsoPlugin) {
  const s = fakeSetup(t)
  writeFileSync(s.tarballPath, packageTarball(OLD))
  await installOsoPlugin(s.options)
  const kept = s.keep()
  const archive = packageTarball(NEW)
  writeFileSync(s.tarballPath, archive)
  const other = join(s.root, 'second-plugin-1.0.0.tgz')
  const otherFiles = pluginFiles(OTHER, '1.0.0', '0.3.0-rc.2', 'second')
  writeFileSync(other, packageTarball(otherFiles))
  const asides = () => readdirSync(s.profile).filter(name => name.startsWith('.os-optics-plugin-replaced-'))
  const gate = join(s.root, 'gate')
  /** Another operation, started as the app starts the CLI; it stops at the gate once it holds the lock. */
  const startOther = async () => {
    const child = spawn(process.execPath, ['--expose-internals', cliFixture, 'plugin', '--profile', 'desktop', 'add', `file:${other}`,
      '--offline', '--ignore-scripts'], { cwd: s.profile, env: { ...s.options.environment, OSO_TEST_CLI_GATE: gate }, stdio: ['ignore', 'ignore', 'inherit'] })
    const exit = once(child, 'exit')
    t.after(() => { child.kill('SIGKILL') })
    await reached(() => existsSync(`${gate}.holding`))
    return { child, exit }
  }
  /** Everything both operations wanted is there, and nothing else is left. */
  const assertBoth = (message) => {
    assert.deepEqual(snapshot(s.packageDirectory), Object.fromEntries(Object.entries(NEW).map(([path, text]) => [path, sha256(Buffer.from(text))]).sort()), `${message}: the new build`)
    assert.deepEqual(snapshot(join(s.profile, 'node_modules', ...OTHER.split('/'))),
      Object.fromEntries(Object.entries(otherFiles).map(([path, text]) => [path, sha256(Buffer.from(text))]).sort()), `${message}: the other plugin's files`)
    const dependencies = JSON.parse(readFileSync(join(s.profile, 'package.json'), 'utf8')).dependencies
    assert.deepEqual(dependencies, { [PACKAGE]: `file:${s.tarballPath}`, [OTHER]: `file:${other}` }, message)
    assert.deepEqual(s.keep(), kept, message)
    assertClean(message)
  }
  const assertClean = (message) => {
    assert.equal(s.marker(), sha256(archive), message)
    assert.deepEqual(asides(), [], `${message}: nothing left aside`)
    assert.deepEqual(readdirSync(s.profile).filter(name => name.includes('.lock')), [], `${message}: no lock left`)
  }
  return { ...s, archive, other, asides, gate, startOther, assertBoth, assertClean }
}

/** Wait for a condition another process brings about. */
async function reached(condition) {
  for (const deadline = Date.now() + 20_000; !condition(); await new Promise(resolve => { setTimeout(resolve, 10) })) {
    assert.ok(Date.now() < deadline, String(condition))
  }
}

test('a replacement waits for a plugin operation that is running on the profile; both changes are kept', { skip }, async (t) => {
  const { installOsoPlugin } = await supervisorModule(t)
  const s = await overlapSetup(t, installOsoPlugin)
  const placed = snapshot(s.packageDirectory)
  const { exit } = await s.startOther()
  const install = installOsoPlugin(s.options)
  install.catch(() => {})
  await new Promise(resolve => { setTimeout(resolve, 300) })
  assert.deepEqual(snapshot(s.packageDirectory), placed, 'the package folder stays in place while the other operation runs')
  writeFileSync(`${s.gate}.release`, '')
  assert.deepEqual(await exit, [0, null])
  assert.equal(await install, 'replaced')
  s.assertBoth('after both')
  const runs = s.runs()
  assert.equal(await installOsoPlugin(s.options), 'unchanged')
  assert.equal(s.runs(), runs)
})

test('an operation that runs between the move and the add, and puts the earlier files back, does not fail the start', { skip }, async (t) => {
  const { installOsoPlugin } = await supervisorModule(t)
  const s = await overlapSetup(t, installOsoPlugin)
  const before = s.runs()
  assert.equal(await installOsoPlugin({ ...s.options, environment: { ...s.options.environment, OSO_TEST_CLI_FIRST: s.other } }), 'replaced')
  s.assertBoth('after both')
  assert.equal(s.runs() - before, 3, 'the add, the other operation, the add again')
})

test('two starts on one profile leave each other\'s backup alone and both end with the new files', { skip }, async (t) => {
  const { installOsoPlugin } = await supervisorModule(t)
  const s = await overlapSetup(t, installOsoPlugin)
  const first = installOsoPlugin({ ...s.options, environment: { ...s.options.environment, OSO_TEST_CLI_GATE: s.gate } })
  first.catch(() => {})
  await reached(() => existsSync(`${s.gate}.holding`))
  const [backup] = s.asides()
  assert.match(backup, new RegExp(`^\\.os-optics-plugin-replaced-${String(process.pid)}-[0-9a-f]{8}$`, 'u'))
  const second = installOsoPlugin(s.options)
  second.catch(() => {})
  await new Promise(resolve => { setTimeout(resolve, 200) })
  assert.deepEqual(s.asides(), [backup], 'the backup in use stays')
  writeFileSync(`${s.gate}.release`, '')
  assert.equal(await first, 'replaced')
  assert.ok(['unchanged', 'installed'].includes(await second))
  s.assertClean('after both starts')
  assert.equal(readFileSync(join(s.packageDirectory, 'lib', 'index.js'), 'utf8'), NEW['lib/index.js'])
})

test('a backup whose owner still runs stays; one of a stopped start is removed', { skip }, async (t) => {
  const { installOsoPlugin } = await supervisorModule(t)
  const s = await overlapSetup(t, installOsoPlugin)
  const running = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
  t.after(() => { running.kill('SIGKILL') })
  const gone = spawnSync(process.execPath, ['-e', '']).pid
  const names = [running.pid, gone, process.pid].map(pid => `.os-optics-plugin-replaced-${String(pid)}-0badc0de`)
  for (const name of names) mkdirSync(join(s.profile, name))
  assert.equal(await installOsoPlugin(s.options), 'replaced')
  assert.deepEqual(s.asides(), [names[0]])
})

test('a start killed in the middle of a replacement blocks nothing: the next one installs', { skip }, async (t) => {
  const module = await supervisorModule(t)
  const s = await overlapSetup(t, module.installOsoPlugin)
  const source = join(s.root, 'start.mjs')
  const supervisor = join(s.root, 'module')
  mkdirSync(supervisor)
  writeFileSync(join(supervisor, 'oso-supervisor.ts'), seriesNewFile('apps/desktop/src/oso-supervisor.ts'))
  writeFileSync(join(supervisor, 'oso-product.ts'), osoProductSource(readProduct()))
  const options = { ...s.options, environment: { ...s.options.environment, OSO_TEST_CLI_GATE: s.gate } }
  writeFileSync(source, `const { installOsoPlugin } = await import(${JSON.stringify(pathToFileURL(join(supervisor, 'oso-supervisor.ts')).href)})
await installOsoPlugin(${JSON.stringify(options)})\n`)
  const start = spawn(process.execPath, [source], { stdio: 'ignore' })
  const exit = once(start, 'exit')
  await reached(() => existsSync(`${s.gate}.holding`))
  const holder = Number(readFileSync(join(s.profile, 'package.json.lock'), 'utf8'))
  assert.notEqual(holder, start.pid, 'the command holds the lock, not the start')
  assert.equal(s.asides().length, 1)
  assert.equal(existsSync(s.packageDirectory), false, 'moved aside, not yet replaced')
  start.kill('SIGKILL')
  process.kill(holder, 'SIGKILL')
  await exit
  assert.equal(await module.installOsoPlugin(s.options), 'installed')
  s.assertClean('after the next start')
  assert.equal(readFileSync(join(s.packageDirectory, 'lib', 'index.js'), 'utf8'), NEW['lib/index.js'])
})

test('a lock left by a crash is taken over, also when its PID now belongs to another process or was never written', { skip }, async (t) => {
  const { installOsoPlugin } = await supervisorModule(t)
  const s = await overlapSetup(t, installOsoPlugin)
  const running = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
  t.after(() => { running.kill('SIGKILL') })
  const gone = spawnSync(process.execPath, ['-e', '']).pid
  const lock = join(s.profile, 'package.json.lock')
  const records = {
    'an operation that is gone': `${String(gone)}\n`,
    'a start that is gone': `${String(gone).padStart(12, '0')}\n`,
    'a start whose PID was given to another process': `${String(running.pid).padStart(12, '0')}\n`,
    'a start with this process\'s PID': `${String(process.pid).padStart(12, '0')}\n`,
    'a holder that stopped before it wrote its PID': '',
  }
  let build = 0
  for (const [label, record] of Object.entries(records)) {
    const archive = packageTarball({ ...NEW, 'lib/index.js': `export const build = ${String(++build)}\n` })
    writeFileSync(s.tarballPath, archive)
    writeFileSync(lock, record)
    // A taker that stopped as well.
    writeFileSync(`${lock}.takeover-${sha256(Buffer.from(record)).slice(0, 16)}`, `${String(gone)}\n`)
    assert.equal(await installOsoPlugin({ ...s.options, lockWaitMs: 10_000, lockStuckMs: 200 }), 'replaced', label)
    assert.equal(s.marker(), sha256(archive), label)
    assert.deepEqual(readdirSync(s.profile).filter(name => name.includes('.lock')), [], `${label}: no lock or claim left`)
  }
})

test('an operation that does not finish gives PLUGIN_INSTALL and keeps its lock; the profile is untouched', { skip }, async (t) => {
  const { installOsoPlugin } = await supervisorModule(t)
  const s = await overlapSetup(t, installOsoPlugin)
  const placed = snapshot(s.packageDirectory)
  const { child, exit } = await s.startOther()
  const runs = s.runs()
  // Longer than the stuck bound: a running operation's lock is never taken, however long it runs.
  await assert.rejects(installOsoPlugin({ ...s.options, lockWaitMs: 600, lockStuckMs: 100 }),
    error => error.code === 'PLUGIN_INSTALL' && /another plugin operation still holds .*package\.json\.lock/u.test(error.message))
  assert.equal(readFileSync(join(s.profile, 'package.json.lock'), 'utf8'), `${String(child.pid)}\n`)
  assert.deepEqual(snapshot(s.packageDirectory), placed)
  assert.deepEqual(s.asides(), [])
  assert.equal(s.runs(), runs, 'no command ran')
  assert.equal(s.marker(), null)
  writeFileSync(`${s.gate}.release`, '')
  await exit
  assert.equal(await installOsoPlugin(s.options), 'replaced')
  s.assertBoth('the next start')
})

test('a healthy start needs no lock, even while another operation holds it', { skip }, async (t) => {
  const { installOsoPlugin } = await supervisorModule(t)
  const s = await overlapSetup(t, installOsoPlugin)
  await installOsoPlugin(s.options)
  const { exit } = await s.startOther()
  const runs = s.runs()
  assert.equal(await installOsoPlugin({ ...s.options, lockWaitMs: 0 }), 'unchanged')
  assert.equal(s.runs(), runs)
  writeFileSync(`${s.gate}.release`, '')
  await exit
  s.assertBoth('after the other operation')
})
