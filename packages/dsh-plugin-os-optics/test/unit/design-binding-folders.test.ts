/**
 * Working folders of the requirement binding, on synthetic temporary workspaces and fake runtime services: every
 * solution has its own folder (`designs/<folder>/<solution>`; a folder made before solutions stays where it is,
 * `.../main` and `.../variants/<v>`) under the requirement's folder fixed at registration, created and seeded once by
 * the Host (a fake seeder, and the real `kitSeeder` against a fake Kit Python that honours
 * the contract interface), with the workspace's `scripts/`/`schemas/` linked in; the tool gate keeps a bound Session's
 * shell calls and file writes inside it (`DESIGN_SCOPE`; a call without a workdir and relative paths run in it, the
 * effective folder the runtime's `working-directory/access` answers) and stops a conversation whose working copy
 * another one took over (`DESIGN_TAKEN_OVER`) until its own explicit `continue`; an unbound conversation's first write
 * registers its design before it runs (no denial, no retry), and a folder that cannot be made refuses the call
 * (`DESIGN_UNAVAILABLE`).
 */
import { afterEach, test } from 'node:test'
import assert from 'node:assert/strict'
import {
  chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, renameSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  BINDINGS_FILE, DENIAL_INFO_NAME, DesignBindings, copyWorkingFiles, designDir, ensureLinks, freeWorkdir, insideFolder,
  installDesignBinding, kitSeeder, linkType, listDesigns, patchPaths, readDesign, readOnlyCommand, realExisting, runAction, workspaceLost,
  scopeViolation, writtenPaths, FOLDER_CONTEXT, type ActionDeps, type ActionResult, type Caller, type DesignSeeder, type LinkMaker,
} from '../../src/design-binding.ts'
import { scriptRunner } from '../support/script-runner.ts'
import { BINDING_ENV, designFolderName, type DesignBinding } from '../../src/design-binding-contract.ts'
import type { HeaderLike } from '../../src/identity-env.ts'
import { FAKE_KIT_PYTHON, fakeSeeder, nodeTree, type SeedCall } from '../fixtures/design-seed/fake.ts'

const roots: string[] = []
function tmp(): string {
  const dir = mkdtempSync(join(tmpdir(), 'oso-design-folders-'))
  roots.push(dir)
  return dir
}
afterEach(() => { while (roots.length > 0) rmSync(roots.pop()!, { recursive: true, force: true }) })

let counter = 0
/** One monotonic clock for every fake Host, so binding times always order. */
let clock = 0
function deps(store: DesignBindings, seed: DesignSeeder = fakeSeeder()): ActionDeps {
  return {
    store, seed,
    mode: async () => 'autonomous',
    now: () => new Date(Date.UTC(2026, 11, 17, 12, 0, 0, counter++)),
    newId: () => `d-${(0x100000 + counter++).toString(16).padStart(12, '0')}`,
    running: () => [],
  }
}
const lead = (id: string, workspace: string): Caller => ({ id, header: { id }, root: id, workspace })
const ok = (result: ActionResult): Extract<ActionResult, { ok: true }> => {
  assert.equal(result.ok, true, JSON.stringify(result))
  return result as Extract<ActionResult, { ok: true }>
}
const refused = (result: ActionResult, code: string): Extract<ActionResult, { ok: false }> => {
  assert.equal(result.ok, false, JSON.stringify(result))
  assert.equal((result as Extract<ActionResult, { ok: false }>).error.code, code, JSON.stringify(result))
  return result as Extract<ActionResult, { ok: false }>
}
const workspaceScripts = (ws: string): void => {
  mkdirSync(join(ws, 'scripts'), { recursive: true })
  writeFileSync(join(ws, 'scripts', '_common.py'), '# managed\n')
  writeFileSync(join(ws, 'scripts', 'evaluate.py'), '# managed\n')
  mkdirSync(join(ws, 'schemas'), { recursive: true })
}

// ------------------------------------------------------------------------------------------------ fake runtime host

type Listener = (exec: any, next: () => Promise<any>) => Promise<any>
interface FakeAgent { id: string; status: string; session: { header: HeaderLike & { cwd?: string } } }

function host(options: { data?: string; seed?: DesignSeeder; firstMessage?: string; platform?: NodeJS.Platform; link?: LinkMaker } = {}) {
  let preExecute: Listener | undefined
  let preStep: ((payload: any, next: () => Promise<any>) => Promise<any>) | undefined
  let access: ((request: any, next: () => Promise<string>) => Promise<string>) | undefined
  let context: any
  let tool: any
  let route: any
  const agents = new Map<string, FakeAgent>()
  const store = new DesignBindings()
  const warnings: string[] = []
  const moves: [string, string][] = []
  const ctx = {
    logger: { warn: (m: string) => warnings.push(m), info: () => {} },
    get: (name: string): unknown => {
      if (name === 'agents') return { get: (id: string) => agents.get(id), list: () => [...agents.values()] }
      if (name === 'sessions') return { get: (id: string) => (agents.has(id) ? { header: agents.get(id)!.session.header } : undefined) }
      if (name === 'workingDirectory') {
        return {
          get: (session: { header: { cwd?: string } }) => session.header.cwd,
          set: async (agent: FakeAgent, path: string) => { moves.push([agent.id, path]); return path },
        }
      }
      if (name === 'sessionQuery') {
        return { observeSession: async () => ({
          events: [{ type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: options.firstMessage ?? 'Design a 50 mm portrait lens' }] } }],
          [Symbol.dispose]() {},
        }) }
      }
      return undefined
    },
    on: (event: string, listener: any) => {
      if (event === 'tools/pre-execute') preExecute = listener
      if (event === 'agent/pre-step') preStep = listener
      if (event === 'working-directory/access') access = listener
    },
    inject: (_names: string[], callback: (child: any) => void) => {
      callback({
        tools: { register: (def: unknown) => { tool = def; return () => {} } },
        connection: { fetch: { register: (r: unknown) => { route = r; return async () => {} } } },
        systemPrompt: { context: (entry: unknown) => { context = entry; return () => {} }, getContextOrder: () => 100 },
        effect: (execute: () => () => void) => { execute() },
      })
    },
  }
  let ids = 0
  installDesignBinding(ctx as never, options.data === undefined ? {} : { OS_OPTICS_DATA_DIR: options.data }, {
    store, mode: async () => 'autonomous', seed: options.seed ?? fakeSeeder(), now: () => new Date(Date.UTC(2026, 11, 17) + clock++),
    newId: () => `d-${(0xa00000 + ids++ + Math.floor(Math.random() * 0x10000) * 16).toString(16).padStart(12, '0')}`,
    ...(options.platform === undefined ? {} : { platform: options.platform }), ...(options.link === undefined ? {} : { link: options.link }),
  })
  const addAgent = (id: string, cwd: string, parent?: string, status = 'idle'): FakeAgent => {
    const agent: FakeAgent = { id, status, session: { header: { id, cwd, ...(parent === undefined ? {} : { origin: 'subagent', parentSession: parent }) } } }
    agents.set(id, agent)
    return agent
  }
  const call = async (agent: FakeAgent, name: string, args: unknown, decision: any = { kind: 'allow' }): Promise<any> =>
    preExecute!({ name, arguments: Object.freeze(args), agent }, async () => decision)
  const design = async (agent: FakeAgent, args: Record<string, string>): Promise<any> => tool.execute(args, { agent })
  /** One `agent/pre-step` of an agent (the runtime fires it before every step). */
  const step = async (agent: FakeAgent, messages: unknown[] = []): Promise<any> => preStep!({ agent }, async () => ({ kind: 'enter', messages }))
  /** The runtime's `workingDirectory.ensure` (`path` null) or `set` (a path) for an agent whose directory is `current`. */
  const ensure = async (agent: FakeAgent, path: string | null = null, current = agent.session.header.cwd!): Promise<string> =>
    access!({ agent, path, signal: new AbortController().signal }, async () => current)
  const contextText = (agent?: FakeAgent): string => context.text({ agent })
  const post = async (body: unknown): Promise<{ status: number; body: any }> => {
    const response: Response = await route.fetch(new Request('http://x/', { method: 'POST', body: JSON.stringify(body) }))
    return { status: response.status, body: await response.json() }
  }
  return { store, agents, addAgent, call, design, step, post, warnings, moves, ensure, contextText, context: () => context }
}
const allowed = (decision: any): void => assert.deepEqual(decision, { kind: 'allow' })
const denied = (decision: any, code: string): string => {
  assert.equal(decision.kind, 'deny', JSON.stringify(decision))
  assert.equal(decision.info.name, DENIAL_INFO_NAME)
  assert.equal(decision.info.code, code, decision.reason)
  return decision.reason as string
}

