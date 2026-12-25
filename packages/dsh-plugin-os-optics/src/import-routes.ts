/**
 * Host routes of the in-app import (contract C3), each one exact Fetch route on the runtime's authenticated `/api`
 * channel (owner only, like Test connection):
 *
 * - `os-optics.import-request` (POST): preflight a chosen folder; with `action: 'import'` also write the request
 *   atomically; `action: 'cancel'` withdraws a pending request.
 * - `os-optics.import-status` (GET): the pending request, the latest import's status, a summary of its report and the
 *   continuation of each older conversation. Reading it also resumes an unfinished automatic continuation.
 * - `os-optics.import-continue` (POST): continue the older conversations (all, or one: "Continue here").
 * - `os-optics.import-rollback` (POST): request the undo of the import the launcher would undo (the newest one that
 *   completed).
 *
 * After a finished import that carries conversations, the continuation runs once by itself when the session runtime
 * is up (the launcher imports before the Host starts); after an undo, the older folder's workspace entries that have no
 * conversation left are taken off the list once, and kept continued conversations whose model the undo removed are
 * recorded once for the user to choose a model in.
 */
import {
  IMPORT_CONTINUE_PATH, IMPORT_REQUEST_PATH, IMPORT_ROLLBACK_PATH, IMPORT_STATUS_PATH, IMPORT_ID, SESSION_ID,
  type ImportLang, type RequestAnswer,
} from './import-contract.ts'
import {
  cancelPending, importEnv, importedWorkspace, latestRecord, preflight, statusView, undoableImport, writeImportRequest,
  writeRollbackRequest, type ImportEnv,
} from './import-files.ts'
import {
  continueImport, needsContinuation, needsTidy, repairModelsAfterUndo, tidyAfterUndo,
  type AgentDefaultModelFace, type ContinueRuntime, type LlmFace, type SessionControllerFace,
} from './import-continue.ts'
import { carryBindingsElsewhere, type BindingStore } from './import-bindings.ts'
import { needsModelRepair } from './import-files.ts'

/**
 * How long a continuation waits for the session controller when a child needs its directory repaired. It starts
 * after the services continuation injects (its own async init), so at Host start it may still be on its way.
 */
export const CONTROLLER_WAIT_MS = 20_000

type Method = 'GET' | 'POST'
interface FetchRoute {
  readonly path: string
  readonly methods: readonly Method[]
  readonly requestBody: 'buffered'
  readonly fetch: (request: Request) => Promise<Response>
}

interface Child {
  connection: { fetch: { register(route: FetchRoute): () => Promise<void> } }
  effect(execute: () => () => void): unknown
}

export interface ImportHostContext {
  inject(names: string[], callback: (ctx: Child & Record<string, unknown>) => void): unknown
  readonly logger?: { warn(message: string, ...args: unknown[]): void }
}

const json = (status: number, body: unknown): Response => Response.json(body, { status, headers: { 'cache-control': 'no-store' } })
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const lang = (v: unknown): ImportLang => (v === 'zh-CN' || v === 'zh' ? 'zh-CN' : 'en')

async function body(request: Request): Promise<Record<string, unknown> | Response> {
  let parsed: unknown
  try { parsed = await request.json() } catch { return json(400, { error: 'body is not JSON' }) }
  return isRecord(parsed) ? parsed : json(400, { error: 'body must be an object' })
}

/**
 * A Host service that may become available (and go away) at any time: read when used, and waited for (bounded).
 */
export class LateService<T> {
  private value: T | undefined
  private readonly waiters = new Set<() => void>()

  get current(): T | undefined { return this.value }

  /**
   * The service became available (the inject effect); returns the effect's cleanup.
   * @param value - the service.
   * @returns the cleanup that withdraws it.
   */
  provide(value: T): () => void {
    this.value = value
    for (const wake of [...this.waiters]) wake()
    return () => { if (this.value === value) this.value = undefined }
  }

  /**
   * The service now, or once it becomes available within `ms`.
   * @param ms - longest wait.
   * @returns the service, or undefined.
   */
  wait(ms: number): Promise<T | undefined> {
    if (this.value !== undefined) return Promise.resolve(this.value)
    return new Promise((resolve) => {
      const done = (): void => {
        clearTimeout(timer)
        this.waiters.delete(done)
        resolve(this.value)
      }
      const timer = setTimeout(done, ms)
      timer.unref?.()
      this.waiters.add(done)
    })
  }
}

