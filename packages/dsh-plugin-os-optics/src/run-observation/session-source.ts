/**
 * Observations from DeepSeek Harness itself: every committed event of a Session's log, live (`session/event`) or read
 * back from its stored file. Both go through the same projection, so the stored log of a new Session gives the live
 * records again. A resumed or forked Session starts with events that the runtime publishes to nobody.
 *
 * It listens to notifications the runtime sends after the fact. No gate, prompt, tool or model call is involved. System
 * prompts, tool schemas, provider messages and reasoning are not copied, only counted or timed.
 *
 * A Session log tells what agents and tools did. It does not prove a scheduler state, a limit or who typed a message,
 * so this source reports no boundary and marks user-role input `unattributed`.
 */
import { isObject, isToken, type Channel, type ObservedEvent, type SourceInfo, type Times } from './contract.ts'
import type { Observer } from './observer.ts'
import { sha256 } from './sanitize.ts'

export const SESSION_SOURCE = 'dsh-session'
const CHANNELS: readonly Channel[] = ['model-calls', 'messages', 'tools', 'queue', 'retries', 'compression', 'children', 'artifacts', 'team']
/** `signals`: derive user requests from question tools. Leave it off when another source reports signals, or they count twice. */
export const sessionSource = (options: { signals: boolean }): SourceInfo =>
  ({ name: SESSION_SOURCE, clock: 'wall-derived', channels: options.signals ? [...CHANNELS, 'signals'] : CHANNELS })

export interface SessionHeader {
  readonly id: string
  readonly parentSession?: string
  readonly agentPreset?: string
  readonly origin?: string
  /** A fork: the log starts with a copy of the parent's. */
  readonly isSeeded?: boolean
  readonly cwd?: string
}
export interface SessionEvent { readonly type: string; readonly seq: number; readonly time: number; readonly data?: unknown; readonly surfaceOp?: unknown }

export interface ProjectionOptions {
  /** Epoch milliseconds at `at_us` 0. Earlier events belong to the setup and are only counted. */
  readonly startedMs: number
  readonly signals: boolean
  readonly roleOf?: (header: SessionHeader) => string | null
  /** Instance that attests signals. The causes of a signal lead to the agent that asked. */
  readonly host?: string
}

/** Tools that ask a person to answer. */
const QUESTION_TOOLS: ReadonlySet<string> = new Set(['ask_user_question', 'exit_plan_mode'])
/** Error identities of gates that refuse a call before its body runs. */
const GATE = /^(?:OsOptics\w+|\w*Approval\w*|\w*Permission\w*)$/
/** Messages with which a host, not an agent or a finished child, opens a turn on its own. */
const CONTINUATION = /^(?:os-optics-[\w-]+|session-auto-resume|schedule|goal|tool-goal|todo-reminder|repeat-tool-reminder)$/
/** User-role sources a person or a client program can stand behind. */
const INPUT: ReadonlySet<string> = new Set(['user', 'retry', 'user-question-reply', 'plan-mode', 'user-approval', 'model-selection'])

type Row = Record<string, unknown>
const row = (value: unknown): Row => (isObject(value) ? value : {})
const list = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : [])
const str = (value: unknown): string | null => (typeof value === 'string' ? value : null)
const num = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null)
/** An identifier in the record's grammar, the original where it already is one. */
export const opaque = (value: unknown): string | null => (typeof value !== 'string' ? null : isToken(value) ? value : `id-${sha256(value).slice(0, 24)}`)

function visibleText(content: unknown): string {
  return list(content).map(row).filter(block => block.type === 'text' && typeof block.text === 'string').map(block => block.text as string).join('\n')
}

/** Arrival of the first token of any kind and the finish reason. Only times and codes leave the stream. */
function streamFacts(stream: unknown): { first: number | null; finish: string | null; code: string | null } {
  let first: number | null = null
  let finish: string | null = null
  let code: string | null = null
  for (const record of list(stream).map(row)) {
    const chunk = row(record.chunk)
    const delta = record.type === 'chunk' ? /-delta$/.test(String(chunk.type)) : true
    const time = num(record.type === 'chunk' ? record.time : record.time0)
    if (delta && first === null) first = time
    if (chunk.type === 'finish') { finish = str(row(chunk.reason).kind); code = str(row(row(chunk.reason).failure).code) }
  }
  return { first, finish, code }
}

