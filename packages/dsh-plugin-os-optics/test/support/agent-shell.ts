/**
 * The shell tool the runtime offers the agent on this platform, for the calls of a scripted model: `bash`, or `pwsh` on
 * Windows. A command that reads the same in both shells (`ls`, `sleep 5`, `os-optics-kit node log`) is given as it is;
 * for the few things the two spell differently there is a function here.
 */
import { delimiter, dirname } from 'node:path'

export const WINDOWS = process.platform === 'win32'
/** The tool's name. */
export const SHELL = WINDOWS ? 'pwsh' : 'bash'
/** One command as each of the two shells spells it (`pwsh`: also Windows PowerShell 5.1, so no `&&`). */
export const either = (bash: string, pwsh: string): string => (WINDOWS ? pwsh : bash)

export const PYTHON = either('python3', 'python')
/** The working folder, and a variable of the environment, within a double-quoted string. */
export const PWD = either('$PWD', '${PWD}')
export const envVar = (name: string): string => either(`$${name}`, `\${env:${name}}`)
/** The start of a command line that runs the program at `file`. */
export const program = (file: string): string => either(`"${file}"`, `& "${file}"`)
/** Write `text` to `file`, then print `say` (which both shells expand) if that worked. */
export const writeText = (file: string, text: string, say?: string): string => either(
  `printf '%s' '${text}' > '${file}'${say === undefined ? '' : ` && echo "${say}"`}`,
  `Set-Content -ErrorAction Stop -Path '${file}' -Value '${text}' -NoNewline${say === undefined ? '' : `; echo "${say}"`}`)

/** One call of the shell tool. */
export const sh = (command: string, extra: Record<string, unknown> = {}): { tool: string; args: Record<string, unknown> } =>
  ({ tool: SHELL, args: { description: 'OS Optics design step', command, ...extra } })

/** A PATH with `folders` first, then this Node and the system's programs. */
export const pathWith = (...folders: string[]): string =>
  [...folders, dirname(process.execPath), ...(WINDOWS ? [process.env.PATH ?? ''] : ['/usr/local/bin', '/usr/bin', '/bin'])].join(delimiter)
