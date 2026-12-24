/**
 * Acceptance: one optical brief submitted through the workbench's single
 * composer reaches a terminal answer in the real main Session with zero
 * further human actions. The verdict comes from the durable Session trace,
 * the live runtime state, the mock model's request log and the page's own
 * input events, not only from what the UI shows.
 *
 * The second runtime is the product's (its composition overlays): there the lead has a helper calculate, with the real
 * Engine when `OS_OPTICS_KIT_BIN_DIR` names a folder that holds `os-optics`.
 */
import { expect, test } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { DENIAL_INFO } from '../../src/autonomy-guard.ts'
import { NOBODY_ASKED, NOBODY_ASKED_TOOL } from '../../src/unattended-refusal.ts'
// @ts-expect-error -- plain ESM mock without declarations
import { scriptMarker } from '../fixtures/mock-model/server.mjs'
import { pathWith, sh, writeText } from '../support/agent-shell.ts'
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

const BIN = process.env.OS_OPTICS_KIT_BIN_DIR ?? ''
// As in the product, the catalog store is there before the agent's sandboxed command, which cannot write it.
const ENGINE = { PATH: pathWith(BIN), OPENSCI_CATALOG_DIR: process.env.OPENSCI_CATALOG_DIR ?? join(homedir(), '.opensci', 'catalog'), OPENSCI_CATALOG_CHECK_INTERVAL: '0' }
const QUESTION = { tool: 'ask_user_question', args: { questions: [{ id: 'glass', question: 'Which glass?', options: [{ label: 'N-BK7' }, { label: 'N-SF11' }] }] } }

test.describe('the product composition', () => {
  let product: Runtime
  test.beforeAll(async () => {
    product = await startRuntime('unattended-product', { composition: true, ...(BIN === '' ? {} : { env: ENGINE }) })
  })
  test.afterAll(async () => { await product?.stop() })

  test('a request the policy refuses is not shown, to the agent or the person, as the user refusing', async ({ page }) => {
    const sessionId = await openWorkbench(page, product)
    const script = scriptMarker({
      steps: [
        [{ tool: 'plugin_manager', args: { action: 'list_plugins' } }],
        [sh('echo hi', { sandbox_permissions: 'danger-full-access', justification: 'To print it.' })],
      ],
      final: 'MOCK-FINAL: went on without them.',
    })
    await submitBrief(page, `List what is installed. ${script}`)
    const body = page.locator('[data-os-optics-chat-body]')
    await expect(body).toContainText('MOCK-FINAL: went on without them.', { timeout: 60_000 })
    const results = product.sessionTrace(sessionId).filter(r => r.type === 'tool/result').slice(-2).map(r => r.data?.message?.content?.[0]?.text)
    expect(results).toEqual([NOBODY_ASKED_TOOL, NOBODY_ASKED])
    // The person who opens the steps reads the same words.
    const folded = body.locator('button[aria-expanded="false"]:not([aria-haspopup])')
    while (await folded.count() > 0) await folded.first().click()
    await expect(body).toContainText(NOBODY_ASKED_TOOL)
    await expect(body).toContainText(NOBODY_ASKED)
    await expect(body).not.toContainText('user rejected')
  })

  test('a brief whose lead has a helper calculate reaches its result with zero further human actions', async ({ page }, testInfo) => {
    test.setTimeout(180_000)
    let calculate = writeText('result.txt', 'stand-in', 'CALCULATED')
    if (BIN !== '') {
      const project = join(product.root, 'project.json')
      writeFileSync(project, execFileSync(join(BIN, 'os-optics'), ['project', 'example'], { encoding: 'utf8' }))
      calculate = `os-optics project run "${project}" --progress none --out-dir run`
    }
    const helper = scriptMarker({ steps: [[QUESTION], [sh(calculate)]], final: 'HELPER-FINAL: calculated.' })
    const lead = scriptMarker({
      steps: [
        [{ tool: 'subagent', args: { description: 'Calculate the lens', agent_preset: 'os-optics-commander', prompt: `Calculate the lens. ${helper}` } }],
        [{ tool: 'wait_agent', args: { timeout_ms: 120_000 } }],
      ],
      final: 'MOCK-FINAL: the lens is calculated.',
    })
    const sessionId = await openWorkbench(page, product)
    await installInputSentinel(page)
    await submitBrief(page, `Focus a collimated 780 nm beam. ${lead}`)
    await armInputSentinel(page)

    const chat = page.locator('[data-os-optics-chat]')
    await expect(chat).toContainText('MOCK-FINAL: the lens is calculated.', { timeout: 150_000 })
    await expect(page.locator('[data-os-optics-chat-header] [data-os-optics-run-status]')).toHaveAttribute('data-os-optics-run-status', 'finished')
    const evidence = await collectEvidence(page, product, sessionId)
    const violations = unattendedViolations(evidence)
    await saveEvidence(testInfo, 'unattended-product.json', {
      engine: BIN !== '', violations, trace: conciseTrace(evidence.trace), children: evidence.children.map(c => conciseTrace(c.trace)), state: evidence.state,
    })
    expect(violations).toEqual([])
    expect(terminalOutcome(evidence.trace)).toEqual({ outcome: 'delivered', kind: 'completed' })

    // The helper's question reached nobody: it was told so at once, went on, and its calculation completed.
    expect(evidence.children).toHaveLength(1)
    const work = evidence.children[0]!.trace
    expect(terminalOutcome(work)).toEqual({ outcome: 'delivered', kind: 'completed' })
    const results = work.filter(r => r.type === 'tool/result')
    expect(results.map(r => r.data?.error?.code ?? null)).toEqual([DENIAL_INFO.code, null])
    const answer = JSON.stringify(results[1]!.data.message.content)
    if (BIN === '') expect(answer).toContain('CALCULATED')
    else expect(answer).toMatch(/execution[^}]*COMPLETED/)
    const statuses = evidence.workbench.runStatusHistory.filter(s => s.sessionId === sessionId).map(s => s.status)
    expect(statuses).not.toContain('needs-input')
  })
})
