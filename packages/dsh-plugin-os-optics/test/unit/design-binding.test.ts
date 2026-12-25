/**
 * The requirement binding on the Host (`design-binding.ts`): the store, lineage inheritance, the write gate with its
 * automatic registration, the `requirement` tool (alias `design`) and the route, on synthetic temporary workspaces and
 * fake runtime services. The owner's behaviour table: answer-only creates nothing; `new` is a new requirement even for
 * the same statement; one reliable match continues; a new solution leaves the one it started from untouched; derive
 * keeps provenance; show is read-only; an ambiguous continue binds nothing in either mode and gives the lead the
 * candidates (User-Directed: ask the user; Autonomous: pick the one the user means by its id, or start a new one). (The choice before the first write, the record's name and
 * statement, solutions through the Kit and the switch marker: `requirement-tree.test.ts`.)
 */
import { afterEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  BINDINGS_FILE, DENIAL_INFO_NAME, DesignBindings, TOOL_PARAMETERS, autoFields, autoRegister, clip, designDir,
  installDesignBinding, isDesignWrite, kitLogHead, listDesigns, matchDesigns, overridesBindingEnv, readDesign, runAction,
  type ActionDeps, type ActionRequest, type ActionResult, type Caller, type KitHeadRunner,
  legacyExists,
} from '../../src/design-binding.ts'
import {
  BINDING_ENV, DESIGN_BINDING_PATH, DESIGN_ID_PATTERN, REGISTERED_ID_PATTERN, TITLE_MAX, bindingEnv,
  parseDesignBindingRequest, type DesignBinding,
} from '../../src/design-binding-contract.ts'
import { hostCallEnv, type HeaderLike } from '../../src/identity-env.ts'
import type { DesignMode } from '../../src/policy.ts'
import { bindingVariables } from '../../src/team-observer.ts'
import { fakeSeeder } from '../fixtures/design-seed/fake.ts'

const roots: string[] = []
function tmp(): string {
  const dir = mkdtempSync(join(tmpdir(), 'oso-design-binding-'))
  roots.push(dir)
  return dir
}
afterEach(() => { while (roots.length > 0) rmSync(roots.pop()!, { recursive: true, force: true }) })

let counter = 0
function deps(store: DesignBindings, options: { mode?: DesignMode; running?: string[] } = {}): ActionDeps {
  return {
    store,
    mode: async () => options.mode ?? 'autonomous',
    now: () => new Date(Date.UTC(2026, 11, 17, 12, 0, counter++)),
    newId: () => `d-${(counter++).toString(16).padStart(12, '0')}`,
    running: () => options.running ?? [],
    seed: fakeSeeder(),
  }
}
const lead = (id: string, workspace: string): Caller => ({ id, header: { id }, root: id, workspace })
const ok = (result: ActionResult): Extract<ActionResult, { ok: true }> => {
  assert.equal(result.ok, true, JSON.stringify(result))
  return result as Extract<ActionResult, { ok: true }>
}
const refused = (result: ActionResult, code: string): Extract<ActionResult, { ok: false }> => {
  assert.equal(result.ok, false, JSON.stringify(result))
  const failure = result as Extract<ActionResult, { ok: false }>
  assert.equal(failure.error.code, code, JSON.stringify(result))
  return failure
}
const run = (d: ActionDeps, caller: Caller, request: ActionRequest, interactive?: boolean): Promise<ActionResult> =>
  runAction(d, caller, request, 'agent', interactive)

/** A design tree with HEAD on `main` at `node` (the Kit's ref files). */
function tree(dir: string, node: string, branch = 'main'): void {
  mkdirSync(join(dir, 'refs', 'heads'), { recursive: true })
  writeFileSync(join(dir, 'refs', 'HEAD'), `ref: refs/heads/${branch}\n`)
  writeFileSync(join(dir, 'refs', 'heads', branch), `${node}\n`)
  writeFileSync(join(dir, 'VERSION'), '{}\n')
  mkdirSync(join(dir, 'nodes'), { recursive: true })
  writeFileSync(join(dir, 'nodes', `${node}.json`), '{}\n')
}

// ------------------------------------------------------------------------------------------------ classification

test('file tools write the design only inside the workspace (relative paths from the working directory)', () => {
  const ws = '/w/ws'
  assert.equal(isDesignWrite('write', { file_path: '/w/ws/project.json', content: '{}' }, ws, ws), true)
  assert.equal(isDesignWrite('edit', { file_path: 'notes/plan.md' }, ws, ws), true)
  assert.equal(isDesignWrite('write', { file_path: '/tmp/scratch.txt' }, ws, ws), false)
  assert.equal(isDesignWrite('write', { file_path: '../other/p.json' }, ws, ws), false)
  assert.equal(isDesignWrite('str_replace_editor', { command: 'view', path: '/w/ws/p.json' }, ws, ws), false)
  assert.equal(isDesignWrite('str_replace_editor', { command: 'create', path: '/w/ws/p.json' }, ws, ws), true)
  assert.equal(isDesignWrite('apply_patch', { input: '*** Begin Patch\n*** Add File: lens/p.json\n+{}\n*** End Patch' }, ws, ws), true)
  assert.equal(isDesignWrite('apply_patch', { input: '*** Begin Patch\n*** Add File: /tmp/x\n+{}\n*** End Patch' }, ws, ws), false)
  assert.equal(isDesignWrite('read', { file_path: '/w/ws/p.json' }, ws, ws), false)
  assert.equal(isDesignWrite('write', { file_path: '/w/ws/p.json' }, undefined, undefined), false)
})

test('a command may read the binding variables but never set, export or clear them', () => {
  for (const command of [
    'DSH_OSO_DESIGN_ID=d-000000000001 os-optics-kit node commit p.json', 'export DSH_OSO_DESIGN_VARIANT=x',
    'unset DSH_OSO_DESIGN_ID; os-optics-kit node log', 'env -u DSH_OSO_DESIGN_WORKSPACE os-optics-kit team status',
    '$env:DSH_OSO_DESIGN_ID = "d-1"', '$env:DSH_OSO_DESIGN_ID += "x"', '${env:DSH_OSO_DESIGN_ID}="d-1"', 'Remove-Item Env:DSH_OSO_DESIGN_ID', 'Set-Item env:\\DSH_OSO_DESIGN_ID d-1', 'declare -x DSH_OSO_DESIGN_BASE',
  ]) assert.equal(overridesBindingEnv(command), true, command)
  for (const command of [
    'echo "$DSH_OSO_DESIGN_ID"', 'test "$DSH_OSO_DESIGN_VARIANT" = wide', '[ $DSH_OSO_DESIGN_ID = d-1 ]',
    'echo ${DSH_OSO_DESIGN_WORKSPACE}', 'printenv DSH_OSO_DESIGN_ID', 'export PATH=$PATH:/x; echo $DSH_OSO_DESIGN_ID',
    '$env:DSH_OSO_DESIGN_DIR', 'cd $env:DSH_OSO_DESIGN_DIR; ls', 'echo "${env:DSH_OSO_DESIGN_ID}: ok"', 'if ($env:DSH_OSO_DESIGN_ID -eq "d-1") { ls }',
  ]) assert.equal(overridesBindingEnv(command), false, command)
})

