/**
 * "Stop all work in this conversation": a user stop for a conversation's lead and every helper it still runs, without
 * archive.
 *
 * The runtime's own Stop on the conversation cancels only the lead's turn (`session.cancel`: `agent.cancel({ kind:
 * 'user' }, { keepInbox: true })`); its helpers (subagent descendants) keep working, and the upstream way to stop them
 * is "Stop and archive", whose internal stop (`workspace/session-stop`) cancels the turn, the running descendants, the
 * owned jobs and the active schedules, while the durable archive set blocks every later step of the lineage (the
 * archived-session `agent/pre-step` gate). This module reuses the same pieces without the archive:
 *
 * 1. **The record** (`DesignStops`, `isDesignStopped`): the Host's record of the conversations the user stopped as a
 *    whole. It is written before any stop is issued, so the wakes the stops cause are already covered, and it holds
 *    until the user sends that conversation (its lead) a new message. It is durable: with `OS_OPTICS_DATA_DIR` it is
 *    kept in `<data>/oso/run/design-stops.json` (written atomically on every change), so an app restart, an archive
 *    and its undo, or reopening the conversation later never turn a user stop into "completed" (Harness #38; the
 *    status answer says `stopped` and since when, `stoppedAt`). "Stop and archive" (the runtime's
 *    `workspace/session-stop`) is a user stop of the whole conversation too: it is recorded the same way (the runtime
 *    itself stops the work), and undoing the archive keeps the record; only the user's next message lifts it.
 * 2. **The gate** (`agent/pre-step`): while a conversation is stopped, no member of its tree (the lead, every helper)
 *    enters a model step. A late wake (a helper's settlement or `subagent/end` notice, a queued message, a plugin
 *    notice) proposes a step that is rejected, so the turn ends `blocked` without a model request, exactly as for an
 *    archived Session. The lead's claimed messages go back to its inbox to keep late results for the user's next
 *    message. A stopped helper's claim ends with its turn (see HelperClaims). A new user message to the lead lifts the
 *    record (`agent/inbox/inserted`); a user message sent straight to one helper lets that helper work again, and its
 *    report waits at the still stopped lead.
 * 3. **The stop** (`stopDesign`): verifies that the id names a top-level conversation (not a helper, which is part of
 *    a conversation), collects its helpers from the parent-owned catalogs (`subagents.listDescendants`) and the live
 *    Agents whose subagent ancestry leads to it, interrupts every running helper deepest first with the runtime's user
 *    interrupt (`subagents.interrupt(id, { kind: 'user' })`, what the helper's own Stop button calls), stops the lead
 *    with the user's own Stop, waits a few seconds for them to end, and answers per helper. A shell command that began
 *    as an ordinary call and that the shell tool moved to the background at its time limit is stopped too
 *    (`stopMovedCommands`). Jobs started in the background on purpose, an open Viewer (however it was started) and
 *    schedules are not touched: they make no model request, and the page the user looks at is theirs to keep; the
 *    status says how many jobs still run, and how many moved commands there are to stop.
 *    Their completion notices wake nothing while the record holds. Unrelated conversations are never touched.
 * 4. **The route** (`design-stop-contract.ts`): one exact route on the runtime's authenticated `/api` channel.
 */
import { readFileSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { programArgs } from './command-line.ts'
import { writeJsonAtomic } from './import-files.ts'
import {
  DESIGN_STOP_MAX_ROWS, DESIGN_STOP_PATH, DESIGN_STOP_SCHEMA, STOP_OUTCOMES, parseDesignStopRequest,
  type DesignHelper, type DesignStatusAnswer, type DesignStopAnswer, type DesignStopError, type StopOutcome, type StopRow,
} from './design-stop-contract.ts'
import { MODEL_WAIT_KEY } from './run-outcome.ts'
import { textLines } from './team-control/shell-rules.ts'

/** How long a stop waits for the stopped agents to end before it answers (`stopping` past it). */
export const STOP_SETTLE_MS = 5000

interface StopRecord {
  /** Helpers known when the design was stopped (also those whose Sessions are not loaded now). */
  readonly members: Set<string>
  /** Inbox message ids that were there at the stop or were put back by the gate: they are not the user's new message. */
  readonly known: Set<string>
  /** Helpers the user messaged directly since the stop: they may work again. */
  readonly allowed: Set<string>
  readonly at: number
}

/** The durable record's file, below `OS_OPTICS_DATA_DIR`. */
export const DESIGN_STOPS_FILE = ['oso', 'run', 'design-stops.json'] as const
export const DESIGN_STOPS_SCHEMA = 'os-optics.design-stops'
/** Inbox message ids kept per record (the newest): enough to tell a put-back message from the user's new one. */
const KNOWN_MAX = 512

/** The durable record's path for a Host environment, or undefined (no data folder: this process only). */
export function designStopsFile(env: Readonly<Record<string, string | undefined>>): string | undefined {
  const dir = env.OS_OPTICS_DATA_DIR
  return dir !== undefined && dir !== '' && isAbsolute(dir) ? join(dir, ...DESIGN_STOPS_FILE) : undefined
}

const ids = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [])

/** Messages the user writes: in the chat box, or as the answer to a question left open (the runtime's timed questions). */
const USER_KINDS: ReadonlySet<unknown> = new Set(['user', 'user-question-reply'])

