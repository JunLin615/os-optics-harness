import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, symlinkSync } from 'node:fs'
import { BUNDLED_SKILL_RANK } from '@deepseek-ai/dsh-skill'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import {
  PROJECT_SKILL_RANK, PROJECT_SKILL_SOURCE, PROVIDER_NAME, ProjectSkillProvider, discover, findProjectRoot,
  folderSignature, parseFrontmatter, projectSkillRoot, shadowingRoots,
} from '../../src/project-skills.ts'
import { apply } from '../../src/index.ts'

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), 'oso-skills-'))
}

function skill(dir: string, name: string, description = `${name} skill`, extra = ''): void {
  mkdirSync(join(dir, name), { recursive: true })
  writeFileSync(join(dir, name, 'SKILL.md'), `---\nname: ${name}\ndescription: ${description}\n${extra}---\n\n# ${name}\n\nBody of ${name}.\n`)
}

function logger() {
  const warnings: string[] = []
  return { warnings, warn: (m: string) => { warnings.push(m) } }
}

function control() {
  const abort = new AbortController()
  let invalidations = 0
  return { abort, get invalidations() { return invalidations }, signal: abort.signal, invalidate: () => { invalidations++ } }
}

test('the project root is the nearest ancestor holding .git (never the home folder), else the cwd', async () => {
  const root = tempDir()
  const savedHome = process.env.HOME
  try {
    const project = join(root, 'home', 'repo', 'designs', 'lens')
    mkdirSync(join(project, 'deep'), { recursive: true })
    assert.equal(await findProjectRoot(join(project, 'deep')), resolve(join(project, 'deep')), 'no marker: cwd')
    mkdirSync(join(project, '.os-optics', 'run'), { recursive: true })
    assert.equal(await findProjectRoot(join(project, 'deep')), resolve(join(project, 'deep')),
      'a .os-optics folder (for example the Viewer descriptor) is not a project marker')
    mkdirSync(join(root, 'home', '.git'))
    process.env.HOME = join(root, 'home')
    if (process.platform !== 'win32') assert.equal(await findProjectRoot(join(project, 'deep')), resolve(join(project, 'deep')),
      'a repository at the home folder does not make every project under it share one folder')
    mkdirSync(join(root, 'home', 'repo', '.git'))
    assert.equal(await findProjectRoot(join(project, 'deep')), resolve(join(root, 'home', 'repo')))
    assert.equal(await projectSkillRoot(project), join(resolve(root, 'home', 'repo'), '.os-optics', 'skills'))
  } finally {
    if (savedHome === undefined) delete process.env.HOME; else process.env.HOME = savedHome
    rmSync(root, { recursive: true, force: true })
  }
})

test('the project rank comes after every built-in rank of the runtime', () => {
  assert.ok(PROJECT_SKILL_RANK > BUNDLED_SKILL_RANK, `${PROJECT_SKILL_RANK} must exceed ${BUNDLED_SKILL_RANK}`)
})

