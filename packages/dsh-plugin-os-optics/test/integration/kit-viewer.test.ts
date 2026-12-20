/**
 * Integration with the real Kit Viewer (`os-optics-kit view --embed`, kit#143)
 * and the real ui.layout writer (`os-optics-kit node layout`).
 *
 * The Kit is found through the environment, so CI and a developer can point
 * at a checkout without installing anything:
 *
 *   OS_OPTICS_KIT_PYTHON      Python interpreter (default: python3)
 *   OS_OPTICS_KIT_PYTHONPATH  PYTHONPATH that makes `os_optics_kit` importable
 *                             (for a checkout: <kit>/tools)
 *   OS_OPTICS_KIT_PROJECT     a native Project JSON to view (default: the
 *                             checkout's cases/detector-measurements/project.json)
 *
 * Each part skips, saying why, when the Kit there cannot do it (no Python, no
 * `view --embed` before kit#162, no `node layout`).
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, openSync, readSync, closeSync, fstatSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { parseViewerEndpoint } from '../../src/client/viewer-endpoint.ts'
import { newNonce } from '../../src/client/viewer-auth.ts'
import { ViewerPool } from '../../src/client/viewer-pool.ts'
import { EVENTS_PATH, LayoutFollower, LayoutTail, type TailFiles } from '../../src/client/layout-events.ts'
import { selectMessage, type ChatMode } from '../../src/client/viewer-protocol.ts'

const PYTHON = process.env.OS_OPTICS_KIT_PYTHON ?? 'python3'
const env = { ...process.env, ...(process.env.OS_OPTICS_KIT_PYTHONPATH === undefined ? {} : { PYTHONPATH: process.env.OS_OPTICS_KIT_PYTHONPATH }) }

function kit(args: string[], cwd?: string) {
  return spawnSync(PYTHON, ['-m', 'os_optics_kit', ...args], { env, cwd, encoding: 'utf8', timeout: 60_000 })
}

/** Why the real Kit Viewer cannot be used here, or undefined when it can. */
function viewerUnavailable(): string | undefined {
  const help = kit(['view', '--help'])
  if (help.error !== undefined) return `no Kit Python (${PYTHON}): ${help.error.message}`
  if (help.status !== 0) return 'os_optics_kit is not importable (set OS_OPTICS_KIT_PYTHONPATH)'
  if (!help.stdout.includes('--embed')) return 'this Kit has no `view --embed` (kit#143, PR #162 not merged in it)'
  if (projectFile() === undefined) return 'no Project JSON to view (set OS_OPTICS_KIT_PROJECT)'
  return undefined
}

function layoutUnavailable(): string | undefined {
  const help = kit(['node', 'layout', '--help'])
  if (help.error !== undefined) return `no Kit Python (${PYTHON}): ${help.error.message}`
  if (help.status !== 0) return 'this Kit has no `node layout` writer'
  return undefined
}

function projectFile(): string | undefined {
  if (process.env.OS_OPTICS_KIT_PROJECT !== undefined) return process.env.OS_OPTICS_KIT_PROJECT
  const where = spawnSync(PYTHON, ['-c', 'import os_optics_kit, pathlib; print(pathlib.Path(os_optics_kit.__file__).resolve().parents[2])'], { env, encoding: 'utf8' })
  if (where.status !== 0) return undefined
  const candidate = join(where.stdout.trim(), 'cases', 'detector-measurements', 'project.json')
  return existsSync(candidate) ? candidate : undefined
}

/** Start `view --embed` in a fresh workspace; resolves with its READY record. */
async function startViewer(workspace: string, parentOrigin: string): Promise<{ proc: ChildProcess; ready: Record<string, any> }> {
  copyFileSync(projectFile()!, join(workspace, 'p.json'))
  const proc = spawn(PYTHON, ['-m', 'os_optics_kit', 'view', 'p.json', '--no-open', '--embed', '--parent-origin', parentOrigin], { env, cwd: workspace, stdio: ['ignore', 'pipe', 'pipe'] })
  let stderr = ''
  proc.stderr!.on('data', (d) => { stderr += String(d) })
  const lines = createInterface({ input: proc.stdout! })
  const ready = await new Promise<Record<string, any>>((resolve, reject) => {
    const timer = setTimeout(() => { reject(new Error(`viewer did not start: ${stderr.slice(-2000)}`)) }, 90_000)
    lines.once('line', (line) => { clearTimeout(timer); resolve(JSON.parse(line)) })
    proc.once('exit', (code) => { clearTimeout(timer); reject(new Error(`viewer exited ${code}: ${stderr.slice(-2000)}`)) })
  })
  return { proc, ready }
}

