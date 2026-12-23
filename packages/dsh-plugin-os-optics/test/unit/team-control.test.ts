/** The policy of a managed run without a runtime: manifest, capabilities, call gate, shell rules and controller. */
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply as applyWorkbench } from '../../src/index.ts'
import { CallGate } from '../../src/team-control/call-gate.ts'
import { capabilitiesOf, trialFor } from '../../src/team-control/capabilities.ts'
import { canonicalDigest, canonicalJson } from '../../src/team-control/canonical.ts'
import { parseManifest, PROVIDER_GRACE_MS, RUN_ENV, RunControlError, type NumericalProvider, type Receipt, type RunEvent, type RunManifest } from '../../src/team-control/contract.ts'
import { NEUTRAL_REPLY, RunController, type TeamHost } from '../../src/team-control/controller.ts'
import { readManagedRun } from '../../src/team-control/install.ts'
import { portfolioRefusal, shellCommands, shellRefusal } from '../../src/team-control/shell-rules.ts'

const MANIFEST: RunManifest = {
  schema: 'os-optics.run.v1', run_id: 'demo-01', task: 'neutral', arm: 'B1', capacity: 10, budget_us: 1_000_000, wall_limit_us: 5_000_000,
  physical_cores: 1, max_calls: 4, model_ref: 'local-fixture', meter: 'synthetic',
}
const code = (expected: string) => (error: unknown) => error instanceof RunControlError && error.code === expected

describe('run manifest', () => {
  test('accepts the exact fields and refuses anything else', () => {
    assert.deepEqual({ ...parseManifest({ ...MANIFEST }) }, MANIFEST)
    const { task: _task, ...missing } = MANIFEST
    for (const bad of [null, [], missing, { ...MANIFEST, extra: 1 }, { ...MANIFEST, schema: 'os-optics.run.v2' }, { ...MANIFEST, arm: 'B2' },
      { ...MANIFEST, budget_us: 0 }, { ...MANIFEST, max_calls: 1.5 }, { ...MANIFEST, run_id: 'a b' }, { ...MANIFEST, meter: 'cloud' }]) {
      assert.throws(() => parseManifest(bad), code('RUN_MANIFEST_INVALID'))
    }
  })

  test('is read once from the file the host names, and only then', t => {
    const dir = mkdtempSync(join(tmpdir(), 'oso-run-'))
    t.after(() => { rmSync(dir, { recursive: true }) })
    const file = join(dir, 'run.json')
    writeFileSync(file, JSON.stringify(MANIFEST))
    assert.equal(readManagedRun({}), undefined)
    const env: NodeJS.ProcessEnv = { [RUN_ENV]: file }
    assert.equal(readManagedRun(env)?.manifest.run_id, 'demo-01')
    assert.ok(!(RUN_ENV in env))
    for (const path of ['run.json', join(dir, 'missing.json')]) assert.throws(() => readManagedRun({ [RUN_ENV]: path }), code('RUN_MANIFEST_INVALID'))
  })
})

describe('capabilities', () => {
  const rights = (arm: RunManifest['arm'], max_calls: number, farema?: object) => capabilitiesOf({ arm, max_calls },
    trialFor({ arm }, farema === undefined ? {} : { OS_OPTICS_FAREMA: JSON.stringify(farema) }).effective)

  test('presets differ only in organization', () => {
    assert.deepEqual([rights('B0', 4).maxCalls, rights('B1', 4).maxCalls, rights('Full', 9).maxCalls, rights('Full', 2).maxCalls], [1, 4, 4, 2])
    assert.deepEqual(rights('B1', 4).posts, rights('Full', 4).posts)
    assert.deepEqual(rights('B0', 4).posts, ['designer'])
    const [b1, full] = [rights('B1', 4), rights('Full', 4)]
    assert.ok(b1.delegate && b1.sharedHistory && b1.replace && !b1.reorganize && b1.reviews.length === 0)
    assert.ok(full.delegate && full.sharedHistory && full.replace && full.reorganize)
    assert.deepEqual(full.reviews, ['optical', 'mission'])
  })

  test('each FAREMA control narrows its own capability', () => {
    const base = { team_arch: 'farema', host_guard: false }
    assert.deepEqual(rights('Full', 4, { ...base, optical_review: false }).reviews, ['mission'])
    assert.deepEqual(rights('Full', 4, { ...base, mission_review: 'off' }).reviews, ['optical'])
    const fixed = rights('Full', 4, { ...base, task_persistence: false })
    assert.ok(!fixed.replace && fixed.reorganize)
  })

  test('an unsupported or conflicting control is refused', () => {
    for (const [arm, value] of [['B0', { team_arch: 'farema' }], ['B1', { team_arch: 'off' }], ['Full', { team_arch: 'farema' }],
      ['B1', { team_arch: 'conventional_ma', unattended: false }], ['Full', { host_guard: false, mission_review: 'full_history' }],
      ['Full', { host_guard: false, role_isolation: false }], ['Full', { host_guard: false, secretary_handoff: false }]] as const) {
      assert.throws(() => rights(arm, 4, value), code('RUN_POLICY_CONFLICT'), JSON.stringify([arm, value]))
    }
  })

  test('private methods are off in every arm unless the host asks for them', () => {
    for (const arm of ['B0', 'B1', 'Full'] as const) assert.equal(trialFor({ arm }, {}).effective.method_inheritance, false)
  })
})

