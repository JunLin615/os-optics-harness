/**
 * Continue older conversations in the imported workspace (contract C3, "Continuation").
 *
 * The runtime binds a conversation to its folder by its immutable header (`cwd`, and the store folder derived from
 * it), so an older conversation cannot move. Its history is carried instead: each older conversation listed by the
 * import is forked at its latest completed turn into a new conversation whose header names the imported workspace
 * (`meta.cwd`, the data-layer fork's own override: upstream `core/session-data/src/data.ts:144-157`), with the
 * original as its `parentSession` and no `side` origin, so it is an ordinary listed conversation. The fork follows
 * the runtime's own Host fork (`api/session-controller/src/commands.ts:230-332`; template
 * `experimental/client-ui-sidechat/src/fork.ts:160-238`): `data.fork` then `agents.createFromData`. Its working
 * directory is then set to the imported workspace (`WorkingDirectoryService.set`), which overrides any
 * `workspace-root/change` the inherited history recorded for the older folder, and it joins the imported workspace.
 *
 * The originals are only read (a cold observation never writes), stay byte-identical, and are archived only after
 * their fork exists and is recorded. Progress is journaled per original before each fork (the planned child id), so
 * a crash resumes with the same child instead of forking twice; `continued.json` maps original to child.
 *
 * An older conversation is continued at most once per workspace: before a fork, a child that already continues it
 * here (its `parentSession` is the original and its folder is this workspace) is reused, whether an earlier import
 * recorded it (`continued.json`, kept by an undo) or only the session index lists it. A reused or resumed child whose
 * working directory is already this workspace needs nothing else; only one whose directory was never set is repaired,
 * through the session controller, which the Host resolves when it is used (it starts after the services injected
 * here, so a snapshot taken with them stays empty). When a child cannot be reused the fork goes ahead, with a warning.
 */
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import {
  carriesConversations, importIds, importedWorkspace, latestRecord, needsModelRepair, readContinued, readImport, readJournal,
  writeContinued, writeJournal, writeJsonAtomic, type ImportRecord, type Journal,
} from './import-files.ts'
import { carryBinding, type BindingStore } from './import-bindings.ts'
import {
  NOT_ORDINARY, SESSION_ID, TIDY_FILE, UNDO_MODELS_FILE, WORKSPACE_LIST_REL, summarizeReport, type UndoModelRepair,
} from './import-contract.ts'
import { workspaceDirectory, type EnvironmentsFace, type RegistryWorkspace } from './workspace-directory.ts'

/** The event fields the boundary rule reads. */
export interface EventFace {
  readonly type: string
  readonly seq: number
  readonly surfaceOp?: string
  /** The event payload (`workspace-root/change` carries `{cwd}`). */
  readonly data?: unknown
}

/** The header fields continuation reads. */
export interface HeaderFace { readonly id: string; readonly cwd?: string; readonly origin?: string; readonly parentSession?: string }

export interface ObservationFace {
  readonly header: HeaderFace
  readonly cursor: number
  readonly persistedEventCount?: number
  readonly projections?: { readonly values: { readonly agentPreset?: string | null; readonly workingDirectory?: string | null } }
  readonly data: {
    readEvents(fromSeq: number, toSeqExclusive: number): Promise<readonly EventFace[]>
    fork(childId: string, options: { at: number; meta: Record<string, unknown> }): Promise<unknown>
  }
  [Symbol.dispose](): void
}

/** A model choice as the runtime's Agent reads and records it. */
export interface ModelSelectionFace { readonly provider?: string; readonly model?: string; readonly reasoningEffort?: unknown }

/**
 * The live Agent of a conversation. `model` is the runtime's own Agent model (dsh-agent `Model`: `current()` reads the
 * choice for the next step, `select()` records a new one in the conversation, as the chat box's model menu does).
 */
export interface AgentFace {
  readonly session: unknown
  readonly model?: { current(): ModelSelectionFace | undefined; select(selection: { provider: string; model: string; reasoningEffort?: unknown }): void }
}

export interface WorkspaceFace extends RegistryWorkspace {
  readonly sessionIds: readonly string[]
  attachSession(sessionId: string): Promise<void>
}

/** The session controller's resume, which gives the live Agent of a stored conversation. */
export interface SessionControllerFace { resolveAgent(sessionId: string): Promise<{ agent: AgentFace } | { error: unknown }> }
export interface AgentDefaultModelFace { currentSelection(): ModelSelectionFace }
/** The model routes the runtime has registered now (llm registry). */
export interface LlmFace { listProviders(): readonly { readonly id: string }[] }

