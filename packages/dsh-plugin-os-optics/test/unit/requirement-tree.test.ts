/**
 * The requirement tree on the Host (`design-binding.ts`), by plan item, on synthetic temporary workspaces and fake
 * runtime services:
 *
 * - P1.3 / P2.3: the registration's `name`, `requirement` and `revisions`, with `title` and `spec` kept in step; `new`
 *   takes a name and a statement; a record the Kit wrote outside the app lists and binds.
 * - P1.2 / D7: the tool `requirement` with its alias `design`; what the model reads uses Requirement, Solution, Node.
 * - P2.1: the choice before the first write (refused once, the exact text, the same step refused again, then the escape).
 * - P2.2: the session context lists the workspace's requirements and says to bind first.
 * - P2.4: a switch of requirement or solution is one notice of the lead's next step.
 * - P3.2 / P3.6: `solution` through the Kit (and the Host's fallback without the command), solution folders, the earlier
 *   `main` and `variants/<name>` folders, `DSH_OSO_DESIGN_VARIANT` on every new binding.
 * - P6.2: History stays read-only and is adopted as a requirement.
 */
import { afterEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  ALIAS_PARAMETERS, BINDINGS_FILE, CHOICE_ROWS, DENIAL_INFO_NAME, DesignBindings, SWITCH_KIND, TOOL_ACTIONS, TOOL_DESCRIPTION,
  TOOL_PARAMETERS, choiceMessage, defaultSolution, designDir, folderContextText, installDesignBinding, kitSolutionAnswer,
  listDesigns, listSolutions, nameOf, readDesign, renameDesign, statementOf, statementText, switchKind, toolDocument,
  type DesignSeeder, type KitHostRunner,
} from '../../src/design-binding.ts'
import {
  BINDING_ENV, DESIGN_BINDING_ACTIONS, parseDesignBindingRequest, solutionOf, type DesignBinding, type DesignSummary,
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
interface FakeAgent { id: string; status: string; session: { header: HeaderLike & { cwd?: string } } }
interface KitCall { args: readonly string[]; workspace: string; env: NodeJS.ProcessEnv }

let clock = 0
function host(options: { data?: string; mode?: DesignMode; firstMessage?: string; seed?: DesignSeeder
  kit?: (call: KitCall) => { exit: number | string | null; stdout: string; stderr?: string } } = {}) {
  let preExecute: Listener | undefined
  let preStep: ((payload: any, next: () => Promise<any>) => Promise<any>) | undefined
  let context: any
  let route: any
  const tools = new Map<string, any>()
  const agents = new Map<string, FakeAgent>()
  const store = new DesignBindings()
  const warnings: string[] = []
  const kitCalls: KitCall[] = []
  const ctx = {
    logger: { warn: (m: string) => warnings.push(m), info: () => {} },
    get: (name: string): unknown => {
      if (name === 'agents') return { get: (id: string) => agents.get(id), list: () => [...agents.values()] }
      if (name === 'sessions') return { get: (id: string) => (agents.has(id) ? { header: agents.get(id)!.session.header } : undefined) }
      if (name === 'workingDirectory') return { get: (session: { header: { cwd?: string } }) => session.header.cwd, set: async (_a: unknown, path: string) => path }
      if (name === 'sessionQuery') {
        return { observeSession: async () => ({
          events: [{ type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: options.firstMessage ?? 'Design a 2x beam expander for 780 nm,\n3 mm input beam, shortest length' }] } }],
          [Symbol.dispose]() {},
        }) }
      }
      return undefined
    },
    on: (event: string, listener: any) => {
      if (event === 'tools/pre-execute') preExecute = listener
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
    store, mode: async () => options.mode ?? 'autonomous', seed: options.seed ?? fakeSeeder(),
    now: () => new Date(Date.UTC(2026, 11, 18, 9, 0, 0, clock++)),
    newId: () => `d-${(0xb00000 + ids++).toString(16).padStart(12, '0')}`,
    ...(kit === undefined ? {} : { kit }),
  })
  const addAgent = (id: string, cwd: string, parent?: string, status = 'idle'): FakeAgent => {
    const agent: FakeAgent = { id, status, session: { header: { id, cwd, ...(parent === undefined ? {} : { origin: 'subagent', parentSession: parent }) } } }
    agents.set(id, agent)
    return agent
  }
  const call = async (agent: FakeAgent, name: string, args: unknown, decision: any = { kind: 'allow' }): Promise<any> =>
    preExecute!({ name, arguments: Object.freeze(args), agent }, async () => decision)
  /** The tool as the model calls it: the result value and the text the model reads. */
  const tool = async (agent: FakeAgent, args: Record<string, string>, name = 'requirement'): Promise<{ value: any; read: any }> => {
    const def = tools.get(name)
    const value = await def.execute(args, { agent })
    return { value, read: JSON.parse(def.output.render(args, value)[0].text) }
  }
  /** One `agent/pre-step` of an agent: the messages its step is entered with. */
  const step = async (agent: FakeAgent): Promise<any[]> => (await preStep!({ agent }, async () => ({ kind: 'enter', messages: [] }))).messages
  const post = async (body: unknown): Promise<{ status: number; body: any }> => {
    const response: Response = await route.fetch(new Request('http://x/', { method: 'POST', body: JSON.stringify(body) }))
    return { status: response.status, body: await response.json() }
  }
  return { store, agents, tools, addAgent, call, tool, step, post, warnings, kitCalls, contextText: (agent?: FakeAgent): string => context.text({ agent }) }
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
  const old = (await h.tool(other, { action: 'new', title: 'Old spelling', spec: 'f = 35 mm' }, 'design')).value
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

