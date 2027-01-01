/** Runs the real one-shot driver on a private profile with the scripted loopback model. */
import type { TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import { readFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathWith, WINDOWS } from './agent-shell.ts'
import { packagedRoot } from './packaged-kit.ts'
// @ts-expect-error -- plain ESM harness without declarations
import { compositionOverlays, DSH_BIN, listSessionHeaders, PKG_DIR, profilePatch, readJsonl } from '../harness/runtime.mjs'
// @ts-expect-error -- plain ESM mock
import { startMockModel } from '../fixtures/mock-model/server.mjs'

const shim = join(PKG_DIR, 'test/fixtures/kit-shim')
export type Row = { [key: string]: any }
type Options = { trial?: string; resume?: string; lan?: boolean; stdin?: boolean; plain?: boolean; legacy?: boolean
  /** A run manifest file for `OS_OPTICS_RUN_MANIFEST`. */
  manifest?: string
  history?: string
  /** Gets the started process, so a test can end it. */
  started?: (proc: ChildProcess) => void }

export async function fixture(t: TestContext, { rows = '', patch = text => text, kit }: {
  /** A folder with a real `os-optics-kit` and its `python3`, in place of the shim. */ kit?: string
  /** Extra rows of the private profile. */ rows?: string
  /** Changes the rest of the private profile. */ patch?: (text: string) => string } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'oso-cli-'))
  const home = join(root, 'private')
  const workspace = join(root, 'workspace')
  const profile = join(home, 'profiles/headless')
  const mock = await startMockModel()
  t.after(async () => {
    await mock.stop()
    rmSync(root, { recursive: true, force: true, maxRetries: 4 })
  })
  for (const folder of [workspace, profile, join(root, 'tmp'), join(root, 'data')]) mkdirSync(folder, { recursive: true })
  // The source fixture has no packaged DSH base. Compose the same product defaults below profile overrides.
  const defaults = readFileSync(join(PKG_DIR, '../../dsh/composition/os-optics-defaults.patch.yml'), 'utf8')
  writeFileSync(join(profile, 'cordis.patch.yml'), defaults + patch(profilePatch(mock.baseURL, { gui: false })) + rows)
  const base = {
    HOME: root, USERPROFILE: root, DSH_HOME: home, DSH_AGENTS_HOME: join(root, 'agents'),
    OS_OPTICS_DATA_DIR: join(root, 'data'), OS_OPTICS_MOCK_API_KEY: 'test-only',
    DSH_TELEMETRY_DISABLED: '1', DSH_TELEMETRY_MODE: 'DISABLED', TMPDIR: join(root, 'tmp'),
    TEMP: join(root, 'tmp'), TMP: join(root, 'tmp'), TERM: 'dumb', NO_COLOR: '1', LANG: 'C.UTF-8',
    PATH: pathWith(kit ?? shim),
    // Keep the private home, but let real Kit runs use the configured offline catalog.
    ...(kit === undefined ? {} : {
      OPENSCI_CATALOG_DIR: process.env.OPENSCI_CATALOG_DIR,
      OPENSCI_CATALOG_CHECK_INTERVAL: process.env.OPENSCI_CATALOG_CHECK_INTERVAL,
    }),
    OS_OPTICS_ROOT: kit === undefined ? packagedRoot(join(root, 'packaged')) : dirname(kit),
    ...(WINDOWS ? { SystemRoot: process.env.SystemRoot, ComSpec: process.env.ComSpec, PATHEXT: process.env.PATHEXT,
      LOCALAPPDATA: join(root, 'local'), APPDATA: join(root, 'appdata') } : {}),
  }
  async function run(task: string, { trial, resume, lan, stdin, plain, legacy, manifest, history, started }: Options = {}) {
    const before = mock.requests().length
    const patches = compositionOverlays(['common', ...legacy ? [] : ['headless'], ...lan ? ['lanOnly'] : []])
    const args = [DSH_BIN, '--profile', 'headless', ...patches.flatMap((p: string) => ['--patch', p]),
      ...plain ? [] : ['--json'], ...resume ? ['--session-id', resume] : [], stdin ? '-' : task]
    const env = { ...base, OS_OPTICS_FAREMA: trial, OS_OPTICS_RUN_MANIFEST: manifest, OS_OPTICS_RUN_HISTORY: history }
    const proc = spawn(process.execPath, args, { cwd: workspace, env, timeout: 120_000 })
    started?.(proc)
    let stdout = ''
    let stderr = ''
    proc.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk })
    proc.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk })
    proc.stdin.end(stdin ? task : '')
    const code = await new Promise<number | null>((resolve, reject) => {
      proc.on('error', reject)
      proc.on('close', resolve)
    })
    assert.ok(!existsSync(join(home, 'profiles/web')), 'never initializes the workbench')
    const events: Row[] = plain ? [] : stdout.trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
    const id: string | undefined = events.find(event => event.type === 'session')?.sessionId
    const logs: Row[] = listSessionHeaders(join(home, 'sessions'))
    const session = logs.find(({ header }) => header.id === id)
    const trace: Row[] = session ? readJsonl(session.file) : []
    const children: Row[] = logs.filter(({ header }) => header.parentSession === id && id !== undefined)
    const requests: Row[] = mock.requests().slice(before)
    const diagnostic = stderr + '\n' + stdout.slice(-1000)
    const ok = () => {
      assert.equal(code, 0, diagnostic)
      if (!plain) {
        assert.ok(id, diagnostic)
        assert.equal(events.at(-1)?.type, 'final', diagnostic)
        assert.equal(events.at(-1)?.reason?.kind, 'completed', diagnostic)
      }
    }
    return { ok, code, id, events, requests, trace, children, stdout, stderr, diagnostic }
  }
  return { run, workspace, root, profile, mock, base }
}
