/**
 * What a managed run refuses in a shell command or a numerical job. These rules stop ordinary mistakes at the tool
 * boundary. They read the command text and are no sandbox: a program can still do what its name does not say.
 */

/** Programs that only move, show or compare files. A metered run lets the shell run these and nothing else. */
const FILE_PROGRAMS: ReadonlySet<string> = new Set(['basename', 'cat', 'cd', 'cmp', 'comm', 'cp', 'cut', 'date', 'diff', 'dirname',
  'du', 'echo', 'false', 'file', 'find', 'git', 'grep', 'head', 'jq', 'ln', 'ls', 'mkdir', 'mktemp', 'mv', 'paste', 'printf', 'pwd',
  'readlink', 'realpath', 'rg', 'rm', 'rmdir', 'sed', 'sha256sum', 'sort', 'stat', 'tail', 'tee', 'test', '[', '[[', 'read', 'touch', 'tr', 'tree',
  'true', 'uniq', 'wc', 'which', ':', 'sleep', 'exit', 'set', 'export'])
/** Kit commands that keep records and compute no optics. */
const KIT_RECORDS: ReadonlySet<string> = new Set(['node', 'mode', 'team', 'requirement', 'skill', 'help', '--help', '-h', '--version'])
const KEYWORDS: ReadonlySet<string> = new Set(['if', 'then', 'elif', 'else', 'fi', 'do', 'done', 'while', 'until', 'time', '!', '{', '}'])
/** Changes to the delivery portfolio, which only the owner may make. */
const PORTFOLIO_CHANGES: ReadonlySet<string> = new Set(['init', 'add', 'remove', 'replace', 'restore', 'close', 'export'])

