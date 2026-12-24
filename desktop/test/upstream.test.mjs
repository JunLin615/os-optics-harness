/** Exporting the pinned upstream tag (lib/upstream.mjs) from a synthetic local repository. */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { exportUpstream, relinkDirectories, tarCommand } from '../scripts/lib/upstream.mjs'
import { temporaryDirectory } from './support.mjs'

function git(cwd, ...args) {
  const input = typeof args.at(-1) === 'object' ? args.pop().input : undefined
  const result = spawnSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false',
    '-c', 'tag.gpgsign=false', ...args], { cwd, encoding: 'utf8', input })
  assert.equal(result.status, 0, result.stderr)
  return result.stdout.trim()
}

/**
 * A local repository with a tag over two files, one of them in a folder. With `symlink`, the folder also holds the
 * pinned tag's `.env.linux.example` link to `config/linux-packaging/test.env.example`: the link sorts before its
 * target, so the archive has the link first. The link goes straight into the index, so no host symlink is needed.
 */
function upstream(t, { symlink = false } = {}) {
  const root = temporaryDirectory(t)
  const repository = join(root, 'repository')
  mkdirSync(join(repository, 'apps', 'desktop'), { recursive: true })
  writeFileSync(join(repository, 'README.md'), 'upstream\n')
  writeFileSync(join(repository, 'apps', 'desktop', 'package.json'), '{"name": "desktop"}\n')
  if (symlink) {
    mkdirSync(join(repository, 'apps', 'desktop', 'config', 'linux-packaging'), { recursive: true })
    writeFileSync(join(repository, 'apps', 'desktop', 'config', 'linux-packaging', 'test.env.example'), 'OSO_TEST=1\n')
  }
  git(repository, 'init', '-q')
  git(repository, 'add', '.')
  if (symlink) {
    const blob = git(repository, 'hash-object', '-w', '--stdin', { input: 'config/linux-packaging/test.env.example' })
    git(repository, 'update-index', '--add', '--cacheinfo', `120000,${blob},apps/desktop/.env.linux.example`)
  }
  git(repository, 'commit', '-q', '-m', 'upstream')
  git(repository, 'tag', 'dsh-v0.0.1')
  return { root, repository, pin: { tag: 'dsh-v0.0.1', commit: git(repository, 'rev-parse', 'HEAD') } }
}

test('the tag is exported into the target folder, its members inside it', (t) => {
  const { root, repository, pin } = upstream(t)
  const into = join(root, 'work', 'upstream')
  assert.deepEqual(exportUpstream(pin, into, repository), { commit: pin.commit })
  assert.equal(readFileSync(join(into, 'README.md'), 'utf8'), 'upstream\n')
  assert.equal(readFileSync(join(into, 'apps', 'desktop', 'package.json'), 'utf8'), '{"name": "desktop"}\n')
  assert.equal(existsSync(join(root, 'work', 'README.md')), false, 'nothing lands next to the target folder')
})

test('Windows extracts with the system tar by absolute path, other hosts with tar from PATH', () => {
  assert.equal(tarCommand('win32', { SystemRoot: 'D:\\WINDOWS' }), 'D:\\WINDOWS\\System32\\tar.exe')
  assert.equal(tarCommand('win32', {}), 'C:\\Windows\\System32\\tar.exe')
  assert.equal(tarCommand('linux', { SystemRoot: 'D:\\WINDOWS' }), 'tar')
  assert.equal(tarCommand('darwin', {}), 'tar')
})

test('a symlink that comes before its target in the archive is extracted as that symlink', (t) => {
  const { root, repository, pin } = upstream(t, { symlink: true })
  const archive = spawnSync('git', ['-C', repository, 'archive', '--format=tar', pin.commit], { encoding: 'latin1' }).stdout
  assert.ok(archive.indexOf('apps/desktop/.env.linux.example') < archive.indexOf('apps/desktop/config/linux-packaging/test.env.example'),
    'the link precedes its target in the archive')
  const into = join(root, 'upstream')
  exportUpstream(pin, into, repository)
  const link = join(into, 'apps', 'desktop', '.env.linux.example')
  assert.equal(lstatSync(link).isSymbolicLink(), true)
  assert.equal(readlinkSync(link).replaceAll('\\', '/'), 'config/linux-packaging/test.env.example')
  assert.equal(readFileSync(link, 'utf8'), 'OSO_TEST=1\n')
})

