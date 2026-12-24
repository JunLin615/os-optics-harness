/** The low-memory notice: the Host's readings, the thresholds, one notice per shortage, and the page's polling. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { totalmem } from 'node:os'
import { installMemory, memoryReader, parseMeminfo, parsePerformanceInformation, type MemoryHostContext } from '../../src/memory.ts'
import { memoryRecovered, memoryShort, parseMemoryAnswer, type MemoryReading } from '../../src/memory-contract.ts'
import { bindMemoryNotice, nextMemoryState, type MemoryState } from '../../src/client/memory-notice.ts'
import { cell } from '../../src/client/observable.ts'

const GIB = 1024 ** 3
const of = (available: number, total = 18.4): MemoryReading => ({ available: available * GIB, total: total * GIB })

test('Windows: the reading is the commit limit less what is committed, whatever physical memory is free', () => {
  const info = Buffer.alloc(104)
  info.writeUInt32LE(104, 0)
  const pages = (gib: number) => BigInt(Math.round(gib * GIB / 4096))
  info.writeBigUInt64LE(pages(18), 8) // CommitTotal
  info.writeBigUInt64LE(pages(18.5), 16) // CommitLimit
  info.writeBigUInt64LE(pages(16), 32) // PhysicalTotal
  info.writeBigUInt64LE(pages(6), 40) // PhysicalAvailable: plenty, and no help
  info.writeBigUInt64LE(4096n, 80) // PageSize
  const reading = parsePerformanceInformation(info)
  assert.deepEqual(reading, of(0.5, 18.5))
  assert.equal(memoryShort(reading), true)
})

test('Linux: memory programs can still get, with free swap', () => {
  const text = 'MemTotal:       16000000 kB\nMemFree:          100000 kB\nMemAvailable:     500000 kB\nSwapTotal:       2000000 kB\nSwapFree:         300000 kB\n'
  assert.deepEqual(parseMeminfo(text), { available: 800_000 * 1024, total: 18_000_000 * 1024 })
  assert.equal(parseMeminfo('MemTotal: 5 kB\n'), undefined)
})

test('this system: a plausible reading on Windows and Linux, none on macOS', () => {
  const read = memoryReader()
  if (process.platform !== 'win32' && process.platform !== 'linux') { assert.equal(read, undefined); return }
  const reading = read?.()
  assert.ok(reading !== undefined, 'a reading')
  assert.ok(reading.available > 0 && reading.available <= reading.total, JSON.stringify(reading))
  // The commit limit (Windows), or memory and swap (Linux), is about the physical memory or more.
  assert.ok(reading.total > 0.9 * totalmem() && reading.total < 100 * totalmem(), JSON.stringify([reading, totalmem()]))
})

test('short means under 5% of the total and under 1 GiB; recovered means twice that', () => {
  const cases: [MemoryReading, boolean, boolean][] = [
    [of(0.9), true, false], [of(0.95), false, false], [of(1.9), false, true],
    [of(1.1, 64), false, false], [of(0.9, 64), true, false], [of(2, 64), false, true],
    [of(0.4, 4), false, true], [of(0.1, 4), true, false],
  ]
  for (const [reading, short, recovered] of cases) {
    assert.equal(memoryShort(reading), short, JSON.stringify(reading))
    assert.equal(memoryRecovered(reading), recovered, JSON.stringify(reading))
  }
})

test('one dip is no notice; a shortage is one notice until memory has recovered', () => {
  const run = (from: MemoryState, ...available: number[]): MemoryState[] => {
    let state = from
    return available.map((gib) => { state = nextMemoryState(state, of(gib)); return state })
  }
  assert.deepEqual(run('enough', 5, 0.5, 5, 0.5, 0.4), ['enough', 'suspected', 'enough', 'suspected', 'short'])
  assert.deepEqual(run('short', 1.2, 0.5, 1.9), ['short', 'short', 'enough'])
  assert.deepEqual(run('dismissed', 0.5, 1.2, 0.5, 3, 0.5, 0.5), ['dismissed', 'dismissed', 'dismissed', 'enough', 'suspected', 'short'])
})

test('an answer the page does not understand is no reading', () => {
  assert.deepEqual(parseMemoryAnswer({ memory: { available: 1, total: 2 } }), { available: 1, total: 2 })
  assert.equal(parseMemoryAnswer({ memory: null }), null)
  for (const body of [null, 'x', {}, { memory: 3 }, { memory: { available: -1, total: 2 } }, { memory: { available: 1, total: 0 } }, { memory: { available: '1', total: 2 } }]) {
    assert.equal(parseMemoryAnswer(body), undefined, JSON.stringify(body))
  }
})

test('the route: null without readings on this system, no field for a reading that failed', async () => {
  const ask = async (open: typeof memoryReader): Promise<unknown> => {
    let route: { fetch(request: Request): Promise<Response> } | undefined
    const child = {
      connection: { fetch: { register: (r: typeof route) => { route = r; return async () => undefined } } },
      effect: (run: () => () => void) => run(),
    }
    installMemory({ inject: (_names: string[], callback: (ctx: typeof child) => void) => { callback(child) } } as unknown as MemoryHostContext, open)
    return await (await route!.fetch(new Request('http://host/'))).json()
  }
  assert.deepEqual(await ask(() => undefined), { memory: null })
  assert.deepEqual(await ask(() => () => undefined), {})
  assert.deepEqual(await ask(() => () => ({ available: 1, total: 2 })), { memory: { available: 1, total: 2 } })
})

function page(bodies: unknown[], visible = true) {
  const state = { visible, asked: 0, show: () => undefined as void }
  const shown = cell(false)
  const bound = bindMemoryNotice({
    fetcher: (async () => Response.json(bodies[Math.min(state.asked++, bodies.length - 1)])) as typeof fetch,
    visible: () => state.visible,
    onVisible: (listener) => { state.show = listener; return () => { state.show = () => undefined } },
    intervalMs: 5, confirmMs: 1,
  }, shown)
  return { state, shown, bound }
}
const until = async (what: () => boolean): Promise<void> => {
  const end = Date.now() + 5000
  while (!what()) { assert.ok(Date.now() < end, 'timed out'); await new Promise(r => setTimeout(r, 2)) }
}

test('the page shows the notice, hides it on Dismiss, and does not show it again in the same shortage', async () => {
  const { state, shown, bound } = page([{ memory: of(0.2) }])
  await until(() => shown.getSnapshot())
  bound.dismiss()
  assert.equal(shown.getSnapshot(), false)
  const asked = state.asked
  await until(() => state.asked > asked + 3)
  assert.equal(shown.getSnapshot(), false)
  bound.dispose()
  const last = state.asked
  await new Promise(r => setTimeout(r, 30))
  assert.ok(state.asked <= last, 'nothing is asked after dispose')
})

test('a hidden page asks nothing; a system without readings is asked once', async () => {
  const hidden = page([{ memory: of(8) }], false)
  await new Promise(r => setTimeout(r, 30))
  assert.equal(hidden.state.asked, 0)
  hidden.state.visible = true
  hidden.state.show()
  await until(() => hidden.state.asked > 1)
  hidden.bound.dispose()
  const none = page([{ memory: null }])
  await new Promise(r => setTimeout(r, 40))
  none.state.show()
  assert.equal(none.state.asked, 1)
  none.bound.dispose()
})
