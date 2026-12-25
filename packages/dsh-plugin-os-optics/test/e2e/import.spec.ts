/**
 * The in-app import (contract C3) against the real runtime, with the plugin Host started as the OS Optics launcher
 * starts it (`OS_OPTICS_DATA_DIR`, `OS_OPTICS_SHELL=portable`): choosing and checking a folder, the confirm dialog,
 * the request file the launcher honours at its next start (written atomically; withdrawn on request), and after an
 * import the result panel. The import's records are the launcher's own (test/fixtures/launcher-import, copied from the
 * launcher's in-app import scenario), with the conversation, workspace and older model pointed at this runtime: the
 * older conversations continued in the imported workspace (forked, original kept byte-identical and archived only
 * afterwards), conflicts by name, opening one, using the older folder's model, Undo import, and the undo's result.
 * The older folder is a fixture tree; models are the mock's.
 */
import { test, expect, type Browser, type Page } from '@playwright/test'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openWorkbench, startRuntime, type Runtime } from './support.ts'

const LAUNCHER = join(import.meta.dirname, '..', 'fixtures', 'launcher-import')
const launcherFile = (name: string): any => JSON.parse(readFileSync(join(LAUNCHER, name), 'utf8'))
import { startEn, startZh } from '../../src/client/start-locales.ts'
import { REQUEST_REL, REQUEST_SCHEMA, localizeOlderTitle } from '../../src/import-contract.ts'

function shotPath(name: string, fallback: string): string {
  const dir = process.env.OS_OPTICS_HO_EVIDENCE ?? fallback
  mkdirSync(dir, { recursive: true })
  return join(dir, `${name}.png`)
}

/** Every file under `root` with its content hash (the older folder must come out byte-identical). */
function treeHash(root: string): Record<string, string> {
  const out: Record<string, string> = {}
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name)
      if (statSync(full).isDirectory()) walk(full)
      else out[full.slice(root.length)] = createHash('sha256').update(readFileSync(full)).digest('hex')
    }
  }
  walk(root)
  return out
}

/** Session files (`session.vN.jsonl`) under the runtime's store, with their header line. */
function sessionFiles(dshHome: string): { file: string; header: Record<string, unknown> }[] {
  const out: { file: string; header: Record<string, unknown> }[] = []
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (/^session\.v\d+\.jsonl$/.test(entry.name)) {
        const line = readFileSync(full, 'utf8').split('\n', 1)[0]!
        try {
          const parsed = JSON.parse(line) as Record<string, unknown>
          out.push({ file: full, header: (parsed.header ?? parsed) as Record<string, unknown> })
        } catch { /* partially written */ }
      }
    }
  }
  if (existsSync(join(dshHome, 'sessions'))) walk(join(dshHome, 'sessions'))
  return out
}

const fileHash = (file: string): string => createHash('sha256').update(readFileSync(file)).digest('hex')

async function startPage(browser: Browser, rt: Runtime, o: { locale?: string; colorScheme?: 'light' | 'dark' } = {}): Promise<Page> {
  const context = await browser.newContext({ locale: o.locale ?? 'en-US', colorScheme: o.colorScheme ?? 'light', viewport: { width: 1280, height: 792 } })
  const page = await context.newPage()
  await openWorkbench(page, rt, { viewer: 'any' })
  return page
}

