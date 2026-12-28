/**
 * The parent side of the Viewer `postMessage` bridge, protocol v1
 * (os-optics-kit#143, `assets/embed-bridge.js`). Every message carries
 * `type` and `v: 1`.
 *
 *   workbench -> Viewer  os-optics.auth.challenge {nonce, instance_id}
 *   Viewer -> workbench  os-optics.auth.proof     {nonce, instance_id, proof}
 *   Viewer -> workbench  os-optics.ready          {instance_id, page}        after the proof
 *   workbench -> Viewer  os-optics.select         {node_id?, branch?, context?, session?, lineage?, design?, scope?, user_choice?}
 *   workbench -> Viewer  os-optics.insets         {top, right, bottom, left}
 *   workbench -> Viewer  os-optics.theme          {theme: 'light' | 'dark'}
 *   workbench -> Viewer  os-optics.locale         {locale: 'en' | 'zh-CN'}   (os-optics-kit#163)
 *   workbench -> Viewer  os-optics.layout         {layout: 'workspace' | 'presentation'}   (only to a Viewer whose
 *                                                 `ready` listed the `layout` capability; see viewer-layout.ts)
 *   Viewer -> workbench  os-optics.selection      {instance_id, page, node_id?, case?, attempt?, stream?, auto?,
 *                                                 scope?}
 *
 * Inbound messages are accepted only from the framed window at the exact
 * endpoint origin; an opaque `"null"` origin never is. Which of them may act
 * (only after a verified proof) is the pool's decision.
 *
 * A Viewer whose `ready` lists
 * `capabilities: ["context"]` also gets `os-optics.context` and echoes its
 * `context_id` in every selection.
 *
 * Proposed extension (not yet in the Kit): a Viewer whose `ready` lists
 * `capabilities: ["examples"]` accepts `os-optics.example.show {case?}` and shows
 * one of its bundled, catalog-free example designs without any model call and
 * without writing to the workspace (no `case`: the Viewer's own default example).
 *
 * Layout (contract C4): a Viewer whose `ready` lists `capabilities: ["layout"]` accepts `os-optics.layout` after the
 * proof and may echo its active layout as `ready.layout`; an unknown echo is ignored, never refused.
 *
 * Example identity (contract C9): with `examples`, `ready.example` `{name, title, title_zh}` names the example
 * `os-optics.example.show` without a case opens, so the Start view describes exactly that one. A malformed one is
 * ignored, never refused.
 *
 * Conversation scope (prd17 C2): a Viewer whose `ready` lists `capabilities: ["scope"]` (the Kit Live page) shows
 * the design of the conversation `os-optics.select` names: `session` (the focused Session's id) and `lineage` (at
 * most LINEAGE_MAX Sessions it was rewound from or continues after an import, nearest first). Its own cases are the runs that recorded one of
 * those ids; while it has none it shows a waiting card, never another conversation's result as its own. Its
 * selection echoes `scope`: 'off' | 'waiting' | 'own' | 'reference'. A Viewer without the capability ignores both
 * fields and shows every design of the workspace (the workbench says so).
 *
 * Design scope (round 8): a Viewer whose `ready` lists `capabilities: ["design-scope"]` also takes `design` (the
 * conversation's bound design id, or null when it has none) and `scope` (`design` | `conversation` | `workspace`) in
 * `os-optics.select`, and scopes its stage, design tree, details and links to them; `workspace` is read-only browsing
 * of every design, and its selection then echoes `scope: 'workspace'`. A Viewer without the capability gets neither
 * key (its select is exactly what it was). With `scope-choice`, a header click sends `user_choice: true` to
 * replace the page's own choice even if the requested scope did not change.
 *
 * Host-mediated save (contract C8): a Viewer framed without downloads (the Desktop sandbox) hands a file the user
 * saves to the workbench instead: `os-optics.download {filename, mime, data}` (base64), from the Live page that
 * announced `capabilities: ["download"]`. It is the one inbound message allowed above VIEWER_MESSAGE_MAX_BYTES (up to
 * DOWNLOAD_MAX_BYTES decoded); the name, type and size are checked here, the sender (authenticated, visible, with the
 * capability) by the pool, and the workbench page saves it.
 *
 * Recomputing (os-optics-kit#250): a workbench that runs recomputations lists `actions: ["recompute"]` in its
 * challenge. The Live page that announced `capabilities: ["recompute"]` then sends, on the user's press only,
 * `os-optics.recompute {request_id, attempt, case, argv, command, run_dir}`, which may exceed VIEWER_MESSAGE_MAX_BYTES
 * (its fields are checked one by one, within the Kit bridge's own bounds); the workbench answers
 * `os-optics.recompute.status {request_id, state, reason?, message?}`. Every field is the framed page's word: the
 * shape is checked here, the sender by the pool, the arguments again by the plugin Host before anything runs
 * (`../recompute-contract.ts`).
 */
