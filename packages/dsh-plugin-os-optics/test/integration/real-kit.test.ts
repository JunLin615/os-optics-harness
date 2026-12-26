/**
 * Host contracts with the REAL Kit and Engine that need no `dsh web` runtime:
 *
 * - a bound requirement: the Host's run publication, the Kit's own recording of the run as a node, a committed run, and
 *   a solution and a derived requirement started through the Kit and seeded by it, each in its working folder;
 * - a FAREMA assignment: the Host and the Kit accept the same settings and compute the same digest (the Kit refuses a
 *   Host-started review whose digest differs);
 * - calculations that miss their requirement: their exit codes and documents still give their design signals.
 *
 * Skipped without `OS_OPTICS_KIT_BIN_DIR` (a folder holding `os-optics` and `os-optics-kit`, beside their Python or, on
 * Windows, in the `Scripts` folder of its installation), and with a Kit that has no `node lineage`. The agent's shell is
 * the platform's own: `bash`, or PowerShell on Windows.
 */
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { DesignBindings, kitSeeder, kitSolutionAnswer, newDesignId, runAction, type ActionRequest } from '../../src/design-binding.ts'
import { FAREMA_ENV, readTrial } from '../../src/farema.ts'
import { hostCallEnv } from '../../src/identity-env.ts'
import { installRunPublish, type PublishOutcome } from '../../src/run-publish.ts'
import { classify, kitProcessEnv, resolveKitCommand, runKitProcess } from '../../src/team-observer.ts'
import { bothWays } from '../support/shell-results.ts'
import { either, SHELL, WINDOWS } from '../support/agent-shell.ts'
import { kitProgram, kitPython } from '../support/kit-bin.ts'

const BIN = process.env.OS_OPTICS_KIT_BIN_DIR ?? ''
const skip = BIN === '' ? 'set OS_OPTICS_KIT_BIN_DIR to a folder holding os-optics and os-optics-kit'
  : !execFileSync(kitProgram(BIN, 'os-optics-kit'), ['node', '--help'], { encoding: 'utf8' }).includes('lineage') ? 'this Kit is older than node lineage' : false

/** The environment of a machine that has this Kit on PATH and no other OS Optics or DSH state. */
function kitMachine(root: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const [key, value] of Object.entries(process.env)) if (!/^(DSH_|OS_OPTICS_|PYTHONPATH$)/.test(key)) env[key] = value
  return Object.assign(env, { HOME: join(root, 'home'), OS_OPTICS_DATA_DIR: join(root, 'data'), PATH: [BIN, process.env.PATH ?? ''].join(delimiter) })
}

