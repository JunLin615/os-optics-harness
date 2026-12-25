/**
 * The policy's Host wiring (`src/policy-host.ts`) against a runtime double: the default-preset check and its
 * migration, and Agent Teams mode for new Sessions. The real runtime is covered by
 * `test/integration/policy-runtime.test.ts`.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { installPolicy, type Agent } from '../../src/policy-host.ts'
import { LEAD_PRESET } from '../../src/policy.ts'

type Listener = (...args: any[]) => any

/** A runtime double: the settings rows, the preset registry, Agent Teams, and the Host events. */
function runtime(options: { selected?: string; designMode?: string; policyPreset?: string; lead?: boolean;
                            trial?: object; failTeams?: boolean; file?: string } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'oso-policy-host-'))
  const env = { ...(options.trial ? { OS_OPTICS_FAREMA: JSON.stringify(options.trial) } : {}), OS_OPTICS_USER_SETTINGS: join(dir, 'settings.json') }
  // The settings file as it is when the Host starts (the first check runs at start).
  if (options.file !== undefined) writeFileSync(env.OS_OPTICS_USER_SETTINGS, options.file)
  const own: Record<string, unknown> = {}
  if (options.designMode !== undefined) own.designMode = options.designMode
  if (options.policyPreset !== undefined) own.policyPreset = options.policyPreset
  const registry: Record<string, unknown> = options.selected === undefined ? {} : { selectedDefault: options.selected }
  const listeners = new Map<string, Listener[]>()
  const warnings: string[] = []
  const teamCalls: [string, boolean][] = []
  const disposers: (() => void)[] = []
  let described = 0
  const settings = {
    describe: () => (described++, [{ ns: 'os-optics-workbench', value: { ...own } }, { ns: 'agent-preset-registry', value: { ...registry } }]),
    mutate: async (ns: string, ops: { op: string; path: string[]; value?: unknown }[]) => {
      const target = ns === 'agent-preset-registry' ? registry : own
      for (const op of ops) {
        if (op.op === 'set') target[op.path[0]!] = op.value
        else delete target[op.path[0]!]
      }
    },
  }
  const sessions = new Map<string, { events: { type: string; seq: number; data?: unknown }[]; preset?: string }>()
  const agentPresets = {
    get defaultId() { return (registry.selectedDefault as string | undefined) ?? 'standard' },
    list: async () => options.lead === false ? [{ id: 'standard' }] : [{ id: 'standard' }, { id: LEAD_PRESET }],
    composedPreset: (ctx: { preset?: string }) => ctx.preset,
    presetForSession: () => null,
  }
  const agentTeams = {
    setEnabled: async (agent: Agent, enabled: boolean) => {
      if (options.failTeams) throw new Error('flush failed')
      const log = sessions.get(agent.id)!.events
      const current = [...log].reverse().find(e => e.type === 'team/mode')
      if ((current?.data as { enabled?: boolean } | undefined)?.enabled !== enabled) {
        log.push({ type: 'team/mode', seq: log.length, data: { enabled } })
      }
      teamCalls.push([agent.id, enabled])
    },
  }
  const agents = new Map<string, Agent>()
  const services = {
    settings, agentPresets, agentTeams, agents: {
      get: (id: string) => agents.get(id),
      turnBoundaryOf: (session: Agent['session']) => ({ openTurnStartSeq: null, lastTurn: sessions.get(session.id)!.events.filter(e => e.type === 'turn/start').length }),
    },
    subagents: { rootOf: (agent: Agent) => agent },
    connection: { fetch: { register: () => async () => undefined } },
  }
  const ctx = {
    logger: { warn: (message: string, ...args: unknown[]) => { warnings.push([message, ...args].join(' ')) }, info: () => undefined },
    fiber: { entry: { options: { id: 'os-optics-workbench' } } },
    inject: (_names: string[], callback: (child: unknown) => void) => {
      callback({
        ...services,
        effect: (execute: () => () => void) => { disposers.push(execute()) },
        on: (event: string, listener: Listener) => { listeners.set(event, [...(listeners.get(event) ?? []), listener]) },
      })
    },
  }
  const config = { designMode: { get: () => own.designMode }, policyPreset: { get: () => own.policyPreset } }
  const host = installPolicy(ctx as never, config, env)
  const emit = async (event: string, ...args: unknown[]) => {
    for (const listener of listeners.get(event) ?? []) await listener(...args)
  }
  const newSession = (id: string, preset: string | undefined, header: { origin?: string } = {},
                      events: { type: string; seq: number; data?: unknown }[] = []): Agent => {
    sessions.set(id, { events, preset })
    const agent: Agent = {
      id,
      ctx: { preset },
      session: {
        id, header, inheritedEventCount: 0,
        readEvents: async (from = 0) => sessions.get(id)!.events.slice(from),
      },
    }
    agents.set(id, agent)
    return agent
  }
  const teamMode = (id: string): boolean | undefined =>
    ([...sessions.get(id)!.events].reverse().find(e => e.type === 'team/mode')?.data as { enabled?: boolean } | undefined)?.enabled
  /** The user's own selection (the model menu's "Use Agent Teams"), appended as the runtime does. */
  const userToggle = (id: string, enabled: boolean): void => {
    const log = sessions.get(id)!.events
    log.push({ type: 'team/mode', seq: log.length, data: { enabled } })
  }
  return {
    described: () => described,
    env, own, registry, warnings, teamCalls, host, emit, newSession, teamMode, userToggle,
    setMode: (mode: string | undefined) => {
      writeFileSync(env.OS_OPTICS_USER_SETTINGS, JSON.stringify(mode === undefined ? {} : { schema: 'os-optics-kit.settings', schema_version: 1, design_mode: mode }))
    },
    close: () => { for (const dispose of disposers) dispose(); rmSync(dir, { recursive: true, force: true }) },
  }
}

