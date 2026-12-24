/**
 * The commands of a PowerShell command line, as far as the line itself shows them (run-publish.ts looks for Engine calls
 * in them, team-control/powershell-rules.ts for what a managed run refuses). Never used to run anything.
 *
 * Read: quotes with their doubled and backtick escapes, here-strings, a backtick at the end of a line, comments,
 * redirections (their targets are no words of the command), script blocks, parentheses and hashtables (their commands count
 * too), variables the line sets to a literal, `$PWD`, `(Join-Path A B)`, and `foreach ($x in 'a','b') {...}`,
 * `foreach ($i in 1..3) {...}` or `for ($i = 1; $i -le 3; $i++) {...}`, once per value. A word whose value the line does not
 * show holds {@link UNKNOWN}, also when a variable was set only in a branch, a loop or another block that may not have run.
 */

import { posix } from 'node:path'

/** Stands in a word for a value that is not on the line (`$env:X`, `$(...)`, the output of a command). */
export const UNKNOWN = '\u0000'
/** Values of one `foreach` that are followed, those of nested ones together, and nested groups that are read. */
const MAX_VALUES = 64
const MAX_ROUNDS = 1024
/** Commands that the rounds of one loop may give. */
const MAX_REPEATED = 20_000
const MAX_DEPTH = 16
/** Longest value that a variable is followed with (`$a = "$a$a"` doubles it). */
export const MAX_VALUE_CHARS = 4096
/** Texts with a `$(...)` in each other (`"$("$(...)")"`) whose end is looked for. */
const MAX_QUOTED = 100

type Part = string | { readonly variable: string } | { readonly join: readonly Word[] }
/** `literal`: a quoted string, a number or a `Join-Path`: what an assignment may take as a value. */
interface Word { readonly parts: Part[]; literal: boolean; readonly start: number; end: number }
/** What a command is beside its words. */
interface Shape {
  /** It stands behind the call operator `&`, so that even a quoted first word names a program. */
  called: boolean
  /** A value (`$x.Length -gt 3`, `'a','b'`), which starts no program by itself. */
  expression: boolean
  /** A word of the language that stands before a statement or a block (`if`, `return`). */
  keyword: boolean
  /** The .NET types an expression names (`[Math]::Pi`, `[int]$x`), and the methods the command calls (`.Trim()`, {@link UNKNOWN} for `.$m()`). */
  readonly types: string[]
  readonly methods: string[]
  /** The left side of an assignment that is no plain variable: `$env:X`, `$item.IsReadOnly`. */
  sets?: string
  /** Where its pipeline starts in the line. Every command of the pipeline has the same number. */
  pipeline: number
  /** `&` at the end of the statement sends it to the background. */
  background: boolean
}
type Node =
  | { readonly kind: 'command'; readonly words: Word[]; readonly targets: Word[]; readonly shape: Shape; readonly assign?: string; /** `+=` or a pipeline: the value is none that the line shows. */ readonly adds: boolean }
  | { readonly kind: 'loop'; readonly variable: string; readonly values: readonly string[] | undefined; readonly body: readonly Node[] }
  | { readonly kind: 'block'; /** It may run more than once. */ readonly repeats: boolean; readonly body: readonly Node[] }

const matchAt = (pattern: RegExp, text: string, at: number): RegExpExecArray | null => {
  pattern.lastIndex = at
  return pattern.exec(text)
}