describe('call gate', () => {
  test('one call per seat and a limit for all, in order', async () => {
    const gate = new CallGate(2)
    const a = await gate.acquire('a')
    const order: string[] = []
    const again = gate.acquire('a').then(slot => { order.push('a'); return slot })
    const b = await gate.acquire('b')
    const c = gate.acquire('c').then(slot => { order.push('c'); return slot })
    assert.equal(gate.active, 2)
    b.release()
    b.release()
    assert.equal((await c).waitedFor, 'shared-limit')
    assert.equal(gate.active, 2)
    a.release()
    assert.equal((await again).waitedFor, 'post-busy')
    assert.deepEqual(order, ['c', 'a'])
  })

  test('an aborted or closed wait takes no slot', async () => {
    const gate = new CallGate(1)
    const held = await gate.acquire('a')
    const abort = new AbortController()
    const waiting = gate.acquire('b', abort.signal)
    abort.abort(new Error('gone'))
    await assert.rejects(waiting, /gone/)
    const other = gate.acquire('c')
    gate.close(new RunControlError('OVER', 'over'))
    await assert.rejects(other, code('OVER'))
    held.release()
    await assert.rejects(gate.acquire('a'), code('OVER'))
    assert.equal(gate.active, 0)
  })
})

describe('shell rules', () => {
  test('finds the commands of a shell text', () => {
    assert.deepEqual(shellCommands('A=1 cat x | grep "a;b" && echo \'$(no)\''), [['cat', 'x'], ['grep', 'a;b'], ['echo', '$(no)']])
    assert.deepEqual(shellCommands('echo "$(python3 x.py) done"').map(words => words[0]), ['python3', 'echo'])
    assert.deepEqual(shellCommands('cat > a.py <<\'EOF\'\nimport os; run()\nEOF\nls'), [['cat', '>', 'a.py', '<<EOF'], ['ls']])
    assert.deepEqual(shellCommands('if test -f x; then `node y`; fi').map(words => words[0]), ['test', 'node', '$'])
    assert.deepEqual(shellCommands('echo $((1+2)) 2>&1 # python'), [['echo', '$', '2>&1']])
    // A quoted operator starts no here-document, and an unquoted tag leaves substitutions in the body active.
    assert.deepEqual(shellCommands('echo "see << EOF"\nnode x').map(words => words[0]), ['echo', 'node'])
    assert.deepEqual(shellCommands('cat <<EOF\n$(node x) `node y`\nEOF\nls').map(words => words[0]), ['cat', 'node', 'node', 'ls'])
    assert.deepEqual(shellCommands("cat <<-'E F'\n\t$(node x)\n\tE F\nls").map(words => words[0]), ['cat', 'ls'])
    assert.deepEqual(shellCommands('git commit -m "$(cat <<\'EOF\'\nit\'s (done\nEOF\n)" && ls').map(words => words[0]), ['cat', 'git', 'ls'])
    // Without a terminator, or in arithmetic, `<<` hides nothing.
    assert.deepEqual(shellCommands('cat <<EOF\nnode x').map(words => words[0]), ['cat', 'node'])
    assert.deepEqual(shellCommands('((a << b))\nnode x\nb').map(words => words[0]), ['node', 'b'])
    assert.deepEqual(shellCommands('echo $(( $(node x) + 1 ))').map(words => words[0]), ['node', 'echo'])
    assert.deepEqual(shellCommands('echo $((node x); (ls))').map(words => words[0]), ['node', 'ls', 'echo'])
  })

  test('a metered shell only handles files', () => {
    const metered = (command: string) => shellRefusal(command, { owner: true, metered: true })?.code
    for (const command of ['ls -la', 'cat > run.py <<EOF\nprint(1)\nEOF', 'os-optics-kit node log HEAD', 'mkdir -p out && cp a out/', 'echo "$(date) hello"',
      "sed -n '1,5p' a.txt", "sed -i 's/one/some/g' a.txt", 'git -C sub log -3', 'git switch -c route-b', 'git add config',
      'git diff -- config', 'git config user.name', 'sed -n "1,20p" src/pipe', 'sed -i "s/x/y/" a/me', 'sed -ne 1p -e 2p a/e', 'command -v python3',
      'case "$x" in a|b) ls;; (c) cat y;; esac', 'for i in 1 2; do ls; break; done', 'a=(1 2); echo x >| y',
      '[[ -f a && -d b ]] && echo yes', 'if [[ -f a || ( x =~ ^(a|b)$ ) ]]; then ls; fi', 'case $x in a) ls;; b|c) cat y;; (d|e) ls ;; esac; ls',
      'if true; then case $x in a|b) ls;; esac; fi', '(case x in a) ls;; b) ls;; esac)', 'case x in\n  a)\n    ls\n    ;;\n  *)\n    cat y\nesac\nls',
      'git -c core.quotepath=off status', 'git -c user.name=x commit -m y', 'seq 3 | tac', 'os-optics-kit skills show', 'os-optics-kit skills list',
      'os-optics-kit cases show x', 'os-optics-kit -V', 'os-optics-kit summary run', 'os-optics-kit node verify', 'os-optics-kit node --help',
      'os-optics-kit node solution list', 'os-optics-kit node show reproduce', 'python3 -m os_optics_kit node log', 'os-optics-kit node portfolio status', "echo $'it\\'s'; ls", "cat > notes.md <<'EOF'\nuse $(python3 x)\nEOF"]) {
      assert.equal(metered(command), undefined, command)
    }
    for (const command of ['python3 run.py', 'FOO=1 ./solve', 'ls; os-optics-kit optimize x.json', 'find . -exec python {} +', 'xargs python',
      'echo "$(python3 x)"', 'bash -c "python x"', 'cat x | node -', '(python x)',
      'cat <<EOF\n$(python3 -c "print(1)")\nEOF', 'echo "see << EOF"\npython3 x.py', 'echo $(( $(python3 x) ))', 'cat <(python3 x)',
      "sed '1e python3 x' a", "sed 's/a/python3 x/e' a", "git -c alias.x='!python3 x' x", 'rg --pre python3 x', "sed -n -e 's/a/b/e' x", 'git rebase -x "python3 x" main',
      'git submodule foreach "python3 x"', "git config alias.x '!python3 x'", "echo $'\\'' ; python3 a", 'case x in x) python3 a;; esac',
      'echo $(case x in x) python3 a;; esac)', 'a=($(python3 x))', 'command python3 x', 'os-optics-kit node reproduce HEAD; echo ran', 'python3 -m os_optics_kit node reproduce HEAD',
      'os-optics-kit cases verify x', 'os-optics-kit node teleport', 'python3 -m os_optics_kit optimize x', 'python3 x -m os_optics_kit node log',
      '[[ -f a ]] && python3 x', '[[ -f a ]]; python3 x', '[[ -n $(python3 x) && y ]]', 'echo [[ ; python3 x', "'[[' a ; python3 x", 'case x in a|b) ls;; c|d) python3 x;; esac',
      'case x in a) ls;; esac; python3 x', 'case x in a) ls;; esac | python3 x', 'case x in esac; python3 x', 'case x in $(python3 x)) ls;; esac',
      'case x in a) ls;; esac\npython3 x', 'echo case x in; python3 x', "git -c diff.external='python3 x' diff", 'git config diff.external x', 'sort --compress-program=python3 x']) {
      assert.equal(metered(command), 'NUMERICAL_ROUTE_REQUIRED', command)
    }
    assert.equal(shellRefusal('python3 run.py', { owner: true, metered: false }), undefined)
  })

  test('only the owner changes the portfolio and nobody writes its events', () => {
    const rule = (command: string, owner: boolean) => shellRefusal(command, { owner, metered: false })?.code
    assert.equal(rule('os-optics-kit node portfolio replace a b', false), 'OWNER_ONLY')
    assert.equal(rule('cd x && python3 -m os_optics_kit node portfolio close', false), 'OWNER_ONLY')
    assert.equal(rule('os-optics-kit node portfolio close', true), undefined)
    assert.equal(rule('os-optics-kit node portfolio status', false), undefined)
    assert.equal(rule('os-optics-kit node portfolio event receipt', true), 'HOST_ONLY')
    for (const command of ['bash -c "os-optics-kit node portfolio close"', "sh -lc 'cd x; os-optics-kit node portfolio close'",
      'cat <<EOF\n$(os-optics-kit node portfolio close)\nEOF', 'bash <<EOF\nos-optics-kit node portfolio close\nEOF', 'eval "os-optics-kit node portfolio close"',
      'echo "os-optics-kit node portfolio close" | bash', 'bash <<< "os-optics-kit node portfolio close"', "timeout 5 bash -c \"bash -c 'os-optics-kit node portfolio close'\"",
      'env -S "os-optics-kit node portfolio close"', 'python3 -mos_optics_kit node portfolio close',
      'os-optics-kit node portfolio --project d close', 'printf "os-optics-kit node portfolio close\\n" | bash', "bash -c $'os-optics-kit node portfolio close'",
      'trap "os-optics-kit node portfolio close" EXIT']) {
      assert.equal(rule(command, false), 'OWNER_ONLY', command)
      assert.equal(rule(command, true), undefined, command)
    }
    assert.equal(rule("cat > note.md <<'EOF'\nThe lead runs: os-optics-kit node portfolio close\nEOF", false), undefined)
    assert.equal(rule(`${'sh '.repeat(400)}x`, false), undefined)
    assert.equal(portfolioRefusal(['bash', '-c', 'os-optics-kit node portfolio close'], false)?.code, 'OWNER_ONLY')
    assert.equal(portfolioRefusal(['/opt/bin/os-optics-kit', 'node', 'portfolio', 'add', 'x'], false)?.code, 'OWNER_ONLY')
  })
})

