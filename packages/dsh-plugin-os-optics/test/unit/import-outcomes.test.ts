/**
 * Outcomes the launcher reports that the plugin must put into words (test/fixtures/launcher-import: the launcher's
 * own files): every error code an import, undo or request can end with, an import stopped part way, an undo that
 * stopped part way (asked for again) against one that was refused, a deferred request, an installation without its
 * import helper, and the older folder's workspace entries that are for reading only.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  HELPER_FAULT_STATUSES, IMPORT_ERROR_CODES, PREFLIGHT_CODES, REQUEST_REL, REQUEST_SCHEMA, ROLLBACK_REFUSAL_CODES,
  isRollbackRefusal, parseStatus, summarizeReport,
} from '../../src/import-contract.ts'
import { canUndo, statusView, writeImportRequest } from '../../src/import-files.ts'
import { errorKey, startEn, startZh } from '../../src/client/start-locales.ts'

const FIXTURES = join(import.meta.dirname, '..', 'fixtures', 'launcher-import')
const fixture = (name: string): any => JSON.parse(readFileSync(join(FIXTURES, name), 'utf8'))
const dicts = [startEn, startZh] as Record<string, string>[]

function scratch(t: { after(fn: () => void): void }): string {
  const dir = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'oso-outcomes-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

/** `<data>/oso/i/<id>/` with the given launcher files (fixture name per file). */
function importFolder(data: string, id: string, files: Record<string, string | object>): string {
  const dir = join(data, 'oso', 'i', id)
  mkdirSync(dir, { recursive: true })
  for (const [name, source] of Object.entries(files)) {
    if (typeof source === 'string') copyFileSync(join(FIXTURES, source), join(dir, name))
    else writeFileSync(join(dir, name), JSON.stringify(source))
  }
  return dir
}

test('every code an import, an undo or a request can end with reads as its own sentence in en and zh', () => {
  for (const code of PREFLIGHT_CODES) assert.ok((IMPORT_ERROR_CODES as readonly string[]).includes(code), code)
  for (const code of IMPORT_ERROR_CODES) {
    assert.equal(errorKey(code), `imp.err.${code}`, code)
    for (const dict of dicts) {
      const text = dict[`imp.err.${code}`]
      assert.ok(text !== undefined && text.trim() !== '', `${code} has a sentence`)
      assert.ok(!text.includes(code), `${code} is shown under Details, not in the sentence`)
      assert.notEqual(text, dict['imp.err.other'], `${code} says more than the generic sentence`)
    }
  }
  // The codes the launcher's own files carry are among them.
  for (const file of ['import-interrupted.status.json', 'undo-refused.rollback-status.json', 'undo-stopped.status.json']) {
    const code = fixture(file).error.code
    assert.ok((IMPORT_ERROR_CODES as readonly string[]).includes(code), `${file}: ${code}`)
  }
  for (const unknown of ['SOMETHING_NEW', undefined, 'toString', 'constructor']) assert.equal(errorKey(unknown), 'imp.err.other', String(unknown))
})

test('an undo that stopped part way has its own words; a refused undo says why it was refused', () => {
  const stopped = parseStatus(fixture('undo-stopped.status.json'))!
  assert.equal(stopped.action, 'rollback')
  assert.equal(stopped.state, 'failed')
  assert.ok(!isRollbackRefusal(stopped.error?.code))
  assert.equal(errorKey(stopped.error?.code, true), 'imp.err.rollback')
  assert.notEqual(errorKey(stopped.error?.code, true), errorKey(stopped.error?.code), 'an undo error is not read as an import error')
  for (const code of ROLLBACK_REFUSAL_CODES) {
    assert.equal(errorKey(code, true), `imp.err.${code}`)
    assert.notEqual(errorKey(code, true), 'imp.err.rollback', 'a refusal is not an undo that stopped part way')
  }
  for (const dict of dicts) {
    assert.notEqual(dict['res.undoStopped'], dict['res.failed'], 'the title of a stopped undo is not the import\'s')
    assert.notEqual(dict['imp.err.rollback'], dict['imp.err.IMPORT_FAILED'])
  }
})

test('an undo that stopped part way can be asked for again; a refused one, an undone one or another import\'s cannot', (t) => {
  const data = join(scratch(t), 'data')
  const dir = importFolder(data, '1', { 'report.json': 'import-done.report.json', 'request.json': 'import-done.request.json', 'status.json': 'undo-stopped.status.json' })
  const env = { dataDir: data, shell: 'desktop' as const }
  assert.equal(fixture('import-done.report.json').status, 'complete', 'the launcher keeps the import\'s report complete after a stopped undo')
  const view = statusView(env, true)
  assert.equal(view.undoable, '1')
  assert.deepEqual([view.latest?.action, view.latest?.state, view.latest?.canRollback], ['rollback', 'failed', true])
  const status = parseStatus(fixture('undo-stopped.status.json'))!
  assert.equal(canUndo(status, '1', '1'), true)
  assert.equal(canUndo(status, '1', '2'), false, 'only the import the launcher would undo')
  assert.equal(canUndo(status, '1', undefined), false)
  for (const code of ROLLBACK_REFUSAL_CODES) {
    assert.equal(canUndo({ ...status, error: { code, params: {} } }, '1', '1'), false, code)
  }
  assert.equal(canUndo(parseStatus(fixture('undo-after-continuation.status.json'))!, '1', '1'), false, 'an undone import')
  assert.equal(canUndo(parseStatus(fixture('import-done.status.json'))!, '1', '1'), true, 'a completed import')
  // Once the second undo has finished, the report says so and nothing is left to undo.
  writeFileSync(join(dir, 'report.json'), JSON.stringify({ ...fixture('import-done.report.json'), status: 'rolled-back' }))
  copyFileSync(join(FIXTURES, 'undo-after-continuation.status.json'), join(dir, 'status.json'))
  assert.equal(statusView(env, true).latest?.canRollback, false)
})

