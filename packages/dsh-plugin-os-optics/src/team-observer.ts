/**
 * Team observer: who actually does the design work, and whether its reviews are independent.
 *
 * The lead's prompt tells it to organise a team when a design turns out large, but a model can keep working alone and
 * still call its own checks "reviews". This module watches what the agents actually do and keeps three promises,
 * without step, time or agent-count thresholds:
 *
 * 1. **One organisation checkpoint per conversation.** Successful shell calls are classified into design signals
 *    (`classify`): a second design branch or a Kit route, an evaluation criterion or an optimisation/study run, an
 *    optimisation whose requirement is still unmet, manufacturing work (tolerance, sensitivity, DFX, CAD export,
 *    catalog candidates, lens search), and the terminal `outcome.py write`. At the root lead's first non-terminal
 *    signal, in Autonomous mode, the lead gets ONE notice (source kind `os-optics-team-checkpoint`) naming the signal
 *    and asking it to decide now: delegate, commission independent reviews from fresh staff, or continue alone and
 *    record why. Helpers never get it; User-Directed mode and other presets get none. The notice is found again in
 *    the root Session's own events after a restart, so it never repeats.
 * 2. **One delivery review check per outcome.** When the root lead writes `deliverable/outcome.json` and its `review`
 *    block (outcome schema v2) says UNREVIEWED or PARTIAL, the lead gets one notice (`os-optics-review-check`) per
 *    outcome file content, at most two per conversation: commission the missing reviews, or finish and state the
 *    unreviewed scope apart from the physical results. The host never starts a review itself.
 * 3. **Bound helpers stay single.** A helper whose prompt carries a Kit brief (`.os-optics/team/briefs/...` or
 *    `.os-optics/team/reviews/RN/brief-initial.md`) is bound to that Kit task or review. A second dispatch of the same
 *    brief is refused while the first helper is running or has work queued (`send_message` reaches it), and refused
 *    once while it is idle or cold without a recorded end (then allowed, so the lead keeps authority). A review brief
 *    must go to a fresh `os-optics-staff` helper, never through `subagent_fork`. When a bound helper fails, its
 *    starter gets one notice (`os-optics-team-child-failed`): the mandate stays open. Before a review helper submits
 *    its first judgement it cannot read the team's records through the file tools or name them in a shell command, so
 *    it judges the design first. That is a guard against accidental anchoring, not a sandbox: a shell command can
 *    still reach any file.
 *
 * The notices are plugin notices, never human input (the unattended audit does not count them). The Kit records who
 * did what (`identity-env.ts` attests it); this module only reads the Kit journal's `task` and `review*` events.
 */
import { createHash, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { LEAD_PRESET, type DesignMode } from './policy.ts'
import { isSubagent, rootSessionId, type AgentLike, type HeaderLike } from './identity-env.ts'

export const CHECKPOINT_KIND = 'os-optics-team-checkpoint'
export const REVIEW_CHECK_KIND = 'os-optics-review-check'
export const CHILD_FAILED_KIND = 'os-optics-team-child-failed'
/** Every message source kind this module writes: plugin notices, never human input. */
export const NOTICE_KINDS: readonly string[] = Object.freeze([CHECKPOINT_KIND, REVIEW_CHECK_KIND, CHILD_FAILED_KIND])
export const STAFF_PRESET = 'os-optics-staff'
export const COMMANDER_PRESET = 'os-optics-commander'
/** Review checks per conversation, whatever the outcome files say. */
export const MAX_REVIEW_CHECKS = 2
export const DENIAL_INFO_NAME = 'OsOpticsTeam'
const FAILED_STOPS: ReadonlySet<string> = new Set(['error', 'aborted', 'max-tokens'])
const JOURNAL = '.os-optics/team/journal.jsonl'
const OUTCOME = 'deliverable/outcome.json'
const JOURNAL_SCHEMA = 'os-optics-kit.team.event'

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    /** The OS Optics organisation checkpoint (once per conversation). */
    'os-optics-team-checkpoint': { kind: 'os-optics-team-checkpoint'; form: 'notice'; summary: string }
    /** The OS Optics delivery review check (once per outcome). */
    'os-optics-review-check': { kind: 'os-optics-review-check'; form: 'notice'; summary: string }
    /** A helper bound to a Kit task or review stopped without finishing. */
    'os-optics-team-child-failed': { kind: 'os-optics-team-child-failed'; form: 'notice'; summary: string }
  }
}

