/**
 * What small local models do that the runtime takes for normal work.
 *
 * - **A loop**: the same calls with the same results again and again. The runtime reminds the model after 3, 5 and 8
 *   equal calls and never ends it. After `IDLE_STEPS` steps in which no call and no result was new, the next
 *   request is not sent and the turn ends with that cause. Steps that take time are waits, not a loop.
 *
 * It works on the model's stream (`llm/stream`), for leads and helpers alike.
 */
import { createHash } from 'node:crypto'
import { REPEATED_CALLS } from './connection-check.ts'

/** Steps in a row that brought nothing new, after which the turn ends. The runtime's last reminder comes after 8 equal calls. */
export const IDLE_STEPS = 12
/** A call that took this long waited for something. */
const WAIT_MS = 5000
/** How the runtime ends its report on a background job that still runs. */
const JOB_GOES_ON = /\[status: (?:running|stopping)\b/

interface SessionEvent { readonly type: string; readonly time?: number; readonly data?: unknown }
interface Watch {
  readonly seen: Set<string>
  readonly open: Map<unknown, { readonly call: string; readonly name: string; readonly at: number }>
  /** The last call, for the message. */
  name: string
  called: boolean
  fresh: boolean
  idle: number
}

/** Counts, per conversation, the steps of the open turn in a row that brought nothing new. */
export class LoopWatch {
  private readonly turns = new Map<string, Watch>()

  observe(session: string, event: SessionEvent): void {
    if (event.type === 'turn/end') this.turns.delete(session)
    if (event.type === 'turn/start') this.turns.set(session, { seen: new Set(), open: new Map(), name: '', called: false, fresh: false, idle: 0 })
    const watch = this.turns.get(session)
    if (watch === undefined) return
    const at = event.time ?? Date.now()
    if (event.type === 'compaction/end') {
      // The model no longer has the earlier results, so it may read them again.
      watch.seen.clear()
    } else if (event.type === 'user/message') {
      // The person, a helper's report or a finished job. The runtime's own reminders of a loop are no news.
      const { source, content } = event.data as { source?: { kind?: unknown }; content?: unknown }
      const text = JSON.stringify(content)
      if (source?.kind === 'user' || (source?.kind !== 'repeat-tool-reminder' && !watch.seen.has(text))) watch.idle = 0
      watch.seen.add(text)
    } else if (event.type === 'tool/call') {
      const { callId, name, arguments: args } = event.data as { callId: unknown; name: string; arguments: unknown }
      watch.open.set(callId, { call: JSON.stringify([name, args]), name, at })
    } else if (event.type === 'tool/result') {
      const { message } = event.data as { message: { toolCallId: unknown; content: unknown } }
      const open = watch.open.get(message.toolCallId)
      // A result that the runtime shortens later is written again. It belongs to no open call.
      if (open === undefined) return
      watch.open.delete(message.toolCallId)
      const key = createHash('sha256').update(open.call).update(JSON.stringify(message.content)).digest('base64')
      if (!watch.seen.has(key) || at - open.at >= WAIT_MS || JOB_GOES_ON.test(JSON.stringify(message.content))) watch.fresh = true
      watch.seen.add(key)
      watch.called = true
      watch.name = open.name
    } else if (event.type === 'step/end') {
      if (watch.called) watch.idle = watch.fresh ? 0 : watch.idle + 1
      watch.called = watch.fresh = false
    }
  }

  /** The tool a stuck conversation repeats, once: a repeated request goes on. */
  stuck(session: string): string | undefined {
    const watch = this.turns.get(session)
    if (watch === undefined || watch.idle < IDLE_STEPS) return undefined
    watch.idle = 0
    return watch.name
  }
}

export interface Request {
  readonly purpose?: string
  readonly sessionId?: string
}
export type Chunk = { readonly type: string; readonly reason?: { readonly kind: string; readonly failure?: { readonly code: string; readonly message: string } } }

const failed = (code: string, message: string): Chunk => ({ type: 'finish', reason: { kind: 'error', failure: { code, message } } })

export interface WeakModelHost {
  on(event: 'session/event', listener: (session: { readonly id: string }, event: SessionEvent) => void): unknown
  on(event: 'llm/stream', listener: (request: Request, next: () => AsyncIterable<Chunk>) => AsyncIterable<Chunk>): unknown
}

export function installWeakModel(ctx: WeakModelHost): void {
  const loops = new LoopWatch()
  ctx.on('session/event', (session, event) => { loops.observe(session.id, event) })
  ctx.on('llm/stream', async function* (request, next) {
    if (request.sessionId === undefined || request.purpose !== undefined) { yield* next(); return }
    const tool = loops.stuck(request.sessionId)
    if (tool !== undefined) {
      yield failed(REPEATED_CALLS, `The model repeated the same calls (last: ${tool}) for ${IDLE_STEPS} steps and got nothing new, so its turn was ended`)
      return
    }
    yield* next()
  })
}
