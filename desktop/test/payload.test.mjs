/**
 * The payload build.mjs packages must be the bundle the installer is named after (lib/payload.mjs), and build.mjs
 * removes only the work folder it created (lib/work.mjs). Fixture payloads carry the records an OS Optics portable
 * bundle has (build-info.json, versions.lock.json, SHA256SUMS); versions are arbitrary consistent values.
 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { desktopDirectory } from '../scripts/lib/paths.mjs'
import {
  INTERIM_MARKER, PACKAGER_SKIPPED_NAMES, packagedPayloadDirectories, payloadProblems, payloadRecord, readPayload, skippedNameProblems,
  sumsProblems, verifyPayloadSums,
} from '../scripts/lib/payload.mjs'
import { TARGETS } from '../scripts/lib/targets.mjs'
import { WORK_PREFIX, withWorkDirectory } from '../scripts/lib/work.mjs'
import { temporaryDirectory } from './support.mjs'

const build = join(desktopDirectory(), 'scripts', 'build.mjs')
const hostTarget = Object.keys(TARGETS).find(name => TARGETS[name].platform === process.platform)
const otherTarget = Object.keys(TARGETS).find(name => name !== hostTarget)
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')

function write(root, path, text) {
  mkdirSync(dirname(join(root, path)), { recursive: true })
  writeFileSync(join(root, path), text)
}

function listFiles(root, prefix = '') {
  return readdirSync(join(root, prefix), { withFileTypes: true }).flatMap(entry => {
    const path = prefix === '' ? entry.name : `${prefix}/${entry.name}`
    return entry.isDirectory() ? listFiles(root, path) : [path]
  })
}

/** Write SHA256SUMS over every file of the fixture (the bundle builder's record). */
function seal(root) {
  const lines = listFiles(root).filter(path => path !== 'SHA256SUMS').sort()
    .map(path => `${sha256(readFileSync(join(root, path)))}  ${path}`)
  writeFileSync(join(root, 'SHA256SUMS'), `${lines.join('\n')}\n`)
}

/** A sealed fixture payload of `version` for `target`. */
function makePayload(t, { version = '7.8.9', target = hostTarget } = {}) {
  const root = join(temporaryDirectory(t), `OSO-${version}-${target}`)
  write(root, 'app/launcher/oso_launcher.py', '# launcher\n')
  write(root, 'runtime/python/lib/module.py', 'VALUE = 1\n')
  const lock = `${JSON.stringify({ schema: 'os-optics-agent.versions-lock', product: { name: 'OS Optics', version } })}\n`
  write(root, 'versions.lock.json', lock)
  write(root, 'build-info.json', `${JSON.stringify({
    schema: 'os-optics-agent.build-info', name: `OSO-${version}-${target}`, version, target, release_grade: true,
    agent_commit: 'a'.repeat(40), lock_sha256: sha256(lock), sources: { harness: { commit: 'b'.repeat(40) } },
  })}\n`)
  seal(root)
  return root
}

const expectation = (overrides = {}) => ({ version: '7.8.9', target: hostTarget, interim: false, ...overrides })

test('a payload of the named version and target fits', (t) => {
  const payload = readPayload(makePayload(t))
  assert.deepEqual(payloadProblems(payload, expectation()), [])
  const record = payloadRecord(payload, { interim: false, sums: { listed: 5 } })
  assert.equal(record.version, '7.8.9')
  assert.equal(record.target, hostTarget)
  assert.equal(record.agent_commit, payload.info.agent_commit)
  assert.equal(record.build_info_sha256, sha256(readFileSync(join(payload.directory, 'build-info.json'))))
  assert.equal(record.sha256sums_sha256, sha256(readFileSync(join(payload.directory, 'SHA256SUMS'))))
  assert.equal(record.sums_verified, true)
  assert.equal(record.interim, false)
})

