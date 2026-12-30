/**
 * The one OS Optics policy (`src/policy.ts`): behaviour tables for the design mode, Agent Teams mode at creation, the
 * provenance-safe default preset, the 0.3.0 migration, and the bundle patch that carries the tuning values.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parse as parseYaml } from 'yaml'
import {
  DEFAULT_MODE, LEAD_PRESET, TUNING, blankPresetChanged, currentMode, defaultPresetPlan, legacyMarker,
  legacyModeMigration, modeNow, newRootTeamMode, normalizeMode, readSettings, readSettingsSync, resolveMode,
  settingsPath, writeSettings, type DesignMode, type FileRead, type TeamSelection,
} from '../../src/policy.ts'
// @ts-expect-error -- plain ESM generator without declarations
import { PRODUCT_DEFAULTS, productDefaultsText, BUNDLE_PATCH, bundlePatchText } from '../../scripts/generate-bundle-patch.mjs'

function withDir(run: (dir: string) => Promise<void> | void): () => Promise<void> {
  return async () => {
    const dir = mkdtempSync(join(tmpdir(), 'oso-policy-'))
    try { await run(dir) } finally { rmSync(dir, { recursive: true, force: true }) }
  }
}

const ok = (document: Record<string, unknown>): FileRead => ({
  state: 'ok', mode: normalizeMode(document.design_mode), hasKey: Object.hasOwn(document, 'design_mode'),
  writable: document.schema === undefined || document.schema === 'os-optics-kit.settings', document,
})

test('spellings are the Kit\'s; "auto" is not a mode', () => {
  assert.equal(normalizeMode('Autonomous'), 'autonomous')
  assert.equal(normalizeMode('自主设计'), 'autonomous')
  assert.equal(normalizeMode('user directed'), 'user-directed')
  assert.equal(normalizeMode('用户主导'), 'user-directed')
  assert.equal(normalizeMode('auto'), undefined)
  assert.equal(normalizeMode(3), undefined)
})

test('the settings file follows OS_OPTICS_USER_SETTINGS', () => {
  assert.equal(settingsPath({ OS_OPTICS_USER_SETTINGS: '/x/s.json' }), '/x/s.json')
  assert.match(settingsPath({}), /\.os-optics[\\/]settings\.json$/)
})

test('mode precedence is the Kit\'s: environment, then the file, then autonomous', () => {
  assert.equal(DEFAULT_MODE, 'autonomous')
  const cases: [string | undefined, FileRead, DesignMode, string][] = [
    [undefined, { state: 'missing' }, 'autonomous', 'default'],
    [undefined, ok({ design_mode: 'user-directed' }), 'user-directed', 'user'],
    [undefined, ok({ other: 1 }), 'autonomous', 'default'],
    ['autonomous', ok({ design_mode: 'user-directed' }), 'autonomous', 'env'],
    ['用户主导', { state: 'missing' }, 'user-directed', 'env'],
    // Not a mode: ignored with a warning, like the Kit.
    ['auto', ok({ design_mode: 'user-directed' }), 'user-directed', 'user'],
    [undefined, ok({ design_mode: 'turbo' }), 'autonomous', 'default'],
    // An unreadable file means the default, never an older copy of the setting.
    [undefined, { state: 'unreadable', reason: 'is not JSON' }, 'autonomous', 'default'],
  ]
  for (const [env, file, mode, source] of cases) {
    const resolved = resolveMode({ env, file })
    assert.equal(resolved.mode, mode, `${env} ${JSON.stringify(file)}`)
    assert.equal(resolved.source, source, `${env} ${JSON.stringify(file)}`)
  }
  assert.match(resolveMode({ env: 'auto', file: { state: 'missing' } }).warnings.join(), /not a design mode/)
  assert.match(resolveMode({ env: undefined, file: ok({ design_mode: 'turbo' }) }).warnings.join(), /not a design mode/)
  assert.match(resolveMode({ env: undefined, file: { state: 'unreadable', reason: 'is not JSON' } }).warnings.join(),
               /is not JSON; using the default/)
})

test('a choice can be saved only where it would take effect', () => {
  assert.equal(resolveMode({ env: undefined, file: { state: 'missing' } }).writable, true)
  assert.equal(resolveMode({ env: undefined, file: ok({ design_mode: 'user-directed' }) }).writable, true)
  assert.equal(resolveMode({ env: 'autonomous', file: { state: 'missing' } }).writable, false, 'the environment decides')
  assert.equal(resolveMode({ env: undefined, file: { state: 'unreadable', reason: 'x' } }).writable, false)
  const foreign = resolveMode({ env: undefined, file: ok({ schema: 'other.settings', design_mode: 'user-directed' }) })
  assert.deepEqual([foreign.mode, foreign.writable], ['user-directed', false], 'read like the Kit, never rewritten')
})

test('the file is read and refused as the Kit does: BOM, non-UTF-8, another schema or a newer version', withDir(async (dir) => {
  const file = join(dir, 'settings.json')
  writeFileSync(file, '﻿' + JSON.stringify({ design_mode: 'user-directed' }))
  assert.equal(((await readSettings(file)) as { mode?: string }).mode, 'user-directed')
  assert.equal((readSettingsSync(file) as { mode?: string }).mode, 'user-directed')
  assert.equal(await writeSettings(file, 'autonomous'), true)
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).design_mode, 'autonomous')
  writeFileSync(file, Buffer.from([0x7b, 0x22, 0x61, 0x22, 0x3a, 0x22, 0xb2, 0xe2, 0x22, 0x7d]))
  assert.equal((await readSettings(file)).state, 'unreadable')
  assert.equal(await writeSettings(file, 'autonomous'), false)
  for (const foreign of [{ schema: 'other.settings', design_mode: 'user-directed' },
                         { schema: 'os-optics-kit.settings', schema_version: 2, design_mode: 'user-directed' }]) {
    writeFileSync(file, JSON.stringify(foreign))
    const read = await readSettings(file)
    assert.equal(read.state === 'ok' && read.mode, 'user-directed', 'still read, like the Kit')
    assert.equal(await writeSettings(file, 'autonomous'), false)
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), foreign, 'left unchanged')
  }
  assert.deepEqual(await readSettings(join(dir, 'none.json')), { state: 'missing' })
}))

test('writeSettings keeps other keys and never overwrites an unreadable file', withDir(async (dir) => {
  const file = join(dir, 'a', 'settings.json')
  mkdirSync(join(dir, 'a'))
  writeFileSync(file, JSON.stringify({ other: { keep: 1 } }))
  assert.equal(await writeSettings(file, 'user-directed'), true)
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')),
    { other: { keep: 1 }, design_mode: 'user-directed', schema: 'os-optics-kit.settings', schema_version: 1 })
  writeFileSync(file, '[1, 2')
  assert.equal(await writeSettings(file, 'autonomous'), false)
  assert.equal(readFileSync(file, 'utf8'), '[1, 2')
}))

test('currentMode and modeNow read the same file the Kit does', withDir(async (dir) => {
  const env = { OS_OPTICS_USER_SETTINGS: join(dir, 'settings.json') }
  assert.equal(await currentMode(env), 'autonomous')
  await writeSettings(env.OS_OPTICS_USER_SETTINGS, 'user-directed')
  assert.equal(await currentMode(env), 'user-directed')
  assert.equal(modeNow(env).source, 'user')
  assert.equal(await currentMode({ ...env, OS_OPTICS_DESIGN_MODE: 'autonomous' }), 'autonomous')
  writeFileSync(env.OS_OPTICS_USER_SETTINGS, '{oops')
  assert.equal(await currentMode(env), 'autonomous', 'unreadable: the default, as the Kit reports')
}))

test('Agent Teams mode at creation: only a new root Session on the lead in Autonomous with nothing saved', () => {
  const base = { mode: 'autonomous' as DesignMode, preset: LEAD_PRESET, source: 'startup', origin: undefined,
                 saved: undefined as boolean | undefined }
  assert.equal(newRootTeamMode(base), 'enable')
  assert.equal(newRootTeamMode({ ...base, origin: 'side' }), 'enable', 'a branch is its own new conversation')
  assert.equal(newRootTeamMode({ ...base, source: 'resume', unused: true } as typeof base), 'enable', 'a stored blank Session, reused')
  for (const [change, why] of [
    [{ mode: 'user-directed' }, 'User-Directed starts no team'],
    [{ source: 'resume', unused: true, saved: false }, 'a stored blank Session the user turned it off in'],
    [{ source: 'clear', unused: true }, 'only a resumed one is reused'],
    [{ preset: 'standard' }, 'another preset'],
    [{ preset: 'chat' }, 'Chat'],
    [{ preset: undefined }, 'no preset'],
    [{ source: 'resume' }, 'a resumed Session is never changed'],
    [{ source: 'compact' }, 'compaction'],
    [{ origin: 'subagent' }, 'helpers follow their root'],
    [{ saved: false }, 'the user turned it off'],
    [{ saved: true }, 'already chosen'],
  ] as const) {
    assert.equal(newRootTeamMode({ ...base, ...change } as typeof base), 'leave', why)
  }
})

test('a blank Session\'s preset change: enable for the lead, take back only what the policy enabled', () => {
  const table: [DesignMode, string, TeamSelection, string][] = [
    ['autonomous', LEAD_PRESET, 'none', 'enable'],
    ['autonomous', LEAD_PRESET, 'ours-off', 'enable'],
    ['autonomous', LEAD_PRESET, 'ours-on', 'leave'],
    ['autonomous', LEAD_PRESET, 'user', 'leave'],
    ['autonomous', 'standard', 'ours-on', 'disable'],
    ['autonomous', 'standard', 'user', 'leave'],
    ['autonomous', 'standard', 'none', 'leave'],
    ['user-directed', LEAD_PRESET, 'none', 'leave'],
    ['user-directed', 'standard', 'ours-on', 'disable'],
  ]
  for (const [mode, preset, selection, want] of table) {
    assert.equal(blankPresetChanged({ mode, preset, selection }), want, `${mode} ${preset} ${selection}`)
  }
})

/** Apply the policy to a registry setting over a sequence of modes, as the Host does. */
function run(start: { selected?: string; marker?: string }, steps: (DesignMode | { pick: string | undefined })[],
             leadAvailable = true) {
  let selected = start.selected
  let marker = start.marker
  for (const step of steps) {
    if (typeof step === 'object') { selected = step.pick; continue }
    const plan = defaultPresetPlan({ mode: step, selected, marker, leadAvailable })
    if (plan === undefined) continue
    if ('set' in plan) selected = plan.set
    else selected = undefined
    marker = plan.marker
  }
  return { selected, marker }
}

