/**
 * Progress updates (src/progress-updates.ts) in a real `dsh web` runtime with the product composition (the launcher's
 * `--patch` overlays, so `os-optics-lead` and the team presets are the generated ones), the plugin and the mock model.
 *
 * - The lead and `standard` agents get the guidance once per request, right after the persona, and the workspace
 *   instructions still reach them once; Chat, Creator (cordis) and PTC agents do not get it.
 * - A reply with an update and a tool call continues the turn to its final answer.
 * - Children the lead starts as staff, commanders or secretaries get no guidance, and their reports reach the lead;
 *   a helper on the lead's own preset inherits it (upstream parity: children share their preset's prompt).
 * - Negative control: an update sent alone, without a tool call, ends the turn (the reason for the continuation
 *   sentence). If a future runtime continues instead, this test says so.
 *
 * The plugin tarball comes from `OS_OPTICS_WB_TARBALL`, else this test builds and packs it.
 */
import { after, before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
// @ts-expect-error -- plain ESM harness without declarations
import { PKG_DIR, startWorkbenchRuntime } from '../harness/runtime.mjs'
import { pluginTarball } from '../support/plugin-tarball.ts'
// @ts-expect-error -- plain ESM fixture without declarations
import { SCENARIOS, WORKSPACE_MARKER } from '../fixtures/mock-model/server.mjs'

type Rec = { seq: number; type: string; data?: any }
interface MockRequest {
  classification: string; scenario: string | null; lastRole?: string | null; toolResult?: string | null
  progressCount?: number; progressAt?: number; continueCount?: number; continueAt?: number; personaAt?: number; planAt?: number; systemMessages?: number
  workspaceInstructions?: number; brief?: string
}
interface Runtime {
  api(namespace: string, method: string, request?: unknown): Promise<any>
  registration: { workspace: { workspaceId: string } }
  workspace: string
  sessionTrace(sessionId: string): Rec[]
  childTraces(sessionId: string): { sessionId: string; trace: Rec[] }[]
  waitForTrace(sessionId: string, predicate: (records: Rec[]) => boolean, options?: { timeoutMs?: number }): Promise<Rec[]>
  mock: { requests(): MockRequest[] }
  stop(): Promise<void>
}

const TIMEOUT = 300_000

function tarball(): string {
  return pluginTarball()
}

const turnEnds = (trace: Rec[]) => trace.filter(r => r.type === 'turn/end')
const endKind = (r: Rec | undefined) => r?.data?.reason?.kind ?? r?.data?.kind
const replies = (trace: Rec[]) => trace.filter(r => r.type === 'assistant/message').map(r => r.data.message.content as { type: string; text?: string }[])
const hasText = (blocks: { type: string; text?: string }[], pattern: RegExp) => blocks.some(b => b.type === 'text' && pattern.test(b.text ?? ''))
const hasTool = (blocks: { type: string }[]) => blocks.some(b => b.type === 'tool-call')

describe('progress updates with the product composition', { timeout: TIMEOUT }, () => {
  let rt: Runtime
  before(async () => {
    rt = await startWorkbenchRuntime({ label: 'progress', pluginTarball: tarball(), composition: true }) as Runtime
    // Workspace instructions with a marker, to see that they reach each request exactly once.
    writeFileSync(join(rt.workspace, 'AGENTS.md'), `# Workspace\n\n${WORKSPACE_MARKER}: answer in the user's language.\n`)
  }, { timeout: TIMEOUT })
  after(async () => { await rt?.stop() })

  async function run(brief: string, agentPreset: string): Promise<{ sessionId: string; trace: Rec[] }> {
    const { sessionId } = await rt.api('session', 'create', { workspaceId: rt.registration.workspace.workspaceId, agentPreset })
    await rt.api('session', 'prompt', { requestId: randomUUID(), sessionId, mode: 'queue', content: [{ type: 'text', text: brief }] })
    const trace = await rt.waitForTrace(sessionId, r => turnEnds(r).length > 0, { timeoutMs: 120_000 })
    return { sessionId, trace }
  }
  /** Model requests (titles excluded) whose first marked user message contains `needle`. */
  const requestsFor = (needle: string) => rt.mock.requests()
    .filter(r => r.classification !== 'title' && typeof r.brief === 'string' && r.brief.includes(needle))

  function assertGuidedOnce(requests: MockRequest[], label: string) {
    assert.ok(requests.length >= 2, `${label}: at least the tool step and the final step (got ${requests.length})`)
    for (const r of requests) {
      assert.equal(r.progressCount, 1, `${label}: the runtime's guidance once per request`)
      assert.equal(r.continueCount, 1, `${label}: the OS Optics sentence once per request`)
      assert.ok((r.personaAt ?? -1) >= 0 && (r.personaAt ?? -1) < (r.progressAt ?? -1), `${label}: after the persona`)
      assert.ok((r.progressAt ?? -1) < (r.continueAt ?? -1), `${label}: the OS Optics sentence follows the runtime's`)
      if ((r.planAt ?? -1) >= 0) assert.ok((r.progressAt ?? -1) < (r.planAt ?? -1), `${label}: before the plan-mode section`)
      assert.equal(r.workspaceInstructions, 1, `${label}: the workspace instructions once`)
    }
    // No extra system message (a re-sent or appended copy) on later steps.
    assert.equal(new Set(requests.map(r => r.systemMessages)).size, 1, `${label}: system messages ${requests.map(r => r.systemMessages)}`)
  }

  for (const preset of ['os-optics-lead', 'standard']) {
    test(`${preset}: guided once, and an update in the same reply as a tool call continues to the final answer`, async () => {
      const tag = `p-${preset}`
      const { trace } = await run(`[os-optics-mock:progress-update] [os-optics-mock-tag:${tag}] Design a singlet.`, preset)
      assert.equal((trace[0] as any)?.agentPreset, preset, 'the Session header names the preset')
      const end = turnEnds(trace)
      assert.equal(end.length, 1)
      assert.equal(endKind(end[0]), 'completed', JSON.stringify(end[0]))
      const messages = replies(trace)
      assert.equal(messages.length, 2, 'two replies: update with tool call, then the final answer')
      assert.ok(hasText(messages[0]!, /^PROGRESS-UPDATE/) && hasTool(messages[0]!), JSON.stringify(messages[0]))
      assert.ok(hasText(messages[1]!, /^MOCK-FINAL: progress scenario complete\./) && !hasTool(messages[1]!))
      assert.ok(trace.some(r => r.type === 'tool/result' && r.data?.message?.isError === false), 'the tool ran')
      assertGuidedOnce(requestsFor(`mock-tag:${tag}`), preset)
    })
  }

  // Chat has no guidance; Creator and PTC keep the runtime's own row as upstream ships them (since DSH 0.4.0), without
  // the OS Optics sentence.
  for (const [preset, runtimeGuidance] of [['chat', 0], ['cordis', 1], ['ptc', 1]] as const) {
    test(`${preset}: ${runtimeGuidance === 0 ? 'no guidance' : 'the runtime\'s guidance only'}`, async () => {
      const tag = `p-${preset}`
      await run(`[os-optics-mock:harmless-tool] [os-optics-mock-tag:${tag}] Say hello.`, preset)
      const requests = requestsFor(`mock-tag:${tag}`)
      assert.ok(requests.length >= 1)
      for (const r of requests) assert.deepEqual([r.progressCount, r.continueCount], [runtimeGuidance, 0], preset)
    })
  }

  // The lead delegates through `subagent`; a team role gets no guidance, a helper on the lead's own preset does.
  for (const [scenario, word, guided] of [
    ['progress-staff', 'staff-child', false],
    ['progress-commander', 'commander-child', false],
    ['progress-secretary', 'secretary-child', false],
    ['progress-helper', 'helper-child', true],
  ] as const) {
    test(`lead -> ${word}: ${guided ? 'inherits the guidance' : 'no guidance'}; the report reaches the lead`, async () => {
      const tag = `p-${scenario}` // must not contain `word`, which selects the child's requests
      const { sessionId } = await run(`[os-optics-mock:${scenario}] [os-optics-mock-tag:${tag}] Lead the design.`, 'os-optics-lead')
      // `subagent` starts the child in the background; its closing message comes back to the lead as a new turn.
      const trace = await rt.waitForTrace(sessionId, r => turnEnds(r).length >= 2, { timeoutMs: 120_000 })
      for (const end of turnEnds(trace)) assert.equal(endKind(end), 'completed', JSON.stringify(end))
      const children = rt.childTraces(sessionId)
      assert.equal(children.length, 1, `one child (${children.length})`)
      const child = children[0]!
      const expected = SCENARIOS[scenario].args.agent_preset ?? 'os-optics-lead'
      assert.equal((child.trace[0] as any)?.agentPreset, expected, JSON.stringify(child.trace[0]))
      assert.equal(endKind(turnEnds(child.trace)[0]), 'completed')
      const childRequests = requestsFor(word)
      assert.ok(childRequests.length >= 2, `${word}: tool step and final step (got ${childRequests.length})`)
      for (const r of childRequests) assert.deepEqual([r.progressCount, r.continueCount], guided ? [1, 1] : [0, 0], `${word} request`)
      assert.ok(!replies(child.trace).some(m => hasText(m, /PROGRESS-UPDATE/)))
      const lead = requestsFor(`mock-tag:${tag}`)
      assert.ok(lead.length >= 3, `lead: delegation, final, and the turn after the report (got ${lead.length})`)
      for (const r of lead) assert.equal(r.progressCount, 1, 'lead request')
      // The child's closing message reaches the lead as its next input.
      const final = SCENARIOS['harmless-tool'].final as string
      assert.ok(trace.some(r => r.type === 'user/message' && JSON.stringify(r.data?.content ?? '').includes(final)),
        'the lead received the report')
    })
  }

  test('negative control: an update sent without a tool call ends the turn', async () => {
    const { trace } = await run('[os-optics-mock:progress-split] [os-optics-mock-tag:p-split] Design a singlet.', 'os-optics-lead')
    const end = turnEnds(trace)
    assert.equal(end.length, 1)
    assert.equal(endKind(end[0]), 'completed')
    const messages = replies(trace)
    assert.equal(messages.length, 1, 'the turn ended on the update')
    assert.ok(hasText(messages[0]!, /^PROGRESS-UPDATE/) && !hasTool(messages[0]!))
    assert.ok(!trace.some(r => r.type === 'tool/call'), 'the next step never ran')
    assert.equal(requestsFor('mock-tag:p-split').length, 1)
  })
})
