import { test } from 'node:test'
import { FAREMA_ENV, SHELL_TRIAL, readTrial } from '../../src/farema.ts'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import {
  CHECKPOINT_KIND, CHILD_FAILED_KIND, CORRECTIVE_GRACE_STEPS, CORRECTIVE_KIND, CORRECTIVE_LABEL, FIRST_MESSAGE_SOURCE, NOTICE_KINDS, REVIEW_CHECK_KIND,
  STAFF_PRESET, bindingOf, checkpointText, conversationFocus, ownKitHelp, childFailedText, classify, correctiveDecision, correctiveText, dispatchDecision,
  PACKAGED_KIT_PREFIX, boundedProcess, branchesOf, commitsBoundSolution, deliveredProject, deliveryTarget, findOnPath, kitAnswer, kitLacksCommand, kitProcessEnv, isStrategyDecision, limitReason, resolveKitCommand, runKitProcess, limitText, presetChoices, installTeamObserver, isolationDenial, journalFacts,
  finalAnswer, recordedEnd, turnFinalAnswer, reviewCheckText, storedShellCalls, targetsVerdict, wantsCheckpoint, type BoundHelper, type CorrectiveFacts,
  type BindingSource, type CorrectiveLimit, type KitRun, type ObserverContext, type ObserverOptions, type ShellCall, type Signal,
} from '../../src/team-observer.ts'
import type { DesignBinding } from '../../src/design-binding-contract.ts'
import {
  COVERAGE_KIND, MAX_COVERAGE_NOTICES, answersCoverage, coverageNews, coverageReport, coverageSummary, coverageText,
  DELIVERY_KIND, MAX_DELIVERY_CHECKS, deliveryDecision, deliverySummary, reviewCoverage, startedText, statesUnreviewed, summaryAttempted, surfaceText,
  teamsSwitchedOff, type DeliveryFacts,
} from '../../src/delivery-review.ts'
import { PLUGIN_NOTICE_KINDS, unattendedViolations } from '../support/unattended-audit.ts'
import { HARD_TEXT, packagedRoot, plantGlobalKit } from '../support/packaged-kit.ts'
import { contextOf, hostCallEnv, identityVariables, rootSessionId, type HeaderLike } from '../../src/identity-env.ts'

const ok = (command: string, output = '{"status":"COMPLETED"}'): ShellCall => ({ command, ok: true, output })
const none = new Set<string>()

test('the classifier maps design work to signal classes', () => {
  const cases: [ShellCall, ReadonlySet<string>, string | undefined][] = [
    [ok('os-optics-kit node commit --branch relay -m "relay"'), new Set(['main']), 'routes'],
    [ok('python scripts/evaluate.py --branch=b2 cases/x'), new Set(['b1']), 'routes'],
    [ok('os-optics-kit team route open relay --intent "try a relay"'), none, 'routes'],
    [ok('os-optics-kit team ledger add criterion "RMS spot < 5 um"'), none, 'criteria'],
    [ok('os-optics-kit optimize spec.json', '{"outcome":"PASS"}'), none, 'criteria'],
    [ok('os-optics-kit study run plan.json'), none, 'criteria'],
    [ok('os-optics-kit architecture start.json --out start'), none, 'criteria'],
    [ok('os-optics-kit architecture start.json --out start --branch retrofocus'), new Set(['s1']), 'routes'],
    [ok('os-optics-kit optimize spec.json --out o --commit-best --branch b2'), new Set(['s1']), 'routes'],
    [ok('os-optics-kit optimize spec.json', '{"outcome":"FAIL","targets":[{"assessment":"UNMET"}]}'), none, 'unmet-after-optimisation'],
    [ok('os-optics-kit sweep spec.json', '{"requirement_outcome":"UNKNOWN"}'), none, 'unmet-after-optimisation'],
    [ok('os-optics-kit tolerance run.json'), none, 'manufacturing'],
    [ok('os-optics-kit sensitivity run.json'), none, 'manufacturing'],
    [ok('os-optics-kit dfx check project.json'), none, 'manufacturing'],
    [ok('os-optics-kit cad export project.json --step out.step'), none, 'manufacturing'],
    // kit#216: a catalog or lens lookup is how a quick check is made, not manufacturing work.
    [ok('os-optics-kit candidates --requirement r.json'), none, undefined],
    [ok('os-optics-kit materials --id G1 --nm 450 550'), none, undefined],
    [ok('os-optics-lens query --focal 50'), none, undefined],
    // The same for reading a study's records and the screening rules.
    [ok('os-optics-kit study status st && os-optics-kit study budget st'), none, undefined],
    [ok('os-optics-kit dfx rules list; os-optics-kit dfx profile show; os-optics-kit dfx metrics'), none, undefined],
    // kit#216: a help request runs nothing, alone or among other commands.
    [ok('os-optics-kit candidates --help; os-optics-kit optimize --help; node --help'), none, undefined],
    [ok('os-optics-kit study -h && os-optics-kit help tolerance'), none, undefined],
    [ok('os-optics-kit optimize --help; os-optics-kit tolerance run.json'), none, 'manufacturing'],
    [ok('os-optics-kit team ledger add criterion "help the user align it"'), none, 'criteria'],
    [ok('os-optics-kit optimize spec.json --out o --branch b2 --help'), new Set(['s1']), undefined],
    [ok('os-optics-kit help optimize; os-optics-kit node commit p.json -m "then os-optics-kit optimize it"'), none, undefined],
    // Every launcher, and a command that goes on in the next line.
    [ok('os-optics-kit.exe optimize spec.json'), none, 'criteria'],
    [ok('.\\venv\\Scripts\\os-optics-kit.cmd tolerance run.json'), none, 'manufacturing'],
    [ok('& "C:\\OS Optics\\bin\\os-optics-kit.ps1" study run st'), none, 'criteria'],
    [ok('os-optics.cmd project run p.json'), none, 'engine'],
    [ok('bash -c "os-optics-kit sweep spec.json"', '{"outcome":"FAIL"}'), none, 'unmet-after-optimisation'],
    [ok('os-optics-kit optimize spec.json \\\n  --out o --branch b2'), new Set(['s1']), 'routes'],
    [ok('os-optics-kit.exe optimize spec.json `\r\n  --branch b2'), new Set(['s1']), 'routes'],
    [ok('python scripts/outcome.py write --status DELIVERED', '{"status":"WRITTEN","review":"UNREVIEWED"}'), none, 'terminal'],
    // Plain work is no signal.
    [ok('os-optics-kit node commit -m "first"'), none, undefined],
    [ok('os-optics-kit case run lens.json'), none, undefined],
    [ok('ls -la'), none, undefined],
    [ok('python scripts/outcome.py write --status DELIVERED', '{"status":"REFUSED"}'), none, undefined],
  ]
  for (const [call, seen, expected] of cases) {
    assert.equal(classify(call, seen).signal?.kind, expected, call.command)
  }
})

test('the pwsh tool\'s commands are read as PowerShell, as agents on Windows write them', () => {
  const kit = '& "C:\\OS Optics\\bin\\os-optics-kit.cmd"'
  const cases: [command: string, kind: string | undefined, branches?: string[]][] = [
    [`${kit} optimize spec.json --out out\\ --commit-best --branch b2`, 'routes', ['b2']],
    ["$kit = 'C:\\OS Optics\\bin\\os-optics-kit.cmd'; & $kit tolerance run.json", 'manufacturing'],
    ['$kit = Join-Path $env:OSO_BIN "os-optics-kit.cmd"\r\n& $kit study run st', 'criteria'],
    ['& "$env:OSO_BIN\\OS-Optics-Kit.EXE" optimize s.json', 'criteria'],
    ["$b = 'b2'; os-optics-kit node commit p.json --branch $b", 'routes', ['b2']],
    ["foreach ($b in 'b2','b3') { os-optics-kit node commit \"$b.json\" --branch $b }", 'routes', ['b2', 'b3']],
    ['os-optics-kit node commit p.json `\r\n  --solution `\r\n  b2', 'routes', ['b2']],
    ["Set-Location C:\\work\\; if ($?) { os-optics project run p.json --out-dir 'r\\' }", 'engine'],
    ["$env:PYTHONUTF8='1'; .\\venv\\Scripts\\python.exe -m os_optics project evaluate p.json", 'engine'],
    ["@'\nit's a \"note\n'@ | Set-Content note.md\nos-optics-kit cad export p.json --step a.step", 'manufacturing'],
    ["Start-Process os-optics-kit -ArgumentList 'optimize','s.json' -Wait", 'criteria'],
    ['cmd /c "os-optics-kit.cmd dfx check p.json"', 'manufacturing'],
    ['$o = os-optics-kit architecture a.json --out o; $o | Select-Object -First 20', 'criteria'],
    // No command: the text of a note, a message with quotes, a search, help.
    ["@'\nit's next:\nos-optics-kit optimize s.json\n'@ | Set-Content note.md", undefined],
    ['os-optics-kit node commit p.json -m "a `"wide`" one --branch zz; os-optics-kit tolerance x"', undefined],
    ["Select-String -Path notes\\*.md -Pattern 'os-optics-kit optimize'", undefined],
    ["# os-optics-kit optimize s.json\nGet-ChildItem out\\", undefined],
    ['os-optics-kit optimize --help | Select-Object -First 20', undefined],
    // A name that the line does not show is no solution of that name.
    ['os-optics-kit node commit p.json --branch $env:B', undefined],
    ["if ($wide) { $b = 'b2' } else { $b = 'b3' }; os-optics-kit node commit p.json --branch $b", undefined],
  ]
  for (const [command, kind, branches = []] of cases) {
    const found = classify({ ...ok(command), tool: 'pwsh' }, new Set(['s1']))
    assert.deepEqual([found.signal?.kind, found.branches], [kind, branches], command)
  }
  assert.deepEqual(['-m first', '--branch $env:B', '--branch b'].map(more => commitsBoundSolution(`${kit} node commit p.json ${more}`, 'pwsh')), [true, false, false])
  assert.equal(targetsVerdict({ command: "$kit = 'os-optics-kit'; & $kit summary 'r\\'", tool: 'pwsh', ok: true, output: '{"requirement_outcome":"FAIL"}' }), 'unmet')
  // What follows a search may print no document of its own.
  assert.equal(targetsVerdict({ command: 'os-optics-kit optimize s.json; os-optics-kit summary r', tool: 'pwsh', ok: true, output: '{"status":"FEASIBLE","feasible_count":3}\nr: 4 files' }), 'met')
  assert.ok(isStrategyDecision({ command: `${kit} team ledger add strategy 'I''m alone; no team'`, tool: 'pwsh', ok: true, output: '' }))
})

test('stored calls keep the name of their tool; records without one are read as before', () => {
  const stored = (name: string | undefined, command: string) => storedShellCalls([
    { type: 'tool/call', data: { ...(name === undefined ? {} : { name }), callId: 'c', arguments: { command } } },
    { type: 'tool/result', surfaceOp: 'append', data: { message: { toolCallId: 'c', isError: false, content: [{ type: 'text', text: '{}' }] } } },
  ])[0]!
  const command = "$b = 'b2'; os-optics-kit node commit p.json --branch $b"
  assert.deepEqual([stored('pwsh', command).tool, classify(stored('pwsh', command), new Set(['a'])).branches], ['pwsh', ['b2']])
  for (const name of [undefined, 'bash']) {
    assert.equal(stored(name, command).tool, name)
    assert.deepEqual(classify(stored(name, '.\\venv\\Scripts\\os-optics-kit.cmd optimize s.json `\r\n  --branch b2'), new Set(['a'])).branches, ['b2'])
  }
})

test('bash: a solution in a variable counts by the name the line gives it, and one that it does not show is none', () => {
  for (const [command, branches] of [
    ['B=b2; os-optics-kit node commit p.json --branch "$B"', ['b2']], ['export B=b2\nos-optics-kit node commit p.json --branch=v-${B}', ['v-b2']],
    ['for b in b2 b3; do os-optics-kit node commit $b.json --branch $b; done', ['b2', 'b3']], ['for i in {1..3}; do os-optics-kit optimize s$i.json --branch r$i; done | tee log', ['r1', 'r2', 'r3']],
    ['L="b2 b3"; for b in $L; do os-optics-kit node commit p.json --solution "$b"; done', ['b2', 'b3']], ['K="uv run os-optics-kit"; $K node commit p.json --branch b2', ['b2']],
    ["os-optics-kit node commit p.json --branch 'b$2'", ['b$2']],
    ['os-optics-kit node commit p.json --branch "$B"', []], ['for f in *.json; do os-optics-kit node commit $f --branch "$(basename $f .json)"; done', []],
    ['if [ -f wide ]; then b=b2; else b=b3; fi; os-optics-kit node commit p.json --branch $b', []], ['b=b2; b=$(cat name); os-optics-kit node commit p.json --branch $b', []],
    ['for b in b2 b3; do ls; done; os-optics-kit node commit p.json --branch $b', []],
    ['b=b2; [ -f wide ] ||\n b=b3; os-optics-kit node commit p.json --branch $b', []], ['b=b2; [ -f wide ] && b=b3 || ls; os-optics-kit node commit p.json --branch $b', []],
    ['cd w && b=b2; os-optics-kit node commit p.json --branch $b', ['b2']], ['b=b2; os-optics-kit node commit p.json --branch $b && b=b3 && os-optics-kit node commit p.json --branch $b', ['b2', 'b3']],
    ['{ b=b2; os-optics-kit node commit p.json --branch $b; } > log', ['b2']]] as const) {
    assert.deepEqual(branchesOf(command, 'bash'), branches, command)
    assert.equal(commitsBoundSolution(command, 'bash'), false, command)
  }
})

test('of several evaluations on a line the last one gives the verdict', () => {
  const run = (assessment: string) => `{\n  "targets": [{"assessment": "${assessment}"}]\n}\n`
  const search = '{"status":"COMPLETED","feasible_count":2}\n'
  const verdict = (command: string, output: string) => targetsVerdict({ command, ok: true, output })
  assert.equal(verdict('os-optics project run a.json; os-optics project run b.json', run('UNMET') + run('MET')), 'met')
  assert.equal(verdict('os-optics-kit optimize s.json; os-optics project run best.json', search + run('UNMET')), 'unmet')
  assert.equal(verdict('os-optics project run a.json; os-optics-kit optimize s.json; os-optics-kit node commit b.json', `${run('UNMET')}${search}{"status":"COMMITTED"}\n`), 'met')
  // A loop says what the same commands say written out, whether the line shows its values or not.
  for (const [tool, loop] of [['bash', 'for s in a b; do os-optics project run $s.json; done'], ['bash', 'for s in *.json; do os-optics project run "$s"; done'], ['bash', 'ls *.json | while read s; do os-optics project run $s; done'],
    ['pwsh', "foreach ($s in 'a','b') { os-optics project run \"$s.json\" }"], ['pwsh', 'Get-ChildItem *.json | ForEach-Object { os-optics project run $_ }']] as const) {
    const said = (output: string) => targetsVerdict({ command: loop, tool, ok: true, output })
    assert.deepEqual([said(run('UNMET') + run('MET')), said(run('MET') + run('UNMET')), said('')], ['met', 'unmet', undefined], loop)
  }
  assert.equal(verdict('for s in *.json; do os-optics-kit optimize $s; done', '{"status":"FEASIBLE","feasible_count":2}\n{"status":"NO_FEASIBLE","feasible_count":0}\n'), 'unmet')
})

test('a failed call gives no signal; a branch seen before gives no new routes signal', () => {
  assert.equal(classify({ command: 'os-optics-kit tolerance x', ok: false, output: '' }, none).signal, undefined)
  const first = classify(ok('os-optics-kit node commit --branch a'), none)
  assert.equal(first.signal, undefined)
  assert.deepEqual(first.branches, ['a'])
  assert.equal(classify(ok('os-optics-kit node commit --branch a'), new Set(['a'])).signal, undefined)
  assert.equal(classify(ok('os-optics-kit node commit --branch b'), new Set(['a'])).signal?.kind, 'routes')
})

test('words-and-client-7: a second solution is the signal, however it is named: --branch, --solution, or the solution the lead is bound to', async () => {
  // The words people and the model read say Solution.
  assert.deepEqual(classify(ok('os-optics-kit node commit p.json --branch b'), new Set(['a'])).signal, { kind: 'routes', detail: 'a second solution (b)', step: 'work on solution b' })
  // A third or later solution is another one, not a second.
  assert.deepEqual(classify(ok('os-optics-kit node commit p.json --branch c'), new Set(['a', 'b'])).signal, { kind: 'routes', detail: 'another solution (c)', step: 'work on solution c' })
  // The Kit's newer spelling of the option.
  for (const command of ['os-optics-kit node commit p.json --solution b -m x', 'os-optics-kit node commit --solution=b p.json', 'python scripts/evaluate.py --solution "b" cases/x']) {
    assert.deepEqual(branchesOf(command), ['b'], command)
    assert.equal(classify(ok(command), new Set(['a'])).signal?.kind, 'routes', command)
  }
  // A commit that names no solution writes the bound one.
  assert.equal(commitsBoundSolution('os-optics-kit node commit project.json -m "first"'), true)
  assert.equal(commitsBoundSolution('os-optics-kit node commit project.json --solution b'), false)
  for (const chained of ['os-optics-kit node commit p.json; os-optics-kit architecture petzval --branch b2', 'os-optics-kit optimize s.json --branch b2 && os-optics-kit node commit p.json']) {
    assert.equal(commitsBoundSolution(chained), true, chained)
    assert.deepEqual(branchesOf(chained), ['b2'], chained)
  }
  const next = 'os-optics-kit node commit p.json -m "a; b" \\\n  --solution b2'
  assert.deepEqual([commitsBoundSolution(next), branchesOf(next)], [false, ['b2']], 'the option may stand in the next line')
  const told = 'os-optics-kit node commit p.json -m "not --solution b2"'
  assert.deepEqual([commitsBoundSolution(told), branchesOf(told)], [true, []], 'a message names no solution')
  assert.equal(commitsBoundSolution('os-optics-kit node commit --help'), false)
  assert.equal(commitsBoundSolution('os-optics-kit node log'), false)
  assert.equal(commitsBoundSolution('os-optics project run p.json --out-dir r'), false)
  assert.deepEqual(classify(ok('os-optics-kit node commit project.json'), none, ['s1']), { branches: ['s1'] })
  assert.deepEqual(classify(ok('os-optics-kit node commit project.json'), new Set(['s1']), ['b2']), { signal: { kind: 'routes', detail: 'a second solution (b2)', step: 'work on solution b2' }, branches: ['b2'] })
  assert.equal(classify(ok('os-optics-kit node commit project.json'), new Set(['s1']), ['s1']).signal, undefined)
  // At run time: the lead starts a second solution with the `requirement` tool (no --branch anywhere) and commits there.
  let solution = 'old-line'
  let design = 'd-000000000001'
  const f = fakeRuntime('autonomous', [], { options: { bindings: { bindingFor: (id: string) => (id === 'S-lead'
    ? { workspace: '/w', design, variant: solution, origin: 'agent', bound_at: 'x' } satisfies DesignBinding : undefined) } } })
  await call(f, 'S-lead', 'os-optics-kit node commit project.json -m other-requirement')
  // The conversation moves to another requirement: its solution there is no second line of work.
  design = 'd-0123456789ab'
  solution = 's1'
  await call(f, 'S-lead', 'os-optics-kit node commit project.json -m baseline')
  await call(f, 'S-lead', 'os-optics-kit node commit project.json -m again')
  assert.deepEqual(await step(f, 'S-lead'), [], 'one solution is no checkpoint')
  solution = 'b2'
  // A helper's commit on its own solution is not the lead's second line of work.
  f.agents.set('S-c', { id: 'S-c', status: 'running', session: { header: { id: 'S-c', origin: 'subagent', parentSession: 'S-lead' } }, ctx: {} })
  await call(f, 'S-c', 'os-optics-kit node commit project.json -m helper')
  assert.deepEqual(await step(f, 'S-lead'), [])
  await call(f, 'S-lead', 'os-optics-kit node commit project.json -m asphere')
  const said = await step(f, 'S-lead') as unknown as { source: { kind: string; summary: string }; content: { text: string }[] }[]
  assert.deepEqual(said.map(m => [m.source.kind, m.source.summary]), [[CHECKPOINT_KIND, 'Team checkpoint: a second solution (b2)']])
  assert.match(said[0]!.content[0]!.text, /^OS Optics team checkpoint \(once per conversation\): a second solution \(b2\)\./)
  // An unbound conversation (the workspace-wide records): a plain commit is no signal, as before.
  const unbound = fakeRuntime()
  await call(unbound, 'S-lead', 'os-optics-kit node commit project.json -m one')
  await call(unbound, 'S-lead', 'os-optics-kit node commit project.json -m two')
  assert.deepEqual(await step(unbound, 'S-lead'), [])
})

const routes: Signal = { kind: 'routes', detail: 'a second solution (b)' }

test('the checkpoint goes only to the root lead, in Autonomous mode, once, for a non-terminal signal', () => {
  const base = { mode: 'autonomous' as const, preset: 'os-optics-lead', isRoot: true, alreadyNotified: false, signal: routes }
  assert.equal(wantsCheckpoint(base), true)
  assert.equal(wantsCheckpoint({ ...base, mode: 'user-directed' }), false)
  assert.equal(wantsCheckpoint({ ...base, preset: 'standard' }), false)
  assert.equal(wantsCheckpoint({ ...base, preset: undefined }), false)
  assert.equal(wantsCheckpoint({ ...base, isRoot: false }), false)
  assert.equal(wantsCheckpoint({ ...base, alreadyNotified: true }), false)
  assert.equal(wantsCheckpoint({ ...base, signal: undefined }), false)
  assert.equal(wantsCheckpoint({ ...base, signal: { kind: 'terminal', detail: 'x' } }), false)
})

test('the checkpoint names the signal, offers the three choices with exact commands, and leaves the user in charge', () => {
  const text = checkpointText(routes, { helpers: 0, reviews: 0, team: false })
  for (const words of ['a second solution (b)', 'Decide now', 'team task open', 'team brief tactical-commander',
    'agent_preset: "os-optics-commander"', 'team review start optical', `agent_preset: "${STAFF_PRESET}"`,
    'subagent_fork', 'team ledger add strategy', 'team init', 'decision from the user', 'will not be repeated']) {
    assert.ok(text.includes(words), words)
  }
  // kit#216: the notice asks how the work is organised; it does not declare the design deep.
  assert.ok(!text.includes('no longer a quick one'))
  assert.ok(text.includes('workflows/delivery-depth.md') && text.includes('a quick check stays quick'))
  // Helpers and reviews already exist: no delegation lecture.
  const organised = checkpointText(routes, { helpers: 2, reviews: 1, team: true })
  assert.ok(!organised.includes('team task open'))
  assert.ok(!organised.includes('team init'))
  assert.ok(organised.includes('2 helper(s)'))
})

test('the delivery check speaks for UNREVIEWED and PARTIAL only, and names the scope', () => {
  const outcome = (status: string) => ({ schema_version: 2, status: 'DELIVERED', review: { status, unreviewed_scope: ['no mission review'] } })
  for (const status of ['UNREVIEWED', 'PARTIAL']) {
    const text = reviewCheckText(outcome(status), 'abcdef0123456789') ?? ''
    assert.ok(text.includes(status) && text.includes('no mission review') && text.includes('(outcome abcdef0123456789)'))
    assert.ok(text.includes('never call the work reviewed') && text.includes('apart from the physical results'))
  }
  for (const status of ['REVIEWED', 'NOT_REQUIRED', 'WAIVED']) assert.equal(reviewCheckText(outcome(status), 'x'), undefined)
  assert.equal(reviewCheckText({ schema_version: 1, status: 'DELIVERED' }, 'x'), undefined)
  assert.equal(reviewCheckText(null, 'x'), undefined)
})

test('a prompt binds to the Kit task, review or brief it hands over', () => {
  assert.deepEqual(bindingOf('Read .os-optics/team/briefs/tactical-commander-relay-1.md and follow it. Work in /w.'), {
    key: 'task:relay', path: '.os-optics/team/briefs/tactical-commander-relay-1.md', role: 'tactical-commander', task: 'relay',
  })
  assert.equal(bindingOf('Read .os-optics/team/briefs/secretary-records-2.md and follow it.')?.key, 'task:records')
  assert.equal(bindingOf('Read .os-optics/team/reviews/R3/brief-initial.md and follow it.')?.key, 'review:R3')
  assert.equal(bindingOf('Read .os-optics/team/briefs/optical-staff-1.md and follow it.')?.key, 'brief:briefs/optical-staff-1.md')
  // The Kit names the brief by its full path, with forward slashes on every system.
  for (const folder of ['/home/user/My lens', 'C:/Users/user/My lens']) {
    assert.deepEqual(bindingOf(`Read ${folder}/.os-optics/team/reviews/R3/brief-initial.md and follow it. Work in ${folder}.`),
      { key: 'review:R3', path: '.os-optics/team/reviews/R3/brief-initial.md', review: 'R3' })
  }
  assert.equal(bindingOf('Check the relay lens and report.'), undefined)
})

const task = bindingOf('Read .os-optics/team/briefs/tactical-commander-relay-1.md and follow it.')!
const review = bindingOf('Read .os-optics/team/reviews/R1/brief-initial.md and follow it.')!
const helper = (over: Partial<BoundHelper> = {}): BoundHelper => ({ id: 'S-c', name: 'cmd', busy: false, ended: false, ...over })
const guard = (over: Partial<Parameters<typeof dispatchDecision>[0]> = {}) => dispatchDecision({
  tool: 'subagent', binding: task, agentPreset: 'os-optics-commander', staffOffered: true, inFlight: false,
  bound: [], deniedOnce: new Set(), ...over,
})

test('dispatch guard: a running helper is never doubled; an idle one is refused once, then allowed', () => {
  assert.deepEqual(guard(), { kind: 'allow' })
  const running = guard({ bound: [helper({ busy: true })] })
  assert.equal(running.kind, 'deny')
  assert.ok(running.kind === 'deny' && running.reason.includes('send_message') && running.once === undefined)
  assert.equal(guard({ inFlight: true }).kind, 'deny')
  const idle = guard({ bound: [helper()] })
  assert.ok(idle.kind === 'deny' && idle.once === 'S-c' && idle.reason.includes('task instance relay cmd --end'))
  assert.deepEqual(guard({ bound: [helper()], deniedOnce: new Set(['S-c']) }), { kind: 'allow' })
  assert.deepEqual(guard({ bound: [helper({ ended: true })] }), { kind: 'allow' })
})

test('dispatch guard: a review goes to a fresh staff helper, never through a fork', () => {
  const fork = guard({ tool: 'subagent_fork', binding: review, agentPreset: undefined })
  assert.ok(fork.kind === 'deny' && fork.info.code === 'REVIEW_NOT_INDEPENDENT')
  const bare = guard({ binding: review, agentPreset: undefined })
  assert.ok(bare.kind === 'deny' && bare.info.code === 'REVIEW_NEEDS_STAFF' && bare.reason.includes(STAFF_PRESET))
  assert.deepEqual(guard({ binding: review, agentPreset: STAFF_PRESET }), { kind: 'allow' })
  // A tool that does not offer the staff preset cannot be asked for it (no endless refusal).
  assert.deepEqual(guard({ binding: review, agentPreset: undefined, staffOffered: false }), { kind: 'allow' })
})

test('dispatch guard: a review is replaced only while it has no judgement, and is never done twice', () => {
  const on = (stages: string[], bound: BoundHelper[], over = {}) => guard({ binding: review, agentPreset: STAFF_PRESET, bound,
    record: { kind: 'mission', stages: new Set(stages), writers: new Set(stages.length ? ['S-c'] : []) }, ...over })
  // Not judged yet: refused once, and the way on is one that works (the lead can record no judgement for its reviewer).
  const idle = on([], [helper()])
  assert.ok(idle.kind === 'deny' && idle.once === 'S-c' && /To replace it instead, call again/.test(idle.reason))
  assert.deepEqual(on([], [helper()], { deniedOnce: new Set(['S-c']) }), { kind: 'allow' })
  // Judged by one helper: only that helper can finish it.
  const judged = on(['initial'], [helper()], { deniedOnce: new Set(['S-c']) })
  assert.ok(judged.kind === 'deny' && judged.info.code === 'REVIEW_HAS_ITS_REVIEWER' && judged.once === undefined)
  assert.match(judged.reason, /`send_message` to cmd, who wrote it.*`os-optics-kit team review start mission`/)
  const gone = on(['initial'], [])
  assert.ok(gone.kind === 'deny' && !gone.reason.includes('send_message') && gone.reason.includes('Open a new review'))
  // Finished: the old brief names the old design.
  const done = on(['initial', 'final'], [helper({ ended: true })])
  assert.ok(done.kind === 'deny' && done.info.code === 'REVIEW_FINISHED' && done.reason.includes('`os-optics-kit team review start mission`'))
  assert.deepEqual(on(['initial', 'final'], [], { hostGuard: false }), { kind: 'allow' })
})

