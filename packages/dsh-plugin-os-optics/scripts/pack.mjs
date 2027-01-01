#!/usr/bin/env node
// Pack the already-built plugin into PKG/dist and print the absolute tarball path as the LAST stdout line.
// Usage: npm run pack:plugin   (run `npm run build` first)
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const PKG_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const DIST = join(PKG_DIR, 'dist')
const REQUIRED_BUILD = ['lib/index.js', 'lib/client.js', 'lib/os-optics-headless.mjs', 'lib/os-optics-headless.patch.yml', 'lib/os-optics-run-host.mjs']
// NOTICE.md carries the license of the adapted upstream code in lib/os-optics-headless.mjs (src/headless.ts); the build
// strips source comments, so the tarball must not ship without it.
const REQUIRED_IN_TARBALL = ['package.json', 'lib/index.js', 'lib/client.js', 'lib/os-optics-headless.mjs', 'lib/os-optics-headless.patch.yml', 'lib/os-optics-run-host.mjs', 'cordis.patch.yml', 'locale/en.json', 'icon.svg', 'NOTICE.md']

function fail(message) {
  console.error(`pack: ${message}`)
  process.exit(1)
}

const missingBuild = REQUIRED_BUILD.filter(f => !existsSync(join(PKG_DIR, f)))
if (missingBuild.length > 0) fail(`build output missing (${missingBuild.join(', ')}); run \`npm run build\` first`)

mkdirSync(DIST, { recursive: true })
// Under `npm run`, npm_execpath is npm's own CLI script; otherwise use npm from PATH, and on Windows, where that is a
// `.cmd` file Node does not start, the npm that is installed beside Node.
const besideNode = join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js')
const npmCli = process.env.npm_execpath && /npm-cli\.c?js$/.test(process.env.npm_execpath) ? process.env.npm_execpath
  : process.platform === 'win32' && existsSync(besideNode) ? besideNode : undefined
const [cmd, prefix] = npmCli ? [process.execPath, [npmCli]] : ['npm', []]
let raw
try {
  raw = execFileSync(cmd, [...prefix, 'pack', '--json', '--pack-destination', DIST], {
    cwd: PKG_DIR, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'],
  })
} catch (e) {
  fail(`npm pack failed (exit ${e.status ?? e.signal})`)
}

let info
try {
  // npm may print lifecycle noise before the JSON array; take the array.
  info = JSON.parse(raw.slice(raw.indexOf('[')))[0]
} catch {
  fail(`could not parse npm pack --json output:\n${raw}`)
}
const tarball = resolve(DIST, info.filename)
if (!existsSync(tarball)) fail(`npm pack reported ${info.filename} but ${tarball} does not exist`)
const files = new Set(info.files.map(f => f.path))
const missing = REQUIRED_IN_TARBALL.filter(f => !files.has(f))
if (missing.length > 0) fail(`tarball ${tarball} lacks ${missing.join(', ')}; contents: ${[...files].sort().join(', ')}`)

console.error(`pack: ${info.name}@${info.version}, ${files.size} files, ${info.size} bytes: ${[...files].sort().join(', ')}`)
console.log(tarball)
