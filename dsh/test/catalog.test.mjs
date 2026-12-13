// Effective model access, read through the pinned runtime's own services without a
// model call: built-in catalog availability, the DeepSeek API-key route without an
// account, custom routes from the profile layer with their capacity metadata, and
// the LAN-only effective tool lists in the headless and web profiles.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createTestHome, nonLoopbackNetwork, overlays, patchWarnings, runCatalogProbe } from './support/harness.mjs'
import { builtinCatalog, exampleSelection, providerExample } from './support/fixtures.mjs'

const WEB_TOOLS = ['web_fetch', 'web_search']
// Nothing listens here: a request to it would fail, and the netlog would show it.
const UNUSED_LOOPBACK = 'http://127.0.0.1:9/v1'

function assertCleanBoot(run) {
  assert.equal(run.code, 0, run.stderr)
  assert.deepEqual(patchWarnings(run.stderr), [])
  assert.ok(run.probe && !run.probe.error, run.probe?.error ?? 'probe wrote no snapshot')
  assert.deepEqual(nonLoopbackNetwork(run.netlog), [], 'booting reached the network')
}

test('headless: built-in catalog and DeepSeek API-key access without an account', async () => {
  const home = createTestHome('catalog-headless')
  try {
    // A key in the launch environment, as headless reads it; DEEPSEEK_BASE_URL keeps
    // the route from contacting the official listing endpoint during the test.
    const run = await runCatalogProbe({
      testHome: home,
      patches: overlays('common'),
      env: { DEEPSEEK_API_KEY: 'fixture-deepseek-key', DEEPSEEK_BASE_URL: 'http://127.0.0.1:9/anthropic' },
    })
    assertCleanBoot(run)
    const { probe } = run
    assert.deepEqual(probe.providers.map((p) => p.id), ['deepseek-official'], 'account route absent, API-key route present')

    // Built-in DeepSeek API-key catalog of this runtime build, with capacity metadata.
    const official = Object.fromEntries(probe.models['deepseek-official'].map((m) => [m.id, m]))
    assert.deepEqual(Object.keys(official).sort(), ['deepseek-flash', 'deepseek-v4-pro'])
    for (const model of Object.values(official)) {
      assert.ok(model.contextWindow > 0 && model.defaultMaxTokens > 0, JSON.stringify(model))
    }

    // Every chat provider of the installed pi-ai catalog can be added in Settings -> Models.
    const catalog = await builtinCatalog()
    const chatProviders = catalog.builtinProviders().map((p) => p.id).filter((id) => catalog.getBuiltinModels(id).length > 0)
    for (const id of chatProviders) assert.ok(probe.configurable.includes(id), `built-in provider ${id} is offered`)
    assert.ok(probe.configurable.includes('deepseek-official'))
    assert.ok(!probe.configurable.includes('deepseek-account'), 'account route not offered')
    assert.ok(probe.tools.includes('web_fetch'), 'web tools stay in the default (non-LAN) composition')
  } finally {
    home.remove()
  }
})

test('headless: a built-in pi-ai catalog route takes capacity from the installed catalog', async () => {
  const home = createTestHome('catalog-builtin')
  try {
    // What Settings -> Models -> Third-party model provider writes for a catalog route.
    home.writeProfileLayer('headless', `- id: llm-pi-ai
  config:
    providers:
      deepseek:
        apiKeyEnv: OSO_FIXTURE_CATALOG_KEY
        baseURL: ${UNUSED_LOOPBACK}
`)
    const run = await runCatalogProbe({ testHome: home, patches: overlays('common'), env: { OSO_FIXTURE_CATALOG_KEY: 'fixture-catalog-key' } })
    assertCleanBoot(run)
    const catalog = await builtinCatalog()
    const expected = catalog.getBuiltinModels('deepseek')
    const listed = run.probe.models.deepseek
    assert.deepEqual(listed.map((m) => m.id).sort(), expected.map((m) => m.id).sort())
    for (const model of expected) {
      const entry = listed.find((m) => m.id === model.id)
      assert.equal(entry.contextWindow, model.contextWindow, `${model.id} context window from the catalog`)
    }
  } finally {
    home.remove()
  }
})

for (const example of ['providers/vllm.patch.yml', 'providers/ollama.patch.yml', 'providers/sglang.patch.yml', 'magpie/magpie.patch.yml']) {
  test(`headless + LAN-only: ${example} loads from the profile layer with explicit capacity`, async () => {
    const home = createTestHome('catalog-example')
    try {
      const yaml = providerExample(example, UNUSED_LOOPBACK)
      const { provider, model, modelConfig } = exampleSelection(yaml)
      home.writeProfileLayer('headless', yaml)
      const run = await runCatalogProbe({ testHome: home, patches: overlays('common', 'lanOnly') })
      assertCleanBoot(run)
      assert.deepEqual(run.probe.providers.map((p) => p.id), [provider], 'only the configured LAN route is registered')
      // The route lists no model while its credential is missing; capacity resolves regardless.
      const resolved = run.probe.models[provider]
      assert.ok(Array.isArray(resolved))
      for (const tool of WEB_TOOLS) assert.ok(!run.probe.tools.includes(tool), `${tool} absent`)
      assert.ok(modelConfig.contextWindow > 0 && modelConfig.maxTokens > 0, `${model} declares contextWindow and maxTokens`)
    } finally {
      home.remove()
    }
  })
}