// ---- the controller on a stand-in host

const ROUTE = { provider: 'p', model: 'm', effort: null, purpose: 'conversation' }
const never = new AbortController().signal

function setup(change: Partial<RunManifest> = {}, provider: Partial<NumericalProvider> = {}) {
  const manifest = { ...MANIFEST, ...change }
  let clock = 0
  let sessions = 0
  let failing = false
  const log: string[] = []
  const starts: { instance: string; name: string; kind: string; prompt: string; end(): void }[] = []
  const events: RunEvent[] = []
  const host: TeamHost = {
    now: () => clock += 10,
    newInstance: () => `s${++sessions}`,
    async start(spec) {
      if (failing) { failing = false; throw new Error('no start') }
      let end = (): void => {}
      const done = new Promise<void>((resolve) => { end = resolve })
      starts.push({ ...spec, end })
      return { done }
    },
    async send(_from, to, text) { log.push(`send ${to} ${text.split('\n')[0]}`) },
    async retire(instance) { log.push(`retire ${instance}`) },
    stopAll(reason) { log.push(`stop ${reason}`) },
  }
  const controller = new RunController(manifest, capabilitiesOf(manifest, trialFor(manifest, {}).effective), host)
  controller.observe(event => { events.push(event) })
  if (manifest.meter !== 'manual') {
    controller.provideNumerical({ name: 'test', meter: 'synthetic', run: async request => ({ receipt: receiptOf(request, {}) }), ...provider })
  }
  controller.adoptRoot('root')
  controller.commission('The brief.')
  return { controller, events, starts, log, failNextStart: () => { failing = true }, of: (action: string) => events.filter(event => event.action === action).map(event => event.args as any) }
}