/** The Host services continuation uses (the real ones are injected; tests pass fakes). */
export interface ContinueRuntime {
  readonly sessionQuery: {
    observeSession(sessionId: string, options?: { projectionMode?: 'all' | 'none' }): Promise<ObservationFace>
    /** Every stored conversation's header (the session index), to find a child an earlier import made. */
    listSessions?(): Promise<readonly { readonly header: HeaderFace }[]>
  }
  readonly agents: {
    createFromData(data: unknown, options: { mode: 'create'; agentOptions?: object }): Promise<{ agent: AgentFace; dispose(): Promise<void> }>
  }
  readonly workspaceRegistry: {
    readonly archivedSessionIds: readonly string[]
    resolveByPath(path: string): Promise<WorkspaceFace | undefined>
    create(path: string, title?: string): Promise<WorkspaceFace>
    archiveSession(sessionId: string): Promise<void>
    /** One record by id (after an undo: the older folder's entries). */
    get?(id: string): WorkspaceFace | undefined
    /** Remove one record; its folder and every session log stay. */
    delete?(id: string): Promise<boolean>
    /** The workspaces' environments, whose main directory is a workspace's folder (DSH 0.4.0). */
    readonly environments?: EnvironmentsFace
  }
  readonly workingDirectory: { set(agent: AgentFace, path: string): Promise<string> }
  /**
   * The session controller, resolved when it is used (it may become available after the other services; undefined
   * when it does not within the Host's wait). Live working-directory repair of a child whose directory was not set.
   */
  readonly sessionController?: () => Promise<SessionControllerFace | undefined>
  /** The default model for new conversations, resolved when it is used. */
  readonly agentDefaultModel?: () => AgentDefaultModelFace | undefined
  /** The model routes, resolved when they are used (after an undo: which routes are gone). */
  readonly llm?: () => LlmFace | undefined
  /** The conversations' requirements and solutions: a continued one keeps its original's (import-bindings.ts). */
  readonly bindings?: BindingStore
  readonly warn?: (message: string) => void
}

/**
 * The latest completed-turn prefix, by the runtime's rule for a fork without `atSeq`
 * (`latestCompletedPrefixBoundary`, session-controller commands.ts:74-84): the last `turn/end` plus the standalone
 * events after it until the next turn, user message or spliced input.
 * @param events - the log.
 * @returns the inclusive boundary seq, or undefined without a completed turn.
 */
export function latestCompletedBoundary(events: readonly EventFace[]): number | undefined {
  const lastTurnEnd = events.findLast(event => event.type === 'turn/end')
  if (lastTurnEnd === undefined) return undefined
  let boundary = lastTurnEnd.seq
  for (const next of events.slice(boundary + 1)) {
    if (next.type === 'turn/start' || (next.type === 'user/message' && next.surfaceOp === 'append')
      || next.type === 'agent/inbox/spliced') break
    boundary = next.seq
  }
  return boundary
}

export type ContinueOutcome =
  | { readonly state: 'continued'; readonly child: string; readonly archived: boolean }
  | { readonly state: 'empty' }
  | { readonly state: 'failed'; readonly code: string }

const errorCode = (error: unknown): string => {
  const e = error as { code?: unknown; name?: unknown } | undefined
  return typeof e?.code === 'string' ? e.code : typeof e?.name === 'string' && e.name !== 'Error' ? e.name : 'FORK_FAILED'
}

async function exists(rt: ContinueRuntime, sessionId: string): Promise<boolean> {
  try {
    const observed = await rt.sessionQuery.observeSession(sessionId, { projectionMode: 'none' })
    observed[Symbol.dispose]()
    return true
  } catch {
    return false
  }
}

async function workspaceFor(rt: ContinueRuntime, path: string): Promise<WorkspaceFace> {
  return (await rt.workspaceRegistry.resolveByPath(path)) ?? await rt.workspaceRegistry.create(path)
}

/**
 * Fork one original into the workspace and set the child's directory. Returns 'empty' when the original has no
 * completed turn.
 */