test('titles and matches: clipped titles, one id or exact title wins, words match title and spec together', () => {
  assert.equal([...clip('x'.repeat(200), TITLE_MAX)].length, TITLE_MAX)
  assert.equal(clip('  50 mm\n  F/1.4  ', 60), '50 mm F/1.4')
  assert.equal(autoFields('设计一个 50 mm F1.4 人像镜头', new Date()).title, '设计一个 50 mm F1.4 人像镜头')
  assert.match(autoFields(undefined, new Date(Date.UTC(2026, 0, 2, 3, 4))).title, /^Requirement 2026-01-02 03:04$/)
  const rec = (id: string, title: string, spec: string) => ({ schema: 'os-optics.design' as const, v: 1 as const, id, title, spec,
    created_at: '', updated_at: '', created_by: { root: 'r' }, source: null })
  const records = [rec('d-1', '50 mm portrait lens', 'f=50 F/1.4'), rec('d-2', '50 mm macro lens', 'f=50 F/2.8'), rec('d-3', 'Laser expander', '10x')]
  assert.deepEqual(matchDesigns(records, 'd-3').map(r => r.id), ['d-3'])
  assert.deepEqual(matchDesigns(records, '50 MM Portrait Lens').map(r => r.id), ['d-1'])
  assert.deepEqual(matchDesigns(records, 'portrait').map(r => r.id), ['d-1'])
  assert.deepEqual(matchDesigns(records, '50 mm').map(r => r.id), ['d-1', 'd-2'])
  assert.deepEqual(matchDesigns(records, 'telescope'), [])
  assert.deepEqual(matchDesigns(records, '  '), [])
})

test('the binding environment and the route request grammar', () => {
  const b: DesignBinding = { workspace: '/w', design: 'd-000000000001', variant: 'wide', base: 'abcdef12', origin: 'agent', bound_at: 't' }
  assert.deepEqual(bindingEnv(undefined), {})
  assert.deepEqual(bindingEnv(b, { design: 'd-000000000009', node: 'abcdef12' }), {
    [BINDING_ENV.design]: 'd-000000000001', [BINDING_ENV.workspace]: '/w', [BINDING_ENV.variant]: 'wide',
    [BINDING_ENV.base]: 'abcdef12', [BINDING_ENV.source]: 'd-000000000009@abcdef12',
  })
  assert.equal(bindingEnv(b, { legacy: true })[BINDING_ENV.source], undefined)
  // gate-and-binding-1: a binding stored before solutions names none; the Host calls it `main`, and so does every
  // command it runs (else the Kit would write whichever branch HEAD names, and the one-writer check compares nothing).
  const { variant: _none, base: _base, ...legacy } = b
  assert.deepEqual(bindingEnv(legacy), { [BINDING_ENV.design]: 'd-000000000001', [BINDING_ENV.workspace]: '/w', [BINDING_ENV.variant]: 'main' })
  assert.deepEqual(bindingEnv({ ...legacy, variant: '' }), bindingEnv(legacy))
  assert.deepEqual(bindingVariables(legacy), { [BINDING_ENV.design]: 'd-000000000001', [BINDING_ENV.workspace]: '/w', [BINDING_ENV.variant]: 'main' })
  assert.equal(bindingVariables(b)[BINDING_ENV.variant], 'wide')
  assert.deepEqual(parseDesignBindingRequest({ action: 'new', rootSessionId: 'S', title: 'T', spec: 'x' }),
    { action: 'new', rootSessionId: 'S', title: 'T', spec: 'x' })
  for (const body of [null, [], { action: 'drop', rootSessionId: 'S' }, { action: 'list' }, { action: 'list', rootSessionId: '' },
    { action: 'new', rootSessionId: 'S', title: 3 }]) assert.equal(parseDesignBindingRequest(body), undefined, JSON.stringify(body))
  assert.ok(DESIGN_ID_PATTERN.test('d-0123456789ab') && REGISTERED_ID_PATTERN.test('d-0123456789ab'))
  assert.deepEqual(kitLogHead('{"status":"COMPLETED","nodes":[{"node_id":"abcdef12","message":"m","t":"2026"},{"node_id":"00aa11"}]}'),
    { node_id: 'abcdef12', message: 'm', t: '2026', nodes: 2 })
  assert.equal(kitLogHead('not json'), undefined)
})

// ------------------------------------------------------------------------------------------------ the store

test('bindings persist atomically in the data folder; without one they live in memory only', () => {
  const data = tmp()
  const store = new DesignBindings().configure({ dataDir: data })
  const binding: DesignBinding = { workspace: '/w/ws', design: 'd-000000000001', origin: 'agent', bound_at: 't' }
  store.bind('S-lead', binding)
  const file = join(data, ...BINDINGS_FILE)
  const doc = JSON.parse(readFileSync(file, 'utf8'))
  assert.equal(doc.schema, 'os-optics.design-bindings')
  assert.deepEqual(doc.sessions['S-lead'], binding)
  assert.deepEqual(readdirSync(join(data, 'oso', 'designs')), ['bindings.json'])
  assert.deepEqual(new DesignBindings().configure({ dataDir: data }).bindingFor('S-lead'), binding)
  const memory = new DesignBindings().configure({})
  memory.bind('S', binding)
  assert.deepEqual(memory.bindingFor('S'), binding)
  // An unreadable file is kept aside, never silently lost.
  writeFileSync(file, 'garbage')
  const warnings: string[] = []
  const fresh = new DesignBindings().configure({ dataDir: data, warn: m => warnings.push(m) })
  assert.equal(fresh.bindingFor('S-lead'), undefined)
  assert.equal(readFileSync(`${file}.unreadable`, 'utf8'), 'garbage')
  assert.equal(warnings.length, 1)
})

