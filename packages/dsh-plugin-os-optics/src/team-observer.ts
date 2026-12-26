/**
 * Team observer: who actually does the design work, and whether its reviews are independent.
 *
 * The lead's prompt tells it to organise a team when a design turns out large, but a model can keep working alone and
 * still call its own checks "reviews". This module watches what the agents actually do and keeps three promises,
 * without step, time or agent-count thresholds:
 *
 * 1. **One organisation checkpoint per conversation.** Shell calls that did their work (exit 0, or a finished
 *    calculation that missed its requirement) are classified into design signals (`classify`): a second solution or
 *    a Kit route, an evaluation criterion or an optimisation/study run, an optimisation whose requirement is still
 *    unmet, manufacturing work (tolerance, sensitivity, DFX, CAD export), and
 *    the terminal `outcome.py write`. A help request and a catalog or lens lookup (`candidates`, `os-optics-lens`)
 *    are no signal: a quick catalog check is made of them (kit#216). At the root lead's first non-terminal
 *    signal, in Autonomous mode, the lead gets ONE notice (source kind `os-optics-team-checkpoint`) naming the signal
 *    and asking it to decide now: delegate, commission independent reviews from fresh staff, or continue alone and
 *    record why. Helpers never get it; User-Directed mode and other presets get none. The notice is found again in
 *    the root Session's own events after a restart, so it never repeats.
 * 2. **One delivery review check per outcome.** When the root lead writes `deliverable/outcome.json` (bound: in its
 *    working copy's folder, the binding's `dir`; unbound: the call's folder) and its `review`
 *    block (outcome schema v2) says UNREVIEWED or PARTIAL, the lead gets one notice (`os-optics-review-check`) per
 *    outcome file content, at most two per conversation: commission the missing reviews, or finish and state the
 *    unreviewed scope apart from the physical results. This check itself starts nothing.
 * 3. **Bound helpers stay single.** A helper whose prompt carries a Kit brief (`.os-optics/team/briefs/...` or
 *    `.os-optics/team/reviews/RN/brief-initial.md`) is bound to that Kit task or review. A second dispatch of the same
 *    brief is refused while the first helper is running or has work queued (`send_message` reaches it), and refused
 *    once while it is idle or cold without a recorded end (then allowed, so the lead keeps authority). A review brief
 *    must go to a fresh `os-optics-staff` helper, never through `subagent_fork`. When a bound helper fails, its
 *    starter gets one notice (`os-optics-team-child-failed`): the mandate stays open. Before a review helper submits
 *    its first judgement it cannot read the team's records through the file tools or name them in a shell command, so
 *    it judges the design first. That is a guard against accidental anchoring, not a sandbox: a shell command can
 *    still reach any file.
 *    The reviewer of a review opened with `--inputs` works beside its frozen view instead (`review-view.ts`).
 *
 * 4. **One host-started review when the checkpoint is ignored.** In Autonomous mode, when the root lead got the
 *    checkpoint, made no decision (no helper, no Kit task or review, no in-flight dispatch, no
 *    `team ledger add strategy`) and then does further costly work (another non-terminal signal once
 *    `CORRECTIVE_GRACE_STEPS` lead steps completed after the checkpoint step, so the lead has time to organise, and
 *    not while the design's last evaluation missed its own targets, `targetsVerdict`; or, without waiting, it is
 *    about to write the outcome), the host starts ONE independent optical review itself,
 *    through the same paths a lead would use: the
 *    Kit (`os-optics-kit team init --text <the user's first message, verbatim>` when there is no team record, then
 *    `team review start optical`, run in the conversation's workspace with the lead's attested identity; in the
 *    packaged app always its own Kit, never one found on PATH: `resolveKitCommand`) and the
 *    runtime's own subagent service (one fresh `os-optics-staff` child of the lead, the Kit's prompt verbatim, its
 *    result delivered to the lead). The lead gets one notice (`os-optics-team-corrective`) naming what was started
 *    and why; it keeps strategic control. When that is impossible (no Kit, a Kit refusal, no user brief, no staff
 *    preset, no capacity, a runtime refusal) nothing is started and the notice names the concrete reason instead. At
 *    most one attempt per conversation, never retried, and the notice is found again after a restart (the grace's
 *    steps are counted again from the root Session's stored `step/start` events after its checkpoint).
 *
 * 5. **One delivery reassessment per scope of unreviewed work** (`delivery-review.ts`). A design helper satisfies the
 *    checkpoint, so promise 4 never comes, and promise 2 needs an `outcome.py write`. So when the root lead in
 *    Autonomous mode is about to end its turn (`agent/turn-stopping`) after consequential design work (a non-terminal
 *    signal of the lead or of a helper that is not a reviewer) that came after its delivered checkpoint, with no
 *    outcome written since, no helper still working, and no review this conversation opened after that work for each
 *    of optical and mission, the lead is steered once with a notice (`os-optics-delivery-review`) before its answer
 *    stands. When the conversation never opened a review, the lead recorded no decision, Agent Teams is on and the
 *    host's one attempt (shared with promise 4) is unused, the host first starts fresh optical and mission reviews,
 *    each its own `os-optics-staff` child through the same Kit and subagent paths; else (or when a start is
 *    impossible) the notice names the unreviewed scope and asks the lead for one or two sentences that add it to the
 *    answer it already wrote (no review commissioning when the lead recorded its decision). When that answer already
 *    states plainly that the work was not independently reviewed (`statesUnreviewed`), no such notice is sent, also
 *    after a restart (the stored answer of the last finished turn is read); the host's start of reviews still happens.
 *    The notice names the last design step neutrally (`Signal.step`), never the outcome of an earlier run. At most once
 *    per scope and `MAX_DELIVERY_CHECKS` per conversation; a design helper's work never counts as review.
 *    A lead whose reviews are finished and that then answers with a newer version of the design (its solution's newest node
 *    moved, also through a script that is no signal) gets the same notice for those reviews, when the Kit says that they no
 *    longer cover the design. The host starts nothing then.
 *
 * 6. **Review coverage before the answer** (`delivery-review.ts`, harness#163, kit#229 item 4). The check of promise 5 runs
 *    after the lead wrote its answer, so whatever it says reaches the user as a second answer. So once the conversation
 *    (bound: its design) has a finished review of a required kind and the lead had its checkpoint, a Kit command, a
 *    workspace script or design work marks the coverage as possibly changed, and at the root lead's next step with no
 *    helper at work the host compares
 *    it once (`team status`) and, when it changed in kind, gives the lead one notice (`os-optics-review-coverage`): which
 *    review covered which basis node, and after it the prescription changes, criterion changes, record-only edits and
 *    side studies (`coverageReport`). Further changes of a class already named are no news. At most
 *    `MAX_COVERAGE_NOTICES` per conversation. When the lead's answer then ends its turn with the coverage it last
 *    received unchanged, promise 5 sends no notice about the reviews it named (the lead chose its answer with the
 *    facts); a host start of reviews still happens. What the lead received counts only in the user turn it was given in
 *    and until a compaction (harness#170): a person's next message, or a compaction that may have summarised the notice
 *    away, forgets it, so a change in a later turn is told again (or, untold, gets the delivery notice), never dropped.
 *    An answer that the delivery check let stand for that reason but that names neither a review nor unreviewed scope is
 *    logged (`answersCoverage`). The stored notice is read back after a restart; the side studies after a review that
 *    finished before it are unknown then and not counted.
 *
 * Every intervention respects `ObserverOptions.isStopped`: a design tree the user stopped gets no checkpoint, review
 * check, failed-helper notice, host-started review or delivery check, and notices queued for it are dropped.
 *
 * The notices are plugin notices, never human input (the unattended audit does not count them). The Kit records who
 * did what (`identity-env.ts` attests it); this module only reads the Kit journal's `task` and `review*` events and,
 * for promises 4, 5 and 6 only, runs the Kit commands above (`team review start mission` too, for promise 5; `team status` for 5 and 6).
 */
import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { access, mkdir, readFile, readdir, stat } from 'node:fs/promises'
import { delimiter, join, resolve } from 'node:path'
import { asksForHelp } from './command-tables.ts'
import { LEAD_PRESET, type DesignMode } from './policy.ts'
import { DEFAULT_POLICY, FAREMA_ENV, SHELL_TRIAL, earlyHistory, readTrial, reviewEnabled, type Policy, type Trial } from './farema.ts'
import { kitArguments, programOf, textLines } from './team-control/shell-rules.ts'
import { UNKNOWN } from './powershell-line.ts'
import { hostCallEnv, isSubagent, rootSessionId, type AgentLike, type HeaderLike } from './identity-env.ts'
import {
  COVERAGE_KIND, MAX_COVERAGE_NOTICES, answersCoverage, coverageNews, coverageReport, coverageSummary, coverageText,
  DELIVERY_KIND, REVIEW_KINDS, REVIEWER_LABEL, REVIEWER_NAME, deliveryDecision, deliverySummary, MAX_DELIVERY_CHECKS, reviewCoverage, startedText,
  statesUnreviewed, summaryAttempted, surfaceText, teamsSwitchedOff, type DeliveryFacts, type ReviewKind, type StartedReview,
} from './delivery-review.ts'
import { REVIEW_VIEW_KIND, mountOf, viewDenial, viewOf, viewText, type RecordedReview, type ReviewMount } from './review-view.ts'
import { commandText } from './command-line.ts'
import { cutShort, verdictOf } from './verdict-exit.ts'
import { BINDING_ENV, DESIGNS_DIR, DESIGN_ID_PATTERN, DESIGN_STORE_DIR, NODE_ID_PATTERN, solutionOf, type DesignBinding } from './design-binding-contract.ts'

export const CHECKPOINT_KIND = 'os-optics-team-checkpoint'
export const REVIEW_CHECK_KIND = 'os-optics-review-check'
export const CHILD_FAILED_KIND = 'os-optics-team-child-failed'
export const CORRECTIVE_KIND = 'os-optics-team-corrective'
export const REVIEW_FILES_KIND = 'os-optics-review-files'
/** Every message source kind this module writes: plugin notices, never human input. */
export const NOTICE_KINDS: readonly string[] = Object.freeze([CHECKPOINT_KIND, REVIEW_CHECK_KIND, CHILD_FAILED_KIND, CORRECTIVE_KIND,
  DELIVERY_KIND, COVERAGE_KIND, REVIEW_VIEW_KIND, REVIEW_FILES_KIND])
export { COVERAGE_KIND, DELIVERY_KIND } from './delivery-review.ts'
export const STAFF_PRESET = 'os-optics-staff'
export const COMMANDER_PRESET = 'os-optics-commander'
/** Review checks per conversation, whatever the outcome files say. */
export const MAX_REVIEW_CHECKS = 2
/** Most ancestors of a solution's newest node, and most other solutions, the delivery step looks at for the delivered Project. */
export const DELIVERY_ANCESTORS = 64
export const DELIVERY_SOLUTIONS = 50
/** Largest delivered Project file the delivery step hashes. */
export const DELIVERY_PROJECT_BYTES = 32 * 1024 * 1024
export const DENIAL_INFO_NAME = 'OsOpticsTeam'
const FAILED_STOPS: ReadonlySet<string> = new Set(['error', 'aborted', 'max-tokens'])
const JOURNAL = '.os-optics/team/journal.jsonl'
const OUTCOME = 'deliverable/outcome.json'
const JOURNAL_SCHEMA = 'os-optics-kit.team.event'
/** The delivery decisions that say only that there was no consequential work to check. */
const NO_WORK: ReadonlySet<string> = new Set(['no-checkpoint', 'no-work', 'outcome', 'before-checkpoint'])

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    /** The OS Optics organisation checkpoint (once per conversation). */
    'os-optics-team-checkpoint': { kind: 'os-optics-team-checkpoint'; form: 'notice'; summary: string }
    /** The OS Optics delivery review check (once per outcome). */
    'os-optics-review-check': { kind: 'os-optics-review-check'; form: 'notice'; summary: string }
    /** A helper bound to a Kit task or review stopped without finishing. */
    'os-optics-team-child-failed': { kind: 'os-optics-team-child-failed'; form: 'notice'; summary: string }
    /** The checkpoint was ignored: the host started one independent review, or says why it could not. */
    'os-optics-team-corrective': { kind: 'os-optics-team-corrective'; form: 'notice'; summary: string }
    /** Where the reviewer of a review opened with `--inputs` finds its frozen view. */
    'os-optics-review-view': { kind: 'os-optics-review-view'; form: 'notice'; summary: string }
    /** Where the reviewer of any other review finds its brief, and how it names its judgement files. */
    'os-optics-review-files': { kind: 'os-optics-review-files'; form: 'notice'; summary: string }
  }
}

// ------------------------------------------------------------------------------------------------ signals

export type SignalKind = 'routes' | 'criteria' | 'unmet-after-optimisation' | 'manufacturing' | 'engine' | 'terminal'
export interface Signal {
  readonly kind: SignalKind
  /** What the call showed (the checkpoint and corrective notices name it), its outcome included. */
  readonly detail: string
  /** The step itself, named neutrally without its outcome ("a sweep run", "an optimize run"): the delivery notice
   *  names the last step this way, since a later run may have changed what the last signal's outcome said. */
  readonly step?: string
}

/** "a" or "an" before a word, by its first letter. */
const article = (word: string): string => (/^[aeiou]/i.test(word) ? `an ${word}` : `a ${word}`)

/** One finished shell call, as the classifier sees it. */
export interface ShellCall {
  readonly command: string
  /** The shell tool that ran it (`bash`, `pwsh`). Unknown for records without a name. */
  readonly tool?: string
  /** It exited 0, or only PowerShell's `Select-Object -First` ended it (`cutShort`). A finished calculation that missed
   *  its requirement did not: `classify` alone tells it from a failure. */
  readonly ok: boolean
  /** Its exit code, when it ran to its end. */
  readonly exit?: number
  readonly output: string
}

const KIT = String.raw`(?:\bos-optics-kit|\bos_optics_kit)\s+`
const ROUTE_OPEN = new RegExp(`${KIT}team\\s+route\\s+open\\b`)
const CRITERION = new RegExp(`${KIT}team\\s+ledger\\s+add\\s+criterion\\b`)
/** Work that sets an evaluation function; `study status` and `study budget` only read a study's records. */
const OPTIMISE_OR_STUDY = new RegExp(`${KIT}(architecture|optimize|study(?!\\s+(?:status|budget)\\b))\\b`)
const OPTIMISE_OR_SWEEP = new RegExp(`${KIT}(optimize|sweep)\\b`)
const NOT_MET = /"(?:outcome|requirement_outcome)"\s*:\s*"(?:FAIL|UNKNOWN|OUT_OF_MODEL)"|"(?:assessment|status)"\s*:\s*"UNMET"|"UNMET"|"status"\s*:\s*"NO_FEASIBLE"/
/** Manufacturing work. A catalog `candidates` query or an `os-optics-lens` search is a lookup (a quick catalog check is
 * made of them), so it is no signal (kit#216); neither are `dfx`'s rule, profile and metric lookups. */
