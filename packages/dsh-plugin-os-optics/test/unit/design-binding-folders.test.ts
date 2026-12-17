/**
 * Working folders of the design binding (round 9, Decision 1), on synthetic temporary workspaces and fake runtime
 * services: every working copy has its own folder (`designs/<folder>/main`, `.../variants/<v>`) fixed at registration,
 * created and seeded once by the Host (a fake seeder, and the real `kitSeeder` against a fake Kit Python that honours
 * the contract interface), with the workspace's `scripts/`/`schemas/` linked in; the tool gate keeps a bound Session's
 * shell calls and file writes inside it (`DESIGN_SCOPE`) and stops a conversation whose working copy another one took
 * over (`DESIGN_TAKEN_OVER`) until its own explicit `continue`; unbound Sessions behave as in round 8.
 */
import { afterEach, test } from 'node:test'
import assert from 'node:assert/strict'
import {
  chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  BINDINGS_FILE, DENIAL_INFO_NAME, DesignBindings, copyWorkingFiles, designDir, ensureLinks, freeWorkdir, insideFolder,
  installDesignBinding, kitSeeder, linkType, listDesigns, patchPaths, readDesign, realExisting, runAction, scopeViolation,
  writtenPaths, type ActionDeps, type ActionResult, type Caller, type DesignSeeder, type LinkMaker,
} from '../../src/design-binding.ts'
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
  let tool: any
  let route: any
  const agents = new Map<string, FakeAgent>()
  const store = new DesignBindings()
  const warnings: string[] = []
  const ctx = {
    logger: { warn: (m: string) => warnings.push(m), info: () => {} },
    get: (name: string): unknown => {
      if (name === 'agents') return { get: (id: string) => agents.get(id), list: () => [...agents.values()] }
      if (name === 'sessions') return { get: (id: string) => (agents.has(id) ? { header: agents.get(id)!.session.header } : undefined) }
      if (name === 'workingDirectory') return { get: (session: { header: { cwd?: string } }) => session.header.cwd }
      if (name === 'sessionQuery') {
        return { observeSession: async () => ({
          events: [{ type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: options.firstMessage ?? 'Design a 50 mm portrait lens' }] } }],
          [Symbol.dispose]() {},
        }) }
      }
      return undefined
    },
    on: (event: string, listener: Listener) => { if (event === 'tools/pre-execute') preExecute = listener },
    inject: (_names: string[], callback: (child: any) => void) => {
      callback({
        tools: { register: (def: unknown) => { tool = def; return () => {} } },
        connection: { fetch: { register: (r: unknown) => { route = r; return async () => {} } } },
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
  const post = async (body: unknown): Promise<{ status: number; body: any }> => {
    const response: Response = await route.fetch(new Request('http://x/', { method: 'POST', body: JSON.stringify(body) }))
    return { status: response.status, body: await response.json() }
  }
  return { store, agents, addAgent, call, design, post, warnings }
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
  assert.equal(a.dir, join(ws, ...ra.workdir!.split('/'), 'main'))
  assert.equal(b.dir, join(ws, ...rb.workdir!.split('/'), 'main'))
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
  const seed = kitSeeder(env, { platform: 'linux' })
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

test('a variant starts from its base node, the baseline stays byte-identical while the variant changes; never re-seeded', async () => {
  const ws = tmp()
  workspaceScripts(ws)
  const calls: SeedCall[] = []
  const store = new DesignBindings().configure({})
  const d = deps(store, fakeSeeder(calls))
  const a = ok(await runAction(d, lead('S-a', ws), { action: 'new', title: 'Expander', spec: '10x' }, 'agent')).binding!
  assert.equal(calls.length, 0, 'a new design starts empty')
  // The baseline's own work, committed as node abcdef12 (the node holds that version).
  writeFileSync(join(a.dir!, 'project.json'), '{"surfaces":[1,2]}\n')
  nodeTree(designDir(ws, a.design), 'abcdef12', { project: { surfaces: [1, 2] } })
  const original = readFileSync(join(a.dir!, 'project.json'))
  assert.ok(lstatSync(join(a.dir!, 'scripts')).isSymbolicLink())

  const wide = ok(await runAction(d, lead('S-a', ws), { action: 'variant', name: 'wide' }, 'agent')).binding!
  assert.equal(wide.dir, join(ws, ...readDesign(ws, a.design)!.workdir!.split('/'), 'variants', 'wide'))
  assert.equal(wide.base, 'abcdef12')
  assert.deepEqual(calls.map(c => [c.design, c.node]), [[a.design, 'abcdef12']])
  assert.deepEqual(JSON.parse(readFileSync(join(wide.dir!, 'project.json'), 'utf8')), { surfaces: [1, 2] })
  assert.ok(lstatSync(join(wide.dir!, 'scripts')).isSymbolicLink(), 'scripts/ linked into the variant too')
  assert.deepEqual(store.envOf(store.bindingFor('S-a'))[BINDING_ENV.dir], wide.dir)
  // Editing the variant leaves the baseline (and the node) byte-identical.
  writeFileSync(join(wide.dir!, 'project.json'), '{"surfaces":[1,2,3]}\n')
  assert.deepEqual(readFileSync(join(a.dir!, 'project.json')), original)
  // Binding the same working copy again (here a helper of another conversation): no re-seeding, the edit stays.
  ok(await runAction(d, lead('S-b', ws), { action: 'continue', design: a.design }, 'agent'))
  ok(await runAction(d, lead('S-b', ws), { action: 'variant', name: 'wide' }, 'agent'))
  assert.equal(calls.length, 1)
  assert.equal(readFileSync(join(wide.dir!, 'project.json'), 'utf8'), '{"surfaces":[1,2,3]}\n')
  // A variant of a design without nodes: a copy of the baseline's own files.
  const b = ok(await runAction(d, lead('S-c', ws), { action: 'new', title: 'Collimator', spec: '' }, 'agent')).binding!
  writeFileSync(join(b.dir!, 'notes.md'), 'n')
  mkdirSync(join(b.dir!, 'results'))
  const copy = ok(await runAction(d, lead('S-c', ws), { action: 'variant', name: 'wide' }, 'agent')).binding!
  assert.notEqual(copy.dir, wide.dir, 'the same variant name in two designs: two folders')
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
  nodeTree(designDir(ws, a.design), 'abcdef12')
  const failure = refused(await runAction(d, lead('S-a', ws), { action: 'variant', name: 'wide' }, 'agent'), 'UNAVAILABLE')
  assert.match(failure.error.message, /abcdef12.*NODE_NOT_FOUND: gone; nothing changed/)
  assert.deepEqual(store.bindingFor('S-a'), a)
  const variants = join(ws, ...readDesign(ws, a.design)!.workdir!.split('/'), 'variants')
  assert.equal(existsSync(variants), false)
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
  assert.match(derived.dir!, /designs\/faster-lens-[0-9a-f]{6}\/main$/)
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

test('gate: a bound Session runs shell calls only with a workdir in its folder and writes only inside it (links resolved)', async () => {
  const ws = tmp()
  workspaceScripts(ws)
  const h = host()
  const lead = h.addAgent('S-lead', ws)
  const helper = h.addAgent('S-helper', ws, 'S-lead')
  const created = await h.design(lead, { action: 'new', title: 'Portrait', spec: 'F/1.4' })
  const dir: string = created.binding.dir
  assert.ok(existsSync(dir))
  for (const agent of [lead, helper]) {
    let reason = denied(await h.call(agent, 'bash', { command: 'echo hi' }), 'DESIGN_SCOPE')
    assert.ok(reason.includes(dir) && reason.includes('workdir'), reason)
    reason = denied(await h.call(agent, 'bash', { command: 'os-optics-kit team status', workdir: ws, run_in_background: true }), 'DESIGN_SCOPE')
    assert.ok(reason.includes(dir), reason)
    denied(await h.call(agent, 'pwsh', { command: 'dir', workdir: join(dir, '..') }), 'DESIGN_SCOPE')
    denied(await h.call(agent, 'bash', { command: 'ls', workdir: join(dir, 'scripts') }), 'DESIGN_SCOPE')
    allowed(await h.call(agent, 'bash', { command: 'echo hi', workdir: dir }))
    allowed(await h.call(agent, 'bash', { command: 'echo hi', workdir: join(dir.slice(ws.length + 1), 'sub') }))
    allowed(await h.call(agent, 'write', { file_path: join(dir, 'project.json'), content: '{}' }))
    allowed(await h.call(agent, 'edit', { file_path: join(dir.slice(ws.length + 1), 'notes', 'n.md') }))
    reason = denied(await h.call(agent, 'write', { file_path: join(ws, 'project.json'), content: '{}' }), 'DESIGN_SCOPE')
    assert.ok(reason.includes(dir), reason)
    denied(await h.call(agent, 'write', { file_path: '/tmp/elsewhere.txt', content: '' }), 'DESIGN_SCOPE')
    reason = denied(await h.call(agent, 'write', { file_path: join(dir, 'scripts', 'evaluate.py'), content: '' }), 'DESIGN_SCOPE')
    assert.match(reason, /through a link/)
    denied(await h.call(agent, 'apply_patch', { input: `*** Begin Patch\n*** Update File: ${join(dir, 'p.json')}\n*** Move to: results/p.json\n@@\n-a\n+b\n*** End Patch` }), 'DESIGN_SCOPE')
    allowed(await h.call(agent, 'apply_patch', { input: `*** Begin Patch\n*** Add File: ${join(dir, 'a.json')}\n+{}\n*** End Patch` }))
    denied(await h.call(agent, 'str_replace_editor', { command: 'create', path: join(ws, 'x.md') }), 'DESIGN_SCOPE')
    allowed(await h.call(agent, 'str_replace_editor', { command: 'view', path: join(ws, 'x.md') }))
    // Reads, other tools and the design tool are never gated.
    allowed(await h.call(agent, 'read', { file_path: join(ws, 'project.json') }))
    allowed(await h.call(agent, 'todo_write', { todos: [] }))
    allowed(await h.call(agent, 'design', { action: 'current' }))
  }
  // Another listener's denial still stands for an in-scope call.
  assert.equal((await h.call(lead, 'bash', { command: 'x', workdir: dir }, { kind: 'deny', reason: 'other' })).reason, 'other')
  // The answers carry the folder; so does the shell environment.
  assert.equal((await h.design(lead, { action: 'current' })).binding.dir, dir)
  assert.equal((await h.post({ action: 'status', rootSessionId: 'S-lead' })).body.binding.dir, dir)
  assert.equal(h.store.envOf(h.store.bindingFor('S-helper'))[BINDING_ENV.dir], dir)
})

test('gate: an unbound conversation behaves as in round 8; its first design write registers and is denied once, naming the folder', async () => {
  const ws = tmp()
  const data = tmp()
  const h = host({ data, firstMessage: 'Design a laser beam expander 10x' })
  const lead = h.addAgent('S-lead', ws)
  for (const [name, args] of [['bash', { command: 'echo 什么是球差' }], ['bash', { command: 'ls' }], ['bash', { command: 'os-optics-kit node log' }],
    ['read', { file_path: join(ws, 'p.json') }], ['write', { file_path: '/tmp/elsewhere.txt', content: '' }]] as const) {
    allowed(await h.call(lead, name, args))
  }
  assert.equal(existsSync(join(ws, '.os-optics')), false)
  assert.equal(existsSync(join(ws, 'designs')), false)
  const reason = denied(await h.call(lead, 'bash', { command: 'os-optics-kit node commit p.json -m x' }), 'DESIGN_SCOPE')
  const record = listDesigns(ws)[0]!
  const dir = join(ws, ...record.workdir!.split('/'), 'main')
  assert.ok(reason.includes('registered design') && reason.includes(dir) && reason.includes('did not run'), reason)
  assert.equal(h.store.bindingFor('S-lead')?.dir, dir)
  assert.ok(existsSync(dir))
  allowed(await h.call(lead, 'bash', { command: 'os-optics-kit node commit p.json -m x', workdir: dir }))
  assert.equal(listDesigns(ws).length, 1)
  // An unbound first file write inside the folder it is about to get cannot exist yet: the write is denied once too.
  const other = h.addAgent('S-other', ws)
  const second = denied(await h.call(other, 'write', { file_path: join(ws, 'project.json'), content: '{}' }), 'DESIGN_SCOPE')
  assert.match(second, /registered design/)
  assert.equal(listDesigns(ws).length, 2)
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
  // Two helpers of one conversation taking the same variant name at once: one folder, seeded once.
  const calls: SeedCall[] = []
  const h2 = host({ seed: fakeSeeder(calls) })
  const lead = h2.addAgent('S-lead', ws)
  const c = await h2.design(lead, { action: 'new', title: 'Third', spec: '' })
  nodeTree(designDir(ws, c.binding.design), 'abcdef12')
  const x = h2.addAgent('S-x', ws, 'S-lead')
  const y = h2.addAgent('S-y', ws, 'S-lead')
  const [vx, vy] = await Promise.all([h2.design(x, { action: 'variant', name: 'fast' }), h2.design(y, { action: 'variant', name: 'fast' })])
  assert.equal(vx.binding.dir, vy.binding.dir)
  assert.equal(calls.length, 1)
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
  denied(await second.call(again, 'bash', { command: 'true' }), 'DESIGN_SCOPE')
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
  const dir = join(ws, ...workdir.split('/'), 'main')
  assert.equal(JSON.parse(readFileSync(join(data, ...BINDINGS_FILE), 'utf8')).sessions['S-old'].dir, dir)
  assert.deepEqual(JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8')), { from: 'head' }, 'its HEAD version, best effort')
  denied(await h.call(old, 'bash', { command: 'true' }), 'DESIGN_SCOPE')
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

test('take over: a later explicit continue of the same working copy by another conversation stops the first one\'s writes until it continues back', async () => {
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
    assert.ok(reason.includes('S-b') && reason.includes('continue') && reason.includes(dir), reason)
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
  // Another working copy is not taken over: B's own variant writes freely.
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
