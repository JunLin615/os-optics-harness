import { test } from 'node:test'
import assert from 'node:assert/strict'
import { classify, isStrategyDecision, storedShellCalls, withoutHelp } from '../../src/team-observer.ts'
import { verdictOf } from '../../src/verdict-exit.ts'
import { bothWays, renderedText, type Finished } from '../support/shell-results.ts'

/** The Engine's summary: indented, `execution` early and `exit_contract` last (shortened; `pad` stands for the rest). */
const engine = (complete = true, contract = 'requirements', pad = ''): string => `${JSON.stringify({
  execution: { outcome: complete ? 'COMPLETED' : 'PARTIAL', complete }, requirements: { declared: true, met: [], unmet: ['t'] },
  status: 'FAIL', outcome: { note: pad }, targets: [{ target_id: 't', assessment: 'UNMET' }], exit_contract: contract }, null, 2)}\n`
/** The Kit's compact documents. */
const kit = (status: string, more: object = {}): string => `${JSON.stringify({ status, out: 'o', best: null, ...more })}\n`
const committed = (branch: string) => ({ commit: { node_id: '4ba9', branch, created: true } })
const RUN = 'os-optics project run p.json --out-dir r'
const OPTIMIZE = 'os-optics-kit optimize s.json --out o'

/** The signal kind and solutions of a call, the same live and after a restart. */
function classified(done: Finished, seen: string[] = []): { kind?: string; branches: string[] } {
  const [live, stored] = bothWays(done).map((call) => {
    assert.equal(call.ok, done.exit === 0, done.command)
    assert.equal(isStrategyDecision(call), false)
    return classify(call, new Set(seen))
  })
  assert.deepEqual(stored, live, `${done.command}: a restart changes the answer`)
  return { ...(live!.signal === undefined ? {} : { kind: live!.signal.kind }), branches: live!.branches }
}

test('a finished calculation that missed its requirement gives the signal of its command, live and after a restart', () => {
  const cases: [Finished, string][] = [
    [{ command: OPTIMIZE, exit: 1, stdout: kit('NO_FEASIBLE') }, 'unmet-after-optimisation'],
    // It stopped early with a feasible design: design work, but no requirement was left unmet.
    [{ command: OPTIMIZE, exit: 2, stdout: kit('STOPPED') }, 'criteria'],
    [{ command: 'os-optics-kit sweep s.json --base p.json --out o', exit: 1, stdout: kit('NO_FEASIBLE') }, 'unmet-after-optimisation'],
    [{ command: 'os-optics-kit study run o --resume', exit: 1, stdout: kit('NO_FEASIBLE') }, 'criteria'],
    [{ command: 'os-optics-kit architecture a.json --out o', exit: 1, stdout: kit('NO_FEASIBLE') }, 'criteria'],
    [{ command: 'os-optics-kit tolerance t.json --base p.json --out o', exit: 1, stdout: kit('NO_FEASIBLE') }, 'manufacturing'],
    [{ command: 'os-optics-kit dfx check p.json --out o --fail-on fail', exit: 1, stdout: kit('GATED') }, 'manufacturing'],
    [{ command: RUN, exit: 1, stdout: engine() }, 'engine'],
    [{ command: RUN, exit: 2, stdout: engine() }, 'engine'],
    [{ command: 'python -m os_optics project evaluate p.json --outputs requirements', exit: 1, stdout: engine() }, 'engine'],
    // With diagnostics on stderr.
    [{ command: RUN, exit: 1, stdout: engine(), stderr: 'tracing 100 %\n' }, 'engine'],
    // A long result: its middle is cut in the store; a longer one lost its beginning already in the shell.
    [{ command: RUN, exit: 1, stdout: engine(true, 'requirements', 'x,"{ '.repeat(10_000)) }, 'engine'],
    [{ command: RUN, exit: 1, stdout: engine(), stderr: 'x'.repeat(50_000) }, 'engine'],
    [{ command: RUN, exit: 1, stdout: engine(true, 'requirements', 'x,"{ '.repeat(40_000)) }, 'engine'],
    [{ command: OPTIMIZE, exit: 1, stdout: kit('NO_FEASIBLE', { closest: 'x'.repeat(50_000) }) }, 'unmet-after-optimisation'],
    // Lines whose exit code and output are still the calculation's.
    [{ command: `cd work && ${RUN}`, exit: 1, stdout: engine() }, 'engine'],
    [{ command: `# try it\nexport A=1; timeout -k 5 600 ${RUN} 2>&1;`, exit: 1, stdout: engine() }, 'engine'],
    [{ command: `python make.py > p.json || exit 1; ${RUN}`, exit: 1, stdout: engine() }, 'engine'],
    [{ command: `cat > s.json <<'EOF'\n{"a": "it's; x | y"}\nEOF\n${OPTIMIZE.replace(' --out', ' \\\n  --out')}`, exit: 1, stdout: kit('NO_FEASIBLE') }, 'unmet-after-optimisation'],
    [{ command: `# Let's try it\n${RUN}`, exit: 1, stdout: engine() }, 'engine'],
    // An earlier command printed something before the document (also when the runtime cut the text after or inside it).
    [{ command: `python make.py && ${RUN}`, exit: 1, stdout: `wrote p.json\n${engine()}` }, 'engine'],
    [{ command: `python make.py && ${OPTIMIZE}`, exit: 1, stdout: `wrote s.json\n${kit('NO_FEASIBLE')}` }, 'unmet-after-optimisation'],
    [{ command: `python make.py && ${OPTIMIZE}`, exit: 1, stdout: `${'x\n'.repeat(25_000)}${kit('NO_FEASIBLE')}` }, 'unmet-after-optimisation'],
    [{ command: `python make.py && ${OPTIMIZE}`, exit: 1, stdout: `wrote s.json\n${kit('NO_FEASIBLE', { closest: 'x'.repeat(50_000) })}` }, 'unmet-after-optimisation'],
  ]
  for (const [done, kind] of cases) assert.deepEqual(classified(done), { kind, branches: [] }, `${done.command} ${done.exit}`)
  // A line that hides the exit code still shows the unmet requirement.
  assert.equal(classified({ command: `${OPTIMIZE} || true`, exit: 0, stdout: kit('NO_FEASIBLE') }).kind, 'unmet-after-optimisation')
})