/** The Host's record of user-stopped design trees, by the conversation's top-level Session id. */
export class DesignStops {
  private readonly records = new Map<string, StopRecord>()
  /** The conversations whose record this process changed. The others are as the file has them. */
  private readonly own = new Set<string>()
  private readonly now: () => number
  private file: string | undefined
  private warn: ((message: string) => void) | undefined
  constructor(now: () => number = Date.now) { this.now = now }

  /**
   * Keep the record in `file` from now on (undefined: in this process only): the stops already there are read first
   * (records of this process win), then every change is written atomically.
   */
  persistTo(file: string | undefined, warn?: (message: string) => void): void {
    this.file = file
    this.warn = warn
    if (file === undefined) return
    this.save()
  }

  /**
   * Take over the records of conversations that another process on this data folder (a headless run beside the
   * workbench) stopped or lifted. An unreadable file changes nothing.
   */
  private reread(file: string): void {
    let doc: { schema?: unknown; v?: unknown; stops?: unknown } | undefined
    try { doc = JSON.parse(readFileSync(file, 'utf8')) as typeof doc } catch { return }
    if (doc?.schema !== DESIGN_STOPS_SCHEMA || doc.v !== 1 || doc.stops === null || typeof doc.stops !== 'object') return
    for (const root of [...this.records.keys()]) if (!this.own.has(root)) this.records.delete(root)
    for (const [root, raw] of Object.entries(doc.stops as Record<string, unknown>)) {
      const rec = raw as { at?: unknown; members?: unknown; known?: unknown; allowed?: unknown } | null
      if (this.own.has(root) || rec === null || typeof rec !== 'object' || typeof rec.at !== 'number') continue
      this.records.set(root, { members: new Set(ids(rec.members)), known: new Set(ids(rec.known)),
                               allowed: new Set(ids(rec.allowed)), at: rec.at })
    }
  }

  /** @param changed - the conversation whose record this process changed. */
  private save(changed?: string): void {
    if (changed !== undefined) this.own.add(changed)
    if (this.file === undefined) return
    this.reread(this.file)
    const stops: Record<string, unknown> = {}
    for (const [root, rec] of this.records) {
      stops[root] = { at: rec.at, members: [...rec.members], known: [...rec.known].slice(-KNOWN_MAX), allowed: [...rec.allowed] }
    }
    try {
      writeJsonAtomic(this.file, { schema: DESIGN_STOPS_SCHEMA, v: 1, stops }, { sync: false })
    } catch (error) {
      this.warn?.(`os-optics design stop: the record could not be written to ${this.file}: ${errorText(error)}`)
    }
  }

  /**
   * Record a whole-design stop (again: a fresh record, every helper stopped again).
   * @param rootSessionId - the conversation's lead.
   * @param members - its helpers.
   * @param known - inbox message ids queued now (the lead's and the helpers'), which are not new user messages.
   */
  stop(rootSessionId: string, members: Iterable<string>, known: Iterable<string>): void {
    this.records.set(rootSessionId, { members: new Set(members), known: new Set(known), allowed: new Set(), at: this.now() })
    this.save(rootSessionId)
  }

  /** The user sent the conversation a new message: its design is no longer stopped. */
  lift(rootSessionId: string): boolean {
    const lifted = this.records.delete(rootSessionId)
    if (lifted) this.save(rootSessionId)
    return lifted
  }

  isStopped(rootSessionId: string): boolean {
    return this.records.has(rootSessionId)
  }

  /** No design is stopped (the gate and the lift have nothing to do). */
  get empty(): boolean {
    return this.records.size === 0
  }

  /** When the record was written (ms), for diagnostics. */
  stoppedAt(rootSessionId: string): number | undefined {
    return this.records.get(rootSessionId)?.at
  }

  /**
   * The stopped conversation an agent belongs to, from its ancestry (itself first, then its subagent parents up to
   * the lead) and the members recorded at the stop.
   * @param ancestry - the agent's id followed by its subagent ancestors, nearest first.
   * @returns the conversation's id, or undefined when the agent's design is not stopped.
   */
  stoppedRootOf(ancestry: readonly string[]): string | undefined {
    for (const id of ancestry) if (this.records.has(id)) return id
    for (const id of ancestry) {
      for (const [root, record] of this.records) if (record.members.has(id)) return root
    }
    return undefined
  }

  /**
   * Whether an agent may enter a model step now.
   * @param ancestry - the agent's id followed by its subagent ancestors, nearest first.
   * @returns `reject` while the agent's design is stopped (and the user has not messaged this helper), else `pass`.
   */
  gate(ancestry: readonly string[]): 'pass' | 'reject' {
    const root = this.stoppedRootOf(ancestry)
    if (root === undefined) return 'pass'
    const self = ancestry[0]
    if (self !== undefined && self !== root && this.records.get(root)?.allowed.has(self) === true) return 'pass'
    return 'reject'
  }

  /** Helpers found after the record was written (started while the stop ran). */
  addMembers(root: string, ids: Iterable<string>): void {
    const record = this.records.get(root)
    if (record === undefined) return
    const before = record.members.size
    for (const id of ids) record.members.add(id)
    if (record.members.size !== before) this.save(root)
  }

  /** Message ids the gate puts back: they are not new user messages when they are inserted again. */
  remember(root: string, messageIds: Iterable<string>): void {
    const record = this.records.get(root)
    if (record === undefined) return
    const before = record.known.size
    for (const id of messageIds) record.known.add(id)
    if (record.known.size !== before) this.save(root)
  }

