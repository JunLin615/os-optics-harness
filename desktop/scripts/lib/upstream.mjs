/**
 * Export the pinned upstream tag as plain files (`git archive`), verifying the tag still names the pinned commit.
 * Git runs with neutral line-ending settings (lib/git.mjs), so the export is the tag's LF bytes on every host.
 */
import { spawnSync } from 'node:child_process'
import {
  existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readlinkSync, rmSync, symlinkSync, unlinkSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import { spawnGit } from './git.mjs'

function git(args, options = {}) {
  const result = spawnGit(args, { encoding: options.encoding ?? 'utf8', maxBuffer: 1 << 30, ...options })
  if (result.error !== undefined) throw result.error
  if (result.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed (${result.status}): ${String(result.stderr).trim()}`)
  }
  return result
}

/** @returns a git URL for a local clone path or the remote URL unchanged. */
function sourceUrl(source) {
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(source)) return source
  const path = resolve(source)
  if (!existsSync(path)) throw new Error(`upstream source ${source} does not exist`)
  return `file://${path}`
}

/**
 * The tar that extracts the export.
 * On Windows this is the system bsdtar by absolute path, whatever PATH holds: Git Bash's MSYS tar cannot create a
 * symlink whose target comes later in the archive (the tag has `apps/desktop/.env.linux.example` before
 * `apps/desktop/config/linux-packaging/test.env.example`) and fails with "Cannot create symlink". Elsewhere it is
 * `tar` from PATH.
 * @param {string} platform - `process.platform`.
 * @param {Record<string, string | undefined>} env - environment holding `SystemRoot` on Windows.
 * @returns {string} the tar executable.
 */
export function tarCommand(platform, env) {
  if (platform !== 'win32') return 'tar'
  return `${env.SystemRoot ?? 'C:\\Windows'}\\System32\\tar.exe`
}

/**
 * Make every symlink to a folder under `root` a directory link. Windows has two kinds, and tar makes file links only,
 * through which a folder cannot be read.
 * @param {string} root - the extracted tree.
 * @param {typeof symlinkSync} link - creates a link (tests pass their own).
 * @returns {string[]} the links made again.
 */
export function relinkDirectories(root, link = symlinkSync) {
  const made = []
  for (const entry of readdirSync(root, { withFileTypes: true, recursive: true })) {
    if (!entry.isSymbolicLink()) continue
    const path = join(entry.parentPath, entry.name)
    const target = readlinkSync(path)
    const folder = resolve(entry.parentPath, target)
    if (!existsSync(folder) || !lstatSync(folder).isDirectory()) continue
    unlinkSync(path)
    link(target, path, 'dir')
    made.push(path)
  }
  return made
}

/**
 * Export `pin.tag` into an empty directory.
 * @param pin - desktop/upstream.json.
 * @param into - empty or missing directory receiving the files.
 * @param source - local clone or URL; defaults to `pin.repository`.
 */
export function exportUpstream(pin, into, source = pin.repository) {
  if (!isAbsolute(into)) throw new Error('exportUpstream: target directory must be absolute')
  if (existsSync(into) && readdirSync(into).length > 0) throw new Error(`exportUpstream: ${into} is not empty`)
  const tarExecutable = tarCommand(process.platform, process.env)
  if (process.platform === 'win32' && !existsSync(tarExecutable)) {
    throw new Error(`exportUpstream: the Windows system tar ${tarExecutable} does not exist`
      + " (Git Bash's tar cannot extract the tag's symlinks)")
  }
  mkdirSync(into, { recursive: true })
  const scratch = mkdtempSync(join(tmpdir(), 'oso-desktop-upstream-'))
  try {
    git(['init', '-q', '--bare', scratch])
    git(['--git-dir', scratch, 'fetch', '-q', '--depth', '1', '--no-tags', sourceUrl(source), `+refs/tags/${pin.tag}:refs/tags/${pin.tag}`])
    const commit = git(['--git-dir', scratch, 'rev-parse', `refs/tags/${pin.tag}^{commit}`]).stdout.trim()
    if (commit !== pin.commit) {
      throw new Error(`upstream tag ${pin.tag} names ${commit}, but desktop/upstream.json pins ${pin.commit}; the tag moved`)
    }
    const archive = git(['--git-dir', scratch, 'archive', '--format=tar', pin.commit], { encoding: 'buffer' }).stdout
    // The target directory is tar's working directory, not a -C argument: Git Bash's GNU tar reads a Windows drive
    // path (`D:\...`) as a remote `host:file` and cannot open it. Member names stay relative to that directory.
    const tar = spawnSync(tarExecutable, ['-x', '-f', '-'], { input: archive, cwd: into })
    if (tar.error !== undefined) throw tar.error
    if (tar.status !== 0) throw new Error(`${tarExecutable} failed: ${String(tar.stderr)}`)
    if (process.platform === 'win32') relinkDirectories(into)
    return { commit }
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}
