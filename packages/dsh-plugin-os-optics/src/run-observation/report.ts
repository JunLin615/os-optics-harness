/** The run report a trial driver reads, derived from the fold. Unknown stays null and is never guessed from an exit code. */
import type { RunState, StopKind } from './state.ts'

/**
 * - `settled`: the first stop is known and no work or charge is outstanding.
 * - `stopped`: the first stop is known, its final accounting is not, for example because nobody metered the run.
 * - `running`: the last boundary says that work continues and the stream is still open.
 * - `unknown`: no stop evidence, or evidence before the stop was lost or contradicts it.
 * - `invalid`: one source id named two different events, or events of another run arrived.
 */
export type RunStatus = 'settled' | 'stopped' | 'running' | 'unknown' | 'invalid'

export interface RunReport {
  readonly run_id: string
  readonly status: RunStatus
  readonly first_stop: StopKind | null
  readonly stop_spent_us: number | null
  readonly spent_us: number | null
  readonly wall_us: number | null
  readonly coverage: Coverage
  readonly artifact_refs: readonly { readonly kind: string; readonly sha256: string; readonly source_id: string }[]
  /** The record that ended the run, or the best candidate when the status is `unknown` or `invalid`. */
  readonly stop_evidence: { readonly kind: StopKind; readonly source_id: string; readonly at_us: number; readonly certain: boolean } | null
  readonly interventions: Interventions
}

export interface Coverage {
  /** Nothing refused, lost, unlinked or contradictory, and the stream was closed by its owner. */
  readonly complete: boolean
  /** `none` means a connected source would have reported it. `unavailable` means no source could. */
  readonly channels: Readonly<Record<string, 'observed' | 'none' | 'unavailable'>>
  readonly accounting: 'reconciled' | 'outstanding' | 'partial' | 'unavailable'
  /** Spend proven by accepted receipts, also when the total is unknown. */
  readonly charged_us: number
  readonly events: number
  readonly closed: boolean
  readonly unknown_boundaries: number
  readonly problems: readonly { readonly source_id: string | null; readonly code: string }[]
  readonly unrecognized: Readonly<Record<string, number>>
}

export interface Interventions {
  /** Independent requests to the user. Mirrors of one request count once. */
  readonly requests: number
  readonly mirrors: number
  readonly blocked: number
  /** Blocks without a later unblock. */
  readonly still_blocked: number
  readonly human_replies: number
  readonly host_replies: number
  readonly automatic_continuations: number
  readonly final_offers: number
  /** User-role inputs after the assignment, and answers to questions, whose real sender the host source cannot prove. */
  readonly unattributed_inputs: number
}

const INVALIDATING: ReadonlySet<string> = new Set(['SOURCE_CONFLICT', 'RUN_MISMATCH'])
const ACCOUNTING: ReadonlySet<string> = new Set(['UNMETERED', 'RECEIPT_INVALID', 'ATTEMPT_INVALID', 'EXECUTION_REUSED', 'SPEND_INVALID',
  'INPUT_CHANGED', 'JOB_INVALID', 'INTERVAL_INVALID'])
/** Work begun after the stop. The ledger takes none of it, so its charge has no place in the settled total. */
const LATE_WORK: ReadonlySet<string> = new Set(['job', 'retry', 'receipt'])

export function interventions(state: RunState): Interventions {
  const signals = [...state.signals.values()]
  const count = (kind: string): number => signals.filter(signal => signal.kind === kind).length
  const open = new Map<string, number>()
  for (const signal of signals) {
    if (signal.request === null) continue
    if (signal.kind === 'blocked') open.set(signal.request, (open.get(signal.request) ?? 0) + 1)
    if (signal.kind === 'unblocked') open.set(signal.request, Math.max(0, (open.get(signal.request) ?? 0) - 1))
  }
  return {
    requests: count('request'),
    mirrors: signals.filter(signal => signal.kind === 'request').reduce((sum, signal) => sum + signal.transmissions - 1, 0),
    blocked: count('blocked'),
    still_blocked: [...open.values()].reduce((sum, value) => sum + value, 0),
    human_replies: signals.filter(signal => signal.sender === 'human').length,
    host_replies: signals.filter(signal => signal.sender === 'host').length,
    automatic_continuations: count('automatic-continuation'),
    final_offers: count('final'),
    unattributed_inputs: [...state.records.values()].filter(record => record.args.attribution === 'unattributed').length,
  }
}

export function report(state: RunState): RunReport {
  const channels = state.channels()
  const lost = [...state.refused, ...state.gaps]
  const problems = [...state.problems, ...lost.map(item => ({ source_id: 'source_id' in item ? item.source_id : null, code: item.code }))]
  const invalid = problems.some(item => INVALIDATING.has(item.code))
  const unmetered = channels.receipts === 'unavailable'
  // A lost event of an unknown kind can have been a receipt.
  const partial = state.problems.some(item => ACCOUNTING.has(item.code) || (item.code === 'AFTER_STOP' && LATE_WORK.has(state.records.get(item.source_id!)!.action))) || state.refused.length > 0
    || state.gaps.some(gap => gap.channel === null || gap.channel === 'receipts')
  const accounting = unmetered ? 'unavailable' : partial ? 'partial' : state.pending || (state.stop !== null && (!state.reconciled || state.reopened)) ? 'outstanding' : 'reconciled'
  const stop = state.stop
  const certain = stop !== null && state.doubtful.length === 0
  const status: RunStatus = invalid ? 'invalid'
    : stop ? (!certain ? 'unknown' : accounting === 'reconciled' && !state.cutUnknown ? 'settled' : 'stopped')
    : !state.ended && state.boundaries.at(-1)?.result === 'running' ? 'running' : 'unknown'
  const known = stop !== null && certain && !invalid
  const metered = accounting === 'reconciled' || accounting === 'outstanding'
  const unknownBoundaries = state.boundaries.filter(item => item.result === 'unknown').length
  return {
    run_id: state.runId,
    status,
    first_stop: known ? stop.kind : null,
    // A final counter can pass the limit. The cut stays at the allowance and `spent_us` keeps the whole charge.
    stop_spent_us: known && metered && !state.cutUnknown ? Math.min(stop.spent_us, state.budget ?? Infinity) : null,
    spent_us: metered ? state.charged : null,
    wall_us: known ? stop.at_us : null,
    coverage: {
      complete: state.ended && problems.length === 0 && unknownBoundaries === 0,
      channels, accounting, charged_us: state.charged, events: state.records.size, closed: state.ended,
      unknown_boundaries: unknownBoundaries, problems, unrecognized: Object.fromEntries(state.unrecognized),
    },
    artifact_refs: state.artifacts,
    stop_evidence: stop && { kind: stop.kind, source_id: stop.source_id, at_us: stop.at_us, certain: known },
    interventions: interventions(state),
  }
}
