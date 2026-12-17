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
 *   another version (the reuse that keeps a same-version rebuild's earlier files).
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
const profileManifest = JSON.parse(readFileSync(join(profile, 'package.json'), 'utf8'))
profileManifest.dependencies = { ...profileManifest.dependencies, [manifest.name]: spec }
writeFileSync(join(profile, 'package.json'), `${JSON.stringify(profileManifest, null, 2)}\n`)
writeFileSync(join(profile, 'pnpm-lock.yaml'), [
  "lockfileVersion: '9.0'", '', 'packages:', '',
  `  '${manifest.name}@${spec}':`,
  `    resolution: {integrity: ${integrity(archive)}, tarball: ${spec}}`,
  `    version: ${manifest.version}`, '',
].join('\n'))
const directory = join(profile, 'node_modules', ...manifest.name.split('/'))
const placed = existsSync(join(directory, 'package.json'))
  ? JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8')).version
  : undefined
if (placed !== manifest.version) {
  rmSync(directory, { recursive: true, force: true })
  for (const [path, bytes] of files) {
    mkdirSync(dirname(join(directory, path)), { recursive: true })
    writeFileSync(join(directory, path), bytes)
  }
  if (process.env.OSO_TEST_CLI_BREAK === '1') appendFileSync(join(directory, 'lib', 'index.js'), '// damaged\n')
  console.log(`test CLI: placed ${manifest.name}@${manifest.version}`)
} else {
  console.log('Already up to date')
}
