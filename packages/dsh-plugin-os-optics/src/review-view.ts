/**
 * The frozen view of a review opened with `team review start --inputs DIR`, given to its reviewer.
 *
 * The Kit freezes the brief and the inputs in `<review>/initial-*` and, after the first judgement, the team's records in
 * `<review>/history-*`. Its prompt names neither ("Read brief-initial.md in the supplied view."). The team observer finds
 * the review in the team record, runs the reviewer in `<review>/inbox` and tells it where its view is (`viewText`).
 * Until the final judgement `viewDenial` refuses calls that name the rest of the workspace or the team's records.
 * These rules read the text of a call. They are no sandbox: a program can still open a file its command does not name.
 */
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { insideFolder, realExisting } from './design-binding.ts'
import { DESIGN_TOOL, REQUIREMENT_TOOL } from './design-binding-contract.ts'
import { changedDirectory, commandText } from './command-line.ts'
import { UNKNOWN } from './powershell-line.ts'
import { cmdletOf, readPowerShell } from './team-control/powershell-rules.ts'
import { kitArguments, parse, programOf, textLines } from './team-control/shell-rules.ts'

/** The source kind of the notice that tells a reviewer where its view is. */
export const REVIEW_VIEW_KIND = 'os-optics-review-view'
/** The reviewer's own folder in the review's folder: the Kit's place for the judgements a host stages. */
export const INBOX = 'inbox'
const BRIEF = 'brief-initial.md'
const SUPPLIED = /\bbrief-initial\.md in the supplied view\b/
const VIEW_PATH = /\.os-optics\/(?:designs\/[^/\s]+\/)?team\/reviews\/(R\d+)\/initial-[^/\s]+(?=\/brief-initial\.md)/

/** A review as the team record has it. */
export interface RecordedReview {
  readonly kind: string
  readonly stages: ReadonlySet<string>
  /** Its frozen views, relative to the workspace: the first, then the history once it is released. */
  readonly views: readonly string[]
}

/** The prompt that names the view of one review. */
const promptFor = (id: string, view: string): string => `Read ${view}/${BRIEF} (review ${id}) and follow it.`

/**
 * The review whose frozen view a prompt hands over, as the team record has it: undefined when it hands over none, else the
 * review and its brief, or why the record does not settle it. `own` tells which reviews a prompt without a name may mean.
 */
export function viewOf(prompt: string, reviews: ReadonlyMap<string, RecordedReview>, own: (id: string) => boolean):
{ readonly id: string; readonly brief: string } | { readonly code: string; readonly reason: string } | undefined {
  const path = VIEW_PATH.exec(prompt.replace(/\\/g, '/'))
  if (path === null && !SUPPLIED.test(prompt)) return undefined
  const open = new Map([...reviews].filter(([, review]) => review.views.length > 0 && !review.stages.has('final')))
  const mine = [...open.keys()].filter(own)
  // Only "review R1" names a review: a bare R1 may be a lens radius.
  const named = path !== null ? [path[1]!] : [...new Set([...prompt.matchAll(/\breview\s+(R\d+)\b/gi)].map(match => match[1]!))].filter(id => reviews.has(id))
  const [id, ...others] = named.length > 0 ? named : mine
  const view = id === undefined || others.length > 0 ? undefined : open.get(id)?.views[0]
  if (view !== undefined && (path === null || path[0] === view)) return { id: id!, brief: `${view}/${BRIEF}` }
  const list = mine.map(each => `\`${promptFor(each, open.get(each)!.views[0]!)}\``).join(' or ')
  if (others.length > 0) return { code: 'REVIEW_VIEW_AMBIGUOUS', reason: `This prompt does not say which review it means. Call again with one of these prompts: ${list}.` }
  return { code: 'REVIEW_VIEW_UNKNOWN', reason: 'The team record has no unfinished review with the frozen view this prompt means. '
    + (mine.length > 0 ? `Call again with: ${list}.` : 'Open one with `os-optics-kit team review start optical|mission --inputs DIR` and pass the prompt it returns.') }
}

/** Where one reviewer works. All folders are absolute. */
export interface ReviewMount {
  readonly id: string
  readonly kind: string
  readonly workspace: string
  readonly views: readonly string[]
  readonly inbox: string
  /** Its first judgement is submitted. */
  readonly judged: boolean
}

