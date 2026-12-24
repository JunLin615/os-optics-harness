/**
 * How much memory the computer that runs OS Optics can still give out, shared by the plugin Host (`memory.ts`) and the
 * workbench's low-memory notice (`client/memory-notice.ts`). No Node or DOM API here.
 *
 * What counts is what a program can still get, not what is free: on Windows the commit limit (physical memory and page
 * files) less what is already promised to programs. Allocations fail there, with physical memory still free.
 */

export const MEMORY_PATH = '/api/os-optics.memory'
/** Browser-relative form of {@link MEMORY_PATH}. */
export const MEMORY_ROUTE = MEMORY_PATH.slice(1)

/** Bytes a program can still get, and the bytes there are in all. */
export interface MemoryReading {
  readonly available: number
  readonly total: number
}

const GIB = 1024 ** 3

/** Below this, memory is short: 5% of the total, and never more than 1 GiB. */
export function shortBelow(total: number): number {
  return Math.min(GIB, total * 0.05)
}

/** Whether memory is nearly used up. */
export function memoryShort(reading: MemoryReading): boolean {
  return reading.available < shortBelow(reading.total)
}

/** Whether a shortage is over: twice the amount that began it, so that small changes do not start another one. */
export function memoryRecovered(reading: MemoryReading): boolean {
  return reading.available >= 2 * shortBelow(reading.total)
}

/**
 * Read the Host's answer.
 * @param body - parsed JSON.
 * @returns the reading; null when the Host cannot tell on this system; undefined for anything else.
 */
export function parseMemoryAnswer(body: unknown): MemoryReading | null | undefined {
  if (body === null || typeof body !== 'object' || !('memory' in body)) return undefined
  const memory = body.memory
  if (memory === null) return null
  if (typeof memory !== 'object') return undefined
  const { available, total } = memory as Record<string, unknown>
  if (typeof available !== 'number' || typeof total !== 'number' || !(available >= 0) || !(total > 0)) return undefined
  return { available, total }
}
