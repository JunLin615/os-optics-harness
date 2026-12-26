/**
 * Automatic publication of an ordinary Engine run (os-optics-agent#31, Host side) with the REAL Engine: the agent's
 * shell call is a real `os-optics project run P.json --out-dir D` (its result as the bash tool reports it), and the Host
 * hands D to the Kit's publisher found the way the packaged app or a venv finds it (the Python beside the Kit on PATH).
 *
 * With a Kit that has the publisher (`os_optics_kit.live.adopt`, round-8 K2; `PYTHONPATH=<os-optics-kit r8-k2>/tools`)
 * the real one runs: the run is PUBLISHED once, a second hand-over is ALREADY, a run made stale by an edit is
 * SKIPPED, and nothing is handed over for a failed call. Without it a stand-in Python records what the Host gave it.
 * The whole call (pre-execute capture, the real Engine, post-execute): a completed run whose target is missed (exit 1)
 * is handed over; the same under `--status-contract aggregate`, and a real error against a folder holding an earlier
 * valid run, are not.
 * Skipped without `OS_OPTICS_KIT_BIN_DIR` (a folder holding `os-optics` and `os-optics-kit`).
 *
 * Then, always: the pinned runtime with the product composition and a stand-in Engine, for runs that outlive their shell
 * call (on Windows, through PowerShell, with a stand-in Kit module on a real Python).
 *
 * The agent's shell is the platform's own: `bash`, or PowerShell on Windows.
 */