const MANUFACTURING = new RegExp(`${KIT}(tolerance|sensitivity|dfx(?!\\s+(?:rules|profile|metrics)\\b)|cad\\s+export)\\b`)
const OUTCOME_WRITE = /\boutcome\.py\s+write\b/
/** The Engine itself on a Project: `os-optics project run|evaluate` or `python -m os_optics project run|evaluate`. */
const ENGINE_RUN = /(?:(?:^|[\s;&|(/\\'"])os-optics(?:\.exe)?|\s-m\s+os_optics)\s+project\s+(run|evaluate)\b/
const STRATEGY = new RegExp(`${KIT}team\\s+ledger\\s+add\\s+strategy\\b`)
const WRITTEN = /"status"\s*:\s*"WRITTEN"/

/** The shell call in an execution of `tool`: any tool whose arguments carry a `command` string. */
export function shellCall(args: unknown, result: { isError: boolean; value?: unknown; content?: unknown }, tool?: string): ShellCall | undefined {
  const command = (args as { command?: unknown } | null)?.command
  if (typeof command !== 'string') return undefined
  const value = result.value as { exitCode?: unknown; stdout?: { text?: unknown }; stderr?: { text?: unknown } } | undefined
  const exit = typeof value?.exitCode === 'number' ? value.exitCode : undefined
  const stdout = typeof value?.stdout?.text === 'string' ? value.stdout.text : contentText(result.content)
  const stderr = typeof value?.stderr?.text === 'string' ? value.stderr.text : ''
  return { command, ok: !result.isError && ((value?.exitCode ?? 0) === 0 || cutShort(command, exit, stdout, stderr, tool === 'pwsh')), output: stdout,
           ...(tool === undefined ? {} : { tool }), ...(!result.isError && exit !== undefined ? { exit } : {}) }
}

/**
 * The shell calls a Session's stored events record, in order: each `tool/call` with a `command` argument paired with
 * its appended `tool/result`. A stored result keeps only the tool's text, so a non-zero exit is read from the bash
 * tool's `[exit code: N]` marker (a killed call has its own). Used to rebuild a conversation's design signals after an app
 * restart.
 */
export function storedShellCalls(events: readonly { readonly type: string; readonly data?: unknown; readonly surfaceOp?: unknown }[]): ShellCall[] {
  const commands = new Map<string, Pick<ShellCall, 'command' | 'tool'>>()
  const out: ShellCall[] = []
  for (const event of events) {
    if (event.type === 'tool/call') {
      const data = event.data as { callId?: unknown; name?: unknown; arguments?: unknown } | undefined
      let args = data?.arguments
      if (typeof args === 'string') { try { args = JSON.parse(args) } catch { args = undefined } }
      const command = (args as { command?: unknown } | null | undefined)?.command
      if (typeof data?.callId === 'string' && typeof command === 'string') {
        commands.set(data.callId, { command, ...(typeof data.name === 'string' ? { tool: data.name } : {}) })
      }
    } else if (event.type === 'tool/result' && (event.surfaceOp === undefined || event.surfaceOp === 'append')) {
      const message = (event.data as { message?: { toolCallId?: unknown; isError?: unknown; content?: unknown } } | undefined)?.message
      const id = message?.toolCallId
      const call = typeof id === 'string' ? commands.get(id) : undefined
      if (call === undefined) continue
      commands.delete(id as string)
      const output = contentText(message?.content)
      const isError = message?.isError === true
      const exit = [...output.matchAll(/(?:^|\n)\[exit code: (-?\d+)\]/g)].at(-1)?.[1]
      const ok = !isError && !/\n\[killed by signal: [^\]\n]+\]/.test(output)
        && (!/\[exit code: (?!0\])-?\d+\]/.test(output) || cutShort(call.command, Number(exit), output, '', call.tool === 'pwsh'))
      out.push({ ...call, ok, output, ...(isError || exit === undefined ? {} : { exit: Number(exit) }) })
    }
  }
  return out
}

function contentText(content: unknown): string {
  if (!Array.isArray(content)) return ''
  return content.map(part => (typeof (part as { text?: unknown })?.text === 'string' ? (part as { text: string }).text : ''))
    .join('\n')
}

/**
 * The commands a shell text runs, as words, without its help requests: quoted text is one word, a line that goes on is one
 * command, and the text that `bash -c` runs counts too. PowerShell reads what the `pwsh` tool ran. Where the tool is not
 * known, PowerShell's folders (`.\bin\x.exe`) and its line continuation are put into the POSIX form first.
 */
function commandsIn(text: string, tool?: string): (readonly string[])[] {
  const posix = text.replace(/\r\n/g, '\n').replace(/(\s)`\n/g, '$1').replace(/\\(?=[\w.-])/g, '/')
  return [...tool === 'pwsh' ? textLines(text, true) : textLines(posix)].filter((words) => {
    const kit = kitArguments(words)
    return kit?.[0] !== 'help' && !asksForHelp(kit ?? words)
  })
}

/** The solution a command writes to by name: `--branch B`, or the Kit's newer spelling `--solution B`. */
function namedSolution(words: readonly string[]): string | undefined {
  const at = words.findIndex(word => /^--(?:branch|solution)(?:=|$)/.test(word))
  return at < 0 ? undefined : words[at]!.split('=', 2)[1] ?? words[at + 1]
}

/** Whether the Kit command `kit` is `node commit`. */
const nodeCommit = (kit: readonly string[] | undefined): kit is readonly string[] => kit?.[0] === 'node' && kit[1] === 'commit'

/** The solutions a command names (`node commit --branch B` or `--solution B`, `architecture` or `optimize` with
 * `--branch B`, `evaluate.py --branch B`). A name that the line does not show is left out. */
export function branchesOf(command: string, tool?: string): string[] {
  return [...new Set(commandsIn(command, tool).flatMap((words) => {
    const kit = kitArguments(words)
    const commits = nodeCommit(kit) || kit?.[0] === 'architecture' || kit?.[0] === 'optimize'
    const name = commits || words.some(word => programOf(word) === 'evaluate.py') ? namedSolution(words) : undefined
    return name === undefined || name === '' || name.includes(UNKNOWN) ? [] : [name]
  }))]
}

/** Whether a command is a Kit commit that names no solution: it writes the solution its agent is bound to. */
export function commitsBoundSolution(command: string, tool?: string): boolean {
  return commandsIn(command, tool).some((words) => {
    const kit = kitArguments(words)
    return nodeCommit(kit) && namedSolution(kit) === undefined
  })
}

/**
 * The design signal of one shell call that did its work, given the solutions seen before in this conversation: it exited
 * 0, or it is a finished calculation that missed its requirement (`verdict-exit.ts`). Failed calls give none. Returns
 * the solutions the call wrote (those it names, and `bound`), so the caller can remember them.
 * @param bound - the solution the call wrote without naming it (a commit of an agent bound to it), if any.
 */
export function classify(call: ShellCall, branchesSeen: ReadonlySet<string>, bound: readonly string[] = []): { signal?: Signal; branches: string[] } {
  const verdict = call.ok ? undefined : verdictOf(call.command, call.exit, call.output, call.tool === 'pwsh')
  if (!call.ok && verdict === undefined) return { branches: [] }
  // Without a feasible design `--commit-best --branch B` writes no solution B.
  const named = branchesOf(call.command, call.tool).filter(name => verdict === undefined || name === verdict.committed)
  const branches = [...named, ...bound]
  const signal = classifyCommand(call, branches, branchesSeen)
  return signal === undefined ? { branches } : { signal, branches }
}

/** The commands of a line without its help requests: `os-optics-kit optimize --help; os-optics-kit candidates --help` is
 * reading, not an optimisation or a catalog query (kit#216: help calls set off the checkpoint). Every command has one
 * spelling: the Kit is `os-optics-kit` however it was started, and a word holds no blank or separator. */
function plainCommands(command: string, tool?: string): string[] {
  const plain = (word: string): string => programOf(word) === 'os-optics' ? 'os-optics' : word.replace(/[\s;&|'"]+/g, '_')
  return commandsIn(command, tool).map((words) => {
    const kit = kitArguments(words)
    return (kit === undefined ? words : ['os-optics-kit', ...kit]).map(plain).join(' ')
  })
}

/** {@link plainCommands} as one line. */
export const withoutHelp = (command: string, tool?: string): string => plainCommands(command, tool).join(' ; ')

function classifyCommand(call: ShellCall, branches: readonly string[], seen: ReadonlySet<string>): Signal | undefined {
  const command = withoutHelp(call.command, call.tool)
  const { output } = call
  if (OUTCOME_WRITE.test(command) && WRITTEN.test(output)) {
    return { kind: 'terminal', detail: 'the outcome was written', step: 'the outcome write' }
  }
  const optimise = OPTIMISE_OR_SWEEP.exec(command)
  if (optimise !== null && NOT_MET.test(output)) {
    const step = `${article(optimise[1]!)} run`
    return { kind: 'unmet-after-optimisation', detail: `${step} left a requirement unmet`, step }
  }
  const all = new Set(seen)
  for (const branch of branches) {
    if (!all.has(branch)) {
      all.add(branch)
      if (all.size >= 2) {
        const which = all.size === 2 ? 'a second solution' : 'another solution'
        return { kind: 'routes', detail: `${which} (${branch})`, step: `work on solution ${branch}` }
      }
    }
  }
  if (ROUTE_OPEN.test(command)) return { kind: 'routes', detail: 'a design route was opened', step: 'a new design route' }
  if (CRITERION.test(command)) return { kind: 'criteria', detail: 'an evaluation criterion was recorded', step: 'an evaluation criterion' }
  const run = OPTIMISE_OR_STUDY.exec(command)
  if (run !== null) {
    const step = `${article(run[1]!)} run`
    return { kind: 'criteria', detail: `${step} sets an evaluation function`, step }
  }
  const made = MANUFACTURING.exec(command)
  if (made !== null) {
    const work = made[1]!.replace(/\s+/g, ' ')
    return { kind: 'manufacturing', detail: `manufacturing-side work started (${work} work)`, step: `${article(work)} run` }
  }
  const engine = ENGINE_RUN.exec(command)
  if (engine !== null) {
    return { kind: 'engine', detail: `an Engine project ${engine[1]} of the design`,
             step: engine[1] === 'run' ? 'an Engine project run' : 'an Engine project evaluation' }
  }
  return undefined
}

/** A side study: work that judges the design without changing its Project by itself (promise 6). */
export function isSideStudy(signal: Signal): boolean {
  return signal.kind === 'manufacturing' || signal.step === 'a study run'
}

/** Whether a finished shell call may have changed the team record or the design tree: a Kit command or a workspace script. */
export function changesRecords(call: ShellCall): boolean {
  return /(?:^|[\s;])os-optics-kit\s|\.py\b/.test(withoutHelp(call.command, call.tool))
}

/** Remember when each finished review was first seen finished: side studies are counted from there (`finalSeen`). */
function noteFinished(state: RootState, journal: JournalFacts): void {
  for (const [id, review] of journal.reviews) {
    if (review.stages.has('final') && !state.finalSeen.has(id)) state.finalSeen.set(id, state.finalsRead ? state.studies : null)
  }
  state.finalsRead = true
}

// ------------------------------------------------------------------------------------------------ notices

/** What the checkpoint text depends on. */
export interface TeamState {
  /** Helpers already started in this conversation. */
  readonly helpers: number
  /** Kit reviews already started. */
  readonly reviews: number
  /** Whether a Kit team record exists. */
  readonly team: boolean
}

/** Whether the root agent gets the organisation checkpoint now. */
export function wantsCheckpoint(input: {
  mode: DesignMode; preset: string | undefined; isRoot: boolean; alreadyNotified: boolean; signal: Signal | undefined
}): boolean {
  return input.mode === 'autonomous' && input.preset === LEAD_PRESET && input.isRoot && !input.alreadyNotified
    && input.signal !== undefined && input.signal.kind !== 'terminal' && input.signal.kind !== 'engine'
}

/** The checkpoint notice: it names the signal and asks for a decision; it is not an order. */
export function checkpointText(signal: Signal, state: TeamState, kinds: readonly ReviewKind[] = REVIEW_KINDS): string {
  const lines = [
    `OS Optics team checkpoint (once per conversation): ${signal.detail}. `
      + 'Decide now how it is organised, and record the decision. How deep the design goes is your call from the '
      + "user's intent (workflows/delivery-depth.md); this notice does not raise it: a quick check stays quick.",
  ]
  const init = state.team ? '' : '`os-optics-kit team init --text "<the user\'s request>"`, '
  if (state.helpers === 0 || state.reviews === 0) {
    if (state.helpers === 0) {
      lines.push(`- Delegate a part: ${init}\`os-optics-kit team task open NAME --mandate "..."\`, `
        + '`os-optics-kit team brief tactical-commander --task NAME`, then `subagent` with '
        + `\`agent_preset: "${COMMANDER_PRESET}"\` and only the prompt the brief returned.`)
    }
    if (kinds.length) lines.push(`- Commission independent reviews: ${state.helpers === 0 ? '' : init}`
      + (kinds.length === 2 ? '`os-optics-kit team review start optical` (and `mission`)' : '`os-optics-kit team review start ' + kinds[0] + '`')
      + ', then `subagent` with '
      + `\`agent_preset: "${STAFF_PRESET}"\` and only the returned prompt. A review you write yourself or start `
      + 'through `subagent_fork` is not independent.')
  } else {
    lines.push(`- You already started ${state.helpers} helper(s) and ${state.reviews} review(s): check that every `
      + 'open part has an owner' + (kinds.length ? ' and that the final design will get fresh ' + kinds.join(' and ') + ' reviews.' : '.'))
  }
  lines.push('- Or continue alone: record why with `os-optics-kit team ledger add strategy "..."`.')
  lines.push('An explicit decision from the user about how to organise the work wins over this checkpoint. '
    + 'It will not be repeated.')
  return lines.join('\n')
}

/** The delivery review notice for one outcome document, or undefined when its review needs no word. */
export function reviewCheckText(outcome: unknown, digest: string, kinds: readonly ReviewKind[] = REVIEW_KINDS): string | undefined {
  const review = (outcome as { review?: unknown } | null)?.review as
    { status?: unknown; unreviewed_scope?: unknown } | undefined
  const status = review?.status
  if (kinds.length === 0) return undefined
  if (status !== 'UNREVIEWED' && status !== 'PARTIAL') return undefined
  const scope = Array.isArray(review?.unreviewed_scope)
    ? review.unreviewed_scope.filter((item): item is string => typeof item === 'string').slice(0, 6)
    : []
  return [
    `OS Optics review check (outcome ${digest}): the outcome you wrote says its review is ${status}.`
      + (scope.length > 0 ? ` Unreviewed: ${scope.join('; ')}.` : ''),
    ...(kinds.length === 1 ? ['- Only consider the enabled review if it is still missing. Never repeat it for an excluded kind.'] : []),
    (kinds.length === 2 ? '- To review it: `os-optics-kit team review start optical` (and/or `mission`)'
      : '- To review it: `os-optics-kit team review start ' + kinds[0] + '`') + ', then `subagent` with '
      + `\`agent_preset: "${STAFF_PRESET}"\` and only the returned prompt; write the outcome again when they finish.`,
    '- Otherwise finish now: in your final message state the unreviewed scope apart from the physical results, and '
      + 'never call the work reviewed.',
  ].join('\n')
}

/** The notice to the agent that started a bound helper which stopped without finishing. */
export function childFailedText(name: string, binding: Binding, stopReason: string): string {
  const what = binding.review !== undefined ? `review ${binding.review}` : binding.task !== undefined
    ? `task ${binding.task}` : `brief ${binding.path}`
  const other = binding.review !== undefined
    // Another writer of one review makes it no independent review (the Kit's `reviewer-changed`).
    ? 'hand its prompt to a fresh helper. Once it has submitted its first judgement only it can finish this review: then resume it, or open a new review.'
    : `record ${binding.task !== undefined ? `\`os-optics-kit team task instance ${binding.task} ${name} --end --reason "..."\`` : 'its end in the team record'} `
      + 'and start a replacement with a fresh brief.'
  return `OS Optics team: helper ${name} (${what}) stopped (${stopReason}) before finishing. Its mandate stays open. `
    + `Resume it with \`send_message\` to ${name} (it keeps its context), or ${other}`
}

/**
 * What the reviewer of an ordinary review is told beside the Kit's prompt. Reviewers of one design run in one folder, often at
 * the same moment, and the Kit's example calls every judgement `initial.md`: each then submits what the last one wrote.
 * The prompt names the brief from the workspace, but the reviewer works in the design's folder.
 */
export function reviewFilesText(id: string, brief: string): string {
  return `OS Optics: you write review ${id}. Its brief is ${brief.replace(/\\/g, '/')}. Other agents write in your working folder at the same time: name `
    + `your judgement files after your review, \`${id}-initial.md\` and \`${id}-final.md\`, and give your own runs names with ${id} too.`
}

// ------------------------------------------------------------------------------------------------ corrective review

/**
 * The Kit command the host runs for the corrective review, as notices show it. How it is launched is
 * `resolveKitCommand`'s choice: the packaged app's own Kit, else this name on the Host process PATH.
 */
export const KIT_COMMAND = 'os-optics-kit'
/** The fresh-context subagent provider the product composition gives the `subagent` tool. */
export const FRESH_PROVIDER = 'spawn'
export const CORRECTIVE_NAME = REVIEWER_NAME.optical
export const CORRECTIVE_LABEL = REVIEWER_LABEL.optical
/** How many names the host tries for one reviewer. */
const NAME_TRIES = 20
/** The `--source` of a requirement the host records for the user. */
export const FIRST_MESSAGE_SOURCE = "the user's first message (recorded by the OS Optics host)"

/** Whether a successful command records the lead's own organisation decision (its explicit opt-out). */
export function isStrategyDecision(call: ShellCall): boolean {
  return call.ok && STRATEGY.test(withoutHelp(call.command, call.tool))
}

/** What the corrective decision depends on; every fact is read before the call. */
export interface CorrectiveFacts {
  readonly mode: DesignMode
  readonly preset: string | undefined
  readonly isRoot: boolean
  /** The costly signal now (a non-terminal one, or the outcome about to be written). */
  readonly signal: Signal | undefined
  /** The checkpoint: not given, queued, or delivered to the lead (it took a step since). */
  readonly checkpoint: 'none' | 'queued' | 'delivered'
  /** The one attempt of this conversation was already made (or its notice is in the Session). */
  readonly attempted: boolean
  /** The lead recorded its decision (`team ledger add strategy`) after the checkpoint. */
  readonly decided: boolean
  /** Helpers in the conversation's tree, plus dispatches in flight. */
  readonly helpers: number
  /** Kit reviews and tasks in the team record. */
  readonly kitHelp: number
  /** Lead steps completed after the step that delivered the checkpoint (the step in progress not counted). */
  readonly steps: number
  /** The lead's last evaluation of the design missed the design's own targets (`targetsVerdict`). */
  readonly targetsUnmet: boolean
}

/**
 * Lead steps that must complete after the checkpoint step before a further costly signal starts the corrective review:
 * time for the lead to organise the work (kit#216 S2: a review one minute after the checkpoint judged an early design
 * that then changed). The outcome about to be written does not wait: it is the last moment.
 */
export const CORRECTIVE_GRACE_STEPS = 3

/** A search (`OPTIMISE_OR_SWEEP`) reports many candidates: one that meets the targets is enough. */
const SEARCH_MET = /"feasible_count"\s*:\s*[1-9]|"outcome"\s*:\s*"PASS"/
/** One evaluated design: the Kit's run summary or the workspace script (the Engine itself: `ENGINE_RUN`). */
const EVALUATION = new RegExp(`${KIT}summary\\b|\\bevaluate\\.py\\b`)
const MET = /"(?:outcome|requirement_outcome)"\s*:\s*"PASS"|"(?:assessment|status)"\s*:\s*"MET"/

