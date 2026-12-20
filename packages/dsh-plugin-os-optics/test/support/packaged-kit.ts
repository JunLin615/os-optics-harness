/**
 * A representative packaged OS Optics folder for the Kit launch tests, as the Agent's bundle lays it out
 * (os-optics-agent `tools/oso_bundle.py`): `bin/os-optics-kit.cmd` (Windows) or `bin/os-optics-kit` (POSIX), and the
 * bundled Python under `runtime/python`. The entry the host must start is a stand-in (`fixtures/packaged-kit/stub.cjs`,
 * behind a `/bin/sh` launcher so it runs on Linux also under the Windows file name) that records its argv, working
 * directory and environment and then runs the Kit shim. A different "global" Kit can be planted on a PATH folder; it
 * only leaves a marker file, so a test can prove it never ran.
 */
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { PACKAGED_KIT_PREFIX } from '../../src/team-observer.ts'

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
 * Lay out the packaged folder `root`. Windows: the bundle's `bin/os-optics-kit.cmd` (never started by the host) and
 * `runtime/python/python.exe` (unless `python: false`). POSIX: `bin/os-optics-kit`, the bundle's wrapper.
 */
export function packagedRoot(root: string, platform: 'win32' | 'posix', options: { python?: boolean } = {}): string {
  mkdirSync(join(root, 'bin'), { recursive: true })
  if (platform === 'win32') {
    writeFileSync(join(root, 'bin', 'os-optics-kit.cmd'),
      '@echo off\r\n"%OSO_BIN_ROOT%\\runtime\\python\\python.exe" -s -P -m os_optics_kit %*\r\n')
    mkdirSync(join(root, 'runtime', 'python'), { recursive: true })
    if (options.python !== false) launcher(join(root, 'runtime', 'python', 'python.exe'), PACKAGED_KIT_PREFIX)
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
