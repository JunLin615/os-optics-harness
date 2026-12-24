/**
 * The requirement tree in a real `dsh web` runtime with the product composition, the plugin tarball and the
 * deterministic mock model (no browser, no paid calls): the four scenarios of the plan (section 2.4), two conversations
 * on one requirement at once, and the choice before the first write (the lead's, and its last resort). Each conversation is one scripted
 * lead (`scriptMarker`); a second prompt of the same conversation starts a new script.
 *
 * | Scenario | What is checked |
 * |---|---|
 * | 1. One conversation, one requirement | the first write creates the requirement; the assistant names it and records the statement |
 * | 2. Several conversations, one requirement | the second conversation runs read-only until it chooses: its first write is blocked by the sandbox and the result carries the list; it continues the requirement on its own solution; both write the same tree at once |
 * | 3. Several conversations, several requirements | the refused conversation starts a new requirement with a name and a statement |
 * | The choice is the lead's | a lead that writes on without choosing is refused in three steps (Autonomous) before the runtime starts a requirement as the last resort; a helper's write is blocked without starting anything, and its lead is sent the choice |
 * | Read-only until chosen | the runtime's own sandbox: an unbound lead's `ls` and `cat` run, a shell write is blocked and its result carries the choice, an escalation is refused with it; `continue` gives the conversation Workspace Write back and the same write works |
 * | 4. One conversation, several requirements | the assistant switches (new, then back); the chat gets a marker each time and the route answers the new binding (what the Viewer's select follows) |
 *
 * The stand-in `bin/os-optics-kit` prints the binding every command carries (`DSH_OSO_DESIGN_ID`,
 * `DSH_OSO_DESIGN_VARIANT`), the folder it ran in and its arguments, and a command that writes in the Kit (anything but
 * the read commands) also records them in `bin/kit-calls.log`, failing as the Kit does when it cannot write. The Host finds no Kit of its own here (none on its
 * PATH), so a solution is registered by the Host's fallback, as with a Kit that has no `node solution start`.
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
import { pluginTarball } from '../support/plugin-tarball.ts'
// @ts-expect-error -- plain ESM fixture without declarations
import { scriptMarker } from '../fixtures/mock-model/server.mjs'
import { DESIGN_BINDING_PATH } from '../../src/design-binding-contract.ts'
import { SWITCH_KIND } from '../../src/design-binding.ts'
import { LEAD_PRESET } from '../../src/policy.ts'

type Rec = { seq: number; type: string; data?: any }
interface Workspace { name: string; path: string; workspaceId: string }
interface Runtime {
  origin: string
  cookie: string
  mock: { requests(): any[] }
  api(namespace: string, method: string, request?: unknown, options?: { args?: unknown }): Promise<any>
  addWorkspace(options: { name: string; path?: string }): Promise<Workspace>
  sessionTrace(sessionId: string): Rec[]
  childTraces(sessionId: string): { sessionId: string; parentSessionId: string; trace: Rec[] }[]
  waitForTrace(sessionId: string, predicate: (records: Rec[]) => boolean, options?: { timeoutMs?: number }): Promise<Rec[]>
  stop(): Promise<void>
}

const TIMEOUT = 600_000

function tarball(): string {
  return pluginTarball()
}

const requirement = (args: Record<string, string>) => ({ tool: 'requirement', args })
const ended = (trace: Rec[]) => trace.filter(r => r.type === 'turn/start').length > 0
  && trace.filter(r => r.type === 'turn/start').length === trace.filter(r => r.type === 'turn/end').length

/** One call of the stand-in Kit, as it recorded it. */
interface KitCall { id: string; solution: string; workspace: string; cwd: string; args: string }

/**
 * A stand-in Kit in the workspace: prints the binding it was given, the folder it ran in and its argv (`KITCALL|...`);
 * a write (anything but the Kit's read commands) also records them in `kit-calls.log` and fails when it cannot.
 */
function kitShim(ws: Workspace): { bin: string; calls(): KitCall[] } {
  const bin = join(ws.path, 'bin')
  mkdirSync(bin, { recursive: true })
  const file = join(bin, 'os-optics-kit')
  writeFileSync(file, '#!/bin/sh\nline=$(printf \'%s|%s|%s|%s|%s\' "$DSH_OSO_DESIGN_ID" "$DSH_OSO_DESIGN_VARIANT" "$DSH_OSO_DESIGN_WORKSPACE" "$PWD" "$*")\n'
    + 'echo "KITCALL|$line"\n'
    + 'case "$*" in "node status"*|"node log"*|"node show"*|"requirement list"*) ;; *) echo "$line" >> "$(dirname "$0")/kit-calls.log" || exit 1 ;; esac\n'
    + 'echo \'{"status":"COMPLETED"}\'\n')
  chmodSync(file, 0o755)
  const log = join(bin, 'kit-calls.log')
  return {
    bin: file,
    calls: () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(line => line !== '') : []).map((line) => {
      const [id = '', solution = '', workspace = '', cwd = '', ...rest] = line.split('|')
      return { id, solution, workspace, cwd, args: rest.join('|') }
    }),
  }
}