test('an import stopped part way is a failure with its own code, undone already, so there is nothing to undo', (t) => {
  const data = join(scratch(t), 'data')
  importFolder(data, '1', { 'status.json': 'import-interrupted.status.json', 'request.json': 'import-done.request.json' })
  const latest = statusView({ dataDir: data, shell: 'portable' }, true).latest!
  assert.equal(latest.state, 'failed')
  assert.equal(latest.error?.code, fixture('import-interrupted.status.json').error.code)
  assert.equal(errorKey(latest.error?.code, latest.action === 'rollback'), `imp.err.${latest.error!.code}`)
  assert.equal(latest.canRollback, false)
})

test('a request older than this Host was deferred by the start before it; one made while it runs is not', (t) => {
  const data = join(scratch(t), 'data')
  const env = { dataDir: data, shell: 'desktop' as const }
  const startedAt = Date.parse('2026-12-16T10:00:00Z')
  writeImportRequest(data, { source: '/older', carry: true, lang: 'en' }, new Date(startedAt + 60_000))
  assert.equal(statusView(env, true, startedAt).pending?.deferred, undefined, 'asked for while this Host runs')
  writeImportRequest(data, { source: '/older', carry: true, lang: 'en' }, new Date(startedAt - 60_000))
  assert.equal(statusView(env, true, startedAt).pending?.deferred, true, 'left pending by the start before this Host')
  // Without a time in the request, the file's own time decides.
  const file = join(data, ...REQUEST_REL.split('/'))
  writeFileSync(file, JSON.stringify({ schema: REQUEST_SCHEMA, v: 1, action: 'rollback', import_id: '1', carry_conversations: false, lang: 'en' }))
  utimesSync(file, new Date(startedAt - 60_000), new Date(startedAt - 60_000))
  assert.equal(statusView(env, true, startedAt).pending?.deferred, true)
  utimesSync(file, new Date(startedAt + 60_000), new Date(startedAt + 60_000))
  assert.equal(statusView(env, true, startedAt).pending?.deferred, undefined)
  // The Host's own start time is the default: a request written now is never deferred.
  writeImportRequest(data, { source: '/older', carry: true, lang: 'en' })
  assert.equal(statusView(env, true).pending?.deferred, undefined)
  for (const dict of dicts) {
    for (const key of ['imp.err.IMPORT_DEFERRED', 'imp.deferredRollback']) {
      assert.notEqual(dict[key], dict['imp.pendingDesktop'], `${key} does not say OS Optics is restarting`)
    }
    assert.notEqual(dict['imp.deferredDesktopHint'], dict['imp.deferredPortableHint'])
  }
})

test('an installation without its import helper is a packaging fault: routes not merged, this folder kept', () => {
  const raw = fixture('import-helper-missing.report.json')
  assert.ok((HELPER_FAULT_STATUSES as readonly string[]).includes(raw.providers.status))
  const s = summarizeReport(raw)
  assert.equal(s.providers.status, raw.providers.status)
  assert.deepEqual(s.providers.missing, raw.providers.missing)
  assert.ok(s.providers.missing!.length > 0)
  assert.equal(s.providers.added.length + s.providers.identical.length + s.providers.conflicts.length, 0, 'no route was merged one by one')
  const merged = summarizeReport(fixture('import-done.report.json'))
  assert.ok(!(HELPER_FAULT_STATUSES as readonly string[]).includes(merged.providers.status ?? ''))
  assert.equal(merged.providers.missing, undefined)
  for (const dict of dicts) assert.notEqual(dict['res.modelsHelperFault'], dict['res.modelsNotMerged'])
})

test('the older folder\'s workspace entries are read with their read-only intent', () => {
  const raw = fixture('import-done.report.json')
  const records = raw.workspace_list.older_records
  assert.ok(records.some((r: any) => r.read_only_intent === true), 'the launcher marks the older folder\'s entry')
  assert.deepEqual(summarizeReport(raw).olderRecords, records.map((r: any) => ({
    title: r.title, path: r.path, sessions: r.sessions, readOnlyIntent: r.read_only_intent === true,
  })))
  const older = summarizeReport({ workspace_list: { older_records: [{ path: '/old/workspace', sessions: 1 }, 'junk'] } }).olderRecords
  assert.deepEqual(older, [{ path: '/old/workspace', sessions: 1, readOnlyIntent: false }], 'without the mark, not read-only')
  assert.deepEqual(summarizeReport({}).olderRecords, [])
})
