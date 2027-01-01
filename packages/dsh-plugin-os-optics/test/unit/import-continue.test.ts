import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  continueImport, latestCompletedBoundary, needsContinuation, needsTidy, tidyAfterUndo, type ContinueRuntime, type EventFace,
  type ObservationFace,
} from '../../src/import-continue.ts'
import { readImport } from '../../src/import-files.ts'
import { readJournal, statusView, writeJournal } from '../../src/import-files.ts'
import { DesignBindings } from '../../src/design-binding.ts'
import { Continuer } from '../../src/import-routes.ts'
import { environments, workspace } from '../support/workspaces.ts'

const ev = (seq: number, type: string, surfaceOp?: string, data?: unknown): EventFace => ({ seq, type, ...(surfaceOp === undefined ? {} : { surfaceOp }), ...(data === undefined ? {} : { data }) })

test('the fork boundary is the latest completed turn plus the standalone events after it', () => {
  assert.equal(latestCompletedBoundary([ev(0, 'session/start'), ev(1, 'turn/start')]), undefined)
  const log = [ev(0, 'session/start'), ev(1, 'turn/start'), ev(2, 'turn/end'), ev(3, 'settings/model'), ev(4, 'turn/start'), ev(5, 'assistant/delta')]
  assert.equal(latestCompletedBoundary(log), 3, 'an unfinished last turn is left out; the standalone event after the turn is kept')
  assert.equal(latestCompletedBoundary([...log.slice(0, 4), ev(4, 'user/message', 'append')]), 3)
  assert.equal(latestCompletedBoundary([...log.slice(0, 3), ev(3, 'agent/inbox/spliced')]), 2)
})

interface Stored { header: { id: string; cwd: string; origin?: string; parentSession?: string; agentPreset?: string }; events: EventFace[]; bytes: string }

/**
 * A fake runtime: an in-memory session store with the faces continuation uses, and a log of what it did. The working
 * directory follows the runtime's projection rule (header cwd, moved by each `workspace-root/change`). `controller`:
 * the session controller the continuation resolves when it uses it (`undefined`: not available).
 */
function fakeRuntime(opts: { failFork?: Set<string>; failArchive?: boolean; controller?: 'ready' | 'absent' } = {}) {
  const sessions = new Map<string, Stored>()
  const log: string[] = []
  const archived: string[] = []
  const workspaces = new Map<string, { id: string; path: string; sessionIds: string[] }>()
  const agentDirs = new Map<string, string>()
  const projectedDir = (st: Stored): string => {
    const moved = st.events.findLast(e => e.type === 'workspace-root/change')
    return (moved?.data as { cwd?: string } | undefined)?.cwd ?? st.header.cwd
  }
  const workspaceFace = (w: { id: string; path: string; sessionIds: string[] }) => ({
    ...workspace(w.id, w.path), get sessionIds() { return w.sessionIds },
    attachSession: async (sessionId: string) => {
      const s = sessions.get(sessionId)
      // The cwd rule of the runtime before 0.4.0 (which accepts any existing session): the continuation still sets
      // each child's directory to the workspace before it attaches it, so the stricter rule is kept here.
      if (s === undefined || realpathSync(s.header.cwd) !== realpathSync(w.path)) throw Object.assign(new Error('cwd mismatch'), { code: 'CWD_MISMATCH' })
      log.push(`attach ${sessionId}`)
      if (!w.sessionIds.includes(sessionId)) w.sessionIds.push(sessionId)
    },
  })
  const rt: ContinueRuntime = {
    sessionQuery: {
      observeSession: async (id) => {
        const s = sessions.get(id)
        if (s === undefined) throw Object.assign(new Error(`no ${id}`), { code: 'SESSION_NOT_FOUND' })
        const obs: ObservationFace = {
          header: s.header,
          cursor: s.events.length - 1,
          projections: { values: { agentPreset: s.header.agentPreset ?? null, workingDirectory: projectedDir(s) } },
          data: {
            readEvents: async (from, to) => s.events.slice(from, to),
            fork: async (childId, { at, meta }) => {
              if (opts.failFork?.has(id)) throw Object.assign(new Error('disk full'), { code: 'ENOSPC' })
              log.push(`fork ${id} -> ${childId} at ${at}`)
              const child: Stored = { header: { id: childId, ...(meta as { cwd: string }) }, events: s.events.slice(0, at + 1), bytes: '' }
              sessions.set(childId, child)
              return { childId }
            },
          },
          [Symbol.dispose]: () => undefined,
        }
        return obs
      },
      listSessions: async () => [...sessions.values()].map(st => ({ header: st.header })),
    },
    agents: {
      createFromData: async (data) => {
        const id = (data as { childId: string }).childId
        log.push(`create ${id}`)
        return { agent: { session: id }, dispose: async () => { log.push(`dispose ${id}`) } }
      },
    },
    workspaceRegistry: {
      environments,
      get archivedSessionIds() { return archived },
      resolveByPath: async (path) => { const w = workspaces.get(realpathSync(path)); return w === undefined ? undefined : workspaceFace(w) },
      create: async (path) => {
        const w = { id: `ws-${workspaces.size + 1}`, path, sessionIds: [] }
        workspaces.set(realpathSync(path), w)
        log.push(`workspace ${path}`)
        return workspaceFace(w)
      },
      archiveSession: async (id) => {
        if (opts.failArchive === true) throw new Error('archive refused')
        log.push(`archive ${id}`)
        archived.push(id)
      },
      get: (id) => { const w = [...workspaces.values()].find(x => x.id === id); return w === undefined ? undefined : workspaceFace(w) },
      delete: async (id) => {
        const key = [...workspaces].find(([, w]) => w.id === id)?.[0]
        if (key === undefined) return false
        log.push(`delete ${id}`)
        workspaces.delete(key)
        return true
      },
    },
    workingDirectory: {
      set: async (agent, path) => {
        const id = String(agent.session)
        log.push(`cwd ${id}`)
        agentDirs.set(id, path)
        const st = sessions.get(id)
        if (st !== undefined && projectedDir(st) !== path) st.events = [...st.events, ev(st.events.length, 'workspace-root/change', undefined, { cwd: path })]
        return path
      },
    },
    sessionController: async () => opts.controller === 'absent' ? undefined : {
      resolveAgent: async (id: string) => { log.push(`resolve ${id}`); return { agent: { session: id } } },
    },
    agentDefaultModel: () => ({ currentSelection: () => ({ provider: 'lan', model: 'm1' }) }),
  }
  const addOriginal = (id: string, cwd: string, events: EventFace[], extra: Partial<Stored['header']> = {}) => {
    const s: Stored = { header: { id, cwd, ...extra }, events, bytes: JSON.stringify(events) }
    sessions.set(id, s)
  }
  return { rt, sessions, log, archived, workspaces, agentDirs, addOriginal }
}