/** The continuation service: the runtime faces once injected, and one run at a time. */
export class Continuer {
  private runtime: ContinueRuntime | undefined
  private running: Promise<unknown> = Promise.resolve()
  /** Imports whose automatic continuation already ran in this Host process. */
  private readonly attempted = new Set<string>()
  private readonly env: ImportEnv
  private readonly warn: (message: string) => void
  constructor(env: ImportEnv, warn: (message: string) => void = () => undefined) {
    this.env = env
    this.warn = warn
  }

  get available(): boolean { return this.runtime !== undefined && this.env.dataDir !== undefined }

  attach(runtime: ContinueRuntime | undefined): void {
    this.runtime = runtime
    if (runtime !== undefined) this.auto()
  }

  /** Run serially (two runs never fork the same original twice). */
  run<T>(task: (rt: ContinueRuntime, dataDir: string) => Promise<T>): Promise<T> {
    const rt = this.runtime
    const dataDir = this.env.dataDir
    if (rt === undefined || dataDir === undefined) return Promise.reject(Object.assign(new Error('continuation unavailable'), { code: 'UNAVAILABLE' }))
    const next = this.running.then(() => task(rt, dataDir))
    this.running = next.catch(() => undefined)
    return next
  }

  /**
   * Once per import and Host process, when one is due: continue the older conversations of a finished import, or,
   * after its undo, take the older folder's now empty workspace entries off the list and look at the models of the
   * kept continued conversations (again on a later call while the runtime was not ready to tell).
   */
  auto(): Promise<unknown> | undefined {
    const dataDir = this.env.dataDir
    if (dataDir === undefined || this.runtime === undefined) return undefined
    const record = latestRecord(dataDir)
    if (record === undefined) return undefined
    const key = `${record.id}:${record.status?.action ?? ''}`
    const store = this.runtime.bindings
    if (store !== undefined && record.status?.action === 'import' && record.status.state === 'done' && !this.attempted.has(`${key}:bindings`)) {
      this.attempted.add(`${key}:bindings`)
      void this.run(async () => { carryBindingsElsewhere(store, record, importedWorkspace(dataDir, record)) }).catch((error: unknown) => {
        this.warn(`os-optics import: the requirements of the conversations of other folders were not carried: ${String(error)}`)
      })
    }
    if (needsContinuation(dataDir)) {
      if (this.attempted.has(key)) return undefined
      this.attempted.add(key)
      return this.run((rt, dir) => continueImport(rt, dir, record.id)).catch((error: unknown) => {
        this.warn(`os-optics import: automatic continuation stopped: ${String(error)}`)
      })
    }
    const tasks: Promise<unknown>[] = []
    if (needsTidy(record) && !this.attempted.has(`${key}:tidy`)) {
      this.attempted.add(`${key}:tidy`)
      tasks.push(this.run((rt, dir) => tidyAfterUndo(rt, dir, record.id)).catch((error: unknown) => {
        this.warn(`os-optics import: the workspace list was not tidied after the undo: ${String(error)}`)
      }))
    }
    const models = `${key}:models`
    if (needsModelRepair(record) && !this.attempted.has(models)) {
      this.attempted.add(models)
      tasks.push(this.run((rt, dir) => repairModelsAfterUndo(rt, dir, record.id)).then((done) => {
        // Not ready to tell yet (no controller or no model routes): a later status read tries again.
        if (done === undefined && needsModelRepair(record)) this.attempted.delete(models)
      }, (error: unknown) => {
        this.warn(`os-optics import: the models of the kept conversations were not checked after the undo: ${String(error)}`)
      }))
    }
    return tasks.length === 0 ? undefined : Promise.all(tasks)
  }
}

/**
 * Register the import routes, and the continuation once the session runtime is reachable.
 * @param ctx - the plugin's Host context.
 * @param env - the Host environment.
 * @param bindings - the conversations' requirements and solutions.
 * @returns the continuation service (tests drive it).
 */
