/**
 * The Office deadlines of the desktop runtime smoke (series patch 16, apps/desktop/scripts/oso-smoke-office.mjs). The
 * smoke (smoke-runtime.ts) runs in prepare:dsh and again on the packaged app, and gives the Office Kit a temporary
 * profile. On macOS Intel CI runners one LibreOffice operation ran past the Office Kit's 60 s deadline, so for a darwin
 * x64 runtime that profile sets the Office Kit's `timeoutMs` to 180 s and the requests around it get room for it; every
 * other runtime keeps the upstream smoke. The module runs from the series itself; with the applied tree
 * (OSO_DESKTOP_TREE) the Office Kit's own setting, the bundle row the smoke restates and the smoke's use of the module
 * are checked too.
 */
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import { appliedTree, seriesNewFile, temporaryDirectory, treeSkip } from './support.mjs'

const MODULE = 'apps/desktop/scripts/oso-smoke-office.mjs'
const UPSTREAM = { timeoutMs: 60_000, conversionDeadlineMs: 120_000, operationsDeadlineMs: 240_000 }
const OTHER_RUNTIMES = [['darwin', 'arm64'], ['linux', 'x64'], ['linux', 'arm64'], ['win32', 'x64']]

/** @returns the module, written from the series into a temporary folder. */
async function smokeOffice(t) {
  const directory = temporaryDirectory(t, 'oso-desktop-smoke-office-')
  writeFileSync(join(directory, 'oso-smoke-office.mjs'), seriesNewFile(MODULE))
  return import(pathToFileURL(join(directory, 'oso-smoke-office.mjs')).href)
}

/** @returns the `key: value` lines of the `config` of the row `id` in a Cordis patch list, in order. */
function rowConfig(yaml, id) {
  const lines = yaml.split('\n')
  const start = lines.findIndex(line => line.trim() === `- id: ${id}`)
  assert.notEqual(start, -1, `row ${id}`)
  const indent = lines[start].indexOf('-')
  const config = []
  let inConfig = false
  for (const line of lines.slice(start + 1)) {
    if (line.trim() === '' || line.trim().startsWith('#')) { if (inConfig) break; continue }
    const depth = line.search(/\S/)
    if (depth <= indent) break
    if (depth === indent + 2) { inConfig = line.trim() === 'config:'; continue }
    if (inConfig) config.push(line.trim())
  }
  return config
}

test('a macOS Intel runtime gets 180 s in the smoke profile, with request deadlines the Office Kit times out within', async (t) => {
  const { osoSmokeOffice, fetchWithoutResponseTimeout } = await smokeOffice(t)
  const office = osoSmokeOffice({ platform: 'darwin', arch: 'x64' })
  assert.equal(office.timeoutMs, 180_000)
  assert.equal(office.profileRows, [
    '- id: office-kit', '  config:', "    outputDirectory: !!js dshHomePath('office-kit', 'outputs')", '    timeoutMs: 180000', '',
  ].join('\n'))
  // One PDF conversion: 180 + 60 s. Image rendering, conversion and xlsx recalculation: 3 x 180 + 60 s.
  assert.equal(office.conversionDeadlineMs, 240_000)
  assert.equal(office.operationsDeadlineMs, 600_000)
  // Node's fetch would give up on the operations response after 300 s.
  assert.equal(office.fetch, fetchWithoutResponseTimeout)
})

test('every other runtime keeps the upstream smoke: no profile row, 120 s and 240 s, Node\'s fetch', async (t) => {
  const { osoSmokeOffice } = await smokeOffice(t)
  for (const [platform, arch] of OTHER_RUNTIMES) {
    const office = osoSmokeOffice({ platform, arch })
    assert.deepEqual({ timeoutMs: office.timeoutMs, conversionDeadlineMs: office.conversionDeadlineMs,
      operationsDeadlineMs: office.operationsDeadlineMs }, UPSTREAM, `${platform}-${arch}`)
    assert.equal(office.profileRows, '', `${platform}-${arch}`)
    assert.equal(office.fetch, globalThis.fetch, `${platform}-${arch}`)
  }
})

test('on every runtime the Office Kit\'s own deadline fires before a request\'s, and fetch never cuts a request short', async (t) => {
  const { osoSmokeOffice, SMOKE_OPERATIONS_PER_REQUEST, FETCH_RESPONSE_TIMEOUT_MS } = await smokeOffice(t)
  assert.equal(SMOKE_OPERATIONS_PER_REQUEST, 3)
  assert.equal(FETCH_RESPONSE_TIMEOUT_MS, 300_000)
  for (const [platform, arch] of [['darwin', 'x64'], ...OTHER_RUNTIMES]) {
    const office = osoSmokeOffice({ platform, arch })
    assert.ok(office.conversionDeadlineMs >= office.timeoutMs + 60_000, `${platform}-${arch} conversion`)
    assert.ok(office.operationsDeadlineMs >= 3 * office.timeoutMs + 60_000, `${platform}-${arch} operations`)
    if (office.fetch === globalThis.fetch) {
      assert.ok(Math.max(office.conversionDeadlineMs, office.operationsDeadlineMs) < FETCH_RESPONSE_TIMEOUT_MS)
    }
  }
})

