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
/** Longest string that is read at all. A longer one is left out whole. */
const MAX_TEXT_CHARS = 1 << 23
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
  /\b(?:npm_|pypi-|ya29\.)[A-Za-z0-9_-]{16,}/g,
  /\bSG\.[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{12,}/g,
  /\bA(?:KIA|SIA)[A-Z0-9]{16}\b/g,
  /\bAIza[A-Za-z0-9_-]{30,}/g,
  /(?<![\w-])eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]*)?/g,
  /\b(?:Bearer|Basic)[ \t]{1,8}(?=[A-Za-z+/_.-]{0,64}[0-9=])[A-Za-z0-9+/_.=-]{8,}/gi,
  /(?<=:\/\/)[^\s/@:]{0,256}:[^\s/@]{1,512}(?=@)/g,
  /(?<=(?:^|\s)(?:-u|--user)[ =])[^\s:]{1,256}:\S+/g,
]
/** Names whose value is a secret. `secretary` is a role, and `tokens` counts. */
const SECRET = /api_?key|access_?key|account_?key|(?:^|_)sig$|secrets?(?![a-z])|passw(?:or)?d|passphrase|(?:^|_)(?:pass|pwd|pat)$|credential|authorization|private_?key|cookie|(?:^|_)token$|(?:auth|access|refresh|bearer)_?token/i
/** Their value runs to the end of the line. */
const HEADER = /authorization|cookie/i
const REASONING = /^(?:reasoning|reasoning_?(?:content|text|details|summary)|thinking|chain_?of_?thought|private_?reasoning|scratchpad|replay_?state)$/i
/** Content blocks and stream chunks of the model's reasoning. */
const REASONING_TYPE = /^(?:reasoning|thinking|redacted[_-]thinking)(?:-|$)/i
/** The member that marks a serialized block: JSON at any depth of quoting, or a printed Python or JavaScript object. */
const BLOCK_TYPE = /(?<![\w-])type\\{0,15}["']?[ \t]{0,16}:(?:\s|\\{1,15}[nrt]){0,256}(\\{0,15})(["'])(?:reasoning|thinking|redacted[_-]thinking)(?:-[\w-]{0,64})?\\{0,15}["'](?:\s|\\{1,15}[nrt])*(?=[,}]|$)/gi
const NAME = /(?<![\w-])[\w-]{3,64}(?![\w-])/g
const ASSIGN = /\\{0,8}["']?\]?[ \t]{0,16}(?:=>|[=:])\s{0,256}/y
/** An opening quote, also behind a Python prefix. */
const OPENING = /(?:[bru]{1,2}(?=\\{0,15}["']))?(\\{0,15})(["'`])/iy
/** Printers break a long string into pieces: `'…' +` in JavaScript, one literal below the other in Python. */
const JOINED = /(?:[ \t]{0,16}\+(?:\s|\\{1,15}[nrt]){0,256}|[ \t]{0,16}(?:\r?\n|\\{1,15}n)(?:\s|\\{1,15}[nrt]){0,256})(?=(?:[bru]{1,2})?\\{0,15}["'`])/iy
const CONTAINER = /[[{]/y
const LITERAL = /(?:null|true|false|-?\d[\d.eE+-]{0,32})(?=(?:[ \t]|\\{1,15}[nrt])*(?:[,}\]]|\r?$))/my
const BLOCK = /[|>][+-]?[ \t]*\r?\n(?:[ \t]+[^\n]*(?:\n|$))+/y
const LINE = /(?:[^\r\n"']|"[^"\r\n]*"(?=;))+/y
const WORD = /[^\s"',;&|}]+/y
const REST = /[^\r\n]+/y
const REMOVED = /<(?:reasoning|credential)>/y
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

/**
 * Serialized text can hold serialized text. A quote belongs to a nesting level when the run of backslashes before it fits
 * that level: 0, 1, 3, 7 … A longer run is content, a shorter one ends the text that holds the level. JSON has only
 * double quotes. A printed Python or JavaScript object (`single`) has every kind.
 */
function quoteAt(text: string, at: number, level: number, single: boolean): 'quote' | 'outer' | null {
  if (text[at] !== '"' && !(single && (text[at] === "'" || text[at] === '`'))) return null
  let run = 0
  while (at > run && text[at - run - 1] === '\\') run++
  return run < level && !single ? 'outer' : run % (2 * level + 2) === level ? 'quote' : null
}

/** Where the string ends whose opening quote is before `from`. Cut-off text ends there too. */
function stringEnd(text: string, from: number, level: number, quote: string): number {
  for (let at = from; at < text.length; at++) {
    if (text[at] !== quote) { if (quote === "'" && text[at] === '\n') return at; continue }
    const kind = quoteAt(text, at, level, quote !== '"')
    if (kind === 'quote') return at + 1
    if (kind === 'outer') return at
  }
  return text.length
}

/** Where the string value ends that begins at `from`, with all its pieces. Null if no string begins there. */
function valueEnd(text: string, from: number): number | null {
  let end: number | null = null
  let level: number | null = null
  for (let at = from; ;) {
    OPENING.lastIndex = at
    const opening = OPENING.exec(text)
    if (!opening || (level !== null && opening[1]!.length !== level)) return end
    level = opening[1]!.length
    const piece = stringEnd(text, OPENING.lastIndex, level, opening[2]!)
    // The quoted name of the next member is no piece of this value.
    if (end !== null && /^[ \t]{0,16}(?:=>|:)/.test(text.slice(piece, piece + 20))) return end
    end = piece
    JOINED.lastIndex = end
    if (!JOINED.test(text)) return end
    at = JOINED.lastIndex
  }
}

/** Where the object or list ends in which `from` lies. */
function containerEnd(text: string, from: number, level: number, single: boolean): number {
  let quote = ''
  for (let at = from, depth = 0; at < text.length; at++) {
    const char = text[at]!
    const kind = quoteAt(text, at, level, single)
    if (kind === 'outer') return at
    if (kind === 'quote' && (quote === '' || quote === char)) quote = quote ? '' : char
    if (quote) continue
    if (char === '{' || char === '[') depth++
    else if ((char === '}' || char === ']') && depth-- === 0) return at + 1
  }
  return text.length
}

/** Where that object begins, searched back to `floor`. If its beginning is cut off, its line goes. */
function containerStart(text: string, from: number, floor: number, level: number, single: boolean): number {
  let quote = ''
  let line: number | null = null
  for (let at = from, depth = 0; at >= floor; at--) {
    const char = text[at]!
    const kind = quoteAt(text, at, level, single)
    if (kind === 'outer') return line ?? at + 1
    if (kind === 'quote' && (quote === '' || quote === char)) quote = quote ? '' : char
    if (char === '\n') line ??= at + 1
    if (quote) continue
    if (char === '}' || char === ']') depth++
    else if ((char === '{' || char === '[') && depth-- === 0) return at
  }
  return line ?? floor
}

/** Remove what a model wrote between `<think>` tags. */
function scrubTags(text: string, notes: Notes): string {
  let out = ''
  let copied = 0
  for (let open = text.indexOf('<think>'); open >= 0; open = text.indexOf('<think>', copied)) {
    const close = text.indexOf('</think>', open)
    if (close < 0) break
    out += text.slice(copied, open) + '<reasoning>'
    note(notes, 'reasoning')
    copied = close + 8
  }
  return out + text.slice(copied)
}

/** Remove every serialized object whose `type` marks model reasoning. */
function scrubBlocks(text: string, notes: Notes): string {
  let out = ''
  let copied = 0
  BLOCK_TYPE.lastIndex = 0
  for (let match = BLOCK_TYPE.exec(text); match; match = BLOCK_TYPE.exec(text)) {
    const level = match[1]!.length
    const single = match[2] === "'"
    // The key's own opening quote is not the end of an earlier string.
    const before = /["']/.test(text[match.index - 1] ?? '') ? match.index - 2 : match.index - 1
    out += text.slice(copied, containerStart(text, before, copied, level, single)) + '<reasoning>'
    note(notes, 'reasoning')
    copied = BLOCK_TYPE.lastIndex = containerEnd(text, BLOCK_TYPE.lastIndex, level, single)
  }
  return out + text.slice(copied)
}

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
      if (eat(REMOVED, assigned) !== null) continue
      from = assigned
      // In prose `reasoning:` introduces a visible answer. Only a serialized member is the model's own.
      const sign = text.slice(start, assigned)
      const key = /^(\\*)(["'])/.exec(sign)
      const member = key !== null || name.includes('_') || sign.includes('=') || /[{(,]\s*$/.test(text.slice(Math.max(0, match.index - 256), match.index))
      const value = valueEnd(text, assigned)
        ?? (member && eat(CONTAINER, assigned) !== null ? containerEnd(text, assigned + 1, key?.[1]!.length ?? 0, key?.[2] !== '"') : null)
      if (thought) end = !member || eat(LITERAL, assigned) !== null ? null : value ?? (key ? eat(REST, assigned) : null)
      else end = value ?? eat(BLOCK, assigned) ?? (HEADER.test(name) ? eat(LINE, assigned) : eat(WORD, assigned))
    } else if (!thought) end = match[0].startsWith('-') ? eat(FLAG_VALUE, start) : eat(LONE, start)
    if (end === null || end <= from) continue
    out += text.slice(copied, from) + (assigned === null ? ' ' : '') + (thought ? '<reasoning>' : '<credential>')
    note(notes, thought ? 'reasoning' : 'credential')
    copied = NAME.lastIndex = end
  }
  return out + text.slice(copied)
}

const MAX_ENCODED = 6

/**
 * Clean what a JSON string holds as the text it stands for, whatever its own quoting is. Only a complete string on one
 * line that holds escapes can hold other printed text.
 */
function scrubEncoded(text: string, notes: Notes, depth = 0): string {
  if (depth === MAX_ENCODED || !text.includes('\\')) return text
  let out = ''
  let copied = 0
  for (let from = text.indexOf('"'); from >= 0; from = text.indexOf('"', from)) {
    let end = from + 1
    let escaped = false
    if (text[from - 1] !== '\\') {
      for (; end < text.length && text[end] !== '"' && text[end] !== '\n'; end++) if (text[end] === '\\') { escaped = true; end++ }
      end++
    }
    if (escaped) {
      const clean = cleanLiteral(text.slice(from, end), notes, depth)
      if (clean !== null) {
        out += text.slice(copied, from) + clean
        copied = end
      }
    }
    // A stray quote can put the pairs out of step, so an end that closed nothing may open the next string.
    from = copied === end ? end : Math.max(from + 1, end - 1)
  }
  return out + text.slice(copied)
}
function cleanLiteral(literal: string, notes: Notes, depth: number): string | null {
  let inner: string
  try { inner = JSON.parse(literal) as string } catch { return null }
  const clean = scrubAssigned(scrubBlocks(scrubEncoded(inner, notes, depth + 1), notes), notes)
  return clean === inner ? null : JSON.stringify(clean)
}

/** One string without credentials, serialized reasoning, machine paths and mail addresses, at most `LOCAL_TEXT_CHARS` long. */
export function scrubText(text: string, notes: Notes, options: ScrubOptions = {}): string {
  let out = text
  if (options.redact) {
    const redacted = options.redact(out)
    if (redacted !== out) note(notes, 'host')
    out = redacted
  }
  if (out.length > MAX_TEXT_CHARS) { note(notes, 'size'); return '<omitted>' }
  // Before the cut, because the mark of a block can come after its text.
  out = scrubBlocks(scrubEncoded(scrubTags(out, notes), notes), notes)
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
      if (full()) break
      chars += key.length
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
    nodes++
    if (typeof item === 'string') {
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
  reasoning_effort source sha256 request_sha256 omits cut receipt finish parent preset origin message direction attribution stop_reason cancelled_by phase compaction child mode run tool
  error retry_id task blocked_by inserted approval cause provider model requested_provider requested_model quantity unit axis key node_id project_hash branch
  observer numerical review_packets review_omits delivery external_information physical_cores capacity inputs assignment schema roster execution reviews secretary launched designs design
  ids digests seqs shadowed_seqs action design_sha256`)
/** Objects of the contract whose own members follow the same list. */
const NESTED = words('coverage max_calls candidate measurements assignment requested effective attribution')
/** Other member names of the known records, whose values are numbers, flags or content. */
const KNOWN = words(`text input output label name subject description file finding rules explanations verified reconciled started_us user_us system_us wall_us ended_us provider_us
  step turn requested effective waited_us late fatal hard pending authority_ended waiting returned value field wavelength_nm before_start opens_turn replaces_history
  first_token_us interrupted input_tokens output_tokens cache_read_tokens tool_calls withheld_blocks nested delivered is_error denied retry max_retries delay_us http_status removed
  cancelled reorganize fresh charged_us replaced_events replaced_tokens failed producer_reported revision messages context_window estimated_tokens`)
/** A model or provider route (`org/model:tag`), and a gated operation (`tool:bash`, `node portfolio close`). */
const readable = (key: string, value: string): boolean => TOKEN.test(value) || UTC.test(value)
  || (/^(?:requested_)?(?:model|provider)$/.test(key) && /^\w[\w.:/@+-]{0,127}$/.test(value))
  || (key === 'operation' && value.length <= 64 && /^(?:node portfolio )?[a-z][\w:-]*$/.test(value))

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
