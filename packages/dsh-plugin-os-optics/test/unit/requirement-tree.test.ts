/**
 * The requirement tree on the Host (`design-binding.ts`), by plan item, on synthetic temporary workspaces and fake
 * runtime services:
 *
 * - P1.3 / P2.3: the registration's `name`, `requirement` and `revisions`, with `title` and `spec` kept in step; `new`
 *   takes a name and a statement; a record the Kit wrote outside the app lists and binds.
 * - P1.2 / D7: the tool `requirement`; what the model reads uses Requirement, Solution, Node.
 * - P2.1: the choice before the first write is the lead's (the lead refused until it chooses, the exact texts, a helper
 *   refused without counting, the notice to the lead, the two limits and the last resort, the person's answer).
 * - P2.2: the session context lists the workspace's requirements and says to bind first.
 * - P2.4: a switch of requirement or solution is one notice of the lead's next step.
 * - P3.2 / P3.6: `solution` through the Kit (and the Host's fallback without the command), solution folders, the earlier
 *   `main` and `variants/<name>` folders, `DSH_OSO_DESIGN_VARIANT` on every new binding.
 * - P6.2: History stays read-only and is adopted as a requirement.
 */
import { afterEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { KIT_COMMANDS, type CommandTable } from '../../src/command-tables.ts'
import {
  BINDINGS_FILE, CHOICE_ROWS, DENIAL_INFO_NAME, DesignBindings, SWITCH_KIND, TOOL_ACTIONS,
  TOOL_DESCRIPTION, TOOL_PARAMETERS, blockedWrite, blockedWriteText, choiceLimit, choiceMessage, createDesign, defaultSolution, deniedPaths, denials, designDir, folderContextText,
  gbkReadAsUtf8, helperChoiceMessage, installDesignBinding, kitSolutionAnswer, listDesigns, listSolutions, nameOf, namesDenial, readDesign, readOnlyCommand, renameDesign,
  shellDenial, solutionNameProblem, solutionStart, solutionStatuses, statementOf, statementText, suggestSolutionName, switchKind, toolDocument,
  withoutEscalationHint, withoutPreambleErrors, withoutPreambleText, type DesignSeeder, type KitHostRunner,
} from '../../src/design-binding.ts'
import {
  BINDING_ENV, CHOICE_REFUSALS_AUTONOMOUS, CHOICE_REFUSALS_NEVER, CHOICE_REFUSALS_UNKNOWN_MODE, DESIGN_BINDING_ACTIONS, parseDesignBindingRequest, solutionOf,
  type DesignBinding, type DesignSummary,
} from '../../src/design-binding-contract.ts'
import type { HeaderLike } from '../../src/identity-env.ts'
import type { DesignMode } from '../../src/policy.ts'
import { fakeSeeder, nodeTree, type SeedCall } from '../fixtures/design-seed/fake.ts'

const roots: string[] = []
function tmp(): string {
  const dir = mkdtempSync(join(tmpdir(), 'oso-requirement-tree-'))
  roots.push(dir)
  return dir
}
afterEach(() => { while (roots.length > 0) rmSync(roots.pop()!, { recursive: true, force: true }) })

// ------------------------------------------------------------------------------------------------ fake runtime host

type Listener = (exec: any, next: () => Promise<any>) => Promise<any>
type PostListener = (exec: any, result: any, next: () => Promise<any>) => Promise<any>
/** A Session as the gate sees it: its header and its log (`append`, the runtime's `Session.append`). */
interface FakeSession { header: HeaderLike & { cwd?: string }; events: { type: string; data: any }[]; append(type: string, data: unknown): unknown }
interface FakeAgent { id: string; status: string; session: FakeSession }
interface KitCall { args: readonly string[]; workspace: string; env: NodeJS.ProcessEnv }
/** What one call came to: the gate before, the result the tool gave (undefined: it did not run), the gate after, and
 *  the text the model reads. */
interface Ran { pre: any; result: any; post: any; text: string }

/** A Session's log: the runtime's `sandbox/mode` events (the last one is its override, as `overrideOf` folds it). */
function fakeSession(header: FakeSession['header'], mode: string | null): FakeSession {
  const events: FakeSession['events'] = mode === null ? [] : [{ type: 'sandbox/mode', data: { mode } }]
  return { header, events, append(type, data) { events.push({ type, data }); return { type, data } } }
}
const overrideOf = (session: FakeSession): string | undefined => session.events.filter(e => e.type === 'sandbox/mode').at(-1)?.data.mode
/** The runtime's escalation hint after a denial, as the bash tool renders it. */
const HINT = '[sandbox: escalation available — retry this exact command once with sandbox_permissions (the narrowest wider mode that suffices) + justification; the approval prompt asks the user]'
/** How a call behaves when it runs: `writes` a file (blocked in read-only: a command's stderr has the denial and it
 *  exits 1, `sandbox.denied`; `quiet`: it went on after the blocked write and exited 0; a file tool fails with
 *  `FS_SANDBOX_DENIED`); or a command's own `stderr` and `exitCode` (the runtime marks a denial as it does: a failure
 *  with one of its English words). */
interface Behaviour { writes?: boolean; quiet?: boolean; stdout?: string; stderr?: string; exitCode?: number }
const RUNTIME_WORDS = ['access is denied', 'access to the path', 'permission denied', 'operation not permitted', 'read-only file system']
/** The result a call gets from the runtime in `mode`, rendered as the bash and pwsh tools render it. */
function sandboxResult(name: string, args: Record<string, unknown>, mode: string, behaviour: Behaviour = {}): any {
  const blocked = behaviour.writes === true && mode === 'read-only'
  if (name === 'bash' || name === 'pwsh') {
    const stderr = behaviour.stderr ?? (blocked ? 'bash: line 1: project.json: Read-only file system\n' : '')
    const exitCode = behaviour.exitCode ?? (blocked && behaviour.quiet !== true ? 1 : 0)
    const denied = mode !== 'danger-full-access' && exitCode !== 0 && RUNTIME_WORDS.some(word => stderr.toLowerCase().includes(word))
    const stdout = behaviour.stdout ?? (blocked && exitCode !== 0 ? '' : 'done\n')
    let text = stdout
    if (stderr !== '') text += `${text === '' || text.endsWith('\n') ? '' : '\n'}[stderr]\n${stderr}`
    if (text === '') text = '(no output)'
    const markers = [...(denied ? ['[sandbox: file access denied under read-only mode]', HINT] : []), ...(exitCode !== 0 ? [`[exit code: ${exitCode}]`] : [])]
    if (markers.length > 0) text += `${text.endsWith('\n') ? '' : '\n'}${markers.join('\n')}`
    return { isError: false, value: { kind: 'foreground', exitCode, signal: null, timedOut: false, aborted: false, timeoutMs: 120000,
      stdout: { text: stdout, truncated: false }, stderr: { text: stderr, truncated: false }, sandbox: { mode, denied } }, content: [{ type: 'text', text }] }
  }
  if (blocked) {
    const message = `cannot write "${String(args.file_path)}": file access denied under read-only mode`
    return { isError: true, error: { message, info: { name: 'FsError', code: 'FS_SANDBOX_DENIED' } },
      content: [{ type: 'text', text: `${message}\n[sandbox: file access denied under read-only mode]` }] }
  }
  return { isError: false, value: { ok: true }, content: [{ type: 'text', text: 'ok' }] }
}

let clock = 0
function host(options: { data?: string; mode?: DesignMode; unreadableMode?: boolean; firstMessage?: string; seed?: DesignSeeder
  /** Awaited before the session log is read (the first message): undefined goes on at once. */
  observe?: () => Promise<void> | undefined
  /** The sandbox policy: its default mode (default `workspace-write`, as OS Optics deploys it); false: none composed. */
  sandbox?: false | { defaultMode?: string }
  /** The commands' temp folder (default: the plugin's, `os.tmpdir()`, which holds every `tmp()` folder). */
  temp?: string
  kit?: (call: KitCall) => { exit: number | string | null; stdout: string; stderr?: string } } = {}) {
  let preExecute: Listener | undefined
  let postExecute: PostListener | undefined
  let preStep: ((payload: any, next: () => Promise<any>) => Promise<any>) | undefined
  let context: any
  let route: any
  const tools = new Map<string, any>()
  const agents = new Map<string, FakeAgent>()
  const store = new DesignBindings()
  const warnings: string[] = []
  const kitCalls: KitCall[] = []
  const policy = options.sandbox === false ? undefined : { defaultMode: options.sandbox?.defaultMode ?? 'workspace-write', overrideOf }
  const ctx = {
    logger: { warn: (m: string) => warnings.push(m), info: () => {} },
    get: (name: string): unknown => {
      if (name === 'agents') return { get: (id: string) => agents.get(id), list: () => [...agents.values()] }
      if (name === 'sessions') return { get: (id: string) => (agents.has(id) ? { header: agents.get(id)!.session.header } : undefined) }
      if (name === 'workingDirectory') return { get: (session: { header: { cwd?: string } }) => session.header.cwd, set: async (_a: unknown, path: string) => path }
      if (name === 'sandboxPolicy') return policy
      if (name === 'sessionQuery') {
        return { observeSession: async () => (await options.observe?.(), {
          events: [{ type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: options.firstMessage ?? 'Design a 2x beam expander for 780 nm,\n3 mm input beam, shortest length' }] } }],
          [Symbol.dispose]() {},
        }) }
      }
      return undefined
    },
    on: (event: string, listener: any) => {
      if (event === 'tools/pre-execute') preExecute = listener
      if (event === 'tools/post-execute') postExecute = listener
      if (event === 'agent/pre-step') preStep = listener
    },
    inject: (_names: string[], callback: (child: any) => void) => {
      callback({
        tools: { register: (def: { name: string }) => { tools.set(def.name, def); return () => {} } },
        connection: { fetch: { register: (r: unknown) => { route = r; return async () => {} } } },
        systemPrompt: { context: (entry: unknown) => { context = entry; return () => {} }, getContextOrder: () => 100 },
        effect: (execute: () => () => void) => { execute() },
      })
    },
  }
  let ids = 0
  const kit: KitHostRunner | undefined = options.kit === undefined ? undefined : async (args, workspace, env) => {
    const call = { args, workspace, env }
    kitCalls.push(call)
    return options.kit!(call)
  }
  installDesignBinding(ctx as never, options.data === undefined ? {} : { OS_OPTICS_DATA_DIR: options.data }, {
    store, mode: async () => { if (options.unreadableMode === true) throw new Error('no settings'); return options.mode ?? 'autonomous' }, seed: options.seed ?? fakeSeeder(),
    now: () => new Date(Date.UTC(2026, 11, 18, 9, 0, 0, clock++)),
    newId: () => `d-${(0xb00000 + ids++).toString(16).padStart(12, '0')}`,
    ...(kit === undefined ? {} : { kit }), ...(options.temp === undefined ? {} : { temp: options.temp }),
  })
  /**
   * A live Agent. Its Session starts with the override the permission presets seed (`workspace-write`), or `mode`
   * (null: none); a helper copies its parent's override at its start, as the runtime does.
   */
  const addAgent = (id: string, cwd: string, parent?: string, status = 'idle', mode?: string | null): FakeAgent => {
    const header = { id, cwd, ...(parent === undefined ? {} : { origin: 'subagent', parentSession: parent }) }
    const inherited = parent === undefined || agents.get(parent) === undefined ? undefined : overrideOf(agents.get(parent)!.session)
    const agent: FakeAgent = { id, status, session: fakeSession(header, mode !== undefined ? mode : inherited ?? 'workspace-write') }
    agents.set(id, agent)
    return agent
  }
  let calls = 0
  /** A call as the runtime hands it to both listeners: one object, from the gate before to the gate after. */
  const execOf = (agent: FakeAgent, name: string, args: unknown): any => ({ callId: `call-${calls++}`, name, arguments: Object.freeze(args), agent })
  const call = async (agent: FakeAgent, name: string, args: unknown, decision: any = { kind: 'allow' }): Promise<any> =>
    preExecute!(execOf(agent, name, args), async () => decision)
  /** The mode a Session's next confined call runs in. */
  const modeOf = (agent: FakeAgent): string | undefined => overrideOf(agent.session) ?? policy?.defaultMode
  /** The modes a Session's log was switched to, in order. */
  const modes = (agent: FakeAgent): string[] => agent.session.events.filter(e => e.type === 'sandbox/mode').map(e => e.data.mode)
  /** The gate before a call, and the mode it then runs in (resolved as the tools do, when they start). */
  const begin = async (agent: FakeAgent, name: string, args: Record<string, unknown>): Promise<{ exec: any; pre: any; mode: string }> => {
    const exec = execOf(agent, name, args)
    const pre = await preExecute!(exec, async () => ({ kind: 'allow' }))
    return { exec, pre, mode: modeOf(agent)! }
  }
  /** The gate after a call that ran, and the text the model reads. */
  const finish = async (exec: any, result: any): Promise<{ post: any; text: string }> => {
    const post = await postExecute!(exec, result, async () => ({ kind: 'accept' }))
    const blocks = post.kind === 'block' ? post.feedback : post.content ?? result.content
    return { post, text: blocks.map((b: { text?: string }) => b.text ?? '').join('') }
  }
  /** One call as the runtime runs it: the gate before; if it runs, the result the sandbox gives it, then the gate after. */
  const run = async (agent: FakeAgent, name: string, args: Record<string, unknown>, behaviour: Behaviour = {}): Promise<Ran> => {
    const { exec, pre, mode } = await begin(agent, name, args)
    if (pre.kind !== 'allow') return { pre, result: undefined, post: undefined, text: pre.reason }
    const result = sandboxResult(name, args, mode, behaviour)
    return { pre, result, ...await finish(exec, result) }
  }
  /** The tool as the model calls it: the result value and the text the model reads. */
  const tool = async (agent: FakeAgent, args: Record<string, string>): Promise<{ value: any; read: any }> => {
    const def = tools.get('requirement')
    const value = await def.execute(args, { agent })
    return { value, read: JSON.parse(def.output.render(args, value)[0].text) }
  }
  /** One `agent/pre-step` of an agent (`messages`: what its inbox holds): the messages its step is entered with. */
  const step = async (agent: FakeAgent, messages: unknown[] = []): Promise<any[]> => (await preStep!({ agent }, async () => ({ kind: 'enter', messages }))).messages
  const post = async (body: unknown): Promise<{ status: number; body: any }> => {
    const response: Response = await route.fetch(new Request('http://x/', { method: 'POST', body: JSON.stringify(body) }))
    return { status: response.status, body: await response.json() }
  }
  return { store, agents, tools, addAgent, call, begin, finish, run, modeOf, modes, tool, step, post, warnings, kitCalls, contextText: (agent?: FakeAgent): string => context.text({ agent }) }
}
const allowed = (decision: any): void => assert.deepEqual(decision, { kind: 'allow' })
const denied = (decision: any, code: string): string => {
  assert.equal(decision.kind, 'deny', JSON.stringify(decision))
  assert.equal(decision.info.name, DENIAL_INFO_NAME)
  assert.equal(decision.info.code, code, decision.reason)
  return decision.reason as string
}
const WRITE = { command: 'os-optics project run project.json --out-dir results/a' }
const raw = (ws: string, id: string): any => JSON.parse(readFileSync(join(designDir(ws, id), 'design.json'), 'utf8'))

// ------------------------------------------------------------------------------------------------ P1.3, P2.3: the record

test('P1.3: new writes name and requirement, with title and spec in step; rename keeps the earlier statement as a dated revision', async () => {
  const ws = tmp()
  const h = host()
  const lead = h.addAgent('S-lead', ws)
  const statement = '2x Galilean beam expander for 780 nm.\nInput beam 3 mm (1/e2), output 6 mm.\nShortest overall length; catalog lenses preferred.'
  const made = await h.tool(lead, { action: 'new', name: '780 nm 2x beam expander', statement })
  assert.equal(made.value.ok, true, JSON.stringify(made.value))
  const id: string = made.value.binding.design
  const record = raw(ws, id)
  assert.deepEqual([record.name, record.requirement], ['780 nm 2x beam expander', statement])
  assert.equal(record.title, record.name, 'title follows name for earlier readers')
  assert.equal(record.spec, '2x Galilean beam expander for 780 nm. Input beam 3 mm (1/e2), output 6 mm. Shortest overall length; catalog lenses preferred.')
  assert.equal(record.revisions, undefined)
  assert.deepEqual([record.schema, record.v, record.created_by.root, record.source], ['os-optics.design', 1, 'S-lead', null])
  assert.match(record.workdir, /^designs\/780-nm-2x-beam-expander-[0-9a-f]{6}$/)
  // What the model reads: the name and the full statement, under the new words.
  assert.deepEqual([made.read.requirement.id, made.read.requirement.name, made.read.requirement.statement], [id, '780 nm 2x beam expander', statement])
  assert.equal(made.read.binding.solution, 's1')

  // rename: a new statement moves the earlier one to revisions; the id and the folder stay.
  const longer = `${statement}\nAdded: transmitted wavefront better than lambda/10.`
  const renamed = await h.tool(lead, { action: 'rename', name: '780 nm 2x expander (short)', statement: longer })
  assert.equal(renamed.value.ok, true, JSON.stringify(renamed.value))
  const after = raw(ws, id)
  assert.deepEqual([after.name, after.title, after.requirement], ['780 nm 2x expander (short)', '780 nm 2x expander (short)', longer])
  assert.equal(after.revisions.length, 1)
  assert.equal(after.revisions[0].requirement, statement)
  assert.match(after.revisions[0].at, /^2026-12-18T/)
  assert.deepEqual([after.id, after.workdir, after.created_at], [record.id, record.workdir, record.created_at])
  assert.ok(after.updated_at > record.updated_at)
  assert.equal(h.store.bindingFor('S-lead')?.dir, made.value.binding.dir, 'a rename never moves the working folder or the binding')
  // The name alone: no new revision. The same again: nothing written.
  await h.tool(lead, { action: 'rename', name: 'Expander' })
  assert.equal(raw(ws, id).revisions.length, 1)
  const stamp = raw(ws, id).updated_at
  await h.tool(lead, { action: 'rename', name: 'Expander', statement: longer })
  assert.equal(raw(ws, id).updated_at, stamp)
  // At most 20 revisions are kept, oldest first.
  for (let n = 0; n < 25; n++) renameDesign({ now: () => new Date(Date.UTC(2027, 0, 1, 0, 0, n)) }, ws, id, { statement: `statement ${n}` })
  const many = readDesign(ws, id)!
  assert.equal(many.revisions!.length, 20)
  assert.equal(many.revisions!.at(-1)!.requirement, 'statement 23')
  assert.equal(statementOf(many), 'statement 24')
  // Refusals say what to do.
  const helper = h.addAgent('S-helper', ws, 'S-lead')
  assert.equal((await h.tool(helper, { action: 'rename', name: 'x' })).value.error.code, 'NOT_A_CONVERSATION')
  const empty = (await h.tool(lead, { action: 'rename' })).value
  assert.equal(empty.error.code, 'DESIGN_INVALID')
  assert.match(empty.error.message, /\{"action":"rename","name":"<short name>","statement":"<what is to be designed>"\}/)
  assert.equal((await h.tool(lead, { action: 'rename', requirement: 'legacy', name: 'x' })).value.error.code, 'DESIGN_INVALID')
  assert.equal((await h.tool(lead, { action: 'rename', requirement: 'd-ffffffffffff', name: 'x' })).value.error.code, 'DESIGN_NOT_FOUND')
})

test('a registration records who wrote each statement and keeps the first one, as the Kit describes it for a host', async () => {
  const ws = tmp()
  const h = host({ firstMessage: 'A 2x expander, please' })
  const now = (n: number) => ({ now: () => new Date(Date.UTC(2027, 0, 1, 0, 0, n)) })
  const lead = h.addAgent('S-lead', ws)
  const made = await h.tool(lead, { action: 'new', name: 'Expander', statement: 'A 2x expander for 780 nm.' })
  const id: string = made.value.binding.design
  assert.deepEqual(raw(ws, id).original, { requirement: 'A 2x expander for 780 nm.', by: 'assistant' })
  await h.tool(lead, { action: 'rename', statement: 'A 3x expander for 780 nm.' })
  renameDesign(now(1), ws, id, { statement: '', by: 'user' })
  renameDesign(now(2), ws, id, { statement: 'A 4x expander.', by: 'user' })
  const entries = raw(ws, id).revisions
  assert.deepEqual(entries.map((r: any) => [r.requirement, r.by]), [['A 2x expander for 780 nm.', 'assistant'], ['A 3x expander for 780 nm.', 'user'], ['', 'user']])
  assert.equal(raw(ws, id).original.requirement, 'A 2x expander for 780 nm.')
  // A derived requirement that keeps the statement keeps its author.
  const derived = createDesign({ ...now(3), newId: () => 'd-0000000000aa' }, ws, { name: 'x', root: 'S-lead', source: null })
  assert.equal(raw(ws, derived.id).original, undefined, 'no statement yet')
  renameDesign(now(4), ws, derived.id, { statement: 'First.', by: 'user' })
  assert.deepEqual([raw(ws, derived.id).original, raw(ws, derived.id).revisions], [{ requirement: 'First.', by: 'user' }, undefined])

  // The person's own first message is the person's.
  const other = tmp()
  const auto = h.addAgent('S-auto', other)
  allowed(await h.call(auto, 'bash', WRITE))
  assert.deepEqual(raw(other, listDesigns(other)[0]!.id).original, { requirement: 'A 2x expander, please', by: 'user' })

  // An earlier record: entries stay as they are, unknown members and unreadable entries too, and no author is guessed.
  const file = join(designDir(ws, id), 'design.json')
  const { original: _, ...earlier } = raw(ws, id)
  const old = [{ at: '2026-12-01T00:00:00Z', requirement: 'one', note: 'kept' }]
  writeFileSync(file, JSON.stringify({ ...earlier, requirement: 'two', revisions: old }))
  assert.deepEqual(readDesign(ws, id)!.original, { requirement: 'one' })
  renameDesign(now(5), ws, id, { statement: 'three', by: 'assistant' })
  assert.deepEqual([raw(ws, id).revisions[0], raw(ws, id).revisions[1].by, raw(ws, id).original], [old[0], 'assistant', { requirement: 'one' }])
  for (const revisions of [[...old, 'damaged'], Array.from({ length: 20 }, (_, n) => ({ at: '2026-12-01T00:00:00Z', requirement: `r${n}` }))]) {
    writeFileSync(file, JSON.stringify({ ...earlier, requirement: 'two', revisions }))
    renameDesign(now(6), ws, id, { statement: 'three' })
    assert.equal(raw(ws, id).original, undefined, 'the first statement may be gone')
    assert.deepEqual(raw(ws, id).revisions.slice(0, -1), revisions.slice(-19))
    assert.equal(raw(ws, id).revisions.at(-1).by, undefined)
  }
})

