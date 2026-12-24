/**
 * After Undo import, against the real runtime: what the result panel says about what the undo kept (wave-3 verification
 * NEW-2 and NEW-3).
 *
 * - A conversation continued here that ran on a model route the import had added: the undo removed that route, so its
 *   next message would fail ("no adapter registered", "Select model" in the chat box). The plugin Host sets it to the
 *   model for new chats through the runtime's own Agent model, and the panel says so, with the conversation to open;
 *   the conversation then answers on that model.
 * - Counts in the singular and plural ("1 other file"), and a Live design the user went on with, said in words as
 *   kept because it was continued (the raw path only under "Which files").
 *
 * The undo's records are the launcher's (test/fixtures/launcher-import) with this runtime's conversation and routes;
 * the route the undo removes is taken out of the runtime's settings the way the Models page deletes one. Models are
 * the mock's.
 */
import { test, expect, type Browser, type Page } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openWorkbench, startRuntime, type Runtime } from './support.ts'
import { fill, startEn, startZh } from '../../src/client/start-locales.ts'
import { UNDO_MODELS_FILE } from '../../src/import-contract.ts'

const LAUNCHER = join(import.meta.dirname, '..', 'fixtures', 'launcher-import')
const launcherFile = (name: string): any => JSON.parse(readFileSync(join(LAUNCHER, name), 'utf8'))
const MODEL = 'os-optics-mock-model'
/** The route the import brought (and the undo removed), and the model for new chats here. */
const BROUGHT = 'probe-notools'
const HERE = 'probe-ok'
const ORIGINAL = 'session-0ld00c1'
const LIVE_DESIGN = 'older-live'

function shotPath(name: string, fallback: string): string {
  const dir = process.env.OS_OPTICS_HO_EVIDENCE ?? fallback
  mkdirSync(dir, { recursive: true })
  return join(dir, `${name}.png`)
}

async function startPage(browser: Browser, rt: Runtime, o: { locale: string; colorScheme: 'light' | 'dark' }): Promise<Page> {
  const context = await browser.newContext({ locale: o.locale, colorScheme: o.colorScheme, viewport: { width: 1280, height: 792 } })
  const page = await context.newPage()
  await openWorkbench(page, rt, { viewer: 'any' })
  return page
}

/** The model a conversation uses for its next step (its `modelSelection` projection). */
async function nextModel(rt: Runtime, sessionId: string): Promise<{ provider?: string; model?: string } | undefined> {
  const p = await rt.api('session', 'projections', { sessionId }) as { values?: { modelSelection?: { next?: unknown; pending?: unknown; lastUsed?: unknown } } } | null
  const v = p?.values?.modelSelection
  return (v?.next ?? v?.pending ?? v?.lastUsed) as { provider?: string; model?: string } | undefined
}

