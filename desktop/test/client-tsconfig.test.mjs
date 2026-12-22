/**
 * The desktop client project (`apps/desktop/tsconfig.client.json`) is a project reference with an explicit file list:
 * a module the series adds and a listed file imports must be listed too, or the desktop build stops with TS6307
 * ("File ... is not listed within the file list of project"). Patch 25 added `oso-host-exit.ts`, imported by
 * `locale.ts`, without listing it, and only the packaged build found it. This test follows the relative imports of
 * every listed file in the applied tree and names any module the list does not cover.
 */
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import test from 'node:test'
import { requireTree, treeSkip } from './support.mjs'

const IMPORT = /(?:^|[\s;])(?:import|export)\s[^'"]*?from\s*['"](\.[^'"]+)['"]|(?:^|[\s;])import\s*['"](\.[^'"]+)['"]|import\(\s*['"](\.[^'"]+)['"]\s*\)/gu

/** @returns {object} The JSON of a tsconfig file, whose line comments are allowed. */
function readTsconfig(path) {
  return JSON.parse(readFileSync(path, 'utf8').replace(/^\s*\/\/.*$/gmu, ''))
}

/** @returns {string[]} The TypeScript files at `path`, a file or a folder. */
function typescriptFiles(path) {
  if (statSync(path).isDirectory()) return readdirSync(path).flatMap((name) => typescriptFiles(join(path, name)))
  return /\.tsx?$/u.test(path) ? [path] : []
}

/** @returns {string | undefined} The file a relative specifier names, as the bundler resolution finds it. */
function resolveImport(from, specifier) {
  const target = resolve(dirname(from), specifier)
  return [target, target.replace(/\.js$/u, '.ts'), `${target}.ts`, `${target}.tsx`, join(target, 'index.ts')]
    .find((candidate) => existsSync(candidate) && statSync(candidate).isFile())
}

test('every module a file of the desktop client project imports is in its file list', { skip: treeSkip }, () => {
  const app = join(requireTree(), 'apps', 'desktop')
  const include = readTsconfig(join(app, 'tsconfig.client.json')).include.map((entry) => resolve(app, entry))
  const listed = (file) => include.some((entry) => file === entry || file.startsWith(entry + sep))
  const queue = include.filter((entry) => existsSync(entry)).flatMap(typescriptFiles)
  const seen = new Set(queue)
  const missing = []
  while (queue.length > 0) {
    const file = queue.pop()
    for (const match of readFileSync(file, 'utf8').matchAll(IMPORT)) {
      const target = resolveImport(file, match[1] ?? match[2] ?? match[3])
      if (target === undefined || !/\.tsx?$/u.test(target) || !target.startsWith(app + sep)) continue
      if (!listed(target)) missing.push(`${relative(app, target)} (imported by ${relative(app, file)})`)
      if (!seen.has(target)) {
        seen.add(target)
        queue.push(target)
      }
    }
  }
  assert.ok(seen.size > include.length, 'the walk reached the listed files')
  assert.deepEqual(missing, [], 'add these to apps/desktop/tsconfig.client.json "include" in the patch that adds them')
})
