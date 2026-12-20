// Product identity in the GUI composition (contract C5). The runtime's "personalized recommendations" (answer cards
// offering a personalized page or an official runtime plugin, its Settings switch "for what you want from DSH" and
// the two recommendation skills: six rows; the headless profile composes none of the client rows) speak for the runtime
// product, so the OS Optics web and desktop layer turns them off; the runtime's own web profile composes them on.
// Every overlay combination the launcher applies over the GUI layer keeps them off. The runtime's Chat and Creator
// presets stay on with every capability they compose (existing capabilities are kept), but their persona speaks for
// OS Optics and the model the user chose: the pinned Chat preset tells any model "该助手为DeepSeek，由深度求索公司创造"
// (it is DeepSeek, created by DeepSeek), and Creator says it customizes "DeepSeek Harness itself".

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createTestHome, dumpConfig, nonLoopbackNetwork, overlays } from './support/harness.mjs'
import { parseDump } from './support/fixtures.mjs'

const RECOMMENDATION_ROWS = [
  'action-cards', 'client-ui-action-cards',
  'creation-recommendations', 'client-ui-creation-recommendations',
  'plugin-recommendations', 'client-ui-plugin-recommendations',
]
const ROWS_OFF = RECOMMENDATION_ROWS
const ROWS_KEPT = ['preset-chat', 'preset-cordis']

/** Every row with this id, at any depth (bundles nest rows inside group rows). */
function occurrences(rows, id, out = []) {
  for (const entry of rows ?? []) {
    if (entry === null || typeof entry !== 'object') continue
    if (entry.id === id) out.push(entry)
    if (Array.isArray(entry.config)) occurrences(entry.config, id, out)
    if (Array.isArray(entry.insert)) occurrences(entry.insert, id, out)
  }
  return out
}

for (const groups of [['common', 'gui'], ['common', 'gui', 'lanOnly', 'lanOnlyGui'], ['common', 'gui', 'optionalAccount', 'optionalAccountGui']]) {
  test(`web + ${groups.join(' + ')}: the runtime's recommendation rows are off in OS Optics and its Chat/Creator presets stay`, async () => {
    const home = createTestHome('recommendations')
    try {
      const base = await dumpConfig({ testHome: home, profile: 'web' })
      const composed = await dumpConfig({ testHome: home, profile: 'web', patches: overlays(...groups) })
      for (const run of [base, composed]) {
        assert.equal(run.code, 0, run.stderr)
        // An unknown id or a name-guard mismatch is reported on stderr: the rows exist under these exact names.
        assert.equal(run.stderr, '', 'dump-config wrote diagnostics')
        assert.deepEqual(nonLoopbackNetwork(run.netlog), [], 'composing a profile reached the network')
      }
      const before = parseDump(base.stdout)
      const after = parseDump(composed.stdout)
      for (const id of ROWS_OFF) {
        const shipped = occurrences(before, id)
        assert.ok(shipped.length > 0, `the runtime's web profile composes ${id}`)
        assert.ok(shipped.every((entry) => entry.disabled !== true), `the runtime leaves ${id} on`)
        const rows = occurrences(after, id)
        assert.ok(rows.length > 0 && rows.every((entry) => entry.disabled === true), `${id} is off in the OS Optics GUI layer`)
      }
      for (const id of ROWS_KEPT) {
        const rows = occurrences(after, id)
        assert.ok(rows.length > 0 && rows.every((entry) => entry.disabled !== true), `${id} stays available`)
      }
    } finally {
      home.remove()
    }
  })
}

/** The one child with this id, descending into groups. */
function childOf(plugins, id) {
  for (const entry of plugins ?? []) {
    if (entry?.id === id) return entry
    if (entry?.group === true && Array.isArray(entry.config)) {
      const found = childOf(entry.config, id)
      if (found !== undefined) return found
    }
  }
  return undefined
}

/** Child ids at every depth, in order. */
function childIds(plugins, out = []) {
  for (const entry of plugins ?? []) {
    out.push(entry.id)
    if (entry.group === true && Array.isArray(entry.config)) childIds(entry.config, out)
  }
  return out
}

// A claim that the assistant is a vendor's model: the vendor's company name, or "DeepSeek" other than the runtime
// attribution "DeepSeek Harness".
const VENDOR_CLAIM = /深度求索|DeepSeek(?! Harness)/u

for (const groups of [['common', 'gui'], ['common', 'gui', 'lanOnly', 'lanOnlyGui'], ['common', 'gui', 'optionalAccount', 'optionalAccountGui']]) {
  test(`web + ${groups.join(' + ')}: Chat and Creator keep their tools and built-in copy, with a model-neutral OS Optics persona`, async () => {
    const home = createTestHome('runtime-presets')
    try {
      const base = await dumpConfig({ testHome: home, profile: 'web' })
      const composed = await dumpConfig({ testHome: home, profile: 'web', patches: overlays(...groups) })
      for (const run of [base, composed]) {
        assert.equal(run.code, 0, run.stderr)
        assert.equal(run.stderr, '', 'dump-config wrote diagnostics')
      }
      const lan = groups.includes('lanOnly')
      for (const id of ROWS_KEPT) {
        const [pinned] = occurrences(parseDump(base.stdout), id)
        const rows = occurrences(parseDump(composed.stdout), id)
        assert.ok(pinned !== undefined && rows.length > 0, id)
        const pinnedPersona = childOf(pinned.config.plugins, 'persona')
        // The pinned rows are what this test guards against: they speak for the vendor.
        assert.match(pinnedPersona.config.prefix, /DeepSeek/u, `the pinned ${id} persona names the vendor`)
        for (const row of rows) {
          assert.notEqual(row.disabled, true, `${id} stays available`)
          // No declared name or description: the client shows it as the runtime's own preset, with its localized name,
          // description and guide in every language.
          assert.equal(row.config.name, undefined, `${id} keeps the client's localized name`)
          assert.equal(row.config.description, undefined, `${id} keeps the client's localized description`)
          assert.equal(row.config.id, pinned.config.id)
          assert.equal(row.config.order, pinned.config.order)
          // Capabilities: the pinned children, at every depth and in order (LAN-only removes only the web tools).
          const expected = childIds(pinned.config.plugins).filter((child) => !(lan && child === 'tool-web'))
          assert.deepEqual(childIds(row.config.plugins), expected, `${id} composes the pinned children`)
          const persona = childOf(row.config.plugins, 'persona')
          assert.equal(persona.name, pinnedPersona.name)
          assert.doesNotMatch(persona.config.prefix, VENDOR_CLAIM, `${id}: no vendor identity claim`)
          assert.match(persona.config.prefix, /OS Optics/u, `${id} speaks for OS Optics`)
          // The persona's other fields (Chat: the complete prompt without runtime context) stay the pinned ones.
          assert.deepEqual({ ...persona.config, prefix: undefined }, { ...pinnedPersona.config, prefix: undefined })
        }
      }
      // An overlay row wins over the profile layer, so a Creator-mode bundle that overrides a restated preset by id
      // would silently not apply: Creator's persona names each restated preset, so the agent makes a new one instead.
      const restatedIds = ROWS_KEPT.map((id) => occurrences(parseDump(base.stdout), id)[0].config.id)
      for (const row of occurrences(parseDump(composed.stdout), 'preset-cordis')) {
        const prefix = childOf(row.config.plugins, 'persona').config.prefix
        for (const id of restatedIds) assert.ok(prefix.includes(`\`${id}\``), `Creator's persona names the fixed preset ${id}`)
      }
    } finally {
      home.remove()
    }
  })
}
