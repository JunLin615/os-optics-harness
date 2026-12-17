import { test } from 'node:test'
import assert from 'node:assert/strict'
import { RETRIED_REFUSALS, en, trackRefusal, viewerPane, zh, type RefusalTrack } from '../../src/client/locales.ts'
import type { ViewerState } from '../../src/client/viewer-pool.ts'

/** Feed a sequence of pool states through the track, as the pane renders them; returns each pane. */
function run(steps: readonly (readonly [ViewerState, string?])[], place: { elsewhere: boolean; home: boolean }): ReturnType<typeof viewerPane>[] {
  let track: RefusalTrack | undefined
  return steps.map(([state, reason]) => {
    track = trackRefusal(track, state, reason)
    return viewerPane(state, reason, track, false, place.elsewhere, place.home)
  })
}

/** The pool's cycle for a Viewer that never proves itself to this window (refused by its origin): it keeps retrying. */
const CYCLE: readonly (readonly [ViewerState, string?])[] = [
  ['connecting'], ['refused', 'auth-timeout'], ['connecting'], ['refused', 'auth-timeout'], ['connecting'], ['refused', 'auth-timeout'],
]

test('a project whose Viewer keeps refusing offers the way back home at every step, with a steady sentence', () => {
  const panes = run(CYCLE, { elsewhere: true, home: false })
  // The first connection reads as connecting; everything after the first refusal reads as that refusal.
  assert.equal(panes[0]!.text, 'viewer.connecting')
  assert.equal(panes[0]!.offerHome, false)
  for (const pane of panes.slice(1)) {
    assert.equal(pane.text, 'refusal.auth-timeout', 'never flips back to "Connecting"')
    assert.equal(pane.offerHome, true, 'Back to OS Optics workspace')
    assert.equal(pane.code, 'auth-timeout', 'the code stays available for support')
    assert.equal(pane.hint, undefined, 'the way back home is the action here')
  }
})

test('the OS Optics workspace\'s Viewer that keeps refusing says it is retrying, counts, and says what helps', () => {
  const panes = run(CYCLE, { elsewhere: false, home: true })
  const retries = panes.slice(1).map(p => p.retry)
  assert.deepEqual(retries, [
    { key: 'viewer.retryWaiting', n: 1 },
    { key: 'viewer.retryingNow', n: 2 },
    { key: 'viewer.retryWaiting', n: 2 },
    { key: 'viewer.retryingNow', n: 3 },
    { key: 'viewer.retryWaiting', n: 3 },
  ])
  for (const pane of panes.slice(1)) {
    assert.equal(pane.offerHome, false, 'already home')
    assert.equal(pane.hint, 'viewer.retryHint')
    assert.equal(pane.text, 'refusal.auth-timeout')
  }
})

test('a render with the same state counts nothing; a connection clears the count', () => {
  let track = trackRefusal(undefined, 'refused', 'auth-timeout')
  track = trackRefusal(track, 'refused', 'auth-timeout')
  track = trackRefusal(track, 'refused', 'auth-timeout')
  assert.equal(track.tries, 1)
  track = trackRefusal(track, 'connected', undefined)
  assert.equal(track.tries, 0)
  assert.equal(viewerPane('connected', undefined, track, false, true, false).text, undefined)
  // A fresh connection after that is a plain "Connecting" again; the next refusal is the first one.
  track = trackRefusal(track, 'connecting', undefined)
  assert.equal(viewerPane('connecting', undefined, track, false, false, true).text, 'viewer.connecting')
  track = trackRefusal(track, 'refused', 'auth-failed')
  assert.deepEqual(viewerPane('refused', 'auth-failed', track, false, false, true).retry, { key: 'viewer.retryWaiting', n: 1 })
})

test('a Viewer gone in between (no endpoint) ends the refusal story', () => {
  const panes = run([['refused', 'auth-timeout'], ['no-endpoint'], ['connecting']], { elsewhere: true, home: false })
  assert.equal(panes[1]!.text, 'viewer.no-endpoint-project')
  assert.equal(panes[1]!.offerHome, true)
  assert.equal(panes[2]!.text, 'viewer.connecting')
  assert.equal(panes[2]!.retry, undefined)
})

test('a refusal the pool does not retry gets no retry status; elsewhere it still leads home', () => {
  assert.ok(!RETRIED_REFUSALS.has('wrong-instance'))
  const away = run([['refused', 'wrong-instance']], { elsewhere: true, home: false })[0]!
  assert.equal(away.text, 'refusal.wrong-instance')
  assert.equal(away.retry, undefined)
  assert.equal(away.offerHome, true)
  const home = run([['refused', 'wrong-instance']], { elsewhere: false, home: true })[0]!
  assert.equal(home.retry, undefined)
  assert.equal(home.hint, undefined)
  assert.equal(home.offerHome, false)
})

test('an unknown place (not started by the launcher) gets neither the way home nor the restart hint', () => {
  for (const pane of run(CYCLE, { elsewhere: false, home: false }).slice(1)) {
    assert.equal(pane.offerHome, false)
    assert.equal(pane.hint, undefined)
    assert.notEqual(pane.retry, undefined)
  }
})

test('the retry words exist in en and zh, carry the count and no code', () => {
  for (const dict of [en, zh]) {
    for (const key of ['viewer.retryWaiting', 'viewer.retryingNow'] as const) assert.match(dict[key], /\{n\}/, key)
    assert.ok(dict['viewer.retryHint'].length > 10)
    for (const key of ['viewer.retryWaiting', 'viewer.retryingNow', 'viewer.retryHint', 'refusal.auth-timeout'] as const) {
      assert.doesNotMatch(dict[key], /auth-timeout|auth-failed/, key)
    }
    // The refusal sentence does not also say it retries: the status line below it does.
    assert.doesNotMatch(dict['refusal.auth-timeout'], /Trying again|正在重试/)
  }
})
