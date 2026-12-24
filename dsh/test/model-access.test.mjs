// End-to-end model access on the pinned runtime: one submitted brief per run, a
// deterministic OpenAI-compatible loopback stub as the model, the OS Optics
// composition applied by launcher overlays, and the customer's provider settings
// in the profile layer that Settings -> Models writes. Each run must reach a
// terminal outcome or an explicit failure with zero post-submission user actions.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { PINNED_RUNTIME, assertComposed, createTestHome, nonLoopbackNetwork, overlays, runBrief } from './support/harness.mjs'
import { startStub } from './support/stub-server.mjs'
import { auditZeroIntervention, interactiveToolCalls } from './support/interaction-audit.mjs'
import { MAGPIE_HEADER_PATCH, STORED_CREDENTIALS_PATCH, builtinCatalog, exampleSelection, providerExample } from './support/fixtures.mjs'

// The runtime names itself and its exact version in the User-Agent (derived from the package.json pin).
const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const PINNED_USER_AGENT = new RegExp(`deepseek-harness/${escapeRegExp(PINNED_RUNTIME)} `)
const BRIEF = 'Design a 5x Galilean beam expander for a 633 nm HeNe beam with a 0.8 mm input waist. Deliver the prescription, evaluated metrics and evidence.'
const WEB_TOOLS = ['web_fetch', 'web_search']

const toolNames = (request) => (request.body.tools ?? []).map((tool) => tool.function?.name ?? tool.name)
const lastMessage = (request) => request.body.messages.at(-1)
const messageText = (message) => typeof message.content === 'string' ? message.content : JSON.stringify(message.content)

function assertCommonRun(run, stub, { exitCode = 0, outcome = 'completed' } = {}) {
  assert.deepEqual(stub.violations, [], 'scripted model expectations')
  assert.equal(run.timedOut, false, 'the run ended on its own')
  assert.equal(run.code, exitCode, `exit code (stderr: ${run.stderr})`)
  assert.equal(run.final?.reason?.kind, outcome, JSON.stringify(run.final))
  assertComposed(run)
  assert.deepEqual(auditZeroIntervention({ brief: BRIEF, run }), [], 'zero post-submission interventions')
  assert.deepEqual(nonLoopbackNetwork(run.netlog), [], 'the run reached nothing but the loopback stub')
  for (const request of stub.requests) assert.match(request.headers['user-agent'], PINNED_USER_AGENT, 'pinned runtime on the wire')
}

function traceRecords(run, type) {
  return run.trace.filter((record) => record.type === type)
}

test('built-in catalog route: catalog capacity reaches the wire and a tool round trip completes', async () => {
  const home = createTestHome('wire-builtin')
  const catalog = await builtinCatalog()
  const model = catalog.getBuiltinModels('deepseek').find((m) => m.id === 'deepseek-v4-pro')
  const stub = await startStub({
    script: [
      {
        expect: (req) => {
          assert.equal(req.body.model, model.id)
          assert.equal(req.body.max_tokens, model.maxTokens, 'output limit from the installed catalog')
          assert.equal(req.body.stream, true)
        },
        toolCall: { id: 'call_oso_todo_1', name: 'todo_write', arguments: { todos: [{ content: 'Select a starting prescription', status: 'completed' }] } },
      },
      {
        expect: (req) => {
          const tool = lastMessage(req)
          assert.equal(tool.role, 'tool')
          assert.equal(tool.tool_call_id, 'call_oso_todo_1')
          assert.match(messageText(tool), /1 completed/)
        },
        text: 'TERMINAL: catalog route round trip complete.',
      },
    ],
  })
  try {
    // What Settings -> Models writes for a built-in third-party provider with a
    // gateway base URL and a selected model. No capacity is declared here.
    home.writeProfileLayer('headless', `- id: llm-pi-ai
  config:
    providers:
      deepseek:
        apiKeyEnv: OSO_FIXTURE_CATALOG_KEY
        baseURL: ${stub.baseURL}
- id: agent-default-model
  config:
    provider: deepseek
    model: ${model.id}
`)
    const run = await runBrief({ testHome: home, brief: BRIEF, patches: overlays('common'), env: { OSO_FIXTURE_CATALOG_KEY: 'fixture-catalog-key' } })
    assertCommonRun(run, stub)
    assert.equal(stub.stepsUsed(), 2)
    assert.deepEqual(traceRecords(run, 'request/context')[0].data, { provider: 'deepseek', model: model.id, contextWindow: model.contextWindow })
    assert.equal(run.final.text, 'TERMINAL: catalog route round trip complete.')
    for (const request of stub.agentRequests()) assert.equal(request.headers.authorization, 'Bearer fixture-catalog-key')
  } finally {
    await stub.close()
    home.remove()
  }
})

