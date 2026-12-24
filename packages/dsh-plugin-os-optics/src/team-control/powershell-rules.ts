/**
 * What the rules of a managed run (shell-rules.ts) know about PowerShell: its commands, which of them only handle files,
 * and which only read. `../powershell-line.ts` reads the text.
 */
import { BLOCK, UNKNOWN, powershellCommands, type PowerShellCommand } from '../powershell-line.ts'
import { base, changedDirectory } from '../command-line.ts'

const list = (names: string): ReadonlySet<string> => new Set(names.trim().split(/\s+/))

/** Cmdlets that move, show, compare or convert files and text, their aliases, and the file programs of Windows. */
const FILE_CMDLETS = list(`
  get-content gc set-content add-content ac clear-content clc out-file tee-object get-childitem gci dir get-item gi new-item ni md copy-item cpi copy
  move-item mi move remove-item ri del erase rd rename-item rni ren get-itemproperty gp set-itemproperty sp test-path resolve-path rvpa convert-path cvpa
  join-path split-path get-location gl set-location sl chdir push-location pushd pop-location popd get-filehash get-acl get-psdrive get-psprovider
  select-string sls select-xml compare-object compare where-object where ? select-object select sort-object group-object group measure-object measure
  foreach-object foreach % get-member gm get-unique gu convertfrom-json convertto-json convertfrom-csv convertto-csv import-csv ipcsv export-csv epcsv
  convertfrom-stringdata convertto-xml test-json format-table ft format-list fl format-wide fw format-custom fc format-hex fhx write-output write write-host
  write-error write-warning write-verbose write-information write-debug out-null out-host oh out-string out-default get-date get-command gcm get-help help
  man get-alias gal get-variable gv get-host get-culture new-guid new-temporaryfile start-sleep clear-host cls clear set-strictmode compress-archive
  expand-archive unblock-file attrib join-string new-object catch switch default findstr more robocopy xcopy chcp`)
/** Cmdlets that only read, beside those `readOnlyCommand` knows. They take script blocks, whose commands are looked at as well. */
const READING = list(`
  get-itemproperty gp convert-path cvpa join-path split-path set-location sl chdir push-location pushd pop-location popd get-acl get-psdrive get-psprovider
  select-xml compare-object compare where-object where ? select-object select sort-object sort group-object group measure-object measure
  foreach-object foreach % get-member gm get-unique gu convertfrom-csv convertto-csv import-csv ipcsv convertfrom-stringdata test-json write write-error
  write-warning write-verbose write-information out-null out-host oh out-default get-date gcm get-help help man get-alias gal get-variable gv get-host get-culture
  format-table ft format-list fl format-wide fw join-string new-guid start-sleep sleep clear-host cls clear set-strictmode catch switch default findstr more chcp break continue`)
/** .NET types that hold, convert or store values. Any other could start a program or compute. */
const TYPES = list(`
  string char bool byte sbyte int int16 int32 int64 long short uint16 uint32 uint64 single double float decimal array object void nullable ref switch datetime
  datetimeoffset timespan guid regex xml version uri convert console environment hashtable ordered psobject pscustomobject stringcomparison stringcomparer stringsplitoptions cultureinfo
  io.file io.path io.directory io.fileinfo io.directoryinfo io.searchoption io.filemode io.fileattributes io.streamreader io.streamwriter text.encoding text.utf8encoding
  text.unicodeencoding text.stringbuilder text.regularexpressions.regex collections.arraylist collections.hashtable collections.generic.list
  collections.generic.dictionary collections.generic.hashset globalization.cultureinfo globalization.numberstyles xml.xmldocument
  parameter cmdletbinding validateset validatenotnullorempty management.automation.pscustomobject`)
/** Methods that change nothing but the value they return. */
const READING_METHODS = list(`
  tostring trim trimstart trimend split replace substring startswith endswith contains indexof lastindexof join padleft padright toupper tolower
  toupperinvariant tolowerinvariant format equals compareto gettype where foreach count containskey isnullorempty isnullorwhitespace parse matches match ismatch
  getfilename getfilenamewithoutextension getextension getdirectoryname combine getfullpath exists readalltext readalllines readlines getenumerator
  round floor ceiling truncate abs min max`)
/** Left sides of an assignment that change a value of this line alone, or how its output is written. */
const OWN_VALUE = /^(?:(?:\[[\w.[\]]+\])?\$\w+(?:\s*,\s*\$\w+)*|\[(?:system\.)?console\]::\w+|\$outputencoding)$/i

/** Programs of PowerShell that run the text or the program they are given. */
const RUNNERS = list('invoke-expression iex start-process saps start cmd powershell pwsh invoke-command icm start-job sajb start-threadjob')
/** The programs of the other shells that do. */
const POSIX_SHELLS = list('bash sh dash zsh ksh wsl env')

