/**
 * What a managed run refuses in a shell command or a numerical job. These rules stop ordinary mistakes at the tool
 * boundary. They read the command text and are no sandbox: a program can still do what its name does not say.
 */
import { KIT_TREE_COMMANDS, readOnlyCommand } from '../design-binding.ts'
import { commandLines, kitArguments, programOf, shellCommands, textLines } from './shell-parse.ts'

/** Programs that only move, show or compare files. A metered run lets the shell run these and nothing else. */
const FILE_PROGRAMS: ReadonlySet<string> = new Set(['basename', 'cat', 'cd', 'cmp', 'comm', 'cp', 'cut', 'date', 'diff', 'dirname',
  'du', 'echo', 'false', 'file', 'find', 'git', 'grep', 'head', 'jq', 'ln', 'ls', 'mkdir', 'mktemp', 'mv', 'paste', 'printf', 'pwd',
  'readlink', 'realpath', 'rg', 'rm', 'rmdir', 'sed', 'sha256sum', 'sort', 'stat', 'tail', 'tee', 'test', '[', '[[', 'read', 'touch', 'tr', 'tree',
  'true', 'uniq', 'wc', 'which', ':', 'sleep', 'exit', 'set', 'export', 'break', 'chmod', 'continue', 'local', 'return', 'shift', 'type', 'unset', 'wait',
  'md5sum', 'nl', 'seq', 'tac'])
/** Kit commands that keep or read records and compute no optics. `node` and `cases` have rules of their own. */
const KIT_RECORDS: ReadonlySet<string> = new Set(['mode', 'team', 'requirement', 'skills', 'summary', 'compare', 'help', '--help', '-h', '--version', '-V'])
/** `verify` re-reads and validates stored designs. `reproduce` runs the Engine, so it needs a numerical job. */
const KIT_NODE: ReadonlySet<string> = new Set(Object.keys(KIT_TREE_COMMANDS.node).filter(name => name !== 'reproduce'))
const KIT_CASES: ReadonlySet<string> = new Set(['list', 'show', 'copy', 'vocabulary'])
/** Changes to the delivery portfolio, which only the owner may make. `event` is the host's alone. */
const PORTFOLIO_CHANGES: ReadonlySet<string> = new Set(Object.entries(KIT_TREE_COMMANDS.node.portfolio!)
  .filter(([, kind]) => kind === 'write').map(([name]) => name))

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

export interface Refusal { readonly code: string; readonly reason: string }

/** The change of the delivery portfolio a command line asks for. */
function portfolioChange(words: readonly string[]): string | undefined {
  const kit = kitArguments(words)
  const at = kit?.indexOf('portfolio') ?? -1
  if (kit === undefined || at < 0 || !kit.slice(0, at).includes('node')) return undefined
  // Options may come first, with values, so the first word that names a change counts.
  return kit.slice(at + 1).find(word => PORTFOLIO_CHANGES.has(word))
}

/** What a shell text or a job command line does with the Kit: nothing, or whether it closes the delivery. */
export function kitUse(command: string | readonly string[]): { readonly closes: boolean } | undefined {
  const lines = [...typeof command === 'string' ? textLines(command) : commandLines(command)]
  return lines.some(words => kitArguments(words) !== undefined) ? { closes: lines.some(words => portfolioChange(words) === 'close') } : undefined
}

/** Rules about delivery authority, for shell commands and job command lines alike. */
export function portfolioRefusal(words: readonly string[], owner: boolean): Refusal | undefined { return firstRefusal(commandLines(words), owner) }

function firstRefusal(lines: Iterable<readonly string[]>, owner: boolean): Refusal | undefined {
  for (const words of lines) {
    const refusal = portfolioRule(words, owner)
    if (refusal !== undefined) return refusal
  }
  return undefined
}

function portfolioRule(words: readonly string[], owner: boolean): Refusal | undefined {
  const verb = portfolioChange(words)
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
  const known = command === 'node' ? KIT_NODE : command === 'cases' ? KIT_CASES : undefined
  if (known === undefined) return false
  // The options before a subcommand may have values, so the first word that names a subcommand counts.
  const names = rest.filter(word => !word.startsWith('-'))
  const sub = names.find(word => known.has(word) || word === 'reproduce' || word === 'verify')
  return names.length === 0 || (sub !== undefined && known.has(sub))
}

/** Whether a metered run lets the shell run this command. Anything that may compute goes through a numerical job. */
function meteredRefusal(words: readonly string[]): Refusal | undefined {
  const program = programOf(words[0]!)
  const module = /^python[\d.]*$/.test(program) && (words[1] === '-mos_optics_kit' || (words[1] === '-m' && words[2] === 'os_optics_kit'))
  const allowed = program === 'os-optics-kit' || module ? kitRecords(kitArguments(words)!)
    : FILE_PROGRAMS.has(program) && STARTS[program]?.(words.slice(1)) !== true
  return allowed ? undefined : {
    code: 'NUMERICAL_ROUTE_REQUIRED',
    reason: 'Computation is metered in this run, so the shell only runs basic file commands. '
      + `${JSON.stringify(words.slice(0, 2).join(' ').slice(0, 60))} is not one of them. Run it with the numerical_job tool.`,
  }
}

