/**
 * An out-of-memory Host exit (series patch 25, apps/desktop/src/oso-host-exit.ts): the recovery dialog and the crash
 * report say that OS Optics ran out of memory and what to do, instead of quoting the Host's last stderr line (in the
 * kit#216 trial, "[llm-deepseek-api-key] model listing … loaded 2 model(s)") as if it were the cause. The exit code
 * and the stderr tail stay in the dialog's details and in the report; every other exit reads as before. The same holds
 * for a renderer Electron ended with the reason `oom`, and for the startup window's error state (patch 21).
 *
 * oso-host-exit.ts runs from the series with Node's type stripping. With the applied tree (OSO_DESKTOP_TREE) the
 * tree's own fatal-recovery.ts runs with stand-in operations in English and Chinese, the tree's crash-report.ts
 * renders the report, every dictionary is checked, the tree's host-process.ts runs its real close handler over a
 * stand-in child process, and the main-process wiring is checked. Those
 * upstream modules use TypeScript parameter properties, so they are transformed (node:module stripTypeScriptTypes)
 * into a temporary folder first.
 */
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import { osoProductSource } from '../scripts/lib/apply.mjs'
import { readProduct } from '../scripts/lib/paths.mjs'
import { appliedTree, seriesNewFile, temporaryDirectory, treeSkip } from './support.mjs'

const typeStripping = Boolean(process.features.typescript)
const skip = typeStripping ? false : 'this Node runs no TypeScript (needs type stripping, Node 22.18+ or 23.6+)'
const product = readProduct()
const SOURCE = ['apps', 'desktop', 'src']
const CJK = /[一-鿿]/u

/** The kit#216 crash: Electron's out-of-memory exit, and a last stderr line that reads like a key or model problem. */
const TRIAL_CODE = 3758096392
const TRIAL_STDERR = '[llm-deepseek-api-key] model listing from https://api.deepseek.com/models loaded 2 model(s), skipped 0 row(s)\n'
const trialError = () => new Error(`dsh desktop host exited with ${String(TRIAL_CODE)}: ${TRIAL_STDERR.trim()}`)

/** @returns oso-host-exit.ts from the series with the generated product file, imported. */
async function hostExitModule(t) {
  const directory = temporaryDirectory(t, 'oso-desktop-host-exit-')
  writeFileSync(join(directory, 'oso-host-exit.ts'), seriesNewFile(SOURCE.concat('oso-host-exit.ts').join('/')))
  writeFileSync(join(directory, 'oso-product.ts'), osoProductSource(product))
  return import(pathToFileURL(join(directory, 'oso-host-exit.ts')).href)
}

/** The tree's modules the dialog and the report use, transformed to JavaScript in one temporary folder. */
const TREE_MODULES = ['fatal-recovery.ts', 'crash-report.ts', 'startup-error.ts', 'locale.ts', 'oso-locale.ts', 'oso-product.ts', 'oso-host-exit.ts',
  'oso-startup.ts', 'oso-mark.ts', 'host-process.ts', 'parent-authentication.ts', 'node-environment.ts']
/** The credentials-document recovery (DSH 0.4.0) as a stand-in: no failure here is a rejected credentials document. */
const CREDENTIALS_STAND_IN = ['document-recovery.mjs', [
  'export const credentialsDocumentFailureOf = () => undefined',
  'export const parseCredentialsDocumentFailure = () => undefined',
  "export const invalidCredentialsDocument = (path, issue, description) => Object.assign(new Error(description), { path, issue })",
  '',
].join('\n')]
/** What the tree's modules load beside their own, as stand-ins: spawn, and the packages an uninstalled tree lacks (they
 * only read Host messages or credentials failures, and these tests send neither). */