/** The name of the program or cmdlet of a command, in lower case. */
export const cmdletOf = (words: readonly string[]): string => base(words[0] ?? '').replace(/\.(?:exe|cmd|bat|ps1)$/, '')
/** Rounding a size for display is no computation, which `[Math]` has otherwise. */
const rounds = (type: string, methods: readonly string[]): boolean => /^(?:system\.)?math$/i.test(type) && methods.every(method => READING_METHODS.has(method))
const typeKnown = (type: string): boolean => TYPES.has(type.replace(/^system\./i, '').toLowerCase())
/** Windows takes the name of a program in any case. */
const program = (word: string): string => /(?:^|[\\/])os-optics(?:-kit|-lens)?(?:\.(?:exe|cmd|bat|ps1))?$/i.test(word) ? word.toLowerCase() : word

/** The commands and values of a PowerShell text. `variables`: what is known before it (`home`). */
export function readPowerShell(text: string, folder = UNKNOWN, variables: Readonly<Record<string, string>> = {}): PowerShellCommand[] {
  const out: PowerShellCommand[] = []
  const state = { folder, variables: new Map(Object.entries(variables)) }
  powershellCommands(text, state, (command) => {
    out.push({ ...command, words: command.words.map(program) })
    const to = command.expression || command.keyword ? undefined : changedDirectory(command.words)
    if (to !== undefined) state.folder = to.includes(UNKNOWN) ? UNKNOWN : /^(?:[\\/]|[a-z]:)/i.test(to) ? to : state.folder === UNKNOWN ? UNKNOWN : `${state.folder}/${to}`
  })
  return out
}

const names = (command: PowerShellCommand): boolean => !command.expression && !command.keyword

/** The text a program of {@link RUNNERS} runs. */
function givenText(words: readonly string[]): string {
  const rest = words.slice(1)
  const option = (pattern: RegExp): number => rest.findIndex(word => pattern.test(word))
  switch (cmdletOf(words)) {
    case 'powershell': case 'pwsh': {
      const encoded = option(/^[-/]e(?:c|n\w*)?$/i)
      if (encoded >= 0) return Buffer.from(rest[encoded + 1] ?? '', 'base64').toString('utf16le')
      let at = option(/^[-/]c(?:o\w*)?$/i) + 1
      // Without `-Command` the command follows the other options, some of which have a value.
      if (at === 0) while (/^[-/]/.test(rest[at] ?? '')) at += /^[-/](?:no\w*|sta|mta|i|interactive|l|login)$/i.test(rest[at]!) ? 1 : 2
      return rest.slice(at).join(' ')
    }
    case 'cmd': return rest.slice(option(/^\/[ck]$/i) + 1).join(' ')
    // `Start-Process prog -ArgumentList 'a','b'`
    case 'start-process': case 'saps': case 'start':
      return rest.filter(word => !/^-(?:filepath|argumentlist|args|wait|nonewwindow|passthru)$/i.test(word)).join(' ').replaceAll(',', ' ')
    default: return rest.join(' ').replace(/^-c\w*\s/i, '')
  }
}

type Posix = (words: readonly string[]) => Iterable<readonly string[]>
/** The command lines in the text that a program's arguments hand to PowerShell or `cmd`, if they do. */
export function givenLines(words: readonly string[], posix: Posix): (readonly string[])[] {
  const at = words.findIndex(word => /^(?:powershell|pwsh|cmd)(?:\.exe)?$/.test(base(word)))
  return at < 0 ? [] : powershellLines(givenText(words.slice(at)), posix)
}

/**
 * The command lines of a PowerShell text, as words, with those in the text that another shell in it is given (`iex "..."`,
 * `cmd /c ...`, `'...' | powershell -Command -`). `posix` reads the text for a shell like `bash`.
 */
export function powershellLines(text: string, posix: Posix, seen = new Set<string>()): (readonly string[])[] {
  if (seen.has(text)) return []
  seen.add(text)
  const commands = readPowerShell(text)
  const out: (readonly string[])[] = []
  const runs = (command: PowerShellCommand): boolean => names(command) && (RUNNERS.has(cmdletOf(command.words)) || POSIX_SHELLS.has(cmdletOf(command.words)))
  for (const command of commands.filter(names)) {
    const { words } = command
    if (POSIX_SHELLS.has(cmdletOf(words))) { out.push(...posix([base(words[0]!), ...words.slice(1)])); continue }
    out.push(words)
    if (!RUNNERS.has(cmdletOf(words))) continue
    out.push(...powershellLines(givenText(words), posix, seen))
    // `Start-Process prog -ArgumentList @('a','b')`, or the list in a variable.
    if (words.some(word => word.includes(UNKNOWN))) out.push([...words, ...commands.filter(each => each.expression).flatMap(each => each.words.join(' ').split(/[\s,]+/))])
  }
  // Text that is piped to a shell, or made a script block, runs as well.
  if (commands.some(each => runs(each) || each.types.some(type => type.endsWith('scriptblock')) || each.methods.includes('invokescript'))) {
    for (const command of commands.filter(each => !runs(each) && !each.keyword)) {
      out.push(...powershellLines(command.words.slice(command.expression ? 0 : 1).join(' '), posix, seen))
    }
  }
  return out
}

