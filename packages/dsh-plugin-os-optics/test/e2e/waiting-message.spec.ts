/**
 * A correction sent while the lead works (src/client/WaitingMessage.tsx), with the product composition and the mock
 * model: Enter queues it as in the plain runtime, the line above the composer says that it waits, and **Send now** has
 * the lead read it once, before its next step and before the report of a helper that comes later. The command that runs
 * is not interrupted. What was not read when the user stops the lead is named too.
 */
import { test, expect } from '@playwright/test'
import { openWorkbench, pluginTarball, submitBrief, type Runtime, type TraceRecord } from './support.ts'
// @ts-expect-error -- plain ESM harness without declarations
import { startWorkbenchRuntime } from '../harness/runtime.mjs'
// @ts-expect-error -- plain ESM fixture without declarations
import { scriptMarker } from '../fixtures/mock-model/server.mjs'
import { en } from '../../src/client/locales.ts'
import { sh } from '../support/agent-shell.ts'

test.setTimeout(240_000)

const HELPER = { tool: 'subagent', args: {
  description: 'Team helper reviewer', name: 'reviewer', agent_preset: 'os-optics-commander',
  prompt: `Review. ${scriptMarker({ steps: [[sh('sleep 14')]], final: 'REVIEW OF THE WRONG DESIGN.' })}`,
} }
const BRIEF = `Design a relay. ${scriptMarker({ steps: [[HELPER], [sh('sleep 8; echo RAN-TO-THE-END')], [sh('sleep 10')], [sh('sleep 60')]], final: 'DELIVERED.' })}`
const calls = (trace: readonly TraceRecord[]) => trace.filter(r => r.type === 'tool/call').length
/** Where the lead read a message with this text, in its log. */
const readAt = (trace: readonly TraceRecord[], text: string) =>
  trace.flatMap((r, at) => (r.type === 'user/message' && JSON.stringify(r.data?.content).includes(text) ? [at] : []))

test('Send now: the lead reads a correction before its next step, not after the turn', async ({ page }) => {
  const rt = await startWorkbenchRuntime({ label: 'waiting-message', pluginTarball: pluginTarball(), composition: true }) as Runtime
  try {
    const lead = await openWorkbench(page, rt)
    const line = page.locator('[data-os-optics-waiting]')
    await submitBrief(page, BRIEF)
    await rt.waitForTrace(lead, t => calls(t) === 2, { timeoutMs: 60_000 })
    await expect(line).toHaveCount(0)
    await submitBrief(page, 'The wavelength is 1550 nm.')
    await expect(line).toHaveText(`${en['waiting.one']}${en['waiting.send']}`)
    await line.getByRole('button', { name: en['waiting.send'] }).click()
    await expect(line).toHaveCount(0)

    const trace = await rt.waitForTrace(lead, t => readAt(t, 'REVIEW OF THE WRONG DESIGN').length > 0, { timeoutMs: 60_000 })
    const [correction, ...again] = readAt(trace, '1550 nm')
    expect(again).toEqual([])
    expect(correction).toBeLessThan(readAt(trace, 'REVIEW OF THE WRONG DESIGN')[0]!)
    expect(calls(trace.slice(0, correction))).toBe(2)
    expect(JSON.stringify(trace.slice(0, correction).filter(r => r.type === 'tool/result'))).toContain('RAN-TO-THE-END')
    expect(trace.filter(r => r.type === 'turn/end')).toEqual([])

    // One sent into the turn and one queued, then the runtime's Stop: neither was read.
    await rt.waitForTrace(lead, t => calls(t) === 4, { timeoutMs: 60_000 })
    await submitBrief(page, 'The power is 100 mW.')
    await line.getByRole('button', { name: en['waiting.send'] }).click()
    await expect(line).toHaveCount(0)
    await submitBrief(page, 'The aperture is 5 mm.')
    await expect(line).toHaveAttribute('data-os-optics-waiting', 'turn')
    // During an edit in the runtime's strip, Send now would send the old text.
    const sendNow = line.locator('.osw-waiting-send')
    await expect(sendNow).toBeVisible()
    await page.getByRole('button', { name: 'Edit queued message' }).click()
    await expect(sendNow).toBeHidden()
    await page.getByRole('button', { name: 'Cancel editing' }).click()
    await expect(sendNow).toBeVisible()
    await page.locator('[data-os-optics-chat]').getByRole('button', { name: 'Stop generating' }).click()
    await expect(line).toHaveText(en['waiting.heldOther'].replace('{n}', '2'))
    await submitBrief(page, 'Go on.')
    await expect(line).toHaveCount(0)
    const last = await rt.waitForTrace(lead, t => readAt(t, 'Go on.').length > 0, { timeoutMs: 60_000 })
    const order = ['100 mW', '5 mm', 'Go on.'].map(text => readAt(last, text))
    expect(order.map(at => at.length)).toEqual([1, 1, 1])
    expect(order.flat()).toEqual(order.flat().toSorted((a, b) => a - b))
  } finally {
    await rt.stop()
  }
})