async function stop(proc: ChildProcess): Promise<void> {
  if (proc.exitCode !== null) return
  const exited = new Promise(resolve => { proc.once('exit', resolve) })
  proc.kill('SIGTERM')
  const timer = setTimeout(() => { proc.kill('SIGKILL') }, 20_000)
  await exited
  clearTimeout(timer)
}

const viewerSkip = viewerUnavailable()

test('the real Kit Viewer: its descriptor is accepted, and its proof verifies with WebCrypto', { skip: viewerSkip }, async () => {
  const workspace = mkdtempSync(join(tmpdir(), 'os-optics-kit-viewer-'))
  const { proc, ready } = await startViewer(workspace, 'http://127.0.0.1:5999')
  try {
    const file = join(workspace, '.os-optics/run/viewer.json')
    if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o600, 'the descriptor is private to its owner')
    const parsed = parseViewerEndpoint(readFileSync(file, 'utf8'))
    assert.ok(parsed.ok, JSON.stringify(parsed))
    if (!parsed.ok) return
    const endpoint = parsed.endpoint
    assert.equal(endpoint.form, 'kit-v1')
    assert.equal(endpoint.url, ready.url)
    assert.equal(endpoint.instanceId, ready.embed.instance_id)

    const proofFor = async (nonce: string, instanceId = endpoint.instanceId, headers: Record<string, string> = {}) => {
      const query = new URLSearchParams({ nonce, instance_id: instanceId })
      const response = await fetch(`${endpoint.origin}/api/embed/proof?${query}`, { redirect: 'error', headers })
      return { status: response.status, body: await response.json() as Record<string, string> }
    }
    const nonce = newNonce()
    const answer = await proofFor(nonce)
    assert.equal(answer.status, 200)
    assert.deepEqual(Object.keys(answer.body).sort(), ['instance_id', 'nonce', 'proof', 'v'])
    assert.equal(await endpoint.credential.verify(nonce, endpoint.instanceId, endpoint.origin, answer.body.proof), true)
    assert.equal(await endpoint.credential.verify(newNonce(), endpoint.instanceId, endpoint.origin, answer.body.proof), false)
    assert.equal(await endpoint.credential.verify(nonce, endpoint.instanceId, 'http://127.0.0.1:1', answer.body.proof), false)
    // The Kit answers only for its own instance and only its own pages (or local processes).
    assert.equal((await proofFor(newNonce(), 'f'.repeat(32))).status, 409)
    assert.equal((await proofFor(newNonce(), endpoint.instanceId, { 'sec-fetch-site': 'cross-site' })).status, 403)
    assert.equal((await proofFor('too-short')).status, 400)
  } finally {
    await stop(proc)
    rmSync(workspace, { recursive: true, force: true })
  }
})