/**
 * The command lines that a PowerShell text starts beside itself and does not wait for: `... &`, `Start-Job { ... }` and
 * `Start-Process` without `-Wait`.
 */
export function unwaited(text: string, posix: Posix): (readonly string[])[] {
  const commands = readPowerShell(text)
  return commands.flatMap((command, i) => {
    const { background, words, starts, ends } = command
    const later = commands.slice(i + 1)
    const name = names(command) ? cmdletOf(words) : ''
    if (/^(?:start-process|saps|start)$/.test(name)) {
      if (words.some(word => /^-wa/i.test(word)) || later.some(each => each.methods.includes('waitforexit') || /^(?:wait-process|wjb)$/.test(cmdletOf(each.words)))) return []
      return [words, ...powershellLines(givenText(words), posix)]
    }
    const job = /^(?:start-job|sajb|start-threadjob)$/.test(name)
    if ((!background && !job) || later.some(each => /^(?:wait-job|wjb|receive-job|rcjb)$/.test(cmdletOf(each.words)))) return []
    return [words, ...job ? commands.filter(each => each.starts[0]! > starts[0]! && each.starts[0]! < ends.at(-1)!).map(each => each.words) : []]
  })
}

/**
 * The first part of a PowerShell text that is no file command, as the text has it. `known` decides about the programs that
 * are the same in every shell (`git`, `rg`, the Kit) and gets their words.
 */
export function notFileCommand(text: string, known: (words: readonly string[]) => boolean): string | undefined {
  // Its methods run text as commands.
  const engine = /\$\{?ExecutionContext\b/i.exec(text)
  if (engine !== null) return engine[0]
  for (const command of readPowerShell(text)) {
    if (command.keyword) continue
    const { words } = command
    const type = command.types.find(name => !typeKnown(name) && !rounds(name, command.methods))
    if (type !== undefined) return `[${type}]`
    // `$function:ls = ...` gives a name of a command another meaning.
    if (/\$\{?(?:function|alias):/i.test(command.sets ?? '')) return command.sets
    if (command.expression) continue
    const cmdlet = FILE_CMDLETS.has(cmdletOf(words)) && !/[\\/]/.test(words[0]!)
    if (!(cmdlet || known(words)) || !keepsNames(words, command.targets)) {
      return text.slice(command.starts[0], command.ends[Math.min(1, words.length - 1)])
    }
  }
  return undefined
}

/** Whether a cmdlet leaves the names of commands alone (`Set-Content function:ls ...`), and makes only known objects. */
function keepsNames(words: readonly string[], targets: readonly string[]): boolean {
  if (/^(?:git|os-optics-kit)$/.test(cmdletOf(words))) return true
  if (cmdletOf(words) === 'new-object') {
    const type = words.slice(1).find(word => !/^-t\w*$/i.test(word)) ?? ''
    return typeKnown(type.replace(/[([][^]*$/, ''))
  }
  // These take text, which may look like it.
  if (/^(?:select-string|sls|write-\w+|write|echo|rg|grep|findstr)$/.test(cmdletOf(words))) words = []
  return ![...words, ...targets].some(word => /^(?:-\w+:)?(?:[\w.\\]+::)?(?:alias|function|variable):(?!\s)/i.test(word))
}

/**
 * Whether a PowerShell text only reads. `lookup` decides about a single command that is written out plainly, which
 * {@link READING} does not know.
 */
export function onlyReads(text: string, lookup: (command: string) => boolean): boolean {
  return readPowerShell(text).every((command) => {
    const { words, methods, sets, targets, types } = command
    // `[IO.File]::Replace(...)` and `[IO.StreamWriter]'a.txt'` write.
    if (types.some(type => type.endsWith('io.streamwriter') || (type.endsWith('io.file') && methods.includes('replace')))) return false
    if (!targets.every(target => /^(?:nul)?$/i.test(target)) || !methods.every(method => READING_METHODS.has(method))) return false
    if (sets !== undefined && !OWN_VALUE.test(sets)) return false
    if (command.expression || command.keyword) return true
    const name = cmdletOf(words)
    // `ForEach-Object Delete` calls that method.
    if (/^(?:foreach-object|foreach|%)$/.test(name)) return words.slice(1).every(word => word === BLOCK || /^-(?:begin|process|end)$/i.test(word))
    // Outside Windows `sort` is the program, which can write a file.
    if (READING.has(name) && words[0]!.toLowerCase() === name) return name !== 'sort' || !words.some(word => /^-[-o]/.test(word))
    // A word that the text does not show stands there as a variable.
    return lookup(words.map((word, at) => word.includes(UNKNOWN) ? '$_' : at === 0 && /^[\w.-]+$/.test(word) ? word : `'${word.replaceAll("'", "''")}'`).join(' '))
  })
}
