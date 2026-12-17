/**
 * macOS signing leaves the OS Optics payload as built (series patch 15). electron-builder signs the app (ad-hoc in
 * unsigned builds) through @electron/osx-sign, which signs every binary, .app and .framework its walk of
 * <app>/Contents finds unless `mac.signIgnore` excludes it; the mac-arm64 build re-signed the nested code in
 * resources/<payloadResource>, and desktop/scripts/build.mjs rejected the packaged payload against its SHA256SUMS.
 * Needs OSO_DESKTOP_TREE after `pnpm install`: the configuration is the tree's own, and the signing run uses the
 * app-builder-lib and @electron/osx-sign the tree's electron-builder loads, with a stand-in `codesign` that changes
 * what it signs the way a real signature does.
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { chmodSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { delimiter, dirname, join } from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import { readProduct } from '../scripts/lib/paths.mjs'
import { packagedPayloadDirectories, sumsProblems, verifyPayloadSums } from '../scripts/lib/payload.mjs'
import { appliedTree, temporaryDirectory, treeSkip } from './support.mjs'

const product = readProduct()
const resource = product.payloadResource
const MACH_O = Buffer.from([0xcf, 0xfa, 0xed, 0xfe, 0x0c, 0, 0, 0x01, 0, 0, 0, 0])

/** @returns a require bound to the app-builder-lib the tree's electron-builder loads. */
function builderLibRequire() {
  const desktop = createRequire(join(appliedTree, 'apps', 'desktop', 'package.json'))
  const builder = createRequire(desktop.resolve('electron-builder/package.json'))
  return createRequire(builder.resolve('app-builder-lib/package.json'))
}

/** @returns the tree's electron-builder configuration for one macOS target (unsigned: ad-hoc identity `-`). */
async function macConfig(t, arch) {
  const { createElectronBuilderConfig } = await import(pathToFileURL(join(appliedTree, 'apps', 'desktop', 'scripts', 'electron-builder-config.mjs')).href)
  const runtime = JSON.parse(readFileSync(join(appliedTree, 'apps', 'desktop', 'package.json'), 'utf8')).version
  return createElectronBuilderConfig({
    OSO_DESKTOP_PAYLOAD: temporaryDirectory(t), OSO_DESKTOP_VERSION: `${Number(runtime.split('.')[0]) + 1}.1.0-rc.1`,
    DSH_DESKTOP_TARGET_PLATFORM: 'darwin', DSH_DESKTOP_TARGET_ARCH: arch, DSH_DESKTOP_UNSIGNED: '1',
  }, 'darwin', arch)
}

function write(path, content) {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, content)
}

function listFiles(root, prefix = '') {
  return readdirSync(join(root, prefix), { withFileTypes: true }).flatMap(entry => {
    const path = prefix === '' ? entry.name : `${prefix}/${entry.name}`
    return entry.isDirectory() ? listFiles(root, path) : [path]
  })
}

/**
 * An app the way electron-builder lays it out, with a sealed payload of nested apps, frameworks, libraries and
 * binaries, and sibling resources whose names start like the payload's.
 * @returns the app, the payload's own signable entries, and every other entry the signing must still reach.
 */
