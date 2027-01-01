/**
 * The workbench's production Viewer bridge with the real Kit Viewer in a real browser (issue #1, full B1):
 *
 * - two Sessions on two worktree branches of one workspace share that workspace's Kit Viewer: focusing each one
 *   sends the real Live page (`embed-bridge.js`) that Session's branch, working directory and conversation; the page
 *   shows that conversation's own case and echoes it, and the same iframe and document serve both (no reload);
 * - a node selection reaches the page with the focused Session's branch and working directory;
 * - the frame chain and the message source: the Viewer document is framed under the workbench's exact origin inside
 *   the sandboxed boundary, and a message that is not from the Viewer's own window is refused;
 * - read-only workbench access ("Browse all requirements", the Viewer's `workspace` scope): the page enters it and
 *   echoes it; from inside the framed Viewer every write method on its server is refused, it cannot open a window,
 *   and the workspace and its worktrees are byte for byte unchanged.
 *
 * The page is `test/support/kit-viewer-page.ts`: ViewerPool, ViewerFrames and the browser probe as the workbench wires
 * them, bundled here with esbuild and served from 127.0.0.1 (the Viewer's `--parent-origin`). Only the descriptor read
 * differs from the workbench: it asks this test's server for the workspace's `.os-optics/run/viewer.json`.
 *
 * Needs the Kit and the Engine (`OS_OPTICS_KIT_PYTHON`, `OS_OPTICS_KIT_PYTHONPATH`, `OS_OPTICS_KIT_PROJECT` as in
 * kit-viewer.test.ts), git, and Playwright's Chromium (`npx playwright install chromium`). Skips, saying why, without.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { chromium, type Frame, type Page } from '@playwright/test'
import { build } from 'esbuild'
import type { PageApi, PageView } from '../support/kit-viewer-page.ts'
import type { FocusTarget } from '../../src/client/viewer-pool.ts'

const PKG = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const PYTHON = process.env.OS_OPTICS_KIT_PYTHON ?? 'python3'
const env: NodeJS.ProcessEnv = { ...process.env, ...(process.env.OS_OPTICS_KIT_PYTHONPATH === undefined ? {} : { PYTHONPATH: process.env.OS_OPTICS_KIT_PYTHONPATH }) }
for (const name of ['DSH_OSO_ROOT_SESSION_ID', 'DSH_SESSION_ID', 'OS_OPTICS_KIT_LIVE_SESSION']) delete env[name]

function kit(args: string[]) {
  return spawnSync(PYTHON, ['-m', 'os_optics_kit', ...args], { env, encoding: 'utf8', timeout: 60_000 })
}

function projectFile(): string | undefined {
  if (process.env.OS_OPTICS_KIT_PROJECT !== undefined) return process.env.OS_OPTICS_KIT_PROJECT
  const where = spawnSync(PYTHON, ['-c', 'import os_optics_kit, pathlib; print(pathlib.Path(os_optics_kit.__file__).resolve().parents[2])'], { env, encoding: 'utf8' })
  if (where.status !== 0) return undefined
  const candidate = join(where.stdout.trim(), 'cases', 'detector-measurements', 'project.json')
  return existsSync(candidate) ? candidate : undefined
}

/** Why this test cannot run here, or undefined when it can. */
async function unavailable(): Promise<string | undefined> {
  const help = kit(['view', '--help'])
  if (help.error !== undefined) return `no Kit Python (${PYTHON}): ${help.error.message}`
  if (help.status !== 0) return 'os_optics_kit is not importable (set OS_OPTICS_KIT_PYTHONPATH)'
  if (!help.stdout.includes('--embed')) return 'this Kit has no `view --embed` (kit#143)'
  if (projectFile() === undefined) return 'no Project JSON to view (set OS_OPTICS_KIT_PROJECT)'
  const run = kit(['live', 'run', '--help'])
  if (run.status !== 0 || !run.stdout.includes('--session')) return 'this Kit does not record the publishing conversation (`live run --session`)'
  if (spawnSync(PYTHON, ['-c', 'import os_optics'], { env, encoding: 'utf8' }).status !== 0) return 'no OS Optics Engine for `live run` (os_optics is not importable)'
  if (spawnSync('git', ['--version'], { encoding: 'utf8' }).status !== 0) return 'no git for the worktrees'
  try {
    const browser = await chromium.launch()
    await browser.close()
  } catch (error) {
    return `no Playwright Chromium (npx playwright install chromium): ${String(error).split('\n')[0]}`
  }
  return undefined
}