function setup(t: { after(fn: () => void): void }, sessionIds: string[], carry = true) {
  const root = mkdtempSync(join(tmpdir(), 'oso-continue-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const data = join(root, 'data')
  const ws = join(root, 'workspace')
  const older = join(root, 'older', 'workspace')
  mkdirSync(ws, { recursive: true })
  mkdirSync(older, { recursive: true })
  const dir = join(data, 'oso', 'i', '1')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'status.json'), JSON.stringify({ action: 'import', state: 'done', import_id: '1', error: null }))
  writeFileSync(join(dir, 'report.json'), JSON.stringify({ carry_conversations: carry, workspace_list: { workspace: ws }, sessions: sessionIds.map(id => ({ id })) }))
  return { root, data, ws: realpathSync(ws), older, dir }
}

const turn = [ev(0, 'session/start'), ev(1, 'turn/start'), ev(2, 'user/message', 'append'), ev(3, 'turn/end'), ev(4, 'turn/start')]

test('each older conversation is forked into the imported workspace as an ordinary child; the original is archived only after', async (t) => {
  const f = fakeRuntime()
  const s = setup(t, ['session-a1', 'session-b2'])
  f.addOriginal('session-a1', s.older, turn, { agentPreset: 'optics' })
  f.addOriginal('session-b2', s.older, [ev(0, 'session/start')])
  const before = f.sessions.get('session-a1')!.bytes
  assert.equal(needsContinuation(s.data), true)
  const result = await continueImport(f.rt, s.data)
  const outcome = result.outcomes['session-a1']
  assert.equal(outcome?.state, 'continued')
  const child = outcome?.state === 'continued' ? outcome.child : ''
  const header = f.sessions.get(child)!.header
  assert.equal(header.cwd, s.ws, 'the child names the imported workspace')
  assert.equal(header.parentSession, 'session-a1')
  assert.equal(header.origin, undefined, 'no side origin: an ordinary listed conversation')
  assert.equal(header.agentPreset, 'optics')
  assert.equal(f.sessions.get(child)!.events.length, 4, 'forked at the latest completed turn')
  assert.equal(f.agentDirs.get(child), s.ws, 'its working directory is the imported workspace')
  assert.deepEqual(f.workspaces.get(s.ws)?.sessionIds, [child])
  assert.equal(f.sessions.get('session-a1')!.bytes, before, 'the original is unchanged')
  // Order: the original is archived only after the fork exists, is attached and recorded.
  const at = (entry: string) => f.log.findIndex(l => l.startsWith(entry))
  assert.ok(at('fork session-a1') < at(`attach ${child}`) && at(`attach ${child}`) < at('archive session-a1'))
  assert.ok(at(`dispose ${child}`) >= 0, 'the creating handle is released')
  // An original without a completed turn has nothing to carry and stays visible.
  assert.deepEqual(result.outcomes['session-b2'], { state: 'empty' })
  assert.deepEqual(f.archived, ['session-a1'])
  assert.deepEqual(JSON.parse(readFileSync(join(s.dir, 'continued.json'), 'utf8')), { 'session-a1': child })
  assert.equal(needsContinuation(s.data), false)
  // Idempotent: running again forks nothing new and keeps the mapping.
  const forks = f.log.filter(l => l.startsWith('fork')).length
  const again = await continueImport(f.rt, s.data, undefined, undefined, true)
  assert.deepEqual(again.outcomes['session-a1'], { state: 'continued', child, archived: true })
  assert.equal(f.log.filter(l => l.startsWith('fork')).length, forks)
  assert.deepEqual(JSON.parse(readFileSync(join(s.dir, 'continued.json'), 'utf8')), { 'session-a1': child })
  const view = statusView({ dataDir: s.data, shell: 'portable' }, true)
  assert.deepEqual(view.latest?.continuation['session-a1'], { state: 'continued', child, archived: true })
})