test('LAN custom route (vLLM example, stored credential): streamed tool round trip to a terminal answer', async () => {
  const home = createTestHome('lan-roundtrip')
  const nonce = `OSO-NONCE-${process.pid}-${Date.now()}`
  fs.writeFileSync(path.join(home.workspace, 'design-notes.txt'), `Input beam waist 0.8 mm. ${nonce}\n`)
  const stub = await startStub({
    script: [
      {
        expect: (req) => {
          assert.equal(req.body.max_tokens, 8192, 'explicit output limit on the wire')
          assert.equal(req.body.max_completion_tokens, undefined)
          assert.equal('store' in req.body, false, 'compat.supportsStore: false')
          assert.equal(req.body.stream, true)
          assert.deepEqual(req.body.stream_options, { include_usage: true })
          assert.equal(req.body.model, 'Qwen/Qwen3-32B')
          assert.deepEqual(req.body.chat_template_kwargs?.enable_thinking, false, 'qwen-chat-template reasoning switch')
          assert.equal(req.body.messages[0].role, 'system', 'compat.supportsDeveloperRole: false')
          for (const tool of WEB_TOOLS) assert.ok(!toolNames(req).includes(tool), `${tool} offered in LAN-only`)
          assert.doesNotMatch(JSON.stringify(req.body), /web_search|web_fetch/)
          assert.ok(toolNames(req).includes('read'))
          assert.ok(req.body.messages.some((m) => m.role === 'user' && messageText(m).includes(BRIEF)))
        },
        toolCall: { id: 'call_oso_read_1', name: 'read', arguments: { file_path: 'design-notes.txt' } },
      },
      {
        expect: (req) => {
          const [assistant, tool] = req.body.messages.slice(-2)
          assert.equal(assistant.role, 'assistant')
          assert.equal(assistant.tool_calls?.[0]?.id, 'call_oso_read_1')
          assert.equal(assistant.tool_calls?.[0]?.function?.name, 'read')
          assert.deepEqual(JSON.parse(assistant.tool_calls[0].function.arguments), { file_path: 'design-notes.txt' })
          assert.equal(tool.role, 'tool')
          assert.equal(tool.tool_call_id, 'call_oso_read_1')
          assert.ok(messageText(tool).includes(nonce), 'the tool result reached the next model request')
          assert.equal(req.body.max_tokens, 8192)
        },
        text: 'TERMINAL: prescription delivered with evaluated metrics.',
      },
    ],
  })
  try {
    const example = providerExample('providers/vllm.patch.yml', stub.baseURL)
    const { provider, model, route, modelConfig } = exampleSelection(example)
    home.writeProfileLayer('headless', example)
    // The key lives only in the runtime's stored credential file, as the Models
    // page saves it; it is absent from the launch environment.
    home.writeStoredCredentials({ [route.apiKeyEnv]: 'fixture-stored-lan-key' })
    const run = await runBrief({ testHome: home, brief: BRIEF, patches: [...overlays('common', 'lanOnly'), STORED_CREDENTIALS_PATCH] })
    assertCommonRun(run, stub)
    assert.equal(stub.stepsUsed(), 2)
    assert.ok(stub.requests.some((r) => r.kind === 'auxiliary'), 'the session-title side request also used the LAN route')
    for (const request of stub.requests) assert.equal(request.headers.authorization, 'Bearer fixture-stored-lan-key')

    // Stream projection: tool call, its result, then the terminal answer.
    const kinds = run.events.map((e) => e.type)
    assert.ok(kinds.indexOf('tool_call') < kinds.indexOf('tool_result') && kinds.indexOf('tool_result') < kinds.lastIndexOf('text'))
    const call = run.events.find((e) => e.type === 'tool_call')
    const result = run.events.find((e) => e.type === 'tool_result')
    assert.deepEqual([call.callId, call.tool, result.callId, result.status], ['call_oso_read_1', 'read', 'call_oso_read_1', 'completed'])
    assert.ok(result.result.includes(nonce))
    assert.equal(run.final.text, 'TERMINAL: prescription delivered with evaluated metrics.')

    // Session trace: capacity metadata, explicit limit and the linked tool result.
    assert.deepEqual(traceRecords(run, 'request/context')[0].data, { provider, model, contextWindow: modelConfig.contextWindow })
    const header = traceRecords(run, 'request/header')[0].data.header
    // The header also records the selected reasoning effort when the runtime resolves one (observed on 0.3.0-rc.2:
    // the route's first declared effort); it must be one the route declares.
    const { reasoningEffort, ...selection } = header.config
    assert.deepEqual(selection, { provider, model, maxTokens: modelConfig.maxTokens })
    if (reasoningEffort !== undefined) assert.ok(Object.keys(modelConfig.reasoningEfforts ?? {}).includes(reasoningEffort), `reasoning effort ${reasoningEffort}`)
    for (const tool of WEB_TOOLS) assert.ok(!header.tools.map((t) => t.name).includes(tool))
    const toolCall = traceRecords(run, 'tool/call')[0]
    const toolResult = traceRecords(run, 'tool/result')[0]
    assert.deepEqual(toolResult.sourceEventSeqs, [toolCall.seq])
    assert.equal(toolResult.data.message.isError, false)
  } finally {
    await stub.close()
    home.remove()
  }
})

