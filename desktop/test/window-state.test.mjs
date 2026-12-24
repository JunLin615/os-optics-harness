/**
 * The main window reopens where it was (series patch 26, apps/desktop/src/oso-window-state.ts). The module runs from
 * the series itself with Node's type stripping, against a stand-in window; with the applied tree (OSO_DESKTOP_TREE)
 * its use in the main process is checked too.
 */
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import { appliedTree, seriesNewFile, temporaryDirectory, treeSkip } from './support.mjs'

const skip = process.features.typescript ? false : 'this Node runs no TypeScript (needs type stripping, Node 22.18+ or 23.6+)'
const MINIMUM = { width: 520, height: 600 }
const PRIMARY = { x: 0, y: 0, width: 1920, height: 1040 }
const LEFT = { x: -2560, y: 0, width: 2560, height: 1400 }

/** @returns the module the series creates, loaded from a temporary folder. */
async function windowState(t) {
  const directory = temporaryDirectory(t, 'oso-desktop-window-')
  writeFileSync(join(directory, 'oso-window-state.ts'), seriesNewFile('apps/desktop/src/oso-window-state.ts'))
  return import(pathToFileURL(join(directory, 'oso-window-state.ts')).href)
}

/** A window that moves and maximizes at once, as far as the module can tell. */
class StandInWindow extends EventEmitter {
  bounds = { x: 320, y: 110, width: 1280, height: 820 }
  maximized = false
  destroyed = false
  isDestroyed() { return this.destroyed }
  isMaximized() { return this.maximized }
  getNormalBounds() { return this.bounds }
  setBounds(bounds) { this.bounds = bounds; this.emit('resize') }
  maximize() { this.maximized = true; this.emit('maximize') }
}

test('the next start opens on the same display, at the same size, maximized again', { skip }, async (t) => {
  const { keepOsoWindowState, osoWindowPlacement, readOsoWindowState } = await windowState(t)
  const userData = temporaryDirectory(t, 'oso-desktop-userdata-')
  assert.equal(readOsoWindowState(userData), undefined, 'a first start has no state')
  const first = new StandInWindow()
  keepOsoWindowState(first, { userData, state: undefined, placement: undefined })
  assert.equal(first.maximized, false)
  first.emit('show')
  first.setBounds({ x: -2000, y: 100, width: 1500, height: 900 })
  first.maximize()
  first.emit('close')
  const state = readOsoWindowState(userData)
  assert.deepEqual(state, { x: -2000, y: 100, width: 1500, height: 900, maximized: true })
  assert.deepEqual(readdirSync(join(userData, 'desktop')), ['oso-window-state.json'], 'no temporary file stays')

  const placement = osoWindowPlacement(state, [PRIMARY, LEFT], MINIMUM)
  assert.deepEqual(placement, { x: -2000, y: 100, width: 1500, height: 900 })
  const second = new StandInWindow()
  keepOsoWindowState(second, { userData, state, placement })
  assert.deepEqual(second.bounds, placement)
  assert.equal(second.maximized, false, 'maximize() would show the hidden window')
  second.emit('show')
  assert.equal(second.maximized, true)
  second.maximized = false
  second.emit('close')
  assert.equal(readOsoWindowState(userData).maximized, false)
})

test('moves are kept without waiting for the window to close, and a destroyed window writes nothing', { skip }, async (t) => {
  const { keepOsoWindowState, readOsoWindowState } = await windowState(t)
  const userData = temporaryDirectory(t, 'oso-desktop-userdata-')
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const window = new StandInWindow()
  keepOsoWindowState(window, { userData, state: undefined, placement: undefined })
  window.emit('show')
  for (const x of [10, 20, 30]) window.setBounds({ x, y: 40, width: 1000, height: 700 })
  assert.equal(readOsoWindowState(userData), undefined, 'not at every step')
  t.mock.timers.tick(1000)
  assert.equal(readOsoWindowState(userData).x, 30)
  window.setBounds({ x: 99, y: 40, width: 1000, height: 700 })
  window.destroyed = true
  window.emit('closed')
  t.mock.timers.tick(1000)
  assert.equal(readOsoWindowState(userData).x, 30)
})

test('a window never opens where its title bar cannot be reached', { skip }, async (t) => {
  const { osoWindowPlacement } = await windowState(t)
  const at = (x, y, width = 1200, height = 800) => ({ x, y, width, height, maximized: false })
  assert.equal(osoWindowPlacement(at(-2000, 100), [PRIMARY], MINIMUM), undefined, 'its display is gone')
  assert.equal(osoWindowPlacement(at(1850, 100), [PRIMARY], MINIMUM), undefined, 'only a sliver is left')
  assert.equal(osoWindowPlacement(at(100, 1035), [PRIMARY], MINIMUM), undefined, 'below the display')
  assert.equal(osoWindowPlacement(at(100, 100), [], MINIMUM), undefined)
  assert.deepEqual(osoWindowPlacement(at(100, -8), [PRIMARY], MINIMUM), { x: 100, y: 0, width: 1200, height: 800 })
  assert.deepEqual(osoWindowPlacement(at(0, 0, 3000, 2000), [PRIMARY], MINIMUM), PRIMARY, 'a smaller display')
  assert.deepEqual(osoWindowPlacement(at(10, 10, 0, -5), [PRIMARY], MINIMUM), undefined)
})

test('a damaged file gives the default place', { skip }, async (t) => {
  const { readOsoWindowState, writeOsoWindowState } = await windowState(t)
  const warnings = t.mock.method(console, 'warn', () => {})
  const userData = temporaryDirectory(t, 'oso-desktop-userdata-')
  mkdirSync(join(userData, 'desktop'))
  for (const text of ['', '{', 'null', '[]', '{"x":1,"y":2,"width":3}', '{"x":1.5,"y":2,"width":900,"height":700,"maximized":false}']) {
    writeFileSync(join(userData, 'desktop', 'oso-window-state.json'), text)
    assert.equal(readOsoWindowState(userData), undefined, text)
  }
  assert.equal(warnings.mock.callCount(), 6)
  writeOsoWindowState(join(userData, 'desktop', 'oso-window-state.json'), { x: 0, y: 0, width: 900, height: 700, maximized: false })
  assert.equal(warnings.mock.callCount(), 7, 'a state that cannot be written only warns')
})

test('the main window is created from the kept state', { skip: treeSkip }, () => {
  const main = readFileSync(join(appliedTree, 'apps/desktop/src/main.ts'), 'utf8')
  assert.match(main, /const state = primary \? readOsoWindowState\(app\.getPath\('userData'\)\)/u)
  assert.match(main, /if \(primary\) keepOsoWindowState\(window, /u)
})
