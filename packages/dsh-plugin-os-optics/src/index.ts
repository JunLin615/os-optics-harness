/**
 * Host half of the OS Optics workbench plugin.
 *
 * Its Loader row makes the client-modules registry publish the browser bundle at `./client`. On the Host it adds
 * the OS Optics project skill provider (`project-skills.ts`), which lists the skills a project keeps private to
 * OS Optics in `<project>/.os-optics/skills`, and the user's design mode (`design-mode.ts`): the volatile
 * `designMode` field the workbench header edits, kept in step with `os-optics-kit mode` and the default preset.
 * While that mode is autonomous, the runtime guard (`autonomy-guard.ts`) denies the blocking question tool to every
 * agent, so no design waits on a human answer; the user can still send instructions at any time. The workbench's
 * "Test connection" runs on the Host (`connection-test.ts`), where the route's stored key lives, behind one exact
 * route on the runtime's authenticated `/api` channel. Beside it: "Use for new chats" (`default-model.ts`) and the
 * in-app import of an older OS Optics folder (`import-routes.ts`: request, status, continuation, undo).
 * Every model shell call carries host-attested identity (`identity-env.ts`: `DSH_OSO_*`, which the Kit stamps on its
 * team record), and the team observer (`team-observer.ts`) gives the lead one organisation checkpoint and one
 * delivery review check, keeps a Kit task or review to a single helper, and keeps reviews independent.
 */
import z from '@deepseek-ai/schemastery'
import { ProjectSkillProvider, type Control, type Logger } from './project-skills.ts'
import {
  DesignModeSync, type SyncState, MODES, normalizeMode, readSettings, settingsPath, writeSettings, LEAD_PRESET,
  type DesignMode,
} from './design-mode.ts'
import { installAutonomyGuard, modeInForce, type GuardContext } from './autonomy-guard.ts'
import { installIdentityEnv, type IdentityContext } from './identity-env.ts'
import { installTeamObserver, type ObserverContext } from './team-observer.ts'
import { installConnectionTest, type ConnectionHostContext } from './connection-test.ts'
import { RecentPasses, installDefaultModel, type DefaultModelHostContext } from './default-model.ts'
import { installImport, type ImportHostContext } from './import-routes.ts'
import { installProductInfo, type ProductInfoHostContext } from './product-info.ts'

export const name = 'os-optics-workbench'
export const inject = ['skills']

/** The setting the workbench header edits; saved in the profile without a remount. */
export const Config = z.object({
  designMode: z.union(MODES.map(mode => z.const(mode))).volatile()
    .description('Design mode: autonomous (default) or user-directed.'),
})

/** Registry row whose volatile `selectedDefault` is the user's default preset for new sessions. */
const REGISTRY_ENTRY = 'agent-preset-registry'
/** How often the Kit settings file is checked for changes made by `os-optics-kit mode`. */
const FILE_POLL_MS = 1000

interface Volatile<T> { get(): T }

export interface HostConfig {
  readonly designMode: Volatile<DesignMode | undefined>
}

interface SkillsService {
  registerProvider(factory: (control: Control) => ProjectSkillProvider): unknown
}

interface SettingsDescriptor {
  ns: string
  schema: unknown
  value: unknown
}

interface SettingsService {
  configure(presentation: { auto?: boolean }, owner?: unknown): () => void
  describe(): SettingsDescriptor[]
  update(ns: string, patch: object): Promise<void>
  mutate(ns: string, ops: readonly ({ op: 'set'; path: readonly string[]; value: unknown }
                                   | { op: 'unset'; path: readonly string[] })[]): Promise<void>
}

interface AgentPresetsService {
  list(): Promise<{ id: string; broken?: unknown }[]>
}

interface HostContext {
  readonly skills: SkillsService
  readonly logger: Logger & { warn(message: string, ...args: unknown[]): void }
  on(event: 'fs/observed', listener: (target: { displayPath?: string }, observation: unknown,
                                      actor: { name?: unknown } | undefined) => void): unknown
  on(event: 'loader/volatile-update', listener: () => void): unknown
  readonly fiber: unknown
  inject(names: string[], callback: (ctx: HostContext & { settings: SettingsService;
                                                          agentPresets: AgentPresetsService }) => void): unknown
  effect(execute: () => () => void): unknown
}

