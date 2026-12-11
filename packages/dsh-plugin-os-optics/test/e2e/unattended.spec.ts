/**
 * Acceptance: one optical brief submitted through the workbench's single
 * composer reaches a terminal answer in the real main Session with zero
 * further human actions. The verdict comes from the durable Session trace,
 * the live runtime state, the mock model's request log and the page's own
 * input events, not only from what the UI shows.
 */
import { expect, test } from '@playwright/test'
import {
  armInputSentinel, collectEvidence, humanInputs, installInputSentinel, openWorkbench,
  saveEvidence, startRuntime, submitBrief, terminalOutcome, unattendedViolations, workbenchProbe, type Runtime,
  type TraceRecord,
} from './support.ts'

/** One line per meaningful trace record, for the PR evidence. */
function conciseTrace(trace: readonly TraceRecord[]): string[] {
  const skip = new Set(['session', 'step/start', 'step/end', 'request/header', 'request/context', 'system/message', 'session/title', 'session/title-llm-request'])
  return trace.filter(r => !skip.has(r.type) && !(r.type === 'user/message' && r.data?.source?.kind !== 'user')).map((r) => {
    const d = r.data ?? {}
    const detail = r.type === 'turn/end' ? `reason=${d.reason?.kind}`
      : r.type === 'tool/call' ? `name=${d.name}`
        : r.type === 'tool/result' ? `isError=${d.message?.isError}`
          : r.type === 'user/message' ? `source=${d.source?.kind}`
            : r.type === 'agent/inbox/spliced' ? `target=${d.target} sources=${(d.inserted ?? []).map((m: any) => m?.source?.kind).join(',')}`
              : ['permission/preset', 'sandbox/mode', 'approval/policy'].includes(r.type) ? JSON.stringify(d)
                : ''
    return `${r.seq} ${r.type}${detail === '' ? '' : ` ${detail}`}`
  })
}

const BRIEF = 'Design a 3x Galilean beam expander for a 633 nm HeNe laser with a 1 mm input beam.'

let rt: Runtime
test.beforeAll(async () => { rt = await startRuntime('unattended') })
test.afterAll(async () => { await rt?.stop() })

test('one submitted brief reaches a terminal answer with zero further human actions', async ({ page }, testInfo) => {
  const sessionId = await openWorkbench(page, rt)
  expect(humanInputs(rt.sessionTrace(sessionId)).messages).toHaveLength(0)
  const before = await workbenchProbe(page)
  expect(before.layout.mode).toBe('docked')

  await installInputSentinel(page)
  // The one human action: type the brief into the one composer and press Enter.
  await submitBrief(page, BRIEF)
  await armInputSentinel(page)
  const submittedAt = Date.now()

  // From here on the test only observes: no clicks, keys or layout changes.
  const trace = await rt.waitForTrace(sessionId, records => records.some(r => r.type === 'turn/end'), { timeoutMs: 60_000 })
  const elapsedMs = Date.now() - submittedAt
  const chat = page.locator('[data-os-optics-chat]')
  await expect(chat).toContainText('MOCK-FINAL: OS Optics brief processed.')
  await expect(page.locator('[data-os-optics-chat-header] [data-os-optics-run-status]')).toHaveAttribute('data-os-optics-run-status', 'finished')

  const evidence = await collectEvidence(page, rt, sessionId)
  const mockRequests = rt.mock.requests()
  await saveEvidence(testInfo, 'unattended-evidence.json', {
    brief: BRIEF,
    elapsedMs,
    sessionId,
    traceTypes: evidence.trace.map(r => r.type),
    conciseTrace: conciseTrace(evidence.trace),
    terminal: terminalOutcome(evidence.trace),
    children: evidence.children.length,
    state: evidence.state,
    wait: evidence.wait,
    workbench: evidence.workbench,
    inputsAfterSubmit: evidence.inputsAfterSubmit,
    pages: evidence.pages,
    mockRequests: mockRequests.map(r => ({ seq: r.seq, classification: r.classification, scenario: r.scenario, toolNames: r.toolNames?.length, lastRole: r.lastRole })),
    violations: unattendedViolations(evidence),
  })

  // Zero required human actions, judged from the runtime, not the UI.
  expect(unattendedViolations(evidence)).toEqual([])
  // A well-defined terminal outcome: one turn, ended `completed`; no child Session.
  expect(terminalOutcome(evidence.trace)).toEqual({ outcome: 'delivered', kind: 'completed' })
  expect(evidence.trace.filter(r => r.type === 'turn/start')).toHaveLength(1)
  expect(evidence.children).toEqual([])

  // The single human input is the brief, and it went to the workbench's Session.
  const { messages } = humanInputs(trace)
  expect(JSON.stringify(messages[0]?.data)).toContain('633 nm HeNe')
  expect(trace[0]?.type).toBe('session')

  // A permitted harmless tool ran and succeeded before the terminal answer.
  const call = trace.find(r => r.type === 'tool/call')
  expect(call?.data?.name).toBe('todo_write')
  const result = trace.find(r => r.type === 'tool/result' && r.data?.message?.toolCallId === call?.data?.callId)
  expect(result?.data?.message?.isError).toBe(false)
  const end = trace.findLast(r => r.type === 'turn/end')
  expect(end?.data?.reason?.kind).toBe('completed')
  expect(trace.indexOf(result!)).toBeLessThan(trace.indexOf(end!))
  const finalMessage = trace.findLast(r => r.type === 'assistant/message')
  expect(JSON.stringify(finalMessage?.data)).toContain('MOCK-FINAL')

  // The model saw exactly one tool round and one final round, and nothing unexpected.
  const kinds = mockRequests.map(r => r.classification).filter(k => k !== 'title' && k !== 'models')
  expect(kinds).toEqual(['tool-call', 'final'])

  // UI agreed with the runtime: it went running -> finished and never showed needs-input.
  const statuses = evidence.workbench.runStatusHistory.filter(s => s.sessionId === sessionId).map(s => s.status)
  expect(statuses).toContain('running')
  expect(statuses.at(-1)).toBe('finished')
  expect(statuses).not.toContain('needs-input')
  // Presentation untouched and the Viewer stayed up through the run.
  expect(evidence.workbench.layout.revision).toBe(before.layout.revision)
  expect(evidence.workbench.viewer?.state).toBe('connected')
  await expect(page.locator('[role="dialog"], [role="alertdialog"]')).toHaveCount(0)
})