import { BRIDGE_VERSION } from './viewer-auth.ts'
import { validInstanceId } from './viewer-endpoint.ts'
import { isViewerLayout, type ViewerLayout, type ViewerLayoutMessage } from './viewer-layout.ts'
import {
  REASON, RECOMPUTE_ARG_MAX, RECOMPUTE_ARGV_MAX, RECOMPUTE_COMMAND_MAX, RECOMPUTE_TEXT_MAX, REQUEST_ID, statusMessage,
  type RecomputeRequest, type RecomputeState,
} from '../recompute-contract.ts'

/** What a selection says besides its node id (Kit live and audit pages). */
export interface SelectionDetail {
  readonly page?: string
  readonly case?: string
  readonly attempt?: string
  readonly stream?: string
  readonly auto?: boolean
  /** Live page with the `scope` capability: whose design it shows (SCOPE_STATES). */
  readonly scope?: ScopeState
}

/** The `scope` capability (C2): the Live page shows the design of the conversation `os-optics.select` names. */
export const SCOPE_CAPABILITY = 'scope'
/** The `design-scope` capability (round 8): the Viewer takes `design` and `scope` in `os-optics.select`. */
export const DESIGN_SCOPE_CAPABILITY = 'design-scope'
export const SCOPE_CHOICE_CAPABILITY = 'scope-choice'
/** What a design-scoped Viewer shows: the bound design, this conversation's runs, or every design (read-only). */
export const VIEWER_SCOPES = ['design', 'conversation', 'workspace'] as const
export type ViewerScope = typeof VIEWER_SCOPES[number]
/** A design id (the Kit tree's branch grammar, `design-binding-contract.ts` DESIGN_ID_PATTERN). */
const DESIGN_ID = /^[a-z0-9][a-z0-9._-]{0,62}$/
/** At most this many rewound-from Sessions go in `lineage`. */
export const LINEAGE_MAX = 8
/** The scope states a Live page echoes (`workspace`: a design-scoped Viewer browsing every design, read-only). */
export const SCOPE_STATES = ['off', 'waiting', 'own', 'reference', 'workspace'] as const
export type ScopeState = typeof SCOPE_STATES[number]

/** The example a Viewer opens when asked for its default one (C9). */
export interface ViewerExample {
  readonly name: string
  readonly title: string
  readonly titleZh: string
}

/** A file the Viewer hands over to be saved by the workbench (C8), checked. */
export interface ViewerDownload {
  readonly filename: string
  readonly mime: DownloadMime
  /** Base64 of the file's bytes (at most DOWNLOAD_MAX_BYTES once decoded). */
  readonly data: string
}

/** Files the workbench saves for a Viewer: extension and the one type each may be sent as. */
export const DOWNLOAD_TYPES = {
  png: 'image/png',
  csv: 'text/csv',
  json: 'application/json',
  txt: 'text/plain',
  zip: 'application/zip',
} as const
export type DownloadMime = typeof DOWNLOAD_TYPES[keyof typeof DOWNLOAD_TYPES]
/** The types a Viewer sends only to a workbench whose challenge names them (`downloads`): the figure studio's layers as
 *  one ZIP. An earlier Viewer ignores the field. */
export const DOWNLOADS_ANNOUNCED = ['zip'] as const
/** Largest file (decoded bytes) a Viewer may hand over to be saved. */
export const DOWNLOAD_MAX_BYTES = 25 * 1024 * 1024
/** A file name the workbench saves under: plain characters, no folder part, not hidden, with an allowed extension. */
const DOWNLOAD_NAME = /^(?!\.)[A-Za-z0-9._ ()-]{1,120}$/
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/