/** A loop in either shell. Its evaluations may outnumber those the line shows (`for s in *.json`). */
const LOOP = /(?:^|[\n;&|({]|\bdo)\s*(?:for|foreach|while|until)\b|\|\s*(?:foreach-object|foreach|%|xargs)\s/i

/**
 * What a shell call says about the design's own targets, or undefined when it evaluates no design or reports no verdict.
 * A run that misses its targets also exits non-zero, so the exit code does not matter here, only the reported outcome.
 * Of several evaluations in one call the last one counts, as it would in calls of their own: written out or in a loop,
 * by the last document that reports an outcome.
 */
export function targetsVerdict(call: ShellCall): 'met' | 'unmet' | undefined {
  const evaluations = plainCommands(call.command, call.tool).filter(command => [OPTIMISE_OR_SWEEP, EVALUATION, ENGINE_RUN].some(kind => kind.test(command)))
  const last = evaluations.at(-1)
  if (last === undefined) return undefined
  const several = evaluations.length > 1 || LOOP.test(commandText(call.command, call.tool === 'pwsh'))
  const output = !several ? call.output
    : call.output.split(/^(?=\{)/m).findLast(document => [NOT_MET, MET, SEARCH_MET].some(outcome => outcome.test(document))) ?? ''
  // (what the last evaluation says may be no document, and the one found that of a search before it)
  if (OPTIMISE_OR_SWEEP.test(last) || (several && /"feasible_count"\s*:/.test(output))) {
    if (SEARCH_MET.test(output)) return 'met'
    return NOT_MET.test(output) || /"NO_FEASIBLE"/.test(output) ? 'unmet' : undefined
  }
  if (NOT_MET.test(output)) return 'unmet'
  return MET.test(output) ? 'met' : undefined
}

export type CorrectiveVerdict =
  | { act: true }
  | { act: false; why: 'mode' | 'preset' | 'not-root' | 'no-signal' | 'no-checkpoint' | 'not-delivered' | 'attempted'
      | 'decided' | 'help-exists' | 'grace' | 'targets-unmet' }

/**
 * Whether the host starts the one corrective review now. Only for the root lead in Autonomous mode, after a delivered
 * checkpoint and a further costly signal, once, and only when the lead neither organised help nor recorded a decision.
 * A costly signal waits until `CORRECTIVE_GRACE_STEPS` lead steps completed after the checkpoint step, and while the
 * design misses its own targets: such a design is about to change, so a review would judge a state nobody delivers.
 * The outcome about to be written (`terminal`) never waits, and a design answered without an outcome gets the delivery
 * check, so waiting never leaves a delivered design without its review.
 */
export function correctiveDecision(f: CorrectiveFacts): CorrectiveVerdict {
  if (f.mode !== 'autonomous') return { act: false, why: 'mode' }
  if (f.preset !== LEAD_PRESET) return { act: false, why: 'preset' }
  if (!f.isRoot) return { act: false, why: 'not-root' }
  // an Engine run is design work, not a costly signal
  if (f.signal === undefined || f.signal.kind === 'engine') return { act: false, why: 'no-signal' }
  if (f.checkpoint === 'none') return { act: false, why: 'no-checkpoint' }
  if (f.checkpoint === 'queued') return { act: false, why: 'not-delivered' }
  if (f.attempted) return { act: false, why: 'attempted' }
  if (f.decided) return { act: false, why: 'decided' }
  if (f.helpers > 0 || f.kitHelp > 0) return { act: false, why: 'help-exists' }
  if (f.signal.kind !== 'terminal' && f.steps < CORRECTIVE_GRACE_STEPS) return { act: false, why: 'grace' }
  if (f.signal.kind !== 'terminal' && f.targetsUnmet) return { act: false, why: 'targets-unmet' }
  return { act: true }
}

/** Why the host could not start the corrective review: concrete and observable. */
export type CorrectiveLimit =
  | { code: 'KIT_NOT_FOUND'; path: string }
  | { code: 'KIT_NOT_FOUND'; packaged: string }
  | { code: 'KIT_FAILED'; command: string; exit: number | string | null; kitCode?: string; message?: string }
  | { code: 'NO_USER_BRIEF' }
  | { code: 'NO_WORKSPACE' }
  | { code: 'STAFF_PRESET_UNAVAILABLE'; detail: string }
  | { code: 'NO_FRESH_PROVIDER'; detail: string }
  | { code: 'CAPACITY_FULL'; running: number; limit: number }
  | { code: 'DEPTH_LIMIT'; maxDepth: number }
  | { code: 'START_FAILED'; errorCode?: string; message: string }

/** The reason sentence of a limit. */
export function limitReason(limit: CorrectiveLimit): string {
  switch (limit.code) {
    case 'KIT_NOT_FOUND':
      if ('packaged' in limit) {
        return `the OS Optics Kit packaged with this app is missing or cannot be run at ${limit.packaged} (from `
          + `${PACKAGED_ROOT_ENV}); OS Optics does not fall back to another installation on PATH`
      }
      return `the OS Optics Kit command \`${KIT_COMMAND}\` is not on the host's PATH (${limit.path === '' ? 'empty' : limit.path})`
    case 'KIT_FAILED': {
      const why = [limit.kitCode, limit.message].filter((part): part is string => typeof part === 'string' && part !== '')
      return `\`${limit.command}\` failed (exit ${limit.exit ?? 'unknown'}${why.length > 0 ? `, ${why.join(': ')}` : ''})`
    }
    case 'NO_USER_BRIEF':
      return 'the conversation has no first user message to record as the requirement, and OS Optics does not invent one'
    case 'NO_WORKSPACE':
      return "the conversation's workspace folder is unknown"
    case 'STAFF_PRESET_UNAVAILABLE':
      return `the ${STAFF_PRESET} preset is not available (${limit.detail})`
    case 'NO_FRESH_PROVIDER':
      return `no fresh-context subagent provider is available (${limit.detail})`
    case 'CAPACITY_FULL':
      return `all ${limit.limit} helper slots of this conversation are in use (${limit.running} running)`
    case 'DEPTH_LIMIT':
      return `the delegation depth setting (${limit.maxDepth}) allows no helper`
    case 'START_FAILED':
      return `the runtime did not start the reviewer (${limit.errorCode === undefined ? '' : `${limit.errorCode}: `}${limit.message})`
  }
}

/** The opening shared by both corrective notices: what was ignored and what happened since. */
function ignored(signal: Signal): string {
  return 'OS Optics team (once per conversation): the team checkpoint got no decision (no helper, no review, no '
    + `recorded strategy), and costly work went on: ${signal.detail}.`
}

/** The notice after the host started the review. */
export function correctiveText(signal: Signal, started: { name: string; review: string }, mission = true): string {
  return [
    `${ignored(signal)} So OS Optics started one independent optical review of the design as it stands: Kit review `
      + `${started.review}, reviewer \`${started.name}\` (an ${STAFF_PRESET} helper with its own fresh context and only the `
      + "Kit's review brief).",
    `- Its result comes to you when it finishes; \`send_message\` to ${started.name} reaches it meanwhile.`,
    '- You keep strategic control: decide what to do with the review, start any other help yourself'
      + (mission ? ' (for example a mission review)' : '')
      + ', or record your decision with `os-optics-kit team ledger add strategy "..."`.',
    'OS Optics starts no other helper in this conversation.',
  ].join('\n')
}

/** The notice when the host could not start the review: the concrete reason, and that it will not try again. */
export function limitText(signal: Signal, limit: CorrectiveLimit): string {
  return [
    `${ignored(signal)} OS Optics tried to start one independent optical review and could not: ${limitReason(limit)}.`,
    'Nothing was started, and OS Optics will not try again in this conversation.',
    '- The design stays unreviewed: in your final message state the unreviewed scope apart from the physical results, '
      + 'and never call the work reviewed.',
    `- Or start a review yourself: \`os-optics-kit team review start optical\`, then \`subagent\` with \`agent_preset: `
      + `"${STAFF_PRESET}"\` and only the returned prompt.`,
  ].join('\n')
}

/** The Kit's JSON answer (stdout) or refusal (stderr `{"error": {"code", "message"}}`). */
export function kitAnswer(text: string): Record<string, unknown> | undefined {
  const lines = text.split('\n').map(line => line.trim()).filter(line => line.startsWith('{'))
  for (const line of lines.reverse()) {
    try {
      const value = JSON.parse(line) as unknown
      if (value !== null && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>
    } catch { /* not JSON */ }
  }
  return undefined
}

/**
 * Whether a Kit refusal says the Kit does not know the command or option at all (an earlier Kit): its parser's usage
 * error (`ValueError`: "invalid choice", "unrecognized arguments"). The Host then does without the command.
 */
export function kitLacksCommand(error: { readonly code?: unknown; readonly message?: unknown }): boolean {
  return (error.code === undefined || error.code === 'ValueError')
    && /invalid choice|unrecognized arguments|arguments are required/.test(String(error.message ?? ''))
}

/** A node as the delivery step reads it (`<design dir>/nodes/<id>.json`): its Project's hash and the stored bytes' sha256. */
export interface DeliveryNode { readonly id: string; readonly hash?: string | undefined; readonly sha256?: string | undefined }

/** What the delivery step knows of the tree and of the delivered file when it looks for the delivered node. */
export interface DeliveryTree {
  /** The bound solution's newest node (`refs/heads/<solution>`). */
  readonly head?: string | undefined
  /** The nodes that may hold the delivered Project, in the order they are tried: the bound solution's newest node and
   *  its ancestors, then the newest node of every other solution. */
  readonly nodes?: readonly DeliveryNode[] | undefined
  /** sha256 of the delivered Project file's bytes, when the file could be read. */
  readonly sha256?: string | undefined
}

/** A Project hash as the Engine gives it (64 hex, with or without a scheme prefix such as `osc1:`), or undefined. */
function projectHash(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const hex = value.trim().toLowerCase().replace(/^[a-z0-9]+:/, '')
  return /^[0-9a-f]{64}$/.test(hex) ? hex : undefined
}

/**
 * Whether `node` holds the delivered Project: the same Project hash, or the very same bytes. `undefined` when nothing
 * can be compared (no node read, or neither side names a hash the other has).
 */
function holdsDelivered(node: DeliveryNode | undefined, delivered: { hash: string | undefined; sha256: string | undefined }): boolean | undefined {
  if (node === undefined) return undefined
  const checks: boolean[] = []
  if (delivered.sha256 !== undefined && node.sha256 !== undefined) checks.push(node.sha256 === delivered.sha256)
  const hash = projectHash(node.hash)
  if (delivered.hash !== undefined && hash !== undefined) checks.push(hash === delivered.hash)
  return checks.length === 0 ? undefined : checks.includes(true)
}

/** The Project a DELIVERED outcome names: its path (as written) and its hash, when it has them. */
export function deliveredProject(outcome: unknown): { path?: string; hash?: string } {
  const project = (outcome as { project?: { path?: unknown; hash?: unknown } | null } | null)?.project
  const hash = projectHash(project?.hash)
  return {
    ...(typeof project?.path === 'string' && project.path !== '' ? { path: project.path } : {}), ...(hash === undefined ? {} : { hash }),
  }
}

/**
 * What the delivery step marks for a written outcome of solution `solution` (P4.4), or undefined when there is nothing
 * to mark (the outcome is not DELIVERED, or names nothing that can be marked). The mark goes to the node that holds
 * the delivered Project:
 *
 * 1. the last committed node the outcome itself lists, of this solution first, else of any solution (the lead named
 *    it; a node committed with a one-off `--branch` is still the delivered node);
 * 2. else the first of `tree.nodes` that holds the delivered Project (the same Project hash as `outcome.project.hash`,
 *    or the same bytes as the delivered file): the solution's newest node, one of its ancestors (the lead tried one
 *    more change after the delivered run), or another solution's newest node;
 * 3. else the outcome's Project file, to commit with the mark (no node holds it, or nothing could be compared): the
 *    Kit makes the node, or answers the solution's newest node when that already records this state;
 * 4. else (the outcome names no Project at all) the solution's newest node, as long as it is not known to hold another
 *    Project.
 */
export function deliveryTarget(outcome: unknown, solution: string, tree: DeliveryTree = {}):
{ node: string } | { project: string } | undefined {
  const doc = outcome as { status?: unknown; nodes?: unknown; project?: unknown } | null
  if (doc === null || typeof doc !== 'object' || doc.status !== 'DELIVERED') return undefined
  const committed = (Array.isArray(doc.nodes) ? doc.nodes : []).filter((n): n is { id: string; branch?: unknown } =>
    n !== null && typeof n === 'object' && typeof (n as { id?: unknown }).id === 'string' && NODE_ID_PATTERN.test((n as { id: string }).id)
    && (n as { status?: unknown }).status !== 'PENDING_KIT_NODE')
  const own = committed.filter(n => n.branch === undefined || n.branch === null || n.branch === solution)
  const listed = (own.length > 0 ? own : committed).at(-1)?.id
  if (listed !== undefined) return { node: listed }
  const project = deliveredProject(doc)
  const delivered = { hash: project.hash, sha256: tree.sha256 }
  const nodes = tree.nodes ?? []
  const holder = nodes.find(node => holdsDelivered(node, delivered) === true)
  if (holder !== undefined) return { node: holder.id }
  if (project.path !== undefined) return { project: project.path }
  const head = tree.head !== undefined && NODE_ID_PATTERN.test(tree.head) ? tree.head : undefined
  return head !== undefined && holdsDelivered(nodes.find(node => node.id === head), delivered) !== false ? { node: head } : undefined
}

/**
 * The lead's answer in turn `turn` (any turn when unknown): the text parts (not its reasoning) of the Session's last
 * assistant message, or '' when that message belongs to another turn or there is none.
 */
export function finalAnswer(events: readonly { readonly type: string; readonly data?: unknown }[], turn?: number): string {
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i]!
    if (event.type !== 'assistant/message') continue
    const data = event.data as { turn?: unknown; message?: { content?: unknown } } | undefined
    if (turn !== undefined && typeof data?.turn === 'number' && data.turn !== turn) return ''
    const content = data?.message?.content
    if (!Array.isArray(content)) return ''
    return content.filter((part): part is { type: 'text'; text: string } =>
      (part as { type?: unknown })?.type === 'text' && typeof (part as { text?: unknown }).text === 'string')
      .map(part => part.text).join('\n')
  }
  return ''
}

/**
 * The stored answer that ended the last finished turn (`turn/end`): the text of that turn's last assistant message.
 * Empty when there is none, when that message calls a tool, or when a tool was called after the turn ended (later work
 * that answer cannot have stated). The turn a restart lands in has no `turn/end` yet and is never read.
 */
export function turnFinalAnswer(events: readonly { readonly type: string; readonly data?: unknown }[]): string {
  const end = events.findLastIndex(event => event.type === 'turn/end')
  if (end < 0 || events.slice(end + 1).some(event => event.type === 'tool/call')) return ''
  for (let i = end - 1; i >= 0; i--) {
    const event = events[i]!
    if (event.type === 'turn/end') return ''
    if (event.type !== 'assistant/message') continue
    const content = (event.data as { message?: { content?: unknown } } | undefined)?.message?.content
    if (!Array.isArray(content) || content.some(part => (part as { type?: unknown })?.type === 'tool-call')) return ''
    return finalAnswer([event])
  }
  return ''
}

/** The text of a user message: its text parts, verbatim, joined. */
export function messageText(content: unknown): string {
  if (typeof content === 'string') return content
  return contentText(content)
}

/** A plugin notice as the durable user-role message the Session records. */
export function noticeMessage(kind: string, summary: string, text: string): unknown {
  const message = {
    role: 'user',
    id: randomUUID(),
    content: [Object.freeze({ type: 'text', text })],
    source: Object.freeze({ kind, form: 'notice', summary }),
  }
  Object.freeze(message.content)
  return Object.freeze(message)
}

// ------------------------------------------------------------------------------------------------ bindings

/** A helper's Kit mandate, read from the brief path in its prompt. */
export interface Binding {
  /** `task:<name>`, `review:<id>`, or `brief:<file>` for a brief with no task. */
  readonly key: string
  readonly path: string
  readonly role?: string
  readonly task?: string
  readonly review?: string
}

/** A team store: the workspace-wide one, or a bound design's (`.os-optics/designs/<id>/team`). */
const TEAM_STORE = String.raw`\.os-optics\/(?:designs\/[a-z0-9][a-z0-9._-]{0,62}\/)?team`
const BRIEF = new RegExp(`(${TEAM_STORE})\\/(briefs\\/(lead|optical-staff|tactical-commander|secretary)(?:-(.+?))?-\\d+\\.md|reviews\\/(R\\d+)\\/(?:initial-[^/\\s]+\\/)?brief-initial\\.md)`)

/** The Kit mandate a prompt hands over, if it names a Kit brief (of the workspace's team or of a design's). */
export function bindingOf(prompt: string): Binding | undefined {
  const found = BRIEF.exec(prompt)
  if (found === null) return undefined
  const m = found.slice(1)
  const path = `${m[0]!}/${m[1]!}`
  if (m[4] !== undefined) return { key: `review:${m[4]}`, path, review: m[4] }
  if (m[3] !== undefined) return { key: `task:${m[3]}`, path, role: m[2]!, task: m[3] }
  return { key: `brief:${m[1]!}`, path, role: m[2]! }
}

/** The team store a brief is in. Every design numbers its reviews and names its tasks for itself. */
const storeOf = (binding: Binding): string => binding.path.slice(0, binding.path.indexOf('/team/'))
/** What makes two briefs one mandate. */
const mandateOf = (binding: Binding): string => `${storeOf(binding)}\n${binding.key}`

/** One helper already bound to the same mandate. */
export interface BoundHelper {
  readonly id: string
  readonly name: string
  /** Running, or with work queued in its inbox. */
  readonly busy: boolean
  /** The team record shows its end (task instance end or close, review final). */
  readonly ended: boolean
}

export type GuardDecision =
  | { kind: 'allow' }
  | { kind: 'deny'; reason: string; info: { name: string; code: string }; once?: string }

function deny(code: string, reason: string, once?: string): GuardDecision {
  return { kind: 'deny', reason, info: { name: DENIAL_INFO_NAME, code }, ...(once === undefined ? {} : { once }) }
}

/**
 * The dispatch guard for one `subagent`/`subagent_fork` call carrying a Kit brief. `deniedOnce` holds the helper ids
 * already refused once; a refusal of an idle helper returns its id in `once`.
 */
export function dispatchDecision(input: {
  tool: string; binding: Binding; agentPreset: string | undefined; staffOffered: boolean; inFlight: boolean
  roleIsolation?: boolean; taskPersistence?: boolean; hostGuard?: boolean
  bound: readonly BoundHelper[]; deniedOnce: ReadonlySet<string>
  /** What the team record holds of the review the brief belongs to. */
  record?: { readonly kind: string; readonly stages: ReadonlySet<string>; readonly writers?: ReadonlySet<string> } | undefined
}): GuardDecision {
  const { binding } = input
  if (binding.review !== undefined && input.roleIsolation !== false) {
    if (input.tool.includes('fork')) {
      return deny('REVIEW_NOT_INDEPENDENT', `Review ${binding.review} must come from a fresh helper: a forked helper `
        + `inherits your context, so its review is not independent. Call \`subagent\` with \`agent_preset: `
        + `"${STAFF_PRESET}"\` and only the prompt \`os-optics-kit team review start\` returned.`)
    }
    if (input.staffOffered && input.agentPreset !== STAFF_PRESET) {
      return deny('REVIEW_NEEDS_STAFF', `Review ${binding.review} goes to an ${STAFF_PRESET} helper: call \`subagent\` `
        + `again with \`agent_preset: "${STAFF_PRESET}"\` and the same prompt.`)
    }
  }
  if (input.taskPersistence === false && binding.task !== undefined && (input.bound.length || input.inFlight)) {
    return deny('FAREMA_DISABLED', 'This trial assigns each mandate to one instance. Open a new task for new work.')
  }
  if (input.hostGuard === false) return { kind: 'allow' }
  const what = binding.review !== undefined ? `review ${binding.review}` : binding.task !== undefined
    ? `task ${binding.task}` : `brief ${binding.path}`
  const again = `open a new review of the design as it is now: \`os-optics-kit team review start ${input.record?.kind ?? 'optical|mission'}\`, then pass the prompt it returns to a fresh helper`
  if (binding.review !== undefined && input.record?.stages.has('final')) {
    return deny('REVIEW_FINISHED', `Review ${binding.review} is finished. Its brief names the design as it was when the review began, and the Kit takes no `
      + `second judgement for it. If the design changed since, ${again}.`)
  }
  if (input.inFlight) {
    return deny('ALREADY_DISPATCHED', `A helper for ${what} is being started by another call right now. Wait for its `
      + 'name, then use `send_message` to reach it.')
  }
  for (const helper of input.bound) {
    if (helper.busy) {
      return deny('ALREADY_RUNNING', `${helper.name} is already working on ${what}. Do not start a second helper for `
        + `it: use \`send_message\` to ${helper.name} to add or change instructions.`)
    }
  }
  if (binding.review !== undefined && input.record?.stages.has('initial')) {
    const writer = input.bound.find(helper => input.record!.writers?.has(helper.id))
    return deny('REVIEW_HAS_ITS_REVIEWER', `Review ${binding.review} already holds a first judgement, and a review with two writers does not count as independent. `
      + (writer === undefined ? `${again[0]!.toUpperCase()}${again.slice(1)}.` : `\`send_message\` to ${writer.name}, who wrote it, to finish the review; or ${again}.`))
  }
  for (const helper of input.bound) {
    if (!helper.ended && !input.deniedOnce.has(helper.id)) {
      const replace = binding.review !== undefined ? 'call again' : `record ${binding.task !== undefined
        ? `\`os-optics-kit team task instance ${binding.task} ${helper.name} --end --reason "..."\`` : 'its end'}, then call again`
      return deny('HELPER_KEEPS_CONTEXT', `${helper.name} already holds ${what} and keeps its context; \`send_message\` `
        + `to ${helper.name} resumes it. To replace it instead, ${replace} (a repeated call is allowed).`, helper.id)
    }
  }
  return { kind: 'allow' }
}

// ------------------------------------------------------------------------------------------------ journal

/** The Kit's limit for a review focus (characters). */
const FOCUS_MAX = 2000

/**
 * The focus of a host-started review in a workspace whose requirement another conversation recorded: this
 * conversation's first user message, verbatim (cut at the Kit's focus limit, saying so), never a summary.
 */
export function conversationFocus(brief: string, root: string): string {
  const head = 'This conversation\'s request: the user\'s first message in it, quoted verbatim by OS Optics (the '
    + 'workspace\'s recorded requirement comes from another conversation):\n\n'
  const cut = `\n\n[cut here; the full message is the first message of conversation ${root}]`
  const room = FOCUS_MAX - head.length
  return head + (brief.length <= room ? brief : brief.slice(0, room - cut.length) + cut)
}

