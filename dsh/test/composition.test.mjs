// Composition gate: the OS Optics overlays apply cleanly to the pinned runtime's
// shipped profiles, change only what they declare, and leave provider settings,
// the built-in catalog and default-model selection with the runtime.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import {
  DSH_BIN, LAUNCHER, PACKAGE_DIR, PINNED_RUNTIME, createTestHome, dumpConfig, nonLoopbackNetwork, overlays, runDsh,
} from './support/harness.mjs'
import { isDisabled, parseDump, row } from './support/fixtures.mjs'
import { RESTATED_PRESETS } from '../scripts/lib/runtime-presets.mjs'

const require = createRequire(import.meta.url)

test(`the runtime that runs is exactly the package.json pin (@deepseek-ai/dsh ${PINNED_RUNTIME})`, async () => {
  assert.match(PINNED_RUNTIME, /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/, 'package.json pins an exact version, not a range')
  const lock = JSON.parse(fs.readFileSync(path.join(PACKAGE_DIR, 'package-lock.json'), 'utf8'))
  for (const name of ['@deepseek-ai/dsh', '@deepseek-ai/dsh-app-boot']) {
    assert.equal(lock.packages[`node_modules/${name}`]?.version, PINNED_RUNTIME, `lockfile resolves ${name} to the pin`)
    const installed = JSON.parse(fs.readFileSync(require.resolve(`${name}/package.json`, { paths: [path.dirname(require.resolve('@deepseek-ai/dsh/package.json'))] }), 'utf8'))
    // dsh-app-boot's version is what the runtime's plugin gate compares engines.dsh with.
    assert.equal(installed.version, PINNED_RUNTIME, `installed ${name} matches the lockfile`)
  }
  // The launcher contract names the runtime its overlays were written for.
  assert.equal(LAUNCHER.runtime, `@deepseek-ai/dsh@${PINNED_RUNTIME}`, 'launcher-environment.json runtime')
  const home = createTestHome('version')
  try {
    const run = await runDsh({ testHome: home, args: ['--version'] })
    assert.equal(run.code, 0)
    assert.equal(run.stdout.trim(), PINNED_RUNTIME)
  } finally {
    home.remove()
  }
})

for (const script of ['generate-team-gui.mjs', 'generate-lan-only-gui.mjs']) {
  test(`the layer from ${script} matches the pinned presets`, () => {
    const out = execFileSync(process.execPath, [path.join(PACKAGE_DIR, 'scripts', script), '--check'], { encoding: 'utf8' })
    assert.match(out, /matches the pinned runtime/)
  })
}

const TEAM_ROLES = ['os-optics-staff', 'os-optics-commander', 'os-optics-secretary']
// Settings rows whose OS Optics defaults live in the plugin bundle patch (or nowhere), never in an overlay.
const USER_EDITABLE_ROWS = ['subagent', 'agent-loop', 'agent-preset-registry', 'agent-team']
const TEAM_PRESETS = ['os-optics-lead', ...TEAM_ROLES]
// Staff keep only these standard-preset children (scripts/lib/team.mjs).
const STAFF_CHILDREN = ['persona', 'agent-instructions', 'time-context', 'tool-bash', 'tool-pwsh', 'tool-fs', 'tool-fs-search',
  'skill-filesystem', 'tool-skill', 'compaction', 'tool-todo', 'tool-web', 'present']

function children(plugins, out = []) {
  for (const entry of plugins) {
    out.push(entry)
    if (entry.group === true && Array.isArray(entry.config)) children(entry.config, out)
  }
  return out
}

function spawnPresets(preset) {
  const spawn = children(preset.config.plugins)
    .find((entry) => entry.name === '@deepseek-ai/dsh-tool-subagent' && entry.config?.provider === 'spawn')
  return spawn?.config.allowedAgentPresets
}

const CASES = [
  { profile: 'headless', groups: ['common'] },
  { profile: 'headless', groups: ['common', 'lanOnly'] },
  { profile: 'web', groups: ['common', 'gui'] },
  { profile: 'web', groups: ['common', 'gui', 'lanOnly', 'lanOnlyGui'] },
  { profile: 'headless', groups: ['common', 'optionalAccount'] },
  { profile: 'web', groups: ['common', 'gui', 'optionalAccount', 'optionalAccountGui'] },
]

