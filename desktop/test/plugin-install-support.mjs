/**
 * Helpers for the workbench-plugin install tests (patch 0005, `installOsoPlugin` in apps/desktop/src/oso-supervisor.ts):
 * a small tar writer and reader for synthetic package tarballs, synthetic dsh plugin packages, file snapshots, and the
 * Host environment of a temporary profile. Node built-ins only.
 */
import { createHash } from 'node:crypto'
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { gunzipSync, gzipSync } from 'node:zlib'

const BLOCK = 512

/** @returns SHA-256 hex of the bytes. */
export function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

/** @returns the lockfile integrity of the bytes (`sha512-<base64>`). */
export function integrity(bytes) {
  return `sha512-${createHash('sha512').update(bytes).digest('base64')}`
}

function octal(value, width) {
  return `${value.toString(8).padStart(width - 1, '0')}\0`
}

function header({ name, size, type, linkname = '', prefix = '' }) {
  const block = Buffer.alloc(BLOCK)
  block.write(name, 0, 100, 'utf8')
  block.write(octal(0o644, 8), 100, 'latin1')
  block.write(octal(0, 8), 108, 'latin1')
  block.write(octal(0, 8), 116, 'latin1')
  block.write(octal(size, 12), 124, 'latin1')
  block.write(octal(0o5000000000, 12), 136, 'latin1')
  block.write('        ', 148, 'latin1')
  block.write(type, 156, 'latin1')
  block.write(linkname, 157, 100, 'utf8')
  block.write('ustar\0', 257, 'latin1')
  block.write('00', 263, 'latin1')
  block.write(prefix, 345, 155, 'utf8')
  let sum = 0
  for (const byte of block) sum += byte
  block.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 'latin1')
  return block
}

function padded(body) {
  const rest = body.length % BLOCK
  return rest === 0 ? body : Buffer.concat([body, Buffer.alloc(BLOCK - rest)])
}

function paxBody(records) {
  let text = ''
  for (const [key, value] of records) {
    const tail = ` ${key}=${value}\n`
    let length = Buffer.byteLength(tail) + 1
    while (String(length).length + Buffer.byteLength(tail) !== length) length = String(length).length + Buffer.byteLength(tail)
    text += `${String(length)}${tail}`
  }
  return Buffer.from(text, 'utf8')
}

/**
 * A gzip tar archive, as `npm pack` and GNU tar write them.
 * @param {Array<{path: string, content?: string | Buffer, type?: string, linkname?: string}>} entries - Archive paths
 *   (with their first segment, normally `package/`); `type` is a tar type flag (`0` file, `5` folder, `2` symlink).
 * @param {{format?: 'ustar' | 'pax' | 'gnu', paxSize?: boolean}} [options] - How long or non-ASCII names are written:
 *   ustar name + prefix, a pax `path` record, or a GNU `L` long name; `paxSize` also writes each size as a pax record.
 * @returns {Buffer} The .tgz bytes.
 */
export function tarball(entries, options = {}) {
  const format = options.format ?? 'pax'
  const blocks = []
  for (const entry of entries) {
    const type = entry.type ?? '0'
    const body = type === '0' ? Buffer.from(entry.content ?? '') : Buffer.alloc(0)
    const path = entry.path
    const ascii = /^[\x20-\x7e]*$/u.test(path)
    let name = path
    let prefix = ''
    const records = []
    if (Buffer.byteLength(path) > 100 || !ascii) {
      if (format === 'gnu') {
        const long = Buffer.from(`${path}\0`, 'utf8')
        blocks.push(header({ name: '././@LongLink', size: long.length, type: 'L' }), padded(long))
        name = path.slice(0, 99)
      } else if (format === 'ustar' && ascii) {
        let split = -1
        for (let index = path.lastIndexOf('/'); index > 0; index = path.lastIndexOf('/', index - 1)) {
          if (index <= 155 && path.length - index - 1 <= 100) { split = index; break }
        }
        if (split === -1) throw new Error(`ustar cannot hold ${path}`)
        prefix = path.slice(0, split)
        name = path.slice(split + 1)
      } else {
        records.push(['path', path])
        name = Buffer.from(path).subarray(0, 99).toString('latin1').replace(/[^\x20-\x7e]/gu, '_')
      }
    }
    if (options.paxSize === true && type === '0') records.push(['size', String(body.length)])
    if (records.length > 0) {
      const pax = paxBody(records)
      blocks.push(header({ name: 'PaxHeader', size: pax.length, type: 'x' }), padded(pax))
    }
    const size = options.paxSize === true && type === '0' ? 0 : body.length
    blocks.push(header({ name, prefix, size, type, linkname: entry.linkname }))
    if (body.length > 0) blocks.push(padded(body))
  }
  blocks.push(Buffer.alloc(BLOCK * 2))
  return gzipSync(Buffer.concat(blocks))
}

/**
 * The files of a .tgz this module wrote (or `npm pack` wrote), with their bytes, the first path segment removed.
 * Independent of the reader under test.
 * @param {Buffer} archive - .tgz bytes.
 * @returns {Map<string, Buffer>} Package-relative path to bytes.
 */
