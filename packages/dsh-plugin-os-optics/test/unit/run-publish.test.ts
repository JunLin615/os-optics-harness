import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  ADOPT_MODULE, KIT_PYTHON_ENV, commandKeepsRequirements, installRunPublish, publishRequests,
  resolveKitPython, type PublishOutcome, type RunPublishOptions,
} from '../../src/run-publish.ts'
import { MAX_COMMAND_CHARS, MAX_TOKENS, shellTokens } from '../../src/command-line.ts'
import type { DesignBinding } from '../../src/design-binding-contract.ts'
import { DesignBindings, effectiveFolder, installDesignBinding } from '../../src/design-binding.ts'
import { scriptRunner } from '../support/script-runner.ts'

const WINDOWS = process.platform === 'win32'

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
  for (const [command, expected] of cases) assert.deepEqual(publishRequests(command, at, 'linux'), expected, command)
  // A Windows path keeps its backslashes; a quoted operator is a word.
  assert.deepEqual(shellTokens('os-optics project run C:\\w\\p.json "a;b"'), [
    { word: 'os-optics' }, { word: 'project' }, { word: 'run' }, { word: 'C:\\w\\p.json' }, { word: 'a;b' }])
})

test('Windows launchers, quoted paths with spaces, the PowerShell call operator and one level of cmd / PowerShell', () => {
  // Parsing is string work: the same on every platform; `win32` only picks Windows path rules for the folders.
  const W = 'C:\\Work Space'
  const win = (command: string) => publishRequests(command, W, 'win32')
  const run = { runDir: 'C:\\Work Space\\run', project: 'C:\\Work Space\\p.json' }
  for (const command of [
    'os-optics.cmd project run p.json --out-dir run',
    'os-optics.exe project run p.json --out-dir run',
    'os-optics.bat project run p.json --out-dir=run',
    '.\\os-optics.ps1 project run p.json --out-dir run',
    'C:\\Tools\\OS-Optics.CMD project run p.json --out-dir run',
    '"C:/OS Optics/bin/os-optics.cmd" project run p.json --out-dir run',
    "'C:\\OS Optics\\bin\\os-optics.cmd' project run p.json --out-dir run",
    '& "C:/OS Optics/bin/os-optics.cmd" project run p.json --out-dir run',
    "& 'C:\\OS Optics\\bin\\os-optics.ps1' project run p.json --out-dir run",
    '&"C:/OS Optics/bin/os-optics.cmd" project run p.json --out-dir run',
    'cmd /c os-optics.cmd project run p.json --out-dir run',
    'cmd.exe /d /C "os-optics.cmd project run p.json --out-dir run"',
    'cmd /s /c ""C:\\OS Optics\\bin\\os-optics.cmd" project run p.json --out-dir run"',
    'cmd /c ""C:\\OS Optics\\bin\\os-optics.cmd" project run p.json --out-dir run"',
    'powershell -NoProfile -ExecutionPolicy Bypass -Command "& \'C:\\OS Optics\\bin\\os-optics.ps1\' project run p.json --out-dir run"',
    'powershell.exe -Command & "C:/OS Optics/bin/os-optics.cmd" project run p.json --out-dir run',
    "pwsh -NoLogo -c \"& 'C:/OS Optics/bin/os-optics.cmd' project run p.json --out-dir run\"",
    'pwsh -WorkingDirectory sub -c "os-optics project run ..\\p.json --out-dir ..\\run"',
  ]) assert.deepEqual(win(command), [run], command)
  // Quoted values with spaces, relative and absolute; Windows absolute paths stay as given.
  assert.deepEqual(win('& "C:/OS Optics/bin/os-optics.cmd" project run "my lens.json" --out-dir "runs/run 1"'),
    [{ runDir: 'C:\\Work Space\\runs\\run 1', project: 'C:\\Work Space\\my lens.json' }])
  assert.deepEqual(win('os-optics.cmd project run p.json "--out-dir=D:\\Runs\\a b"'),
    [{ runDir: 'D:\\Runs\\a b', project: 'C:\\Work Space\\p.json' }])
  assert.deepEqual(win('cd /d D:\\x && os-optics.cmd project run p.json --out-dir r'), [{ runDir: 'D:\\x\\r', project: 'D:\\x\\p.json' }])
  assert.deepEqual(win('Set-Location -Path sub; os-optics project run p.json --out-dir r'),
    [{ runDir: 'C:\\Work Space\\sub\\r', project: 'C:\\Work Space\\sub\\p.json' }])
  // POSIX rules for the same text on Linux: relative to the call's folder.
  assert.deepEqual(publishRequests('& "/opt/OS Optics/bin/os-optics" project run p.json --out-dir "a run"', '/w', 'linux'),
    [{ runDir: '/w/a run', project: '/w/p.json' }])
  // The status contract named on the line travels with the run.
  assert.deepEqual(publishRequests('os-optics project run p.json --status-contract aggregate --out-dir r', '/w', 'linux'),
    [{ runDir: '/w/r', project: '/w/p.json', statusContract: 'aggregate' }])
  assert.deepEqual(publishRequests('os-optics project run p.json --status-contract=requirements --out-dir r', '/w', 'linux'),
    [{ runDir: '/w/r', project: '/w/p.json', statusContract: 'requirements' }])
  // Not the Engine's run, or more than one level of wrapping.
  for (const command of ['os-optics-kit.cmd project run p.json --out-dir r', 'os-optics.py project run p.json --out-dir r',
                         'cmd /c "cmd /c os-optics.cmd project run p.json --out-dir r"',
                         'powershell -File os-optics.ps1 project run p.json --out-dir r',
                         'cmd /c echo os-optics.cmd project run p.json --out-dir r',
                         'pwsh -c "Write-Output \'os-optics project run p.json --out-dir r\'"']) {
    assert.deepEqual(win(command), [], command)
  }
})

