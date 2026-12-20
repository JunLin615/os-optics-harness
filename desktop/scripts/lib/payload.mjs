/**
 * The OS Optics portable bundle the desktop app carries (its payload): what it is, and whether it is the bundle the
 * caller names.
 *
 * A payload is the extracted portable archive of the same product version and target (os-optics-agent
 * tools/oso_bundle.py): `build-info.json` (schema os-optics-agent.build-info) names its version, target, Agent commit
 * and the hash of its `versions.lock.json`; `SHA256SUMS` lists every file it shipped. build.mjs refuses a payload of
 * another version or target, one whose files differ from SHA256SUMS, and one with files SHA256SUMS does not list
 * (a bundle that has been run writes logs, bytecode and workspace files, which must never ship in an installer).
 *
 * An interim payload (a hand-assembled bundle used before the real one exists) carries INTERIM-PAYLOAD.txt. It is
 * accepted only with `--interim-payload`; its version and SHA256SUMS are then not checked, and the build info and
 * the artifact name say it is interim.
 */
import { createHash } from 'node:crypto'
import { createReadStream, existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

export const PAYLOAD_BUILD_INFO_SCHEMA = 'os-optics-agent.build-info'
/**
 * File names electron-builder's copy skips whatever the filter (builder-util `walk`, out/fs.js; observed on builder-util
 * 26.16.0). A payload file of one of these names would be missing from the installed app, which then fails its own
 * SHA256SUMS check (`launch --check`: DAMAGED). Revisit when the pinned upstream moves electron-builder.
 */
export const PACKAGER_SKIPPED_NAMES = Object.freeze(['.gitkeep', '.DS_Store'])
export const INTERIM_MARKER = 'INTERIM-PAYLOAD.txt'
const LAUNCHER = ['app', 'launcher', 'oso_launcher.py']

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')

async function sha256File(path) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest('hex')
}

function readJson(path, label) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch (error) {
    throw new Error(`${label} is missing or not JSON (${error instanceof Error ? error.message : String(error)})`)
  }
}

/** @returns what the payload says about itself, with the hashes of its records. */
export function readPayload(directory) {
  if (!existsSync(join(directory, ...LAUNCHER))) {
    throw new Error(`${directory} is not an OS Optics portable bundle (${LAUNCHER.join('/')} is missing)`)
  }
  const info = readJson(join(directory, 'build-info.json'), 'the payload build-info.json')
  const infoBytes = readFileSync(join(directory, 'build-info.json'))
  if (info?.schema !== PAYLOAD_BUILD_INFO_SCHEMA) throw new Error(`the payload build-info.json is not ${PAYLOAD_BUILD_INFO_SCHEMA}`)
  const lockPath = join(directory, 'versions.lock.json')
  const lock = readJson(lockPath, 'the payload versions.lock.json')
  const sumsPath = join(directory, 'SHA256SUMS')
  const marker = join(directory, INTERIM_MARKER)
  return {
    directory,
    info,
    infoSha256: sha256(infoBytes),
    lock,
    lockSha256: sha256(readFileSync(lockPath)),
    sumsSha256: existsSync(sumsPath) ? sha256(readFileSync(sumsPath)) : null,
    interimNote: existsSync(marker) ? readFileSync(marker, 'utf8').trim() : null,
  }
}

/**
 * Problems that make `payload` the wrong bundle for an installer named `version` and `target`.
 * @param payload - readPayload's result.
 * @param expected - `version`, `target` and `interim` (the caller passed --interim-payload).
 * @returns problem texts; empty when the payload fits.
 */
export function payloadProblems(payload, { version, target, interim }) {
  const problems = []
  const { info, lock } = payload
  if (info.target !== target) problems.push(`the payload is built for ${JSON.stringify(info.target)}, not ${target}`)
  if (info.lock_sha256 !== payload.lockSha256) {
    problems.push('the payload versions.lock.json is not the one its build-info.json records (lock_sha256)')
  }
  if (lock?.product?.version !== info.version) {
    problems.push(`the payload versions.lock.json names product version ${JSON.stringify(lock?.product?.version)}, its build-info.json ${JSON.stringify(info.version)}`)
  }
  if (payload.interimNote !== null && !interim) {
    problems.push(`the payload is labelled interim (${INTERIM_MARKER}); pass --interim-payload to build a labelled interim app from it`)
  }
  if (!interim) {
    if (info.version !== version) problems.push(`the payload is OS Optics ${JSON.stringify(info.version)}, not --version ${version}`)
    if (payload.sumsSha256 === null) problems.push('the payload has no SHA256SUMS')
  }
  return problems
}

function listFiles(root) {
  const files = []
  const pending = ['']
  while (pending.length > 0) {
    const relative = pending.pop()
    for (const entry of readdirSync(join(root, relative), { withFileTypes: true })) {
      const path = relative === '' ? entry.name : `${relative}/${entry.name}`
      if (entry.isDirectory() && !lstatSync(join(root, path)).isSymbolicLink()) pending.push(path)
      else if (entry.isFile()) files.push(path)
    }
  }
  return files
}

