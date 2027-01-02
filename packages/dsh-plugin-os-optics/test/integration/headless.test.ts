/** The actual one-shot driver, on a private profile with a scripted loopback model. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { readTrial } from '../../src/farema.ts'
import { CHECKPOINT_KIND, CORRECTIVE_KIND } from '../../src/team-observer.ts'
import { fixture, type Row } from '../support/headless-run.ts'
// @ts-expect-error -- plain ESM harness without declarations
import { PKG_DIR, readJsonl } from '../harness/runtime.mjs'
// @ts-expect-error -- plain ESM mock
import { scriptMarker } from '../fixtures/mock-model/server.mjs'

const shim = join(PKG_DIR, 'test/fixtures/kit-shim')
const solo = '[os-optics-mock:harmless-tool]'
const delegate = (role?: string) => scriptMarker({
  steps: [[{ tool: 'subagent', args: {
    name: 'second', description: 'Read the objective facts', agent_preset: role,
    prompt: scriptMarker({ steps: [], final: 'An independent judgement.' }),
  } }]], final: 'Answer after delegation.',
})
test('CLI list_agents observes product defaults or an explicit profile and starts nobody', async t => {
  for (const limit of [16, 2]) {
    const rows = limit === 16 ? '' : '- id: subagent\n  config: { maxActiveSubagents: 2 }\n'
    const { run } = await fixture(t, { rows })
    const result = await run(scriptMarker({ steps: [[{ tool: 'list_agents', args: {} }]], final: 'OK' }))
    result.ok()
    const answer = result.requests.at(-1)?.toolResult
    assert.match(answer, new RegExp('running=0, limit=' + limit))
    assert.match(answer, /remainingAgentSlots/)
    assert.match(answer, /"callerVisibleActiveBackgroundJobs":0/)
    assert.equal(result.children.length, 0)
  }
})

test('default CLI mounts a real lead and scoped staff, waits for the child, and resumes the exact root', async t => {
  const { run } = await fixture(t)
  const first = await run(delegate('os-optics-staff'), { stdin: true })
  first.ok()
  assert.equal(first.trace[0]?.agentPreset, 'os-optics-lead')
  assert.equal(first.trace.find(row => row.type === 'team/mode')?.data.enabled, true)
  assert.equal(first.requests[0]?.osRole, 'lead')
  assert.ok(first.requests[0]?.toolNames.includes('requirement'))
  assert.equal(first.requests[0]?.trial, null)
  assert.equal(first.children.length, 1, first.diagnostic)
  assert.equal(first.children[0]?.header.agentPreset, 'os-optics-staff')
  const staff = first.requests.find(row => row.osRole === 'temporary staff')
  assert.ok(staff?.toolNames.includes('read'))
  for (const denied of ['write', 'edit', 'apply_patch', 'subagent', 'subagent_fork', 'workflow']) {
    assert.ok(!staff?.toolNames.includes(denied), denied)
  }
  assert.equal(first.events.at(-1)?.text, 'Answer after delegation.')
  const again = await run(solo, { resume: first.id })
  again.ok()
  assert.equal(again.id, first.id)
  assert.equal(again.trace.filter(row => row.type === 'plugin:os-optics/headless').length, 1)
  const child = await run(solo, { resume: first.children[0]?.header.id })
  assert.equal(child.code, 1)
  assert.equal(child.requests.length, 0)
})

test('an answer survives a later turn that fails, and the run still ends as failed', async t => {
  const { run } = await fixture(t)
  // The helper's message wakes the lead after its answer; the model then refuses that turn.
  const task = scriptMarker({
    steps: [[{ tool: 'subagent', args: { name: 'second', description: 'Read the objective facts', agent_preset: 'os-optics-staff',
      prompt: scriptMarker({ steps: [], final: 'An independent judgement.' }) } }]],
    final: 'The whole answer.', thenHttp: 400,
  })
  const result = await run(task)
  assert.deepEqual(result.trace.filter(row => row.type === 'turn/end').map(row => row.data.reason.kind), ['completed', 'error'], result.diagnostic)
  assert.equal(result.code, 1)
  assert.equal(result.events.at(-1)?.type, 'final')
  assert.equal(result.events.at(-1)?.reason.kind, 'error')
  assert.equal(result.events.at(-1)?.text, 'The whole answer.')
  assert.match(result.stderr, /a later turn did not complete/)
  const text = await run(task, { plain: true })
  assert.equal(text.code, 1)
  assert.equal(text.stdout, 'The whole answer.\n')
})

test('L0 blocks delegation, L1 permits ordinary helpers, and an experiment cannot change on resume', async t => {
  const { run } = await fixture(t)
  const l0 = await run(delegate(), { trial: '{"team_arch":"off"}', lan: true })
  l0.ok()
  assert.ok(l0.requests.some(row => /disabled by the experiment/.test(row.toolResult)))
  assert.ok(l0.requests.every(row => !row.toolNames.includes('web_search') && !row.toolNames.includes('web_fetch')))
  assert.equal(l0.children.length, 0)
  assert.ok(!l0.trace.some(row => row.type === 'team/mode' && row.data.enabled))
  const l1 = '{"team_arch":"conventional_ma"}'
  const cross = await run(solo, { resume: l0.id, trial: l1 })
  assert.equal(cross.code, 1)
  assert.match(cross.stdout, /FAREMA assignment differs/)
  assert.equal(cross.requests.length, 0)
  const ordinary = await run(delegate(), { trial: l1 })
  ordinary.ok()
  assert.equal(ordinary.children.length, 1)
  assert.equal(ordinary.children[0]?.header.agentPreset, 'standard')
  assert.ok(ordinary.requests.every(row => row.osRole === null))
  assert.ok(!ordinary.trace.some(row => row.type === 'team/mode' && row.data.enabled))
})

test('L2 and L3 carry the assignment to every model call, reject masked roles and malformed inputs', async t => {
  const { run } = await fixture(t)
  const full = await run(delegate('os-optics-secretary'), { trial: '{}' })
  full.ok()
  assert.equal(full.children[0]?.header.agentPreset, 'os-optics-secretary')
  assert.ok(full.requests.some(row => row.osRole === 'secretary'))
  const trial = '{"mission_review":"full_history","secretary_handoff":false}'
  const masked = await run(delegate('os-optics-secretary'), { trial })
  masked.ok()
  assert.equal(masked.children.length, 0)
  assert.ok(masked.requests.some(row => /disabled by the experiment/.test(row.toolResult)))
  for (const [result, raw] of [[full, '{}'], [masked, trial]] as const) {
    const digest = readTrial({ OS_OPTICS_FAREMA: raw })!.sha256
    assert.ok(result.requests.every(row => row.trial === digest))
    assert.equal(result.trace.find(row => row.type === 'plugin:os-optics/headless')?.data.sha256, digest)
  }
  const malformed = await run(solo, { trial: '{"host_guard":"false"}' })
  assert.equal(malformed.code, 1)
  assert.equal(malformed.events[0]?.type, 'error')
  assert.match(malformed.stdout, /OS_OPTICS_FAREMA/)
  assert.equal(malformed.requests.length, 0)
})

test('a previous generic CLI session can continue outside trials, with clean text output', async t => {
  const { run } = await fixture(t)
  const old = await run(solo, { legacy: true })
  old.ok()
  const migrated = await run(solo, { resume: old.id })
  migrated.ok()
  assert.equal(migrated.id, old.id)
  // A resumed prompt adds the persona as a system delta. Its provider may
  // transmit the delta as a reminder while keeping the original prefix.
  assert.ok(migrated.trace.some(row => row.type === 'system/message'
    && JSON.stringify(row.data).includes('the lead of an OS Optics optical design team')))
  assert.ok(migrated.trace.some(row => row.type === 'agent-preset/selected' && row.data.agentPreset === 'os-optics-lead'))
  assert.equal(migrated.trace.find(row => row.type === 'team/mode')?.data.enabled, true)
  const text = await run(solo, { plain: true, resume: old.id })
  text.ok()
  assert.match(text.stdout.trim(), /^MOCK-FINAL: [^\n]+$/)
})

for (const guard of [true, false]) {
  test('headless guard ' + guard + ' controls real corrective staff starts and Kit calls', async t => {
      const { run, workspace } = await fixture(t)
      mkdirSync(join(workspace, 'scripts'))
      writeFileSync(join(workspace, 'scripts/_common.py'), '# managed workspace marker\n')
      copyFileSync(join(shim, 'outcome.py'), join(workspace, 'scripts/outcome.py'))
      const result = await run('[os-optics-mock-team:team-solo]', { trial: JSON.stringify({ host_guard: guard }) })
      result.ok()
      const count = guard ? 1 : 0
      for (const kind of [CHECKPOINT_KIND, CORRECTIVE_KIND]) {
        assert.equal(result.trace.filter(row => row.data?.source?.kind === kind).length, count, result.diagnostic)
      }
      const calls: Row[] = readJsonl(join(workspace, '.oso-shim/kit.jsonl'))
      const starts = calls.filter(row => row.argv.slice(0, 4).join(' ') === 'team review start optical')
      assert.equal(starts.length, count, JSON.stringify(result.trace.filter(row => row.data?.source?.kind === CORRECTIVE_KIND)))
      assert.equal(result.children.length, count)
      assert.ok(calls.length > 3)
      for (const row of calls) assert.equal(JSON.parse(row.env.DSH_OSO_FAREMA).host_guard, guard, row.argv.join(' '))
      if (guard) {
        const staff = calls.find(row => row.env.DSH_OSO_PRESET === 'os-optics-staff')!
        assert.equal(staff.env.DSH_OSO_CONTEXT, 'fresh')
        assert.equal(staff.env.DSH_OSO_PARENT_SESSION_ID, result.id)
        assert.equal(staff.argv.join(' '), 'team review submit R1 --stage initial judgement.md')
        assert.ok(JSON.stringify(readJsonl(result.children[0]!.file)).includes('REVIEW_STAGE_ONE'))
      }
    })
}

test('a different Kit assignment blocks corrective dispatch before review creation', async t => {
    const { run, workspace } = await fixture(t)
    mkdirSync(join(workspace, '.oso-shim'))
    writeFileSync(join(workspace, '.oso-shim/wrong-assignment'), 'mismatch')
    mkdirSync(join(workspace, 'scripts'))
    writeFileSync(join(workspace, 'scripts/_common.py'), '# managed workspace marker\n')
    copyFileSync(join(shim, 'outcome.py'), join(workspace, 'scripts/outcome.py'))
    const result = await run('[os-optics-mock-team:team-solo]', { trial: '{}' })
    result.ok()
    const calls: Row[] = readJsonl(join(workspace, '.oso-shim/kit.jsonl'))
    assert.ok(calls.some(row => row.argv.join(' ') === 'mode farema'))
    assert.ok(!calls.some(row => row.argv.slice(0, 3).join(' ') === 'team review start'))
    assert.ok(JSON.stringify(result.trace).includes('FAREMA_PROFILE_MISMATCH'))
    assert.equal(result.children.length, 0)
  })
