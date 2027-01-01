import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, createHmac } from 'node:crypto'
import { inspect } from 'node:util'
import {
  DOWNLOAD_CAPABILITY, DOWNLOAD_MIN_INTERVAL_MS, RECOMPUTE_HOLD_MS, frameDisplayable, PROBE_TIMEOUT_MAX_MS, PROOF_TTL_MS, RECOVERY_RECHALLENGES, REFUSALS_BEFORE_DISCONNECT, SLOW_GRACE_MS, SLOW_MISSES_BEFORE_DISCONNECT, ViewerPool, type EndpointRead, type ViewerPoolDeps,
} from '../../src/client/viewer-pool.ts'
import { PROBE_TIMEOUT_MS } from '../../src/client/viewer-frame.ts'

/** The secret a fake Viewer instance holds (32 bytes, unpadded base64url, like the Kit's). */
const secretFor = (instance: string): string => createHash('sha256').update(`secret:${instance}`).digest('base64url')

/** The Kit's v1 proof, computed independently of the code under test (node:crypto, not WebCrypto). */
const proofFor = (secret: string, nonce: string, instance: string, origin: string): string =>
  createHmac('sha256', Buffer.from(secret, 'base64url')).update(JSON.stringify(['os-optics.viewer-auth.v1', nonce, instance, origin]), 'utf8').digest('base64url')

function endpointText(port: number, instance: string, host = '127.0.0.1', startedAt?: string, secret = secretFor(instance)): string {
  return JSON.stringify({ url: `http://${host}:${port}/`, instance_id: instance, secret, embed: true, ...(startedAt === undefined ? {} : { started_at: startedAt }) })
}

const tick = (): Promise<void> => new Promise(r => { setImmediate(r) })

/**
 * A pool over fake files (one per Session), fake liveness, a manual clock and
 * fake Viewer documents. Each loaded document is one instance (by default the
 * one its entry's descriptor names) and, like the Kit's embed bridge, answers
 * the latest challenge naming its own instance with a proof from that
 * instance's secret, then posts `ready`; a challenge for another instance is
 * ignored.
 */
