import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import test from 'node:test'
import { desktopDirectory, readProduct } from '../scripts/lib/paths.mjs'
import { packagerEnvironment } from '../scripts/lib/packager.mjs'
import { artifactName, desktopArtifact, isDevelopmentPayload, requireTarget, TARGETS } from '../scripts/lib/targets.mjs'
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

test('an app built from a development payload is named -dev and can never carry a release name', () => {
  // The Agent's --dev portable bundle is OSO-<version>-dev-<target>; its app follows the same rule.
  for (const [name, target] of Object.entries(TARGETS)) {
    const release = artifactName(product.artifactPrefix, '9.8.7', name)
    const dev = artifactName(product.artifactPrefix, '9.8.7', name, { dev: true })
    assert.equal(dev, `${product.artifactPrefix}-9.8.7-dev-${name}${target.suffix}`)
    assert.notEqual(dev, release)
    for (const other of ['9.8.7', '9.8.8']) {
      for (const otherTarget of Object.keys(TARGETS)) assert.notEqual(dev, artifactName(product.artifactPrefix, other, otherTarget))
    }
  }
  // Release grade is what the payload's build-info.json says; anything but true is a development payload.
  assert.equal(isDevelopmentPayload({ info: { release_grade: true } }), false)
  for (const value of [false, undefined, null, 'true', 1]) assert.equal(isDevelopmentPayload({ info: { release_grade: value } }), true, String(value))
})

test('the payload decides the app name build.mjs records: release grade, development or interim', () => {
  const releaseGrade = { info: { release_grade: true } }
  const development = [{ info: { release_grade: false } }, { info: {} }]
  for (const target of Object.keys(TARGETS)) {
    for (const version of ['1.1.0-rc.1', '2.0.0']) {
      const release = desktopArtifact(product, version, target, releaseGrade)
      assert.deepEqual(release, { artifact: artifactName(product.artifactPrefix, version, target), dev: false })
      for (const payload of development) {
        // Every app from a payload that is not release grade (a candidate or a selected platform in a dev run) is
        // dev: the release name of <version>-dev, as the Agent's candidate_artifact formats it, never a release name.
        const dev = desktopArtifact(product, version, target, payload)
        assert.deepEqual(dev, { artifact: artifactName(product.artifactPrefix, `${version}-dev`, target), dev: true })
        assert.notEqual(dev.artifact, release.artifact)
      }
      // --interim-payload: the interim name whatever the payload says, never dev and never the release name.
      for (const payload of [releaseGrade, ...development]) {
        const interim = desktopArtifact(product, version, target, payload, { interim: true })
        assert.deepEqual(interim, { artifact: artifactName(product.artifactPrefix, version, target, { interim: true }), dev: false })
        assert.notEqual(interim.artifact, release.artifact)
      }
    }
  }
})

test('the packager gets the product version; the runtime version variables are left to the upstream build', () => {
  const base = { PATH: '/usr/bin', DSH_CLIENT_VERSION: 'from-the-caller' }
  const versions = ['1.1.0-rc.1', '2.0.0']
  const environments = versions.map(version => packagerEnvironment(base, {
    work: '/work', pin: { commit: 'c'.repeat(40) }, product, payload: '/payload', version,
  }))
  environments.forEach((environment, index) => {
    assert.equal(environment.OSO_DESKTOP_VERSION, versions[index])
    assert.equal(environment.OSO_DESKTOP_PAYLOAD, '/payload')
    assert.equal(environment.DSH_CLIENT_TITLE, product.productName)
    assert.equal(environment.DSH_CLIENT_VERSION, base.DSH_CLIENT_VERSION, 'the runtime client version is not the product version')
    assert.equal(environment.DSH_DESKTOP_BUILD_VERSION, undefined, 'the upstream build version (runtime-derived) is not set from the product')
  })
  const { OSO_DESKTOP_VERSION: _a, ...first } = environments[0]
  const { OSO_DESKTOP_VERSION: _b, ...second } = environments[1]
  assert.deepEqual(first, second, 'nothing else depends on the product version')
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