const skip = await unavailable()

/** Every file under `dir` (but `.os-optics/run`, the descriptor's lock folder) and its hash. */
function contents(dir: string): Record<string, string> {
  const out: Record<string, string> = {}
  const walk = (d: string): void => {
    for (const name of readdirSync(d)) {
      const path = join(d, name)
      const rel = relative(dir, path).split('\\').join('/')
      if (rel === '.os-optics/run') continue
      const st = statSync(path)
      if (st.isDirectory()) walk(path)
      else out[rel] = createHash('sha256').update(readFileSync(path)).digest('hex')
    }
  }
  walk(dir)
  return out
}

async function until<T>(what: string, read: () => Promise<T>, ok: (value: T) => boolean, timeoutMs = 90_000): Promise<T> {
  const deadline = Date.now() + timeoutMs
  let last: T | undefined
  for (;;) {
    last = await read()
    if (ok(last)) return last
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}: ${JSON.stringify(last)}`)
    await new Promise(r => { setTimeout(r, 200) })
  }
}

async function stop(proc: ChildProcess): Promise<void> {
  if (proc.exitCode !== null) return
  const exited = new Promise(resolve => { proc.once('exit', resolve) })
  proc.kill('SIGTERM')
  const timer = setTimeout(() => { proc.kill('SIGKILL') }, 20_000)
  await exited
  clearTimeout(timer)
}

/** What the Live page's bridge passed to the page (the DOM event `os-optics:select`), recorded by the init script. */
interface PageSelect {
  readonly node_id: string | null
  readonly branch: string | null
  readonly context: string | null
  readonly session: string | null
  readonly design?: string | null
  readonly scope?: string | null
}

test('the real Kit Viewer follows two worktree branch Sessions of one workspace, and browsing it is read-only', { skip, timeout: 900_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'os-optics-kit-browser-'))
  const workspace = join(root, 'optics-repo')
  const channel = join(root, 'channel')
  const cleanup: (() => Promise<void> | void)[] = [() => { rmSync(root, { recursive: true, force: true }) }]
  try {
    // ---- one workspace (a git repository), two worktree branches ----
    mkdirSync(workspace)
    const git = (...args: string[]): void => {
      const done = spawnSync('git', ['-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'init.defaultBranch=main', ...args], { cwd: workspace, encoding: 'utf8' })
      assert.equal(done.status, 0, `git ${args.join(' ')}: ${done.stderr}`)
    }
    git('init', '-q')
    writeFileSync(join(workspace, 'README.md'), '# optics fixture repo\n')
    writeFileSync(join(workspace, '.gitignore'), '.os-optics/\n')
    git('add', '-A')
    git('commit', '-q', '-m', 'fixture')
    const worktreeA = join(root, 'optics-repo.worktrees', 'feature-a')
    const worktreeB = join(root, 'optics-repo.worktrees', 'feature-b')
    git('worktree', 'add', '-q', '-b', 'feature-a', worktreeA)
    git('worktree', 'add', '-q', '-b', 'feature-b', worktreeB)
    copyFileSync(projectFile()!, join(workspace, 'p.json'))

    // ---- each conversation publishes one case (the Engine runs for real) ----
    const liveEnv = { ...env, OS_OPTICS_KIT_LIVE_CHANNEL: channel }
    const publish = (out: string, caseId: string, session: string): void => {
      const done = spawnSync(PYTHON, ['-m', 'os_optics_kit', 'live', 'run', 'p.json', '--out-dir', out, '--case', caseId],
        { env: { ...liveEnv, DSH_SESSION_ID: session }, cwd: workspace, encoding: 'utf8', timeout: 300_000 })
      const line = done.stderr.split('\n').find(l => l.startsWith('{"live"'))
      assert.ok(line !== undefined, `no live line: ${done.stderr.slice(-2000)}`)
      assert.equal(JSON.parse(line).live.session, session)
    }
    publish('run-a', 'expansion', 'session-a')
    publish('run-b', 'relay', 'session-b')

    // ---- the workbench page on 127.0.0.1 ----
    const bundle = await build({
      absWorkingDir: PKG, entryPoints: ['test/support/kit-viewer-page.ts'], bundle: true, write: false,
      format: 'iife', platform: 'browser', target: 'chrome120', legalComments: 'none',
    })
    const script = bundle.outputFiles?.[0]?.text
    assert.ok(script !== undefined, 'esbuild produced the page bundle')
    const descriptorFile = join(workspace, '.os-optics', 'run', 'viewer.json')
    const server: Server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1')
      if (url.pathname === '/') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
        res.end('<!doctype html><html><head><meta charset="utf-8"><title>OS Optics workbench (bridge test)</title>'
          + '<style>iframe{width:960px;height:640px;border:0}</style></head><body><script src="/bundle.js"></script></body></html>')
      } else if (url.pathname === '/bundle.js') {
        res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' })
        res.end(script)
      } else if (url.pathname === '/descriptor' && url.searchParams.get('workspace') === workspace && existsSync(descriptorFile)) {
        res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' })
        res.end(readFileSync(descriptorFile))
      } else {
        res.writeHead(404).end()
      }
    })
    await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
    cleanup.push(() => new Promise<void>((resolve) => { server.close(() => { resolve() }); server.closeAllConnections() }))
    const parentOrigin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`

    // ---- the real Kit Viewer for that workspace, framed only by that page ----
    const proc = spawn(PYTHON, ['-m', 'os_optics_kit', 'view', 'p.json', '--live', '--no-open', '--embed', '--parent-origin', parentOrigin],
      { env: liveEnv, cwd: workspace, stdio: ['ignore', 'pipe', 'pipe'] })
    cleanup.push(() => stop(proc))
    let stderr = ''
    proc.stderr!.on('data', (d) => { stderr += String(d) })
    const ready = await new Promise<Record<string, any>>((resolve, reject) => {
      const timer = setTimeout(() => { reject(new Error(`viewer did not start: ${stderr.slice(-2000)}`)) }, 90_000)
      createInterface({ input: proc.stdout! }).once('line', (line) => { clearTimeout(timer); resolve(JSON.parse(line)) })
      proc.once('exit', (code) => { clearTimeout(timer); reject(new Error(`viewer exited ${code}: ${stderr.slice(-2000)}`)) })
    })
    const descriptor = JSON.parse(readFileSync(descriptorFile, 'utf8')) as { url: string; origin: string; instance_id: string; workspace: string }
    assert.equal(descriptor.url, ready.url)
    const viewerOrigin = descriptor.origin

    const browser = await chromium.launch()
    cleanup.push(() => browser.close())
    const context = await browser.newContext()
    // In every document of the Viewer's origin: record what its bridge hands the page.
    await context.addInitScript((origin: string) => {
      if (location.origin !== origin) return
      const w = window as unknown as { __h1Selects: unknown[] }
      w.__h1Selects = []
      window.addEventListener('os-optics:select', (event) => { w.__h1Selects.push(JSON.parse(JSON.stringify((event as CustomEvent).detail))) })
    }, viewerOrigin)
    const page: Page = await context.newPage()
    await page.goto(`${parentOrigin}/`)

    const view = (): Promise<PageView> => page.evaluate(() => (window as unknown as { __wb: PageApi }).__wb.view())
    const focus = (target: FocusTarget | undefined): Promise<void> => page.evaluate((t) => { (window as unknown as { __wb: PageApi }).__wb.focus(t) }, target)
    const viewerFrame = (): Frame | undefined => page.frames().find(f => f.url().startsWith(`${viewerOrigin}/`) && f.parentFrame()?.url() === 'about:srcdoc')
    const selects = async (): Promise<PageSelect[]> => {
      const frame = viewerFrame()
      return frame === undefined ? [] : frame.evaluate(() => (window as unknown as { __h1Selects?: PageSelect[] }).__h1Selects ?? [])
    }
    const lastFor = (all: PageSelect[], session: string): PageSelect | undefined => all.filter(s => s.session === session).at(-1)

    const sessionA: FocusTarget = { sessionId: 'session-a', workspacePath: workspace, workspaceName: 'optics-repo', workingDirectory: worktreeA, branch: 'feature-a' }
    const sessionB: FocusTarget = { sessionId: 'session-b', workspacePath: workspace, workspaceName: 'optics-repo', workingDirectory: worktreeB, branch: 'feature-b' }

    // ---- Session A on feature-a ----
    await focus(sessionA)
    const a = await until('session A connected and its own case echoed', view,
      v => v.state === 'connected' && v.selectionDetail?.scope === 'own' && v.selectionDetail.case === 'expansion')
    assert.equal(a.entries.length, 1)
    assert.equal(a.visibleUrl, descriptor.url)
    assert.equal(a.entries[0]!.authed, true)
    assert.equal(a.entries[0]!.verifiedInstanceId, descriptor.instance_id, 'the HMAC proof named this instance')
    assert.equal(a.entries[0]!.page, 'live')
    assert.ok(a.entries[0]!.capabilities.includes('scope'), JSON.stringify(a.entries[0]!.capabilities))
    const toA = await until('the page got session A\'s context', selects, s => lastFor(s, 'session-a') !== undefined)
    assert.deepEqual(
      (({ branch, context, node_id }) => ({ branch, context, node_id }))(lastFor(toA, 'session-a')!),
      { branch: 'feature-a', context: worktreeA, node_id: null })
    // The workbench offers Browse all requirements only to a Viewer with design-scope (Workbench.tsx canBrowse).
    assert.ok(a.entries[0]!.capabilities.includes('design-scope'), `no design-scope: ${JSON.stringify(a.entries[0]!.capabilities)}`)
    assert.deepEqual((({ design, scope }) => ({ design, scope }))(lastFor(toA, 'session-a')!), { design: null, scope: 'conversation' })
    // The frame chain: the Viewer document under the page's exact origin (its boundary, then the page), sandboxed.
    const frame = viewerFrame()!
    assert.equal(await frame.evaluate(() => location.origin), viewerOrigin)
    assert.deepEqual(await frame.evaluate(() => [...location.ancestorOrigins]), [parentOrigin, parentOrigin])
    assert.deepEqual(await page.evaluate(() => {
      const boundary = document.querySelector<HTMLIFrameElement>('iframe[data-os-optics-pool-frame]')
      return [boundary?.getAttribute('sandbox'), boundary?.contentDocument?.querySelector('iframe')?.getAttribute('sandbox')]
    }), ['allow-scripts allow-same-origin', 'allow-scripts allow-same-origin'])
    // Mark this Viewer document and its boundary, to recognize them after the focus moves.
    await frame.evaluate(() => { (window as unknown as { __h1Document: string }).__h1Document = 'first' })
    await page.evaluate(() => { (window as unknown as { __h1Boundary: Element | null }).__h1Boundary = document.querySelector('iframe[data-os-optics-pool-frame]') })

    // ---- Session B on feature-b: same Viewer URL, same iframe, its own context ----
    await focus(sessionB)
    const b = await until('session B connected and its own case echoed', view,
      v => v.state === 'connected' && v.selectionDetail?.scope === 'own' && v.selectionDetail.case === 'relay')
    assert.notEqual(b.contextId, a.contextId)
    assert.equal(b.entries.length, 1, 'branch Sessions of one workspace share its Viewer')
    assert.equal(b.entries[0]!.frameKey, a.entries[0]!.frameKey, 'not remounted')
    const toB = await until('the page got session B\'s context', selects, s => lastFor(s, 'session-b') !== undefined)
    assert.deepEqual(
      (({ branch, context }) => ({ branch, context }))(lastFor(toB, 'session-b')!),
      { branch: 'feature-b', context: worktreeB })
    assert.equal(viewerFrame(), frame, 'the same Viewer frame')
    assert.equal(await frame.evaluate(() => (window as unknown as { __h1Document?: string }).__h1Document), 'first', 'the same Viewer document')
    assert.equal(await page.evaluate(() => (window as unknown as { __h1Boundary: Element | null }).__h1Boundary === document.querySelector('iframe[data-os-optics-pool-frame]')), true)

    // ---- a node selection carries the focused Session's branch and working directory ----
    const nodeId = createHash('sha256').update('kit-viewer-browser node').digest('hex')
    assert.equal(await page.evaluate((id) => (window as unknown as { __wb: PageApi }).__wb.selectNode(id), nodeId), true)
    const node = await until('the page got the node selection', selects, s => s.some(x => x.node_id === nodeId))
    assert.deepEqual(
      (({ branch, context }) => ({ branch, context }))(node.find(x => x.node_id === nodeId)!),
      { branch: 'feature-b', context: worktreeB })

    // ---- only the Viewer's own window speaks for it ----
    const before = await view()
    await page.evaluate((instance) => {
      const forged = { type: 'os-optics.selection', v: 1, instance_id: instance, page: 'live', case: 'forged', scope: 'waiting' }
      document.querySelector<HTMLIFrameElement>('iframe[data-os-optics-pool-frame]')?.contentWindow?.postMessage(forged, '*')
      window.postMessage(forged, '*')
    }, descriptor.instance_id)
    const refused = await until('both forged selections refused', view, v => (v.rejected['wrong-source'] ?? 0) >= (before.rejected['wrong-source'] ?? 0) + 2, 10_000)
    assert.deepEqual(refused.selectionDetail, before.selectionDetail, 'a forged selection changes nothing')

    // ---- back to Session A: its context again, in the same document ----
    await focus(sessionA)
    await until('session A again', view, v => v.state === 'connected' && v.selectionDetail?.case === 'expansion' && v.selectionDetail.scope === 'own')
    const again = await selects()
    assert.equal(lastFor(again, 'session-a')?.branch, 'feature-a')
    assert.equal(again.at(-1)?.session, 'session-a', 'the newest select names the focused Session')
    assert.equal(await frame.evaluate(() => (window as unknown as { __h1Document?: string }).__h1Document), 'first')

    // ---- read-only workbench access: Browse all requirements (the Viewer's workspace scope) ----
    {
      const files = [workspace, worktreeA, worktreeB].map(contents)
      await focus({ ...sessionA, scope: 'workspace' })
      await until('the Viewer browses the workspace', view, v => v.state === 'connected' && v.selectionDetail?.scope === 'workspace')
      assert.equal((await selects()).at(-1)?.scope, 'workspace')
      const writes = await frame.evaluate(async (paths) => {
        const out: { method: string; path: string; status: number; code: string | null }[] = []
        for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
          for (const path of paths) {
            const response = await fetch(path, { method, body: method === 'DELETE' ? null : '{"title":"changed"}', headers: { 'content-type': 'application/json' } })
            let code: string | null = null
            try { code = ((await response.json()) as { error?: { code?: string } }).error?.code ?? null } catch { /* not JSON */ }
            out.push({ method, path, status: response.status, code })
          }
        }
        return out
      }, ['/', '/api/live/state', '/api/embed/proof', '/api/embed/config', '/api/health'])
      assert.equal(writes.length, 20)
      assert.deepEqual(writes.filter(w => w.status !== 405 || w.code !== 'METHOD_NOT_ALLOWED'), [], 'the framed Viewer cannot write')
      assert.equal(await frame.evaluate(() => window.open('about:blank') === null), true, 'the framed Viewer opens no window')
      // Leaving the browse returns to the conversation's own case.
      await focus(sessionA)
      await until('session A after browsing', view, v => v.state === 'connected' && v.selectionDetail?.scope === 'own' && v.selectionDetail.case === 'expansion')
      assert.deepEqual([workspace, worktreeA, worktreeB].map(contents), files, 'browsing changed no file of the workspace or its worktrees')
    }
    assert.equal(proc.exitCode, null, `the Viewer is still serving: ${stderr.slice(-2000)}`)
  } finally {
    for (const step of cleanup.reverse()) await step()
  }
})