// ------------------------------------------------------------------------------------------------ pure parts

test('folder names: the same title in two designs gets two folders; the user\'s own folder and a claimed one get -2, -3', async () => {
  const ws = tmp()
  const store = new DesignBindings().configure({})
  const d = deps(store)
  const a = ok(await runAction(d, lead('S-a', ws), { action: 'new', title: '50 mm Portrait!', spec: '' }, 'agent')).binding!
  const b = ok(await runAction(d, lead('S-b', ws), { action: 'new', title: '50 mm Portrait!', spec: '' }, 'agent')).binding!
  const ra = readDesign(ws, a.design)!
  const rb = readDesign(ws, b.design)!
  assert.equal(ra.workdir, `designs/${designFolderName('50 mm Portrait!', a.design)}`)
  assert.match(ra.workdir!, /^designs\/50-mm-portrait-[0-9a-f]{6}$/)
  assert.notEqual(ra.workdir, rb.workdir)
  assert.equal(a.dir, join(ws, ...ra.workdir!.split('/'), 's1'))
  assert.equal(b.dir, join(ws, ...rb.workdir!.split('/'), 's1'))
  assert.ok(existsSync(a.dir!) && existsSync(b.dir!))
  // A folder of the user's own with that name, and one another design claims: skipped.
  const id = 'd-000000abcdef'
  const own = `designs/${designFolderName('Lens', id)}`
  mkdirSync(join(ws, ...own.split('/')), { recursive: true })
  assert.equal(freeWorkdir(ws, 'Lens', id), `${own}-2`)
  const claimed = [{ ...ra, id: 'd-999999999999', workdir: `${own}-2` }]
  assert.equal(freeWorkdir(ws, 'Lens', id, claimed), `${own}-3`)
  // No ASCII letter or digit: design-<6 hex>.
  assert.equal(designFolderName('人像镜头', id), 'design-abcdef')
})

test('containment: inside, outside, prefix siblings; case-insensitive on win32 only (injected platform)', () => {
  assert.equal(insideFolder('/w/ws/designs/a/main', '/w/ws/designs/a/main/p.json', 'linux'), true)
  assert.equal(insideFolder('/w/ws/designs/a/main', '/w/ws/designs/a/main', 'linux'), true)
  assert.equal(insideFolder('/w/ws/designs/a/main', '/w/ws/designs/a/main-2/p.json', 'linux'), false)
  assert.equal(insideFolder('/w/ws/designs/a/main', '/w/ws/designs/a/MAIN/p.json', 'linux'), false)
  assert.equal(insideFolder('/w/ws/designs/a/main', '/w/ws/designs/a/main/..x/p', 'linux'), true)
  assert.equal(insideFolder('C:\\Users\\U\\ws\\designs\\a\\main', 'c:\\users\\u\\WS\\Designs\\A\\Main\\p.json', 'win32'), true)
  assert.equal(insideFolder('C:\\Users\\U\\ws\\designs\\a\\main', 'C:/Users/U/ws/designs/a/main/sub/p.json', 'win32'), true)
  assert.equal(insideFolder('C:\\Users\\U\\ws\\designs\\a\\main', 'C:\\Users\\U\\ws\\results\\p.json', 'win32'), false)
  assert.equal(insideFolder('C:\\Users\\U\\ws\\designs\\a\\main', 'D:\\Users\\U\\ws\\designs\\a\\main\\p.json', 'win32'), false)
  // The scope check on win32 rules (no file system: the realpath is the identity).
  const same = (p: string): string => { throw new Error(`absent ${p}`) }
  const input = { dir: 'C:\\ws\\designs\\a\\main', cwd: 'C:\\ws', platform: 'win32' as const, realpath: same }
  assert.equal(scopeViolation({ ...input, tool: 'pwsh', args: { command: 'dir', workdir: 'c:\\WS\\designs\\A\\main' } }), undefined)
  assert.equal(scopeViolation({ ...input, tool: 'pwsh', args: { command: 'dir', workdir: 'designs\\a\\main\\sub' } }), undefined)
  assert.match(scopeViolation({ ...input, tool: 'pwsh', args: { command: 'dir', workdir: 'C:\\ws' } })!, /outside/)
  assert.equal(scopeViolation({ ...input, tool: 'write', args: { file_path: 'DESIGNS\\A\\MAIN\\p.json' } }), undefined)
  assert.match(scopeViolation({ ...input, tool: 'write', args: { file_path: 'results\\p.json' } })!, /outside/)
})

test('links: a directory symlink on POSIX, a junction on win32 (injected platform); only for managed scripts/ and a schemas folder', () => {
  assert.equal(linkType('linux'), 'dir')
  assert.equal(linkType('darwin'), 'dir')
  assert.equal(linkType('win32'), 'junction')
  const ws = tmp()
  const dir = join(ws, 'designs', 'x', 'main')
  mkdirSync(dir, { recursive: true })
  const made: [string, string, string][] = []
  const record: LinkMaker = (target, path, type) => { made.push([target, path, type]) }
  assert.deepEqual(ensureLinks(ws, dir, 'win32', record), [])
  mkdirSync(join(ws, 'scripts'))
  assert.deepEqual(ensureLinks(ws, dir, 'win32', record), [], 'scripts/ without _common.py is the user\'s, not managed')
  workspaceScripts(ws)
  assert.deepEqual(ensureLinks(ws, dir, 'win32', record), [join(dir, 'scripts'), join(dir, 'schemas')])
  assert.deepEqual(made, [[join(ws, 'scripts'), join(dir, 'scripts'), 'junction'], [join(ws, 'schemas'), join(dir, 'schemas'), 'junction']])
  // The real link on this platform.
  assert.deepEqual(ensureLinks(ws, dir), [join(dir, 'scripts'), join(dir, 'schemas')])
  assert.ok(lstatSync(join(dir, 'scripts')).isSymbolicLink())
  assert.equal(readlinkSync(join(dir, 'scripts')), join(ws, 'scripts'))
  assert.deepEqual(ensureLinks(ws, dir), [], 'never replaced')
  // The workspace was moved, or copied with its links (an upgrade by hand): they lead nowhere, or to the older copy.
  const before = tmp()
  workspaceScripts(before)
  for (const target of [join(before, 'gone', 'scripts'), join(before, 'scripts')]) {
    rmSync(join(dir, 'scripts'))
    symlinkSync(target, join(dir, 'scripts'), 'dir')
    assert.deepEqual(ensureLinks(ws, dir), [join(dir, 'scripts')])
    assert.equal(readlinkSync(join(dir, 'scripts')), join(ws, 'scripts'))
  }
  assert.ok(existsSync(join(before, 'scripts', '_common.py')), 'only the link was taken away')
  rmSync(join(dir, 'scripts'))
  symlinkSync(join(ws, 'schemas'), join(dir, 'scripts'), 'dir')
  assert.deepEqual(ensureLinks(ws, dir), [], 'a link of the user\'s own stays')
  // A link that cannot be made is reported and skipped.
  const other = join(ws, 'designs', 'y', 'main')
  mkdirSync(other, { recursive: true })
  const warnings: string[] = []
  assert.deepEqual(ensureLinks(ws, other, 'win32', () => { throw new Error('EPERM') }, m => warnings.push(m)), [])
  assert.equal(warnings.length, 2)
  assert.match(warnings[0]!, /EPERM/)
})