test('D7: the tool is `requirement`, with `design` as a working alias; actions solution (alias variant) and rename', async () => {
  const ws = tmp()
  const h = host()
  assert.deepEqual([...h.tools.keys()].sort(), ['design', 'requirement'])
  const def = h.tools.get('requirement')
  assert.equal(def.description, TOOL_DESCRIPTION)
  assert.deepEqual(def.parameters, TOOL_PARAMETERS)
  assert.deepEqual(TOOL_PARAMETERS.properties.action.enum, ['current', 'list', 'new', 'continue', 'solution', 'derive', 'show', 'rename'])
  assert.deepEqual([...TOOL_ACTIONS], [...TOOL_PARAMETERS.properties.action.enum])
  assert.deepEqual(Object.keys(TOOL_PARAMETERS.properties), ['action', 'requirement', 'query', 'name', 'statement', 'solution', 'from', 'source'])
  assert.deepEqual(TOOL_PARAMETERS.required, ['action'])
  const alias = h.tools.get('design')
  assert.deepEqual(alias.parameters, ALIAS_PARAMETERS)
  assert.ok(ALIAS_PARAMETERS.properties.action.enum.includes('variant'))
  assert.match(alias.description, /Earlier name of the `requirement` tool/)
  // The route takes the new actions and field names too.
  for (const action of ['solution', 'rename', 'variant']) assert.ok(DESIGN_BINDING_ACTIONS.includes(action as never))
  assert.deepEqual(parseDesignBindingRequest({ action: 'solution', rootSessionId: 'S', solution: 'b2', from: 'current', locale: 'zh-CN' }),
    { action: 'solution', rootSessionId: 'S', solution: 'b2', from: 'current', locale: 'zh-CN' })
  // Both names run the same actions on the same store.
  const lead = h.addAgent('S-lead', ws)
  const made = await h.tool(lead, { action: 'new', name: 'Relay', statement: '1:1 relay' }, 'design')
  assert.equal(made.value.ok, true)
  assert.equal((await h.tool(lead, { action: 'current' }, 'requirement')).value.binding.design, made.value.binding.design)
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
    (await h.tool(lead, { action: 'variant', name: 'c' }, 'design')).read, (await h.tool(h.addAgent('S-new', tmp()), { action: 'current' })).read,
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

const EXPECTED_CHOICE = (rows: string[], tail: string): string => [
  `This conversation has not chosen a requirement yet, and this workspace already has ${rows.length === 1 ? 'one' : rows.length}. Nothing ran and no file was changed. Choose before writing:`,
  ...rows,
  'To continue one of them, call `requirement` {"action":"continue","requirement":"<id from the list>"}',
  'To start a new requirement, call `requirement` {"action":"new","name":"<short name, at most 60 characters>","statement":"<what is to be designed, in the user\'s words, with its numbers and units>"}',
  tail,
  'This choice is asked once. If this conversation writes again without choosing, the runtime starts a new requirement for it, named from the user\'s first message; the existing requirements stay untouched.',
].join('\n')

test('P2.1: in a workspace with a requirement the first write of an unbound conversation is refused once, with the list and the two exact answers', async () => {
  const ws = tmp()
  const data = tmp()
  const h = host({ data })
  const first = h.addAgent('S-first', ws)
  const made = (await h.tool(first, { action: 'new', name: '780 nm 2x beam expander', statement: 'Galilean, 3 mm input,\nshortest length' })).value
  const id: string = made.binding.design
  const second = h.addAgent('S-second', ws)
  // Answer-only work and lookups are never refused.
  for (const [name, args] of [['bash', { command: 'ls' }], ['bash', { command: 'os-optics-kit node log' }], ['read', { file_path: join(ws, 'p.json') }]] as const) {
    allowed(await h.call(second, name, args))
  }
  // Another listener's denial stands, and does not use up the one question.
  assert.equal((await h.call(second, 'bash', WRITE, { kind: 'deny', reason: 'other' })).reason, 'other')
  const reason = denied(await h.call(second, 'bash', WRITE), 'REQUIREMENT_CHOICE')
  const updated = (await h.tool(first, { action: 'list' })).value.designs[0].updated_at as string
  assert.equal(reason, EXPECTED_CHOICE(
    [`1. ${id} "780 nm 2x beam expander": Galilean, 3 mm input, shortest length [idle; last activity ${updated.slice(0, 16).replace('T', ' ')} UTC]`],
    'Then run this call again. Continue only the requirement the user means; if the user\'s message does not say which, start a new requirement (nobody can be asked now).'))
  assert.equal(h.store.bindingFor('S-second'), undefined)
  assert.equal(listDesigns(ws).length, 1, 'nothing was registered')
  assert.deepEqual(readdirSync(join(ws, 'designs')).length, 1, 'no folder was made')
  // The answer "continue": bound to the same requirement and tree; the write runs.
  const chosen = (await h.tool(second, { action: 'continue', requirement: id })).value
  assert.deepEqual([chosen.binding.design, chosen.binding.variant], [id, 's1'])
  allowed(await h.call(second, 'bash', WRITE))
  assert.equal(listDesigns(ws).length, 1)
  // The answer "new": a requirement the assistant named.
  const third = h.addAgent('S-third', ws)
  denied(await h.call(third, 'write', { file_path: 'project.json', content: '{}' }), 'REQUIREMENT_CHOICE')
  const fresh = (await h.tool(third, { action: 'new', name: '1064 nm isolator', statement: 'Faraday isolator, 30 dB' })).value
  allowed(await h.call(third, 'write', { file_path: 'project.json', content: '{}' }))
  assert.deepEqual(listDesigns(ws).map(r => r.name), ['780 nm 2x beam expander', '1064 nm isolator'])
  assert.notEqual(fresh.binding.design, id)
  assert.deepEqual(await h.step(third), [], 'a first binding the assistant made is no switch: no marker')
})

test('P2.1 escape: a second refused write does not repeat; the conversation gets a new requirement and is told so', async () => {
  const ws = tmp()
  const h = host({ firstMessage: 'Now a telescope objective, 200 mm F/8' })
  const first = h.addAgent('S-first', ws)
  const id: string = (await h.tool(first, { action: 'new', name: 'Expander', statement: '2x' })).value.binding.design
  const before = readFileSync(join(designDir(ws, id), 'design.json'), 'utf8')
  const lead = h.addAgent('S-lead', ws)
  // One step of the model with three write calls at once: each of them is refused with the same text (the question
  // is asked within that step), so no call of the batch slips through before the model could answer.
  assert.deepEqual(await h.step(lead), [])
  const batch = await Promise.all([h.call(lead, 'bash', WRITE), h.call(lead, 'write', { file_path: 'a.json', content: '{}' }), h.call(lead, 'bash', { command: 'mkdir runs' })])
  const reasons = batch.map(decision => denied(decision, 'REQUIREMENT_CHOICE'))
  assert.equal(new Set(reasons).size, 1)
  assert.equal(listDesigns(ws).length, 1)
  // The next step writes again without choosing: not refused a second time. A new requirement (fallback name and
  // statement from the first user message) on its first solution; the existing requirement is byte-identical.
  assert.deepEqual(await h.step(lead), [])
  allowed(await h.call(lead, 'bash', WRITE))
  const bound = h.store.bindingFor('S-lead')!
  assert.deepEqual([bound.origin, bound.variant], ['auto', 's1'])
  assert.notEqual(bound.design, id)
  const record = readDesign(ws, bound.design)!
  assert.deepEqual([record.name, record.requirement], ['Now a telescope objective, 200 mm F/8', 'Now a telescope objective, 200 mm F/8'])
  assert.equal(readFileSync(join(designDir(ws, id), 'design.json'), 'utf8'), before)
  allowed(await h.call(lead, 'bash', WRITE))
  assert.equal(listDesigns(ws).length, 2)
  // It is told in the chat (one notice at its next step): what happened and the two ways to correct it.
  const said = await h.step(lead)
  assert.equal(said.length, 1)
  assert.deepEqual([said[0].role, said[0].source.kind, said[0].source.form], ['user', SWITCH_KIND, 'notice'])
  assert.equal(said[0].source.summary, 'No requirement was chosen: started the new requirement "Now a telescope objective, 200 mm F/8", solution s1')
  const text: string = said[0].content[0].text
  assert.match(text, /no requirement was chosen for this conversation after the runtime asked, so it started a new one/)
  assert.ok(text.includes(`requirement ${bound.design} ("Now a telescope objective, 200 mm F/8"), solution s1`) && text.includes(bound.dir!), text)
  assert.match(text, /`requirement` \{"action":"rename","name":"<short name>","statement":"<what is to be designed>"\}/)
  assert.match(text, /`requirement` \{"action":"continue","requirement":"<id from the list>"\}/)
  assert.deepEqual(await h.step(lead), [], 'told once')
})

test('P2.1 escape without step information and for a helper; an empty workspace and one with only History never ask', async () => {
  const ws = tmp()
  const data = tmp()
  const h = host({ data, mode: 'user-directed' })
  const first = h.addAgent('S-first', ws)
  await h.tool(first, { action: 'new', name: 'Expander', statement: '2x' })
  // No `agent/pre-step` seen for this agent (a runtime without it): the second write is the escape at once.
  const lead = h.addAgent('S-lead', ws)
  const reason = denied(await h.call(lead, 'bash', WRITE), 'REQUIREMENT_CHOICE')
  assert.match(reason, /if the user's message does not say which, ask the user one short question first\.$/m)
  allowed(await h.call(lead, 'bash', WRITE))
  assert.equal(listDesigns(ws).length, 2)
  // A helper is the first writer of an unbound conversation: it is told that only its lead can choose; its (or the
  // lead's) next write is the escape, bound to the conversation's lead.
  const lead2 = h.addAgent('S-lead2', ws)
  const helper = h.addAgent('S-helper', ws, 'S-lead2')
  await h.step(helper)
  const told = denied(await h.call(helper, 'bash', WRITE), 'REQUIREMENT_CHOICE')
  assert.match(told, /You are a helper: only the lead of this conversation can make this choice\. Report this to your lead, or run the call again\./)
  denied(await h.call(helper, 'bash', WRITE), 'REQUIREMENT_CHOICE')
  allowed(await h.call(lead2, 'bash', WRITE))
  assert.equal(h.store.ownBinding('S-lead2')?.origin, 'auto')
  assert.equal(h.store.bindingFor('S-helper')?.design, h.store.ownBinding('S-lead2')?.design)
  assert.equal(listDesigns(ws).length, 3)
  // A conversation that was asked and then answered is never asked again; an empty workspace never asks.
  const empty = tmp()
  const solo = h.addAgent('S-solo', empty)
  allowed(await h.call(solo, 'bash', WRITE))
  assert.equal(h.store.ownBinding('S-solo')?.origin, 'auto')
  assert.deepEqual(await h.step(solo), [], 'the first requirement of an empty workspace needs no marker')
  // Only History in the workspace (no requirement): nothing changes either.
  const old = tmp()
  nodeTree(join(old, '.os-optics'), 'abcdef12')
  const veteran = h.addAgent('S-veteran', old)
  allowed(await h.call(veteran, 'bash', WRITE))
  assert.equal(listDesigns(old).length, 1)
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
  // Without a known mode both ways are named.
  assert.match(choiceMessage([row(1)]), /ask the user \(User-Directed mode\) or start a new requirement \(Autonomous mode\)\./)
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
    'Before the first command or file write of design work, bind this conversation: `requirement` {"action":"continue","requirement":"<id from the list>"} to continue the one the user means, or '
      + '`requirement` {"action":"new","name":"<short name, at most 60 characters>","statement":"<what is to be designed, in the user\'s words, with its numbers and units>"} for a new one. '
      + 'When it is unclear which one the user means, ask the user; when nobody can be asked (Autonomous mode), start a new one. '
      + 'A first write without a choice is refused once with this list. '
      + 'Design work runs in the working folder of the bound solution; leave the shell workdir out and use relative paths for project files.',
  ].join('\n'))
  assert.equal(h2.contextText(reader), text, 'no status and no time: the text only changes when the list does')
  // A helper of an unbound conversation cannot choose: it is told who does.
  h2.addAgent('S-lead', ws)
  const helper = h2.addAgent('S-helper', ws, 'S-lead')
  assert.match(h2.contextText(helper), /^This conversation has no requirement yet; its lead binds one with the `requirement` tool before design work is written\./)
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
  assert.match(bad.error.message, /is not a solution name: use lowercase letters, digits and \. _ -/)
  assert.match((await h.tool(lead, { action: 'solution', solution: 'variants' })).value.error.message, /is reserved/)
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
  const first = (await h.tool(lead, { action: 'variant', name: 'wide' }, 'design')).value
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
  assert.equal(refused.error.message, 'the Kit refused to start solution other: NODE_NOT_FOUND: no node fedcba98 in this tree; nothing changed')
  assert.deepEqual(h.store.bindingFor('S-lead'), before)
  assert.equal(existsSync(join(folder, 'other')), false)
  // The answer reader on its own.
  assert.deepEqual(kitSolutionAnswer(kitOk('b-2', 'b')), { solution: 'b-2' })
  assert.equal(kitSolutionAnswer(usage), undefined)
  assert.equal(kitSolutionAnswer({ exit: 4, stdout: '', stderr: '{"error":{"code":"ValueError","message":"unrecognized arguments: --from requirement"}}' }), undefined)
  assert.deepEqual(kitSolutionAnswer(answer), { refused: { code: 'NODE_NOT_FOUND', message: 'no node fedcba98 in this tree' } })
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
  assert.equal(h.store.envOf(h.store.bindingFor('S-old'))[BINDING_ENV.variant], undefined, 'an earlier binding is not rewritten')
  assert.equal((await h.tool(old, { action: 'current' })).read.binding.solution, 'main')
  // Its solutions, as the Host lists them: by the tree's branches and the folders of both layouts.
  const record = readDesign(ws, id)!
  assert.deepEqual(listSolutions(ws, record).map(row => [row.name, row.head, row.dir]), [['main', 'abcdef12', main], ['wide', '123456ab', wide]])
  assert.equal(defaultSolution(ws, record), 'main', 'HEAD names it')
  // A new conversation continues it: the solution main, in the same folder, now carried as DSH_OSO_DESIGN_VARIANT;
  // it takes the solution over from the earlier baseline binding (one writer), which reads but does not write.
  const fresh = h.addAgent('S-fresh', ws)
  const continued = (await h.tool(fresh, { action: 'continue', requirement: id })).value
  assert.deepEqual([continued.binding.variant, continued.binding.dir], ['main', main])
  assert.equal(h.store.envOf(h.store.bindingFor('S-fresh'))[BINDING_ENV.variant], 'main')
  assert.deepEqual(continued.solutions.map((s: any) => s.name), ['main', 'wide'])
  const takenOver = denied(await h.call(old, 'bash', WRITE), 'DESIGN_TAKEN_OVER')
  assert.match(takenOver, /took over solution main of requirement d-00000000beef/)
  assert.match(takenOver, /`requirement` \{"action":"solution","solution":"main"\} takes it back/)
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
