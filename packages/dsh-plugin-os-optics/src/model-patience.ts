/**
 * Work that is already going on waits for a model that is away, and goes on by itself.
 *
 * The runtime repeats a failed model request for about 15 seconds (`dsh-llm-retry`, five retries), and not at all when
 * the server asks for a longer pause than 10 seconds. Then the turn ends, and a design that runs without a person stands
 * still until somebody writes. Here the same request waits on, up to half an hour in growing steps, when all of this holds:
 *
 * - the cause can pass by itself: a rate limit, a server error, a timeout or a lost connection;
 * - this model service has answered since the app started, and the request is not the first one after a message that a
 *   person has just written: they learn the cause at once. A message that stood in the queue for a minute or more, and
 *   the first request of a helper or of a lead that a helper's report woke, belong to work that was going on;
 * - the conversation is one of OS Optics, and the provider has the runtime's own retry policy. A policy the user wrote decides.
 *
 * A wait is recorded as a retry of the runtime (`llm/retry`, `llm/retry-started`), continuing its count, so the chat shows
 * one row for the whole outage and drops a broken partial answer. Stop, archive and closing the app end the wait at once
 * through the turn's own signal. A message from the person ends it early, and is read at the next step or turn as usual.
 * A context compaction that finds the model away does not end the work either. Between two steps the runtime goes on without it, and
 * the step's own request waits. After a request that was too long, the request waits here for the compaction's cause (`compactionFailure`).
 * A managed run has its own rules and time limit (`team-control/`) and does not use this.
 */
import { randomUUID } from 'node:crypto'
import { classifyFailure, type FailureClass } from './connection-check.ts'
import { PRESETS } from './progress-updates.ts'

/** Failure codes of causes that can pass. */
const PASSING: ReadonlySet<string> = new Set(['RATE_LIMIT', 'SERVER', 'TIMEOUT', 'TRANSPORT', 'STREAM_CLOSED'])
/** What the provider's words may still say under such a code: these do not pass. */
const LASTING: ReadonlySet<FailureClass> = new Set<FailureClass>(['auth', 'missing-key', 'unknown-model', 'wrong-address', 'no-tool-calls', 'context'])
/** An empty account or a used-up daily or weekly allowance under the code of a rate limit. The runtime knows other words (`QUOTA`). */
const USED_UP = /余额不足|欠费|充值|使用上限|今日|每日|\bdaily\b|\bper[ -]day\b/i

export interface RetryPolicy {
  readonly mode: string
  readonly maxRetries?: number
  readonly retryableCodes?: readonly string[]
  readonly initialDelayMs: number
  readonly maxDelayMs: number
  readonly jitterRatio: number
}
/** The runtime's policy for a provider that names none (`resolveRetryPolicy(undefined)`; a unit test compares them). */
export const RUNTIME_POLICY = {
  mode: 'normal', maxRetries: 5, initialDelayMs: 500, maxDelayMs: 10_000, jitterRatio: 0.1,
  retryableCodes: ['EMPTY_RESPONSE', 'INVALID_TOOL_ARGUMENTS', 'RATE_LIMIT', 'SERVER', 'TIMEOUT', 'TRANSPORT'],
} as const

/** The name `dsh-llm-retry` gives a policy in its records. The same name keeps an outage in one chain of retries. */
const policyKey = (p: RetryPolicy): string => JSON.stringify(
  [p.mode, p.maxRetries, [...p.retryableCodes ?? []].sort(), p.initialDelayMs, p.maxDelayMs, p.jitterRatio])

export interface Waits {
  /** The first wait; each further one is twice as long. */
  readonly firstMs: number
  readonly longestMs: number
  /** All waits of one request together. 0 turns waiting off. */
  readonly totalMs: number
}
export const WAITS: Waits = { firstMs: 15_000, longestMs: 120_000, totalMs: 30 * 60_000 }
/** Host environment override `first,longest,total` in milliseconds (tests and diagnostics). */
export const WAITS_ENV = 'OS_OPTICS_MODEL_WAIT_MS'
/** Each wait is up to this much shorter or longer, so that a team does not ask in the same moment. */
const JITTER = 0.2

export function readWaits(env: Readonly<Record<string, string | undefined>>): Waits {
  const [firstMs = NaN, longestMs = NaN, totalMs = NaN, ...rest] = (env[WAITS_ENV] ?? '').split(',').map(Number)
  const valid = rest.length === 0 && firstMs > 0 && longestMs >= firstMs && longestMs < 2 ** 30 && totalMs >= 0
  return valid ? { firstMs, longestMs, totalMs } : WAITS
}