async function compose(profile, groups) {
  const home = createTestHome(`dump-${profile}`)
  try {
    const base = await dumpConfig({ testHome: home, profile })
    const withOverlays = await dumpConfig({ testHome: home, profile, patches: overlays(...groups) })
    return { base, withOverlays, baseRows: parseDump(base.stdout), rows: parseDump(withOverlays.stdout) }
  } finally {
    home.remove()
  }
}

for (const { profile, groups } of CASES) {
  test(`${profile} + ${groups.join(' + ')}: every overlay row applies, offline`, async () => {
    const { base, withOverlays, baseRows, rows } = await compose(profile, groups)
    for (const run of [base, withOverlays]) {
      assert.equal(run.code, 0, run.stderr)
      // The runtime reports an unknown id, a name-guard mismatch or a skipped
      // bundle on stderr but still exits 0, so any stderr fails the gate.
      assert.equal(run.stderr, '', 'dump-config wrote diagnostics')
      assert.deepEqual(nonLoopbackNetwork(run.netlog), [], 'composing a profile reached the network')
    }

    // Provider settings, the catalog and default-model selection stay with the runtime.
    for (const id of ['llm-pi-ai', 'agent-default-model', 'llm', 'session-persistence-jsonl', 'sandbox-policy']) {
      assert.deepEqual(row(rows, id), row(baseRows, id), `${id} is not changed by OS Optics overlays`)
    }

    // Zero-intervention boundary: approval requests are rejected without asking.
    assert.equal(row(rows, 'approval').config.policy, 'never')
    for (const [name, preset] of Object.entries(row(rows, 'permission').config.presets)) {
      assert.equal(preset.approval, 'never', `permission preset ${name}`)
      assert.equal(preset.sandbox, row(baseRows, 'permission').config.presets[name].sandbox, `preset ${name} keeps its sandbox`)
    }

    // The runtime uploads session logs to DeepSeek by default; no OS Optics profile does.
    assert.equal(isDisabled(row(baseRows, 'session-log-deepseek')), false)
    assert.equal(isDisabled(row(rows, 'session-log-deepseek')), true)

    // Account sign-in is omitted unless opted in; DeepSeek API-key access and the
    // credential store stay either way.
    const account = groups.includes('optionalAccount')
    assert.equal(isDisabled(row(rows, 'deepseek-account')), !account)
    assert.equal(isDisabled(row(rows, 'llm-deepseek-account')), !account)
    assert.equal(isDisabled(row(rows, 'llm-pi-ai')), false)
    if (profile === 'web') {
      assert.equal(isDisabled(row(rows, 'ui-settings-account')), !account)
      assert.equal(isDisabled(row(rows, 'ui-account-notifications')), !account)
      // Desktop product analytics is off outright, not only through a missing account.
      assert.equal(row(rows, 'desktop-product-telemetry').disabled, true)
      assert.equal(row(rows, 'product-analytics').disabled, true)
      for (const id of ['ui-settings-models', 'credentials', 'authorization', 'settings-controller', 'config-editor', 'ui-model-selection']) {
        assert.equal(isDisabled(row(rows, id)), false, `${id} stays mounted`)
      }
      // First-run setup is the workbench Start view: the runtime's automatic DeepSeek-only credential dialog (on by
      // default in the runtime's own row) stays off in every GUI composition, optional account groups included.
      assert.notEqual(row(baseRows, 'ui-settings-models').config?.credentialOnboarding, false,
        'the runtime row leaves the automatic credential step on, so the overlay is what turns it off')
      // A patch row replaces the whole config, so any other value the runtime's row sets must survive unchanged.
      assert.deepEqual(row(rows, 'ui-settings-models').config, { ...row(baseRows, 'ui-settings-models').config, credentialOnboarding: false },
        'the automatic credential step is off and the rest of the Models row is the runtime\'s')
      // A computer with no network still reaches its own Host; whatever else the runtime's row sets survives.
      const connection = row(baseRows, 'connection')
      assert.deepEqual(row(rows, 'connection'), { ...connection, config: { ...connection.config, recovery: { followBrowserNetwork: false } } })
    }

    const lan = groups.includes('lanOnly')
    for (const id of ['tool-web', 'web', 'web-search-deepseek', 'web-deepseek-api', 'web-fetch-http']) {
      assert.equal(isDisabled(row(rows, id)), lan || isDisabled(row(baseRows, id)), `${id} disabled only in LAN-only`)
    }
    assert.equal(isDisabled(row(rows, 'llm-deepseek')), lan, 'DeepSeek API-key route mounted unless LAN-only')

    // Remote configuration (a periodic request to the runtime vendor, new in the 0.3 Desktop Host) is never active
    // in an OS Optics composition: the npm runtime's profiles do not compose it, and a profile that does must
    // disable it (the desktop composition layer).
    const remoteConfig = children(rows).filter((entry) => entry.name === '@deepseek-ai/dsh-remote-config' || entry.id === 'remote-config')
    assert.ok(remoteConfig.every((entry) => isDisabled(entry)), `remote-config rows enabled: ${JSON.stringify(remoteConfig)}`)

    // Rows the user edits in Settings (depth and helper cap, parallel calls, default preset, Agent Teams) never sit
    // in a --patch overlay, which would make the runtime refuse those Settings writes. OS Optics ships its defaults
    // for them in the workbench plugin's bundle patch, below the profile (packages/dsh-plugin-os-optics/cordis.patch.yml).
    for (const id of USER_EDITABLE_ROWS) {
      assert.deepEqual(row(rows, id), row(baseRows, id), `the ${id} row is not set by an overlay`)
    }

    if (profile === 'web') {
      const presets = rows.filter((r) => r.name === '@deepseek-ai/dsh-agent-preset')
      assert.ok(presets.length >= 3 + TEAM_PRESETS.length)
      const standardBefore = row(baseRows, 'preset-standard')
      for (const preset of presets) {
        const webChildren = children(preset.config.plugins).filter((entry) => entry.name === '@deepseek-ai/dsh-tool-web')
        if (lan) assert.equal(webChildren.length, 0, `${preset.id} composes no web tools in LAN-only`)
        const team = TEAM_PRESETS.includes(preset.config.id)
        if (team) {
          assert.ok(!baseRows.some((r) => r.id === preset.id), `${preset.id} is added by OS Optics`)
          continue
        }
        // Every runtime preset, standard included, is unchanged apart from LAN-only's
        // tool-web removal, so Web preset-editor edits to them keep applying. Chat and
        // Creator differ only in their persona text (runtime-identity.test.mjs).
        const before = structuredClone(row(baseRows, preset.id))
        if (lan) before.config.plugins = before.config.plugins.filter((entry) => entry.name !== '@deepseek-ai/dsh-tool-web')
        const after = structuredClone(preset)
        if (RESTATED_PRESETS.includes(preset.config.id)) {
          const persona = (rowValue) => children(rowValue.config.plugins).find((entry) => entry.id === 'persona')
          assert.notEqual(persona(after).config.prefix, persona(before).config.prefix, `${preset.id} has the OS Optics persona`)
          persona(after).config.prefix = persona(before).config.prefix
        }
        assert.deepEqual(after, before, `${preset.id} is otherwise unchanged`)
      }

      // The team roles derive from standard: same children, own persona, and the
      // differences each role needs.
      const standardIds = children(standardBefore.config.plugins).map((entry) => entry.id)
      const staff = row(rows, 'preset-os-optics-staff')
      const fsTool = children(staff.config.plugins).find((entry) => entry.id === 'tool-fs')
      assert.equal(fsTool.config.write, false)
      assert.equal(fsTool.config.edit, false)
      assert.equal(fsTool.config.applyPatch, false)
      const staffIds = staff.config.plugins.map((entry) => entry.id)
      assert.ok(staffIds.every((entry) => STAFF_CHILDREN.includes(entry)), `staff top-level children ${staffIds} stay within the allowlist`)
      assert.ok(!children(staff.config.plugins).some((entry) => entry.name === '@deepseek-ai/dsh-tool-subagent'), 'staff cannot delegate')
      assert.deepEqual(spawnPresets(row(rows, 'preset-os-optics-lead')), TEAM_ROLES)
      // One depth setting: no preset's delegation tool sets its own depth, so Settings -> Subagent governs the
      // team like every other preset (role rights stay: staff have no delegation tool, allowlists above and below).
      for (const preset of presets) {
        const own = children(preset.config.plugins).filter((e) => e.name === '@deepseek-ai/dsh-tool-subagent' && e.config?.maxDepth !== undefined)
        assert.deepEqual(own, [], `${preset.id} sets no delegation depth of its own`)
      }
      for (const id of ['os-optics-lead', 'os-optics-commander', 'os-optics-secretary']) {
        assert.ok(children(row(rows, `preset-${id}`).config.plugins).some((e) => e.name === '@deepseek-ai/dsh-tool-subagent'), `${id} can delegate`)
      }
      assert.deepEqual(spawnPresets(row(rows, 'preset-os-optics-commander')), ['os-optics-staff', 'os-optics-commander'])
      assert.deepEqual(spawnPresets(row(rows, 'preset-os-optics-secretary')), TEAM_ROLES)
      // Nobody answers a helper: no question tool, and plan mode hands the plan back instead of
      // asking the user to switch modes. The lead keeps the tool for User-Directed mode.
      const planSection = (id) => children(row(rows, `preset-${id}`).config.plugins).find((e) => e.id === 'plan-mode')?.config.section
      for (const id of ['os-optics-commander', 'os-optics-secretary', 'os-optics-staff']) {
        const names = children(row(rows, `preset-${id}`).config.plugins).map((e) => e.name)
        assert.ok(!names.includes('@deepseek-ai/dsh-tool-ask-user'), `${id} has no question tool`)
        const section = planSection(id)
        if (section !== undefined) {
          assert.doesNotMatch(section, /ask the user to switch modes/, `${id} plan mode never waits for the user`)
          assert.match(section, /return the complete plan as your final answer/)
        }
      }
      assert.ok(children(row(rows, 'preset-os-optics-lead').config.plugins).some((e) => e.name === '@deepseek-ai/dsh-tool-ask-user'),
        'the lead keeps ask_user_question for User-Directed mode (the plugin guard denies it while Autonomous)')
      assert.equal(planSection('os-optics-lead'), planSection('standard'), 'the lead keeps the standard plan-mode rules')
      for (const id of TEAM_PRESETS) {
        const preset = row(rows, `preset-${id}`)
        const ids = children(preset.config.plugins).map((entry) => entry.id)
        assert.ok(ids.every((entry) => standardIds.includes(entry)), `${id} adds no child the standard preset lacks`)
        const persona = children(preset.config.plugins).find((entry) => entry.id === 'persona')
        assert.match(persona.config.prefix, /OS Optics optical design team/)
        // A design working folder (<workspace>/designs/<folder>/main) keeps the workspace as its project root.
        const instructions = children(preset.config.plugins).find((entry) => entry.id === 'agent-instructions')
        assert.deepEqual(instructions.config.projectRootMarkers, ['.git', '.os-optics'], `${id} finds the workspace root from a design folder`)
        assert.ok(preset.config.name && preset.config.description, `${id} has a roster name and description`)
      }
      assert.equal(isDisabled(row(rows, 'ui-settings-web-search')), lan)
    }
  })
}

test('the composition overlays never configure providers, credentials or the default model', () => {
  const dir = path.join(PACKAGE_DIR, 'composition')
  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.patch.yml'))) {
    const ids = parseDump(fs.readFileSync(path.join(dir, file), 'utf8')).map((r) => r.id)
    for (const forbidden of ['llm-pi-ai', 'agent-default-model', 'credentials', 'authorization', 'llm', 'settings', 'config-editor']) {
      assert.ok(!ids.includes(forbidden), `${file} must not override ${forbidden}`)
    }
  }
})

test('the CLI binary resolves inside the track package', () => {
  assert.ok(DSH_BIN.startsWith(PACKAGE_DIR), DSH_BIN)
})

test('when OSO_EXPECT_NETNS is set, the suite runs in a loopback-only network namespace', { skip: !process.env.OSO_EXPECT_NETNS && 'only under npm run test:netns' }, () => {
  const interfaces = fs.readFileSync('/proc/net/dev', 'utf8').split('\n').slice(2).map((line) => line.split(':')[0].trim()).filter(Boolean)
  assert.deepEqual(interfaces, ['lo'])
})