// ------------------------------------------------------------------------------------------------ signals

export type SignalKind = 'routes' | 'criteria' | 'unmet-after-optimisation' | 'manufacturing' | 'terminal'
export interface Signal { readonly kind: SignalKind; readonly detail: string }

/** One finished shell call, as the classifier sees it. */
export interface ShellCall { readonly command: string; readonly ok: boolean; readonly output: string }

const KIT = String.raw`(?:\bos-optics-kit|\bos_optics_kit)\s+`
const BRANCH = String.raw`[^;&|\n]*?--branch(?:=|\s+)(['"]?)([^\s'";&|]+)\1`
const COMMIT_BRANCH = new RegExp(`${KIT}node\\s+commit\\b${BRANCH}`, 'g')
const EVALUATE_BRANCH = new RegExp(String.raw`\bevaluate\.py\b${BRANCH}`, 'g')
const ROUTE_OPEN = new RegExp(`${KIT}team\\s+route\\s+open\\b`)
const CRITERION = new RegExp(`${KIT}team\\s+ledger\\s+add\\s+criterion\\b`)
const OPTIMISE_OR_STUDY = new RegExp(`${KIT}(optimize|study)\\b`)
const OPTIMISE_OR_SWEEP = new RegExp(`${KIT}(optimize|sweep)\\b`)
const NOT_MET = /"(?:outcome|requirement_outcome)"\s*:\s*"(?:FAIL|UNKNOWN|OUT_OF_MODEL)"|"(?:assessment|status)"\s*:\s*"UNMET"|"UNMET"/
const MANUFACTURING = new RegExp(`${KIT}(tolerance|sensitivity|dfx|candidates|cad\\s+export)\\b|\\bos-optics-lens\\b`)
const OUTCOME_WRITE = /\boutcome\.py\s+write\b/
const WRITTEN = /"status"\s*:\s*"WRITTEN"/

/** The shell call in a tool execution: any tool whose arguments carry a `command` string. */
export function shellCall(args: unknown, result: { isError: boolean; value?: unknown; content?: unknown }): ShellCall | undefined {
  const command = (args as { command?: unknown } | null)?.command
  if (typeof command !== 'string') return undefined
  const value = result.value as { exitCode?: unknown; stdout?: { text?: unknown } } | undefined
  const exit = value?.exitCode
  const stdout = typeof value?.stdout?.text === 'string' ? value.stdout.text : contentText(result.content)
  return { command, ok: !result.isError && (exit === undefined || exit === 0), output: stdout }
}

/**
 * The shell calls a Session's stored events record, in order: each `tool/call` with a `command` argument paired with
 * its appended `tool/result`. A stored result keeps only the tool's text, so a non-zero exit is read from the bash
 * tool's `[exit code: N]` marker. Used to rebuild a conversation's design signals after an app restart.
 */
export function storedShellCalls(events: readonly { readonly type: string; readonly data?: unknown; readonly surfaceOp?: unknown }[]): ShellCall[] {
  const commands = new Map<string, string>()
  const out: ShellCall[] = []
  for (const event of events) {
    if (event.type === 'tool/call') {
      const data = event.data as { callId?: unknown; arguments?: unknown } | undefined
      let args = data?.arguments
      if (typeof args === 'string') { try { args = JSON.parse(args) } catch { args = undefined } }
      const command = (args as { command?: unknown } | null | undefined)?.command
      if (typeof data?.callId === 'string' && typeof command === 'string') commands.set(data.callId, command)
    } else if (event.type === 'tool/result' && (event.surfaceOp === undefined || event.surfaceOp === 'append')) {
      const message = (event.data as { message?: { toolCallId?: unknown; isError?: unknown; content?: unknown } } | undefined)?.message
      const id = message?.toolCallId
      const command = typeof id === 'string' ? commands.get(id) : undefined
      if (command === undefined) continue
      commands.delete(id as string)
      const output = contentText(message?.content)
      out.push({ command, ok: message?.isError !== true && !/\[exit code: (?!0\])-?\d+\]/.test(output), output })
    }
  }
  return out
}

