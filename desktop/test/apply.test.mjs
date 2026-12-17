import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, extname, join, relative } from 'node:path'
import test from 'node:test'
import { APPLIED_MARKER, applySeries, copyBrand, desktopFileDigest, PatchApplyError, readDesktopFile, readSeries } from '../scripts/lib/apply.mjs'
import { lfBytes } from '../scripts/lib/git.mjs'
import { brandDirectory, desktopDirectory, harnessRoot, patchesDirectory, readBrand, readPin, readProduct } from '../scripts/lib/paths.mjs'
import { exportUpstream } from '../scripts/lib/upstream.mjs'
import { appliedTree, temporaryDirectory, treeSkip } from './support.mjs'

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')
const pin = readPin()
const product = readProduct()
const brand = readBrand()
const IMAGE = new Set(['.png', '.svg', '.ico', '.icns', '.jpg', '.jpeg', '.bmp', '.webp'])

function walk(root, skip = new Set(['node_modules', '.desktop-build', 'lib', 'dist'])) {
  const files = []
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (skip.has(entry.name)) continue
    const path = join(root, entry.name)
    if (entry.isDirectory()) files.push(...walk(path, skip))
    else if (entry.isFile()) files.push(path)
  }
  return files
}

/** A synthetic desktop directory with one patch over a one-file tree. */
function synthetic(t, patchBody) {
  const root = temporaryDirectory(t)
  const desktop = join(root, 'desktop')
  const tree = join(root, 'tree')
  mkdirSync(join(desktop, 'patches'), { recursive: true })
  mkdirSync(tree)
  writeFileSync(join(tree, 'greeting.txt'), 'hello\nupstream\n')
  writeFileSync(join(desktop, 'patches', '0001-change.patch'), patchBody)
  writeFileSync(join(desktop, 'patches', 'series'), '# order matters\n0001-change.patch\n')
  return { desktop, tree }
}
const patch = (from, to) => `--- a/greeting.txt\n+++ b/greeting.txt\n@@ -1,2 +1,2 @@\n hello\n-${from}\n+${to}\n`

test('the series lists every patch once, in numbered order', () => {
  const series = readSeries(desktopDirectory())
  const files = readdirSync(patchesDirectory()).filter(name => name.endsWith('.patch')).sort()
  assert.deepEqual(series, files)
  assert.deepEqual(series.map(name => Number(name.slice(0, 4))), series.map((_, index) => index + 1))
})

test('a patch that applies changes the tree', (t) => {
  const { desktop, tree } = synthetic(t, patch('upstream', 'os optics'))
  const applied = applySeries(tree, desktop)
  assert.deepEqual(applied.map(entry => entry.name), ['0001-change.patch'])
  assert.equal(readFileSync(join(tree, 'greeting.txt'), 'utf8'), 'hello\nos optics\n')
})

test('a hunk that does not apply fails loudly, names the patch and leaves the file untouched', (t) => {
  const { desktop, tree } = synthetic(t, patch('something else', 'os optics'))
  assert.throws(() => applySeries(tree, desktop), (error) => {
    assert.ok(error instanceof PatchApplyError)
    assert.equal(error.patch, '0001-change.patch')
    assert.match(error.message, /0001-change\.patch does not apply/)
    return true
  })
  assert.equal(readFileSync(join(tree, 'greeting.txt'), 'utf8'), 'hello\nupstream\n')
})

test('apply-patches.mjs without --tree is a usage error and creates nothing', (t) => {
  const root = temporaryDirectory(t)
  const tree = join(root, 'tree')
  const result = spawnSync(process.execPath, [join(desktopDirectory(), 'scripts', 'apply-patches.mjs')], { encoding: 'utf8' })
  assert.equal(result.status, 2, 'usage error without --tree')
  assert.equal(existsSync(tree), false)
})

test('the brand record matches the rendered files and the current product icon', () => {
  assert.equal(brand.source_icon_sha256, desktopFileDigest(join(desktopDirectory(), product.icon)))
  for (const file of brand.files) {
    assert.equal(desktopFileDigest(join(brandDirectory(), 'files', file.path)), file.sha256, file.path)
  }
})