test('the request without fetch\'s response timeouts returns the response as received and stops at its deadline', async (t) => {
  const { fetchWithoutResponseTimeout } = await smokeOffice(t)
  const server = createServer((request, response) => {
    if (request.url === '/late') { setTimeout(() => response.end('late'), 2_000).unref(); return }
    if (request.url === '/failed') { response.statusCode = 500; response.end('OfficeKitError: failed'); return }
    response.setHeader('x-cookie', request.headers.cookie ?? '')
    response.end(Buffer.from('%PDF-1.7\n%%EOF\n'))
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => { server.closeAllConnections(); server.close() })
  const base = `http://127.0.0.1:${server.address().port}`
  const ok = await fetchWithoutResponseTimeout(new URL('/pdf', base), { headers: { cookie: 'k=v' }, signal: AbortSignal.timeout(5_000) })
  assert.equal(ok.ok, true)
  assert.equal(ok.headers.get('x-cookie'), 'k=v')
  assert.equal(Buffer.from(await ok.arrayBuffer()).toString(), '%PDF-1.7\n%%EOF\n')
  const failed = await fetchWithoutResponseTimeout(new URL('/failed', base), { signal: AbortSignal.timeout(5_000) })
  assert.equal(failed.ok, false)
  assert.equal(failed.status, 500)
  assert.equal(await failed.text(), 'OfficeKitError: failed')
  await assert.rejects(fetchWithoutResponseTimeout(new URL('/late', base), { signal: AbortSignal.timeout(200) }),
    { name: 'TimeoutError' })
  await assert.rejects(fetchWithoutResponseTimeout('https://127.0.0.1/'), TypeError)
})

test('the smoke row is the Office Kit\'s own setting and restates the bundle row it replaces', { skip: treeSkip }, async () => {
  const { osoSmokeOffice, OFFICE_KIT_DEFAULT_TIMEOUT_MS } = await import(pathToFileURL(join(appliedTree, ...MODULE.split('/'))).href)
  const kit = readFileSync(join(appliedTree, 'packages', 'document', 'office-kit', 'src', 'index.ts'), 'utf8')
  // The Office Kit's deadline of one LibreOffice operation: `timeoutMs` of its config, passed to the converter.
  const field = /^ {2}timeoutMs: z\.natural\(\)\.min\(1\)\.max\(2_147_483_647\)\.default\((\d[\d_]*)\),$/mu.exec(kit)
  assert.ok(field, 'office-kit Config has timeoutMs')
  assert.equal(Number(field[1].replaceAll('_', '')), OFFICE_KIT_DEFAULT_TIMEOUT_MS)
  assert.match(kit, /const \{[^}]*\btimeoutMs\b[^}]*\} = config\s+this\.options = \{ timeoutMs,/u)
  assert.match(kit, /module\.createConverter\(\{ \.\.\.this\.options, resolveEnginePackage \}\)/u)
  // A patch row replaces the row's whole config: the smoke row is the bundle's config plus timeoutMs.
  const bundle = readFileSync(join(appliedTree, 'packages', 'bundle', 'web-app', 'cordis.patch.yml'), 'utf8')
  const office = osoSmokeOffice({ platform: 'darwin', arch: 'x64' })
  assert.deepEqual(rowConfig(office.profileRows, 'office-kit'), [...rowConfig(bundle, 'office-kit'), `timeoutMs: ${office.timeoutMs}`])
})

test('both runtime smokes take the profile row, the deadlines and the fetch of their Office requests from the module', { skip: treeSkip }, () => {
  const scripts = join(appliedTree, 'apps', 'desktop', 'scripts')
  const read = name => readFileSync(join(scripts, name), 'utf8')
  // prepare:dsh and the packaged smoke both run smokeDesktopRuntime with the verified runtime descriptor.
  assert.match(read('prepare-dsh.ts'), /smokePreparedRuntime\(DSH_OUTPUT_ROOT, NODE, RUNTIME_ROOT, descriptor\)/u)
  assert.match(read('smoke-packaged-runtime.ts'), /await smokePreparedRuntime\(/u)
  assert.match(read('smoke-prepared-runtime.ts'), /await smokeDesktopRuntime\(root, node, descriptor, environment, resourcesRuntime\)/u)
  const smoke = read('smoke-runtime.ts')
  assert.match(smoke, /^import \{ osoSmokeOffice \} from '\.\/oso-smoke-office\.mjs'$/mu)
  assert.match(smoke, /const office = osoSmokeOffice\(runtime\)/u)
  assert.match(smoke, /writeFileSync\(join\(profile, 'cordis\.patch\.yml'\), '- id: webserver\\n {2}config:\\n {4}host: 127\.0\.0\.1\\n {4}port: 0\\n' \+ office\.profileRows\)/u)
  const requests = [...smoke.matchAll(/(\S+)\(new URL\(`\/desktop-smoke-office(-operations)?\/\$\{extension\}`, ready\.url\), \{\s+headers: \{ cookie \}, signal: AbortSignal\.timeout\(([^)]+)\),/gu)]
  assert.deepEqual(requests.map(([, call, operations, deadline]) => [call, operations ?? '', deadline]), [
    ['office.fetch', '', 'office.conversionDeadlineMs'],
    ['office.fetch', '-operations', 'office.operationsDeadlineMs'],
  ])
})
