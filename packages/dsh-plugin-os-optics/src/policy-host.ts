/**
 * Host wiring of the one OS Optics policy (`policy.ts`, os-optics-agent#12). Three parts, each reading the same
 * resolved decisions:
 *
 * 1. **The design-mode route** (`/api/os-optics.design-mode`, `policy-contract.ts`): GET answers the mode in force,
 *    POST saves the user's choice in the Kit settings file, the only store. The workbench header uses nothing else.
 * 2. **The default preset for new sessions**: a light check (once a second, read-only unless something is owed)
 *    applies `defaultPresetPlan` to the agent-preset registry's `selectedDefault`, recording what it wrote in the
 *    plugin's hidden `policyPreset` field, so a preset the user picked is never replaced. At start it also migrates
 *    the 0.3.0 profile mirror `designMode` once (`legacyModeMigration`, `legacyMarker`).
 * 3. **Agent Teams mode at creation**: an `agent/created` listener switches DSH Agent Teams on for a new root Session
 *    on the lead while the mode is Autonomous; a preset change on a blank Session before its first turn is decided
 *    again (`blankPresetChanged`). A stored Session in which no turn ever started counts as new: after a restart New
 *    session reuses it by resuming it. Other resumed and running Sessions and the user's own toggle are left alone; a failure is
 *    logged and never fails the Agent's creation. `agent-team.defaultEnabled` stays unset.
 */
import { readTrial } from './farema.ts'
import {
  LEAD_PRESET, defaultPresetPlan, blankPresetChanged, legacyMarker, legacyModeMigration, modeNow, newRootTeamMode,
  normalizeMode, readSettings, settingsPath, writeSettings, type ResolvedMode, type TeamSelection,
} from './policy.ts'
import {
  DESIGN_MODE_PATH, DESIGN_MODE_SCHEMA, parseDesignModeRequest, type DesignModeAnswer,
} from './policy-contract.ts'

/** Registry row whose volatile `selectedDefault` is the default preset for new sessions. */
export const REGISTRY_ENTRY = 'agent-preset-registry'
/** This plugin's hidden field: the default preset the policy last wrote (its provenance marker). */
export const MARKER_FIELD = 'policyPreset'
/** The 0.3.0 profile mirror of the design mode, read once for the migration. */
export const LEGACY_FIELD = 'designMode'
/** How often the default preset is checked against the mode (a Kit `mode set` has no change event). */
const CHECK_MS = 1000
/** How long a missing or loading lead preset is trusted before it is listed again. */
const LEAD_RECHECK_MS = 5000

interface Volatile<T> { get(): T }

export interface PolicyConfig {
  readonly designMode?: Volatile<unknown>
  readonly policyPreset?: Volatile<unknown>
}

interface Logger {
  warn(message: string, ...args: unknown[]): void
  info?(message: string, ...args: unknown[]): void
}

interface SettingsRow { ns: string; schema?: unknown; value: unknown }

type MutateOp = { op: 'set'; path: readonly string[]; value: unknown } | { op: 'unset'; path: readonly string[] }

interface SettingsService {
  describe(): SettingsRow[]
  mutate(ns: string, ops: readonly MutateOp[]): Promise<void>
}

interface FetchRoute {
  readonly path: string
  readonly methods: readonly ('GET' | 'POST')[]
  readonly requestBody: 'buffered'
  readonly fetch: (request: Request) => Promise<Response>
}

interface SessionEvent { readonly type: string; readonly seq: number; readonly data?: unknown }
interface Session {
  readonly id: string
  readonly header: { readonly origin?: string; readonly agentPreset?: string }
  readonly inheritedEventCount: number
  readEvents(fromSeq?: number): Promise<readonly SessionEvent[]>
}
export interface Agent { readonly id: string; readonly session: Session; readonly ctx: unknown }

interface AgentPresets {
  /** The preset new sessions get now: the selected default, else the deployment's. */
  readonly defaultId?: string | undefined
  list(): Promise<{ id: string; broken?: unknown }[]>
  composedPreset(ctx: unknown): string | undefined
  presetForSession(session: Session): string | null
}
interface AgentTeams { setEnabled(agent: Agent, enabled: boolean, signal?: AbortSignal): Promise<void> }
interface Subagents { rootOf(agent: Agent): Agent }
interface Agents {
  get(id: string): Agent | undefined
  turnBoundaryOf(session: Session): { readonly openTurnStartSeq: number | null; readonly lastTurn: number }
}

