/**
 * The commands of a PowerShell command line, as far as the line itself shows them (run-publish.ts looks for Engine calls
 * in them). Never used to run anything.
 *
 * Read: quotes with their doubled and backtick escapes, a backtick at the end of a line, comments, redirections (dropped
 * with their targets), script blocks and parentheses (their commands count too), variables the line sets to a literal,
 * `$PWD`, `(Join-Path A B)`, and `foreach ($x in 'a','b') {...}` or `foreach ($i in 1..3) {...}`, once per value. A word
 * whose value the line does not show holds {@link UNKNOWN}.
 */

/** Stands in a word for a value that is not on the line (`$env:X`, `$(...)`, the output of a command). */
export const UNKNOWN = '\u0000'
/** Values of one `foreach` that are followed, and nested groups that are read. */
const MAX_VALUES = 64
const MAX_DEPTH = 8

type Part = string | { readonly variable: string } | { readonly join: readonly Word[] }
/** `literal`: a quoted string, a number or a `Join-Path`: what an assignment may take as a value. */
interface Word { readonly parts: Part[]; literal: boolean; readonly start: number; end: number }
type Node =
  | { readonly kind: 'command'; readonly words: Word[]; readonly assign?: string }
  | { readonly kind: 'loop'; readonly variable: string; readonly values: readonly string[] | undefined; readonly body: readonly Node[] }

