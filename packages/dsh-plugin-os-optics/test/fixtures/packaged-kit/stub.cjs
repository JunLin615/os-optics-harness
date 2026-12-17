// Stand-in for the packaged Kit's entry file in tests (test/support/packaged-kit.ts writes the launcher that runs it):
// <root>/runtime/python/python.exe on Windows, <root>/bin/os-optics-kit on POSIX. Called as
//   node stub.cjs <kit-shim> <expected prefix as JSON> <argv...>
// it appends what the host gave it (the full argv, working directory and the identity, Python and OS Optics
// variables) to `.oso-shim/packaged.jsonl` in the working directory, refuses an argv that does not start with the
// expected prefix (`-s -P -m os_optics_kit` for the packaged Python), and runs the Kit shim with the rest, in the same
// directory and environment.
'use strict'
const { appendFileSync, mkdirSync } = require('node:fs')
const { join } = require('node:path')
const { spawnSync } = require('node:child_process')

const [shim, prefixJson, ...argv] = process.argv.slice(2)
const prefix = JSON.parse(prefixJson)
const cwd = process.cwd()
const env = Object.fromEntries(Object.entries(process.env)
  .filter(([key]) => /^(DSH_|OS_OPTICS_|PYTHON|OPENSCI_|MPL)/i.test(key) && key !== 'DSH_HOME'))
mkdirSync(join(cwd, '.oso-shim'), { recursive: true })
appendFileSync(join(cwd, '.oso-shim', 'packaged.jsonl'), JSON.stringify({ argv, cwd, env }) + '\n')
if (prefix.some((arg, index) => argv[index] !== arg)) {
  process.stderr.write(JSON.stringify({ error: { code: 'STUB_PREFIX', message: `expected ${prefixJson}` } }) + '\n')
  process.exit(2)
}
const run = spawnSync(process.execPath, [shim, ...argv.slice(prefix.length)], { stdio: 'inherit' })
process.exit(run.status ?? 1)
