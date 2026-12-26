/**
 * The Kit's delivery ledger of a managed run, and its only host writer. It writes what the recorded stream supports, in
 * order and under the instance the runtime observed. What the ledger already holds is read back from it, so an
 * interrupted writer goes on where it stopped and writes nothing twice.
 */
import { readFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { HOST_ACTOR, type DeliveryProvider, type DeliveryStart, type FrozenPackets, type ReviewPacketProvider, type RunManifest } from '../team-control/contract.ts'
import { ObservationError, type ObservationRecord, type StreamRecord } from '../run-observation/contract.ts'
import { ledgerWork, membershipReference, nextSubmission, planSubmissions, reconcile, workOf, type LedgerDocument, type LedgerEvent,
  type MembershipReference } from '../run-observation/kit-bridge.ts'
import { foldStream, type ReadStream } from '../run-observation/replay.ts'
import { report } from '../run-observation/report.ts'
import { scrubText, type Notes } from '../run-observation/sanitize.ts'
import { Bridge } from './bridge.ts'
import type { JobRecord } from './numerical.ts'

export interface DeliveryConfig {
  /** Absolute path of a Python that has the Kit. */
  readonly python: string
  /** Absolute path of the native `project.json` the delivery starts with. */
  readonly seed: string
  /** Absolute path of a new folder for the measurement queue and the analyst's records after the run. */
  readonly export?: string
  /** Public constraints beside the brief, for the reviewers. Default: the limits of the run. */
  readonly constraints?: string
}

/** What a writer needs to go on after an interruption. Private to the host. */
export interface LedgerPlace { readonly python: string; readonly folder: string; readonly environment: Readonly<Record<string, string>>
  readonly ledger: string; readonly owner: string }

export interface LedgerSummary {
  readonly ledger: string
  readonly run_id: string
  readonly head: string
  readonly stop: string | null
  /** `settled`: closed or stopped, with all work and all charges accounted for, and equal to the recorded run. */
  readonly state: 'settled' | 'open' | 'different'
  /** Why the ledger is open: a reason and the event, job or call. */
  readonly open?: { readonly reason: string; readonly at: string }
  /** The first event that the Kit did not take. Nothing was written after it. */
  readonly refused?: { readonly action: string; readonly code: string }
  readonly membership: MembershipReference
  /**
   * The Kit's name for the rights in the ledger. In a team with an assignment the ledger allows its lead more than the assignment
   * does, and `enforced_by` says that this runtime refuses the difference before it reaches the ledger.
   */
  readonly organization: { readonly arm: string; readonly enforced_by: 'ledger' | 'host' }
  /** Reported events that the ledger does not take, by reason. */
  readonly withheld: Readonly<Record<string, number>>
  readonly export?: { readonly folder: string; readonly projects: number; readonly projects_refused: string | null }
}

const CUTS = [50, 100]
/** Events come in groups. */
const DEBOUNCE_MS = 5
/** A counter of a job that still runs. The next event of any other kind takes the latest one along. */
const isLive = (record: StreamRecord | undefined): boolean => record?.type === 'event' && record.action === 'receipt' && record.args.status === 'running'
/** The Kit knows three fixed organizations. Only `Full` takes the posts of an assignment and follows its other choices. */
export const ledgerArm = ({ arm, assignment }: Pick<RunManifest, 'arm' | 'assignment'>): RunManifest['arm'] =>
  assignment === undefined || assignment.roster === 'single' ? arm : 'Full'
const seconds = (us: number): string => `${us / 1e6} s`

export class LedgerWriter {
  /** Committed ledger event of each `source_id`. */
  committed: ReadonlyMap<string, string> = new Map()
  private blocked: LedgerSummary['open']
  private withheld: Record<string, number> = {}
  private failure: unknown
  private refused: LedgerSummary['refused']
  private readonly bridge: Bridge
  readonly place: LedgerPlace
  private readonly stream: () => ReadStream

  constructor(bridge: Bridge, place: LedgerPlace, stream: () => ReadStream) {
    this.bridge = bridge
    this.place = place
    this.stream = stream
  }

  read(): LedgerDocument { return JSON.parse(readFileSync(this.place.ledger, 'utf8')) as LedgerDocument }

  /** Write everything the ledger can take now. After a refusal nothing more is written: a later event could change the meaning of the missing one. */
  async drain(): Promise<void> {
    if (this.failure !== undefined) throw this.failure
    try {
      // Live counters that arrive meanwhile wait, so that a busy meter cannot keep the writer here.
      let planned: number
      do {
        const run = this.stream()
        planned = run.records.length
        const ledger = this.read()
        const plan = planSubmissions(run, ledgerWork(ledger))
        const found = reconcile(plan, ledger)
        const events: LedgerEvent[] = ledger.events.filter(event => event.accepted)
        const committed = new Map(found.committed)
        const state = { ...found, committed, pending: [...found.pending] }
        for (;;) {
          const { next, blocked_by, reason } = nextSubmission(state, { everyone: true })
          this.blocked = blocked_by === null ? undefined : { reason: reason!, at: blocked_by }
          if (next === null) break
          const { source_id, instance, action, data, causes } = next
          const event = await this.bridge.call<LedgerEvent>('write', { instance, fresh: action === 'packet', action, data, causes })
            .catch((error: { code?: string }) => { this.refused = { action, code: error.code ?? 'FAILED' }; throw error })
          events.push(event)
          if (source_id !== null) {
            committed.set(source_id, event.id)
            state.pending.splice(0, state.pending.findIndex(item => item.source_id === source_id) + 1)
          }
          state.ledger = workOf(events)
        }
        this.committed = committed
        this.withheld = {}
        for (const { reason } of plan.withheld) this.withheld[reason] = (this.withheld[reason] ?? 0) + 1
      } while (this.stream().records.slice(planned).some(record => !isLive(record)))
    } catch (error) {
      this.failure = error
      throw error
    }
  }

  async summary(): Promise<LedgerSummary> {
    const view = await this.bridge.call<{ stop: string | null }>('replay', { path: this.place.ledger, cuts: CUTS })
    const run = this.stream()
    const membership = membershipReference(view, report(foldStream(run)), run.header.budget_us)
    const events = this.read().events
    const { settled } = workOf(events.filter(event => event.accepted))
    const { arm } = events[0]!.args.config as { arm: string }
    const chosen = run.records.some(record => record.type === 'event' && record.action === 'run-start' && record.args.assignment !== undefined)
    const open = this.blocked ?? (settled ? undefined : { reason: 'STOP_MISSING', at: membership.head })
    return { ledger: this.place.ledger, run_id: membership.ledger_run_id, head: membership.head, stop: view.stop,
      state: open !== undefined ? 'open' : membership.differences.length > 0 || this.refused !== undefined ? 'different' : 'settled',
      ...open === undefined ? {} : { open }, ...this.refused === undefined ? {} : { refused: this.refused },
      organization: { arm, enforced_by: chosen && arm !== 'B0' ? 'host' : 'ledger' }, membership, withheld: this.withheld }
  }

  async export(folder: string): Promise<NonNullable<LedgerSummary['export']>> {
    const { projects, projects_refused } = await this.bridge.call<{ projects: number; projects_refused: string | null }>('export',
      { instance: this.place.owner, out: folder, cuts: CUTS })
    return { folder, projects, projects_refused }
  }
}

export class KitLedger implements DeliveryProvider, ReviewPacketProvider {
  readonly name = 'os-optics-kit'
  result: LedgerSummary | undefined
  private writer: LedgerWriter | undefined
  private bridge: Bridge | undefined
  private work: Promise<unknown> = Promise.resolve()
  /** Tool calls that use the Kit now. */
  private holders = 0
  private scheduled = false
  private readonly config: DeliveryConfig
  private readonly manifest: RunManifest
  private readonly stream: () => ReadStream
  private readonly jobs: ReadonlyMap<string, JobRecord>
  private readonly remember: (place: LedgerPlace) => void
  private readonly warn: (message: string) => void

  /** @param warn - the host's log, for what the run goes on without (a prescription the Kit refused to show). */
  constructor(config: DeliveryConfig, manifest: RunManifest, stream: () => ReadStream, jobs: ReadonlyMap<string, JobRecord>, remember: (place: LedgerPlace) => void,
              warn: (message: string) => void = () => {}) {
    this.warn = warn
    this.config = config
    this.manifest = manifest
    this.stream = stream
    this.jobs = jobs
    this.remember = remember
  }

  get issued(): boolean { return this.writer !== undefined }

  async issue({ instance, brief, folder, environment }: DeliveryStart): Promise<void> {
    const { python, seed } = this.config
    const { task, meter, capacity, budget_us, wall_limit_us, physical_cores } = this.manifest
    const constraints = this.config.constraints ?? `At most ${capacity} designs, ${seconds(budget_us)} of optical CPU time, ${seconds(wall_limit_us)} of time and ${physical_cores} CPU cores.`
    this.bridge = await Bridge.start('ledger', python, { cwd: folder, environment })
    const { path } = await this.bridge.call<{ path: string }>('issue', { instance, seed,
      config: { task, arm: ledgerArm(this.manifest), meter, capacity, budget_us, host: HOST_ACTOR, public: { brief, constraints } } })
    const place = { python, folder, environment, ledger: path, owner: instance }
    this.remember(place)
    this.writer = new LedgerWriter(this.bridge, place, this.stream)
  }

  /** Something was recorded. */
  notify(record?: StreamRecord): void {
    if (this.scheduled || this.holders > 0 || this.writer === undefined || this.result !== undefined || isLive(record)) return
    this.scheduled = true
    void sleep(DEBOUNCE_MS, undefined, { ref: false }).then(async () => {
      this.scheduled = false
      // The refusal comes back at the next `enter`, `freeze` or `finish`.
      if (this.holders === 0) await this.alone(() => this.writer!.drain()).catch(() => {})
    })
  }

  /** One after another. */
  private alone<T>(work: () => Promise<T>): Promise<T> {
    const done = this.work.then(work)
    this.work = done.catch(() => {})
    return done
  }

  async enter(): Promise<void> {
    this.holders++
    try { await this.alone(() => this.writer!.drain()) } catch (error) { this.holders--; throw error }
  }

  async leave(): Promise<{ closed: boolean }> {
    this.holders--
    this.notify()
    return { closed: this.writer!.read().events.some(event => event.accepted && event.action === 'close') }
  }

  /** The ledger takes only texts that the record keeps whole, so it can be compared with the run. */
  unusable(texts: { readonly rules: string; readonly explanations: string }): string | undefined {
    for (const [part, text] of Object.entries(texts)) {
      const notes: Notes = {}
      if (scrubText(text, notes) === text) continue
      const line = text.split('\n').find(item => scrubText(item, {}) !== item)?.trim()
      return `The ${part} hold something that is not kept in records: ${Object.keys(notes).join(', ')}.`
        + `${line === undefined ? '' : ` See ${JSON.stringify(line.slice(0, 120))}.`} Write it without file paths, mail addresses, credentials or a "name = value" that looks like one, and ask again.`
    }
    return undefined
  }

  freeze({ review }: { review: string }): Promise<FrozenPackets> {
    return this.alone(async () => {
      await this.writer!.drain()
      const { packets, receipts } = await this.bridge!.call<{ packets: { initial: unknown; disclosure?: unknown }; receipts: Record<string, string> }>(
        'packets', { path: this.writer!.place.ledger, review })
      const sources = new Map([...this.writer!.committed].map(([source, id]) => [id, source]))
      const records = new Map(this.stream().records.filter((item): item is ObservationRecord => item.type === 'event').map(item => [item.source_id, item]))
      const named: Record<string, string> = {}
      const evidence: Record<string, { prescription?: object; conditions?: object }> = {}
      for (const [name, id] of Object.entries(receipts)) {
        const source = sources.get(id)
        if (source === undefined) throw new ObservationError('LEDGER_DIVERGED', 'the ledger shows a result that this run did not report')
        named[name] = source
        const { files, conditions } = this.jobs.get(String(records.get(source)?.args.job)) ?? { files: [] }
        const { project: prescription, refused } = files.length === 0 ? { project: null, refused: [] }
          : await this.bridge!.call<{ project: object | null; refused: string[] }>('neutral', { files })
        // The reviewer is told that a prescription is missing (`omits`); the host's log says why the Kit gave none.
        for (const reason of refused) this.warn(`no prescription for ${name} of job ${String(records.get(source)?.args.job)}: the Kit refused ${reason}`)
        evidence[name] = { ...prescription === null ? {} : { prescription }, ...conditions === undefined ? {} : { conditions } }
      }
      return { ...packets, receipts: named, evidence }
    })
  }

  async finish(): Promise<void> {
    if (this.writer === undefined) return
    try {
      await this.alone(async () => {
        const writer = this.writer!
        let failure: unknown
        await writer.drain().catch((error: unknown) => { failure = error })
        this.result = await writer.summary()
        const out = this.config.export
        // Without a stop there is no final set to export.
        if (out !== undefined && this.result.stop !== null) this.result = { ...this.result, export: await writer.export(out) }
        if (failure !== undefined) throw failure
        const { state, open, membership } = this.result
        if (state !== 'settled') {
          throw new ObservationError('LEDGER_UNSETTLED', open === undefined ? `the ledger and the run differ in ${membership.differences.join(', ')}` : `${open.reason} at ${open.at}`)
        }
      })
    } finally { await this.bridge!.close() }
  }
}
