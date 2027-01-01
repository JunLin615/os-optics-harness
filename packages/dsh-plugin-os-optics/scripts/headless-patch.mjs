// Assemble the one-shot profile from the same role definitions as the workbench.
// Keep DSH's input parser, sandbox, providers, web/lan policy and session services.
// Only rows with role-specific permissions move from the global tool set to presets.
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { parse, stringify } from 'yaml'
import { TUNING } from '../src/policy.ts'

const require = createRequire(import.meta.url)
const web = dirname(require.resolve('@deepseek-ai/dsh-web-app/package.json'))
const scoped = new Set(['persona', 'progress-updates', 'agent-instructions', 'tool-fs', 'tool-jobs',
  'command-goal', 'tool-goal', 'planning', 'tool-subagent-control', 'tool-subagent', 'tool-subagent-fork'])
const globals = ['agent-instructions', 'tool-fs', 'tool-jobs', 'command-goal', 'tool-goal', 'plan-mode',
  'tool-subagent-control', 'tool-subagent', 'tool-subagent-fork']

function inserted(path) {
  // The platform expressions belong to shell, skill and plugin rows. All of those
  // remain in dsh-base. Never turn an expression into a literal in a copied row.
  const rows = parse(readFileSync(path, 'utf8'), {
    customTags: [{ tag: 'tag:yaml.org,2002:js', resolve: value => ({ expression: value }) }],
  })
  return rows.flatMap(row => row.insert ?? [])
}

export function headlessPatch(composition) {
  const presets = [
    ...inserted(join(web, 'presets/standard.patch.yml')),
    ...inserted(join(composition, 'os-optics-team-gui.patch.yml')).filter(row => row.id.startsWith('preset-os-optics-')),
  ]
  const required = ['standard', 'os-optics-lead', 'os-optics-staff', 'os-optics-commander', 'os-optics-secretary']
  if (presets.length !== required.length || required.some(id => !presets.some(row => row.config.id === id))) {
    throw new Error('OS Optics headless role roster changed')
  }
  for (const { config } of presets) {
    config.plugins = config.plugins.filter(entry => scoped.has(entry.id))
    // Staff keep persona, instructions and read-only files; commanders and secretaries have no progress updates.
    const expected = config.id === 'os-optics-staff' ? 3
      : config.id === 'os-optics-commander' || config.id === 'os-optics-secretary' ? scoped.size - 1 : scoped.size
    if (JSON.stringify(config.plugins).includes('"expression":') || config.plugins.length !== expected) {
      throw new Error('review the headless tool set for ' + config.id)
    }
  }
  return stringify([
    { id: 'headless-runner', disabled: true },
    { id: 'session-title-llm', disabled: true },
    ...globals.map(id => ({ id, disabled: true })),
    // Subagent settings come from os-optics-defaults.patch.yml below the profile.
    { id: 'agent-loop', config: { maxParallelToolCalls: TUNING.maxParallelToolCalls } },
    { insert: [
      { id: 'subagent-model-selection-settings', name: '@deepseek-ai/dsh-tool-subagent/model-selection-settings' },
      ...presets,
      { id: 'os-optics-headless', name: './os-optics-headless.mjs' },
    ] },
  ], { lineWidth: 0 })
}
