import { test } from 'node:test'
import assert from 'node:assert/strict'
import { REFUSAL_TEXT, VIEWER_RESTART_GRACE_MS, en, refusalTextKey, viewerOverlayKey, viewerRestarting, zh } from '../../src/client/locales.ts'

test('en and zh carry the same keys, none of them empty', () => {
  assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort())
  for (const [key, text] of [...Object.entries(en), ...Object.entries(zh)]) assert.ok(text.trim() !== '', key)
})

test('every refusal code maps to a plain sentence in en and zh, not to the raw code', () => {
  const codes = Object.keys(REFUSAL_TEXT)
  assert.equal(codes.length, 25)
  for (const code of codes) {
    const key = refusalTextKey(code)
    assert.equal(key, `refusal.${code}`)
    for (const dict of [en, zh]) {
      const sentence = dict[key]
      assert.ok(sentence.length > 10, `${code}: ${sentence}`)
      assert.ok(!new RegExp(`\\b${code}\\b`).test(sentence), `${code} is shown separately, not in the sentence`)
    }
  }
  assert.equal(en[refusalTextKey('unsupported-host')], 'The Viewer must use the address 127.0.0.1; localhost and [::1] are not embedded.')
  assert.equal(zh[refusalTextKey('auth-failed')], '查看器无法证明它就是此工作区启动的查看器。')
})

test('an unknown or missing refusal code falls back to the generic sentence', () => {
  assert.equal(refusalTextKey('something-new'), 'viewer.refused')
  assert.equal(refusalTextKey(undefined), 'viewer.refused')
  assert.equal(refusalTextKey('toString'), 'viewer.refused', 'inherited object members are not codes')
})

test('the pane says "restarting" only for the OS Optics workspace\'s Viewer, and only for a while; never for a project', () => {
  const soon = VIEWER_RESTART_GRACE_MS / 10
  for (const state of ['no-endpoint', 'disconnected'] as const) {
    // The OS Optics workspace's Viewer, shown earlier in this page, gone a moment ago: the launcher restarts it.
    assert.equal(viewerRestarting(state, true, true, soon), true)
    assert.equal(viewerOverlayKey(state, viewerRestarting(state, true, true, soon), false), 'viewer.restarting')
    // Not back after the grace (the launcher's Viewer start timeout and a margin): no more promise.
    const late = viewerRestarting(state, true, true, VIEWER_RESTART_GRACE_MS + 1)
    assert.equal(late, false)
    assert.notEqual(viewerOverlayKey(state, late, false), 'viewer.restarting')
    // A project's Viewer that stops is restarted by nobody: the project's own sentence, at once and later.
    for (const lostFor of [soon, VIEWER_RESTART_GRACE_MS + 1]) {
      const r = viewerRestarting(state, true, false, lostFor)
      assert.equal(r, false)
      assert.equal(viewerOverlayKey(state, r, true), 'viewer.no-endpoint-project')
    }
    // Never connected in this page: nothing to restart.
    assert.equal(viewerRestarting(state, false, true, soon), false)
    assert.equal(viewerRestarting(state, true, true, undefined), false)
  }
  for (const state of ['connecting', 'refused', 'no-session', 'connected'] as const) assert.equal(viewerRestarting(state, true, true, soon), false)
  // Only the restarting sentence promises a restart (none of the others the pane can fall back to does).
  const fallbacks = ['viewer.no-endpoint', 'viewer.no-endpoint-project', 'viewer.disconnected'] as const
  for (const key of fallbacks) {
    assert.ok(!en[key].toLowerCase().includes('restart'), `${key} en`)
    assert.ok(!zh[key].includes('重新启动'), `${key} zh`)
  }
})
