// The OS Optics design-team presets (os-optics-agent issue 12), derived from the
// pinned `standard` preset, which is left untouched (so Web preset-editor edits
// to it keep working).
//
// The roles, their briefs and the team record live in the OS Optics Kit
// (`os-optics-kit team`), which works on any host. What this layer adds is what
// only the runtime can give a role:
//
// - os-optics-lead: the resident lead. The standard preset's tools, and its
//   `subagent` tool may name a team role as `agent_preset`.
// - os-optics-staff: temporary staff for one judgement. Only the children listed
//   in STAFF_CHILDREN, with file writing, editing and patching off: no
//   delegation, planning, goal, scheduling, office or plugin tools, no question
//   to the user. The shell stays, because staff run read-only kit commands, and
//   Host-level tools (the team task board, working_directory) are not preset
//   children: a preset is not a security sandbox.
// - os-optics-commander: a tactical commander. Full tools; may start staff, and
//   (by omitting `agent_preset`) helpers like itself.
// - os-optics-secretary: an intelligent secretary. Full tools, so it can keep the
//   team record; may start staff, commanders and a successor secretary.
//
// Omitting `agent_preset` always starts a helper with the caller's own preset, so
// only staff are truly limited; the allowlists name the roles a caller may pick.
//
// Nobody to ask (os-optics-agent, "remove human-input dependencies from Autonomous
// mode"): a commander or secretary is always started by another agent, and the
// runtime refuses a question to the user from a subagent, so their presets drop
// the `tool-ask-user` child, and their plan-mode rules return the plan to the
// agent that started them instead of asking the user to switch modes. The lead
// keeps `ask_user_question` for User-Directed mode; while the design mode is
// Autonomous the plugin's runtime guard denies it to every agent.
//
// Role rights, not resource limits: what a role may start (`allowedAgentPresets`)
// and that staff cannot delegate at all live here. Delegation depth and the cap on
// active helpers are the Host's single `subagent` settings (Settings -> Subagent):
// no delegation tool sets its own `maxDepth`. OS Optics ships its depth default in
// the workbench plugin's bundle patch (generated from TUNING in
// packages/dsh-plugin-os-optics/src/policy.ts), below the profile, so the user's
// Settings value applies to the team like every other preset.

import { PRESET_PLUGIN, TOOL_SUBAGENT, child, clone, eachChild, removeChildren } from './presets.mjs'

export const STANDARD_ROW = 'preset-standard'
export const TEAM_ROLES = ['os-optics-staff', 'os-optics-commander', 'os-optics-secretary']
export const TEAM_PRESETS = ['os-optics-lead', ...TEAM_ROLES]

/** The pinned plan-mode fallback that would wait for the user, and what a helper does instead. */
export const PLAN_FALLBACK = 'If the review channel is unavailable or aborted, stay in plan mode and ask the user to switch modes manually; do not proceed with implementation.'
export const HELPER_PLAN_FALLBACK = 'You were started by another agent, so no one reviews your plan here: if exit_plan_mode is unavailable or refused, do not ask anyone to switch modes or wait for approval; return the complete plan as your final answer, without implementing it, and the agent that started you decides.'
export const ASK_USER_CHILD = 'tool-ask-user'
/**
 * The runtime's progress-update guidance (`@deepseek-ai/dsh-progress-updates`, in `standard` since 0.4.0). It asks
 * for updates to the user; a helper's reply without a tool call ends its turn and returns as its final answer to the
 * agent that started it, so commanders and secretaries drop it (staff never keep it: STAFF_CHILDREN).
 */
export const PROGRESS_CHILD = 'progress-updates'

const ROLES = {
  'os-optics-lead': {
    order: 20,
    name: 'OS Optics lead',
    description: 'For optical design: the standard tools, plus helpers started as OS Optics staff, commanders or secretaries (os-optics-kit team). The Autonomous design mode starts new sessions here.',
    persona: 'You are the lead of an OS Optics optical design team, powered by the {{model}} model. You keep the strategy and the user\'s goal and decide per task how much organisation it needs: work alone on a simple task; for a long or hard one, start staff, commanders and secretaries to do the rest. Decide again whenever the work turns out longer or harder than it looked; independent optical and mission reviews come from fresh staff, never from yourself.',
    delegates: TEAM_ROLES,
  },
  'os-optics-staff': {
    order: 21,
    name: 'OS Optics staff',
    description: 'A temporary design-team member for one judgement: reads, runs read-only commands, reports. Cannot edit files or delegate. Started by an OS Optics lead.',
    persona: 'You are temporary staff on an OS Optics optical design team, powered by the {{model}} model. Your brief says your role and question; you judge and report, and you do not change the design or its files.',
    readOnly: true,
  },
  'os-optics-commander': {
    order: 22,
    name: 'OS Optics commander',
    description: 'A design-team commander for one authorized route: runs experiments, may start staff, reports facts and views. Started by an OS Optics lead.',
    persona: 'You are a tactical commander on an OS Optics optical design team, powered by the {{model}} model. Your brief says your mandate; within it you decide how to work and report what you found.',
    delegates: ['os-optics-staff', 'os-optics-commander'],
  },
  'os-optics-secretary': {
    order: 23,
    name: 'OS Optics secretary',
    description: 'A design-team secretary: keeps the team record and instances within the lead\'s authorization; organizes, never sets strategy. Started by an OS Optics lead.',
    persona: 'You are the secretary of an OS Optics optical design team, powered by the {{model}} model. Your brief says what to organize; you keep records and instances, and leave strategy to the lead.',
    delegates: TEAM_ROLES,
  },
}

