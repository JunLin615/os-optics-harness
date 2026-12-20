/**
 * Work details compact by default (series patch 23, packages/client/ui-chat apply.ts) and a held turn that reads
 * Stopped (series patch 24, packages/client/ui-chat TurnProcessNodeView.tsx).
 *
 * Patch 23 changes only the desktop client's fallback for a user who never chose a work-details mode: Compact instead
 * of upstream's Standard. A saved choice still wins (the policy reads `saved ?? fallback`), nothing is written for the
 * user, and no composition layer sets the mode (a layer would sit above the user's and lock the Settings row).
 * Patch 24 labels a turn the runtime closed as `blocked` (its step held back by a stopped design or an archived
 * conversation) like a stop, without the "Completed in 1s" duration (Harness #38).
 *
 * The patches are read from the series; with the applied tree (OSO_DESKTOP_TREE) the patched sources are checked too.
 */
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { readDesktopFile, readSeries } from '../scripts/lib/apply.mjs'
import { desktopDirectory, harnessRoot, patchesDirectory } from '../scripts/lib/paths.mjs'
import { appliedTree, treeSkip } from './support.mjs'

const APPLY = 'packages/client/ui-chat/src/client/apply.ts'
const APPLY_TEST = 'packages/client/ui-chat/tests/chat-apply.client.spec.tsx'
const TURN = 'packages/client/ui-chat/src/client/chat/TurnProcessNodeView.tsx'

/** @returns the series patch whose subject starts with `subject`: its name and per-file added/removed lines. */
function patchNamed(subject) {
  const name = readSeries(desktopDirectory()).find(n => readDesktopFile(join(patchesDirectory(), n)).toString('utf8').includes(`] ${subject}`))
  assert.ok(name, `a series patch "${subject}"`)
  const text = readDesktopFile(join(patchesDirectory(), name)).toString('utf8')
  const files = {}
  for (const section of text.split(/^(?=diff --git )/m).slice(1)) {
    const path = /^diff --git a\/(\S+) b\//.exec(section)[1]
    const lines = section.split('\n')
    files[path] = {
      added: lines.filter(l => l.startsWith('+') && !l.startsWith('+++')).map(l => l.slice(1)),
      removed: lines.filter(l => l.startsWith('-') && !l.startsWith('---')).map(l => l.slice(1)),
    }
  }
  return { name, files }
}

test('patch 23 changes only the desktop fallback of the work-details mode, to Compact', () => {
  const { name, files } = patchNamed('Transcript compact by default on the desktop')
  assert.deepEqual(Object.keys(files).sort(), [APPLY, APPLY_TEST].sort(), `${name} touches the fallback and its upstream test only`)
  const removed = files[APPLY].removed.filter(l => l.trim() !== '')
  const added = files[APPLY].added.filter(l => !l.trim().startsWith('//'))
  assert.equal(removed.length, 1)
  assert.equal(added.length, 1)
  assert.match(removed[0], /new TranscriptViewPolicy\(chatSettings, 'dshDesktop' in globalThis \? 'standard' : DEFAULT_TRANSCRIPT_VIEW_MODE\)/)
  // The same line with the desktop fallback only: the saved choice and the browser's default stay upstream's.
  assert.equal(added[0], removed[0].replace("? 'standard' :", "? 'compact' :"))
  assert.deepEqual(files[APPLY_TEST].added.map(l => l.trim()), ["{ desktop: true, initial: 'compact', choice: 'detailed' },"])
})

test('no composition layer sets the work-details mode (a layer would lock the user\'s choice)', () => {
  const root = harnessRoot()
  const layers = [
    ...readdirSync(join(root, 'dsh', 'composition')).filter(f => f.endsWith('.yml')).map(f => join(root, 'dsh', 'composition', f)),
    join(root, 'packages', 'dsh-plugin-os-optics', 'cordis.patch.yml'),
  ]
  for (const layer of layers) {
    const text = readFileSync(layer, 'utf8')
    assert.doesNotMatch(text, /transcriptView|foldedReplies|collapseTiming/, layer)
  }
})

test('patch 24 labels a blocked turn like a stop, without a duration, and changes nothing else', () => {
  const { name, files } = patchNamed('A held turn reads Stopped')
  assert.deepEqual(Object.keys(files), [TURN], `${name} touches the turn header only`)
  const code = l => l.trim() !== '' && !l.trim().startsWith('//')
  assert.deepEqual(files[TURN].removed.filter(code).map(l => l.trim()), ["const stopped = reason === 'aborted' || reason === 'interrupted'"])
  assert.deepEqual(files[TURN].added.filter(code).map(l => l.trim()), ["const stopped = reason === 'aborted' || reason === 'interrupted' || reason === 'blocked'"])
})

test('the applied tree: Compact is the desktop fallback, a saved choice is read first, and a blocked turn has no duration', { skip: treeSkip }, () => {
  const apply = readFileSync(join(appliedTree, APPLY), 'utf8')
  assert.match(apply, /new TranscriptViewPolicy\(chatSettings, 'dshDesktop' in globalThis \? 'compact' : DEFAULT_TRANSCRIPT_VIEW_MODE\)/)
  const policy = readFileSync(join(appliedTree, 'packages/client/ui-chat/src/client/transcript-view.ts'), 'utf8')
  // The fallback applies only without a saved mode (upstream's adopt: saved ?? default).
  assert.match(policy, /\?\? this\.defaultMode/)
  const turn = readFileSync(join(appliedTree, TURN), 'utf8')
  assert.match(turn, /const stopped = reason === 'aborted' \|\| reason === 'interrupted' \|\| reason === 'blocked'/)
  assert.match(turn, /stopped \|\| reason === 'error' \? undefined/)
})
