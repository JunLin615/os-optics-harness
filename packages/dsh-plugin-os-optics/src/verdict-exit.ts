/**
 * A calculation that finished and missed its requirement exits non-zero, like a call that failed. This module tells the
 * two apart: by the exit code of the one command that has it, and by the result document that command printed.
 *
 * The other way round, `cutShort` recognises a call that exits 1 only because PowerShell cut the output of a program that
 * had worked.
 *
 * The contracts (os-optics `cli_exit.py`; os-optics-kit `workflow_common.emit` and each command's `EXIT_CODES`):
 * - `os-optics project run|evaluate`: 1 a target is not met, 2 one is undetermined, both of a completed calculation.
 *   3 means it did not complete; 64, 65, 70 and 130 are a usage error, a refused Project, a crash and an interruption.
 *   Under another status contract 1 and 2 can also mean "did not complete", so the document has to say it completed.
 * - The Kit: 1 and 2 with the `status` in {@link KIT_VERDICTS}. A refusal exits 4 and prints nothing on stdout.
 */
import type { PowerShellCommand } from './powershell-line.ts'
import { cmdletOf, readPowerShell } from './team-control/powershell-rules.ts'
import { MAX_COMMAND_CHARS, MAX_TOKENS, base, commandText, programArgs, segments, tokenize } from './command-line.ts'

/** The verdicts of the Kit's commands: the `status` they print, and the exit code that goes with it. */
const KIT_VERDICTS: Readonly<Record<string, Readonly<Record<string, number>>>> = {
  optimize: { NO_FEASIBLE: 1, STOPPED: 2 },
  sweep: { NO_FEASIBLE: 1 },
  tolerance: { NO_FEASIBLE: 1 },
  study: { NO_FEASIBLE: 1 },
  architecture: { NO_FEASIBLE: 1 },
  dfx: { GATED: 1 },
}
/** Commands that print a file: before the calculation on the same line, the document could be theirs. */
const PRINTS_FILES: ReadonlySet<string> = new Set(['cat', 'type', 'gc', 'get-content', 'head', 'tail', 'less', 'more', 'jq', 'sed', 'awk',
  'tee'])
/** What the runtime's spill policy leaves where it cut the middle out of a long result. */
const GAP = '\n\n[...]\n\n'

/** One finished calculation that missed its requirement. */
export interface Verdict {
  /** The solution it committed to all the same (`optimize --commit-best`, `architecture --branch`), if any. */
  readonly committed?: string
}

/**
 * The verdict of a shell call that exited `exit`, or undefined when the call failed, or when its exit code is not
 * certainly a finished calculation's. `output` is the call's stdout, or the stored text of the whole result (stdout, the
 * `[stderr]` section, the runtime's markers), which may have lost its middle: both give the same answer.
 * @param pwsh - PowerShell ran the line. It ends with 1 whatever failed in it, unless the line passes the code on
 *   (`exit $LASTEXITCODE`).
 */
export function verdictOf(command: string, exit: number | undefined, output: string, pwsh = false): Verdict | undefined {
  if (exit !== 1 && exit !== 2) return undefined
  const words = pwsh ? decidingPowerShell(command) : decidingCommand(command)
  if (words === undefined) return undefined
  // No line of a JSON document starts with `[`: the first that does is the runtime's (`[stderr]`, `[exit code: 1]`).
  const stdout = output.split(/(?:^|\n)\[(?!\.\.\.\]\n)/, 1)[0]!.trim()
  const engine = programArgs(words, 'os_optics')
  if (engine !== undefined) {
    if (engine[0] !== 'project' || (engine[1] !== 'run' && engine[1] !== 'evaluate')) return undefined
    return engineCompleted(stdout) ? {} : undefined
  }
  const kit = programArgs(words, 'os_optics_kit')
  const verdicts = kit?.[0] !== undefined && Object.hasOwn(KIT_VERDICTS, kit[0]) ? KIT_VERDICTS[kit[0]]! : undefined
  const result = verdicts === undefined ? undefined : kitDocument(stdout)
  if (typeof result?.status !== 'string' || !Object.hasOwn(verdicts!, result.status) || (verdicts![result.status] !== exit && !(pwsh && exit === 1))) return undefined
  const commit = result.commit as { node_id?: unknown; branch?: unknown } | null | undefined
  return typeof commit?.node_id === 'string' && typeof commit.branch === 'string' ? { committed: commit.branch } : {}
}