describe('a bound requirement with the real Kit and Engine', { timeout: 300_000, skip }, () => {
  test('runs are recorded once as nodes of their solution; the Kit starts and seeds a solution and a derived requirement', async () => {
    const root = mkdtempSync(join(tmpdir(), 'oso-real-kit-'))
    const ws = join(root, 'work space é')
    for (const folder of [ws, join(root, 'home'), join(root, 'data')]) mkdirSync(folder)
    const env = kitMachine(root)
    const header = { id: 'S-lead', agentPreset: 'os-optics-lead' }
    const warnings: string[] = []
    const store = new DesignBindings()
    store.configure({ dataDir: join(root, 'data'), header: id => (id === header.id ? header : undefined), stat: async () => undefined, warn: (m) => { warnings.push(m) } })
    const seed = kitSeeder(env)
    store.useWorkingCopies({ seed })
    const binding = () => store.bindingFor(header.id)!
    const attested = () => hostCallEnv(env, { header, root: header.id, designEnv: store.envOf(store.bindingFor(header.id)) })
    const act = (request: ActionRequest) => runAction({ store, mode: async () => 'autonomous', now: () => new Date(), newId: newDesignId, seed, running: () => [],
      kitSolution: async (bound, name, from, caller) => {
        const kit = await resolveKitCommand({ env })
        assert.ok(!('missing' in kit), 'the Kit on PATH')
        const facts = { header: caller.header, root: caller.root, designEnv: store.envOf(bound) }
        return kitSolutionAnswer(await runKitProcess(kit.file, [...kit.args, 'node', 'solution', 'start', name, '--from', from ?? 'requirement'],
          { cwd: bound.workspace, env: kitProcessEnv(hostCallEnv(env, facts), kit) }))
      } }, { id: header.id, header, root: header.id, workspace: ws }, request, 'agent') as Promise<any>

    const outcomes: PublishOutcome[] = []
    const listeners = new Map<string, any>()
    const publisher = installRunPublish({ get: (name: string) => (name === 'workingDirectory' ? { get: () => store.bindingFor(header.id)?.dir ?? ws } : undefined),
                                          on: (event: string, listener: unknown) => { listeners.set(event, listener) } } as never,
      { env, bindings: store, onPublished: (o) => { outcomes.push(o) } })
    let calls = 0
    /** One shell call of the lead in its working folder, through both listeners; the hand-overs it caused. */
    const shell = async (program: 'os-optics' | 'os-optics-kit', args: string[]) => {
      const exec = { name: SHELL, callId: `c${++calls}`, arguments: { command: `${program} ${args.join(' ')}` }, agent: { id: header.id, session: { header }, ctx: {} } }
      await listeners.get('tools/pre-execute')(exec, async () => ({ kind: 'allow' }))
      const done = spawnSync(kitProgram(BIN, program), args, { cwd: binding().dir, env: attested(), encoding: 'utf8', maxBuffer: 1 << 26 })
      const before = outcomes.length
      await listeners.get('tools/post-execute')(exec, { isError: false, value: { cwd: binding().dir, exitCode: done.status, stdout: { text: '' } } }, async () => ({ kind: 'accept' }))
      await publisher.idle()
      return { exit: done.status, stdout: done.stdout, stderr: done.stderr, handed: outcomes.slice(before).map((o: any) => o.answer) }
    }
    const run = (out: string) => shell('os-optics', ['project', 'run', 'project.json', '--progress', 'none', '--out-dir', out])

    const made = await act({ action: 'new', name: 'focus lens', statement: 'Focus 780 nm light at 100 mm.' })
    assert.equal(made.ok, true, JSON.stringify(made))
    const example = execFileSync(kitProgram(BIN, 'os-optics'), ['project', 'example'], { env, encoding: 'utf8' })
    writeFileSync(join(binding().dir!, 'project.json'), example)

    const first = await run('runs/a')
    assert.equal(first.exit, 0, first.stderr)
    assert.equal(first.handed[0]?.status, 'PUBLISHED', JSON.stringify(first.handed))
    assert.equal(first.handed[0].node?.solution, 's1')
    // The channel exists now, so the Kit may publish the next run itself: the Host's hand-over never adds a second attempt.
    assert.deepEqual((await run('runs/b')).handed.map((answer: any) => answer?.status), ['ALREADY'])
    const commit = await shell('os-optics-kit', ['node', 'commit', 'project.json', '--run', 'runs/b', '-m', 'baseline'])
    assert.equal(commit.exit, 0, commit.stderr)
    const node = JSON.parse(commit.stdout)
    assert.equal(node.created, false, 'the commit marks the node the run already made')
    const lineage = await shell('os-optics-kit', ['node', 'lineage'])
    assert.equal(JSON.parse(lineage.stdout).status, 'COMPLETED')

    // Refused by the Engine or the Kit: nothing is handed over, and the conversation keeps its solution.
    writeFileSync(join(binding().dir!, 'broken.json'), JSON.stringify({ ...JSON.parse(example), no_such_field: 1 }))
    const broken = await shell('os-optics', ['project', 'run', 'broken.json', '--progress', 'none', '--out-dir', 'runs/broken'])
    assert.notEqual(broken.exit, 0)
    assert.deepEqual(broken.handed, [])
    const unknown = await act({ action: 'solution', name: 'lost', from: 'f'.repeat(64) })
    assert.equal(unknown.ok, false)
    assert.match(unknown.error.message, /NODE_NOT_FOUND/)

    const source = `${binding().design}@${node.node_id}`
    const solution = await act({ action: 'solution', name: 'aspheric', from: 'current' })
    assert.equal(solution.ok, true, JSON.stringify(solution))
    assert.deepEqual([solution.solution?.name, solution.solution?.via], ['aspheric', 'kit'])
    assert.ok(existsSync(join(binding().dir!, 'project.json')), 'the Kit seeded the new solution from the current node')
    assert.equal((await run('runs/a')).exit, 0)
    const status = JSON.parse((await shell('os-optics-kit', ['node', 'status'])).stdout)
    assert.deepEqual(status.solutions.map((s: any) => s.name).sort(), ['aspheric', 's1'])

    const derived = await act({ action: 'derive', source, name: 'smaller', statement: 'The same focus, smaller.' })
    assert.equal(derived.ok, true, JSON.stringify(derived))
    assert.ok(existsSync(join(binding().dir!, 'project.json')))
    // Its first solution has no commit, so the Kit does not know that name: it is not given out a second time.
    const again = await act({ action: 'solution', solution: 's1', from: 'requirement' })
    assert.deepEqual([again.solution?.name, again.solution?.via], ['s1-2', 'kit'], JSON.stringify(again))
    assert.deepEqual(warnings, [])
  })
})

