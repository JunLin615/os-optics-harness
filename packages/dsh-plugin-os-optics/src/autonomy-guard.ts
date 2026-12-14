/**
 * Runtime guard for the Autonomous design mode: no agent may block on a human answer.
 *
 * In Autonomous mode nobody is expected to answer while a design runs, yet the user may step in at any time. The
 * Kit's guidance says so (`os-optics-kit mode`, every team brief); this guard makes it hold at runtime. While the
 * mode in force is autonomous, a `tools/pre-execute` listener denies the blocking question tool to every agent:
 * the lead, helpers started with `subagent`, workflow children and calls nested inside `run_code`. The model gets
 * the denial as the tool's error result and carries on, so the turn never waits on a question nobody will answer.
 * Messages the user sends still reach the agent as usual. In User-Directed mode the guard does nothing.
 *
 * The mode in force follows the Kit's precedence: `OS_OPTICS_DESIGN_MODE` (a session override), else the mode the
 * plugin keeps in step with the workbench header and `os-optics-kit mode` (`DesignModeSync`), else the header's
 * saved value, else the Kit settings file, else autonomous.
 */
import { DEFAULT_MODE, normalizeMode, readSettings, settingsPath, type DesignMode } from './design-mode.ts'

/** Tools that suspend the turn until a human answers. */
export const BLOCKING_TOOLS: ReadonlySet<string> = new Set(['ask_user_question'])
export const ENV_MODE = 'OS_OPTICS_DESIGN_MODE'
export const DENIAL_INFO = { name: 'OsOpticsAutonomousMode', code: 'USER_INPUT_UNAVAILABLE' } as const

/** The model-facing reason a blocking question is refused. */
export const DENIAL_REASON = 'Design mode is Autonomous: nobody is waiting to answer, so ask_user_question is not '
  + 'available and no human input will arrive for it. Do not wait or ask again in another form. Decide with '
  + 'engineering judgement: take the most reasonable reading, record it as an assumption (`os-optics-kit team ledger '
  + 'add assumption TEXT` when a team record exists, else in your report), keep another reading open as a route when '
  + 'it matters, and continue the design. If you are a helper, put open choices in your result for the agent that '
  + 'started you. Leave undone, and name in your final answer, only an action the user alone may authorise. '
  + 'Instructions the user sends at any time still apply.'

export type Decision = { kind: 'allow' } | { kind: 'deny'; reason: string; info: typeof DENIAL_INFO }

/** Whether a call to `tool` may run under `mode`. */
export function decide(tool: string, mode: DesignMode): Decision {
  if (mode === 'autonomous' && BLOCKING_TOOLS.has(tool)) {
    return { kind: 'deny', reason: DENIAL_REASON, info: DENIAL_INFO }
  }
  return { kind: 'allow' }
}

export interface ModeSources {
  /** The process environment (for the session override). */
  readonly env?: NodeJS.ProcessEnv
  /** The mode the plugin keeps in step (`DesignModeSync.current`), when it is running. */
  synced(): DesignMode | undefined
  /** The header's saved value. */
  saved(): DesignMode | undefined
  /** The Kit settings file's mode; undefined when unset or unreadable. */
  file?(): Promise<DesignMode | undefined>
}

/** The design mode in force, by the Kit's precedence. */
export async function modeInForce(sources: ModeSources): Promise<DesignMode> {
  const env = (sources.env ?? process.env)[ENV_MODE]
  const override = normalizeMode(env)
  if (override !== undefined) return override
  const known = sources.synced() ?? sources.saved()
  if (known !== undefined) return known
  const fromFile = await (sources.file ?? defaultFile(sources.env))()
  return fromFile ?? DEFAULT_MODE
}

function defaultFile(env?: NodeJS.ProcessEnv): () => Promise<DesignMode | undefined> {
  return async () => {
    try {
      const read = await readSettings(settingsPath(env ?? process.env))
      return read.state === 'ok' ? read.mode : undefined
    } catch {
      return undefined
    }
  }
}

interface Execution { readonly name: string }
type PreDecision = { kind: 'allow' } | { kind: 'deny'; reason: string; info?: { name: string; code: string } }
  | { kind: 'cancel' } | { kind: 'ask'; reason?: string }

export interface GuardContext {
  on(event: 'tools/pre-execute', listener: (exec: Execution, next: () => Promise<PreDecision>) => Promise<PreDecision>,
     options?: { prepend?: boolean }): unknown
}

/**
 * Register the guard on `ctx`: a non-scoped, prepended `tools/pre-execute` listener, so it sees every agent's
 * calls (nested `run_code` calls included) before any other gate. Only the blocking tools pay for the mode lookup.
 */
export function installAutonomyGuard(ctx: GuardContext, sources: ModeSources): void {
  ctx.on('tools/pre-execute', async (exec, next) => {
    if (!BLOCKING_TOOLS.has(exec.name)) return next()
    const decision = decide(exec.name, await modeInForce(sources))
    return decision.kind === 'deny' ? decision : next()
  }, { prepend: true })
}