const settle = () => new Promise(resolve => setImmediate(resolve))

test('FAREMA control arms leave the generic preset and respect a user selection', async () => {
  for (const arch of ['off', 'conventional_ma']) {
    const trial = { team_arch: arch }
    const rt = runtime({ trial, selected: LEAD_PRESET, policyPreset: LEAD_PRESET })
    try {
      await rt.host.checkPreset()
      assert.equal(rt.registry.selectedDefault, undefined)
      const agent = rt.newSession('lead', LEAD_PRESET)
      await rt.emit('agent/created', { agent, source: 'startup' })
      assert.deepEqual(rt.teamCalls, [])
    } finally { rt.close() }
    const custom = runtime({ trial, selected: 'custom' })
    try {
      await custom.host.checkPreset()
      assert.equal(custom.registry.selectedDefault, 'custom')
    } finally { custom.close() }
  }
})

test('first start: Autonomous makes the lead the default and records that the policy wrote it; no file is created', async () => {
  const rt = runtime()
  try {
    await rt.host.checkPreset()
    assert.equal(rt.registry.selectedDefault, LEAD_PRESET)
    assert.equal(rt.own.policyPreset, LEAD_PRESET)
    rt.setMode('user-directed')
    await rt.host.checkPreset()
    assert.equal(rt.registry.selectedDefault, undefined, 'User-Directed gives the policy\'s lead back')
    assert.equal(rt.own.policyPreset, undefined)
  } finally { rt.close() }
})

test('a preset the user picked survives every switch of the mode', async () => {
  const rt = runtime()
  try {
    await rt.host.checkPreset()
    rt.registry.selectedDefault = 'standard' // Settings -> Agent presets -> Make default
    for (const mode of ['user-directed', 'autonomous', 'user-directed', 'autonomous']) {
      rt.setMode(mode)
      await rt.host.checkPreset()
      assert.equal(rt.registry.selectedDefault, 'standard', `after ${mode}`)
    }
    assert.deepEqual(rt.warnings, [])
  } finally { rt.close() }
})

test('a check with nothing new does not read every settings form again; a reported change of the default is seen', async () => {
  const rt = runtime()
  try {
    await rt.host.checkPreset() // the check at start, which makes the lead the default
    await rt.host.checkPreset()
    const before = rt.described()
    for (let i = 0; i < 20; i++) await rt.host.checkPreset()
    await rt.emit('settings/document-updated', 'locale')
    await rt.host.checkPreset()
    assert.equal(rt.described(), before, 'nor does a change of another setting')
    // The person makes the deployment's own default their pick, then withdraws it: the default stays the same preset.
    rt.registry.selectedDefault = 'standard'
    await rt.host.checkPreset()
    assert.equal(rt.registry.selectedDefault, 'standard')
    rt.registry.selectedDefault = undefined
    await rt.emit('settings/document-updated', 'agent-preset-registry')
    await rt.host.checkPreset()
    assert.equal(rt.registry.selectedDefault, LEAD_PRESET)
  } finally { rt.close() }
})