/**
 * The words of the command whose exit code and stdout the line's are: its last one, unless something runs in the
 * background, or an earlier command (another OS Optics one, or one that prints a file) could have printed the document.
 */
function decidingCommand(command: string): string[] | undefined {
  const line = commandText(command)
  if (line.length > MAX_COMMAND_CHARS) return undefined
  const { tokens, truncated } = tokenize(line, MAX_TOKENS)
  if (truncated) return undefined
  const all = segments(tokens, false)
  const last = all.pop()
  if (last === undefined || (last.after !== undefined && last.after !== ';' && last.after !== '\n')) return undefined
  let piped = false
  for (const { words, after } of all) {
    if (after === '&') return undefined
    if (reports(words)) return undefined
    // (`cat` alone wrote a here-document into a file; what goes into a pipe is not on stdout)
    if (after !== '|' && (words.length > 1 || piped) && PRINTS_FILES.has(base(words[0]!))) return undefined
    piped = after === '|'
  }
  return last.words
}

/** Whether `words` run an OS Optics program that could print such a document. The Kit's records are none. */
function reports(words: readonly string[]): boolean {
  const kit = programArgs(words, 'os_optics_kit')
  if (kit === undefined) return programArgs(words, 'os_optics') !== undefined
  return !(kit[0] === 'team' || kit[0] === 'requirement' || (kit[0] === 'node' && ['commit', 'mark', 'unmark', 'log', 'status', 'solution'].includes(kit[1] ?? '')))
}

/** Whether a command runs an OS Optics program. */
const ours = (words: readonly string[]): boolean => programArgs(words, 'os_optics') !== undefined || programArgs(words, 'os_optics_kit') !== undefined
/** Cmdlets that pass on what they get, and those that print nothing at the end of a pipeline. */
const PASS_ON: ReadonlySet<string> = new Set(['tee-object', 'tee', 'out-string', 'out-host', 'oh'])
const SILENT: ReadonlySet<string> = new Set(['set-content', 'sc', 'add-content', 'ac', 'out-file', 'out-null', 'export-csv'])

/** {@link decidingCommand} for PowerShell, where the program may also stand in a block (`; if ($?) { ... }`). */
function decidingPowerShell(command: string): readonly string[] | undefined {
  if (commandText(command, true).length > MAX_COMMAND_CHARS) return undefined
  const commands = readPowerShell(command.replace(/[;\s]*\bexit\s+\$LASTEXITCODE[;\s]*$/i, ''))
  const lines = pipelines(commands)
  const last = lines.at(-1) ?? []
  const at = last.findIndex(({ words }) => ours(words))
  if (at < 0 || commands.some(each => each.background)) return undefined
  if (!last.slice(at + 1).every(({ words }) => PASS_ON.has(cmdletOf(words)))) return undefined
  for (const line of lines.slice(0, -1)) {
    if (SILENT.has(cmdletOf(line.at(-1)!.words))) continue
    const kept = line.some(({ assigned }) => assigned)
    // (a later `$o` could print what a run gave to a variable)
    if (line.some(({ words }) => reports(words) || (!kept && words.length > 1 && PRINTS_FILES.has(cmdletOf(words))))) return undefined
  }
  return last[at]!.words
}

/** The commands of each pipeline, in order. The last one holds the last command. */
function pipelines(commands: readonly PowerShellCommand[]): PowerShellCommand[][] {
  const lines = new Map<number, PowerShellCommand[]>()
  for (const each of commands) {
    const line = lines.get(each.pipeline)
    if (line === undefined) lines.set(each.pipeline, [each])
    else line.push(each)
  }
  const last = lines.get(commands.at(-1)?.pipeline ?? -1)
  return last === undefined ? [] : [...[...lines.values()].filter(line => line !== last), last]
}

/** What a tool that failed writes on stderr: the Kit's and the Engine's error document, or Python's own words. */
const ERROR_TEXT = /"error"\s*:|\bTraceback \(most recent call last\)|\b\w*(?:Error|Exception)\b/

/**
 * Whether PowerShell itself ended the OS Optics program of this call: `os-optics ... | Select-Object -First N` stops it
 * once N lines came, and the call exits 1 although the program had done its work and was printing the result. So all N
 * lines are there and no error is. With fewer lines the program ended by itself, and the exit code is its own.
 * @param output - the call's stdout, or its whole text with the `[stderr]` section.
 * @param stderr - its stderr, when that is not in `output`.
 * @param pwsh - the `pwsh` tool ran it. Records without the name of their tool are read word by word.
 */