test('a payload of another version, another target or with a foreign lock is refused', (t) => {
  const payload = readPayload(makePayload(t))
  assert.match(payloadProblems(payload, expectation({ version: '7.8.10' })).join('\n'), /not --version 7\.8\.10/)
  assert.match(payloadProblems(payload, expectation({ target: otherTarget })).join('\n'), /built for/)
  const foreign = makePayload(t)
  write(foreign, 'versions.lock.json', `${JSON.stringify({ product: { version: '7.8.9' }, changed: true })}\n`)
  assert.match(payloadProblems(readPayload(foreign), expectation()).join('\n'), /lock_sha256/)
})

test('an interim payload needs --interim-payload, which waives the version and the sums but not the target', (t) => {
  const root = makePayload(t, { version: '7.8.8' })
  write(root, INTERIM_MARKER, 'INTERIM PAYLOAD (test)\n')
  const payload = readPayload(root)
  assert.match(payloadProblems(payload, expectation()).join('\n'), /labelled interim/)
  assert.deepEqual(payloadProblems(payload, expectation({ interim: true })), [])
  assert.match(payloadProblems(payload, expectation({ interim: true, target: otherTarget })).join('\n'), /built for/)
  const record = payloadRecord(payload, { interim: true, sums: undefined })
  assert.equal(record.interim, true)
  assert.equal(record.sums_verified, false)
  assert.equal(record.version, '7.8.8')
  assert.match(record.interim_note, /INTERIM PAYLOAD/)
})

test('payload files must equal SHA256SUMS: changed, missing and unlisted files are reported', async (t) => {
  const root = makePayload(t)
  assert.deepEqual(sumsProblems(await verifyPayloadSums(root)), [])
  write(root, 'runtime/python/lib/module.py', 'VALUE = 2\n')
  write(root, 'data/oso/logs/viewer.log', 'a run wrote this\n')
  rmSync(join(root, 'app/launcher/oso_launcher.py'))
  const result = await verifyPayloadSums(root)
  assert.deepEqual(result.mismatched, ['runtime/python/lib/module.py'])
  assert.deepEqual(result.missing, ['app/launcher/oso_launcher.py'])
  assert.deepEqual(result.unlisted, ['data/oso/logs/viewer.log'])
  assert.equal(sumsProblems(result).length, 3)
})

function runBuild(args) {
  const env = { ...process.env }
  delete env.OSO_DESKTOP_UPSTREAM_GIT
  return spawnSync(process.execPath, [build, ...args], { encoding: 'utf8', env })
}

test('build.mjs refuses a payload of another version, an unlabelled interim one and a run one before any work', (t) => {
  const out = join(temporaryDirectory(t), 'out')
  const common = ['--target', hostTarget, '--out', out, '--unsigned']
  const other = runBuild([...common, '--payload', makePayload(t), '--version', '7.8.10'])
  assert.equal(other.status, 2)
  assert.match(other.stderr, /the payload is OS Optics "7\.8\.9", not --version 7\.8\.10/)

  const interim = makePayload(t)
  write(interim, INTERIM_MARKER, 'INTERIM PAYLOAD (test)\n')
  const unlabelled = runBuild([...common, '--payload', interim, '--version', '7.8.9'])
  assert.equal(unlabelled.status, 2)
  assert.match(unlabelled.stderr, /--interim-payload/)

  const used = makePayload(t)
  write(used, 'data/workspace/notes.md', 'user work\n')
  const run = runBuild([...common, '--payload', used, '--version', '7.8.9'])
  assert.equal(run.status, 2)
  assert.match(run.stderr, /not in SHA256SUMS/)
  assert.equal(existsSync(out), false)
})

test('build.mjs works in a new folder inside --work and never removes what else is there', (t) => {
  const parent = temporaryDirectory(t)
  write(parent, 'sentinel.txt', 'keep me\n')
  const out = join(parent, 'out')
  const result = runBuild(['--target', hostTarget, '--payload', makePayload(t), '--version', '7.8.9', '--out', out, '--unsigned',
    '--work', parent, '--upstream', join(parent, 'no-such-clone')])
  assert.equal(result.status, 1)
  assert.match(result.stderr, /upstream source .* does not exist/)
  assert.equal(readFileSync(join(parent, 'sentinel.txt'), 'utf8'), 'keep me\n')
  const created = readdirSync(parent).filter(name => name !== 'sentinel.txt')
  assert.equal(created.length, 1)
  assert.ok(created[0].startsWith(WORK_PREFIX))
  assert.ok(result.stderr.includes(`work directory kept at ${join(parent, created[0])}`))
})

