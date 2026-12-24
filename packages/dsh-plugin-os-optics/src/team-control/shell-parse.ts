/** Reads a shell command line into the simple commands it runs. It interprets text and runs nothing. */

const KEYWORDS: ReadonlySet<string> = new Set(['command', 'esac', 'if', 'then', 'elif', 'else', 'fi', 'do', 'done', 'while', 'until', 'time', '!', '{', '}'])
/** Programs that run the text they are given as shell commands. */
export const SHELLS: ReadonlySet<string> = new Set(['bash', 'sh', 'dash', 'zsh', 'ksh', 'fish', 'eval', 'env', 'pwsh', 'powershell', 'cmd', 'su',
  'trap', 'watch', 'xargs'])

interface Heredoc { readonly tag: string; readonly tabs: boolean; /** Substitutions in the body run. */ readonly expands: boolean }

/** The here-document operator at `at`, with the index after its tag. An unusual tag is not recognized, so its body counts as commands. */
function heredocAt(source: string, at: number): { doc: Heredoc; end: number } | undefined {
  if (!source.startsWith('<<', at) || source[at + 2] === '<' || source[at - 1] === '<') return undefined
  const hit = /^<<(-?)[ \t]*(?:'([^'\n]+)'|"([^"\\$`\n]+)"|(\\?)([\w.+%!-]+))(?=[\s;&|<>()]|$)/.exec(source.slice(at, at + 200))
  if (hit === null) return undefined
  return { end: at + hit[0].length,
           doc: { tag: hit[2] ?? hit[3] ?? hit[5]!, tabs: hit[1] === '-', expands: hit[5] !== undefined && hit[4] === '' } }
}

/** The bodies that start at `from`, and the index after the last terminator. Undefined when a terminator is missing. */
function heredocBodies(source: string, from: number, docs: readonly Heredoc[]): { bodies: string[]; end: number } | undefined {
  const bodies: string[] = []
  let at = from
  for (const doc of docs) {
    const lines: string[] = []
    for (;;) {
      if (at >= source.length) return undefined
      const stop = source.indexOf('\n', at)
      const end = stop < 0 ? source.length : stop
      const line = source.slice(at, end)
      at = end + 1
      if ((doc.tabs ? line.replace(/^\t+/, '') : line) === doc.tag) break
      lines.push(line)
    }
    bodies.push(lines.join('\n'))
  }
  return { bodies, end: Math.min(at, source.length) }
}

function closingBacktick(source: string, from: number): number {
  for (let i = from; i < source.length; i++) {
    if (source[i] === '\\') i++
    else if (source[i] === '`') return i
  }
  return source.length
}

/** The end of a `$'...'` string whose text starts at `from`, and that text with its common escapes resolved. */
function ansiString(source: string, from: number): { end: number; text: string } {
  let end = from
  while (end < source.length && source[end] !== "'") end += source[end] === '\\' ? 2 : 1
  return { end, text: source.slice(from, end).replace(/\\([^])/g, (_, c: string) => c === 'n' ? '\n' : c === 't' ? '\t' : c) }
}