test('a crash after the fork resumes with the same child instead of forking twice', async (t) => {
  const f = fakeRuntime()
  const s = setup(t, ['session-a1'])
  f.addOriginal('session-a1', s.older, turn)
  // The child planned before a crash exists already (the fork was stored, nothing after it): its inherited history
  // still moves its working directory to the older folder.
  const inherited = [...turn.slice(0, 3), ev(3, 'workspace-root/change', undefined, { cwd: s.older }), ev(4, 'turn/end')]
  f.sessions.set('session-planned1', { header: { id: 'session-planned1', cwd: s.ws, parentSession: 'session-a1' }, events: inherited, bytes: '' })
  writeJournal(s.dir, { planned: { 'session-a1': 'session-planned1' }, failed: {}, archived: [], empty: [] })
  const result = await continueImport(f.rt, s.data)
  assert.deepEqual(result.outcomes['session-a1'], { state: 'continued', child: 'session-planned1', archived: true })
  assert.equal(f.log.filter(l => l.startsWith('fork')).length, 0)
  assert.ok(f.log.includes('resolve session-planned1') && f.log.includes('cwd session-planned1'), 'its directory is repaired through the controller')
  assert.deepEqual(readJournal(s.dir).planned, {})
})

test('a failed fork is recorded, archives nothing, is not retried by itself, and is retried by "Continue here"', async (t) => {
  const failFork = new Set(['session-a1'])
  const f = fakeRuntime({ failFork })
  const s = setup(t, ['session-a1'])
  f.addOriginal('session-a1', s.older, turn)
  const first = await continueImport(f.rt, s.data)
  assert.deepEqual(first.outcomes['session-a1'], { state: 'failed', code: 'ENOSPC' })
  assert.deepEqual(f.archived, [])
  assert.equal(needsContinuation(s.data), false, 'no automatic retry loop')
  const auto = await continueImport(f.rt, s.data)
  assert.deepEqual(auto.outcomes['session-a1'], { state: 'failed', code: 'ENOSPC' })
  failFork.clear()
  const here = await continueImport(f.rt, s.data, '1', 'session-a1', true)
  assert.equal(here.outcomes['session-a1']?.state, 'continued')
  assert.deepEqual(f.archived, ['session-a1'])
})

test('an archive that fails leaves the continued child in place and is retried later', async (t) => {
  const f = fakeRuntime({ failArchive: true })
  const s = setup(t, ['session-a1'])
  f.addOriginal('session-a1', s.older, turn)
  const first = await continueImport(f.rt, s.data)
  assert.equal(first.outcomes['session-a1']?.state, 'continued')
  assert.equal(first.outcomes['session-a1']?.state === 'continued' && first.outcomes['session-a1'].archived, false)
  assert.equal(needsContinuation(s.data), true, 'the archive is still due')
})

test('nothing is continued without a carried, finished import unless the user asks; unknown sessions are refused', async (t) => {
  const f = fakeRuntime()
  const s = setup(t, ['session-a1'], false)
  f.addOriginal('session-a1', s.older, turn)
  assert.equal(needsContinuation(s.data), false)
  assert.equal((await continueImport(f.rt, s.data)).reason, 'not-carried')
  assert.equal((await continueImport(f.rt, s.data, '1', 'session-zz9', true)).reason, 'unknown-session')
  assert.equal((await continueImport(f.rt, s.data, '1', 'session-a1', true)).outcomes['session-a1']?.state, 'continued')
  assert.equal((await continueImport(f.rt, join(s.root, 'nowhere'))).reason, 'no-import')
})

test('a side or subagent conversation is not continued as an ordinary one', async (t) => {
  const f = fakeRuntime()
  const s = setup(t, ['session-a1'])
  f.addOriginal('session-a1', s.older, turn, { origin: 'side' })
  assert.deepEqual((await continueImport(f.rt, s.data)).outcomes['session-a1'], { state: 'failed', code: 'NOT_ORDINARY' })
  assert.deepEqual(f.archived, [])
  // It belongs to the conversation that started it, so the result has no row for it.
  const view = statusView({ dataDir: s.data, shell: 'portable' }, true)
  assert.deepEqual([view.latest?.report?.sessions, view.latest?.continuation], [[], {}])
})

/** A second older folder's conversation (`session-e1`), which the import copied but no workspace lists. */
function withElsewhere(t: { after(fn: () => void): void }, f: ReturnType<typeof fakeRuntime>, carry = true) {
  const s = setup(t, ['session-a1'], carry)
  const other = join(s.root, 'other project')
  mkdirSync(other)
  const report = JSON.parse(readFileSync(join(s.dir, 'report.json'), 'utf8'))
  writeFileSync(join(s.dir, 'report.json'), JSON.stringify({ ...report, sessions_elsewhere: [
    { id: 'session-e1', cwd: other, listed: false }, { id: 'session-e2', cwd: other, listed: false }, { id: 'session-e3', cwd: other, listed: true },
  ] }))
  f.addOriginal('session-a1', s.older, turn)
  // Its history moved its working directory inside the other folder.
  const moved = [...turn.slice(0, 3), ev(3, 'workspace-root/change', undefined, { cwd: other }), ev(4, 'turn/end')]
  for (const id of ['session-e1', 'session-e2', 'session-e3']) f.addOriginal(id, other, moved)
  const state = (id: string) => statusView({ dataDir: s.data, shell: 'portable' }, true).latest?.continuation[id]
  return { ...s, other, state }
}