/** The few team-record facts this module reads. */
export interface JournalFacts {
  readonly exists: boolean
  readonly instanceEnds: ReadonlyMap<string, ReadonlySet<string>>
  readonly closedTasks: ReadonlySet<string>
  /** Kit tasks opened (any task event names one). */
  readonly tasks: ReadonlySet<string>
  readonly reviews: ReadonlyMap<string, RecordedReview>
  /**
   * The conversation (attested root, else session) that opened each review and each task; undefined when the event
   * carries no attestation. A shared workspace holds several conversations' records.
   */
  readonly reviewRoots: ReadonlyMap<string, string | undefined>
  readonly taskRoots: ReadonlyMap<string, ReadonlySet<string | undefined>>
  /** The Sessions that submitted a judgement of each review (attested only). */
  readonly reviewWriters: ReadonlyMap<string, ReadonlySet<string>>
  /** Whether the original requirement is recorded, and by which conversation (undefined: unattested). */
  readonly requirement: { readonly root: string | undefined } | undefined
}

/** The help a conversation (`root`) itself opened in the team record: its reviews and tasks (attested only). */
export function ownKitHelp(facts: JournalFacts, root: string): number {
  let count = 0
  for (const opener of facts.reviewRoots.values()) if (opener === root) count++
  for (const openers of facts.taskRoots.values()) if (openers.has(root)) count++
  return count
}

/** The reviews a conversation (`root`) itself opened (attested only): id and kind. */
export function ownReviewKinds(facts: JournalFacts, root: string): Map<string, string> {
  const out = new Map<string, string>()
  for (const [id, opener] of facts.reviewRoots) {
    const kind = facts.reviews.get(id)?.kind
    if (opener === root && kind !== undefined) out.set(id, kind)
  }
  return out
}

function actorRoot(event: Record<string, unknown>): string | undefined {
  const actor = event.actor as { root?: unknown; session?: unknown } | undefined
  if (typeof actor?.root === 'string' && actor.root !== '') return actor.root
  return typeof actor?.session === 'string' && actor.session !== '' ? actor.session : undefined
}

/** Parse the Kit team journal; events of another schema are ignored. */
export function journalFacts(text: string | undefined): JournalFacts {
  const instanceEnds = new Map<string, Set<string>>()
  const closedTasks = new Set<string>()
  const tasks = new Set<string>()
  const reviews = new Map<string, { kind: string; stages: Set<string>; views: string[] }>()
  const reviewRoots = new Map<string, string | undefined>()
  const reviewWriters = new Map<string, Set<string>>()
  const taskRoots = new Map<string, Set<string | undefined>>()
  let requirement: { root: string | undefined } | undefined
  for (const line of (text ?? '').split('\n')) {
    if (line.trim() === '') continue
    let event: Record<string, unknown>
    try { event = JSON.parse(line) as Record<string, unknown> } catch { continue }
    if (event.schema !== JOURNAL_SCHEMA || event.schema_version !== 1) continue
    if (event.type === 'ledger' && event.kind === 'requirement' && requirement === undefined) requirement = { root: actorRoot(event) }
    if (event.type === 'task' && typeof event.name === 'string') {
      tasks.add(event.name)
      taskRoots.set(event.name, (taskRoots.get(event.name) ?? new Set()).add(actorRoot(event)))
      if (event.action === 'close') closedTasks.add(event.name)
      if (event.action === 'instance' && event.phase === 'end' && typeof event.label === 'string') {
        const ends = instanceEnds.get(event.name) ?? new Set<string>()
        ends.add(event.label)
        instanceEnds.set(event.name, ends)
      }
    }
    if (event.type === 'review' && typeof event.id === 'string') {
      if (event.action === 'start' && typeof event.kind === 'string') {
        reviews.set(event.id, { kind: event.kind, stages: new Set(), views: [] })
        reviewRoots.set(event.id, actorRoot(event))
      }
      if (event.action === 'submit' && typeof event.stage === 'string') {
        reviews.get(event.id)?.stages.add(event.stage)
        const writer = (event.actor as { session?: unknown } | undefined)?.session
        if (typeof writer === 'string') reviewWriters.set(event.id, (reviewWriters.get(event.id) ?? new Set()).add(writer))
      }
    }
    // The frozen views of a review opened with `--inputs`: the first with its start, the history with its release.
    if ((event.type === 'review' || event.type === 'review-history') && typeof event.id === 'string') {
      const view = (event.packet as { view?: unknown } | undefined)?.view
      if (typeof view === 'string') reviews.get(event.id)?.views.push(view)
    }
  }
  return { exists: text !== undefined, instanceEnds, closedTasks, tasks, reviews, reviewRoots, reviewWriters, taskRoots, requirement }
}

/** Whether the team record shows the end of `helper`'s work on `binding`. */
export function recordedEnd(binding: Binding, helper: { id: string; name: string }, facts: JournalFacts): boolean {
  if (binding.review !== undefined) return facts.reviews.get(binding.review)?.stages.has('final') === true
  if (binding.task !== undefined) {
    if (facts.closedTasks.has(binding.task)) return true
    const ends = facts.instanceEnds.get(binding.task)
    const short = helper.name.split('/').at(-1) ?? helper.name
    return ends !== undefined && (ends.has(helper.name) || ends.has(short) || ends.has(helper.id))
  }
  return false
}

// ------------------------------------------------------------------------------------------------ isolation

const TEAM_DIR = new RegExp(TEAM_STORE)
const FILE_TOOLS: ReadonlySet<string> = new Set(['read', 'grep', 'glob', 'read_image'])
/** Whether a Kit command shows the team's records: a `team` lookup, or for a mission review any `node` command but the one the
 * Kit's brief leaves it, `node show NODE --project`. */
function showsTeam([group, name, ...rest]: readonly string[], kind: string): boolean {
  if (group === 'team') return /^(?:status|ledger|brief|route|task)$/.test(name ?? '') || (name === 'review' && rest[0] === 'history')
  return group === 'node' && kind === 'mission' && !(name === 'show' && rest.includes('--project'))
}

/**
 * Before a review helper's first judgement: whether a call would show it the team's records (anchoring). Returns the
 * refusal text, or undefined. File tools may still read the helper's own brief.
 */
export function isolationDenial(tool: string, args: unknown, review: { id: string; kind: string; brief: string }): string | undefined {
  const reason = `Review ${review.id} judges the design before it sees the team's records. Until you submit your `
    + `initial judgement (\`os-optics-kit team review submit ${review.id} --stage initial FILE\`), read only your brief, the `
    + 'project files and your own runs; stage two then gives you the history. (This keeps the first judgement '
    + 'independent; it is not a sandbox.)'
  const record = args as Record<string, unknown> | null
  if (FILE_TOOLS.has(tool)) {
    for (const key of ['file_path', 'path', 'pattern', 'glob']) {
      const value = record?.[key]
      if (typeof value === 'string' && TEAM_DIR.test(value.replace(/\\/g, '/'))
        && !value.replace(/\\/g, '/').endsWith(review.brief)) return reason
    }
    return undefined
  }
  const command = record?.command
  if (typeof command !== 'string') return undefined
  if (TEAM_DIR.test(command.replace(/\\/g, '/').split(review.brief).join(''))) return reason
  return commandsIn(command, tool).some(words => showsTeam(kitArguments(words) ?? [], review.kind)) ? reason : undefined
}

// ------------------------------------------------------------------------------------------------ runtime

interface SessionEventLike { readonly type: string; readonly data?: unknown; readonly surfaceOp?: unknown }
interface LiveAgent extends AgentLike {
  readonly status?: string
  readonly inbox?: { readonly nextTurn?: readonly unknown[]; readonly nextStep?: readonly unknown[] }
  readonly session: AgentLike['session'] & { readEvents?(): Promise<readonly SessionEventLike[]> }
  send?(message: unknown, target: 'next-turn' | 'next-step', wakeup: boolean): void
  steer?(message: unknown): void
}
interface ExecutionLike {
  readonly name: string
  readonly arguments: unknown
  readonly agent?: LiveAgent
  readonly signal?: AbortSignal
  readonly definition?: { readonly parameters?: Record<string, unknown> }
}

/** The `agent_preset` choices a tool definition offers (flat parameter map or JSON-schema `properties`). */
export function presetChoices(parameters: Record<string, unknown> | undefined): readonly unknown[] {
  const properties = (parameters?.properties ?? parameters) as Record<string, { enum?: unknown } | undefined> | undefined
  const choices = properties?.agent_preset?.enum
  return Array.isArray(choices) ? choices : []
}
interface ResultLike { readonly isError: boolean; readonly value?: unknown; readonly content?: unknown; readonly meta?: unknown }
type PreDecision = { kind: 'allow' } | { kind: 'deny'; reason: string; info?: { name: string; code: string } }
  | { kind: 'cancel' } | { kind: 'ask'; reason?: string }
type StepDecision = { kind: 'reject' } | { kind: 'enter'; messages: unknown[]; [key: string]: unknown }

export interface ObserverContext {
  get(name: string): unknown
  on(event: 'tools/pre-execute', listener: (exec: ExecutionLike, next: () => Promise<PreDecision>) => Promise<PreDecision>): unknown
  on(event: 'tools/post-execute', listener: (exec: ExecutionLike, result: ResultLike, next: () => Promise<unknown>) => Promise<unknown>): unknown
  on(event: 'session/event', listener: (session: { readonly header: HeaderLike }, event: SessionEventLike) => void): unknown
  on(event: 'agent/pre-step', listener: (payload: { agent: LiveAgent; signal?: AbortSignal },
                                        next: () => Promise<StepDecision>) => Promise<StepDecision>,
     options?: { prepend?: boolean }): unknown
  on(event: 'working-directory/access', listener: (request: { agent: LiveAgent; path: string | null }, next: () => Promise<string>) => Promise<string>,
     options?: { prepend?: boolean }): unknown
  on(event: 'subagent/start', listener: (info: { id: string }) => void): unknown
  on(event: 'subagent/end', listener: (info: { id: string; parentSessionId: string; stopReason?: string }) => void): unknown
  on(event: 'agent/turn-stopping', listener: (payload: { agent: LiveAgent; turn?: number; signal?: AbortSignal }) => Promise<void>): unknown
  readonly logger?: { warn(message: string, ...args: unknown[]): void; info?(message: string, ...args: unknown[]): void }
}

/** One finished Kit command: its exit (a number, a signal or error name, or null) and output. */
export interface KitRun { readonly exit: number | string | null; readonly stdout: string; readonly stderr: string }
export type KitRunner = (bin: string, args: readonly string[], options: { cwd: string; env: NodeJS.ProcessEnv }) => Promise<KitRun>

/**
 * Where a conversation's design binding comes from (`design-binding.ts` `designBindings`, wired by the plugin Host).
 * Only `bindingFor` is required; the rest default to the contract's layout (`design-binding-contract.ts`).
 */
export interface BindingSource {
  /** The binding of a Session known now (memory), or undefined (unbound or not resolved yet). */
  bindingFor(sessionId: string): DesignBinding | undefined
  /** Resolve (and cache) an agent's binding through its lineage (subagent, rewind, side). */
  ensureBinding?(agent: AgentLike): Promise<DesignBinding | undefined>
  /** The bound design's team journal (`<workspace>/.os-optics/designs/<id>/team/journal.jsonl`). */
  teamJournalOf?(binding: DesignBinding): string
  /** The binding's shell variables (`BINDING_ENV`). */
  envOf?(binding: DesignBinding): Record<string, string>
  /** The Session's effective folder (design-binding.ts `effectiveFolder`): its binding's existing working folder. */
  effectiveFolder?(sessionId: string): string | undefined
}

/** A design's folder: `<workspace>/.os-optics/designs/<id>`. */
export function designDir(binding: DesignBinding): string {
  return join(binding.workspace, DESIGN_STORE_DIR, DESIGNS_DIR, binding.design)
}

/**
 * The binding's shell variables when the source gives none (`DSH_OSO_DESIGN_*`; source provenance is the Host's). The
 * solution is always carried, as `bindingEnv` does: a binding stored before solutions is the solution `main`.
 */
export function bindingVariables(binding: DesignBinding): Record<string, string> {
  return {
    [BINDING_ENV.design]: binding.design,
    [BINDING_ENV.workspace]: binding.workspace,
    [BINDING_ENV.variant]: solutionOf(binding),
    ...(binding.base === undefined ? {} : { [BINDING_ENV.base]: binding.base }),
    ...(binding.dir === undefined || binding.dir === '' ? {} : { [BINDING_ENV.dir]: binding.dir }),
  }
}

/**
 * The binding of `agent` (its own, else its conversation root's), or undefined: unbound, no source, or an error (an
 * unreadable binding is never guessed).
 */
export async function bindingOfAgent(source: BindingSource | undefined, agent: AgentLike, root: string):
Promise<DesignBinding | undefined> {
  if (source === undefined) return undefined
  try {
    const resolved = await source.ensureBinding?.(agent)
    return resolved ?? source.bindingFor(agent.id) ?? (root === agent.id ? undefined : source.bindingFor(root))
  } catch {
    return undefined
  }
}

/** `base` (a `hostCallEnv` result: no inherited `DSH_OSO_*`) plus the binding's variables, when bound. */
export function withBinding(source: BindingSource | undefined, base: NodeJS.ProcessEnv,
                            binding: DesignBinding | undefined): NodeJS.ProcessEnv {
  if (binding === undefined) return base
  let vars: Record<string, string>
  try { vars = source?.envOf?.(binding) ?? bindingVariables(binding) } catch { vars = bindingVariables(binding) }
  return { ...base, ...vars }
}

export interface ObserverOptions {
  trial?: Trial
  /** The design mode in force (`policy.ts` `currentMode()`). */
  modeInForce(): Promise<DesignMode>
  /** The Host process environment (PATH finds the Kit); `process.env` by default. */
  env?: NodeJS.ProcessEnv
  /** Runs a Kit command; a child process by default. */
  runKit?: KitRunner
  /** The platform whose Kit layout and PATH rules apply; `process.platform` by default (tests force `win32`). */
  platform?: NodeJS.Platform
  /**
   * Whether the user stopped the design tree of conversation `root` (the design-stop module); never stopped by default.
   * A stopped tree gets no new notice or review work from this module.
   */
  isStopped?: (root: string) => boolean
  /**
   * The design bindings: the team journal, the outcome and the host's Kit calls follow a bound conversation's design.
   * Absent: every conversation is unbound (the workspace-wide stores, as before design bindings).
   */
  bindings?: BindingSource
}

const KIT_TIMEOUT_MS = 120_000

/**
 * Run one command without a shell and report its exit and output (never throws). The arguments go to the program as
 * an array; on Windows Node quotes each one for the program's C runtime (a `.exe` such as the bundle's Python), so
 * spaces, quotes and shell characters in user text arrive unchanged. A command that is stopped because it takes longer
 * than `timeoutMs` says so in the last line of `stderr`, where callers look for the reason.
 */
export const boundedProcess = (timeoutMs: number, maxBuffer = 1024 * 1024): KitRunner => (bin, args, options) => new Promise((resolve) => {
  execFile(bin, [...args], { cwd: options.cwd, env: options.env, timeout: timeoutMs, maxBuffer, windowsHide: true, shell: false,
                             encoding: 'utf8' }, (error, stdout, stderr) => {
    const failure = error as (NodeJS.ErrnoException & { code?: number | string; signal?: string | null; killed?: boolean }) | null
    const exit = failure === null ? 0 : typeof failure.code === 'number' ? failure.code
      : failure.signal ?? (typeof failure.code === 'string' ? failure.code : null)
    const late = failure?.killed === true && typeof failure.code !== 'string'
    resolve({ exit, stdout: String(stdout ?? ''),
              stderr: String(stderr ?? '') + (late ? `\nit took longer than ${timeoutMs / 1000} s and was stopped` : '') })
  })
})

export const runKitProcess: KitRunner = boundedProcess(KIT_TIMEOUT_MS, 8 * 1024 * 1024)

/** Whether `file` is a regular file the host can start (POSIX: also executable). */
export type KitFileCheck = (file: string, platform: NodeJS.Platform) => Promise<boolean>

const runnableFile: KitFileCheck = async (file, platform) => {
  try {
    if (!(await stat(file)).isFile()) return false
    if (platform !== 'win32') await access(file, constants.X_OK)
    return true
  } catch {
    return false
  }
}

/**
 * The first runnable `command` on `path` (Windows: also with the PATHEXT endings `.exe` and `.com`; never `.cmd` or
 * `.bat`, which Windows can only run through cmd.exe, and user text must never pass through a shell).
 */
export async function findOnPath(command: string, path: string | undefined, platform: NodeJS.Platform = process.platform,
                                 pathExt = process.env.PATHEXT, exists: KitFileCheck = runnableFile): Promise<string | undefined> {
  const endings = platform === 'win32' ? ['', ...(pathExt ?? '.EXE').split(';').filter(e => /^\.(exe|com)$/i.test(e))] : ['']
  for (const dir of (path ?? '').split(platform === 'win32' ? ';' : delimiter)) {
    if (dir === '') continue
    for (const ending of endings) {
      const candidate = join(dir, command + ending)
      if (await exists(candidate, platform)) return candidate
    }
  }
  return undefined
}

/** The variable the OS Optics launcher sets to the packaged app's folder (`oso_launcher.py` `child_environment`). */
export const PACKAGED_ROOT_ENV = 'OS_OPTICS_ROOT'
/**
 * The packaged Kit on Windows: the bundle's Python and these arguments, exactly as the bundle's own
 * `bin\os-optics-kit.cmd` and `.exe` run it (os-optics-agent `tools/oso_bundle.py` WINDOWS_WRAPPER). `-X utf8`: output
 * read here is UTF-8, not the system's ANSI code page.
 */
export const PACKAGED_WINDOWS_PYTHON = ['runtime', 'python', 'python.exe'] as const
export const PACKAGED_KIT_PREFIX: readonly string[] = Object.freeze(['-X', 'utf8', '-s', '-P', '-m', 'os_optics_kit'])
/** The packaged Kit on POSIX: the bundle's own wrapper script (it sets up its Python environment itself). */
export const PACKAGED_POSIX_WRAPPER = ['bin', 'os-optics-kit'] as const

/** How the host starts the Kit. */
export interface KitLaunch {
  readonly file: string
  /** Arguments before the Kit's own (the packaged Python's flags and module). */
  readonly args: readonly string[]
  readonly via: 'packaged' | 'path'
  /** The packaged app's folder (`via: 'packaged'`). */
  readonly root?: string
  /** Variables removed from the Kit's environment (any spelling on Windows). */
  readonly unsetEnv: readonly string[]
  /** Variables always set. */
  readonly setEnv: Readonly<Record<string, string>>
  /** Variables set only when missing or empty. */
  readonly defaultEnv: Readonly<Record<string, string>>
}
/** Why the host cannot start the Kit: the packaged file is missing, or nothing runnable is on PATH. */
export type KitMissing = { readonly missing: 'packaged'; readonly file: string; readonly root: string }
  | { readonly missing: 'path'; readonly path: string }
export type KitCommand = KitLaunch | KitMissing

/** An environment variable, read case-insensitively on Windows (as Windows itself does). */
function envKey(env: NodeJS.ProcessEnv, name: string, platform: NodeJS.Platform): string | undefined {
  if (Object.prototype.hasOwnProperty.call(env, name)) return name
  if (platform !== 'win32') return undefined
  const upper = name.toUpperCase()
  return Object.keys(env).find(key => key.toUpperCase() === upper)
}

