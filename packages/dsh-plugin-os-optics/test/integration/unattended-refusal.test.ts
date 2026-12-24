/** The runtime's own sandbox and approval service: a blocked write and a refused request for wider access. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { NOBODY_ASKED, NO_WIDER_ACCESS } from '../../src/unattended-refusal.ts'
import { fixture } from '../support/headless-run.ts'
// @ts-expect-error -- plain ESM mock
import { scriptMarker } from '../fixtures/mock-model/server.mjs'

test('nobody is said to have refused, and the run goes on', { skip: process.platform === 'win32' && 'the script is for bash' }, async (t) => {
  const { run, root } = await fixture(t)
  const outside = join(root, 'outside.txt')
  const command = `printf x > '${outside}'`
  const done = await run(scriptMarker({ steps: [
    [{ tool: 'bash', args: { command, description: 'write outside' } }],
    [{ tool: 'bash', args: { command, description: 'write outside', sandbox_permissions: 'danger-full-access', justification: 'The file belongs there.' } }],
    [{ tool: 'write', args: { file_path: outside, content: 'x' } }],
  ], final: 'Went on without it.' }))
  done.ok()
  const results = done.trace.filter(row => row.type === 'tool/result').map(row => JSON.stringify(row.data))
  assert.equal(results.length, 3, done.diagnostic)
  assert.ok(results[0]!.includes('[sandbox: file access denied under workspace-write mode]') && results[0]!.includes(NO_WIDER_ACCESS), results[0])
  assert.ok(results[1]!.includes(NOBODY_ASKED), results[1])
  assert.ok(results[2]!.includes(NO_WIDER_ACCESS), results[2])
  for (const result of results) assert.ok(!/escalation available|user rejected/.test(result), result)
  assert.equal(existsSync(outside), false)
  assert.equal(done.events.at(-1)?.text, 'Went on without it.')
})
