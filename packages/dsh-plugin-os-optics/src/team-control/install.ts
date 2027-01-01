/**
 * Connects a managed run to the runtime's real dispatch points. Ordinary runs never load any of it: `headless.ts` calls
 * `installRunControl` only when the host named a run manifest.
 *
 * Model calls are gated on `llm/stream`, which every attempt, retry and compaction passes. Tool calls are gated on
 * `tools/pre-execute`, ahead of every other listener. An agent that the controller did not start cannot be created.
 */
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { isAbsolute, resolve } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { GenerateOptions, StreamChunk } from '@deepseek-ai/dsh-llm'
import { CONTEXT_WINDOW_EXCEEDED_CODE } from '@deepseek-ai/dsh-llm'
import { createUserMessage, extractTextContent } from '@deepseek-ai/dsh-llm/message'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-agent-preset-registry'
import type {} from '@deepseek-ai/dsh-subagent'
import type {} from '@deepseek-ai/dsh-system-prompt'
import type {} from '@deepseek-ai/dsh-token-meter'
import type { ToolExecution } from '@deepseek-ai/dsh-tools'
import { AgentToolRegistry } from '@deepseek-ai/dsh-tools/pipeline'
import type {} from '@deepseek-ai/dsh-user-approval'
import type {} from '@deepseek-ai/dsh-working-directory'
import type {} from '@deepseek-ai/dsh-sandbox'
import type {} from '@deepseek-ai/dsh-sandbox-policy'
import type {} from '@deepseek-ai/dsh-shell-env'
import { designBindings, realExisting, writtenPaths } from '../design-binding.ts'
import { REQUIREMENT_TOOL } from '../design-binding-contract.ts'
import type { Trial } from '../farema.ts'
import { canonicalDigest } from './canonical.ts'
import { capabilitiesOf, trialFor, type Capabilities } from './capabilities.ts'
import { parseManifest, RUN_ENV, RunControlError, type DeliveryProvider, type NumericalProvider, type Observe, type ReviewPacketProvider, type RunManifest,
  type RunReport } from './contract.ts'
import { isReviewPrompt, NEUTRAL_REPLY, REVIEWER_PERSONA, RunController, type Call, type JobTicket, type Outbound } from './controller.ts'
import { inspectionRefusal, kitUse, launches, portfolioRefusal, shellRefusal, type Refusal } from './shell-rules.ts'
import { teamTools, toolNames } from './tools.ts'
import { messageRefs, type RunHistory } from './history.ts'

/** What a plugin of the same profile can connect to while a managed run is on. */
export interface RunControlService {
  readonly manifest: RunManifest
  /** Attach a passive sink. It receives everything reported so far, then each event as it happens. */
  observe(listener: Observe): () => void
  provideNumerical(provider: NumericalProvider): void
  provideReviewPackets(provider: ReviewPacketProvider): void
  /** Needs a metered run. The top-level conversation then has a requirement of its own from the start. */
  provideDelivery(provider: DeliveryProvider): void
  /** Keep the run from starting, for a plugin that cannot do what the host set it up for. */
  refuse(error: Error): void
  report(): RunReport
}
export const RUN_SERVICE = 'osOpticsRunControl'
declare module '@deepseek-ai/cordis' {
  interface Context { osOpticsRunControl?: RunControlService }
}

export interface ManagedRun { readonly manifest: RunManifest; readonly rights: Capabilities; readonly trial: Trial }

/** Read the manifest the host named, once. The path does not stay in the environment that shells inherit. */
export function readManagedRun(env: NodeJS.ProcessEnv): ManagedRun | undefined {
  const path = env[RUN_ENV]
  if (path === undefined) return undefined
  delete env[RUN_ENV]
  let value: unknown
  try {
    if (!isAbsolute(path)) throw new Error('relative path')
    value = JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''))
  } catch {
    throw new RunControlError('RUN_MANIFEST_INVALID', `${RUN_ENV} must be the absolute path of a readable JSON file`)
  }
  const manifest = parseManifest(value)
  const trial = trialFor(manifest, env)
  return Object.freeze({ manifest, trial, rights: capabilitiesOf(manifest, trial.effective) })
}

