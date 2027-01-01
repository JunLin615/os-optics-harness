import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { ProjectLeases, SWEEP_MS, installWorkspaceViewer, leaseRequest, type WorkspaceViewerHostContext } from '../../src/workspace-viewer.ts'
import {
  LEASE_TTL_MS, VIEWER_REQUEST_MAX, VIEWER_REQUESTS_REL, VIEWER_REQUESTS_SCHEMA, VIEWER_STATUS_REL, VIEWER_STATUS_SCHEMA, samePlace,
} from '../../src/workspace-viewer-contract.ts'
import { environments, workspace } from '../support/workspaces.ts'

function fixture() {
  const dataDir = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'oso-wv-'))
  let now = 1_000_000
  const registered = new Set<string>(['w1', 'w2', 'w3', 'w4'])
  const leases = new ProjectLeases({ dataDir, now: () => now, windows: false, alive: pid => pid === 4242, registered: id => registered.has(id) })
  const requests = () => {
    const file = join(dataDir, VIEWER_REQUESTS_REL)
    return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) as { schema: string; v: number; workspaces: Array<{ path: string; workspace_id: string }> } : undefined
  }
  const status = (doc: unknown) => {
    mkdirSync(join(dataDir, 'oso', 'run'), { recursive: true })
    writeFileSync(join(dataDir, VIEWER_STATUS_REL), JSON.stringify(doc))
  }
  return { dataDir, leases, requests, status, registered, advance: (ms: number) => { now += ms }, done: () => { rmSync(dataDir, { recursive: true, force: true }) } }
}

test('a lease lists its project for the launcher, newest first, and the last release takes it off', () => {
  const f = fixture()
  try {
    f.leases.want('w1', '/p/one', 'holderAAAA')
    f.advance(10)
    f.leases.want('w2', '/p/two', 'holderAAAA')
    assert.deepEqual(f.requests(), { schema: VIEWER_REQUESTS_SCHEMA, v: 1, workspaces: [{ path: '/p/two', workspace_id: 'w2' }, { path: '/p/one', workspace_id: 'w1' }] })
    f.leases.want('w1', '/p/one', 'holderBBBB') // a second window shows it too
    f.leases.release('/p/one', 'holderAAAA')
    assert.equal(f.leases.listed('/p/one'), true) // the other window still holds it
    f.leases.release('/p/one', 'holderBBBB')
    f.leases.release('/p/two', 'holderAAAA')
    assert.equal(f.requests(), undefined) // nothing listed: no file
  } finally { f.done() }
})

test('a lease nobody renews ends, and so does one whose workspace left the list', () => {
  const f = fixture()
  try {
    f.leases.want('w1', '/p/one', 'holderAAAA')
    f.leases.want('w2', '/p/two', 'holderAAAA')
    f.advance(LEASE_TTL_MS - 1)
    f.leases.want('w2', '/p/two', 'holderAAAA') // renewed
    f.advance(1)
    f.leases.sweep()
    assert.deepEqual(f.leases.list(), ['/p/two'])
    f.registered.delete('w2')
    f.leases.sweep()
    assert.deepEqual(f.leases.list(), [])
  } finally { f.done() }
})

test('at most VIEWER_REQUEST_MAX projects are listed: the least recently renewed one leaves', () => {
  const f = fixture()
  try {
    for (let i = 1; i <= VIEWER_REQUEST_MAX + 1; i++) { f.leases.want(`w${i}`, `/p/${i}`, 'holderAAAA'); f.advance(10) }
    assert.equal(f.requests()!.workspaces.length, VIEWER_REQUEST_MAX)
    assert.equal(f.leases.listed('/p/1'), false)
  } finally { f.done() }
})