test('a failed call never counts: refusals, crashes, incomplete runs, and an exit code or document of something else', () => {
  const both = engine() + engine()
  const cases: Finished[] = [
    // Not an exit code of a verdict, or not the one that goes with the document.
    { command: RUN, exit: 3, stdout: engine(false) },
    { command: RUN, exit: 130, stdout: engine() },
    { command: OPTIMIZE, exit: 4, stdout: '', stderr: '{"error":{"code":"SPEC_INVALID"}}\n' },
    { command: OPTIMIZE, exit: 2, stdout: kit('NO_FEASIBLE') },
    { command: OPTIMIZE, exit: 1, stdout: kit('STOPPED') },
    { command: OPTIMIZE, exit: 1, stdout: kit('constructor') },
    // A crash or a refusal with exit 1 or 2, and a run that did not complete under another status contract.
    { command: RUN, exit: 1, stdout: '', stderr: 'Traceback (most recent call last):\nImportError: x\n' },
    { command: RUN, exit: 2, stdout: 'usage: os-optics project run\n' },
    { command: RUN, exit: 1, stdout: '{"status": "ERROR", "problems": []}\n' },
    { command: `${RUN} --status-contract execution`, exit: 1, stdout: engine(false, 'execution') },
    { command: `${RUN} --status-contract execution`, exit: 1, stdout: engine(false, 'execution', 'x'.repeat(100_000)) },
    { command: RUN, exit: 1, stdout: `${engine()}Segmentation fault\n` },
    { command: OPTIMIZE, exit: 1, stdout: `${kit('NO_FEASIBLE')}Segmentation fault\n` },
    { command: `python make.py && ${OPTIMIZE}`, exit: 1, stdout: 'wrote s.json\n', stderr: 'Traceback\n' },
    // A document on stderr only.
    { command: RUN, exit: 1, stdout: '', stderr: engine() },
    // Another command's document or exit code.
    { command: 'os-optics-kit sensitivity s.json --out o', exit: 2, stdout: kit('INCOMPLETE') },
    { command: 'os-optics-kit node status', exit: 1, stdout: kit('NO_FEASIBLE') },
    { command: 'os-optics results show r', exit: 1, stdout: engine() },
    { command: OPTIMIZE, exit: 1, stdout: engine() },
    { command: RUN, exit: 1, stdout: kit('NO_FEASIBLE') },
    { command: `set -o pipefail; ${RUN} | tee log`, exit: 1, stdout: engine() },
    { command: `${RUN}; false`, exit: 1, stdout: engine() },
    { command: `${OPTIMIZE} && os-optics-kit node commit p.json --branch b`, exit: 1, stdout: kit('NO_FEASIBLE') },
    { command: `${RUN} & wait`, exit: 1, stdout: engine() },
    { command: `sleep 1 & ${RUN}`, exit: 1, stdout: engine() },
    { command: `! ${RUN}`, exit: 1, stdout: engine() },
    { command: `cat r/old.json; ${RUN}`, exit: 1, stdout: engine() },
    { command: `cat r/old.json | tee x; ${RUN}`, exit: 1, stdout: engine() },
    { command: `${RUN}; ${RUN}`, exit: 1, stdout: both },
    { command: `${RUN} | tail -n 40; ${RUN}`, exit: 1, stdout: engine() },
    { command: `grep "${RUN}" notes`, exit: 1, stdout: engine() },
    { command: `${RUN} ${'a '.repeat(80)}; false`, exit: 1, stdout: engine() },
  ]
  for (const done of cases) assert.deepEqual(classified(done, ['a']), { branches: [] }, `${done.command.slice(0, 120)} ${done.exit}`)
})