const HERE_STRING = /@(['"])[ \t]*\r?\n/y
/** The here-string at `at`: its text's first index and the one after it, and the index of its last character. */
function hereString(text: string, at: number): { from: number; to: number; end: number } | undefined {
  const head = text[at] === '@' ? matchAt(HERE_STRING, text, at) : null
  if (head === null) return undefined
  const from = at + head[0].length
  // The terminator starts a line, so an empty text has the line end of the header before it.
  const stop = text.indexOf(`\n${head[1]!}@`, from - 1)
  return stop < 0 ? { from, to: text.length, end: text.length } : { from, to: Math.max(from, stop), end: stop + 2 }
}

/** The index of the last character of the `<# ... #>` comment at `at`. */
const commentEnd = (text: string, at: number): number => {
  const end = text.indexOf('#>', at + 2)
  return end < 0 ? text.length : end + 1
}

/** The index of the bracket that closes the one at `from`, or the text's length. Quoted text and comments are skipped. */
function closing(text: string, from: number, inside = 0): number {
  if (inside > MAX_QUOTED) return text.length
  let depth = 0
  for (let i = from; i < text.length; i++) {
    const c = text[i]!
    const here = hereString(text, i)
    if (here !== undefined) i = here.end
    else if (c === '<' && text[i + 1] === '#') i = commentEnd(text, i)
    else if (c === '`') i++
    else if (c === '"') {
      for (i++; i < text.length && text[i] !== c; i++) {
        if (text[i] === '`') i++
        else if (text[i] === '$' && text[i + 1] === '(') i = closing(text, i + 1, inside + 1)
      }
    } else if (c === "'") {
      for (i++; i < text.length && text[i] !== c;) i++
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

const VARIABLE = /\$(?:\{([^{}]+)\}|(\w+))/y
const ASSIGN = /\$(\w+)\s*([-+*/%]|\?\?)?=(?!=)[ \t]*/y
const FOREACH = /foreach\s*\(\s*\$(\w+)\s+in\s/iy
/** `for ($i = 0; $i -lt 3; $i++) {`, whose values the line shows. */
const COUNTED = /for\s*\(\s*\$(\w+)\s*=\s*(\d{1,6})\s*;\s*\$(\w+)\s+-(lt|le)\s+(\d{1,6})\s*;\s*(?:\$(\w+)\s*\+\+|\+\+\s*\$(\w+))\s*\)\s*\{/iy
/** A key of a hashtable with its `=`. */
const KEY = /\s*(?:[\w.-]+|'[^']*'|"[^"$`]*"|\$\w+)\s*=\s*/y
const TYPE = /\[\s*([A-Za-z_][\w.+]*)/y
/** The start of a value. `7z`, `3dview` and `1.exe` are programs. */
const EXPRESSION = /[$'"([@!,+-]|(?!\d+\.[a-z])\.?\d[\d.]*(?:e[+-]?\d+)?(?:[kmgtp]b|u?l|d)?(?![\w\\/:])/iy
/** A clause of a `switch` with a plain word before its block, which is no command. */
const CLAUSE = /\s*[^\s{}()'"$;|&#]+\s*(?=\{)/y
/** The member whose arguments start here, by its name (also `.M[int](`), or by a text or a value (`.'M'(`, `.$m(`). */
const METHOD = /(?:\.|::)(?:(\w+)(?:\[[\w.,[\] ]*\])?|'[^']*'|"[^"]*"|\$\w+|\$?\{[^{}]*\})$/
/** Words before a statement or a block of their own. The second kind counts only before a parenthesis. */
const KEYWORD = /^(?:return|exit|throw|else|do|try|finally|begin|process|end)$/i
const PAREN_KEYWORD = /^(?:if|elseif|while|until|for|foreach|param)$/i
/** The rest of a line behind `--%`, which a program gets as it is. */
const VERBATIM = /--%(?=\s)((?:"[^"\r\n]*"?|[^"|\r\n])*)/y
/** Commands whose block ends them: a statement may follow it on the same line. */
const BLOCK_KEYWORD = /^(?:catch|switch|default|trap|function|filter)$/i
/** Stands among the words of a command for a script block it is given. Its commands are read as well. */
export const BLOCK = '{}'
/** What a backtick makes of the character after it. */
const ESCAPES: Readonly<Record<string, string>> = { n: '\n', r: '\r', t: '\t', 0: '' }
const REDIRECT = /[\d*]?>>?(?:&\d)?|</y

/** A whole word that is a number. */
const NUMBER = /^-?\d+(?:\.\d+)?(?=[\s;})]|$)/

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

const newShape = (): Shape => ({ called: false, expression: false, keyword: false, types: [], methods: [], pipeline: 0, background: false })
/** Stands for commands that are nested too deep to read: a call of something unknown. */
const unread = (at: number): Node => ({ kind: 'command', words: [{ parts: [UNKNOWN], literal: false, start: at, end: at }], targets: [], shape: { ...newShape(), called: true }, adds: false })

/** `offset`: where `text` stands in the whole line, so words keep their place in it. `within`: a hashtable or a `switch`, whose inside this is. */
function parse(text: string, offset: number, depth: number, within?: 'table' | 'switch'): Node[] {
  const out: Node[] = []
  let words: Word[] = []
  let targets: Word[] = []
  let shape = newShape()
  let assign: string | undefined
  let adds = false
  /** Up to here a comma, and nothing after it, ends the arguments. */
  let comma = -1
  let word: Word | undefined
  let dropNext = false
  /** The word of the language that stands before the next block. */
  let before = ''
  /** The commands of the statement so far, where its last pipeline starts, and whether an operator says that it goes on. */
  let statement: Shape[] = []
  let pipeline: number | undefined
  let goesOn = false
  const nested = (from: number, to: number, inside?: 'table' | 'switch'): Node[] =>
    depth < MAX_DEPTH ? parse(text.slice(from, to), offset + from, depth + 1, inside) : [unread(offset + from)]
  const isSwitch = (first: Word | undefined): boolean => !shape.called && !shape.expression && first?.parts.length === 1 && /^switch$/i.test(String(first.parts[0]))
  /** Whether the word that ends at `at` is one of the language. */
  const isKeyword = (at: number): boolean => {
    if (word === undefined || words.length > 0 || shape.called || shape.expression || dropNext || word.parts.length !== 1) return false
    const name = String(word.parts[0])
    return KEYWORD.test(name) || (PAREN_KEYWORD.test(name) && matchAt(/\s*\(/y, text, at) !== null)
  }
  /** Whether the block at `at` is an argument of the command before it. */
  const takesBlock = (at: number): boolean => {
    flushWord(at)
    return words.length > 0 && !shape.expression && !BLOCK_KEYWORD.test(String(words[0]!.parts[0]))
  }
  const flushWord = (at: number): void => {
    if (word === undefined) return
    const keyword = isKeyword(at)
    if (keyword) before = String(word.parts[0]).toLowerCase()
    word.end = offset + at
    if (dropNext) targets.push(word)
    else words.push(word)
    dropNext = false
    word = undefined
    if (keyword) { shape.keyword = true; flush(at) }
  }
  const flush = (at: number): void => {
    flushWord(at)
    if (words.length === 0) shape.expression = true
    if (words.length > 0 || targets.length > 0 || assign !== undefined) {
      shape.pipeline = pipeline ??= words[0]?.start ?? offset + at
      statement.push(shape)
      goesOn = false
      out.push({ kind: 'command', words, targets, shape, adds, ...(assign === undefined ? {} : { assign }) })
    }
    words = []; targets = []; shape = newShape(); assign = undefined; adds = false; dropNext = false; comma = -1
  }
  /** The block at `open`, whose commands may not run. Returns where it closes. */
  const block = (open: number, repeats: boolean): number => {
    const end = closing(text, open)
    out.push({ kind: 'block', repeats, body: nested(open + 1, end) })
    return end
  }
  const current = (at: number): Word => {
    if (word === undefined && words.length === 0 && !dropNext) shape.expression = !shape.called && matchAt(EXPRESSION, text, at) !== null
    return word ??= { parts: [], literal: false, start: offset + at, end: offset + at }
  }
  /** `(...)` or `$(...)` at `open`: its commands are read too. Returns where it closes. */
  const group = (open: number, into: Word): number => {
    const end = closing(text, open)
    const inner = nested(open + 1, end)
    const only = inner.length === 1 ? inner[0]! : undefined
    const joined = only?.kind === 'command' && only.assign === undefined && only.targets.length === 0 ? joinedPath(only.words) : undefined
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
    // `$env:X`, `$x.Name`, `$x[0]`: not the variable's own value (inside quotes only the scope counts). An index and the
    // arguments of a method are read like the rest of the line.
    const more = text[end] === ':' && /\w/.test(text[end + 1] ?? '') ? /:\w+/y : quoted ? undefined : /(?:\.\w+)+|(?=[.[])/y
    const rest = more === undefined ? null : matchAt(more, text, end)
    if (rest !== null) { into.parts.push(UNKNOWN); return end + rest[0].length - 1 }
    into.parts.push({ variable: (name[1] ?? name[2]!).toLowerCase() })
    return end - 1
  }
  /** Text in which only variables and `$(...)` are replaced, from `from` up to `to` or the closing quote. Returns where it ends. */
  const expandable = (from: number, to: number, into: Word, quote: boolean): number => {
    let i = from
    for (; i < to; i++) {
      const d = text[i]!
      if (quote && d === '"') {
        if (text[i + 1] !== '"') break
        add(into, d); i++
      } else if (d === '`' && i + 1 < to) { const e = text[++i]!; add(into, ESCAPES[e] ?? e) }
      else if (d === '$') i = dollar(i, into, true)
      else add(into, d)
    }
    return i
  }
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!
    if (word === undefined && words.length === 0 && !shape.called) {
      if (within !== undefined && assign === undefined) {
        const key = matchAt(within === 'table' ? KEY : CLAUSE, text, i)
        if (key !== null) { i += key[0].length - 1; continue }
      }
      const loop = matchAt(FOREACH, text, i)
      if (loop !== null) {
        const open = text.indexOf('(', i)
        const close = closing(text, open)
        const body = text.indexOf('{', close)
        if (body >= 0 && text.slice(close + 1, body).trim() === '') {
          const end = closing(text, body)
          const values = listValues(text.slice(i + loop[0].length, close))
          flush(i)
          if (values === undefined) out.push(...nested(i + loop[0].length, close))
          out.push({ kind: 'loop', variable: loop[1]!.toLowerCase(), values, body: nested(body + 1, end) })
          i = end
          continue
        }
      }
      const count = matchAt(COUNTED, text, i)
      if (count !== null) {
        const variable = count[1]!.toLowerCase()
        const same = [count[3]!, count[6] ?? count[7]!].every(name => name.toLowerCase() === variable)
        const last = Number(count[5]) - (count[4]!.toLowerCase() === 'lt' ? 1 : 0)
        if (same && last >= Number(count[2])) {
          const body = i + count[0].length - 1
          const end = closing(text, body)
          flush(i)
          out.push({ kind: 'loop', variable, values: listValues(`${count[2]!}..${last}`), body: nested(body + 1, end) })
          i = end
          continue
        }
      }
      const set = assign === undefined ? matchAt(ASSIGN, text, i) : null
      if (set !== null) {
        assign = set[1]!.toLowerCase()
        adds = set[2] !== undefined
        i += set[0].length - 1
        continue
      }
    }
    if (c === '`') {
      const line = /`\r?\n/y
      const continued = matchAt(line, text, i)
      if (continued !== null) { flushWord(i); i += continued[0].length - 1; continue }
      if (i + 1 < text.length) { const into = current(i); const e = text[++i]!; add(into, ESCAPES[e] ?? e) }
    } else if (c === '@' && word === undefined && hereString(text, i) !== undefined) {
      const { from, to, end } = hereString(text, i)!
      const into = current(i)
      into.literal = to > from
      if (to <= from) into.parts.push(UNKNOWN)
      else if (text[i + 1] === '"') expandable(from, to, into, false)
      else add(into, text.slice(from, to))
      i = end
    } else if (c === '@' && text[i + 1] === '{') {
      const end = closing(text, i + 1)
      current(i).parts.push(UNKNOWN)
      out.push(...nested(i + 2, end, 'table'))
      i = end
    } else if (c === "'" || c === '"') {
      const into = current(i)
      if (into.parts.length === 0) { into.literal = true; into.parts.push('') } else into.literal = false
      if (c === '"') { i = expandable(i + 1, text.length, into, true); continue }
      for (i++; i < text.length; i++) {
        if (text[i] === c && text[i + 1] !== c) break
        if (text[i] === c) i++
        add(into, text[i]!)
      }
    } else if (c === '<' && text[i + 1] === '#') {
      flushWord(i)
      i = commentEnd(text, i)
    } else if (c === '#' && (word === undefined || (text[i - 1] === ')' && /[($@]/.test(text[word.start - offset]!)))) {
      while (i + 1 < text.length && text[i + 1] !== '\n') i++
    } else if (c === ' ' || c === '\t' || c === '\r') {
      flushWord(i)
    } else if (c === '-' && word === undefined && words.length > 0 && matchAt(VERBATIM, text, i) !== null) {
      const raw = matchAt(VERBATIM, text, i)!
      for (const each of raw[1]!.replaceAll('"', '').split(/\s+/).filter(Boolean)) words.push({ parts: [each], literal: false, start: offset + i, end: offset + i + raw[0].length })
      i += raw[0].length - 1
    } else if (c === '{' && takesBlock(i)) {
      const from = i
      i = block(i, true)
      words.push({ parts: [BLOCK], literal: false, start: offset + from, end: offset + i + 1 })
    } else if (c === '{') {
      flush(i)
      // Only `finally` always runs, and once.
      if (before === 'finally') { const end = closing(text, i); out.push(...nested(i + 1, end)); i = end }
      else i = block(i, within === 'switch' || !/^(?:if|elseif|else|try)$/.test(before))
      before = ''
      pipeline = undefined
      statement = []
    } else if (c === '\n' && comma >= 0 && /^(?:\s|#[^\n]*(?:\n|$)|<#[^]*?#>)*$/.test(text.slice(comma + 1, i))) {
      // A list goes on after its comma.
      flushWord(i)
      comma = i
    } else if (c === '\n' || c === ';' || c === '|' || c === '&' || c === '}' || c === ')') {
      const double = c === text[i + 1] || c === text[i - 1]
      // What a pipeline gives is not the value at its start.
      if (c === '|') adds = true
      const blank = word === undefined && words.length === 0 && targets.length === 0 && assign === undefined
      flush(i)
      shape.called = c === '&' && !double
      // `&` before a command calls it, and a line may end after an operator.
      if (blank && (shape.called || (c === '\n' && goesOn))) continue
      if (shape.called) for (const each of statement) each.background = true
      goesOn = c === '|' || (c === '&' && double)
      if (c !== '|' || double) pipeline = undefined
      if (!goesOn) statement = []
    } else if (c === '(') {
      if (isKeyword(i) || (words.length === 0 && isSwitch(word))) flushWord(i)
      const method = word === undefined ? null : METHOD.exec(text.slice(Math.max(0, i - 80), i))
      // `.ForEach('Delete')` calls the method it names.
      if (method !== null) shape.methods.push(/^(?:foreach|where)$/i.test(method[1] ?? '') && !/^\(\s*\{/.test(text.slice(i, i + 80)) ? UNKNOWN : method[1]?.toLowerCase() ?? UNKNOWN)
      i = group(i, current(i))
      const body = isSwitch(words[0]) ? matchAt(/\s*\{/y, text, i + 1) : null
      if (body !== null) {
        const open = i + body[0].length
        flush(i + 1)
        i = closing(text, open)
        out.push(...nested(open + 1, i, 'switch'))
      }
    } else if (c === '=' && shape.expression) {
      // `$env:X = ...`, `$a.b += ...`, `[int]$n = ...`: what follows is a statement of its own.
      const first = words[0] ?? word
      if (first !== undefined) shape.sets = text.slice(first.start - offset, i).replace(/[-+*/%?\s]+$/, '')
      flush(i)
    } else {
      const redirect = word === undefined || c === '>' || c === '<' ? matchAt(REDIRECT, text, i) : null
      if (redirect !== null) {
        flushWord(i)
        dropNext = !redirect[0].includes('&')
        i += redirect[0].length - 1
      } else if (c === '$') i = dollar(i, current(i), false)
      else {
        const into = current(i)
        const type = c === '[' && shape.expression ? matchAt(TYPE, text, i) : null
        if (type !== null) shape.types.push(type[1]!.toLowerCase())
        if (c === ',') comma = i
        if (into.parts.length === 0) into.literal = NUMBER.test(text.slice(i, i + 24))
        add(into, c)
      }
    }
  }
  flush(text.length)
  return out
}

/** The variables that a command changes to a value which is not followed: `[string]$p = ...`, `$p, $q = ...`, `$i++`. */
function unfollowed(node: Extract<Node, { kind: 'command' }>): string[] {
  const names = [...node.shape.sets?.matchAll(/\$\{?(?:\w+:)?(\w+)/g) ?? []].map(([, name]) => name!.toLowerCase())
  const parts = node.shape.expression ? node.words[0]?.parts ?? [] : []
  const variable = parts.find(part => typeof part === 'object' && 'variable' in part) as { readonly variable: string } | undefined
  return parts.length === 2 && variable !== undefined && parts.some(part => part === '++' || part === '--') ? [...names, variable.variable] : names
}

/** The variables that the commands of a block may change. */
function changed(nodes: readonly Node[], into = new Set<string>()): Set<string> {
  for (const node of nodes) {
    if (node.kind !== 'command') {
      if (node.kind === 'loop') into.add(node.variable)
      changed(node.body, into)
    } else for (const name of [...node.assign === undefined ? [] : [node.assign], ...unfollowed(node)]) into.add(name)
  }
  return into
}

/** How many commands stand in a block. */
const sizeOf = (nodes: readonly Node[]): number => nodes.reduce((sum, node) => sum + (node.kind === 'command' ? 1 : sizeOf(node.body)), 0)

/** What the line has set so far. `folder`: where it stands (`$PWD`; {@link UNKNOWN} once it cannot be told). */
export interface PowerShellState { folder: string; readonly variables: Map<string, string> }

/** One command: its words and where they stand in the line, and the files its output is redirected to (`$null` is empty). */
export interface PowerShellCommand extends Readonly<Shape> { readonly words: string[]; readonly starts: number[]; readonly ends: number[]; readonly targets: string[]
  /** A variable takes what it gives. */
  readonly assigned: boolean }

/** PowerShell also reads typographic quotes as quotes. */
const straight = (line: string): string => line.replace(/[\u2018-\u201b]/g, "'").replace(/[\u201c-\u201e]/g, '"')

/**
 * Visit each command of `line` in the order it is written. A value counts as a command of its own (`expression`).
 * @param visit - it may move `state.folder`.
 */
export function powershellCommands(line: string, state: PowerShellState,
                                   visit: (command: PowerShellCommand) => void): void {
  const value = (word: Word): string => word.parts.map((part) => {
    if (typeof part === 'string') return part
    if ('join' in part) return part.join.map(value).reduce((a, b) => `${a.replace(/[\\/]+$/, '')}/${b.replace(/^[\\/]+/, '')}`)
    if (part.variable === 'null') return ''
    return part.variable === 'pwd' ? state.folder : state.variables.get(part.variable) ?? UNKNOWN
  }).join('')
  const forget = (names: Iterable<string>): void => { for (const name of names) state.variables.set(name, UNKNOWN) }
  const walk = (nodes: readonly Node[], rounds: number): void => {
    for (const node of nodes) {
      if (node.kind !== 'command') {
        const names = changed(node.body)
        const { folder } = state
        const known = new Map(state.variables)
        const values = node.kind === 'loop' && node.values !== undefined && rounds * node.values.length <= Math.min(MAX_ROUNDS, MAX_REPEATED / sizeOf(node.body)) ? node.values : undefined
        if (values !== undefined && node.kind === 'loop') {
          for (const each of values) { state.variables.set(node.variable, each); walk(node.body, rounds * values.length) }
        } else {
          if (node.kind === 'loop') state.variables.set(node.variable, UNKNOWN)
          // An earlier round may have changed what the block reads first.
          if (node.kind === 'loop' || node.repeats) forget(names)
          walk(node.body, rounds)
          // The block may not have run.
          if (posix.normalize(state.folder) !== posix.normalize(folder)) state.folder = UNKNOWN
        }
        // `break` may have ended the rounds early.
        if (node.kind === 'loop') names.add(node.variable)
        forget([...names].filter(name => state.variables.get(name) !== known.get(name)))
        continue
      }
      if (node.assign !== undefined) {
        const joined = node.adds ? undefined : joinedPath(node.words)
        const only = joined !== undefined ? value({ parts: [joined], literal: true, start: 0, end: 0 })
          : !node.adds && node.words.length === 1 && node.words[0]!.literal ? value(node.words[0]!) : undefined
        state.variables.set(node.assign, only === undefined || only.length > MAX_VALUE_CHARS ? UNKNOWN : only)
        if ((only !== undefined || node.words.length === 0) && node.targets.length === 0) continue
      }
      forget(unfollowed(node))
      visit({ ...node.shape, words: node.words.map(value), starts: node.words.map(word => word.start), ends: node.words.map(word => word.end),
              targets: node.targets.map(value), assigned: node.assign !== undefined })
    }
  }
  walk(parse(straight(line), 0, 0), 1)
}