test('a conversation started in another folder is continued only when it is the one asked for, and works in this workspace', async (t) => {
  const f = fakeRuntime()
  const s = withElsewhere(t, f)
  await continueImport(f.rt, s.data)
  await continueImport(f.rt, s.data, undefined, undefined, true)
  assert.deepEqual(f.archived, ['session-a1'], 'neither the automatic run nor "all" touches the others')
  assert.equal(needsContinuation(s.data), false)
  assert.deepEqual(s.state('session-e1'), { state: 'not-requested' }, 'never pending')

  const one = await continueImport(f.rt, s.data, undefined, 'session-e1', true)
  assert.deepEqual(Object.keys(one.outcomes), ['session-e1'])
  const outcome = one.outcomes['session-e1']
  const child = outcome?.state === 'continued' ? outcome.child : ''
  assert.deepEqual(s.state('session-e1'), { state: 'continued', child, archived: true })
  assert.deepEqual(s.state('session-e2'), { state: 'not-requested' })
  // No access to the other folder: the child's folder and working directory are this workspace, and no entry names it.
  const header = f.sessions.get(child)!.header
  assert.deepEqual([header.cwd, header.parentSession, f.agentDirs.get(child)], [s.ws, 'session-e1', s.ws])
  assert.deepEqual([...f.workspaces.keys()], [s.ws])
  // One a workspace already lists is not offered.
  assert.equal((await continueImport(f.rt, s.data, undefined, 'session-e3', true)).reason, 'unknown-session')
})

test('one asked for whose run was cut off is finished at the next start, so its child never stays in the other folder', async (t) => {
  const f = fakeRuntime()
  const s = withElsewhere(t, f, false)
  assert.equal(needsContinuation(s.data), false)
  const inherited = f.sessions.get('session-e1')!.events
  f.sessions.set('session-planned1', { header: { id: 'session-planned1', cwd: s.ws, parentSession: 'session-e1' }, events: inherited, bytes: '' })
  writeJournal(s.dir, { planned: { 'session-e1': 'session-planned1' }, failed: {}, archived: [], empty: [] })
  assert.equal(needsContinuation(s.data), true)
  const result = await continueImport(f.rt, s.data)
  assert.deepEqual(result.outcomes, { 'session-e1': { state: 'continued', child: 'session-planned1', archived: true } }, 'only that one')
  assert.equal(f.agentDirs.get('session-planned1'), s.ws)
  assert.equal(needsContinuation(s.data), false)
})

test('a retry that was cut off is finished at the next start too', async (t) => {
  const failFork = new Set(['session-e1'])
  const f = fakeRuntime({ failFork })
  const s = withElsewhere(t, f, false)
  await continueImport(f.rt, s.data, undefined, 'session-e1', true)
  assert.equal(needsContinuation(s.data), false, 'a failure is not retried by itself')
  failFork.clear()
  // The app dies before the new conversation's working directory is set.
  const { set } = f.rt.workingDirectory
  const died = new Promise<void>((resolve) => {
    f.rt.workingDirectory.set = () => { resolve(); return new Promise<string>(() => undefined) }
  })
  void continueImport(f.rt, s.data, undefined, 'session-e1', true)
  await died
  f.rt.workingDirectory.set = set
  assert.equal(needsContinuation(s.data), true)
  const outcome = (await continueImport(f.rt, s.data)).outcomes['session-e1']
  assert.equal(outcome?.state === 'continued' && f.agentDirs.get(outcome.child), s.ws)
  assert.equal(f.log.filter(l => l.startsWith('fork')).length, 1)
})

test('one the runtime has listed since the import is not offered any more; a continued one keeps its row', async (t) => {
  const f = fakeRuntime()
  const s = withElsewhere(t, f)
  await continueImport(f.rt, s.data, undefined, 'session-e1', true)
  mkdirSync(join(s.data, 'dsh', 'storages'), { recursive: true })
  writeFileSync(join(s.data, 'dsh', 'storages', 'workspace.json'), JSON.stringify({ tables: { workspaces: { w: { path: s.other, sessionIds: ['session-e1', 'session-e2'] }, broken: null } } }))
  assert.equal(s.state('session-e1')?.state, 'continued')
  assert.equal(s.state('session-e2'), undefined)
})

