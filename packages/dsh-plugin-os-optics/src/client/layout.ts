/**
 * Workbench presentation state: the three manual chat modes, dock width and
 * floating-card geometry, plus the small `applyUiLayout({ chat_mode })` entry
 * point. Framework-free (no React, no Cordis) so it is unit-testable.
 *
 * Manual controls (the mode buttons, Reset layout, drag and keyboard
 * resizing) and `applyUiLayout` write the same presentation field; nothing
 * here reads events, files or the agent. Following the agent's `ui.layout`
 * events (precedence, the manual pin, staleness and pacing) is the
 * `LayoutFollower` in layout-events.ts; `applyUiLayout` bypasses it.
 */
import type { ChatMode } from './viewer-protocol.ts'

export type { ChatMode } from './viewer-protocol.ts'

/** Accepted `chat_mode` values; anything else is refused. */
export const CHAT_MODES: readonly ChatMode[] = ['docked', 'floating', 'minimized']

/** A layout request larger than this (as JSON) is refused. */
export const UI_LAYOUT_MAX_BYTES = 4096

/** Floating card geometry relative to the workbench stage. */
export interface FloatRect {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

/** Where the last presentation change came from. */
export type PresentationSource = 'initial' | 'manual' | 'layout'

/** Shared, persisted presentation state. */
export interface WorkbenchLayoutState {
  readonly mode: ChatMode
  /** Mode to restore from minimized. */
  readonly expandedMode: Exclude<ChatMode, 'minimized'>
  readonly dockWidth: number
  readonly float: FloatRect
  readonly source: PresentationSource
  /** Increments on every accepted change; lets tests and the Viewer see transitions. */
  readonly revision: number
}

export const DOCK_MIN_WIDTH = 300
export const VIEWER_MIN_WIDTH = 240
/** Width of the docked column's resize separator (see styles.ts). */
export const DOCK_SEPARATOR_WIDTH = 6
export const FLOAT_MIN_WIDTH = 300
export const FLOAT_MIN_HEIGHT = 260

/** Initial state for a fresh profile. */
export const INITIAL_LAYOUT: WorkbenchLayoutState = {
  mode: 'docked',
  expandedMode: 'docked',
  dockWidth: 440,
  float: { x: 24, y: 24, width: 420, height: 560 },
  source: 'initial',
  revision: 0,
}

/** Result of one `applyUiLayout` call. */
export type ApplyUiLayoutResult =
  | { readonly applied: true; readonly chat_mode: ChatMode; readonly changed: boolean }
  | { readonly applied: false; readonly reason: 'not-object' | 'too-large' | 'bad-chat-mode' | 'unknown-field' }

/**
 * Validate a `ui.layout`-shaped request. Only `chat_mode` (enum) and an
 * optional plain-text `reason` are understood; URLs or other fields are never
 * followed.
 * @param input - the untrusted request.
 * @returns the accepted mode or the refusal reason.
 */
export function parseUiLayout(input: unknown):
  | { ok: true; chatMode: ChatMode; reason: string | undefined }
  | { ok: false; reason: Extract<ApplyUiLayoutResult, { applied: false }>['reason'] } {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) return { ok: false, reason: 'not-object' }
  let size: number
  try {
    size = JSON.stringify(input).length
  } catch {
    return { ok: false, reason: 'not-object' }
  }
  if (size > UI_LAYOUT_MAX_BYTES) return { ok: false, reason: 'too-large' }
  const record = input as Record<string, unknown>
  for (const key of Object.keys(record)) {
    if (key !== 'chat_mode' && key !== 'reason') return { ok: false, reason: 'unknown-field' }
  }
  const mode = record.chat_mode
  if (typeof mode !== 'string' || !(CHAT_MODES as readonly string[]).includes(mode)) {
    return { ok: false, reason: 'bad-chat-mode' }
  }
  const reason = typeof record.reason === 'string' ? record.reason.slice(0, 280) : undefined
  return { ok: true, chatMode: mode as ChatMode, reason }
}

/**
 * Next state after selecting a mode.
 * @param state - current state.
 * @param mode - requested mode.
 * @param source - who asked.
 * @returns the new state (same object when nothing changes).
 */
export function withMode(state: WorkbenchLayoutState, mode: ChatMode, source: PresentationSource): WorkbenchLayoutState {
  if (state.mode === mode) return state
  return {
    ...state,
    mode,
    expandedMode: mode === 'minimized' ? state.expandedMode : mode,
    source,
    revision: state.revision + 1,
  }
}

/**
 * The "Reset layout" action: back to the default docked column, with the
 * default dock width and floating-card geometry. A manual change.
 * @param state - current state.
 * @returns the default presentation (same object when it already is).
 */
