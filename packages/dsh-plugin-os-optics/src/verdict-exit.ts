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
import { MAX_COMMAND_CHARS, MAX_TOKENS, base, programArgs, segments, tokenize } from './command-line.ts'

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
 */
export function verdictOf(command: string, exit: number | undefined, output: string): Verdict | undefined {
  if (exit !== 1 && exit !== 2) return undefined
  const words = decidingCommand(command)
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
  if (typeof result?.status !== 'string' || !Object.hasOwn(verdicts!, result.status) || verdicts![result.status] !== exit) return undefined
  const commit = result.commit as { node_id?: unknown; branch?: unknown } | null | undefined
  return typeof commit?.node_id === 'string' && typeof commit.branch === 'string' ? { committed: commit.branch } : {}
}

/**
 * The words of the command whose exit code and stdout the line's are: its last one, unless something runs in the
 * background, or an earlier command (another OS Optics one, or one that prints a file) could have printed the document.
 */
function decidingCommand(command: string): string[] | undefined {
  // Here-documents are input (`cat > spec.json <<'EOF'`), a comment line is no command (nor is its apostrophe a quote),
  // and a backslash at a line's end joins the next one.
  const line = command.replace(/<<-?[ \t]*(['"]?)(\w+)\1([^\n]*)\n(?:[^\n]*\n)*?[ \t]*\2(?=\n|$)/g, '$3')
    .replace(/^[ \t]*#[^\n]*/gm, '').replace(/(\s)\\\r?\n/g, '$1')
  if (line.length > MAX_COMMAND_CHARS) return undefined
  const { tokens, truncated } = tokenize(line, MAX_TOKENS)
  if (truncated) return undefined
  const all = segments(tokens, false).filter(segment => !segment.words[0]!.startsWith('#'))
  const last = all.pop()
  if (last === undefined || (last.after !== undefined && last.after !== ';' && last.after !== '\n')) return undefined
  let piped = false
  for (const { words, after } of all) {
    if (after === '&') return undefined
    const plain = withoutTimer(words)
    if (programArgs(plain, 'os_optics') !== undefined || programArgs(plain, 'os_optics_kit') !== undefined) return undefined
    // (`cat` alone wrote a here-document into a file; what goes into a pipe is not on stdout)
    if (after !== '|' && (words.length > 1 || piped) && PRINTS_FILES.has(base(words[0]!))) return undefined
    piped = after === '|'
  }
  return withoutTimer(last.words)
}

/** What a tool that failed writes on stderr: the Kit's and the Engine's error document, or Python's own words. */
const ERROR_TEXT = /"error"\s*:|\bTraceback \(most recent call last\)|\b\w*(?:Error|Exception)\b/

/**
 * Whether PowerShell itself ended the OS Optics program of this call: `os-optics ... | Select-Object -First N` stops it
 * once N lines came, and the call exits 1 although the program had done its work and was printing the result. So all N
 * lines are there and no error is. With fewer lines the program ended by itself, and the exit code is its own.
 * @param output - the call's stdout, or its whole text with the `[stderr]` section.
 * @param stderr - its stderr, when that is not in `output`.
 */
export function cutShort(command: string, exit: number | undefined, output: string, stderr = ''): boolean {
  // With `2>&1` an error's lines count as output too.
  if (exit !== 1 || command.length > MAX_COMMAND_CHARS || /2>&1/.test(command) || ERROR_TEXT.test(stderr)) return false
  const { tokens, truncated } = tokenize(command, MAX_TOKENS)
  if (truncated) return false
  // The line's last pipeline has its exit code.
  const all = segments(tokens, false)
  const pipeline = all.slice(all.findLastIndex((segment, i) => i < all.length - 1 && segment.after !== '|') + 1).map(segment => segment.words)
  const ours = pipeline.findIndex(words => {
    const plain = words[0] === '&' ? words.slice(1) : words
    return programArgs(plain, 'os_optics') !== undefined || programArgs(plain, 'os_optics_kit') !== undefined
  })
  const select = ours < 0 ? undefined : pipeline.slice(ours + 1).find(words => /^select(?:-object)?$/i.test(words[0]!))
  const lines = select === undefined ? undefined : firstLines(select)
  if (lines === undefined) return false
  // The runtime's own lines (`[stderr]`, `[exit code: 1]`) end the stdout of a stored result.
  const [stdout, ...rest] = output.split(/(?:^|\n)(?=\[(?:stderr\]\n|exit code: |output truncated))/)
  return stdout!.trimEnd().split('\n').length >= lines && stdout!.trim() !== '' && !ERROR_TEXT.test(rest.join('\n'))
}

/** N of `Select-Object -First N` (`-First:N`, and the parameter shortened as PowerShell allows). */
function firstLines(words: readonly string[]): number | undefined {
  const at = words.findIndex(word => /^-f(?:i(?:r(?:st?)?)?)?(?::|$)/i.test(word))
  if (at < 0) return undefined
  const value = words[at]!.includes(':') ? words[at]!.split(':')[1]! : words[at + 1] ?? ''
  return /^[1-9]\d{0,5}$/.test(value) ? Number(value) : undefined
}

/** `time CMD` and `timeout [options] DURATION CMD` exit with the code of CMD. */
function withoutTimer(words: string[]): string[] {
  if (words[0] === 'time') return words.slice(1)
  if (words[0] !== 'timeout') return words
  let i = 1
  while (words[i]?.startsWith('-') === true) i += words[i] === '-k' || words[i] === '-s' ? 2 : 1
  return words.slice(i + 1)
}

/** Whether the Engine's document says that the calculation completed. */
function engineCompleted(stdout: string): boolean {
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
