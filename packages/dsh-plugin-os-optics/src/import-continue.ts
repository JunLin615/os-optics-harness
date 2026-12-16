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
 */
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import {
  carriesConversations, importIds, importedWorkspace, latestRecord, readContinued, readImport, readJournal,
  writeContinued, writeJournal, writeJsonAtomic, type ImportRecord, type Journal,
} from './import-files.ts'
import { SESSION_ID, TIDY_FILE, WORKSPACE_LIST_REL, summarizeReport } from './import-contract.ts'

/** The event fields the boundary rule reads. */
export interface EventFace {
  readonly type: string
  readonly seq: number
  readonly surfaceOp?: string
}

export interface ObservationFace {
  readonly header: { readonly id: string; readonly cwd?: string; readonly origin?: string }
  readonly cursor: number
  readonly persistedEventCount?: number
  readonly projections?: { readonly values: { readonly agentPreset?: string | null } }
  readonly data: {
    readEvents(fromSeq: number, toSeqExclusive: number): Promise<readonly EventFace[]>
    fork(childId: string, options: { at: number; meta: Record<string, unknown> }): Promise<unknown>
  }
  [Symbol.dispose](): void
}

export interface AgentFace { readonly session: unknown }

export interface WorkspaceFace {
  readonly id: string
  readonly path: string
  readonly sessionIds: readonly string[]
  attachSession(sessionId: string): Promise<void>
}

/** The Host services continuation uses (the real ones are injected; tests pass fakes). */
export interface ContinueRuntime {
  readonly sessionQuery: { observeSession(sessionId: string, options?: { projectionMode?: 'all' | 'none' }): Promise<ObservationFace> }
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
  }
  readonly workingDirectory: { set(agent: AgentFace, path: string): Promise<string> }
  /** Live working-directory repair for a child that exists but was not finished (the controller's own resume). */
  readonly sessionController?: { resolveAgent(sessionId: string): Promise<{ agent: AgentFace } | { error: unknown }> }
  readonly agentDefaultModel?: { currentSelection(): { provider?: string; model?: string; reasoningEffort?: unknown } }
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
    if (source.header.origin === 'subagent' || source.header.origin === 'side') throw Object.assign(new Error('not an ordinary conversation'), { code: 'NOT_ORDINARY' })
    const events = await source.data.readEvents(0, source.cursor + 1)
    const boundary = latestCompletedBoundary(events)
    if (boundary === undefined || events[boundary]?.seq !== boundary) return 'empty'
    const preset = source.projections?.values.agentPreset
    const child = await source.data.fork(childId, {
      at: boundary,
      // No `origin`: the child is an ordinary conversation, listed like any other (a `side` child is hidden).
      meta: { cwd: workspace, parentSession: original, ...(typeof preset === 'string' && preset !== '' ? { agentPreset: preset } : {}) },
    })
    const selection = rt.agentDefaultModel?.currentSelection()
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

/** The child an earlier import recorded for `original`, when it still exists. */
async function earlierChild(rt: ContinueRuntime, dataDir: string, importId: string, original: string): Promise<string | undefined> {
  for (const id of importIds(dataDir)) {
    if (id === importId) continue
    const child = readContinued(readImport(dataDir, id).dir)[original]
    if (child !== undefined && await exists(rt, child)) return child
  }
  return undefined
}

/** A child that exists but whose continuation was interrupted: set its directory through the controller's resume. */
async function repair(rt: ContinueRuntime, childId: string, workspace: string): Promise<void> {
  if (rt.sessionController === undefined) throw Object.assign(new Error('no session controller'), { code: 'REPAIR_UNAVAILABLE' })
  const found = await rt.sessionController.resolveAgent(childId)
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
  // The same older conversation continued by an earlier import (imported again after an undo): that child is kept,
  // so it is used again instead of a second copy.
  if (child === undefined && dataDir !== undefined && journal.planned[original] === undefined) {
    const earlier = await earlierChild(rt, dataDir, record.id, original)
    if (earlier !== undefined) {
      try {
        await repair(rt, earlier, workspace)
        await (await workspaceFor(rt, workspace)).attachSession(earlier)
        writeContinued(record.dir, { ...readContinued(record.dir), [original]: earlier })
        child = earlier
      } catch (error) {
        rt.warn?.(`os-optics import: could not reuse ${earlier} for ${original}: ${String(error)}`)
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
      if (await exists(rt, child)) {
        await repair(rt, child, workspace)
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
 * Continue the older conversations of an import, all of them or one ("Continue here").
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
  if (!explicit && !carriesConversations(record)) return { importId: record.id, outcomes: {}, reason: 'not-carried' }
  const sessions = summarizeReport(record.report, record.request).sessions.map(s => s.id)
  const targets = only === undefined ? sessions : sessions.filter(id => id === only)
  if (only !== undefined && (targets.length === 0 || !SESSION_ID.test(only))) return { importId: record.id, outcomes: {}, reason: 'unknown-session' }
  let workspace: string
  try {
    workspace = realpathSync.native(importedWorkspace(dataDir, record))
  } catch {
    return { importId: record.id, outcomes: {}, reason: 'no-workspace' }
  }
  const journal = readJournal(record.dir)
  if (explicit && only !== undefined) delete journal.failed[only]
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
  if (record === undefined || !carriesConversations(record)) return false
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
      if (await registry.delete(id)) removed.push(typeof listed.title === 'string' && listed.title !== '' ? listed.title : live.path)
    }
  }
  writeJsonAtomic(join(record.dir, TIDY_FILE), { removed, at: new Date().toISOString() })
  return { removed }
}
