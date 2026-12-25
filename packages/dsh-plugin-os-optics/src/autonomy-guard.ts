/**
 * Runtime guard of the OS Optics policy (`policy.ts`), one prepended `tools/pre-execute` listener with two rules.
 *
 * 1. **No agent blocks on a human answer in Autonomous mode.** In Autonomous mode nobody is expected to answer while
 *    a design runs, yet the user may step in at any time. The Kit's guidance says so (`os-optics-kit mode`, every
 *    team brief); this rule makes it hold at runtime. While the mode in force is autonomous, the blocking question
 *    tool is denied to every agent: the lead, helpers started with `subagent`, workflow children and calls nested
 *    inside `run_code`. The model gets the denial as the tool's error result and carries on, so the turn never waits
 *    on a question nobody will answer. Messages the user sends still reach the agent as usual. In User-Directed mode
 *    this rule does nothing.
 *    The rule also covers the runtime's permission questions. Computer use (off by default) does not ask through the
 *    question tool: before it first reads or controls an application, and before it first sends system keyboard or
 *    mouse input, it calls `ctx.userQuestions.ask` itself with a question whose intent is `approval`
 *    (`@deepseek-ai/dsh-cua`, `application-access.ts` and `system-input.ts`). That question would wait in the lead's
 *    conversation until a person answers. So the guard also takes the runtime's `user-questions/request` waterfall,
 *    the seam every answerer of `ctx.userQuestions` composes on: while the mode in force is autonomous, an agent's
 *    approval question is refused at once, before any answerer (and so before any card) sees it. Nothing is granted
 *    and no decision is saved; the refusal reads as the OS Optics policy, not as the user's decision. Grants the user
 *    gave earlier (Always allow, or an approval in this session) are used by computer use without asking and stay as
 *    they are. Plan review (`plan-review` intent, only after the user typed `/plan`) and every question without an
 *    intent are left to the runtime. Helpers never reach this waterfall: the runtime refuses a delegated caller
 *    first. In User-Directed mode this rule does nothing either.
 * 2. **Staff stay out of the shared task board** (a role right, principles 1 and 15 of os-optics-agent#12). Temporary
 *    staff give a judgement from a fresh context; the Agent Teams board would hand them the lead's conclusions, so
 *    the `team_task_*` tools are denied to an agent composed as `os-optics-staff`, whatever the mode. The board stays
 *    with the lead, commanders and secretaries. Presets are not a security sandbox: this is a guard against
 *    accidental anchoring.
 *
 * The mode in force is the policy's (`currentMode`: `OS_OPTICS_DESIGN_MODE`, else the Kit settings file, else
 * autonomous), read at each question, so a change in the header or with `os-optics-kit mode` applies at once.
 */
import { readTrial, type Trial } from './farema.ts'
import { STAFF_PRESET, currentMode, type DesignMode } from './policy.ts'

/** Tools that suspend the turn until a human answers. */
export const BLOCKING_TOOLS: ReadonlySet<string> = new Set(['ask_user_question'])
export { ENV_MODE } from './policy.ts'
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

/** Shared task-board tools (DSH Agent Teams) that staff may not use. */
export const BOARD_TOOL = /^team_task_/
export const STAFF_DENIAL_INFO = { name: 'OsOpticsStaffIsolation', code: 'STAFF_BOARD_DENIED' } as const
/** The model-facing reason a staff member's board call is refused. */
export const STAFF_DENIAL_REASON = 'You are OS Optics staff: your judgement must come from your brief and the '
  + 'objective files, not from the team\'s shared task board, so the team_task tools are not available to you. Do not '
  + 'try another way to read the board. Report your judgement as your final answer; the agent that started you '
  + 'keeps the board.'

export type RoleDecision = { kind: 'allow' } | { kind: 'deny'; reason: string; info: typeof STAFF_DENIAL_INFO }

/** Whether `preset` may call `tool` (a role right, independent of the mode). */
export function decideRole(tool: string, preset: string | undefined): RoleDecision {
  if (preset === STAFF_PRESET && BOARD_TOOL.test(tool)) {
    return { kind: 'deny', reason: STAFF_DENIAL_REASON, info: STAFF_DENIAL_INFO }
  }
  return { kind: 'allow' }
}

export interface ModeSources {
  readonly trial?: Trial
  /** The design mode in force (the policy's `currentMode`). */
  mode(): Promise<DesignMode>
  /** The preset an agent is composed under, when the preset registry runs. */
  presetOf?(agent: unknown): string | undefined
}

/** The policy's own sources: the mode from `env` and the Kit settings file. */
export function policySources(env: NodeJS.ProcessEnv = process.env,
                              presetOf?: (agent: unknown) => string | undefined): ModeSources {
  return { trial: readTrial(env), mode: () => currentMode(env), ...(presetOf === undefined ? {} : { presetOf }) }
}

interface Execution { readonly name: string; readonly arguments?: unknown; readonly agent?: unknown }
type PreDecision = { kind: 'allow' } | { kind: 'deny'; reason: string; info?: { name: string; code: string } }
  | { kind: 'cancel' } | { kind: 'ask'; reason?: string }

/**
 * The part of a `user-questions/request` the guard reads (`@deepseek-ai/dsh-user-questions`, `AskUserQuestionRequestEvent`):
 * the questions with their presentation intent, and the agent that asks, when one does.
 */
export interface QuestionRequest {
  readonly questions: readonly { readonly id: string; readonly intent?: { readonly kind: string; readonly subject?: { readonly name?: unknown } } }[]
  readonly agent?: unknown
}

