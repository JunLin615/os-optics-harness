import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  BINDING_KEYS, CONTEXT_KEY, CONTRIBUTOR, NAME_KEY, PARENT_KEY, PRESET_KEY, REVIEW_EXPECTED_KEY, ROOT_KEY, VARIABLES,
  hostCallEnv, identityVariables, installIdentityEnv, rootSessionId, useBindingSource, type AgentLike, type HeaderLike,
  type IdentityContext,
} from '../../src/identity-env.ts'
import { BINDING_ENV } from '../../src/design-binding-contract.ts'

const lead: HeaderLike = { id: 'S-lead', agentPreset: 'os-optics-lead', isSeeded: false }
const commander: HeaderLike = { id: 'S-cmd', origin: 'subagent', parentSession: 'S-lead', agentPreset: 'os-optics-commander', isSeeded: false }
const staff: HeaderLike = { id: 'S-staff', origin: 'subagent', parentSession: 'S-cmd', agentPreset: 'os-optics-staff', isSeeded: false }
const forked: HeaderLike = { id: 'S-fork', origin: 'subagent', parentSession: 'S-lead', agentPreset: 'os-optics-lead', isSeeded: true }

function lookupOf(...headers: HeaderLike[]): (id: string) => HeaderLike | undefined {
  return id => headers.find(h => h.id === id)
}

test('the root is the top-level conversation, through every live helper level', () => {
  const lookup = lookupOf(lead, commander, staff)
  assert.equal(rootSessionId(lead, lookup), 'S-lead')
  assert.equal(rootSessionId(commander, lookup), 'S-lead')
  assert.equal(rootSessionId(staff, lookup), 'S-lead')
})

test('a parent that is not live ends the walk at its id; side and rewind Sessions are their own conversation', () => {
  assert.equal(rootSessionId(staff, lookupOf(staff)), 'S-cmd')
  assert.equal(rootSessionId({ id: 'S-side', origin: 'side', parentSession: 'S-lead' }, lookupOf(lead)), 'S-side')
  assert.equal(rootSessionId({ id: 'S-rw', origin: 'rewind', parentSession: 'S-lead' }, lookupOf(lead)), 'S-rw')
})

test('a parent cycle does not loop', () => {
  const a: HeaderLike = { id: 'A', origin: 'subagent', parentSession: 'B' }
  const b: HeaderLike = { id: 'B', origin: 'subagent', parentSession: 'A' }
  assert.ok(['A', 'B'].includes(rootSessionId(a, lookupOf(a, b))))
})

test('the root agent: its conversation, its preset and context root; no parent or name', () => {
  assert.deepEqual(identityVariables({ header: lead, root: 'S-lead', preset: 'os-optics-lead', name: 'lead' }), {
    [ROOT_KEY]: 'S-lead', [PRESET_KEY]: 'os-optics-lead', [CONTEXT_KEY]: 'root',
  })
})

test('a fresh helper and a forked helper are told apart; the provider wins over the seeded flag', () => {
  const fresh = identityVariables({ header: staff, root: 'S-lead', preset: 'os-optics-staff', name: 'cmd/staff-1', provider: 'spawn' })
  assert.deepEqual(fresh, {
    [ROOT_KEY]: 'S-lead', [PRESET_KEY]: 'os-optics-staff', [PARENT_KEY]: 'S-cmd', [NAME_KEY]: 'cmd/staff-1', [CONTEXT_KEY]: 'fresh',
  })
  assert.equal(identityVariables({ header: forked, root: 'S-lead' })[CONTEXT_KEY], 'fork')
  assert.equal(identityVariables({ header: forked, root: 'S-lead', provider: 'spawn' })[CONTEXT_KEY], 'fresh')
  assert.equal(identityVariables({ header: { ...commander, isSeeded: undefined }, root: 'S-lead' })[CONTEXT_KEY], undefined)
})

test('the preset falls back to the Session header; the review flag appears only when expected', () => {
  assert.equal(identityVariables({ header: commander, root: 'S-lead' })[PRESET_KEY], 'os-optics-commander')
  assert.equal(identityVariables({ header: { id: 'x' }, root: 'x' })[PRESET_KEY], undefined)
  assert.equal(identityVariables({ header: lead, root: 'S-lead' })[REVIEW_EXPECTED_KEY], undefined)
  assert.equal(identityVariables({ header: lead, root: 'S-lead', reviewExpected: true })[REVIEW_EXPECTED_KEY], '1')
})

test('the contributor declares DSH_ keys only, none reserved, and resolves only declared keys', () => {
  for (const key of Object.keys(VARIABLES)) {
    assert.match(key, /^DSH_[A-Z][A-Z0-9_]*$/)
    assert.notEqual(key, 'DSH_SESSION_ID')
  }
  let registered: { name: string; variables: Record<string, unknown>; resolve(e: { agent?: AgentLike }): Record<string, string> } | undefined
  const services: Record<string, unknown> = {
    sessions: { get: (id: string) => ({ header: [lead, commander, staff].find(h => h.id === id) }) },
    agentPresets: { composedPreset: () => 'os-optics-staff' },
    subagents: { namesOf: () => ({ self: 'cmd/staff-1', parent: 'cmd' }) },
  }
  const listeners: ((info: { id: string; provider: string }) => void)[] = []
  const ctx: IdentityContext = {
    get: name => services[name],
    on: (_event, listener) => { listeners.push(listener) },
    inject: (_names, callback) => {
      callback({ ...ctx, shellEnv: { register: (c) => { registered = c as typeof registered; return () => {} } } })
    },
  }
  installIdentityEnv(ctx, { reviewExpected: root => root === 'S-lead' })
  assert.equal(registered?.name, CONTRIBUTOR)
  for (const listener of listeners) listener({ id: 'S-staff', provider: 'spawn' })
  const env = registered!.resolve({ agent: { id: 'S-staff', session: { header: staff }, ctx: {} } })
  for (const key of Object.keys(env)) assert.ok(Object.hasOwn(VARIABLES, key), key)
  assert.equal(env[ROOT_KEY], 'S-lead')
  assert.equal(env[CONTEXT_KEY], 'fresh')
  assert.equal(env[REVIEW_EXPECTED_KEY], '1')
  // No agent, or services that throw: nothing, never an exception.
  assert.deepEqual(registered!.resolve({}), {})
  services.agentPresets = { composedPreset: () => { throw new Error('gone') } }
  services.subagents = { namesOf: () => { throw new Error('gone') } }
  const degraded = registered!.resolve({ agent: { id: 'S-staff', session: { header: staff }, ctx: {} } })
  assert.equal(degraded[PRESET_KEY], 'os-optics-staff')
  assert.equal(degraded[NAME_KEY], undefined)
})