test('the Host continuer runs the automatic continuation once per import, and serially', async (t) => {
  const f = fakeRuntime()
  const s = setup(t, ['session-a1'])
  f.addOriginal('session-a1', s.older, turn)
  const continuer = new Continuer({ dataDir: s.data, shell: 'portable' })
  assert.equal(continuer.available, false)
  continuer.attach(f.rt)
  assert.equal(continuer.available, true)
  // attach() started the automatic run; a second auto() for the same import does nothing.
  assert.equal(continuer.auto(), undefined)
  await continuer.run(async () => undefined)
  assert.equal(f.log.filter(l => l.startsWith('fork')).length, 1)
  const both = await Promise.all([
    continuer.run((rt, dir) => continueImport(rt, dir, '1', 'session-a1', true)),
    continuer.run((rt, dir) => continueImport(rt, dir, '1', 'session-a1', true)),
  ])
  assert.deepEqual(both[0].outcomes, both[1].outcomes)
  assert.equal(f.log.filter(l => l.startsWith('fork')).length, 1)
})

/** The runtime's workspace list file (tables.workspaces by id), as the launcher and the runtime write it. */
function writeList(file: string, records: Record<string, { path: string; title: string; sessionIds: string[] }>): void {
  mkdirSync(join(file, '..'), { recursive: true })
  writeFileSync(file, JSON.stringify({ unit: { name: 'workspace', version: 2 }, global: { workspaceIds: Object.keys(records), archivedSessionIds: [] }, tables: { workspaces: records } }))
}

test('after an undo that kept the workspace list, the older folder\'s entries with no conversation left are taken off it, once', async (t) => {
  const f = fakeRuntime()
  const { root, data, ws, dir } = setup(t, ['session-o1'])
  const olderData = join(root, 'older-data')
  const olderWs = join(olderData, 'workspace')
  const busyWs = join(root, 'busy')
  mkdirSync(olderWs, { recursive: true })
  mkdirSync(busyWs, { recursive: true })
  // The older folder's list (read only), this folder's list before the import (the launcher's r/ copy), and now.
  writeList(join(olderData, 'dsh', 'storages', 'workspace.json'), {
    'w-old': { path: olderWs, title: 'old (older folder)', sessionIds: ['session-o1'] },
    'w-busy': { path: busyWs, title: 'busy', sessionIds: ['session-still-here'] },
  })
  writeList(join(dir, 'r', 'dsh', 'storages', 'workspace.json'), { 'w-new': { path: ws, title: 'workspace', sessionIds: [] } })
  writeList(join(data, 'dsh', 'storages', 'workspace.json'), {
    'w-new': { path: ws, title: 'workspace', sessionIds: ['session-child'] },
    'w-old': { path: olderWs, title: 'old (older folder)', sessionIds: ['session-o1'] },
    'w-busy': { path: busyWs, title: 'busy', sessionIds: ['session-still-here'] },
  })
  f.workspaces.set(realpathSync(ws), { id: 'w-new', path: ws, sessionIds: ['session-child'] })
  f.workspaces.set(realpathSync(olderWs), { id: 'w-old', path: olderWs, sessionIds: ['session-o1'] })
  f.workspaces.set(realpathSync(busyWs), { id: 'w-busy', path: busyWs, sessionIds: ['session-still-here'] })
  f.addOriginal('session-child', ws, turn)
  f.addOriginal('session-still-here', busyWs, turn)
  writeFileSync(join(dir, 'report.json'), JSON.stringify({ status: 'rolled-back', source: olderData, sessions: [{ id: 'session-o1' }] }))
  writeFileSync(join(dir, 'status.json'), JSON.stringify({
    action: 'rollback', state: 'rolled-back', import_id: '1', error: null,
    kept_changed: [{ path: 'dsh/storages/workspace.json', aside: 'r/dsh/storages/workspace.json' }],
  }))
  assert.equal(needsTidy(readImport(data, '1')), true)
  const { removed } = await tidyAfterUndo(f.rt, data, '1')
  // Only the entry the import brought whose conversations are all gone; this folder's own and one still used stay.
  assert.deepEqual(removed, ['old (older folder)'])
  assert.deepEqual(f.log.filter(l => l.startsWith('delete')), ['delete w-old'])
  assert.deepEqual([...f.workspaces.values()].map(w => w.id).sort(), ['w-busy', 'w-new'])
  assert.equal(needsTidy(readImport(data, '1')), false)
  assert.deepEqual((await tidyAfterUndo(f.rt, data, '1')).removed, [], 'once')
  assert.deepEqual(statusView({ dataDir: data, shell: 'portable' }, true).latest?.tidied, ['old (older folder)'])
})

test('an undo that put the workspace list back whole has nothing to tidy', async (t) => {
  const f = fakeRuntime()
  const { data, dir } = setup(t, [])
  writeFileSync(join(dir, 'status.json'), JSON.stringify({ action: 'rollback', state: 'rolled-back', import_id: '1', error: null, kept_changed: [] }))
  assert.deepEqual(await tidyAfterUndo(f.rt, data, '1'), { removed: [] })
  assert.deepEqual(f.log, [])
})

