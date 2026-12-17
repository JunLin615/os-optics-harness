/**
 * The electron-builder configuration the patched upstream produces (needs OSO_DESKTOP_TREE after `pnpm install`).
 * Every expected value comes from desktop/product.json, the product version passed in and the tree's own runtime
 * version.
 */
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import { readProduct } from '../scripts/lib/paths.mjs'
import { windowsInstallDirectoryName } from '../scripts/lib/windows-paths.mjs'
import { appliedTree, temporaryDirectory, treeSkip } from './support.mjs'

const product = readProduct()
const platforms = [['linux', 'x64'], ['darwin', 'arm64'], ['darwin', 'x64'], ['win32', 'x64']]

async function factory() {
  const module = await import(pathToFileURL(join(appliedTree, 'apps', 'desktop', 'scripts', 'electron-builder-config.mjs')).href)
  return module.createElectronBuilderConfig
}
/** A product version that differs from the runtime version the tree's apps/desktop/package.json carries. */
const runtimeVersion = () => JSON.parse(readFileSync(join(appliedTree, 'apps', 'desktop', 'package.json'), 'utf8')).version
const productVersions = () => {
  const [major] = runtimeVersion().split('.').map(Number)
  return [`${major + 1}.1.0-rc.1`, `${major + 2}.0.0`]
}
function environment(t, platform, arch, extra = {}) {
  return {
    OSO_DESKTOP_PAYLOAD: temporaryDirectory(t), OSO_DESKTOP_VERSION: productVersions()[0],
    DSH_DESKTOP_TARGET_PLATFORM: platform, DSH_DESKTOP_TARGET_ARCH: arch, ...extra,
  }
}

test('identity, no URL scheme, no update feed and no policy on every platform (unsigned)', { skip: treeSkip }, async (t) => {
  const create = await factory()
  for (const [platform, arch] of platforms) {
    const env = environment(t, platform, arch, { DSH_DESKTOP_UNSIGNED: '1' })
    const config = create(env, platform, arch)
    const label = `${platform}-${arch}`
    assert.equal(config.appId, product.appId, label)
    assert.equal(config.productName, product.productName, label)
    assert.equal(config.extraMetadata.name, product.packageName, label)
    assert.equal(config.extraMetadata.dshDesktopAppId, product.appId, label)
    assert.ok(!config.extraMetadata.name.startsWith('@deepseek-ai/'), label)
    // The executable's and installer's copyright is the product's own line: no runtime attribution, no runtime version
    // (the runtime's licence and notices ship in resources/licenses, below).
    assert.equal(config.copyright, product.copyright, label)
    assert.doesNotMatch(config.copyright, /DeepSeek|Harness|Built on/u, label)
    assert.ok(!config.copyright.includes(runtimeVersion()), label)
    assert.ok(config.artifactName.startsWith(`${product.artifactPrefix}-`), label)
    assert.equal(config.protocols, undefined, label)
    assert.equal(config.publish, null, label)
    assert.equal(config.extraMetadata.dshMandatoryUpdatePolicy, undefined, label)
    assert.ok(config.extraResources.some(entry => entry.from === env.OSO_DESKTOP_PAYLOAD && entry.to === product.payloadResource), label)
    // The upstream licence and third-party notices still ship, from the tree's own files.
    for (const [file, pattern] of [['LICENSE', /LICENSE/], ['THIRD_PARTY_NOTICES.md', /THIRD_PARTY/]]) {
      const entry = config.extraResources.find(e => e.to.startsWith('licenses/') && pattern.test(e.to))
      assert.ok(entry, `${label} ${file}`)
      assert.equal(realpathSync(entry.from), realpathSync(join(appliedTree, file)), `${label} ${file}`)
    }
    assert.match(readFileSync(join(appliedTree, 'LICENSE'), 'utf8'), /MIT License[^]*Copyright \(c\) \d{4} DeepSeek/u, `${label} the MIT notice`)
    assert.ok(config.files.includes('oso-product.json'), label)
    assert.equal(config.linux.executableName, product.executableName, label)
    assert.equal(config.nsis.perMachine, false, label)
  }
})

test('the NSIS installer has the per-user layout the Windows path budget assumes', { skip: treeSkip }, async (t) => {
  const create = await factory()
  const env = environment(t, 'win32', 'x64', { DSH_DESKTOP_UNSIGNED: '1' })
  const config = create(env, 'win32', 'x64')
  // lib/windows-paths.mjs: $LOCALAPPDATA\Programs\<productFilename> needs an assisted, per-user installer with a
  // fixed folder, and the payload in resources\<payloadResource>.
  assert.equal(config.nsis.oneClick, false)
  assert.equal(config.nsis.perMachine, false)
  assert.equal(config.nsis.allowToChangeInstallationDirectory, false)
  assert.equal(config.productName, product.productName)
  assert.equal(windowsInstallDirectoryName({ ...product, productName: config.productName }), product.productName)
  assert.ok(config.extraResources.some(entry => entry.from === env.OSO_DESKTOP_PAYLOAD && entry.to === product.payloadResource))
})

test('a signed Linux build with an upstream policy origin still has no feed and no policy', { skip: treeSkip }, async (t) => {
  const create = await factory()
  const config = create(environment(t, 'linux', 'x64', {
    DSH_DESKTOP_MANDATORY_UPDATE_PROD_ORIGIN: 'https://policy.example.invalid',
    DSH_DESKTOP_APP_ID: 'com.deepseek.harness',
  }), 'linux', 'x64')
  assert.equal(config.appId, product.appId)
  assert.equal(config.publish, null)
  assert.equal(config.extraMetadata.dshMandatoryUpdatePolicy, undefined)
})

