/**
 * Progress updates: ask the agent the user talks to for short updates, written by the model, while it works.
 *
 * Backport of the `progress-updates` plugin of DeepSeek Harness (`@deepseek-ai/dsh-progress-updates`,
 * deepseek-ai/deepseek-harness `packages/context/progress-updates`, commit 4ed4fe5b48, merged in e5327f90c57f;
 * not in the pinned 0.3.0-rc.2, nor in rc.3). MIT License, Copyright (c) 2026 DeepSeek; the license text ships in
 * NOTICE.md beside package.json (the build strips comments from lib/index.js).
 *
 * Upstream mounts it as a child of the `standard` agent preset, at system-prompt order BEHAVIOR_PROGRESS_UPDATES
 * (100, right after the persona prefix). The pinned runtime has no such order name, and OS Optics does not restate
 * `standard`, so here one global section with the same name and order speaks only to agents composed from PRESETS:
 * the lead (Autonomous) and `standard` (User-Directed), plus helpers that inherit one of them. Team roles (staff,
 * commanders, secretaries) and the other presets get empty text, which the runtime neither renders nor admits.
 * A runtime that ships the upstream row registers the same section name in the preset's scope, which wins by name,
 * so the guidance is never sent twice. `npm run test:smoke` (group f) fails once the pinned runtime ships it: then
 * delete this backport and decide where the continuation sentence goes (see README "Progress updates").
 */

/** The upstream section name. */
export const SECTION = 'behavior:progress-updates'
/** Upstream `SECTION_ORDERS.BEHAVIOR_PROGRESS_UPDATES`; a literal because the pinned runtime has no such name. */
export const ORDER = 100
/** The upstream guidance, verbatim. */
export const UPSTREAM_TEXT = "Send the user a 1–2 sentence update before starting and at natural checkpoints so they can follow along. Say what you just found or finished, and what you're doing next."
/**
 * OS Optics addition: in this runtime a model reply without a tool call ends the turn (dsh-agent-loop), so an
 * update sent on its own would stop an Autonomous design halfway.
 */
export const CONTINUE_TEXT = 'Put each update in the same reply as the tool call that starts your next step: a reply without a tool call ends your turn.'
export const TEXT = `${UPSTREAM_TEXT} ${CONTINUE_TEXT}`
/** Presets whose agents talk to the user: the lead (Autonomous) and `standard` (User-Directed). */
export const PRESETS: ReadonlySet<string> = new Set(['os-optics-lead', 'standard'])

interface AgentLike { readonly ctx: unknown }
/** The part of the runtime's `AssembleContext` used here (`agent` is set for every agent step). */
export interface AssembleContextLike { readonly agent?: AgentLike }
export interface PresetsLike { composedPreset(ctx: unknown): string | undefined }

/**
 * The section text for one prompt assembly: the guidance for an agent composed from PRESETS, else `''`.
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
  }) => void): unknown
}

/** Register the section once the system prompt and the preset registry are available. */
export function installProgressUpdates(ctx: ProgressHostContext): void {
  ctx.inject(['systemPrompt', 'agentPresets'], (child) => {
    // The registration belongs to this injected fiber and is withdrawn with it.
    child.systemPrompt.section({
      name: SECTION,
      order: ORDER,
      text: context => progressText(context, child.agentPresets),
    })
  })
}