export function mountOf(id: string, review: RecordedReview, workspace: string): ReviewMount {
  const views = review.views.map(view => resolve(workspace, view))
  return { id, kind: review.kind, workspace, views, inbox: join(views[0]!, '..', INBOX), judged: review.stages.has('initial') }
}

/** What the reviewer is told beside the Kit's prompt. */
export function viewText(mount: ReviewMount): string {
  const slash = (path: string): string => path.replace(/\\/g, '/')
  const view = slash(mount.views.at(0)!)
  return [
    `OS Optics: you are the reviewer of ${mount.kind} review ${mount.id}. Its supplied view is ${view}: read ${view}/${BRIEF}, then the files under ${view}/inputs/.`,
    `- Your shell commands and relative paths run in ${slash(mount.inbox)}. This holds whatever working folder the session context names. Leave the shell workdir out, `
      + 'write your judgement and scratch files there, and write nothing into the view.',
    `- After your initial judgement, \`os-optics-kit team review history ${mount.id}\` answers with your second view. Paths the Kit prints start at ${slash(mount.workspace)}.`,
    '- Until your final judgement, the rest of the workspace and the team\'s records are refused. If evidence is missing from the view, say so in the judgement.',
  ].join('\n')
}

const PATH_KEYS = ['file_path', 'path', 'root'] as const
/** Programs that take a here-document as data, not as code. */
const DATA_PROGRAMS: ReadonlySet<string> = new Set(['cat', 'tee', 'cd', 'echo', 'printf', 'ls', 'mkdir', 'test', 'wc', 'os-optics-kit'])
const DATA_CMDLETS: ReadonlySet<string> = new Set([...DATA_PROGRAMS, 'set-content', 'add-content', 'out-file', 'tee-object', 'get-content', 'gc', 'type', 'get-childitem', 'gci', 'dir',
  'new-item', 'ni', 'md', 'test-path', 'set-location', 'sl', 'write-output', 'write-host', 'out-null', 'measure-object', 'select-object'])
const END = String.raw`[^\s'"\x60;|&()<>,]*`
const PARENT = new RegExp(String.raw`(?:^|[\s'"=(,:[{])(\.\.(?:/${END})?)(?![.\w])`, 'g')