function appBundle(root) {
  const app = join(root, 'mac-arm64', `${product.productName}.app`)
  const contents = join(app, 'Contents')
  const resources = join(contents, 'Resources')
  const payload = join(resources, resource)
  write(join(contents, 'Info.plist'), '<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict>'
    + `<key>CFBundleIdentifier</key><string>${product.appId}</string></dict></plist>\n`)
  write(join(resources, 'app.asar'), 'asar archive stand-in\n')

  const shell = []
  const binary = path => { write(path, MACH_O); shell.push(path) }
  binary(join(contents, 'MacOS', product.productName))
  const framework = join(contents, 'Frameworks', 'Electron Framework.framework')
  binary(join(framework, 'Versions', 'A', 'Electron Framework'))
  shell.push(framework)
  const helper = join(contents, 'Frameworks', `${product.productName} Helper.app`)
  binary(join(helper, 'Contents', 'MacOS', `${product.productName} Helper`))
  shell.push(helper)
  binary(join(resources, 'app.asar.unpacked', 'node_modules', 'addon', 'build', 'Release', 'addon.node'))
  binary(join(resources, 'runtime', 'node', 'bin', 'node'))
  // Siblings: not the payload, so still signed.
  binary(join(resources, `${resource}-other`, 'bin', 'tool'))
  binary(join(resources, `${resource}2`, 'lib', 'libsibling.dylib'))
  binary(join(resources, 'other', resource, 'bin', 'tool'))

  const inPayload = []
  const payloadBinary = path => { write(path, MACH_O); inPayload.push(path) }
  const modules = join(payload, 'app', 'node_modules', '@deepseek-ai')
  const cua = join(modules, 'dsh-cua-macos', 'native', 'bin', 'darwin-arm64', '34d73eda', 'DSH Computer Use.app')
  payloadBinary(join(cua, 'Contents', 'MacOS', 'dsh-cua-native'))
  payloadBinary(join(cua, 'Contents', 'Helpers', 'dsh-app-cast-helper'))
  write(join(cua, 'Contents', '_CodeSignature', 'CodeResources'), '<plist>the signature the bundle was built with</plist>\n')
  inPayload.push(cua)
  const office = join(modules, 'libreoffice-kit-darwin-arm64', 'program', 'LibreOfficeDev.app')
  payloadBinary(join(office, 'Contents', 'MacOS', 'soffice'))
  payloadBinary(join(office, 'Contents', 'Frameworks', 'libmergedlo.dylib'))
  const kit = join(office, 'Contents', 'Frameworks', 'LibreOfficeKit.framework')
  payloadBinary(join(kit, 'LibreOfficeKit'))
  inPayload.push(kit, office)
  payloadBinary(join(payload, 'runtime', 'node', 'bin', 'node'))
  payloadBinary(join(payload, 'runtime', 'python', 'lib', 'libpython3.12.dylib'))
  payloadBinary(join(payload, 'runtime', 'python', 'lib', 'python3.12', 'lib-dynload', '_ssl.cpython-312-darwin.so'))
  write(join(payload, 'build-info.json'), '{"schema": "stand-in"}\n')
  const sums = listFiles(payload).sort()
    .map(path => `${createHash('sha256').update(readFileSync(join(payload, path))).digest('hex')}  ${path}`)
  write(join(payload, 'SHA256SUMS'), `${sums.join('\n')}\n`)
  return { app, contents, shell, inPayload }
}

/** A `codesign` stand-in: records each signed path and changes it as a signature would (bytes, _CodeSignature). */
function codesignStandIn(directory, log) {
  const script = join(directory, 'codesign')
  writeFileSync(script, `#!/bin/sh
for last; do :; done
[ "$1" = --sign ] || exit 0
printf '%s\\n' "$last" >> '${log}'
if [ -d "$last" ]; then
  if [ -d "$last/Contents" ]; then signature="$last/Contents/_CodeSignature"; else signature="$last/_CodeSignature"; fi
  mkdir -p "$signature" && printf 'signed\\n' > "$signature/CodeResources"
else
  printf 'signed' >> "$last"
fi
`)
  chmodSync(script, 0o755)
}

const APP = `/Users/runner/work/_temp/build/mac-arm64/${product.productName}.app`

