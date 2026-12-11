import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  INITIAL_LAYOUT, clampDockWidth, clampFloat, parseUiLayout, persistedLayout, restoreLayout, withMode,
} from '../../src/client/layout.ts'

test('applyUiLayout accepts only the chat_mode enum (fixture)', () => {
  const fixture = JSON.parse(readFileSync(new URL('../fixtures/ui-layout/requests.json', import.meta.url), 'utf8')) as {
    requests: { request: unknown; expect: { applied: boolean; chat_mode?: string; reason?: string } }[]
  }
  assert.ok(fixture.requests.length >= 6)
  for (const { request, expect } of fixture.requests) {
    const r = parseUiLayout(request)
    assert.equal(r.ok, expect.applied, JSON.stringify(request))
    if (r.ok) assert.equal(r.chatMode, expect.chat_mode)
    else assert.equal(r.reason, expect.reason, JSON.stringify(request))
  }
})

test('oversized layout requests are refused', () => {
  assert.deepEqual(parseUiLayout({ chat_mode: 'docked', reason: 'x'.repeat(5000) }), { ok: false, reason: 'too-large' })
})

test('mode changes track the expanded mode and the source', () => {
  const floating = withMode(INITIAL_LAYOUT, 'floating', 'manual')
  assert.equal(floating.mode, 'floating')
  assert.equal(floating.expandedMode, 'floating')
  assert.equal(floating.source, 'manual')
  const minimized = withMode(floating, 'minimized', 'layout')
  assert.equal(minimized.expandedMode, 'floating')
  assert.equal(minimized.source, 'layout')
  assert.equal(minimized.revision, floating.revision + 1)
  assert.equal(withMode(minimized, 'minimized', 'manual'), minimized)
})

test('geometry stays inside the stage', () => {
  assert.equal(clampDockWidth(100, 1200), 300)
  assert.equal(clampDockWidth(5000, 1200), 954) // 1200 - 6 separator - 240 Viewer
  assert.deepEqual(clampFloat({ x: -50, y: 900, width: 2000, height: 100 }, { width: 1000, height: 800 }), { x: 0, y: 540, width: 1000, height: 260 })
})

test('restores persisted state defensively', () => {
  const saved = persistedLayout(withMode(INITIAL_LAYOUT, 'floating', 'manual'))
  assert.equal(restoreLayout(saved).mode, 'floating')
  assert.deepEqual(restoreLayout('{"mode":"fullscreen","dockWidth":"wide"}').mode, 'docked')
  assert.equal(restoreLayout('not json'), INITIAL_LAYOUT)
  assert.equal(restoreLayout(null), INITIAL_LAYOUT)
})
