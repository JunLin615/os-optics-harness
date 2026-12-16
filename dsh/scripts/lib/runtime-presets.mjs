// The runtime's Chat and Creator presets in OS Optics (product identity, contract C5).
//
// The pinned web app ships two presets whose persona speaks for the runtime vendor
// rather than for the model the user chose:
//
// - `chat` (row preset-chat): the whole system prompt is the claim "该助手为DeepSeek，
//   由深度求索公司创造" ("this assistant is DeepSeek, created by DeepSeek"), whatever model
//   the user picked;
// - `cordis` (row preset-cordis, Creator mode): "You help the user customize DeepSeek
//   Harness itself".
//
// OS Optics keeps both presets and every capability they compose. A child row cannot
// be patched by id, so the GUI layer restates each preset whole, derived from the
// pinned row with one change: the text of its `persona` child. Every other child, the
// preset id, its order and the persona's other fields (Chat's complete prompt without
// runtime context, Creator's suffix) stay the pinned ones.
//
// The restated rows declare no `name` or `description`. The client shows a preset that
// publishes no name as one of the runtime's own (dsh-agent-preset-registry
// display.ts isBuiltInPreset): its name, description and guide come from the client's
// dictionaries in every language. A declared name would be one string in every language
// (the preset schema's `name` is z.string(), dsh-agent-preset/src/index.ts), would move
// the preset to the Custom group and drop its guide. The visible copy of these two
// presets is the client's (the desktop app's patch series restates it, see
// desktop/README.md).
//
// Trade-off: an overlay row wins over the profile layer, so edits to these two presets
// saved in the profile's cordis.patch.yml no longer apply (as for every preset the
// LAN-only layer restates), and neither does a Creator-mode bundle that overrides
// them by row id. The Creator persona says so, so the agent makes a new preset
// instead. New presets of one's own, made in Creator mode or by hand, are unaffected.

import { child, clone } from './presets.mjs'

/** The pinned preset ids this layer restates (Chat and Creator mode). */
export const RESTATED_PRESETS = ['chat', 'cordis']

/**
 * OS Optics persona text per pinned preset id. Model-neutral: no model or vendor claim. Creator's also tells the agent
 * that the restated presets cannot be overridden (see the trade-off above), so it makes a new preset instead of
 * installing an override that would silently not apply.
 */
export const RUNTIME_PERSONAS = {
  chat: 'You are the chat assistant in OS Optics, an app for designing, simulating and reviewing optical systems. Answer in the language the user writes in.',
  cordis: 'You are a coding agent powered by the {{model}} model. You help the user customize OS Optics, an optical design app built on DeepSeek Harness, with plugins and presets.'
    + ` OS Optics sets the ${RESTATED_PRESETS.map((id) => `\`${id}\``).join(' and ')} presets (Chat and Creator mode) itself, so a preset or bundle that overrides them by id does not take effect:`
    + ' to change how one of them works, make a new preset with its own id.',
}

/**
 * The pinned Chat and Creator rows with the OS Optics persona text.
 * @param {{ row: object }[]} pinned - pinnedPresets() output.
 * @returns {object[]} restated rows (id, name, config), in pinned order.
 */
export function runtimePresets(pinned) {
  const rows = []
  for (const { row } of pinned) {
    const persona = RUNTIME_PERSONAS[row.config?.id]
    if (persona === undefined) continue
    const config = clone(row.config)
    const entry = child(config.plugins, 'persona')
    if (entry.name !== '@deepseek-ai/dsh-persona' || typeof entry.config?.prefix !== 'string') {
      throw new Error(`the pinned ${row.id} persona is no longer a dsh-persona prefix; review the design`)
    }
    entry.config = { ...entry.config, prefix: persona }
    rows.push({ id: row.id, name: row.name, config })
  }
  const missing = RESTATED_PRESETS.filter((id) => !rows.some((row) => row.config.id === id))
  if (missing.length > 0) throw new Error(`the pinned web app no longer ships the preset(s) ${missing.join(', ')}; review the design`)
  return rows
}
