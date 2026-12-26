/**
 * POSIX shared memory for the agent's shell under the Landlock sandbox (os-optics-harness#160).
 *
 * On Linux the runtime confines the agent's shell with bubblewrap, or with its Landlock launcher where bubblewrap cannot
 * start (stock Ubuntu 23.10 and later restrict unprivileged user namespaces). bubblewrap gives the shell a fresh `/dev`
 * with a writable `/dev/shm`. The pinned `@deepseek-ai/dsh-sandbox-local` Landlock profile (`landlockProfileArgs`) grants
 * read-write only to `/dev/null`, `/tmp` and the workspace-write roots, so Python's `multiprocessing` cannot create its
 * semaphores (`SemLock` in `/dev/shm`) and a Kit study with `--workers 2` fails there.
 *
 * The runtime's supported hook for an extra writable directory is the sandbox policy's per-Session grant
 * (`ctx.sandboxPolicy.registerWritableRoot`), the same one the design binding uses for a helper's workspace. This module
 * registers `/dev/shm` once per live Session, before its first step (so the policy the model reads in that step's runtime
 * context already lists it, and does not change in the middle of a turn), and only when the runtime's sandbox provider
 * runs the Landlock launcher:
 *
 * - bubblewrap is left as it was: the grant would bind the host's `/dev/shm` over the fresh one (`--bind`), so it is
 *   never made while bubblewrap confines the shell;
 * - Windows and macOS are untouched (Linux only);
 * - an operator-configured runner (`sandbox-local.runnerCommand`) gets nothing: the provider does not name it;
 * - a `/dev/shm` that is missing, not a directory or a symlink is not granted (the runtime refuses such grants).
 *
 * The grant is the policy's, so the file tools may also write under `/dev/shm`, and the model's policy context lists it
 * as an additional writable directory. Only the shell needs it; the narrower change, `/dev/shm` beside `/dev/null` in
 * the Landlock profile itself, belongs upstream (see the package README, "Sandbox: /dev/shm under Landlock").
 */
import { realpathSync, statSync } from 'node:fs'

export const SHARED_MEMORY = '/dev/shm'

/** The sandbox provider (`ctx.sandbox`, dsh-sandbox-local), the part used here. */
export interface SandboxProviderLike {
  describe?(signal?: AbortSignal): Promise<{ runner?: string } | undefined>
  /**
   * The local provider's cached chain walk (bwrap, then Landlock on Linux). `describe()` answers nothing for a chain of
   * two until the first confined call made this choice, so it is made here, once, as that call would make it.
   */
  selectRunner?(mode: string): unknown
}

/** The sandbox-policy service (`ctx.sandboxPolicy`, dsh-sandbox-policy), the part used here. */
export interface SandboxPolicyLike {
  registerWritableRoot?(session: unknown, directory: string): () => void
}

interface StepPayload { readonly agent?: { readonly id?: string; readonly session?: unknown } }

export interface SharedMemoryContext {
  get(name: string): unknown
  readonly logger?: { warn(message: string, ...args: unknown[]): void }
  on(event: 'agent/pre-step', listener: (payload: StepPayload, next: () => Promise<unknown>) => Promise<unknown>,
     options?: { prepend?: boolean }): unknown
}

/** Whether `directory` is a physical directory (no symlink on the way), as the runtime requires of a grant. */
export function physicalDirectory(directory: string): boolean {
  try {
    return realpathSync.native(directory) === directory && statSync(directory).isDirectory()
  } catch {
    return false
  }
}

/**
 * Whether the provider confines processes with the Landlock launcher: `undefined` while that cannot be told yet.
 * A provider without a runner chain (an operator-configured runner, another backend) answers `false`.
 */
export async function landlockRunner(sandbox: SandboxProviderLike | undefined): Promise<boolean | undefined> {
  if (typeof sandbox?.describe !== 'function') return false
  let described = await sandbox.describe()
  if (described === undefined && typeof sandbox.selectRunner === 'function') {
    try {
      sandbox.selectRunner('workspace-write')
    } catch {
      return false // No usable runner: the confined call fails closed by itself.
    }
    described = await sandbox.describe()
  }
  if (described === undefined) return typeof sandbox.selectRunner === 'function' ? false : undefined
  return described.runner === 'landlock'
}

export interface SharedMemoryOptions {
  readonly platform?: NodeJS.Platform
  readonly directory?: string
  readonly isDirectory?: (directory: string) => boolean
}

/**
 * Register the grant on `ctx`: a prepended `agent/pre-step` listener that grants `/dev/shm` to each live Session once, before
 * the step's runtime context is assembled. The provider's runner choice (its one-time functional probes) is then made at the
 * first step of the process instead of at its first confined call.
 */
export function installSharedMemory(ctx: SharedMemoryContext, options: SharedMemoryOptions = {}): void {
  if ((options.platform ?? process.platform) !== 'linux') return
  const directory = options.directory ?? SHARED_MEMORY
  const service = <T>(name: string): T | undefined => { try { return ctx.get(name) as T | undefined } catch { return undefined } }
  let landlock: boolean | undefined
  let warned = false
  const granted = new WeakSet<object>()
  ctx.on('agent/pre-step', async (payload, next) => {
    const session = payload.agent?.session
    if (landlock === false || typeof session !== 'object' || session === null || granted.has(session)) return next()
    try {
      landlock ??= await landlockRunner(service<SandboxProviderLike>('sandbox'))
    } catch (error) {
      landlock = false
      ctx.logger?.warn(`os-optics: could not tell the agent's shell sandbox, so ${directory} stays as the runtime grants it: ${errorText(error)}`)
    }
    const policy = service<SandboxPolicyLike>('sandboxPolicy')
    if (landlock !== true || typeof policy?.registerWritableRoot !== 'function') return next()
    granted.add(session)
    if (!(options.isDirectory ?? physicalDirectory)(directory)) {
      if (!warned) ctx.logger?.warn(`os-optics: ${directory} is not a directory here; worker processes in the agent's shell may fail under Landlock`)
      warned = true
      return next()
    }
    try {
      policy.registerWritableRoot(session, directory)
    } catch (error) {
      ctx.logger?.warn(`os-optics: could not grant ${directory} to ${payload.agent?.id ?? 'an agent'}: ${errorText(error)}`)
    }
    return next()
  }, { prepend: true })
}

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error))
