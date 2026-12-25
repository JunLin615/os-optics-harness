/**
 * Shared helpers for the workbench browser tests: runtime lifecycle, opening
 * the workbench, the post-submission input sentinel, and the unattended-run
 * evidence check used by both the acceptance test and its negative controls.
 */
import { expect, type Frame, type Page, type TestInfo } from '@playwright/test'
import { writeFileSync } from 'node:fs'
import type { AuditEvidence, ChildTrace, TraceRecord } from '../support/unattended-audit.ts'
// @ts-expect-error -- plain ESM harness without declarations
import { startWorkbenchRuntime, LATE_KEY_REF } from '../harness/runtime.mjs'

/** Credential reference of the `modelRoute: 'keyless'` mock route (see the harness). */
export const MOCK_LATE_KEY_REF: string = LATE_KEY_REF

/** The subset of the harness runtime the specs use. */
export interface Runtime {
  readonly root: string
  readonly workspace: string
  readonly url: string
  readonly origin: string
  readonly endpointFile: string
  readonly logsDir: string
  readonly registration: { workspace: { workspaceId: string; path: string } }
  readonly mock: { requests(): MockRequest[]; release(tag: string): void; readonly origin: string }
  readonly viewer: ViewerHandle
  api(namespace: string, method: string, request?: unknown, options?: { args?: unknown }): Promise<any>
  /** Restart the Viewer stub on 127.0.0.1: a new OS-assigned port by default, or `port` for a deliberate same-port restart. */
  restartViewer(options?: { port?: number; sameInstance?: boolean; capabilities?: string[]; example?: { name: string; title: string; title_zh?: string }; page?: string }): Promise<ViewerHandle>
  writeViewerEndpoint(overrides?: Record<string, unknown> | string): string
  removeViewerEndpoint(): void
  sessionTrace(sessionId: string): TraceRecord[]
  childTraces(sessionId: string): ChildTrace[]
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
  /** Every request this listener received (in memory): path, Host header, Sec-Fetch-Dest, local socket address. */
  requests(): { method: string; path: string; host: string | null; dest: string | null; socket: string; time: string }[]
}

export interface ViewerReport { kind: string; [key: string]: unknown }
export interface MockRequest { seq: number; classification: string; scenario: string | null; toolNames?: string[]; lastRole?: string | null; [key: string]: unknown }
export type { TraceRecord }

/** Tarball built and packed once by the global setup. */
export function pluginTarball(): string {
  const tarball = process.env.OS_OPTICS_WB_TARBALL
  if (tarball === undefined || tarball === '') throw new Error('OS_OPTICS_WB_TARBALL is not set (global setup did not run)')
  return tarball
}

