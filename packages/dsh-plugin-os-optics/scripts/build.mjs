// Build the Host module (Node ESM: the project skill provider) and the browser bundle (a lazy-CJS factory
// registered through window.__ModuleLoader__, the format DSH client modules use).
import { build } from 'esbuild'
import { readFileSync, rmSync, mkdirSync, writeFileSync } from 'node:fs'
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

rmSync(join(root, 'lib'), { recursive: true, force: true })
mkdirSync(join(root, 'lib'), { recursive: true })

await build({
  absWorkingDir: root,
  entryPoints: ['src/index.ts'],
  outfile: 'lib/index.js',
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
  outfile: 'lib/os-optics-headless.mjs',
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node22',
  packages: 'external',
  alias: { '@deepseek-ai/dsh-headless/src/json-stream.ts': join(root, 'node_modules/@deepseek-ai/dsh-headless/src/json-stream.ts') },
  legalComments: 'none',
})
writeFileSync(join(root, 'lib/os-optics-headless.patch.yml'), headlessPatch(join(root, '../../dsh/composition')))

await build({
  absWorkingDir: root,
  entryPoints: ['src/client/index.tsx'],
  outfile: 'lib/client.js',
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
console.log(`built ${pkg.name}@${pkg.version}: lib/index.js, lib/client.js, headless module and overlay`)
