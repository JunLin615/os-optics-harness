/** The policy of a managed run without a runtime: manifest, capabilities, call gate, shell rules and controller. */
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply as applyWorkbench } from '../../src/index.ts'
import { CallGate } from '../../src/team-control/call-gate.ts'
import { capabilitiesOf, trialFor } from '../../src/team-control/capabilities.ts'
import { canonicalDigest, canonicalJson, sha256 } from '../../src/team-control/canonical.ts'
import { parseManifest, PROVIDER_GRACE_MS, RUN_ENV, RunControlError, type DeliveryProvider, type NumericalProvider, type NumericalRequest, type Receipt, type Assignment, type RunEvent, type RunManifest } from '../../src/team-control/contract.ts'
import { NEUTRAL_REPLY, REVIEWER_PERSONA, RunController, jobOperation, type Call, type HistoryEntry, type JobInput, type Outbound, type TeamHost } from '../../src/team-control/controller.ts'
import { CONDITIONS, PRESCRIPTIONS, RESULTS, RUNTIME_OMITS } from '../../src/team-control/review-packet.ts'
import { endOf, readManagedRun } from '../../src/team-control/install.ts'
import { inspectionRefusal, kitUse, launched, portfolioRefusal, shellCommands, shellRefusal } from '../../src/team-control/shell-rules.ts'
import { jobInputs, teamTools } from '../../src/team-control/tools.ts'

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

const ASSIGNMENT: Assignment = { schema: 'os-optics.assignment.v1', roster: 'fixed', execution: 'posts', reviews: [], secretary: false }
const TEAM = { arm: 'B1', assignment: ASSIGNMENT } as const
const REVIEWS = ['optical', 'mission'] as const

describe('assignment', () => {
  test('job operation is limited to the directly requested command', () => {
    assert.equal(jobOperation(['os-optics-kit', 'tolerance', '--draw-only']), 'tolerance-sampling')
    assert.equal(jobOperation(['os-optics-kit', 'tolerance', 'plate.json']), 'mixed')
    assert.equal(jobOperation(['os-optics-kit', 'tolerance', '--replay-samples', 'frozen']), 'tolerance-evaluation')
    assert.equal(jobOperation(['os-optics-kit', 'tolerance', '--plan-only']), 'other')
    assert.equal(jobOperation(['os-optics-kit', 'optimize']), 'mixed')
    assert.equal(jobOperation(['python', 'os-optics-kit', 'dfx', 'check']), 'other')
    assert.equal(jobOperation(['os-optics-kit', 'dfx', 'check']), 'dfx')
  })
  const parsed = (assignment: unknown, arm = 'B1') => parseManifest({ ...MANIFEST, arm, assignment })
  const rights = (change: Partial<Assignment>, arm: RunManifest['arm'] = 'B1', env = {}) => {
    const manifest = { arm, max_calls: 4, assignment: { ...ASSIGNMENT, ...change } }
    return capabilitiesOf(manifest, trialFor(manifest, env).effective)
  }

  test('is optional, complete and fits its arm', () => {
    assert.ok(!Object.hasOwn(parseManifest(MANIFEST), 'assignment'))
    assert.deepEqual(parsed({ ...ASSIGNMENT }).assignment, ASSIGNMENT)
    const { secretary: _, ...short } = ASSIGNMENT
    for (const bad of [null, {}, short, { ...ASSIGNMENT, more: 1 }, { ...ASSIGNMENT, schema: 'os-optics.assignment.v2' }, { ...ASSIGNMENT, roster: 'toString' },
      { ...ASSIGNMENT, execution: 'nobody' }, { ...ASSIGNMENT, reviews: ['optical', 'optical'] }, { ...ASSIGNMENT, reviews: 'optical' }, { ...ASSIGNMENT, roster: 'flexible' }]) {
      assert.throws(() => parsed(bad), code('RUN_MANIFEST_INVALID'), JSON.stringify(bad))
    }
    for (const bad of [{ execution: 'posts' }, { reviews: ['optical'] }, { secretary: true }]) {
      assert.throws(() => parsed({ ...ASSIGNMENT, roster: 'single', execution: 'owner', ...bad }, 'B0'), code('RUN_MANIFEST_INVALID'))
    }
  })

  test('gives six combinations, and a fixed and a flexible team with equal support differ in the roster alone', () => {
    const show = ({ posts, delegate, reorganize, moveTasks, ownerExecutes, reviews, secretary }: ReturnType<typeof rights>) =>
      [posts.join(' '), delegate, reorganize, moveTasks, ownerExecutes, reviews.length, secretary]
    assert.deepEqual(show(rights({ roster: 'single', execution: 'owner' }, 'B0')), ['designer', false, false, false, true, 0, false])
    assert.deepEqual(show(rights({})), ['lead executor', true, false, false, false, 0, false])
    assert.deepEqual(show(rights({ reviews: REVIEWS })), ['lead executor', true, false, false, false, 2, false])
    assert.deepEqual(show(rights({ secretary: true })), ['lead executor secretary', true, false, false, false, 0, true])
    const [fixed, flexible] = [rights({ reviews: REVIEWS, secretary: true }), rights({ roster: 'flexible', reviews: REVIEWS, secretary: true }, 'Full')]
    assert.deepEqual(show(fixed), ['lead executor secretary', true, false, false, false, 2, true])
    assert.deepEqual({ ...flexible, reorganize: false, moveTasks: false }, fixed)
    assert.ok(flexible.reorganize && flexible.moveTasks)
    // The old arm of the same name still has its four posts, and the tag overrides no explicit choice.
    assert.deepEqual(capabilitiesOf({ arm: 'B1', max_calls: 4 }, trialFor({ arm: 'B1' }, {}).effective).posts.length, 4)
    assert.deepEqual(show(rights({ roster: 'flexible', reviews: ['mission'] }, 'Full')), ['lead executor', true, true, true, false, 1, false])
  })

  test('gives both teams one policy, and a policy of the host has to agree', () => {
    const manifest = (roster: 'fixed' | 'flexible') => ({ arm: roster === 'fixed' ? 'B1' : 'Full', assignment: { ...ASSIGNMENT, roster, reviews: ['optical'], secretary: true } }) as const
    assert.equal(trialFor(manifest('fixed'), {}).sha256, trialFor(manifest('flexible'), {}).sha256)
    const host = { team_arch: 'farema', host_guard: false, method_inheritance: false, mission_review: 'off' }
    trialFor(manifest('fixed'), { OS_OPTICS_FAREMA: JSON.stringify(host) })
    for (const change of [{ mission_review: 'staged' }, { optical_review: false }, { secretary_handoff: false }, { task_persistence: false }, { team_arch: 'conventional_ma' }]) {
      assert.throws(() => trialFor(manifest('fixed'), { OS_OPTICS_FAREMA: JSON.stringify({ ...host, ...change }) }), code('RUN_POLICY_CONFLICT'), JSON.stringify(change))
    }
  })

  test('the shell of a member that executes nothing only reads, and the owner may select what exists', () => {
    const rule = (command: string, owner: boolean) => inspectionRefusal(command, { owner, pwsh: false })?.code
    for (const command of ['ls -la', 'cat project.json', "sed -n '1,5p' a.txt", 'jq .components project.json', 'os-optics-kit node show HEAD', 'os-optics-kit summary run',
      'os-optics-kit materials', 'os-optics-kit materials --id G1', 'os-optics-kit node portfolio list',
      'grep -c x a.json 2>/dev/null', 'cd out && ls | head']) assert.deepEqual([rule(command, true), rule(command, false)], [undefined, undefined], command)
    for (const command of ['os-optics-kit node commit project.json --message x', 'os-optics-kit node portfolio add HEAD --expect 0', 'os-optics-kit node mark HEAD chosen',
      'ls && os-optics-kit node portfolio close --expect 1']) assert.equal(rule(command, true), undefined, command)
    assert.equal(rule('os-optics-kit node commit project.json', false), 'EXECUTION_RESERVED')
    assert.equal(rule('os-optics-kit node portfolio close', false), 'OWNER_ONLY')
    for (const command of ['cat > project.json <<EOF\n{}\nEOF', 'echo {} > a.json', 'cp a.json project.json', 'mv a b', 'rm a', "sed -i 's/1/2/' project.json", 'touch run.py',
      'python3 run.py', 'os-optics-kit edit project.json', 'os-optics-kit dfx project.json', 'os-optics-kit tolerance x', 'os-optics-kit node checkout HEAD',
      'os-optics-kit materials --id G1 --nm 550', 'os-optics-kit node reproduce HEAD', 'os-optics project run project.json', 'bash -c "cp a b"', 'echo $(cp a b)', 'git checkout -- .', 'tee a', 'find . -delete', 'ln -s a b', 'mkdir x',
      'os-optics-kit node commit $(python3 x)', 'os-optics-kit node commit a > project.json']) {
      for (const owner of [true, false]) assert.equal(rule(command, owner), 'EXECUTION_RESERVED', command)
    }
    // What it wrote as a note is no design and no evidence, and a word in a message is no request for help.
    for (const command of ['commit plan.md', 'commit ./plan.MD -m x', 'commit project.json --metrics plan.md', 'commit project.json --metrics=plan.md', 'commit project.json --artifact report=plan.md',
      'commit --branch s1.json plan.md', 'commit /dev/stdin', 'commit plan*', 'commit {plan.md,a.json}', 'commit project.json --metr plan.md', 'checkout HEAD --out help', 'solution start alt --title "help the edge"',
      'commit plan.md -m "may help here"', 'commit plan.md -m"x"']) assert.equal(rule(`os-optics-kit node ${command}`, true), 'EXECUTION_RESERVED', command)
    for (const command of ['os-optics-kit node commit a.json -m "may help"', 'sort plan.md --outp=project.json', 'git diff --outpu=project.json']) assert.equal(rule(command, false), 'EXECUTION_RESERVED', command)
    for (const command of ['commit out/project.json --metrics out/m.json --solution s2 -m "Better than plan.md" --no-mark', 'commit --help', 'log --help',
      'commit project.json -m "may help here"', 'commit project.json -m"Smaller edge"', 'mark HEAD chosen -m "help"', 'mark HEAD chosen -m"may help"']) assert.equal(rule(`os-optics-kit node ${command}`, true), undefined, command)
  })

  test('what a command starts is reported in words of the tools alone', () => {
    for (const [command, words] of [
      ['os-optics-kit study imaging evaluate secret.json --measure', ['os-optics-kit', 'study', 'imaging', 'evaluate']], ['python3 -m os_optics_kit tolerance my-spec.json', ['os-optics-kit', 'tolerance']],
      ['os-optics project evaluate project.json', ['os-optics', 'project', 'evaluate']], ['python3 private_name.py', ['python']], ['./solve x', ['other']],
      ['cd private && os-optics-kit node show n-1', ['os-optics-kit', 'node', 'show']]] as const) assert.deepEqual(launched(command), words)
    assert.deepEqual(launched(['/opt/bin/os-optics-kit', 'dfx', 'project.json']), ['os-optics-kit', 'dfx'])
    assert.deepEqual(launched(['bash', '-c', 'os-optics-kit sweep x']), ['os-optics-kit', 'sweep'])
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
    assert.ok(full.delegate && full.sharedHistory && full.replace && full.reorganize && full.moveTasks)
    assert.ok(!b1.moveTasks && !rights('B0', 4).moveTasks)
    assert.deepEqual(full.reviews, ['optical', 'mission'])
  })

  test('each FAREMA control narrows its own capability', () => {
    const base = { team_arch: 'farema', host_guard: false }
    assert.deepEqual(rights('Full', 4, { ...base, optical_review: false }).reviews, ['mission'])
    assert.deepEqual(rights('Full', 4, { ...base, mission_review: 'off' }).reviews, ['optical'])
    const fixed = rights('Full', 4, { ...base, task_persistence: false })
    assert.ok(!fixed.replace && !fixed.moveTasks && fixed.reorganize)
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
      'os-optics-kit materials', 'os-optics-kit materials --list --nm 450 550 --limit=5 --offset 10', 'os-optics-kit materials --id G1',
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
      'os-optics-kit materials --id G1 --nm 550', 'os-optics-kit materials --nm=550 --id=G1', 'os-optics-kit materials --i G1 --n=550',
      'os-optics-kit cases verify x', 'os-optics-kit node teleport', 'python3 -m os_optics_kit optimize x', 'python3 x -m os_optics_kit node log',
      '[[ -f a ]] && python3 x', '[[ -f a ]]; python3 x', '[[ -n $(python3 x) && y ]]', 'echo [[ ; python3 x', "'[[' a ; python3 x", 'case x in a|b) ls;; c|d) python3 x;; esac',
      'case x in a) ls;; esac; python3 x', 'case x in a) ls;; esac | python3 x', 'case x in esac; python3 x', 'case x in $(python3 x)) ls;; esac',
      'case x in a) ls;; esac\npython3 x', 'echo case x in; python3 x', "git -c diff.external='python3 x' diff", 'git config diff.external x', 'sort --compress-program=python3 x']) {
      assert.equal(metered(command), 'NUMERICAL_ROUTE_REQUIRED', command)
    }
    assert.equal(shellRefusal('python3 run.py', { owner: true, metered: false }), undefined)
    assert.equal(metered('P=ls; $P x'), undefined)
    for (const command of ['P=python3; $P x', 'P=ls; while true; do $P x; P=python3; done', 'P=ls; for f in *; do $P $f; P=python3; done']) assert.equal(metered(command), 'NUMERICAL_ROUTE_REQUIRED', command)
    assert.match(shellRefusal('"$PY" x.py', { owner: true, metered: true })!.reason, /"\$PY x\.py" is not one/)
  })

  test('only the owner changes the portfolio and nobody writes its events', () => {
    const rule = (command: string, owner: boolean) => shellRefusal(command, { owner, metered: false })?.code
    assert.equal(rule('os-optics-kit node portfolio replace a b', false), 'OWNER_ONLY')
    assert.equal(rule('cd x && python3 -m os_optics_kit node portfolio close', false), 'OWNER_ONLY')
    assert.equal(rule('os-optics-kit node portfolio close', true), undefined)
    for (const read of ['status', 'list', 'snapshot', 'replay']) assert.equal(rule(`os-optics-kit node portfolio ${read}`, false), undefined, read)
    for (const change of ['init', 'add', 'remove', 'replace', 'restore', 'export']) {
      assert.deepEqual([rule(`os-optics-kit node portfolio ${change}`, false), rule(`os-optics-kit node portfolio ${change}`, true)], ['OWNER_ONLY', undefined], change)
    }
    for (const owner of [true, false]) assert.equal(rule('os-optics-kit node portfolio event receipt', owner), 'HOST_ONLY')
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
    // A verb in a variable that the line sets is read.
    for (const command of ['v=close; os-optics-kit node portfolio $v', 'export v=close && os-optics-kit node portfolio "${v}"', 'K="python3 -m os_optics_kit"; $K node portfolio close',
      'for v in list close; do os-optics-kit node portfolio "$v"; done', 'v=close; bash -c "os-optics-kit node portfolio $v"', '(v=close; os-optics-kit node portfolio $v)']) {
      assert.deepEqual([rule(command, false), rule(command, true)], ['OWNER_ONLY', undefined], command)
    }
    // Any other could be the lead's or the host's.
    for (const command of ['os-optics-kit node portfolio $v', 'os-optics-kit node portfolio "${1:-list}"', 'os-optics-kit node portfolio $(cat verb)', "bash -c 'os-optics-kit node portfolio $V'",
      'if [ -f x ]; then v=close; else v=list; fi; os-optics-kit node portfolio $v', 'v=list; (v=close); read v < verb; os-optics-kit node portfolio $v', 'case $x in a) v=close;; *) v=list;; esac; os-optics-kit node portfolio $v',
      'v=close; [ -f x ] && v=list; os-optics-kit node portfolio $v', 'v=close; [ -f x ] || v=list; os-optics-kit node portfolio $v', 'v=close; [ -f x ] && { v=list; }; os-optics-kit node portfolio $v']) {
      assert.deepEqual([rule(command, false), rule(command, true)], ['COMMAND_UNCLEAR', 'COMMAND_UNCLEAR'], command)
    }
    for (const command of ['os-optics-kit node --requirement "$r" portfolio list', 'os-optics-kit node portfolio snapshot $n', "echo 'os-optics-kit node portfolio $v'", 'v=list; (v=close); os-optics-kit node portfolio $v']) assert.equal(rule(command, false), undefined, command)
    assert.equal(portfolioRefusal(['/opt/bin/os-optics-kit', 'node', 'portfolio', 'add', 'x'], false)?.code, 'OWNER_ONLY')
  })

  test('deep nesting, long loops and values that double are read in a moment', () => {
    const started = performance.now()
    for (const command of ['"$('.repeat(8000), '$('.repeat(8000), `${'$('.repeat(3000)}x${')'.repeat(3000)}`, '$(('.repeat(8000), 'bash '.repeat(8000), "eval '".repeat(4000),
      `a=xxxxxxxx; ${'a=$a$a; '.repeat(400)}ls $a`, `for a in {1..60}; do for b in {1..60}; do ${'ls $a $b; '.repeat(1000)}done; done`, 'for a in 1 2 3; do '.repeat(300)]) {
      assert.equal(shellRefusal(command, { owner: false, metered: false }), undefined, command.slice(0, 40))
    }
    assert.equal(shellRefusal(`a=xxxxxxxx; ${'$a = "$a$a"; '.repeat(400)}`, { owner: false, metered: false, pwsh: true }), undefined)
    // What stands too deep to be read is no file command.
    assert.equal(shellRefusal(`${'echo $('.repeat(3000)}python3 x${')'.repeat(3000)}`, { owner: true, metered: true })?.code, 'NUMERICAL_ROUTE_REQUIRED')
    assert.ok(performance.now() - started < 10_000)
  })

  test('tells a command that uses the Kit, and one that closes the delivery', () => {
    for (const command of ['ls -la', 'cat notes/os-optics-kit.md', 'grep x portfolio']) assert.equal(kitUse(command), undefined, command)
    for (const command of ['cd x && os-optics-kit node log', 'python3 -m os_optics_kit node show HEAD', "bash -c 'os-optics-kit node portfolio list'"]) {
      assert.deepEqual(kitUse(command), { closes: false }, command)
    }
    for (const command of ['os-optics-kit node portfolio close', 'ls; os-optics-kit node log; os-optics-kit node portfolio close']) {
      assert.deepEqual(kitUse(command), { closes: true }, command)
    }
    assert.deepEqual(kitUse(['os-optics-kit', 'optimize', 'x.json']), { closes: false })
    assert.equal(kitUse(['python3', 'run.py']), undefined)
  })
})