test('PowerShell: continued lines, variables, Join-Path, loops and blocks', () => {
  const W = 'C:\\Work Space'
  const ps = (command: string) => publishRequests(command, W, 'win32', true)
  const p = 'C:\\Work Space\\p.json'
  const run = [{ runDir: 'C:\\Work Space\\run', project: p }]
  for (const command of [
    'os-optics project run p.json `\n  --out-dir run',
    'os-optics project run p.json `\r\n  --out-dir `\r\n  "run"',
    'os-optics project run "p.json" --out-dir "run\\"',
    "$out = 'run'\nos-optics project run p.json --out-dir $out",
    '$name = "run"; os-optics project run p.json --out-dir "${name}" 2>&1 | Select-Object -Last 5',
    '$out = Join-Path $PWD "run"; os-optics project run p.json --out-dir $out',
    "$out = (Join-Path $PWD 'run'); os-optics project run p.json --out-dir $out",
    'os-optics project run p.json --out-dir (Join-Path $PWD run)',
    'os-optics project run p.json --out-dir (Join-Path -Path . -ChildPath run) > log.txt',
    'os-optics project run p.json --out-dir "$PWD\\run"',
    "$py = 'C:\\py\\python.exe'; & $py -m os_optics project run p.json --out-dir run",
    '$py = (Get-Command python).Source; & $py -m os_optics project run p.json --out-dir run',
    '& $env:OSO_PY -m os_optics project run p.json --out-dir run',
    '$o = os-optics project run p.json --out-dir run; $o | Select-Object -First 5',
    '$o = (os-optics project run p.json --out-dir run) | Out-String',
    'if (Test-Path p.json) { os-optics project run p.json --out-dir run } else { "no" }',
    '# a comment; os-optics project run x.json --out-dir y\nos-optics project run p.json --out-dir run # done',
    'powershell -Command "os-optics project run p.json --out-dir run\\"',
    'Set-Location "C:\\Work Space\\"; os-optics project run p.json --out-dir run',
  ]) assert.deepEqual(ps(command), run, command)
  // One run per value of a loop that is written out.
  const three = ['a', 'b'].map(n => ({ runDir: `C:\\Work Space\\runs\\${n}`, project: `C:\\Work Space\\${n}.json` }))
  assert.deepEqual(ps("foreach ($n in 'a','b') { os-optics project run \"$n.json\" --out-dir \"runs\\$n\" }"), three)
  assert.deepEqual(ps("foreach ($n in @('a', \"b\")) {\n  os-optics project run \"$n.json\" `\n    --out-dir runs/$n\n}"), three)
  assert.deepEqual(ps('foreach ($i in 1..2) { os-optics project run p.json --out-dir (Join-Path runs "r$i") }'),
    [1, 2].map(i => ({ runDir: `C:\\Work Space\\runs\\r${i}`, project: p })))
  assert.deepEqual(ps('for ($i = 1; $i -lt 3; $i++) { os-optics project run p.json --out-dir "runs\\r$i" }'),
    [1, 2].map(i => ({ runDir: `C:\\Work Space\\runs\\r${i}`, project: p })))
  // The folder that was left comes back.
  assert.deepEqual(ps("Push-Location sub; os-optics project run a.json --out-dir r; Pop-Location; os-optics project run p.json --out-dir run"), [{ runDir: 'C:\\Work Space\\sub\\r', project: 'C:\\Work Space\\sub\\a.json' }, ...run])
  // A project the line does not show is left out; the Kit reads it from the run.
  assert.deepEqual(ps('foreach ($f in Get-ChildItem *.json) { os-optics project run $f.FullName --out-dir run }'), [{ runDir: 'C:\\Work Space\\run' }])
  // A folder the line does not show names no run.
  for (const command of [
    'os-optics project run p.json --out-dir $env:OUT', 'os-optics project run p.json --out-dir $out', 'os-optics project run p.json --out-dir "$(Get-Date)"',
    '$out = Get-Content dir.txt; os-optics project run p.json --out-dir $out', "$out = 'a'; $out += 'b'; os-optics project run p.json --out-dir $out",
    // Which way the text went, it does not show.
    "if ($a) { $out = 'a' } else { $out = 'b' }; os-optics project run p.json --out-dir $out", "$out = 'a'; try { $out = 'b' } catch { }; os-optics project run p.json --out-dir $out", 'if ($a) { cd sub }; os-optics project run p.json --out-dir run',
    "$i = 0; while ($i -lt 3) { os-optics project run p.json --out-dir \"r$i\"; $i++ }",
    'cd $env:TEMP; os-optics project run p.json --out-dir run', "'os-optics project run p.json --out-dir run'",
    "@'\nos-optics project run p.json --out-dir run\n'@ | Set-Content x.ps1", 'foreach ($i in 1..9999) { os-optics project run p.json --out-dir "r$i" }',
  ]) assert.deepEqual(ps(command), [], command)
  // Unclosed quotes and brackets, and deep nesting, end quietly.
  for (const command of ['"', "os-optics 'x", '(', '{'.repeat(4000), '('.repeat(4000), '$(', '`', '$', '@"\n', 'foreach ($x in']) assert.deepEqual(ps(command), [], command.slice(0, 20))
})

