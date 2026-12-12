import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  INITIAL_LAYOUT, clampDockWidth, clampFloat, floatMaxWidth, parseUiLayout, persistedLayout, resetLayout, resizeFloatByKey, restoreLayout, withMode,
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

test('the corner handle reports the maximum width clampFloat uses', () => {
  const stage = { width: 999.6, height: 700 }
  const max = floatMaxWidth(stage)
  assert.equal(max, 1000)
  assert.equal(clampFloat({ x: 0, y: 0, width: 5000, height: 300 }, stage).width, max)
  assert.equal(floatMaxWidth(undefined), undefined)
  assert.equal(floatMaxWidth({ width: 0, height: 700 }), undefined, 'clampFloat does not clamp before layout')
})

test('restores persisted state defensively', () => {
  const saved = persistedLayout(withMode(INITIAL_LAYOUT, 'floating', 'manual'))
  assert.equal(restoreLayout(saved).mode, 'floating')
  assert.deepEqual(restoreLayout('{"mode":"fullscreen","dockWidth":"wide"}').mode, 'docked')
  assert.equal(restoreLayout('not json'), INITIAL_LAYOUT)
  assert.equal(restoreLayout(null), INITIAL_LAYOUT)
})

test('reset layout returns to the default docked column and geometry as a manual change', () => {
  const moved = { ...withMode(INITIAL_LAYOUT, 'floating', 'layout'), dockWidth: 700, float: { x: 300, y: 200, width: 500, height: 400 } }
  const minimized = withMode(moved, 'minimized', 'manual')
  const reset = resetLayout(minimized)
  assert.equal(reset.mode, 'docked')
  assert.equal(reset.expandedMode, 'docked')
  assert.equal(reset.dockWidth, INITIAL_LAYOUT.dockWidth)
  assert.deepEqual(reset.float, INITIAL_LAYOUT.float)
  assert.equal(reset.source, 'manual')
  assert.equal(reset.revision, minimized.revision + 1)
  assert.equal(restoreLayout(persistedLayout(reset)).mode, 'docked', 'the reset presentation is what persists')
  assert.equal(resetLayout(reset), reset, 'already default: nothing changes')
  assert.equal(resetLayout(INITIAL_LAYOUT), INITIAL_LAYOUT)
})

test('the floating card resizes from the keyboard within the stage', () => {
  const rect = { x: 24, y: 24, width: 420, height: 560 }
  const stage = { width: 1000, height: 800 }
  assert.deepEqual(resizeFloatByKey(rect, 'ArrowRight', false, stage), { ...rect, width: 436 })
  assert.deepEqual(resizeFloatByKey(rect, 'ArrowLeft', true, stage), { ...rect, width: 356 })
  assert.deepEqual(resizeFloatByKey(rect, 'ArrowDown', false, stage), { ...rect, height: 576 })
  assert.deepEqual(resizeFloatByKey(rect, 'ArrowUp', true, stage), { ...rect, height: 496 })
  assert.deepEqual(resizeFloatByKey({ ...rect, width: 300 }, 'ArrowLeft', false, stage), { ...rect, width: 300 }, 'not below the minimum')
  assert.deepEqual(resizeFloatByKey({ ...rect, height: 790 }, 'ArrowDown', true, stage), { ...rect, y: 0, height: 800 }, 'not beyond the stage')
  assert.equal(resizeFloatByKey(rect, 'Enter', false, stage), undefined)
  assert.equal(resizeFloatByKey(rect, 'toString', false, stage), undefined)
})
