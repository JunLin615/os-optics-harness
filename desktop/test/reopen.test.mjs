/**
 * Starting the app again while it still quits opens it again (patch 32, apps/desktop/src/oso-reopen.ts), run from the
 * series; with the applied tree the main-process wiring is checked.
 */
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import { appliedTree, seriesNewFile, temporaryDirectory, treeSkip } from './support.mjs'

const skip = process.features.typescript ? false : 'this Node runs no TypeScript (needs type stripping, Node 22.18+ or 23.6+)'

async function reopenOf(t, ending = () => false) {
  const directory = temporaryDirectory(t, 'oso-desktop-reopen-')
  writeFileSync(join(directory, 'oso-reopen.ts'), seriesNewFile('apps/desktop/src/oso-reopen.ts'))
  const { createOsoReopen } = await import(pathToFileURL(join(directory, 'oso-reopen.ts')).href)
  const calls = []
  const pending = []
  const app = createOsoReopen({
    onQuit: start => pending.push(start),
    relaunch: notice => calls.push(notice ?? 'relaunch'),
    isSessionEnding: ending,
  })
  return { calls, app, quit: () => { for (const start of pending.splice(0)) start() } }
}

test('launches during the quit open the app once more, however many there are', { skip }, async (t) => {
  const { calls, app, quit } = await reopenOf(t)
  app.reopen()
  app.reopen()
  quit()
  assert.deepEqual(calls, ['relaunch'])
})

test('a restart already under way (an import, the recovery dialog) is not doubled', { skip }, async (t) => {
  const { calls, app, quit } = await reopenOf(t)
  app.relaunch()
  app.reopen()
  app.relaunch()
  quit()
  assert.deepEqual(calls, ['relaunch'])
})

test('a credentials reset reaches the single restart even when a second launch came first', { skip }, async (t) => {
  for (const first of [true, false]) {
    const { calls, app, quit } = await reopenOf(t)
    if (first) app.reopen()
    app.relaunch('credentials-reset')
    app.reopen()
    app.relaunch()
    assert.deepEqual(calls, [])
    quit()
    assert.deepEqual(calls, ['credentials-reset'])
  }
})

test('nothing starts again when the session ends', { skip }, async (t) => {
  let ending = true
  const { calls, app, quit } = await reopenOf(t, () => ending)
  app.reopen()
  quit()
  assert.deepEqual(calls, [])
  ending = false
  app.reopen()
  quit()
  assert.deepEqual(calls, ['relaunch'], 'a log-off that was cancelled')
})

test('a second launch reaches a quitting app, during the start and after it', { skip: treeSkip }, () => {
  const main = readFileSync(join(appliedTree, 'apps', 'desktop', 'src', 'main.ts'), 'utf8')
  assert.match(main, /if \(startupQuitRequested\) osoReopen\.reopen\(\)\n {4}else startupFeedback\?\.focus\(\)/u)
  assert.match(main, /focusPrimaryWindow = \(secondLaunch = false\) => \{\n[^\n]*\n {4}if \(quitting\) \{ osoReopen\.reopen\(\); return \}/u)
  // The development-only restart command aside, every restart goes through the one that schedules a single instance,
  // with upstream's arguments (relaunchArguments: a credentials-reset notice only for the restart that reset them).
  assert.equal(main.match(/app\.relaunch\(\{ \.\.\.osoRelaunchOptions\(/gu)?.length, 1)
  assert.match(main, /onQuit: \(start\) => \{ app\.once\('quit', start\) \}/u)
  assert.match(main, /const args = relaunchArguments\(process\.argv, notice\)/u)
  assert.match(main, /restart: \(notice\) => \{ osoReopen\.relaunch\(notice\); quitWithoutConfirmation\(\) \}/u)
})
