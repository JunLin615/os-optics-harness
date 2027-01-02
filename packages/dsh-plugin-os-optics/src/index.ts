/** Workbench-only routes, settings and controls around the shared optical design runtime. */
import z from '@deepseek-ai/schemastery'
import { designBindings, workspaceLost } from './design-binding.ts'
import { installRuntime, type RuntimeContext } from './runtime.ts'
import { installMemory, type MemoryHostContext } from './memory.ts'
import { MODES } from './policy.ts'
import { installPolicy, type PolicyHostContext } from './policy-host.ts'
import { installRunPublish, type RunPublishContext } from './run-publish.ts'
import { installConnectionTest, type ConnectionHostContext } from './connection-test.ts'
import { RecentPasses, installDefaultModel, type DefaultModelHostContext } from './default-model.ts'
import { installImport, type ImportHostContext } from './import-routes.ts'
import { installProductInfo, type ProductInfoHostContext } from './product-info.ts'
import { installDesignStop, isDesignStopped, type DesignStopHostContext } from './design-stop.ts'
import { installRunOutcome, type RunOutcomeHostContext } from './run-outcome.ts'
import { FAREMA_ENV, readTrial } from './farema.ts'
import { RUN_ENV } from './team-control/contract.ts'
import { installWorkspaceViewer, type WorkspaceViewerHostContext } from './workspace-viewer.ts'
import { installRecompute, type RecomputeHostContext } from './recompute.ts'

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

type HostContext = {
  readonly fiber: unknown
  get(name: 'appExit'): ((code: number) => void) | undefined
  inject(names: string[], callback: (ctx: {
    settings: { configure(presentation: { auto?: boolean }, owner?: unknown): () => void }
    effect(execute: () => () => void): unknown
  }) => void): unknown
} & RuntimeContext

export function apply(ctx: HostContext, config: HostConfig): void {
  if (process.env[RUN_ENV] !== undefined) {
    // Only the command line enforces a managed run. Going on here would silently ignore the policy the host asked for.
    process.stderr.write(`OS Optics: ${RUN_ENV} needs the command-line runner (--headless). The workbench does not start with it.\n`)
    ctx.get('appExit')?.(1)
    throw new Error(`${RUN_ENV} is not supported in the workbench`)
  }
  // A plugin load error alone leaves dsh web accepting tasks without the OS Optics guards.
  // Validate before registering anything and ask the launcher to stop, as for a managed run.
  try { readTrial(process.env) } catch (error) {
    process.stderr.write(`OS Optics: invalid ${FAREMA_ENV}. The workbench does not start with this assignment.\n`)
    ctx.get('appExit')?.(1)
    throw error
  }
  // "Use for new chats" (Start view) sets the default model only after Test connection passed for it here.
  const passes = new RecentPasses()
  installConnectionTest(ctx as unknown as ConnectionHostContext, process.env, (result) => { passes.record(result) })
  installDefaultModel(ctx as unknown as DefaultModelHostContext, passes)
  // In-app import of an older OS Optics folder: request, status, continuation of older conversations, undo.
  installImport(ctx as unknown as ImportHostContext, process.env, designBindings)
  // Product identity (name, version, runtime, default workspace) for the client's brand surfaces.
  installProductInfo(ctx as unknown as ProductInfoHostContext, process.env)
  // The system's memory, for the workbench's low-memory notice.
  installMemory(ctx as unknown as MemoryHostContext)
  // Project Viewers: the projects workbench windows show, listed for the OS Optics launcher (workspace-viewer.ts).
  installWorkspaceViewer(ctx as unknown as WorkspaceViewerHostContext, process.env, workspace => workspaceLost(designBindings, workspace))
  // The Live page's "Recompute in the app": the bundled Kit's `live run`, after the user confirmed it (recompute.ts).
  installRecompute(ctx as unknown as RecomputeHostContext, process.env)
  // The one OS Optics policy: design-mode route, default preset, Agent Teams mode for new Autonomous lead sessions.
  installPolicy(ctx as unknown as PolicyHostContext, config, process.env)
  // "Stop all work in this conversation": stop a conversation's lead and every helper it still runs, and hold late
  // wakes until the user writes again (`isDesignStopped` is the record the team observer reads).
  installDesignStop(ctx as unknown as DesignStopHostContext)
  // How each conversation's work ended, for the run status of a reopened conversation.
  installRunOutcome(ctx as unknown as RunOutcomeHostContext)
  // An ordinary successful Engine run (`os-optics project run --out-dir D`) is shown in the conversation's Viewer:
  // the Kit publishes it once, bound to the conversation's design (`python -m os_optics_kit.live.adopt`). Installed
  // before the design binding, so its pre-execute listener is outside the gate's: it captures a call after every gate
  // decided (`await next()` first), when a registration of that very call is already visible.
  installRunPublish(ctx as unknown as RunPublishContext, { bindings: designBindings })
  installRuntime(ctx, isDesignStopped)

  ctx.inject(['settings'], (child) => {
    // The header is the place to change the design mode; keep the generated Settings page from showing bare fields.
    child.effect(() => child.settings.configure({ auto: false }, ctx.fiber))
  })
}
