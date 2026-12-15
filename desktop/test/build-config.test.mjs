/**
 * The electron-builder configuration the patched upstream produces (needs OSO_DESKTOP_TREE after `pnpm install`).
 * Every expected value comes from desktop/product.json.
 */
import assert from 'node:assert/strict'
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
function environment(t, platform, arch, extra = {}) {
  return { OSO_DESKTOP_PAYLOAD: temporaryDirectory(t), DSH_DESKTOP_TARGET_PLATFORM: platform, DSH_DESKTOP_TARGET_ARCH: arch, ...extra }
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
    assert.ok(config.copyright.includes(product.attribution), label)
    assert.ok(config.artifactName.startsWith(`${product.artifactPrefix}-`), label)
    assert.equal(config.protocols, undefined, label)
    assert.equal(config.publish, null, label)
    assert.equal(config.extraMetadata.dshMandatoryUpdatePolicy, undefined, label)
    assert.ok(config.extraResources.some(entry => entry.from === env.OSO_DESKTOP_PAYLOAD && entry.to === product.payloadResource), label)
    assert.ok(config.extraResources.some(entry => entry.to.startsWith('licenses/') && /LICENSE/.test(entry.to)), label)
    assert.ok(config.extraResources.some(entry => entry.to.startsWith('licenses/') && /THIRD_PARTY/.test(entry.to)), label)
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
  assert.throws(() => create({ DSH_DESKTOP_UNSIGNED: '1', DSH_DESKTOP_TARGET_PLATFORM: 'linux', DSH_DESKTOP_TARGET_ARCH: 'x64' }, 'linux', 'x64'),
    /OSO_DESKTOP_PAYLOAD/)
  assert.throws(() => create(environment(t, 'linux', 'x64', { OSO_DESKTOP_UPDATE_FEED: 'https://download.deepseek.com/dsh/' }), 'linux', 'x64'),
    /not an OS Optics feed/)
})