/** Start a fresh isolated runtime (fresh DSH home, dynamic fixture ports). */
export async function startRuntime(label: string,
  { profileRows, designMode, modelRoute, probes, env, composition, runtimeRetry }: {
    profileRows?: string; designMode?: 'autonomous' | 'user-directed'
    /** `false`: no model route at all (a first start before model setup); `'keyless'`: the mock route without its key. */
    modelRoute?: boolean | 'keyless'
    /** Extra mock routes `probe-<name>`, one per connection probe of the mock (`refused`: a closed loopback port). */
    probes?: string[]
    env?: Record<string, string>
    /** Start with the product's composition overlays, or the named groups (see the harness). */
    composition?: boolean | string[]
    /** The mock route keeps the runtime's own retry policy; otherwise a failed request is not repeated. */
    runtimeRetry?: boolean
  } = {}): Promise<Runtime> {
  return await startWorkbenchRuntime({ label, pluginTarball: pluginTarball(), profileRows, designMode, modelRoute, probes, env, composition, runtimeRetry }) as Runtime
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
 * The Viewer document inside the visible pooled boundary iframe
 * (`[data-os-optics-viewer-frame]` is the boundary; the Viewer is its only child frame).
 */
export async function viewerDocument(page: Page): Promise<Frame> {
  let found: Frame | undefined
  await expect.poll(async () => {
    const boundary = await (await page.locator('[data-os-optics-viewer-frame]').elementHandle())?.contentFrame()
    found = boundary?.childFrames()[0]
    return found !== undefined && found.url().startsWith('http')
  }).toBe(true)
  return found!
}

/** One read of a Viewer endpoint (`.os-optics/run/viewer.json`) the page sent to the runtime. */
export interface EndpointRead {
  /** Milliseconds since the watch started. */
  readonly at: number
  readonly via: 'request' | 'websocket'
  /** The Session the read is for (the runtime's workspace-file scope), when the read names one. */
  readonly sessionId: string | undefined
  /** The endpoint file path the read names, when it names one. */
  readonly path: string | undefined
}

export interface EndpointReadWatch {
  /** When the watch started (epoch milliseconds, the clock `at` counts from). */
  readonly started: number
  count(): number
  /** Every read seen so far, in order. */
  reads(): readonly EndpointRead[]
  stop(): void
}

/** The Session and path a read names (`workspaceFiles/read` args), if its body is the runtime's JSON request. */
function readTarget(text: string): { sessionId: string | undefined; path: string | undefined } {
  let sessionId: string | undefined
  let path: string | undefined
  const visit = (value: unknown): void => {
    if (value === null || typeof value !== 'object') return
    for (const [key, field] of Object.entries(value)) {
      if (key === 'workspaceFileScopeId' && typeof field === 'string') sessionId ??= field
      else if (key === 'path' && typeof field === 'string' && field.includes('viewer.json')) path ??= field
      else visit(field)
    }
  }
  try { visit(JSON.parse(text)) } catch { /* not JSON: the read names no Session */ }
  return { sessionId, path }
}

/**
 * Endpoint reads (the workbench reads `.os-optics/run/viewer.json` through the runtime) seen from now on: every
 * request whose URL or body names the file, and every frame naming it sent on a WebSocket the page opens from now on.
 * Each read keeps the Session it is for, so a test can tell the outgoing workbench's last reads from a read for
 * another workspace.
 */
export function watchEndpointReads(page: Page): EndpointReadWatch {
  const started = Date.now()
  const seen: EndpointRead[] = []
  const record = (via: EndpointRead['via'], text: string): void => { seen.push({ at: Date.now() - started, via, ...readTarget(text) }) }
  const onRequest = (r: { postData(): string | null; url(): string }): void => {
    const body = r.postData() ?? ''
    if (body.includes('viewer.json') || r.url().includes('viewer.json')) record('request', body)
  }
  const sockets: { off(event: 'framesent', fn: (f: { payload: string | Buffer }) => void): void }[] = []
  const onFrame = (f: { payload: string | Buffer }): void => {
    const text = String(f.payload)
    if (text.includes('viewer.json')) record('websocket', text)
  }
  const onSocket = (ws: { on(event: 'framesent', fn: (f: { payload: string | Buffer }) => void): void; off(event: 'framesent', fn: (f: { payload: string | Buffer }) => void): void }): void => {
    ws.on('framesent', onFrame)
    sockets.push(ws)
  }
  page.on('request', onRequest)
  page.on('websocket', onSocket as never)
  return {
    started,
    count: () => seen.length,
    reads: () => [...seen],
    stop: () => {
      page.off('request', onRequest)
      page.off('websocket', onSocket as never)
      for (const s of sockets) s.off('framesent', onFrame)
    },
  }
}

/**
 * The page has no Viewer: no Viewer frame, and no Viewer pool. The workbench disposes its pool (which stops the
 * endpoint polling and aborts a read in flight) right before it unpublishes it, so a read seen after this is not the
 * outgoing Viewer's last one.
 */
export async function expectNoViewerPool(page: Page): Promise<void> {
  await expect(page.locator('[data-os-optics-viewer-frame]')).toHaveCount(0)
  await expect.poll(() => page.evaluate(() => globalThis.__OS_OPTICS_WORKBENCH__!.viewer() === undefined), { message: 'the Viewer pool is disposed' }).toBe(true)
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

interface InputEvent { readonly type: string; readonly target: string; readonly at: number }
/** Per page: when the sentinel was armed (epoch milliseconds) and every trusted input event reported so far. */
const inputSentinels = new WeakMap<Page, { armedAt: number; events: InputEvent[] }>()

/** Runs in every document of the page: report trusted input events to the test. */
function watchInput(): void {
  const w = window as unknown as { __osInputWatched?: boolean; __osInputEvent?: (event: { type: string; target: string; at: number }) => void }
  if (w.__osInputWatched === true) return
  w.__osInputWatched = true
  const types = ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click', 'dblclick', 'auxclick', 'contextmenu', 'keydown', 'keyup', 'beforeinput', 'input', 'paste', 'drop', 'wheel', 'touchstart', 'compositionstart', 'submit']
  for (const type of types) {
    window.addEventListener(type, (event) => {
      if (!event.isTrusted) return
      const t = event.target as Element | null
      w.__osInputEvent?.({ type, target: t?.tagName ?? String(t), at: Date.now() })
    }, { capture: true })
  }
}

/**
 * Install a capturing listener for trusted user-input events in the DSH
 * document (where every approval, question and permission control lives) and in
 * every frame in it, the Viewer's included, also one that loads later.
 * Playwright's mouse and keyboard input arrives as trusted events, so after
 * `armInputSentinel` any further test (or human) action on the page shows
 * up here. Script-dispatched (untrusted) events are not counted; the
 * runtime-side checks cover those paths.
 */
export async function installInputSentinel(page: Page): Promise<void> {
  if (inputSentinels.has(page)) return
  const state = { armedAt: Infinity, events: [] as InputEvent[] }
  inputSentinels.set(page, state)
  await page.exposeBinding('__osInputEvent', (_source, event: InputEvent) => { state.events.push(event) })
  await page.addInitScript(watchInput)
  // While the page starts, frames come and go: one that is gone needs no listener, and its successor has the init script.
  await Promise.all(page.frames().map(frame => frame.evaluate(watchInput).catch((error: unknown) => {
    if (!frame.isDetached()) throw error
  })))
}

export async function armInputSentinel(page: Page): Promise<void> {
  inputSentinels.get(page)!.armedAt = await page.evaluate(() => Date.now())
}

/** The input since `armInputSentinel`. An event of the page is reported before a later round trip to the page answers. */
export async function readInputSentinel(page: Page): Promise<InputEvent[]> {
  await page.evaluate(() => undefined)
  const { armedAt, events } = inputSentinels.get(page)!
  return events.filter(event => event.at > armedAt)
}

/**
 * Move the pointer off the sidebar after a click there. The host opens a hover card over the composer when the pointer
 * rests on a row, so a click that comes late (a busy machine) would find the composer covered, and a still pointer never
 * closes the card.
 */
export async function leaveSidebar(page: Page): Promise<void> {
  await page.mouse.move(0, 0)
}

/** Type a brief into the single composer and submit it with Enter (the one user action under test). */
export async function submitBrief(page: Page, brief: string): Promise<void> {
  const composer = page.locator('[data-os-optics-chat] [data-composer-input]')
  await composer.click()
  await page.keyboard.type(brief)
  await page.keyboard.press('Enter')
}

export { humanInputs, terminalOutcome, unattendedViolations } from '../support/unattended-audit.ts'

/** Everything gathered after a run to decide whether it was unattended. */
export interface UnattendedEvidence extends AuditEvidence {
  readonly workbench: WorkbenchProbe
}

/**
 * Collect runtime state, the root and child traces, and UI evidence, without
 * touching the page's input.
 */
export async function collectEvidence(page: Page, rt: Runtime, sessionId: string): Promise<UnattendedEvidence> {
  // The wait first: a Session's last record is written a moment before it stops running.
  const wait = await rt.api('session', 'wait', { sessionId, timeoutMs: 1500 }).then((w: any) => ({ reason: w?.reason, state: w?.state }))
  const [state, projections] = await Promise.all([rt.api('session', 'state', { sessionId }), rt.api('session', 'projections', { sessionId })])
  const workbench = await workbenchProbe(page)
  return {
    sessionId,
    trace: rt.sessionTrace(sessionId),
    children: rt.childTraces(sessionId),
    state,
    wait,
    projections,
    workbench,
    observedInteractions: workbench.observedInteractions,
    inputsAfterSubmit: await readInputSentinel(page),
    pages: page.context().pages().length,
  }
}

/** Write evidence JSON beside the test output and attach it to the report. */
export async function saveEvidence(testInfo: TestInfo, name: string, value: unknown): Promise<void> {
  const file = testInfo.outputPath(name)
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`)
  await testInfo.attach(name, { path: file, contentType: 'application/json' })
}