const boundEnv = {
  [BINDING_ENV.design]: 'd-0123456789ab', [BINDING_ENV.workspace]: '/w/ws', [BINDING_ENV.variant]: 'v-wide',
  [BINDING_ENV.base]: 'abcdef12', [BINDING_ENV.source]: 'd-aaaaaaaaaaaa@abcdef12',
  [BINDING_ENV.dir]: '/w/ws/designs/wide-456789ab/variants/v-wide',
}

test('the six binding variables are declared, and present only for a bound agent', () => {
  assert.deepEqual([...BINDING_KEYS], ['DSH_OSO_DESIGN_ID', 'DSH_OSO_DESIGN_WORKSPACE', 'DSH_OSO_DESIGN_VARIANT',
    'DSH_OSO_DESIGN_BASE', 'DSH_OSO_DESIGN_SOURCE', 'DSH_OSO_DESIGN_DIR'])
  for (const key of BINDING_KEYS) assert.ok(Object.hasOwn(VARIABLES, key), key)
  const bound = identityVariables({ header: lead, root: 'S-lead', designEnv: boundEnv })
  for (const key of BINDING_KEYS) assert.equal(bound[key], boundEnv[key])
  for (const designEnv of [undefined, null, {}, { [BINDING_ENV.workspace]: '/w/ws' }]) {
    const unbound = identityVariables({ header: lead, root: 'S-lead', designEnv })
    for (const key of BINDING_KEYS) assert.equal(unbound[key], undefined, `${key} ${JSON.stringify(designEnv)}`)
  }
})

test('hostCallEnv drops inherited binding values and carries the agent\'s own binding, or none when unbound', () => {
  const base = { PATH: '/bin', DSH_OSO_DESIGN_ID: 'd-ffffffffffff', DSH_OSO_DESIGN_VARIANT: 'stale', DSH_SESSION_ID: 'x' }
  const dispose = useBindingSource(id => (id === 'S-lead' ? boundEnv : {}))
  try {
    const bound = hostCallEnv(base, { header: lead, root: 'S-lead' })
    assert.equal(bound.PATH, '/bin')
    assert.equal(bound.DSH_SESSION_ID, 'S-lead')
    for (const key of BINDING_KEYS) assert.equal(bound[key], boundEnv[key])
    const other = hostCallEnv(base, { header: { id: 'S-other' }, root: 'S-other' })
    for (const key of BINDING_KEYS) assert.equal(other[key], undefined, key)
    // An explicit fact wins over the lookup: null = unbound, a value = that design (the run publisher's `show`).
    const cleared = hostCallEnv(base, { header: lead, root: 'S-lead', designEnv: null })
    for (const key of BINDING_KEYS) assert.equal(cleared[key], undefined, key)
    const explicit = hostCallEnv(base, { header: { id: 'S-other' }, root: 'S-other', designEnv: { [BINDING_ENV.design]: 'd-111111111111', [BINDING_ENV.workspace]: '/w' } })
    assert.equal(explicit.DSH_OSO_DESIGN_ID, 'd-111111111111')
    assert.equal(explicit.DSH_OSO_DESIGN_VARIANT, undefined)
  } finally {
    dispose()
  }
  // A source that throws: unbound, never an exception.
  const disposeBad = useBindingSource(() => { throw new Error('gone') })
  try {
    assert.equal(hostCallEnv(base, { header: lead, root: 'S-lead' }).DSH_OSO_DESIGN_ID, undefined)
  } finally {
    disposeBad()
  }
})

test('the shell contributor resolves the calling agent\'s binding (a helper: its own lookup answer)', () => {
  let registered: { resolve(e: { agent?: AgentLike }): Record<string, string> } | undefined
  const ctx: IdentityContext = {
    get: name => (name === 'sessions' ? { get: (id: string) => ({ header: [lead, commander].find(h => h.id === id) }) } : undefined),
    on: () => {},
    inject: (_names, callback) => { callback({ ...ctx, shellEnv: { register: (c) => { registered = c; return () => {} } } }) },
  }
  installIdentityEnv(ctx)
  const dispose = useBindingSource(id => (id === 'S-cmd' ? boundEnv : {}))
  try {
    const helper = registered!.resolve({ agent: { id: 'S-cmd', session: { header: commander }, ctx: {} } })
    assert.equal(helper.DSH_OSO_DESIGN_ID, 'd-0123456789ab')
    assert.equal(helper.DSH_OSO_DESIGN_VARIANT, 'v-wide')
    const leadEnv = registered!.resolve({ agent: { id: 'S-lead', session: { header: lead }, ctx: {} } })
    for (const key of BINDING_KEYS) assert.equal(leadEnv[key], undefined, key)
  } finally {
    dispose()
  }
})