test('two Hosts on one data folder (a headless run beside the workbench) keep each other\'s bindings', async () => {
  const data = tmp()
  const at = (minute: number, design = 'd-000000000001'): DesignBinding => ({ workspace: '/w/ws', design, origin: 'agent',
    bound_at: `2026-12-17T12:0${minute}:00.000Z` })
  const workbench = new DesignBindings().configure({ dataDir: data })
  workbench.bind('S-web', at(0))
  workbench.hold('S-held', { root: 'S-held', before: null })
  const headless = new DesignBindings().configure({ dataDir: data })
  workbench.bind('S-web-2', at(1, 'd-000000000002'))
  headless.bind('S-task', at(2, 'd-000000000003'))
  headless.noteChoice('S-choice', { refusals: 1, mode: 'autonomous' })
  workbench.release('S-held')
  workbench.bind('S-web-3', at(3, 'd-000000000004'))
  headless.keepOwnMode('S-own')
  const restarted = new DesignBindings().configure({ dataDir: data })
  for (const store of [workbench, headless, restarted]) {
    assert.deepEqual([...store.entries()].map(([id]) => id).sort(), ['S-task', 'S-web', 'S-web-2', 'S-web-3'])
  }
  assert.equal(restarted.lastSolution('S-task', '/w/ws', 'd-000000000003'), 'main')
  assert.deepEqual(restarted.choiceOf('S-choice'), { refusals: 1, mode: 'autonomous' })
  assert.deepEqual(restarted.heldSessions(), [])
  assert.equal(restarted.ownModeOf('S-own'), true)
  // The headless run continues the workbench's solution: the workbench knows it at its next write.
  assert.equal(await workbench.takenOver('S-web'), undefined)
  headless.bind('S-task', at(4))
  assert.equal((await workbench.takenOver('S-web'))?.root, 'S-task')
  // A conversation bound again in the other Host: the later binding counts in both.
  headless.bind('S-web', at(5, 'd-000000000002'))
  workbench.bind('S-web-3', at(6, 'd-000000000004'))
  for (const store of [workbench, headless]) assert.equal(new Map(store.entries()).get('S-web')?.design, 'd-000000000002')
})

test('lineage: a helper follows its lead (and its solution); rewind copies, side keeps the requirement and solution; cold Sessions through stat', async () => {
  const headers: Record<string, HeaderLike> = {
    'S-lead': { id: 'S-lead' },
    'S-cmd': { id: 'S-cmd', origin: 'subagent', parentSession: 'S-lead' },
    'S-staff': { id: 'S-staff', origin: 'subagent', parentSession: 'S-cmd' },
    'S-rw': { id: 'S-rw', origin: 'rewind', parentSession: 'S-lead' },
    'S-side': { id: 'S-side', origin: 'side', parentSession: 'S-lead' },
    'S-rw2': { id: 'S-rw2', origin: 'rewind', parentSession: 'S-rw' },
  }
  const live = new Set(['S-staff'])
  const store = new DesignBindings().configure({
    header: id => (live.has(id) ? headers[id] : undefined),
    stat: async id => headers[id],
  })
  const bound: DesignBinding = { workspace: '/w', design: 'd-000000000001', variant: 'wide', base: 'abcdef12', origin: 'user', bound_at: 't' }
  store.bind('S-lead', bound)
  // Cold parents: the synchronous answer needs the walk first.
  assert.equal(store.bindingFor('S-staff'), undefined)
  assert.deepEqual(await store.ensureBinding({ id: 'S-staff', session: { header: headers['S-staff']! } }), bound)
  assert.equal(store.rootOf('S-staff'), 'S-lead')
  assert.ok(store.descendsFrom('S-staff', 'S-cmd') && !store.descendsFrom('S-cmd', 'S-staff'))
  const rewind = await store.ensureBinding({ id: 'S-rw', session: { header: headers['S-rw']! } })
  assert.deepEqual({ ...rewind, bound_at: 't' }, { ...bound, origin: 'inherited' })
  const side = await store.ensureBinding({ id: 'S-side', session: { header: headers['S-side']! } })
  assert.equal(side?.design, 'd-000000000001')
  assert.equal(side?.variant, 'wide')
  assert.equal(side?.base, undefined)
  assert.equal(side?.origin, 'inherited')
  assert.equal((await store.ensureBinding({ id: 'S-rw2', session: { header: headers['S-rw2']! } }))?.design, 'd-000000000001')
  // A helper's own variant binds that helper (and its own helpers) only.
  store.bind('S-cmd', { ...bound, variant: 'narrow' })
  assert.equal(store.bindingFor('S-staff')?.variant, 'narrow')
  assert.equal(store.bindingFor('S-lead')?.variant, 'wide')
  // An unrelated conversation stays unbound.
  assert.equal(await store.ensureBinding({ id: 'S-x', session: { header: { id: 'S-x' } } }), undefined)
})

// ------------------------------------------------------------------------------------------------ actions

test('new: a new design per request, even for the same spec; the same request again before any write is the same design', async () => {
  const ws = tmp()
  const store = new DesignBindings().configure({})
  const d = deps(store)
  const first = ok(await run(d, lead('S-a', ws), { action: 'new', title: '50 mm portrait', spec: 'f=50 F/1.4' }))
  const id = first.binding!.design
  assert.match(id, /^d-[0-9a-f]{12}$/)
  const record = readDesign(ws, id)!
  assert.deepEqual({ title: record.title, spec: record.spec, root: record.created_by.root, source: record.source },
    { title: '50 mm portrait', spec: 'f=50 F/1.4', root: 'S-a', source: null })
  assert.deepEqual([record.name, record.requirement], ['50 mm portrait', 'f=50 F/1.4'])
  assert.equal(store.bindingFor('S-a')?.origin, 'agent')
  assert.equal(first.binding!.variant, 's1', 'a new requirement starts on its first solution')
  // A retried call: same design.
  const again = ok(await run(d, lead('S-a', ws), { action: 'new', title: ' 50 MM portrait ', spec: 'f=50  F/1.4' }))
  assert.equal(again.binding!.design, id)
  assert.equal(again.reused, true)
  // Another conversation with the same spec: its own design.
  const other = ok(await run(d, lead('S-b', ws), { action: 'new', title: '50 mm portrait', spec: 'f=50 F/1.4' }))
  assert.notEqual(other.binding!.design, id)
  // After the design was written to: a new one.
  mkdirSync(join(designDir(ws, id), 'team'), { recursive: true })
  const later = ok(await run(d, lead('S-a', ws), { action: 'new', title: '50 mm portrait', spec: 'f=50 F/1.4' }))
  assert.notEqual(later.binding!.design, id)
  assert.equal(listDesigns(ws).length, 3)
  refused(await run(d, lead('S-a', ws), { action: 'new', title: '  ' }), 'DESIGN_INVALID')
})

