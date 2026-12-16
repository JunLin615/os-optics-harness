/** Exporting the pinned upstream tag (lib/upstream.mjs) from a synthetic local repository. */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { exportUpstream } from '../scripts/lib/upstream.mjs'
import { temporaryDirectory } from './support.mjs'

function git(cwd, ...args) {
  const result = spawnSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false',
    '-c', 'tag.gpgsign=false', ...args], { cwd, encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
  return result.stdout.trim()
}

/** A local repository with a tag over two files, one of them in a folder. */
function upstream(t) {
  const root = temporaryDirectory(t)
  const repository = join(root, 'repository')
  mkdirSync(join(repository, 'apps', 'desktop'), { recursive: true })
  writeFileSync(join(repository, 'README.md'), 'upstream\n')
  writeFileSync(join(repository, 'apps', 'desktop', 'package.json'), '{"name": "desktop"}\n')
  git(repository, 'init', '-q')
  git(repository, 'add', '.')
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