test('discovery reads bundles and flat files at the project rank and skips what the local provider skips', async () => {
  const root = tempDir()
  const log = logger()
  try {
    const dir = join(root, '.os-optics', 'skills')
    skill(dir, 'lens-notes', 'Notes for this lens', 'disable-model-invocation: true\nmetadata:\n  owner: agent\n')
    skill(dir, 'zemax-import')
    writeFileSync(join(dir, 'flat-one.md'), '---\nname: flat-one\ndescription: A flat skill\nwhenToUse: always\n---\nFlat body\n')
    writeFileSync(join(dir, 'notes.txt'), 'not a skill')
    mkdirSync(join(dir, 'no-frontmatter'))
    writeFileSync(join(dir, 'no-frontmatter', 'SKILL.md'), '# just text\n')
    mkdirSync(join(dir, 'Bad_Name'))
    writeFileSync(join(dir, 'Bad_Name', 'SKILL.md'), '---\nname: Bad_Name\ndescription: x\n---\n')
    mkdirSync(join(dir, 'legacy'))
    writeFileSync(join(dir, 'legacy', 'SKILL.md'), '---\nname: legacy\ndescription: x\nuserInvocable: false\n---\n')
    mkdirSync(join(dir, 'empty-dir'))

    const found = await discover(dir, log)
    assert.deepEqual(found.map((c) => c.name), ['flat-one', 'lens-notes', 'zemax-import'])
    for (const c of found) {
      assert.equal(c.rank, PROJECT_SKILL_RANK)
      assert.equal(c.source, PROJECT_SKILL_SOURCE)
      assert.equal(c.provider, PROVIDER_NAME)
    }
    const notes = found.find((c) => c.name === 'lens-notes')!
    assert.deepEqual(notes.invocation, { modelInvocable: false, userInvocable: true })
    assert.deepEqual(notes.metadata, { owner: 'agent' })
    assert.equal(found.find((c) => c.name === 'flat-one')!.whenToUse, 'always')
    assert.equal(found.find((c) => c.name === 'flat-one')!.resourceBase.path, dir)
    assert.equal(log.warnings.length, 3, log.warnings.join('\n'))
    assert.deepEqual(await discover(join(root, 'missing'), log), [], 'a missing folder lists nothing')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('the provider lists the private skills of the project of the cwd and loads their bodies', async () => {
  const root = tempDir()
  const ctl = control()
  try {
    const a = join(root, 'project-a')
    const b = join(root, 'project-b')
    mkdirSync(join(a, '.git'), { recursive: true })
    mkdirSync(join(b, '.git'), { recursive: true })
    skill(join(a, '.os-optics', 'skills'), 'only-in-a')
    skill(join(a, '.agents', 'skills'), 'shared-folder-skill')
    const provider = new ProjectSkillProvider(logger(), ctl, 60_000)
    const inA = await provider.list({ cwd: join(a, 'results') })
    assert.deepEqual(inA.map((c) => c.name), ['only-in-a'], 'only .os-optics/skills, not the shared folders')
    assert.deepEqual(await provider.list({ cwd: b }), [], 'project A private skills stay out of project B')
    assert.deepEqual(await provider.list({}), [], 'no cwd: no project skills')
    const body = await provider.get(inA[0]!, {})
    assert.ok(body)
    assert.equal(body.content, '# only-in-a\n\nBody of only-in-a.')
    assert.equal(body.source, PROJECT_SKILL_SOURCE)
    rmSync(join(a, '.os-optics', 'skills', 'only-in-a'), { recursive: true })
    assert.equal(await provider.get(inA[0]!, {}), undefined, 'a removed skill no longer loads')
    ctl.abort.abort()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('changes made outside the model invalidate the catalog once; model writes invalidate at once', async () => {
  const root = tempDir()
  const ctl = control()
  try {
    const provider = new ProjectSkillProvider(logger(), ctl, 60_000)
    await provider.list({ cwd: root })
    assert.equal(await provider.poll(), false, 'nothing changed yet')
    const dir = join(root, '.os-optics', 'skills')
    skill(dir, 'new-skill')
    assert.equal(await provider.poll(), true, 'a folder that appears counts as a change')
    assert.equal(ctl.invalidations, 1)
    assert.equal(await provider.poll(), false)
    writeFileSync(join(dir, 'new-skill', 'SKILL.md'), '---\nname: new-skill\ndescription: edited and longer\n---\n')
    assert.equal(await provider.poll(), true, 'an edited SKILL.md counts as a change')
    assert.equal(ctl.invalidations, 2)

    provider.observeMutation(join(dir, 'new-skill', 'SKILL.md'))
    assert.equal(ctl.invalidations, 3)
    provider.observeMutation(join(dir, 'new-skill', 'references', 'data.json'))
    assert.equal(ctl.invalidations, 3, 'a resource file is not a skill file')
    provider.observeMutation(join(root, 'results', 'x.json'))
    assert.equal(ctl.invalidations, 3, 'a write elsewhere in the project changes nothing')
    provider.observeMutation(join(root, 'other', '.os-optics', 'skills', 'x', 'SKILL.md'))
    assert.equal(ctl.invalidations, 3, 'a write into a folder that is not watched changes nothing')

    ctl.abort.abort()
    assert.equal(await provider.poll(), false, 'a disposed provider stops checking')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('symbolic links: followed inside the folder, refused when they leave it; signatures track both kinds', async (t) => {
  const root = tempDir()
  const log = logger()
  try {
    assert.equal(await folderSignature(join(root, 'nope')), 'absent')
    const dir = join(root, 'skills')
    skill(join(dir, '.store'), 'linked')
    writeFileSync(join(dir, '.store', 'flat-target.md'), '---\nname: flat-linked\ndescription: x\n---\nFlat\n')
    skill(join(root, 'elsewhere'), 'outside')
    try {
      symlinkSync(join(dir, '.store', 'linked'), join(dir, 'linked'), 'dir')
      symlinkSync(join(dir, '.store', 'flat-target.md'), join(dir, 'flat-linked.md'), 'file')
      symlinkSync(join(root, 'elsewhere', 'outside'), join(dir, 'outside'), 'dir')
    } catch {
      t.skip('symlinks are not available here')
      return
    }
    const found = await discover(dir, log)
    assert.deepEqual(found.map((c) => c.name), ['flat-linked', 'linked'])
    assert.equal(log.warnings.length, 1, log.warnings.join('\n'))
    assert.match(log.warnings[0]!, /outside.*resolves outside/)
    const signature = await folderSignature(dir)
    assert.match(signature, /flat-linked\.md:\d+:/, 'a symlinked flat file is tracked')
    assert.match(signature, /\|linked:\d+:/, 'a symlinked bundle is tracked')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('frontmatter needs both fences and a mapping; CRLF files parse', () => {
  assert.equal(parseFrontmatter('no fence'), undefined)
  assert.equal(parseFrontmatter('---\nname: x\n'), undefined)
  assert.equal(parseFrontmatter('---\n- a\n---\n'), undefined)
  assert.deepEqual(parseFrontmatter('---\r\nname: x\r\ndescription: y\r\n---\r\nBody\r\n'),
    { data: { name: 'x', description: 'y' }, body: 'Body\r\n' })
})

test('apply registers the provider and routes model writes and edits to it', async () => {
  const root = tempDir()
  try {
    mkdirSync(join(root, '.os-optics', 'skills'), { recursive: true })
    let factory: ((c: ReturnType<typeof control>) => ProjectSkillProvider) | undefined
    let listener: ((target: { displayPath?: string }, o: unknown, actor: { name?: unknown } | undefined) => void) | undefined
    apply({
      skills: { registerProvider: (f: never) => { factory = f } },
      logger: logger(),
      on: (event: string, l: never) => { if (event === 'fs/observed') listener = l },
      inject: () => undefined,
      fiber: undefined,
      effect: () => undefined,
    } as never, { designMode: { get: () => undefined } })
    assert.ok(factory && listener)
    const ctl = control()
    const provider = factory(ctl)
    assert.equal(provider.name, PROVIDER_NAME)
    await provider.list({ cwd: root })
    const target = { displayPath: join(root, '.os-optics', 'skills', 'a.md') }
    listener(target, {}, { name: 'read' })
    assert.equal(ctl.invalidations, 0, 'reads are not mutations')
    listener(target, {}, undefined)
    assert.equal(ctl.invalidations, 0)
    listener(target, {}, { name: 'write' })
    listener(target, {}, { name: 'edit' })
    assert.equal(ctl.invalidations, 2)
    ctl.abort.abort()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a private skill whose name a folder that comes first already uses is reported once', async () => {
  const root = tempDir()
  const saved = { DSH_HOME: process.env.DSH_HOME, DSH_AGENTS_HOME: process.env.DSH_AGENTS_HOME,
    DSH_BUNDLED_SKILL_DIR: process.env.DSH_BUNDLED_SKILL_DIR }
  const log = logger()
  const ctl = control()
  try {
    process.env.DSH_HOME = join(root, 'data', 'dsh')
    process.env.DSH_AGENTS_HOME = join(root, 'data', 'agents')
    process.env.DSH_BUNDLED_SKILL_DIR = join(root, 'app', 'skills')
    const project = join(root, 'project')
    mkdirSync(join(project, '.git'), { recursive: true })
    skill(join(project, '.os-optics', 'skills'), 'optical-design')
    skill(join(project, '.os-optics', 'skills'), 'my-notes')
    skill(join(project, '.os-optics', 'skills'), 'unique-one')
    skill(join(root, 'app', 'skills'), 'optical-design')
    writeFileSync(join(mkdirAll(join(root, 'data', 'dsh', 'skills')), 'my-notes.md'), '---\nname: my-notes\ndescription: x\n---\n')
    const roots = (await shadowingRoots(project, process.env)).filter((r) => !r.includes('dsh-agent-preset'))
    assert.deepEqual(roots, [join(resolve(project), '.dsh', 'skills'),
      join(resolve(project), '.agents', 'skills'), join(root, 'data', 'dsh', 'skills'),
      join(root, 'data', 'agents', 'skills'), join(root, 'app', 'skills')])
    const provider = new ProjectSkillProvider(log, ctl, 60_000)
    await provider.list({ cwd: project })
    await provider.list({ cwd: project })
    assert.equal(log.warnings.length, 2, log.warnings.join('\n'))
    assert.match(log.warnings.join('\n'), /"optical-design".*app.skills/)
    assert.match(log.warnings.join('\n'), /"my-notes".*data.dsh.skills/)
    ctl.abort.abort()
  } finally {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v }
    rmSync(root, { recursive: true, force: true })
  }
})

test('dropping the oldest watched folder clears the catalog, and an unreadable entry hides nothing else', async () => {
  const root = tempDir()
  const log = logger()
  const ctl = control()
  try {
    const provider = new ProjectSkillProvider(log, ctl, 60_000)
    for (let i = 0; i < 32; i++) await provider.list({ cwd: join(root, `p${i}`) })
    assert.equal(ctl.invalidations, 0)
    await provider.list({ cwd: join(root, 'p32') })
    assert.equal(ctl.invalidations, 1, 'the evicted folder is no longer polled, so its cached catalog is dropped')

    const dir = join(root, 'p0', '.os-optics', 'skills')
    skill(dir, 'fine')
    mkdirSync(join(dir, 'broken', 'SKILL.md'), { recursive: true })
    const found = await provider.list({ cwd: join(root, 'p0') })
    assert.deepEqual(found.map((c) => c.name), ['fine'])
    assert.match(log.warnings.join('\n'), /broken.SKILL\.md ignored/)
    ctl.abort.abort()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('shadow checks never fail the listing and see shared skills linked from elsewhere', async (t) => {
  const root = tempDir()
  const saved = process.env.DSH_HOME
  const log = logger()
  const ctl = control()
  try {
    const project = join(root, 'project')
    mkdirSync(join(project, '.git'), { recursive: true })
    skill(join(project, '.os-optics', 'skills'), 'linked-shared')
    skill(join(project, '.os-optics', 'skills'), 'foo')
    skill(join(root, 'dotfiles'), 'linked-shared')
    mkdirSync(join(project, '.agents', 'skills'), { recursive: true })
    process.env.DSH_HOME = join(root, 'dsh')
    mkdirSync(process.env.DSH_HOME)
    try {
      symlinkSync(join(root, 'dotfiles', 'linked-shared'), join(project, '.agents', 'skills', 'linked-shared'), 'dir')
      symlinkSync(join(process.env.DSH_HOME, 'skills'), join(process.env.DSH_HOME, 'skills'), 'dir')
    } catch {
      t.skip('symlinks are not available here')
      return
    }
    const provider = new ProjectSkillProvider(log, ctl, 60_000)
    const found = await provider.list({ cwd: project })
    assert.deepEqual(found.map((c) => c.name), ['foo', 'linked-shared'], 'a looping user folder hides nothing')
    assert.match(log.warnings.join('\n'), /"linked-shared".*\.agents.skills/)
    ctl.abort.abort()
  } finally {
    if (saved === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = saved
    rmSync(root, { recursive: true, force: true })
  }
})

function mkdirAll(dir: string): string {
  mkdirSync(dir, { recursive: true })
  return dir
}