/** Messages the Viewer may send to the workbench. */
export type ViewerInbound =
  | { readonly type: 'os-optics.auth.proof'; readonly nonce: string; readonly instanceId: string; readonly proof: string }
  | {
    readonly type: 'os-optics.ready'
    readonly instanceId: string
    readonly page: string | undefined
    /** `context` means the Viewer echoes `context_id` in every selection. */
    readonly capabilities: readonly string[]
    /** The layout the Viewer says it shows (C4 echo), when it says one this workbench knows. */
    readonly layout?: ViewerLayout
    /** The example its default `os-optics.example.show` opens (C9), when it names a well-formed one. */
    readonly example?: ViewerExample
  }
  | {
    readonly type: 'os-optics.download'
    /** Named when the bridge sends it (its `post` adds it); then it must be the verified instance. */
    readonly instanceId: string | undefined
    readonly file: ViewerDownload
  }
  | {
    readonly type: 'os-optics.recompute'
    /** Named when the bridge sends it (its `post` adds it); then it must be the verified instance. */
    readonly instanceId: string | undefined
    readonly request: RecomputeRequest
  }
  | {
    readonly type: 'os-optics.selection'
    readonly instanceId: string
    readonly nodeId: string | null
    readonly contextId: string | undefined
    readonly detail: SelectionDetail
  }

/** The workbench's answer to one `os-optics.recompute`. */
export interface ViewerRecomputeStatus {
  readonly type: 'os-optics.recompute.status'
  readonly v: 1
  readonly request_id: string
  readonly state: RecomputeState
  readonly reason?: string
  readonly message?: string
}

/**
 * Build an `os-optics.recompute.status`: a reason only when it is a code (`[A-Z][A-Z0-9_]{0,63}`), a message of at most
 * STATUS_MESSAGE_MAX characters.
 * @param requestId - the request's own id.
 * @param state - what became of it.
 * @param reason - why it was refused, if it was.
 * @param message - a short text the page shows under it.
 * @returns the message.
 */
export function recomputeStatus(requestId: string, state: RecomputeState, reason?: string, message?: string): ViewerRecomputeStatus {
  const text = statusMessage(message)
  return {
    type: 'os-optics.recompute.status', v: BRIDGE_VERSION, request_id: requestId, state,
    ...(typeof reason === 'string' && REASON.test(reason) ? { reason } : {}),
    ...(text === undefined ? {} : { message: text }),
  }
}

/** Messages the workbench sends to the Viewer. */
export type ViewerOutbound =
  | {
    readonly type: 'os-optics.auth.challenge'; readonly v: 1; readonly nonce: string; readonly instance_id: string
    readonly downloads?: readonly string[]; readonly actions?: readonly string[]
  }
  | ViewerRecomputeStatus
  | ViewerSelectMessage
  | { readonly type: 'os-optics.insets'; readonly v: 1; readonly left: number; readonly top: number; readonly right: number; readonly bottom: number }
  | { readonly type: 'os-optics.theme'; readonly v: 1; readonly theme: 'light' | 'dark' }
  | { readonly type: 'os-optics.locale'; readonly v: 1; readonly locale: ViewerLocale }
  | ViewerContextMessage
  | { readonly type: 'os-optics.example.show'; readonly v: 1; readonly case?: string }
  | ViewerLayoutMessage

/**
 * UI languages the Kit Viewer understands in `os-optics.locale`; it ignores
 * any other value and applies the host's without storing it.
 */
export type ViewerLocale = 'en' | 'zh-CN'

/**
 * Map the host's active locale id to the Viewer's: any Chinese variant
 * (`zh`, `zh-CN`, `zh-TW`, ...) is `zh-CN`, everything else `en`.
 * @param hostLocale - the host's active locale id, if known.
 * @returns the locale to send to the Viewer.
 */
export function viewerLocale(hostLocale: string | undefined): ViewerLocale {
  return typeof hostLocale === 'string' && hostLocale.trim().toLowerCase().startsWith('zh') ? 'zh-CN' : 'en'
}