function envValue(env: NodeJS.ProcessEnv, name: string, platform: NodeJS.Platform): string | undefined {
  const key = envKey(env, name, platform)
  return key === undefined ? undefined : env[key]
}

/**
 * How the host runs the Kit for the corrective review.
 *
 * - In the packaged app (`OS_OPTICS_ROOT` set by the OS Optics launcher) only the app's own Kit is used; PATH is never
 *   searched, so another Kit installed on the machine cannot answer instead of it. On Windows that is the bundle's
 *   Python with `-X utf8 -s -P -m os_optics_kit` and the environment the bundle's `.cmd` wrapper gives it (no PYTHONHOME or
 *   PYTHONPATH; the data-folder defaults it sets when missing), started directly so the arguments never pass through
 *   cmd.exe. On POSIX it is the bundle's `bin/os-optics-kit` wrapper, which does the same itself. When that file is
 *   missing, the answer names it.
 * - Otherwise (a standalone Harness) `os-optics-kit` on PATH: on Windows only an `.exe` or `.com` (see `findOnPath`).
 *
 * The file is joined with the host's own path rules, so a forced `platform` only picks the layout and the PATH rules.
 */
export async function resolveKitCommand(input: {
  env: NodeJS.ProcessEnv; platform?: NodeJS.Platform; exists?: KitFileCheck
}): Promise<KitCommand> {
  const platform = input.platform ?? process.platform
  const exists = input.exists ?? runnableFile
  const env = input.env
  const given = envValue(env, PACKAGED_ROOT_ENV, platform)
  if (given !== undefined && given !== '') {
    const root = resolve(given)
    if (platform === 'win32') {
      const file = join(root, ...PACKAGED_WINDOWS_PYTHON)
      if (!(await exists(file, platform))) return { missing: 'packaged', file, root }
      const dataDir = envValue(env, 'OS_OPTICS_DATA', platform)
      const data = dataDir === undefined || dataDir === '' ? join(root, 'data') : dataDir
      return {
        file, args: PACKAGED_KIT_PREFIX, via: 'packaged', root,
        unsetEnv: ['PYTHONHOME', 'PYTHONPATH'],
        setEnv: { PYTHONNOUSERSITE: '1' },
        defaultEnv: {
          OPENSCI_CATALOG_DIR: join(data, 'opensci', 'catalog'),
          OPENSCI_CATALOG_CHECK_INTERVAL: '0',
          MPLBACKEND: 'Agg',
          MPLCONFIGDIR: join(data, 'mpl'),
          OS_OPTICS_USER_SKILLS: join(data, 'dsh', 'skills'),
          OS_OPTICS_USER_SETTINGS: join(data, 'oso', 'settings.json'),
        },
      }
    }
    const file = join(root, ...PACKAGED_POSIX_WRAPPER)
    if (!(await exists(file, platform))) return { missing: 'packaged', file, root }
    return { file, args: [], via: 'packaged', root, unsetEnv: [], setEnv: {}, defaultEnv: {} }
  }
  const path = envValue(env, 'PATH', platform) ?? ''
  const found = await findOnPath(KIT_COMMAND, path, platform, envValue(env, 'PATHEXT', platform), exists)
  if (found === undefined) return { missing: 'path', path }
  return { file: found, args: [], via: 'path', unsetEnv: [], setEnv: {}, defaultEnv: {} }
}

/** The Kit's environment: `base` (the lead's, from `hostCallEnv`) with the resolved command's changes. */
export function kitProcessEnv(base: NodeJS.ProcessEnv, command: KitLaunch,
                              platform: NodeJS.Platform = process.platform): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...base }
  for (const name of command.unsetEnv) {
    for (const key of Object.keys(env)) {
      if (key === name || (platform === 'win32' && key.toUpperCase() === name.toUpperCase())) delete env[key]
    }
  }
  for (const [name, value] of Object.entries(command.setEnv)) env[envKey(env, name, platform) ?? name] = value
  for (const [name, value] of Object.entries(command.defaultEnv)) {
    const key = envKey(env, name, platform)
    if (key === undefined || env[key] === undefined || env[key] === '') env[key ?? name] = value
  }
  return env
}

interface RootState {
  readonly branches: Set<string>
  substantive: boolean
  checkpoint: 'none' | 'queued'
  readonly reviewDigests: Set<string>
  /** The one corrective attempt: not made, being made, or made (started, limited, or found after a restart). */
  corrective: 'none' | 'running' | 'done'
  /** The lead recorded `team ledger add strategy` after its checkpoint. */
  decided: boolean
  /** The lead's last evaluation of the design missed the design's own targets (`targetsVerdict`). */
  targetsUnmet: boolean
  /** Consequential design signals so far (the lead's and non-reviewer helpers'), and the last one's step, named
   *  neutrally (`Signal.step`). */
  work: number
  workStep: string
  /** `work` when the root last wrote an outcome (-1: never), and when the last delivery check was made. */
  workAtOutcome: number
  checkedWork: number
  /** Delivery checks made in this conversation (promise 5). */
  deliveryChecks: number
  /** The reviews this conversation had opened at its last design work: they do not cover that work. */
  reviewsAtWork: ReadonlySet<string>
  /** Side studies so far (`isSideStudy`), and their count when each review was first seen finished (null: it finished
   *  before this process read the record, so the studies after it are unknown). */
  studies: number
  readonly finalSeen: Map<string, number | null>
  /** Something that can change what the reviews cover happened since the coverage was last compared (promise 6). */
  coverageDirty: boolean
  /** Coverage notices given in this conversation. */
  coverageNotices: number
  /** The team record was read for `finalSeen` in this process. */
  finalsRead: boolean
  /** The bound solution's newest node when its reviews were last compared with it, and when the root last wrote an outcome. */
  checkedHead?: string | undefined
  headAtOutcome?: string | undefined
  /** A delivery check is being made now. */
  delivering: boolean
  /** What the delivery step already handled in this conversation (`node:<id>`, `project:<hash>`, `commit:<path>`). */
  readonly deliveryMarks: Set<string>
  /** The solutions the lead committed to without naming them (its bound solution at the time), and their requirement. */
  readonly boundSolutions: Set<string>
  boundDesign?: string
}

interface SubagentsLike {
  listDescendants?(id: string): Promise<DescendantEntry[]>
  getProvider?(name: string): { name?: string; inheritsParentContext?: boolean; capabilities?: { agentPreset?: boolean };
                                agentRouteDefaults?: unknown } | undefined
  capacityOf?(caller: unknown): { running: number; limit: number }
  resolveMaxDepth?(configured: undefined): number | undefined
  startActivation?(spec: Record<string, unknown>): Promise<{ name?: string; childId?: string }>
}

interface DescendantEntry { kind?: string; id?: string; activity?: string; path?: string }

/** The observer's state and its bindings to the live runtime. */
export class TeamObserver {
  private readonly roots = new Map<string, Promise<RootState>>()
  private readonly bindings = new Map<string, Promise<Binding | null>>()
  /** Reviews with a frozen view being handed over: by the dispatch, and by its caller and prompt for the child's first step. */
  private readonly viewDispatches = new WeakMap<object, Binding>()
  private readonly viewPrompts = new Map<string, Binding>()
  private readonly pending = new Map<string, unknown[]>()
  /** The coverage summary the root lead last received (promise 6), per root, in its current user turn and since its last
   *  compaction (`forgetCoverage`). */
  private readonly coverageTold = new Map<string, string>()
  private readonly names = new Map<string, string>()
  private readonly inFlight = new Map<string, number>()
  private readonly deniedOnce = new Set<string>()
  private readonly failed = new Set<string>()
  private readonly substantive = new Set<string>()
  /** Roots whose checkpoint reached the lead (it took a step with it). */
  private readonly delivered = new Set<string>()
  /** `subagent*` dispatches in flight, per conversation root. */
  private readonly dispatching = new Map<string, Set<unknown>>()
  /** Design work count per root (a synchronous mirror of `RootState.work`), and its value when the checkpoint arrived. */
  private readonly workCount = new Map<string, number>()
  private readonly checkpointWork = new Map<string, number>()
  /**
   * Steps the root lead began after the step that delivered its checkpoint (promise 4's grace), per root: counted from
   * the Session's `step/start` events as they are recorded (`recorded`), after a restart from the stored ones (`seed`).
   */
  private readonly leadSteps = new Map<string, number>()

  private readonly ctx: ObserverContext
  private readonly options: ObserverOptions
  private readonly trial?: Trial
  private readonly policy: Policy
  private readonly required: readonly ReviewKind[]

  constructor(ctx: ObserverContext, options: ObserverOptions) {
    this.ctx = ctx
    this.options = options
    this.trial = options.trial ?? readTrial(options.env ?? {})
    this.policy = this.trial?.effective ?? DEFAULT_POLICY
    this.required = REVIEW_KINDS.filter(kind => reviewEnabled(this.policy, kind))
  }

  /** Whether the conversation did substantive design work (`DSH_OSO_REVIEW_EXPECTED`). */
  reviewExpected(root: string): boolean { return this.substantive.has(root) }

  /** Notices waiting for an agent's next step. */
  queued(agentId: string): readonly unknown[] { return this.pending.get(agentId) ?? [] }

  /**
   * Whether conversation `root` is held: the user stopped its design tree (`ObserverOptions.isStopped`; a throwing
   * check is not), or archived it (the runtime's archive set: its gate ends every later step `blocked`, so a wake would
   * only record an empty turn). A held conversation gets no notice, wake or review work from this module.
   */
  private stopped(root: string): boolean {
    let stopped = false
    try {
      stopped = this.options.isStopped?.(root) === true
    } catch (error) {
      this.ctx.logger?.warn(`os-optics team observer: the design-stop check failed for ${root}: ${errorText(error)}`)
    }
    return stopped || this.archived(root)
  }

  private archived(root: string): boolean {
    try {
      const ids = this.service<{ readonly archivedSessionIds?: readonly string[] }>('workspaceRegistry')?.archivedSessionIds
      return Array.isArray(ids) && ids.includes(root)
    } catch {
      return false
    }
  }

  private service<T>(name: string): T | undefined {
    try { return this.ctx.get(name) as T | undefined } catch { return undefined }
  }

  /** A Session's header, when the runtime knows it (for the root of a conversation). */
  header(id: string): HeaderLike | undefined { return this.lookup(id) }

  private lookup = (id: string): HeaderLike | undefined => {
    try { return this.service<{ get(id: string): { header: HeaderLike } | undefined }>('sessions')?.get(id)?.header } catch { return undefined }
  }

  private rootOf(agent: AgentLike): string { return rootSessionId(agent.session.header, this.lookup) }

  private queue(agentId: string, message: unknown): void {
    const list = this.pending.get(agentId) ?? []
    list.push(message)
    this.pending.set(agentId, list)
  }

  /**
   * Root state, seeded once per process from the conversation's stored history: the root Session's own earlier notices
   * (a restart never repeats them) and the design signals of the shell calls the root and its helpers already made
   * (so `DSH_OSO_REVIEW_EXPECTED` survives a restart in every mode).
   */
  private state(root: string): Promise<RootState> {
    let state = this.roots.get(root)
    if (state === undefined) {
      state = this.seed(root)
      this.roots.set(root, state)
    }
    return state
  }

  private async seed(root: string): Promise<RootState> {
    const state: RootState = {
      branches: new Set(), substantive: false, checkpoint: 'none', reviewDigests: new Set(), corrective: 'none', decided: false,
      targetsUnmet: false, work: 0, workStep: '', workAtOutcome: -1, checkedWork: 0, deliveryChecks: 0, reviewsAtWork: new Set(), delivering: false,
      deliveryMarks: new Set(), boundSolutions: new Set(), studies: 0, finalSeen: new Map(), coverageDirty: false, coverageNotices: 0, finalsRead: false,
    }
    const own = await this.ownEvents(root)
    let stepsAfterCheckpoint: number | undefined
    let checkpointAt: number | undefined
    for (const [index, event] of own.entries()) {
      // A compaction may have summarised the coverage notice away: compare again at the lead's next step.
      if (compacted(event) && this.coverageTold.delete(root)) state.coverageDirty = true
      if (event.type !== 'user/message') continue
      const message = event.data as { source?: { kind?: unknown }; content?: unknown } | undefined
      const kind = message?.source?.kind
      // A person's message starts a new user turn: the coverage the lead received before it no longer counts.
      if (kind === PERSON_KIND) this.coverageTold.delete(root)
      if (kind === CHECKPOINT_KIND) {
        state.checkpoint = 'queued'
        checkpointAt ??= index
        state.substantive = true
        this.substantive.add(root)
        // A checkpoint in the Session was delivered; a strategy recorded after it is the lead's decision.
        this.delivered.add(root)
        if (storedShellCalls(own.slice(index + 1)).some(isStrategyDecision)) state.decided = true
        // The steps the lead began after its checkpoint step (the runtime records a step's start before the
        // messages it delivers, so the checkpoint step's own start comes before the notice).
        stepsAfterCheckpoint = own.slice(index + 1).filter(later => later.type === 'step/start').length
      }
      // The one corrective attempt was made before a restart: never again.
      if (kind === CORRECTIVE_KIND) state.corrective = 'done'
      if (kind === DELIVERY_KIND) {
        state.deliveryChecks++
        if (summaryAttempted((message?.source as { summary?: unknown } | undefined)?.summary)) state.corrective = 'done'
      }
      if (kind === COVERAGE_KIND) {
        state.coverageNotices++
        const summary = (message?.source as { summary?: unknown } | undefined)?.summary
        if (typeof summary === 'string') this.coverageTold.set(root, summary)
      }
      if (kind === REVIEW_CHECK_KIND) {
        const digest = /\(outcome ([0-9a-f]{16})\)/.exec(contentText(message?.content))?.[1]
        state.reviewDigests.add(digest ?? `unknown-${state.reviewDigests.size}`)
      }
    }
    // Before the helpers' logs are read: a step that starts meanwhile is counted by `recorded`.
    if (stepsAfterCheckpoint !== undefined && !this.leadSteps.has(root)) this.leadSteps.set(root, stepsAfterCheckpoint)
    // Helpers first, the root last: an outcome the root wrote is read as covering the helpers' work (after a restart
    // the order across Sessions is unknown, and the delivery check then errs towards not intervening).
    const sessions = [...(await this.descendants(root)).map(entry => entry.id as string), root]
    for (const id of sessions) {
      const reviewer = id !== root && (await this.binding(id))?.review !== undefined
      for (const call of storedShellCalls(await this.ownEvents(id))) {
        const verdict = id === root ? targetsVerdict(call) : undefined
        if (verdict !== undefined) state.targetsUnmet = verdict === 'unmet'
        const { signal, branches } = classify(call, state.branches)
        for (const branch of branches) state.branches.add(branch)
        if (signal === undefined) continue
        if (signal.kind === 'terminal') {
          if (id === root) state.workAtOutcome = state.work
          continue
        }
        if (signal.kind !== 'engine') {
          state.substantive = true
          this.substantive.add(root)
        }
        if (!reviewer) {
          state.work++
          state.workStep = signal.step ?? signal.detail
          if (isSideStudy(signal)) state.studies++
        }
      }
    }
    // A delivery check made before the restart covers the work done before it; so does the answer that ended the last
    // finished turn after the checkpoint when it already stated the unreviewed scope (in memory that answer set
    // `checkedWork`: the notice is not sent again).
    if (state.deliveryChecks > 0) state.checkedWork = state.work
    if (checkpointAt !== undefined && statesUnreviewed(turnFinalAnswer(own.slice(checkpointAt + 1)))) {
      state.checkedWork = state.work
    }
    const lead = this.service<{ get(id: string): LiveAgent | undefined }>('agents')?.get(root)
    const head = lead === undefined ? undefined : await this.headOf(lead)
    if (state.deliveryChecks > 0 || statesUnreviewed(turnFinalAnswer(own))) state.checkedHead = head
    if (state.workAtOutcome >= 0) state.headAtOutcome = head
    this.workCount.set(root, state.work)
    if (this.delivered.has(root) && !this.checkpointWork.has(root)) this.checkpointWork.set(root, 0)
    return state
  }

  /** A Session's own events (after any fork-inherited prefix), live or stored; empty when unreadable. */
  private async ownEvents(id: string): Promise<readonly SessionEventLike[]> {
    const query = this.service<{ observeSession(id: string, options: { projectionMode: 'none' }): Promise<{
      events: readonly SessionEventLike[]; inheritedEventCount: number; [Symbol.dispose](): void }> }>('sessionQuery')
    if (query === undefined) return []
    try {
      const observation = await query.observeSession(id, { projectionMode: 'none' })
      try {
        return observation.events.slice(observation.inheritedEventCount)
      } finally {
        observation[Symbol.dispose]()
      }
    } catch {
      return []
    }
  }

  /**
   * The Kit mandate a helper Session was started with (from its own first message, cached). The runtime's notice that a
   * helper started in another folder than its parent's (`working-directory`: a bound lead's helper starts in the
   * design's working folder) comes first and is not the mandate.
   */
  binding(childId: string): Promise<Binding | null> {
    let found = this.bindings.get(childId)
    if (found === undefined) {
      found = this.ownEvents(childId).then((events) => {
        const first = firstMessage(events)
        // Nothing said yet: the helper is just starting, so its mandate is not known to be missing.
        if (first === undefined && this.bindings.get(childId) === found) this.bindings.delete(childId)
        const textOf = (event: SessionEventLike | undefined): string => contentText((event?.data as { content?: unknown } | undefined)?.content)
        // The prompt of a frozen view may name no review. The notice this Host added does.
        const view = events.find(event => event.type === 'user/message'
          && (event.data as { source?: { kind?: unknown } } | undefined)?.source?.kind === REVIEW_VIEW_KIND)
        return bindingOf(textOf(view)) ?? bindingOf(textOf(first)) ?? null
      })
      this.bindings.set(childId, found)
    }
    return found
  }

  /** Where the reviewer `agent` of a review with frozen views works, until its final judgement. */
  private async mount(agent: LiveAgent, id: string, review: RecordedReview | undefined): Promise<ReviewMount | undefined> {
    if (review === undefined || review.views.length === 0 || review.stages.has('final')) return undefined
    const workspace = (await this.designOf(agent))?.workspace ?? this.workspace(agent)
    return workspace === undefined ? undefined : mountOf(id, review, workspace)
  }

  /** The folder of a frozen review's reviewer (`working-directory/access`): its inbox, made when missing. */
  async reviewFolder(agent: LiveAgent): Promise<string | undefined> {
    if (!isSubagent(agent.session.header)) return undefined
    const id = (await this.binding(agent.id))?.review
    const mount = id === undefined ? undefined : await this.mount(agent, id, (await this.journal(agent)).reviews.get(id))
    if (mount !== undefined) await mkdir(mount.inbox, { recursive: true })
    return mount?.inbox
  }