test('importing the same older folder again after an undo reuses the conversations already continued, without a second copy', async (t) => {
  const f = fakeRuntime()
  const { data, ws, older } = setup(t, ['session-o1'])
  f.addOriginal('session-o1', older, turn)
  const first = await continueImport(f.rt, data, '1')
  assert.equal(first.outcomes['session-o1']?.state, 'continued')
  const child = (first.outcomes['session-o1'] as { child: string }).child
  // Import 2 lists the same original (the undo removed this folder's copy of it; the child stayed).
  const dir2 = join(data, 'oso', 'i', '2')
  mkdirSync(dir2, { recursive: true })
  writeFileSync(join(dir2, 'status.json'), JSON.stringify({ action: 'import', state: 'done', import_id: '2', error: null }))
  writeFileSync(join(dir2, 'report.json'), JSON.stringify({ carry_conversations: true, workspace_list: { workspace: ws }, sessions: [{ id: 'session-o1' }] }))
  f.log.length = 0
  const second = await continueImport(f.rt, data, '2')
  assert.deepEqual(second.outcomes['session-o1'], { state: 'continued', child, archived: true })
  assert.equal(f.log.some(l => l.startsWith('fork')), false, 'no second fork')
  assert.deepEqual(JSON.parse(readFileSync(join(dir2, 'continued.json'), 'utf8')), { 'session-o1': child })
})

/** Import 2 of the same older folder, after the undo of import 1 (the undo keeps continued children). */
function secondImport(data: string, ws: string, sessions: string[]): string {
  const dir2 = join(data, 'oso', 'i', '2')
  mkdirSync(dir2, { recursive: true })
  writeFileSync(join(dir2, 'status.json'), JSON.stringify({ action: 'import', state: 'done', import_id: '2', error: null }))
  writeFileSync(join(dir2, 'report.json'), JSON.stringify({ carry_conversations: true, workspace_list: { workspace: ws }, sessions: sessions.map(id => ({ id })) }))
  writeFileSync(join(data, 'oso', 'i', '1', 'status.json'), JSON.stringify({ action: 'rollback', state: 'rolled-back', import_id: '1', error: null }))
  return dir2
}

test('re-import after an undo reuses the earlier child even while no session controller can be reached', async (t) => {
  const f = fakeRuntime({ controller: 'absent' })
  const warnings: string[] = []
  const rt: ContinueRuntime = { ...f.rt, warn: (m) => { warnings.push(m) } }
  const { data, ws, older } = setup(t, ['session-o1'])
  f.addOriginal('session-o1', older, turn)
  const first = await continueImport(rt, data, '1')
  const child = (first.outcomes['session-o1'] as { child: string }).child
  const dir2 = secondImport(data, ws, ['session-o1'])
  f.log.length = 0
  const second = await continueImport(rt, data, '2')
  assert.deepEqual(second.outcomes['session-o1'], { state: 'continued', child, archived: true })
  assert.equal(f.log.some(l => l.startsWith('fork')), false, 'no second copy')
  assert.equal(f.log.some(l => l.startsWith('resolve')), false, 'a finished child needs no repair')
  assert.deepEqual(JSON.parse(readFileSync(join(dir2, 'continued.json'), 'utf8')), { 'session-o1': child })
  assert.deepEqual(warnings, [])
})

test('a child only the session index knows (its record lost) is reused, and never a side or foreign-folder one', async (t) => {
  const f = fakeRuntime()
  const { data, ws, older, dir } = setup(t, ['session-o1', 'session-o2'])
  f.addOriginal('session-o1', older, turn)
  f.addOriginal('session-o2', older, turn)
  const first = await continueImport(f.rt, data, '1')
  const child1 = (first.outcomes['session-o1'] as { child: string }).child
  const child2 = (first.outcomes['session-o2'] as { child: string }).child
  rmSync(join(dir, 'continued.json'))
  // A side conversation and a fork in another folder name the same original: neither continues it here.
  f.sessions.set('session-side1', { header: { id: 'session-side1', cwd: ws, parentSession: 'session-o2', origin: 'side' }, events: turn, bytes: '' })
  f.sessions.delete(child2)
  f.sessions.set('session-elsewhere', { header: { id: 'session-elsewhere', cwd: older, parentSession: 'session-o2' }, events: turn, bytes: '' })
  const dir2 = secondImport(data, ws, ['session-o1', 'session-o2'])
  f.log.length = 0
  const second = await continueImport(f.rt, data, '2')
  assert.deepEqual(second.outcomes['session-o1'], { state: 'continued', child: child1, archived: true })
  const again = (second.outcomes['session-o2'] as { child: string }).child
  assert.ok(![child2, 'session-side1', 'session-elsewhere'].includes(again), 'o2 is continued anew')
  assert.deepEqual(f.log.filter(l => l.startsWith('fork')).map(l => l.split(' ')[1]), ['session-o2'])
  assert.deepEqual(JSON.parse(readFileSync(join(dir2, 'continued.json'), 'utf8')), { 'session-o1': child1, 'session-o2': again })
})