/** Run `body` with the user's Git configured the way a Windows clone often is (process environment only). */
function withUserGitConfig(entries, body) {
  const saved = Object.fromEntries(Object.keys(process.env).filter(name => name.startsWith('GIT_CONFIG_')).map(name => [name, process.env[name]]))
  process.env.GIT_CONFIG_COUNT = String(entries.length)
  entries.forEach(([key, value], index) => { process.env[`GIT_CONFIG_KEY_${index}`] = key; process.env[`GIT_CONFIG_VALUE_${index}`] = value })
  try { return body() } finally {
    for (const name of Object.keys(process.env)) if (name.startsWith('GIT_CONFIG_')) delete process.env[name]
    Object.assign(process.env, saved)
  }
}
const CRLF_USER = [['core.autocrlf', 'true'], ['core.eol', 'crlf'], ['core.safecrlf', 'true']]
const crlf = text => text.replaceAll('\n', '\r\n')

test('a patch writes the same LF bytes whatever the user\'s Git line-ending settings', (t) => {
  const { desktop, tree } = synthetic(t, patch('upstream', 'os optics'))
  withUserGitConfig(CRLF_USER, () => applySeries(tree, desktop))
  assert.equal(readFileSync(join(tree, 'greeting.txt'), 'utf8'), 'hello\nos optics\n')
})

test('a patch file checked out with CRLF line ends applies as its LF bytes and records the LF digest', (t) => {
  const { desktop, tree } = synthetic(t, crlf(patch('upstream', 'os optics')))
  const applied = withUserGitConfig(CRLF_USER, () => applySeries(tree, desktop))
  assert.equal(readFileSync(join(tree, 'greeting.txt'), 'utf8'), 'hello\nos optics\n')
  assert.equal(applied[0].sha256, sha256(Buffer.from(patch('upstream', 'os optics'))))
})

test('line ends are converted only when every line has CRLF; a carriage return inside LF text is content', () => {
  assert.equal(lfBytes(Buffer.from('a\r\nb\r\n')).toString(), 'a\nb\n')
  assert.equal(lfBytes(Buffer.from('a\r\nb')).toString(), 'a\nb')
  for (const text of ['a\nb\n', 'a\r\nb\n', 'no line feed\r', '']) assert.equal(lfBytes(Buffer.from(text)).toString(), text)
})

test('the brand check and copy do not depend on how the checkout wrote line ends', (t) => {
  // A desktop folder as a core.autocrlf=true checkout without .gitattributes leaves it: every SVG with CRLF.
  const root = temporaryDirectory(t)
  const desktop = join(root, 'desktop')
  cpSync(join(desktopDirectory(), 'product.json'), join(desktop, 'product.json'))
  cpSync(brandDirectory(), join(desktop, 'brand'), { recursive: true })
  const icon = join(desktop, product.icon)
  mkdirSync(dirname(icon), { recursive: true })
  writeFileSync(icon, crlf(readDesktopFile(join(desktopDirectory(), product.icon)).toString('utf8')))
  const tree = join(root, 'tree')
  let converted = 0
  for (const file of brand.files) {
    const source = join(desktop, 'brand', 'files', file.path)
    if (extname(file.path) === '.svg') { writeFileSync(source, crlf(readDesktopFile(source).toString('utf8'))); converted++ }
    mkdirSync(dirname(join(tree, file.path)), { recursive: true })
    writeFileSync(join(tree, file.path), 'upstream image')
  }
  assert.ok(converted > 0, 'the brand has text files')
  assert.equal(copyBrand(tree, desktop, product), brand.files.length)
  for (const file of brand.files) assert.equal(sha256(readFileSync(join(tree, file.path))), file.sha256, file.path)
})

test('the applied tree carries the whole series, the product files and the brand', { skip: treeSkip }, () => {
  const record = JSON.parse(readFileSync(join(appliedTree, APPLIED_MARKER), 'utf8'))
  assert.equal(record.tag, pin.tag)
  assert.equal(record.commit, pin.commit)
  assert.deepEqual(record.patches.map(entry => entry.name), readSeries(desktopDirectory()))
  for (const entry of record.patches) assert.equal(entry.sha256, desktopFileDigest(join(patchesDirectory(), entry.name)))
  assert.deepEqual(JSON.parse(readFileSync(join(appliedTree, 'apps', 'desktop', 'oso-product.json'), 'utf8')), product)
  for (const file of brand.files) assert.equal(sha256(readFileSync(join(appliedTree, file.path))), file.sha256, file.path)
})

test('the packaged app finds its payload in the resource folder product.json names', { skip: treeSkip }, () => {
  const generated = readFileSync(join(appliedTree, 'apps', 'desktop', 'src', 'oso-product.ts'), 'utf8')
  assert.ok(generated.includes(`"payloadResource":${JSON.stringify(product.payloadResource)}`))
  const supervisor = readFileSync(join(appliedTree, 'apps', 'desktop', 'src', 'oso-supervisor.ts'), 'utf8')
  assert.match(supervisor, /if \(packaged\) return join\(resourcesPath, OSO_PRODUCT_DATA\.payloadResource\)/)
})

