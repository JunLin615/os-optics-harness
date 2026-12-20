// Smoke probe for the packaged Kit launch (team-observer.ts `resolveKitCommand`), for an extracted OS Optics folder,
// on Windows above all. Run it with the folder's own Node.js, from a scratch folder (it writes a Kit team record
// there):
//   <folder>\runtime\node\node.exe <this file> <folder>        (POSIX: <folder>/runtime/node/bin/node)
// It loads the resolver from this checkout's src/ (the installed plugin, lib/index.js, is one esbuild bundle that
// exports only the plugin entry points), resolves the Kit for this process's environment with OS_OPTICS_ROOT set to
// <folder>, as the launcher sets it, and prints the decision. Then it starts the resolved command the way the
// host-started review does (runKitProcess: execFile, no shell, the arguments as an array): `--version`, and
// `team init --text <TEXT>` with a text full of characters that cmd.exe or a shell would read, and checks that the
// Kit recorded that text byte for byte. It also says whether the folder's installed plugin bundle already contains
// the packaged launch (it does once the folder was built from a Harness with this change).
// Exit 0 when every check passed; the last line is `PROBE PASS` or `PROBE FAIL: <reasons>`.
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const folder = process.argv[2]
if (folder === undefined || folder === '') {
  process.stderr.write('usage: node kit-launch-probe.mjs <extracted OS Optics folder>\n')
  process.exit(2)
}
const root = resolve(folder)
const m = await import(new URL('../../src/team-observer.ts', import.meta.url).href)
const TEXT = 'Probe 光学 🔭 "532 nm" C:\\Program Files\\x\\ & | < > ^ % ! ( ) $ ` ; %PATH% !PATH! $HOME \'single\' end\\'
const problems = []

// The launcher's environment for this check: the folder, and UTF-8 Python I/O (child_environment sets both).
const env = { ...process.env, OS_OPTICS_ROOT: root, PYTHONUTF8: '1' }
const resolved = await m.resolveKitCommand({ env })
console.log(JSON.stringify({ platform: process.platform, node: process.version, resolved }, null, 1))
if ('missing' in resolved) {
  problems.push(`the Kit was not resolved (${resolved.missing})`)
} else {
  if (resolved.via !== 'packaged') problems.push(`resolved via ${resolved.via}, not the packaged Kit`)
  const expected = process.platform === 'win32' ? join(root, 'runtime', 'python', 'python.exe') : join(root, 'bin', 'os-optics-kit')
  if (resolved.file !== expected) problems.push(`resolved ${resolved.file}, expected ${expected}`)
  const kitEnv = m.kitProcessEnv(env, resolved)
  const run = args => m.runKitProcess(resolved.file, [...resolved.args, ...args], { cwd: process.cwd(), env: kitEnv })
  const version = await run(['--version'])
  console.log(JSON.stringify({ args: ['--version'], exit: version.exit, stdout: version.stdout.trim(),
                               stderr: version.stderr.trim().slice(-500) }))
  if (version.exit !== 0) problems.push(`--version exited ${version.exit}`)
  const init = await run(['team', 'init', '--text', TEXT, '--source', 'kit launch probe'])
  console.log(JSON.stringify({ args: ['team', 'init', '--text', TEXT, '--source', 'kit launch probe'], exit: init.exit,
                               stdout: init.stdout.trim().slice(-500), stderr: init.stderr.trim().slice(-500) }))
  const journal = join(process.cwd(), '.os-optics', 'team', 'journal.jsonl')
  const recorded = existsSync(journal)
    ? readFileSync(journal, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line))
      .filter(event => event.type === 'ledger' && event.kind === 'requirement' && event.source === 'kit launch probe')
      .at(-1)?.text
    : undefined
  const identical = recorded === TEXT
  console.log(JSON.stringify({ sent: TEXT, recorded, identical }))
  if (init.exit !== 0) problems.push(`team init exited ${init.exit} (a scratch folder without a team record is needed)`)
  else if (!identical) problems.push('the Kit did not record the text byte for byte')
}
const installed = join(root, 'data', 'dsh', 'profiles', 'web', 'node_modules', '@os-optics', 'dsh-plugin-os-optics', 'lib', 'index.js')
const bundled = existsSync(installed) ? readFileSync(installed, 'utf8') : ''
const hasFix = bundled.includes('resolveKitCommand') && bundled.includes('OS_OPTICS_ROOT') && bundled.includes('os_optics_kit')
console.log(JSON.stringify({ installedPlugin: installed, exists: bundled !== '', hasPackagedKitLaunch: hasFix }))
if (!hasFix) problems.push('the installed plugin bundle predates the packaged Kit launch')
console.log(problems.length === 0 ? 'PROBE PASS' : `PROBE FAIL: ${problems.join('; ')}`)
process.exit(problems.length === 0 ? 0 : 1)