export function installImport(ctx: ImportHostContext, env: Readonly<Record<string, string | undefined>> = process.env, bindings?: BindingStore): Continuer {
  const ienv = importEnv(env)
  const warn = (message: string): void => { ctx.logger?.warn(message) }
  const continuer = new Continuer(ienv, warn)

  // Services that may start later than those below (the session controller has its own async init and injects these
  // same services): each is tracked by its own inject and read when continuation uses it, never snapshotted.
  const late = new LateService<SessionControllerFace>()
  const defaultModel = new LateService<AgentDefaultModelFace>()
  const llm = new LateService<LlmFace>()
  ctx.inject(['sessionController'], (child) => {
    child.effect(() => late.provide(child.sessionController as SessionControllerFace))
  })
  ctx.inject(['agentDefaultModel'], (child) => {
    child.effect(() => defaultModel.provide(child.agentDefaultModel as AgentDefaultModelFace))
  })
  ctx.inject(['llm'], (child) => {
    child.effect(() => llm.provide(child.llm as LlmFace))
  })

  ctx.inject(['sessionQuery', 'agents', 'workspaceRegistry', 'workingDirectory'], (child) => {
    child.effect(() => {
      continuer.attach({
        sessionQuery: child.sessionQuery as ContinueRuntime['sessionQuery'],
        agents: child.agents as ContinueRuntime['agents'],
        workspaceRegistry: child.workspaceRegistry as ContinueRuntime['workspaceRegistry'],
        workingDirectory: child.workingDirectory as ContinueRuntime['workingDirectory'],
        sessionController: () => late.wait(CONTROLLER_WAIT_MS),
        agentDefaultModel: () => defaultModel.current,
        llm: () => llm.current,
        ...(bindings === undefined ? {} : { bindings }),
        warn,
      })
      return () => { continuer.attach(undefined) }
    })
  })

  ctx.inject(['connection'], (child) => {
    child.effect(() => {
      const disposers = [
        child.connection.fetch.register({
          path: IMPORT_REQUEST_PATH,
          methods: ['POST'],
          requestBody: 'buffered',
          fetch: async (request) => {
            const b = await body(request)
            if (b instanceof Response) return b
            if (ienv.dataDir === undefined) return json(409, { error: 'unavailable' })
            if (b.action === 'cancel') return json(200, { cancelled: cancelPending(ienv.dataDir) })
            if (b.action !== 'preflight' && b.action !== 'import') return json(400, { error: 'action must be preflight, import or cancel' })
            if (typeof b.source !== 'string' || b.source.length > 4096) return json(400, { error: 'source must be a path' })
            const checked = preflight(ienv, b.source)
            let answer: RequestAnswer = { preflight: checked, written: false, shell: ienv.shell }
            if (b.action === 'import' && checked.ok) {
              const { replaced } = writeImportRequest(ienv.dataDir, { source: checked.source, carry: b.carry_conversations !== false, lang: lang(b.lang) })
              answer = { ...answer, written: true, replaced }
            }
            return json(200, answer)
          },
        }),
        child.connection.fetch.register({
          path: IMPORT_STATUS_PATH,
          methods: ['GET'],
          requestBody: 'buffered',
          fetch: async () => {
            void continuer.auto()
            return json(200, statusView(ienv, continuer.available))
          },
        }),
        child.connection.fetch.register({
          path: IMPORT_CONTINUE_PATH,
          methods: ['POST'],
          requestBody: 'buffered',
          fetch: async (request) => {
            const b = await body(request)
            if (b instanceof Response) return b
            const importId = b.import_id === undefined ? undefined : String(b.import_id)
            if (importId !== undefined && !IMPORT_ID.test(importId)) return json(400, { error: 'bad import_id' })
            const only = b.session_id === undefined ? undefined : String(b.session_id)
            if (only !== undefined && !SESSION_ID.test(only)) return json(400, { error: 'bad session_id' })
            if (!continuer.available) return json(409, { error: 'unavailable' })
            const result = await continuer.run((rt, dir) => continueImport(rt, dir, importId, only, true))
            return json(result.reason === undefined ? 200 : 409, { ...result, status: statusView(ienv, continuer.available) })
          },
        }),
        child.connection.fetch.register({
          path: IMPORT_ROLLBACK_PATH,
          methods: ['POST'],
          requestBody: 'buffered',
          fetch: async (request) => {
            const b = await body(request)
            if (b instanceof Response) return b
            if (ienv.dataDir === undefined) return json(409, { error: 'unavailable' })
            const importId = String(b.import_id ?? '')
            // Undo is for the import the launcher would undo: the newest one that completed (it checks again).
            if (undoableImport(ienv.dataDir) !== importId) return json(409, { error: 'not-latest' })
            const { replaced } = writeRollbackRequest(ienv.dataDir, importId, lang(b.lang))
            return json(200, { written: true, replaced, shell: ienv.shell })
          },
        }),
      ]
      return () => { for (const dispose of disposers) void dispose() }
    })
  })
  return continuer
}