test('bash: runs behind other words, continued lines, here-documents, comments, variables and loops', () => {
  const sh = (command: string) => publishRequests(command, '/w', 'linux')
  const run = [{ runDir: '/w/r', project: '/w/p.json' }]
  const document = JSON.stringify({ surfaces: Array.from({ length: 400 }, (_, i) => ({ id: `s${i}`, note: "it's; a | b" })) }, null, 1)
  assert.ok(document.length > MAX_COMMAND_CHARS)
  for (const command of [
    'timeout 600 os-optics project run p.json --out-dir r',
    'MPLBACKEND=Agg timeout -k 5 --signal=INT 10m os-optics project run p.json --out-dir r',
    'time os-optics project run p.json --out-dir r',
    'nohup nice -n 5 os-optics project run p.json --out-dir r > r.log 2>&1',
    'env A=1 B=2 os-optics project run p.json --out-dir r',
    'uv run os-optics project run p.json --out-dir r',
    'pushd sub && ls; popd; os-optics project run p.json --out-dir r',
    'os-optics project run p.json \\\n  --progress none \\\n  --out-dir r',
    'timeout 600 os-optics project run p.json \\\r\n  --out-dir \\\r\n  r',
    `cat > p.json <<'EOF'\n${document}\nEOF\nos-optics project run p.json --out-dir r`,
    "python3 - <<PY && os-optics project run p.json --out-dir r\nprint('don\\'t')\nPY",
    "# don't overwrite the earlier run; os-optics project run x.json --out-dir y\nos-optics project run p.json --out-dir r # it's done",
    '# as before \\\nos-optics project run p.json --out-dir r',
    'OUT=r; os-optics project run p.json --out-dir "$OUT"',
    'export BASE=/w OUT=r && os-optics project run ${BASE}/p.json --out-dir "$BASE/$OUT"',
    'PY=/v/bin/python; $PY -m os_optics project run p.json --out-dir "$PWD/r"',
    '"$HOME/v/bin/os-optics" project run p.json --out-dir r',
    'if os-optics project run p.json --out-dir r; then echo ok; else echo no; fi',
    'if [ -f p.json ]; then os-optics project run p.json --out-dir r; fi',
    '! os-optics project run p.json --out-dir r',
    '(cd sub && ls); os-optics project run p.json --out-dir r',
    '(cd / && cd w && os-optics project run p.json --out-dir r)',
    'result=$(os-optics project run p.json --out-dir r 2>&1); echo "$result" | tail -3',
    'echo "$(cd sub; echo ")")" && os-optics project run p.json --out-dir r',
    "bash -lc 'cd /w && os-optics project run p.json --out-dir r'",
    "timeout 60 bash -c 'OUT=r; os-optics project run p.json --out-dir $OUT'",
  ]) assert.deepEqual(sh(command), run, command.slice(0, 200))
  // One run per value of a loop that is written out.
  const each = (...names: string[]) => names.map(n => ({ runDir: `/w/runs/${n}`, project: `/w/${n}.json` }))
  const body = 'os-optics project run "$n.json" --out-dir "runs/${n}"'
  assert.deepEqual(sh(`for n in a b; do ${body}; done`), each('a', 'b'))
  assert.deepEqual(sh(`for n in a b\ndo\n  mkdir -p runs\n  if ! ${body}; then\n    break\n  fi\ndone | tail; n=c; ${body}`), each('a', 'b', 'c'))
  for (const list of ['1 2 3', '{1..3}', '$(seq 3)', '$(seq 1 3)', '{1,2,3}', '$NAMES']) {
    assert.deepEqual(sh(`NAMES="1 2 3"; for n in ${list}; do ${body}; done`), each('1', '2', '3'), list)
  }
  assert.deepEqual(sh('for a in x y; do for b in 1 2; do os-optics project run p.json --out-dir $a$b; done; done; os-optics project run p.json --out-dir z')
    .map(r => r.runDir), ['/w/x1', '/w/x2', '/w/y1', '/w/y2', '/w/z'])
  // A branch may not be taken: the last value first, then each earlier one as a guess, unless the line names that folder itself.
  const engine = 'os-optics project run "$P.json" --out-dir "$OUT"'
  for (const [command, named, guesses] of [
    [`P=p OUT=a; [ -d x ] && OUT=r; ${engine}`, ['r p'], ['a p']],
    [`P=p; if [ -d x ]; then OUT=a; else OUT=r; fi; ${engine}`, ['r p'], ['a p']],
    [`P=p; B=a; [ -d x ] && B=b; OUT=$B/r; ${engine}`, ['b/r p'], ['a/r p']],
    [`P=p OUT=a; [ -d x ] && { P=q; OUT=b; }; ${engine}`, ['b q'], ['a p']],
    [`P=p OUT=a; ${engine}; P=q OUT=b; ${engine}`, ['a p', 'b q'], []],
    [`P=p OUT=a; P=q OUT=b; ${engine}; P=s OUT=a; ${engine}`, ['b q', 'a s'], []],
    [`P=p; for n in 1 2; do OUT=r$n; ${engine}; done`, ['r1 p', 'r2 p'], []],
    [`P=p; ${Array.from({ length: 40 }, (_, i) => `OUT=a${i}`).join('; ')}; ${engine}`, ['a39 p'], [38, 37, 36, 35, 34, 33, 32].map(i => `a${i} p`)],
  ] as const) {
    const told = sh(command).map(r => ({ text: `${r.runDir.slice(3)} ${r.project!.slice(3, -5)}`, guess: r.guess === true }))
    assert.deepEqual([told.filter(r => !r.guess), told.filter(r => r.guess)].map(rs => rs.map(r => r.text)), [named, guesses], command.slice(0, 200))
  }
  // Many runs on one line.
  assert.equal(sh(Array.from({ length: 20 }, (_, i) => `os-optics project run p${i}.json --progress none --out-dir r${i} > r${i}.log 2>&1`).join('\n')).length, 20)
  // A folder the line does not show names no run, nor does text that is no command.
  for (const command of ['os-optics project run p.json --out-dir $OUT', 'os-optics project run p.json --out-dir "$(mktemp -d)"',
    'os-optics project run p.json --out-dir "${OUT:-r}"', 'cd "$DIR" && os-optics project run p.json --out-dir r', 'for f in *.json; do os-optics project run $f --out-dir runs/$f; done',
    "cat > run.sh <<'EOF'\nos-optics project run p.json --out-dir r\nEOF", 'echo "os-optics project run p.json --out-dir r"',
    'timeout 600', 'env', 'for n in', 'for n in a; do', '$(', '"$(', '`', '${', '$', '((((', '))))']) assert.deepEqual(sh(command), [], command)
  // PowerShell's here-string is input too.
  assert.deepEqual(publishRequests(`@'\n${document}\n'@ | Set-Content p.json\nos-optics project run p.json --out-dir r`, '/w', 'linux', true), run)
})

