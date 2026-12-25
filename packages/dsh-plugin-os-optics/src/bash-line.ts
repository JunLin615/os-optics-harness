/**
 * The commands of a `bash` command line, as far as the line itself shows them (run-publish.ts looks for Engine calls in
 * them). Never used to run anything.
 *
 * Read: variables the line sets to a value it shows, `$PWD`, subshells, the commands of `if` and `while`, command
 * substitutions, and `for X in a b c; do ...; done` (also `{1..5}` and `$(seq 1 5)`), once per value. A word whose value
 * the line does not show holds {@link UNKNOWN}.
 *
 * Which branch runs cannot be told (`OUT=a; [ -d x ] && OUT=b`). A command is visited with the last values written, then
 * with each earlier one as a guess. (`team-control/shell-rules.ts` must not allow a command on a guess, and does not.)
 * Here a wrong guess shows nothing: the folder must hold a run that this very call wrote.
 */
import { ASSIGNMENT, MAX_TOKENS, VARIABLE_MARK, tokenize } from './command-line.ts'
import { MAX_VALUE_CHARS, UNKNOWN } from './powershell-line.ts'

/** Values of one `for` that are followed. */
const MAX_VALUES = 64
/** Values of one variable that are kept, the last one included. */
const MAX_HELD = 8
/** Commands visited per line, loops included. */
const MAX_VISITS = 4096
const MAX_DEPTH = 4

/** Words before a command that belong to the shell's grammar. */
const KEYWORDS: ReadonlySet<string> = new Set(['do', 'then', 'else', 'elif', 'if', 'while', 'until', '!', '{'])
const DECLARES: ReadonlySet<string> = new Set(['export', 'declare', 'local', 'readonly', 'typeset'])
const MARKED = new RegExp(`${VARIABLE_MARK}(\\w+)${VARIABLE_MARK}`, 'g')

interface Command { readonly words: string[]; readonly starts: number[]; readonly ends: number[]; readonly inner: string[] }
type Item = Command | '(' | ')'

/** `folder`: where the line stands (`$PWD`; {@link UNKNOWN} once it cannot be told). */
export interface BashState { folder: string }

function commandsOf(line: string): Item[] {
  const { tokens, truncated } = tokenize(line, MAX_TOKENS, true)
  const items: Item[] = []
  let command: Command = { words: [], starts: [], ends: [], inner: [] }
  const flush = (): void => {
    if (command.words.length > 0) items.push(command)
    command = { words: [], starts: [], ends: [], inner: [] }
  }
  for (let i = 0; i < tokens.length; i++) {
    const { token, start, end, inner } = tokens[i]!
    if (inner !== undefined) command.inner.push(...inner)
    if ('word' in token) { command.words.push(token.word); command.starts.push(start); command.ends.push(end) }
    else if (token.op.includes('<') || token.op.includes('>')) {
      // A redirection: its target (`> log`, `2>&1`) is no argument of the command.
      const next = tokens[i + 1]
      if (next !== undefined && 'word' in next.token) i++
    } else {
      flush()
      if (token.op === '(' || token.op === ')') items.push(token.op)
    }
  }
  if (!truncated) flush() // (a command cut at the token bound is dropped)
  return items
}

/** The index of the `done` that ends the loop at `from`, or the end of the line. */
function loopEnd(items: readonly Item[], from: number): number {
  let depth = 0
  for (let i = from; i < items.length; i++) {
    const item = items[i]!
    if (typeof item === 'string') continue
    if (item.words[0] === 'done') { if (--depth === 0) return i; continue }
    for (const word of item.words) {
      if (word === 'for' || word === 'select' || word === 'while' || word === 'until') depth++
      if (!KEYWORDS.has(word)) break
    }
  }
  return items.length
}

const range = (from: string, to: string): string[] => {
  const [a, b] = [Number(from), Number(to)]
  if (Math.abs(b - a) >= MAX_VALUES) return [UNKNOWN]
  return Array.from({ length: Math.abs(b - a) + 1 }, (_, k) => String(a <= b ? a + k : a - k))
}

