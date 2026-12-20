// Fixture repository trees for the runtime pin scripts: plain data (a test mutates it), written to a temp dir.
// No real runtime version appears here; every value is a fixture.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { APP_BOOT, DSH_DIR, HISTORY_FILE, PLUGIN_DIR, RUNTIME } from '../check-runtime-pins.mjs'

export const VERSION = '9.9.9-rc.1'
export const RUNTIME_NODE = '^30.4.1 || >=32.1.0'
export const PEER = '@deepseek-ai/schemastery'

/** Everything a fixture tree contains, as plain data a test can mutate before it is written. */
export function spec(version = VERSION) {
  const integrity = (name, v) => `sha512-fixture-${name.replace(/\W/g, '')}-${v}`
  const runtimeEntries = (v) => ({
    [`node_modules/${RUNTIME}`]: { version: v, integrity: integrity(RUNTIME, v), engines: { node: RUNTIME_NODE } },
    [`node_modules/${APP_BOOT}`]: { version: v, integrity: integrity(APP_BOOT, v), peerDependencies: { [PEER]: '~4.7.0' } },
    'node_modules/@deepseek-ai/dsh-client-store': { version: v, integrity: integrity('store', v) },
  })
  return {
    version,
    dshPkg: { name: 'fixture-dsh', engines: { node: RUNTIME_NODE }, dependencies: { [RUNTIME]: version }, devDependencies: { 'js-yaml': '4.3.3' } },
    dshLock: { lockfileVersion: 3, packages: { '': { dependencies: { [RUNTIME]: version } }, ...runtimeEntries(version) } },
    pluginPkg: {
      name: 'fixture-plugin', version: '3.1.0', engines: { dsh: version, node: RUNTIME_NODE },
      devDependencies: { [RUNTIME]: version, '@deepseek-ai/dsh-client-store': version, [PEER]: '4.7.2' },
    },
    pluginLock: {
      lockfileVersion: 3,
      packages: {
        '': { devDependencies: { [RUNTIME]: version, '@deepseek-ai/dsh-client-store': version, [PEER]: '4.7.2' } },
        ...runtimeEntries(version),
        [`node_modules/${PEER}`]: { version: '4.7.2', integrity: 'sha512-fixture-peer' },
      },
    },
    history: { versions: { '3.0.0': '1.0.0', '3.1.0': version } },
    headers: { 'common.patch.yml': version, 'optional/extra.patch.yml': version },
    launcherRuntime: `${RUNTIME}@${version}`,
    workflowNode: '30.4.2',
    installed: { dsh: { [RUNTIME]: version, [APP_BOOT]: version }, plugin: { [RUNTIME]: version, [APP_BOOT]: version } },
  }
}

export function write(root, file, value) {
  mkdirSync(dirname(join(root, file)), { recursive: true })
  writeFileSync(join(root, file), typeof value === 'string' ? value : JSON.stringify(value, null, 2))
}

/** Write a fixture tree for a spec; returns its root (removed by the caller's `t.after`). */
export function tree(t, s) {
  const root = mkdtempSync(join(tmpdir(), 'oso-pins-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  write(root, `${DSH_DIR}/package.json`, s.dshPkg)
  write(root, `${DSH_DIR}/package-lock.json`, s.dshLock)
  write(root, `${PLUGIN_DIR}/package.json`, s.pluginPkg)
  write(root, `${PLUGIN_DIR}/package-lock.json`, s.pluginLock)
  if (s.history !== undefined) write(root, HISTORY_FILE, s.history)
  for (const [file, v] of Object.entries(s.headers)) {
    write(root, `${DSH_DIR}/composition/${file}`, `# Fixture overlay\n#\n${v === null ? '' : `# Pinned runtime: ${RUNTIME} ${v}\n`}- id: row\n  disabled: true\n`)
  }
  write(root, `${DSH_DIR}/composition/launcher-environment.json`, { runtime: s.launcherRuntime })
  write(root, '.github/workflows/ci.yml', `jobs:\n  a:\n    steps:\n      - uses: actions/setup-node@x\n        with:\n          node-version: '${s.workflowNode}'\n`)
  for (const [treeName, dir, lock] of [['dsh', DSH_DIR, s.dshLock], ['plugin', PLUGIN_DIR, s.pluginLock]]) {
    const installed = s.installed[treeName]
    if (installed === undefined) continue
    for (const [name, v] of Object.entries(installed)) write(root, `${dir}/node_modules/${name}/package.json`, { name, version: v })
    const hidden = structuredClone(Object.fromEntries(Object.entries(lock.packages).filter(([k]) => k !== '')))
    for (const [name, integrity] of Object.entries(s.installedIntegrity?.[treeName] ?? {})) hidden[`node_modules/${name}`].integrity = integrity
    write(root, `${dir}/node_modules/.package-lock.json`, { packages: hidden })
  }
  return root
}

