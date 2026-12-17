import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  ADOPT_MODULE, KIT_PYTHON_ENV, installRunPublish, publishRequests, resolveKitPython, shellTokens, type PublishOutcome,
  type RunPublishOptions,
} from '../../src/run-publish.ts'

test('the Engine runs a command line wrote: --out-dir and the Project, resolved against the call\'s folder', () => {
  const at = '/w'
  const cases: [string, unknown[]][] = [
    ['os-optics project run deliverable/p.json --out-dir results/runs/a > results/runs/a.log',
     [{ runDir: '/w/results/runs/a', project: '/w/deliverable/p.json' }]],
    ['os-optics project run --progress json --out-dir=r1 p.json 2>&1 | tail -n 3', [{ runDir: '/w/r1', project: '/w/p.json' }]],
    ['cd sub && os-optics project run "my lens.json" --out-dir \'runs/my run\'', [{ runDir: '/w/sub/runs/my run', project: '/w/sub/my lens.json' }]],
    ['python -m os_optics project run p.json --out-dir /abs/r', [{ runDir: '/abs/r', project: '/w/p.json' }]],
    ['/opt/v/bin/python3 -s -P -m os_optics project run p.json --catalog c --out-dir r; echo done', [{ runDir: '/w/r', project: '/w/p.json' }]],
    ['OPENSCI_CATALOG_DIR=/c /opt/v/bin/os-optics project run p.json --out-dir r', [{ runDir: '/w/r', project: '/w/p.json' }]],
    ['os-optics project run a.json --out-dir ra && os-optics project run b.json --out-dir rb', [
      { runDir: '/w/ra', project: '/w/a.json' }, { runDir: '/w/rb', project: '/w/b.json' }]],
    // Nothing written, or not the Engine's run.
    ['os-optics project run p.json', []],
    ['os-optics project evaluate p.json --out-dir r', []],
    ['os-optics-kit live run p.json --out-dir r', []],
    ['echo os-optics project run p.json --out-dir r', []],
    ['python scripts/evaluate.py p.json --out-dir r', []],
    ['python -m os_optics_kit project run p.json --out-dir r', []],
  ]
  for (const [command, expected] of cases) assert.deepEqual(publishRequests(command, at), expected, command)
  // A Windows path keeps its backslashes; a quoted operator is a word.
  assert.deepEqual(shellTokens('os-optics project run C:\\w\\p.json "a;b"'), [
    { word: 'os-optics' }, { word: 'project' }, { word: 'run' }, { word: 'C:\\w\\p.json' }, { word: 'a;b' }])
})

test('the Kit\'s Python: the override, the venv beside the Kit, its script\'s interpreter, the packaged bundle\'s', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'oso-kitpy-'))
  const exe = (path: string, text = '#!/bin/sh\n') => { mkdirSync(join(path, '..'), { recursive: true }); writeFileSync(path, text, { mode: 0o755 }) }
  assert.deepEqual((await resolveKitPython({ env: { [KIT_PYTHON_ENV]: '/x/python', PATH: '' } }))?.file, '/x/python')
  assert.equal(await resolveKitPython({ env: { PATH: '' } }), undefined)
  // A venv: bin/os-optics-kit beside bin/python.
  exe(join(dir, 'venv/bin/os-optics-kit'))
  exe(join(dir, 'venv/bin/python'))
  assert.equal((await resolveKitPython({ env: { PATH: join(dir, 'venv/bin') } }))?.file, join(dir, 'venv/bin/python'))
  // A symlinked Kit: the Python of the folder the link points into.
  mkdirSync(join(dir, 'links'))
  symlinkSync(join(dir, 'venv/bin/os-optics-kit'), join(dir, 'links/os-optics-kit'))
  assert.equal((await resolveKitPython({ env: { PATH: join(dir, 'links') } }))?.file, join(dir, 'venv/bin/python'))
  // No sibling: the interpreter the console script names.
  exe(join(dir, 'lone/os-optics-kit'), `#!${join(dir, 'elsewhere/python3.12')}\n# -*- coding: utf-8 -*-\n`)
  assert.equal((await resolveKitPython({ env: { PATH: join(dir, 'lone') } }))?.file, join(dir, 'elsewhere/python3.12'))
  // The packaged app: the bundle's Python with its wrapper's flags, never a Kit on PATH.
  const root = join(dir, 'OS Optics (1)')
  exe(join(root, 'bin/os-optics-kit'))
  const posix = await resolveKitPython({ env: { OS_OPTICS_ROOT: root, PATH: join(dir, 'venv/bin') } })
  assert.equal(posix?.file, join(root, 'runtime/python/bin/python3'))
  assert.deepEqual(posix?.args, ['-s', '-P'])
  assert.deepEqual(posix?.unsetEnv, ['PYTHONHOME', 'PYTHONPATH'])
  const win = await resolveKitPython({ env: { OS_OPTICS_ROOT: 'C:\\OS Optics', PATH: '' }, platform: 'win32', exists: async () => true })
  assert.match(win!.file, /python\.exe$/)
  assert.deepEqual(win?.args, ['-s', '-P'])
})

