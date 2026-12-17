/**
 * Git and line endings, independent of the user's Git configuration.
 *
 * A Windows clone with `core.autocrlf=true` (Git for Windows' default) or a global `core.eol`/`core.attributesFile`
 * must not change what the desktop scripts read or write: `git apply` outside a repository writes every patched file
 * through those settings, and `git archive` converts the exported files the same way. Every git call in the desktop
 * scripts therefore passes NEUTRAL_GIT_CONFIG first. The repository's own `.gitattributes` keeps the patches and
 * the text brand files LF in a checkout; for clones made before it existed (or with other settings), text inputs
 * are read through `lfBytes` and their hashes are taken over LF bytes.
 */
import { spawnSync } from 'node:child_process'

/** `-c` options that switch off every user-level line-ending conversion for one git invocation. */
export const NEUTRAL_GIT_CONFIG = Object.freeze([
  '-c', 'core.autocrlf=false', '-c', 'core.eol=lf', '-c', 'core.safecrlf=false', '-c', 'core.attributesFile=',
])

/**
 * Run git with the neutral line-ending settings.
 * @param {string[]} args - git arguments (after the global options).
 * @param {import('node:child_process').SpawnSyncOptions} [options] - spawnSync options.
 * @returns {import('node:child_process').SpawnSyncReturns<string | Buffer>} spawnSync's result.
 */
export function spawnGit(args, options = {}) {
  return spawnSync('git', [...NEUTRAL_GIT_CONFIG, ...args], options)
}

/**
 * The bytes of a text file with CRLF line ends turned into LF. Only a file whose every line feed follows a carriage
 * return is converted (a checkout with autocrlf); a file with a single CRLF among LF lines is left as it is, since
 * that carriage return is content.
 * @param {Buffer} bytes - File bytes.
 * @returns {Buffer} LF bytes (the same Buffer when nothing changes).
 */
export function lfBytes(bytes) {
  let lf = 0
  let crlf = 0
  for (let index = bytes.indexOf(0x0a); index >= 0; index = bytes.indexOf(0x0a, index + 1)) {
    lf++
    if (index > 0 && bytes[index - 1] === 0x0d) crlf++
  }
  if (crlf === 0 || crlf !== lf) return bytes
  const out = Buffer.allocUnsafe(bytes.length - crlf)
  let written = 0
  let start = 0
  for (let index = bytes.indexOf(0x0a); index >= 0; index = bytes.indexOf(0x0a, index + 1)) {
    written += bytes.copy(out, written, start, index - 1)
    out[written++] = 0x0a
    start = index + 1
  }
  written += bytes.copy(out, written, start)
  return out.subarray(0, written)
}

/** Extensions of the brand and product files that are text (hashed and copied as LF bytes). */
export const TEXT_EXTENSIONS = Object.freeze(['.svg', '.json', '.txt', '.md', '.patch'])

/**
 * @param {string} path - File name.
 * @returns {boolean} Whether the desktop scripts treat the file as text.
 */
export function isTextPath(path) {
  const dot = path.lastIndexOf('.')
  return dot >= 0 && TEXT_EXTENSIONS.includes(path.slice(dot).toLowerCase())
}
