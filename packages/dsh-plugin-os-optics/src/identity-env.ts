/**
 * Who is running a shell command: host-attested identity in every model shell call.
 *
 * DSH already puts the calling agent's own Session id in `DSH_SESSION_ID`. This module registers one `ctx.shellEnv`
 * contributor, `os-optics-identity`, that adds the facts a design record needs to tell agents apart:
 *
 * - `DSH_OSO_ROOT_SESSION_ID`: the top-level conversation. From the agent's Session header it steps to the parent while
 *   the Session is a subagent child; a parent that is not live ends the walk at its id. A side conversation or a
 *   rewind is its own conversation.
 * - `DSH_OSO_PRESET`: the agent's composed preset (else the one its Session header names).
 * - `DSH_OSO_PARENT_SESSION_ID`: the agent that started this one (subagents only).
 * - `DSH_OSO_AGENT_NAME`: its subagent name (`commander-1`; `commander-1/staff-1` for a helper's helper).
 * - `DSH_OSO_CONTEXT`: `root` for a conversation's own agent; `fresh` for a helper started with its own blank context
 *   (`subagent`), `fork` for one that inherited its parent's context (`subagent_fork`).
 * - `DSH_OSO_REVIEW_EXPECTED`: `1` once the team observer (`team-observer.ts`) saw substantive design work in this
 *   conversation, so the delivery record asks for independent reviews.
 * - The design binding (`design-binding.ts`, `BINDING_ENV`): `DSH_OSO_DESIGN_ID`, `_WORKSPACE`, `_VARIANT`, `_BASE`,
 *   `_SOURCE` of the design this agent writes, and `_DIR`, the absolute working folder of its working copy (where its
 *   project files, runs and deliverable go; the tool gate keeps its shell calls and file writes there); none of them
 *   when the conversation has no design yet (the runtime discards ambient `DSH_*` values, and `hostCallEnv` removes
 *   inherited ones).
 *
 * The OS Optics Kit stamps these on its team journal (`actor`), so a record shows which agent did each step and
 * whether a review came from a fresh helper. They are the host's word against honest mistakes, not a security
 * boundary: a command can still set its own variables. `resolve()` never throws; on any doubt it leaves a value out.
 */

import { BINDING_ENV, type BindingEnvKey } from './design-binding-contract.ts'

export const CONTRIBUTOR = 'os-optics-identity'
export const ROOT_KEY = 'DSH_OSO_ROOT_SESSION_ID'
export const PRESET_KEY = 'DSH_OSO_PRESET'
export const PARENT_KEY = 'DSH_OSO_PARENT_SESSION_ID'
export const NAME_KEY = 'DSH_OSO_AGENT_NAME'
export const CONTEXT_KEY = 'DSH_OSO_CONTEXT'
export const REVIEW_EXPECTED_KEY = 'DSH_OSO_REVIEW_EXPECTED'

export const VARIABLES = {
  [ROOT_KEY]: { description: 'Session id of the top-level conversation this agent works in (OS Optics).' },
  [PRESET_KEY]: { description: 'Agent preset of the calling agent, for example os-optics-lead (OS Optics).' },
  [PARENT_KEY]: { description: 'Session id of the agent that started this helper; set for helpers only (OS Optics).' },
  [NAME_KEY]: { description: 'Name of this helper in its conversation, for example commander-1 (OS Optics).' },
  [CONTEXT_KEY]: { description: 'root, fresh (a helper with its own context) or fork (inherited context) (OS Optics).' },
  [REVIEW_EXPECTED_KEY]: { description: '1 when this conversation did substantive design work that needs independent review (OS Optics).' },
  [BINDING_ENV.design]: { description: 'Id of the requirement this agent works on; unset before the conversation has one (OS Optics).' },
  [BINDING_ENV.workspace]: { description: 'Absolute workspace folder that holds the bound requirement (OS Optics).' },
  [BINDING_ENV.variant]: { description: 'The solution (a branch of the requirement\'s design tree) this agent writes (OS Optics).' },
  [BINDING_ENV.base]: { description: 'The design tree node the solution started from (OS Optics).' },
  [BINDING_ENV.source]: { description: 'requirement[@node] a derived requirement was made from: provenance only (OS Optics).' },
  [BINDING_ENV.dir]: { description: 'Absolute working folder of the bound solution: its project files, results and deliverable (OS Optics).' },
} as const

