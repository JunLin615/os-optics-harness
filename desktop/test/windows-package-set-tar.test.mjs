/**
 * The Windows package set reads packed manifests beside the tarball (series patch 18). prepare:packages
 * (apps/desktop/scripts/prepare-package-set.ts) read each manifest with `tar -xOzf <absolute tarball> ...`; on the
 * Windows runner Git Bash's GNU tar comes first on PATH and reads the colon in D:\a\_temp\... as a remote host, so the
 * Windows x64 desktop build stopped with "tar (child): Cannot connect to D: resolve failed". The test runs the tree's
 * own script with the tree's tsx, as `prepare:packages --from ... --out ...` for win-x64, on stand-in packed tarballs
 * in a temporary folder, with a recording `tar` first on PATH that refuses an absolute or drive-style archive argument
 * the way MSYS tar does and otherwise runs the real tar. Needs OSO_DESKTOP_TREE after `pnpm install` (tsx, js-yaml);
 * POSIX only, since the stand-in `tar` is a script.
 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { delimiter, dirname, join } from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import { appliedTree, temporaryDirectory, treeSkip } from './support.mjs'

const VERSION = '0.3.0-rc.2'
const HOST = '@deepseek-ai/dsh-desktop-host'
// Packed inputs as package-target.ts lays them out (packed/dsh, packed/vendor), under a Windows-shaped D: folder.
// One unselected tarball has spaces in its file name; every tarball's manifest is read, selected or not.
const FIXTURES = [
  ['dsh', 'deepseek-ai-dsh-0.3.0-rc.2.tgz', {
    name: '@deepseek-ai/dsh', version: VERSION,
    dependencies: { '@deepseek-ai/dsh-base': VERSION, 'oso-test-external': '^1.0.0' },
    optionalDependencies: { '@deepseek-ai/dsh-cua-macos': VERSION },
  }],
  ['dsh', 'deepseek-ai-dsh-base-0.3.0-rc.2.tgz', {
    name: '@deepseek-ai/dsh-base', version: VERSION, peerDependencies: { '@deepseek-ai/cordis': '^1.0.0' },
  }],
  ['dsh', 'deepseek-ai-dsh-cua-macos-0.3.0-rc.2.tgz', { name: '@deepseek-ai/dsh-cua-macos', version: VERSION, os: ['darwin'] }],
  ['dsh', 'deepseek-ai-dsh-desktop-host-0.3.0-rc.2.tgz', {
    name: HOST, version: VERSION, dependencies: { '@deepseek-ai/dsh': VERSION },
  }],
  ['vendor', 'deepseek-ai-cordis-1.0.0.tgz', { name: '@deepseek-ai/cordis', version: '1.0.0' }],
  ['vendor', 'oso test unused 1.0.0.tgz', { name: '@deepseek-ai/oso-test-unused', version: '1.0.0' }],
]
// The win-x64 closure: no macOS-only optional package and no unused package.
const SELECTED = ['@deepseek-ai/cordis', '@deepseek-ai/dsh', '@deepseek-ai/dsh-base', HOST]

/** Write the stand-in `tar`: it records each call and refuses what MSYS GNU tar reads as a remote archive. */
function standInTar(directory, realTar) {
  const bin = join(directory, 'bin')
  mkdirSync(bin)
  writeFileSync(join(bin, 'tar'), [
    `#!${process.execPath}`,
    "const { spawnSync } = require('node:child_process')",
    "const { appendFileSync } = require('node:fs')",
    "const { isAbsolute } = require('node:path')",
    'const args = process.argv.slice(2)',
    "appendFileSync(process.env.OSO_TEST_TAR_LOG, JSON.stringify({ cwd: process.cwd(), args }) + '\\n')",
    "const cluster = args.findIndex(arg => /^-[A-Za-z]*f$/.test(arg))",
    'const archive = cluster === -1 ? undefined : args[cluster + 1]',
    "if (archive !== undefined && (isAbsolute(archive) || archive.includes(':'))) {",
    "  process.stderr.write(`tar (child): Cannot connect to ${archive.split(':')[0]}: resolve failed\\n`)",
    '  process.exit(2)',
    '}',
    `const result = spawnSync(${JSON.stringify(realTar)}, args, { stdio: 'inherit' })`,
    'process.exit(result.status ?? 1)',
    '',
  ].join('\n'))
  chmodSync(join(bin, 'tar'), 0o755)
  return bin
}

