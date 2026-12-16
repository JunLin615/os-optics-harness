/**
 * The test runtime with the product composition (`startWorkbenchRuntime({ composition: true })`): `dsh web` starts
 * with the launcher contract's `--patch` overlays, so specs can exercise product rows (the OS Optics team presets and
 * the other composition rows) together with the plugin and the mock model, without a packaged bundle.
 *
 * The plugin tarball comes from `OS_OPTICS_WB_TARBALL`, else this test builds and packs it.
 */
import { after, before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { basename } from 'node:path'
// @ts-expect-error -- plain ESM harness without declarations
import { COMPOSITION_DIR, PKG_DIR, compositionOverlays, startWorkbenchRuntime } from '../harness/runtime.mjs'

type Rec = { seq: number; type: string; data?: any }
interface Runtime {
  api(namespace: string, method: string, request?: unknown): Promise<any>
  registration: { workspace: { workspaceId: string } }
  waitForTrace(sessionId: string, predicate: (records: Rec[]) => boolean, options?: { timeoutMs?: number }): Promise<Rec[]>
  stop(): Promise<void>
}

const TIMEOUT = 180_000

function tarball(): string {
  const given = process.env.OS_OPTICS_WB_TARBALL
  if (given !== undefined && given !== '') return given
  execFileSync(process.execPath, ['scripts/build.mjs'], { cwd: PKG_DIR, stdio: ['ignore', 'ignore', 'inherit'] })
  const out = execFileSync(process.execPath, ['scripts/pack.mjs'], { cwd: PKG_DIR, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] })
  const path = out.trim().split('\n').at(-1) ?? ''
  if (!existsSync(path)) throw new Error(`pack did not produce a tarball: ${out}`)
  process.env.OS_OPTICS_WB_TARBALL = path
  return path
}

describe('compositionOverlays', () => {
  test('follows the launcher contract order for the GUI product and named groups', () => {
    const contract = JSON.parse(readFileSync(`${COMPOSITION_DIR}/launcher-environment.json`, 'utf8'))
    const gui = (compositionOverlays(true) as string[]).map(f => basename(f))
    assert.deepEqual(gui, [...contract.overlays.common, ...contract.overlays.gui])
    assert.deepEqual(compositionOverlays(false), [])
    const desktop = (compositionOverlays(['desktop', 'common', 'gui']) as string[]).map(f => basename(f))
    assert.deepEqual(desktop, [...contract.overlays.common, ...contract.overlays.gui, ...contract.overlays.desktop])
    assert.throws(() => compositionOverlays(['nope']), /unknown overlay group/)
  })
})

describe('runtime with the product composition', { timeout: TIMEOUT }, () => {
  let rt: Runtime
  before(async () => { rt = await startWorkbenchRuntime({ label: 'composition', pluginTarball: tarball(), composition: true }) }, { timeout: TIMEOUT })
  after(async () => { await rt?.stop() })

  test('the OS Optics team presets are composed and a lead turn completes', { timeout: TIMEOUT }, async () => {
    const roster = await rt.api('agentPresets', 'list')
    const ids = new Set((roster.presets ?? roster).map((p: { id: string }) => p.id))
    for (const id of ['os-optics-lead', 'os-optics-staff', 'os-optics-commander', 'os-optics-secretary']) {
      assert.ok(ids.has(id), `${id} is composed (got ${[...ids].join(', ')})`)
    }
    const { sessionId } = await rt.api('session', 'create', {
      workspaceId: rt.registration.workspace.workspaceId, agentPreset: 'os-optics-lead',
    })
    await rt.api('session', 'prompt', {
      requestId: randomUUID(), sessionId, mode: 'queue', content: [{ type: 'text', text: 'Say hello. [os-optics-mock:harmless-tool]' }],
    })
    const trace = await rt.waitForTrace(sessionId, r => r.some(x => x.type === 'turn/end'), { timeoutMs: 90_000 })
    const end = trace.find(r => r.type === 'turn/end')
    assert.equal(end?.data?.kind ?? end?.data?.reason?.kind ?? 'completed', 'completed', JSON.stringify(end))
  })
})
