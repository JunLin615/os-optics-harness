import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  CONTEXT_KEY, CONTRIBUTOR, NAME_KEY, PARENT_KEY, PRESET_KEY, REVIEW_EXPECTED_KEY, ROOT_KEY, VARIABLES,
  identityVariables, installIdentityEnv, rootSessionId, type AgentLike, type HeaderLike, type IdentityContext,
} from '../../src/identity-env.ts'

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