test('a reused child whose directory was never set is repaired through the controller, and a failed reuse warns before forking', async (t) => {
  const f = fakeRuntime()
  const warnings: string[] = []
  const { data, ws, older, dir } = setup(t, ['session-o1'])
  f.addOriginal('session-o1', older, turn)
  // An earlier import recorded a child whose history still moves its directory to the older folder.
  f.sessions.set('session-kid1', {
    header: { id: 'session-kid1', cwd: ws, parentSession: 'session-o1' },
    events: [...turn.slice(0, 3), ev(3, 'workspace-root/change', undefined, { cwd: older }), ev(4, 'turn/end')], bytes: '',
  })
  writeFileSync(join(dir, 'continued.json'), JSON.stringify({ 'session-o1': 'session-kid1' }))
  secondImport(data, ws, ['session-o1'])
  const second = await continueImport(f.rt, data, '2')
  assert.deepEqual(second.outcomes['session-o1'], { state: 'continued', child: 'session-kid1', archived: true })
  assert.ok(f.log.includes('resolve session-kid1') && f.log.includes('cwd session-kid1'))
  // Without any controller the same child cannot be repaired: the fork goes ahead, with a warning naming both.
  const g = fakeRuntime({ controller: 'absent' })
  const s2 = setup(t, ['session-o1'])
  g.addOriginal('session-o1', s2.older, turn)
  g.sessions.set('session-kid1', {
    header: { id: 'session-kid1', cwd: s2.ws, parentSession: 'session-o1' },
    events: [...turn.slice(0, 3), ev(3, 'workspace-root/change', undefined, { cwd: s2.older }), ev(4, 'turn/end')], bytes: '',
  })
  writeFileSync(join(s2.dir, 'continued.json'), JSON.stringify({ 'session-o1': 'session-kid1' }))
  secondImport(s2.data, s2.ws, ['session-o1'])
  const fallback = await continueImport({ ...g.rt, warn: (m) => { warnings.push(m) } }, s2.data, '2')
  assert.equal(fallback.outcomes['session-o1']?.state, 'continued')
  assert.notEqual((fallback.outcomes['session-o1'] as { child: string }).child, 'session-kid1')
  assert.equal(warnings.length, 1)
  assert.match(warnings[0]!, /session-kid1.*session-o1/)
})

/**
 * The Host wiring with the real runtime's order: the four services continuation injects are up first, and the
 * session controller (whose own init injects those services) and the default model come later. Continuation reads
 * them when it uses them.
 */
test('Host wiring: the session controller that starts after the continuation is used when it arrives', async (t) => {
  const f = fakeRuntime()
  const { data, ws, older, dir } = setup(t, ['session-o1'])
  f.addOriginal('session-o1', older, turn)
  // Import 1's child exists but its directory was never set (the Host stopped right after the fork).
  f.sessions.set('session-kid1', {
    header: { id: 'session-kid1', cwd: ws, parentSession: 'session-o1' },
    events: [...turn.slice(0, 3), ev(3, 'workspace-root/change', undefined, { cwd: older }), ev(4, 'turn/end')], bytes: '',
  })
  writeFileSync(join(dir, 'continued.json'), JSON.stringify({ 'session-o1': 'session-kid1' }))
  const dir2 = secondImport(data, ws, ['session-o1'])
  const injects: { names: string[]; callback: (child: Record<string, unknown>) => void }[] = []
  const warnings: string[] = []
  const ctx = {
    inject: (names: string[], callback: (child: Record<string, unknown>) => void) => { injects.push({ names, callback }) },
    logger: { warn: (m: string) => { warnings.push(m) } },
  }
  const { installImport } = await import('../../src/import-routes.ts')
  const continuer = installImport(ctx as never, { OS_OPTICS_DATA_DIR: data, OS_OPTICS_SHELL: 'portable' })
  const fire = (name: string, services: Record<string, unknown>): void => {
    const entry = injects.find(i => i.names.includes(name))!
    entry.callback({ ...services, effect: (run: () => () => void) => { run() } })
  }
  const real = f.rt as unknown as Record<string, unknown>
  fire('sessionQuery', { sessionQuery: real.sessionQuery, agents: real.agents, workspaceRegistry: real.workspaceRegistry, workingDirectory: real.workingDirectory })
  // The automatic continuation started; the controller comes up a little later.
  const controller = await (f.rt.sessionController!)()
  setTimeout(() => {
    fire('agentDefaultModel', { agentDefaultModel: f.rt.agentDefaultModel!() })
    fire('sessionController', { sessionController: controller })
  }, 50)
  await continuer.run(async () => undefined)
  assert.deepEqual(JSON.parse(readFileSync(join(dir2, 'continued.json'), 'utf8')), { 'session-o1': 'session-kid1' })
  assert.equal(f.log.some(l => l.startsWith('fork')), false, 'no second copy')
  assert.ok(f.log.includes('resolve session-kid1'), 'repaired through the controller that arrived later')
  assert.deepEqual(warnings, [])
})

/** The files OS Optics 1.2.0 wrote for a bound conversation (shortened; `<older>` stands for its data folder). */
function boundIn120(older: string, workspace: string, session: string, design: string, rows: Record<string, unknown> = {}) {
  const store = join(workspace, '.os-optics', 'designs', design)
  mkdirSync(store, { recursive: true })
  writeFileSync(join(store, 'design.json'), JSON.stringify({ schema: 'os-optics.design', v: 1, id: design, title: 'Beam expander 780',
    spec: 'Beam expander for 780 nm.', name: 'Beam expander 780', requirement: 'Beam expander for 780 nm.',
    created_at: '2026-12-24T23:15:22.647Z', updated_at: '2026-12-24T23:15:22.647Z', created_by: { root: session }, source: null,
    workdir: `designs/${design}` }))
  mkdirSync(join(older, 'oso', 'designs'), { recursive: true })
  return { ...rows, [session]: { workspace, design, variant: 'wide', base: '57c0c843be6b', origin: 'agent',
    bound_at: '2026-12-24T23:16:34.549Z', dir: join(workspace, 'designs', design, 'wide') } }
}

