/**
 * The programs and the Python of a Kit installation folder (`OS_OPTICS_KIT_BIN_DIR`): a virtual environment's `bin/`
 * or `Scripts\`, or on Windows the `Scripts` folder of a whole Python installation, whose `python.exe` is one folder up.
 */
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { WINDOWS } from './agent-shell.ts'

/** The program `name` (`os-optics`, `os-optics-kit`) in `bin`: on Windows its `.exe` launcher. */
export const kitProgram = (bin: string, name: string): string => join(bin, WINDOWS ? `${name}.exe` : name)

/** The Python the Kit in `bin` is installed in. */
export function kitPython(bin: string): string {
  const candidates = WINDOWS ? [join(bin, 'python.exe'), join(dirname(bin), 'python.exe')] : [join(bin, 'python3'), join(bin, 'python')]
  return candidates.find(file => existsSync(file)) ?? candidates[0]!
}