test('default preset: the lead in Autonomous, given back in User-Directed, a user\'s pick never replaced', () => {
  assert.deepEqual(run({}, ['autonomous']), { selected: LEAD_PRESET, marker: LEAD_PRESET })
  assert.deepEqual(run({}, ['autonomous', 'user-directed']), { selected: undefined, marker: undefined })
  assert.deepEqual(run({}, ['autonomous', 'user-directed', 'autonomous']), { selected: LEAD_PRESET, marker: LEAD_PRESET })
  for (const pick of ['standard', 'ptc', 'cordis', 'my-preset']) {
    const after = run({}, ['autonomous', { pick }, 'user-directed', 'autonomous', 'user-directed', 'autonomous'])
    assert.equal(after.selected, pick, `a deliberate ${pick} survives every switch`)
    assert.equal(run({ selected: pick }, ['autonomous', 'user-directed', 'autonomous']).selected, pick)
  }
  // The user picks the lead themselves: theirs, kept in User-Directed too.
  assert.equal(run({ selected: LEAD_PRESET }, ['user-directed']).selected, LEAD_PRESET)
  // User-Directed with nothing selected changes nothing.
  assert.deepEqual(run({}, ['user-directed']), { selected: undefined, marker: undefined })
  // No lead preset (a composition without the team layer): nothing is written.
  assert.deepEqual(run({}, ['autonomous'], false), { selected: undefined, marker: undefined })
})