/** `os-optics.select`: a node, and/or the focused Session's branch and working context. */
export interface ViewerSelectMessage {
  readonly type: 'os-optics.select'
  readonly v: 1
  readonly node_id?: string
  readonly branch?: string
  readonly context?: string
  /** The focused Session (C2 scope). */
  readonly session?: string
  /** Sessions it was rewound from, nearest first (C2 scope). */
  readonly lineage?: readonly string[]
  /** The conversation's bound design, null when it has none (`design-scope` Viewers only). */
  readonly design?: string | null
  /** What the Viewer shows (`design-scope` Viewers only). */
  readonly scope?: ViewerScope
  readonly user_choice?: true
}

/**
 * Fixture extension: focus context for a Viewer that announced the `context`
 * capability. Every field except `type`, `v`, `context_id` and `session_id` is
 * optional and omitted when the runtime does not expose it.
 */
export interface ViewerContextMessage {
  readonly type: 'os-optics.context'
  readonly v: 1
  /** Changes on every focus change; a Viewer echoes it in `os-optics.selection`. */
  readonly context_id: string
  readonly session_id: string
  readonly workspace_id?: string
  readonly workspace_path?: string
  readonly workspace_name?: string
  readonly working_directory?: string
  readonly branch?: string
}

/** Why an inbound message was dropped. */
export type ViewerRejection =
  | 'no-frame'
  | 'wrong-source'
  /** From the Viewer's window, but delivered to a window other than its frame boundary (the protocol posts to `parent`). */
  | 'wrong-receiver'
  | 'wrong-origin'
  /** An opaque `"null"` origin (a sandboxed or custom-scheme document): never authenticated. */
  | 'opaque-origin'
  | 'not-object'
  | 'too-large'
  | 'unknown-type'
  | 'bad-version'
  | 'bad-field'
  | 'not-focused'
  | 'not-ready'
  /** A `ready` or `selection` before the current document answered a challenge. */
  | 'unauthenticated'
  /** More messages than the pool holds (16) arrived while a proof of the same frame was being verified. */
  | 'verify-queue-full'
  /** A proof for no outstanding challenge of this frame (replayed, expired, unsolicited). */
  | 'unknown-challenge'
  /** A proof that does not verify with the descriptor's secret. */
  | 'bad-proof'
  | 'stale-context'
  | 'missing-context'
  | 'wrong-instance'
  /** A save from a Viewer that did not announce `download`, or one asked too soon after the last. */
  | 'download-refused'
  /** A recomputation from a Viewer that did not announce `recompute`, or to a workbench that does not run them. */
  | 'recompute-refused'

/** The minimal shape of a `MessageEvent` the guard reads. */
export interface ViewerMessageLike {
  readonly origin: string
  readonly source: unknown
  readonly data: unknown
}

/** Inbound messages larger than this (UTF-8 bytes of their JSON) are dropped. */
export const VIEWER_MESSAGE_MAX_BYTES = 4096

const utf8 = new TextEncoder()
const NODE_ID = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,255}$/
const CAPABILITY = /^[a-z][a-z0-9-]{0,31}$/
const MAX_CAPABILITIES = 16
/** Base64url of 32..256 bytes (the Kit's nonce bounds). */
const NONCE = /^[A-Za-z0-9_-]{43,342}$/
/** Base64url of a 32-byte HMAC tag. */
const PROOF = /^[A-Za-z0-9_-]{43}$/
/** Longest string member the Kit bridge sends or takes (embed-bridge.js `str`). */
export const BRIDGE_STRING_MAX = 300

/** Text of a C9 example: a case name, and titles within the bridge's string bound. */
const EXAMPLE_NAME = /^[a-z0-9][a-z0-9-]{0,63}$/

/**
 * `ready.example`, when well formed.
 * @param value - the field.
 * @returns the example, or undefined.
 */
export function parseExample(value: unknown): ViewerExample | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined
  const v = value as Record<string, unknown>
  const text = (x: unknown): string | undefined => (typeof x === 'string' && x.trim() !== '' && x.length <= BRIDGE_STRING_MAX ? x : undefined)
  const name = typeof v.name === 'string' && EXAMPLE_NAME.test(v.name) ? v.name : undefined
  const title = text(v.title)
  if (name === undefined || title === undefined) return undefined
  return { name, title, titleZh: text(v.title_zh) ?? title }
}

/**
 * The file of an `os-optics.download` message, checked: a plain file name with an allowed extension, the type that
 * extension is sent as, and base64 data of at most DOWNLOAD_MAX_BYTES.
 * @param record - the message.
 * @returns the file, or the reason it is refused.
 */
