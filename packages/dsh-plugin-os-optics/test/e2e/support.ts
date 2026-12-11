/**
 * Shared helpers for the workbench browser tests: runtime lifecycle, opening
 * the workbench, the post-submission input sentinel, and the unattended-run
 * evidence check used by both the acceptance test and its negative controls.
 */
import { expect, type Page, type TestInfo } from '@playwright/test'
import { writeFileSync } from 'node:fs'
// @ts-expect-error -- plain ESM harness without declarations
import { startWorkbenchRuntime } from '../harness/runtime.mjs'

/** The subset of the harness runtime the specs use. */
export interface Runtime {
  readonly root: string
  readonly workspace: string
  readonly url: string
  readonly origin: string
  readonly endpointFile: string
  readonly logsDir: string
  readonly registration: { workspace: { workspaceId: string; path: string } }
  readonly mock: { requests(): MockRequest[]; readonly origin: string }
  readonly viewer: ViewerHandle
  api(namespace: string, method: string, request?: unknown, options?: { args?: unknown }): Promise<any>
  restartViewer(options?: { host?: string; port?: number; sameInstance?: boolean }): Promise<ViewerHandle>
  writeViewerEndpoint(overrides?: Record<string, unknown> | string): string
  removeViewerEndpoint(): void
  sessionTrace(sessionId: string): TraceRecord[]
  waitForTrace(sessionId: string, predicate: (records: TraceRecord[]) => boolean, options?: { timeoutMs?: number }): Promise<TraceRecord[]>
  dshLog(): string
  stop(): Promise<void>
}

export interface ViewerHandle {
  readonly origin: string
  readonly url: string
  readonly port: number
  readonly host: string
  readonly instanceId: string
  stop(): Promise<void>
  reports(): ViewerReport[]
}

export interface ViewerReport { kind: string; [key: string]: unknown }
export interface MockRequest { seq: number; classification: string; scenario: string | null; toolNames?: string[]; lastRole?: string | null; [key: string]: unknown }
export interface TraceRecord { type: string; seq?: number; data?: any }

/** Tarball built and packed once by the global setup. */
export function pluginTarball(): string {
  const tarball = process.env.OS_OPTICS_WB_TARBALL
  if (tarball === undefined || tarball === '') throw new Error('OS_OPTICS_WB_TARBALL is not set (global setup did not run)')
  return tarball
}

/** Start a fresh isolated runtime (fresh DSH home, dynamic fixture ports). */
export async function startRuntime(label: string, options: { viewer?: { host?: string } } = {}): Promise<Runtime> {
  return await startWorkbenchRuntime({ label, pluginTarball: pluginTarball(), ...options }) as Runtime
}

/** Workbench API exposed by the plugin on the page. */
export interface WorkbenchProbe {
  version: string
  layout: { mode: string; source: string; revision: number }
  viewer: {
    state: string; frameKey: number; selection?: string | null; rejected: Record<string, number>; accepted: number
    endpoint?: { origin: string; url: string }; refusal?: { reason: string }; history: { state: string }[]
    pool?: { url: string; frameKey: number; state: string; visible: boolean }[]; evictions?: { url: string }[]; staleReads?: number
  } | undefined
  observedInteractions: { sessionId: string; kind: string; key: string }[]
  runStatusHistory: { sessionId?: string; status: string }[]
}

export async function workbenchProbe(page: Page): Promise<WorkbenchProbe> {
  return await page.evaluate(() => {
    const api = globalThis.__OS_OPTICS_WORKBENCH__
    if (api === undefined) throw new Error('workbench API missing')
    return {
      version: api.version,
      layout: api.layout(),
      viewer: api.viewer(),
      observedInteractions: [...api.observedInteractions()],
      runStatusHistory: [...api.runStatusHistory()],
    } as never
  })
}

/**
 * Open the runtime URL and wait until the OS Optics workbench is the main
 * panel, bound to the main Session, with one composer and a connected Viewer.
 * @returns the bound Session id.
 */