test('runtime: each requirement numbers its own reviews: R1 of the second is not held by the reviewer of the first', async () => {
  const events = [{ type: 'user/message', data: { source: { kind: 'subagent' }, content: [{ type: 'text', text: 'Read .os-optics/designs/d-one/team/reviews/R1/brief-initial.md and follow it.' }] } }]
  let design = 'd-one'
  const bindings = { bindingFor: () => ({ design, workspace, variant: 's1' }) as unknown as DesignBinding }
  const workspace = mkdtempSync(join(tmpdir(), 'oso-team-'))
  const f = fakeRuntime('autonomous', [], { workspace, options: { bindings }, services: {
    subagents: { listDescendants: async () => [{ kind: 'child', id: 'S-r', path: 'optical-a' }], resolveName: async () => 'S-x', namesOf: () => ({ self: 'x' }) },
    sessionQuery: { observeSession: async (id: string) => ({ events: id === 'S-r' ? events : [], inheritedEventCount: 0, [Symbol.dispose]() {} }) },
  } })
  for (const id of ['d-one', 'd-two']) {
    mkdirSync(join(workspace, `.os-optics/designs/${id}/team`), { recursive: true })
    writeFileSync(join(workspace, `.os-optics/designs/${id}/team/journal.jsonl`), `${event({ type: 'review', action: 'start', id: 'R1', kind: 'optical', actor: { session: 'S-lead', root: 'S-lead' } })}\n`)
  }
  const dispatch = async (id: string) => {
    const args = { name: 'n', agent_preset: STAFF_PRESET, prompt: `Read .os-optics/designs/${id}/team/reviews/R1/brief-initial.md and follow it.` }
    const decision = await f.listeners.get('tools/pre-execute')!({ name: 'subagent', agent: f.agents.get('S-lead'), arguments: args }, async () => ({ kind: 'allow' }))
    return decision.info?.code ?? decision.kind
  }
  assert.equal(await dispatch('d-one'), 'HELPER_KEEPS_CONTEXT')
  design = 'd-two'
  assert.equal(await dispatch('d-two'), 'allow')
  assert.equal(await dispatch('d-one'), 'REVIEW_OF_ANOTHER_DESIGN', 'its judgement would go to R1 of d-two')
})

test('the staff preset is read from either parameter shape', () => {
  assert.deepEqual(presetChoices({ agent_preset: { type: 'string', enum: [STAFF_PRESET] } }), [STAFF_PRESET])
  assert.deepEqual(presetChoices({ type: 'object', properties: { agent_preset: { enum: [STAFF_PRESET, 'x'] } } }), [STAFF_PRESET, 'x'])
  assert.deepEqual(presetChoices({ prompt: { type: 'string' } }), [])
  assert.deepEqual(presetChoices(undefined), [])
})

const event = (e: Record<string, unknown>) => JSON.stringify({ schema: 'os-optics-kit.team.event', schema_version: 1, ...e })

test('the team record shows an end: a task instance end or close, a final review', () => {
  const facts = journalFacts([
    event({ type: 'task', action: 'instance', name: 'relay', label: 'cmd', phase: 'end' }),
    event({ type: 'task', action: 'close', name: 'other', result: 'done' }),
    event({ type: 'review', action: 'start', id: 'R1', kind: 'optical' }),
    event({ type: 'review', action: 'submit', id: 'R1', stage: 'initial' }),
    JSON.stringify({ schema: 'something-else', type: 'review', action: 'submit', id: 'R1', stage: 'final' }),
    '{torn',
  ].join('\n'))
  assert.equal(facts.exists, true)
  assert.equal(recordedEnd(task, { id: 'S-c', name: 'cmd' }, facts), true)
  assert.equal(recordedEnd(task, { id: 'S-d', name: 'lead/cmd-2' }, facts), false)
  assert.equal(recordedEnd(bindingOf('.os-optics/team/briefs/tactical-commander-other-1.md')!, { id: 'x', name: 'y' }, facts), true)
  assert.equal(recordedEnd(review, { id: 'S-s', name: 'staff' }, facts), false)
  assert.equal(facts.reviews.get('R1')?.stages.has('initial'), true)
  assert.equal(journalFacts(undefined).exists, false)
})

/** A workspace record of reviews opened with `--inputs`, and the runtime around the lead and a helper S-r of it. */
function viewRuntime(workspace?: string) {
  const f = fakeRuntime('autonomous', [], workspace === undefined ? {} : { workspace })
  const team = '.os-optics/team'
  const events: Record<string, unknown>[] = []
  const record = (event: Record<string, unknown>) => {
    events.push({ schema: 'os-optics-kit.team.event', schema_version: 1, actor: { session: 'S-lead', root: 'S-lead' }, ...event })
    mkdirSync(join(f.workspace, team), { recursive: true })
    writeFileSync(join(f.workspace, team, 'journal.jsonl'), events.map(event => JSON.stringify(event)).join('\n') + '\n')
  }
  const open = (id: string, extra = {}) => {
    const view = `${team}/reviews/${id}/initial-tmp${id}`
    mkdirSync(join(f.workspace, view, 'inputs'), { recursive: true })
    record({ type: 'review', action: 'start', id, kind: 'optical', packet: { view, brief: `${view}/brief-initial.md` }, ...extra })
    return view
  }
  const helper = (id: string) => f.agents.set(id, { id, status: 'idle', session: { header: { id, origin: 'subagent', parentSession: 'S-lead', agentPreset: STAFF_PRESET } }, ctx: {} })
  helper('S-r')
  const pre = (agent: string, name: string, args: unknown) => f.listeners.get('tools/pre-execute')!({ name, agent: f.agents.get(agent), arguments: args }, async () => ({ kind: 'allow' }))
  const dispatch = async (prompt: string, tool = 'subagent') => {
    const decision = await pre('S-lead', tool, { name: 'reviewer', agent_preset: STAFF_PRESET, prompt })
    return { code: decision.info?.code ?? decision.kind, reason: decision.reason as string }
  }
  const first = async (agent: string, prompt: string) => (await f.listeners.get('agent/pre-step')!({ agent: f.agents.get(agent) },
    async () => ({ kind: 'enter', messages: [{ role: 'user', content: [{ type: 'text', text: 'Agent lead sent a message: ' }, { type: 'text', text: prompt }] }] }))).messages
  const folder = (agent: string, path: string | null = null) => f.listeners.get('working-directory/access')!({ agent: f.agents.get(agent), path }, async () => '/live')
  return { ...f, team, record, open, helper, pre, dispatch, first, folder }
}
const BARE = 'Read brief-initial.md in the supplied view.'