export function resetLayout(state: WorkbenchLayoutState): WorkbenchLayoutState {
  const f = state.float
  const d = INITIAL_LAYOUT.float
  const isDefault = state.mode === INITIAL_LAYOUT.mode && state.expandedMode === INITIAL_LAYOUT.expandedMode
    && state.dockWidth === INITIAL_LAYOUT.dockWidth && f.x === d.x && f.y === d.y && f.width === d.width && f.height === d.height
  if (isDefault) return state
  return {
    mode: INITIAL_LAYOUT.mode,
    expandedMode: INITIAL_LAYOUT.expandedMode,
    dockWidth: INITIAL_LAYOUT.dockWidth,
    float: INITIAL_LAYOUT.float,
    source: 'manual',
    revision: state.revision + 1,
  }
}

/**
 * Clamp a dock width so both the chat column and the Viewer stay usable.
 * @param width - requested width.
 * @param stageWidth - available width, or undefined before layout.
 * @returns the clamped width.
 */
export function clampDockWidth(width: number, stageWidth: number | undefined): number {
  const max = stageWidth === undefined ? Number.POSITIVE_INFINITY : Math.max(DOCK_MIN_WIDTH, stageWidth - DOCK_SEPARATOR_WIDTH - VIEWER_MIN_WIDTH)
  return Math.round(Math.min(max, Math.max(DOCK_MIN_WIDTH, width)))
}

/**
 * The widest the floating card may be: the width `clampFloat` clamps to.
 * @param stage - stage size, or undefined before layout.
 * @returns the maximum width in px, or undefined while `clampFloat` does not clamp.
 */
export function floatMaxWidth(stage: { width: number; height: number } | undefined): number | undefined {
  if (stage === undefined || stage.width <= 0 || stage.height <= 0) return undefined
  return Math.round(stage.width)
}

/**
 * Keep the floating card inside the stage.
 * @param rect - requested card geometry.
 * @param stage - stage size, or undefined before layout.
 * @returns geometry fully inside the stage (as far as the stage allows).
 */
export function clampFloat(rect: FloatRect, stage: { width: number; height: number } | undefined): FloatRect {
  const maxWidth = floatMaxWidth(stage)
  if (stage === undefined || maxWidth === undefined) return rect
  const width = Math.min(maxWidth, Math.round(Math.max(FLOAT_MIN_WIDTH, rect.width)))
  const height = Math.round(Math.min(stage.height, Math.max(FLOAT_MIN_HEIGHT, rect.height)))
  const x = Math.round(Math.min(stage.width - width, Math.max(0, rect.x)))
  const y = Math.round(Math.min(stage.height - height, Math.max(0, rect.y)))
  return { x, y, width, height }
}

/**
 * Keyboard resize of the floating card from its corner handle: the arrow keys
 * change its width (left/right) or height (up/down) by 16 px, 64 px with Shift.
 * @param rect - current card geometry.
 * @param key - `KeyboardEvent.key`.
 * @param large - whether Shift is held.
 * @param stage - stage size, or undefined before layout.
 * @returns the clamped geometry, or undefined for any other key.
 */
export function resizeFloatByKey(rect: FloatRect, key: string, large: boolean, stage: { width: number; height: number } | undefined): FloatRect | undefined {
  const step = large ? 64 : 16
  const delta: Partial<Record<string, readonly [number, number]>> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }
  const d = Object.hasOwn(delta, key) ? delta[key] : undefined
  if (d === undefined) return undefined
  return clampFloat({ ...rect, width: rect.width + d[0], height: rect.height + d[1] }, stage)
}

/**
 * Restore persisted state defensively.
 * @param raw - JSON text from storage, or null.
 * @returns a valid state.
 */
export function restoreLayout(raw: string | null): WorkbenchLayoutState {
  if (raw === null) return INITIAL_LAYOUT
  try {
    const value = JSON.parse(raw) as Partial<Record<keyof WorkbenchLayoutState, unknown>>
    const mode = (CHAT_MODES as readonly unknown[]).includes(value.mode) ? value.mode as ChatMode : INITIAL_LAYOUT.mode
    const expanded = value.expandedMode === 'docked' || value.expandedMode === 'floating' ? value.expandedMode : INITIAL_LAYOUT.expandedMode
    const dockWidth = typeof value.dockWidth === 'number' && Number.isFinite(value.dockWidth) ? clampDockWidth(value.dockWidth, undefined) : INITIAL_LAYOUT.dockWidth
    const f = value.float as Partial<FloatRect> | undefined
    const float = f !== undefined && [f.x, f.y, f.width, f.height].every(n => typeof n === 'number' && Number.isFinite(n))
      ? { x: f.x!, y: f.y!, width: f.width!, height: f.height! }
      : INITIAL_LAYOUT.float
    return { mode, expandedMode: expanded, dockWidth, float, source: 'initial', revision: 0 }
  } catch {
    return INITIAL_LAYOUT
  }
}

/** Fields persisted across reloads (not the source/revision). */
export function persistedLayout(state: WorkbenchLayoutState): string {
  return JSON.stringify({ mode: state.mode, expandedMode: state.expandedMode, dockWidth: state.dockWidth, float: state.float })
}