  /**
   * The first step of a helper started on a review. Frozen: bind it to the review its dispatch was checked for, and add
   * where its view is; the notice stays in its Session, so the binding is found again after a restart. Any other: add where its
   * brief is and how to name its files.
   */
  async giveView(agent: LiveAgent, decision: StepDecision): Promise<StepDecision> {
    if (decision.kind !== 'enter' || !isSubagent(agent.session.header)) return decision
    // The runtime puts the sender's name in a part of its own before the prompt.
    const parts = decision.messages.flatMap((message) => {
      const { content } = message as { content?: unknown }
      return Array.isArray(content) ? content as { text?: unknown }[] : []
    })
    for (const { text } of parts) {
      const key = `${agent.session.header.parentSession}\n${String(text)}`
      const binding = this.viewPrompts.get(key)
      if (binding?.review === undefined) continue
      this.viewPrompts.delete(key)
      this.bindings.set(agent.id, Promise.resolve(binding))
      const mount = await this.mount(agent, binding.review, (await this.journal(agent)).reviews.get(binding.review))
      if (mount === undefined) return decision
      return { ...decision, messages: [...decision.messages, noticeMessage(REVIEW_VIEW_KIND, `Frozen view of review ${binding.review}`, viewText(mount))] }
    }
    const ordinary = parts.map(({ text }) => bindingOf(String(text))).find(binding => binding?.review !== undefined)
    // Only its first message makes a helper the reviewer: a later one may quote a brief, such as a reviewer's result to its commander.
    if (ordinary?.review !== undefined && this.policy.host_guard && firstMessage(await this.ownEvents(agent.id)) === undefined) {
      const workspace = (await this.designOf(agent))?.workspace ?? this.workspace(agent)
      if (workspace === undefined) return decision
      return { ...decision, messages: [...decision.messages, noticeMessage(REVIEW_FILES_KIND, `Files of review ${ordinary.review}`,
        reviewFilesText(ordinary.review, join(workspace, ordinary.path)))] }
    }
    return decision
  }

  /** The agent's design binding (its conversation's), or undefined when unbound. */
  private designOf(agent: LiveAgent): Promise<DesignBinding | undefined> {
    let root = agent.id
    try { root = this.rootOf(agent) } catch { /* its own id */ }
    return bindingOfAgent(this.options.bindings, agent, root)
  }

  /**
   * The team journal the agent's commands write: its bound design's (`.os-optics/designs/<id>/team`), else the
   * workspace's own (`<cwd>/.os-optics/team`, unbound). A bound conversation never reads the workspace-wide journal.
   */
  private async journalPath(agent: LiveAgent): Promise<string | undefined> {
    const binding = await this.designOf(agent)
    if (binding !== undefined) {
      try {
        return this.options.bindings?.teamJournalOf?.(binding) ?? join(designDir(binding), 'team', 'journal.jsonl')
      } catch {
        return join(designDir(binding), 'team', 'journal.jsonl')
      }
    }
    const dir = this.workspace(agent)
    return dir === undefined ? undefined : join(dir, JOURNAL)
  }

  private async journal(agent: LiveAgent): Promise<JournalFacts> {
    const file = await this.journalPath(agent)
    if (file === undefined) return journalFacts(undefined)
    try {
      return journalFacts(await readFile(file, 'utf8'))
    } catch {
      return journalFacts(undefined)
    }
  }

  private workspace(agent: LiveAgent, cwd?: unknown): string | undefined {
    if (typeof cwd === 'string' && cwd !== '') return cwd
    try {
      return this.service<{ get(session: unknown): string }>('workingDirectory')?.get(agent.session)
    } catch {
      return undefined
    }
  }

  private preset(agent: LiveAgent): string | undefined {
    try {
      return this.service<{ composedPreset(ctx: unknown): string | undefined }>('agentPresets')?.composedPreset(agent.ctx)
        ?? agent.session.header.agentPreset
    } catch {
      return agent.session.header.agentPreset
    }
  }

  private async descendants(root: string): Promise<DescendantEntry[]> {
    const subagents = this.service<{ listDescendants(id: string): Promise<DescendantEntry[]> }>('subagents')
    if (subagents === undefined) return []
    try {
      return (await subagents.listDescendants(root)).filter(entry => entry.kind === 'child' && typeof entry.id === 'string')
    } catch {
      return []
    }
  }

  // ---- tools/pre-execute

  async beforeCall(exec: ExecutionLike): Promise<GuardDecision> {
    const agent = exec.agent
    if (agent === undefined) return { kind: 'allow' }
    const prompt = (exec.arguments as { prompt?: unknown } | null)?.prompt
    if (exec.name.startsWith('subagent') && typeof prompt === 'string') {
      const decision = await this.guardDispatch(exec, agent, prompt)
      if (decision.kind === 'allow') this.inFlightDispatches(this.rootOf(agent)).add(exec)
      return decision
    }
    // Seed the conversation before its first shell call after a restart resolves the shell environment
    // (`DSH_OSO_REVIEW_EXPECTED` is read then).
    const command = (exec.arguments as { command?: unknown } | null)?.command
    if (typeof command === 'string') {
      const state = await this.state(this.rootOf(agent))
      // The outcome is about to be written (delivery): the last moment for the corrective review.
      if (!isSubagent(agent.session.header) && OUTCOME_WRITE.test(withoutHelp(command, exec.name))) {
        await this.correct(agent, state, { kind: 'terminal', detail: 'the outcome is about to be written' }, exec.signal)
      }
    }
    if (!isSubagent(agent.session.header)) return { kind: 'allow' }
    const binding = await this.binding(agent.id)
    if (binding?.review === undefined) return { kind: 'allow' }
    const review = (await this.journal(agent)).reviews.get(binding.review)
    const mount = await this.mount(agent, binding.review, review)
    if (mount !== undefined) {
      const outside = viewDenial(exec.name, exec.arguments, mount)
      return outside === undefined ? { kind: 'allow' } : deny('REVIEW_VIEW_ONLY', outside)
    }
    if (review === undefined || review.stages.has('initial')) return { kind: 'allow' }
    if (earlyHistory(this.policy, review.kind)) return { kind: 'allow' }
    const reason = isolationDenial(exec.name, exec.arguments, { id: binding.review, kind: review.kind, brief: binding.path })
    return reason === undefined ? { kind: 'allow' } : deny('REVIEW_STAGE_ONE', reason)
  }

  private async guardDispatch(exec: ExecutionLike, agent: LiveAgent, prompt: string): Promise<GuardDecision> {
    const root = this.rootOf(agent)
    const facts = await this.journal(agent)
    const view = viewOf(prompt, facts.reviews, id => (facts.reviewRoots.get(id) ?? root) === root)
    if (view !== undefined && 'code' in view) return deny(view.code, view.reason)
    const binding = view === undefined ? bindingOf(prompt) : { key: `review:${view.id}`, path: view.brief, review: view.id }
    if (binding === undefined) return { kind: 'allow' }
    // A helper works in the design its conversation works on: there the judgement would go to another review of that number.
    const design = (await this.designOf(agent))?.design
    const store = storeOf(binding)
    if (binding.review !== undefined && design !== undefined && store.includes('/designs/') && !store.endsWith(`/${design}`)) {
      return deny('REVIEW_OF_ANOTHER_DESIGN', `This brief belongs to review ${binding.review} of requirement ${store.split('/').at(-1)}, and this conversation works on ${design}. `
        + 'Change to that requirement first with the `requirement` tool.')
    }
    const slot = `${root}\n${mandateOf(binding)}`
    const record = binding.review === undefined ? undefined : facts.reviews.get(binding.review)
    const kind = record?.kind
    if (this.policy.team_arch !== 'farema' || (binding.role === 'secretary' && !this.policy.secretary_handoff)
      || (binding.role === 'optical-staff' && !this.policy.optical_review)
      || (binding.role === 'mission-staff' && this.policy.mission_review === 'off')
      || (binding.review !== undefined && this.required.length < REVIEW_KINDS.length
        && !this.required.some(enabled => enabled === kind))) {
      return deny('FAREMA_DISABLED', 'This Kit assignment is disabled by the trial. Do not dispatch a replacement.')
    }
    const agents = this.service<{ get(id: string): LiveAgent | undefined }>('agents')
    const bound: BoundHelper[] = []
    for (const entry of await this.descendants(root)) {
      const id = entry.id as string
      const other = await this.binding(id)
      if (other === null || mandateOf(other) !== mandateOf(binding)) continue
      const live = agents?.get(id)
      const busy = entry.activity === 'running' || live?.status === 'running'
        || (live?.inbox?.nextTurn?.length ?? 0) > 0 || (live?.inbox?.nextStep?.length ?? 0) > 0
      const name = entry.path ?? id
      bound.push({ id, name, busy, ended: recordedEnd(binding, { id, name }, facts) })
    }
    const offered = presetChoices(exec.definition?.parameters).includes(STAFF_PRESET)
    const decision = dispatchDecision({
      tool: exec.name, binding, staffOffered: offered,
      roleIsolation: this.policy.role_isolation, taskPersistence: this.policy.task_persistence,
      hostGuard: this.policy.host_guard,
      ...(record === undefined ? {} : { record: { kind: record.kind, stages: record.stages, writers: facts.reviewWriters.get(binding.review!) ?? new Set() } }),
      agentPreset: (exec.arguments as { agent_preset?: unknown }).agent_preset as string | undefined,
      inFlight: (this.inFlight.get(slot) ?? 0) > 0, bound,
      deniedOnce: new Set([...this.deniedOnce].filter(k => k.startsWith(`${slot}\n`)).map(k => k.slice(slot.length + 1))),
    })
    if (decision.kind === 'deny') {
      if (decision.once !== undefined) this.deniedOnce.add(`${slot}\n${decision.once}`)
      return decision
    }
    this.inFlight.set(slot, (this.inFlight.get(slot) ?? 0) + 1)
    if (view !== undefined) {
      this.viewDispatches.set(exec, binding)
      this.viewPrompts.set(`${agent.id}\n${prompt}`, binding)
    }
    return decision
  }

  // ---- tools/post-execute

  async afterCall(exec: ExecutionLike, result: ResultLike): Promise<void> {
    const agent = exec.agent
    if (agent === undefined) return
    const prompt = (exec.arguments as { prompt?: unknown } | null)?.prompt
    if (exec.name.startsWith('subagent') && typeof prompt === 'string') {
      this.dispatching.get(this.rootOf(agent))?.delete(exec)
      await this.afterDispatch(exec, agent, prompt, result)
      return
    }
    const call = shellCall(exec.arguments, result, exec.name)
    if (call === undefined) return
    const root = this.rootOf(agent)
    const state = await this.state(root)
    // The lead's commit that names no solution writes the one it is bound to: a second solution started with the
    // `requirement` tool is a second line of work exactly as `--branch B` was.
    let bound: string[] = []
    if (call.ok && !isSubagent(agent.session.header) && commitsBoundSolution(call.command, call.tool)) {
      try {
        const binding = await this.designOf(agent)
        if (binding !== undefined) {
          // A solution of another requirement is no second line of this one: what was counted for the requirement the
          // conversation left is forgotten.
          if (state.boundDesign !== binding.design) {
            for (const name of state.boundSolutions) state.branches.delete(name)
            state.boundSolutions.clear()
            state.boundDesign = binding.design
          }
          bound = [solutionOf(binding)]
          state.boundSolutions.add(bound[0]!)
        }
      } catch { bound = [] }
    }
    // A Kit command (a commit, a ledger entry, a review's judgement) or a workspace script may change what the reviews cover.
    if (call.ok && changesRecords(call)) state.coverageDirty = true
    const verdict = isSubagent(agent.session.header) ? undefined : targetsVerdict(call)
    if (verdict !== undefined) state.targetsUnmet = verdict === 'unmet'
    const { signal, branches } = classify(call, state.branches, bound)
    for (const branch of branches) state.branches.add(branch)
    // The lead's own decision after its checkpoint (continue alone, or how it organises the work) is respected.
    if (!isSubagent(agent.session.header) && this.delivered.has(root) && isStrategyDecision(call)) state.decided = true
    if (signal === undefined) return
    // An Engine run is design work (it stales earlier reviews), never on its own a sign that the design outgrew a quick
    // one: simple direct iteration gets no checkpoint, no corrective review and no review expectation.
    if (signal.kind === 'engine') {
      await this.recordWork(agent, root, state, signal)
      return
    }
    if (signal.kind !== 'terminal') {
      state.substantive = true
      this.substantive.add(root)
      await this.recordWork(agent, root, state, signal)
    } else if (!isSubagent(agent.session.header)) {
      state.workAtOutcome = state.work
    }
    // Children never get checkpoints; the root's own calls (nested ones included) decide.
    if (isSubagent(agent.session.header)) return
    if (signal.kind === 'terminal') {
      try { await this.markDelivered(agent, state) } catch (error) { this.ctx.logger?.warn(`os-optics team observer: delivery mark: ${errorText(error)}`) }
      // (the mark may have committed the delivered Project)
      state.headAtOutcome = await this.headOf(agent)
      if (this.policy.host_guard && this.required.length) await this.checkDelivery(agent, state, (result.value as { cwd?: unknown } | undefined)?.cwd)
      return
    }
    if (!this.policy.host_guard) return
    if (state.checkpoint !== 'none') {
      await this.correct(agent, state, signal, exec.signal)
      return
    }
    if (this.stopped(root)) return
    const mode = await this.options.modeInForce()
    if (!wantsCheckpoint({ mode, preset: this.preset(agent), isRoot: true, alreadyNotified: false, signal })) return
    state.checkpoint = 'queued'
    const facts = await this.journal(agent)
    const helpers = (await this.descendants(root)).length
    const text = checkpointText(signal, { helpers, reviews: facts.reviews.size, team: facts.exists }, this.required)
    this.queue(agent.id, noticeMessage(CHECKPOINT_KIND, `Team checkpoint: ${signal.detail}`, text))
  }

  /**
   * Count one piece of consequential design work (promise 5): the lead's, or a helper's that is not a reviewer (a
   * reviewer's own runs are its judgement, not design work). Remembers which reviews of this conversation exist now:
   * they do not cover this work.
   */
  private async recordWork(agent: LiveAgent, root: string, state: RootState, signal: Signal): Promise<void> {
    if (isSubagent(agent.session.header) && (await this.binding(agent.id))?.review !== undefined) return
    const journal = await this.journal(agent)
    // Reviews already finished are finished before this work (a side study after them is not theirs).
    noteFinished(state, journal)
    state.work++
    state.workStep = signal.step ?? signal.detail
    if (isSideStudy(signal)) state.studies++
    state.coverageDirty = true
    this.workCount.set(root, state.work)
    // Every review in the record now (bound: also another conversation's of the same design) predates this work.
    state.reviewsAtWork = new Set(journal.reviews.keys())
  }

  private inFlightDispatches(root: string): Set<unknown> {
    let set = this.dispatching.get(root)
    if (set === undefined) {
      set = new Set()
      this.dispatching.set(root, set)
    }
    return set
  }

  // ---- the corrective review (promise 4)

  /**
   * After an ignored checkpoint and a further costly `signal` of the root lead `agent`: decide, and when it is due make
   * the conversation's one attempt (start the review, or say why it cannot be started). Never throws.
   */
  private async correct(agent: LiveAgent, state: RootState, signal: Signal, abort: AbortSignal | undefined): Promise<void> {
    if (!this.policy.host_guard || !this.policy.optical_review) return
    if (state.corrective !== 'none' || abort?.aborted === true) return
    const root = agent.id
    if (this.stopped(root)) return
    state.corrective = 'running'
    let act = false
    try {
      const journal = await this.journal(agent)
      const verdict = correctiveDecision({
        mode: await this.options.modeInForce(), preset: this.preset(agent), isRoot: !isSubagent(agent.session.header),
        signal, checkpoint: state.checkpoint === 'none' ? 'none' : this.delivered.has(root) ? 'delivered' : 'queued',
        attempted: false, decided: state.decided,
        helpers: (await this.descendants(root)).length + (this.dispatching.get(root)?.size ?? 0),
        // only help this conversation opened: a shared workspace also holds other conversations' reviews and tasks
        kitHelp: ownKitHelp(journal, root),
        // the step in progress (this signal's) has not completed
        steps: Math.max(0, (this.leadSteps.get(root) ?? 0) - 1),
        targetsUnmet: state.targetsUnmet,
      })
      act = verdict.act
      if (!act) return
      const outcome = await this.startReview(agent, journal, abort)
      if (outcome === undefined) return
      const message = 'limit' in outcome
        ? noticeMessage(CORRECTIVE_KIND, `Team: no review started (${outcome.limit.code})`, limitText(signal, outcome.limit))
        : noticeMessage(CORRECTIVE_KIND, `Team: OS Optics started review ${outcome.review} (${outcome.name})`,
                        correctiveText(signal, outcome, this.policy.mission_review !== 'off'))
      if ('limit' in outcome) {
        this.ctx.logger?.warn(`os-optics team observer: no corrective review for conversation ${root}: ${limitReason(outcome.limit)}`)
      } else {
        this.ctx.logger?.info?.(`os-optics team observer: started corrective review ${outcome.review} (${outcome.name}) for conversation ${root}`)
      }
      this.queue(agent.id, message)
    } finally {
      state.corrective = act ? 'done' : 'none'
    }
  }

  /** Run the Kit and start the optical reviewer (promise 4); a concrete limit when any part is impossible. */
  private async startReview(agent: LiveAgent, journal: JournalFacts, abort: AbortSignal | undefined):
  Promise<{ name: string; review: string } | { limit: CorrectiveLimit } | undefined> {
    const { started, failed } = await this.startReviews(agent, journal, ['optical'], abort)
    if (started[0] !== undefined) return { name: started[0].name, review: started[0].review }
    // Neither: the turn was cancelled or the tree stopped before the start; nothing to say.
    return failed[0] === undefined ? undefined : { limit: failed[0].limit }
  }

