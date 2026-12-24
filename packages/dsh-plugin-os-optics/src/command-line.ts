/**
 * Reading a shell command line: its commands, and the arguments of the one that runs an OS Optics program. Used to
 * recognise a call (`run-publish.ts`: an Engine run to publish; `verdict-exit.ts`: whose exit code the line's is), never
 * to run anything.
 */

import { UNKNOWN } from './powershell-line.ts'

/** Longest command line that is parsed at all, without its here-documents (a longer one publishes nothing). */
export const MAX_COMMAND_CHARS = 8 * 1024
/** Longest text whose here-documents are looked for. */
const MAX_SCRIPT_CHARS = 256 * 1024
/** Tokens examined per command line (a wrapped command's own line counts again); a command cut there is dropped. */
export const MAX_TOKENS = 1024
const SEPARATORS: ReadonlySet<string> = new Set([';', '&&', '||', '|', '&', '\n'])
const ESCAPABLE = ' \t"\'\\$`;&|<>()'

export type Token = { readonly word: string } | { readonly op: string }
/** A token and where it stands in the command text (`end` exclusive). `inner`: the command lines it substitutes. */
export interface Placed { readonly token: Token; readonly start: number; readonly end: number; readonly inner?: readonly string[] }

/** Around the name of a variable in a word of a `bash` line (see {@link tokenize}). */
export const VARIABLE_MARK = '\u0001'

/**
 * The command text without the bodies of its here-documents, which are input (`cat > p.json <<'EOF'`, PowerShell's
 * `@'...'@`), and with its continued lines joined (a comment line is none, whatever it ends with). A text that is too long to read is returned as it is.
 */
