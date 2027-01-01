/**
 * Stand-ins for the runtime's workspace registry (DSH 0.4.0): a workspace names its default environment, whose main
 * directory is the workspace's folder. Here the environment id is `env:<folder>`, so a double needs no table.
 */
export interface TestWorkspace { readonly id: string; readonly defaultEnvironmentId: string }

/** A workspace record whose folder is `path`. */
export function workspace(id: string, path: string): TestWorkspace {
  return { id, defaultEnvironmentId: `env:${path}` }
}

/** `workspaceRegistry.environments` for records made by {@link workspace}. */
export const environments = {
  mainDirectory(id: string): string {
    if (!id.startsWith('env:')) throw new Error(`no environment ${id}`)
    return id.slice('env:'.length)
  },
}

/** The folder of a record made by {@link workspace}. */
export function folderOf(record: TestWorkspace): string {
  return environments.mainDirectory(record.defaultEnvironmentId)
}