function questionTexts(tool: string, args: unknown, raw: string): string[] {
  if (tool === 'exit_plan_mode') return [str(row(args).plan) ?? raw]
  const questions = list(row(args).questions).map(row).map(item => {
    const options = list(item.options).map(option => str(row(option).label)).filter(label => label !== null)
    return [str(item.question), str(item.detail), options.length > 0 ? options.map(label => `- ${label}`).join('\n') : null].filter(part => part).join('\n')
  }).filter(text => text.trim() !== '')
  return questions.length > 0 ? questions : [raw.trim() || tool]
}

interface Extra { readonly suffix?: string; readonly times?: Partial<Times> }
interface Projected { readonly event: ObservedEvent; readonly times: Partial<Times> }

/** One Session's log, in order. */
export class SessionProjector {
  readonly header: SessionHeader
  /** Event types read but not recorded, by count. */
  readonly skipped = new Map<string, number>()
  private readonly options: ProjectionOptions
  private readonly actor: string
  private readonly emitted = new Set<string>()
  private preset: string | undefined
  private announced = false
  private beforeStart = 0
  /** Events with an unusable time: the clock went back behind the run's start, or there is none. */
  undated = 0
  private step: string | null = null
  private stepAt: number | null = null
  private request: string | null = null
  private requested: Row = {}
  private response: string | null = null
  private assigned = false
  /** The last model answer asked for no tool, so only a new input makes the agent go on. */
  private finished = false
  private turnOpen = false
  /** Results and messages the next model request will carry. */
  private inputs: string[] = []
  private readonly queued = new Map<string, number>()
  private readonly tools = new Map<string, { source: string; tool: string; requests: string[] }>()

  /** The channel a lost event may have belonged to. */
  get channel(): Channel { return this.options.signals ? 'signals' : 'messages' }

  constructor(header: SessionHeader, options: ProjectionOptions) {
    this.header = header
    this.options = options
    this.preset = header.agentPreset
    this.actor = opaque(header.id) ?? 'session'
  }

  /** A helper gets its task from an agent. User-role input to it comes from outside. */
  private get child(): boolean { return this.header.origin === 'subagent' }

  private at(ms: unknown): number | null {
    const value = num(ms)
    if (value === null) return null
    const micros = Math.round((value - this.options.startedMs) * 1000)
    return micros >= 0 ? micros : null
  }

  private get role(): string | null {
    const header = { ...this.header, agentPreset: this.preset }
    const role = this.options.roleOf ? this.options.roleOf(header) : this.preset?.replace(/^os-optics-/, '') ?? null
    return role === null ? null : opaque(role)
  }

  project(event: SessionEvent): Projected[] {
    const at_us = this.at(event.time)
    const data = row(event.data)
    if (event.type === 'agent-preset/selected') this.preset = str(data.agentPreset) ?? this.preset
    if (at_us === null) {
      if (this.announced || num(event.time) === null) this.undated++
      else this.beforeStart++
      this.remember(event, data)
      return []
    }
    const out: Projected[] = []
    // Room for the sequence and a suffix. A cut id could name two Sessions.
    const id = `${this.actor.length <= 96 ? this.actor : `id-${sha256(this.actor).slice(0, 24)}`}.${event.seq}`
    const add = (action: string, args: Row, causes: readonly (string | null)[] = [], extra: Extra = {}): string => {
      const source_id = extra.suffix ? `${id}.${extra.suffix}` : id
      const by = action === 'signal' ? { actor: this.options.host ?? 'host-1', role: 'host' } : { actor: this.actor, role: this.role }
      out.push({ event: { run_id: '', source_id, at_us, ...by, action, args,
        causes: [...new Set(causes)].filter((cause): cause is string => cause !== null && this.emitted.has(cause)) },
        times: { generated_us: at_us, ...extra.times } })
      this.emitted.add(source_id)
      return source_id
    }
    if (!this.announced) {
      this.announced = true
      add('session', { parent: opaque(this.header.parentSession), preset: opaque(this.preset), origin: opaque(this.header.origin), before_start: this.beforeStart },
        [], { suffix: 'session' })
    }
    this.map(event, data, at_us, add)
    if (out.length === 0) this.skipped.set(event.type, (this.skipped.get(event.type) ?? 0) + 1)
    return out
  }

