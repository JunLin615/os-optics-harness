/**
 * Host half of the OS Optics workbench plugin.
 *
 * Its Loader row makes the client-modules registry publish the browser bundle at `./client`. On the Host it adds
 * the OS Optics project skill provider (`project-skills.ts`), which lists the skills a project keeps private to
 * OS Optics in `<project>/.os-optics/skills`, and the one OS Optics policy (`policy.ts`, wired by `policy-host.ts`):
 * the user's design mode (stored only in the Kit settings file, read and written by the header through one route),
 * the default preset for new sessions, and Agent Teams mode for new Autonomous lead sessions. The policy's runtime
 * guard (`autonomy-guard.ts`) denies the blocking question tool to every agent while the mode is autonomous, so no
 * design waits on a human answer (the user can still send instructions at any time), and keeps staff off the shared
 * task board. The workbench's "Test connection" runs on the Host (`connection-test.ts`), where the route's stored
 * key lives, behind one exact route on the runtime's authenticated `/api` channel. Beside it: "Use for new chats"
 * (`default-model.ts`) and the in-app import of an older OS Optics folder (`import-routes.ts`: request, status,
 * continuation, undo). The agent the user talks to is asked for short progress updates while it works
 * (`progress-updates.ts`, a backport of DSH's own). Every model shell call carries host-attested identity
 * (`identity-env.ts`: `DSH_OSO_*`, which the Kit stamps on its team record), and the team observer
 * (`team-observer.ts`) gives the lead one organisation checkpoint and one delivery review check, starts one
 * independent review itself (through the Kit and the runtime's subagent service) when the lead ignores the checkpoint
 * and keeps working alone, keeps a Kit task or review to a single helper, and keeps reviews independent. "Stop whole
 * design" (`design-stop.ts`) stops a conversation's lead and every helper it still runs, without archive. Each
 * conversation writes one solution of one registered requirement at a time (`design-binding.ts`: the `requirement`
 * tool with its alias `design`, its route, the choice before the first write in a workspace that already has
 * requirements, and a new requirement registered automatically at the first write in one that has none), and every
 * command it runs carries that binding. The project
 * Viewers route (`workspace-viewer.ts`) lists the projects workbench windows show, for the OS Optics launcher to serve.
 */
import z from '@deepseek-ai/schemastery'
import { ProjectSkillProvider, type Control, type Logger } from './project-skills.ts'
import { installTrial, readTrial } from './farema.ts'
import { MODES, currentMode } from './policy.ts'
import { installPolicy, type PolicyHostContext } from './policy-host.ts'
import { installAutonomyGuard, policySources, type GuardContext } from './autonomy-guard.ts'
import { installIdentityEnv, type IdentityContext } from './identity-env.ts'
import { installTeamObserver, kitProcessEnv, resolveKitCommand, runKitProcess, type ObserverContext } from './team-observer.ts'
import { designBindings, installDesignBinding, type DesignBindingHostContext, type KitHeadRunner, type KitHostRunner } from './design-binding.ts'
import { installRunPublish, type RunPublishContext } from './run-publish.ts'
import { installConnectionTest, type ConnectionHostContext } from './connection-test.ts'
import { RecentPasses, installDefaultModel, type DefaultModelHostContext } from './default-model.ts'
import { installImport, type ImportHostContext } from './import-routes.ts'
import { installProductInfo, type ProductInfoHostContext } from './product-info.ts'
import { installProgressUpdates, type ProgressHostContext } from './progress-updates.ts'
import { installDesignStop, isDesignStopped, type DesignStopHostContext } from './design-stop.ts'
import { installWorkspaceViewer, type WorkspaceViewerHostContext } from './workspace-viewer.ts'

export const name = 'os-optics-workbench'
export const inject = ['skills']

/**
 * This plugin's own settings row (hidden: the header and the policy are its interface). `policyPreset` is the
 * policy's provenance marker for the default preset; `designMode` is the 0.3.0 profile mirror of the design mode,
 * deprecated: read once to move a User-Directed choice to the Kit settings file, then cleared.
 */
export const Config = z.object({
  designMode: z.union(MODES.map(mode => z.const(mode))).volatile()
    .description('Deprecated: the design mode lives in the OS Optics Kit settings file. Read once for migration.'),
  policyPreset: z.string().volatile()
    .description('The default preset the OS Optics policy last set for new sessions (its provenance marker).'),
})

interface Volatile<T> { get(): T }

export interface HostConfig {
  readonly designMode?: Volatile<unknown>
  readonly policyPreset?: Volatile<unknown>
}

interface SkillsService {
  registerProvider(factory: (control: Control) => ProjectSkillProvider): unknown
}

