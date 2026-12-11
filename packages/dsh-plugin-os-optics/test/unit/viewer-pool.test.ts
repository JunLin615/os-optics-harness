import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ViewerPool, type EndpointRead } from '../../src/client/viewer-pool.ts'

function endpointText(port: number, instance: string, host = '127.0.0.1'): string {
  return JSON.stringify({ url: `http://${host}:${port}/`, instance_id: instance, embed: true })
}

/** A pool over fake files (one per Session), fake liveness and a manual clock. */
function harness(capacity?: number) {
  const files = new Map<string, EndpointRead>()
  const alive = new Map<string, boolean>()
  let clock = 0
  const posted: { url: string; data: any; target: string }[] = []
  const frames = new Map<string, { postMessage: (data: unknown, target: string) => void }>()
  let gate: Promise<void> | undefined
  const pool = new ViewerPool({
    readEndpoint: async (sessionId) => {
      if (gate !== undefined) await gate
      return files.get(sessionId) ?? { kind: 'missing' }
    },
    probe: async url => alive.get(url) ?? true,
    now: () => clock,
    pollMs: 1_000_000,
    readyTimeoutMs: 5000,
    ...(capacity === undefined ? {} : { capacity }),
  })
  const frame = (url: string) => {
    let f = frames.get(url)
    if (f === undefined) {
      f = { postMessage: (data: unknown, target: string) => { posted.push({ url, data, target }) } }
      frames.set(url, f)
    }
    return f
  }
  /** Mount (attach) every entry's iframe and let it announce itself. */
  const mountAndReady = (url: string, instance?: string) => {
    pool.attachFrame(url, frame(url))
    return pool.handleMessage({ source: frame(url), origin: new URL(url).origin, data: { type: 'os-optics.ready', instance_id: instance } })
  }
  return {
    pool, files, alive, posted, frame, mountAndReady,
    snap: () => pool.snapshot.getSnapshot(),
    advance: (ms: number) => { clock += ms },
    hold: () => { let release!: () => void; gate = new Promise(r => { release = r }); return () => { gate = undefined; release() } },
  }
}

test('walks no-session → no-endpoint → connecting → connected → disconnected → connecting → connected', async () => {
  const h = harness()
  assert.equal(h.snap().state, 'no-session')
  h.pool.focus({ sessionId: 'A' })
  await h.pool.pollNow()
  assert.equal(h.snap().state, 'no-endpoint')

  h.files.set('A', { kind: 'ok', text: endpointText(43123, 'a') })
  await h.pool.pollNow()
  assert.equal(h.snap().state, 'connecting')
  assert.equal(h.snap().visibleUrl, 'http://127.0.0.1:43123/')
  assert.equal(h.mountAndReady('http://127.0.0.1:43123/', 'a'), true)
  assert.equal(h.snap().state, 'connected')
  const ctx = h.posted.find(p => p.data.type === 'os-optics.context')
  assert.equal(ctx?.target, 'http://127.0.0.1:43123')
  assert.equal(ctx?.data.session_id, 'A')

  assert.equal(h.pool.post({ type: 'os-optics.theme', scheme: 'dark' }), true)
  assert.deepEqual(h.posted.at(-1), { url: 'http://127.0.0.1:43123/', data: { type: 'os-optics.theme', scheme: 'dark' }, target: 'http://127.0.0.1:43123' })

  h.alive.set('http://127.0.0.1:43123/', false)
  await h.pool.pollNow()
  assert.equal(h.snap().state, 'connected', 'one missed probe is tolerated')
  await h.pool.pollNow()
  assert.equal(h.snap().state, 'disconnected')
  assert.equal(h.pool.post({ type: 'os-optics.theme', scheme: 'dark' }), false)

  const key = h.snap().entries[0]!.frameKey
  h.alive.set('http://127.0.0.1:43123/', true)
  await h.pool.pollNow()
  assert.equal(h.snap().state, 'connecting')
  assert.equal(h.snap().entries[0]!.frameKey, key + 1, 'recovery reloads the frame')
  h.mountAndReady('http://127.0.0.1:43123/')
  assert.equal(h.snap().state, 'connected')
  assert.deepEqual(h.snap().history.map(x => x.state), ['no-session', 'no-endpoint', 'connecting', 'connected', 'disconnected', 'connecting', 'connected'])
})

