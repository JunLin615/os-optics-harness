/**
 * The requirement binding in a real `dsh web` runtime with the product composition, the plugin tarball and the
 * deterministic mock model (no browser, no paid calls). Each conversation is one scripted lead (`scriptMarker`).
 * (The four scenarios of the requirement tree, the choice before the first write and the switch marker:
 * `requirement-tree.test.ts`.)
 *
 * - An answer-only conversation ("什么是球差？") registers nothing and stays unbound.
 * - The first write of an unbound conversation in a workspace without requirements (a Kit command, here a stand-in
 *   `bin/os-optics-kit` that records its environment and folder) registers a NEW requirement (fallback name and
 *   statement from the first user message) with the working folder of its first solution (`designs/<folder>/s1`,
 *   created now) and binds the conversation to it BEFORE it runs: the same call, made once, runs in that folder (the
 *   runtime's effective folder) with the binding, the solution included (`DSH_OSO_DESIGN_VARIANT`); no denial, no
 *   retry. A real helper inherits the binding (and starts in its folder); a helper's own solution binds that helper
 *   only, and its next shell call runs in that solution's folder (the lead keeps its own).
 * - A first default write (no workdir, relative paths) in a new custom workspace and in a managed one (`scripts/` with
 *   `_common.py`, linked into the folder) runs once in `<ws>/designs/<name>/s1` and writes nothing into the workspace
 *   root; a second requirement's conversation writing `project.json` relatively leaves the first one's file
 *   byte-identical; a regular file named `designs` refuses the first write (`DESIGN_UNAVAILABLE`) and nothing is
 *   written; the workspace's `AGENTS.md` still reaches a conversation that works in its solution's folder.
 * - The `requirement` tool (and its earlier name `design`, with the earlier parameter names): `new` registers and binds
 *   a new requirement (the same request again before any write is the same one; never the requirement of another
 *   conversation with a similar statement); a bound shell call with its folder as `workdir` runs and carries
 *   `DSH_OSO_DESIGN_ID` and `DSH_OSO_DESIGN_DIR`; a shell command that sets `DSH_OSO_DESIGN_ID` itself is denied; an
 *   ambiguous `continue` in Autonomous mode creates and binds nothing and returns the candidates (`DESIGN_AMBIGUOUS`),
 *   leaving them untouched; the lead then continues the one the user means by its id.
 * - The route answers status and list, and after an app restart the bindings are still there (the data folder's
 *   `oso/designs/bindings.json`, the same store every shell call's environment is resolved from).
 *
 * The plugin tarball comes from `OS_OPTICS_WB_TARBALL`, else this test builds and packs it.
 */
