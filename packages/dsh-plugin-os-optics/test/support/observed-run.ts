/** Neutral events for the run-observation tests. Synthetic counters, no optical result. */
import type { ObservedEvent, RunManifest, StreamRecord } from '../../src/run-observation/contract.ts'
import { observeEvents, foldStream } from '../../src/run-observation/replay.ts'
import { report, type RunReport } from '../../src/run-observation/report.ts'

export const RUN = 'demo-01'
export const INPUT = 'a'.repeat(64)
export const manifest = (over: Record<string, unknown> = {}): RunManifest =>
  ({ schema: 'os-optics.run.v1', run_id: RUN, budget_us: 1000, wall_limit_us: 5_000_000, meter: 'synthetic', ...over }) as RunManifest

let clock = 0
/** Later than every event made before it, unless `at` says otherwise. */
export function event(action: string, args: Record<string, unknown>, over: Partial<ObservedEvent> = {}): ObservedEvent {
  clock = over.at_us ?? clock + 10
  return { run_id: RUN, source_id: `e${clock}`, at_us: clock, actor: 'host-1', role: 'host', action, args, causes: [], ...over }
}

export const receipt = (status: string, cpu: number, args: Record<string, unknown> = {}, over: Partial<ObservedEvent> = {}): ObservedEvent =>
  event('receipt', { run_id: RUN, job: 'job-1', attempt: 1, execution: 'exec-1', input_sha256: INPUT, verified: true, started_us: 1, status,
    user_us: cpu, system_us: 0, wall_us: cpu, ...status === 'running' ? {} : { reconciled: true }, ...status === 'succeeded' ? { result_sha256: 'b'.repeat(64) } : {}, ...args }, over)

export const boundary = (flags: Record<string, unknown> = {}, over: Partial<ObservedEvent> = {}, action = 'boundary'): ObservedEvent =>
  event(action, { fatal: false, hard: false, pending: false, authority_ended: false, waiting: false, returned: false, ...flags }, over)

export const signal = (kind: string, id: string, args: Record<string, unknown> = {}, over: Partial<ObservedEvent> = {}): ObservedEvent =>
  event('signal', { kind, logical_id: id, transmission: `${id}-tx`, recipient: kind === 'request' || kind === 'final' ? 'user' : 'team',
    ...['request', 'reply', 'final', 'automatic-continuation'].includes(kind) ? { text: 'Neutral text.' } : {}, ...args }, over)

export function runOf(events: readonly unknown[], over: Record<string, unknown> = {}) {
  return observeEvents({ manifest: manifest(over), events })
}
export const reportOf = (events: readonly unknown[], over: Record<string, unknown> = {}): RunReport => report(foldStream(runOf(events, over)))
export const text = (run: { header: StreamRecord; records: readonly StreamRecord[] }): string =>
  [run.header, ...run.records].map(record => JSON.stringify(record) + '\n').join('')