function contentText(content: unknown): string {
  if (!Array.isArray(content)) return ''
  return content.map(part => (typeof (part as { text?: unknown })?.text === 'string' ? (part as { text: string }).text : ''))
    .join('\n')
}

/** Design branches a command names (`node commit --branch B`, `evaluate.py --branch B`). */
export function branchesOf(command: string): string[] {
  const out: string[] = []
  for (const pattern of [COMMIT_BRANCH, EVALUATE_BRANCH]) {
    for (const match of command.matchAll(pattern)) if (match[2] !== undefined) out.push(match[2])
  }
  return out
}

/**
 * The design signal of one successful shell call, given the branches seen before in this conversation. Failed calls
 * give none. Returns the branches the call named, so the caller can remember them.
 */
export function classify(call: ShellCall, branchesSeen: ReadonlySet<string>): { signal?: Signal; branches: string[] } {
  if (!call.ok) return { branches: [] }
  const branches = branchesOf(call.command)
  const signal = classifyCommand(call, branches, branchesSeen)
  return signal === undefined ? { branches } : { signal, branches }
}

function classifyCommand(call: ShellCall, branches: readonly string[], seen: ReadonlySet<string>): Signal | undefined {
  const { command, output } = call
  if (OUTCOME_WRITE.test(command) && WRITTEN.test(output)) return { kind: 'terminal', detail: 'the outcome was written' }
  const optimise = OPTIMISE_OR_SWEEP.exec(command)
  if (optimise !== null && NOT_MET.test(output)) {
    return { kind: 'unmet-after-optimisation', detail: `an ${optimise[1]} run left a requirement unmet` }
  }
  const all = new Set(seen)
  for (const branch of branches) {
    if (!all.has(branch)) {
      all.add(branch)
      if (all.size >= 2) return { kind: 'routes', detail: `a second design branch (${branch})` }
    }
  }
  if (ROUTE_OPEN.test(command)) return { kind: 'routes', detail: 'a design route was opened' }
  if (CRITERION.test(command)) return { kind: 'criteria', detail: 'an evaluation criterion was recorded' }
  const run = OPTIMISE_OR_STUDY.exec(command)
  if (run !== null) return { kind: 'criteria', detail: `an ${run[1]} run sets an evaluation function` }
  const made = MANUFACTURING.exec(command)
  if (made !== null) {
    const what = made[1] === undefined ? 'a lens catalog search' : `${made[1].replace(/\s+/g, ' ')} work`
    return { kind: 'manufacturing', detail: `manufacturing-side work started (${what})` }
  }
  return undefined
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
    && input.signal !== undefined && input.signal.kind !== 'terminal'
}

/** The checkpoint notice: it names the signal and asks for a decision; it is not an order. */
export function checkpointText(signal: Signal, state: TeamState): string {
  const lines = [
    `OS Optics team checkpoint (once per conversation): ${signal.detail}. This design is no longer a quick one. `
      + 'Decide now how it is organised, and record the decision.',
  ]
  const init = state.team ? '' : '`os-optics-kit team init --text "<the user\'s request>"`, '
  if (state.helpers === 0 || state.reviews === 0) {
    if (state.helpers === 0) {
      lines.push(`- Delegate a part: ${init}\`os-optics-kit team task open NAME --mandate "..."\`, `
        + '`os-optics-kit team brief tactical-commander --task NAME`, then `subagent` with '
        + `\`agent_preset: "${COMMANDER_PRESET}"\` and only the prompt the brief returned.`)
    }
    lines.push(`- Commission independent reviews: ${state.helpers === 0 ? '' : init}`
      + '`os-optics-kit team review start optical` (and `mission`), then `subagent` with '
      + `\`agent_preset: "${STAFF_PRESET}"\` and only the returned prompt. A review you write yourself or start `
      + 'through `subagent_fork` is not independent.')
  } else {
    lines.push(`- You already started ${state.helpers} helper(s) and ${state.reviews} review(s): check that every `
      + 'open part has an owner and that the final design will get fresh optical and mission reviews.')
  }
  lines.push('- Or continue alone: record why with `os-optics-kit team ledger add strategy "..."`.')
  lines.push('An explicit decision from the user about how to organise the work wins over this checkpoint. '
    + 'It will not be repeated.')
  return lines.join('\n')
}

