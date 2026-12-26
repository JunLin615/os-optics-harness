/**
 * The Engine's `os-optics project run` options, as the recompute contract's option table (`src/recompute-contract.ts`)
 * must sort them (harness#170): pinned from os-optics `src/os_optics/cli.py` (with `add_pattern_dir_argument` from
 * `cli_project.py` and `add_status_contract_argument` from `cli_exit.py`) at main c555165, and read from an installed
 * Engine's own parser (`installedRunOptions`, the linux-kit job).
 */
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ENGINE_OTHER_OPTIONS, ENGINE_PATH_OPTIONS, RESERVED_ENGINE } from '../../src/recompute-contract.ts'

/** One option of `project run`: its option strings, as argparse holds them. */
export interface RunOption { readonly strings: readonly string[] }

/** `project run`'s options at os-optics main c555165 (cli.py `p_run.add_argument`, in order). */
export const PINNED_RUN_OPTIONS: readonly RunOption[] = Object.freeze([
  ['-h', '--help'], ['--out-dir'], ['-o', '--output'], ['--pattern-dir'], ['--status-contract'], ['--pupil-rays'], ['--ray-data'],
  ['--progress'], ['--max-memory-mib'], ['--max-artifact-mib'], ['--no-preflight'], ['--catalog'], ['--model-kind'], ['--configuration'],
].map(strings => ({ strings })))

/**
 * What differs between the contract's table and `options` (empty: they agree): a long option the table does not sort,
 * one it sorts that the Engine lacks, one it sorts twice, and a short option other than `-h` and `-o` (`--output`),
 * which `parseRunArguments` reads as the only short one.
 */
export function tableDifferences(options: readonly RunOption[]): string[] {
  const table = [...RESERVED_ENGINE, ...ENGINE_PATH_OPTIONS, ...ENGINE_OTHER_OPTIONS]
  const problems: string[] = []
  for (const name of new Set(table)) {
    if (table.filter(entry => entry === name).length > 1) problems.push(`--${name} is sorted more than once`)
  }
  const long = new Set<string>()
  for (const { strings } of options) {
    for (const word of strings) {
      if (word.startsWith('--')) long.add(word.slice(2))
      else if (word.startsWith('-') && word !== '-h' && !(word === '-o' && strings.includes('--output'))) {
        problems.push(`the short option ${word} (${strings.join(', ')}) is not read by the contract`)
      }
    }
  }
  long.delete('help')
  for (const name of long) if (!table.includes(name as never)) problems.push(`--${name} is not in the contract's Engine option table`)
  for (const name of table) if (!long.has(name)) problems.push(`--${name} is in the table but not an option of project run`)
  return problems
}

/**
 * The options of `os-optics project run` in the Engine that `python` imports: its own parser, caught at `--help`
 * (argparse's help action gets the `run` sub-parser). A string says why they could not be read.
 */
export function installedRunOptions(python: string, env: NodeJS.ProcessEnv): RunOption[] | string {
  const script = [
    'import argparse, json, sys',
    'def caught(self, parser, namespace, values, option_string=None):',
    '    rows = [{"strings": list(a.option_strings)} for a in parser._actions if a.option_strings]',
    '    sys.stdout.write("RUN-OPTIONS " + json.dumps({"prog": parser.prog, "options": rows}) + "\\n")',
    '    sys.stdout.flush()',
    '    raise SystemExit(0)',
    'argparse._HelpAction.__call__ = caught',
    'from os_optics import cli',
    'sys.exit(cli.main(["project", "run", "--help"]))',
  ].join('\n')
  // In an empty folder: no module of the working folder shadows the Engine's.
  const cwd = mkdtempSync(join(tmpdir(), 'oso-run-options-'))
  try {
    const run = spawnSync(python, ['-c', script], { env, cwd, encoding: 'utf8', timeout: 120_000 })
    if (run.error !== undefined) return `no Python (${python}): ${run.error.message}`
    const line = run.stdout.split('\n').find(text => text.startsWith('RUN-OPTIONS '))
    if (line === undefined) return `the Engine's parser was not reached (exit ${run.status}): ${run.stderr.slice(-600)}`
    const doc = JSON.parse(line.slice('RUN-OPTIONS '.length)) as { prog: string; options: RunOption[] }
    if (!/\bproject run$/.test(doc.prog)) return `the help came from ${doc.prog}, not project run`
    return doc.options
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
}
