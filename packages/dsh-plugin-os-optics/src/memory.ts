/**
 * Host half of the low-memory notice (`memory-contract.ts`): one GET route on the runtime's authenticated `/api` channel
 * that reads the system's memory when it is asked. A reading is one system call (Windows) or one small file (Linux).
 *
 * macOS has no reading: it grows its swap as it needs, and the free memory Node reports there is low on a healthy
 * system, so a warning would be wrong most of the time.
 */
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { MEMORY_PATH, type MemoryReading } from './memory-contract.ts'

interface FetchRoute {
  readonly path: string
  readonly methods: readonly ('GET' | 'HEAD')[]
  readonly requestBody: 'buffered'
  readonly fetch: (request: Request) => Promise<Response>
}

export interface MemoryHostContext {
  inject(names: string[], callback: (ctx: {
    connection: { fetch: { register(route: FetchRoute): () => Promise<void> } }
    effect(execute: () => () => void): unknown
  }) => void): unknown
}

/** `PERFORMANCE_INFORMATION` on 64-bit Windows: `cb`, ten SIZE_T values, three DWORDs. */
const PERFORMANCE_INFORMATION_BYTES = 104

/**
 * @param info - a filled `PERFORMANCE_INFORMATION` (64-bit).
 * @returns the memory Windows can still commit, and its commit limit.
 */
export function parsePerformanceInformation(info: Buffer): MemoryReading {
  // SIZE_T values in pages, from offset 8: CommitTotal, CommitLimit, ...; the last one, PageSize, at offset 80.
  const commitTotal = Number(info.readBigUInt64LE(8))
  const commitLimit = Number(info.readBigUInt64LE(16))
  const pageSize = Number(info.readBigUInt64LE(80))
  return { available: Math.max(0, commitLimit - commitTotal) * pageSize, total: commitLimit * pageSize }
}

/**
 * @param text - `/proc/meminfo`.
 * @returns the memory and swap programs can still get, and the memory and swap there is.
 */
export function parseMeminfo(text: string): MemoryReading | undefined {
  const bytes = (name: string): number | undefined => {
    const found = new RegExp(`^${name}:\\s+(\\d+) kB$`, 'm').exec(text)
    return found === null ? undefined : Number(found[1]) * 1024
  }
  const available = bytes('MemAvailable')
  const total = bytes('MemTotal')
  if (available === undefined || total === undefined) return undefined
  return { available: available + (bytes('SwapFree') ?? 0), total: total + (bytes('SwapTotal') ?? 0) }
}

/** The runtime's own Koffi (its Windows process layer uses it); Node itself cannot read the commit limit. */
function windowsReader(): (() => MemoryReading | undefined) | undefined {
  // A 64-bit layout: every Windows build of the runtime is 64-bit.
  if (process.arch !== 'x64' && process.arch !== 'arm64') return undefined
  for (const from of [import.meta.url, process.argv[1]]) {
    if (from === undefined || from === '') continue
    try {
      const koffi = createRequire(from)('koffi') as {
        load(library: string): { func(name: string, result: string, args: string[]): (...args: unknown[]) => number }
      }
      const getPerformanceInfo = koffi.load('kernel32.dll').func('K32GetPerformanceInfo', 'int', ['void *', 'uint32'])
      const info = Buffer.alloc(PERFORMANCE_INFORMATION_BYTES)
      return () => {
        info.writeUInt32LE(info.length, 0)
        return getPerformanceInfo(info, info.length) === 0 ? undefined : parsePerformanceInformation(info)
      }
    } catch {
      // Not found from here; try the next place.
    }
  }
  return undefined
}

/**
 * @returns a function that reads the memory now, or undefined where the system gives no reading worth a warning.
 */
export function memoryReader(): (() => MemoryReading | undefined) | undefined {
  if (process.platform === 'win32') return windowsReader()
  if (process.platform === 'linux') {
    return () => {
      try { return parseMeminfo(readFileSync('/proc/meminfo', 'utf8')) } catch { return undefined }
    }
  }
  return undefined
}

/**
 * Register the memory route while the connection service runs.
 * @param ctx - the plugin's Host context.
 * @param open - gives the reader (tests); opened at the first request.
 */
export function installMemory(ctx: MemoryHostContext, open: typeof memoryReader = memoryReader): void {
  ctx.inject(['connection'], (child) => {
    let reader: ReturnType<typeof memoryReader> | null = null
    child.effect(() => {
      const dispose = child.connection.fetch.register({
        path: MEMORY_PATH,
        methods: ['GET', 'HEAD'],
        requestBody: 'buffered',
        fetch: async () => {
          if (reader === null) reader = open()
          // null: no readings on this system. A single reading that failed leaves the field out.
          return Response.json({ memory: reader === undefined ? null : reader() }, { status: 200, headers: { 'cache-control': 'no-store' } })
        },
      })
      return () => { void dispose() }
    })
  })
}
