/**
 * Project Viewers (contract C10) on a real `dsh web` runtime with the plugin:
 *
 * - the Host route lists only a folder of the runtime's own workspace list (by that record's folder and id) for the
 *   launcher in `oso/run/viewer-requests.json`, refuses any other folder and says `service: 'none'` while no
 *   launcher runs; giving the lease back takes the project off the list;
 * - with the real OS Optics launcher's ProjectViewers and the real Kit (OSO_AGENT_REPO and OS_OPTICS_KIT_VENV, see
 *   `test/support/project-viewers.ts`): a new project folder with no endpoint and no prompt gets its own Kit Viewer
 *   from the lease alone. Its descriptor is the Kit's canonical one in that project, it admits exactly this
 *   workbench's origin, it serves that project's design tree, and the workbench's own reader accepts it. Giving the
 *   lease back stops the process and retracts the descriptor; stopping the launcher leaves nothing running.
 *
 * The plugin tarball comes from `OS_OPTICS_WB_TARBALL`, else this test builds and packs it.
 */
import { after, before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
// @ts-expect-error -- plain ESM harness without declarations
import { PKG_DIR, startWorkbenchRuntime } from '../harness/runtime.mjs'
import { VIEWER_REQUESTS_REL, WORKSPACE_VIEWER_PATH, type ProjectViewerAnswer } from '../../src/workspace-viewer-contract.ts'
import { parseViewerEndpoint } from '../../src/client/viewer-endpoint.ts'
import { alive, projectViewersUnavailable, startProjectViewers, type ProjectViewersService } from '../support/project-viewers.ts'

interface Runtime {
  api(namespace: string, method: string, request?: unknown): Promise<any>
  origin: string
  cookie: string
  root: string
  registration: { workspace: { workspaceId: string; path: string } }
  stop(): Promise<void>
}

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

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

describe('project Viewers on the real runtime', () => {
  let rt: Runtime
  let data: string
  let scratch: string
  let project: { workspaceId: string; path: string }
  const lease = async (workspacePath: string, want: boolean, holder = 'integration-holder-1'): Promise<{ status: number; body: ProjectViewerAnswer & { error?: string } }> => {
    const response = await fetch(`${rt.origin}${WORKSPACE_VIEWER_PATH}`, {
      method: 'POST', headers: { cookie: rt.cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ workspace_path: workspacePath, holder, want, workspace_id: 'not-this' }),
    })
    return { status: response.status, body: await response.json() as ProjectViewerAnswer & { error?: string } }
  }
  const listed = (): Array<{ path: string; workspace_id: string }> | undefined => {
    const file = join(data, VIEWER_REQUESTS_REL)
    return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as { workspaces: Array<{ path: string; workspace_id: string }> }).workspaces : undefined
  }

  before(async () => {
    const base = process.env.OS_OPTICS_WB_RUNTIME_DIR ?? process.env.TMPDIR ?? tmpdir()
    mkdirSync(base, { recursive: true })
    scratch = mkdtempSync(join(base, 'wv-'))
    data = join(scratch, 'data')
    mkdirSync(data)
    rt = await startWorkbenchRuntime({ label: 'workspace-viewer', pluginTarball: tarball(), env: { OS_OPTICS_DATA_DIR: data } }) as Runtime
    // A project the user adds: a new folder, no endpoint, registered like the sidebar's Add workspace does.
    const path = join(scratch, '新 项目 orbit')
    mkdirSync(path)
    const created = await rt.api('workspace', 'create', { path })
    project = { workspaceId: created.workspace.workspaceId, path: created.workspace.path }
  })
  after(async () => { await rt?.stop() })

  test('the route lists a workspace of the runtime\'s list, by its own record, and takes it off again', async () => {
    const answer = await lease(project.path, true)
    assert.equal(answer.status, 200)
    assert.deepEqual(answer.body, { service: 'none' }) // no launcher runs here
    assert.deepEqual(listed(), [{ path: project.path, workspace_id: project.workspaceId }]) // the runtime's own record
    assert.equal((await lease(scratch, true)).status, 404) // a folder that is not a workspace
    assert.equal((await lease(join(scratch, 'nowhere'), true)).status, 404)
    assert.equal((await lease(project.path, false)).status, 200)
    assert.equal(listed(), undefined)
  })

  test('the real launcher gives a new project its own Kit Viewer from the lease alone, and stops it when released', { skip: projectViewersUnavailable() }, async () => {
    const descriptor = join(project.path, '.os-optics', 'run', 'viewer.json')
    assert.equal(existsSync(descriptor), false)
    let service: ProjectViewersService | undefined = await startProjectViewers(data, rt.origin, join(scratch, 'launcher'), rt.registration.workspace.path)
    let pid: number | undefined
    try {
      let answer = await lease(project.path, true)
      assert.equal(answer.body.service, 'running')
      const deadline = Date.now() + 120_000
      while (Date.now() < deadline && !['running', 'failed', 'off', 'refused'].includes(answer.body.state ?? '')) {
        await sleep(500)
        answer = await lease(project.path, true)
      }
      assert.equal(answer.body.state, 'running', JSON.stringify(answer.body) + service.log().slice(-2000))
      const parsed = parseViewerEndpoint(readFileSync(descriptor, 'utf8'))
      assert.ok(parsed.ok, JSON.stringify(parsed))
      assert.equal(parsed.endpoint.form, 'kit-v1')
      assert.equal(parsed.endpoint.treeRoot, project.path)
      const doc = JSON.parse(readFileSync(descriptor, 'utf8')) as { embed: { parent_origins: string[] }; pid: number }
      assert.deepEqual(doc.embed.parent_origins, [rt.origin]) // exactly this workbench
      pid = doc.pid
      assert.ok(alive(pid))
      // Nothing at the project's root but its OS Optics folder: the home Project stays in .os-optics/run.
      assert.deepEqual(readdirSync(project.path), ['.os-optics'])
      // The workbench (a lease) gives it back: the launcher stops it and retracts the descriptor.
      await lease(project.path, false)
      const gone = Date.now() + 20_000
      while (Date.now() < gone && (existsSync(descriptor) || alive(pid))) await sleep(200)
      assert.equal(existsSync(descriptor), false)
      assert.equal(alive(pid), false)
      // Asked again, and then the launcher quits (the app quits): nothing is left running.
      await lease(project.path, true)
      const again = Date.now() + 120_000
      while (Date.now() < again && !existsSync(descriptor)) await sleep(250)
      pid = (JSON.parse(readFileSync(descriptor, 'utf8')) as { pid: number }).pid
      await service.stop()
      service = undefined
      assert.equal(alive(pid), false)
      assert.equal(existsSync(descriptor), false)
      assert.deepEqual(await lease(project.path, true).then(a => a.body), { service: 'none' })
    } finally {
      await service?.stop()
      await lease(project.path, false)
    }
  })
})