test('apply_patch targets: Add/Update/Delete/Move headers only (content lines are not headers); str_replace_editor writes', () => {
  // Headers are trimmed outside an update; inside one, a line with leading space is context, never a header.
  const patch = ['*** Begin Patch', '*** Add File: a/new.json', '+*** Update File: not/a/header', '+{}',
    '  *** Delete File: d/gone.json  ', '*** Update File: b/old.json', '*** Move to: c/moved.json', '@@',
    ' *** Delete File: context/not/a/header', '-x', '+y', '*** End Patch'].join('\r\n')
  assert.deepEqual(patchPaths(patch), ['a/new.json', 'd/gone.json', 'b/old.json', 'c/moved.json'])
  assert.deepEqual(writtenPaths('apply_patch', { input: patch }), ['a/new.json', 'd/gone.json', 'b/old.json', 'c/moved.json'])
  for (const command of ['create', 'str_replace', 'insert']) assert.deepEqual(writtenPaths('str_replace_editor', { command, path: 'p' }), ['p'])
  assert.deepEqual(writtenPaths('str_replace_editor', { command: 'view', path: 'p' }), [])
})

test('copy of a working folder: its own files only (no results/, deliverable/, links or run directories)', () => {
  const ws = tmp()
  workspaceScripts(ws)
  const from = join(ws, 'from')
  const to = join(ws, 'to')
  mkdirSync(join(from, 'results', 'runs'), { recursive: true })
  mkdirSync(join(from, 'deliverable'), { recursive: true })
  mkdirSync(join(from, 'run-a'), { recursive: true })
  mkdirSync(join(from, 'notes', 'old-run'), { recursive: true })
  mkdirSync(to)
  writeFileSync(join(from, 'project.json'), '{"a":1}')
  writeFileSync(join(from, 'notes', 'plan.md'), 'plan')
  writeFileSync(join(from, 'notes', 'old-run', 'manifest.json'), '{}')
  writeFileSync(join(from, 'run-a', 'manifest.json'), '{}')
  writeFileSync(join(from, 'results', 'x.json'), '{}')
  writeFileSync(join(from, 'deliverable', 'outcome.json'), '{}')
  symlinkSync(join(ws, 'scripts'), join(from, 'scripts'), 'dir')
  copyWorkingFiles(from, to)
  assert.equal(readFileSync(join(to, 'project.json'), 'utf8'), '{"a":1}')
  assert.equal(readFileSync(join(to, 'notes', 'plan.md'), 'utf8'), 'plan')
  for (const name of ['results', 'deliverable', 'run-a', 'scripts', join('notes', 'old-run')]) assert.equal(existsSync(join(to, name)), false, name)
})

test('kitSeeder: runs the Kit Python with the seeder module and no binding variables; COMPLETED and FAILED answers', async () => {
  const ws = tmp()
  const id = 'd-0000000000aa'
  nodeTree(designDir(ws, id), 'abcdef12', { project: { surfaces: 3 }, name: 'lens.json', resources: { 'glass.agf': 'G' } })
  const python = join(tmp(), 'python')
  writeFileSync(python, `#!/bin/sh\nexec "${process.execPath}" "${FAKE_KIT_PYTHON}" "$@"\n`)
  chmodSync(python, 0o755)
  const env = { PATH: process.env.PATH, OS_OPTICS_KIT_PYTHON: python, DSH_OSO_DESIGN_ID: 'd-ffffffffffff', DSH_SESSION_ID: 'S-x' }
  const run = scriptRunner(FAKE_KIT_PYTHON)
  const seed = kitSeeder(env, { platform: 'linux', ...(run === undefined ? {} : { run }) })
  const out = join(ws, 'out')
  mkdirSync(out)
  const done = await seed({ workspace: ws, design: id, node: 'HEAD', outDir: out })
  assert.deepEqual(done, { ok: true, files: [join(out, 'lens.json'), join(out, 'glass.agf')] })
  assert.deepEqual(JSON.parse(readFileSync(join(out, 'lens.json'), 'utf8')), { surfaces: 3 })
  const logged = JSON.parse(readFileSync(join(ws, 'seed-calls.jsonl'), 'utf8').trim())
  assert.deepEqual(logged.argv, ['-m', 'os_optics_kit.design_seed', '--workspace', ws, '--design', id, '--node', 'HEAD', '--out-dir', out])
  assert.deepEqual(logged.env, {}, 'no binding or Session variable reaches the seeder')
  const missing = await seed({ workspace: ws, design: id, node: '999999', outDir: out })
  assert.equal(missing.ok, false)
  assert.match((missing as { message: string }).message, /^NODE_NOT_FOUND: /)
  writeFileSync(join(out, 'lens.json'), 'edited')
  assert.match((await seed({ workspace: ws, design: id, node: 'abcdef12', outDir: out }) as { message: string }).message, /^OUTPUT_EXISTS/)
  assert.equal((await kitSeeder({ PATH: '' }, { platform: 'linux' })({ workspace: ws, design: id, node: 'abcdef12', outDir: out })).ok, false)
})

// ------------------------------------------------------------------------------------------------ seeding

test('a new solution starts from its base node, the solution it started from stays byte-identical while it changes; never re-seeded', async () => {
  const ws = tmp()
  workspaceScripts(ws)
  const calls: SeedCall[] = []
  const store = new DesignBindings().configure({})
  const d = deps(store, fakeSeeder(calls))
  const a = ok(await runAction(d, lead('S-a', ws), { action: 'new', title: 'Expander', spec: '10x' }, 'agent')).binding!
  assert.equal(calls.length, 0, 'a new design starts empty')
  // The baseline's own work, committed as node abcdef12 (the node holds that version).
  writeFileSync(join(a.dir!, 'project.json'), '{"surfaces":[1,2]}\n')
  nodeTree(designDir(ws, a.design), 'abcdef12', { project: { surfaces: [1, 2] } }, 's1')
  const original = readFileSync(join(a.dir!, 'project.json'))
  assert.ok(lstatSync(join(a.dir!, 'scripts')).isSymbolicLink())

  const wide = ok(await runAction(d, lead('S-a', ws), { action: 'variant', name: 'wide' }, 'agent')).binding!
  assert.equal(wide.dir, join(ws, ...readDesign(ws, a.design)!.workdir!.split('/'), 'wide'))
  assert.equal(wide.base, 'abcdef12')
  assert.deepEqual(calls.map(c => [c.design, c.node]), [[a.design, 'abcdef12']])
  assert.deepEqual(JSON.parse(readFileSync(join(wide.dir!, 'project.json'), 'utf8')), { surfaces: [1, 2] })
  assert.ok(lstatSync(join(wide.dir!, 'scripts')).isSymbolicLink(), 'scripts/ linked into the new solution too')
  assert.deepEqual(store.envOf(store.bindingFor('S-a'))[BINDING_ENV.dir], wide.dir)
  // Editing the variant leaves the baseline (and the node) byte-identical.
  writeFileSync(join(wide.dir!, 'project.json'), '{"surfaces":[1,2,3]}\n')
  assert.deepEqual(readFileSync(join(a.dir!, 'project.json')), original)
  // Binding the same solution again (here another conversation returns to it by its name): no re-seeding, the edit stays.
  ok(await runAction(d, lead('S-b', ws), { action: 'continue', design: a.design }, 'agent'))
  ok(await runAction(d, lead('S-b', ws), { action: 'variant', name: 'wide' }, 'agent'))
  assert.equal(calls.length, 1)
  assert.equal(readFileSync(join(wide.dir!, 'project.json'), 'utf8'), '{"surfaces":[1,2,3]}\n')
  // A new solution from the current one of a requirement without nodes: a copy of the current solution's own files.
  const b = ok(await runAction(d, lead('S-c', ws), { action: 'new', title: 'Collimator', spec: '' }, 'agent')).binding!
  writeFileSync(join(b.dir!, 'notes.md'), 'n')
  mkdirSync(join(b.dir!, 'results'))
  const copy = ok(await runAction(d, lead('S-c', ws), { action: 'variant', name: 'wide' }, 'agent')).binding!
  assert.notEqual(copy.dir, wide.dir, 'the same solution name in two requirements: two folders')
  assert.equal(readFileSync(join(copy.dir!, 'notes.md'), 'utf8'), 'n')
  assert.equal(existsSync(join(copy.dir!, 'results')), false)
  assert.equal(calls.length, 1)
})