const STAND_INS = {
  'host-process.ts': {
    'node:child_process': ['child-process.mjs', 'export const stub = { child: undefined }\nexport const spawn = () => stub.child\n'],
    'zod': ['zod.mjs', 'export const z = { uuid: () => ({}) }\n'],
    '@deepseek-ai/dsh-plugin-manager/diagnostic': ['diagnostic.mjs', 'export const parsePluginOperationRecord = () => undefined\n'],
    '@deepseek-ai/dsh-credentials-local/document-recovery': CREDENTIALS_STAND_IN,
  },
  'fatal-recovery.ts': {
    '@deepseek-ai/dsh-credentials-local/document-recovery': CREDENTIALS_STAND_IN,
    '@deepseek-ai/dsh-util-values': ['util-values.mjs', 'export const assertNever = (value) => { throw new Error(`unexpected ${String(value)}`) }\n'],
  },
}
let treeFolder
function treeModule(name) {
  if (treeFolder === undefined) {
    const folder = mkdtempSync(join(tmpdir(), 'oso-desktop-host-exit-tree-'))
    process.once('exit', () => { rmSync(folder, { recursive: true, force: true }) })
    treeFolder = folder
    for (const file of TREE_MODULES) {
      let source = readFileSync(join(appliedTree, ...SOURCE, file), 'utf8')
      {
        for (const [name, [standIn, text]] of Object.entries(STAND_INS[file] ?? {})) {
          assert.ok(source.includes(`from '${name}'`), name)
          source = source.replace(`from '${name}'`, `from './${standIn}'`)
          writeFileSync(join(treeFolder, standIn), text)
        }
      }
      writeFileSync(join(treeFolder, file), stripTypeScriptTypes(source, { mode: 'transform' }))
    }
  }
  return import(pathToFileURL(join(treeFolder, name)).href)
}