test('the answer says what the running launcher reports, and "none" without one', () => {
  const f = fixture()
  try {
    assert.deepEqual(f.leases.answer('/p/one'), { service: 'none' })
    f.leases.want('w1', '/p/one', 'holderAAAA')
    f.status({ schema: VIEWER_STATUS_SCHEMA, v: 1, pid: 4242, startup: '/data/workspace', workspaces: [] })
    assert.deepEqual(f.leases.answer('/p/one'), { service: 'running', state: 'requested' })
    assert.deepEqual(f.leases.answer('/data/workspace'), { service: 'running', state: 'startup' })
    f.status({ schema: VIEWER_STATUS_SCHEMA, v: 1, pid: 4242, workspaces: [{ path: '/p/one', state: 'off', code: 'EMBED_ENDPOINT_UNPROTECTED', reason: 'the parent folder /p belongs to another user' }] })
    assert.deepEqual(f.leases.answer('/p/one'), { service: 'running', state: 'off', code: 'EMBED_ENDPOINT_UNPROTECTED', reason: 'the parent folder /p belongs to another user' })
    f.status({ schema: VIEWER_STATUS_SCHEMA, v: 1, pid: 99, workspaces: [{ path: '/p/one', state: 'running' }] }) // a launcher that is gone
    assert.deepEqual(f.leases.answer('/p/one'), { service: 'none' })
    f.status({ schema: 'other', v: 1, pid: 4242, workspaces: [] })
    assert.deepEqual(f.leases.answer('/p/one'), { service: 'none' })
  } finally { f.done() }
})

test('a retry keeps a project the launcher gave up on off the list until the launcher dropped it', () => {
  const f = fixture()
  const launcher = (...workspaces: unknown[]) => { f.status({ schema: VIEWER_STATUS_SCHEMA, v: 1, pid: 4242, startup: null, workspaces }) }
  const failed = { path: '/p/one', state: 'failed', code: 'VIEWER_FAILED' }
  try {
    launcher()
    f.leases.want('w1', '/p/one', 'holderAAAA')
    f.leases.want('w1', '/p/one', 'holderBBBB') // a second window shows it too
    f.leases.want('w2', '/p/two', 'holderAAAA')
    launcher({ path: '/p/one', state: 'starting' }, { path: '/p/two', state: 'running' })
    f.leases.retry('w1', '/p/one', 'holderAAAA') // still being tried: nothing changes
    assert.equal(f.leases.listed('/p/one'), true)
    launcher(failed, { path: '/p/two', state: 'running' })
    f.leases.want('w1', '/p/one', 'holderAAAA') // a renewal is not a retry
    assert.equal(f.leases.answer('/p/one').state, 'failed')
    f.leases.retry('w1', '/p/one', 'holderAAAA')
    assert.deepEqual(f.requests()!.workspaces.map(w => w.path), ['/p/two'])
    assert.deepEqual(f.leases.answer('/p/one'), { service: 'running', state: 'requested' })
    f.leases.want('w1', '/p/one', 'holderBBBB') // the launcher has not looked yet, whoever renews
    assert.equal(f.leases.listed('/p/one'), false)
    launcher({ path: '/p/two', state: 'running' })
    f.leases.want('w1', '/p/one', 'holderAAAA')
    assert.deepEqual(f.requests()!.workspaces.map(w => w.path).sort(), ['/p/one', '/p/two'])
    assert.equal(f.leases.answer('/p/one').state, 'requested')
  } finally { f.done() }
})

test('Chat Only and back at once does not return to the launcher\'s old failure; a lease given back meanwhile ends', () => {
  const f = fixture()
  const launcher = (...workspaces: unknown[]) => { f.status({ schema: VIEWER_STATUS_SCHEMA, v: 1, pid: 4242, startup: null, workspaces }) }
  try {
    f.leases.want('w1', '/p/one', 'holderAAAA')
    launcher({ path: '/p/one', state: 'failed' })
    f.leases.release('/p/one', 'holderAAAA')
    f.leases.want('w1', '/p/one', 'holderAAAA') // the launcher has not looked in between
    assert.equal(f.requests(), undefined)
    assert.equal(f.leases.answer('/p/one').state, 'requested')
    f.leases.release('/p/one', 'holderAAAA')
    launcher()
    f.leases.sweep()
    assert.equal(f.requests(), undefined)
    f.leases.want('w1', '/p/one', 'holderAAAA')
    assert.equal(f.leases.listed('/p/one'), true)
  } finally { f.done() }
})

