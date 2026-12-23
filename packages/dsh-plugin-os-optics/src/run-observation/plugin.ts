/**
 * Binding example: a runtime plugin that records one run passively. Nothing loads it by default. A trial host adds a
 * profile row (docs/run-observation.md):
 *
 *   - insert:
 *       - id: os-optics-run-observation
 *         name: /absolute/path/to/src/run-observation/plugin.ts
 *         config: { runId: demo-01, output: /private/folder/demo-01.ndjson }
 *
 * It writes the local stream to `output`, a new file that only its owner can read. It registers no tool, gate, prompt
 * or model call. If recording cannot start, it says so on stderr and the host runs as without it.
 */
import { readFileSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import { ObservationError, checkManifest, isObject, type Observe, type ObservedEvent, type RunManifest, type SourceInfo, type StreamRecord } from './contract.ts'
import { createObserver, monotonicClock, ndjsonFile, type Observer } from './observer.ts'
import type { RunReport } from './report.ts'
import { SESSION_SOURCE, connectSessions, sessionSource, type SessionHost } from './session-source.ts'

export const name = 'os-optics-run-observation'

export interface Config {
  readonly runId: string
  /** Absolute path of a new file, outside the team's workspace. */
  readonly output: string
  /** Absolute path of the launcher's `os-optics.run.v1` manifest, for its budget and limits. */
  readonly manifest?: string
  /** Also listen to the run controller of a managed run, whose clock and signals then apply. */
  readonly control?: boolean
}

/** Host service of a managed run: `observe` replays its backlog, then calls back at each dispatch boundary. */
export interface RunControl { observe(sink: Observe): unknown }
export interface ObservationHost extends SessionHost {
  inject(services: readonly string[], callback: (ctx: { readonly [CONTROL]: RunControl }) => void): unknown
  effect(setup: () => () => void): unknown
}
export const CONTROL = 'osOpticsRunControl'
export const CONTROL_SOURCE: SourceInfo = { name: 'run-control', clock: 'monotonic',
  channels: ['authorization', 'team', 'signals', 'boundary', 'receipts', 'reviews', 'model-calls', 'queue'] }

/** A controller announces the run within seconds. Later, or after this many notifications, recording starts without it. */
const HOLD_MS = 60_000
const HOLD_EVENTS = 5_000

type Listener = (...args: any[]) => void
const NOTICES = ['session/event', 'subagent/start', 'subagent/end', 'agent/status'] as const

/** Listen at once, hold the notifications until the run's time origin is known, then pass them on in order. */
function deferred(ctx: SessionHost, overdue: (held: number) => boolean, expire: () => void): { host: SessionHost; release(): void; drop(): void } {
  const listeners = new Map<string, Listener>()
  const waiting: (() => void)[] = []
  let state: 'held' | 'open' | 'dropped' = 'held'
  for (const event of NOTICES) {
    const listener: Listener = (...args) => {
      if (state === 'open') listeners.get(event)?.(...args)
      else if (state === 'held') {
        waiting.push(() => listeners.get(event)?.(...args))
        if (overdue(waiting.length)) expire()
      }
    }
    ctx.on(event as 'session/event', listener)
  }
  return {
    host: { on: (event: string, listener: Listener) => { listeners.set(event, listener) } } as SessionHost,
    release() { state = 'open'; for (const run of waiting.splice(0)) run() },
    drop() { state = 'dropped'; waiting.length = 0 },
  }
}

/** Where the records of one run go. */
export interface Recording {
  readonly runId: string
  readonly manifest?: RunManifest
  /** Records with local content, in order. */
  write(record: StreamRecord): void
  /** Called once, after the last record. */
  close(report: RunReport): void
}

/** Record until the process exits. `open` is called when the run's time origin is known. */
export function startRecording(ctx: ObservationHost, control: boolean, open: () => Recording, warn: (error: unknown) => void): void {
  const signals = !control
  const sources = [...(control ? [CONTROL_SOURCE] : []), sessionSource({ signals })]
  const local = monotonicClock()
  const loadedMs = Date.now()
  let origin = 0
  const now = (): number => Math.max(0, local() + origin)
  let observer: Observer | undefined
  let recording: Recording | undefined
  let failed = false
  let controlled = false
  const sessions = deferred(ctx, held => held > HOLD_EVENTS || Date.now() - loadedMs > HOLD_MS, () => contained(guess))
  /** `at_us` 0 is this instant for every source. */
  const begin = (startedMs: number): Observer => {
    origin = Math.round((loadedMs - startedMs) * 1000)
    const { runId, manifest, ...output } = recording = open()
    observer = createObserver({ runId, ...(manifest ? { manifest } : {}), startedUtc: new Date(startedMs).toISOString(), sources, now,
      record: record => output.write(record) })
    connectSessions(sessions.host, observer, { startedMs, signals, now })
    sessions.release()
    return observer
  }
  const contained = (run: () => void): void => {
    if (failed) return
    try { run() } catch (error) { failed = true; sessions.drop(); warn(error) }
  }
  /** Start without the controller's origin. Its own times stay right, only their relation to the Session log is then a guess. */
  const guess = (): void => { begin(loadedMs).gap(SESSION_SOURCE, 'ORIGIN_UNKNOWN', 'messages') }
  const finish = (): void => contained(() => {
    if (!observer) begin(loadedMs)
    if (control && !controlled) observer!.gap(CONTROL_SOURCE.name, 'SOURCE_ABSENT')
    observer!.end()
    recording!.close(observer!.report())
  })
  // Session notifications can precede the controller's first event, so they are collected from here on.
  if (!control) contained(() => { begin(loadedMs) })
  else ctx.inject([CONTROL], scope => {
    scope[CONTROL].observe((event: ObservedEvent) => contained(() => {
      const utc = isObject(event?.args) && event.action === 'run-start' ? Date.parse(String(event.args.utc)) : NaN
      if (!observer) {
        if (Number.isNaN(utc)) guess()
        else begin(utc)
      }
      controlled = true
      observer!.submit(CONTROL_SOURCE.name, event)
    }))
  })
  // A one-shot host can exit without disposing its plugins. Writes are synchronous, so the last hook still works.
  process.once('exit', finish)
  ctx.effect(() => () => { process.off('exit', finish); finish() })
}

function warn(error: unknown): void {
  const code = isObject(error) && typeof error.code === 'string' ? error.code : 'FAILED'
  process.stderr.write(`[${name}] recording is unavailable: ${code}\n`)
}

export function apply(ctx: ObservationHost, config: Config): void {
  try {
    if (!isAbsolute(config.output)) throw new ObservationError('OUTPUT_INVALID', 'output must be an absolute path')
    const manifest = config.manifest === undefined ? undefined : checkManifest(JSON.parse(readFileSync(config.manifest, 'utf8')))
    startRecording(ctx, config.control === true, () => ({ runId: config.runId, ...(manifest ? { manifest } : {}), ...ndjsonFile(config.output) }), warn)
  } catch (error) { warn(error) }
}
