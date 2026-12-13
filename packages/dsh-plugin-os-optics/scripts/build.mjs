// Build the Host module (Node ESM: the project skill provider) and the browser bundle (a lazy-CJS factory
// registered through window.__ModuleLoader__, the format DSH client modules use).
import { build } from 'esbuild'
import { readFileSync, rmSync, mkdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))

// The shell's shared module table (dsh-client-web PLATFORM_MODULES at the
// pinned runtime). Everything else is bundled; the workbench only requires
// React and Cordis types at runtime.
const PLATFORM_MODULES = [
  'react', 'react/jsx-runtime', 'react-dom', 'react-dom/client', '@deepseek-ai/cordis', 'zod',
  '@tanstack/react-virtual', '@deepseek-ai/dsh-client-store', '@deepseek-ai/dsh-client-ui-slots',
  '@deepseek-ai/dsh-client-ui-primitives', '@deepseek-ai/dsh-client-ui-dockkit',
]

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
  },
  banner: { js: `window.__ModuleLoader__.load({id:${JSON.stringify(pkg.name)},factory:require=>{var module={exports:{}};var exports=module.exports;` },
  footer: { js: 'return module.exports}});' },
  logLevel: 'warning',
})
console.log(`built ${pkg.name}@${pkg.version}: lib/index.js, lib/client.js`)
