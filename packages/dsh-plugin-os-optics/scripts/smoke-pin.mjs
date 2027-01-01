#!/usr/bin/env node
// Smoke test for DSH version bumps: re-checks, against the INSTALLED pinned runtime, every runtime fact the
// workbench depends on. Checks read parsed values from the runtime (AST / exported functions / compiled types),
// never literal text of our own sources. Exit 1 when any check FAILs.
//
//   (a) engines.dsh is an exact version == the harness pin (dsh/package.json) == every @deepseek-ai/dsh* devDependency
//       == installed @deepseek-ai/dsh == dsh-app-boot == `dsh --version`
//   (b) the Conversation seat (contract C6): `main` keyed/root in the generated client slot catalog; AppFrame's main
//       outlet falls back to the reserved key `conversation`; ui-conversation registers that key at the default priority;
//       the pinned SlotCore lets the workbench's own registration shadow it and falls back to it on abdication and
//       dispose; `sidebar.panellist.actions` (the More menu's import row) is list/root; the `conversation.content`
//       Factory declares conversation.composer.bar (and the other children we rely on)
//   (c) the conversation.content Factory still accepts our { variant, phase, hero, onWorkspaceSelected } occurrence (tsc on a probe)
//   (d) Desktop origin: the runtime still treats dsh-app://app/ as the Desktop app origin; prints the stub's frame-ancestors
//   (e) the build's external module table == the shell's platform module table; the versions the shell provides,
//       with each @types/* devDependency on the same major; lib/client.js (if built) requires only those modules
//   (f) progress updates (src/progress-updates.ts): the pinned runtime still ships its progress-updates guidance
//       verbatim at order 100 in the `standard` preset, right after the persona prefix, this plugin's sentence
//       follows it, a reply without a tool call still ends the turn, and the preset registry and prompt assembly
//       still expose what the section text reads
//   (g) team observer delivery check (src/team-observer.ts, promise 5): the agent loop still awaits the serial
//       `agent/turn-stopping` hook before a turn closes, and an Agent can still be steered (`steer`)
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { WORKBENCH_MAIN_KEY, workbenchMainEntry } from '../src/client/workbench-seat.ts'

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
  // The client packages the plugin compiles against come from the same runtime release.
  const runtimeDevDeps = Object.entries(pkg.devDependencies ?? {}).filter(([name]) => /^@deepseek-ai\/dsh(-|$)/.test(name))
  const offPin = runtimeDevDeps.filter(([, v]) => v !== pin)
  record('a', 'every @deepseek-ai/dsh* devDependency == engines.dsh', offPin.length === 0,
    offPin.length === 0 ? `${runtimeDevDeps.length} packages` : offPin.map(([n, v]) => `${n} ${v}`).join(', '))
  // The harness pin (dsh/package.json) is the single source; the repository checker covers the rest of the chain.
  const harness = join(PKG_DIR, '../../dsh/package.json')
  if (existsSync(harness)) {
    const source = JSON.parse(readFileSync(harness, 'utf8')).dependencies?.['@deepseek-ai/dsh']
    record('a', 'engines.dsh == the harness pin (dsh/package.json)', source === pin, `dsh/package.json pins ${source}`)
  }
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

  const actions = byKey.get('sidebar.panellist.actions')
  record('b', "'sidebar.panellist.actions' is list/root", actions?.kind === 'list' && actions?.scope === 'root', actions ? `kind=${actions.kind} scope=${actions.scope}` : 'slot missing')

  const children = entries.filter(e => declarer(e) === 'conversation.content').map(e => e.key).sort()
  const needed = ['conversation.composer.bar', 'conversation.session']
  record('b', "factory 'conversation.content' declares the composer bar and session", needed.every(k => children.includes(k)),
    `declares: ${children.join(', ') || '(none)'}`)
  record('b', 'catalog size', null, `${entries.length} slots in ${file.slice(PKG_DIR.length + 1)}`)
})

/** Parse a runtime source file (TS/TSX) and return every call expression in it. */
function callsIn(file) {
  const sf = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.ES2022, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  const calls = []
  const visit = node => { if (ts.isCallExpression(node)) calls.push(node); ts.forEachChild(node, visit) }
  visit(sf)
  return calls
}
const calleeName = call => (ts.isPropertyAccessExpression(call.expression) ? call.expression.name.text : ts.isIdentifier(call.expression) ? call.expression.text : undefined)
const objectProps = node => new Map((node && ts.isObjectLiteralExpression(node) ? node.properties : [])
  .filter(p => ts.isPropertyAssignment(p) && p.name && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)))
  .map(p => [p.name.text, p.initializer]))

