/**
 * The workbench header's design mode (`src/client/design-mode.ts`) wired to the Host route (`src/policy-host.ts`)
 * in-process: the header reads and writes only the Kit settings file, through the route.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { installPolicy } from '../../src/policy-host.ts'
import { DESIGN_MODE_ROUTE, parseDesignModeAnswer, parseDesignModeRequest } from '../../src/policy-contract.ts'
import { bindDesignMode, type DesignModeView } from '../../src/client/design-mode.ts'
import { cell } from '../../src/client/observable.ts'

type Route = { path: string; fetch(request: Request): Promise<Response> }

/** The Host's route, registered as the runtime would, and a browser `fetch` that reaches it. */
function host(env: NodeJS.ProcessEnv) {
  let route: Route | undefined
  const warnings: string[] = []
  const ctx = {
    logger: { warn: (...args: unknown[]) => { warnings.push(args.join(' ')) } },
    fiber: undefined,
    inject: (names: string[], callback: (child: unknown) => void) => {
      if (!names.includes('connection')) return
      callback({
        connection: { fetch: { register: (r: Route) => { route = r; return async () => undefined } } },
        effect: (execute: () => () => void) => { execute() },
        on: () => undefined,
      })
    },
  }
  installPolicy(ctx as never, {}, env)
  assert.ok(route !== undefined)
  const fetcher = (async (input: string, init?: RequestInit) => {
    assert.equal(input, DESIGN_MODE_ROUTE, 'a relative URL under the page\'s own origin')
    return route!.fetch(new Request(`http://127.0.0.1/${input}`, init))
  }) as unknown as typeof fetch
  return { route: route!, fetcher, warnings }
}

const tick = () => new Promise(resolve => setTimeout(resolve, 5))
async function until(check: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !check(); i++) await tick()
  assert.ok(check())
}

test('the header shows the Kit setting and saves a change in the Kit file, keeping its other keys', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'oso-header-'))
  const file = join(dir, 'settings.json')
  const h = host({ OS_OPTICS_USER_SETTINGS: file })
  const view = cell<DesignModeView>({ state: 'unavailable' })
  const bound = bindDesignMode({ fetcher: h.fetcher, intervalMs: 20 }, view)
  try {
    await until(() => view.getSnapshot().state === 'ready')
    assert.deepEqual(view.getSnapshot(), { state: 'ready', mode: 'autonomous', source: 'default', writable: true, saving: false, notSaved: false })
    assert.equal(existsSync(file), false, 'the default needs no file')

    bound.set('user-directed')
    assert.equal((view.getSnapshot() as { saving?: boolean }).saving, true)
    await until(() => view.getSnapshot().state === 'ready' && !(view.getSnapshot() as { saving: boolean }).saving)
    assert.equal(view.getSnapshot().mode, 'user-directed')
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).design_mode, 'user-directed')

    // `os-optics-kit mode set autonomous` from a shell: the header follows on its next read.
    writeFileSync(file, JSON.stringify({ schema: 'os-optics-kit.settings', schema_version: 1, design_mode: 'autonomous', lens_guidance: 'off', other: 1 }))
    await until(() => view.getSnapshot().mode === 'autonomous')
    bound.set('user-directed')
    await until(() => JSON.parse(readFileSync(file, 'utf8')).design_mode === 'user-directed')
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).other, 1, 'other keys are kept')
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).lens_guidance, 'off')
  } finally {
    bound.dispose()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('the header cannot save where the choice would not apply: environment override or unreadable file', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'oso-header-'))
  const file = join(dir, 'settings.json')
  try {
    const env = host({ OS_OPTICS_USER_SETTINGS: file, OS_OPTICS_DESIGN_MODE: 'user-directed' })
    const answer = parseDesignModeAnswer(await (await env.route.fetch(new Request('http://x/', { method: 'GET' }))).json())
    assert.deepEqual(answer, { schema: 'os-optics.design-mode', v: 1, mode: 'user-directed', source: 'env', writable: false })
    const refused = await env.route.fetch(new Request('http://x/', { method: 'POST', body: JSON.stringify({ mode: 'autonomous' }) }))
    assert.equal(refused.status, 409)
    assert.equal(existsSync(file), false)

    writeFileSync(file, '{oops')
    const broken = host({ OS_OPTICS_USER_SETTINGS: file })
    const view = cell<DesignModeView>({ state: 'unavailable' })
    const bound = bindDesignMode({ fetcher: broken.fetcher, intervalMs: 20 }, view)
    try {
      await until(() => view.getSnapshot().state === 'ready')
      assert.deepEqual(view.getSnapshot(), { state: 'ready', mode: 'autonomous', source: 'default', writable: false, saving: false, notSaved: false },
        'an unreadable file means the default, as the Kit reports it')
      bound.set('user-directed')
      await tick()
      assert.equal(readFileSync(file, 'utf8'), '{oops', 'never rewritten')
      assert.match(broken.warnings.join('\n'), /not JSON; using the default/)
    } finally { bound.dispose() }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a choice that was not saved is said for a moment, one saved without an answer is not', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'oso-header-'))
  const h = host({ OS_OPTICS_USER_SETTINGS: join(dir, 'settings.json') })
  let post: 'lost' | 'saved but no answer' = 'lost'
  const fetcher = (async (input: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      if (post !== 'lost') await h.fetcher(input, init)
      throw new TypeError('network')
    }
    return h.fetcher(input, init)
  }) as unknown as typeof fetch
  const view = cell<DesignModeView>({ state: 'unavailable' })
  const shown: boolean[] = []
  view.subscribe(() => { shown.push((view.getSnapshot() as { notSaved: boolean }).notSaved) })
  const bound = bindDesignMode({ fetcher, intervalMs: 20, notSavedMs: 50 }, view)
  const ready = () => view.getSnapshot() as Extract<DesignModeView, { state: 'ready' }>
  try {
    await until(() => view.getSnapshot().state === 'ready')
    bound.set('user-directed')
    await until(() => !ready().saving)
    assert.deepEqual([ready().mode, ready().notSaved], ['autonomous', true])
    await until(() => !ready().notSaved)
    shown.length = 0
    post = 'saved but no answer'
    bound.set('user-directed')
    await until(() => !ready().saving)
    assert.equal(ready().mode, 'user-directed')
    assert.deepEqual(shown.filter(Boolean), [])
  } finally {
    bound.dispose()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('the route accepts only the two modes', async () => {
  assert.equal(parseDesignModeRequest({ mode: 'autonomous' }), 'autonomous')
  assert.equal(parseDesignModeRequest({ mode: 'auto' }), undefined)
  assert.equal(parseDesignModeRequest(null), undefined)
  const dir = mkdtempSync(join(tmpdir(), 'oso-header-'))
  try {
    const h = host({ OS_OPTICS_USER_SETTINGS: join(dir, 'settings.json') })
    for (const body of ['nope', JSON.stringify({ mode: 'turbo' })]) {
      const response = await h.route.fetch(new Request('http://x/', { method: 'POST', body }))
      assert.equal(response.status, 400)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