test('migration from 0.3.0: a User-Directed mirror moves to the file once; the file always wins', () => {
  const missing: FileRead = { state: 'missing' }
  assert.deepEqual(legacyModeMigration({ legacy: 'user-directed', file: missing }), { write: 'user-directed', done: true })
  assert.deepEqual(legacyModeMigration({ legacy: 'user-directed', file: ok({ other: 1 }) }), { write: 'user-directed', done: true })
  assert.deepEqual(legacyModeMigration({ legacy: 'user-directed', file: ok({ design_mode: 'autonomous' }) }),
                   { write: undefined, done: true }, 'the file holds the choice')
  assert.deepEqual(legacyModeMigration({ legacy: 'autonomous', file: missing }), { write: undefined, done: true },
                   'Autonomous is the default: nothing to write')
  assert.deepEqual(legacyModeMigration({ legacy: undefined, file: missing }), { write: undefined, done: true })
  assert.deepEqual(legacyModeMigration({ legacy: 'user-directed', file: { state: 'unreadable', reason: 'x' } }),
                   { write: undefined, done: false }, 'tried again once the file can be read')
  assert.deepEqual(legacyModeMigration({ legacy: 'user-directed', file: ok({ schema: 'other' }) }),
                   { write: undefined, done: false }, 'a foreign file is never rewritten')
  // The 0.3.0 plugin wrote the lead without a marker in Autonomous: beside that mirror, the lead is the policy's.
  assert.equal(legacyMarker({ legacy: 'autonomous', selected: LEAD_PRESET, marker: undefined }), LEAD_PRESET)
  assert.equal(legacyMarker({ legacy: 'autonomous', selected: 'standard', marker: undefined }), undefined)
  assert.equal(legacyMarker({ legacy: undefined, selected: LEAD_PRESET, marker: undefined }), undefined,
               'without the old plugin\'s trace, a lead default is the user\'s')
  // In User-Directed the 0.3.0 plugin had given the default back: a lead there is the user's pick and survives.
  const kept = legacyMarker({ legacy: 'user-directed', selected: LEAD_PRESET, marker: undefined })
  assert.equal(kept, undefined)
  assert.deepEqual(run({ selected: LEAD_PRESET, marker: kept }, ['user-directed']), { selected: LEAD_PRESET, marker: undefined })
  // A migrated lead is then given back in User-Directed like any policy write.
  const marker = legacyMarker({ legacy: 'autonomous', selected: LEAD_PRESET, marker: undefined })
  assert.deepEqual(run({ selected: LEAD_PRESET, marker }, ['user-directed']), { selected: undefined, marker: undefined })
})