/** The first rule a shell command breaks. */
export function shellRefusal(command: string, options: { owner: boolean; metered: boolean }): Refusal | undefined {
  const refusal = firstRefusal(textLines(command), options.owner)
  if (refusal !== undefined || !options.metered) return refusal
  for (const words of shellCommands(command)) {
    const unmetered = meteredRefusal(words)
    if (unmetered !== undefined) return unmetered
  }
  return undefined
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
    if (word === '--no-mark') continue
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

/** Words that the general lookup rule takes for a request for help or misses as an output file, and that a program does not. */
function writesUnseen(words: readonly string[]): boolean {
  const program = programOf(words[0] ?? '')
  if (program === 'sort') return words.some(word => /^--(?:o|com)/.test(word))
  if (program === 'git') return words.some(word => /^--ou(?!rs)/.test(word))
  const args = kitArguments(words) ?? (Object.hasOwn(PROGRAMS, program) ? words.slice(1) : undefined)
  // Only the word `help` in the first place or an option of its own asks for help. In a title or a message it does not.
  return args !== undefined && args.slice(1).some(word => word !== '-h' && word !== '--help' && /(?:^|\s)(?:-h|--help|--version|help)(?=\s|$)/.test(word))
}

/**
 * The rule for a member that directs or keeps records and executes nothing: its shell only reads, and the owner's may also
 * select designs that exist.
 */
export function inspectionRefusal(command: string, options: { owner: boolean; pwsh: boolean }): Refusal | undefined {
  const refusal = shellRefusal(command, { owner: options.owner, metered: true })
  if (refusal !== undefined && refusal.code !== 'NUMERICAL_ROUTE_REQUIRED') return refusal
  if (refusal === undefined && !shellCommands(command).some(writesUnseen) && readOnlyCommand(command, { pwsh: options.pwsh, ...(options.owner ? { alsoKit: selects } : {}) })) return undefined
  return { code: 'EXECUTION_RESERVED', reason: options.owner
    ? 'In this run you direct and select, and a post does the work. Your shell only reads files and records, and commits, marks or selects designs that a post made, one plain command each. Delegate the rest.'
    : 'You keep the record of this team. Your shell only reads files and records.' }
}

/** Words of the command trees of the Kit and the Engine. Anything else in a command line, such as a name, is never reported. */
const VOCABULARY: ReadonlySet<string> = new Set([...Object.keys(KIT_TREE_COMMANDS), ...Object.values(KIT_TREE_COMMANDS).flatMap(tree =>
  Object.entries(tree).flatMap(([name, sub]) => [name, ...(typeof sub === 'object' ? Object.keys(sub) : [])])),
...('summary edit sweep compare plot report sensitivity tolerance candidates measurements fans field sfr study image mtf field-points optimize architecture zos zoom render '
  + 'present view live import-prescription export modulator cad dfx jobs team mode cases skills contrib figure init run resume inspect aggregate imaging evaluate budget create '
  + 'profile profiles rules metrics validate schema catalog project assembly doctor capabilities layout results surface resolve resolve-parts products native interop workspace '
  + 'update check describe targets exposures ghosts focal-field freshness arrivals paraxial pupil cavity solids example copy list show status').split(' ')])

const PROGRAMS: Readonly<Record<string, string>> = { 'os-optics-kit': 'os-optics-kit', os_optics_kit: 'os-optics-kit', 'os-optics': 'os-optics', os_optics: 'os-optics',
  'os-optics-lens': 'os-optics-lens', os_optics_lens: 'os-optics-lens' }

/** What a command line starts, in words that are safe to report: `[os-optics-kit, study, imaging, evaluate]`, `[python]` or `[other]`. */
export function launched(command: string | readonly string[]): string[] {
  const lines = [...typeof command === 'string' ? textLines(command) : commandLines(command)]
  for (const words of lines) {
    const at = words.findIndex((word, i) => Object.hasOwn(PROGRAMS, programOf(word)) && (!word.includes('_') || words[i - 1] === '-m'))
    if (at < 0) continue
    const rest = words.slice(at + 1)
    const end = rest.findIndex(word => !VOCABULARY.has(word))
    return [PROGRAMS[programOf(words[at]!)]!, ...rest.slice(0, end < 0 ? undefined : end)]
  }
  return [lines.some(words => /^python[\d.]*$/.test(programOf(words[0] ?? ''))) ? 'python' : 'other']
}
