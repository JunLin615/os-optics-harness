import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parse } from 'yaml'
import { RECOMMENDED_CONTEXT_TOKENS } from '../../src/connection-check.ts'
import { LOCAL_KINDS, PROTOCOL_LABELS, presetFromPatch } from '../../src/client/local-presets.ts'

const PKG = join(import.meta.dirname, '../..')
const EXAMPLES = join(PKG, '../../dsh/examples/providers')
const example = (kind: string): unknown => parse(readFileSync(join(EXAMPLES, `${kind}.patch.yml`), 'utf8'))

test('each preset is the documented example route, moved to this computer', () => {
  for (const kind of LOCAL_KINDS) {
    const rows = example(kind) as { id: string; config: Record<string, any> }[]
    const routes = rows.find(r => r.id === 'llm-pi-ai')!.config.providers as Record<string, any>
    const [route, profile] = Object.entries(routes)[0]!
    const documented = new URL(profile.baseURL)
    const preset = presetFromPatch(kind, rows)
    const local = new URL(preset.localBaseURL)
    assert.equal(preset.route, route)
    assert.equal(preset.api, profile.api)
    assert.equal(preset.keyRef, profile.apiKeyEnv)
    assert.equal(preset.model, profile.models[0].id)
    assert.equal(preset.contextWindow, profile.models[0].contextWindow)
    assert.equal(preset.contextWindow, RECOMMENDED_CONTEXT_TOKENS, 'the guide recommends the length of the example')
    assert.equal(local.port, documented.port)
    assert.equal(preset.port, Number(documented.port))
    assert.equal(local.pathname.replace(/\/$/, ''), documented.pathname.replace(/\/$/, ''))
    assert.equal(local.protocol, documented.protocol)
    assert.equal(local.hostname, '127.0.0.1', 'on this computer: the loopback address')
    // The default model of the example is the preset's model on the preset's route.
    const def = rows.find(r => r.id === 'agent-default-model')?.config
    if (def !== undefined) assert.deepEqual([def.provider, def.model], [preset.route, preset.model])
  }
})

test('a changed example shape fails the build instead of showing wrong guidance', () => {
  assert.throws(() => presetFromPatch('vllm', {}), /not a list/)
  assert.throws(() => presetFromPatch('vllm', [{ id: 'llm-pi-ai', config: { providers: {} } }]), /exactly one/)
  assert.throws(() => presetFromPatch('vllm', [{ id: 'llm-pi-ai', config: { providers: { r: { baseURL: 'http://h/v1', api: 'a', apiKeyEnv: 'K', models: [{ id: 'm' }] } } } }]), /port/)
})

test('the protocol is named as the Models page names it', () => {
  const page = readFileSync(join(PKG, 'node_modules/@deepseek-ai/dsh-client-ui-settings-models/lib/client.js'), 'utf8')
  for (const kind of LOCAL_KINDS) {
    const { api } = presetFromPatch(kind, example(kind))
    const label = PROTOCOL_LABELS[api]
    assert.ok(label !== undefined, `${api} has a label`)
    assert.ok(page.includes(`\`${label}\``), `the Models page shows "${label}"`)
  }
})

test('the built bundle carries exactly the derived presets', { skip: !existsSync(join(PKG, 'lib/client.js')) && 'not built' }, () => {
  const bundle = readFileSync(join(PKG, 'lib/client.js'), 'utf8')
  for (const kind of LOCAL_KINDS) {
    const preset = presetFromPatch(kind, example(kind))
    assert.ok(bundle.includes(JSON.stringify(preset.localBaseURL)), `${kind} endpoint in the bundle`)
    assert.ok(bundle.includes(JSON.stringify(preset.model)), `${kind} model in the bundle`)
  }
})
