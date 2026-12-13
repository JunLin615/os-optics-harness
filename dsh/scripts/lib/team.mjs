// The OS Optics design-team presets (os-optics-agent issue 12), derived from the
// pinned `standard` preset.
//
// The roles, their briefs and the team record live in the OS Optics Kit
// (`os-optics-kit team`), which works on any host. What this layer adds is what
// only the runtime can give a role:
//
// - os-optics-staff: pure cognitive staff. No write, edit or patch tools, no
//   delegation, no scheduling or plugin tools, no question to the user. It reads,
//   runs commands and reports. The shell stays, because staff run read-only kit
//   commands; presets are not a security sandbox (see the runtime's preset notes).
// - os-optics-commander: a composite tactical commander. Full tools; it may start
//   staff or plain `standard` workers for its experiments.
// - os-optics-secretary: an intelligent secretary. Full tools, so it can keep the
//   team record; it may start staff, commanders and a successor secretary.
// - standard (restated): the resident lead's preset gains the choice of these roles
//   through the `subagent` tool's `agent_preset` field. Omitting the field keeps the
//   runtime's default (the parent's own preset).
//
// Every role keeps the standard preset's other children, so the team inherits the
// runtime's compaction, planning, skills and instructions unchanged.

import { PRESET_PLUGIN, TOOL_SUBAGENT, child, clone, eachChild, removeChildren } from './presets.mjs'

export const STANDARD_ROW = 'preset-standard'
export const TEAM_ROLES = ['os-optics-staff', 'os-optics-commander', 'os-optics-secretary']

const ROLES = {
  'os-optics-staff': {
    order: 21,
    name: 'OS Optics staff',
    description: 'A temporary design-team member for one judgement: reads, runs read-only commands, reports. Cannot edit files or delegate. Started by an OS Optics lead.',
    persona: 'You are temporary staff on an OS Optics optical design team, powered by the {{model}} model. Your brief says your role and question; you judge and report, and you do not change the design or its files.',
    readOnly: true,
    delegates: null,
  },
  'os-optics-commander': {
    order: 22,
    name: 'OS Optics commander',
    description: 'A design-team commander for one authorized route: runs experiments, may start staff or workers, reports facts and views. Started by an OS Optics lead.',
    persona: 'You are a tactical commander on an OS Optics optical design team, powered by the {{model}} model. Your brief says your mandate; within it you decide how to work and report what you found.',
    readOnly: false,
    delegates: ['standard', 'os-optics-staff'],
  },
  'os-optics-secretary': {
    order: 23,
    name: 'OS Optics secretary',
    description: 'A design-team secretary: keeps the team record and instances within the lead\'s authorization; organizes, never sets strategy. Started by an OS Optics lead.',
    persona: 'You are the secretary of an OS Optics optical design team, powered by the {{model}} model. Your brief says what to organize; you keep records and instances, and leave strategy to the lead.',
    readOnly: false,
    delegates: ['os-optics-staff', 'os-optics-commander', 'os-optics-secretary'],
  },
}

// Children a pure cognitive staff member never needs.
const STAFF_DROPPED = new Set([
  'delegation', 'tool-schedule', 'tool-ask-user', 'tool-office', 'tool-plugin-manager', 'tool-plugin-market',
])

function spawnTool(plugins) {
  let found
  eachChild(plugins, (entry) => {
    if (entry.name === TOOL_SUBAGENT && entry.config?.provider === 'spawn') found = entry
  })
  if (found === undefined) throw new Error('the pinned standard preset has no spawn subagent tool; regenerate the design')
  return found
}

function allowPresets(plugins, ids) {
  const tool = spawnTool(plugins)
  tool.config = { ...tool.config, allowedAgentPresets: [...ids] }
}

/**
 * From the pinned rows, the team layer: the restated `standard` row and the inserted role rows.
 * Throws when the pinned standard preset no longer has the children this design relies on.
 */
export function teamLayer(pinned) {
  const base = pinned.find(({ row }) => row.id === STANDARD_ROW)?.row
  if (base === undefined) throw new Error(`the pinned runtime has no ${STANDARD_ROW}; regenerate the design`)

  const standard = clone(base)
  allowPresets(standard.config.plugins, [standard.config.id, ...TEAM_ROLES])

  const roles = []
  for (const id of TEAM_ROLES) {
    const role = ROLES[id]
    const plugins = clone(base.config.plugins)
    child(plugins, 'persona').config = { ...child(plugins, 'persona').config, prefix: role.persona }
    if (role.readOnly) {
      const fs = child(plugins, 'tool-fs')
      fs.config = { ...fs.config, write: false, edit: false, applyPatch: false }
      for (const dropped of STAFF_DROPPED) child(plugins, dropped)
      removeChildren(plugins, (entry) => STAFF_DROPPED.has(entry.id))
    } else {
      allowPresets(plugins, role.delegates)
    }
    roles.push({
      id: `preset-${id}`,
      name: PRESET_PLUGIN,
      config: { id, order: role.order, name: role.name, description: role.description, plugins },
    })
  }
  return { standard, roles }
}
