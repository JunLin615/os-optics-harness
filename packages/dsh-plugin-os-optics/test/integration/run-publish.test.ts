/**
 * Automatic publication of an ordinary Engine run (os-optics-agent#31, Host side) with the REAL Engine: the agent's
 * shell call is a real `os-optics project run P.json --out-dir D` (its result as the bash tool reports it), and the Host
 * hands D to the Kit's publisher found the way the packaged app or a venv finds it (the Python beside the Kit on PATH).
 *
 * With a Kit that has the publisher (`os_optics_kit.live.adopt`, round-8 K2; `PYTHONPATH=<os-optics-kit r8-k2>/tools`)
 * the real one runs: the run is PUBLISHED once, a second hand-over is ALREADY, a run made stale by an edit is
 * SKIPPED, and nothing is handed over for a failed call. Without it a stand-in Python records what the Host gave it.
 * Skipped without `OS_OPTICS_KIT_BIN_DIR` (a folder holding `os-optics` and `os-optics-kit`).
 */
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ADOPT_MODULE, KIT_PYTHON_ENV, installRunPublish, resolveKitPython, type PublishOutcome } from '../../src/run-publish.ts'

const BIN = process.env.OS_OPTICS_KIT_BIN_DIR ?? ''

describe('run publication with the real Engine', { timeout: 300_000, skip: BIN === '' ? 'set OS_OPTICS_KIT_BIN_DIR to a folder holding os-optics and os-optics-kit' : false }, () => {
  function setup() {
    const root = mkdtempSync(join(tmpdir(), 'oso-run-publish-'))
    const ws = join(root, 'ws')
    const home = join(root, 'home')
    mkdirSync(ws)
    mkdirSync(home)
    const env: NodeJS.ProcessEnv = {}
    for (const [key, value] of Object.entries(process.env)) if (!key.startsWith('DSH_') && key !== KIT_PYTHON_ENV) env[key] = value
    Object.assign(env, { HOME: home, PATH: [BIN, process.env.PATH ?? ''].join(':'), OS_OPTICS_KIT_LIVE_CHANNEL: join(ws, '.os-optics', 'live') })
    writeFileSync(join(ws, 'p.json'), execFileSync(join(BIN, 'os-optics'), ['project', 'example'], { env, encoding: 'utf8' }))
    return { root, ws, env }
  }
  /** The agent's own shell call: the real Engine run, and the bash tool's result for it. */
  function engineRun(ws: string, env: NodeJS.ProcessEnv, out: string): { command: string; value: Record<string, unknown> } {
    const args = ['project', 'run', 'p.json', '--progress', 'none', '--out-dir', out]
    const done = spawnSync(join(BIN, 'os-optics'), args, { cwd: ws, env, encoding: 'utf8' })
    return { command: `os-optics ${args.join(' ')} > ${out}.log`, value: { cwd: ws, exitCode: done.status, stdout: { text: '' } } }
  }
  function host(env: NodeJS.ProcessEnv) {
    let listener: any
    const outcomes: PublishOutcome[] = []
    const lead = { id: 'S-lead', session: { header: { id: 'S-lead', agentPreset: 'os-optics-lead' } }, ctx: {} }
    const publisher = installRunPublish({ get: () => undefined, on: (_e: string, l: unknown) => { listener = l } } as never,
      { env, onPublished: (o) => { outcomes.push(o) } })
    const after = async (command: string, value: Record<string, unknown>) => {
      await listener({ name: 'bash', arguments: { command }, agent: lead }, { isError: false, value }, async () => ({ kind: 'accept' }))
      await publisher.idle()
      return outcomes.at(-1)
    }
    return { after, outcomes }
  }

  test('a successful ordinary run is handed to the Kit\'s publisher, once per run, never for a failed call', async () => {
    const { ws, env } = setup()
    const python = await resolveKitPython({ env })
    assert.ok(python !== undefined, 'the Python beside the Kit on PATH')
    const real = spawnSync(python.file, ['-c', `import ${ADOPT_MODULE}`], { env }).status === 0
    const recorder = join(ws, '..', 'recorder')
    if (!real) {
      // A stand-in for the Kit's Python until the publisher lands: it records argv and the identity it was given.
      writeFileSync(recorder, `#!/bin/sh\nprintf '%s\\n' "$*|$DSH_SESSION_ID|$DSH_OSO_ROOT_SESSION_ID" >> ${JSON.stringify(`${recorder}.log`)}\necho '{"status":"PUBLISHED"}'\n`, { mode: 0o755 })
      env[KIT_PYTHON_ENV] = recorder
    }
    const h = host(env)
    const run = engineRun(ws, env, 'results/runs/a')
    assert.equal(run.value.exitCode, 0)
    assert.ok(existsSync(join(ws, 'results/runs/a/manifest.json')))
    const first = await h.after(run.command, run.value)
    if (!real) {
      assert.deepEqual(readFileSync(`${recorder}.log`, 'utf8').trim().split('\n'),
        [`-m ${ADOPT_MODULE} ${join(ws, 'results/runs/a')} --project ${join(ws, 'p.json')}|S-lead|S-lead`])
      return
    }
    assert.equal((first as any)?.answer?.status, 'PUBLISHED', JSON.stringify(first))
    assert.equal(typeof (first as any).answer.case, 'string')
    // The same run handed over again (an explicit publication, a retry): never a second attempt.
    assert.equal(((await h.after(run.command, run.value)) as any)?.answer?.status, 'ALREADY')
    // A failed call: nothing handed over.
    const before = h.outcomes.length
    await h.after('os-optics project run p.json --out-dir results/runs/b', { cwd: ws, exitCode: 1 })
    assert.equal(h.outcomes.length, before)
    // A run the Project has moved past since (edited after the run): skipped by the Kit, with its reason.
    const second = engineRun(ws, env, 'results/runs/c')
    const project = JSON.parse(readFileSync(join(ws, 'p.json'), 'utf8'))
    writeFileSync(join(ws, 'p.json'), JSON.stringify({ ...project, name: `${String(project.name ?? 'p')} edited` }, null, 1))
    const stale = await h.after(second.command, second.value)
    assert.equal((stale as any)?.answer?.status, 'SKIPPED', JSON.stringify(stale))
  })
})