  /** State that setup events leave behind for the first recorded ones. */
  private remember(event: SessionEvent, data: Row): void {
    if (event.type === 'request/header') this.requested = row(row(data.header).config)
    // An earlier run's assignment ended with its turn. One whose turn is still open is this run's.
    if (event.type === 'user/message' && row(data.source).kind === 'user') this.assigned = true
    if (event.type === 'turn/end') this.assigned = false
  }

  private map(event: SessionEvent, data: Row, at_us: number,
              add: (action: string, args: Row, causes?: readonly (string | null)[], extra?: Extra) => string): void {
    const place = { turn: num(data.turn), step: num(data.step) }
    switch (event.type) {
      case 'agent-preset/selected': add('session', { preset: opaque(this.preset) }); break
      case 'turn/start': this.turnOpen = true; this.step = add('turn-start', { turn: place.turn }); break
      case 'turn/end': {
        const reason = row(data.reason)
        add('turn-end', { turn: place.turn, reason: str(reason.kind), code: str(row(reason.error).code), cancelled_by: str(row(reason.reason).kind) }, [this.response, this.step])
        break
      }
      case 'step/start':
        this.step = add('step-start', place, [this.step, ...this.inputs])
        this.stepAt = at_us
        break
      case 'user/message': this.message(event, data, at_us, add); break
      case 'request/context':
        add('model-context', { provider: str(data.provider), model: str(data.model), context_window: num(data.contextWindow) })
        break
      case 'request/header': {
        this.requested = row(row(data.header).config)
        this.request = add('model-request', { provider: str(this.requested.provider), model: str(this.requested.model),
          reasoning_effort: str(this.requested.reasoningEffort), reason: str(data.reason) }, [this.step])
        break
      }
      case 'assistant/message': case 'assistant/attempt': this.answer(event, data, place, at_us, add); break
      case 'llm/retry': {
        const failure = row(data.failure)
        add('model-retry', { ...place, retry_id: opaque(data.retryId), retry: num(data.retry), max_retries: num(data.maxRetries), delay_us: (num(data.delayMs) ?? 0) * 1000,
          provider: str(data.provider), code: str(failure.code), http_status: num(failure.status) }, [this.response])
        break
      }
      case 'llm/retry-started': add('model-retry-started', { ...place, retry_id: opaque(data.retryId), retry: num(data.retry) }); break
      case 'tool/call': this.toolCall(data.callId, str(data.name), str(data.arguments) ?? '', place, false, add); break
      case 'tool/ptc-dispatch-start': this.toolCall(data.subCallId, str(data.name), JSON.stringify(data.arguments) ?? '', place, true, add, data.parentCallId); break
      case 'tool/result': {
        const message = row(data.message)
        this.toolResult(message.toolCallId, message.isError === true, message.content, row(data.error), place, event, add)
        break
      }
      case 'tool/ptc-dispatch': this.toolResult(data.subCallId, data.isError === true, data.content, row(data.error), place, event, add); break
      case 'agent/inbox/spliced': {
        const inserted = list(data.inserted).map(item => opaque(row(item).id)).filter(item => item !== null)
        for (const message of inserted) this.queued.set(message, at_us)
        add('queue', { target: str(data.target), inserted, removed: num(data.removedCount) ?? 0, cancelled: data.outcome === 'canceled' })
        break
      }
      case 'compaction/start': case 'compaction/end': case 'compaction/summary': case 'compaction/prune':
        add('compaction', { phase: event.type.slice('compaction/'.length), compaction: opaque(data.compactionId), turn: place.turn, provider: str(data.provider),
          model: str(data.model), shadowed_seqs: list(data.shadowedSeqs).map(num), replaced_events: list(data.shadowedSeqs).length,
          replaced_tokens: num(data.shadowedTokenCount), failed: data.error !== undefined })
        break
      case 'subagent/catalog': {
        // The log does not say which call created the child. Only a single open delegation leaves no doubt.
        const open = [...this.tools.values()].filter(call => /^(?:subagent|workflow|run_code)/.test(call.tool))
        add('child-registered', { child: opaque(data.childId), mode: str(data.mode), name: str(data.name) }, open.length === 1 ? [open[0]!.source] : [])
        break
      }
      case 'job/registered': case 'job/settled':
        add('host-job', { phase: event.type.slice('job/'.length), job: opaque(data.jobId), kind: str(data.kind), status: str(data.status), cause: str(data.cause),
          producer_reported: typeof data.producerReported === 'boolean' ? data.producerReported : null, label: str(data.label) },
        [this.tools.get(opaque(row(data.toolCall).rootCallId) ?? '')?.source ?? null])
        break
      case 'team/task': {
        const task = row(data.task)
        add('task', { task: opaque(task.id), revision: num(task.revision), status: str(task.status), owner: opaque(task.ownerId),
          blocked_by: list(task.blockedBy).map(opaque), subject: str(task.subject), description: str(task.description) })
        break
      }
      case 'approval/asked': case 'approval/decided':
        add('approval', { phase: event.type.slice('approval/'.length), approval: opaque(data.id), tool: str(data.toolName), call: opaque(data.callId), outcome: str(data.outcome) })
        break
      case 'deliverables/presented':
        // The log names the file only. Its content was not hashed when it was shown, so its identity stays unavailable.
        list(data.files).forEach((file, index) => add('artifact', { kind: 'presented', file: str(row(file).path), sha256: null },
          [this.tools.get(opaque(data.callId) ?? '')?.source ?? null], { suffix: `f${index}` }))
        break
      case 'command/run': add('command', { name: str(data.name) }); break
      default:
    }
  }