test('a refreshed Host adopts the list, and its adopted leases end unless renewed', () => {
  const f = fixture()
  try {
    f.leases.want('w1', '/p/one', 'holderAAAA')
    let now = 2_000_000
    const next = new ProjectLeases({ dataDir: f.dataDir, now: () => now, windows: false })
    next.adopt()
    assert.deepEqual(next.list(), ['/p/one'])
    now += LEASE_TTL_MS
    next.sweep()
    assert.deepEqual(next.list(), [])
    assert.equal(f.requests(), undefined)
  } finally { f.done() }
})

test('a Host that adopted an earlier start\'s list writes it again once the new launcher cleared it', () => {
  const f = fixture()
  try {
    f.leases.want('w1', '/p/one', 'holderAAAA') // the earlier start's list, left by a launcher that was killed
    const next = new ProjectLeases({ dataDir: f.dataDir, now: () => 3_000_000, windows: false })
    next.adopt()
    rmSync(join(f.dataDir, VIEWER_REQUESTS_REL)) // the new launcher clears it (ProjectViewers) after the Host started
    next.want('w1', '/p/one', 'holderBBBB') // the window leases the same project: same list text
    assert.deepEqual(f.requests()!.workspaces, [{ path: '/p/one', workspace_id: 'w1' }])
    next.release('/p/one', 'holderBBBB')
    next.release('/p/one', 'adopted')
    assert.equal(f.requests(), undefined)
  } finally { f.done() }
})

test('the OS Optics workspace never takes a project slot: it keeps the launcher\'s own Viewer', async () => {
  const f = fixture()
  try {
    f.status({ schema: VIEWER_STATUS_SCHEMA, v: 1, pid: 4242, startup: resolve('/data/workspace'), workspaces: [] })
    const registry = { environments, get: () => undefined, resolveByPath: async (path: string) => workspace(path === resolve('/data/workspace') ? 'w0' : 'w1', path) }
    const post = (path: string) => new Request('http://h/api/os-optics.workspace-viewer', { method: 'POST', body: JSON.stringify({ workspace_path: path, holder: 'holderAAAA', want: true }) })
    const response = await leaseRequest(f.leases, registry, post(resolve('/data/workspace')))
    assert.deepEqual(await response.json(), { service: 'running', state: 'startup' })
    assert.equal(f.requests(), undefined)
    await leaseRequest(f.leases, registry, post(resolve('/p/one')))
    assert.deepEqual(f.requests()!.workspaces, [{ path: resolve('/p/one'), workspace_id: 'w1' }])
  } finally { f.done() }
})

test('Windows folders compare in any letter case and with either separator', () => {
  assert.equal(samePlace('C:\\Users\\me\\Proj', 'c:/users/me/proj/', true), true)
  assert.equal(samePlace('/home/me/Proj', '/home/me/proj', false), false)
  const leases = new ProjectLeases({ dataDir: undefined, windows: true })
  leases.want('w1', 'C:\\Users\\me\\Proj', 'holderAAAA')
  assert.equal(leases.listed('c:\\users\\ME\\proj'), true)
})

test('the route lists only a folder of the runtime\'s workspace list, by that record\'s own folder and id', async () => {
  const f = fixture()
  try {
    const registry = {
      environments,
      get: () => undefined,
      resolveByPath: async (path: string) => {
        if (path === resolve('/p/missing')) throw new Error('ENOENT')
        return resolve(path) === resolve('/p/one') ? workspace('w1', resolve('/p/one')) : undefined
      },
    }
    const post = (body: unknown) => new Request('http://h/api/os-optics.workspace-viewer', { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body) })
    let response = await leaseRequest(f.leases, registry, post({ workspace_path: '/p/one/', holder: 'holderAAAA', want: true, workspace_id: 'other' }))
    assert.equal(response.status, 200)
    assert.deepEqual((await response.json() as { service: string }).service, 'none')
    assert.deepEqual(f.requests()!.workspaces, [{ path: resolve('/p/one'), workspace_id: 'w1' }]) // the record's spelling and id
    for (const unknown of ['/etc', '/p/missing']) {
      response = await leaseRequest(f.leases, registry, post({ workspace_path: unknown, holder: 'holderAAAA', want: true }))
      assert.equal(response.status, 404)
    }
    for (const bad of ['not json', { workspace_path: '/p/one', holder: 'x', want: true }, { workspace_path: '/p/one', holder: 'holderAAAA' },
      { workspace_path: 1, holder: 'holderAAAA', want: true }, { workspace_path: 'p/one', holder: 'holderAAAA', want: true }]) {
      assert.equal((await leaseRequest(f.leases, registry, post(bad))).status, 400)
    }
    assert.equal((await leaseRequest(f.leases, undefined, post({ workspace_path: '/p/one', holder: 'holderAAAA', want: true }))).status, 409)
    assert.deepEqual(f.requests()!.workspaces, [{ path: resolve('/p/one'), workspace_id: 'w1' }])
    response = await leaseRequest(f.leases, registry, post({ workspace_path: '/p/one', holder: 'holderAAAA', want: false }))
    assert.equal(response.status, 200)
    assert.equal(f.requests(), undefined)
  } finally { f.done() }
})