export function parseDownload(record: Record<string, unknown>): { ok: true; file: ViewerDownload } | { ok: false; reason: ViewerRejection } {
  const { filename, mime, data } = record
  if (typeof filename !== 'string' || !DOWNLOAD_NAME.test(filename)) return { ok: false, reason: 'bad-field' }
  const dot = filename.lastIndexOf('.')
  const ext = dot <= 0 ? '' : filename.slice(dot + 1).toLowerCase()
  if (!Object.hasOwn(DOWNLOAD_TYPES, ext)) return { ok: false, reason: 'bad-field' }
  if (mime !== DOWNLOAD_TYPES[ext as keyof typeof DOWNLOAD_TYPES]) return { ok: false, reason: 'bad-field' }
  if (typeof data !== 'string' || data.length === 0 || data.length % 4 !== 0) return { ok: false, reason: 'bad-field' }
  const padding = data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0
  if ((data.length / 4) * 3 - padding > DOWNLOAD_MAX_BYTES) return { ok: false, reason: 'too-large' }
  if (!BASE64.test(data)) return { ok: false, reason: 'bad-field' }
  return { ok: true, file: { filename, mime: mime as DownloadMime, data } }
}

/** Keys an `os-optics.recompute` may carry. */
const RECOMPUTE_KEYS = new Set(['type', 'v', 'instance_id', 'request_id', 'attempt', 'case', 'argv', 'command', 'run_dir'])
const ATTEMPT_NUMBER = /^[1-9][0-9]{0,8}$/

/**
 * The request of an `os-optics.recompute` message, checked field by field (it is the one message besides a download
 * that may be larger than VIEWER_MESSAGE_MAX_BYTES): its own id, the attempt `"<case>/<n>"` of its case, `argv` of at
 * most RECOMPUTE_ARGV_MAX strings of at most RECOMPUTE_ARG_MAX characters beginning `live`, `run`, and the one-line
 * command and run directory as text. What the arguments ask for is the plugin Host's to check.
 * @param record - the message.
 * @returns the request, or the reason it is refused.
 */
export function parseRecompute(record: Record<string, unknown>): { ok: true; request: RecomputeRequest } | { ok: false; reason: ViewerRejection } {
  const { request_id: requestId, attempt, case: caseKey, argv, command, run_dir: runDir } = record
  if (typeof requestId !== 'string' || !REQUEST_ID.test(requestId)) return { ok: false, reason: 'bad-field' }
  if (typeof caseKey !== 'string' || caseKey === '' || caseKey.length > RECOMPUTE_TEXT_MAX) return { ok: false, reason: 'bad-field' }
  if (typeof attempt !== 'string' || attempt.length > RECOMPUTE_TEXT_MAX + 10 || !attempt.startsWith(`${caseKey}/`)
    || !ATTEMPT_NUMBER.test(attempt.slice(caseKey.length + 1))) {
    return { ok: false, reason: 'bad-field' }
  }
  if (!Array.isArray(argv) || argv.length < 3 || argv.length > RECOMPUTE_ARGV_MAX || argv[0] !== 'live' || argv[1] !== 'run'
    || !argv.every(word => typeof word === 'string' && word.length <= RECOMPUTE_ARG_MAX)) {
    return { ok: false, reason: 'bad-field' }
  }
  if (typeof command !== 'string' || command.length > RECOMPUTE_COMMAND_MAX) return { ok: false, reason: 'bad-field' }
  if (typeof runDir !== 'string' || runDir === '' || runDir.length > RECOMPUTE_ARG_MAX) return { ok: false, reason: 'bad-field' }
  return { ok: true, request: { requestId, attempt, case: caseKey, argv: [...argv] as string[], command, runDir } }
}

/** Keys an `os-optics.download` may carry. */
const DOWNLOAD_KEYS = new Set(['type', 'v', 'instance_id', 'filename', 'mime', 'data'])

function optionalText(value: unknown): string | undefined | false {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string' || value.length > BRIDGE_STRING_MAX) return false
  return value
}

/**
 * Decide whether one window message comes from the framed Viewer and decode it.
 * @param event - the received message.
 * @param expected - the iframe's current window and the endpoint origin.
 * @returns the decoded message or the rejection reason.
 */
