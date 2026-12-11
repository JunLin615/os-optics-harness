#!/usr/bin/env node
// Smoke test for DSH version bumps: re-checks, against the INSTALLED pinned runtime, every runtime fact the
// workbench depends on. Checks read parsed values from the runtime (AST / exported functions / compiled types),
// never literal text of our own sources. Exit 1 when any check FAILs.
//
//   (a) engines.dsh is an exact version == installed @deepseek-ai/dsh == devDependency pin == `dsh --version`
//   (b) generated client slot catalog: `main` keyed/root, `sidebar.panellist` list/root with owner props size+active,
//       the `conversation.content` Factory declares conversation.composer.bar (and the other children we rely on)
//   (c) the conversation.content Factory still accepts our { variant, phase, hero } occurrence (tsc on a probe)
//   (d) Desktop origin: the runtime still treats dsh-app://app/ as the Desktop app origin; prints the stub's frame-ancestors
//   (e) lib/client.js (if built) requires only the pinned shell's platform modules (+ declared dsh.client.external)
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const PKG_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const requireFromPkg = createRequire(join(PKG_DIR, 'package.json'))
const ts = requireFromPkg('typescript')
const pkg = JSON.parse(readFileSync(join(PKG_DIR, 'package.json'), 'utf8'))

const rows = []
const record = (id, check, ok, detail) => rows.push({ id, check, status: ok === null ? 'INFO' : ok ? 'PASS' : 'FAIL', detail })
const pkgDir = name => dirname(requireFromPkg.resolve(`${name}/package.json`))
async function guarded(id, check, fn) {
  try { await fn() } catch (e) { record(id, check, false, `threw: ${e?.message ?? e}`) }
}

// ---------- (a) version pin ----------
await guarded('a', 'version pin', async () => {
  const pin = pkg.engines?.dsh
  const exact = typeof pin === 'string' && /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(pin)
  record('a', 'engines.dsh is an exact version', exact, `engines.dsh = ${JSON.stringify(pin)}`)
  const dev = pkg.devDependencies?.['@deepseek-ai/dsh']
  record('a', 'devDependencies pin == engines.dsh', dev === pin, `devDependencies['@deepseek-ai/dsh'] = ${JSON.stringify(dev)}`)
  const installed = JSON.parse(readFileSync(join(pkgDir('@deepseek-ai/dsh'), 'package.json'), 'utf8')).version
  record('a', 'installed @deepseek-ai/dsh == engines.dsh', installed === pin, `installed ${installed}`)
  // The plugin-compatibility gate compares against dsh-app-boot's version (getDshRuntimeVersion).
  const boot = JSON.parse(readFileSync(join(pkgDir('@deepseek-ai/dsh-app-boot'), 'package.json'), 'utf8')).version
  record('a', 'runtime (dsh-app-boot) version == engines.dsh', boot === pin, `dsh-app-boot ${boot}`)
  const bin = join(pkgDir('@deepseek-ai/dsh'), JSON.parse(readFileSync(join(pkgDir('@deepseek-ai/dsh'), 'package.json'), 'utf8')).bin.dsh)
  const printed = execFileSync(process.execPath, [bin, '--version'], {
    encoding: 'utf8',
    // --version exits during argument parsing; the throwaway home keeps any future side effect away from ~/.dsh.
    env: { PATH: process.env.PATH ?? '', DSH_HOME: join(PKG_DIR, '.e2e-runtime/smoke-dsh-home'), DSH_TELEMETRY_DISABLED: '1' },
  }).trim()
  record('a', '`dsh --version` == engines.dsh', printed === pin, `dsh --version printed ${printed}`)
})

// ---------- (b) generated client slot catalog ----------
function interfaceMembers(declText) {
  const sf = ts.createSourceFile('owner-props.ts', declText, ts.ScriptTarget.ES2022, true)
  const names = []
  sf.forEachChild(node => {
    if (ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node)) {
      const members = ts.isInterfaceDeclaration(node) ? node.members : (ts.isTypeLiteralNode(node.type) ? node.type.members : [])
      for (const m of members) if (m.name && (ts.isIdentifier(m.name) || ts.isStringLiteral(m.name))) names.push(m.name.text)
    }
  })
  return names
}

