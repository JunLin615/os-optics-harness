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
function world(file: string, options: { saved?: DesignMode; selected?: string; lead?: boolean; lag?: boolean;
                                        onRead?: () => void; onLead?: () => void } = {}) {
  const state = { saved: options.saved, committed: options.saved, selected: options.selected as string | undefined,
                  warnings: [] as string[], defaults: [] as string[] }
  const ports: DesignModePorts = {
    readVolatile: () => state.committed,
    writeVolatile: async (mode) => {
      state.saved = mode
      if (!options.lag) state.committed = mode
    },
    readFile: async () => {
      const read = await readSettings(file)
      options.onRead?.()
      return read
    },
    writeFile: mode => writeSettings(file, mode),
    selectedDefault: () => state.selected,
    setDefault: async (change) => {
      state.selected = 'set' in change ? change.set : undefined
      state.defaults.push('set' in change ? change.set : '(unset)')
    },
    leadAvailable: async () => {
      options.onLead?.()
      return options.lead ?? true
    },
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

test('first start: default autonomous, the lead preset becomes the default, the Kit file is not created', async () => {
  const dir = tempDir()
  try {
    const file = join(dir, 'settings.json')
    const w = world(file)
    const sync = new DesignModeSync(w.ports)
    await sync.sync()
    assert.equal(sync.current, 'autonomous')
    assert.equal(w.state.saved, 'autonomous')
    assert.equal(existsSync(file), false, 'the Kit keeps reporting the default as the default')
    assert.equal(w.state.selected, 'os-optics-lead')
    // No file means the default, as for the Kit: a `mode clear` made while the app was closed holds.
    const w2 = world(file, { saved: 'user-directed' })
    const second = new DesignModeSync(w2.ports)
    await second.sync()
    assert.equal(second.current, 'autonomous')
    assert.equal(w2.state.saved, 'autonomous')
    assert.equal(existsSync(file), false)
    // Only an unreadable file falls back to the saved choice.
    writeFileSync(file, '{oops')
    const w3 = world(file, { saved: 'user-directed' })
    const third = new DesignModeSync(w3.ports)
    await third.sync()
    assert.equal(third.current, 'user-directed')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('without the lead preset the default is left alone, and the lead is adopted once it loads', async () => {
  const dir = tempDir()
  try {
    const lead = { ready: false }
    const w = world(join(dir, 'settings.json'), { lead: false })
    w.ports.leadAvailable = async () => lead.ready
    const sync = new DesignModeSync(w.ports)
    await sync.sync()
    await sync.poll()
    assert.equal(w.state.selected, undefined)
    lead.ready = true
    await sync.poll()
    assert.equal(w.state.selected, 'os-optics-lead')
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

test('a header switch made while a step runs is not lost', async () => {
  const dir = tempDir()
  try {
    const file = join(dir, 'settings.json')
    writeFileSync(file, JSON.stringify({ design_mode: 'autonomous' }))
    let switchDuringRead = false
    const w = world(file, { saved: 'autonomous', selected: 'os-optics-lead', onRead: () => {
      if (switchDuringRead) { switchDuringRead = false; w.state.saved = w.state.committed = 'user-directed' }
    } })
    const sync = new DesignModeSync(w.ports)
    await sync.sync()
    switchDuringRead = true
    await sync.poll()
    await sync.sync()
    assert.equal(fileMode(file), 'user-directed')
    assert.equal(w.state.selected, undefined)
    assert.equal(sync.current, 'user-directed')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a default the user picks while the presets are checked is kept', async () => {
  const dir = tempDir()
  try {
    const w = world(join(dir, 'settings.json'), { onLead: () => { w.state.selected = 'my-preset' } })
    await new DesignModeSync(w.ports).sync()
    assert.equal(w.state.selected, 'my-preset')
    assert.deepEqual(w.state.defaults, [])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a value the Kit does not know is left in the file; a disposed sync writes nothing', async () => {
  const dir = tempDir()
  try {
    const file = join(dir, 'settings.json')
    writeFileSync(file, JSON.stringify({ design_mode: 'turbo' }))
    const w = world(file, { saved: 'user-directed' })
    const sync = new DesignModeSync(w.ports)
    await sync.sync()
    assert.equal(fileMode(file), 'turbo')
    assert.equal(sync.current, 'autonomous', 'the Kit reads an unknown value as the default')
    sync.dispose()
    w.state.saved = w.state.committed = 'user-directed'
    await sync.sync()
    assert.equal(fileMode(file), 'turbo')
    assert.equal(sync.current, 'autonomous')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('the file is read and refused as the Kit does: BOM, non-UTF-8, another schema or a newer version', async () => {
  const dir = tempDir()
  try {
    const file = join(dir, 'settings.json')
    writeFileSync(file, '\uFEFF' + JSON.stringify({ design_mode: 'user-directed' }))
    assert.equal(((await readSettings(file)) as { mode?: string }).mode, 'user-directed')
    assert.equal(await writeSettings(file, 'autonomous'), true)
    assert.equal(fileMode(file), 'autonomous')
    writeFileSync(file, Buffer.from([0x7b, 0x22, 0x61, 0x22, 0x3a, 0x22, 0xb2, 0xe2, 0x22, 0x7d]))
    assert.deepEqual(await readSettings(file), { state: 'unreadable' })
    assert.equal(await writeSettings(file, 'autonomous'), false)
    for (const foreign of [{ schema: 'other.settings', design_mode: 'user-directed' },
                           { schema: 'os-optics-kit.settings', schema_version: 2, design_mode: 'user-directed' }]) {
      writeFileSync(file, JSON.stringify(foreign))
      const read = await readSettings(file)
      assert.equal(read.state === 'ok' && read.mode, 'user-directed', 'still read, like the Kit')
      assert.equal(await writeSettings(file, 'autonomous'), false)
      assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), foreign, 'left unchanged')
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a failed file write is reported, the header choice stands, and the next switch is saved', async () => {
  const dir = tempDir()
  try {
    const file = join(dir, 'settings.json')
    const w = world(file)
    const real = w.ports.writeFile
    let fail = true
    let n = 0
    w.ports.writeFile = async (mode) => { if (fail) throw new Error(`EACCES ${n++}`); return real(mode) }
    const sync = new DesignModeSync(w.ports)
    await sync.sync()
    w.state.saved = w.state.committed = 'user-directed'
    await sync.sync()
    assert.equal(sync.current, 'user-directed')
    assert.equal(w.state.selected, undefined, 'the lead is given back')
    assert.match(w.state.warnings.join(' '), /not saved there/)
    await sync.poll()
    assert.equal(w.state.warnings.length, 1, 'reported once')
    fail = false
    await sync.poll()
    assert.equal(fileMode(file), 'user-directed', 'written once the file can take it')
    assert.equal(sync.current, 'user-directed')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a service restart is not a first start: a pending preset change is still made', async () => {
  const dir = tempDir()
  try {
    const file = join(dir, 'settings.json')
    const w = world(file, { selected: 'os-optics-lead' })
    const sync = new DesignModeSync(w.ports)
    await sync.sync()
    w.state.selected = null as unknown as undefined // the registry restarts
    w.state.saved = w.state.committed = 'user-directed'
    await sync.sync()
    sync.dispose()
    assert.deepEqual(sync.state.pending && { mode: sync.state.pending.mode, switched: sync.state.pending.switched },
                     { mode: 'user-directed', switched: true })
    w.state.selected = 'os-optics-lead'
    const next = new DesignModeSync(w.ports, sync.state)
    await next.sync()
    assert.equal(next.current, 'user-directed')
    assert.equal(w.state.selected, undefined, 'the switch away from the lead is finished')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a lasting failure is logged once', async () => {
  const dir = tempDir()
  try {
    const w = world(join(dir, 'settings.json'))
    w.ports.writeVolatile = async () => { throw new Error('overridden by a home patch') }
    const sync = new DesignModeSync(w.ports)
    await sync.sync()
    await sync.poll()
    await sync.poll()
    assert.equal(w.state.warnings.length, 1)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('the header finds the workbench form by its own designMode field', async () => {
  const { designModeEntry } = await import('../../src/client/design-mode.ts')
  const form = { type: 'object', dict: { designMode: { type: 'union' } } }
  assert.equal(designModeEntry([{ ns: 'other', schema: { type: 'object', dict: { note: { description: 'designMode' } } } },
                                { ns: 'mine', schema: form }]), 'mine')
  assert.equal(designModeEntry([{ ns: 'mine', schema: form }, { ns: 'os-optics-workbench', schema: form }]),
               'os-optics-workbench')
  assert.equal(designModeEntry([{ ns: 'x', schema: null }]), undefined)
  // the wire form, serialised by reference, as settings/describe sends it
  const wire = { uid: 3, refs: { 1: { type: 'const', value: 'autonomous' }, 2: { type: 'union', list: [1] },
                                 3: { type: 'object', dict: { designMode: 2 } } } }
  const other = { uid: 2, refs: { 1: { type: 'string', meta: { description: 'designMode' } },
                                  2: { type: 'object', dict: { note: 1 } } } }
  assert.equal(designModeEntry([{ ns: 'other', schema: other }, { ns: 'renamed', schema: wire }]), 'renamed')
})