test('a link to a folder becomes a directory link; file links, links to nothing and folders stay as they are', (t) => {
  const root = temporaryDirectory(t)
  mkdirSync(join(root, '.agents', 'skills'), { recursive: true })
  mkdirSync(join(root, '.claude'))
  writeFileSync(join(root, '.agents', 'skills', 'a.md'), 'a')
  symlinkSync(join('..', '.agents', 'skills'), join(root, '.claude', 'skills'), 'file') // as tar makes it on Windows
  symlinkSync(join('.agents', 'skills', 'a.md'), join(root, 'a.md'), 'file')
  symlinkSync('gone', join(root, 'dangling'), 'file')
  const made = []
  const relinked = relinkDirectories(root, (target, path, type) => { made.push([target, type]); symlinkSync(target, path, type) })
  assert.deepEqual([relinked, made], [[join(root, '.claude', 'skills')], [[join('..', '.agents', 'skills'), 'dir']]])
  assert.deepEqual(readdirSync(join(root, '.claude', 'skills')), ['a.md'])
  assert.equal(readFileSync(join(root, 'a.md'), 'utf8'), 'a')
})

test('on Windows a missing system tar is refused before anything is exported',
  { skip: process.platform === 'win32' ? false : 'the system tar is only used on Windows' }, (t) => {
    const { root, repository, pin } = upstream(t)
    const into = join(root, 'upstream')
    const systemRoot = process.env.SystemRoot
    process.env.SystemRoot = join(root, 'no-windows')
    try {
      assert.throws(() => exportUpstream(pin, into, repository), /system tar .*no-windows.*tar\.exe does not exist/)
    } finally {
      process.env.SystemRoot = systemRoot
    }
    assert.equal(existsSync(into), false)
  })

test('tar gets no path argument: it extracts standard input in the target folder (Git Bash tar reads D:\\ as a host)',
  { skip: process.platform === 'win32' ? 'the recording tar stand-in is a POSIX script' : false }, (t) => {
    const { root, repository, pin } = upstream(t)
    // A tar stand-in that records its arguments and working directory, refuses any argument but `-x -f -` the way
    // MSYS tar refuses `-C D:\…`, then runs the real tar.
    const bin = join(root, 'bin')
    const record = join(root, 'tar-call.json')
    const real = spawnSync('/bin/sh', ['-c', 'command -v tar'], { encoding: 'utf8' }).stdout.trim()
    mkdirSync(bin)
    writeFileSync(join(bin, 'tar'), [
      '#!/bin/sh',
      `printf '{"cwd": "%s", "args": "%s"}' "$PWD" "$*" > '${record}'`,
      'if [ "$*" != "-x -f -" ]; then echo "tar: $*: Cannot open: No such file or directory" >&2; exit 2; fi',
      `exec '${real}' "$@"`,
      '',
    ].join('\n'))
    chmodSync(join(bin, 'tar'), 0o755)
    const into = join(root, 'D:', 'a', '_temp', 'upstream')
    const path = process.env.PATH
    process.env.PATH = `${bin}:${path}`
    try { exportUpstream(pin, into, repository) } finally { process.env.PATH = path }
    assert.deepEqual(JSON.parse(readFileSync(record, 'utf8')), { cwd: into, args: '-x -f -' })
    assert.equal(readFileSync(join(into, 'README.md'), 'utf8'), 'upstream\n')
  })

test('a tag that no longer names the pinned commit is refused before anything is extracted', (t) => {
  const { root, repository, pin } = upstream(t)
  const into = join(root, 'upstream')
  assert.throws(() => exportUpstream({ ...pin, commit: '0'.repeat(40) }, into, repository), /the tag moved/)
  assert.equal(existsSync(join(into, 'README.md')), false)
})

test('a relative or non-empty target folder is refused', (t) => {
  const { root, repository, pin } = upstream(t)
  assert.throws(() => exportUpstream(pin, 'relative', repository), /must be absolute/)
  writeFileSync(join(root, 'occupant'), '')
  assert.throws(() => exportUpstream(pin, root, repository), /is not empty/)
})