await guarded('b', 'slot catalog', async () => {
  const file = join(pkgDir('@deepseek-ai/dsh-cordis-client-runner'), 'src/client/slot-catalog.ts')
  const js = ts.transpileModule(readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText
  const catalog = await import(`data:text/javascript;base64,${Buffer.from(js).toString('base64')}`)
  const entries = catalog.CLIENT_SLOT_API
  if (!Array.isArray(entries) || entries.length === 0) throw new Error(`${file} exports no CLIENT_SLOT_API entries`)
  const byKey = new Map(entries.map(e => [e.key, e]))
  const declarer = e => /^factory '([^']+)'/.exec(e?.declaredBy ?? '')?.[1] ?? null

  const main = byKey.get('main')
  record('b', "'main' is keyed/root", main?.kind === 'keyed' && main?.scope === 'root', main ? `kind=${main.kind} scope=${main.scope}` : 'slot missing')

  const panel = byKey.get('sidebar.panellist')
  const panelProps = (panel?.ownerProps ?? []).flatMap(interfaceMembers)
  record('b', "'sidebar.panellist' is list/root", panel?.kind === 'list' && panel?.scope === 'root', panel ? `kind=${panel.kind} scope=${panel.scope}` : 'slot missing')
  record('b', "'sidebar.panellist' owner props include size, active", ['size', 'active'].every(p => panelProps.includes(p)), `owner props: ${panelProps.join(', ') || '(none)'}`)

  const children = entries.filter(e => declarer(e) === 'conversation.content').map(e => e.key).sort()
  const needed = ['conversation.composer.bar', 'conversation.session']
  record('b', "factory 'conversation.content' declares the composer bar and session", needed.every(k => children.includes(k)),
    `declares: ${children.join(', ') || '(none)'}`)
  record('b', 'catalog size', null, `${entries.length} slots in ${file.slice(PKG_DIR.length + 1)}`)
})

// ---------- (c) conversation.content Factory contract (TypeScript) ----------
await guarded('c', 'factory contract', async () => {
  const tsconfig = join(PKG_DIR, 'test/smoke/tsconfig.json')
  const tsc = join(pkgDir('typescript'), 'bin/tsc')
  try {
    execFileSync(process.execPath, [tsc, '-p', tsconfig, '--pretty', 'false'], { cwd: PKG_DIR, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    record('c', "renderFactorySlot('conversation.content', { variant: 'embedded', phase, hero }) type-checks", true,
      `tsc -p ${tsconfig.slice(PKG_DIR.length + 1)} (TypeScript ${ts.version})`)
  } catch (e) {
    record('c', "renderFactorySlot('conversation.content', { variant: 'embedded', phase, hero }) type-checks", false,
      `tsc failed:\n${`${e.stdout ?? ''}${e.stderr ?? ''}`.trim()}`)
  }
})

// ---------- (d) Desktop iframe-origin dependence ----------
await guarded('d', 'desktop origin', async () => {
  const wp = await import(pathToFileURL(join(pkgDir('@deepseek-ai/dsh-util-workspace-path'), 'lib/index.js')).href)
  const desktop = wp.fileMediaUrl('dsh-app://app/', '/workspace/scene.png')
  const control = wp.fileMediaUrl('dsh-other://app/', '/workspace/scene.png')
  record('d', 'runtime treats dsh-app://app/ as the Desktop app origin', typeof desktop === 'string' && desktop.startsWith('dsh-app://app/') && control === undefined,
    `fileMediaUrl('dsh-app://app/', …) = ${desktop}; control 'dsh-other://app/' = ${control}`)
  const stub = await import(pathToFileURL(join(PKG_DIR, 'test/fixtures/viewer-stub/server.mjs')).href)
  record('d', 'viewer stub frame-ancestors admits dsh-app:', stub.FRAME_ANCESTORS.includes('dsh-app:'), stub.FRAME_ANCESTORS_CSP)
})

// ---------- (e) client bundle requires ----------
function shellPlatformModules() {
  // The shell's frozen module table, read from the pinned web frontend's source map (packages/client/web/lib/index.js).
  const assets = join(pkgDir('@deepseek-ai/dsh-web-frontend'), 'dist/assets')
  for (const f of readdirSync(assets).filter(n => n.endsWith('.js.map'))) {
    const map = JSON.parse(readFileSync(join(assets, f), 'utf8'))
    for (const [i, src] of (map.sources ?? []).entries()) {
      const text = map.sourcesContent?.[i]
      if (typeof text !== 'string' || !text.includes('PLATFORM_MODULES')) continue
      const sf = ts.createSourceFile(src, text, ts.ScriptTarget.ES2022, true, ts.ScriptKind.JS)
      let found
      const visit = node => {
        if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === 'PLATFORM_MODULES'
          && node.initializer && ts.isArrayLiteralExpression(node.initializer)) {
          found = node.initializer.elements.filter(ts.isStringLiteralLike).map(e => e.text)
        }
        if (!found) ts.forEachChild(node, visit)
      }
      visit(sf)
      if (found) return { modules: found, source: `${f} -> ${src}` }
    }
  }
  throw new Error('PLATFORM_MODULES not found in the pinned dsh-web-frontend source maps')
}

function bundleRequires(file) {
  const sf = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.ES2022, true, ts.ScriptKind.JS)
  const specs = new Set()
  const dynamic = []
  const visit = node => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'require') {
      const arg = node.arguments[0]
      if (node.arguments.length === 1 && ts.isStringLiteralLike(arg)) specs.add(arg.text)
      else dynamic.push(node.getText(sf).slice(0, 80))
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return { specs: [...specs].sort(), dynamic }
}