/** Whether a settings descriptor is this plugin's (its form has `designMode`). */
function ownsDesignMode(descriptor: SettingsDescriptor): boolean {
  const dict = (descriptor.schema as { dict?: Record<string, unknown> } | undefined)?.dict
  return dict !== undefined && Object.hasOwn(dict, 'designMode')
}

export function apply(ctx: HostContext, config: HostConfig): void {
  let provider: ProjectSkillProvider | undefined
  let designMode: DesignModeSync | undefined
  // What a stopped sync knew (the services restarted): the next sync carries on from it.
  let carried: SyncState | undefined
  // Volatile commits are dispatched to this plugin's own fiber.
  ctx.on('loader/volatile-update', () => { void designMode?.sync() })
  ctx.skills.registerProvider((control) => {
    provider = new ProjectSkillProvider(ctx.logger, control)
    return provider
  })
  // "Use for new chats" (Start view) sets the default model only after Test connection passed for it here.
  const passes = new RecentPasses()
  installConnectionTest(ctx as unknown as ConnectionHostContext, process.env, (result) => { passes.record(result) })
  installDefaultModel(ctx as unknown as DefaultModelHostContext, passes)
  // In-app import of an older OS Optics folder: request, status, continuation of older conversations, undo.
  installImport(ctx as unknown as ImportHostContext, process.env)
  // Product identity (name, version, runtime, default workspace) for the client's brand surfaces.
  installProductInfo(ctx as unknown as ProductInfoHostContext, process.env)
  installAutonomyGuard(ctx as unknown as GuardContext, {
    synced: () => designMode?.current,
    saved: () => normalizeMode(config.designMode.get()),
  })
  // Team observer and host identity (TEAM). Integrator: `modeInForce` becomes POL's `currentMode()`.
  const team = installTeamObserver(ctx as unknown as ObserverContext, {
    modeInForce: () => modeInForce({ synced: () => designMode?.current, saved: () => normalizeMode(config.designMode.get()) }),
  })
  installIdentityEnv(ctx as unknown as IdentityContext, { reviewExpected: root => team.reviewExpected(root) })
  ctx.on('fs/observed', (target, _observation, actor) => {
    const tool = actor !== undefined && 'name' in actor ? actor.name : undefined
    if ((tool === 'write' || tool === 'edit') && typeof target?.displayPath === 'string') {
      provider?.observeMutation(target.displayPath)
    }
  })

  ctx.inject(['settings', 'agentPresets'], (child) => {
    // The header is the place to change it; keep the generated Settings page from showing a bare field.
    child.effect(() => child.settings.configure({ auto: false }, ctx.fiber))
    const path = settingsPath()
    // This plugin's own settings row: its Loader entry id, else (older loaders) the row whose form has designMode.
    const entryId = (ctx.fiber as { entry?: { options?: { id?: unknown } } } | undefined)?.entry?.options?.id
    const own = (): string | undefined => typeof entryId === 'string'
      ? entryId
      : child.settings.describe().find(ownsDesignMode)?.ns
    const sync = new DesignModeSync({
      readVolatile: () => normalizeMode(config.designMode.get()),
      writeVolatile: async (mode) => {
        const ns = own()
        if (ns !== undefined) await child.settings.update(ns, { designMode: mode })
      },
      readFile: () => readSettings(path),
      writeFile: mode => writeSettings(path, mode),
      selectedDefault: () => {
        const registry = child.settings.describe().find(row => row.ns === REGISTRY_ENTRY)
        if (registry === undefined) return null
        const value = (registry.value as { selectedDefault?: unknown } | undefined)?.selectedDefault
        return typeof value === 'string' ? value : undefined
      },
      setDefault: change => child.settings.mutate(REGISTRY_ENTRY, 'set' in change
        ? [{ op: 'set', path: ['selectedDefault'], value: change.set }]
        : [{ op: 'unset', path: ['selectedDefault'] }]),
      leadAvailable: async () => (await child.agentPresets.list())
        .some(preset => preset.id === LEAD_PRESET && preset.broken === undefined),
      warn: (message, ...args) => ctx.logger.warn(message, ...args),
    }, carried)
    carried = undefined
    designMode = sync
    void sync.sync()
    child.effect(() => {
      const timer = setInterval(() => { void sync.poll() }, FILE_POLL_MS)
      timer.unref?.()
      return () => {
        clearInterval(timer)
        sync.dispose()
        carried = sync.state
        if (designMode === sync) designMode = undefined
      }
    })
  })
}