// ---- the publisher, with a stand-in Kit Python that records what it was given

interface Recorded { argv: string[]; env: Record<string, string | undefined>; cwd: string }

function fakeKitPython(dir: string, answer = '{"status":"PUBLISHED","case":"p-abc123","attempt":1}', delayS = 0): string {
  const file = join(dir, 'fake-python')
  const log = join(dir, 'calls.jsonl')
  writeFileSync(file, [
    '#!/usr/bin/env node',
    "const { appendFileSync } = require('node:fs')",
    `appendFileSync(${JSON.stringify(log)}, JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd(), env: Object.fromEntries(Object.entries(process.env).filter(([k]) => k.startsWith('DSH_') || k.startsWith('PYTHON'))) }) + '\\n')`,
    `setTimeout(() => { process.stdout.write(${JSON.stringify(`${answer}\n`)}) }, ${delayS * 1000})`,
  ].join('\n'), { mode: 0o755 })
  chmodSync(file, 0o755)
  return file
}
const calls = (dir: string): Recorded[] => (existsSync(join(dir, 'calls.jsonl'))
  ? readFileSync(join(dir, 'calls.jsonl'), 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line) as Recorded) : [])

function publisherIn(options: Partial<RunPublishOptions> & { answer?: string; delayS?: number } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'oso-publish-'))
  const ws = join(dir, 'ws')
  mkdirSync(ws)
  const python = fakeKitPython(dir, options.answer, options.delayS)
  let listener: ((exec: unknown, result: unknown, next: () => Promise<unknown>) => Promise<unknown>) | undefined
  const outcomes: PublishOutcome[] = []
  const warnings: string[] = []
  const lead = { id: 'S-lead', session: { header: { id: 'S-lead', agentPreset: 'os-optics-lead' } }, ctx: {} }
  const helper = { id: 'S-h', session: { header: { id: 'S-h', origin: 'subagent', parentSession: 'S-lead', agentPreset: 'os-optics-commander' } }, ctx: {} }
  const sessions = new Map<string, unknown>([['S-lead', lead.session], ['S-h', helper.session]])
  const publisher = installRunPublish({
    get: (name: string) => (name === 'sessions' ? { get: (id: string) => sessions.get(id) } : undefined),
    on: (_event: string, l: any) => { listener = l },
    logger: { warn: (m: string) => { warnings.push(m) }, info: () => {} },
  } as never, {
    env: { [KIT_PYTHON_ENV]: python, PATH: process.env.PATH, DSH_SESSION_ID: 'S-stale', DSH_OSO_DESIGN_ID: 'd-stalestale00' },
    onPublished: (o) => { outcomes.push(o) },
    ...options,
  })
  const call = async (command: string, value: Record<string, unknown> = {}, agent: unknown = lead, isError = false) =>
    listener!({ name: 'bash', arguments: { command }, agent }, { isError, value: { cwd: ws, exitCode: 0, ...value } },
              async () => ({ kind: 'accept', marker: 'unchanged' }))
  return { dir, ws, python, publisher, call, outcomes, warnings, lead, helper }
}