type HostOn = {
  (event: 'agent/created', listener: (payload: { agent: Agent; source: string; signal?: AbortSignal }) => unknown): unknown
  (event: 'agent/status', listener: (payload: { agent: Agent; status: string }) => void): unknown
  (event: 'agent/disposed', listener: (payload: { agent: Agent }) => void): unknown
  (event: 'agent-preset/selected', listener: (sessionId: string, preset: string) => void): unknown
  (event: 'settings/document-updated', listener: (ns: string) => void): unknown
}

export interface PolicyHostContext {
  readonly logger: Logger
  readonly fiber: unknown
  inject<T>(names: string[], callback: (ctx: T & { effect(execute: () => () => void): unknown; on: HostOn }) => void): unknown
}

/** Warn once per distinct message (a lasting condition is not logged every check). */
function onceLogger(logger: Logger): (message: string) => void {
  const seen = new Set<string>()
  return (message) => {
    if (seen.has(message)) return
    if (seen.size > 32) seen.clear()
    seen.add(message)
    logger.warn('os-optics policy: %s', message)
  }
}

/** The route's answer for a resolved mode. */
export function designModeAnswer(resolved: ResolvedMode): DesignModeAnswer {
  return { schema: DESIGN_MODE_SCHEMA, v: 1, mode: resolved.mode, source: resolved.source, writable: resolved.writable }
}

/**
 * The Session's own Agent Teams selection, as DSH reads it: the last `team/mode` after the fork-inherited prefix, or
 * a task of its own board.
 */
export async function savedTeamSelection(session: Session): Promise<{ saved: boolean | undefined; seq: number | undefined }> {
  const events = await session.readEvents(session.inheritedEventCount)
  let saved: boolean | undefined
  let seq: number | undefined
  for (const event of events) {
    if (event.type === 'team/mode') {
      saved = (event.data as { enabled?: unknown } | undefined)?.enabled === true
      seq = event.seq
    } else if (event.type === 'team/task' && saved === undefined) {
      saved = true
    }
  }
  return { saved, seq }
}

/**
 * Install the policy on the plugin's Host context.
 * @param ctx - the plugin's Host context.
 * @param config - the plugin's own volatile fields (the old mirror and the marker).
 * @param env - the Host environment.
 * @returns `checkPreset`: run the default-preset check now (it also runs at start, after a change and every second).
 */
