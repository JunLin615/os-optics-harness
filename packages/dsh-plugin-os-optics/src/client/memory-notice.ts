/**
 * When the low-memory notice shows (`MemoryNotice.tsx`; harness#59). The page asks the Host for a memory reading every
 * 30 s, only while the page is visible. A short reading is checked again a few seconds later: Windows makes a
 * system-managed page file larger when memory runs short, and the shortage is then over.
 *
 * One shortage is one notice: after Dismiss it stays away until memory has recovered and run short again.
 */
import { MEMORY_ROUTE, memoryRecovered, memoryShort, parseMemoryAnswer, type MemoryReading } from '../memory-contract.ts'
import type { Cell, Observable } from './observable.ts'

export const MEMORY_INTERVAL_MS = 30_000
export const MEMORY_CONFIRM_MS = 5000

/** Where the page is in a shortage: `suspected` had one short reading; `dismissed` was shown and closed. */
export type MemoryState = 'enough' | 'suspected' | 'short' | 'dismissed'

/** The state after one more reading. */
export function nextMemoryState(state: MemoryState, reading: MemoryReading): MemoryState {
  if (state === 'short' || state === 'dismissed') return memoryRecovered(reading) ? 'enough' : state
  if (!memoryShort(reading)) return 'enough'
  return state === 'suspected' ? 'short' : 'suspected'
}

export interface MemoryNoticeControls {
  /** Whether the notice shows. */
  readonly shown: Observable<boolean>
  dismiss(): void
}

export interface MemoryNoticeDeps {
  readonly fetcher: typeof fetch
  readonly visible: () => boolean
  /** Calls back when the page becomes visible; returns the unsubscribe. */
  readonly onVisible: (listener: () => void) => () => void
  readonly intervalMs?: number
  readonly confirmMs?: number
}

/**
 * Follow the Host's memory into `shown`.
 * @returns the controls and `dispose`.
 */
export function bindMemoryNotice(deps: MemoryNoticeDeps, shown: Cell<boolean>): MemoryNoticeControls & { dispose(): void } {
  let state: MemoryState = 'enough'
  let timer: ReturnType<typeof setTimeout> | undefined
  let reading = false
  let stopped = false
  const to = (next: MemoryState): void => { state = next; shown.set(state === 'short') }
  const read = async (): Promise<void> => {
    if (stopped || reading) return
    clearTimeout(timer)
    timer = undefined
    // Hidden: nothing is asked until the page is visible again.
    if (!deps.visible()) return
    reading = true
    try {
      const response = await deps.fetcher(MEMORY_ROUTE, { credentials: 'same-origin', cache: 'no-store' })
      const answer = response.ok ? parseMemoryAnswer(await response.json()) : undefined
      if (stopped) return
      if (answer === null) { stopped = true; return }
      if (answer !== undefined) to(nextMemoryState(state, answer))
    } catch {
      // The Host does not answer now: what the page knows stays.
    } finally {
      reading = false
    }
    if (!stopped) timer = setTimeout(() => { void read() }, state === 'suspected' ? deps.confirmMs ?? MEMORY_CONFIRM_MS : deps.intervalMs ?? MEMORY_INTERVAL_MS)
  }
  const offVisible = deps.onVisible(() => { if (timer === undefined) void read() })
  void read()
  return {
    shown,
    dismiss: () => { if (state === 'short') to('dismissed') },
    dispose: () => {
      stopped = true
      clearTimeout(timer)
      offVisible()
      shown.set(false)
    },
  }
}
