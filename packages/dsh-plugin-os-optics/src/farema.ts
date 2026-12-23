/**
 * Per-process FAREMA assignments. Keep the wire format and canonical effective digest in sync with
 * os_optics_kit.farema. A project cannot select an experiment through files in the workspace.
 */
import { createHash } from 'node:crypto'
import type { ReviewKind } from './delivery-review.ts'
import type { ProgressHostContext } from './progress-updates.ts'
import type { IdentityContext } from './identity-env.ts'

export const FAREMA_ENV = 'OS_OPTICS_FAREMA'
export const SHELL_TRIAL = 'DSH_OSO_FAREMA'

export interface Policy {
  readonly unattended: boolean
  readonly team_arch: 'off' | 'conventional_ma' | 'farema'
  readonly role_isolation: boolean
  readonly secretary_handoff: boolean
  readonly task_persistence: boolean
  readonly optical_review: boolean
  readonly mission_review: 'off' | 'full_history' | 'staged'
  readonly host_guard: boolean
  readonly method_inheritance: boolean
}

export const DEFAULT_POLICY: Policy = Object.freeze({
  unattended: true, team_arch: 'farema', role_isolation: true, secretary_handoff: true, task_persistence: true,
  optical_review: true, mission_review: 'staged', host_guard: true, method_inheritance: true,
})

export interface Trial {
  readonly requested: Policy
  readonly effective: Policy
  readonly sha256: string
}

function invalid(why: string): never {
  throw new Error(FAREMA_ENV + ': ' + why)
}

export function readTrial(env: NodeJS.ProcessEnv): Trial | undefined {
  const raw = env[FAREMA_ENV]
  if (raw === undefined) return undefined
  let parsed: unknown
  try { parsed = JSON.parse(raw.replace(/^\uFEFF/, '')) } catch { return invalid('expected JSON') }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return invalid('expected a JSON object')
  for (const [key, value] of Object.entries(parsed)) {
    if (!Object.hasOwn(DEFAULT_POLICY, key)) return invalid('unknown key ' + key)
    const valid = key === 'team_arch' ? ['farema', 'conventional_ma', 'off'].includes(value)
      : key === 'mission_review' ? ['staged', 'full_history', 'off'].includes(value)
      : typeof value === 'boolean'
    if (!valid) return invalid('invalid value for ' + key)
  }
  // JSON.parse keeps the last occurrence. Count structural colons outside string literals in this
  // already validated flat object so that duplicate keys, including escaped ones, fail like the Kit.
  if (raw.replace(/"(?:[^"\\]|\\.)*"/g, '').split(':').length - 1 !== Object.keys(parsed).length) {
    return invalid('duplicate key')
  }
  const requested = Object.freeze({ ...DEFAULT_POLICY, ...parsed })
  const effective: Policy = requested.team_arch === 'farema' ? requested : Object.freeze({
    team_arch: requested.team_arch, unattended: requested.unattended,
    role_isolation: false, secretary_handoff: false, task_persistence: false,
    optical_review: false, mission_review: 'off', host_guard: false, method_inheritance: false,
  })
  const canonical = JSON.stringify(effective, Object.keys(effective).sort())
  return Object.freeze({ requested, effective, sha256: createHash('sha256').update(canonical).digest('hex') })
}

export function reviewEnabled(p: Policy, kind: ReviewKind): boolean {
  return kind === 'optical' ? p.optical_review : p.mission_review !== 'off'
}

export function earlyHistory(p: Policy, kind: string): boolean {
  return (kind === 'mission' && p.mission_review === 'full_history') || (kind === 'optical' && !p.role_isolation)
}

/** Host experiments constrain the defaults in generated personas and skill pages, never user authority. */
export function trialText(trial: Trial): string {
  const p = trial.effective
  const lines = ['OS Optics FAREMA assignment ' + trial.sha256 + '. Apply these controls before team defaults.',
    'Respect user decisions, stops, permissions and evidence rules. Never change the assignment or compensate for a disabled component.',
    p.unattended ? 'In autonomous mode continue without asking the user.' : 'The lead may consult the user.']
  if (p.team_arch === 'off') {
    lines.push('Work alone. No helpers, workflows or team protocol. Parallel numerical tools remain available.')
  } else if (p.team_arch === 'conventional_ma') {
    lines.push('Use ordinary helpers, shared history, notes and technical checks. Skip FAREMA roles, records and staged reviews.')
  } else {
    if (!p.role_isolation) lines.push('Roles may share context. Respect the mission brief timing.')
    if (!p.secretary_handoff) lines.push('Do not delegate to a secretary or use written handoffs.')
    if (!p.task_persistence) lines.push('Only one instance per mandate. Do not resume a task with a successor.')
    if (!p.optical_review) lines.push('Skip optical staff reviews.')
    if (p.mission_review === 'off') lines.push('Skip mission reviews.')
    if (p.mission_review === 'full_history') lines.push('Mission staff see history from the start. Keep both judgements and the history reread.')
    if (!p.host_guard) lines.push('Automatic team notices and corrective starts are off.')
  }
  if (!p.method_inheritance) lines.push('Do not inherit private methods or skills.')
  lines.push('State the actual unreviewed scope. A disabled review is never a completed review.')
  return lines.join('\n')
}

/** Register only for an explicit trial. The same launch snapshot goes to host commands and shell tools. */
export function installTrial(ctx: ProgressHostContext & IdentityContext, trial: Trial): void {
  const text = trialText(trial)
  const prompts: ProgressHostContext = ctx
  prompts.inject(['systemPrompt', 'agentPresets'], child => {
    child.systemPrompt.section({ name: 'os-optics:farema', order: 101, text: () => text })
  })
  installTrialEnv(ctx, trial)
}

/** The launch snapshot for shell tools alone, without a prompt. */
export function installTrialEnv(ctx: IdentityContext, trial: Trial): void {
  const value = JSON.stringify(trial.requested)
  ctx.inject(['shellEnv'], child => {
    child.shellEnv.register({
      name: 'os-optics-farema', variables: { [SHELL_TRIAL]: { description: 'FAREMA trial settings from the OS Optics host.' } },
      resolve: () => ({ [SHELL_TRIAL]: value }),
    })
  })
}
