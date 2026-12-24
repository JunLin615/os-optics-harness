/** The shell rules of a managed run for PowerShell, the agents' shell on Windows. `team-control.test.ts` has them for bash. */
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { cmdletOf, readPowerShell } from '../../src/team-control/powershell-rules.ts'
import { inspectionRefusal, kitUse, launched, launches, portfolioRefusal, shellRefusal } from '../../src/team-control/shell-rules.ts'

/** Ordinary file work. */
const FILES = [
  'Get-ChildItem -Recurse -Filter *.json | Where-Object { $_.Length -gt 1KB } | Select-Object Name, Length', 'ls', 'dir out', 'cat a.txt; cp a b; rm b; mv c d',
  "Set-Content -Path lens.json -Value '{\"components\": []}' -NoNewline", "Set-Content -ErrorAction Stop x.txt 'a'; echo \"${PWD}/x.txt\"",
  "@'\nimport os\npython other.py; it's \"(fine\n'@ | Set-Content -Encoding utf8 run.py", '@"\nsize $n\n"@ | Out-File notes.md', "Set-Content a.py @'\nprint(1)\n'@\nGet-Content a.py",
  'Get-Content a.log -Tail 20 | Select-String "error|python x.py" -Context 2', "sls -Path *.md -Pattern 'edge' | % { $_.Line.Trim() }", 'gc a.json | ConvertFrom-Json | % surfaces',
  '(Get-Content p.json -Raw | ConvertFrom-Json).surfaces[0].radius', '$p = Get-Content p.json -Raw | ConvertFrom-Json; $p.surfaces[0].radius = 5; $p | ConvertTo-Json -Depth 20 | Set-Content p.json',
  '$o = os-optics-kit node log; $o | Select-Object -First 20', '& "C:\\OS Optics\\bin\\os-optics-kit.cmd" node show HEAD', "& 'C:\\OS Optics\\bin\\OS-Optics-Kit.EXE' node verify",
  'python -m os_optics_kit node log', "$kit = 'os-optics-kit'; & $kit node log", 'New-Item -ItemType Directory -Force out | Out-Null; Copy-Item a.json `\n  -Destination out\\', 'mkdir out -Force > $null',
  'if (Test-Path a) { Remove-Item a -Recurse } elseif (!(Test-Path b)) { "none" } else { return "b" }', "foreach ($f in 'a','b') { Copy-Item $f \"$f.bak\" }", 'foreach ($f in Get-ChildItem *.json) { $f.FullName }',
  'for ($i = 0; $i -lt 3; $i++) { Write-Output "row $i" }', 'try { Get-Item a -ErrorAction Stop } catch [System.Exception] { Write-Warning "$_" } finally { cd .. }',
  "switch ($x) { 'a' { ls } default { pwd } }", "Get-ChildItem | Select-Object Name, @{Name='KB'; Expression={ [int]($_.Length / 1KB) }} | Format-Table -AutoSize", '$h = @{ a = 1; b = "x" }; $h.Keys',
  "[IO.File]::WriteAllText(\"$PWD\\a.txt\", 'x', (New-Object System.Text.UTF8Encoding $false))", '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; Get-Content -Encoding UTF8 a.md', "(Get-Content a.txt) -replace 'a b','c' | Set-Content a.txt",
  "$s.Replace('a b','c'); ls", 'Get-ChildItem [a-z]*.json 2>$null', '# python x.py\nls # python y', '<# python x.py\n it\'s #> ls', 'git status --short; git -C sub log -3', "git commit -m \"the lens's edge\"", "git commit -m 'alias: x'",
  "$p = 'ls'; if ($a) { $n = 'x' }; & $p", "$p = 'ls'; if ($a) { $p = 'ls' }; & $p", "if ($a) { $p = 'ls'; & $p }", "try { ls } finally { $p = 'ls' }; & $p", 'if ($a) { ls | sort } else { ls }',
  'findstr /s edge *.md', 'where.exe python', 'Get-Command python', '1..3 | ForEach-Object { "r$_" }', "Write-Output 'python x.py'", '$env:LC = "C"; ls', 'Rename-Item a b; Get-FileHash b', '"$(Get-Date) done"',
  'Get-ChildItem | Select-Object Name,\n  Length', 'Copy-Item a, # both\n  b out', "switch ($x) { json { ls } *.md { pwd } 'b' { 'x' } { $_ -gt 1 } { ls } default { ls } }", 'switch($x)\n{\n  a { ls }\n}', '$i += 1; $s += $_.Length; $all += Get-Content a',
  "Set-Content a.md 'Function: imaging lens'", "Select-String 'function:' a.js", 'ls | Select-Object @{n="KB"; e={ [math]::Round($_.Length / 1KB, 1) }}', "'a,b'.Split(',', [StringSplitOptions]::RemoveEmptyEntries)", 'if (-not(Test-Path a)) { ls }',
]
/** Programs that may compute, wherever the text has them. */
const PROGRAMS = [
  'python run.py', '& python run.py', '& "C:\\Python 3\\python.exe" x.py', "$py = 'python'; & $py x.py", '& $env:PY x.py', '. .\\run.ps1', '.\\solve.exe', 'pyth`on x.py', '7z x a.7z', 'ls; os-optics-kit optimize x.json',
  'ForEach-Object { python x.py }', 'Get-ChildItem *.json | % { python x.py $_.Name }', 'ls | Where-Object { (python x.py) -gt 1 }', "$r = python x.py", '$r = (python x.py).Trim()', '$env:X = python x.py', '$a.b = python x.py', '[string]$s = python x.py',
  '$a, $b = python x.py', '"value $(python x.py)"', '@"\n$(python x.py)\n"@ | Set-Content a', 'Write-Output (python x.py)', '$x[(python x.py)]', "$s.Replace((python x.py), 'b')", "$s.Replace('a b','c'); python x.py", '@{ a = python x.py }', "Select-Object @{n='x'; e={ python x.py }}",
  'if (python x.py) { ls }', 'if ($a) { ls } else { python x.py }', 'return python x.py', 'foreach ($l in python x.py) { $l }', "foreach ($p in 'ls','python') { & $p x.py }", 'try { python x.py } catch { }', '& { python x.py }', '{ python x.py }.Invoke()', 'ls && python x.py', 'ls &\npython x.py',
  '<# x #> python x.py', '(ls)# it\'s\npython x.py # it\'s', "Write-Output 'a\u2019; python x.py", "@'\nx\n'@; python x.py", 'ls `\n; python x.py', '('.repeat(30) + 'python x.py' + ')'.repeat(30),
  "Start-Process python 'x.py'", "Invoke-Expression 'python x.py'", "iex 'ls'", 'cmd /c ls', 'powershell -Command ls', 'pwsh -File x.ps1', 'bash -c ls', 'Start-Job { ls }', "Invoke-Command -ScriptBlock { ls }", "'python x.py' | iex",
  '[Math]::Sin(1)', "[Diagnostics.Process]::Start('python', 'x.py')", "([wmiclass]'Win32_Process').Create('python')", "[scriptblock]::Create('python x.py')", "New-Object Diagnostics.Process", 'New-Object -ComObject WScript.Shell', 'Add-Type -TypeDefinition $c',
  "$ExecutionContext.InvokeCommand.InvokeScript('python x.py')", 'Set-Alias ls python; ls x.py', 'New-Item -Path Alias:ls -Value python', "Set-Content function:ls 'python x.py'", 'function ls { python x.py }', 'set p python',
  "$function:ls = 'python x.py'; ls", "${alias:ls} = 'python'; ls x.py", "$p = 'ls'; [string]$p = 'python'; & $p x.py", "& ('pyt' + 'hon') x.py", '&python x.py', '.{ python x.py }', 'ls > $(python x.py)', 'while (python x.py) { }',
  'do { ls } until (python x.py)', 'switch (python x.py) { default { ls } }', '-not (python x.py)', '$x = @(python x.py)', '1 + (python x.py)', '"$($a[$(python x.py)])"', 'param($a = (python x.py))', 'throw (python x.py)', 'ls | & python x.py', 'PYTHON.EXE x.py',
  // Quotes, brackets and comments that could hide what follows them.
  'Write-Output a$(1)#2; python x.py', "Write-Output (1)#2 it's\npython x.py", "Write-Output a'b;c'; python x.py", "gc 'a''b'; python x.py", '"a""b"; python x.py', '"a`"b"; python x.py', "@'\n'@; python x.py", '"$x\'s"; python x.py', "if ($a) { 'x' } # it's\npython x.py",
  "$h = @{ 'a b' = 1; c = 'd' }; python x.py", "ls -Filter:'a b'; python x.py", '${x y} = 1; python x.py', '"${x y}"; python x.py', 'Write-Output $a[0]; python x.py', "$a.b.c('x)'); python x.py", "git status --% 'x\npython x.py", 'git status --% "a|b" | python -', "ls -Name:$x.y'z; python x.py'; python x.py",
  'if ($a) { ls } python x.py', 'try { ls } catch { ls } python x.py', 'switch ($a) { default { ls } } python x.py', 'rg {} --pre python x', 'ls {} | % { ls } -End { python x.py }', 'sort {} --compress-program=python',
  "git -c alias.x='!python x' x", 'rg --pre python x', 'os-optics-kit node reproduce HEAD',
  '1.exe x.py', "[Math]::'Sin'(1)", '[Math]::$m(1)', '[Math]::Round([Math]::Exp(1))', '[Math]::Sin[int](1)', '$x += python x.py', "$p = 'ls'; $p += 'x'; & $p", "$p = 'ls' | % { 'python' }; & $p x.py", "$p = 'ls'; Set-Content variable:p python; & $p x.py",
  // A value that only one way through the text sets.
  "$p = 'ls'; if ($a) { $p = 'python' } else { $p = 'ls' }; & $p x.py", "$p = 'python'; if ($a) { $p = 'ls' }; & $p x.py", "$p = 'python'; try { $p = 'ls' } catch { }; & $p x.py", "$p = 'python'; Get-Item a | % { $p = 'ls' }; & $p x.py",
  "$p = 'ls'; while ($a) { & $p x.py; $p = 'python' }", "$p = 'python'; foreach ($i in Get-Item a) { $p = 'ls' }; & $p x.py", "$p = 'python'; switch ($a) { b { $p = 'ls' } }; & $p x.py", "foreach ($p in 'python','ls') { break }; & $p x.py",
  "Write-Output 'a,'\npython x.py", 'Write-Output a,\n (python x.py)', 'switch ($x) { a { python { ls } } }', 'switch ($x) { { python x } { ls } }', 'switch ($x) { a { ls } }; python { ls }', 'switch ($x) { a { ls } } python x.py',
 'os-optics-kit $command', 'python -m os_optics_kit optimize x',
]