test('a focus change reuses a cached entry without a remount and evicts the least recently used hidden one at capacity', async () => {
  const h = harness()
  const urls: string[] = []
  for (const [i, sid] of ['A', 'B', 'C', 'D'].entries()) {
    h.files.set(sid, { kind: 'ok', text: endpointText(41000 + i, sid) })
    h.pool.focus({ sessionId: sid })
    h.advance(10)
    await h.pool.pollNow()
    const url = `http://127.0.0.1:${41000 + i}/`
    urls.push(url)
    h.mountAndReady(url, sid)
    assert.equal(h.snap().visibleUrl, url)
  }
  assert.equal(h.snap().entries.length, 4)

  // Return to A: same entry, same frameKey (no reload), visible again, context resent.
  h.pool.focus({ sessionId: 'A' })
  h.advance(10)
  await h.pool.pollNow()
  const a = h.snap().entries.find(e => e.url === urls[0])!
  assert.equal(h.snap().visibleUrl, urls[0])
  assert.equal(a.frameKey, 1)
  assert.equal(h.snap().state, 'connected')
  assert.equal(h.posted.filter(p => p.url === urls[0] && p.data.type === 'os-optics.context').length, 2)

  // A fifth workspace evicts B (least recently used and hidden), never the visible one.
  h.files.set('E', { kind: 'ok', text: endpointText(41004, 'E') })
  h.pool.focus({ sessionId: 'E' })
  h.advance(10)
  await h.pool.pollNow()
  const remaining = h.snap().entries.map(e => e.url)
  assert.equal(remaining.length, 4)
  assert.ok(!remaining.includes(urls[1]!), 'B was evicted')
  assert.deepEqual(h.snap().evictions.map(e => e.url), [urls[1]])
  // Insertion order is kept, so surviving iframes never move in the DOM.
  assert.deepEqual(remaining, [urls[0], urls[2], urls[3], 'http://127.0.0.1:41004/'])
})

test('sessions sharing a Viewer URL reuse one iframe and get a fresh context per focus', async () => {
  const h = harness()
  const url = 'http://127.0.0.1:42000/'
  h.files.set('main', { kind: 'ok', text: endpointText(42000, 'shared') })
  h.files.set('feature', { kind: 'ok', text: endpointText(42000, 'shared') })
  h.pool.focus({ sessionId: 'main', workspacePath: '/w/repo', workspaceName: 'repo', branch: 'main' })
  await h.pool.pollNow()
  h.mountAndReady(url, 'shared')
  h.pool.focus({ sessionId: 'feature', workspacePath: '/w/repo-feature', workspaceName: 'repo-feature', branch: 'feature' })
  await h.pool.pollNow()
  assert.equal(h.snap().entries.length, 1)
  assert.equal(h.snap().entries[0]!.frameKey, 1)
  const contexts = h.posted.filter(p => p.data.type === 'os-optics.context').map(p => p.data)
  assert.deepEqual(contexts.map(c => [c.session_id, c.branch]), [['main', 'main'], ['feature', 'feature']])
  assert.notEqual(contexts[0].context_id, contexts[1].context_id)

  // A selection echoing the previous context is stale; the current one is accepted.
  const win = h.frame(url)
  assert.equal(h.pool.handleMessage({ source: win, origin: 'http://127.0.0.1:42000', data: { type: 'os-optics.selection', node_id: 'n1', context_id: contexts[0].context_id } }), false)
  assert.equal(h.snap().rejected['stale-context'], 1)
  assert.equal(h.pool.handleMessage({ source: win, origin: 'http://127.0.0.1:42000', data: { type: 'os-optics.selection', node_id: 'n2', context_id: contexts[1].context_id } }), true)
  assert.equal(h.snap().selection, 'n2')
})

