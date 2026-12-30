/** OS Optics runtime for all front ends. Requires no browser, settings UI or HTTP connection. */
import { installTeamResources } from './team-resources.ts'
import { ProjectSkillProvider, type Control, type Logger } from './project-skills.ts'
import { installTrial, installTrialEnv, readTrial, type Trial } from './farema.ts'
import { currentMode } from './policy.ts'
import { installAutonomyGuard, policySources, type GuardContext } from './autonomy-guard.ts'
import { installIdentityEnv, type IdentityContext } from './identity-env.ts'
import { installTeamObserver, kitProcessEnv, resolveKitCommand, runKitProcess, type ObserverContext } from './team-observer.ts'
import { designBindings, installDesignBinding, type DesignBindingHostContext, type KitHeadRunner, type KitHostRunner } from './design-binding.ts'
import { installProgressUpdates, type ProgressHostContext } from './progress-updates.ts'
import { installWindowsShellNote } from './windows-shell-note.ts'
import { installSharedMemory, type SharedMemoryContext } from './shared-memory.ts'
import { installModelContext, type ModelContextHost } from './model-context.ts'
import { installInstructionsOnce, type InstructionsContext } from './instructions-once.ts'
import { installModelPatience, type PatienceContext } from './model-patience.ts'
import { installWeakModel, type WeakModelHost } from './weak-model.ts'
import { installUnattendedRefusal, type RefusalContext } from './unattended-refusal.ts'

interface SkillsService {
  registerProvider(factory: (control: Control) => ProjectSkillProvider): unknown
}

export interface RuntimeContext {
  readonly skills: SkillsService
  readonly logger: Logger & { warn(message: string, ...args: unknown[]): void }
  on(event: 'fs/observed', listener: (target: { displayPath?: string }, observation: unknown,
                                      actor: { name?: unknown } | undefined) => void): unknown
  inject(names: string[], callback: (ctx: {
    agentPresets: { composedPreset(ctx: unknown): string | undefined }
    effect(execute: () => () => void): unknown
  }) => void): unknown
}

/** `os-optics-kit node log HEAD` in a workspace, through the same Kit the team observer runs (never a shell). */
function kitNodeLog(hostEnv: NodeJS.ProcessEnv): KitHeadRunner {
  return async (workspace, env) => {
    const command = await resolveKitCommand({ env: hostEnv })
    if ('missing' in command) return { exit: 'KIT_NOT_FOUND', stdout: '' }
    const done = await runKitProcess(command.file, [...command.args, 'node', 'log', 'HEAD', '--workspace', workspace],
      { cwd: workspace, env: kitProcessEnv(env, command) })
    return { exit: done.exit, stdout: done.stdout }
  }
}

/** One Kit command in a workspace, through the same Kit the team observer runs (never a shell). */
function kitHost(hostEnv: NodeJS.ProcessEnv): KitHostRunner {
  return async (args, workspace, env) => {
    const command = await resolveKitCommand({ env: hostEnv })
    if ('missing' in command) return { exit: 'KIT_NOT_FOUND', stdout: '', stderr: '' }
    return runKitProcess(command.file, [...command.args, ...args], { cwd: workspace, env: kitProcessEnv(env, command) })
  }
}

/**
 * @param managed - the trial of a managed run (`team-control/`). Its controller owns every role right, question and review,
 *   so the prompt of the trial, the question guard and the team observer stay out.
 */
export function installRuntime(ctx: RuntimeContext, isStopped: (root: string) => boolean = () => false, managed?: Trial) {
  const trial = managed ?? readTrial(process.env)
  if (managed) installTrialEnv(ctx as unknown as IdentityContext, managed)
  else if (trial) installTrial(ctx as unknown as ProgressHostContext & IdentityContext, trial)
  let provider: ProjectSkillProvider | undefined
  if (trial?.effective.method_inheritance !== false) {
    ctx.skills.registerProvider((control) => {
      provider = new ProjectSkillProvider(ctx.logger, control)
      return provider
    })
  }
  let presets: { composedPreset(ctx: unknown): string | undefined } | undefined
  if (!managed) {
    installAutonomyGuard(ctx as unknown as GuardContext, policySources(process.env, (agent) => {
      const agentCtx = (agent as { ctx?: unknown }).ctx
      return agentCtx === undefined ? undefined : presets?.composedPreset(agentCtx)
    }))
  }
  // Model-written progress updates for the lead and standard agents (backport of DSH progress-updates).
  installProgressUpdates(ctx as unknown as ProgressHostContext)
  // On Windows: what the agent's PowerShell does to files and output.
  installWindowsShellNote(ctx as unknown as ProgressHostContext)
  // On Linux under the Landlock sandbox: /dev/shm for the semaphores of Python's multiprocessing (Kit studies with workers).
  installSharedMemory(ctx as unknown as SharedMemoryContext)
  // What an agent reads when the sandbox blocked it and nobody can approve more.
  installUnattendedRefusal(ctx as unknown as RefusalContext)
  // Work that is going on waits for a model that is away. An experiment keeps the runtime's own rule, and a managed run its own.
  if (!trial) {
    installTeamResources(ctx as unknown as Parameters<typeof installTeamResources>[0])
    // A long conversation with a model that has a short context. An experiment stays comparable with earlier runs without it.
    installModelContext(ctx as unknown as ModelContextHost)
    installModelPatience(ctx as unknown as PatienceContext)
    // A model that loops, or whose answer does nothing, ends its turn with the cause.
    installWeakModel(ctx as unknown as WeakModelHost)
  }
  // The requirement binding: each conversation writes one solution of one registered requirement (`requirement` tool,
  // route, the choice or the automatic registration before the first write); its shell calls and the host's Kit calls
  // carry it (`DSH_OSO_DESIGN_*`) and run in its working folder (`working-directory/access`).
  installDesignBinding(ctx as unknown as DesignBindingHostContext, process.env, { kitLog: kitNodeLog(process.env), kit: kitHost(process.env) })
  // A conversation that goes on in its solution's folder does not get the workspace instructions a second time.
  installInstructionsOnce(ctx as unknown as InstructionsContext)
  // Team observer and host identity: the mode in force is the one policy's (env > Kit settings file > autonomous).
  // A design tree the user stopped gets no checkpoint, delivery check, corrective review or helper-failed notice.
  const team = managed ? { reviewExpected: () => false } : installTeamObserver(ctx as unknown as ObserverContext, {
    trial, modeInForce: () => currentMode(process.env), isStopped, bindings: designBindings,
  })
  installIdentityEnv(ctx as unknown as IdentityContext, { reviewExpected: root => team.reviewExpected(root) })
  ctx.on('fs/observed', (target, _observation, actor) => {
    const tool = actor !== undefined && 'name' in actor ? actor.name : undefined
    if ((tool === 'write' || tool === 'edit') && typeof target?.displayPath === 'string') {
      provider?.observeMutation(target.displayPath)
    }
  })

  ctx.inject(['agentPresets'], (child) => {
    presets = child.agentPresets
    child.effect(() => () => { if (presets === child.agentPresets) presets = undefined })
  })
  return trial
}