  /**
   * A message entered an agent's inbox. A new message from the user to the lead (an answer to a question too) lifts
   * the stop; one to a helper lets that helper work again. Anything else (a helper's report, a notice, a message the gate put back) changes nothing.
   * @param ancestry - the receiving agent's id followed by its subagent ancestors, nearest first.
   * @param message - the inserted message.
   * @returns what changed.
   */
  observeInserted(ancestry: readonly string[], message: { id?: unknown; source?: { kind?: unknown } }):
    'lifted' | 'allowed' | 'none' {
    if (!USER_KINDS.has(message.source?.kind)) return 'none'
    const root = this.stoppedRootOf(ancestry)
    if (root === undefined) return 'none'
    const record = this.records.get(root)!
    if (typeof message.id === 'string' && record.known.has(message.id)) return 'none'
    const self = ancestry[0]
    if (self === undefined || self === root) {
      this.records.delete(root)
      this.save(root)
      return 'lifted'
    }
    record.allowed.add(self)
    this.save(root)
    return 'allowed'
  }
}

/** The one record of this Host process (the team observer reads it through {@link isDesignStopped}). */
export const designStops = new DesignStops()

/**
 * Whether the user stopped all work in this conversation and has not sent it a new message since.
 * @param rootSessionId - the conversation's top-level Session id (the lead's).
 * @returns true from "Stop all work in this conversation" until the user's next message to that conversation.
 */
export function isDesignStopped(rootSessionId: string): boolean {
  return designStops.isStopped(rootSessionId)
}

// ---- runtime shapes (the subset this module uses) ----

interface Header { readonly id?: string; readonly origin?: string; readonly parentSession?: string }
/** One event of a Session's log. */
interface LogEvent { readonly type: string; readonly data?: unknown; readonly surfaceOp?: unknown }
interface UserMessageLike { readonly id: string; readonly source?: { readonly kind?: unknown } }
export interface StopAgent {
  readonly id: string
  readonly status: string
  readonly session: { readonly header: Header; readEvents?(fromSeq?: number): Promise<readonly LogEvent[]> }
  readonly inbox: {
    readonly nextTurn: readonly UserMessageLike[]
    readonly nextStep: readonly UserMessageLike[]
    remove(id: string): boolean
    splice(target: 'next-turn' | 'next-step', start: number, deleteCount: number, inserted: UserMessageLike[]): unknown
  }
  cancel(cause: { kind: 'user' }, options?: { keepInbox?: boolean }): void
  whenIdle(): Promise<void>
}
interface DescendantEntry {
  readonly kind: string
  readonly id: string
  readonly depth?: number
  readonly path?: string
  readonly name?: string
  readonly label?: string
}
/** A background job as the runtime shows it (`dsh-jobs` `JobView`). */
interface JobLike { readonly id: string; readonly kind: string; readonly owner?: string; readonly status: string }
interface ProjectionsLike { getProjections(session: unknown, keys: readonly string[]): { readonly values: Readonly<Record<string, unknown>> } }
export interface StopDeps {
  readonly agents: { get(id: string): StopAgent | undefined; list(): readonly StopAgent[] }
  readonly subagents: {
    interrupt(id: string, authority: { kind: 'user' }): void
    waitForTreeWork?(root: StopAgent): Promise<boolean>
    listDescendants(rootSessionId: string, signal?: AbortSignal): Promise<readonly DescendantEntry[]>
    rootOf?(agent: StopAgent): StopAgent
  }
  /** Loaded Sessions (for the ancestry of a helper whose parent has no live Agent). */
  readonly sessions?: { get(id: string): { readonly header: Header } | undefined }
  /** Stored Sessions (to tell a stored helper id from an unknown one). */
  readonly persistence?: { stat(id: string): Promise<{ readonly header?: Header } | undefined> }
  /** The runtime's background jobs, when it has them. */
  readonly jobs?: { list(caller: string): readonly JobLike[]; kill(id: string, caller: string, reason: string): unknown
    readAt?(id: string, from: number, caller: string): { readonly chunks: readonly { readonly text: string }[] } }
  /** Whether an agent waits for a model that is away (`run-outcome.ts` `modelWaitProjection`). */
  readonly waits?: (agent: StopAgent) => boolean
  readonly stops: DesignStops
  readonly settleMs?: number
  readonly sleep?: (ms: number) => Promise<void>
}

/**
 * An agent's id followed by its subagent ancestors, nearest first (header-only, like the runtime's archived-session
 * gate: a fork or side conversation is its own conversation and ends the walk).
 */
export function ancestryOf(agent: Pick<StopAgent, 'id' | 'session'>, deps: Pick<StopDeps, 'agents' | 'sessions'>): string[] {
  const out = [agent.id]
  let header: Header | undefined = agent.session.header
  while (header !== undefined && header.origin === 'subagent' && typeof header.parentSession === 'string'
    && header.parentSession !== '' && !out.includes(header.parentSession) && out.length < 64) {
    const parentId: string = header.parentSession
    out.push(parentId)
    header = deps.agents.get(parentId)?.session.header ?? deps.sessions?.get(parentId)?.header
  }
  return out
}

/** One helper of the conversation, as the stop sees it. */
interface Member extends DesignHelper { readonly agent: StopAgent | undefined }

const helperRow = (m: Member): DesignHelper => ({ id: m.id, depth: m.depth, ...(m.name === undefined ? {} : { name: m.name }) })
/** Deepest first, then the catalog order. */
const deepestFirst = <T extends { depth: number }>(rows: readonly T[]): T[] =>
  rows.map((row, index) => ({ row, index })).sort((a, b) => b.row.depth - a.row.depth || a.index - b.index).map(x => x.row)