test('a variant whose seeding fails is refused: nothing bound, no folder left', async () => {
  const ws = tmp()
  const store = new DesignBindings().configure({})
  const failing: DesignSeeder = async () => ({ ok: false, message: 'NODE_NOT_FOUND: gone' })
  const d = deps(store, failing)
  const a = ok(await runAction(d, lead('S-a', ws), { action: 'new', title: 'Relay', spec: '' }, 'agent')).binding!
  nodeTree(designDir(ws, a.design), 'abcdef12', undefined, 's1')
  const failure = refused(await runAction(d, lead('S-a', ws), { action: 'variant', name: 'wide' }, 'agent'), 'UNAVAILABLE')
  assert.match(failure.error.message, /abcdef12.*NODE_NOT_FOUND: gone; nothing changed/)
  assert.deepEqual(store.bindingFor('S-a'), a)
  const wide = join(ws, ...readDesign(ws, a.design)!.workdir!.split('/'), 'wide')
  assert.equal(existsSync(wide), false)
})

test('derive: from the source node (else the source\'s baseline files); a failed seeding registers nothing; legacy starts empty', async () => {
  const ws = tmp()
  const calls: SeedCall[] = []
  const store = new DesignBindings().configure({})
  const d = deps(store, fakeSeeder(calls))
  const src = ok(await runAction(d, lead('S-1', ws), { action: 'new', title: 'Base lens', spec: 'f=50' }, 'agent')).binding!
  writeFileSync(join(src.dir!, 'project.json'), '{"v":2}\n')
  nodeTree(designDir(ws, src.design), 'abcdef12', { project: { v: 1 } })
  nodeTree(designDir(ws, src.design), '123456ab', { project: { v: 2 } })
  const before = readFileSync(join(src.dir!, 'project.json'))
  const derived = ok(await runAction(d, lead('S-2', ws), { action: 'derive', source: `${src.design}@abcdef12`, title: 'Faster lens' }, 'agent')).binding!
  assert.deepEqual(calls.at(-1), { workspace: ws, design: src.design, node: 'abcdef12', outDir: calls.at(-1)!.outDir })
  assert.deepEqual(JSON.parse(readFileSync(join(derived.dir!, 'project.json'), 'utf8')), { v: 1 })
  assert.match(derived.dir!.replace(/\\/g, '/'), /designs\/faster-lens-[0-9a-f]{6}\/s1$/)
  writeFileSync(join(derived.dir!, 'project.json'), '{"v":9}\n')
  assert.deepEqual(readFileSync(join(src.dir!, 'project.json')), before)
  // No node named: the source's HEAD node.
  const head = ok(await runAction(d, lead('S-3', ws), { action: 'derive', source: src.design, title: 'Head copy' }, 'agent')).binding!
  assert.equal(calls.at(-1)!.node, '123456ab')
  assert.deepEqual(JSON.parse(readFileSync(join(head.dir!, 'project.json'), 'utf8')), { v: 2 })
  // A source without nodes: a copy of its baseline folder's own files.
  const plain = ok(await runAction(d, lead('S-4', ws), { action: 'new', title: 'Plain', spec: '' }, 'agent')).binding!
  writeFileSync(join(plain.dir!, 'sketch.json'), '{}')
  const copied = ok(await runAction(d, lead('S-4', ws), { action: 'derive', source: plain.design, title: 'Plain 2' }, 'agent')).binding!
  assert.equal(readFileSync(join(copied.dir!, 'sketch.json'), 'utf8'), '{}')
  // A failed seeding: refused, no registration, no folder.
  const count = listDesigns(ws).length
  refused(await runAction(d, lead('S-5', ws), { action: 'derive', source: `${src.design}@fedcba98`, title: 'Broken' }, 'agent'), 'UNAVAILABLE')
  assert.equal(listDesigns(ws).length, count)
  assert.deepEqual(readdirSync(join(ws, 'designs')).filter(name => name.startsWith('broken-')), [])
  assert.equal(store.bindingFor('S-5'), undefined)
  // Adopted from the unscoped records: empty (the unscoped files stay where they are).
  nodeTree(join(ws, '.os-optics'), 'aaaaaa11')
  writeFileSync(join(ws, 'old-project.json'), '{}')
  const legacy = ok(await runAction(d, lead('S-6', ws), { action: 'derive', source: 'legacy', title: 'From history' }, 'agent')).binding!
  assert.deepEqual(readFileSync(join(ws, 'old-project.json'), 'utf8'), '{}')
  assert.equal(existsSync(join(legacy.dir!, 'old-project.json')), false)
})

// ------------------------------------------------------------------------------------------------ the gate

test('gate: a bound Session runs shell calls in its folder (no workdir, relative or inside) and writes only inside it (links resolved)', async () => {
  const ws = tmp()
  workspaceScripts(ws)
  const h = host()
  const lead = h.addAgent('S-lead', ws)
  const helper = h.addAgent('S-helper', ws, 'S-lead')
  const created = await h.design(lead, { action: 'new', title: 'Portrait', spec: 'F/1.4' })
  const dir: string = created.binding.dir
  assert.ok(existsSync(dir))
  for (const agent of [lead, helper]) {
    // No workdir: the call runs in the folder (the runtime's ensure answers it), allowed.
    allowed(await h.call(agent, 'bash', { command: 'echo hi' }))
    allowed(await h.call(agent, 'bash', { command: 'os-optics-kit node commit p.json -m x' }))
    assert.equal(await h.ensure(agent), dir)
    let reason = denied(await h.call(agent, 'bash', { command: 'os-optics-kit team status', workdir: ws, run_in_background: true }), 'DESIGN_SCOPE')
    assert.ok(reason.includes(dir) && reason.includes('leave the workdir out') && !reason.includes('has no workdir'), reason)
    denied(await h.call(agent, 'pwsh', { command: 'dir', workdir: join(dir, '..') }), 'DESIGN_SCOPE')
    denied(await h.call(agent, 'pwsh', { command: 'dir', workdir: '..' }), 'DESIGN_SCOPE')
    denied(await h.call(agent, 'bash', { command: 'ls', workdir: join(dir, 'scripts') }), 'DESIGN_SCOPE')
    allowed(await h.call(agent, 'bash', { command: 'echo hi', workdir: dir }))
    // A relative workdir and relative paths resolve against the folder.
    allowed(await h.call(agent, 'bash', { command: 'echo hi', workdir: 'sub' }))
    allowed(await h.call(agent, 'write', { file_path: join(dir, 'project.json'), content: '{}' }))
    allowed(await h.call(agent, 'write', { file_path: 'project.json', content: '{}' }))
    allowed(await h.call(agent, 'edit', { file_path: join('notes', 'n.md') }))
    denied(await h.call(agent, 'write', { file_path: join('..', '..', '..', 'project.json'), content: '{}' }), 'DESIGN_SCOPE')
    reason = denied(await h.call(agent, 'write', { file_path: join(ws, 'project.json'), content: '{}' }), 'DESIGN_SCOPE')
    assert.ok(reason.includes(dir), reason)
    denied(await h.call(agent, 'write', { file_path: '/tmp/elsewhere.txt', content: '' }), 'DESIGN_SCOPE')
    reason = denied(await h.call(agent, 'write', { file_path: join(dir, 'scripts', 'evaluate.py'), content: '' }), 'DESIGN_SCOPE')
    assert.match(reason, /through a link/)
    denied(await h.call(agent, 'apply_patch', { input: `*** Begin Patch\n*** Update File: ${join(dir, 'p.json')}\n*** Move to: ${join(ws, 'results', 'p.json')}\n@@\n-a\n+b\n*** End Patch` }), 'DESIGN_SCOPE')
    allowed(await h.call(agent, 'apply_patch', { input: `*** Begin Patch\n*** Update File: ${join(dir, 'p.json')}\n*** Move to: results/p.json\n@@\n-a\n+b\n*** End Patch` }))
    allowed(await h.call(agent, 'apply_patch', { input: `*** Begin Patch\n*** Add File: ${join(dir, 'a.json')}\n+{}\n*** End Patch` }))
    denied(await h.call(agent, 'str_replace_editor', { command: 'create', path: join(ws, 'x.md') }), 'DESIGN_SCOPE')
    allowed(await h.call(agent, 'str_replace_editor', { command: 'view', path: join(ws, 'x.md') }))
    // Reads, other tools and the requirement tool (under both names) are never gated.
    allowed(await h.call(agent, 'read', { file_path: join(ws, 'project.json') }))
    allowed(await h.call(agent, 'todo_write', { todos: [] }))
    allowed(await h.call(agent, 'requirement', { action: 'current' }))
    allowed(await h.call(agent, 'design', { action: 'current' }))
  }
  // Another listener's denial still stands for an in-scope call.
  assert.equal((await h.call(lead, 'bash', { command: 'x', workdir: dir }, { kind: 'deny', reason: 'other' })).reason, 'other')
  // The answers carry the folder; so does the shell environment.
  assert.equal((await h.design(lead, { action: 'current' })).binding.dir, dir)
  assert.equal((await h.post({ action: 'status', rootSessionId: 'S-lead' })).body.binding.dir, dir)
  assert.equal(h.store.envOf(h.store.bindingFor('S-helper'))[BINDING_ENV.dir], dir)
})

