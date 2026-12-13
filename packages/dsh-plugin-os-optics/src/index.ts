/**
 * Host half of the OS Optics workbench plugin.
 *
 * Its Loader row makes the client-modules registry publish the browser bundle at `./client`. On the Host it adds
 * one thing: the OS Optics project skill provider (`project-skills.ts`), which lists the skills a project keeps
 * private to OS Optics in `<project>/.os-optics/skills`.
 */
import { ProjectSkillProvider, type Control, type Logger } from './project-skills.ts'

export const name = 'os-optics-workbench'
export const inject = ['skills']

interface SkillsService {
  registerProvider(factory: (control: Control) => ProjectSkillProvider): unknown
}

interface HostContext {
  readonly skills: SkillsService
  readonly logger: Logger
  on(event: 'fs/observed', listener: (target: { displayPath?: string }, observation: unknown,
                                      actor: { name?: unknown } | undefined) => void): unknown
}

export function apply(ctx: HostContext): void {
  let provider: ProjectSkillProvider | undefined
  ctx.skills.registerProvider((control) => {
    provider = new ProjectSkillProvider(ctx.logger, control)
    return provider
  })
  ctx.on('fs/observed', (target, _observation, actor) => {
    const tool = actor !== undefined && 'name' in actor ? actor.name : undefined
    if ((tool === 'write' || tool === 'edit') && typeof target?.displayPath === 'string') {
      provider?.observeMutation(target.displayPath)
    }
  })
}