test('the macOS signIgnore covers the payload resource and everything in it, and nothing beside it', { skip: treeSkip }, async (t) => {
  for (const arch of ['arm64', 'x64']) {
    const config = await macConfig(t, arch)
    const patterns = [config.mac.signIgnore].flat().map(pattern => new RegExp(pattern))
    const ignored = path => patterns.some(pattern => pattern.test(path))
    const payload = `${APP}/Contents/Resources/${resource}`
    for (const path of [
      payload,
      `${payload}/runtime/python/lib/libpython3.12.dylib`,
      `${payload}/app/node_modules/@deepseek-ai/dsh-cua-macos/native/bin/darwin-arm64/34d73eda/DSH Computer Use.app`,
      `${payload}/app/node_modules/@deepseek-ai/dsh-cua-macos/native/bin/darwin-arm64/34d73eda/DSH Computer Use.app/Contents/MacOS/dsh-cua-native`,
      `${payload}/app/node_modules/@deepseek-ai/libreoffice-kit-darwin-arm64/program/LibreOfficeDev.app/Contents/Frameworks/LibreOfficeKit.framework`,
    ]) assert.equal(ignored(path), true, `darwin-${arch}: ${path} is left as the payload has it`)
    for (const path of [
      APP,
      `${APP}/Contents/MacOS/${product.productName}`,
      `${APP}/Contents/Frameworks/Electron Framework.framework`,
      `${APP}/Contents/Frameworks/${product.productName} Helper.app`,
      `${APP}/Contents/Resources/app.asar.unpacked/node_modules/addon/build/Release/addon.node`,
      `${APP}/Contents/Resources/runtime/node/bin/node`,
      `${APP}/Contents/Resources/${resource}-other/bin/tool`,
      `${APP}/Contents/Resources/${resource}2/lib/libsibling.dylib`,
      `${APP}/Contents/Resources/other/${resource}/bin/tool`,
    ]) assert.equal(ignored(path), false, `darwin-${arch}: ${path} is still signed`)
  }
})

test('signing the app signs the shell and leaves the payload equal to its SHA256SUMS', { skip: treeSkip || (process.platform === 'win32' ? 'needs a POSIX /bin/sh codesign stand-in' : false) }, async (t) => {
  const lib = builderLibRequire()
  const { MacTargetHelper } = lib('app-builder-lib/out/mac/MacTargetHelper.js')
  const { signAsync, walkAsync } = lib(lib.resolve('@electron/osx-sign'))
  for (const arch of ['arm64', 'x64']) {
    const root = temporaryDirectory(t)
    const { app, contents, shell, inPayload } = appBundle(root)
    const bin = join(root, 'bin')
    const log = join(root, 'codesign.log')
    mkdirSync(bin)
    writeFileSync(log, '')
    codesignStandIn(bin, log)

    // The walk still reaches the payload: the files it leaves out come from the filter, not from a shorter walk.
    const walked = new Set(await walkAsync(contents))
    for (const path of inPayload) assert.ok(walked.has(path), `darwin-${arch}: the walk finds ${path}`)

    // The options MacPackager builds for this configuration (signIgnore becomes its `ignore` filter), signed the
    // way MacPackager.doSign passes them on, with the ad-hoc identity of an unsigned build.
    const config = (await macConfig(t, arch)).mac
    const packager = { resourceList: Promise.resolve([]), platformSpecificBuildOptions: config, config: {}, info: { buildResourcesDir: root } }
    const options = await new MacTargetHelper(packager).buildSignOptions(app, { name: '-' }, 'distribution', false, config, null, undefined)
    const path = process.env.PATH
    process.env.PATH = `${bin}${delimiter}${path}`
    try {
      await signAsync({ ...options, identity: '-' })
    } finally {
      process.env.PATH = path
    }

    const signed = readFileSync(log, 'utf8').split('\n').filter(line => line !== '')
    assert.deepEqual([...signed].sort(), [...shell, app].sort(), `darwin-${arch}: the shell, its siblings and the app are signed, the payload is not`)
    assert.notDeepEqual(readFileSync(join(contents, 'MacOS', product.productName)), MACH_O, 'the stand-in did sign the shell')
    // desktop/scripts/build.mjs's own check of the packaged payload.
    const found = packagedPayloadDirectories(dirname(dirname(app)), resource)
    assert.deepEqual(found, [join(contents, 'Resources', resource)])
    assert.deepEqual(sumsProblems(await verifyPayloadSums(found[0])), [], `darwin-${arch}: the packaged payload equals its SHA256SUMS`)
  }
})
