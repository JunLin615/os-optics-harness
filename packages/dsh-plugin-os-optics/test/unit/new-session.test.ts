import { test } from 'node:test'
import assert from 'node:assert/strict'
import { startAfterNewSession, watchNewSession, watchPickedSession } from '../../src/client/new-session.ts'
import { INITIAL_START, type StartState } from '../../src/client/onboarding.ts'

const ready = { state: 'ready', provider: 'p', model: 'm', routable: ['p'] } as const
const none = { state: 'none', provider: undefined, model: undefined } as const

test('an explicit New session closes a Start view that covers the workbench, but not first-run onboarding', () => {
  const kept: StartState = { route: ready, open: true } // kept open after setup, or opened by the user
  assert.deepEqual(startAfterNewSession(kept), { route: ready, open: false })
  const firstRun: StartState = { route: none, open: undefined }
  assert.equal(startAfterNewSession(firstRun), firstRun)
  const closed: StartState = { route: ready, open: false }
  assert.equal(startAfterNewSession(closed), closed)
  assert.equal(startAfterNewSession(INITIAL_START), INITIAL_START)
  const chosenWithoutModel: StartState = { route: none, open: true } // the user opened it again: a New session moves on
  assert.equal(startAfterNewSession(chosenWithoutModel).open, false)
})

test('the watcher runs before the navigation\'s own startSession and is removed without a trace', () => {
  const seen: string[] = []
  class Navigation { startSession(id?: string) { seen.push(`start:${id ?? ''}`); return 'done' } }
  const nav = new Navigation()
  const undo = watchNewSession(nav, () => { seen.push('watch') })
  assert.equal(nav.startSession('w1'), 'done')
  assert.deepEqual(seen, ['watch', 'start:w1'])
  undo()
  assert.equal(Object.prototype.hasOwnProperty.call(nav, 'startSession'), false)
  nav.startSession('w2')
  assert.deepEqual(seen, ['watch', 'start:w1', 'start:w2'])
  const failing = watchNewSession(nav, () => { throw new Error('boom') })
  const error = console.error
  console.error = () => undefined
  try { assert.equal(nav.startSession('w3'), 'done') } finally { console.error = error; failing() }
  assert.equal(watchNewSession({}, () => undefined)(), undefined)
})

test('a picked conversation is told apart from a New session on the same service, and both undo cleanly', () => {
  const seen: string[] = []
  class Navigation {
    startSession(): void { seen.push('start') }
    openSession(id: string): void { seen.push(`open:${id}`) }
  }
  const nav = new Navigation()
  const undoNew = watchNewSession(nav, () => { seen.push('new') })
  const undoPicked = watchPickedSession(nav, () => { seen.push('picked') })
  nav.openSession('s1')
  nav.startSession()
  assert.deepEqual(seen, ['picked', 'open:s1', 'new', 'start'])
  undoNew()
  undoPicked()
  nav.openSession('s2')
  assert.deepEqual(seen.slice(4), ['open:s2'])
  assert.deepEqual(Object.keys(nav), [])
})
