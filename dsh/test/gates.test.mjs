// Controls for the gates themselves: each check must fail when its condition is
// violated, so a passing suite cannot be vacuous.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { NETLOG_PRELOAD, createTestHome, dumpConfig, nonLoopbackNetwork, overlays, runBrief } from './support/harness.mjs'
import { auditZeroIntervention } from './support/interaction-audit.mjs'
import { startStub } from './support/stub-server.mjs'
import { exampleSelection, providerExample } from './support/fixtures.mjs'

const BRIEF = 'Design a 2x relay for a 532 nm beam.'

function syntheticRun(records, overrides = {}) {
  const trace = [
    { type: 'session', version: 4, id: 'session-x' },
    { type: 'permission/preset', seq: 0, data: { preset: 'workspace-write' } },
    { type: 'sandbox/mode', seq: 1, data: { mode: 'workspace-write' } },
    { type: 'approval/policy', seq: 2, data: { policy: 'never' } },
    { type: 'turn/start', seq: 3, data: { turn: 1 } },
    { type: 'user/message', seq: 4, data: { source: { kind: 'user' }, content: [{ type: 'text', text: BRIEF }] } },
    ...records,
    { type: 'turn/end', seq: 99, data: { turn: 1, reason: { kind: 'completed' } } },
  ]
  return { trace, events: [], final: { reason: { kind: 'completed' } }, timedOut: false, signal: null, ...overrides }
}

test('the audit accepts a clean single-brief trace', () => {
  assert.deepEqual(auditZeroIntervention({ brief: BRIEF, run: syntheticRun([]) }), [])
})

const VIOLATIONS = {
  'a second user message': [{ type: 'user/message', seq: 10, data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'yes' }] } }],
  'a user-question reply': [{ type: 'user/message', seq: 10, data: { source: { kind: 'user-question-reply' }, content: [] } }],
  'an approval granted by a person': [
    { type: 'approval/asked', seq: 10, data: { id: 'a1', toolName: 'write' } },
    { type: 'approval/decided', seq: 11, data: { id: 'a1', outcome: 'allowed-once' } },
  ],
  'an approval routed to an absent answerer': [
    { type: 'approval/asked', seq: 10, data: { id: 'a1', toolName: 'write' } },
    { type: 'approval/decided', seq: 11, data: { id: 'a1', outcome: 'unavailable' } },
  ],
  'an approval left pending': [{ type: 'approval/asked', seq: 10, data: { id: 'a1', toolName: 'write' } }],
  'a widened sandbox': [{ type: 'sandbox/mode', seq: 10, data: { mode: 'danger-full-access' } }],
  'a permission preset switch': [{ type: 'permission/preset', seq: 10, data: { preset: 'read-only' } }],
  'plan review': [{ type: 'plan/mode', seq: 10, data: { active: true } }],
  'a manual resume': [{ type: 'session/end-seed', seq: 10, data: {} }],
  'a paused goal': [{ type: 'goal/change', seq: 10, data: { phase: 'paused' } }],
  'two user messages queued into the agent inbox': [{ type: 'agent/inbox/spliced', seq: 10, data: { inserted: [{ source: { kind: 'user' } }, { source: { kind: 'user' } }] } }],
  'a resumed request': [{ type: 'request/header', seq: 10, data: { reason: 'resume' } }],
  'an aborted turn': [{ type: 'turn/end', seq: 10, data: { turn: 1, reason: { kind: 'aborted' } } }],
  'a second turn': [{ type: 'turn/start', seq: 10, data: { turn: 2 } }],
  'an approval policy change during the run': [{ type: 'approval/policy', seq: 10, data: { policy: 'never' } }],
}
for (const [name, records] of Object.entries(VIOLATIONS)) {
  test(`the audit rejects ${name}`, () => {
    assert.notDeepEqual(auditZeroIntervention({ brief: BRIEF, run: syntheticRun(records) }), [])
  })
}

test('the audit rejects a run killed at the timeout, by a signal or without a terminal outcome', () => {
  assert.notDeepEqual(auditZeroIntervention({ brief: BRIEF, run: syntheticRun([], { timedOut: true }) }), [])
  assert.notDeepEqual(auditZeroIntervention({ brief: BRIEF, run: syntheticRun([], { signal: 'SIGKILL' }) }), [])
  assert.notDeepEqual(auditZeroIntervention({ brief: BRIEF, run: syntheticRun([], { final: null }) }), [])
})

test('the audit rejects a missing trace, a different brief and an asking policy from the start', () => {
  const clean = syntheticRun([])
  assert.notDeepEqual(auditZeroIntervention({ brief: BRIEF, run: { ...clean, trace: [] } }), [])
  assert.notDeepEqual(auditZeroIntervention({ brief: BRIEF, run: { ...clean, trace: clean.trace.slice(1) } }), [])
  assert.notDeepEqual(auditZeroIntervention({ brief: 'A different brief.', run: clean }), [])
  const asking = clean.trace.map((r) => (r.type === 'approval/policy' ? { ...r, data: { policy: 'ask' } } : r))
  assert.notDeepEqual(auditZeroIntervention({ brief: BRIEF, run: { ...clean, trace: asking } }), [])
})