test.describe('import from an older OS Optics folder', () => {
  test.describe.configure({ mode: 'serial' })
  let rt: Runtime
  let scratch: string
  let dataDir: string
  let older: string
  const requestFile = (): string => join(dataDir, ...REQUEST_REL.split('/'))
  /** The conversations that continue `original` (a side conversation of it is not one). */
  const continuationsOf = (original: string): unknown[] => sessionFiles((rt as unknown as { dshHome: string }).dshHome)
    .filter(({ header }) => header.parentSession === original && header.origin !== 'side').map(({ header }) => header.id)

  test.beforeAll(async () => {
    scratch = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'oso-import-e2e-'))
    // This OS Optics' data folder, as the launcher lays it out.
    dataDir = join(scratch, 'here', 'data')
    for (const d of ['dsh', 'oso']) mkdirSync(join(dataDir, d), { recursive: true })
    // An older OS Optics folder: versions.lock.json, app/ and data/ with conversations, a skill and a design tree.
    older = join(scratch, 'older')
    mkdirSync(join(older, 'app'), { recursive: true })
    writeFileSync(join(older, 'versions.lock.json'), JSON.stringify({ product: { version: '0.9.0' } }))
    // Its conversations: two started in its workspace (continued here after an import), one in another folder (carried
    // over as it is). Each log's first line is the header naming the folder it was started in.
    for (const [id, cwd] of [['session-0ld0001', join(older, 'data', 'workspace')], ['session-0ld0002', join(older, 'data', 'workspace')], ['session-0ld0003', join(scratch, 'elsewhere')]] as const) {
      mkdirSync(join(older, 'data', 'dsh', 'sessions', 'p1', id), { recursive: true })
      writeFileSync(join(older, 'data', 'dsh', 'sessions', 'p1', id, 'session.v1.jsonl'), `${JSON.stringify({ type: 'session', id, cwd, createdAt: 1 })}\n`)
    }
    mkdirSync(join(older, 'data', 'dsh', 'skills', 'lens-notes'), { recursive: true })
    writeFileSync(join(older, 'data', 'dsh', 'skills', 'lens-notes', 'SKILL.md'), '# notes\n')
    mkdirSync(join(older, 'data', 'oso'), { recursive: true })
    mkdirSync(join(older, 'data', 'workspace', '.os-optics'), { recursive: true })
    rt = await startRuntime('import', { probes: ['ok'], env: { OS_OPTICS_DATA_DIR: dataDir, OS_OPTICS_SHELL: 'portable' } })
  })
  test.afterAll(async () => {
    await rt?.stop()
    if (scratch !== undefined) rmSync(scratch, { recursive: true, force: true })
  })

  test('a folder is checked, confirmed, and requested for the next start; the request can be withdrawn', async ({ browser }, testInfo) => {
    const before = treeHash(older)
    const page = await startPage(browser, rt)
    await page.locator('[data-os-optics-start-toggle]').click()
    const start = page.locator('[data-os-optics-start]')
    await start.locator('[data-os-optics-entry="import"]').click()
    const panel = start.locator('[data-os-optics-import-panel]')
    const path = panel.locator('[data-os-optics-import-path]')
    const check = async (value: string): Promise<void> => {
      await path.fill(value)
      await panel.locator('[data-os-optics-import-check]').click()
    }
    // Each wrong choice is explained in words (the code only behind Details).
    mkdirSync(join(scratch, 'plain'), { recursive: true })
    for (const [value, code] of [['older', 'NOT_ABSOLUTE'], [join(scratch, 'missing'), 'NOT_FOUND'], [join(scratch, 'plain'), 'IMPORT_SOURCE'], [dataDir, 'IMPORT_SAME']] as const) {
      await check(value)
      const error = panel.locator('[data-os-optics-import-error]')
      await expect(error).toHaveAttribute('data-os-optics-import-error', code)
      await expect(error).toHaveText(startEn[`imp.err.${code}`])
    }
    const found = panel.locator('[data-os-optics-import-found]')
    // Enter checks the typed folder, but not the Enter that accepts what a Chinese input method is composing.
    await path.fill(older)
    await path.dispatchEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true })
    await page.waitForTimeout(700)
    await expect(found).toHaveCount(0)
    await path.press('Enter')
    await expect(found).toBeVisible()
    await expect(found).toContainText('0.9.0')
    await expect(found).toContainText(startEn['imp.foundConversations'].replace('{n}', '2'))
    await expect(found).toContainText(startEn['imp.foundOtherConversations'].replace('{n}', '1'))
    await expect(panel.locator('[data-os-optics-import-carry]')).toBeChecked()
    expect(existsSync(requestFile()), 'checking writes nothing').toBe(false)
    await page.screenshot({ path: shotPath('import-found-en-light', testInfo.outputDir) })

    // The confirm dialog says what happens: the restart (portable: start it again) and that the older folder is only read.
    await panel.locator('[data-os-optics-import-start]').click()
    const dialog = page.locator('[data-os-optics-confirm]')
    await expect(dialog).toBeVisible()
    await expect(dialog).toContainText(startEn['imp.confirmPortable'])
    await expect(dialog).toContainText(startEn['imp.confirmReadOnly'])
    await expect(dialog.locator('[data-os-optics-confirm-go]')).toHaveText(startEn['imp.goPortable'])
    await expect(dialog.locator('[data-os-optics-confirm-go]')).toBeFocused()
    await page.screenshot({ path: shotPath('import-confirm-en-light', testInfo.outputDir) })
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    expect(existsSync(requestFile()), 'cancelled: nothing written').toBe(false)
    await panel.locator('[data-os-optics-import-start]').click()
    await dialog.locator('[data-os-optics-confirm-go]').click()

    // The request the launcher honours: complete, and alone in its folder (no temporary file left).
    const pending = start.locator('[data-os-optics-import-pending]')
    await expect(pending).toHaveAttribute('data-os-optics-import-pending', 'import')
    await expect(pending).toHaveAttribute('data-os-optics-shell', 'portable')
    await expect(pending).toContainText(startEn['imp.pendingPortable'])
    const request = JSON.parse(readFileSync(requestFile(), 'utf8'))
    expect(request).toMatchObject({ schema: REQUEST_SCHEMA, action: 'import', source: realpathSync(older), carry_conversations: true, lang: 'en' })
    expect(readdirSync(join(requestFile(), '..')).filter(n => n.startsWith('import-request'))).toEqual(['import-request.json'])
    await page.screenshot({ path: shotPath('import-pending-en-light', testInfo.outputDir) })

    // A reload finds it pending (the panel opens by itself), and it can be withdrawn.
    await page.reload()
    await expect(start.locator('[data-os-optics-import-pending]')).toBeVisible({ timeout: 30_000 })
    await page.route('**/api/os-optics.import-request', route => route.abort())
    await start.locator('[data-os-optics-import-withdraw]').click()
    await expect(start.locator('[data-os-optics-import-withdraw-failed]')).toHaveText(startEn['imp.withdrawFailed'])
    expect(existsSync(requestFile())).toBe(true)
    await page.unroute('**/api/os-optics.import-request')
    await start.locator('[data-os-optics-import-withdraw]').click()
    await expect(start.locator('[data-os-optics-import-panel]')).toBeVisible()
    await expect(start.locator('[data-os-optics-import-withdrawn]')).toHaveText(startEn['imp.withdrawn'])
    expect(existsSync(requestFile())).toBe(false)
    expect(treeHash(older), 'the older folder is only read').toEqual(before)
    await page.context().close()
  })

  test('zh-CN: the request records the language the launcher reports in', async ({ browser }, testInfo) => {
    const page = await startPage(browser, rt, { locale: 'zh-CN', colorScheme: 'dark' })
    await page.locator('[data-os-optics-start-toggle]').click()
    const start = page.locator('[data-os-optics-start]')
    await start.locator('[data-os-optics-entry="import"]').click()
    await start.locator('[data-os-optics-import-path]').fill(older)
    await start.locator('[data-os-optics-import-check]').click()
    await start.locator('[data-os-optics-import-start]').click()
    await expect(page.locator('[data-os-optics-confirm]')).toContainText(startZh['imp.confirmReadOnly'])
    await page.screenshot({ path: shotPath('import-confirm-zh-dark', testInfo.outputDir) })
    await page.locator('[data-os-optics-confirm-go]').click()
    await expect(start.locator('[data-os-optics-import-pending]')).toContainText(startZh['imp.pendingPortable'])
    expect(JSON.parse(readFileSync(requestFile(), 'utf8')).lang).toBe('zh-CN')
    await start.locator('[data-os-optics-import-withdraw]').click()
    await expect.poll(() => existsSync(requestFile())).toBe(false)
    await page.context().close()
  })

  test('after an import: conversations continue here, one opens, the older model can be used, and the import can be undone', async ({ browser }, testInfo) => {
    // An older conversation with a completed turn, in another folder (the older workspace).
    const olderWs = await (rt as unknown as { addWorkspace(o: { name: string }): Promise<{ path: string; workspaceId: string }> }).addWorkspace({ name: 'older-workspace' })
    const { sessionId: original } = await rt.api('session', 'create', { workspaceId: olderWs.workspaceId })
    await rt.api('session', 'prompt', { requestId: randomUUID(), sessionId: original, mode: 'queue', content: [{ type: 'text', text: 'Design a relay lens.' }] })
    await rt.waitForTrace(original, r => r.some(x => x.type === 'turn/end'), { timeoutMs: 60_000 })
    await rt.api('session', 'wait', { sessionId: original, timeoutMs: 30_000 })
    const dshHome = (rt as unknown as { dshHome: string }).dshHome
    const originalFile = sessionFiles(dshHome).find(s => s.header.id === original)!.file
    const originalHash = fileHash(originalFile)
    // A side conversation of it, and a conversation started in a third folder that the import copied (#24).
    const { sessionId: side } = await rt.api('session', 'fork', { sessionId: original, origin: 'side' })
    const { path: thirdPath, workspaceId: thirdId } = await (rt as unknown as { addWorkspace(o: { name: string }): Promise<{ path: string; workspaceId: string }> }).addWorkspace({ name: 'third-folder' })
    const { sessionId: third } = await rt.api('session', 'create', { workspaceId: thirdId })
    await rt.api('session', 'prompt', { requestId: randomUUID(), sessionId: third, mode: 'queue', content: [{ type: 'text', text: 'Design a scan lens.' }] })
    await rt.waitForTrace(third, r => r.some(x => x.type === 'turn/end'), { timeoutMs: 60_000 })
    await rt.api('session', 'wait', { sessionId: third, timeoutMs: 30_000 })
    const catalog = await rt.api('models', 'catalog')
    const working = catalog.groups.find((g: { id: string }) => g.id === 'probe-ok')

    // What the launcher recorded for import 1 (before this start), pointed at this runtime: the older conversation,
    // the imported workspace, and the older folder's model and its route served by the mock.
    const dir = join(dataDir, 'oso', 'i', '1')
    mkdirSync(dir, { recursive: true })
    const report = launcherFile('import-done.report.json')
    const olderRoute: string = report.default_model.older.provider
    const routeId = (id: string): string => (id === olderRoute ? 'probe-ok' : id)
    report.source = join(older, 'data')
    report.workspace_list.workspace = rt.workspace
    const row0 = { ...report.sessions[0], id: original, title: 'Relay lens', cwd: olderWs.path, messages: 2 }
    report.sessions = [row0, { ...row0, id: side, title: 'Side question' }]
    report.sessions_elsewhere = [{ ...row0, id: third, title: 'Scan lens', cwd: thirdPath, listed: false }]
    report.sessions_left_out = launcherFile('import-other-folders.report.json').sessions_left_out
    report.providers.routes = report.providers.routes.map((r: any) => ({ ...r, id: routeId(r.id) }))
    report.credentials.routes = report.credentials.routes.map((r: any) => ({ ...r, route: routeId(r.route) }))
    report.default_model = { ...report.default_model, kept: catalog.default, older: { provider: 'probe-ok', model: working.models[0].id } }
    writeFileSync(join(dir, 'request.json'), JSON.stringify({ ...launcherFile('import-done.request.json'), source: older }))
    writeFileSync(join(dir, 'report.json'), JSON.stringify(report))
    writeFileSync(join(dir, 'status.json'), JSON.stringify(launcherFile('import-done.status.json')))

    // The next page load opens the result by itself; the conversation is continued here without a click.
    const page = await startPage(browser, rt)
    const start = page.locator('[data-os-optics-start]')
    const result = start.locator('[data-os-optics-import-result]')
    await expect(result).toHaveAttribute('data-os-optics-import-result', 'done', { timeout: 30_000 })
    const row = result.locator(`[data-os-optics-conversation="${original}"]`)
    await expect(row).toHaveAttribute('data-state', 'continued', { timeout: 60_000 })
    const child = await row.locator('[data-os-optics-conversation-open]').getAttribute('data-os-optics-conversation-open')
    expect(child).toMatch(/^session-/)
    expect(child).not.toBe(original)
    await expect(result.locator(`[data-os-optics-conversation="${side}"]`), 'a side conversation has no row of its own').toHaveCount(0)
    await expect(result.locator('[data-os-optics-conv-note="failed"]')).toHaveCount(0)
    // Left out: each with its reason in words and where its copy is.
    const leftOut = result.locator('[data-os-optics-left-out]')
    await expect(leftOut).toHaveCount(report.sessions_left_out.length)
    for (const [i, s] of report.sessions_left_out.entries()) {
      await expect(leftOut.nth(i)).toContainText(startEn[`res.leftOut.${s.reason}` as keyof typeof startEn])
      await expect(leftOut.nth(i)).toContainText(s.saved === null ? s.log : join(dir, ...s.saved.split('/')))
    }
    // Started in another folder: named, left alone, and continued in this workspace by a click only.
    const thirdRow = result.locator(`[data-os-optics-elsewhere] [data-os-optics-conversation="${third}"]`)
    await expect(thirdRow).toHaveAttribute('data-state', 'not-requested')
    await expect(thirdRow).toContainText(thirdPath)
    expect(rt.childTraces(third)).toEqual([])
    await thirdRow.scrollIntoViewIfNeeded()
    await page.screenshot({ path: shotPath('import-elsewhere-en-light', testInfo.outputDir) })
    const thirdFile = sessionFiles(dshHome).find(s => s.header.id === third)!.file
    const thirdHash = fileHash(thirdFile)
    await thirdRow.locator('[data-os-optics-conversation-continue]').click()
    await expect(thirdRow).toHaveAttribute('data-state', 'continued', { timeout: 30_000 })
    const thirdChild = (await thirdRow.locator('[data-os-optics-conversation-open]').getAttribute('data-os-optics-conversation-open'))!
    expect(realpathSync(String(sessionFiles(dshHome).find(s => s.header.id === thirdChild)!.header.cwd))).toBe(realpathSync(rt.workspace))
    expect(rt.sessionTrace(thirdChild).filter(r => r.type === 'workspace-root/change' && r.data?.cwd !== realpathSync(rt.workspace)), 'its working directory never leaves this workspace').toEqual([])
    expect(fileHash(thirdFile), 'the original is unchanged').toBe(thirdHash)
    // Keys and sign-ins by name, each in its group: a key both folders set differently is a conflict, not "already here".
    const credentials = result.locator('[data-os-optics-import-credentials]')
    const c = report.credentials
    for (const name of c.kept_refs) await expect(credentials.locator('[data-os-optics-outcome="cred-conflicts"]')).toContainText(name)
    await expect(credentials.locator('[data-os-optics-outcome="cred-identical"]')).toHaveCount(0)
    for (const name of c.added_records.filter((k: string) => !k.startsWith('llm-pi-ai/'))) {
      await expect(credentials.locator('[data-os-optics-outcome="sign-in-added"]')).toContainText(name)
      await expect(credentials.locator('[data-os-optics-outcome="cred-added"]')).not.toContainText(name)
    }
    // A route that needs no key is not reported as missing one; a resolving one neither.
    const missing = c.routes.filter((r: any) => r.resolves === false).map((r: any) => r.route)
    await expect(credentials.locator('[data-os-optics-key-missing]')).toHaveCount(missing.length)
    // Route conflicts and the default model in the models part; other settings with where the older value is saved.
    await expect(result.locator('[data-os-optics-provider-conflicts]')).toBeVisible()
    await expect(result.locator('[data-os-optics-default-conflict]')).toBeVisible()
    await expect(result.locator('[data-os-optics-providers-saved]')).toContainText(join(dir, ...report.providers.saved.split('/')))
    for (const id of report.settings.conflicts.filter((x: string) => x !== 'llm-pi-ai' && x !== 'agent-default-model')) {
      await expect(result.locator(`[data-os-optics-setting-conflict="${id}"]`)).toContainText(join(dir, ...report.settings.saved.split('/')))
    }
    await expect(result.locator('[data-os-optics-files-aside]')).toBeVisible()
    // Live history, private skills, attachments and the design tree.
    const data = result.locator('[data-os-optics-import-data]')
    for (const design of report.live.added) await expect(data.locator('[data-os-optics-outcome="live-added"]')).toContainText(design)
    await expect(data.locator('[data-os-optics-outcome="skills-added"]')).toBeVisible()
    await expect(data.locator('[data-os-optics-outcome="attachments-added"]')).toContainText(String(report.attachments.added))
    await expect(data.locator(`[data-os-optics-tree="${report.tree}"]`)).toBeVisible()
    await expect(result.locator('[data-os-optics-conv-note="archived"]')).toBeVisible()
    // The older folder's own entry stays in the sidebar for reading; the panel says to work on here instead.
    const readOnly = report.workspace_list.older_records.filter((r: any) => r.read_only_intent === true)
    const olderEntry = result.locator('[data-os-optics-older-records]')
    await expect(olderEntry).toHaveAttribute('data-os-optics-older-records', String(readOnly.length))
    // Shown with the mark in the display language, whichever language the launcher wrote it in.
    for (const r of readOnly) await expect(olderEntry).toContainText(localizeOlderTitle(r.title, 'en'))
    // Its conversations are archived now, so the entry is not offered as the place to read them.
    await expect(olderEntry).toContainText(startEn['res.olderEntryNoConv'].split('{list}')[1]!)
    await result.scrollIntoViewIfNeeded()
    await page.screenshot({ path: shotPath('import-result-en-light', testInfo.outputDir) })

    // The child: an ordinary conversation of the imported workspace, forked from the original.
    const childHeader = sessionFiles(dshHome).find(s => s.header.id === child)!.header
    expect(realpathSync(String(childHeader.cwd))).toBe(realpathSync(rt.workspace))
    expect(childHeader.parentSession).toBe(original)
    expect(childHeader.origin === undefined || childHeader.origin === null).toBe(true)
    expect(rt.sessionTrace(child!).some(r => r.type === 'turn/end'), 'it carries the completed turn').toBe(true)
    // The original: byte-identical, and archived (a pin is refused for an archived session).
    expect(fileHash(originalFile)).toBe(originalHash)
    await expect(rt.api('workspace', 'pinSession', { sessionId: original })).rejects.toThrow(/archived/)
    expect(JSON.parse(readFileSync(join(dir, 'continued.json'), 'utf8'))).toEqual({ [original]: child, [third]: thirdChild })

    // Idempotent: another load (and status read) neither forks again nor changes the record.
    await page.reload()
    await expect(row).toHaveAttribute('data-state', 'continued', { timeout: 30_000 })
    expect(continuationsOf(original)).toEqual([child])
    expect(JSON.parse(readFileSync(join(dir, 'continued.json'), 'utf8'))).toEqual({ [original]: child, [third]: thirdChild })

    // Use the older folder's model: it is tested, then set for new chats.
    await result.locator('[data-os-optics-use-older-button]').click()
    await expect(result.locator('[data-os-optics-use-older-done]')).toBeVisible({ timeout: 30_000 })
    await expect.poll(async () => (await rt.api('models', 'catalog')).default).toMatchObject({ provider: 'probe-ok', model: working.models[0].id })
    // One line about the default model, the new one: no stale "New chats use <the previous model>" beside it.
    await expect(result.locator('[data-os-optics-default-conflict]')).toHaveCount(1)
    await expect(result.locator('[data-os-optics-use-older-button]')).toHaveCount(0)
    await page.screenshot({ path: shotPath('import-use-older-done-en-light', testInfo.outputDir) })

    // Open: the continued conversation opens in the workbench.
    await row.locator('[data-os-optics-conversation-open]').click()
    await expect(start).toHaveCount(0)
    await expect(page.locator('[data-os-optics-workbench]')).toHaveAttribute('data-session-id', child!, { timeout: 30_000 })
    // The Viewer is told whose earlier runs are this conversation's own: the imported one's.
    await expect.poll(() => rt.viewer.reports().map(r => r.message as { type?: string; session?: string; lineage?: string[] } | undefined)
      .filter(m => m?.type === 'os-optics.select' && m.session === child).at(-1)?.lineage).toEqual([original])

    // Undo import: confirmed (it says the continued conversation stays), then requested for the next start.
    await page.locator('[data-os-optics-start-toggle]').click()
    await expect(result).toBeVisible()
    await result.locator('[data-os-optics-import-undo]').click()
    const dialog = page.locator('[data-os-optics-confirm]')
    await expect(dialog).toContainText(startEn['res.undoBody'])
    await expect(dialog.locator('[data-os-optics-undo-continued]')).toHaveText(startEn['res.undoContinued'].replace('{n}', '2'))
    await expect(dialog).toContainText(startEn['res.undoList'])
    // Its own words about when the undo happens, not the import's.
    await expect(dialog.locator('[data-os-optics-undo-restart]')).toHaveText(startEn['res.undoRestartPortable'])
    await expect(dialog).not.toContainText(startEn['imp.confirmPortable'])
    await page.screenshot({ path: shotPath('import-undo-confirm-en-light', testInfo.outputDir) })
    await expect(dialog.locator('[data-os-optics-confirm-go]')).toHaveText(startEn['res.undoGoPortable'])
    await dialog.locator('[data-os-optics-confirm-go]').click()
    await expect(start.locator('[data-os-optics-import-pending]')).toHaveAttribute('data-os-optics-import-pending', 'rollback')
    await expect(start.locator('[data-os-optics-import-pending]')).toContainText(startEn['imp.pendingRollbackPortable'])
    expect(JSON.parse(readFileSync(requestFile(), 'utf8'))).toMatchObject({ schema: REQUEST_SCHEMA, action: 'rollback', import_id: '1' })
    await page.screenshot({ path: shotPath('import-undo-pending-en-light', testInfo.outputDir) })
    await start.locator('[data-os-optics-import-withdraw]').click()
    await expect.poll(() => existsSync(requestFile())).toBe(false)
    await page.context().close()

    // The result in zh-CN, dark.
    const zhPage = await startPage(browser, rt, { locale: 'zh-CN', colorScheme: 'dark' })
    // A result this browser has not seen opens the Start view by itself.
    const zhResult = zhPage.locator('[data-os-optics-import-result]')
    await expect(zhResult).toBeVisible({ timeout: 30_000 })
    await expect(zhResult.locator('h3').first()).toHaveText(startZh['res.done'])
    await expect(zhResult.locator('[data-os-optics-import-credentials]')).toContainText(startZh['res.credConflicts'].split('：')[0]!)
    await zhResult.scrollIntoViewIfNeeded()
    await zhPage.screenshot({ path: shotPath('import-result-zh-dark', testInfo.outputDir) })
    await zhPage.context().close()

    // The launcher then undoes it at the next start: the workspace list changed after the import (the continuation
    // attached the child), so the undo kept it, and the continued conversation stays (the launcher's own undo record).
    writeFileSync(join(dir, 'report.json'), JSON.stringify({ ...report, status: 'rolled-back' }))
    // The undo also reports the default model for new chats left naming a route it took out (the launcher's
    // default_model_error). The default here has since become a working one (the user chose the older folder's model
    // above), so the panel says nothing that contradicts the model card (import-undo-model.spec.ts covers each case).
    const undoStatus = {
      ...launcherFile('undo-after-continuation.status.json'),
      default_model_restored: null,
      default_model_error: { code: 'IMPORT_UNDO_DEFAULT_MODEL_UNUSABLE', params: { route: 'probe-ok', model: working.models[0].id } },
    }
    writeFileSync(join(dir, 'status.json'), JSON.stringify(undoStatus))
    const undonePage = await startPage(browser, rt)
    const undone = undonePage.locator('[data-os-optics-import-result]')
    await expect(undone).toHaveAttribute('data-os-optics-import-result', 'rolled-back', { timeout: 30_000 })
    await expect(undone.locator('[data-os-optics-kept-changed]')).toContainText(startEn['res.keptWorkspaceList'])
    // Kept files in words; their paths only behind "Which files".
    const keptPrimary = await undone.locator('[data-os-optics-kept-changed]').evaluate((el) => {
      const copy = el.cloneNode(true) as HTMLElement
      copy.querySelectorAll('details').forEach(d => { d.remove() })
      return copy.textContent ?? ''
    })
    for (const k of undoStatus.kept_changed) expect(keptPrimary).not.toContain(k.path)
    await expect(undone.locator('[data-os-optics-kept-files] code')).toHaveCount(undoStatus.kept_changed.length)
    // The live default works: no stale warning beside the model card that says so.
    await expect(undonePage.locator('[data-os-optics-start] [data-os-optics-model-status]')).toHaveAttribute('data-os-optics-model-status', 'ready', { timeout: 30_000 })
    await expect(undone.locator('[data-os-optics-undo-model]')).toHaveCount(0)
    await undone.scrollIntoViewIfNeeded()
    await undonePage.screenshot({ path: shotPath('import-undone-model-en-light', testInfo.outputDir) })
    await expect(undone.locator(`[data-os-optics-conversation-open="${child}"]`)).toBeVisible()
    await expect(undone.locator('[data-os-optics-import-undo]')).toHaveCount(0)
    await undonePage.screenshot({ path: shotPath('import-undone-en-light', testInfo.outputDir) })
    // The Host tidied the list once (nothing of the older folder's is listed in this runtime, so nothing was removed).
    await expect.poll(() => existsSync(join(dir, 'undo-tidy.json'))).toBe(true)
    await undone.locator(`[data-os-optics-conversation-open="${child}"]`).click()
    await expect(undonePage.locator('[data-os-optics-workbench]')).toHaveAttribute('data-session-id', child!, { timeout: 30_000 })
    await undonePage.context().close()
    // Back to the finished import for the Settings test below.
    writeFileSync(join(dir, 'report.json'), JSON.stringify(report))
    writeFileSync(join(dir, 'status.json'), JSON.stringify(launcherFile('import-done.status.json')))
  })

  test('the sidebar\'s More menu opens the import on the workbench', async ({ browser }, testInfo) => {
    for (const [locale, dict, scheme, tag] of [['en-US', startEn, 'light', 'en-light'], ['zh-CN', startZh, 'dark', 'zh-dark']] as const) {
      const page = await startPage(browser, rt, { locale, colorScheme: scheme })
      const start = page.locator('[data-os-optics-start]')
      // The result is shown once per browser; close it, and close the Start view.
      if (await start.count() > 0) await page.locator('[data-os-optics-start-close]').click()
      await expect(start).toHaveCount(0)
      await page.locator('nav button[aria-haspopup="menu"]').first().click()
      const row = page.locator('[data-os-optics-import-menu]')
      await expect(row).toHaveText(dict['menu.import'])
      await expect(row).toHaveAttribute('role', 'menuitem')
      await page.screenshot({ path: shotPath(`import-menu-${tag}`, testInfo.outputDir) })
      await row.click()
      await expect(row).toHaveCount(0)
      await expect(start).toBeVisible()
      await expect(start.locator('[data-os-optics-entry="import"]')).toHaveAttribute('aria-expanded', 'true')
      await page.context().close()
    }
  })

  test('Settings has the same import section, under a label that fits', async ({ browser }, testInfo) => {
    const page = await startPage(browser, rt)
    // The result opens the Start view by itself in a new browser; close it and go through Settings instead.
    await page.locator('[data-os-optics-start-close]').click()
    await page.getByRole('button', { name: 'Account menu' }).click()
    await page.getByRole('menuitem', { name: /Settings/ }).first().click()
    const nav = page.getByText(startEn['settings.nav'], { exact: true })
    await nav.click()
    expect(startZh['settings.nav'], 'both languages name the same thing').toContain('OS Optics')
    const section = page.locator('[data-os-optics-import-settings]')
    await expect(section.locator('[data-os-optics-import-result]')).toHaveAttribute('data-os-optics-import-result', 'done')
    expect(await nav.evaluate(el => el.scrollWidth - el.clientWidth), 'the label is not cut off').toBeLessThanOrEqual(1)
    await page.screenshot({ path: shotPath('import-settings-en-light', testInfo.outputDir) })
    // Opening a continued conversation from Settings leaves Settings.
    await section.locator('[data-os-optics-conversation-open]').first().click()
    await expect(section).toHaveCount(0)
    await page.context().close()
  })

  test('what the launcher reports in words: a packaging fault, an undo that stopped (asked for again), an import stopped part way, a deferred request', async ({ browser }, testInfo) => {
    // Import 2, by an installation without its import helper (the launcher's own report of that), not carried over.
    const dir2 = join(dataDir, 'oso', 'i', '2')
    const dir3 = join(dataDir, 'oso', 'i', '3')
    mkdirSync(dir2, { recursive: true })
    const helperReport = { ...launcherFile('import-helper-missing.report.json'), carry_conversations: false, source: join(older, 'data') }
    writeFileSync(join(dir2, 'request.json'), JSON.stringify({ ...launcherFile('import-done.request.json'), source: older, carry_conversations: false }))
    writeFileSync(join(dir2, 'report.json'), JSON.stringify(helperReport))
    writeFileSync(join(dir2, 'status.json'), JSON.stringify({ ...launcherFile('import-done.status.json'), import_id: '2' }))
    try {
      for (const [locale, dict, scheme, tag] of [['en-US', startEn, 'light', 'en-light'], ['zh-CN', startZh, 'dark', 'zh-dark']] as const) {
        const page = await startPage(browser, rt, { locale, colorScheme: scheme })
        const result = page.locator('[data-os-optics-import-result]')
        await expect(result).toHaveAttribute('data-os-optics-import-id', '2', { timeout: 30_000 })
        const models = result.locator('[data-os-optics-import-models]')
        await expect(models).toHaveAttribute('data-os-optics-providers-status', helperReport.providers.status)
        const fault = models.locator('[data-os-optics-providers-note="packaging"]')
        await expect(fault).toContainText(dict['res.modelsHelperFault'])
        await expect(models.locator('[data-os-optics-providers-note="not-merged"]')).toHaveCount(0)
        await fault.locator('summary').click()
        for (const part of helperReport.providers.missing) await expect(fault.locator('code')).toContainText(part)
        await expect(result.locator('[data-os-optics-import-undo="2"]')).toBeVisible()
        await models.scrollIntoViewIfNeeded()
        await page.screenshot({ path: shotPath(`import-packaging-fault-${tag}`, testInfo.outputDir) })
        await page.context().close()
      }

      // Its undo stopped part way (the launcher's own record of that): the result says so and offers the undo again.
      writeFileSync(join(dir2, 'status.json'), JSON.stringify({ ...launcherFile('undo-stopped.status.json'), import_id: '2' }))
      for (const [locale, dict, scheme, tag] of [['en-US', startEn, 'light', 'en-light'], ['zh-CN', startZh, 'dark', 'zh-dark']] as const) {
        const page = await startPage(browser, rt, { locale, colorScheme: scheme })
        const result = page.locator('[data-os-optics-import-result]')
        await expect(result).toHaveAttribute('data-os-optics-import-result', 'failed', { timeout: 30_000 })
        await expect(result.locator('h3').first()).toHaveText(dict['res.undoStopped'])
        await expect(result.locator('[data-os-optics-import-error]')).toHaveText(dict['imp.err.rollback'])
        const undo = result.locator('[data-os-optics-import-undo="2"]')
        await expect(undo).toHaveText(dict['res.undo'])
        await page.screenshot({ path: shotPath(`import-undo-stopped-${tag}`, testInfo.outputDir) })
        if (tag === 'en-light') {
          await undo.click()
          await page.locator('[data-os-optics-confirm-go]').click()
          await expect(page.locator('[data-os-optics-import-pending]')).toHaveAttribute('data-os-optics-import-pending', 'rollback')
          expect(JSON.parse(readFileSync(requestFile(), 'utf8'))).toMatchObject({ action: 'rollback', import_id: '2' })
          await page.locator('[data-os-optics-import-withdraw]').click()
          await expect.poll(() => existsSync(requestFile())).toBe(false)
        }
        await page.context().close()
      }

      // Import 3 was stopped part way and undone at the next start: its own words, and the earlier import can be undone.
      mkdirSync(dir3, { recursive: true })
      writeFileSync(join(dir3, 'request.json'), JSON.stringify({ ...launcherFile('import-done.request.json'), source: older }))
      writeFileSync(join(dir3, 'status.json'), JSON.stringify({ ...launcherFile('import-interrupted.status.json'), import_id: '3' }))
      writeFileSync(join(dir2, 'status.json'), JSON.stringify({ ...launcherFile('import-done.status.json'), import_id: '2' }))
      for (const [locale, dict, scheme, tag] of [['en-US', startEn, 'light', 'en-light'], ['zh-CN', startZh, 'dark', 'zh-dark']] as const) {
        const page = await startPage(browser, rt, { locale, colorScheme: scheme })
        const result = page.locator('[data-os-optics-import-result]')
        await expect(result).toHaveAttribute('data-os-optics-import-id', '3', { timeout: 30_000 })
        await expect(result.locator('[data-os-optics-import-error]')).toHaveAttribute('data-os-optics-import-error', 'IMPORT_INTERRUPTED')
        await expect(result.locator('[data-os-optics-import-error]')).toHaveText(dict['imp.err.IMPORT_INTERRUPTED'])
        await expect(result.locator('[data-os-optics-import-undo="2"]')).toHaveText(dict['res.undoEarlier'])
        await page.screenshot({ path: shotPath(`import-interrupted-${tag}`, testInfo.outputDir) })
        await page.context().close()
      }

      // A request that a start before this runtime left pending (another OS Optics still used the folder): deferred.
      mkdirSync(join(requestFile(), '..'), { recursive: true })
      writeFileSync(requestFile(), JSON.stringify({
        schema: REQUEST_SCHEMA, v: 1, action: 'import', source: older, carry_conversations: true, lang: 'en', requested_at: '2020-01-01T00:00:00.000Z',
      }))
      for (const [locale, dict, scheme, tag] of [['en-US', startEn, 'light', 'en-light'], ['zh-CN', startZh, 'dark', 'zh-dark']] as const) {
        const page = await startPage(browser, rt, { locale, colorScheme: scheme })
        const pending = page.locator('[data-os-optics-import-pending]')
        await expect(pending).toHaveAttribute('data-os-optics-import-deferred', '', { timeout: 30_000 })
        await expect(pending).toContainText(dict['imp.err.IMPORT_DEFERRED'])
        await expect(pending).toContainText(dict['imp.deferredPortableHint'])
        await expect(pending).not.toContainText(dict['imp.pendingPortable'])
        await page.screenshot({ path: shotPath(`import-deferred-${tag}`, testInfo.outputDir) })
        await page.context().close()
      }
    } finally {
      rmSync(requestFile(), { force: true })
      rmSync(dir2, { recursive: true, force: true })
      rmSync(dir3, { recursive: true, force: true })
    }
  })
  test('a re-import after Undo continues the same conversations again, never as second copies', async ({ browser }, testInfo) => {
    const dir1 = join(dataDir, 'oso', 'i', '1')
    const recorded = JSON.parse(readFileSync(join(dir1, 'continued.json'), 'utf8')) as Record<string, string>
    const [original, child] = Object.entries(recorded)[0]!
    expect(continuationsOf(original)).toEqual([child])
    const report = JSON.parse(readFileSync(join(dir1, 'report.json'), 'utf8'))
    const status1 = readFileSync(join(dir1, 'status.json'), 'utf8')
    // The launcher undid import 1 (the continued conversation stays); the same folder is then imported again, and
    // the next import lists the same older conversation.
    writeFileSync(join(dir1, 'status.json'), JSON.stringify(launcherFile('undo-after-continuation.status.json')))
    const again = async (id: string): Promise<string | null> => {
      const dirN = join(dataDir, 'oso', 'i', id)
      mkdirSync(dirN, { recursive: true })
      writeFileSync(join(dirN, 'request.json'), JSON.stringify({ ...launcherFile('import-done.request.json'), source: older }))
      writeFileSync(join(dirN, 'report.json'), JSON.stringify(report))
      writeFileSync(join(dirN, 'status.json'), JSON.stringify({ ...launcherFile('import-done.status.json'), import_id: id }))
      const page = await startPage(browser, rt)
      const result = page.locator('[data-os-optics-import-result]')
      await expect(result).toHaveAttribute('data-os-optics-import-id', id, { timeout: 30_000 })
      const row = result.locator(`[data-os-optics-conversation="${original}"]`)
      await expect(row).toHaveAttribute('data-state', 'continued', { timeout: 60_000 })
      const shown = await row.locator('[data-os-optics-conversation-open]').getAttribute('data-os-optics-conversation-open')
      await page.screenshot({ path: shotPath(`import-reimport-${id}-en-light`, testInfo.outputDir) })
      await page.context().close()
      return shown
    }
    const hidden: string[] = []
    try {
      // Import 2: the earlier import's record names the child.
      expect(await again('2')).toBe(child)
      expect(continuationsOf(original), 'no second copy').toEqual([child])
      expect(JSON.parse(readFileSync(join(dataDir, 'oso', 'i', '2', 'continued.json'), 'utf8'))).toEqual({ [original]: child })
      // Import 3, with every earlier record gone: the runtime's own session index still knows the child.
      writeFileSync(join(dataDir, 'oso', 'i', '2', 'status.json'), JSON.stringify({ ...launcherFile('undo-after-continuation.status.json'), import_id: '2' }))
      for (const d of ['1', '2']) {
        const file = join(dataDir, 'oso', 'i', d, 'continued.json')
        writeFileSync(`${file}.hidden`, readFileSync(file))
        rmSync(file)
        hidden.push(file)
      }
      expect(await again('3')).toBe(child)
      expect(continuationsOf(original), 'no second copy').toEqual([child])
    } finally {
      for (const file of hidden) { writeFileSync(file, readFileSync(`${file}.hidden`)); rmSync(`${file}.hidden`) }
      for (const d of ['2', '3']) rmSync(join(dataDir, 'oso', 'i', d), { recursive: true, force: true })
      writeFileSync(join(dir1, 'status.json'), status1)
    }
  })
})