test('a read that finishes after a focus change is discarded', async () => {
  const h = harness()
  h.files.set('A', { kind: 'ok', text: endpointText(43000, 'a') })
  h.pool.focus({ sessionId: 'A' })
  const release = h.hold()
  const inFlight = h.pool.pollNow()
  h.pool.focus({ sessionId: 'B' })
  release()
  await inFlight
  assert.equal(h.snap().staleReads, 1)
  assert.equal(h.snap().entries.length, 0, 'the stale endpoint never became an entry')
  assert.equal(h.snap().visibleUrl, undefined)
  assert.equal(h.snap().focus?.sessionId, 'B')
})

test('only the visible Viewer may report a selection; other windows and origins are rejected', async () => {
  const h = harness()
  h.files.set('A', { kind: 'ok', text: endpointText(44000, 'a') })
  h.files.set('B', { kind: 'ok', text: endpointText(44001, 'b', 'localhost') })
  h.pool.focus({ sessionId: 'A' })
  await h.pool.pollNow()
  h.mountAndReady('http://127.0.0.1:44000/')
  h.pool.focus({ sessionId: 'B' })
  await h.pool.pollNow()
  h.mountAndReady('http://localhost:44001/')
  const hidden = h.frame('http://127.0.0.1:44000/')
  assert.equal(h.pool.handleMessage({ source: hidden, origin: 'http://127.0.0.1:44000', data: { type: 'os-optics.selection', node_id: 'x' } }), false)
  assert.equal(h.snap().rejected['not-focused'], 1)
  assert.equal(h.pool.handleMessage({ source: {}, origin: 'http://localhost:44001', data: { type: 'os-optics.selection', node_id: 'x' } }), false)
  assert.equal(h.snap().rejected['wrong-source'], 1)
  assert.equal(h.pool.handleMessage({ source: h.frame('http://localhost:44001/'), origin: 'http://127.0.0.1:44001', data: { type: 'os-optics.selection', node_id: 'x' } }), false)
  assert.equal(h.snap().rejected['wrong-origin'], 1)
  // Outbound messages go only to the visible entry.
  h.posted.length = 0
  h.pool.post({ type: 'os-optics.select', node_id: 'n' })
  assert.deepEqual(h.posted.map(p => p.url), ['http://localhost:44001/'])
})

test('a restarted Viewer on the same URL reloads its entry; a refused or missing endpoint hides the pool', async () => {
  const h = harness()
  h.files.set('A', { kind: 'ok', text: endpointText(45000, 'one') })
  h.pool.focus({ sessionId: 'A' })
  await h.pool.pollNow()
  h.mountAndReady('http://127.0.0.1:45000/', 'one')
  h.files.set('A', { kind: 'ok', text: endpointText(45000, 'two') })
  await h.pool.pollNow()
  assert.equal(h.snap().entries[0]!.frameKey, 2)
  assert.equal(h.snap().state, 'connecting')

  h.files.set('A', { kind: 'ok', text: JSON.stringify({ url: 'http://10.0.0.2:45000/' }) })
  await h.pool.pollNow()
  assert.equal(h.snap().state, 'refused')
  assert.equal(h.snap().refusal?.reason, 'not-loopback')
  assert.equal(h.snap().visibleUrl, undefined)
  assert.equal(h.snap().entries.length, 1, 'the cached entry stays mounted')

  h.files.set('A', { kind: 'missing' })
  await h.pool.pollNow()
  assert.equal(h.snap().state, 'no-endpoint')
})

