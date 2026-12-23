/**
 * What may enter a record. Both tiers lose credentials, model reasoning, machine paths and mail addresses. The shared
 * tier also loses every other content: a digest and a length stand in for it. Which field may stay readable there is a
 * list of names, never a guess from how a value looks.
 *
 * Patterns catch known shapes only. A host that knows more about its private material passes `redact`. Every pattern
 * here is linear in the text, because the host waits for the observer.
 */
import { createHash } from 'node:crypto'
import { TOKEN, canonical, isObject } from './contract.ts'

/** Longest public signal text the Kit's ledger takes. */
export const PUBLIC_TEXT_CHARS = 16_384
/** Longest single string in the local tier. */
export const LOCAL_TEXT_CHARS = 65_536
const MAX_DEPTH = 32
/** Strings, objects and lists copied from one event, items of one list, and characters of all its strings. */
const MAX_NODES = 20_000
const MAX_CHARS = 1 << 20

const CREDENTIALS: readonly RegExp[] = [
  /-----BEGIN [A-Z ]{0,40}PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END [A-Z ]{0,40}PRIVATE KEY(?: BLOCK)?-----|$)/g,
  /\bsk-[A-Za-z0-9_-]{12,}/g,
  /\b[rsp]k_(?:live|test)_[A-Za-z0-9]{8,}/g,
  /\b(?:ghp|gho|ghu|ghs|ghr|glpat|xox[abprs]|hf|oat)[_-][A-Za-z0-9_-]{12,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{12,}/g,
  /\bA(?:KIA|SIA)[A-Z0-9]{16}\b/g,
  /\bAIza[A-Za-z0-9_-]{30,}/g,
  /(?<![\w-])eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]*)?/g,
  /\b(?:Bearer|Basic)[ \t]{1,8}(?=[A-Za-z+/_.-]{0,64}[0-9=])[A-Za-z0-9+/_.=-]{8,}/gi,
  /(?<=:\/\/)[^\s/@:]{0,256}:[^\s/@]{1,512}(?=@)/g,
  /(?<=(?:^|\s)(?:-u|--user)[ =])[^\s:]{1,256}:\S+/g,
]
/** Names whose value is a secret. `secretary` is a role, and `tokens` counts. */
const SECRET = /api_?key|access_?key|secrets?(?![a-z])|passw(?:or)?d|passphrase|(?:^|_)(?:pass|pwd|pat)$|credential|authorization|private_?key|cookie|(?:^|_)token$|(?:auth|access|refresh|bearer)_?token/i
/** Their value runs to the end of the line. */
const HEADER = /authorization|cookie/i
const REASONING = /^(?:reasoning|reasoning_?(?:content|text|details|summary)|thinking|chain_?of_?thought|private_?reasoning|scratchpad|replay_?state)$/i
/** Content blocks and stream chunks of the model's reasoning. */
const REASONING_TYPE = /^(?:reasoning|thinking|redacted[_-]thinking)(?:-|$)/i
const NAME = /(?<![\w-])[\w-]{3,64}(?![\w-])/g
const ASSIGN = /\\{0,8}["']?[ \t]{0,16}[=:]\s{0,16}/y
const QUOTED = /\\{1,8}"[\s\S]*?(?:\\{1,8}"|$)|"(?:[^"\\]|\\[\s\S])*(?:"|$)|'[^'\n]*(?:'|$)/y
const BLOCK = /[|>][+-]?[ \t]*\r?\n(?:[ \t]+[^\n]*(?:\n|$))+/y
const LINE = /(?:[^\r\n"']|"[^"\r\n]*"(?=;))+/y
const WORD = /[^\s"',;&|}]+/y
const REST = /[^\r\n]+/y
const LONE = /[ \t]{1,8}["']?(?=[A-Za-z+/_.=-]{0,64}[0-9])[A-Za-z0-9+/_.=-]{16,}/y
const FLAG_VALUE = /[ \t]{1,8}(?!-)(?:"[^"\n]*"|'[^'\n]*'|[^\s"']+)/y

const EMAIL = /(?<![\w.%+-])[\w.%+-]{1,64}@(?:[A-Za-z0-9-]{1,63}\.){1,8}[A-Za-z]{2,24}\b/g
const SEGMENT = String.raw`[\p{L}\p{N}_.@+~%=#,-]`
/** `file:` URLs, drive and UNC paths (their folders may hold spaces), home folders, then any other absolute path. */
const PATHS: readonly RegExp[] = [
  /file:\/\/[^\s"'`<>|)\]]+/g,
  /(?<![A-Za-z0-9])[A-Za-z]:[\\/]{1,4}(?![\\/])(?:[^\\/:*?"'`<>|\r\n]{1,64}[\\/]{1,4})*[^\s"'`<>|)\]\\/]*/g,
  /(?<![\\\w])\\{2,8}[\w.$-]{1,64}\\{1,4}(?:[^\\/:*?"'`<>|\r\n]{1,64}\\{1,4})*[^\s"'`<>|)\]\\]*/g,
  new RegExp(String.raw`(?:\/(?:home|Users)|(?<![\w~])~)(?:\/${SEGMENT}+)+\/?`, 'gu'),
  new RegExp(String.raw`(?<![\p{L}\p{N}_/.\\~:-])\/(?=\/${SEGMENT}+\/)(?:\/${SEGMENT}+)+\/?`, 'gu'),
  new RegExp(String.raw`(?<![\p{L}\p{N}_/.\\~-])(?=\/${SEGMENT}+\/)(?:\/${SEGMENT}+)+\/?`, 'gu'),
]

export type Notes = Record<string, number>
const note = (notes: Notes, reason: string, count = 1): void => { notes[reason] = (notes[reason] ?? 0) + count }

export interface ScrubOptions {
  /** Workspace root, shown as `<workspace>` in local text. */
  readonly workspace?: string
  /** Host-supplied redaction for material only the host can recognise. Runs first. */
  readonly redact?: (text: string) => string
}

const snake = (key: string): string => key.replace(/([a-z0-9])([A-Z])/g, '$1_$2').replaceAll('-', '_')

/** Remove the value of every `name=value`, `"name": "value"`, `Name: value` and `--name value` with a secret name. */
function scrubAssigned(text: string, notes: Notes): string {
  let out = ''
  let copied = 0
  const eat = (pattern: RegExp, at: number): number | null => {
    pattern.lastIndex = at
    return pattern.test(text) ? pattern.lastIndex : null
  }
  NAME.lastIndex = 0
  for (let match = NAME.exec(text); match; match = NAME.exec(text)) {
    const name = snake(match[0].replace(/^-+/, ''))
    const thought = REASONING.test(name)
    if (!thought && !SECRET.test(name)) continue
    const start = NAME.lastIndex
    const assigned = eat(ASSIGN, start)
    let end: number | null = null
    let from = start
    if (assigned !== null) {
      from = assigned
      const quoted = eat(QUOTED, assigned)
      // In prose `reasoning:` introduces a visible answer. Only a serialized member is the model's own.
      if (thought) end = /["']/.test(text.slice(start, assigned)) ? quoted ?? eat(REST, assigned) : null
      else end = quoted ?? eat(BLOCK, assigned) ?? (HEADER.test(name) ? eat(LINE, assigned) : eat(WORD, assigned))
    } else if (!thought) end = match[0].startsWith('-') ? eat(FLAG_VALUE, start) : eat(LONE, start)
    if (end === null || end <= from) continue
    out += text.slice(copied, from) + (assigned === null ? ' ' : '') + (thought ? '<reasoning>' : '<credential>')
    note(notes, thought ? 'reasoning' : 'credential')
    copied = NAME.lastIndex = end
  }
  return out + text.slice(copied)
}

/** One string without credentials, serialized reasoning, machine paths and mail addresses, at most `LOCAL_TEXT_CHARS` long. */
export function scrubText(text: string, notes: Notes, options: ScrubOptions = {}): string {
  let out = text
  if (options.redact) {
    const redacted = options.redact(out)
    if (redacted !== out) note(notes, 'host')
    out = redacted
  }
  if (out.length > LOCAL_TEXT_CHARS) {
    note(notes, 'truncated')
    // A secret cut in half has no known shape any more, so the last unbroken run goes too.
    out = out.slice(0, LOCAL_TEXT_CHARS)
    let open = out.length
    while (open > LOCAL_TEXT_CHARS - 4096 && /\S/.test(out[open - 1]!)) open--
    out = out.slice(0, open)
  }
  for (const pattern of CREDENTIALS) out = out.replace(pattern, () => { note(notes, 'credential'); return '<credential>' })
  out = scrubAssigned(out, notes)
  if (options.workspace && options.workspace.length > 1) out = out.replaceAll(options.workspace, '<workspace>')
  for (const pattern of PATHS) out = out.replace(pattern, () => { note(notes, 'path'); return '<path>' })
  return out.replace(EMAIL, () => { note(notes, 'address'); return '<address>' })
}

/** Copy a JSON value for the local tier. Reasoning and credential members disappear, long strings are cut. */
export function scrub(value: unknown, notes: Notes, options: ScrubOptions = {}): unknown {
  const above = new Set<object>()
  let nodes = 0
  let chars = 0
  const full = (): boolean => { if (nodes <= MAX_NODES && chars <= MAX_CHARS) return false; note(notes, 'size'); return true }
  const secret = (name: string, item: unknown): boolean => SECRET.test(name) && typeof item !== 'boolean' && item !== null && item !== undefined
    && !(typeof item === 'number' && /token/i.test(name))
  const members = (source: object): Record<string, unknown> => {
    const out: Record<string, unknown> = {}
    const entries = Object.entries(source)
    // A header or variable list names the secret in one member and holds it in another.
    const named = entries.some(([key, item]) => /^(?:name|key|header)$/i.test(key) && typeof item === 'string' && SECRET.test(snake(item)))
    for (const [key, item] of entries) {
      const name = snake(key)
      if (REASONING.test(name) && typeof item !== 'number' && item !== null) { note(notes, 'reasoning'); continue }
      if (secret(name, item) || (named && /^value$/i.test(key))) { note(notes, 'credential'); continue }
      if (key === '__proto__') continue
      const copy = visit(item)
      if (copy === undefined) continue
      let shown = scrubText(key, notes, options)
      if (Object.hasOwn(out, shown)) shown += `~${nodes}`
      out[shown] = copy
    }
    return out
  }
  const items = (source: readonly unknown[]): unknown[] => (source.length > MAX_NODES ? (note(notes, 'size'), source.slice(0, MAX_NODES)) : source).map((item, index) => {
    const flag = source[index - 1]
    if (typeof item === 'string' && typeof flag === 'string' && /^--?[\w-]{3,64}$/.test(flag) && SECRET.test(snake(flag.replace(/^-+/, '')))) {
      note(notes, 'credential')
      return '<credential>'
    }
    return visit(item) ?? null
  })
  const visit = (item: unknown): unknown => {
    if (typeof item === 'string') {
      nodes++
      chars += Math.min(item.length, LOCAL_TEXT_CHARS)
      return full() ? null : scrubText(item, notes, options)
    }
    if (typeof item === 'number') {
      if (Number.isFinite(item)) return item
      note(notes, 'number')
      return null
    }
    if (item === null || typeof item === 'boolean') return item
    if (typeof item !== 'object') return undefined
    if (above.size >= MAX_DEPTH || above.has(item)) { note(notes, 'depth'); return null }
    nodes++
    if (full()) return null
    if ('type' in item && typeof item.type === 'string' && REASONING_TYPE.test(item.type)) { note(notes, 'reasoning'); return null }
    above.add(item)
    const copy = Array.isArray(item) ? items(item) : members(item)
    above.delete(item)
    return copy
  }
  return visit(value)
}

export const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex')

/** Identity of a scrubbed text without the text itself. */
export function textRef(text: string): { sha256: string; bytes: number } {
  return { sha256: sha256(text), bytes: Buffer.byteLength(text, 'utf8') }
}

const PUBLIC_SIGNALS: ReadonlySet<unknown> = new Set(['request', 'reply', 'final', 'automatic-continuation'])
const UTC = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/
const words = (text: string): ReadonlySet<string> => new Set(text.trim().split(/\s+/))
/** Fields of the known records that hold an identifier, a code or a digest. All other text is content. */
const OPEN = words(`run_id job attempt execution input_sha256 result_sha256 delivery_sha256 status kind logical_id transmission recipient sender request_id
  call task_id post previous instance review stage verdict rank decision revises operation allowed code target utc clock arm owner posts model_ref reason purpose outcome
  reasoning_effort source sha256 cut receipt finish parent preset origin message direction attribution stop_reason cancelled_by phase compaction child mode run tool
  error retry_id task blocked_by inserted approval cause provider model requested_provider requested_model quantity unit axis key node_id project_hash branch
  observer numerical review_packets physical_cores capacity inputs`)
/** Objects of the contract whose own members follow the same list. */
const NESTED = words('coverage max_calls candidate measurements')
/** Other member names of the known records, whose values are numbers, flags or content. */
const KNOWN = words(`text input output label name subject description file finding rules explanations verified reconciled started_us user_us system_us wall_us ended_us provider_us
  step turn requested effective waited_us late fatal hard pending authority_ended waiting returned value field wavelength_nm before_start opens_turn replaces_history
  first_token_us interrupted input_tokens output_tokens cache_read_tokens tool_calls withheld_blocks nested is_error denied retry max_retries delay_us http_status removed
  cancelled replaced_events replaced_tokens failed producer_reported revision`)
/** A model or provider route (`org/model:tag`), and a gated operation (`node portfolio close`). */
const readable = (key: string, value: string): boolean => TOKEN.test(value) || UTC.test(value)
  || (/^(?:requested_)?(?:model|provider)$/.test(key) && /^\w[\w.:/@+-]{0,127}$/.test(value))
  || (key === 'operation' && value.length <= 64 && /^[a-z][\w:-]*(?: [a-z][\w-]*){0,3}$/.test(value))

/** The shared projection of scrubbed arguments. */
export function shared(action: string, args: Readonly<Record<string, unknown>>, notes: Notes = {}): Record<string, unknown> {
  const signal = action === 'signal' && PUBLIC_SIGNALS.has(args.kind)
  const content = (value: unknown): unknown => (value === null || typeof value === 'boolean' || typeof value === 'number' ? value
    : textRef(typeof value === 'string' ? value : canonical(value)))
  const field = (key: string, value: unknown): unknown => {
    if (NESTED.has(key)) {
      if (Array.isArray(value)) return value.map(item => (isObject(item) ? members(item) : content(item)))
      if (isObject(value)) return members(value)
    }
    if (!OPEN.has(key)) return content(value)
    const one = (item: unknown): unknown => (typeof item === 'string' && readable(key, item) ? item : content(item))
    return Array.isArray(value) ? value.map(one) : one(value)
  }
  const members = (source: Readonly<Record<string, unknown>>): Record<string, unknown> => Object.fromEntries(Object.entries(source)
    .map(([key, value]) => [OPEN.has(key) || NESTED.has(key) || KNOWN.has(key) ? key : `key-${sha256(key).slice(0, 16)}`, field(key, value)]))
  const { text, ...rest } = args
  const out = members(action === 'signal' ? rest : args)
  if (!signal || text === undefined) return out
  const cut = typeof text === 'string' && text.length > PUBLIC_TEXT_CHARS
  if (cut) note(notes, 'truncated')
  return { ...out, text: cut ? text.slice(0, PUBLIC_TEXT_CHARS) : text }
}
