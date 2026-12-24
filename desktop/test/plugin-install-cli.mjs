/**
 * The `cli` that the plugin-install tests give `installOsoPlugin`. It is started exactly as the app starts the Host
 * CLI (`<node> --expose-internals <this file> plugin --profile desktop add file:<tarball> --offline --ignore-scripts`,
 * cwd = profile), appends its arguments to OSO_TEST_CLI_LOG (so a test can count runs), and then, by
 * OSO_TEST_CLI_MODE:
 *
 * - `host`: runs the real Host CLI (OSO_TEST_HOST_CLI, the desktop Host's `lib/cli.js`) with the same arguments;
 * - `pnpm`: runs the real package manager (OSO_TEST_PNPM, `pnpm.mjs`) as the plugin manager does in the profile:
 *   `plugin --profile desktop <command> <args>` becomes `pnpm <command> <args>`;
 * - `fake`: behaves like the package manager's hoisted linker without running it: it writes the manifest spec and the
 *   lockfile entry for the tarball, and places the tarball's files only when the package folder is absent or holds
 *   another version (the reuse that keeps a same-version rebuild's earlier files). As the plugin manager does, it holds
 *   the profile's `package.json.lock` (the runtime's `withFileLock` protocol) for the whole command, and as the package
 *   manager does, it places every other package of the lockfile whose folder is missing again; it takes the files the
 *   lockfile names from its store, the harder case (the pinned pnpm reads a changed tarball again).
 *
 * To overlap two operations at a known point (fake): OSO_TEST_CLI_GATE=<path> makes the command write `<path>.holding`
 * once it holds the lock and wait for `<path>.release`; OSO_TEST_CLI_FIRST=<tarball> runs `add file:<tarball>` as
 * another operation, once, just before this command takes the lock.
 *
 * OSO_TEST_CLI_FAIL=1 makes it fail without doing anything; OSO_TEST_CLI_BREAK=1 (fake) damages lib/index.js after
 * placing the files, so the installed files never match.
 */
import { spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { integrity, tarballContents } from './plugin-install-support.mjs'

const args = process.argv.slice(2)
if (process.env.OSO_TEST_CLI_LOG !== undefined) appendFileSync(process.env.OSO_TEST_CLI_LOG, `${JSON.stringify(args)}\n`)
if (process.env.OSO_TEST_CLI_FAIL === '1') {
  console.error('test CLI: failing as asked')
  process.exit(9)
}
const mode = process.env.OSO_TEST_CLI_MODE ?? 'fake'

function run(command, commandArgs) {
  const result = spawnSync(command, commandArgs, { stdio: 'inherit', env: process.env })
  if (result.error !== undefined) throw result.error
  process.exit(result.status ?? 1)
}

if (mode === 'host') run(process.execPath, ['--expose-internals', process.env.OSO_TEST_HOST_CLI, ...args])

if (args[0] !== 'plugin' || args[1] !== '--profile' || args[2] !== 'desktop') {
  console.error(`test CLI: unexpected arguments ${JSON.stringify(args)}`)
  process.exit(2)
}
if (mode === 'pnpm') run(process.execPath, [process.env.OSO_TEST_PNPM, ...args.slice(3)])

// fake
const [command, spec, ...flags] = args.slice(3)
if (command !== 'add' || !spec?.startsWith('file:') || flags.join(' ') !== '--offline --ignore-scripts') {
  console.error(`test CLI: unexpected command ${JSON.stringify(args)}`)
  process.exit(2)
}
const tarballPath = spec.slice('file:'.length)
const archive = readFileSync(tarballPath)
let files
try {
  files = tarballContents(archive)
} catch (error) {
  console.error(`test CLI: ${tarballPath} is not a package: ${String(error)}`)
  process.exit(1)
}
const manifest = JSON.parse(files.get('package.json').toString('utf8'))
const profile = process.cwd()
const pause = milliseconds => new Promise(resolve => { setTimeout(resolve, milliseconds) })

const first = process.env.OSO_TEST_CLI_FIRST
if (first !== undefined && !existsSync(`${first}.ran`)) {
  writeFileSync(`${first}.ran`, '')
  const { OSO_TEST_CLI_FIRST: _, ...environment } = process.env
  const other = spawnSync(process.execPath, ['--expose-internals', process.argv[1], 'plugin', '--profile', 'desktop', 'add', `file:${first}`,
    '--offline', '--ignore-scripts'], { stdio: 'inherit', env: environment })
  if (other.status !== 0) throw new Error('test CLI: the other operation failed')
}

// The runtime's withFileLock: exclusive create with the PID; a holder that exited is taken over; 120 s at most.
const lock = join(profile, 'package.json.lock')
for (const deadline = Date.now() + 120_000; ; await pause(20)) {
  try {
    writeFileSync(lock, `${process.pid}\n`, { flag: 'wx' })
    break
  } catch (error) {
    if (!['EEXIST', 'EPERM', 'EACCES'].includes(error.code) || Date.now() > deadline) throw error
  }
  let holder
  try { holder = readFileSync(lock, 'utf8') } catch { continue }
  if (!/^\d+\n$/u.test(holder)) continue
  try { process.kill(Number(holder), 0) } catch (error) { if (error.code === 'ESRCH') rmSync(lock, { force: true }) }
}
process.on('exit', () => { rmSync(lock, { force: true }) })

const gate = process.env.OSO_TEST_CLI_GATE
if (gate !== undefined) {
  writeFileSync(`${gate}.holding`, '')
  for (const deadline = Date.now() + 30_000; !existsSync(`${gate}.release`); await pause(10)) {
    if (Date.now() > deadline) throw new Error('test CLI: the gate never opened')
  }
}

const store = join(process.env.DSH_HOME, 'test-store')
const stored = hash => join(store, `${Buffer.from(hash).toString('hex')}.tgz`)
mkdirSync(store, { recursive: true })
writeFileSync(stored(integrity(archive)), archive)
const lockfile = join(profile, 'pnpm-lock.yaml')
/** name -> {spec, hash, version} */
const packages = new Map()
if (existsSync(lockfile)) {
  for (const [, name, spec, hash, version] of readFileSync(lockfile, 'utf8')
    .matchAll(/^ {2}'(.+?)@(file:.+)':\n {4}resolution: \{integrity: (\S+), tarball: .+\}\n {4}version: (\S+)$/gmu)) {
    packages.set(name, { spec, hash, version })
  }
}
packages.set(manifest.name, { spec, hash: integrity(archive), version: manifest.version })
const profileManifest = JSON.parse(readFileSync(join(profile, 'package.json'), 'utf8'))
profileManifest.dependencies = { ...profileManifest.dependencies, [manifest.name]: spec }
writeFileSync(join(profile, 'package.json'), `${JSON.stringify(profileManifest, null, 2)}\n`)
writeFileSync(lockfile, ["lockfileVersion: '9.0'", '', 'packages:', '',
  ...[...packages].flatMap(([name, item]) => [`  '${name}@${item.spec}':`,
    `    resolution: {integrity: ${item.hash}, tarball: ${item.spec}}`, `    version: ${item.version}`, ''])].join('\n'))
for (const [name, item] of packages) {
  const directory = join(profile, 'node_modules', ...name.split('/'))
  const placed = existsSync(join(directory, 'package.json'))
    ? JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8')).version
    : undefined
  if (placed === item.version || !existsSync(stored(item.hash))) {
    if (name === manifest.name) console.log('Already up to date')
    continue
  }
  rmSync(directory, { recursive: true, force: true })
  for (const [path, bytes] of tarballContents(readFileSync(stored(item.hash)))) {
    mkdirSync(dirname(join(directory, path)), { recursive: true })
    writeFileSync(join(directory, path), bytes)
  }
  if (process.env.OSO_TEST_CLI_BREAK === '1' && name === manifest.name) appendFileSync(join(directory, 'lib', 'index.js'), '// damaged\n')
  console.log(`test CLI: placed ${name}@${item.version}`)
}
