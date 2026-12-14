import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  DesignModeSync, normalizeMode, presetChange, readSettings, settingsPath, writeSettings,
  type DesignMode, type DesignModePorts,
} from '../../src/design-mode.ts'

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), 'oso-mode-'))
}

/** A runtime double: the volatile field, the settings file on disk and the registry's selected default. */
function world(file: string, options: { saved?: DesignMode; selected?: string; lead?: boolean; lag?: boolean } = {}) {
  const state = { saved: options.saved, committed: options.saved, selected: options.selected as string | undefined,
                  warnings: [] as string[], defaults: [] as string[] }
  const ports: DesignModePorts = {
    readVolatile: () => state.committed,
    writeVolatile: async (mode) => {
      state.saved = mode
      if (!options.lag) state.committed = mode
    },
    readFile: () => readSettings(file),
    writeFile: mode => writeSettings(file, mode),
    selectedDefault: () => state.selected,
    setDefault: async (change) => {
      state.selected = 'set' in change ? change.set : undefined
      state.defaults.push('set' in change ? change.set : '(unset)')
    },
    leadAvailable: async () => options.lead ?? true,
    warn: message => { state.warnings.push(message) },
  }
  return { state, ports, commit: () => { state.committed = state.saved } }
}

const fileMode = (file: string): unknown => JSON.parse(readFileSync(file, 'utf8')).design_mode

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

test('presetChange: autonomous adopts the lead preset; user-directed gives back only the lead', () => {
  assert.deepEqual(presetChange('autonomous', undefined, false), { set: 'os-optics-lead' })
  assert.equal(presetChange('autonomous', 'standard', false), undefined, 'a first start keeps a picked default')
  assert.deepEqual(presetChange('autonomous', 'standard', true), { set: 'os-optics-lead' })
  assert.equal(presetChange('autonomous', 'my-preset', true), undefined, 'a custom default is never replaced')
  assert.deepEqual(presetChange('user-directed', 'os-optics-lead', true), { unset: true })
  assert.equal(presetChange('user-directed', 'os-optics-lead', false), undefined)
  assert.equal(presetChange('user-directed', 'my-preset', true), undefined)
})

test('writeSettings keeps other keys and never overwrites an unreadable file', async () => {
  const dir = tempDir()
  try {
    const file = join(dir, 'a', 'settings.json')
    mkdirSync(join(dir, 'a'))
    writeFileSync(file, JSON.stringify({ other: { keep: 1 } }))
    assert.equal(await writeSettings(file, 'user-directed'), true)
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')),
      { other: { keep: 1 }, design_mode: 'user-directed', schema: 'os-optics-kit.settings', schema_version: 1 })
    writeFileSync(file, '[1, 2')
    assert.equal(await writeSettings(file, 'autonomous'), false)
    assert.equal(readFileSync(file, 'utf8'), '[1, 2')
    assert.deepEqual(await readSettings(join(dir, 'none.json')), { state: 'missing' })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('first start: default autonomous, saved both ways, lead preset becomes the default', async () => {
  const dir = tempDir()
  try {
    const file = join(dir, 'settings.json')
    const w = world(file)
    const sync = new DesignModeSync(w.ports)
    await sync.sync()
    assert.equal(sync.current, 'autonomous')
    assert.equal(w.state.saved, 'autonomous')
    assert.equal(fileMode(file), 'autonomous')
    assert.equal(w.state.selected, 'os-optics-lead')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('first start without the lead preset leaves the default alone', async () => {
  const dir = tempDir()
  try {
    const w = world(join(dir, 'settings.json'), { lead: false })
    await new DesignModeSync(w.ports).sync()
    assert.equal(w.state.selected, undefined)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('the file wins at start: a mode set with the Kit while the app was closed is applied', async () => {
  const dir = tempDir()
  try {
    const file = join(dir, 'settings.json')
    writeFileSync(file, JSON.stringify({ design_mode: 'user-directed' }))
    const w = world(file, { saved: 'autonomous', selected: 'os-optics-lead' })
    const sync = new DesignModeSync(w.ports)
    await sync.sync()
    assert.equal(sync.current, 'user-directed')
    assert.equal(w.state.saved, 'user-directed')
    assert.equal(w.state.selected, undefined, 'the lead default is given back')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a header switch is saved to the file and moves the default preset; switching back restores the lead', async () => {
  const dir = tempDir()
  try {
    const file = join(dir, 'settings.json')
    const w = world(file, { saved: 'autonomous', selected: 'os-optics-lead' })
    writeFileSync(file, JSON.stringify({ design_mode: 'autonomous' }))
    const sync = new DesignModeSync(w.ports)
    await sync.sync()
    w.state.saved = w.state.committed = 'user-directed'
    await sync.sync()
    assert.equal(fileMode(file), 'user-directed')
    assert.equal(w.state.selected, undefined)
    w.state.saved = w.state.committed = 'autonomous'
    await sync.sync()
    assert.equal(fileMode(file), 'autonomous')
    assert.equal(w.state.selected, 'os-optics-lead')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a Kit change reaches the header, even when the volatile commit lags a sync', async () => {
  const dir = tempDir()
  try {
    const file = join(dir, 'settings.json')
    writeFileSync(file, JSON.stringify({ design_mode: 'autonomous' }))
    const w = world(file, { saved: 'autonomous', selected: 'os-optics-lead', lag: true })
    const sync = new DesignModeSync(w.ports)
    await sync.sync()
    writeFileSync(file, JSON.stringify({ design_mode: 'user-directed' }))
    await sync.sync()
    assert.equal(sync.current, 'user-directed')
    assert.equal(w.state.saved, 'user-directed')
    await sync.sync()
    assert.equal(fileMode(file), 'user-directed', 'the stale committed value is not taken for a header switch')
    w.commit()
    await sync.sync()
    assert.equal(fileMode(file), 'user-directed')
    assert.equal(sync.current, 'user-directed')
    // os-optics-kit mode clear: the default applies again
    writeFileSync(file, JSON.stringify({ schema: 'os-optics-kit.settings', schema_version: 1 }))
    await sync.sync()
    w.commit()
    assert.equal(sync.current, 'autonomous')
    assert.equal(w.state.selected, 'os-optics-lead')
    assert.deepEqual(w.state.defaults, ['(unset)', 'os-optics-lead'])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('an unreadable file is left alone and the saved setting stays in force', async () => {
  const dir = tempDir()
  try {
    const file = join(dir, 'settings.json')
    writeFileSync(file, 'not json')
    const w = world(file, { saved: 'user-directed' })
    const sync = new DesignModeSync(w.ports)
    await sync.sync()
    assert.equal(sync.current, 'user-directed')
    w.state.saved = w.state.committed = 'autonomous'
    await sync.sync()
    assert.equal(sync.current, 'autonomous')
    assert.equal(readFileSync(file, 'utf8'), 'not json')
    assert.ok(existsSync(file))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