export function commandText(command: string, pwsh = false): string {
  if (command.length > MAX_SCRIPT_CHARS) return command
  if (pwsh) return command.replace(/@(['"])[ \t]*\r?\n[^]*?\n\1@/g, '@$1\n$1@')
  return command.replace(/(?<!<)<<-?[ \t]*(['"]?)(\w+)\1([^\n]*)\n(?:[^\n]*\n)*?[ \t]*\2(?=\r?\n|$)/g, '$3')
    .replace(/^[ \t]*#[^\n]*/gm, '').replace(/(\s)\\\r?\n/g, '$1')
}

/** Where the `(` at `from` closes in a `bash` text (quotes are skipped), or the text's length. */
function closing(text: string, from: number): number {
  let depth = 0
  for (let i = from; i < text.length; i++) {
    const c = text[i]!
    if (c === '\\') i++
    else if (c === "'") { i = text.indexOf("'", i + 1); if (i < 0) return text.length }
    else if (c === '"') { for (i++; i < text.length && text[i] !== '"'; i++) if (text[i] === '\\') i++ }
    else if (c === '(') depth++
    else if (c === ')' && --depth === 0) return i
  }
  return text.length
}

/**
 * Split a command line into words and operators (`;`, `&&`, `||`, `|`, `&`, newline, redirections), at most `max`
 * tokens (`truncated` when there was more). Quotes and comments are removed; a backslash escapes only a shell-special next
 * character, so a Windows path keeps its backslashes. Enough to find an Engine call's arguments; never used to run
 * anything.
 * @param bash - also read what `bash` replaces: `$NAME` becomes the name between two {@link VARIABLE_MARK}s, any other
 *   expansion {@link UNKNOWN} (the commands it runs are the token's `inner`), and `(` and `)` are operators.
 */
export function tokenize(command: string, max: number, bash = false): { tokens: Placed[]; truncated: boolean } {
  const out: Placed[] = []
  let word = ''
  let inWord = false
  let from = 0
  let inner: string[] = []
  let truncated = false
  const push = (token: Token, start: number, end: number): void => {
    if (out.length >= max) { truncated = true; return }
    out.push({ token, start, end, ...(inner.length === 0 ? {} : { inner }) })
    inner = []
  }
  const flush = (end: number): void => { if (inWord) push({ word }, from, end); word = ''; inWord = false }
  const begin = (at: number): void => { if (!inWord) { from = at; inWord = true } }
  /** The expansion at `i` (a `$` or a backtick) of a `bash` line. Returns the last index it takes. */
  const expand = (i: number): number => {
    if (command[i] === '`' || command[i + 1] === '(') {
      const open = command[i] === '`' ? i : i + 1
      const end = command[i] === '`' ? command.indexOf('`', i + 1) : closing(command, open)
      inner.push(command.slice(open + 1, end < 0 ? undefined : end))
      word += UNKNOWN
      return end < 0 ? command.length : end
    }
    const name = /^\$(?:\{(\w+)\}|([A-Za-z_]\w*))/.exec(command.slice(i, i + 200))
    if (name !== null) { word += `${VARIABLE_MARK}${name[1] ?? name[2]!}${VARIABLE_MARK}`; return i + name[0].length - 1 }
    if (command[i + 1] === '{') {
      word += UNKNOWN
      const end = command.indexOf('}', i)
      return end < 0 ? command.length : end
    }
    if (/[\d@*#?$!-]/.test(command[i + 1] ?? '')) { word += UNKNOWN; return i + 1 }
    word += '$'
    return i
  }
  for (let i = 0; i < command.length && !truncated; i++) {
    const c = command[i]!
    if (c === "'") {
      begin(i)
      const end = command.indexOf("'", i + 1)
      word += end < 0 ? command.slice(i + 1) : command.slice(i + 1, end)
      i = end < 0 ? command.length : end
    } else if (c === '"') {
      begin(i)
      for (i++; i < command.length && command[i] !== '"'; i++) {
        if (command[i] === '\\' && i + 1 < command.length && '"\\$`'.includes(command[i + 1]!)) word += command[++i]!
        else if (bash && (command[i] === '$' || command[i] === '`')) i = expand(i)
        else word += command[i]!
      }
    } else if (c === '\\' && i + 1 < command.length && ESCAPABLE.includes(command[i + 1]!)) {
      begin(i)
      word += command[++i]!
    } else if (bash && (c === '$' || c === '`')) {
      begin(i)
      i = expand(i)
    } else if (c === '#' && !inWord) {
      while (i + 1 < command.length && command[i + 1] !== '\n') i++
    } else if (bash && (c === '(' || c === ')')) {
      flush(i)
      push({ op: c }, i, i + 1)
    } else if (c === ' ' || c === '\t' || c === '\r') {
      flush(i)
    } else if (c === '\n' || c === ';' || c === '|' || c === '&' || c === '<' || c === '>') {
      // `2>` / `2>&1`: a digit word right before a redirection is its descriptor, not an argument.
      if ((c === '<' || c === '>') && inWord && /^\d+$/.test(word)) { word = ''; inWord = false }
      flush(i)
      const two = command.slice(i, i + 2)
      if (two === '&&' || two === '||' || two === '>>' || two === '>&' || two === '&>') { push({ op: two }, i, i + 2); i++ }
      else push({ op: c }, i, i + 1)
    } else {
      begin(i)
      word += c
    }
  }
  if (!truncated) flush(command.length)
  return { tokens: out, truncated }
}

/** {@link tokenize} without positions, at most {@link MAX_TOKENS} tokens (tests). */
export function shellTokens(command: string): Token[] {
  return tokenize(command, MAX_TOKENS).tokens.map(placed => placed.token)
}

/** One command of a line, and where its words stand in the text. */
export interface Segment { readonly words: string[]; readonly starts: number[]; readonly ends: number[]
  /** The separator after it (absent at the end of the line). */
  after?: string }

/** Commands of a token list; redirection targets are dropped. A list cut at the token bound loses its last command. */
export function segments(tokens: readonly Placed[], truncated: boolean): Segment[] {
  const out: Segment[] = [{ words: [], starts: [], ends: [] }]
  for (let i = 0; i < tokens.length; i++) {
    const { token, start, end } = tokens[i]!
    if ('word' in token) {
      const last = out.at(-1)!
      last.words.push(token.word); last.starts.push(start); last.ends.push(end)
      continue
    }
    if (SEPARATORS.has(token.op)) { out.at(-1)!.after = token.op; out.push({ words: [], starts: [], ends: [] }); continue }
    // A redirection: its target (`> log`, `2>&1`) is no argument of the command.
    const next = tokens[i + 1]
    if (next !== undefined && 'word' in next.token) i++
  }
  if (truncated) out.pop()
  return out.filter(segment => segment.words.length > 0)
}

/** A program's file name, lower case (either path separator). */
export const base = (word: string): string => word.replace(/\\/g, '/').split('/').at(-1)!.toLowerCase()
/** The folder a `cd` / `pushd` / `Set-Location` command moves to (also `cd /d X`, `Set-Location -Path X`). */
export function changedDirectory(words: readonly string[]): string | undefined {
  if (!['cd', 'chdir', 'pushd', 'push-location', 'set-location', 'sl'].includes((words[0] ?? '').toLowerCase())) return undefined
  const rest = words.slice(1).filter(word => !/^\/d$/i.test(word) && !/^-(literal)?path$/i.test(word))
  return rest.length === 1 ? rest[0] : undefined
}
/** A `VAR=value` prefix. */
export const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/

/** The programs of the Engine CLI and of the Kit: the console script, its Windows launchers and a PowerShell script. */
const PROGRAMS = {
  os_optics: new Set(['os-optics', 'os-optics.exe', 'os-optics.cmd', 'os-optics.bat', 'os-optics.ps1']),
  os_optics_kit: new Set(['os-optics-kit', 'os-optics-kit.exe', 'os-optics-kit.cmd', 'os-optics-kit.bat', 'os-optics-kit.ps1']),
} as const

/** Commands that run the command after them, with its exit code: their options that take a value, and how many words
 *  stand between the options and that command. */
const PLAIN = { values: [] as readonly string[], operands: 0 }
const RUNNERS: Readonly<Record<string, typeof PLAIN>> = {
  time: PLAIN, nohup: PLAIN, exec: PLAIN, command: PLAIN, setsid: PLAIN,
  timeout: { values: ['-k', '--kill-after', '-s', '--signal'], operands: 1 },
  nice: { values: ['-n', '--adjustment'], operands: 0 },
  ionice: { values: ['-c', '-n'], operands: 0 },
  stdbuf: { values: ['-i', '-o', '-e'], operands: 0 },
  env: { values: ['-u', '--unset', '-C', '--chdir'], operands: 0 },
}

/** Where the command itself starts in `words`: after `VAR=value`, `timeout 600`, `time`, `nohup`, `uv run` ... */
export function commandStart(words: readonly string[]): number {
  let i = 0
  for (;;) {
    while (i < words.length && ASSIGNMENT.test(words[i]!)) i++
    const uv = words[i] === 'uv' && words[i + 1] === 'run'
    const runner = uv ? PLAIN : Object.hasOwn(RUNNERS, words[i] ?? '') ? RUNNERS[words[i]!] : undefined
    if (runner === undefined) return i
    for (i += uv ? 2 : 1; words[i]?.startsWith('-') === true; i++) if (runner.values.includes(words[i]!)) i++
    i += runner.operands
  }
}

/** The arguments of the Engine CLI (`os_optics`) or the Kit (`os_optics_kit`) when `words` run it, as a program or as a
 *  Python module; undefined otherwise. */
export function programArgs(words: readonly string[], module: keyof typeof PROGRAMS): string[] | undefined {
  let i = commandStart(words)
  const program = words[i]
  if (program === undefined) return undefined
  const name = base(program)
  if (PROGRAMS[module].has(name)) return words.slice(i + 1)
  // `& $py -m os_optics ...` too: only a Python takes these words, whatever the variable holds.
  if (!/^(python[\d.]*|py)(\.exe)?$/.test(name) && !program.includes(UNKNOWN)) return undefined
  // A Python's own flags, then `-m <module>`.
  for (i++; i < words.length && words[i] !== '-m' && words[i]!.startsWith('-'); i++) { /* -s, -P, -3, -X ... */ }
  return words[i] === '-m' && words[i + 1] === module ? words.slice(i + 2) : undefined
}