test('a frozen view goes to the review the record names; two open reviews are never guessed between', async () => {
  const f = viewRuntime()
  assert.equal((await f.dispatch('Compare the initial view of the lens with brief-initial notes.')).code, 'allow')
  assert.equal((await f.dispatch(BARE)).code, 'REVIEW_VIEW_UNKNOWN')
  // Another conversation's review is not meant by a prompt that names none.
  f.open('R1', { actor: { session: 'S-other', root: 'S-other' } })
  assert.equal((await f.dispatch(BARE)).code, 'REVIEW_VIEW_UNKNOWN')
  const two = f.open('R2')
  assert.equal((await f.dispatch(BARE, 'subagent_fork')).code, 'REVIEW_NOT_INDEPENDENT')
  assert.equal((await f.dispatch(BARE)).code, 'allow')
  assert.equal((await f.dispatch(`Read ${two}/brief-initial.md and follow it.`)).code, 'ALREADY_DISPATCHED', 'the same review by its path')
  const three = f.open('R3')
  const unclear = await f.dispatch(BARE)
  assert.equal(unclear.code, 'REVIEW_VIEW_AMBIGUOUS')
  // Each prompt the refusal offers is accepted as it stands.
  const offered = [...unclear.reason.matchAll(/`(Read [^`]+)`/g)].map(m => m[1]!)
  assert.deepEqual(offered.map(prompt => prompt.includes(two) ? 'R2' : prompt.includes(three) ? 'R3' : prompt), ['R2', 'R3'])
  assert.equal((await f.dispatch(offered[1]!)).code, 'allow')
  assert.equal((await f.dispatch(`${BARE} This is review R2.`)).code, 'ALREADY_DISPATCHED')
  assert.equal((await f.dispatch(`${BARE} Check the radius R3 = 41 mm.`)).code, 'REVIEW_VIEW_AMBIGUOUS', 'a lens radius names no review')
  // A view the record does not hold (an interrupted start leaves one), and a finished review.
  assert.equal((await f.dispatch(`Read ${three}x/brief-initial.md and follow it.`)).code, 'REVIEW_VIEW_UNKNOWN')
  f.record({ type: 'review', action: 'submit', id: 'R3', stage: 'final' })
  assert.equal((await f.dispatch(offered[1]!)).code, 'REVIEW_VIEW_UNKNOWN')
})

test('the reviewer of a frozen view works beside it and sees nothing else of the workspace until its final judgement',
  { skip: process.platform === 'win32' && 'POSIX commands and links' }, async () => {
  const f = viewRuntime()
  const view = join(f.workspace, f.open('R1'))
  const inbox = join(f.workspace, f.team, 'reviews/R1/inbox')
  assert.equal(await f.folder('S-r'), '/live', 'not bound before its first step')
  await f.dispatch(BARE)
  const messages = await f.first('S-r', BARE)
  assert.equal(messages.length, 2)
  assert.equal(messages[1].source.kind, 'os-optics-review-view')
  assert.ok(messages[1].content[0].text.includes(`read ${view.replaceAll('\\', '/')}/brief-initial.md`))
  assert.equal((await f.first('S-r', BARE)).length, 1, 'told once')
  assert.equal(await f.folder('S-r'), inbox)
  assert.ok(existsSync(inbox))
  assert.equal(await f.folder('S-r', '/given'), '/live', 'a move is not redirected')
  assert.equal(await f.folder('S-lead'), '/live')

  const code = async (name: string, args: unknown) => { const d = await f.pre('S-r', name, args); return d.info?.code ?? d.kind }
  const shell = (command: string) => code('bash', { command })
  const live = join(f.workspace, 'designs/lens/main')
  for (const command of [`cat ${view}/inputs/p.json`, 'ls; pwd', `cd ${view}/inputs && ls ..`, 'ls ../initial-tmpR1/inputs', 'sed -n 1,5p initial.md | grep a/b',
    `os-optics project run ${view}/inputs/p.json --out-dir run`, `python3 -c "print(open('${view}/inputs/p.json').read())"`,
    'mkdir -p work && cd work && python3 ../calc.py',
    `cat > initial.md <<'EOF'\nI read only ${view}. The project ${live} was not consulted.\nEOF\nwc -w initial.md`,
    `cat > initial.md <<'EOF'\nThe limits ... leave ../margins and "a / b" open.\nEOF\nos-optics-kit team review submit R1 --stage initial initial.md`]) {
    assert.equal(await shell(command), 'allow', command)
  }
  for (const command of [`cat ${live}/p.json`, `cat ${f.workspace}/${f.team}/journal.jsonl`, 'cat ../../../journal.jsonl', 'ls ..', 'cd work && cat ../../initial.md',
    `cat > a.sh <<'EOF'\ncat ${live}/p.json\nEOF\nbash a.sh`, 'cd .. && ls', `cd ${view}/inputs && ls ../../..`,
    `for f in ${live}/*; do cat "$f"; done`, `python3 - <<'EOF'\nprint(open('../../../journal.jsonl').read())\nEOF`, `python3 -c "open('${live}/p.json')"`, `bash -c "cat ${live}/p.json"`,
    `grep -r spot ${join(f.workspace, '..')}`, 'cat "$DSH_OSO_DESIGN_DIR/p.json"', 'git log', 'os-optics-kit node log', 'bash -c "os-optics-kit node show HEAD --project"', 'python3 -m os_optics_kit requirement list',
    'os-optics-kit team status', 'os-optics-kit team review submit R2 --stage initial initial.md', 'os-optics-kit team review history R1']) {
    assert.equal(await shell(command), 'REVIEW_VIEW_ONLY', command)
  }
  assert.equal(await code('bash', { command: 'ls', workdir: live }), 'REVIEW_VIEW_ONLY')
  assert.equal(await code('read', { file_path: `${view}/brief-initial.md` }), 'allow')
  assert.equal(await code('read', { file_path: 'initial.md' }), 'allow')
  assert.equal(await code('read', { file_path: `${live}/p.json` }), 'REVIEW_VIEW_ONLY')
  symlinkSync(f.workspace, join(inbox, 'link'))
  assert.equal(await code('read', { file_path: 'link/p.json' }), 'REVIEW_VIEW_ONLY')
  assert.equal(await code('grep', { pattern: 'spot', path: f.workspace }), 'REVIEW_VIEW_ONLY')
  assert.equal(await code('grep', { pattern: '../x' }), 'allow', 'a search text is no path')
  assert.equal(await code('glob', { pattern: `${live}/**/*.json` }), 'REVIEW_VIEW_ONLY')
  assert.equal(await code('requirement', { action: 'show' }), 'REVIEW_VIEW_ONLY')
  assert.equal(await code('team_task_list', {}), 'REVIEW_VIEW_ONLY')

  // Stage two: the released view is added, the live project stays out.
  const history = `${f.team}/reviews/R1/history-tmp2`
  f.record({ type: 'review', action: 'submit', id: 'R1', stage: 'initial' })
  assert.equal(await shell('os-optics-kit team review history R1'), 'allow')
  assert.equal(await shell('os-optics-kit team review history R1 --inputs x'), 'REVIEW_VIEW_ONLY')
  assert.equal(await code('read', { file_path: join(f.workspace, history, 'brief-history.md') }), 'REVIEW_VIEW_ONLY')
  f.record({ type: 'review-history', id: 'R1', packet: { view: history } })
  assert.equal(await code('read', { file_path: join(f.workspace, history, 'brief-history.md') }), 'allow')
  assert.equal(await shell(`cat ${live}/p.json`), 'REVIEW_VIEW_ONLY')
  f.record({ type: 'review', action: 'submit', id: 'R1', stage: 'final' })
  assert.equal(await shell(`cat ${live}/p.json`), 'allow')
  assert.equal(await f.folder('S-r'), '/live')
})

test('the reviewer of a frozen view is held to it in PowerShell too, with the paths as Windows writes them', async () => {
  const f = viewRuntime()
  const view = join(f.workspace, f.open('R1'))
  await f.dispatch(BARE)
  await f.first('S-r', BARE)
  const live = join(f.workspace, 'designs/lens/main')
  const pwsh = async (command: string) => { const d = await f.pre('S-r', 'pwsh', { command }); return d.info?.code ?? d.kind }
  const back = (path: string) => path.replace(/\//g, '\\')
  for (const command of [`Get-Content ${back(view)}\\inputs\\p.json -Raw | ConvertFrom-Json`, 'Get-ChildItem; $PWD', `Set-Location "${view}/inputs"; Get-ChildItem ..`, 'gci ..\\initial-tmpR1\\inputs',
    "Get-Content initial.md, a.txt | Where-Object { $_ -match 'a/b' }", '$n = 1..3; Get-Content "$PWD\\initial.md"', '$o = os-optics-kit team role show; $o | Select-Object -First 5',
    "('a.b' -split '\\.')[0]", "$s.Replace('\\', '/'); $x / 2", "Select-String -Path initial.md -Pattern '\\.'",
    'mkdir work -Force; cd work; python ..\\calc.py', `@'\nI read only ${view}. The project ${live} was not consulted.\n'@ | Set-Content initial.md; Get-Content initial.md`,
    `os-optics project run (Join-Path '${view}' 'inputs\\p.json') --out-dir run`, `@'\nThe limits ... leave ../margins and "a / b" open.\n'@ | Set-Content initial.md\nos-optics-kit team review submit R1 --stage initial initial.md`]) {
    assert.equal(await pwsh(command), 'allow', command)
  }
  for (const command of [`Get-Content ${back(live)}\\p.json`, `gc '${live}/p.json' | Select-Object -First 3`, 'Get-Content ..\\..\\..\\journal.jsonl', 'dir ..', 'dir \\', 'Set-Location ..; ls', 'Set-Location work; gc ..\\..\\initial.md', `@'\ngc ${live}/p.json\n'@ > a.ps1; .\\a.ps1`, `cd ${view}/inputs; ls ..\\..\\..`, 'Get-Content initial.md,..\\..\\x.md',
    `foreach ($f in Get-ChildItem ${live}) { Get-Content $f }`, `Get-ChildItem ${view} | ForEach-Object { Get-Content '../../../journal.jsonl' }`, `$p = '${back(live)}'; Get-Content "$p\\p.json"`, "$up = '..'; ls $up", 'Get-Content (Join-Path .. journal.jsonl)',
    'Get-Content "$PWD\\..\\x.md"', "'x' > ..\\x.md", `python -c "open('../../../journal.jsonl')"`, `powershell -Command "Get-Content ${live}/p.json"`, 'Get-Content $env:DSH_OSO_DESIGN_DIR\\p.json', 'Git.exe log', '& { git show HEAD }', '$r = os-optics-kit node log',
    'iex "os-optics-kit node show HEAD"', '& "C:\\x y\\OS-Optics-Kit.exe" requirement list', 'os-optics-kit team status | Out-String']) {
    assert.equal(await pwsh(command), 'REVIEW_VIEW_ONLY', command)
  }
})

test('a workspace whose path holds blanks: the frozen view is open, the live project is not, in either shell', async () => {
  const f = viewRuntime(join(mkdtempSync(join(tmpdir(), 'oso-team-')), '我的 设计 (1)'))
  const slash = (path: string) => path.replace(/\\/g, '/')
  const view = slash(join(f.workspace, f.open('R1')))
  const live = slash(join(f.workspace, 'designs/lens/s1'))
  await f.dispatch(BARE)
  await f.first('S-r', BARE)
  const code = async (name: string, command: string) => { const d = await f.pre('S-r', name, { command }); return d.info?.code ?? d.kind }
  const escaped = (path: string) => path.replace(/[ ()]/g, '\\$&')
  const python = (path: string) => `python3 - <<'EOF'\nprint(open('${path}/p.json').read())\nEOF`
  for (const [name, command] of [['bash', `cat "${view}/inputs/p.json"`], ['bash', `cat ${escaped(view)}/inputs/p.json`], ['bash', `cd '${view}/inputs' && ls ..`], ['bash', python(`${view}/inputs`)],
    ['bash', `python3 -c "a = 1 / 2; print(a)"; awk '/a (b)/ {print}' notes.txt; mkdir -p "my notes" && cd "my notes"`], ['pwsh', `Get-Content '${view}/inputs/p.json'`], ['pwsh', `cd "${view}/inputs"; ls ..`]]) {
    assert.equal(await code(name!, command!), 'allow', command)
  }
  for (const [name, command] of [['bash', `cat "${live}/p.json"`], ['bash', `cat '${live}/p.json'`], ['bash', `cat ${escaped(live)}/p.json`],
    ['bash', `cd "${slash(f.workspace)}" && ls`], ['bash', python(live)], ['bash', `python3 -c "print(open('${live}/p.json').read())"`], ['pwsh', `Get-Content '${live}/p.json'`],
    ['pwsh', `Set-Location "${slash(f.workspace)}"; ls`]]) {
    assert.equal(await code(name!, command!), 'REVIEW_VIEW_ONLY', command)
  }
})

test('after a restart the reviewer of a frozen view is found again by the notice in its Session', async () => {
  const f = viewRuntime()
  const view = f.open('R1')
  const events = [
    { type: 'user/message', data: { source: { kind: 'subagent' }, content: [{ type: 'text', text: BARE }] } },
    { type: 'user/message', data: { source: { kind: 'os-optics-review-view' }, content: [{ type: 'text', text: `Its supplied view is ${f.workspace}/${view}: read ${f.workspace}/${view}/brief-initial.md` }] } },
  ]
  ;(f.ctx.get('sessionQuery') as { observeSession: unknown }).observeSession = async (id: string) => ({ events: id === 'S-r' ? events : [], inheritedEventCount: 0, [Symbol.dispose]() {} })
  assert.equal(await f.folder('S-r'), join(f.workspace, f.team, 'reviews/R1/inbox'))
  assert.equal((await f.observer.binding('S-r'))?.key, 'review:R1')
})

test('two reviewers in one folder are told where their brief is and to name their judgement files apart', async () => {
  const f = viewRuntime()
  const prompt = (id: string) => `Read .os-optics/team/reviews/${id}/brief-initial.md and follow it. Work in ${f.workspace}.`
  f.helper('S-m')
  const told: string[] = []
  for (const [agent, id] of [['S-r', 'R1'], ['S-m', 'R2']] as const) {
    f.record({ type: 'review', action: 'start', id, kind: id === 'R1' ? 'optical' : 'mission' })
    const messages = await f.first(agent, prompt(id))
    assert.deepEqual(messages.slice(1).map((m: any) => m.source.kind), ['os-optics-review-files'])
    told.push(messages[1].content[0].text)
    const brief = join(f.workspace, `.os-optics/team/reviews/${id}/brief-initial.md`).replace(/\\/g, '/')
    assert.ok(told.at(-1)!.includes(brief))
    f.agents.get(agent).log = messages.map((data: unknown) => ({ type: 'user/message', data }))
    assert.equal((await f.pre(agent, 'read', { file_path: join(f.workspace, '.os-optics/team/journal.jsonl') })).info?.code, 'REVIEW_STAGE_ONE')
    assert.equal((await f.pre(agent, 'read', { file_path: brief })).kind, 'allow', 'the path it is given is open to it')
    assert.equal((await f.first(agent, prompt(id))).length, 1, 'told once')
  }
  assert.ok(told[0]!.includes('R1-initial.md') && told[0]!.includes('R1-final.md') && told[1]!.includes('R2-initial.md'))
  f.helper('S-t')
  assert.equal((await f.first('S-t', 'Read .os-optics/team/briefs/tactical-commander-relay-1.md and follow it.')).length, 1, 'no reviewer')
  // A later message that names a brief, such as a reviewer's result to the commander that started it, makes nobody its reviewer.
  f.agents.get('S-t').log = [{ type: 'user/message', data: { source: { kind: 'subagent' }, content: [{ type: 'text', text: 'Read .os-optics/team/briefs/tactical-commander-relay-1.md and follow it.' }] } }]
  assert.equal((await f.first('S-t', `optical-a finished: ${prompt('R1')} done.`)).length, 1, 'the commander reviews nothing')
})

test('before its first judgement a review helper cannot open the team record, but may read its own brief', () => {
  const r = { id: 'R1', kind: 'mission', brief: '.os-optics/team/reviews/R1/brief-initial.md' }
  assert.ok(isolationDenial('read', { file_path: '/w/.os-optics/team/journal.jsonl' }, r)?.includes('not a sandbox'))
  assert.equal(isolationDenial('read', { file_path: '/w/.os-optics/team/reviews/R1/brief-initial.md' }, r), undefined)
  assert.equal(isolationDenial('read', { file_path: '/w/lens.json' }, r), undefined)
  assert.ok(isolationDenial('grep', { pattern: 'x', path: '.os-optics/team' }, r))
  assert.ok(isolationDenial('bash', { command: 'cat .os-optics/team/ledger.md' }, r))
  assert.ok(isolationDenial('bash', { command: 'os-optics-kit team status' }, r))
  const hint = isolationDenial('bash', { command: 'os-optics-kit team review history R1' }, r)
  assert.ok(hint?.includes('os-optics-kit team review submit R1 --stage initial FILE'))
  assert.equal(isolationDenial('bash', { command: 'os-optics-kit team review submit R1 --stage initial j.md' }, r), undefined)
  assert.equal(isolationDenial('bash', { command: 'cat .os-optics/team/reviews/R1/brief-initial.md' }, r), undefined)
  assert.ok(isolationDenial('bash', { command: 'os-optics-kit node log' }, r))
  // The Kit's mission brief leaves one `node` lookup for the first stage, a node's Project alone; it exempts no other command.
  for (const read of ['lineage', 'status --solution s1', 'diff a b --metrics-only', 'solution list', 'show s1', 'show s1 --project && os-optics-kit node lineage',
    'verify', 'checkout s1 --out p.json', 'reproduce s1', 'ref list s1']) {
    assert.ok(isolationDenial('bash', { command: `os-optics-kit node ${read}` }, r), read)
    assert.equal(isolationDenial('bash', { command: `os-optics-kit node ${read}` }, { ...r, kind: 'optical' }), undefined, read)
  }
  for (const own of ['show s1 --project > lens.json', 'show s1 2>&1 --project', 'show s1 \\\n  --project', 'show s1 &> f --project',
    'show s1 --workspace "a;b" --project', 'verify --help']) {
    assert.equal(isolationDenial('bash', { command: `os-optics-kit node ${own}` }, r), undefined, own)
  }
  for (const command of ['os-optics-kit.exe team status', 'python -m os_optics_kit node log', 'type .os-optics\\team\\ledger.md', "@'\nit's\n'@ | Set-Content a.md\nos-optics-kit team status"]) assert.ok(isolationDenial('pwsh', { command }, r), command)
  assert.equal(isolationDenial('pwsh', { command: 'type .os-optics\\team\\reviews\\R1\\brief-initial.md' }, r), undefined)
  assert.equal(isolationDenial('bash', { command: 'os-optics-kit node log' }, { ...r, kind: 'optical' }), undefined)
})

test('a failed helper notice keeps the mandate open and names both ways on', () => {
  const text = childFailedText('cmd', task, 'error')
  for (const words of ['cmd', 'task relay', 'error', 'mandate stays open', 'send_message', 'task instance relay cmd --end']) {
    assert.ok(text.includes(words), words)
  }
  const reviewer = childFailedText('staff', review, 'error')
  assert.match(reviewer, /review R1.*mandate stays open.*send_message.*fresh helper.*first judgement.*open a new review/)
  assert.doesNotMatch(reviewer, /record/)
})

test('the new notice kinds are not human input for the unattended audit', () => {
  assert.deepEqual([...PLUGIN_NOTICE_KINDS].sort(), [...NOTICE_KINDS].sort())
  const trace = [
    { type: 'session', id: 'S' },
    { type: 'agent/inbox/spliced', data: { inserted: [{ source: { kind: 'user' } }] } },
    { type: 'user/message', data: { source: { kind: 'user' } } },
    { type: 'turn/start', data: { turn: 1 } },
    ...NOTICE_KINDS.map(kind => ({ type: 'user/message', data: { role: 'user', source: { kind, form: 'notice', summary: 's' } } })),
    { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
  ]
  const violations = unattendedViolations({
    sessionId: 'S', trace, children: [], state: { status: 'idle' }, wait: { reason: 'idle' }, projections: {},
    observedInteractions: [], inputsAfterSubmit: [], pages: 1,
  })
  assert.deepEqual(violations.filter(v => /human|user message/i.test(v)), [])
})

// ---- the runtime binding, with fake services

interface Fake {
  ctx: ObserverContext
  listeners: Map<string, (...args: any[]) => any>
  agents: Map<string, any>
  workspace: string
  /** The root Session's own events, as the fake session query answers them (a test may append to them). */
  events: unknown[]
}

function fakeRuntime(mode: 'autonomous' | 'user-directed' = 'autonomous', priorEvents: unknown[] = [],
                     extra: { services?: Record<string, unknown>; options?: Partial<ObserverOptions>; workspace?: string } = {}):
Fake & { observer: ReturnType<typeof installTeamObserver> } {
  const workspace = extra.workspace ?? mkdtempSync(join(tmpdir(), 'oso-team-'))
  const listeners = new Map<string, (...args: any[]) => any>()
  const agents = new Map<string, any>()
  const lead = { id: 'S-lead', status: 'running', session: { header: { id: 'S-lead', agentPreset: 'os-optics-lead' } }, ctx: {} }
  agents.set('S-lead', lead)
  const services: Record<string, unknown> = {
    agents: { get: (id: string) => agents.get(id) },
    sessions: { get: (id: string) => agents.get(id)?.session },
    agentPresets: { composedPreset: () => undefined },
    workingDirectory: { get: () => workspace },
    subagents: { listDescendants: async () => [], resolveName: async () => 'S-x', namesOf: () => ({ self: 'x' }) },
    sessionQuery: {
      observeSession: async (id: string) => ({
        events: id === 'S-lead' ? priorEvents : agents.get(id)?.log ?? [], inheritedEventCount: 0, [Symbol.dispose]() {},
      }),
    },
    ...extra.services,
  }
  const ctx: ObserverContext = {
    get: (name: string) => services[name],
    on: ((event: string, listener: (...args: any[]) => any) => { listeners.set(event, listener) }) as ObserverContext['on'],
  }
  // No Kit on PATH unless a test gives one: the corrective review then names that limit.
  const observer = installTeamObserver(ctx, { modeInForce: async () => mode, env: { PATH: '' }, ...extra.options })
  return { ctx, listeners, agents, workspace, observer, events: priorEvents }
}

async function call(f: Fake, agentId: string, command: string, output = '{"status":"COMPLETED"}') {
  const exec = { name: 'bash', arguments: { command }, agent: f.agents.get(agentId) }
  const result = { isError: false, value: { exitCode: 0, stdout: { text: output } }, content: [] }
  await f.listeners.get('tools/post-execute')!(exec, result, async () => ({ kind: 'accept' }))
}

/** One step as the runtime makes it: the pre-step decision, then the recorded step start and its messages. */
async function step(f: Fake, agentId: string): Promise<{ source: { kind: string } }[]> {
  const agent = f.agents.get(agentId)
  const decision = await f.listeners.get('agent/pre-step')!({ agent }, async () => ({ kind: 'enter', messages: [] }))
  const record = f.listeners.get('session/event')!
  record(agent.session, { type: 'step/start', data: {} })
  for (const data of decision.messages) record(agent.session, { type: 'user/message', data })
  return decision.messages
}

test('runtime: an optimisation without a feasible design brings the checkpoint; a refused one does not', async () => {
  const f = fakeRuntime()
  const optimize = async (exitCode: number, text: string) => {
    const exec = { name: 'bash', arguments: { command: 'os-optics-kit optimize spec.json --out o' }, agent: f.agents.get('S-lead') }
    await f.listeners.get('tools/post-execute')!(exec, { isError: false, value: { exitCode, stdout: { text } }, content: [] }, async () => ({ kind: 'accept' }))
    return (await step(f, 'S-lead') as unknown as { source: { summary: string } }[]).map(m => m.source.summary)
  }
  assert.deepEqual(await optimize(4, ''), [])
  assert.deepEqual(await optimize(1, '{"status":"NO_FEASIBLE","best":null}\n'), ['Team checkpoint: an optimize run left a requirement unmet'])
})

test('runtime: one checkpoint at the first substantive signal, delivered at the lead\'s next step, never again', async () => {
  const f = fakeRuntime()
  await call(f, 'S-lead', 'os-optics-kit node commit --branch a')
  assert.deepEqual(await step(f, 'S-lead'), [])
  await call(f, 'S-lead', 'os-optics-kit node commit --branch b')
  const first = await step(f, 'S-lead')
  assert.deepEqual(first.map(m => m.source.kind), [CHECKPOINT_KIND])
  assert.equal(f.observer.reviewExpected('S-lead'), true)
  // The checkpoint is never repeated (the ignored checkpoint leads to the one corrective notice, tested below, once the
  // lead had its grace steps).
  for (const command of ['os-optics-kit tolerance r', 'os-optics-kit optimize s', 'os-optics-kit node commit --branch c']) {
    await call(f, 'S-lead', command)
    assert.deepEqual(await step(f, 'S-lead'), [])
  }
  await step(f, 'S-lead')
  await call(f, 'S-lead', 'os-optics-kit sensitivity r')
  assert.deepEqual((await step(f, 'S-lead')).map(m => m.source.kind), [CORRECTIVE_KIND])
  await call(f, 'S-lead', 'os-optics-kit dfx check p')
  assert.deepEqual(await step(f, 'S-lead'), [])
})

test('runtime: User-Directed mode, another preset, and helpers get no checkpoint', async () => {
  const directed = fakeRuntime('user-directed')
  await call(directed, 'S-lead', 'os-optics-kit tolerance r')
  assert.deepEqual(await step(directed, 'S-lead'), [])
  const helperRun = fakeRuntime()
  helperRun.agents.set('S-c', { id: 'S-c', session: { header: { id: 'S-c', origin: 'subagent', parentSession: 'S-lead', agentPreset: 'os-optics-lead' } }, ctx: {} })
  await call(helperRun, 'S-c', 'os-optics-kit tolerance r')
  assert.deepEqual(await step(helperRun, 'S-c'), [])
  assert.deepEqual(await step(helperRun, 'S-lead'), [])
  // ...but the conversation did substantive work, so the delivery record expects a review.
  assert.equal(helperRun.observer.reviewExpected('S-lead'), true)
  const standard = fakeRuntime()
  standard.agents.get('S-lead').session.header.agentPreset = 'standard'
  await call(standard, 'S-lead', 'os-optics-kit tolerance r')
  assert.deepEqual(await step(standard, 'S-lead'), [])
})

test('runtime: a checkpoint already in the root Session (before a restart) is not repeated', async () => {
  const prior = [{ type: 'user/message', data: { source: { kind: CHECKPOINT_KIND, form: 'notice', summary: 's' }, content: [] } }]
  const f = fakeRuntime('autonomous', prior)
  await call(f, 'S-lead', 'os-optics-kit tolerance r')
  assert.ok((await step(f, 'S-lead')).every(m => m.source.kind !== CHECKPOINT_KIND))
  assert.equal(f.observer.reviewExpected('S-lead'), true)
})

test('runtime: one review check per outcome content, at most two per conversation', async () => {
  const f = fakeRuntime()
  mkdirSync(join(f.workspace, 'deliverable'))
  const write = async (status: string, note: string) => {
    writeFileSync(join(f.workspace, 'deliverable/outcome.json'), JSON.stringify({ schema_version: 2, note, review: { status, unreviewed_scope: ['no optical review'] } }))
    await call(f, 'S-lead', 'python scripts/outcome.py write', '{"status":"WRITTEN"}')
    return (await step(f, 'S-lead')).map(m => m.source.kind)
  }
  assert.deepEqual(await write('NOT_REQUIRED', 'a'), [])
  assert.deepEqual(await write('UNREVIEWED', 'b'), [REVIEW_CHECK_KIND])
  assert.deepEqual(await write('UNREVIEWED', 'b'), [])
  assert.deepEqual(await write('PARTIAL', 'c'), [REVIEW_CHECK_KIND])
  assert.deepEqual(await write('UNREVIEWED', 'd'), [])
})

test('runtime: a bound conversation\'s outcome is read in its working copy\'s folder, never the workspace\'s deliverable', async () => {
  const ws = mkdtempSync(join(tmpdir(), 'oso-bound-dir-'))
  const folder = join(ws, 'designs/lens-0123ab/variants/wide')
  const f = fakeRuntime('autonomous', [], { options: { bindings: { bindingFor: () => ({ workspace: ws, design: 'd-0123456789ab', variant: 'wide', origin: 'agent', bound_at: 'x', dir: folder }) } } })
  // Another design's (or a legacy) outcome in the workspace's own deliverable/: not this conversation's.
  mkdirSync(join(ws, 'deliverable'))
  writeFileSync(join(ws, 'deliverable/outcome.json'), JSON.stringify({ schema_version: 2, review: { status: 'UNREVIEWED', unreviewed_scope: ['x'] } }))
  await call(f, 'S-lead', 'python scripts/outcome.py write', '{"status":"WRITTEN"}')
  assert.deepEqual(await step(f, 'S-lead'), [])
  mkdirSync(join(folder, 'deliverable'), { recursive: true })
  writeFileSync(join(folder, 'deliverable/outcome.json'), JSON.stringify({ schema_version: 2, review: { status: 'PARTIAL', unreviewed_scope: ['no mission review'] } }))
  await call(f, 'S-lead', 'python scripts/outcome.py write', '{"status":"WRITTEN"}')
  const said = await step(f, 'S-lead')
  assert.deepEqual(said.map(m => m.source.kind), [REVIEW_CHECK_KIND])
  assert.match(String((said[0]!.source as { summary?: unknown }).summary), /PARTIAL/)
})

test('runtime: a binding written before working folders (no dir) keeps its design\'s workspace outcome', async () => {
  const other = mkdtempSync(join(tmpdir(), 'oso-bound-ws-'))
  const f = fakeRuntime('autonomous', [], { options: { bindings: { bindingFor: () => ({ workspace: other, design: 'd-0123456789ab', origin: 'agent', bound_at: 'x' }) } } })
  mkdirSync(join(other, 'deliverable'))
  writeFileSync(join(other, 'deliverable/outcome.json'), JSON.stringify({ schema_version: 2, review: { status: 'UNREVIEWED', unreviewed_scope: ['no optical review'] } }))
  await call(f, 'S-lead', 'python scripts/outcome.py write', '{"status":"WRITTEN"}')
  assert.deepEqual((await step(f, 'S-lead')).map(m => m.source.kind), [REVIEW_CHECK_KIND])
})

test('runtime: a failed bound helper gets its starter one notice; an unbound or finished one none', async () => {
  const f = fakeRuntime('autonomous', [], { services: { subagents: { namesOf: () => ({ self: 'commander' }) } } })
  // A helper is a live agent at its start and no longer at its end.
  f.agents.set('S-c', { id: 'S-c' })
  f.listeners.get('subagent/start')!({ id: 'S-c' })
  f.agents.delete('S-c')
  const end = f.listeners.get('subagent/end')!
  const bindings = (f.observer as unknown as { bindings: Map<string, Promise<unknown>> }).bindings
  bindings.set('S-c', Promise.resolve(task))
  end({ id: 'S-c', parentSessionId: 'S-lead', stopReason: 'completed' })
  end({ id: 'S-u', parentSessionId: 'S-lead', stopReason: 'error' })
  end({ id: 'S-c', parentSessionId: 'S-lead', stopReason: 'error' })
  end({ id: 'S-c', parentSessionId: 'S-lead', stopReason: 'aborted' })
  await new Promise(resolve => setTimeout(resolve, 20))
  const notices = await step(f, 'S-lead')
  assert.deepEqual(notices.map(m => m.source.kind), [CHILD_FAILED_KIND])
  assert.match(JSON.stringify(notices), /helper commander \(task/)
  assert.doesNotMatch(JSON.stringify(notices), /S-c/)
})

test('storedShellCalls pairs stored shell calls with their appended results and reads a failed exit', () => {
  const call = (callId: string, command: unknown) => ({ type: 'tool/call', data: { name: 'bash', callId, arguments: { command } } })
  const result = (id: string, text: string, extra: Record<string, unknown> = {}) =>
    ({ type: 'tool/result', surfaceOp: 'append', data: { message: { toolCallId: id, isError: false, content: [{ type: 'text', text }], ...extra } } })
  const calls = storedShellCalls([
    call('c1', 'os-optics-kit node commit --branch a -m one'), result('c1', '{"status":"COMPLETED"}'),
    { type: 'tool/call', data: { name: 'bash', callId: 'c2', arguments: JSON.stringify({ command: 'os-optics-kit optimize spec.json' }) } },
    { ...result('c2', 'partial'), surfaceOp: 'replace' }, result('c2', '{"targets":[{"assessment":"UNMET"}]}'),
    call('c3', 'false'), result('c3', '[exit code: 1]'),
    call('c4', 'true'), result('c4', 'ok', { isError: true }),
    call('c5', 'echo ok'), result('c5', 'ok [exit code: 0]'),
    { type: 'tool/call', data: { name: 'read', callId: 'c6', arguments: { path: 'x' } } }, result('c6', 'text'),
  ])
  assert.deepEqual(calls.map(c => [c.command, c.ok]), [
    ['os-optics-kit node commit --branch a -m one', true],
    ['os-optics-kit optimize spec.json', true],
    ['false', false],
    ['true', false],
    ['echo ok', true],
  ])
  assert.match(calls[1]!.output, /UNMET/)
})

// ---- the corrective review: the host starts one independent review when the checkpoint is ignored

const unmet: Signal = { kind: 'unmet-after-optimisation', detail: 'an optimize run left a requirement unmet' }

test('corrective decision: only an ignored, delivered checkpoint of an Autonomous root lead with no help, once', () => {
  const base: CorrectiveFacts = {
    mode: 'autonomous', preset: 'os-optics-lead', isRoot: true, signal: unmet, checkpoint: 'delivered',
    attempted: false, decided: false, helpers: 0, kitHelp: 0, steps: CORRECTIVE_GRACE_STEPS, targetsUnmet: false,
  }
  assert.deepEqual(correctiveDecision(base), { act: true })
  // The lead's grace after its checkpoint step; the outcome about to be written never waits.
  assert.deepEqual(correctiveDecision({ ...base, steps: CORRECTIVE_GRACE_STEPS - 1 }), { act: false, why: 'grace' })
  assert.deepEqual(correctiveDecision({ ...base, steps: 0, signal: { kind: 'terminal', detail: 'the outcome is about to be written' } }), { act: true })
  // Nor does it wait for a design that still misses its own targets; any other signal does.
  assert.deepEqual(correctiveDecision({ ...base, targetsUnmet: true, signal: { kind: 'terminal', detail: 'the outcome is about to be written' } }), { act: true })
  // The outcome about to be written counts as a costly signal too.
  assert.deepEqual(correctiveDecision({ ...base, signal: { kind: 'terminal', detail: 'the outcome is about to be written' } }), { act: true })
  const cases: [Partial<CorrectiveFacts>, string][] = [
    [{ mode: 'user-directed' }, 'mode'],
    [{ preset: 'standard' }, 'preset'],
    [{ preset: undefined }, 'preset'],
    [{ isRoot: false }, 'not-root'],
    [{ signal: undefined }, 'no-signal'],
    [{ checkpoint: 'none' }, 'no-checkpoint'],
    [{ checkpoint: 'queued' }, 'not-delivered'],
    [{ attempted: true }, 'attempted'],
    [{ decided: true }, 'decided'],
    [{ helpers: 1 }, 'help-exists'],
    [{ kitHelp: 1 }, 'help-exists'],
    [{ steps: 0 }, 'grace'],
    [{ targetsUnmet: true }, 'targets-unmet'],
  ]
  for (const [change, why] of cases) assert.deepEqual(correctiveDecision({ ...base, ...change }), { act: false, why }, why)
})

test('corrective notices: what was started and why, or the concrete reason nothing was', () => {
  const text = correctiveText(unmet, { name: 'optical-reviewer', review: 'R1' })
  assert.match(text, /team checkpoint got no decision/)
  assert.match(text, /an optimize run left a requirement unmet/)
  assert.match(text, /Kit review R1, reviewer `optical-reviewer`/)
  assert.match(text, new RegExp(STAFF_PRESET))
  assert.match(text, /You keep strategic control/)
  assert.match(text, /starts no other helper/)
  const limits: [CorrectiveLimit, RegExp][] = [
    [{ code: 'KIT_NOT_FOUND', path: '/usr/bin:/bin' }, /`os-optics-kit` is not on the host's PATH \(\/usr\/bin:\/bin\)/],
    [{ code: 'KIT_FAILED', command: 'os-optics-kit team review start optical', exit: 4, kitCode: 'TEAM_LOCKED', message: 'busy' },
      /`os-optics-kit team review start optical` failed \(exit 4, TEAM_LOCKED: busy\)/],
    [{ code: 'KIT_FAILED', command: 'os-optics-kit team init --text "..."', exit: 'ETIMEDOUT' }, /failed \(exit ETIMEDOUT\)/],
    [{ code: 'NO_USER_BRIEF' }, /no first user message .* does not invent one/],
    [{ code: 'NO_WORKSPACE' }, /workspace folder is unknown/],
    [{ code: 'STAFF_PRESET_UNAVAILABLE', detail: 'Unknown agent preset: os-optics-staff' }, /os-optics-staff preset is not available \(Unknown agent preset/],
    [{ code: 'NO_FRESH_PROVIDER', detail: 'provider "spawn" is not registered' }, /no fresh-context subagent provider/],
    [{ code: 'CAPACITY_FULL', running: 8, limit: 8 }, /all 8 helper slots .* in use \(8 running\)/],
    [{ code: 'DEPTH_LIMIT', maxDepth: 0 }, /delegation depth setting \(0\) allows no helper/],
    [{ code: 'START_FAILED', errorCode: 'DRAINING', message: 'subagents are draining' }, /did not start the reviewer \(DRAINING: subagents are draining\)/],
  ]
  for (const [limit, reason] of limits) {
    assert.match(limitReason(limit), reason, limit.code)
    const notice = limitText(unmet, limit)
    assert.match(notice, reason, limit.code)
    assert.match(notice, /Nothing was started, and OS Optics will not try again/)
    assert.match(notice, /never call the work reviewed/)
  }
})

test('the Kit answer is the last JSON object line; a refusal is read the same way', () => {
  assert.deepEqual(kitAnswer('warning: x\n{"status":"COMPLETED","id":"R1"}\n'), { status: 'COMPLETED', id: 'R1' })
  assert.deepEqual(kitAnswer('{"error": {"code": "X", "message": "m"}}\n'), { error: { code: 'X', message: 'm' } })
  assert.equal(kitAnswer('Traceback ...\nValueError'), undefined)
  assert.equal(kitAnswer('[1,2]'), undefined)
})

test('the Kit is found on PATH only as an executable file', { skip: process.platform === 'win32' && 'Windows files have no execute bit' }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'oso-path-'))
  writeFileSync(join(dir, 'os-optics-kit'), '#!/bin/sh\n', { mode: 0o644 })
  assert.equal(await findOnPath('os-optics-kit', dir, 'linux'), undefined, 'not executable')
  const bin = mkdtempSync(join(tmpdir(), 'oso-path-'))
  writeFileSync(join(bin, 'os-optics-kit'), '#!/bin/sh\n', { mode: 0o755 })
  assert.equal(await findOnPath('os-optics-kit', `${dir}:${bin}`, 'linux'), join(bin, 'os-optics-kit'))
  assert.equal(await findOnPath('os-optics-kit', '', 'linux'), undefined)
})

/** A fake Kit and subagent service for the corrective runtime path. */
function correctiveRuntime(opts: {
  mode?: 'autonomous' | 'user-directed'; prior?: unknown[]; kit?: (args: readonly string[]) => KitRun
  descendants?: unknown[]; capacity?: { running: number; limit: number }; start?: (spec: any) => Promise<any>
  presets?: (id: string) => Promise<{ broken?: unknown }>; firstMessage?: string | null; options?: Partial<ObserverOptions>
} = {}) {
  const kitCalls: { args: readonly string[]; cwd: string; env: NodeJS.ProcessEnv }[] = []
  const starts: any[] = []
  const first = opts.firstMessage === undefined ? 'Design a 4f relay for 532 nm.' : opts.firstMessage
  const userMessage = first === null ? [] : [{ type: 'user/message', data: { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: first }] } }]
  const kitDir = mkdtempSync(join(tmpdir(), 'oso-kitbin-'))
  writeFileSync(join(kitDir, 'os-optics-kit'), '#!/bin/sh\n', { mode: 0o755 })
  const f = fakeRuntime(opts.mode ?? 'autonomous', [...userMessage, ...(opts.prior ?? [])], {
    services: {
      agentPresets: { composedPreset: () => undefined, resolve: opts.presets ?? (async (id: string) => ({ id })) },
      subagents: {
        listDescendants: async () => opts.descendants ?? [], resolveName: async () => 'S-x', namesOf: () => ({ self: 'x' }),
        getProvider: (name: string) => (name === 'spawn' ? { name, inheritsParentContext: false, capabilities: { agentPreset: true } } : undefined),
        capacityOf: () => opts.capacity ?? { running: 0, limit: 8 },
        resolveMaxDepth: () => 3,
        startActivation: async (spec: any) => { starts.push(spec); return opts.start ? opts.start(spec) : { name: spec.name, childId: 'S-review' } },
      },
    },
    options: {
      env: { PATH: kitDir, DSH_SESSION_ID: 'S-stale', DSH_OSO_PRESET: 'stale', HOME: '/home/x' },
      runKit: async (_bin, args, options) => {
        kitCalls.push({ args, cwd: options.cwd, env: options.env })
        return opts.kit?.(args) ?? (args[1] === 'review'
          ? { exit: 0, stdout: '{"status":"COMPLETED","id":"R1","prompt":"Read .os-optics/team/reviews/R1/brief-initial.md and follow it. Work in /w."}\n', stderr: '' }
          : { exit: 0, stdout: '{"status":"COMPLETED","id":"L1"}\n', stderr: '' })
      },
      ...opts.options,
    },
  })
  return { ...f, kitCalls, starts }
}

/** The lead's steps after its checkpoint step until `CORRECTIVE_GRACE_STEPS` of them completed (the step it is in now). */
async function graceSteps(f: Fake): Promise<void> {
  for (let i = 0; i <= CORRECTIVE_GRACE_STEPS; i++) assert.deepEqual(await step(f, 'S-lead'), [], 'nothing during the grace')
}

/** Branch a, branch b (checkpoint), the lead's next step (delivered), its grace steps, then one more costly signal. */
async function ignoreCheckpoint(f: Fake): Promise<string[]> {
  await call(f, 'S-lead', 'os-optics-kit node commit --branch a')
  await call(f, 'S-lead', 'os-optics-kit node commit --branch b')
  assert.deepEqual((await step(f, 'S-lead')).map(m => m.source.kind), [CHECKPOINT_KIND])
  await graceSteps(f)
  await call(f, 'S-lead', 'os-optics-kit sensitivity r')
  return (await step(f, 'S-lead')).map(m => m.source.kind)
}

test('runtime: an ignored checkpoint starts one fresh staff reviewer through the Kit and the subagent service, once', async () => {
  const f = correctiveRuntime()
  assert.deepEqual(await ignoreCheckpoint(f), [CORRECTIVE_KIND])
  // The Kit ran as the lead would: init with the user's first message verbatim, then an optical review.
  assert.deepEqual(f.kitCalls.map(c => c.args), [
    ['team', 'init', '--text', 'Design a 4f relay for 532 nm.', '--source', FIRST_MESSAGE_SOURCE],
    ['team', 'review', 'start', 'optical'],
  ])
  for (const c of f.kitCalls) {
    assert.equal(c.cwd, f.workspace)
    assert.equal(c.env.DSH_SESSION_ID, 'S-lead')
    assert.equal(c.env.DSH_OSO_ROOT_SESSION_ID, 'S-lead')
    assert.equal(c.env.DSH_OSO_PRESET, 'os-optics-lead')
    assert.equal(c.env.DSH_OSO_CONTEXT, 'root')
    assert.equal(c.env.HOME, '/home/x')
  }
  // One child: fresh provider, staff preset, the Kit's prompt verbatim, the live lead as parent, result to the lead.
  assert.equal(f.starts.length, 1)
  const spec = f.starts[0]
  assert.equal(spec.provider, 'spawn')
  assert.equal(spec.agentPreset, STAFF_PRESET)
  assert.equal(spec.label, CORRECTIVE_LABEL)
  assert.equal(spec.parent, f.agents.get('S-lead'))
  assert.equal(spec.delivery, 'parent')
  assert.equal(spec.maxDepth, 3)
  assert.deepEqual(spec.prompt, [{ type: 'text', text: 'Read .os-optics/team/reviews/R1/brief-initial.md and follow it. Work in /w.' }])
  // The child is bound to the review, so a second dispatch of the same brief is refused.
  const bindings = (f.observer as unknown as { bindings: Map<string, Promise<any>> }).bindings
  assert.equal((await bindings.get('S-review'))?.key, 'review:R1')
  // Further signals, and the outcome about to be written: nothing more.
  await call(f, 'S-lead', 'os-optics-kit tolerance r')
  await f.listeners.get('tools/pre-execute')!({ name: 'bash', arguments: { command: 'python scripts/outcome.py write' }, agent: f.agents.get('S-lead') }, async () => ({ kind: 'allow' }))
  assert.deepEqual(await step(f, 'S-lead'), [])
  assert.equal(f.starts.length, 1)
  assert.equal(f.kitCalls.length, 2)
})

test('runtime: the outcome about to be written is the last moment for the corrective review', async () => {
  const f = correctiveRuntime()
  await call(f, 'S-lead', 'os-optics-kit node commit --branch a')
  await call(f, 'S-lead', 'os-optics-kit node commit --branch b')
  await step(f, 'S-lead')
  const decision = await f.listeners.get('tools/pre-execute')!({ name: 'bash', arguments: { command: 'python scripts/outcome.py write' }, agent: f.agents.get('S-lead') }, async () => ({ kind: 'allow' }))
  assert.equal(decision.kind, 'allow', 'the write itself is never blocked')
  assert.equal(f.starts.length, 1)
  assert.deepEqual((await step(f, 'S-lead')).map(m => m.source.kind), [CORRECTIVE_KIND])
})

test('runtime: no correction when the checkpoint is not ignored, in User-Directed mode, or before it was delivered', async () => {
  // The lead records its decision after the checkpoint.
  const decided = correctiveRuntime()
  await call(decided, 'S-lead', 'os-optics-kit node commit --branch a')
  await call(decided, 'S-lead', 'os-optics-kit node commit --branch b')
  await step(decided, 'S-lead')
  await call(decided, 'S-lead', 'os-optics-kit team ledger add strategy "continue alone"')
  await call(decided, 'S-lead', 'os-optics-kit tolerance r')
  assert.deepEqual(await step(decided, 'S-lead'), [])
  // A helper already exists, or the team record has a review or task this conversation opened.
  const helped = correctiveRuntime({ descendants: [{ kind: 'child', id: 'S-c', path: 'commander' }] })
  assert.deepEqual(await ignoreCheckpoint(helped), [])
  const recorded = correctiveRuntime()
  mkdirSync(join(recorded.workspace, '.os-optics/team'), { recursive: true })
  writeFileSync(join(recorded.workspace, '.os-optics/team/journal.jsonl'),
    `${JSON.stringify({ schema: 'os-optics-kit.team.event', schema_version: 1, type: 'task', action: 'open', name: 'relay', actor: { session: 'S-lead', root: 'S-lead' } })}\n`)
  assert.deepEqual(await ignoreCheckpoint(recorded), [])
  // Another conversation's task in a shared workspace is not this conversation's help: it is corrected.
  const shared = correctiveRuntime()
  mkdirSync(join(shared.workspace, '.os-optics/team'), { recursive: true })
  writeFileSync(join(shared.workspace, '.os-optics/team/journal.jsonl'),
    `${JSON.stringify({ schema: 'os-optics-kit.team.event', schema_version: 1, type: 'task', action: 'open', name: 'relay', actor: { session: 'S-other', root: 'S-other' } })}\n`)
  assert.deepEqual(await ignoreCheckpoint(shared), [CORRECTIVE_KIND])
  assert.equal(shared.starts.length, 1)
  // User-Directed mode: no checkpoint, no correction.
  const directed = correctiveRuntime({ mode: 'user-directed' })
  for (const command of ['os-optics-kit node commit --branch a', 'os-optics-kit node commit --branch b', 'os-optics-kit tolerance r']) {
    await call(directed, 'S-lead', command)
    assert.deepEqual(await step(directed, 'S-lead'), [])
  }
  // A signal right after the checkpoint was queued, before the lead saw it: nothing yet.
  const early = correctiveRuntime()
  await call(early, 'S-lead', 'os-optics-kit node commit --branch a')
  await call(early, 'S-lead', 'os-optics-kit node commit --branch b')
  await call(early, 'S-lead', 'os-optics-kit tolerance r')
  assert.deepEqual((await step(early, 'S-lead')).map(m => m.source.kind), [CHECKPOINT_KIND])
  for (const f of [decided, helped, recorded, directed, early]) assert.equal(f.starts.length + f.kitCalls.length, 0)
})

test('runtime: when the review cannot be started the lead gets the concrete reason once, and nothing is retried', async () => {
  const refused = correctiveRuntime({
    kit: args => (args[1] === 'review'
      ? { exit: 4, stdout: '', stderr: '{"error": {"code": "TEAM_LOCKED", "message": "another writer holds the team lock"}}\n' }
      : { exit: 0, stdout: '{"status":"COMPLETED"}\n', stderr: '' }),
  })
  assert.deepEqual(await ignoreCheckpoint(refused), [CORRECTIVE_KIND])
  await call(refused, 'S-lead', 'os-optics-kit tolerance r')
  assert.deepEqual(await step(refused, 'S-lead'), [])
  assert.equal(refused.kitCalls.length, 2)
  assert.equal(refused.starts.length, 0)

  const cases: [Parameters<typeof correctiveRuntime>[0], RegExp][] = [
    [{ firstMessage: null }, /no first user message/],
    [{ capacity: { running: 8, limit: 8 } }, /all 8 helper slots/],
    [{ presets: async () => { throw new Error('Unknown agent preset: os-optics-staff') } }, /os-optics-staff preset is not available/],
    [{ presets: async () => ({ broken: { message: 'plugin failed' } }) }, /os-optics-staff preset is not available \(broken/],
    [{ start: async () => { throw Object.assign(new Error('subagents are draining'), { code: 'DRAINING' }) } }, /DRAINING: subagents are draining/],
  ]
  for (const [opts, reason] of cases) {
    const f = correctiveRuntime(opts)
    await call(f, 'S-lead', 'os-optics-kit node commit --branch a')
    await call(f, 'S-lead', 'os-optics-kit node commit --branch b')
    await step(f, 'S-lead')
    await graceSteps(f)
    await call(f, 'S-lead', 'os-optics-kit optimize s')
    const notices = await step(f, 'S-lead') as unknown as { source: { kind: string }; content: { text: string }[] }[]
    assert.deepEqual(notices.map(m => m.source.kind), [CORRECTIVE_KIND], String(reason))
    assert.match(notices[0]!.content[0]!.text, reason)
    await call(f, 'S-lead', 'os-optics-kit tolerance r')
    assert.deepEqual(await step(f, 'S-lead'), [], `${reason}: not retried`)
    assert.ok(f.starts.length <= 1)
  }
  // No Kit on the host's PATH.
  const missing = fakeRuntime('autonomous', [{ type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'x' }] } }], {
    services: { agentPresets: { composedPreset: () => undefined, resolve: async () => ({}) },
                subagents: { listDescendants: async () => [], getProvider: () => ({ capabilities: { agentPreset: true } }), startActivation: async () => ({}) } },
    options: { env: { PATH: '/nonexistent-oso' } },
  })
  await call(missing, 'S-lead', 'os-optics-kit node commit --branch a')
  await call(missing, 'S-lead', 'os-optics-kit node commit --branch b')
  await step(missing, 'S-lead')
  await graceSteps(missing)
  await call(missing, 'S-lead', 'os-optics-kit optimize s')
  const notice = await step(missing, 'S-lead') as unknown as { source: { kind: string }; content: { text: string }[] }[]
  assert.deepEqual(notice.map(m => m.source.kind), [CORRECTIVE_KIND])
  assert.match(notice[0]!.content[0]!.text, /`os-optics-kit` is not on the host's PATH \(\/nonexistent-oso\)/)
})

test('runtime: a corrective notice already in the root Session (before a restart) is never repeated', async () => {
  const prior = [
    { type: 'user/message', data: { source: { kind: CHECKPOINT_KIND, form: 'notice', summary: 's' }, content: [] } },
    { type: 'user/message', data: { source: { kind: CORRECTIVE_KIND, form: 'notice', summary: 's' }, content: [] } },
  ]
  const f = correctiveRuntime({ prior })
  await call(f, 'S-lead', 'os-optics-kit tolerance r')
  await call(f, 'S-lead', 'os-optics-kit dfx check p')
  assert.deepEqual(await step(f, 'S-lead'), [])
  assert.equal(f.starts.length + f.kitCalls.length, 0)
  // A strategy the lead recorded after its checkpoint (before the restart) is still its decision.
  const strategy = [
    { type: 'user/message', data: { source: { kind: CHECKPOINT_KIND, form: 'notice', summary: 's' }, content: [] } },
    { type: 'tool/call', data: { name: 'bash', callId: 'c1', arguments: { command: 'os-optics-kit team ledger add strategy "alone"' } } },
    { type: 'tool/result', surfaceOp: 'append', data: { message: { toolCallId: 'c1', isError: false, content: [{ type: 'text', text: '{}' }] } } },
  ]
  const g = correctiveRuntime({ prior: strategy })
  await call(g, 'S-lead', 'os-optics-kit tolerance r')
  assert.deepEqual(await step(g, 'S-lead'), [])
  assert.equal(g.starts.length + g.kitCalls.length, 0)
})

// ---- the reviewer's identity (lane A contract: an attested fresh staff helper of the lead's conversation)

test('a reviewer the host starts through the fresh provider is fresh, rooted at the lead, with its own preset', () => {
  const lead: HeaderLike = { id: 'S-lead', agentPreset: 'os-optics-lead', isSeeded: false }
  // Started with the `spawn` provider (recorded from subagent/start), like the subagent tool's children.
  const reviewer: HeaderLike = { id: 'S-rev', origin: 'subagent', parentSession: 'S-lead', agentPreset: STAFF_PRESET, isSeeded: false }
  assert.equal(contextOf(reviewer, 'spawn'), 'fresh')
  assert.equal(contextOf(reviewer, undefined), 'fresh', 'no provider recorded: the unseeded Session decides')
  const vars = identityVariables({ header: reviewer, root: rootSessionId(reviewer, id => (id === 'S-lead' ? lead : undefined)), provider: 'spawn' })
  assert.deepEqual(vars, {
    DSH_OSO_ROOT_SESSION_ID: 'S-lead', DSH_OSO_PRESET: STAFF_PRESET, DSH_OSO_PARENT_SESSION_ID: 'S-lead', DSH_OSO_CONTEXT: 'fresh',
  })
})

test('a Kit command the host runs for the lead carries exactly the lead\'s identity, never an inherited one', () => {
  const env = hostCallEnv({ OS_OPTICS_LENS_GUIDANCE: 'off', PATH: '/bin', DSH_SESSION_ID: 'S-host', DSH_OSO_PRESET: 'stale', DSH_OSO_AGENT_NAME: 'stale', DSH_HOME: '/h' },
    { header: { id: 'S-lead', agentPreset: 'os-optics-lead' }, root: 'S-lead', preset: 'os-optics-lead', reviewExpected: true })
  assert.deepEqual(env, {
    PATH: '/bin', DSH_HOME: '/h', DSH_SESSION_ID: 'S-lead', DSH_OSO_ROOT_SESSION_ID: 'S-lead', DSH_OSO_PRESET: 'os-optics-lead',
    OS_OPTICS_LENS_GUIDANCE: 'off', DSH_OSO_CONTEXT: 'root', DSH_OSO_REVIEW_EXPECTED: '1',
  })
})

test('help counts only what this conversation opened; the requirement remembers who recorded it', () => {
  const event = (body: Record<string, unknown>, root?: string) => JSON.stringify({
    schema: 'os-optics-kit.team.event', schema_version: 1, ...body, ...(root === undefined ? {} : { actor: { session: `${root}-s`, root } }),
  })
  const facts = journalFacts([
    event({ type: 'ledger', id: 'L1', kind: 'requirement', text: 'x' }, 'conv-1'),
    event({ type: 'review', action: 'start', id: 'R1', kind: 'optical' }, 'conv-1'),
    event({ type: 'task', action: 'open', name: 't1' }, 'conv-1'),
    event({ type: 'review', action: 'start', id: 'R2', kind: 'optical' }),
    event({ type: 'ledger', id: 'L2', kind: 'requirement', text: 'later' }, 'conv-2'),
  ].join('\n'))
  assert.equal(ownKitHelp(facts, 'conv-1'), 2)
  assert.equal(ownKitHelp(facts, 'conv-2'), 0, "another conversation's review and task, or an unattested one, are not its help")
  assert.deepEqual(facts.requirement, { root: 'conv-1' })
  // Without an attested root the session id stands for the conversation.
  const bare = journalFacts(JSON.stringify({ schema: 'os-optics-kit.team.event', schema_version: 1, type: 'review', action: 'start', id: 'R1', kind: 'optical', actor: { session: 'conv-3' } }))
  assert.equal(ownKitHelp(bare, 'conv-3'), 1)
})

test("a review focused on this conversation's request quotes it verbatim within the Kit's 2000-character limit", () => {
  const short = conversationFocus('Design a 4x expander at 1064 nm.', 'conv-2')
  assert.ok(short.endsWith('\n\nDesign a 4x expander at 1064 nm.'))
  assert.match(short, /quoted verbatim by OS Optics/)
  const long = conversationFocus('y'.repeat(5000), 'conv-2')
  assert.equal(long.length, 2000)
  assert.match(long, /\[cut here; the full message is the first message of conversation conv-2\]$/)
})

// ---- launching the Kit: the packaged app's own Kit (os-optics-agent bundle layout), else PATH

/** The stand-ins are `/bin/sh` scripts and POSIX modes decide what runs: those tests need a POSIX host. */
const POSIX_HOST = { skip: process.platform === 'win32' ? 'the Kit stand-ins are POSIX shell scripts' : false }

/** A fresh folder whose path has spaces, parentheses and Unicode, as an extracted "OS Optics 光学 (1)" archive. */
function hardFolder(): string {
  const parent = mkdtempSync(join(tmpdir(), 'oso-launch-'))
  return join(parent, 'OS Optics 光学 (1)')
}

test('packaged Windows app: the bundle Python with the .cmd wrapper\'s flags, never the .cmd or a global Kit', async () => {
  const root = packagedRoot(hardFolder(), 'win32')
  const global = plantGlobalKit(join(dirname(root), 'global bin'), 'os-optics-kit.exe')
  const env = { OS_OPTICS_ROOT: root, PATH: `${join(root, 'bin')};${dirname(global)}`, PATHEXT: '.COM;.EXE;.BAT;.CMD' }
  const python = join(root, 'runtime', 'python', 'python.exe')
  const resolved = await resolveKitCommand({ env, platform: 'win32' })
  assert.ok(!('missing' in resolved), JSON.stringify(resolved))
  assert.equal(resolved.file, python)
  assert.deepEqual(resolved.args, ['-X', 'utf8', '-s', '-P', '-m', 'os_optics_kit'])
  assert.deepEqual(resolved.args, PACKAGED_KIT_PREFIX)
  assert.equal(resolved.via, 'packaged')
  assert.equal(resolved.root, root)
  // Windows reads variable names in any spelling.
  const spelled = await resolveKitCommand({ env: { Os_Optics_Root: root, Path: dirname(global) }, platform: 'win32' })
  assert.equal('missing' in spelled ? undefined : spelled.file, python)
  // The same environment as the wrapper gives it: no PYTHONHOME or PYTHONPATH in any spelling, data defaults when
  // missing, the launcher's own values kept.
  const given = { PYTHONHOME: 'C:\\other', PythonPath: 'C:\\other\\lib', MPLBACKEND: 'QtAgg', DSH_SESSION_ID: 'S-lead',
                  OS_OPTICS_DATA: join(root, 'user data') }
  const withData = await resolveKitCommand({ env: { ...env, ...given }, platform: 'win32' })
  assert.ok(!('missing' in withData))
  const kitEnv = kitProcessEnv(given, withData, 'win32')
  assert.deepEqual(kitEnv, {
    MPLBACKEND: 'QtAgg', DSH_SESSION_ID: 'S-lead', OS_OPTICS_DATA: join(root, 'user data'), PYTHONNOUSERSITE: '1',
    OPENSCI_CATALOG_DIR: join(root, 'user data', 'opensci', 'catalog'), OPENSCI_CATALOG_CHECK_INTERVAL: '0',
    MPLCONFIGDIR: join(root, 'user data', 'mpl'), OS_OPTICS_USER_SKILLS: join(root, 'user data', 'dsh', 'skills'),
    OS_OPTICS_USER_SETTINGS: join(root, 'user data', 'oso', 'settings.json'),
  })
  assert.equal(kitProcessEnv({}, resolved, 'win32').MPLCONFIGDIR, join(root, 'data', 'mpl'), 'the folder\'s data by default')
})

test('packaged app without its Kit: the missing packaged file is named, and no other Kit on PATH is used', POSIX_HOST, async () => {
  const root = packagedRoot(hardFolder(), 'win32', { python: false })
  const global = plantGlobalKit(join(dirname(root), 'global'), 'os-optics-kit.exe')
  const resolved = await resolveKitCommand({ env: { OS_OPTICS_ROOT: root, PATH: dirname(global) }, platform: 'win32' })
  const python = join(root, 'runtime', 'python', 'python.exe')
  assert.deepEqual(resolved, { missing: 'packaged', file: python, root })
  const reason = limitReason({ code: 'KIT_NOT_FOUND', packaged: python })
  assert.ok(reason.includes(python), reason)
  assert.match(reason, /packaged with this app is missing/)
  assert.match(reason, /does not fall back to another installation on PATH/)
  assert.doesNotMatch(reason, /is not on the host's PATH/)
  // POSIX: the bundle's wrapper must be there and executable.
  const posix = packagedRoot(hardFolder(), 'posix')
  const wrapper = join(posix, 'bin', 'os-optics-kit')
  const other = plantGlobalKit(join(dirname(posix), 'usr bin'), 'os-optics-kit')
  chmodSync(wrapper, 0o644)
  assert.deepEqual(await resolveKitCommand({ env: { OS_OPTICS_ROOT: posix, PATH: dirname(other) }, platform: 'linux' }),
    { missing: 'packaged', file: wrapper, root: posix })
  rmSync(wrapper)
  assert.deepEqual(await resolveKitCommand({ env: { OS_OPTICS_ROOT: posix, PATH: dirname(other) }, platform: 'linux' }),
    { missing: 'packaged', file: wrapper, root: posix })
})

test('packaged POSIX app: the bundle\'s own wrapper, unchanged environment, never a Kit on PATH', POSIX_HOST, async () => {
  const root = packagedRoot(hardFolder(), 'posix')
  const other = plantGlobalKit(join(dirname(root), 'usr bin'), 'os-optics-kit')
  const resolved = await resolveKitCommand({ env: { OS_OPTICS_ROOT: root, PATH: `${dirname(other)}:${join(root, 'bin')}` }, platform: 'linux' })
  assert.deepEqual(resolved, { file: join(root, 'bin', 'os-optics-kit'), args: [], via: 'packaged', root, unsetEnv: [], setEnv: {}, defaultEnv: {} })
  assert.ok(!('missing' in resolved))
  assert.deepEqual(kitProcessEnv({ PYTHONPATH: '/x', A: 'b' }, resolved, 'linux'), { PYTHONPATH: '/x', A: 'b' }, 'the wrapper clears it itself')
})

test('standalone Harness (no OS_OPTICS_ROOT): the Kit on PATH as before; on Windows only an .exe or .com, never .cmd/.bat', POSIX_HOST, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'oso-standalone-'))
  const posix = plantGlobalKit(join(dir, 'posix bin'), 'os-optics-kit')
  for (const env of [{ PATH: `/nonexistent:${dirname(posix)}` }, { PATH: dirname(posix), OS_OPTICS_ROOT: '' }]) {
    assert.deepEqual(await resolveKitCommand({ env, platform: 'linux' }),
      { file: posix, args: [], via: 'path', unsetEnv: [], setEnv: {}, defaultEnv: {} })
  }
  assert.deepEqual(await resolveKitCommand({ env: { PATH: '/nonexistent-oso' }, platform: 'linux' }), { missing: 'path', path: '/nonexistent-oso' })
  // Windows: a folder with only the .cmd and .bat wrappers holds no Kit the host may start; an .exe later on PATH does.
  const wrappers = join(dir, 'OS Optics (1)', 'bin')
  mkdirSync(wrappers, { recursive: true })
  for (const name of ['os-optics-kit.cmd', 'os-optics-kit.bat']) writeFileSync(join(wrappers, name), '@echo off\r\n', { mode: 0o755 })
  const pathExt = '.COM;.EXE;.BAT;.CMD;.VBS;.JS'
  assert.deepEqual(await resolveKitCommand({ env: { Path: wrappers, PATHEXT: pathExt }, platform: 'win32' }), { missing: 'path', path: wrappers })
  // (PATHEXT spells the endings in capitals; Windows matches file names in any case, Linux does not.)
  const exe = plantGlobalKit(join(dir, 'Kit'), 'os-optics-kit.EXE')
  const found = await resolveKitCommand({ env: { Path: `${wrappers};${dirname(exe)}`, PATHEXT: pathExt }, platform: 'win32' })
  assert.deepEqual(found, { file: exe, args: [], via: 'path', unsetEnv: [], setEnv: {}, defaultEnv: {} })
  assert.equal(await findOnPath('os-optics-kit', wrappers, 'win32', pathExt), undefined)
})

test('packaged Windows launch, executed: the observer\'s corrective review reaches the bundle Python with argv byte-identical', async () => {
  // The real launch path (resolveKitCommand, kitProcessEnv, runKitProcess through execFile without a shell) with the
  // Windows layout forced; the stand-in python.exe records what it got and answers through the Kit shim.
  const root = packagedRoot(hardFolder(), 'win32')
  const global = plantGlobalKit(join(dirname(root), 'global bin'), 'os-optics-kit.exe')
  const env = {
    OS_OPTICS_ROOT: root, PATH: `${join(root, 'bin')};${dirname(global)}`, PATHEXT: '.COM;.EXE;.BAT;.CMD',
    PYTHONHOME: '/elsewhere/python', PythonPath: '/elsewhere/lib', DSH_SESSION_ID: 'S-stale', DSH_OSO_PRESET: 'stale',
    OS_OPTICS_DATA: join(root, 'data'), HOME: '/home/x',
  }
  const f = correctiveRuntime({ firstMessage: HARD_TEXT, options: { env, platform: 'win32', runKit: runKitProcess } })
  assert.deepEqual(await ignoreCheckpoint(f), [CORRECTIVE_KIND])
  assert.equal(f.starts.length, 1, 'the reviewer started: the Kit answered through the packaged Python')
  const log = readFileSync(join(f.workspace, '.oso-shim', 'packaged.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line))
  assert.deepEqual(log.map(entry => entry.argv), [
    [...PACKAGED_KIT_PREFIX, 'team', 'init', '--text', HARD_TEXT, '--source', FIRST_MESSAGE_SOURCE],
    [...PACKAGED_KIT_PREFIX, 'team', 'review', 'start', 'optical'],
  ])
  for (const entry of log) {
    assert.equal(realpathSync(entry.cwd), realpathSync(f.workspace))
    assert.equal(entry.env.DSH_SESSION_ID, 'S-lead')
    assert.equal(entry.env.DSH_OSO_ROOT_SESSION_ID, 'S-lead')
    assert.equal(entry.env.DSH_OSO_PRESET, 'os-optics-lead')
    assert.equal(entry.env.DSH_OSO_CONTEXT, 'root')
    assert.equal(entry.env.OS_OPTICS_ROOT, root)
    assert.equal(entry.env.PYTHONNOUSERSITE, '1')
    assert.equal(entry.env.MPLCONFIGDIR, join(root, 'data', 'mpl'))
    for (const name of Object.keys(entry.env)) assert.doesNotMatch(name, /^PYTHON(HOME|PATH)$/i)
  }
  // The Kit shim got the same text after the prefix, and the global Kit never ran.
  const shim = readFileSync(join(f.workspace, '.oso-shim', 'kit.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line))
  assert.deepEqual(shim[0].argv, ['team', 'init', '--text', HARD_TEXT, '--source', FIRST_MESSAGE_SOURCE])
  assert.equal(existsSync(join(f.workspace, '.oso-shim', 'global-kit-ran')), false)

  // A workspace whose requirement another conversation recorded: the --focus quoting this request arrives verbatim.
  const g = correctiveRuntime({ firstMessage: HARD_TEXT, options: { env, platform: 'win32', runKit: runKitProcess } })
  mkdirSync(join(g.workspace, '.os-optics', 'team'), { recursive: true })
  writeFileSync(join(g.workspace, '.os-optics', 'team', 'journal.jsonl'), JSON.stringify({
    schema: 'os-optics-kit.team.event', schema_version: 1, type: 'ledger', id: 'L1', kind: 'requirement', text: 'other',
    actor: { session: 'S-other', root: 'S-other' },
  }) + '\n')
  assert.deepEqual(await ignoreCheckpoint(g), [CORRECTIVE_KIND])
  const focused = readFileSync(join(g.workspace, '.oso-shim', 'packaged.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line))
  assert.deepEqual(focused.map(entry => entry.argv), [
    [...PACKAGED_KIT_PREFIX, 'team', 'review', 'start', 'optical', '--focus', conversationFocus(HARD_TEXT, 'S-lead')],
  ])
  assert.ok(focused[0].argv.at(-1).endsWith(HARD_TEXT))
  assert.equal(existsSync(join(g.workspace, '.oso-shim', 'global-kit-ran')), false)
})

test('runtime: a packaged app whose Kit is missing names the packaged file in the notice and runs nothing', async () => {
  const root = packagedRoot(hardFolder(), 'win32', { python: false })
  const global = plantGlobalKit(join(dirname(root), 'global bin'), 'os-optics-kit.exe')
  const f = correctiveRuntime({ options: { env: { OS_OPTICS_ROOT: root, PATH: dirname(global) }, platform: 'win32', runKit: runKitProcess } })
  await call(f, 'S-lead', 'os-optics-kit node commit --branch a')
  await call(f, 'S-lead', 'os-optics-kit node commit --branch b')
  await step(f, 'S-lead')
  await graceSteps(f)
  await call(f, 'S-lead', 'os-optics-kit optimize s')
  const notice = await step(f, 'S-lead') as unknown as { source: { kind: string }; content: { text: string }[] }[]
  assert.deepEqual(notice.map(m => m.source.kind), [CORRECTIVE_KIND])
  const text = notice[0]!.content[0]!.text
  assert.ok(text.includes(join(root, 'runtime', 'python', 'python.exe')), text)
  assert.doesNotMatch(text, /not on the host's PATH/)
  assert.equal(f.starts.length, 0)
  assert.equal(existsSync(join(f.workspace, '.oso-shim')), false, 'nothing ran')
})

// ---- promise 5: the delivery check at the lead's answer (delivery-review.ts)

const BASE: DeliveryFacts = {
  mode: 'autonomous', preset: 'os-optics-lead', isRoot: true, aborted: false, stopped: false, checkpointDelivered: true,
  workAfterCheckpoint: true, unchecked: true, outcomeAfterWork: false, waiting: false, checks: 0, covered: new Set(),
  ownReviews: 0, attempted: false, decided: false, teamsOff: false, stated: false,
}

test('delivery decision: fresh optical and mission reviews when a conversation delivers design work nobody reviewed', () => {
  assert.deepEqual(deliveryDecision(BASE), { act: 'start', kinds: ['optical', 'mission'] })
  // Each guard that leaves the answer alone, in the order it is checked.
  const none: [Partial<DeliveryFacts>, string][] = [
    [{ mode: 'user-directed' }, 'mode'],
    [{ preset: 'standard' }, 'preset'],
    [{ isRoot: false }, 'not-root'],
    [{ aborted: true }, 'aborted'],
    [{ stopped: true }, 'stopped'],
    [{ checkpointDelivered: false }, 'no-checkpoint'],
    [{ unchecked: false }, 'no-work'],
    [{ outcomeAfterWork: true }, 'outcome'],
    [{ workAfterCheckpoint: false }, 'before-checkpoint'],
    [{ waiting: true }, 'waiting'],
    [{ covered: new Set(['optical', 'mission'] as const) }, 'covered'],
    [{ checks: MAX_DELIVERY_CHECKS }, 'checks'],
  ]
  for (const [change, why] of none) assert.deepEqual(deliveryDecision({ ...BASE, ...change }), { act: 'none', why }, why)
  // A review started after the last work covers its kind; only the other one is missing.
  assert.deepEqual(deliveryDecision({ ...BASE, covered: new Set(['optical'] as const), ownReviews: 1 }),
    { act: 'surface', missing: ['mission'], why: 'own-reviews' })
  // The user's Agent Teams switch, the lead's recorded decision and the host's one attempt: named, nothing started.
  assert.deepEqual(deliveryDecision({ ...BASE, teamsOff: true }), { act: 'surface', missing: ['optical', 'mission'], why: 'teams-off' })
  assert.deepEqual(deliveryDecision({ ...BASE, decided: true }), { act: 'surface', missing: ['optical', 'mission'], why: 'decided' })
  assert.deepEqual(deliveryDecision({ ...BASE, attempted: true }), { act: 'surface', missing: ['optical', 'mission'], why: 'attempted' })
  // The answer already states the unreviewed scope: no surface notice; the host's start of reviews still acts.
  for (const change of [{ teamsOff: true }, { decided: true }, { attempted: true }, { ownReviews: 1 }]) {
    assert.deepEqual(deliveryDecision({ ...BASE, ...change, stated: true }), { act: 'none', why: 'stated' }, JSON.stringify(change))
  }
  assert.deepEqual(deliveryDecision({ ...BASE, stated: true }), { act: 'start', kinds: ['optical', 'mission'] })
  assert.deepEqual(deliveryDecision({ ...BASE, stated: true, checks: MAX_DELIVERY_CHECKS }), { act: 'none', why: 'checks' })
})

test('an answer that already states the unreviewed scope: clear statements in English and Chinese only (kit#216 phrasings)', () => {
  const stated = [
    'The design meets both targets. It was not independently reviewed.',
    'Note: this sketch has not been independently reviewed; treat it as a feasibility estimate.',
    "It hasn't been independently reviewed yet.",
    'Unreviewed scope: optical and mission review.',
    'There was no independent review of this quick check.',
    'Delivered without an independent optical or mission review.',
    '结论：两个指标均满足。本方案未经独立评审。',
    '该设计没有经过独立的光学评审，仅为可行性估算。',
    '注意：结果未经评审。',
    '本次未做独立评审，仅由主设计者完成。',
    '设计尚未进行独立审查。',
    '以上结果没有经过独立复核。',
  ]
  for (const answer of stated) assert.equal(statesUnreviewed(answer), true, answer)
  const silent = [
    'The design meets both targets: focal length 50.0 mm, RMS spot 3.2 um.',
    'I recommend an independent optical review before ordering.',
    'Both independent reviews passed; there is no unreviewed scope.',
    'Nothing is unreviewed.',
    'The reviewed design is attached.',
    '两个指标均满足，建议下单前做一次独立评审。',
    '光学评审和任务评审均已通过。',
    // Denials and overclaims of review are never a statement that the work is unreviewed.
    '所有内容均已经过独立评审，没有未经评审的部分。',
    '不存在未经独立评审的内容。',
    '光学评审已完成，未经评审的部分为零。',
    '评审已通过，不是未经评审的草稿。',
    'Both reviews passed; none of it is unreviewed.',
    'No part of the design is unreviewed.',
    'Previously unreviewed, the design has now been independently reviewed by R1 and R2.',
    'The optical review found no independent review issues.',
    'There were no independent review findings.',
    '',
  ]
  for (const answer of silent) assert.equal(statesUnreviewed(answer), false, answer)
})

test("the lead's answer of the turn is its last assistant message's text, never its reasoning or another turn's", () => {
  const answer = (turn: number, content: unknown[]) => ({ type: 'assistant/message', data: { turn, step: 3, message: { role: 'assistant', content } } })
  const events = [
    answer(1, [{ type: 'text', text: 'first turn: not independently reviewed' }]),
    { type: 'turn/end', data: { turn: 1 } },
    answer(2, [{ type: 'text', text: 'working' }, { type: 'tool-call', id: 'c', name: 'bash', arguments: '{}' }]),
    { type: 'tool/result', data: {} },
    answer(2, [{ type: 'reasoning', text: 'it was not independently reviewed' }, { type: 'text', text: 'Done: both targets met.' }]),
  ]
  assert.equal(finalAnswer(events, 2), 'Done: both targets met.')
  assert.equal(finalAnswer(events), 'Done: both targets met.')
  assert.equal(finalAnswer(events, 3), '', 'no answer of this turn yet')
  assert.equal(finalAnswer([]), '')
  // After a restart, the stored answer that ended the last finished turn: never the turn still running, never a step
  // that calls a tool, never when a tool was called after it.
  const ended = { type: 'turn/end', data: { turn: 2 } }
  assert.equal(turnFinalAnswer(events), 'first turn: not independently reviewed', 'turn 2 has not ended')
  assert.equal(turnFinalAnswer([...events, ended]), 'Done: both targets met.')
  assert.equal(turnFinalAnswer([...events.slice(0, 3), ended]), '', 'its last message calls a tool')
  assert.equal(turnFinalAnswer([...events, ended, { type: 'tool/call', data: { callId: 'c9', arguments: {} } }]), '', 'work after it')
  assert.equal(turnFinalAnswer([{ type: 'turn/end', data: { turn: 1 } }]), '')
  assert.equal(turnFinalAnswer([]), '')
})

test('a shell call\'s verdict on the design\'s own targets, whatever its exit code', () => {
  const verdict = (command: string, output: string, ok = true) => targetsVerdict({ command, ok, output })
  // The Engine and the Kit exit non-zero when a target is missed.
  assert.equal(verdict('os-optics project run p.json --out-dir r', '{"targets":[{"assessment":"MET"},{"assessment":"UNMET"}]}', false), 'unmet')
  assert.equal(verdict('os-optics project run p.json --out-dir r', '{"status":"PASS","targets":[{"assessment": "MET"}]}'), 'met')
  assert.equal(verdict('os-optics-kit summary r', '{"requirement_outcome":"FAIL"}', false), 'unmet')
  assert.equal(verdict('python scripts/evaluate.py p.json', '{"requirement_outcome":"PASS"}'), 'met')
  // A search succeeds with one candidate that meets the targets.
  assert.equal(verdict('os-optics-kit optimize s.json', '{"status":"NO_FEASIBLE","feasible_count":0}', false), 'unmet')
  assert.equal(verdict('os-optics-kit optimize s.json', '{"status":"STOPPED","feasible_count":3}', false), 'met')
  assert.equal(verdict('os-optics-kit sweep s.json', '{"top_rows":[{"outcome":"PASS"},{"outcome":"FAIL"}]}'), 'met')
  assert.equal(verdict('os-optics-kit sweep s.json', '{"top_rows":[{"outcome":"FAIL"}]}'), 'unmet')
  // No verdict: another command (a tolerance sample is not the nominal design), help, or an output without one.
  for (const [command, output] of [['os-optics-kit tolerance r', '{"outcome":"FAIL"}'], ['os-optics-kit optimize --help', '"outcome": "PASS"'],
    ['os-optics project run p.json | head -1', '{']] as const) assert.equal(verdict(command, output), undefined, command)
})

test('runtime: no host-started review while the design misses its own targets; it comes once they are met or at the outcome', async () => {
  const failing = async (f: Fake) => {
    await call(f, 'S-lead', 'os-optics-kit node commit --branch a')
    await call(f, 'S-lead', 'os-optics-kit node commit --branch b')
    await step(f, 'S-lead')
    await graceSteps(f)
    await call(f, 'S-lead', 'os-optics-kit optimize s', '{"outcome":"FAIL"}')
    await call(f, 'S-lead', 'os-optics-kit tolerance r')
    assert.deepEqual(await step(f, 'S-lead'), [])
  }
  const met = correctiveRuntime()
  await failing(met)
  assert.equal(met.starts.length + met.kitCalls.length, 0)
  await call(met, 'S-lead', 'os-optics project run p.json', '{"targets":[{"assessment":"MET"}]}')
  await call(met, 'S-lead', 'os-optics-kit tolerance r')
  assert.deepEqual((await step(met, 'S-lead')).map(m => m.source.kind), [CORRECTIVE_KIND])
  assert.equal(met.starts.length, 1)
  // Delivered as it is, with an outcome: the review starts before the write.
  const outcome = correctiveRuntime()
  await failing(outcome)
  await outcome.listeners.get('tools/pre-execute')!({ name: 'bash', arguments: { command: 'python scripts/outcome.py write' }, agent: outcome.agents.get('S-lead') }, async () => ({ kind: 'allow' }))
  assert.equal(outcome.starts.length, 1)
  // Answered without an outcome: the delivery check starts the reviews.
  const answered = correctiveRuntime()
  await failing(answered)
  assert.deepEqual((await stopTurn(answered)).map(m => m.source.summary), ['Delivery check: reviews started (2)'])
  // After a restart the last verdict is read from the stored calls.
  const stored = (output: string) => [
    { type: 'user/message', data: { source: { kind: CHECKPOINT_KIND, form: 'notice', summary: 's' }, content: [] } },
    ...Array.from({ length: CORRECTIVE_GRACE_STEPS + 1 }, () => ({ type: 'step/start', data: {} })),
    { type: 'tool/call', data: { name: 'bash', callId: 'c1', arguments: { command: 'os-optics project run p.json' } } },
    { type: 'tool/result', surfaceOp: 'append', data: { message: { toolCallId: 'c1', isError: false, content: [{ type: 'text', text: output }] } } },
  ]
  for (const [output, starts] of [['{"assessment":"UNMET"}\n[exit code: 1]', 0], ['{"assessment":"MET"}', 1]] as const) {
    const f = correctiveRuntime({ prior: stored(output) })
    await call(f, 'S-lead', 'os-optics-kit tolerance r')
    assert.equal(f.starts.length, starts, output)
  }
})

test('delivery notices: what was started, what was not and why; the unreviewed scope is never called reviewed', () => {
  const started = startedText('an optimize run left a requirement unmet',
    [{ kind: 'optical', review: 'R1', name: 'optical-reviewer' }, { kind: 'mission', review: 'R2', name: 'mission-reviewer' }], [])
  assert.match(started, /optical review R1 by `optical-reviewer`, mission review R2 by `mission-reviewer`/)
  assert.match(started, /A design helper's work is not a review/)
  assert.match(started, /never call the work reviewed before then/)
  assert.match(started, /OS Optics starts no other helper/)
  const partial = startedText('x', [{ kind: 'optical', review: 'R1', name: 'optical-reviewer' }], [{ kind: 'mission', reason: 'all 1 helper slots of this conversation are in use (1 running)' }])
  assert.match(partial, /Not started: the mission review \(all 1 helper slots/)
  const nothing = startedText('x', [], [{ kind: 'optical', reason: 'r' }, { kind: 'mission', reason: 'r' }])
  assert.match(nothing, /Nothing was started, and OS Optics will not try again/)
  assert.match(nothing, /add only one or two sentences .* \(do not repeat the answer\)/)
  assert.equal(nothing.match(/unreviewed scope/g)?.length, 1, 'the scope is asked for once')
  // kit#216 S4a: a lead that recorded its decision ("lead alone" for a quick feasibility answer) is not pushed to
  // commission reviews; it is asked for one or two sentences added to its answer, not a second answer.
  const surfaced = surfaceText('work on solution b', ['optical', 'mission'], 'decided', false)
  assert.match(surfaced, /\(last: work on solution b\)/)
  assert.match(surfaced, /Unreviewed: no optical review; no mission review\. You recorded your decision/)
  assert.match(surfaced, /add only one or two sentences .* \(do not repeat the answer\)/)
  assert.doesNotMatch(surfaced, /commission|team review start/)
  const attempted = surfaceText('x', ['optical', 'mission'], 'attempted', false)
  assert.match(attempted, /add only one or two sentences/)
  assert.match(attempted, /team review start optical` and `os-optics-kit team review start mission`/)
  const stale = surfaceText('x', ['optical'], 'own-reviews', true)
  assert.match(stale, /no optical review started after the last design work/)
  assert.doesNotMatch(surfaceText('x', ['mission'], 'teams-off', false), /commission/, 'Agent Teams off: no helper suggested')
  // Commits that kept the reviewed Project are named on a line of their own, never as unreviewed scope.
  const kept = surfaceText('x', ['optical'], 'own-reviews', true, ['1 design commit(s) after optical review R1'], ['2 commit(s) after optical review R1'])
  assert.match(kept, /^Unreviewed: 1 design commit\(s\) after optical review R1\. You organise/m)
  assert.match(kept, /^Records changed after review \(Project unchanged\): 2 commit\(s\) after optical review R1\.$/m)
  assert.doesNotMatch(kept.split('\n').find(line => line.startsWith('Unreviewed:'))!, /2 commit/)
  assert.doesNotMatch(surfaceText('x', ['optical'], 'own-reviews', true, ['g']), /Records changed/)
  assert.equal(summaryAttempted(deliverySummary(2, true, [])), true)
  assert.equal(summaryAttempted(deliverySummary(0, true, ['mission'])), true)
  assert.equal(summaryAttempted(deliverySummary(0, false, ['mission'])), false)
  assert.equal(teamsSwitchedOff([{ type: 'team/mode', data: { enabled: true } }, { type: 'team/mode', data: { enabled: false } }]), true)
  assert.equal(teamsSwitchedOff([{ type: 'team/mode', data: { enabled: true } }]), false)
  assert.equal(teamsSwitchedOff([]), false, 'no selection is not an explicit off')
})

