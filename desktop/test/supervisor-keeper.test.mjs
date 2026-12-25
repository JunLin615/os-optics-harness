/**
 * The launcher starts again when it ends while the app runs (patch 30, apps/desktop/src/oso-supervisor-keeper.ts), run
 * from the series with stand-in supervisors; with the applied tree the main-process wiring is checked.
 */
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import { appliedTree, seriesNewFile, temporaryDirectory, treeSkip } from './support.mjs'

const skip = process.features.typescript ? false : 'this Node runs no TypeScript (needs type stripping, Node 22.18+ or 23.6+)'

async function keeperModule(t) {
  const directory = temporaryDirectory(t, 'oso-desktop-keeper-')
  writeFileSync(join(directory, 'oso-supervisor-keeper.ts'), seriesNewFile('apps/desktop/src/oso-supervisor-keeper.ts'))
  return import(pathToFileURL(join(directory, 'oso-supervisor-keeper.ts')).href)
}

/** A stand-in OsoSupervisor whose launcher ends when the test says so. */
class StandIn {
  constructor(name, dataDir) {
    this.name = name
    this.ready = { data_dir: dataDir, env: { FROM: name } }
    this.stops = 0
    this.exited = new Promise((resolve) => { this.end = resolve })
  }
  onRelaunch(listener) { this.listener = listener }
  stop() { this.stops++; this.end(); return this.exited }
}

const settle = () => new Promise((resolve) => { setTimeout(resolve, 20) })

/** @returns a keeper over `first`, its log, and the launchers it started. */
async function keeperOf(t, start, options = {}) {
  const { OsoSupervisorKeeper } = await keeperModule(t)
  const data = temporaryDirectory(t, 'oso-desktop-data-')
  const first = new StandIn('first', data)
  const started = []
  const log = []
  const keeper = new OsoSupervisorKeeper(first, {
    start: () => { const next = new StandIn(`start ${String(started.length + 1)}`, data); started.push(next); return start?.(next) ?? Promise.resolve(next) },
    retryMs: [1, 1, 1], log: message => { log.push(message) }, ...options,
  })
  return { keeper, first, started, log, data }
}

test('a launcher that ends while the app runs is started again, and again; its relaunch requests still arrive', { skip }, async (t) => {
  const { keeper, first, started } = await keeperOf(t, undefined, { healthyMs: 0 })
  const requests = []
  keeper.onRelaunch((request) => { requests.push(request.reason) })
  first.listener({ reason: 'one' })
  for (let count = 1; count <= 5; count++) {
    (started.at(-1) ?? first).end()
    await settle()
    assert.equal(started.length, count, 'healthy runs in between never use the attempts up')
  }
  started.at(-1).listener({ reason: 'two' })
  assert.deepEqual(requests, ['one', 'two'])
  assert.equal(keeper.ready.env.FROM, 'first', 'the Host keeps the first start\'s environment')
  await keeper.stop()
  await settle()
  assert.equal(started.at(-1).stops, 1, 'the quit stops the launcher that runs now')
  assert.equal(started.length, 5, 'and starts none')
})

test('a launcher that keeps ending or cannot start is given up after the last pause', { skip }, async (t) => {
  let turn = 0
  const { first, started, log } = await keeperOf(t, (next) => {
    if (++turn === 1) return Promise.reject(new Error('no Python'))
    next.end()
    return Promise.resolve(next)
  })
  first.end()
  await settle()
  await settle()
  assert.equal(started.length, 3)
  assert.match(log.join('\n'), /no Python/u)
  assert.match(log.at(-1), /until the app restarts/u)
})

test('a quit during the pause starts nothing; one during a start waits and stops that launcher', { skip }, async (t) => {
  const paused = await keeperOf(t, undefined, { retryMs: [60_000] })
  paused.first.end()
  await settle()
  await paused.keeper.stop()
  assert.equal(paused.started.length, 0)

  let ready
  const starting = await keeperOf(t, next => new Promise((resolve) => { ready = () => { resolve(next) } }))
  starting.first.end()
  await settle()
  assert.equal(starting.started.length, 1)
  const stopped = starting.keeper.stop()
  ready()
  await stopped
  assert.equal(starting.started[0].stops, 1)
})

test('a quit waits for the launcher that starts now, also when the one before ended at once', { skip }, async (t) => {
  let ready
  const { keeper, first, started } = await keeperOf(t, (next) => {
    if (started.length === 1) { next.end(); return Promise.resolve(next) }
    return new Promise((resolve) => { ready = () => { resolve(next) } })
  })
  first.end()
  await settle()
  assert.equal(started.length, 2)
  const stopped = keeper.stop()
  ready()
  await stopped
  assert.equal(started[1].stops, 1)
})

test('a launcher that hangs while starting does not hold the quit', { skip }, async (t) => {
  const { keeper, first, started } = await keeperOf(t, () => new Promise(() => {}), { startWaitMs: 1 })
  first.end()
  await settle()
  assert.equal(started.length, 1)
  let stopped = false
  void keeper.stop().then(() => { stopped = true })
  await settle()
  assert.equal(stopped, true)
})

test('with an import pending the launcher stays off: it would import under the running Host', { skip }, async (t) => {
  const { first, started, data, log } = await keeperOf(t)
  mkdirSync(join(data, 'oso', 'run'), { recursive: true })
  writeFileSync(join(data, 'oso', 'run', 'import-request.json'), '{}')
  first.end()
  await settle()
  assert.equal(started.length, 0)
  assert.match(log.at(-1), /import pending/u)
})

test('the app keeps its launcher through the keeper', { skip: treeSkip }, () => {
  const main = readFileSync(join(appliedTree, 'apps', 'desktop', 'src', 'main.ts'), 'utf8')
  assert.match(main, /const oso = new OsoSupervisorKeeper\(firstSupervisor, \{ start: startSupervisor,/u)
  assert.match(main, /const supervisorStart = startSupervisor\(\)/u)
  assert.equal(main.match(/OsoSupervisor\.start\(/gu)?.length, 1, 'every launcher starts the same way')
})