/** The delivery review notice for one outcome document, or undefined when its review needs no word. */
export function reviewCheckText(outcome: unknown, digest: string): string | undefined {
  const review = (outcome as { review?: unknown } | null)?.review as
    { status?: unknown; unreviewed_scope?: unknown } | undefined
  const status = review?.status
  if (status !== 'UNREVIEWED' && status !== 'PARTIAL') return undefined
  const scope = Array.isArray(review?.unreviewed_scope)
    ? review.unreviewed_scope.filter((item): item is string => typeof item === 'string').slice(0, 6)
    : []
  return [
    `OS Optics review check (outcome ${digest}): the outcome you wrote says its review is ${status}.`
      + (scope.length > 0 ? ` Unreviewed: ${scope.join('; ')}.` : ''),
    '- To review it: `os-optics-kit team review start optical` (and/or `mission`), then `subagent` with '
      + `\`agent_preset: "${STAFF_PRESET}"\` and only the returned prompt; write the outcome again when they finish.`,
    '- Otherwise finish now: in your final message state the unreviewed scope apart from the physical results, and '
      + 'never call the work reviewed.',
  ].join('\n')
}

/** The notice to the agent that started a bound helper which stopped without finishing. */
export function childFailedText(name: string, binding: Binding, stopReason: string): string {
  const what = binding.review !== undefined ? `review ${binding.review}` : binding.task !== undefined
    ? `task ${binding.task}` : `brief ${binding.path}`
  const end = binding.task !== undefined
    ? `\`os-optics-kit team task instance ${binding.task} ${name} --end --reason "..."\``
    : 'its end in the team record'
  return `OS Optics team: helper ${name} (${what}) stopped (${stopReason}) before finishing. Its mandate stays open. `
    + `Resume it with \`send_message\` to ${name} (it keeps its context), or record ${end} and start a replacement `
    + 'with a fresh brief.'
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

const BRIEF = /\.os-optics\/team\/(briefs\/(lead|optical-staff|tactical-commander|secretary)(?:-(.+?))?-\d+\.md|reviews\/(R\d+)\/brief-initial\.md)/

/** The Kit mandate a prompt hands over, if it names a Kit brief. */
export function bindingOf(prompt: string): Binding | undefined {
  const m = BRIEF.exec(prompt)
  if (m === null) return undefined
  const path = `.os-optics/team/${m[1]!}`
  if (m[4] !== undefined) return { key: `review:${m[4]}`, path, review: m[4] }
  if (m[3] !== undefined) return { key: `task:${m[3]}`, path, role: m[2]!, task: m[3] }
  return { key: `brief:${m[1]!}`, path, role: m[2]! }
}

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
  bound: readonly BoundHelper[]; deniedOnce: ReadonlySet<string>
}): GuardDecision {
  const { binding } = input
  if (binding.review !== undefined) {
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
  const what = binding.review !== undefined ? `review ${binding.review}` : binding.task !== undefined
    ? `task ${binding.task}` : `brief ${binding.path}`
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
  for (const helper of input.bound) {
    if (!helper.ended && !input.deniedOnce.has(helper.id)) {
      const end = binding.task !== undefined
        ? `\`os-optics-kit team task instance ${binding.task} ${helper.name} --end --reason "..."\``
        : binding.review !== undefined ? 'its final judgement' : 'its end'
      return deny('HELPER_KEEPS_CONTEXT', `${helper.name} already holds ${what} and keeps its context; \`send_message\` `
        + `to ${helper.name} resumes it. To replace it instead, record ${end}, then call again (a repeated call is `
        + 'allowed).', helper.id)
    }
  }
  return { kind: 'allow' }
}

// ------------------------------------------------------------------------------------------------ journal

/** The few team-record facts this module reads. */
export interface JournalFacts {
  readonly exists: boolean
  readonly instanceEnds: ReadonlyMap<string, ReadonlySet<string>>
  readonly closedTasks: ReadonlySet<string>
  readonly reviews: ReadonlyMap<string, { kind: string; stages: ReadonlySet<string> }>
}

/** Parse the Kit team journal; events of another schema are ignored. */
export function journalFacts(text: string | undefined): JournalFacts {
  const instanceEnds = new Map<string, Set<string>>()
  const closedTasks = new Set<string>()
  const reviews = new Map<string, { kind: string; stages: Set<string> }>()
  for (const line of (text ?? '').split('\n')) {
    if (line.trim() === '') continue
    let event: Record<string, unknown>
    try { event = JSON.parse(line) as Record<string, unknown> } catch { continue }
    if (event.schema !== JOURNAL_SCHEMA || event.schema_version !== 1) continue
    if (event.type === 'task' && typeof event.name === 'string') {
      if (event.action === 'close') closedTasks.add(event.name)
      if (event.action === 'instance' && event.phase === 'end' && typeof event.label === 'string') {
        const ends = instanceEnds.get(event.name) ?? new Set<string>()
        ends.add(event.label)
        instanceEnds.set(event.name, ends)
      }
    }
    if (event.type === 'review' && typeof event.id === 'string') {
      if (event.action === 'start' && typeof event.kind === 'string') reviews.set(event.id, { kind: event.kind, stages: new Set() })
      if (event.action === 'submit' && typeof event.stage === 'string') reviews.get(event.id)?.stages.add(event.stage)
    }
  }
  return { exists: text !== undefined, instanceEnds, closedTasks, reviews }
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

const TEAM_DIR = '.os-optics/team'
const FILE_TOOLS: ReadonlySet<string> = new Set(['read', 'grep', 'glob', 'read_image'])
const TEAM_COMMAND = new RegExp(`\\.os-optics/team\\b|${KIT}team\\s+(status|ledger|brief|route|task|review\\s+history)\\b`)
const NODE_HISTORY = new RegExp(`${KIT}node\\s+(log|show)\\b`)

/**
 * Before a review helper's first judgement: whether a call would show it the team's records (anchoring). Returns the
 * refusal text, or undefined. File tools may still read the helper's own brief.
 */
export function isolationDenial(tool: string, args: unknown, review: { id: string; kind: string; brief: string }): string | undefined {
  const reason = `Review ${review.id} judges the design before it sees the team's records. Until you submit your `
    + `initial judgement (\`os-optics-kit team review submit ${review.id} initial ...\`), read only your brief, the `
    + 'project files and your own runs; stage two then gives you the history. (This keeps the first judgement '
    + 'independent; it is not a sandbox.)'
  const record = args as Record<string, unknown> | null
  if (FILE_TOOLS.has(tool)) {
    for (const key of ['file_path', 'path', 'pattern', 'glob']) {
      const value = record?.[key]
      if (typeof value === 'string' && value.replace(/\\/g, '/').includes(TEAM_DIR)
        && !value.replace(/\\/g, '/').endsWith(review.brief)) return reason
    }
    return undefined
  }
  const command = record?.command
  if (typeof command !== 'string') return undefined
  const cleaned = command.split(review.brief).join('')
  if (TEAM_COMMAND.test(cleaned)) return reason
  if (review.kind === 'mission' && NODE_HISTORY.test(command) && !/--project\b/.test(command)) return reason
  return undefined
}

// ------------------------------------------------------------------------------------------------ runtime

interface SessionEventLike { readonly type: string; readonly data?: unknown; readonly surfaceOp?: unknown }
interface LiveAgent extends AgentLike {
  readonly status?: string
  readonly inbox?: { readonly nextTurn?: readonly unknown[]; readonly nextStep?: readonly unknown[] }
  readonly session: AgentLike['session'] & { readEvents?(): Promise<readonly SessionEventLike[]> }
  send?(message: unknown, target: 'next-turn' | 'next-step', wakeup: boolean): void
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
  on(event: 'agent/pre-step', listener: (payload: { agent: LiveAgent; signal?: AbortSignal },
                                        next: () => Promise<StepDecision>) => Promise<StepDecision>,
     options?: { prepend?: boolean }): unknown
  on(event: 'subagent/end', listener: (info: { id: string; parentSessionId: string; stopReason?: string }) => void): unknown
  readonly logger?: { warn(message: string, ...args: unknown[]): void }
}

export interface ObserverOptions {
  /** The design mode in force (`policy.ts` `currentMode()`). */
  modeInForce(): Promise<DesignMode>
}

interface RootState {
  readonly branches: Set<string>
  substantive: boolean
  checkpoint: 'none' | 'queued'
  readonly reviewDigests: Set<string>
}

interface DescendantEntry { kind?: string; id?: string; activity?: string; path?: string }

/** The observer's state and its bindings to the live runtime. */
export class TeamObserver {
  private readonly roots = new Map<string, Promise<RootState>>()
  private readonly bindings = new Map<string, Promise<Binding | null>>()
  private readonly pending = new Map<string, unknown[]>()
  private readonly inFlight = new Map<string, number>()
  private readonly deniedOnce = new Set<string>()
  private readonly failed = new Set<string>()
  private readonly substantive = new Set<string>()

  private readonly ctx: ObserverContext
  private readonly options: ObserverOptions

  constructor(ctx: ObserverContext, options: ObserverOptions) {
    this.ctx = ctx
    this.options = options
  }

  /** Whether the conversation did substantive design work (`DSH_OSO_REVIEW_EXPECTED`). */
  reviewExpected(root: string): boolean { return this.substantive.has(root) }

  /** Notices waiting for an agent's next step. */
  queued(agentId: string): readonly unknown[] { return this.pending.get(agentId) ?? [] }

  private service<T>(name: string): T | undefined {
    try { return this.ctx.get(name) as T | undefined } catch { return undefined }
  }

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
    const state: RootState = { branches: new Set(), substantive: false, checkpoint: 'none', reviewDigests: new Set() }
    for (const event of await this.ownEvents(root)) {
      if (event.type !== 'user/message') continue
      const message = event.data as { source?: { kind?: unknown }; content?: unknown } | undefined
      const kind = message?.source?.kind
      if (kind === CHECKPOINT_KIND) {
        state.checkpoint = 'queued'
        state.substantive = true
        this.substantive.add(root)
      }
      if (kind === REVIEW_CHECK_KIND) {
        const digest = /\(outcome ([0-9a-f]{16})\)/.exec(contentText(message?.content))?.[1]
        state.reviewDigests.add(digest ?? `unknown-${state.reviewDigests.size}`)
      }
    }
    const sessions = [root, ...(await this.descendants(root)).map(entry => entry.id as string)]
    for (const id of sessions) {
      for (const call of storedShellCalls(await this.ownEvents(id))) {
        const { signal, branches } = classify(call, state.branches)
        for (const branch of branches) state.branches.add(branch)
        if (signal !== undefined && signal.kind !== 'terminal') {
          state.substantive = true
          this.substantive.add(root)
        }
      }
    }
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

  /** The Kit mandate a helper Session was started with (from its own first message), cached. */
  binding(childId: string): Promise<Binding | null> {
    let found = this.bindings.get(childId)
    if (found === undefined) {
      found = this.ownEvents(childId).then((events) => {
        const first = events.find(event => event.type === 'user/message')
        const text = contentText((first?.data as { content?: unknown } | undefined)?.content)
        return bindingOf(text) ?? null
      })
      this.bindings.set(childId, found)
    }
    return found
  }

  private async journal(agent: LiveAgent): Promise<JournalFacts> {
    const dir = this.workspace(agent)
    if (dir === undefined) return journalFacts(undefined)
    try {
      return journalFacts(await readFile(join(dir, JOURNAL), 'utf8'))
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
    if (exec.name.startsWith('subagent') && typeof prompt === 'string') return this.guardDispatch(exec, agent, prompt)
    // Seed the conversation before its first shell call after a restart resolves the shell environment
    // (`DSH_OSO_REVIEW_EXPECTED` is read then).
    if (typeof (exec.arguments as { command?: unknown } | null)?.command === 'string') await this.state(this.rootOf(agent))
    if (!isSubagent(agent.session.header)) return { kind: 'allow' }
    const binding = await this.binding(agent.id)
    if (binding?.review === undefined) return { kind: 'allow' }
    const review = (await this.journal(agent)).reviews.get(binding.review)
    if (review === undefined || review.stages.has('initial')) return { kind: 'allow' }
    const reason = isolationDenial(exec.name, exec.arguments, { id: binding.review, kind: review.kind, brief: binding.path })
    return reason === undefined ? { kind: 'allow' } : deny('REVIEW_STAGE_ONE', reason)
  }

  private async guardDispatch(exec: ExecutionLike, agent: LiveAgent, prompt: string): Promise<GuardDecision> {
    const binding = bindingOf(prompt)
    if (binding === undefined) return { kind: 'allow' }
    const root = this.rootOf(agent)
    const slot = `${root}\n${binding.key}`
    const facts = await this.journal(agent)
    const agents = this.service<{ get(id: string): LiveAgent | undefined }>('agents')
    const bound: BoundHelper[] = []
    for (const entry of await this.descendants(root)) {
      const id = entry.id as string
      if ((await this.binding(id))?.key !== binding.key) continue
      const live = agents?.get(id)
      const busy = entry.activity === 'running' || live?.status === 'running'
        || (live?.inbox?.nextTurn?.length ?? 0) > 0 || (live?.inbox?.nextStep?.length ?? 0) > 0
      const name = entry.path ?? id
      bound.push({ id, name, busy, ended: recordedEnd(binding, { id, name }, facts) })
    }
    const offered = presetChoices(exec.definition?.parameters).includes(STAFF_PRESET)
    const decision = dispatchDecision({
      tool: exec.name, binding, staffOffered: offered,
      agentPreset: (exec.arguments as { agent_preset?: unknown }).agent_preset as string | undefined,
      inFlight: (this.inFlight.get(slot) ?? 0) > 0, bound,
      deniedOnce: new Set([...this.deniedOnce].filter(k => k.startsWith(`${slot}\n`)).map(k => k.slice(slot.length + 1))),
    })
    if (decision.kind === 'deny') {
      if (decision.once !== undefined) this.deniedOnce.add(`${slot}\n${decision.once}`)
      return decision
    }
    this.inFlight.set(slot, (this.inFlight.get(slot) ?? 0) + 1)
    return decision
  }

  // ---- tools/post-execute

  async afterCall(exec: ExecutionLike, result: ResultLike): Promise<void> {
    const agent = exec.agent
    if (agent === undefined) return
    const prompt = (exec.arguments as { prompt?: unknown } | null)?.prompt
    if (exec.name.startsWith('subagent') && typeof prompt === 'string') {
      await this.afterDispatch(exec, agent, prompt, result)
      return
    }
    const call = shellCall(exec.arguments, result)
    if (call === undefined) return
    const root = this.rootOf(agent)
    const state = await this.state(root)
    const { signal, branches } = classify(call, state.branches)
    for (const branch of branches) state.branches.add(branch)
    if (signal === undefined) return
    if (signal.kind !== 'terminal') {
      state.substantive = true
      this.substantive.add(root)
    }
    // Children never get checkpoints; the root's own calls (nested ones included) decide.
    if (isSubagent(agent.session.header)) return
    if (signal.kind === 'terminal') {
      await this.checkDelivery(agent, state, (result.value as { cwd?: unknown } | undefined)?.cwd)
      return
    }
    if (state.checkpoint !== 'none') return
    const mode = await this.options.modeInForce()
    if (!wantsCheckpoint({ mode, preset: this.preset(agent), isRoot: true, alreadyNotified: false, signal })) return
    state.checkpoint = 'queued'
    const facts = await this.journal(agent)
    const helpers = (await this.descendants(root)).length
    const text = checkpointText(signal, { helpers, reviews: facts.reviews.size, team: facts.exists })
    this.queue(agent.id, noticeMessage(CHECKPOINT_KIND, `Team checkpoint: ${signal.detail}`, text))
  }

  private async afterDispatch(exec: ExecutionLike, agent: LiveAgent, prompt: string, result: ResultLike): Promise<void> {
    const binding = bindingOf(prompt)
    if (binding === undefined) return
    const slot = `${this.rootOf(agent)}\n${binding.key}`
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

  private async checkDelivery(agent: LiveAgent, state: RootState, cwd: unknown): Promise<void> {
    if (state.reviewDigests.size >= MAX_REVIEW_CHECKS) return
    if (this.preset(agent) !== LEAD_PRESET || await this.options.modeInForce() !== 'autonomous') return
    const dir = this.workspace(agent, cwd)
    if (dir === undefined) return
    let bytes: Buffer
    try { bytes = await readFile(join(dir, OUTCOME)) } catch { return }
    const digest = createHash('sha256').update(bytes).digest('hex').slice(0, 16)
    if (state.reviewDigests.has(digest)) return
    let outcome: unknown
    try { outcome = JSON.parse(bytes.toString('utf8')) } catch { return }
    const text = reviewCheckText(outcome, digest)
    if (text === undefined) return
    state.reviewDigests.add(digest)
    const status = String((outcome as { review: { status: string } }).review.status)
    this.queue(agent.id, noticeMessage(REVIEW_CHECK_KIND, `Review check: outcome ${status}`, text))
  }

  // ---- subagent/end

  async afterHelper(info: { id: string; parentSessionId: string; stopReason?: string }): Promise<void> {
    if (info.stopReason === undefined || !FAILED_STOPS.has(info.stopReason) || this.failed.has(info.id)) return
    this.failed.add(info.id)
    const binding = await this.binding(info.id)
    if (binding === null) return
    const helper = this.service<{ get(id: string): LiveAgent | undefined }>('agents')?.get(info.id)
    let name = info.id
    try {
      if (helper !== undefined) {
        name = this.service<{ namesOf(agent: unknown): { self: string } }>('subagents')?.namesOf(helper).self ?? name
      }
    } catch { /* keep the id */ }
    const message = noticeMessage(CHILD_FAILED_KIND, `Helper ${name} stopped (${info.stopReason})`,
      childFailedText(name, binding, info.stopReason))
    // A starter that is idle is woken with it (as a helper's completion wakes it); a running one gets it at its next step.
    const starter = this.service<{ get(id: string): LiveAgent | undefined }>('agents')?.get(info.parentSessionId)
    if (starter?.status === 'idle' && typeof starter.send === 'function') starter.send(message, 'next-turn', true)
    else this.queue(info.parentSessionId, message)
  }

  // ---- agent/pre-step

  deliver(agentId: string, decision: StepDecision): StepDecision {
    if (decision.kind !== 'enter') return decision
    const notices = this.pending.get(agentId)
    if (notices === undefined || notices.length === 0) return decision
    this.pending.delete(agentId)
    return { ...decision, messages: [...decision.messages, ...notices] }
  }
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
  ctx.on('subagent/end', (info) => {
    void observer.afterHelper(info).catch((error: unknown) => { warn('helper end', error) })
  })
  ctx.on('agent/pre-step', async (payload, next) => {
    const decision = await next()
    if (payload.signal?.aborted === true) return decision
    return observer.deliver(payload.agent.id, decision)
  }, { prepend: true })
  return observer
}