await guarded('e', 'client requires', async () => {
  const platform = shellPlatformModules()
  // Baseline at the 0.2.2-rc.5 pin (packaging.md §0.3), shown so a bump reviewer sees any table change.
  const BASELINE = ['react', 'react/jsx-runtime', 'react-dom', 'react-dom/client', '@deepseek-ai/cordis', 'zod', '@tanstack/react-virtual',
    '@deepseek-ai/dsh-client-store', '@deepseek-ai/dsh-client-ui-slots', '@deepseek-ai/dsh-client-ui-primitives', '@deepseek-ai/dsh-client-ui-dockkit']
  const added = platform.modules.filter(m => !BASELINE.includes(m))
  const removed = BASELINE.filter(m => !platform.modules.includes(m))
  record('e', 'shell platform module table', null,
    `${platform.modules.length} modules from ${platform.source}${added.length + removed.length ? `; CHANGED vs 0.2.2-rc.5 baseline: +[${added}] -[${removed}]` : '; unchanged vs 0.2.2-rc.5 baseline'}`)
  const client = join(PKG_DIR, 'lib/client.js')
  if (!existsSync(client)) { record('e', 'lib/client.js requires only platform modules', null, 'lib/client.js not built; skipped'); return }
  const external = pkg.dsh?.client?.external ?? []
  const allowed = new Set([...platform.modules, ...external])
  const { specs, dynamic } = bundleRequires(client)
  const bad = specs.filter(s => !allowed.has(s))
  record('e', 'lib/client.js requires only platform modules (+ dsh.client.external)', bad.length === 0 && dynamic.length === 0,
    `requires: ${specs.join(', ') || '(none)'}${bad.length ? `; NOT ALLOWED: ${bad.join(', ')}` : ''}${dynamic.length ? `; non-literal require: ${dynamic.join(' | ')}` : ''}`)
})

// ---------- report ----------
const width = Math.max(...rows.map(r => r.check.length))
console.log(`DSH pin smoke test (${pkg.name}, engines.dsh ${pkg.engines?.dsh})`)
for (const r of rows) {
  const [first, ...rest] = String(r.detail).split('\n')
  console.log(`${r.status.padEnd(4)} (${r.id}) ${r.check.padEnd(width)}  ${first}`)
  for (const line of rest) console.log(`${' '.repeat(width + 11)}${line}`)
}
const failed = rows.filter(r => r.status === 'FAIL')
console.log(failed.length === 0 ? `PASS: ${rows.filter(r => r.status === 'PASS').length} checks passed` : `FAIL: ${failed.length} of ${rows.length} checks failed`)
process.exit(failed.length === 0 ? 0 : 1)
