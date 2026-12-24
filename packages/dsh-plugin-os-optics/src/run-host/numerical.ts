/** The Kit's CPU meter as the numerical provider of a managed run. */
import { copyFileSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import { sha256 } from '../team-control/canonical.ts'
import type { NumericalProvider, NumericalRequest, NumericalResult, Reading, Receipt, RunManifest } from '../team-control/contract.ts'
import { validReadings } from '../team-control/review-packet.ts'
import { ObservationError } from '../run-observation/contract.ts'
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

/** What a settled job computed, for a review. `files`: copies of the JSON files that may hold the design its readings belong to. */
export interface JobRecord { readonly files: readonly string[]; readonly conditions?: object }
interface Outcome { receipt: Receipt; reason: string | null; exit_code?: number | null; boundary: string; coverage: string; output?: string; result?: { measurements?: unknown; conditions?: unknown; design?: unknown } }

/** Settings of a measurement by name, with a unit or without. */
const CONDITION = new RegExp('^(?:(?:spatial_)?frequency|cutoff|wavelengths?|temperature|pressure|f_number|numerical_aperture|aperture(?:_diameter)?|pupil_samples|samples|sampling'
  + '|grid|rays|ray_count|fields?|image_height|object_distance|image_distance|defocus|focus(?:_shift)?|shift|tilt|decenter|rotation|magnification|pixel(?:_pitch)?|beam_diameter'
  + '|waist_radius|seed|converged)(?:_(?:nm|um|mm|m|deg|mrad|rad|c|k|pa|atm|cyc(?:les)?_per_mm|lp_(?:per_)?mm))?$')
const setting = (value: unknown): boolean => value === null || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))
  || (Array.isArray(value) && value.length <= 1000 && value.every(setting))
/** Conditions reach a blind reviewer before its first judgment. A free name or a word can carry the team's conclusion, so neither is let through. */
function neutralConditions(value: unknown): { kept?: object; left: boolean } {
  if (value === undefined) return { left: false }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return { left: true }
  const entries = Object.entries(value)
  const kept = entries.filter(([key, item]) => CONDITION.test(key) && setting(item))
  return { ...kept.length === 0 ? {} : { kept: Object.fromEntries(kept) }, left: kept.length < entries.length }
}

/**
 * The exit codes other than 0 with which a command still leaves its whole result, because they are its verdict on the design. Only
 * for the command itself: in a shell line or a script the code can come from anything. And only under the usual contract: another
 * one, which the job may inherit from this process, gives the codes other meanings.
 */
function verdictExits(argv: readonly string[], environment: Readonly<Record<string, string>>): readonly number[] {
  const contract = (environment.OS_OPTICS_STATUS_CONTRACT ?? process.env.OS_OPTICS_STATUS_CONTRACT ?? '').trim().toLowerCase()
  if (contract !== '' && contract !== 'requirements') return []
  const module = /^python[\d.]*$/.test(argv[0] ?? '') && argv[1] === '-m'
  const [program, ...args] = module ? argv.slice(2) : argv
  if (program === (module ? 'os_optics_kit' : 'os-optics-kit')) return args.slice(0, 3).join(' ') === 'study imaging evaluate' ? [1, 2, 3] : []
  // Code 3 says that the calculation did not complete.
  const run = program === (module ? 'os_optics' : 'os-optics') && args.slice(0, 2).join(' ') === 'project run'
  return run && !args.some(arg => arg.startsWith('--st')) ? [1, 2] : []
}

const READINGS_NOTE = '\n[The measurements in this result do not have the form that numerical_job describes, so they are not on record as readings.]'
const DESIGN_NOTE = '\n[A reviewer will not see the design behind these readings. Name its file in "design".]'
const CONDITIONS_NOTE = '\n[Some conditions are not on record. Only numbers, true and false under the name of a setting are, such as frequency_cyc_per_mm.]'
const DESIGN_MAX = 16 * 1024 * 1024
/** One JSON input: where the program found it and the copy made before it ran. */
interface Kept { readonly path: string; readonly copy: string }

export class KitMeter implements NumericalProvider {
  readonly name = 'os-optics-kit'
  readonly meter = 'host'
  /** Settled jobs by run-local name. */
  readonly records = new Map<string, JobRecord>()
  private readonly boundaries = new Set<string>()
  private readonly coverage = new Set<string>()
  private bridge: Bridge | undefined
  private opened: Promise<unknown> | undefined
  /** By job and attempt: a late counter of the first attempt is none of the second. */
  private readonly running = new Map<string, (receipt: Receipt) => void>()
  private copies = 0
  private readonly config: NumericalConfig
  private readonly manifest: RunManifest
  private readonly confined: () => boolean

  /** @param confined - whether a job starts inside the file sandbox of the agent's shell. */
  constructor(config: NumericalConfig, manifest: RunManifest, confined: () => boolean = () => false) {
    this.config = config
    this.manifest = manifest
    this.confined = confined
  }

  /** Load the Kit and prove the boundary. */
  async prepare(): Promise<void> {
    const { python, state, boundary = 'auto', cgroup } = this.config
    // Each of them needs a user namespace, and the Kit's strict one allows none inside.
    if (boundary === 'strict' && this.confined()) {
      throw new ObservationError('BOUNDARY_UNAVAILABLE', 'boundary strict cannot hold a job that starts in the file sandbox of the agent\'s shell. Use cgroup or local, or run the agent without that sandbox')
    }
    mkdirSync(join(state, 'inputs'), { recursive: true, mode: 0o700 })
    this.bridge = await Bridge.start('meter', python)
    this.bridge.onReceipt = (receipt) => { this.running.get(`${receipt.job}#${receipt.attempt}`)?.(receipt) }
    await this.bridge.call('probe', { boundary, ...(cgroup === undefined ? {} : { cgroup }) })
  }