await guarded('b', 'conversation seat', async () => {
  // AppFrame renders one main cell: the selected global panel's key, else the reserved Conversation key.
  const frame = join(pkgDir('@deepseek-ai/dsh-client-ui-layout'), 'src/client/AppFrame.tsx')
  const outlet = callsIn(frame).find(c => calleeName(c) === 'renderSlot' && c.arguments[0] && ts.isStringLiteral(c.arguments[0]) && c.arguments[0].text === 'main')
  const entryKey = objectProps(outlet?.arguments[2]).get('entryKey')
  const fallback = entryKey && ts.isBinaryExpression(entryKey) && entryKey.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken && ts.isStringLiteral(entryKey.right)
    ? entryKey.right.text : undefined
  record('b', `AppFrame's main outlet falls back to key '${WORKBENCH_MAIN_KEY}' (selectPanel(null))`, fallback === WORKBENCH_MAIN_KEY,
    outlet ? `entryKey: ${entryKey?.getText() ?? '(none)'}` : `no renderSlot('main', …) in ${frame.slice(frame.indexOf('@deepseek-ai'))}`)

  // ui-conversation's ConversationPanel takes that key at the default priority, which the workbench shadows.
  const apply = join(pkgDir('@deepseek-ai/dsh-client-ui-conversation'), 'src/client/apply.ts')
  const regs = callsIn(apply).filter(c => calleeName(c) === 'register').map(c => objectProps(c.arguments[0]))
    .filter(p => p.get('name') && ts.isStringLiteral(p.get('name')) && p.get('name').text === 'main')
  const keys = regs.map(p => p.get('key')?.getText() ?? '(no key)')
  const priority = regs.length === 1 ? (regs[0].get('priority')?.getText() ?? 'default (0)') : undefined
  record('b', `ui-conversation registers 'main' key '${WORKBENCH_MAIN_KEY}' at the default priority`,
    regs.length === 1 && keys[0] === `'${WORKBENCH_MAIN_KEY}'` && priority === 'default (0)', `main registrations: ${keys.join(', ') || '(none)'}; priority ${priority ?? 'n/a'}`)

  // The pinned SlotCore: the lowest priority renders, an abdicated (crashed) entry falls back, a disposed one too.
  const bundle = join(pkgDir('@deepseek-ai/dsh-client-ui-slots'), 'lib/client.js')
  let exported
  const before = globalThis.window
  globalThis.window = { __ModuleLoader__: { load: ({ factory }) => { exported = factory(() => ({})) } } }
  try { await import(pathToFileURL(bundle).href) } finally { globalThis.window = before }
  const core = new exported.SlotCore()
  core.register({ name: 'root', children: { main: { kind: 'keyed', scope: 'root' } } }, () => 'Root')
  core.register({ name: 'main', key: WORKBENCH_MAIN_KEY, children: { 'main.conversation': { kind: 'single', scope: 'session-maybe' } } }, () => 'ConversationPanel')
  const off = core.register({ ...workbenchMainEntry('osOptics.workbench.session', () => ({})) }, () => 'Workbench')
  const seat = () => core.entriesOfSlot('main').find(e => e.options.key === WORKBENCH_MAIN_KEY)
  const steps = [seat()?.component()]
  core.reportEntryError('main', seat(), new Error('smoke: crash'), { abdicate: true })
  steps.push(seat()?.component())
  off()
  core.register({ ...workbenchMainEntry('osOptics.workbench.session', () => ({})) }, () => 'Workbench')
  steps.push(seat()?.component())
  record('b', 'SlotCore: the workbench shadows the conversation; a crash falls back to it; a new registration takes the seat again',
    steps.join(' > ') === 'Workbench > ConversationPanel > Workbench', `seat: ${steps.join(' > ')}`)
})