  private message(event: SessionEvent, data: Row, at_us: number, add: Parameters<SessionProjector['map']>[3]): void {
    const source = row(data.source)
    const origin = str(source.kind) ?? 'unknown'
    const message = opaque(data.id)
    const text = visibleText(data.content)
    const submitted = message === null ? undefined : this.queued.get(message)
    const attribution = !INPUT.has(origin) ? null : origin === 'user' && !this.assigned && !this.child ? 'assignment' : 'unattributed'
    if (origin === 'user') this.assigned = true
    const opens = this.turnOpen
    const resumes = opens || this.finished
    this.turnOpen = this.finished = false
    const source_id = add('message', { message, direction: 'in', origin, attribution, opens_turn: opens, replaces_history: isObject(event.surfaceOp),
      sender: opaque(source.senderSessionId), stop_reason: str(source.stopReason), text }, [this.step],
    { times: { generated_us: submitted ?? null, delivered_us: at_us } })
    this.inputs.push(source_id)
    if (this.options.signals && resumes && CONTINUATION.test(origin) && text.trim() !== '') {
      add('signal', { kind: 'automatic-continuation', logical_id: `${source_id}.auto`, transmission: `${source_id}.auto.tx`, recipient: 'team', text }, [source_id], { suffix: 'auto' })
    }
  }

  private answer(event: SessionEvent, data: Row, place: Row, at_us: number, add: Parameters<SessionProjector['map']>[3]): void {
    const facts = streamFacts(data.stream)
    const requested = { requested_provider: str(this.requested.provider), requested_model: str(this.requested.model) }
    const timing = { started_us: this.stepAt, first_token_us: this.at(facts.first), ended_us: at_us, finish: facts.finish, code: facts.code }
    const causes = [this.step, this.request, ...this.inputs]
    if (event.type === 'assistant/attempt') { this.response = add('model-attempt', { ...place, ...requested, ...timing }, causes); return }
    const message = row(data.message)
    const blocks = list(message.content).map(row)
    const usage = row(data.usage)
    const text = visibleText(message.content)
    this.response = add('model-response', { ...place, ...requested, provider: str(row(message.source).provider), model: str(row(message.source).model), ...timing,
      interrupted: data.interrupted === true, input_tokens: num(usage.inputTokens), output_tokens: num(usage.outputTokens), cache_read_tokens: num(usage.cacheReadTokens),
      tool_calls: blocks.filter(block => block.type === 'tool-call').length, withheld_blocks: blocks.filter(block => block.type === 'reasoning').length }, causes)
    this.inputs = []
    this.finished = !blocks.some(block => block.type === 'tool-call')
    if (text.trim() !== '') add('message', { message: opaque(message.id), direction: 'out', text }, [this.response], { suffix: 'text' })
  }

