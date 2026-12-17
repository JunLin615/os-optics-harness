// Design-team delegation (os-optics-agent issue 12) on the pinned runtime. Depth is
// one Host setting (Settings -> Subagent `maxDepth`); no delegation tool sets its
// own. OS Optics ships its default in the workbench plugin's bundle patch
// (packages/dsh-plugin-os-optics/cordis.patch.yml, generated from the policy's
// tuning). This test checks that mechanism end to end in the headless profile:
// with the Host row the plugin bundle ships, a lead's child starts staff of its
// own (the nested roles need it); with the runtime default it is refused, so the
// test cannot pass vacuously. The model is the loopback stub, answering each agent
// by the task it was given.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createTestHome, nonLoopbackNetwork, overlays, runBrief } from './support/harness.mjs'
import { startStub } from './support/stub-server.mjs'
import yaml from 'js-yaml'

// The workbench plugin's bundle patch: the product default for the Host subagent row.
const PLUGIN_BUNDLE = path.join(import.meta.dirname, '..', '..', 'packages', 'dsh-plugin-os-optics', 'cordis.patch.yml')
const bundleSubagentRow = () => yaml.load(fs.readFileSync(PLUGIN_BUNDLE, 'utf8')).find((row) => row.id === 'subagent')

const BRIEF = 'LEAD-TASK: start a commander for the relay route.'
const CHILD = 'CHILD-TASK: run the relay experiment; ask staff for a judgement.'
const GRANDCHILD = 'GRANDCHILD-TASK: judge the relay result.'

const text = (message) => typeof message.content === 'string' ? message.content : JSON.stringify(message.content)

function teamScript(seen) {
  return (request, index) => {
    const messages = request.body.messages
    const task = text(messages.find((m) => m.role === 'user') ?? { content: '' })
    const calls = messages.filter((m) => m.role === 'assistant' && (m.tool_calls ?? []).length > 0).length
    const id = (suffix) => `call_${suffix}_${index}`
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

// The Host subagent row exactly as the plugin bundle ships it.
function hostDepthLayer(dir) {
  const file = path.join(dir, 'host-depth.patch.yml')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(file, yaml.dump([bundleSubagentRow()]))
  return file
}

test('the plugin bundle\'s depth default leaves room for the nested roles (lead -> commander -> staff)', () => {
  const row = bundleSubagentRow()
  assert.ok(Number.isSafeInteger(row?.config?.maxDepth), 'the plugin bundle sets the Host depth')
  assert.ok(row.config.maxDepth >= 2, `depth ${row.config.maxDepth} lets a commander start staff`)
})

test('headless: with the Host depth the plugin bundle ships, a lead\'s child starts staff (depth 2)', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oso-team-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const { seen } = await runTeam('team-depth', [...overlays('common'), hostDepthLayer(dir)])
  assert.match(seen.childSpawnResult ?? '', /started subagent/, 'the child started its own staff')
  assert.equal(seen.grandchild, true, 'the staff member ran')
})

test('control: with the common layer alone the runtime allows direct children only', async () => {
  const { seen } = await runTeam('team-depth-control', overlays('common'))
  assert.ok(seen.childSpawnResult, 'the child tried to start staff')
  assert.doesNotMatch(seen.childSpawnResult, /started subagent/, 'the runtime default refuses the second level')
  assert.match(seen.childSpawnResult, /depth/i, `refused for depth: ${seen.childSpawnResult}`)
  assert.notEqual(seen.grandchild, true)
})