test('without the lead preset nothing is written', async () => {
  const rt = runtime({ lead: false })
  try {
    await rt.host.checkPreset()
    assert.equal(rt.registry.selectedDefault, undefined)
    assert.equal(rt.own.policyPreset, undefined)
  } finally { rt.close() }
})

test('migration: the 0.3.0 User-Directed mirror moves to the Kit file once, and a lead the user picked there stays', async () => {
  // 0.3.0 gave its lead back when the mode switched to User-Directed, so a lead beside that mirror is the user's pick.
  const rt = runtime({ designMode: 'user-directed', selected: LEAD_PRESET })
  try {
    await rt.host.checkPreset()
    assert.equal(JSON.parse(readFileSync(rt.env.OS_OPTICS_USER_SETTINGS, 'utf8')).design_mode, 'user-directed')
    assert.equal(rt.own.designMode, undefined, 'the old field is cleared')
    assert.equal(rt.registry.selectedDefault, LEAD_PRESET, 'the user\'s own lead default is kept')
    assert.equal(rt.own.policyPreset, undefined, 'and not adopted as the policy\'s')
    // Once: a later `os-optics-kit mode clear` holds.
    rt.setMode(undefined)
    await rt.host.checkPreset()
    assert.equal(JSON.parse(readFileSync(rt.env.OS_OPTICS_USER_SETTINGS, 'utf8')).design_mode, undefined)
    assert.equal(rt.registry.selectedDefault, LEAD_PRESET)
  } finally { rt.close() }
})

test('migration: the lead the 0.3.0 plugin wrote in Autonomous becomes policy-owned and is given back in User-Directed', async () => {
  const rt = runtime({ designMode: 'autonomous', selected: LEAD_PRESET })
  try {
    await rt.host.checkPreset()
    assert.equal(rt.own.designMode, undefined, 'the old field is cleared')
    assert.equal(rt.own.policyPreset, LEAD_PRESET, 'adopted as the policy\'s')
    assert.equal(rt.registry.selectedDefault, LEAD_PRESET)
    rt.setMode('user-directed')
    await rt.host.checkPreset()
    assert.equal(rt.registry.selectedDefault, undefined)
  } finally { rt.close() }
})

test('migration: a file that already holds the mode wins, and an unreadable file is left for later', async () => {
  const rt = runtime({ designMode: 'user-directed',
                      file: JSON.stringify({ schema: 'os-optics-kit.settings', schema_version: 1, design_mode: 'autonomous' }) })
  try {
    await rt.host.checkPreset()
    assert.equal(JSON.parse(readFileSync(rt.env.OS_OPTICS_USER_SETTINGS, 'utf8')).design_mode, 'autonomous')
    assert.equal(rt.own.designMode, undefined)
  } finally { rt.close() }
  const broken = runtime({ designMode: 'user-directed', file: '{oops' })
  try {
    await broken.host.checkPreset()
    assert.equal(readFileSync(broken.env.OS_OPTICS_USER_SETTINGS, 'utf8'), '{oops', 'never rewritten')
    assert.equal(broken.own.designMode, 'user-directed', 'kept until the file can take it')
    assert.match(broken.warnings.join('\n'), /not JSON; using the default/)
  } finally { broken.close() }
})

