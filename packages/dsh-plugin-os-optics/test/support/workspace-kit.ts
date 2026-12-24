/** A stand-in `bin/os-optics-kit` in a test workspace (`fixtures/workspace-kit/kit.mjs`), and the calls it recorded. */
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { program, WINDOWS } from './agent-shell.ts'

const KIT = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'workspace-kit', 'kit.mjs')

/** One write of the stand-in Kit, as it recorded it. */
export interface KitCall { id: string; solution: string; workspace: string; cwd: string; args: string }

/** @returns `run`: the start of a shell command line that runs it; `calls`: its writes so far. */
export function workspaceKit(workspace: string): { run: string; calls(): KitCall[] } {
  const bin = join(workspace, 'bin')
  mkdirSync(bin, { recursive: true })
  const file = join(bin, WINDOWS ? 'os-optics-kit.cmd' : 'os-optics-kit')
  writeFileSync(file, WINDOWS ? `@"${process.execPath}" "${KIT}" "%~dp0." %*\r\n`
    : `#!/bin/sh\nexec "${process.execPath}" "${KIT}" "$(dirname "$0")" "$@"\n`)
  chmodSync(file, 0o755)
  const log = join(bin, 'kit-calls.log')
  return {
    run: program(file),
    calls: () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(line => line !== '') : []).map((line) => {
      const [id = '', solution = '', workspace = '', cwd = '', ...rest] = line.split('|')
      return { id, solution, workspace, cwd, args: rest.join('|') }
    }),
  }
}
