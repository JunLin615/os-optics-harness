/**
 * The host's side of a managed run, in one plugin: it records the run, runs and measures its numerical jobs with the OS
 * Optics Kit, keeps the Kit's delivery ledger and takes the review packets from it. Nothing loads it by default. The
 * launcher adds a profile row (docs/run-observation.md). The same file reads a recorded run on the command line.
 */
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { DeliveryProvider, NumericalProvider, ReviewPacketProvider, RunManifest } from '../team-control/contract.ts'
import { main as readerMain, refuse } from '../run-observation/cli.ts'
import { ObservationError, isObject, type StreamHeader, type StreamRecord } from '../run-observation/contract.ts'
import { ndjsonFile, shareRecord } from '../run-observation/observer.ts'
import { CONTROL, startRecording, type ObservationHost } from '../run-observation/plugin.ts'
import { readRun, type ReadStream } from '../run-observation/replay.ts'
import type { RunReport } from '../run-observation/report.ts'
import { Bridge } from './bridge.ts'
import { KitLedger, LedgerWriter, type DeliveryConfig, type LedgerPlace, type LedgerSummary } from './ledger.ts'
import { BOUNDARIES, KitMeter, type NumericalConfig } from './numerical.ts'

export const name = 'os-optics-run-host'

export interface Config {
  readonly observation: {
    /** Absolute path of a new file for the shared stream: no message text, tool input or output. */
    readonly stream: string
    /** Absolute path of a new private file for the stream with that content. A writer that was interrupted needs it. */
    readonly local?: string
    /** Absolute path of a new file for the report, written when the process exits. */
    readonly report: string
  }
  readonly numerical?: NumericalConfig
  /** Needs `numerical`: the ledger charges what the meter measured. */
  readonly delivery?: DeliveryConfig
}

/** The report of a run with the state of its ledger. */
export interface HostReport extends RunReport {
  /** Null when no meter was connected. `boundaries` and `coverage` say how strictly the jobs were contained and measured. */
  readonly numerical: { readonly boundaries: readonly string[]; readonly coverage: readonly string[] } | null
  /** Null when no ledger was kept. `interrupted` when the run did not get to its last event. */
  readonly delivery: LedgerSummary | { readonly state: 'interrupted' | 'refused' } | null
}

/** The run's service, as far as this plugin uses it. */
interface Control {
  readonly manifest: RunManifest
  provideNumerical(provider: NumericalProvider): void
  provideReviewPackets(provider: ReviewPacketProvider): void
  provideDelivery(provider: DeliveryProvider): void
  refuse(error: Error): void
}

/** Record of the ledger's place, in the meter's private folder. */
export const PLACE_FILE = 'delivery.json'
const NAMED: Readonly<Record<string, readonly [required: readonly string[], optional: readonly string[]]>> = Object.freeze({
  observation: [['stream', 'report'], ['local']], numerical: [['python', 'state'], ['boundary', 'accept', 'cgroup']],
  delivery: [['python', 'seed'], ['export', 'constraints']],
})
const NEW = ['observation.stream', 'observation.local', 'observation.report', 'numerical.state', 'delivery.export']
const TEXT = ['numerical.boundary', 'numerical.accept', 'delivery.constraints']

/** Refuse a configuration that could only fail later, when the run has already spent something. */
export function checkConfig(config: unknown): Config {
  const bad = (why: string): never => { throw new ObservationError('CONFIG_INVALID', why) }
  if (!isObject(config) || !isObject(config.observation)) return bad('expected `observation` with `stream` and `report`')
  for (const [part, value] of Object.entries(config)) {
    const names = NAMED[part] ?? bad(`unknown part ${part}`)
    if (!isObject(value)) return bad(`${part} must be an object`)
    for (const key of names[0]) if (value[key] === undefined) bad(`${part}.${key} is missing`)
    for (const [key, item] of Object.entries(value)) {
      const path = `${part}.${key}`
      if (!names.flat().includes(key)) bad(`unknown setting ${path}`)
      if (TEXT.includes(path)) continue
      if (typeof item !== 'string' || !isAbsolute(item)) return bad(`${path} must be an absolute path`)
      if (NEW.includes(path) && existsSync(item)) bad(`${path} exists already`)
    }
  }
  const { numerical, delivery } = config as unknown as Config
  if (numerical?.boundary !== undefined && !['auto', ...BOUNDARIES].includes(numerical.boundary)) bad('unknown numerical.boundary')
  if (numerical?.accept !== undefined && !(Array.isArray(numerical.accept) && numerical.accept.every(item => BOUNDARIES.includes(item)))) bad('numerical.accept lists boundaries')
  if (delivery !== undefined && numerical === undefined) bad('delivery needs numerical')
  if (delivery?.constraints !== undefined && (typeof delivery.constraints !== 'string' || delivery.constraints.trim() === '')) bad('delivery.constraints must be a text')
  return config as unknown as Config
}