export interface Failure {
  readonly code: string
  readonly message: string
  readonly status?: number
  readonly providerRetryAfterMs?: number
}

/** Whether the cause of a failed request can pass without anybody doing something. */
export function canPass(failure: Failure): boolean {
  return PASSING.has(failure.code) && !LASTING.has(classifyFailure(failure)) && !USED_UP.test(failure.message)
}

/** The code of a cause that can pass, by what the words of a failed compaction say (the runtime records no code). */
const PASSING_CLASS: Partial<Record<FailureClass, string>> = { 'rate-limit': 'RATE_LIMIT', 'server': 'SERVER', 'timeout': 'TIMEOUT', 'unreachable': 'TRANSPORT', 'cut-off': 'TRANSPORT' }
function compactionFailure(message: string): Failure {
  return { code: PASSING_CLASS[classifyFailure({ message })] ?? 'COMPACTION_FAILED', message }
}

interface Session {
  readonly header: { readonly agentPreset?: string }
  append(type: string, data: unknown): unknown
}
interface Agent { readonly id: string; readonly ctx: unknown; readonly session: Session }
type Action = { readonly kind: string } | undefined
/** The finish reason of one attempt; `error` and `aborted` carry the failure (the runtime's `FinishReason`). */
type FinishReason = { readonly kind: 'error' | 'aborted'; readonly failure: Failure } | { readonly kind: string; readonly failure?: undefined }
/** `agent/request-finish`, dispatched after every model-request attempt (DSH 0.3.0-rc.4 and later). */
export interface RequestFinish {
  readonly agent: Agent
  readonly turn: number
  readonly step: number
  readonly config: { readonly provider: string }
  readonly reason: FinishReason
  readonly retryPolicy: RetryPolicy | undefined
  readonly signal: AbortSignal
}
interface SessionEvent { readonly type: string; readonly data?: unknown }
interface Sourced { readonly id?: unknown; readonly source?: { readonly kind?: unknown; readonly provider?: unknown } }
interface Chain { readonly retryId: string; readonly retry: number; readonly policyKey: string }

export interface PatienceContext {
  readonly logger: { warn(message: string, ...args: unknown[]): void }
  inject(names: string[], callback: (ctx: PatienceScope) => void): unknown
}
interface PatienceScope {
  readonly agentPresets: { composedPreset(ctx: unknown): string | undefined }
  readonly subagents: { rootOf(agent: Agent): Agent }
  on(event: 'agent/request-finish', listener: (finish: RequestFinish, next: () => Promise<Action>) => Promise<Action>, options: { prepend: true }): unknown
  on(event: 'agent/inbox/inserted', listener: (inserted: { agent: Agent; message: Sourced }) => void): unknown
  on(event: 'agent/inbox/discarded', listener: (discarded: { message: Sourced }) => void): unknown
  on(event: 'session/event', listener: (session: Session, event: SessionEvent) => void): unknown
  effect(execute: () => () => void): unknown
}

/** Sources of a message behind which a person waits for an answer. */
const PERSON: ReadonlySet<unknown> = new Set(['user', 'retry', 'user-question-reply'])
/** Whoever wrote this long before the message is read does not sit and wait for the cause. */
const JUST_WRITTEN_MS = 60_000