export function acceptViewerMessage(
  event: ViewerMessageLike,
  expected: { readonly window: unknown; readonly origin: string | undefined },
): { ok: true; message: ViewerInbound } | { ok: false; reason: ViewerRejection } {
  if (expected.window === null || expected.window === undefined || expected.origin === undefined) {
    return { ok: false, reason: 'no-frame' }
  }
  if (event.source !== expected.window) return { ok: false, reason: 'wrong-source' }
  if (event.origin === 'null') return { ok: false, reason: 'opaque-origin' }
  if (event.origin !== expected.origin) return { ok: false, reason: 'wrong-origin' }
  const data = event.data
  if (data === null || typeof data !== 'object' || Array.isArray(data)) return { ok: false, reason: 'not-object' }
  if ((data as Record<string, unknown>).type === 'os-optics.download') {
    // The one large message: its fields are checked one by one instead of serialising megabytes.
    const record = data as Record<string, unknown>
    if (Object.keys(record).some(k => !DOWNLOAD_KEYS.has(k))) return { ok: false, reason: 'bad-field' }
    if (record.v !== BRIDGE_VERSION) return { ok: false, reason: 'bad-version' }
    if (record.instance_id !== undefined && !validInstanceId(record.instance_id)) return { ok: false, reason: 'bad-field' }
    const file = parseDownload(record)
    if (!file.ok) return file
    return { ok: true, message: { type: 'os-optics.download', instanceId: record.instance_id as string | undefined, file: file.file } }
  }
  if ((data as Record<string, unknown>).type === 'os-optics.recompute') {
    const record = data as Record<string, unknown>
    if (Object.keys(record).some(k => !RECOMPUTE_KEYS.has(k))) return { ok: false, reason: 'bad-field' }
    if (record.v !== BRIDGE_VERSION) return { ok: false, reason: 'bad-version' }
    if (record.instance_id !== undefined && !validInstanceId(record.instance_id)) return { ok: false, reason: 'bad-field' }
    const request = parseRecompute(record)
    if (!request.ok) return request
    return { ok: true, message: { type: 'os-optics.recompute', instanceId: record.instance_id as string | undefined, request: request.request } }
  }
  let json: string
  try {
    json = JSON.stringify(data)
  } catch {
    return { ok: false, reason: 'not-object' }
  }
  // UTF-16 length is a lower bound on the UTF-8 size and an upper bound on a third of it: skip the encoding when it cannot matter.
  if (json.length > VIEWER_MESSAGE_MAX_BYTES || (json.length * 3 > VIEWER_MESSAGE_MAX_BYTES && utf8.encode(json).length > VIEWER_MESSAGE_MAX_BYTES)) {
    return { ok: false, reason: 'too-large' }
  }
  const record = data as Record<string, unknown>
  const known = record.type === 'os-optics.auth.proof' || record.type === 'os-optics.ready' || record.type === 'os-optics.selection'
  if (!known) return { ok: false, reason: 'unknown-type' }
  if (record.v !== BRIDGE_VERSION) return { ok: false, reason: 'bad-version' }
  const instance = record.instance_id
  if (!validInstanceId(instance)) return { ok: false, reason: 'bad-field' }
  switch (record.type) {
    case 'os-optics.auth.proof': {
      const { nonce, proof } = record
      if (typeof nonce !== 'string' || !NONCE.test(nonce) || typeof proof !== 'string' || !PROOF.test(proof)) return { ok: false, reason: 'bad-field' }
      return { ok: true, message: { type: 'os-optics.auth.proof', nonce, instanceId: instance, proof } }
    }
    case 'os-optics.ready': {
      const page = optionalText(record.page)
      if (page === false) return { ok: false, reason: 'bad-field' }
      const capabilities = record.capabilities
      if (capabilities !== undefined && (!Array.isArray(capabilities) || capabilities.length > MAX_CAPABILITIES
        || !capabilities.every(c => typeof c === 'string' && CAPABILITY.test(c)))) {
        return { ok: false, reason: 'bad-field' }
      }
      const layout = isViewerLayout(record.layout) ? { layout: record.layout } : {}
      const example = parseExample(record.example)
      return {
        ok: true,
        message: {
          type: 'os-optics.ready', instanceId: instance, page, capabilities: (capabilities ?? []) as string[], ...layout,
          ...(example === undefined ? {} : { example }),
        },
      }
    }
    default: {
      const nodeId = record.node_id
      const contextId = record.context_id
      if (contextId !== undefined && (typeof contextId !== 'string' || contextId.length > 128)) return { ok: false, reason: 'bad-field' }
      if (nodeId !== undefined && nodeId !== null && (typeof nodeId !== 'string' || !NODE_ID.test(nodeId))) return { ok: false, reason: 'bad-field' }
      const detail: { -readonly [K in keyof SelectionDetail]: SelectionDetail[K] } = {}
      for (const key of ['page', 'case', 'attempt', 'stream'] as const) {
        const value = optionalText(record[key])
        if (value === false) return { ok: false, reason: 'bad-field' }
        if (value !== undefined) detail[key] = value
      }
      if (record.auto !== undefined && typeof record.auto !== 'boolean') return { ok: false, reason: 'bad-field' }
      if (record.auto === true) detail.auto = true
      // an unknown scope state (a newer Viewer) is ignored, never refused
      if (typeof record.scope === 'string' && (SCOPE_STATES as readonly string[]).includes(record.scope)) detail.scope = record.scope as ScopeState
      return {
        ok: true,
        message: { type: 'os-optics.selection', instanceId: instance, nodeId: (nodeId ?? null) as string | null, contextId, detail },
      }
    }
  }
}

