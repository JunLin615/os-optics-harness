/**
 * One-shot OS Optics driver on the private, pinned DSH runtime. Uses DSH's
 * headless argument parser, session lease, tool loop, and JSON projection.
 * Unlike the generic driver it mounts the same real role presets on creation
 * and resume. No HTTP server, GUI profile, or user-installed DSH is involved.
 * Adapted from @deepseek-ai/dsh-headless 0.3.0-rc.2 (MIT, see NOTICE.md).
 */
import { randomUUID } from 'node:crypto'
import { text as readText } from 'node:stream/consumers'
import type { Context } from '@deepseek-ai/cordis'
import { appendPluginRecord, pluginRecordOf } from '@deepseek-ai/dsh-session-store'
import { installModelSelection, type Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-agent-default-model'
import type {} from '@deepseek-ai/dsh-agent-preset-registry'
import type {} from '@deepseek-ai/dsh-agent-team'
import type {} from '@deepseek-ai/dsh-cmdline'
import type {} from '@deepseek-ai/dsh-fs'
import type {} from '@deepseek-ai/dsh-headless/startup'
import type {} from '@deepseek-ai/dsh-permission-presets'
import type {} from '@deepseek-ai/dsh-sandbox-policy'
import type {} from '@deepseek-ai/dsh-session-query'
import type {} from '@deepseek-ai/dsh-subagent'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { extractTextContent } from '@deepseek-ai/dsh-llm/message'
import { boundJsonLine, projectJsonRun } from '@deepseek-ai/dsh-headless/src/json-stream.ts'
import { setApprovalPolicy } from '@deepseek-ai/dsh-user-approval'
import { SessionLogOffset, type SessionEvent, type SessionId } from '@deepseek-ai/dsh-session'
import { readHistory, type RunHistory } from './team-control/history.ts'
import { LEAD_PRESET, modeNow } from './policy.ts'
import { installTeamMode, savedTeamSelection, type PolicyHostContext } from './policy-host.ts'
import { installRuntime, type RuntimeContext } from './runtime.ts'
import { RUN_ENV, RunControlError } from './team-control/contract.ts'
import { installRunControl, readManagedRun, type RunControl } from './team-control/install.ts'

export const name = 'os-optics-headless'
/** The launcher's own shutdown takes at most 5 seconds. */
const LEAVE_AFTER_MS = 6000
export const inject = ['headlessStartup', 'skills', 'agentPresets', 'agents', 'sessions', 'sessionData', 'agentDefaultModel',
  'fs', 'subagents', 'agentTeams', 'sessionQuery', 'permissionPresets', 'approval']

interface Assignment {
  v: 1
  preset: string
  sha256: string | null
}
declare module '@deepseek-ai/dsh-session/types' {
  interface PluginRecordMap {
    'plugin:os-optics/headless': Assignment
  }
}

/** Joining a pre-existing team or a different experiment would contaminate the run. */
function validateRoot(header: { cwd?: string; origin?: string }, cwd: string, preset: string | null | undefined,
                      expected: Assignment) {
  if (header.origin === 'subagent') throw new Error('Cannot drive a helper as the lead')
  if (header.cwd !== cwd) throw new Error('The requested session belongs to a different workspace')
  if (preset !== expected.preset && !(preset === null && expected.sha256 === null)) {
    throw new Error('Session preset differs from this OS Optics run. Start a new session.')
  }
}

async function openRoot(ctx: Context, expected: Assignment, cwd: string, history?: RunHistory): Promise<Agent> {
  const resume = ctx.headlessStartup.sessionId
  const id = (resume ?? 'session-' + randomUUID()) as SessionId
  const selection = history?.selection ?? ctx.agentDefaultModel.currentSelection()
  let legacy = false
  const setup = async (scope: Context, agent: Agent) => {
    if (resume !== undefined) {
      // Validate again on the actual writer lease, before appending anything.
      const preset = ctx.agentPresets.presetForSession(agent.session)
      validateRoot(agent.session.header, cwd, preset, expected)
      const records = (await agent.session.readEvents()).map(pluginRecordOf)
        .filter(record => record?.type === 'plugin:os-optics/headless')
      const previous = records[0]?.data as Partial<Assignment> | undefined
      legacy = preset === null && expected.sha256 === null && records.length === 0
      if (!legacy && (records.length !== 1 || previous?.v !== 1 || previous.sha256 !== expected.sha256
        || previous.preset !== expected.preset)) {
        throw new Error('FAREMA assignment differs from the saved headless session. Start a new session.')
      }
    }
    await ctx.agentPresets.mount(scope, expected.preset)
    if (resume !== undefined) {
      const last = agent.model.current()
      const configured = { ...selection }
      if (configured.reasoningEffort === undefined && last?.provider === selection.provider
          && last.model === selection.model && last.reasoningEffort !== undefined) {
        configured.reasoningEffort = last.reasoningEffort
      }
      agent.model.select(configured)
    }
    installModelSelection(scope)
    if (resume === undefined || legacy) {
      appendPluginRecord(agent.session, 'plugin:os-optics/headless', expected)
    }
  }
  if (resume === undefined && history === undefined) {
    return (await ctx.agents.create({ sessionId: id, meta: { cwd, agentPreset: expected.preset }, agentOptions: { ...selection }, setup })).agent
  }
  if (resume === undefined && history !== undefined) {
    // A run that continues earlier history starts from its data: `agents.create` starts only empty Sessions (DSH 0.3.0-rc.4).
    const data = await ctx.sessionData.create(id, { cwd, agentPreset: expected.preset, isSeeded: true },
      { seed: history.seed, inheritedEventCount: SessionLogOffset(history.seed.length) })
    return (await ctx.agents.createFromData(data, { agentOptions: { ...selection }, setup })).agent
  }
  if (!id.trim() || ctx.agents.get(id)) throw new Error('Expected a saved, idle session ID')
  if (!ctx.get('sessionPersistence') || !ctx.get('sessionQuery')) throw new Error('Session persistence unavailable')
  using observation = await ctx.sessionQuery.observeSession(id)
  validateRoot(observation.header, cwd, observation.projections?.values.agentPreset, expected)
  const { agent } = await ctx.agents.resume({ resumeSessionId: id, agentOptions: { ...selection }, setup })
  // The first OS Optics turn of an old unassigned CLI session is a resume to DSH.
  // Give it the new lead default once, preserving any explicit team selection.
  if (legacy && expected.preset === LEAD_PRESET && (await savedTeamSelection(agent.session)).saved === undefined) {
    await ctx.agentTeams.setEnabled(agent, true)
  }
  return agent
}

/** Finish only after the delivery check and every helper wake. */
async function drive(ctx: Context, agent: Agent, cwd: string, task: string, control?: RunControl, history?: RunHistory): Promise<number> {
  const json = ctx.headlessStartup.json
  const projection = json ? projectJsonRun(ctx, agent, process.stdout, { cwd }) : undefined
  let answer = ''
  /** The answer of the last turn that ended as it should. */
  let complete = ''
  let reason: SessionEvent<'turn/end'>['data']['reason'] | undefined
  let failure: { error: unknown; seq: number } | undefined
  let streaming = false
  const endStream = () => {
    if (streaming) process.stderr.write('\n')
    streaming = false
  }
  const stopStream = json ? undefined : ctx.on('agent/assistant-stream', ({ agent: subject, frame }) => {
    if (subject !== agent) return
    if (frame.type !== 'chunk' || frame.chunk.type !== 'reasoning-delta') return endStream()
    if (!streaming) process.stderr.write('dsh: reasoning:\n')
    process.stderr.write(frame.chunk.text)
    streaming = true
  })
  const stopErrors = ctx.on('agent/error', ({ agent: subject, error }) => {
    if (subject === agent) failure = { error, seq: agent.session.seq }
  })
  const start = agent.session.seq
  let started = false
  const stop = agent.ctx.on('session/event', (session, event) => {
    if (session !== agent.session || event.seq < start) return
    if (event.type === 'turn/start') { started = true; reason = undefined; answer = '' }
    if (!started) return
    if (event.type === 'assistant/message') {
      const text = extractTextContent(event.data.message.content)
      if (text) answer = text
    }
    if (event.type === 'turn/end') {
      reason = event.data.reason
      if (failure && event.seq >= failure.seq) failure = undefined
      if (reason.kind === 'completed' && answer) complete = answer
    }
  })
  let ended = false
  try {
    control?.begin(task, history)
    // The pinned loop needs a wake even with a settled history. It replaces a runtime-context input
    // with its own current snapshot (or omits it), once, before building the request.
    agent.followup(history ? createUserMessage({ content: [], source: { kind: 'runtime-context' } as never })
      : createUserMessage({ content: [{ type: 'text', text: task }], source: { kind: 'user' } }))
    for (;;) {
      await agent.whenIdle()
      const seq = agent.session.seq
      if (!await ctx.subagents.waitForTreeWork(agent) && agent.status === 'idle' && seq === agent.session.seq) break
    }
    ended = true
    const failed = failure !== undefined || reason?.kind !== 'completed'
    if (control) await reportRun(control, failed, answer)
    await ctx.sessions.flush(agent.session)
    if (failed && complete) {
      // A helper's report woke the lead after its answer, and that turn did not complete: the run failed, the answer stands.
      answer = complete
      process.stderr.write('OS Optics: a later turn did not complete. The answer is the last complete one.\n')
    } else if (failure) throw failure.error
    if (projection) projection.finish(answer, failure ? undefined : reason)
    else process.stdout.write(answer + '\n')
    if (failure) process.stderr.write('OS Optics: ' + (failure.error instanceof Error ? failure.error.message : String(failure.error)) + '\n')
    else if (reason?.kind === 'error') process.stderr.write('dsh: ' + reason.error.code + ': ' + reason.error.message + '\n')
    else if (reason?.kind === 'max-tokens') process.stderr.write('OS Optics: the answer reached the output limit of the model and was cut off there.\n')
    return failed ? 1 : 0
  } finally {
    if (control && !ended) await reportRun(control, true)
    stop()
    stopErrors()
    stopStream?.()
    endStream()
    projection?.dispose()
  }
}

/** One line for the person who launched the run. The final answer stays the last line of the output. */
async function reportRun(control: RunControl, failed: boolean, answer?: string): Promise<void> {
  process.stderr.write('OS Optics managed run: ' + JSON.stringify(await control.finish(failed, answer)) + '\n')
}

/** Leave after a managed run even if a provider still holds a process or a timer. The launcher itself only waits. */
function leaveSoon(code: number): void {
  setTimeout(() => { process.exit(code) }, LEAVE_AFTER_MS).unref()
}

async function run(ctx: Context): Promise<number> {
  const managed = readManagedRun(process.env)
  if (managed && ctx.headlessStartup.sessionId !== undefined) {
    throw new RunControlError('RESUME_UNSUPPORTED', 'a managed run starts a new session')
  }
  const trial = installRuntime(ctx as unknown as RuntimeContext, undefined, managed?.trial)
  const farema = (trial?.effective.team_arch ?? 'farema') === 'farema'
  // Every agent of a managed run has the same preset, whatever the organization. The controller adds the team tools.
  const mode = farema && !managed ? modeNow(process.env).mode : 'user-directed'
  installTeamMode(ctx as unknown as PolicyHostContext, () => mode)
  await ctx.get('loader')?.await()
  for (const service of ['systemPrompt', 'shellEnv', 'tools'] as const) {
    if (!ctx.get(service)) throw new Error('Missing OS Optics runtime service: ' + service)
  }
  const control = managed && await installRunControl(ctx, managed)
  // Plugins that connect to the run's service load now. A missing one is refused before the first model call.
  if (control) await ctx.get('loader')?.await()
  const { task, permissionMode, approvalPolicy, additionalWritableRoots } = ctx.headlessStartup
  if (permissionMode !== undefined) ctx.permissionPresets.resolve(permissionMode)
  if (additionalWritableRoots?.some(root => !ctx.get('sandboxPolicy')?.additionalWritableRoots?.includes(root))) {
    throw new Error('Unrecognized --add-dir grant')
  }
  const prompt = task === undefined || task === '-' ? await readText(process.stdin) : task
  if (!prompt.trim()) throw new Error('A task is required')
  const preset = mode === 'autonomous' ? LEAD_PRESET : 'standard'
  const cwd = ctx.fs.processPath(await ctx.fs.resolve('.'))
  const history = readHistory(process.env, managed !== undefined, cwd, prompt, ctx.agentDefaultModel.currentSelection())
  const agent = await openRoot(ctx, { v: 1, preset, sha256: trial?.sha256 ?? null }, cwd, history)
  await agent.whenIdle()
  if (!ctx.headlessStartup.sessionId && preset === LEAD_PRESET && !ctx.agentTeams.isEnabled(agent)) {
    throw new Error('OS Optics lead started without the shared team board')
  }
  if (permissionMode !== undefined) ctx.permissionPresets.set(agent.session, permissionMode)
  if (approvalPolicy !== undefined && ctx.approval.overrideOf(agent.session) !== approvalPolicy) {
    setApprovalPolicy(agent.session, approvalPolicy)
  }
  await control?.prepare(agent, prompt)
  return drive(ctx, agent, cwd, prompt, control, history)
}

export function apply(ctx: Context): void {
  const exit = ctx.get('appExit')
  if (!exit) throw new Error('OS Optics headless requires the DSH launcher')
  const json = ctx.headlessStartup.json
  const managed = process.env[RUN_ENV] !== undefined
  void run(ctx).then((code) => {
    if (managed) leaveSoon(code)
    exit(code)
  }, (error: unknown) => {
    const message = error instanceof Error ? error.message : String(error)
    if (json) process.stdout.write(boundJsonLine({ type: 'error', message }) + '\n')
    process.stderr.write('OS Optics: ' + message + '\n')
    if (managed) leaveSoon(1)
    exit(1)
  })
}
