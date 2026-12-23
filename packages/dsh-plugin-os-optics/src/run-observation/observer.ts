/**
 * The passive sink. A host passes `observer.observe` as its callback and declares what it can report. The sink numbers,
 * cleans and stores what it is given. It never throws into the host, never answers with an instruction and starts
 * nothing: a failure inside it becomes a visible gap in the stream.
 */
import { closeSync, openSync, writeSync } from 'node:fs'
import {
  ObservationError, STREAM_SCHEMA, canonical, checkEvent, checkManifest, isObject, isToken, type Channel, type Observe, type ObservationRecord,
  type ObservedEvent, type RunManifest, type SourceInfo, type StreamHeader, type StreamRecord, type Times,
} from './contract.ts'
import { report, type RunReport } from './report.ts'
import { scrub, shared, type Notes, type ScrubOptions } from './sanitize.ts'
import { RunState } from './state.ts'

export type Outcome =
  | { readonly status: 'recorded'; readonly record: ObservationRecord }
  | { readonly status: 'duplicate' }
  | { readonly status: 'refused'; readonly code: string }

export interface ObserverOptions extends ScrubOptions {
  readonly runId: string
  /** Budget and limits from the launcher. Without it a limit can only be known from a reported boundary. */
  readonly manifest?: RunManifest
  /** UTC start measured by the host that owns the run. */
  readonly startedUtc?: string
  readonly sources: readonly SourceInfo[]
  /** Run-relative monotonic microseconds at the observer. Leave out in a replay: observation time is then unknown. */
  readonly now?: () => number
  /** Receives every record with local content, in order. Its failure is contained. */
  readonly record?: (record: StreamRecord) => void
}

export interface Observer {
  /** The callback for the host's dispatch boundaries. */
  readonly observe: Observe
  /** The same for a named source, with separately measured times and the outcome. Generation defaults to `at_us`. */
  submit(source: string, event: unknown, times?: Partial<Times>): Outcome
  /** A source reports that it lost events. */
  gap(source: string, code: string, channel?: Channel | null, count?: number): void
  /** The observer stops listening. This is no evidence about the run's end. */
  end(): void
  report(): RunReport
  readonly state: RunState
}

/** A run-relative monotonic clock starting now, for a host that has none. */
export function monotonicClock(): () => number {
  const origin = process.hrtime.bigint()
  return () => Number((process.hrtime.bigint() - origin) / 1000n)
}

export function streamHeader(options: Pick<ObserverOptions, 'runId' | 'manifest' | 'startedUtc' | 'sources'>, tier: 'local' | 'shared' = 'local'): StreamHeader {
  const manifest = options.manifest && checkManifest(options.manifest)
  if (!isToken(options.runId)) throw new ObservationError('RUN_INVALID', 'the run id must be an opaque identifier')
  if (manifest && manifest.run_id !== options.runId) throw new ObservationError('RUN_MISMATCH', 'the manifest belongs to another run')
  if (options.startedUtc !== undefined && Number.isNaN(Date.parse(options.startedUtc))) throw new ObservationError('TIME_INVALID', 'invalid UTC start')
  return { type: 'run', schema: STREAM_SCHEMA, run_id: options.runId, started_utc: options.startedUtc ?? null, budget_us: manifest?.budget_us ?? null,
    wall_limit_us: manifest?.wall_limit_us ?? null, meter: manifest?.meter ?? null, sources: options.sources, tier }
}

export function createObserver(options: ObserverOptions): Observer {
  const header = streamHeader(options)
  const state = new RunState(header)
  const bodies = new Map<string, string>()
  const callback = options.sources[0]?.name ?? 'host'
  let seq = 0
  let ended = false
  let failing = false
  const emit = (record: StreamRecord): void => {
    state.apply(record)
    if (failing) return
    try { options.record?.(record) } catch {
      // Nothing follows a lost record, so what is stored stays a readable beginning. The report in memory names the loss.
      failing = true
      state.apply({ type: 'gap', source: 'observer', channel: null, code: 'RECORD_FAILED', count: 1 })
    }
  }
  emit(header)

  const refuse = (source: string, event: unknown, code: string): Outcome => {
    let id: string | null = null
    try { id = isObject(event) && isToken(event.source_id) ? event.source_id : null } catch { /* a value that cannot even be read */ }
    emit({ type: 'refused', source, source_id: id, code })
    return { status: 'refused', code }
  }
  const submit = (source: string, value: unknown, times: Partial<Times> = {}): Outcome => {
    if (ended) return { status: 'refused', code: 'STREAM_ENDED' }
    try {
      const event: ObservedEvent = checkEvent(value, options.runId)
      const notes: Notes = {}
      const args = scrub(event.args, notes, options) as Record<string, unknown>
      const open = shared(event.action, args, notes)
      const clean = { ...event, args: open }
      const body = canonical({ ...clean, args })
      const known = bodies.get(event.source_id)
      if (known !== undefined) return known === body ? { status: 'duplicate' } : refuse(source, value, 'SOURCE_CONFLICT')
      const missing = event.causes.filter(cause => !bodies.has(cause))
      bodies.set(event.source_id, body)
      const record: ObservationRecord = {
        type: 'event', seq: seq++, ...clean, source,
        times: { generated_us: times.generated_us === undefined ? event.at_us : times.generated_us, delivered_us: times.delivered_us ?? null,
          observed_us: times.observed_us === undefined ? options.now?.() ?? null : times.observed_us },
        ...(missing.length > 0 ? { missing_causes: missing } : {}),
        ...(Object.keys(notes).length > 0 ? { redacted: notes } : {}),
        ...(canonical(open) === canonical(args) ? {} : { local: args }),
      }
      emit(record)
      return { status: 'recorded', record }
    } catch (error) {
      return refuse(source, value, error instanceof ObservationError ? error.code : 'OBSERVER_FAILED')
    }
  }
  return {
    observe: event => submit(callback, event),
    submit,
    gap(source, code, channel = null, count = 1) { if (!ended) emit({ type: 'gap', source, channel, code, count }) },
    end() {
      if (ended) return
      emit({ type: 'end', events: seq })
      ended = true
    },
    report: () => report(state),
    state,
  }
}

/** Drop everything the shared tier must not carry. */
export function shareRecord(record: StreamRecord): StreamRecord {
  if (record.type === 'run') return { ...record, tier: 'shared' }
  if (record.type !== 'event') return record
  const { local: _private, ...open } = record
  return open
}

/**
 * Append records to a new NDJSON file only its owner can read. Each record is written at once, so an interrupted run
 * leaves at most one torn last line, which the reader reports.
 */
export function ndjsonFile(path: string): { write(record: StreamRecord): void; close(): void } {
  const handle = openSync(path, 'wx', 0o600)
  let open = true
  return {
    write(record) { writeSync(handle, JSON.stringify(record) + '\n') },
    close() { if (open) closeSync(handle); open = false },
  }
}
