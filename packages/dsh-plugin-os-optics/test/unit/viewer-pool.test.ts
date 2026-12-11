import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ViewerPool, type EndpointRead } from '../../src/client/viewer-pool.ts'

function endpointText(port: number, instance: string, host = '127.0.0.1', startedAt?: string): string {
  return JSON.stringify({ url: `http://${host}:${port}/`, instance_id: instance, embed: true, ...(startedAt === undefined ? {} : { started_at: startedAt }) })
}

/** A pool over fake files (one per Session), fake liveness and a manual clock. */
function harness(capacity?: number, hostOrigin?: string) {
  const files = new Map<string, EndpointRead>()
  const alive = new Map<string, boolean>()
  /** URLs whose probe reports a redirect out of their origin. */
  const redirects = new Set<string>()
  let clock = 0
  const posted: { url: string; data: any; target: string }[] = []
  /** Fake Viewer windows (the `event.source` of their messages), one per URL. */
  const frames = new Map<string, { viewer: string }>()
  /** Fake boundary windows (the window Viewer messages are delivered to). */
  const receivers = new Map<unknown, { boundary: string }>()
  const TOP = { top: true }
  let gate: Promise<void> | undefined
  let probeGate: Promise<void> | undefined
  const counts = { reads: 0, probes: 0 }
  /** Every URL probed, in order. */
  const probed: string[] = []
  /** `http://127.0.0.1:<port>/` for a port some descriptor names as `[::1]`: free (dead) unless a test says otherwise. */
  const isTwin = (url: string) => {
    const port = /^http:\/\/127\.0\.0\.1:(\d+)\/$/.exec(url)?.[1]
    return port !== undefined && [...files.values()].some(f => f.kind === 'ok' && f.text.includes(`[::1]:${port}`))
  }
  const pool = new ViewerPool({
    readEndpoint: async (sessionId) => {
      counts.reads += 1
      if (gate !== undefined) await gate
      return files.get(sessionId) ?? { kind: 'missing' }
    },
    probe: async (url) => {
      counts.probes += 1
      probed.push(url)
      if (probeGate !== undefined) await probeGate
      if (redirects.has(url)) return 'redirect'
      return (alive.get(url) ?? !isTwin(url)) ? 'alive' : 'dead'
    },
    now: () => clock,
    pollMs: 1_000_000,
    readyTimeoutMs: 5000,
    ...(capacity === undefined ? {} : { capacity }),
    ...(hostOrigin === undefined ? {} : { hostOrigin }),
  })
  const frame = (url: string) => {
    let f = frames.get(url)
    if (f === undefined) {
      f = { viewer: url }
      frames.set(url, f)
      receivers.set(f, { boundary: url })
    }
    return f
  }
  const frameKeyOf = (url: string) => pool.snapshot.getSnapshot().entries.find(e => e.url === url)?.frameKey ?? 0
  /** The mounted boundary for `url`'s current iframe generation. */
  const handle = (url: string) => ({
    window: frame(url),
    receiver: receivers.get(frame(url)),
    post: (data: unknown, target: string) => { posted.push({ url, data, target }); return true },
  })
  /** Deliver a message the way the browser would: to the boundary of the sending Viewer window, else to the DSH window. */
  const receive = (event: { source: unknown; origin: string; data: unknown }, receiver: unknown = receivers.get(event.source) ?? TOP) =>
    pool.handleMessage(event, receiver)
  /** Mount (attach) every entry's iframe and let it announce itself. */
  const mountAndReady = (url: string, instance?: string, capabilities?: string[]) => {
    pool.attachFrame(url, frameKeyOf(url), handle(url))
    return receive({ source: frame(url), origin: new URL(url).origin, data: { type: 'os-optics.ready', instance_id: instance, ...(capabilities === undefined ? {} : { capabilities }) } })
  }
  /** Post a selection from the iframe at `url`. */
  const select = (url: string, nodeId: string, contextId?: string) => receive({
    source: frame(url), origin: new URL(url).origin,
    data: { type: 'os-optics.selection', node_id: nodeId, ...(contextId === undefined ? {} : { context_id: contextId }) },
  })
  const contexts = (url?: string) => posted.filter(p => p.data.type === 'os-optics.context' && (url === undefined || p.url === url)).map(p => p.data)
  return {
    pool, files, alive, redirects, posted, probed, frame, handle, receive, frameKeyOf, TOP, mountAndReady, select, contexts, counts,
    snap: () => pool.snapshot.getSnapshot(),
    post: (type: 'os-optics.theme') => pool.post({ type, scheme: 'dark' }),
    advance: (ms: number) => { clock += ms },
    hold: () => { let release!: () => void; gate = new Promise(r => { release = r }); return () => { gate = undefined; release() } },
    holdProbe: () => { let release!: () => void; probeGate = new Promise(r => { release = r }); return () => { probeGate = undefined; release() } },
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
  assert.equal(h.receive({ source: win, origin: 'http://127.0.0.1:42000', data: { type: 'os-optics.selection', node_id: 'n1', context_id: contexts[0].context_id } }), false)
  assert.equal(h.snap().rejected['stale-context'], 1)
  assert.equal(h.receive({ source: win, origin: 'http://127.0.0.1:42000', data: { type: 'os-optics.selection', node_id: 'n2', context_id: contexts[1].context_id } }), true)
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
  assert.equal(h.receive({ source: hidden, origin: 'http://127.0.0.1:44000', data: { type: 'os-optics.selection', node_id: 'x' } }), false)
  assert.equal(h.snap().rejected['not-focused'], 1)
  assert.equal(h.receive({ source: {}, origin: 'http://localhost:44001', data: { type: 'os-optics.selection', node_id: 'x' } }), false)
  assert.equal(h.snap().rejected['wrong-source'], 1)
  assert.equal(h.receive({ source: h.frame('http://localhost:44001/'), origin: 'http://127.0.0.1:44001', data: { type: 'os-optics.selection', node_id: 'x' } }), false)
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

test('a ready from a different instance than the descriptor names is rejected and its iframe hidden', async () => {
  const h = harness()
  const url = 'http://127.0.0.1:47000/'
  h.files.set('A', { kind: 'ok', text: endpointText(47000, 'expected') })
  h.pool.focus({ sessionId: 'A' })
  await h.pool.pollNow()
  assert.equal(h.mountAndReady(url, 'someone-else'), false)
  assert.equal(h.snap().state, 'refused')
  assert.equal(h.snap().refusal?.reason, 'wrong-instance')
  assert.equal(h.snap().visibleUrl, undefined, 'the wrong Viewer is not shown')
  assert.equal(h.snap().rejected['wrong-instance'], 1)
  assert.equal(h.pool.post({ type: 'os-optics.select', node_id: 'n' }), false)
  assert.equal(h.contexts().length, 0, 'no context to the wrong Viewer')
  await h.pool.pollNow()
  assert.equal(h.snap().refusal?.reason, 'wrong-instance', 'polling keeps it refused without a reload')
  assert.equal(h.snap().entries[0]!.frameKey, 1)
  // The iframe loads the named instance again: the next poll shows it.
  assert.equal(h.mountAndReady(url, 'expected'), true)
  await h.pool.pollNow()
  assert.equal(h.snap().state, 'connected')
  assert.equal(h.snap().visibleUrl, url)
  assert.equal(h.contexts(url).length, 1)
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

test('a dead descriptor neither creates an entry nor evicts a cached Viewer', async () => {
  const h = harness()
  for (const [i, sid] of ['A', 'B', 'C', 'D'].entries()) {
    h.files.set(sid, { kind: 'ok', text: endpointText(51000 + i, sid) })
    h.pool.focus({ sessionId: sid })
    h.advance(10)
    await h.pool.pollNow()
    h.mountAndReady(`http://127.0.0.1:${51000 + i}/`, sid)
  }
  const dead = 'http://127.0.0.1:51009/'
  h.alive.set(dead, false)
  h.files.set('E', { kind: 'ok', text: endpointText(51009, 'E') })
  h.pool.focus({ sessionId: 'E' })
  h.advance(10)
  await h.pool.pollNow()
  await h.pool.pollNow()
  assert.equal(h.snap().state, 'disconnected')
  assert.equal(h.snap().visibleUrl, undefined)
  assert.equal(h.snap().entries.length, 4)
  assert.ok(h.snap().entries.every(e => e.url !== dead && e.frameKey === 1 && e.state === 'connected'), 'cached Viewers untouched')
  assert.deepEqual(h.snap().evictions, [])

  // Once it answers, it is added and only then evicts the least recently used hidden entry.
  h.alive.set(dead, true)
  await h.pool.pollNow()
  assert.equal(h.snap().visibleUrl, dead)
  assert.deepEqual(h.snap().evictions.map(e => e.url), ['http://127.0.0.1:51000/'])
})

test('an older descriptor for a cached URL is refused without reloading or showing that Viewer', async () => {
  const h = harness()
  const url = 'http://127.0.0.1:52000/'
  h.files.set('live', { kind: 'ok', text: endpointText(52000, 'live', '127.0.0.1', '2026-12-11T10:00:00Z') })
  h.files.set('old', { kind: 'ok', text: endpointText(52000, 'gone', '127.0.0.1', '2026-12-10T09:00:00Z') })
  h.pool.focus({ sessionId: 'live' })
  await h.pool.pollNow()
  h.mountAndReady(url, 'live')
  const probes = h.counts.probes
  h.pool.focus({ sessionId: 'old' })
  await h.pool.pollNow()
  assert.equal(h.snap().state, 'refused')
  assert.equal(h.snap().refusal?.reason, 'stale-descriptor')
  assert.equal(h.snap().visibleUrl, undefined)
  assert.equal(h.snap().entries[0]!.frameKey, 1, 'the live Viewer is not reloaded')
  assert.equal(h.counts.probes, probes, 'not even probed')
  assert.equal(h.contexts(url).length, 1, 'the old Session context never reaches the live Viewer')

  h.pool.focus({ sessionId: 'live' })
  await h.pool.pollNow()
  assert.equal(h.snap().state, 'connected')
  assert.equal(h.snap().entries[0]!.frameKey, 1)
})

test('an unordered mismatched descriptor reloads once; the wrong Viewer stays hidden and its own Session reuses it', async () => {
  const h = harness()
  const url = 'http://127.0.0.1:53000/'
  h.files.set('A', { kind: 'ok', text: endpointText(53000, 'a') })
  h.files.set('B', { kind: 'ok', text: endpointText(53000, 'b-old') })
  h.pool.focus({ sessionId: 'A' })
  await h.pool.pollNow()
  h.mountAndReady(url, 'a')
  h.pool.focus({ sessionId: 'B' })
  await h.pool.pollNow()
  assert.equal(h.snap().entries[0]!.frameKey, 2, 'no start times: treated as a restart')
  assert.equal(h.select(url, 'too-early'), false, 'the old frame is detached by the reload')
  assert.equal(h.snap().rejected['wrong-source'], 1)
  h.pool.attachFrame(url, h.frameKeyOf(url), h.handle(url)) // the new boundary loaded
  assert.equal(h.select(url, 'too-early'), false, 'the reloading frame may not select yet')
  assert.equal(h.snap().rejected['not-ready'], 1)
  assert.equal(h.mountAndReady(url, 'a'), false, 'but the URL still serves A')
  assert.equal(h.snap().refusal?.reason, 'wrong-instance')
  assert.equal(h.snap().visibleUrl, undefined)
  await h.pool.pollNow()
  assert.equal(h.snap().entries[0]!.frameKey, 2, 'no reload loop')
  assert.ok(h.contexts(url).every(c => c.session_id === 'A'), 'B context never sent')

  h.pool.focus({ sessionId: 'A' })
  await h.pool.pollNow()
  assert.equal(h.snap().state, 'connected')
  assert.equal(h.snap().visibleUrl, url)
  assert.equal(h.snap().entries[0]!.frameKey, 2, "A's descriptor adopts the loaded frame")
  assert.equal(h.snap().entries[0]!.endpoint.instanceId, 'a')
  assert.equal(h.contexts(url).at(-1)?.session_id, 'A')

  // Alternating focus never reloads the live Viewer again for the refuted descriptor.
  for (let i = 0; i < 3; i++) {
    h.pool.focus({ sessionId: 'B' })
    await h.pool.pollNow()
    assert.equal(h.snap().refusal?.reason, 'wrong-instance')
    h.pool.focus({ sessionId: 'A' })
    await h.pool.pollNow()
    assert.equal(h.snap().state, 'connected')
  }
  assert.equal(h.snap().entries[0]!.frameKey, 2)

  // If the URL's instance changes, the refutation no longer holds and B may restart it.
  h.mountAndReady(url, 'b-old')
  h.pool.focus({ sessionId: 'B' })
  await h.pool.pollNow()
  assert.notEqual(h.snap().refusal?.reason, 'wrong-instance')
})

test('a wrong-instance reload keeps the live Viewer start time, so an older descriptor stays refused as stale', async () => {
  const h = harness()
  const url = 'http://127.0.0.1:53100/'
  h.files.set('A', { kind: 'ok', text: endpointText(53100, 'a', '127.0.0.1', '2026-12-11T10:00:00Z') })
  h.files.set('S', { kind: 'ok', text: endpointText(53100, 'old', '127.0.0.1', '2026-01-01T00:00:00Z') })
  h.files.set('D', { kind: 'ok', text: endpointText(53100, 'other') })
  h.pool.focus({ sessionId: 'A' })
  await h.pool.pollNow()
  h.mountAndReady(url, 'a')
  h.pool.focus({ sessionId: 'D' })
  await h.pool.pollNow()
  h.mountAndReady(url, 'a')
  assert.equal(h.snap().refusal?.reason, 'wrong-instance')
  assert.equal(h.snap().entries[0]!.frameKey, 2)
  h.pool.focus({ sessionId: 'S' })
  await h.pool.pollNow()
  assert.equal(h.snap().refusal?.reason, 'stale-descriptor')
  assert.equal(h.snap().entries[0]!.frameKey, 2, 'not reloaded for the older descriptor')
})

test('a probe that finishes after a focus change is discarded', async () => {
  const h = harness()
  h.files.set('A', { kind: 'ok', text: endpointText(54000, 'a') })
  h.files.set('B', { kind: 'ok', text: endpointText(54001, 'b') })
  h.pool.focus({ sessionId: 'A' })
  const release = h.holdProbe()
  const inFlight = h.pool.pollNow()
  await new Promise(r => setTimeout(r, 0))
  h.pool.focus({ sessionId: 'B' })
  release()
  await inFlight
  assert.equal(h.snap().staleReads, 1)
  assert.equal(h.snap().entries.length, 0, "A's probe result added nothing")
  await h.pool.pollNow()
  assert.deepEqual(h.snap().entries.map(e => e.url), ['http://127.0.0.1:54001/'])
})

test('a context-aware shared Viewer: delayed selections from an earlier context, or without one, never overwrite the current selection', async () => {
  const h = harness()
  const url = 'http://127.0.0.1:55000/'
  h.files.set('main', { kind: 'ok', text: endpointText(55000, 'shared') })
  h.files.set('branch', { kind: 'ok', text: endpointText(55000, 'shared') })
  h.pool.focus({ sessionId: 'main', branch: 'main' })
  await h.pool.pollNow()
  h.mountAndReady(url, 'shared', ['context'])
  assert.equal(h.snap().entries[0]!.contextAware, true)
  const first = h.contexts(url)[0]!.context_id
  assert.equal(h.select(url, 'main-node', first), true)

  h.pool.focus({ sessionId: 'branch', branch: 'feature' })
  await h.pool.pollNow()
  const second = h.contexts(url).at(-1)!.context_id
  assert.notEqual(second, first)
  assert.equal(h.snap().selection, undefined, 'the previous Session selection is not carried over')
  assert.equal(h.select(url, 'branch-node', second), true)

  // Late replies produced for the main Session context arrive now.
  assert.equal(h.select(url, 'late-main', first), false)
  assert.equal(h.select(url, 'late-bare'), false)
  assert.equal(h.select(url, 'never-sent', 'ctx-999'), false)
  assert.deepEqual(h.snap().rejected, { 'stale-context': 2, 'missing-context': 1 })
  assert.equal(h.snap().selection, 'branch-node')
})

test('a Viewer becomes context-aware when it echoes a context; earlier bare selections were still accepted', async () => {
  const h = harness()
  const url = 'http://127.0.0.1:56000/'
  h.files.set('A', { kind: 'ok', text: endpointText(56000, 'v') })
  h.pool.focus({ sessionId: 'A' })
  await h.pool.pollNow()
  h.mountAndReady(url, 'v')
  assert.equal(h.snap().entries[0]!.contextAware, false)
  assert.equal(h.select(url, 'bare'), true, 'a Viewer without the context capability may send bare selections')
  assert.equal(h.select(url, 'echoed', h.contexts(url)[0]!.context_id), true)
  assert.equal(h.snap().entries[0]!.contextAware, true)
  assert.equal(h.select(url, 'bare-again'), false)
  assert.equal(h.snap().rejected['missing-context'], 1)
  // A reload (new ready without the capability) resets it.
  h.mountAndReady(url, 'v')
  assert.equal(h.snap().entries[0]!.contextAware, false)
})

test('delayed messages from a previously focused iframe are refused, also after focus returns to it', async () => {
  const h = harness()
  const a = 'http://127.0.0.1:57000/'
  const b = 'http://127.0.0.1:57001/'
  h.files.set('A', { kind: 'ok', text: endpointText(57000, 'a') })
  h.files.set('B', { kind: 'ok', text: endpointText(57001, 'b') })
  h.pool.focus({ sessionId: 'A' })
  await h.pool.pollNow()
  h.mountAndReady(a, 'a', ['context'])
  const ctxA1 = h.contexts(a)[0]!.context_id
  h.pool.focus({ sessionId: 'B' })
  await h.pool.pollNow()
  h.mountAndReady(b, 'b', ['context'])
  assert.equal(h.select(b, 'b-node', h.contexts(b)[0]!.context_id), true)
  assert.equal(h.select(a, 'late-a', ctxA1), false)
  assert.equal(h.snap().rejected['not-focused'], 1)
  assert.equal(h.snap().selection, 'b-node')

  h.pool.focus({ sessionId: 'A' })
  await h.pool.pollNow()
  const ctxA2 = h.contexts(a).at(-1)!.context_id
  assert.notEqual(ctxA2, ctxA1)
  assert.equal(h.select(a, 'late-a', ctxA1), false)
  assert.equal(h.select(a, 'late-bare'), false)
  assert.equal(h.select(b, 'late-b', h.contexts(b)[0]!.context_id), false)
  assert.equal(h.snap().selection, undefined)
  assert.equal(h.select(a, 'a-node', ctxA2), true)
  assert.equal(h.snap().selection, 'a-node')
  assert.deepEqual(h.snap().rejected, { 'not-focused': 2, 'stale-context': 1, 'missing-context': 1 })
})

test('a disconnected cached Viewer recovers when its Session is focused again', async () => {
  const h = harness()
  const a = 'http://127.0.0.1:58100/'
  h.files.set('A', { kind: 'ok', text: endpointText(58100, 'a') })
  h.files.set('B', { kind: 'ok', text: endpointText(58101, 'b') })
  h.pool.focus({ sessionId: 'A' })
  await h.pool.pollNow()
  h.mountAndReady(a, 'a')
  h.alive.set(a, false)
  await h.pool.pollNow()
  await h.pool.pollNow()
  assert.equal(h.snap().state, 'disconnected')
  h.pool.focus({ sessionId: 'B' })
  await h.pool.pollNow()
  h.alive.set(a, true)
  h.pool.focus({ sessionId: 'A' })
  await h.pool.pollNow()
  assert.equal(h.snap().state, 'connecting')
  assert.equal(h.snap().entries.find(e => e.url === a)!.frameKey, 2, 'reloaded once it answers')
  h.mountAndReady(a, 'a')
  assert.equal(h.snap().state, 'connected')
})

test('after dispose nothing is read, probed, accepted or posted', async () => {
  const h = harness()
  const url = 'http://127.0.0.1:59100/'
  h.files.set('A', { kind: 'ok', text: endpointText(59100, 'a') })
  h.files.set('B', { kind: 'ok', text: endpointText(59101, 'b') })
  h.pool.focus({ sessionId: 'A' })
  await h.pool.pollNow()
  h.mountAndReady(url, 'a')
  h.pool.dispose()
  const { reads, probes } = h.counts
  h.pool.start()
  h.pool.focus({ sessionId: 'B' })
  await h.pool.pollNow()
  await new Promise(r => setTimeout(r, 5))
  assert.deepEqual(h.counts, { reads, probes })
  assert.equal(h.snap().focus?.sessionId, 'A')
  assert.equal(h.pool.post({ type: 'os-optics.select', node_id: 'n' }), false)
  assert.equal(h.receive({ source: h.frame(url), origin: 'http://127.0.0.1:59100', data: { type: 'os-optics.selection', node_id: 'x' } }), false)
})

// ---- Destination boundary: redirect refusal (probe) and blocked frame navigation ----

test('a descriptor whose URL redirects out of its origin is refused; nothing is added, evicted or reloaded', async () => {
  const h = harness(2)
  const cached = 'http://127.0.0.1:54000/'
  h.files.set('A', { kind: 'ok', text: endpointText(54000, 'a') })
  h.pool.focus({ sessionId: 'A' })
  await h.pool.pollNow()
  h.mountAndReady(cached, 'a')
  const redirecting = 'http://127.0.0.1:54001/'
  h.redirects.add(redirecting)
  h.files.set('B', { kind: 'ok', text: endpointText(54001, 'b') })
  h.pool.focus({ sessionId: 'B' })
  await h.pool.pollNow()
  assert.equal(h.snap().state, 'refused')
  assert.equal(h.snap().refusal?.reason, 'redirect')
  assert.equal(h.snap().visibleUrl, undefined)
  assert.deepEqual(h.snap().entries.map(e => e.url), [cached], 'no entry for the redirecting URL')
  assert.equal(h.snap().entries[0]!.frameKey, 1, 'the cached Viewer was not reloaded')
  assert.deepEqual(h.snap().boundaryBlocks.map(b => [b.url, b.kind]), [[redirecting, 'redirect']])
  // Once the URL answers from its own origin, the Viewer is added as usual.
  h.redirects.delete(redirecting)
  await h.pool.pollNow()
  assert.equal(h.snap().state, 'connecting')
  assert.equal(h.snap().visibleUrl, redirecting)
})

test('a restart descriptor that redirects leaves the cached frame at that URL alone', async () => {
  const h = harness()
  const url = 'http://127.0.0.1:54100/'
  h.files.set('A', { kind: 'ok', text: endpointText(54100, 'a', '127.0.0.1', '2026-12-11T00:00:00Z') })
  h.pool.focus({ sessionId: 'A' })
  await h.pool.pollNow()
  h.mountAndReady(url, 'a')
  h.redirects.add(url)
  h.files.set('A', { kind: 'ok', text: endpointText(54100, 'a2', '127.0.0.1', '2026-12-11T00:01:00Z') })
  await h.pool.pollNow()
  assert.equal(h.snap().refusal?.reason, 'redirect')
  assert.equal(h.snap().entries[0]!.frameKey, 1, 'not reloaded toward a redirect')
  assert.equal(h.snap().entries[0]!.endpoint.instanceId, 'a', 'descriptor not adopted')
})

test('a visible Viewer whose URL starts redirecting is hidden without a reload and shown again when it answers', async () => {
  const h = harness()
  const url = 'http://127.0.0.1:54200/'
  h.files.set('A', { kind: 'ok', text: endpointText(54200, 'a') })
  h.pool.focus({ sessionId: 'A' })
  await h.pool.pollNow()
  h.mountAndReady(url, 'a')
  await h.pool.pollNow()
  assert.equal(h.snap().state, 'connected')
  h.redirects.add(url)
  await h.pool.pollNow()
  assert.equal(h.snap().state, 'refused')
  assert.equal(h.snap().refusal?.reason, 'redirect')
  assert.equal(h.snap().visibleUrl, undefined)
  const probes = h.counts.probes
  await h.pool.pollNow()
  await h.pool.pollNow()
  assert.equal(h.snap().refusal?.reason, 'redirect', 'stays refused, no flapping')
  assert.equal(h.counts.probes, probes + 2, 'one probe per poll, before anything is shown')
  assert.equal(h.snap().entries[0]!.frameKey, 1)
  assert.equal(h.post('os-optics.theme'), false, 'a refused Viewer gets no messages')
  h.redirects.delete(url)
  await h.pool.pollNow()
  assert.equal(h.snap().state, 'connected')
  assert.equal(h.snap().visibleUrl, url)
  assert.equal(h.snap().entries[0]!.frameKey, 1, 'same frame, never reloaded')
})

test('a blocked frame navigation refuses the descriptor, is never retried for it, and a newer descriptor restarts the entry', async () => {
  const h = harness()
  const url = 'http://127.0.0.1:54300/'
  h.files.set('A', { kind: 'ok', text: endpointText(54300, 'a', '127.0.0.1', '2026-12-11T00:00:00Z') })
  h.pool.focus({ sessionId: 'A' })
  await h.pool.pollNow()
  h.mountAndReady(url, 'a')
  await h.pool.pollNow()
  assert.equal(h.snap().state, 'connected')
  h.pool.frameBlocked(url, h.frameKeyOf(url), 'navigation-blocked', 'http://127.0.0.1:54999')
  assert.equal(h.snap().state, 'refused')
  assert.equal(h.snap().refusal?.reason, 'navigation-blocked')
  assert.match(h.snap().refusal?.detail ?? '', /54999/)
  assert.equal(h.snap().entries[0]!.state, 'disconnected')
  assert.equal(h.post('os-optics.theme'), false)
  const probes = h.counts.probes
  for (let i = 0; i < 3; i++) { h.advance(60_000); await h.pool.pollNow() }
  assert.equal(h.snap().refusal?.reason, 'navigation-blocked')
  assert.equal(h.snap().entries[0]!.frameKey, 1, 'never reloaded for the same descriptor')
  assert.equal(h.counts.probes, probes, 'not even probed')
  // A late report from an older frame generation is ignored.
  h.pool.frameBlocked(url, 0, 'navigation-blocked', 'x')
  assert.equal(h.snap().boundaryBlocks.length, 1)
  // The Viewer restarts: a newer descriptor reloads the entry and it reconnects.
  h.files.set('A', { kind: 'ok', text: endpointText(54300, 'a2', '127.0.0.1', '2026-12-11T00:05:00Z') })
  await h.pool.pollNow()
  assert.equal(h.snap().state, 'connecting')
  assert.equal(h.snap().entries[0]!.frameKey, 2)
  assert.equal(h.snap().entries[0]!.blocked, undefined)
  h.mountAndReady(url, 'a2')
  assert.equal(h.snap().state, 'connected')
})

test('a hidden cached Viewer that navigates away is refused when its Session is focused again', async () => {
  const h = harness()
  const a = 'http://127.0.0.1:54400/'
  h.files.set('A', { kind: 'ok', text: endpointText(54400, 'a') })
  h.files.set('B', { kind: 'ok', text: endpointText(54401, 'b') })
  h.pool.focus({ sessionId: 'A' })
  await h.pool.pollNow()
  h.mountAndReady(a, 'a')
  h.pool.focus({ sessionId: 'B' })
  await h.pool.pollNow()
  h.pool.frameBlocked(a, h.frameKeyOf(a), 'navigation-blocked', '')
  assert.equal(h.snap().visibleUrl, 'http://127.0.0.1:54401/', 'the visible Viewer is unaffected')
  h.pool.focus({ sessionId: 'A' })
  await h.pool.pollNow()
  assert.equal(h.snap().refusal?.reason, 'navigation-blocked')
  assert.match(h.snap().refusal?.detail ?? '', /non-network URL/)
  assert.equal(h.snap().visibleUrl, undefined)
})

test('an unusable boundary refuses the Viewer instead of loading it unguarded', async () => {
  const h = harness()
  const url = 'http://127.0.0.1:54500/'
  h.files.set('A', { kind: 'ok', text: endpointText(54500, 'a') })
  h.pool.focus({ sessionId: 'A' })
  await h.pool.pollNow()
  h.pool.frameBlocked(url, h.frameKeyOf(url), 'boundary-unavailable', 'boundary relay did not run')
  assert.equal(h.snap().refusal?.reason, 'boundary-unavailable')
  await h.pool.pollNow()
  assert.equal(h.snap().refusal?.reason, 'boundary-unavailable')
  assert.equal(h.snap().entries[0]!.frameKey, 1)
})

test('an IPv6 Viewer is framed and probed at its localhost alias and accepted only from that origin after its own instance announces itself', async () => {
  const h = harness()
  const url = 'http://[::1]:54600/'
  const alias = 'http://localhost:54600/'
  h.files.set('A', { kind: 'ok', text: endpointText(54600, 'a', '[::1]') })
  h.pool.focus({ sessionId: 'A' })
  await h.pool.pollNow()
  assert.deepEqual(h.probed, ['http://127.0.0.1:54600/', alias], '127.0.0.1 on the port is checked first; the IPv6 literal is never probed')
  const entry = h.snap().entries[0]!
  assert.equal(entry.url, url, 'the descriptor URL stays the pool key')
  assert.equal(entry.frameUrl, alias)
  assert.equal(entry.origin, 'http://localhost:54600')
  assert.equal(h.snap().state, 'connecting')
  h.pool.attachFrame(url, h.frameKeyOf(url), h.handle(url))
  // A ready that names no instance cannot prove which listener answered.
  assert.equal(h.receive({ source: h.frame(url), origin: 'http://localhost:54600', data: { type: 'os-optics.ready' } }), false)
  assert.equal(h.snap().rejected['missing-instance'], 1)
  assert.equal(h.snap().state, 'connecting')
  // The literal origin is not the framed origin.
  assert.equal(h.receive({ source: h.frame(url), origin: 'http://[::1]:54600', data: { type: 'os-optics.ready', instance_id: 'a' } }), false)
  assert.equal(h.snap().rejected['wrong-origin'], 1)
  assert.equal(h.receive({ source: h.frame(url), origin: 'http://localhost:54600', data: { type: 'os-optics.ready', instance_id: 'a' } }), true)
  assert.equal(h.snap().state, 'connected')
  assert.ok(h.posted.every(p => p.target === 'http://localhost:54600'), 'outbound messages target the framed origin only')
  assert.ok(h.contexts(url).length > 0)
})

test('an aliased IPv6 Viewer answered by another instance on the port is refused, never shown or given context', async () => {
  const h = harness()
  const url = 'http://[::1]:54610/'
  h.files.set('A', { kind: 'ok', text: endpointText(54610, 'v6-a', '[::1]') })
  h.pool.focus({ sessionId: 'A' })
  await h.pool.pollNow()
  h.pool.attachFrame(url, h.frameKeyOf(url), h.handle(url))
  assert.equal(h.receive({ source: h.frame(url), origin: 'http://localhost:54610', data: { type: 'os-optics.ready', instance_id: 'v4-impostor' } }), false)
  assert.equal(h.snap().refusal?.reason, 'wrong-instance')
  assert.equal(h.snap().visibleUrl, undefined)
  assert.deepEqual(h.contexts(url), [])
  assert.equal(h.select(url, 'forged'), false)
  await h.pool.pollNow()
  assert.equal(h.snap().refusal?.reason, 'wrong-instance', 'stays refused while that instance answers')
  // The intended Viewer restarts (newer descriptor): the entry reloads and its own instance is accepted.
  h.files.set('A', { kind: 'ok', text: endpointText(54610, 'v6-a2', '[::1]', '2026-12-11T01:00:00Z') })
  await h.pool.pollNow()
  assert.equal(h.snap().state, 'connecting')
  h.pool.attachFrame(url, h.frameKeyOf(url), h.handle(url))
  assert.equal(h.receive({ source: h.frame(url), origin: 'http://localhost:54610', data: { type: 'os-optics.ready', instance_id: 'v6-a2' } }), true)
  assert.equal(h.snap().state, 'connected')
})

test('an aliased entry answered by another instance is reloaded hidden with backoff until its own instance answers', async () => {
  // The browser can reuse a connection to another listener on the port after the named Viewer is back on ::1.
  const h = harness()
  const url = 'http://[::1]:54620/'
  const impostorReady = () => h.receive({ source: h.frame(url), origin: 'http://localhost:54620', data: { type: 'os-optics.ready', instance_id: 'v4-impostor' } })
  h.files.set('A', { kind: 'ok', text: endpointText(54620, 'v6-a', '[::1]') })
  h.pool.focus({ sessionId: 'A' })
  await h.pool.pollNow()
  h.pool.attachFrame(url, h.frameKeyOf(url), h.handle(url))
  assert.equal(impostorReady(), false)
  h.pool.frameLoaded(url, h.frameKeyOf(url))
  const key = h.frameKeyOf(url)
  // Before the backoff (the ready timeout) nothing reloads.
  h.advance(4000)
  await h.pool.pollNow()
  assert.equal(h.frameKeyOf(url), key)
  assert.equal(h.snap().refusal?.reason, 'wrong-instance')
  // After it: one hidden reload (connecting frames are not shown), then refused again by the same answer.
  h.advance(2000)
  await h.pool.pollNow()
  assert.equal(h.frameKeyOf(url), key + 1)
  assert.equal(h.snap().state, 'connecting')
  h.pool.attachFrame(url, h.frameKeyOf(url), h.handle(url))
  assert.equal(impostorReady(), false)
  h.pool.frameLoaded(url, h.frameKeyOf(url))
  assert.equal(h.snap().refusal?.reason, 'wrong-instance')
  assert.deepEqual(h.contexts(url), [])
  // The next wait doubles: 5 s is not enough, 10 s is.
  h.advance(6000)
  await h.pool.pollNow()
  assert.equal(h.frameKeyOf(url), key + 1)
  // A dead port is not reloaded.
  h.advance(5000)
  h.alive.set('http://localhost:54620/', false)
  await h.pool.pollNow()
  assert.equal(h.frameKeyOf(url), key + 1)
  h.alive.set('http://localhost:54620/', true)
  await h.pool.pollNow()
  assert.equal(h.frameKeyOf(url), key + 2)
  // This time the named Viewer answers: shown, connected, given context.
  h.pool.attachFrame(url, h.frameKeyOf(url), h.handle(url))
  assert.equal(h.receive({ source: h.frame(url), origin: 'http://localhost:54620', data: { type: 'os-optics.ready', instance_id: 'v6-a' } }), true)
  assert.equal(h.snap().state, 'connected')
  assert.equal(h.snap().visibleUrl, url)
  assert.ok(h.contexts(url).length > 0)
})

test('a non-aliased entry answered by another instance is not retried', async () => {
  const h = harness()
  const url = 'http://127.0.0.1:54630/'
  h.files.set('A', { kind: 'ok', text: endpointText(54630, 'v4-a') })
  h.pool.focus({ sessionId: 'A' })
  await h.pool.pollNow()
  h.pool.attachFrame(url, h.frameKeyOf(url), h.handle(url))
  assert.equal(h.receive({ source: h.frame(url), origin: 'http://127.0.0.1:54630', data: { type: 'os-optics.ready', instance_id: 'other' } }), false)
  const key = h.frameKeyOf(url)
  h.advance(120_000)
  await h.pool.pollNow()
  assert.equal(h.frameKeyOf(url), key)
  assert.equal(h.snap().refusal?.reason, 'wrong-instance')
})

test('an IPv6 Viewer is not used while anything answers on 127.0.0.1 at its port, and reloads once that is free', async () => {
  const h = harness()
  const url = 'http://[::1]:54640/'
  const twin = 'http://127.0.0.1:54640/'
  h.files.set('A', { kind: 'ok', text: endpointText(54640, 'v6-a', '[::1]') })
  h.alive.set(twin, true)
  h.pool.focus({ sessionId: 'A' })
  await h.pool.pollNow()
  assert.equal(h.snap().refusal?.reason, 'alias-ambiguous')
  assert.deepEqual(h.snap().entries, [], 'nothing is loaded')
  assert.deepEqual(h.probed, [twin], 'the alias is not even probed')
  // Free: the Viewer loads and connects.
  h.alive.set(twin, false)
  await h.pool.pollNow()
  h.pool.attachFrame(url, h.frameKeyOf(url), h.handle(url))
  assert.equal(h.receive({ source: h.frame(url), origin: 'http://localhost:54640', data: { type: 'os-optics.ready', instance_id: 'v6-a' } }), true)
  assert.equal(h.snap().state, 'connected')
  const key = h.frameKeyOf(url)
  // Something takes 127.0.0.1 on the port (say the IPv6 Viewer died and its probe would now reach that):
  // hidden, nothing posted, selections refused.
  h.alive.set(twin, true)
  await h.pool.pollNow()
  assert.equal(h.snap().refusal?.reason, 'alias-ambiguous')
  assert.equal(h.snap().visibleUrl, undefined)
  assert.equal(h.snap().entries[0]!.state, 'disconnected')
  const posts = h.posted.length
  h.post('os-optics.theme')
  assert.equal(h.posted.length, posts)
  assert.equal(h.select(url, 'stray'), false)
  // Free again: the entry reloads and must announce itself again.
  h.alive.set(twin, false)
  await h.pool.pollNow()
  assert.equal(h.frameKeyOf(url), key + 1)
  assert.equal(h.snap().state, 'connecting')
  h.pool.attachFrame(url, h.frameKeyOf(url), h.handle(url))
  assert.equal(h.receive({ source: h.frame(url), origin: 'http://localhost:54640', data: { type: 'os-optics.ready', instance_id: 'v6-a' } }), true)
  assert.equal(h.snap().state, 'connected')
})

test('a connected IPv6 Viewer whose frame loads a document that does not announce the instance is hidden until one does', async () => {
  const h = harness()
  const url = 'http://[::1]:54650/'
  const ready = (data: Record<string, unknown>) => h.receive({ source: h.frame(url), origin: 'http://localhost:54650', data: { type: 'os-optics.ready', ...data } })
  h.files.set('A', { kind: 'ok', text: endpointText(54650, 'v6-a', '[::1]') })
  h.pool.focus({ sessionId: 'A' })
  await h.pool.pollNow()
  h.pool.attachFrame(url, h.frameKeyOf(url), h.handle(url))
  assert.equal(ready({ instance_id: 'v6-a' }), true)
  h.pool.frameLoaded(url, h.frameKeyOf(url))
  assert.equal(h.snap().state, 'connected', 'the announcing document loaded')
  // The Viewer reloads itself and announces again (ready before or after its load): stays connected.
  assert.equal(ready({ instance_id: 'v6-a' }), true)
  h.pool.frameLoaded(url, h.frameKeyOf(url))
  assert.equal(h.snap().state, 'connected')
  // A document that never announces itself (it may come from 127.0.0.1 on the port).
  h.pool.frameLoaded(url, h.frameKeyOf(url))
  assert.equal(h.snap().state, 'connecting')
  assert.equal(h.snap().entries[0]!.state, 'connecting')
  const posts = h.posted.length
  h.post('os-optics.theme')
  assert.equal(h.posted.length, posts, 'nothing is posted to it')
  assert.equal(h.select(url, 'stray'), false)
  // Its own instance again: connected, context re-sent.
  const contexts = h.contexts(url).length
  assert.equal(ready({ instance_id: 'v6-a' }), true)
  assert.equal(h.snap().state, 'connected')
  assert.ok(h.contexts(url).length > contexts)
  // A ready without an instance from a connected frame hides it as well.
  assert.equal(ready({}), false)
  assert.equal(h.snap().rejected['missing-instance'], 1)
  assert.equal(h.snap().state, 'connecting')
  assert.equal(h.select(url, 'stray'), false)
  // A stale generation's load is ignored.
  assert.equal(ready({ instance_id: 'v6-a' }), true)
  h.pool.frameLoaded(url, h.frameKeyOf(url) - 1)
  assert.equal(h.snap().state, 'connected')
})

test('an IPv6 Viewer that announces after its load event is hidden on each new document until it announces again', async () => {
  const h = harness()
  const url = 'http://[::1]:54680/'
  const ready = () => h.receive({ source: h.frame(url), origin: 'http://localhost:54680', data: { type: 'os-optics.ready', instance_id: 'v6-a' } })
  h.files.set('A', { kind: 'ok', text: endpointText(54680, 'v6-a', '[::1]') })
  h.pool.focus({ sessionId: 'A' })
  await h.pool.pollNow()
  h.pool.attachFrame(url, h.frameKeyOf(url), h.handle(url))
  // First document: load, then ready (after async start-up).
  h.pool.frameLoaded(url, h.frameKeyOf(url))
  assert.equal(ready(), true)
  assert.equal(h.snap().state, 'connected')
  // A new document loads: the previous document's ready does not count for it.
  h.pool.frameLoaded(url, h.frameKeyOf(url))
  assert.equal(h.snap().state, 'connecting')
  const posts = h.posted.length
  h.post('os-optics.theme')
  assert.equal(h.posted.length, posts)
  assert.equal(h.select(url, 'stray'), false)
  assert.equal(ready(), true)
  assert.equal(h.snap().state, 'connected')
})

test('a non-aliased Viewer is not hidden by a load without a ready', async () => {
  const h = harness()
  const url = 'http://127.0.0.1:54660/'
  h.files.set('A', { kind: 'ok', text: endpointText(54660, 'v4-a') })
  h.pool.focus({ sessionId: 'A' })
  await h.pool.pollNow()
  assert.equal(h.mountAndReady(url, 'v4-a'), true)
  h.pool.frameLoaded(url, h.frameKeyOf(url))
  h.pool.frameLoaded(url, h.frameKeyOf(url))
  assert.equal(h.snap().state, 'connected')
})

test('an IPv6 Viewer another Session confirmed is not reloaded by the alias retry for a descriptor naming another instance', async () => {
  const h = harness()
  const url = 'http://[::1]:54670/'
  h.files.set('S1', { kind: 'ok', text: endpointText(54670, 'v6-a', '[::1]', '2026-12-11T01:00:00Z') })
  h.files.set('S2', { kind: 'ok', text: endpointText(54670, 'v6-z', '[::1]') })
  h.pool.focus({ sessionId: 'S1' })
  await h.pool.pollNow()
  h.pool.attachFrame(url, h.frameKeyOf(url), h.handle(url))
  assert.equal(h.receive({ source: h.frame(url), origin: 'http://localhost:54670', data: { type: 'os-optics.ready', instance_id: 'v6-a' } }), true)
  h.pool.frameLoaded(url, h.frameKeyOf(url))
  h.pool.focus({ sessionId: 'S2' })
  await h.pool.pollNow()
  // No start time to order it: treated as a restart once, and the frame answers with S1's instance
  // (its ready, then its load event, as the browser delivers them).
  h.pool.attachFrame(url, h.frameKeyOf(url), h.handle(url))
  assert.equal(h.receive({ source: h.frame(url), origin: 'http://localhost:54670', data: { type: 'os-optics.ready', instance_id: 'v6-a' } }), false)
  h.pool.frameLoaded(url, h.frameKeyOf(url))
  assert.equal(h.snap().refusal?.reason, 'wrong-instance')
  const key = h.frameKeyOf(url)
  for (let i = 0; i < 6; i += 1) {
    h.advance(1_000)
    await h.pool.pollNow()
    assert.equal(h.snap().refusal?.reason, 'wrong-instance')
  }
  for (let i = 0; i < 6; i += 1) {
    h.advance(30_000)
    await h.pool.pollNow()
  }
  assert.equal(h.frameKeyOf(url), key, 'no hidden reloads of S1\'s Viewer')
  h.pool.focus({ sessionId: 'S1' })
  await h.pool.pollNow()
  assert.equal(h.snap().state, 'connected')
  assert.equal(h.frameKeyOf(url), key)
})

test('an IPv6 descriptor without instance_id is refused before anything is probed', async () => {
  const h = harness()
  h.files.set('A', { kind: 'ok', text: JSON.stringify({ url: 'http://[::1]:54620/', embed: true }) })
  h.pool.focus({ sessionId: 'A' })
  await h.pool.pollNow()
  assert.equal(h.snap().refusal?.reason, 'instance-required')
  assert.equal(h.counts.probes, 0)
  assert.equal(h.snap().entries.length, 0)
})

test('an IPv6 descriptor whose alias is the page origin is refused', async () => {
  const h = harness(undefined, 'http://localhost:54630')
  h.files.set('A', { kind: 'ok', text: endpointText(54630, 'a', '[::1]') })
  h.pool.focus({ sessionId: 'A' })
  await h.pool.pollNow()
  assert.equal(h.snap().refusal?.reason, 'host-origin')
  assert.equal(h.counts.probes, 0)
})

test('Viewer messages are accepted only on their own boundary window', async () => {
  const h = harness()
  const url = 'http://127.0.0.1:54700/'
  h.files.set('A', { kind: 'ok', text: endpointText(54700, 'a') })
  h.pool.focus({ sessionId: 'A' })
  await h.pool.pollNow()
  h.mountAndReady(url, 'a')
  const ctx = h.contexts(url).at(-1)!.context_id
  const selection = { source: h.frame(url), origin: 'http://127.0.0.1:54700', data: { type: 'os-optics.selection', node_id: 'n', context_id: ctx } }
  assert.equal(h.receive(selection, h.TOP), false, 'posted to the DSH window (top) instead of its parent')
  assert.equal(h.snap().rejected['wrong-receiver'], 1)
  assert.equal(h.receive(selection, { boundary: 'other' }), false)
  assert.equal(h.snap().rejected['wrong-receiver'], 2)
  assert.equal(h.receive(selection), true)
  // A stale handle (older generation) cannot replace the current one.
  h.pool.attachFrame(url, 0, { window: {}, receiver: {}, post: () => true })
  assert.equal(h.receive(selection), true)
  // Detaching an older generation keeps the current handle.
  h.pool.attachFrame(url, 0, null)
  assert.equal(h.receive(selection), true)
  h.pool.attachFrame(url, h.frameKeyOf(url), null)
  assert.equal(h.receive(selection), false)
})

test('a redirect re-probe does not clear a navigation block that arrived while it ran', async () => {
  const h = harness()
  const url = 'http://127.0.0.1:54800/'
  h.files.set('A', { kind: 'ok', text: endpointText(54800, 'a') })
  h.pool.focus({ sessionId: 'A' })
  await h.pool.pollNow()
  h.mountAndReady(url, 'a')
  h.redirects.add(url)
  await h.pool.pollNow()
  assert.equal(h.snap().refusal?.reason, 'redirect')
  // The URL answers again, but while that probe runs the hidden Viewer navigates away.
  h.redirects.delete(url)
  const release = h.holdProbe()
  const tick = h.pool.pollNow()
  await new Promise(r => setTimeout(r, 0))
  h.pool.frameBlocked(url, h.frameKeyOf(url), 'navigation-blocked', 'http://127.0.0.1:1')
  release()
  await tick
  await h.pool.pollNow()
  assert.equal(h.snap().refusal?.reason, 'navigation-blocked')
  assert.equal(h.snap().entries[0]!.blocked?.reason, 'navigation-blocked')
  assert.equal(h.snap().entries[0]!.frameKey, 1, 'not reloaded for the same descriptor')
  assert.equal(h.snap().visibleUrl, undefined)
})

test('a descriptor that keeps redirecting is recorded once', async () => {
  const h = harness()
  const url = 'http://127.0.0.1:54900/'
  h.redirects.add(url)
  h.files.set('A', { kind: 'ok', text: endpointText(54900, 'a') })
  h.pool.focus({ sessionId: 'A' })
  for (let i = 0; i < 4; i++) await h.pool.pollNow()
  assert.equal(h.snap().boundaryBlocks.length, 1)
  assert.equal(h.snap().refusal?.reason, 'redirect')
})

test("a descriptor naming the page's own origin is refused before anything is probed", async () => {
  const h = harness(undefined, 'http://127.0.0.1:55000')
  h.files.set('A', { kind: 'ok', text: endpointText(55000, 'a') })
  h.pool.focus({ sessionId: 'A' })
  await h.pool.pollNow()
  assert.equal(h.snap().refusal?.reason, 'host-origin')
  assert.equal(h.counts.probes, 0)
  // Another spelling of loopback is another origin, and is embedded as usual.
  h.files.set('A', { kind: 'ok', text: endpointText(55000, 'a', 'localhost') })
  await h.pool.pollNow()
  assert.equal(h.snap().state, 'connecting')
})

test('an explicit :80 loopback Viewer gets a boundary (its origin omits the default port)', async () => {
  const h = harness()
  h.files.set('A', { kind: 'ok', text: endpointText(80, 'a') })
  h.pool.focus({ sessionId: 'A' })
  await h.pool.pollNow()
  assert.equal(h.snap().state, 'connecting')
  assert.equal(h.snap().visibleUrl, 'http://127.0.0.1/')
})