test('the plugin bundle patch is generated from the tuning values and sets nothing else', () => {
  const text = readFileSync(BUNDLE_PATCH, 'utf8')
  assert.equal(text, bundlePatchText(TUNING), 'cordis.patch.yml is current: run node scripts/generate-bundle-patch.mjs')
  const rows = parseYaml(text) as { id?: string; insert?: { id: string }[]; config?: Record<string, unknown> }[]
  assert.deepEqual(rows.find(r => r.id === 'subagent')?.config, { maxDepth: TUNING.maxDepth, maxActiveSubagents: 16 })
  assert.deepEqual(rows.find(r => r.id === 'agent-loop')?.config, { maxParallelToolCalls: TUNING.maxParallelToolCalls })
  assert.deepEqual(rows.flatMap(r => r.insert ?? []).map(r => r.id), ['os-optics-workbench'])
  assert.equal(readFileSync(PRODUCT_DEFAULTS, 'utf8'), productDefaultsText())
  assert.deepEqual(parseYaml(productDefaultsText()), [{ id: 'subagent', config: { maxDepth: 3, maxActiveSubagents: 16 } }])
  // A different tuning yields a different patch (the values are not fixed in the template).
  const other = parseYaml(bundlePatchText({ maxDepth: 2, maxActiveSubagents: 4, maxParallelToolCalls: 5 })) as typeof rows
  assert.deepEqual(other.find(r => r.id === 'subagent')?.config, { maxDepth: 2, maxActiveSubagents: 4 })
  assert.deepEqual(other.find(r => r.id === 'agent-loop')?.config, { maxParallelToolCalls: 5 })
  for (const value of Object.values(TUNING)) assert.ok(Number.isSafeInteger(value) && value >= 1)
})