test('no upstream brand image survives and every image in the brand folders is replaced', { skip: treeSkip }, (t) => {
  const source = process.env.OSO_DESKTOP_UPSTREAM_GIT
  if (source === undefined) { t.skip('OSO_DESKTOP_UPSTREAM_GIT (local clone or URL of the upstream repository) is not set'); return }
  const upstream = join(temporaryDirectory(t), 'upstream')
  exportUpstream(pin, upstream, source)
  const listed = new Set(brand.files.map(file => file.path))
  const upstreamHashes = new Set()
  for (const directory of new Set(brand.files.map(file => dirname(file.path)))) {
    for (const name of readdirSync(join(upstream, directory))) {
      const path = `${directory}/${name}`
      if (!IMAGE.has(extname(name).toLowerCase())) continue
      assert.ok(listed.has(path), `${path} is an upstream image the brand does not replace`)
      upstreamHashes.add(sha256(readFileSync(join(upstream, path))))
    }
  }
  for (const file of brand.files) assert.notEqual(sha256(readFileSync(join(upstream, file.path))), file.sha256, `${file.path} equals upstream`)
  const survivors = [join('apps', 'desktop'), join('apps', 'web', 'public')].flatMap(root => walk(join(appliedTree, root)))
    .filter(path => IMAGE.has(extname(path).toLowerCase()) && upstreamHashes.has(sha256(readFileSync(path))))
    .map(path => relative(appliedTree, path))
  assert.deepEqual(survivors, [])
})

test('the patched sources register no dsh:// handler and no dsh command menu, and keep dsh-app standard and secure', { skip: treeSkip }, () => {
  const main = readFileSync(join(appliedTree, 'apps', 'desktop', 'src', 'main.ts'), 'utf8')
  assert.doesNotMatch(main, /setAsDefaultProtocolClient/)
  assert.doesNotMatch(main, /messages\.cliCommandMenu/)
  const scheme = new URL(product.rendererOrigin).protocol.slice(0, -1)
  const ipc = readFileSync(join(appliedTree, 'apps', 'desktop', 'src', 'ipc.ts'), 'utf8')
  assert.match(ipc, new RegExp(`export const SCHEME = '${scheme}'`))
  assert.match(main, /registerSchemesAsPrivileged\(\[\{\s*scheme: SCHEME,\s*privileges: \{\s*standard: true,\s*secure: true,/)
})

test('every row the desktop Host bundle itself inserts and the desktop layer disables ships disabled', { skip: treeSkip }, () => {
  const layer = readFileSync(join(harnessRoot(), 'dsh', 'composition', 'os-optics-desktop.patch.yml'), 'utf8')
  const names = [...layer.matchAll(/name: '([^']+)'\n\s+disabled: true/g)].map(match => match[1])
  const host = readFileSync(join(appliedTree, 'apps', 'desktop-host', 'cordis.patch.yml'), 'utf8')
  const inserted = names.filter(name => host.includes(`'${name}'`))
  assert.ok(inserted.length > 0, 'the desktop Host bundle inserts none of the rows the desktop layer disables')
  for (const name of inserted) assert.match(host, new RegExp(`name: '${name.replaceAll('/', '\\/')}'\\n\\s+disabled: true`), name)
})

test('the shell sends no analytics, fetches no spell-check dictionaries and keeps its loopback connection when offline', { skip: treeSkip }, () => {
  const main = readFileSync(join(appliedTree, 'apps', 'desktop', 'src', 'main.ts'), 'utf8')
  assert.doesNotMatch(main, /analyticsEnabled = true/)
  assert.doesNotMatch(main, /analyticsEnabled = (?!false)/)
  assert.match(main, /^import '\.\/oso-network\.ts'$/m)
  const network = readFileSync(join(appliedTree, 'apps', 'desktop', 'src', 'oso-network.ts'), 'utf8')
  assert.match(network, /setSpellCheckerEnabled\(false\)/)
  // The connection row of the desktop Host bundle: the window reaches its own Host on loopback, so the browser's
  // offline report must not hold the connection back.
  const host = readFileSync(join(appliedTree, 'apps', 'desktop-host', 'cordis.patch.yml'), 'utf8')
  const row = host.split(/\n(?=- id: )/).find(block => block.startsWith('- id: connection') || block.includes('\n- id: connection'))
  assert.ok(row, 'the desktop Host bundle has no connection row')
  assert.match(row, /followBrowserNetwork: false/)
})