test('continue: one reliable match binds it; ambiguous binds nothing and returns the candidates (User-Directed: ask; Autonomous: pick by id or start a new one)', async () => {
  const ws = tmp()
  const store = new DesignBindings().configure({})
  const setup = deps(store)
  const a = ok(await run(setup, lead('S-1', ws), { action: 'new', title: '50 mm portrait lens', spec: 'F/1.4' })).binding!.design
  const b = ok(await run(setup, lead('S-2', ws), { action: 'new', title: '50 mm macro lens', spec: 'F/2.8' })).binding!.design
  const before = [a, b].map(id => readFileSync(join(designDir(ws, id), 'design.json'), 'utf8'))

  const one = ok(await run(setup, lead('S-3', ws), { action: 'continue', query: 'portrait' }))
  assert.equal(one.binding!.design, a)
  assert.equal(ok(await run(setup, lead('S-4', ws), { action: 'continue', design: b })).binding!.design, b)
  refused(await run(setup, lead('S-4', ws), { action: 'continue', design: 'd-ffffffffffff' }), 'DESIGN_NOT_FOUND')
  refused(await run(setup, lead('S-4', ws), { action: 'continue', query: 'telescope' }), 'DESIGN_NOT_FOUND')
  refused(await run(setup, lead('S-4', ws), { action: 'continue' }), 'DESIGN_INVALID')
  refused(await run(setup, lead('S-4', ws), { action: 'continue', design: 'legacy' }), 'DESIGN_INVALID')

  const asked = refused(await run(deps(store, { mode: 'user-directed' }), lead('S-5', ws), { action: 'continue', query: '50 mm' }), 'DESIGN_AMBIGUOUS')
  assert.deepEqual(asked.candidates!.map(c => c.id).sort(), [a, b].sort())
  assert.deepEqual(asked.choices!.at(-1), 'new')
  assert.equal(asked.error.message, '2 requirements match; nothing was bound or changed. Ask the user which one to continue, or whether to start a new requirement, then call '
    + '`requirement` {"action":"continue","requirement":"<id from the list>"} or `requirement` {"action":"new","name":"<short name, at most 60 characters>","statement":"<what is to be designed, in the user\'s words, with its numbers and units>"}')
  assert.equal(store.bindingFor('S-5'), undefined)

  // Autonomous: nobody can be asked, but the choice is still the lead's, never the runtime's. Nothing is created or
  // bound; the lead gets the candidates (id, name, statement, status, last activity) and the exact calls.
  const autonomous = deps(store, { mode: 'autonomous' })
  const alone = refused(await run(autonomous, lead('S-6', ws), { action: 'continue', query: '50 mm' }), 'DESIGN_AMBIGUOUS')
  assert.deepEqual(alone.candidates!.map(c => c.id).sort(), [a, b].sort())
  assert.ok(alone.candidates!.every(c => c.title !== '' && c.status === 'idle' && c.updated_at !== ''), JSON.stringify(alone.candidates))
  assert.deepEqual(alone.choices!.at(-1), 'new')
  assert.equal(alone.error.message, '2 requirements match; nothing was bound or changed. Nobody can be asked now: pick the one the user means from the candidates by its id and call '
    + '`requirement` {"action":"continue","requirement":"<id from the list>"}, or, if the user means none of them, start a new one: '
    + '`requirement` {"action":"new","name":"<short name, at most 60 characters>","statement":"<what is to be designed, in the user\'s words, with its numbers and units>"}')
  assert.equal(store.bindingFor('S-6'), undefined)
  assert.equal(listDesigns(ws).length, 2, 'no requirement was started')
  // A bound conversation is not moved by it.
  refused(await run(autonomous, lead('S-1', ws), { action: 'continue', query: '50 mm' }), 'DESIGN_AMBIGUOUS')
  assert.equal(store.bindingFor('S-1')?.design, a)
  // The lead then continues the one the user means by its id.
  assert.equal(ok(await run(autonomous, lead('S-6', ws), { action: 'continue', requirement: b })).binding!.design, b)
  assert.deepEqual([a, b].map(id => readFileSync(join(designDir(ws, id), 'design.json'), 'utf8')), before)
  assert.equal(store.bindingFor('S-1')?.design, a)
  assert.equal(store.bindingFor('S-2')?.design, b)
  assert.equal(listDesigns(ws).length, 2)
})

test('a binding that appears while another is prepared is never overwritten: the last resort yields to it, a later bind is refused, the folder made for it goes', async () => {
  const ws = tmp()
  const store = new DesignBindings().configure({})
  const d = deps(store)
  const a = ok(await run(d, lead('S-1', ws), { action: 'new', title: 'Expander', spec: '2x' })).binding!
  const b = ok(await run(d, lead('S-2', ws), { action: 'new', title: 'Isolator', spec: '30 dB' })).binding!
  const folders = (): string[] => readdirSync(join(ws, 'designs')).sort()
  const made = folders()
  // Bound while the last resort read the first message: that binding is returned, nothing is registered.
  const chosen: DesignBinding = { ...a, origin: 'user', bound_at: 'meanwhile' }
  const yielded = await autoRegister(d, lead('S-3', ws), async () => { store.bind('S-3', chosen); return 'Design a telescope' })
  assert.deepEqual(yielded, chosen)
  assert.deepEqual([listDesigns(ws).length, folders()], [2, made])
  // Bound while the last resort's folder was made: that binding stays, the folder goes, the registration is not written.
  const prepare = store.prepare.bind(store)
  store.prepare = (async (binding, options) => {
    const done = await prepare(binding, options)
    if (binding.design !== a.design) store.bind('S-4', chosen)
    return done
  }) as typeof store.prepare
  const kept = await autoRegister(d, lead('S-4', ws), async () => 'Design a telescope')
  assert.deepEqual(kept, chosen)
  assert.deepEqual(store.bindingFor('S-4'), chosen)
  assert.deepEqual([listDesigns(ws).length, folders()], [2, made], 'no registration and no folder of the yielded requirement')
  // The other way round: the runtime bound the conversation while the person's continue prepared its folder. The
  // person's call changes nothing and says so (the route answers it 409).
  const auto: DesignBinding = { ...b, origin: 'auto', bound_at: 'meanwhile' }
  store.prepare = (async (binding, options) => {
    const done = await prepare(binding, options)
    store.bind('S-5', auto)
    return done
  }) as typeof store.prepare
  const late = refused(await runAction(d, lead('S-5', ws), { action: 'continue', requirement: a.design }, 'user', true), 'CHOICE_SETTLED')
  assert.equal(late.error.message, `while this call ran, the runtime bound this conversation to requirement ${b.design}, solution s1; this call changed nothing. `
    + 'Work there, or call again to move the conversation')
  assert.deepEqual(store.bindingFor('S-5'), auto)
  // A `new` or a `derive` that loses leaves neither a requirement nor a folder behind.
  for (const [i, request] of [{ action: 'new', name: 'Telescope', statement: '200 mm F/8' }, { action: 'derive', source: a.design, name: 'Faster' }].entries()) {
    store.prepare = (async (binding, options) => {
      const done = await prepare(binding, options)
      store.bind(`S-late-${i}`, auto)
      return done
    }) as typeof store.prepare
    refused(await runAction(d, lead(`S-late-${i}`, ws), request as ActionRequest, 'user', true), 'CHOICE_SETTLED')
  }
  assert.deepEqual([listDesigns(ws).map(r => r.id).sort(), folders()], [[a.design, b.design].sort(), made])
  // Nor does a `new` whose folder cannot be made; the same call works once it can.
  store.prepare = (async () => { throw new Error('simulated: the disk is full') }) as typeof store.prepare
  refused(await run(d, lead('S-6', ws), { action: 'new', name: 'Telescope', statement: '200 mm F/8' }), 'UNAVAILABLE')
  assert.deepEqual([listDesigns(ws).length, store.bindingFor('S-6')], [2, undefined])
  store.prepare = prepare
  assert.equal(ok(await run(d, lead('S-6', ws), { action: 'new', name: 'Telescope', statement: '200 mm F/8' })).reused, undefined)
})