test('a project folder that is gone, or that lost its designs, is said and not listed; it is listed again once it is back', async () => {
  const f = fixture()
  try {
    const one = { ...workspace('w1', resolve('/p/one')), path: resolve('/p/one') }
    let there = true
    let holds = true
    const registry = {
      environments,
      get: () => one,
      resolveByPath: async (path: string) => {
        if (!there) throw new Error('ENOENT')
        return resolve(path) === one.path ? one : undefined
      },
      list: () => [one],
    }
    const ask = async (path = one.path, want = true): Promise<{ status: number; body: Record<string, unknown> }> => {
      const response = await leaseRequest(f.leases, registry, new Request('http://h/api/os-optics.workspace-viewer',
        { method: 'POST', body: JSON.stringify({ workspace_path: path, holder: 'holderAAAA', want }) }), () => !holds)
      return { status: response.status, body: await response.json() as Record<string, unknown> }
    }
    f.status({ schema: VIEWER_STATUS_SCHEMA, v: 1, pid: 4242, startup: resolve('/data/workspace'), workspaces: [] })
    const missing = { status: 200, body: { service: 'running', state: 'refused', code: 'PROJECT_MISSING' } }
    assert.equal((await ask()).body.state, 'requested')
    there = false // the drive is away: its running Viewer ends too
    assert.deepEqual(await ask(), missing)
    assert.equal(f.requests(), undefined)
    assert.equal((await ask(resolve('/p/other'))).status, 404) // never a workspace here
    there = true
    holds = false // the runtime made the folder again, empty
    assert.deepEqual(await ask(), missing)
    assert.equal(f.requests(), undefined)
    holds = true
    assert.equal((await ask()).body.state, 'requested')
    assert.deepEqual(f.requests()!.workspaces, [{ path: one.path, workspace_id: 'w1' }])
    there = false
    assert.equal((await ask(one.path, false)).status, 200) // a window that closes gives its lease back all the same
    assert.equal(f.requests(), undefined)
  } finally { f.done() }
})

test('a sweep that cannot write the list is reported and ends neither the Host nor the sweeps', (t) => {
  const f = fixture()
  t.mock.timers.enable({ apis: ['setInterval', 'Date'] })
  const warnings: string[] = []
  const stops: Array<() => void> = []
  const ctx: WorkspaceViewerHostContext = { inject: () => undefined, effect: (execute) => { stops.push(execute()) }, logger: { warn: (m) => { warnings.push(m) } } }
  try {
    const leases = installWorkspaceViewer(ctx, { OS_OPTICS_DATA_DIR: f.dataDir })
    leases.want('w1', resolve('/p/one'), 'holderAAAA')
    // Something took the folder's place: the next write fails.
    const folder = join(f.dataDir, 'oso')
    rmSync(folder, { recursive: true })
    writeFileSync(folder, '')
    t.mock.timers.tick(SWEEP_MS)
    assert.equal(warnings.length, 1)
    rmSync(folder)
    t.mock.timers.tick(SWEEP_MS)
    assert.equal(warnings.length, 1)
    assert.ok(existsSync(join(f.dataDir, VIEWER_REQUESTS_REL)), 'the list is back')
  } finally {
    for (const stop of stops) stop()
    f.done()
  }
})