/**
 * A corrective runtime whose Kit numbers reviews and records them in the journal (as the lead, attested), with a
 * design helper (`S-c`, a commander) in the tree.
 */
function deliveryRuntime(opts: Parameters<typeof correctiveRuntime>[0] & { helperStatus?: string; isStopped?: (root: string) => boolean
  /** The Kit's `team status` answer (default: a status with no review rows). */
  status?: () => KitRun } = {}) {
  let workspace = ''
  let n = 0
  const f = correctiveRuntime({
    descendants: [{ kind: 'child', id: 'S-c', path: 'commander' }],
    kit: (args) => {
      if (args[0] === 'team' && args[1] === 'status') {
        return opts.status?.() ?? { exit: 0, stdout: '{"status":"COMPLETED","observations":{"reviews":[]}}\n', stderr: '' }
      }
      if (args[1] !== 'review') return { exit: 0, stdout: '{"status":"COMPLETED","id":"L1"}\n', stderr: '' }
      const id = `R${++n}`
      mkdirSync(join(workspace, '.os-optics/team'), { recursive: true })
      writeFileSync(join(workspace, '.os-optics/team/journal.jsonl'), `${JSON.stringify({ schema: 'os-optics-kit.team.event', schema_version: 1, type: 'review', action: 'start', id, kind: args[3], actor: { session: 'S-lead', root: 'S-lead' } })}\n`, { flag: 'a' })
      return { exit: 0, stdout: `${JSON.stringify({ status: 'COMPLETED', id, prompt: `Read .os-optics/team/reviews/${id}/brief-initial.md and follow it.` })}\n`, stderr: '' }
    },
    ...opts,
    options: { ...(opts.isStopped === undefined ? {} : { isStopped: opts.isStopped }), ...opts.options },
  })
  workspace = f.workspace
  f.agents.set('S-c', { id: 'S-c', status: opts.helperStatus ?? 'idle', inbox: { nextTurn: [], nextStep: [] },
                        session: { header: { id: 'S-c', origin: 'subagent', parentSession: 'S-lead', agentPreset: 'os-optics-commander' } }, ctx: {} })
  return f
}

