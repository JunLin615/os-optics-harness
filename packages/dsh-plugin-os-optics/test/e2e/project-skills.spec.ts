/**
 * OS Optics project skills in the real, pinned runtime: the plugin's Host row registers the `.os-optics/skills`
 * provider; a private skill is listed under its own name, never in place of a shared, user-level or official skill
 * of the same name; and one project's private skills stay out of another project.
 */
import { expect, test } from '@playwright/test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { startRuntime, type Runtime } from './support.ts'

type SkillRow = { name: string; description: string; path?: string }
type WithExtras = Runtime & {
  readonly dshHome: string
  addWorkspace(options: { name: string }): Promise<{ path: string; workspaceId: string }>
}

let rt: WithExtras
test.beforeAll(async () => { rt = await startRuntime('project-skills') as WithExtras })
test.afterAll(async () => { await rt?.stop() })

function skill(dir: string, name: string, description: string): void {
  mkdirSync(join(dir, name), { recursive: true })
  writeFileSync(join(dir, name, 'SKILL.md'), `---\nname: ${name}\ndescription: ${description}\n---\n\nBody of ${name}.\n`)
}

async function skillsOf(workspaceId: string): Promise<SkillRow[]> {
  const { sessionId } = await rt.api('session', 'create', { workspaceId })
  const listed = await rt.api('skills', 'list', { sessionId })
  return listed.skills as SkillRow[]
}

test('the plugin activates in the runtime: every composition entry imports', async () => {
  expect(rt.dshLog()).not.toMatch(/did not activate|failed to import/)
})

test('.os-optics/skills adds skills under unused names, stays in its project, and picks up a skill added later', async () => {
  // Each workspace is its own project for both providers (the runtime root sits inside this repository's checkout).
  const a = rt.workspace
  mkdirSync(join(a, '.git'), { recursive: true })
  mkdirSync(join(a, '.os-optics'), { recursive: true })
  // A built-in skill of the pinned runtime, read from the runtime itself before any project or user skill exists
  // (built-in names change between runtime versions; observed on 0.2.2-rc.5: `office-docx`, on 0.3.0-rc.2: `office`).
  const builtins = (await skillsOf(rt.registration.workspace.workspaceId)).sort((x, y) => x.name.localeCompare(y.name))
  expect(builtins.length, 'the pinned runtime lists at least one built-in skill').toBeGreaterThan(0)
  const builtin = builtins[0]!
  skill(join(a, '.os-optics', 'skills'), 'oso-private', 'private copy in .os-optics')
  skill(join(a, '.agents', 'skills'), 'oso-private', 'shared copy in .agents')
  skill(join(a, '.dsh', 'skills'), 'oso-private', 'shared copy in .dsh')
  skill(join(a, '.agents', 'skills'), 'shared-only', 'only in the shared folder')
  skill(join(a, '.os-optics', 'skills'), 'oso-only', 'only in .os-optics')
  skill(join(rt.dshHome, 'skills'), 'oso-private', 'user-level copy')
  skill(join(rt.dshHome, 'skills'), 'oso-user', 'user-level skill')
  skill(join(a, '.os-optics', 'skills'), 'oso-user', 'private attempt to replace a user-level skill')
  skill(join(a, '.os-optics', 'skills'), builtin.name, 'private attempt to replace a built-in skill')

  const inA = await skillsOf(rt.registration.workspace.workspaceId)
  const byName = new Map(inA.map((s) => [s.name, s]))
  expect(byName.get('oso-only')?.description).toBe('only in .os-optics')
  expect(byName.get('oso-only')?.path).toContain(join('.os-optics', 'skills', 'oso-only'))
  expect(byName.get('oso-private')?.description, 'the shared project folder comes first').toBe('shared copy in .dsh')
  expect(byName.get('shared-only')?.description).toBe('only in the shared folder')
  expect(byName.get('oso-user')?.description, 'a user-level skill is not replaced').toBe('user-level skill')
  expect(byName.get(builtin.name)?.description, `the built-in skill ${builtin.name} of the Host layer is not replaced`)
    .toBe(builtin.description)

  const b = await rt.addWorkspace({ name: 'project-b' })
  mkdirSync(join(b.path, '.git'), { recursive: true })
  mkdirSync(join(b.path, '.os-optics'), { recursive: true })
  const inB = await skillsOf(b.workspaceId)
  const names = inB.map((s) => s.name)
  expect(names).not.toContain('shared-only')
  expect(names, 'project A private skills stay out of project B').not.toContain('oso-only')
  expect(names).toContain('oso-user')
  expect(inB.find((s) => s.name === 'oso-private')?.description).toBe('user-level copy')

  skill(join(b.path, '.os-optics', 'skills'), 'late-skill', 'added after the first lookup')
  await expect.poll(async () => (await skillsOf(b.workspaceId)).map((s) => s.name), { timeout: 15_000 })
    .toContain('late-skill')
  expect((await skillsOf(rt.registration.workspace.workspaceId)).map((s) => s.name)).not.toContain('late-skill')
})
