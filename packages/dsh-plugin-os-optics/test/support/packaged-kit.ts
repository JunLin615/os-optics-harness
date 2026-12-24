/**
 * A representative packaged OS Optics folder for the Kit launch tests, as the Agent's bundle lays it out
 * (os-optics-agent `tools/oso_bundle.py`): `bin/os-optics-kit.cmd` (Windows) or `bin/os-optics-kit` (POSIX), and the
 * bundled Python under `runtime/python`. The entry the host must start is a stand-in (`fixtures/packaged-kit/stub.cjs`,
 * behind a `/bin/sh` launcher so it runs on Linux also under the Windows file name; on Windows behind a real Python)
 * that records its argv, working directory and environment and then runs the Kit shim. A different "global" Kit can be planted on a PATH folder; it
 * only leaves a marker file, so a test can prove it never ran.
 */
import { execFileSync } from 'node:child_process'
import { chmodSync, copyFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { PACKAGED_KIT_PREFIX } from '../../src/team-observer.ts'
import { PYTHON, WINDOWS } from './agent-shell.ts'

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures')
export const KIT_SHIM = join(FIXTURES, 'kit-shim', 'os-optics-kit')
const STUB = join(FIXTURES, 'packaged-kit', 'stub.cjs')

/** Every character that a shell or cmd.exe would read, a quote, a backslash, Unicode and an emoji. */
export const HARD_TEXT = 'Design 光学 relay 🔭 for "532 nm" \\ C:\\Program Files\\x\\ & | < > ^ % ! ( ) $ ` ; '
  + "%PATH% !PATH! $HOME $(id) 'single' \\\"escaped\\\"\nsecond line\twith tab, trailing backslash\\"

const sh = (value: string): string => `'${value.replace(/'/g, "'\\''")}'`

function launcher(file: string, prefix: readonly string[]): void {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, `#!/bin/sh\nexec ${sh(process.execPath)} ${sh(STUB)} ${sh(KIT_SHIM)} ${sh(JSON.stringify(prefix))} "$@"\n`)
  chmodSync(file, 0o755)
}

/**
 * A real `python/python.exe` in `runtime` whose `os_optics_kit` module is the stand-in: Windows starts no script of that
 * name. The virtual environment is one level up, where Python looks for it from a folder such as `Scripts`.
 */
function windowsPython(runtime: string): void {
  execFileSync(PYTHON, ['-m', 'venv', '--without-pip', runtime])
  copyFileSync(join(runtime, 'Scripts', 'python.exe'), join(runtime, 'python', 'python.exe'))
  const kit = join(runtime, 'Lib', 'site-packages', 'os_optics_kit')
  mkdirSync(kit, { recursive: true })
  writeFileSync(join(kit, '__main__.py'), `import subprocess, sys
stub = ${JSON.stringify([process.execPath, STUB, KIT_SHIM, JSON.stringify(PACKAGED_KIT_PREFIX)])}
sys.exit(subprocess.run([*stub, *sys.orig_argv[1:]]).returncode)
`)
}

/**
 * Lay out the packaged folder `root`. Windows: the bundle's `bin/os-optics-kit.cmd` (never started by the host) and
 * `runtime/python/python.exe` (unless `python: false`). POSIX: `bin/os-optics-kit`, the bundle's wrapper.
 */
export function packagedRoot(root: string, platform: 'win32' | 'posix' = WINDOWS ? 'win32' : 'posix', options: { python?: boolean } = {}): string {
  mkdirSync(join(root, 'bin'), { recursive: true })
  if (platform === 'win32') {
    writeFileSync(join(root, 'bin', 'os-optics-kit.cmd'),
      '@echo off\r\n"%OSO_BIN_ROOT%\\runtime\\python\\python.exe" -s -P -m os_optics_kit %*\r\n')
    const python = join(root, 'runtime', 'python')
    mkdirSync(python, { recursive: true })
    if (options.python === false) return root
    if (WINDOWS) windowsPython(join(root, 'runtime'))
    else launcher(join(python, 'python.exe'), PACKAGED_KIT_PREFIX)
  } else {
    launcher(join(root, 'bin', 'os-optics-kit'), [])
  }
  return root
}

/** Plant a different Kit (`name`, e.g. `os-optics-kit.exe`) in `dir`: it only leaves `.oso-shim/global-kit-ran`. */
export function plantGlobalKit(dir: string, name: string): string {
  mkdirSync(dir, { recursive: true })
  const file = join(dir, name)
  writeFileSync(file, '#!/bin/sh\nmkdir -p .oso-shim && : > .oso-shim/global-kit-ran\n'
    + 'echo \'{"status":"COMPLETED","id":"G1","prompt":"global"}\'\n')
  chmodSync(file, 0o755)
  return file
}
