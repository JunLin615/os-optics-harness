/**
 * What a managed run refuses in a shell command or a numerical job. These rules stop ordinary mistakes at the tool
 * boundary. They read the command text and are no sandbox: a program can still do what its name does not say.
 */
import { ENGINE_COMMANDS, KIT_COMMANDS, type CommandTable } from '../command-tables.ts'
import { listValues } from '../bash-line.ts'
import { readOnlyCommand } from '../design-binding.ts'
import { MAX_VALUE_CHARS, UNKNOWN } from '../powershell-line.ts'
import { cmdletOf, givenLines, notFileCommand, onlyReads, powershellLines, readPowerShell, unwaited } from './powershell-rules.ts'

/** Programs that only move, show or compare files. A metered run lets the shell run these and nothing else. */
const FILE_PROGRAMS: ReadonlySet<string> = new Set(['basename', 'cat', 'cd', 'cmp', 'comm', 'cp', 'cut', 'date', 'diff', 'dirname',
  'du', 'echo', 'false', 'file', 'find', 'git', 'grep', 'head', 'jq', 'ln', 'ls', 'mkdir', 'mktemp', 'mv', 'paste', 'printf', 'pwd',
  'readlink', 'realpath', 'rg', 'rm', 'rmdir', 'sed', 'sha256sum', 'sort', 'stat', 'tail', 'tee', 'test', '[', '[[', 'read', 'touch', 'tr', 'tree',
  'true', 'uniq', 'wc', 'which', ':', 'sleep', 'exit', 'set', 'export', 'break', 'chmod', 'continue', 'local', 'return', 'shift', 'type', 'unset', 'wait',
  'md5sum', 'nl', 'seq', 'tac'])
/** Kit commands that keep or read records and compute no optics. `node`, `cases` and `materials` have rules of their own. */
const KIT_RECORDS: ReadonlySet<string> = new Set(['mode', 'team', 'requirement', 'skills', 'summary', 'compare', 'help', '--help', '-h', '--version', '-V'])
/** `verify` re-reads and validates stored designs. `reproduce` runs the Engine, so it needs a numerical job. */
const KIT_NODE: ReadonlySet<string> = new Set(Object.keys(KIT_COMMANDS.node).filter(name => name !== 'reproduce'))
const KIT_CASES: ReadonlySet<string> = new Set(['list', 'show', 'copy', 'vocabulary'])
const KEYWORDS: ReadonlySet<string> = new Set(['command', 'esac', 'if', 'then', 'elif', 'else', 'fi', 'do', 'done', 'while', 'until', 'time', '!', '{', '}'])
const OPENS: ReadonlySet<string> = new Set(['{', 'if', 'while', 'until', 'for'])
const CLOSES: ReadonlySet<string> = new Set(['}', 'fi', 'done'])
/** Changes to the delivery portfolio, which only the owner may make. `event` is the host's alone. */
const PORTFOLIO_CHANGES: ReadonlySet<string> = new Set(Object.entries(KIT_COMMANDS.node.portfolio)
  .filter(([, kind]) => kind === 'write').map(([name]) => name))

/** Programs that run the text they are given as shell commands. */
const SHELLS: ReadonlySet<string> = new Set(['bash', 'sh', 'dash', 'zsh', 'ksh', 'fish', 'eval', 'env', 'pwsh', 'powershell', 'cmd', 'su',
  'trap', 'watch', 'xargs'])

/** Whether a file program's own options start another program. */
const STARTS: Readonly<Record<string, (args: readonly string[]) => boolean>> = {
  find: args => args.some(word => /^-(?:exec|execdir|ok|okdir)$/.test(word)),
  rg: args => args.some(word => /^--pre(?:=|$)/.test(word)),
  sort: args => args.some(word => /^--compress-prog/.test(word)),
  git: gitStarts,
  sed: args => sedScripts(args).some(script => /(?:^|[;{}\n])\s*[\d$,~+]*(?:\/[^/]*\/)?\s*!?\s*e(?:\s|$)/.test(script)
    || /[^\w\s][gpiImM\d]*e[gpiImM\d]*\s*(?:$|[;}\n]|w\s)/.test(script)),
}