test('parsing is bounded: a long line gives nothing, a command cut at the token bound is dropped', () => {
  const tail = ' && os-optics project run p.json --out-dir r'
  assert.deepEqual(publishRequests(`echo ${'x'.repeat(MAX_COMMAND_CHARS)}${tail}`, '/w', 'linux'), [])
  const words = (n: number) => Array.from({ length: n }, (_, i) => `w${i}`).join(' ')
  // The run is within the bound: found; it starts within the bound but is cut: dropped (never a truncated --out-dir).
  // `echo` + n words + the 7 tokens of the tail.
  assert.deepEqual(publishRequests(`echo ${words(MAX_TOKENS - 8)}${tail}`, '/w', 'linux'), [{ runDir: '/w/r', project: '/w/p.json' }])
  assert.deepEqual(publishRequests(`echo ${words(MAX_TOKENS - 7)}${tail}`, '/w', 'linux'), [])
  assert.equal(shellTokens(words(MAX_TOKENS + 1)).length, MAX_TOKENS)
})

test('the status contract variable on the line: only `requirements` keeps the default contract', () => {
  for (const command of ['os-optics project run p.json --out-dir r', 'OS_OPTICS_STATUS_CONTRACT=requirements os-optics project run p',
                         "$env:OS_OPTICS_STATUS_CONTRACT = 'requirements'; os-optics project run p", 'set OS_OPTICS_STATUS_CONTRACT=requirements&& x']) {
    assert.equal(commandKeepsRequirements(command), true, command)
  }
  for (const command of ['OS_OPTICS_STATUS_CONTRACT=aggregate os-optics project run p', 'export OS_OPTICS_STATUS_CONTRACT=execution; x',
                         "$env:OS_OPTICS_STATUS_CONTRACT='aggregate'; x", 'unset OS_OPTICS_STATUS_CONTRACT; x',
                         'OS_OPTICS_STATUS_CONTRACT=requirementsX x', 'OS_OPTICS_STATUS_CONTRACT=$C x']) {
    assert.equal(commandKeepsRequirements(command), false, command)
  }
})

test('the Kit\'s Python: the override, the venv beside the Kit, its script\'s interpreter, the packaged bundle\'s', { skip: WINDOWS && 'POSIX programs; the next test has the Windows ones' }, async () => {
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
})