test('variant (the earlier name of solution): a new solution of the bound requirement from the newest node of the current one', async () => {
  const ws = tmp()
  const store = new DesignBindings().configure({ header: id => (id === 'S-helper' ? { id, origin: 'subagent', parentSession: 'S-lead' } : undefined) })
  const d = deps(store)
  refused(await run(d, lead('S-lead', ws), { action: 'variant' }), 'DESIGN_NOT_FOUND')
  const id = ok(await run(d, lead('S-lead', ws), { action: 'new', title: 'Expander', spec: '10x' })).binding!.design
  tree(designDir(ws, id), 'abcdef1234', 's1')
  const record = readFileSync(join(designDir(ws, id), 'design.json'), 'utf8')
  const variant = ok(await run(d, lead('S-lead', ws), { action: 'variant', name: 'wide' })).binding!
  assert.deepEqual({ design: variant.design, variant: variant.variant, base: variant.base }, { design: id, variant: 'wide', base: 'abcdef1234' })
  assert.equal(readFileSync(join(designDir(ws, id), 'design.json'), 'utf8'), record)
  assert.equal(readFileSync(join(designDir(ws, id), 'refs', 'heads', 's1'), 'utf8'), 'abcdef1234\n')
  refused(await run(d, lead('S-lead', ws), { action: 'variant', name: 'variants' }), 'DESIGN_INVALID')
  refused(await run(d, lead('S-lead', ws), { action: 'variant', name: 'Bad Name' }), 'DESIGN_INVALID')
  refused(await run(d, lead('S-lead', ws), { action: 'variant', base: 'not-a-node' }), 'DESIGN_INVALID')
  const named = ok(await run(d, lead('S-lead', ws), { action: 'variant' })).binding!
  assert.match(named.variant!, /^s[0-9]+$/)
  assert.notEqual(named.variant, 's1')
  // A helper's solution binds that helper only.
  const helper: Caller = { id: 'S-helper', header: { id: 'S-helper', origin: 'subagent', parentSession: 'S-lead' }, root: 'S-lead', workspace: ws }
  const own = ok(await run(d, helper, { action: 'variant', name: 'narrow', base: 'abcdef1234' })).binding!
  assert.equal(own.variant, 'narrow')
  assert.equal(store.bindingFor('S-lead')?.variant, named.variant)
})

test('derive: a new design with its source (a design and node, or legacy history); the environment names a design source only', async () => {
  const ws = tmp()
  const store = new DesignBindings().configure({})
  const d = deps(store)
  const src = ok(await run(d, lead('S-1', ws), { action: 'new', title: 'Base lens', spec: 'f=50' })).binding!.design
  tree(designDir(ws, src), 'abcdef12')
  const derived = ok(await run(d, lead('S-2', ws), { action: 'derive', source: `${src}@abcdef12`, title: 'Faster lens' }))
  const record = readDesign(ws, derived.binding!.design)!
  assert.deepEqual(record.source, { design: src, node: 'abcdef12' })
  assert.equal(record.spec, 'f=50')
  assert.equal(store.envOf(store.bindingFor('S-2'))[BINDING_ENV.source], `${src}@abcdef12`)
  refused(await run(d, lead('S-3', ws), { action: 'derive', source: 'legacy', title: 'Old' }), 'DESIGN_NOT_FOUND')
  // An empty workspace tree (the launcher creates one for a project's Viewer) is no history either.
  mkdirSync(join(ws, '.os-optics', 'refs', 'heads'), { recursive: true })
  writeFileSync(join(ws, '.os-optics', 'VERSION'), '{}\n')
  assert.equal(legacyExists(ws), false)
  refused(await run(d, lead('S-3', ws), { action: 'derive', source: 'legacy', title: 'Old' }), 'DESIGN_NOT_FOUND')
  tree(join(ws, '.os-optics'), 'abcdef12')
  const legacy = ok(await run(d, lead('S-3', ws), { action: 'derive', source: 'legacy', title: 'From history' }))
  assert.deepEqual(readDesign(ws, legacy.binding!.design)!.source, { legacy: true })
  assert.equal(store.envOf(store.bindingFor('S-3'))[BINDING_ENV.source], undefined)
  refused(await run(d, lead('S-4', ws), { action: 'derive', source: 'd-ffffffffffff', title: 'x' }), 'DESIGN_NOT_FOUND')
  refused(await run(d, lead('S-4', ws), { action: 'derive', source: src }), 'DESIGN_INVALID')
  refused(await run(d, lead('S-4', ws), { action: 'derive', source: `${src}@zz`, title: 'x' }), 'DESIGN_INVALID')
})

