// Build the Host module (Node ESM: the project skill provider) and the browser bundle (a lazy-CJS factory
// registered through window.__ModuleLoader__, the format DSH client modules use).
import { build } from 'esbuild'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { parse as parseYaml } from 'yaml'
import { headlessPatch } from './headless-patch.mjs'
import { PLATFORM_MODULES } from './platform-modules.mjs'
import { LOCAL_KINDS, presetFromPatch } from '../src/client/local-presets.ts'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))

// The shell's shared module table stays external; everything else is bundled. The workbench only requires React
// and Cordis types at runtime.

// The Start view's on-device/LAN guidance comes from the documented example routes, never from copies here.
const EXAMPLES_DIR = join(root, '../../dsh/examples/providers')
const localPresets = LOCAL_KINDS.map(kind => presetFromPatch(kind, parseYaml(readFileSync(join(EXAMPLES_DIR, `${kind}.patch.yml`), 'utf8'))))

// Another process may be running from lib/ (the integration files run in parallel, and each builds the plugin): build
// beside it, then replace its files one by one, so a reader always finds every file, whole.
const staging = mkdtempSync(join(root, '.lib-'))
process.on('exit', () => { rmSync(staging, { recursive: true, force: true }) })

await build({
  absWorkingDir: root,
  entryPoints: ['src/index.ts'],
  outfile: join(staging, 'index.js'),
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node22',
  legalComments: 'none',
  // The bundled CommonJS dependency (yaml) requires Node built-ins; an ESM bundle needs a real `require` for them.
  banner: { js: "import { createRequire as __osoCreateRequire } from 'node:module';const require=__osoCreateRequire(import.meta.url);" },
})

// The command-line entry is installed beside its overlay in the private app.
// Keep DSH services external so every registration shares the launcher's registry.
await build({
  absWorkingDir: root,
  entryPoints: ['src/headless.ts'],
  outfile: join(staging, 'os-optics-headless.mjs'),
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node22',
  packages: 'external',
  alias: { '@deepseek-ai/dsh-headless/src/json-stream.ts': join(root, 'node_modules/@deepseek-ai/dsh-headless/src/json-stream.ts') },
  legalComments: 'none',
})
// The host's side of a managed run, for the launcher's own profile row. Nothing loads it by default.
await build({
  absWorkingDir: root,
  entryPoints: ['src/run-host/index.ts'],
  outfile: join(staging, 'os-optics-run-host.mjs'),
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node22',
  packages: 'external',
  legalComments: 'none',
  define: { __OS_OPTICS_RUN_BRIDGE__: JSON.stringify(readFileSync(join(root, 'src/run-host/bridge.py'), 'utf8')) },
})
writeFileSync(join(staging, 'os-optics-headless.patch.yml'), headlessPatch(join(root, '../../dsh/composition')))

await build({
  absWorkingDir: root,
  entryPoints: ['src/client/index.tsx'],
  outfile: join(staging, 'client.js'),
  bundle: true,
  format: 'cjs',
  platform: 'browser',
  target: 'es2022',
  jsx: 'automatic',
  external: [...PLATFORM_MODULES, ...(pkg.dsh.client.external ?? [])],
  sourcemap: 'linked',
  legalComments: 'none',
  define: {
    'process.env.NODE_ENV': '"production"',
    __OS_OPTICS_WORKBENCH_VERSION__: JSON.stringify(pkg.version),
    __OS_OPTICS_LOCAL_PRESETS__: JSON.stringify(localPresets),
  },
  banner: { js: `window.__ModuleLoader__.load({id:${JSON.stringify(pkg.name)},factory:require=>{var module={exports:{}};var exports=module.exports;` },
  footer: { js: 'return module.exports}});' },
  logLevel: 'warning',
})
/** Rename over `to`. Windows refuses while a test or a runtime reads that file, so it is tried again for up to 5 s there. */
function replace(from, to) {
  for (let attempt = 1; ; attempt++) {
    try { renameSync(from, to); return } catch (error) {
      if (process.platform !== 'win32' || attempt >= 100 || !['EPERM', 'EACCES', 'EBUSY'].includes(error.code)) throw error
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50)
    }
  }
}

const lib = join(root, 'lib')
mkdirSync(lib, { recursive: true })
const files = readdirSync(staging)
for (const file of files) replace(join(staging, file), join(lib, file))
for (const file of readdirSync(lib)) if (!files.includes(file)) rmSync(join(lib, file), { recursive: true, force: true })
console.log(`built ${pkg.name}@${pkg.version}: lib/index.js, lib/client.js, headless module and overlay, run host`)
