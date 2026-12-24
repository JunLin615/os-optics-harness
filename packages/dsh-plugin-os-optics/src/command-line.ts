/**
 * Reading a shell command line: its commands, and the arguments of the one that runs an OS Optics program. Used to
 * recognise a call (`run-publish.ts`: an Engine run to publish; `verdict-exit.ts`: whose exit code the line's is), never
 * to run anything.
 */

import { UNKNOWN } from './powershell-line.ts'

/** Longest command line that is parsed at all (a longer one publishes nothing). */
export const MAX_COMMAND_CHARS = 8 * 1024
/** Tokens examined per command line (a wrapped command's own line counts again); a command cut there is dropped. */
export const MAX_TOKENS = 64
const SEPARATORS: ReadonlySet<string> = new Set([';', '&&', '||', '|', '&', '\n'])
const ESCAPABLE = ' \t"\'\\$`;&|<>()'

export type Token = { readonly word: string } | { readonly op: string }
/** A token and where it stands in the command text (`end` exclusive). */
export interface Placed { readonly token: Token; readonly start: number; readonly end: number }

/**
 * Split a command line into words and operators (`;`, `&&`, `||`, `|`, `&`, newline, redirections), at most `max`
 * tokens (`truncated` when there was more). Quotes are removed; a backslash escapes only a shell-special next character,
 * so a Windows path keeps its backslashes. Enough to find an Engine call's arguments; never used to run anything.
 */
export function tokenize(command: string, max: number): { tokens: Placed[]; truncated: boolean } {
  const out: Placed[] = []
  let word = ''
  let inWord = false
  let from = 0
  let truncated = false
  const push = (token: Token, start: number, end: number): void => {
    if (out.length >= max) { truncated = true; return }
    out.push({ token, start, end })
  }
  const flush = (end: number): void => { if (inWord) push({ word }, from, end); word = ''; inWord = false }
  const begin = (at: number): void => { if (!inWord) { from = at; inWord = true } }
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
        if (command[i] === '\\' && i + 1 < command.length && '"\\$`'.includes(command[i + 1]!)) i++
        word += command[i]!
      }
    } else if (c === '\\' && i + 1 < command.length && ESCAPABLE.includes(command[i + 1]!)) {
      begin(i)
      word += command[++i]!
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
/** A `VAR=value` prefix. */
export const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/

/** The programs of the Engine CLI and of the Kit: the console script, its Windows launchers and a PowerShell script. */
const PROGRAMS = {
  os_optics: new Set(['os-optics', 'os-optics.exe', 'os-optics.cmd', 'os-optics.bat', 'os-optics.ps1']),
  os_optics_kit: new Set(['os-optics-kit', 'os-optics-kit.exe', 'os-optics-kit.cmd', 'os-optics-kit.bat', 'os-optics-kit.ps1']),
} as const

/** The arguments of the Engine CLI (`os_optics`) or the Kit (`os_optics_kit`) when `words` run it, as a program or as a
 *  Python module; undefined otherwise. */
export function programArgs(words: readonly string[], module: keyof typeof PROGRAMS): string[] | undefined {
  let i = 0
  while (i < words.length && ASSIGNMENT.test(words[i]!)) i++ // VAR=value prefixes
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