/** @param random - in 0..1, for the jitter. */
export function installModelPatience(ctx: PatienceContext, waits: Waits = readWaits(process.env), random: () => number = Math.random): void {
  if (waits.totalMs === 0) return
  /** The model services that have answered since the app started. */
  const answered = new Set<unknown>()
  /** When each message of a person came that no turn has read yet, by its id. */
  const written = new Map<unknown, number>()
  /** The open turn of a Session: whether it read what a person has just written, the retries of its current request, and why its last compaction failed. */
  const turns = new WeakMap<Session, { person: boolean; chain?: Chain | undefined; compaction?: Failure | undefined }>()
  const requests = new WeakMap<Agent, { at: string; tries: number; waited: number; asked: number }>()
  const waiting = new Map<Agent, () => void>()
  const lifetime = new AbortController()

  /** Resolves when the time is up, a person writes (`message`) or the work is stopped (`stop`). */
  const pause = (agent: Agent, ms: number, signal: AbortSignal): Promise<'time' | 'message' | 'stop'> => new Promise((resolve) => {
    const end = (why: 'time' | 'message' | 'stop'): void => {
      clearTimeout(timer)
      signal.removeEventListener('abort', stop)
      waiting.delete(agent)
      resolve(why)
    }
    const stop = (): void => { end('stop') }
    const timer = setTimeout(end, ms, 'time')
    signal.addEventListener('abort', stop, { once: true })
    waiting.set(agent, () => { end('message') })
    if (signal.aborted) stop()
  })

  ctx.inject(['agentPresets', 'subagents'], (scope) => {
    const ours = (agent: Agent): boolean => {
      try {
        const root = scope.subagents.rootOf(agent)
        const preset = scope.agentPresets.composedPreset(root.ctx) ?? root.session.header.agentPreset
        return preset !== undefined && (PRESETS.has(preset) || preset.startsWith('os-optics-'))
      } catch { return false }
    }
    scope.on('session/event', (session, { type, data }) => {
      if (type === 'turn/start') turns.set(session, { person: false })
      const turn = turns.get(session)
      if (turn === undefined) return
      if (type === 'user/message' && PERSON.has((data as Sourced).source?.kind)) {
        const { id } = data as Sourced
        if (Date.now() - (written.get(id) ?? Date.now()) < JUST_WRITTEN_MS) turn.person = true
        written.delete(id)
      } else if (type === 'step/start') turn.chain = undefined
      else if (type === 'llm/retry') turn.chain = data as Chain
      else if (type === 'compaction/end') {
        const { error } = data as { error?: unknown }
        turn.compaction = typeof error === 'string' ? compactionFailure(error) : undefined
      } else if (type === 'assistant/message') answered.add((data as { message: Sourced }).message.source?.provider)
    })
    scope.on('agent/inbox/inserted', ({ agent, message }) => {
      if (!PERSON.has(message.source?.kind)) return
      // A turn that could not read it puts it back: it is no newer then.
      if (!written.has(message.id)) written.set(message.id, Date.now())
      waiting.get(agent)?.()
    })
    scope.on('agent/inbox/discarded', ({ message }) => { written.delete(message.id) })
    // First in the chain, to act only when the provider's policy and every other recovery have given up.
    scope.on('agent/request-finish', async (finish, next) => {
      // Only a failed attempt; a completed one goes on through the chain untouched.
      if (finish.reason.failure === undefined) return next()
      const action = await next()
      const { agent, turn, step, config: { provider }, retryPolicy: policy, signal } = finish
      const open = turns.get(agent.session)
      // Asked again, the request is too long again, and the runtime compacts again.
      const failed = finish.reason.failure
      const failure = failed.code === 'CONTEXT_WINDOW_EXCEEDED' ? open?.compaction ?? failed : failed
      if (action?.kind === 'retry' || signal.aborted || open === undefined || !canPass(failure) || !answered.has(provider)
        || (step === 1 && open.person) || policy === undefined || policyKey(policy) !== policyKey(RUNTIME_POLICY) || !ours(agent)) return action

      const at = `${turn}:${step}`
      const last = requests.get(agent)
      const request = last?.at === at ? last : { at, tries: 0, waited: 0, asked: Date.now() }
      requests.set(agent, request)
      // A request that hangs until its timeout uses up the time too. Time in which the computer slept does not.
      request.waited += Math.min(Math.max(0, Date.now() - request.asked), waits.longestMs)
      const own = Math.min(waits.firstMs * 2 ** request.tries, waits.longestMs) * (1 - JITTER + 2 * JITTER * random())
      const wanted = (failure.providerRetryAfterMs ?? 0) * (1 + JITTER * random())
      const left = waits.totalMs - request.waited
      if (left <= 0 || (failure.providerRetryAfterMs ?? 0) > left) return action
      const delayMs = Math.round(Math.min(Math.max(own, wanted), left))
      if (request.tries === 0) ctx.logger.warn(`the model is away (${failure.code}): the work waits up to ${Math.round(left / 60_000)} min for it`)
      request.tries++

      const retry = (open.chain?.retry ?? 0) + 1
      const retryId = open.chain?.retryId ?? randomUUID()
      agent.session.append('llm/retry', {
        retryId, turn, step, provider, mode: 'normal', policyKey: open.chain?.policyKey ?? policyKey(policy), retry,
        // The record's format wants a limit that is not below the count. Ours is a time.
        maxRetries: Math.max(retry, RUNTIME_POLICY.maxRetries), delayMs, failure,
      })
      const from = Date.now()
      const ended = await pause(agent, delayMs, AbortSignal.any([signal, lifetime.signal]))
      if (ended === 'stop') return action
      agent.session.append('llm/retry-started', { retryId, turn, step, retry })
      request.waited += ended === 'time' ? delayMs : Math.min(delayMs, Math.max(0, Date.now() - from))
      request.asked = Date.now()
      return { kind: 'retry' }
    }, { prepend: true })
    scope.effect(() => () => { lifetime.abort() })
  })
}