test('the real Kit Viewer: the pool completes the handshake through a frame that relays like embed-bridge.js', { skip: viewerSkip }, async () => {
  const workspace = mkdtempSync(join(tmpdir(), 'os-optics-kit-pool-'))
  const { proc } = await startViewer(workspace, 'http://127.0.0.1:5999')
  try {
    const text = readFileSync(join(workspace, '.os-optics/run/viewer.json'), 'utf8')
    const parsed = parseViewerEndpoint(text)
    assert.ok(parsed.ok)
    if (!parsed.ok) return
    const { url, origin, instanceId } = parsed.endpoint
    const pool = new ViewerPool({
      readEndpoint: async () => ({ kind: 'ok', text: readFileSync(join(workspace, '.os-optics/run/viewer.json'), 'utf8') }),
      probe: async (u) => {
        try {
          const response = await fetch(u, { redirect: 'manual' })
          return response.status >= 300 && response.status < 400 ? 'redirect' : 'alive'
        } catch {
          return 'dead'
        }
      },
      pollMs: 1_000_000,
    })
    const viewerWindow = { name: 'kit-viewer' }
    const boundary = { name: 'boundary' }
    const outbound: any[] = []
    let relaying: Promise<void> = Promise.resolve()
    // The Viewer document: answers a challenge for its instance through its own server, as embed-bridge.js does.
    const deliver = (data: unknown) => pool.handleMessage({ source: viewerWindow, origin, data }, boundary)
    const handle = {
      window: viewerWindow,
      receiver: boundary,
      post: (message: any, target: string) => {
        assert.equal(target, origin, 'only ever posted to the exact Viewer origin')
        outbound.push(message)
        if (message.type === 'os-optics.auth.challenge' && message.instance_id === instanceId) {
          relaying = relaying.then(async () => {
            const query = new URLSearchParams({ nonce: message.nonce, instance_id: message.instance_id })
            const p = await (await fetch(`${origin}/api/embed/proof?${query}`)).json() as Record<string, string>
            deliver({ type: 'os-optics.auth.proof', v: 1, nonce: p.nonce, instance_id: p.instance_id, proof: p.proof })
            deliver({ type: 'os-optics.ready', v: 1, instance_id: instanceId, page: 'classic' })
          })
        }
        return true
      },
    }
    pool.focus({ sessionId: 'S', workspacePath: workspace, branch: 'main' })
    await pool.pollNow()
    assert.equal(pool.snapshot.getSnapshot().state, 'connecting')
    assert.equal(pool.snapshot.getSnapshot().visibleUrl, url)
    const frameKey = pool.snapshot.getSnapshot().entries[0]!.frameKey
    pool.attachFrame(url, frameKey, handle)
    pool.frameLoaded(url, frameKey)
    await relaying
    await pool.idle()
    await new Promise(r => { setImmediate(r) })
    await pool.idle()
    const s = pool.snapshot.getSnapshot()
    assert.equal(s.state, 'connected')
    assert.equal(s.entries[0]!.verifiedInstanceId, instanceId)
    assert.equal(s.entries[0]!.page, 'classic')
    assert.deepEqual(outbound.at(-1), { type: 'os-optics.select', v: 1, branch: 'main', context: workspace, session: 'S' })
    const secret = JSON.parse(text).secret as string
    assert.ok(outbound.every(m => !JSON.stringify(m).includes(secret)), 'the secret never crosses a window')
    pool.dispose()
  } finally {
    await stop(proc)
    rmSync(workspace, { recursive: true, force: true })
  }
})

/** Why the Kit cannot record the publishing conversation (prd17 C2), or undefined when it can. */
function scopeUnavailable(): string | undefined {
  const why = viewerUnavailable()
  if (why !== undefined) return why
  const help = kit(['live', 'run', '--help'])
  if (help.status !== 0 || !help.stdout.includes('--session')) return 'this Kit does not record the publishing conversation (`live run --session`, prd17 C2)'
  const engine = spawnSync(PYTHON, ['-c', 'import os_optics'], { env, encoding: 'utf8' })
  if (engine.status !== 0) return 'no OS Optics Engine for `live run` (os_optics is not importable)'
  return undefined
}

test('the real Kit: a run records the conversation the workbench names, in the form the workbench sends it (C2)', { skip: scopeUnavailable() }, async () => {
  const workspace = mkdtempSync(join(tmpdir(), 'os-optics-kit-scope-'))
  const channel = join(workspace, 'channel')
  const scopeEnv = { ...env, OS_OPTICS_KIT_LIVE_CHANNEL: channel }
  delete (scopeEnv as Record<string, string | undefined>).OS_OPTICS_KIT_LIVE_SESSION
  copyFileSync(projectFile()!, join(workspace, 'p.json'))
  const run = (args: string[], extra: Record<string, string>) => {
    const runEnv: Record<string, string | undefined> = { ...scopeEnv, DSH_OSO_ROOT_SESSION_ID: undefined, DSH_SESSION_ID: undefined, ...extra }
    for (const k of Object.keys(runEnv)) if (runEnv[k] === undefined) delete runEnv[k]
    const done = spawnSync(PYTHON, ['-m', 'os_optics_kit', 'live', 'run', 'p.json', ...args], { env: runEnv as NodeJS.ProcessEnv, cwd: workspace, encoding: 'utf8', timeout: 180_000 })
    const line = done.stderr.split('\n').find(l => l.startsWith('{"live"'))
    assert.ok(line !== undefined, `no live line: ${done.stderr.slice(-2000)}`)
    return JSON.parse(line).live as Record<string, unknown>
  }
  // A team helper's run (its own Session in DSH_SESSION_ID) counts for the conversation it works for (the root).
  assert.equal(run(['--out-dir', 'run-a', '--case', 'expansion'], { DSH_OSO_ROOT_SESSION_ID: 'session-a', DSH_SESSION_ID: 'session-helper' }).session, 'session-a')
  assert.equal(run(['--out-dir', 'run-b', '--case', 'relay'], { DSH_SESSION_ID: 'session-b' }).session, 'session-b')
  const proc = spawn(PYTHON, ['-m', 'os_optics_kit', 'view', 'p.json', '--live', '--no-open', '--embed', '--parent-origin', 'http://127.0.0.1:5999'], { env: scopeEnv, cwd: workspace, stdio: ['ignore', 'pipe', 'pipe'] })
  try {
    const ready = await new Promise<Record<string, any>>((resolve, reject) => {
      let stderr = ''
      proc.stderr!.on('data', (d) => { stderr += String(d) })
      const timer = setTimeout(() => { reject(new Error(`viewer did not start: ${stderr.slice(-2000)}`)) }, 90_000)
      createInterface({ input: proc.stdout! }).once('line', (line) => { clearTimeout(timer); resolve(JSON.parse(line)) })
      proc.once('exit', (code) => { clearTimeout(timer); reject(new Error(`viewer exited ${code}: ${stderr.slice(-2000)}`)) })
    })
    const state = await (await fetch(new URL('/api/live/state', ready.url))).json() as { cases: { case_id: string; sessions: string[]; attempts: { session: string | null }[] }[] }
    const byKey = Object.fromEntries(state.cases.map(c => [c.case_id, c]))
    assert.deepEqual(byKey.expansion?.sessions, ['session-a'])
    assert.deepEqual(byKey.relay?.sessions, ['session-b'])
    assert.deepEqual(byKey.relay?.attempts.map(a => a.session), ['session-b'])
    // And the pool names the focused Session in exactly the form the Kit recorded it.
    assert.deepEqual(selectMessage(undefined, { context: workspace, session: 'session-b' })?.session, byKey.relay?.attempts[0]?.session)
  } finally {
    await stop(proc)
    rmSync(workspace, { recursive: true, force: true })
  }
})