test('a new root Session on the lead in Autonomous starts with Agent Teams on; others are left alone', async () => {
  const rt = runtime()
  try {
    const lead = rt.newSession('lead', LEAD_PRESET)
    await rt.emit('agent/created', { agent: lead, source: 'startup' })
    assert.equal(rt.teamMode('lead'), true)
    const standard = rt.newSession('standard', 'standard')
    await rt.emit('agent/created', { agent: standard, source: 'startup' })
    assert.equal(rt.teamMode('standard'), undefined)
    const resumed = rt.newSession('resumed', LEAD_PRESET, {}, [{ type: 'turn/start', seq: 0 }])
    await rt.emit('agent/created', { agent: resumed, source: 'resume' })
    assert.equal(rt.teamMode('resumed'), undefined, 'a resumed Session is never changed')
    const helper = rt.newSession('helper', LEAD_PRESET, { origin: 'subagent' })
    await rt.emit('agent/created', { agent: helper, source: 'startup' })
    assert.equal(rt.teamMode('helper'), undefined)
    const off = rt.newSession('off', LEAD_PRESET, {}, [{ type: 'team/mode', seq: 0, data: { enabled: false } }])
    await rt.emit('agent/created', { agent: off, source: 'startup' })
    assert.equal(rt.teamMode('off'), false, 'a saved choice wins')
    rt.setMode('user-directed')
    const directed = rt.newSession('directed', LEAD_PRESET)
    await rt.emit('agent/created', { agent: directed, source: 'startup' })
    assert.equal(rt.teamMode('directed'), undefined, 'User-Directed starts no team')
  } finally { rt.close() }
})

test('a stored Session that never ran is as new as one just made when it is resumed', async () => {
  const rt = runtime()
  try {
    const reused = rt.newSession('reused', LEAD_PRESET)
    await rt.emit('agent/created', { agent: reused, source: 'resume' })
    assert.equal(rt.teamMode('reused'), true)
    const off = rt.newSession('off', LEAD_PRESET, {}, [{ type: 'team/mode', seq: 0, data: { enabled: false } }])
    await rt.emit('agent/created', { agent: off, source: 'resume' })
    assert.equal(rt.teamMode('off'), false, 'the user\'s off stays off')
    // Its preset can still change before the first turn, as in a new one.
    const later = rt.newSession('later', 'standard')
    await rt.emit('agent/created', { agent: later, source: 'resume' })
    assert.equal(rt.teamMode('later'), undefined)
    await rt.emit('agent-preset/selected', 'later', LEAD_PRESET)
    await settle(); await settle()
    assert.equal(rt.teamMode('later'), true)
  } finally { rt.close() }
})

test('a failure to switch Agent Teams on is logged and never fails the Session', async () => {
  const rt = runtime({ failTeams: true })
  try {
    const lead = rt.newSession('lead', LEAD_PRESET)
    await rt.emit('agent/created', { agent: lead, source: 'startup' })
    assert.match(rt.warnings.join('\n'), /Agent Teams mode was not changed.*flush failed/)
  } finally { rt.close() }
})

test('a blank Session\'s preset change before its first turn: decided again, the user\'s toggle kept', async () => {
  const rt = runtime()
  try {
    const a = rt.newSession('a', LEAD_PRESET)
    await rt.emit('agent/created', { agent: a, source: 'startup' })
    await rt.emit('agent-preset/selected', 'a', 'standard')
    await settle(); await settle()
    assert.equal(rt.teamMode('a'), false, 'the policy takes back what it enabled')
    await rt.emit('agent-preset/selected', 'a', LEAD_PRESET)
    await settle(); await settle()
    assert.equal(rt.teamMode('a'), true, 'and enables it again for the lead')

    // The user turns Team mode off in the model menu, then switches presets: their choice stays.
    const b = rt.newSession('b', LEAD_PRESET)
    await rt.emit('agent/created', { agent: b, source: 'startup' })
    rt.userToggle('b', false)
    await rt.emit('agent-preset/selected', 'b', 'standard')
    await rt.emit('agent-preset/selected', 'b', LEAD_PRESET)
    await settle(); await settle()
    assert.equal(rt.teamMode('b'), false, 'the user\'s off stays off')

    // Once the first turn starts, the Session is never changed again.
    const c = rt.newSession('c', LEAD_PRESET)
    await rt.emit('agent/created', { agent: c, source: 'startup' })
    await rt.emit('agent/status', { agent: c, status: 'running' })
    await rt.emit('agent-preset/selected', 'c', 'standard')
    await settle(); await settle()
    assert.equal(rt.teamMode('c'), true)

    // A blank Session created in User-Directed and switched to the lead stays off.
    rt.setMode('user-directed')
    const d = rt.newSession('d', 'standard')
    await rt.emit('agent/created', { agent: d, source: 'startup' })
    await rt.emit('agent-preset/selected', 'd', LEAD_PRESET)
    await settle(); await settle()
    assert.equal(rt.teamMode('d'), undefined)
  } finally { rt.close() }
})