test('gate: in a workspace without requirements an unbound conversation\'s first write registers its requirement before it runs: allowed once in the new folder, no denial', async () => {
  const ws = tmp()
  const data = tmp()
  const h = host({ data, firstMessage: 'Design a laser beam expander 10x' })
  const lead = h.addAgent('S-lead', ws)
  // Questions and read-only lookups register nothing.
  for (const [name, args] of [['bash', { command: 'echo 什么是球差' }], ['bash', { command: 'ls' }], ['bash', { command: 'os-optics-kit node log' }],
    ['pwsh', { command: 'Get-ChildItem | select-object -First 3' }], ['bash', { command: 'git status && cat project.json | head -5 2>&1' }],
    ['read', { file_path: join(ws, 'p.json') }], ['write', { file_path: '/tmp/elsewhere.txt', content: '' }]] as const) {
    allowed(await h.call(lead, name, args))
  }
  assert.equal(existsSync(join(ws, '.os-optics')), false)
  assert.equal(existsSync(join(ws, 'designs')), false)
  assert.equal(await h.ensure(lead), ws, 'unbound: the runtime\'s own directory')
  assert.match(h.contextText(lead), /has no requirement yet, and this workspace has none\. Before the first command or file write of design work, bind one: `requirement` \{"action":"new"/)
  // The first write (no workdir): registered and bound first, then allowed; the runtime runs it in the new folder.
  allowed(await h.call(lead, 'bash', { command: 'python create_project.py' }))
  const record = listDesigns(ws)[0]!
  const dir = join(ws, ...record.workdir!.split('/'), 's1')
  assert.deepEqual([h.store.bindingFor('S-lead')?.dir, h.store.bindingFor('S-lead')?.variant], [dir, 's1'])
  assert.equal(h.store.envOf(h.store.bindingFor('S-lead'))[BINDING_ENV.variant], 's1', 'the first solution of a new requirement is carried too')
  assert.ok(existsSync(dir))
  assert.equal(await h.ensure(lead), dir)
  assert.equal(h.contextText(lead), `Requirement: ${record.id} ("Design a laser beam expander 10x"), solution s1. Working folder: ${dir}. Shell commands without a workdir and relative file paths run there; the workspace ${ws} stays readable by absolute path.`)
  allowed(await h.call(lead, 'bash', { command: 'os-optics-kit node commit p.json -m x' }))
  assert.equal(listDesigns(ws).length, 1)
  // A relative first file write in another empty workspace: the same.
  const ws2 = tmp()
  const other = h.addAgent('S-other', ws2)
  allowed(await h.call(other, 'write', { file_path: 'project.json', content: '{}' }))
  assert.equal(listDesigns(ws2).length, 1)
  // An explicit workdir (or path) outside the new folder, the workspace root included, is still denied once, naming it.
  const ws3 = tmp()
  const third = h.addAgent('S-third', ws3)
  const reason = denied(await h.call(third, 'bash', { command: 'python create_project.py', workdir: ws3 }), 'DESIGN_SCOPE')
  const thirdDir = h.store.bindingFor('S-third')!.dir!
  assert.ok(reason.includes('registered requirement') && reason.includes(thirdDir) && reason.includes('did not run'), reason)
  const ws4 = tmp()
  const fourth = h.addAgent('S-fourth', ws4)
  denied(await h.call(fourth, 'write', { file_path: join(ws4, 'project.json'), content: '{}' }), 'DESIGN_SCOPE')
  assert.equal(existsSync(join(ws4, 'project.json')), false)
  assert.equal(listDesigns(ws4).length, 1)
})

test('read-only lookups: the conservative allowlist (Codex cases A-E are writes); PowerShell names are case-insensitive', () => {
  for (const command of [
    // Codex A-E: an Engine run, a workspace script, a PowerShell write, an unknown script, an inline program.
    'os-optics project run p.json --out-dir r', 'python scripts/evaluate.py project.json', 'Set-Content -Path project.json -Value "{}"',
    'python create_project.py', 'python -c "open(\'p.json\',\'w\').write(\'{}\')"',
    'mkdir runs', 'cp a b', 'mv a b', 'rm -f x', 'echo {} > project.json', 'echo x >> log', 'cat a | tee b', 'ls; touch x',
    'ls && ./build.sh', 'find . -name "*.tmp" -delete', 'find . -exec rm {} ;', 'sort -o out.txt in.txt', 'echo $(rm x)', 'echo `rm x`',
    'git commit -m x', 'git branch new-feature', 'git diff --output=x.patch', 'Get-Content a | Out-File b', 'Add-Content -Path x -Value y',
    'Get-ChildItem | ForEach-Object { Remove-Item $_ }', 'Get-ChildItem | Where-Object { $_.Delete() }', 'FOO=1 ls', '/opt/bin/ls',
    'os-optics-kit node commit p.json -m x', 'python -m os_optics_kit.live.adopt runs/a', 'python3 scripts/outcome.py write --status DELIVERED',
    'uv run os-optics project run p.json', 'ls & rm x', 'node build.js', 'LS',
  ]) assert.equal(readOnlyCommand(command), false, command)
  for (const command of [
    'ls -la', 'cat project.json', 'head -n 5 a | wc -l', 'pwd', 'echo 什么是球差', 'cd designs && ls', 'grep -rn focal . 2>/dev/null',
    'rg focal', 'find . -name "*.json" -type f', 'sort a.txt', 'diff a b', 'sha256sum p.json', 'which python3', 'git status',
    'git log --oneline -5', 'git branch -a', 'git branch', 'git rev-parse HEAD', 'python --version', 'python3 -V', 'os-optics --help',
    'rm --help', 'os-optics-kit node log', 'os-optics-kit team status', 'python -m os_optics_kit summary run', 'os-optics catalog status',
    'python scripts/outcome.py check', 'cat a >/dev/null 2>&1', 'tree', 'true', 'date; uname -a', 'echo hi\nls',
  ]) assert.equal(readOnlyCommand(command), true, command)
  for (const command of ['Get-ChildItem -Recurse | Where-Object { $_.Length -gt 1 } | Sort-Object Length', 'gc project.json',
    'GET-CONTENT project.json | ConvertFrom-Json', 'get-childitem', 'Select-String -Path *.json -Pattern focal', 'Test-Path p.json',
    'Get-Content p.json >$null', 'dir > NUL', 'Format-Table', 'LS', 'Get-FileHash p.json',
    "$ErrorActionPreference='Continue'; os-optics doctor; os-optics-kit cases list", "$base = 'C:\\Work Space'; Get-ChildItem $base -Recurse",
    'Get-ChildItem | ForEach-Object { $_.FullName }', 'os-optics doctor 2>&1 | Out-String', '$n = 5; gc p.json | Select-Object -First $n',
    'os-optics-lens info', "os-optics-lens.cmd search --where 'performance.efl > 10' | Out-String"]) {
    assert.equal(readOnlyCommand(command, { pwsh: true }), true, command)
  }
  for (const command of ["$env:PATH = 'C:\\x'; rg focal", '$x = os-optics project run p.json --out-dir r', '$x = (Remove-Item a)', '$x.Name = 1',
    '$x = "$(Remove-Item a)"', 'Get-ChildItem | ForEach-Object Delete', 'Get-ChildItem | ForEach-Object { $_.Delete() }',
    'Get-ChildItem | % { ri $_ }', 'Get-ChildItem | ForEach-Object -Process { $_.Name } -End { ri a }', "$p = 'x.exe'; & $p",
    'os-optics-lens project r1 --out p.json', 'os-optics-lens index build', 'os-optics-lens']) {
    assert.equal(readOnlyCommand(command, { pwsh: true }), false, command)
  }
  assert.equal(readOnlyCommand('os-optics-lens search --limit 5'), true)
  assert.equal(readOnlyCommand("$x='a'"), false, 'an assignment is read as one in PowerShell only')
  assert.equal(readOnlyCommand('Set-Content -Path project.json -Value "{}"', { pwsh: true }), false)
  assert.equal(readOnlyCommand('SET-CONTENT p.json x', { pwsh: true }), false)
  assert.equal(readOnlyCommand('New-Item -ItemType Directory runs', { pwsh: true }), false)
  assert.equal(readOnlyCommand('Get-Content a > b', { pwsh: true }), false)
})

test('the access listener: bound answers its folder, unbound and set pass through, a missing folder passes through', async () => {
  const ws = tmp()
  const h = host()
  const lead = h.addAgent('S-lead', ws)
  const helper = h.addAgent('S-helper', ws, 'S-lead')
  assert.equal(await h.ensure(lead), ws)
  const dir: string = (await h.design(lead, { action: 'new', title: 'Access', spec: '' })).binding.dir
  assert.equal(await h.ensure(lead), dir)
  assert.equal(await h.ensure(helper), dir, 'a helper inherits its lead\'s folder')
  assert.equal(await h.ensure(lead, null, '/elsewhere'), dir)
  // set (a path): untouched.
  assert.equal(await h.ensure(lead, join(ws, 'x'), join(ws, 'x')), join(ws, 'x'))
  assert.deepEqual(h.moves, [])
  // A Host move into a design working folder (a helper started in ensure(parent)) is followed by one back to the
  // workspace, so the workspace stays the helper's sandbox root; its tools still run in the folder.
  assert.equal(await h.ensure(helper, dir, dir), dir)
  assert.deepEqual(h.moves, [['S-helper', ws]])
  assert.equal(await h.ensure(helper), dir)
  // The designs folder itself, or a folder without the design store, is not a working folder.
  h.moves.length = 0
  await h.ensure(helper, join(ws, 'designs'), join(ws, 'designs'))
  const plain = tmp()
  mkdirSync(join(plain, 'designs', 'x'), { recursive: true })
  await h.ensure(helper, join(plain, 'designs', 'x'), join(plain, 'designs', 'x'))
  assert.deepEqual(h.moves, [])
  // A missing folder: the runtime's own answer.
  rmSync(dir, { recursive: true, force: true })
  assert.equal(await h.ensure(lead), ws)
  assert.equal(h.contextText(lead), '')
  assert.equal(h.context().name, FOLDER_CONTEXT)
  // The next bound write makes it again, then runs there.
  allowed(await h.call(lead, 'bash', { command: 'touch x' }))
  assert.ok(existsSync(dir))
  assert.equal(await h.ensure(lead), dir)
})

test('DESIGN_UNAVAILABLE: a regular file named designs refuses the first write; the file stays byte-identical, nothing registered', async () => {
  const ws = tmp()
  const h = host()
  const lead = h.addAgent('S-lead', ws)
  const bytes = Buffer.from('my notes about designs\n')
  writeFileSync(join(ws, 'designs'), bytes)
  for (const [name, args] of [['bash', { command: 'os-optics project run p.json --out-dir r' }], ['write', { file_path: 'project.json', content: '{}' }]] as const) {
    const reason = denied(await h.call(lead, name, args), 'DESIGN_UNAVAILABLE')
    assert.ok(reason.includes(`Move or rename the file ${join(ws, 'designs')}`) && reason.includes('nothing ran and no file was changed'), reason)
  }
  // The same call again: the same refusal (no loop, no fallback to the root).
  denied(await h.call(lead, 'bash', { command: 'python create_project.py' }), 'DESIGN_UNAVAILABLE')
  assert.deepEqual(readFileSync(join(ws, 'designs')), bytes)
  assert.equal(h.store.bindingFor('S-lead'), undefined)
  assert.deepEqual(listDesigns(ws), [])
  assert.deepEqual(existsSync(join(ws, '.os-optics', 'designs')) ? readdirSync(join(ws, '.os-optics', 'designs')) : [], [])
  assert.equal(existsSync(join(ws, 'project.json')), false)
  // Read-only lookups still run.
  allowed(await h.call(lead, 'bash', { command: 'cat designs' }))
  // A bound conversation whose folder went missing and cannot be made again: refused the same way.
  const ws2 = tmp()
  const h2 = host()
  const lead2 = h2.addAgent('S-lead', ws2)
  const dir: string = (await h2.design(lead2, { action: 'new', title: 'Gone', spec: '' })).binding.dir
  rmSync(join(ws2, 'designs'), { recursive: true, force: true })
  writeFileSync(join(ws2, 'designs'), 'x')
  const reason = denied(await h2.call(lead2, 'write', { file_path: 'project.json', content: '{}' }), 'DESIGN_UNAVAILABLE')
  assert.ok(reason.includes(join(ws2, 'designs')), reason)
  assert.equal(existsSync(dir), false)
  assert.equal(readFileSync(join(ws2, 'designs'), 'utf8'), 'x')
})

test('a project folder that is gone: the next write says so, makes nothing in its place, and goes on once it is back', async () => {
  const root = tmp()
  const ws = join(root, 'My 项目')
  mkdirSync(ws)
  const h = host()
  const lead = h.addAgent('S-lead', ws)
  const { binding } = await h.design(lead, { action: 'new', title: 'Expander', spec: '' })
  const status = async (): Promise<Record<string, any>> => (await h.post({ action: 'status', rootSessionId: 'S-lead' })).body
  assert.deepEqual([(await status()).lost, workspaceLost(h.store, ws)], [undefined, false])
  renameSync(ws, join(root, 'moved'))
  for (const inPlace of ['nothing', 'the empty folder a new conversation makes']) {
    if (inPlace !== 'nothing') mkdirSync(ws)
    for (const [name, args] of [['write', { file_path: 'project.json', content: '{}' }], ['bash', { command: 'touch x' }]] as const) {
      const reason = denied(await h.call(lead, name, args), 'DESIGN_UNAVAILABLE')
      assert.ok(reason.includes(`is not at ${ws}:`) && reason.includes('moved, renamed, deleted or replaced') && reason.includes('Nothing ran'), reason)
    }
    const said = await status()
    assert.deepEqual([said.lost, said.binding.design, said.design], [true, binding.design, undefined], inPlace)
    assert.equal(workspaceLost(h.store, ws), true)
    assert.deepEqual(existsSync(ws) ? readdirSync(ws) : [], [], inPlace)
  }
  // At its new place, a new conversation continues the requirement.
  const there = h.addAgent('S-there', join(root, 'moved'))
  const moved = await h.design(there, { action: 'continue', design: binding.design })
  assert.ok(moved.binding.dir.startsWith(join(root, 'moved', 'designs')), moved.binding.dir)
  allowed(await h.call(there, 'write', { file_path: 'project.json', content: '{}' }))
  rmSync(ws, { recursive: true })
  renameSync(join(root, 'moved'), ws)
  allowed(await h.call(lead, 'write', { file_path: 'project.json', content: '{}' }))
  const back = await status()
  assert.deepEqual([back.lost, back.design.title, workspaceLost(h.store, ws)], [undefined, 'Expander', false])
})

test('two conversations at once: separate folders; each is kept out of the other\'s', async () => {
  const ws = tmp()
  const h = host()
  const one = h.addAgent('S-one', ws)
  const two = h.addAgent('S-two', ws)
  const [a, b] = await Promise.all([h.design(one, { action: 'new', title: 'Same title', spec: '' }),
    h.design(two, { action: 'new', title: 'Same title', spec: '' })])
  assert.notEqual(a.binding.design, b.binding.design)
  assert.notEqual(a.binding.dir, b.binding.dir)
  allowed(await h.call(one, 'write', { file_path: join(a.binding.dir, 'project.json'), content: '{}' }))
  denied(await h.call(one, 'write', { file_path: join(b.binding.dir, 'project.json'), content: '{}' }), 'DESIGN_SCOPE')
  allowed(await h.call(two, 'bash', { command: 'true', workdir: b.binding.dir }))
  denied(await h.call(two, 'bash', { command: 'true', workdir: a.binding.dir }), 'DESIGN_SCOPE')
  // Two helpers of one conversation starting a solution of the same name at once: each gets its own (one keeps the
  // name, the other a suffix), each seeded once; neither is refused.
  const calls: SeedCall[] = []
  const h2 = host({ seed: fakeSeeder(calls) })
  const lead = h2.addAgent('S-lead', ws)
  const c = await h2.design(lead, { action: 'new', title: 'Third', spec: '' })
  nodeTree(designDir(ws, c.binding.design), 'abcdef12', undefined, 's1')
  const x = h2.addAgent('S-x', ws, 'S-lead')
  const y = h2.addAgent('S-y', ws, 'S-lead')
  const [vx, vy] = await Promise.all([h2.design(x, { action: 'variant', name: 'fast' }), h2.design(y, { action: 'variant', name: 'fast' })])
  assert.deepEqual([vx.ok, vy.ok], [true, true], JSON.stringify([vx, vy]))
  assert.deepEqual([vx.binding.variant, vy.binding.variant].sort(), ['fast', 'fast-2'])
  assert.notEqual(vx.binding.dir, vy.binding.dir)
  assert.equal(calls.length, 2)
})

test('reopen: a new plugin instance reads bindings.json (with dir) and gates the same folder', async () => {
  const ws = tmp()
  const data = tmp()
  const first = host({ data })
  const lead = first.addAgent('S-lead', ws)
  const dir = (await first.design(lead, { action: 'new', title: 'Reopened', spec: '' })).binding.dir
  assert.equal(JSON.parse(readFileSync(join(data, ...BINDINGS_FILE), 'utf8')).sessions['S-lead'].dir, dir)
  const second = host({ data })
  const again = second.addAgent('S-lead', ws)
  assert.equal(second.store.bindingFor('S-lead')?.dir, dir)
  allowed(await second.call(again, 'bash', { command: 'true', workdir: dir }))
  allowed(await second.call(again, 'bash', { command: 'true' }))
  denied(await second.call(again, 'bash', { command: 'true', workdir: ws }), 'DESIGN_SCOPE')
  // A stored folder outside its workspace is never used: it is computed again.
  const file = join(data, ...BINDINGS_FILE)
  const doc = JSON.parse(readFileSync(file, 'utf8'))
  doc.sessions['S-lead'].dir = '/elsewhere'
  writeFileSync(file, JSON.stringify(doc))
  assert.equal(new DesignBindings().configure({ dataDir: data }).bindingFor('S-lead')?.dir, dir)
  // So is one inside the workspace that is not this working copy's folder (the workspace itself, here).
  doc.sessions['S-lead'].dir = ws
  writeFileSync(file, JSON.stringify(doc))
  const third = host({ data })
  const lead3 = third.addAgent('S-lead', ws)
  denied(await third.call(lead3, 'write', { file_path: join(ws, 'project.json'), content: '{}' }), 'DESIGN_SCOPE')
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).sessions['S-lead'].dir, dir)
})

