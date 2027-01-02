/**
 * The one OS Optics policy in the real pinned runtime with the product composition
 * (`startWorkbenchRuntime({ composition: true })`: the launcher's `--patch` overlays, the plugin and its bundle
 * patch, the deterministic mock model). No browser.
 *
 * - A new Autonomous root on the lead has Agent Teams on before its first step, and its first model request carries
 *   the team tools; a User-Directed root does not; a user's explicit off stays off; a resumed Session is untouched.
 * - One depth setting: lead -> commander -> staff works at the product default; with Settings depth 1 (a profile
 *   write the runtime accepts) the commander's own start fails `DEPTH_EXCEEDED`; Reset restores the default.
 * - Staff are denied the shared task board; the lead is not.
 * - Parallel-safe calls in one step overlap, shell calls in the same step stay one at a time (they write, so they run in
 *   the design folder the conversation's first write registered).
 *
 * The plugin tarball comes from `OS_OPTICS_WB_TARBALL`, else this test builds and packs it.
 */
import { after, before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
// @ts-expect-error -- plain ESM harness without declarations
import { PKG_DIR, startWorkbenchRuntime } from '../harness/runtime.mjs'
import { either, sh } from '../support/agent-shell.ts'
import { pluginTarball } from '../support/plugin-tarball.ts'
// @ts-expect-error -- plain ESM fixture without declarations
import { scriptMarker } from '../fixtures/mock-model/server.mjs'
import { DENIAL_INFO, STAFF_DENIAL_INFO } from '../../src/autonomy-guard.ts'
import { LEAD_PRESET, TUNING } from '../../src/policy.ts'
import { DESIGN_MODE_PATH } from '../../src/policy-contract.ts'

type Rec = { seq: number; time: number; type: string; data?: any }
type MockEntry = { seq: number; classification: string; toolNames: string[]; start?: number; end?: number; path?: string; brief?: string }
interface Runtime {
  root: string
  dshHome: string
  workspace: string
  origin: string
  cookie: string
  api(namespace: string, method: string, request?: unknown, options?: { args?: unknown }): Promise<any>
  registration: { workspace: { workspaceId: string } }
  sessionTrace(sessionId: string): Rec[]
  childTraces(sessionId: string): { sessionId: string; parentSessionId: string; trace: Rec[] }[]
  waitForTrace(sessionId: string, predicate: (records: Rec[]) => boolean, options?: { timeoutMs?: number }): Promise<Rec[]>
  mock: { origin: string; requests(): MockEntry[] }
  dshLog(): string
  restart(): Promise<void>
  stop(): Promise<void>
}

test('dsh web exits before accepting tasks when the FAREMA assignment is invalid', async () => {
  await assert.rejects(async () => {
    const rt = await startWorkbenchRuntime({
      label: 'invalid-trial', pluginTarball: pluginTarball(), composition: true,
      env: { OS_OPTICS_FAREMA: '{"team_arch":"both"}' },
    })
    await rt.stop()
  }, /dsh web exited early \(1\)[\s\S]*OS Optics: invalid OS_OPTICS_FAREMA/)
})

const TIMEOUT = 600_000
const TEAM_TOOLS = ['team_task_create', 'team_task_get', 'team_task_list', 'team_task_update']

function tarball(): string {
  return pluginTarball()
}

const settingsFile = (rt: Runtime): string => join(rt.root, 'userhome', '.os-optics', 'settings.json')
/** `os-optics-kit mode set <mode>`: the Kit writes the same file. */
function kitModeSet(rt: Runtime, mode: string): void {
  mkdirSync(join(rt.root, 'userhome', '.os-optics'), { recursive: true })
  writeFileSync(settingsFile(rt), JSON.stringify({ schema: 'os-optics-kit.settings', schema_version: 1, design_mode: mode }) + '\n')
}

async function create(rt: Runtime, agentPreset?: string): Promise<string> {
  const { sessionId } = await rt.api('session', 'create', {
    workspaceId: rt.registration.workspace.workspaceId, ...(agentPreset === undefined ? {} : { agentPreset }),
  })
  return sessionId
}
async function prompt(rt: Runtime, sessionId: string, text: string): Promise<void> {
  await rt.api('session', 'prompt', { requestId: randomUUID(), sessionId, mode: 'queue', content: [{ type: 'text', text }] })
}
const turnEnded = (rt: Runtime, sessionId: string) =>
  rt.waitForTrace(sessionId, r => r.some(x => x.type === 'turn/end'), { timeoutMs: 120_000 })

/** The Session's Agent Teams selection as its log records it (undefined: none saved). */
function teamMode(trace: Rec[]): boolean | undefined {
  const last = trace.filter(r => r.type === 'team/mode').at(-1)
  return last === undefined ? undefined : last.data?.enabled === true
}
/** The model requests made after `mark` (title requests excluded). */
function requestsSince(rt: Runtime, mark: number): MockEntry[] {
  return rt.mock.requests().filter(r => r.seq > mark && r.classification !== 'title' && r.classification !== 'slow')
}
const lastSeq = (rt: Runtime): number => rt.mock.requests().at(-1)?.seq ?? 0

/** Every tool result in `trace`, by tool name, with its error code (if any). */
function results(trace: Rec[], name: string): { isError: boolean; code?: string; text: string }[] {
  const ids = new Set(trace.filter(r => r.type === 'tool/call' && r.data?.name === name).map(r => r.data.callId))
  return trace.filter(r => r.type === 'tool/result' && ids.has(r.data?.message?.toolCallId))
    .map(r => ({ isError: r.data.message.isError === true, code: r.data.error?.code, text: JSON.stringify(r.data.message) }))
}

async function settingsRow(rt: Runtime, ns: string): Promise<Record<string, unknown> | undefined> {
  const view = await rt.api('settings', 'describe', undefined, { args: {} })
  return (view.namespaces as { ns: string; value?: Record<string, unknown> }[]).find(n => n.ns === ns)?.value
}
async function until<T>(read: () => Promise<T> | T, ok: (value: T) => boolean, label: string, ms = 30_000): Promise<T> {
  const deadline = Date.now() + ms
  for (;;) {
    const value = await read()
    if (ok(value)) return value
    if (Date.now() > deadline) throw new Error(`${label}: still ${JSON.stringify(value)}`)
    await new Promise(r => setTimeout(r, 200))
  }
}
/** Descendants of `sessionId`, waited for until `count` of them ended a turn. */
async function descendants(rt: Runtime, sessionId: string, count: number) {
  return until(() => rt.childTraces(sessionId), cs => cs.filter(c => c.trace.some(r => r.type === 'turn/end')).length >= count,
    `${count} helpers of ${sessionId} ended`, 120_000)
}

/** The team chain: the lead starts a commander, which starts staff, which reads the task board. */
function chainScript(): string {
  const staff = scriptMarker({ steps: [[{ tool: 'team_task_list', args: {} }]], final: 'STAFF DONE.' })
  const commander = scriptMarker({
    steps: [[{ tool: 'subagent', args: { description: 'Judge the relay', agent_preset: 'os-optics-staff', prompt: `Judge the relay result. ${staff}` } }]],
    final: 'COMMANDER DONE.',
  })
  return scriptMarker({
    steps: [
      [{ tool: 'subagent', args: { description: 'Relay commander', agent_preset: 'os-optics-commander', prompt: `Run the relay route. ${commander}` } }],
      [{ tool: 'team_task_list', args: {} }],
    ],
    final: 'LEAD DONE.',
  })
}

describe('the OS Optics policy in the product composition', { timeout: TIMEOUT }, () => {
  let rt: Runtime
  before(async () => {
    rt = await startWorkbenchRuntime({ label: 'policy', pluginTarball: tarball(), composition: true }) as Runtime
  }, { timeout: TIMEOUT })
  after(async () => { await rt?.stop() })

  test('list_agents reports an empty job registry in a fresh web session', async () => {
    const session = await create(rt, LEAD_PRESET)
    await prompt(rt, session, scriptMarker({
      steps: [[{ tool: 'job_list', args: {} }], [{ tool: 'list_agents', args: {} }]], final: 'DONE.',
    }))
    const trace = await turnEnded(rt, session)
    assert.match(results(trace, 'job_list')[0]!.text, /no background jobs/)
    assert.match(results(trace, 'list_agents')[0]!.text, /callerVisibleActiveBackgroundJobs\\":0/)
  })

  test('the product defaults come from the plugin bundle, below the profile', async () => {
    assert.equal((await settingsRow(rt, 'subagent'))?.maxDepth, TUNING.maxDepth)
    assert.equal((await settingsRow(rt, 'subagent'))?.maxActiveSubagents, 16)
    assert.equal((await settingsRow(rt, 'agent-loop'))?.maxParallelToolCalls, TUNING.maxParallelToolCalls)
    const answer = await (await fetch(`${rt.origin}${DESIGN_MODE_PATH}`, { headers: { cookie: rt.cookie } })).json()
    assert.deepEqual([answer.mode, answer.source, answer.writable], ['autonomous', 'default', true])
  })

  test('Autonomous: a new root on the lead has Agent Teams on before its first step, and its first request has the team tools', async () => {
    // The default for new sessions becomes the lead without any user setup.
    await until(() => settingsRow(rt, 'agent-preset-registry'), v => v?.selectedDefault === LEAD_PRESET, 'default preset')
    const sessionId = await create(rt)
    const before = rt.sessionTrace(sessionId)
    assert.equal(teamMode(before), true, 'Agent Teams is on before the first message')
    assert.ok(!before.some(r => r.type === 'turn/start'))
    const mark = lastSeq(rt)
    await prompt(rt, sessionId, 'Design a relay lens pair. [os-optics-mock:harmless-tool]')
    await turnEnded(rt, sessionId)
    const first = requestsSince(rt, mark)[0]
    assert.ok(first !== undefined)
    for (const tool of TEAM_TOOLS) assert.ok(first.toolNames.includes(tool), `${tool} in the first request (${first.toolNames.join(', ')})`)

    // Another preset starts without the team.
    const standard = await create(rt, 'standard')
    assert.equal(teamMode(rt.sessionTrace(standard)), undefined)
  })

  test('a user\'s explicit off stays off', async () => {
    const sessionId = await create(rt, LEAD_PRESET)
    assert.equal(teamMode(rt.sessionTrace(sessionId)), true)
    await rt.api('agentTeams', 'setEnabled', undefined, { args: { agentId: sessionId, enabled: false } })
    const mark = lastSeq(rt)
    await prompt(rt, sessionId, 'Design a relay lens pair. [os-optics-mock:harmless-tool]')
    const trace = await turnEnded(rt, sessionId)
    assert.equal(teamMode(trace), false)
    assert.equal(trace.filter(r => r.type === 'team/mode').length, 2, 'the policy\'s on and the user\'s off, nothing after')
    // This Session's own first request (helpers of the previous test may still be answering under load).
    const first = requestsSince(rt, mark).find(r => r.brief?.includes('Design a relay lens pair') === true)
    assert.ok(first !== undefined && !first.toolNames.some(t => TEAM_TOOLS.includes(t)), 'no team tools')
  })

  test('one depth setting: lead -> commander -> staff at the default; staff are kept off the board', async () => {
    const sessionId = await create(rt, LEAD_PRESET)
    await prompt(rt, sessionId, `Lead the relay design. ${chainScript()}`)
    await turnEnded(rt, sessionId)
    const [commander, staff] = await descendants(rt, sessionId, 2).then(cs => [
      cs.find(c => c.parentSessionId === sessionId), cs.find(c => c.parentSessionId !== sessionId),
    ])
    assert.ok(commander && staff, 'the commander started staff of its own')
    const started = results(commander.trace, 'subagent')
    assert.equal(started.length, 1)
    assert.equal(started[0]!.isError, false, `the commander's start succeeded: ${started[0]!.text}`)
    // Staff: the board is denied (a role right); the lead's own board call is allowed.
    const staffBoard = results(staff.trace, 'team_task_list')
    assert.equal(staffBoard.length, 1)
    assert.equal(staffBoard[0]!.isError, true)
    assert.equal(staffBoard[0]!.code, STAFF_DENIAL_INFO.code)
    const leadBoard = results(rt.sessionTrace(sessionId), 'team_task_list')
    assert.equal(leadBoard.length, 1)
    assert.equal(leadBoard[0]!.isError, false, leadBoard[0]!.text)
  })

  test('Settings depth 1 is accepted and governs the team: the commander\'s start fails DEPTH_EXCEEDED; Reset restores the default', async () => {
    await rt.api('settings', 'mutate', undefined, { args: { ns: 'subagent', ops: [{ op: 'set', path: ['maxDepth'], value: 1 }] } })
    try {
      assert.equal((await settingsRow(rt, 'subagent'))?.maxDepth, 1)
      const sessionId = await create(rt, LEAD_PRESET)
      await prompt(rt, sessionId, `Lead the relay design. ${chainScript()}`)
      await turnEnded(rt, sessionId)
      const [commander] = await descendants(rt, sessionId, 1)
      const started = results(commander!.trace, 'subagent')
      assert.equal(started.length, 1)
      assert.equal(started[0]!.isError, true)
      assert.match(started[0]!.text, /DEPTH_EXCEEDED|exceeds maxDepth 1/, started[0]!.text)
    } finally {
      await rt.api('settings', 'mutate', undefined, { args: { ns: 'subagent', ops: [{ op: 'unset', path: ['maxDepth'] }] } })
    }
    assert.equal((await settingsRow(rt, 'subagent'))?.maxDepth, TUNING.maxDepth, 'Reset gives the product default back')
  })

  test('a shared slot survives Settings restart, rejects nested work, frees and resets', async () => {
    const path = ['maxActiveSubagents']
    await rt.api('settings', 'mutate', undefined, { args: { ns: 'subagent', ops: [{ op: 'set', path, value: 1 }] } })
    try {
      await rt.restart()
      assert.equal((await settingsRow(rt, 'subagent'))?.maxActiveSubagents, 1)
      assert.equal((await settingsRow(rt, 'subagent'))?.maxDepth, TUNING.maxDepth)
      const sessionId = await create(rt, LEAD_PRESET)
      await prompt(rt, sessionId, `Lead the relay design. ${chainScript()}`)
      await turnEnded(rt, sessionId)
      const [commander] = await descendants(rt, sessionId, 1)
      assert.match(results(commander!.trace, 'subagent')[0]!.text, /ACTIVATION_LIMIT_REACHED|active child limit: 1/)
      const follow = scriptMarker({ steps: [[{ tool: 'list_agents', args: {} }], [{ tool: 'subagent', args: {
        description: 'Check lens', agent_preset: 'os-optics-staff', prompt: scriptMarker({ steps: [], final: 'OK' }),
      } }]], final: 'DONE' })
      await prompt(rt, sessionId, follow)
      const trace = await rt.waitForTrace(sessionId, rows => results(rows, 'subagent').length >= 2)
      const listing = results(trace, 'list_agents')[0]!.text
      assert.match(listing, /running=0, limit=1/)
      assert.match(listing, /remainingAgentSlots/)
      assert.equal(results(trace, 'subagent')[1]!.isError, false)
    } finally {
      await rt.api('settings', 'mutate', undefined, { args: { ns: 'subagent', ops: [{ op: 'unset', path }] } })
    }
    assert.equal((await settingsRow(rt, 'subagent'))?.maxActiveSubagents, 16)
  })

  test('parallel-safe calls in one step overlap; shell calls in the same step run one at a time', async (t) => {
    const fetches = 12
    const delay = 1500
    // Whole nanoseconds, cut to milliseconds here: `date +%3N` of uutils coreutils drops leading zeros (57 ms is "570").
    const now = '[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()'
    const shell = (label: string) => sh(either(`s=$(date +%s%N); sleep 1; e=$(date +%s%N); echo "${label} $s $e" >> policy-shell-times.txt`,
      `$s = ${now}; sleep 1; $e = ${now}; Add-Content policy-shell-times.txt "${label} $s $e"`))
    const script = scriptMarker({ steps: [[
      ...Array.from({ length: fetches }, (_, i) => ({ tool: 'web_fetch', args: { url: `${rt.mock.origin}/slow/${delay}?n=${i}` } })),
      shell('a'), shell('b'),
    ]], final: 'PARALLEL DONE.' })
    const mark = lastSeq(rt)
    const sessionId = await create(rt, LEAD_PRESET)
    await prompt(rt, sessionId, `Survey the candidates. ${script}`)
    const trace = await turnEnded(rt, sessionId)
    assert.equal(results(trace, 'web_fetch').filter(r => !r.isError).length, fetches, 'every fetch answered')
    const slow = rt.mock.requests().filter(r => r.seq > mark && r.classification === 'slow')
    assert.equal(slow.length, fetches)
    // How many were in flight together: the reads overlap (up to the parallel budget).
    const inFlight = Math.max(...slow.map(a => slow.filter(b => b.start! < a.end! && a.start! < b.end!).length))
    assert.ok(inFlight >= Math.min(fetches, 4), `parallel-safe fetches overlapped (${inFlight} at once)`)
    const span = Math.max(...slow.map(r => r.end!)) - Math.min(...slow.map(r => r.start!))
    assert.ok(span < fetches * delay / 2, `the fetches took ${span} ms, far less than one after another`)
    // The shell calls did not overlap each other. They write a file, so the conversation's first one registered its
    // requirement and both ran in the working folder of its first solution (designs/<folder>/s1), not in the workspace
    // root.
    assert.equal(existsSync(join(rt.workspace, 'policy-shell-times.txt')), false)
    const folders = existsSync(join(rt.workspace, 'designs')) ? readdirSync(join(rt.workspace, 'designs')) : []
    const written = folders.map(name => join(rt.workspace, 'designs', name, 's1', 'policy-shell-times.txt')).filter(file => existsSync(file))
    assert.equal(written.length, 1, JSON.stringify(folders))
    const times = readFileSync(written[0]!, 'utf8').trim().split('\n')
      .map(line => line.split(' ')).map(([label, s, e]) => ({ label, start: Number(s!.slice(0, 13)), end: Number(e!.slice(0, 13)) }))
      .sort((x, y) => x.start - y.start)
    assert.equal(times.length, 2, JSON.stringify(times))
    assert.ok(times[1]!.start >= times[0]!.end, `shell calls ran one at a time: ${JSON.stringify(times)}`)
    t.diagnostic(`${fetches} fetches of ${delay} ms: ${inFlight} in flight at once, ${span} ms in all; shell: ${JSON.stringify(times)}`)
  })

  test('the helper cap is the Settings value: with eight, a ninth helper started while eight run is refused', async (t) => {
    // The product default is 16 (TUNING, the bundle patch); since DSH 0.4.0 the runtime applies it, so this test sets
    // eight in Settings: the ninth start in one step (16 may run in parallel) is refused, not queued.
    const path = ['maxActiveSubagents']
    await rt.api('settings', 'mutate', undefined, { args: { ns: 'subagent', ops: [{ op: 'set', path, value: 8 }] } })
    t.after(async () => { await rt.api('settings', 'mutate', undefined, { args: { ns: 'subagent', ops: [{ op: 'unset', path }] } }) })
    assert.equal((await settingsRow(rt, 'subagent'))?.maxActiveSubagents, 8)
    const helpers = 9
    const script = scriptMarker({ steps: [Array.from({ length: helpers }, (_, i) => ({
      tool: 'subagent', args: { description: `Probe ${i}`, agent_preset: 'os-optics-staff',
                                prompt: `Judge candidate ${i}. [os-optics-mock:harmless-tool] [os-optics-mock-delay:4000]` },
    }))], final: 'CAP DONE.' })
    const sessionId = await create(rt, LEAD_PRESET)
    await prompt(rt, sessionId, `Survey the candidates. ${script}`)
    const trace = await turnEnded(rt, sessionId)
    const started = results(trace, 'subagent')
    assert.equal(started.length, helpers)
    const refused = started.filter(r => r.isError)
    assert.equal(refused.length, helpers - 8, `refused: ${JSON.stringify(refused)}`)
    assert.match(refused[0]!.text, /ACTIVATION_LIMIT_REACHED|limit/i)
    await descendants(rt, sessionId, 8)
  })

  test('User-Directed: a new root on the lead starts without the team, and the default preset is given back', async () => {
    kitModeSet(rt, 'user-directed')
    const answer = await (await fetch(`${rt.origin}${DESIGN_MODE_PATH}`, { headers: { cookie: rt.cookie } })).json()
    assert.deepEqual([answer.mode, answer.source], ['user-directed', 'user'])
    const sessionId = await create(rt, LEAD_PRESET)
    assert.equal(teamMode(rt.sessionTrace(sessionId)), undefined)
    const mark = lastSeq(rt)
    await prompt(rt, sessionId, 'Design a relay lens pair. [os-optics-mock:harmless-tool]')
    await turnEnded(rt, sessionId)
    // This Session's own first request (helpers of the previous test may still be answering under load).
    const first = requestsSince(rt, mark).find(r => r.brief?.includes('Design a relay lens pair') === true)
    assert.ok(first !== undefined && !first.toolNames.some(t => TEAM_TOOLS.includes(t)), 'no team tools')
    await until(() => settingsRow(rt, 'agent-preset-registry'), v => v?.selectedDefault === undefined, 'default given back')
    // The question tool is not denied in User-Directed (the guard reads the same mode).
    assert.ok(!rt.dshLog().includes(DENIAL_INFO.code))
    kitModeSet(rt, 'autonomous')
  })
})

describe('a Session resumed after a restart', { timeout: TIMEOUT }, () => {
  test('made in User-Directed and resumed in Autonomous: a used one keeps Agent Teams off, a blank one that New session reuses gets it', async () => {
    const clean = process.env.OS_OPTICS_WB_CLEAN
    delete process.env.OS_OPTICS_WB_CLEAN // the second runtime reopens the first one's data
    let first: Runtime | undefined
    let second: Runtime | undefined
    try {
      first = await startWorkbenchRuntime({ label: 'policy-resume-a', pluginTarball: tarball(), composition: true, designMode: 'user-directed' }) as Runtime
      const old = await create(first, LEAD_PRESET)
      await prompt(first, old, 'Design a relay lens pair. [os-optics-mock:harmless-tool]')
      await turnEnded(first, old)
      assert.equal(teamMode(first.sessionTrace(old)), undefined)
      const blank = await create(first, LEAD_PRESET)
      const off = await create(first, LEAD_PRESET)
      await first.api('agentTeams', 'setEnabled', undefined, { args: { agentId: off, enabled: true } })
      await first.api('agentTeams', 'setEnabled', undefined, { args: { agentId: off, enabled: false } })
      assert.equal(teamMode(first.sessionTrace(blank)), undefined)
      await first.stop()

      // The same data, restarted; this Host's design mode is the default, Autonomous.
      second = await startWorkbenchRuntime({ label: 'policy-resume-b', pluginTarball: tarball(), composition: true,
                                             env: { DSH_HOME: first.dshHome } }) as Runtime
      const fresh = await create(second, LEAD_PRESET)
      const freshTrace = readFileSync(findTrace(first.dshHome, fresh), 'utf8')
      assert.match(freshTrace, /"team\/mode"/, 'control: a new lead Session here starts with Agent Teams on')
      // Renaming resumes the Session explicitly (agent/created with source `resume`) without running a turn.
      const before = first.sessionTrace(old).length
      await second.api('session', 'rename', { sessionId: old, title: 'Relay lens pair (resumed)' })
      const resumed = await first.waitForTrace(old, r => r.length > before && r.some(x => x.seq >= before && x.type === 'session/title'),
                                               { timeoutMs: 30_000 })
      assert.equal(teamMode(resumed), undefined, 'the resumed Session is unchanged')
      // New session names the workspace's blank Session; the runtime resumes it instead of making another.
      const workspaceId = first.registration.workspace.workspaceId
      for (const [stored, wanted] of [[blank, true], [off, false]] as const) {
        const again = await second.api('session', 'create', { workspaceId, sessionId: stored, agentPreset: LEAD_PRESET })
        assert.equal(again.sessionId, stored, 'reused, not replaced')
        assert.equal(teamMode(first.sessionTrace(stored)), wanted)
      }
    } finally {
      await second?.stop()
      await first?.stop()
      if (clean !== undefined) process.env.OS_OPTICS_WB_CLEAN = clean
      if (clean === '1') {
        for (const rt of [first, second]) if (rt !== undefined) rmSync(rt.root, { recursive: true, force: true })
      }
    }
  })
})

/** The trace file of a Session under a DSH home (the second runtime writes into the first one's home). */
function findTrace(dshHome: string, sessionId: string): string {
  const sessions = join(dshHome, 'sessions')
  const file = readdirSync(sessions, { recursive: true, encoding: 'utf8' })
    .filter(path => basename(dirname(path)) === sessionId && /^session\.v\d+\.jsonl$/.test(basename(path))).sort().map(path => join(sessions, path)).at(-1)
  if (file === undefined) throw new Error(`no trace for ${sessionId}`)
  return file
}