type Resolved = { kind: 'root'; agent: StopAgent | undefined } | { kind: 'error'; status: number; body: DesignStopError }

async function resolveRoot(deps: StopDeps, rootSessionId: string): Promise<Resolved> {
  const agent = deps.agents.get(rootSessionId)
  if (agent !== undefined) {
    let root: StopAgent | undefined = agent
    try { root = deps.subagents.rootOf?.(agent) ?? agent } catch { root = agent }
    if (agent.session.header.origin === 'subagent' || root !== agent) {
      return { kind: 'error', status: 400, body: { error: 'not-a-root', rootSessionId, message: 'this Session is a helper of a conversation' } }
    }
    return { kind: 'root', agent }
  }
  let header: Header | undefined
  try { header = deps.sessions?.get(rootSessionId)?.header ?? (await deps.persistence?.stat(rootSessionId))?.header } catch { header = undefined }
  if (header === undefined) return { kind: 'error', status: 404, body: { error: 'not-found', rootSessionId } }
  if (header.origin === 'subagent') {
    return { kind: 'error', status: 400, body: { error: 'not-a-root', rootSessionId, message: 'this Session is a helper of a conversation' } }
  }
  return { kind: 'root', agent: undefined }
}

/**
 * The conversation's helpers: the parent-owned catalogs below the lead, and every live Agent whose subagent ancestry
 * leads to it (a helper started a moment ago, before its catalog row is readable). Nothing outside the tree.
 */
async function membersOf(deps: StopDeps, rootSessionId: string): Promise<Member[]> {
  const byId = new Map<string, Member>()
  let listed: readonly DescendantEntry[] = []
  try { listed = await deps.subagents.listDescendants(rootSessionId) } catch { listed = [] }
  for (const entry of listed) {
    if (entry.kind !== 'child' || typeof entry.id !== 'string' || entry.id === rootSessionId || byId.has(entry.id)) continue
    const name = entry.path ?? entry.name ?? entry.label
    byId.set(entry.id, {
      id: entry.id, depth: typeof entry.depth === 'number' && entry.depth >= 1 ? entry.depth : 1,
      ...(typeof name === 'string' && name !== '' ? { name: name.slice(0, 200) } : {}), agent: deps.agents.get(entry.id),
    })
  }
  for (const agent of deps.agents.list()) {
    if (agent.id === rootSessionId || byId.has(agent.id)) continue
    const ancestry = ancestryOf(agent, deps)
    const at = ancestry.indexOf(rootSessionId)
    if (at <= 0) continue
    byId.set(agent.id, { id: agent.id, depth: at, agent })
  }
  return [...byId.values()]
}

const running = (agent: StopAgent | undefined): boolean => agent?.status === 'running'
const inboxIds = (agent: StopAgent | undefined): string[] =>
  agent === undefined ? [] : [...agent.inbox.nextTurn, ...agent.inbox.nextStep].map(m => m.id).filter(id => typeof id === 'string')
const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error)).slice(0, 300)

/** The jobs of one agent that have not ended (the runtime lists unowned jobs to every caller). */
const liveJobs = (deps: StopDeps, owner: string): JobLike[] => (deps.jobs?.list(owner) ?? [])
  .filter(job => job.owner === owner && (job.status === 'running' || job.status === 'stopping'))

/** The shell tools: they wait for a command and move it to the background at its time limit. */
const SHELLS: ReadonlySet<string> = new Set(['bash', 'pwsh'])

/** A job that began as an ordinary shell call. */
interface OrdinaryJob {
  readonly command: string
  readonly kind: string
  /** Its call has ended while it still runs: the shell tool moved it to the background. */
  moved: boolean
  /** Whether it shows a Viewer now (see {@link showsViewer}); `maybe`: once its output has the page's address. Absent: not looked at. */
  viewer?: 'yes' | 'maybe' | 'no'
}
/** What was read of one Session's log so far, so that a status every two seconds reads only what was added since. */
interface ShellLog {
  next: number
  reading: Promise<void>
  /** The arguments of the calls that have not ended, by call id. */
  readonly calls: Map<unknown, string>
  /** Jobs whose call has not ended, by call id. */
  readonly waiting: Map<unknown, OrdinaryJob>
  readonly jobs: Map<string, OrdinaryJob>
}
const shellLogs = new WeakMap<object, ShellLog>()

function noteEvent(log: ShellLog, { type, data, surfaceOp }: LogEvent): void {
  if (type === 'tool/call') {
    // Some models number their calls anew in every turn: a job belongs to the last call of that id before it.
    const call = data as { callId?: unknown; arguments?: unknown }
    log.waiting.delete(call.callId)
    if (typeof call.arguments === 'string') log.calls.set(call.callId, call.arguments)
  } else if (type === 'job/registered') {
    const job = data as { jobId: string; kind?: unknown; toolCall?: { callId?: unknown } }
    const text = log.calls.get(job.toolCall?.callId)
    if (text === undefined) return
    try {
      const args = JSON.parse(text) as { command?: unknown; run_in_background?: unknown } | null
      if (args?.run_in_background === true) return
      const command = String(args?.command ?? '')
      const ordinary: OrdinaryJob = { command, kind: String(job.kind ?? 'bash'), moved: false }
      log.jobs.set(job.jobId, ordinary)
      log.waiting.set(job.toolCall!.callId, ordinary)
    } catch { /* not known: left alone */ }
  } else if (type === 'tool/result' && (surfaceOp === undefined || surfaceOp === 'append')) {
    const id = (data as { message?: { toolCallId?: unknown } }).message?.toolCallId
    const job = log.waiting.get(id)
    if (job !== undefined) job.moved = true
    log.waiting.delete(id)
    log.calls.delete(id)
  } else if (type === 'job/settled') {
    log.jobs.delete((data as { jobId: string }).jobId)
  }
}