/** The binding variables, in `BINDING_ENV` order. */
export const BINDING_KEYS: readonly BindingEnvKey[] = Object.freeze(Object.values(BINDING_ENV))

export type IdentityKey = keyof typeof VARIABLES
export type AgentContext = 'root' | 'fresh' | 'fork'

/** The Session header fields this module reads. */
export interface HeaderLike {
  readonly id: string
  readonly parentSession?: string | undefined
  readonly origin?: string | undefined
  readonly isSeeded?: boolean | undefined
  readonly agentPreset?: string | undefined
}

/** Whether a Session is a subagent child (its conversation continues in the parent). */
export function isSubagent(header: HeaderLike): boolean {
  return header.origin === 'subagent' && typeof header.parentSession === 'string' && header.parentSession !== ''
}

/**
 * The top-level conversation a Session belongs to: walk up while the Session is a subagent child. `lookup` returns a
 * live Session's header; a parent that is not live ends the walk at its id.
 */
export function rootSessionId(header: HeaderLike, lookup: (id: string) => HeaderLike | undefined): string {
  const seen = new Set<string>([header.id])
  let current = header
  while (isSubagent(current)) {
    const parentId = current.parentSession as string
    if (seen.has(parentId)) return parentId
    seen.add(parentId)
    const parent = lookup(parentId)
    if (parent === undefined) return parentId
    current = parent
  }
  return current.id
}

/** How a helper got its context: from the provider that started it, else from whether its Session was seeded. */
export function contextOf(header: HeaderLike, provider: string | undefined): AgentContext | undefined {
  if (!isSubagent(header)) return 'root'
  if (provider === 'spawn') return 'fresh'
  if (provider === 'fork') return 'fork'
  if (header.isSeeded === true) return 'fork'
  if (header.isSeeded === false) return 'fresh'
  return undefined
}

/** Facts about the calling agent, as far as they are known. */
export interface IdentityFacts {
  readonly header: HeaderLike
  readonly root: string
  readonly preset?: string | undefined
  readonly name?: string | undefined
  readonly provider?: string | undefined
  readonly reviewExpected?: boolean | undefined
  /**
   * The agent's design binding as variables (`DesignBindings.envOf`); `null` or `{}` = unbound. Absent in
   * `hostCallEnv`: looked up from the binding source `installDesignBinding` registers (`useBindingSource`).
   */
  readonly designEnv?: Partial<Record<BindingEnvKey, string>> | null | undefined
}

/** The variables for one agent; unknown facts are left out. */
export function identityVariables(facts: IdentityFacts): Partial<Record<IdentityKey, string>> {
  const out: Partial<Record<IdentityKey, string>> = { [ROOT_KEY]: facts.root }
  const preset = facts.preset ?? facts.header.agentPreset
  if (typeof preset === 'string' && preset !== '') out[PRESET_KEY] = preset
  const sub = isSubagent(facts.header)
  if (sub) {
    out[PARENT_KEY] = facts.header.parentSession as string
    if (typeof facts.name === 'string' && facts.name !== '' && facts.name !== 'lead') out[NAME_KEY] = facts.name
  }
  const context = contextOf(facts.header, facts.provider)
  if (context !== undefined) out[CONTEXT_KEY] = context
  if (facts.reviewExpected === true) out[REVIEW_EXPECTED_KEY] = '1'
  const design = facts.designEnv ?? undefined
  if (design !== undefined && typeof design[BINDING_ENV.design] === 'string' && design[BINDING_ENV.design] !== '') {
    for (const key of BINDING_KEYS) {
      const value = design[key]
      if (typeof value === 'string' && value !== '') out[key] = value
    }
  }
  return out
}

/** Where the variables of a Session's design binding come from (`design-binding.ts` registers it). */
export type BindingSource = (sessionId: string) => Partial<Record<BindingEnvKey, string>>
let bindingSource: BindingSource | undefined

/**
 * Use `source` for every agent's binding variables (the shell contributor and `hostCallEnv`).
 * @returns a disposer that removes it again (only if it is still the one in use).
 */
export function useBindingSource(source: BindingSource): () => void {
  bindingSource = source
  return () => { if (bindingSource === source) bindingSource = undefined }
}

function bindingEnvOf(sessionId: string): Partial<Record<BindingEnvKey, string>> | undefined {
  try { return bindingSource?.(sessionId) } catch { return undefined }
}