export function installPolicy(ctx: PolicyHostContext, config: PolicyConfig,
                              env: NodeJS.ProcessEnv = process.env): { checkPreset(): Promise<void> } {
  const warn = onceLogger(ctx.logger)
  const arch = readTrial(env)?.effective.team_arch ?? 'farema'
  // In the controls return only the policy's own preset selection to the standard deployment
  // default. Preserve explicit picks and never change the person's design mode.
  const teamMode = (): ResolvedMode['mode'] => arch === 'farema' ? resolve().mode : 'user-directed'
  const resolve = (): ResolvedMode => {
    const resolved = modeNow(env)
    for (const message of resolved.warnings) warn(message)
    return resolved
  }
  // The preset check, if the settings service runs; the route calls it after a change.
  let checkPreset: () => Promise<void> = async () => undefined

  // ---- 1. The design-mode route ----
  ctx.inject<{ connection: { fetch: { register(route: FetchRoute): () => Promise<void> } } }>(['connection'], (child) => {
    const json = (status: number, body: unknown): Response =>
      Response.json(body, { status, headers: { 'cache-control': 'no-store' } })
    child.effect(() => {
      const dispose = child.connection.fetch.register({
        path: DESIGN_MODE_PATH,
        methods: ['GET', 'POST'],
        requestBody: 'buffered',
        fetch: async (request) => {
          if (request.method === 'GET') return json(200, designModeAnswer(resolve()))
          let body: unknown
          try { body = await request.json() } catch { return json(400, { error: 'body is not JSON' }) }
          const mode = parseDesignModeRequest(body)
          if (mode === undefined) return json(400, { error: 'mode must be autonomous or user-directed' })
          const before = resolve()
          if (!before.writable) return json(409, { error: 'not-writable', ...designModeAnswer(before) })
          try {
            if (!await writeSettings(settingsPath(env), mode)) {
              return json(409, { error: 'not-writable', ...designModeAnswer(resolve()) })
            }
          } catch (error) {
            warn(`the design mode could not be saved: ${error instanceof Error ? error.message : String(error)}`)
            return json(500, { error: 'failed', ...designModeAnswer(resolve()) })
          }
          await checkPreset()
          return json(200, designModeAnswer(resolve()))
        },
      })
      return () => { void dispose() }
    })
  })

  // ---- 2. The default preset for new sessions, and the one-shot migration ----
  ctx.inject<{ settings: SettingsService; agentPresets: AgentPresets }>(['settings', 'agentPresets'], (child) => {
    const entryId = (ctx.fiber as { entry?: { options?: { id?: unknown } } } | undefined)?.entry?.options?.id
    const own = (): string | undefined => typeof entryId === 'string'
      ? entryId
      : child.settings.describe().find(row => {
        const dict = (row.schema as { dict?: Record<string, unknown> } | undefined)?.dict
        return dict !== undefined && Object.hasOwn(dict, MARKER_FIELD)
      })?.ns
    const marker = (): string | undefined => {
      const value = config.policyPreset?.get()
      return typeof value === 'string' && value !== '' ? value : undefined
    }
    const writeOwn = async (ops: readonly MutateOp[]): Promise<void> => {
      const ns = own()
      if (ns !== undefined) await child.settings.mutate(ns, ops)
    }
    /** The registry's selected default; null while the registry row is not there. */
    const selected = (): string | undefined | null => {
      const row = child.settings.describe().find(r => r.ns === REGISTRY_ENTRY)
      if (row === undefined) return null
      const value = (row.value as { selectedDefault?: unknown } | undefined)?.selectedDefault
      return typeof value === 'string' ? value : undefined
    }
    // `describe()` reads every settings form and the profile's YAML again (about 50 ms), too much for each check: what
    // it said holds until the settings service reports a change of the registry or the default itself is another one.
    let known: { readonly selected: string | undefined; readonly defaultId: string | undefined } | undefined
    child.on('settings/document-updated', (ns) => { if (ns === REGISTRY_ENTRY) known = undefined })
    const selectedNow = (): string | undefined | null => {
      const { defaultId } = child.agentPresets
      if (known === undefined || known.defaultId !== defaultId) {
        const value = selected()
        if (value === null) return null
        known = { selected: value, defaultId }
      }
      return known.selected
    }
    let leadCheckedAt = 0
    let leadAvailable = false
    const lead = async (): Promise<boolean> => {
      if (leadAvailable || Date.now() - leadCheckedAt < LEAD_RECHECK_MS) return leadAvailable
      leadCheckedAt = Date.now()
      try {
        leadAvailable = (await child.agentPresets.list()).some(p => p.id === LEAD_PRESET && p.broken === undefined)
      } catch {
        leadAvailable = false
      }
      return leadAvailable
    }
    let migrated = false
    const migrate = async (): Promise<void> => {
      const stored = config.designMode?.get()
      const legacy = normalizeMode(stored)
      const present = stored !== undefined
      const current = selected()
      if (current === null) return
      const adopted = legacyMarker({ legacy, selected: current, marker: marker() })
      if (adopted !== marker()) await writeOwn([{ op: 'set', path: [MARKER_FIELD], value: adopted }])
      const plan = legacyModeMigration({ legacy, file: await readSettings(settingsPath(env)) })
      if (plan.write !== undefined && !await writeSettings(settingsPath(env), plan.write)) return
      if (plan.write !== undefined) ctx.logger.info?.('os-optics policy: moved the saved design mode %s to the Kit settings file', plan.write)
      if (plan.done && present) await writeOwn([{ op: 'unset', path: [LEGACY_FIELD] }])
      migrated = plan.done
    }
    let running: Promise<void> | undefined
    let disposed = false
    const step = async (): Promise<void> => {
      if (!migrated) await migrate()
      const current = selectedNow()
      if (current === null || disposed) return
      const mode = teamMode()
      const plan = defaultPresetPlan({ mode, selected: current, marker: marker(),
                                       leadAvailable: mode === 'autonomous' && current === undefined ? await lead() : true })
      if (plan === undefined || disposed) return
      // The user may have picked a preset meanwhile: decide on what is there now.
      known = undefined
      if (selected() !== current) return
      if ('set' in plan) {
        await writeOwn([{ op: 'set', path: [MARKER_FIELD], value: plan.marker }])
        await child.settings.mutate(REGISTRY_ENTRY, [{ op: 'set', path: ['selectedDefault'], value: plan.set }])
      } else {
        await child.settings.mutate(REGISTRY_ENTRY, [{ op: 'unset', path: ['selectedDefault'] }])
        await writeOwn([{ op: 'unset', path: [MARKER_FIELD] }])
      }
    }
    const check = (): Promise<void> => {
      running ??= step().catch((error: unknown) => {
        warn(`the default preset could not be updated: ${error instanceof Error ? error.message : String(error)}`)
      }).finally(() => { running = undefined })
      return running
    }
    checkPreset = check
    void check()
    child.effect(() => {
      const timer = setInterval(() => { void check() }, CHECK_MS)
      ;(timer as { unref?: () => void }).unref?.()
      return () => {
        disposed = true
        clearInterval(timer)
        if (checkPreset === check) checkPreset = async () => undefined
      }
    })
  })

  installTeamMode(ctx, teamMode)
  return { checkPreset: () => checkPreset() }
}