export function tarballContents(archive) {
  const tar = gunzipSync(archive)
  const files = new Map()
  let offset = 0
  let pending
  const text = (buffer, start, length) => {
    const field = buffer.subarray(start, start + length)
    const end = field.indexOf(0)
    return field.toString('utf8', 0, end === -1 ? length : end)
  }
  while (offset + BLOCK <= tar.length && tar[offset] !== 0) {
    const head = tar.subarray(offset, offset + BLOCK)
    const type = String.fromCharCode(head[156] || 0x30)
    let size = Number.parseInt(text(head, 124, 12).trim() || '0', 8)
    if (pending?.size !== undefined) size = pending.size
    const body = tar.subarray(offset + BLOCK, offset + BLOCK + size)
    offset += BLOCK + Math.ceil(size / BLOCK) * BLOCK
    if (type === 'x') {
      pending = {}
      for (const line of body.toString('utf8').split('\n').filter(Boolean)) {
        const record = line.slice(line.indexOf(' ') + 1)
        const key = record.slice(0, record.indexOf('='))
        const value = record.slice(record.indexOf('=') + 1)
        if (key === 'path') pending.path = value
        if (key === 'size') pending.size = Number(value)
      }
      continue
    }
    if (type === 'L') { pending = { path: text(body, 0, body.length) }; continue }
    const prefix = text(head, 345, 155)
    const name = pending?.path ?? (prefix === '' ? text(head, 0, 100) : `${prefix}/${text(head, 0, 100)}`)
    pending = undefined
    if (type !== '0') continue
    files.set(name.slice(name.indexOf('/') + 1), Buffer.from(body))
  }
  return files
}

/**
 * Files of a synthetic dsh plugin package (a manifest the plugin manager accepts: engines.dsh, a bundle patch, host
 * code and a client bundle, as the workbench package has).
 * @param {string} name - Package name.
 * @param {string} version - Package version.
 * @param {string} dshVersion - The runtime version for `engines.dsh`.
 * @param {string} build - Text that makes this build's bytes its own.
 * @returns {Record<string, string>} Package-relative path to text.
 */
export function pluginFiles(name, version, dshVersion, build) {
  return {
    'package.json': `${JSON.stringify({
      name, version, private: true, license: 'MIT', type: 'module', main: 'lib/index.js',
      exports: { '.': './lib/index.js', './client': './lib/client.js', './package.json': './package.json' },
      engines: { dsh: dshVersion },
      dsh: { manifestVersion: 1, bundle: { patch: './cordis.patch.yml' }, client: { platform: 'web' } },
    }, null, 2)}\n`,
    'cordis.patch.yml': '[]\n',
    'lib/index.js': `// ${name} host code, build ${build}\nexport const name = ${JSON.stringify(name)}\nexport const build = ${JSON.stringify(build)}\n`,
    'lib/client.js': `// ${name} client bundle, build ${build}\nexport const build = ${JSON.stringify(build)}\n`,
  }
}

/** @returns a package .tgz of `files` under `package/`. */
export function packageTarball(files, options) {
  return tarball(Object.entries(files).map(([path, content]) => ({ path: `package/${path}`, content })), options)
}

/** @returns every file below `root` (symlinks as files), as `/` paths to SHA-256, sorted. */
export function snapshot(root) {
  const out = {}
  const walk = (base) => {
    for (const entry of readdirSync(base === '' ? root : join(root, ...base.split('/')), { withFileTypes: true })) {
      const relative = base === '' ? entry.name : `${base}/${entry.name}`
      if (entry.isDirectory()) walk(relative)
      else out[relative] = sha256(readFileSync(join(root, ...relative.split('/'))))
    }
  }
  walk('')
  return Object.fromEntries(Object.entries(out).sort(([left], [right]) => (left < right ? -1 : 1)))
}

/**
 * A temporary Host environment, as the launcher's child environment has it: HOME, TMPDIR, XDG_*, DSH_HOME,
 * DSH_AGENTS_HOME and the npm user config all under `root`, nothing inherited but PATH (and SystemRoot on Windows).
 * @param {string} root - Temporary folder.
 * @returns {{environment: NodeJS.ProcessEnv, dshHome: string, profile: string}} The environment and its profile.
 */
export function hostEnvironment(root) {
  const folders = {
    HOME: 'home', USERPROFILE: 'home', TMPDIR: 'tmp', TEMP: 'tmp', TMP: 'tmp', XDG_DATA_HOME: 'xdg/data', XDG_CACHE_HOME: 'xdg/cache',
    XDG_CONFIG_HOME: 'xdg/config', XDG_STATE_HOME: 'xdg/state', LOCALAPPDATA: 'local', APPDATA: 'roaming',
    DSH_HOME: 'dsh', DSH_AGENTS_HOME: 'agents',
  }
  const environment = { PATH: process.env.PATH ?? '', LANG: 'C.UTF-8' }
  if (process.env.SystemRoot !== undefined) environment.SystemRoot = process.env.SystemRoot
  for (const [name, folder] of Object.entries(folders)) {
    environment[name] = join(root, ...folder.split('/'))
    mkdirSync(environment[name], { recursive: true })
  }
  environment.npm_config_userconfig = join(root, 'xdg', 'config', 'npmrc')
  writeFileSync(environment.npm_config_userconfig, '')
  const profile = join(environment.DSH_HOME, 'profiles', 'desktop')
  return { environment, dshHome: environment.DSH_HOME, profile }
}

/**
 * Write a desktop profile the way the runtime's initProfile does for `createPluginProfile` (manifest with the
 * profile's bundles, an empty root overlay, a hoisted pnpm workspace).
 * @param {string} profile - Profile folder.
 */
export function writeDesktopProfile(profile) {
  mkdirSync(profile, { recursive: true })
  writeFileSync(join(profile, 'package.json'), `${JSON.stringify({
    name: 'dsh-profile-desktop', private: true, dependencies: {},
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', '@deepseek-ai/dsh-desktop-host'] } },
  }, null, 2)}\n`)
  writeFileSync(join(profile, 'cordis.patch.yml'), '[]\n')
  writeFileSync(join(profile, 'pnpm-workspace.yaml'), 'packages:\n  - .\n\nnodeLinker: hoisted\nautoInstallPeers: false\n')
}