/** The index of the bracket that closes the one at `from`, or the text's length. Quoted text and comments are skipped. */
function closing(text: string, from: number): number {
  let depth = 0
  for (let i = from; i < text.length; i++) {
    const c = text[i]!
    if (c === '`') i++
    else if (c === "'" || c === '"') {
      for (i++; i < text.length && text[i] !== c; i++) if (c === '"' && text[i] === '`') i++
    } else if (c === '#' && /[\s;({]/.test(text[i - 1] ?? ' ')) {
      while (i + 1 < text.length && text[i + 1] !== '\n') i++
    } else if (c === '(' || c === '{') depth++
    else if ((c === ')' || c === '}') && --depth === 0) return i
  }
  return text.length
}

/** The values of a `foreach` list that is written out: quoted strings and numbers, or a range of integers. */
function listValues(text: string): string[] | undefined {
  const list = /^\s*(?:@\()?\s*(.*?)\s*\)?\s*$/s.exec(text)?.[1] ?? ''
  const range = /^(-?\d{1,6})\s*\.\.\s*(-?\d{1,6})$/.exec(list)
  if (range !== null) {
    const [a, b] = [Number(range[1]), Number(range[2])]
    if (Math.abs(b - a) >= MAX_VALUES) return undefined
    return Array.from({ length: Math.abs(b - a) + 1 }, (_, k) => String(a <= b ? a + k : a - k))
  }
  if (!/^(?:'[^']*'|"[^"$`]*"|-?\d+(?:\.\d+)?)(?:\s*,\s*(?:'[^']*'|"[^"$`]*"|-?\d+(?:\.\d+)?))*$/.test(list)) return undefined
  const values = [...list.matchAll(/'([^']*)'|"([^"]*)"|(-?\d+(?:\.\d+)?)/g)].map(m => m[1] ?? m[2] ?? m[3]!)
  return values.length > MAX_VALUES ? undefined : values
}

const VARIABLE = /\$(?:\{(\w+)\}|(\w+))/y
const ASSIGN = /\$(\w+)\s*([-+*/%]|\?\?)?=(?!=)[ \t]*/y
const FOREACH = /foreach\s*\(\s*\$(\w+)\s+in\s/iy
const REDIRECT = /[\d*]?>>?(?:&\d)?|</y

/** A whole word that is a number. */
const NUMBER = /^-?\d+(?:\.\d+)?(?=[\s;})]|$)/

const matchAt = (pattern: RegExp, text: string, at: number): RegExpExecArray | null => {
  pattern.lastIndex = at
  return pattern.exec(text)
}

/** Add plain text to a word, joined to the text before it. */
function add(word: Word, text: string): void {
  const last = word.parts.at(-1)
  if (typeof last === 'string' && last !== UNKNOWN) word.parts[word.parts.length - 1] = last + text
  else word.parts.push(text)
}

/** The path a `Join-Path A B` command gives; undefined for any other command. */
function joinedPath(words: readonly Word[]): Part | undefined {
  const text = (word: Word | undefined): string => (word?.parts.length === 1 && typeof word.parts[0] === 'string' ? word.parts[0].toLowerCase() : '')
  if (text(words[0]) !== 'join-path') return undefined
  const paths = words.slice(1).filter(word => !['-path', '-childpath'].includes(text(word)))
  return paths.length >= 2 ? { join: paths } : UNKNOWN
}

/** `offset`: where `text` stands in the whole line, so words keep their place in it. */
function parse(text: string, offset: number, depth: number): Node[] {
  const out: Node[] = []
  let words: Word[] = []
  let assign: string | undefined
  let word: Word | undefined
  let dropNext = false
  const flushWord = (at: number): void => {
    if (word === undefined) return
    word.end = offset + at
    if (dropNext) dropNext = false
    else words.push(word)
    word = undefined
  }
  const flush = (at: number): void => {
    flushWord(at)
    if (words.length > 0 || assign !== undefined) out.push({ kind: 'command', words, ...(assign === undefined ? {} : { assign }) })
    words = []; assign = undefined; dropNext = false
  }
  const current = (at: number): Word => (word ??= { parts: [], literal: false, start: offset + at, end: offset + at })
  /** `(...)` or `$(...)` at `open`: its commands are read too. Returns where it closes. */
  const group = (open: number, into: Word): number => {
    const end = closing(text, open)
    const inner = depth < MAX_DEPTH ? parse(text.slice(open + 1, end), offset + open + 1, depth + 1) : []
    const only = inner.length === 1 ? inner[0]! : undefined
    const joined = only?.kind === 'command' && only.assign === undefined ? joinedPath(only.words) : undefined
    if (joined !== undefined) {
      into.literal = into.parts.length === 0
      into.parts.push(joined)
    } else {
      into.parts.push(UNKNOWN)
      out.push(...inner)
    }
    return end
  }
  /** A `$` at `i`: a variable, a subexpression, or a plain character. Returns the last index it takes. */
  const dollar = (i: number, into: Word, quoted: boolean): number => {
    if (text[i + 1] === '(') return group(i + 1, into)
    const name = matchAt(VARIABLE, text, i)
    if (name === null) { add(into, '$'); return i }
    const end = i + name[0].length
    // `$env:X`, `$x.Name`, `$x[0]`: not the variable's own value (inside quotes only the scope counts).
    const more = text[end] === ':' && /\w/.test(text[end + 1] ?? '') ? /:\w+/y : quoted ? undefined : /[.[][^\s;|&)}/\\]*/y
    const rest = more === undefined ? null : matchAt(more, text, end)
    if (rest !== null) { into.parts.push(UNKNOWN); return end + rest[0].length - 1 }
    into.parts.push({ variable: (name[1] ?? name[2]!).toLowerCase() })
    return end - 1
  }
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!
    if (word === undefined && words.length === 0 && assign === undefined) {
      const loop = matchAt(FOREACH, text, i)
      if (loop !== null) {
        const open = text.indexOf('(', i)
        const close = closing(text, open)
        const body = text.indexOf('{', close)
        if (body >= 0 && text.slice(close + 1, body).trim() === '') {
          const end = closing(text, body)
          out.push({ kind: 'loop', variable: loop[1]!.toLowerCase(), values: listValues(text.slice(i + loop[0].length, close)),
                     body: depth < MAX_DEPTH ? parse(text.slice(body + 1, end), offset + body + 1, depth + 1) : [] })
          i = end
          continue
        }
      }
      const set = matchAt(ASSIGN, text, i)
      if (set !== null) {
        assign = set[1]!.toLowerCase()
        if (set[2] !== undefined) words.push({ parts: [UNKNOWN], literal: true, start: offset + i, end: offset + i })
        i += set[0].length - 1
        continue
      }
    }
    if (c === '`') {
      const line = /`\r?\n/y
      const continued = matchAt(line, text, i)
      if (continued !== null) { flushWord(i); i += continued[0].length - 1; continue }
      if (i + 1 < text.length) add(current(i), text[++i]!)
    } else if (c === '@' && word === undefined && /^@(['"])[ \t]*\r?\n/.test(text.slice(i, i + 16))) {
      const end = text.indexOf(`\n${text[i + 1]!}@`, i)
      current(i).parts.push(UNKNOWN)
      i = end < 0 ? text.length : end + 2
    } else if (c === "'" || c === '"') {
      const into = current(i)
      if (into.parts.length === 0) { into.literal = true; into.parts.push('') } else into.literal = false
      for (i++; i < text.length; i++) {
        const d = text[i]!
        if (d === c) {
          if (text[i + 1] !== c) break
          add(into, c); i++
        } else if (c === '"' && d === '`' && i + 1 < text.length) add(into, text[++i]!)
        else if (c === '"' && d === '$') i = dollar(i, into, true)
        else add(into, d)
      }
    } else if (c === '#' && word === undefined) {
      while (i + 1 < text.length && text[i + 1] !== '\n') i++
    } else if (c === ' ' || c === '\t' || c === '\r') {
      flushWord(i)
    } else if (c === '\n' || c === ';' || c === '|' || c === '&' || c === '{' || c === '}' || c === ')') {
      flush(i)
    } else if (c === '(') {
      i = group(i, current(i))
    } else {
      const redirect = word === undefined || c === '>' || c === '<' ? matchAt(REDIRECT, text, i) : null
      if (redirect !== null) {
        flushWord(i)
        dropNext = !redirect[0].includes('&')
        i += redirect[0].length - 1
      } else if (c === '$') i = dollar(i, current(i), false)
      else {
        const into = current(i)
        if (into.parts.length === 0) into.literal = NUMBER.test(text.slice(i, i + 24))
        add(into, c)
      }
    }
  }
  flush(text.length)
  return out
}

/** What the line has set so far. `folder`: where it stands (`$PWD`; {@link UNKNOWN} once it cannot be told). */
export interface PowerShellState { folder: string; readonly variables: Map<string, string> }

/**
 * Visit each command of `line` in the order it is written.
 * @param visit - gets the command's words and where they stand in the line; it may move `state.folder`.
 */
export function powershellCommands(line: string, state: PowerShellState,
                                   visit: (command: { words: string[]; starts: number[]; ends: number[] }) => void): void {
  const value = (word: Word): string => word.parts.map((part) => {
    if (typeof part === 'string') return part
    if ('join' in part) return part.join.map(value).reduce((a, b) => `${a.replace(/[\\/]+$/, '')}/${b.replace(/^[\\/]+/, '')}`)
    return part.variable === 'pwd' ? state.folder : state.variables.get(part.variable) ?? UNKNOWN
  }).join('')
  const walk = (nodes: readonly Node[]): void => {
    for (const node of nodes) {
      if (node.kind === 'loop') {
        for (const each of node.values ?? [UNKNOWN]) { state.variables.set(node.variable, each); walk(node.body) }
        continue
      }
      if (node.assign !== undefined) {
        const joined = joinedPath(node.words)
        const only = joined !== undefined ? value({ parts: [joined], literal: true, start: 0, end: 0 })
          : node.words.length === 1 && node.words[0]!.literal ? value(node.words[0]!) : undefined
        state.variables.set(node.assign, only ?? UNKNOWN)
        if (only !== undefined || node.words.length === 0) continue
      }
      visit({ words: node.words.map(value), starts: node.words.map(word => word.start), ends: node.words.map(word => word.end) })
    }
  }
  walk(parse(line, 0, 0))
}