test('the work folder is removed after success unless kept, and kept after a failure; its parent is untouched', async (t) => {
  const parent = temporaryDirectory(t)
  write(parent, 'sentinel.txt', 'keep me\n')
  let used
  await withWorkDirectory(parent, false, async (work) => { used = work; write(work, 'upstream/file', 'x') })
  assert.equal(existsSync(used), false)
  assert.deepEqual(readdirSync(parent), ['sentinel.txt'])

  await withWorkDirectory(parent, true, async (work) => { used = work })
  assert.equal(existsSync(used), true)
  rmSync(used, { recursive: true })

  await assert.rejects(withWorkDirectory(parent, false, async (work) => { used = work; throw new Error('boom') }),
    error => error.workDirectory === used)
  assert.equal(existsSync(used), true)
  assert.equal(readFileSync(join(parent, 'sentinel.txt'), 'utf8'), 'keep me\n')
})

test('a payload file the packager never copies is refused before packaging', (t) => {
  const root = makePayload(t)
  assert.deepEqual(skippedNameProblems(root), [])
  for (const name of PACKAGER_SKIPPED_NAMES) {
    write(root, `workspace/results/${name}`, '')
    seal(root)
    const problems = skippedNameProblems(root)
    assert.equal(problems.length, 1)
    assert.match(problems[0], new RegExp(`workspace/results/${name.replace('.', '\\.')}`))
    rmSync(join(root, 'workspace', 'results', name))
  }
})

test('the packaged payload is found in the Windows/Linux and the macOS layouts, and a lost file is reported', async (t) => {
  const artifacts = temporaryDirectory(t)
  assert.deepEqual(packagedPayloadDirectories(artifacts, 'payload'), [])
  const unpacked = join(artifacts, 'linux-unpacked', 'resources', 'payload')
  mkdirSync(unpacked, { recursive: true })
  assert.deepEqual(packagedPayloadDirectories(artifacts, 'payload'), [unpacked])
  const mac = join(artifacts, 'mac-arm64', 'OS Optics.app', 'Contents', 'Resources', 'payload')
  mkdirSync(mac, { recursive: true })
  assert.deepEqual(packagedPayloadDirectories(artifacts, 'payload'), [unpacked, mac].sort())

  // electron-builder's copy of a payload that held a placeholder: SHA256SUMS still names it.
  const source = makePayload(t)
  write(source, 'workspace/results/.gitkeep', '')
  seal(source)
  const packed = join(temporaryDirectory(t), 'payload')
  for (const path of listFiles(source).filter(p => !p.endsWith('/.gitkeep'))) write(packed, path, readFileSync(join(source, path)))
  const result = await verifyPayloadSums(packed)
  assert.deepEqual(result.missing, ['workspace/results/.gitkeep'])
  assert.equal(sumsProblems(result).length, 1)
})

test('sums_verified holds only when the packaged copy was verified too', (t) => {
  const payload = readPayload(makePayload(t))
  const sums = { listed: 4, missing: [], mismatched: [], unlisted: [] }
  assert.equal(payloadRecord(payload, { interim: false, sums }).sums_verified, true)
  assert.equal(payloadRecord(payload, { interim: false, sums }).packaged, null)
  const verified = payloadRecord(payload, { interim: false, sums, packaged: { path: 'linux-unpacked/resources/payload', verified: true, files: 4 } })
  assert.equal(verified.sums_verified, true)
  assert.deepEqual(verified.packaged, { path: 'linux-unpacked/resources/payload', verified: true, files: 4 })
  assert.equal(payloadRecord(payload, { interim: false, sums, packaged: { path: 'x', verified: false, files: 3 } }).sums_verified, false)
})
