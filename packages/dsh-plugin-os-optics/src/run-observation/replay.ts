/** Read a recorded stream, a bare list of callback events or a neutral fixture, and fold it again without a host. */
import {
  CHANNELS, ObservationError, STREAM_SCHEMA, checkManifest, isMicros, isObject, isToken, type ObservationRecord, type RunManifest, type SourceInfo,
  type StreamHeader, type StreamRecord,
} from './contract.ts'
import { createObserver, streamHeader } from './observer.ts'
import { report, type RunReport } from './report.ts'
import { RunState } from './state.ts'

export interface ReadStream { readonly header: StreamHeader; readonly records: readonly StreamRecord[] }

function checkHeader(value: unknown): StreamHeader {
  if (!isObject(value) || value.type !== 'run') throw new ObservationError('STREAM_INVALID', 'the stream has no run header')
  if (value.schema !== STREAM_SCHEMA) throw new ObservationError('SCHEMA_UNSUPPORTED', `this reader knows ${STREAM_SCHEMA} only`)
  const sources = value.sources
  if (!isToken(value.run_id) || !Array.isArray(sources) || !sources.every(source => isObject(source) && isToken(source.name) && Array.isArray(source.channels)
    && source.channels.every(channel => (CHANNELS as readonly unknown[]).includes(channel)))
    || !['budget_us', 'wall_limit_us'].every(key => value[key] === null || isMicros(value[key]))) {
    throw new ObservationError('STREAM_INVALID', 'invalid run header')
  }
  return value as unknown as StreamHeader
}

/** The recorded events must be what this observer writes. A changed order or identity is refused, not repaired. */
function checkRecord(value: unknown, header: StreamHeader, seq: number, seen: Set<string>): StreamRecord {
  if (!isObject(value)) throw new ObservationError('STREAM_INVALID', 'expected a record')
  switch (value.type) {
    case 'event': {
      const record = value as unknown as ObservationRecord
      if (record.run_id !== header.run_id) throw new ObservationError('RUN_MISMATCH', 'a record belongs to another run')
      if (record.seq !== seq || !isToken(record.source_id) || seen.has(record.source_id) || !isMicros(record.at_us) || !isObject(record.args)
        || !isToken(record.action) || !isToken(record.actor) || !Array.isArray(record.causes)) {
        throw new ObservationError('STREAM_INVALID', `record ${seq} is out of order or malformed`)
      }
      const missing = record.causes.filter(cause => !seen.has(cause))
      if (missing.join() !== (record.missing_causes ?? []).join()) throw new ObservationError('STREAM_INVALID', `record ${seq} misstates its causes`)
      seen.add(record.source_id)
      return record
    }
    case 'refused': case 'gap': case 'end':
      return value as unknown as StreamRecord
    default: throw new ObservationError('STREAM_INVALID', 'unknown record type')
  }
}

export function readStream(text: string): ReadStream {
  const lines = text.split('\n')
  const tail = lines.pop()
  const [first, ...rest] = lines.filter(line => line.trim() !== '').map((line): unknown => {
    try { return JSON.parse(line) } catch { throw new ObservationError('STREAM_INVALID', 'a complete line is not JSON') }
  })
  const header = checkHeader(first)
  const seen = new Set<string>()
  let seq = 0
  const records: StreamRecord[] = []
  for (const value of rest) {
    if (records.at(-1)?.type === 'end') throw new ObservationError('STREAM_INVALID', 'a record follows the end')
    const record = checkRecord(value, header, seq, seen)
    if (record.type === 'event') seq++
    if (record.type === 'end' && record.events !== seq) throw new ObservationError('STREAM_INVALID', 'the event count differs')
    records.push(record)
  }
  // Every record ends with a newline. Text after the last one is a write that never finished.
  if (tail?.trim()) records.push({ type: 'gap', source: 'reader', channel: null, code: 'TORN_RECORD', count: 1 })
  return { header, records }
}

export function foldStream({ header, records }: ReadStream): RunState {
  const state = new RunState(header)
  for (const record of records) state.apply(record)
  return state
}

export interface BareRun { readonly manifest: RunManifest; readonly events: readonly unknown[]; readonly sources?: readonly SourceInfo[] }

/** Pass bare callback events through the real sink. No observation time is invented for them. */
export function observeEvents(run: BareRun): ReadStream {
  const manifest = checkManifest(run.manifest)
  const records: StreamRecord[] = []
  // Without a declaration a channel is known only by what arrives on it.
  const sources = run.sources ?? [{ name: 'events', clock: 'monotonic', channels: [] }]
  const observer = createObserver({ runId: manifest.run_id, manifest, sources, record: record => { records.push(record) } })
  for (const event of run.events) observer.observe(event as never)
  observer.end()
  return { header: streamHeader({ runId: manifest.run_id, manifest, sources }), records: records.slice(1) }
}

/** A stream (`run` header first), a JSON object with `manifest` and `events`, or with a separate manifest NDJSON events. */
export function readRun(text: string, manifest?: unknown): ReadStream {
  if (manifest !== undefined) {
    const events = text.split('\n').filter(line => line.trim() !== '').map((line): unknown => {
      try { return JSON.parse(line) } catch { throw new ObservationError('STREAM_INVALID', 'a line is not JSON') }
    })
    return observeEvents({ manifest: manifest as RunManifest, events })
  }
  let whole: unknown
  try { whole = JSON.parse(text) } catch { return readStream(text) }
  if (isObject(whole) && Array.isArray(whole.events)) return observeEvents(whole as unknown as BareRun)
  return readStream(text)
}

export const replayReport = (text: string, manifest?: unknown): RunReport => report(foldStream(readRun(text, manifest)))
