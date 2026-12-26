/**
 * The real Kit in the agent's own sandboxed shell, with worker processes: on Windows the sandbox refuses the pipes that
 * Python's `multiprocessing` opens for them (os-optics-kit#195), which no test outside that shell can see.
 */
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { sh, SHELL, WINDOWS } from '../support/agent-shell.ts'
import { fixture } from '../support/headless-run.ts'
// @ts-expect-error -- plain ESM mock
import { scriptMarker } from '../fixtures/mock-model/server.mjs'

const BIN = process.env.OS_OPTICS_KIT_BIN_DIR ?? ''
const SWEEP = { parameters: [{ name: 'shift', unit: 'mm', values: [0, 0.1, 0.2],
  ops: [{ op: 'transform', selector: { ids: ['SRC'] }, translation_mm: ['$value', 0, 0] }] }] }

const skip = BIN === '' && 'set OS_OPTICS_KIT_BIN_DIR to a folder holding a real os-optics-kit'

/** The study through the agent's shell, with `first` shell calls before it; the text of every shell result. */
async function study(t: TestContext, first: string[] = [], rows = ''): Promise<string[]> {
  const { run } = await fixture(t, { kit: BIN, rows })
  const done = await run(scriptMarker({ steps: [
    ...first.map(command => [sh(command)]),
    [{ tool: 'write', args: { file_path: 'sweep.json', content: JSON.stringify(SWEEP) } }],
    [sh('os-optics-kit cases copy detector-measurements --dest case')],
    [sh('os-optics-kit sweep sweep.json --base case/detector-measurements/project.json --out study --workers 2')],
  ], final: 'Swept.' }))
  done.ok()
  const calls = new Set(done.trace.filter(row => row.type === 'tool/call' && row.data.name === SHELL).map(row => row.data.callId))
  const results = done.trace.filter(row => row.type === 'tool/result' && calls.has(row.data.message.toolCallId))
    .map(row => row.data.message.content.map((part: { text?: string }) => part.text ?? '').join(''))
  assert.equal(results.length, first.length + 2, done.diagnostic)
  assert.match(results.at(-1)!, /"status":"COMPLETED"[^]*"PASS":3/, results.join('\n'))
  return results
}

test('a study with two worker processes runs', { skip }, async (t) => {
  await study(t)
})

/**
 * Windows PowerShell 5.1, the shell the runtime takes on a machine without PowerShell 7 (`@deepseek-ai/dsh-pwsh-local`
 * resolvePwshPath), chosen here through the shell executor's own `pwshPath` setting (its `pwsh-sandbox` row).
 */
if (WINDOWS) {
  test('the same study in Windows PowerShell 5.1', { skip }, async (t) => {
    const powershell = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    const results = await study(t, ['$PSVersionTable.PSVersion.ToString()'], `- id: pwsh-sandbox\n  config:\n    pwshPath: ${JSON.stringify(powershell)}\n`)
    assert.match(results[0]!, /^5\.1\./m, 'the agent\'s shell is Windows PowerShell 5.1')
  })
}
