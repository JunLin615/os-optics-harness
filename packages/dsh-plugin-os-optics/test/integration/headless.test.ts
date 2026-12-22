/** The actual one-shot driver, on a private profile with a scripted loopback model. */
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { readTrial } from '../../src/farema.ts'
import { CHECKPOINT_KIND, CORRECTIVE_KIND } from '../../src/team-observer.ts'
import { packagedRoot } from '../support/packaged-kit.ts'
// @ts-expect-error -- plain ESM harness without declarations
import { compositionOverlays, DSH_BIN, listSessionHeaders, PKG_DIR, profilePatch, readJsonl } from '../harness/runtime.mjs'
// @ts-expect-error -- plain ESM mock
import { scriptMarker, startMockModel } from '../fixtures/mock-model/server.mjs'

const windows = process.platform === 'win32'
const shim = join(PKG_DIR, 'test/fixtures/kit-shim')
const solo = '[os-optics-mock:harmless-tool]'
const delegate = (role?: string) => scriptMarker({
  steps: [[{ tool: 'subagent', args: {
    name: 'second', description: 'Read the objective facts', agent_preset: role,
    prompt: scriptMarker({ steps: [], final: 'An independent judgement.' }),
  } }]], final: 'Answer after delegation.',
})
type Row = { [key: string]: any }
type Options = { trial?: string; resume?: string; lan?: boolean; stdin?: boolean; plain?: boolean; legacy?: boolean }

async function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'oso-cli-'))
  const home = join(root, 'private')
  const workspace = join(root, 'workspace')
  const profile = join(home, 'profiles/headless')
  const mock = await startMockModel()
  t.after(async () => {
    await mock.stop()
    rmSync(root, { recursive: true, force: true, maxRetries: 4 })
  })
  for (const folder of [workspace, profile, join(root, 'tmp'), join(root, 'data')]) mkdirSync(folder, { recursive: true })
  writeFileSync(join(profile, 'cordis.patch.yml'), profilePatch(mock.baseURL, { gui: false }))
  const base = {
    HOME: root, USERPROFILE: root, DSH_HOME: home, DSH_AGENTS_HOME: join(root, 'agents'),
    OS_OPTICS_DATA_DIR: join(root, 'data'), OS_OPTICS_MOCK_API_KEY: 'test-only',
    DSH_TELEMETRY_DISABLED: '1', DSH_TELEMETRY_MODE: 'DISABLED', TMPDIR: join(root, 'tmp'),
    TEMP: join(root, 'tmp'), TMP: join(root, 'tmp'), TERM: 'dumb', NO_COLOR: '1', LANG: 'C.UTF-8',
    PATH: [shim, dirname(process.execPath), ...(windows ? [process.env.PATH] : ['/usr/local/bin', '/usr/bin', '/bin'])].join(delimiter),
    ...(windows ? { SystemRoot: process.env.SystemRoot, ComSpec: process.env.ComSpec, PATHEXT: process.env.PATHEXT,
      LOCALAPPDATA: join(root, 'local'), APPDATA: join(root, 'appdata') }
      : { OS_OPTICS_ROOT: packagedRoot(join(root, 'packaged'), 'posix') }),
  }
  async function run(task: string, { trial, resume, lan, stdin, plain, legacy }: Options = {}) {
    const before = mock.requests().length
    const patches = compositionOverlays(['common', ...legacy ? [] : ['headless'], ...lan ? ['lanOnly'] : []])
    const args = [DSH_BIN, '--profile', 'headless', ...patches.flatMap((p: string) => ['--patch', p]),
      ...plain ? [] : ['--json'], ...resume ? ['--session-id', resume] : [], stdin ? '-' : task]
    const env = { ...base, OS_OPTICS_FAREMA: trial }
    const proc = spawn(process.execPath, args, { cwd: workspace, env, timeout: 120_000 })
    let stdout = ''
    let stderr = ''
    proc.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk })
    proc.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk })
    proc.stdin.end(stdin ? task : '')
    const code = await new Promise<number | null>((resolve, reject) => {
      proc.on('error', reject)
      proc.on('close', resolve)
    })
    assert.ok(!existsSync(join(home, 'profiles/web')), 'never initializes the workbench')
    const events: Row[] = plain ? [] : stdout.trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
    const id: string | undefined = events.find(event => event.type === 'session')?.sessionId
    const logs: Row[] = listSessionHeaders(join(home, 'sessions'))
    const session = logs.find(({ header }) => header.id === id)
    const trace: Row[] = session ? readJsonl(session.file) : []
    const children: Row[] = logs.filter(({ header }) => header.parentSession === id && id !== undefined)
    const requests: Row[] = mock.requests().slice(before)
    const diagnostic = stderr + '\n' + stdout.slice(-1000)
    const ok = () => {
      assert.equal(code, 0, diagnostic)
      if (!plain) {
        assert.ok(id, diagnostic)
        assert.equal(events.at(-1)?.type, 'final', diagnostic)
        assert.equal(events.at(-1)?.reason?.kind, 'completed', diagnostic)
      }
    }
    return { ok, code, id, events, requests, trace, children, stdout, diagnostic }
  }
  return { run, workspace }
}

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

// The established Kit shim runs under /bin/sh. The command-line driver and
// model tests above run on both platforms.
for (const guard of [true, false]) {
  test('headless guard ' + guard + ' controls real corrective staff starts and Kit calls',
    { skip: windows && 'POSIX Kit shim' }, async t => {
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

test('a different Kit assignment blocks corrective dispatch before review creation',
  { skip: windows && 'POSIX Kit shim' }, async t => {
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