test('out-of-memory exits are recognised by their exit code or by V8\'s fatal report, nothing else', { skip }, async (t) => {
  const { osoHostOutOfMemory } = await hostExitModule(t)
  const evidence = osoHostOutOfMemory(TRIAL_CODE, TRIAL_STDERR)
  assert.match(evidence, /3758096392/u)
  assert.match(evidence, /0xE0000008/u)
  assert.match(evidence, /out-of-memory/u)
  assert.ok(!evidence.includes('model listing'), 'the code alone decides; the last log line is not the cause')
  // The same code read as a signed 32-bit value, and Windows STATUS_NO_MEMORY.
  assert.match(osoHostOutOfMemory(TRIAL_CODE - 2 ** 32, ''), /3758096392 \(0xE0000008/u)
  assert.match(osoHostOutOfMemory(3221225495, 'anything'), /3221225495 \(0xC0000017, Windows STATUS_NO_MEMORY\)/u)
  // V8's and Node's own fatal reports, with a short native stack after them, from an exit code or a signal.
  const heap = 'FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory'
  const stack = Array.from({ length: 12 }, (_, index) => ` ${String(index + 1)}: 0x7ff6 node::Abort`).join('\n')
  assert.match(osoHostOutOfMemory(134, `starting\n${heap}\n${stack}\n`), /exit code 134, the Host reported "FATAL ERROR: Reached heap limit/u)
  assert.match(osoHostOutOfMemory(null, `<--- Last few GCs --->\n${heap}\n`), /^the Host reported "FATAL/u)
  assert.ok(osoHostOutOfMemory(3221226505, '\n#\n# Fatal process out of memory: Zone\n#\n'))
  assert.ok(osoHostOutOfMemory(1, 'Fatal JavaScript out of memory: Ineffective mark-compacts near heap limit'))
  // Ordinary failures: other codes, a clean exit, an unrelated mention of memory, a fatal report long scrolled away.
  for (const [code, stderr] of [
    [1, TRIAL_STDERR], [7, 'plugin crashed'], [null, ''], [0, heap], [3221225477, 'access violation'],
    [1, '[plugin] upstream service answered: out of memory, retrying later'],
    [1, `${heap}\n${Array.from({ length: 60 }, () => 'later line').join('\n')}`],
  ]) assert.equal(osoHostOutOfMemory(code, stderr), undefined, `${String(code)} ${stderr.slice(0, 40)}`)
})

test('the Host error is marked in place and found through aggregates and causes', { skip }, async (t) => {
  const { osoClassifyHostExit, osoOutOfMemoryFailure } = await hostExitModule(t)
  const error = trialError()
  assert.equal(osoClassifyHostExit(error, TRIAL_CODE, TRIAL_STDERR), error)
  assert.equal(error.message, `dsh desktop host exited with 3758096392: ${TRIAL_STDERR.trim()}`, 'the raw message is kept')
  assert.match(error.osoOutOfMemory, /0xE0000008/u)
  assert.equal(osoOutOfMemoryFailure(error), error.osoOutOfMemory)
  assert.equal(osoOutOfMemoryFailure(new AggregateError([new Error('cleanup failed'), error], 'startup and cleanup failed')), error.osoOutOfMemory)
  assert.equal(osoOutOfMemoryFailure(new Error('wrapped', { cause: error })), error.osoOutOfMemory)
  const ordinary = osoClassifyHostExit(new Error('dsh desktop host exited with 7: plugin crashed'), 7, 'plugin crashed')
  assert.ok(!Object.hasOwn(ordinary, 'osoOutOfMemory'))
  for (const value of [ordinary, undefined, null, 'out of memory', new AggregateError([ordinary])]) {
    assert.equal(osoOutOfMemoryFailure(value), undefined)
  }
})

test('a renderer that Electron ended for memory is marked; every other reason and a broken Host channel are told apart', { skip }, async (t) => {
  const { osoBrokenHostChannel, osoClassifyRendererExit, osoOutOfMemoryFailure } = await hostExitModule(t)
  const exited = (reason, exitCode) => osoClassifyRendererExit(new Error(`Desktop renderer exited: ${reason}`), { reason, exitCode })
  const error = exited('oom', -536870904)
  assert.equal(error.message, 'Desktop renderer exited: oom', 'the raw message is kept')
  assert.match(osoOutOfMemoryFailure(error), /renderer with the reason "oom" \(exit code -536870904\)/u)
  for (const reason of ['crashed', 'killed', 'abnormal-exit', 'launch-failed', 'integrity-failure']) {
    assert.equal(osoOutOfMemoryFailure(exited(reason, 1)), undefined, reason)
  }
  for (const code of ['EPIPE', 'ERR_IPC_CHANNEL_CLOSED']) assert.equal(osoBrokenHostChannel(Object.assign(new Error('x'), { code })), true)
  assert.equal(osoBrokenHostChannel(new Error('dsh desktop host sent invalid shared-texture control')), false)
})

test('the copy says OS Optics ran out of memory and what to do, in English and Chinese', { skip }, async (t) => {
  const { OSO_HOST_EXIT_COPY, osoHostExitDictionaries, osoOutOfMemoryAdvice, osoOutOfMemoryReportSummary, osoClassifyHostExit } = await hostExitModule(t)
  const en = { ...OSO_HOST_EXIT_COPY.en, restartApplication: 'Restart' }
  const zh = { ...OSO_HOST_EXIT_COPY.zh, restartApplication: '重启' }
  assert.match(en.osoOutOfMemorySummary, new RegExp(`^${product.productName} ran out of memory`, 'u'))
  assert.match(osoOutOfMemoryAdvice(en), new RegExp(`^${product.productName} used all the memory available to it\\. Close other programs you do not need, then choose Restart\\. After the restart, keep fewer conversations working at the same time\\.`, 'u'))
  assert.ok(!/free memory|did not have enough/u.test(osoOutOfMemoryAdvice(en)), 'a heap-limit exit can happen with memory free')
  assert.ok(zh.osoOutOfMemorySummary.startsWith(product.productName) && zh.osoOutOfMemorySummary.includes('内存不足'))
  assert.ok(osoOutOfMemoryAdvice(zh).startsWith(`${product.productName} 已用尽可用内存。请关闭不需要的其他程序，然后选择“重启”。重启后，请减少同时工作的对话。`))
  assert.ok(!/电脑的可用内存|关闭暂时不用的对话/u.test(osoOutOfMemoryAdvice(zh)), 'the advice asks for nothing the stopped Host would need')
  for (const copy of [en, zh]) {
    assert.ok(!/\{restart\}|DeepSeek|Harness|\bDSH\b/u.test(osoOutOfMemoryAdvice(copy) + copy.osoOutOfMemorySummary))
  }
  assert.ok(!CJK.test(Object.values(en).join('')) && CJK.test(osoOutOfMemoryAdvice(zh)))
  // Merged into every dictionary: Chinese for zh, English for the rest; the dictionary's own strings are kept.
  const merged = osoHostExitDictionaries({ en: { fatalSummary: 'E' }, zh: { fatalSummary: 'Z' }, ja: { fatalSummary: 'J' } })
  assert.deepEqual(merged.en, { fatalSummary: 'E', ...OSO_HOST_EXIT_COPY.en })
  assert.deepEqual(merged.zh, { fatalSummary: 'Z', ...OSO_HOST_EXIT_COPY.zh })
  assert.deepEqual(merged.ja, { fatalSummary: 'J', ...OSO_HOST_EXIT_COPY.en })

  const error = osoClassifyHostExit(trialError(), TRIAL_CODE, TRIAL_STDERR)
  assert.equal(osoOutOfMemoryReportSummary(trialError(), en, en), undefined, 'an unmarked failure has no summary')
  const english = osoOutOfMemoryReportSummary(error, en, en).split('\n')
  assert.deepEqual(english.slice(0, 2), [en.osoOutOfMemorySummary, osoOutOfMemoryAdvice(en)])
  assert.match(english[2], /^Cause: exit code 3758096392 \(0xE0000008/u)
  assert.equal(english.length, 3)
  const chinese = osoOutOfMemoryReportSummary(error, zh, en).split('\n')
  assert.deepEqual(chinese.slice(0, 4), [zh.osoOutOfMemorySummary, osoOutOfMemoryAdvice(zh), en.osoOutOfMemorySummary, osoOutOfMemoryAdvice(en)])
})

/** Runs the tree's DesktopFatalRecovery once; `responses` are the user's choices, `stop` the stand-in stop. */
async function recoveryDialogs(error, locale, { responses = [0], stop = async () => {}, report = 'C:\\logs\\crash-host.log' } = {}) {
  const { DesktopFatalRecovery } = await treeModule('fatal-recovery.ts')
  const { resolveDesktopLocale } = await treeModule('locale.ts')
  const messages = resolveDesktopLocale(locale).messages
  const shown = []
  const recovery = new DesktopFatalRecovery({
    messages: () => messages,
    show: async (options) => { shown.push(options); return { response: responses.shift() ?? 0, checkboxChecked: false } },
    stop,
    disablePlugins: async () => {},
    exit: () => {},
    restart: () => {},
    revealReport: async () => {},
    writeReport: async () => report,
  })
  await recovery.report(error, 'host')
  return { shown, messages }
}

test('the tree\'s recovery dialog leads with out of memory and keeps the exit code and stderr in the details', { skip: skip || treeSkip }, async () => {
  const { osoClassifyHostExit } = await treeModule('oso-host-exit.ts')
  const { formatDesktopMessage } = await treeModule('locale.ts')
  for (const locale of ['en', 'zh-CN']) {
    const { shown: [dialog], messages } = await recoveryDialogs(osoClassifyHostExit(trialError(), TRIAL_CODE, TRIAL_STDERR), locale)
    assert.equal(dialog.message, messages.osoOutOfMemorySummary, locale)
    assert.match(dialog.message, locale === 'en' ? /ran out of memory/u : /内存不足/u)
    assert.ok(!/model listing|api-key|3758096392/u.test(dialog.message), 'the headline is the cause, not the log line')
    const advice = messages.osoOutOfMemoryAdvice.replaceAll('{restart}', messages.restartApplication)
    assert.ok(dialog.detail.startsWith(`${advice}\n\n${messages.osoTechnicalDetails}\nexit code 3758096392 (0xE0000008`), dialog.detail)
    assert.ok(dialog.detail.includes(`dsh desktop host exited with 3758096392: ${TRIAL_STDERR.trim()}`), 'the raw failure stays')
    assert.ok(dialog.detail.includes(formatDesktopMessage(messages.reportWrittenTo, { path: 'C:\\logs\\crash-host.log' })))
    assert.ok(!dialog.detail.includes(messages.startupReinstallAdvice), 'reinstalling does not help with memory')
    assert.equal(dialog.title, messages.startupFailed)
    assert.deepEqual(dialog.buttons, [messages.exitApplication, messages.restartApplication, messages.disableThirdPartyPlugins, messages.getDiagnosticReport])
  }
  // A long stderr tail is shortened in the dialog, but the advice and the exit code stay.
  const long = `${Array.from({ length: 400 }, (_, index) => `[host] line ${String(index)} ${'x'.repeat(40)}`).join('\n')}`
  const { shown: [dialog], messages } = await recoveryDialogs(osoClassifyHostExit(new Error(`dsh desktop host exited with ${String(TRIAL_CODE)}: ${long}`), TRIAL_CODE, long), 'en')
  assert.ok(dialog.detail.length <= 1200, String(dialog.detail.length))
  assert.match(dialog.detail, new RegExp(`^${product.productName} used all the memory available to it\\.[\\s\\S]*\\nexit code 3758096392 \\(0xE0000008[\\s\\S]*line 399`, 'u'))
  assert.ok(dialog.detail.includes(messages.diagnosticTruncated))
})

test('the dialog for a V8 fatal report or a renderer keeps the advice, the evidence and the end of the error within its budget', { skip: skip || treeSkip }, async () => {
  const { osoClassifyHostExit, osoClassifyRendererExit } = await treeModule('oso-host-exit.ts')
  // The longest evidence: a fatal line cut at its limit, then a native stack that fills the eight-line tail.
  const fatal = `FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory ${'x'.repeat(400)}`
  const stack = Array.from({ length: 12 }, (_, index) => ` ${String(index + 1)}: 0x7ff6 ${'node::Abort '.repeat(12)}`).join('\n')
  const stderr = `starting\n${fatal}\n${stack}\nlast line`
  const host = () => osoClassifyHostExit(new Error(`dsh desktop host exited with 134: ${stderr}`), 134, stderr)
  const renderer = () => osoClassifyRendererExit(new Error('Desktop renderer exited: oom'), { reason: 'oom', exitCode: 5 })
  for (const locale of ['en', 'zh-CN']) {
    for (const [error, evidence, end] of [
      [host(), 'exit code 134, the Host reported "FATAL ERROR: Reached heap limit', 'last line'],
      [renderer(), 'the reason "oom" (exit code 5)', 'Desktop renderer exited: oom'],
    ]) {
      const { shown: [dialog], messages } = await recoveryDialogs(error, locale)
      assert.equal(dialog.message, messages.osoOutOfMemorySummary)
      assert.ok(dialog.detail.length <= 1200, `${locale} ${String(dialog.detail.length)}`)
      assert.ok(dialog.detail.startsWith(messages.osoOutOfMemoryAdvice.replaceAll('{restart}', messages.restartApplication)))
      assert.ok(dialog.detail.includes(evidence) && dialog.detail.includes(end), dialog.detail)
      assert.ok(dialog.detail.includes('crash-host.log') && !dialog.detail.includes(messages.startupReinstallAdvice))
    }
  }
})

test('the startup window\'s error state leads with out of memory and keeps the evidence of a long failure', { skip: skip || treeSkip }, async () => {
  const { osoClassifyHostExit, osoOutOfMemoryStartupError } = await treeModule('oso-host-exit.ts')
  const { osoStartupFailure } = await treeModule('oso-startup.ts')
  const { resolveDesktopLocale } = await treeModule('locale.ts')
  const stderr = `${'log line\n'.repeat(2000)}[llm-deepseek-api-key] model listing loaded 2 model(s)`
  for (const locale of ['en', 'zh-CN']) {
    const { messages } = resolveDesktopLocale(locale)
    const error = osoClassifyHostExit(new Error(`dsh desktop host exited with ${String(TRIAL_CODE)}: ${stderr}`), TRIAL_CODE, stderr)
    const failure = osoStartupFailure(osoOutOfMemoryStartupError(new AggregateError([error], 'startup and cleanup failed'), messages), '/logs')
    assert.equal(failure.summary, messages.osoOutOfMemorySummary)
    assert.equal(failure.hint, messages.osoOutOfMemoryAdvice.replaceAll('{restart}', messages.restartApplication))
    assert.match(failure.technical, /model listing loaded 2 model\(s\)\nexit code 3758096392 \(0xE0000008[^\n]*$/u)
  }
  const ordinary = new Error('dsh desktop host exited with 7: plugin crashed')
  assert.equal(osoOutOfMemoryStartupError(ordinary, resolveDesktopLocale('en').messages), ordinary)
})

/** Starts the tree's DesktopHostProcess over a stand-in child; `channel` is what a message channel gets. */
async function standInHost() {
  const { DesktopHostProcess } = await treeModule('host-process.ts')
  const { stub } = await treeModule('child-process.mjs')
  const child = Object.assign(new EventEmitter(), { stderr: Object.assign(new EventEmitter(), { setEncoding: () => {} }), connected: true })
  stub.child = child
  const failures = []
  let channel
  const host = new DesktopHostProcess('/electron', '/runtime', '/profile', {
    onFailure: (error) => { failures.push(error) },
    channels: [{ attach: (_child, link) => { channel = link; return () => false } }],
  })
  const ready = host.start().then(() => assert.fail('never ready'), error => error)
  return { child, failures, channel, ready }
}

test('the tree\'s Host process reports an out-of-memory exit with its cause, also when a send on its channel failed first', { skip: skip || treeSkip }, async (t) => {
  const { osoOutOfMemoryFailure } = await treeModule('oso-host-exit.ts')
  const plain = await standInHost()
  plain.child.stderr.emit('data', TRIAL_STDERR)
  plain.child.emit('close', TRIAL_CODE)
  assert.equal(await plain.ready, plain.failures[0])
  assert.equal(plain.failures[0].message, trialError().message)
  assert.match(osoOutOfMemoryFailure(plain.failures[0]), /exit code 3758096392 \(0xE0000008/u)

  const signalled = await standInHost()
  signalled.child.stderr.emit('data', 'FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory\n')
  signalled.child.emit('close', null)
  assert.match(osoOutOfMemoryFailure(await signalled.ready), /^the Host reported "FATAL ERROR/u)

  // The shared-texture channel notices the dead Host a moment before `close`.
  const closed = () => Object.assign(new Error('Channel closed'), { code: 'ERR_IPC_CHANNEL_CLOSED' })
  const raced = await standInHost()
  raced.channel.fail(closed())
  raced.child.emit('close', TRIAL_CODE)
  assert.match(osoOutOfMemoryFailure(await raced.ready), /exit code 3758096392/u)
  await new Promise(resolve => { setImmediate(resolve) })
  assert.equal(raced.failures.length, 1)

  // Any other channel failure is reported at once, and a failed send without an exit after a second.
  const invalid = await standInHost()
  invalid.channel.fail(new Error('dsh desktop host sent invalid shared-texture control'))
  assert.equal(invalid.failures[0].message, 'dsh desktop host sent invalid shared-texture control')
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const alive = await standInHost()
  alive.channel.fail(closed())
  assert.equal(alive.failures.length, 0)
  t.mock.timers.tick(1_000)
  assert.equal((await alive.ready).message, 'Channel closed')
  assert.equal(alive.failures.length, 1)
})

test('the tree\'s recovery dialog for any other failure reads as upstream', { skip: skip || treeSkip }, async (t) => {
  const { osoClassifyHostExit } = await treeModule('oso-host-exit.ts')
  for (const locale of ['en', 'zh-CN']) {
    const ordinary = osoClassifyHostExit(new Error(`dsh desktop host exited with 7: ${TRIAL_STDERR.trim()}`), 7, TRIAL_STDERR)
    const { shown: [dialog], messages } = await recoveryDialogs(ordinary, locale)
    assert.equal(dialog.message, messages.fatalSummary)
    assert.ok(dialog.detail.startsWith(`dsh desktop host exited with 7: ${TRIAL_STDERR.trim()}`))
    assert.ok(dialog.detail.endsWith(`\n\n${messages.startupReinstallAdvice}`))
    assert.ok(!dialog.detail.includes(messages.osoTechnicalDetails))
  }
  // After an out-of-memory dialog, a failed restart reports that failure, not the memory advice.
  t.mock.method(console, 'error', () => {})
  const { shown, messages } = await recoveryDialogs(osoClassifyHostExit(trialError(), TRIAL_CODE, TRIAL_STDERR), 'en', {
    responses: [1, 0], stop: (() => { let calls = 0; return async () => { if (calls++ === 0) throw new Error('stop failed') } })(),
  })
  assert.equal(shown.length, 2)
  assert.equal(shown[1].message, messages.recoveryOperationFailed)
  assert.ok(shown[1].detail.startsWith('stop failed') && shown[1].detail.endsWith(messages.startupReinstallAdvice))
})

test('every dictionary carries the out-of-memory copy; English for languages without their own', { skip: skip || treeSkip }, async () => {
  const { resolveDesktopLocale } = await treeModule('locale.ts')
  const english = resolveDesktopLocale('en').messages
  for (const id of ['en', 'zh', 'ja', 'es', 'fr', 'de', 'ru', 'pt']) {
    const messages = resolveDesktopLocale(id).messages
    for (const key of ['osoOutOfMemorySummary', 'osoOutOfMemoryAdvice', 'osoTechnicalDetails']) {
      assert.equal(typeof messages[key], 'string', `${id} ${key}`)
      assert.ok(messages[key].length > 0)
      if (id !== 'zh' && id !== 'en') assert.equal(messages[key], english[key])
    }
    assert.ok(messages.osoOutOfMemoryAdvice.includes('{restart}'))
  }
  assert.ok(CJK.test(resolveDesktopLocale('zh-CN').messages.osoOutOfMemorySummary))
})

test('the tree\'s crash report opens with the out-of-memory summary and keeps the raw error', { skip: skip || treeSkip }, async () => {
  const { renderCrashReport } = await treeModule('crash-report.ts')
  const { osoClassifyHostExit, osoOutOfMemoryReportSummary } = await treeModule('oso-host-exit.ts')
  const { resolveDesktopLocale } = await treeModule('locale.ts')
  const app = { name: product.productName, version: '1.0.0', platform: 'win32', arch: 'x64', electron: '44', node: '24', locale: 'zh-CN' }
  const error = osoClassifyHostExit(trialError(), TRIAL_CODE, TRIAL_STDERR)
  const summary = osoOutOfMemoryReportSummary(error, resolveDesktopLocale('zh-CN').messages, resolveDesktopLocale('en').messages)
  const report = renderCrashReport({ source: 'host', phase: 'running', error, summary, rendererConsole: [], app, time: new Date(0) })
  const lines = report.split('\n')
  assert.equal(lines[0], '--- summary ---')
  assert.match(lines[1], /内存不足/u)
  assert.match(report, /ran out of memory and stopped\./u)
  assert.match(report, /Cause: exit code 3758096392 \(0xE0000008/u)
  assert.ok(report.indexOf('--- summary ---') < report.indexOf('time: ') && report.indexOf('time: ') < report.indexOf('--- error ---'))
  assert.ok(report.slice(report.indexOf('--- error ---')).includes(`dsh desktop host exited with 3758096392: ${TRIAL_STDERR.trim()}`))
  assert.match(report.slice(report.indexOf('--- error ---')), /osoOutOfMemory: 'exit code 3758096392/u)
  // Without a summary the report is upstream's.
  const plain = renderCrashReport({ source: 'host', phase: 'running', error: trialError(), rendererConsole: [], app, time: new Date(0) })
  assert.ok(plain.startsWith('time: 1970-01-01T00:00:00.000Z\n'))
  assert.ok(!plain.includes('--- summary ---'))
})

test('the tree\'s main process marks a renderer exit and passes the summary to the report', { skip: treeSkip }, () => {
  const main = readFileSync(join(appliedTree, ...SOURCE, 'main.ts'), 'utf8')
  const persist = main.slice(main.indexOf('function persistCrashReport('), main.indexOf('function reportFatal('))
  assert.match(persist, /const summary = osoOutOfMemoryReportSummary\(error, currentDesktopLocale\(\)\.messages, resolveDesktopLocale\('en'\)\.messages\)/u)
  assert.match(main, /reportFatal\(osoClassifyRendererExit\(new Error\(`Desktop renderer exited: \$\{details\.reason\}`\), details\), 'renderer'\)/u)
  assert.match(persist, /\.\.\.\(summary === undefined \? \{\} : \{ summary \}\)/u)
})
