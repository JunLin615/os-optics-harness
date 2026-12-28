/** A fresh managed root may inherit visible messages, never another session's tools, grants or ledger. */
import { readFileSync, realpathSync } from 'node:fs'
import { isAbsolute, relative, sep } from 'node:path'
import type { ModelSelection } from '@deepseek-ai/dsh-agent'
import { createAssistantMessage, createToolResultMessage, createUserMessage, ToolCallId, type GenerateOptions } from '@deepseek-ai/dsh-llm'
import { SessionSeq, type SessionEvent } from '@deepseek-ai/dsh-session'
import { canonicalDigest, sha256 } from './canonical.ts'
import { RunControlError, TOKEN, type DiagnosticArgs } from './contract.ts'

export const HISTORY_ENV = 'OS_OPTICS_RUN_HISTORY'

export interface RunHistory {
  seed: SessionEvent[]
  receipt: Omit<DiagnosticArgs['history-loaded'], 'estimated_tokens'>
  selection: ModelSelection
}

/** A pruned tool result can keep its id, so compare content as well. */
export function messageRefs(messages: GenerateOptions['messages']) {
  return {
    messages: messages.length,
    ids: messages.map(message => message.id ?? null),
    digests: messages.map(({ role, content }) => canonicalDigest({ role, content })),
  }
}

function reject(): never {
  throw new RunControlError('RUN_HISTORY_INVALID', 'Expected a private, settled os-optics.run-history.v1 file matching the brief')
}

function fields(value: unknown, keys?: string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)
      || (keys && Object.keys(value).some(key => !keys.includes(key)))) reject()
  return value as Record<string, unknown>
}

function identifier(value: unknown): string {
  if (typeof value !== 'string' || !TOKEN.test(value)) reject()
  return value
}

export function readHistory(env: NodeJS.ProcessEnv, managed: boolean, cwd: string, task: string, selection: ModelSelection): RunHistory | undefined {
  const path = env[HISTORY_ENV]
  if (path === undefined) return undefined
  delete env[HISTORY_ENV]
  if (!managed || !isAbsolute(path)) reject()
  let data: Buffer
  let parsed: unknown
  try {
    const file = realpathSync.native(path)
    const rel = relative(realpathSync.native(cwd), file)
    if (!isAbsolute(rel) && !rel.startsWith('..' + sep)) reject()
    data = readFileSync(file)
    parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(data))
  } catch { return reject() }
  const { schema, messages } = fields(parsed, ['schema', 'messages'])
  if (schema !== 'os-optics.run-history.v1' || !Array.isArray(messages) || messages.length < 3) reject()
  const first = fields(messages[0], ['role', 'text'])
  if (first.role !== 'user' || first.text !== task) reject()

  // A fresh route from this launch lets the native pressure check price the seed at the very first pre-step.
  const stamp = (index: number) => ({ time: 0, seq: SessionSeq(index) })
  const surface = (index: number) => ({ ...stamp(index), surfaceOp: 'append' as const })
  const source = { provider: selection.provider, model: selection.model }
  const user = createUserMessage({ content: [{ type: 'text', text: task }], source: { kind: 'user' } })
  const seed: SessionEvent[] = [
    { ...stamp(0), type: 'request/header', data: { reason: 'initial', header: { config: { ...selection } } } },
    { ...surface(1), type: 'user/message', data: user },
  ]
  const visible: GenerateOptions['messages'] = [user]
  const seqs = [1]
  const seen = new Set<string>()
  let step = 0
  for (let i = 1; i < messages.length;) {
    const { role, text, calls } = fields(messages[i++], ['role', 'text', 'calls'])
    if (role !== 'assistant' || (text !== undefined && typeof text !== 'string') || !Array.isArray(calls) || calls.length === 0) reject()
    const blocks = calls.map(item => {
      const call = fields(item, ['id', 'name', 'arguments'])
      const id = identifier(call.id)
      if (seen.has(id)) reject()
      seen.add(id)
      return { type: 'tool-call' as const, id: ToolCallId(id), name: identifier(call.name), arguments: JSON.stringify(fields(call.arguments)) }
    })
    const message = createAssistantMessage({ source, content: [...text ? [{ type: 'text' as const, text }] : [], ...blocks] })
    // Native token accounting brackets every assistant message, including inherited messages.
    seed.push({ ...stamp(seed.length), type: 'step/start', data: { turn: 0, step: ++step } })
    visible.push(message)
    seqs.push(seed.length)
    seed.push({ ...surface(seed.length), type: 'assistant/message', data: { turn: 0, step, message, stream: [] } })
    for (const call of blocks) {
      const result = fields(messages[i++], ['role', 'id', 'name', 'text', 'is_error'])
      if (result.role !== 'tool' || result.id !== call.id || result.name !== call.name || typeof result.text !== 'string'
          || (result.is_error !== undefined && typeof result.is_error !== 'boolean')) reject()
      const reply = createToolResultMessage({ callId: call.id, content: [{ type: 'text', text: result.text }], isError: result.is_error === true })
      visible.push(reply)
      seqs.push(seed.length)
      seed.push({ ...surface(seed.length), type: 'tool/result', data: { turn: 0, step, message: reply } })
    }
    seed.push({ ...stamp(seed.length), type: 'step/end', data: { turn: 0, step } })
  }
  return { seed, receipt: { sha256: sha256(data), seqs, ...messageRefs(visible) }, selection }
}
