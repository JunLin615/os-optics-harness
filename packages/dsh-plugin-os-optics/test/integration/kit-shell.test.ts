/**
 * The real Kit in the agent's own sandboxed shell, with worker processes: on Windows the sandbox refuses the pipes that
 * Python's `multiprocessing` opens for them (os-optics-kit#195), which no test outside that shell can see.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { sh, SHELL } from '../support/agent-shell.ts'
import { fixture } from '../support/headless-run.ts'
// @ts-expect-error -- plain ESM mock
import { scriptMarker } from '../fixtures/mock-model/server.mjs'

const BIN = process.env.OS_OPTICS_KIT_BIN_DIR ?? ''
const SWEEP = { parameters: [{ name: 'shift', unit: 'mm', values: [0, 0.1, 0.2],
  ops: [{ op: 'transform', selector: { ids: ['SRC'] }, translation_mm: ['$value', 0, 0] }] }] }

test('a study with two worker processes runs', { skip: BIN === '' && 'set OS_OPTICS_KIT_BIN_DIR to a folder holding a real os-optics-kit' }, async (t) => {
  const { run } = await fixture(t, { kit: BIN })
  const done = await run(scriptMarker({ steps: [
    [{ tool: 'write', args: { file_path: 'sweep.json', content: JSON.stringify(SWEEP) } }],
    [sh('os-optics-kit cases copy detector-measurements --dest case')],
    [sh('os-optics-kit sweep sweep.json --base case/detector-measurements/project.json --out study --workers 2')],
  ], final: 'Swept.' }))
  done.ok()
  const calls = new Set(done.trace.filter(row => row.type === 'tool/call' && row.data.name === SHELL).map(row => row.data.callId))
  const results = done.trace.filter(row => row.type === 'tool/result' && calls.has(row.data.message.toolCallId))
    .map(row => row.data.message.content.map((part: { text?: string }) => part.text ?? '').join(''))
  assert.equal(results.length, 2, done.diagnostic)
  assert.match(results[1], /"status":"COMPLETED"[^]*"PASS":3/, results.join('\n'))
})