interface HostContext {
  readonly skills: SkillsService
  readonly logger: Logger & { warn(message: string, ...args: unknown[]): void }
  on(event: 'fs/observed', listener: (target: { displayPath?: string }, observation: unknown,
                                      actor: { name?: unknown } | undefined) => void): unknown
  readonly fiber: unknown
  inject(names: string[], callback: (ctx: HostContext & {
    settings: { configure(presentation: { auto?: boolean }, owner?: unknown): () => void }
    agentPresets: { composedPreset(ctx: unknown): string | undefined }
  }) => void): unknown
  effect(execute: () => () => void): unknown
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

export function apply(ctx: HostContext, config: HostConfig): void {
  const trial = readTrial(process.env)
  if (trial) installTrial(ctx as unknown as ProgressHostContext & IdentityContext, trial)
  let provider: ProjectSkillProvider | undefined
  if (trial?.effective.method_inheritance !== false) {
    ctx.skills.registerProvider((control) => {
      provider = new ProjectSkillProvider(ctx.logger, control)
      return provider
    })
  }
  // "Use for new chats" (Start view) sets the default model only after Test connection passed for it here.
  const passes = new RecentPasses()
  installConnectionTest(ctx as unknown as ConnectionHostContext, process.env, (result) => { passes.record(result) })
  installDefaultModel(ctx as unknown as DefaultModelHostContext, passes)
  // In-app import of an older OS Optics folder: request, status, continuation of older conversations, undo.
  installImport(ctx as unknown as ImportHostContext, process.env)
  // Product identity (name, version, runtime, default workspace) for the client's brand surfaces.
  installProductInfo(ctx as unknown as ProductInfoHostContext, process.env)
  // Project Viewers: the projects workbench windows show, listed for the OS Optics launcher (workspace-viewer.ts).
  installWorkspaceViewer(ctx as unknown as WorkspaceViewerHostContext, process.env)
  // The one OS Optics policy: design-mode route, default preset, Agent Teams mode for new Autonomous lead sessions.
  installPolicy(ctx as unknown as PolicyHostContext, config, process.env)
  let presets: { composedPreset(ctx: unknown): string | undefined } | undefined
  installAutonomyGuard(ctx as unknown as GuardContext, policySources(process.env, (agent) => {
    const agentCtx = (agent as { ctx?: unknown }).ctx
    return agentCtx === undefined ? undefined : presets?.composedPreset(agentCtx)
  }))
  // Model-written progress updates for the lead and standard agents (backport of DSH progress-updates).
  installProgressUpdates(ctx as unknown as ProgressHostContext)
  // "Stop all work in this conversation": stop a conversation's lead and every helper it still runs, and hold late
  // wakes until the user writes again (`isDesignStopped` is the record the team observer reads).
  installDesignStop(ctx as unknown as DesignStopHostContext)
  // An ordinary successful Engine run (`os-optics project run --out-dir D`) is shown in the conversation's Viewer:
  // the Kit publishes it once, bound to the conversation's design (`python -m os_optics_kit.live.adopt`). Installed
  // before the design binding, so its pre-execute listener is outside the gate's: it captures a call after every gate
  // decided (`await next()` first), when a registration of that very call is already visible.
  installRunPublish(ctx as unknown as RunPublishContext, { bindings: designBindings })
  // The requirement binding: each conversation writes one solution of one registered requirement (`requirement` tool,
  // route, the choice or the automatic registration before the first write); its shell calls and the host's Kit calls
  // carry it (`DSH_OSO_DESIGN_*`) and run in its working folder (`working-directory/access`).
  installDesignBinding(ctx as unknown as DesignBindingHostContext, process.env, { kitLog: kitNodeLog(process.env), kit: kitHost(process.env) })
  // Team observer and host identity: the mode in force is the one policy's (env > Kit settings file > autonomous).
  // A design tree the user stopped gets no checkpoint, delivery check, corrective review or helper-failed notice.
  const team = installTeamObserver(ctx as unknown as ObserverContext, {
    trial, modeInForce: () => currentMode(process.env), isStopped: isDesignStopped, bindings: designBindings,
  })
  installIdentityEnv(ctx as unknown as IdentityContext, { reviewExpected: root => team.reviewExpected(root) })
  ctx.on('fs/observed', (target, _observation, actor) => {
    const tool = actor !== undefined && 'name' in actor ? actor.name : undefined
    if ((tool === 'write' || tool === 'edit') && typeof target?.displayPath === 'string') {
      provider?.observeMutation(target.displayPath)
    }
  })

  ctx.inject(['settings', 'agentPresets'], (child) => {
    // The header is the place to change the design mode; keep the generated Settings page from showing bare fields.
    child.effect(() => child.settings.configure({ auto: false }, ctx.fiber))
    presets = child.agentPresets
    child.effect(() => () => { if (presets === child.agentPresets) presets = undefined })
  })
}
