/**
 * Read-only PowerShell on Windows (series patch "Read-only PowerShell"). PowerShell writes its script-policy probe to temp at startup; the
 * read-only sandbox refused that, so it started in ConstrainedLanguage: the executor's UTF-8 preamble failed, and
 * cmdlets printed in the console's code page. The test takes the pinned runtime's sandbox sources from the workbench
 * plugin's node_modules, applies the patch and runs the real ACL runner on Windows (Node runs the TypeScript).
 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { readDesktopFile, readSeries } from '../scripts/lib/apply.mjs'
import { spawnGit } from '../scripts/lib/git.mjs'
import { desktopDirectory, harnessRoot, patchesDirectory } from '../scripts/lib/paths.mjs'
import { temporaryDirectory } from './support.mjs'

const PACKAGE = ['packages', 'sandbox', 'sandbox-windows-acl']
const MODULES = join(harnessRoot(desktopDirectory()), 'packages', 'dsh-plugin-os-optics', 'node_modules')
const PUBLISHED = join(MODULES, '@deepseek-ai', 'dsh-sandbox-windows-acl')
// The preamble dsh-pwsh-local puts before every command.
const PREAMBLE = '[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); $OutputEncoding = [System.Text.UTF8Encoding]::new($false); '

/** The published sandbox package's sources with the patch applied. @returns the runner's path. */
function patchedRunner(t) {
  const tree = temporaryDirectory(t, 'oso-desktop-acl-')
  const folder = join(tree, ...PACKAGE)
  mkdirSync(folder, { recursive: true })
  cpSync(join(PUBLISHED, 'src'), join(folder, 'src'), { recursive: true })
  cpSync(join(PUBLISHED, 'package.json'), join(folder, 'package.json'))
  const patch = readSeries(desktopDirectory()).find(name => name.includes('Read-only-PowerShell'))
  const applied = spawnGit(['apply', '-'], {
    cwd: tree, encoding: 'utf8', input: readDesktopFile(join(patchesDirectory(desktopDirectory()), patch)),
    env: { ...process.env, GIT_CEILING_DIRECTORIES: dirname(tree) },
  })
  assert.equal(applied.status, 0, applied.stderr)
  // The temporary folder's removal takes the link away, not what it points to.
  symlinkSync(MODULES, join(folder, 'node_modules'), 'junction')
  return join(folder, 'src', 'runner.ts')
}

test('a read-only PowerShell keeps its full language and UTF-8 output, and may still write nothing', {
  skip: process.platform !== 'win32' ? 'Windows only' : !existsSync(PUBLISHED) ? 'the workbench plugin is not installed' : false,
}, (t) => {
  const runner = patchedRunner(t)
  const root = temporaryDirectory(t, 'oso-desktop-ro-')
  const workspace = join(root, '工作区')
  const temp = join(root, 'temp')
  for (const folder of [workspace, temp]) mkdirSync(folder)
  writeFileSync(join(workspace, '说明.txt'), 'x')
  const powershell = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  // Without `PSModulePath`: under PowerShell 7 (the workflow's shell) it names 7's modules, which 5.1 cannot load.
  const run = (argv, mode = 'read-only', entry = runner) => {
    const done = spawnSync(process.execPath, [entry, '--workspace', workspace, '--temp', temp, '--mode', mode, '--', ...argv],
      { cwd: workspace, encoding: 'utf8', timeout: 60_000, env: { ...process.env, TEMP: temp, TMP: temp, PSModulePath: undefined } })
    t.diagnostic(JSON.stringify({ argv: argv.at(-1).replace(PREAMBLE, ''), status: done.status, stdout: done.stdout, stderr: done.stderr }))
    return done
  }
  const shell = (command, mode, entry, program = powershell) => run([program, '-NoLogo', '-NoProfile', '-NonInteractive', '-Command', PREAMBLE + command], mode, entry)

  const before = shell('$ExecutionContext.SessionState.LanguageMode', 'read-only', join(PUBLISHED, 'lib', 'runner.js'))
  assert.equal(before.stdout.trim(), 'ConstrainedLanguage', 'the published runner: when this changes, the patch can go')

  const after = shell("$ExecutionContext.SessionState.LanguageMode; (Get-ChildItem -Name); $env:TEMP; $env:TMP; (Get-FileHash 说明.txt).Algorithm; @(Get-ChildItem env:OSO_AMBIENT*).Count; $ExecutionContext.SessionState.LanguageMode")
  assert.equal(after.status, 0, after.stderr)
  assert.equal(after.stderr, '', 'no preamble error')
  assert.deepEqual(after.stdout.trim().split(/\r?\n/), ['FullLanguage', '说明.txt', temp, temp, 'SHA256', '0', 'FullLanguage'])
  assert.deepEqual(readdirSync(temp).filter(entry => entry.startsWith('dsh-ps-')), [], 'the folder goes with the command')

  const seven = join(process.env.ProgramFiles ?? 'C:\\Program Files', 'PowerShell', '7', 'pwsh.exe')
  if (existsSync(seven)) {
    const command = '$ExecutionContext.SessionState.LanguageMode; (Get-ChildItem -Name)'
    assert.match(shell(command, 'read-only', join(PUBLISHED, 'lib', 'runner.js'), seven).stdout, /^ConstrainedLanguage/)
    const done = shell(command, 'read-only', runner, seven)
    assert.deepEqual([done.stdout.trim().split(/\r?\n/), done.stderr], [['FullLanguage', '说明.txt'], ''])
  }

  // What stays refused: the workspace and temp, also for the programs the command starts.
  const writes = shell([
    ['workspace', '(Join-Path $PWD new.txt)'], ['existing', '(Join-Path $PWD 说明.txt)'], ['temp', '(Join-Path $env:TEMP new.txt)'],
  ].map(([label, path]) => `try { [IO.File]::WriteAllText(${path}, 'y'); '${label} written' } catch { '${label} refused' }`).join('; ')
    + "; try { [void][IO.Directory]::CreateDirectory((Join-Path $env:TEMP sub)); 'folder written' } catch { 'folder refused' }")
  assert.deepEqual(writes.stdout.trim().split(/\r?\n/), ['workspace refused', 'existing refused', 'temp refused', 'folder refused'])
  assert.deepEqual(readdirSync(workspace), ['说明.txt'])
  assert.equal(readFileSync(join(workspace, '说明.txt'), 'utf8'), 'x')
  assert.deepEqual(readdirSync(temp).filter(entry => entry !== 'dsh-acl-locks'), [])

  // Python may look for a free name for ever in a temp that takes files but no folders.
  if (spawnSync('python', ['-c', ''], { timeout: 60_000 }).status === 0) {
    const python = shell('python -c "import sys, tempfile; print(sys.version); tempfile.mkdtemp()"; exit $LASTEXITCODE')
    assert.deepEqual([python.status, /No usable temporary directory/.test(python.stderr)], [1, true], `${python.error}`)
  }

  // Another program keeps the ambient temp; workspace-write is as before.
  const command = process.env.ComSpec ?? 'cmd.exe'
  assert.equal(run([command, '/d', '/c', 'echo %TEMP%']).stdout.trim(), temp)
  const write = shell("Set-Content -Path made.txt -Value y; $ExecutionContext.SessionState.LanguageMode", 'workspace-write')
  assert.equal(write.stdout.trim(), 'FullLanguage', write.stderr)
  assert.ok(existsSync(join(workspace, 'made.txt')))
})
