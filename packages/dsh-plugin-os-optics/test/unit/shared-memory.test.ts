/**
 * `/dev/shm` for the agent's shell under the Landlock sandbox (`src/shared-memory.ts`, os-optics-harness#160), against
 * a runtime double: which sandbox gets the grant, once per live Session, and what is left alone. The real runtime is
 * covered by `test/integration/kit-shell.test.ts` in the `linux-kit` job, where the shell runs under Landlock.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  SHARED_MEMORY, installSharedMemory, landlockRunner, physicalDirectory, type SandboxProviderLike,
} from '../../src/shared-memory.ts'

type PreExecute = (exec: { name: string; agent?: { id: string; session?: unknown } }, next: () => Promise<unknown>) => Promise<unknown>

/** A provider double shaped as dsh-sandbox-local's: `describe()` answers nothing until the chain was walked. */
function provider(runner: string | 'unavailable' | undefined, options: { chain?: boolean } = {}) {
  let selected: string | undefined
  let walks = 0
  const sandbox: SandboxProviderLike & { walks(): number } = {
    describe: async () => (selected === undefined ? undefined : { runner: selected, enforcement: 'full' }),
    walks: () => walks,
  }
  if (options.chain !== false) {
    sandbox.selectRunner = () => {
      walks++
      if (runner === 'unavailable') throw Object.assign(new Error('no sandbox runner'), { code: 'SANDBOX_UNAVAILABLE' })
      selected = runner
      return { runner }
    }
  }
  return sandbox
}

function host(sandbox: unknown, options: { platform?: NodeJS.Platform; isDirectory?: (directory: string) => boolean;
                                           failGrant?: boolean; policy?: boolean } = {}) {
  const grants: [unknown, string][] = []
  const warnings: string[] = []
  let listener: PreExecute | undefined
  let prepended: boolean | undefined
  const services: Record<string, unknown> = { sandbox }
  if (options.policy !== false) {
    services.sandboxPolicy = {
      registerWritableRoot: (session: unknown, directory: string) => {
        if (options.failGrant) throw new Error('sandbox-policy: writable directories must be absolute')
        grants.push([session, directory])
        return () => {}
      },
    }
  }
  const ctx = {
    get: (name: string) => services[name],
    logger: { warn: (message: string) => { warnings.push(message) } },
    on: (event: string, callback: PreExecute, opts?: { prepend?: boolean }) => {
      assert.equal(event, 'tools/pre-execute')
      listener = callback
      prepended = opts?.prepend
    },
  }
  installSharedMemory(ctx, { platform: options.platform ?? 'linux', isDirectory: options.isDirectory ?? (() => true) })
  let passed = 0
  const call = async (session: unknown, name = 'bash') => {
    assert.ok(listener, 'no tools/pre-execute listener')
    const decision = await listener({ name, agent: { id: 'agent-1', session } }, async () => { passed++; return { kind: 'allow' } })
    assert.deepEqual(decision, { kind: 'allow' }, 'the listener always hands the call on')
  }
  return { grants, warnings, call, passed: () => passed, installed: () => listener !== undefined, prepended: () => prepended }
}

test('under Landlock each live Session gets /dev/shm once, whatever its first tool', async () => {
  const sandbox = provider('landlock')
  const runtime = host(sandbox)
  assert.equal(runtime.prepended(), true)
  const lead = {}
  const helper = {}
  await runtime.call(lead, 'read')
  await runtime.call(lead, 'bash')
  await runtime.call(helper, 'bash')
  await runtime.call(helper, 'write')
  assert.deepEqual(runtime.grants, [[lead, SHARED_MEMORY], [helper, SHARED_MEMORY]])
  assert.equal(sandbox.walks(), 1, 'the provider chooses its runner once, as its first confined call would')
  assert.equal(runtime.passed(), 4)
  assert.deepEqual(runtime.warnings, [])
})

test('bubblewrap, Seatbelt and the Windows runner keep their own /dev: no grant', async () => {
  for (const runner of ['bwrap', 'seatbelt', 'windows-acl']) {
    const runtime = host(provider(runner))
    await runtime.call({})
    await runtime.call({})
    assert.deepEqual(runtime.grants, [], runner)
    assert.equal(runtime.passed(), 2)
  }
})

test('nothing is installed outside Linux', () => {
  for (const platform of ['win32', 'darwin'] as const) assert.equal(host(provider('landlock'), { platform }).installed(), false, platform)
  assert.equal(host(provider('landlock')).installed(), true)
})

test('no usable runner, an operator-configured runner, or no sandbox service: no grant, and the call goes on', async () => {
  for (const sandbox of [provider('unavailable'), provider(undefined, { chain: false }), undefined, {}]) {
    const runtime = host(sandbox)
    await runtime.call({})
    assert.deepEqual(runtime.grants, [])
    assert.equal(runtime.passed(), 1)
  }
})

test('a runner the provider already chose is read without walking the chain again', async () => {
  const sandbox = provider('landlock')
  sandbox.selectRunner?.('workspace-write')
  assert.equal(await landlockRunner(sandbox), true)
  assert.equal(sandbox.walks(), 1)
  assert.equal(await landlockRunner({ describe: async () => ({ runner: 'bwrap' }) }), false)
  assert.equal(await landlockRunner({ describe: async () => undefined }), undefined, 'a provider that cannot tell yet')
})

test('a missing /dev/shm is warned about once, and a refused grant is logged; neither stops the call', async () => {
  const missing = host(provider('landlock'), { isDirectory: () => false })
  await missing.call({})
  await missing.call({})
  assert.deepEqual(missing.grants, [])
  assert.equal(missing.warnings.length, 1)
  assert.match(missing.warnings[0]!, /\/dev\/shm is not a directory/)
  assert.equal(missing.passed(), 2)

  const refused = host(provider('landlock'), { failGrant: true })
  const session = {}
  await refused.call(session)
  await refused.call(session)
  assert.equal(refused.warnings.length, 1, 'one attempt per Session')
  assert.match(refused.warnings[0]!, /could not grant \/dev\/shm to agent-1/)
  assert.equal(refused.passed(), 2)

  const unpolicied = host(provider('landlock'), { policy: false })
  await unpolicied.call({})
  assert.equal(unpolicied.passed(), 1)
})

test('a call without an agent Session is handed on untouched', async () => {
  const runtime = host(provider('landlock'))
  await runtime.call(undefined)
  assert.deepEqual(runtime.grants, [])
  assert.equal(runtime.passed(), 1)
})

test('only a physical directory is granted (the runtime refuses symlinked grants)', (t) => {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'oso-shm-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const real = join(dir, 'shm')
  mkdirSync(real)
  symlinkSync(real, join(dir, 'link'))
  writeFileSync(join(dir, 'file'), '')
  assert.equal(physicalDirectory(real), true)
  assert.equal(physicalDirectory(join(dir, 'link')), false)
  assert.equal(physicalDirectory(join(dir, 'file')), false)
  assert.equal(physicalDirectory(join(dir, 'missing')), false)
})