async function forkInto(rt: ContinueRuntime, original: string, childId: string, workspace: string): Promise<'forked' | 'empty'> {
  const source = await rt.sessionQuery.observeSession(original, { projectionMode: 'all' })
  let created: { agent: AgentFace; dispose(): Promise<void> } | undefined
  try {
    if (source.header.origin === 'subagent' || source.header.origin === 'side') throw Object.assign(new Error('not an ordinary conversation'), { code: NOT_ORDINARY })
    const events = await source.data.readEvents(0, source.cursor + 1)
    const boundary = latestCompletedBoundary(events)
    if (boundary === undefined || events[boundary]?.seq !== boundary) return 'empty'
    const preset = source.projections?.values.agentPreset
    const child = await source.data.fork(childId, {
      at: boundary,
      // No `origin`: the child is an ordinary conversation, listed like any other (a `side` child is hidden).
      meta: { cwd: workspace, parentSession: original, ...(typeof preset === 'string' && preset !== '' ? { agentPreset: preset } : {}) },
    })
    const selection = rt.agentDefaultModel?.()?.currentSelection()
    created = await rt.agents.createFromData(child, {
      mode: 'create',
      ...(selection?.provider !== undefined && selection.model !== undefined
        ? { agentOptions: { provider: selection.provider, model: selection.model } }
        : {}),
    })
    await rt.workingDirectory.set(created.agent, workspace)
    return 'forked'
  } finally {
    source[Symbol.dispose]()
    // The child is stored; the runtime's own controller resumes it (with its preset and model selection) when opened.
    await created?.dispose()
  }
}

/** Whether two folder paths name the same folder (links resolved where they exist; case-insensitive on Windows). */
function samePlace(a: string | undefined, b: string): boolean {
  if (a === undefined || a === '') return false
  const key = (p: string): string => {
    let real = p
    try { real = realpathSync.native(p) } catch { /* as written */ }
    return process.platform === 'win32' ? real.toLowerCase() : real
  }
  return key(a) === key(b)
}

/** Whether a header is an ordinary child continuing `original` in `workspace`. */
function continues(header: HeaderFace | undefined, original: string, workspace: string): boolean {
  return header !== undefined && header.parentSession === original && samePlace(header.cwd, workspace)
    && header.origin !== 'side' && header.origin !== 'subagent'
}

/** A child that already continues `original` in `workspace`, and where it was found. */
interface FoundChild { readonly id: string; readonly from: 'recorded' | 'index' }

/**
 * A child that already continues `original` in `workspace`: one an earlier import recorded (newest first) that still
 * exists with that header, else one the session index lists.
 */
async function existingChild(rt: ContinueRuntime, dataDir: string, importId: string, original: string, workspace: string): Promise<FoundChild | undefined> {
  for (const id of importIds(dataDir)) {
    if (id === importId) continue
    const child = readContinued(readImport(dataDir, id).dir)[original]
    if (child === undefined) continue
    const header = await headerOf(rt, child)
    if (continues(header, original, workspace)) return { id: child, from: 'recorded' }
  }
  if (rt.sessionQuery.listSessions === undefined) return undefined
  let listed: readonly { readonly header: HeaderFace }[]
  try {
    listed = await rt.sessionQuery.listSessions()
  } catch (error) {
    rt.warn?.(`os-optics import: the session index could not be read while continuing ${original}: ${String(error)}`)
    return undefined
  }
  const found = listed.find(record => record.header.id !== original && SESSION_ID.test(record.header.id) && continues(record.header, original, workspace))
  return found === undefined ? undefined : { id: found.header.id, from: 'index' }
}

async function headerOf(rt: ContinueRuntime, sessionId: string): Promise<HeaderFace | undefined> {
  try {
    const observed = await rt.sessionQuery.observeSession(sessionId, { projectionMode: 'none' })
    try { return observed.header } finally { observed[Symbol.dispose]() }
  } catch {
    return undefined
  }
}

/**
 * The working directory a stored conversation resumes in: its `workingDirectory` projection, else the header folder
 * moved by its last `workspace-root/change` (the runtime's own projection rule).
 */
async function workingDirectoryOf(rt: ContinueRuntime, sessionId: string): Promise<string | undefined> {
  const observed = await rt.sessionQuery.observeSession(sessionId, { projectionMode: 'all' })
  try {
    const projected = observed.projections?.values.workingDirectory
    if (typeof projected === 'string' && projected !== '') return projected
    const events = await observed.data.readEvents(0, observed.cursor + 1)
    const moved = events.findLast(event => event.type === 'workspace-root/change')
    const cwd = (moved?.data as { cwd?: unknown } | undefined)?.cwd
    return typeof cwd === 'string' && cwd !== '' ? cwd : observed.header.cwd
  } finally {
    observed[Symbol.dispose]()
  }
}

/**
 * Make an existing child resume in the workspace: nothing when its working directory already is the workspace (a
 * finished continuation), else set it through the controller's resume (resolved now, not when the Host started).
 */