/**
 * The jobs of an agent that began as an ordinary shell call. The runtime's job does not say how it was started, but the
 * log names the call that created it, and only a call that asks for the background says `run_in_background`.
 * @returns them by job id.
 */
async function ordinaryJobs(session: StopAgent['session']): Promise<ReadonlyMap<string, OrdinaryJob>> {
  let log = shellLogs.get(session)
  if (log === undefined) {
    log = { next: 0, reading: Promise.resolve(), calls: new Map(), waiting: new Map(), jobs: new Map() }
    shellLogs.set(session, log)
  }
  const mine = log
  const read = mine.reading.then(async () => {
    const events = await session.readEvents?.(mine.next) ?? []
    mine.next += events.length
    for (const event of events) noteEvent(mine, event)
  })
  mine.reading = read.catch(() => undefined)
  await read
  return mine.jobs
}

/**
 * Whether a command line opens a Viewer: the Kit's or the Engine's `view`, and the Kit's `live demo`, serve their page until
 * they are stopped, and say the page's address once it is up. An agent often starts it as an ordinary call.
 */
function viewerIn(command: string, pwsh: boolean): 'yes' | 'maybe' | 'no' {
  const commands = [...textLines(command, pwsh)]
  const views = (words: readonly string[]): boolean => {
    const [name, sub] = programArgs(words, 'os_optics_kit') ?? programArgs(words, 'os_optics') ?? []
    return name === 'view' || (name === 'live' && sub === 'demo')
  }
  if (!commands.some(views)) return 'no'
  // Nothing but the Viewer: its output may go to a file.
  return commands.every(words => views(words) || words[0] === 'cd') ? 'yes' : 'maybe'
}