export async function openWorkbench(page: Page, rt: Runtime, { viewer = 'connected' }: { viewer?: string } = {}): Promise<string> {
  await page.goto(rt.url)
  const workbench = page.locator('[data-os-optics-workbench]')
  await expect(workbench).toBeVisible({ timeout: 30_000 })
  await expect(workbench).not.toHaveAttribute('data-session-id', '', { timeout: 30_000 })
  await expect(page.locator('[data-composer-input]')).toHaveCount(1, { timeout: 30_000 })
  if (viewer !== 'any') {
    await expect(page.locator('[data-os-optics-viewer-state]')).toHaveAttribute('data-os-optics-viewer-state', viewer, { timeout: 30_000 })
  }
  const sessionId = await workbench.getAttribute('data-session-id')
  expect(sessionId).toMatch(/^session-/)
  return sessionId!
}

/**
 * Install a capturing listener for trusted user-input events in the DSH
 * document (where every approval, question and permission control lives).
 * Playwright's mouse and keyboard input arrives as trusted events, so after
 * `armInputSentinel` any further test (or human) action on the DSH page shows
 * up here. Script-dispatched (untrusted) events and input inside the Viewer
 * iframe are not counted; the runtime-side checks cover those paths.
 */
export async function installInputSentinel(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as { __osInput?: { armed: boolean; events: { type: string; target: string; at: number }[] } }
    if (w.__osInput !== undefined) return
    const state = { armed: false, events: [] as { type: string; target: string; at: number }[] }
    w.__osInput = state
    const types = ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click', 'dblclick', 'auxclick', 'contextmenu', 'keydown', 'keyup', 'beforeinput', 'input', 'paste', 'drop', 'wheel', 'touchstart', 'compositionstart', 'submit']
    for (const type of types) {
      window.addEventListener(type, (event) => {
        if (!state.armed || !event.isTrusted) return
        const t = event.target as Element | null
        state.events.push({ type, target: t?.tagName ?? String(t), at: Date.now() })
      }, { capture: true })
    }
  })
}

export async function armInputSentinel(page: Page): Promise<void> {
  await page.evaluate(() => { (window as unknown as { __osInput: { armed: boolean } }).__osInput.armed = true })
}

export async function readInputSentinel(page: Page): Promise<{ type: string; target: string }[]> {
  return await page.evaluate(() => [...(window as unknown as { __osInput: { events: { type: string; target: string }[] } }).__osInput.events])
}

/** Type a brief into the single composer and submit it with Enter (the one user action under test). */
export async function submitBrief(page: Page, brief: string): Promise<void> {
  const composer = page.locator('[data-os-optics-chat] [data-composer-input]')
  await composer.click()
  await page.keyboard.type(brief)
  await page.keyboard.press('Enter')
}

/** Human-sourced inputs in a Session trace (the prompt splice and its user message). */
export function humanInputs(trace: TraceRecord[]): { splices: TraceRecord[]; messages: TraceRecord[] } {
  const splices = trace.filter(r => r.type === 'agent/inbox/spliced'
    && Array.isArray(r.data?.inserted) && r.data.inserted.some((m: any) => m?.source?.kind === 'user'))
  const messages = trace.filter(r => r.type === 'user/message' && r.data?.source?.kind === 'user')
  return { splices, messages }
}

const BLOCKING_TOOLS = new Set(['ask_user_question', 'exit_plan_mode'])

/** Everything gathered after a run to decide whether it was unattended. */
export interface UnattendedEvidence {
  readonly sessionId: string
  readonly trace: TraceRecord[]
  readonly state: any
  readonly wait: any
  readonly projections: any
  readonly workbench: WorkbenchProbe
  readonly inputsAfterSubmit: { type: string; target: string }[]
  readonly pages: number
}

/**
 * Collect runtime state, trace and UI evidence without touching the page's input.
 */