/** The intent with which the runtime asks a person for a permission (computer use: an application, system input). */
export const APPROVAL_INTENT = 'approval'

/**
 * The model-facing reason an approval question is refused. It reaches the agent as the error of the computer-use call
 * that needed the approval, and the conversation shows it there, so it says plainly that no person decided.
 * @param subject - what the approval was for, as the runtime names it (an application), when it names one.
 */
export function approvalDenialReason(subject?: string): string {
  const what = subject === undefined ? 'this computer-use approval' : `the computer-use approval for ${subject}`
  return `Design mode is Autonomous: nobody is waiting to answer, so ${what} was not shown to anyone and nothing was `
    + 'granted. This is the OS Optics policy, not the user\'s decision. Do not wait, retry or ask for this access in '
    + 'another form. Continue the design with the tools you may use without it, and name in your final answer the '
    + 'access only the user can grant (in User-Directed mode). Instructions the user sends at any time still apply.'
}

/**
 * Whether `request` is an agent's permission question that Autonomous mode refuses: at least one question carries the
 * approval intent and an agent asks. A request with no agent is not a turn waiting on a person, so it is left alone.
 */
export function isAgentApproval(request: QuestionRequest): boolean {
  return request.agent !== undefined && request.questions.some(question => question.intent?.kind === APPROVAL_INTENT)
}

/**
 * The refusal of an approval question, thrown from the answerer waterfall in place of an answer. It is shaped as the
 * runtime's own `UserQuestionError` (`name`, `message`, `code`), which `ctx.userQuestions.ask` restores with this
 * message and code. Computer use maps only `ASK_CANCELLED` (to "User denied access ...") and `DELEGATED_CALLER` to
 * texts of its own and passes every other error on unchanged, so the agent reads this message, and computer use
 * records no decision: a later question, in User-Directed mode, asks the user again.
 */
export function approvalRefusal(request: QuestionRequest): Error & { code: string } {
  const named = request.questions.find(question => question.intent?.kind === APPROVAL_INTENT)?.intent?.subject?.name
  const error = new Error(approvalDenialReason(typeof named === 'string' && named !== '' ? named : undefined)) as Error & { code: string }
  error.name = 'UserQuestionError'
  error.code = DENIAL_INFO.code
  return error
}

/** A `user-questions/request` waterfall listener: return the answer, delegate with `next()`, or throw to refuse. */
export type QuestionListener = (request: QuestionRequest, next: () => Promise<unknown>) => Promise<unknown>

/** The runtime events the guard takes. The tool gate comes last, so `Parameters<GuardContext['on']>` names it. */
export interface GuardContext {
  on(event: 'user-questions/request', listener: QuestionListener, options?: { prepend?: boolean }): unknown
  on(event: 'tools/pre-execute', listener: (exec: Execution, next: () => Promise<PreDecision>) => Promise<PreDecision>,
     options?: { prepend?: boolean }): unknown
}

/**
 * Register the guard on `ctx`: a non-scoped, prepended `tools/pre-execute` listener, so it sees every agent's
 * calls (nested `run_code` calls included) before any other gate. Only the blocking tools pay for the mode lookup,
 * and only the board tools for the preset lookup. And a non-scoped, prepended `user-questions/request` listener, so it
 * sees every agent's question before the answerers the user interface composes; only approval questions pay for the
 * mode lookup. An experiment that keeps questions (`unattended: false`) keeps the runtime's approvals too.
 */
export function installAutonomyGuard(ctx: GuardContext, sources: ModeSources): void {
  ctx.on('tools/pre-execute', async (exec, next) => {
    const policy = sources.trial?.effective
    if (policy) {
      const helper = exec.name.startsWith('subagent')
      const preset = (exec.arguments as { agent_preset?: unknown } | null)?.agent_preset
      // Workflow scripts can start children directly. Nested calls from run_code pass this same gate.
      const single = policy.team_arch === 'off' && (helper || exec.name === 'workflow'
        || BOARD_TOOL.test(exec.name) || ['wait_agent', 'interrupt_agent', 'send_message', 'list_agents'].includes(exec.name))
      const masked = helper && typeof preset === 'string' && (
        (policy.team_arch !== 'farema' && preset.startsWith('os-optics-'))
        || (!policy.secretary_handoff && preset === 'os-optics-secretary')
        || (!policy.optical_review && policy.mission_review === 'off' && preset === STAFF_PRESET))
      if (single || masked) return { kind: 'deny', info: { name: 'OsOpticsFarema', code: 'FAREMA_DISABLED' },
        reason: 'This delegation is disabled by the experiment. Continue with the permitted tools.' }
    }
    if (BOARD_TOOL.test(exec.name) && policy?.role_isolation !== false) {
      const role = decideRole(exec.name, exec.agent === undefined ? undefined : sources.presetOf?.(exec.agent))
      if (role.kind === 'deny') return role
    }
    if (!BLOCKING_TOOLS.has(exec.name) || policy?.unattended === false) return next()
    const decision = decide(exec.name, await sources.mode())
    return decision.kind === 'deny' ? decision : next()
  }, { prepend: true })
  ctx.on('user-questions/request', async (request, next) => {
    if (sources.trial?.effective.unattended === false || !isAgentApproval(request)) return next()
    if (await sources.mode() !== 'autonomous') return next()
    throw approvalRefusal(request)
  }, { prepend: true })
}