  private toolCall(callId: unknown, tool: string | null, raw: string, place: Row, nested: boolean, add: Parameters<SessionProjector['map']>[3], parent?: unknown): void {
    const call = opaque(callId)
    let input: unknown = raw
    try { input = JSON.parse(raw) } catch { /* the model's malformed arguments stay text */ }
    const source = add('tool-call', { ...place, call, tool, nested, input }, [nested ? this.tools.get(opaque(parent) ?? '')?.source ?? null : this.response])
    const requests: string[] = []
    if (this.options.signals && tool !== null && QUESTION_TOOLS.has(tool)) {
      // The runtime logs the call before any gate decides on it, so this is the question as asked.
      questionTexts(tool, input, raw).forEach((text, index) => {
        const logical = `${source}.q${index}`
        add('signal', { kind: 'request', logical_id: logical, transmission: `${logical}.tx`, recipient: 'user', text }, [source], { suffix: `q${index}` })
        requests.push(logical)
      })
    }
    if (call !== null) this.tools.set(call, { source, tool: tool ?? 'unknown', requests })
  }

  private toolResult(callId: unknown, isError: boolean, content: unknown, error: Row, place: Row, event: SessionEvent, add: Parameters<SessionProjector['map']>[3]): void {
    const call = opaque(callId)
    const known = call === null ? undefined : this.tools.get(call)
    const text = visibleText(content)
    const gate = str(error.name)
    // Without an error identity a refusal looks like any other failure.
    const denied = !isError ? false : gate !== null && GATE.test(gate) ? true : gate === null ? null : false
    const replaces = isObject(event.surfaceOp)
    const source = add('tool-result', { ...place, call, tool: known?.tool ?? null, is_error: isError, denied, error: gate, code: str(error.code), replaces_history: replaces,
      output: text,
      // Somebody outside the team answered. The log does not say who.
      ...known && QUESTION_TOOLS.has(known.tool) && !isError && !replaces ? { attribution: 'unattributed' } : {} }, [known?.source ?? null])
    if (event.type === 'tool/result' && !replaces) this.inputs.push(source)
    if (!known || replaces) return
    if (denied === true) known.requests.forEach((request, index) => {
      add('signal', { kind: 'reply', logical_id: `${source}.r${index}`, transmission: `${source}.r${index}.tx`, recipient: 'team', sender: 'host', request_id: request,
        text: text.trim() || 'Refused.' }, [source], { suffix: `r${index}` })
    })
    this.tools.delete(call!)
  }
}

/** Events a stored Session owns: a fork's log starts with a copy of its parent's, up to the inherited marker. */
export function ownEvents(events: readonly SessionEvent[]): readonly SessionEvent[] {
  const cut = events.findLastIndex(event => event.type === 'session/end-seed' && row(event.data).inherited === true)
  return events.slice(cut + 1)
}

/** Read stored Sessions (`header` line first, then events) into an observer, merged in time order. */
export function observeStored(observer: Observer, sessions: readonly { header: SessionHeader; events: readonly SessionEvent[] }[], options: ProjectionOptions): void {
  const queues = sessions.map(({ header, events }) => ({ events: ownEvents(events), at: 0, projector: new SessionProjector(header, options) }))
  for (const { events } of queues) {
    if (events.some((event, index) => index > 0 && event.seq !== events[index - 1]!.seq + 1)) observer.gap(SESSION_SOURCE, 'SEQUENCE_GAP', options.signals ? 'signals' : 'messages')
  }
  for (;;) {
    let next: typeof queues[number] | undefined
    for (const queue of queues) if (queue.at < queue.events.length && (!next || queue.events[queue.at]!.time < next.events[next.at]!.time)) next = queue
    if (!next) return
    deliver(observer, next.projector, next.events[next.at++]!, false)
  }
}