/** TailFiles over the local filesystem (what the workspace-files Remote does for a Session). */
function localFiles(path: string): TailFiles {
  return {
    stat: async () => (existsSync(path) ? { kind: 'ok', size: statSync(path).size } : { kind: 'absent' }),
    readBytes: async (offset, length) => {
      if (!existsSync(path)) return { kind: 'absent' }
      const fd = openSync(path, 'r')
      try {
        const size = fstatSync(fd).size
        const buffer = Buffer.alloc(Math.max(0, Math.min(length, size - offset)))
        const n = buffer.length === 0 ? 0 : readSync(fd, buffer, 0, buffer.length, offset)
        return { kind: 'ok', data: new Uint8Array(buffer.subarray(0, n)), eof: offset + n >= size }
      } finally {
        closeSync(fd)
      }
    },
    changes: () => ({ [Symbol.asyncIterator]: () => ({ next: () => Promise.reject(new Error('watch-unsupported')) }) }),
  }
}

test('the real Kit layout writer: its ui.layout events move the presentation, replay applies only the newest', { skip: layoutUnavailable() }, async () => {
  const workspace = mkdtempSync(join(tmpdir(), 'os-optics-kit-layout-'))
  try {
    const write = (mode: ChatMode, reason?: string) => {
      const done = kit(['node', 'layout', mode, '--workspace', workspace, ...(reason === undefined ? [] : ['--reason', reason])], workspace)
      assert.equal(done.status, 0, done.stderr)
    }
    write('floating')
    write('minimized', 'Long optimization; the Viewer shows progress.')
    let mode: ChatMode = 'docked'
    const applied: ChatMode[] = []
    const follower = new LayoutFollower({ currentMode: () => mode, apply: (m) => { mode = m; applied.push(m) } })
    const tail = new LayoutTail(localFiles(join(workspace, EVENTS_PATH)), (lines, done) => { follower.receive(lines, done) })
    await tail.sync()
    await new Promise(r => { setTimeout(r, 600) })
    assert.deepEqual(applied, ['minimized'], 'attach applies only the newest fresh event')
    assert.equal(follower.state.getSnapshot().active?.reason, 'Long optimization; the Viewer shows progress.')
    // A live event after the minimum interval.
    await new Promise(r => { setTimeout(r, 1100) })
    write('docked')
    await tail.sync()
    await new Promise(r => { setTimeout(r, 600) })
    assert.deepEqual(applied, ['minimized', 'docked'])
    // Pinned: the next agent event waits for Follow agent.
    follower.manual()
    mode = 'floating'
    write('minimized')
    await tail.sync()
    await new Promise(r => { setTimeout(r, 600) })
    assert.equal(mode, 'floating')
    follower.followAgent()
    await new Promise(r => { setTimeout(r, 1600) })
    assert.equal(mode, 'minimized')
    tail.dispose()
    follower.dispose()
  } finally {
    rmSync(workspace, { recursive: true, force: true })
  }
})