test('a FAREMA assignment means the same to the Host and the real Kit: accepted settings, digest and history timing', { timeout: 60_000, skip }, () => {
  const settings: Record<string, unknown[]> = {
    unattended: [false], team_arch: ['off', 'conventional_ma', 'farema'], role_isolation: [false], secretary_handoff: [false], task_persistence: [false],
    optical_review: [false], mission_review: ['off', 'full_history', 'staged'], host_guard: [false], method_inheritance: [false],
  }
  const raws = ['{}', '\ufeff{"host_guard":false}', '{ "team_\\u0061rch" : "off", "unattended": false }',
    ...Object.entries(settings).flatMap(([key, values]) => values.flatMap(value => [{ [key]: value }, { [key]: value, team_arch: key === 'team_arch' ? value : 'conventional_ma' }]))
      .map(assignment => JSON.stringify(assignment)),
    // Refused by both.
    '', '{', '[]', 'null', '{"hostguard":false}', '{"unattended":"true"}', '{"optical_review":0}', '{"mission_review":null}', '{"team_arch":"team"}',
    '{"host_guard":true,"host_gu\\u0061rd":false}', '{"unattended":true,}']
  const script = [
    'import json, sys', 'from os_optics_kit import farema', 'answers = []',
    'for raw in json.load(sys.stdin):',
    '    try:', '        trial = farema.Experiment(farema.parse(raw), True)',
    '        answers.append([trial.receipt()["requested"], trial.receipt()["effective"], trial.receipt()["sha256"]])',
    '    except Exception as exc:', '        answers.append(getattr(exc, "code", repr(exc)))',
    'print(json.dumps(answers))',
  ].join('\n')
  // UTF-8 on stdin also where the locale's code page is another (Windows): one assignment starts with a byte order mark.
  const answers = JSON.parse(execFileSync(kitPython(BIN), ['-X', 'utf8', '-I', '-c', script], { input: JSON.stringify(raws), encoding: 'utf8' })) as unknown[]
  assert.equal(answers.filter(Array.isArray).length, raws.length - 11)
  raws.forEach((raw, i) => {
    let host: unknown = 'FAREMA_CONFIG_INVALID'
    try { const trial = readTrial({ [FAREMA_ENV]: raw })!; host = [trial.requested, trial.effective, trial.sha256] } catch { /* refused */ }
    assert.deepEqual(answers[i], JSON.parse(JSON.stringify(host)), raw)
  })
})

test('calculations that miss their requirement give their design signals; refused ones give none', { timeout: 120_000, skip }, () => {
  const root = mkdtempSync(join(tmpdir(), 'oso-verdicts-'))
  const env = kitMachine(root)
  // The agent's shell runs the command line; PowerShell exits with the last program's code only when told to.
  const sh = (command: string, exit: number, seen: string[] = []) => {
    const done = WINDOWS
      ? spawnSync('pwsh', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', `${command}; exit $LASTEXITCODE`], { cwd: root, env, encoding: 'utf8', maxBuffer: 1 << 26 })
      : spawnSync('bash', ['-c', command], { cwd: root, env, encoding: 'utf8', maxBuffer: 1 << 26 })
    assert.equal(done.status, exit, `${command}: ${done.stdout.slice(0, 300)} ${done.stderr.slice(-600)}`)
    const [live, stored] = bothWays({ command, exit, stdout: done.stdout, stderr: done.stderr, tool: SHELL }).map(call => classify(call, new Set(seen)))
    assert.deepEqual(stored, live, command)
    return [live!.signal?.kind, live!.branches]
  }
  sh('os-optics-kit cases copy interop-optimization --dest c', 0)
  const at = existsSync(join(root, 'c', 'project.json')) ? 'c' : join('c', 'interop-optimization')
  const project = JSON.parse(readFileSync(join(root, at, 'project.json'), 'utf8'))
  project.targets[0].maximum = 1e-9
  writeFileSync(join(root, at, 'miss.json'), JSON.stringify(project))
  writeFileSync(join(root, at, 'pair.json'), JSON.stringify({ ...project, configurations: [{ configuration_id: 'a' }, { configuration_id: 'b' }] }))
  writeFileSync(join(root, at, 'partial.json'), JSON.stringify({ ...project, compute_budget: { max_trace_steps: 1 } }))
  /** `command` in the case's folder (Windows PowerShell 5.1 has no `&&`). */
  const there = (command: string) => either(`cd ${at} && ${command}`, `cd ${at}; ${command}`)
  const optimize = (spec: string, more: string) => there(`os-optics-kit optimize studies/${spec}.json --workspace . --commit-best ${more}`)
  assert.deepEqual(sh(optimize('optimize-expander-infeasible', '--branch b --out o1'), 1, ['a']), ['unmet-after-optimisation', []])
  assert.deepEqual(sh(optimize('optimize-expander', '--branch b --out o2 --max-evaluations 8'), 2, ['a']), ['routes', ['b']])
  assert.deepEqual(sh(optimize('no-such-spec', '--branch b --out o3'), 4, ['a']), [undefined, []])
  assert.deepEqual(sh(there(`os-optics project run miss.json --out-dir r1`), 1), ['engine', []])
  assert.deepEqual(sh(there(`os-optics project run pair.json`), 1), ['engine', []])
  assert.deepEqual(sh(there(`os-optics project evaluate miss.json --outputs requirements`), 1), ['engine', []])
  assert.deepEqual(sh(there(`os-optics project run partial.json`), 3), [undefined, []])
  assert.deepEqual(sh(there(`os-optics project run partial.json --status-contract execution`), 1), [undefined, []])
})