test('the outbound check flags non-loopback attempts', () => {
  assert.deepEqual(nonLoopbackNetwork([{ kind: 'connect', host: '127.0.0.1', port: 1 }, { kind: 'connect', path: '/run/x.sock' }]), [])
  assert.equal(nonLoopbackNetwork([{ kind: 'dns', host: 'api.deepseek.com' }]).length, 1)
  assert.equal(nonLoopbackNetwork([{ kind: 'connect', host: '192.0.2.10', port: 8000 }]).length, 1)
  assert.equal(nonLoopbackNetwork([{ kind: 'fetch', url: 'https://api.deepseek.com/models' }]).length, 1)
})

test('the real netlog preload records the destination of net, http and tls connects', () => {
  // Runs the shipped preload in a child process against loopback and non-loopback IP
  // literals (no DNS involved). Each socket is destroyed at once, so nothing leaves
  // the host even outside a network namespace.
  const home = createTestHome('gate-netlog')
  try {
    const log = path.join(home.root, 'netlog.jsonl')
    const script = `
      import net from 'node:net'; import http from 'node:http'; import tls from 'node:tls'
      const quiet = (s) => { s.on('error', () => {}); s.destroy() }
      quiet(net.connect(9, '127.0.0.1'))
      quiet(net.connect({ host: '192.0.2.10', port: 9 }))
      quiet(net.connect(9, '192.0.2.11'))
      const req = http.request({ host: '192.0.2.12', port: 9 }); req.on('error', () => {}); req.destroy()
      quiet(tls.connect({ host: '192.0.2.13', port: 9 }))
      quiet(net.connect({ port: 9 }))
    `
    execFileSync(process.execPath, ['--import', NETLOG_PRELOAD, '--input-type=module', '-e', script], { env: { ...process.env, OSO_NETLOG: log } })
    const entries = fs.readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line))
    const flagged = nonLoopbackNetwork(entries).map((e) => e.host).sort()
    assert.deepEqual(flagged, ['192.0.2.10', '192.0.2.11', '192.0.2.12', '192.0.2.13'], JSON.stringify(entries))
    assert.equal(nonLoopbackNetwork([{ kind: 'connect', host: null, port: null, path: null }]).length, 1, 'an unplaced connect fails closed')
    assert.equal(nonLoopbackNetwork([{ kind: 'peer', host: '10.0.0.5', port: 443 }]).length, 1)
  } finally {
    home.remove()
  }
})

test('the composition gate sees a row that does not apply', async () => {
  const home = createTestHome('gate-bad-row')
  try {
    const bad = path.join(home.root, 'bad.patch.yml')
    fs.writeFileSync(bad, "- id: no-such-row\n  disabled: true\n- id: approval\n  name: '@deepseek-ai/not-the-approval-plugin'\n  disabled: true\n")
    const run = await dumpConfig({ testHome: home, patches: [bad] })
    assert.equal(run.code, 0, 'the runtime itself does not fail on it')
    assert.match(run.stderr, /patch: entry "no-such-row" not found/)
    assert.match(run.stderr, /patch: name mismatch for "approval"/)
  } finally {
    home.remove()
  }
})

test('control: without the OS Optics composition the blocked path is not zero-intervention', async () => {
  // Same scripted escalation as the product test, on the runtime's stock headless
  // defaults: the request is routed to the approval answerers (`ask`) and only
  // fails because headless has none. In a GUI profile it would prompt a person.
  const home = createTestHome('gate-control')
  const stub = await startStub({
    script: [
      { toolCall: { id: 'call_esc', name: 'write', arguments: { file_path: path.join(home.home, 'x.txt'), content: 'x', sandbox_permissions: 'danger-full-access', justification: 'control' } } },
      { text: 'done' },
    ],
  })
  try {
    const example = providerExample('providers/vllm.patch.yml', stub.baseURL)
    home.writeProfileLayer('headless', example)
    const run = await runBrief({ testHome: home, brief: BRIEF, env: { [exampleSelection(example).route.apiKeyEnv]: 'k' } })
    assert.equal(run.code, 0)
    const violations = auditZeroIntervention({ brief: BRIEF, run })
    assert.ok(violations.some((v) => /approval policy ask/.test(v)), violations.join('\n'))
    assert.ok(violations.some((v) => /decided unavailable/.test(v)), violations.join('\n'))
    assert.ok(stub.agentRequests().some((r) => (r.body.tools ?? []).some((t) => t.function?.name === 'web_fetch')), 'stock composition offers web_fetch')
  } finally {
    await stub.close()
    home.remove()
  }
})

test('control: the LAN-only overlays are what remove web tools from the wire', async () => {
  const home = createTestHome('gate-lan-control')
  const stub = await startStub({ script: [{ text: 'done' }] })
  try {
    const example = providerExample('providers/vllm.patch.yml', stub.baseURL)
    home.writeProfileLayer('headless', example)
    const run = await runBrief({ testHome: home, brief: BRIEF, patches: overlays('common'), env: { [exampleSelection(example).route.apiKeyEnv]: 'k' } })
    assert.equal(run.code, 0, run.stderr)
    const offered = stub.agentRequests()[0].body.tools.map((t) => t.function?.name)
    assert.ok(offered.includes('web_fetch'), 'web_fetch is offered without the LAN-only preset')
  } finally {
    await stub.close()
    home.remove()
  }
})