/** The lead's turn is about to close: the messages steered into it. */
async function stopTurn(f: Fake, agentId = 'S-lead', signal?: AbortSignal): Promise<{ source: { kind: string; summary: string }; content: { text: string }[] }[]> {
  const steered: any[] = []
  const agent = { ...f.agents.get(agentId), steer: (message: unknown) => { steered.push(message) } }
  await f.listeners.get('agent/turn-stopping')!({ agent, turn: 1, signal })
  return steered
}

/** Branch a, branch b (checkpoint), its delivery with the design helper's dispatch, then consequential work. */
async function delegateThenWork(f: Fake): Promise<string[]> {
  await call(f, 'S-lead', 'os-optics-kit node commit --branch a')
  await call(f, 'S-lead', 'os-optics-kit node commit --branch b')
  assert.deepEqual((await step(f, 'S-lead')).map(m => m.source.kind), [CHECKPOINT_KIND])
  await call(f, 'S-lead', 'os-optics-kit team ledger add criterion "RMS spot below 5 um"')
  await call(f, 'S-lead', 'os-optics-kit optimize s', '{"outcome":"FAIL"}')
  return (await step(f, 'S-lead')).map(m => m.source.kind)
}

test('runtime: a lead that delegated a design branch and answers after more work gets fresh optical and mission reviews, once', async () => {
  const f = deliveryRuntime()
  // The design helper satisfied the checkpoint: no corrective review (that is the gap).
  assert.deepEqual(await delegateThenWork(f), [])
  assert.equal(f.starts.length, 0)
  const steered = await stopTurn(f)
  assert.deepEqual(steered.map(m => m.source.kind), [DELIVERY_KIND])
  assert.equal(steered[0]!.source.summary, 'Delivery check: reviews started (2)')
  const text = steered[0]!.content[0]!.text
  assert.match(text, /optical review R1 by `optical-reviewer`, mission review R2 by `mission-reviewer`/)
  // The last step, named without the outcome of that run (a later run may have met the targets).
  assert.match(text, /\(last: an optimize run\)/)
  assert.doesNotMatch(text, /left a requirement unmet/)
  // The Kit ran as the lead: the user's request recorded, then one review of each kind.
  assert.deepEqual(f.kitCalls.map(c => c.args), [
    ['team', 'init', '--text', 'Design a 4f relay for 532 nm.', '--source', FIRST_MESSAGE_SOURCE],
    ['team', 'review', 'start', 'optical'],
    ['team', 'review', 'start', 'mission'],
  ])
  for (const c of f.kitCalls) assert.equal(c.env.DSH_OSO_PRESET, 'os-optics-lead')
  // Two distinct fresh staff children of the lead, each with its own Kit prompt, each bound to its review.
  assert.deepEqual(f.starts.map(s => [s.provider, s.agentPreset, s.name, s.delivery]), [
    ['spawn', STAFF_PRESET, 'optical-reviewer', 'parent'], ['spawn', STAFF_PRESET, 'mission-reviewer', 'parent'],
  ])
  assert.deepEqual(f.starts.map(s => s.prompt[0].text), [
    'Read .os-optics/team/reviews/R1/brief-initial.md and follow it.', 'Read .os-optics/team/reviews/R2/brief-initial.md and follow it.',
  ])
  for (const s of f.starts) assert.equal(s.parent.id, 'S-lead')
  // The answer after the notice, and the turns the reviewers' results wake: nothing more.
  assert.deepEqual(await stopTurn(f), [])
  await call(f, 'S-lead', 'os-optics-kit tolerance r')
  assert.deepEqual(await step(f, 'S-lead'), [], 'the corrective review shares the one attempt')
  const later = await stopTurn(f)
  assert.deepEqual(later.map(m => m.source.summary), ['Delivery check: unreviewed scope (optical, mission)'], 'new work after the reviews: named, nothing started')
  assert.match(later[0]!.content[0]!.text, /OS Optics already made its one review attempt/)
  await call(f, 'S-lead', 'os-optics-kit tolerance r2')
  assert.deepEqual(await stopTurn(f), [], `at most ${MAX_DELIVERY_CHECKS} delivery checks per conversation`)
  assert.equal(f.starts.length, 2)
})

test('runtime: a reviewer name the lead already used is no reason to leave the design unreviewed', async () => {
  const taken = new Set(['optical-reviewer', 'optical-reviewer-2'])
  const f = deliveryRuntime({ start: async (spec: any) => {
    if (taken.has(spec.name)) throw Object.assign(new Error(`Agent name "${spec.name}" is already in use`), { code: 'DUPLICATE_AGENT_NAME' })
    return { name: spec.name, childId: `S-${spec.name}` }
  } })
  await delegateThenWork(f)
  const [notice] = await stopTurn(f)
  assert.equal(notice!.source.summary, 'Delivery check: reviews started (2)')
  assert.match(notice!.content[0]!.text, /optical review R1 by `optical-reviewer-3`, mission review R2 by `mission-reviewer`/)
  assert.deepEqual(f.kitCalls.filter(c => c.args[1] === 'review').map(c => c.args[3]), ['optical', 'mission'], 'one review of each kind')
  // Any other refusal is reported at once.
  const g = deliveryRuntime({ start: async () => { throw Object.assign(new Error('no'), { code: 'OTHER' }) } })
  await delegateThenWork(g)
  await stopTurn(g)
  assert.equal(g.starts.length, 2)
})

/** The lead's answer of turn 1, as the runtime records it before the turn stops. */
function answered(f: Fake, text: string): void {
  f.events.push({ type: 'assistant/message', data: { turn: 1, step: 9, message: { role: 'assistant', content: [{ type: 'text', text }] } } })
}

test('runtime: an answer that already states the unreviewed scope gets no surface notice; the host still starts its reviews', async () => {
  // kit#216 S4a: the lead recorded "lead alone" and its answer says the sketch was not independently reviewed.
  const decided = deliveryRuntime()
  await delegateThenWork(decided)
  await call(decided, 'S-lead', 'os-optics-kit team ledger add strategy "lead alone, no subtasks, no manufacturing tolerances"')
  await call(decided, 'S-lead', 'os-optics-kit sweep spec.json', '{"requirement_outcome":"UNKNOWN"}')
  answered(decided, 'Feasible: both targets are met by the last sweep. 本方案未经独立评审，仅为可行性估算。')
  assert.deepEqual(await stopTurn(decided), [])
  assert.deepEqual(await stopTurn(decided), [], 'that scope needs no word later either')
  assert.equal(decided.kitCalls.length + decided.starts.length, 0)
  // New work and an answer that says nothing about review: the scope is named, as one or two added sentences, with no
  // push to commission reviews (the lead decided), and the last step named without an earlier run's outcome.
  await call(decided, 'S-lead', 'os-optics-kit sweep spec.json', '{"requirement_outcome":"UNKNOWN"}')
  await call(decided, 'S-lead', 'os-optics-kit sweep spec.json', '{"requirement_outcome":"PASS"}')
  answered(decided, 'Feasible: both targets are met.')
  const said = await stopTurn(decided)
  assert.deepEqual(said.map(m => m.source.summary), ['Delivery check: unreviewed scope (optical, mission)'])
  const text = said[0]!.content[0]!.text
  assert.match(text, /\(last: a sweep run\)/)
  assert.doesNotMatch(text, /an sweep|left a requirement unmet/)
  assert.match(text, /add only one or two sentences/)
  assert.doesNotMatch(text, /commission|team review start/)
  // The host's start of reviews is not a notice the answer can make redundant: it still acts.
  const start = deliveryRuntime()
  await delegateThenWork(start)
  answered(start, 'Done. It was not independently reviewed.')
  assert.deepEqual((await stopTurn(start)).map(m => m.source.summary), ['Delivery check: reviews started (2)'])
  assert.equal(start.starts.length, 2)
})

test('runtime: the corrective review waits for the lead\'s grace steps after its checkpoint, also across a restart', async () => {
  // kit#216 S2: a costly signal right after the checkpoint starts nothing; the third completed step after it does.
  const f = correctiveRuntime()
  await call(f, 'S-lead', 'os-optics-kit node commit --branch a')
  await call(f, 'S-lead', 'os-optics-kit node commit --branch b')
  assert.deepEqual((await step(f, 'S-lead')).map(m => m.source.kind), [CHECKPOINT_KIND])
  await call(f, 'S-lead', 'os-optics-kit optimize s', '{"outcome":"FAIL"}')
  await call(f, 'S-lead', 'os-optics-kit optimize s', '{"status":"CONVERGED","feasible_count":2}')
  // A pre-step whose messages were all removed ends the turn: at its first step or a later one the runtime records no
  // step start, so it spends none of the grace.
  for (const step of [1, 2, 3, 4, 5]) {
    const wake = await f.listeners.get('agent/pre-step')!({ agent: f.agents.get('S-lead'), turn: 2, step }, async () => ({ kind: 'enter', messages: [] }))
    assert.deepEqual(wake.messages, [])
  }
  for (let i = 0; i < CORRECTIVE_GRACE_STEPS; i++) {
    assert.deepEqual(await step(f, 'S-lead'), [])
    await call(f, 'S-lead', 'os-optics-kit tolerance r')
  }
  assert.equal(f.starts.length + f.kitCalls.length, 0, 'still in the grace')
  assert.deepEqual(await step(f, 'S-lead'), [])
  await call(f, 'S-lead', 'os-optics-kit sensitivity r')
  assert.deepEqual((await step(f, 'S-lead')).map(m => m.source.kind), [CORRECTIVE_KIND])
  assert.equal(f.starts.length, 1)
  // After a restart the steps are counted from the stored step starts after the checkpoint (the checkpoint step's own
  // start comes before the notice): three began (the last is in progress), so two completed: still the grace.
  const stored = (starts: number) => [
    { type: 'step/start', data: { turn: 1, step: 3 } },
    { type: 'user/message', data: { source: { kind: CHECKPOINT_KIND, form: 'notice', summary: 's' }, content: [] } },
    ...Array.from({ length: starts }, (_, i) => ({ type: 'step/start', data: { turn: 1, step: 4 + i } })),
  ]
  const restarted = correctiveRuntime({ prior: stored(3) })
  await call(restarted, 'S-lead', 'os-optics-kit tolerance r')
  assert.equal(restarted.starts.length, 0)
  assert.deepEqual(await step(restarted, 'S-lead'), [])
  await call(restarted, 'S-lead', 'os-optics-kit sensitivity r')
  assert.deepEqual((await step(restarted, 'S-lead')).map(m => m.source.kind), [CORRECTIVE_KIND])
  const late = correctiveRuntime({ prior: stored(4) })
  await call(late, 'S-lead', 'os-optics-kit tolerance r')
  assert.deepEqual((await step(late, 'S-lead')).map(m => m.source.kind), [CORRECTIVE_KIND])
  // The first step after a restart reads the logs while the model thinks. A step that starts meanwhile counts, and the
  // first shell call waits for the rest.
  const early = correctiveRuntime({ prior: stored(3) })
  const query = early.ctx.get('sessionQuery') as { observeSession(id: string): Promise<unknown> }
  const observe = query.observeSession
  const read: string[] = []
  let release = (): void => undefined
  const gate = new Promise<void>((resolve) => { release = resolve })
  query.observeSession = async (id) => { read.push(id); if (read.length > 1) await gate; return observe(id) }
  const starts = () => { early.listeners.get('session/event')!(early.agents.get('S-lead').session, { type: 'step/start', data: {} }) }
  starts()
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(read, ['S-lead', 'S-lead'], 'without a shell call')
  starts()
  const waits = call(early, 'S-lead', 'os-optics-kit tolerance r')
  assert.equal(await Promise.race([waits, new Promise(resolve => setTimeout(resolve, 20, 'waits'))]), 'waits')
  release()
  await waits
  assert.equal(read.length >= 2 && early.starts.length, 1)
  // The outcome about to be written never waits.
  const terminal = correctiveRuntime({ prior: stored(0) })
  await terminal.listeners.get('tools/pre-execute')!({ name: 'bash', arguments: { command: 'python scripts/outcome.py write' }, agent: terminal.agents.get('S-lead') }, async () => ({ kind: 'allow' }))
  assert.equal(terminal.starts.length, 1)
})

test('signal details use a and an by the word; the step names leave out the outcome', () => {
  const signal = (command: string, output?: string) => classify(ok(command, output), none).signal
  assert.deepEqual(signal('os-optics-kit sweep s.json', '{"requirement_outcome":"UNKNOWN"}'),
    { kind: 'unmet-after-optimisation', detail: 'a sweep run left a requirement unmet', step: 'a sweep run' })
  assert.deepEqual(signal('os-optics-kit optimize s.json', '{"outcome":"FAIL"}'),
    { kind: 'unmet-after-optimisation', detail: 'an optimize run left a requirement unmet', step: 'an optimize run' })
  assert.deepEqual(signal('os-optics-kit study run plan.json'), { kind: 'criteria', detail: 'a study run sets an evaluation function', step: 'a study run' })
  assert.deepEqual(signal('os-optics-kit optimize s.json', '{"outcome":"PASS"}'), { kind: 'criteria', detail: 'an optimize run sets an evaluation function', step: 'an optimize run' })
  assert.equal(signal('os-optics-kit tolerance r.json')?.step, 'a tolerance run')
  assert.equal(signal('os-optics-kit cad export p.json --step o.step')?.step, 'a cad export run')
  assert.equal(signal('os-optics-kit team ledger add criterion "x"')?.step, 'an evaluation criterion')
  assert.equal(signal('os-optics-kit team route open r')?.step, 'a new design route')
  assert.equal(signal('os-optics project run p.json')?.step, 'an Engine project run')
  assert.equal(signal('os-optics project evaluate p.json')?.step, 'an Engine project evaluation')
})

test('runtime: the outcome path, a waiting lead, covered work and small work get no delivery check', async () => {
  // The outcome written after the last work: the review check owns it, unchanged.
  const written = deliveryRuntime()
  await delegateThenWork(written)
  await call(written, 'S-lead', 'python scripts/outcome.py write', '{"status":"WRITTEN"}')
  assert.deepEqual(await stopTurn(written), [])
  assert.equal(written.kitCalls.length, 0)
  // A helper still working: the lead waits for it; when it is done the check comes.
  const waiting = deliveryRuntime({ helperStatus: 'running' })
  await delegateThenWork(waiting)
  assert.deepEqual(await stopTurn(waiting), [])
  waiting.agents.get('S-c').status = 'idle'
  assert.deepEqual((await stopTurn(waiting)).map(m => m.source.kind), [DELIVERY_KIND])
  // Reviews the lead opened are not coverage by themselves: covered only when the Kit's record says so (tests below).
  // A small turn: one signal and the answer right after the checkpoint (no work after it), or no signal at all.
  const small = deliveryRuntime()
  await call(small, 'S-lead', 'os-optics-kit tolerance r')
  assert.deepEqual((await step(small, 'S-lead')).map(m => m.source.kind), [CHECKPOINT_KIND])
  assert.deepEqual(await stopTurn(small), [])
  const simple = deliveryRuntime()
  await call(simple, 'S-lead', 'os-optics-kit case run lens.json')
  assert.deepEqual(await stopTurn(simple), [])
  for (const f of [written, small, simple]) assert.equal(f.starts.length + f.kitCalls.length, 0)
})

// ---- review coverage: the Kit's judgement of finished reviews, never "a review was opened"

/** One `team status` review row as the real Kit (b87d34a) writes it for two fresh staff reviewers of conversation S-lead. */
function kitRow(id: string, kind: string, over: Record<string, unknown> = {}): Record<string, unknown> {
  const reviewer = kind === 'optical' ? 'S-ro' : 'S-rm'
  return {
    id, kind, stage: 'final',
    started_by: { session: 'S-lead', root: 'S-lead', preset: 'os-optics-lead', context: 'root' },
    reviewer: { session: reviewer, root: 'S-lead', preset: 'os-optics-staff', context: 'fresh', name: reviewer },
    sequence: 'start>initial>history>final', independent: true, problems: [], commits_since_start: 0,
    mandate_changes_since_start: 0, mandate_changes: [], ...over,
  }
}
const statusOf = (rows: unknown[]): KitRun => ({ exit: 0, stdout: `${JSON.stringify({ status: 'COMPLETED', observations: { reviews: rows } })}\n`, stderr: '' })

/** The lead opened R1 (optical) and R2 (mission) after its work, as the journal records it. */
function openedReviews(f: Fake, root = 'S-lead'): void {
  mkdirSync(join(f.workspace, '.os-optics/team'), { recursive: true })
  writeFileSync(join(f.workspace, '.os-optics/team/journal.jsonl'), ['optical', 'mission'].map((kind, i) => JSON.stringify({
    schema: 'os-optics-kit.team.event', schema_version: 1, type: 'review', action: 'start', id: `R${i + 1}`, kind, actor: { session: root, root },
  })).join('\n') + '\n')
}

async function coverageCase(rows: unknown[] | (() => KitRun), opts: { helperStatus?: string } = {}) {
  let status: KitRun = typeof rows === 'function' ? rows() : statusOf(rows)
  const f = deliveryRuntime({ status: () => status, ...opts })
  await delegateThenWork(f)
  openedReviews(f)
  return { f, set: (next: unknown[] | KitRun) => { status = Array.isArray(next) ? statusOf(next) : next } }
}

test('review coverage: two distinct fresh reviewers that submitted final judgements cover the work; the Kit is asked as the lead', async () => {
  const { f } = await coverageCase([kitRow('R1', 'optical'), kitRow('R2', 'mission')])
  assert.deepEqual(await stopTurn(f), [])
  const status = f.kitCalls.filter(c => c.args[1] === 'status')
  assert.deepEqual(status.map(c => c.args), [['team', 'status', '--workspace', f.workspace]])
  assert.equal(status[0]!.cwd, f.workspace)
  assert.equal(status[0]!.env.DSH_SESSION_ID, 'S-lead')
  assert.equal(status[0]!.env.DSH_OSO_ROOT_SESSION_ID, 'S-lead')
  assert.equal(status[0]!.env.DSH_OSO_DESIGN_ID, undefined, 'unbound: no design variable')
  assert.equal(f.starts.length, 0)
})

