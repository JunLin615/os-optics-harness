import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  cancelPending, importEnv, preflight, readPending, sameOrNested, statusView, writeImportRequest, writeJsonAtomic,
  writeRollbackRequest, writeContinued, writeJournal,
} from '../../src/import-files.ts'
import { PREFLIGHT_CODES, REQUEST_REL, REQUEST_SCHEMA } from '../../src/import-contract.ts'

function scratch(t: { after(fn: () => void): void }): string {
  const dir = mkdtempSync(join(tmpdir(), 'oso-import-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

/** A data folder as the launcher lays it out. */
function dataFolder(root: string, sessions: number, extra: { skills?: number; tree?: boolean; credentials?: boolean } = {}): string {
  mkdirSync(join(root, 'dsh', 'sessions', 'p1'), { recursive: true })
  mkdirSync(join(root, 'oso'), { recursive: true })
  for (let i = 0; i < sessions; i++) mkdirSync(join(root, 'dsh', 'sessions', 'p1', `session-${i}abc`))
  for (let i = 0; i < (extra.skills ?? 0); i++) {
    mkdirSync(join(root, 'dsh', 'skills', `s${i}`), { recursive: true })
    writeFileSync(join(root, 'dsh', 'skills', `s${i}`, 'SKILL.md'), '# s')
  }
  if (extra.tree === true) mkdirSync(join(root, 'workspace', '.os-optics'), { recursive: true })
  if (extra.credentials === true) writeFileSync(join(root, 'dsh', '.credentials.yaml'), 'never read')
  return root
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
  assert.equal(importEnv({ OS_OPTICS_DATA_DIR: '/x/data' }).dataDir, '/x/data')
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
  assert.deepEqual(ok.counts, { conversations: 3, skills: 2, designTree: true, credentials: true })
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