/** Tools that start agents or turns outside the team's control, or plan with a user who is not there. */
const UNMANAGED_TOOLS = /^(?:subagent(?:_.*)?|list_subagent_models|workflow|ralph|(?:create|update|get)_goal|plan|schedule_.*|session_.*|team_task_.*|interrupt_agent|terminal_.*|plugin_.*|cordis_.*)$/
/** Tools that bring in answers from outside the run: the web, connected servers and other programs on the desktop. */
const EXTERNAL_TOOLS = /^(?:web_.*|mcp__.*|(?:list|read)_mcp_.*|cua(?:_.*)?)$/
const MESSAGE_TOOLS: ReadonlySet<string> = new Set(['send_message', 'wait_agent', 'list_agents'])
const SHELL_TOOLS: ReadonlySet<string> = new Set(['bash', 'pwsh'])
const WRITE_TOOLS: ReadonlySet<string> = new Set(['write', 'edit', 'str_replace_editor', 'apply_patch'])
/** All that a member without execution has beside the team tools. A tool that is not known here could do somebody else's work. */
const INSPECTION_TOOLS: ReadonlySet<string> = new Set([...SHELL_TOOLS, ...WRITE_TOOLS, REQUIREMENT_TOOL, ...MESSAGE_TOOLS, 'read', 'read_image', 'glob', 'grep', 'skill',
  'todo_write', 'ask_user_question'])
/** Texts the runtime adds on its own to push a model on. */
const NUDGES: ReadonlySet<string> = new Set(['repeat-tool-reminder', 'todo-reminder', 'goal', 'tool-goal', 'session-auto-resume'])
/** The model could not be reached or did not answer. */
const OUTAGE: ReadonlySet<string> = new Set(['RATE_LIMIT', 'SERVER', 'TIMEOUT', 'TRANSPORT'])
/** The model answered with something unusable. */
const UNUSABLE: ReadonlySet<string> = new Set(['EMPTY_RESPONSE', 'INVALID_TOOL_ARGUMENTS'])
const FAILURE = 'RUN_CONTROL_'
const REVIEWER_PRESET = 'os-optics-run-reviewer'
const MAX_TIMER_MS = 2 ** 31 - 1
/** How long a killed command gets to end. */
const KILL_WAIT_MS = 10_000

/** The runtime's background jobs, as far as {@link endOf} needs them. */
interface Jobs {
  wait(id: string, timeoutMs: number, caller: string, signal?: AbortSignal): Promise<{ readonly status: string; readonly detail?: string; readonly exitCode?: number }>
  readAt(id: string, from: number, caller: string): { readonly chunks: readonly { readonly channel?: string; readonly text: string }[]; readonly lossy: boolean }
  kill(id: string, caller: string, reason: string): unknown
  remove(id: string, caller: string): void
}

/**
 * The result of a shell call once its command has ended. The runtime moves a command to the background when it takes longer than its
 * time limit, a minute by default, or when the agent asks for that, and then returns without an outcome.
 */
export async function endOf(jobs: Jobs, caller: string, value: unknown, signal: AbortSignal): Promise<object | undefined> {
  const { kind, jobId, cwd, timeoutMs = 0 } = (value ?? {}) as { kind?: string; jobId?: string; cwd?: string; timeoutMs?: number }
  if ((kind !== 'promoted' && kind !== 'background') || jobId === undefined) return undefined
  let job
  try {
    do job = await jobs.wait(jobId, MAX_TIMER_MS, caller, signal)
    while (job.status === 'running' || job.status === 'stopping')
  } catch (error) {
    // The call is over, and the command with it.
    jobs.kill(jobId, caller, 'tool call aborted')
    await jobs.wait(jobId, KILL_WAIT_MS, caller)
    throw signal.aborted ? new Error('tool call aborted', { cause: error }) : error
  }
  const { chunks, lossy } = jobs.readAt(jobId, 0, caller)
  jobs.remove(jobId, caller)
  if (job.status === 'failed') throw new Error(job.detail ?? 'the command did not start')
  const stream = (of: 'stdout' | 'stderr'): object =>
    ({ text: chunks.filter(({ channel }) => (channel === 'stderr') === (of === 'stderr')).map(({ text }) => text).join(''), truncated: lossy })
  const exitCode = job.exitCode ?? null
  return { kind: 'foreground', cwd, exitCode, signal: exitCode === null ? /signal: (\w+)/.exec(job.detail ?? '')?.[1] ?? 'SIGKILL' : null,
    timedOut: false, aborted: false, timeoutMs, stdout: stream('stdout'), stderr: stream('stderr') }
}

const INFO_NAME = 'OsOpticsRunControl'
const denial = (error: RunControlError) => ({
  kind: 'deny' as const, reason: error.message.slice(error.code.length + 2), info: { name: INFO_NAME, code: error.code },
})

