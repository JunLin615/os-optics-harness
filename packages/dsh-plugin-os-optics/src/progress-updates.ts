/**
 * Progress updates: the agent the user talks to writes short updates, in the model's own words, while it works.
 *
 * The guidance itself is the runtime's: DeepSeek Harness 0.4.0 mounts `@deepseek-ai/dsh-progress-updates` in its
 * `standard` preset (section `behavior:progress-updates`, order `BEHAVIOR_PROGRESS_UPDATES`, 100, right after the
 * persona prefix), and the OS Optics lead inherits the row from `standard`. This plugin backported that section while
 * the pinned runtime lacked it (through 0.3.0-rc.2); the backport is gone. Commanders and secretaries drop the row
 * (dsh/scripts/lib/team.mjs), staff never had it.
 *
 * What stays here is the OS Optics sentence after it: in this runtime a model reply without a tool call ends the turn
 * (dsh-agent-loop), so an update sent on its own would stop an Autonomous design halfway. It is a section of its own,
 * right after the runtime's, for agents composed from PRESETS: the lead (Autonomous) and `standard` (User-Directed),
 * plus helpers that inherit one of them. Every other agent gets empty text, which the runtime neither renders nor
 * admits. `npm run test:smoke` (group f) checks that the pinned runtime still ships the guidance this sentence follows.
 */

import type { PromptPresentation } from '@deepseek-ai/dsh-system-prompt'

/** The runtime's section that this one follows. */
export const UPSTREAM_SECTION = 'behavior:progress-updates'
/** `SECTION_ORDERS.BEHAVIOR_PROGRESS_UPDATES` of the pinned runtime. */
export const UPSTREAM_ORDER = 100
/** The runtime's guidance as pinned (`@deepseek-ai/dsh-progress-updates`), for tests and the smoke check. */
export const UPSTREAM_TEXT = "Send the user a 1–2 sentence update before starting and at natural checkpoints so they can follow along. Say what you just found or finished, and what you're doing next."
/** This plugin's section. */
export const SECTION = 'os-optics:progress-continuation'
/** Right after the runtime's guidance and before the plan policy (500). */
export const ORDER = UPSTREAM_ORDER + 1
/**
 * OS Optics addition: in this runtime a model reply without a tool call ends the turn (dsh-agent-loop), so an
 * update sent on its own would stop an Autonomous design halfway.
 */
export const CONTINUE_TEXT = 'Put each update in the same reply as the tool call that starts your next step: a reply without a tool call ends your turn.'
/** The text of this plugin's section. */
export const TEXT = CONTINUE_TEXT
/** Presets whose agents talk to the user: the lead (Autonomous) and `standard` (User-Directed). */
export const PRESETS: ReadonlySet<string> = new Set(['os-optics-lead', 'standard'])

interface AgentLike { readonly ctx: unknown }
/** The part of the runtime's `AssembleContext` used here (`agent` is set for every agent step). */
export interface AssembleContextLike { readonly agent?: AgentLike }
export interface PresetsLike { composedPreset(ctx: unknown): string | undefined }

/**
 * The section text for one prompt assembly: the continuation sentence for an agent composed from PRESETS, else `''`.
 * Never throws: a failure here would break prompt assembly for every agent.
 */
export function progressText(context: AssembleContextLike | undefined, presets: PresetsLike | undefined): string {
  try {
    const agent = context?.agent
    if (agent === undefined || presets === undefined) return ''
    const preset = presets.composedPreset(agent.ctx)
    return preset !== undefined && PRESETS.has(preset) ? TEXT : ''
  } catch {
    return ''
  }
}

export interface ProgressHostContext {
  inject(names: string[], callback: (ctx: {
    systemPrompt: { section(section: { name: string; order: number; text: (context: AssembleContextLike) => string }): () => void }
    agentPresets: PresetsLike
    on(event: 'system-prompt/assemble', listener: (assembly: PromptPresentation, context: AssembleContextLike,
       next: () => Promise<PromptPresentation>) => Promise<PromptPresentation>): unknown
  }) => void): unknown
}

/** Register the section once the system prompt and the preset registry are available. */
export function installProgressUpdates(ctx: ProgressHostContext): void {
  ctx.inject(['systemPrompt', 'agentPresets'], (child) => {
    // Only the assembled prompt tells us which scoped registrations actually reached this agent.
    child.on('system-prompt/assemble', async (_assembly, _context, next) => {
      const prompt = await next()
      if (prompt.sections.some(row => row.name === UPSTREAM_SECTION && !row.retire && row.text.trim())) return prompt
      return { ...prompt, sections: prompt.sections.filter(row => row.name !== SECTION) }
    })
    // The registration belongs to this injected fiber and is withdrawn with it.
    child.systemPrompt.section({
      name: SECTION,
      order: ORDER,
      text: context => progressText(context, child.agentPresets),
    })
  })
}
