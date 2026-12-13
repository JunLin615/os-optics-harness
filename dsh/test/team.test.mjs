// Design-team delegation (os-optics-agent issue 12) on the pinned runtime. The
// lead starts a commander-like child, which starts staff of its own: the OS Optics
// common layer must allow that second level, and the runtime's default must not,
// so the test cannot pass vacuously. The model is the loopback stub, answering
// each agent by the task it was given.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createTestHome, nonLoopbackNetwork, overlays, runBrief } from './support/harness.mjs'
import { startStub } from './support/stub-server.mjs'

const BRIEF = 'LEAD-TASK: start a commander for the relay route.'
const CHILD = 'CHILD-TASK: run the relay experiment; ask staff for a judgement.'
const GRANDCHILD = 'GRANDCHILD-TASK: judge the relay result.'

const text = (message) => typeof message.content === 'string' ? message.content : JSON.stringify(message.content)

function teamScript(seen) {
  return (request) => {
    const messages = request.body.messages
    const task = text(messages.find((m) => m.role === 'user') ?? { content: '' })
    const calls = messages.filter((m) => m.role === 'assistant' && (m.tool_calls ?? []).length > 0).length
    const id = (suffix) => `call_${suffix}_${request.step}`
    if (task.includes(GRANDCHILD)) {
      seen.grandchild = true
      return { text: 'GRANDCHILD DONE: the relay result holds.' }
    }
    if (task.includes(CHILD)) {
      if (calls === 0) return { toolCall: { id: id('child_spawn'), name: 'subagent', arguments: { description: 'Judge the result', prompt: GRANDCHILD } } }
      if (calls === 1) {
        seen.childSpawnResult = text(messages.findLast((m) => m.role === 'tool'))
        if (/started subagent/.test(seen.childSpawnResult)) {
          return { toolCall: { id: id('child_wait'), name: 'wait_agent', arguments: { timeout_ms: 60000 } } }
        }
      }
      return { text: 'CHILD DONE.' }
    }
    if (calls === 0) return { toolCall: { id: id('lead_spawn'), name: 'subagent', arguments: { description: 'Relay commander', prompt: CHILD } } }
    if (calls === 1) return { toolCall: { id: id('lead_wait'), name: 'wait_agent', arguments: { timeout_ms: 60000 } } }
    if (calls === 2 && seen.childSpawnResult && /started subagent/.test(seen.childSpawnResult) && !seen.childDone) {
      seen.childDone = true
      return { toolCall: { id: id('lead_wait2'), name: 'wait_agent', arguments: { timeout_ms: 60000 } } }
    }
    return { text: 'TERMINAL: the team reported.' }
  }
}

async function runTeam(label, patches) {
  const home = createTestHome(label)
  const seen = {}
  const stub = await startStub({ script: teamScript(seen) })
  try {
    home.writeProfileLayer('headless', `- id: llm-pi-ai
  config:
    providers:
      deepseek:
        apiKeyEnv: OSO_FIXTURE_TEAM_KEY
        baseURL: ${stub.baseURL}
- id: agent-default-model
  config:
    provider: deepseek
    model: deepseek-v4-pro
`)
    const run = await runBrief({ testHome: home, brief: BRIEF, patches, env: { OSO_FIXTURE_TEAM_KEY: 'fixture-team-key' } })
    assert.deepEqual(stub.violations, [], 'scripted model expectations')
    assert.equal(run.timedOut, false, 'the run ended on its own')
    assert.equal(run.code, 0, `exit code (stderr: ${run.stderr})`)
    assert.deepEqual(nonLoopbackNetwork(run.netlog), [], 'the run reached nothing but the loopback stub')
    return { run, seen }
  } finally {
    await stub.close()
    home.remove()
  }
}

test('headless + common: a lead\'s child can start staff of its own (depth 2 of 3)', async () => {
  const { seen } = await runTeam('team-depth', overlays('common'))
  assert.match(seen.childSpawnResult ?? '', /started subagent/, 'the child started its own staff')
  assert.equal(seen.grandchild, true, 'the staff member ran')
})

test('control: without the OS Optics layer the runtime allows direct children only', async () => {
  const { seen } = await runTeam('team-depth-control', [])
  assert.ok(seen.childSpawnResult, 'the child tried to start staff')
  assert.doesNotMatch(seen.childSpawnResult, /started subagent/, 'the runtime default refuses the second level')
  assert.match(seen.childSpawnResult, /depth/i, `refused for depth: ${seen.childSpawnResult}`)
  assert.notEqual(seen.grandchild, true)
})