const ORGANIZATION = {
  designer: 'You are the sole designer with authority to plan, execute, verify and close this assignment. You may organize notes, build tools, '
    + 'run parallel optical computations, compare alternatives and revisit past work. Make the design decisions yourself.',
  fixed: 'You lead a team with four standing roles. You assign work, manage the shared budget, choose which designs to retain and decide when to '
    + 'close. The lens designer explores configurations. The imaging optimizer refines optical performance. The assembly verifier checks '
    + 'feasibility and robustness and reviews the team\'s work. All four roles share the design history, can question prior conclusions and may '
    + 'revisit decisions. Repeat assignments as needed. Keep the four roles fixed throughout.',
  open: 'You lead a team that starts with a lens designer, an imaging optimizer and an assembly verifier. You own the mission, may add or '
    + 'dissolve posts, and decide how to allocate resources, retain designs and close the task. Keep the task, evidence, decisions and '
    + 'unresolved questions available across handoffs. Distinguish measurements from interpretations and final criteria from proxies and '
    + 'diagnostics.',
  reviews: 'You may ask for independent read-only reviews when warranted. Reviewers advise you and cannot act on the design.',
  member: 'You share the design history, can question prior conclusions and choose your methods within the assigned scope. The lead decides what '
    + 'the team delivers and when it closes. Finish a task with team_finish_task.',
  inspects: 'You edit no design and no script and run no computation. The executor does. You read files, records and results, delegate, and commit, compare and '
    + 'select designs that exist. You can keep notes in Markdown files.',
  executes: 'You may also edit, measure and optimize yourself.',
  secretary: 'You keep the record of the team: the brief, the decisions with their reasons and evidence, and the open items. Write it with team_record. You change no '
    + 'design, run nothing and decide nothing. Finish a task with team_finish_task.',
  numerical: 'Run every computation with numerical_job. The shell only handles files.',
}

/** The owner's part in a team that the host put together choice by choice. */
const assignedLead = (rights: Capabilities): string => ['You lead a team with an executor' + (rights.secretary ? ' and a secretary' : '')
  + '. You set the direction, assign work, manage the shared budget, inspect the evidence, choose which designs to retain and decide when to close.',
rights.ownerExecutes ? ORGANIZATION.executes : ORGANIZATION.inspects,
...(rights.secretary ? ['The secretary can keep the brief, the decisions and the open items on record. Whether you use it is up to you.'] : []),
rights.reorganize ? 'You may add or dissolve posts and move unfinished tasks between them.' : 'The posts and their tasks stay as they are.'].join(' ')

function organizationText(rights: Capabilities, metered: boolean, part: { owner: boolean; executes: boolean; secretary: boolean; assigned: boolean }, capacity?: number): string {
  const { owner } = part
  return [
    part.secretary ? ORGANIZATION.secretary : !owner ? ORGANIZATION.member : part.assigned && rights.delegate ? assignedLead(rights) : !rights.delegate ? ORGANIZATION.designer : rights.reorganize ? ORGANIZATION.open : ORGANIZATION.fixed,
    ...(owner && rights.delegate ? ['Assign work with team_delegate. The posts are listed by team_status.'] : []),
    ...(owner && rights.reviews.length > 0 ? [ORGANIZATION.reviews] : []),
    ...(metered && part.executes ? [ORGANIZATION.numerical] : []),
    // The same for the owner in every arm.
    ...(owner && capacity !== undefined ? [`The delivery is the set of designs in your portfolio, at most ${capacity}. It starts with the given design. Commit a design `
      + 'with `os-optics-kit node commit`, then change the set with `os-optics-kit node portfolio` (list, add, replace, remove). `close` ends the work. '
      + 'The Kit refuses it while a job still runs.'] : []),
  ].join('\n')
}

/** The questions a tool call asks, each as the public text the user would have read. */
function questionTexts(args: unknown): string[] {
  const questions = (args as { questions?: unknown } | null)?.questions
  if (!Array.isArray(questions)) return []
  const text = (value: unknown): string => typeof value === 'string' ? value : ''
  return questions.map((item: { header?: unknown; question?: unknown; options?: unknown; multi_select?: unknown } | null) => [
    ...(text(item?.header) === '' ? [] : [`[${text(item?.header)}]`]), text(item?.question),
    ...(Array.isArray(item?.options) ? item.options.map((option: { label?: unknown; description?: unknown } | null) =>
      `- ${text(option?.label)}${text(option?.description) === '' ? '' : `: ${text(option?.description)}`}`) : []),
    ...(item?.multi_select === true ? ['(more than one may be chosen)'] : []),
  ].join('\n'))
}

/** A request as the adapter gets it, reduced to what the model reads. */
function outbound(options: GenerateOptions): Outbound {
  const { system, messages, tools = [] } = options
  // A block that is no text, such as an image, still has to show.
  const read = (content: readonly { readonly type: string; readonly text?: string }[]): string =>
    content.map(block => block.type === 'text' ? block.text ?? '' : `[${block.type}]`).join('')
  const plain = messages.map(({ role, content }) => ({ role, content }))
  const leading = messages.filter(message => message.role === 'system').map(message => read(message.content))
  return {
    system: [...(system === undefined ? [] : [system]), ...leading].join('\n'), tools: tools.map(tool => tool.name),
    messages: messages.filter(message => message.role !== 'system').map(message => ({ role: message.role, text: read(message.content) })),
    sha256: canonicalDigest({ system, messages: plain, tools: tools.map(({ name, description, parameters }) => ({ name, description, parameters })) }),
  }
}

