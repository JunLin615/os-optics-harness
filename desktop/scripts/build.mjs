#!/usr/bin/env node
/**
 * Build the OS Optics desktop app (spec D3 interface).
 *
 *   node desktop/scripts/build.mjs --target <win-x64|darwin-arm64|darwin-x64|linux-x64> --payload <portable bundle dir>
 *     --version <product version> --out <dir> [--unsigned] [--interim-payload] [--upstream <local clone or git URL>]
 *     [--work <parent dir>] [--keep-work]
 *
 * Steps: check the payload (the extracted portable bundle of --version for --target, its files equal to its
 * SHA256SUMS; on Windows also the installed path budget); check the pin against dsh/package.json; export the pinned
 * upstream tag (`git archive`) into a new work folder; apply desktop/patches, the product files and desktop/brand;
 * install the upstream workspace with its own pnpm (frozen lockfile); run the upstream packager for the target with
 * the payload; check that the payload copy inside the packaged app still matches SHA256SUMS; copy the artifact to `<out>/OSO-<version>-<target>(-setup.exe|.dmg|.AppImage)` and write
 * `<out>/desktop-build-info.json`.
 *
 * The work folder is a new `oso-desktop-build-XXXXXX` inside --work (default: the system temporary folder). Only that
 * folder is removed, after a successful build without --keep-work; a failed build keeps it.
 *
 * --interim-payload admits a hand-assembled payload labelled INTERIM-PAYLOAD.txt (smoke builds before the real bundle
 * exists): its version and SHA256SUMS are not checked, the artifact is named `OSO-<version>-<target>-interim…` and
 * the build info says interim. Release builds never pass it.
 *
 * A payload that is not release grade (build-info.json release_grade is not true: the Agent's --dev bundle) makes a
 * development app named `OSO-<version>-dev-<target>…`, recorded as `dev: true` (lib/targets.mjs desktopArtifact): no
 * app built in a dev run, a desktop candidate or a selected platform alike, can be taken for a release artifact.
 * The packager gets the product version as OSO_DESKTOP_VERSION: the app's own version (app.getVersion(), installer,
 * Info.plist, AppImage metadata) is the product's; the bundled DeepSeek Harness runtime keeps its own.
 *
 * Only unsigned builds are wired: signing, notarization and an OS Optics update feed need credentials and a
 * release decision this repository does not have. Each target builds on its own OS (the upstream Windows packager
 * runs PowerShell and NSIS, macOS needs hdiutil/codesign); the Linux AppImage is a build and behaviour smoke and is
 * not a release target.
 */
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, createReadStream, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative, resolve, sep } from 'node:path'
import { parseArgs } from 'node:util'
import { applyDesktop } from './lib/apply.mjs'
import { BUILD_INFO_SCHEMA, desktopDirectory, harnessRoot, readProduct } from './lib/paths.mjs'
import { checkPinTree, requireConsistentPin } from './lib/pin.mjs'
import {
  packagedPayloadDirectories, payloadProblems, payloadRecord, readPayload, skippedNameProblems, sumsProblems, verifyPayloadSums,
} from './lib/payload.mjs'
import { packagerEnvironment } from './lib/packager.mjs'
import { desktopArtifact, requireTarget } from './lib/targets.mjs'
import { exportUpstream } from './lib/upstream.mjs'
import { deepestRelativePath, windowsBudgetProblem, windowsPathBudget } from './lib/windows-paths.mjs'
import { withWorkDirectory } from './lib/work.mjs'

const VERSION_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/

function fail(message, code = 1) {
  console.error(`desktop build: ${message}`)
  process.exit(code)
}

function run(command, args, options) {
  console.log(`desktop build: $ ${command} ${args.join(' ')}`)
  const result = spawnSync(command, args, { stdio: 'inherit', shell: process.platform === 'win32', ...options })
  if (result.error !== undefined) throw result.error
  if (result.status !== 0) throw new Error(`${command} ${args.join(' ')} exited with ${result.status ?? result.signal}`)
}

/** @returns the command prefix that runs exactly the pinned pnpm. */
function pinnedPnpm(version) {
  const corepack = spawnSync('corepack', ['--version'], { encoding: 'utf8', shell: process.platform === 'win32' })
  if (corepack.status === 0) return { command: 'corepack', prefix: [`pnpm@${version}`] }
  return { command: 'npx', prefix: ['--yes', `pnpm@${version}`] }
}

async function sha256File(path) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest('hex')
}

const { values } = parseArgs({
  options: {
    target: { type: 'string' }, payload: { type: 'string' }, version: { type: 'string' }, out: { type: 'string' },
    unsigned: { type: 'boolean', default: false }, upstream: { type: 'string' }, work: { type: 'string' },
    'keep-work': { type: 'boolean', default: false }, 'interim-payload': { type: 'boolean', default: false },
  },
})
for (const name of ['target', 'payload', 'version', 'out']) {
  if (values[name] === undefined) fail(`--${name} is required (see the header of desktop/scripts/build.mjs)`, 2)
}
let target
try { target = requireTarget(values.target) } catch (error) { fail(error.message, 2) }
if (!values.unsigned) {
  fail('signed desktop builds are not wired: signing, notarization and an OS Optics update feed need credentials and a '
    + 'release decision this repository does not have; pass --unsigned', 2)
}
if (process.platform !== target.platform) fail(`${values.target} builds on ${target.platform} hosts only (this host is ${process.platform})`, 2)
if (!VERSION_PATTERN.test(values.version)) fail(`--version ${JSON.stringify(values.version)} is not a semantic version`, 2)
const interim = values['interim-payload']
const desktop = desktopDirectory()
const product = readProduct(desktop)
const payloadDirectory = resolve(values.payload)
let payload
try { payload = readPayload(payloadDirectory) } catch (error) { fail(`--payload: ${error.message}`, 2) }
const problems = payloadProblems(payload, { version: values.version, target: values.target, interim })
if (problems.length > 0) fail(`--payload ${payloadDirectory}:\n  ${problems.join('\n  ')}`, 2)
const { artifact, dev } = desktopArtifact(product, values.version, values.target, payload, { interim })
let sums
if (!interim) {
  console.log(`desktop build: checking ${payloadDirectory} against its SHA256SUMS`)
  sums = await verifyPayloadSums(payloadDirectory)
  const mismatch = [...sumsProblems(sums), ...skippedNameProblems(payloadDirectory)]
  if (mismatch.length > 0) fail(`--payload ${payloadDirectory}:\n  ${mismatch.join('\n  ')}`, 2)
}
const windows = target.platform === 'win32'
const payloadDeepest = windows ? deepestRelativePath(payloadDirectory) : undefined
if (windows) {
  const problem = windowsBudgetProblem(windowsPathBudget(product, { payload: payloadDeepest }))
  if (problem !== undefined) fail(problem, 2)
}