function deliver(observer: Observer, projector: SessionProjector, event: SessionEvent, live: boolean): void {
  const undated = projector.undated
  for (const { event: projected, times } of projector.project(event)) {
    // A stored log carries no observation time. The observer's own clock would date the replay instead.
    observer.submit(SESSION_SOURCE, { ...projected, run_id: observer.state.runId }, live ? times : { ...times, observed_us: null })
  }
  if (projector.undated > undated) observer.gap(SESSION_SOURCE, 'TIME_INVALID', projector.channel)
}

interface Child { readonly runId?: unknown; readonly id?: unknown; readonly parentSessionId?: unknown; readonly provider?: unknown; readonly stopReason?: unknown }
/** `firstLiveSeq`: the length of the log this instance was opened with. */
interface LiveSession { readonly header: SessionHeader; readonly firstLiveSeq?: number }
/** The part of the runtime's context this source uses. */
export interface SessionHost {
  on(event: 'session/event', listener: (session: LiveSession, event: SessionEvent) => void): unknown
  on(event: 'subagent/start' | 'subagent/end', listener: (info: Child) => void): unknown
  on(event: 'agent/status', listener: (payload: { readonly agent: { readonly session?: { readonly header: SessionHeader } }; readonly status: unknown }) => void): unknown
}

/**
 * Listen to a running host. `now` gives run-relative monotonic microseconds from the same instant as `startedMs`.
 * Whatever goes wrong here becomes a gap in the stream, never an error in the host.
 */
export function connectSessions(ctx: SessionHost, observer: Observer, options: ProjectionOptions & { readonly now: () => number }): void {
  const projectors = new Map<string, { projector: SessionProjector; next: number }>()
  const contained = <T extends unknown[]>(run: (...args: T) => void) => (...args: T): void => {
    try { run(...args) } catch { observer.gap(SESSION_SOURCE, 'SOURCE_FAILED', options.signals ? 'signals' : 'messages') }
  }
  const roleOf = (key: string): string | null => opaque(projectors.get(key)?.projector.header.agentPreset?.replace(/^os-optics-/, ''))
  let notices = 0
  const notice = (action: string, header: { id: unknown }, args: Row): void => {
    const actor = opaque(header.id) ?? 'session'
    const at_us = options.now()
    observer.submit(SESSION_SOURCE, { run_id: observer.state.runId, source_id: `live-${notices++}`, at_us, actor, role: roleOf(actor), action, args, causes: [] },
      { generated_us: at_us })
  }
  ctx.on('session/event', contained((session, event) => {
    const key = opaque(session.header.id) ?? 'session'
    let known = projectors.get(key)
    if (!known) {
      known = { projector: new SessionProjector(session.header, options), next: event.seq }
      projectors.set(key, known)
      // The runtime does not publish what a Session starts with. A fork's is its parent's, a resumed one's was never seen here.
      if (event.seq > 0 && session.header.isSeeded !== true) observer.gap(SESSION_SOURCE, 'HISTORY_UNSEEN', 'messages')
    }
    // A Session that is opened again, as for the next task of a helper, first writes one marker that the runtime does not publish.
    const reopened = known.next === session.firstLiveSeq && event.seq === known.next + 1
    if (event.seq !== known.next && !reopened) observer.gap(SESSION_SOURCE, 'SEQUENCE_GAP', known.projector.channel, Math.abs(event.seq - known.next))
    known.next = event.seq + 1
    deliver(observer, known.projector, event, true)
  }))
  const child = (info: Child): Row => ({ run: opaque(info.runId), parent: opaque(info.parentSessionId), provider: str(info.provider) })
  ctx.on('subagent/start', contained(info => notice('child-start', { id: info.id }, child(info))))
  ctx.on('subagent/end', contained(info => notice('child-end', { id: info.id },
    { ...child(info), stop_reason: str(info.stopReason) ?? str(row(info.stopReason).kind) })))
  ctx.on('agent/status', contained(({ agent, status }) => { if (agent.session) notice('agent-status', agent.session.header, { status: str(status) }) }))
}
