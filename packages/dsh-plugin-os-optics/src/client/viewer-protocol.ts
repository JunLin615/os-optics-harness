/**
 * The parent side of the Viewer `postMessage` bridge (os-optics-kit#143):
 * `os-optics.select`, `os-optics.insets`, `os-optics.theme` and the
 * prototype `os-optics.context` go to the Viewer; `os-optics.ready` and
 * `os-optics.selection` come back. Inbound messages are accepted only from
 * the framed window at the endpoint origin.
 *
 * `os-optics.context`, the `context_id` echoed in a selection and the
 * `capabilities: ['context']` field of `os-optics.ready` are a fixture-level
 * proposal for the focus payload; the production bridge shape still needs
 * agreement under kit#143.
 */

/** Messages the Viewer may send to the workbench. */
export type ViewerInbound =
  | {
    readonly type: 'os-optics.ready'
    readonly instanceId: string | undefined
    readonly protocol: number | undefined
    /** Prototype: `context` means the Viewer echoes `context_id` in every selection. */
    readonly capabilities: readonly string[]
  }
  | { readonly type: 'os-optics.selection'; readonly nodeId: string | null; readonly contextId: string | undefined }

/** Messages the workbench sends to the Viewer. */
export type ViewerOutbound =
  | { readonly type: 'os-optics.select'; readonly node_id: string }
  | { readonly type: 'os-optics.insets'; readonly left: number; readonly top: number; readonly right: number; readonly bottom: number }
  | { readonly type: 'os-optics.theme'; readonly scheme: 'light' | 'dark' }
  | ViewerContextMessage

/**
 * Focus context for a Viewer shared by several Sessions (prototype payload).
 * Every field except `type`, `context_id` and `session_id` is optional and
 * omitted when the runtime does not expose it.
 */
export interface ViewerContextMessage {
  readonly type: 'os-optics.context'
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
  | 'not-object'
  | 'too-large'
  | 'unknown-type'
  | 'bad-field'
  | 'not-focused'
  | 'not-ready'
  | 'stale-context'
  | 'missing-context'
  | 'wrong-instance'
  /** A `ready` without `instance_id` from a frame whose identity must be proved by it (an aliased `[::1]` Viewer). */
  | 'missing-instance'

/** The minimal shape of a `MessageEvent` the guard reads. */
export interface ViewerMessageLike {
  readonly origin: string
  readonly source: unknown
  readonly data: unknown
}

/** Inbound messages larger than this (as JSON) are dropped. */
export const VIEWER_MESSAGE_MAX_BYTES = 4096

const NODE_ID = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,255}$/
const CAPABILITY = /^[a-z][a-z0-9-]{0,31}$/
const MAX_CAPABILITIES = 16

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
  if (event.origin !== expected.origin) return { ok: false, reason: 'wrong-origin' }
  const data = event.data
  if (data === null || typeof data !== 'object' || Array.isArray(data)) return { ok: false, reason: 'not-object' }
  let size: number
  try {
    size = JSON.stringify(data).length
  } catch {
    return { ok: false, reason: 'not-object' }
  }
  if (size > VIEWER_MESSAGE_MAX_BYTES) return { ok: false, reason: 'too-large' }
  const record = data as Record<string, unknown>
  switch (record.type) {
    case 'os-optics.ready': {
      const instance = record.instance_id
      const protocol = record.protocol
      if (instance !== undefined && (typeof instance !== 'string' || instance.length > 256)) {
        return { ok: false, reason: 'bad-field' }
      }
      if (protocol !== undefined && (typeof protocol !== 'number' || !Number.isInteger(protocol))) {
        return { ok: false, reason: 'bad-field' }
      }
      const capabilities = record.capabilities
      if (capabilities !== undefined && (!Array.isArray(capabilities) || capabilities.length > MAX_CAPABILITIES
        || !capabilities.every(c => typeof c === 'string' && CAPABILITY.test(c)))) {
        return { ok: false, reason: 'bad-field' }
      }
      return { ok: true, message: { type: 'os-optics.ready', instanceId: instance, protocol, capabilities: (capabilities ?? []) as string[] } }
    }
    case 'os-optics.selection': {
      const nodeId = record.node_id
      const contextId = record.context_id
      if (contextId !== undefined && (typeof contextId !== 'string' || contextId.length > 128)) return { ok: false, reason: 'bad-field' }
      if (nodeId === null) return { ok: true, message: { type: 'os-optics.selection', nodeId: null, contextId } }
      if (typeof nodeId !== 'string' || !NODE_ID.test(nodeId)) return { ok: false, reason: 'bad-field' }
      return { ok: true, message: { type: 'os-optics.selection', nodeId, contextId } }
    }
    default:
      return { ok: false, reason: 'unknown-type' }
  }
}

/**
 * Build a validated `os-optics.select` message.
 * @param nodeId - design-tree node id.
 * @returns the message, or undefined for an invalid id.
 */
export function selectMessage(nodeId: string): ViewerOutbound | undefined {
  return NODE_ID.test(nodeId) ? { type: 'os-optics.select', node_id: nodeId } : undefined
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
export function computeInsets(mode: ChatMode, frame: Box, chat: Box | undefined): Omit<Extract<ViewerOutbound, { type: 'os-optics.insets' }>, 'type'> {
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