test('a continued conversation goes on with its requirement and solution in the imported workspace', async (t) => {
  const f = fakeRuntime()
  const s = setup(t, ['session-a1', 'session-b2', 'session-c3'])
  const old = join(s.root, 'older')
  const project = join(s.root, 'project two')
  let sessions = boundIn120(old, s.older, 'session-a1', 'd-6b9456e624ae')
  sessions = boundIn120(old, s.older, 'session-c3', 'd-aaaaaaaaaaaa', sessions)
  sessions = boundIn120(old, project, 'session-e5', 'd-3f16d680b9c0', sessions)
  writeFileSync(join(old, 'oso', 'designs', 'bindings.json'), JSON.stringify({ schema: 'os-optics.design-bindings', v: 1, sessions, last: {} }))
  // The launcher put the older design tree in place; it kept one requirement aside.
  boundIn120(old, s.ws, 'session-a1', 'd-6b9456e624ae')
  writeFileSync(join(s.dir, 'report.json'), JSON.stringify({ carry_conversations: true, source: old,
    workspace_list: { workspace: s.ws, older_workspace: s.older }, sessions: [{ id: 'session-a1' }, { id: 'session-b2' }, { id: 'session-c3' }],
    sessions_elsewhere: [{ id: 'session-e5', cwd: project, listed: true }] }))
  for (const id of ['session-a1', 'session-b2', 'session-c3']) f.addOriginal(id, s.older, turn)
  const store = new DesignBindings().configure({ dataDir: s.data })
  const continuer = new Continuer({ dataDir: s.data, shell: 'portable' })
  continuer.attach({ ...f.rt, bindings: store })
  await continuer.run(async () => undefined)
  const children = JSON.parse(readFileSync(join(s.dir, 'continued.json'), 'utf8')) as Record<string, string>
  const kept = new DesignBindings().configure({ dataDir: s.data })  // as the next start reads it
  const bound = kept.bindingFor(children['session-a1']!)
  assert.equal(bound?.workspace, s.ws)
  assert.equal(bound.design, 'd-6b9456e624ae')
  assert.equal(bound.variant, 'wide')
  assert.equal(bound.dir, join(s.ws, 'designs', 'd-6b9456e624ae', 'wide'))
  assert.equal(kept.bindingFor(children['session-b2']!), undefined, 'it had none')
  assert.equal(kept.bindingFor(children['session-c3']!), undefined, 'its requirement is not in this workspace')
  assert.equal(kept.bindingFor('session-e5')?.dir, join(project, 'designs', 'd-3f16d680b9c0', 'wide'), 'another folder stays where it is')
})

test('a continued conversation is not bound to another requirement that has the same id here', async (t) => {
  const f = fakeRuntime()
  const s = setup(t, ['session-a1', 'session-b2', 'session-c3'])
  const old = join(s.root, 'older')
  const ids = { 'session-a1': 'd-6b9456e624ae', 'session-b2': 'd-aaaaaaaaaaaa', 'session-c3': 'd-bbbbbbbbbbbb' }
  let sessions = {}
  for (const [session, design] of Object.entries(ids)) sessions = boundIn120(old, s.older, session, design, sessions)
  writeFileSync(join(old, 'oso', 'designs', 'bindings.json'), JSON.stringify({ schema: 'os-optics.design-bindings', v: 1, sessions, last: {} }))
  // This workspace had a design tree of its own: the older one was kept aside.
  boundIn120(old, s.ws, 'session-local', 'd-6b9456e624ae')
  boundIn120(old, s.ws, 'session-b2', 'd-aaaaaaaaaaaa')  // the same requirement, from an earlier import
  boundIn120(old, s.ws, 'session-c3', 'd-bbbbbbbbbbbb')
  rmSync(join(s.older, '.os-optics', 'designs', 'd-bbbbbbbbbbbb'), { recursive: true })  // nothing left to compare with
  writeFileSync(join(s.dir, 'report.json'), JSON.stringify({ carry_conversations: true, source: old, tree: 'conflict',
    workspace_list: { workspace: s.ws, older_workspace: s.older }, sessions: Object.keys(ids).map(id => ({ id })) }))
  for (const id of Object.keys(ids)) f.addOriginal(id, s.older, turn)
  const continuer = new Continuer({ dataDir: s.data, shell: 'portable' })
  continuer.attach({ ...f.rt, bindings: new DesignBindings().configure({ dataDir: s.data }) })
  await continuer.run(async () => undefined)
  const children = JSON.parse(readFileSync(join(s.dir, 'continued.json'), 'utf8')) as Record<string, string>
  const kept = new DesignBindings().configure({ dataDir: s.data })
  assert.equal(kept.bindingFor(children['session-a1']!), undefined, 'another requirement')
  assert.equal(kept.bindingFor(children['session-b2']!)?.design, 'd-aaaaaaaaaaaa', 'the same requirement')
  assert.equal(kept.bindingFor(children['session-c3']!), undefined, 'not known to be the same')
})