/** What one word of a `for` list stands for when its text is `known`: `{1..3}` and `{a,b}` are several values, a file pattern is none the line shows. */
export function listValues(known: string): string[] {
  const braces = /^(.*)\{(?:(-?\d{1,6})\.\.(-?\d{1,6})|([^{}]*,[^{}]*))\}(.*)$/.exec(known)
  if (braces !== null) {
    return (braces[4] === undefined ? range(braces[2]!, braces[3]!) : braces[4].split(',')).map(part => `${braces[1]!}${part}${braces[5]!}`)
  }
  return [/[*?[]/.test(known) ? UNKNOWN : known]
}

/**
 * Visit each command of `line` in the order it is written.
 * @param visit - gets the command's words and where they stand in the line; it may move `state.folder`. `guess`: the same
 * command again, with earlier values of its variables.
 */
export function bashCommands(line: string, state: BashState,
                             visit: (command: { words: string[]; starts: number[]; ends: number[] }, guess: boolean) => void): void {
  let left = MAX_VISITS
  /** What the line has set so far: the values of each variable, the last one first. */
  const variables = new Map<string, readonly string[]>()
  /** @param back - 0 for the last value of each variable, n for the nth before it (its last one, when it has no such). */
  const value = (word: string, back = 0): string => word.replace(MARKED, (_, name: string) => {
    if (name === 'PWD') return state.folder
    const held = variables.get(name)
    return held?.[back] ?? held?.[0] ?? UNKNOWN
  })
  /** How many values the variables in `words` have at most. */
  const choices = (words: readonly string[]): number =>
    Math.max(1, ...words.flatMap(word => [...word.matchAll(MARKED)].map(([, name]) => variables.get(name!)?.length ?? 1)))
  /** The values of one word of a `for` list. */
  const values = (word: string, inner: readonly string[]): string[] => {
    const known = value(word)
    if (known === UNKNOWN) {
      const seq = inner.length === 1 ? /^\s*seq\s+(?:(\d{1,6})\s+)?(\d{1,6})\s*$/.exec(inner[0]!) : null
      return seq === null ? [UNKNOWN] : range(seq[1] ?? '1', seq[2]!)
    }
    if (word.startsWith(VARIABLE_MARK) && word.endsWith(VARIABLE_MARK)) return known.split(/\s+/).filter(part => part !== '')
    return listValues(known)
  }
  const read = (text: string, depth: number): void => {
    const items = commandsOf(text)
    const walk = (from: number, to: number): void => {
      const folders: string[] = []
      for (let i = from; i < to && left > 0; i++) {
        const item = items[i]!
        if (item === '(') { folders.push(state.folder); continue }
        if (item === ')') { state.folder = folders.pop() ?? state.folder; continue }
        left--
        if (depth < MAX_DEPTH) for (const inner of item.inner) substitution(inner, depth + 1)
        let skip = 0
        while (skip < item.words.length && KEYWORDS.has(item.words[skip]!)) skip++
        const words = item.words.slice(skip)
        if (words.length === 0) continue
        if (words[0] === 'for' && words[2] === 'in') {
          const end = Math.min(to, loopEnd(items, i))
          for (const each of words.slice(3).flatMap(word => values(word, item.inner)).slice(0, MAX_VALUES)) {
            variables.set(words[1]!, [each])
            walk(i + 1, end)
          }
          i = end
          continue
        }
        const set = DECLARES.has(words[0]!) ? words.slice(1).filter(word => !word.startsWith('-')) : words
        if (set.every(word => ASSIGNMENT.test(word))) {
          for (const word of set) {
            const [name, text] = [word.slice(0, word.indexOf('=')), word.slice(word.indexOf('=') + 1)]
            const now = Array.from({ length: choices([text]) }, (_, back) => value(text, back)).map(held => (held.length > MAX_VALUE_CHARS ? UNKNOWN : held))
            variables.set(name, [...new Set([...now, ...variables.get(name) ?? []])].slice(0, MAX_HELD))
          }
          continue
        }
        const [starts, ends] = [item.starts.slice(skip), item.ends.slice(skip)]
        for (let back = 0, n = choices(words); back < n; back++) visit({ words: words.map(word => value(word, back)), starts, ends }, back > 0)
      }
    }
    walk(0, items.length)
  }
  /** `$(...)` runs before its command, in a shell of its own. */
  const substitution = (text: string, depth: number): void => {
    const folder = state.folder
    const before = [...variables]
    read(text, depth)
    state.folder = folder
    variables.clear()
    for (const [name, held] of before) variables.set(name, held)
  }
  read(line, 0)
}
