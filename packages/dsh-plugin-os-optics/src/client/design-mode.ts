/**
 * The user's design mode in the workbench header (os-optics-agent#12).
 *
 * The one store is the Kit's settings file; the header reads and writes it only through the plugin Host's route
 * (`/api/os-optics.design-mode`, `../policy-contract.ts`), a relative URL under the page's own origin and
 * authentication. The header re-reads it every few seconds while the page is visible, and when the page becomes
 * visible again, so a change made with `os-optics-kit mode` shows up. The plugin keeps no copy of the mode.
 */
import {
  DESIGN_MODE_ROUTE, DESIGN_MODES, parseDesignModeAnswer, type DesignMode, type DesignModeAnswer, type ModeSource,
} from '../policy-contract.ts'
import type { Cell } from './observable.ts'

export { DESIGN_MODES, type DesignMode }

export type DesignModeView =
  | { state: 'unavailable'; mode?: undefined }
  | { state: 'ready'; mode: DesignMode; source: ModeSource; writable: boolean; saving: boolean }

/** How often the header re-reads the mode while the page is visible. */
export const REFRESH_MS = 2000

export interface DesignModeDeps {
  readonly fetcher: typeof fetch
  /** Whether the page is visible (no reads while hidden). */
  readonly visible?: () => boolean
  /** Subscribe to the page becoming visible or focused again. */
  readonly onVisible?: (listener: () => void) => () => void
  readonly intervalMs?: number
}

async function call(fetcher: typeof fetch, init: { method: 'GET' } | { method: 'POST'; mode: DesignMode }):
  Promise<DesignModeAnswer | undefined> {
  try {
    const response = await fetcher(DESIGN_MODE_ROUTE, {
      method: init.method,
      ...(init.method === 'POST'
        ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify({ mode: init.mode }) }
        : {}),
      credentials: 'same-origin',
      cache: 'no-store',
    })
    return parseDesignModeAnswer(await response.json())
  } catch {
    return undefined
  }
}

/**
 * Follow the Host's design mode into `target`.
 * @returns `set` (saves the user's choice), `refresh` and `dispose`.
 */
export function bindDesignMode(deps: DesignModeDeps, target: Cell<DesignModeView>):
  { set(mode: DesignMode): void; refresh(): Promise<void>; dispose(): void } {
  let disposed = false
  let pending: DesignMode | undefined
  let last: DesignModeAnswer | undefined
  let generation = 0
  const publish = (): void => {
    if (disposed) return
    if (last === undefined) {
      if (target.getSnapshot().state !== 'unavailable') target.set({ state: 'unavailable' })
      return
    }
    const next = { state: 'ready' as const, mode: pending ?? last.mode, source: last.source, writable: last.writable,
                   saving: pending !== undefined }
    const current = target.getSnapshot()
    if (current.state === 'ready' && current.mode === next.mode && current.source === next.source
        && current.writable === next.writable && current.saving === next.saving) return
    target.set(next)
  }
  const refresh = async (): Promise<void> => {
    const asked = generation
    const answer = await call(deps.fetcher, { method: 'GET' })
    // A save started meanwhile decides; an answer that could not be read keeps the last one.
    if (disposed || asked !== generation || pending !== undefined || answer === undefined) return
    last = answer
    publish()
  }
  const timer = setInterval(() => { if (deps.visible?.() ?? true) void refresh() }, deps.intervalMs ?? REFRESH_MS)
  const offVisible = deps.onVisible?.(() => { void refresh() })
  void refresh()
  return {
    set: (mode) => {
      if (last === undefined || !last.writable) return
      generation += 1
      pending = mode
      publish()
      void call(deps.fetcher, { method: 'POST', mode }).then((answer) => {
        if (pending === mode) pending = undefined
        // The Host answers the mode in force after the save (or the unchanged one when it refused).
        if (answer !== undefined) last = answer
        publish()
        if (answer === undefined) void refresh()
      })
    },
    refresh,
    dispose: () => {
      disposed = true
      clearInterval(timer)
      offVisible?.()
    },
  }
}