import { after, before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
// @ts-expect-error -- plain ESM harness without declarations
import { PKG_DIR, startWorkbenchRuntime } from '../harness/runtime.mjs'
// @ts-expect-error -- plain ESM fixture without declarations
import { WORKSPACE_MARKER, scriptMarker } from '../fixtures/mock-model/server.mjs'
import { DESIGN_BINDING_PATH, REGISTERED_ID_PATTERN } from '../../src/design-binding-contract.ts'
import { LEAD_PRESET } from '../../src/policy.ts'

type Rec = { seq: number; type: string; data?: any }
interface Workspace { name: string; path: string; workspaceId: string }
interface Runtime {
  origin: string
  cookie: string
  api(namespace: string, method: string, request?: unknown, options?: { args?: unknown }): Promise<any>
  addWorkspace(options: { name: string; path?: string }): Promise<Workspace>
  sessionTrace(sessionId: string): Rec[]
  childTraces(sessionId: string): { sessionId: string; parentSessionId: string; trace: Rec[] }[]
  waitForTrace(sessionId: string, predicate: (records: Rec[]) => boolean, options?: { timeoutMs?: number }): Promise<Rec[]>
  restart(): Promise<void>
  stop(): Promise<void>
}

const TIMEOUT = 600_000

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

const sh = (command: string, workdir?: string) => ({ tool: 'bash', args: { description: 'OS Optics design step', command,
  ...(workdir === undefined ? {} : { workdir }) } })
const requirement = (args: Record<string, string>) => ({ tool: 'requirement', args })
/** The tool under its earlier name (a working alias). */
const design = (args: Record<string, string>) => ({ tool: 'design', args })
const ended = (trace: Rec[]) => trace.filter(r => r.type === 'turn/start').length > 0
  && trace.filter(r => r.type === 'turn/start').length === trace.filter(r => r.type === 'turn/end').length

/** A stand-in Kit in the workspace: records the binding it was given, the folder it ran in and its argv. */
function kitShim(ws: Workspace): string {
  const bin = join(ws.path, 'bin')
  mkdirSync(bin, { recursive: true })
  const file = join(bin, 'os-optics-kit')
  writeFileSync(file, '#!/bin/sh\nprintf \'%s|%s|%s|%s|%s\\n\' "$DSH_OSO_DESIGN_ID" "$DSH_OSO_DESIGN_VARIANT" "$DSH_OSO_DESIGN_WORKSPACE" "$PWD" "$*" >> "$(dirname "$0")/kit-calls.log"\n'
    + 'echo \'{"status":"COMPLETED"}\'\n')
  chmodSync(file, 0o755)
  return join(bin, 'kit-calls.log')
}

function designsOf(ws: Workspace): any[] {
  const dir = join(ws.path, '.os-optics', 'designs')
  if (!existsSync(dir)) return []
  return readdirSync(dir).map(id => JSON.parse(readFileSync(join(dir, id, 'design.json'), 'utf8')))
}

/** Tool result texts of a trace (the rendered content), optionally of one tool. */
function results(trace: Rec[], name?: string): string[] {
  const calls = new Map<string, string>()
  for (const r of trace) if (r.type === 'tool/call') calls.set(r.data?.callId, r.data?.name)
  return trace.filter(r => r.type === 'tool/result' && (name === undefined || calls.get(r.data?.message?.toolCallId) === name))
    .map(r => (r.data?.message?.content ?? []).map((c: { text?: string }) => c.text ?? '').join(''))
}
/** What the model read of its `requirement` calls (the tool's document: `binding.requirement`, `binding.solution`, `binding.working_folder`). */
const answersOf = (trace: Rec[], tool = 'requirement'): any[] => results(trace, tool).map(text => JSON.parse(text))

describe('requirement binding in the product composition', { timeout: TIMEOUT }, () => {
  let rt: Runtime
  let data: string
  before(async () => {
    data = mkdtempSync(join(tmpdir(), 'oso-design-binding-data-'))
    rt = await startWorkbenchRuntime({ label: 'design-binding', pluginTarball: tarball(), composition: true,
                                       env: { OS_OPTICS_DATA_DIR: data } }) as Runtime
  }, { timeout: TIMEOUT })
  const roots: string[] = []
  after(async () => {
    await rt?.stop()
    for (const root of roots) rmSync(root, { recursive: true, force: true })
    if (data !== undefined) rmSync(data, { recursive: true, force: true })
  })

  async function converse(ws: Workspace, text: string): Promise<string> {
    const { sessionId } = await rt.api('session', 'create', { workspaceId: ws.workspaceId, agentPreset: LEAD_PRESET })
    await rt.api('session', 'prompt', { requestId: randomUUID(), sessionId, mode: 'queue', content: [{ type: 'text', text }] })
    return sessionId
  }
  async function finished(sessionId: string, final: string): Promise<Rec[]> {
    return rt.waitForTrace(sessionId, t => ended(t) && JSON.stringify(t).includes(final)
      && rt.childTraces(sessionId).every(c => ended(c.trace)), { timeoutMs: 120_000 })
  }
  async function route(body: Record<string, unknown>): Promise<{ status: number; body: any }> {
    const response = await fetch(`${rt.origin}${DESIGN_BINDING_PATH}`, {
      method: 'POST', headers: { cookie: rt.cookie, 'content-type': 'application/json' }, body: JSON.stringify(body),
    })
    return { status: response.status, body: await response.json() }
  }

  test('answer-only creates nothing; the first write registers a new requirement with its first solution\'s folder and runs there once; helpers inherit; a helper\'s solution binds that helper', async () => {
    const ws = await rt.addWorkspace({ name: 'binding-a' })
    const kitLog = kitShim(ws)

    // ---- answer-only ----
    const question = await converse(ws, `什么是球差？ ${scriptMarker({ steps: [[sh('echo "spherical aberration: rays at different heights focus apart"')]], final: 'ANSWERED.' })}`)
    await finished(question, 'ANSWERED.')
    assert.deepEqual(designsOf(ws), [])
    const unbound = await route({ action: 'status', rootSessionId: question })
    assert.equal(unbound.status, 200, JSON.stringify(unbound.body))
    assert.equal(unbound.body.binding, undefined)

    // ---- the first write ----
    // The helper uses the tool's earlier name and the earlier action name: both still work.
    const helper = scriptMarker({
      steps: [[requirement({ action: 'current' })], [design({ action: 'variant', name: 'wide' })],
              [sh('echo "HELPER2:$DSH_OSO_DESIGN_VARIANT:$PWD:"')]],
      final: 'HELPER DONE.',
    })
    const lead = await converse(ws, `Design a 50 mm F/1.4 portrait lens for a full-frame camera. ${scriptMarker({
      steps: [
        [sh(`"${join(ws.path, 'bin', 'os-optics-kit')}" node commit project.json -m first`)],
        [requirement({ action: 'current' })],
        [{ tool: 'subagent', args: { description: 'Team helper wide', name: 'wide', agent_preset: 'os-optics-commander', prompt: `Try a wide route. ${helper}` } }],
        [requirement({ action: 'current' })],
      ],
      final: 'LEAD DONE.',
    })}`)
    const trace = await finished(lead, 'LEAD DONE.')
    const designs = designsOf(ws)
    assert.equal(designs.length, 1, JSON.stringify(designs))
    const registered = designs[0]
    assert.match(registered.id, REGISTERED_ID_PATTERN)
    assert.ok(registered.title.startsWith('Design a 50 mm F/1.4 portrait lens'), registered.title)
    assert.ok([...registered.title].length <= 60)
    assert.equal(registered.created_by.root, lead)
    assert.equal(registered.source, null)
    assert.match(registered.workdir, /^designs\/design-a-50-mm-f-1-4-portrait-lens-[a-z0-9-]*[0-9a-f]{6}$/)
    assert.equal(registered.name, registered.title, 'the fallback name, also as the title for earlier readers')
    assert.ok(registered.requirement.startsWith('Design a 50 mm F/1.4 portrait lens for a full-frame camera.'), registered.requirement)
    const mainDir = join(ws.path, ...registered.workdir.split('/'), 's1')
    assert.ok(existsSync(mainDir), 'the working folder of the first solution is made at registration')
    // The Kit command that triggered the registration ran once, in the new folder, with the new binding (its solution too).
    assert.deepEqual(readFileSync(kitLog, 'utf8').trim().split('\n'),
      [`${registered.id}|s1|${ws.path}|${mainDir}|node commit project.json -m first`])
    const ran = results(trace, 'bash')
    assert.equal(ran.length, 1, JSON.stringify(ran))
    assert.ok(!/DESIGN_SCOPE|DESIGN_UNAVAILABLE/.test(ran[0]!), ran[0])
    const answers = answersOf(trace)
    assert.deepEqual(answers.map(a => [a.binding?.requirement, a.binding?.solution, a.binding?.working_folder]),
      [[registered.id, 's1', mainDir], [registered.id, 's1', mainDir]], 'the lead keeps its solution after its helper started one')
    assert.equal(answers[0].requirement.name, registered.name)
    const child = rt.childTraces(lead)[0]!
    const helperFirst = answersOf(child.trace)[0]
    assert.deepEqual([helperFirst.binding.requirement, helperFirst.binding.solution, helperFirst.binding.working_folder], [registered.id, 's1', mainDir],
      'the helper inherits the lead\'s requirement and solution')
    const wideDir = join(ws.path, ...registered.workdir.split('/'), 'wide')
    const helperOwn = answersOf(child.trace, 'design')[0]
    assert.deepEqual([helperOwn.action, helperOwn.binding.solution, helperOwn.binding.working_folder, helperOwn.started], ['solution', 'wide', wideDir, true],
      'the helper\'s solution binds the helper')
    assert.ok(existsSync(wideDir))
    // The helper's shell call (no workdir) ran once in its solution's folder.
    const helperRan = results(child.trace, 'bash')
    assert.equal(helperRan.length, 1, JSON.stringify(helperRan))
    assert.ok(helperRan[0]!.includes(`HELPER2:wide:${wideDir}:`), helperRan[0])
    // The conversation's status: its requirement and solution, unchanged by the helper's own solution.
    const status = await route({ action: 'status', rootSessionId: lead })
    assert.equal(status.body.binding.design, registered.id)
    assert.equal(status.body.binding.origin, 'auto')
    assert.equal(status.body.binding.variant, 's1')
    assert.equal(status.body.binding.dir, mainDir)
    assert.equal(status.body.design.title, registered.title)
    const helperStatus = await route({ action: 'status', rootSessionId: child.sessionId })
    assert.equal(helperStatus.status, 400)
    assert.equal(helperStatus.body.error.code, 'NOT_A_CONVERSATION')
  })

  test('the requirement tool: new (idempotent per request), a denied env override, an ambiguous continue in Autonomous mode; restart keeps bindings', async () => {
    const ws = await rt.addWorkspace({ name: 'binding-b' })
    // The user starts the requirement in the workbench first (the route), so the script can name its working folder.
    const { sessionId: first } = await rt.api('session', 'create', { workspaceId: ws.workspaceId, agentPreset: LEAD_PRESET })
    const started = await route({ action: 'new', rootSessionId: first, name: '50 mm portrait', statement: 'f=50 mm, F/1.4' })
    assert.equal(started.status, 200, JSON.stringify(started.body))
    const firstDir: string = started.body.binding.dir
    assert.ok(existsSync(firstDir), firstDir)
    await rt.api('session', 'prompt', { requestId: randomUUID(), sessionId: first, mode: 'queue', content: [{ type: 'text', text: `Start a design. ${scriptMarker({
      steps: [
        [requirement({ action: 'new', name: '50 mm portrait', statement: 'f=50 mm, F/1.4' })],
        [design({ action: 'new', title: '50 mm portrait', spec: 'f=50 mm, F/1.4' })],
        [sh('DSH_OSO_DESIGN_ID=d-000000000000 echo "OVERRIDE"', firstDir)],
        [sh('echo "FIRST:$DSH_OSO_DESIGN_ID:$DSH_OSO_DESIGN_DIR:"', firstDir)],
      ],
      final: 'FIRST DONE.',
    })}` }] })
    const firstTrace = await finished(first, 'FIRST DONE.')
    const answers = [...answersOf(firstTrace), ...answersOf(firstTrace, 'design')]
    assert.equal(answers.length, 2, JSON.stringify(results(firstTrace)))
    assert.equal(answers[0].ok, true)
    const firstId = answers[0].binding.requirement
    assert.equal(firstId, started.body.binding.design)
    assert.equal(answers[0].reused, true, 'the same request as the workbench\'s, before any write: the same requirement')
    // The earlier tool name with the earlier parameter names: the same requirement again.
    assert.equal(answers[1].binding.requirement, firstId)
    assert.equal(answers[1].reused, true)
    assert.equal(answers[1].binding.working_folder, firstDir)
    assert.deepEqual([answers[1].requirement.name, answers[1].requirement.statement], ['50 mm portrait', 'f=50 mm, F/1.4'])
    assert.ok(JSON.stringify(firstTrace).includes(`FIRST:${firstId}:${firstDir}:`), 'a bound call in its folder runs and carries the folder')
    const denied = results(firstTrace, 'bash').find(r => r.includes('DSH_OSO_DESIGN') && !r.includes('FIRST:'))
    assert.ok(denied !== undefined && /DESIGN_ENV_RESERVED|sets DSH_OSO_DESIGN|may not set/.test(denied), denied)
    assert.ok(!JSON.stringify(firstTrace).includes('"OVERRIDE\\n'), 'the overriding command did not run')

    // Another conversation, same statement: its own requirement.
    const second = await converse(ws, `Another one. ${scriptMarker({
      steps: [[requirement({ action: 'new', name: '50 mm portrait', statement: 'f=50 mm, F/1.4' })]], final: 'SECOND DONE.' })}`)
    const secondId = answersOf(await finished(second, 'SECOND DONE.'))[0].binding.requirement
    assert.notEqual(secondId, firstId)

    // Ambiguous continue, Autonomous mode: nothing is created or bound (the choice is the lead's, not the runtime's);
    // the lead gets the candidates and the exact calls, then continues the one the user means by its id.
    const before = designsOf(ws).map(d => JSON.stringify(d)).sort()
    const third = await converse(ws, `Continue the 50 mm one. ${scriptMarker({
      steps: [[requirement({ action: 'continue', query: '50 mm portrait' })], [requirement({ action: 'current' })],
              [requirement({ action: 'continue', requirement: firstId })], [sh('echo "THIRD:$DSH_OSO_DESIGN_ID:"', firstDir)]], final: 'THIRD DONE.' })}`)
    const thirdTrace = await finished(third, 'THIRD DONE.')
    const [ambiguous, unboundNow, picked] = answersOf(thirdTrace)
    assert.equal(ambiguous.ok, false, JSON.stringify(ambiguous))
    assert.equal(ambiguous.error.code, 'DESIGN_AMBIGUOUS')
    assert.match(ambiguous.error.message, /^2 requirements match; nothing was bound or changed\. Nobody can be asked now: pick the one the user means from the candidates by its id and call `requirement` \{"action":"continue","requirement":"<id from the list>"\}, or, if the user means none of them, start a new one: `requirement` \{"action":"new"/)
    assert.deepEqual(ambiguous.requirements.map((r: { id: string }) => r.id).sort(), [firstId, secondId].sort())
    assert.ok(ambiguous.requirements.every((r: any) => typeof r.name === 'string' && typeof r.statement === 'string' && typeof r.status === 'string' && typeof r.updated_at === 'string'), JSON.stringify(ambiguous.requirements))
    assert.equal(ambiguous.binding, undefined)
    assert.equal(unboundNow.binding, null, 'the ambiguous continue bound nothing')
    assert.equal(picked.binding.requirement, firstId)
    assert.ok(JSON.stringify(thirdTrace).includes(`THIRD:${firstId}:`), 'the lead works in the requirement it picked')
    const after = designsOf(ws).map(d => JSON.stringify(d))
    for (const row of before) assert.ok(after.includes(row), 'an original requirement changed')
    assert.equal(after.length, before.length, 'no requirement was started')

    const listed = await route({ action: 'list', rootSessionId: first })
    assert.equal(listed.status, 200)
    assert.deepEqual(listed.body.designs.map((d: { id: string }) => d.id).sort(), [firstId, secondId].sort())

    // ---- restart: the bindings persist ----
    assert.ok(existsSync(join(data, 'oso', 'designs', 'bindings.json')))
    await rt.restart()
    const reopened = (await route({ action: 'status', rootSessionId: first })).body.binding
    assert.deepEqual([reopened.design, reopened.dir], [firstId, firstDir])
    assert.equal((await route({ action: 'status', rootSessionId: third })).body.binding.design, firstId)
  })

  /** A conversation of one scripted lead; its trace once the final text is there. */
  async function scripted(ws: Workspace, text: string, steps: unknown[][], final: string): Promise<{ id: string; trace: Rec[] }> {
    const id = await converse(ws, `${text} ${scriptMarker({ steps, final })}`)
    return { id, trace: await finished(id, final) }
  }
  const folderOf = (ws: Workspace, design: any): string => join(ws.path, ...design.workdir.split('/'), 's1')
  const rootFiles = (ws: Workspace): string[] => readdirSync(ws.path).filter(name => !['.os-optics', 'designs', 'scripts', 'schemas', 'AGENTS.md', 'designs-notes'].includes(name)).sort()
  const scopeDenials = (trace: Rec[]): string[] => results(trace).filter(text => /DESIGN_SCOPE|DESIGN_UNAVAILABLE|REQUIREMENT_CHOICE|did not run|nothing ran|Nothing ran/.test(text))

  test('a first default write runs once in the new requirement\'s folder, in a custom and in a managed workspace; nothing lands in the root', async () => {
    // A new custom workspace: no scripts/.
    const custom = await rt.addWorkspace({ name: 'first-write-custom' })
    const before = rootFiles(custom)
    const one = await scripted(custom, 'Design a 2x beam expander.', [
      [sh('printf \'{"v":1}\\n\' > project.json && echo "CUSTOM:$PWD:"')],
      [{ tool: 'write', args: { file_path: 'notes.md', content: 'two lenses\n' } }],
    ], 'CUSTOM DONE.')
    const [record] = designsOf(custom)
    assert.equal(designsOf(custom).length, 1)
    const dir = folderOf(custom, record)
    assert.deepEqual(scopeDenials(one.trace), [])
    assert.equal(results(one.trace, 'bash').length, 1)
    assert.ok(results(one.trace, 'bash')[0]!.includes(`CUSTOM:${dir}:`), results(one.trace, 'bash')[0])
    assert.equal(readFileSync(join(dir, 'project.json'), 'utf8'), '{"v":1}\n')
    assert.equal(readFileSync(join(dir, 'notes.md'), 'utf8'), 'two lenses\n')
    assert.deepEqual(rootFiles(custom), before, 'nothing written into the workspace root')

    // The managed workspace: scripts/_common.py, so scripts/ is linked into the folder and a workspace script runs there.
    const managed = await rt.addWorkspace({ name: 'first-write-managed' })
    mkdirSync(join(managed.path, 'scripts'), { recursive: true })
    writeFileSync(join(managed.path, 'scripts', '_common.py'), '# Stand-in marker of the managed workspace scripts.\n')
    writeFileSync(join(managed.path, 'scripts', 'evaluate.py'), 'import json, os, sys\nos.makedirs("results", exist_ok=True)\n'
      + 'json.dump({"project": sys.argv[1]}, open(os.path.join("results", "evaluation.json"), "w"))\nprint("EVAL:" + os.getcwd() + ":")\n')
    const managedBefore = rootFiles(managed)
    const two = await scripted(managed, 'Evaluate a doublet.', [[sh('python3 scripts/evaluate.py project.json')]], 'MANAGED DONE.')
    const [managedRecord] = designsOf(managed)
    const managedDir = folderOf(managed, managedRecord)
    assert.deepEqual(scopeDenials(two.trace), [])
    assert.equal(results(two.trace, 'bash').length, 1)
    assert.ok(results(two.trace, 'bash')[0]!.includes(`EVAL:${managedDir}:`), results(two.trace, 'bash')[0])
    assert.deepEqual(JSON.parse(readFileSync(join(managedDir, 'results', 'evaluation.json'), 'utf8')), { project: 'project.json' })
    assert.deepEqual(rootFiles(managed), managedBefore, 'nothing written into the workspace root')
    assert.equal(existsSync(join(managed.path, 'results')), false)
  })

  test('another requirement writing project.json relatively leaves the first one\'s file byte-identical; an explicit outside workdir is denied', async () => {
    const ws = await rt.addWorkspace({ name: 'two-designs' })
    await scripted(ws, 'Design lens A.', [[sh('printf \'{"lens":"A"}\\n\' > project.json')]], 'A DONE.')
    const [a] = designsOf(ws)
    const fileA = join(folderOf(ws, a), 'project.json')
    const bytesA = readFileSync(fileA)
    // The workspace has a requirement now: the second conversation names its own before it writes.
    const second = await scripted(ws, 'Design lens B.', [
      [requirement({ action: 'new', name: 'Lens B', statement: 'A second lens, apart from lens A.' })],
      [{ tool: 'write', args: { file_path: 'project.json', content: '{"lens":"B"}\n' } }],
      [sh('echo "OUTSIDE:$PWD:"', ws.path)]], 'B DONE.')
    const b = designsOf(ws).find(d => d.id !== a.id)
    assert.ok(b !== undefined)
    assert.deepEqual([b.name, b.requirement], ['Lens B', 'A second lens, apart from lens A.'])
    assert.deepEqual(readFileSync(fileA), bytesA, 'the first requirement\'s project.json is untouched')
    assert.equal(readFileSync(join(folderOf(ws, b), 'project.json'), 'utf8'), '{"lens":"B"}\n')
    assert.equal(existsSync(join(ws.path, 'project.json')), false)
    // The explicit workdir in the workspace root: denied, naming B's folder; it did not run.
    const outside = results(second.trace, 'bash')[0] ?? ''
    assert.ok(outside.includes(folderOf(ws, b)) && !outside.includes('OUTSIDE:'), outside)
  })

  test('a regular file named designs refuses the first write (DESIGN_UNAVAILABLE): nothing written, the file byte-identical', async () => {
    const ws = await rt.addWorkspace({ name: 'designs-file' })
    const bytes = Buffer.from('my list of designs\n')
    writeFileSync(join(ws.path, 'designs'), bytes)
    const { id, trace } = await scripted(ws, 'Design a relay.', [[sh('printf \'{}\' > project.json')]], 'REFUSED DONE.')
    const answer = results(trace, 'bash')
    assert.equal(answer.length, 1)
    assert.ok(answer[0]!.includes(`Move or rename the file ${join(ws.path, 'designs')}`) && answer[0]!.includes('nothing ran'), answer[0])
    assert.deepEqual(readFileSync(join(ws.path, 'designs')), bytes)
    assert.equal(existsSync(join(ws.path, 'project.json')), false)
    assert.deepEqual(designsOf(ws), [])
    assert.equal((await route({ action: 'status', rootSessionId: id })).body.binding, undefined, 'the conversation stays unbound')
  })

  test('project instructions: the workspace AGENTS.md reaches a conversation that works in its solution\'s folder', async () => {
    // A workspace outside every git checkout (as a user's is): only then is the project root not found by `.git` above.
    const outside = mkdtempSync(join(tmpdir(), 'oso-instructions-'))
    roots.push(outside)
    for (let dir = outside; dirname(dir) !== dir; dir = dirname(dir)) assert.equal(existsSync(join(dir, '.git')), false, `${dir} is in a git checkout`)
    const ws = await rt.addWorkspace({ name: 'instructions', path: join(outside, 'ws') })
    writeFileSync(join(ws.path, 'AGENTS.md'), `# Workspace rules\n\n${WORKSPACE_MARKER}\n`)
    // Bound before its first request (the workbench), so every request is assembled in its solution's folder.
    const { sessionId } = await rt.api('session', 'create', { workspaceId: ws.workspaceId, agentPreset: LEAD_PRESET })
    const started = await route({ action: 'new', rootSessionId: sessionId, name: 'Instructions check', statement: '' })
    assert.equal(started.status, 200, JSON.stringify(started.body))
    await rt.api('session', 'prompt', { requestId: randomUUID(), sessionId, mode: 'queue', content: [{ type: 'text', text: `Check. ${scriptMarker({
      steps: [[sh('echo "INSTR:$PWD:"')]], final: 'INSTR BOUND DONE.' })}` }] })
    const trace = await finished(sessionId, 'INSTR BOUND DONE.')
    assert.ok(results(trace, 'bash')[0]!.includes(`INSTR:${started.body.binding.dir}:`), results(trace, 'bash')[0])
    const requests = (rt as any).mock.requests() as { text?: string; toolCall?: string; workspaceInstructions?: number; toolResult?: string | null }[]
    const after = requests.filter(r => r.text === 'INSTR BOUND DONE.' || (typeof r.toolResult === 'string' && r.toolResult.includes('INSTR:')))
    assert.ok(after.length > 0)
    assert.ok(after.every(r => (r.workspaceInstructions ?? 0) >= 1), JSON.stringify(after.map(r => r.workspaceInstructions)))
  })
})