// Where a team role's project instructions start. A bound conversation works in its design's working folder
// (<workspace>/designs/<folder>/main, the runtime's effective folder), which has no .git of its own; the workspace's
// design store (.os-optics, made when the first design is registered) marks the workspace as the project root, so
// the workspace's AGENTS.md still applies there. `.git` stays first: a checkout keeps its own root.
export const PROJECT_ROOT_MARKERS = ['.git', '.os-optics']

// The standard preset's top-level children that staff keep (an allowlist, so a new
// child in a future runtime never reaches staff unreviewed). Every one must exist.
export const STAFF_CHILDREN = [
  'persona', 'agent-instructions', 'time-context', 'tool-bash', 'tool-pwsh', 'tool-fs', 'tool-fs-search',
  'skill-filesystem', 'tool-skill', 'compaction', 'tool-todo', 'tool-web', 'present',
]

function spawnTool(plugins) {
  let found
  eachChild(plugins, (entry) => {
    if (entry.name === TOOL_SUBAGENT && entry.config?.provider === 'spawn') found = entry
  })
  if (found === undefined) throw new Error('the pinned standard preset has no spawn subagent tool; regenerate the design')
  return found
}

/** A helper role: no question tool, no progress updates to the user, and plan mode returns the plan instead of waiting for the user. */
function helperCannotAsk(plugins) {
  if (removeChildren(plugins, (entry) => entry.id === ASK_USER_CHILD) !== 1) {
    throw new Error(`the pinned standard preset has no single ${ASK_USER_CHILD}; regenerate the design`)
  }
  if (removeChildren(plugins, (entry) => entry.id === PROGRESS_CHILD) !== 1) {
    throw new Error(`the pinned standard preset has no single ${PROGRESS_CHILD}; regenerate the design`)
  }
  const plan = child(plugins, 'plan-mode')
  const section = plan.config?.section
  if (typeof section !== 'string' || !section.includes(PLAN_FALLBACK)) {
    throw new Error('the pinned plan-mode rules changed their review fallback; regenerate the design')
  }
  plan.config = { ...plan.config, section: section.replace(PLAN_FALLBACK, HELPER_PLAN_FALLBACK) }
}

/**
 * From the pinned rows, the team presets to insert, derived from `standard`.
 * Throws when the pinned standard preset no longer has the children this design relies on.
 */
export function teamPresets(pinned) {
  const base = pinned.find(({ row }) => row.id === STANDARD_ROW)?.row
  if (base === undefined) throw new Error(`the pinned runtime has no ${STANDARD_ROW}; regenerate the design`)
  const rows = []
  for (const id of TEAM_PRESETS) {
    const role = ROLES[id]
    let plugins = clone(base.config.plugins)
    child(plugins, 'persona').config = { ...child(plugins, 'persona').config, prefix: role.persona }
    const instructions = child(plugins, 'agent-instructions')
    instructions.config = { ...instructions.config, projectRootMarkers: [...PROJECT_ROOT_MARKERS] }
    if (role.readOnly) {
      for (const kept of STAFF_CHILDREN) child(plugins, kept)
      plugins = plugins.filter((entry) => STAFF_CHILDREN.includes(entry.id))
      const fs = child(plugins, 'tool-fs')
      fs.config = { ...fs.config, write: false, edit: false, applyPatch: false }
    } else {
      if (id !== 'os-optics-lead') helperCannotAsk(plugins)
      const tool = spawnTool(plugins)
      tool.config = { ...tool.config, allowedAgentPresets: [...role.delegates] }
    }
    rows.push({
      id: `preset-${id}`,
      name: PRESET_PLUGIN,
      config: { id, order: role.order, name: role.name, description: role.description, plugins },
    })
  }
  return rows
}