test('review coverage: reviews that were only opened (no submission) cover nothing and are named as not finished', async () => {
  const { f } = await coverageCase([kitRow('R1', 'optical', { stage: 'pending', independent: null }),
                                    kitRow('R2', 'mission', { stage: 'initial', independent: null })])
  const said = await stopTurn(f)
  assert.deepEqual(said.map(m => m.source.summary), ['Delivery check: unreviewed scope (optical, mission)'])
  const text = said[0]!.content[0]!.text
  assert.match(text, /optical review R1 not finished \(pending\)/)
  assert.match(text, /mission review R2 not finished \(initial\)/)
  assert.match(text, /You organise this conversation's reviews yourself/)
  assert.equal(f.starts.length, 0, 'the lead organises its reviews: no duplicate dispatch')
  // No retry loop: the same scope is not checked again.
  assert.deepEqual(await stopTurn(f), [])
})

test('review coverage: one reviewer for both kinds, a self-review, stale work, another conversation, an unreadable record', async () => {
  const cases: [string, unknown[] | (() => KitRun), string, RegExp][] = [
    ['one reviewer for both kinds', [kitRow('R1', 'optical'), kitRow('R2', 'mission', { independent: false, problems: ['reviewer-not-fresh'], reviewer: { session: 'S-ro' } })],
     'mission', /mission review R2 not independent \(reviewer-not-fresh\)/],
    ['self-review', [kitRow('R1', 'optical', { independent: false, problems: ['self-review', 'not-staff-reviewer'] }), kitRow('R2', 'mission')],
     'optical', /optical review R1 not independent \(self-review, not-staff-reviewer\)/],
    ['a design commit after the review', [kitRow('R1', 'optical', { commits_since_start: 1 }), kitRow('R2', 'mission')],
     'optical', /1 design commit\(s\) after optical review R1/],
    ['a mandate change after the review', [kitRow('R1', 'optical'), kitRow('R2', 'mission', { mandate_changes_since_start: 1 })],
     'mission', /the mandate changed after mission review R2/],
    ['another conversation', [kitRow('R1', 'optical'), kitRow('R2', 'mission', { started_by: { session: 'S-other', root: 'S-other' } })],
     'mission', /mission review R2 belongs to another conversation; not counted/],
    ['no evidence counts', [kitRow('R1', 'optical', { commits_since_start: null }), kitRow('R2', 'mission')],
     'optical', /optical review R1: the team record lacks the evidence/],
  ]
  for (const [label, rows, missing, why] of cases) {
    const { f } = await coverageCase(rows)
    const said = await stopTurn(f)
    assert.deepEqual(said.map(m => m.source.summary), [`Delivery check: unreviewed scope (${missing})`], label)
    assert.match(said[0]!.content[0]!.text, why, label)
    assert.equal(f.starts.length, 0, label)
  }
  for (const failure of [{ exit: 3, stdout: '', stderr: '{"error":{"code":"X","message":"no"}}\n' },
                         { exit: 0, stdout: '{"status":"COMPLETED"}\n', stderr: '' }]) {
    const { f } = await coverageCase(() => failure)
    const said = await stopTurn(f)
    assert.deepEqual(said.map(m => m.source.summary), ['Delivery check: unreviewed scope (optical, mission)'])
    assert.match(said[0]!.content[0]!.text, /the team record could not be read/)
  }
  // No Kit at all: nothing is covered either.
  const noKit = deliveryRuntime({ options: { env: { PATH: '' } } })
  await delegateThenWork(noKit)
  openedReviews(noKit)
  assert.match((await stopTurn(noKit))[0]!.content[0]!.text, /the team record could not be read/)
})

test('review coverage: a reviewer still at work is waited for (not passed, not surfaced); its final judgement then covers', async () => {
  const { f, set } = await coverageCase([kitRow('R1', 'optical', { stage: 'initial', independent: null }), kitRow('R2', 'mission')],
                                        { helperStatus: 'running' })
  assert.deepEqual(await stopTurn(f), [], 'waiting: nothing yet')
  assert.equal(f.kitCalls.filter(c => c.args[1] === 'status').length, 0, 'the Kit is not asked while the lead waits')
  f.agents.get('S-c').status = 'idle'
  set([kitRow('R1', 'optical'), kitRow('R2', 'mission')])
  assert.deepEqual(await stopTurn(f), [])
  assert.equal(f.starts.length, 0)
})

test('review coverage: work after finished reviews is not covered by them (also before the Kit counts a commit)', async () => {
  const { f } = await coverageCase([kitRow('R1', 'optical'), kitRow('R2', 'mission')])
  assert.deepEqual(await stopTurn(f), [])
  await call(f, 'S-lead', 'os-optics-kit sensitivity r')
  const said = await stopTurn(f)
  assert.deepEqual(said.map(m => m.source.summary), ['Delivery check: unreviewed scope (optical, mission)'])
  assert.match(said[0]!.content[0]!.text, /optical review R1 was started before the last design work/)
  assert.equal(f.starts.length, 0)
})

test('review coverage (pure): the rule outcome.py applies, root only', () => {
  const rows = [kitRow('R1', 'optical'), kitRow('R2', 'mission')]
  assert.deepEqual([...reviewCoverage(rows, 'S-lead').covered], ['optical', 'mission'])
  assert.deepEqual([...reviewCoverage(rows, 'S-other').covered], [])
  assert.deepEqual([...reviewCoverage(rows, 'S-lead', new Set(['R1'])).covered], ['mission'])
  assert.deepEqual(reviewCoverage(null, 'S-lead'), { covered: new Set(), gaps: ['the team record could not be read (os-optics-kit team status failed)'], records: [] })
  assert.deepEqual(reviewCoverage([], 'S-lead').gaps, ['no optical review', 'no mission review'])
  // A row whose starter names only a session (no attested root) is never this conversation's.
  assert.deepEqual([...reviewCoverage([kitRow('R1', 'optical', { started_by: { session: 'S-lead' } })], 'S-lead').covered], [])
  // A stale review beside a newer pending one: both are named.
  const both = reviewCoverage([kitRow('R1', 'optical', { commits_since_start: 2 }), kitRow('R3', 'optical', { stage: 'pending' })], 'S-lead')
  assert.deepEqual(both.gaps.filter(g => g.startsWith('2 ') || g.includes('R3')), ['2 design commit(s) after optical review R1', 'optical review R3 not finished (pending)'])
})

test('review coverage (pure): a review whose recorded brief or judgement was altered covers nothing and says why', () => {
  const altered = reviewCoverage([kitRow('R1', 'optical', { input_state: 'invalid' }), kitRow('R2', 'mission', { input_state: 'briefs-only' })], 'S-lead')
  assert.deepEqual([...altered.covered], ['mission'])
  assert.deepEqual(altered.gaps, ['optical review R1: its brief or a judgement changed after it was recorded (os-optics-kit team review audit R1); not counted'])
  // `changed` is about the folder the inputs were copied from: the design counts decide whether the review still covers.
  assert.deepEqual([...reviewCoverage([kitRow('R1', 'optical', { input_state: 'changed' }), kitRow('R2', 'mission', { input_state: 'unchanged' })], 'S-lead').covered], ['optical', 'mission'])
  // An intact review of the same kind still covers.
  assert.deepEqual(reviewCoverage([kitRow('R1', 'optical', { input_state: 'invalid' }), kitRow('R3', 'optical'), kitRow('R2', 'mission')], 'S-lead').gaps, [])
})

test('review coverage (pure): with the Kit\'s Project-change count, commits that kept the reviewed Project do not stale a review', () => {
  // kit#216 S1: report, README and ledger commits after the reviews (same Project hash) still leave them covering.
  const records = [kitRow('R1', 'optical', { commits_since_start: 3, project_changes_since_start: 0 }),
                   kitRow('R2', 'mission', { commits_since_start: 1, project_changes_since_start: 0 })]
  assert.deepEqual(reviewCoverage(records, 'S-lead'), { covered: new Set(['optical', 'mission']), gaps: [], records: [] })
  // A Project change stales it; the record-only commits are returned apart, never as unreviewed scope.
  const changed = reviewCoverage([kitRow('R1', 'optical', { commits_since_start: 3, project_changes_since_start: 1 }), kitRow('R2', 'mission')], 'S-lead')
  assert.deepEqual([...changed.covered], ['mission'])
  assert.deepEqual(changed.gaps, ['1 design commit(s) after optical review R1'])
  assert.deepEqual(changed.records, ['2 commit(s) after optical review R1'])
  // Not covered for another reason (a mandate change, open at the last work): the record-only commits are listed too.
  // A change that was tried and undone: the newest version is the reviewed Project again.
  const undone = { commits_since_start: 2, project_changes_since_start: 1 }
  const of = (over: Record<string, unknown>) => [...reviewCoverage([kitRow('R1', 'optical', { ...undone, ...over })], 'S-lead', undefined, undefined, ['optical']).covered]
  assert.deepEqual(of({ head_is_reviewed_project: true }), ['optical'])
  for (const other of [false, null, 'true']) assert.deepEqual(of({ head_is_reviewed_project: other }), [], String(other))
  assert.deepEqual(of({ head_is_reviewed_project: true, mandate_changes_since_start: 1 }), [], 'the goal changed since')
  const mandate = reviewCoverage([kitRow('R1', 'optical', { commits_since_start: 2, project_changes_since_start: 0, mandate_changes_since_start: 1 })], 'S-lead')
  assert.deepEqual(mandate.gaps.slice(0, 1), ['the mandate changed after optical review R1 (1 change(s))'])
  assert.deepEqual(mandate.records, ['2 commit(s) after optical review R1'])
  const atWork = reviewCoverage([kitRow('R1', 'optical', { commits_since_start: 1, project_changes_since_start: 0 })], 'S-lead', new Set(['R1']))
  assert.deepEqual(atWork.gaps.slice(0, 1), ['optical review R1 was started before the last design work'])
  assert.deepEqual(atWork.records, ['1 commit(s) after optical review R1'])
  // A kind a review covers lists no records at all, not even those of its older stale review.
  const fresher = reviewCoverage([kitRow('R1', 'optical', { commits_since_start: 4, project_changes_since_start: 1 }),
                                  kitRow('R3', 'optical', { commits_since_start: 1, project_changes_since_start: 0 }), kitRow('R2', 'mission')], 'S-lead')
  assert.deepEqual(fresher, { covered: new Set(['optical', 'mission']), gaps: [], records: [] })
  // The rule the Kit documents and outcome.py applies: a valid Project-change count decides, else the commit count.
  const counted = reviewCoverage([kitRow('R1', 'optical', { commits_since_start: null, project_changes_since_start: 0 }), kitRow('R2', 'mission')], 'S-lead')
  assert.deepEqual(counted, { covered: new Set(['optical', 'mission']), gaps: [], records: [] })
  const neither = reviewCoverage([kitRow('R1', 'optical', { commits_since_start: null, project_changes_since_start: null }), kitRow('R2', 'mission')], 'S-lead')
  assert.deepEqual([...neither.covered], ['mission'])
  assert.deepEqual(neither.gaps, ['optical review R1: the team record lacks the evidence that it covers this design and mandate'])
  // Without the field (an earlier Kit), or with an invalid count, every commit counts exactly as before.
  for (const over of [{}, { project_changes_since_start: null }, { project_changes_since_start: -1 }, { project_changes_since_start: 1.5 }, { project_changes_since_start: '0' }]) {
    const old = reviewCoverage([kitRow('R1', 'optical', { commits_since_start: 2, ...over }), kitRow('R2', 'mission')], 'S-lead')
    assert.deepEqual([...old.covered], ['mission'], JSON.stringify(over))
    assert.deepEqual(old.gaps, ['2 design commit(s) after optical review R1'], JSON.stringify(over))
    assert.deepEqual(old.records, [], JSON.stringify(over))
  }
})

// ---- review coverage before the final answer (harness#163, kit#229 item 4)

const BASIS = { branch: null, node: 'n-0a1b2c', project_hash: 'osc1:reviewed' }

test('coverage report (pure): later changes sorted into prescription, criterion, record-only and side-study changes', () => {
  const rows = [
    kitRow('R1', 'optical', { basis: BASIS, commits_since_start: 90, project_changes_since_start: 87 }),
    kitRow('R2', 'optical', { basis: BASIS, commits_since_start: 10, project_changes_since_start: 7 }),
    kitRow('R3', 'mission', { basis: BASIS, commits_since_start: 2, project_changes_since_start: 0,
                              mandate_changes_since_start: 2, mandate_changes: ['L7', 'L9'] }),
  ]
  const studies = new Map([['R2', 2]])
  const entries = coverageReport(rows, 'S-lead', new Set(), undefined, ['optical', 'mission'], id => studies.get(id))
  assert.deepEqual(entries.map(e => [e.kind, e.review, e.solution, e.node, e.covers, e.prescription, e.criteria, e.records, e.studies]), [
    ['optical', 'R2', 'main', 'n-0a1b2c', false, 7, 0, 3, 2],
    ['mission', 'R3', 'main', 'n-0a1b2c', false, 0, 2, 2, undefined],
  ])
  assert.deepEqual(entries[1]!.criteriaIds, ['L7', 'L9'])
  // The summary names classes, never counts: one more commit of a class already named is no news.
  const summary = coverageSummary(entries)
  assert.equal(summary, 'Review coverage: optical R2 stale (prescription, records, side studies); mission R3 stale (criteria, records)')
  const more = coverageReport(rows.map(r => r.id === 'R2' ? { ...r, commits_since_start: 12, project_changes_since_start: 9 } : r),
                              'S-lead', new Set(), undefined, ['optical', 'mission'], id => studies.get(id))
  assert.equal(coverageSummary(more), summary)
  const text = coverageText(entries, true)
  assert.match(text, /optical review R2 reviewed solution main at node n-0a1b2c\. After it: 7 prescription change\(s\) \(the Project changed\), so it does not cover the newest version\./)
  assert.match(text, /mission review R3 reviewed solution main at node n-0a1b2c\. After it: 2 criterion change\(s\) \(L7, L9\)/)
  assert.match(text, /Record-only edits after it: 3 commit\(s\) that kept the reviewed Project/)
  assert.match(text, /Side studies after it: 2 study run\(s\)/)
  assert.match(text, /Write one final answer with this in it/)
  assert.match(text, /`os-optics-kit team review start optical` and `os-optics-kit team review start mission`/)
  assert.doesNotMatch(coverageText(entries, false), /team review start/, 'a recorded decision or Agent Teams off: nothing offered')
  assert.doesNotMatch(text, /R1/, 'the newest review of a kind is described, not the one it superseded')

  // Covering reviews: record-only edits and side studies do not stale them, and are still news for the answer.
  const kept = [kitRow('R1', 'optical', { basis: BASIS, commits_since_start: 2, project_changes_since_start: 0 }), kitRow('R2', 'mission', { basis: BASIS })]
  const keptEntries = coverageReport(kept, 'S-lead', new Set(), undefined, ['optical', 'mission'], id => (id === 'R2' ? 1 : 0))
  assert.equal(coverageSummary(keptEntries), 'Review coverage: optical R1 covers (records); mission R2 covers (side studies)')
  assert.match(coverageText(keptEntries, true), /optical review R1 reviewed solution main at node n-0a1b2c and covers the design as it stands\./)
  assert.doesNotMatch(coverageText(keptEntries, true), /team review start/, 'nothing to review again')
  assert.equal(coverageNews(keptEntries), true)
  const quiet = coverageReport([kitRow('R1', 'optical', { basis: BASIS }), kitRow('R2', 'mission', { basis: BASIS })], 'S-lead', new Set(), undefined,
                               ['optical', 'mission'], () => 0)
  assert.equal(coverageNews(quiet), false, 'covered with nothing after it: no news')

  // A change tried and undone; a review open during the last design work; no counted review of a kind.
  const odd = coverageReport([kitRow('R1', 'optical', { basis: BASIS, commits_since_start: 2, project_changes_since_start: 1, head_is_reviewed_project: true }),
                              kitRow('R2', 'mission', { basis: BASIS, independent: false, problems: ['self-review'] })],
                             'S-lead', new Set(), undefined, ['optical', 'mission'], () => undefined)
  assert.equal(coverageSummary(odd), 'Review coverage: optical R1 covers (records); mission none counted')
  assert.equal(odd[0]!.restored, true)
  assert.match(coverageText(odd, true), /the reviewed Project again/)
  assert.match(coverageText(odd, true), /mission: no finished independent review counts here \(mission review R2 not independent \(self-review\)\)/)
  const open = coverageReport([kitRow('R1', 'optical', { basis: BASIS })], 'S-lead', new Set(['R1']), undefined, ['optical'], () => 0)
  assert.equal(coverageSummary(open), 'Review coverage: optical R1 stale (uncommitted work)')
  assert.match(coverageText(open, true), /After it: design work that is not committed/)
  // Bound: a review of another solution is never described as covering this one.
  const bound = coverageReport([kitRow('R1', 'optical', { basis: { branch: 'aspheric', node: 'n-1', project_hash: 'h' }, started_by: { design: DESIGN } })],
                               'S-lead', new Set(), { design: DESIGN }, ['optical'], () => 0)
  assert.equal(coverageSummary(bound), 'Review coverage: optical none counted')
  assert.match(coverageText(bound, true), /reviewed solution aspheric, not solution main: not counted/)
})

/** The journal of a lead that opened `reviews` (id, kind) and whose fresh reviewers submitted final judgements of them. */
function finishedReviews(f: Fake, reviews: [string, string][], root = 'S-lead'): void {
  mkdirSync(join(f.workspace, '.os-optics/team'), { recursive: true })
  const event = (data: Record<string, unknown>) => JSON.stringify({ schema: 'os-optics-kit.team.event', schema_version: 1, type: 'review', ...data })
  writeFileSync(join(f.workspace, '.os-optics/team/journal.jsonl'), reviews.flatMap(([id, kind]) => [
    event({ action: 'start', id, kind, actor: { session: root, root } }),
    event({ action: 'submit', id, stage: 'initial', actor: { session: `S-r${id}`, root } }),
    event({ action: 'submit', id, stage: 'final', actor: { session: `S-r${id}`, root } }),
  ]).join('\n') + '\n')
}

/** kit#229 S4b: three finished reviews, then more design work, a side study and, later, a changed criterion. */
async function s4b() {
  let rows: unknown[] = [kitRow('R1', 'optical', { basis: BASIS }), kitRow('R2', 'optical', { basis: BASIS }), kitRow('R3', 'mission', { basis: BASIS })]
  const f = deliveryRuntime({ status: () => statusOf(rows) })
  await delegateThenWork(f)
  finishedReviews(f, [['R1', 'optical'], ['R2', 'optical'], ['R3', 'mission']])
  // The reviewers' results reach the lead: everything covered, nothing after: no notice.
  await call(f, 'S-lead', 'os-optics-kit team status')
  assert.deepEqual(await step(f, 'S-lead'), [])
  return { f, set: (next: unknown[]) => { rows = next } }
}

test('S4b: the lead gets the review coverage before its final answer, and the user gets one final answer', async () => {
  const { f, set } = await s4b()
  // The lead goes on alone: a corrected design and a tolerance study after the reviews.
  set([kitRow('R1', 'optical', { basis: BASIS, commits_since_start: 9, project_changes_since_start: 8 }),
       kitRow('R2', 'optical', { basis: BASIS, commits_since_start: 8, project_changes_since_start: 7 }),
       kitRow('R3', 'mission', { basis: BASIS, commits_since_start: 8, project_changes_since_start: 7 })])
  await call(f, 'S-lead', 'os-optics-kit optimize spec.json --commit-best')
  await call(f, 'S-lead', 'os-optics-kit tolerance tol.json')
  const statusCalls = () => f.kitCalls.filter(c => c.args[1] === 'status').length
  const before = statusCalls()
  // Before the step in which it writes its answer: the coverage, as a notice of this step (not steered after it).
  const notices = await step(f, 'S-lead') as unknown as { source: { kind: string; summary: string }; content: { text: string }[] }[]
  assert.deepEqual(notices.map(m => m.source.kind), [COVERAGE_KIND])
  assert.equal(notices[0]!.source.summary, 'Review coverage: optical R2 stale (prescription, records, side studies); mission R3 stale (prescription, records, side studies)')
  const text = notices[0]!.content[0]!.text
  assert.match(text, /optical review R2 reviewed solution main at node n-0a1b2c\. After it: 7 prescription change\(s\)/)
  assert.match(text, /Side studies after it: 1 study run\(s\)/)
  assert.equal(statusCalls(), before + 1, 'one Kit status per comparison')
  // Its answer states the physical results and what the reviews cover, in its own words (no stock phrase).
  answered(f, 'Best design: 12.1 mm focal length. R2 and R3 judged node n-0a1b2c; the later re-optimisation and its tolerance study come after them.')
  assert.deepEqual(await stopTurn(f), [], 'no delivery notice: the lead had these facts before it answered')
  assert.equal(f.starts.length, 0)
  // Another step with no new change: nothing again, and no Kit call.
  assert.deepEqual(await step(f, 'S-lead'), [])
  assert.equal(statusCalls(), before + 2, 'only the stop compared again')
})

test('S4b: more changes of a class already named are no news; a new class is, and an untold change still gets the delivery notice', async () => {
  const { f, set } = await s4b()
  const stale = (extra: Record<string, unknown> = {}) => [kitRow('R1', 'optical', { basis: BASIS, commits_since_start: 3, project_changes_since_start: 3 }),
    kitRow('R2', 'optical', { basis: BASIS, commits_since_start: 2, project_changes_since_start: 2 }),
    kitRow('R3', 'mission', { basis: BASIS, commits_since_start: 2, project_changes_since_start: 2, ...extra })]
  set(stale())
  await call(f, 'S-lead', 'os-optics-kit optimize spec.json --commit-best')
  assert.deepEqual((await step(f, 'S-lead')).map(m => m.source.kind), [COVERAGE_KIND])
  for (const n of [3, 4]) {
    set(stale({ commits_since_start: n, project_changes_since_start: n }))
    await call(f, 'S-lead', 'os-optics-kit optimize spec.json --commit-best')
    assert.deepEqual(await step(f, 'S-lead'), [], 'one more prescription change: no news')
  }
  set(stale({ mandate_changes_since_start: 1, mandate_changes: ['L4'] }))
  await call(f, 'S-lead', 'os-optics-kit team ledger add criterion "RMS spot below 4 um"')
  const changed = await step(f, 'S-lead') as unknown as { source: { summary: string }; content: { text: string }[] }[]
  assert.deepEqual(changed.map(m => m.source.summary), ['Review coverage: optical R2 stale (prescription); mission R3 stale (prescription, criteria)'])
  assert.match(changed[0]!.content[0]!.text, /1 criterion change\(s\) \(L4\)/)
  // A change after the last notice that the lead never saw (a helper's commit as the lead wrote): the delivery check speaks.
  set(stale({ mandate_changes_since_start: 1, mandate_changes: ['L4'], commits_since_start: 5, project_changes_since_start: 4 }).map(r =>
    r.id === 'R2' ? { ...r, commits_since_start: 3 } : r))
  await call(f, 'S-c', 'os-optics-kit node commit p.json -m notes')
  answered(f, 'Best design: 12.1 mm focal length.')
  const said = await stopTurn(f)
  assert.deepEqual(said.map(m => m.source.kind), [DELIVERY_KIND])
})

test('review coverage: not while a helper still works, not in User-Directed mode, not for a stopped tree; at most a few per conversation', async () => {
  const stale = [kitRow('R1', 'optical', { basis: BASIS, commits_since_start: 1, project_changes_since_start: 1 }), kitRow('R2', 'mission', { basis: BASIS })]
  const busy = deliveryRuntime({ status: () => statusOf(stale), helperStatus: 'running' })
  await delegateThenWork(busy)
  finishedReviews(busy, [['R1', 'optical'], ['R2', 'mission']])
  await call(busy, 'S-lead', 'os-optics-kit optimize spec.json --commit-best')
  assert.deepEqual(await step(busy, 'S-lead'), [], 'the commander is still at work')
  busy.agents.get('S-c').status = 'idle'
  assert.deepEqual((await step(busy, 'S-lead')).map(m => m.source.kind), [COVERAGE_KIND], 'compared once the lead goes on alone')
  for (const opts of [{ mode: 'user-directed' as const }, { isStopped: () => true }]) {
    const f = deliveryRuntime({ status: () => statusOf(stale), ...opts })
    await call(f, 'S-lead', 'os-optics-kit node commit --branch a')
    await call(f, 'S-lead', 'os-optics-kit node commit --branch b')
    await step(f, 'S-lead')
    finishedReviews(f, [['R1', 'optical'], ['R2', 'mission']])
    await call(f, 'S-lead', 'os-optics-kit optimize spec.json --commit-best')
    assert.deepEqual((await step(f, 'S-lead')).filter(m => m.source.kind === COVERAGE_KIND), [], JSON.stringify(Object.keys(opts)))
  }
  // Before the lead's checkpoint reached it: nothing (the checkpoint step carries the checkpoint alone).
  const early = deliveryRuntime({ status: () => statusOf(stale) })
  finishedReviews(early, [['R1', 'optical'], ['R2', 'mission']])
  await call(early, 'S-lead', 'os-optics-kit node commit --branch a')
  await call(early, 'S-lead', 'os-optics-kit node commit --branch b')
  assert.deepEqual((await step(early, 'S-lead')).map(m => m.source.kind), [CHECKPOINT_KIND])
  assert.equal(early.kitCalls.filter(c => c.args[1] === 'status').length, 0)
  // Another conversation's finished reviews in a shared workspace are not this lead's coverage.
  const other = deliveryRuntime({ status: () => statusOf(stale) })
  await delegateThenWork(other)
  finishedReviews(other, [['R1', 'optical'], ['R2', 'mission']], 'S-other')
  await call(other, 'S-lead', 'os-optics-kit optimize spec.json --commit-best')
  assert.deepEqual(await step(other, 'S-lead'), [])
  assert.equal(other.kitCalls.filter(c => c.args[1] === 'status').length, 0, 'not even asked')
  // The cap: changes in kind every step still stop after MAX_COVERAGE_NOTICES notices.
  let n = 0
  const capped = deliveryRuntime({ status: () => statusOf([kitRow('R1', 'optical', { basis: BASIS, commits_since_start: n % 2, project_changes_since_start: n % 2 }),
                                                           kitRow('R2', 'mission', { basis: BASIS })]) })
  await delegateThenWork(capped)
  finishedReviews(capped, [['R1', 'optical'], ['R2', 'mission']])
  let given = 0
  for (let i = 0; i < 2 * MAX_COVERAGE_NOTICES + 2; i++) {
    n = i + 1
    await call(capped, 'S-lead', 'os-optics-kit optimize spec.json --commit-best')
    given += (await step(capped, 'S-lead')).filter(m => m.source.kind === COVERAGE_KIND).length
  }
  assert.equal(given, MAX_COVERAGE_NOTICES)
})

test('review coverage: a notice given before a restart is not repeated after it', async () => {
  const rows = [kitRow('R1', 'optical', { basis: BASIS, commits_since_start: 1, project_changes_since_start: 1 }),
                kitRow('R2', 'mission', { basis: BASIS, commits_since_start: 1, project_changes_since_start: 1 })]
  const summary = 'Review coverage: optical R1 stale (prescription); mission R2 stale (prescription)'
  const prior = [
    { type: 'user/message', data: { source: { kind: CHECKPOINT_KIND, form: 'notice', summary: 's' }, content: [] } },
    { type: 'user/message', data: { source: { kind: COVERAGE_KIND, form: 'notice', summary }, content: [] } },
  ]
  const g = deliveryRuntime({ prior, status: () => statusOf(rows) })
  finishedReviews(g, [['R1', 'optical'], ['R2', 'mission']])
  await call(g, 'S-lead', 'os-optics-kit node commit p.json -m "fix"')
  assert.deepEqual(await step(g, 'S-lead'), [], 'the stored notice is what the lead last received')
  assert.equal(g.kitCalls.filter(c => c.args[1] === 'status').length, 1, 'compared once')
  // Without the stored notice, the same coverage is news.
  const h = deliveryRuntime({ prior: prior.slice(0, 1), status: () => statusOf(rows) })
  finishedReviews(h, [['R1', 'optical'], ['R2', 'mission']])
  await call(h, 'S-lead', 'os-optics-kit node commit p.json -m "fix"')
  assert.deepEqual((await step(h, 'S-lead') as unknown as { source: { summary: string } }[]).map(m => m.source.summary), [summary])
})

// ---- the coverage the lead received counts in its own user turn (harness#170)

/** A person's message into the root lead's Session, as the runtime records it: a new user turn. */
function personSays(f: Fake, text: string): void {
  const data = { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] }
  f.events.push({ type: 'user/message', data })
  f.listeners.get('session/event')!(f.agents.get('S-lead').session, { type: 'user/message', data })
}

/** R1/R2 (optical) and R3 (mission) after `n` prescription changes. */
const changedBy = (n: number) => [kitRow('R1', 'optical', { basis: BASIS, commits_since_start: n + 1, project_changes_since_start: n + 1 }),
  kitRow('R2', 'optical', { basis: BASIS, commits_since_start: n, project_changes_since_start: n }),
  kitRow('R3', 'mission', { basis: BASIS, commits_since_start: n, project_changes_since_start: n })]
const STALE_SUMMARY = 'Review coverage: optical R2 stale (prescription); mission R3 stale (prescription)'

test('review coverage: a change in a later user turn is told again, never dropped because an earlier turn heard the same', async () => {
  const { f, set } = await s4b()
  set(changedBy(1))
  await call(f, 'S-lead', 'os-optics-kit optimize spec.json --commit-best')
  assert.deepEqual((await step(f, 'S-lead') as unknown as { source: { summary: string } }[]).map(m => m.source.summary), [STALE_SUMMARY])
  answered(f, 'Best design: 12.1 mm. R2 and R3 judged the version before the re-optimisation.')
  assert.deepEqual(await stopTurn(f), [], 'turn 1: the lead had the coverage')
  // Turn 2: the user asks for more, and more prescription changes follow. The same summary is news in this turn.
  personSays(f, 'Now make it shorter.')
  set(changedBy(3))
  await call(f, 'S-lead', 'os-optics-kit optimize spec.json --commit-best')
  assert.deepEqual((await step(f, 'S-lead') as unknown as { source: { summary: string } }[]).map(m => m.source.summary), [STALE_SUMMARY],
    'told again in the new turn (it may have been compacted away)')
  answered(f, 'Shorter: 90 mm. R2 and R3 do not cover this version.')
  assert.deepEqual(await stopTurn(f), [], 'turn 2: told in this turn')
  // Turn 3: a change the lead was not told of in this turn (no step before its answer): the delivery check speaks.
  personSays(f, 'And lighter.')
  set(changedBy(5))
  await call(f, 'S-lead', 'os-optics-kit optimize spec.json --commit-best')
  answered(f, 'Lighter: 40 g.')
  assert.deepEqual((await stopTurn(f)).map(m => m.source.kind), [DELIVERY_KIND], 'an earlier turn\'s notice does not silence it')
})

test('review coverage: a finished compaction forgets the notice and the coverage is compared again; a failed one does not', async () => {
  const { f, set } = await s4b()
  set(changedBy(1))
  await call(f, 'S-lead', 'os-optics-kit optimize spec.json --commit-best')
  assert.deepEqual((await step(f, 'S-lead')).map(m => m.source.kind), [COVERAGE_KIND])
  const record = f.listeners.get('session/event')!
  record(f.agents.get('S-lead').session, { type: 'compaction/end', data: { turn: 1, error: 'context window too small' } })
  assert.deepEqual(await step(f, 'S-lead'), [], 'a failed compaction kept what the lead saw')
  record(f.agents.get('S-lead').session, { type: 'compaction/end', data: { turn: 1, compactionId: 'k1' } })
  assert.deepEqual((await step(f, 'S-lead') as unknown as { source: { summary: string } }[]).map(m => m.source.summary), [STALE_SUMMARY],
    'given again before the answer, with no new change')
  answered(f, 'Best design: 12.1 mm. R2 and R3 judged the version before the re-optimisation.')
  assert.deepEqual(await stopTurn(f), [])
})

test('review coverage: an answer that ignores the coverage notice it received is logged; one that takes it up is not', async () => {
  const run = async (answer: string) => {
    const { f, set } = await s4b()
    const warnings: string[] = []
    ;(f.ctx as { logger?: unknown }).logger = { warn: (m: string) => warnings.push(m), info: () => {} }
    set(changedBy(1))
    await call(f, 'S-lead', 'os-optics-kit optimize spec.json --commit-best')
    assert.deepEqual((await step(f, 'S-lead')).map(m => m.source.kind), [COVERAGE_KIND])
    answered(f, answer)
    assert.deepEqual(await stopTurn(f), [], 'still one final answer')
    return warnings.filter(w => w.includes('coverage ignored'))
  }
  const ignored = await run('Best design: 12.1 mm focal length.')
  assert.equal(ignored.length, 1)
  assert.match(ignored[0]!, /conversation S-lead: the final answer names no review and no unreviewed scope after the notice "Review coverage: optical R2 stale/)
  assert.deepEqual(await run('Best design: 12.1 mm; R3 judged the version before it.'), [])
  assert.deepEqual(await run('Best design: 12.1 mm. 最新版本未经独立评审。'), [])
  // The pure rule: a review id of the summary as a whole word, unreviewed scope, or review named at all.
  assert.equal(answersCoverage('R2 covers node n-1', STALE_SUMMARY), true)
  assert.equal(answersCoverage('R22 and RR2 and R2x', STALE_SUMMARY), false)
  assert.equal(answersCoverage('the reviewers judged it', STALE_SUMMARY), true)
  assert.equal(answersCoverage('Focal length 12 mm.', STALE_SUMMARY), false)
})

test('review coverage: after a restart, a stored notice from an earlier user turn is not what the lead last received', async () => {
  const rows = [kitRow('R1', 'optical', { basis: BASIS, commits_since_start: 1, project_changes_since_start: 1 }),
                kitRow('R2', 'mission', { basis: BASIS, commits_since_start: 1, project_changes_since_start: 1 })]
  const summary = 'Review coverage: optical R1 stale (prescription); mission R2 stale (prescription)'
  const prior = [
    { type: 'user/message', data: { source: { kind: CHECKPOINT_KIND, form: 'notice', summary: 's' }, content: [] } },
    { type: 'user/message', data: { source: { kind: COVERAGE_KIND, form: 'notice', summary }, content: [] } },
    { type: 'user/message', data: { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'Now make it shorter.' }] } },
  ]
  const g = deliveryRuntime({ prior, status: () => statusOf(rows) })
  finishedReviews(g, [['R1', 'optical'], ['R2', 'mission']])
  await call(g, 'S-lead', 'os-optics-kit node commit p.json -m "fix"')
  assert.deepEqual((await step(g, 'S-lead') as unknown as { source: { summary: string } }[]).map(m => m.source.summary), [summary])
  // A retry repeats the turn it is in: the notice still counts.
  const h = deliveryRuntime({ prior: [...prior.slice(0, 2), { type: 'user/message', data: { source: { kind: 'retry' }, content: [] } }],
                              status: () => statusOf(rows) })
  finishedReviews(h, [['R1', 'optical'], ['R2', 'mission']])
  await call(h, 'S-lead', 'os-optics-kit node commit p.json -m "fix"')
  assert.deepEqual(await step(h, 'S-lead'), [])
})

// ---- design bindings (H1's `designBindings`, injected): the observer reads and asks the bound design's own team

const DESIGN = 'd-0123456789ab'
function boundTo(workspace: string, extra: Partial<DesignBinding> = {}): BindingSource & { asked: string[] } {
  const asked: string[] = []
  const binding: DesignBinding = { workspace, design: DESIGN, origin: 'agent', bound_at: '2026-12-17T00:00:00Z', ...extra }
  return { asked, bindingFor: (id: string) => { asked.push(id); return id === 'S-lead' || id === 'S-c' ? binding : undefined } }
}