/** Shared session policy. The CLI never selects or migrates a workbench default. */
export function installTeamMode(ctx: PolicyHostContext, teamMode: () => ResolvedMode['mode']): void {
  ctx.inject<{ agentTeams: AgentTeams; agentPresets: AgentPresets; subagents: Subagents; agents: Agents }>(
    ['agentTeams', 'agentPresets', 'subagents', 'agents'], (child) => {
    /** Root Sessions created or resumed in this Host in which no turn has started: the preset they were decided for. */
    const blank = new Map<string, { preset: string | undefined }>()
    /** The `team/mode` event the policy last wrote, per Session. */
    const ours = new Map<string, number>()
    const presetOf = (agent: Agent): string | undefined =>
      child.agentPresets.composedPreset(agent.ctx) ?? child.agentPresets.presetForSession(agent.session)
        ?? agent.session.header.agentPreset
    const isRoot = (agent: Agent): boolean => {
      try { return child.subagents.rootOf(agent) === agent } catch { return false }
    }
    const neverRan = (agent: Agent): boolean => {
      const { openTurnStartSeq, lastTurn } = child.agents.turnBoundaryOf(agent.session)
      return openTurnStartSeq === null && lastTurn === 0
    }
    const apply = async (agent: Agent, enabled: boolean, signal?: AbortSignal): Promise<void> => {
      await child.agentTeams.setEnabled(agent, enabled, signal)
      const after = await savedTeamSelection(agent.session)
      if (after.seq !== undefined) ours.set(agent.id, after.seq)
    }
    const failed = (agent: Agent, error: unknown): void => {
      ctx.logger.warn('os-optics policy: Agent Teams mode was not changed for session %s: %s', agent.id,
                      error instanceof Error ? error.message : String(error))
    }

    child.on('agent/created', async ({ agent, source, signal }) => {
      try {
        const origin = agent.session.header.origin
        const unused = source === 'resume' && neverRan(agent)
        if ((source !== 'startup' && !unused) || origin === 'subagent' || !isRoot(agent)) return
        const preset = presetOf(agent)
        blank.set(agent.id, { preset })
        const { saved } = await savedTeamSelection(agent.session)
        const action = newRootTeamMode({ mode: teamMode(), preset, source, unused, origin, saved })
        if (action === 'enable') await apply(agent, true, signal)
      } catch (error) {
        // A default, not a precondition: the Session starts with Team mode off.
        failed(agent, error)
      }
      return undefined
    })
    // The first turn fixes the Session: from then on only the user changes its Team mode.
    child.on('agent/status', ({ agent, status }) => { if (status === 'running') blank.delete(agent.id) })
    child.on('agent/disposed', ({ agent }) => { blank.delete(agent.id); ours.delete(agent.id) })
    child.on('agent-preset/selected', (sessionId, preset) => {
      const entry = blank.get(sessionId)
      if (entry === undefined || entry.preset === preset) return
      entry.preset = preset
      const agent = child.agents.get(sessionId)
      if (agent === undefined) return
      void (async () => {
        try {
          const { saved, seq } = await savedTeamSelection(agent.session)
          const selection: TeamSelection = seq === undefined && saved === undefined
            ? 'none'
            : seq !== undefined && seq === ours.get(agent.id) ? (saved === true ? 'ours-on' : 'ours-off') : 'user'
          const action = blankPresetChanged({ mode: teamMode(), preset, selection })
          // Decided against a turn that has started meanwhile: leave it.
          if (action === 'leave' || blank.get(sessionId) !== entry || entry.preset !== preset) return
          await apply(agent, action === 'enable')
        } catch (error) {
          failed(agent, error)
        }
      })()
    })
  })
}
