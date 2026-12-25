/**
 * The result panel's reading of what the OS Optics launcher actually writes (test/fixtures/launcher-import: copies of
 * the launcher's own in-app import scenario). Every expectation is derived from the launcher's file itself, so the
 * test says how each launcher field reaches the panel, not which names a fixture happens to hold.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  LEFT_OUT_REASONS, NOT_ORDINARY, OLDER_TITLE_SUFFIX, REJECTED_REL, UNDO_DEFAULT_MODEL_UNUSABLE, localizeOlderTitle, olderEntryListsConversations, parseRollbackRefusal, parseStatus, refusalKey, rejectedKey, reportWorkspace, resultKey, summarizeReport,
  unseenImportKey,
} from '../../src/import-contract.ts'
import { startEn, startZh } from '../../src/client/start-locales.ts'
import { statusView } from '../../src/import-files.ts'

const FIXTURES = join(import.meta.dirname, '..', 'fixtures', 'launcher-import')
const fixture = (name: string): any => JSON.parse(readFileSync(join(FIXTURES, name), 'utf8'))
const isModelRecord = (k: string): boolean => k.startsWith('llm-pi-ai/')
const sorted = (xs: readonly string[]): string[] => [...xs].sort()

test('keys: a kept reference or record is a conflict (this folder kept), never "already here"; sign-ins are listed once', () => {
  const raw = fixture('import-done.report.json')
  const c = raw.credentials
  const s = summarizeReport(raw)
  assert.ok(c.kept_refs.length > 0, 'the scenario has a key both folders set differently')
  for (const name of c.kept_refs) {
    assert.ok(s.credentials.conflicts.includes(name), `${name} is a conflict`)
    assert.ok(!s.credentials.identical.includes(name), `${name} is not "already here"`)
  }
  assert.deepEqual(sorted(s.credentials.added), sorted([...c.added_refs, ...c.added_records.filter(isModelRecord)]))
  const signIns = c.added_records.filter((k: string) => !isModelRecord(k))
  assert.ok(signIns.length > 0, 'the scenario carries a sign-in')
  assert.deepEqual(sorted(s.signIns.added), sorted(signIns))
  const keyNames = [...s.credentials.added, ...s.credentials.identical, ...s.credentials.conflicts]
  for (const name of signIns) assert.ok(!keyNames.includes(name), `${name} shows as a sign-in only`)
  // Installation records (this machine's own) are not the import's and are not shown.
  for (const name of c.installation_records) assert.ok(![...keyNames, ...s.signIns.added].includes(name))
  // A repeated import: everything already here, the conflict still a conflict.
  const again = summarizeReport({ credentials: { identical_refs: ['A'], kept_refs: ['B'], identical_records: ['llm-pi-ai/x', 'mcp-oauth/y'] } })
  assert.deepEqual([again.credentials.identical, again.credentials.conflicts, again.signIns.identical], [['A', 'llm-pi-ai/x'], ['B'], ['mcp-oauth/y']])
})

test('each route keeps three key states: resolves, missing, or no key needed', () => {
  const raw = fixture('import-done.report.json')
  const s = summarizeReport(raw)
  assert.deepEqual(s.credentials.routes, raw.credentials.routes.map((r: any) => ({ route: r.route, resolves: r.resolves })))
  const keyless = raw.credentials.routes.filter((r: any) => r.api_key_env === null && r.resolves === null)
  assert.ok(keyless.length > 0, 'the scenario has a keyless route')
  for (const r of keyless) assert.equal(s.credentials.routes.find(x => x.route === r.route)?.resolves, null, 'a keyless route is not "missing"')
  assert.deepEqual(summarizeReport({ credentials: { routes: [{ route: 'r', resolves: false }] } }).credentials.routes, [{ route: 'r', resolves: false }])
})

test('settings that differ are listed with where the older values were saved; route and default-model conflicts stay in the models part', () => {
  const dir = '/data/oso/i/1'
  const resolve = (rel: string): string => `${dir}/${rel}`
  const merged = fixture('import-done.report.json')
  const s = summarizeReport(merged, undefined, resolve)
  assert.equal(merged.providers.status, 'merged')
  const others = merged.settings.conflicts.filter((id: string) => id !== 'llm-pi-ai' && id !== 'agent-default-model')
  assert.ok(others.length > 0)
  assert.deepEqual(s.settingsConflicts, others.map((id: string) => ({ id, saved: resolve(merged.settings.saved) })))
  // The route-level conflicts and the default model are in the models part, with the same saved copy.
  assert.deepEqual(s.providers.conflicts, merged.providers.routes.filter((r: any) => r.result === 'conflict-kept-this-folder').map((r: any) => r.id))
  assert.deepEqual(s.providers.added, merged.providers.routes.filter((r: any) => r.result === 'added').map((r: any) => r.id))
  assert.equal(s.providers.saved, resolve(merged.providers.saved))
  assert.deepEqual(s.defaultModel, { kept: merged.default_model.kept, older: merged.default_model.older, olderUsable: merged.default_model.older_usable })
  // Not merged route by route (no helper): the models part says so and every conflicting entry is listed as a setting.
  const entry = fixture('import-entry-level.report.json')
  const e = summarizeReport(entry, undefined, resolve)
  assert.notEqual(entry.providers.status, 'merged')
  assert.equal(e.providers.status, entry.providers.status)
  assert.deepEqual(e.settingsConflicts.map(x => x.id), entry.settings.conflicts)
  assert.ok(e.settingsConflicts.every(x => x.saved === resolve(entry.settings.saved)))
  assert.equal(e.defaultModel, undefined)
  // Whole files saved aside are listed too.
  assert.deepEqual(s.fileConflicts.paths, merged.conflicts)
})

test('conversations started in other folders, and ones left out with their reason and copy, are read from the launcher\'s report', () => {
  const raw = fixture('import-other-folders.report.json')
  const r = summarizeReport(raw, undefined, rel => `/i/1/${rel}`)
  assert.deepEqual(r.elsewhere.map(s => [s.id, s.title, s.cwd, s.messages]), raw.sessions_elsewhere.map((s: any) => [s.id, s.title, s.cwd, s.messages]))
  assert.equal(r.elsewhere.length, 2)
  assert.deepEqual(r.leftOut.map(s => [s.reason, s.title, s.log]), raw.sessions_left_out.map((s: any) => [s.reason, s.title, s.log]))
  assert.deepEqual(r.leftOut.map(s => s.saved), raw.sessions_left_out.map((s: any) => (s.saved === null ? undefined : `/i/1/${s.saved}`)))
  assert.deepEqual(r.leftOut.map(s => s.reason), ['duplicate', 'encoding', 'layout', 'unreadable'])
  for (const dict of [startEn, startZh]) for (const reason of LEFT_OUT_REASONS) assert.ok(dict[`res.leftOut.${reason}`].length > 5, reason)
})

test('an older launcher\'s report has neither list, and a malformed one is read without trusting it', () => {
  for (const raw of [undefined, {}, { sessions_elsewhere: null, sessions_left_out: 'x' }]) {
    const r = summarizeReport(raw)
    assert.deepEqual([r.elsewhere, r.leftOut], [[], []])
  }
  const row = { id: 'session-e1', listed: false }
  const r = summarizeReport({
    sessions: [{ id: 'session-a1' }],
    sessions_elsewhere: [
      { ...row, cwd: '/x'.repeat(5000), title: 'x'.repeat(9999), messages: -1 }, { ...row, listed: true }, { id: 'session-e2' }, { ...row, id: '../e3' },
      { ...row, id: 'session-a1' }, null, 7,
    ],
    sessions_left_out: [
      { reason: 'toString', saved: '../../../etc/passwd', log: '/etc/passwd', title: 5 }, { reason: 'header', saved: 'c/dsh/../../x', log: 'dsh\\x' }, null,
    ],
  })
  assert.deepEqual(r.elsewhere, [{ id: 'session-e1', title: 'x'.repeat(500), messages: null }])
  assert.deepEqual(r.leftOut, [{ title: null, reason: 'other' }, { title: null, reason: 'header' }])
})

test('Live history, private skills, attachments and the design tree are read from the launcher\'s shapes', () => {
  const raw = fixture('import-done.report.json')
  const s = summarizeReport(raw)
  assert.deepEqual(s.live, { added: raw.live.added, identical: raw.live.identical, conflicts: raw.live.conflicts })
  assert.ok(s.live!.added.length > 0)
  assert.equal(s.skills.added.length, raw.skills.added.length)
  for (const [i, path] of raw.skills.added.entries()) assert.ok(path.endsWith(`/${s.skills.added[i]}`), 'a skill by its folder name')
  assert.deepEqual(s.attachments, raw.attachments)
  assert.equal(s.tree, raw.tree)
  assert.equal(s.files, raw.files.length)
  assert.equal(s.carryConversations, raw.carry_conversations)
  assert.deepEqual(s.sessions.map(x => [x.id, x.title, x.messages]), raw.sessions.map((x: any) => [x.id, x.title, x.messages]))
  assert.equal(reportWorkspace(raw), raw.workspace_list.workspace)
  // Missing parts read as empty, never as an error.
  const empty = summarizeReport(undefined)
  assert.deepEqual([empty.sessions, empty.skills.added, empty.attachments.added, empty.live, empty.carryConversations], [[], [], 0, undefined, false])
  assert.equal(summarizeReport('junk', { carry_conversations: true }).carryConversations, true)
})

test('an undo after continuation: the files it kept are read with where their replaced copies are; a refused undo is read apart', () => {
  const status = fixture('undo-after-continuation.status.json')
  const parsed = parseStatus(status)!
  assert.equal(parsed.state, 'rolled-back')
  assert.ok(status.kept_changed.length > 0)
  assert.deepEqual(parsed.kept_changed, status.kept_changed.map((k: any) => ({ path: k.path, aside: k.aside })))
  assert.deepEqual([parsed.restored, parsed.removed], [status.restored, status.removed])
  const refused = fixture('undo-refused.rollback-status.json')
  assert.deepEqual(parseRollbackRefusal(refused), { error: refused.error, finishedAt: refused.finished_at })
  assert.equal(parseRollbackRefusal(fixture('import-done.status.json')), undefined, 'an import status is not a refusal')
})

test('the status view of a real import folder, and what the client shows by itself', (t) => {
  const root = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'oso-report-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const data = join(root, 'data')
  const dir = join(data, 'oso', 'i', '1')
  mkdirSync(dir, { recursive: true })
  for (const f of ['report', 'status', 'request']) copyFileSync(join(FIXTURES, `import-done.${f}.json`), join(dir, `${f}.json`))
  const env = { dataDir: data, shell: 'desktop' as const }
  const view = statusView(env, true)
  const latest = view.latest!
  assert.equal(latest.state, 'done')
  assert.equal(latest.canRollback, true)
  assert.equal(latest.report?.settingsConflicts[0]?.saved?.startsWith(dir), true, 'saved paths point into this import\'s folder')
  // Nothing seen yet: the result opens by itself once, then not again.
  const seen = new Set<string>()
  assert.equal(unseenImportKey(view, k => seen.has(k)), resultKey(latest))
  seen.add(resultKey(latest))
  assert.equal(unseenImportKey(view, k => seen.has(k)), undefined)
  // A refused undo of the same import is new (its own key), and so is a request the launcher set aside.
  copyFileSync(join(FIXTURES, 'undo-refused.rollback-status.json'), join(dir, 'rollback-status.json'))
  const refusedView = statusView(env, true)
  assert.ok(refusedView.latest?.rollbackRefused !== undefined)
  assert.equal(unseenImportKey(refusedView, k => seen.has(k)), refusalKey(refusedView.latest!))
  seen.add(refusalKey(refusedView.latest!)!)
  mkdirSync(join(data, 'oso', 'run'), { recursive: true })
  writeFileSync(join(data, ...REJECTED_REL.split('/')), JSON.stringify({ action: 'bogus', requested_at: '2026-12-16T00:00:00Z' }))
  const rejectedView = statusView(env, true)
  assert.equal(unseenImportKey(rejectedView, k => seen.has(k)), rejectedKey(rejectedView))
  // The undo, written into the same import folder later, is a new result.
  copyFileSync(join(FIXTURES, 'undo-after-continuation.status.json'), join(dir, 'status.json'))
  const undone = statusView(env, true).latest!
  assert.notEqual(resultKey(undone), resultKey(latest))
  assert.ok(undone.keptChanged.every(k => k.aside?.startsWith(dir)), 'the replaced copies are named where they are')
})

test('an undo\'s report on the default model for new chats is read from the launcher\'s rollback status', () => {
  const base = { action: 'rollback', state: 'rolled-back', import_id: '3', restored: 1, removed: 2 }
  // The launcher's fields (rollback_settings_fields): {from, to} back to this folder's own, or cleared.
  const restored = parseStatus({ ...base, default_model_restored: { from: { provider: 'older', model: 'o' }, to: { provider: 'mine', model: 'm' } }, default_model_error: null })!
  assert.deepEqual(restored.default_model_restored, { provider: 'mine', model: 'm' })
  assert.equal(restored.default_model_unusable, undefined)
  const cleared = parseStatus({ ...base, default_model_restored: { from: { provider: 'older', model: 'o' }, to: null } })!
  assert.equal(cleared.default_model_restored, null, 'none was chosen before: the app\'s own default applies')
  const unusable = parseStatus({ ...base, default_model_restored: null, default_model_error: { code: UNDO_DEFAULT_MODEL_UNUSABLE, params: { route: 'desk-gateway', model: 'gw-1' } } })!
  assert.equal(unusable.default_model_restored, undefined)
  assert.deepEqual(unusable.default_model_unusable, { code: UNDO_DEFAULT_MODEL_UNUSABLE, route: 'desk-gateway', model: 'gw-1' })
  // Another code is not this warning, and an import status carries none of it.
  assert.equal(parseStatus({ ...base, default_model_error: { code: 'SOMETHING_ELSE' } })!.default_model_unusable, undefined)
  const imported = parseStatus({ action: 'import', state: 'done', import_id: '3', default_model_restored: { to: { provider: 'a', model: 'b' } } })!
  assert.equal(imported.default_model_restored, undefined)
})

test('older-record titles: the launcher\'s mark in either language is shown in the display language; other titles stay', () => {
  for (const [from, to] of [['en', 'zh-CN'], ['zh-CN', 'en'], ['en', 'en']] as const) {
    assert.equal(localizeOlderTitle(`telescope${OLDER_TITLE_SUFFIX[from]}`, to), `telescope${OLDER_TITLE_SUFFIX[to]}`)
  }
  assert.equal(localizeOlderTitle('telescope', 'zh-CN'), 'telescope')
  assert.equal(localizeOlderTitle(OLDER_TITLE_SUFFIX.en, 'zh-CN'), OLDER_TITLE_SUFFIX.en, 'a mark alone is no record title')
})

test('the older folder\'s entry lists conversations until each one is continued here and archived', () => {
  const sessions = ['a', 'b'].map(id => ({ id }) as never)
  const archived = { state: 'continued', child: 'c', archived: true } as const
  assert.equal(olderEntryListsConversations(sessions, { a: archived }), true)
  assert.equal(olderEntryListsConversations(sessions, { a: archived, b: { ...archived, archived: false } }), true)
  assert.equal(olderEntryListsConversations(sessions, { a: archived, b: archived }), false)
  assert.equal(olderEntryListsConversations(sessions, { a: archived, b: { state: 'failed', code: NOT_ORDINARY } }), false)
  assert.equal(olderEntryListsConversations([], {}), false)
})