test('P2.3: new needs a name; the statement falls back to the first user message only for the assistant; long texts are cut', async () => {
  const ws = tmp()
  const h = host({ firstMessage: 'Please design a 50 mm F/1.4 portrait lens.\r\nFull frame, low distortion.' })
  const lead = h.addAgent('S-lead', ws)
  const missing = (await h.tool(lead, { action: 'new', statement: 'f = 50 mm' })).value
  assert.equal(missing.error.code, 'DESIGN_INVALID')
  assert.match(missing.error.message, /`requirement` \{"action":"new","name":"<short name, at most 60 characters>","statement":"<what is to be designed/)
  assert.deepEqual(listDesigns(ws), [])
  const made = (await h.tool(lead, { action: 'new', name: 'Portrait lens' })).value
  assert.equal(readDesign(ws, made.binding.design)!.requirement, 'Please design a 50 mm F/1.4 portrait lens.\nFull frame, low distortion.')
  // The workbench's own "New requirement" keeps what the user typed (an empty statement stays empty).
  h.addAgent('S-user', ws)
  const typed = await h.post({ action: 'new', rootSessionId: 'S-user', name: 'Typed by the user' })
  assert.equal(typed.status, 200, JSON.stringify(typed.body))
  assert.deepEqual([typed.body.design.title, typed.body.design.spec, typed.body.design.statement], ['Typed by the user', '', ''])
  assert.equal(typed.body.binding.variant, 's1')
  // The earlier field names still work (title, spec), on the tool and on the route.
  const other = h.addAgent('S-other', ws)
  const old = (await h.tool(other, { action: 'new', title: 'Old spelling', spec: 'f = 35 mm' })).value
  assert.deepEqual([nameOf(readDesign(ws, old.binding.design)!), statementOf(readDesign(ws, old.binding.design)!)], ['Old spelling', 'f = 35 mm'])
  // Cut: 60 characters of name, 4000 of statement, 300 of one-line summary.
  const long = h.addAgent('S-long', ws)
  const big = (await h.tool(long, { action: 'new', name: 'N'.repeat(100), statement: `${'word '.repeat(1000)}end` })).value
  const record = readDesign(ws, big.binding.design)!
  assert.deepEqual([[...record.name!].length, [...record.requirement!].length, [...record.spec].length], [60, 4000, 300])
  assert.equal(statementText('  a  \r\n\r\n\r\n\r\n b\t \n'), 'a\n\n b')
  assert.equal(statementText(`${'x'.repeat(10)}…`, 11), `${'x'.repeat(10)}…`, 'a text cut once is not cut again')
})

test('P1.3: a record the Kit wrote outside the app (no workdir, created_by.root "kit", no title or spec) lists, shows and binds', async () => {
  const ws = tmp()
  const id = 'd-0123456789ab'
  const kitRecord = { schema: 'os-optics.design', v: 1, id, name: 'Kit-made expander', requirement: 'A 3x expander made from the command line.',
    created_at: '2026-12-18T08:00:00Z', updated_at: '2026-12-18T08:00:00Z', created_by: { root: 'kit' }, source: null, kit_extra: { kept: true } }
  mkdirSync(designDir(ws, id), { recursive: true })
  writeFileSync(join(designDir(ws, id), 'design.json'), JSON.stringify(kitRecord))
  nodeTree(designDir(ws, id), 'abcdef12', { project: { from: 'kit' } }, 'b1')
  mkdirSync(join(designDir(ws, id), 'solutions'), { recursive: true })
  writeFileSync(join(designDir(ws, id), 'solutions', 'b1.json'), JSON.stringify({ schema: 'os-optics-kit.tree.solution', v: 1, name: 'b1' }))
  const record = readDesign(ws, id)!
  assert.deepEqual([record.title, record.spec, record.created_by.root, record.workdir], ['Kit-made expander', 'A 3x expander made from the command line.', 'kit', undefined])
  const h = host()
  const lead = h.addAgent('S-lead', ws)
  const listed = (await h.tool(lead, { action: 'list' })).read
  assert.deepEqual(listed.requirements.map((r: any) => [r.id, r.name, r.statement]), [[id, 'Kit-made expander', 'A 3x expander made from the command line.']])
  const bound = (await h.tool(lead, { action: 'continue', requirement: id })).value
  assert.equal(bound.ok, true, JSON.stringify(bound))
  // Its only solution, in a solution folder made now and seeded from that solution's newest node.
  const after = raw(ws, id)
  assert.match(after.workdir, /^designs\/kit-made-expander-[0-9a-f]{6}$/)
  assert.deepEqual({ ...after, workdir: undefined }, { ...kitRecord, workdir: undefined }, 'every other field is kept as the Kit wrote it')
  assert.deepEqual([bound.binding.variant, bound.binding.dir], ['b1', join(ws, ...after.workdir.split('/'), 'b1')])
  assert.deepEqual(JSON.parse(readFileSync(join(bound.binding.dir, 'project.json'), 'utf8')), { from: 'kit' })
  assert.equal(h.store.envOf(h.store.bindingFor('S-lead'))[BINDING_ENV.variant], 'b1')
})

// ------------------------------------------------------------------------------------------------ P1.2, D7: the tool

test('the tool is `requirement`; actions solution (alias variant) and rename', async () => {
  const ws = tmp()
  const h = host()
  assert.deepEqual([...h.tools.keys()], ['requirement'])
  const def = h.tools.get('requirement')
  assert.equal(def.description, TOOL_DESCRIPTION)
  assert.deepEqual(def.parameters, TOOL_PARAMETERS)
  assert.deepEqual(TOOL_PARAMETERS.properties.action.enum, ['current', 'list', 'new', 'continue', 'solution', 'derive', 'show', 'rename'])
  assert.deepEqual([...TOOL_ACTIONS], [...TOOL_PARAMETERS.properties.action.enum])
  assert.deepEqual(Object.keys(TOOL_PARAMETERS.properties), ['action', 'requirement', 'query', 'name', 'statement', 'solution', 'from', 'source'])
  assert.deepEqual(TOOL_PARAMETERS.required, ['action'])
  // The route takes the new actions and field names too.
  for (const action of ['solution', 'rename', 'variant']) assert.ok(DESIGN_BINDING_ACTIONS.includes(action as never))
  assert.deepEqual(parseDesignBindingRequest({ action: 'solution', rootSessionId: 'S', solution: 'b2', from: 'current', locale: 'zh-CN' }),
    { action: 'solution', rootSessionId: 'S', solution: 'b2', from: 'current', locale: 'zh-CN' })
  const lead = h.addAgent('S-lead', ws)
  const made = await h.tool(lead, { action: 'new', name: 'Relay', statement: '1:1 relay' })
  assert.equal(made.value.ok, true)
  assert.equal((await h.tool(lead, { action: 'current' })).value.binding.design, made.value.binding.design)
  const unknown = await h.tool(lead, { action: 'drop' })
  assert.equal(unknown.value.error.code, 'DESIGN_INVALID')
  assert.match(unknown.value.error.message, /action must be one of current, list, new, continue, solution, derive, show, rename; for example `requirement` \{"action":"list"\}/)
})

test('P1.2: what the model reads of an answer names Requirement, Solution and Node only', async () => {
  const ws = tmp()
  const h = host()
  const lead = h.addAgent('S-lead', ws)
  const other = h.addAgent('S-other', ws)
  const made = await h.tool(lead, { action: 'new', name: 'Relay', statement: '1:1 relay, 532 nm' })
  nodeTree(designDir(ws, made.value.binding.design), 'abcdef12', undefined, 's1')
  await h.tool(other, { action: 'new', name: 'Relay two', statement: '2:1 relay' })
  const texts = [
    made.read, (await h.tool(lead, { action: 'current' })).read, (await h.tool(lead, { action: 'list' })).read,
    (await h.tool(lead, { action: 'show' })).read, (await h.tool(lead, { action: 'solution', solution: 'b', from: 'current' })).read,
    (await h.tool(lead, { action: 'continue', query: 'relay' })).read, (await h.tool(lead, { action: 'continue', requirement: 'd-ffffffffffff' })).read,
    (await h.tool(lead, { action: 'variant', name: 'c' })).read, (await h.tool(h.addAgent('S-new', tmp()), { action: 'current' })).read,
  ]
  for (const doc of texts) {
    const keys = new Set<string>()
    JSON.stringify(doc, (key, value) => { keys.add(key); return value })
    for (const old of ['design', 'designs', 'variant', 'branch', 'title', 'spec', 'base', 'dir']) assert.equal(keys.has(old), false, `${old} in ${JSON.stringify(doc)}`)
    const words = JSON.stringify(doc).replace(/DESIGN_[A-Z_]+/g, '').replace(/"bound_by":"[a-z]+"/g, '')
    assert.doesNotMatch(words, /\bvariants?\b|working cop|baseline|\bbranch/i, JSON.stringify(doc))
    assert.doesNotMatch(words.replace(new RegExp(ws.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&').replace(/\\\\/g, '(?:\\\\\\\\|/)'), 'g'), ''), /\bdesign\b(?!ed| tree| work)/i, JSON.stringify(doc))
  }
  const shown = texts[3]!
  assert.deepEqual(shown.solutions.map((s: any) => [s.name, s.newest_node]), [['s1', 'abcdef12']])
  assert.deepEqual([shown.newest_node.node_id, shown.newest_node.solution], ['abcdef12', 's1'])
  assert.deepEqual([texts[4]!.binding.solution, texts[4]!.binding.from_node, texts[4]!.started], ['b', 'abcdef12', true])
  assert.equal(texts[7]!.action, 'solution', 'the earlier action name reads as the new one')
  assert.match(texts[8]!.note, /No requirement is bound, and this workspace has none yet\. Before the first write, call `requirement` \{"action":"new"/)
  // A value that is no action result is passed through unchanged.
  assert.deepEqual(toolDocument({ ok: true }), { ok: true })
  // The description and the parameter texts: the same words.
  const said = [TOOL_DESCRIPTION, ...Object.values(TOOL_PARAMETERS.properties).map(p => p.description)].join('\n')
  assert.doesNotMatch(said, /\bvariants?\b|working cop|baseline|\bbranch/i)
  assert.doesNotMatch(said.replace(/DSH_OSO_DESIGN_\w*\*?/g, ''), /\bdesign\b(?!ed| tree)/i)
})

// ------------------------------------------------------------------------------------------------ P2.1: the choice

const DECIDE = 'Decide from the user\'s own words and the record. Taking an existing requirement up again is normal: a task outlives the conversation that started it.'
const DECIDE_AUTONOMOUS = `${DECIDE} Nobody can be asked now: continue the requirement the user means, otherwise start a new one.`
const DECIDE_USER_DIRECTED = `${DECIDE} If the user's message does not settle which one, ask the user one short question and end your turn with it; the user can also choose in the workbench.`
const READ_ONLY = 'Until it has chosen, this conversation\'s commands run read-only: reading works as usual; nothing can be written.'
/** What read-only changes besides writing, where a result has shown PowerShell in constrained language. */
const CONSTRAINED = 'PowerShell runs in constrained language then: cmdlets work, .NET method calls do not, '
  + 'and non-ASCII text printed by cmdlets may come out garbled; the Kit\'s JSON and the `requirement` tool are unaffected.'
const OWN_MODE = 'Until it has chosen, this conversation\'s file writes are refused; its commands run in the permission mode the user chose.'
const CONTINUE_LINE = 'To continue one of them, call `requirement` {"action":"continue","requirement":"<id from the list>"}'
const SHARED_LINE = 'Continuing a requirement that another conversation is working on right now gives this conversation its own solution of it; the other conversation keeps its solution.'
const NEW_LINE = 'To start a new requirement, call `requirement` {"action":"new","name":"<short name, at most 60 characters>","statement":"<what is to be designed, in the user\'s words, with its numbers and units>"}'
/** What a lead reads to choose, after the list: the two exact answers, what it may read first, what runs until then, how to decide. */
const CHOICE_BODY = (decide: string, rule = READ_ONLY): string[] => [
  CONTINUE_LINE,
  SHARED_LINE,
  NEW_LINE,
  'You may read before you choose: `requirement` {"action":"show","requirement":"<id from the list>"} gives a requirement\'s statement, solutions and newest node; '
    + 'for one that has nodes, `os-optics-kit node status --requirement <id>` gives its solutions, milestones and metrics.',
  rule,
  decide,
]
const EXPECTED_CHOICE = (rows: string[], decide: string, rule = READ_ONLY): string => [
  `This conversation has not chosen a requirement yet, and this workspace already has ${rows.length === 1 ? 'one' : rows.length}. Nothing ran and no file was changed. `
    + 'Which requirement this conversation serves is your decision as its lead; choose before writing:',
  ...rows,
  ...CHOICE_BODY(decide, rule),
  'Then run this call again. Writes are refused until this conversation has a requirement.',
].join('\n')
const HELPER_TOLD = 'You are a helper: you cannot make this choice, and the `requirement` tool refuses it for a helper. Tell your lead that it must choose a requirement before anything can be written, '
  + 'and stop writing until it has. The runtime has given your lead the list.'
const EXPECTED_HELPER = (count: string, rule = READ_ONLY): string => [
  `The lead of this conversation has not chosen a requirement yet, and this workspace already has ${count}. Nothing ran and no file was changed.`,
  HELPER_TOLD,
  rule,
].join('\n')
/** What a command's result gets after its own output when the read-only sandbox blocked a write: the list and the calls. */
const EXPECTED_BLOCKED = (rows: string[], decide: string): string => [
  '[os-optics: this conversation has not chosen a requirement, so its commands run read-only; the write above was blocked]',
  ...rows, CONTINUE_LINE, SHARED_LINE, NEW_LINE, decide, 'Then run the command again.',
].join('\n')
const EXPECTED_HELPER_BLOCKED = [
  '[os-optics: the lead of this conversation has not chosen a requirement, so its commands run read-only; the write above was blocked]', HELPER_TOLD,
].join('\n')
const LAST_RESORT_LINE = '[os-optics: this conversation had not chosen a requirement, so its commands ran read-only and the write above was blocked. '
  + 'As the last resort the runtime has now started a new requirement for it, named from the user\'s first message (the notice that follows says '
  + 'how to correct that), and its commands can write again: run the command again]'
/** The command's own result as the runtime rendered a blocked write, without the escalation hint. */
const BLOCKED_OUTPUT = '[stderr]\nbash: line 1: project.json: Read-only file system\n[sandbox: file access denied under read-only mode]\n[exit code: 1]'
const rowOf = (id: string, name: string, statement: string, updated: string, status = 'idle'): string =>
  `1. ${id} ${JSON.stringify(name)}: ${statement} [${status}; last activity ${updated.slice(0, 16).replace('T', ' ')} UTC]`
const WRITE_FILE = { file_path: 'project.json', content: '{}' }

test('P2.1 (points 2 and 6), read-only until chosen: a lead without a requirement runs its commands read-only; a blocked write and a file tool\'s write carry the list and the two exact answers at every step until it chooses; reads are free', async () => {
  const ws = tmp()
  const data = tmp()
  const h = host({ data })
  const first = h.addAgent('S-first', ws)
  const made = (await h.tool(first, { action: 'new', name: '780 nm 2x beam expander', statement: 'Galilean, 3 mm input,\nshortest length' })).value
  const id: string = made.binding.design
  assert.deepEqual(h.modes(first), ['workspace-write'], 'a conversation that chose before it ran anything is never switched')
  const second = h.addAgent('S-second', ws)
  // A call that is not a confined one (the requirement tool, a file read) switches nothing.
  allowed(await h.call(second, 'requirement', { action: 'list' }))
  allowed(await h.call(second, 'read', { file_path: join(ws, 'p.json') }))
  assert.deepEqual(h.modes(second), ['workspace-write'])
  // Answer-only work and lookups run as usual (the Kit's read commands among them); the first of them switched the
  // conversation to read-only, before it ran.
  const lookups = [['bash', { command: 'ls' }], ['bash', { command: 'os-optics-kit node log' }], ['read', { file_path: join(ws, 'p.json') }],
    ['bash', { command: `os-optics-kit node status --requirement ${id}` }], ['bash', { command: 'os-optics-kit requirement list' }]] as const
  for (const [name, args] of lookups) {
    const done = await h.run(second, name, args)
    allowed(done.pre)
    assert.equal(done.text, name === 'read' ? 'ok' : 'done\n', 'a read is untouched')
  }
  assert.deepEqual(h.modes(second), ['workspace-write', 'read-only'])
  // No command is refused for what it might write, and nothing is pending before a write was blocked.
  allowed(await h.call(second, 'bash', WRITE))
  assert.equal((await h.post({ action: 'status', rootSessionId: 'S-second' })).body.choice, undefined, 'nothing is pending before a write')
  // Another listener's denial stands, and is no refusal of the choice.
  assert.equal((await h.call(second, 'write', WRITE_FILE, { kind: 'deny', reason: 'other' })).reason, 'other')
  await h.step(second)
  const blocked = await h.run(second, 'bash', WRITE, { writes: true })
  allowed(blocked.pre)
  const updated = (await h.tool(first, { action: 'list' })).value.designs[0].updated_at as string
  const row = rowOf(id, '780 nm 2x beam expander', 'Galilean, 3 mm input, shortest length', updated)
  // The command's own output, without the escalation hint nobody could approve, then the choice.
  assert.equal(blocked.text, `${BLOCKED_OUTPUT}\n${EXPECTED_BLOCKED([row], DECIDE_AUTONOMOUS)}`)
  assert.equal(blocked.post.kind, 'accept')
  assert.equal(h.store.bindingFor('S-second'), undefined)
  assert.equal(listDesigns(ws).length, 1, 'nothing was registered')
  assert.deepEqual(readdirSync(join(ws, 'designs')).length, 1, 'no folder was made')
  assert.deepEqual((await h.post({ action: 'status', rootSessionId: 'S-second' })).body.choice, { refusals: 1, limit: CHOICE_REFUSALS_AUTONOMOUS })
  // The read the texts name works without a requirement and changes nothing; reads stay free after a refusal.
  const shown = (await h.tool(second, { action: 'show', requirement: id })).read
  assert.deepEqual([shown.ok, shown.binding, shown.requirement.name, shown.requirement.statement], [true, null, '780 nm 2x beam expander', 'Galilean, 3 mm input,\nshortest length'])
  for (const [name, args] of lookups) assert.doesNotMatch((await h.run(second, name, args)).text, /os-optics:/)
  // Not once: the next step's file write is refused before it runs (its path is declared), with the same list.
  await h.step(second)
  assert.equal(denied(await h.call(second, 'write', WRITE_FILE), 'REQUIREMENT_CHOICE'), EXPECTED_CHOICE([row], DECIDE_AUTONOMOUS))
  assert.deepEqual((await h.post({ action: 'status', rootSessionId: 'S-second' })).body.choice, { refusals: 2, limit: CHOICE_REFUSALS_AUTONOMOUS })
  // A command that went on after its blocked write and exited 0 (the runtime marks no denial then) is found by its stderr.
  await h.step(second)
  const quiet = await h.run(second, 'bash', { command: 'printf x > project.json; echo done' }, { writes: true, quiet: true })
  assert.equal(quiet.result.value.sandbox.denied, false)
  assert.equal(quiet.text, `done\n[stderr]\nbash: line 1: project.json: Read-only file system\n\n${EXPECTED_BLOCKED([row], DECIDE_AUTONOMOUS)}`)
  assert.deepEqual((await h.post({ action: 'status', rootSessionId: 'S-second' })).body.choice, { refusals: 3, limit: CHOICE_REFUSALS_AUTONOMOUS })
  assert.equal(listDesigns(ws).length, 1)
  // The answer "continue": bound to the same requirement and tree, back in Workspace Write; the write runs.
  const chosen = (await h.tool(second, { action: 'continue', requirement: id })).value
  assert.deepEqual([chosen.binding.design, chosen.binding.variant], [id, 's1'])
  assert.deepEqual(h.modes(second), ['workspace-write', 'read-only', 'workspace-write'])
  const after = await h.run(second, 'bash', WRITE, { writes: true })
  allowed(after.pre)
  assert.equal(after.text, 'done\n')
  assert.equal(listDesigns(ws).length, 1)
  assert.equal((await h.post({ action: 'status', rootSessionId: 'S-second' })).body.choice, undefined)
  assert.equal(h.store.holdOf('S-second'), undefined)
  // The answer "new": a requirement the assistant named.
  const third = h.addAgent('S-third', ws)
  denied(await h.call(third, 'write', WRITE_FILE), 'REQUIREMENT_CHOICE')
  assert.equal(h.modeOf(third), 'read-only')
  const fresh = (await h.tool(third, { action: 'new', name: '1064 nm isolator', statement: 'Faraday isolator, 30 dB' })).value
  assert.equal(h.modeOf(third), 'workspace-write')
  allowed(await h.call(third, 'write', WRITE_FILE))
  assert.deepEqual(listDesigns(ws).map(r => r.name), ['780 nm 2x beam expander', '1064 nm isolator'])
  assert.notEqual(fresh.binding.design, id)
  assert.deepEqual(await h.step(third), [], 'a first binding the assistant made is no switch: no marker')
  // An empty workspace never asks and never runs read-only: its first write registers its first requirement, as
  // before. So does a workspace that only has History.
  const empty = tmp()
  const solo = h.addAgent('S-solo', empty)
  allowed(await h.call(solo, 'bash', { command: 'ls' }))
  allowed(await h.call(solo, 'bash', WRITE))
  assert.equal(h.store.ownBinding('S-solo')?.origin, 'auto')
  assert.deepEqual(h.modes(solo), ['workspace-write'])
  assert.deepEqual(await h.step(solo), [], 'the first requirement of an empty workspace needs no marker')
  const old = tmp()
  nodeTree(join(old, '.os-optics'), 'abcdef12')
  allowed(await h.call(h.addAgent('S-veteran', old), 'bash', WRITE))
  assert.equal(listDesigns(old).length, 1)
  // A helper's first write in an empty workspace still registers the conversation's first requirement (no choice exists).
  const bare = tmp()
  h.addAgent('S-bare', bare)
  allowed(await h.call(h.addAgent('S-bare-helper', bare, 'S-bare'), 'bash', WRITE))
  assert.equal(h.store.ownBinding('S-bare')?.origin, 'auto')
})

test('P2.1 (points 4 and 5, Autonomous): every write of one step gets the same choice; after three refused steps a further write starts a new requirement, and the lead is told how to correct it', async () => {
  assert.deepEqual([CHOICE_REFUSALS_AUTONOMOUS, CHOICE_REFUSALS_UNKNOWN_MODE, CHOICE_REFUSALS_NEVER, choiceLimit('autonomous'), choiceLimit('user-directed'), choiceLimit(undefined)], [3, 6, 0, 3, 0, 6])
  const ws = tmp()
  const h = host({ firstMessage: 'Now a telescope objective, 200 mm F/8' })
  const first = h.addAgent('S-first', ws)
  const id: string = (await h.tool(first, { action: 'new', name: 'Expander', statement: '2x' })).value.binding.design
  const before = readFileSync(join(designDir(ws, id), 'design.json'), 'utf8')
  const lead = h.addAgent('S-lead', ws)
  const pending = async (): Promise<unknown> => (await h.post({ action: 'status', rootSessionId: 'S-lead' })).body.choice
  const tail = (text: string): string => text.slice(text.indexOf('[os-optics:'))
  // One step of the model with three write calls at once: the file tool's is refused, the commands' writes are blocked;
  // all carry the same list, and the step counts once.
  assert.deepEqual(await h.step(lead), [])
  const batch = await Promise.all([h.run(lead, 'bash', WRITE, { writes: true }), h.run(lead, 'write', { file_path: 'a.json', content: '{}' }),
    h.run(lead, 'bash', { command: 'mkdir runs' }, { writes: true })])
  denied(batch[1]!.pre, 'REQUIREMENT_CHOICE')
  assert.equal(tail(batch[0]!.text), tail(batch[2]!.text))
  assert.match(batch[0]!.text, /Nobody can be asked now: continue the requirement the user means, otherwise start a new one\.\nThen run the command again\.$/)
  assert.match(batch[1]!.text, /Nobody can be asked now: continue the requirement the user means, otherwise start a new one\.$/m)
  assert.deepEqual(await pending(), { refusals: 1, limit: 3 })
  // Two more steps write without choosing: the same text; reads in between cost nothing.
  for (const refusals of [2, 3]) {
    assert.deepEqual(await h.step(lead), [])
    assert.equal((await h.run(lead, 'bash', { command: 'os-optics-kit requirement list' })).text, 'done\n')
    assert.equal(tail((await h.run(lead, 'bash', WRITE, { writes: true })).text), tail(batch[0]!.text))
    assert.equal(tail((await h.run(lead, 'bash', WRITE, { writes: true })).text), tail(batch[0]!.text), 'the same step again: not counted twice')
    assert.deepEqual(await pending(), { refusals, limit: 3 })
  }
  assert.equal(listDesigns(ws).length, 1, 'nothing was started while the refusals were under the limit')
  // The last resort: the fourth step writes again. The sandbox blocked that write; then the runtime starts a new
  // requirement (fallback name and statement from the first user message) on its first solution, gives the
  // conversation its mode back and says to run the command again. The existing requirement is byte-identical.
  assert.deepEqual(await h.step(lead), [])
  const last = await h.run(lead, 'bash', WRITE, { writes: true })
  assert.equal(last.text, `${BLOCKED_OUTPUT}\n${LAST_RESORT_LINE}`)
  const bound = h.store.bindingFor('S-lead')!
  assert.deepEqual([bound.origin, bound.variant], ['auto', 's1'])
  assert.notEqual(bound.design, id)
  assert.equal(h.modeOf(lead), 'workspace-write')
  const record = readDesign(ws, bound.design)!
  assert.deepEqual([record.name, record.requirement], ['Now a telescope objective, 200 mm F/8', 'Now a telescope objective, 200 mm F/8'])
  assert.equal(readFileSync(join(designDir(ws, id), 'design.json'), 'utf8'), before)
  assert.equal((await h.run(lead, 'bash', WRITE, { writes: true })).text, 'done\n')
  assert.equal(listDesigns(ws).length, 2)
  assert.equal(await pending(), undefined)
  // The lead is told (one notice at its next step): what happened, that nobody chose it, and the two calls that correct it.
  const said = await h.step(lead)
  assert.equal(said.length, 1)
  assert.deepEqual([said[0].role, said[0].source.kind, said[0].source.form], ['user', SWITCH_KIND, 'notice'])
  assert.equal(said[0].source.summary, 'No requirement was chosen: started the new requirement "Now a telescope objective, 200 mm F/8", solution s1')
  assert.equal(said[0].content[0].text, 'OS Optics requirement: this conversation kept writing without choosing a requirement, so as the last resort the runtime started a new one: '
    + `requirement ${bound.design} ("Now a telescope objective, 200 mm F/8"), solution s1, named from the user's first message. Nobody chose it, so it may be the wrong one; `
    + `the existing requirements are untouched. Its working folder is ${bound.dir}: shell commands without a workdir and relative file paths run there. `
    + 'If the user\'s request belongs to an existing requirement, continue that one now: `requirement` {"action":"continue","requirement":"<id from the list>"} (`requirement` {"action":"list"} shows them). '
    + 'If it is new, give it a proper name and statement: `requirement` {"action":"rename","name":"<short name>","statement":"<what is to be designed>"}.')
  assert.deepEqual(await h.step(lead), [], 'told once')
  // The person sees it too: the status answer names the binding as the runtime's own (`auto`).
  assert.equal((await h.post({ action: 'status', rootSessionId: 'S-lead' })).body.binding.origin, 'auto')
})

test('P2.1 (points 3 and 5, User-Directed, #54): the lead is told to ask the user and end its turn; the runtime never starts a requirement on its own, however often it is refused; the person still can', async () => {
  const ws = tmp()
  const h = host({ mode: 'user-directed' })
  const id: string = (await h.tool(h.addAgent('S-first', ws), { action: 'new', name: 'Expander', statement: '2x' })).value.binding.design
  const updated = (await h.tool(h.agents.get('S-first')!, { action: 'list' })).value.designs[0].updated_at as string
  const lead = h.addAgent('S-lead', ws)
  const expected = EXPECTED_BLOCKED([rowOf(id, 'Expander', '2x', updated)], DECIDE_USER_DIRECTED)
  // Well past the limit of the other modes: every refused step gets the same choice, and nothing is started.
  const past = CHOICE_REFUSALS_UNKNOWN_MODE * 2
  for (let refusal = 1; refusal <= past; refusal++) {
    await h.step(lead)
    assert.equal((await h.run(lead, 'bash', WRITE, { writes: true })).text, `${BLOCKED_OUTPUT}\n${expected}`, `refusal ${refusal}`)
    assert.deepEqual((await h.post({ action: 'status', rootSessionId: 'S-lead' })).body.choice, { refusals: refusal, limit: CHOICE_REFUSALS_NEVER })
  }
  // A file write is refused with the choice too, and still starts nothing.
  await h.step(lead)
  const written = await h.run(lead, 'write', WRITE_FILE, { writes: true })
  assert.equal(written.pre.kind, 'deny')
  assert.deepEqual([listDesigns(ws).length, h.store.ownBinding('S-lead')], [1, undefined], 'User-Directed mode starts no requirement on its own')
  // A runtime that reports no steps: each refused call is one refusal, and the last resort still never comes.
  const blind = h.addAgent('S-blind', ws)
  for (let refusal = 1; refusal <= past; refusal++) assert.match((await h.run(blind, 'bash', WRITE, { writes: true })).text, /the write above was blocked\]/)
  assert.ok(!(await h.run(blind, 'bash', WRITE, { writes: true })).text.endsWith(LAST_RESORT_LINE))
  assert.deepEqual([listDesigns(ws).length, h.store.ownBinding('S-blind')], [1, undefined])
  // A mode that cannot be read: both ways are named, and the last resort comes after the longer limit.
  assert.match(choiceMessage([{ id, title: 'Expander', spec: '2x', status: 'idle', updated_at: updated, source: null }]),
    /If the user's message does not settle which one: in User-Directed mode ask the user one short question and end your turn with it; in Autonomous mode continue the requirement the user means, otherwise start a new one\.$/m)
  const unknown = host({ unreadableMode: true })
  const uws = tmp()
  await unknown.tool(unknown.addAgent('S-first', uws), { action: 'new', name: 'Expander', statement: '2x' })
  const guess = unknown.addAgent('S-guess', uws)
  for (let refusal = 1; refusal <= CHOICE_REFUSALS_UNKNOWN_MODE; refusal++) {
    await unknown.step(guess)
    assert.match((await unknown.run(guess, 'bash', WRITE, { writes: true })).text, /the write above was blocked\]/)
  }
  assert.equal(listDesigns(uws).length, 1, 'six refused steps start nothing')
  await unknown.step(guess)
  allowed((await unknown.run(guess, 'write', WRITE_FILE, { writes: true })).pre)
  assert.deepEqual([listDesigns(uws).length, unknown.store.ownBinding('S-guess')?.origin], [2, 'auto'])
})

test('P2.1 (point 1): a helper cannot choose: its blocked writes carry the helper\'s text without counting or starting anything, and the lead is sent the choice once', async () => {
  const ws = tmp()
  const h = host()
  const id: string = (await h.tool(h.addAgent('S-first', ws), { action: 'new', name: 'Expander', statement: '2x' })).value.binding.design
  const updated = (await h.tool(h.agents.get('S-first')!, { action: 'list' })).value.designs[0].updated_at as string
  const lead = h.addAgent('S-lead', ws, undefined, 'running')
  const one = h.addAgent('S-helper-1', ws, 'S-lead', 'running')
  const two = h.addAgent('S-helper-2', ws, 'S-lead', 'running')
  // Both helpers write, again and again, in many steps: every write is blocked and carries the helper's text; a file
  // tool's write is refused with it; no requirement is started, and none of it counts for the lead.
  const texts = new Set<string>()
  for (let round = 0; round < 8; round++) {
    for (const helper of [one, two]) {
      await h.step(helper)
      texts.add((await h.run(helper, 'bash', WRITE, { writes: true })).text)
      assert.equal((await h.run(helper, 'bash', { command: 'os-optics-kit node log' })).text, 'done\n')
    }
  }
  assert.deepEqual([...texts], [`${BLOCKED_OUTPUT}\n${EXPECTED_HELPER_BLOCKED}`])
  assert.equal(denied(await h.call(one, 'write', WRITE_FILE), 'REQUIREMENT_CHOICE'), EXPECTED_HELPER('one'))
  assert.deepEqual([h.modeOf(one), h.modeOf(two), h.modeOf(lead)], ['read-only', 'read-only', 'workspace-write'], 'the helpers ran, the lead did not yet')
  // The helper's texts name no call (it could make none of them) and do not tell it to ask the user.
  for (const text of [...texts, EXPECTED_HELPER('one')]) assert.doesNotMatch(text, /\{"action"|run this call again|run the command again|ask the user/)
  assert.deepEqual([listDesigns(ws).length, h.store.bindingFor('S-lead'), h.store.bindingFor('S-helper-1')], [1, undefined, undefined])
  assert.deepEqual((await h.post({ action: 'status', rootSessionId: 'S-lead' })).body.choice, { refusals: 0, limit: 3 }, 'pending, and the lead has used none of its refusals')
  // The lead is sent the choice, once, at its next step: the list, the exact calls, how to decide.
  const said = await h.step(lead)
  assert.equal(said.length, 1)
  assert.deepEqual([said[0].role, said[0].source.kind, said[0].source.form, said[0].source.summary], ['user', SWITCH_KIND, 'notice', 'A requirement must be chosen before this conversation can write'])
  assert.equal(said[0].content[0].text, [
    'OS Optics requirement choice: a helper of this conversation tried to write, but this conversation has no requirement yet, so nothing was written. This workspace already has one. '
      + 'Only you, its lead, can choose; your helpers cannot write until you have:',
    rowOf(id, 'Expander', '2x', updated),
    ...CHOICE_BODY(DECIDE_AUTONOMOUS),
    'Then tell your helpers to go on. Writes of this conversation, your helpers\' included, are refused until it has a requirement.',
  ].join('\n'))
  await h.run(one, 'bash', WRITE, { writes: true })
  assert.deepEqual(await h.step(lead), [], 'once')
  // The lead's own writes then count from one, as if no helper had written. A helper started now copies the lead's
  // read-only, and is held as the lead's.
  assert.match((await h.run(lead, 'bash', WRITE, { writes: true })).text, /the write above was blocked\]/)
  assert.deepEqual((await h.post({ action: 'status', rootSessionId: 'S-lead' })).body.choice, { refusals: 1, limit: 3 })
  const late = h.addAgent('S-helper-3', ws, 'S-lead', 'running')
  const idle = h.addAgent('S-helper-4', ws, 'S-lead', 'running')
  assert.deepEqual([h.modes(late), h.modes(idle)], [['read-only'], ['read-only']])
  assert.equal((await h.run(late, 'bash', WRITE, { writes: true })).text, `${BLOCKED_OUTPUT}\n${EXPECTED_HELPER_BLOCKED}`)
  assert.deepEqual(h.store.holdOf('S-helper-3'), { root: 'S-lead', before: 'workspace-write' })
  // The lead chooses while its helpers are still running (nothing is rebound under them: they had no requirement):
  // every Session of the conversation is back in Workspace Write, the lead first, also the helper that has not run
  // anything yet; the helpers write the lead's requirement from then on.
  const chosen = (await h.tool(lead, { action: 'continue', requirement: id })).value
  assert.equal(chosen.ok, true, JSON.stringify(chosen))
  assert.deepEqual([one, two, late, idle, lead].map(agent => h.modeOf(agent)), ['workspace-write', 'workspace-write', 'workspace-write', 'workspace-write', 'workspace-write'])
  assert.deepEqual(h.store.heldSessions(), [])
  assert.equal((await h.run(one, 'bash', WRITE, { writes: true })).text, 'done\n')
  assert.equal((await h.run(two, 'bash', WRITE, { writes: true })).text, 'done\n')
  assert.deepEqual([h.store.bindingFor('S-helper-1')?.design, listDesigns(ws).length], [id, 1])
  // A lead that chooses before it read the notice is not told to choose afterwards; the Chinese workbench reads Chinese.
  const ws2 = tmp()
  const zh = host()
  const other: string = (await zh.tool(zh.addAgent('S-first', ws2), { action: 'new', name: '扩束镜', statement: '2 倍' })).value.binding.design
  const lead2 = zh.addAgent('S-lead', ws2)
  const helper2 = zh.addAgent('S-helper', ws2, 'S-lead')
  await zh.run(helper2, 'bash', WRITE, { writes: true })
  await zh.tool(lead2, { action: 'continue', requirement: other })
  assert.deepEqual(await zh.step(lead2), [])
  const lead3 = zh.addAgent('S-lead-3', ws2)
  await zh.run(zh.addAgent('S-helper-3', ws2, 'S-lead-3'), 'bash', WRITE, { writes: true })
  assert.equal((await zh.step(lead3))[0].source.summary, '此对话需要先选定需求才能写入')
})

test('P2.1 (point 3): the person settles a pending choice in the workbench: one click binds, also while the assistant is inside its turn, and the lead is told', async () => {
  const ws = tmp()
  const h = host({ mode: 'user-directed', firstMessage: 'Continue the beam expander with an asphere' })
  const id: string = (await h.tool(h.addAgent('S-first', ws), { action: 'new', name: 'Expander', statement: '2x' })).value.binding.design
  const lead = h.addAgent('S-lead', ws, undefined, 'running')
  await h.step(lead)
  assert.match((await h.run(lead, 'bash', WRITE, { writes: true })).text, /the write above was blocked\]/)
  const status = (await h.post({ action: 'status', rootSessionId: 'S-lead', locale: 'en' })).body
  assert.deepEqual([status.binding, status.choice], [undefined, { refusals: 1, limit: CHOICE_REFUSALS_NEVER }])
  // "Continue" in the line over the chat: the existing route, although the conversation is working (it has no
  // requirement that could change under running work). The conversation is back in Workspace Write at once.
  const picked = await h.post({ action: 'continue', rootSessionId: 'S-lead', design: id, locale: 'en' })
  assert.deepEqual([picked.status, picked.body.binding.design, picked.body.binding.origin, picked.body.choice], [200, id, 'user', undefined], JSON.stringify(picked.body))
  assert.equal(h.modeOf(lead), 'workspace-write')
  // The lead is told at its next step (a first binding is otherwise no switch), and its write runs.
  const said = await h.step(lead)
  assert.equal(said.length, 1)
  assert.equal(said[0].source.summary, 'Now working on requirement "Expander", solution s1')
  assert.equal(said[0].content[0].text, `OS Optics requirement switch: this conversation now works on requirement ${id} ("Expander"), solution s1. The user chose this in the workbench. `
    + `Its working folder is ${picked.body.binding.dir}: shell commands without a workdir and relative file paths run there. Every command and file write from here on belongs to it. `
    + 'Its statement is the user\'s requirement and is changed only when the user asks.')
  // An existing requirement the person picked: its statement is the user's, the lead is not invited to rewrite it.
  assert.doesNotMatch(said[0].content[0].text, /rename|correct them/)
  assert.equal((await h.run(lead, 'bash', WRITE, { writes: true })).text, 'done\n')
  // Bound now: the route's rule for a working conversation is the old one.
  assert.equal((await h.post({ action: 'new', rootSessionId: 'S-lead', name: 'Other' })).status, 409)
  // "Start a new requirement" in the line: one click, named from the user's first message for the lead to correct.
  const lead2 = h.addAgent('S-lead-2', ws, undefined, 'running')
  denied(await h.call(lead2, 'write', WRITE_FILE), 'REQUIREMENT_CHOICE')
  const started = await h.post({ action: 'new', rootSessionId: 'S-lead-2', locale: 'en' })
  assert.deepEqual([started.status, started.body.binding.origin, started.body.design.title, started.body.design.statement],
    [200, 'user', 'Continue the beam expander with an asphere', 'Continue the beam expander with an asphere'], JSON.stringify(started.body))
  assert.notEqual(started.body.binding.design, id)
  assert.deepEqual(h.modes(lead2), ['workspace-write', 'read-only', 'workspace-write'])
  const told = await h.step(lead2)
  // Only a requirement just started from the line has a placeholder name and statement for the lead to correct.
  assert.equal(told[0].content[0].text, `OS Optics requirement switch: this conversation now works on requirement ${started.body.binding.design} ("Continue the beam expander with an asphere"), solution s1. `
    + `The user chose this in the workbench. Its working folder is ${started.body.binding.dir}: shell commands without a workdir and relative file paths run there. `
    + 'Every command and file write from here on belongs to it. It was started with the user\'s first message as its name and statement: if they do not say what is to be designed, '
    + 'correct them: `requirement` {"action":"rename","name":"<short name>","statement":"<what is to be designed>"}.')
  // Without a pending choice a new requirement still needs its name; and a first binding the person makes before the
  // assistant was ever refused is no switch (nobody was waiting for it).
  const idle = h.addAgent('S-idle', ws)
  const nameless = await h.post({ action: 'new', rootSessionId: 'S-idle' })
  assert.deepEqual([nameless.status, nameless.body.error.code], [400, 'DESIGN_INVALID'])
  assert.equal((await h.post({ action: 'continue', rootSessionId: 'S-idle', design: id })).status, 200)
  assert.deepEqual(await h.step(idle), [])
})

test('gate-intent: a first binding the person makes while the lead runs, before any refusal, reaches the lead with the switch notice', async () => {
  const ws = tmp()
  const h = host({ mode: 'user-directed' })
  const id: string = (await h.tool(h.addAgent('S-first', ws), { action: 'new', name: 'Expander', statement: '2x' })).value.binding.design
  // The lead is inside its turn and has only read so far: nothing was refused, no choice is pending.
  const lead = h.addAgent('S-lead', ws, undefined, 'running')
  await h.step(lead)
  allowed(await h.call(lead, 'bash', { command: 'ls' }))
  assert.equal((await h.post({ action: 'status', rootSessionId: 'S-lead' })).body.choice, undefined)
  // The person continues "Expander" from the header menu.
  const picked = await h.post({ action: 'continue', rootSessionId: 'S-lead', design: id, locale: 'en' })
  assert.deepEqual([picked.status, picked.body.binding.design, picked.body.binding.origin], [200, id, 'user'], JSON.stringify(picked.body))
  assert.deepEqual(h.modes(lead), ['workspace-write', 'read-only', 'workspace-write'])
  const said = await h.step(lead)
  assert.equal(said.length, 1, 'the lead is told the user chose')
  assert.equal(said[0].source.summary, 'Now working on requirement "Expander", solution s1')
  assert.equal(said[0].content[0].text, `OS Optics requirement switch: this conversation now works on requirement ${id} ("Expander"), solution s1. The user chose this in the workbench. `
    + `Its working folder is ${picked.body.binding.dir}: shell commands without a workdir and relative file paths run there. Every command and file write from here on belongs to it. `
    + 'Its statement is the user\'s requirement and is changed only when the user asks.')
  // A new requirement the person names and states in the header menu: the same, and its statement is the user's too.
  const lead2 = h.addAgent('S-lead-2', ws, undefined, 'running')
  await h.step(lead2)
  const made = await h.post({ action: 'new', rootSessionId: 'S-lead-2', name: 'Isolator', statement: 'Faraday isolator, 1064 nm, 30 dB', locale: 'en' })
  assert.equal(made.status, 200, JSON.stringify(made.body))
  const told = await h.step(lead2)
  assert.equal(told.length, 1)
  assert.match(told[0].content[0].text, /The user chose this in the workbench\..* Its statement is the user's requirement and is changed only when the user asks\.$/)
  assert.doesNotMatch(told[0].content[0].text, /rename|correct them/)
})

test('gate-intent: the count of refusals is per design mode: after User-Directed refusals (which have no last resort), Autonomous mode refuses with its own text before the last resort', async () => {
  const ws = tmp()
  const options: { mode: DesignMode } = { mode: 'user-directed' }
  const h = host(options)
  const id: string = (await h.tool(h.addAgent('S-first', ws), { action: 'new', name: 'Expander', statement: '2x' })).value.binding.design
  const lead = h.addAgent('S-lead', ws)
  for (let refusal = 1; refusal <= 4; refusal++) {
    await h.step(lead)
    assert.ok((await h.run(lead, 'bash', WRITE, { writes: true })).text.endsWith(`${DECIDE_USER_DIRECTED}\nThen run the command again.`))
  }
  assert.deepEqual((await h.post({ action: 'status', rootSessionId: 'S-lead' })).body.choice, { refusals: 4, limit: CHOICE_REFUSALS_NEVER })
  // The user switches to Autonomous mode (4 refusals are more than its limit of 3): the count starts again.
  options.mode = 'autonomous'
  assert.deepEqual((await h.post({ action: 'status', rootSessionId: 'S-lead' })).body.choice, { refusals: 0, limit: 3 })
  for (let refusal = 1; refusal <= CHOICE_REFUSALS_AUTONOMOUS; refusal++) {
    await h.step(lead)
    const reason = refusal === 2 ? denied(await h.call(lead, 'write', WRITE_FILE), 'REQUIREMENT_CHOICE') : (await h.run(lead, 'bash', WRITE, { writes: true })).text
    assert.ok(reason.endsWith(refusal === 2 ? `${DECIDE_AUTONOMOUS}\nThen run this call again. Writes are refused until this conversation has a requirement.` : `${DECIDE_AUTONOMOUS}\nThen run the command again.`), reason)
    assert.deepEqual((await h.post({ action: 'status', rootSessionId: 'S-lead' })).body.choice, { refusals: refusal, limit: 3 })
  }
  assert.equal(listDesigns(ws).length, 1, 'nothing was started while the lead was refused')
  await h.step(lead)
  assert.ok((await h.run(lead, 'bash', WRITE, { writes: true })).text.endsWith(LAST_RESORT_LINE))
  assert.equal(h.store.ownBinding('S-lead')?.origin, 'auto')
  assert.notEqual(h.store.bindingFor('S-lead')?.design, id)
})

test('a pending choice survives a restart: the workbench still offers it, the count goes on, and it is gone from the file once settled', async () => {
  const ws = tmp()
  const data = tmp()
  const file = join(data, ...BINDINGS_FILE)
  const kept = (): any => JSON.parse(readFileSync(file, 'utf8')).choices
  const first = host({ data })
  const id: string = (await first.tool(first.addAgent('S-first', ws), { action: 'new', name: 'Expander', statement: '2x' })).value.binding.design
  assert.equal(kept(), undefined)
  for (const session of ['S-lead', 'S-other']) {
    const lead = first.addAgent(session, ws)
    for (let refusal = 1; refusal <= 2; refusal++) {
      await first.step(lead)
      denied(await first.call(lead, 'write', WRITE_FILE), 'REQUIREMENT_CHOICE')
    }
  }
  // One whose helper only was refused: pending, and its lead has used none of its refusals.
  first.addAgent('S-asked', ws)
  await first.run(first.addAgent('S-helper', ws, 'S-asked'), 'bash', WRITE, { writes: true })
  assert.deepEqual(kept(), { 'S-asked': { refusals: 0 }, 'S-lead': { refusals: 2, mode: 'autonomous' }, 'S-other': { refusals: 2, mode: 'autonomous' } })

  // The app restarts. Step numbers start again there, so the next refused step is a new one whatever its number.
  const again = host({ data })
  const lead = again.addAgent('S-lead', ws, undefined, 'idle', 'read-only')
  const other = again.addAgent('S-other', ws, undefined, 'idle', 'read-only')
  const pending = async (session: string): Promise<unknown> => (await again.post({ action: 'status', rootSessionId: session })).body.choice
  const asked = again.addAgent('S-asked', ws)
  again.addAgent('S-first', ws)
  assert.deepEqual([await pending('S-lead'), await pending('S-other'), await pending('S-asked'), await pending('S-first')],
    [{ refusals: 2, limit: 3 }, { refusals: 2, limit: 3 }, { refusals: 0, limit: 3 }, undefined])
  assert.equal((await again.tool(asked, { action: 'continue', requirement: id })).value.ok, true)
  await again.step(lead)
  denied(await again.call(lead, 'write', WRITE_FILE), 'REQUIREMENT_CHOICE')
  assert.deepEqual(kept()['S-lead'], { refusals: 3, mode: 'autonomous' })
  await again.step(lead)
  allowed(await again.call(lead, 'write', WRITE_FILE))
  assert.equal(again.store.bindingFor('S-lead')?.origin, 'auto', 'the last resort, not three refusals later')
  assert.deepEqual(kept(), { 'S-other': { refusals: 2, mode: 'autonomous' } })
  // The person's answer in the line works before the conversation did anything in this process; the lead is told.
  const started = await again.post({ action: 'new', rootSessionId: 'S-other', locale: 'en' })
  assert.deepEqual([started.status, started.body.binding?.origin], [200, 'user'], JSON.stringify(started.body))
  assert.equal(kept(), undefined)
  assert.equal((await again.step(other)).length, 1)

  // What cannot be read is left out, an entry of a bound conversation too; nothing else of the file is lost.
  const doc = JSON.parse(readFileSync(file, 'utf8'))
  writeFileSync(file, JSON.stringify({ ...doc, choices: { 'S-1': { refusals: 1, mode: 'later' }, 'S-2': { refusals: '1' }, 'S-3': null, 'S-4': { refusals: -1 }, 'S-lead': { refusals: 1 } } }))
  const tolerant = new DesignBindings().configure({ dataDir: data })
  assert.deepEqual(['S-1', 'S-2', 'S-3', 'S-4', 'S-lead'].map(root => tolerant.choiceOf(root)), [{ refusals: 1 }, undefined, undefined, undefined, undefined])
  writeFileSync(file, JSON.stringify({ ...doc, choices: ['S-1'] }))
  assert.equal(new DesignBindings().configure({ dataDir: data }).bindingFor('S-first')?.design, id)

  // A data folder that cannot be written: the choice works in memory, and the Host says what it could not write.
  const blocked = join(tmp(), 'file')
  writeFileSync(blocked, '')
  const memory = host({ data: blocked })
  const solo = memory.addAgent('S-solo', ws)
  await memory.step(solo)
  denied(await memory.call(solo, 'write', WRITE_FILE), 'REQUIREMENT_CHOICE')
  assert.deepEqual((await memory.post({ action: 'status', rootSessionId: 'S-solo' })).body.choice, { refusals: 1, limit: 3 })
  assert.match(memory.warnings.join('\n'), /could not write/)
})

/** Lets the macrotask queue run once: every promise chain started before has run up to its next real wait. */
const settle = (): Promise<void> => new Promise(resolve => setImmediate(resolve))

test('gate-intent race: the person\'s click while the last resort registers waits for it, and the registration never overwrites the click', async () => {
  const ws = tmp()
  let hold: Promise<void> | undefined
  const h = host({ observe: () => hold })
  const id: string = (await h.tool(h.addAgent('S-first', ws), { action: 'new', name: 'Expander', statement: '2x' })).value.binding.design
  const lead = h.addAgent('S-lead', ws, undefined, 'running')
  for (let refusal = 1; refusal <= CHOICE_REFUSALS_AUTONOMOUS; refusal++) {
    await h.step(lead)
    denied(await h.call(lead, 'write', WRITE_FILE), 'REQUIREMENT_CHOICE')
  }
  // The last resort starts (it reads the first message) and the person clicks "Continue Expander" in the same instant.
  let release!: () => void
  hold = new Promise(resolve => { release = resolve })
  await h.step(lead)
  const write = h.call(lead, 'write', WRITE_FILE)
  await settle()
  const click = h.post({ action: 'continue', rootSessionId: 'S-lead', design: id, locale: 'en' })
  await settle()
  release()
  allowed(await write)
  const answer = await click
  // The registration came first: the click is told so, with the binding there is now, and it is not overwritten by the
  // click either. One new requirement, one binding, one notice.
  assert.deepEqual([answer.status, answer.body.error?.code], [409, 'CHOICE_SETTLED'], JSON.stringify(answer.body))
  const bound = h.store.bindingFor('S-lead')!
  assert.equal(bound.origin, 'auto')
  assert.deepEqual([answer.body.binding, answer.body.design.title], [bound, nameOf(readDesign(ws, bound.design)!)])
  // A page that has not seen the binding yet: its "Start a new requirement" is told the same, and its "Continue" gets
  // the binding with the refusal of a conversation at work.
  const second = await h.post({ action: 'new', rootSessionId: 'S-lead', locale: 'en' })
  assert.deepEqual([second.status, second.body.error?.code, second.body.binding], [409, 'CHOICE_SETTLED', bound])
  const third = await h.post({ action: 'continue', rootSessionId: 'S-lead', design: id, locale: 'en' })
  assert.deepEqual([third.status, third.body.error?.code, third.body.binding], [409, 'DESIGN_BUSY', bound])
  assert.notEqual(bound.design, id)
  assert.equal(listDesigns(ws).length, 2)
  assert.equal(h.modeOf(lead), 'workspace-write')
  assert.deepEqual((await h.step(lead)).map(m => m.source.summary), [`No requirement was chosen: started the new requirement "${nameOf(readDesign(ws, bound.design)!)}", solution s1`])
})

test('gate-intent race: the last resort waits for the person\'s click in flight; the click stands and nothing else is registered', async () => {
  const ws = tmp()
  const h = host()
  const id: string = (await h.tool(h.addAgent('S-first', ws), { action: 'new', name: 'Expander', statement: '2x' })).value.binding.design
  const folders = readdirSync(join(ws, 'designs')).sort()
  const lead = h.addAgent('S-lead', ws, undefined, 'running')
  for (let refusal = 1; refusal <= CHOICE_REFUSALS_AUTONOMOUS; refusal++) {
    await h.step(lead)
    denied(await h.call(lead, 'write', WRITE_FILE), 'REQUIREMENT_CHOICE')
  }
  // The person's continue is slow (its working folder is being prepared) when the lead writes once more.
  const prepare = h.store.prepare.bind(h.store)
  let release!: () => void
  const hold = new Promise<void>(resolve => { release = resolve })
  h.store.prepare = (async (binding, options) => {
    if (binding.design === id) await hold
    return prepare(binding, options)
  }) as typeof h.store.prepare
  await h.step(lead)
  const click = h.post({ action: 'continue', rootSessionId: 'S-lead', design: id, locale: 'en' })
  await settle()
  const write = h.call(lead, 'write', WRITE_FILE)
  await settle()
  release()
  const answer = await click
  allowed(await write)
  assert.deepEqual([answer.status, answer.body.binding?.design, answer.body.binding?.origin], [200, id, 'user'], JSON.stringify(answer.body))
  assert.deepEqual([h.store.bindingFor('S-lead')?.design, h.store.bindingFor('S-lead')?.origin], [id, 'user'])
  assert.equal(listDesigns(ws).length, 1, 'no requirement was started over the person\'s choice')
  assert.deepEqual(readdirSync(join(ws, 'designs')).sort(), folders, 'no folder was left behind')
  const said = await h.step(lead)
  assert.equal(said.length, 1, JSON.stringify(said.map(m => m.content[0].text)))
  assert.match(said[0].content[0].text, /The user chose this in the workbench\./)
})

// ------------------------------------------------------------------------------------------------ read-only until chosen

test('read-only until chosen: the person\'s own mode stands: Read Only and Full access are never switched, and a change of the mode the plugin set is never switched back', async () => {
  const ws = tmp()
  const h = host()
  const id: string = (await h.tool(h.addAgent('S-first', ws), { action: 'new', name: 'Expander', statement: '2x' })).value.binding.design
  // The person had chosen Read Only: nothing is switched, nothing is held; a blocked write keeps the runtime's own
  // words (the plugin's choice text is for what the plugin holds); a file write is still refused with the choice.
  const careful = h.addAgent('S-careful', ws, undefined, 'idle', 'read-only')
  const ownBlocked = await h.run(careful, 'bash', WRITE, { writes: true })
  assert.equal(ownBlocked.text, `${'[stderr]\nbash: line 1: project.json: Read-only file system\n[sandbox: file access denied under read-only mode]\n'}${HINT}\n[exit code: 1]`)
  assert.deepEqual([h.modes(careful), h.store.holdOf('S-careful')], [['read-only'], undefined])
  assert.ok(denied(await h.call(careful, 'write', WRITE_FILE), 'REQUIREMENT_CHOICE').includes(READ_ONLY))
  await h.tool(careful, { action: 'continue', requirement: id })
  assert.deepEqual(h.modes(careful), ['read-only'], 'a binding never changes the person\'s own mode')
  // Full access: never downgraded. Commands run in it; only file tools are refused, and the texts say so.
  const trusted = h.addAgent('S-trusted', ws, undefined, 'idle', 'danger-full-access')
  assert.equal((await h.run(trusted, 'bash', WRITE, { writes: true })).text, 'done\n')
  assert.ok(denied(await h.call(trusted, 'write', WRITE_FILE), 'REQUIREMENT_CHOICE').includes(OWN_MODE))
  assert.deepEqual(h.modes(trusted), ['danger-full-access'])
  assert.match(h.contextText(trusted), /Until this conversation has chosen, its file writes are refused\. To write, choose with the `requirement` tool:/)
  // Held, then the person picks Workspace Write in the composer: their choice stands for the conversation. Its
  // commands write again, no refusal is counted for them, file tools are still refused until it chooses, and the
  // context still asks the lead to choose first; the binding then changes nothing.
  const lead = h.addAgent('S-lead', ws)
  const helper = h.addAgent('S-lead-helper', ws, 'S-lead')
  allowed(await h.call(lead, 'bash', { command: 'ls' }))
  assert.equal(h.modeOf(lead), 'read-only')
  assert.match(h.contextText(lead), /Until this conversation has chosen, its commands run read-only: reading works as usual, the Kit's read commands included; nothing can be written\./)
  lead.session.append('sandbox/mode', { mode: 'workspace-write' })
  assert.equal((await h.run(lead, 'bash', WRITE, { writes: true })).text, 'done\n')
  assert.deepEqual(h.modes(lead), ['workspace-write', 'read-only', 'workspace-write'], 'not switched again')
  assert.equal(h.store.ownModeOf('S-lead'), true)
  assert.equal(denied(await h.call(lead, 'write', WRITE_FILE), 'REQUIREMENT_CHOICE'),
    EXPECTED_CHOICE([rowOf(id, 'Expander', '2x', (await h.tool(lead, { action: 'list' })).value.designs[0].updated_at)], DECIDE_AUTONOMOUS, OWN_MODE))
  assert.match(h.contextText(lead), /Until this conversation has chosen, its file writes are refused\./)
  // Its helpers are not held either now (the person decided for the conversation).
  assert.equal((await h.run(helper, 'bash', WRITE, { writes: true })).text, 'done\n')
  assert.deepEqual(h.modes(helper), ['workspace-write'])
  await h.tool(lead, { action: 'continue', requirement: id })
  assert.deepEqual(h.modes(lead), ['workspace-write', 'read-only', 'workspace-write'])
  // Held, then the person picks Full access: the same.
  const other = h.addAgent('S-other', ws)
  allowed(await h.call(other, 'bash', { command: 'ls' }))
  other.session.append('sandbox/mode', { mode: 'danger-full-access' })
  allowed(await h.call(other, 'bash', { command: 'ls' }))
  await h.tool(other, { action: 'continue', requirement: id })
  assert.deepEqual(h.modes(other), ['workspace-write', 'read-only', 'danger-full-access'])
  // A session without an override takes the deployment default: Workspace Write is held and restored to it (no
  // override to give back: the default again), a default of Read Only is the deployment's own.
  const bare = h.addAgent('S-bare', ws, undefined, 'idle', null)
  allowed(await h.call(bare, 'bash', { command: 'ls' }))
  assert.deepEqual([h.modes(bare), h.store.holdOf('S-bare')], [['read-only'], { root: 'S-bare', before: null }])
  await h.tool(bare, { action: 'continue', requirement: id })
  assert.deepEqual(h.modes(bare), ['read-only', 'workspace-write'])
  const strict = host({ sandbox: { defaultMode: 'read-only' } })
  await strict.tool(strict.addAgent('S-first', ws), { action: 'continue', requirement: id })
  const plain = strict.addAgent('S-plain', ws, undefined, 'idle', null)
  allowed(await strict.call(plain, 'bash', { command: 'ls' }))
  assert.deepEqual([strict.modes(plain), strict.store.holdOf('S-plain')], [[], undefined])
  // No sandbox policy composed: nothing can be held; file tools are refused, and the texts do not claim read-only.
  const none = host({ sandbox: false })
  const alone = none.addAgent('S-alone', ws)
  allowed(await none.call(alone, 'bash', WRITE))
  assert.ok(denied(await none.call(alone, 'write', WRITE_FILE), 'REQUIREMENT_CHOICE').includes(OWN_MODE))
})

test('read-only until chosen: a call that asks for escalation is refused before it runs, with the choice; a file tool the file sandbox refused carries the choice too', async () => {
  const ws = tmp()
  const outside = tmp()
  const h = host()
  const id: string = (await h.tool(h.addAgent('S-first', ws), { action: 'new', name: 'Expander', statement: '2x' })).value.binding.design
  const updated = (await h.tool(h.agents.get('S-first')!, { action: 'list' })).value.designs[0].updated_at as string
  const row = rowOf(id, 'Expander', '2x', updated)
  const lead = h.addAgent('S-lead', ws)
  const escalate = { ...WRITE, sandbox_permissions: 'workspace-write', justification: 'write the project' }
  // The escalation would be refused by the runtime with "the user rejected escalating" (nobody was asked): the choice instead.
  await h.step(lead)
  assert.equal(denied(await h.call(lead, 'bash', escalate), 'REQUIREMENT_CHOICE'), EXPECTED_CHOICE([row], DECIDE_AUTONOMOUS))
  assert.deepEqual((await h.post({ action: 'status', rootSessionId: 'S-lead' })).body.choice, { refusals: 1, limit: 3 })
  // A file write inside the workspace is refused before it runs, with the choice; it is one more refused step.
  await h.step(lead)
  const inside = await h.run(lead, 'write', { file_path: join(ws, 'notes.md'), content: 'x' }, { writes: true })
  assert.equal(denied(inside.pre, 'REQUIREMENT_CHOICE'), EXPECTED_CHOICE([row], DECIDE_AUTONOMOUS))
  assert.deepEqual((await h.post({ action: 'status', rootSessionId: 'S-lead' })).body.choice, { refusals: 2, limit: 3 })
  // A helper: its own text, and nothing counted.
  const helper = h.addAgent('S-helper', ws, 'S-lead')
  assert.equal(denied(await h.call(helper, 'bash', escalate), 'REQUIREMENT_CHOICE'), EXPECTED_HELPER('one'))
  assert.deepEqual((await h.post({ action: 'status', rootSessionId: 'S-lead' })).body.choice, { refusals: 2, limit: 3 })
  void outside
  // Where the person chose the mode (not held), an escalation is the runtime's to answer.
  const own = h.addAgent('S-own', ws, undefined, 'idle', 'read-only')
  allowed(await h.call(own, 'bash', escalate))
  // Bound: an escalation is nothing of the gate's.
  await h.tool(lead, { action: 'continue', requirement: id })
  allowed(await h.call(lead, 'bash', escalate))
})

test('read-only until chosen: every binding path gives the conversation its mode back (continue, new, derive, the workbench, the last resort), and a bound Session held before a restart is restored at its next call', async () => {
  const ws = tmp()
  const data = tmp()
  const h = host({ data })
  const id: string = (await h.tool(h.addAgent('S-first', ws), { action: 'new', name: 'Expander', statement: '2x' })).value.binding.design
  const paths: [string, (agent: FakeAgent) => Promise<unknown>][] = [
    ['continue', agent => h.tool(agent, { action: 'continue', requirement: id })],
    ['new', agent => h.tool(agent, { action: 'new', name: 'Isolator', statement: 'Faraday, 30 dB' })],
    ['derive', agent => h.tool(agent, { action: 'derive', source: id, name: 'Expander, shorter', statement: '2x, shorter' })],
    ['workbench continue', agent => h.post({ action: 'continue', rootSessionId: agent.id, design: id })],
    ['workbench new', agent => h.post({ action: 'new', rootSessionId: agent.id, name: 'Relay', statement: '1:1 relay' })],
  ]
  for (const [path, bind] of paths) {
    const lead = h.addAgent(`S-${path.replace(' ', '-')}`, ws)
    const helper = h.addAgent(`S-${path.replace(' ', '-')}-helper`, ws, lead.id)
    await h.run(lead, 'bash', { command: 'ls' })
    await h.run(helper, 'bash', { command: 'ls' })
    assert.deepEqual([h.modeOf(lead), h.modeOf(helper)], ['read-only', 'read-only'], path)
    await bind(lead)
    assert.ok(h.store.bindingFor(lead.id) !== undefined, path)
    assert.deepEqual([h.modes(lead), h.modes(helper)], [['workspace-write', 'read-only', 'workspace-write'], ['workspace-write', 'read-only', 'workspace-write']], path)
  }
  // The last resort, from a file write before it runs: restored before that write runs.
  const pushy = h.addAgent('S-pushy', ws)
  for (let refusal = 0; refusal <= CHOICE_REFUSALS_AUTONOMOUS; refusal++) await h.run(pushy, 'write', WRITE_FILE, { writes: true })
  assert.deepEqual([h.store.bindingFor('S-pushy')?.origin, h.modes(pushy)], ['auto', ['workspace-write', 'read-only', 'workspace-write']])
  assert.deepEqual(h.store.heldSessions(), [])
  // The hold is kept with the bindings file: after a restart the conversation is still held, and a Session that is
  // bound while its mode cannot be given back (not loaded) gets it at its next call, before that call runs.
  const lead = h.addAgent('S-restart', ws)
  await h.run(lead, 'bash', { command: 'ls' })
  assert.deepEqual(JSON.parse(readFileSync(join(data, ...BINDINGS_FILE), 'utf8')).sandbox, { holds: { 'S-restart': { root: 'S-restart', before: 'workspace-write' } }, own_mode: [] })
  const again = host({ data })
  const back = again.addAgent('S-restart', ws)
  back.session.events.splice(0, back.session.events.length, ...lead.session.events)
  assert.match((await again.run(back, 'bash', WRITE, { writes: true })).text, /the write above was blocked\]/, 'still held')
  const append = back.session.append
  delete (back.session as Partial<FakeSession>).append
  assert.equal((await again.post({ action: 'continue', rootSessionId: 'S-restart', design: id })).status, 200)
  assert.deepEqual([again.modeOf(back), again.store.holdOf('S-restart')], ['read-only', { root: 'S-restart', before: 'workspace-write' }])
  back.session.append = append
  allowed(await again.call(back, 'bash', WRITE))
  assert.equal(again.modeOf(back), 'workspace-write')
  assert.equal(again.store.holdOf('S-restart'), undefined)
  assert.equal(JSON.parse(readFileSync(join(data, ...BINDINGS_FILE), 'utf8')).sandbox, undefined)
})

test('read-only until chosen: what tells a blocked write, and what the result keeps', () => {
  const value = (fields: Record<string, unknown>): unknown => ({ exitCode: 1, stderr: { text: '', truncated: false }, sandbox: { mode: 'read-only', denied: false }, ...fields })
  const ws = process.platform === 'win32' ? 'C:\\w' : '/w'
  const place = { workspace: ws }
  assert.equal(blockedWrite(value({ sandbox: { mode: 'read-only', denied: true } })), true)
  // At exit 0 (the command went on after the blocked write) only a denied path inside the workspace counts.
  for (const text of ['bash: line 1: x: Read-only file system', `Access to the path '${join(ws, 'a.txt')}' is denied.`, `EPERM: operation not permitted, open '${join(ws, 'b')}'`,
    "PermissionError: [Errno 13] Permission denied: 'project.json'", '/bin/sh: 1: cannot create out.txt: Permission denied']) {
    assert.equal(blockedWrite(value({ exitCode: 0, stderr: { text, truncated: false } }), place), true, text)
    assert.equal(blockedWrite(value({ exitCode: 0, stderr: text }), place), true, text)
    assert.equal(blockedWrite(value({ exitCode: 0, stderr: text })), false, `${text}: no workspace to tell`)
  }
  for (const text of ['Permission denied', 'Access is denied.', `Access to the path '${join(tmpdir(), 'x.txt')}' is denied.`, 'warning: nothing']) {
    assert.equal(blockedWrite(value({ exitCode: 0, stderr: { text, truncated: false } }), place), false, `${text}: no path in the workspace`)
  }
  // A failure with a denial counts in any language and by language-independent markers, also when the runtime (which
  // knows its English words only) did not call it a denial.
  for (const text of ['Permission denied', 'Set-Content : 对路径“C:\\w\\p.json”的访问被拒绝。', 'rm: 无法删除 \'x\': 只读文件系统', 'touch: 无法创建 \'x\': 权限不够',
    '拒绝访问。', '    + CategoryInfo          : NotSpecified: (:) [Set-Content], UnauthorizedAccessException', '[WinError 5] 拒绝访问。: \'d1\'',
    'OSError: [Errno 30] x', 'error: EACCES', 'Error: EPERM, open', 'EROFS: x', '{"error": {"code": "WRITE_DENIED", "message": "cannot write x"}}']) {
    assert.equal(blockedWrite(value({ exitCode: 1, stderr: text })), true, text)
    assert.equal(namesDenial(text), true, text)
  }
  for (const text of ['deperms', 'error: not found', 'WRITE_DENIEDX', 'Get-Item : 找不到路径']) assert.equal(blockedWrite(value({ exitCode: 1, stderr: text })), false, text)
  assert.equal(blockedWrite(value({ sandbox: { mode: 'workspace-write', denied: true } })), false, 'only the read-only sandbox')
  assert.equal(blockedWrite({ exitCode: 0, stderr: 'Permission denied' }, place), false, 'unconfined')
  assert.equal(blockedWrite(undefined), false)
  assert.deepEqual(withoutEscalationHint([{ type: 'text', text: `out\n[sandbox: file access denied under read-only mode]\n${HINT}\n[exit code: 1]` }, { type: 'image' }]),
    [{ type: 'text', text: 'out\n[sandbox: file access denied under read-only mode]\n[exit code: 1]' }, { type: 'image' }])
  assert.equal(blockedWriteText([], { outcome: 'bound', subject: 'call' }), '[os-optics: this conversation had not chosen a requirement when this call ran, so it ran read-only and the write was blocked. '
    + 'It has a requirement now and its commands can write again: run the call again]')
})

test('gate-intent: readOnlyCommand (which decides only in a workspace without requirements whether a command registers the first one) reads jq, a printing sed -n, a quiet awk, json.tool with one file; every other command is a write', async () => {
  for (const command of [
    'jq .requirement .os-optics/designs/d-000000000001/design.json', 'jq \'.solutions | length\' design.json',
    'os-optics-kit node status --requirement d-000000000001 | jq \'.solutions[] | {name, status}\'', 'jq -r ".name" design.json 2>/dev/null',
    'sed -n 1,40p .os-optics/designs/d-000000000001/design.json', 'sed -n \'/"requirement"/,/"revisions"/p\' design.json',
    'sed -n -e 1p -e \'$p\' a.txt', 'sed -nE \'s/^name: (.*)$/\\1/p\' notes.md', 'sed -n \'5q;p\' a.txt', 'sed --quiet \'2,$!d;p\' a.txt',
    'sed -n \'/a;b/p\' a.txt', 'cat design.json | python -m json.tool', 'python3 -m json.tool --sort-keys design.json',
    'python -m json.tool --indent 2 design.json', 'python -m json.tool < design.json', 'awk \'NR<5\' design.json',
    'awk -F, \'{print $1}\' table.csv', 'awk -v n=3 \'NR<=n {print}\' a.txt', 'grep -n \'>\' notes.md', 'grep "a;b|c" notes.md',
    'cat \'a (copy).json\'', 'find . \\( -name a -o -name b \\)',
  ]) assert.equal(readOnlyCommand(command), true, command)
  for (const command of [
    'sed -i \'s/a/b/\' p.json', 'sed -n -i \'s/a/b/p\' p.json', 'sed -ni \'s/a/b/p\' p.json', 'sed --in-place -n p p.json', 'sed -n p p.json -i',
    'sed -n -i.bak p p.json', 'sed -n \'s/a/b/w out.txt\' p.json', 'sed -n \'1w out.txt\' p.json', 'sed -n \'1W out.txt\' p.json',
    'sed -n \'s/a/date/e\' p.json', 'sed -n \'1e touch x\' p.json', 'sed -n -f script.sed p.json', 'sed \'s/a/b/\' p.json',
    'sed -n \'/a/{p}\' p.json', 'sed -n \'r other.txt\' p.json', 'sed -n', 'sed -n -e',
    'python -m json.tool a.json b.json', 'python -m json.tool --indent 2 a.json b.json', 'python -m json.tool --unknown a.json',
    './python -m json.tool a.json', 'awk \'{print > "out.txt"}\' a', 'awk \'{print >> "out.txt"}\' a', 'awk \'{print | "sh"}\' a',
    'awk \'BEGIN{system("rm x")}\'', 'awk \'BEGIN{"date" | getline d}\'', 'awk -f prog.awk a', 'awk \'@load "rwarray"; BEGIN{}\'',
    'awk \'NR>5\' a', 'gawk -i inplace \'{print}\' a', 'awk -E prog.awk a', 'awk', 'jq . a.json > b.json', 'cat <(rm x)',
    'echo \'unclosed', 'python -c "print(1)"', 'less a.txt', 'cat "a" ; rm x', 'grep x "a" > out',
  ]) assert.equal(readOnlyCommand(command), false, command)
  // PowerShell: a parenthesised argument runs what it holds.
  for (const command of ['Get-Content (Remove-Item x)', 'Get-Content $x.Delete()', 'Get-Content "a (1).json" | ConvertFrom-Json']) {
    assert.equal(readOnlyCommand(command, { pwsh: true }), command.startsWith('Get-Content "a'), command)
  }
  // At the gate, in a workspace with requirements: every command runs (read-only), and a read costs no refusal.
  const ws = tmp()
  const h = host()
  const id: string = (await h.tool(h.addAgent('S-first', ws), { action: 'new', name: 'Expander', statement: '2x' })).value.binding.design
  const lead = h.addAgent('S-lead', ws)
  for (const command of [`sed -n 1,40p .os-optics/designs/${id}/design.json`, `jq .requirement .os-optics/designs/${id}/design.json`,
    `python -m json.tool .os-optics/designs/${id}/design.json`, `awk 'NR<5' .os-optics/designs/${id}/design.json`]) {
    await h.step(lead)
    allowed(await h.call(lead, 'bash', { command }))
  }
  assert.equal((await h.post({ action: 'status', rootSessionId: 'S-lead' })).body.choice, undefined, 'no refusal was counted')
  assert.equal(listDesigns(ws).length, 1)
})

test('gate-intent: words are what the shell glues them into; a value the line does not show and a PowerShell block that runs anything are writes', () => {
  const writes = [
    // Adjacent quoted pieces are one word: the script and the program checked are the whole of it.
    'sed -n "p"\';w /tmp/o\' f', 'sed -n -e "p"\';w /tmp/o\' f', 'sed -n \'p;w /tmp/o\' f', 'sed -n \'s/a/b/w /tmp/o\' f', 'sed -n p f -i',
    'sed -n \'1e date\' f', String.raw`awk '{print $0 '"> \"/tmp/x\"}" f`, String.raw`awk '{print $0 }'' > "/tmp/x"' f`,
    String.raw`awk 'BEGIN{sys'"tem(\"rm x\")}"`, String.raw`awk $'BEGIN{sys\x74em("rm x")}'`, 'awk \'BEGIN{sys\'\\\n\'tem("rm x")}\'',
    'awk \'{print > "x"}\' f', 'find . -name x -del"ete"', 'find . \'-de\'\'lete\'', 'find . -de\\lete', 'find . -name x -fpr"int" out',
    // A value the line does not show: `$_` is the previous command's last word, a variable may hold anything.
    'sed -n "$p" f', 'echo \'w /tmp/o\'; sed -n "$_" f', 'echo -delete; find . $_', 'echo -o; sort $_ out in', 'echo project; os-optics $_ run p.json',
    'echo write; python scripts/outcome.py $_', 'echo commit; os-optics-kit node "$_" p.json', 'python -m json.tool a.json $_',
    'echo ${PROMPT_COMMAND:=x}', 'printf -v PATH .; ls', 'jq . a > b', 'jq "$q" a',
    // Programs whose options run something or write a file.
    'rg --pre sh focal', 'rg --pre=sh focal', 'tree -o out.txt', 'file -C -m magic', 'sort --compress-program=sh a.txt',
    'python -m json.tool a.json b.json', 'python -m json.tool a.json "b.json"', 'python -m json.tool \'a.json\'\' b.json\'',
    // A comment hides nothing after the end of its line, and an escaped blank does not start one.
    'ls \\ #; rm x', 'ls # x\nrm y', 'cat <(rm x)', 'echo "a" > out',
  ]
  const reads = [
    'sed -n 1,40p file.json', 'sed -n \'$p\' a.txt', 'awk \'{print $1}\' f', 'awk \'NR<5\' f', 'jq .requirement design.json',
    'python -m json.tool a.json', 'python -m json.tool "a.json""b.json"', 'grep \'>\' f', 'grep \'a;b\' f', 'grep -n "$" a.txt',
    'os-optics-kit node show HEAD', 'os-optics-kit node log', 'os-optics-kit node status --requirement abc', 'os-optics-kit requirement list',
    'os-optics-kit node status | python -m json.tool', 'echo ">" out', 'cat f 2>&1', 'cat f >/dev/null', 'cat "f" ">"/tmp/x',
    'git log --oneline | head', 'git log --format=\'%h %s\' -5', 'ls # don\'t', 'cat a.json # (the notes) > there', 'cat $HOME/notes.md',
    'head -n 5 "a b.json"', 'find . -name \'*.json\' -type f',
    // A `$` that starts no expansion is a plain character (an anchor in a pattern).
    'rg "error$" .', 'sed -n "/x$/p" f', 'grep "a$" f', 'jq -r ".a" "f$"',
  ]
  for (const command of writes) assert.equal(readOnlyCommand(command), false, command)
  for (const command of reads) assert.equal(readOnlyCommand(command), true, command)
  const pwshWrites = [
    'Get-ChildItem | Where-Object { . \'Remove-Item\' $_ }', 'Get-Content x | Sort-Object { . \'Remove-Item\' \'y\' }',
    'Get-ChildItem | Where-Object { & \'Remove-Item\' $_ }', 'Get-ChildItem | Where-Object { Remove-Item $_ }',
    ...['ri', 'rm', 'del', 'erase', 'rd', 'rmdir', 'mv', 'move', 'cp', 'copy', 'ni', 'sc', 'ac', 'set-content'].map(alias => `Get-ChildItem | Where-Object { ${alias} $_ }`),
    'Get-ChildItem | Where-Object { .\\x.ps1 }', 'Get-ChildItem | Where-Object { python x.py }', 'Get-ChildItem | Where-Object { $_.Delete() }',
    'Get-Content (Remove-Item x)', 'find . \'-delete\'x', 'Write-Output \'w x\' -OutVariable p; sed -n $p f', 'sed -n "$p" f',
  ]
  const pwshReads = [
    'Get-ChildItem -Recurse | Where-Object { $_.Length -gt 1MB } | Sort-Object Length',
    'Get-ChildItem | Where-Object { $_.Name -like \'*.json\' -and !$_.PSIsContainer }', 'Get-ChildItem | Sort-Object { $_.LastWriteTime }',
    'Get-Content p.json # don\'t', 'Get-Content "a (1).json" | ConvertFrom-Json', 'Select-String -Path *.json -Pattern focal',
  ]
  for (const command of pwshWrites) assert.equal(readOnlyCommand(command, { pwsh: true }), false, command)
  for (const command of pwshReads) assert.equal(readOnlyCommand(command, { pwsh: true }), true, command)
})

test('gate-intent: the tool description says what a bare node log lists before the solution\'s first node', () => {
  assert.ok(TOOL_DESCRIPTION.includes('a bare `os-optics-kit node log`, `HEAD` and `HEAD~n` mean your bound solution\'s own line (before its first node: '
    + 'the line it was started from, nothing when it starts from the requirement); name another solution to read it (`node log <solution>`).'), TOOL_DESCRIPTION)
  assert.doesNotMatch(TOOL_DESCRIPTION, /empty log/)
  assert.doesNotMatch(TOOL_DESCRIPTION, /a new requirement is started and the originals stay untouched/)
  assert.ok(TOOL_DESCRIPTION.includes('when several requirements match nothing is bound and you get the candidates: in User-Directed mode ask the user one short question, '
    + 'in Autonomous mode continue the one the user means by its id, or start a new one when the user means none of them'), TOOL_DESCRIPTION)
})

test('P2.1: the list names every requirement with status and last activity, newest first, at most twelve, and History apart', () => {
  const row = (n: number, status: DesignSummary['status'] = 'idle'): DesignSummary => ({
    id: `d-${String(n).padStart(12, '0')}`, title: `Lens ${n}`, spec: n === 1 ? 'x'.repeat(400) : `spec ${n}`, status,
    updated_at: `2026-12-${String(10 + (n % 18)).padStart(2, '0')}T10:22:33.000Z`, source: null,
  })
  const rows = [row(1, 'active'), row(2, 'delivered'), ...Array.from({ length: 13 }, (_, i) => row(i + 3)),
    { id: 'legacy', title: 'History (read-only)', spec: '', status: 'historical' as const, updated_at: '', source: null }]
  const text = choiceMessage(rows, { mode: 'autonomous' })
  const lines = text.split('\n')
  assert.match(lines[0]!, /already has 15\./)
  assert.equal(lines[1], `1. d-000000000001 "Lens 1": ${'x'.repeat(159)}… [in progress; last activity 2026-12-11 10:22 UTC]`)
  assert.equal(lines[2], '2. d-000000000002 "Lens 2": spec 2 [delivered; last activity 2026-12-12 10:22 UTC]')
  assert.equal(lines.filter(line => /^\d+\. d-/.test(line)).length, CHOICE_ROWS)
  assert.equal(lines[13], '(3 more: `requirement` {"action":"list"} shows all.)')
  assert.match(lines[14]!, /^\(The workspace also has History, read-only records made before requirements; `requirement` \{"action":"derive","source":"legacy","name":"<short name>"\} adopts it as a new requirement\.\)$/)
  assert.ok(!text.includes('legacy "History'), 'History is not one of the requirements to continue')
  // The helper's text counts the same requirements and lists none of them.
  assert.equal(helperChoiceMessage(rows), EXPECTED_HELPER('15', READ_ONLY))
})

// ------------------------------------------------------------------------------------------------ P2.2: the session context

test('P2.2: the session context lists the workspace\'s requirements for an unbound agent and says to bind first', async () => {
  const ws = tmp()
  const h = host()
  const empty = h.addAgent('S-empty', ws)
  assert.match(h.contextText(empty), /^This conversation has no requirement yet, and this workspace has none\. Before the first command or file write of design work, bind one: `requirement` \{"action":"new","name":/)
  assert.match(h.contextText(empty), /A first write without it registers a requirement named from the user's first message\./)
  const a = h.addAgent('S-a', ws)
  const b = h.addAgent('S-b', ws)
  const first: string = (await h.tool(a, { action: 'new', name: 'Expander', statement: '2x, 780 nm' })).value.binding.design
  const second: string = (await h.tool(b, { action: 'new', name: '望远物镜', statement: '200 mm F/8' })).value.binding.design
  // The list an unbound agent read a moment ago is not reused across a registration: the new requirements are there.
  const reader = h.addAgent('S-reader', ws)
  const h2 = h
  const text = h2.contextText(reader)
  assert.equal(text, [
    'This conversation has no requirement yet. Requirements of this workspace (2):',
    `1. ${second} "望远物镜": 200 mm F/8`,
    `2. ${first} "Expander": 2x, 780 nm`,
    `Until this conversation has chosen, its commands run read-only: reading works as usual, the Kit's read commands included; nothing can be written. `
      + 'To write, choose with the `requirement` tool: `requirement` {"action":"continue","requirement":"<id from the list>"} to continue the one the user means, or '
      + '`requirement` {"action":"new","name":"<short name, at most 60 characters>","statement":"<what is to be designed, in the user\'s words, with its numbers and units>"} for a new one. '
      + 'When it is unclear which one the user means, ask the user; when nobody can be asked (Autonomous mode), start a new one. '
      + 'Design work runs in the working folder of the bound solution; leave the shell workdir out and use relative paths for project files.',
  ].join('\n'))
  assert.equal(h2.contextText(reader), text, 'no status and no time: the text only changes when the list does')
  // A helper of an unbound conversation cannot choose: it is told who does.
  h2.addAgent('S-lead', ws)
  const helper = h2.addAgent('S-helper', ws, 'S-lead')
  assert.match(h2.contextText(helper), /^This conversation has no requirement yet; its lead binds one with the `requirement` tool before design work is written\. Until then its commands run read-only: reading works as usual; nothing can be written\. /)
  // Bound: the requirement by id and name, the solution and the folder.
  const bound = h.store.bindingFor('S-a')!
  assert.equal(h.contextText(a), `Requirement: ${first} ("Expander"), solution s1. Working folder: ${bound.dir}. Shell commands without a workdir and relative file paths run there; the workspace ${ws} stays readable by absolute path.`)
  assert.equal(h.contextText(undefined), '')
  assert.equal(folderContextText(h.store, 'S-nobody'), 'This conversation has no requirement yet. Before the first command or file write of design work, bind one: '
    + '`requirement` {"action":"new","name":"<short name, at most 60 characters>","statement":"<what is to be designed, in the user\'s words, with its numbers and units>"}. '
    + 'A first write without it registers a requirement named from the user\'s first message. '
    + 'Design work runs in the working folder of the bound solution; leave the shell workdir out and use relative paths for project files.')
})

// ------------------------------------------------------------------------------------------------ P2.4: the switch marker

test('P2.4: a switch of requirement or solution is one notice of the lead\'s next step, in the workbench\'s language; a first binding is none', async () => {
  const ws = tmp()
  const h = host()
  const lead = h.addAgent('S-lead', ws)
  const other = h.addAgent('S-other', ws)
  const a: string = (await h.tool(lead, { action: 'new', name: 'Expander', statement: '2x' })).value.binding.design
  const b: string = (await h.tool(other, { action: 'new', name: '望远物镜', statement: '200 mm F/8' })).value.binding.design
  assert.deepEqual(await h.step(lead), [], 'the first binding is no switch')
  // The assistant moves to another requirement (scenario 4).
  const moved = (await h.tool(lead, { action: 'continue', requirement: b })).value
  let said = await h.step(lead)
  assert.equal(said.length, 1)
  assert.deepEqual([said[0].source.kind, said[0].source.form, said[0].role], [SWITCH_KIND, 'notice', 'user'])
  assert.equal(said[0].source.summary, '现在处理需求「望远物镜」，方案 s1', 'no workbench was seen yet: the language of the requirement\'s name')
  assert.ok(said[0].content[0].text.includes(`this conversation now works on requirement ${b} ("望远物镜"), solution s1.`), said[0].content[0].text)
  assert.ok(said[0].content[0].text.includes(moved.binding.dir) && said[0].content[0].text.includes(`Before, it worked on requirement ${a} ("Expander"), solution s1, which stays as it is.`))
  assert.deepEqual(await h.step(lead), [], 'once')
  // Continuing what it already holds changes nothing: no marker.
  await h.tool(lead, { action: 'continue', requirement: b })
  assert.deepEqual(await h.step(lead), [])
  // Another solution of the same requirement.
  await h.tool(lead, { action: 'solution', solution: 'achromat' })
  said = await h.step(lead)
  assert.equal(said[0].source.summary, '已切换到需求「望远物镜」的方案 achromat')
  // The user switches in the workbench between turns (the route), in an English workbench: the marker waits for the
  // lead's next step, and says who chose.
  lead.status = 'idle'
  const back = await h.post({ action: 'continue', rootSessionId: 'S-lead', design: a, locale: 'en' })
  assert.equal(back.status, 200, JSON.stringify(back.body))
  said = await h.step(lead)
  assert.equal(said[0].source.summary, 'Now working on requirement "Expander", solution s1')
  assert.match(said[0].content[0].text, /The user chose this in the workbench\./)
  // A Chinese workbench: Chinese words, also for an English name.
  await h.post({ action: 'solution', rootSessionId: 'S-lead', solution: 'wide', locale: 'zh-CN' })
  said = await h.step(lead)
  assert.equal(said[0].source.summary, '已切换到需求「Expander」的方案 wide')
  // A helper's own solution is its own business: no marker in the conversation, none for the helper.
  const helper = h.addAgent('S-helper', ws, 'S-lead')
  await h.tool(helper, { action: 'solution', solution: 'helper-try', from: 'current' })
  assert.deepEqual(await h.step(lead), [])
  assert.deepEqual(await h.step(helper), [])
  // At most five markers wait for a lead that takes no step.
  for (const name of ['m1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm7']) await h.post({ action: 'solution', rootSessionId: 'S-lead', solution: name })
  assert.equal((await h.step(lead)).length, 5)
  // A name is written as it is, whatever it holds.
  const odd = h.addAgent('S-odd', ws)
  await h.tool(odd, { action: 'continue', requirement: a })
  await h.tool(odd, { action: 'new', name: 'Lens $& {solution} $1', statement: 'x' })
  assert.equal((await h.step(odd))[0].source.summary, '现在处理需求「Lens $& {solution} $1」，方案 s1')
  // The pure classification.
  const at = (design: string, variant?: string): DesignBinding => ({ workspace: ws, design, origin: 'agent', bound_at: 't', ...(variant === undefined ? {} : { variant }) })
  assert.equal(switchKind({ before: undefined, after: at(a, 's1'), unanswered: false }), undefined)
  assert.equal(switchKind({ before: at(a), after: at(a, 'main'), unanswered: false }), undefined, 'a binding without a solution is the solution main')
  assert.equal(switchKind({ before: at(a, 's1'), after: at(a, 's2'), unanswered: false }), 'solution')
  assert.equal(switchKind({ before: at(a, 's1'), after: at(b, 's1'), unanswered: false }), 'requirement')
  assert.equal(switchKind({ before: undefined, after: at(a, 's1'), unanswered: true }), 'unanswered')
})

// ------------------------------------------------------------------------------------------------ P3.2, P3.6: solutions

const kitOk = (name: string, requested: string): { exit: number; stdout: string } =>
  ({ exit: 0, stdout: `${JSON.stringify({ status: 'COMPLETED', solution: name, requested, renamed: name !== requested, from: null })}\n` })

test('P3.2: solution starts through the Kit as a host call and binds to the name the Kit returned, in designs/<folder>/<solution>', async () => {
  const ws = tmp()
  const calls: SeedCall[] = []
  const h = host({ seed: fakeSeeder(calls), kit: ({ args }) => kitOk(args[3] === 'b' ? 'b-2' : String(args[3]), String(args[3])) })
  const lead = h.addAgent('S-lead', ws)
  const made = (await h.tool(lead, { action: 'new', name: 'Expander', statement: '2x', solution: 'a' })).value
  const id: string = made.binding.design
  const folder = join(ws, ...readDesign(ws, id)!.workdir!.split('/'))
  assert.deepEqual([made.binding.variant, made.binding.dir], ['a', join(folder, 'a')], 'the assistant names the first solution')
  assert.equal(h.kitCalls.length, 0, 'the first solution needs no Kit call: its first commit registers it')
  writeFileSync(join(made.binding.dir, 'project.json'), '{"a":1}\n')
  nodeTree(designDir(ws, id), 'abcdef12', { project: { a: 1 } }, 'a')

  // From the requirement (the default): the Kit is asked, the caller's identity and its current binding go with it.
  const started = await h.tool(lead, { action: 'solution', solution: 'b' })
  assert.equal(started.value.ok, true, JSON.stringify(started.value))
  assert.deepEqual(h.kitCalls[0]!.args, ['node', 'solution', 'start', 'b', '--from', 'requirement'])
  assert.equal(h.kitCalls[0]!.workspace, ws)
  const env = h.kitCalls[0]!.env
  assert.deepEqual([env.DSH_SESSION_ID, env.DSH_OSO_ROOT_SESSION_ID, env.DSH_OSO_DESIGN_ID, env.DSH_OSO_DESIGN_WORKSPACE, env.DSH_OSO_DESIGN_VARIANT, env.DSH_OSO_DESIGN_DIR],
    ['S-lead', 'S-lead', id, ws, 'a', join(folder, 'a')])
  // The Kit gave the name a suffix (it was taken in the tree): the binding and the folder follow the Kit's name.
  assert.deepEqual([started.value.binding.variant, started.value.binding.base, started.value.binding.dir], ['b-2', undefined, join(folder, 'b-2')])
  assert.deepEqual(started.value.solution, { name: 'b-2', started: true, via: 'kit', requested: 'b' })
  assert.deepEqual([started.read.binding.solution, started.read.requested_solution, started.read.started], ['b-2', 'b', true])
  assert.match(started.read.note, /the name b was taken, so this solution is b-2; b is untouched/)
  assert.deepEqual(readdirSync(join(folder, 'b-2')), [], 'a solution from the requirement starts empty')
  assert.equal(calls.length, 0)
  assert.equal(h.store.envOf(h.store.bindingFor('S-lead'))[BINDING_ENV.variant], 'b-2')

  // From a node, and from the current solution's newest node: seeded from it, the base carried.
  const fromNode = (await h.tool(lead, { action: 'solution', solution: 'a1', from: 'abcdef12' })).value
  assert.deepEqual(h.kitCalls[1]!.args, ['node', 'solution', 'start', 'a1', '--from', 'abcdef12'])
  assert.deepEqual([fromNode.binding.variant, fromNode.binding.base, fromNode.binding.dir], ['a1', 'abcdef12', join(folder, 'a1')])
  assert.deepEqual(JSON.parse(readFileSync(join(folder, 'a1', 'project.json'), 'utf8')), { a: 1 })
  assert.equal(h.store.envOf(h.store.bindingFor('S-lead'))[BINDING_ENV.base], 'abcdef12')
  nodeTree(designDir(ws, id), '123456ab', { project: { a: 2 } }, 'a1')
  const fromCurrent = (await h.tool(lead, { action: 'solution', solution: 'a2', from: 'current' })).value
  assert.deepEqual(h.kitCalls[2]!.args, ['node', 'solution', 'start', 'a2', '--from', '123456ab'])
  assert.deepEqual(JSON.parse(readFileSync(join(fromCurrent.binding.dir, 'project.json'), 'utf8')), { a: 2 })
  // No name: the next free generated one.
  const unnamed = (await h.tool(lead, { action: 'solution' })).value
  assert.match(unnamed.binding.variant, /^s[0-9]+$/)
  // Returning to an existing solution by its name: no Kit call, no seeding, its files as they are.
  const kitBefore = h.kitCalls.length
  const seedBefore = calls.length
  const returned = (await h.tool(lead, { action: 'solution', solution: 'a' })).value
  assert.deepEqual([returned.binding.variant, returned.binding.dir, returned.solution.started], ['a', join(folder, 'a'), false])
  assert.equal(readFileSync(join(folder, 'a', 'project.json'), 'utf8'), '{"a":1}\n')
  assert.deepEqual([h.kitCalls.length, calls.length], [kitBefore, seedBefore])
  // Refusals say what to do; nothing changes.
  const bad = (await h.tool(lead, { action: 'solution', solution: 'Bad Name' })).value
  assert.equal(bad.error.message, '"Bad Name" cannot name a solution: use lowercase letters, digits and . _ - (at most 63 characters, starting with a letter or digit). Choose another solution name, for example "bad-name"')
  assert.match((await h.tool(lead, { action: 'solution', solution: 'variants' })).value.error.message, /"variants" cannot name a solution: it is a folder name of the earlier layout\. Choose another solution name, for example "s-variants"/)
  assert.match((await h.tool(lead, { action: 'solution', solution: 'x', from: 'somewhere' })).value.error.message, /"from" is "requirement" \(start from nothing\), "current" \(the newest node of solution a\) or a node id/)
  const unbound = (await h.tool(h.addAgent('S-unbound', tmp()), { action: 'solution', solution: 'x' })).value
  assert.equal(unbound.error.code, 'DESIGN_NOT_FOUND')
  assert.match(unbound.error.message, /no requirement is bound yet: start one \(`requirement` \{"action":"new"/)
  assert.equal(h.store.bindingFor('S-lead')?.variant, 'a')
})

test('P3.2: a Kit without `node solution start` (the installed one) falls back to the Host\'s own start; a real refusal is passed on', async () => {
  const ws = tmp()
  const usage = { exit: 4, stdout: '', stderr: `${JSON.stringify({ error: { code: 'ValueError', message: "argument {commit,log,show,diff,checkout,ref,gc,layout,schema}: invalid choice: 'solution' (choose from commit, log, show)" } })}\n` }
  let answer: { exit: number | string | null; stdout: string; stderr?: string } = usage
  const h = host({ kit: () => answer })
  const lead = h.addAgent('S-lead', ws)
  const id: string = (await h.tool(lead, { action: 'new', name: 'Expander', statement: '2x' })).value.binding.design
  const folder = join(ws, ...readDesign(ws, id)!.workdir!.split('/'))
  writeFileSync(join(folder, 's1', 'notes.md'), 'n')
  // The earlier action name, on an earlier Kit: a new solution from the current one, as a variant was.
  const first = (await h.tool(lead, { action: 'variant', name: 'wide' })).value
  assert.equal(first.ok, true, JSON.stringify(first))
  assert.deepEqual(first.solution, { name: 'wide', started: true, via: 'host' })
  assert.equal(first.binding.dir, join(folder, 'wide'))
  assert.equal(readFileSync(join(folder, 'wide', 'notes.md'), 'utf8'), 'n', 'nothing recorded yet: the current solution\'s own files')
  assert.equal(h.kitCalls.length, 1)
  // No Kit at all, a crash, an answer that is no JSON: the same fallback. A taken name gets the next free suffix.
  for (const none of [{ exit: 'KIT_NOT_FOUND', stdout: '', stderr: '' }, { exit: 1, stdout: 'Traceback', stderr: 'boom' }, { exit: 0, stdout: '{"status":"COMPLETED"}' }]) {
    answer = none
    const again = (await h.tool(lead, { action: 'solution', solution: 'wide', from: 'requirement' })).value
    assert.equal(again.ok, true, JSON.stringify(again))
    assert.equal(again.solution.via, 'host')
    assert.match(again.binding.variant, /^wide-[234]$/)
  }
  assert.deepEqual(listSolutions(ws, readDesign(ws, id)!).map(row => row.name), ['s1', 'wide', 'wide-2', 'wide-3', 'wide-4'])
  // A refusal that is the Kit's judgement (not a missing command): refused, nothing bound, no folder.
  answer = { exit: 4, stdout: '', stderr: `${JSON.stringify({ error: { code: 'NODE_NOT_FOUND', message: 'no node fedcba98 in this tree' } })}\n` }
  const before = h.store.bindingFor('S-lead')
  const refused = (await h.tool(lead, { action: 'solution', solution: 'other', from: 'fedcba98' })).value
  assert.equal(refused.error.code, 'DESIGN_INVALID')
  assert.equal(refused.error.message, 'the Kit refused to start solution other: NODE_NOT_FOUND: no node fedcba98 in this tree; nothing changed. Start it from another point or under another name: '
    + '`requirement` {"action":"solution","from":"current"} (from where this conversation is), or `requirement` {"action":"solution","from":"requirement"} (from nothing)')
  assert.deepEqual(h.store.bindingFor('S-lead'), before)
  assert.equal(existsSync(join(folder, 'other')), false)
  // The answer reader on its own.
  assert.deepEqual(kitSolutionAnswer(kitOk('b-2', 'b')), { solution: 'b-2' })
  assert.equal(kitSolutionAnswer(usage), undefined)
  assert.equal(kitSolutionAnswer({ exit: 4, stdout: '', stderr: '{"error":{"code":"ValueError","message":"unrecognized arguments: --from requirement"}}' }), undefined)
  assert.deepEqual(kitSolutionAnswer(answer), { refused: { code: 'NODE_NOT_FOUND', message: 'no node fedcba98 in this tree' } })
})

test('a solution folder the Kit does not know keeps its name: a new solution of that name gets another one, whatever the Kit answers', async () => {
  const ws = tmp()
  const data = tmp()
  let kitKnows = false
  let root = ''
  let onRecorded: (() => void) | undefined
  // A Kit that sees its own records and branches only, as the real one does; first one without the command.
  const kit = ({ args }: KitCall) => {
    if (!kitKnows) return { exit: 'KIT_NOT_FOUND', stdout: '', stderr: '' }
    mkdirSync(join(root, 'solutions'), { recursive: true })
    if (args[3] === 'late') {
      mkdirSync(join(root, 'refs', 'heads'), { recursive: true })
      writeFileSync(join(root, 'refs', 'heads', 'late'), 'abcdef12\n')
    }
    let name = String(args[3])
    for (let n = 2; existsSync(join(root, 'solutions', `${name}.json`)) || existsSync(join(root, 'refs', 'heads', name)); n++) name = `${String(args[3])}-${n}`
    writeFileSync(join(root, 'solutions', `${name}.json`), '{"from":null}')
    onRecorded?.()
    return kitOk(name, String(args[3]))
  }
  const h = host({ kit, data })
  const a = h.addAgent('S-a', ws)
  const id: string = (await h.tool(a, { action: 'new', name: 'Expander', statement: '2x' })).value.binding.design
  root = designDir(ws, id)
  const wide = (await h.tool(a, { action: 'solution', solution: 'wide' })).value
  assert.deepEqual([wide.binding.variant, wide.solution.via], ['wide', 'host'])
  writeFileSync(join(wide.binding.dir, 'project.json'), '{"a":1}\n')
  kitKnows = true
  // The app restarts with a newer Kit, and other conversations start solutions under names only the Host knows: the
  // one above and the first solution of the requirement (its first commit would register it).
  const again = host({ kit, data })
  again.addAgent('S-a', ws)
  const started = async (session: string, solution: string, from = 'requirement'): Promise<any> => {
    const agent = again.agents.get(session) ?? again.addAgent(session, ws)
    if (again.store.bindingFor(session) === undefined) await again.tool(agent, { action: 'continue', requirement: id, solution: 's1' })
    const value = (await again.tool(agent, { action: 'solution', solution, from })).value
    assert.equal(value.ok, true, JSON.stringify(value))
    return value
  }
  const second = await started('S-b', 'wide')
  assert.deepEqual([second.binding.variant, second.solution], ['wide-2', { name: 'wide-2', started: true, via: 'kit', requested: 'wide' }])
  assert.match(second.note, /the name wide was taken, so this solution is wide-2; wide is untouched/)
  assert.equal(again.store.bindingFor('S-a')?.variant, 'wide')
  assert.equal(readFileSync(join(wide.binding.dir, 'project.json'), 'utf8'), '{"a":1}\n')
  assert.deepEqual(readdirSync(second.binding.dir), [])
  assert.equal((await started('S-c', 's1')).binding.variant, 's1-2')
  // A solution whose folder is gone is still the one a conversation is bound to.
  rmSync(wide.binding.dir, { recursive: true })
  assert.equal((await started('S-d', 'wide')).binding.variant, 'wide-3')
  // The longest name there is still gets its suffix.
  const long = 'w'.repeat(63)
  assert.equal((await started('S-b', long)).binding.variant, long)
  assert.equal((await started('S-c', long)).binding.variant, `${'w'.repeat(61)}-2`)
  // Two conversations that ask for one name at the same moment.
  const both = await Promise.all([started('S-b', 'twin'), started('S-c', 'twin')])
  assert.deepEqual(both.map(value => value.binding.variant).sort(), ['twin', 'twin-2'])
  // The same when the Kit has recorded the name for the first one, whose folder is not made yet: not a solution to
  // return to.
  const beside = again.agents.get('S-c')!
  let during: Promise<any> | undefined
  onRecorded = () => { onRecorded = undefined; during = again.tool(beside, { action: 'solution', solution: 'early' }) }
  assert.equal((await started('S-b', 'early')).binding.variant, 'early')
  const besides = (await during)!.value
  assert.deepEqual([besides.binding?.variant, besides.solution], ['early-2', { name: 'early-2', started: true, via: 'kit', requested: 'early' }], JSON.stringify(besides))
  // Another writer takes the name in the tree after the Host looked, and the Kit's suffix meets a folder it does not
  // know: asked again.
  mkdirSync(join(second.binding.dir, '..', 'late-2'))
  assert.equal((await started('S-d', 'late')).binding.variant, 'late-3')
  assert.deepEqual(again.kitCalls.slice(-2).map(call => call.args[3]), ['late', 'late-3'])
})

test('P3.6: folders made before solutions keep working: main is the solution main, variants/<name> the solution <name>; no file is moved', async () => {
  const ws = tmp()
  const data = tmp()
  const id = 'd-00000000beef'
  const workdir = 'designs/old-portrait-00beef'
  mkdirSync(designDir(ws, id), { recursive: true })
  writeFileSync(join(designDir(ws, id), 'design.json'), JSON.stringify({ schema: 'os-optics.design', v: 1, id, title: 'Old portrait', spec: 'F/2',
    created_at: '2026-12-10T00:00:00.000Z', updated_at: '2026-12-11T00:00:00.000Z', created_by: { root: 'S-old' }, source: null, workdir }))
  nodeTree(designDir(ws, id), 'abcdef12', { project: { from: 'main' } })
  nodeTree(designDir(ws, id), '123456ab', { project: { from: 'wide' } }, 'wide')
  // The baseline changed last (the variant was left a day earlier).
  utimesSync(join(designDir(ws, id), 'refs', 'heads', 'wide'), new Date('2026-12-10T08:00:00Z'), new Date('2026-12-10T08:00:00Z'))
  utimesSync(join(designDir(ws, id), 'refs', 'heads', 'main'), new Date('2026-12-11T08:00:00Z'), new Date('2026-12-11T08:00:00Z'))
  const main = join(ws, ...workdir.split('/'), 'main')
  const wide = join(ws, ...workdir.split('/'), 'variants', 'wide')
  mkdirSync(main, { recursive: true })
  mkdirSync(wide, { recursive: true })
  writeFileSync(join(main, 'project.json'), '{"edited":"main"}\n')
  writeFileSync(join(wide, 'project.json'), '{"edited":"wide"}\n')
  // Two bindings stored by the earlier version: the baseline (no solution named) and a variant.
  mkdirSync(join(data, 'oso', 'designs'), { recursive: true })
  const stored = (extra: Record<string, unknown>): Record<string, unknown> => ({ workspace: ws, design: id, origin: 'agent', bound_at: '2026-12-11T00:00:00.000Z', ...extra })
  writeFileSync(join(data, ...BINDINGS_FILE), JSON.stringify({ schema: 'os-optics.design-bindings', v: 1,
    sessions: { 'S-old': stored({ dir: main }), 'S-wide': stored({ variant: 'wide', base: 'abcdef12', dir: wide }) } }))
  const h = host({ data })
  const old = h.addAgent('S-old', ws)
  const wideAgent = h.addAgent('S-wide', ws)
  assert.deepEqual([h.store.bindingFor('S-old')?.dir, h.store.bindingFor('S-old')?.variant], [main, undefined])
  assert.equal(solutionOf(h.store.bindingFor('S-old')!), 'main')
  assert.deepEqual([h.store.bindingFor('S-wide')?.dir, h.store.bindingFor('S-wide')?.variant], [wide, 'wide'])
  allowed(await h.call(old, 'bash', WRITE))
  allowed(await h.call(wideAgent, 'bash', WRITE))
  // An earlier binding is not rewritten (no solution stored, the same folder), but its commands carry the solution
  // the Host shows for it, so the Kit writes that branch and no other.
  assert.equal(h.store.envOf(h.store.bindingFor('S-old'))[BINDING_ENV.variant], 'main')
  assert.deepEqual([h.store.bindingFor('S-old')?.variant, h.store.bindingFor('S-old')?.dir], [undefined, main])
  assert.equal(JSON.parse(readFileSync(join(data, ...BINDINGS_FILE), 'utf8')).sessions['S-old'].variant, undefined)
  assert.equal((await h.tool(old, { action: 'current' })).read.binding.solution, 'main')
  // Its solutions, as the Host lists them: by the tree's branches and the folders of both layouts.
  const record = readDesign(ws, id)!
  assert.deepEqual(listSolutions(ws, record).map(row => [row.name, row.head, row.dir]), [['main', 'abcdef12', main], ['wide', '123456ab', wide]])
  assert.equal(defaultSolution(ws, record), 'main', 'the most recently changed solution')
  // A new conversation continues it: the solution main, in the same folder, now carried as DSH_OSO_DESIGN_VARIANT;
  // it takes the solution over from the earlier baseline binding (one writer), which reads but does not write.
  const fresh = h.addAgent('S-fresh', ws)
  const continued = (await h.tool(fresh, { action: 'continue', requirement: id })).value
  assert.deepEqual([continued.binding.variant, continued.binding.dir], ['main', main])
  assert.equal(h.store.envOf(h.store.bindingFor('S-fresh'))[BINDING_ENV.variant], 'main')
  assert.deepEqual(continued.solutions.map((s: any) => s.name), ['main', 'wide'])
  const takenOver = denied(await h.call(old, 'bash', WRITE), 'DESIGN_TAKEN_OVER')
  assert.match(takenOver, /took over solution main of requirement d-00000000beef/)
  // The way on that keeps one writer per solution comes first; taking the solution back needs the user's wish.
  assert.match(takenOver, /To go on, start a solution of this conversation's own from the same node: `requirement` \{"action":"solution","from":"current"\} \(the runtime names it\), then run this call again\. Only when the user asks to take solution main itself back from the other conversation: `requirement` \{"action":"solution","solution":"main"\}\.$/)
  // Continuing with the earlier variant by its name: its folder under variants/.
  const other = h.addAgent('S-other', ws)
  const onWide = (await h.tool(other, { action: 'continue', requirement: id, solution: 'wide' })).value
  assert.deepEqual([onWide.binding.variant, onWide.binding.dir], ['wide', wide])
  denied(await h.call(wideAgent, 'bash', WRITE), 'DESIGN_TAKEN_OVER')
  const missing = (await h.tool(other, { action: 'continue', requirement: id, solution: 'nope' })).value
  assert.equal(missing.error.code, 'DESIGN_NOT_FOUND')
  assert.match(missing.error.message, /has no solution "nope": leave "solution" out to continue its current one/)
  assert.deepEqual(missing.solutions.map((s: any) => s.name), ['main', 'wide'])
  // A new solution of the old requirement: the new layout, beside the old folders.
  const added = (await h.tool(fresh, { action: 'solution', solution: 'fast', from: 'current' })).value
  assert.deepEqual([added.binding.dir, added.binding.base], [join(ws, ...workdir.split('/'), 'fast'), 'abcdef12'])
  // Nothing was moved or rewritten.
  assert.equal(readFileSync(join(main, 'project.json'), 'utf8'), '{"edited":"main"}\n')
  assert.equal(readFileSync(join(wide, 'project.json'), 'utf8'), '{"edited":"wide"}\n')
  assert.equal(JSON.parse(readFileSync(join(designDir(ws, id), 'design.json'), 'utf8')).workdir, workdir)
})

test('P3.6: DSH_OSO_DESIGN_VARIANT carries the solution of every new binding: the first write, new, continue, derive, a helper', async () => {
  const ws = tmp()
  const h = host()
  const variantOf = (id: string): string | undefined => h.store.envOf(h.store.bindingFor(id))[BINDING_ENV.variant]
  const a = h.addAgent('S-a', ws)
  allowed(await h.call(a, 'bash', WRITE))
  assert.equal(variantOf('S-a'), 's1', 'the first write of an empty workspace')
  const id = h.store.bindingFor('S-a')!.design
  assert.equal(h.store.bindingFor('S-a')!.dir, join(ws, ...readDesign(ws, id)!.workdir!.split('/'), 's1'))
  const b = h.addAgent('S-b', ws)
  await h.tool(b, { action: 'new', name: 'Named', statement: 'x', solution: 'first-try' })
  assert.equal(variantOf('S-b'), 'first-try')
  const c = h.addAgent('S-c', ws)
  await h.tool(c, { action: 'continue', requirement: id })
  assert.equal(variantOf('S-c'), 's1')
  const d = h.addAgent('S-d', ws)
  const derived = (await h.tool(d, { action: 'derive', source: id, name: 'Derived' })).value
  assert.equal(derived.ok, true, JSON.stringify(derived))
  assert.equal(variantOf('S-d'), 's1')
  // A helper carries its lead's solution; a helper's own solution its own.
  const helper = h.addAgent('S-helper', ws, 'S-b')
  assert.equal(variantOf('S-helper'), 'first-try')
  await h.tool(helper, { action: 'solution', solution: 'helper-own' })
  assert.deepEqual([variantOf('S-helper'), variantOf('S-b')], ['helper-own', 'first-try'])
})

// ------------------------------------------------------------------------------------------------ P6.2: History

test('P6.2: History stays read-only in the list and is adopted as a requirement, with its provenance; nothing of it is moved', async () => {
  const ws = tmp()
  nodeTree(join(ws, '.os-optics'), 'abcdef12', { project: { old: true } })
  writeFileSync(join(ws, 'old-project.json'), '{}')
  const before = readFileSync(join(ws, '.os-optics', 'refs', 'heads', 'main'), 'utf8')
  const h = host()
  const lead = h.addAgent('S-lead', ws)
  const listed = (await h.tool(lead, { action: 'list' })).read
  assert.deepEqual(listed.requirements.map((r: any) => [r.id, r.name, r.status]), [['legacy', 'History (read-only)', 'read-only']])
  // It cannot be continued or renamed; the refusal names the way to adopt it.
  const refused = (await h.tool(lead, { action: 'continue', requirement: 'legacy' })).value
  assert.equal(refused.error.code, 'DESIGN_INVALID')
  assert.equal(refused.error.message, 'History is read-only: adopt it as a new requirement with `requirement` {"action":"derive","source":"legacy","name":"<short name>","statement":"<what is to be designed>"}')
  const shown = (await h.tool(lead, { action: 'show', requirement: 'legacy' })).read
  assert.deepEqual([shown.requirement.name, shown.newest_node.node_id, shown.newest_node.solution], ['History (read-only)', 'abcdef12', 'main'])
  assert.match(shown.note, /History is read-only\. To build on it, adopt it as a new requirement: `requirement` \{"action":"derive","source":"legacy"/)
  // History alone never asks the choice: the first write of this workspace still registers a requirement.
  // Adopting: a requirement of its own, named by the assistant, on its first solution, recording where it came from.
  const adopted = await h.tool(lead, { action: 'derive', source: 'legacy', name: 'Bench relay (from History)', statement: 'Continue the relay of the old records.' })
  assert.equal(adopted.value.ok, true, JSON.stringify(adopted.value))
  const record = readDesign(ws, adopted.value.binding.design)!
  assert.deepEqual([record.name, record.requirement, record.source], ['Bench relay (from History)', 'Continue the relay of the old records.', { legacy: true }])
  assert.deepEqual([adopted.read.requirement.derived_from, adopted.read.binding.solution], ['legacy', 's1'])
  assert.equal(h.store.envOf(h.store.bindingFor('S-lead'))[BINDING_ENV.source], undefined, 'History has no requirement id to name')
  // The old records stay where they are, and stay History.
  assert.equal(readFileSync(join(ws, '.os-optics', 'refs', 'heads', 'main'), 'utf8'), before)
  assert.equal(readFileSync(join(ws, 'old-project.json'), 'utf8'), '{}')
  assert.equal(existsSync(join(adopted.value.binding.dir, 'old-project.json')), false)
  const after = (await h.tool(lead, { action: 'list' })).read
  assert.deepEqual(after.requirements.map((r: any) => r.name), ['Bench relay (from History)', 'History (read-only)'])
  // A node of History may be named; a workspace without History says so.
  const node = (await h.tool(h.addAgent('S-node', ws), { action: 'derive', source: 'legacy@abcdef12', name: 'From one node' })).value
  assert.deepEqual(readDesign(ws, node.binding.design)!.source, { legacy: true, node: 'abcdef12' })
  const none = (await h.tool(h.addAgent('S-none', tmp()), { action: 'derive', source: 'legacy', name: 'x' })).value
  assert.equal(none.error.message, 'this workspace has no History (records made before requirements)')
})
// ------------------------------------------------------------------------------------------------ the review round: one writer per solution

/** A requirement registration written by hand (as an earlier version, or another conversation, left it). */
function registered(ws: string, id: string, name: string, workdir: string): void {
  mkdirSync(designDir(ws, id), { recursive: true })
  writeFileSync(join(designDir(ws, id), 'design.json'), JSON.stringify({ schema: 'os-optics.design', v: 1, id, title: name, spec: 'x', name, requirement: 'x',
    created_at: '2026-12-10T00:00:00.000Z', updated_at: '2026-12-10T00:00:00.000Z', created_by: { root: 'S-earlier' }, source: null, workdir }))
}
/** Set when a solution's branch last changed (its ref file's time), so "most recently changed" is not a race. */
function refTime(ws: string, id: string, solution: string, iso: string): void {
  utimesSync(join(designDir(ws, id), 'refs', 'heads', solution), new Date(iso), new Date(iso))
}
/** Append marks as the Kit writes them (`marks.jsonl`). */
function marks(ws: string, id: string, ...lines: (Record<string, unknown> | string)[]): void {
  mkdirSync(designDir(ws, id), { recursive: true })
  appendFileSync(join(designDir(ws, id), 'marks.jsonl'), lines.map(line => `${typeof line === 'string' ? line : JSON.stringify(line)}\n`).join(''))
}
const status = (solution: string, value: string, at = '2026-12-18T09:00:00Z'): Record<string, unknown> =>
  ({ v: 1, kind: 'solution.status', solution, status: value, reason: value === 'abandoned' ? 'too long' : null, actor: null, at })

test('gate-and-binding-1: a binding stored before solutions carries the solution main, so the Kit writes what the Host shows and the one-writer check compares true names', async () => {
  const ws = tmp()
  const data = tmp()
  const id = 'd-0000000f5f60'
  const workdir = 'designs/expander-0f5f60'
  registered(ws, id, 'Expander', workdir)
  // The tree an earlier Kit left: two branches the assistant named itself, and a HEAD that names `main`, which has no node.
  nodeTree(designDir(ws, id), 'aaaa1111', { project: { line: 'catalog' } }, 'catalog-galilean')
  nodeTree(designDir(ws, id), 'bbbb2222', { project: { line: 'asphere' } }, 'custom-asphere')
  refTime(ws, id, 'catalog-galilean', '2026-12-10T08:00:00Z')
  refTime(ws, id, 'custom-asphere', '2026-12-11T08:00:00Z')
  writeFileSync(join(designDir(ws, id), 'refs', 'HEAD'), 'ref: refs/heads/main\n')
  const main = join(ws, ...workdir.split('/'), 'main')
  mkdirSync(main, { recursive: true })
  mkdirSync(join(data, 'oso', 'designs'), { recursive: true })
  writeFileSync(join(data, ...BINDINGS_FILE), JSON.stringify({ schema: 'os-optics.design-bindings', v: 1,
    sessions: { 'S-a': { workspace: ws, design: id, origin: 'agent', bound_at: '2026-12-11T00:00:00.000Z', dir: main } } }))
  const h = host({ data })
  const a = h.addAgent('S-a', ws, undefined, 'running')
  const envOf = (session: string): Record<string, string | undefined> => h.store.envOf(h.store.bindingFor(session))
  // What the Host shows and what every command of that conversation carries are the same solution.
  assert.equal((await h.tool(a, { action: 'current' })).read.binding.solution, 'main')
  assert.deepEqual([envOf('S-a')[BINDING_ENV.variant], envOf('S-a')[BINDING_ENV.dir]], ['main', main])
  assert.equal(h.contextText(a), `Requirement: ${id} ("Expander"), solution main. Working folder: ${main}. Shell commands without a workdir and relative file paths run there; the workspace ${ws} stays readable by absolute path.`)
  // A second conversation continues the requirement: the most recently changed solution, which is not A's.
  const b = h.addAgent('S-b', ws)
  denied(await h.call(b, 'write', WRITE_FILE), 'REQUIREMENT_CHOICE')
  const continued = (await h.tool(b, { action: 'continue', requirement: id })).value
  assert.equal(continued.binding.variant, 'custom-asphere')
  assert.equal(envOf('S-b')[BINDING_ENV.variant], 'custom-asphere')
  // Two solutions, two writers: neither is refused, and neither environment names the other's branch.
  allowed(await h.call(a, 'bash', WRITE))
  allowed(await h.call(b, 'bash', WRITE))
  assert.equal(await h.store.takenOver('S-a'), undefined)
  // A third conversation that names `main` takes it over from A, by that name.
  a.status = 'idle'
  const c = h.addAgent('S-c', ws)
  const onMain = (await h.tool(c, { action: 'continue', requirement: id, solution: 'main' })).value
  assert.deepEqual([onMain.binding.variant, onMain.binding.dir], ['main', main])
  assert.match(denied(await h.call(a, 'bash', WRITE), 'DESIGN_TAKEN_OVER'), /Another conversation \(S-c\) took over solution main of requirement d-0000000f5f60/)
  // The stored binding of A was not rewritten.
  assert.equal(JSON.parse(readFileSync(join(data, ...BINDINGS_FILE), 'utf8')).sessions['S-a'].variant, undefined)
})

test('gate-and-binding-2: continue without a solution never takes a solution from a conversation that is working on it: the caller gets its own, and is told', async () => {
  const ws = tmp()
  const calls: SeedCall[] = []
  const h = host({ seed: fakeSeeder(calls), kit: ({ args }) => kitOk(String(args[3]), String(args[3])) })
  const a = h.addAgent('S-a', ws, undefined, 'running')
  const made = (await h.tool(a, { action: 'new', name: '780 nm 2x beam expander', statement: '2x, 780 nm' })).value
  const id: string = made.binding.design
  const folder = join(ws, ...readDesign(ws, id)!.workdir!.split('/'))
  writeFileSync(join(folder, 's1', 'project.json'), '{"a":1}\n')
  nodeTree(designDir(ws, id), 'aaaa1111', { project: { a: 1 } }, 's1')
  allowed(await h.call(a, 'bash', WRITE))
  // The second conversation is refused until it chooses; the text says what continuing a requirement in use gives it.
  const b = h.addAgent('S-b', ws, undefined, 'running')
  const choice = denied(await h.call(b, 'write', WRITE_FILE), 'REQUIREMENT_CHOICE')
  assert.match(choice, /^1\. d-\w+ "780 nm 2x beam expander": 2x, 780 nm \[in progress; /m)
  assert.match(choice, /^Continuing a requirement that another conversation is working on right now gives this conversation its own solution of it; the other conversation keeps its solution\.$/m)
  const kitBefore = h.kitCalls.length
  const continued = await h.tool(b, { action: 'continue', requirement: id })
  assert.equal(continued.value.ok, true, JSON.stringify(continued.value))
  // Its own solution, registered through the Kit from the newest node of the one in use, seeded from that node.
  assert.deepEqual([continued.value.binding.design, continued.value.binding.variant, continued.value.binding.base, continued.value.binding.dir],
    [id, 's2', 'aaaa1111', join(folder, 's2')])
  assert.deepEqual(h.kitCalls.slice(kitBefore).map(c => c.args), [['node', 'solution', 'start', 's2', '--from', 'aaaa1111']])
  assert.deepEqual([h.kitCalls.at(-1)!.env.DSH_OSO_DESIGN_ID, h.kitCalls.at(-1)!.env.DSH_OSO_DESIGN_VARIANT, h.kitCalls.at(-1)!.env.DSH_SESSION_ID], [id, 's1', 'S-b'])
  assert.deepEqual(JSON.parse(readFileSync(join(folder, 's2', 'project.json'), 'utf8')), { a: 1 })
  assert.equal(continued.read.note, `Solution s1 of requirement ${id} is being worked on by another conversation (S-a) right now, so it is left to that conversation: one solution has one writer at a time. `
    + `This conversation now works on its own new solution s2 of the same requirement, started from node aaaa1111, the newest node of solution s1, in ${join(folder, 's2')}. Solution s1 was not changed. `
    + `(Only when the user asks to take solution s1 itself from the other conversation: \`requirement\` {"action":"continue","requirement":"${id}","solution":"s1"}.)`)
  assert.deepEqual([continued.read.binding.solution, continued.read.binding.from_node, continued.read.started], ['s2', 'aaaa1111', true])
  assert.deepEqual(continued.read.solutions.map((s: any) => [s.name, s.status]), [['s1', 'active'], ['s2', 'active']])
  // Both go on, each on its own solution: nobody is refused, a lookup included, however often they alternate.
  for (let round = 0; round < 2; round++) {
    allowed(await h.call(a, 'bash', WRITE))
    allowed(await h.call(a, 'bash', { command: 'ls' }))
    allowed(await h.call(b, 'bash', WRITE))
  }
  assert.deepEqual([await h.store.takenOver('S-a'), await h.store.takenOver('S-b')], [undefined, undefined])
  assert.deepEqual([h.store.bindingFor('S-a')?.variant, h.store.bindingFor('S-b')?.variant], ['s1', 's2'])
  // Continuing again keeps what it holds (no third solution), and so does the workbench's own continue.
  assert.equal((await h.tool(b, { action: 'continue', requirement: id })).value.binding.variant, 's2')
  const d = h.addAgent('S-d', ws)
  const byUser = await h.post({ action: 'continue', rootSessionId: 'S-d', design: id })
  assert.deepEqual([byUser.status, byUser.body.binding.variant], [200, 's3'], JSON.stringify(byUser.body))
  // Naming the solution is the one way to take it from its writer; the writer's refusal then puts its own solution first.
  const taken = (await h.tool(d, { action: 'continue', requirement: id, solution: 's1' })).value
  assert.equal(taken.binding.variant, 's1')
  const refusal = denied(await h.call(a, 'bash', WRITE), 'DESIGN_TAKEN_OVER')
  assert.ok(refusal.indexOf('{"action":"solution","from":"current"}') > 0 && refusal.indexOf('{"action":"solution","from":"current"}') < refusal.indexOf('{"action":"solution","solution":"s1"}'), refusal)
  const own = (await h.tool(a, { action: 'solution', from: 'current' })).value
  assert.deepEqual([own.ok, own.binding.variant, own.binding.base], [true, 's4', 'aaaa1111'])
  allowed(await h.call(a, 'bash', WRITE))
  allowed(await h.call(d, 'bash', WRITE))
  // A conversation that is not working is no writer to protect: continuing lands on its solution, as before.
  const idle = tmp()
  const first = h.addAgent('S-first', idle)
  const other: string = (await h.tool(first, { action: 'new', name: 'Relay', statement: '1:1' })).value.binding.design
  assert.equal((await h.tool(h.addAgent('S-next', idle), { action: 'continue', requirement: other })).value.binding.variant, 's1')
})

test('gate-and-binding-2: a solution in use that has no node yet is copied, not shared; without a Kit the Host registers the name itself', async () => {
  const ws = tmp()
  const h = host()
  const a = h.addAgent('S-a', ws, undefined, 'running')
  const id: string = (await h.tool(a, { action: 'new', name: 'Expander', statement: '2x' })).value.binding.design
  const folder = join(ws, ...readDesign(ws, id)!.workdir!.split('/'))
  writeFileSync(join(folder, 's1', 'project.json'), '{"draft":1}\n')
  mkdirSync(join(folder, 's1', 'results'))
  const b = h.addAgent('S-b', ws)
  const continued = await h.tool(b, { action: 'continue', requirement: id })
  assert.deepEqual([continued.value.binding.variant, continued.value.binding.base, continued.value.solution.via], ['s2', undefined, 'host'])
  assert.deepEqual(readdirSync(join(folder, 's2')), ['project.json'], 'its files, not its runs')
  assert.match(continued.read.note, /started from a copy of the files of solution s1 \(it has no node yet\), in /)
  writeFileSync(join(folder, 's2', 'project.json'), '{"draft":2}\n')
  assert.equal(readFileSync(join(folder, 's1', 'project.json'), 'utf8'), '{"draft":1}\n')
  // The Kit refuses to register a solution: nothing is bound, and the refusal names what to do instead.
  const refusing = host({ kit: () => ({ exit: 4, stdout: '', stderr: '{"error":{"code":"TREE_CORRUPT","message":"the tree cannot be read"}}\n' }) })
  const ws2 = tmp()
  const a2 = refusing.addAgent('S-a', ws2, undefined, 'running')
  const id2: string = (await refusing.tool(a2, { action: 'new', name: 'Expander', statement: '2x' })).value.binding.design
  const refused = (await refusing.tool(refusing.addAgent('S-b', ws2), { action: 'continue', requirement: id2 })).value
  assert.equal(refused.ok, false)
  assert.equal(refusing.store.bindingFor('S-b'), undefined)
  assert.match(refused.error.message, /^solution s1 of requirement d-\w+ is being worked on by another conversation \(S-a\) right now, and a solution of this conversation's own could not be started \(the Kit refused to start solution s2: TREE_CORRUPT: the tree cannot be read\); nothing changed\. Start a new requirement instead: `requirement` \{"action":"new",/)
})

test('gate-and-binding-3: continue without a solution: the one this conversation last worked on, else the chosen one, else the most recently changed one that is not abandoned; HEAD last', async () => {
  const ws = tmp()
  const data = tmp()
  const h = host({ data })
  const a = h.addAgent('S-a', ws)
  const id: string = (await h.tool(a, { action: 'new', name: 'Expander', statement: '2x' })).value.binding.design
  const record = (): ReturnType<typeof readDesign> & {} => readDesign(ws, id)!
  // The baseline on s1 (HEAD names it, as the Kit writes it at the first commit and never again), then b2 and c3.
  nodeTree(designDir(ws, id), 'aaaa1111', { project: { s: 1 } }, 's1')
  nodeTree(designDir(ws, id), 'bbbb2222', { project: { s: 2 } }, 'b2')
  nodeTree(designDir(ws, id), 'cccc3333', { project: { s: 3 } }, 'c3')
  refTime(ws, id, 's1', '2026-12-10T08:00:00Z')
  refTime(ws, id, 'c3', '2026-12-11T08:00:00Z')
  refTime(ws, id, 'b2', '2026-12-12T08:00:00Z')
  assert.equal(readFileSync(join(designDir(ws, id), 'refs', 'HEAD'), 'utf8'), 'ref: refs/heads/s1\n')
  // No marks: the most recently changed solution, not the one HEAD names.
  assert.equal(defaultSolution(ws, record()), 'b2')
  // Abandoned solutions are passed over; a damaged or unfinished line changes nothing.
  marks(ws, id, status('b2', 'abandoned'), 'not json', { v: 1, kind: 'solution.status', solution: 'c3', status: 'retired', at: 'x' }, { v: 2, kind: 'solution.status', solution: 'c3', status: 'abandoned', at: 'x' })
  assert.deepEqual([...solutionStatuses(ws, id)], [['b2', 'abandoned']])
  assert.equal(defaultSolution(ws, record()), 'c3')
  appendFileSync(join(designDir(ws, id), 'marks.jsonl'), JSON.stringify(status('c3', 'abandoned')))
  assert.equal(defaultSolution(ws, record()), 'c3', 'a line without its newline is not read yet')
  appendFileSync(join(designDir(ws, id), 'marks.jsonl'), '\n')
  assert.equal(defaultSolution(ws, record()), 's1')
  // The chosen solution wins over a newer one; the newest record of a solution is its status; one solution is chosen.
  marks(ws, id, status('b2', 'active'), status('c3', 'chosen'))
  assert.deepEqual(listSolutions(ws, record()).map(row => [row.name, row.status]), [['b2', 'active'], ['c3', 'chosen'], ['s1', 'active']])
  assert.equal(defaultSolution(ws, record()), 'c3')
  marks(ws, id, status('s1', 'chosen'))
  assert.deepEqual([...solutionStatuses(ws, id)].sort(), [['b2', 'active'], ['c3', 'active'], ['s1', 'chosen']])
  assert.equal(defaultSolution(ws, record()), 's1')
  marks(ws, id, status('s1', 'abandoned'), status('c3', 'abandoned'))
  assert.equal(defaultSolution(ws, record()), 'b2')
  // A new conversation continues: not the abandoned first solution, and it reads each solution's status.
  const b = h.addAgent('S-b', ws)
  const continued = await h.tool(b, { action: 'continue', requirement: id })
  assert.equal(continued.value.binding.variant, 'b2')
  assert.deepEqual(continued.read.solutions.map((s: any) => [s.name, s.status, s.newest_node]), [['b2', 'active', 'bbbb2222'], ['c3', 'abandoned', 'cccc3333'], ['s1', 'abandoned', 'aaaa1111']])
  // The conversation that worked on c3 leaves for another requirement and comes back: to c3, whatever the others say.
  await h.tool(a, { action: 'solution', solution: 'c3' })
  const elsewhere: string = (await h.tool(a, { action: 'new', name: 'Other', statement: 'y' })).value.binding.design
  assert.notEqual(elsewhere, id)
  assert.equal(h.store.lastSolution('S-a', ws, id), 'c3')
  assert.equal((await h.tool(a, { action: 'continue', requirement: id })).value.binding.variant, 'c3')
  // ... also after the app was restarted in between (the bindings file keeps it).
  await h.tool(a, { action: 'continue', requirement: elsewhere })
  const again = host({ data })
  assert.equal(again.store.lastSolution('S-a', ws, id), 'c3')
  assert.equal((await again.tool(again.addAgent('S-a', ws), { action: 'continue', requirement: id })).value.binding.variant, 'c3')
  // A solution it last worked on that is gone is not continued.
  assert.equal(defaultSolution(ws, record(), 'gone'), 'b2')
  // Every solution abandoned: the last resort is the branch HEAD names.
  marks(ws, id, status('b2', 'abandoned'))
  assert.equal(defaultSolution(ws, record()), 's1')
  // No marks file, an unreadable one, one that is a folder: no statuses, no error.
  assert.deepEqual([...solutionStatuses(ws, 'd-000000000000')], [])
  rmSync(join(designDir(ws, id), 'marks.jsonl'))
  mkdirSync(join(designDir(ws, id), 'marks.jsonl'))
  assert.deepEqual(listSolutions(ws, record()).map(row => row.status), ['active', 'active', 'active'])
})

test('gate-and-binding-3: before anything is recorded the first solution is continued; a started solution without nodes comes after those that have some', async () => {
  const ws = tmp()
  const h = host()
  const id: string = (await h.tool(h.addAgent('S-a', ws), { action: 'new', name: 'Expander', statement: '2x' })).value.binding.design
  const record = readDesign(ws, id)!
  const folder = join(ws, ...record.workdir!.split('/'))
  mkdirSync(join(folder, 'zz-later'))
  assert.equal(defaultSolution(ws, record), 's1', 'working folders only: the first solution')
  // A registered solution (the Kit's record) comes before a folder; a solution with nodes before both.
  mkdirSync(join(designDir(ws, id), 'solutions'), { recursive: true })
  writeFileSync(join(designDir(ws, id), 'solutions', 'b2.json'), JSON.stringify({ schema: 'os-optics-kit.tree.solution', v: 1, name: 'b2', title: null, from: null }))
  assert.equal(defaultSolution(ws, record), 'b2')
  nodeTree(designDir(ws, id), 'aaaa1111', { project: {} }, 's1')
  utimesSync(join(designDir(ws, id), 'refs', 'heads', 's1'), new Date('2026-01-01T00:00:00Z'), new Date('2026-01-01T00:00:00Z'))
  assert.equal(defaultSolution(ws, record), 's1')
  assert.equal(defaultSolution(tmp(), record), 's1', 'a requirement without any solution: the first one')
})

// ------------------------------------------------------------------------------------------------ the review round: lookups

/** The Kit's `tools/os_optics_kit` source folder, only from `OS_OPTICS_KIT_SOURCE` (`scripts/check-upstream-mains.mjs` sets it). */
const KIT_SOURCE = process.env.OS_OPTICS_KIT_SOURCE ?? ''
/** Why the check against the Kit's source does not run here; false when it does. */
const NO_KIT_SOURCE = KIT_SOURCE === '' ? 'set OS_OPTICS_KIT_SOURCE to the Kit\'s tools/os_optics_kit folder to run this'
  : existsSync(join(KIT_SOURCE, 'node_tool.py')) ? false : 'OS_OPTICS_KIT_SOURCE has no node_tool.py'

test('gate-and-binding-4: the Kit\'s lookups are reads at the gate: an unbound conversation runs them without a choice and without a new requirement', async () => {
  const reads = ['os-optics-kit requirement list', 'os-optics-kit node status', 'os-optics-kit node status --solution s1',
    'os-optics-kit materials', 'os-optics-kit materials --list --offset 10 --limit 5', 'os-optics-kit materials --id G1 --nm 450 550',
    'os-optics-kit node status --requirement d-0123456789ab', 'os-optics-kit node verify', 'os-optics-kit node verify HEAD --no-engine',
    'os-optics-kit node solution list', 'os-optics-kit node solution list --workspace .', 'os-optics-kit node lineage', 'os-optics-kit node lineage --requirement d-0123456789ab',
    'os-optics-kit observe catalog', 'os-optics-kit observe plan input.json', 'os-optics-kit mechanical pick a.json views p.json',
    'os-optics-kit node reproduce abcdef12',
    'os-optics-kit node log s1', 'os-optics-kit node show s1 --project',
    'os-optics-kit node diff a b --metrics-only', 'os-optics-kit node schema tree', 'python -m os_optics_kit requirement list',
    'os-optics-kit node portfolio list', 'os-optics-kit node portfolio snapshot', 'os-optics-kit node portfolio replay x.jsonl',
    'os-optics-kit.exe node status', 'os-optics-kit node status | head -40', 'os-optics-kit requirement --help', 'os-optics-kit node solution --help']
  const writes = ['os-optics-kit requirement new --name x', 'os-optics-kit requirement use d-0123456789ab', 'os-optics-kit requirement set --name y',
    'os-optics-kit observe example --out=req.json', 'os-optics-kit observe run req.json --save evidence.json',
    'os-optics-kit observe search req.json', 'os-optics-kit mechanical example demo', 'os-optics-kit mechanical check a b c --out views',
    'os-optics-kit render3d scene --out image', 'os-optics-kit optical-paths input.json --out paths.json',
    'os-optics-kit requirement', 'os-optics-kit requirement rename x', 'os-optics-kit node commit p.json', 'os-optics-kit node solution start b2',
    'os-optics-kit node solution status b2 abandoned --reason x', 'os-optics-kit node solution title b2 Asphere', 'os-optics-kit node solution',
    'os-optics-kit node mark HEAD delivery', 'os-optics-kit node unmark HEAD milestone', 'os-optics-kit node checkout s1 --out p.json',
    'os-optics-kit node portfolio', ...['init', 'add', 'remove', 'replace', 'restore', 'close', 'event', 'export'].map(action => `os-optics-kit node portfolio ${action}`),
    'os-optics-kit node ref s1 abcdef12', 'os-optics-kit node gc', 'os-optics-kit node layout docked', 'os-optics-kit node teleport',
    'os-optics-kit node status > status.json', 'os-optics-kit node status && os-optics-kit node commit p.json']
  for (const command of reads) {
    assert.equal(readOnlyCommand(command), true, command)
  }
  for (const command of writes) assert.equal(readOnlyCommand(command), false, command)
  // At the gate: a workspace with a requirement, a new conversation that only looks.
  const ws = tmp()
  const h = host()
  await h.tool(h.addAgent('S-first', ws), { action: 'new', name: 'Expander', statement: '2x' })
  const looker = h.addAgent('S-looker', ws)
  for (const command of reads) allowed(await h.call(looker, 'bash', { command }))
  assert.equal(h.store.bindingFor('S-looker'), undefined)
  assert.equal(listDesigns(ws).length, 1, 'no requirement was registered for a lookup')
  assert.deepEqual(await h.step(looker), [], 'and nothing is said about a choice')
  // An empty workspace: a lookup registers nothing either.
  const empty = tmp()
  const alone = h.addAgent('S-alone', empty)
  allowed(await h.call(alone, 'bash', { command: 'os-optics-kit mode && os-optics-kit materials' }))
  allowed(await h.call(alone, 'bash', { command: 'os-optics-kit requirement list' }))
  allowed(await h.call(alone, 'bash', { command: 'os-optics-kit node status' }))
  assert.equal(listDesigns(empty).length, 0)
  // A real write runs read-only too: the sandbox blocks it, and its result carries the choice.
  assert.match((await h.run(looker, 'bash', { command: 'os-optics-kit node commit project.json -m first' }, { writes: true })).text, /the write above was blocked\]\n1\. d-/)
})

test('gate-and-binding-4: every top-level command of the Kit and every subcommand of its `node` and `requirement` tools is classified (needs OS_OPTICS_KIT_SOURCE)', { skip: NO_KIT_SOURCE }, () => {
  /** The subcommands a Kit tool's parser registers: `sub("name", ...)`, `action("name", ...)`, `add_parser("name", ...)`. */
  const parsed = (file: string, pattern: RegExp): string[] => [...readFileSync(join(KIT_SOURCE, file), 'utf8').matchAll(pattern)].map(match => match[1]!)
  const node = parsed('node_tool.py', /\b(?:sub|commands\.add_parser)\(\s*"([a-z][a-z0-9_-]*)"/g)
  const solution = parsed('node_tool.py', /\b(?:action|actions\.add_parser)\(\s*"([a-z][a-z0-9_-]*)"/g)
  const requirement = parsed('requirement_tool.py', /\b(?:sub|commands\.add_parser)\(\s*"([a-z][a-z0-9_-]*)"/g)
  // The parsers were read: the commands this change was written against are all there.
  for (const name of ['commit', 'status', 'solution', 'mark', 'unmark', 'verify', 'log', 'show', 'diff', 'checkout', 'ref', 'gc', 'layout', 'schema']) assert.ok(node.includes(name), `node ${name}`)
  assert.deepEqual([...solution].sort(), ['list', 'start', 'status', 'title'])
  assert.deepEqual([...requirement].sort(), ['list', 'new', 'set', 'use'])
  // `node portfolio` has a module of its own: its edits are one list of the ledger, the other names stand in the parser's loop.
  const quoted = (text = ''): string[] => [...text.matchAll(/"([a-z][a-z0-9_-]*)"/g)].map(match => match[1]!)
  const source = (file: string): string => existsSync(join(KIT_SOURCE, 'delivery', file)) ? readFileSync(join(KIT_SOURCE, 'delivery', file), 'utf8') : ''
  const portfolio = source('command.py') === '' ? [] : [...quoted(/^EDITS = \(([^)]*)\)/m.exec(source('ledger.py'))?.[1]), ...quoted(/for name in \(\*EDITS,([^)]*)\)/.exec(source('command.py'))?.[1])]
  if (source('command.py') !== '') for (const name of ['init', 'close', 'event', 'replay']) assert.ok(portfolio.includes(name), `node portfolio ${name}`)
  // The command line's own table: `"name": ("module", ...)` or the same over more lines.
  const commands = [.../^COMMANDS\b[^{]*\{([^]*?)^\}/m.exec(readFileSync(join(KIT_SOURCE, 'cli.py'), 'utf8'))![1]!.matchAll(/^ {4}"([a-z][a-z0-9-]*)":/gm)].map(match => match[1]!)
  for (const name of ['summary', 'optimize', 'render', 'node']) assert.ok(commands.includes(name), name)
  const known = (table: CommandTable): string[] => Object.keys(table)
  const unknown = [
    ...commands.filter(name => !known(KIT_COMMANDS).includes(name)),
    ...node.filter(name => !known(KIT_COMMANDS.node).includes(name)).map(name => `node ${name}`),
    ...portfolio.filter(name => !known(KIT_COMMANDS.node.portfolio).includes(name)).map(name => `node portfolio ${name}`),
    ...solution.filter(name => !known(KIT_COMMANDS.node.solution).includes(name)).map(name => `node solution ${name}`),
    ...requirement.filter(name => !known(KIT_COMMANDS.requirement).includes(name)).map(name => `requirement ${name}`),
  ]
  assert.deepEqual(unknown, [], 'the Kit has a command that KIT_COMMANDS (src/command-tables.ts) does not classify: decide whether it is a read or a write and add it')
})

test('commands that only measure, check or choose a drawing style need no requirement', () => {
  for (const read of ['os-optics-kit live case style expander bench', 'os-optics-kit barrel check housed.json', 'os-optics project thermal p.json --request t.json',
    'os-optics project cold-stop p.json --request c.json']) assert.equal(readOnlyCommand(read), true, read)
  for (const write of ['os-optics-kit barrel generate p.json --lens L1 --out h.json', 'os-optics-kit barrel compare h.json --out c.json',
    'os-optics-kit export compare p.json p.zmx --out check', 'os-optics project thermal p.json --request t.json --projects-dir at']) assert.equal(readOnlyCommand(write), false, write)
})

test('a requirement the Host registers has the name and statement it gives, and is otherwise an ordinary one', async () => {
  const ws = tmp()
  const h = host({ firstMessage: 'Something else' })
  const lead = h.addAgent('S-lead', ws)
  const helper = h.addAgent('S-helper', ws, 'S-lead')
  const bound = await h.store.ensureDesign(lead, { name: 'neutral', statement: 'Design a lens.\nUse two glasses.' })
  const record = readDesign(ws, bound!.design)!
  assert.deepEqual([record.name, statementOf(record)], ['neutral', 'Design a lens.\nUse two glasses.'])
  assert.ok(existsSync(bound!.dir!))
  assert.equal(h.store.bindingFor('S-helper')?.design, bound!.design, 'helpers inherit it')
  // A conversation that has a requirement keeps it as it is.
  assert.equal((await h.store.ensureDesign(helper, { name: 'other', statement: 'x' }))?.design, bound!.design)
  assert.deepEqual(listDesigns(ws).map(row => row.title), ['neutral'])
})

// ------------------------------------------------------------------------------------------------ the review round: solution names

test('windows-and-kit-1: one name rule, the Kit\'s, wherever a solution name enters; a refusal suggests a name that works', async () => {
  // The Kit's `branch_problem` (tree/store.py): every one of these is refused there.
  const refused: Record<string, string> = {
    aux: 's-aux', con: 's-con', 'con.v2': 's-con.v2', nul: 's-nul', prn: 's-prn', com1: 's-com1', lpt9: 's-lpt9', head: 's-head', 'v1.': 'v1',
    'a..b': 'a.b', 'x.tmp': 'x', 'x.lock': 'x', 'b2.lock.tmp': 'b2', variants: 's-variants', 'Wide Field': 'wide-field', '-b2': 'b2', '': 'b2', '...': 'b2',
    [`${'a'.repeat(70)}`]: 'a'.repeat(40), 'Ünïcode 名': 'unicode',
  }
  for (const [name, suggestion] of Object.entries(refused)) {
    const problem = solutionNameProblem(name)
    assert.ok(problem !== undefined, `${JSON.stringify(name)} must be refused`)
    assert.ok(problem.endsWith(`Choose another solution name, for example ${JSON.stringify(suggestion)}`), problem)
    assert.equal(solutionNameProblem(suggestion), undefined, `the suggestion ${suggestion} must be valid`)
    assert.equal(suggestSolutionName(name), suggestion)
  }
  for (const name of ['s1', 'b2', 'main', 'wide-field', 'v1.2', 'a_b', 'console', 'auxiliary', 'heads', 'com10', 'x.tmpl', '0', 'a'.repeat(63)]) {
    assert.equal(solutionNameProblem(name), undefined, name)
  }
  assert.equal(solutionNameProblem('aux'), '"aux" cannot name a solution: the part before the first "." cannot be a Windows device name (con, prn, aux, nul, com1-9, lpt1-9). Choose another solution name, for example "s-aux"')
  assert.equal(solutionNameProblem('head'), '"head" cannot name a solution: "head" would clash with the tree\'s HEAD. Choose another solution name, for example "s-head"')
  assert.equal(solutionNameProblem('v1.'), '"v1." cannot name a solution: a solution name has no ".." and does not end in ".", ".lock" or ".tmp". Choose another solution name, for example "v1"')
  // Every action that takes a solution name refuses it before anything is registered, made or bound.
  const ws = tmp()
  const h = host({ kit: ({ args }) => kitOk(String(args[3]), String(args[3])) })
  const lead = h.addAgent('S-lead', ws)
  for (const name of ['aux', 'head', 'v1.', 'x.tmp']) {
    const made = (await h.tool(lead, { action: 'new', name: 'Expander', statement: '2x', solution: name })).value
    assert.deepEqual([made.ok, made.error.code], [false, 'DESIGN_INVALID'], name)
    assert.match(made.error.message, /cannot name a solution: .*Choose another solution name, for example "/)
  }
  assert.deepEqual([listDesigns(ws).length, existsSync(join(ws, 'designs')), h.store.bindingFor('S-lead')], [0, false, undefined])
  const id: string = (await h.tool(lead, { action: 'new', name: 'Expander', statement: '2x' })).value.binding.design
  const folder = join(ws, ...readDesign(ws, id)!.workdir!.split('/'))
  const other = h.addAgent('S-other', ws)
  assert.equal((await h.tool(other, { action: 'derive', source: id, name: 'Derived', solution: 'nul' })).value.error.code, 'DESIGN_INVALID')
  assert.equal((await h.tool(other, { action: 'continue', requirement: id, solution: 'head' })).value.error.code, 'DESIGN_INVALID')
  assert.equal((await h.tool(lead, { action: 'solution', solution: 'com1' })).value.error.code, 'DESIGN_INVALID')
  assert.equal((await h.tool(lead, { action: 'solution', solution: 'b2.lock', from: 'current' })).value.error.code, 'DESIGN_INVALID')
  const routed = await h.post({ action: 'solution', rootSessionId: 'S-lead', solution: 'aux' })
  assert.deepEqual([routed.status, routed.body.error.code], [400, 'DESIGN_INVALID'])
  assert.match(routed.body.error.message, /for example "s-aux"$/)
  assert.equal((await h.post({ action: 'new', rootSessionId: 'S-other', name: 'By hand', solution: 'lpt1' })).status, 400)
  assert.deepEqual(readdirSync(folder), ['s1'], 'no folder of a refused name was made')
  assert.deepEqual([listDesigns(ws).length, h.kitCalls.length], [1, 0])
  // A name the Kit hands back that breaks the rule is not bound either: the Host's own free name is used.
  const odd = host({ kit: () => kitOk('aux', 'b2') })
  const ws2 = tmp()
  const lead2 = odd.addAgent('S-lead', ws2)
  await odd.tool(lead2, { action: 'new', name: 'Expander', statement: '2x' })
  assert.equal((await odd.tool(lead2, { action: 'solution', solution: 'b2' })).value.binding.variant, 'b2')
})

test('windows-and-kit-1: a conversation already bound to a name the Kit refuses is told the call that leaves it, and can leave', async () => {
  const ws = tmp()
  const data = tmp()
  const id = 'd-00000000dead'
  const workdir = 'designs/trap-00dead'
  registered(ws, id, 'Trap', workdir)
  const stuck = join(ws, ...workdir.split('/'), 'head')
  mkdirSync(stuck, { recursive: true })
  writeFileSync(join(stuck, 'project.json'), '{"kept":true}\n')
  mkdirSync(join(data, 'oso', 'designs'), { recursive: true })
  writeFileSync(join(data, ...BINDINGS_FILE), JSON.stringify({ schema: 'os-optics.design-bindings', v: 1,
    sessions: { 'S-stuck': { workspace: ws, design: id, variant: 'head', origin: 'agent', bound_at: '2026-12-18T00:00:00.000Z', dir: stuck } } }))
  // The Kit as it is: any call under DSH_OSO_DESIGN_VARIANT=head is refused before it does anything.
  const h = host({ data, kit: ({ args, env }) => (env.DSH_OSO_DESIGN_VARIANT === 'head'
    ? { exit: 4, stdout: '', stderr: '{"error":{"code":"DESIGN_ID_INVALID","message":"DSH_OSO_DESIGN_VARIANT=\'head\' is not a branch name"}}\n' }
    : kitOk(String(args[3]), String(args[3]))) })
  const agent = h.addAgent('S-stuck', ws)
  assert.equal(h.store.bindingFor('S-stuck')?.variant, 'head')
  // Every command and file write is refused by the Host itself, with the exact next call; a lookup too (on Windows a
  // device name's folder cannot even be entered).
  for (const [tool, args] of [['bash', WRITE], ['bash', { command: 'ls' }], ['write', { file_path: 'project.json', content: '{}' }]] as const) {
    const reason = denied(await h.call(agent, tool, args), 'DESIGN_UNAVAILABLE')
    assert.equal(reason, `This conversation is bound to solution "head" of requirement ${id}, and that name cannot be used ("head" would clash with the tree's HEAD): `
      + 'no Kit command works there. Nothing ran and no file was changed. Move this conversation to a solution with a valid name: '
      + '`requirement` {"action":"solution","from":"current"} (the runtime names it and copies this solution\'s files); if that is refused, '
      + '`requirement` {"action":"solution","from":"requirement"} starts an empty one. Then run this call again.')
  }
  // The tool is not gated; continuing the same requirement no longer keeps the unusable solution ...
  assert.deepEqual(listSolutions(ws, readDesign(ws, id)!).map(row => row.name), [], 'a name that cannot be used is no solution to continue')
  // ... and the call the refusal names leaves it: the Kit is asked under the requirement alone, the files come along.
  const left = await h.tool(agent, { action: 'solution', from: 'current' })
  assert.equal(left.value.ok, true, JSON.stringify(left.value))
  assert.deepEqual(h.kitCalls.map(c => [c.args.join(' '), c.env.DSH_OSO_DESIGN_VARIANT, c.env.DSH_OSO_DESIGN_DIR]), [['node solution start s2 --from requirement', 'main', undefined]])
  assert.deepEqual([left.value.binding.variant, left.value.binding.dir], ['s2', join(ws, ...workdir.split('/'), 's2')])
  assert.equal(readFileSync(join(left.value.binding.dir, 'project.json'), 'utf8'), '{"kept":true}\n')
  allowed(await h.call(agent, 'bash', WRITE))
  assert.equal(readFileSync(join(stuck, 'project.json'), 'utf8'), '{"kept":true}\n', 'the old folder is left as it is')
  // Another conversation in the same trap continues the requirement instead: it lands on a usable solution.
  const data2 = tmp()
  mkdirSync(join(data2, 'oso', 'designs'), { recursive: true })
  writeFileSync(join(data2, ...BINDINGS_FILE), JSON.stringify({ schema: 'os-optics.design-bindings', v: 1,
    sessions: { 'S-two': { workspace: ws, design: id, variant: 'head', origin: 'agent', bound_at: '2026-12-18T00:00:00.000Z', dir: stuck } } }))
  const h2 = host({ data: data2 })
  const two = h2.addAgent('S-two', ws)
  const continued = (await h2.tool(two, { action: 'continue', requirement: id })).value
  assert.deepEqual([continued.ok, continued.binding.variant], [true, 's2'])
  allowed(await h2.call(two, 'bash', WRITE))
})

// ------------------------------------------------------------------------------------------------ the review round: smaller findings

test('gate-and-binding-5: a helper of a conversation without a requirement is never sent from one refused call to another', async () => {
  const ws = tmp()
  const h = host({ mode: 'user-directed' })
  await h.tool(h.addAgent('S-first', ws), { action: 'new', name: 'Expander', statement: '2x' })
  h.addAgent('S-lead', ws)
  const helper = h.addAgent('S-helper', ws, 'S-lead')
  const answers = [
    (await h.tool(helper, { action: 'continue', requirement: 'd-000000b00000' })).value,
    (await h.tool(helper, { action: 'new', name: 'Mine', statement: 'x' })).value,
    (await h.tool(helper, { action: 'solution', solution: 'b2', from: 'current' })).value,
    (await h.tool(helper, { action: 'solution' })).value,
  ]
  assert.deepEqual(answers.map(a => a.error.code), ['DESIGN_BUSY', 'DESIGN_BUSY', 'DESIGN_NOT_FOUND', 'DESIGN_NOT_FOUND'])
  for (const answer of answers) {
    // No refusal quotes a call (they would all be refused); each says who decides and what the helper does now.
    assert.doesNotMatch(answer.error.message, /\{"action"/, answer.error.message)
    assert.match(answer.error.message, /this conversation has no requirement yet, and only its lead can bind one: for a helper `continue`, `new` and `solution` are refused until then, so stop calling this tool\. Report to your lead that it must choose or start a requirement first, and wait for its instruction$/)
  }
  const current = (await h.tool(helper, { action: 'current' })).read
  assert.deepEqual([current.ok, current.binding], [true, null])
  assert.doesNotMatch(current.note, /\{"action"/)
  assert.equal(h.store.bindingFor('S-helper'), undefined)
  // Once the lead has a requirement, a helper is offered the one call it may make, and it works.
  const lead = h.agents.get('S-lead')!
  await h.tool(lead, { action: 'continue', requirement: 'd-000000b00000' })
  const refused = (await h.tool(helper, { action: 'new', name: 'Mine', statement: 'x' })).value
  assert.match(refused.error.message, /a helper may start a solution for itself: `requirement` \{"action":"solution","solution":"<name>","from":"current"\}\)$/)
  assert.equal((await h.tool(helper, { action: 'solution', solution: 'helper-own', from: 'current' })).value.binding.variant, 'helper-own')
})

test('windows-and-kit-4: a solution the Kit registered whose folder cannot be made is entered by its name, not registered again; entering it seeds its start node', async () => {
  const ws = tmp()
  const calls: SeedCall[] = []
  let broken = true
  const seed: DesignSeeder = async request => (broken ? { ok: false, message: 'simulated: the checkout did not verify' } : fakeSeeder(calls)(request))
  // A Kit that registers as the real one does: the record first (never rewritten), a taken name with a suffix.
  let root = ''
  const h = host({ seed, kit: ({ args }) => {
    const dir = join(root, 'solutions')
    mkdirSync(dir, { recursive: true })
    let name = String(args[3])
    for (let n = 2; existsSync(join(dir, `${name}.json`)); n++) name = `${String(args[3])}-${n}`
    const from = args[5] === 'requirement' ? null : { node: args[5] }
    writeFileSync(join(dir, `${name}.json`), JSON.stringify({ schema: 'os-optics-kit.tree.solution', v: 1, name, title: null, from, origin: 'start' }))
    return kitOk(name, String(args[3]))
  } })
  const lead = h.addAgent('S-lead', ws)
  const id: string = (await h.tool(lead, { action: 'new', name: 'Expander', statement: '2x' })).value.binding.design
  root = designDir(ws, id)
  const folder = join(ws, ...readDesign(ws, id)!.workdir!.split('/'))
  nodeTree(root, 'aaaa1111', { project: { a: 1 } }, 's1')
  const failed = (await h.tool(lead, { action: 'solution', solution: 'b2', from: 'current' })).value
  assert.deepEqual([failed.ok, failed.error.code], [false, 'UNAVAILABLE'])
  // It does not say "nothing changed": the name is registered, and the retry it names does not register another.
  assert.equal(failed.error.message, 'solution b2 is registered, but its working folder could not be made: could not start this working folder from node aaaa1111 of '
    + `${id}: simulated: the checkout did not verify. This conversation still works on solution s1. To enter solution b2 without registering another name: `
    + '`requirement` {"action":"solution","solution":"b2"}')
  assert.deepEqual(failed.solutions.map((s: any) => s.name), ['b2', 's1'])
  assert.equal(h.store.bindingFor('S-lead')?.variant, 's1')
  assert.equal(existsSync(join(folder, 'b2')), false)
  // The named retry while the seeding still fails: refused again, nothing more registered, and a way on that cannot fail.
  const again = (await h.tool(lead, { action: 'solution', solution: 'b2' })).value
  assert.equal(again.error.code, 'UNAVAILABLE')
  assert.match(again.error.message, /^solution b2 could not be entered: .*simulated: the checkout did not verify; nothing changed, this conversation still works on solution s1\. Do not ask for solution b2 again\. Start another solution instead: `requirement` \{"action":"solution","from":"requirement"\} \(from nothing: this cannot fail the same way\), or `requirement` \{"action":"solution","from":"<another node id>"\}$/)
  // A model that repeats its first call as it was (the same name, the same start) does not pile up b2-2, b2-3 either:
  // the solution that was registered for that very start is entered.
  for (const from of ['current', 'aaaa1111']) {
    const repeated = (await h.tool(lead, { action: 'solution', solution: 'b2', from })).value
    assert.match(repeated.error.message, /^solution b2 could not be entered: /, from)
  }
  assert.deepEqual(readdirSync(join(root, 'solutions')), ['b2.json'], 'no b2-2, b2-3')
  assert.equal(h.kitCalls.length, 1, 'the Kit was asked to register once')
  assert.equal(existsSync(join(folder, 'b2')), false, 'no empty folder that would be committed as a continuation of the node')
  // Once the node can be checked out: entering the registered solution seeds its folder from the node it starts from.
  broken = false
  const entered = (await h.tool(lead, { action: 'solution', solution: 'b2', from: 'current' })).value
  assert.deepEqual([entered.ok, entered.binding.variant, entered.binding.base, entered.solution.started], [true, 'b2', 'aaaa1111', false])
  assert.deepEqual(calls.map(c => [c.node, c.outDir]), [['aaaa1111', join(folder, 'b2')]])
  assert.deepEqual(JSON.parse(readFileSync(join(folder, 'b2', 'project.json'), 'utf8')), { a: 1 })
  assert.equal(h.store.envOf(h.store.bindingFor('S-lead'))[BINDING_ENV.base], 'aaaa1111')
  // A solution started in a shell (`os-optics-kit node solution start c3 --from NODE`) and entered through the tool
  // or by continue: the same.
  writeFileSync(join(root, 'solutions', 'c3.json'), JSON.stringify({ schema: 'os-optics-kit.tree.solution', v: 1, name: 'c3', title: null, from: { node: 'aaaa1111' }, origin: 'start' }))
  assert.equal(solutionStart(ws, id, 'c3'), 'aaaa1111')
  const other = h.addAgent('S-other', ws)
  const continued = (await h.tool(other, { action: 'continue', requirement: id, solution: 'c3' })).value
  assert.deepEqual([continued.binding.variant, continued.binding.base], ['c3', 'aaaa1111'])
  assert.deepEqual(JSON.parse(readFileSync(join(folder, 'c3', 'project.json'), 'utf8')), { a: 1 })
  // Without a Kit nothing is registered before the folder exists: "nothing changed" is true there.
  const bare = host({ seed: async () => ({ ok: false, message: 'no Kit' }) })
  const ws2 = tmp()
  const solo = bare.addAgent('S-solo', ws2)
  const id2: string = (await bare.tool(solo, { action: 'new', name: 'Expander', statement: '2x' })).value.binding.design
  nodeTree(designDir(ws2, id2), 'aaaa1111', { project: {} }, 's1')
  assert.match((await bare.tool(solo, { action: 'solution', solution: 'b2', from: 'current' })).value.error.message, /no Kit; nothing changed\. The same call would fail the same way: tell the user what could not be made, or choose another start point or name$/)
})

// ------------------------------------------------------------------------------------------------ read-only results (HFIX5)

/** Windows PowerShell 5.1's two error records for the runtime's UTF-8 preamble under ConstrainedLanguage, as the real
 *  ACL runner gave them in read-only (en-US). */
const PREAMBLE_EN = 'Cannot create type. Only core types are supported in this language mode.\r\nAt line:1 char:1\r\n'
  + '+ [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false);  ...\r\n+ ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~\r\n'
  + '    + CategoryInfo          : InvalidOperation: (:) [], RuntimeException\r\n    + FullyQualifiedErrorId : CannotCreateTypeConstrainedLanguage\r\n \r\n'
  + 'Cannot create type. Only core types are supported in this language mode.\r\nAt line:1 char:70\r\n'
  + '+ ... ew($false); $OutputEncoding = [System.Text.UTF8Encoding]::new($false) ...\r\n+                 ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~\r\n'
  + '    + CategoryInfo          : InvalidOperation: (:) [], RuntimeException\r\n    + FullyQualifiedErrorId : CannotCreateTypeConstrainedLanguage\r\n \r\n'
/** The same records with the zh-CN display language (message and position line translated). */
const PREAMBLE_ZH = PREAMBLE_EN.replaceAll('Cannot create type. Only core types are supported in this language mode.', '无法创建类型。此语言模式仅支持核心类型。')
  .replace('At line:1 char:1\r\n', '所在位置 行:1 字符: 1\r\n').replace('At line:1 char:70\r\n', '所在位置 行:1 字符: 70\r\n').replaceAll('(:) [], RuntimeException', '(:) []，RuntimeException')
/** The command's own refusal in ConstrainedLanguage (after the preamble on line 1): it stays. */
const OWN_CLM_ERROR = 'Cannot invoke method. Method invocation is supported only on core types in this language mode.\r\nAt line:1 char:129\r\n'
  + "+ ... F8Encoding]::new($false); [System.IO.File]::ReadAllText('notes.json')\r\n+                               ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~\r\n"
  + '    + CategoryInfo          : InvalidOperation: (:) [], RuntimeException\r\n    + FullyQualifiedErrorId : MethodInvocationNotSupportedInConstrainedLanguage\r\n \r\n'
/** A refused Set-Content as Windows PowerShell 5.1 reports it, wrapped at the console width. */
const setContentDenied = (path: string): string => `Set-Content : Access to the path '${path}' is \r\ndenied.\r\nAt line:1 char:129\r\n`
  + '+ ... Encoding]::new($false); Set-Content -Path probe.txt -Value hi; Write- ...\r\n+                             ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~\r\n'
  + '    + CategoryInfo          : PermissionDenied: (probe.txt:String) [Set-Content], Unauthorized \r\n   AccessException\r\n'
  + '    + FullyQualifiedErrorId : GetContentWriterUnauthorizedAccessError,Microsoft.PowerShell.Commands.SetContentCommand\r\n \r\n'
/** A refused Set-Content with the zh-CN display language (ro-check-harness\zh\err.txt), as a program that writes UTF-8
 *  would show it: no English word in it. */
const SET_CONTENT_ZH = 'Set-Content : 对路径“D:\\files\\sample-tmp\\sample\\s\\000000000001\\workfolder\\project\\ro-check-harness\\zh\\locked.txt”的访问\r\n'
  + '被拒绝。\r\n所在位置 D:\\files\\sample-tmp\\sample\\s\\000000000001\\workfolder\\project\\ro-check-harness\\zh\\zh.ps1:3 字符: 1\r\n'
  + '+ Set-Content -Path .\\locked.txt -Value y\r\n+ ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~\r\n'
  + '    + CategoryInfo          : NotSpecified: (:) [Set-Content], UnauthorizedAccessException\r\n'
  + '    + FullyQualifiedErrorId : System.UnauthorizedAccessException,Microsoft.PowerShell.Commands.SetContentCommand\r\n \r\n'
/**
 * What the runtime really gets from a read-only Windows PowerShell on a zh-CN system: its preamble fails, so it writes
 * in the console's code page (GBK), and the runtime reads the bytes as UTF-8 (dsh-pwsh-local). These are the stderr
 * bytes of `Set-Content -Path locked.txt -Value y; 'after'` (exit 0) in ro-check5-harness\zhws (out-zh.json): the two
 * preamble records, then the refusal. Its Chinese words and its quotes arrive as U+FFFD; its ASCII stays.
 */
const ZH_GBK_STDERR = Buffer.from(''
  + 'zt63qLS0vajA4NDNoaO0y9Pv0dTEo8q9vfbWp7PWusvQxMDg0M2how0Ky/nU2s671sMg0NA6MSDX1rf7OiAxDQorIFtDb25zb2xlXTo6T3V0cHV0RW5j'
  + 'b2RpbmcgPSBbU3lzdGVtLlRleHQuVVRGOEVuY29kaW5nXTo6bmV3KCRmYWxzZSk7ICAuLi4NCisgfn5+fn5+fn5+fn5+fn5+fn5+fn5+fn5+fn5+fn5+'
  + 'fn5+fn5+fn5+fn5+fn5+fn5+fn5+fn5+fn5+fn5+fn5+fn5+fg0KICAgICsgQ2F0ZWdvcnlJbmZvICAgICAgICAgIDogSW52YWxpZE9wZXJhdGlvbjog'
  + 'KDopIFtdo6xSdW50aW1lRXhjZXB0aW9uDQogICAgKyBGdWxseVF1YWxpZmllZEVycm9ySWQgOiBDYW5ub3RDcmVhdGVUeXBlQ29uc3RyYWluZWRMYW5n'
  + 'dWFnZQ0KIA0Kzt63qLS0vajA4NDNoaO0y9Pv0dTEo8q9vfbWp7PWusvQxMDg0M2how0Ky/nU2s671sMg0NA6MSDX1rf7OiA3MA0KKyAuLi4gZXcoJGZh'
  + 'bHNlKTsgJE91dHB1dEVuY29kaW5nID0gW1N5c3RlbS5UZXh0LlVURjhFbmNvZGluZ106Om5ldygkZmFsc2UpIC4uLg0KKyAgICAgICAgICAgICAgICAg'
  + 'fn5+fn5+fn5+fn5+fn5+fn5+fn5+fn5+fn5+fn5+fn5+fn5+fn5+fn5+fn5+fn5+fn5+fn5+fn5+DQogICAgKyBDYXRlZ29yeUluZm8gICAgICAgICAg'
  + 'OiBJbnZhbGlkT3BlcmF0aW9uOiAoOikgW12jrFJ1bnRpbWVFeGNlcHRpb24NCiAgICArIEZ1bGx5UXVhbGlmaWVkRXJyb3JJZCA6IENhbm5vdENyZWF0'
  + 'ZVR5cGVDb25zdHJhaW5lZExhbmd1YWdlDQogDQpTZXQtQ29udGVudCA6ILbUwre+tqGwRDpcZmlsZXNcc2FtcGxlLXRtcFxzYW1wbGVcc1wwMDAwMDAw'
  + 'MDAwMDFcd29ya2ZvbGRlclxwcm9qZWN0XHJvLWNoZWNrNS1oYXJuZXNzXHpod3NcbG9ja2VkLnR4dKGxtcQNCrfDzsqxu77cvvihow0Ky/nU2s671sMg'
  + '0NA6MSDX1rf7OiAxMjkNCisgLi4uIEVuY29kaW5nXTo6bmV3KCRmYWxzZSk7IFNldC1Db250ZW50IC1QYXRoIGxvY2tlZC50eHQgLVZhbHVlIHk7ICdh'
  + 'ZnRlciAuLi4NCisgICAgICAgICAgICAgICAgICAgICAgICAgICAgIH5+fn5+fn5+fn5+fn5+fn5+fn5+fn5+fn5+fn5+fn5+fn5+fn4NCiAgICArIENh'
  + 'dGVnb3J5SW5mbyAgICAgICAgICA6IE5vdFNwZWNpZmllZDogKDopIFtTZXQtQ29udGVudF0sIFVuYXV0aG9yaXplZEFjY2Vzc0V4Y2VwdGlvbg0KICAg'
  + 'ICsgRnVsbHlRdWFsaWZpZWRFcnJvcklkIDogU3lzdGVtLlVuYXV0aG9yaXplZEFjY2Vzc0V4Y2VwdGlvbixNaWNyb3NvZnQuUG93ZXJTaGVsbC5Db21t'
  + 'YW5kcy5TZXRDb250ZW50Q29tbWFuZA0KIA0K', 'base64')
const ZH_RUNTIME_STDERR = ZH_GBK_STDERR.toString('utf8')
const ZH_WORKSPACE = 'D:\\files\\sample-tmp\\sample\\s\\000000000001\\workfolder\\project\\ro-check5-harness\\zhws'
/** The refusals of PowerShell writes in the workspace that went on (exit 0), as the real ACL runner gave them in
 *  read-only (ro-check5-harness\out-ro.json, hfix6): the console wrapped each quoted path onto the next line, or over
 *  three. (The two preamble records came before each; `PREAMBLE_EN`.) */
const WRAPPED: Readonly<Record<string, string>> = {
  setThenEcho: "Set-Content : Access to the path \r\n'D:\\files\\sample-tmp\\sample\\s\\000000000001\\workfolder\\project\\ro-check5-harness\\ws\\probe2.txt' is denied.\r\nAt line:1 char:129\r\n+ ... ncoding]::new($false); Set-Content -Path probe2.txt -Value hi; Write- ...\r\n+                            ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~\r\n    + CategoryInfo          : PermissionDenied: (D:\\files\\sample...s\\ws\\probe2.txt:String) [Set-Content], Unauthorized \r\n   AccessException\r\n    + FullyQualifiedErrorId : GetContentWriterUnauthorizedAccessError,Microsoft.PowerShell.Commands.SetContentCommand\r\n \r\n",
  setDeepThenEcho: "Set-Content : Access to the path 'D:\\files\\sample-tmp\\sample\\s\\000000000001\\workfolder\\project\\ro-check5-harness\\ws\\des\r\nigns\\a-rather-long-folder-name-for-a-requirement\\solution-with-a-long-name-too\\runs\\r0001\\result-with-a-long-file-name.\r\njson' is denied.\r\nAt line:1 char:129\r\n+ ... ew($false); Set-Content -Path 'D:\\files\\sample-tmp\\sample\\s\\000000000 ...\r\n+                 ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~\r\n    + CategoryInfo          : PermissionDenied: (D:\\files\\sample...-file-name.json:String) [Set-Content], Unauthorized \r\n   AccessException\r\n    + FullyQualifiedErrorId : GetContentWriterUnauthorizedAccessError,Microsoft.PowerShell.Commands.SetContentCommand\r\n \r\n",
  copyThenEcho: "Copy-Item : Access to the path \r\n'D:\\files\\sample-tmp\\sample\\s\\000000000001\\workfolder\\project\\ro-check5-harness\\ws\\copy.json' is denied.\r\nAt line:1 char:129\r\n+ ... xt.UTF8Encoding]::new($false); Copy-Item notes.json copy.json; 'after ...\r\n+                                    ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~\r\n    + CategoryInfo          : PermissionDenied: (D:\\files\\sample...s\\ws\\notes.json:FileInfo) [Copy-Item], Unauthorized \r\n   AccessException\r\n    + FullyQualifiedErrorId : CopyFileInfoItemUnauthorizedAccessError,Microsoft.PowerShell.Commands.CopyItemCommand\r\n \r\n",
  removeThenEcho: "Remove-Item : Cannot remove item \r\nD:\\files\\sample-tmp\\sample\\s\\000000000001\\workfolder\\project\\ro-check5-harness\\ws\\notes.json: Access to the path \r\n'D:\\files\\sample-tmp\\sample\\s\\000000000001\\workfolder\\project\\ro-check5-harness\\ws\\notes.json' is denied.\r\nAt line:1 char:129\r\n+ ... ystem.Text.UTF8Encoding]::new($false); Remove-Item notes.json; 'after ...\r\n+                                            ~~~~~~~~~~~~~~~~~~~~~~\r\n    + CategoryInfo          : PermissionDenied: (D:\\files\\sample...s\\ws\\notes.json:FileInfo) [Remove-Item], Unauthoriz \r\n   edAccessException\r\n    + FullyQualifiedErrorId : RemoveFileSystemItemUnAuthorizedAccess,Microsoft.PowerShell.Commands.RemoveItemCommand\r\n",
  outFileThenEcho: "out-file : Access to the path \r\n'D:\\files\\sample-tmp\\sample\\s\\000000000001\\workfolder\\project\\hfix6\\ws-a-longer-name-0123456789ab\\probe3.txt' is \r\ndenied.\r\nAt line:1 char:129\r\n+ ... g = [System.Text.UTF8Encoding]::new($false); 'x' > probe3.txt; 'after ...\r\n+                                                  ~~~~~~~~~~~~~~~~\r\n    + CategoryInfo          : OpenError: (:) [Out-File], UnauthorizedAccessException\r\n    + FullyQualifiedErrorId : FileOpenFailure,Microsoft.PowerShell.Commands.OutFileCommand\r\n \r\n",
}
const CHECK_WS = 'D:\\files\\sample-tmp\\sample\\s\\000000000001\\workfolder\\project\\ro-check5-harness\\ws'
const BOUND_LINE = '[os-optics: this conversation had not chosen a requirement when this command ran, so it ran read-only and the write was blocked. '
  + 'It has a requirement now and its commands can write again: run the command again]'

test('read-only on Windows (H1): the preamble\'s two error records go from a held PowerShell result, in any display language; everything else stays', async () => {
  assert.equal(withoutPreambleErrors(PREAMBLE_EN), '')
  // PowerShell 7: one line each, in colour without NO_COLOR; a third one is the command's own.
  const seven = 'InvalidOperation: Cannot create type. Only core types are supported in this language mode.\r\n'
  const coloured = '\x1b[31;1mInvalidOperation: \x1b[31;1mCannot create type. Only core types are supported in this language mode.\x1b[0m\r\n'
  for (const line of [seven, coloured]) {
    assert.equal(withoutPreambleText(`notes.json\r\n[stderr]\n${line}${line}`), 'notes.json\r\n')
    assert.equal(withoutPreambleErrors(`${line}${line}${line}`), line)
    assert.equal(withoutPreambleErrors(line), line)
  }
  assert.equal(withoutPreambleErrors(PREAMBLE_ZH), '')
  assert.equal(withoutPreambleErrors(`${PREAMBLE_EN}${OWN_CLM_ERROR}`), OWN_CLM_ERROR, 'the command\'s own constrained-language error stays')
  assert.equal(withoutPreambleErrors(`${PREAMBLE_ZH}warning: x\r\n`), 'warning: x\r\n')
  // The command's own `[System.Text.UTF8Encoding]::new(...)` fails with the same id, but after the preamble: it stays.
  const own = PREAMBLE_EN.split(' \r\n')[0]!.replace('char:1\r\n', 'char:124\r\n') + ' \r\n'
  assert.equal(withoutPreambleErrors(own), own)
  const text = 'nothing to strip\n[stderr]\nboom\n'
  assert.equal(withoutPreambleErrors(text), text)
  // As the pwsh tool renders a result: stdout, `[stderr]`, then the markers.
  assert.equal(withoutPreambleText(`notes.json\r\n[stderr]\n${PREAMBLE_EN}`), 'notes.json\r\n')
  assert.equal(withoutPreambleText(`[stderr]\n${PREAMBLE_EN}`), '(no output)')
  assert.equal(withoutPreambleText(`[stderr]\n${PREAMBLE_EN}[exit code: 1]`), '(no output)\n[exit code: 1]')
  assert.equal(withoutPreambleText(`[stderr]\n${PREAMBLE_EN}${OWN_CLM_ERROR}[exit code: 1]`), `[stderr]\n${OWN_CLM_ERROR}[exit code: 1]`)

  const ws = tmp()
  const h = host()
  const id: string = (await h.tool(h.addAgent('S-first', ws), { action: 'new', name: 'Expander', statement: '2x' })).value.binding.design
  const lead = h.addAgent('S-lead', ws)
  // A held lead's read: its output only, nothing counted.
  await h.step(lead)
  assert.ok(!h.contextText(lead).includes('PowerShell'), 'a runtime that keeps the full language is not described as constrained')
  const ls = await h.run(lead, 'pwsh', { command: 'Get-ChildItem -Name' }, { stdout: 'notes.json\r\n', stderr: PREAMBLE_EN })
  assert.equal(h.modeOf(lead), 'read-only')
  assert.equal(ls.text, 'notes.json\r\n')
  assert.ok(h.contextText(lead).includes(CONSTRAINED), 'the preamble\'s errors show it: the session context says so from here on')
  assert.deepEqual(ls.post, { kind: 'accept', content: [{ type: 'text', text: 'notes.json\r\n' }] })
  assert.equal((await h.post({ action: 'status', rootSessionId: 'S-lead' })).body.choice, undefined, 'a read counts for nothing')
  // Its own error stays; a bash result is never touched.
  assert.equal((await h.run(lead, 'pwsh', { command: '[System.IO.File]::ReadAllText(\'notes.json\')' }, { stdout: '', stderr: `${PREAMBLE_EN}${OWN_CLM_ERROR}`, exitCode: 1 })).text,
    `[stderr]\n${OWN_CLM_ERROR}[exit code: 1]`)
  assert.equal((await h.run(lead, 'bash', { command: 'ls' }, { stderr: PREAMBLE_EN })).text, `done\n[stderr]\n${PREAMBLE_EN}`)
  // A blocked write that went on (exit 0): the preamble goes, the refusal stays, and the choice follows.
  const quiet = await h.run(lead, 'pwsh', { command: 'Set-Content -Path probe.txt -Value hi; Write-Output after' },
    { stdout: 'after\r\n', stderr: `${PREAMBLE_EN}${setContentDenied(join(ws, 'probe.txt'))}` })
  assert.ok(quiet.text.startsWith(`after\r\n[stderr]\n${setContentDenied(join(ws, 'probe.txt'))}\n[os-optics: this conversation has not chosen a requirement`), quiet.text)
  assert.ok(!quiet.text.includes('CannotCreateTypeConstrainedLanguage'))
  assert.deepEqual((await h.post({ action: 'status', rootSessionId: 'S-lead' })).body.choice, { refusals: 1, limit: CHOICE_REFUSALS_AUTONOMOUS })
  // Bound (not held), and the person's own Read Only: the preamble's records go there too (R3), nothing else changes.
  await h.tool(lead, { action: 'continue', requirement: id })
  assert.equal((await h.run(lead, 'pwsh', { command: 'Get-ChildItem -Name' }, { stdout: 'x\r\n', stderr: PREAMBLE_EN })).text, 'x\r\n')
  const careful = h.addAgent('S-careful', ws, undefined, 'idle', 'read-only')
  assert.equal((await h.run(careful, 'pwsh', { command: 'Get-ChildItem -Name' }, { stdout: 'x\r\n', stderr: PREAMBLE_EN })).text, 'x\r\n')
  assert.equal((await h.run(careful, 'pwsh', { command: 'Get-Item nope' }, { stdout: '', stderr: `${PREAMBLE_EN}${OWN_CLM_ERROR}`, exitCode: 1 })).text,
    `[stderr]\n${OWN_CLM_ERROR}[exit code: 1]`)
})

test('read-only on Windows (H1): the texts say what read-only changes for PowerShell once it is known', () => {
  const rows: DesignSummary[] = [{ id: 'd-000000000001', title: 'Expander', spec: '2x', status: 'idle', updated_at: '2026-12-18T09:00:00.000Z', source: null }]
  assert.ok(choiceMessage(rows, { constrained: true }).includes(`${READ_ONLY} ${CONSTRAINED}`))
  assert.ok(!choiceMessage(rows).includes('PowerShell'))
  assert.ok(helperChoiceMessage(rows, { constrained: true }).endsWith(`${READ_ONLY} ${CONSTRAINED}`))
  assert.ok(!choiceMessage(rows, { constrained: true, readOnly: false }).includes('PowerShell'), 'nothing runs read-only where the person chose the mode')
  const store = new DesignBindings()
  const context = folderContextText(store, 'S-x', rows, { constrained: true })
  assert.ok(context.includes(`nothing can be written. ${CONSTRAINED} To write, choose`), context)
  assert.ok(!folderContextText(store, 'S-x', rows).includes('PowerShell'))
  assert.ok(folderContextText(store, 'S-x', rows, { helper: true, constrained: true }).includes(`nothing can be written. ${CONSTRAINED} `))
  assert.ok(!folderContextText(store, 'S-x', rows, { constrained: true, readOnly: false }).includes('PowerShell'))
})

test('read-only (H2): a blocked write is told in any display language: the zh-CN Set-Content refusal gets the choice and counts, although the runtime saw no denial', async () => {
  // The Chinese words count where the output is UTF-8 (a program that writes it, a shell in a zh_CN.UTF-8 locale).
  assert.equal(namesDenial(SET_CONTENT_ZH), true)
  assert.equal(['access is denied', 'access to the path', 'permission denied', 'operation not permitted'].some(word => SET_CONTENT_ZH.toLowerCase().includes(word)), false, 'no English word')
  assert.equal(namesDenial('Set-Content : 对路径“C:\\w\\x”的访问\r\n被拒绝。'), true, 'a phrase the console wrapped')
  assert.equal(namesDenial('bash: line 1: x: 只读文件系统\n'), true)
  // A read-only Windows PowerShell's GBK, as the runtime reads it: no Chinese word survives, the ASCII marker does.
  assert.equal(new TextDecoder('gbk').decode(ZH_GBK_STDERR).includes('访问被拒绝'), true, 'the bytes say it in GBK')
  assert.ok(ZH_RUNTIME_STDERR.includes('\uFFFD') && !['拒绝访问', '访问被拒绝', '权限不够', '只读文件系统'].some(word => ZH_RUNTIME_STDERR.includes(word)), 'no Chinese word as the runtime reads it')
  assert.equal(namesDenial(ZH_RUNTIME_STDERR.replaceAll('UnauthorizedAccessException', 'X')), false, 'nothing else names it')
  assert.equal(namesDenial(ZH_RUNTIME_STDERR), true, 'UnauthorizedAccessException does')
  const ws = tmp()
  const h = host()
  const id: string = (await h.tool(h.addAgent('S-first', ws), { action: 'new', name: 'Expander', statement: '2x' })).value.binding.design
  const updated = (await h.tool(h.agents.get('S-first')!, { action: 'list' })).value.designs[0].updated_at as string
  const lead = h.addAgent('S-lead', ws)
  await h.step(lead)
  const zh = await h.run(lead, 'pwsh', { command: 'Set-Content -Path locked.txt -Value y' }, { stdout: '', stderr: ZH_RUNTIME_STDERR, exitCode: 1 })
  assert.equal(zh.result.value.sandbox.denied, false, 'the runtime knows its English words only')
  const refusal = ZH_RUNTIME_STDERR.slice(ZH_RUNTIME_STDERR.indexOf('Set-Content : '))
  assert.equal(zh.text, `[stderr]\n${refusal}[exit code: 1]\n${EXPECTED_BLOCKED([rowOf(id, 'Expander', '2x', updated)], DECIDE_AUTONOMOUS)}`)
  assert.deepEqual((await h.post({ action: 'status', rootSessionId: 'S-lead' })).body.choice, { refusals: 1, limit: CHOICE_REFUSALS_AUTONOMOUS })
  // The Kit's own refusal code counts too.
  await h.step(lead)
  const kit = await h.run(lead, 'bash', { command: 'os-optics-kit node mark n1 --message x' },
    { stdout: '', stderr: '{"error": {"code": "WRITE_DENIED", "message": "cannot write .os-optics/tree/x (只读文件系统)"}}\n', exitCode: 4 })
  assert.match(kit.text, /the write above was blocked\]/)
  assert.deepEqual((await h.post({ action: 'status', rootSessionId: 'S-lead' })).body.choice, { refusals: 2, limit: CHOICE_REFUSALS_AUTONOMOUS })
})

for (const [label, choose] of [
  ['the lead\'s own continue in the same step', async (h: ReturnType<typeof host>, lead: FakeAgent, id: string): Promise<unknown> => h.tool(lead, { action: 'continue', requirement: id })],
  ['the person\'s click in the workbench', async (h: ReturnType<typeof host>, lead: FakeAgent, id: string): Promise<unknown> => h.post({ action: 'continue', rootSessionId: lead.id, design: id })],
] as const) {
  test(`read-only (H3): a command that ran held and whose conversation chose before its result came (${label}) is told so, without the escalation hint`, async () => {
    const ws = tmp()
    const h = host()
    const id: string = (await h.tool(h.addAgent('S-first', ws), { action: 'new', name: 'Expander', statement: '2x' })).value.binding.design
    const lead = h.addAgent('S-lead', ws, undefined, 'running')
    await h.step(lead)
    const { exec, pre, mode } = await h.begin(lead, 'bash', WRITE)
    allowed(pre)
    assert.equal(mode, 'read-only', 'the command runs read-only')
    await choose(h, lead, id)
    assert.equal(h.modeOf(lead), 'workspace-write')
    assert.equal(h.store.holdOf('S-lead'), undefined, 'the hold is gone before the result comes')
    const { post, text } = await h.finish(exec, sandboxResult('bash', WRITE, mode, { writes: true }))
    assert.equal(post.kind, 'accept')
    assert.equal(text, `${BLOCKED_OUTPUT}\n${BOUND_LINE}`)
    assert.ok(!text.includes('escalation available'))
    assert.equal((await h.post({ action: 'status', rootSessionId: 'S-lead' })).body.choice, undefined, 'nothing counted, nothing pending')
    // One that passed the gate held but started after the choice ran in the restored mode: its result is its own.
    const late = await h.begin(lead, 'bash', WRITE)
    assert.equal(late.mode, 'workspace-write')
    const again = h.addAgent('S-again', ws, undefined, 'running')
    const early = await h.begin(again, 'bash', WRITE)
    assert.equal(early.mode, 'read-only')
    await choose(h, again, id)
    assert.equal((await h.finish(early.exec, sandboxResult('bash', WRITE, 'workspace-write', { writes: true }))).text, 'done\n')
  })
}

test('read-only (H4): at exit 0 only a denied path inside the workspace is a blocked write: Matplotlib\'s font-cache warning leaves a read untouched and counts nothing', async () => {
  const ws = tmp()
  const mpl = tmp()
  const lock = join(mpl, 'fontlist-v390.json.matplotlib-lock')
  // Python prints a path in an OSError with its backslashes doubled.
  const warning = `Could not save font_manager cache [Errno 13] Permission denied: '${lock.replace(/\\/g, '\\\\')}'\n`
  assert.deepEqual(deniedPaths(warning), [lock])
  // PowerShell's record names the path once (its detail lines are no guess), also when the console wrapped the quote.
  assert.deepEqual(deniedPaths(SET_CONTENT_ZH), ['D:\\files\\sample-tmp\\sample\\s\\000000000001\\workfolder\\project\\ro-check-harness\\zh\\locked.txt'])
  assert.deepEqual(deniedPaths("Set-Content : Access to the path 'C:\\very\\lo\r\nng\\p.txt' is denied.\r\n"), ['C:\\very\\long\\p.txt'])
  assert.deepEqual(deniedPaths('    + CategoryInfo          : NotSpecified: (:) [Set-Content], UnauthorizedAccessException\r\nAccess is denied.\r\n'), [])
  const temp = { exitCode: 0, stderr: SET_CONTENT_ZH.replace(/D:\\[^”]*locked\.txt/, join(mpl, 'x.txt')), sandbox: { mode: 'read-only', denied: false } }
  assert.equal(blockedWrite(temp, { workspace: ws }), false, 'a temp write that the command went past')
  const h = host()
  await h.tool(h.addAgent('S-first', ws), { action: 'new', name: 'Expander', statement: '2x' })
  const lead = h.addAgent('S-lead', ws)
  for (let i = 0; i <= CHOICE_REFUSALS_AUTONOMOUS; i++) {
    await h.step(lead)
    const read = await h.run(lead, 'bash', { command: 'python -c "import matplotlib.pyplot; print(\'mpl-ok\')"' }, { stdout: 'mpl-ok\n', stderr: warning })
    assert.equal(read.text, `mpl-ok\n[stderr]\n${warning}`)
    assert.deepEqual(read.post, { kind: 'accept' }, 'untouched')
  }
  assert.equal((await h.post({ action: 'status', rootSessionId: 'S-lead' })).body.choice, undefined)
  assert.equal(h.store.bindingFor('S-lead'), undefined, 'no requirement was started')
  // The same warning in PowerShell: the preamble goes, the warning stays, nothing more.
  assert.equal((await h.run(lead, 'pwsh', { command: 'python -c "import matplotlib"' }, { stdout: 'mpl-ok\r\n', stderr: `${PREAMBLE_EN}${warning}` })).text, `mpl-ok\r\n[stderr]\n${warning}`)
  // A write inside the workspace that the command went past does count: by a relative path, and by an absolute one.
  for (const stderr of ["PermissionError: [Errno 13] Permission denied: 'results/a.json'\n", `OSError: [Errno 30] Read-only file system: '${join(ws, 'x').replace(/\\/g, '\\\\')}'\n`]) {
    await h.step(lead)
    assert.match((await h.run(lead, 'bash', { command: 'python run.py; echo done' }, { stdout: 'done\n', stderr })).text, /the write above was blocked\]/, stderr)
  }
  assert.deepEqual((await h.post({ action: 'status', rootSessionId: 'S-lead' })).body.choice, { refusals: 2, limit: CHOICE_REFUSALS_AUTONOMOUS })
})

test('read-only (H5): a file tool\'s write outside the workspace (temp) is refused with its own text, counts for nothing and never starts a requirement; after choosing it is refused too', async () => {
  const ws = tmp()
  const scratch = tmp()
  const h = host()
  const id: string = (await h.tool(h.addAgent('S-first', ws), { action: 'new', name: 'Expander', statement: '2x' })).value.binding.design
  const lead = h.addAgent('S-lead', ws)
  const helper = h.addAgent('S-helper', ws, 'S-lead')
  for (let i = 0; i <= CHOICE_REFUSALS_AUTONOMOUS + 1; i++) {
    await h.step(lead)
    const file = join(scratch, `notes${i}.md`)
    const r = await h.run(lead, 'write', { file_path: file, content: 'x' }, { writes: true })
    allowed(r.pre)
    assert.deepEqual([r.post.kind, r.post.info], ['block', { name: DENIAL_INFO_NAME, code: 'DESIGN_SCOPE' }])
    assert.equal(r.text, `'${file}' is outside this conversation's workspace ${ws}; nothing was written. `
      + 'This conversation\'s file tools may not write outside its working folder, and that stays so after it has chosen a requirement, so '
      + 'choosing one would not make this call work. Write the file inside the working folder once this conversation has a requirement, or '
      + 'leave it out.')
  }
  assert.match((await h.run(helper, 'write', { file_path: join(scratch, 'h.md'), content: 'x' }, { writes: true })).text, /is outside this conversation's workspace/)
  assert.equal((await h.post({ action: 'status', rootSessionId: 'S-lead' })).body.choice, undefined, 'nothing counted')
  assert.equal(h.store.bindingFor('S-lead'), undefined, 'no requirement was started')
  assert.deepEqual(await h.step(lead), [], 'no notice either')
  // After choosing: refused before it runs, as the text said.
  await h.tool(lead, { action: 'continue', requirement: id })
  denied(await h.call(lead, 'write', { file_path: join(scratch, 'again.md'), content: 'x' }), 'DESIGN_SCOPE')
})

test('read-only (R1): PowerShell\'s refusal of a workspace write that went on (exit 0) is a blocked write also where the console wrapped its path, and in a zh-CN console\'s garbled text', async () => {
  const win = (stderr: string, workspace: string, exitCode = 0): boolean =>
    blockedWrite({ exitCode, stderr: { text: `${PREAMBLE_EN}${stderr}` }, sandbox: { mode: 'read-only', denied: false } }, { workspace, platform: 'win32' })
  const deep = `${CHECK_WS}\\designs\\a-rather-long-folder-name-for-a-requirement\\solution-with-a-long-name-too\\runs\\r0001\\result-with-a-long-file-name.json`
  const cases: readonly [string, string, string][] = [
    ['setThenEcho', `${CHECK_WS}\\probe2.txt`, CHECK_WS],
    ['setDeepThenEcho', deep, CHECK_WS],
    ['copyThenEcho', `${CHECK_WS}\\copy.json`, CHECK_WS],
    ['removeThenEcho', `${CHECK_WS}\\notes.json`, CHECK_WS],
    ['outFileThenEcho', 'D:\\files\\sample-tmp\\sample\\s\\000000000001\\workfolder\\project\\hfix6\\ws-a-longer-name-0123456789ab\\probe3.txt',
      'D:\\files\\sample-tmp\\sample\\s\\000000000001\\workfolder\\project\\hfix6\\ws-a-longer-name-0123456789ab'],
  ]
  for (const [name, path, workspace] of cases) {
    assert.deepEqual(deniedPaths(`${PREAMBLE_EN}${WRAPPED[name]!}`), [path], name)
    assert.equal(win(WRAPPED[name]!, workspace), true, name)
    assert.equal(win(WRAPPED[name]!, 'D:\\elsewhere'), false, `${name}: a path outside the workspace counts nothing at exit 0`)
  }
  // The zh-CN console's text as the runtime reads it: the quotes are U+FFFD, the absolute path in the message is ASCII.
  assert.deepEqual(deniedPaths(ZH_RUNTIME_STDERR), [`${ZH_WORKSPACE}\\locked.txt`])
  assert.equal(blockedWrite({ exitCode: 0, stderr: { text: ZH_RUNTIME_STDERR }, sandbox: { mode: 'read-only', denied: false } }, { workspace: ZH_WORKSPACE, platform: 'win32' }), true)
  assert.equal(blockedWrite({ exitCode: 0, stderr: { text: ZH_RUNTIME_STDERR }, sandbox: { mode: 'read-only', denied: false } }, { workspace: 'D:\\elsewhere', platform: 'win32' }), false)
  // A record that names no denial (a path that does not exist, the preamble's own) names no path; one-line forms stay.
  assert.deepEqual(deniedPaths(`${PREAMBLE_EN}Get-Item : Cannot find path \r\n'C:\\w\\nope.txt' because it does not exist.\r\nAt line:1 char:129\r\n`
    + '+ ... Get-Item nope.txt\r\n+     ~~~~~~~~~~~~~~~~~\r\n    + CategoryInfo          : ObjectNotFound: (C:\\w\\nope.txt:String) [Get-Item], ItemNotFoundExcep \r\n   tion\r\n'
    + '    + FullyQualifiedErrorId : PathNotFound,Microsoft.PowerShell.Commands.GetItemCommand\r\n \r\n'), [])
  assert.deepEqual(deniedPaths(setContentDenied('C:\\w\\a.txt')), ['C:\\w\\a.txt'])
  // In a held conversation, a wrapped refusal at exit 0 gets the choice and counts (the path inside its workspace).
  const ws = tmp()
  const h = host()
  const id: string = (await h.tool(h.addAgent('S-first', ws), { action: 'new', name: 'Expander', statement: '2x' })).value.binding.design
  const updated = (await h.tool(h.agents.get('S-first')!, { action: 'list' })).value.designs[0].updated_at as string
  const lead = h.addAgent('S-lead', ws)
  await h.step(lead)
  const wrapped = WRAPPED.setThenEcho!.replace(`${CHECK_WS}\\probe2.txt`, join(ws, 'probe2.txt'))
  const quiet = await h.run(lead, 'pwsh', { command: 'Set-Content -Path probe2.txt -Value hi; Write-Output after' }, { stdout: 'after\r\n', stderr: `${PREAMBLE_EN}${wrapped}` })
  assert.equal(quiet.text, `after\r\n[stderr]\n${wrapped}\n${EXPECTED_BLOCKED([rowOf(id, 'Expander', '2x', updated)], DECIDE_AUTONOMOUS)}`)
  assert.deepEqual((await h.post({ action: 'status', rootSessionId: 'S-lead' })).body.choice, { refusals: 1, limit: CHOICE_REFUSALS_AUTONOMOUS })
})

test('read-only (R3): the preamble\'s records go from every PowerShell result, whatever the hold: a call moved to the background at its timeout, and its job_output reads', async () => {
  const ws = tmp()
  const h = host()
  const id: string = (await h.tool(h.addAgent('S-first', ws), { action: 'new', name: 'Expander', statement: '2x' })).value.binding.design
  const careful = h.addAgent('S-careful', ws, undefined, 'idle', 'read-only')
  await h.tool(careful, { action: 'continue', requirement: id })
  const lead = h.addAgent('S-lead', ws)
  for (const agent of [careful, lead]) {
    // Promoted: the output so far (its stderr section), then the runtime's line (renderPwshPromoted); the value has no
    // sandbox field.
    const promoted = await h.begin(agent, 'pwsh', { command: 'os-optics-kit status' })
    const value = { kind: 'promoted', cwd: ws, jobId: 'job-1', timeoutMs: 120000, output: `rows: 3\r\n[stderr]\n${PREAMBLE_EN}` }
    const still = (await h.finish(promoted.exec, { isError: false, value, content: [{ type: 'text', text: `${value.output}[still running after 120000ms; moved to background job job-1]` }] })).text
    assert.equal(still, 'rows: 3\r\n[still running after 120000ms; moved to background job job-1]', agent.id)
    const quiet = await h.begin(agent, 'pwsh', { command: 'Start-Sleep 300' })
    const silent = { kind: 'promoted', cwd: ws, jobId: 'job-2', timeoutMs: 120000, output: `[stderr]\n${PREAMBLE_EN}` }
    assert.equal((await h.finish(quiet.exec, { isError: false, value: silent, content: [{ type: 'text', text: `${silent.output}[still running after 120000ms; moved to background job job-2]` }] })).text,
      '[still running after 120000ms; moved to background job job-2]')
    // job_output: the first read carries the records; a read left with nothing says so as the runtime does.
    const read = await h.begin(agent, 'job_output', { job_id: 'job-3' })
    const first = `[stderr]\n${PREAMBLE_EN}[status: completed, exit 0]`
    assert.equal((await h.finish(read.exec, { isError: false, value: { text: `[stderr]\n${PREAMBLE_EN}`, job: {} }, content: [{ type: 'text', text: first }] })).text,
      '(no new output)\n[status: completed, exit 0]')
    const more = await h.begin(agent, 'job_output', { job_id: 'job-4' })
    const text = `done\r\n[stderr]\n${PREAMBLE_ZH}${OWN_CLM_ERROR}[status: failed, exit 1]`
    assert.equal((await h.finish(more.exec, { isError: false, value: { text: '', job: {} }, content: [{ type: 'text', text }] })).text,
      `done\r\n[stderr]\n${OWN_CLM_ERROR}[status: failed, exit 1]`)
    // A bash job's output and an error result are never touched.
    const bash = await h.begin(agent, 'job_output', { job_id: 'job-5' })
    assert.equal((await h.finish(bash.exec, { isError: false, value: { text: 'x', job: {} }, content: [{ type: 'text', text: 'x\n[status: running]' }] })).text, 'x\n[status: running]')
  }
  assert.equal(h.store.bindingFor('S-lead'), undefined)
  assert.equal((await h.post({ action: 'status', rootSessionId: 'S-lead' })).body.choice, undefined, 'nothing counted')
})

test('read-only (R4): a file tool\'s write outside the workspace whose conversation chose while it ran is told the working folder it has now', async () => {
  const ws = tmp()
  const scratch = tmp()
  const h = host()
  const id: string = (await h.tool(h.addAgent('S-first', ws), { action: 'new', name: 'Expander', statement: '2x' })).value.binding.design
  const lead = h.addAgent('S-lead', ws, undefined, 'running')
  await h.step(lead)
  const file = join(scratch, 'notes.md')
  const { exec, pre, mode } = await h.begin(lead, 'write', { file_path: file, content: 'x' })
  allowed(pre)
  assert.equal(mode, 'read-only')
  await h.tool(lead, { action: 'continue', requirement: id })
  const dir = h.store.bindingFor('S-lead')!.dir!
  const { post, text } = await h.finish(exec, sandboxResult('write', { file_path: file, content: 'x' }, mode, { writes: true }))
  assert.deepEqual([post.kind, post.info], ['block', { name: DENIAL_INFO_NAME, code: 'DESIGN_SCOPE' }])
  assert.equal(text, `'${file}' is outside this conversation's workspace ${ws}; nothing was written. `
    + `This conversation's file tools may not write outside its working folder ${dir}: write the file inside it, or leave it out.`)
  assert.equal((await h.post({ action: 'status', rootSessionId: 'S-lead' })).body.choice, undefined, 'nothing counted')
})

/** `os-optics-kit mode set autonomous` under the real ACL runner, read-only, with an OS Optics host's settings file in
 *  its data folder (ro-check6-kit\out-mode-data-ro.json): exit 4 and this on stderr. */
const KIT_CHECK = 'D:/files/sample-tmp/sample/s/000000000001/workfolder/project/ro-check6-kit'
const KIT_MODE_SET_STDERR = `{"error": {"code": "WRITE_DENIED", "message": "cannot write ${KIT_CHECK}/data/oso/settings.json: the design mode is the person's setting and this process may not write it here; in OS Optics Agent the person changes it with Design mode in the workbench header (Autonomous or User-Directed). Tell the person; do not retry", "path": "${KIT_CHECK}/data/oso/settings.json", "control": "Design mode in the workbench header"}}`
/** A Kit figure command for a fresh user (no Matplotlib config folder yet), held read-only under the real ACL runner
 *  (ro-check6-kit\out-roH-unbound.json): Matplotlib's config folder is refused, then temp. */
const MPL_FRESH_HELD_STDERR = "mkdir -p failed for path D:\\files\\sample-tmp\\sample\\s\\000000000001\\workfolder\\project\\ro-check6-kit\\fresh\\home\\AppData\\Local\\matplotlib: [WinError 5] Access is denied: 'D:\\\\files\\\\sample-tmp\\\\sample\\\\s\\\\000000000001\\\\workfolder\\\\project\\\\ro-check6-kit\\\\fresh\\\\home'\r\n"
  + '{"error": {"code": "OSError", "message": "Matplotlib requires access to a writable cache directory, but there was an issue with the default path (D:\\\\files\\\\sample-tmp\\\\sample\\\\s\\\\000000000001\\\\workfolder\\\\project\\\\ro-check6-kit\\\\fresh\\\\home\\\\AppData\\\\Local\\\\matplotlib), and a temporary directory could not be created; set the MPLCONFIGDIR environment variable to a writable directory"}}'
const kitRefusing = (path: string): string => KIT_MODE_SET_STDERR.replaceAll(`${KIT_CHECK}/data/oso/settings.json`, path.replace(/\\/g, '/'))

test('read-only (T1): a failed command refused only outside the workspace and temp (the Kit\'s `mode set` and the person\'s settings file) keeps its own text and counts for nothing; inside the workspace or temp, or naming no path, it gets the choice', async () => {
  const held = (stderr: string, exitCode = 4, denied = false): unknown => ({ exitCode, stderr: { text: stderr, truncated: false }, sandbox: { mode: 'read-only', denied } })
  // As in the app: the workspace and the commands' temp are sibling folders, the settings file in the data folder.
  const app = { workspace: 'D:\\files\\sample-tmp\\sample\\s\\000000000001\\workfolder\\project\\ro-check6-kit\\wsW', platform: 'win32' as const,
    temp: 'C:\\Users\\a\\AppData\\Local\\OS Optics\\tmp' }
  assert.deepEqual(denials(KIT_MODE_SET_STDERR), [[`${KIT_CHECK}/data/oso/settings.json`]], 'the Kit refusal names its `path`, once')
  assert.equal(shellDenial(held(KIT_MODE_SET_STDERR), app), 'outside')
  assert.equal(blockedWrite(held(KIT_MODE_SET_STDERR), app), false)
  assert.equal(shellDenial(held(`${PREAMBLE_EN}${KIT_MODE_SET_STDERR}\r\n`), app), 'outside', 'in PowerShell, after the preamble\'s records')
  const python = "PermissionError: [Errno 13] Permission denied: 'C:\\\\Users\\\\a\\\\.os-optics\\\\settings.json'\n"
  assert.equal(shellDenial(held(`Traceback (most recent call last):\n  File "x.py", line 1, in <module>\n${python}`, 1, true), app), 'outside', 'any refusal that names the path')
  assert.equal(shellDenial(held('{"error": {"code": "PermissionError", "message": "[WinError 5] Access is denied: \'C:\\\\\\\\Users\\\\\\\\a\\\\\\\\mro\'"}}', 4), app), 'outside',
    'a Kit refusal without `path`: the path its message quotes')
  // A path in the commands' temp: choosing a requirement makes temp writable, so the choice stands; so it does where
  // the program says it could not make a temporary folder either (Matplotlib's fallback for a fresh user).
  assert.equal(shellDenial(held(KIT_MODE_SET_STDERR), { ...app, temp: 'D:\\files\\sample-tmp' }), 'blocked')
  assert.deepEqual(deniedPaths(MPL_FRESH_HELD_STDERR), ['D:\\files\\sample-tmp\\sample\\s\\000000000001\\workfolder\\project\\ro-check6-kit\\fresh\\home'])
  assert.equal(shellDenial(held(MPL_FRESH_HELD_STDERR), app), 'blocked')
  assert.equal(shellDenial(held(MPL_FRESH_HELD_STDERR.replace('and a temporary directory could not be created; ', '')), app), 'outside')
  // A refusal inside the workspace (absolute or relative), one that names no path, or one more denial without one.
  for (const stderr of [kitRefusing(`${app.workspace}\\.os-optics\\tree\\HEAD`),
    '{"error": {"code": "WRITE_DENIED", "message": "cannot write .os-optics/tree/x (Permission denied): this process may not write there", "path": ".os-optics/tree/x"}}',
    '{"error": {"code": "WRITE_DENIED", "message": "cannot write a file (Access is denied): this process may not write there", "path": "a file"}}',
    '{"error": {"code": "WRITE_DENIED", "message": "cannot write .os-optics/tree/x (只读文件系统)"}}', 'Access is denied.', `${python}Access is denied.\n`]) {
    assert.equal(shellDenial(held(stderr, 1), app), 'blocked', stderr)
  }
  // Without a place, and at exit 0, as before: a failure is blocked; an outside path the command went past is nothing.
  assert.equal(shellDenial(held(KIT_MODE_SET_STDERR)), 'blocked')
  assert.equal(shellDenial(held(KIT_MODE_SET_STDERR, 0), app), 'none')
  assert.equal(shellDenial(held(kitRefusing(`${app.workspace}\\x.json`), 0), app), 'blocked')

  // A held lead: `mode set` keeps the Kit's text (tell the person, do not retry), counts for nothing, starts nothing.
  const ws = tmp()
  const data = tmp()
  const temp = tmp()
  const h = host({ temp })
  const id: string = (await h.tool(h.addAgent('S-first', ws), { action: 'new', name: 'Expander', statement: '2x' })).value.binding.design
  const updated = (await h.tool(h.agents.get('S-first')!, { action: 'list' })).value.designs[0].updated_at as string
  const lead = h.addAgent('S-lead', ws)
  const settings = join(data, 'oso', 'settings.json')
  const refusal = kitRefusing(settings)
  for (let i = 0; i <= CHOICE_REFUSALS_AUTONOMOUS; i++) {
    await h.step(lead)
    for (const tool of ['bash', 'pwsh']) {
      const r = await h.run(lead, tool, { command: 'os-optics-kit mode set user-directed' }, { stdout: '', stderr: `${refusal}\n`, exitCode: 4 })
      assert.equal(r.text, `[stderr]\n${refusal}\n[exit code: 4]`, tool)
      assert.deepEqual(r.post, { kind: 'accept' }, 'untouched')
    }
  }
  // Python's refusal of the same file, which the runtime calls a denial: its escalation hint goes, the rest stays.
  await h.step(lead)
  const denial = `PermissionError: [Errno 13] Permission denied: '${settings.replace(/\\/g, '\\\\')}'\n`
  const py = await h.run(lead, 'bash', { command: 'python set_mode.py' }, { stdout: '', stderr: denial, exitCode: 1 })
  assert.equal(py.result.value.sandbox.denied, true)
  assert.equal(py.text, `[stderr]\n${denial}[sandbox: file access denied under read-only mode]\n[exit code: 1]`)
  assert.equal((await h.post({ action: 'status', rootSessionId: 'S-lead' })).body.choice, undefined, 'nothing counted')
  assert.equal(h.store.bindingFor('S-lead'), undefined, 'no requirement was started')
  // The Kit's refusal of a path in the workspace, or in the commands' temp: the choice, and it counts.
  for (const path of [join(ws, '.os-optics', 'tree', 'HEAD'), join(temp, 'x.json')]) {
    await h.step(lead)
    const stderr = kitRefusing(path)
    const r = await h.run(lead, 'bash', { command: 'os-optics-kit node mark n1 --message x' }, { stdout: '', stderr: `${stderr}\n`, exitCode: 4 })
    assert.equal(r.text, `[stderr]\n${stderr}\n[exit code: 4]\n${EXPECTED_BLOCKED([rowOf(id, 'Expander', '2x', updated)], DECIDE_AUTONOMOUS)}`, path)
  }
  assert.deepEqual((await h.post({ action: 'status', rootSessionId: 'S-lead' })).body.choice, { refusals: 2, limit: CHOICE_REFUSALS_AUTONOMOUS })
})

const ACL_RUNNER = join(import.meta.dirname, '..', '..', 'node_modules', '@deepseek-ai', 'dsh-sandbox-windows-acl', 'lib', 'runner.js')
test('read-only on Windows (H1), the real ACL runner: PowerShell runs in ConstrainedLanguage there, and a held result of `Get-ChildItem` reads clean', {
  skip: process.platform !== 'win32' ? 'Windows only' : !existsSync(ACL_RUNNER) ? 'no ACL runner installed' : false,
}, async (t) => {
  const { spawnSync } = await import('node:child_process')
  const ws = tmp()
  writeFileSync(join(ws, 'notes.json'), '{}')
  const preamble = '[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); $OutputEncoding = [System.Text.UTF8Encoding]::new($false); '
  const run = (pwsh: string, command: string): { exit: number | null; stdout: string; stderr: string } => {
    const done = spawnSync(process.execPath, [ACL_RUNNER, '--workspace', ws, '--temp', tmpdir(), '--mode', 'read-only', '--',
      pwsh, '-NoLogo', '-NoProfile', '-NonInteractive', '-Command', `${preamble}${command}`],
    { cwd: ws, encoding: 'utf8', timeout: 60000, env: { ...process.env, NO_COLOR: '1' } })
    return { exit: done.status, stdout: done.stdout ?? '', stderr: done.stderr ?? '' }
  }
  const five = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const seven = join(process.env.ProgramFiles ?? 'C:\\Program Files', 'PowerShell', '7', 'pwsh.exe')
  for (const pwsh of [five, ...existsSync(seven) ? [seven] : []]) {
    const mode = run(pwsh, '$ExecutionContext.SessionState.LanguageMode')
    if (mode.exit === 127 || mode.stderr.includes('windows-acl-run:')) { t.skip(`the ACL runner cannot run here: ${mode.stderr.slice(0, 200)}`); return }
    if (mode.stdout.trim() === 'FullLanguage') { t.skip('PowerShell can write its policy probe here: nothing to strip'); return }
    assert.equal(mode.stdout.trim(), 'ConstrainedLanguage')
    const ls = run(pwsh, 'Get-ChildItem -Name')
    t.diagnostic(JSON.stringify({ pwsh, stderr: ls.stderr }))
    assert.equal(ls.exit, 0)
    assert.match(ls.stderr, /CannotCreateTypeConstrainedLanguage|Cannot create type/, 'the runtime\'s preamble fails before the command')
    // As the pwsh tool renders it, then as the plugin gives it back.
    assert.equal(withoutPreambleText(`${ls.stdout}[stderr]\n${ls.stderr}`), ls.stdout)
    assert.equal(ls.stdout.trim(), 'notes.json')
  }
})

test('read-only (T1): a CJK workspace on a zh-CN console names its paths garbled (GBK read as UTF-8); those never decide `outside`, so a workspace write keeps the choice', () => {
  // Real runner results (read-only, code page 936), workspace `...\\张三 的空间`: the denial's path comes back as U+FFFD runs.
  const place = { workspace: "D:\\files\\sample-tmp\\sample\\s\\000000000001\\workfolder\\project\\ro-check7-harness\\张三 的空间", cwd: "D:\\files\\sample-tmp\\sample\\s\\000000000001\\workfolder\\project\\ro-check7-harness\\张三 的空间", platform: 'win32' as const, temp: "D:\\files\\sample-tmp\\sample\\s\\000000000001\\workfolder\\project\\ro-check7-harness\\fake-temp" }
  const held = (stderr: string, exitCode: number, denied: boolean): unknown => ({ exitCode, stderr: { text: stderr, truncated: false }, sandbox: { mode: 'read-only', denied } })
  assert.equal(shellDenial(held("Traceback (most recent call last):\r\n  File \"<string>\", line 1, in <module>\r\nPermissionError: [Errno 13] Permission denied: 'D:\\\\files\\\\sample-tmp\\\\sample\\\\s\\\\000000000001\\\\workfolder\\\\project\\\\ro-check7-harness\\\\���� �Ŀռ�\\\\a.txt'\r", 1, true), place), 'blocked', "pySetWsAbs: a workspace write")
  assert.equal(shellDenial(held("Set-Content : Access to the path 'D:\\files\\sample-tmp\\sample\\s\\000000000001\\workfolder\\project\\ro-check7-harness\\���� \r\n�Ŀռ�\\a.txt' is denied.\r\nAt line:1 char:129\r\n+ ... em.Text.UTF8Encoding]::new($false); Set-Content -Path a.txt -Value hi\r\n+                                         ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~\r\n    + CategoryInfo          : PermissionDenied: (D:\\files\\sample...ss\\���� �Ŀռ�\\a.txt:String) [Set-Content], \r\nUnauthorized    AccessException\r\n    + FullyQualifiedErrorId : GetContentWriterUnauthorizedAccessError,Microsoft.PowerShell.Commands.SetContentCommand\r\n \r", 1, true), place), 'blocked', "psSetWsRel: a workspace write")
  assert.equal(shellDenial(held("Set-Content : Access to the path 'D:\\files\\sample-tmp\\sample\\s\\000000000001\\workfolder\\project\\ro-check7-harness\\���� \r\n�Ŀռ�\\designs\\beam-expander-b00000\\s1\\design.json' is denied.\r\nAt line:1 char:129\r\n+ ... ew($false); Set-Content -Path 'D:\\files\\sample-tmp\\sample\\s\\000000000 ...\r\n+                 ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~\r\n    + CategoryInfo          : PermissionDenied: (D:\\files\\sample...\\s1\\design.json:String) [Set-Content], Unauthorized \r\n   AccessException\r\n    + FullyQualifiedErrorId : GetContentWriterUnauthorizedAccessError,Microsoft.PowerShell.Commands.SetContentCommand\r\n \r", 1, true), place), 'blocked', "psSetWsAbs: a workspace write")
  assert.equal(shellDenial(held("Set-Content : Access to the path \r\n'D:\\files\\sample-tmp\\sample\\s\\000000000001\\workfolder\\project\\ro-check7-harness\\outside-data\\d.txt' is denied.\r\nAt line:1 char:129\r\n+ ... ew($false); Set-Content -Path 'D:\\files\\sample-tmp\\sample\\s\\000000000 ...\r\n+                 ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~\r\n    + CategoryInfo          : PermissionDenied: (D:\\files\\sample...side-data\\d.txt:String) [Set-Content], Unauthorized \r\n   AccessException\r\n    + FullyQualifiedErrorId : GetContentWriterUnauthorizedAccessError,Microsoft.PowerShell.Commands.SetContentCommand\r\n \r", 1, true), place), 'outside', 'psSetOutside: an intact path outside stays outside')
  assert.ok(denials("Set-Content : Access to the path 'D:\\files\\sample-tmp\\sample\\s\\000000000001\\workfolder\\project\\ro-check7-harness\\���� \r\n�Ŀռ�\\designs\\beam-expander-b00000\\s1\\design.json' is denied.\r\nAt line:1 char:129\r\n+ ... ew($false); Set-Content -Path 'D:\\files\\sample-tmp\\sample\\s\\000000000 ...\r\n+                 ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~\r\n    + CategoryInfo          : PermissionDenied: (D:\\files\\sample...\\s1\\design.json:String) [Set-Content], Unauthorized \r\n   AccessException\r\n    + FullyQualifiedErrorId : GetContentWriterUnauthorizedAccessError,Microsoft.PowerShell.Commands.SetContentCommand\r\n \r").flat().some(path => path.includes('\uFFFD')), 'the untrusted view keeps the garbled path (exit 0 uses it)')
  assert.deepEqual(denials("Set-Content : Access to the path 'D:\\files\\sample-tmp\\sample\\s\\000000000001\\workfolder\\project\\ro-check7-harness\\���� \r\n�Ŀռ�\\designs\\beam-expander-b00000\\s1\\design.json' is denied.\r\nAt line:1 char:129\r\n+ ... ew($false); Set-Content -Path 'D:\\files\\sample-tmp\\sample\\s\\000000000 ...\r\n+                 ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~\r\n    + CategoryInfo          : PermissionDenied: (D:\\files\\sample...\\s1\\design.json:String) [Set-Content], Unauthorized \r\n   AccessException\r\n    + FullyQualifiedErrorId : GetContentWriterUnauthorizedAccessError,Microsoft.PowerShell.Commands.SetContentCommand\r\n \r", { trusted: true }).flat(), [], 'the trusted view names no path')
})

/** A pathless refusal of Windows PowerShell 5.1 (`Move-Item`, `Rename-Item`), with the record's shortened target. */
const moveDenied = (target: string, cmdlet = 'Move-Item', message = 'Access to the path is denied.'): string => `${cmdlet} : ${message}\r\nAt line:1 char:129\r\n`
  + `+ ... Text.UTF8Encoding]::new($false); ${cmdlet} a b; 'after'\r\n+                                     ~~~~~~~~~~~~~\r\n`
  + `    + CategoryInfo          : PermissionDenied: (${target}:FileInfo) [${cmdlet}], Unauthorized \r\n   AccessException\r\n`
  + '    + FullyQualifiedErrorId : MoveFileInfoItemUnauthorizedAccessError,Microsoft.PowerShell.Commands.MoveItemCommand\r\n \r\n'
const shortened = (path: string): string => (path.length <= 40 ? path : `${path.slice(0, 15)}...${path.slice(-15)}`)
const heldResult = (stderr: string, exitCode: number): unknown => ({ exitCode, stderr: { text: `${PREAMBLE_EN}${stderr}`, truncated: false }, sandbox: { mode: 'read-only', denied: false } })

test('read-only (#52): a refusal without a path that the command went past counts by the target PowerShell shows, only when that is a file in the workspace', () => {
  const at = (target: string, command: string, workspace = CHECK_WS): string =>
    shellDenial(heldResult(moveDenied(target), 0), { workspace, platform: 'win32', command })
  const inside = shortened(`${CHECK_WS}\\notes.json`)
  const outside = CHECK_WS.replace(/ws$/, 'xs')
  assert.equal(at(inside, "Move-Item notes.json moved.json; 'after'"), 'blocked')
  assert.equal(at(inside, `Move-Item -Path '${CHECK_WS}\\notes.json' -Destination moved.json; 'after'`), 'blocked')
  assert.equal(at('C:\\ws\\notes.json', '& $script', 'C:\\ws'), 'blocked', 'a short path is shown whole')
  assert.equal(at('C:\\other\\notes.json', 'Move-Item notes.json x', 'C:\\ws'), 'none')
  // Nothing in the command that is shown so, a folder beside the workspace, or both readings: not counted.
  assert.equal(at(inside, "& $script; 'after'"), 'none')
  assert.equal(at(shortened(`${outside}\\notes.json`), `Move-Item '${outside}\\notes.json' x; 'after'`), 'none')
  const long = 'a-long-result-name.json'
  assert.equal(shortened(`${CHECK_WS}\\${long}`), shortened(`${outside}\\${long}`))
  assert.equal(at(shortened(`${outside}\\${long}`), `Move-Item '${outside}\\${long}' '${long}'; 'after'`), 'none')
  assert.equal(at(shortened(`${outside}\\${long}`), `cd ..\\xs; Move-Item ${long} x; 'after'`), 'none', 'the command moved to another folder')
  assert.equal(at(shortened(`${CHECK_WS}\\${long}`), `Move-Item ${long} x; 'after'`), 'blocked')
  // Without the command (or for a failed one) as before.
  assert.equal(shellDenial(heldResult(moveDenied(inside), 0), { workspace: CHECK_WS, platform: 'win32' }), 'none')
  assert.equal(shellDenial(heldResult(moveDenied(shortened(`${outside}\\x.json`)), 1), { workspace: CHECK_WS, platform: 'win32' }), 'blocked')
  // `Cannot remove item <path>: ...` names the path without quotes.
  const remove = (path: string): string => moveDenied(shortened(path), 'Remove-Item', `Cannot remove item \r\n${path}: Access to the path is denied.`)
  assert.equal(shellDenial(heldResult(remove(`${CHECK_WS}\\notes.json`), 0), { workspace: CHECK_WS, platform: 'win32' }), 'blocked')
  assert.equal(shellDenial(heldResult(remove(`${outside}\\notes.json`), 0), { workspace: CHECK_WS, platform: 'win32' }), 'none')
  // With `-Recurse` the quotes hold the last name only.
  const recurse = (path: string): string => moveDenied('x', 'Remove-Item', `Cannot remove item ${path}: Access to the path 'notes.json' is denied.`)
  assert.equal(shellDenial(heldResult(recurse(`${CHECK_WS}\\notes.json`), 0), { workspace: CHECK_WS, platform: 'win32' }), 'blocked')
  assert.equal(shellDenial(heldResult(recurse(`${outside}\\notes.json`), 0), { workspace: CHECK_WS, platform: 'win32' }), 'none')
})

test('read-only (#51): a .NET call\'s refusal, which the full language allows, counts by the path in its message, not by the method\'s name', () => {
  const place = { workspace: 'D:\\work\\ws', platform: 'win32' as const, temp: 'C:\\Users\\a\\tmp' }
  const record = (message: string): string => `${message}\r\nAt line:1 char:129\r\n+ ... Encoding]::new($false); [IO.File]::WriteAllText('x', 'y'); 'after'\r\n`
    + '+                             ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~\r\n    + CategoryInfo          : NotSpecified: (:) [], MethodInvocationException\r\n'
    + '    + FullyQualifiedErrorId : UnauthorizedAccessException\r\n \r\n'
  for (const text of [
    (path: string) => record(`Exception calling "WriteAllText" with "2" argument(s): "Access to the path \r\n'${path}' is denied."`),
    (path: string) => record(`使用“2”个参数调用“WriteAllText”时发生异常:“对路径“${path}”的访问被拒绝。”`),
    (path: string) => `MethodInvocationException: Exception calling "WriteAllText" with "2" argument(s): "Access to the path '${path}' is denied."\r\n`,
  ]) {
    assert.equal(shellDenial(heldResult(text('D:\\work\\ws\\x.json'), 0), place), 'blocked')
    assert.equal(shellDenial(heldResult(text('D:\\data\\x.json'), 0), place), 'none')
    assert.equal(shellDenial(heldResult(text('D:\\data\\x.json'), 1), place), 'outside')
  }
})

test('read-only (#52): a workspace whose Chinese name a zh-CN console garbles is recognised by the same garbling, unless the command names a folder that garbles alike', () => {
  const parent = 'D:\\files\\project'
  const workspace = `${parent}\\张三 的空间`
  // The real runner's text for this folder name (the recordings above).
  assert.equal(gbkReadAsUtf8('张三 的空间\\a.txt'), '\uFFFD\uFFFD\uFFFD\uFFFD \uFFFD\u013F\u057C\uFFFD\\a.txt')
  assert.equal(gbkReadAsUtf8('🙂'), undefined)
  const at = (path: string, command: string | undefined, place = workspace): string =>
    shellDenial(heldResult(setContentDenied(gbkReadAsUtf8(path)!), 0), { workspace: place, platform: 'win32', command })
  assert.equal(at(`${workspace}\\a.txt`, "Set-Content a.txt hi; 'after'"), 'blocked')
  assert.equal(at(`${workspace}\\a.txt`, `Set-Content '${workspace}\\a.txt' hi; 'after'`), 'blocked')
  assert.equal(at(`${workspace}\\结果\\a.txt`, "Set-Content 结果\\a.txt '中文 内容'; 'after'"), 'blocked')
  assert.equal(at(`${parent}\\other\\a.txt`, 'Set-Content ..\\other\\a.txt hi'), 'none')
  // 李四 garbles like 张三: only the command tells them apart.
  const twin = `${parent}\\李四 的空间`
  assert.equal(gbkReadAsUtf8(twin), gbkReadAsUtf8(workspace))
  assert.equal(at(`${twin}\\a.txt`, `Set-Content '${twin}\\a.txt' hi; 'after'`), 'none')
  assert.equal(at(`${twin}\\a.txt`, 'Set-Content "..\\李四 的空间\\a.txt" hi; 1'), 'none')
  assert.equal(at(`${workspace}\\a.txt`, undefined), 'none', 'the command is not known')
  // A path cut at the workspace's own name may be a folder beside it.
  const cut = (path: string): string => moveDenied('x', 'Set-Content', `\uFFFD\uFFFD\uFFFD\uFFFD·\uFFFD\uFFFD${path}\uFFFD\uFFFD\uFFFD UnauthorizedAccessException`)
  assert.equal(shellDenial(heldResult(cut('D:\\ws'), 0), { workspace: 'D:\\ws', platform: 'win32' }), 'none')
  assert.equal(shellDenial(heldResult(cut('D:\\ws\\'), 0), { workspace: 'D:\\ws', platform: 'win32' }), 'blocked')
  // The zh-CN record's shortened target.
  assert.equal(shellDenial(heldResult(moveDenied(gbkReadAsUtf8(shortened(`${workspace}\\notes.json`))!), 0),
    { workspace, platform: 'win32', command: "Move-Item notes.json b; 'after'" }), 'blocked')
})

test('read-only (#52): a Kit refusal that PowerShell wrapped in a record (`2>&1`) is read as the Kit\'s line', () => {
  const place = { workspace: 'D:\\work\\ws', platform: 'win32' as const, temp: 'C:\\Users\\a\\tmp' }
  const wrap = (line: string, width: number): string => `${line.match(new RegExp(`.{1,${width}}`, 'g'))!.join('\r\n')}\r\nAt line:1 char:129\r\n`
    + '+ ... Encoding]::new($false); os-optics-kit mode set autonomous 2>&1\r\n+                             ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~\r\n'
    + '    + CategoryInfo          : NotSpecified: ({"error": {"cod...rkbench header"}}:String) [], RemoteException\r\n    + FullyQualifiedErrorId : NativeCommandError\r\n \r\n'
  for (const width of [118, 40]) {
    assert.deepEqual(denials(wrap(`os-optics-kit : ${KIT_MODE_SET_STDERR}`, width)), [[`${KIT_CHECK}/data/oso/settings.json`]], `${width}`)
    assert.equal(shellDenial(heldResult(wrap(`os-optics-kit.cmd : ${KIT_MODE_SET_STDERR}`, width), 4), place), 'outside')
    assert.equal(shellDenial(heldResult(wrap(`os-optics-kit : ${kitRefusing('D:\\work\\ws\\.os-optics\\x')}`, width), 4), place), 'blocked')
  }
})

test('read-only (#52): Node\'s `code: \'EPERM\'` detail is no denial of its own below an error that names the path', () => {
  const place = { workspace: 'D:\\work\\ws', platform: 'win32' as const, temp: 'C:\\Users\\a\\tmp' }
  const node = (path: string): string => 'node:fs:561\n  return binding.open(\n                 ^\n\n'
    + `Error: EPERM: operation not permitted, open '${path}'\n    at Object.openSync (node:fs:561:18)\n    at [eval]:1:4 {\n  errno: -4048,\n  code: 'EPERM',\n  syscall: 'open',\n  path: '${path.replaceAll('\\', '\\\\')}'\n}\n\nNode.js v24.23.0\n`
  assert.deepEqual(denials(node('D:\\data\\x.json')), [['D:\\data\\x.json']])
  assert.equal(shellDenial(heldResult(node('D:\\data\\x.json'), 1), place), 'outside')
  assert.equal(shellDenial(heldResult(node('D:\\work\\ws\\x.json'), 1), place), 'blocked')
  assert.equal(shellDenial(heldResult(`${node('D:\\data\\x.json')}{\n  code: 'EPERM',\n}\n`, 1), place), 'blocked', 'a code without its error')
})

test('read-only (#52): a path that may be the workspace or temp under a Windows short name is never `outside`', () => {
  const at = (path: string, temp: string, workspace = 'D:\\My Projects\\ws'): string =>
    shellDenial(heldResult(`PermissionError: [Errno 13] Permission denied: '${path.replaceAll('\\', '\\\\')}'\n`, 1), { workspace, platform: 'win32', temp })
  assert.equal(at('C:\\Users\\Administrator\\AppData\\Local\\Temp\\x', 'C:\\Users\\ADMINI~1\\AppData\\Local\\Temp'), 'blocked')
  assert.equal(at('C:\\Users\\ADMINI~1\\AppData\\Local\\Temp\\x', 'C:\\Users\\Administrator\\AppData\\Local\\Temp'), 'blocked')
  assert.equal(at('D:\\MYPROJ~1\\ws\\x', 'C:\\tmp'), 'blocked')
  assert.equal(at('C:\\Users\\Administrator\\.os-optics\\settings.json', 'C:\\Users\\ADMINI~1\\AppData\\Local\\Temp'), 'outside')
  assert.equal(at('C:\\Users\\Bob\\AppData\\Local\\Temp\\x', 'C:\\Users\\ADMINI~1\\AppData\\Local\\Temp'), 'outside')
})

test('read-only (#51): a background PowerShell\'s completion notice comes without the preamble\'s records, under its own id', async () => {
  const h = host()
  const lead = h.addAgent('S-lead', tmp())
  const notice = (text: string, kind = 'tool-jobs'): any => ({ id: 'm-1', role: 'user', source: { kind, form: 'notice', summary: 's' }, content: [{ type: 'text', text }] })
  const head = 'background job job-1 (pwsh: os-optics-kit status) finished [status: completed, exit 0]'
  const read = async (message: unknown): Promise<any> => (await h.step(lead, [message]))[0]
  // The runtime drops the output's last newline.
  const preamble = PREAMBLE_EN.replace(/\n$/, '')
  assert.deepEqual(await read(notice(`${head}. Output:\nrows: 3\r\n[stderr]\n${preamble}`)), notice(`${head}. Output:\nrows: 3\r\n`))
  assert.deepEqual(await read(notice(`${head}. Output:\n[stderr]\n${preamble}`)), notice(`${head}. No new output.`))
  assert.deepEqual(await read(notice(`${head}. Output:\n[stderr]\n${PREAMBLE_ZH}${OWN_CLM_ERROR}`)), notice(`${head}. Output:\n[stderr]\n${OWN_CLM_ERROR}`))
  for (const same of [notice(`${head}. Output:\nrows: 3`), notice(`${head}. Output:\n${preamble}`, 'user')]) assert.equal(await read(same), same, 'untouched')
})

test('read-only on Windows (#52), the real ACL runner: what each refused command is', {
  skip: process.platform !== 'win32' ? 'Windows only' : !existsSync(ACL_RUNNER) ? 'no ACL runner installed' : false,
}, async (t) => {
  const { spawnSync } = await import('node:child_process')
  const root = tmp()
  const [ascii, chinese, twin, other] = ['a workspace', '张三 的空间', '李四 的空间', 'elsewhere'].map(name => join(root, name)) as [string, string, string, string]
  const settings = join(other, 'settings.json')
  for (const folder of [ascii, chinese, twin, other]) {
    mkdirSync(folder)
    writeFileSync(join(folder, 'notes.json'), '{}')
    mkdirSync(join(folder, 'sub'))
    mkdirSync(join(folder, 'full'))
    writeFileSync(join(folder, 'full', 'a.txt'), 'x')
    writeFileSync(join(folder, 'kit.cjs'), `process.stderr.write(${JSON.stringify(`${kitRefusing(settings)}\n`)}); process.exitCode = 4`)
  }
  const pwsh = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const preamble = '[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); $OutputEncoding = [System.Text.UTF8Encoding]::new($false); '
  const cases: readonly [string, string, number, string][] = [
    [ascii, "Move-Item notes.json moved.json; 'after'", 0, 'blocked'],
    [ascii, "Rename-Item notes.json moved.json; 'after'", 0, 'blocked'],
    [ascii, "Move-Item sub sub2; 'after'", 0, 'blocked'],
    [ascii, "Remove-Item sub; 'after'", 0, 'blocked'],
    [ascii, `Move-Item '${join(other, 'notes.json')}' '${join(other, 'moved.json')}'; 'after'`, 0, 'none'],
    [ascii, "Remove-Item full -Recurse; 'after'", 0, 'blocked'],
    [ascii, `Remove-Item '${join(other, 'full')}' -Recurse; 'after'`, 0, 'none'],
    [ascii, 'node kit.cjs 2>&1; exit $LASTEXITCODE', 4, 'outside'],
    [ascii, `node -e "require('fs').writeFileSync('${settings.replaceAll('\\', '/')}', 'x')"; exit $LASTEXITCODE`, 1, 'outside'],
    [ascii, `node -e "require('fs').writeFileSync('x.json', 'x')"; exit $LASTEXITCODE`, 1, 'blocked'],
    [chinese, "Set-Content -Path a.txt -Value hi; 'after'", 0, 'blocked'],
    [chinese, "Move-Item notes.json moved.json; 'after'", 0, 'blocked'],
    [chinese, `Set-Content -Path '${join(twin, 'a.txt')}' -Value hi; 'after'`, 0, 'none'],
  ]
  // A Chinese console: code page 936 for this process's console, which the runner's child shares.
  const chcp = (page: number): string => spawnSync('cmd.exe', ['/d', '/c', `chcp ${page}`], { encoding: 'latin1' }).stdout ?? ''
  const page = /\d+/.exec(spawnSync('cmd.exe', ['/d', '/c', 'chcp'], { encoding: 'latin1' }).stdout ?? '')?.[0]
  t.diagnostic(`code page ${page}; ${chcp(936).trim()}`)
  try {
    for (const [workspace, command, exit, expected] of cases) {
      const done = spawnSync(process.execPath, [ACL_RUNNER, '--workspace', workspace, '--temp', tmpdir(), '--mode', 'read-only', '--',
        pwsh, '-NoLogo', '-NoProfile', '-NonInteractive', '-Command', `${preamble}${command}`], { cwd: workspace, encoding: 'utf8', timeout: 60000 })
      const stderr = withoutPreambleErrors(done.stderr ?? '')
      t.diagnostic(JSON.stringify({ command, status: done.status, stderr }))
      const denial = shellDenial({ exitCode: done.status, stderr, sandbox: { mode: 'read-only', denied: false } },
        { workspace, platform: 'win32', temp: 'C:\\no such temp', command })
      assert.deepEqual([done.status, denial], [exit, expected], `${command}\n${stderr}`)
    }
  } finally {
    if (page !== undefined) chcp(Number(page))
  }
})
