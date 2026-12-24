// A sources file: the commits, and optionally the wheels already built from them, that a check should use.
//
//   {"commits": {"os-optics": {"repo": "https://...", "commit": "<40 hex>", "path": "/a/checkout"}, ...},
//    "builds": {"os-optics": {"commit": "<40 hex>", "path": "/a/os_optics-....whl", "sha256": "<64 hex>"}, ...}}
//
// `path` of a commit is an optional checkout that has it; its working tree is never read. A commit may also be the bare
// 40 hex. Unknown keys and components are ignored, so the `mains-report.json` of os-optics-agent is a sources file.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'

/** The component each role of a check names in the file. */
export const COMPONENTS = { engine: 'os-optics', kit: 'os-optics-kit', lens: 'os-optics-lens', agent: 'os-optics-agent' }
const HEX40 = /^[0-9a-f]{40}$/

export class Refused extends Error {}

export const repository = component => `https://github.com/JunLin615/${component}.git`
export const sha256 = file => createHash('sha256').update(readFileSync(file)).digest('hex')

/** Run git in a folder; its failure is a refusal that says what was wanted. */
export function git(folder, args, what, env = {}) {
  const done = spawnSync('git', ['-C', folder, ...args], { encoding: 'utf8', env: { ...process.env, GIT_TERMINAL_PROMPT: '0', ...env } })
  if (done.status !== 0) throw new Refused(`${what}: ${(done.error?.message ?? done.stderr).trim().split('\n')[0]}`)
  return done.stdout
}

export function readSourceSet(file) {
  let set
  try { set = JSON.parse(readFileSync(file, 'utf8')) } catch (error) { throw new Refused(`--sources ${file}: ${error.message}`) }
  if (typeof set?.commits !== 'object' || set.commits === null) throw new Refused(`--sources ${file} has no "commits"`)
  return set
}

/** The commit and, when the file has one, the verified wheel of one component. Nothing is guessed and nothing replaced. */
export function selectSource(set, component, file) {
  const listed = set.commits[component]
  if (listed === undefined || listed === null) throw new Refused(`--sources ${file} has no commit of ${component}`)
  const entry = typeof listed === 'string' ? { commit: listed } : listed
  if (!HEX40.test(entry.commit)) throw new Refused(`${component}: ${JSON.stringify(entry.commit)} is no full commit id`)
  if (entry.local_edits?.length > 0) {
    throw new Refused(`${component} was selected with local edits (${entry.local_edits.slice(0, 5).join(', ')}); this check takes commits only: commit them and select again`)
  }
  const at = path => resolve(dirname(resolve(file)), path)
  const source = { component, commit: entry.commit, repo: entry.repo ?? repository(component), ...entry.path ? { path: at(entry.path) } : {} }
  const build = set.builds?.[component]
  if (!build?.path) return source
  const wheel = { path: at(build.path), version: build.version, sha256: build.sha256 }
  if (build.commit !== entry.commit) throw new Refused(`${component}: the wheel was built from ${build.commit}, the selected commit is ${entry.commit}`)
  if (!existsSync(wheel.path)) throw new Refused(`${component}: no wheel at ${wheel.path}`)
  if (!basename(wheel.path).startsWith(`${component.replaceAll('-', '_')}-`)) throw new Refused(`${component}: ${basename(wheel.path)} is no wheel of it`)
  if (sha256(wheel.path) !== wheel.sha256) throw new Refused(`${component}: ${wheel.path} does not have the recorded SHA-256 ${wheel.sha256}`)
  return { ...source, wheel }
}

/** Check a selected commit out, detached and clean, into a new folder: from the checkout that has it, else from its repository. */
export function materialise({ component, commit, repo, path }, folder) {
  mkdirSync(folder, { recursive: true })
  git(folder, ['init', '-q'], component)
  const failures = []
  for (const from of [path, repo].filter(Boolean)) {
    try {
      // Two commits deep: the Kit's provenance record names the parents of its commit.
      git(folder, ['fetch', '-q', '--no-tags', '--depth', '2', '--end-of-options', from, commit], from)
      git(folder, ['checkout', '-q', '--detach', commit], from)
      return from
    } catch (error) {
      if (!(error instanceof Refused)) throw error
      failures.push(error.message)
    }
  }
  throw new Refused(`${component} ${commit} could not be read from ${failures.join('; nor from ')}`)
}

/**
 * This checkout as an entry of `commits`: its commit, the tree of its present contents, and the files that differ from
 * the commit, untracked ones included. The new objects go to a temporary store, so the repository is not written to.
 */
export function describeCheckout(component, path) {
  const commit = git(path, ['rev-parse', 'HEAD'], component).trim()
  const scratch = mkdtempSync(join(tmpdir(), 'oso-tree-'))
  try {
    const objects = resolve(path, git(path, ['rev-parse', '--git-path', 'objects'], component).trim())
    const env = { GIT_INDEX_FILE: join(scratch, 'index'), GIT_OBJECT_DIRECTORY: scratch, GIT_ALTERNATE_OBJECT_DIRECTORIES: objects }
    git(path, ['read-tree', 'HEAD'], component, env)
    git(path, ['add', '--all'], component, env)
    // A file staged against .gitignore is an edit too, and the plugin may ship it.
    const staged = git(path, ['diff', '--cached', '--no-renames', '--name-only', '--diff-filter=A', '-z', 'HEAD'], component).split('\0').filter(file => file !== '' && existsSync(join(path, file)))
    if (staged.length > 0) git(path, ['--literal-pathspecs', 'add', '--force', '--', ...staged], component, env)
    const tree = git(path, ['write-tree'], component, env).trim()
    const edits = git(path, ['diff-tree', '-r', '-z', '--no-renames', '--name-only', 'HEAD', tree], component, env).split('\0').filter(Boolean)
    return { repo: repository(component), commit, from: 'checkout', path, tree, ...edits.length > 0 ? { local_edits: edits } : {} }
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}
