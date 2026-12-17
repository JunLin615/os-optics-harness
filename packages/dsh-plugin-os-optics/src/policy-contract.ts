/**
 * The design-mode route shared by the plugin Host (`policy-host.ts`) and the workbench header. Browser-safe: no Node
 * or DOM API here.
 *
 * The design mode has one store, the Kit's user settings file (`design_mode`, see `policy.ts`). The header reads and
 * writes it only through this exact route on the runtime's authenticated `/api` channel; the plugin keeps no copy.
 */

export type DesignMode = 'autonomous' | 'user-directed'
export const DESIGN_MODES: readonly DesignMode[] = ['autonomous', 'user-directed']

/** GET answers the mode in force; POST `{mode}` saves the user's choice in the Kit settings file. */
export const DESIGN_MODE_PATH = '/api/os-optics.design-mode'
/** Browser-relative form of {@link DESIGN_MODE_PATH} (the page's base resolves it, in a browser and in Desktop). */
export const DESIGN_MODE_ROUTE = DESIGN_MODE_PATH.slice(1)
export const DESIGN_MODE_SCHEMA = 'os-optics.design-mode'

/** Where the mode in force comes from, as the Kit names it (`os-optics-kit mode`). */
export type ModeSource = 'env' | 'user' | 'default'

export interface DesignModeAnswer {
  readonly schema: typeof DESIGN_MODE_SCHEMA
  readonly v: 1
  readonly mode: DesignMode
  readonly source: ModeSource
  /** Whether a choice can be saved now: false while `OS_OPTICS_DESIGN_MODE` decides, or the file cannot be rewritten. */
  readonly writable: boolean
}

/**
 * Validate the Host's answer.
 * @param body - parsed JSON.
 * @returns the answer, or undefined for anything else.
 */
export function parseDesignModeAnswer(body: unknown): DesignModeAnswer | undefined {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) return undefined
  const v = body as Record<string, unknown>
  if (v.schema !== DESIGN_MODE_SCHEMA || v.v !== 1) return undefined
  if (!DESIGN_MODES.includes(v.mode as DesignMode)) return undefined
  if (v.source !== 'env' && v.source !== 'user' && v.source !== 'default') return undefined
  if (typeof v.writable !== 'boolean') return undefined
  return { schema: DESIGN_MODE_SCHEMA, v: 1, mode: v.mode as DesignMode, source: v.source, writable: v.writable }
}

/**
 * Validate a POST body.
 * @param body - parsed JSON.
 * @returns the requested mode, or undefined.
 */
export function parseDesignModeRequest(body: unknown): DesignMode | undefined {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) return undefined
  const mode = (body as { mode?: unknown }).mode
  return DESIGN_MODES.includes(mode as DesignMode) ? mode as DesignMode : undefined
}