test.describe('undo result: the conversations and files it kept', () => {
  test.describe.configure({ mode: 'serial' })
  let rt: Runtime
  let scratch: string
  let dir: string
  let child: string

  test.beforeAll(async () => {
    scratch = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'oso-undo-conv-'))
    const dataDir = join(scratch, 'here', 'data')
    dir = join(dataDir, 'oso', 'i', '1')
    mkdirSync(dir, { recursive: true })
    rt = await startRuntime('undo-conversations', {
      modelRoute: false, probes: ['ok', 'notools'],
      profileRows: `- id: agent-default-model\n  config:\n    provider: ${HERE}\n    model: ${MODEL}\n`,
      env: { OS_OPTICS_DATA_DIR: dataDir, OS_OPTICS_SHELL: 'portable' },
    })
    // The conversation continued here: it ran on the route the import brought.
    child = (await rt.api('session', 'create', { workspaceId: rt.registration.workspace.workspaceId })).sessionId
    await rt.api('session', 'selectModel', { sessionId: child, provider: BROUGHT, model: MODEL })
    await rt.api('session', 'prompt', { requestId: randomUUID(), sessionId: child, mode: 'queue', content: [{ type: 'text', text: 'Hello.' }] })
    await rt.waitForTrace(child, r => r.some(x => x.type === 'turn/end'), { timeoutMs: 60_000 })
    expect((await nextModel(rt, child))?.provider).toBe(BROUGHT)
    // Choosing a model in a chat also makes it the default for new chats; the undo put this folder's own back.
    await expect.poll(async () => {
      await rt.api('settings', 'update', undefined, { args: { ns: 'agent-default-model', patch: { provider: HERE, model: MODEL } } })
      const view = await rt.api('settings', 'describe', undefined, { args: {} }) as { namespaces: { ns: string; value?: { provider?: string } }[] }
      return view.namespaces.find(n => n.ns === 'agent-default-model')?.value?.provider
    }, { timeout: 30_000 }).toBe(HERE)
    // The undo took the route out.
    await rt.api('settings', 'mutate', undefined, { args: { ns: 'llm-pi-ai', ops: [{ op: 'unset', path: ['providers', BROUGHT] }] } })
    await expect.poll(async () => {
      const catalog = await rt.api('models', 'catalog') as { groups: { id: string }[] }
      return catalog.groups.map(g => g.id)
    }, { timeout: 30_000 }).not.toContain(BROUGHT)

    // The launcher's records of the import and of its undo.
    const report = launcherFile('import-done.report.json')
    writeFileSync(join(dir, 'request.json'), JSON.stringify(launcherFile('import-done.request.json')))
    writeFileSync(join(dir, 'report.json'), JSON.stringify({
      ...report, status: 'rolled-back',
      sessions: [{ id: ORIGINAL, title: 'Beam expander', created_at: '2026-12-15T21:07:17.204Z', cwd: '/older/data/workspace', messages: 3 }],
      providers: { ...report.providers, routes: [{ id: BROUGHT, result: 'added', api_key_env: null }, { id: HERE, result: 'identical', api_key_env: null }] },
      default_model: { kept: { provider: HERE, model: MODEL }, older: { provider: BROUGHT, model: MODEL }, older_usable: true },
    }))
    writeFileSync(join(dir, 'continued.json'), JSON.stringify({ [ORIGINAL]: child }))
    writeFileSync(join(dir, 'status.json'), JSON.stringify({
      ...launcherFile('undo-after-continuation.status.json'),
      kept_changed: [
        { path: 'dsh/storages/workspace.json', aside: 'r/dsh/storages/workspace.json' },
        { path: 'workspace/notes/bench.md', aside: 'r/workspace/notes/bench.md' },
        { path: `workspace/.os-optics/live/designs/${LIVE_DESIGN}`, aside: null },
      ],
      default_model_restored: null,
    }))
  })
  test.afterAll(async () => {
    await rt?.stop()
    if (scratch !== undefined) rmSync(scratch, { recursive: true, force: true })
  })

  test('a kept conversation on a route the undo removed is named, with a way to open it and choose a model', async ({ browser }, testInfo) => {
    const page = await startPage(browser, rt, { locale: 'en-US', colorScheme: 'light' })
    const result = page.locator('[data-os-optics-start] [data-os-optics-import-result]')
    await expect(result).toHaveAttribute('data-os-optics-import-result', 'rolled-back', { timeout: 30_000 })
    const block = result.locator('[data-os-optics-undo-conv-models="choose"]')
    await expect(block).toBeVisible({ timeout: 30_000 })
    // In words: which route went, and that the user chooses a model; the conversation by its title.
    await expect(block).toContainText(startEn['res.undoConvModelChoose'].split('{routes}')[0]!)
    // The removed route has no display name left: its id.
    await expect(block).toContainText(BROUGHT)
    await expect(block.locator(`[data-os-optics-undo-conv-model="${child}"]`)).toContainText('Beam expander')
    await expect(block).not.toContainText('NO_ADAPTER')
    // The model for new chats works here: one click sets this conversation to it, and nothing does so by itself.
    const use = block.locator(`[data-os-optics-undo-conv-use="${child}"]`)
    await expect(use).toContainText(MODEL)
    await block.scrollIntoViewIfNeeded()
    await page.screenshot({ path: shotPath('undo-conversation-model-choose-en-light', testInfo.outputDir) })
    // The Host recorded it once, and left the conversation's own model alone.
    const record = JSON.parse(readFileSync(join(dir, UNDO_MODELS_FILE), 'utf8')) as { conversations: { child: string; state: string }[] }
    expect(record.conversations).toEqual([expect.objectContaining({ child, state: 'choose', from: { provider: BROUGHT, model: MODEL } })])
    expect(await nextModel(rt, child)).toEqual(expect.objectContaining({ provider: BROUGHT, model: MODEL }))
    // Open it from the panel.
    await block.locator(`[data-os-optics-undo-conv-open="${child}"]`).click()
    await expect(page.locator('[data-os-optics-workbench]')).toHaveAttribute('data-session-id', child, { timeout: 30_000 })
    await page.context().close()
  })

  test('the user sets a kept conversation to the model for new chats from the result, and the next message goes to that model', async ({ browser }, testInfo) => {
    const page = await startPage(browser, rt, { locale: 'zh-CN', colorScheme: 'dark' })
    // The page before left the Start view for the conversation; the default works, so it is opened from the header.
    const start = page.locator('[data-os-optics-start]')
    if (!await start.isVisible()) await page.locator('[data-os-optics-start-toggle]').click()
    const block = start.locator('[data-os-optics-undo-conv-models="choose"]')
    await block.locator(`[data-os-optics-undo-conv-use="${child}"]`).click()
    const row = block.locator(`[data-os-optics-undo-conv-model="${child}"]`)
    await expect(row.locator('[data-os-optics-undo-conv-now]')).toContainText(MODEL)
    await expect(block).toContainText(startZh['res.undoConvModelDone'].split('{routes}')[1]!)
    await expect(row.locator('[data-os-optics-undo-conv-use]')).toHaveCount(0)
    await block.scrollIntoViewIfNeeded()
    await page.screenshot({ path: shotPath('undo-conversation-model-set-zh-dark', testInfo.outputDir) })
    expect(await nextModel(rt, child)).toEqual(expect.objectContaining({ provider: HERE, model: MODEL }))
    // Setting it sent nothing: the conversation still has its one turn. The next message goes to the new model.
    expect((await rt.sessionTrace(child)).filter((x: any) => x.type === 'turn/start')).toHaveLength(1)
    await rt.api('session', 'prompt', { requestId: randomUUID(), sessionId: child, mode: 'queue', content: [{ type: 'text', text: 'And now?' }] })
    await rt.waitForTrace(child, r => r.some((x: any) => x.type === 'assistant/message' && x.data?.message?.source?.provider === HERE), { timeoutMs: 60_000 })
    // This mock route answers every request with a tool call: stop the turn.
    await rt.api('session', 'cancel', { sessionId: child })
    await page.context().close()
  })

  test('what the undo kept is said in words: one other file, and the Live design kept because it was continued', async ({ browser }, testInfo) => {
    for (const [locale, dict, scheme, tag] of [['en-US', startEn, 'light', 'en-light'], ['zh-CN', startZh, 'dark', 'zh-dark']] as const) {
      const page = await startPage(browser, rt, { locale, colorScheme: scheme })
      const result = page.locator('[data-os-optics-start] [data-os-optics-import-result]')
      await expect(result).toHaveAttribute('data-os-optics-import-result', 'rolled-back', { timeout: 30_000 })
      const kept = result.locator('[data-os-optics-kept-changed]')
      const files = kept.locator('[data-os-optics-kept-files-text]')
      await expect(files).toContainText(dict['res.keptWorkspaceList'])
      await expect(files).toContainText(fill(dict['res.keptOther.one'], { n: 1 }))
      if (locale === 'en-US') await expect(files).not.toContainText('1 other files')
      await expect(files, 'the Live design is not counted among the files').not.toContainText(fill(dict['res.keptOther.other'], { n: 2 }))
      const live = kept.locator('[data-os-optics-kept-live]')
      await expect(live).toHaveText(fill(dict['res.keptLive.one'], { list: `“${LIVE_DESIGN}”` }))
      // The raw paths only behind "Which files".
      const details = kept.locator('[data-os-optics-kept-files]')
      await expect(details.locator('code').filter({ hasText: `live/designs/${LIVE_DESIGN}` })).toBeHidden()
      await expect(result.locator('[data-os-optics-undo-conv-models="choose"]')).toContainText(dict['res.undoConvModelChoose'].split('{routes}')[0]!)
      await kept.scrollIntoViewIfNeeded()
      await page.screenshot({ path: shotPath(`undo-kept-in-words-${tag}`, testInfo.outputDir) })
      await page.context().close()
    }
    expect(existsSync(join(dir, UNDO_MODELS_FILE))).toBe(true)
  })
})