/** What a select names besides a node: the focused Session's branch, working context, id and lineage. */
export interface SelectContext {
  readonly branch?: string | undefined
  readonly context?: string | undefined
  readonly session?: string | undefined
  readonly lineage?: readonly string[] | undefined
  /** The Viewer announced `design-scope`: `design` and `scope` go in the message (absent otherwise). */
  readonly designScope?: boolean | undefined
  /** The conversation's bound design id (undefined or invalid: none). */
  readonly design?: string | undefined
  /** The user's scope choice; the default is `design` with a design, `conversation` without. */
  readonly scope?: ViewerScope | undefined
}

/**
 * The scope a design-scoped select names: the user's choice, except `design` without a design (then `conversation`).
 * @param design - the bound design id, if any.
 * @param scope - the user's choice, if any.
 */
export function selectScope(design: string | undefined, scope: ViewerScope | undefined): ViewerScope {
  if (scope === 'workspace') return scope
  if (scope === 'conversation') return scope
  return design === undefined ? 'conversation' : 'design'
}

/**
 * Build a validated `os-optics.select` message.
 * @param nodeId - design-tree node id, or undefined for a context-only select.
 * @param context - the focused Session's branch, working context, id and lineage, when known. A value that is empty
 *   or longer than BRIDGE_STRING_MAX is left out; `lineage` keeps its first LINEAGE_MAX distinct valid ids other
 *   than `session`, and only with a `session`.
 * @returns the message, or undefined for an invalid node id or an empty message.
 */
export function selectMessage(nodeId: string | undefined, context: SelectContext = {}): ViewerSelectMessage | undefined {
  if (nodeId !== undefined && !NODE_ID.test(nodeId)) return undefined
  const valid = (x: unknown): x is string => typeof x === 'string' && x !== '' && x.length <= BRIDGE_STRING_MAX
  const branch = valid(context.branch) ? context.branch : undefined
  const where = valid(context.context) ? context.context : undefined
  const session = valid(context.session) ? context.session : undefined
  const lineage: string[] = []
  if (session !== undefined) {
    for (const id of context.lineage ?? []) {
      if (lineage.length >= LINEAGE_MAX) break
      if (valid(id) && id !== session && !lineage.includes(id)) lineage.push(id)
    }
  }
  const scoped = context.designScope === true
  const design = scoped && typeof context.design === 'string' && DESIGN_ID.test(context.design) ? context.design : undefined
  if (nodeId === undefined && branch === undefined && where === undefined && session === undefined && !scoped) return undefined
  return {
    type: 'os-optics.select',
    v: BRIDGE_VERSION,
    ...(nodeId === undefined ? {} : { node_id: nodeId }),
    ...(branch === undefined ? {} : { branch }),
    ...(where === undefined ? {} : { context: where }),
    ...(session === undefined ? {} : { session }),
    ...(lineage.length === 0 ? {} : { lineage }),
    ...(scoped ? { design: design ?? null, scope: selectScope(design, context.scope) } : {}),
  }
}