function requirementsOf(ws: Workspace): any[] {
  const dir = join(ws.path, '.os-optics', 'designs')
  if (!existsSync(dir)) return []
  return readdirSync(dir).map(id => JSON.parse(readFileSync(join(dir, id, 'design.json'), 'utf8')))
    .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)))
}

/** Tool result texts of a trace (the rendered content), optionally of one tool. */
function results(trace: Rec[], name?: string): string[] {
  const calls = new Map<string, string>()
  for (const r of trace) if (r.type === 'tool/call') calls.set(r.data?.callId, r.data?.name)
  return trace.filter(r => r.type === 'tool/result' && (name === undefined || calls.get(r.data?.message?.toolCallId) === name))
    .map(r => (r.data?.message?.content ?? []).map((c: { text?: string }) => c.text ?? '').join(''))
}
/** What a command's result gets when the read-only sandbox blocked a write of a conversation that has not chosen. */
const BLOCKED = '[os-optics: this conversation has not chosen a requirement, so its commands run read-only; the write above was blocked]'
const HELPER_BLOCKED = '[os-optics: the lead of this conversation has not chosen a requirement, so its commands run read-only; the write above was blocked]'
/** The modes a Session's log was switched to (`sandbox/mode`), in order. */
const modesOf = (trace: Rec[]): string[] => trace.filter(r => r.type === 'sandbox/mode').map(r => String(r.data?.mode))
const answersOf = (trace: Rec[]): any[] => results(trace, 'requirement').map(text => JSON.parse(text))
/** The chat's switch markers of a conversation: the notice messages the Host steered into it. */
const markers = (trace: Rec[]): { summary: string; text: string }[] => trace
  .filter(r => r.type === 'user/message' && r.data?.source?.kind === SWITCH_KIND)
  .map(r => ({ summary: String(r.data.source.summary), text: (r.data.content ?? []).map((c: { text?: string }) => c.text ?? '').join('') }))