/** Why a call of the reviewer reaches past its view, or undefined. */
export function viewDenial(tool: string, args: unknown, mount: ReviewMount): string | undefined {
  const refuse = (what: string): string => `Review ${mount.id} judges its frozen view only: ${what}. Until your final judgement, read `
    + `${mount.views.join(' and ')} and work in ${mount.inbox} (your commands already run there). State missing evidence in the judgement.`
  const allowed = [...mount.views, mount.inbox].map(folder => realExisting(folder))
  const workspace = realExisting(mount.workspace)
  /** Whether a path is in the workspace, or holds it, and is not the reviewer's. */
  const live = (path: string, base = mount.inbox): boolean => {
    const target = realExisting(resolve(base, path))
    return !allowed.some(folder => insideFolder(folder, target)) && (insideFolder(workspace, target) || insideFolder(target, workspace))
  }
  const record = (args ?? {}) as Record<string, unknown>
  if (tool === REQUIREMENT_TOOL || tool === DESIGN_TOOL || tool.startsWith('team_task_')) return refuse(`${tool} shows the team's records`)
  for (const key of tool === 'glob' ? [...PATH_KEYS, 'pattern'] : PATH_KEYS) {
    const value = record[key]
    // The fixed part of a glob pattern says where it searches.
    if (typeof value === 'string' && live(key === 'pattern' ? value.replace(/[*?[{][^]*$/, '') : value)) return refuse(`${value} is outside it`)
  }
  if (typeof record.command !== 'string') return undefined
  if (typeof record.workdir === 'string' && !['', '.'].includes(record.workdir.trim())) return refuse('leave the workdir out')
  const pwsh = tool === 'pwsh'
  // In bash a backslash before a blank or a parenthesis is no folder but part of the name.
  const command = pwsh || process.platform === 'win32' ? record.command.replace(pwsh ? /\\/g : /\\(?![\s()])/g, '/').replace(/\$(?:env:(?:HOME|USERPROFILE)\b|\{env:(?:HOME|USERPROFILE)\})/gi, () => '$HOME') : record.command
  if (/\bDSH_OSO_DESIGN_|\bOLDPWD\b/.test(command)) return refuse('the command asks for the project\'s own folder')

  // PowerShell's paths also stand in values (`'../a' | Get-Content`) and redirections.
  const read = pwsh ? readPowerShell(command, mount.inbox, { home: homedir() }) : []
  // A lone slash in a value or a search pattern is a division, a separator or an escape (`-split '\.'`, `.Replace('\', '/')`), no folder.
  const paths = (words: readonly string[], value: boolean): string[] => words.flatMap(word => word.replaceAll(UNKNOWN, '$').split(','))
    .filter(word => !((value || /^(?:select-string|sls)$/.test(cmdletOf(words))) && /^\/[/.]*$/.test(word)))
  const lines = pwsh ? [...[...textLines(command, true)].map(words => paths(words, false)),
    ...read.flatMap(({ words, targets, expression }) => [paths(words, expression), paths(['>', ...targets], false)])] : [...textLines(command)].map(words => words.map(word => word.replaceAll(UNKNOWN, '$')))
  const bases = [mount.inbox]
  const open = (path: string): boolean => bases.some(base => !live(path, base))
  const expand = (word: string): string => word.replace(/^~(?=\/|$)|\$HOME\b|\$\{HOME\}/g, () => homedir()).replace(/\$PWD\b|\$\{PWD\}/g, () => mount.inbox)
  for (const words of lines) {
    if ((pwsh ? cmdletOf(words) : programOf(words[0] ?? '')) === 'git') return refuse('git shows the project\'s history')
    const kit = kitArguments(words)
    if (kit !== undefined && !kitAllowed(kit, mount)) return refuse(`\`os-optics-kit ${kit.slice(0, 3).join(' ')}\` reads the project's or the team's records`)
    for (const [at, word] of words.entries()) {
      const path = expand(word.replace(/^(?:--?[\w-]+=|\d*(?:>>?|<))/, ''))
      const enters = pwsh ? word === changedDirectory(words) : at === 1 && words[0] === 'cd'
      // Quoted code holds blanks too, but it does not begin as a path does.
      if (!(enters || /^(?:\.{0,2}|[A-Za-z]:)\/[^\n]*$/.test(path)) && (/[\s'"()]/.test(path) || !/^\.\.?$|\//.test(path))) continue
      if (!open(path)) return refuse(`${path} is outside it`)
      if (enters) bases.push(resolve(bases.at(-1)!, path))
    }
  }
  // Paths inside quoted code, loops and here-documents. The text of a document that is only written to a file, such as
  // the judgement, may name any path.
  const { commands, bodies } = pwsh ? { commands: [], bodies: [] } : parse(command)
  const code = pwsh ? read.every(each => each.expression || each.keyword || DATA_CMDLETS.has(cmdletOf(each.words))) ? commandText(command, true) : command
    : commands.every(words => DATA_PROGRAMS.has(programOf(words[0]!))) ? bodies.reduce((rest, body) => rest.replace(body, () => ''), command) : command
  // The workspace's own path may hold blanks, and Windows takes it in any case.
  const root = mount.workspace.replace(/\\/g, '/').replace(/[.*+?^${}()|[\]]/g, '\\$&')
  for (const [path] of code.matchAll(new RegExp(root + END, process.platform === 'win32' ? 'gi' : 'g'))) if (live(path)) return refuse(`${path} is outside it`)
  for (const [, path] of code.matchAll(PARENT)) if (!open(path!)) return refuse(`${path} is outside it`)
  return undefined
}

/** The Kit's commands that read or write its records are the reviewer's only for its own review. */
function kitAllowed(args: readonly string[], mount: ReviewMount): boolean {
  const [command, action, step] = args.filter(word => !word.startsWith('-'))
  if (args.includes('--help') || args.includes('-h')) return true
  if (command === 'node' || command === 'requirement') return false
  if (command !== 'team' || action === 'role') return true
  return action === 'review' && args.includes(mount.id)
    && (step === 'submit' || (step === 'history' && mount.judged && !args.some(word => word.startsWith('--inputs'))))
}
