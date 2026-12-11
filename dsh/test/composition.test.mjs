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
  DSH_BIN, PACKAGE_DIR, PINNED_RUNTIME, createTestHome, dumpConfig, nonLoopbackNetwork, overlays, runDsh,
} from './support/harness.mjs'
import { isDisabled, parseDump, row } from './support/fixtures.mjs'

const require = createRequire(import.meta.url)

test('the pinned runtime is exactly @deepseek-ai/dsh 0.2.2-rc.5', async () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(PACKAGE_DIR, 'package.json'), 'utf8'))
  assert.equal(pkg.dependencies['@deepseek-ai/dsh'], PINNED_RUNTIME, 'package.json pins the exact version')
  const lock = JSON.parse(fs.readFileSync(path.join(PACKAGE_DIR, 'package-lock.json'), 'utf8'))
  assert.equal(lock.packages['node_modules/@deepseek-ai/dsh'].version, PINNED_RUNTIME, 'lockfile resolves the pin')
  const installed = JSON.parse(fs.readFileSync(require.resolve('@deepseek-ai/dsh/package.json'), 'utf8'))
  assert.equal(installed.version, PINNED_RUNTIME, 'installed tree matches the lockfile')
  const home = createTestHome('version')
  try {
    const run = await runDsh({ testHome: home, args: ['--version'] })
    assert.equal(run.code, 0)
    assert.equal(run.stdout.trim(), PINNED_RUNTIME)
  } finally {
    home.remove()
  }
})

test('the generated LAN-only GUI layer matches the pinned presets', () => {
  const out = execFileSync(process.execPath, [path.join(PACKAGE_DIR, 'scripts', 'generate-lan-only-gui.mjs'), '--check'], { encoding: 'utf8' })
  assert.match(out, /matches the pinned runtime/)
})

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
    }

    const lan = groups.includes('lanOnly')
    for (const id of ['tool-web', 'web', 'web-search-deepseek', 'web-deepseek-api', 'web-fetch-http']) {
      assert.equal(isDisabled(row(rows, id)), lan || isDisabled(row(baseRows, id)), `${id} disabled only in LAN-only`)
    }
    assert.equal(isDisabled(row(rows, 'llm-deepseek')), lan, 'DeepSeek API-key route mounted unless LAN-only')

    if (profile === 'web') {
      const presets = rows.filter((r) => r.name === '@deepseek-ai/dsh-agent-preset')
      assert.ok(presets.length >= 3)
      for (const preset of presets) {
        const before = row(baseRows, preset.id)
        const webChildren = preset.config.plugins.filter((child) => child.name === '@deepseek-ai/dsh-tool-web')
        if (lan) {
          assert.equal(webChildren.length, 0, `${preset.id} composes no web tools in LAN-only`)
          const expected = before.config.plugins.filter((child) => child.name !== '@deepseek-ai/dsh-tool-web')
          assert.deepEqual(preset.config.plugins, expected, `${preset.id} is otherwise unchanged`)
        } else {
          assert.deepEqual(preset, before, `${preset.id} is unchanged outside LAN-only`)
        }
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