test('the real Kit Viewer in a process of its own keeps its connection when it answers a proof renewal late (os-optics-agent#146)', { skip, timeout: 300_000 }, async () => {
  // The Kit asks for an origin-keyed process (Origin-Agent-Cluster), so a busy Viewer no longer freezes the workbench
  // page: the pool keeps running while the Viewer's document cannot answer. On a CPU-starved machine (software GL in
  // CI) that made the pool refuse a connected Viewer (auth-timeout) on a single refresh proof answered after 5 s. Here
  // the Viewer's own thread is held busy right after it proved itself, so that its next refresh is answered late.
  const root = mkdtempSync(join(tmpdir(), 'os-optics-kit-late-'))
  const workspace = join(root, 'optics-repo')
  const cleanup: (() => Promise<void> | void)[] = [() => { rmSync(root, { recursive: true, force: true }) }]
  try {
    mkdirSync(workspace)
    copyFileSync(projectFile()!, join(workspace, 'p.json'))
    const bundle = await build({
      absWorkingDir: PKG, entryPoints: ['test/support/kit-viewer-page.ts'], bundle: true, write: false,
      format: 'iife', platform: 'browser', target: 'chrome120', legalComments: 'none',
    })
    const script = bundle.outputFiles?.[0]?.text
    assert.ok(script !== undefined, 'esbuild produced the page bundle')
    const descriptorFile = join(workspace, '.os-optics', 'run', 'viewer.json')
    const server: Server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1')
      if (url.pathname === '/') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
        res.end('<!doctype html><html><head><meta charset="utf-8"><title>OS Optics workbench (late proof)</title>'
          + '<style>iframe{width:960px;height:640px;border:0}</style></head><body><script src="/bundle.js"></script></body></html>')
      } else if (url.pathname === '/bundle.js') {
        res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' })
        res.end(script)
      } else if (url.pathname === '/descriptor' && url.searchParams.get('workspace') === workspace && existsSync(descriptorFile)) {
        res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' })
        res.end(readFileSync(descriptorFile))
      } else {
        res.writeHead(404).end()
      }
    })
    await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
    cleanup.push(() => new Promise<void>((resolve) => { server.close(() => { resolve() }); server.closeAllConnections() }))
    const parentOrigin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`

    const proc = spawn(PYTHON, ['-m', 'os_optics_kit', 'view', 'p.json', '--live', '--no-open', '--embed', '--parent-origin', parentOrigin],
      { env: { ...env, OS_OPTICS_KIT_LIVE_CHANNEL: join(root, 'channel') }, cwd: workspace, stdio: ['ignore', 'pipe', 'pipe'] })
    cleanup.push(() => stop(proc))
    let stderr = ''
    proc.stderr!.on('data', (d) => { stderr += String(d) })
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => { reject(new Error(`viewer did not start: ${stderr.slice(-2000)}`)) }, 90_000)
      createInterface({ input: proc.stdout! }).once('line', () => { clearTimeout(timer); resolve() })
      proc.once('exit', (code) => { clearTimeout(timer); reject(new Error(`viewer exited ${code}: ${stderr.slice(-2000)}`)) })
    })
    const descriptor = JSON.parse(readFileSync(descriptorFile, 'utf8')) as { url: string; origin: string; instance_id: string }

    const browser = await chromium.launch()
    cleanup.push(() => browser.close())
    const page: Page = await (await browser.newContext()).newPage()
    await page.goto(`${parentOrigin}/`)
    const view = (): Promise<PageView> => page.evaluate(() => (window as unknown as { __wb: PageApi }).__wb.view())
    await page.evaluate((t) => { (window as unknown as { __wb: PageApi }).__wb.focus(t) },
      { sessionId: 'session-late', workspacePath: workspace, workspaceName: 'optics-repo', workingDirectory: workspace } satisfies FocusTarget)
    const first = await until('the Viewer connected', view, v => v.state === 'connected' && v.entries[0]?.authed === true)
    assert.equal(first.entries[0]!.verifiedInstanceId, descriptor.instance_id)
    const frame = page.frames().find(f => f.url().startsWith(`${descriptor.origin}/`) && f.parentFrame()?.url() === 'about:srcdoc')
    assert.ok(frame !== undefined, 'the Viewer frame')
    assert.equal(await frame.evaluate(() => window.originAgentCluster), true, 'the Viewer document is origin-keyed (the Kit\'s Origin-Agent-Cluster)')

    // Right after its next authentication (a refresh proof, at most PROOF_TTL_MS / 2 from now), the Viewer's own thread
    // is busy for BUSY_MS: the refresh after that one (asked ~5-7 s later) is answered ~6-8 s after it was asked, past
    // the 5 s challenge bound and within the 10 s ready timeout.
    const BUSY_MS = 13_000
    await frame.evaluate((ms) => {
      window.addEventListener('os-optics:authenticated', () => {
        setTimeout(() => {
          const end = Date.now() + ms
          while (Date.now() < end) { /* a starved Viewer process */ }
        }, 0)
      }, { once: true })
    }, BUSY_MS)
    // Watched from the workbench page only (the busy frame cannot answer an evaluate): the busy spell starts within
    // PROOF_TTL_MS / 2 and its late proof comes within about 3 s of its end.
    const states: string[] = []
    let slowest = 0
    const watchUntil = Date.now() + 5000 + BUSY_MS + 4000
    while (Date.now() < watchUntil) {
      const t0 = Date.now()
      const v = await view()
      slowest = Math.max(slowest, Date.now() - t0)
      states.push(v.refusal === undefined ? v.state : `${v.state}:${v.refusal.reason}`)
      await new Promise(r => { setTimeout(r, 250) })
    }
    assert.ok(slowest < 2000, `the workbench page answered within 2 s while the Viewer was busy (its own process): slowest ${slowest} ms`)
    assert.deepEqual([...new Set(states)], ['connected'], `the Viewer stayed connected, never refused: ${states.join(' ')}`)
    const after = await until('the late refresh proof kept', view, v => v.lateProofs >= 1 && v.state === 'connected', 15_000)
    assert.equal(after.entries[0]!.frameKey, first.entries[0]!.frameKey, 'not reloaded')
    assert.equal(after.entries[0]!.loadSeq, first.entries[0]!.loadSeq, 'the same document')
    assert.equal(after.entries[0]!.authed, true)
    assert.equal(after.rejected['bad-proof'] ?? 0, 0)
    // Messages flow again.
    await until('a node selection sent', () => page.evaluate(() => (window as unknown as { __wb: PageApi }).__wb.selectNode('late-node')), ok => ok, 15_000)
    assert.equal(proc.exitCode, null, `the Viewer is still serving: ${stderr.slice(-2000)}`)
  } finally {
    for (const step of cleanup.reverse()) await step()
  }
})