// ---------- (c) conversation.content Factory contract (TypeScript) ----------
await guarded('c', 'factory contract', async () => {
  const tsconfig = join(PKG_DIR, 'test/smoke/tsconfig.json')
  const tsc = join(pkgDir('typescript'), 'bin/tsc')
  try {
    execFileSync(process.execPath, [tsc, '-p', tsconfig, '--pretty', 'false'], { cwd: PKG_DIR, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    record('c', "renderFactorySlot('conversation.content', { variant: 'embedded', phase, hero, onWorkspaceSelected }) type-checks", true,
      `tsc -p ${tsconfig.slice(PKG_DIR.length + 1)} (TypeScript ${ts.version})`)
  } catch (e) {
    record('c', "renderFactorySlot('conversation.content', { variant: 'embedded', phase, hero, onWorkspaceSelected }) type-checks", false,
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

/** Package name of a module specifier (`react/jsx-runtime` -> `react`, `@scope/pkg/x` -> `@scope/pkg`). */
const packageOf = spec => spec.split('/').slice(0, spec.startsWith('@') ? 2 : 1).join('/')

/** Versions of bundled third-party packages, read from the `.pnpm/<name>@<version>` paths in a source map. */
function bundledVersions(mapFile) {
  const found = new Map()
  if (!existsSync(mapFile)) return found
  for (const m of readFileSync(mapFile, 'utf8').matchAll(/\.pnpm\/((?:@[^/+"]+\+)?[^/@"]+)@(\d+\.\d+\.\d+[^_/"]*)/g)) {
    const name = m[1].replace('+', '/')
    if (!found.has(name)) found.set(name, new Set())
    found.get(name).add(m[2])
  }
  return found
}

/**
 * The version of each platform module the page actually provides. A module comes either from a browser package
 * that declares it in its `provides` table (lib/client.js; React since 0.3) or from the shell bundle itself
 * (dsh-web-frontend; everything at 0.2.2-rc.5); @deepseek-ai packages are the installed, pinned ones.
 */
function providedVersions(modules) {
  const providers = new Map()
  const scope = dirname(pkgDir('@deepseek-ai/dsh-web-frontend'))
  for (const dir of readdirSync(scope)) {
    const client = join(scope, dir, 'lib/client.js')
    if (!existsSync(client)) continue
    const text = readFileSync(client, 'utf8')
    if (!text.includes('provides:')) continue
    for (const m of text.matchAll(/"([^"]+)":require=>require\("\.\/([^"]+)"\)/g)) {
      providers.set(m[1], { source: `@deepseek-ai/${dir}`, map: join(scope, dir, 'lib', `${m[2]}.map`) })
    }
  }
  const assets = join(pkgDir('@deepseek-ai/dsh-web-frontend'), 'dist/assets')
  const shell = new Map()
  for (const f of readdirSync(assets).filter(n => n.endsWith('.js.map'))) {
    for (const [name, versions] of bundledVersions(join(assets, f))) {
      if (!shell.has(name)) shell.set(name, new Set())
      for (const v of versions) shell.get(name).add(v)
    }
  }
  const out = new Map()
  for (const spec of modules) {
    const name = packageOf(spec)
    const provider = providers.get(spec)
    let versions
    let source
    if (name.startsWith('@deepseek-ai/')) {
      try {
        versions = new Set([JSON.parse(readFileSync(join(pkgDir(name), 'package.json'), 'utf8')).version])
        source = 'installed'
      } catch { versions = new Set() }
    } else if (provider !== undefined) {
      versions = bundledVersions(provider.map).get(name) ?? new Set()
      source = provider.source
    } else {
      versions = shell.get(name) ?? new Set()
      source = '@deepseek-ai/dsh-web-frontend'
    }
    out.set(spec, { name, versions: [...versions].sort(), source })
  }
  return out
}

const major = version => Number(/^(\d+)\./.exec(version ?? '')?.[1] ?? NaN)

await guarded('e', 'client requires', async () => {
  const platform = shellPlatformModules()
  const { PLATFORM_MODULES } = await import(pathToFileURL(join(PKG_DIR, 'scripts/platform-modules.mjs')).href)
  // The build keeps exactly the shell's table external: a module the shell stops providing would be missing at
  // runtime, and one it starts providing would be bundled twice.
  const added = platform.modules.filter(m => !PLATFORM_MODULES.includes(m))
  const removed = PLATFORM_MODULES.filter(m => !platform.modules.includes(m))
  record('e', 'build externals (scripts/platform-modules.mjs) == shell platform module table', added.length + removed.length === 0,
    `${platform.modules.length} modules from ${platform.source}${added.length + removed.length ? `; shell adds [${added}], drops [${removed}]` : ''}`)
  // Versions, not just names: a major change of a provided module (React 18 -> 19 at 0.3) keeps every name.
  const provided = providedVersions(platform.modules)
  record('e', 'shell platform module versions', null,
    [...provided].map(([spec, p]) => `${spec}@${p.versions.join('|') || '?'} (${p.source})`).join('\n'))
  for (const [types, range] of Object.entries(pkg.devDependencies ?? {}).filter(([n]) => n.startsWith('@types/'))) {
    const target = types.slice('@types/'.length).replace(/^([^_]+)__/, '@$1/')
    const modules = [...provided.values()].filter(p => p.name === target)
    if (modules.length === 0) continue
    const versions = [...new Set(modules.flatMap(p => p.versions))]
    const ok = versions.length > 0 && versions.every(v => major(v) === major(range))
    record('e', `${types} major == the ${target} major the shell provides`, ok,
      `${types} ${range}; shell ${target} ${versions.join('|') || 'unknown (no version found in the provider source maps)'}`)
  }
  const client = join(PKG_DIR, 'lib/client.js')
  if (!existsSync(client)) { record('e', 'lib/client.js requires only platform modules', null, 'lib/client.js not built; skipped'); return }
  const external = pkg.dsh?.client?.external ?? []
  const allowed = new Set([...platform.modules, ...external])
  const { specs, dynamic } = bundleRequires(client)
  const bad = specs.filter(s => !allowed.has(s))
  record('e', 'lib/client.js requires only platform modules (+ dsh.client.external)', bad.length === 0 && dynamic.length === 0,
    `requires: ${specs.join(', ') || '(none)'}${bad.length ? `; NOT ALLOWED: ${bad.join(', ')}` : ''}${dynamic.length ? `; non-literal require: ${dynamic.join(' | ')}` : ''}`)
})

// ---------- (f) progress updates ----------
/** Keys and numeric values of the object literal assigned to `name` in a TypeScript source file. */
function objectLiteralNumbers(file, name) {
  const sf = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.ES2022, true)
  let found
  const visit = node => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === name && node.initializer) {
      let init = node.initializer
      while (ts.isAsExpression(init) || ts.isSatisfiesExpression?.(init) || ts.isParenthesizedExpression(init)) init = init.expression
      if (ts.isObjectLiteralExpression(init)) {
        found = new Map()
        for (const p of init.properties) {
          if (!ts.isPropertyAssignment(p) || !(ts.isIdentifier(p.name) || ts.isStringLiteral(p.name))) continue
          const v = p.initializer
          const value = ts.isNumericLiteral(v) ? Number(v.text)
            : ts.isPrefixUnaryExpression(v) && v.operator === ts.SyntaxKind.MinusToken && ts.isNumericLiteral(v.operand) ? -Number(v.operand.text)
              : NaN
          found.set(p.name.text, value)
        }
      }
    }
    if (!found) ts.forEachChild(node, visit)
  }
  visit(sf)
  if (!found) throw new Error(`${name} not found in ${file}`)
  return found
}

/** Whether `agent.ts` still returns `{ kind: 'completed' }` when a reply has no tool calls (`toolCalls.length === 0`). */
function completesWithoutToolCalls(file) {
  const sf = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.ES2022, true)
  let hit = false
  const returnsCompleted = node => {
    let ok = false
    const walk = n => {
      if (ts.isReturnStatement(n) && n.expression && ts.isObjectLiteralExpression(n.expression)) {
        ok ||= n.expression.properties.some(p => ts.isPropertyAssignment(p) && ts.isIdentifier(p.name) && p.name.text === 'kind'
          && ts.isStringLiteralLike(p.initializer) && p.initializer.text === 'completed')
      }
      if (!ok) ts.forEachChild(n, walk)
    }
    walk(node)
    return ok
  }
  const visit = node => {
    if (ts.isIfStatement(node) && ts.isBinaryExpression(node.expression)
      && node.expression.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken
      && ts.isPropertyAccessExpression(node.expression.left) && node.expression.left.name.text === 'length'
      && ts.isIdentifier(node.expression.left.expression) && node.expression.left.expression.text === 'toolCalls'
      && ts.isNumericLiteral(node.expression.right) && node.expression.right.text === '0'
      && returnsCompleted(node.thenStatement)) hit = true
    if (!hit) ts.forEachChild(node, visit)
  }
  visit(sf)
  return hit
}

await guarded('f', 'progress updates', async () => {
  const { ORDER, SECTION, UPSTREAM_ORDER, UPSTREAM_SECTION, UPSTREAM_TEXT } = await import(pathToFileURL(join(PKG_DIR, 'src/progress-updates.ts')).href)
  const ordersFile = join(pkgDir('@deepseek-ai/dsh-system-prompt'), 'src/index.ts')
  const orders = objectLiteralNumbers(ordersFile, 'SECTION_ORDERS')
  // The runtime's guidance, which this plugin's sentence follows: its order, package text and `standard` preset row.
  const source = readFileSync(join(pkgDir('@deepseek-ai/dsh-progress-updates'), 'src/index.ts'), 'utf8')
  const standard = readFileSync(join(pkgDir('@deepseek-ai/dsh-web-app'), 'presets', 'standard.patch.yml'), 'utf8')
  const shipped = orders.get('BEHAVIOR_PROGRESS_UPDATES') === UPSTREAM_ORDER && source.includes(`'${UPSTREAM_SECTION}'`)
    && source.includes(JSON.stringify(UPSTREAM_TEXT)) && standard.includes("name: '@deepseek-ai/dsh-progress-updates'")
  record('f', 'the pinned runtime ships its progress-updates guidance in standard (this plugin adds only the continuation)', shipped,
    `SECTION_ORDERS.BEHAVIOR_PROGRESS_UPDATES = ${orders.get('BEHAVIOR_PROGRESS_UPDATES')}; ${UPSTREAM_SECTION} text ${source.includes(JSON.stringify(UPSTREAM_TEXT)) ? 'as pinned' : 'CHANGED: re-read the continuation sentence'}; standard row ${standard.includes('dsh-progress-updates') ? 'present' : 'MISSING'}`)
  const after = Math.min(...[...orders.values()].filter(v => v > UPSTREAM_ORDER))
  record('f', `${SECTION} (${ORDER}) follows the runtime's section and precedes the next central order`, UPSTREAM_ORDER < ORDER && ORDER < after,
    `${UPSTREAM_SECTION} ${UPSTREAM_ORDER}, next central order ${after}`)
  const prefix = orders.get('DEPLOYMENT_PERSONA_PREFIX')
  const next = Math.min(...[...orders.values()].filter(v => v > prefix))
  record('f', `the runtime's order ${UPSTREAM_ORDER} sits right after the persona prefix`, prefix < UPSTREAM_ORDER && UPSTREAM_ORDER === next,
    `DEPLOYMENT_PERSONA_PREFIX ${prefix}, next central order ${next}`)

  const loop = join(pkgDir('@deepseek-ai/dsh-agent-loop'), 'src/agent.ts')
  record('f', 'a reply without a tool call still ends the turn (why the continuation sentence exists)', completesWithoutToolCalls(loop),
    `${loop.slice(loop.indexOf('@deepseek-ai/'))}: if (toolCalls.length === 0) return { kind: 'completed' }`)

  const presetRegistry = await import(pathToFileURL(join(pkgDir('@deepseek-ai/dsh-agent-preset-registry'), 'lib/index.js')).href)
  record('f', 'AgentPresetRegistry.composedPreset(ctx) exists', typeof presetRegistry.AgentPresetRegistry?.prototype?.composedPreset === 'function',
    `typeof ${typeof presetRegistry.AgentPresetRegistry?.prototype?.composedPreset}`)
  const agentPkg = await import(pathToFileURL(join(pkgDir('@deepseek-ai/dsh-agent'), 'lib/index.js')).href)
  const probe = { session: {} }
  const assembled = agentPkg.assembleContextFor?.(probe)
  record('f', 'prompt assembly for an agent carries the agent (assembleContextFor)', assembled?.agent === probe,
    `assembleContextFor(agent) keys: ${assembled === undefined ? '(missing)' : Object.keys(assembled).join(', ')}`)
})

// ---------- (g) the delivery check's stop boundary ----------
await guarded('g', 'turn-stopping hook', async () => {
  const loop = join(pkgDir('@deepseek-ai/dsh-agent-loop'), 'src/agent.ts')
  const sf = ts.createSourceFile(loop, readFileSync(loop, 'utf8'), ts.ScriptTarget.ES2022, true)
  let serial = false
  let steer = false
  const walk = (n) => {
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === 'serial'
      && n.arguments[0] !== undefined && ts.isStringLiteralLike(n.arguments[0]) && n.arguments[0].text === 'agent/turn-stopping') serial = true
    if (ts.isMethodDeclaration(n) && n.name !== undefined && ts.isIdentifier(n.name) && n.name.text === 'steer') steer = true
    ts.forEachChild(n, walk)
  }
  walk(sf)
  const at = loop.slice(loop.indexOf('@deepseek-ai/'))
  record('g', 'the agent loop awaits agent/turn-stopping (serial) before a turn closes', serial, `${at}: dispatch.serial('agent/turn-stopping', ...)`)
  record('g', 'an Agent can be steered into its running turn (steer)', steer, `${at}: Agent.steer(message)`)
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
