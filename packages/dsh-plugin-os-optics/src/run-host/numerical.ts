/** The Kit's CPU meter as the numerical provider of a managed run. */
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { sha256 } from '../team-control/canonical.ts'
import type { NumericalProvider, NumericalRequest, NumericalResult, Reading, Receipt, RunManifest } from '../team-control/contract.ts'
import { validReadings } from '../team-control/review-packet.ts'
import { Bridge, BridgeError } from './bridge.ts'

export const BOUNDARIES = ['local', 'cgroup', 'strict'] as const
export interface NumericalConfig {
  /** Absolute path of a Python that has the Kit. */
  readonly python: string
  /** Absolute path of a new folder outside the team's workspace. It holds the meter, the job records and copies of their inputs. */
  readonly state: string
  /** How a job is contained and measured. A named boundary is never replaced by a weaker one. Default: `auto`. */
  readonly boundary?: 'auto' | typeof BOUNDARIES[number]
  /** Boundaries whose measurements this host attests as verified. The Kit always accepts `strict`. */
  readonly accept?: readonly typeof BOUNDARIES[number][]
  /** A writable cgroup-v2 folder, when none is delegated to this process. */
  readonly cgroup?: string
}

/** What a settled job computed, for a review. */
export interface JobRecord { readonly files: readonly string[]; readonly conditions?: object }
interface Outcome { receipt: Receipt; reason: string | null; boundary: string; coverage: string; output?: string; result?: { measurements?: unknown; conditions?: unknown } }

/** Conditions reach a blind reviewer, so they are numbers and short words, never sentences. */
function neutralConditions(value: unknown): object | undefined {
  const plain = (item: unknown): boolean => item === null || typeof item === 'boolean' || (typeof item === 'number' && Number.isFinite(item))
    || (typeof item === 'string' && /^[A-Za-z0-9][A-Za-z0-9._%+-]{0,39}$/.test(item)) || (Array.isArray(item) && item.length <= 1000 && item.every(plain))
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined
  const entries = Object.entries(value)
  return entries.length > 0 && entries.length <= 50 && entries.every(([key, item]) => /^[a-z][a-z0-9_]{0,39}$/.test(key) && plain(item)) ? value : undefined
}

const READINGS_NOTE = '\n[The measurements in this result are not typed readings, so they are not on record as readings.]'

export class KitMeter implements NumericalProvider {
  readonly name = 'os-optics-kit'
  readonly meter = 'host'
  /** Settled jobs by run-local name. */
  readonly records = new Map<string, JobRecord>()
  private readonly boundaries = new Set<string>()
  private readonly coverage = new Set<string>()
  private bridge: Bridge | undefined
  private opened: Promise<unknown> | undefined
  private readonly running = new Map<string, (receipt: Receipt) => void>()
  private readonly config: NumericalConfig
  private readonly manifest: RunManifest

  constructor(config: NumericalConfig, manifest: RunManifest) {
    this.config = config
    this.manifest = manifest
  }

  /** Load the Kit and prove the boundary. */
  async prepare(): Promise<void> {
    const { python, state, boundary = 'auto', cgroup } = this.config
    mkdirSync(join(state, 'inputs'), { recursive: true, mode: 0o700 })
    this.bridge = await Bridge.start('meter', python)
    this.bridge.onReceipt = (receipt) => { this.running.get(receipt.job)?.(receipt) }
    await this.bridge.call('probe', { boundary, ...(cgroup === undefined ? {} : { cgroup }) })
  }

  private open(origin_us: number): Promise<unknown> {
    const { state, boundary = 'auto', accept = [], cgroup } = this.config
    const { run_id, budget_us, wall_limit_us, physical_cores } = this.manifest
    return this.opened ??= this.bridge!.call('open', { state: join(state, 'meter'), run_id, budget_us, wall_limit_us, cores: physical_cores, accept,
      origin_ns: origin_us * 1000, boundary, ...(cgroup === undefined ? {} : { cgroup }) })
  }

  async run(request: NumericalRequest, { signal, onReceipt }: { signal: AbortSignal; onReceipt(receipt: Receipt): void }): Promise<NumericalResult> {
    const { run_id, job, kind, attempt, input_sha256, remaining_us, deadline_us, launch, cwd, environment, input_document } = request
    const document = join(this.config.state, 'inputs', sha256(input_document) + '.json')
    writeFileSync(document, input_document, { mode: 0o600 })
    const files = this.keep(request.inputs)
    await this.open(request.origin_us)
    this.running.set(job, onReceipt)
    const { id, answer } = this.bridge!.request<Outcome>('run', { run_id, job, kind, attempt, input_sha256, remaining_us, deadline_us, argv: launch, cwd,
      env: environment, inputs: [document, ...request.inputs] })
    const cancel = (): void => { void this.bridge!.call('cancel', { job: id }).catch(() => {}) }
    if (signal.aborted) cancel()
    else signal.addEventListener('abort', cancel, { once: true })
    try {
      const { receipt, reason, output, result, boundary, coverage } = await answer
      this.boundaries.add(boundary)
      this.coverage.add(coverage)
      const conditions = neutralConditions(result?.conditions)
      this.records.set(job, { files, ...(conditions === undefined ? {} : { conditions }) })
      if (receipt.status !== 'succeeded') {
        return { receipt, output: [...(reason === null ? [] : [`reason: ${reason}`]), ...(output ? [output] : [])].join('\n') }
      }
      const typed = result?.measurements !== undefined && validReadings(result.measurements)
      return { receipt: typed ? { ...receipt, measurements: result!.measurements as readonly Reading[] } : receipt,
        output: (output ?? '') + (result?.measurements !== undefined && !typed ? READINGS_NOTE : '') }
    } catch (error) {
      if (!(error instanceof BridgeError) || error.admitted) throw error
      // The Kit started nothing, so the cost is known: none.
      return { output: `${error.code}: ${error.message}`, receipt: { run_id, job, attempt, execution: `not-started-${job}-${attempt}`, input_sha256,
        status: signal.aborted ? 'cancelled' : 'failed', verified: true, started_us: request.now_us, user_us: 0, system_us: 0, wall_us: 0, reconciled: true } }
    } finally {
      signal.removeEventListener('abort', cancel)
      this.running.delete(job)
    }
  }

  /** How the jobs were contained and measured, in the Kit's words. */
  get quality(): { boundaries: string[]; coverage: string[] } { return { boundaries: [...this.boundaries].sort(), coverage: [...this.coverage].sort() } }

  /** Copy the JSON inputs of a job, whose project a later review may describe. The team can change its own files meanwhile. */
  private keep(inputs: readonly string[]): string[] {
    const files: string[] = []
    for (const [index, path] of inputs.entries()) {
      if (!path.endsWith('.json')) continue
      const copy = join(this.config.state, 'inputs', `${sha256(path)}-${this.records.size}-${this.running.size}-${index}.json`)
      try { copyFileSync(path, copy) } catch { continue }
      files.push(copy)
    }
    return files
  }

  close(): Promise<void> { return this.bridge?.close() ?? Promise.resolve() }
}