test('a connecting Viewer that never announces itself is reloaded after the ready timeout', async () => {
  const h = harness()
  h.files.set('A', { kind: 'ok', text: endpointText(46000, 'a') })
  h.pool.focus({ sessionId: 'A' })
  await h.pool.pollNow()
  assert.equal(h.snap().entries[0]!.frameKey, 1)
  h.advance(6000)
  await h.pool.pollNow()
  assert.equal(h.snap().entries[0]!.frameKey, 2)
})

test('capacity is capped at four', () => {
  assert.equal(harness(9).snap().capacity, 4)
  assert.equal(harness(2).snap().capacity, 2)
})

test('a ready from a different instance than the descriptor names is rejected', async () => {
  const h = harness()
  const url = 'http://127.0.0.1:47000/'
  h.files.set('A', { kind: 'ok', text: endpointText(47000, 'expected') })
  h.pool.focus({ sessionId: 'A' })
  await h.pool.pollNow()
  assert.equal(h.mountAndReady(url, 'someone-else'), false)
  assert.equal(h.snap().state, 'connecting')
  assert.equal(h.snap().rejected['wrong-instance'], 1)
  assert.equal(h.posted.filter(p => p.data.type === 'os-optics.context').length, 0, 'no context to the wrong Viewer')
  assert.equal(h.mountAndReady(url, 'expected'), true)
  assert.equal(h.snap().state, 'connected')
})

test('ready timeouts back off instead of reloading at a fixed rate', async () => {
  const h = harness()
  h.files.set('A', { kind: 'ok', text: endpointText(48000, 'a') })
  h.pool.focus({ sessionId: 'A' })
  await h.pool.pollNow()
  const keys: number[] = []
  for (let t = 0; t < 60; t++) {
    h.advance(1000)
    await h.pool.pollNow()
    keys.push(h.snap().entries[0]!.frameKey)
  }
  // Reloads after ~5 s, then ~10 s, then ~20 s, then ~40 s (readyTimeoutMs 5000 in this harness).
  const reloadsAt = keys.flatMap((k, i) => (i > 0 && k !== keys[i - 1] ? [i + 1] : (i === 0 && k !== 1 ? [1] : [])))
  assert.deepEqual(reloadsAt.map((at, i) => (i === 0 ? at : at - reloadsAt[i - 1]!)), [6, 11, 21])
})

test('a Viewer that loads again (second ready) gets its context re-sent', async () => {
  const h = harness()
  const url = 'http://127.0.0.1:49000/'
  h.files.set('A', { kind: 'ok', text: endpointText(49000, 'a') })
  h.pool.focus({ sessionId: 'A' })
  await h.pool.pollNow()
  h.mountAndReady(url, 'a')
  h.mountAndReady(url, 'a')
  assert.equal(h.snap().entries[0]!.readySeq, 2)
  assert.equal(h.posted.filter(p => p.data.type === 'os-optics.context').length, 2)
})

test('a focus change during an in-flight read reads the new Session right after', async () => {
  const h = harness()
  h.files.set('A', { kind: 'ok', text: endpointText(50000, 'a') })
  h.files.set('B', { kind: 'ok', text: endpointText(50001, 'b') })
  h.pool.focus({ sessionId: 'A' })
  const release = h.hold()
  h.pool.start() // the read for A is now in flight
  try {
    await new Promise(r => setTimeout(r, 0))
    h.pool.focus({ sessionId: 'B' })
    release()
    for (let i = 0; i < 20 && h.snap().visibleUrl === undefined; i++) await new Promise(r => setTimeout(r, 0))
    assert.equal(h.snap().visibleUrl, 'http://127.0.0.1:50001/', 'B was read without waiting for the next poll')
    assert.equal(h.snap().staleReads, 1)
    assert.ok(!h.snap().entries.some(e => e.url === 'http://127.0.0.1:50000/'), "A's late result was discarded")
  } finally {
    h.pool.dispose()
  }
})