function gitStarts(args: readonly string[]): boolean {
  let at = 0
  for (; args[at]?.startsWith('-') === true; at++) {
    // `-c` can define an alias that runs a program. After the subcommand it is something else.
    if (args[at] === '-c' && /^(?:user\.(?:name|email)|core\.(?:quotepath|autocrlf)|color\.\w+|init\.defaultbranch|commit\.gpgsign)=/i.test(args[at + 1] ?? '')) { at++; continue }
    if (/^(?:-c|--config-env|--exec-path=)/.test(args[at]!)) return true
    if (/^(?:-C|--git-dir|--work-tree|--namespace)$/.test(args[at]!)) at++
  }
  const rest = args.slice(at + 1)
  switch (args[at]) {
    case 'rebase': return rest.some(word => /^(?:-x|--exec)/.test(word))
    case 'bisect': return rest[0] === 'run'
    case 'submodule': return rest.includes('foreach')
    case 'config': return rest.some(word => /^(?:alias\.|pager\.|diff\.external$|core\.(?:pager|editor|sshcommand|fsmonitor|hookspath)|.*\.(?:cmd|helper|program|editor|textconv|command|driver|process|clean|smudge)$)/i.test(word))
    case 'difftool': case 'mergetool': case 'filter-branch': return true
    default: return rest.some(word => /^--(?:upload-pack|receive-pack)(?:=|$)/.test(word))
  }
}

/** The scripts of a sed command line, without its files. */
function sedScripts(args: readonly string[]): string[] {
  const scripts: string[] = []
  let files = false
  let first: string | undefined
  for (let at = 0; at < args.length; at++) {
    const word = args[at]!
    const long = /^--(expression|file)(?:=([^]*))?$/.exec(word)
    // `-i` and `-l` take the rest of their word, so an `e` in it is no option.
    const short = /^-([nrEsuz]*)([ef])([^]*)$/.exec(word)
    if (long !== null || short !== null) {
      const own = long === null ? short![3]! : long[2]
      const value = own === undefined || (long === null && own === '') ? args[++at] ?? '' : own
      if (long === null ? short![2] === 'e' : long[1] === 'expression') scripts.push(value)
      files = true
    } else if (!word.startsWith('-')) first ??= word
    else if (word === '-l' || word === '--line-length') at++
  }
  return files || first === undefined ? scripts : [first]
}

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

/** Substitutions, and texts given to a shell, that are read within each other. */
const MAX_DEPTH = 32