async function ensureDirectory(rt: ContinueRuntime, childId: string, workspace: string): Promise<void> {
  if (samePlace(await workingDirectoryOf(rt, childId), workspace)) return
  const controller = await rt.sessionController?.()
  if (controller === undefined) throw Object.assign(new Error('no session controller'), { code: 'REPAIR_UNAVAILABLE' })
  const found = await controller.resolveAgent(childId)
  if ('error' in found) throw found.error
  await rt.workingDirectory.set(found.agent, workspace)
}

/**
 * Continue one older conversation of an import (idempotent; resumes an interrupted run).
 * @param rt - Host services.
 * @param record - the import.
 * @param original - the older conversation's id.
 * @param workspace - the imported workspace (real path).
 * @param journal - this import's journal (updated and written).
 * @returns the outcome.
 */
export async function continueOne(
  rt: ContinueRuntime, record: ImportRecord, original: string, workspace: string, journal: Journal, dataDir?: string,
): Promise<ContinueOutcome> {
  const continued = readContinued(record.dir)
  const save = (): void => { writeJournal(record.dir, journal) }
  let child = continued[original]
  // The same older conversation already continued here (by an earlier import, kept by its undo, or found in the
  // session index): that child is used again instead of a second copy.
  if (child === undefined && dataDir !== undefined && journal.planned[original] === undefined) {
    const earlier = await existingChild(rt, dataDir, record.id, original, workspace)
    if (earlier !== undefined) {
      try {
        await ensureDirectory(rt, earlier.id, workspace)
        await (await workspaceFor(rt, workspace)).attachSession(earlier.id)
        writeContinued(record.dir, { ...readContinued(record.dir), [original]: earlier.id })
        child = earlier.id
      } catch (error) {
        rt.warn?.(`os-optics import: could not reuse ${earlier.id} (${earlier.from}) for ${original}, so it is continued again as a new conversation: ${String(error)}`)
      }
    }
  }
  if (child === undefined) {
    child = journal.planned[original] ?? `session-${randomUUID()}`
    if (journal.planned[original] !== child) {
      journal.planned[original] = child
      save()
    }
    try {
      // Before the child exists: the runtime asks for its binding as soon as it opens it.
      if (rt.bindings !== undefined) carryBinding(rt.bindings, record, original, child, workspace)
      if (await exists(rt, child)) {
        await ensureDirectory(rt, child, workspace)
      } else if (await forkInto(rt, original, child, workspace) === 'empty') {
        delete journal.planned[original]
        if (!journal.empty.includes(original)) journal.empty.push(original)
        save()
        return { state: 'empty' }
      }
      await (await workspaceFor(rt, workspace)).attachSession(child)
    } catch (error) {
      journal.failed[original] = errorCode(error)
      save()
      rt.warn?.(`os-optics import: could not continue ${original}: ${String(error)}`)
      return { state: 'failed', code: journal.failed[original]! }
    }
    writeContinued(record.dir, { ...readContinued(record.dir), [original]: child })
    delete journal.planned[original]
    delete journal.failed[original]
    save()
  }
  // Only after the fork is stored, attached and recorded: hide the original (it stays, byte-identical).
  if (!journal.archived.includes(original)) {
    try {
      if (!rt.workspaceRegistry.archivedSessionIds.includes(original)) await rt.workspaceRegistry.archiveSession(original)
      journal.archived.push(original)
      save()
    } catch (error) {
      rt.warn?.(`os-optics import: continued ${original} as ${child}, but could not archive the original: ${String(error)}`)
    }
  }
  return { state: 'continued', child, archived: journal.archived.includes(original) }
}

/**
 * Older conversations the user asked to continue whose run was cut off. The planned child may exist already and still
 * point at the older conversation's folder (its inherited history says so), so the run is finished without a new click.
 */
function interrupted(record: ImportRecord): string[] {
  const { planned, failed } = readJournal(record.dir)
  const continued = readContinued(record.dir)
  return Object.keys(planned).filter(id => failed[id] === undefined && continued[id] === undefined)
}

/**
 * Continue the older conversations of an import, all of them or one ("Continue here"). One started in another folder
 * (the report's `elsewhere`) is continued only when it is the `only` one asked for.
 * @param rt - Host services.
 * @param dataDir - this data folder.
 * @param importId - which import (default: the latest).
 * @param only - one original, or all the report lists.
 * @param explicit - the user asked (continues even when the import did not carry conversations).
 * @returns outcome per original.
 */