/** DSH's own variable for the calling agent's Session id. */
export const SESSION_KEY = 'DSH_SESSION_ID'

/**
 * The environment for a command the host itself runs on an agent's behalf (the team observer's Kit calls): `base`
 * without any inherited `DSH_SESSION_ID` or `DSH_OSO_*` value, plus the agent's own Session id and identity variables,
 * exactly as a shell call of that agent would carry them, its design binding included (`facts.designEnv`, else the
 * agent's binding now; none when unbound).
 */
export function hostCallEnv(base: NodeJS.ProcessEnv, facts: IdentityFacts): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const [key, value] of Object.entries(base)) {
    if (key === SESSION_KEY || key.startsWith('DSH_OSO_')) continue
    env[key] = value
  }
  env[SESSION_KEY] = facts.header.id
  const designEnv = facts.designEnv !== undefined ? facts.designEnv : bindingEnvOf(facts.header.id)
  return { ...env, ...identityVariables({ ...facts, designEnv }) }
}

// ---- runtime binding (thin; typed locally like autonomy-guard.ts) ----

export interface AgentLike {
  readonly id: string
  readonly session: { readonly header: HeaderLike }
  readonly ctx: unknown
}

interface ShellEnvService {
  register(contributor: { name: string; variables: Record<string, { description: string }>;
                          resolve(execution: { agent?: AgentLike }): Record<string, string> }): () => void
}

export interface IdentityContext {
  inject(names: string[], callback: (ctx: IdentityContext & { shellEnv: ShellEnvService }) => void): unknown
  get(name: string): unknown
  on(event: 'subagent/start', listener: (info: { id: string; provider: string }) => void): unknown
}

interface SessionsService { get(id: string): { header: HeaderLike } | undefined }
interface PresetsService { composedPreset(ctx: unknown): string | undefined }
interface SubagentsService { namesOf(agent: AgentLike): { self: string; parent?: string } }

export interface IdentityOptions {
  /** Whether the conversation `root` did substantive design work (the team observer's view). */
  reviewExpected?(root: string): boolean
}

/** Facts DSH reports only on `subagent/start`, kept per child Session (refilled on a cold resume). */
export class ProviderMemory {
  private readonly providers = new Map<string, string>()
  record(id: string, provider: string): void { this.providers.set(id, provider) }
  get(id: string): string | undefined { return this.providers.get(id) }
}

/** Every identity fact for `agent`, from the live services (each one optional). */
export function liveFacts(ctx: { get(name: string): unknown }, agent: AgentLike, providers: ProviderMemory,
                          reviewExpected?: (root: string) => boolean): IdentityFacts {
  const header = agent.session.header
  const sessions = ctx.get('sessions') as SessionsService | undefined
  const root = rootSessionId(header, id => attempt(() => sessions?.get(id)?.header))
  const preset = attempt(() => (ctx.get('agentPresets') as PresetsService | undefined)?.composedPreset(agent.ctx))
  const name = isSubagent(header)
    ? attempt(() => (ctx.get('subagents') as SubagentsService | undefined)?.namesOf(agent).self)
    : undefined
  return {
    header, root, preset, name, provider: providers.get(header.id),
    reviewExpected: attempt(() => reviewExpected?.(root)), designEnv: bindingEnvOf(agent.id) ?? null,
  }
}

function attempt<T>(read: () => T): T | undefined {
  try { return read() } catch { return undefined }
}

/** Register the contributor while `ctx.shellEnv` exists; returns the provider memory the team observer shares. */
export function installIdentityEnv(ctx: IdentityContext, options: IdentityOptions = {},
                                   providers = new ProviderMemory()): ProviderMemory {
  ctx.on('subagent/start', (info) => {
    if (typeof info?.id === 'string' && typeof info.provider === 'string') providers.record(info.id, info.provider)
  })
  ctx.inject(['shellEnv'], (child) => {
    child.shellEnv.register({
      name: CONTRIBUTOR,
      variables: VARIABLES,
      resolve(execution) {
        try {
          const agent = execution.agent
          if (agent === undefined) return {}
          return identityVariables(liveFacts(ctx, agent, providers, options.reviewExpected)) as Record<string, string>
        } catch {
          return {}
        }
      },
    })
  })
  return providers
}