/** Pack the fixtures with the real tar; the Host tarball carries the files its profile needs to boot. */
async function packFixtures(directory, realTar) {
  const { DESKTOP_HOST_RUNTIME_FILES } = await import(pathToFileURL(join(appliedTree, 'apps', 'desktop', 'src', 'core-package-set.ts')).href)
  const packed = join(directory, 'D:', 'a', '_temp', 'packed')
  for (const [index, [folder, file, manifest]] of FIXTURES.entries()) {
    const stage = join(directory, 'stage', String(index))
    mkdirSync(join(stage, 'package'), { recursive: true })
    writeFileSync(join(stage, 'package', 'package.json'), `${JSON.stringify(manifest, undefined, 2)}\n`)
    if (manifest.name === HOST) {
      for (const path of DESKTOP_HOST_RUNTIME_FILES) {
        mkdirSync(dirname(join(stage, 'package', path)), { recursive: true })
        writeFileSync(join(stage, 'package', path), `// ${path}\n`)
      }
    }
    mkdirSync(join(packed, folder), { recursive: true })
    const result = spawnSync(realTar, ['-czf', join(packed, folder, file), 'package'], { cwd: stage, encoding: 'utf8' })
    assert.equal(result.status, 0, result.stderr)
  }
  return packed
}

/** @returns a recursive listing of the tree's apps/desktop without its installed dependencies. */
const desktopListing = () => readdirSync(join(appliedTree, 'apps', 'desktop'), { recursive: true })
  .filter(path => !path.split(/[\\/]/).includes('node_modules')).sort()

test('prepare:packages reads every packed manifest beside its tarball (Git Bash tar reads D:\\ as a host)', {
  skip: treeSkip || (process.platform === 'win32' && 'the recording tar stand-in is a POSIX script'),
}, async (t) => {
  const script = join(appliedTree, 'apps', 'desktop', 'scripts', 'prepare-package-set.ts')
  assert.ok(existsSync(script), script)
  const tsx = createRequire(join(appliedTree, 'package.json')).resolve('tsx/cli')
  const realTar = spawnSync('/bin/sh', ['-c', 'command -v tar'], { encoding: 'utf8' }).stdout.trim()
  assert.ok(realTar.startsWith('/'), `real tar: ${realTar}`)
  const directory = temporaryDirectory(t, 'oso-desktop-package-set-')
  const packed = await packFixtures(directory, realTar)
  const bin = standInTar(directory, realTar)
  const log = join(directory, 'tar-calls.jsonl')
  const output = join(directory, 'package-set')
  const before = desktopListing()
  const env = { ...process.env, PATH: bin + delimiter + process.env.PATH, OSO_TEST_TAR_LOG: log,
    DSH_DESKTOP_TARGET_PLATFORM: 'win32', DSH_DESKTOP_TARGET_ARCH: 'x64' }
  for (const name of ['npm_config_platform', 'npm_config_arch', 'DSH_DESKTOP_PACKAGE_CACHE_DIR']) delete env[name]
  const result = spawnSync(process.execPath, [tsx, script, '--from', join(packed, 'dsh'), '--from', join(packed, 'vendor'),
    '--out', output], { cwd: join(appliedTree, 'apps', 'desktop'), encoding: 'utf8', env })
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`)
  assert.equal(result.stdout.trim(), `desktop package set: prepared ${output}`)

  // Every tar call ran beside its tarball and named it by file name only: each manifest, then the Host's file list.
  const calls = readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line))
  const hostFixture = FIXTURES.find(([, , manifest]) => manifest.name === HOST)
  assert.deepEqual(calls, [
    ...['dsh', 'vendor'].flatMap(folder => FIXTURES.filter(([inFolder]) => inFolder === folder).map(([, file]) => file).sort()
      .map(file => ({ cwd: join(packed, folder), args: ['-xOzf', file, 'package/package.json'] }))),
    { cwd: join(packed, hostFixture[0]), args: ['-tzf', hostFixture[1]] },
  ])

  // The package set is the win-x64 closure, each tarball copied byte for byte and recorded with its own identity.
  const fixture = name => FIXTURES.find(([, , manifest]) => manifest.name === name)
  const expected = SELECTED.map((name) => {
    const [folder, file, manifest] = fixture(name)
    const body = readFileSync(join(packed, folder, file))
    return { name, version: manifest.version, file, bytes: body.length,
      integrity: `sha512-${createHash('sha512').update(body).digest('base64')}` }
  })
  assert.deepEqual(JSON.parse(readFileSync(join(output, 'desktop-packages.json'), 'utf8')), { schemaVersion: 1, packages: expected })
  assert.deepEqual(readdirSync(join(output, 'desktop-packages')).sort(), expected.map(record => record.file).sort())
  for (const record of expected) {
    const [folder] = fixture(record.name)
    assert.deepEqual(readFileSync(join(output, 'desktop-packages', record.file)), readFileSync(join(packed, folder, record.file)))
  }
  assert.deepEqual(desktopListing(), before, 'nothing written into the tree')
})