/** Drop here-document bodies: they are data for the program that reads them, and that program is checked itself. */
function withoutHeredocs(command: string): string {
  const out: string[] = []
  const open: { tag: string; tabs: boolean }[] = []
  for (const line of command.split('\n')) {
    const current = open[0]
    if (current !== undefined) {
      if ((current.tabs ? line.replace(/^\t+/, '') : line) === current.tag) open.shift()
      continue
    }
    for (const hit of line.matchAll(/(?<!<)<<(-?)\s*(["']?)([A-Za-z_][A-Za-z0-9_]*)\2/g)) open.push({ tag: hit[3]!, tabs: hit[1] === '-' })
    out.push(line)
  }
  return out.join('\n')
}

function closingBacktick(source: string, from: number): number {
  for (let i = from; i < source.length; i++) {
    if (source[i] === '\\') i++
    else if (source[i] === '`') return i
  }
  return source.length
}

/** The index of the parenthesis that closes one opened just before `from`; quoted parentheses do not count. */
function closingParen(source: string, from: number): number {
  let depth = 1
  let quote = ''
  for (let i = from; i < source.length; i++) {
    const c = source[i]!
    if (c === '\\' && quote !== "'") i++
    else if (quote !== '') { if (c === quote) quote = '' }
    else if (c === "'" || c === '"') quote = c
    else if (c === '(') depth++
    else if (c === ')' && --depth === 0) return i
  }
  return source.length
}

/** The simple commands in a shell text, as words. Command substitutions count as commands of their own. */
export function shellCommands(text: string): string[][] {
  const commands: string[][] = []
  let words: string[] = []
  let word = ''
  let quoted = false
  let quote = ''
  const endWord = (): void => {
    if (word !== '' || quoted) words.push(word)
    word = ''
    quoted = false
  }
  const endCommand = (): void => {
    endWord()
    if (words.length > 0) commands.push(words)
    words = []
  }
  const source = withoutHeredocs(text)
  for (let i = 0; i < source.length; i++) {
    const c = source[i]!
    if (quote === "'") {
      if (c === "'") quote = ''
      else word += c
      continue
    }
    if (c === '\\') {
      if (source[i + 1] !== '\n') word += source[i + 1] ?? ''
      i++
      continue
    }
    if (c === '`' || (c === '$' && source[i + 1] === '(')) {
      const end = c === '`' ? closingBacktick(source, i + 1) : closingParen(source, i + 2)
      const inner = source.slice(c === '`' ? i + 1 : i + 2, end)
      // `$((...))` is arithmetic, not a command.
      if (!(c === '$' && inner.startsWith('('))) commands.push(...shellCommands(inner))
      word += '$'
      i = end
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
    if (/[;\n()]/.test(c) || c === '|' || (c === '&' && source[i - 1] !== '>' && source[i + 1] !== '>')) { endCommand(); continue }
    if (/\s/.test(c)) { endWord(); continue }
    word += c
  }
  endCommand()
  return commands.map(stripPrefix).filter(command => command.length > 0)
}

/** Without leading keywords, assignments and redirections, and without the header of a `for` loop. */
function stripPrefix(words: string[]): string[] {
  let at = 0
  while (at < words.length) {
    const word = words[at]!
    if (word === 'for' || word === 'case') return []
    if (KEYWORDS.has(word) || /^[A-Za-z_][A-Za-z0-9_]*=/.test(word)) { at++; continue }
    const redirect = /^\d*(?:>>?|<)(.*)$/.exec(word)
    if (redirect === null) break
    at += redirect[1] === '' ? 2 : 1
  }
  return words.slice(at)
}

const programOf = (word: string): string => (word.split(/[\\/]/).at(-1) ?? word).replace(/\.(?:exe|cmd|bat)$/i, '')

/** The Kit command line in `words`, whether run by name or as a Python module; else undefined. */
export function kitArguments(words: readonly string[]): readonly string[] | undefined {
  const named = words.findIndex(word => programOf(word) === 'os-optics-kit')
  if (named >= 0) return words.slice(named + 1)
  const module = words.indexOf('-m')
  return module >= 0 && words[module + 1] === 'os_optics_kit' ? words.slice(module + 2) : undefined
}

export interface Refusal { readonly code: string; readonly reason: string }

/** Rules about delivery authority, for shell commands and job command lines alike. */
export function portfolioRefusal(words: readonly string[], owner: boolean): Refusal | undefined {
  const kit = kitArguments(words)
  if (kit === undefined) return undefined
  const at = kit.indexOf('portfolio')
  if (at < 0 || !kit.slice(0, at).includes('node')) return undefined
  const verb = kit.slice(at + 1).find(word => !word.startsWith('-'))
  if (verb === 'event') {
    return { code: 'HOST_ONLY', reason: 'Only the host records delivery events. Use the portfolio commands for your own changes.' }
  }
  if (!owner && verb !== undefined && PORTFOLIO_CHANGES.has(verb)) {
    return { code: 'OWNER_ONLY', reason: `Only the lead may ${verb} the delivery portfolio. Send the lead your proposal.` }
  }
  return undefined
}

/** Whether a metered run lets the shell run this command. Anything that may compute goes through a numerical job. */
function meteredRefusal(words: readonly string[]): Refusal | undefined {
  const program = programOf(words[0]!)
  const kit = program === 'os-optics-kit' ? words[1] : undefined
  const allowed = program === 'os-optics-kit' ? kit === undefined || KIT_RECORDS.has(kit)
    : FILE_PROGRAMS.has(program) && !(program === 'find' && words.some(word => /^-(?:exec|execdir|ok|okdir)$/.test(word)))
  return allowed ? undefined : {
    code: 'NUMERICAL_ROUTE_REQUIRED',
    reason: `Computation is metered in this run, so ${JSON.stringify(program.slice(0, 40))} cannot run in the shell. Run it with the numerical_job tool.`,
  }
}

/** The first rule a shell command breaks. */
export function shellRefusal(command: string, options: { owner: boolean; metered: boolean }): Refusal | undefined {
  for (const words of shellCommands(command)) {
    const refusal = portfolioRefusal(words, options.owner) ?? (options.metered ? meteredRefusal(words) : undefined)
    if (refusal !== undefined) return refusal
  }
  return undefined
}
