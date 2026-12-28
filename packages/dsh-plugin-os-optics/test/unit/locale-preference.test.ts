/** Exercise the pinned web client itself, with a controlled settings form and no browser. */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import { keepPendingLocale } from '../../src/client/locale-preference.ts'

interface Client { setLocale(id: string): void; getLocale(): { active: string } }
function fixture() {
  const runtime = createRequire(createRequire(import.meta.url).resolve('@deepseek-ai/dsh/package.json'))
  const pkg = dirname(runtime.resolve('@deepseek-ai/dsh-client-locale/package.json'))
  let LocaleRuntime!: new (context: unknown, form: unknown) => Client
  const loader = { load({ factory }: { factory: (require: () => object) => { LocaleRuntime: typeof LocaleRuntime } }) {
    LocaleRuntime = factory(() => ({})).LocaleRuntime
  } }
  runInNewContext(readFileSync(join(pkg, 'lib/client.js'), 'utf8'), {
    window: { __ModuleLoader__: loader }, document: { documentElement: {} }, navigator: { languages: ['en'] },
  })
  let preference = 'en'
  let notify!: () => void
  const writes: { promise: Promise<boolean>; resolve(value: boolean): void; reject(error: Error): void }[] = []
  const form = {
    getSnapshot: () => ({ value: { preference } }),
    subscribe: (listener: () => void) => { notify = listener },
    set(field: string) {
      assert.equal(field, 'preference')
      let resolve!: (value: boolean) => void
      let reject!: (error: Error) => void
      const promise = new Promise<boolean>((yes, no) => { resolve = yes; reject = no })
      writes.push({ promise, resolve, reject })
      return promise
    },
  }
  const locale = new LocaleRuntime({ effect: (fn: () => void) => fn(), emit() {} }, form)
  const updates: string[] = []
  const active = () => locale.getLocale().active
  const refresh = (id: string) => { preference = id; notify(); updates.push(active()) }
  return { locale, form, writes, active, updates, refresh }
}

test('a stale form refresh during a write does not undo the choice, and later external changes still apply', async () => {
  const { locale, form, writes, active, updates, refresh } = fixture()
  const set = form.set
  const dispose = keepPendingLocale(locale)
  locale.setLocale('zh')
  assert.equal(active(), 'zh')
  refresh('en')
  refresh('zh')
  writes[0]!.resolve(true)
  await writes[0]!.promise
  refresh('en')
  assert.deepEqual(updates, ['zh', 'zh', 'en'])
  assert.equal(writes.length, 1)
  dispose()
  assert.equal(form.set, set)
  locale.setLocale('zh')
  refresh('en')
  assert.equal(active(), 'en', 'unwrapped pinned client reproduces the reversion')
})

test('only the latest write reconciles, including refusal and transport failure', async () => {
  const { locale, writes, active, refresh } = fixture()
  const dispose = keepPendingLocale(locale)
  locale.setLocale('zh')
  locale.setLocale('en')
  refresh('zh')
  writes[0]!.resolve(true)
  await writes[0]!.promise
  assert.equal(active(), 'en')
  writes[1]!.resolve(false)
  await writes[1]!.promise
  assert.equal(active(), 'zh')
  locale.setLocale('en')
  writes[2]!.reject(new Error('disconnected'))
  await assert.rejects(writes[2]!.promise)
  assert.equal(active(), 'zh')
  dispose()
})

test('unloading releases a held snapshot and does not leave a late writer', async () => {
  const { locale, form, writes, active, refresh } = fixture()
  const set = form.set
  const dispose = keepPendingLocale(locale)
  locale.setLocale('zh')
  refresh('en')
  dispose()
  assert.equal(active(), 'en')
  assert.equal(form.set, set)
  const stop = keepPendingLocale(locale)
  locale.setLocale('zh')
  writes[0]!.resolve(false)
  await writes[0]!.promise
  assert.equal(active(), 'zh')
  stop()
})