  private open(origin_us: number): Promise<unknown> {
    const { state, boundary = 'auto', accept = [], cgroup } = this.config
    const { run_id, budget_us, wall_limit_us, physical_cores } = this.manifest
    return this.opened ??= this.bridge!.call('open', { state: join(state, 'meter'), run_id, budget_us, wall_limit_us, cores: physical_cores, accept,
      origin_ns: origin_us * 1000, boundary, ...(cgroup === undefined ? {} : { cgroup }) })
  }

  async run(request: NumericalRequest, { signal, onReceipt }: { signal: AbortSignal; onReceipt(receipt: Receipt): void }): Promise<NumericalResult> {
    const { run_id, job, kind, attempt, input_sha256, remaining_us, deadline_us, argv, launch, cwd, environment, input_document } = request
    const result_exits = verdictExits(argv, environment)
    const document = join(this.config.state, 'inputs', sha256(input_document) + '.json')
    writeFileSync(document, input_document, { mode: 0o600 })
    const kept = this.keep(request.inputs)
    await this.open(request.origin_us)
    this.running.set(`${job}#${attempt}`, onReceipt)
    const { id, answer } = this.bridge!.request<Outcome>('run', { run_id, job, kind, attempt, input_sha256, remaining_us, deadline_us, argv: launch, cwd,
      env: environment, inputs: [document, ...request.inputs], ...result_exits.length === 0 ? {} : { result_exits } })
    const cancel = (): void => { void this.bridge!.call('cancel', { job: id }).catch(() => {}) }
    if (signal.aborted) cancel()
    else signal.addEventListener('abort', cancel, { once: true })
    try {
      const { receipt, reason, output, result, boundary, coverage, exit_code } = await answer
      this.boundaries.add(boundary)
      this.coverage.add(coverage)
      const { kept: conditions, left } = neutralConditions(result?.conditions)
      const files = this.design(kind, cwd, kept, result?.design)
      this.records.set(job, { files, ...(conditions === undefined ? {} : { conditions }) })
      if (receipt.status !== 'succeeded') {
        return { receipt, output: [...(reason === null ? [] : [`reason: ${reason}`]), ...(output ? [output] : [])].join('\n') }
      }
      const typed = result?.measurements !== undefined && validReadings(result.measurements)
      const verdict = exit_code ? `\n[The command ended with exit code ${exit_code}, which is its verdict on the design.]` : ''
      return { ...files.length === 1 ? { design_sha256: sha256(readFileSync(files[0]!)) } : {}, receipt: typed ? { ...receipt, measurements: result!.measurements as readonly Reading[] } : receipt,
        output: (output ?? '') + verdict + (result?.measurements === undefined ? '' : !typed ? READINGS_NOTE : files.length === 0 ? DESIGN_NOTE : '') + (left ? CONDITIONS_NOTE : '') }
    } catch (error) {
      if (!(error instanceof BridgeError) || error.admitted) throw error
      // The Kit started nothing, so the cost is known: none.
      return { output: `${error.code}: ${error.message}`, receipt: { run_id, job, attempt, execution: `not-started-${job}-${attempt}`, input_sha256,
        status: signal.aborted ? 'cancelled' : 'failed', verified: true, started_us: request.now_us, user_us: 0, system_us: 0, wall_us: 0, reconciled: true } }
    } finally {
      signal.removeEventListener('abort', cancel)
      this.running.delete(`${job}#${attempt}`)
    }
  }

  /** How the jobs were contained and measured, in the Kit's words. */
  get quality(): { boundaries: string[]; coverage: string[] } { return { boundaries: [...this.boundaries].sort(), coverage: [...this.coverage].sort() } }

  /** Copy the JSON inputs of a job, whose project a later review may describe. The team can change its own files meanwhile. */
  private keep(inputs: readonly string[]): Kept[] {
    return inputs.filter(path => path.endsWith('.json')).flatMap((path) => {
      const copy = this.copy(path)
      return copy === undefined ? [] : [{ path, copy }]
    })
  }

  /** A copy of its own for every call. */
  private copy(path: string): string | undefined {
    const copy = join(this.config.state, 'inputs', `design-${++this.copies}.json`)
    try { copyFileSync(path, copy) } catch { return undefined }
    return copy
  }

  /**
   * The files that may hold the design the readings belong to: the one the program names, or its inputs. An input is not that
   * design when the program optimized it or when the file changed meanwhile. Then nobody claims to know it.
   */
  private design(kind: NumericalRequest['kind'], cwd: string, kept: readonly Kept[], named: unknown): string[] {
    if (named !== undefined) {
      try {
        const [root, path] = [realpathSync(cwd), realpathSync(resolve(cwd, String(named)))]
        const inside = path.startsWith(root + sep) && statSync(path).isFile() && statSync(path).size <= DESIGN_MAX
        const copy = inside ? this.copy(path) : undefined
        return copy === undefined ? [] : [copy]
      } catch { return [] }
    }
    const same = ({ path, copy }: Kept): boolean => { try { return readFileSync(path).equals(readFileSync(copy)) } catch { return false } }
    const projects = kept.filter(({ copy }) => {
      try { return statSync(copy).size <= DESIGN_MAX && Object.hasOwn(JSON.parse(readFileSync(copy, 'utf8')), 'components') } catch { return false }
    })
    return kind === 'optimizer' || !projects.every(same) ? [] : projects.map(({ copy }) => copy)
  }

  close(): Promise<void> { return this.bridge?.close() ?? Promise.resolve() }
}