describe('PowerShell in a managed run', () => {
  test('a metered shell handles files, and every program in the text is found', () => {
    const metered = (command: string) => shellRefusal(command, { owner: true, metered: true, pwsh: true })
    for (const command of FILES) assert.equal(metered(command), undefined, command)
    for (const command of PROGRAMS) assert.equal(metered(command)?.code, 'NUMERICAL_ROUTE_REQUIRED', command)
    assert.match(metered('ls | % { python x.py --n 3 }')!.reason, /such as Get-Content.*"python x\.py" is not one of them/)
    assert.equal(shellRefusal('python run.py', { owner: true, metered: false, pwsh: true }), undefined)
    // Loops in loops stay cheap to read.
    const deep = `${Array.from({ length: 7 }, (_, i) => `foreach ($a${i} in 1..64) { `).join('')}python x.py${' }'.repeat(7)}`
    assert.equal(metered(deep)?.code, 'NUMERICAL_ROUTE_REQUIRED')
    for (const command of ['"', "ls 'x", '(', '{'.repeat(4000), '('.repeat(4000), '$(', '`', '$', '@"\n', 'foreach ($x in', '@{', '<#', '[']) metered(command)
  })

  test('only the owner changes the portfolio, however the command is wrapped', () => {
    const rule = (command: string, owner: boolean) => shellRefusal(command, { owner, metered: false, pwsh: true })?.code
    const close = 'os-optics-kit node portfolio close'
    for (const command of [close, `& "C:\\x y\\os-optics-kit.exe" node portfolio close`, '.\\bin\\OS-Optics-Kit.cmd node portfolio close', `cd x; ${close}`, `ls | ForEach-Object { ${close} }`, `$r = ${close}`, `iex "${close}"`, `Invoke-Expression -Command '${close}'`,
      `$c = '${close}'; iex $c`, `'${close}' | iex`, `@'\n${close}\n'@ | powershell -NoProfile -Command -`, `cmd /c ${close}`, `cmd.exe /d /c "${close}"`, `powershell -NoProfile -ExecutionPolicy Bypass -Command "${close}"`, `powershell -NoProfile -Command ${close}`,
      `pwsh -c "iex '${close}'"`, `powershell -EncodedCommand ${Buffer.from(close, 'utf16le').toString('base64')}`, `bash -c "${close}"`, `wsl ${close}`, "Start-Process os-optics-kit -ArgumentList 'node','portfolio','close'", "saps -FilePath os-optics-kit.exe -ArgumentList 'node portfolio close' -Wait",
      `Invoke-Command { ${close} }`, `powershell -NoProfile -ExecutionPolicy Bypass "${close}"`, "Start-Process -Wait os-optics-kit 'node portfolio close'", "Start-Process os-optics-kit -ArgumentList @('node','portfolio','close')",
      "$a = 'node','portfolio','close'; Start-Process os-optics-kit -ArgumentList $a", `[scriptblock]::Create('${close}').Invoke()`, `$ExecutionContext.InvokeCommand.InvokeScript('${close}')`, 'python -m os_optics_kit node portfolio close', "$v = 'close'; os-optics-kit node portfolio $v", 'os-optics-kit node `\n  portfolio close']) {
      // What the lead may do still has to wait for its end.
      const unseen = /Start-Process|^saps/.test(command) && !command.includes('-Wait')
      assert.deepEqual([rule(command, false), rule(command, true)], ['OWNER_ONLY', unseen ? 'KIT_IN_BACKGROUND' : undefined], command)
      assert.deepEqual(kitUse(command, true), { closes: true }, command)
    }
    assert.equal(rule('os-optics-kit node portfolio event receipt', true), 'HOST_ONLY')
    for (const command of [`@'\nThe lead runs: ${close}\n'@ | Set-Content note.md`, `Write-Output '${close}'`, 'os-optics-kit node portfolio list']) assert.equal(rule(command, false), undefined, command)
    for (const command of ['powershell '.repeat(400) + 'x', 'iex '.repeat(400) + 'x']) assert.equal(rule(command, false), undefined)
    // The verb may be the lead's or the host's.
    for (const command of ["if ($a) { $v = 'close' } else { $v = 'list' }; os-optics-kit node portfolio $v", 'os-optics-kit node portfolio $env:V']) {
      assert.deepEqual([rule(command, false), rule(command, true)], ['COMMAND_UNCLEAR', 'COMMAND_UNCLEAR'], command)
    }
    assert.equal(rule('os-optics-kit node --requirement $r portfolio list', false), undefined)
    // A job has no shell, but it can start one.
    for (const argv of [['powershell', '-Command', '.\\bin\\os-optics-kit node portfolio close'], ['C:\\Windows\\System32\\cmd.exe', '/c', 'C:\\bin\\os-optics-kit.exe node portfolio close']]) assert.equal(portfolioRefusal(argv, false)?.code, 'OWNER_ONLY', argv[0])
  })

  test('tells what uses the Kit, and reports it in words of the tools alone', () => {
    for (const command of ['ls', 'Get-Content notes\\os-optics-kit.md', "$x -match 'os-optics-kit'"]) assert.equal(kitUse(command, true), undefined, command)
    assert.deepEqual(kitUse('$o = os-optics-kit node log; $o | Select-Object -First 5', true), { closes: false })
    for (const [command, words] of [['& "C:\\my lens\\os-optics-kit.exe" node show n-1', ['os-optics-kit', 'node', 'show']], ['Get-Item secret; os-optics project evaluate p.json', ['os-optics', 'project', 'evaluate']],
      ['python private.py', ['python']], ['Get-Content secret', ['other']]] as const) assert.deepEqual(launched(command, true), words)
  })

  test('a Kit command that `&` sends to the background is refused with the way out', () => {
    const rule = (command: string, pwsh: boolean, metered = false) => shellRefusal(command, { owner: true, metered, pwsh })
    for (const command of ['os-optics-kit node log &', '& "C:\\OS Optics\\os-optics-kit.cmd" optimize s.json &', 'os-optics-kit optimize s.json | Out-File log.txt &\nls', 'if ($?) { os-optics-kit node log & }', 'cd w && & os-optics-kit node log &',
      'Start-Job { os-optics-kit optimize s.json }', '$j = Start-Job -ScriptBlock { cd w; & "C:\\kit\\os-optics-kit.cmd" optimize s.json }; $j.Id', "Start-Process os-optics-kit -ArgumentList 'optimize','s.json' -NoNewWindow",
      "$kit = 'C:\\kit\\os-optics-kit.exe'; $p = Start-Process -FilePath $kit -ArgumentList 'optimize s.json' -PassThru; $p.Id", "Start-Process python -ArgumentList '-m','os_optics_kit','optimize','s.json'"]) {
      assert.equal(rule(command, true)?.code, 'KIT_IN_BACKGROUND', command)
    }
    for (const command of ['cd w; & os-optics-kit node log', 'cd w && & os-optics-kit node log', 'ls & os-optics-kit node log', '$j = os-optics-kit optimize s.json &; $j | Receive-Job -Wait', 'os-optics-kit node log > a 2>&1', 'ls &',
      'Start-Job { os-optics-kit optimize s.json } | Wait-Job | Receive-Job', '$j = Start-Job { os-optics-kit optimize s.json }; Receive-Job $j -Wait', 'Start-Job { ls }; os-optics-kit node log', "Start-Process os-optics-kit -ArgumentList 'node','log' -Wait",
      "$p = Start-Process os-optics-kit 'node log' -PassThru; $p.WaitForExit()", "Start-Process os-optics-kit 'node log' -PassThru | Wait-Process", 'Start-Process notepad notes.md; os-optics-kit node log']) assert.equal(rule(command, true), undefined, command)
    for (const command of ['os-optics-kit node log &', 'cd w && nohup os-optics-kit optimize s.json > log 2>&1 &', 'os-optics-kit optimize s.json | tee log & echo started', '(cd w; os-optics-kit optimize s.json) &', 'bash -c "os-optics-kit optimize s.json" &', 'wait; os-optics-kit node log &',
      '{ cd w; os-optics-kit optimize s.json; } &', 'for s in a b; do\n  if [ -f $s ]; then os-optics-kit optimize $s; fi\ndone > log 2>&1 &',
      'bash -c "os-optics-kit optimize s.json &"', "nohup bash -lc 'cd w; os-optics-kit optimize s.json > log &' > /dev/null", "bash <<'EOF'\nos-optics-kit optimize s.json &\nEOF", 'K=os-optics-kit; $K optimize s.json &']) {
      assert.equal(rule(command, false)?.code, 'KIT_IN_BACKGROUND', command)
    }
    for (const command of ['os-optics-kit optimize a.json & os-optics-kit optimize b.json & wait', 'os-optics-kit node log 2>&1 && ls', 'sleep 1 & os-optics-kit node log', 'os-optics-kit node log; ls &', 'os-optics-kit node log &> log', 'os-optics-kit node log |& tee log', 'os-optics-kit node log <&-',
      'os-optics-kit node log; for s in a b; do sleep 1; done &', 'for s in a b; do os-optics-kit optimize $s & done; wait', "os-optics-kit node commit p.json -m 'a & b'",
      'bash -c "os-optics-kit optimize a.json & os-optics-kit optimize b.json & wait"', "env X=1 os-optics-kit node commit p.json -m 'a & b'", "bash run.sh 'os-optics-kit & co'"]) assert.equal(rule(command, false), undefined, command)
    assert.match(rule('os-optics-kit node log &', false, true)!.reason, /without the `&`/)
    assert.equal(rule('os-optics-kit optimize s.json &', false, true)!.code, 'NUMERICAL_ROUTE_REQUIRED')
  })

  test('every OS Optics command of a line is reported', () => {
    for (const [command, pwsh, found] of [
      ["$o = os-optics-kit node log; if ($?) { & 'C:\\b\\os-optics.cmd' project run secret.json }", true, [['os-optics-kit', 'node', 'log'], ['os-optics', 'project', 'run']]],
      ['os-optics-kit node commit a.json && os-optics-kit node commit b.json; os-optics-kit node log', false, [['os-optics-kit', 'node', 'commit'], ['os-optics-kit', 'node', 'log']]],
      ["Start-Process os-optics-kit -ArgumentList 'node','log' -Wait", true, [['os-optics-kit', 'node', 'log']]], ['python a.py; ls', false, [['python']]]] as const) assert.deepEqual(launches(command, pwsh), found, command)
  })

  test('the shell of a member that executes nothing only reads', () => {
    const rule = (command: string, owner: boolean) => inspectionRefusal(command, { owner, pwsh: true })?.code
    for (const command of ['Get-ChildItem -Recurse | Where-Object { $_.Length -gt 1KB } | Sort-Object Length -Descending | Select-Object -First 5', 'gc p.json -TotalCount 20', '(Get-Content p.json -Raw | ConvertFrom-Json).surfaces.Count',
      '$o = os-optics-kit node log; $o | Select-Object -First 20', 'os-optics-kit node show HEAD', 'Set-Location out; ls | select Name', 'Import-Csv m.csv | Group-Object field | % { "$($_.Name): $($_.Count)" }', 'if (Test-Path a.json) { Get-Content a.json } else { "none" }',
      "Compare-Object (Get-Content a.json) (Get-Content b.json) 2>$null", "foreach ($f in 'a','b') { Get-Content \"$f.json\" -Raw }", '[Console]::OutputEncoding = [Text.Encoding]::UTF8; Get-Content -Encoding UTF8 a.md', 'Get-ChildItem | % { $_.Name.ToUpper() }', 'git log -3 --oneline',
      "Select-String -Path *.md -Pattern 'mtf' | ForEach-Object { $_.Line }", "Get-Content (Join-Path out 'a.json')", 'ls | ft', '$n = 0; $n += 1; $n', "switch ($x) { a { ls } }"]) assert.deepEqual([rule(command, true), rule(command, false)], [undefined, undefined], command)
    for (const command of ['os-optics-kit node commit project.json --message x', "$m = 'pick'; os-optics-kit node commit project.json -m $m", 'os-optics-kit node mark HEAD chosen; os-optics-kit node log']) assert.deepEqual([rule(command, true), rule(command, false)], [undefined, 'EXECUTION_RESERVED'], command)
    assert.equal(rule('os-optics-kit node portfolio close', false), 'OWNER_ONLY')
    for (const command of [...PROGRAMS, "Set-Content project.json '{}'", "'{}' > project.json", "'{}' | Out-File project.json", 'ls >> a.txt', 'Copy-Item a b', 'cp a b', 'rm a', 'New-Item x', 'ni x', 'md x', 'Tee-Object a', 'ls | % { Remove-Item $_ }', 'ls | % Delete', '(Get-Item a).Delete()', "(Get-Item a).'Delete'()", '(Get-Item a).$m()', "(Get-Item a).ForEach('Delete')", "[IO.File]::Replace('a', 'b', 'c')", "[IO.StreamWriter]'a'", 'Git diff --ou=a', '(Get-Item a).IsReadOnly = $true',
      '$env:DSH_OSO_DESIGN_ID = "x"; ls', "[IO.File]::WriteAllText('a', 'b')", 'Export-Csv a.csv', 'os-optics-kit edit project.json', 'os-optics-kit node commit (python x)', 'os-optics-kit node commit $file', 'git checkout -- .', 'git diff --output=a', '$x = Copy-Item a b', '"$(Copy-Item a b)"', 'Compress-Archive a b', 'sort -o a b',
      'echo {} > project.json', "$x = '{}' > project.json", 'git diff {} --output=a', 'ls | % { ls } > a', 'ls | % { ls } -End { rm a }']) {
      for (const owner of [true, false]) assert.equal(rule(command, owner), 'EXECUTION_RESERVED', command)
    }
  })

  test('PowerShell itself finds no other commands in these texts', { skip: process.platform !== 'win32' && 'needs PowerShell' }, () => {
    const texts = [...FILES, ...PROGRAMS]
    // Windows PowerShell has no `&&` and no `&` at the end of a command.
    const script = `$texts = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::In.ReadToEnd())) | ConvertFrom-Json
      ConvertTo-Json -Compress -Depth 4 @(foreach ($text in $texts) { $errors = $null
        $tree = [Management.Automation.Language.Parser]::ParseInput($text, [ref]$null, [ref]$errors)
        @{ errors = $errors.Count; names = @($tree.FindAll({ $args[0] -is [Management.Automation.Language.CommandAst] }, $true) | ForEach-Object { $_.GetCommandName() } | Where-Object { $_ }) } })`
    const run = spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-Command', script], { input: Buffer.from(JSON.stringify(texts)).toString('base64'), encoding: 'utf8' })
    assert.equal(run.status, 0, run.stderr)
    const answers: { errors: number; names: string[] }[] = JSON.parse(run.stdout)
    assert.equal(answers.length, texts.length)
    const wrong = answers.flatMap(({ errors, names }, i) => {
      // Behind `.` stands the program itself. Below a depth the reader says "unknown".
      const ours = readPowerShell(texts[i]!).filter(command => !command.expression && !command.keyword).map(({ words }) => cmdletOf(words[0] === '.' ? words.slice(1) : words))
      const missed = names.filter(name => !ours.includes(cmdletOf([name])) && !texts[i]!.startsWith('((('))
      return errors > 0 || missed.length > 0 ? [{ text: texts[i], errors, missed, ours }] : []
    })
    assert.deepEqual(wrong, [])
  })
})