describe('the requirement tree in the product composition', { timeout: TIMEOUT }, () => {
  let rt: Runtime
  let data: string
  before(async () => {
    data = mkdtempSync(join(tmpdir(), 'oso-requirement-tree-data-'))
    rt = await startWorkbenchRuntime({ label: 'requirement-tree', pluginTarball: tarball(), composition: true,
                                       env: { OS_OPTICS_DATA_DIR: data } }) as Runtime
  }, { timeout: TIMEOUT })
  after(async () => {
    await rt?.stop()
    if (data !== undefined) rmSync(data, { recursive: true, force: true })
  })

  async function prompt(sessionId: string, text: string, steps: unknown[][], final: string): Promise<Rec[]> {
    await rt.api('session', 'prompt', { requestId: randomUUID(), sessionId, mode: 'queue', content: [{ type: 'text', text: `${text} ${scriptMarker({ steps, final })}` }] })
    // A helper runs beside its lead, so the lead can finish before the helper's conversation is on disk.
    const helpers = steps.flat().filter(call => (call as { tool?: string }).tool === 'subagent').length
    return rt.waitForTrace(sessionId, t => {
      const children = rt.childTraces(sessionId)
      return ended(t) && JSON.stringify(t).includes(final) && children.length >= helpers && children.every(c => ended(c.trace))
    }, { timeoutMs: 120_000 })
  }
  /** A new conversation of one scripted lead; its trace once the final text is there. */
  async function converse(ws: Workspace, text: string, steps: unknown[][], final: string): Promise<{ id: string; trace: Rec[] }> {
    const { sessionId } = await rt.api('session', 'create', { workspaceId: ws.workspaceId, agentPreset: LEAD_PRESET })
    return { id: sessionId, trace: await prompt(sessionId, text, steps, final) }
  }
  async function status(sessionId: string): Promise<any> {
    const response = await fetch(`${rt.origin}${DESIGN_BINDING_PATH}`, {
      method: 'POST', headers: { cookie: rt.cookie, 'content-type': 'application/json' }, body: JSON.stringify({ action: 'status', rootSessionId: sessionId }),
    })
    assert.equal(response.status, 200)
    return response.json()
  }
  /**
   * What the session context had told the model when it answered `final`, and before its first step in the
   * conversation that started after the mock had logged `from` requests.
   */
  const contextAtEnd = (final: string): unknown => rt.mock.requests().find(r => r.text === final)?.requirementContext
  const contextAtStart = (from: number): unknown => rt.mock.requests().slice(from).find(r => r.classification === 'tool-call' && r.lastRole === 'user')?.requirementContext
  const sh = (command: string) => ({ tool: 'bash', args: { description: 'OS Optics design step', command } })

  test('scenario 1: one conversation, one requirement: the first write creates it; the assistant names it and records the statement', async () => {
    const ws = await rt.addWorkspace({ name: 'scenario-1' })
    const kit = kitShim(ws)
    const from = rt.mock.requests().length
    const one = await converse(ws, 'Design a 2x beam expander for 780 nm with a 3 mm input beam, as short as possible.', [
      [sh(`"${kit.bin}" node commit project.json -m s1-first`)],
      [requirement({ action: 'rename', name: '780 nm 2x beam expander', statement: '2x beam expander for 780 nm.\n3 mm input beam.\nShortest overall length.' })],
      [sh(`"${kit.bin}" node commit project.json -m s1-second`)],
      [requirement({ action: 'current' })],
    ], 'S1 DONE.')
    const all = requirementsOf(ws)
    assert.equal(all.length, 1, JSON.stringify(all))
    const record = all[0]
    // The first write ran once, with the binding, in the first solution's folder; nothing was refused.
    const folder = join(ws.path, ...record.workdir.split('/'), 's1')
    assert.deepEqual(kit.calls(), [
      { id: record.id, solution: 's1', workspace: ws.path, cwd: folder, args: 'node commit project.json -m s1-first' },
      { id: record.id, solution: 's1', workspace: ws.path, cwd: folder, args: 'node commit project.json -m s1-second' },
    ])
    assert.ok(results(one.trace, 'bash').every(text => !/has not chosen a requirement|did not run|nothing ran/i.test(text)), JSON.stringify(results(one.trace, 'bash')))
    // The record: the assistant's name and statement; the fallback statement (the first message) is kept as a revision.
    assert.deepEqual([record.name, record.title, record.requirement], ['780 nm 2x beam expander', '780 nm 2x beam expander', '2x beam expander for 780 nm.\n3 mm input beam.\nShortest overall length.'])
    assert.equal(record.spec, '2x beam expander for 780 nm. 3 mm input beam. Shortest overall length.')
    assert.equal(record.revisions.length, 1)
    assert.ok(record.revisions[0].requirement.startsWith('Design a 2x beam expander for 780 nm with a 3 mm input beam, as short as possible.'), record.revisions[0].requirement)
    assert.equal(record.created_by.root, one.id)
    const [renamed, current] = answersOf(one.trace)
    assert.deepEqual([renamed.ok, renamed.requirement.name], [true, '780 nm 2x beam expander'])
    assert.deepEqual([current.binding.requirement, current.binding.solution, current.binding.working_folder, current.binding.bound_by], [record.id, 's1', folder, 'auto'])
    assert.deepEqual(markers(one.trace), [], 'the first requirement of a conversation is no switch')
    // What the model was told: nothing to choose from before the write, its requirement and solution after it.
    assert.equal(contextAtStart(from), 'none')
    assert.equal(contextAtEnd('S1 DONE.'), `${record.id}/s1`)
    const bound = await status(one.id)
    assert.deepEqual([bound.binding.design, bound.binding.variant, bound.design.title, bound.design.statement],
      [record.id, 's1', '780 nm 2x beam expander', '2x beam expander for 780 nm.\n3 mm input beam.\nShortest overall length.'])
  })

  test('scenarios 2 and 3: a new conversation in a workspace with requirements is refused with the list until it chooses; it continues one on its own solution, or starts a new one', async () => {
    const ws = await rt.addWorkspace({ name: 'scenario-2' })
    const kit = kitShim(ws)
    const a = await converse(ws, 'Design a 50 mm F/1.4 portrait lens.', [
      [requirement({ action: 'new', name: '50 mm portrait lens', statement: 'f = 50 mm, F/1.4, full frame', solution: 'a' })],
      [sh(`"${kit.bin}" node commit project.json -m a-first`)],
    ], 'A DONE.')
    const [first] = requirementsOf(ws)
    const folder = join(ws.path, ...first.workdir.split('/'))
    assert.deepEqual(kit.calls().map(c => [c.id, c.solution, c.cwd, c.args]), [[first.id, 'a', join(folder, 'a'), 'node commit project.json -m a-first']])

    // ---- scenario 2: several conversations, one requirement ----
    const fromB = rt.mock.requests().length
    const b = await converse(ws, 'Continue the portrait lens with an aspheric front element.', [
      [sh(`"${kit.bin}" node commit project.json -m b-refused`)],
      [requirement({ action: 'continue', requirement: first.id })],
      [requirement({ action: 'solution', solution: 'b', from: 'requirement' })],
      [sh(`"${kit.bin}" node commit project.json -m b-first`)],
    ], 'B DONE.')
    // B's command ran read-only: the sandbox blocked the Kit's write (the runtime's own denial), and the result carries
    // the list and the two calls instead of the escalation hint.
    const refusal = results(b.trace, 'bash')[0] ?? ''
    // The backend's own words: bwrap's read-only bind gives EROFS, other Linux backends (the CI runner's) EACCES.
    assert.ok(/Read-only file system|Permission denied/.test(refusal) && refusal.includes('[sandbox: file access denied under read-only mode]'), refusal)
    assert.ok(refusal.includes(`\n${BLOCKED}\n1. ${first.id} "50 mm portrait lens": f = 50 mm, F/1.4, full frame [`), refusal)
    assert.ok(refusal.includes('`requirement` {"action":"continue","requirement":"<id from the list>"}') && refusal.includes('`requirement` {"action":"new","name":"<short name, at most 60 characters>"'), refusal)
    assert.ok(refusal.includes('Nobody can be asked now: continue the requirement the user means, otherwise start a new one.'), refusal)
    assert.ok(refusal.endsWith('Then run the command again.') && !refusal.includes('escalation available'), refusal)
    assert.equal(kit.calls().some(c => c.args.includes('b-refused')), false, 'the blocked write wrote nothing')
    assert.deepEqual(modesOf(b.trace).slice(-2), ['read-only', 'workspace-write'], 'read-only until it chose, then Workspace Write again')
    assert.equal(contextAtStart(fromB), 'list:1', 'the session context had listed the requirement before the write')
    const [continued, started] = answersOf(b.trace)
    assert.deepEqual([continued.binding.requirement, continued.binding.solution], [first.id, 'a'], 'continue lands on the requirement\'s solution')
    assert.deepEqual([started.binding.requirement, started.binding.solution, started.binding.working_folder, started.started], [first.id, 'b', join(folder, 'b'), true])
    assert.equal(requirementsOf(ws).length, 1, 'the same requirement, the same tree')
    assert.deepEqual(kit.calls().at(-1), { id: first.id, solution: 'b', workspace: ws.path, cwd: join(folder, 'b'), args: 'node commit project.json -m b-first' })
    assert.deepEqual(markers(b.trace).map(m => m.summary), ['Switched to solution b of requirement "50 mm portrait lens"'],
      'the first binding is no switch; the move to its own solution is')
    // Two conversations on one requirement at once, each on its own solution: A writes again, B writes again; no one
    // is refused (B held A's solution only until it started its own; one solution has one writer at a time).
    const again = await prompt(a.id, 'Go on with the first solution.', [[sh(`"${kit.bin}" node commit project.json -m a-second`)]], 'A AGAIN DONE.')
    assert.ok(results(again, 'bash').every(text => !/took over|has not chosen|did not run/.test(text)), JSON.stringify(results(again, 'bash')))
    await prompt(b.id, 'Go on with yours.', [[sh(`"${kit.bin}" node commit project.json -m b-second`)]], 'B AGAIN DONE.')
    assert.deepEqual(kit.calls().slice(-2).map(c => [c.id, c.solution, c.args]),
      [[first.id, 'a', 'node commit project.json -m a-second'], [first.id, 'b', 'node commit project.json -m b-second']])
    assert.deepEqual([(await status(a.id)).binding.variant, (await status(b.id)).binding.variant], ['a', 'b'])

    // ---- scenario 3: several conversations, several requirements ----
    const c = await converse(ws, 'A different job: a 10x laser beam expander for 1064 nm.', [
      [{ tool: 'write', args: { file_path: 'project.json', content: '{"c":1}\n' } }],
      [requirement({ action: 'new', name: '1064 nm 10x beam expander', statement: '10x expander for 1064 nm, 2 mm input' })],
      [{ tool: 'write', args: { file_path: 'project.json', content: '{"c":2}\n' } }],
    ], 'C DONE.')
    assert.ok((results(c.trace, 'write')[0] ?? '').includes('This conversation has not chosen a requirement yet'), JSON.stringify(results(c.trace, 'write')))
    const two = requirementsOf(ws)
    assert.deepEqual(two.map(r => r.name), ['50 mm portrait lens', '1064 nm 10x beam expander'])
    const second = two[1]
    assert.equal(readFileSync(join(ws.path, ...second.workdir.split('/'), 's1', 'project.json'), 'utf8'), '{"c":2}\n', 'only the write after the choice landed')
    assert.equal(existsSync(join(ws.path, 'project.json')), false)
    assert.deepEqual(markers(c.trace), [])

    // ---- the last resort: a lead that writes on without choosing is refused in three steps (nobody can be asked in
    // Autonomous mode), each time with the same text and with reads free in between; only then does the runtime start
    // a requirement for it, and say so ----
    const d = await converse(ws, 'Sketch a relay lens for the bench.', [
      [sh(`"${kit.bin}" node commit project.json -m d-first`)],
      [sh(`"${kit.bin}" requirement list`)],
      [sh(`"${kit.bin}" node commit project.json -m d-second`), sh(`"${kit.bin}" node commit project.json -m d-second-b`)],
      [sh(`"${kit.bin}" node commit project.json -m d-third`)],
      [sh(`"${kit.bin}" node commit project.json -m d-fourth`)],
      [sh(`"${kit.bin}" node commit project.json -m d-fifth`)],
    ], 'D DONE.')
    const ran = results(d.trace, 'bash')
    assert.equal(ran.length, 7)
    const refusedD = ran.filter(text => text.includes(BLOCKED))
    assert.equal(refusedD.length, 4, 'three steps were refused (one of them with two calls)')
    assert.equal(new Set(refusedD.map(text => text.slice(text.indexOf(BLOCKED)))).size, 1, 'the same choice every time (after each command\'s own output)')
    assert.ok(ran[1]!.includes('COMPLETED') && !ran[1]!.includes('[os-optics:'), ran[1])
    // The fourth step's write was blocked as well; then the runtime started the requirement, and said to run it again.
    assert.ok(ran[5]!.includes('As the last resort the runtime has now started a new requirement for it') && ran[5]!.endsWith('run the command again]'), ran[5])
    assert.ok(!ran[6]!.includes('[os-optics:') && ran[6]!.includes('COMPLETED'), ran[6])
    const three = requirementsOf(ws)
    assert.equal(three.length, 3)
    const escaped = three[2]
    assert.ok(escaped.name.startsWith('Sketch a relay lens for the bench.'), escaped.name)
    assert.equal(kit.calls().some(c2 => /d-first|d-second|d-third|d-fourth/.test(c2.args)), false, 'no blocked write wrote anything')
    assert.deepEqual(kit.calls().slice(-1).map(c2 => [c2.id, c2.solution, c2.args]), [[escaped.id, 's1', 'node commit project.json -m d-fifth']])
    assert.deepEqual(modesOf(d.trace).slice(-2), ['read-only', 'workspace-write'])
    const told = markers(d.trace)
    assert.equal(told.length, 1)
    assert.ok(told[0]!.summary.startsWith('No requirement was chosen: started the new requirement "Sketch a relay lens for the bench.'), told[0]!.summary)
    assert.ok(told[0]!.text.includes('this conversation kept writing without choosing a requirement, so as the last resort the runtime started a new one'), told[0]!.text)
    assert.ok(told[0]!.text.includes(`requirement ${escaped.id}`) && told[0]!.text.includes('{"action":"rename"') && told[0]!.text.includes('{"action":"continue"'), told[0]!.text)
    assert.equal((await status(d.id)).binding.origin, 'auto')
    // The existing requirements are byte-identical.
    assert.deepEqual(three.slice(0, 2), two)
  })

  test('two conversations at work on one requirement at the same moment: a lookup asks nothing, continue gives the second its own solution, and neither is ever refused the other\'s', async () => {
    const ws = await rt.addWorkspace({ name: 'scenario-2-at-once' })
    const kit = kitShim(ws)
    const release = join(ws.path, 'release-a')
    // Conversation A starts the requirement and stays inside its turn (it waits for the test to let it go on).
    const { sessionId: a } = await rt.api('session', 'create', { workspaceId: ws.workspaceId, agentPreset: LEAD_PRESET })
    const scriptA = scriptMarker({ steps: [
      [requirement({ action: 'new', name: '50 mm portrait lens', statement: 'f = 50 mm, F/1.4' })],
      [sh(`"${kit.bin}" node commit project.json -m a-first`)],
      [sh(`i=0; while [ ! -f "${release}" ] && [ $i -lt 400 ]; do sleep 0.2; i=$((i+1)); done; echo A-WAITED`)],
      [sh(`"${kit.bin}" node commit project.json -m a-second`)],
    ], final: 'A AT ONCE DONE.' })
    await rt.api('session', 'prompt', { requestId: randomUUID(), sessionId: a, mode: 'queue', content: [{ type: 'text', text: `Design a 50 mm F/1.4 portrait lens. ${scriptA}` }] })
    await rt.waitForTrace(a, t => t.some(r => r.type === 'tool/call' && JSON.stringify(r.data ?? {}).includes('A-WAITED')), { timeoutMs: 120_000 })
    const [first] = requirementsOf(ws)
    const folder = join(ws.path, ...first.workdir.split('/'))
    try {
      // Conversation B, while A works: it looks first (no question, no new requirement), is refused at its first
      // write with the choice, and continues the requirement.
      const b = await converse(ws, 'Continue the portrait lens with an aspheric front element.', [
        [sh(`"${kit.bin}" node status`)],
        [sh(`"${kit.bin}" requirement list`)],
        [sh(`"${kit.bin}" node commit project.json -m b-refused`)],
        [requirement({ action: 'continue', requirement: first.id })],
        [sh(`"${kit.bin}" node commit project.json -m b-first`)],
        [sh('ls')],
      ], 'B AT ONCE DONE.')
      // Five shell calls: two lookups, the refused write, the write after the choice, one more lookup.
      const ran = results(b.trace, 'bash')
      assert.equal(ran.length, 5)
      assert.ok(ran[0]!.includes('COMPLETED') && ran[1]!.includes('COMPLETED'), JSON.stringify(ran.slice(0, 2)))
      assert.match(ran[0]!, /^KITCALL\|\|\|\|[^|\n]*\|node status$/m, 'the lookups ran without a requirement')
      assert.match(ran[1]!, /^KITCALL\|\|\|\|[^|\n]*\|requirement list$/m)
      assert.ok(!ran[0]!.includes('[os-optics:') && !ran[1]!.includes('[os-optics:'), JSON.stringify(ran.slice(0, 2)))
      assert.ok(ran[2]!.includes(BLOCKED), ran[2])
      assert.ok(ran[2]!.includes('Continuing a requirement that another conversation is working on right now gives this conversation its own solution of it; the other conversation keeps its solution.'), ran[2])
      assert.equal(requirementsOf(ws).length, 1, 'neither the lookups nor the refused write registered a requirement')
      // The answer of continue: its own solution, and the words that say so.
      const [continued] = answersOf(b.trace)
      assert.deepEqual([continued.ok, continued.binding.requirement, continued.binding.solution, continued.binding.working_folder, continued.started],
        [true, first.id, 's2', join(folder, 's2'), true])
      assert.ok(continued.note.startsWith(`Solution s1 of requirement ${first.id} is being worked on by another conversation (${a}) right now, so it is left to that conversation`), continued.note)
      assert.ok(continued.note.includes(`This conversation now works on its own new solution s2 of the same requirement`) && continued.note.includes(join(folder, 's2')), continued.note)
      // B's write ran on its solution, in its folder; nothing of B was refused after the one question.
      assert.deepEqual(kit.calls().at(-1), { id: first.id, solution: 's2', workspace: ws.path, cwd: join(folder, 's2'), args: 'node commit project.json -m b-first' })
      assert.ok(ran.slice(3).every(text => !/took over|has not chosen|did not run|nothing ran|\[os-optics:/i.test(text)), JSON.stringify(ran.slice(3)))
      assert.equal(kit.calls().some(c => c.args.includes('b-refused')), false)
      assert.deepEqual(markers(b.trace), [], 'its first binding is no switch')
    } finally {
      writeFileSync(release, 'go\n')
    }
    // A goes on where it was: its next command is not refused, and it still writes its own solution.
    const done = await rt.waitForTrace(a, t => ended(t) && JSON.stringify(t).includes('A AT ONCE DONE.'), { timeoutMs: 180_000 })
    const ranA = results(done, 'bash')
    assert.ok(ranA.some(text => text.includes('A-WAITED')), JSON.stringify(ranA))
    assert.ok(ranA.every(text => !/took over|did not run|nothing ran/i.test(text)), JSON.stringify(ranA))
    assert.deepEqual(kit.calls().at(-1), { id: first.id, solution: 's1', workspace: ws.path, cwd: join(folder, 's1'), args: 'node commit project.json -m a-second' })
    assert.deepEqual(markers(done), [])
    assert.equal(requirementsOf(ws).length, 1)
  })

  test('the choice is the lead\'s: a helper\'s write in a conversation without a requirement is refused and starts nothing; the lead is sent the choice, chooses, and its helpers write there', async () => {
    const ws = await rt.addWorkspace({ name: 'scenario-helpers' })
    const kit = kitShim(ws)
    await converse(ws, 'Design a 50 mm F/1.4 portrait lens.', [
      [requirement({ action: 'new', name: '50 mm portrait lens', statement: 'f = 50 mm, F/1.4' })],
      [sh(`"${kit.bin}" node commit project.json -m first`)],
    ], 'FIRST DONE.')
    const [first] = requirementsOf(ws)
    const folder = join(ws.path, ...first.workdir.split('/'))
    // A new conversation whose lead delegates before it wrote or chose anything (the reviewers' probe H6). The first
    // helper writes, tries to choose, and writes again; the second helper works after the lead has chosen. A helper
    // runs beside its lead, so the lead looks at the list meanwhile (its answer comes a few seconds later: the first
    // helper has stopped by then) and chooses in the step after, the one that brings it the Host's notice.
    const stopped = scriptMarker({ steps: [
      [sh(`"${kit.bin}" node status`)],
      [sh(`"${kit.bin}" node commit project.json -m helper-first`)],
      [requirement({ action: 'continue', requirement: first.id })],
      [sh(`"${kit.bin}" node commit project.json -m helper-second`), { tool: 'write', args: { file_path: 'notes.md', content: 'x' } }],
    ], final: 'HELPER STOPPED: the lead must choose a requirement.' })
    const working = scriptMarker({ steps: [[sh(`"${kit.bin}" node commit project.json -m helper-after`)]], final: 'HELPER WORKED.' })
    const helper = (name: string, script: string) => ({ tool: 'subagent', args: { description: `Team helper ${name}`, name, agent_preset: 'os-optics-commander', prompt: `Work on the portrait lens. ${script}` } })
    const lead = await converse(ws, 'Continue the portrait lens: try an aspheric front element.', [
      [helper('asphere', stopped)],
      [{ ...requirement({ action: 'list' }), delayMs: 6000 }],
      [requirement({ action: 'continue', requirement: first.id })],
      [helper('asphere-2', working)],
      [requirement({ action: 'current' })],
    ], 'LEAD WITH HELPERS DONE.')
    const children = rt.childTraces(lead.id)
    assert.equal(children.length, 2, JSON.stringify(children.map(c => c.sessionId)))
    const one = children.find(c => JSON.stringify(c.trace).includes('HELPER STOPPED'))!
    const two = children.find(c => JSON.stringify(c.trace).includes('HELPER WORKED'))!
    // The first helper: its lookup ran; its commands' writes were blocked by the read-only sandbox (it copied the lead's
    // mode at its start) and its file write was refused, each with the helper's text, which holds no call.
    const helperRan = results(one.trace, 'bash')
    assert.equal(helperRan.length, 3)
    assert.ok(helperRan[0]!.includes('COMPLETED') && !helperRan[0]!.includes('[os-optics:'), helperRan[0])
    const fileRefusal = results(one.trace, 'write')[0] ?? ''
    assert.ok(fileRefusal.includes('The lead of this conversation has not chosen a requirement yet, and this workspace already has one. Nothing ran and no file was changed.'), fileRefusal)
    for (const text of [helperRan[1]!, helperRan[2]!, fileRefusal]) {
      if (text !== fileRefusal) assert.ok(text.includes(`\n${HELPER_BLOCKED}\n`) && !text.includes('escalation available'), text)
      assert.ok(text.includes('You are a helper: you cannot make this choice') && text.includes('Tell your lead that it must choose a requirement before anything can be written, and stop writing until it has'), text)
      assert.ok(!text.includes('{"action"'), text)
    }
    assert.ok(modesOf(one.trace).includes('read-only'), 'the helper ran read-only')
    assert.equal(kit.calls().some(c => /helper-first|helper-second/.test(c.args)), false, 'no refused command ran')
    assert.equal(existsSync(join(ws.path, 'notes.md')), false)
    // The tool refuses a helper the choice too, without sending it to another call.
    const [refusedTool] = answersOf(one.trace)
    assert.deepEqual([refusedTool.ok, refusedTool.error.code], [false, 'DESIGN_BUSY'])
    assert.ok(refusedTool.error.message.includes('only its lead can bind one') && !refusedTool.error.message.includes('{"action"'), refusedTool.error.message)
    // Nothing was started for the conversation: still the one requirement, although the helper wrote three times.
    assert.equal(requirementsOf(ws).length, 1, 'a helper\'s refusals never start a requirement')
    // The lead was sent the choice once, before its next step: the list and the exact calls.
    const sent = markers(lead.trace)
    assert.deepEqual(sent.map(m => m.summary), ['A requirement must be chosen before this conversation can write'])
    assert.ok(sent[0]!.text.startsWith('OS Optics requirement choice: a helper of this conversation tried to write, but this conversation has no requirement yet, so nothing was written.'), sent[0]!.text)
    assert.ok(sent[0]!.text.includes(`1. ${first.id} "50 mm portrait lens": f = 50 mm, F/1.4 [`) && sent[0]!.text.includes('`requirement` {"action":"continue","requirement":"<id from the list>"}'), sent[0]!.text)
    const order = lead.trace.filter(r => (r.type === 'tool/call' && (r.data?.name === 'requirement' || r.data?.name === 'subagent')) || (r.type === 'user/message' && r.data?.source?.kind === SWITCH_KIND))
      .map(r => (r.type === 'tool/call' ? r.data.name : 'notice'))
    assert.deepEqual(order, ['subagent', 'requirement', 'notice', 'requirement', 'subagent', 'requirement'])
    // The lead chose; its second helper wrote the lead's requirement and solution, at once.
    const [listed, continued, current] = answersOf(lead.trace)
    assert.deepEqual([listed.ok, listed.binding, listed.requirements.length], [true, null, 1])
    assert.deepEqual([continued.ok, continued.binding.requirement, continued.binding.solution, continued.binding.bound_by], [true, first.id, 's1', 'agent'])
    assert.deepEqual([current.binding.requirement, current.binding.solution], [first.id, 's1'])
    assert.ok(results(two.trace, 'bash').every(text => !/has not chosen|did not run|nothing ran|\[os-optics:/i.test(text)), JSON.stringify(results(two.trace, 'bash')))
    assert.ok(!modesOf(two.trace).includes('read-only'), 'a helper started after the choice copies Workspace Write')
    assert.deepEqual(kit.calls().at(-1), { id: first.id, solution: 's1', workspace: ws.path, cwd: join(folder, 's1'), args: 'node commit project.json -m helper-after' })
    assert.equal(requirementsOf(ws).length, 1)
  })

  test('read-only until chosen, on the real runtime: an unbound lead\'s ls and cat run; a shell write is blocked by the sandbox and its result carries the choice; an escalation is refused with it; continue gives Workspace Write back and the same write works', async () => {
    const ws = await rt.addWorkspace({ name: 'read-only-until-chosen' })
    await converse(ws, 'Design a 50 mm F/1.4 portrait lens.', [
      [requirement({ action: 'new', name: '50 mm portrait lens', statement: 'f = 50 mm, F/1.4' })],
    ], 'RO FIRST DONE.')
    const [first] = requirementsOf(ws)
    const folder = join(ws.path, ...first.workdir.split('/'), 's1')
    const write = sh('printf \'probe\\n\' > probe.txt && echo WROTE-PROBE')
    const lead = await converse(ws, 'Continue the portrait lens.', [
      [sh('ls -a')],
      [sh(`cat .os-optics/designs/${first.id}/design.json`)],
      [write],
      [{ tool: 'bash', args: { description: 'OS Optics design step', command: 'printf x > escalated.txt', sandbox_permissions: 'workspace-write', justification: 'write the project file' } }],
      [requirement({ action: 'continue', requirement: first.id })],
      [write],
    ], 'RO DONE.')
    const ran = results(lead.trace, 'bash')
    assert.equal(ran.length, 5, JSON.stringify(ran))
    // Reads work as usual.
    assert.ok(ran[0]!.includes('.os-optics') && !ran[0]!.includes('[os-optics:') && !ran[0]!.includes('[sandbox:'), ran[0])
    assert.ok(ran[1]!.includes('"50 mm portrait lens"') && !ran[1]!.includes('[os-optics:'), ran[1])
    // The write: blocked by the runtime's sandbox (nothing was written), the result says why and gives the choice.
    assert.ok(ran[2]!.includes('[sandbox: file access denied under read-only mode]') && !ran[2]!.includes('WROTE-PROBE'), ran[2])
    assert.ok(ran[2]!.includes(`\n${BLOCKED}\n1. ${first.id} "50 mm portrait lens": f = 50 mm, F/1.4 [`) && ran[2]!.endsWith('Then run the command again.'), ran[2])
    assert.ok(!ran[2]!.includes('escalation available'), 'the escalation hint nobody could approve is gone')
    assert.equal(existsSync(join(ws.path, 'probe.txt')), false)
    // The escalation: refused before it ran, with the choice (not the runtime's "the user rejected escalating").
    assert.ok(ran[3]!.includes('This conversation has not chosen a requirement yet, and this workspace already has one. Nothing ran and no file was changed.'), ran[3])
    assert.ok(!/rejected escalating/.test(ran[3]!), ran[3])
    assert.equal(existsSync(join(ws.path, 'escalated.txt')), false)
    // continue: Workspace Write again (the Session's own log says so), and the same write works in the working folder.
    assert.ok(ran[4]!.includes('WROTE-PROBE') && !ran[4]!.includes('[sandbox:') && !ran[4]!.includes('[os-optics:'), ran[4])
    assert.equal(readFileSync(join(folder, 'probe.txt'), 'utf8'), 'probe\n')
    const switched = modesOf(lead.trace)
    assert.deepEqual(switched.slice(-2), ['read-only', 'workspace-write'], JSON.stringify(switched))
    const order = lead.trace.filter(r => r.type === 'sandbox/mode' || (r.type === 'tool/call' && (r.data?.name === 'bash' || r.data?.name === 'requirement')))
      .map(r => (r.type === 'sandbox/mode' ? r.data.mode : r.data.name))
    // Switched before the first write ran, and back between the choice and the write after it.
    const bashAt = order.flatMap((name, index) => (name === 'bash' ? [index] : []))
    assert.ok(order.lastIndexOf('read-only') < bashAt[2]!, JSON.stringify(order))
    assert.ok(order.lastIndexOf('requirement') < order.lastIndexOf('workspace-write') && order.lastIndexOf('workspace-write') < bashAt[4]!, JSON.stringify(order))
    assert.equal((await status(lead.id)).binding.design, first.id)
  })

  test('scenario 4: one conversation, several requirements: the assistant switches, the chat shows it and the binding the Viewer follows changes', async () => {
    const ws = await rt.addWorkspace({ name: 'scenario-4' })
    const kit = kitShim(ws)
    const one = await converse(ws, 'Design a 2x beam expander for 780 nm.', [
      [requirement({ action: 'new', name: '780 nm 2x beam expander', statement: '2x, 780 nm, 3 mm input' })],
      [sh(`"${kit.bin}" node commit project.json -m e-a1`)],
    ], 'E1 DONE.')
    const [a] = requirementsOf(ws)
    assert.deepEqual(markers(one.trace), [])
    assert.equal((await status(one.id)).binding.design, a.id)
    // The user raises a different requirement in the same conversation: a new one, then back to the first.
    const trace = await prompt(one.id, 'Now something else: a telescope objective, 200 mm F/8. Then go back to the expander.', [
      [requirement({ action: 'new', name: '200 mm F/8 objective', statement: 'Achromatic objective, f = 200 mm, F/8' })],
      [sh(`"${kit.bin}" node commit project.json -m e-b1`)],
      [requirement({ action: 'continue', requirement: a.id })],
      [sh(`"${kit.bin}" node commit project.json -m e-a2`)],
    ], 'E2 DONE.')
    const [, b] = requirementsOf(ws)
    assert.deepEqual([a.name, b.name], ['780 nm 2x beam expander', '200 mm F/8 objective'])
    // Every command went to the requirement the conversation was on at that moment, in its own folder.
    assert.deepEqual(kit.calls().map(c => [c.id, c.solution, c.args.split(' ').at(-1)]),
      [[a.id, 's1', 'e-a1'], [b.id, 's1', 'e-b1'], [a.id, 's1', 'e-a2']])
    assert.deepEqual(kit.calls().map(c => c.cwd), [a, b, a].map(r => join(ws.path, ...r.workdir.split('/'), 's1')))
    // The chat: one marker per switch, in order, each right after the call that switched.
    const shown = markers(trace)
    assert.deepEqual(shown.map(m => m.summary), [
      'Now working on requirement "200 mm F/8 objective", solution s1',
      'Now working on requirement "780 nm 2x beam expander", solution s1',
    ])
    assert.ok(shown[0]!.text.includes(`this conversation now works on requirement ${b.id} ("200 mm F/8 objective"), solution s1.`)
      && shown[0]!.text.includes(`Before, it worked on requirement ${a.id} ("780 nm 2x beam expander"), solution s1, which stays as it is.`), shown[0]!.text)
    const order = trace.filter(r => (r.type === 'tool/call' && (r.data?.name === 'requirement' || r.data?.name === 'bash')) || (r.type === 'user/message' && r.data?.source?.kind === SWITCH_KIND))
      .map(r => (r.type === 'tool/call' ? r.data.name : 'marker'))
    assert.deepEqual(order.slice(-6), ['requirement', 'marker', 'bash', 'requirement', 'marker', 'bash'])
    // The route (which the workbench reads to tell the Viewer the conversation's requirement) answers the last one.
    const end = await status(one.id)
    assert.deepEqual([end.binding.design, end.binding.variant, end.design.title], [a.id, 's1', '780 nm 2x beam expander'])
    assert.equal(contextAtEnd('E2 DONE.'), `${a.id}/s1`)
  })
})