  /**
   * Run the Kit and start one fresh staff reviewer per kind, in order; for each kind not started, the concrete limit
   * (a limit of the whole runtime applies to every kind). Stops starting when the turn is cancelled or the tree is
   * stopped (those kinds are then in neither list). Never throws.
   */
  private async startReviews(agent: LiveAgent, journal: JournalFacts, kinds: readonly ReviewKind[], abort: AbortSignal | undefined):
  Promise<{ started: StartedReview[]; failed: { kind: ReviewKind; limit: CorrectiveLimit }[] }> {
    if (!this.policy.host_guard) return { started: [], failed: [] }
    kinds = kinds.filter(kind => this.required.includes(kind))
    if (!kinds.length) return { started: [], failed: [] }
    const all = (limit: CorrectiveLimit) => ({ started: [], failed: kinds.map(kind => ({ kind, limit })) })
    const subagents = this.service<SubagentsLike>('subagents')
    // Runtime preconditions first, so the Kit opens no review that nobody could take.
    const binding = await this.designOf(agent)
    const cwd = binding?.workspace ?? this.workspace(agent)
    if (cwd === undefined || cwd === '') return all({ code: 'NO_WORKSPACE' })
    const presets = this.service<{ resolve?(id: string): Promise<{ broken?: unknown }> }>('agentPresets')
    try {
      if (typeof presets?.resolve !== 'function') return all({ code: 'STAFF_PRESET_UNAVAILABLE', detail: 'no preset registry' })
      const staff = await presets.resolve(STAFF_PRESET)
      if (staff.broken !== undefined) {
        return all({ code: 'STAFF_PRESET_UNAVAILABLE', detail: `broken: ${errorText(staff.broken)}` })
      }
    } catch (error) {
      return all({ code: 'STAFF_PRESET_UNAVAILABLE', detail: errorText(error) })
    }
    const provider = subagents?.getProvider?.(FRESH_PROVIDER)
    if (subagents?.startActivation === undefined || provider === undefined) {
      return all({ code: 'NO_FRESH_PROVIDER', detail: `provider "${FRESH_PROVIDER}" is not registered` })
    }
    if (provider.inheritsParentContext === true || provider.capabilities?.agentPreset !== true) {
      return all({ code: 'NO_FRESH_PROVIDER', detail: `provider "${FRESH_PROVIDER}" cannot start a fresh preset child` })
    }
    const capacity = (): CorrectiveLimit | undefined => {
      const now = subagents.capacityOf?.(agent)
      return now !== undefined && now.running >= now.limit ? { code: 'CAPACITY_FULL', running: now.running, limit: now.limit } : undefined
    }
    let maxDepth: number | undefined
    try {
      const full = capacity()
      if (full !== undefined) return all(full)
      maxDepth = subagents.resolveMaxDepth?.(undefined)
    } catch (error) {
      return all({ code: 'START_FAILED', errorCode: (error as { code?: string }).code, message: errorText(error) })
    }
    if (maxDepth !== undefined && maxDepth < 1) return all({ code: 'DEPTH_LIMIT', maxDepth })

    const made = await this.kitFor(agent, cwd, binding)
    if ('limit' in made) return all(made.limit)
    const kit = made.kit
    if (this.trial) {
      const probe = await kit(['mode', 'farema'])
      if (probe.limit) return all(probe.limit)
      if (probe.answer?.active !== true || !this.matchesTrial(probe.answer)) {
        return all({ code: 'KIT_FAILED', command: KIT_COMMAND + ' mode farema', exit: 0,
          kitCode: 'FAREMA_PROFILE_MISMATCH', message: 'The Kit did not confirm this FAREMA assignment.' })
      }
    }
    // The review judges against this conversation's own request: recorded as the requirement when its team record
    // has none, else (another conversation recorded the workspace's requirement) quoted verbatim as the review's
    // focus. A bound design's requirement is that design's own (a continuing conversation shares it): no focus.
    const brief = await this.firstUserMessage(agent.id)
    const focus: string[] = []
    if (journal.requirement === undefined) {
      if (brief === undefined) return all({ code: 'NO_USER_BRIEF' })
      const init = await kit(['team', 'init', '--text', brief, '--source', FIRST_MESSAGE_SOURCE])
      if (init.limit !== undefined && !(init.limit.code === 'KIT_FAILED' && init.limit.kitCode === 'REQUIREMENT_EXISTS')) {
        return all(init.limit)
      }
    } else if (binding === undefined && journal.requirement.root !== agent.id) {
      if (brief === undefined) return all({ code: 'NO_USER_BRIEF' })
      focus.push('--focus', conversationFocus(brief, agent.id))
    }

    const started: StartedReview[] = []
    const failed: { kind: ReviewKind; limit: CorrectiveLimit }[] = []
    for (const kind of kinds) {
      // A cancelled turn or a stopped tree gets no new review work.
      if (abort?.aborted === true || this.stopped(agent.id)) break
      try {
        const full = started.length === 0 ? undefined : capacity()
        if (full !== undefined) { failed.push({ kind, limit: full }); continue }
      } catch (error) {
        failed.push({ kind, limit: { code: 'START_FAILED', errorCode: (error as { code?: string }).code, message: errorText(error) } })
        continue
      }
      const opened = await kit(['team', 'review', 'start', kind, ...focus])
      if (opened.limit !== undefined) { failed.push({ kind, limit: opened.limit }); continue }
      const id = opened.answer?.id
      const prompt = opened.answer?.prompt
      if (typeof id !== 'string' || typeof prompt !== 'string' || prompt === '' || !this.matchesTrial(opened.answer)) {
        failed.push({ kind, limit: { code: 'KIT_FAILED', command: `${KIT_COMMAND} team review start ${kind}`, exit: 0,
                                     message: 'missing review id, prompt or matching FAREMA receipt' } })
        continue
      }
      // One fresh staff child of the lead per review, exactly as the `subagent` tool starts one; its result goes to the
      // lead.
      const route = provider.agentRouteDefaults === undefined
        ? this.service<{ defaultRoute?(): { provider?: string; model?: string } | undefined }>('subagentModelSelection')?.defaultRoute?.()
        : undefined
      try {
        const start = (name: string) => subagents.startActivation!({
          provider: FRESH_PROVIDER,
          label: REVIEWER_LABEL[kind],
          name,
          prompt: [{ type: 'text', text: prompt }],
          parent: agent,
          agentPreset: STAFF_PRESET,
          ...(route?.provider !== undefined && route.model !== undefined
            ? { agentOptions: { provider: route.provider, model: route.model } } : {}),
          ...(maxDepth === undefined ? {} : { maxDepth }),
          signal: abort ?? new AbortController().signal,
          delivery: 'parent',
        })
        // A name stays taken for the whole conversation, also by a finished helper, and a lead may have used this one.
        const child = await start(REVIEWER_NAME[kind]).catch(async (error: unknown) => {
          let taken = error
          for (let n = 2; n <= NAME_TRIES && (taken as { code?: unknown } | null)?.code === 'DUPLICATE_AGENT_NAME'; n++) {
            try { return await start(`${REVIEWER_NAME[kind]}-${n}`) } catch (next) { taken = next }
          }
          throw taken
        })
        const binding = bindingOf(prompt) ?? { key: `review:${id}`, path: `.os-optics/team/reviews/${id}/brief-initial.md`, review: id }
        if (typeof child.childId === 'string') this.bindings.set(child.childId, Promise.resolve(binding))
        started.push({ kind, review: id, name: typeof child.name === 'string' ? child.name : REVIEWER_NAME[kind] })
      } catch (error) {
        failed.push({ kind, limit: { code: 'START_FAILED', errorCode: (error as { code?: string }).code, message: errorText(error) } })
      }
    }
    return { started, failed }
  }

  /**
   * The Kit as the lead `agent` would run it: in `cwd` (its workspace), with its attested identity and its design
   * binding. The packaged app's own Kit, never another one on PATH (`resolveKitCommand`); argv goes to it as an
   * array, without a shell. `kit(args)` never throws: a refusal or failure is a `KIT_FAILED` limit.
   */
  private async kitFor(agent: LiveAgent, cwd: string, binding: DesignBinding | undefined):
  Promise<{ kit: (args: string[]) => Promise<{ answer?: Record<string, unknown>; limit?: CorrectiveLimit }> }
    | { limit: CorrectiveLimit }> {
    const env = this.options.env ?? process.env
    const platform = this.options.platform ?? process.platform
    const command = await resolveKitCommand({ env, platform })
    if ('missing' in command) {
      return { limit: command.missing === 'packaged' ? { code: 'KIT_NOT_FOUND', packaged: command.file }
        : { code: 'KIT_NOT_FOUND', path: command.path } }
    }
    const identity = hostCallEnv(env, { header: agent.session.header, root: agent.id, preset: LEAD_PRESET,
                                        reviewExpected: this.reviewExpected(agent.id) })
    const kitEnv = kitProcessEnv(withBinding(this.options.bindings, identity, binding), command, platform)
    if (this.trial) kitEnv[FAREMA_ENV] = kitEnv[SHELL_TRIAL] = JSON.stringify(this.trial.requested)
    const run = this.options.runKit ?? runKitProcess
    const kit = async (args: string[]): Promise<{ answer?: Record<string, unknown>; limit?: CorrectiveLimit }> => {
      let done: KitRun
      try {
        done = await run(command.file, [...command.args, ...args], { cwd, env: kitEnv })
      } catch (error) {
        done = { exit: null, stdout: '', stderr: errorText(error) }
      }
      const answer = kitAnswer(done.stdout)
      if (done.exit === 0 && answer !== undefined) return { answer }
      const refusal = (kitAnswer(done.stderr)?.error ?? undefined) as { code?: unknown; message?: unknown } | undefined
      const shown = [KIT_COMMAND, ...args.map(arg => (arg.length > 40 || /\s/.test(arg) ? '"..."' : arg))].join(' ')
      return { limit: { code: 'KIT_FAILED', command: shown, exit: done.exit,
                        ...(typeof refusal?.code === 'string' ? { kitCode: refusal.code } : {}),
                        message: typeof refusal?.message === 'string' ? refusal.message.slice(0, 300)
                          : done.exit === 0 ? 'no JSON answer' : lastLine(done.stderr) } }
    }
    return { kit }
  }

  private matchesTrial(answer: Record<string, unknown> | undefined): boolean {
    return !this.trial || (answer?.farema as { sha256?: unknown } | null)?.sha256 === this.trial.sha256
  }

  /**
   * The Kit's own review rows for this conversation's team record (`team status --workspace <ws>`, run as the lead
   * with its design binding), or null when they cannot be read (no Kit, a refusal, no `observations.reviews`).
   */
  private async reviewRows(agent: LiveAgent): Promise<readonly unknown[] | null> {
    const binding = await this.designOf(agent)
    const cwd = binding?.workspace ?? this.workspace(agent)
    if (cwd === undefined || cwd === '') return null
    const made = await this.kitFor(agent, cwd, binding)
    if ('limit' in made) return null
    const status = await made.kit(['team', 'status', '--workspace', cwd])
    const rows = (status.answer?.observations as { reviews?: unknown } | undefined)?.reviews
    return status.limit === undefined && this.matchesTrial(status.answer) && Array.isArray(rows) ? rows : null
  }

  /** The conversation's first message from the user, verbatim (its text parts), or undefined. */
  private async firstUserMessage(root: string): Promise<string | undefined> {
    for (const event of await this.ownEvents(root)) {
      if (event.type !== 'user/message') continue
      const message = event.data as { source?: { kind?: unknown }; content?: unknown } | undefined
      if (message?.source !== undefined && message.source.kind !== 'user') continue
      const text = messageText(message?.content)
      return text.trim() === '' ? undefined : text
    }
    return undefined
  }

  private async afterDispatch(exec: ExecutionLike, agent: LiveAgent, prompt: string, result: ResultLike): Promise<void> {
    const binding = this.viewDispatches.get(exec) ?? bindingOf(prompt)
    if (binding === undefined) return
    const slot = `${this.rootOf(agent)}\n${mandateOf(binding)}`
    const count = (this.inFlight.get(slot) ?? 0) - 1
    if (count > 0) this.inFlight.set(slot, count)
    else this.inFlight.delete(slot)
    if (result.isError) return
    const name = (result.value as { name?: unknown } | undefined)?.name ?? (result.meta as { name?: unknown } | undefined)?.name
    if (typeof name !== 'string') return
    const subagents = this.service<{ resolveName(caller: unknown, name: string, signal: AbortSignal): Promise<string> }>('subagents')
    try {
      const id = await subagents?.resolveName(agent, name, exec.signal ?? new AbortController().signal)
      if (typeof id === 'string') this.bindings.set(id, Promise.resolve(binding))
    } catch { /* the binding is read from the helper's own first message instead */ }
  }

  /** The newest node of the solution `agent` is bound to, or undefined: unbound, or none yet. */
  private async headOf(agent: LiveAgent): Promise<string | undefined> {
    const binding = await this.designOf(agent)
    return binding === undefined ? undefined : nodeOfSolution(designDir(binding), solutionOf(binding))
  }

  /**
   * What the delivery step needs of the bound requirement's tree and of the delivered file (`DeliveryTree`): read from
   * the tree's own files, bounded, never throwing (what cannot be read is left out).
   */
  private async deliveryTree(binding: DesignBinding, solution: string, dir: string, outcome: unknown): Promise<DeliveryTree> {
    const root = designDir(binding)
    const refOf = (name: string): Promise<string | undefined> => nodeOfSolution(root, name)
    const nodeOf = async (id: string): Promise<(DeliveryNode & { parent?: string }) | undefined> => {
      try {
        const identity = (JSON.parse(await readFile(join(root, 'nodes', `${id}.json`), 'utf8')) as { identity?: { project?: { hash?: unknown; sha256?: unknown }; parents?: unknown } }).identity
        const parent = Array.isArray(identity?.parents) ? identity.parents[0] as unknown : undefined
        return {
          id, ...(typeof identity?.project?.hash === 'string' ? { hash: identity.project.hash } : {}),
          ...(typeof identity?.project?.sha256 === 'string' ? { sha256: identity.project.sha256.toLowerCase() } : {}),
          ...(typeof parent === 'string' && NODE_ID_PATTERN.test(parent) ? { parent } : {}),
        }
      } catch { return undefined }
    }
    const head = await refOf(solution)
    const nodes: DeliveryNode[] = []
    const seen = new Set<string>()
    // The solution's newest node and its ancestors (first parents): the delivered state may be a few nodes back.
    for (let id = head, depth = 0; id !== undefined && depth <= DELIVERY_ANCESTORS && !seen.has(id); depth++) {
      seen.add(id)
      const node = await nodeOf(id)
      if (node === undefined) break
      nodes.push(node)
      id = node.parent
    }
    // The newest node of every other solution: a node the lead committed with a one-off `--branch`.
    let names: string[] = []
    try { names = (await readdir(join(root, 'refs', 'heads'))).filter(name => name !== solution && DESIGN_ID_PATTERN.test(name) && !/\.(?:tmp|lock)$/.test(name)).sort() } catch { names = [] }
    for (const name of names.slice(0, DELIVERY_SOLUTIONS)) {
      const id = await refOf(name)
      if (id === undefined || seen.has(id)) continue
      seen.add(id)
      const node = await nodeOf(id)
      if (node !== undefined) nodes.push(node)
    }
    let sha256: string | undefined
    const path = deliveredProject(outcome).path
    if (path !== undefined) {
      try {
        const file = resolve(dir, path)
        if ((await stat(file)).size <= DELIVERY_PROJECT_BYTES) sha256 = createHash('sha256').update(await readFile(file)).digest('hex')
      } catch { sha256 = undefined }
    }
    return { head, nodes, sha256 }
  }

  /**
   * Delivery marks the delivered node (P4.4): after the root lead wrote a DELIVERED outcome for its bound solution, the
   * Host tells the Kit `node mark <node> delivery` for the node that holds the delivered Project (`deliveryTarget`:
   * the node the outcome lists, else the node of the tree whose Project is the delivered one), or
   * `node commit <Project> --mark delivery` for a deliverable no node holds, as the lead would (its identity, its
   * binding, so the commit lands on the bound solution). In every mode and for every preset: the mark records what was
   * delivered, it asks for nothing. Once per node and delivered Project in a conversation (a deliverable that changed
   * is handled again). A Kit without the command (an earlier one) changes nothing and is not an error; any other
   * failure is logged and tried again at the next outcome. Nothing here ever holds, repeats or refuses the delivery.
   */
  private async markDelivered(agent: LiveAgent, state: RootState): Promise<void> {
    const binding = await this.designOf(agent)
    if (binding === undefined) return
    const dir = binding.dir !== undefined && binding.dir !== '' ? binding.dir : binding.workspace
    let outcome: unknown
    try { outcome = JSON.parse(await readFile(join(dir, OUTCOME), 'utf8')) } catch { return }
    if ((outcome as { status?: unknown } | null)?.status !== 'DELIVERED') return
    const solution = solutionOf(binding)
    // A node the outcome itself lists needs nothing of the tree; anything else is looked up there.
    const named = deliveryTarget(outcome, solution)
    const listed = named !== undefined && 'node' in named ? named : undefined
    let tree: DeliveryTree = {}
    if (listed === undefined) { try { tree = await this.deliveryTree(binding, solution, dir, outcome) } catch { tree = {} } }
    const target = listed ?? deliveryTarget(outcome, solution, tree)
    if (target === undefined) return
    // Once per listed node, else once per delivered Project (its hash, else its bytes): the same delivery written again
    // is not marked or committed twice, a deliverable that changed is handled again.
    const identity = deliveredProject(outcome).hash ?? tree.sha256
    const key = listed !== undefined ? `node:${listed.node}` : identity !== undefined ? `project:${identity}`
      : 'node' in target ? `node:${target.node}` : `commit:${target.project}`
    if (state.deliveryMarks.has(key)) return
    state.deliveryMarks.add(key)
    const made = await this.kitFor(agent, 'node' in target ? binding.workspace : dir, binding)
    if ('limit' in made) return
    const done = await made.kit('node' in target ? ['node', 'mark', target.node, 'delivery']
      : ['node', 'commit', target.project, '--mark', 'delivery', '-m', 'Delivered'])
    const what = 'node' in target ? `node ${target.node}` : `Project ${target.project}`
    if (done.limit === undefined) {
      this.ctx.logger?.info?.(`os-optics team observer: delivery of requirement ${binding.design}, solution ${solution}: marked ${what}`)
      return
    }
    const limit = done.limit
    if (limit.code === 'KIT_FAILED' && kitLacksCommand({ code: limit.kitCode, message: limit.message })) {
      this.ctx.logger?.info?.(`os-optics team observer: this Kit has no delivery mark (${what} of requirement ${binding.design} is not marked)`)
      return
    }
    state.deliveryMarks.delete(key)
    this.ctx.logger?.warn(`os-optics team observer: could not mark the delivery of requirement ${binding.design}, solution ${solution} (${what}): ${limitReason(limit)}`)
  }

  private async checkDelivery(agent: LiveAgent, state: RootState, cwd: unknown): Promise<void> {
    if (state.reviewDigests.size >= MAX_REVIEW_CHECKS || this.stopped(agent.id)) return
    if (this.preset(agent) !== LEAD_PRESET || await this.options.modeInForce() !== 'autonomous') return
    // A bound conversation's outcome is in its working copy's folder (`<dir>/deliverable/`, where the workspace script
    // writes it); a binding without a folder (written before working folders; the Host fills it before use) keeps the
    // design's workspace. Unbound: the call's folder.
    const binding = await this.designOf(agent)
    const dir = binding === undefined ? this.workspace(agent, cwd)
      : binding.dir !== undefined && binding.dir !== '' ? binding.dir : binding.workspace
    if (dir === undefined) return
    let bytes: Buffer
    try { bytes = await readFile(join(dir, OUTCOME)) } catch { return }
    const digest = createHash('sha256').update(bytes).digest('hex').slice(0, 16)
    if (state.reviewDigests.has(digest)) return
    let outcome: unknown
    try { outcome = JSON.parse(bytes.toString('utf8')) } catch { return }
    const text = reviewCheckText(outcome, digest, this.required)
    if (text === undefined) return
    state.reviewDigests.add(digest)
    const status = String((outcome as { review: { status: string } }).review.status)
    this.queue(agent.id, noticeMessage(REVIEW_CHECK_KIND, `Review check: outcome ${status}`, text))
  }

  // ---- subagent/start and subagent/end

  /**
   * Remember the name the team uses for a helper while it is live: at its end the runtime has let go of it. Asking the catalog then
   * would be too late, because the starter is already being woken and its step would pass without the notice.
   */
  helperStarted(info: { id: string }): void {
    const helper = this.service<{ get(id: string): LiveAgent | undefined }>('agents')?.get(info.id)
    const name = helper && this.service<{ namesOf(agent: unknown): { self: string } }>('subagents')?.namesOf(helper).self
    if (name !== undefined) this.names.set(info.id, name)
  }