/** What `rewindLineage` reads of a Session row (the runtime's SessionSummary). */
export interface LineageRow {
  readonly parentId?: string | undefined
  readonly origin?: string | undefined
}

/**
 * The conversation whose design a Session shows on the Live page: a subagent child (a helper the conversation started)
 * rolls up to the top-level conversation, the one the host names in `DSH_OSO_ROOT_SESSION_ID` and the Kit records
 * the helper's runs under; any other Session (rewind and side children included) is its own.
 * @param sessionId - the focused Session.
 * @param byId - the session store's rows.
 * @returns the conversation's Session id (`sessionId` itself unless it is a helper).
 */
export function liveConversation(sessionId: string, byId: Readonly<Record<string, LineageRow | undefined>>): string {
  const seen = new Set<string>([sessionId])
  let id = sessionId
  let row = byId[id]
  while (row !== undefined && row.origin === 'subagent' && typeof row.parentId === 'string' && row.parentId !== ''
    && !seen.has(row.parentId)) {
    id = row.parentId
    seen.add(id)
    row = byId[id]
  }
  return id
}

/**
 * The Sessions `sessionId` took the place of, nearest first: its parent while it is a rewind child or continues an
 * imported conversation, then that one's, at most LINEAGE_MAX. The Live page counts their runs as this conversation's
 * (C2): both are the same conversation under a new id. The import's continuation is the only child with a parent and
 * no origin (import-continue.ts; the runtime's own fork names no parent). Subagent and side children are
 * conversations of their own and stop the walk.
 * @param sessionId - the focused Session.
 * @param byId - the session store's rows.
 * @returns the ids, nearest first (a source missing from the store ends the list after its id).
 */
export function rewindLineage(sessionId: string, byId: Readonly<Record<string, LineageRow | undefined>>): string[] {
  const out: string[] = []
  let row = byId[sessionId]
  while (row !== undefined && (row.origin === 'rewind' || row.origin === undefined) && typeof row.parentId === 'string' && row.parentId !== ''
    && out.length < LINEAGE_MAX && row.parentId !== sessionId && !out.includes(row.parentId)) {
    out.push(row.parentId)
    row = byId[row.parentId]
  }
  return out
}

/**
 * A short label for a selection: its node id, else the live page's attempt or case.
 * @param nodeId - the selected node, if any.
 * @param detail - the rest of the selection.
 * @returns the label, or null when nothing is selected.
 */
export function selectionLabel(nodeId: string | null, detail: SelectionDetail | undefined): string | null {
  if (nodeId !== null) return nodeId
  return detail?.attempt ?? detail?.case ?? null
}

/** Rectangle in CSS pixels. */
export interface Box {
  readonly left: number
  readonly top: number
  readonly right: number
  readonly bottom: number
}

/** Chat presentation modes. */
export type ChatMode = 'docked' | 'floating' | 'minimized'

/**
 * Insets of the Viewer frame covered by the chat surface, so the Viewer can
 * keep its focus point and controls clear of it.
 * @param mode - current presentation.
 * @param frame - the Viewer iframe box.
 * @param chat - the chat surface box (card or compact status), or undefined when not shown.
 * @returns non-negative integer insets.
 */
export function computeInsets(mode: ChatMode, frame: Box, chat: Box | undefined): Omit<Extract<ViewerOutbound, { type: 'os-optics.insets' }>, 'type' | 'v'> {
  const zero = { left: 0, top: 0, right: 0, bottom: 0 }
  if (mode === 'docked' || chat === undefined) return zero
  const overlapX = Math.min(frame.right, chat.right) - Math.max(frame.left, chat.left)
  const overlapY = Math.min(frame.bottom, chat.bottom) - Math.max(frame.top, chat.top)
  if (overlapX <= 0 || overlapY <= 0) return zero
  const clamp = (n: number): number => Math.max(0, Math.round(n))
  if (mode === 'minimized') {
    return { ...zero, bottom: clamp(frame.bottom - chat.top) }
  }
  const chatCenter = (chat.left + chat.right) / 2
  const frameCenter = (frame.left + frame.right) / 2
  return chatCenter <= frameCenter
    ? { ...zero, left: clamp(chat.right - frame.left) }
    : { ...zero, right: clamp(frame.right - chat.left) }
}
