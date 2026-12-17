/**
 * Design-seed fixtures for the design-binding tests: a synthetic design tree (the Kit's ref and node files, the node
 * file holding the Project so a fake can seed it), an in-process fake seeder, and the path of a fake "Kit Python" that
 * honours the `python -m os_optics_kit.design_seed` interface of the round-9 contract.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { DesignSeeder } from '../../../src/design-binding.ts'

/** The fake Kit seeder module (run as `node fake-kit-python.mjs -m os_optics_kit.design_seed ...`). */
export const FAKE_KIT_PYTHON = join(dirname(fileURLToPath(import.meta.url)), 'fake-kit-python.mjs')

/** One node of a synthetic tree: the Project (and its file name) a seeder writes. */
export interface FakeNode { readonly project: unknown; readonly name?: string; readonly resources?: Record<string, string> }

/**
 * A design tree at `dir` (`<ws>/.os-optics/designs/<id>` or the workspace's `.os-optics`) whose `branch` HEAD is
 * `node`; the node file carries `content` so the fakes can seed it.
 */
export function nodeTree(dir: string, node: string, content: FakeNode = { project: { node } }, branch = 'main'): void {
  mkdirSync(join(dir, 'refs', 'heads'), { recursive: true })
  if (!existsSync(join(dir, 'refs', 'HEAD'))) writeFileSync(join(dir, 'refs', 'HEAD'), `ref: refs/heads/${branch}\n`)
  writeFileSync(join(dir, 'refs', 'heads', branch), `${node}\n`)
  writeFileSync(join(dir, 'VERSION'), '{}\n')
  mkdirSync(join(dir, 'nodes'), { recursive: true })
  writeFileSync(join(dir, 'nodes', `${node}.json`), `${JSON.stringify(content)}\n`)
}

/** Every seeding request a {@link fakeSeeder} answered. */
export interface SeedCall { readonly workspace: string; readonly design: string; readonly node: string; readonly outDir: string }

/** An in-process seeder over {@link nodeTree} trees: writes the node's Project (and resources) into the folder. */
export function fakeSeeder(calls: SeedCall[] = []): DesignSeeder {
  return async (request) => {
    calls.push(request)
    const file = join(request.workspace, '.os-optics', 'designs', request.design, 'nodes', `${request.node}.json`)
    if (!existsSync(file)) return { ok: false, message: `NODE_NOT_FOUND: no node ${request.node} in ${request.design}` }
    const node = JSON.parse(readFileSync(file, 'utf8')) as FakeNode
    const target = join(request.outDir, node.name ?? 'project.json')
    writeFileSync(target, `${JSON.stringify(node.project, null, 1)}\n`)
    const files = [target]
    for (const [name, text] of Object.entries(node.resources ?? {})) {
      writeFileSync(join(request.outDir, name), text)
      files.push(join(request.outDir, name))
    }
    return { ok: true, files }
  }
}