test('show and list are read-only: metadata, the head node (the Kit only for that very node), and the historical row', async () => {
  const ws = tmp()
  const store = new DesignBindings().configure({})
  const d = deps(store)
  const mine = ok(await run(d, lead('S-1', ws), { action: 'new', title: 'Mine', spec: 'a' })).binding!
  const theirs = ok(await run(d, lead('S-2', ws), { action: 'new', title: 'Theirs', spec: 'b' })).binding!.design
  tree(designDir(ws, theirs), 'abcdef12')
  const calls: { workspace: string; design?: string }[] = []
  const withKit: ActionDeps = { ...d, kitHead: async (workspace, binding) => {
    calls.push({ workspace, ...(binding === undefined ? {} : { design: binding.design }) })
    return { node_id: binding === undefined ? '999999' : 'abcdef12', message: 'first', t: '2026-12-17', nodes: 3 }
  } }
  const shown = ok(await run(withKit, lead('S-1', ws), { action: 'show', design: theirs }))
  assert.deepEqual(shown.head, { node_id: 'abcdef12', branch: 'main', message: 'first', t: '2026-12-17', nodes: 3 })
  assert.equal(shown.design!.title, 'Theirs')
  assert.deepEqual(store.bindingFor('S-1'), mine)
  assert.deepEqual(calls, [{ workspace: ws, design: theirs }])
  // A Kit that answers for another tree is ignored (the files' head stands).
  tree(join(ws, '.os-optics'), '123456')
  const history = ok(await run(withKit, lead('S-1', ws), { action: 'show', design: 'legacy' }))
  assert.deepEqual(history.head, { node_id: '123456', branch: 'main' })
  assert.equal(history.design!.status, 'historical')
  refused(await run(d, lead('S-1', ws), { action: 'show', design: 'd-ffffffffffff' }), 'DESIGN_NOT_FOUND')

  const listed = ok(await run(deps(store, { running: ['S-2'] }), lead('S-1', ws), { action: 'list' }))
  assert.deepEqual(listed.designs!.map(r => [r.title, r.status]), [['Theirs', 'active'], ['Mine', 'idle'], ['History (read-only)', 'historical']])
  mkdirSync(join(ws, 'deliverable'))
  writeFileSync(join(ws, 'deliverable', 'outcome.json'), JSON.stringify({ design: mine.design, status: 'DELIVERED' }))
  assert.equal(ok(await run(d, lead('S-1', ws), { action: 'current' })).design!.status, 'delivered')
  assert.deepEqual(store.bindingFor('S-1'), mine)
  assert.equal(ok(await run(d, lead('S-9', ws), { action: 'current' })).binding, null)
})

test('busy: a helper never rebinds its conversation, and nobody rebinds while one of its helpers runs', async () => {
  const ws = tmp()
  const store = new DesignBindings().configure({ header: id => (id === 'S-h' ? { id, origin: 'subagent', parentSession: 'S-lead' } : undefined) })
  const id = ok(await run(deps(store), lead('S-lead', ws), { action: 'new', title: 'A', spec: '' })).binding!.design
  const helper: Caller = { id: 'S-h', header: { id: 'S-h', origin: 'subagent', parentSession: 'S-lead' }, root: 'S-lead', workspace: ws }
  for (const request of [{ action: 'new', title: 'B' }, { action: 'continue', design: id }, { action: 'derive', source: id, title: 'C' }] as ActionRequest[]) {
    refused(await run(deps(store), helper, request), 'DESIGN_BUSY')
    refused(await run(deps(store, { running: ['S-lead', 'S-h'] }), lead('S-lead', ws), request), 'DESIGN_BUSY')
  }
  refused(await run(deps(store, { running: ['S-lead', 'S-h'] }), lead('S-lead', ws), { action: 'variant', name: 'x' }), 'DESIGN_BUSY')
  // The calling lead's own running turn is not "busy".
  ok(await run(deps(store, { running: ['S-lead'] }), lead('S-lead', ws), { action: 'new', title: 'B' }))
  assert.equal(listDesigns(ws).length, 2)
})

test('a helper\'s variant never outlives its conversation\'s design: new, continue, derive and a cold reload all move it', async () => {
  const ws = tmp()
  const data = tmp()
  const helperHeader = { id: 'S-h', origin: 'subagent', parentSession: 'S-lead' }
  const header = (id: string): HeaderLike | undefined => (id === 'S-h' ? helperHeader : id === 'S-lead' ? { id } : undefined)
  const store = new DesignBindings().configure({ dataDir: data, header })
  const helper: Caller = { id: 'S-h', header: helperHeader, root: 'S-lead', workspace: ws }
  const a = ok(await run(deps(store), lead('S-lead', ws), { action: 'new', title: 'A 45 mm', spec: '' })).binding!.design
  const takeVariant = async (): Promise<void> => {
    ok(await run(deps(store), helper, { action: 'variant', name: 'wide' }))
    assert.equal(store.bindingFor('S-h')?.variant, 'wide')
  }
  await takeVariant()
  // The idle helper's lead moves the conversation: the helper follows it, on the lead's solution.
  const b = ok(await run(deps(store), lead('S-lead', ws), { action: 'new', title: 'B 50 mm', spec: '' })).binding!.design
  assert.notEqual(b, a)
  assert.equal(store.bindingFor('S-h')?.design, b)
  assert.equal(store.bindingFor('S-h')?.variant, 's1')
  assert.equal(store.ownBinding('S-h'), undefined)
  assert.equal(store.envOf(store.bindingFor('S-h')).DSH_OSO_DESIGN_ID, b)
  await takeVariant()
  ok(await run(deps(store), lead('S-lead', ws), { action: 'continue', design: a }))
  assert.deepEqual([store.bindingFor('S-h')?.design, store.bindingFor('S-h')?.variant], [a, 's1'])
  await takeVariant()
  const c = ok(await run(deps(store), lead('S-lead', ws), { action: 'derive', source: a, title: 'C' })).binding!.design
  assert.deepEqual([store.bindingFor('S-h')?.design, store.bindingFor('S-h')?.variant], [c, 's1'])
  // A solution of the requirement the conversation is on stays (the lead's own new solution changes nothing for it).
  await takeVariant()
  ok(await run(deps(store), lead('S-lead', ws), { action: 'variant', name: 'fast' }))
  assert.deepEqual([store.bindingFor('S-h')?.design, store.bindingFor('S-h')?.variant], [c, 'wide'])
  // A stale helper binding read back from the file (the lead moved while the helper's parent was not known): ignored.
  const file = join(data, ...BINDINGS_FILE)
  const doc = JSON.parse(readFileSync(file, 'utf8'))
  doc.sessions['S-h'] = { ...doc.sessions['S-h'], design: a }
  writeFileSync(file, JSON.stringify(doc))
  const cold = new DesignBindings().configure({ dataDir: data, header })
  assert.equal(cold.ownBinding('S-h')?.design, a)
  assert.deepEqual([cold.bindingFor('S-h')?.design, cold.bindingFor('S-h')?.variant], [c, 'fast'])
})

