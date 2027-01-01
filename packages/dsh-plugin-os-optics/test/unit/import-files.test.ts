import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  fstatSync, fsyncSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import {
  RENAME_RETRIES, RENAME_RETRY_MS, cancelPending, importEnv, preflight, readPending, sameOrNested, statusView, writeImportRequest, writeJsonAtomic,
  writeRollbackRequest, writeContinued, writeJournal,
} from '../../src/import-files.ts'
import { PREFLIGHT_CODES, REQUEST_REL, REQUEST_SCHEMA } from '../../src/import-contract.ts'

function scratch(t: { after(fn: () => void): void }): string {
  const dir = mkdtempSync(join(tmpdir(), 'oso-import-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

/** A stored conversation: its log, whose first line is the header naming the folder it was started in. */
function conversation(data: string, id: string, cwd: string): void {
  const dir = join(data, 'dsh', 'sessions', 'p1', id)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'session.v1.jsonl'), `${JSON.stringify({ type: 'session', id, cwd, createdAt: 1 })}\n{"type":"event"}\n`)
}

/** A data folder as the launcher lays it out; its conversations were started in its workspace. */
function dataFolder(root: string, sessions: number, extra: { skills?: number; tree?: boolean; credentials?: boolean } = {}): string {
  mkdirSync(join(root, 'dsh', 'sessions', 'p1'), { recursive: true })
  mkdirSync(join(root, 'oso'), { recursive: true })
  for (let i = 0; i < sessions; i++) conversation(root, `session-${i}abc`, join(root, 'workspace'))
  for (let i = 0; i < (extra.skills ?? 0); i++) {
    mkdirSync(join(root, 'dsh', 'skills', `s${i}`), { recursive: true })
    writeFileSync(join(root, 'dsh', 'skills', `s${i}`, 'SKILL.md'), '# s')
  }
  if (extra.tree === true) mkdirSync(join(root, 'workspace', '.os-optics'), { recursive: true })
  if (extra.credentials === true) writeFileSync(join(root, 'dsh', '.credentials.yaml'), 'never read')
  return root
}

/**
 * A workspace list (the runtime's dsh/storages/workspace.json) naming these folders: version 2 keeps each folder on
 * its workspace; version 3 keeps it on the workspace's default environment (a dir resource).
 */
function workspaceList(data: string, paths: readonly string[], version: 2 | 3 = 2): void {
  const tables = version === 2
    ? { workspaces: Object.fromEntries(paths.map((path, i) => [`w${i}`, { path, title: 'workspace', sessionIds: [] }])) }
    : {
        workspaces: Object.fromEntries(paths.map((_, i) => [`w${i}`, { id: `w${i}`, title: 'workspace', defaultEnvironmentId: `e${i}`, sessionIds: [] }])),
        environments: Object.fromEntries(paths.map((path, i) => [`e${i}`, { id: `e${i}`, resources: [{ kind: 'dir', path }] }])),
      }
  mkdirSync(join(data, 'dsh', 'storages'), { recursive: true })
  writeFileSync(join(data, 'dsh', 'storages', 'workspace.json'), JSON.stringify({
    unit: { name: 'workspace', version }, global: { initialized: true, workspaceIds: Object.keys(tables.workspaces) }, tables,
  }))
}

/** An OS Optics folder: versions.lock.json + app/ + data/. */
function bundleFolder(root: string, version: string, sessions: number): string {
  mkdirSync(join(root, 'app'), { recursive: true })
  writeFileSync(join(root, 'versions.lock.json'), JSON.stringify({ product: { version } }))
  dataFolder(join(root, 'data'), sessions, { skills: 2, tree: true, credentials: true })
  return root
}

test('the Host environment: an absolute data folder makes the import available; the shell decides restart wording', () => {
  assert.equal(importEnv({}).dataDir, undefined)
  assert.equal(importEnv({ OS_OPTICS_DATA_DIR: 'relative/data' }).dataDir, undefined)
  assert.equal(importEnv({ OS_OPTICS_DATA_DIR: resolve('/x/data') }).dataDir, resolve('/x/data'))
  assert.equal(importEnv({ OS_OPTICS_SHELL: 'desktop' }).shell, 'desktop')
  assert.equal(importEnv({ OS_OPTICS_SHELL: 'anything' }).shell, 'portable')
})

test('preflight finds an older OS Optics folder or data folder, counts what it holds, and writes nothing', (t) => {
  const root = scratch(t)
  const here = dataFolder(join(root, 'here', 'data'), 0)
  const env = { dataDir: here, shell: 'portable' as const }
  const older = bundleFolder(join(root, 'older'), '0.9.1', 3)
  const before = readdirSync(join(older, 'data'), { recursive: true }).sort()
  const ok = preflight(env, older)
  assert.equal(ok.ok, true)
  assert.equal(ok.kind, 'bundle')
  assert.equal(ok.data, join(older, 'data'))
  assert.equal(ok.version, '0.9.1')
  assert.deepEqual(ok.counts, { conversations: 3, otherConversations: 0, skills: 2, designTree: true, credentials: true })
  assert.deepEqual(readdirSync(join(older, 'data'), { recursive: true }).sort(), before, 'the older folder is only read')
  assert.equal(readPending(here), undefined, 'preflight writes no request')
  // The data folder itself is accepted as well.
  const dataOnly = preflight(env, join(older, 'data'))
  assert.equal(dataOnly.ok, true)
  assert.equal(dataOnly.kind, 'data')
  assert.equal(dataOnly.counts?.conversations, 3)
})

test('preflight refuses with a code the client localizes, for every way a choice can be wrong', (t) => {
  const root = scratch(t)
  const here = join(bundleFolder(join(root, 'here'), '1.0.0', 0), 'data')
  const env = { dataDir: here, shell: 'portable' as const }
  mkdirSync(join(root, 'plain'))
  writeFileSync(join(root, 'file.txt'), 'x')
  const busy = dataFolder(join(root, 'busy'), 1)
  mkdirSync(join(busy, 'oso', 'run'), { recursive: true })
  // A fresh headless record naming a live process (this test's parent) marks the older folder as in use.
  writeFileSync(join(busy, 'oso', 'run', `headless-${process.ppid}.json`), '{}')
  const seen = new Map<string, string | undefined>([
    ['UNAVAILABLE', preflight({ dataDir: undefined, shell: 'portable' }, root).code],
    ['NOT_ABSOLUTE', preflight(env, 'older/data').code],
    ['NOT_FOUND', preflight(env, join(root, 'missing')).code],
    ['NOT_A_FOLDER', preflight(env, join(root, 'file.txt')).code],
    ['IMPORT_SOURCE', preflight(env, join(root, 'plain')).code],
    ['IMPORT_SAME', preflight(env, join(root, 'here')).code],
    ['IMPORT_RUNNING', preflight(env, busy).code],
  ])
  for (const [expected, code] of seen) assert.equal(code, expected)
  // Every code preflight can give is one the client knows.
  for (const code of seen.values()) assert.ok((PREFLIGHT_CODES as readonly (string | undefined)[]).includes(code))
  // The same folder through the bundle around it is still "this folder".
  assert.equal(preflight(env, here).code, 'IMPORT_SAME')
  // A folder whose name starts with two dots, directly inside this data folder, is inside it.
  mkdirSync(join(here, '..old'))
  assert.equal(sameOrNested(join(here, '..old'), here), true)
  assert.equal(sameOrNested(join(root, 'plain'), here), false)
})

test('the request is written atomically for the launcher; a second one replaces it; cancel withdraws it', (t) => {
  const root = scratch(t)
  const here = dataFolder(join(root, 'data'), 0)
  assert.equal(writeImportRequest(here, { source: '/older', carry: true, lang: 'zh-CN' }).replaced, false)
  const file = join(here, ...REQUEST_REL.split('/'))
  const written = JSON.parse(readFileSync(file, 'utf8'))
  assert.equal(written.schema, REQUEST_SCHEMA)
  assert.equal(written.action, 'import')
  assert.equal(written.source, '/older')
  assert.equal(written.carry_conversations, true)
  assert.equal(written.lang, 'zh-CN')
  assert.ok(!Number.isNaN(Date.parse(written.requested_at)))
  // No temporary file is left beside it.
  assert.deepEqual(readdirSync(join(file, '..')), ['import-request.json'])
  assert.equal(writeImportRequest(here, { source: '/other', carry: false, lang: 'en' }).replaced, true)
  assert.equal(readPending(here)?.source, '/other')
  assert.equal(cancelPending(here), true)
  assert.equal(readPending(here), undefined)
  assert.equal(cancelPending(here), false)
  assert.equal(writeRollbackRequest(here, '3', 'en').replaced, false)
  assert.deepEqual({ action: readPending(here)?.action, id: readPending(here)?.import_id }, { action: 'rollback', id: '3' })
})

test('an atomic write that fails leaves the earlier file whole and no temporary file', (t) => {
  const root = scratch(t)
  const target = join(root, 'x.json')
  writeJsonAtomic(target, { a: 1 })
  const cyclic: Record<string, unknown> = {}
  cyclic.self = cyclic
  assert.throws(() => writeJsonAtomic(target, cyclic))
  assert.deepEqual(JSON.parse(readFileSync(target, 'utf8')), { a: 1 })
  assert.deepEqual(readdirSync(root), ['x.json'])
})

test('an atomic write is on the disk before it replaces the earlier file; a file a restart makes anew does not wait', (t) => {
  const target = join(scratch(t), 'x.json')
  const calls: string[] = []
  const rename = (from: string, to: string): void => { calls.push('rename'); renameSync(from, to) }
  const sync = (fd: number): void => { calls.push(`sync ${fstatSync(fd).size}`); fsyncSync(fd) }
  writeJsonAtomic(target, { a: 1 }, { rename, sync })
  assert.deepEqual(calls, [`sync ${readFileSync(target).length}`, 'rename'])
  writeJsonAtomic(target, { a: 2 }, { rename, sync: false })
  assert.deepEqual(JSON.parse(readFileSync(target, 'utf8')), { a: 2 })
})

test('windows-and-kit-5: on Windows the atomic rename is tried again while another process has the target open', (t) => {
  const root = scratch(t)
  const target = join(root, 'design.json')
  writeJsonAtomic(target, { name: 'before' })
  const busy = (code: string): NodeJS.ErrnoException => Object.assign(new Error(`${code}: operation not permitted, rename`), { code })
  /** A rename that fails `failures` times with `code` (a reader holds the file), then works. */
  const held = (failures: number, code: string): { rename: (from: string, to: string) => void; calls: number; waits: number[]; wait: (ms: number) => void } => {
    const state = {
      calls: 0, waits: [] as number[],
      rename: (from: string, to: string): void => {
        state.calls++
        if (state.calls <= failures) throw busy(code)
        writeFileSync(to, readFileSync(from))
        rmSync(from)
      },
      wait: (ms: number): void => { state.waits.push(ms) },
    }
    return state
  }
  // The reader lets go after two tries: the write succeeds, with two short waits.
  for (const code of ['EPERM', 'EBUSY', 'EACCES']) {
    const reader = held(2, code)
    writeJsonAtomic(target, { name: code }, { platform: 'win32', rename: reader.rename, wait: reader.wait })
    assert.deepEqual([reader.calls, reader.waits], [3, [RENAME_RETRY_MS, RENAME_RETRY_MS]], code)
    assert.deepEqual(JSON.parse(readFileSync(target, 'utf8')), { name: code })
  }
  // It never lets go: the error is given up after the bounded tries; the earlier file is whole, no temporary file stays.
  const stuck = held(1000, 'EPERM')
  assert.throws(() => writeJsonAtomic(target, { name: 'never' }, { platform: 'win32', rename: stuck.rename, wait: stuck.wait }), /EPERM/)
  assert.deepEqual([stuck.calls, stuck.waits.length], [RENAME_RETRIES, RENAME_RETRIES - 1])
  assert.deepEqual(JSON.parse(readFileSync(target, 'utf8')), { name: 'EACCES' })
  assert.deepEqual(readdirSync(root), ['design.json'])
  // Another error is not a reader: no second try. Other platforms replace an open file at once: no retry there.
  const missing = held(1, 'ENOENT')
  assert.throws(() => writeJsonAtomic(target, { name: 'x' }, { platform: 'win32', rename: missing.rename, wait: missing.wait }), /ENOENT/)
  assert.deepEqual([missing.calls, missing.waits], [1, []])
  const posix = held(1, 'EPERM')
  assert.throws(() => writeJsonAtomic(target, { name: 'x' }, { platform: 'linux', rename: posix.rename, wait: posix.wait }), /EPERM/)
  assert.deepEqual([posix.calls, posix.waits], [1, []])
  assert.deepEqual(readdirSync(root), ['design.json'])
  // The real calls still write.
  writeJsonAtomic(target, { name: 'real' })
  assert.deepEqual(JSON.parse(readFileSync(target, 'utf8')), { name: 'real' })
})

function record(dataDir: string, id: string, status: object | undefined, report?: object, request?: object): string {
  const dir = join(dataDir, 'oso', 'i', id)
  mkdirSync(dir, { recursive: true })
  if (status !== undefined) writeFileSync(join(dir, 'status.json'), JSON.stringify({ import_id: id, error: null, ...status }))
  if (report !== undefined) writeFileSync(join(dir, 'report.json'), JSON.stringify(report))
  if (request !== undefined) writeFileSync(join(dir, 'request.json'), JSON.stringify(request))
  return dir
}

test('the status view: the latest import with a status, its report summary, and each conversation\'s continuation', (t) => {
  const root = scratch(t)
  const here = dataFolder(join(root, 'data'), 0)
  const env = { dataDir: here, shell: 'desktop' as const }
  assert.deepEqual(statusView({ dataDir: undefined, shell: 'portable' }, true), { available: false, shell: 'portable', canContinue: false })
  assert.equal(statusView(env, true).latest, undefined)
  const ids = ['session-a1', 'session-b2', 'session-c3', 'session-d4']
  record(here, '1', { action: 'import', state: 'done' }, { status: 'complete', sessions: [{ id: 'session-old' }] })
  const dir = record(here, '2', { action: 'import', state: 'done', finished_at: '20261216-000000' }, {
    status: 'complete',
    carry_conversations: true,
    workspace_list: { workspace: join(root, 'ws') },
    sessions: ids.map(id => ({ id, title: id, messages: 2 })),
  })
  writeContinued(dir, { 'session-a1': 'session-child1' })
  writeJournal(dir, { planned: {}, failed: { 'session-b2': 'FORK_FAILED' }, archived: ['session-a1'], empty: ['session-c3'] })
  const view = statusView(env, true)
  assert.equal(view.latest?.importId, '2')
  assert.equal(view.latest?.workspace, join(root, 'ws'))
  assert.equal(view.undoable, '2')
  assert.equal(view.latest?.canRollback, true)
  assert.deepEqual(view.latest?.continuation, {
    'session-a1': { state: 'continued', child: 'session-child1', archived: true },
    'session-b2': { state: 'failed', code: 'FORK_FAILED' },
    'session-c3': { state: 'empty' },
    'session-d4': { state: 'pending' },
  })
  // A pending request shows beside the latest record.
  writeImportRequest(here, { source: '/older', carry: true, lang: 'en' })
  assert.deepEqual({ action: statusView(env, true).pending?.action, source: statusView(env, true).pending?.source }, { action: 'import', source: '/older' })
})

test('undo follows the launcher\'s rule: the newest import that completed, even after a later one failed', (t) => {
  const root = scratch(t)
  const here = dataFolder(join(root, 'data'), 0)
  const env = { dataDir: here, shell: 'portable' as const }
  record(here, '1', { action: 'import', state: 'done' }, { status: 'complete' })
  // A later import that failed (the launcher left this folder as it was): it is what the panel shows...
  record(here, '2', { action: 'import', state: 'failed', error: { code: 'IMPORT_FAILED', params: {} } }, { status: 'failed' })
  const view = statusView(env, true)
  assert.equal(view.latest?.importId, '2')
  assert.equal(view.latest?.canRollback, false)
  // ...and the import the launcher would undo is still the completed one before it.
  assert.equal(view.undoable, '1')
  // Once that one is undone (its report says so), nothing is left to undo.
  writeFileSync(join(here, 'oso', 'i', '1', 'report.json'), JSON.stringify({ status: 'rolled-back' }))
  assert.equal(statusView(env, true).undoable, undefined)
})


test('preflight counts only the conversations the import continues here (started in the older folder); the rest apart', (t) => {
  const root = scratch(t)
  const here = dataFolder(join(root, 'here', 'data'), 0)
  const env = { dataDir: here, shell: 'portable' as const }
  const older = bundleFolder(join(root, 'older'), '1.0.0', 2)
  const data = join(older, 'data')
  // Started in a project beside the older data folder, inside the older OS Optics folder: continued (the launcher's
  // older roots are the data folder and, for a bundle, the bundle folder).
  conversation(data, 'session-projectabc', join(older, 'OpticsProjects', 'telescope'))
  // Started in folders outside it: carried over, not continued.
  conversation(data, 'session-elsewhere1', join(root, 'some', 'repo'))
  conversation(data, 'session-elsewhere2', join(root, 'older-sibling'))
  // A compressed log: its folder comes from the runtime's projection cache (one inside, one outside).
  const packed = (id: string, cwd: string) => {
    mkdirSync(join(data, 'dsh', 'sessions', 'p1', id), { recursive: true })
    writeFileSync(join(data, 'dsh', 'sessions', 'p1', id, 'session.v2.jsonl.zstd'), Buffer.from([0x28, 0xb5, 0x2f, 0xfd]))
    mkdirSync(join(data, 'dsh', 'storages', 'session_projcache', 'sessions'), { recursive: true })
    writeJsonAtomic(join(data, 'dsh', 'storages', 'session_projcache', 'sessions', `${id}.json`), { record: { identity: { cwd } } })
  }
  packed('session-packedin', join(data, 'workspace'))
  packed('session-packedout', join(root, 'tmp'))
  // A session folder with no log is no conversation (the launcher skips it too).
  mkdirSync(join(data, 'dsh', 'sessions', 'p1', 'session-emptyabc'), { recursive: true })

  // Without a workspace list the import cannot merge one, and the launcher's older roots are the data folder only.
  const bare = preflight(env, older)
  assert.equal(bare.ok, true)
  assert.deepEqual([bare.counts?.conversations, bare.counts?.otherConversations], [2 + 1, 3 + 1], 'the project one beside the data folder is not continued then')
  // With its workspace list (as every older folder that ran has one), the OS Optics folder around it is a root too.
  workspaceList(data, [join(data, 'workspace'), join(older, 'OpticsProjects', 'telescope')])
  const ok = preflight(env, older)
  assert.equal(ok.ok, true)
  assert.equal(ok.counts?.conversations, 2 + 1 + 1, 'the workspace ones, the project one and the packed one inside')
  assert.equal(ok.counts?.otherConversations, 3)
  // Choosing the data folder itself: the folder around it still holds the older workspace and projects when it is the
  // OS Optics folder (its versions.lock.json), so the counts are the same.
  assert.deepEqual(preflight(env, data).counts, ok.counts)
  // The same list in the runtime's version 3 form (folders kept on environments) reads the same.
  workspaceList(data, [join(data, 'workspace'), join(older, 'OpticsProjects', 'telescope')], 3)
  assert.deepEqual(preflight(env, older).counts, ok.counts)
})

test('preflight continues what the launcher continues for a moved older folder: its earlier, vanished places count', (t) => {
  const root = scratch(t)
  const here = dataFolder(join(root, 'here', 'data'), 0)
  const env = { dataDir: here, shell: 'portable' as const }
  // A v1.0.0 OS Optics folder that was moved: its list still names its workspace where it was (gone now), and it
  // keeps no WORKSPACE_LOCATIONS. Its conversations were started there.
  const older = bundleFolder(join(root, 'moved', 'OSO-1.0.0-linux-x64'), '1.0.0', 0)
  const data = join(older, 'data')
  const gone = join(root, 'gone', 'OSO-1.0.0-linux-x64', 'data', 'workspace')
  conversation(data, 'session-goneabc1', gone)
  conversation(data, 'session-goneabc2', gone)
  // A missing folder that is no OS Optics workspace (other last names) is not a place of it.
  const goneProject = join(root, 'gone', 'telescope')
  conversation(data, 'session-goneproj', goneProject)
  // A listed workspace that still exists elsewhere is not an earlier place (its conversations name it).
  const elsewhere = join(root, 'elsewhere', 'data', 'workspace')
  mkdirSync(elsewhere, { recursive: true })
  conversation(data, 'session-elsewher', elsewhere)
  workspaceList(data, [gone, goneProject, elsewhere])
  const counts = preflight(env, older).counts!
  assert.deepEqual([counts.conversations, counts.otherConversations], [2, 2])
  workspaceList(data, [gone, goneProject, elsewhere], 3)
  assert.deepEqual([preflight(env, older).counts!.conversations, preflight(env, older).counts!.otherConversations], [2, 2], 'version 3 too')
  // A place recorded in WORKSPACE_LOCATIONS that no longer exists counts as well, under any last names.
  const recorded = join(root, 'renamed-by-user', 'ws')
  conversation(data, 'session-recorded', recorded)
  writeFileSync(join(data, 'oso', 'workspace-locations.json'), JSON.stringify({ schema: 'os-optics-agent.workspace-locations', v: 1, locations: [recorded] }))
  assert.deepEqual([preflight(env, older).counts!.conversations, preflight(env, older).counts!.otherConversations], [3, 2])
  // So does an earlier, vanished place of this folder's own workspace that this folder's list names.
  const ownGone = join(root, 'old-here', 'data', 'workspace')
  conversation(data, 'session-ownplace', ownGone)
  workspaceList(here, [ownGone])
  assert.deepEqual([preflight(env, older).counts!.conversations, preflight(env, older).counts!.otherConversations], [4, 2])
  // A list the launcher does not know (another version): it cannot merge the lists, so only the data folder is a root.
  writeFileSync(join(data, 'dsh', 'storages', 'workspace.json'), JSON.stringify({ unit: { name: 'workspace', version: 99 }, tables: { workspaces: {} }, global: {} }))
  assert.deepEqual([preflight(env, older).counts!.conversations, preflight(env, older).counts!.otherConversations], [0, 6])
})