/** The index of the parenthesis that closes one opened just before `from`. Quoted text and here-documents do not count. */
function closingParen(source: string, from: number, inside = 0): number {
  if (inside > MAX_DEPTH) return source.length
  let depth = 1
  let quote = ''
  let docs: Heredoc[] = []
  for (let i = from; i < source.length; i++) {
    const c = source[i]!
    if (c === '\\' && quote !== "'") { i++; continue }
    if (quote !== '') {
      if (c === quote) quote = ''
      else if (quote === '"' && c === '$' && source[i + 1] === '(') i = closingParen(source, i + 2, inside + 1)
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

/** The commands' words hold {@link UNKNOWN} where the text does not show the value: it stands for the `$`, before the variable's name. */
interface Parsed { readonly commands: string[][]; /** Here-document bodies, as text. */ readonly bodies: string[]
  /** The commands that `&` sends to the background and no later `wait` waits for. */
  readonly background: string[][] }

/** The substitution at `at` (a backtick or `$(`): its commands, and the index of its last character. */
function substitution(source: string, at: number, out: Parsed, depth: number): number {
  const tick = source[at] === '`'
  const from = at + (tick ? 1 : 2)
  const end = tick ? closingBacktick(source, from) : closingParen(source, from)
  // `$((...))` is arithmetic, in which only substitutions run. `$((a); (b))` is not.
  const arithmetic = !tick && source[from] === '(' && closingParen(source, from + 1) === end - 1
  const inner = source.slice(from, end)
  const nested = arithmetic ? substitutions(inner, depth + 1) : parse(tick ? inner.replace(/\\([\\`$])/g, '$1') : inner, depth + 1)
  out.commands.push(...nested.commands)
  out.bodies.push(...nested.bodies)
  out.background.push(...nested.background)
  return end
}

/** The commands that run inside text that is no command itself: a here-document body or arithmetic. */
function substitutions(text: string, depth: number): Parsed {
  const out: Parsed = { commands: [], bodies: [], background: [] }
  if (depth > MAX_DEPTH) return { ...out, commands: [[UNKNOWN]] }
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\\') i++
    else if (text[i] === '`' || (text[i] === '$' && text[i + 1] === '(')) i = substitution(text, i, out, depth)
  }
  return out
}

/** What stands among the commands of {@link parse} for a subshell and for the branches of a `case`. */
const MARKS = { open: `${UNKNOWN}(`, close: `${UNKNOWN})`, case: `${UNKNOWN}case`, branch: `${UNKNOWN};;` } as const

export function parse(source: string, depth = 0): Parsed {
  const out: Parsed = { commands: [], bodies: [], background: [] }
  if (depth > MAX_DEPTH) return { ...out, commands: [[UNKNOWN]] }
  /** Where the statement at hand starts among the commands, one for each open subshell. */
  const statements = [0]
  /** The same for each open `{`, `if` and loop. */
  const groups: number[] = []
  /** Commands of a statement that ended in `&`, and how many commands stand before what follows it. */
  const sent: { readonly words: string[]; readonly before: number }[] = []
  let docs: Heredoc[] = []
  let words: string[] = []
  let word = ''
  let quoted = false
  let quote = ''
  /** Inside `[[ ... ]]`, where `&&`, `|` and `(` separate no commands. */
  let test = false
  /** Where a pattern of a `case` stands, up to its `)`. */
  let pattern = false
  /** The `&&` or `||` before the command at hand, and before each command that has one. */
  let joint = ''
  const joints = new Map<readonly string[], string>()
  const endWord = (): void => {
    const plain = !quoted
    // Unquoted, a variable may stand for several words.
    if (plain && VARIABLE_ALONE.test(word)) word = UNKNOWN + word
    if (word !== '' || quoted) words.push(word)
    if (plain && word === '[[' && words.slice(0, -1).every(before => KEYWORDS.has(before))) test = true
    if (plain && word === ']]') test = false
    if (plain && word === 'in' && words.at(-3) === 'case' && words.slice(0, -3).every(before => KEYWORDS.has(before))) {
      pattern = true
      words = []
      out.commands.push([MARKS.case])
    }
    word = ''
    quoted = false
  }
  const endCommand = (): void => {
    endWord()
    if (words.length > 0) {
      const opened = words.findIndex(word => OPENS.has(word))
      if (opened >= 0 && words.slice(0, opened).every(word => KEYWORDS.has(word))) groups.push(out.commands.length)
      // What follows `}`, `fi` or `done` is about the whole group.
      else if (CLOSES.has(words[0]!)) statements[statements.length - 1] = groups.pop() ?? out.commands.length
      out.commands.push(words)
      if (joint !== '') joints.set(words, joint)
      joint = ''
    }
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
      i = substitution(source, i, out, depth)
      word += UNKNOWN
      continue
    }
    if (c === '$' && /[\w{@*#?!$-]/.test(source[i + 1] ?? '')) { word += UNKNOWN; continue }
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
        out.commands.push(...substitutions(source.slice(i + 2, end), depth + 1).commands)
        i = end + 1
        continue
      }
    }
    if (c === '(' && /^\w+\+?=$/.test(word)) {
      // An array: only substitutions in its elements run.
      const end = closingParen(source, i + 1)
      out.commands.push(...substitutions(source.slice(i + 1, end), depth + 1).commands)
      word += UNKNOWN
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
    if (/[;\n()]/.test(c) || (c === '|' && source[i - 1] !== '>') || (c === '&' && !/[<>]/.test(source[i - 1] ?? '') && source[i + 1] !== '>')) {
      endCommand()
      if (c === '(' || c === ')') out.commands.push([c === '(' ? MARKS.open : MARKS.close])
      if ((c === '&' || c === '|') && source[i - 1] === c) joint = c + c
      const count = out.commands.length
      // `|&` pipes the error output as well.
      if (c === '|' && source[i + 1] === '&') i++
      if (c === '(') statements.push(count)
      else if (c === ')') { if (statements.length > 1) statements.pop() }
      else if (c === '&' && source[i + 1] !== '&' && source[i - 1] !== '&') {
        sent.push(...out.commands.slice(statements.at(-1)).map(words => ({ words, before: count })))
        statements[statements.length - 1] = count
      } else if (c === ';' || c === '\n') statements[statements.length - 1] = count
      if (c === ';' && /[;&]/.test(source[i + 1] ?? '')) {
        // `;;`, `;&` and `;;&` end a branch of a `case`.
        while (/[;&]/.test(source[i + 1] ?? '')) i++
        pattern = true
        out.commands.push([MARKS.branch])
      }
      if (c === '\n' && docs.length > 0) {
        const read = heredocBodies(source, i + 1, docs)
        if (read !== undefined) {
          read.bodies.forEach((body, at) => {
            out.bodies.push(body)
            if (docs[at]!.expands) out.commands.push(...substitutions(body, depth + 1).commands)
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
  const waits = out.commands.findLastIndex(words => stripPrefix(words)[0] === 'wait')
  const background = new Set([...out.background, ...sent.filter(({ before }) => waits < before).map(({ words }) => words)])
  const followed = follow(out.commands, joints)
  return { commands: followed.map(({ words }) => words), bodies: out.bodies,
           background: followed.filter(({ from }) => background.has(from)).map(({ words }) => words) }
}

const VARIABLE_ALONE = new RegExp(`^${UNKNOWN}(?:[A-Za-z_]\\w*|\\{\\w+\\})$`)
const VARIABLE = new RegExp(`${UNKNOWN}+(?:([A-Za-z_]\\w*)|\\{(\\w+)\\})`, 'g')
/** Commands that give variables a value the text does not show, or none. */
const SETS_UNSEEN: ReadonlySet<string> = new Set(['read', 'mapfile', 'readarray', 'unset', 'getopts'])
const DECLARES: ReadonlySet<string> = new Set(['export', 'declare', 'local', 'readonly', 'typeset'])
/** Commands that the rounds of all loops may give. */
const MAX_REPEATED = 4096

/**
 * The commands of {@link parse} with the variables that the text itself sets, and those of a `for` loop once for each
 * value the text shows. A variable set only in a branch, a loop or a group is unknown after it, and so is one that a command
 * after `&&` or `||` (`joints`) may have given another value. `from`: the command as it was read.
 */
function follow(read: readonly string[][], joints: ReadonlyMap<readonly string[], string>): { from: string[]; words: string[] }[] {
  const out: { from: string[]; words: string[] }[] = []
  let variables = new Map<string, string>()
  /** The open subshells, branches and loops: what was set before each, and the names set in it. */
  const open: { readonly before: ReadonlyMap<string, string>; readonly names: Set<string>; readonly shell: boolean }[] = []
  const enter = (shell = false): void => { open.push({ before: new Map(variables), names: new Set(), shell }) }
  const leave = (): void => {
    if (open.at(-1)?.shell === false) for (const name of open.pop()!.names) variables.delete(name)
  }
  /** Every name set so far, and those that hold their value only as long as `&&` goes on. */
  const named = new Set<string>()
  const doubtful = new Set<string>()
  const set = (name: string, held: string, joint?: string): void => {
    for (const block of open) block.names.add(name)
    const changes = joint !== undefined && named.has(name) && variables.get(name) !== held
    named.add(name)
    if (changes && joint === '&&') doubtful.add(name)
    if ((changes && joint === '||') || held.includes(UNKNOWN) || held.length > MAX_VALUE_CHARS) variables.delete(name)
    else variables.set(name, held)
  }
  const value = (word: string): string => word.replace(VARIABLE, (text, name: string | undefined, braced: string | undefined) =>
    variables.get(name ?? braced!) ?? text.replace(/^\0+/, UNKNOWN))
  const values = (word: string): string[] => {
    const text = value(word)
    return word.startsWith(UNKNOWN + UNKNOWN) && !text.startsWith(UNKNOWN) ? text.split(/\s+/).filter(part => part !== '') : [text]
  }
  /** Where each loop ends, once it was looked for. */
  const ends = new Map<number, number>()
  const endOf = (at: number, end: number): number => {
    const known = ends.get(at) ?? loopEnd(read, at, end)
    ends.set(at, known)
    return known
  }
  /** An earlier round of a loop may have changed what it reads first. */
  const forget = (from: number, to: number): void => {
    for (const words of read.slice(from, to)) for (const word of words) variables.delete(/^([A-Za-z_]\w*)\+?=/.exec(word)?.[1] ?? '')
  }
  let left = MAX_REPEATED
  const walk = (start: number, end: number): void => {
    for (let i = start; i < end; i++) {
      const from = read[i]!
      const first = from[0]
      const joint = joints.get(from)
      if (joint !== '&&') {
        for (const name of doubtful) variables.delete(name)
        doubtful.clear()
      }
      if (first === MARKS.open) { enter(true); continue }
      if (first === MARKS.close) {
        while (open.at(-1)?.shell === false) leave()
        variables = new Map(open.pop()?.before ?? variables)
        continue
      }
      if (first === MARKS.case) { enter(); continue }
      let at = 0
      for (; at < from.length && (KEYWORDS.has(from[at]!) || from[at] === MARKS.branch); at++) {
        const word = from[at]!
        if (word === 'if' || word === '{') enter()
        else if (word === 'while' || word === 'until') { enter(); forget(i, endOf(i, end)) }
        else if (word === 'fi' || word === '}' || word === 'done' || word === 'esac') leave()
        else if (word === 'else' || word === 'elif' || word === MARKS.branch) {
          const block = open.at(-1)
          for (const name of block?.names ?? []) {
            const held = block!.before.get(name)
            if (held === undefined) variables.delete(name)
            else variables.set(name, held)
          }
        }
      }
      if (from[at] === 'for') {
        enter()
        const done = endOf(i, end)
        if (from[at + 2] !== 'in') { forget(i, done); continue }
        const name = from[at + 1]!
        const listed = from.slice(at + 3).flatMap(values).flatMap(listValues)
        // Past the bound the commands still count, once.
        const rounds = listed.length > 0 && listed.length * (done - i) <= left ? listed : [UNKNOWN]
        left -= rounds.length * (done - i)
        if (rounds.some(each => each.includes(UNKNOWN))) forget(i, done)
        for (const each of rounds) { set(name, each); walk(i + 1, done) }
        leave()
        i = done
        continue
      }
      const words = stripPrefix(from)
      if (first === MARKS.branch) continue
      if (words.length > 0) out.push({ from, words: words.flatMap(values) })
      if (words.length === 0 || DECLARES.has(words[0]!)) {
        for (const word of from.slice(at)) {
          const given = /^([A-Za-z_]\w*)=([^]*)$/.exec(word)
          if (given !== null) set(given[1]!, value(given[2]!), joint)
        }
      } else if (SETS_UNSEEN.has(words[0]!)) for (const word of words.slice(1)) set(word, UNKNOWN)
      else if (/^[A-Za-z_]\w*\+=/.test(words[0]!)) set(words[0]!.slice(0, words[0]!.indexOf('+')), UNKNOWN)
    }
  }
  walk(0, read.length)
  return out.filter(({ words }) => words.length > 0)
}

/** The index of the `done` that ends the loop at `from`, or `end`. */
function loopEnd(read: readonly string[][], from: number, end: number): number {
  let depth = 0
  for (let i = from; i < end; i++) {
    for (const word of read[i]!) {
      if (word === 'done') { if (--depth === 0) return i }
      else if (word === 'for' || word === 'while' || word === 'until') depth++
      if (!KEYWORDS.has(word)) break
    }
  }
  return end
}

/** The simple commands in a shell text, as words. Commands that a substitution runs count as commands of their own. */
export function shellCommands(text: string): string[][] { return parse(text).commands.map(words => words.map(word => word.replaceAll(UNKNOWN, '$'))) }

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

/** The program a word names, without its folder and its Windows extension. */
export const programOf = (word: string): string => (word.split(/[\\/]/).at(-1) ?? word).replace(/\.(?:exe|cmd|bat|ps1)$/i, '')

/** The Kit command line in `words`, whether run by name or as a Python module; else undefined. */
export function kitArguments(words: readonly string[]): readonly string[] | undefined {
  const named = words.findIndex(word => programOf(word) === 'os-optics-kit')
  if (named >= 0) return words.slice(named + 1)
  const joined = words.indexOf('-mos_optics_kit')
  if (joined >= 0) return words.slice(joined + 1)
  const module = words.indexOf('-m')
  return module >= 0 && words[module + 1] === 'os_optics_kit' ? words.slice(module + 2) : undefined
}

export interface Refusal { readonly code: string; readonly reason: string }

const runsText = (words: readonly string[]): boolean => words.some(word => SHELLS.has(programOf(word)))

/** A job command line, and every one that a shell in it receives as text (`bash -c "..."`). */
function* commandLines(words: readonly string[], depth = 0): Generator<readonly string[]> {
  yield words
  const shell = words.findIndex(word => SHELLS.has(programOf(word)))
  if (shell >= 0) yield* textLines(words.slice(shell + 1).join(' '), false, depth + 1)
}

/** The same for the arguments of a job, which on Windows may start PowerShell. */
const jobLines = (words: readonly string[]): (readonly string[])[] => [...commandLines(words), ...givenLines(words, given => commandLines(given))]

/** The same for a shell text. `pwsh`: PowerShell reads it. */
export function* textLines(text: string, pwsh = false, depth = 0): Generator<readonly string[]> {
  if (pwsh) { yield* powershellLines(text, words => commandLines(words)); return }
  if (depth > MAX_DEPTH) return
  const { commands, bodies } = parse(text.replaceAll('<<<', ' '))
  for (const words of commands) yield* commandLines(words, depth)
  // Text that is piped or fed to a shell runs as well.
  if (!commands.some(runsText)) return
  for (const fed of [...bodies, ...commands.filter(words => words.length > 1 && !runsText(words)).map(words => words.slice(1).join(' ').replace(/\\[nt]/g, '\n'))]) {
    yield* textLines(fed, false, depth + 1)
  }
}

/** The change of the delivery portfolio a command line asks for. {@link UNKNOWN}: the line does not show which command it is. */
function portfolioChange(words: readonly string[]): string | undefined {
  const kit = kitArguments(words)
  const at = kit?.indexOf('portfolio') ?? -1
  if (kit === undefined || at < 0 || !kit.slice(0, at).includes('node')) return undefined
  // Options may come first, with values, so the first word that names a change counts.
  const rest = kit.slice(at + 1)
  return rest.find(word => PORTFOLIO_CHANGES.has(word))
    ?? (rest.some(word => word.includes(UNKNOWN)) && !rest.some(word => Object.hasOwn(KIT_COMMANDS.node.portfolio, word)) ? UNKNOWN : undefined)
}

/** What a shell text or a job command line does with the Kit: nothing, or whether it closes the delivery. */
export function kitUse(command: string | readonly string[], pwsh = false): { readonly closes: boolean } | undefined {
  const lines = typeof command === 'string' ? [...textLines(command, pwsh)] : jobLines(command)
  return lines.some(words => kitArguments(words) !== undefined) ? { closes: lines.some(words => portfolioChange(words) === 'close') } : undefined
}

/** Rules about delivery authority, for shell commands and job command lines alike. */
export function portfolioRefusal(words: readonly string[], owner: boolean): Refusal | undefined { return firstRefusal(jobLines(words), owner) }

function firstRefusal(lines: Iterable<readonly string[]>, owner: boolean): Refusal | undefined {
  for (const words of lines) {
    const refusal = portfolioRule(words, owner)
    if (refusal !== undefined) return refusal
  }
  return undefined
}

function portfolioRule(words: readonly string[], owner: boolean): Refusal | undefined {
  const verb = portfolioChange(words)
  if (verb === UNKNOWN) {
    return { code: 'COMMAND_UNCLEAR', reason: 'The line does not show which portfolio command it runs. Write the command out, without a variable.' }
  }
  if (verb === 'event') {
    return { code: 'HOST_ONLY', reason: 'Only the host records delivery events. Use the portfolio commands for your own changes.' }
  }
  if (!owner && verb !== undefined) {
    return { code: 'OWNER_ONLY', reason: `Only the lead may ${verb} the delivery portfolio. Send the lead your proposal.` }
  }
  return undefined
}

function kitRecords(args: readonly string[]): boolean {
  const [command, ...rest] = args
  if (command === undefined || KIT_RECORDS.has(command)) return true
  // --nm filters declared bands. With --id it evaluates refractive indices and needs a numerical job.
  if (command === 'materials') {
    if (rest.some(word => word.includes(UNKNOWN))) return false
    const options = rest.filter(word => word.startsWith('-')).map(word => word.split('=', 1)[0]!)
    return options.every(option => ['--list', '--nm', '--id', '--offset', '--limit', '-h', '--help'].includes(option))
      && !(options.includes('--id') && options.includes('--nm'))
  }
  const known = command === 'node' ? KIT_NODE : command === 'cases' ? KIT_CASES : undefined
  if (known === undefined) return false
  // The options before a subcommand may have values, so the first word that names a subcommand counts.
  const names = rest.filter(word => !word.startsWith('-'))
  const sub = names.find(word => known.has(word) || word === 'reproduce' || word === 'verify')
  return names.length === 0 || (sub !== undefined && known.has(sub))
}

/** Whether a metered run lets the shell run this command. Anything that may compute goes through a numerical job. */
function meteredCommand(words: readonly string[]): boolean {
  const program = programOf(words[0]!)
  const module = /^python[\d.]*$/.test(program) && (words[1] === '-mos_optics_kit' || (words[1] === '-m' && words[2] === 'os_optics_kit'))
  return program === 'os-optics-kit' || module ? kitRecords(kitArguments(words)!)
    : FILE_PROGRAMS.has(program) && STARTS[program]?.(words.slice(1)) !== true
}

const numericalRoute = (what: string, pwsh = false): Refusal => ({
  code: 'NUMERICAL_ROUTE_REQUIRED',
  reason: `Computation is metered in this run, so the shell only runs basic file commands${pwsh ? ', such as Get-Content, Set-Content, Get-ChildItem and Select-String' : ''}. `
    + `${JSON.stringify(what.slice(0, 60))} is not one of them. Run it with the numerical_job tool.`,
})

/** `set` is no file command in PowerShell: it gives a variable a value that the text does not show. */
const meteredProgram = (words: readonly string[]): boolean => cmdletOf(words) !== 'set' && meteredCommand([cmdletOf(words), ...words.slice(1)])

const POSIX_SHELLS: ReadonlySet<string> = new Set(['bash', 'sh', 'dash', 'zsh', 'ksh'])

/** Whether a Kit command goes on in the background after the shell line has ended, or after that of a shell which the line starts. */
function kitInBackground(text: string, pwsh = false, depth = 0): boolean {
  const usesKit = (lines: Iterable<readonly string[]>): boolean => [...lines].some(line => kitArguments(line) !== undefined)
  if (pwsh) return usesKit(unwaited(text, words => commandLines(words)))
  if (depth > MAX_DEPTH) return false
  const { background, bodies, commands } = parse(text)
  return background.some(words => usesKit(commandLines(words))) || commands.some((words) => {
    const shell = words.findIndex(word => POSIX_SHELLS.has(programOf(word)))
    if (shell < 0) return false
    const option = words.findIndex((word, at) => at > shell && /^-[a-z]*c$/.test(word))
    return (option < 0 ? bodies : words.slice(option + 1, option + 2)).some(given => kitInBackground(given, false, depth + 1))
  })
}

/** The first rule a shell command breaks. */
export function shellRefusal(command: string, options: { owner: boolean; metered: boolean; pwsh?: boolean }): Refusal | undefined {
  const refusal = firstRefusal(textLines(command, options.pwsh), options.owner)
  if (refusal !== undefined) return refusal
  if (options.metered) {
    const other = options.pwsh === true ? notFileCommand(command, meteredProgram) : shellCommands(command).find(words => !meteredCommand(words))?.slice(0, 2).join(' ')
    if (other !== undefined) return numericalRoute(other, options.pwsh)
  }
  return !kitInBackground(command, options.pwsh) ? undefined : { code: 'KIT_IN_BACKGROUND',
    reason: `A Kit command that ${options.pwsh === true ? '`&`, Start-Job or Start-Process sends' : '`&` sends'} to the background is not waited for: it may be stopped when its shell ends, and nobody gets its result. `
      + `Run it without the \`&\`${options.pwsh === true ? ', by its name' : ''} and wait for the call to return.` }
}

/** Kit commands that select or publish a design as it is. */
const SELECTS: ReadonlySet<string> = new Set(['mark', 'unmark', 'verify'])
/** Options of `node commit` that take a value: names and words, and files that go into the record. Any other option is refused. */
const COMMIT_WORDS: ReadonlySet<string> = new Set(['--branch', '--solution', '--parent', '-m', '--message', '--expect-head', '--mark', '--physical-parent', '--architecture'])
const COMMIT_FILES: ReadonlySet<string> = new Set(['--metrics', '--artifact', '--prescription', '--run'])
/**
 * Whether a commit keeps a copy of files that this member cannot have written. It can write Markdown, whatever the text in it, so
 * neither the project nor its evidence may be a Markdown file, a stream or a name that the shell completes.
 */
function commitsWhatExists(args: readonly string[]): boolean {
  const foreign = (path: string): boolean => path !== '' && path !== '-' && !/[*?[\]{}~]|\.md$|(?:^|\/)(?:dev|proc)\//i.test(path)
  const projects: string[] = []
  for (let i = 0; i < args.length; i++) {
    const word = args[i]!
    if (word === '--no-mark' || /^-m./.test(word)) continue
    if (!word.startsWith('-')) { projects.push(word); continue }
    const at = word.startsWith('--') ? word.indexOf('=') : -1
    const name = at < 0 ? word : word.slice(0, at)
    if (!COMMIT_WORDS.has(name) && !COMMIT_FILES.has(name)) return false
    const value = at < 0 ? args[++i] : word.slice(at + 1)
    if (value === undefined || (COMMIT_FILES.has(name) && !foreign(name === '--artifact' ? value.slice(value.indexOf('=') + 1) : value))) return false
  }
  return projects.length === 1 && /\.json$/i.test(projects[0]!) && foreign(projects[0]!)
}
const selects = (args: readonly string[]): boolean => args[0] === 'node'
  && (SELECTS.has(args[1] ?? '') || (args[1] === 'commit' && commitsWhatExists(args.slice(2)))
    || (args[1] === 'portfolio' && args.some(word => word !== 'event' && PORTFOLIO_CHANGES.has(word))))

/** Shortened options that name an output file, which the general lookup rule misses. */
function writesUnseen(words: readonly string[]): boolean {
  const program = programOf(words[0] ?? '')
  if (program === 'sort') return words.some(word => /^--(?:o|com)/.test(word))
  return program === 'git' && words.some(word => /^--ou(?!rs)/.test(word))
}

/**
 * The rule for a member that directs or keeps records and executes nothing: its shell only reads, and the owner's may also
 * select designs that exist.
 */
export function inspectionRefusal(command: string, options: { owner: boolean; pwsh: boolean }): Refusal | undefined {
  const { owner, pwsh } = options
  const refusal = shellRefusal(command, { owner, metered: true, pwsh })
  if (refusal !== undefined && refusal.code !== 'NUMERICAL_ROUTE_REQUIRED') return refusal
  const lookup = (text: string): boolean => readOnlyCommand(text, { pwsh, ...(owner ? { alsoKit: selects } : {}) })
  const commands = pwsh ? readPowerShell(command).map(({ words }) => [cmdletOf(words), ...words.slice(1)]) : shellCommands(command)
  if (refusal === undefined && !commands.some(writesUnseen) && (lookup(command) || (pwsh && onlyReads(command, lookup)))) return undefined
  return { code: 'EXECUTION_RESERVED', reason: options.owner
    ? 'In this run you direct and select, and a post does the work. Your shell only reads files and records, and commits, marks or selects designs that a post made, one plain command each. Delegate the rest.'
    : 'You keep the record of this team. Your shell only reads files and records.' }
}

/** Words of the command trees of the Kit and the Engine. Anything else in a command line, such as a name, is never reported. */
const names = (table: CommandTable): string[] => Object.entries(table).flatMap(([name, sub]) => [name, ...(typeof sub === 'object' ? names(sub) : [])])
const VOCABULARY: ReadonlySet<string> = new Set([...names(KIT_COMMANDS), ...names(ENGINE_COMMANDS),
  ...'resume update describe targets exposures ghosts focal-field freshness arrivals'.split(' ')])

const PROGRAMS: Readonly<Record<string, string>> = { 'os-optics-kit': 'os-optics-kit', os_optics_kit: 'os-optics-kit', 'os-optics': 'os-optics', os_optics: 'os-optics',
  'os-optics-lens': 'os-optics-lens', os_optics_lens: 'os-optics-lens' }

/** The first of {@link launches}. */
export const launched = (command: string | readonly string[], pwsh = false): string[] => launches(command, pwsh)[0]!

/**
 * What a command line starts, in words that are safe to report: `[os-optics-kit, study, imaging, evaluate]` for each different
 * OS Optics command on it, else `[python]` or `[other]`.
 */
export function launches(command: string | readonly string[], pwsh = false): string[][] {
  const lines = typeof command === 'string' ? [...textLines(command, pwsh)] : jobLines(command)
  const found: string[][] = []
  for (const words of lines) {
    const at = words.findIndex((word, i) => Object.hasOwn(PROGRAMS, programOf(word)) && (!word.includes('_') || words[i - 1] === '-m'))
    if (at < 0) continue
    const rest = words.slice(at + 1)
    const end = rest.findIndex(word => !VOCABULARY.has(word))
    found.push([PROGRAMS[programOf(words[at]!)]!, ...rest.slice(0, end < 0 ? undefined : end)])
  }
  // A program that starts another one (`Start-Process os-optics-kit -ArgumentList ...`) stands there with fewer words.
  const starts = (a: readonly string[], b: readonly string[]): boolean => a.every((word, i) => word === b[i])
  const different = found.filter((words, i) => !found.some((other, k) => starts(words, other) && (other.length > words.length || k < i)))
  return different.length > 0 ? different : [[lines.some(words => /^python[\d.]*$/.test(programOf(words[0] ?? ''))) ? 'python' : 'other']]
}
