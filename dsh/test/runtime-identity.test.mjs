// Product identity in the GUI composition (contract C5). The runtime's "personalized recommendations" (answer cards
// offering a personalized page or an official runtime plugin, its Settings switch "for what you want from DSH" and
// the two recommendation skills: six rows; the headless profile composes none of the client rows) speak for the runtime
// product, so the OS Optics web and desktop layer turns them off; the runtime's own web profile composes them on.
// Every overlay combination the launcher applies over the GUI layer keeps them off. The runtime's Chat and Creator
// presets stay on (existing capabilities are kept).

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