test('a missed requirement counts the named solution only when the command committed to it', () => {
  const best = `${OPTIMIZE} --commit-best --branch b2`
  assert.deepEqual(classified({ command: best, exit: 1, stdout: kit('NO_FEASIBLE', { commit: { skipped: 'NO_FEASIBLE' } }) }, ['s1']),
    { kind: 'unmet-after-optimisation', branches: [] })
  assert.deepEqual(classified({ command: best, exit: 2, stdout: kit('STOPPED', { commit: { error: { code: 'X' } } }) }, ['s1']), { kind: 'criteria', branches: [] })
  assert.deepEqual(classified({ command: best, exit: 2, stdout: kit('STOPPED', committed('b2')) }, ['s1']), { kind: 'routes', branches: ['b2'] })
  assert.deepEqual(classified({ command: 'os-optics-kit architecture a.json --out o --branch b3', exit: 1, stdout: kit('NO_FEASIBLE', committed('b3')) }, ['s1']),
    { kind: 'routes', branches: ['b3'] })
})

test('after a restart a killed call is a failed one, as it was live', () => {
  const [call] = storedShellCalls([
    { type: 'tool/call', data: { name: 'bash', callId: 'c', arguments: { command: RUN } } },
    { type: 'tool/result', surfaceOp: 'append', data: { message: { toolCallId: 'c', isError: false,
      content: [{ type: 'text', text: `${renderedText({ command: RUN, exit: 0, stdout: 'x\n' })}[killed by signal: SIGKILL]` }] } } },
  ])
  assert.equal(call!.ok, false)
  assert.deepEqual(classify(call!, new Set()), { branches: [] })
})

test('PowerShell: the program that decides the exit code is found in the commands of Windows agents, and 1 stands for every failure', () => {
  const pwsh = (command: string, exit: number, stdout: string) => ({ tool: 'pwsh', command, exit, stdout })
  const optimize = `& "C:\\OS Optics\\bin\\os-optics-kit.cmd" optimize s.json --out o`
  const spec = `@'\n{"note": "it's; | x"}\n'@ | Set-Content -Encoding ascii s.json`
  const cases: [Finished, string][] = [
    [pwsh(optimize, 1, kit('NO_FEASIBLE')), 'unmet-after-optimisation'],
    // The Kit ended with 2.
    [pwsh(optimize, 1, kit('STOPPED')), 'criteria'],
    [pwsh(`${optimize}; exit $LASTEXITCODE`, 2, kit('STOPPED')), 'criteria'],
    [pwsh(`${spec}\n${optimize}`, 1, kit('NO_FEASIBLE')), 'unmet-after-optimisation'],
    [pwsh(`Set-Location C:\\work\\; if ($?) { ${RUN} }`, 1, engine()), 'engine'],
    [pwsh("os-optics project run p.json `\r\n  --out-dir 'C:\\runs\\'", 1, engine()), 'engine'],
    [pwsh("$s = Get-Content s.json -Raw | ConvertFrom-Json; $s.n = 3; $s | ConvertTo-Json | Set-Content s.json; os-optics-kit.exe optimize s.json", 1, kit('NO_FEASIBLE')), 'unmet-after-optimisation'],
    [pwsh(`$env:PYTHONUTF8 = '1'; $py = 'C:\\v\\python.exe'; & $py -m os_optics project run p.json | Tee-Object run.log`, 1, engine()), 'engine'],
    [pwsh(`${RUN} | Out-File old.log; ${RUN}`, 1, engine()), 'engine'],
  ]
  for (const [done, kind] of cases) assert.deepEqual(classified(done), { kind, branches: [] }, `${done.command} ${done.exit}`)
  for (const done of [pwsh(`${RUN}; Get-Item none`, 1, engine()), pwsh(`Get-Content old.json; ${RUN}`, 1, engine()), pwsh(`${RUN}; ${RUN}`, 1, engine()), pwsh(`${RUN} | python x.py`, 1, engine()), pwsh(`$old = ${RUN}; $old; ${RUN}`, 1, engine()),
    pwsh(`foreach ($i in 1..2) { ${RUN} }`, 1, engine()), pwsh(`${RUN} &\n${RUN}`, 1, engine()), pwsh(optimize, 1, ''), pwsh(optimize, 4, kit('NO_FEASIBLE')), pwsh(`Write-Output '${RUN}'`, 1, engine())]) {
    assert.deepEqual(classified(done, ['a']), { branches: [] }, `${done.command} ${done.exit}`)
  }
})

