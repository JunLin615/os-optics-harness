/**
 * Offline reader of recorded runs (docs/run-observation.md).
 *
 *   node cli.ts report FILE                       the run report
 *   node cli.ts stream FILE                       the shared stream, without private content
 *   node cli.ts plan FILE [--ledger LEDGER]       ledger submissions the run supports, and what is still pending
 *   node cli.ts membership FILE --ledger LEDGER [--head ID] [--cuts 50,100] --kit COMMAND [ARG ...]
 *                                                 the membership in force at each CPU cut, through the Kit's replay
 *   node cli.ts sessions RUN_ID START_UTC FILE... the stream of stored Harness Sessions
 *
 * FILE is a recorded stream, a JSON object with `manifest` and `events`, or with `--manifest FILE` a bare NDJSON list of
 * callback events. Nothing is written but standard output.
 */
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { ObservationError, isObject, type StreamRecord } from './contract.ts'
import { ledgerWork, membershipReference, nextSubmission, planSubmissions, reconcile } from './kit-bridge.ts'
import { createObserver, shareRecord } from './observer.ts'
import { foldStream, readRun, type ReadStream } from './replay.ts'
import { report } from './report.ts'
import { observeStored, sessionSource, type SessionEvent, type SessionHeader } from './session-source.ts'

const usage = (): never => { throw new ObservationError('USAGE', 'cli.ts report|stream|plan|membership|sessions, see the head of the file') }
const json = (path: string): unknown => JSON.parse(readFileSync(path, 'utf8'))
const print = (value: unknown): void => { process.stdout.write(JSON.stringify(value, null, 2) + '\n') }
const lines = (records: readonly StreamRecord[]): void => { for (const record of records) process.stdout.write(JSON.stringify(shareRecord(record)) + '\n') }

function membership(run: ReadStream, argv: readonly string[]): void {
  const at = argv.indexOf('--kit')
  const kit = at < 0 ? [] : argv.slice(at + 1)
  const options = at < 0 ? argv : argv.slice(0, at)
  const option = (name: string): string | undefined => (options.includes(name) ? options[options.indexOf(name) + 1] : undefined)
  const ledger = option('--ledger')
  if (!ledger || kit.length === 0) return usage()
  const head = option('--head')
  const done = spawnSync(kit[0]!, [...kit.slice(1), 'node', 'portfolio', 'replay', ledger, ...(head ? ['--head', head] : []),
    '--cuts', ...(option('--cuts') ?? '50,100').split(',')], { encoding: 'utf8', timeout: 120_000, maxBuffer: 256 * 1024 * 1024 })
  if (done.status !== 0) {
    // A Kit without delivery portfolios answers with a usage error. That is no statement about the membership.
    throw new ObservationError(done.status === 4 ? 'LEDGER_REFUSED' : 'KIT_UNSUPPORTED', 'the Kit did not replay this ledger')
  }
  print(membershipReference(JSON.parse(done.stdout), report(foldStream(run)), run.header.budget_us))
}

function sessions(runId: string, startedUtc: string, files: readonly string[]): void {
  const records: StreamRecord[] = []
  const observer = createObserver({ runId, startedUtc, sources: [sessionSource({ signals: true })], record: record => { records.push(record) } })
  const logs = files.map(path => {
    const [header, ...events] = readFileSync(path, 'utf8').split('\n').filter(line => line.trim() !== '').map((line): unknown => JSON.parse(line))
    return { header: header as SessionHeader, events: events as SessionEvent[] }
  })
  observeStored(observer, logs, { startedMs: Date.parse(startedUtc), signals: true })
  observer.end()
  lines(records)
}

export function main([command, file, ...options]: readonly string[]): void {
  if (!file) return usage()
  const rest = [...options]
  if (command === 'sessions') return rest.length < 2 ? usage() : sessions(file, rest[0]!, rest.slice(1))
  const manifest = rest[0] === '--manifest' && rest[1] ? json(rest.splice(0, 2)[1]!) : undefined
  const run = readRun(readFileSync(file, 'utf8'), manifest)
  if (command === 'membership') return membership(run, rest)
  if (command === 'report') return print(report(foldStream(run)))
  if (command === 'stream') return lines([run.header, ...run.records])
  if (command !== 'plan') return usage()
  const ledger = rest[0] === '--ledger' && rest[1] ? json(rest[1]) : undefined
  const plan = planSubmissions(run, ledger === undefined ? {} : ledgerWork(ledger))
  if (ledger === undefined) return print(plan)
  const state = reconcile(plan, ledger)
  print({ ledger_run_id: state.ledgerRunId, committed: Object.fromEntries(state.committed), pending: state.pending, withheld: plan.withheld, ...nextSubmission(state) })
}

export function refuse(error: unknown): void {
  const code = error instanceof ObservationError ? error.code : isObject(error) && typeof error.code === 'string' ? error.code : 'FAILED'
  process.stderr.write(JSON.stringify({ error: { code, message: error instanceof ObservationError ? error.message : 'cannot read this run' } }) + '\n')
  process.exitCode = 1
}

// The same commands are part of the built host plugin, which calls `main` itself.
if (process.argv[1]?.endsWith('cli.ts')) try { main(process.argv.slice(2)) } catch (error) { refuse(error) }
