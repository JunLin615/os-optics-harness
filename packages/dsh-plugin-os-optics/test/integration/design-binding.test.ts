/**
 * The design binding in a real `dsh web` runtime with the product composition, the plugin tarball and the
 * deterministic mock model (no browser, no paid calls). Each conversation is one scripted lead (`scriptMarker`).
 *
 * - An answer-only conversation ("什么是球差？") registers nothing and stays unbound.
 * - The first design write of an unbound conversation (a Kit command, here a stand-in `bin/os-optics-kit` that records
 *   its environment) registers a NEW design (title from the first user message) with its own working folder
 *   (`designs/<folder>/main`, created now) and binds the conversation to it; the same call ran outside that folder, so
 *   it is denied once (`DESIGN_SCOPE`, naming the folder) and the Kit never ran. A real helper inherits the binding
 *   (and its folder); a helper's variant binds that helper only, in its own folder (the lead keeps the baseline).
 * - The `design` tool: `new` registers and binds a new design (the same request again before any write is the same
 *   design; never the design of another conversation with a similar spec); a bound shell call with its folder as
 *   `workdir` runs and carries `DSH_OSO_DESIGN_ID` and `DSH_OSO_DESIGN_DIR`; a shell command that sets
 *   `DSH_OSO_DESIGN_ID` itself is denied; an ambiguous `continue` in Autonomous mode binds a new design (its own
 *   folder) and returns the matches as suggestions, leaving them untouched.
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
import { join } from 'node:path'
// @ts-expect-error -- plain ESM harness without declarations
import { PKG_DIR, startWorkbenchRuntime } from '../harness/runtime.mjs'
// @ts-expect-error -- plain ESM fixture without declarations
import { scriptMarker } from '../fixtures/mock-model/server.mjs'
import { DESIGN_BINDING_PATH, REGISTERED_ID_PATTERN } from '../../src/design-binding-contract.ts'
import { LEAD_PRESET } from '../../src/policy.ts'

type Rec = { seq: number; type: string; data?: any }
interface Workspace { name: string; path: string; workspaceId: string }
interface Runtime {
  origin: string
  cookie: string
  api(namespace: string, method: string, request?: unknown, options?: { args?: unknown }): Promise<any>
  addWorkspace(options: { name: string }): Promise<Workspace>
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
const design = (args: Record<string, string>) => ({ tool: 'design', args })
const ended = (trace: Rec[]) => trace.filter(r => r.type === 'turn/start').length > 0
  && trace.filter(r => r.type === 'turn/start').length === trace.filter(r => r.type === 'turn/end').length

/** A stand-in Kit in the workspace: records its argv and the binding it was given. */
function kitShim(ws: Workspace): string {
  const bin = join(ws.path, 'bin')
  mkdirSync(bin, { recursive: true })
  const file = join(bin, 'os-optics-kit')
  writeFileSync(file, '#!/bin/sh\nprintf \'%s|%s|%s\\n\' "$DSH_OSO_DESIGN_ID" "$DSH_OSO_DESIGN_WORKSPACE" "$*" >> "$(dirname "$0")/kit-calls.log"\n'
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
const designAnswers = (trace: Rec[]): any[] => results(trace, 'design').map(text => JSON.parse(text))

describe('design binding in the product composition', { timeout: TIMEOUT }, () => {
  let rt: Runtime
  let data: string
  before(async () => {
    data = mkdtempSync(join(tmpdir(), 'oso-design-binding-data-'))
    rt = await startWorkbenchRuntime({ label: 'design-binding', pluginTarball: tarball(), composition: true,
                                       env: { OS_OPTICS_DATA_DIR: data } }) as Runtime
  }, { timeout: TIMEOUT })
  after(async () => {
    await rt?.stop()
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

  test('answer-only creates nothing; the first design write registers a new design with its folder and is denied once outside it; helpers inherit; variants bind one helper', async () => {
    const ws = await rt.addWorkspace({ name: 'binding-a' })
    const kitLog = kitShim(ws)

    // ---- answer-only ----
    const question = await converse(ws, `什么是球差？ ${scriptMarker({ steps: [[sh('echo "spherical aberration: rays at different heights focus apart"')]], final: 'ANSWERED.' })}`)
    await finished(question, 'ANSWERED.')
    assert.deepEqual(designsOf(ws), [])
    const unbound = await route({ action: 'status', rootSessionId: question })
    assert.equal(unbound.status, 200, JSON.stringify(unbound.body))
    assert.equal(unbound.body.binding, undefined)

    // ---- the first design write ----
    const helper = scriptMarker({
      steps: [[design({ action: 'current' })], [design({ action: 'variant', name: 'wide' })],
              [sh('echo "HELPER2:$DSH_OSO_DESIGN_VARIANT:"')]],
      final: 'HELPER DONE.',
    })
    const lead = await converse(ws, `Design a 50 mm F/1.4 portrait lens for a full-frame camera. ${scriptMarker({
      steps: [
        [sh('./bin/os-optics-kit node commit project.json -m first')],
        [design({ action: 'current' })],
        [{ tool: 'subagent', args: { description: 'Team helper wide', name: 'wide', agent_preset: 'os-optics-commander', prompt: `Try a wide route. ${helper}` } }],
        [design({ action: 'current' })],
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
    const mainDir = join(ws.path, ...registered.workdir.split('/'), 'main')
    assert.ok(existsSync(mainDir), 'the working folder is made at registration')
    // The Kit command that triggered the registration ran outside the new folder: denied once, naming the folder.
    assert.equal(existsSync(kitLog), false, 'the denied Kit command never ran')
    const denial = results(trace, 'bash')[0] ?? ''
    assert.ok(denial.includes('DESIGN_SCOPE') || denial.includes(mainDir), denial)
    assert.ok(denial.includes(mainDir) && denial.includes('workdir'), denial)
    const answers = designAnswers(trace)
    assert.deepEqual(answers.map(a => [a.binding?.design, a.binding?.variant, a.binding?.dir]),
      [[registered.id, undefined, mainDir], [registered.id, undefined, mainDir]], 'the lead keeps the baseline after its helper took a variant')
    const child = rt.childTraces(lead)[0]!
    const helperAnswers = designAnswers(child.trace)
    assert.equal(helperAnswers[0].binding.design, registered.id, 'the helper inherits the lead\'s design')
    assert.equal(helperAnswers[0].binding.dir, mainDir)
    const wideDir = join(ws.path, ...registered.workdir.split('/'), 'variants', 'wide')
    assert.deepEqual([helperAnswers[1].binding.variant, helperAnswers[1].binding.dir], ['wide', wideDir], 'the helper\'s variant binds the helper')
    assert.ok(existsSync(wideDir))
    const helperDenial = results(child.trace, 'bash')[0] ?? ''
    assert.ok(helperDenial.includes(wideDir) && !JSON.stringify(child.trace).includes('HELPER2:wide:\\n'), helperDenial)
    // The conversation's status: its design, unchanged by the helper's variant.
    const status = await route({ action: 'status', rootSessionId: lead })
    assert.equal(status.body.binding.design, registered.id)
    assert.equal(status.body.binding.origin, 'auto')
    assert.equal(status.body.binding.variant, undefined)
    assert.equal(status.body.binding.dir, mainDir)
    assert.equal(status.body.design.title, registered.title)
    const helperStatus = await route({ action: 'status', rootSessionId: child.sessionId })
    assert.equal(helperStatus.status, 400)
    assert.equal(helperStatus.body.error.code, 'NOT_A_CONVERSATION')
  })

  test('the design tool: new (idempotent per request), a denied env override, an ambiguous continue in Autonomous mode; restart keeps bindings', async () => {
    const ws = await rt.addWorkspace({ name: 'binding-b' })
    // The user starts the design in the workbench first (the route), so the script can name its working folder.
    const { sessionId: first } = await rt.api('session', 'create', { workspaceId: ws.workspaceId, agentPreset: LEAD_PRESET })
    const started = await route({ action: 'new', rootSessionId: first, title: '50 mm portrait', spec: 'f=50 mm, F/1.4' })
    assert.equal(started.status, 200, JSON.stringify(started.body))
    const firstDir: string = started.body.binding.dir
    assert.ok(existsSync(firstDir), firstDir)
    await rt.api('session', 'prompt', { requestId: randomUUID(), sessionId: first, mode: 'queue', content: [{ type: 'text', text: `Start a design. ${scriptMarker({
      steps: [
        [design({ action: 'new', title: '50 mm portrait', spec: 'f=50 mm, F/1.4' })],
        [design({ action: 'new', title: '50 mm portrait', spec: 'f=50 mm, F/1.4' })],
        [sh('DSH_OSO_DESIGN_ID=d-000000000000 echo "OVERRIDE"', firstDir)],
        [sh('echo "FIRST:$DSH_OSO_DESIGN_ID:$DSH_OSO_DESIGN_DIR:"', firstDir)],
      ],
      final: 'FIRST DONE.',
    })}` }] })
    const firstTrace = await finished(first, 'FIRST DONE.')
    const answers = designAnswers(firstTrace)
    assert.equal(answers.length, 2, JSON.stringify(results(firstTrace, 'design')))
    assert.equal(answers[0].ok, true)
    const firstId = answers[0].binding.design
    assert.equal(firstId, started.body.binding.design)
    assert.equal(answers[1].binding.design, firstId)
    assert.equal(answers[1].reused, true)
    assert.equal(answers[1].binding.dir, firstDir)
    assert.ok(JSON.stringify(firstTrace).includes(`FIRST:${firstId}:${firstDir}:`), 'a bound call in its folder runs and carries the folder')
    const denied = results(firstTrace, 'bash').find(r => r.includes('DSH_OSO_DESIGN') && !r.includes('FIRST:'))
    assert.ok(denied !== undefined && /DESIGN_ENV_RESERVED|sets DSH_OSO_DESIGN|may not set/.test(denied), denied)
    assert.ok(!JSON.stringify(firstTrace).includes('"OVERRIDE\\n'), 'the overriding command did not run')

    // Another conversation, same spec: its own design.
    const second = await converse(ws, `Another one. ${scriptMarker({
      steps: [[design({ action: 'new', title: '50 mm portrait', spec: 'f=50 mm, F/1.4' })]], final: 'SECOND DONE.' })}`)
    const secondId = designAnswers(await finished(second, 'SECOND DONE.'))[0].binding.design
    assert.notEqual(secondId, firstId)

    // Ambiguous continue, Autonomous mode: a new design, the matches as suggestions, originals untouched.
    const before = designsOf(ws).map(d => JSON.stringify(d)).sort()
    const third = await converse(ws, `Continue the 50 mm one. ${scriptMarker({
      steps: [[design({ action: 'continue', query: '50 mm portrait' })], [sh('echo "THIRD:$DSH_OSO_DESIGN_ID:"', firstDir)]], final: 'THIRD DONE.' })}`)
    const thirdTrace = await finished(third, 'THIRD DONE.')
    const ambiguous = designAnswers(thirdTrace)[0]
    assert.equal(ambiguous.ok, true, JSON.stringify(ambiguous))
    assert.deepEqual(ambiguous.suggestions.map((s: { id: string }) => s.id).sort(), [firstId, secondId].sort())
    const thirdId = ambiguous.binding.design
    assert.ok(![firstId, secondId].includes(thirdId))
    // Its own folder: a call in the first design's folder is denied and names the new one.
    assert.notEqual(ambiguous.binding.dir, firstDir)
    const outside = results(thirdTrace, 'bash')[0] ?? ''
    assert.ok(outside.includes(ambiguous.binding.dir) && !JSON.stringify(thirdTrace).includes(`THIRD:${thirdId}:\\n`), outside)
    const after = designsOf(ws).map(d => JSON.stringify(d))
    for (const row of before) assert.ok(after.includes(row), 'an original design changed')

    const listed = await route({ action: 'list', rootSessionId: first })
    assert.equal(listed.status, 200)
    assert.deepEqual(listed.body.designs.map((d: { id: string }) => d.id).sort(), [firstId, secondId, thirdId].sort())

    // ---- restart: the bindings persist ----
    assert.ok(existsSync(join(data, 'oso', 'designs', 'bindings.json')))
    await rt.restart()
    const reopened = (await route({ action: 'status', rootSessionId: first })).body.binding
    assert.deepEqual([reopened.design, reopened.dir], [firstId, firstDir])
    assert.equal((await route({ action: 'status', rootSessionId: third })).body.binding.design, thirdId)
  })
})