test('the payload is required and a DeepSeek feed is refused', { skip: treeSkip }, async (t) => {
  const create = await factory()
  assert.throws(() => create({ DSH_DESKTOP_UNSIGNED: '1', DSH_DESKTOP_TARGET_PLATFORM: 'linux', DSH_DESKTOP_TARGET_ARCH: 'x64',
    OSO_DESKTOP_VERSION: productVersions()[0] }, 'linux', 'x64'), /OSO_DESKTOP_PAYLOAD/)
  assert.throws(() => create(environment(t, 'linux', 'x64', { OSO_DESKTOP_UPDATE_FEED: 'https://download.deepseek.com/dsh/' }), 'linux', 'x64'),
    /not an OS Optics feed/)
})

test('the native identity follows the product: version, publisher and description, on every platform', { skip: treeSkip }, async (t) => {
  const create = await factory()
  for (const [platform, arch] of platforms) {
    for (const version of productVersions()) {
      const config = create(environment(t, platform, arch, { DSH_DESKTOP_UNSIGNED: '1', OSO_DESKTOP_VERSION: version }), platform, arch)
      const label = `${platform}-${arch} ${version}`
      // electron-builder reads these for app.getVersion(), NSIS DisplayVersion/Publisher, the exe version resources,
      // Info.plist and the AppImage desktop entry (Comment, X-AppImage-Version).
      assert.equal(config.extraMetadata.version, version, label)
      assert.deepEqual(config.extraMetadata.author, { name: product.publisher }, label)
      assert.equal(config.extraMetadata.description, product.description, label)
      assert.ok(!JSON.stringify(config.extraMetadata).includes('DeepSeek'), `${label}: no upstream author or description`)
      // The uninstaller's name in Apps & features (electron-builder's default when unset), its macros expanded.
      const macros = { productName: config.productName, version: config.extraMetadata.version }
      const uninstallName = String(config.nsis.uninstallDisplayName ?? '${productName} ${version}')
        .replace(/\$\{(\w+)\}/gu, (_, key) => String(macros[key]))
      assert.ok(uninstallName.includes(product.productName) && !uninstallName.includes('DeepSeek'), `${label}: ${uninstallName}`)
      assert.equal(config.productName, product.productName, label)
    }
  }
})

test('two product versions with one runtime: only the product version differs, the runtime stays the tree\'s own', { skip: treeSkip }, async (t) => {
  const create = await factory()
  const payload = temporaryDirectory(t)
  const [first, second] = productVersions().map(version => create({
    OSO_DESKTOP_PAYLOAD: payload, OSO_DESKTOP_VERSION: version, DSH_DESKTOP_UNSIGNED: '1',
    DSH_DESKTOP_TARGET_PLATFORM: 'linux', DSH_DESKTOP_TARGET_ARCH: 'x64',
  }, 'linux', 'x64'))
  assert.notEqual(first.extraMetadata.version, second.extraMetadata.version)
  const strip = config => JSON.stringify({ ...config, extraMetadata: { ...config.extraMetadata, version: undefined } },
    (key, value) => typeof value === 'function' ? String(value) : value)
  assert.equal(strip(first), strip(second), 'nothing but the product version depends on it')
  // The runtime keeps its own version (apps/desktop/package.json, which the bundled runtime check and
  // DSH_CLIENT_VERSION follow); the app reports the product's.
  for (const version of [first.extraMetadata.version, second.extraMetadata.version]) assert.notEqual(version, runtimeVersion())
})

test('the product version is required and must be a semantic version', { skip: treeSkip }, async (t) => {
  const create = await factory()
  const env = environment(t, 'linux', 'x64', { DSH_DESKTOP_UNSIGNED: '1' })
  delete env.OSO_DESKTOP_VERSION
  assert.throws(() => create(env, 'linux', 'x64'), /OSO_DESKTOP_VERSION/)
  assert.throws(() => create({ ...env, OSO_DESKTOP_VERSION: 'latest' }, 'linux', 'x64'), /not a semantic version/)
})

test('the Windows installer and uninstaller name the product in every language and in the native helper', { skip: treeSkip }, async () => {
  const config = await import(pathToFileURL(join(appliedTree, 'apps', 'desktop', 'scripts', 'electron-builder-config.mjs')).href)
  const { readInstallerLocales } = await import(pathToFileURL(join(appliedTree, 'apps', 'desktop', 'scripts', 'installer-locales.mjs')).href)
  const upstream = readInstallerLocales()
  const locales = config.osoInstallerLocales(upstream)
  assert.equal(locales.length, upstream.length)
  const texts = locales.flatMap(locale => [...Object.values(locale.strings), ...Object.values(locale.uninstaller)])
  assert.ok(!texts.some(text => text.includes('DeepSeek')), 'no installer text names the upstream product')
  const named = upstream.flatMap(locale => [...Object.values(locale.strings), ...Object.values(locale.uninstaller)]).filter(text => text.includes('DeepSeek Harness')).length
  assert.equal(texts.filter(text => text.includes(product.productName)).length >= named, true, 'every renamed string names the product')
  // The native helper (window titles, extraction and uninstall reports) takes the name from the generated header.
  const installer = join(appliedTree, 'apps', 'desktop', 'installer')
  const header = readFileSync(join(installer, 'oso-product.h'), 'utf8')
  assert.ok(header.includes(`OSO_PRODUCT_NAME L${JSON.stringify(product.productName)}`))
  for (const name of readdirSync(installer).filter(file => /\.(h|cpp|nsh)$/u.test(file))) {
    const code = readFileSync(join(installer, name), 'utf8').split('\n').filter(line => !/^\s*(\/\/|;)/u.test(line))
    assert.ok(!code.some(line => /L?"[^"]*DeepSeek/u.test(line)), `${name} shows no upstream name`)
  }
})