/**
 * Check the payload's files against its SHA256SUMS: every listed file present with its hash, and no regular file
 * the list does not name (links are not listed by the bundle builder and are not checked).
 * @returns {{ listed: number, mismatched: string[], missing: string[], unlisted: string[] }}
 */
export async function verifyPayloadSums(directory, { concurrency = 16 } = {}) {
  const listed = new Map()
  for (const line of readFileSync(join(directory, 'SHA256SUMS'), 'utf8').split('\n')) {
    if (line.trim() === '') continue
    const match = /^([0-9a-f]{64}) [ *](.+)$/.exec(line)
    if (match === null) throw new Error(`the payload SHA256SUMS has a malformed line: ${JSON.stringify(line.slice(0, 80))}`)
    listed.set(match[2], match[1])
  }
  const mismatched = []
  const missing = []
  const entries = [...listed]
  let next = 0
  const worker = async () => {
    while (next < entries.length) {
      const [path, expected] = entries[next++]
      const absolute = join(directory, ...path.split('/'))
      if (!existsSync(absolute) || !lstatSync(absolute).isFile()) { missing.push(path); continue }
      if (await sha256File(absolute) !== expected) mismatched.push(path)
    }
  }
  await Promise.all(Array.from({ length: concurrency }, worker))
  const unlisted = listFiles(directory).filter(path => path !== 'SHA256SUMS' && !listed.has(path))
  return { listed: listed.size, mismatched: mismatched.sort(), missing: missing.sort(), unlisted: unlisted.sort() }
}

/** @returns problem texts for payload files the packager would drop (PACKAGER_SKIPPED_NAMES); empty when none. */
export function skippedNameProblems(directory) {
  const skipped = listFiles(directory).filter(path => PACKAGER_SKIPPED_NAMES.includes(path.split('/').pop())).sort()
  if (skipped.length === 0) return []
  return [`${skipped.length} payload files have a name electron-builder never copies (${PACKAGER_SKIPPED_NAMES.join(', ')}), `
    + `so the installed app would fail its SHA256SUMS check: ${skipped.slice(0, 3).join(', ')}${skipped.length > 3 ? ', …' : ''}`]
}

/**
 * The payload folders inside electron-builder's output: `<x>-unpacked/resources/<resource>` (Windows, Linux) and
 * `<mac folder>/<name>.app/Contents/Resources/<resource>` (macOS).
 * @returns absolute paths, sorted.
 */
export function packagedPayloadDirectories(artifacts, resource) {
  const found = []
  const isDirectory = path => existsSync(path) && lstatSync(path).isDirectory()
  for (const entry of readdirSync(artifacts, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const folder = join(artifacts, entry.name)
    if (isDirectory(join(folder, 'resources', resource))) found.push(join(folder, 'resources', resource))
    for (const app of readdirSync(folder, { withFileTypes: true })) {
      const inApp = join(folder, app.name, 'Contents', 'Resources', resource)
      if (app.isDirectory() && app.name.endsWith('.app') && isDirectory(inApp)) found.push(inApp)
    }
  }
  return found.sort()
}

/** @returns the problem texts of a verifyPayloadSums result. */
export function sumsProblems(result) {
  const sample = paths => paths.slice(0, 3).join(', ') + (paths.length > 3 ? ', …' : '')
  const problems = []
  if (result.missing.length > 0) problems.push(`${result.missing.length} files SHA256SUMS lists are missing from the payload: ${sample(result.missing)}`)
  if (result.mismatched.length > 0) problems.push(`${result.mismatched.length} payload files differ from SHA256SUMS: ${sample(result.mismatched)}`)
  if (result.unlisted.length > 0) {
    problems.push(`${result.unlisted.length} payload files are not in SHA256SUMS (a bundle that has been run, or a modified one; `
      + `use a fresh extract of the archive): ${sample(result.unlisted)}`)
  }
  return problems
}

/**
 * @returns the `payload` record of desktop-build-info.json. `sums_verified` holds only when the payload passed in AND
 * the copy inside the packaged app (`packaged`, when checked) both match SHA256SUMS.
 */
export function payloadRecord(payload, { interim, sums, packaged }) {
  return {
    name: payload.info.name ?? null,
    version: payload.info.version ?? null,
    target: payload.info.target ?? null,
    agent_commit: payload.info.agent_commit ?? null,
    harness_commit: payload.info.sources?.harness?.commit ?? null,
    release_grade: payload.info.release_grade ?? null,
    build_info_sha256: payload.infoSha256,
    lock_sha256: payload.lockSha256,
    sha256sums_sha256: payload.sumsSha256,
    sums_verified: sums !== undefined && (packaged === undefined || packaged.verified),
    files: sums?.listed ?? null,
    packaged: packaged === undefined ? null : { path: packaged.path, verified: packaged.verified, files: packaged.files },
    interim,
    interim_note: payload.interimNote,
  }
}