test('the Kit\'s Python on Windows: the environment beside the Kit, the packaged bundle\'s', async () => {
  if (WINDOWS) {
    const scripts = join(mkdtempSync(join(tmpdir(), 'oso-kitpy-')), 'venv', 'Scripts')
    mkdirSync(scripts, { recursive: true })
    for (const name of ['os-optics-kit.exe', 'python.exe']) writeFileSync(join(scripts, name), '')
    assert.equal((await resolveKitPython({ env: { PATH: scripts } }))?.file.toLowerCase(), join(scripts, 'python.exe').toLowerCase())
  }
  // An installation that is no venv (python.org, Conda): the Kit in its Scripts folder, python.exe one folder up. (Files
  // are joined with this host's own separator, so the comparison takes either.)
  const windowsPath = (file: string | undefined) => file?.replace(/\//g, '\\').toLowerCase()
  const files = new Set(['C:\\Python312\\Scripts\\os-optics-kit.exe', 'C:\\Python312\\python.exe'].map(file => file.toLowerCase()))
  const exists = async (file: string) => files.has(windowsPath(file)!)
  const installed = await resolveKitPython({ env: { PATH: 'C:\\Python312\\Scripts;C:\\Windows' }, platform: 'win32', exists, readText: async () => 'MZ' })
  assert.equal(windowsPath(installed?.file), 'c:\\python312\\python.exe')
  // A Kit in any other folder without a Python: none.
  files.clear()
  files.add('c:\\tools\\os-optics-kit.exe').add('c:\\python.exe')
  assert.equal(await resolveKitPython({ env: { PATH: 'C:\\tools' }, platform: 'win32', exists, readText: async () => 'MZ' }), undefined)
  const win = await resolveKitPython({ env: { OS_OPTICS_ROOT: 'C:\\OS Optics', PATH: '' }, platform: 'win32', exists: async () => true })
  assert.match(win!.file, /python\.exe$/)
  assert.deepEqual(win?.args, ['-X', 'utf8', '-s', '-P'])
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
  let before: ((exec: unknown, next: () => Promise<unknown>) => Promise<unknown>) | undefined
  const runner = scriptRunner()
  const outcomes: PublishOutcome[] = []
  const skipped: { runDir: string; reason: string }[] = []
  const warnings: string[] = []
  const lead = { id: 'S-lead', session: { header: { id: 'S-lead', agentPreset: 'os-optics-lead' } }, ctx: {} }
  const helper = { id: 'S-h', session: { header: { id: 'S-h', origin: 'subagent', parentSession: 'S-lead', agentPreset: 'os-optics-commander' } }, ctx: {} }
  const sessions = new Map<string, unknown>([['S-lead', lead.session], ['S-h', helper.session]])
  /** The runtime's background jobs: `end` settles one, as `dsh-jobs` tells its subscribers. */
  const jobs = {
    views: new Map<string, { id: string; status: string; exitCode?: number }>(),
    listeners: [] as ((event: any) => void)[],
    get: (id: string) => jobs.views.get(id) ?? { id, status: 'running' },
    events: { subscribe: (_filter: unknown, listener: (event: any) => void) => { jobs.listeners.push(listener) } },
    end: (id: string, status: string, exitCode?: number, cause = 'producer') => {
      const job = { id, status, ...(exitCode === undefined ? {} : { exitCode }) }
      jobs.views.set(id, job)
      for (const listener of jobs.listeners) listener({ type: 'settled', job, cause })
    },
  }
  const publisher = installRunPublish({
    inject: (_names: string[], callback: (child: any) => void) => { callback({ jobs, effect: (run: () => void) => { run() } }) },
    get: (name: string) => (name === 'sessions' ? { get: (id: string) => sessions.get(id) }
      : name === 'workingDirectory' ? { get: () => ws } : undefined),
    on: (event: string, l: any) => { if (event === 'tools/pre-execute') before = l; else listener = l },
    logger: { warn: (m: string) => { warnings.push(m) }, info: () => {} },
  } as never, {
    env: { [KIT_PYTHON_ENV]: python, PATH: process.env.PATH, DSH_SESSION_ID: 'S-stale', DSH_OSO_DESIGN_ID: 'd-stalestale00' },
    ...(runner === undefined ? {} : { run: runner }),
    onPublished: (o) => { outcomes.push(o) },
    onSkipped: (skip) => { skipped.push(skip) },
    ...options,
  })
  /** Post-execute only: a call the pre-execute capture did not see. */
  const call = async (command: string, value: Record<string, unknown> = {}, agent: unknown = lead, isError = false) =>
    listener!({ name: 'bash', arguments: { command }, agent }, { isError, value: { cwd: ws, exitCode: 0, ...value } },
              async () => ({ kind: 'accept', marker: 'unchanged' }))
  let ids = 0
  /**
   * The whole call: pre-execute (after the gates allowed it), `during` (what the command did), post-execute with the
   * bash tool's result, then every publication settled. Returns the pre-execute decision.
   */
  const run = async (command: string, opts: { exit?: number | null; value?: Record<string, unknown>; workdir?: string; agent?: unknown;
                                               during?: () => void | Promise<void>; signal?: AbortSignal; decision?: unknown } = {}) => {
    const exec = { name: 'bash', callId: `c${++ids}`, arguments: { command, ...(opts.workdir === undefined ? {} : { workdir: opts.workdir }) },
                   agent: opts.agent ?? lead, ...(opts.signal === undefined ? {} : { signal: opts.signal }) }
    const decision = await before!(exec, async () => opts.decision ?? { kind: 'allow' })
    await opts.during?.()
    await listener!({ ...exec }, { isError: false, value: { cwd: ws, exitCode: opts.exit === undefined ? 0 : opts.exit, ...opts.value } },
                    async () => ({ kind: 'accept' }))
    await publisher.idle()
    return decision
  }
  return { dir, ws, python, publisher, call, run, jobs, outcomes, skipped, warnings, lead, helper }
}

/**
 * A run directory as the Engine leaves it: `manifest.json` listing `simulation_result.json`, whose execution outcome is
 * `execution`; `tag` makes the bytes differ from an earlier run in the same folder.
 */
function writeRun(runDir: string, execution = 'COMPLETED', tag = String(Math.random())): void {
  mkdirSync(runDir, { recursive: true })
  writeFileSync(join(runDir, 'simulation_result.json'), JSON.stringify({ outcome: { execution: { outcome: execution }, requirements: {} } }))
  writeFileSync(join(runDir, 'manifest.json'), JSON.stringify({ schema: 'opensci.run-manifest', tag,
    files: [{ name: 'project.json', role: 'project' }, { name: 'simulation_result.json', role: 'simulation_result' }],
    status: { validation_status: execution === 'COMPLETED' ? 'FAIL' : 'UNKNOWN' } }))
}
const handed = (dir: string): string[] => calls(dir).map(c => c.argv[2]!)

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
  assert.deepEqual(slow.publisher.running, [WINDOWS ? join(slow.ws, 'r').toLowerCase() : join(slow.ws, 'r')])
  await slow.publisher.idle()
  assert.equal(calls(slow.dir).length, 2, 'the calls that came meanwhile are handed over once more (the Kit dedupes)')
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

test('the runs of a loop are published one at a time and in order; a folder run again meanwhile is not lost', async () => {
  let running = 0
  let most = 0
  const begun: string[] = []
  const p = publisherIn({ run: async (_bin, args) => {
    begun.push(args[2]!.slice(-1))
    most = Math.max(most, ++running)
    await new Promise(resolve => setTimeout(resolve, 20))
    running--
    return { exit: 0, stdout: '{"status":"PUBLISHED"}', stderr: '' }
  } })
  const r = (n: number) => join(p.ws, `r${n}`)
  await p.run('for n in 5 4 3 2 1; do os-optics project run p.json --out-dir r$n; done', { during: () => { for (let n = 1; n <= 5; n++) writeRun(r(n)) } })
  assert.deepEqual(begun, ['5', '4', '3', '2', '1'])
  assert.equal(most, 1)
  // The folder is written again while its first run is being published.
  begun.length = 0
  const again = (id: string) => ({ name: 'bash', callId: id, arguments: { command: 'os-optics project run p.json --out-dir r1' }, agent: p.lead })
  for (const id of ['a', 'b']) {
    await p.publisher.beforeCall(again(id))
    writeRun(r(1))
    p.publisher.afterCall(again(id), { isError: false, value: { cwd: p.ws, exitCode: 0 } })
    while (begun.length === 0) await new Promise(resolve => setTimeout(resolve, 1))
  }
  await p.publisher.idle()
  assert.deepEqual(begun, ['1', '1'])
  // Another conversation does not wait.
  most = 0
  const other = { id: 'S-other', session: { header: { id: 'S-other' } }, ctx: {} }
  await Promise.all([p.call('os-optics project run p.json --out-dir r1'), p.call('os-optics project run p.json --out-dir r2', {}, other)])
  await p.publisher.idle()
  assert.equal(most, 2)
})

test('one failed run of a line does not hide the others', async () => {
  const p = publisherIn()
  const r = (name: string) => join(p.ws, name)
  // The last design is refused (65): the line's exit code is that run's alone.
  await p.run('for n in a b c; do os-optics project run $n.json --out-dir $n; done', { exit: 65, during: () => { writeRun(r('a')); writeRun(r('b'), 'FAILED') } })
  assert.deepEqual(handed(p.dir), [r('a')])
})

// ---- which calls are handed over: fresh manifests, exit codes, contracts, cancellation, working folders, bindings

test('a branch that was not taken: the folder the call wrote is published, never an old run of the other one', async () => {
  const p = publisherIn()
  const [a, b] = [join(p.ws, 'a'), join(p.ws, 'b')]
  const command = 'OUT=a; [ -d x ] && OUT=b; os-optics project run p.json --out-dir $OUT'
  writeRun(b)
  await p.run(command, { during: () => writeRun(a) })
  await p.run(command, { exit: 1, during: () => writeRun(a) })
  writeRun(a)
  await p.run(command, { during: () => writeRun(b) })
  assert.deepEqual(handed(p.dir), [a, a, b])
  // It is still a line with one run: a real error publishes nothing, nor does a call whose folders were not seen before it.
  await p.run(command, { exit: 3, during: () => writeRun(a) })
  await p.call(command)
  await p.publisher.idle()
  assert.deepEqual(handed(p.dir), [a, a, b, b])
})

test('a target missed (exit 1) or undetermined (exit 2) by a completed calculation is published; the run is fresh', async () => {
  const p = publisherIn()
  const a = join(p.ws, 'results/runs/a')
  await p.run('os-optics project run p.json --out-dir results/runs/a', { exit: 1, during: () => writeRun(a) })
  assert.deepEqual(handed(p.dir), [a])
  assert.deepEqual(calls(p.dir)[0]!.argv, ['-m', ADOPT_MODULE, a, '--project', join(p.ws, 'p.json')])
  // An earlier valid run in the same folder, rewritten by this call: fresh again.
  await p.run('os-optics project run p.json --status-contract requirements --out-dir results/runs/a', { exit: 2, during: () => writeRun(a) })
  assert.equal(handed(p.dir).length, 2)
  // Exit 0: as before, when the call wrote the manifest.
  await p.run('os-optics project run p.json --out-dir results/runs/b', { during: () => writeRun(join(p.ws, 'results/runs/b'), 'PARTIAL') })
  assert.deepEqual(handed(p.dir).slice(2), [join(p.ws, 'results/runs/b')])
})

test('a real error, a stale or reused folder, another status contract and a cancelled call are never published', async () => {
  const p = publisherIn()
  const a = join(p.ws, 'r')
  writeRun(a) // an earlier valid run of this folder
  const cases: [string, Parameters<typeof p.run>[1], string][] = [
    ['os-optics project run p.json --out-dir r', { exit: 3, during: () => writeRun(a, 'FAILED') }, 'a real error, a new FAILED manifest'],
    ['os-optics project run p.json --out-dir r', { exit: 3 }, 'a real error, the earlier run left in place'],
    ['os-optics project run p.json --out-dir r', { exit: 1, during: () => writeRun(a, 'FAILED') }, 'exit 1, execution not COMPLETED'],
    ['os-optics project run p.json --out-dir r', { exit: 1, during: () => writeRun(a, 'PARTIAL') }, 'exit 1, execution PARTIAL'],
    ['os-optics project run p.json --out-dir r', { exit: 1 }, 'exit 1, the manifest unchanged (stale)'],
    ['os-optics project run p.json --out-dir r || true', {}, 'exit 0 of the line, the manifest unchanged'],
    ['os-optics project run p.json --status-contract aggregate --out-dir r', { exit: 1, during: () => writeRun(a) }, '--status-contract aggregate'],
    ['os-optics project run p.json --status-contract=execution --out-dir r', { exit: 1, during: () => writeRun(a) }, '--status-contract=execution'],
    ['OS_OPTICS_STATUS_CONTRACT=aggregate os-optics project run p.json --out-dir r', { exit: 1, during: () => writeRun(a) }, 'the contract variable on the line'],
    ['os-optics project run p.json --out-dir r', { exit: 1, during: () => writeRun(a), value: { aborted: true } }, 'cancelled'],
    ['os-optics project run p.json --out-dir r', { exit: null, during: () => writeRun(a), value: { timedOut: true } }, 'timed out'],
    ['os-optics project run p.json --out-dir r', { exit: 0, during: () => writeRun(a), signal: AbortSignal.abort() }, 'the caller cancelled'],
    ['os-optics project run p.json --out-dir r', { exit: 4, during: () => writeRun(a) }, 'another exit code'],
    ['os-optics project run p.json --out-dir r', { exit: 1, during: () => writeRun(a), decision: { kind: 'deny', reason: 'x' } }, 'a call a gate denied'],
  ]
  for (const [command, opts, label] of cases) {
    await p.run(command, opts)
    assert.deepEqual(calls(p.dir), [], label)
  }
  // The Host environment names another contract: exit 1 is not "a target missed".
  const host = publisherIn({ env: { [KIT_PYTHON_ENV]: fakeKitPython(mkdtempSync(join(tmpdir(), 'oso-py-'))), OS_OPTICS_STATUS_CONTRACT: 'aggregate' } })
  await host.run('os-optics project run p.json --out-dir r', { exit: 1, during: () => writeRun(join(host.ws, 'r')) })
  assert.equal(host.outcomes.length, 0)
  assert.match(host.skipped.map(s => s.reason).join('\n'), /status contract other than requirements/)
  // A nonzero exit the pre-execute capture never saw: nothing (no evidence the call wrote the run).
  writeRun(a)
  await p.call('os-optics project run p.json --out-dir r', { exitCode: 1 })
  await p.publisher.idle()
  assert.deepEqual(calls(p.dir), [])
})

test('a run that goes on in the background is published when its job ends', async () => {
  const p = publisherIn()
  const command = 'os-optics project run p.json --out-dir r'
  const r = join(p.ws, 'r')
  // Past its time limit the shell tool hands the command over to a job and answers at once.
  await p.run(command, { exit: null, value: { kind: 'promoted', jobId: 'bash-1', exitCode: undefined } })
  assert.deepEqual(handed(p.dir), [])
  writeRun(r)
  p.jobs.end('other', 'completed', 0)
  p.jobs.end('bash-1', 'completed', 1)
  await p.publisher.idle()
  assert.deepEqual(handed(p.dir), [r], 'a missed target too')
  p.jobs.end('bash-1', 'completed', 1)
  // Started there, and ended before the call's result came.
  await p.run(command, { value: { kind: 'background', jobId: 'bash-2', exitCode: undefined }, during: () => { writeRun(r); p.jobs.end('bash-2', 'completed', 0) } })
  assert.equal(handed(p.dir).length, 2)
  // Failed, or without a new run: nothing.
  for (const [id, status, exit, write] of [['bash-3', 'killed', undefined, false], ['bash-4', 'completed', 3, true], ['bash-5', 'completed', 0, false]] as const) {
    await p.run(command, { value: { kind: 'background', jobId: id, exitCode: undefined } })
    if (write) writeRun(r)
    p.jobs.end(id, status, exit)
    await p.publisher.idle()
  }
  assert.equal(handed(p.dir).length, 2)
})

test('of a stopped job the completed runs are published, and nothing while the app closes', async () => {
  const p = publisherIn()
  const [done, cut, contract] = ['done', 'cut', 'contract'].map(name => join(p.ws, name)) as [string, string, string]
  const command = 'for r in done cut; do os-optics project run p.json --out-dir $r; done; os-optics project run p.json --status-contract aggregate --out-dir contract'
  await p.run(command, { value: { kind: 'promoted', jobId: 'bash-1', exitCode: undefined } })
  writeRun(done)
  writeRun(cut, 'PARTIAL')
  writeRun(contract)
  p.jobs.end('bash-1', 'killed', undefined, 'kill')
  await p.publisher.idle()
  assert.deepEqual(handed(p.dir), [done, contract])
  await p.run(command, { value: { kind: 'promoted', jobId: 'bash-2', exitCode: undefined } })
  writeRun(done)
  p.jobs.end('bash-2', 'killed', undefined, 'teardown')
  await p.publisher.idle()
  assert.equal(handed(p.dir).length, 2)
})

test('relative folders resolve against the call\'s workdir (itself against the Session\'s folder)', async () => {
  const p = publisherIn()
  mkdirSync(join(p.ws, 'designs/lens/main'), { recursive: true })
  const runDir = join(p.ws, 'designs/lens/main/results/runs/a')
  await p.run('& "/opt/OS Optics/bin/os-optics" project run "my lens.json" --out-dir results/runs/a', { exit: 1, workdir: 'designs/lens/main', during: () => writeRun(runDir) })
  assert.deepEqual(calls(p.dir)[0]!.argv.slice(2), [runDir, '--project', join(p.ws, 'designs/lens/main/my lens.json')])
  assert.equal(calls(p.dir)[0]!.cwd, join(p.ws, 'designs/lens/main'))
})

test('a call without a workdir (or a relative one) resolves against the effective folder, as the runtime runs it', async () => {
  let current: DesignBinding | undefined
  const p = publisherIn({ bindings: { bindingFor: id => (id === 'S-lead' ? current : undefined),
                                      effectiveFolder: id => effectiveFolder({ bindingFor: () => (id === 'S-lead' ? current : undefined) }, id) } })
  const folder = join(p.ws, 'designs/lens-123456/main')
  mkdirSync(folder, { recursive: true })
  current = { workspace: p.ws, design: 'd-aaaaaaaaaaaa', origin: 'auto', bound_at: 't1', dir: folder }
  const run = join(folder, 'r')
  await p.run('os-optics project run p.json --out-dir r', { exit: 0, during: () => writeRun(run) })
  assert.deepEqual(calls(p.dir)[0]!.argv.slice(2), [run, '--project', join(folder, 'p.json')])
  assert.equal(calls(p.dir)[0]!.cwd, folder)
  const sub = join(folder, 'sub', 'r')
  await p.run('os-optics project run p.json --out-dir r', { exit: 0, workdir: 'sub', during: () => writeRun(sub) })
  assert.equal(calls(p.dir)[1]!.argv[2], sub)
  // No folder on disk: the Session's own directory, as before (and the run there is foreign to the binding).
  rmSync(folder, { recursive: true, force: true })
  await p.run('os-optics project run p.json --out-dir r', { exit: 0, during: () => writeRun(join(p.ws, 'r')) })
  assert.equal(calls(p.dir).length, 2)
  assert.ok(p.skipped.some(s => s.runDir === join(p.ws, 'r')), JSON.stringify(p.skipped))
})

test('a bound call publishes only runs inside its working folder, under the binding captured before the call', async () => {
  let current: DesignBinding | undefined
  const p = publisherIn({ bindings: { bindingFor: id => (id === 'S-lead' ? current : undefined) } })
  const folderA = join(p.ws, 'designs/a-123456/main')
  const folderB = join(p.ws, 'designs/b-654321/main')
  mkdirSync(folderA, { recursive: true })
  mkdirSync(folderB, { recursive: true })
  const bindingA: DesignBinding = { workspace: p.ws, design: 'd-aaaaaaaaaaaa', origin: 'agent', bound_at: 't1', dir: folderA }
  const bindingB: DesignBinding = { workspace: p.ws, design: 'd-bbbbbbbbbbbb', variant: 'wide', origin: 'user', bound_at: 't2', dir: folderB }
  current = bindingA
  // Foreign: the workspace's shared results/, another design's folder, a link out of the folder.
  symlinkSync(join(p.ws, 'shared'), join(folderA, 'scripts'))
  mkdirSync(join(p.ws, 'shared'))
  for (const [out, dir] of [['../../../results/runs/x', join(p.ws, 'results/runs/x')], [`${folderB}/results/r`, join(folderB, 'results/r')],
                            ['scripts/r', join(p.ws, 'shared/r')]] as const) {
    await p.run(`os-optics project run p.json --out-dir ${out}`, { workdir: folderA, during: () => writeRun(dir) })
  }
  assert.deepEqual(calls(p.dir), [])
  assert.equal(p.skipped.filter(s => /outside the working folder/.test(s.reason)).length, 3)
  // Inside: published with A's variables, also when the conversation is bound to B by the time the result comes.
  const runA = join(folderA, 'results/runs/a')
  await p.run('os-optics project run p.json --out-dir results/runs/a', { exit: 1, workdir: folderA, during: () => { writeRun(runA); current = bindingB } })
  const [one] = calls(p.dir)
  assert.equal(one!.argv[2], runA)
  assert.equal(one!.env.DSH_OSO_DESIGN_ID, 'd-aaaaaaaaaaaa')
  assert.equal(one!.env.DSH_OSO_DESIGN_DIR, folderA)
  assert.equal(one!.env.DSH_OSO_DESIGN_VARIANT, 'main', 'a binding stored before solutions is the solution main')
  // The next call runs under B: B's folder and variables.
  const runB = join(folderB, 'results/runs/a')
  await p.run('os-optics project run p.json --out-dir results/runs/a', { workdir: folderB, during: () => writeRun(runB) })
  assert.equal(calls(p.dir)[1]!.env.DSH_OSO_DESIGN_ID, 'd-bbbbbbbbbbbb')
  assert.equal(calls(p.dir)[1]!.env.DSH_OSO_DESIGN_DIR, folderB)
  assert.equal(calls(p.dir)[1]!.env.DSH_OSO_DESIGN_VARIANT, 'wide')
})

test('in the plugin\'s order (the publisher outside the design gate) an unbound first Engine run is captured in its new design folder', async () => {
  const ws = mkdtempSync(join(tmpdir(), 'oso-publish-order-'))
  try {
    const pre: ((exec: unknown, next: () => Promise<unknown>) => Promise<unknown>)[] = []
    // Both install a `tools/post-execute` listener (the design binding: what it holds read-only); the runtime chains them.
    const posts: ((exec: unknown, result: unknown, next: () => Promise<unknown>) => Promise<unknown>)[] = []
    const ctx = {
      logger: { warn: () => {}, info: () => {} },
      get: (name: string) => (name === 'workingDirectory' ? { get: (session: { header: { cwd: string } }) => session.header.cwd } : undefined),
      on: (event: string, listener: any) => { if (event === 'tools/pre-execute') pre.push(listener); else if (event === 'tools/post-execute') posts.push(listener) },
      inject: (_names: string[], callback: (child: any) => void) => callback({
        jobs: { events: { subscribe: () => {} } }, tools: { register: () => () => {} }, connection: { fetch: { register: () => async () => {} } }, effect: (run: () => void) => { run() },
      }),
    }
    const store = new DesignBindings()
    const handed: { args: readonly string[]; cwd: string }[] = []
    // index.ts: the publisher first (outermost), then the design binding (its gate inside).
    const publisher = installRunPublish(ctx as never, {
      bindings: store, env: { [KIT_PYTHON_ENV]: process.execPath },
      run: async (_bin, args, options) => { handed.push({ args, cwd: options.cwd }); return { exit: 0, stdout: '{"status":"PUBLISHED"}', stderr: '' } },
    })
    installDesignBinding(ctx as never, {}, { store, mode: async () => 'autonomous', seed: async () => ({ ok: true, files: [] }) })
    const agent = { id: 'S-lead', status: 'running', session: { header: { id: 'S-lead', cwd: ws } }, ctx: {} }
    const exec = { name: 'bash', callId: 'c1', arguments: { command: 'os-optics project run p.json --out-dir r' }, agent }
    const chain = (index: number): Promise<unknown> => (index < pre.length ? pre[index]!(exec, () => chain(index + 1)) : Promise.resolve({ kind: 'allow' }))
    assert.deepEqual(await chain(0), { kind: 'allow' })
    const dir = effectiveFolder(store, 'S-lead')!
    assert.match(dir, /designs[\\/][^\\/]+[\\/]s1$/)
    writeRun(join(dir, 'r'))
    const result = { isError: false, value: { cwd: dir, exitCode: 0 } }
    const after = (index: number): Promise<unknown> => (index < posts.length ? posts[index]!(exec, result, () => after(index + 1)) : Promise.resolve({ kind: 'accept' }))
    assert.equal(posts.length, 2)
    assert.deepEqual(await after(0), { kind: 'accept' })
    await publisher.idle()
    assert.equal(handed.length, 1)
    assert.equal(handed[0]!.args.at(-3), join(dir, 'r'))
    assert.equal(handed[0]!.cwd, dir)
  } finally {
    rmSync(ws, { recursive: true, force: true })
  }
})