test('bound conversation: the design\'s own journal and Kit status (with the binding), never the workspace-wide team', async () => {
  let workspace = ''
  const source = boundTo('/placeholder')
  const f = deliveryRuntime({ status: () => statusOf([kitRow('R1', 'optical'), kitRow('R2', 'mission')]),
                              options: { bindings: { bindingFor: id => { const b = source.bindingFor(id); return b && { ...b, workspace } } } } })
  workspace = f.workspace
  await delegateThenWork(f)
  // Reviews opened in the workspace-wide (legacy) journal are not this design's: nothing to ask the Kit about, and
  // with no own review the host starts fresh ones for the design.
  openedReviews(f)
  const started = await stopTurn(f)
  assert.equal(started[0]!.source.summary, 'Delivery check: reviews started (2)')
  for (const c of f.kitCalls) {
    assert.equal(c.env.DSH_OSO_DESIGN_ID, DESIGN)
    assert.equal(c.env.DSH_OSO_DESIGN_WORKSPACE, f.workspace)
    assert.equal(c.cwd, f.workspace)
  }
  // The same in the design's own journal: covered by the Kit's judgement of the design's reviews.
  const designRow = (id: string, kind: string) => kitRow(id, kind, { started_by: { session: 'S-lead', root: 'S-lead', design: DESIGN }, basis: { branch: null, node: 'abc123', project_hash: 'osc1:x' } })
  const g = deliveryRuntime({ status: () => statusOf([designRow('R1', 'optical'), designRow('R2', 'mission')]),
                              options: { bindings: { bindingFor: id => (id === 'S-lead' ? { workspace: g.workspace, design: DESIGN, origin: 'agent', bound_at: 'x' } : undefined) } } })
  await delegateThenWork(g)
  const team = join(g.workspace, '.os-optics/designs', DESIGN, 'team')
  mkdirSync(team, { recursive: true })
  writeFileSync(join(team, 'journal.jsonl'), ['optical', 'mission'].map((kind, i) => JSON.stringify({
    schema: 'os-optics-kit.team.event', schema_version: 1, type: 'review', action: 'start', id: `R${i + 1}`, kind, actor: { session: 'S-lead', root: 'S-lead', design: DESIGN },
  })).join('\n') + '\n')
  assert.deepEqual(await stopTurn(g), [])
  assert.deepEqual(g.kitCalls.map(c => c.args), [['team', 'status', '--workspace', g.workspace]])
  assert.equal(g.kitCalls[0]!.env.DSH_OSO_DESIGN_ID, DESIGN)
  // A source's own journal path and environment win over the contract's defaults.
  const h = deliveryRuntime({ status: () => statusOf([]), options: { bindings: {
    bindingFor: id => (id === 'S-lead' ? { workspace: h.workspace, design: DESIGN, variant: 'v1', origin: 'agent', bound_at: 'x' } : undefined),
    teamJournalOf: () => join(h.workspace, 'elsewhere.jsonl'),
    envOf: () => ({ DSH_OSO_DESIGN_ID: DESIGN, DSH_OSO_DESIGN_WORKSPACE: h.workspace, DSH_OSO_DESIGN_VARIANT: 'v1', DSH_OSO_DESIGN_SOURCE: 'd-aaaaaaaaaaaa' }),
  } } })
  await delegateThenWork(h)
  writeFileSync(join(h.workspace, 'elsewhere.jsonl'), JSON.stringify({ schema: 'os-optics-kit.team.event', schema_version: 1, type: 'review', action: 'start', id: 'R1', kind: 'optical', actor: { session: 'S-lead', root: 'S-lead' } }) + '\n')
  const said = await stopTurn(h)
  assert.match(said[0]!.content[0]!.text, /no optical review|no mission review/)
  assert.equal(h.kitCalls[0]!.env.DSH_OSO_DESIGN_SOURCE, 'd-aaaaaaaaaaaa')
  assert.equal(h.kitCalls[0]!.env.DSH_OSO_DESIGN_VARIANT, 'v1')
})

test('bound conversation: a requirement another conversation of the same design recorded is the design\'s own (no focus)', async () => {
  const f = deliveryRuntime({ options: { bindings: { bindingFor: id => (id === 'S-lead' ? { workspace: f.workspace, design: DESIGN, origin: 'agent', bound_at: 'x' } : undefined) } } })
  const team = join(f.workspace, '.os-optics/designs', DESIGN, 'team')
  mkdirSync(team, { recursive: true })
  writeFileSync(join(team, 'journal.jsonl'), JSON.stringify({ schema: 'os-optics-kit.team.event', schema_version: 1, type: 'ledger', kind: 'requirement', id: 'L1', actor: { session: 'S-first', root: 'S-first' } }) + '\n')
  await delegateThenWork(f)
  await stopTurn(f)
  assert.deepEqual(f.kitCalls.map(c => c.args), [['team', 'review', 'start', 'optical'], ['team', 'review', 'start', 'mission']])
  // Unbound, the same record in the workspace-wide team gets the focus (as before).
  const g = deliveryRuntime()
  mkdirSync(join(g.workspace, '.os-optics/team'), { recursive: true })
  writeFileSync(join(g.workspace, '.os-optics/team/journal.jsonl'), JSON.stringify({ schema: 'os-optics-kit.team.event', schema_version: 1, type: 'ledger', kind: 'requirement', id: 'L1', actor: { session: 'S-first', root: 'S-first' } }) + '\n')
  await delegateThenWork(g)
  await stopTurn(g)
  assert.deepEqual(g.kitCalls.map(c => c.args.slice(0, 5)), [['team', 'review', 'start', 'optical', '--focus'], ['team', 'review', 'start', 'mission', '--focus']])
})

test('design briefs bind helpers and keep stage one isolated like the workspace team\'s', () => {
  const brief = `.os-optics/designs/${DESIGN}/team/reviews/R2/brief-initial.md`
  assert.deepEqual(bindingOf(`Read ${brief} and follow it. Work in /w.`), { key: 'review:R2', path: brief, review: 'R2' })
  assert.equal(bindingOf(`Read .os-optics/designs/${DESIGN}/team/briefs/tactical-commander-relay-1.md and follow it.`)?.key, 'task:relay')
  const r = { id: 'R2', kind: 'mission', brief }
  assert.ok(isolationDenial('read', { file_path: `/w/.os-optics/designs/${DESIGN}/team/journal.jsonl` }, r))
  assert.equal(isolationDenial('read', { file_path: `/w/${brief}` }, r), undefined)
  assert.ok(isolationDenial('bash', { command: `cat .os-optics/designs/${DESIGN}/team/ledger.md` }, r))
  assert.equal(isolationDenial('bash', { command: `cat ${brief}` }, r), undefined)
})

test('Engine runs of a Project are design work; other Engine verbs and the Kit live wrapper are not this signal', () => {
  for (const command of ['os-optics project run deliverable/p.json --out-dir results/runs/a > results/runs/a.log',
                         'cd w && os-optics project evaluate p.json', 'python -m os_optics project run p.json --out-dir r',
                         '/opt/venv/bin/os-optics project run p.json', 'py -3 -m os_optics project run p.json']) {
    assert.equal(classify(ok(command), none).signal?.kind, 'engine', command)
  }
  for (const command of ['os-optics project check p.json', 'os-optics results targets run', 'os-optics-kit live run p.json --out-dir r',
                         'os-optics doctor']) {
    assert.equal(classify(ok(command), none).signal, undefined, command)
  }
  assert.equal(classify({ command: 'os-optics project run p.json', ok: false, output: '' }, none).signal, undefined)
})

test('simple direct Engine iteration (two plain project runs) gets no checkpoint, no review and no review expectation', async () => {
  const f = deliveryRuntime()
  await call(f, 'S-lead', 'os-optics project run lens.json --out-dir results/runs/a')
  assert.deepEqual(await step(f, 'S-lead'), [])
  await call(f, 'S-lead', 'os-optics project run lens.json --out-dir results/runs/b')
  assert.deepEqual(await step(f, 'S-lead'), [])
  assert.deepEqual(await stopTurn(f), [])
  assert.equal(f.starts.length, 0)
  assert.equal(f.kitCalls.length, 0)
  assert.equal(f.observer.reviewExpected('S-lead'), false)
  assert.equal(wantsCheckpoint({ mode: 'autonomous', preset: 'os-optics-lead', isRoot: true, alreadyNotified: false,
                                 signal: { kind: 'engine', detail: 'an Engine project run of the design' } }), false)
})

test('an Engine run after finished reviews is design work they do not cover', async () => {
  const { f } = await coverageCase([kitRow('R1', 'optical'), kitRow('R2', 'mission')])
  assert.deepEqual(await stopTurn(f), [])
  await call(f, 'S-lead', 'os-optics project run lens.json --out-dir results/runs/c')
  assert.deepEqual(await step(f, 'S-lead'), [], 'no corrective review from an Engine run')
  const said = await stopTurn(f)
  assert.deepEqual(said.map(m => m.source.summary), ['Delivery check: unreviewed scope (optical, mission)'])
  assert.match(said[0]!.content[0]!.text, /optical review R1 was started before the last design work/)
  assert.equal(f.starts.length, 0)
})

test('an archived conversation is never woken by a helper-failed notice (Harness #38), and gets no delivery check', async () => {
  const archived: string[] = []
  const f = deliveryRuntime()
  const registry = { archivedSessionIds: archived }
  const get = f.ctx.get
  ;(f.ctx as { get: (name: string) => unknown }).get = (name: string) => (name === 'workspaceRegistry' ? registry : get(name))
  await delegateThenWork(f)
  const sent: unknown[][] = []
  f.agents.get('S-lead').status = 'idle'
  f.agents.get('S-lead').send = (message: unknown, target: string, wake: boolean) => { sent.push([message, target, wake]) }
  const bindings = (f.observer as unknown as { bindings: Map<string, Promise<unknown>> }).bindings
  bindings.set('S-c', Promise.resolve(task))
  archived.push('S-lead')
  f.listeners.get('subagent/end')!({ id: 'S-c', parentSessionId: 'S-lead', stopReason: 'aborted' })
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.deepEqual(sent, [], 'no wake of the archived lead')
  assert.deepEqual(f.observer.queued('S-lead'), [])
  assert.deepEqual(await stopTurn(f), [])
  // Unarchived: the next helper failure wakes it again as before.
  archived.length = 0
  bindings.set('S-d', Promise.resolve(task))
  f.listeners.get('subagent/end')!({ id: 'S-d', parentSessionId: 'S-lead', stopReason: 'error' })
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(sent.length, 1)
  assert.equal(sent[0]?.[2], true)
})

test('runtime: opt-outs, Agent Teams off, User-Directed mode, helpers and cancellation are respected', async () => {
  // The lead recorded its decision: the scope is named, nothing started.
  const decided = deliveryRuntime()
  await call(decided, 'S-lead', 'os-optics-kit node commit --branch a')
  await call(decided, 'S-lead', 'os-optics-kit node commit --branch b')
  await step(decided, 'S-lead')
  await call(decided, 'S-lead', 'os-optics-kit team ledger add strategy "continue alone"')
  await call(decided, 'S-lead', 'os-optics-kit optimize s')
  const said = await stopTurn(decided)
  assert.match(said[0]!.content[0]!.text, /You recorded your decision/)
  // The user switched Agent Teams off for this conversation.
  const off = deliveryRuntime({ prior: [{ type: 'team/mode', data: { enabled: true } }, { type: 'team/mode', data: { enabled: false } }] })
  await delegateThenWork(off)
  const offSaid = await stopTurn(off)
  assert.match(offSaid[0]!.content[0]!.text, /Agent Teams is off for this conversation/)
  // User-Directed mode: nothing; a helper's own turn: nothing; a cancelled turn: nothing, and the scope stays open.
  const directed = deliveryRuntime({ mode: 'user-directed' })
  for (const command of ['os-optics-kit node commit --branch a', 'os-optics-kit node commit --branch b', 'os-optics-kit optimize s']) {
    await call(directed, 'S-lead', command)
    await step(directed, 'S-lead')
  }
  assert.deepEqual(await stopTurn(directed), [])
  const cancelled = deliveryRuntime()
  await delegateThenWork(cancelled)
  assert.deepEqual(await stopTurn(cancelled, 'S-c'), [], 'a helper never gets it')
  const abort = new AbortController()
  abort.abort()
  assert.deepEqual(await stopTurn(cancelled, 'S-lead', abort.signal), [])
  for (const f of [decided, off, directed, cancelled]) assert.equal(f.starts.length + f.kitCalls.length, 0)
  assert.deepEqual((await stopTurn(cancelled)).map(m => m.source.kind), [DELIVERY_KIND], 'the next answer is checked')
})

test('runtime: a design tree the user stopped gets no new notice or review work', async () => {
  const stopped = new Set<string>()
  const f = deliveryRuntime({ isStopped: root => stopped.has(root) })
  await call(f, 'S-lead', 'os-optics-kit node commit --branch a')
  await call(f, 'S-lead', 'os-optics-kit node commit --branch b')
  stopped.add('S-lead')
  assert.deepEqual(await step(f, 'S-lead'), [], 'the queued checkpoint is dropped')
  await call(f, 'S-lead', 'os-optics-kit optimize s')
  assert.deepEqual(await step(f, 'S-lead'), [])
  assert.deepEqual(await stopTurn(f), [])
  // A bound helper that ends with the stop leaves no "resume it" notice.
  const bindings = (f.observer as unknown as { bindings: Map<string, Promise<unknown>> }).bindings
  bindings.set('S-c', Promise.resolve(task))
  f.listeners.get('subagent/end')!({ id: 'S-c', parentSessionId: 'S-lead', stopReason: 'aborted' })
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.deepEqual(f.observer.queued('S-lead'), [])
  // The review check of a written outcome is not given either.
  mkdirSync(join(f.workspace, 'deliverable'))
  writeFileSync(join(f.workspace, 'deliverable/outcome.json'), JSON.stringify({ schema_version: 2, review: { status: 'UNREVIEWED', unreviewed_scope: ['x'] } }))
  await call(f, 'S-lead', 'python scripts/outcome.py write', '{"status":"WRITTEN"}')
  assert.deepEqual(await step(f, 'S-lead'), [])
  assert.equal(f.starts.length + f.kitCalls.length, 0)
  // A stop that comes while the host is starting reviews: the Kit opened the first one, no child is started after it.
  const late = new Set<string>()
  const g = deliveryRuntime({ isStopped: root => late.has(root), start: async (spec) => { late.add('S-lead'); return { name: spec.name, childId: 'S-r1' } } })
  await delegateThenWork(g)
  const steered = await stopTurn(g)
  assert.equal(g.starts.length, 1, 'no second reviewer after the stop')
  assert.deepEqual(steered.map(m => m.source.kind), [DELIVERY_KIND])
})

test('runtime: when capacity allows one reviewer, the other review is named as not started', async () => {
  let running = 0
  const f = deliveryRuntime({ capacity: undefined, start: async (spec) => { running++; return { name: spec.name, childId: `S-${spec.name}` } } })
  const subagents = (f.ctx.get('subagents') as { capacityOf: unknown })
  subagents.capacityOf = () => ({ running, limit: 1 })
  await delegateThenWork(f)
  const steered = await stopTurn(f)
  assert.equal(f.starts.length, 1)
  assert.equal(steered[0]!.source.summary, 'Delivery check: reviews started (1)')
  assert.match(steered[0]!.content[0]!.text, /Not started: the mission review \(all 1 helper slots of this conversation are in use \(1 running\)\)/)
  assert.deepEqual(f.kitCalls.map(c => c.args.slice(0, 4).join(' ')), ['team init --text Design a 4f relay for 532 nm.', 'team review start optical'])
})

test('runtime: a reviewer\'s own runs are not design work; a delivery check before a restart is not repeated', async () => {
  const f = deliveryRuntime()
  await delegateThenWork(f)
  assert.equal((await stopTurn(f)).length, 1)
  // The host-started optical reviewer runs its own optimisation: not new design work, so no new scope.
  f.agents.set('S-review', { id: 'S-review', status: 'running', session: { header: { id: 'S-review', origin: 'subagent', parentSession: 'S-lead', agentPreset: STAFF_PRESET } }, ctx: {} })
  await call(f, 'S-review', 'os-optics-kit optimize check.json')
  f.agents.get('S-review').status = 'idle'
  assert.deepEqual(await stopTurn(f), [])
  // After a restart: the stored delivery notice (the host's attempt) is read back; the work before it is covered.
  const prior = [
    { type: 'user/message', data: { source: { kind: CHECKPOINT_KIND, form: 'notice', summary: 's' }, content: [] } },
    { type: 'tool/call', data: { name: 'bash', callId: 'c1', arguments: { command: 'os-optics-kit optimize s' } } },
    { type: 'tool/result', surfaceOp: 'append', data: { message: { toolCallId: 'c1', isError: false, content: [{ type: 'text', text: '{}' }] } } },
    { type: 'user/message', data: { source: { kind: DELIVERY_KIND, form: 'notice', summary: 'Delivery check: reviews started (2)' }, content: [] } },
  ]
  const g = deliveryRuntime({ prior })
  assert.deepEqual(await stopTurn(g), [])
  await call(g, 'S-lead', 'os-optics-kit tolerance r')
  const after = await stopTurn(g)
  assert.deepEqual(after.map(m => m.source.summary), ['Delivery check: unreviewed scope (optical, mission)'], 'new work: named; the one attempt was made')
  assert.equal(g.starts.length + g.kitCalls.length, 0)
})

test('runtime: an answer that stated the unreviewed scope before a restart is not followed by the notice after it', async () => {
  const stored = (answer: unknown[]) => [
    { type: 'user/message', data: { source: { kind: CHECKPOINT_KIND, form: 'notice', summary: 's' }, content: [] } },
    { type: 'tool/call', data: { name: 'bash', callId: 'c1', arguments: { command: 'os-optics-kit team ledger add strategy "lead alone"' } } },
    { type: 'tool/result', surfaceOp: 'append', data: { message: { toolCallId: 'c1', isError: false, content: [{ type: 'text', text: '{}' }] } } },
    { type: 'tool/call', data: { name: 'bash', callId: 'c2', arguments: { command: 'os-optics-kit sweep spec.json' } } },
    { type: 'tool/result', surfaceOp: 'append', data: { message: { toolCallId: 'c2', isError: false, content: [{ type: 'text', text: '{"requirement_outcome":"UNKNOWN"}' }] } } },
    { type: 'assistant/message', data: { turn: 1, step: 4, message: { role: 'assistant', content: answer } } },
    { type: 'turn/end', data: { turn: 1 } },
  ]
  // After the restart the user asks a question and the lead answers it (a later turn) without any review word: the
  // check of that turn is the observer's first look at the conversation.
  const later = (f: Fake, text: string) => f.events.push({ type: 'assistant/message', data: { turn: 2, step: 1, message: { role: 'assistant', content: [{ type: 'text', text }] } } })
  const said = [{ type: 'text', text: 'Feasible. 本方案未经独立评审，仅为可行性估算。' }]
  const g = deliveryRuntime({ prior: stored(said) })
  later(g, 'The sweep spec is in spec.json.')
  assert.deepEqual(await stopTurn(g), [], 'the stored answer already stated the scope of the work before it')
  await call(g, 'S-lead', 'os-optics-kit tolerance r')
  later(g, 'Tolerances done.')
  assert.deepEqual((await stopTurn(g)).map(m => m.source.summary), ['Delivery check: unreviewed scope (optical, mission)'], 'new work after it: named')
  // A turn still running (its last message calls a tool), or an answer that denies the gap: the scope is named.
  for (const answer of [[...said, { type: 'tool-call', id: 'c3', name: 'bash', arguments: '{}' }],
                        [{ type: 'text', text: 'Done; none of it is unreviewed.' }]]) {
    const h = deliveryRuntime({ prior: stored(answer) })
    later(h, 'The sweep spec is in spec.json.')
    assert.deepEqual((await stopTurn(h)).map(m => m.source.summary), ['Delivery check: unreviewed scope (optical, mission)'], JSON.stringify(answer))
  }
})

// ---- review scope of a bound working copy (Decision 2): design, branch and basis of each review

const BASE_BASIS = { branch: null, node: 'aaa111', project_hash: 'osc1:base' }
/** A finished independent review of design DESIGN, started by conversation `root` on `basis`. */
const designReview = (id: string, kind: string, basis: unknown = BASE_BASIS, root = 'S-lead', over: Record<string, unknown> = {}) =>
  kitRow(id, kind, { started_by: { session: root, root, preset: 'os-optics-lead', context: 'root', design: DESIGN }, basis, ...over })

test('review scope (pure): a variant never inherits its baseline\'s reviews; its own fresh reviews and an unchanged continuation pass', () => {
  const baseline = [designReview('R1', 'optical'), designReview('R2', 'mission')]
  // The baseline reviewed twice: covered for the baseline, by any conversation of the design (deliberate continuation).
  assert.deepEqual([...reviewCoverage(baseline, 'S-lead', new Set(), { design: DESIGN }).covered], ['optical', 'mission'])
  assert.deepEqual([...reviewCoverage(baseline, 'S-next', new Set(), { design: DESIGN }).covered], ['optical', 'mission'])
  // The same reviews for variant aspheric: not covered, named as the baseline's.
  const aspheric = reviewCoverage(baseline, 'S-lead', new Set(), { design: DESIGN, variant: 'aspheric' })
  assert.deepEqual([...aspheric.covered], [])
  assert.deepEqual(aspheric.gaps, ['optical review R1 reviewed solution main, not solution aspheric: not counted',
                                   'mission review R2 reviewed solution main, not solution aspheric: not counted'])
  // Two distinct fresh reviewers of the variant itself: covered (beside the baseline's history, still listed for the baseline).
  const own = [...baseline, designReview('R3', 'optical', { branch: 'aspheric', node: 'bbb222', project_hash: 'osc1:v' }),
               designReview('R4', 'mission', { branch: 'aspheric', node: 'bbb222', project_hash: 'osc1:v' })]
  assert.deepEqual([...reviewCoverage(own, 'S-lead', new Set(), { design: DESIGN, variant: 'aspheric' }).covered], ['optical', 'mission'])
  assert.deepEqual([...reviewCoverage(own, 'S-lead', new Set(), { design: DESIGN, variant: 'wide' }).covered], [], 'an unrelated branch')
  // A commit on the branch after the review, or a changed mandate: not current.
  const later = reviewCoverage([designReview('R1', 'optical', BASE_BASIS, 'S-first', { commits_since_start: 1 }),
                                designReview('R2', 'mission', BASE_BASIS, 'S-first', { mandate_changes_since_start: 2 })], 'S-next', new Set(), { design: DESIGN })
  assert.deepEqual([...later.covered], [])
  assert.deepEqual(later.gaps, ['1 design commit(s) after optical review R1', 'the mandate changed after mission review R2 (2 change(s))'])
})

test('review scope (pure): rows without basis are listed as unreviewed scope; other designs and unattested starters never count', () => {
  const { basis: _dropped, ...noBasis } = designReview('R5', 'optical')
  assert.deepEqual([...reviewCoverage([noBasis], 'S-lead', new Set(), { design: DESIGN }).covered], [], 'a row without the basis field')
  const old = reviewCoverage([designReview('R1', 'optical', null), designReview('R2', 'mission', { branch: null, node: null })],
                             'S-lead', new Set(), { design: DESIGN })
  assert.deepEqual([...old.covered], [])
  assert.deepEqual(old.gaps, [
    'optical review R1 records no review basis (recorded before review scopes): it is not counted for solution main',
    'mission review R2 started before solution main had a committed version: commit it, then a new review can cover it; not counted'])
  const foreign = reviewCoverage([designReview('R1', 'optical', BASE_BASIS, 'S-lead', { started_by: { session: 'S-lead', root: 'S-lead', design: 'd-ffffffffffff' } }),
                                  designReview('R2', 'mission', BASE_BASIS, 'S-lead', { started_by: { session: 'S-lead', root: 'S-lead' } })],
                                 'S-lead', new Set(), { design: DESIGN })
  assert.deepEqual([...foreign.covered], [])
  assert.deepEqual(foreign.gaps, ['optical review R1 belongs to another requirement; not counted',
                                  'mission review R2 was started without an attested requirement; not counted'])
  // A review open at the conversation's last design work does not cover it, whoever started it.
  assert.deepEqual([...reviewCoverage([designReview('R1', 'optical', BASE_BASIS, 'S-first')], 'S-next', new Set(['R1']), { design: DESIGN }).covered], [])
  // Unbound: unchanged (this conversation's own rows, basis not needed).
  assert.deepEqual([...reviewCoverage([kitRow('R1', 'optical'), kitRow('R2', 'mission')], 'S-lead').covered], ['optical', 'mission'])
})

test('runtime: a lead bound to variant aspheric of a design whose baseline was reviewed twice gets the unreviewed scope named', async () => {
  const rows = [designReview('R1', 'optical'), designReview('R2', 'mission')]
  const f = deliveryRuntime({ status: () => statusOf(rows), options: { bindings: {
    bindingFor: id => (id === 'S-lead' ? { workspace: f.workspace, design: DESIGN, variant: 'aspheric', origin: 'user', bound_at: 'x', dir: join(f.workspace, 'designs/x/variants/aspheric') } : undefined),
  } } })
  await delegateThenWork(f)
  // This conversation opened its own reviews in the design's journal (so the Kit is asked), not finished yet.
  const team = join(f.workspace, '.os-optics/designs', DESIGN, 'team')
  mkdirSync(team, { recursive: true })
  writeFileSync(join(team, 'journal.jsonl'), ['optical', 'mission'].map((kind, i) => JSON.stringify({
    schema: 'os-optics-kit.team.event', schema_version: 1, type: 'review', action: 'start', id: `R${i + 3}`, kind, actor: { session: 'S-lead', root: 'S-lead', design: DESIGN, variant: 'aspheric' },
  })).join('\n') + '\n')
  const said = await stopTurn(f)
  assert.deepEqual(said.map(m => m.source.summary), ['Delivery check: unreviewed scope (optical, mission)'])
  assert.match(said[0]!.content[0]!.text, /optical review R1 reviewed solution main, not solution aspheric/)
  assert.match(said[0]!.content[0]!.text, /mission review R2 reviewed solution main, not solution aspheric/)
  assert.equal(f.starts.length, 0, 'no new dispatch: the scope is named')
  assert.equal(f.kitCalls[0]!.env.DSH_OSO_DESIGN_DIR, join(f.workspace, 'designs/x/variants/aspheric'))
  assert.deepEqual(await stopTurn(f), [], 'no retry')
})

// ---- P4.4: delivery marks the delivered node

const hex = (digit: string): string => digit.repeat(64)

test('delivery target (pure): the node the outcome lists, else the node that holds the delivered Project, else the Project to commit', () => {
  const outcome = (extra: Record<string, unknown>): unknown => ({ schema_version: 2, status: 'DELIVERED', ...extra })
  // Not delivered: nothing to mark.
  for (const doc of [null, 'x', {}, { status: 'PARTIAL' }, { status: 'FAILED', nodes: [{ id: 'abcdef12', branch: 'b', status: 'COMMITTED' }] }]) {
    assert.equal(deliveryTarget(doc, 'b', { head: 'abcdef12' }), undefined, JSON.stringify(doc))
  }
  // An outcome that names no Project: the solution's newest node (nothing says it holds another one).
  assert.deepEqual(deliveryTarget(outcome({}), 'b', { head: 'abcdef12' }), { node: 'abcdef12' })
  // A node the outcome itself names for this solution wins; pending and malformed ones do not count.
  const nodes = [{ id: '111111aa', branch: 'b', status: 'COMMITTED' }, { id: '222222bb', branch: null, status: 'COMMITTED' },
    { id: '333333cc', branch: 'other', status: 'COMMITTED' }, { id: null, branch: 'b', status: 'PENDING_KIT_NODE' }, { id: 'not a node', branch: 'b' }]
  assert.deepEqual(deliveryTarget(outcome({ nodes }), 'b', { head: 'abcdef12' }), { node: '222222bb' })
  // windows-and-kit-2: a node the outcome lists on another solution (committed with a one-off --branch) is the
  // delivered node; it is not discarded for the bound solution's newest node, or for a new commit.
  assert.deepEqual(deliveryTarget(outcome({ nodes: nodes.slice(2) }), 'b', { head: 'abcdef12' }), { node: '333333cc' })
  assert.deepEqual(deliveryTarget(outcome({ nodes: nodes.slice(2), project: { path: 'deliverable/project.json' } }), 'main', {}), { node: '333333cc' })
  // windows-and-kit-3: without a listed node the mark goes to the node that holds the delivered Project: the newest
  // node, an ancestor (one more change was tried after the delivered run), or another solution's newest node.
  const tree = { head: hex('1'), nodes: [{ id: hex('1'), hash: hex('a'), sha256: hex('5') }, { id: hex('2'), hash: hex('b'), sha256: hex('6') }, { id: hex('3'), hash: hex('c') }] }
  const delivered = (hash?: string, path: string | null = 'deliverable/project.json'): unknown =>
    outcome({ project: { ...(path === null ? {} : { path }), ...(hash === undefined ? {} : { hash }) } })
  assert.deepEqual(deliveryTarget(delivered(hex('a')), 'b', tree), { node: hex('1') })
  assert.deepEqual(deliveryTarget(delivered(`osc1:${hex('b').toUpperCase()}`), 'b', tree), { node: hex('2') }, 'a scheme prefix and case do not matter')
  assert.deepEqual(deliveryTarget(delivered(hex('c'), null), 'b', tree), { node: hex('3') })
  // No node holds it: the Project is committed with the mark; never the newest node, which holds another Project.
  assert.deepEqual(deliveryTarget(delivered(hex('d')), 'b', tree), { project: 'deliverable/project.json' })
  assert.equal(deliveryTarget(delivered(hex('d'), null), 'b', tree), undefined, 'nothing to commit, and the newest node is known to hold another Project')
  // The same bytes as a node's stored Project: that node, whatever the outcome says about hashes.
  assert.deepEqual(deliveryTarget(delivered(), 'b', { ...tree, sha256: hex('6') }), { node: hex('2') })
  assert.deepEqual(deliveryTarget(delivered('not a hash'), 'b', { ...tree, sha256: hex('6') }), { node: hex('2') })
  assert.deepEqual(deliveryTarget(delivered(), 'b', { ...tree, sha256: hex('7') }), { project: 'deliverable/project.json' })
  // Nothing can be compared (no hash, no readable file, or no node read): the Project is committed (the Kit answers
  // the newest node when it already records this state); with no Project named at all, the newest node.
  assert.deepEqual(deliveryTarget(delivered(), 'b', tree), { project: 'deliverable/project.json' })
  assert.deepEqual(deliveryTarget(delivered(hex('a')), 'b', { head: hex('1') }), { project: 'deliverable/project.json' })
  assert.deepEqual(deliveryTarget(delivered(hex('a'), null), 'b', { head: hex('1') }), { node: hex('1') })
  assert.deepEqual(deliveredProject(delivered(`OSC1:${hex('A')}`)), { path: 'deliverable/project.json', hash: hex('a') })
  assert.deepEqual(deliveredProject({ project: { path: '', hash: 'x' } }), {})
  // A deliverable that has no node: its Project is committed with the mark.
  assert.deepEqual(deliveryTarget(outcome({ project: { path: 'deliverable/project.json', hash: 'osc1:x' } }), 'b', {}), { project: 'deliverable/project.json' })
  assert.deepEqual(deliveryTarget(outcome({ project: { path: 'deliverable/project.json' } }), 'b', { head: 'garbage' }), { project: 'deliverable/project.json' })
  assert.equal(deliveryTarget(outcome({}), 'b', {}), undefined)
  assert.equal(deliveryTarget(outcome({}), 'b'), undefined)
  // An earlier Kit says so through its parser; any other refusal is a refusal.
  assert.equal(kitLacksCommand({ code: 'ValueError', message: "argument {commit,log}: invalid choice: 'mark' (choose from commit, log)" }), true)
  assert.equal(kitLacksCommand({ code: 'ValueError', message: 'unrecognized arguments: --mark delivery' }), true)
  assert.equal(kitLacksCommand({ code: 'NODE_NOT_FOUND', message: 'no node abcdef12: invalid choice' }), false)
  assert.equal(kitLacksCommand({ code: 'ValueError', message: 'invalid duration' }), false)
})