test('a successful `os-optics project run --out-dir` is handed to the Kit\'s publisher with the caller\'s identity', async () => {
  const p = publisherIn()
  const decision = await p.call('os-optics project run deliverable/p.json --progress json --out-dir results/runs/a > results/runs/a.log')
  assert.deepEqual(decision, { kind: 'accept', marker: 'unchanged' }, 'the call\'s own decision, untouched')
  await p.publisher.idle()
  const [one, ...more] = calls(p.dir)
  assert.equal(more.length, 0)
  assert.deepEqual(one!.argv, ['-m', ADOPT_MODULE, join(p.ws, 'results/runs/a'), '--project', join(p.ws, 'deliverable/p.json')])
  assert.equal(one!.env.DSH_SESSION_ID, 'S-lead')
  assert.equal(one!.env.DSH_OSO_ROOT_SESSION_ID, 'S-lead')
  assert.equal(one!.env.DSH_OSO_PRESET, 'os-optics-lead')
  assert.equal(one!.env.DSH_OSO_DESIGN_ID, undefined, 'unbound: an inherited design id is cleared')
  assert.deepEqual(p.outcomes, [{ runDir: join(p.ws, 'results/runs/a'), answer: { status: 'PUBLISHED', case: 'p-abc123', attempt: 1 } }])
  // A helper's run: its own session, its conversation's root.
  await p.call('python -m os_optics project run p.json --out-dir r2', {}, p.helper)
  await p.publisher.idle()
  const helperCall = calls(p.dir)[1]!
  assert.equal(helperCall.env.DSH_SESSION_ID, 'S-h')
  assert.equal(helperCall.env.DSH_OSO_ROOT_SESSION_ID, 'S-lead')
  assert.equal(helperCall.env.DSH_OSO_PARENT_SESSION_ID, 'S-lead')
})

test('a bound conversation publishes into its design: the binding\'s variables, the design\'s workspace', async () => {
  const p = publisherIn({
    bindings: { bindingFor: id => (id === 'S-lead' ? { workspace: '/w', design: 'd-0123456789ab', variant: 'wide', base: 'n1', origin: 'agent', bound_at: 'x' } : undefined) },
  })
  await p.call('os-optics project run p.json --out-dir r', {}, p.helper)
  await p.publisher.idle()
  const one = calls(p.dir)[0]!
  assert.equal(one.env.DSH_OSO_DESIGN_ID, 'd-0123456789ab')
  assert.equal(one.env.DSH_OSO_DESIGN_WORKSPACE, '/w')
  assert.equal(one.env.DSH_OSO_DESIGN_VARIANT, 'wide')
  assert.equal(one.env.DSH_OSO_DESIGN_BASE, 'n1')
})

test('failed, cancelled, timed-out, background and run-less calls publish nothing', async () => {
  const p = publisherIn()
  await p.call('os-optics project run p.json --out-dir r', { exitCode: 1 })
  await p.call('os-optics project run p.json --out-dir r', { exitCode: null, aborted: true })
  await p.call('os-optics project run p.json --out-dir r', { exitCode: null, timedOut: true })
  await p.call('os-optics project run p.json --out-dir r', {}, p.lead, true)
  await p.call('os-optics project run p.json --out-dir r', { exitCode: undefined, jobId: 'j1' })
  await p.call('os-optics project run p.json')
  await p.call('os-optics project check p.json')
  await p.publisher.idle()
  assert.deepEqual(calls(p.dir), [])
})

test('publication never holds the call; one in flight per run directory; a slow Kit is abandoned, a refusal only logged', async () => {
  const slow = publisherIn({ delayS: 0.6 })
  const started = Date.now()
  await slow.call('os-optics project run p.json --out-dir r')
  await slow.call('os-optics project run p.json --out-dir r')
  await slow.call('os-optics project run p.json --out-dir ./r/')
  assert.ok(Date.now() - started < 400, 'the calls returned before the publisher answered')
  assert.deepEqual(slow.publisher.running, [join(slow.ws, 'r')])
  await slow.publisher.idle()
  assert.equal(calls(slow.dir).length, 1, 'at most one publication in flight per run directory')
  await slow.call('os-optics project run p.json --out-dir r')
  await slow.publisher.idle()
  assert.equal(calls(slow.dir).length, 2, 'a later run of the same folder is handed over again (the Kit dedupes)')
  const late = publisherIn({ delayS: 2, timeoutMs: 200 })
  await late.call('os-optics project run p.json --out-dir r')
  await late.publisher.idle()
  assert.match(String((late.outcomes[0] as { failed?: string }).failed), /exit|no answer/)
  const refused = publisherIn({ answer: '{"status":"SKIPPED","reason":"stale"}' })
  await refused.call('os-optics project run p.json --out-dir r')
  await refused.publisher.idle()
  assert.deepEqual(refused.outcomes.map(o => 'answer' in o && o.answer.status), ['SKIPPED'])
  const none = publisherIn({ env: { PATH: '' } })
  await none.call('os-optics project run p.json --out-dir r')
  await none.publisher.idle()
  assert.match(String((none.outcomes[0] as { failed?: string }).failed), /no Python of the OS Optics Kit/)
})