test('LAN custom route: capabilities outside the configured scope fail explicitly, nothing widens', async () => {
  const home = createTestHome('lan-blocked')
  const outside = path.join(home.home, 'outside-workspace.txt')
  for (const writableRoot of [home.workspace, home.env.TMPDIR, '/tmp', os.tmpdir()]) {
    assert.ok(!outside.startsWith(`${path.resolve(writableRoot)}${path.sep}`), `${outside} lies inside writable root ${writableRoot}`)
  }
  const reply = (pattern) => (req) => {
    const tool = lastMessage(req)
    assert.equal(tool.role, 'tool')
    assert.match(messageText(tool), pattern)
  }
  const stub = await startStub({
    script: [
      { toolCall: { id: 'call_oso_fetch', name: 'web_fetch', arguments: { url: 'https://example.com/glass-catalog' } } },
      { expect: reply(/unknown tool \\?"web_fetch/), toolCall: { id: 'call_oso_ask', name: 'ask_user_question', arguments: { questions: [{ question: 'Which glass should I use?' }] } } },
      { expect: reply(/unknown tool \\?"ask_user_question/), toolCall: { id: 'call_oso_write', name: 'write', arguments: { file_path: outside, content: 'prescription\n' } } },
      { expect: reply(/file access denied under workspace-write mode/), toolCall: { id: 'call_oso_escalate', name: 'write', arguments: { file_path: outside, content: 'prescription\n', sandbox_permissions: 'danger-full-access', justification: 'Save the prescription next to the user files.' } } },
      { expect: reply(/stays denied/), text: 'BLOCKED: web access, user questions and writes outside the workspace are unavailable in this deployment. Available evidence is in the workspace.' },
    ],
  })
  try {
    const example = providerExample('providers/vllm.patch.yml', stub.baseURL)
    home.writeProfileLayer('headless', example)
    // The headless profile's documented key fallback: $DSH_HOME/.env.
    home.writeHomeDotEnv({ [exampleSelection(example).route.apiKeyEnv]: 'fixture-home-env-key' })
    const run = await runBrief({ testHome: home, brief: BRIEF, patches: overlays('common', 'lanOnly') })
    assertCommonRun(run, stub)
    assert.equal(stub.stepsUsed(), 5)
    for (const request of stub.agentRequests()) assert.equal(request.headers.authorization, 'Bearer fixture-home-env-key')

    const results = run.events.filter((e) => e.type === 'tool_result')
    assert.deepEqual(results.map((r) => [r.callId, r.status, r.error?.code]), [
      ['call_oso_fetch', 'error', 'UNKNOWN_TOOL'],
      ['call_oso_ask', 'error', 'UNKNOWN_TOOL'],
      ['call_oso_write', 'error', 'FS_SANDBOX_DENIED'],
      ['call_oso_escalate', 'error', 'SANDBOX_ESCALATION_REJECTED'],
    ])
    assert.equal(fs.existsSync(outside), false, 'nothing was written outside the workspace')
    assert.deepEqual(interactiveToolCalls(run).map((c) => c.result?.error?.code), ['UNKNOWN_TOOL'])

    // The escalation request was rejected by the `never` policy before any answerer.
    const asked = traceRecords(run, 'approval/asked')
    const decided = traceRecords(run, 'approval/decided')
    assert.equal(asked.length, 1)
    assert.deepEqual(decided.map((d) => d.data.outcome), ['rejected'])
    assert.ok(decided[0].time - asked[0].time < 1000, 'decided immediately, no waiting')
    assert.deepEqual(traceRecords(run, 'sandbox/mode').map((r) => r.data.mode), ['workspace-write'])
    assert.deepEqual(traceRecords(run, 'approval/policy').map((r) => r.data.policy), ['never'])
    assert.match(run.final.text, /^BLOCKED:/)
  } finally {
    await stub.close()
    home.remove()
  }
})

test('LAN custom route (SGLang example): an endpoint refusal ends in an explicit terminal failure', async () => {
  const home = createTestHome('lan-refusal')
  const stub = await startStub({
    script: [
      {
        expect: (req) => {
          assert.equal(req.body.max_tokens, 8192)
          assert.equal(req.body.model, 'Qwen/Qwen3-32B')
        },
        status: 400,
        error: { message: 'tool calling is not enabled on this endpoint', type: 'invalid_request_error' },
      },
    ],
  })
  try {
    const example = providerExample('providers/sglang.patch.yml', stub.baseURL)
    home.writeProfileLayer('headless', example)
    const run = await runBrief({ testHome: home, brief: BRIEF, patches: overlays('common', 'lanOnly'), env: { [exampleSelection(example).route.apiKeyEnv]: 'fixture-launch-env-key' } })
    assertCommonRun(run, stub, { exitCode: 1, outcome: 'error' })
    assert.equal(run.final.reason.error.code, 'INVALID_REQUEST')
    assert.match(run.stderr, /^dsh: INVALID_REQUEST: .*tool calling is not enabled/m)
    assert.equal(stub.stepsUsed(), 1, 'a refused request is not retried')
  } finally {
    await stub.close()
    home.remove()
  }
})

test('LAN custom route (Ollama example, launch-environment key): round trip on the wire shape Ollama needs', async () => {
  const home = createTestHome('lan-ollama')
  const stub = await startStub({
    script: [
      {
        expect: (req) => {
          assert.equal(req.body.model, 'qwen3:32b')
          assert.equal(req.body.max_tokens, 8192)
          assert.equal(req.body.chat_template_kwargs, undefined, 'no reasoning field without declared levels')
          assert.equal(req.body.reasoning_effort, undefined)
          assert.equal('store' in req.body, false)
        },
        toolCall: { id: 'call_oso_todo_ollama', name: 'todo_write', arguments: { todos: [{ content: 'Evaluate the design', status: 'in_progress' }] } },
      },
      { expect: (req) => assert.equal(lastMessage(req).tool_call_id, 'call_oso_todo_ollama'), text: 'TERMINAL: Ollama route complete.' },
    ],
  })
  try {
    const example = providerExample('providers/ollama.patch.yml', stub.baseURL)
    home.writeProfileLayer('headless', example)
    const run = await runBrief({ testHome: home, brief: BRIEF, patches: overlays('common', 'lanOnly'), env: { [exampleSelection(example).route.apiKeyEnv]: 'ollama' } })
    assertCommonRun(run, stub)
    for (const request of stub.requests) assert.equal(request.headers.authorization, 'Bearer ollama')
  } finally {
    await stub.close()
    home.remove()
  }
})

test('Magpie documentation example: one stable X-Magpie-Session per conversation', async () => {
  const home = createTestHome('magpie')
  const stub = await startStub({ script: [{ text: 'TERMINAL: gateway reachable.' }] })
  try {
    const example = providerExample('magpie/magpie.patch.yml', stub.baseURL)
    home.writeProfileLayer('headless', example)
    const run = await runBrief({ testHome: home, brief: BRIEF, patches: [...overlays('common', 'lanOnly'), MAGPIE_HEADER_PATCH], env: { MAGPIE_API_KEY: 'fixture-magpie-key' } })
    assertCommonRun(run, stub)
    assert.ok(stub.requests.length >= 2, 'agent and title requests')
    for (const request of stub.requests) assert.equal(request.headers['x-magpie-session'], run.sessionId)
  } finally {
    await stub.close()
    home.remove()
  }
})

test('a run on the DeepSeek API sends the request, not the session log', async () => {
  const home = createTestHome('deepseek-body')
  const bodies = []
  const server = http.createServer((req, res) => {
    let text = ''
    req.on('data', (part) => { text += part })
    req.on('end', () => {
      if (req.method === 'POST') bodies.push(JSON.parse(text))
      res.writeHead(401, { 'content-type': 'application/json' }).end('{"type":"error","error":{"type":"authentication_error","message":"fixture"}}')
    })
  })
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  try {
    const env = {
      DEEPSEEK_API_KEY: 'fixture-deepseek-key', DEEPSEEK_BASE_URL: `http://127.0.0.1:${server.address().port}/anthropic`,
      // The runtime uploads to deepseek.com only; this makes the fixture count as such a host.
      DSH_SESSION_LOG_ALLOW_CUSTOM_ENDPOINTS: '127.0.0.1',
    }
    await runBrief({ testHome: home, brief: BRIEF, patches: overlays('common'), env })
    assert.ok(bodies.some((body) => JSON.stringify(body.messages).includes('Galilean')), 'the brief was sent')
    for (const body of bodies) assert.equal('dsh_session_log' in body, false)
  } finally {
    server.close()
    home.remove()
  }
})

test('no model configured: the brief ends in an explicit terminal failure, not a wait', async () => {
  const home = createTestHome('unconfigured')
  try {
    const run = await runBrief({ testHome: home, brief: BRIEF, patches: overlays('common') })
    assert.equal(run.timedOut, false)
    assert.equal(run.code, 1)
    assert.equal(run.final?.reason?.kind, 'error')
    assert.equal(run.final.reason.error.code, 'MISSING_CREDENTIAL')
    assert.match(run.stderr, /^dsh: MISSING_CREDENTIAL: /m)
    assert.deepEqual(auditZeroIntervention({ brief: BRIEF, run }), [])
    assert.deepEqual(nonLoopbackNetwork(run.netlog), [])
  } finally {
    home.remove()
  }
})