export async function continueImport(
  rt: ContinueRuntime, dataDir: string, importId?: string, only?: string, explicit = false,
): Promise<{ importId?: string; outcomes: Record<string, ContinueOutcome>; reason?: 'no-import' | 'not-done' | 'not-carried' | 'unknown-session' | 'no-workspace' }> {
  const record = importId === undefined ? latestRecord(dataDir) : readImport(dataDir, importId)
  if (record?.status === undefined) return { outcomes: {}, reason: 'no-import' }
  if (record.status.action !== 'import' || record.status.state !== 'done') return { importId: record.id, outcomes: {}, reason: 'not-done' }
  const all = explicit || carriesConversations(record)
  const cutOff = new Set(interrupted(record))
  if (!all && cutOff.size === 0) return { importId: record.id, outcomes: {}, reason: 'not-carried' }
  const { sessions, elsewhere } = summarizeReport(record.report, record.request)
  const targets = [...sessions, ...elsewhere].map(s => s.id)
    .filter((id, i) => only !== undefined ? id === only : (all && i < sessions.length) || cutOff.has(id))
  if (only !== undefined && (targets.length === 0 || !SESSION_ID.test(only))) return { importId: record.id, outcomes: {}, reason: 'unknown-session' }
  let workspace: string
  try {
    workspace = realpathSync.native(importedWorkspace(dataDir, record))
  } catch {
    return { importId: record.id, outcomes: {}, reason: 'no-workspace' }
  }
  const journal = readJournal(record.dir)
  if (explicit && only !== undefined && journal.failed[only] !== undefined) {
    // Written before the retry: one that is cut off is then finished at the next start, like a first try.
    delete journal.failed[only]
    writeJournal(record.dir, journal)
  }
  const outcomes: Record<string, ContinueOutcome> = {}
  for (const original of targets) {
    // A failure is retried only when the user asks again.
    if (!explicit && journal.failed[original] !== undefined) {
      outcomes[original] = { state: 'failed', code: journal.failed[original]! }
      continue
    }
    if (journal.empty.includes(original)) {
      outcomes[original] = { state: 'empty' }
      continue
    }
    outcomes[original] = await continueOne(rt, record, original, workspace, journal, dataDir)
  }
  return { importId: record.id, outcomes }
}

/** Whether an import still has older conversations to continue automatically. */
export function needsContinuation(dataDir: string): boolean {
  const record = latestRecord(dataDir)
  if (record?.status?.action !== 'import' || record.status.state !== 'done') return false
  if (interrupted(record).length > 0) return true
  if (!carriesConversations(record)) return false
  const continued = readContinued(record.dir)
  const journal = readJournal(record.dir)
  return summarizeReport(record.report, record.request).sessions
    .some(s => (continued[s.id] === undefined && journal.failed[s.id] === undefined && !journal.empty.includes(s.id))
      || (continued[s.id] !== undefined && !journal.archived.includes(s.id)))
}

interface ListedWorkspace { readonly path?: unknown; readonly title?: unknown }

/** The records of a runtime workspace list file, by id (read only; empty when absent or unreadable). */
function listedWorkspaces(file: string): Record<string, ListedWorkspace> {
  try {
    const doc = JSON.parse(readFileSync(file, 'utf8')) as { tables?: { workspaces?: unknown } }
    const table = doc.tables?.workspaces
    return typeof table === 'object' && table !== null && !Array.isArray(table) ? table as Record<string, ListedWorkspace> : {}
  } catch {
    return {}
  }
}

/** Whether an undone import still has its workspace list to tidy (once). */
export function needsTidy(record: ImportRecord | undefined): boolean {
  return record?.status?.action === 'rollback' && record.status.state === 'rolled-back' && !existsSync(join(record.dir, TIDY_FILE))
}

/**
 * After an undo that kept the workspace list (it changed after the import, for example because older conversations
 * were continued here), take off the list the entries the import brought from the older folder that no longer have a
 * conversation: their logs were removed by the undo. An entry is the import's when the list before the import (the
 * launcher's `r/` copy) did not have it and the older folder's list (or the report's older records) did. Removing an
 * entry keeps its folder and every session log; an entry with any conversation still here stays. Recorded in
 * `undo-tidy.json`, so it runs once.
 * @returns the titles (or paths) of the entries removed.
 */
