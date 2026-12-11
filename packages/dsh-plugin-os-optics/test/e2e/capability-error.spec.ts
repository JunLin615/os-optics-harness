/**
 * A missing capability must surface as an explicit failure in the run, not
 * be hidden by the workbench or turned into a permission escalation.
 */
import { expect, test } from '@playwright/test'
import {
  armInputSentinel, collectEvidence, installInputSentinel, openWorkbench,
  saveEvidence, startRuntime, submitBrief, unattendedViolations, type Runtime,
} from './support.ts'

let rt: Runtime
test.beforeAll(async () => { rt = await startRuntime('capability-error') })
test.afterAll(async () => { await rt?.stop() })

test('an unavailable capability surfaces as an explicit error with no approval or prompt', async ({ page }, testInfo) => {
  const sessionId = await openWorkbench(page, rt)
  await installInputSentinel(page)
  await submitBrief(page, 'Ray-trace the singlet and report the spot size. [os-optics-mock:capability-error]')
  await armInputSentinel(page)

  const trace = await rt.waitForTrace(sessionId, records => records.some(r => r.type === 'turn/end'), { timeoutMs: 60_000 })
  const chat = page.locator('[data-os-optics-chat]')
  await expect(chat).toContainText('MOCK-TERMINAL: required capability os_optics_raytrace is unavailable')

  const evidence = await collectEvidence(page, rt, sessionId)
  const violations = unattendedViolations(evidence)
  await saveEvidence(testInfo, 'capability-error-evidence.json', { violations, traceTypes: trace.map(r => r.type), state: evidence.state })
  // Still zero human actions: the failure is terminal and explicit, not a prompt.
  expect(violations).toEqual([])

  const call = trace.find(r => r.type === 'tool/call')
  expect(call?.data?.name).toBe('os_optics_raytrace')
  const result = trace.find(r => r.type === 'tool/result' && r.data?.message?.toolCallId === call?.data?.callId)
  expect(result?.data?.message?.isError).toBe(true)
  expect(result?.data?.error?.code).toBe('UNKNOWN_TOOL')
  // Not converted into an escalation: no approval records, no sandbox change after the turn started.
  expect(trace.filter(r => r.type.startsWith('approval/') && r.type !== 'approval/policy')).toEqual([])
  const turnStart = trace.findIndex(r => r.type === 'turn/start')
  expect(trace.slice(turnStart).filter(r => r.type === 'sandbox/mode' || r.type === 'permission/preset')).toEqual([])
  // The error is visible in the conversation the operator sees.
  await expect(chat).toContainText('os_optics_raytrace')
})