export async function collectEvidence(page: Page, rt: Runtime, sessionId: string): Promise<UnattendedEvidence> {
  const [state, wait, projections] = await Promise.all([
    rt.api('session', 'state', { sessionId }),
    rt.api('session', 'wait', { sessionId, timeoutMs: 1500 }).then((w: any) => ({ reason: w?.reason, state: w?.state })),
    rt.api('session', 'projections', { sessionId }),
  ])
  return {
    sessionId,
    trace: rt.sessionTrace(sessionId),
    state,
    wait,
    projections,
    workbench: await workbenchProbe(page),
    inputsAfterSubmit: await readInputSentinel(page),
    pages: page.context().pages().length,
  }
}

/**
 * Every reason the run was NOT an unattended one-submission run. Empty means
 * it was. The checks read the durable trace, the live Session state, the
 * projections, the workbench's own observation of pending interactions and
 * the page's trusted input events, so hiding a blocked prompt in the UI
 * cannot make this pass.
 */
export function unattendedViolations(e: UnattendedEvidence): string[] {
  const v: string[] = []
  const { splices, messages } = humanInputs(e.trace)
  if (splices.length !== 1) v.push(`expected exactly 1 human prompt splice, found ${splices.length}`)
  if (messages.length !== 1) v.push(`expected exactly 1 human user/message, found ${messages.length}`)
  for (const r of e.trace) {
    if (r.type === 'approval/asked' || r.type === 'approval/decided') v.push(`trace has ${r.type} (seq ${r.seq})`)
    if (r.type === 'tool/call' && BLOCKING_TOOLS.has(r.data?.name)) v.push(`trace has blocking tool/call ${r.data.name} (seq ${r.seq})`)
    if (r.type === 'plan/mode' && r.data?.active === true) v.push(`trace entered plan mode (seq ${r.seq})`)
  }
  const ends = e.trace.filter(r => r.type === 'turn/end')
  const last = ends.at(-1)
  if (last === undefined) v.push('no turn/end in the trace (not terminal)')
  else if (last.data?.reason?.kind === 'blocked' || last.data?.reason?.kind === 'interrupted' || last.data?.reason?.kind === 'aborted') {
    v.push(`turn ended ${last.data.reason.kind}`)
  }
  for (const [label, source] of [['session/state', e.state], ['session/wait', e.wait?.state]] as const) {
    const pendingInput = source?.pendingInput
    if (!Array.isArray(pendingInput)) v.push(`${label} has no pendingInput field`)
    else if (pendingInput.length > 0) v.push(`${label} pendingInput is ${JSON.stringify(pendingInput)}`)
    if (source?.running !== false) v.push(`${label} running is ${JSON.stringify(source?.running)}, not false`)
  }
  if (e.wait?.reason !== 'idle') v.push(`session/wait reason is ${JSON.stringify(e.wait?.reason)}, not "idle"`)
  const values = e.projections?.values ?? {}
  if (values.plan?.active === true || values.plan?.pending === true) v.push(`plan projection is ${JSON.stringify(values.plan)}`)
  const activeQuestions = values.userQuestions?.active
  if (Array.isArray(activeQuestions) && activeQuestions.length > 0) v.push(`userQuestions projection has ${activeQuestions.length} active`)
  if (e.workbench.observedInteractions.length > 0) v.push(`workbench observed pending interactions: ${JSON.stringify(e.workbench.observedInteractions)}`)
  if (e.inputsAfterSubmit.length > 0) v.push(`${e.inputsAfterSubmit.length} trusted input events after submission: ${JSON.stringify(e.inputsAfterSubmit.slice(0, 5))}`)
  if (e.pages !== 1) v.push(`expected 1 page (no popups), found ${e.pages}`)
  return v
}

/** Write evidence JSON beside the test output and attach it to the report. */
export async function saveEvidence(testInfo: TestInfo, name: string, value: unknown): Promise<void> {
  const file = testInfo.outputPath(name)
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`)
  await testInfo.attach(name, { path: file, contentType: 'application/json' })
}