export function cutShort(command: string, exit: number | undefined, output: string, stderr = '', pwsh = false): boolean {
  // With `2>&1` an error's lines count as output too.
  if (exit !== 1 || commandText(command, pwsh).length > MAX_COMMAND_CHARS || /2>&1/.test(command) || ERROR_TEXT.test(stderr)) return false
  const pipeline = pwsh ? lastPowerShellPipeline(command) : lastPipeline(command)
  const program = pipeline.findIndex(ours)
  const select = program < 0 ? undefined : pipeline.slice(program + 1).find(words => /^select(?:-object)?$/i.test(words[0]!))
  const lines = select === undefined ? undefined : firstLines(select)
  if (lines === undefined) return false
  // The runtime's own lines (`[stderr]`, `[exit code: 1]`) end the stdout of a stored result.
  const [stdout, ...rest] = output.split(/(?:^|\n)(?=\[(?:stderr\]\n|exit code: |output truncated))/)
  return stdout!.trimEnd().split('\n').length >= lines && stdout!.trim() !== '' && !ERROR_TEXT.test(rest.join('\n'))
}

/** The last pipeline of a line, which has its exit code. */
function lastPipeline(command: string): (readonly string[])[] {
  const { tokens, truncated } = tokenize(command, MAX_TOKENS)
  if (truncated) return []
  const all = segments(tokens, false)
  return all.slice(all.findLastIndex((segment, i) => i < all.length - 1 && segment.after !== '|') + 1)
    .map(({ words }) => words[0] === '&' ? words.slice(1) : words)
}
function lastPowerShellPipeline(command: string): (readonly string[])[] {
  return (pipelines(readPowerShell(command)).at(-1) ?? []).map(({ words }) => words)
}

/** N of `Select-Object -First N` (`-First:N`, and the parameter shortened as PowerShell allows). */
function firstLines(words: readonly string[]): number | undefined {
  const at = words.findIndex(word => /^-f(?:i(?:r(?:st?)?)?)?(?::|$)/i.test(word))
  if (at < 0) return undefined
  const value = words[at]!.includes(':') ? words[at]!.split(':')[1]! : words[at + 1] ?? ''
  return /^[1-9]\d{0,5}$/.test(value) ? Number(value) : undefined
}

/** Whether the Engine's document says that the calculation completed. */
function engineCompleted(printed: string): boolean {
  // It is indented. What an earlier command of the line printed stands before it.
  const start = [...printed.matchAll(/^\{\r?$/gm)].at(-1)?.index ?? 0
  const stdout = printed.slice(start)
  const document = members(stdout)
  if (document === undefined) {
    // The shell keeps the end of a very long output. The document's last member is then what is left to read, and under
    // the `requirements` contract exit 1 and 2 are of completed calculations only.
    return !stdout.startsWith('{') && /"exit_contract"\s*:\s*"requirements"\s*\}$/.test(stdout)
  }
  return (document.execution as { complete?: unknown } | null | undefined)?.complete === true
}

/**
 * The Kit's document: one line, the last of stdout (an earlier command of the line may have printed something before it).
 * Where the runtime cut the text, the document either follows the cut or starts before it.
 */
function kitDocument(stdout: string): Record<string, unknown> | undefined {
  const document = members(stdout.slice(stdout.lastIndexOf('\n') + 1))
  const cut = stdout.indexOf(GAP)
  if (document !== undefined || cut < 0) return document
  return members(stdout.slice(stdout.slice(0, cut).trimEnd().lastIndexOf('\n') + 1))
}

/** The members of the one JSON object `text` is; of one cut at {@link GAP}, those that are whole before the cut. */
function members(text: string): Record<string, unknown> | undefined {
  if (!text.startsWith('{')) return undefined
  const cut = text.indexOf(GAP)
  let json = text
  if (cut >= 0) {
    let depth = 0
    let end = 0
    for (let i = 0, quoted = false; i < cut; i++) {
      const c = text[i]
      if (quoted) { if (c === '\\') i++; else if (c === '"') quoted = false }
      else if (c === '"') quoted = true
      else if (c === '{' || c === '[') depth++
      else if (c === '}' || c === ']') depth--
      else if (c === ',' && depth === 1) end = i
    }
    json = `${text.slice(0, end)}}`
  }
  try { return JSON.parse(json) as Record<string, unknown> } catch { return undefined }
}