export async function tidyAfterUndo(rt: ContinueRuntime, dataDir: string, importId: string): Promise<{ removed: string[] }> {
  const record = readImport(dataDir, importId)
  if (!needsTidy(record)) return { removed: [] }
  const removed: string[] = []
  const kept = record.status?.kept_changed?.find(k => k.path === WORKSPACE_LIST_REL)
  const registry = rt.workspaceRegistry
  if (kept?.aside !== undefined && registry.get !== undefined && registry.delete !== undefined) {
    const before = listedWorkspaces(join(record.dir, ...kept.aside.split('/')))
    const report = (typeof record.report === 'object' && record.report !== null ? record.report : {}) as {
      source?: unknown; workspace_list?: { older_records?: unknown }
    }
    const fromOlder = new Set<string>(Object.keys(typeof report.source === 'string'
      ? listedWorkspaces(join(report.source, ...WORKSPACE_LIST_REL.split('/')))
      : {}))
    const olderRecords = report.workspace_list?.older_records
    if (Array.isArray(olderRecords)) {
      for (const r of olderRecords) if (typeof (r as { id?: unknown }).id === 'string') fromOlder.add((r as { id: string }).id)
    }
    const now = listedWorkspaces(join(dataDir, ...WORKSPACE_LIST_REL.split('/')))
    for (const [id, listed] of Object.entries(now)) {
      if (id in before || !fromOlder.has(id)) continue
      const live = registry.get(id)
      if (live === undefined) continue
      let left = false
      for (const sessionId of live.sessionIds) {
        if (await exists(rt, sessionId)) { left = true; break }
      }
      if (left) continue
      // The folder is read first: the record's environment goes with it.
      const name = typeof listed.title === 'string' && listed.title !== '' ? listed.title
        : workspaceDirectory(registry.environments, live) ?? (typeof listed.path === 'string' && listed.path !== '' ? listed.path : live.id)
      if (await registry.delete(id)) removed.push(name)
    }
  }
  writeJsonAtomic(join(record.dir, TIDY_FILE), { removed, at: new Date().toISOString() })
  return { removed }
}

/**
 * After an undo, once: the kept continued conversations (`continued.json` of the undone import) whose model is on a
 * route the import had added and the undo removed would fail at their next message (the runtime has no adapter for
 * it). Each one is recorded, and the result panel asks the user to choose a model in that conversation; the plugin
 * does not change a conversation's model. A conversation on any other route is left alone. Recorded in `undo-models.json`, so it runs once;
 * nothing is recorded while the session controller or the model routes are not up yet (it runs again on a later
 * status read).
 * @returns what was found and done, or undefined when it could not look yet (or there was nothing to do).
 */
export async function repairModelsAfterUndo(rt: ContinueRuntime, dataDir: string, importId: string): Promise<{ conversations: UndoModelRepair[] } | undefined> {
  const record = readImport(dataDir, importId)
  if (!needsModelRepair(record)) return undefined
  const llm = rt.llm?.()
  const controller = await rt.sessionController?.()
  if (llm === undefined || controller === undefined) return undefined
  const routes = new Set(llm.listProviders().map(p => p.id))
  // The model routes are not registered yet: looked at again later rather than taking every route for removed.
  if (routes.size === 0) return undefined
  // The routes the import brought (route by route, or the older folder's default when it came with the whole profile).
  const summary = summarizeReport(record.report, record.request)
  const removed = new Set([...summary.providers.added, ...(summary.defaultModel?.older?.provider === undefined ? [] : [summary.defaultModel.older.provider])])
  const conversations: UndoModelRepair[] = []
  for (const [original, child] of Object.entries(readContinued(record.dir))) {
    if (!(await exists(rt, child))) continue
    let found: { agent: AgentFace } | { error: unknown }
    try {
      found = await controller.resolveAgent(child)
    } catch (error) {
      found = { error }
    }
    if ('error' in found) {
      rt.warn?.(`os-optics import: could not look at the model of ${child} after the undo: ${String(found.error)}`)
      continue
    }
    const model = found.agent.model
    const current = model?.current()
    if (model === undefined || current?.provider === undefined || current.model === undefined) continue
    if (routes.has(current.provider) || !removed.has(current.provider)) continue
    // Only recorded: the user chooses the model in that conversation (the chat box's model menu). Switching it here
    // was not verified end to end, so the plugin does not change a conversation's model by itself.
    conversations.push({ original, child, from: { provider: current.provider, model: current.model }, state: 'choose' })
  }
  writeJsonAtomic(join(record.dir, UNDO_MODELS_FILE), { conversations, at: new Date().toISOString() })
  return { conversations }
}
