/**
 * What one managed run may do, as independent capabilities. An arm is only a preset over them, and the FAREMA policy of
 * the same launch narrows them. Nothing outside this file asks which arm is running.
 */
import { DEFAULT_POLICY, FAREMA_ENV, readTrial, type Policy, type Trial } from '../farema.ts'
import { RunControlError, type Arm, type Assignment, type DesignPost, type ReviewKind, type RunManifest } from './contract.ts'

export interface Capabilities {
  /** The post with final authority over membership, tasks and closing. The top-level conversation holds it. */
  readonly owner: DesignPost
  /** The design posts at the start. */
  readonly posts: readonly DesignPost[]
  /** Model calls in flight for the whole team, reviewers included. */
  readonly maxCalls: number
  /** The owner may give tasks to other posts, repeatedly. */
  readonly delegate: boolean
  /** Design posts can read the team's public history. */
  readonly sharedHistory: boolean
  /** The owner may put a fresh instance on a post, which takes over its unfinished tasks. */
  readonly replace: boolean
  /** The owner may add or dissolve posts. */
  readonly reorganize: boolean
  /** The owner may move an unfinished task to another post, which succeeds the first one on it. */
  readonly moveTasks: boolean
  /** The owner may edit designs and scripts and run numerical work itself. */
  readonly ownerExecutes: boolean
  /** A post `secretary` keeps the team's record. It executes nothing. */
  readonly secretary: boolean
  /** Independent read-only reviews the owner may ask for. None is ever started by the host. */
  readonly reviews: readonly ReviewKind[]
}

export const SPECIALISTS: readonly DesignPost[] = Object.freeze(['lens-designer', 'imaging-optimizer', 'assembly-verifier'])
/** Names that can never be a design post. */
export const RESERVED_POSTS: ReadonlySet<string> = new Set(['host', 'designer', 'mission', 'optical', 'lead'])
export const SECRETARY = 'secretary'
const TEAM_CALLS = 4

/** The presets. */
export const PRESETS: Readonly<Record<Arm, Capabilities>> = Object.freeze({
  B0: Object.freeze({ owner: 'designer', posts: Object.freeze(['designer']), maxCalls: 1, delegate: false, sharedHistory: false,
                      replace: false, reorganize: false, moveTasks: false, ownerExecutes: true, secretary: false, reviews: Object.freeze([]) }),
  B1: Object.freeze({ owner: 'lead', posts: Object.freeze(['lead', ...SPECIALISTS]), maxCalls: TEAM_CALLS, delegate: true,
                      sharedHistory: true, replace: true, reorganize: false, moveTasks: false, ownerExecutes: true, secretary: false, reviews: Object.freeze([]) }),
  Full: Object.freeze({ owner: 'lead', posts: Object.freeze(['lead', ...SPECIALISTS]), maxCalls: TEAM_CALLS, delegate: true,
                        sharedHistory: true, replace: true, reorganize: true, moveTasks: true, ownerExecutes: true, secretary: false,
                        reviews: Object.freeze(['optical', 'mission'] as const) }),
})

/** The rights of an assignment. A fixed and a flexible team with the same other choices differ in `reorganize` and `moveTasks` alone. */
function assigned({ roster, execution, reviews, secretary }: Assignment, max_calls: number): Capabilities {
  const team = roster !== 'single'
  const owner = team ? 'lead' : 'designer'
  return Object.freeze({
    owner, posts: Object.freeze([owner, ...(team ? ['executor'] : []), ...(secretary ? [SECRETARY] : [])]), maxCalls: Math.min(team ? TEAM_CALLS : 1, max_calls),
    delegate: team, sharedHistory: team, replace: team, reorganize: roster === 'flexible', moveTasks: roster === 'flexible',
    ownerExecutes: execution === 'owner', secretary, reviews,
  })
}

/** The arm's preset, narrowed by the manifest's call limit and the FAREMA policy. */
export function capabilitiesOf(manifest: Pick<RunManifest, 'arm' | 'max_calls' | 'assignment'>, policy: Policy): Capabilities {
  if (manifest.assignment !== undefined) return assigned(manifest.assignment, manifest.max_calls)
  const preset = PRESETS[manifest.arm]
  const farema = policy.team_arch === 'farema'
  return Object.freeze({
    ...preset,
    maxCalls: Math.min(preset.maxCalls, manifest.max_calls),
    // An ordinary team keeps its own handoffs. FAREMA's switch for persistent tasks applies to a FAREMA team only.
    // Without it one instance does each task from start to end, so nobody succeeds it on the same post or another one.
    replace: preset.replace && (!farema || policy.task_persistence),
    moveTasks: preset.moveTasks && (!farema || policy.task_persistence),
    reviews: Object.freeze(preset.reviews.filter(kind => kind === 'optical' ? policy.optical_review : policy.mission_review !== 'off')),
  })
}

const ARCHITECTURE: Readonly<Record<Arm, Policy['team_arch']>> = { B0: 'off', B1: 'conventional_ma', Full: 'farema' }

/**
 * The FAREMA trial a managed run uses. Without `OS_OPTICS_FAREMA` it follows from the arm; with it, the value must agree
 * with the arm and ask for nothing this runtime cannot enforce.
 */
export function trialFor(manifest: Pick<RunManifest, 'arm' | 'assignment'>, env: NodeJS.ProcessEnv): Trial {
  const { assignment } = manifest
  // A fixed and a flexible team get the same policy, so that nothing but the roster differs.
  const wanted = assignment === undefined ? ARCHITECTURE[manifest.arm] : assignment.roster === 'single' ? 'off' : 'farema'
  const support: Partial<Policy> = assignment === undefined || wanted === 'off' ? {} : { secretary_handoff: assignment.secretary, task_persistence: true,
    optical_review: assignment.reviews.includes('optical'), mission_review: assignment.reviews.includes('mission') ? 'staged' : 'off' }
  if (env[FAREMA_ENV] === undefined) {
    // All arms start from the same tools and methods, so inherited private methods are off unless the host asks for them.
    const derived: Partial<Policy> = wanted === 'farema' ? { team_arch: wanted, host_guard: false, method_inheritance: false, ...support }
      : { team_arch: wanted }
    return readTrial({ [FAREMA_ENV]: JSON.stringify({ ...DEFAULT_POLICY, ...derived }) })!
  }
  const trial = readTrial(env)!
  const policy = trial.effective
  const refuse = (why: string): never => { throw new RunControlError('RUN_POLICY_CONFLICT', `${FAREMA_ENV} ${why}`) }
  if (policy.team_arch !== wanted) refuse(`has team_arch ${policy.team_arch}, but this run needs ${wanted}`)
  if (!policy.unattended) refuse('allows questions to the user, but a managed run has nobody to answer them')
  for (const key of Object.keys(support) as (keyof Policy)[]) if (policy[key] !== support[key]) refuse(`has ${key} ${policy[key]}, but the assignment of this run needs ${support[key]}`)
  if (wanted === 'farema') {
    if (policy.host_guard) refuse('has host_guard on, but a managed run never sends automatic notices or starts reviewers')
    if (!policy.role_isolation) refuse('has role_isolation off, but a managed run always isolates its reviewers')
    if (assignment === undefined && !policy.secretary_handoff) refuse('has secretary_handoff off, which a managed run cannot separate from its handoffs')
    if (policy.mission_review === 'full_history') refuse('asks for a full-history mission review, which a managed run does not support')
  }
  return trial
}
