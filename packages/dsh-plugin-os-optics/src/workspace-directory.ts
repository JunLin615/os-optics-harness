/**
 * The folder of a runtime workspace. Since DSH 0.4.0 a workspace owns an environment instead of a directory
 * (`Workspace.path` is gone, upgrade guide v0.4.0-alpha.1 "workspace-environment"): its folder is the main directory
 * of its default environment, which `workspaceRegistry.environments.mainDirectory` reads. The wire value
 * `WorkspaceView.path` keeps its name and carries the same folder.
 */

/** A workspace as `workspaceRegistry.get`, `list` and `resolveByPath` give it (the fields read here). */
export interface RegistryWorkspace {
  readonly id: string
  readonly defaultEnvironmentId: string
}

/** `workspaceRegistry.environments` (the one method read here). */
export interface EnvironmentsFace {
  /** @throws when no environment has the id. */
  mainDirectory(id: string): string
}

/**
 * @returns the workspace's folder, or undefined when its environment cannot be read (a record being removed).
 */
export function workspaceDirectory(environments: EnvironmentsFace | undefined, workspace: RegistryWorkspace | undefined): string | undefined {
  if (workspace === undefined || environments === undefined || typeof workspace.defaultEnvironmentId !== 'string') return undefined
  try {
    const directory = environments.mainDirectory(workspace.defaultEnvironmentId)
    return typeof directory === 'string' ? directory : undefined
  } catch {
    return undefined
  }
}