  async afterHelper(info: { id: string; parentSessionId: string; stopReason?: string }): Promise<void> {
    if (!this.policy.host_guard) return
    if (info.stopReason === undefined || !FAILED_STOPS.has(info.stopReason) || this.failed.has(info.id)) return
    this.failed.add(info.id)
    const binding = await this.binding(info.id)
    if (binding === null) return
    // A helper that stopped because the user stopped its design tree leaves no mandate to resume.
    const parent = this.service<{ get(id: string): LiveAgent | undefined }>('agents')?.get(info.parentSessionId)
    if (this.stopped(parent === undefined ? info.parentSessionId : this.rootOf(parent))) return
    const name = this.names.get(info.id) ?? info.id
    const message = noticeMessage(CHILD_FAILED_KIND, `Helper ${name} stopped (${info.stopReason})`,
      binding.task !== undefined && !this.policy.task_persistence
        ? `Helper ${name} stopped. Keep its evidence and close task ${binding.task} without a successor.`
        : childFailedText(name, binding, info.stopReason))
    // A starter that is idle is woken with it (as a helper's completion wakes it); a running one gets it at its next step.
    const starter = this.service<{ get(id: string): LiveAgent | undefined }>('agents')?.get(info.parentSessionId)
    if (starter?.status === 'idle' && typeof starter.send === 'function') starter.send(message, 'next-turn', true)
    else this.queue(info.parentSessionId, message)
  }

  // ---- agent/pre-step

  /** Hand the notices queued for `agentId` to its step; a stopped tree (`root`) gets none, and they are dropped. */
  deliver(agentId: string, decision: StepDecision, root: string = agentId): StepDecision {
    if (decision.kind !== 'enter') return decision
    const queued = this.pending.get(agentId) ?? []
    if (queued.length > 0) this.pending.delete(agentId)
    const notices = queued.length > 0 && this.stopped(root) ? [] : queued
    if (notices.some(notice => (notice as { source?: { kind?: unknown } }).source?.kind === CHECKPOINT_KIND)) {
      this.delivered.add(agentId)
      if (!this.checkpointWork.has(agentId)) this.checkpointWork.set(agentId, this.workCount.get(agentId) ?? 0)
    }
    for (const notice of notices) {
      const source = (notice as { source?: { kind?: unknown; summary?: unknown } }).source
      if (source?.kind === COVERAGE_KIND && typeof source.summary === 'string') this.coverageTold.set(agentId, source.summary)
    }
    if (notices.length === 0) return decision
    return { ...decision, messages: [...decision.messages, ...notices] }
  }

  // ---- session/event

  /**
   * Count the root lead's steps after its checkpoint step from the events the runtime records, by the rule `seed` uses on
   * the stored ones. A pre-step alone does not say whether a step follows: with no message left the runtime either
   * continues after tool results or ends the turn, and only a step it really starts is recorded.
   */
  recorded({ header }: { readonly header: HeaderLike }, event: SessionEventLike): void {
    const sessionId = header.id
    if (event.type === 'step/start') {
      // Its first shell call after a restart needs what the helpers did, from all their logs (0.8 s for 36 MB, 4 s for
      // 200 MB): read them while the model thinks.
      if (!isSubagent(header)) this.state(sessionId).catch(() => undefined)
      const steps = this.leadSteps.get(sessionId)
      if (steps !== undefined) this.leadSteps.set(sessionId, steps + 1)
    } else if (event.type === 'user/message' && !this.leadSteps.has(sessionId)
      && (event.data as { source?: { kind?: unknown } } | undefined)?.source?.kind === CHECKPOINT_KIND) {
      this.leadSteps.set(sessionId, 0)
    }
    if (!isSubagent(header)) this.forgetCoverage(sessionId, event)
  }

  /**
   * The coverage the root lead received counts only in its current user turn and until a compaction (promise 6,
   * harness#170): a person's message forgets it (a change in the new turn is told again, and the delivery check no longer
   * stays silent for it), and so does a finished compaction, which may have summarised the notice away; the coverage is
   * then compared again at the lead's next step.
   */
  private forgetCoverage(root: string, event: SessionEventLike): void {
    if (event.type === 'user/message' && (event.data as { source?: { kind?: unknown } } | undefined)?.source?.kind === PERSON_KIND) {
      this.coverageTold.delete(root)
    } else if (compacted(event) && this.coverageTold.delete(root)) {
      void this.roots.get(root)?.then((state) => { state.coverageDirty = true }, () => undefined)
    }
  }

  // ---- agent/pre-step: review coverage before the answer (promise 6)

  /**
   * Before a step of the root lead: when something that can change what its finished reviews cover happened since the
   * last comparison, and no helper is still working, compare again (one `team status`) and give the lead the coverage
   * (`coverageText`) when it changed in kind: a review stopped or started covering, or a new class of later change
   * appeared. The lead then has the facts before it writes its final answer. Never throws.
   */
  async coverageCheck(agent: LiveAgent, abort: AbortSignal | undefined): Promise<void> {
    const cancelled = (): boolean => abort?.aborted === true
    if (!this.policy.host_guard || !this.required.length || cancelled()) return
    if (isSubagent(agent.session.header)) return
    const root = agent.id
    const state = await this.state(root)
    // Only once the lead had its organisation checkpoint (as for the delivery check): before it, nothing is its design work.
    if (!state.coverageDirty || state.delivering || state.coverageNotices >= MAX_COVERAGE_NOTICES || this.stopped(root)
      || !this.delivered.has(root)) return
    if (this.preset(agent) !== LEAD_PRESET || await this.options.modeInForce() !== 'autonomous') return
    const journal = await this.journal(agent)
    noteFinished(state, journal)
    const bound = await this.designOf(agent)
    // Unbound: this conversation's own finished reviews; bound: the design's (as `reviewCoverage` counts them).
    const finished = [...journal.reviews].some(([id, review]) => review.stages.has('final')
      && this.required.includes(review.kind as ReviewKind) && (bound !== undefined || journal.reviewRoots.get(id) === root))
    if (!finished) { state.coverageDirty = false; return }
    // A helper still at work changes it further: compare when the lead is the one to go on.
    if (await this.waiting(root)) return
    state.coverageDirty = false
    const rows = await this.reviewRows(agent)
    if (rows === null || cancelled()) return
    const entries = this.coverageOf(state, rows, root, bound)
    const summary = coverageSummary(entries)
    const told = this.coverageTold.get(root)
    if (summary === told || (told === undefined && !coverageNews(entries))) return
    state.coverageNotices++
    this.ctx.logger?.info?.(`os-optics team observer: review coverage for conversation ${root}: ${summary}`)
    this.queue(root, noticeMessage(COVERAGE_KIND, summary, coverageText(entries,
      !state.decided && !teamsSwitchedOff(await this.ownEvents(root)))))
  }

  /** The coverage report of `rows` for conversation `root` (promise 6), with the side studies the host saw. */
  private coverageOf(state: RootState, rows: readonly unknown[], root: string, bound: DesignBinding | undefined) {
    const scope = bound === undefined ? undefined : { design: bound.design, variant: bound.variant }
    return coverageReport(rows, root, state.reviewsAtWork, scope, this.required, (id) => {
      const at = state.finalSeen.get(id)
      return at === undefined || at === null ? undefined : state.studies - at
    })
  }

  /** Whether the lead received, before this answer, the coverage that `rows` give now (promise 6). */
  private informed(state: RootState, rows: readonly unknown[] | null, root: string, bound: DesignBinding | undefined): boolean {
    const told = this.coverageTold.get(root)
    return told !== undefined && rows !== null && coverageSummary(this.coverageOf(state, rows, root, bound)) === told
  }

  // ---- agent/turn-stopping (promise 5)

  /**
   * The root lead is about to end its turn (`turn`, when known): the delivery check (`delivery-review.ts`). Returns the
   * notice to steer into the turn, or undefined. Never throws.
   */
  async atStop(agent: LiveAgent, abort: AbortSignal | undefined, turn?: number): Promise<unknown> {
    if (!this.policy.host_guard || !this.required.length) return undefined
    const cancelled = (): boolean => abort?.aborted === true
    if (isSubagent(agent.session.header) || cancelled()) return undefined
    const root = agent.id
    const state = await this.state(root)
    if (state.delivering) return undefined
    state.delivering = true
    try {
      const journal = await this.journal(agent)
      const own = ownReviewKinds(journal, root)
      if (state.work === 0 && own.size === 0) return undefined
      const head = own.size === 0 ? undefined : await this.headOf(agent)
      const events = await this.ownEvents(root)
      const answer = finalAnswer(events, turn)
      /** The delivery check stays silent because the lead had the coverage: log an answer that ignored it (harness#170). */
      const ignored = (): void => {
        const told = this.coverageTold.get(root)
        if (told === undefined || answersCoverage(answer, told)) return
        this.ctx.logger?.warn(`os-optics team observer: coverage ignored in conversation ${root}: the final answer names no `
          + `review and no unreviewed scope after the notice "${told}"`)
      }
      const facts: DeliveryFacts = {
        required: this.required,
        mode: await this.options.modeInForce(), preset: this.preset(agent), isRoot: true, aborted: cancelled(),
        stopped: this.stopped(root), checkpointDelivered: this.delivered.has(root),
        workAfterCheckpoint: state.work > (this.checkpointWork.get(root) ?? Number.POSITIVE_INFINITY),
        unchecked: state.work > state.checkedWork, outcomeAfterWork: state.workAtOutcome === state.work,
        waiting: await this.waiting(root), checks: state.deliveryChecks, covered: new Set(), ownReviews: own.size,
        attempted: state.corrective !== 'none', decided: state.decided, teamsOff: teamsSwitchedOff(events),
        stated: statesUnreviewed(answer),
      }
      // Coverage is the Kit's judgement of finished reviews (`reviewCoverage`), never "a review was opened". The Kit
      // is asked only when this conversation opened a review and every other guard lets the check through.
      let gaps: string[] | undefined
      let records: string[] = []
      let covered: ReadonlySet<ReviewKind> = new Set()
      let rows: readonly unknown[] | null = null
      let informed = false
      if (own.size > 0) {
        // Bound: the design's reviews of this working copy's branch (`reviewCoverage` scope).
        const bound = await this.designOf(agent)
        const scope = bound === undefined ? undefined : { design: bound.design, variant: bound.variant }
        const pre = deliveryDecision({ ...facts, covered: new Set(REVIEW_KINDS) })
        if (pre.act === 'none' && pre.why !== 'covered') {
          // Only the reviews are asked about here: a new version (a script's evaluation of a corrected design) is no signal of
          // consequential work, but the finished reviews judged the version before it.
          const finished = this.required.filter(kind => [...own].some(([id, of]) => of === kind && journal.reviews.get(id)?.stages.has('final')))
          if (!NO_WORK.has(pre.why) || facts.waiting || facts.checks >= MAX_DELIVERY_CHECKS || finished.length === 0
            || head === undefined || head === state.checkedHead || head === state.headAtOutcome) return undefined
          const rows = await this.reviewRows(agent)
          if (rows === null || cancelled()) return undefined
          const later = reviewCoverage(rows, root, new Set(), scope, finished)
          const missing = finished.filter(kind => !later.covered.has(kind))
          state.checkedHead = head
          if (missing.length === 0 || facts.stated) return undefined
          // The lead had this coverage before its answer (promise 6): the answer is the one it chose to write.
          if (this.informed(state, rows, root, bound)) { ignored(); return undefined }
          state.deliveryChecks++
          this.ctx.logger?.info?.(`os-optics team observer: delivery check for conversation ${root}: ${missing.join(', ')} review before the newest version`)
          return noticeMessage(DELIVERY_KIND, deliverySummary(0, false, missing), surfaceText('the newest version of the design', missing,
            facts.teamsOff ? 'teams-off' : facts.decided ? 'decided' : 'own-reviews', true, later.gaps, later.records))
        }
        rows = await this.reviewRows(agent)
        const coverage = reviewCoverage(rows, root, state.reviewsAtWork, scope, this.required)
        informed = this.informed(state, rows, root, bound)
        if (cancelled()) return undefined
        state.checkedHead = head
        covered = coverage.covered
        gaps = coverage.gaps
        records = coverage.records
      }
      const verdict = deliveryDecision({ ...facts, covered })
      if (verdict.act === 'none' && verdict.why === 'stated') {
        // The answer already states the unreviewed scope: this scope needs no word (after an app restart the seed
        // reads it back from the stored answer of the last finished turn, `turnFinalAnswer`).
        state.checkedWork = state.work
        this.ctx.logger?.info?.(`os-optics team observer: delivery check for conversation ${root}: the answer states the unreviewed scope`)
        return undefined
      }
      if (verdict.act === 'none') return undefined
      if (verdict.act === 'surface' && informed) {
        // The lead received this very coverage before it wrote its answer (promise 6): a second message would make the
        // user read a second answer. The scope is checked.
        state.checkedWork = state.work
        this.ctx.logger?.info?.(`os-optics team observer: delivery check for conversation ${root}: the lead had the review coverage before its answer`)
        ignored()
        return undefined
      }
      // Once per scope: this work is checked whatever comes of it.
      state.checkedWork = state.work
      state.deliveryChecks++
      if (verdict.act === 'surface') {
        this.ctx.logger?.info?.(`os-optics team observer: delivery check for conversation ${root}: unreviewed ${verdict.missing.join(', ')} (${verdict.why})`)
        return noticeMessage(DELIVERY_KIND, deliverySummary(0, false, verdict.missing),
          surfaceText(state.workStep, verdict.missing, verdict.why, own.size > 0, gaps, records))
      }
      // The host's one review attempt of this conversation (shared with the corrective review).
      state.corrective = 'done'
      const { started, failed } = await this.startReviews(agent, journal, verdict.kinds, abort)
      if (cancelled() || (started.length === 0 && failed.length === 0)) return undefined
      for (const miss of failed) {
        this.ctx.logger?.warn(`os-optics team observer: no ${miss.kind} review at delivery for conversation ${root}: ${limitReason(miss.limit)}`)
      }
      if (started.length > 0) {
        this.ctx.logger?.info?.(`os-optics team observer: started delivery reviews ${started.map(r => `${r.review} (${r.name})`).join(', ')} for conversation ${root}`)
      }
      return noticeMessage(DELIVERY_KIND, deliverySummary(started.length, true, failed.map(miss => miss.kind)),
        startedText(state.workStep, started, failed.map(miss => ({ kind: miss.kind, reason: limitReason(miss.limit) }))))
    } finally {
      state.delivering = false
    }
  }

  /** Whether a helper of the conversation is still working or being started: the lead waits, it does not deliver. */
  private async waiting(root: string): Promise<boolean> {
    if ((this.dispatching.get(root)?.size ?? 0) > 0) return true
    const agents = this.service<{ get(id: string): LiveAgent | undefined }>('agents')
    for (const entry of await this.descendants(root)) {
      const live = agents?.get(entry.id as string)
      if (live?.status === 'running' || (live?.inbox?.nextTurn?.length ?? 0) > 0 || (live?.inbox?.nextStep?.length ?? 0) > 0) {
        return true
      }
    }
    return false
  }
}

/** The source kind of a person's own message (not a retry, which repeats the turn it is in). */
const PERSON_KIND = 'user'

/** A compaction that finished: what the model saw before it may now be a summary. */
function compacted(event: SessionEventLike): boolean {
  if (event.type !== 'compaction/end') return false
  const error = (event.data as { error?: unknown } | undefined)?.error
  return error === undefined || error === null
}

/** A Session's first message, the runtime's notice of its working folder aside. */
const firstMessage = (events: readonly SessionEventLike[]): SessionEventLike | undefined => events.find(event => event.type === 'user/message'
  && (event.data as { source?: { kind?: unknown } } | undefined)?.source?.kind !== 'working-directory')

/** The newest node of solution `name` in the design folder `root`, or undefined. */
async function nodeOfSolution(root: string, name: string): Promise<string | undefined> {
  try {
    const node = (await readFile(join(root, 'refs', 'heads', name), 'utf8')).trim()
    return NODE_ID_PATTERN.test(node) ? node : undefined
  } catch { return undefined }
}

function errorText(error: unknown): string {
  if (error instanceof Error) return error.message.slice(0, 300)
  if (typeof error === 'string') return error.slice(0, 300)
  try { return JSON.stringify(error).slice(0, 300) } catch { return String(error) }
}

function lastLine(text: string): string {
  return text.trim().split('\n').at(-1)?.slice(0, 300) ?? ''
}

/** Register the observer's listeners on `ctx`; returns it so `identity-env.ts` can read `reviewExpected`. */
export function installTeamObserver(ctx: ObserverContext, options: ObserverOptions): TeamObserver {
  const observer = new TeamObserver(ctx, options)
  const warn = (what: string, error: unknown): void => {
    ctx.logger?.warn(`os-optics team observer: ${what} failed: ${error instanceof Error ? error.message : String(error)}`)
  }
  ctx.on('tools/pre-execute', async (exec, next) => {
    let decision: GuardDecision = { kind: 'allow' }
    try { decision = await observer.beforeCall(exec) } catch (error) { warn('guard', error) }
    if (decision.kind === 'deny') return { kind: 'deny', reason: decision.reason, info: decision.info }
    return next()
  })
  ctx.on('tools/post-execute', async (exec, result, next) => {
    const decision = await next()
    try { await observer.afterCall(exec, result) } catch (error) { warn('signal', error) }
    return decision
  })
  ctx.on('subagent/start', (info) => {
    try { observer.helperStarted(info) } catch (error) { warn('helper start', error) }
  })
  ctx.on('subagent/end', (info) => {
    void observer.afterHelper(info).catch((error: unknown) => { warn('helper end', error) })
  })
  ctx.on('agent/pre-step', async (payload, next) => {
    let decision = await next()
    if (payload.signal?.aborted === true) return decision
    try { decision = await observer.giveView(payload.agent, decision) } catch (error) { warn('review view', error) }
    // What the finished reviews cover, before the lead writes its answer (promise 6).
    try { await observer.coverageCheck(payload.agent, payload.signal) } catch (error) { warn('review coverage', error) }
    let root = payload.agent.id
    try { root = rootSessionId(payload.agent.session.header, id => observer.header(id)) } catch { /* the agent's own id */ }
    return observer.deliver(payload.agent.id, decision, root)
  }, { prepend: true })
  // Outside the design binding's listener, whose folder is the live project. A failure fails the access: the reviewer
  // never works in the live project instead.
  ctx.on('working-directory/access', async (request, next) => {
    const folder = await next()
    return request.path === null ? await observer.reviewFolder(request.agent) ?? folder : folder
  }, { prepend: true })
  ctx.on('session/event', (session, event) => { observer.recorded(session, event) })
  // Before the root lead's answer stands: one delivery check per scope of unreviewed work (promise 5). A notice is
  // steered into the turn, so the lead reads it before the turn closes.
  ctx.on('agent/turn-stopping', async (payload) => {
    let message: unknown
    try { message = await observer.atStop(payload.agent, payload.signal, payload.turn) } catch (error) { warn('delivery check', error) }
    if (message === undefined || payload.signal?.aborted === true) return
    if (typeof payload.agent.steer === 'function') payload.agent.steer(message)
    else payload.agent.send?.(message, 'next-step', true)
  })
  return observer
}