const out = resolve(values.out)
const workParent = values.work === undefined ? tmpdir() : resolve(values.work)
try {
  await withWorkDirectory(workParent, values['keep-work'], async (work) => {
    const tree = join(work, 'upstream')
    const pin = requireConsistentPin(desktop, harnessRoot(desktop))
    exportUpstream(pin, tree, values.upstream ?? process.env.OSO_DESKTOP_UPSTREAM_GIT)
    const pinProblems = checkPinTree(pin, tree)
    if (pinProblems.length > 0) throw new Error(pinProblems.join('\n'))
    const applied = applyDesktop(tree, desktop, pin)
    console.log(`desktop build: applied ${applied.patches.length} patches and ${applied.brand_files} brand files to ${pin.tag}`)

    const pnpm = pinnedPnpm(pin.pnpm)
    const environment = packagerEnvironment(process.env, { work, pin, product, payload: payloadDirectory, version: values.version })
    run(pnpm.command, [...pnpm.prefix, 'install', '--frozen-lockfile'], { cwd: tree, env: environment })
    run(pnpm.command, [...pnpm.prefix, '--dir', join(tree, 'apps', 'desktop'), 'exec', 'tsx', 'scripts/package-target.ts', target.upstream, '--unsigned'],
      { cwd: tree, env: environment })

    const artifacts = join(tree, 'apps', 'desktop', '.desktop-build', 'targets', target.upstream, 'unsigned-artifacts')
    const built = readdirSync(artifacts).filter(name => name.endsWith(`.${target.extension}`) && statSync(join(artifacts, name)).isFile())
    if (built.length !== 1) throw new Error(`expected one .${target.extension} in ${artifacts}, found ${JSON.stringify(built)}`)
    // What the app carries must still be the payload checked above (electron-builder's copy skips some names whatever
    // the filter): re-verify the packaged copy, so sums_verified describes what ships.
    let packaged
    if (!interim) {
      const found = packagedPayloadDirectories(artifacts, product.payloadResource)
      if (found.length !== 1) throw new Error(`expected one packaged payload folder in ${artifacts}, found ${JSON.stringify(found)}`)
      const packedSums = await verifyPayloadSums(found[0])
      const lost = sumsProblems(packedSums)
      if (lost.length > 0) throw new Error(`the packaged payload ${found[0]} differs from --payload:\n  ${lost.join('\n  ')}`)
      packaged = { path: relative(artifacts, found[0]).split(sep).join('/'), verified: true, files: packedSums.listed }
    }
    let windowsPaths = null
    if (windows) {
      // The installed folder's contents: electron-builder's unpacked app (win-unpacked), payload included.
      const unpacked = readdirSync(artifacts).filter(name => name.endsWith('-unpacked') && statSync(join(artifacts, name)).isDirectory())
      if (unpacked.length !== 1) throw new Error(`expected one unpacked app folder in ${artifacts}, found ${JSON.stringify(unpacked)}`)
      windowsPaths = windowsPathBudget(product, { payload: payloadDeepest, app: deepestRelativePath(join(artifacts, unpacked[0])) })
      const problem = windowsBudgetProblem(windowsPaths)
      if (problem !== undefined) throw new Error(problem)
    }
    mkdirSync(out, { recursive: true })
    copyFileSync(join(artifacts, built[0]), join(out, artifact))
    const info = {
      schema: BUILD_INFO_SCHEMA,
      schema_version: 1,
      product: product.productName,
      version: values.version,
      target: values.target,
      unsigned: true,
      interim_payload: interim,
      // A development payload (not release grade) makes a development app: OSO-<version>-dev-<target>….
      dev,
      upstream: { repository: pin.repository, tag: pin.tag, commit: pin.commit },
      electron: pin.electron,
      app_id: product.appId,
      artifact,
      sha256: await sha256File(join(out, artifact)),
      payload: payloadRecord(payload, { interim, sums, packaged }),
      windows_paths: windowsPaths,
      patches: applied.patches,
    }
    writeFileSync(join(out, 'desktop-build-info.json'), `${JSON.stringify(info, null, 2)}\n`)
    console.log(`desktop build: ${join(out, artifact)} sha256 ${info.sha256}${interim ? ' (interim payload)' : dev ? ' (development payload)' : ''}`)
  })
} catch (error) {
  console.error(`desktop build: ${error instanceof Error ? error.message : String(error)}`)
  if (error?.workDirectory !== undefined) console.error(`desktop build: work directory kept at ${error.workDirectory}`)
  process.exitCode = 1
}