// ------------------------------------------------------------------------------------------------ Host wiring

type Listener = (exec: any, next: () => Promise<any>) => Promise<any>
interface FakeAgent { id: string; status: string; session: { header: HeaderLike & { cwd?: string } } }

function host(options: { data?: string; mode?: DesignMode; firstMessage?: string; kitLog?: KitHeadRunner } = {}) {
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
          events: [{ type: 'user/message', data: { source: { kind: 'os-optics-team-checkpoint' }, content: [{ type: 'text', text: 'notice' }] } },
                   { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: options.firstMessage ?? 'Design a 50 mm F/1.4 portrait lens for full frame with low distortion please' }] } }],
          [Symbol.dispose]() {},
        }) }
      }
      return undefined
    },
    on: (event: string, listener: Listener) => { if (event === 'tools/pre-execute') preExecute = listener },
    inject: (names: string[], callback: (child: any) => void) => {
      callback({
        tools: { register: (def: unknown) => { tool = def; return () => {} } },
        connection: { fetch: { register: (r: unknown) => { route = r; return async () => {} } } },
        effect: (execute: () => () => void) => { execute() },
      })
      void names
    },
  }
  installDesignBinding(ctx as never, options.data === undefined ? {} : { OS_OPTICS_DATA_DIR: options.data },
    { store, mode: async () => options.mode ?? 'autonomous', ...(options.kitLog === undefined ? {} : { kitLog: options.kitLog }) })
  const addAgent = (id: string, cwd: string, parent?: string, status = 'running'): FakeAgent => {
    const agent: FakeAgent = { id, status, session: { header: { id, cwd, ...(parent === undefined ? {} : { origin: 'subagent', parentSession: parent }) } } }
    agents.set(id, agent)
    return agent
  }
  const call = async (agent: FakeAgent, name: string, args: unknown, decision: any = { kind: 'allow' }): Promise<any> =>
    preExecute!({ name, arguments: Object.freeze(args), agent }, async () => decision)
  const post = async (body: unknown): Promise<{ status: number; body: any }> => {
    const response: Response = await route.fetch(new Request('http://x/', { method: 'POST', body: JSON.stringify(body) }))
    return { status: response.status, body: await response.json() }
  }
  return { store, agents, addAgent, call, post, tool: () => tool, route: () => route, warnings }
}

test('gate: answer-only work creates nothing; the first design write registers a new design and binds the conversation', async () => {
  const ws = tmp()
  const data = tmp()
  const h = host({ data })
  const lead = h.addAgent('S-lead', ws)
  const helper = h.addAgent('S-helper', ws, 'S-lead')
  for (const [name, args] of [['bash', { command: 'echo 什么是球差' }], ['bash', { command: 'os-optics-kit node log' }],
    ['read', { file_path: join(ws, 'p.json') }], ['write', { file_path: '/tmp/elsewhere.txt', content: '' }]] as const) {
    assert.deepEqual(await h.call(lead, name, args), { kind: 'allow' })
  }
  assert.equal(existsSync(join(ws, '.os-optics')), false)
  assert.equal(h.store.bindingFor('S-lead'), undefined)
  // A later listener's denial: nothing registered.
  assert.equal((await h.call(lead, 'bash', { command: 'os-optics-kit node commit p.json' }, { kind: 'deny', reason: 'no' })).kind, 'deny')
  assert.equal(existsSync(join(ws, '.os-optics')), false)
  // The helper's first write (concurrently twice): one new design, bound to the conversation's lead.
  await Promise.all([h.call(helper, 'bash', { command: 'os-optics-kit node commit p.json' }),
    h.call(lead, 'write', { file_path: join(ws, 'project.json'), content: '{}' })])
  const designs = listDesigns(ws)
  assert.equal(designs.length, 1)
  const record = designs[0]!
  assert.match(record.id, REGISTERED_ID_PATTERN)
  assert.equal(record.title, clip('Design a 50 mm F/1.4 portrait lens for full frame with low distortion please', TITLE_MAX))
  assert.equal(record.created_by.root, 'S-lead')
  assert.equal(h.store.ownBinding('S-lead')?.origin, 'auto')
  assert.equal(h.store.ownBinding('S-helper'), undefined)
  assert.equal(h.store.bindingFor('S-helper')?.design, record.id)
  assert.equal(JSON.parse(readFileSync(join(data, ...BINDINGS_FILE), 'utf8')).sessions['S-lead'].design, record.id)
  // Host-run Kit calls of the lead and the helper carry it.
  assert.equal(hostCallEnv({}, { header: { id: 'S-helper', origin: 'subagent', parentSession: 'S-lead' }, root: 'S-lead' }).DSH_OSO_DESIGN_ID, record.id)
  // A bound conversation's next writes register nothing more.
  await h.call(lead, 'bash', { command: 'os-optics project run p.json --out-dir runs/b' })
  assert.equal(listDesigns(ws).length, 1)
})

test('gate: a command that sets a binding variable itself is denied, bound or not', async () => {
  const h = host()
  const lead = h.addAgent('S-lead', tmp())
  const decision = await h.call(lead, 'bash', { command: 'DSH_OSO_DESIGN_ID=d-000000000001 os-optics-kit node commit p.json' })
  assert.equal(decision.kind, 'deny')
  assert.equal(decision.info.name, DENIAL_INFO_NAME)
  assert.equal(decision.info.code, 'DESIGN_ENV_RESERVED')
  assert.equal(h.store.bindingFor('S-lead'), undefined)
})

test('the requirement tool: schema, an agent-only call, and actions through the store', async () => {
  const ws = tmp()
  const h = host()
  const def = h.tool()
  assert.equal(def.name, 'requirement')
  assert.deepEqual(def.parameters, TOOL_PARAMETERS)
  assert.deepEqual(def.output.schema, {})
  assert.deepEqual(def.output.render({}, { ok: true }), [{ type: 'text', text: '{"ok":true}' }])
  const lead = h.addAgent('S-lead', ws)
  assert.equal((await def.execute({ action: 'current' }, {})).error.code, 'NOT_A_CONVERSATION')
  assert.equal((await def.execute({ action: 'drop' }, { agent: lead })).error.code, 'DESIGN_INVALID')
  const created = await def.execute({ action: 'new', title: 'Lens', spec: 'f=50' }, { agent: lead })
  assert.equal(created.ok, true)
  assert.equal(h.store.bindingFor('S-lead')?.design, created.binding.design)
  assert.equal(h.store.bindingFor('S-lead')?.origin, 'agent')
})