function harness(capacity?: number, hostOrigin?: string, save?: ViewerPoolDeps['save'], recompute?: ViewerPoolDeps['recompute']) {
  const files = new Map<string, EndpointRead>()
  const alive = new Map<string, boolean>()
  /** URLs whose probe reports a redirect out of their origin. */
  const redirects = new Set<string>()
  /** URLs whose probe times out (a busy machine: the Viewer may still be there). */
  const slow = new Set<string>()
  /** URLs whose server signs no proof (another process holds the port): their documents answer no challenge. */
  const proofless = new Set<string>()
  /** Timeout the pool passed to each probe. */
  const probeTimeouts: number[] = []
  let clock = 0
  /** The pool's scheduled callbacks (a waiting save), run by `advance` when their time comes. */
  let timers: { at: number; fn: () => void }[] = []
  const posted: { url: string; data: any; target: string }[] = []
  /** Fake Viewer windows (the `event.source` of their messages), one per URL. */
  const frames = new Map<string, { viewer: string }>()
  /** Fake boundary windows (the window Viewer messages are delivered to). */
  const receivers = new Map<unknown, { boundary: string }>()
  /** Instance served at a URL from now on (what the next loaded document is). */
  const serving = new Map<string, string>()
  /** Secret an instance actually holds, when not `secretFor(instance)`. */
  const secrets = new Map<string, string>()
  /** The loaded document at a URL: its instance, capabilities and latest challenge seq. */
  const documents = new Map<string, { instance: string; capabilities: string[]; seq: number }>()
  const proofs: { url: string; data: any }[] = []
  const TOP = { top: true }
  let auto = true
  let gate: Promise<void> | undefined
  let probeGate: Promise<void> | undefined
  const counts = { reads: 0, probes: 0 }
  const pool = new ViewerPool({
    readEndpoint: async (focus) => {
      counts.reads += 1
      if (gate !== undefined) await gate
      return files.get(focus.sessionId) ?? { kind: 'missing' }
    },
    probe: async (url, _signal, timeoutMs) => {
      counts.probes += 1
      probeTimeouts.push(timeoutMs)
      if (probeGate !== undefined) await probeGate
      if (redirects.has(url)) return 'redirect'
      if (slow.has(url)) return 'timeout'
      return (alive.get(url) ?? true) ? 'alive' : 'dead'
    },
    now: () => clock,
    schedule: (fn, ms) => {
      const timer = { at: clock + ms, fn }
      timers.push(timer)
      return () => { timers = timers.filter(t => t !== timer) }
    },
    pollMs: 1_000_000,
    readyTimeoutMs: 5000,
    authTimeoutMs: 3000,
    ...(capacity === undefined ? {} : { capacity }),
    ...(hostOrigin === undefined ? {} : { hostOrigin }),
    ...(save === undefined ? {} : { save }),
    ...(recompute === undefined ? {} : { recompute }),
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
  const entryOf = (url: string) => pool.snapshot.getSnapshot().entries.find(e => e.url === url)
  const frameKeyOf = (url: string) => entryOf(url)?.frameKey ?? 0
  const originOf = (url: string) => new URL(url).origin
  /** Deliver a message the way the browser would: to the boundary of the sending Viewer window, else to the DSH window. */
  const receive = (event: { source: unknown; origin: string; data: unknown }, receiver: unknown = receivers.get(event.source) ?? TOP) =>
    pool.handleMessage(event, receiver)
  /** The Viewer document at `url` answers a challenge (Kit bridge behaviour). */
  const answer = (url: string, challenge: { nonce: string; instance_id: string }, seq: number) => {
    const doc = documents.get(url)
    if (doc === undefined || doc.seq !== seq || challenge.instance_id !== doc.instance || proofless.has(url)) return
    const secret = secrets.get(doc.instance) ?? secretFor(doc.instance)
    const proof = { type: 'os-optics.auth.proof', v: 1, nonce: challenge.nonce, instance_id: doc.instance, proof: proofFor(secret, challenge.nonce, doc.instance, originOf(url)) }
    proofs.push({ url, data: proof })
    receive({ source: frame(url), origin: originOf(url), data: proof })
    receive({ source: frame(url), origin: originOf(url), data: { type: 'os-optics.ready', v: 1, instance_id: doc.instance, page: 'fixture', capabilities: doc.capabilities } })
  }
  /** The mounted boundary for `url`'s current iframe generation. */
  const handle = (url: string) => ({
    window: frame(url),
    receiver: receivers.get(frame(url)),
    post: (data: any, target: string) => {
      posted.push({ url, data, target })
      const doc = documents.get(url)
      if (data?.type === 'os-optics.auth.challenge' && doc !== undefined && data.instance_id === doc.instance) {
        // A challenge for another instance is ignored and does not cancel the one being answered.
        doc.seq += 1
        const seq = doc.seq
        if (auto) queueMicrotask(() => { answer(url, data, seq) })
      }
      return true
    },
  })
  const settle = async () => {
    for (let i = 0; i < 4; i++) {
      await tick()
      await pool.idle()
    }
  }
  /** Mount the entry's iframe (if needed) and load a document there, serving `instance` (default: the descriptor's). */
  const load = async (url: string, instance?: string, capabilities: string[] = ['context']) => {
    if (instance !== undefined) serving.set(url, instance)
    const entry = entryOf(url)
    const served = serving.get(url) ?? entry?.endpoint.instanceId ?? 'unknown'
    documents.set(url, { instance: served, capabilities, seq: 0 })
    pool.attachFrame(url, frameKeyOf(url), handle(url))
    pool.frameLoaded(url, frameKeyOf(url))
    await settle()
  }
  /** Load and let the document authenticate; true when the entry is then shown connected. */
  const mountAndReady = async (url: string, instance?: string, capabilities?: string[]) => {
    await load(url, instance, capabilities)
    const s = pool.snapshot.getSnapshot()
    const entry = entryOf(url)
    return s.visibleUrl === url && entry?.state === 'connected' && entry.authed
  }
  /** A selection message as the document at `url` would post it. */
  const selection = (url: string, nodeId: string, contextId?: string, instance = documents.get(url)?.instance ?? 'unknown') => ({
    type: 'os-optics.selection', v: 1, instance_id: instance, node_id: nodeId, ...(contextId === undefined ? {} : { context_id: contextId }),
  })
  /** Post a selection from the iframe at `url`. */
  const select = (url: string, nodeId: string, contextId?: string) =>
    receive({ source: frame(url), origin: originOf(url), data: selection(url, nodeId, contextId) })
  const contexts = (url?: string) => posted.filter(p => p.data.type === 'os-optics.context' && (url === undefined || p.url === url)).map(p => p.data)
  const selects = (url?: string) => posted.filter(p => p.data.type === 'os-optics.select' && (url === undefined || p.url === url)).map(p => p.data)
  const challenges = (url?: string) => posted.filter(p => p.data.type === 'os-optics.auth.challenge' && (url === undefined || p.url === url)).map(p => p.data)
  return {
    pool, files, alive, redirects, slow, proofless, probeTimeouts, posted, proofs, serving, secrets, documents, frame, handle, receive, frameKeyOf, entryOf, TOP, counts,
    load, mountAndReady, select, selection, contexts, selects, challenges, settle, answer,
    manual: () => { auto = false },
    automatic: () => { auto = true },
    snap: () => pool.snapshot.getSnapshot(),
    poll: async () => { await pool.pollNow(); await settle() },
    post: (type: 'os-optics.theme') => pool.post({ type, v: 1, theme: 'dark' }),
    advance: (ms: number) => {
      clock += ms
      const due = timers.filter(t => t.at <= clock)
      timers = timers.filter(t => t.at > clock)
      for (const t of due) t.fn()
    },
    hold: () => { let release!: () => void; gate = new Promise(r => { release = r }); return () => { gate = undefined; release() } },
    holdProbe: () => { let release!: () => void; probeGate = new Promise(r => { release = r }); return () => { probeGate = undefined; release() } },
  }
}

test('walks no-session → no-endpoint → connecting → connected → disconnected → connected', async () => {
  const h = harness()
  assert.equal(h.snap().state, 'no-session')
  h.pool.focus({ sessionId: 'A' })
  await h.poll()
  assert.equal(h.snap().state, 'no-endpoint')

  h.files.set('A', { kind: 'ok', text: endpointText(43123, 'a') })
  await h.poll()
  assert.equal(h.snap().state, 'connecting')
  assert.equal(h.snap().visibleUrl, 'http://127.0.0.1:43123/')
  assert.equal(await h.mountAndReady('http://127.0.0.1:43123/', 'a'), true)
  assert.equal(h.snap().state, 'connected')
  const ctx = h.posted.find(p => p.data.type === 'os-optics.context')
  assert.equal(ctx?.target, 'http://127.0.0.1:43123')
  assert.equal(ctx?.data.session_id, 'A')

  assert.equal(h.pool.post({ type: 'os-optics.theme', v: 1, theme: 'dark' }), true)
  assert.deepEqual(h.posted.at(-1), { url: 'http://127.0.0.1:43123/', data: { type: 'os-optics.theme', v: 1, theme: 'dark' }, target: 'http://127.0.0.1:43123' })

  h.alive.set('http://127.0.0.1:43123/', false)
  await h.poll()
  assert.equal(h.snap().state, 'connected', 'one missed probe is tolerated')
  await h.poll()
  assert.equal(h.snap().state, 'disconnected')
  assert.equal(h.pool.post({ type: 'os-optics.theme', v: 1, theme: 'dark' }), false)

  const key = h.snap().entries[0]!.frameKey
  h.alive.set('http://127.0.0.1:43123/', true)
  await h.poll()
  assert.equal(h.snap().state, 'connected', 'the same document proved itself again')
  assert.equal(h.snap().entries[0]!.frameKey, key, 'recovery re-challenges the kept frame instead of reloading it')
  assert.deepEqual(h.snap().history.map(x => x.state), ['no-session', 'no-endpoint', 'connecting', 'connected', 'disconnected', 'connected'])
  assert.equal(h.pool.post({ type: 'os-optics.theme', v: 1, theme: 'dark' }), true)
})

test('a focus change reuses a cached entry without a remount and evicts the least recently used hidden one at capacity', async () => {
  const h = harness()
  const urls: string[] = []
  for (const [i, sid] of ['A', 'B', 'C', 'D'].entries()) {
    h.files.set(sid, { kind: 'ok', text: endpointText(41000 + i, sid) })
    h.pool.focus({ sessionId: sid })
    h.advance(10)
    await h.poll()
    const url = `http://127.0.0.1:${41000 + i}/`
    urls.push(url)
    await h.mountAndReady(url, sid)
    assert.equal(h.snap().visibleUrl, url)
  }
  assert.equal(h.snap().entries.length, 4)

  // Return to A: same entry, same frameKey (no reload), visible again, context resent.
  h.pool.focus({ sessionId: 'A' })
  h.advance(10)
  await h.poll()
  const a = h.snap().entries.find(e => e.url === urls[0])!
  assert.equal(h.snap().visibleUrl, urls[0])
  assert.equal(a.frameKey, 1)
  assert.equal(h.snap().state, 'connected')
  assert.equal(h.posted.filter(p => p.url === urls[0] && p.data.type === 'os-optics.context').length, 2)

  // A fifth workspace evicts B (least recently used and hidden), never the visible one.
  h.files.set('E', { kind: 'ok', text: endpointText(41004, 'E') })
  h.pool.focus({ sessionId: 'E' })
  h.advance(10)
  await h.poll()
  const remaining = h.snap().entries.map(e => e.url)
  assert.equal(remaining.length, 4)
  assert.ok(!remaining.includes(urls[1]!), 'B was evicted')
  assert.deepEqual(h.snap().evictions.map(e => e.url), [urls[1]])
  // Insertion order is kept, so surviving iframes never move in the DOM.
  assert.deepEqual(remaining, [urls[0], urls[2], urls[3], 'http://127.0.0.1:41004/'])
})

test('a hidden Viewer that has stopped leaves the pool; a slow one, a running one and the visible one stay', async () => {
  const h = harness()
  const url = (i: number) => `http://127.0.0.1:${41000 + i}/`
  for (const [i, sid] of ['A', 'B', 'C', 'D'].entries()) {
    h.files.set(sid, { kind: 'ok', text: endpointText(41000 + i, sid) })
    h.pool.focus({ sessionId: sid })
    h.advance(10)
    await h.poll()
    await h.mountAndReady(url(i), sid)
  }
  h.alive.set(url(0), false) // hidden, stopped
  h.slow.add(url(1)) // hidden, busy
  h.alive.set(url(3), false) // visible: the poll's business
  await h.pool.releaseStopped()
  assert.equal(h.snap().entries.length, 4, 'one refusal is not enough')
  h.alive.set(url(0), true)
  await h.pool.releaseStopped()
  h.alive.set(url(0), false)
  await h.pool.releaseStopped()
  assert.equal(h.snap().entries.length, 4, 'an answer starts the count again')
  await h.pool.releaseStopped()
  assert.deepEqual(h.snap().entries.map(e => e.url), [url(1), url(2), url(3)])
  assert.deepEqual(h.snap().evictions.map(e => e.url), [url(0)])
  assert.equal(h.snap().visibleUrl, url(3))

  // Its project is shown again: the Viewer that runs then loads as a new one.
  h.alive.set(url(0), true)
  h.pool.focus({ sessionId: 'A' })
  h.advance(10)
  await h.poll()
  await h.mountAndReady(url(0), 'A')
  assert.equal(h.snap().state, 'connected')

  // Shown while the answer was on its way: it stays.
  h.pool.focus({ sessionId: 'B' })
  h.slow.clear()
  await h.poll()
  h.alive.set(url(0), false)
  await h.pool.releaseStopped()
  const release = h.holdProbe()
  const asked = h.pool.releaseStopped()
  h.pool.focus({ sessionId: 'A' })
  const shown = h.poll()
  await h.settle()
  release()
  await Promise.all([asked, shown])
  assert.ok(h.entryOf(url(0)) !== undefined)
})

test('sessions sharing a Viewer URL reuse one iframe and get a fresh context per focus', async () => {
  const h = harness()
  const url = 'http://127.0.0.1:42000/'
  h.files.set('main', { kind: 'ok', text: endpointText(42000, 'shared') })
  h.files.set('feature', { kind: 'ok', text: endpointText(42000, 'shared') })
  h.pool.focus({ sessionId: 'main', workspacePath: '/w/repo', workspaceName: 'repo', branch: 'main' })
  await h.poll()
  await h.mountAndReady(url, 'shared')
  h.pool.focus({ sessionId: 'feature', workspacePath: '/w/repo-feature', workspaceName: 'repo-feature', branch: 'feature' })
  await h.poll()
  assert.equal(h.snap().entries.length, 1)
  assert.equal(h.snap().entries[0]!.frameKey, 1)
  const contexts = h.posted.filter(p => p.data.type === 'os-optics.context').map(p => p.data)
  assert.deepEqual(contexts.map(c => [c.session_id, c.branch]), [['main', 'main'], ['feature', 'feature']])
  assert.notEqual(contexts[0].context_id, contexts[1].context_id)

  // A selection echoing the previous context is stale; the current one is accepted.
  const win = h.frame(url)
  assert.equal(h.receive({ source: win, origin: 'http://127.0.0.1:42000', data: h.selection(url, 'n1', contexts[0].context_id) }), false)
  assert.equal(h.snap().rejected['stale-context'], 1)
  assert.equal(h.receive({ source: win, origin: 'http://127.0.0.1:42000', data: h.selection(url, 'n2', contexts[1].context_id) }), true)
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
  h.files.set('B', { kind: 'ok', text: endpointText(44001, 'b') })
  h.pool.focus({ sessionId: 'A' })
  await h.poll()
  await h.mountAndReady('http://127.0.0.1:44000/')
  h.pool.focus({ sessionId: 'B' })
  await h.poll()
  await h.mountAndReady('http://127.0.0.1:44001/')
  const hidden = h.frame('http://127.0.0.1:44000/')
  assert.equal(h.receive({ source: hidden, origin: 'http://127.0.0.1:44000', data: h.selection('http://127.0.0.1:44000/', 'x') }), false)
  assert.equal(h.snap().rejected['not-focused'], 1)
  assert.equal(h.receive({ source: {}, origin: 'http://127.0.0.1:44001', data: h.selection('http://127.0.0.1:44001/', 'x') }), false)
  assert.equal(h.snap().rejected['wrong-source'], 1)
  assert.equal(h.receive({ source: h.frame('http://127.0.0.1:44001/'), origin: 'http://127.0.0.1:44000', data: h.selection('http://127.0.0.1:44001/', 'x') }), false)
  assert.equal(h.snap().rejected['wrong-origin'], 1)
  // Outbound messages go only to the visible entry.
  h.posted.length = 0
  h.pool.post({ type: 'os-optics.select', v: 1, node_id: 'n' })
  assert.deepEqual(h.posted.map(p => p.url), ['http://127.0.0.1:44001/'])
})

test('a restarted Viewer on the same URL reloads its entry; a refused or missing endpoint hides the pool', async () => {
  const h = harness()
  h.files.set('A', { kind: 'ok', text: endpointText(45000, 'one') })
  h.pool.focus({ sessionId: 'A' })
  await h.poll()
  await h.mountAndReady('http://127.0.0.1:45000/', 'one')
  h.files.set('A', { kind: 'ok', text: endpointText(45000, 'two') })
  await h.poll()
  assert.equal(h.snap().entries[0]!.frameKey, 2)
  assert.equal(h.snap().state, 'connecting')

  h.files.set('A', { kind: 'ok', text: JSON.stringify({ url: 'http://10.0.0.2:45000/' }) })
  await h.poll()
  assert.equal(h.snap().state, 'refused')
  assert.equal(h.snap().refusal?.reason, 'not-loopback')
  assert.equal(h.snap().visibleUrl, undefined)
  assert.equal(h.snap().entries.length, 1, 'the cached entry stays mounted')

  h.files.set('A', { kind: 'missing' })
  await h.poll()
  assert.equal(h.snap().state, 'no-endpoint')
})

test('a connecting Viewer that never announces itself is reloaded after the ready timeout', async () => {
  const h = harness()
  h.files.set('A', { kind: 'ok', text: endpointText(46000, 'a') })
  h.pool.focus({ sessionId: 'A' })
  await h.poll()
  assert.equal(h.snap().entries[0]!.frameKey, 1)
  h.advance(6000)
  await h.poll()
  assert.equal(h.snap().entries[0]!.frameKey, 2)
})

test('capacity is capped at four', () => {
  assert.equal(harness(9).snap().capacity, 4)
  assert.equal(harness(2).snap().capacity, 2)
})

test('a frame that cannot prove the instance its descriptor names is never shown or messaged', async () => {
  const h = harness()
  const url = 'http://127.0.0.1:47000/'
  h.files.set('A', { kind: 'ok', text: endpointText(47000, 'expected') })
  h.pool.focus({ sessionId: 'A', workspacePath: '/w/a' })
  await h.poll()
  // Another Viewer answers at that port: it ignores a challenge naming another instance.
  assert.equal(await h.mountAndReady(url, 'someone-else'), false)
  assert.equal(h.snap().state, 'connecting')
  assert.equal(h.entryOf(url)!.authed, false)
  assert.equal(h.challenges(url).at(-1)?.instance_id, 'expected')
  // Its own messages are not taken, and nothing is sent to it.
  assert.equal(h.select(url, 'n'), false)
  assert.equal(h.snap().rejected.unauthenticated, 1)
  assert.equal(h.pool.post({ type: 'os-optics.select', v: 1, node_id: 'n' }), false)
  assert.equal(h.contexts().length + h.selects().length, 0, 'no context to an unproven Viewer')
  h.advance(3001)
  await h.poll()
  assert.equal(h.snap().state, 'refused')
  assert.equal(h.snap().refusal?.reason, 'auth-timeout')
  assert.equal(h.snap().visibleUrl, undefined, 'the unproven Viewer is not shown')
  await h.poll()
  assert.equal(h.snap().refusal?.reason, 'auth-timeout', 'polling keeps it refused')
  assert.equal(h.snap().entries[0]!.frameKey, 1, 'no reload before the backoff')
  // After the backoff the frame is reloaded; the named Viewer now answers and is shown.
  h.serving.set(url, 'expected')
  h.advance(5001)
  await h.poll()
  assert.equal(h.snap().entries[0]!.frameKey, 2)
  assert.equal(await h.mountAndReady(url), true)
  assert.equal(h.snap().state, 'connected')
  assert.equal(h.snap().visibleUrl, url)
  assert.equal(h.entryOf(url)!.verifiedInstanceId, 'expected')
  assert.equal(h.contexts(url).length, 1)
})

test('ready timeouts back off instead of reloading at a fixed rate', async () => {
  const h = harness()
  h.files.set('A', { kind: 'ok', text: endpointText(48000, 'a') })
  h.pool.focus({ sessionId: 'A' })
  await h.poll()
  const keys: number[] = []
  for (let t = 0; t < 60; t++) {
    h.advance(1000)
    await h.poll()
    keys.push(h.snap().entries[0]!.frameKey)
  }
  // Reloads after ~5 s, then ~10 s, then ~20 s, then ~40 s (readyTimeoutMs 5000 in this harness).
  const reloadsAt = keys.flatMap((k, i) => (i > 0 && k !== keys[i - 1] ? [i + 1] : (i === 0 && k !== 1 ? [1] : [])))
  assert.deepEqual(reloadsAt.map((at, i) => (i === 0 ? at : at - reloadsAt[i - 1]!)), [6, 11, 21])
})

test('a Viewer document that loads again is challenged again and gets its context re-sent', async () => {
  const h = harness()
  const url = 'http://127.0.0.1:49000/'
  h.files.set('A', { kind: 'ok', text: endpointText(49000, 'a') })
  h.pool.focus({ sessionId: 'A' })
  await h.poll()
  await h.mountAndReady(url, 'a')
  await h.mountAndReady(url, 'a')
  assert.equal(h.snap().entries[0]!.loadSeq, 2)
  assert.equal(h.snap().entries[0]!.readySeq, 2)
  assert.equal(h.challenges(url).length, 2)
  assert.notEqual(h.challenges(url)[0].nonce, h.challenges(url)[1].nonce)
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
    await h.poll()
    await h.mountAndReady(`http://127.0.0.1:${51000 + i}/`, sid)
  }
  const dead = 'http://127.0.0.1:51009/'
  h.alive.set(dead, false)
  h.files.set('E', { kind: 'ok', text: endpointText(51009, 'E') })
  h.pool.focus({ sessionId: 'E' })
  h.advance(10)
  await h.poll()
  await h.poll()
  assert.equal(h.snap().state, 'disconnected')
  assert.equal(h.snap().visibleUrl, undefined)
  assert.equal(h.snap().entries.length, 4)
  assert.ok(h.snap().entries.every(e => e.url !== dead && e.frameKey === 1 && e.state === 'connected'), 'cached Viewers untouched')
  assert.deepEqual(h.snap().evictions, [])

  // Once it answers, it is added and only then evicts the least recently used hidden entry.
  h.alive.set(dead, true)
  await h.poll()
  assert.equal(h.snap().visibleUrl, dead)
  assert.deepEqual(h.snap().evictions.map(e => e.url), ['http://127.0.0.1:51000/'])
})

test('an older descriptor for a cached URL is refused without reloading or showing that Viewer', async () => {
  const h = harness()
  const url = 'http://127.0.0.1:52000/'
  h.files.set('live', { kind: 'ok', text: endpointText(52000, 'live', '127.0.0.1', '2026-12-11T10:00:00Z') })
  h.files.set('old', { kind: 'ok', text: endpointText(52000, 'gone', '127.0.0.1', '2026-12-10T09:00:00Z') })
  h.pool.focus({ sessionId: 'live' })
  await h.poll()
  await h.mountAndReady(url, 'live')
  const probes = h.counts.probes
  h.pool.focus({ sessionId: 'old' })
  await h.poll()
  assert.equal(h.snap().state, 'refused')
  assert.equal(h.snap().refusal?.reason, 'stale-descriptor')
  assert.equal(h.snap().visibleUrl, undefined)
  assert.equal(h.snap().entries[0]!.frameKey, 1, 'the live Viewer is not reloaded')
  assert.equal(h.counts.probes, probes, 'not even probed')
  assert.equal(h.contexts(url).length, 1, 'the old Session context never reaches the live Viewer')

  h.pool.focus({ sessionId: 'live' })
  await h.poll()
  assert.equal(h.snap().state, 'connected')
  assert.equal(h.snap().entries[0]!.frameKey, 1)
})

test('an unordered mismatched descriptor reloads once; the wrong Viewer stays hidden and its own Session reuses it', async () => {
  const h = harness()
  const url = 'http://127.0.0.1:53000/'
  h.files.set('A', { kind: 'ok', text: endpointText(53000, 'a') })
  h.files.set('B', { kind: 'ok', text: endpointText(53000, 'b-old') })
  h.pool.focus({ sessionId: 'A' })
  await h.poll()
  await h.mountAndReady(url, 'a')
  h.pool.focus({ sessionId: 'B' })
  await h.poll()
  assert.equal(h.snap().entries[0]!.frameKey, 2, 'no start times: treated as a restart')
  assert.equal(h.select(url, 'too-early'), false, 'the old frame is detached by the reload')
  assert.equal(h.snap().rejected['wrong-source'], 1)
  h.pool.attachFrame(url, h.frameKeyOf(url), h.handle(url)) // the new boundary loaded
  assert.equal(h.select(url, 'too-early'), false, 'the reloading frame may not select yet')
  assert.equal(h.snap().rejected.unauthenticated, 1)
  assert.equal(await h.mountAndReady(url, 'a'), false, 'but the URL still serves A')
  assert.equal(h.snap().refusal?.reason, 'wrong-instance')
  assert.equal(h.snap().visibleUrl, undefined)
  await h.poll()
  assert.equal(h.snap().entries[0]!.frameKey, 2, 'no reload loop')
  assert.ok(h.contexts(url).every(c => c.session_id === 'A'), 'B context never sent')

  h.pool.focus({ sessionId: 'A' })
  await h.poll()
  assert.equal(h.snap().state, 'connected')
  assert.equal(h.snap().visibleUrl, url)
  assert.equal(h.snap().entries[0]!.frameKey, 2, "A's descriptor adopts the loaded frame")
  assert.equal(h.snap().entries[0]!.endpoint.instanceId, 'a')
  assert.equal(h.contexts(url).at(-1)?.session_id, 'A')

  // Alternating focus never reloads the live Viewer again for the refuted descriptor.
  for (let i = 0; i < 3; i++) {
    h.pool.focus({ sessionId: 'B' })
    await h.poll()
    assert.equal(h.snap().refusal?.reason, 'wrong-instance')
    h.pool.focus({ sessionId: 'A' })
    await h.poll()
    assert.equal(h.snap().state, 'connected')
  }
  assert.equal(h.snap().entries[0]!.frameKey, 2)

  // If the URL's instance changes, the refutation no longer holds and B may restart it.
  await h.mountAndReady(url, 'b-old')
  h.pool.focus({ sessionId: 'B' })
  await h.poll()
  assert.notEqual(h.snap().refusal?.reason, 'wrong-instance')
})

test('a wrong-instance reload keeps the live Viewer start time, so an older descriptor stays refused as stale', async () => {
  const h = harness()
  const url = 'http://127.0.0.1:53100/'
  h.files.set('A', { kind: 'ok', text: endpointText(53100, 'a', '127.0.0.1', '2026-12-11T10:00:00Z') })
  h.files.set('S', { kind: 'ok', text: endpointText(53100, 'old', '127.0.0.1', '2026-01-01T00:00:00Z') })
  h.files.set('D', { kind: 'ok', text: endpointText(53100, 'other') })
  h.pool.focus({ sessionId: 'A' })
  await h.poll()
  await h.mountAndReady(url, 'a')
  h.pool.focus({ sessionId: 'D' })
  await h.poll()
  await h.mountAndReady(url, 'a')
  assert.equal(h.snap().refusal?.reason, 'wrong-instance')
  assert.equal(h.snap().entries[0]!.frameKey, 2)
  h.pool.focus({ sessionId: 'S' })
  await h.poll()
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
  await h.poll()
  assert.deepEqual(h.snap().entries.map(e => e.url), ['http://127.0.0.1:54001/'])
})

test('a context-aware shared Viewer: delayed selections from an earlier context, or without one, never overwrite the current selection', async () => {
  const h = harness()
  const url = 'http://127.0.0.1:55000/'
  h.files.set('main', { kind: 'ok', text: endpointText(55000, 'shared') })
  h.files.set('branch', { kind: 'ok', text: endpointText(55000, 'shared') })
  h.pool.focus({ sessionId: 'main', branch: 'main' })
  await h.poll()
  await h.mountAndReady(url, 'shared', ['context'])
  assert.equal(h.snap().entries[0]!.contextAware, true)
  const first = h.contexts(url)[0]!.context_id
  assert.equal(h.select(url, 'main-node', first), true)

  h.pool.focus({ sessionId: 'branch', branch: 'feature' })
  await h.poll()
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

test('a Viewer without the context capability (the Kit) gets the focus context through os-optics.select and may send bare selections', async () => {
  const h = harness()
  const url = 'http://127.0.0.1:56000/'
  h.files.set('A', { kind: 'ok', text: endpointText(56000, 'v') })
  h.files.set('B', { kind: 'ok', text: endpointText(56000, 'v') })
  h.pool.focus({ sessionId: 'A', workspacePath: '/w/repo', workingDirectory: '/w/repo/.agents/worktrees/x', branch: 'x' })
  await h.poll()
  await h.mountAndReady(url, 'v', [])
  assert.equal(h.snap().entries[0]!.contextAware, false)
  assert.equal(h.contexts(url).length, 0, 'no fixture context message to a Viewer that did not ask for it')
  assert.deepEqual(h.selects(url), [{ type: 'os-optics.select', v: 1, branch: 'x', context: '/w/repo/.agents/worktrees/x', session: 'A' }])
  assert.equal(h.select(url, 'bare'), true, 'a Viewer without the context capability may send bare selections')
  assert.equal(h.snap().selection, 'bare')
  // Another Session on the same Viewer: a new challenge first, then its context.
  h.pool.focus({ sessionId: 'B', workspacePath: '/w/repo' })
  await h.poll()
  assert.equal(h.challenges(url).length, 2)
  assert.deepEqual(h.selects(url).at(-1), { type: 'os-optics.select', v: 1, context: '/w/repo', session: 'B' })
  assert.equal(h.snap().selection, undefined)
})

test('the focused Session and its rewind lineage go to the Viewer as its conversation, once per focus (C2 scope)', async () => {
  const h = harness()
  const url = 'http://127.0.0.1:56050/'
  h.files.set('A', { kind: 'ok', text: endpointText(56050, 'v') })
  h.files.set('B', { kind: 'ok', text: endpointText(56050, 'v') })
  h.files.set('B2', { kind: 'ok', text: endpointText(56050, 'v') })
  h.pool.focus({ sessionId: 'A', workspacePath: '/w/repo' })
  await h.poll()
  await h.mountAndReady(url, 'v', ['scope'])
  assert.deepEqual(h.selects(url).map(m => [m.session, m.lineage]), [['A', undefined]])
  // A -> B -> A: each focus names its own conversation, so the Live page shows that design and not the other's.
  for (const [id, lineage] of [['B', undefined], ['A', undefined], ['B2', ['B']]] as const) {
    h.pool.focus({ sessionId: id, workspacePath: '/w/repo', ...(lineage === undefined ? {} : { lineage }) })
    await h.poll()
    h.answer(url, h.challenges(url).at(-1)!, h.documents.get(url)!.seq)
    await h.settle()
    assert.deepEqual([h.selects(url).at(-1)!.session, h.selects(url).at(-1)!.lineage], [id, lineage])
  }
  const sent = h.selects(url).length
  // The same focus again sends nothing; a changed lineage is a new context and goes out.
  h.pool.focus({ sessionId: 'B2', workspacePath: '/w/repo', lineage: ['B'] })
  await h.settle()
  assert.equal(h.selects(url).length, sent)
  h.pool.focus({ sessionId: 'B2', workspacePath: '/w/repo', lineage: ['B', 'A'] })
  await h.settle()
  assert.deepEqual(h.selects(url).at(-1)!.lineage, ['B', 'A'])
  // A helper Session of A names A's conversation (its runs are recorded under A).
  h.files.set('A-helper', { kind: 'ok', text: endpointText(56050, 'v') })
  h.pool.focus({ sessionId: 'A-helper', workspacePath: '/w/repo', conversationId: 'A' })
  await h.poll()
  h.answer(url, h.challenges(url).at(-1)!, h.documents.get(url)!.seq)
  await h.settle()
  assert.deepEqual([h.selects(url).at(-1)!.session, h.selects(url).at(-1)!.lineage], ['A', undefined])
})

test('a selection the Viewer posts before answering the focus challenge belongs to the earlier focus and is refused', async () => {
  const h = harness()
  const url = 'http://127.0.0.1:56100/'
  h.files.set('A', { kind: 'ok', text: endpointText(56100, 'v') })
  h.files.set('B', { kind: 'ok', text: endpointText(56100, 'v') })
  h.pool.focus({ sessionId: 'A', workspacePath: '/w/a' })
  await h.poll()
  await h.mountAndReady(url, 'v', [])
  h.manual()
  h.pool.focus({ sessionId: 'B', workspacePath: '/w/b' })
  await h.poll()
  assert.equal(h.snap().visibleUrl, url)
  assert.equal(h.snap().state, 'connected', 'the proven document stays shown')
  assert.equal(h.entryOf(url)!.authed, false)
  const sent = h.posted.length
  assert.equal(h.pool.post({ type: 'os-optics.theme', v: 1, theme: 'dark' }), false, 'nothing is sent before the new proof')
  assert.equal(h.posted.length, sent)
  // The Viewer still reports what it had selected for A.
  assert.equal(h.select(url, 'a-node'), false)
  assert.equal(h.snap().rejected.unauthenticated, 1)
  assert.equal(h.snap().selection, undefined)
  // Now it answers B's challenge; its next selection is B's.
  h.answer(url, h.challenges(url).at(-1)!, h.documents.get(url)!.seq)
  await h.settle()
  assert.equal(h.entryOf(url)!.authed, true)
  assert.deepEqual(h.selects(url).at(-1), { type: 'os-optics.select', v: 1, context: '/w/b', session: 'B' })
  assert.equal(h.select(url, 'b-node'), true)
  assert.equal(h.snap().selection, 'b-node')
})

test('delayed messages from a previously focused iframe are refused, also after focus returns to it', async () => {
  const h = harness()
  const a = 'http://127.0.0.1:57000/'
  const b = 'http://127.0.0.1:57001/'
  h.files.set('A', { kind: 'ok', text: endpointText(57000, 'a') })
  h.files.set('B', { kind: 'ok', text: endpointText(57001, 'b') })
  h.pool.focus({ sessionId: 'A' })
  await h.poll()
  await h.mountAndReady(a, 'a', ['context'])
  const ctxA1 = h.contexts(a)[0]!.context_id
  h.pool.focus({ sessionId: 'B' })
  await h.poll()
  await h.mountAndReady(b, 'b', ['context'])
  assert.equal(h.select(b, 'b-node', h.contexts(b)[0]!.context_id), true)
  assert.equal(h.select(a, 'late-a', ctxA1), false)
  assert.equal(h.snap().rejected['not-focused'], 1)
  assert.equal(h.snap().selection, 'b-node')

  h.pool.focus({ sessionId: 'A' })
  await h.poll()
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
  await h.poll()
  await h.mountAndReady(a, 'a')
  h.alive.set(a, false)
  await h.poll()
  await h.poll()
  assert.equal(h.snap().state, 'disconnected')
  h.pool.focus({ sessionId: 'B' })
  await h.poll()
  h.alive.set(a, true)
  h.pool.focus({ sessionId: 'A' })
  await h.poll()
  assert.equal(h.snap().state, 'connected')
  assert.equal(h.snap().entries.find(e => e.url === a)!.frameKey, 1, 'the kept frame proved itself again: no reload')
})

test('after dispose nothing is read, probed, accepted or posted', async () => {
  const h = harness()
  const url = 'http://127.0.0.1:59100/'
  h.files.set('A', { kind: 'ok', text: endpointText(59100, 'a') })
  h.files.set('B', { kind: 'ok', text: endpointText(59101, 'b') })
  h.pool.focus({ sessionId: 'A' })
  await h.poll()
  await h.mountAndReady(url, 'a')
  h.pool.dispose()
  const { reads, probes } = h.counts
  h.pool.start()
  h.pool.focus({ sessionId: 'B' })
  await h.poll()
  await new Promise(r => setTimeout(r, 5))
  assert.deepEqual(h.counts, { reads, probes })
  assert.equal(h.snap().focus?.sessionId, 'A')
  assert.equal(h.pool.post({ type: 'os-optics.select', v: 1, node_id: 'n' }), false)
  assert.equal(h.receive({ source: h.frame(url), origin: 'http://127.0.0.1:59100', data: h.selection(url, 'x') }), false)
})

// ---- Destination boundary: redirect refusal (probe) and blocked frame navigation ----

test('a descriptor whose URL redirects out of its origin is refused; nothing is added, evicted or reloaded', async () => {
  const h = harness(2)
  const cached = 'http://127.0.0.1:54000/'
  h.files.set('A', { kind: 'ok', text: endpointText(54000, 'a') })
  h.pool.focus({ sessionId: 'A' })
  await h.poll()
  await h.mountAndReady(cached, 'a')
  const redirecting = 'http://127.0.0.1:54001/'
  h.redirects.add(redirecting)
  h.files.set('B', { kind: 'ok', text: endpointText(54001, 'b') })
  h.pool.focus({ sessionId: 'B' })
  await h.poll()
  assert.equal(h.snap().state, 'refused')
  assert.equal(h.snap().refusal?.reason, 'redirect')
  assert.equal(h.snap().visibleUrl, undefined)
  assert.deepEqual(h.snap().entries.map(e => e.url), [cached], 'no entry for the redirecting URL')
  assert.equal(h.snap().entries[0]!.frameKey, 1, 'the cached Viewer was not reloaded')
  assert.deepEqual(h.snap().boundaryBlocks.map(b => [b.url, b.kind]), [[redirecting, 'redirect']])
  // Once the URL answers from its own origin, the Viewer is added as usual.
  h.redirects.delete(redirecting)
  await h.poll()
  assert.equal(h.snap().state, 'connecting')
  assert.equal(h.snap().visibleUrl, redirecting)
})

test('a restart descriptor that redirects leaves the cached frame at that URL alone', async () => {
  const h = harness()
  const url = 'http://127.0.0.1:54100/'
  h.files.set('A', { kind: 'ok', text: endpointText(54100, 'a', '127.0.0.1', '2026-12-11T00:00:00Z') })
  h.pool.focus({ sessionId: 'A' })
  await h.poll()
  await h.mountAndReady(url, 'a')
  h.redirects.add(url)
  h.files.set('A', { kind: 'ok', text: endpointText(54100, 'a2', '127.0.0.1', '2026-12-11T00:01:00Z') })
  await h.poll()
  assert.equal(h.snap().refusal?.reason, 'redirect')
  assert.equal(h.snap().entries[0]!.frameKey, 1, 'not reloaded toward a redirect')
  assert.equal(h.snap().entries[0]!.endpoint.instanceId, 'a', 'descriptor not adopted')
})

test('a visible Viewer whose URL starts redirecting is hidden without a reload and shown again when it answers', async () => {
  const h = harness()
  const url = 'http://127.0.0.1:54200/'
  h.files.set('A', { kind: 'ok', text: endpointText(54200, 'a') })
  h.pool.focus({ sessionId: 'A' })
  await h.poll()
  await h.mountAndReady(url, 'a')
  await h.poll()
  assert.equal(h.snap().state, 'connected')
  h.redirects.add(url)
  await h.poll()
  assert.equal(h.snap().state, 'refused')
  assert.equal(h.snap().refusal?.reason, 'redirect')
  assert.equal(h.snap().visibleUrl, undefined)
  const probes = h.counts.probes
  await h.poll()
  await h.poll()
  assert.equal(h.snap().refusal?.reason, 'redirect', 'stays refused, no flapping')
  assert.equal(h.counts.probes, probes + 2, 'one probe per poll, before anything is shown')
  assert.equal(h.snap().entries[0]!.frameKey, 1)
  assert.equal(h.post('os-optics.theme'), false, 'a refused Viewer gets no messages')
  h.redirects.delete(url)
  await h.poll()
  assert.equal(h.snap().state, 'connected')
  assert.equal(h.snap().visibleUrl, url)
  assert.equal(h.snap().entries[0]!.frameKey, 1, 'same frame, never reloaded')
})

test('a blocked frame navigation refuses the descriptor, is never retried for it, and a newer descriptor restarts the entry', async () => {
  const h = harness()
  const url = 'http://127.0.0.1:54300/'
  h.files.set('A', { kind: 'ok', text: endpointText(54300, 'a', '127.0.0.1', '2026-12-11T00:00:00Z') })
  h.pool.focus({ sessionId: 'A' })
  await h.poll()
  await h.mountAndReady(url, 'a')
  await h.poll()
  assert.equal(h.snap().state, 'connected')
  h.pool.frameBlocked(url, h.frameKeyOf(url), 'navigation-blocked', 'http://127.0.0.1:54999')
  assert.equal(h.snap().state, 'refused')
  assert.equal(h.snap().refusal?.reason, 'navigation-blocked')
  assert.match(h.snap().refusal?.detail ?? '', /54999/)
  assert.equal(h.snap().entries[0]!.state, 'disconnected')
  assert.equal(h.post('os-optics.theme'), false)
  const probes = h.counts.probes
  for (let i = 0; i < 3; i++) { h.advance(60_000); await h.poll() }
  assert.equal(h.snap().refusal?.reason, 'navigation-blocked')
  assert.equal(h.snap().entries[0]!.frameKey, 1, 'never reloaded for the same descriptor')
  assert.equal(h.counts.probes, probes, 'not even probed')
  // A late report from an older frame generation is ignored.
  h.pool.frameBlocked(url, 0, 'navigation-blocked', 'x')
  assert.equal(h.snap().boundaryBlocks.length, 1)
  // The Viewer restarts: a newer descriptor reloads the entry and it reconnects.
  h.files.set('A', { kind: 'ok', text: endpointText(54300, 'a2', '127.0.0.1', '2026-12-11T00:05:00Z') })
  await h.poll()
  assert.equal(h.snap().state, 'connecting')
  assert.equal(h.snap().entries[0]!.frameKey, 2)
  assert.equal(h.snap().entries[0]!.blocked, undefined)
  await h.mountAndReady(url, 'a2')
  assert.equal(h.snap().state, 'connected')
})

test('a hidden cached Viewer that navigates away is refused when its Session is focused again', async () => {
  const h = harness()
  const a = 'http://127.0.0.1:54400/'
  h.files.set('A', { kind: 'ok', text: endpointText(54400, 'a') })
  h.files.set('B', { kind: 'ok', text: endpointText(54401, 'b') })
  h.pool.focus({ sessionId: 'A' })
  await h.poll()
  await h.mountAndReady(a, 'a')
  h.pool.focus({ sessionId: 'B' })
  await h.poll()
  h.pool.frameBlocked(a, h.frameKeyOf(a), 'navigation-blocked', '')
  assert.equal(h.snap().visibleUrl, 'http://127.0.0.1:54401/', 'the visible Viewer is unaffected')
  h.pool.focus({ sessionId: 'A' })
  await h.poll()
  assert.equal(h.snap().refusal?.reason, 'navigation-blocked')
  assert.match(h.snap().refusal?.detail ?? '', /non-network URL/)
  assert.equal(h.snap().visibleUrl, undefined)
})

test('an unusable boundary refuses the Viewer instead of loading it unguarded', async () => {
  const h = harness()
  const url = 'http://127.0.0.1:54500/'
  h.files.set('A', { kind: 'ok', text: endpointText(54500, 'a') })
  h.pool.focus({ sessionId: 'A' })
  await h.poll()
  h.pool.frameBlocked(url, h.frameKeyOf(url), 'boundary-unavailable', 'boundary relay did not run')
  assert.equal(h.snap().refusal?.reason, 'boundary-unavailable')
  await h.poll()
  assert.equal(h.snap().refusal?.reason, 'boundary-unavailable')
  assert.equal(h.snap().entries[0]!.frameKey, 1)
})

test('localhost, IPv6 and non-loopback descriptors are refused before anything is probed or framed', async () => {
  for (const [host, reason] of [['localhost', 'unsupported-host'], ['LOCALHOST', 'unsupported-host'], ['[::1]', 'unsupported-host'], ['[0:0:0:0:0:0:0:1]', 'unsupported-host'], ['viewer.example', 'not-loopback'], ['127.1', 'not-loopback']] as const) {
    const h = harness()
    h.alive.set(`http://${host}:54600/`, true)
    h.files.set('A', { kind: 'ok', text: endpointText(54600, 'a', host) })
    h.pool.focus({ sessionId: 'A' })
    for (let i = 0; i < 3; i++) await h.poll()
    assert.equal(h.snap().refusal?.reason, reason, host)
    assert.equal(h.counts.probes, 0, host)
    assert.equal(h.snap().entries.length, 0, host)
    assert.equal(h.snap().visibleUrl, undefined, host)
    // A valid 127.0.0.1 descriptor afterwards is embedded as usual (the refusal is not sticky).
    h.files.set('A', { kind: 'ok', text: endpointText(54601, 'a') })
    await h.poll()
    assert.equal(h.snap().state, 'connecting', host)
    assert.equal(h.counts.probes, 1, host)
  }
})

test('Viewer messages are accepted only on their own boundary window', async () => {
  const h = harness()
  const url = 'http://127.0.0.1:54700/'
  h.files.set('A', { kind: 'ok', text: endpointText(54700, 'a') })
  h.pool.focus({ sessionId: 'A' })
  await h.poll()
  await h.mountAndReady(url, 'a')
  const ctx = h.contexts(url).at(-1)!.context_id
  const selection = { source: h.frame(url), origin: 'http://127.0.0.1:54700', data: h.selection(url, 'n', ctx) }
  assert.equal(h.receive(selection, h.TOP), false, 'posted to the DSH window (top) instead of its parent')
  assert.equal(h.snap().rejected['wrong-receiver'], 1)
  assert.equal(h.receive(selection, { boundary: 'other' }), false)
  assert.equal(h.snap().rejected['wrong-receiver'], 2)
  assert.equal(h.receive(selection), true)
  // A stale handle (older generation) cannot replace the current one.
  h.pool.attachFrame(url, 0, { window: {}, receiver: {}, post: () => true })
  assert.equal(h.receive(selection), true)
})

test('a redirect re-probe does not clear a navigation block that arrived while it ran', async () => {
  const h = harness()
  const url = 'http://127.0.0.1:54800/'
  h.files.set('A', { kind: 'ok', text: endpointText(54800, 'a') })
  h.pool.focus({ sessionId: 'A' })
  await h.poll()
  await h.mountAndReady(url, 'a')
  h.redirects.add(url)
  await h.poll()
  assert.equal(h.snap().refusal?.reason, 'redirect')
  // The URL answers again, but while that probe runs the hidden Viewer navigates away.
  h.redirects.delete(url)
  const release = h.holdProbe()
  const tick = h.pool.pollNow()
  await new Promise(r => setTimeout(r, 0))
  h.pool.frameBlocked(url, h.frameKeyOf(url), 'navigation-blocked', 'http://127.0.0.1:1')
  release()
  await tick
  await h.poll()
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
  for (let i = 0; i < 4; i++) await h.poll()
  assert.equal(h.snap().boundaryBlocks.length, 1)
  assert.equal(h.snap().refusal?.reason, 'redirect')
})

test("a descriptor naming the page's own origin is refused before anything is probed", async () => {
  const h = harness(undefined, 'http://127.0.0.1:55000')
  h.files.set('A', { kind: 'ok', text: endpointText(55000, 'a') })
  h.pool.focus({ sessionId: 'A' })
  await h.poll()
  assert.equal(h.snap().refusal?.reason, 'host-origin')
  assert.equal(h.counts.probes, 0)
  // Another port on 127.0.0.1 is another origin, and is embedded as usual.
  h.files.set('A', { kind: 'ok', text: endpointText(55001, 'a') })
  await h.poll()
  assert.equal(h.snap().state, 'connecting')
})

test('a default-port (:80, :443) Viewer is refused before anything is probed: its boundary could not pin one listener', async () => {
  for (const port of [80, 443]) {
    const h = harness()
    h.files.set('A', { kind: 'ok', text: endpointText(port, 'a') })
    h.pool.focus({ sessionId: 'A' })
    await h.poll()
    assert.equal(h.snap().refusal?.reason, 'bad-port', String(port))
    assert.equal(h.counts.probes, 0)
    assert.equal(h.snap().entries.length, 0)
  }
})

// ---- Authentication handshake (viewer-auth.ts) ----

test('a frame is shown and messaged only after a fresh challenge got a proof that verifies with the descriptor secret', async () => {
  const h = harness()
  const url = 'http://127.0.0.1:60000/'
  h.files.set('A', { kind: 'ok', text: endpointText(60000, 'a') })
  h.pool.focus({ sessionId: 'A', workspacePath: '/w/a' })
  await h.poll()
  h.manual()
  await h.load(url)
  const [challenge] = h.challenges(url)
  assert.equal(h.posted.at(-1)?.target, 'http://127.0.0.1:60000', 'the challenge goes to the exact Viewer origin')
  assert.match(challenge.nonce, /^[A-Za-z0-9_-]{43}$/, '32 random bytes')
  assert.deepEqual(Object.keys(challenge).sort(), ['instance_id', 'nonce', 'type', 'v'])
  assert.equal(h.snap().state, 'connecting')
  // Before the proof: no ready, selection or outbound message.
  assert.equal(h.receive({ source: h.frame(url), origin: 'http://127.0.0.1:60000', data: { type: 'os-optics.ready', v: 1, instance_id: 'a', page: 'live' } }), false)
  assert.equal(h.snap().rejected.unauthenticated, 1)
  assert.equal(h.post('os-optics.theme'), false)
  h.answer(url, challenge, h.documents.get(url)!.seq)
  await h.settle()
  assert.equal(h.snap().state, 'connected')
  assert.equal(h.entryOf(url)!.verifiedInstanceId, 'a')
  assert.equal(h.entryOf(url)!.page, 'fixture')
  assert.equal(h.post('os-optics.theme'), true)
  // The secret never leaves the pool: not in a message, not in the snapshot.
  const secret = secretFor('a')
  assert.ok(h.posted.every(p => !JSON.stringify(p).includes(secret)))
  assert.ok(!JSON.stringify(h.snap()).includes(secret))
  assert.ok(!String(h.entryOf(url)!.endpoint.credential).includes(secret))
})

test('a proof made with another secret fails: the frame is refused (auth-failed) and nothing is sent', async () => {
  const h = harness()
  const url = 'http://127.0.0.1:60100/'
  // The descriptor carries a secret the Viewer at that port does not hold.
  h.files.set('A', { kind: 'ok', text: endpointText(60100, 'a', '127.0.0.1', undefined, secretFor('forged')) })
  h.pool.focus({ sessionId: 'A', workspacePath: '/w/a' })
  await h.poll()
  assert.equal(await h.mountAndReady(url), false)
  assert.equal(h.snap().state, 'refused')
  assert.equal(h.snap().refusal?.reason, 'auth-failed')
  assert.equal(h.snap().rejected['bad-proof'], 1)
  assert.equal(h.snap().rejected.unauthenticated, 1, 'its ready, held while the proof was checked, was refused')
  assert.equal(h.contexts().length + h.selects().length, 0)
  await h.poll()
  assert.equal(h.snap().refusal?.reason, 'auth-failed')
  assert.equal(h.snap().entries[0]!.frameKey, 1, 'reloaded only after the backoff')
  h.advance(5001)
  await h.poll()
  assert.equal(h.snap().entries[0]!.frameKey, 2)
  assert.equal(h.snap().state, 'connecting')
})

test('a proof is accepted once, for the current document and challenge, and only before the timeout', async () => {
  const h = harness()
  const url = 'http://127.0.0.1:60200/'
  const origin = 'http://127.0.0.1:60200'
  h.files.set('A', { kind: 'ok', text: endpointText(60200, 'a') })
  h.pool.focus({ sessionId: 'A' })
  await h.poll()
  await h.mountAndReady(url)
  const first = h.proofs.at(-1)!.data
  // Replay of an accepted proof.
  assert.equal(h.receive({ source: h.frame(url), origin, data: first }), false)
  assert.equal(h.snap().rejected['unknown-challenge'], 1)
  // A new document: the earlier proof does not answer its challenge.
  h.manual()
  await h.load(url)
  assert.equal(h.receive({ source: h.frame(url), origin, data: first }), false)
  assert.equal(h.snap().rejected['unknown-challenge'], 2)
  assert.equal(h.entryOf(url)!.authed, false)
  // A proof naming another instance than the challenge did.
  const challenge = h.challenges(url).at(-1)!
  const other = { type: 'os-optics.auth.proof', v: 1, nonce: challenge.nonce, instance_id: 'b', proof: proofFor(secretFor('b'), challenge.nonce, 'b', origin) }
  assert.equal(h.receive({ source: h.frame(url), origin, data: other }), false)
  assert.equal(h.snap().rejected['bad-proof'], 1)
  // That consumed the challenge; a late correct proof for it is unknown.
  const late = { type: 'os-optics.auth.proof', v: 1, nonce: challenge.nonce, instance_id: 'a', proof: proofFor(secretFor('a'), challenge.nonce, 'a', origin) }
  assert.equal(h.receive({ source: h.frame(url), origin, data: late }), false)
  assert.equal(h.snap().rejected['unknown-challenge'], 3)
  // A fresh challenge answered after the timeout is refused too.
  await h.load(url)
  const slow = h.challenges(url).at(-1)!
  h.advance(3001)
  const expired = { type: 'os-optics.auth.proof', v: 1, nonce: slow.nonce, instance_id: 'a', proof: proofFor(secretFor('a'), slow.nonce, 'a', origin) }
  assert.equal(h.receive({ source: h.frame(url), origin, data: expired }), false)
  assert.equal(h.snap().rejected['unknown-challenge'], 4)
  await h.poll()
  assert.equal(h.snap().refusal?.reason, 'auth-timeout')
})

test('a proof from another window, origin, receiver or an opaque origin is never verified', async () => {
  const h = harness()
  const url = 'http://127.0.0.1:60300/'
  const origin = 'http://127.0.0.1:60300'
  h.files.set('A', { kind: 'ok', text: endpointText(60300, 'a') })
  h.pool.focus({ sessionId: 'A' })
  await h.poll()
  h.manual()
  await h.load(url)
  const challenge = h.challenges(url).at(-1)!
  const proof = { type: 'os-optics.auth.proof', v: 1, nonce: challenge.nonce, instance_id: 'a', proof: proofFor(secretFor('a'), challenge.nonce, 'a', origin) }
  assert.equal(h.receive({ source: {}, origin, data: proof }), false)
  assert.equal(h.receive({ source: h.frame(url), origin: 'http://127.0.0.1:60301', data: proof }), false)
  assert.equal(h.receive({ source: h.frame(url), origin: 'null', data: proof }), false)
  assert.equal(h.receive({ source: h.frame(url), origin, data: proof }, h.TOP), false)
  assert.equal(h.receive({ source: h.frame(url), origin, data: { ...proof, v: 2 } }), false)
  assert.deepEqual(h.snap().rejected, { 'wrong-source': 1, 'wrong-origin': 1, 'opaque-origin': 1, 'wrong-receiver': 1, 'bad-version': 1 })
  assert.equal(h.entryOf(url)!.authed, false)
  // The challenge was not consumed by any of them: the real proof still works.
  assert.equal(h.receive({ source: h.frame(url), origin, data: proof }), true)
  await h.settle()
  assert.equal(h.snap().state, 'connected')
})

test('a restart that reuses the port: a new instance with a new secret is verified afresh; another Viewer on the old descriptor is never shown', async () => {
  const h = harness()
  const url = 'http://127.0.0.1:60400/'
  h.files.set('A', { kind: 'ok', text: endpointText(60400, 'one', '127.0.0.1', '2026-12-11T10:00:00Z') })
  h.pool.focus({ sessionId: 'A' })
  await h.poll()
  assert.equal(await h.mountAndReady(url, 'one'), true)
  // The Viewer stops; another process (not the Kit's Viewer for this descriptor) takes the port.
  h.alive.set(url, false)
  await h.poll()
  await h.poll()
  assert.equal(h.snap().state, 'disconnected')
  assert.equal(h.entryOf(url)!.authed, false, 'a lost Viewer is no longer authenticated')
  // The port answers again, but the kept document's proof requests now reach the intruder, which cannot sign.
  h.proofless.add(url)
  h.alive.set(url, true)
  await h.poll()
  assert.equal(h.snap().entries[0]!.frameKey, 1, 'the kept document is challenged first')
  assert.equal(h.snap().state, 'disconnected', 'and stays lost until a proof verifies')
  assert.equal(h.contexts().filter(c => c.session_id === 'A').length, 1)
  for (let i = 0; i < RECOVERY_RECHALLENGES; i++) {
    const asked = h.challenges(url).length
    h.advance(3001)
    await h.poll()
    assert.equal(h.snap().entries[0]!.frameKey, 1, `unanswered recovery challenge ${i + 1}: asked again, not reloaded`)
    assert.equal(h.challenges(url).length, asked + 1)
    assert.equal(h.snap().state, 'disconnected')
  }
  h.advance(3001)
  await h.poll()
  assert.equal(h.snap().entries[0]!.frameKey, 2, 'once the re-challenges are used up, an unanswered recovery challenge reloads the frame')
  h.proofless.delete(url)
  assert.equal(await h.mountAndReady(url, 'intruder'), false)
  h.advance(3001)
  await h.poll()
  assert.equal(h.snap().refusal?.reason, 'auth-timeout')
  assert.equal(h.contexts().filter(c => c.session_id === 'A').length, 1, 'only the first, proven document got the context')
  // The Kit Viewer restarts on that port with a new instance and secret and rewrites the descriptor.
  h.files.set('A', { kind: 'ok', text: endpointText(60400, 'two', '127.0.0.1', '2026-12-11T10:05:00Z') })
  await h.poll()
  assert.equal(h.snap().entries[0]!.frameKey, 3)
  assert.equal(await h.mountAndReady(url, 'two'), true)
  assert.equal(h.entryOf(url)!.verifiedInstanceId, 'two')
  // The same instance id with another secret (a forged descriptor) is refused, without a reload loop.
  h.files.set('A', { kind: 'ok', text: endpointText(60400, 'two', '127.0.0.1', '2026-12-11T10:06:00Z', secretFor('forged')) })
  await h.poll()
  assert.equal(h.snap().entries[0]!.frameKey, 4)
  assert.equal(await h.mountAndReady(url), false)
  assert.equal(h.snap().refusal?.reason, 'auth-failed')
  await h.poll()
  assert.equal(h.snap().entries[0]!.frameKey, 4)
})

test('messages that arrive while a proof is verified wait for it, and are dropped if it fails', async () => {
  const h = harness()
  const url = 'http://127.0.0.1:60500/'
  const origin = 'http://127.0.0.1:60500'
  h.files.set('A', { kind: 'ok', text: endpointText(60500, 'a') })
  h.pool.focus({ sessionId: 'A' })
  await h.poll()
  h.manual()
  await h.load(url, undefined, [])
  const challenge = h.challenges(url).at(-1)!
  const proof = { type: 'os-optics.auth.proof', v: 1, nonce: challenge.nonce, instance_id: 'a', proof: proofFor(secretFor('a'), challenge.nonce, 'a', origin) }
  assert.equal(h.receive({ source: h.frame(url), origin, data: proof }), true)
  assert.equal(h.receive({ source: h.frame(url), origin, data: { type: 'os-optics.ready', v: 1, instance_id: 'a', page: 'live' } }), true)
  assert.equal(h.select(url, 'early'), true)
  assert.equal(h.snap().selection, undefined, 'not applied before the verdict')
  await h.settle()
  assert.equal(h.snap().state, 'connected')
  assert.equal(h.entryOf(url)!.page, 'live')
  assert.equal(h.snap().selection, 'early')
})

test('a proof still being verified when a focus change sends a newer challenge authenticates nothing; the newer proof does', async () => {
  const h = harness()
  const url = 'http://127.0.0.1:60600/'
  for (const sid of ['A', 'B', 'C']) h.files.set(sid, { kind: 'ok', text: endpointText(60600, 'v') })
  h.pool.focus({ sessionId: 'A', workspacePath: '/w/a' })
  await h.poll()
  assert.equal(await h.mountAndReady(url, 'v', []), true)
  h.manual()
  // Hold the verification of the next proof until released (crypto.subtle otherwise settles on its own schedule).
  const credential = h.entryOf(url)!.endpoint.credential
  const verify = credential.verify.bind(credential)
  let release!: () => void
  const gate = new Promise<void>(r => { release = r })
  let held = 0
  Object.defineProperty(credential, 'verify', {
    configurable: true,
    value: async (...args: Parameters<typeof verify>) => { if (held++ === 0) await gate; return verify(...args) },
  })
  // Focus B: challenge c2, which the Viewer answers; its proof is being verified...
  h.pool.focus({ sessionId: 'B', workspacePath: '/w/b' })
  await h.pool.pollNow()
  const c2 = h.challenges(url).at(-1)!
  h.answer(url, c2, h.documents.get(url)!.seq)
  // ...when focus C sends c3.
  h.pool.focus({ sessionId: 'C', workspacePath: '/w/c' })
  await h.pool.pollNow()
  const c3 = h.challenges(url).at(-1)!
  assert.notEqual(c3.nonce, c2.nonce)
  const selects = h.selects(url).length
  release()
  await h.settle()
  assert.equal(h.entryOf(url)!.authed, false, "c2's verdict does not stand for c3")
  assert.equal(h.selects(url).length, selects, 'no context before the Viewer answered c3')
  assert.equal(h.pool.post({ type: 'os-optics.theme', v: 1, theme: 'dark' }), false)
  // The Viewer's answer to c3 is still accepted, and C's context goes out then.
  h.answer(url, c3, h.documents.get(url)!.seq)
  await h.settle()
  assert.equal(h.entryOf(url)!.authed, true)
  assert.deepEqual(h.selects(url).slice(selects), [{ type: 'os-optics.select', v: 1, context: '/w/c', session: 'C' }])
})

test('a frame is displayed only while authenticated, or lost after its same document proved itself', async () => {
  const h = harness()
  const url = 'http://127.0.0.1:60700/'
  h.files.set('A', { kind: 'ok', text: endpointText(60700, 'a') })
  h.pool.focus({ sessionId: 'A' })
  await h.poll()
  h.manual()
  await h.load(url)
  assert.equal(frameDisplayable(h.entryOf(url)!), false, 'connecting')
  // Never verified, and the probe fails once: disconnected, but nothing proved, so nothing is displayed.
  h.alive.set(url, false)
  await h.poll()
  assert.equal(h.snap().state, 'disconnected')
  assert.equal(h.entryOf(url)!.state, 'disconnected')
  assert.equal(frameDisplayable(h.entryOf(url)!), false)
  // Recovered and verified: displayed; lost again: still displayed (dimmed) since that document proved itself.
  h.alive.set(url, true)
  await h.poll()
  assert.equal(await h.mountAndReady(url), false)
  h.answer(url, h.challenges(url).at(-1)!, h.documents.get(url)!.seq)
  await h.settle()
  assert.equal(frameDisplayable(h.entryOf(url)!), true)
  h.alive.set(url, false)
  await h.poll()
  await h.poll()
  assert.equal(h.entryOf(url)!.state, 'disconnected')
  assert.equal(h.entryOf(url)!.authed, false)
  assert.equal(frameDisplayable(h.entryOf(url)!), true)
  // A new document in that frame (a navigation) has proved nothing yet.
  h.pool.frameLoaded(url, h.frameKeyOf(url))
  assert.equal(frameDisplayable(h.entryOf(url)!), false)
})

test('outbound messages need a proof at most PROOF_TTL_MS old; the visible Viewer is re-challenged and stays displayed', async () => {
  const h = harness()
  const url = 'http://127.0.0.1:60800/'
  h.files.set('A', { kind: 'ok', text: endpointText(60800, 'a') })
  h.pool.focus({ sessionId: 'A', workspacePath: '/w/a' })
  await h.poll()
  assert.equal(await h.mountAndReady(url, 'a', []), true)
  assert.equal(h.post('os-optics.theme'), true)
  const issued = h.challenges(url).length
  const ready = h.entryOf(url)!.readySeq
  // Past half the TTL, a poll refreshes the proof; nothing is held back and nothing is re-sent.
  h.advance(PROOF_TTL_MS / 2 + 1)
  await h.poll()
  assert.equal(h.challenges(url).length, issued + 1)
  assert.equal(h.entryOf(url)!.authed, true)
  assert.equal(h.entryOf(url)!.readySeq, ready)
  assert.equal(h.post('os-optics.theme'), true)
  // Past the TTL with no poll: nothing is sent until the Viewer answers a new challenge.
  h.manual()
  h.advance(PROOF_TTL_MS + 1)
  const sent = h.posted.length
  assert.equal(h.post('os-optics.theme'), false)
  assert.equal(h.challenges(url).length, issued + 2, 'one refresh challenge')
  assert.equal(h.posted.length, sent + 1, 'only the challenge was posted')
  assert.equal(h.post('os-optics.theme'), false)
  assert.equal(h.challenges(url).length, issued + 2, 'no second challenge while one is open')
  assert.equal(frameDisplayable(h.entryOf(url)!), true, 'the proven document stays displayed')
  h.answer(url, h.challenges(url).at(-1)!, h.documents.get(url)!.seq)
  await h.settle()
  assert.equal(h.entryOf(url)!.readySeq, ready + 1, 'withheld messages are due again')
  assert.equal(h.post('os-optics.theme'), true)
  // A refresh the document never answers: not refused at authTimeoutMs (slow is not refused, see the tests below), and
  // reloaded (never refused) once it has stayed unanswered for the ready timeout.
  h.advance(PROOF_TTL_MS / 2 + 1)
  await h.poll()
  h.advance(3001)
  await h.poll()
  assert.equal(h.snap().state, 'connected')
  assert.equal(frameDisplayable(h.entryOf(url)!), true)
  assert.equal(h.post('os-optics.theme'), false, 'nothing is sent while the renewal is unanswered')
  const frameKey = h.frameKeyOf(url)
  h.advance(2000)
  await h.poll()
  assert.equal(h.snap().state, 'connecting', 'a document that leaves its renewal unanswered for readyTimeoutMs is reloaded')
  assert.equal(h.frameKeyOf(url), frameKey + 1)
  assert.equal(h.snap().refusal, undefined)
  assert.equal(frameDisplayable(h.entryOf(url)!), false)
})

test('a proven Viewer that answers its proof refresh after authTimeoutMs stays shown and connected, and nothing is sent to it meanwhile', async () => {
  // A Viewer in a process of its own (the Kit's Origin-Agent-Cluster) on a CPU-starved machine: the workbench keeps
  // running while the Viewer's document signs its refresh proof late (os-optics-agent#146).
  const h = harness()
  const url = 'http://127.0.0.1:60810/'
  h.files.set('A', { kind: 'ok', text: endpointText(60810, 'a') })
  h.pool.focus({ sessionId: 'A', workspacePath: '/w/a' })
  await h.poll()
  assert.equal(await h.mountAndReady(url, 'a', []), true)
  h.manual()
  const issued = h.challenges(url).length
  const ready = h.entryOf(url)!.readySeq
  h.advance(PROOF_TTL_MS / 2 + 1)
  await h.poll()
  assert.equal(h.challenges(url).length, issued + 1, 'one refresh challenge')
  const refresh = h.challenges(url).at(-1)!
  const seq = h.documents.get(url)!.seq
  // Past authTimeoutMs (3 s here), unanswered: still shown and connected, nothing sent, not asked again.
  for (let i = 0; i < 3; i++) {
    h.advance(1500)
    await h.poll()
    assert.equal(h.snap().state, 'connected')
    assert.equal(h.snap().refusal, undefined)
    assert.equal(h.snap().visibleUrl, url)
    assert.equal(frameDisplayable(h.entryOf(url)!), true)
    assert.equal(h.entryOf(url)!.authed, true)
  }
  assert.equal(h.challenges(url).length, issued + 1, 'the Kit bridge answers only its latest challenge: not re-asked')
  const sent = h.posted.length
  assert.equal(h.post('os-optics.theme'), false)
  assert.equal(h.posted.length, sent, 'nothing reaches the document while its renewal is unanswered')
  // The late proof (4.5 s after the challenge) verifies for that nonce, frame, load and epoch: kept.
  h.answer(url, refresh, seq)
  await h.settle()
  assert.equal(h.snap().lateProofs, 1)
  assert.equal(h.snap().state, 'connected')
  assert.equal(h.entryOf(url)!.frameKey, 1, 'not reloaded')
  assert.equal(h.entryOf(url)!.readySeq, ready + 1, 'withheld messages are due again')
  assert.equal(h.snap().rejected['unknown-challenge'] ?? 0, 0)
})

test('a late renewal proof still has to verify: a wrong or replayed one, or one from a reloaded document, is refused', async () => {
  const h = harness()
  const url = 'http://127.0.0.1:60820/'
  const origin = 'http://127.0.0.1:60820'
  h.files.set('A', { kind: 'ok', text: endpointText(60820, 'a') })
  h.pool.focus({ sessionId: 'A', workspacePath: '/w/a' })
  await h.poll()
  assert.equal(await h.mountAndReady(url, 'a', []), true)
  h.manual()
  h.advance(PROOF_TTL_MS / 2 + 1)
  await h.poll()
  const refresh = h.challenges(url).at(-1)!
  h.advance(3500)
  await h.poll()
  assert.equal(h.snap().state, 'connected')
  // A proof made with another secret, late: it fails as any bad proof does.
  const forged = { type: 'os-optics.auth.proof', v: 1, nonce: refresh.nonce, instance_id: 'a', proof: proofFor(secretFor('other'), refresh.nonce, 'a', origin) }
  assert.equal(h.receive({ source: h.frame(url), origin, data: forged }), true)
  await h.settle()
  assert.equal(h.snap().state, 'refused')
  assert.equal(h.snap().refusal?.reason, 'auth-failed')
  assert.equal(h.snap().lateProofs, 0)
  // The same nonce again: each nonce is accepted once.
  const replay = { ...forged, proof: proofFor(secretFor('a'), refresh.nonce, 'a', origin) }
  assert.equal(h.receive({ source: h.frame(url), origin, data: replay }), false)
  assert.equal(h.snap().lateProofs, 0)
})

test('a late renewal proof for a document that was replaced (a load) authenticates nothing', async () => {
  const h = harness()
  const url = 'http://127.0.0.1:60830/'
  h.files.set('A', { kind: 'ok', text: endpointText(60830, 'a') })
  h.pool.focus({ sessionId: 'A', workspacePath: '/w/a' })
  await h.poll()
  assert.equal(await h.mountAndReady(url, 'a', []), true)
  h.manual()
  h.advance(PROOF_TTL_MS / 2 + 1)
  await h.poll()
  const refresh = h.challenges(url).at(-1)!
  h.advance(3500)
  await h.poll()
  // A navigation in the frame: the new document has proved nothing, and the old challenge is void.
  h.pool.frameLoaded(url, h.frameKeyOf(url))
  assert.equal(frameDisplayable(h.entryOf(url)!), false)
  // The old document's proof, delivered after the load (a valid MAC for that nonce).
  const origin = 'http://127.0.0.1:60830'
  const late = { type: 'os-optics.auth.proof', v: 1, nonce: refresh.nonce, instance_id: 'a', proof: proofFor(secretFor('a'), refresh.nonce, 'a', origin) }
  assert.equal(h.receive({ source: h.frame(url), origin, data: late }), false)
  await h.settle()
  assert.equal(h.snap().lateProofs, 0)
  assert.equal(h.entryOf(url)!.authed, false)
  assert.ok((h.snap().rejected['unknown-challenge'] ?? 0) >= 1)
})

test('a proven Viewer that answers a focus-change challenge late is kept (shown, nothing sent or taken meanwhile); a new document still has authTimeoutMs', async () => {
  const h = harness()
  const url = 'http://127.0.0.1:60840/'
  h.files.set('A', { kind: 'ok', text: endpointText(60840, 'a') })
  h.files.set('B', { kind: 'ok', text: endpointText(60840, 'a') })
  h.pool.focus({ sessionId: 'A', workspacePath: '/w/a' })
  await h.poll()
  assert.equal(await h.mountAndReady(url, 'a', ['context']), true)
  assert.equal(h.contexts(url).length, 1)
  h.manual()
  h.pool.focus({ sessionId: 'B', workspacePath: '/w/a' })
  await h.poll()
  const epoch = h.challenges(url).at(-1)!
  const seq = h.documents.get(url)!.seq
  h.advance(4000)
  await h.poll()
  assert.equal(h.snap().state, 'connected')
  assert.equal(h.snap().refusal, undefined)
  assert.equal(frameDisplayable(h.entryOf(url)!), true, 'the proven document stays shown')
  assert.equal(h.entryOf(url)!.authed, false, 'but takes nothing for the new focus until it answers')
  assert.equal(h.select(url, 'n'), false)
  assert.equal(h.contexts(url).length, 1, 'B\'s context waits for the proof')
  h.answer(url, epoch, seq)
  await h.settle()
  assert.equal(h.snap().lateProofs, 1)
  assert.equal(h.entryOf(url)!.authed, true)
  assert.equal(h.contexts(url).at(-1)?.session_id, 'B')
  // A new document (a reload) is not a renewal: unanswered past authTimeoutMs, it is not shown (as before).
  h.pool.frameLoaded(url, h.frameKeyOf(url))
  await h.settle()
  h.advance(3001)
  await h.poll()
  assert.equal(h.snap().state, 'refused')
  assert.equal(h.snap().refusal?.reason, 'auth-timeout')
})

test('more messages than the verification queue holds are refused as verify-queue-full', async () => {
  const h = harness()
  const url = 'http://127.0.0.1:60900/'
  const origin = 'http://127.0.0.1:60900'
  h.files.set('A', { kind: 'ok', text: endpointText(60900, 'a') })
  h.pool.focus({ sessionId: 'A' })
  await h.poll()
  h.manual()
  await h.load(url, undefined, [])
  const challenge = h.challenges(url).at(-1)!
  const proof = { type: 'os-optics.auth.proof', v: 1, nonce: challenge.nonce, instance_id: 'a', proof: proofFor(secretFor('a'), challenge.nonce, 'a', origin) }
  assert.equal(h.receive({ source: h.frame(url), origin, data: proof }), true)
  for (let i = 0; i < 16; i++) assert.equal(h.select(url, `n${i}`), true)
  assert.equal(h.select(url, 'overflow'), false)
  assert.equal(h.snap().rejected['verify-queue-full'], 1)
  assert.equal(h.snap().rejected.unauthenticated, undefined)
  await h.settle()
  assert.equal(h.snap().selection, 'n15')
})

test('neither the pool snapshot nor a credential shows the secret when inspected or serialized', async () => {
  const h = harness()
  const url = 'http://127.0.0.1:61000/'
  h.files.set('A', { kind: 'ok', text: endpointText(61000, 'a') })
  h.pool.focus({ sessionId: 'A' })
  await h.poll()
  await h.mountAndReady(url)
  const secret = secretFor('a')
  const credential = h.entryOf(url)!.endpoint.credential
  assert.equal(inspect(credential), '[secret]')
  assert.ok(!inspect(h.snap(), { depth: Infinity, showHidden: true }).includes(secret))
  assert.ok(!JSON.stringify(h.snap()).includes(secret))
})

test('theme and locale go out at the same moments: after each proof (first, focus change, reconnect) and on a change', async () => {
  const h = harness()
  const a = 'http://127.0.0.1:60100/'
  const b = 'http://127.0.0.1:60101/'
  h.files.set('A', { kind: 'ok', text: endpointText(60100, 'a') })
  h.files.set('B', { kind: 'ok', text: endpointText(60101, 'b') })
  // Mirrors the Workbench effects: each preference is posted when the visible
  // entry is connected and authenticated, keyed by its url, frameKey and
  // readySeq plus the preference's own value.
  let theme: 'light' | 'dark' = 'light'
  let locale: 'en' | 'zh-CN' = 'en'
  const last = { theme: '', locale: '' }
  const sync = () => {
    const s = h.snap()
    const v = s.entries.find(e => e.url === s.visibleUrl)
    if (v === undefined || v.state !== 'connected' || !v.authed) { last.theme = ''; last.locale = ''; return }
    const key = `${v.url} ${v.frameKey} ${v.readySeq}`
    if (last.theme !== `${key} ${theme}`) { last.theme = `${key} ${theme}`; h.pool.post({ type: 'os-optics.theme', v: 1, theme }) }
    if (last.locale !== `${key} ${locale}`) { last.locale = `${key} ${locale}`; h.pool.post({ type: 'os-optics.locale', v: 1, locale }) }
  }
  h.pool.snapshot.subscribe(sync)
  const sent = (type: string, url: string) => h.posted.filter(p => p.url === url && p.data.type === type).map(p => p.data)

  h.pool.focus({ sessionId: 'A' })
  await h.poll()
  assert.deepEqual(sent('os-optics.locale', a), [], 'nothing before the proof')
  await h.mountAndReady(a, 'a')
  assert.deepEqual(sent('os-optics.locale', a), [{ type: 'os-optics.locale', v: 1, locale: 'en' }])
  assert.equal(sent('os-optics.theme', a).length, 1)
  assert.equal(h.posted.find(p => p.data.type === 'os-optics.locale')!.target, 'http://127.0.0.1:60100', 'exact Viewer origin')

  // The locale changes: only the locale goes out again.
  locale = 'zh-CN'
  sync()
  assert.deepEqual(sent('os-optics.locale', a).at(-1), { type: 'os-optics.locale', v: 1, locale: 'zh-CN' })
  assert.equal(sent('os-optics.theme', a).length, 1)

  // Another pooled Viewer becomes the focused one, then the first again.
  h.pool.focus({ sessionId: 'B' })
  await h.poll()
  await h.mountAndReady(b, 'b')
  assert.deepEqual(sent('os-optics.locale', b), [{ type: 'os-optics.locale', v: 1, locale: 'zh-CN' }])
  const beforeReturn = sent('os-optics.locale', a).length
  h.pool.focus({ sessionId: 'A' })
  await h.poll()
  assert.equal(sent('os-optics.locale', a).length, beforeReturn + 1, 'sent again after the focus challenge is answered')
  assert.equal(sent('os-optics.theme', a).length, 2)

  // A lost Viewer gets nothing; after it reconnects (a fresh proof) it gets both again.
  h.alive.set(a, false)
  await h.poll()
  await h.poll()
  assert.equal(h.snap().state, 'disconnected')
  const lost = sent('os-optics.locale', a).length
  locale = 'en'
  sync()
  assert.equal(sent('os-optics.locale', a).length, lost, 'nothing is sent while disconnected')
  h.alive.set(a, true)
  await h.poll()
  assert.equal(h.snap().state, 'connected', 'reconnected by a fresh proof of the kept document')
  assert.deepEqual(sent('os-optics.locale', a).at(-1), { type: 'os-optics.locale', v: 1, locale: 'en' })
  assert.equal(sent('os-optics.theme', a).length, 3)
})

// ---- slow is not dead: liveness misses and recovery without a reload ----

/** A connected, focused Viewer for Session A at `port`, instance `a`. */
async function connectedViewer(port: number) {
  const h = harness()
  const url = `http://127.0.0.1:${port}/`
  h.files.set('A', { kind: 'ok', text: endpointText(port, 'a') })
  h.pool.focus({ sessionId: 'A' })
  await h.poll()
  assert.equal(await h.mountAndReady(url, 'a'), true)
  return { h, url }
}

/** Poll once with every probe timing out, then let `ms` pass (the probe's own wait). */
async function missSlowly(h: ReturnType<typeof harness>, ms: number) {
  await h.poll()
  h.advance(ms)
}

test('probes that time out for about 10 s and then answer leave the Viewer connected: no overlay, no reload, no new challenge round', async () => {
  const { h, url } = await connectedViewer(61000)
  const key = h.frameKeyOf(url)
  const loads = h.entryOf(url)!.loadSeq
  const contexts = h.contexts(url).length
  h.slow.add(url)
  for (let i = 0; i < 4; i++) {
    await missSlowly(h, 2500)
    assert.equal(h.snap().state, 'connected', `timeout ${i + 1} at ${(i + 1) * 2.5} s is only a miss`)
  }
  assert.equal(h.entryOf(url)!.state, 'connected')
  assert.ok(4 > SLOW_MISSES_BEFORE_DISCONNECT && 10_000 < SLOW_GRACE_MS, 'more misses than the threshold, but within the grace')
  // The probe timeout grows while probes keep timing out, and falls back once one answers.
  assert.deepEqual(h.probeTimeouts.slice(-4), [PROBE_TIMEOUT_MS, PROBE_TIMEOUT_MS * 2, PROBE_TIMEOUT_MAX_MS, PROBE_TIMEOUT_MAX_MS])
  h.slow.delete(url)
  await h.poll()
  await h.poll()
  assert.equal(h.probeTimeouts.at(-1), PROBE_TIMEOUT_MS)
  assert.equal(h.snap().state, 'connected')
  assert.equal(h.frameKeyOf(url), key, 'no reload')
  assert.equal(h.entryOf(url)!.loadSeq, loads, 'the same document')
  assert.equal(h.contexts(url).length, contexts, 'the focus context was not re-sent: nothing was lost')
  assert.ok(!h.snap().history.some(x => x.state === 'disconnected'))
  assert.equal(h.post('os-optics.theme'), true)
})

test('a Viewer silent for more than 15 s over 3+ misses shows disconnected; when it answers, the same frame is challenged again and connected only after a valid proof', async () => {
  const { h, url } = await connectedViewer(61010)
  const key = h.frameKeyOf(url)
  const loads = h.entryOf(url)!.loadSeq
  const contexts = h.contexts(url).length
  h.slow.add(url)
  await missSlowly(h, 5000)
  await missSlowly(h, 5000)
  await missSlowly(h, 5000)
  assert.equal(h.snap().state, 'connected', 'three misses, but the last was probed 10 s after the last answer, inside the grace')
  await missSlowly(h, 5000)
  assert.equal(h.snap().state, 'disconnected', 'sustained silence: shown disconnected (overlay)')
  const lost = h.entryOf(url)!
  assert.equal(lost.state, 'disconnected')
  assert.equal(lost.authed, false, 'the earlier proof no longer holds')
  assert.equal(frameDisplayable(lost), true, 'the proven document stays displayed (dimmed) under the overlay')
  assert.equal(h.post('os-optics.theme'), false, 'nothing is sent to a lost Viewer')
  assert.equal(h.frameKeyOf(url), key)

  // It answers again. The proof is held back for now, to look at the state in between.
  h.manual()
  const challenges = h.challenges(url).length
  h.slow.delete(url)
  await h.poll()
  assert.equal(h.challenges(url).length, challenges + 1, 'one recovery challenge')
  const challenge = h.challenges(url).at(-1)!
  assert.equal(challenge.instance_id, 'a')
  assert.equal(h.frameKeyOf(url), key, 'on the same frame, no reload')
  assert.equal(h.snap().state, 'disconnected', 'still lost until a proof verifies')
  assert.equal(h.post('os-optics.theme'), false, 'nothing is sent before the proof')
  // A proof for another nonce, or made with another secret, does not reconnect it.
  const origin = 'http://127.0.0.1:61010'
  assert.equal(h.receive({ source: h.frame(url), origin, data: { type: 'os-optics.auth.proof', v: 1, nonce: 'B'.repeat(43), instance_id: 'a', proof: proofFor(secretFor('a'), 'B'.repeat(43), 'a', origin) } }), false)
  await h.settle()
  assert.equal(h.snap().state, 'disconnected')
  // Another poll while the challenge is outstanding neither re-asks nor reloads.
  await h.poll()
  assert.equal(h.challenges(url).length, challenges + 1)
  assert.equal(h.frameKeyOf(url), key)
  h.answer(url, challenge, h.documents.get(url)!.seq)
  await h.settle()
  assert.equal(h.snap().state, 'connected', 'the overlay clears as soon as the proof verifies')
  assert.equal(h.entryOf(url)!.authed, true)
  assert.equal(h.frameKeyOf(url), key, 'same frame')
  assert.equal(h.entryOf(url)!.loadSeq, loads, 'same document: design, selection and camera survive')
  assert.equal(h.contexts(url).length, contexts + 1, 'the focus context goes out again after the proof')
  assert.deepEqual(h.snap().history.map(x => x.state).slice(-2), ['disconnected', 'connected'])
  assert.equal(h.post('os-optics.theme'), true)
})

test('a recovery challenge answered with a bad proof reloads the frame at once; one not answered at all, after the bounded re-challenges', async () => {
  for (const failure of ['bad-proof', 'no-proof'] as const) {
    const port = failure === 'bad-proof' ? 61020 : 61021
    const { h, url } = await connectedViewer(port)
    const key = h.frameKeyOf(url)
    h.alive.set(url, false)
    for (let i = 0; i < REFUSALS_BEFORE_DISCONNECT; i++) await h.poll()
    assert.equal(h.snap().state, 'disconnected')
    if (failure === 'bad-proof') h.secrets.set('a', secretFor('someone-else'))
    else h.proofless.add(url)
    h.alive.set(url, true)
    await h.poll()
    if (failure === 'no-proof') {
      assert.equal(h.frameKeyOf(url), key, `${failure}: waits for the proof first`)
      assert.equal(h.snap().state, 'disconnected')
      // Asked again (a fresh nonce each time) on answered probes, RECOVERY_RECHALLENGES times, before a reload.
      for (let i = 0; i <= RECOVERY_RECHALLENGES; i++) {
        assert.equal(h.frameKeyOf(url), key, `${failure}: re-challenge ${i}, no reload yet`)
        h.advance(3001)
        await h.poll()
      }
    }
    assert.equal(h.frameKeyOf(url), key + 1, `${failure}: reloaded`)
    assert.equal(h.snap().state, 'connecting', failure)
    assert.equal(h.entryOf(url)!.authed, false, failure)
    assert.equal(h.post('os-optics.theme'), false, failure)
    // The reloaded document is challenged as usual and connects only once it proves the descriptor.
    h.secrets.delete('a')
    h.proofless.delete(url)
    assert.equal(await h.mountAndReady(url, 'a'), true, failure)
    assert.equal(h.frameKeyOf(url), key + 1, `${failure}: one reload, no loop`)
  }
})

test('a refused connection still shows disconnected promptly, without waiting for the slow-Viewer grace', async () => {
  const { h, url } = await connectedViewer(61030)
  h.alive.set(url, false)
  for (let i = 1; i < REFUSALS_BEFORE_DISCONNECT; i++) {
    await h.poll()
    assert.equal(h.snap().state, 'connected', 'a single refusal is tolerated')
  }
  await h.poll()
  assert.equal(h.snap().state, 'disconnected', 'no time passed: refusals do not wait for SLOW_GRACE_MS')
  assert.equal(h.post('os-optics.theme'), false)
  // A refusal after a run of timeouts counts as well.
  const second = await connectedViewer(61031)
  second.h.slow.add(second.url)
  await missSlowly(second.h, 2500)
  second.h.slow.delete(second.url)
  second.h.alive.set(second.url, false)
  await second.h.poll()
  assert.equal(second.h.snap().state, 'disconnected')
})

test('a changed descriptor (a new instance) after a loss reloads the frame instead of re-challenging the old document', async () => {
  const h = harness()
  const url = 'http://127.0.0.1:61040/'
  h.files.set('A', { kind: 'ok', text: endpointText(61040, 'a', '127.0.0.1', '2026-12-13T10:00:00Z') })
  h.pool.focus({ sessionId: 'A' })
  await h.poll()
  assert.equal(await h.mountAndReady(url, 'a'), true)
  h.alive.set(url, false)
  await h.poll()
  await h.poll()
  assert.equal(h.snap().state, 'disconnected')
  const challenges = h.challenges(url).length
  // The Viewer comes back as a new instance with a new secret on the same port, and rewrites the descriptor.
  h.files.set('A', { kind: 'ok', text: endpointText(61040, 'a2', '127.0.0.1', '2026-12-13T10:05:00Z') })
  h.alive.set(url, true)
  await h.poll()
  assert.equal(h.frameKeyOf(url), 2, 'reloaded')
  assert.equal(h.snap().state, 'connecting')
  assert.equal(h.challenges(url).length, challenges, 'the old document was asked nothing')
  assert.equal(await h.mountAndReady(url, 'a2'), true)
  assert.equal(h.entryOf(url)!.verifiedInstanceId, 'a2')
  assert.equal(h.pool.snapshot.getSnapshot().entries.length, 1, 'no duplicate instance')

  // A lost entry whose document was replaced meanwhile (a navigation) has nothing proven to ask: reload.
  h.alive.set(url, false)
  await h.poll()
  await h.poll()
  assert.equal(h.snap().state, 'disconnected')
  h.manual()
  h.pool.frameLoaded(url, h.frameKeyOf(url))
  h.alive.set(url, true)
  await h.poll()
  assert.equal(h.frameKeyOf(url), 2, 'the new document gets its identify challenge first')
  h.advance(3001)
  await h.poll()
  assert.equal(h.frameKeyOf(url), 3, 'unanswered: reloaded')
})

// ---- recovery under a busy machine: pending challenges, bounded re-challenges, hang detection ----

/** Lose the visible Viewer by refused connections (no time passes). */
async function loseByRefusal(h: ReturnType<typeof harness>, url: string) {
  h.alive.set(url, false)
  for (let i = 0; i < REFUSALS_BEFORE_DISCONNECT; i++) await h.poll()
  assert.equal(h.snap().state, 'disconnected')
}

/**
 * Hold the verification of proofs for `url`'s current descriptor until released (the real HMAC check runs then).
 * While it is held, use `pool.pollNow()`, not `poll()`/`settle()`, which wait for verifications to finish.
 */
function holdVerify(h: ReturnType<typeof harness>, url: string): () => void {
  const credential = h.entryOf(url)!.endpoint.credential
  const original = credential.verify.bind(credential)
  let release!: () => void
  const gate = new Promise<void>((r) => { release = r })
  Object.defineProperty(credential, 'verify', {
    configurable: true,
    value: async (...args: Parameters<typeof original>) => { await gate; return original(...args) },
  })
  return () => { delete (credential as { verify?: unknown }).verify; release() }
}

test('a probe that times out while a recovery proof is being signed or verified leaves the challenge alone: the late but valid proof still connects', async () => {
  // Being signed: the challenge is out, the Viewer has not answered yet, and probes time out meanwhile.
  {
    const { h, url } = await connectedViewer(61100)
    const key = h.frameKeyOf(url)
    h.slow.add(url)
    for (let i = 0; i < 4; i++) await missSlowly(h, 5000)
    assert.equal(h.snap().state, 'disconnected')
    h.manual()
    h.slow.delete(url)
    await h.poll()
    const asked = h.challenges(url).length
    const challenge = h.challenges(url).at(-1)!
    const unknown = h.snap().rejected['unknown-challenge'] ?? 0
    // An answer does not make the next probe fast while the recovery is pending.
    h.slow.add(url)
    await missSlowly(h, 1000)
    assert.equal(h.probeTimeouts.at(-1), PROBE_TIMEOUT_MAX_MS, 'the grown probe timeout is kept while recovering')
    await missSlowly(h, 1000)
    assert.equal(h.snap().state, 'disconnected')
    assert.equal(h.challenges(url).length, asked, 'timeouts neither withdraw nor re-ask')
    h.slow.delete(url)
    // The proof arrives within authTimeoutMs of the challenge (2 s of 3 s), after two timed-out probes.
    h.answer(url, challenge, h.documents.get(url)!.seq)
    await h.settle()
    assert.equal(h.snap().state, 'connected', 'the late but valid proof connects')
    assert.equal(h.frameKeyOf(url), key, 'no reload')
    assert.equal(h.snap().rejected['unknown-challenge'] ?? 0, unknown, 'the proof was not discarded')
    await h.poll()
    assert.equal(h.probeTimeouts.at(-1), PROBE_TIMEOUT_MS, 'connected again: the probe timeout falls back')
  }
  // Being verified: the proof arrived, and a probe times out before its verdict.
  {
    const { h, url } = await connectedViewer(61101)
    await loseByRefusal(h, url)
    h.manual()
    h.alive.set(url, true)
    await h.poll()
    const challenge = h.challenges(url).at(-1)!
    const release = holdVerify(h, url)
    h.answer(url, challenge, h.documents.get(url)!.seq)
    h.slow.add(url)
    await h.pool.pollNow()
    assert.equal(h.snap().state, 'disconnected', 'still lost while the proof is verified')
    assert.equal(h.post('os-optics.theme'), false, 'nothing is posted before verification')
    release()
    await h.settle()
    assert.equal(h.snap().state, 'connected', 'the verdict lands in the current epoch')
    assert.equal(h.entryOf(url)!.authed, true)
  }
})

test('a refusal while a recovery challenge is pending, or its proof is verified, withdraws it; the next answer gets a fresh one', async () => {
  const { h, url } = await connectedViewer(61110)
  const key = h.frameKeyOf(url)
  await loseByRefusal(h, url)
  h.manual()
  h.alive.set(url, true)
  await h.poll()
  const first = h.challenges(url).at(-1)!
  h.alive.set(url, false)
  await h.poll()
  const unknown = h.snap().rejected['unknown-challenge'] ?? 0
  h.answer(url, first, h.documents.get(url)!.seq)
  await h.settle()
  assert.equal(h.snap().state, 'disconnected', 'a proof for the withdrawn challenge connects nothing')
  assert.equal(h.snap().rejected['unknown-challenge'], unknown + 1)
  // Answered again: a fresh challenge (new nonce), whose proof is held while it verifies, then refused once more.
  h.alive.set(url, true)
  await h.poll()
  const second = h.challenges(url).at(-1)!
  assert.notEqual(second.nonce, first.nonce)
  const release = holdVerify(h, url)
  h.answer(url, second, h.documents.get(url)!.seq)
  h.alive.set(url, false)
  await h.pool.pollNow()
  release()
  await h.settle()
  assert.equal(h.snap().state, 'disconnected', 'a verdict on a withdrawn challenge authenticates nothing')
  assert.equal(h.entryOf(url)!.authed, false)
  assert.equal(h.post('os-optics.theme'), false)
  // And once it answers for good, a third fresh challenge connects the same frame.
  h.alive.set(url, true)
  await h.poll()
  const third = h.challenges(url).at(-1)!
  assert.ok(third.nonce !== second.nonce && third.nonce !== first.nonce)
  h.answer(url, third, h.documents.get(url)!.seq)
  await h.settle()
  assert.equal(h.snap().state, 'connected')
  assert.equal(h.frameKeyOf(url), key, 'withdrawals never reloaded the frame')
})

test('a descriptor change while a recovery challenge is pending restarts or reloads the entry; the old document is never connected for it', async () => {
  for (const reachable of [true, false]) {
    const h = harness()
    const port = reachable ? 61120 : 61121
    const url = `http://127.0.0.1:${port}/`
    h.files.set('A', { kind: 'ok', text: endpointText(port, 'a', '127.0.0.1', '2026-12-13T10:00:00Z') })
    h.pool.focus({ sessionId: 'A' })
    await h.poll()
    assert.equal(await h.mountAndReady(url, 'a'), true)
    await loseByRefusal(h, url)
    h.manual()
    h.alive.set(url, true)
    await h.poll()
    const challenge = h.challenges(url).at(-1)!
    assert.equal(challenge.instance_id, 'a')
    // The old document answers, and its proof is being verified when the descriptor names a new instance.
    const release = holdVerify(h, url)
    h.answer(url, challenge, h.documents.get(url)!.seq)
    h.files.set('A', { kind: 'ok', text: endpointText(port, 'a2', '127.0.0.1', '2026-12-13T10:05:00Z') })
    if (!reachable) h.alive.set(url, false)
    await h.pool.pollNow()
    release()
    await h.settle()
    const entry = h.entryOf(url)!
    assert.notEqual(entry.state, 'connected', `${reachable}: never connected on the old document's proof`)
    assert.equal(entry.authed, false)
    assert.equal(entry.verifiedInstanceId, undefined)
    assert.notEqual(h.snap().state, 'connected')
    assert.equal(h.post('os-optics.theme'), false)
    h.automatic()
    if (reachable) {
      assert.equal(h.frameKeyOf(url), 2, 'restarted: the frame reloads for the new instance')
      assert.equal(entry.endpoint.instanceId, 'a2')
      assert.equal(await h.mountAndReady(url, 'a2'), true)
      assert.equal(h.entryOf(url)!.verifiedInstanceId, 'a2')
    } else {
      assert.equal(h.snap().state, 'disconnected')
      h.alive.set(url, true)
      await h.poll()
      assert.equal(h.frameKeyOf(url), 2, 'once the new instance answers, the entry restarts')
      assert.equal(await h.mountAndReady(url, 'a2'), true)
    }
  }
})

test('a recovery proof that arrives after authTimeoutMs is rejected and re-challenged on an answered probe, then reloads after RECOVERY_RECHALLENGES', async () => {
  assert.equal(RECOVERY_RECHALLENGES, 2)
  const { h, url } = await connectedViewer(61130)
  const key = h.frameKeyOf(url)
  await loseByRefusal(h, url)
  h.manual()
  h.alive.set(url, true)
  await h.poll()
  const nonces = new Set<string>()
  for (let attempt = 0; attempt <= RECOVERY_RECHALLENGES; attempt++) {
    const challenge = h.challenges(url).at(-1)!
    assert.ok(!nonces.has(challenge.nonce), 'every re-challenge has a fresh nonce')
    nonces.add(challenge.nonce)
    const unknown = h.snap().rejected['unknown-challenge'] ?? 0
    h.advance(3001)
    h.answer(url, challenge, h.documents.get(url)!.seq)
    await h.settle()
    assert.equal(h.snap().rejected['unknown-challenge'], unknown + 1, `late proof ${attempt + 1} rejected`)
    if (attempt === RECOVERY_RECHALLENGES) break
    assert.equal(h.snap().state, 'disconnected', 'a late proof connects nothing')
    assert.equal(h.frameKeyOf(url), key, `late proof ${attempt + 1}: not reloaded yet`)
    // No re-challenge while probes time out; the next answered probe asks again.
    const asked = h.challenges(url).length
    h.slow.add(url)
    await h.poll()
    assert.equal(h.challenges(url).length, asked, 'no re-challenge on a timed-out probe')
    h.slow.delete(url)
    await h.poll()
    assert.equal(h.challenges(url).length, asked + 1, 're-challenged on an answered probe')
  }
  assert.equal(nonces.size, RECOVERY_RECHALLENGES + 1)
  assert.equal(h.frameKeyOf(url), key + 1, 'the re-challenges are used up: reloaded')
  assert.equal(h.snap().state, 'connecting')
  assert.equal(h.entryOf(url)!.authed, false)
})

test('a bad recovery proof reloads at once, also on a re-challenge, without using the remaining attempts', async () => {
  const { h, url } = await connectedViewer(61140)
  const key = h.frameKeyOf(url)
  await loseByRefusal(h, url)
  h.manual()
  h.alive.set(url, true)
  await h.poll()
  // The first recovery challenge goes unanswered; the second is answered with a proof from another secret.
  h.advance(3001)
  await h.poll()
  assert.equal(h.frameKeyOf(url), key, 're-challenged')
  const challenge = h.challenges(url).at(-1)!
  h.secrets.set('a', secretFor('someone-else'))
  const bad = h.snap().rejected['bad-proof'] ?? 0
  h.answer(url, challenge, h.documents.get(url)!.seq)
  await h.settle()
  assert.equal(h.snap().rejected['bad-proof'], bad + 1)
  assert.equal(h.frameKeyOf(url), key + 1, 'reloaded at once')
  assert.equal(h.snap().state, 'connecting')
  assert.equal(h.post('os-optics.theme'), false)
})

test('the re-challenge budget is bounded per loss: RECOVERY_RECHALLENGES unanswered re-asks, and it starts over after a recovery', async () => {
  const { h, url } = await connectedViewer(61150)
  const key = h.frameKeyOf(url)
  for (let loss = 0; loss < 2; loss++) {
    await loseByRefusal(h, url)
    h.manual()
    h.alive.set(url, true)
    await h.poll()
    const asked = h.challenges(url).length
    for (let i = 0; i < RECOVERY_RECHALLENGES; i++) {
      h.advance(3001)
      await h.poll()
    }
    assert.equal(h.challenges(url).length, asked + RECOVERY_RECHALLENGES, `loss ${loss + 1}: re-asked RECOVERY_RECHALLENGES times`)
    assert.equal(h.frameKeyOf(url), key, `loss ${loss + 1}: no reload yet`)
    // The last allowed challenge is answered in time: connected, and the budget starts over for the next loss.
    h.answer(url, h.challenges(url).at(-1)!, h.documents.get(url)!.seq)
    await h.settle()
    assert.equal(h.snap().state, 'connected', `loss ${loss + 1}: recovered`)
  }
  // A third loss with no answer at all: RECOVERY_RECHALLENGES re-asks, then one reload.
  await loseByRefusal(h, url)
  h.proofless.add(url)
  h.alive.set(url, true)
  await h.poll()
  for (let i = 0; i < RECOVERY_RECHALLENGES; i++) {
    h.advance(3001)
    await h.poll()
    assert.equal(h.frameKeyOf(url), key)
  }
  h.advance(3001)
  await h.poll()
  assert.equal(h.frameKeyOf(url), key + 1, 'reloaded once the budget is used up')
  h.advance(3001)
  await h.poll()
  assert.equal(h.frameKeyOf(url), key + 1, 'no further reload while the reloaded document waits for its load')
})

test('a hung Viewer (port open, no answer) shows disconnected about 15 s after its last answer: probes of 2.5 s, 5 s and 5 s', async () => {
  assert.equal(PROBE_TIMEOUT_MAX_MS, 5000)
  const { h, url } = await connectedViewer(61160)
  h.slow.add(url)
  const pollGap = 1000
  const expected = [PROBE_TIMEOUT_MS, PROBE_TIMEOUT_MS * 2, PROBE_TIMEOUT_MAX_MS]
  let elapsed = 0
  for (const [i, timeout] of expected.entries()) {
    // The poll starts one poll interval after the last one ended, and its probe waits the full timeout.
    elapsed += pollGap + timeout
    h.advance(pollGap + timeout)
    await h.poll()
    assert.equal(h.probeTimeouts.at(-1), timeout)
    assert.equal(h.snap().state, i < expected.length - 1 ? 'connected' : 'disconnected', `miss ${i + 1} at ${elapsed / 1000} s`)
  }
  assert.ok(elapsed >= SLOW_GRACE_MS && elapsed < SLOW_GRACE_MS + 1000, `detected at ${elapsed / 1000} s`)
})

test('C8: a download is saved only from the visible, authenticated Viewer at its origin that announced `download`', async () => {
  const saved: { filename: string; mime: string; data: string }[] = []
  const h = harness(undefined, undefined, (file) => { saved.push(file) })
  const urlA = 'http://127.0.0.1:43123/'
  const urlB = 'http://127.0.0.1:43124/'
  h.pool.focus({ sessionId: 'A' })
  h.files.set('A', { kind: 'ok', text: endpointText(43123, 'a') })
  await h.poll()
  assert.equal(await h.mountAndReady(urlA, 'a', ['context', DOWNLOAD_CAPABILITY]), true)
  assert.deepEqual(h.challenges(urlA).at(-1)?.downloads, ['zip'], 'the challenge says which further types are saved')
  const file = { filename: 'ray fan (1).png', mime: 'image/png', data: Buffer.from('png bytes').toString('base64') }
  const download = (extra: Record<string, unknown> = {}) => ({ type: 'os-optics.download', v: 1, instance_id: 'a', ...file, ...extra })
  const send = (url: string, data: unknown, origin = new URL(url).origin) => h.receive({ source: h.frame(url), origin, data })
  const refused = () => h.snap().rejected['download-refused'] ?? 0

  assert.equal(send(urlA, download()), true)
  assert.deepEqual(saved, [file], 'saved as sent')
  h.advance(DOWNLOAD_MIN_INTERVAL_MS)
  const { instance_id: _omit, ...unnamed } = download()
  assert.equal(send(urlA, unnamed), true, 'instance_id may be left out')
  assert.equal(saved.length, 2)

  h.advance(DOWNLOAD_MIN_INTERVAL_MS)
  assert.equal(send(urlA, download({ instance_id: 'other' })), false, 'another instance is refused')
  assert.equal(send(urlA, download(), 'http://127.0.0.1:1'), false, 'another origin is refused')
  assert.equal(send(urlA, download({ filename: '../x.png' })), false, 'a path is refused')
  assert.equal(send(urlA, download({ mime: 'text/html' })), false, 'a mismatched type is refused')
  assert.equal(saved.length, 2)

  // Another Session's Viewer, without the capability: its download is refused, and A (now hidden) is refused too.
  h.pool.focus({ sessionId: 'B' })
  h.files.set('B', { kind: 'ok', text: endpointText(43124, 'b') })
  await h.poll()
  assert.equal(await h.mountAndReady(urlB, 'b', ['context']), true)
  h.advance(DOWNLOAD_MIN_INTERVAL_MS)
  assert.equal(send(urlB, download({ instance_id: 'b' })), false, 'no `download` capability')
  assert.equal(send(urlA, download()), false, 'not the visible Viewer')
  assert.equal(saved.length, 2)
})

test('C8: two saves in quick succession are both made, one interval apart; a third meanwhile is refused and said', async () => {
  const saved: { filename: string }[] = []
  const h = harness(undefined, undefined, (file) => { saved.push(file) })
  const url = 'http://127.0.0.1:43123/'
  h.pool.focus({ sessionId: 'A' })
  h.files.set('A', { kind: 'ok', text: endpointText(43123, 'a') })
  await h.poll()
  assert.equal(await h.mountAndReady(url, 'a', ['context', DOWNLOAD_CAPABILITY]), true)
  const send = (filename: string, mime: string) => h.receive({
    source: h.frame(url), origin: new URL(url).origin,
    data: { type: 'os-optics.download', v: 1, instance_id: 'a', filename, mime, data: Buffer.from(filename).toString('base64') },
  })
  // Save PNG, then a CSV export a moment later: the second waits for its turn instead of being dropped.
  assert.equal(send('spot.png', 'image/png'), true)
  h.advance(DOWNLOAD_MIN_INTERVAL_MS / 4)
  assert.equal(send('rays.csv', 'text/csv'), true, 'accepted to wait for its turn')
  assert.deepEqual(saved.map(f => f.filename), ['spot.png'], 'not before the interval')
  // A third while the second waits: not made, and counted for the pane's notice.
  assert.equal(send('extra.json', 'application/json'), false)
  assert.equal(h.snap().savesNotMade, 1)
  h.advance(DOWNLOAD_MIN_INTERVAL_MS)
  assert.deepEqual(saved.map(f => f.filename), ['spot.png', 'rays.csv'], 'the waiting one is made at its turn')
  assert.equal(h.snap().savesNotMade, 1)
  // The next one after the interval is made at once.
  h.advance(DOWNLOAD_MIN_INTERVAL_MS)
  assert.equal(send('again.png', 'image/png'), true)
  assert.equal(saved.length, 3)

  // A waiting save whose Viewer stopped being shown before its turn is not made, and said.
  h.advance(DOWNLOAD_MIN_INTERVAL_MS / 4)
  assert.equal(send('late.png', 'image/png'), true)
  h.pool.focus({ sessionId: 'B' })
  await h.poll()
  h.advance(DOWNLOAD_MIN_INTERVAL_MS)
  assert.equal(saved.length, 3)
  assert.equal(h.snap().savesNotMade, 2)
})

test('C8: a download is refused before the Viewer authenticated and when the host offers no save', async () => {
  const saved: unknown[] = []
  const h = harness(undefined, undefined, (file) => { saved.push(file) })
  const url = 'http://127.0.0.1:43123/'
  h.pool.focus({ sessionId: 'A' })
  h.files.set('A', { kind: 'ok', text: endpointText(43123, 'a') })
  await h.poll()
  h.manual()
  await h.load(url, 'a', ['context', DOWNLOAD_CAPABILITY])
  const data = { type: 'os-optics.download', v: 1, instance_id: 'a', filename: 'a.csv', mime: 'text/csv', data: Buffer.from('x,y').toString('base64') }
  assert.equal(h.receive({ source: h.frame(url), origin: new URL(url).origin, data }), false)
  assert.equal(h.snap().rejected.unauthenticated, 1)
  assert.equal(saved.length, 0)

  const bare = harness()
  bare.pool.focus({ sessionId: 'A' })
  bare.files.set('A', { kind: 'ok', text: endpointText(43123, 'a') })
  await bare.poll()
  assert.equal(await bare.mountAndReady(url, 'a', ['context', DOWNLOAD_CAPABILITY]), true)
  assert.equal(bare.receive({ source: bare.frame(url), origin: new URL(url).origin, data }), false)
  assert.equal(bare.snap().rejected['download-refused'], 1)
})

test('C9: the example a Viewer announces in ready is kept on its entry, and a later ready without one clears it', async () => {
  const h = harness()
  const url = 'http://127.0.0.1:43123/'
  h.pool.focus({ sessionId: 'A' })
  h.files.set('A', { kind: 'ok', text: endpointText(43123, 'a') })
  await h.poll()
  assert.equal(await h.mountAndReady(url, 'a', ['context', 'examples']), true)
  assert.equal(h.entryOf(url)?.example, undefined)
  const ready = (extra: Record<string, unknown>) => ({ type: 'os-optics.ready', v: 1, instance_id: 'a', page: 'live', capabilities: ['context', 'examples'], ...extra })
  const example = { name: 'cooke-triplet', title: 'Cooke triplet', title_zh: '库克三片式物镜' }
  assert.equal(h.receive({ source: h.frame(url), origin: new URL(url).origin, data: ready({ example }) }), true)
  assert.deepEqual(h.entryOf(url)?.example, { name: example.name, title: example.title, titleZh: example.title_zh })
  assert.equal(h.receive({ source: h.frame(url), origin: new URL(url).origin, data: ready({}) }), true)
  assert.equal(h.entryOf(url)?.example, undefined)
})

test('a paused pool reads nothing and keeps its entries; start goes on', async () => {
  let reads = 0
  const pool = new ViewerPool({ readEndpoint: async () => { reads += 1; return { kind: 'ok', text: endpointText(54900, 'a') } }, probe: async () => 'alive', pollMs: 1 })
  const reached = async (count: number) => { while (reads < count) await new Promise(resolve => setTimeout(resolve, 1)) }
  pool.start()
  pool.focus({ sessionId: 'A' })
  await reached(3)
  pool.pause()
  const before = reads
  await new Promise(resolve => setTimeout(resolve, 30))
  assert.equal(reads, before)
  assert.equal(pool.snapshot.getSnapshot().entries.length, 1)
  pool.start()
  await reached(before + 3)
  pool.dispose()
})

// ---- Recomputing (os-optics-kit#250) ----

/** A recompute request as the Kit bridge posts it. */
const recomputeData = (extra: Record<string, unknown> = {}) => ({
  type: 'os-optics.recompute', v: 1, instance_id: 'a', request_id: 'r0123456789abcdef01234567', attempt: 'stale/1', case: 'stale',
  argv: ['live', 'run', '/w/lens.json', '--out-dir', '/w/old-recomputed', '--case', 'stale'], command: 'os-optics-kit live run ...',
  run_dir: '/w/old-recomputed', ...extra,
})

test('recompute: the challenge lists the action only when the workbench runs recomputations', async () => {
  const runs: unknown[] = []
  const h = harness(undefined, undefined, undefined, (request) => { runs.push(request) })
  const url = 'http://127.0.0.1:43123/'
  h.pool.focus({ sessionId: 'A' })
  h.files.set('A', { kind: 'ok', text: endpointText(43123, 'a') })
  await h.poll()
  assert.equal(await h.mountAndReady(url, 'a', ['context', 'recompute']), true)
  assert.deepEqual(h.challenges(url).at(-1)?.actions, ['recompute'])

  const bare = harness()
  bare.pool.focus({ sessionId: 'A' })
  bare.files.set('A', { kind: 'ok', text: endpointText(43123, 'a') })
  await bare.poll()
  assert.equal(await bare.mountAndReady(url, 'a', ['context', 'recompute']), true)
  assert.equal(bare.challenges(url).at(-1)?.actions, undefined, 'an earlier workbench\'s challenge: no action')
  assert.equal(bare.receive({ source: bare.frame(url), origin: new URL(url).origin, data: recomputeData() }), false)
  assert.equal(bare.snap().rejected['recompute-refused'], 1)
})

test('recompute: only the visible, authenticated Live page that announced it is heard; the answer goes back to that document only', async () => {
  const asked: { request: any; context: any; reply: (s: any) => boolean }[] = []
  const h = harness(undefined, undefined, undefined, (request, context, reply) => { asked.push({ request, context, reply }) })
  const urlA = 'http://127.0.0.1:43123/'
  const urlB = 'http://127.0.0.1:43124/'
  h.pool.focus({ sessionId: 'A', workspacePath: '/w' })
  h.files.set('A', { kind: 'ok', text: endpointText(43123, 'a') })
  await h.poll()
  h.manual()
  await h.load(urlA, 'a', ['context', 'recompute'])
  const send = (url: string, data: unknown, origin = new URL(url).origin) => h.receive({ source: h.frame(url), origin, data })
  assert.equal(send(urlA, recomputeData()), false, 'before the proof')
  assert.equal(h.snap().rejected.unauthenticated, 1)
  h.automatic()
  await h.load(urlA, 'a', ['context', 'recompute'])
  assert.equal(send(urlA, recomputeData({ instance_id: 'other' })), false, 'another instance')
  assert.equal(send(urlA, recomputeData(), 'http://127.0.0.1:1'), false, 'another origin')
  assert.equal(send(urlA, recomputeData({ argv: ['view', 'x', 'y'] })), false, 'not a live run')
  assert.equal(send(urlA, recomputeData({ extra: 1 })), false, 'an unknown member')
  assert.equal(send(urlA, recomputeData({ request_id: 'short' })), false, 'a malformed id')
  assert.equal(send(urlA, recomputeData({ attempt: 'other/1' })), false, 'an attempt of another case')
  assert.equal(asked.length, 0)
  // A long argument list (larger than the 4 KiB bound of other messages) is still one request.
  const long = ['live', 'run', `/w/${'p'.repeat(3000)}.json`, '--out-dir', `/w/${'r'.repeat(3000)}`]
  assert.equal(send(urlA, recomputeData({ argv: long, run_dir: long[4] })), true)
  assert.equal(asked.length, 1)
  assert.deepEqual(asked[0]!.request.argv, long)
  assert.equal(asked[0]!.context.workspacePath, '/w')
  assert.equal(asked[0]!.context.focus.sessionId, 'A')
  const before = h.posted.length
  assert.equal(asked[0]!.reply({ type: 'os-optics.recompute.status', v: 1, request_id: 'r0123456789abcdef01234567', state: 'started' }), true)
  const status = h.posted.slice(before)
  assert.deepEqual(status.map(p => [p.url, p.target, p.data.state]), [[urlA, 'http://127.0.0.1:43123', 'started']])
  assert.equal(asked[0]!.reply({ type: 'os-optics.recompute.status', v: 1, request_id: 'another-request-id', state: 'finished' }), false,
    'only its own request')
  assert.equal(asked[0]!.reply({ type: 'os-optics.recompute.status', v: 1, request_id: 'r0123456789abcdef01234567', state: 'finished' }), true)
  assert.equal(asked[0]!.reply({ type: 'os-optics.recompute.status', v: 1, request_id: 'r0123456789abcdef01234567', state: 'failed' }), false,
    'nothing after a final state')

  // A Viewer without the capability, and a hidden one, are not heard.
  h.pool.focus({ sessionId: 'B', workspacePath: '/v' })
  h.files.set('B', { kind: 'ok', text: endpointText(43124, 'b') })
  await h.poll()
  assert.equal(await h.mountAndReady(urlB, 'b', ['context']), true)
  assert.equal(send(urlB, recomputeData({ instance_id: 'b' })), false, 'no `recompute` capability')
  assert.equal(send(urlA, recomputeData()), false, 'not the visible Viewer')
  assert.equal(asked.length, 1)
})

test('recompute: a reloaded document gets no answer meant for the one before it', async () => {
  const asked: ((s: any) => boolean)[] = []
  const h = harness(undefined, undefined, undefined, (_request, _context, reply) => { asked.push(reply) })
  const url = 'http://127.0.0.1:43123/'
  h.pool.focus({ sessionId: 'A', workspacePath: '/w' })
  h.files.set('A', { kind: 'ok', text: endpointText(43123, 'a') })
  await h.poll()
  assert.equal(await h.mountAndReady(url, 'a', ['context', 'recompute']), true)
  assert.equal(h.receive({ source: h.frame(url), origin: new URL(url).origin, data: recomputeData() }), true)
  await h.load(url, 'a', ['context', 'recompute'])
  const before = h.posted.length
  assert.equal(asked[0]!({ type: 'os-optics.recompute.status', v: 1, request_id: 'r0123456789abcdef01234567', state: 'started' }), false)
  assert.equal(h.posted.length, before)
})

test('recompute: while a request waits for its end the proof is not refreshed for age alone; after it, it is', async () => {
  const asked: ((s: any) => boolean)[] = []
  const h = harness(undefined, undefined, undefined, (_request, _context, reply) => { asked.push(reply) })
  const url = 'http://127.0.0.1:43123/'
  h.pool.focus({ sessionId: 'A', workspacePath: '/w' })
  h.files.set('A', { kind: 'ok', text: endpointText(43123, 'a') })
  await h.poll()
  assert.equal(await h.mountAndReady(url, 'a', ['context', 'recompute']), true)
  assert.equal(h.receive({ source: h.frame(url), origin: new URL(url).origin, data: recomputeData() }), true)
  const challenged = h.challenges(url).length
  h.advance(PROOF_TTL_MS * 0.75)
  await h.poll()
  assert.equal(h.challenges(url).length, challenged, 'no refresh while the page waits for its answer')
  assert.equal(asked[0]!({ type: 'os-optics.recompute.status', v: 1, request_id: 'r0123456789abcdef01234567', state: 'started' }), true,
    'the answer reaches the page that asked, its proof not refreshed in between')
  assert.equal(asked[0]!({ type: 'os-optics.recompute.status', v: 1, request_id: 'r0123456789abcdef01234567', state: 'finished' }), true)
  await h.poll()
  assert.equal(h.challenges(url).length, challenged + 1, 'refreshed once the request ended')

  // A request that never gets its end holds the refresh back for RECOMPUTE_HOLD_MS at most.
  await h.settle()
  h.advance(PROOF_TTL_MS)
  assert.equal(h.receive({ source: h.frame(url), origin: new URL(url).origin, data: recomputeData({ request_id: 'r-second-request-0001' }) }), true)
  const now = h.challenges(url).length
  h.advance(RECOMPUTE_HOLD_MS + 1)
  await h.poll()
  assert.equal(h.challenges(url).length, now + 1)
})