test('headless + LAN-only: a configured LAN route reports its declared capacity', async () => {
  const home = createTestHome('catalog-capacity')
  try {
    const yaml = providerExample('providers/vllm.patch.yml', UNUSED_LOOPBACK)
    const { provider, model, modelConfig } = exampleSelection(yaml)
    home.writeProfileLayer('headless', yaml)
    const run = await runCatalogProbe({ testHome: home, patches: overlays('common', 'lanOnly'), env: { [exampleSelection(yaml).route.apiKeyEnv]: 'fixture-lan-key' } })
    assertCleanBoot(run)
    const entry = run.probe.models[provider].find((m) => m.id === model)
    assert.ok(entry, `${model} listed once its credential is present`)
    assert.equal(entry.contextWindow, modelConfig.contextWindow)
    assert.equal(entry.defaultMaxTokens, modelConfig.maxTokens)
    assert.deepEqual(entry.inputModalities, ['text'])
  } finally {
    home.remove()
  }
})

// The design-team presets (os-optics-team-gui.patch.yml) mount with their own tools:
// staff get only the tools below (read, search, the shell, skills, todo, web and the
// Host's team board), so nothing that writes, delegates, plans, schedules or asks the
// user comes back unnoticed; the lead, commanders and secretaries keep delegation.
// Standard is left as the runtime ships it.
const STAFF_TOOLS = new Set(['bash', 'pwsh', 'glob', 'grep', 'present', 'read', 'read_image', 'skill', 'todo_write',
  'web_fetch', 'web_search', 'working_directory', 'team_task_create', 'team_task_get', 'team_task_list', 'team_task_update'])
function assertTeamPresets(presets) {
  const staff = presets['os-optics-staff']?.tools
  assert.ok(staff, 'the staff preset is offered')
  for (const tool of ['read', 'bash']) assert.ok(staff.includes(tool) || (tool === 'bash' && staff.includes('pwsh')), `staff can ${tool}`)
  const extra = staff.filter((tool) => !STAFF_TOOLS.has(tool))
  assert.deepEqual(extra, [], `staff tools beyond the reviewed set: ${extra}`)
  for (const id of ['standard', 'os-optics-lead', 'os-optics-commander', 'os-optics-secretary']) {
    const tools = presets[id]?.tools
    assert.ok(tools, `the ${id} preset is offered`)
    for (const tool of ['write', 'edit', 'subagent']) assert.ok(tools.includes(tool), `${id} keeps ${tool}`)
  }
}

test('web: account sign-in omitted, API-key route kept, every preset mounts', async () => {
  const home = createTestHome('catalog-web')
  try {
    const run = await runCatalogProbe({ testHome: home, profile: 'web', patches: overlays('common', 'gui') })
    assertCleanBoot(run)
    assert.deepEqual(run.probe.providers.map((p) => p.id), ['deepseek-official'])
    for (const [id, preset] of Object.entries(run.probe.presets)) assert.ok(!preset.broken, `preset ${id}: ${preset.broken}`)
    assert.ok(run.probe.presets.standard.tools.includes('web_fetch'), 'web tools stay outside LAN-only')
    assertTeamPresets(run.probe.presets)
  } finally {
    home.remove()
  }
})

test('web + LAN-only: no preset exposes search or fetch, every preset still mounts', async () => {
  const home = createTestHome('catalog-web-lan')
  try {
    const run = await runCatalogProbe({ testHome: home, profile: 'web', patches: overlays('common', 'gui', 'lanOnly', 'lanOnlyGui') })
    assertCleanBoot(run)
    assert.deepEqual(run.probe.providers, [], 'no cloud model route is registered')
    assert.ok(Object.keys(run.probe.presets).length >= 4)
    for (const [id, preset] of Object.entries(run.probe.presets)) {
      assert.ok(!preset.broken, `preset ${id}: ${preset.broken}`)
      for (const tool of WEB_TOOLS) assert.ok(!preset.tools.includes(tool), `preset ${id} exposes ${tool}`)
    }
    for (const tool of WEB_TOOLS) assert.ok(!run.probe.tools.includes(tool))
    assertTeamPresets(run.probe.presets)
  } finally {
    home.remove()
  }
})

test('web + optional account overlay: sign-in returns only as an explicit opt-in', async () => {
  const home = createTestHome('catalog-web-account')
  try {
    const run = await runCatalogProbe({ testHome: home, profile: 'web', patches: overlays('common', 'gui', 'optionalAccount', 'optionalAccountGui') })
    assertCleanBoot(run)
    assert.deepEqual(run.probe.providers.map((p) => p.id).sort(), ['deepseek-account', 'deepseek-official'])
  } finally {
    home.remove()
  }
})
