# A refresh can undo a pending language choice

[Harness #166](https://github.com/JunLin615/os-optics-harness/issues/166) reports the language flipping back on
Windows. [Distribution run 51968838824](https://github.com/JunLin615/os-optics-agent/actions/runs/51968838824)
still showed the symptom after #131. The following reproduces a mechanism in the pinned DSH client without
loading the OS Optics plugin. It does not establish which event triggers a refresh on Windows or explain the delay.

## Reproduce with the pinned package

Run in a checkout with Node 24.22.3. The loader supplies empty objects for unused UI dependencies. The form
deliberately holds its write open. Both cases publish the new value before resolving the write. Only the second
case also republishes the previous preference while the write is pending.

```sh
cd packages/dsh-plugin-os-optics
npm ci
node --input-type=module <<'JS'
import { createRequire } from 'node:module'
const require = createRequire(process.cwd() + '/probe.cjs')
let locale
globalThis.window = { __ModuleLoader__: { load({ factory }) { locale = factory(() => ({})) } } }
globalThis.document = { documentElement: {} }
require('./node_modules/@deepseek-ai/dsh-client-locale/lib/client.js')

for (const refresh of [false, true]) {
  const write = Promise.withResolvers()
  let notify
  let preference = 'en'
  const form = {
    getSnapshot: () => ({ value: { preference } }),
    subscribe: listener => { notify = listener },
    set: () => write.promise,
  }
  const svc = new locale.LocaleRuntime({ effect: fn => fn(), emit() {} }, form)
  const active = () => svc.getLocale().active
  const seen = [active()]
  svc.setLocale('zh')
  seen.push(active())
  if (refresh) notify()
  seen.push(active())
  preference = 'zh'
  notify()
  write.resolve(true)
  await write.promise
  seen.push(active())
  console.log({ refresh, seen })
}
JS
```

## Observations

On Linux with `@deepseek-ai/dsh-client-locale@0.3.0-rc.2` the four samples are the initial language, the
choice, the language after the optional refresh and the committed value.

| Refresh during write | Initial | Choice | After refresh step | Committed |
| --- | --- | --- | --- | --- |
| No | en | zh | zh | zh |
| Yes | en | zh | en | zh |

The [locale runtime](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.2/packages/client/locale/src/client/index.ts#L256-L312)
publishes the local choice immediately. Its form listener can still adopt the old preference before the write
completes. A separate jsdom check exercised the published Settings General language row with a stub menu and
form. The button read English, 中文, English, 中文 in the second case.

## Workbench protection and regression check

In the portable web client and the desktop client, the workbench now defers the locale service's adoption
of a form snapshot while its newest preference write is pending. The pinned form queues writes and publishes
the latest accepted view or reloads after refusal before its promise settles. The service then reads that
snapshot once. A transport failure also returns to the last available view. No write is repeated, and later
external changes still take effect.

Run `node --test test/unit/locale-preference.test.ts` in the plugin after `npm ci`. The test loads the
published locale bundle, exercises two quick choices, refusal, rejection and unloading, and demonstrates
the reversion with the workbench protection removed. This small compatibility layer depends on the pinned
client's private `host` and `adopt` members. Recheck those members and remove the layer when the runtime
protects its own pending preference.

## Proposed upstream regression check

In the upstream locale suite, publish a ready English preference at revision 1, hold the form write, choose
Chinese and republish English at revision 1. The active locale should stay Chinese. Confirm the same result
after publishing Chinese at revision 2 and resolving the write. Also check a failed write and two quick choices
so reconciliation follows the latest pending choice and can still restore the stored value on failure.

For Windows validation, repeat the packaged first-run, brand and agent-presets checks. Correlate the refresh,
the stored preference and the write acknowledgement with each visible transition. A successful isolated
regression check alone does not establish the packaged result.