export interface RunControl {
  /** Get the connected providers ready and issue the delivery. A rejection refuses the run before any model call. */
  prepare(agent: Agent, task: string): Promise<void>
  /** Report time zero and start the wall clock. Call it right before the assignment enters the conversation. */
  begin(task: string, history?: RunHistory): void
  /** The conversation is quiet: report its closing answer and the end state. */
  finish(failed: boolean, answer?: string): Promise<RunReport>
}

export async function installRunControl(ctx: Context, run: ManagedRun): Promise<RunControl> {
  const { manifest, rights } = run
  const need = <T>(name: string): T => {
    const service = ctx.get(name as never) as T | undefined
    if (service === undefined) throw new RunControlError('RUNTIME_UNSUPPORTED', `a managed run needs the ${name} service`)
    return service
  }
  const tools = need<Context['tools']>('tools')
  const prompts = need<Context['systemPrompt']>('systemPrompt')
  const folders = need<Context['workingDirectory']>('workingDirectory')
  const shellEnv = need<Context['shellEnv']>('shellEnv')
  let root: Agent | undefined
  let timer: NodeJS.Timeout | undefined
  /** Ends the wait for a reviewer, by its session. */
  const reviewed = new Map<string, () => void>()

  const live = (id: string): Agent | undefined => ctx.agents.get(id as SessionId)
  const controller: RunController = new RunController(manifest, rights, {
    now: () => Number(process.hrtime.bigint() / 1000n),
    newInstance: () => 'session-' + randomUUID(),
    async start({ instance, name, label, kind, prompt, signal }) {
      // A reviewer has one turn. The runtime keeps a child whose inbox still holds something, so its result may never come.
      const turn = kind === 'post' ? undefined : new Promise<void>((resolve) => { reviewed.set(instance, resolve) })
      const activation = await ctx.subagents.startActivation({
        provider: 'spawn', childId: instance as SessionId, name, label, prompt: [{ type: 'text', text: prompt }], parent: root!, signal,
        agentPreset: kind === 'review' ? REVIEWER_PRESET : 'standard',
        // A post's result reaches the lead as a message; a review returns through the tool that asked for it.
        delivery: kind === 'review' ? 'caller' : 'parent',
      })
      void activation.result.catch(() => undefined)
      if (turn === undefined) return { done: activation.result }
      return { done: Promise.race([activation.result, turn]).finally(() => {
        reviewed.delete(instance)
        void activation.dispose().catch(() => undefined)
      }) }
    },
    async send(from, to, text, signal) {
      await ctx.subagents.sendMessage(live(from)!, to as SessionId, [{ type: 'text', text }], { signal })
    },
    async retire(instance) {
      const agent = live(instance)
      if (agent === undefined) return
      agent.cancel({ kind: 'parent' })
      await agent.whenIdle()
    },
    async dismiss(instances) {
      for (const instance of instances) live(instance)?.cancel({ kind: 'parent' })
      // The notice of an end is with the lead before its instance is gone. The lead's closing answer then comes after all of them.
      await ctx.subagents.waitForTreeWork(root!)
    },
    stopAll(reason) {
      // Let the operation that hit the limit report first.
      setImmediate(() => { for (const agent of ctx.agents.list()) agent.cancel({ kind: 'hook', reason }) })
    },
  })

  // ---- agents

  const registry = new AgentToolRegistry()
  /** By tool call, which is the same object from the first check to its end. */
  const tickets = new WeakMap<object, JobTicket>()
  const team = teamTools(controller, {
    folderOf: (agent, signal) => folders.ensure(agent, signal),
    environmentOf: exec => shellEnv.collect(exec as ToolExecution),
    ticketOf: exec => tickets.get(exec),
    async confine(agent, argv, signal) {
      const policy = ctx.get('sandboxPolicy')?.resolve({ session: agent.session })
      const sandbox = ctx.get('sandbox')
      // Without a sandbox service the agent's shell has none either. One that cannot confine throws, and nothing starts.
      if (sandbox === undefined || policy === undefined || policy.mode === 'danger-full-access') return argv
      return (await sandbox.confine(argv, { ...policy, mode: policy.mode }, signal)).argv
    },
  })
  const teamToolNames: ReadonlySet<string> = new Set(team.map(tool => tool.name))
  for (const tool of team) registry.register(tool)
  tools.include(registry)
  const visible = toolNames(rights, controller.metered)
  // A reviewer's whole composition: one instruction, no workspace instructions, no runtime context, no other tool.
  await ctx.agentPresets.register({
    id: REVIEWER_PRESET,
    plugins: [{ id: 'persona', name: '@deepseek-ai/dsh-persona', config: { complete: true, includeRuntimeContext: false,
      prefix: REVIEWER_PERSONA } }],
  })
  prompts.section({
    name: 'os-optics:run', order: 101, interpolate: false,
    text: ({ agent }) => agent === undefined || controller.roleOf(agent.id) === undefined ? ''
      : organizationText(rights, controller.metered, { owner: controller.isOwner(agent.id), executes: controller.executes(agent.id),
        secretary: controller.isSecretary(agent.id), assigned: manifest.assignment !== undefined }, controller.delivers ? manifest.capacity : undefined),
  })
  /** Take the tools out of an agent's sight that this run does not have. */
  const masked = new Map<Agent, Set<string>>()
  const hide = (agent: Agent, more: readonly string[] = []): void => {
    const scoped = agent.ctx.get('tools')!
    const past = masked.get(agent) ?? new Set()
    masked.set(agent, past)
    const hidden = [...more, ...scoped.getAll(agent as never).map(tool => tool.name)
      .filter(name => UNMANAGED_TOOLS.test(name) || EXTERNAL_TOOLS.test(name) || (!rights.delegate && MESSAGE_TOOLS.has(name))
        || (!controller.executes(agent.id) && !INSPECTION_TOOLS.has(name) && !teamToolNames.has(name)))]
      .filter(name => !past.has(name))
    for (const name of hidden) past.add(name)
    if (hidden.length > 0) scoped.restrict({ deny: hidden })
  }
  const toolsOf = (id: string): readonly string[] => controller.isOwner(id) ? visible.owner : controller.isSecretary(id) ? visible.secretary : visible.member
  // A connected server may bring its tools later. Restricting an agent is a change too, and then finds nothing new.
  ctx.on('tools/change', () => { for (const agent of ctx.agents.list()) if (masked.has(agent)) hide(agent) })
  ctx.on('agent/created', ({ agent, source }) => {
    const child = agent.session.header.origin === 'subagent'
    if (!child && source !== 'startup') throw new RunControlError('RESUME_UNSUPPORTED', 'a managed run starts a new session')
    if (!child) {
      controller.adoptRoot(agent.id)
      root = agent
    } else if (!controller.admits(agent.id)) {
      throw new RunControlError('NOT_A_MEMBER', 'only the lead\'s team tools start agents in a managed run')
    }
    const scoped = agent.ctx.get('tools')!
    if (controller.isReviewer(agent.id)) {
      // The preset leaves out runtime context, but the working folder is a required entry of it. A path can name the project
      // or the trial, so an entry of the same name that is not required takes its place.
      agent.ctx.get('systemPrompt')!.context({ name: 'working-directory:current', order: prompts.getContextOrder('WORKING_DIRECTORY'), text: '' })
      registry.set(agent, visible.reviewer)
      scoped.restrict({ allow: visible.reviewer })
    } else {
      registry.set(agent, toolsOf(agent.id))
      // The web tools appear when a backend becomes ready, which may be later than now.
      hide(agent, ['web_search', 'web_fetch'])
    }
    return undefined
  })
  ctx.on('subagent/end', (info) => {
    controller.reported(info.id, extractTextContent([...info.lastAssistantMessage ?? []]))
  })

  // ---- model calls

  ctx.on('llm/stream', (options, next) => gated(controller, options, next), { prepend: true })
  ctx.on('session/event', (session, event) => {
    if (event.type === 'step/end') controller.settleCall(session.id)
    if (event.type === 'turn/end') reviewed.get(session.id)?.()
  })
  // The provider's retry policy decides how long to wait for a model that is away. An unusable answer may be repeated once, if
  // that policy repeats it at all, and a full context compacted once. Nothing else is repeated, whatever the policy says.
  const repeated = new Map<string, Set<string>>()
  ctx.on('agent/request-finish', async ({ agent, turn, step, reason: finished }, next) => {
    // Only a failed attempt; a completed one goes on through the chain untouched.
    if (finished.kind !== 'error' && finished.kind !== 'aborted') return next()
    const { failure } = finished
    if (OUTAGE.has(failure.code)) return next()
    const reason = failure.code === CONTEXT_WINDOW_EXCEEDED_CODE ? 'context' : UNUSABLE.has(failure.code) ? 'unusable' : undefined
    if (reason === undefined) return undefined
    const at = `${turn}:${step}:${reason}`
    const past = repeated.get(agent.id) ?? new Set()
    repeated.set(agent.id, past)
    if (past.has(at)) return undefined
    past.add(at)
    return next()
  }, { prepend: true })
  ctx.on('agent/pre-step', async ({ agent }, next) => {
    const decision = await next()
    if (decision.kind !== 'enter') return decision
    // A reviewer reads its material and nothing the runtime adds, such as a changed working folder, whose path names the design.
    if (controller.isReviewer(agent.id)) {
      return { ...decision, messages: decision.messages.filter(message => isReviewPrompt(extractTextContent([...message.content]))) }
    }
    // A member learns of a task it no longer holds when it next thinks. That wakes nobody.
    const text = controller.takeNotice(agent.id)
    const notice = text === undefined ? [] : [createUserMessage({
      content: [{ type: 'text', text }], source: { kind: 'os-optics-run', form: 'notice', summary: 'Team change' } as never,
    })]
    return { ...decision, messages: [...decision.messages.filter(message => !NUDGES.has(message.source.kind)), ...notice] }
  }, { prepend: true })

  // ---- tool calls

  /** The rule for a member that executes nothing. */
  const inspection = ({ name, arguments: args }: ToolExecution, agent: Agent, owner: boolean): Refusal | undefined => {
    const reserved = (reason: string): Refusal => ({ code: 'EXECUTION_RESERVED', reason })
    if (teamToolNames.has(name)) return undefined
    if (!INSPECTION_TOOLS.has(name)) return reserved(`${name} is not part of your work in this run.`)
    const { command, action } = (args ?? {}) as { command?: unknown; action?: unknown }
    if (SHELL_TOOLS.has(name)) return inspectionRefusal(typeof command === 'string' ? command : '', { owner, pwsh: name === 'pwsh' })
    if (name === REQUIREMENT_TOOL && !['current', 'list', 'show'].includes(String(action))) return reserved('You may only look up requirements in this run.')
    if (!WRITE_TOOLS.has(name)) return undefined
    const paths = writtenPaths(name, args)
    const folder = folders.get(agent.session) ?? '.'
    return (paths.length > 0 || command === 'view') && paths.every(path => /\.md$/i.test(path) && /\.md$/i.test(realExisting(resolve(folder, path)))) ? undefined
      : reserved(`${owner ? 'A post edits designs and scripts in this run, not you' : 'You edit no designs and no scripts'}. You can write notes in Markdown files.`)
  }
  const refusalOf = (exec: ToolExecution, agent: Agent): Refusal | undefined => {
    const { name } = exec
    if (controller.isReviewer(agent.id)) {
      return name === 'review_submit' ? undefined : { code: 'REVIEWER_READ_ONLY', reason: 'A reviewer only judges the material it was given.' }
    }
    if (UNMANAGED_TOOLS.test(name)) return { code: 'TOOL_DISABLED', reason: `${name} is not available in this run.` }
    if (EXTERNAL_TOOLS.test(name)) return { code: 'EXTERNAL_INFORMATION', reason: 'This run takes no answers from outside: no web, connected servers or desktop programs.' }
    if (!rights.delegate && MESSAGE_TOOLS.has(name)) return { code: 'CAPABILITY_ABSENT', reason: 'This run has a single designer.' }
    const args = exec.arguments as { command?: unknown } | null
    const owner = controller.isOwner(agent.id)
    // A team tool the caller does not have still reaches this point, so the attempt is reported with its reason.
    if (teamToolNames.has(name) && !toolsOf(agent.id).includes(name)) {
      if (name === 'review_submit') return { code: 'REVIEWER_ONLY', reason: 'Only a reviewer seals a judgment.' }
      if (name === 'numerical_job' && controller.metered) return { code: 'EXECUTION_RESERVED', reason: 'You run no numerical work in this run. A post that executes does.' }
      return visible.owner.includes(name) ? { code: 'OWNER_ONLY', reason: `Only the ${rights.owner} may do this.` }
        : { code: 'CAPABILITY_ABSENT', reason: `${name} is not part of your work in this run.` }
    }
    if (!controller.executes(agent.id)) return inspection(exec, agent, owner)
    if (SHELL_TOOLS.has(name) && typeof args?.command === 'string') return shellRefusal(args.command, { owner, metered: controller.metered, pwsh: name === 'pwsh' })
    if (name === 'numerical_job' && Array.isArray(args?.command)) return portfolioRefusal(args.command.map(String), owner)
    return undefined
  }
  /** Calls that use the Kit while the delivery ledger is kept still for them. */
  const holds = new WeakMap<object, () => Promise<void>>()
  const release = async (exec: object): Promise<void> => {
    const leave = holds.get(exec)
    holds.delete(exec)
    await leave?.()
  }
  const hold = async (exec: ToolExecution, agent: Agent): Promise<void> => {
    const command = (exec.arguments as { command?: unknown } | null)?.command
    const job = exec.name === 'numerical_job'
    const pwsh = exec.name === 'pwsh'
    if (!job && !SHELL_TOOLS.has(exec.name)) return
    const use = typeof command === 'string' ? kitUse(command, pwsh) : Array.isArray(command) ? kitUse(command.map(String)) : undefined
    if (use === undefined) return
    if (!job) for (const words of launches(String(command), pwsh)) controller.kitCommand(agent.id, exec.callId ?? null, words)
    const leave = await controller.enterDelivery(agent.id, use.closes && !job, exec.signal)
    // Its receipts have to reach the ledger while a job runs.
    if (job) await leave()
    else holds.set(exec, leave)
  }
  // Its call ends with the command. Otherwise the Kit could change or close the delivery after the ledger has gone on.
  ctx.on('tools/execute', async (exec, next) => {
    const result = await next()
    const jobs = ctx.get('jobs' as never) as Jobs | undefined
    if (result.isError || jobs === undefined || !controller.delivers || !holds.has(exec)) return result
    const value = await endOf(jobs, exec.agent!.id, result.value, exec.signal)
    return value === undefined ? result : { ...result, value: value as typeof result.value }
  })
  const unanswered = new WeakSet<object>()
  // A tool that asks for approval while it runs, such as for a wider sandbox. The runtime logs every such request before it
  // decides, under any approval policy. The answer is always no.
  const asked = new Set<string>()
  ctx.on('session/event', (session, event) => {
    if (event.type !== 'approval/asked' || controller.roleOf(session.id) === undefined) return
    controller.question(session.id, [event.data.reason ?? `Approve ${event.data.toolName}?`])
    if (event.data.callId !== undefined) asked.add(`${session.id}:${event.data.callId}`)
  })
  ctx.on('approval/request', async () => 'rejected', { prepend: true })
  const ask = (exec: ToolExecution, agent: Agent, questions: readonly string[]) => {
    unanswered.add(exec)
    return { kind: 'deny' as const, reason: controller.question(agent.id, questions), info: { name: INFO_NAME, code: 'USER_UNAVAILABLE' } }
  }
  ctx.on('tools/pre-execute', async (exec, next) => {
    const { agent } = exec
    if (agent === undefined) return next()
    if (exec.name === 'ask_user_question') return ask(exec, agent, questionTexts(exec.arguments))
    try {
      controller.checkTool(agent.id, `tool:${exec.name}`, refusalOf(exec, agent))
      if (exec.name === 'send_message') {
        const { agent: target, message } = exec.arguments as { agent?: unknown; message?: unknown }
        controller.message(agent.id, String(target ?? ''), String(message ?? ''))
      }
      // Ahead of the design binding, which registers a requirement for the first job.
      if (exec.name === 'numerical_job') {
        const { task_id } = exec.arguments as { task_id?: unknown }
        tickets.set(exec, controller.checkJob(agent.id, typeof task_id === 'string' ? task_id : undefined))
      }
    } catch (error) {
      if (error instanceof RunControlError) return denial(error)
      throw error
    }
    const decision = await next()
    if (decision.kind === 'allow') await hold(exec, agent)
    return decision.kind === 'ask' ? ask(exec, agent, [decision.reason ?? `Approve ${exec.name}?`]) : decision
  }, { prepend: true })
  // The runtime skips `post-execute` when a listener throws. Every call ends here.
  ctx.on('tools/result', (exec) => { void release(exec); return undefined })
  ctx.on('tools/post-execute', async (exec, _result, next) => {
    const decision = await next().finally(() => release(exec))
    // The agent reads the neutral reply and nothing else.
    if (unanswered.has(exec) || asked.delete(`${exec.agent?.id}:${exec.callId}`)) return { kind: 'accept', content: [{ type: 'text', text: NEUTRAL_REPLY }] }
    const contexts = decision.additionalContexts
    return contexts?.some(message => NUDGES.has(message.source.kind))
      ? { ...decision, additionalContexts: contexts.filter(message => !NUDGES.has(message.source.kind)) } : decision
  }, { prepend: true })

  // ---- connections

  const service: RunControlService = {
    manifest,
    observe: listener => controller.observe(listener),
    provideNumerical: (provider) => { controller.provideNumerical(provider) },
    provideReviewPackets: (provider) => { controller.providePackets(provider) },
    provideDelivery: (provider) => { controller.provideDelivery(provider) },
    refuse: (error) => { controller.refuseStart(error) },
    report: () => controller.report(),
  }
  ctx.provide(RUN_SERVICE as never, service as never)

  const armWallClock = (deadline: number): void => {
    const left = deadline - performance.now()
    if (left <= 0) return controller.close('WALL_LIMIT_REACHED', 'The time limit of this run is reached.')
    timer = setTimeout(() => { armWallClock(deadline) }, Math.min(Math.ceil(left), MAX_TIMER_MS))
  }
  ctx.effect(() => () => { clearTimeout(timer) })
  return {
    prepare: (agent, task) => controller.prepare(async () => {
      const bound = await designBindings.ensureDesign(agent, { name: manifest.task, statement: task })
      if (bound?.dir === undefined) throw new RunControlError('DELIVERY_UNAVAILABLE', 'no requirement could be registered for the delivery')
      return { instance: agent.id, brief: task, folder: bound.dir, environment: shellEnv.collect({ agent } as unknown as ToolExecution) }
    }),
    begin(task, history) {
      controller.commission(task)
      if (history) {
        const { provider, model, reasoningEffort } = history.selection
        const estimated_tokens = root?.ctx.get('tokenMeter')?.measure(root.session).totalTokens ?? null
        controller.historyLoaded({ ...history.receipt, estimated_tokens }, { provider, model, effort: reasoningEffort ?? null })
      }
      armWallClock(performance.now() + manifest.wall_limit_us / 1000)
    },
    async finish(failed, answer) {
      clearTimeout(timer)
      controller.finish(failed, answer)
      await controller.settleDelivery()
      // An observer's promise may reject on the last event.
      await new Promise(resolve => setImmediate(resolve))
      return controller.report()
    },
  }
}