/** Whether a job shows a Viewer now. */
function showsViewer(deps: StopDeps, id: string, owner: string, job: OrdinaryJob): boolean {
  job.viewer ??= viewerIn(job.command, job.kind === 'pwsh')
  if (job.viewer === 'maybe') {
    try {
      if (/"url": ?"http:\/\//.test((deps.jobs?.readAt?.(id, 0, owner).chunks ?? []).map(c => c.text).join(''))) job.viewer = 'yes'
    } catch { /* no output to tell by */ }
  }
  return job.viewer === 'yes'
}

/** The running commands of an agent that began as ordinary shell calls, but no open Viewer. */
async function ordinaryCommands(deps: StopDeps, owner: string): Promise<{ readonly id: string; readonly moved: boolean }[]> {
  const shells = (): JobLike[] => liveJobs(deps, owner).filter(job => SHELLS.has(job.kind) && job.status === 'running')
  const session = deps.agents.get(owner)?.session
  if (session === undefined || shells().length === 0) return []
  const ordinary = await ordinaryJobs(session)
  return shells().flatMap(({ id }) => {
    const job = ordinary.get(id)
    return job === undefined || showsViewer(deps, id, owner, job) ? [] : [{ id, moved: job.moved }]
  })
}

/** Stop the commands of these agents that began as ordinary calls: those that went on in the background passed their time limit. */
async function stopMovedCommands(deps: StopDeps, owners: readonly string[]): Promise<void> {
  await Promise.all(owners.map(async (owner) => {
    // One that cannot be stopped is counted as still running (`backgroundJobs`).
    try {
      for (const { id } of await ordinaryCommands(deps, owner)) {
        try { deps.jobs!.kill(id, owner, 'the user stopped all work in this conversation') } catch { /* it still runs */ }
      }
    } catch { /* no log to tell by */ }
  }))
}

/** How many commands of these agents still run after the shell tool moved them to the background at their time limit. */
async function movedCommands(deps: StopDeps, owners: readonly string[]): Promise<number> {
  const counts = await Promise.all(owners.map(async (owner) => {
    try { return (await ordinaryCommands(deps, owner)).filter(({ moved }) => moved).length } catch { return 0 }
  }))
  return counts.reduce((sum, n) => sum + n, 0)
}

/**
 * The conversation's state for the workbench.
 * @returns the answer, or a refusal with its HTTP status.
 */
export async function designStatus(deps: StopDeps, rootSessionId: string):
  Promise<{ status: 200; body: DesignStatusAnswer } | { status: number; body: DesignStopError }> {
  const root = await resolveRoot(deps, rootSessionId)
  if (root.kind === 'error') return { status: root.status, body: root.body }
  const members = await membersOf(deps, rootSessionId)
  const active = deepestFirst(members.filter(m => running(m.agent)))
  const stoppedAt = deps.stops.stoppedAt(rootSessionId)
  const moved = await movedCommands(deps, [rootSessionId, ...members.map(m => m.id)])
  const waitingCount = active.filter(m => deps.waits?.(m.agent!) === true).length
  return {
    status: 200,
    body: {
      schema: DESIGN_STOP_SCHEMA, v: 1, kind: 'status', rootSessionId, rootRunning: running(root.agent),
      active: active.slice(0, DESIGN_STOP_MAX_ROWS).map(helperRow), activeCount: active.length,
      stopped: deps.stops.isStopped(rootSessionId),
      ...(stoppedAt === undefined ? {} : {
        stoppedAt: new Date(stoppedAt).toISOString(),
        backgroundJobs: [rootSessionId, ...members.map(m => m.id)].reduce((n, id) => n + liveJobs(deps, id).length, 0),
      }),
      ...(moved === 0 ? {} : { movedCommands: moved }),
      ...(waitingCount === 0 ? {} : { waitingCount }),
    },
  }
}

/**
 * Stop all work in the conversation: record it, interrupt every running helper deepest first, stop the lead, wait a
 * little for them to end, and say what happened to each.
 * @returns the answer, or a refusal with its HTTP status (nothing is stopped then).
 */
export async function stopDesign(deps: StopDeps, rootSessionId: string):
  Promise<{ status: 200; body: DesignStopAnswer } | { status: number; body: DesignStopError }> {
  const root = await resolveRoot(deps, rootSessionId)
  if (root.kind === 'error') return { status: root.status, body: root.body }
  const members = await membersOf(deps, rootSessionId)
  // The record comes first: every wake the stops below cause is already gated.
  deps.stops.stop(rootSessionId, members.map(m => m.id), [root.agent, ...members.map(m => m.agent)].flatMap(inboxIds))

  const issued = new Map<string, StopAgent>()
  const failed = new Map<string, string>()
  for (const member of deepestFirst(members)) {
    if (!running(member.agent)) continue
    try {
      deps.subagents.interrupt(member.id, { kind: 'user' })
      issued.set(member.id, member.agent!)
    } catch (error) {
      failed.set(member.id, errorText(error))
    }
  }
  let rootIssued = false
  let rootError: string | undefined
  if (running(root.agent)) {
    try {
      // The user's own Stop: the lead's queued messages stay (held by the gate until the user writes again).
      root.agent!.cancel({ kind: 'user' }, { keepInbox: true })
      rootIssued = true
    } catch (error) {
      rootError = errorText(error)
    }
  }
  await stopMovedCommands(deps, [rootSessionId, ...members.map(m => m.id)])

  // Wait (bounded) for what was stopped to end, and for any member a late wake set running (its step is gated, so it
  // ends at once); whatever still runs then is reported as `stopping`, never as stopped.
  const settleMs = deps.settleMs ?? STOP_SETTLE_MS
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms).unref?.() }))
  const treeRunning = (): StopAgent[] => [rootSessionId, ...members.map(m => m.id)]
    .map(id => deps.agents.get(id)).filter((agent): agent is StopAgent => running(agent))
  let late = false
  const deadline = sleep(settleMs).then(() => { late = true })
  // Idle precedes the manager's final flush and slot release. Join that work inside the same deadline,
  // then recheck the lead in case a settlement notice woke it.
  if (root.agent && deps.subagents.waitForTreeWork) {
    await Promise.race([deps.subagents.waitForTreeWork(root.agent), deadline])
  }
  let waiting = new Set([...issued.values(), ...(rootIssued ? [root.agent!] : []), ...treeRunning()])
  let after: Awaited<ReturnType<typeof membersOf>>
  for (;;) {
    if (waiting.size > 0) await Promise.race([Promise.allSettled([...waiting].map(agent => agent.whenIdle())), deadline])
    // A helper that started while the stop ran (its first step is gated) is reported too.
    after = await membersOf(deps, rootSessionId)
    waiting = new Set(treeRunning())
    if (waiting.size === 0 || late) break
    // The notice of a command this stop ended woke its agent just after it went idle: that step is gated too.
    await Promise.race([sleep(20), deadline])
  }
  const known = new Set(members.map(m => m.id))
  const all = [...members, ...after.filter(m => !known.has(m.id))]
  deps.stops.addMembers(rootSessionId, all.filter(m => !known.has(m.id)).map(m => m.id))
  const outcome = (wasIssued: boolean, error: string | undefined, now: StopAgent | undefined): StopOutcome => {
    // A refused stop is a failure only while the agent still runs; one that ended meanwhile ended by itself.
    if (error !== undefined) return running(now) ? 'failed' : 'already-finished'
    if (running(now)) return 'stopping'
    return wasIssued ? 'stopped' : 'already-finished'
  }
  const rows: StopRow[] = deepestFirst(all).map((member) => {
    const error = failed.get(member.id)
    const result = outcome(issued.has(member.id), error, deps.agents.get(member.id) ?? member.agent)
    return { ...helperRow(member), outcome: result, ...(result === 'failed' && error !== undefined ? { error } : {}) }
  })
  const counts = Object.fromEntries(STOP_OUTCOMES.map(o => [o, 0])) as Record<StopOutcome, number>
  for (const row of rows) counts[row.outcome] += 1
  const rootOutcome = outcome(rootIssued, rootError, deps.agents.get(rootSessionId) ?? root.agent)
  return {
    status: 200,
    body: {
      schema: DESIGN_STOP_SCHEMA, v: 1, kind: 'stop', rootSessionId, root: rootOutcome,
      ...(rootOutcome === 'failed' && rootError !== undefined ? { rootError } : {}),
      // Rows worth naming: what ran (or still runs); `already-finished` helpers are only counted.
      helpers: rows.filter(r => r.outcome !== 'already-finished').slice(0, DESIGN_STOP_MAX_ROWS),
      counts, stopped: true,
    },
  }
}

