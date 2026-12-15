import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import test from 'node:test'
import { desktopDirectory, readProduct } from '../scripts/lib/paths.mjs'
import { artifactName, requireTarget, TARGETS } from '../scripts/lib/targets.mjs'
import { temporaryDirectory } from './support.mjs'

const product = readProduct()
const build = join(desktopDirectory(), 'scripts', 'build.mjs')
const hostTarget = Object.keys(TARGETS).find(name => TARGETS[name].platform === process.platform)
const foreignTarget = Object.keys(TARGETS).find(name => TARGETS[name].platform !== process.platform)

test('artifact names follow OSO-<version>-<target> with the installer suffix of each platform, marked when interim', () => {
  for (const [name, target] of Object.entries(TARGETS)) {
    const artifact = artifactName(product.artifactPrefix, '9.8.7', name)
    assert.equal(artifact, `${product.artifactPrefix}-9.8.7-${name}${target.suffix}`)
    assert.ok(artifact.endsWith(`.${target.extension}`))
    const interim = artifactName(product.artifactPrefix, '9.8.7', name, { interim: true })
    assert.equal(interim, `${product.artifactPrefix}-9.8.7-${name}-interim${target.suffix}`)
  }
  assert.throws(() => requireTarget('mac-arm64'), /unknown desktop target/)
})

function runBuild(args) {
  return spawnSync(process.execPath, [build, ...args], { encoding: 'utf8' })
}

test('build.mjs refuses signed builds, other hosts, bad versions and non-bundle payloads before any work', (t) => {
  const out = temporaryDirectory(t)
  const base = ['--payload', out, '--version', '1.2.3', '--out', join(out, 'out')]
  const signed = runBuild(['--target', hostTarget, ...base])
  assert.equal(signed.status, 2)
  assert.match(signed.stderr, /signed desktop builds are not wired/)
  if (foreignTarget !== undefined) {
    const foreign = runBuild(['--target', foreignTarget, ...base, '--unsigned'])
    assert.equal(foreign.status, 2)
    assert.match(foreign.stderr, /hosts only/)
  }
  const version = runBuild(['--target', hostTarget, ...base.slice(0, 3), 'latest', ...base.slice(4), '--unsigned'])
  assert.equal(version.status, 2)
  assert.match(version.stderr, /not a semantic version/)
  const payload = runBuild(['--target', hostTarget, ...base, '--unsigned'])
  assert.equal(payload.status, 2)
  assert.match(payload.stderr, /not an OS Optics portable bundle/)
  const missing = runBuild(['--target', hostTarget])
  assert.equal(missing.status, 2)
})
