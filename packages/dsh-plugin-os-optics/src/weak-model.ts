/**
 * What small local models do that the runtime takes for normal work.
 *
 * - **A loop**: the same calls with the same results again and again. The runtime reminds the model after 3, 5 and 8
 *   equal calls and never ends it. After `IDLE_STEPS` steps in which no call and no result was new, the next
 *   request is not sent and the turn ends with that cause. Steps that take time are waits, not a loop.
 * - **An answer that does nothing**: a tool call written as text (often the server has no tool-call parser), or only
 *   thoughts in reply to the person. The runtime calls the turn completed, and the person sees nothing happen. Here such an
 *   answer is a failed request under the runtime's own codes for unusable answers: it is asked again by the provider's retry
 *   policy, and then the turn ends with the cause.
 * - **A tool name in another case**, such as `Bash` for `bash`: the one tool that is meant is called.
 *
 * All work on the model's stream (`llm/stream`), for leads and helpers alike.
 */
import { createHash } from 'node:crypto'
import { CALL_AS_TEXT, REPEATED_CALLS } from './connection-check.ts'

/** Steps in a row that brought nothing new, after which the turn ends. The runtime's last reminder comes after 8 equal calls. */
export const IDLE_STEPS = 12
/** A call that took this long waited for something. */
const WAIT_MS = 5000
/** A shell call that waits, whatever it took: short sleeps are how a model watches a log. */
const SLEEPS = /(?:\b|\\n)(?:sleep|Start-Sleep)\b/i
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
      if (!watch.seen.has(key) || at - open.at >= WAIT_MS || SLEEPS.test(open.call) || JOB_GOES_ON.test(JSON.stringify(message.content))) watch.fresh = true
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

// How models write a call when their server does not read it: Hermes and Qwen, Mistral, Llama 3, Qwen3-Coder, gpt-oss.
const WRITTEN_CALLS = [
  /(?:<tool_call>|<\|tool_call\|?>|\[TOOL_CALLS\]\s*\[?|<\|python_tag\|>)\s*\{\s*"name"\s*:\s*"([\w.-]+)"/i,
  /\[TOOL_CALLS\]\s*([\w.-]+)\s*(?:\[ARGS\]\s*)?\{/,
  /<function=([\w.-]+)>/i,
  /<\|channel\|>commentary to=functions\.([\w-]+)/,
]
const FENCED = /^```(?:json|tool_call)?\s*\n([\s\S]*?)\n?```$/

/** The offered tool that `text` calls in writing, if it does. An example inside an explanation is no call. */
export function writtenCall(text: string, tools: readonly string[]): string | undefined {
  const offered = (name: unknown): string | undefined => tools.find(tool => tool === name)
  const whole = text.trim()
  const bare = FENCED.exec(whole)?.[1] ?? whole
  if (/^[[{]/.test(bare)) {
    try {
      const value: unknown = JSON.parse(bare)
      const call = (Array.isArray(value) ? value[0] : value) as { name?: unknown; arguments?: unknown; parameters?: unknown } | null | undefined
      return typeof (call?.arguments ?? call?.parameters) === 'object' ? offered(call?.name) : undefined
    } catch { /* no JSON */ }
  }
  const outside = whole.replace(/```[\s\S]*?```/g, '')
  for (const pattern of WRITTEN_CALLS) {
    const name = offered(pattern.exec(outside)?.[1])
    if (name !== undefined) return name
  }
  return undefined
}

interface Message { readonly role: string; readonly source?: { readonly kind?: unknown }; readonly content: readonly { readonly type: string; readonly text?: string }[] }
export interface Request {
  readonly purpose?: string
  readonly sessionId?: string
  readonly tools?: readonly { readonly name: string }[]
  readonly messages: readonly Message[]
}
type Block = { readonly type: string; readonly text?: string; readonly name?: string }
export type Chunk = { readonly type: string; readonly name?: string; readonly block?: Block; readonly reason?: { readonly kind: string; readonly failure?: { readonly code: string; readonly message: string } } }

const says = (blocks: readonly Block[]): boolean => blocks.some(block => block.type === 'text' && (block.text ?? '').trim() !== '')

/** Whether the person has asked something and read no word since. */
function personWaits(messages: readonly Message[]): boolean {
  for (const message of [...messages].reverse()) {
    if (message.role === 'assistant' && says(message.content)) return false
    if (message.role === 'user' && message.source?.kind === 'user') return true
  }
  return false
}

/** The offered tool that differs from `name` only in case, when there is exactly one, else `name`. */
export function meantTool(name: string, tools: readonly string[]): string {
  if (tools.includes(name)) return name
  const [tool, ...others] = tools.filter(offered => offered.toLowerCase() === name.toLowerCase())
  return tool === undefined || others.length > 0 ? name : tool
}

function namedAsOffered(chunk: Chunk, tools: readonly string[]): Chunk {
  if (chunk.type === 'tool-call-delta' && chunk.name !== undefined) return { ...chunk, name: meantTool(chunk.name, tools) }
  const { block } = chunk
  return block?.type === 'tool-call' && block.name !== undefined ? { ...chunk, block: { ...block, name: meantTool(block.name, tools) } } : chunk
}

const failed = (code: string, message: string): Chunk => ({ type: 'finish', reason: { kind: 'error', failure: { code, message } } })

/** The model's answer to a conversation, with a failure in place of an end that leaves nothing done. */
export async function* usableAnswer(request: Request, chunks: AsyncIterable<Chunk>): AsyncIterable<Chunk> {
  const blocks: Block[] = []
  const tools = (request.tools ?? []).map(offered => offered.name)
  for await (const chunk of chunks) {
    if (chunk.type === 'block-end' && chunk.block !== undefined) blocks.push(chunk.block)
    if (chunk.type === 'finish' && chunk.reason?.kind === 'stop' && !blocks.some(block => block.type === 'tool-call')) {
      const text = blocks.map(block => (block.type === 'text' ? block.text ?? '' : '')).join('\n')
      const tool = writtenCall(text, tools)
      if (tool !== undefined) {
        yield failed('INVALID_TOOL_ARGUMENTS', `${CALL_AS_TEXT} (${tool}), so nothing ran: ${text.trim().slice(0, 300)}`)
        return
      }
      if (blocks.length > 0 && !says(blocks) && personWaits(request.messages)) {
        yield failed('EMPTY_RESPONSE', 'The model stopped after its thoughts, without an answer or a tool call')
        return
      }
    }
    yield namedAsOffered(chunk, tools)
  }
}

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
    yield* usableAnswer(request, next())
  })
}