/** Resolves when `signal` has aborted, or after a second if it never does. */
async function aborted(signal: AbortSignal | undefined): Promise<void> {
  if (signal === undefined || signal.aborted) return
  await new Promise<void>((resolve) => {
    const done = (): void => { clearTimeout(timer); signal.removeEventListener('abort', done); resolve() }
    const timer = setTimeout(done, 1000)
    signal.addEventListener('abort', done, { once: true })
  })
}

/** One model attempt behind the gate. A refusal is a terminal failure of the attempt, so no adapter is ever reached. */
async function* gated(controller: RunController, options: GenerateOptions, next: () => AsyncIterable<StreamChunk>): AsyncIterable<StreamChunk> {
  const failed = (error: unknown): StreamChunk => {
    const code = error instanceof RunControlError ? error.code : 'ABORTED'
    const failure = { code: FAILURE + code, message: error instanceof Error ? error.message : 'The call was stopped.' }
    return { type: 'finish', reason: options.signal?.aborted ? { kind: 'aborted', failure } : { kind: 'error', failure } }
  }
  // The runtime's own calls, such as compaction, name no effort. They get the one of the run.
  if ((options.purpose ?? 'conversation') !== 'conversation' && options.reasoningEffort === undefined && controller.effort !== null
      && !Object.isFrozen(options)) {
    options.reasoningEffort = controller.effort as NonNullable<GenerateOptions['reasoningEffort']>
  }
  let call: Call | undefined
  try {
    call = await controller.startCall(options.sessionId ?? 'unattributed', {
      provider: options.provider, model: options.model, effort: options.reasoningEffort ?? null, purpose: options.purpose ?? 'conversation',
    }, options.signal)
    if (controller.isReviewer(call.instance)) call.sends(outbound(options))
    controller.callInput(call, () => ({ purpose: options.purpose ?? 'conversation', ...messageRefs(options.messages) }))
  } catch (error) {
    call?.end(error instanceof RunControlError ? error.code : 'refused')
    yield failed(error)
    return
  }
  const { signal } = controller.stopped
  let stop: (() => void) | undefined
  const stopped = new Promise<'stopped'>((resolve) => {
    stop = () => { resolve('stopped') }
    if (signal.aborted) stop()
    else signal.addEventListener('abort', stop, { once: true })
  })
  const chunks = next()[Symbol.asyncIterator]()
  let done = false
  try {
    for (;;) {
      const step = await Promise.race([chunks.next(), stopped])
      if (step === 'stopped') {
        // `stopAll` cancels the agent next. Its signal is what closes the request, so the turn must not end before that.
        await aborted(options.signal)
        call.end(controller.stop?.code ?? 'stopped')
        yield failed(controller.stop)
        return
      }
      if (step.done === true) { done = true; return }
      if (step.value.type === 'finish') {
        const { reason } = step.value
        call.end('failure' in reason ? reason.failure.code : 'completed', reason.kind === 'error')
      }
      yield step.value
    }
  } catch (error) {
    call.end('threw')
    throw error
  } finally {
    signal.removeEventListener('abort', stop!)
    call.end('unfinished')
    // The adapter may be waiting on the network, so its cleanup is not awaited.
    if (!done) void Promise.resolve(chunks.return?.()).catch(() => undefined)
  }
}