/** Whether a `case` is still open in this text, so that a `)` ends a pattern. */
const inCase = (text: string): boolean => (text.match(/(?:^|[;&|\n(]|\b(?:do|then|else))\s*case\s/g)?.length ?? 0)
  > (text.match(/(?:^|[;\s])esac\b/g)?.length ?? 0)

/** The index of the parenthesis that closes one opened just before `from`. Quoted text and here-documents do not count. */
function closingParen(source: string, from: number): number {
  let depth = 1
  let quote = ''
  let docs: Heredoc[] = []
  for (let i = from; i < source.length; i++) {
    const c = source[i]!
    if (c === '\\' && quote !== "'") { i++; continue }
    if (quote !== '') {
      if (c === quote) quote = ''
      else if (quote === '"' && c === '$' && source[i + 1] === '(') i = closingParen(source, i + 2)
      continue
    }
    if (c === '$' && source[i + 1] === "'") { i = ansiString(source, i + 2).end; continue }
    if (c === "'" || c === '"') quote = c
    else if (c === '(') depth++
    else if (c === ')') {
      if (depth === 1 && inCase(source.slice(from, i))) continue
      if (--depth === 0) return i
    } else if (c === '<') {
      const found = heredocAt(source, i)
      if (found !== undefined) { docs.push(found.doc); i = found.end - 1 }
    } else if (c === '\n' && docs.length > 0) {
      const read = heredocBodies(source, i + 1, docs)
      docs = []
      if (read !== undefined) i = read.end - 1
    }
  }
  return source.length
}

export interface Parsed { readonly commands: string[][]; /** Here-document bodies, as text. */ readonly bodies: string[] }

/** The substitution at `at` (a backtick or `$(`): its commands, and the index of its last character. */
function substitution(source: string, at: number, out: Parsed): number {
  const tick = source[at] === '`'
  const from = at + (tick ? 1 : 2)
  const end = tick ? closingBacktick(source, from) : closingParen(source, from)
  // `$((...))` is arithmetic, in which only substitutions run. `$((a); (b))` is not.
  const arithmetic = !tick && source[from] === '(' && closingParen(source, from + 1) === end - 1
  const inner = source.slice(from, end)
  const nested = arithmetic ? substitutions(inner) : parse(tick ? inner.replace(/\\([\\`$])/g, '$1') : inner)
  out.commands.push(...nested.commands)
  out.bodies.push(...nested.bodies)
  return end
}

/** The commands that run inside text that is no command itself: a here-document body or arithmetic. */
function substitutions(text: string): Parsed {
  const out: Parsed = { commands: [], bodies: [] }
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\\') i++
    else if (text[i] === '`' || (text[i] === '$' && text[i + 1] === '(')) i = substitution(text, i, out)
  }
  return out
}

/** The commands and here-document bodies of a shell text. */
export function parse(source: string): Parsed {
  const out: Parsed = { commands: [], bodies: [] }
  let docs: Heredoc[] = []
  let words: string[] = []
  let word = ''
  let quoted = false
  let quote = ''
  /** Inside `[[ ... ]]`, where `&&`, `|` and `(` separate no commands. */
  let test = false
  /** Where a pattern of a `case` stands, up to its `)`. */
  let pattern = false
  const endWord = (): void => {
    const plain = !quoted
    if (word !== '' || quoted) words.push(word)
    if (plain && word === '[[' && words.slice(0, -1).every(before => KEYWORDS.has(before))) test = true
    if (plain && word === ']]') test = false
    if (plain && word === 'in' && words.at(-3) === 'case' && words.slice(0, -3).every(before => KEYWORDS.has(before))) {
      pattern = true
      words = []
    }
    word = ''
    quoted = false
  }
  const endCommand = (): void => {
    endWord()
    if (words.length > 0) out.commands.push(words)
    words = []
  }
  for (let i = 0; i < source.length; i++) {
    const c = source[i]!
    if (quote === "'") {
      if (c === "'") quote = ''
      else word += c
      continue
    }
    if (c === '\\') {
      // Inside double quotes a backslash stays unless it escapes one of these.
      if (quote === '"' && !/[$`"\\\n]/.test(source[i + 1] ?? '')) word += c
      if (source[i + 1] !== '\n') word += source[i + 1] ?? ''
      i++
      continue
    }
    if (c === '$' && source[i + 1] === "'" && quote === '') {
      const { end, text } = ansiString(source, i + 2)
      word += text
      quoted = true
      i = end
      continue
    }
    if (c === '`' || (c === '$' && source[i + 1] === '(')) {
      i = substitution(source, i, out)
      word += '$'
      continue
    }
    if (quote === '"') {
      if (c === '"') quote = ''
      else word += c
      continue
    }
    if (c === "'" || c === '"') { quote = c; quoted = true; continue }
    if (c === '#' && word === '' && !quoted) {
      while (i + 1 < source.length && source[i + 1] !== '\n') i++
      continue
    }
    if (c === '(' && source[i + 1] === '(' && word === '' && (words.length === 0 || words[0] === 'for')) {
      const end = closingParen(source, i + 2)
      if (source[end + 1] === ')') {
        out.commands.push(...substitutions(source.slice(i + 2, end)).commands)
        i = end + 1
        continue
      }
    }
    if (c === '(' && /^\w+\+?=$/.test(word)) {
      // An array: only substitutions in its elements run.
      const end = closingParen(source, i + 1)
      out.commands.push(...substitutions(source.slice(i + 1, end)).commands)
      i = end
      continue
    }
    if (pattern) {
      if (word === 'esac' && !quoted && /[\s;&|)]/.test(c)) pattern = false
      else {
        if (c === ')') pattern = false
        word = /[\s()|]/.test(c) ? '' : word + c
        quoted = false
        continue
      }
    }
    if (test && word === ']]' && !quoted) endWord()
    if (test && !/\s/.test(c)) { word += c; continue }
    if (c === '<') {
      const found = heredocAt(source, i)
      if (found !== undefined) {
        docs.push(found.doc)
        word += `<<${found.doc.tag}`
        i = found.end - 1
        continue
      }
    }
    if (/[;\n()]/.test(c) || (c === '|' && source[i - 1] !== '>') || (c === '&' && source[i - 1] !== '>' && source[i + 1] !== '>')) {
      endCommand()
      if (c === ';' && /[;&]/.test(source[i + 1] ?? '')) {
        // `;;`, `;&` and `;;&` end a branch of a `case`.
        while (/[;&]/.test(source[i + 1] ?? '')) i++
        pattern = true
      }
      if (c === '\n' && docs.length > 0) {
        const read = heredocBodies(source, i + 1, docs)
        if (read !== undefined) {
          read.bodies.forEach((body, at) => {
            out.bodies.push(body)
            if (docs[at]!.expands) out.commands.push(...substitutions(body).commands)
          })
          i = read.end - 1
        }
        docs = []
      }
      continue
    }
    if (/\s/.test(c)) { endWord(); continue }
    word += c
  }
  endCommand()
  return { commands: out.commands.map(stripPrefix).filter(command => command.length > 0), bodies: out.bodies }
}

/** The simple commands in a shell text, as words. Commands that a substitution runs count as commands of their own. */
export function shellCommands(text: string): string[][] { return parse(text).commands }

/** Without leading keywords, assignments and redirections, and without the header of a `for` loop. */
function stripPrefix(words: string[]): string[] {
  let at = 0
  while (at < words.length) {
    const word = words[at]!
    if (word === 'for' || word === 'case' || (word === 'command' && /^-[vV]$/.test(words[at + 1] ?? ''))) return []
    if (KEYWORDS.has(word) || /^[A-Za-z_][A-Za-z0-9_]*=/.test(word)) { at++; continue }
    const redirect = /^\d*(?:>>?|<)(.*)$/.exec(word)
    if (redirect === null) break
    at += redirect[1] === '' ? 2 : 1
  }
  return words.slice(at)
}

/** The name of a program, without its folder and Windows ending. */
export const programOf = (word: string): string => (word.split(/[\\/]/).at(-1) ?? word).replace(/\.(?:exe|cmd|bat)$/i, '')

/** The Kit command line in `words`, whether run by name or as a Python module; else undefined. */
export function kitArguments(words: readonly string[]): readonly string[] | undefined {
  const named = words.findIndex(word => programOf(word) === 'os-optics-kit')
  if (named >= 0) return words.slice(named + 1)
  const joined = words.indexOf('-mos_optics_kit')
  if (joined >= 0) return words.slice(joined + 1)
  const module = words.indexOf('-m')
  return module >= 0 && words[module + 1] === 'os_optics_kit' ? words.slice(module + 2) : undefined
}

export const runsText = (words: readonly string[]): boolean => words.some(word => SHELLS.has(programOf(word)))

/** A job command line, and every one that a shell in it receives as text (`bash -c "..."`). */
export function* commandLines(words: readonly string[]): Generator<readonly string[]> {
  yield words
  const shell = words.findIndex(word => SHELLS.has(programOf(word)))
  if (shell >= 0) yield* textLines(words.slice(shell + 1).join(' '))
}

/** The same for a shell text. */
export function* textLines(text: string): Generator<readonly string[]> {
  const { commands, bodies } = parse(text.replaceAll('<<<', ' '))
  for (const words of commands) yield* commandLines(words)
  // Text that is piped or fed to a shell runs as well.
  if (!commands.some(runsText)) return
  for (const fed of [...bodies, ...commands.filter(words => words.length > 1 && !runsText(words)).map(words => words.slice(1).join(' ').replace(/\\[nt]/g, '\n'))]) {
    yield* textLines(fed)
  }
}