test('a round-8 binding without dir: the registration gets a workdir (other fields kept), the binding its dir (persisted), the folder is made', async () => {
  const ws = tmp()
  const data = tmp()
  const id = 'd-00000000beef'
  const round8 = { schema: 'os-optics.design', v: 1, id, title: 'Old portrait', spec: 'F/2', created_at: '2026-12-10T00:00:00.000Z',
    updated_at: '2026-12-11T00:00:00.000Z', created_by: { root: 'S-old' }, source: null, extra: { kept: true } }
  mkdirSync(designDir(ws, id), { recursive: true })
  writeFileSync(join(designDir(ws, id), 'design.json'), JSON.stringify(round8))
  nodeTree(designDir(ws, id), 'abcdef12', { project: { from: 'head' } })
  // The user already has a folder of that name.
  mkdirSync(join(ws, 'designs', designFolderName('Old portrait', id)), { recursive: true })
  mkdirSync(join(data, 'oso', 'designs'), { recursive: true })
  const binding: DesignBinding = { workspace: ws, design: id, origin: 'agent', bound_at: '2026-12-11T00:00:00.000Z' }
  writeFileSync(join(data, ...BINDINGS_FILE), JSON.stringify({ schema: 'os-optics.design-bindings', v: 1, sessions: { 'S-old': binding } }))
  const h = host({ data })
  const old = h.addAgent('S-old', ws)
  allowed(await h.call(old, 'read', { file_path: join(ws, 'x') }))
  const workdir = `designs/${designFolderName('Old portrait', id)}-2`
  const rewritten = JSON.parse(readFileSync(join(designDir(ws, id), 'design.json'), 'utf8'))
  assert.deepEqual(rewritten, { ...round8, workdir })
  // The binding names no solution (made before solutions): the baseline folder `main`, where it always was.
  const dir = join(ws, ...workdir.split('/'), 'main')
  assert.equal(JSON.parse(readFileSync(join(data, ...BINDINGS_FILE), 'utf8')).sessions['S-old'].dir, dir)
  assert.deepEqual(JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8')), { from: 'head' }, 'its HEAD version, best effort')
  denied(await h.call(old, 'bash', { command: 'true', workdir: ws }), 'DESIGN_SCOPE')
  allowed(await h.call(old, 'bash', { command: 'true' }))
  allowed(await h.call(old, 'bash', { command: 'true', workdir: dir }))
  // A round-8 design whose seeding cannot run starts empty (a warning), and stays usable.
  const id2 = 'd-00000000cafe'
  mkdirSync(designDir(ws, id2), { recursive: true })
  writeFileSync(join(designDir(ws, id2), 'design.json'), JSON.stringify({ ...round8, id: id2, title: 'Other' }))
  nodeTree(designDir(ws, id2), 'abcdef12')
  const h2 = host({ data: tmp(), seed: async () => ({ ok: false, message: 'no Kit' }) })
  const lead2 = h2.addAgent('S-new', ws)
  const continued = await h2.design(lead2, { action: 'continue', design: id2 })
  assert.equal(continued.ok, true, JSON.stringify(continued))
  assert.ok(existsSync(continued.binding.dir))
  assert.ok(h2.warnings.some(w => w.includes('no Kit')), h2.warnings.join('\n'))
})

test('take over: a later explicit continue of the same solution by another conversation stops the first one\'s writes until it continues back', async () => {
  const ws = tmp()
  const data = tmp()
  const h = host({ data })
  const a = h.addAgent('S-a', ws)
  const helper = h.addAgent('S-a-helper', ws, 'S-a')
  const b = h.addAgent('S-b', ws)
  const created = await h.design(a, { action: 'new', title: 'Shared', spec: '' })
  const id = created.binding.design
  const dir = created.binding.dir
  // The conversation's own helper never takes over its lead.
  allowed(await h.call(helper, 'bash', { command: 'true', workdir: dir }))
  assert.equal((await h.design(b, { action: 'continue', design: id })).binding.dir, dir)
  for (const agent of [a, helper]) {
    const reason = denied(await h.call(agent, 'bash', { command: 'true', workdir: dir }), 'DESIGN_TAKEN_OVER')
    assert.ok(reason.includes('S-b') && reason.includes('{"action":"solution","solution":"s1"}') && reason.includes(dir), reason)
    denied(await h.call(agent, 'write', { file_path: join(dir, 'p.json'), content: '' }), 'DESIGN_TAKEN_OVER')
    allowed(await h.call(agent, 'read', { file_path: join(dir, 'p.json') }))
  }
  allowed(await h.call(b, 'bash', { command: 'true', workdir: dir }))
  // Persisted: a reopened Host sees the same.
  const reopened = host({ data })
  const a2 = reopened.addAgent('S-a', ws)
  denied(await reopened.call(a2, 'bash', { command: 'true', workdir: dir }), 'DESIGN_TAKEN_OVER')
  // A's explicit continue takes it back; B is the one taken over now.
  const back = await h.design(a, { action: 'continue', design: id })
  assert.equal(back.ok, true)
  assert.ok(back.binding.bound_at > h.store.ownBinding('S-b')!.bound_at)
  allowed(await h.call(a, 'bash', { command: 'true', workdir: dir }))
  allowed(await h.call(helper, 'write', { file_path: join(dir, 'p.json'), content: '' }))
  denied(await h.call(b, 'bash', { command: 'true', workdir: dir }), 'DESIGN_TAKEN_OVER')
  // Another solution is not taken over: B's own new solution writes freely.
  const own = await h.design(b, { action: 'variant', name: 'mine' })
  allowed(await h.call(b, 'bash', { command: 'true', workdir: own.binding.dir }))
  allowed(await h.call(a, 'bash', { command: 'true', workdir: dir }))
  // An inherited copy (a rewind of A) never takes over.
  h.store.bind('S-rewind', { ...h.store.ownBinding('S-a')!, origin: 'inherited', bound_at: '2099-01-01T00:00:00.000Z' })
  allowed(await h.call(a, 'bash', { command: 'true', workdir: dir }))
  // A side conversation holding only an inherited copy of A's binding: its explicit continue is a binding of its own
  // (no silent second writer of the same folder), so it takes the working copy over from A.
  const side = h.addAgent('S-side', ws)
  h.store.bind('S-side', { ...h.store.ownBinding('S-a')!, origin: 'inherited', bound_at: '2000-01-01T00:00:00.000Z' })
  const sided = await h.design(side, { action: 'continue', design: id })
  assert.equal(sided.ok, true, JSON.stringify(sided))
  assert.notEqual(sided.binding.origin, 'inherited')
  assert.equal(sided.binding.dir, dir)
  allowed(await h.call(side, 'bash', { command: 'true', workdir: dir }))
  denied(await h.call(a, 'bash', { command: 'true', workdir: dir }), 'DESIGN_TAKEN_OVER')
})

test('two OS Optics (two data folders) in one project: the later one\'s continue stops the first one\'s writes, with a word, until it continues back', async () => {
  const ws = tmp()
  const one = host({ data: tmp() })
  const two = host({ data: tmp() })
  const a = one.addAgent('S-a', ws)
  const helper = one.addAgent('S-a-helper', ws, 'S-a')
  const b = two.addAgent('S-b', ws)
  const { design, dir } = (await one.design(a, { action: 'new', title: 'Shared', spec: '' })).binding
  const write = { file_path: join(dir, 'project.json'), content: '{}' }
  allowed(await one.call(a, 'write', write))
  assert.equal((await two.design(b, { action: 'continue', design })).binding.dir, dir)
  allowed(await two.call(b, 'write', write))
  for (const agent of [a, helper]) {
    assert.match(denied(await one.call(agent, 'write', write), 'DESIGN_TAKEN_OVER'), /Another conversation \(S-b, in another OS Optics with a data folder of its own\) took over/)
  }
  assert.equal(readFileSync(join(ws, '.os-optics', 'run', '.gitignore'), 'utf8'), '*\n') // never committed
  // A solution of its own is written freely, and leaves the other one's alone.
  const own = await one.design(a, { action: 'variant', name: 'mine' })
  allowed(await one.call(a, 'write', { file_path: join(own.binding.dir, 'project.json'), content: '{}' }))
  allowed(await two.call(b, 'write', write))
  // Taken back explicitly: the second one is told now.
  assert.equal((await one.design(a, { action: 'solution', solution: 's1' })).binding.dir, dir)
  allowed(await one.call(a, 'write', write))
  denied(await two.call(b, 'write', write), 'DESIGN_TAKEN_OVER')
  // An import that brings an older conversation's binding is no new writer: the second one is still told.
  one.store.bind('S-imported', { workspace: ws, design, variant: 's1', origin: 'agent', bound_at: '2020-01-01T00:00:00.000Z' })
  denied(await two.call(b, 'write', write), 'DESIGN_TAKEN_OVER')
  // The writer goes on in a solution of its own: the one it leaves is free again.
  assert.equal((await one.design(a, { action: 'solution', solution: 'mine' })).ok, true)
  allowed(await two.call(b, 'write', write))
})

test('a numerical job is bound like a write: registered first, in the solution folder, and refused after a takeover', async () => {
  const ws = tmp()
  const h = host({ data: tmp() })
  const a = h.addAgent('S-a', ws)
  const job = { kind: 'optics', command: ['solve', 'lens.json'] }
  // The first job of a workspace without requirements registers one before it runs.
  assert.equal(h.store.ownBinding('S-a'), undefined)
  allowed(await h.call(a, 'numerical_job', job))
  const { design, dir } = h.store.ownBinding('S-a')!
  assert.equal(await h.ensure(a), dir, 'the job\'s folder')
  assert.notEqual(dir, ws)
  denied(await h.call(a, 'numerical_job', { ...job, command: ['env', 'DSH_OSO_DESIGN_ID=x', 'solve'] }), 'DESIGN_ENV_RESERVED')
  // Another conversation in that workspace has to choose first: a program cannot run read-only as a shell command can.
  const b = h.addAgent('S-b', ws)
  denied(await h.call(b, 'numerical_job', job), 'REQUIREMENT_CHOICE')
  assert.equal((await h.design(b, { action: 'continue', design })).binding.dir, dir)
  // It took the solution over, so neither the first conversation nor its helper computes there any more.
  const helper = h.addAgent('S-a-helper', ws, 'S-a')
  for (const agent of [a, helper]) denied(await h.call(agent, 'numerical_job', job), 'DESIGN_TAKEN_OVER')
  allowed(await h.call(b, 'numerical_job', job))
})

test('realExisting resolves the links of the existing part only', () => {
  const ws = tmp()
  mkdirSync(join(ws, 'real', 'sub'), { recursive: true })
  symlinkSync(join(ws, 'real'), join(ws, 'link'), 'dir')
  const real = realExisting(join(ws, 'real'))
  assert.equal(realExisting(join(ws, 'link', 'sub', 'new', 'file.json')), join(real, 'sub', 'new', 'file.json'))
  assert.equal(realExisting(join(ws, 'missing', 'x')), join(realExisting(ws), 'missing', 'x'))
  // A dangling link is followed: a write through it lands outside.
  symlinkSync(join(ws, 'elsewhere', 'target.json'), join(ws, 'real', 'dangling.json'))
  assert.equal(realExisting(join(ws, 'link', 'dangling.json')), join(realExisting(ws), 'elsewhere', 'target.json'))
  assert.match(scopeViolation({ tool: 'write', args: { file_path: join(ws, 'link', 'dangling.json') }, dir: join(ws, 'real'), cwd: ws })!, /outside/)
  assert.equal(scopeViolation({ tool: 'write', args: { file_path: join(ws, 'link', 'sub', 'ok.json') }, dir: join(ws, 'real'), cwd: ws }), undefined)
})