test('the route: status, list, new, continue, variant, derive; busy while the conversation works; helpers refused', async () => {
  const ws = tmp()
  const h = host()
  assert.equal(h.route().path, DESIGN_BINDING_PATH)
  h.addAgent('S-lead', ws, undefined, 'idle')
  h.addAgent('S-helper', ws, 'S-lead', 'idle')
  assert.equal((await h.post({ action: 'nope', rootSessionId: 'S-lead' })).status, 400)
  assert.equal((await h.post({ action: 'status', rootSessionId: 'S-missing' })).status, 404)
  const helper = await h.post({ action: 'status', rootSessionId: 'S-helper' })
  assert.deepEqual([helper.status, helper.body.error.code], [400, 'NOT_A_CONVERSATION'])
  const empty = await h.post({ action: 'status', rootSessionId: 'S-lead' })
  assert.deepEqual([empty.status, empty.body.kind, empty.body.binding], [200, 'status', undefined])
  const created = await h.post({ action: 'new', rootSessionId: 'S-lead', title: 'Portrait', spec: 'F/1.4' })
  assert.equal(created.status, 200)
  assert.equal(created.body.binding.origin, 'user')
  assert.equal(created.body.design.title, 'Portrait')
  const id = created.body.binding.design
  const variant = await h.post({ action: 'variant', rootSessionId: 'S-lead', variant: 'wide' })
  assert.equal(variant.body.binding.variant, 'wide')
  const derived = await h.post({ action: 'derive', rootSessionId: 'S-lead', design: id, title: 'Faster' })
  assert.deepEqual(derived.body.design.source, { design: id })
  const listed = await h.post({ action: 'list', rootSessionId: 'S-lead' })
  assert.deepEqual(listed.body.designs.map((r: { title: string }) => r.title).sort(), ['Faster', 'Portrait'])
  const back = await h.post({ action: 'continue', rootSessionId: 'S-lead', design: id })
  assert.equal(back.body.binding.design, id)
  const missing = await h.post({ action: 'continue', rootSessionId: 'S-lead', design: 'd-ffffffffffff' })
  assert.deepEqual([missing.status, missing.body.error.code], [404, 'DESIGN_NOT_FOUND'])
  // While the conversation works (its lead or a helper in a turn): no change, status still answers.
  h.agents.get('S-helper')!.status = 'running'
  const busy = await h.post({ action: 'new', rootSessionId: 'S-lead', title: 'Other' })
  assert.deepEqual([busy.status, busy.body.error.code], [409, 'DESIGN_BUSY'])
  assert.equal((await h.post({ action: 'status', rootSessionId: 'S-lead' })).body.binding.design, id)
  h.agents.get('S-helper')!.status = 'idle'
  h.agents.get('S-lead')!.status = 'running'
  assert.equal((await h.post({ action: 'continue', rootSessionId: 'S-lead', design: id })).status, 409)
  h.agents.get('S-lead')!.status = 'idle'
  // A helper that took a variant follows the conversation when the user moves it to another design.
  const helperDef = h.tool()
  const taken = await helperDef.execute({ action: 'variant', name: 'helper-v' }, { agent: h.agents.get('S-helper') })
  assert.equal(taken.ok, true, JSON.stringify(taken))
  assert.deepEqual([h.store.bindingFor('S-helper')?.design, h.store.bindingFor('S-helper')?.variant], [id, 'helper-v'])
  const moved = await h.post({ action: 'new', rootSessionId: 'S-lead', title: 'Another' })
  assert.equal(moved.status, 200)
  assert.notEqual(moved.body.binding.design, id)
  assert.deepEqual([h.store.bindingFor('S-helper')?.design, h.store.bindingFor('S-helper')?.variant], [moved.body.binding.design, 's1'])
  assert.equal(hostCallEnv({}, { header: { id: 'S-helper', origin: 'subagent', parentSession: 'S-lead' }, root: 'S-lead' }).DSH_OSO_DESIGN_ID,
    moved.body.binding.design)
})

test('ensureDesign: Host-started design work registers the conversation\'s design once, as the gate would', async () => {
  const ws = tmp()
  const h = host({ firstMessage: 'Laser beam expander 10x' })
  h.addAgent('S-lead', ws)
  const helper = h.addAgent('S-helper', ws, 'S-lead')
  const [a, b] = await Promise.all([h.store.ensureDesign(helper), h.store.ensureDesign(helper)])
  assert.equal(a?.design, b?.design)
  assert.equal(h.store.ownBinding('S-lead')?.design, a?.design)
  assert.deepEqual(listDesigns(ws).map(r => r.title), ['Laser beam expander 10x'])
  assert.equal((await h.store.ensureDesign(helper))?.design, a?.design)
  // Without the Host wiring nothing is registered.
  assert.equal(await new DesignBindings().configure({}).ensureDesign({ id: 'S', session: { header: { id: 'S' } } }), undefined)
})

test('show runs the Kit with the caller\'s identity and the SHOWN design\'s binding (none for history), never rebinding', async () => {
  const ws = tmp()
  const seen: NodeJS.ProcessEnv[] = []
  const h = host({ kitLog: async (_workspace, env) => {
    seen.push(env)
    return { exit: 0, stdout: JSON.stringify({ status: 'COMPLETED', nodes: [{ node_id: env.DSH_OSO_DESIGN_ID === undefined ? '123456' : 'abcdef12', message: 'm' }] }) }
  } })
  const lead = h.addAgent('S-lead', ws)
  const def = h.tool()
  const mine = (await def.execute({ action: 'new', title: 'Mine' }, { agent: lead })).binding.design
  const other = h.addAgent('S-other', ws)
  const theirs = (await def.execute({ action: 'new', title: 'Theirs' }, { agent: other })).binding.design
  tree(designDir(ws, theirs), 'abcdef12')
  tree(join(ws, '.os-optics'), '123456')
  const shown = await def.execute({ action: 'show', design: theirs }, { agent: lead })
  assert.deepEqual(shown.head, { node_id: 'abcdef12', branch: 'main', message: 'm', nodes: 1 })
  const history = await def.execute({ action: 'show', design: 'legacy' }, { agent: lead })
  assert.deepEqual(history.head, { node_id: '123456', branch: 'main', message: 'm', nodes: 1 })
  assert.equal(seen[0]!.DSH_OSO_DESIGN_ID, theirs)
  assert.equal(seen[0]!.DSH_OSO_ROOT_SESSION_ID, 'S-lead')
  assert.equal(seen[1]!.DSH_OSO_DESIGN_ID, undefined)
  assert.equal(h.store.bindingFor('S-lead')?.design, mine)
})
