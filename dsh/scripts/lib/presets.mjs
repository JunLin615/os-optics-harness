// Shared reader and transforms for the generated GUI layers.
//
// In the web and desktop profiles the model-facing tools are children of agent
// presets (`@deepseek-ai/dsh-web-app/presets/*.patch.yml`). A child row cannot be
// patched by id, so an overlay that changes a preset restates the whole preset.
// The generators read the installed, lockfile-pinned presets and derive every
// restated row from them, so nothing is hand-copied.

import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import yaml from 'js-yaml'

const require = createRequire(import.meta.url)
const dshPackage = require.resolve('@deepseek-ai/dsh/package.json')
const webApp = path.dirname(require.resolve('@deepseek-ai/dsh-web-app/package.json', { paths: [path.dirname(dshPackage)] }))
const webAppPackage = JSON.parse(fs.readFileSync(path.join(webApp, 'package.json'), 'utf8'))

export const dshVersion = JSON.parse(fs.readFileSync(dshPackage, 'utf8')).version
export const webAppVersion = webAppPackage.version
export const PRESET_PLUGIN = '@deepseek-ai/dsh-agent-preset'
export const TOOL_WEB = '@deepseek-ai/dsh-tool-web'
export const TOOL_SUBAGENT = '@deepseek-ai/dsh-tool-subagent'

// `!!js` expressions must survive unchanged: keep them as opaque tagged scalars.
export class JsExpression {
  constructor(source) { this.source = source }
}
const jsType = new yaml.Type('tag:yaml.org,2002:js', {
  kind: 'scalar',
  construct: (data) => new JsExpression(data),
  instanceOf: JsExpression,
  represent: (value) => value.source,
})
export const schema = yaml.DEFAULT_SCHEMA.extend([jsType])

/** Every agent-preset row the pinned web app inserts, in bundle order, with the file it came from. */
export function pinnedPresets() {
  const files = (webAppPackage.dsh?.bundle?.patch ?? []).filter((file) => /presets\/.+\.patch\.yml$/.test(file))
  if (files.length === 0) throw new Error('the pinned @deepseek-ai/dsh-web-app declares no preset patch files')
  const rows = []
  for (const file of files) {
    const list = yaml.load(fs.readFileSync(path.join(webApp, file), 'utf8'), { schema })
    for (const step of list) {
      for (const row of step.insert ?? []) {
        if (row.name === PRESET_PLUGIN) rows.push({ row, file })
      }
    }
  }
  return rows
}

export function clone(value) {
  if (value instanceof JsExpression) return new JsExpression(value.source)
  if (Array.isArray(value)) return value.map(clone)
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, clone(item)]))
  }
  return value
}

/** Visit every child entry of a preset's plugin list, descending into groups. */
export function eachChild(plugins, visit) {
  for (const child of plugins) {
    visit(child)
    if (child.group === true && Array.isArray(child.config)) eachChild(child.config, visit)
  }
}

/** Remove matching children, descending into groups; returns the number removed. */
export function removeChildren(plugins, match) {
  let removed = 0
  for (let index = plugins.length - 1; index >= 0; index -= 1) {
    const child = plugins[index]
    if (match(child)) {
      plugins.splice(index, 1)
      removed += 1
    } else if (child.group === true && Array.isArray(child.config)) {
      removed += removeChildren(child.config, match)
    }
  }
  return removed
}

/** The one child with `id`, descending into groups; throws when it is missing. */
export function child(plugins, id) {
  let found
  eachChild(plugins, (entry) => { if (entry.id === id) found = entry })
  if (found === undefined) throw new Error(`the pinned preset has no child ${id}; regenerate the design`)
  return found
}

export function dumpRows(rows) {
  return yaml.dump(rows, { schema, lineWidth: -1, noRefs: true, quotingType: "'" })
}

/** Write `output` to `target`, or with `--check` fail when the committed file differs. */
export function writeOrCheck(target, output, summary) {
  const relative = path.relative(process.cwd(), target)
  if (process.argv.includes('--check')) {
    const current = fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : ''
    if (current !== output) {
      console.error(`${relative} is out of date with the pinned runtime; run npm run generate`)
      process.exit(1)
    }
    console.log(`${relative} matches the pinned runtime (${summary})`)
  } else {
    fs.writeFileSync(target, output)
    console.log(`wrote ${relative} (${summary})`)
  }
}