// ---- the controller on a stand-in host

const ROUTE = { provider: 'p', model: 'm', effort: null, purpose: 'conversation' }
const never = new AbortController().signal

function setup(change: Partial<RunManifest> = {}, provider: Partial<NumericalProvider> = {}, farema?: object) {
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
    async dismiss(instances) { log.push(`dismiss ${instances.join(' ')}`) },
    stopAll(reason) { log.push(`stop ${reason}`) },
  }
  const controller = new RunController(manifest, capabilitiesOf(manifest,
    trialFor(manifest, farema === undefined ? {} : { OS_OPTICS_FAREMA: JSON.stringify(farema) }).effective), host)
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
const RUNNING = { status: 'running', user_us: 1, system_us: 0, wall_us: 1, reconciled: false } as const
const READINGS = (job: string): Pick<Receipt, 'measurements'> => ({ measurements: [{ quantity: 'mtf', unit: '1', value: Number(job.slice(4)) / 10 }] })
/** The request a reviewer's model gets, as the runtime builds it. */
const requestOf = (prompt: string, tools: string[] = [], change: Partial<Outbound> = {}): Outbound => ({
  system: REVIEWER_PERSONA, tools: ['review_submit'], sha256: 'c'.repeat(64),
  messages: [{ role: 'user', text: `Agent lead sent a message: ${prompt}` }, ...tools.flatMap(text => [{ role: 'assistant', text: '' }, { role: 'tool', text }])],
  ...change,
})
const packetIn = (text: string): any => JSON.parse(text.slice(text.lastIndexOf('\n') + 1))
/** The runtime's own line before a provider's packet. */
const supplementIn = (text: string): any => JSON.parse(text.split('\n').at(-2)!)
/** The event that names the result of a job. */
const receiptOfJob = (events: readonly RunEvent[], job: string): string => events.findLast(event => event.action === 'receipt' && event.args.job === job)!.source_id
const settle = (): Promise<void> => new Promise(resolve => setImmediate(resolve))
async function read(controller: RunController, instance: string, request: Outbound, outcome = 'completed'): Promise<Call> {
  const call = await controller.startCall(instance, ROUTE)
  call.sends(request)
  call.end(outcome)
  return call
}
const JOB = { kind: 'optics' as const, input_sha256: 'a'.repeat(64), input_document: '{}', inputs: [], environment: {}, argv: ['x'], launch: ['x'], cwd: '/w' }
/** Ask for a job and run it at once. */
const compute = async (controller: RunController, actor: string, { task_id, ...input }: JobInput & { task_id?: string }, signal: AbortSignal) =>
  controller.runJob(controller.checkJob(actor, task_id), input, signal)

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

  test('a lead without execution starts no job, its executor does, and only a flexible roster moves the task', async () => {
    for (const [arm, roster] of [['B1', 'fixed'], ['Full', 'flexible']] as const) {
      const { controller, of } = setup({ arm, assignment: { ...ASSIGNMENT, roster, reviews: REVIEWS, secretary: true } })
      assert.deepEqual([controller.executes('root'), controller.metered], [false, true])
      assert.throws(() => controller.checkJob('root', undefined), code('EXECUTION_RESERVED'))
      await controller.delegate('root', { post: 'executor', task_id: 't1', brief: 'x' }, never)
      await compute(controller, 's1', { ...JOB, source: { call: 'c1', launched: ['python'], designs: ['d'.repeat(64)] } }, never)
      assert.deepEqual(of('job')[0].attribution, { action: 'c1', origin: 'team', operation: 'other', design_sha256: 'd'.repeat(64) })
      assert.deepEqual(of('job-source'), [{ job: 'job-1', origin: 'team', call: 'c1', launched: ['python'], designs: ['d'.repeat(64)] }])
      await assert.rejects(controller.delegate('root', { post: 'helper', task_id: 't2', brief: 'x' }, never), code('POST_UNKNOWN'))
      const move = controller.reorganize('root', { action: 'move-task', post: 'secretary', task_id: 't1' }, never)
      if (roster === 'fixed') {
        await assert.rejects(move, code('CAPABILITY_ABSENT'))
        await assert.rejects(controller.reorganize('root', { action: 'add-post', post: 'helper' }, never), code('CAPABILITY_ABSENT'))
      } else await move
      assert.deepEqual(of('reassign'), roster === 'fixed' ? [] : [{ task_id: 't1', post: 'secretary' }])
      const { requested, effective } = of('run-start')[0].assignment
      assert.deepEqual([requested.roster, effective], [roster, { roster, execution: 'posts', reviews: ['optical', 'mission'], secretary: true, reorganize: roster === 'flexible' }])
      assert.equal(controller.report().assignment?.roster, roster)
    }
  })

  test('a result names the design it belongs to, or says that nobody knows it', async () => {
    const { controller, of } = setup({ arm: 'B0' }, { run: async request => ({ receipt: receiptOf(request, {}), ...(request.job === 'job-1' ? { design_sha256: 'd'.repeat(64) } : {}) }) })
    for (let i = 0; i < 2; i++) await compute(controller, 'root', JOB, never)
    assert.deepEqual(of('job-design'), [{ job: 'job-1', execution: 'x-job-1-1', design: 'd'.repeat(64) }, { job: 'job-2', execution: 'x-job-2-1', design: null }])
  })

  test('the secretary keeps a record that everybody and every new instance reads, and runs nothing', async () => {
    const { controller, of, starts } = setup({ ...TEAM, assignment: { ...ASSIGNMENT, secretary: true } })
    await controller.delegate('root', { post: 'secretary', task_id: 'notes', brief: 'Keep the record.' }, never)
    assert.throws(() => controller.checkJob('s1', 'notes'), code('EXECUTION_RESERVED'))
    assert.throws(() => controller.keepRecord('root', { brief: 'x' }), code('SECRETARY_ONLY'))
    assert.throws(() => controller.keepRecord('s1', {}), code('RECORD_INVALID'))
    controller.keepRecord('s1', { decisions: 'Keep the first form.', open_items: 'The edge.' })
    assert.deepEqual(of('record').map(args => args.kind), ['decisions', 'open_items'])
    await controller.delegate('root', { post: 'executor', task_id: 't1', brief: 'x' }, never)
    assert.match(starts[1]!.prompt, /The team's record:\ndecisions: Keep the first form\.\nopen_items: The edge\./)
    assert.ok(JSON.stringify(controller.readHistory('root')).includes('Keep the first form.'))
    assert.ok(!setup(TEAM).controller.isSecretary('s1'))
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
    assert.equal(controller.question('root', ['Which one?']), NEUTRAL_REPLY)
    const [refusal, request, reply] = events.slice(-3)
    assert.deepEqual([refusal!.action, request!.action, reply!.action], ['authorize', 'signal', 'signal'])
    assert.equal((request!.args as any).text, 'Which one?')
    assert.equal((reply!.args as any).request_id, (request!.args as any).logical_id)
    assert.deepEqual([reply!.causes, request!.causes], [[request!.source_id], [refusal!.source_id]])
  })

  test('each question of one call is a request of its own, and a long one is marked and kept whole elsewhere', () => {
    const { controller, events, of } = setup({ arm: 'B0' })
    const long = 'é'.repeat(20_000)
    assert.equal(controller.question('root', ['Which form?', long]), NEUTRAL_REPLY)
    const signals = of('signal')
    const [first, answer, second, other] = signals
    assert.deepEqual(signals.map(signal => signal.kind), ['request', 'reply', 'request', 'reply'])
    assert.notEqual(first.logical_id, second.logical_id)
    assert.equal(new Set(signals.map(signal => signal.transmission)).size, 4)
    assert.deepEqual([answer.request_id, other.request_id], [first.logical_id, second.logical_id])
    assert.equal(first.text, 'Which form?')
    assert.ok(second.text.length <= 16_384 && second.text.endsWith('[cut: the whole text has 20000 characters]'))
    assert.deepEqual(of('question-text'), [{ logical_id: second.logical_id, text: long }])
    assert.equal(events.filter(event => event.action === 'authorize' && event.args.operation === 'question').length, 1)
  })

  test('only a post with an unfinished task computes, and a moved task takes that right along', async () => {
    const runs: string[] = []
    const { controller, of, log } = setup({ arm: 'Full' }, { run: async (request) => { runs.push(request.job); return { receipt: receiptOf(request, {}) } } })
    await controller.delegate('root', { post: 'lens-designer', task_id: 't1', brief: 'x' }, never)
    await compute(controller, 's1', JOB, never)
    assert.equal(of('job')[0].task_id, 't1', 'the job names the one task it can serve')
    await controller.reorganize('root', { action: 'move-task', post: 'imaging-optimizer', task_id: 't1' }, never)
    // The former holder keeps its post and stays live. It has no mandate any more.
    assert.ok(controller.admits('s1') && !log.some(line => line.startsWith('retire')))
    await assert.rejects(compute(controller, 's1', JOB, never), code('TASK_REQUIRED'))
    await assert.rejects(compute(controller, 's1', { ...JOB, task_id: 't1' }, never), code('TASK_UNKNOWN'))
    assert.deepEqual(runs, ['job-1'])
    // It is told at its next step, once, and not woken for it.
    assert.ok(!log.some(line => line.startsWith('send s1')))
    assert.match(controller.takeNotice('s1')!, /Task t1 has moved from your post to imaging-optimizer\.[^]*cannot start numerical jobs/)
    assert.deepEqual([controller.takeNotice('s1'), controller.takeNotice('s2')], [undefined, undefined])
    await compute(controller, 's2', JOB, never)
    // With two tasks the job has to name one.
    await controller.delegate('root', { post: 'imaging-optimizer', task_id: 't2', brief: 'y' }, never)
    await assert.rejects(compute(controller, 's2', JOB, never), code('TASK_REQUIRED'))
    await compute(controller, 's2', { ...JOB, task_id: 't2' }, never)
    assert.deepEqual(of('job').map(job => job.task_id), ['t1', 't1', 't2'])
    controller.finishTask('s2', { task_id: 't1', result: 'r' })
    controller.finishTask('s2', { task_id: 't2', result: 'r' })
    await assert.rejects(compute(controller, 's2', JOB, never), code('TASK_REQUIRED'))
    // A task that comes back leaves no stale notice.
    await controller.delegate('root', { post: 'lens-designer', task_id: 't3', brief: 'z' }, never)
    await controller.reorganize('root', { action: 'move-task', post: 'imaging-optimizer', task_id: 't3' }, never)
    await controller.reorganize('root', { action: 'move-task', post: 'lens-designer', task_id: 't3' }, never)
    assert.equal(controller.takeNotice('s1'), undefined)
    // The notice says how things are when it is read, not when the task moved.
    await controller.reorganize('root', { action: 'move-task', post: 'imaging-optimizer', task_id: 't3' }, never)
    await controller.delegate('root', { post: 'lens-designer', task_id: 't4', brief: 'new' }, never)
    assert.match(controller.takeNotice('s1')!, /^Task t3 has moved from your post to imaging-optimizer\. Do no more work on it\.\nYour unfinished tasks: t4\.$/)
  })

  test('a job in flight when its task moves is settled, but not repeated for the former holder', async () => {
    let end = (_change: Partial<Receipt>): void => {}
    const { controller, of } = setup({ arm: 'Full' }, { run: (request, { onReceipt }) => new Promise((resolve) => {
      onReceipt(receiptOf(request, RUNNING))
      end = change => { resolve({ receipt: receiptOf(request, change) }) }
    }) })
    await controller.delegate('root', { post: 'lens-designer', task_id: 't1', brief: 'x' }, never)
    const job = compute(controller, 's1', JOB, never)
    assert.match(await controller.reorganize('root', { action: 'move-task', post: 'imaging-optimizer', task_id: 't1' }, never), /go on: job-1\./)
    end({ status: 'transient' })
    assert.equal((await job).receipt.status, 'transient')
    assert.deepEqual([of('retry').length, controller.report().spent_us], [0, 35])
  })

  test('without persistent tasks no other post or instance succeeds the first one', async () => {
    const { controller, of } = setup({ arm: 'Full' }, {}, { team_arch: 'farema', host_guard: false, task_persistence: false })
    await controller.delegate('root', { post: 'lens-designer', task_id: 't1', brief: 'x' }, never)
    await assert.rejects(controller.reorganize('root', { action: 'move-task', post: 'imaging-optimizer', task_id: 't1' }, never), code('CAPABILITY_ABSENT'))
    await assert.rejects(controller.replace('root', { post: 'lens-designer' }, never), code('CAPABILITY_ABSENT'))
    await assert.rejects(controller.reorganize('root', { action: 'dissolve-post', post: 'lens-designer' }, never), /must be finished first: t1/)
    assert.equal(of('reassign').length, 0)
    await compute(controller, 's1', JOB, never)
  })

  test('cumulative receipts are charged once, and a transient failure is repeated once', async () => {
    const attempts: number[] = []
    const { controller, events, of } = setup({}, { async run(request, { onReceipt }) {
      attempts.push(request.attempt)
      const running = receiptOf(request, { status: 'running', user_us: 20, system_us: 4 })
      // Both forms say that the job goes on.
      if (request.attempt === 1) delete (running as any).reconciled
      else (running as any).reconciled = false
      onReceipt(running)
      onReceipt(running)
      const end = receiptOf(request, request.attempt === 1 ? { status: 'transient' } : {})
      onReceipt(end)
      return { receipt: end, output: 'text' }
    } })
    const result = await compute(controller, 'root', JOB, never)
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
    const jobs = await Promise.all([1, 2, 3].map(() => compute(controller, 'root', JOB, never)))
    assert.deepEqual([jobs.map(job => job.charged_us), controller.report().spent_us], [[100, 100, 100], 300])
  })

  test('a failed attempt is not repeated, and a broken receipt fails the job and the qualification', async () => {
    let runs = 0
    const failing = setup({}, { async run(request) { runs++; return { receipt: receiptOf(request, { status: 'failed' }), output: 'a traceback' } } })
    const failed = await compute(failing.controller, 'root', JOB, never)
    assert.deepEqual([runs, failed.receipt.status, failed.output], [1, 'failed', 'a traceback'])
    for (const change of [{ user_us: -1 }, { job: 'job-9' }, { reconciled: false }, { status: 'running' as const }, { extra: 1 },
      { result_sha256: undefined }, { status: 'failed' as const, ...READINGS('job-1') },
      { measurements: [{ quantity: 'mtf', unit: '1', value: 0.4, label: 'made by lens-designer' }] },
      { measurements: [{ quantity: 'best-one', unit: '1', value: 0.4 }] }, { measurements: [{ quantity: 'mtf', unit: 'job-1', value: 0.4 }] },
      { measurements: [{ quantity: 'mtf', unit: '1', value: '0.4' }] }, { measurements: [{ quantity: 'mtf', unit: '1', value: 0.4, axis: 'mine' }] }]) {
      const broken = setup({}, { run: async request => ({ receipt: receiptOf(request, change as unknown as Partial<Receipt>) }) })
      await assert.rejects(compute(broken.controller, 'root', JOB, never), code('RECEIPT_INVALID'), JSON.stringify(change))
      assert.ok(!broken.controller.report().qualified)
      // What it cost counts, unless the receipt is for another job. A negative counter adds nothing.
      const cost = 'job' in change ? 0 : 'user_us' in change ? 5 : 35
      assert.deepEqual([broken.controller.report().spent_us, broken.of('job-unsettled')], [cost, [{ job: 'job-1', charged_us: cost }]], JSON.stringify(change))
      assert.equal(broken.of('receipt').length, 0, 'a refused receipt is no receipt event')
    }
  })

  test('the readings of a refused receipt are charged but never published', async () => {
    const full = { result_sha256: 'b'.repeat(64), measurements: [{ quantity: 'mtf' as const, unit: '1', value: 0.987 }] }
    const unreconciled: NumericalProvider['run'] = async request => ({ receipt: receiptOf(request, { reconciled: false, ...full }) })
    const early: NumericalProvider['run'] = async (request, { onReceipt }) => { onReceipt(receiptOf(request, full)); throw new Error('lost') }
    const reversed: NumericalProvider['run'] = async (request, { onReceipt }) => {
      onReceipt(receiptOf(request, full))
      return { receipt: receiptOf(request, { ...full, user_us: 40 }) }
    }
    // The changed receipt of the last one reports 10 us more, which were spent as well.
    for (const [run, failure, spent] of [[unreconciled, code('RECEIPT_INVALID'), 70], [early, /lost/, 70], [reversed, code('RECEIPT_INVALID'), 80]] as const) {
      const { controller, starts, of } = setup({ arm: 'Full' }, { run: (request, host) => request.job === 'job-1' ? Promise.resolve({ receipt: receiptOf(request, {}) }) : run(request, host) })
      await compute(controller, 'root', JOB, never)
      const review = controller.review('root', { kind: 'optical' }, never)
      await settle()
      await assert.rejects(compute(controller, 'root', JOB, never), failure)
      assert.equal(controller.report().spent_us, spent, 'the cost counts')
      starts[0]!.end()
      assert.deepEqual((await review as any).results_after_the_cut, ['job-2'])
      const events = of('review-late')
      assert.equal(events.length, 1)
      assert.ok(!JSON.stringify(of('receipt')).includes('0.987'), 'no event holds them either')
      assert.ok(!JSON.stringify(controller.readHistory('root')).includes('0.987'))
      const rank = { kind: 'mission' as const, rules: 'r', explanations: 'e' }
      await assert.rejects(controller.review('root', { ...rank, ranking: ['job-1', 'job-2'] }, never), code('REVIEW_INVALID'))
      const mission = controller.review('root', { ...rank, ranking: ['job-1'] }, never)
      await settle()
      const packet = packetIn(starts[1]!.prompt)
      assert.deepEqual(packet.raw.map((row: any) => [row.status, row.readings.length]).sort(), [['succeeded', 1], ['unknown', 0]])
      assert.ok(!starts[1]!.prompt.includes('0.987'))
      starts[1]!.end()
      await mission
    }
  })

  test('refused receipts still use up the budget, also after an earlier bad one', async () => {
    const odd = { measurements: [{ quantity: 'rms_spot', unit: 'um', value: 1 }] } as unknown as Partial<Receipt>
    const costly = setup({ budget_us: 1000 }, { run: async request => ({ receipt: receiptOf(request, { ...odd, user_us: 900_000 }) }) })
    await assert.rejects(compute(costly.controller, 'root', JOB, never), code('RECEIPT_INVALID'))
    assert.deepEqual([costly.controller.report().spent_us, costly.controller.report().stop], [900_005, 'CPU_BUDGET_REACHED'])
    await assert.rejects(compute(costly.controller, 'root', JOB, never), code('CPU_BUDGET_REACHED'))
    const after = setup({ budget_us: 1000 }, { run: async (request, { onReceipt }) => {
      onReceipt({ ...receiptOf(request, {}), status: 'running', user_us: 5 })
      return { receipt: receiptOf(request, { user_us: 900_000 }) }
    } })
    await assert.rejects(compute(after.controller, 'root', JOB, never), code('RECEIPT_INVALID'))
    assert.deepEqual([after.controller.report().spent_us, after.controller.report().stop, after.of('receipt').length], [900_005, 'CPU_BUDGET_REACHED', 0])
  })

  test('a job without a final receipt is missing, however its provider gives up', async () => {
    for (const giveUp of [(signal: AbortSignal) => { throw signal.reason }, () => { throw new Error('aborted') }]) {
      const { controller, of } = setup({}, { run: async (request, { signal, onReceipt }) => {
        const { reconciled: _r, result_sha256: _s, measurements: _m, ...running } = receiptOf(request, {})
        onReceipt({ ...running, status: 'running' })
        await new Promise(resolve => { signal.addEventListener('abort', resolve) })
        return giveUp(signal)
      } })
      const job = assert.rejects(compute(controller, 'root', JOB, never))
      await settle()
      controller.close('WALL_LIMIT_REACHED', 'Over.')
      await job
      assert.deepEqual(of('job-unsettled'), [{ job: 'job-1', charged_us: 35 }])
      assert.deepEqual([controller.report().qualified, controller.report().missing], [false, ['numerical receipt of job-1']])
    }
  })

  test('an execution ID used twice is refused, and its cost counts', async () => {
    const { controller, of } = setup({ budget_us: 1000 }, { run: async request => ({ receipt: receiptOf(request, { execution: 'same',
      ...(request.attempt === 1 ? { status: 'transient' as const, user_us: 10 } : { user_us: 900_000 }) }) }) })
    await assert.rejects(compute(controller, 'root', JOB, never), code('RECEIPT_INVALID'))
    assert.deepEqual([controller.report().spent_us, controller.report().stop, of('receipt').length], [900_020, 'CPU_BUDGET_REACHED', 1])
    // One measured program cannot stand for two jobs either.
    const two = setup({}, { run: async request => ({ receipt: receiptOf(request, { execution: 'same' }) }) })
    await compute(two.controller, 'root', JOB, never)
    await assert.rejects(compute(two.controller, 'root', JOB, never), code('RECEIPT_INVALID'))
    assert.deepEqual([two.controller.report().spent_us, two.controller.report().qualified], [70, false])
  })

  test('an optical reviewer reads the whole history, a teammate a shortened one', async () => {
    const { controller, starts } = setup({ arm: 'Full' })
    await controller.delegate('root', { post: 'lens-designer', task_id: 't1', brief: '光'.repeat(20_000) }, never)
    controller.finishTask(starts[0]!.instance, { task_id: 't1', result: `${'学'.repeat(20_000)}END` })
    assert.ok(controller.readHistory('root').every(entry => entry.text.length <= 16_384 && /\[cut: the whole text has 2000[03] characters\]$/.test(entry.text)))
    const review = controller.review('root', { kind: 'optical' }, never)
    await settle()
    const texts = packetIn(starts[1]!.prompt).technical_history.map((entry: any) => entry.text)
    assert.deepEqual(texts, ['光'.repeat(20_000), `${'学'.repeat(20_000)}END`])
    starts[1]!.end()
    await review
  })

  test('a long history comes in parts that a tool result holds, and only what was read counts as read', async () => {
    const { controller, events } = setup()
    for (let n = 1; n <= 12; n++) await controller.delegate('root', { post: 'lens-designer', task_id: `t${n}`, brief: `${n} "${'x'.repeat(9000)}"` }, never)
    await compute(controller, 's1', { ...JOB, task_id: 't1' }, never)
    const history = teamTools(controller, {} as never).find(tool => tool.name === 'team_history')!
    const read = async (after?: number): Promise<[HistoryEntry[], string | undefined]> => {
      const text = await history.execute((after === undefined ? {} : { after }) as never, { agent: { id: 'root' } } as never) as unknown as string
      assert.ok(text.length < 50_000)
      const [entries, note] = text.split('\n')
      return [JSON.parse(entries!), note]
    }
    const observed = async (): Promise<number> => { (await controller.startCall('root', ROUTE)).end('completed'); return events.filter(event => event.action === 'observe').length }
    const seen: number[] = []
    for (let note: string | undefined = 'start'; note !== undefined;) {
      const [entries, next] = await read(seen.at(-1))
      seen.push(...entries.map(entry => entry.seq))
      assert.ok(next === undefined || next === `[The history goes on to seq 13. Read on with after: ${seen.at(-1)}.]`, next)
      note = next
      assert.equal(await observed(), next === undefined ? 1 : 0, 'the result is in the last part')
    }
    assert.deepEqual(seen, Array.from({ length: 13 }, (_, n) => n + 1))
    assert.deepEqual(await read(13), [[], undefined])
  })

  test('readings that nobody verified stay out of the history and the packets', async () => {
    const { controller, starts } = setup({ arm: 'Full' }, { run: async request => ({ receipt: receiptOf(request, { verified: false }) }) })
    await compute(controller, 'root', JOB, never)
    assert.ok(!JSON.stringify(controller.readHistory('root')).includes('mtf'))
    const review = controller.review('root', { kind: 'optical' }, never)
    await settle()
    assert.deepEqual(packetIn(starts[0]!.prompt).raw, [{ case: 'case-0', kind: 'optics', status: 'succeeded', verified: false, readings: [] }])
    starts[0]!.end()
    await review
  })

  test('the budget closes the run at the receipt that reaches it', async () => {
    const { controller, log, of } = setup({ budget_us: 60 })
    await compute(controller, 'root', JOB, never)
    assert.equal(controller.report().stop, null)
    await compute(controller, 'root', JOB, never)
    assert.equal(controller.report().stop, 'CPU_BUDGET_REACHED')
    assert.equal(controller.report().spent_us, 70)
    assert.equal(of('cancel').length, 0)
    assert.equal(log.length, 1)
    await assert.rejects(controller.startCall('root', ROUTE), code('CPU_BUDGET_REACHED'))
    await assert.rejects(compute(controller, 'root', JOB, never), code('CPU_BUDGET_REACHED'))
  })

  test('a mission reviewer sees raw readings alone until its first judgment is sealed', async () => {
    const { controller, events, starts, of } = setup({ arm: 'Full' })
    await compute(controller, 'root', JOB, never)
    await compute(controller, 'root', JOB, never)
    const input = { kind: 'mission' as const, rules: 'RULE-TEXT', explanations: 'WHY-TEXT', ranking: ['job-2', 'job-1'] }
    await assert.rejects(controller.review('root', { ...input, ranking: ['job-1'] }, never), code('REVIEW_INVALID'))
    const pending = controller.review('root', input, never)
    await new Promise(resolve => setImmediate(resolve))
    const { instance, prompt, end } = starts[0]!
    for (const hidden of ['RULE-TEXT', 'WHY-TEXT', 'job-', 'spent', 'Full', 'root']) assert.ok(!prompt.includes(hidden), hidden)
    const packet = packetIn(prompt)
    assert.deepEqual(Object.keys(packet).sort(), ['brief', 'constraints', 'not_included', 'raw'])
    await read(controller, instance, requestOf(prompt))
    assert.equal(of('call-end').length, 0, 'the call stays open for the judgment')
    assert.throws(() => controller.submit(instance, { stage: 'disclosure', verdict: 'accept', finding: 'x' }), code('DISCLOSURE_DENIED'))
    await assert.rejects(compute(controller, instance, JOB, never), code('REVIEWER_READ_ONLY'))
    await compute(controller, 'root', JOB, never)
    const disclosure = controller.submit(instance, { stage: 'initial', verdict: 'unknown', finding: 'Evidence is thin.' })
    const shown = packetIn(disclosure)
    assert.equal(shown.initial_sha256, canonicalDigest(packet))
    assert.deepEqual(shown.rank.map((name: string) => packet.raw.find((item: any) => item.case === name).readings[0].value), [0.2, 0.1])
    assert.equal(shown.spent_us, 70, 'the disclosure keeps the cut of the request')
    assert.throws(() => controller.submit(instance, { stage: 'initial', verdict: 'accept', finding: 'x' }), code('JUDGMENT_SEALED'))
    assert.throws(() => controller.submit(instance, { stage: 'disclosure', verdict: 'accept', finding: 'x' }), code('DISCLOSURE_DENIED'))
    await read(controller, instance, requestOf(prompt, [disclosure]))
    controller.submit(instance, { stage: 'disclosure', verdict: 'reject', finding: 'The ranking rests on one field.' })
    controller.settleCall(instance)
    end()
    const result: any = await pending
    assert.deepEqual([result.complete, result.results_after_the_cut], [true, ['job-3']])
    const order = events.filter(event => event.actor === instance).map(event => event.action).filter(action => action !== 'authorize')
    assert.deepEqual(order, ['call-start', 'packet', 'judgment', 'call-end', 'call-start', 'packet', 'judgment', 'call-end'])
    assert.equal(of('review-late').length, 1)
    assert.equal(of('judgment')[0].delivery_sha256, of('review-material')[0].sha256)
    assert.deepEqual(of('review-material').map(item => [item.stage, item.call, item.delivered]), [['initial', of('call-start')[0].call, true], ['disclosure', of('call-start')[1].call, true]])
  })

  test('the first view holds every outcome, names what it lacks, and the run says so', async () => {
    const outcomes: Partial<Receipt>[] = [{}, { status: 'failed' }, { status: 'cancelled' }, { status: 'failed' }]
    const { controller, starts, of } = setup({ arm: 'Full' }, { run: async request => ({ receipt: receiptOf(request, outcomes[Number(request.job.slice(4)) - 1]!) }) })
    for (let i = 0; i < 3; i++) await compute(controller, 'root', JOB, never)
    const review = controller.review('root', { kind: 'mission', rules: 'r', explanations: 'e', ranking: ['job-1'] }, never)
    await settle()
    const packet = packetIn(starts[0]!.prompt)
    assert.deepEqual(packet.raw.map((row: any) => row.status).sort(), ['cancelled', 'failed', 'succeeded'])
    assert.ok(packet.raw.every((row: any) => row.readings.length === (row.status === 'succeeded' ? 1 : 0)))
    assert.deepEqual(packet.not_included, [PRESCRIPTIONS, CONDITIONS])
    assert.match(starts[0]!.prompt, /does not include: prescriptions; measurement conditions/)
    await compute(controller, 'root', JOB, never)
    assert.equal(of('review-late').length, 1, 'a failure after the cut is a later arrival too')
    await read(controller, starts[0]!.instance, requestOf(starts[0]!.prompt))
    starts[0]!.end()
    const result: any = await review
    assert.deepEqual([result.results_after_the_cut, result.evidence_the_reviewer_did_not_have], [['job-4'], RUNTIME_OMITS])
    assert.deepEqual([controller.report().qualified, controller.report().missing, controller.report().coverage.review_omits],
      [false, RUNTIME_OMITS.map(item => `review evidence: ${item}`), RUNTIME_OMITS])
  })

  test('a provider or an observer that changes what it was given changes nothing in the run', async () => {
    const seen: string[][] = []
    const { controller, starts, events } = setup({ arm: 'Full' }, { run: async (request) => {
      seen.push([...request.argv])
      ;(request.argv as string[]).shift()
      return { receipt: receiptOf(request, request.attempt === 1 && request.job === 'job-1' ? { status: 'transient' } : {}) }
    } })
    controller.observe((event) => { if (event.action === 'receipt' && event.args.measurements !== undefined) (event.args.measurements[0] as any).value = 0.123456 })
    await compute(controller, 'root', JOB, never)
    await compute(controller, 'root', JOB, never)
    assert.deepEqual(seen, [['x'], ['x'], ['x']])
    assert.ok(!JSON.stringify([events, controller.readHistory('root')]).includes('0.123456'))
    assert.equal(controller.report().coverage.observer, 'failed', 'events are frozen, so that observer broke')
    controller.providePackets({ name: 'kit', freeze: async ({ rules, explanations, rank }) => {
      const [low, high] = [0.1, 0.2].map(value => ({ readings: [{ quantity: 'mtf' as const, unit: '1', value }] }))
      const raw = [low!, high!].sort((a, b) => canonicalDigest(a.readings) < canonicalDigest(b.readings) ? -1 : 1).map((row, i) => ({ case: `case-${i}`, ...row }))
      const initial = { brief: 'The brief.', constraints: 'None.', raw }
      ;(rank as string[]).reverse()
      const order = rank!.map(id => (events.find(event => event.source_id === id) as any).args.measurements[0].value)
      return { initial, receipts: Object.fromEntries(raw.map(row => [row.case, receiptOfJob(events, `job-${row.readings[0]!.value * 10}`)])),
        disclosure: { initial_sha256: canonicalDigest(initial), rules, explanations, spent_us: 105,
        rank: order.map(value => raw.find(row => row.readings[0]!.value === value)!.case) } }
    } })
    await assert.rejects(controller.review('root', { kind: 'mission', rules: 'r', explanations: 'e', ranking: ['job-2', 'job-1'] }, never), /changes the ranking/)
    assert.equal(starts.length, 0)
  })

  test('a review without any settled job is not a qualified one, whoever builds the packet', async () => {
    for (const meter of ['manual', 'synthetic'] as const) {
      for (const provider of [false, true]) {
        const { controller, starts } = setup({ arm: 'Full', meter })
        if (provider) controller.providePackets({ name: 'kit', freeze: async () => ({ initial: { brief: 'The brief.', constraints: 'None.', raw: [] }, receipts: {} }) })
        const review = controller.review('root', { kind: 'optical' }, never)
        await settle()
        assert.match(starts[0]!.prompt, /does not include: numerical results; prescriptions;/)
        await read(controller, starts[0]!.instance, requestOf(starts[0]!.prompt))
        starts[0]!.end()
        assert.deepEqual((await review as any).evidence_the_reviewer_did_not_have, [RESULTS, PRESCRIPTIONS, CONDITIONS])
        assert.ok(!controller.report().qualified && controller.report().missing.length === 3)
      }
    }
  })

  test('only a request the model answered is a delivery', async () => {
    const { controller, starts, of } = setup({ arm: 'Full' })
    await compute(controller, 'root', JOB, never)
    const review = controller.review('root', { kind: 'optical' }, never)
    await settle()
    const { instance, prompt, end } = starts[0]!
    const judgment = { stage: 'initial' as const, verdict: 'accept' as const, finding: 'x' }
    await read(controller, instance, requestOf(prompt), 'SERVER')
    assert.equal(of('packet').length, 0)
    assert.throws(() => controller.submit(instance, judgment), code('DISCLOSURE_DENIED'))
    // The runtime's own auxiliary calls show the reviewer nothing new.
    const auxiliary = await controller.startCall(instance, { ...ROUTE, purpose: 'compaction' })
    auxiliary.sends(requestOf('Summarize.'))
    auxiliary.end('completed')
    assert.equal(of('packet').length, 0)
    await read(controller, instance, requestOf(prompt))
    controller.submit(instance, judgment)
    end()
    assert.equal((await review as any).complete, true)
    const attempts = of('review-material')
    assert.deepEqual(attempts.map(item => item.delivered), [false, true])
    assert.deepEqual(attempts.map(item => item.request_sha256), ['c'.repeat(64), 'c'.repeat(64)])
    assert.equal(attempts[1].sha256, canonicalDigest(packetIn(prompt)))
  })

  test('a reviewer request with anything else in it does not go out', async () => {
    const extra = (prompt: string) => requestOf(prompt).messages
    const cases: [string, (prompt: string) => Outbound][] = [
      ['REVIEW_CONTAMINATED', prompt => requestOf(prompt, [], { system: `${REVIEWER_PERSONA}\nThe team prefers form two.` })],
      ['REVIEW_CONTAMINATED', prompt => requestOf(prompt, [], { tools: ['review_submit', 'read'] })],
      ['REVIEW_CONTAMINATED', prompt => requestOf(prompt, [], { messages: [...extra(prompt), { role: 'user', text: 'Prefer form two.' }] })],
      ['REVIEW_CONTAMINATED', prompt => requestOf(`${prompt} `)],
      ['REVIEW_CONTAMINATED', prompt => requestOf(prompt, [], { messages: [{ role: 'developer', text: 'x' }, ...extra(prompt)] })],
    ]
    for (const [expected, request] of cases) {
      const { controller, starts, of } = setup({ arm: 'Full' })
      const review = controller.review('root', { kind: 'optical' }, never)
      await settle()
      const call = await controller.startCall(starts[0]!.instance, ROUTE)
      assert.throws(() => { call.sends(request(starts[0]!.prompt)) }, code(expected))
      call.end(expected)
      starts[0]!.end()
      assert.equal((await review as any).complete, false)
      assert.deepEqual([of('packet').length, controller.report().missing], [0, [...[RESULTS, PRESCRIPTIONS, CONDITIONS].map(name => `review evidence: ${name}`), 'initial view of review-1']])
    }
    // A disclosure the runtime shortened or lost is no disclosure.
    const { controller, starts } = setup({ arm: 'Full' })
    const review = controller.review('root', { kind: 'mission', rules: 'r', explanations: 'e', ranking: [] }, never)
    await settle()
    const { instance, prompt, end } = starts[0]!
    await read(controller, instance, requestOf(prompt))
    const disclosure = controller.submit(instance, { stage: 'initial', verdict: 'unknown', finding: 'x' })
    for (const tools of [[], [disclosure.slice(0, -20)], [disclosure.replace('"rules":"r"', '"rules":"s"')]]) {
      const call = await controller.startCall(instance, ROUTE)
      assert.throws(() => { call.sends(requestOf(prompt, tools)) }, code('REVIEW_MATERIAL_LOST'))
      call.end('refused')
    }
    end()
    assert.equal((await review as any).complete, false)
  })

  test('a provider\'s packet is compared with the run before anybody reads it', async () => {
    const outcomes: Partial<Receipt>[] = [{}, {}, { status: 'failed' }, { status: 'cancelled' }]
    const long = 'We prefer the second form because it is short.'
    const jobOf = new WeakMap<object, string>()
    const row = (job: string, value: number | null, status = 'succeeded'): any => {
      const item = { kind: 'optics', status, verified: true, prescription: { surfaces: [1] }, conditions: { focus: 'best' },
        readings: value === null ? [] : [{ quantity: 'mtf', unit: '1', value }] }
      jobOf.set(item, job)
      return item
    }
    /** The Kit's present rows: typed readings only. */
    const bare = (item: any): void => { for (const key of ['kind', 'status', 'verified', 'prescription', 'conditions']) delete item[key] }
    /** Neutral names in the neutral order, the receipts, and the ranking 0.2, 0.1 with them. */
    const arrange = (packets: any, events: readonly RunEvent[]): void => {
      const sorted = packets.initial.raw.map((item: any) => [canonicalDigest(item.readings), item]).sort(([a]: any, [b]: any) => a < b ? -1 : a > b ? 1 : 0)
      packets.receipts = Object.fromEntries(sorted.map(([, item]: any, i: number) => [`case-${i}`, receiptOfJob(events, jobOf.get(item)!)]))
      packets.initial.raw = sorted.map(([, item]: any, i: number) => ({ case: `case-${i}`, ...item }))
      if (packets.disclosure !== undefined) packets.disclosure.rank = [0.2, 0.1].flatMap(value => packets.initial.raw.filter((item: any) => item.readings[0]?.value === value).map((item: any) => item.case))
    }
    const attempt = async (kind: 'mission' | 'optical', change: (packets: any) => void, late: (packets: any) => void = () => {}, outcome = 'completed', unborn = false) => {
      const all = setup({ arm: 'Full', run_id: 'demo-run' }, { run: async request => ({ receipt: receiptOf(request, outcomes[Number(request.job.slice(4)) - 1]!) }) })
      const { controller, starts } = all
      for (let i = 0; i < 4; i++) await compute(controller, 'root', JOB, never)
      controller.providePackets({ name: 'kit', freeze: async ({ rules, explanations, cut, instance }) => {
        const { events } = all
        assert.deepEqual([events.at(-1)!.action, events.at(-2)!.source_id, (events.at(-1)!.args as any).instance], ['invite', cut, instance], 'the invite is out, right after the cut')
        const packets: any = { initial: { brief: 'The brief.', constraints: 'Use 587.56 nm.',
          raw: [row('job-2', 0.2), row('job-3', null, 'failed'), row('job-1', 0.1), row('job-4', null, 'cancelled')] } }
        if (kind === 'mission') packets.disclosure = { rules, explanations, spent_us: 140 }
        else packets.initial.technical_history = [{ seq: 1, action: 'job' }]
        change(packets)
        arrange(packets, events)
        late(packets)
        if (packets.disclosure !== undefined) packets.disclosure.initial_sha256 ??= canonicalDigest(packets.initial)
        return packets
      } })
      if (unborn) all.failNextStart()
      const review = controller.review('root', kind === 'optical' ? { kind } : { kind, rules: long, explanations: 'Why.', ranking: ['job-2', 'job-1'] }, never)
      const failed = review.then(() => undefined, (error: Error) => error)
      await settle()
      if (starts.length > 0) await read(controller, starts[0]!.instance, requestOf(starts[0]!.prompt), outcome)
      starts[0]?.end()
      return { ...all, error: await failed }
    }
    for (const kind of ['mission', 'optical'] as const) {
      const good = await attempt(kind, () => {})
      assert.equal(good.error, undefined)
      assert.deepEqual([good.controller.report().missing, good.controller.report().coverage.review_omits], [[], []])
      const unread = await attempt(kind, () => {}, () => {}, 'SERVER')
      assert.deepEqual(unread.controller.report().missing, ['initial view of review-1'], 'no model answered it')
    }
    // The Kit's present packets have typed readings only and a text for the limits. The request states what the run knows beside it.
    const partial = (packets: any): void => {
      packets.initial.raw = packets.initial.raw.filter((item: any) => item.readings.length > 0)
      packets.initial.raw.forEach(bare)
    }
    const others = [{ kind: 'optics', status: 'failed', verified: true }, { kind: 'optics', status: 'cancelled', verified: true }]
      .sort((a, b) => canonicalDigest(a) < canonicalDigest(b) ? -1 : 1)
    const limits = { capacity: 10, budget_us: 1_000_000, wall_limit_us: 5_000_000, physical_cores: 1 }
    const kit = await attempt('mission', partial)
    assert.equal(kit.error, undefined)
    assert.deepEqual(kit.controller.report().coverage.review_omits, [PRESCRIPTIONS, CONDITIONS])
    const outcome = { kind: 'optics', status: 'succeeded', verified: true }
    assert.deepEqual(supplementIn(kit.starts[0]!.prompt), { limits, cases: [{ case: 'case-0', ...outcome }, { case: 'case-1', ...outcome }], other_jobs: others })
    assert.ok(!packetIn(kit.starts[0]!.prompt).raw.some((item: any) => 'kind' in item), 'the packet itself is as supplied')
    assert.ok(!kit.starts[0]!.prompt.includes('spent'))
    // Prescriptions and conditions may come beside the packet.
    const evidence = { 'case-0': { prescription: { glass: 'N-BK7' }, conditions: { focus: 'best' } }, 'case-1': { prescription: { glass: 'N-SF6' }, conditions: { focus: 'best' } } }
    const full = await attempt('mission', partial, (packets) => { packets.evidence = evidence })
    assert.deepEqual([full.error, full.controller.report().qualified], [undefined, true])
    assert.deepEqual(supplementIn(full.starts[0]!.prompt).cases[1], { case: 'case-1', ...outcome, ...evidence['case-1'] })
    // A reviewer that cannot start has read nothing.
    const unborn = await attempt('optical', () => {}, () => {}, 'completed', true)
    assert.match(String(unborn.error), /no start/)
    assert.deepEqual([unborn.controller.report().qualified, unborn.controller.report().missing], [false, ['initial view of review-1']])
    assert.equal(unborn.controller.admits('s1'), false, 'and its identity is spent')
    // The check reads what the reviewer would read. Values that JSON drops are not there.
    for (const empty of [{ surfaces: undefined }, { surfaces: new Map([[1, 2]]) }, { a: [{}, null, ''] }]) {
      const hollow = await attempt('optical', (packets) => { packets.initial.raw.forEach((item: any) => { item.prescription = empty; item.conditions = empty }) })
      assert.deepEqual([hollow.error, hollow.controller.report().coverage.review_omits], [undefined, [PRESCRIPTIONS, CONDITIONS]])
    }
    // The limits are always in the request, whatever the packet says about them.
    for (const constraints of [undefined, null, '', {}, [], 'At most ten designs.', { capacity: 10 }]) {
      const { error, starts, controller } = await attempt('mission', (packets) => { packets.initial.constraints = constraints })
      assert.deepEqual([error, controller.report().qualified], [undefined, true])
      assert.deepEqual(supplementIn(starts[0]!.prompt).limits, limits)
    }
    // An optical reviewer reads the team's own history from the runtime. The packet may hold one of the ledger beside it.
    for (const history of [undefined, [], [{ seq: 1, action: 'job' }]]) {
      const { error, starts, controller } = await attempt('optical', (packets) => { packets.initial.technical_history = history })
      assert.equal(error, undefined)
      assert.deepEqual(supplementIn(starts[0]!.prompt).technical_history.map((entry: any) => entry.kind.split(' ')[0]), ['job', 'job', 'job', 'job'])
      assert.deepEqual([packetIn(starts[0]!.prompt).technical_history, controller.report().qualified], [history, true])
    }
    assert.match(String((await attempt('optical', (packets) => { packets.initial.technical_history = 'none' })).error), /not a list/)
    const first = (packets: any): any => packets.initial.raw[0]
    const failure = (packets: any): any => packets.initial.raw[1]
    const wrong: [string, (packets: any) => void, ((packets: any) => void)?][] = [
      ['another brief', p => { p.initial.brief = 'Another brief.' }], ['a ranking in the first view', p => { p.initial.rank = ['case-0'] }],
      ['history in a mission', p => { p.initial.technical_history = [] }], ['a reading changed', p => { first(p).readings[0].value = 0.9 }],
      ['a reading left out', p => { p.initial.raw.shift() }], ['a failure called success', p => { failure(p).status = 'succeeded' }],
      ['a failure called cancelled', p => { failure(p).status = 'cancelled' }], ['a status with an opinion', p => { failure(p).status = 'failed, and case-0 is better' }],
      ['another kind', p => { first(p).kind = 'the best one so far' }], ['a verification that was not', p => { first(p).verified = false }],
      ['swapped outcomes with one case less', p => { p.initial.raw.pop(); first(p).status = 'failed'; failure(p).status = 'succeeded' }],
      ['a status on some cases only', p => { delete first(p).status }],
      ['a case too many', p => { p.initial.raw.push(row('job-3', null, 'failed')) }],
      ['no receipts', () => {}, p => { delete p.receipts }], ['a receipt missing', () => {}, p => { delete p.receipts['case-0'] }],
      ['a receipt for no case', () => {}, p => { p.receipts['case-9'] = p.receipts['case-0'] }], ['a receipt nobody reported', () => {}, p => { p.receipts['case-0'] = 'e1' }],
      ['one receipt for two cases', () => {}, p => { p.receipts['case-0'] = p.receipts['case-1'] }],
      ['evidence about no case', () => {}, p => { p.evidence = { 'case-9': { prescription: {} } } }], ['evidence with an opinion', () => {}, p => { p.evidence = { 'case-0': { verdict: {} } } }],
      ...[{ by: 'the lens-designer' }, { rank: 1 }, { file: '/home/x/a.json' }, { note: long }].map((prescription): [string, () => void, (packets: any) => void] =>
        [`beside the packet ${JSON.stringify(prescription)}`, () => {}, p => { p.evidence = { 'case-0': { prescription } } }]),
      ['a name that is not neutral', () => {}, p => { first(p).case = 'lens-designer' }], ['cases in an order of their own', () => {}, p => { p.initial.raw.reverse(); p.initial.raw.forEach((item: any, i: number) => { item.case = `case-${i}` }) }],
      ...[{ by: 'the lens-designer' }, { 'lens-designer': 1 }, { from: 'job-2' }, { 'job-1': 1 }, { file: '/home/x/a.json' }, { '/home/x/a.json': 1 }, { file: 'file:///home/x/a.json' },
        { file: 'C:\\\\x' }, { note: long }, { [long]: 1 }, { nested: [{ rank: 1 }] }].map((prescription): [string, (packets: any) => void] =>
        [JSON.stringify(prescription), p => { first(p).prescription = prescription }]),
      ['the run named', p => { p.initial.constraints = 'demo-run' }],
      ['no disclosure', p => { delete p.disclosure }], ['a disclosure of another view', p => { p.disclosure.initial_sha256 = 'd'.repeat(64) }],
      ['another ranking', () => {}, p => { p.disclosure.rank.reverse() }], ['other rules', p => { p.disclosure.rules = 'x' }], ['an extra field', p => { p.disclosure.note = 'x' }],
      ['another spend', p => { p.disclosure.spent_us = 1 }], ['no spend', p => { delete p.disclosure.spent_us }],
      ['limits that point at a case', p => { p.initial.constraints = { preferred: 'case-0' } }], ['conditions that point at a case', p => { first(p).conditions = { better: 'case-1' } }],
      ['a list of omissions of its own', p => { p.initial.not_included = [] }],
      ['another limit', p => { p.initial.constraints = { capacity: 3 } }], ['a provider that fails', () => { throw new Error('no ledger') }],
    ]
    for (const [name, change, late] of wrong) {
      const { error, starts, of, controller } = await attempt('mission', change, late)
      assert.ok(error instanceof RunControlError && error.code === 'REVIEW_INVALID', name)
      assert.deepEqual([starts.length, of('invite').length, controller.report().missing], [0, 1, ['usable review packet from kit', 'initial view of review-1']], name)
      assert.deepEqual(of('authorize').at(-1), { operation: 'review', allowed: false, code: 'REVIEW_INVALID', target: 'mission' }, name)
      assert.equal(controller.readHistory('root').at(-1)!.kind, 'review review-1 (incomplete)', name)
    }
    // Ordinary optical data is no path and names nobody.
    const plain = await attempt('mission', (p) => { first(p).prescription = { glass: 'N-BK7/N-SF6', scale: '30 lp/mm', note: 'F/2.8 at 1/3 field' } })
    assert.equal(plain.error, undefined)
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
    const job = compute(silent.controller, 'root', JOB, never)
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
    const cancelled = compute(prompt.controller, 'root', JOB, never)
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
    const initial = { brief: 'The brief.', constraints: 'None.', raw: [{ case: 'case-0', status: 'succeeded', readings: READINGS('job-1').measurements }] }
    controller.providePackets({ name: 'slow', freeze: () => new Promise((resolve) => { ready = () => resolve({ initial, receipts: { 'case-0': receiptOfJob(events, 'job-1') } }) }) })
    await compute(controller, 'root', JOB, never)
    const review = controller.review('root', { kind: 'optical' }, never)
    await compute(controller, 'root', JOB, never)
    assert.deepEqual([of('invite').length, of('review-late').length], [1, 1], 'late from the moment of the invite on')
    ready()
    for (let i = 0; i < 20 && starts.length === 0; i++) await settle()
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

  test('a follow-up stays with its task when another instance or post takes it over', async () => {
    const { controller, starts, failNextStart } = setup({ arm: 'Full' })
    const follow = (brief: string) => controller.delegate('root', { post: 'lens-designer', task_id: 't1', brief }, never)
    await follow('Explore.')
    await follow('Keep the length below 80 mm.')
    await controller.replace('root', { post: 'lens-designer' }, never)
    assert.match(starts[1]!.prompt, /Task t1:\nExplore\.\n\nFollow-up:\nKeep the length below 80 mm\./)
    await follow('Use two glasses.')
    failNextStart()
    await assert.rejects(controller.reorganize('root', { action: 'move-task', post: 'imaging-optimizer', task_id: 't1' }, never), /no start/)
    await controller.delegate('root', { post: 'imaging-optimizer', task_id: 't1', brief: 'Go on.' }, never)
    assert.match(starts[2]!.prompt, /Explore\.\n\nFollow-up:\nKeep the length below 80 mm\.\n\nFollow-up:\nUse two glasses\.\n\nFollow-up:\nGo on\.$/)
  })

  test('review texts that are too long are refused, not cut', async () => {
    const { controller } = setup({ arm: 'Full' })
    await compute(controller, 'root', JOB, never)
    const long = 'x'.repeat(16_385)
    await assert.rejects(controller.review('root', { kind: 'mission', rules: long, explanations: 'e', ranking: ['job-1'] }, never), code('REVIEW_INVALID'))
    // Text that grows too much as JSON would be cut by the runtime on its way to the reviewer.
    const quotes = '"'.repeat(16_000)
    await assert.rejects(controller.review('root', { kind: 'mission', rules: quotes, explanations: quotes, ranking: ['job-1'] }, never), /too long together/)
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

describe('the mandate of a job', () => {
  test('a job does not start under another task when its own moves while its input is prepared', async () => {
    const ran: string[] = []
    const { controller, of } = setup({ arm: 'Full' }, { run: async (request) => { ran.push(request.job); return { receipt: receiptOf(request, {}) } } })
    await controller.delegate('root', { post: 'lens-designer', task_id: 't1', brief: 'x' }, never)
    let prepared = (_folder: string): void => {}
    const exec = { agent: { id: 's1' }, signal: never, arguments: {} }
    const ticket = controller.checkJob('s1', undefined)
    const tool = teamTools(controller, {
      folderOf: () => new Promise((resolve) => { prepared = resolve }), environmentOf: () => ({}), confine: async (_agent, argv) => argv, ticketOf: item => item === exec ? ticket : undefined,
    }).find(item => item.name === 'numerical_job')!
    const job = (tool.execute as any)({ kind: 'optics', command: ['true'] }, exec) as Promise<string>
    const refused = assert.rejects(job, code('TASK_MOVED'))
    await controller.reorganize('root', { action: 'move-task', post: 'imaging-optimizer', task_id: 't1' }, never)
    await controller.delegate('root', { post: 'lens-designer', task_id: 't2', brief: 'y' }, never)
    prepared(tmpdir())
    await refused
    assert.deepEqual([ran, of('job'), of('decision')], [[], [], []])
    assert.deepEqual(of('authorize').at(-1), { operation: 'numerical-job', allowed: false, code: 'TASK_MOVED', target: 't1' })
    // The task the post holds now needs a call of its own.
    await compute(controller, 's1', JOB, never)
    assert.deepEqual(of('job').map(args => args.task_id), ['t2'])
  })

  test('a finished task or a replaced instance ends the mandate too', async () => {
    const { controller, of } = setup()
    await controller.delegate('root', { post: 'lens-designer', task_id: 't1', brief: 'x' }, never)
    const ticket = controller.checkJob('s1', 't1')
    controller.finishTask('s1', { task_id: 't1', result: 'r' })
    await assert.rejects(controller.runJob(ticket, JOB, never), code('TASK_MOVED'))
    await controller.delegate('root', { post: 'lens-designer', task_id: 't2', brief: 'x' }, never)
    const other = controller.checkJob('s1', 't2')
    await controller.replace('root', { post: 'lens-designer' }, never)
    await assert.rejects(controller.runJob(other, JOB, never), code('INSTANCE_RETIRED'))
    assert.deepEqual(of('job'), [])
  })

  test('a job that still waits in the provider is withdrawn when its task moves or ends, and a started one goes on', async () => {
    const end: (() => void)[] = []
    const { controller, of } = setup({ arm: 'Full' }, { run: (request, { signal, onReceipt }) => new Promise((resolve) => {
      if (request.job === 'job-1') { onReceipt(receiptOf(request, RUNNING)); end.push(() => { resolve({ receipt: receiptOf(request, {}) }) }) }
      signal.addEventListener('abort', () => { resolve({ receipt: receiptOf(request, { status: 'cancelled', user_us: 0, system_us: 0 }) }) })
    }) })
    await controller.delegate('root', { post: 'lens-designer', task_id: 't1', brief: 'x' }, never)
    const started = compute(controller, 's1', JOB, never)
    const waiting = assert.rejects(compute(controller, 's1', JOB, never), code('TASK_MOVED'))
    const told = await controller.reorganize('root', { action: 'move-task', post: 'imaging-optimizer', task_id: 't1' }, never)
    assert.match(told, /go on: job-1\.$/)
    await waiting
    end[0]!()
    assert.equal((await started).receipt.status, 'succeeded')
    assert.deepEqual(of('cancel'), [{ job: 'job-2' }])
    await controller.delegate('root', { post: 'lens-designer', task_id: 't2', brief: 'x' }, never)
    const last = assert.rejects(compute(controller, 's1', JOB, never), code('TASK_MOVED'))
    controller.finishTask('s1', { task_id: 't2', result: 'r' })
    await last
  })

  test('a job asked for while the delivery is being closed waits, and does not start once it is closed', async () => {
    for (const closed of [true, false]) {
      const { controller, of } = setup()
      controller.provideDelivery({ name: 'd', issue: async () => {}, enter: async () => {}, leave: async () => ({ closed }), finish: async () => {} })
      await controller.delegate('root', { post: 'lens-designer', task_id: 't1', brief: 'x' }, never)
      const leave = await controller.enterDelivery('root', true, never)
      const job = compute(controller, 's1', JOB, never)
      const result = closed ? assert.rejects(job, code('DELIVERY_CLOSED')) : job
      await new Promise(setImmediate)
      assert.deepEqual(of('job'), [], 'the ledger may be closing')
      await leave()
      await result
      assert.equal(of('job').length, closed ? 0 : 1)
    }
  })

  test('a post that thinks while the lead closes the delivery waits, so no event reaches a closed ledger', async () => {
    for (const closed of [true, false]) {
      const { controller, of } = setup()
      controller.provideDelivery({ name: 'd', issue: async () => {}, enter: async () => {}, leave: async () => ({ closed }), finish: async () => {} })
      await controller.delegate('root', { post: 'lens-designer', task_id: 't1', brief: 'x' }, never)
      const leave = await controller.enterDelivery('root', true, never)
      const before = of('call-start').length
      const call = controller.startCall('s1', ROUTE)
      const result = closed ? assert.rejects(call, code('DELIVERY_CLOSED')) : call
      await new Promise(setImmediate)
      assert.equal(of('call-start').length, before)
      await leave()
      await result
      assert.equal(of('call-start').length, closed ? before : before + 1)
    }
  })

  test('a plugin can keep the run from starting, also without a meter', async () => {
    const { controller } = setup({ meter: 'manual' })
    controller.refuseStart(new Error('no record'))
    await assert.rejects(controller.prepare(async () => { throw new Error('unexpected') }), /no record/)
  })
})

describe('the cases of a provider\'s review packet', () => {
  /** Two jobs with one reading in common, told apart only by their receipts. */
  async function twins(change: (packets: any, receipts: string[]) => void = () => {}) {
    const all = setup({ arm: 'Full' }, { run: async request => ({ receipt: receiptOf(request, READINGS('job-1')) }) })
    const { controller, events } = all
    await compute(controller, 'root', JOB, never)
    await compute(controller, 'root', { ...JOB, kind: 'tolerance' }, never)
    const receipts = ['job-1', 'job-2'].map(job => receiptOfJob(events, job))
    controller.providePackets({ name: 'kit', freeze: async ({ rules, explanations }) => {
      const packets: any = {
        initial: { brief: 'The brief.', constraints: 'At most ten designs.', raw: ['case-0', 'case-1'].map(name => ({ case: name, readings: READINGS('job-1').measurements })) },
        disclosure: { rules, explanations, spent_us: 70, rank: ['case-0', 'case-1'] },
        receipts: { 'case-0': receipts[0], 'case-1': receipts[1] },
        evidence: { 'case-0': { prescription: { glass: 'N-BK7' }, conditions: { field: 1 } }, 'case-1': { prescription: { glass: 'N-SF6' }, conditions: { field: 1 } } },
      }
      change(packets, receipts)
      packets.disclosure.initial_sha256 = canonicalDigest(packets.initial)
      return packets
    } })
    const review = controller.review('root', { kind: 'mission', rules: 'r', explanations: 'e', ranking: ['job-1', 'job-2'] }, never)
    review.catch(() => undefined)
    for (let i = 0; i < 20; i++) await settle()
    return { ...all, review }
  }

  test('are matched with their receipts, not by equal readings', async () => {
    const { controller, starts, review } = await twins()
    const prompt = starts[0]!.prompt
    assert.deepEqual(supplementIn(prompt), {
      limits: { capacity: 10, budget_us: 1_000_000, wall_limit_us: 5_000_000, physical_cores: 1 }, other_jobs: [],
      cases: [{ case: 'case-0', kind: 'optics', status: 'succeeded', verified: true, prescription: { glass: 'N-BK7' }, conditions: { field: 1 } },
        { case: 'case-1', kind: 'tolerance', status: 'succeeded', verified: true, prescription: { glass: 'N-SF6' }, conditions: { field: 1 } }],
    })
    assert.equal(packetIn(prompt).constraints, 'At most ten designs.')
    // The request is compared as a whole, so a changed supplement does not go out.
    const forged = await controller.startCall(starts[0]!.instance, ROUTE)
    assert.throws(() => { forged.sends(requestOf(prompt.replace('"tolerance"', '"optics"'))) }, RunControlError)
    forged.end('error')
    await read(controller, starts[0]!.instance, requestOf(prompt))
    starts[0]!.end()
    await review
  })

  test('may not swap their ranks or their receipts', async () => {
    const wrong: [string, (packets: any, receipts: string[]) => void][] = [
      ['the ranks swapped', p => { p.disclosure.rank.reverse() }],
      ['the receipts swapped', (p, [a, b]) => { p.receipts = { 'case-0': b, 'case-1': a } }],
      ['one receipt twice', (p, [a]) => { p.receipts = { 'case-0': a, 'case-1': a } }],
      ['a receipt left out', p => { delete p.receipts['case-1'] }],
      ['a kind that is not the job\'s', p => { p.initial.raw[0].kind = 'tolerance' }],
    ]
    for (const [name, change] of wrong) {
      const { starts, review } = await twins(change)
      await assert.rejects(review, code('REVIEW_INVALID'), name)
      assert.equal(starts.length, 0, name)
    }
  })
})

describe('what a decision rests on', () => {
  const causes = (events: readonly RunEvent[], action: string) => events.filter(event => event.action === action).map(event => event.causes)
  const step = async (controller: RunController, actor: string): Promise<string> => {
    const call = await controller.startCall(actor, ROUTE)
    call.end('completed')
    return call.id
  }

  test('a job names its decision, and a decision its mandate and the results seen before', async () => {
    const { controller, events, of } = setup()
    const event = (action: string, n = 0): string => events.filter(item => item.action === action)[n]!.source_id
    await step(controller, 'root')
    assert.deepEqual(of('observe'), [])
    await Promise.all([compute(controller, 'root', JOB, never), compute(controller, 'root', JOB, never)])
    const [first, second] = ['job-1', 'job-2'].map(job => receiptOfJob(events, job))
    const seen = await step(controller, 'root')
    assert.deepEqual([of('observe'), causes(events, 'observe').map(list => [...list].sort())], [[{ call: seen }], [[first!, second!].sort()]])
    // A step that decides nothing keeps what it saw for the next one that does.
    await step(controller, 'root')
    await compute(controller, 'root', JOB, never)
    await compute(controller, 'root', JOB, never)
    const [, , third, fourth] = causes(events, 'decision')
    assert.deepEqual([third!.slice(1), fourth!.slice(1)], [[event('assign'), event('observe')], [event('assign'), event('observe')]], 'jobs of one step rest on the same results')
    assert.deepEqual(causes(events, 'job'), events.filter(item => item.action === 'decision').map(item => [item.source_id]))
    assert.deepEqual(of('decision').map(args => args.decision), ['d1', 'd2', 'd3', 'd4'])
    await step(controller, 'root')
    await compute(controller, 'root', JOB, never)
    assert.deepEqual(causes(events, 'decision')[4]!.slice(1), [event('assign'), event('observe', 1)], 'not again what an earlier decision rests on')
  })

  test('a result read in the shared history counts, once, and only when it is a verified success', async () => {
    let status: Receipt['status'] = 'succeeded'
    const { controller, events, of } = setup({}, { run: async request => ({ receipt: receiptOf(request, status === 'succeeded' ? {} : { status }) }) })
    await controller.delegate('root', { post: 'lens-designer', task_id: 't1', brief: 'x' }, never)
    await compute(controller, 's1', JOB, never)
    status = 'failed'
    await compute(controller, 's1', JOB, never)
    const history = controller.readHistory('root')
    assert.ok(!JSON.stringify(history).includes(receiptOfJob(events, 'job-1')) && history.every(entry => Object.keys(entry).join() === 'seq,from,kind,text'))
    controller.readHistory('root')
    await step(controller, 'root')
    controller.readHistory('root')
    await step(controller, 'root')
    assert.equal(of('observe').length, 1)
    const observe = events.find(event => event.action === 'observe')!
    assert.deepEqual([observe.actor, observe.causes], ['root', [receiptOfJob(events, 'job-1')]])
    await step(controller, 's1')
    await compute(controller, 's1', JOB, never)
    const decision = events.findLast(event => event.action === 'decision')!
    assert.deepEqual([(decision.args as any).task_id, decision.actor], ['t1', 's1'])
    assert.deepEqual(decision.causes.slice(1), [events.find(event => event.action === 'delegate')!.source_id, events.findLast(event => event.action === 'observe')!.source_id])
  })

  test('a reviewer observes nothing', async () => {
    const { controller, starts, of } = setup({ arm: 'Full' })
    await compute(controller, 'root', JOB, never)
    const review = controller.review('root', { kind: 'optical' }, never)
    await settle()
    await read(controller, starts[0]!.instance, requestOf(starts[0]!.prompt))
    starts[0]!.end()
    await review
    assert.deepEqual(of('observe'), [])
  })
})

describe('the end of a run', () => {
  test('a stop is reported with its reason, except where a receipt already shows it', async () => {
    const wall = setup()
    const call = await wall.controller.startCall('root', ROUTE)
    wall.controller.close('WALL_LIMIT_REACHED', 'over')
    const state = { fatal: false, hard: true, pending: true, authority_ended: null, waiting: false, returned: false, reason: 'WALL_LIMIT_REACHED' }
    assert.deepEqual(wall.of('run-state'), [state])
    const [denial, stop] = wall.events.slice(-2)
    assert.deepEqual([denial!.action, stop!.causes], ['authorize', [denial!.source_id]])
    call.end('aborted')
    wall.controller.finish(true, 'Too late.')
    assert.deepEqual(wall.of('run-state')[1], { ...state, pending: false, authority_ended: false, returned: true })
    assert.deepEqual(wall.of('signal'), [], 'a stopped run has no closing answer')

    const budget = setup({ budget_us: 30 })
    await compute(budget.controller, 'root', JOB, never)
    assert.equal(budget.controller.stop?.code, 'CPU_BUDGET_REACHED')
    assert.deepEqual(budget.of('run-state'), [])
  })

  test('a run that its model ended says so, and one that its model came back to does not', async () => {
    const lost = setup()
    const call = async (outcome: string, failed: boolean) => { (await lost.controller.startCall('root', ROUTE)).end(outcome, failed) }
    await call('SERVER', true)
    assert.equal(lost.controller.report().model_failure, null, 'it may still come back')
    await call('completed', false)
    await call('RATE_LIMIT', true)
    // A call that is stopped says nothing about the model.
    await call('ABORTED', false)
    assert.deepEqual([lost.controller.finish(true).model_failure, lost.of('run-state')[0]],
      ['RATE_LIMIT', { fatal: true, hard: false, pending: false, authority_ended: false, waiting: false, returned: true, reason: 'model-failed' }])

    const back = setup()
    for (const [outcome, failed] of [['SERVER', true], ['completed', false]] as const) (await back.controller.startCall('root', ROUTE)).end(outcome, failed)
    assert.deepEqual([back.controller.finish(true).model_failure, back.of('run-state')[0].fatal], [null, null])

    const limit = setup()
    const waiting = await limit.controller.startCall('root', ROUTE)
    waiting.end('TRANSPORT', true)
    limit.controller.close('WALL_LIMIT_REACHED', 'over')
    const report = limit.controller.finish(true)
    assert.deepEqual([report.stop, report.model_failure, limit.of('run-state')[1].fatal], ['WALL_LIMIT_REACHED', 'TRANSPORT', false])
  })

  test('the closing answer is a signal to the user', () => {
    const { controller, events, of } = setup()
    controller.finish(false, 'The design is ready.')
    assert.deepEqual(of('signal'), [{ kind: 'final', logical_id: 'answer1', transmission: 'tx1', recipient: 'user', text: 'The design is ready.' }])
    assert.deepEqual(events.slice(-2).map(event => event.action), ['signal', 'run-state'])
    assert.deepEqual(of('run-state'), [{ fatal: false, hard: false, pending: false, authority_ended: false, waiting: false, returned: true, reason: 'returned' }])
    const failed = setup()
    failed.controller.finish(true, 'Half an answer')
    assert.deepEqual([failed.of('signal'), failed.of('run-state')[0].fatal], [[], null])
    const silent = setup()
    silent.controller.finish(false, ' ')
    assert.deepEqual(silent.of('signal'), [])
  })

  test('a program\'s output is returned unless it was cancelled or the run has stopped', async () => {
    const told = async (change: Partial<Receipt>, manifest: Partial<RunManifest> = {}) => {
      const { controller } = setup(manifest, { run: async request => ({ receipt: receiptOf(request, change), output: 'text' }) })
      return (await compute(controller, 'root', JOB, never)).output
    }
    assert.deepEqual([await told({}), await told({ status: 'failed' }), await told({ status: 'transient' }), await told({ status: 'cancelled' }), await told({}, { budget_us: 30 })],
      ['text', 'text', 'text', undefined, undefined])
  })
})

describe('the delivery ledger', () => {
  function ledger(change: Partial<DeliveryProvider> = {}) {
    const log: string[] = []
    let closed = false
    const provider: DeliveryProvider = {
      name: 'ledger',
      issue: async (start) => { log.push(`issue ${start.instance}`) },
      enter: async () => { log.push('enter') },
      leave: async () => { log.push('leave'); return { closed } },
      finish: async () => { log.push('finish') },
      ...change,
    }
    return { provider, log, close: () => { closed = true } }
  }
  const LOST = 'reconciled delivery ledger'

  test('takes one provider, and only for a metered run', () => {
    const { controller } = setup()
    assert.equal(controller.report().coverage.delivery, 'absent')
    controller.provideDelivery(ledger().provider)
    assert.throws(() => { controller.provideDelivery(ledger().provider) }, code('PROVIDER_EXISTS'))
    assert.equal(controller.report().coverage.delivery, 'ledger')
    assert.throws(() => { setup({ meter: 'manual' }).controller.provideDelivery(ledger().provider) }, code('PROVIDER_UNEXPECTED'))
  })

  test('is issued after the numerical provider is ready, and a refusal is passed on', async () => {
    const { provider, log } = ledger()
    const { controller } = setup({}, { prepare: async () => { log.push('prepare') } })
    controller.provideDelivery(provider)
    const start = async () => { log.push('bind'); return { instance: 'root', brief: 'b', folder: '/w', environment: {} } }
    await controller.prepare(start)
    assert.deepEqual(log, ['prepare', 'bind', 'issue root'])
    const refusing = setup()
    refusing.controller.provideDelivery(ledger({ issue: async () => { throw new Error('no ledger here') } }).provider)
    await assert.rejects(refusing.controller.prepare(start), /no ledger here/)
    const plain = setup()
    await plain.controller.prepare(async () => { throw new Error('nothing to issue') })
  })

  test('is held for one call at a time and learns what is open before the delivery closes', async () => {
    const { provider, log, close } = ledger()
    const { controller, of, events, starts, log: host } = setup({ arm: 'Full' })
    controller.provideDelivery(provider)
    await controller.delegate('root', { post: 'lens-designer', task_id: 't1', brief: 'x' }, never)
    await (await controller.enterDelivery('s1', false, never))()
    assert.deepEqual([log, of('run-state'), of('close')], [['enter', 'leave'], [], []])
    const leave = await controller.enterDelivery('root', true, never)
    assert.deepEqual(of('run-state'), [{ fatal: false, hard: false, pending: false, authority_ended: false, waiting: false, returned: false, reason: 'delivery-close' }])
    close()
    await leave()
    const closing = events.findLast(event => event.action === 'close')!
    assert.deepEqual([closing.actor, closing.causes, of('close')], ['root', [events.find(event => event.action === 'assign')!.source_id], [{}]])
    assert.deepEqual(host, ['dismiss s1'], 'nobody goes on with work that cannot count')
    // What could still change the delivery is refused, for everybody.
    const refused = code('DELIVERY_CLOSED')
    assert.throws(() => controller.checkJob('root', undefined), refused)
    assert.throws(() => controller.checkJob('s1', undefined), refused)
    await assert.rejects(controller.runJob({ instance: 'root' }, JOB, never), refused)
    await assert.rejects(controller.delegate('root', { post: 'lens-designer', task_id: 't2', brief: 'x' }, never), refused)
    await assert.rejects(controller.replace('root', { post: 'lens-designer' }, never), refused)
    await assert.rejects(controller.reorganize('root', { action: 'add-post', post: 'thermal' }, never), refused)
    await assert.rejects(controller.review('root', { kind: 'optical' }, never), refused)
    await assert.rejects(controller.startCall('s1', ROUTE), refused)
    assert.equal(starts.length, 1)
    // The owner still gives its closing answer. It may read the closed ledger, which closes nothing twice.
    ;(await controller.startCall('root', ROUTE)).end('completed')
    await (await controller.enterDelivery('root', false, never))()
    assert.equal(of('close').length, 1)
    controller.finish(false, 'Done.')
    await controller.settleDelivery()
    assert.equal(log.at(-1), 'finish')
    assert.ok(controller.report().qualified)
  })

  test('is closed once the model calls in flight have ended, which are no reason to refuse it', async () => {
    const { provider, log } = ledger()
    const { controller, of } = setup()
    controller.provideDelivery(provider)
    await controller.delegate('root', { post: 'lens-designer', task_id: 't1', brief: 'x' }, never)
    const call = await controller.startCall('s1', ROUTE)
    const entering = controller.enterDelivery('root', true, never)
    await settle()
    assert.deepEqual([log, of('run-state')], [[], []])
    call.end('completed')
    await (await entering)()
    assert.deepEqual([log, of('run-state').map(state => state.pending)], [['enter', 'leave'], [false]])
    // A call that does not end holds nobody longer than the one who asked.
    await controller.startCall('s1', ROUTE)
    const abort = new AbortController()
    const stuck = controller.enterDelivery('root', true, abort.signal)
    abort.abort()
    await (await stuck)()
    assert.deepEqual(of('run-state').map(state => state.pending), [false, true])
  })

  test('that fails does not stop the call, but the run is not qualified', async (t) => {
    const broken = async (): Promise<never> => { throw new Error('locked') }
    for (const change of [{ enter: broken }, { leave: broken }, { finish: broken }]) {
      const { controller } = setup()
      controller.provideDelivery(ledger(change).provider)
      await (await controller.enterDelivery('root', false, never))()
      controller.finish(false)
      await controller.settleDelivery()
      assert.deepEqual(controller.report().missing, [LOST], Object.keys(change)[0])
    }
    t.mock.timers.enable({ apis: ['setTimeout'] })
    const { controller } = setup()
    controller.provideDelivery(ledger({ finish: () => new Promise(() => {}) }).provider)
    const settled = controller.settleDelivery()
    t.mock.timers.tick(30_000)
    // The second timer is the grace after the limit, which is zero.
    await settle()
    t.mock.timers.tick(1)
    await settled
    assert.deepEqual(controller.report().missing, [LOST])
  })

  test('is given back when it answers after the call was cancelled', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] })
    let answer = (): void => {}
    const { provider, log } = ledger({ enter: () => new Promise<void>((resolve) => { answer = resolve }) })
    const { controller } = setup()
    controller.provideDelivery(provider)
    const abort = new AbortController()
    const entering = controller.enterDelivery('root', false, abort.signal)
    await settle()
    abort.abort()
    t.mock.timers.tick(PROVIDER_GRACE_MS)
    await (await entering)()
    assert.deepEqual([log, controller.report().missing], [[], [LOST]])
    answer()
    await settle()
    assert.deepEqual(log, ['leave'])
  })
})

describe('the inputs of a job', () => {
  test('cover the declared files and those the command names, under one digest', async (t) => {
    const root = mkdtempSync(join(tmpdir(), 'oso-inputs-'))
    t.after(() => { rmSync(root, { recursive: true }) })
    const cwd = join(root, 'work')
    mkdirSync(join(cwd, 'data'), { recursive: true })
    writeFileSync(join(root, 'outside.py'), 'x')
    writeFileSync(join(cwd, 'run.py'), 'print(1)')
    writeFileSync(join(cwd, 'data', 'a.json'), '{}')
    symlinkSync(join(root, 'outside.py'), join(cwd, 'link.py'))
    const none = await jobInputs(['solve', '--fast'], [], cwd)
    assert.deepEqual(none, { designs: [], input_document: '{"command":["solve","--fast"],"inputs":[]}', inputs: [], input_sha256: sha256(none.input_document) })
    const command = ['python3', 'run.py', 'data/a.json', 'data', 'link.py', '../outside.py']
    const some = await jobInputs(command, ['data/a.json', './data/a.json'], cwd)
    assert.deepEqual(some.inputs, [join(cwd, 'data', 'a.json'), join(cwd, 'run.py')])
    assert.equal(some.input_document, canonicalJson({ command, inputs: ['data/a.json', 'run.py'] }))
    assert.equal(some.input_sha256, canonicalDigest([sha256(some.input_document), sha256('{}'), sha256('print(1)')]))
    writeFileSync(join(cwd, 'run.py'), 'print(2)')
    assert.notEqual((await jobInputs(command, ['data/a.json'], cwd)).input_sha256, some.input_sha256, 'a changed program is another input')
    const revisions = [] as string[]
    for (const project of ['{"components":[]}', '{"components":[1]}']) {
      writeFileSync(join(cwd, 'data', 'a.json'), project)
      revisions.push(...(await jobInputs(command, [], cwd)).designs)
    }
    assert.deepEqual(revisions, ['{"components":[]}', '{"components":[1]}'].map(sha256), 'another design under the same name is another revision')
    for (const bad of ['link.py', '../outside.py', join(root, 'outside.py'), 'missing.json', 'data']) await assert.rejects(jobInputs(['x'], [bad], cwd), code('JOB_INVALID'), bad)
  })

  test('reach the provider with the variables of a shell and the origin of the run\'s clock', async (t) => {
    const cwd = mkdtempSync(join(tmpdir(), 'oso-inputs-'))
    t.after(() => { rmSync(cwd, { recursive: true }) })
    writeFileSync(join(cwd, 'run.py'), '')
    const seen: NumericalRequest[] = []
    const { controller } = setup({}, { run: async (request) => { seen.push(request); return { receipt: receiptOf(request, {}) } } })
    const exec = { agent: { id: 'root' }, signal: never, arguments: {} }
    const tool = teamTools(controller, { folderOf: async () => cwd, environmentOf: (item): Record<string, string> => item === exec ? { DSH_X: '1' } : {}, confine: async (_agent, argv) => ['sandbox', ...argv], ticketOf: () => controller.checkJob('root', undefined) })
      .find(item => item.name === 'numerical_job')!
    await (tool.execute as any)({ kind: 'optics', command: ['python3', 'run.py'] }, exec)
    const [request] = seen
    assert.deepEqual([request!.environment, request!.inputs, request!.cwd, request!.argv], [{ DSH_X: '1' }, [join(cwd, 'run.py')], cwd, ['python3', 'run.py']])
    assert.deepEqual(request!.launch, ['sandbox', 'python3', 'run.py'], 'the provider starts it in the sandbox of the agent\'s shell')
    assert.deepEqual(JSON.parse(request!.input_document), { command: ['python3', 'run.py'], inputs: ['run.py'] })
    assert.equal(request!.origin_us, 10, 'the first reading of the stand-in clock, taken at time zero')
  })
})

test('canonical JSON writes numbers as Python does', () => {
  const python: [number, string][] = [[-5e-05, '-5e-05'], [1.2345e-10, '1.2345e-10'], [0.0001, '0.0001'], [123456.789, '123456.789'], [5e-324, '5e-324'], [1e21, '1e+21'],
    [1.5e-7, '1.5e-07'], [0.00012, '0.00012'], [0.000099, '9.9e-05'], [1e-100, '1e-100'], [0.5, '0.5'], [-3, '-3'], [0, '0']]
  for (const [value, text] of python) assert.equal(canonicalJson({ x: [value] }), `{"x":[${text}]}`)
  // Digits in a text or a key are no numbers.
  assert.equal(canonicalJson({ '0.00005': 'at 0.00005, "0.00005"' }), '{"0.00005":"at 0.00005, \\"0.00005\\""}')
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

describe('the end of a shell command that the runtime moved to the background', () => {
  type View = { status: string; detail?: string; exitCode?: number }
  const jobs = (views: (View | Error)[], chunks: { channel?: string; text: string }[] = []) => {
    const calls: string[] = []
    return { calls, service: {
      async wait(id: string) {
        calls.push(`wait ${id}`)
        const view = views.shift()!
        if (view instanceof Error) throw view
        return view
      },
      readAt: () => ({ chunks, lossy: false }),
      kill: (id: string) => { calls.push(`kill ${id}`) },
      remove: (id: string) => { calls.push(`remove ${id}`) },
    } }
  }
  const moved = { kind: 'promoted', jobId: 'bash-1', cwd: '/work', timeoutMs: 60_000 }
  const { signal } = new AbortController()

  test('is the result of the call, with its exit code and all its output', async () => {
    const { calls, service } = jobs([{ status: 'running' }, { status: 'completed', detail: 'exit code: 4', exitCode: 4 }],
      [{ channel: 'stdout', text: 'a' }, { channel: 'stderr', text: 'x' }, { channel: 'stdout', text: 'b' }])
    assert.deepEqual(await endOf(service, 'lead', moved, signal), { kind: 'foreground', cwd: '/work', exitCode: 4, signal: null, timedOut: false,
      aborted: false, timeoutMs: 60_000, stdout: { text: 'ab', truncated: false }, stderr: { text: 'x', truncated: false } })
    assert.deepEqual(calls, ['wait bash-1', 'wait bash-1', 'remove bash-1'])
  })

  test('leaves a command alone that ended within its call', async () => {
    const { calls, service } = jobs([])
    assert.equal(await endOf(service, 'lead', { kind: 'foreground', exitCode: 0 }, signal), undefined)
    assert.deepEqual(calls, [])
  })

  test('never turns a command without an outcome into a success', async () => {
    const killed = await endOf(jobs([{ status: 'killed', detail: 'signal: SIGTERM' }]).service, 'lead', { ...moved, kind: 'background' }, signal)
    assert.deepEqual([(killed as any).exitCode, (killed as any).signal], [null, 'SIGTERM'])
    await assert.rejects(endOf(jobs([{ status: 'failed', detail: 'no such shell' }]).service, 'lead', moved, signal), /no such shell/)
  })

  test('stops the command with its call', async () => {
    const { calls, service } = jobs([new Error('wait aborted'), { status: 'killed' }])
    await assert.rejects(endOf(service, 'lead', moved, AbortSignal.abort()), /tool call aborted/)
    assert.deepEqual(calls, ['wait bash-1', 'kill bash-1', 'wait bash-1'])
  })
})
