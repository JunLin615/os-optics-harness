// A plugin of a managed run (`osOpticsRunControl`) for tests: it writes every event to a file and runs synthetic
// numerical jobs. Nothing is computed and no CPU time is measured; the counters are fixed numbers.
//
// The job's command is `synthetic MODE [MS]`: `ok` succeeds after MS, `transient` fails once without a result and then
// succeeds, `fail` fails, `loose` returns readings in a receipt that is not reconciled, `rewind` sends a counter that
// goes backwards, `silent` never returns, not even when it is told to stop, and keeps a program running for MS.
//
// With `delivery` it also stands in for the keeper of a delivery ledger: it writes what it is asked for to that file.
import { spawn } from 'node:child_process'
import { appendFileSync, existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

export const name = 'run-probe'
export const inject = ['osOpticsRunControl']

export function apply(ctx, config) {
  const control = ctx.osOpticsRunControl
  if (config.events) control.observe(event => { appendFileSync(config.events, JSON.stringify(event) + '\n') })
  if (config.rejects) control.observe(async event => { if (event.action === config.rejects) throw new Error('the sink failed') })
  if (config.meter) control.provideNumerical(syntheticProvider(config.jobs))
  if (config.delivery) control.provideDelivery(syntheticDelivery(control, config.delivery, config.refuses))
}

/** The delivery counts as closed once the test's `os-optics-kit` has run `node portfolio close`. */
function syntheticDelivery(control, file, refuses) {
  let last
  let workspace
  control.observe(event => { last = event.action })
  const log = (step, more = {}) => { appendFileSync(file, JSON.stringify({ step, after: last ?? null, ...more }) + '\n') }
  return {
    name: 'synthetic-delivery',
    async issue(start) {
      if (refuses) throw new Error(refuses)
      workspace = start.environment.DSH_OSO_DESIGN_WORKSPACE
      log('issue', { start })
    },
    async enter() { log('enter') },
    async leave() {
      const calls = join(workspace, '.oso-shim/kit.jsonl')
      const closed = existsSync(calls) && readFileSync(calls, 'utf8').includes('"portfolio","close"')
      log('leave', { closed })
      return { closed }
    },
    async finish() { log('finish') },
  }
}

/** @param {string} [jobs] - a file that gets the folder of every job, one line each. */
export function syntheticProvider(jobs) {
  let executions = 0
  return {
    name: 'synthetic', meter: 'synthetic',
    async run(request, { signal, onReceipt }) {
      if (jobs) appendFileSync(jobs, JSON.stringify({ job: request.job, cwd: request.cwd, inputs: request.inputs, environment: request.environment }) + '\n')
      const [, mode = 'ok', ms = '0'] = request.argv
      const base = {
        run_id: request.run_id, job: request.job, attempt: request.attempt, execution: `exec-${++executions}`,
        input_sha256: request.input_sha256, verified: true, started_us: request.now_us,
      }
      const running = { ...base, status: 'running', user_us: 20000, system_us: 4000, wall_us: 1000 }
      onReceipt(running)
      if (mode === 'silent') {
        spawn(process.execPath, ['-e', `setTimeout(() => {}, ${Number(ms)})`], { stdio: 'ignore' })
        return new Promise(() => {})
      }
      if (mode === 'rewind') onReceipt({ ...running, user_us: 10000 })
      await new Promise(resolve => {
        const timer = setTimeout(resolve, Number(ms))
        signal.addEventListener('abort', () => { clearTimeout(timer); resolve() }, { once: true })
        if (signal.aborted) { clearTimeout(timer); resolve() }
      })
      const end = { ...base, user_us: 30000, system_us: 5000, wall_us: 1000 + Number(ms) * 1000, reconciled: true }
      if (signal.aborted) return { receipt: { ...end, status: 'cancelled' } }
      if (mode === 'transient' && request.attempt === 1) return { receipt: { ...end, status: 'transient' } }
      if (mode === 'fail') return { receipt: { ...end, status: 'failed' } }
      return {
        receipt: {
          ...end, ...(mode === 'loose' ? { reconciled: false } : {}), status: 'succeeded', result_sha256: 'b'.repeat(64),
          measurements: [{ quantity: 'mtf', unit: '1', value: 0.41 + executions / 100, field: 0, axis: 'radial' }],
        },
        output: `finished ${request.job}`,
      }
    },
  }
}