function receiptOf(request: { run_id: string; job: string; attempt: number; input_sha256: string }, change: Partial<Receipt>): Receipt {
  return {
    run_id: request.run_id, job: request.job, attempt: request.attempt, execution: `x-${request.job}-${request.attempt}`,
    input_sha256: request.input_sha256, status: 'succeeded', verified: true, started_us: 1, user_us: 30, system_us: 5, wall_us: 50, reconciled: true,
    ...(change.status === undefined || change.status === 'succeeded' ? { result_sha256: 'b'.repeat(64) } : {}),
    ...(change.status === undefined || change.status === 'succeeded' ? READINGS(request.job) : {}), ...change,
  }
}
const READINGS = (job: string): Pick<Receipt, 'measurements'> => ({ measurements: [{ quantity: 'mtf', unit: '1', value: Number(job.slice(4)) / 10 }] })
const JOB = { kind: 'optics' as const, input_sha256: 'a'.repeat(64), argv: ['x'], cwd: '/w' }

describe('controller', () => {
  test('a post keeps its task through replacement, and only its holder finishes it', async () => {
    const { controller, starts, of, log } = setup()
    await controller.delegate('root', { post: 'lens-designer', task_id: 't1', brief: 'Explore.' }, never)
    await controller.delegate('root', { post: 'lens-designer', task_id: 't1', brief: 'Also this.' }, never)
    assert.deepEqual(log, ['send s1 Task t1:'])
    await controller.replace('root', { post: 'lens-designer', handoff: 'Mind the edge.' }, never)
    assert.deepEqual(of('assign').map(a => [a.post, a.previous, a.instance]), [['lead', null, 'root'], ['lens-designer', null, 's1'], ['lens-designer', 's1', 's2']])
    assert.match(starts[1]!.prompt, /The brief\.[^]*Mind the edge\.[^]*Task t1:\nExplore\./)
    assert.equal(of('delegate').length, 1)
    await assert.rejects(controller.startCall('s1', ROUTE), code('INSTANCE_RETIRED'))
    assert.throws(() => controller.finishTask('s1', { task_id: 't1', result: 'r' }), code('INSTANCE_RETIRED'))
    controller.finishTask('s2', { task_id: 't1', result: 'done' })
    assert.deepEqual(of('finish-task'), [{ task_id: 't1' }])
    await assert.rejects(controller.delegate('root', { post: 'lens-designer', task_id: 't1', brief: 'x' }, never), code('TASK_DONE'))
  })

  test('members cannot change the team, and a fixed team cannot be reorganized', async () => {
    const { controller, events } = setup()
    await controller.delegate('root', { post: 'lens-designer', task_id: 't1', brief: 'x' }, never)
    await assert.rejects(controller.delegate('s1', { post: 'imaging-optimizer', task_id: 't2', brief: 'x' }, never), code('OWNER_ONLY'))
    await assert.rejects(controller.replace('s1', { post: 'imaging-optimizer' }, never), code('OWNER_ONLY'))
    await assert.rejects(controller.reorganize('root', { action: 'move-task', post: 'imaging-optimizer', task_id: 't1' }, never), code('CAPABILITY_ABSENT'))
    await assert.rejects(controller.review('root', { kind: 'optical' }, never), code('CAPABILITY_ABSENT'))
    await assert.rejects(controller.delegate('stranger', { post: 'lens-designer', task_id: 't3', brief: 'x' }, never), code('NOT_A_MEMBER'))
    const denied = events.filter(event => event.action === 'authorize' && !event.args.allowed)
    assert.equal(denied.length, 5)
    assert.ok(!events.some(event => event.action === 'delegate' && event.actor === 's1'))
  })

  test('Full can add, move and dissolve', async () => {
    const { controller, of, starts } = setup({ arm: 'Full' })
    await controller.delegate('root', { post: 'lens-designer', task_id: 't1', brief: 'x' }, never)
    await controller.reorganize('root', { action: 'add-post', post: 'thermal' }, never)
    await assert.rejects(controller.reorganize('root', { action: 'dissolve-post', post: 'lens-designer' }, never), code('TASKS_OPEN'))
    await controller.reorganize('root', { action: 'move-task', post: 'thermal', task_id: 't1' }, never)
    await controller.reorganize('root', { action: 'dissolve-post', post: 'lens-designer' }, never)
    assert.deepEqual(of('reassign'), [{ task_id: 't1', post: 'thermal' }])
    assert.deepEqual(starts.map(start => start.name), ['lens-designer', 'thermal'])
    await assert.rejects(controller.reorganize('root', { action: 'add-post', post: 'mission' }, never), code('POST_INVALID'))
    await assert.rejects(controller.delegate('root', { post: 'lens-designer', task_id: 't9', brief: 'x' }, never), code('POST_UNKNOWN'))
  })

  test('every call uses the first route', async () => {
    const { controller, of } = setup()
    ;(await controller.startCall('root', ROUTE)).end('completed')
    await assert.rejects(controller.startCall('root', { ...ROUTE, model: 'other' }), code('MODEL_LOCKED'))
    await assert.rejects(controller.startCall('root', { ...ROUTE, effort: 'high' }), code('MODEL_LOCKED'))
    await assert.rejects(controller.startCall('root', { ...ROUTE, effort: 'low', purpose: 'compaction' }), code('MODEL_LOCKED'))
    ;(await controller.startCall('root', { ...ROUTE, purpose: 'compaction' })).end('completed')
    assert.equal(of('call-start').length, 2)
    assert.deepEqual(of('call-end').map(args => args.provider_us), [null, null])
  })

  test('a question gets the neutral reply and leaves two signals', () => {
    const { controller, events } = setup({ arm: 'B0' })
    assert.equal(controller.question('root', 'Which one?'), NEUTRAL_REPLY)
    const [refusal, request, reply] = events.slice(-3)
    assert.deepEqual([refusal!.action, request!.action, reply!.action], ['authorize', 'signal', 'signal'])
    assert.equal((request!.args as any).text, 'Which one?')
    assert.equal((reply!.args as any).request_id, (request!.args as any).logical_id)
    assert.deepEqual([reply!.causes, request!.causes], [[request!.source_id], [refusal!.source_id]])
  })

  test('cumulative receipts are charged once, and a transient failure is repeated once', async () => {
    const attempts: number[] = []
    const { controller, events, of } = setup({}, { async run(request, { onReceipt }) {
      attempts.push(request.attempt)
      const running = receiptOf(request, { status: 'running', user_us: 20, system_us: 4 })
      delete (running as any).reconciled
      onReceipt(running)
      onReceipt(running)
      const end = receiptOf(request, request.attempt === 1 ? { status: 'transient' } : {})
      onReceipt(end)
      return { receipt: end, output: 'text' }
    } })
    const result = await controller.runJob('root', JOB, never)
    assert.deepEqual([attempts, result.charged_us, result.output], [[1, 2], 70, 'text'])
    assert.equal(of('retry').length, 1)
    assert.equal(events.find(event => event.action === 'retry')?.role, 'lead')
    assert.equal(of('receipt').length, 4)
    assert.equal(controller.report().spent_us, 70)
    assert.ok(controller.report().qualified)
  })

  test('each of several jobs at once reports its own cost, also when a provider reuses one receipt object', async () => {
    const { controller } = setup({}, { async run(request, { onReceipt }) {
      const receipt: any = { ...receiptOf(request, { status: 'running', user_us: 10, system_us: 0 }) }
      delete receipt.reconciled
      onReceipt(receipt)
      await new Promise(resolve => setImmediate(resolve))
      Object.assign(receipt, receiptOf(request, { user_us: 100, system_us: 0 }))
      return { receipt }
    } })
    const jobs = await Promise.all([1, 2, 3].map(() => controller.runJob('root', JOB, never)))
    assert.deepEqual([jobs.map(job => job.charged_us), controller.report().spent_us], [[100, 100, 100], 300])
  })

  test('a failed attempt is not repeated, and a broken receipt fails the job and the qualification', async () => {
    let runs = 0
    const failing = setup({}, { async run(request) { runs++; return { receipt: receiptOf(request, { status: 'failed' }), output: 'secret' } } })
    const failed = await failing.controller.runJob('root', JOB, never)
    assert.deepEqual([runs, failed.receipt.status, failed.output], [1, 'failed', undefined])
    for (const change of [{ user_us: -1 }, { job: 'job-9' }, { reconciled: false }, { status: 'running' as const }, { extra: 1 },
      { result_sha256: undefined }, { status: 'failed' as const, ...READINGS('job-1') },
      { measurements: [{ quantity: 'mtf', unit: '1', value: 0.4, label: 'made by lens-designer' }] },
      { measurements: [{ quantity: 'best-one', unit: '1', value: 0.4 }] }, { measurements: [{ quantity: 'mtf', unit: 'job-1', value: 0.4 }] },
      { measurements: [{ quantity: 'mtf', unit: '1', value: '0.4' }] }, { measurements: [{ quantity: 'mtf', unit: '1', value: 0.4, axis: 'mine' }] }]) {
      const broken = setup({}, { run: async request => ({ receipt: receiptOf(request, change as unknown as Partial<Receipt>) }) })
      await assert.rejects(broken.controller.runJob('root', JOB, never), code('RECEIPT_INVALID'), JSON.stringify(change))
      assert.ok(!broken.controller.report().qualified)
    }
  })

  test('the budget closes the run at the receipt that reaches it', async () => {
    const { controller, log, of } = setup({ budget_us: 60 })
    await controller.runJob('root', JOB, never)
    assert.equal(controller.report().stop, null)
    await controller.runJob('root', JOB, never)
    assert.equal(controller.report().stop, 'CPU_BUDGET_REACHED')
    assert.equal(controller.report().spent_us, 70)
    assert.equal(of('cancel').length, 0)
    assert.equal(log.length, 1)
    await assert.rejects(controller.startCall('root', ROUTE), code('CPU_BUDGET_REACHED'))
    await assert.rejects(controller.runJob('root', JOB, never), code('CPU_BUDGET_REACHED'))
  })

  test('a mission reviewer sees raw readings alone until its first judgment is sealed', async () => {
    const { controller, events, starts, of } = setup({ arm: 'Full' })
    await controller.runJob('root', JOB, never)
    await controller.runJob('root', JOB, never)
    const input = { kind: 'mission' as const, rules: 'RULE-TEXT', explanations: 'WHY-TEXT', ranking: ['job-2', 'job-1'] }
    await assert.rejects(controller.review('root', { ...input, ranking: ['job-1'] }, never), code('REVIEW_INVALID'))
    const pending = controller.review('root', input, never)
    await new Promise(resolve => setImmediate(resolve))
    const { instance, prompt, end } = starts[0]!
    for (const hidden of ['RULE-TEXT', 'WHY-TEXT', 'job-', 'spent', 'Full', 'root']) assert.ok(!prompt.includes(hidden), hidden)
    const packet = JSON.parse(prompt.slice(prompt.indexOf('{')))
    assert.deepEqual(Object.keys(packet).sort(), ['brief', 'constraints', 'raw'])
    const call = await controller.startCall(instance, ROUTE)
    call.end('completed')
    assert.equal(of('call-end').length, 0, 'the call stays open for the judgment')
    assert.throws(() => controller.submit(instance, { stage: 'disclosure', verdict: 'accept', finding: 'x' }), code('DISCLOSURE_DENIED'))
    await assert.rejects(controller.runJob(instance, JOB, never), code('REVIEWER_READ_ONLY'))
    await controller.runJob('root', JOB, never)
    const disclosure = controller.submit(instance, { stage: 'initial', verdict: 'unknown', finding: 'Evidence is thin.' })
    const shown = JSON.parse(disclosure.slice(disclosure.indexOf('{')))
    assert.equal(shown.initial_sha256, canonicalDigest(packet))
    assert.deepEqual(shown.rank.map((name: string) => packet.raw.find((item: any) => item.case === name).readings[0].value), [0.2, 0.1])
    assert.equal(shown.spent_us, 70, 'the disclosure keeps the cut of the request')
    assert.throws(() => controller.submit(instance, { stage: 'initial', verdict: 'accept', finding: 'x' }), code('JUDGMENT_SEALED'))
    assert.throws(() => controller.submit(instance, { stage: 'disclosure', verdict: 'accept', finding: 'x' }), code('DISCLOSURE_DENIED'))
    ;(await controller.startCall(instance, ROUTE)).end('completed')
    controller.submit(instance, { stage: 'disclosure', verdict: 'reject', finding: 'The ranking rests on one field.' })
    controller.settleCall(instance)
    end()
    const result: any = await pending
    assert.deepEqual([result.complete, result.results_after_the_cut], [true, ['job-3']])
    const order = events.filter(event => event.actor === instance).map(event => event.action).filter(action => action !== 'authorize')
    assert.deepEqual(order, ['call-start', 'packet', 'judgment', 'call-end', 'call-start', 'packet', 'judgment', 'call-end'])
    assert.equal(of('review-late').length, 1)
    assert.equal(of('judgment')[0].delivery_sha256, of('review-material')[0].sha256)
  })

  test('a reviewer that ends early leaves an incomplete review', async () => {
    const { controller, starts } = setup({ arm: 'Full' })
    const pending = controller.review('root', { kind: 'optical' }, never)
    await new Promise(resolve => setImmediate(resolve))
    starts[0]!.end()
    const result: any = await pending
    assert.deepEqual([result.complete, result.judgments], [false, []])
  })

  test('a stop does not wait for a provider that ignores it', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] })
    const silent = setup({}, { run: () => new Promise(() => {}) })
    const job = silent.controller.runJob('root', JOB, never)
    const lost = assert.rejects(job, code('PROVIDER_UNRESPONSIVE'))
    silent.controller.close('WALL_LIMIT_REACHED', 'over')
    t.mock.timers.tick(PROVIDER_GRACE_MS)
    await lost
    const report = silent.controller.finish(true)
    assert.deepEqual([report.stop, report.failed, report.missing], ['WALL_LIMIT_REACHED', true, ['numerical receipt of job-1']])
    assert.equal(silent.of('run-state')[0].pending, true, 'the job may still run')

    const prompt = setup({}, { run: (request, { signal }) => new Promise((resolve) => {
      signal.addEventListener('abort', () => { resolve({ receipt: receiptOf(request, { status: 'cancelled' }) }) })
    }) })
    const cancelled = prompt.controller.runJob('root', JOB, never)
    prompt.controller.close('WALL_LIMIT_REACHED', 'over')
    assert.equal((await cancelled).receipt.status, 'cancelled')
    assert.ok(prompt.controller.finish(true).qualified)

    const review = setup({ arm: 'Full' })
    let told: AbortSignal | undefined
    review.controller.providePackets({ name: 'stuck', freeze: (_request, { signal }) => { told = signal; return new Promise(() => {}) } })
    const stuck = assert.rejects(review.controller.review('root', { kind: 'optical' }, never), code('REVIEW_STOPPED'))
    review.controller.close('WALL_LIMIT_REACHED', 'over')
    t.mock.timers.tick(0)
    await stuck
    assert.equal(told?.aborted, true)
  })

  test('a reading that arrives while a provider prepares a review is reported as late', async () => {
    const { controller, events, starts, of } = setup({ arm: 'Full' })
    let ready = (): void => {}
    controller.providePackets({ name: 'slow', freeze: () => new Promise((resolve) => { ready = () => resolve({ initial: { x: 1 } }) }) })
    await controller.runJob('root', JOB, never)
    const review = controller.review('root', { kind: 'optical' }, never)
    await controller.runJob('root', JOB, never)
    ready()
    while (starts.length === 0) await new Promise(resolve => setImmediate(resolve))
    starts[0]!.end()
    assert.deepEqual((await review as any).results_after_the_cut, ['job-2'])
    const reading = events.findLast(event => event.action === 'receipt')!
    assert.deepEqual(of('review-late'), [{ review: 'review-1', receipt: reading.source_id }])
  })

  test('a fresh instance gets the whole task with a follow-up, and names never clash', async () => {
    const { controller, starts } = setup({ arm: 'Full' })
    await controller.delegate('root', { post: 'lens-designer', task_id: 't1', brief: 'Explore.' }, never)
    await controller.replace('root', { post: 'lens-designer' }, never)
    assert.equal(starts[1]!.name, 'lens-designer-2')
    assert.throws(() => controller.message('root', 'lens-designer', 'Hello.'), /now held by lens-designer-2/)
    controller.message('root', 'lens-designer-2', 'Hello.')
    await assert.rejects(controller.reorganize('root', { action: 'add-post', post: 'lens-designer-2' }, never), code('POST_INVALID'))
    await controller.reorganize('root', { action: 'add-post', post: 'lens-designer-3' }, never)
    await controller.replace('root', { post: 'lens-designer' }, never)
    assert.equal(starts[2]!.name, 'lens-designer-4')

    const failing = setup()
    failing.failNextStart()
    await assert.rejects(failing.controller.delegate('root', { post: 'lens-designer', task_id: 't1', brief: 'Explore.' }, never), /no start/)
    await failing.controller.delegate('root', { post: 'lens-designer', task_id: 't1', brief: 'Go on.' }, never)
    assert.match(failing.starts[0]!.prompt, /Task t1:\nExplore\.[^]*Go on\./)
  })

  test('review texts that are too long are refused, not cut', async () => {
    const { controller } = setup({ arm: 'Full' })
    await controller.runJob('root', JOB, never)
    const long = 'x'.repeat(16_385)
    await assert.rejects(controller.review('root', { kind: 'mission', rules: long, explanations: 'e', ranking: ['job-1'] }, never), code('REVIEW_INVALID'))
  })

  test('an observer that rejects later or leaves early shows in the report', async () => {
    const later = setup()
    later.controller.observe(async () => { throw new Error('sink') })
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(later.controller.report().missing, ['observer failed'])
    const { controller } = setup()
    const leave = controller.observe(() => {})
    leave()
    assert.ok(controller.report().qualified, 'another sink is still there')
    const alone = new RunController({ ...MANIFEST, meter: 'manual' }, capabilitiesOf(MANIFEST, trialFor(MANIFEST, {}).effective), {} as TeamHost)
    alone.observe(() => {})()
    assert.deepEqual(alone.report().missing, ['observer detached'])
  })

  test('an absent or failing observer leaves the run unqualified but working', async () => {
    const { controller } = setup()
    controller.observe(() => { throw new Error('sink') })
    ;(await controller.startCall('root', ROUTE)).end('completed')
    assert.deepEqual(controller.report().missing, ['observer failed'])
    const bare = new RunController({ ...MANIFEST, meter: 'manual' }, capabilitiesOf(MANIFEST, trialFor(MANIFEST, {}).effective), {} as TeamHost)
    assert.deepEqual(bare.report().missing, ['observer absent'])
    assert.throws(() => new RunController(MANIFEST, capabilitiesOf(MANIFEST, trialFor(MANIFEST, {}).effective), {} as TeamHost).assertReady(),
      code('NUMERICAL_PROVIDER_REQUIRED'))
  })
})

test('canonical JSON sorts keys and stays ASCII', () => {
  assert.equal(canonicalJson({ b: [1, { d: 'é', c: null }], a: undefined }), '{"b":[1,{"c":null,"d":"\\u00e9"}]}')
})

test('the contract has no imports, so a consumer can copy it', () => {
  assert.ok(!/^import /m.test(readFileSync(new URL('../../src/team-control/contract.ts', import.meta.url), 'utf8')))
})

test('the workbench does not start with a manifest it could not enforce', t => {
  process.env[RUN_ENV] = '/run.json'
  t.after(() => { delete process.env[RUN_ENV] })
  t.mock.method(process.stderr, 'write', () => true)
  const exits: number[] = []
  // Any other use of the context would fail on this stub.
  const ctx = { get: () => (code: number) => { exits.push(code) } }
  assert.throws(() => { applyWorkbench(ctx as never, {} as never) }, /not supported in the workbench/)
  assert.deepEqual(exits, [1])
})