import { after, before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { ADOPT_MODULE, KIT_PYTHON_ENV, installRunPublish, resolveKitPython, type PublishOutcome } from '../../src/run-publish.ts'
import { DESIGN_STOP_PATH } from '../../src/design-stop-contract.ts'
import { LEAD_PRESET } from '../../src/policy.ts'
import { pluginTarball } from '../support/plugin-tarball.ts'
import { either, SHELL, WINDOWS } from '../support/agent-shell.ts'
import { kitProgram } from '../support/kit-bin.ts'
// @ts-expect-error -- plain ESM fixture without declarations
import { scriptMarker } from '../fixtures/mock-model/server.mjs'
// @ts-expect-error -- plain ESM harness without declarations
import { startWorkbenchRuntime } from '../harness/runtime.mjs'

const BIN = process.env.OS_OPTICS_KIT_BIN_DIR ?? ''

describe('run publication with the real Engine', { timeout: 300_000, skip: BIN === '' ? 'set OS_OPTICS_KIT_BIN_DIR to a folder holding os-optics and os-optics-kit' : false }, () => {
  function setup() {
    const root = mkdtempSync(join(tmpdir(), 'oso-run-publish-'))
    const ws = join(root, 'ws')
    const home = join(root, 'home')
    mkdirSync(ws)
    mkdirSync(home)
    const env: NodeJS.ProcessEnv = {}
    for (const [key, value] of Object.entries(process.env)) if (!key.startsWith('DSH_') && key !== KIT_PYTHON_ENV) env[key] = value
    Object.assign(env, { HOME: home, PATH: [BIN, process.env.PATH ?? ''].join(delimiter), OS_OPTICS_KIT_LIVE_CHANNEL: join(ws, '.os-optics', 'live') })
    writeFileSync(join(ws, 'p.json'), execFileSync(kitProgram(BIN, 'os-optics'), ['project', 'example'], { env, encoding: 'utf8' }))
    return { root, ws, env }
  }
  /** The agent's own shell call: the real Engine run, and the bash tool's result for it. */
  function engineRun(ws: string, env: NodeJS.ProcessEnv, out: string): { command: string; value: Record<string, unknown> } {
    const args = ['project', 'run', 'p.json', '--progress', 'none', '--out-dir', out]
    const done = spawnSync(kitProgram(BIN, 'os-optics'), args, { cwd: ws, env, encoding: 'utf8' })
    return { command: `os-optics ${args.join(' ')} > ${out}.log`, value: { cwd: ws, exitCode: done.status, stdout: { text: '' } } }
  }
  function host(env: NodeJS.ProcessEnv, ws?: string) {
    let listener: any
    let before: any
    const outcomes: PublishOutcome[] = []
    const lead = { id: 'S-lead', session: { header: { id: 'S-lead', agentPreset: 'os-optics-lead' } }, ctx: {} }
    const publisher = installRunPublish({ get: (name: string) => (name === 'workingDirectory' && ws !== undefined ? { get: () => ws } : undefined),
                                          on: (e: string, l: unknown) => { if (e === 'tools/pre-execute') before = l; else listener = l } } as never,
      { env, onPublished: (o) => { outcomes.push(o) } })
    const after = async (command: string, value: Record<string, unknown>) => {
      await listener({ name: SHELL, arguments: { command }, agent: lead }, { isError: false, value }, async () => ({ kind: 'accept' }))
      await publisher.idle()
      return outcomes.at(-1)
    }
    /** The whole call: pre-execute, the real Engine with `args` in `ws`, post-execute with its exit code. */
    let n = 0
    const whole = async (args: string[]) => {
      const exec = { name: SHELL, callId: `c${++n}`, arguments: { command: `os-optics ${args.map(a => (a.includes(' ') ? `"${a}"` : a)).join(' ')}` }, agent: lead }
      await before(exec, async () => ({ kind: 'allow' }))
      const done = spawnSync(kitProgram(BIN, 'os-optics'), args, { cwd: ws, env, encoding: 'utf8' })
      const count = outcomes.length
      await listener(exec, { isError: false, value: { cwd: ws, exitCode: done.status, stdout: { text: '' } } }, async () => ({ kind: 'accept' }))
      await publisher.idle()
      return { exit: done.status, published: outcomes.slice(count) }
    }
    return { after, whole, outcomes }
  }

  test('a successful ordinary run is handed to the Kit\'s publisher, once per run, never for a failed call', async () => {
    const { ws, env } = setup()
    const python = await resolveKitPython({ env })
    assert.ok(python !== undefined, 'the Python beside the Kit on PATH')
    const real = spawnSync(python.file, ['-c', `import ${ADOPT_MODULE}`], { env }).status === 0
    const recorder = join(ws, '..', 'recorder')
    // The stand-ins below are POSIX programs.
    assert.ok(real || !WINDOWS, `the Kit beside ${python.file} has the publisher (${ADOPT_MODULE})`)
    if (!real) {
      // A stand-in for the Kit's Python until the publisher lands: it records argv and the identity it was given.
      writeFileSync(recorder, `#!/bin/sh\nprintf '%s\\n' "$*|$DSH_SESSION_ID|$DSH_OSO_ROOT_SESSION_ID" >> ${JSON.stringify(`${recorder}.log`)}\necho '{"status":"PUBLISHED"}'\n`, { mode: 0o755 })
      env[KIT_PYTHON_ENV] = recorder
    }
    const h = host(env)
    const run = engineRun(ws, env, 'results/runs/a')
    assert.equal(run.value.exitCode, 0)
    assert.ok(existsSync(join(ws, 'results/runs/a/manifest.json')))
    const first = await h.after(run.command, run.value)
    if (!real) {
      assert.deepEqual(readFileSync(`${recorder}.log`, 'utf8').trim().split('\n'),
        [`-m ${ADOPT_MODULE} ${join(ws, 'results/runs/a')} --project ${join(ws, 'p.json')}|S-lead|S-lead`])
      return
    }
    assert.equal((first as any)?.answer?.status, 'PUBLISHED', JSON.stringify(first))
    assert.equal(typeof (first as any).answer.case, 'string')
    // The same run handed over again (an explicit publication, a retry): never a second attempt.
    assert.equal(((await h.after(run.command, run.value)) as any)?.answer?.status, 'ALREADY')
    // A failed call: nothing handed over.
    const before = h.outcomes.length
    await h.after('os-optics project run p.json --out-dir results/runs/b', { cwd: ws, exitCode: 1 })
    assert.equal(h.outcomes.length, before)
    // A run the Project has moved past since (edited after the run): skipped by the Kit, with its reason.
    const second = engineRun(ws, env, 'results/runs/c')
    const project = JSON.parse(readFileSync(join(ws, 'p.json'), 'utf8'))
    writeFileSync(join(ws, 'p.json'), JSON.stringify({ ...project, name: `${String(project.name ?? 'p')} edited` }, null, 1))
    const stale = await h.after(second.command, second.value)
    assert.equal((stale as any)?.answer?.status, 'SKIPPED', JSON.stringify(stale))
  })

  test('the whole call: a missed target of a completed run is handed over; another contract or a real error is not', async () => {
    const { ws, env } = setup()
    const python = await resolveKitPython({ env })
    assert.ok(python !== undefined)
    const real = spawnSync(python.file, ['-c', `import ${ADOPT_MODULE}`], { env }).status === 0
    assert.ok(real || !WINDOWS, `the Kit beside ${python.file} has the publisher (${ADOPT_MODULE})`)
    if (!real) {
      const recorder = join(ws, '..', 'recorder')
      writeFileSync(recorder, '#!/bin/sh\necho \'{"status":"PUBLISHED"}\'\n', { mode: 0o755 })
      env[KIT_PYTHON_ENV] = recorder
    }
    // A target no lens meets: the calculation completes, the requirement is UNMET (exit 1 under `requirements`).
    const project = JSON.parse(readFileSync(join(ws, 'p.json'), 'utf8'))
    for (const target of project.targets ?? []) if ('maximum' in target) target.maximum = 1e-9
    writeFileSync(join(ws, 'missed.json'), JSON.stringify(project, null, 1))
    const h = host(env, ws)
    const missed = await h.whole(['project', 'run', 'missed.json', '--progress', 'none', '--out-dir', 'runs/missed target'])
    assert.equal(missed.exit, 1)
    assert.deepEqual(missed.published.map(o => o.runDir), [join(ws, 'runs/missed target')])
    if (real) assert.equal((missed.published[0] as any).answer?.status, 'PUBLISHED', JSON.stringify(missed.published[0]))
    // The same miss under the aggregate contract: exit 1 says nothing about a requirement, nothing handed over.
    const aggregate = await h.whole(['project', 'run', 'missed.json', '--progress', 'none', '--status-contract', 'aggregate', '--out-dir', 'runs/agg'])
    assert.equal(aggregate.exit, 1)
    assert.deepEqual(aggregate.published, [])
    // A real error against the folder that holds the earlier valid run: that run is not handed over again.
    const error = await h.whole(['project', 'run', 'no-such-project.json', '--progress', 'none', '--out-dir', 'runs/missed target'])
    assert.notEqual(error.exit, 0)
    assert.deepEqual(error.published, [])
  })
})

/**
 * A real Python for the stand-in Kit on Windows, where the Kit's Python must be a program (its absolute path), or why
 * there is none.
 */
const windowsPython = (): { file?: string; skip: string | false } => {
  if (!WINDOWS) return { skip: false }
  const found = spawnSync('python', ['-c', 'import sys; print(sys.executable)'], { encoding: 'utf8' })
  const file = found.status === 0 ? found.stdout.trim() : ''
  return file === '' ? { skip: 'no Python on PATH for the stand-in Kit on Windows' } : { file, skip: false }
}
const standInPython = windowsPython()

describe('a run that outlives its shell call, in the pinned runtime', { timeout: 300_000, skip: standInPython.skip }, () => {
  const tools = mkdtempSync(join(tmpdir(), 'oso-run-background-'))
  const log = join(tools, 'published.log')
  // A stand-in Engine: three seconds, then a completed run in the folder after `--out-dir` (its fifth argument).
  const engine = join(tools, WINDOWS ? 'os-optics.cmd' : 'os-optics')
  /** The start of a command line that runs it. */
  const runEngine = WINDOWS ? `& '${engine}'` : `'${engine}'`
  let rt: any
  before(async () => {
    if (WINDOWS) {
      const script = join(tools, 'engine.mjs')
      writeFileSync(script, [
        "import { mkdirSync, writeFileSync } from 'node:fs'",
        "import { join } from 'node:path'",
        'const out = process.argv[6]',
        'setTimeout(() => {',
        '  mkdirSync(out, { recursive: true })',
        "  writeFileSync(join(out, 'simulation_result.json'), JSON.stringify({ outcome: { execution: { outcome: 'COMPLETED' } } }))",
        "  writeFileSync(join(out, 'manifest.json'), '{}')",
        '}, 3000)', ''].join('\n'))
      writeFileSync(engine, `@"${process.execPath}" "${script}" %*\r\n`)
    } else {
      writeFileSync(engine, '#!/bin/sh\nsleep 3\nmkdir -p "$5"\necho \'{"outcome":{"execution":{"outcome":"COMPLETED"}}}\' > "$5/simulation_result.json"\necho "{}" > "$5/manifest.json"\n', { mode: 0o755 })
    }
    // A stand-in for the Kit's publisher: it records the run folder it was given (after `-m <module>`).
    let python = join(tools, 'python')
    const env: Record<string, string> = {}
    if (WINDOWS) {
      const module = join(tools, 'stand-in', ...ADOPT_MODULE.split('.'))
      mkdirSync(join(module, '..'), { recursive: true })
      for (const parts of [['os_optics_kit'], ['os_optics_kit', 'live']]) writeFileSync(join(tools, 'stand-in', ...parts, '__init__.py'), '')
      writeFileSync(`${module}.py`, ['import sys', `with open(${JSON.stringify(log)}, "a", encoding="utf-8") as f:`,
        '    f.write(sys.argv[1] + "\\n")', 'print(\'{"status":"PUBLISHED"}\')', ''].join('\n'))
      python = standInPython.file!
      env.PYTHONPATH = join(tools, 'stand-in')
    } else {
      writeFileSync(python, `#!/bin/sh\necho "$3" >> '${log}'\necho '{"status":"PUBLISHED"}'\n`, { mode: 0o755 })
    }
    rt = await startWorkbenchRuntime({ label: 'run-publish', pluginTarball: pluginTarball(), composition: true, env: { ...env, [KIT_PYTHON_ENV]: python } })
  }, { timeout: 300_000 })
  after(async () => { await rt?.stop() })

  test('a call past its time limit and one started in the background are published when their jobs end', async () => {
    const { sessionId } = await rt.api('session', 'create', { workspaceId: rt.registration.workspace.workspaceId, agentPreset: LEAD_PRESET })
    const run = (out: string, more: object) => ({ tool: SHELL, args: { description: 'Run the project', command: `${runEngine} project run p.json --out-dir ${out}`, ...more } })
    const text = `Run it. ${scriptMarker({ steps: [[run('limit', { timeoutMs: 1000 })], [run('started', { run_in_background: true })]], final: 'DONE.' })}`
    await rt.api('session', 'prompt', { requestId: randomUUID(), sessionId, mode: 'queue', content: [{ type: 'text', text }] })
    const published = () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split(/\r?\n/).map(line => line.split(/[\\/]/).at(-1)) : [])
    for (const until = Date.now() + 60_000; published().length < 2 && Date.now() < until;) await new Promise(r => setTimeout(r, 200))
    assert.deepEqual(published(), ['limit', 'started'], rt.dshLog().slice(-3000))
    assert.match(JSON.stringify(rt.sessionTrace(sessionId)), /moved to background job/)
  })

  test('"Stop all work" stops the rest of a command past its time limit; the run it had completed is published', async () => {
    // A workspace of its own: in the first one this conversation would have to choose a requirement before it writes.
    const { workspaceId } = await rt.addWorkspace({ name: 'stopped-command' })
    const { sessionId } = await rt.api('session', 'create', { workspaceId, agentPreset: LEAD_PRESET })
    const command = `${runEngine} project run p.json --out-dir finished; ${either('sleep 300; touch end', 'Start-Sleep 300; New-Item end')}`
    const text = `Run it. ${scriptMarker({ steps: [[{ tool: SHELL, args: { description: 'Run and go on', command, timeoutMs: 1000 } }]], final: 'DONE.' })}`
    await rt.api('session', 'prompt', { requestId: randomUUID(), sessionId, mode: 'queue', content: [{ type: 'text', text }] })
    const wait = async (ok: () => boolean) => { for (const until = Date.now() + 60_000; !ok() && Date.now() < until;) await new Promise(r => setTimeout(r, 200)) }
    // Moved to the background at its limit, in the folder the result names; the run is complete once it has its manifest.
    let folder: string | undefined
    await wait(() => (folder = rt.sessionTrace(sessionId).find((r: any) => r.type === 'tool/result')?.data.meta?.cwd) !== undefined)
    await wait(() => existsSync(join(folder!, 'finished', 'manifest.json')))
    const response = await fetch(`${rt.origin}${DESIGN_STOP_PATH}`, { method: 'POST',
      headers: { 'cookie': rt.cookie, 'content-type': 'application/json' }, body: JSON.stringify({ action: 'stop', rootSessionId: sessionId }) })
    assert.equal(response.status, 200)
    await wait(() => /finished/.test(readFileSync(log, 'utf8')))
    assert.match(readFileSync(log, 'utf8'), /finished\r?\n$/, rt.dshLog().slice(-3000))
    assert.ok(rt.sessionTrace(sessionId).some((r: any) => r.type === 'job/settled' && r.data.status === 'killed'))
    assert.equal(existsSync(join(folder!, 'end')), false, 'the sleep did not simply end')
  })
})
