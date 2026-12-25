import { test } from 'node:test'
import assert from 'node:assert/strict'
import { FOLLOWED_KEY, followNamedStart, namedDestination } from '../../src/client/named-start.ts'
import { cell } from '../../src/client/observable.ts'

const row = (updatedAt: number, more: object = {}) => ({ blank: false, updatedAt, ...more })
const byId = {
  a1: row(90), b1: row(10), b2: row(50), b3: row(99), bNew: row(100, { blank: true }), bSide: row(98, { origin: 'side', parentId: 'b1' }),
  bHelper: row(97, { origin: 'subagent', parentId: 'b1' }), cNew: row(5, { blank: true }),
}
const lists = {
  workspaces: {
    phase: 'ready',
    items: [
      { workspaceId: 'A', sessionIds: ['a1'] },
      { workspaceId: 'B', sessionIds: ['b1', 'b2', 'b3', 'bNew', 'bSide', 'gone'] },
      { workspaceId: 'C', sessionIds: ['cNew'] },
    ],
    archivedSessionIds: ['b3'],
  },
  sessions: { phase: 'ready', byId },
}

test('a named workspace opens its most recent conversation, or a new one, and keeps a restored one of its own', () => {
  assert.deepEqual(namedDestination('B', 'a1', lists), { sessionId: 'b2' }) // not archived, blank or a helper's
  assert.deepEqual(namedDestination('B', undefined, lists), { sessionId: 'b2' })
  assert.equal(namedDestination('B', 'b1', lists), undefined)
  assert.equal(namedDestination('B', 'bNew', lists), undefined) // a new conversation, perhaps with a draft
  assert.equal(namedDestination('B', 'bHelper', lists), undefined)
  assert.deepEqual(namedDestination('B', 'b3', lists), { sessionId: 'b2' }) // the runtime does not show an archived one
  assert.equal(namedDestination('C', 'a1', lists), 'new')
  assert.equal(namedDestination('removed', 'a1', lists), undefined)
})

/** A page of one browser (`store` is its storage) at an address. */
function open(store: Map<string, string>, hash: string, ready = true) {
  const seen: string[] = []
  const sessions = cell({ ...lists.sessions, phase: ready ? 'ready' : 'pending' })
  let address = hash
  const stop = followNamedStart({
    hash: () => address,
    clearHash: () => { address = '' },
    storage: { getItem: key => store.get(key) ?? null, setItem: (key, value) => { store.set(key, value) } },
    workspaces: cell(lists.workspaces),
    sessions,
    openSession: (id) => { seen.push(id) },
    openWorkspace: (id) => { seen.push(`new in ${id}`) },
  })
  return { seen, stop, sessions, address: () => address }
}
const settled = (): Promise<void> => new Promise((done) => { setImmediate(done) })
/** What a page did, once it is done. */
async function follow(store: Map<string, string>, hash: string): Promise<[string[], string]> {
  const page = open(store, hash)
  await settled()
  return [page.seen, page.address()]
}

test('a mark is followed once, when the lists are there, and leaves the address', async () => {
  const mark = '#os-optics-open=B.0123456789abcdef'
  const store = new Map([['dsh.sessions.current', JSON.stringify({ sessionId: 'a1' })]])
  const page = open(store, mark, false)
  await settled()
  assert.deepEqual([page.seen, page.address()], [[], mark])
  page.sessions.set(lists.sessions)
  page.sessions.set({ ...lists.sessions })
  assert.deepEqual(page.seen, []) // the runtime's restoration notifies the lists before it is done: never within it
  await settled()
  assert.deepEqual([page.seen, page.address()], [['b2'], ''])
  // The same link from the browser's history does not jump; the next start does.
  assert.deepEqual(await follow(store, mark), [[], ''])
  assert.deepEqual(await follow(store, '#os-optics-open=C.fedcba9876543210'), [['new in C'], ''])
  assert.deepEqual(JSON.parse(store.get(FOLLOWED_KEY)!), ['C.fedcba9876543210', 'B.0123456789abcdef'])
  const gone = open(new Map(), mark)
  gone.stop()
  await settled()
  assert.deepEqual([gone.seen, gone.address()], [[], mark])
})

test('an address without a mark, or with another fragment, is left alone', async () => {
  for (const hash of ['', '#', '#section', '#os-optics-open=', '#os-optics-open=B', '#os-optics-open=B/../x.0123456789abcdef']) {
    assert.deepEqual(await follow(new Map(), hash), [[], hash])
  }
})

test('unreadable or missing storage still opens the named workspace', async () => {
  const broken = new Map([['dsh.sessions.current', '{'], [FOLLOWED_KEY, '7']])
  assert.deepEqual(await follow(broken, '#os-optics-open=B.0123456789abcdef'), [['b2'], ''])
  const seen: string[] = []
  followNamedStart({
    hash: () => '#os-optics-open=B.0123456789abcdef', clearHash: () => undefined, storage: undefined,
    workspaces: cell(lists.workspaces), sessions: cell(lists.sessions), openSession: (id) => { seen.push(id) }, openWorkspace: () => undefined,
  })
  await settled()
  assert.deepEqual(seen, ['b2'])
})