/**
 * "Stop and archive" (the runtime's `workspace/session-stop`) stops a conversation as a whole: record it like "Stop
 * all work in this conversation" (the runtime itself stops the work), so the stop outlives the archive, its undo and
 * a restart. A conversation already stopped keeps its record (its new helpers are added). A helper's or an unknown
 * id: nothing.
 * @returns whether a record holds for `sessionId` now.
 */
export async function recordConversationStop(deps: StopDeps, sessionId: string): Promise<boolean> {
  const root = await resolveRoot(deps, sessionId)
  if (root.kind === 'error') return false
  const members = await membersOf(deps, sessionId)
  if (deps.stops.isStopped(sessionId)) deps.stops.addMembers(sessionId, members.map(m => m.id))
  else deps.stops.stop(sessionId, members.map(m => m.id), [root.agent, ...members.map(m => m.agent)].flatMap(inboxIds))
  return true
}

// ---- Host wiring ----

/**
 * DSH interrupts with keepInbox. Before an aborted turn ends it puts the input claimed for an unopened step
 * back at the head of next-turn. That both parks the activation (including its slot) and runs the old request
 * ahead of the next wake. Follow just the message ids, using the same events live and on cold resume of a
 * previously stopped helper. An ordinary queued follow-up was never claimed and must survive.
 */
class HelperClaims {
  private readonly queues = { 'next-turn': [] as string[], 'next-step': [] as string[] }
  private readonly claimed = new Set<string>()
  private readonly stopped = new Set<string>()

  observe({ type, data }: LogEvent): void {
    if (type === 'agent/inbox/spliced') {
      const { target, start, removedCount, inserted, outcome } = data as {
        target: 'next-turn' | 'next-step'; start: number; removedCount?: number; inserted: UserMessageLike[]; outcome?: 'canceled'
      }
      const removed = this.queues[target].splice(start, removedCount ?? 0, ...inserted.map(m => m.id))
      // A removal without an outcome is a claim. A public inbox removal records a cancellation.
      for (const id of removed) {
        if (outcome === 'canceled') this.stopped.delete(id)
        else this.claimed.add(id)
      }
    } else if (type === 'step/start') {
      this.claimed.clear()
    } else if (type === 'session/end-seed' && (data as { inherited?: boolean })?.inherited === true) {
      // A fork inherits the queues without the parent's claims. An ordinary restore appends an
      // untagged marker before agent/created and still owns its returned, stopped input.
      this.claimed.clear()
      this.stopped.clear()
    } else if (type === 'turn/end') {
      const { reason } = data as { reason: { kind: string; reason?: { kind: string } } }
      const cause = reason.reason?.kind
      if (reason.kind === 'aborted' && (cause === 'user' || cause === 'parent')) {
        for (const id of this.claimed) this.stopped.add(id)
      }
      this.claimed.clear()
    }
  }

  returning(id: string): boolean { return this.claimed.has(id) }

  discardStopped(agent: StopAgent): void {
    // Use the Agent's durable cancellation, so the normal idle/flush/disposal path owns slot release.
    for (const id of this.stopped) agent.inbox.remove(id)
    this.stopped.clear()
  }
}

interface FetchRoute {
  readonly path: string
  readonly methods: readonly ('GET' | 'POST')[]
  readonly requestBody: 'buffered'
  readonly fetch: (request: Request) => Promise<Response>
}

interface PreStepPayload {
  readonly agent: StopAgent
  readonly messages: readonly UserMessageLike[]
  readonly signal?: AbortSignal
}

export interface DesignStopHostContext {
  readonly logger?: { warn(message: string, ...args: unknown[]): void }
  get(name: string): unknown
  inject(names: string[], callback: (ctx: {
    connection: { fetch: { register(route: FetchRoute): () => Promise<void> } }
    agents: StopDeps['agents']
    subagents: StopDeps['subagents']
    effect(execute: () => () => void): unknown
    on(event: 'agent/created', listener: (payload: { agent: StopAgent; source: string }) => Promise<void>): unknown
    on(event: 'session/event', listener: (session: StopAgent['session'], event: LogEvent) => void): unknown
    on(event: 'agent/status', listener: (payload: { agent: StopAgent; status: string }) => void): unknown
    on(event: 'agent/pre-step', listener: (payload: PreStepPayload, next: () => Promise<unknown>) => Promise<unknown>): unknown
    on(event: 'agent/inbox/inserted', listener: (payload: { agent: StopAgent; message: UserMessageLike }) => void): unknown
    /** The runtime's "Stop and archive" (`dsh-workspace`), observed only. */
    on(event: 'workspace/session-stop', listener: (request: { sessionIds: readonly string[] }) => Promise<void> | void): unknown
    /** The members of a permanent deletion that are gone (`dsh-workspace`, DSH 0.4.0), observed only. */
    on(event: 'workspace/session-deleted', listener: (request: { sessionIds: readonly string[] }) => Promise<void> | void): unknown
  }) => void): unknown
}

/**
 * Register the route, the gate and the lift while the connection, Agent registry and subagent runtime run, keep the
 * record in the data folder, and observe the runtime's archive events.
 * @param ctx - the plugin's Host context.
 * @param stops - the record (the process-wide one by default).
 * @param env - the Host environment (`OS_OPTICS_DATA_DIR` holds the durable record).
 */