test('PowerShell: a long loop and deep nesting are read in a moment', () => {
  const started = performance.now()
  for (const body of ['a;'.repeat(60), 'a;'.repeat(3000)]) {
    const line = `foreach ($a in 1..32) { foreach ($b in 1..32) { ${body} } }; ${RUN}`
    assert.notEqual(verdictOf(line, 1, engine(), true), undefined)
    assert.match(withoutHelp(line, 'pwsh'), /os-optics project run/)
  }
  assert.doesNotThrow(() => withoutHelp('"$('.repeat(8000), 'pwsh'))
  assert.ok(performance.now() - started < 10_000)
})

test('a run after a Kit record on the same line counts, also when it missed its targets', () => {
  const record = '{"status":"COMMITTED","node_id":"4ba9"}\n'
  for (const [tool, command] of [['bash', `os-optics-kit node commit p.json -m x && ${RUN}`], ['pwsh', `os-optics-kit node commit p.json -m x; if ($?) { ${RUN} }`]] as const) {
    assert.deepEqual(classified({ tool, command, exit: 1, stdout: record + engine() }), { kind: 'engine', branches: [] }, command)
    // The run printed nothing: it failed.
    assert.deepEqual(classified({ tool, command, exit: 1, stdout: record }), { branches: [] }, command)
  }
  assert.deepEqual(classified({ command: `os-optics-kit node show HEAD; ${RUN}`, exit: 1, stdout: engine() }), { branches: [] }, 'a shown node may hold such a document')
})

test('a program that PowerShell cut at `Select-Object -First N` did its work (exit 1, all N lines, no error)', () => {
  const lines = (n: number): string => Array.from({ length: n }, (_, i) => `line ${i}\r\n`).join('')
  const evaluate = 'os-optics project evaluate p.json'
  const cut = [
    { command: `${evaluate} | Select-Object -First 5`, exit: 1, stdout: lines(5) },
    { command: `$env:X = '1'; & 'C:\\Program Files\\OS\\os-optics.cmd' project evaluate p.json | select -first 5`, exit: 1, stdout: lines(5) },
    { command: `python -m os_optics project evaluate p.json | Out-String -Stream | Select-Object -First:5`, exit: 1, stdout: lines(5), stderr: 'progress 3/4\n' },
  ]
  // Records name the tool. Older ones may not.
  const only = [{ tool: 'pwsh', command: `@'\nit's "\n'@ | Set-Content a.md\n${evaluate} | Where-Object { $_ -ne '' } | Select-Object -First 5`, exit: 1, stdout: lines(5) },
    { tool: 'pwsh', command: `if ($?) { ${evaluate} --out 'C:\\r\\' | select -First 5 }`, exit: 1, stdout: lines(5) }]
  for (const done of [...cut, ...cut.map(each => ({ ...each, tool: 'pwsh' })), ...only]) {
    for (const call of bothWays(done)) {
      assert.equal(call.ok, true, done.command)
      assert.equal(classify(call, new Set()).signal?.kind, 'engine', done.command)
    }
  }
  const failed = [
    { command: `${evaluate} | Select-Object -First 5`, exit: 1, stdout: lines(4) },
    { command: `${evaluate} | Select-Object -First 5`, exit: 1, stdout: '' },
    { command: `${evaluate} | Select-Object -First 5`, exit: 1, stdout: lines(5), stderr: '{"error": {"code": "X"}}\n' },
    { command: `${evaluate} | Select-Object -First 5`, exit: 4, stdout: lines(5) },
    { command: `${evaluate} 2>&1 | Select-Object -First 5`, exit: 1, stdout: lines(5) },
    { command: `${evaluate} | Select-Object -Last 5`, exit: 1, stdout: lines(5) },
    { command: `${evaluate}; Get-ChildItem | Select-Object -First 5`, exit: 1, stdout: lines(5) },
    { command: `${evaluate} | Select-Object -First 5; Get-Item nothing`, exit: 1, stdout: lines(5) },
    { command: `Get-ChildItem | Select-Object -First 5; ${evaluate}`, exit: 1, stdout: lines(5) },
  ]
  for (const done of [...failed, ...failed.map(each => ({ ...each, tool: 'pwsh' }))]) for (const call of bothWays(done)) assert.equal(call.ok, false, `${done.command} ${done.exit}`)
})