/**
 * A lead bound to solution `solution` of a requirement whose tree has `head` on that solution (and its working folder).
 * `legacy`: a binding stored before solutions (no solution named: the solution `main`, in `<folder>/main`).
 */
function boundDelivery(opts: { solution?: string; head?: string; legacy?: boolean; mode?: 'autonomous' | 'user-directed'; kit?: (args: readonly string[]) => KitRun } = {}) {
  const solution = opts.legacy === true ? 'main' : opts.solution ?? 'b2'
  let ws = ''
  const f = correctiveRuntime({
    mode: opts.mode ?? 'autonomous', kit: opts.kit ?? (() => ({ exit: 0, stdout: '{"status":"COMPLETED","marked":true}\n', stderr: '' })),
    options: { platform: 'linux', bindings: { bindingFor: (id: string) => (id === 'S-lead' ? {
      workspace: ws, design: DESIGN, ...(opts.legacy === true ? {} : { variant: solution }), origin: 'agent', bound_at: 'x', dir: join(ws, 'designs/lens-0123ab', solution),
    } satisfies DesignBinding : undefined) } },
  })
  ws = f.workspace
  const dir = join(ws, 'designs/lens-0123ab', solution)
  mkdirSync(join(dir, 'deliverable'), { recursive: true })
  if (opts.head !== undefined) {
    mkdirSync(join(ws, '.os-optics/designs', DESIGN, 'refs/heads'), { recursive: true })
    writeFileSync(join(ws, '.os-optics/designs', DESIGN, 'refs/heads', solution), `${opts.head}\n`)
  }
  const write = async (doc: Record<string, unknown>): Promise<void> => {
    writeFileSync(join(dir, 'deliverable/outcome.json'), JSON.stringify({ schema_version: 2, design: DESIGN, ...doc }))
    await call(f, 'S-lead', 'python scripts/outcome.py write --status DELIVERED', '{"status":"WRITTEN"}')
  }
  const marks = (): typeof f.kitCalls => f.kitCalls.filter(c => c.args[0] === 'node')
  const tree = join(ws, '.os-optics/designs', DESIGN)
  /** A node file as the Kit writes it (the members the delivery step reads). */
  const node = (id: string, project: { hash: string; sha256?: string }, parents: string[] = []): void => {
    mkdirSync(join(tree, 'nodes'), { recursive: true })
    writeFileSync(join(tree, 'nodes', `${id}.json`), JSON.stringify({ node_id: id, identity: { parents, project: { size: 1, sha256: hex('0'), ...project } } }))
  }
  /** Point a solution's branch at a node. */
  const ref = (name: string, id: string): void => {
    mkdirSync(join(tree, 'refs/heads'), { recursive: true })
    writeFileSync(join(tree, 'refs/heads', name), `${id}\n`)
  }
  return { f, dir, write, marks, node, ref, tree }
}

const DELIVERED = { status: 'DELIVERED', review: { status: 'NOT_REQUIRED' } }
const COMMIT = ['node', 'commit', 'deliverable/project.json', '--mark', 'delivery', '-m', 'Delivered']

test('runtime: an answer after a fix that no review saw names the finished reviews that judged the version before it, once', async () => {
  let changes = 0
  const row = (id: string, kind: string) => designReview(id, kind, { branch: 'b2', node: hex('a'), project_hash: 'osc1:a' }, 'S-lead', { commits_since_start: changes, project_changes_since_start: changes })
  const kit = (args: readonly string[]): KitRun => (args[1] === 'status' ? statusOf([row('R1', 'optical'), row('R2', 'mission')]) : { exit: 0, stdout: '{"status":"COMPLETED"}\n', stderr: '' })
  const { f, ref, tree, write } = boundDelivery({ head: hex('a'), kit })
  const reviews = (...stages: string[]) => {
    mkdirSync(join(tree, 'team'), { recursive: true })
    const actor = { session: 'S-lead', root: 'S-lead' }
    writeFileSync(join(tree, 'team/journal.jsonl'), [['R1', 'optical'], ['R2', 'mission']].flatMap(([id, kind]) => [
      event({ type: 'review', action: 'start', id, kind, actor }), ...stages.map(stage => event({ type: 'review', action: 'submit', id, stage }))]).join('\n'))
  }
  const asked = () => f.kitCalls.filter(c => c.args[1] === 'status').length
  const answers = async () => (await stopTurn(f)).map(m => m.content[0]!.text)
  // No finished review: nothing to compare, and nothing is asked.
  assert.deepEqual(await answers(), [])
  reviews('initial')
  assert.deepEqual(await answers(), [])
  assert.equal(asked(), 0)
  // Finished, and the design is the reviewed one: the Kit is asked once.
  reviews('initial', 'final')
  assert.deepEqual([await answers(), await answers()], [[], []])
  assert.equal(asked(), 1)
  // The lead corrects the design with a script that is no signal, and answers.
  changes = 1
  ref('b2', hex('b'))
  await call(f, 'S-lead', 'python3 scripts/evaluate.py project.json')
  const [notice, ...more] = await answers()
  assert.equal(more.length, 0)
  assert.match(notice!, /last: the newest version of the design.*\nUnreviewed: 1 design commit\(s\) after optical review R1; 1 design commit\(s\) after mission review R2\./)
  assert.match(notice!, /`os-optics-kit team review start optical` and `os-optics-kit team review start mission`/)
  assert.equal(f.starts.length, 0)
  assert.deepEqual(await answers(), [], 'once per version')
  // The next version, and an answer that says so itself; an outcome of the newest version is the review check's.
  ref('b2', hex('c'))
  answered(f, 'The corrected version has not been independently reviewed.')
  assert.deepEqual(await answers(), [])
  answered(f, 'Done.')
  assert.deepEqual(await answers(), [])
  ref('b2', hex('d'))
  await write({ status: 'DELIVERED', review: { status: 'NOT_REQUIRED' } })
  assert.deepEqual(await answers(), [])
})

test('windows-and-kit-3: the delivery mark goes to the node that holds the delivered Project, not to whatever node is newest', async () => {
  const b = boundDelivery()
  // The delivered state, then one more change the lead tried and rejected: the newest node is not what was delivered.
  b.node(hex('1'), { hash: hex('a') })
  b.node(hex('2'), { hash: hex('b') }, [hex('1')])
  b.ref('b2', hex('2'))
  writeFileSync(join(b.dir, 'deliverable/project.json'), '{"delivered":"a"}\n')
  await b.write({ ...DELIVERED, project: { path: 'deliverable/project.json', hash: `osc1:${hex('a')}` } })
  assert.deepEqual(b.marks().map(c => [c.args, c.cwd]), [[['node', 'mark', hex('1'), 'delivery'], b.f.workspace]])
  // The same outcome again: not marked twice.
  await b.write({ ...DELIVERED, project: { path: 'deliverable/project.json', hash: `osc1:${hex('a')}` }, summary: 'again' })
  assert.equal(b.marks().length, 1)
  // The lead revises the deliverable after a review and writes the outcome again: no node holds the revised Project,
  // so it is committed with the mark (before: `node mark` of the old node again, a no-op, and nothing recorded).
  writeFileSync(join(b.dir, 'deliverable/project.json'), '{"delivered":"c"}\n')
  await b.write({ ...DELIVERED, project: { path: 'deliverable/project.json', hash: `osc1:${hex('c')}` } })
  assert.deepEqual(b.marks().slice(1).map(c => [c.args, c.cwd]), [[COMMIT, b.dir]])
  assert.equal(b.marks()[1]!.env.DSH_OSO_DESIGN_VARIANT, 'b2', 'the commit lands on the bound solution')
  // The Kit made that node; the outcome written once more is the same delivery.
  b.node(hex('3'), { hash: hex('c') }, [hex('2')])
  b.ref('b2', hex('3'))
  await b.write({ ...DELIVERED, project: { path: 'deliverable/project.json', hash: `osc1:${hex('c')}` }, summary: 'again' })
  assert.equal(b.marks().length, 2)
  // An outcome without a hash: the delivered file's own bytes find the node that stores them.
  const bytes = '{"delivered":"d"}\n'
  writeFileSync(join(b.dir, 'deliverable/project.json'), bytes)
  b.node(hex('4'), { hash: hex('d'), sha256: createHash('sha256').update(bytes).digest('hex') }, [hex('3')])
  b.node(hex('5'), { hash: hex('e') }, [hex('4')])
  b.ref('b2', hex('5'))
  await b.write({ ...DELIVERED, project: { path: 'deliverable/project.json' } })
  assert.deepEqual(b.marks().at(-1)!.args, ['node', 'mark', hex('4'), 'delivery'])
})

test('windows-and-kit-3: an assistant that never commits: each delivered Project is committed once, a revised one again', async () => {
  const b = boundDelivery()
  writeFileSync(join(b.dir, 'deliverable/project.json'), '{"v":1}\n')
  await b.write({ ...DELIVERED, project: { path: 'deliverable/project.json', hash: hex('a') } })
  // The Kit's commit made the solution's first node.
  b.node(hex('1'), { hash: hex('a') })
  b.ref('b2', hex('1'))
  await b.write({ ...DELIVERED, project: { path: 'deliverable/project.json', hash: hex('a') }, summary: 'again' })
  assert.deepEqual(b.marks().map(c => c.args), [COMMIT])
  writeFileSync(join(b.dir, 'deliverable/project.json'), '{"v":2}\n')
  await b.write({ ...DELIVERED, project: { path: 'deliverable/project.json', hash: hex('b') } })
  assert.deepEqual(b.marks().map(c => c.args), [COMMIT, COMMIT], 'the revised deliverable is recorded, not skipped as already marked')
})

test('windows-and-kit-2: a binding stored before solutions: the node on the assistant\'s own branch is marked; no solution main with a duplicate node is made', async () => {
  // The tree an earlier Kit left: the assistant committed with --branch custom-asphere; HEAD names main, which has no node.
  const tree = (b: ReturnType<typeof boundDelivery>): void => {
    b.node(hex('1'), { hash: hex('a') })
    b.ref('custom-asphere', hex('1'))
    writeFileSync(join(b.tree, 'refs/HEAD'), 'ref: refs/heads/main\n')
    writeFileSync(join(b.dir, 'deliverable/project.json'), '{"delivered":"a"}\n')
  }
  // The outcome lists the node with its branch (`--node ID@custom-asphere`).
  const listed = boundDelivery({ legacy: true })
  tree(listed)
  await listed.write({ ...DELIVERED, project: { path: 'deliverable/project.json', hash: hex('a') }, nodes: [{ id: hex('1'), branch: 'custom-asphere', status: 'COMMITTED' }] })
  assert.deepEqual(listed.marks().map(c => c.args), [['node', 'mark', hex('1'), 'delivery']])
  // The outcome lists no node: the node of the other branch that holds the delivered Project is found.
  const found = boundDelivery({ legacy: true })
  tree(found)
  await found.write({ ...DELIVERED, project: { path: 'deliverable/project.json', hash: hex('a') } })
  assert.deepEqual(found.marks().map(c => c.args), [['node', 'mark', hex('1'), 'delivery']])
  assert.equal(existsSync(join(found.tree, 'refs/heads/main')), false)
  // Every Kit call of that conversation names the solution the Host shows.
  assert.deepEqual([found.marks()[0]!.env.DSH_OSO_DESIGN_ID, found.marks()[0]!.env.DSH_OSO_DESIGN_VARIANT], [DESIGN, 'main'])
  // A new binding whose assistant committed with a one-off --branch: the same (no "Delivered" child on its own solution).
  const oneOff = boundDelivery({ solution: 's1' })
  tree(oneOff)
  await oneOff.write({ ...DELIVERED, project: { path: 'deliverable/project.json', hash: hex('a') } })
  assert.deepEqual(oneOff.marks().map(c => c.args), [['node', 'mark', hex('1'), 'delivery']])
  // A deliverable no node holds is committed to the bound solution, which is `main` for this binding.
  const fresh = boundDelivery({ legacy: true })
  tree(fresh)
  await fresh.write({ ...DELIVERED, project: { path: 'deliverable/project.json', hash: hex('f') } })
  assert.deepEqual(fresh.marks().map(c => [c.args, c.cwd, c.env.DSH_OSO_DESIGN_VARIANT]), [[COMMIT, fresh.dir, 'main']])
})

test('windows-and-kit-2/3: a failure of the delivery step never holds or repeats the delivery; a damaged tree is read as far as it goes', async () => {
  const warnings: string[] = []
  let fail = true
  const b = boundDelivery({ kit: () => (fail ? { exit: 4, stdout: '', stderr: '{"error": {"code": "LOCK_TIMEOUT", "message": "the tree is locked"}}\n' }
    : { exit: 0, stdout: '{"status":"COMPLETED"}\n', stderr: '' }) })
  ;(b.f.ctx as { logger?: unknown }).logger = { warn: (m: string) => warnings.push(m), info: () => {} }
  // Damaged files on the way: a node that is not JSON, a ref that is not a node id, a folder where the Project should be.
  b.node(hex('2'), { hash: hex('b') }, [hex('1')])
  mkdirSync(join(b.tree, 'nodes'), { recursive: true })
  writeFileSync(join(b.tree, 'nodes', `${hex('1')}.json`), '{not json')
  b.ref('b2', hex('2'))
  b.ref('other', 'not a node')
  mkdirSync(join(b.dir, 'deliverable/project.json'))
  // The outcome call returns although the Kit refused; the failure is logged once.
  await b.write({ ...DELIVERED, project: { path: 'deliverable/project.json', hash: hex('b') } })
  assert.deepEqual(b.marks().map(c => c.args), [['node', 'mark', hex('2'), 'delivery']])
  assert.equal(warnings.filter(m => /could not mark the delivery/.test(m)).length, 1)
  // The review check of the same outcome is not disturbed, and the next outcome tries the mark once more.
  fail = false
  await b.write({ ...DELIVERED, project: { path: 'deliverable/project.json', hash: hex('b') }, summary: 'again' })
  await b.write({ ...DELIVERED, project: { path: 'deliverable/project.json', hash: hex('b') }, summary: 'and again' })
  assert.equal(b.marks().length, 2, 'tried again once, then done')
})

test('P4.4 runtime: a DELIVERED outcome of a bound solution marks its newest node as the delivery, once, as the lead would', async () => {
  const b = boundDelivery({ head: 'abcdef12' })
  // Not delivered: no mark.
  await b.write({ status: 'PARTIAL', review: { status: 'NOT_REQUIRED' } })
  assert.deepEqual(b.marks(), [])
  await b.write({ status: 'DELIVERED', review: { status: 'NOT_REQUIRED' } })
  assert.deepEqual(b.marks().map(c => c.args), [['node', 'mark', 'abcdef12', 'delivery']])
  const made = b.marks()[0]!
  assert.equal(made.cwd, b.f.workspace)
  assert.deepEqual([made.env.DSH_SESSION_ID, made.env.DSH_OSO_ROOT_SESSION_ID, made.env.DSH_OSO_DESIGN_ID, made.env.DSH_OSO_DESIGN_VARIANT, made.env.DSH_OSO_DESIGN_DIR],
    ['S-lead', 'S-lead', DESIGN, 'b2', b.dir])
  // The same delivery written again: not marked twice. A later node delivered: marked.
  await b.write({ status: 'DELIVERED', review: { status: 'NOT_REQUIRED' }, summary: 'again' })
  assert.equal(b.marks().length, 1)
  writeFileSync(join(b.f.workspace, '.os-optics/designs', DESIGN, 'refs/heads/b2'), '123456ab\n')
  await b.write({ status: 'DELIVERED', review: { status: 'NOT_REQUIRED' } })
  assert.deepEqual(b.marks().map(c => c.args[2]), ['abcdef12', '123456ab'])
  // A helper's outcome write is not the conversation's delivery.
  b.f.agents.set('S-c', { id: 'S-c', status: 'running', session: { header: { id: 'S-c', origin: 'subagent', parentSession: 'S-lead' } }, ctx: {} })
  writeFileSync(join(b.f.workspace, '.os-optics/designs', DESIGN, 'refs/heads/b2'), 'fedcba98\n')
  await call(b.f, 'S-c', 'python scripts/outcome.py write --status DELIVERED', '{"status":"WRITTEN"}')
  assert.equal(b.marks().length, 2)
})

test('P4.4 runtime: in User-Directed mode too; a deliverable without a node is committed with the mark; an unbound conversation marks nothing', async () => {
  const b = boundDelivery({ mode: 'user-directed' })
  await b.write({ status: 'DELIVERED', project: { path: 'deliverable/project.json', hash: 'osc1:x' }, review: { status: 'NOT_REQUIRED' } })
  assert.deepEqual(b.marks().map(c => [c.args, c.cwd]), [[['node', 'commit', 'deliverable/project.json', '--mark', 'delivery', '-m', 'Delivered'], b.dir]])
  // Neither a node nor a Project: nothing to mark.
  const bare = boundDelivery()
  await bare.write({ status: 'DELIVERED', review: { status: 'NOT_REQUIRED' } })
  assert.deepEqual(bare.marks(), [])
  // Unbound (the workspace-wide records): as before, no mark.
  const unbound = correctiveRuntime({ options: { platform: 'linux' } })
  mkdirSync(join(unbound.workspace, 'deliverable'))
  writeFileSync(join(unbound.workspace, 'deliverable/outcome.json'), JSON.stringify({ schema_version: 2, status: 'DELIVERED', review: { status: 'NOT_REQUIRED' } }))
  await call(unbound, 'S-lead', 'python scripts/outcome.py write --status DELIVERED', '{"status":"WRITTEN"}')
  assert.deepEqual(unbound.kitCalls.filter(c => c.args[0] === 'node'), [])
})

test('P4.4 runtime: a Kit without the mark command is tolerated (no error, not asked again); another failure is logged and tried at the next outcome', async () => {
  const warnings: string[] = []
  const infos: string[] = []
  const logged = (b: ReturnType<typeof boundDelivery>): void => {
    (b.f.ctx as { logger?: unknown }).logger = { warn: (m: string) => warnings.push(m), info: (m: string) => infos.push(m) }
  }
  const earlier = boundDelivery({ head: 'abcdef12', kit: () => ({ exit: 4, stdout: '',
    stderr: '{"error": {"code": "ValueError", "message": "argument {commit,log,show,diff,checkout,ref,gc,layout,schema}: invalid choice: \'mark\' (choose from commit, log, show)"}}\n' }) })
  logged(earlier)
  await earlier.write({ status: 'DELIVERED', review: { status: 'NOT_REQUIRED' } })
  await earlier.write({ status: 'DELIVERED', review: { status: 'NOT_REQUIRED' }, summary: 'again' })
  assert.equal(earlier.marks().length, 1, 'asked once')
  assert.deepEqual(warnings, [])
  assert.ok(infos.some(m => /this Kit has no delivery mark \(node abcdef12 of requirement/.test(m)), infos.join('\n'))
  // The review check of that outcome is not disturbed by the mark.
  await earlier.write({ status: 'DELIVERED', review: { status: 'UNREVIEWED', unreviewed_scope: ['no optical review'] } })
  assert.deepEqual((await step(earlier.f, 'S-lead')).map(m => m.source.kind), [REVIEW_CHECK_KIND])
  // A real failure: logged, and the next outcome tries again.
  let fail = true
  const flaky = boundDelivery({ head: 'abcdef12', kit: () => (fail
    ? { exit: 4, stdout: '', stderr: '{"error": {"code": "LOCK_TIMEOUT", "message": "the tree is locked"}}\n' }
    : { exit: 0, stdout: '{"status":"COMPLETED"}\n', stderr: '' }) })
  logged(flaky)
  await flaky.write({ status: 'DELIVERED', review: { status: 'NOT_REQUIRED' } })
  assert.ok(warnings.some(m => /could not mark the delivery of requirement .*solution b2 \(node abcdef12\)/.test(m)), warnings.join('\n'))
  fail = false
  await flaky.write({ status: 'DELIVERED', review: { status: 'NOT_REQUIRED' }, summary: 'again' })
  assert.equal(flaky.marks().length, 2)
  assert.ok(infos.some(m => /marked node abcdef12/.test(m)))
})

function trialFor(params: object) {
  return readTrial({ [FAREMA_ENV]: JSON.stringify(params) })!
}

function trialKit(sha256: string): (args: readonly string[]) => KitRun {
  return args => {
    const id = args[3] === 'mission' ? 'R2' : 'R1'
    const prompt = 'Read .os-optics/team/reviews/' + id + '/brief-initial.md and follow it.'
    const data = { status: 'COMPLETED', active: true, farema: { sha256 }, id, prompt }
    return { exit: 0, stdout: JSON.stringify(data) + '\n', stderr: '' }
  }
}

test('FAREMA delivery only commissions enabled reviews, after a Kit handshake with the same assignment', async () => {
  for (const params of [{ optical_review: false }, { mission_review: 'off' }, { mission_review: 'full_history' },
    { optical_review: false, mission_review: 'off' }]) {
    const trial = trialFor(params)
    const f = deliveryRuntime({ options: { trial, platform: 'linux' }, kit: trialKit(trial.sha256) })
    await delegateThenWork(f)
    await stopTurn(f)
    const enabled = [params.optical_review !== false && 'optical', params.mission_review !== 'off' && 'mission'].filter(Boolean)
    assert.deepEqual(f.kitCalls.filter(c => c.args[1] === 'review').map(c => c.args[3]), enabled)
    assert.equal(f.starts.length, enabled.length)
    if (enabled.length === 0) assert.equal(f.kitCalls.length, 0)
    else assert.deepEqual(f.kitCalls[0]!.args, ['mode', 'farema'])
    for (const call of f.kitCalls) {
      assert.deepEqual(JSON.parse(call.env[FAREMA_ENV]!), trial.requested)
      assert.equal(call.env[FAREMA_ENV], call.env[SHELL_TRIAL])
    }
  }
})

test('FAREMA mismatched Kit does not get to open a journal or start a reviewer', async () => {
  const f = deliveryRuntime({ options: { trial: trialFor({}), platform: 'linux' }, kit: trialKit('different') })
  await delegateThenWork(f)
  const notices = await stopTurn(f)
  assert.equal(f.starts.length, 0)
  assert.deepEqual(f.kitCalls.map(c => c.args), [['mode', 'farema']])
  assert.match(JSON.stringify(notices), /FAREMA/)
})

test('FAREMA host guard off never steers, wakes or starts a helper, and still observes design work', async () => {
  for (const params of [{ host_guard: false }, { team_arch: 'off' }, { team_arch: 'conventional_ma' }]) {
    const f = correctiveRuntime({ options: { trial: trialFor(params) } })
    for (const branch of ['a', 'b', 'c', 'd']) {
      await call(f, 'S-lead', 'os-optics-kit node commit --branch ' + branch)
      assert.deepEqual(await step(f, 'S-lead'), [])
    }
    await call(f, 'S-lead', 'os-optics-kit optimize s', '{"outcome":"FAIL"}')
    assert.equal(f.observer.reviewExpected('S-lead'), true)
    assert.deepEqual(await stopTurn(f), [])
    assert.equal(f.starts.length, 0)
    assert.equal(f.kitCalls.length, 0)
  }
})

test('FAREMA optical ablation suppresses the corrective path independently of mission review', async () => {
  const f = correctiveRuntime({ options: { trial: trialFor({ optical_review: false }) } })
  assert.deepEqual(await ignoreCheckpoint(f), [])
  assert.equal(f.kitCalls.length, 0)
  assert.equal(f.starts.length, 0)
  const signal: Signal = { kind: 'routes', detail: 'branch' }
  assert.doesNotMatch(checkpointText(signal, { helpers: 0, reviews: 0, team: false }, ['mission']), /start optical/)
  assert.doesNotMatch(reviewCheckText({ review: { status: 'PARTIAL' } }, 'id', ['optical'])!, /mission/)
  assert.equal(reviewCheckText({ review: { status: 'PARTIAL' } }, 'id', []), undefined)
})

test('FAREMA isolation, host reminders and task continuity are separate dispatch decisions', () => {
  assert.equal(guard({ binding: review, tool: 'subagent_fork', hostGuard: false }).kind, 'deny')
  assert.equal(guard({ binding: review, tool: 'subagent_fork', roleIsolation: false }).kind, 'allow')
  assert.equal(guard({ binding: task, bound: [helper({ ended: true })], taskPersistence: false, hostGuard: false }).kind, 'deny')
  assert.equal(guard({ binding: task, bound: [helper({ ended: true })], taskPersistence: true }).kind, 'allow')
  const rows = reviewCoverage([], 'S-lead', new Set(), undefined, ['mission'])
  assert.equal(rows.covered.size, 0)
  assert.doesNotMatch(JSON.stringify(rows.gaps), /optical/)
})

test('FAREMA notices omit disabled reviews and respect completed work', () => {
  const signal: Signal = { kind: 'routes', detail: 'branch' }
  assert.doesNotMatch(correctiveText(signal, { name: 'staff', review: 'R1' }, false), /mission/)
  const partial = reviewCheckText({ review: { status: 'PARTIAL' } }, 'id', ['mission'])!
  assert.match(partial, /only consider the enabled review if it is still missing/i)
  assert.doesNotMatch(partial, /optical/)
})

test('FAREMA initial reviewer history access follows the assigned kind and timing', async () => {
  for (const [kind, shared, full, expected] of [
    ['optical', false, false, 'deny'], ['optical', true, false, 'allow'],
    ['mission', false, false, 'deny'], ['mission', true, false, 'deny'], ['mission', false, true, 'allow'],
  ] as const) {
    const trial = trialFor({ optical_review: kind === 'optical', role_isolation: !shared,
      mission_review: kind === 'optical' ? 'off' : full ? 'full_history' : 'staged' })
    const f = deliveryRuntime({ options: { trial, platform: 'linux' }, kit: trialKit(trial.sha256) })
    await delegateThenWork(f)
    await stopTurn(f)
    assert.equal(f.starts.length, 1)
    const team = join(f.workspace, '.os-optics/team')
    mkdirSync(team, { recursive: true })
    writeFileSync(join(team, 'journal.jsonl'), JSON.stringify({
      schema: 'os-optics-kit.team.event', schema_version: 1, type: 'review', action: 'start',
      id: kind === 'mission' ? 'R2' : 'R1', kind, actor: { session: 'S-lead', root: 'S-lead' },
    }) + '\n')
    f.agents.set('S-review', { id: 'S-review', status: 'running', session: { header: {
      id: 'S-review', origin: 'subagent', parentSession: 'S-lead', agentPreset: STAFF_PRESET,
    } }, ctx: {} })
    const decision = await f.observer.beforeCall({ agent: f.agents.get('S-review'), name: 'bash',
      arguments: { command: 'os-optics-kit team status' } })
    assert.equal(decision.kind, expected, JSON.stringify(trial.effective))
  }
})

test('a Kit call that is stopped for taking too long says so', async () => {
  const run = (code: string, timeoutMs: number, maxBuffer?: number) => boundedProcess(timeoutMs, maxBuffer)(process.execPath, ['-e', code], { cwd: process.cwd(), env: process.env })
  const late = await run('process.stderr.write("warming up"); setTimeout(() => {}, 60_000)', 1_000)
  assert.notEqual(late.exit, 0)
  assert.equal(late.stderr.split('\n').at(-1), 'it took longer than 1 s and was stopped')
  // Neither its own exit nor too much output is taken for a time limit.
  assert.deepEqual(await run('process.stderr.write("no"); process.exitCode = 4', 60_000), { exit: 4, stdout: '', stderr: 'no' })
  assert.ok(!(await run('process.stdout.write("x".repeat(100)); setTimeout(() => {}, 60_000)', 60_000, 10)).stderr.includes('longer'))
})