export function installDesignStop(ctx: DesignStopHostContext, stops: DesignStops = designStops,
                                  env: Readonly<Record<string, string | undefined>> = process.env): void {
  stops.persistTo(designStopsFile(env), message => ctx.logger?.warn(message))
  ctx.inject(['connection', 'agents', 'subagents'], (child) => {
    const deps = (): StopDeps => ({
      agents: child.agents,
      subagents: child.subagents,
      sessions: ctx.get('sessions') as StopDeps['sessions'],
      persistence: ctx.get('sessionPersistence') as StopDeps['persistence'],
      jobs: ctx.get('jobs') as StopDeps['jobs'],
      waits: agent => (ctx.get('sessionProjections') as ProjectionsLike | undefined)
        ?.getProjections(agent.session, [MODEL_WAIT_KEY]).values[MODEL_WAIT_KEY] === true,
      stops,
    })
    const json = (status: number, body: unknown): Response => Response.json(body, { status, headers: { 'cache-control': 'no-store' } })
    child.effect(() => {
      const dispose = child.connection.fetch.register({
        path: DESIGN_STOP_PATH,
        methods: ['POST'],
        requestBody: 'buffered',
        fetch: async (request) => {
          let body: unknown
          try { body = await request.json() } catch { return json(400, { error: 'bad-request', message: 'body is not JSON' }) }
          const parsed = parseDesignStopRequest(body)
          if (parsed === undefined) return json(400, { error: 'bad-request' })
          try {
            const answer = parsed.action === 'stop'
              ? await stopDesign(deps(), parsed.rootSessionId)
              : await designStatus(deps(), parsed.rootSessionId)
            return json(answer.status, answer.body)
          } catch (error) {
            ctx.logger?.warn('os-optics design stop: %s failed for %s: %s', parsed.action, parsed.rootSessionId, errorText(error))
            return json(503, { error: 'unavailable', rootSessionId: parsed.rootSessionId, message: errorText(error) })
          }
        },
      })
      return () => { void dispose() }
    })

    const claims = new WeakMap<StopAgent['session'], HelperClaims>()
    child.on('agent/created', async ({ agent, source }) => {
      if (agent.session.header.origin !== 'subagent') return
      const state = new HelperClaims()
      // The serial creation hook runs before admission of the new message. Only a nonempty restored inbox
      // needs history. Leave the transcript intact, including the original insertion and the aborted turn.
      if (source === 'resume' && inboxIds(agent).length > 0) {
        for (const event of await agent.session.readEvents!(0)) state.observe(event)
      }
      claims.set(agent.session, state)
      state.discardStopped(agent)
    })
    child.on('session/event', (session, event) => claims.get(session)?.observe(event))
    child.on('agent/status', ({ agent, status }) => {
      // Synchronous at idle: after the committed turn/end, before even a wake racing the abort can claim again.
      if (status === 'idle') claims.get(agent.session)?.discardStopped(agent)
    })

    // The gate: no member of a stopped design enters a model step. Only the lead holds claims for later.
    child.on('agent/pre-step', async (payload, next) => {
      if (stops.empty) return next()
      const ancestry = ancestryOf(payload.agent, deps())
      if (stops.gate(ancestry) === 'pass') return next()
      const root = stops.stoppedRootOf(ancestry)!
      // An aborted turn returns its claim itself; otherwise the rejected step would drop it.
      if (payload.agent.id === root && payload.signal?.aborted !== true && payload.messages.length > 0) {
        const queued = new Set(inboxIds(payload.agent))
        const back = payload.messages.filter(m => !queued.has(m.id))
        stops.remember(root, back.map(m => m.id))
        try {
          if (back.length > 0) payload.agent.inbox.splice('next-turn', 0, 0, [...back])
        } catch (error) {
          ctx.logger?.warn('os-optics design stop: could not keep the held messages of %s: %s', payload.agent.id, errorText(error))
        }
      }
      return { kind: 'reject' }
    })

    // Observed only, never thrown from: "Stop and archive" records a user stop of the conversation. Archiving alone
    // (an idle conversation) and its undo (`workspace/session-archived`, `-unarchiving`) need no listener: they change
    // nothing here, and the record holds until the user's next message, also across the undo.
    // One request names several Sessions since DSH 0.4.0 (an archive names one; a permanent deletion its whole set,
    // root first). Only a conversation (a root) gets a record; its helpers are its members. A deletion stops the
    // conversation before the runtime takes its logs, and the runtime's own providers stop its turn and helpers then;
    // when the deletion is refused (another process writes the conversation) the record stays, like the runtime's
    // stop, until the user's next message to it.
    child.on('workspace/session-stop', async ({ sessionIds }) => {
      const [sessionId] = Array.isArray(sessionIds) ? sessionIds : []
      try {
        if (typeof sessionId === 'string') await recordConversationStop(deps(), sessionId)
      } catch (error) {
        ctx.logger?.warn('os-optics design stop: recording the stop of %s failed: %s', sessionId, errorText(error))
      }
    })
    // A conversation deleted for good needs no record: nobody can write to it again.
    child.on('workspace/session-deleted', ({ sessionIds }) => {
      for (const sessionId of Array.isArray(sessionIds) ? sessionIds : []) if (typeof sessionId === 'string') stops.lift(sessionId)
    })

    // The lift: the user's new message to the lead ends the stop; one to a helper lets that helper work again.
    child.on('agent/inbox/inserted', ({ agent, message }) => {
      try {
        if (stops.empty || agent === undefined || message === undefined || claims.get(agent.session)?.returning(message.id)) return
        stops.observeInserted(ancestryOf(agent, deps()), message)
      } catch (error) {
        ctx.logger?.warn('os-optics design stop: inbox observation failed: %s', errorText(error))
      }
    })
  })
}