export function apply(ctx: ObservationHost & { get?(service: string): unknown }, value: unknown): void {
  const warn = (error: unknown): void => { process.stderr.write(`[${name}] ${describe(error)}\n`) }
  const connect = (use: (control: Control) => void): void => { ctx.inject([CONTROL], scope => { use(scope[CONTROL] as unknown as Control) }) }
  let config: Config
  let files: { shared: ReturnType<typeof ndjsonFile>; local?: ReturnType<typeof ndjsonFile> }
  try {
    config = checkConfig(value)
    const { stream, local } = config.observation
    if (config.numerical) mkdirSync(config.numerical.state, { recursive: true, mode: 0o700 })
    files = { shared: ndjsonFile(stream), ...local === undefined ? {} : { local: ndjsonFile(local) } }
  } catch (error) {
    // A run that was meant to be recorded and measured must not start without it.
    warn(error)
    return connect((control) => { control.refuse(error as Error) })
  }

  let header: StreamHeader | undefined
  const records: StreamRecord[] = []
  let control: Control | undefined
  let meter: KitMeter | undefined
  let ledger: KitLedger | undefined
  connect((found) => {
    control = found
    const { numerical, delivery } = config
    if (numerical === undefined) return
    if (found.manifest.meter !== 'host') return found.refuse(new ObservationError('CONFIG_INVALID', `numerical needs a run with meter "host", and this one has "${found.manifest.meter}"`))
    meter = new KitMeter(numerical, found.manifest, () => ctx.get?.('sandbox') !== undefined
      && !['danger-full-access', undefined].includes((ctx.get('sandboxPolicy') as { defaultMode?: string } | undefined)?.defaultMode))
    found.provideNumerical(meter)
    if (delivery === undefined) return
    const stream = (): ReadStream => {
      if (header === undefined) throw new ObservationError('STREAM_MISSING', 'this run is not recorded')
      return { header, records }
    }
    ledger = new KitLedger(delivery, found.manifest, stream, meter.records, (place) => {
      writeFileSync(join(numerical.state, PLACE_FILE), JSON.stringify(place), { flag: 'wx', mode: 0o600 })
    }, (message) => { process.stderr.write(`[${name}] ${message}\n`) })
    found.provideDelivery(ledger)
    found.provideReviewPackets(ledger)
  })
  startRecording(ctx, true, () => {
    if (control === undefined) throw new ObservationError('RUN_ABSENT', 'this is no managed run')
    const { manifest } = control
    return {
      runId: manifest.run_id, manifest: manifest as never,
      write(record) {
        if (record.type === 'run') header = record
        else records.push(record)
        files.local?.write(record)
        files.shared.write(shareRecord(record))
        ledger?.notify(record)
      },
      close(report) {
        files.local?.close()
        files.shared.close()
        const whole: HostReport = { ...report, numerical: meter?.quality ?? null, delivery: ledger === undefined ? null : ledger.result ?? { state: ledger.issued ? 'interrupted' : 'refused' } }
        writeFileSync(config.observation.report, JSON.stringify(whole, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
      },
    }
  }, warn)
  // The meter settles what a provider call left behind. The host exits at the latest a moment after the run.
  ctx.effect(() => () => { void meter?.close() })
}

const describe = (error: unknown): string => {
  const code = isObject(error) && typeof error.code === 'string' ? error.code : 'FAILED'
  return `${code}: ${error instanceof Error ? error.message : 'unknown error'}`
}

const USAGE = `node os-optics-run-host.mjs report STREAM
node os-optics-run-host.mjs reconcile LOCAL_STREAM NUMERICAL_STATE [--export FOLDER]
node os-optics-run-host.mjs stream|plan|membership ...`

/** Go on with the ledger of a run whose host was interrupted: write what its private stream still supports, and say what is missing. */
export async function resume(local: string, state: string, out?: string): Promise<LedgerSummary> {
  const place = JSON.parse(readFileSync(join(state, PLACE_FILE), 'utf8')) as LedgerPlace
  const run = readRun(readFileSync(local, 'utf8'))
  if (run.header.tier !== 'local') throw new ObservationError('STREAM_INVALID', 'the shared stream lacks what the ledger needs')
  const bridge = await Bridge.start('ledger', place.python, { cwd: place.folder, environment: place.environment })
  try {
    const writer = new LedgerWriter(bridge, place, () => run)
    await writer.drain()
    const summary = await writer.summary()
    return out === undefined || summary.stop === null ? summary : { ...summary, export: await writer.export(out) }
  } finally { await bridge.close() }
}

async function command(argv: readonly string[]): Promise<void> {
  const [verb, ...rest] = argv
  if (verb !== 'reconcile') return verb === undefined || verb === '--help' ? void process.stdout.write(USAGE + '\n') : readerMain(argv)
  const [local, state, flag, out] = rest
  if (local === undefined || state === undefined || (flag !== undefined && (flag !== '--export' || out === undefined))) throw new ObservationError('USAGE', USAGE)
  const summary = await resume(local, state, out)
  process.stdout.write(JSON.stringify(summary, null, 2) + '\n')
  if (summary.state !== 'settled') process.exitCode = 1
}

if (process.argv[1] !== undefined && existsSync(process.argv[1]) && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  command(process.argv.slice(2)).catch(refuse)
}
