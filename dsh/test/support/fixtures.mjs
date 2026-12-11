// Shared fixture helpers: provider examples pointed at the loopback stub, the
// runtime's own built-in catalog data, and the dump parser.

import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import yaml from 'js-yaml'
import { EXAMPLES_DIR, SUPPORT_DIR, pointExampleAt } from './harness.mjs'

const require = createRequire(import.meta.url)

export const STORED_CREDENTIALS_PATCH = path.join(SUPPORT_DIR, 'stored-credentials.patch.yml')
export const MAGPIE_HEADER_PATCH = path.join(EXAMPLES_DIR, 'magpie', 'magpie-session-header.patch.yml')

/** Read a provider example exactly as shipped, with only `baseURL` pointed at the stub. */
export function providerExample(file, baseURL) {
  return pointExampleAt(fs.readFileSync(path.join(EXAMPLES_DIR, file), 'utf8'), baseURL)
}

/** Parse a provider example (or any patch list) to read its declared values. */
export function parsePatch(text) {
  return yaml.load(text, { schema: DUMP_SCHEMA })
}

/** The route and model an example selects as the default. */
export function exampleSelection(text) {
  const rows = parsePatch(text)
  const selection = rows.find((row) => row.id === 'agent-default-model').config
  const route = rows.find((row) => row.id === 'llm-pi-ai').config.providers[selection.provider]
  const model = route.models.find((m) => m.id === selection.model)
  return { provider: selection.provider, model: selection.model, route, modelConfig: model }
}

/**
 * The pi-ai built-in catalog installed with the pinned runtime, loaded from the
 * same package the runtime's `llm-pi-ai` adapter resolves.
 */
export async function builtinCatalog() {
  const adapterDir = path.dirname(require.resolve('@deepseek-ai/dsh-llm-pi-ai/package.json', { paths: [path.dirname(require.resolve('@deepseek-ai/dsh/package.json'))] }))
  const adapterRequire = createRequire(path.join(adapterDir, 'package.json'))
  // The catalog subpath is exported for `import` only; map it through the
  // package's own exports entry instead of the CommonJS resolver.
  const piAiDir = adapterRequire.resolve.paths('@earendil-works/pi-ai')
    .map((dir) => path.join(dir, '@earendil-works', 'pi-ai'))
    .find((dir) => fs.existsSync(path.join(dir, 'package.json')))
  const exportsMap = JSON.parse(fs.readFileSync(path.join(piAiDir, 'package.json'), 'utf8')).exports['./providers/*']
  const entry = path.join(piAiDir, exportsMap.import.replace('*', 'all'))
  return import(pathToFileURL(entry).href)
}

class JsExpression {
  constructor(source) { this.source = source }
}
const DUMP_SCHEMA = yaml.DEFAULT_SCHEMA.extend([
  new yaml.Type('tag:yaml.org,2002:js', { kind: 'scalar', construct: (data) => new JsExpression(data), instanceOf: JsExpression, represent: (v) => v.source }),
])

/** Parse `--dump-config` output into rows; nested preset children stay in config. */
export function parseDump(text) {
  return yaml.load(text, { schema: DUMP_SCHEMA })
}

/** Find a top-level row by id in a parsed dump. */
export function row(rows, id) {
  const found = rows.filter((r) => r.id === id)
  if (found.length !== 1) throw new Error(`expected one top-level row ${id}, found ${found.length}`)
  return found[0]
}

export function isDisabled(entry) {
  return entry.disabled === true
}

export function isJs(value) {
  return value instanceof JsExpression
}
