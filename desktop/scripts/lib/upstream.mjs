/**
 * Export the pinned upstream tag as plain files (`git archive`), verifying the tag still names the pinned commit.
 * Git runs with neutral line-ending settings (lib/git.mjs), so the export is the tag's LF bytes on every host.
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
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
 * Export `pin.tag` into an empty directory.
 * @param pin - desktop/upstream.json.
 * @param into - empty or missing directory receiving the files.
 * @param source - local clone or URL; defaults to `pin.repository`.
 */
export function exportUpstream(pin, into, source = pin.repository) {
  if (!isAbsolute(into)) throw new Error('exportUpstream: target directory must be absolute')
  if (existsSync(into) && readdirSync(into).length > 0) throw new Error(`exportUpstream: ${into} is not empty`)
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
    const tar = spawnSync('tar', ['-x', '-f', '-'], { input: archive, cwd: into })
    if (tar.error !== undefined) throw tar.error
    if (tar.status !== 0) throw new Error(`tar failed: ${String(tar.stderr)}`)
    return { commit }
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}
