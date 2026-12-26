/**
 * The desktop supervisor protocol (patch 0005, apps/desktop/src/oso-supervisor.ts), run from the series itself with
 * Node's type stripping: the environment the launcher inherits, the machine lines it prints, the relaunch request
 * and its mapping to the app's quit decision, and a real child process speaking the protocol.
 *
 * The launcher (os-optics-agent oso_launcher.py) writes every machine line as `<KIND> <json>` with Python's
 * `json.dumps(..., ensure_ascii=True, sort_keys=True)` in ASCII bytes. The fixtures below produce exactly that: with a
 * Python on PATH the line comes from Python's own json module, and the local encoder is checked against it.
 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import { osoProductSource } from '../scripts/lib/apply.mjs'
import { readProduct } from '../scripts/lib/paths.mjs'
import { seriesNewFile, temporaryDirectory } from './support.mjs'

const typeStripping = Boolean(process.features.typescript)
const skip = typeStripping ? false : 'this Node runs no TypeScript (needs type stripping, Node 22.18+ or 23.6+)'

/** @returns the supervisor module, written from the series into a temporary folder and imported. */
async function supervisorModule(t) {
  const directory = temporaryDirectory(t, 'oso-desktop-supervisor-')
  writeFileSync(join(directory, 'oso-supervisor.ts'), seriesNewFile('apps/desktop/src/oso-supervisor.ts'))
  writeFileSync(join(directory, 'oso-product.ts'), osoProductSource(readProduct()))
  return import(pathToFileURL(join(directory, 'oso-supervisor.ts')).href)
}

/** JSON as Python's json.dumps(ensure_ascii=True) writes it: every non-ASCII UTF-16 unit as \uXXXX. */
function asciiJson(value) {
  // Without the u flag the class matches UTF-16 units, so a non-BMP character becomes its two surrogate escapes.
  return JSON.stringify(value).replace(/[\u007f-\uffff]/g, unit => `\\u${unit.charCodeAt(0).toString(16).padStart(4, '0')}`)
}

/** Python 3.10+ on this host (the Windows stand-in launcher below reads `sys.orig_argv`, new in 3.10), or undefined. */
const python = ['python3', 'python'].find(command => spawnSync(command, ['-c', 'import sys; assert sys.version_info >= (3, 10)'], { encoding: 'utf8' }).status === 0)
/** Set to 1 (CI does) so that a missing Python fails the real-process tests on Windows instead of skipping them. */
const requirePython = process.env.OSO_DESKTOP_REQUIRE_PYTHON === '1'

/** @returns `<kind> <json>` from Python's json module (ensure_ascii, sort_keys), as the launcher writes it. */
function pythonLine(kind, value) {
  const result = spawnSync(python, ['-c', [
    'import json, sys',
    'value = json.loads(sys.stdin.buffer.read().decode("utf-8"))',
    `sys.stdout.buffer.write((${JSON.stringify(kind)} + " " + json.dumps(value, ensure_ascii=True, sort_keys=True)).encode("ascii"))`,
  ].join('\n')], { input: Buffer.from(JSON.stringify(value), 'utf8') })
  assert.equal(result.status, 0, String(result.stderr))
  return result.stdout.toString('latin1')
}

// Text that a code page would garble: CJK, Latin-1 letters, characters outside the BMP (surrogate pairs in JSON).
const profile = 'C:\\Users\\张三 José Ö\\AppData\\Roaming\\OS Optics'
const workspace = '/home/张三/文档/OS Optics 😀 𝔘/workspace'
const ready = {
  schema: 'os-optics-agent.desktop-ready',
  env: { DSH_HOME: `${profile}\\dsh`, DSH_AGENTS_HOME: `${profile}\\agents`, OS_OPTICS_DATA_DIR: `${profile}\\data`, LANG_NOTE: 'Ölçü 光学 🔭' },
  patch_files: [`${profile}\\overlays\\os-optics.patch.yml`],
  plugin: `${profile}\\plugin\\os-optics-0.0.0.tgz`,
  viewer: { url: 'http://127.0.0.1:1/' },
  workspace,
  data_dir: `${profile}\\data`,
  lang: 'zh-CN',
}

test('the supervisor inherits no OSO_* variable and no Electron Node mode; everything else is kept exactly', { skip }, async (t) => {
  const { osoSupervisorEnvironment } = await supervisorModule(t)
  const inherited = {
    PATH: '/usr/bin', HOME: '/home/张三', DSH_HOME: '/elsewhere/dsh', NON_BMP: workspace,
    OSO_ROOT: '/portable/OSO-0.9.0-linux-x64', OSO_DATA_DIR: '/portable/data', OSO_LAN_ONLY: '1', OSO_LANG: 'zh-CN',
    oso_root_lower: 'C:\\other', ELECTRON_RUN_AS_NODE: '1', electron_run_as_node: '1', OSOX_NOT_OURS: 'kept',
  }
  const environment = osoSupervisorEnvironment(inherited)
  for (const [name, value] of Object.entries(inherited)) {
    const ours = name.toUpperCase().startsWith('OSO_') || name.toUpperCase() === 'ELECTRON_RUN_AS_NODE'
    assert.equal(Object.hasOwn(environment, name), !ours, name)
    if (!ours) assert.equal(environment[name], value, name)
  }
  assert.equal(inherited.OSO_ROOT, '/portable/OSO-0.9.0-linux-x64', 'the caller\'s environment is not modified')
})

test('after the scrub the supervisor gets the app\'s language as OSO_LANG, never an inherited one', { skip }, async (t) => {
  const { osoSupervisorEnvironment } = await supervisorModule(t)
  // A login shell that says English everywhere, and a stale OSO_LANG from a portable run: the app's language wins.
  const inherited = { PATH: '/usr/bin', LANG: 'en_US.UTF-8', LC_ALL: 'en_US.UTF-8', OSO_LANG: 'en', oso_lang: 'de', OSO_ROOT: '/portable' }
  for (const language of ['zh-CN', 'en', 'ja']) {
    const environment = osoSupervisorEnvironment(inherited, language)
    const ours = Object.keys(environment).filter(name => name.toUpperCase().startsWith('OSO_'))
    assert.deepEqual(ours, ['OSO_LANG'], `${language}: the app's language is the only OS Optics variable`)
    assert.equal(environment.OSO_LANG, language)
    assert.equal(environment.LANG, inherited.LANG, 'the locale variables stay for the tools the launcher starts')
  }
  // Without a language (an older caller) or with something that is not a language id, nothing is added.
  for (const language of [undefined, '', 'zh CN', 'zh-CN; rm -rf /', '../../etc', 'zh_CN.UTF-8']) {
    const environment = osoSupervisorEnvironment(inherited, language)
    assert.ok(Object.keys(environment).every(name => !name.toUpperCase().startsWith('OSO_')), String(language))
  }
  assert.equal(inherited.OSO_LANG, 'en', 'the caller\'s environment is not modified')
})

test('machine lines are ASCII and carry CJK, Latin-1 and non-BMP text exactly', { skip }, async (t) => {
  const { parseOsoSupervisorLine } = await supervisorModule(t)
  const lines = [`OSO_DESKTOP_READY ${asciiJson(ready)}`]
  if (python !== undefined) {
    const fromPython = pythonLine('OSO_DESKTOP_READY', ready)
    lines.push(fromPython)
    // The local encoder writes what Python writes (up to Python's ", " and ": " separators).
    assert.deepEqual(JSON.parse(fromPython.slice(fromPython.indexOf(' ') + 1)), JSON.parse(lines[0].slice(lines[0].indexOf(' ') + 1)))
  } else {
    t.diagnostic('no Python 3.10+ on PATH: the line comes from the local ensure_ascii encoder only')
  }
  for (const line of lines) {
    assert.match(line, /^[\u0020-\u007e]*$/u, 'the line is printable ASCII')
    assert.match(line, /\\ud83d\\ude00/u, 'a character outside the BMP travels as a surrogate pair escape')
    const parsed = parseOsoSupervisorLine(line)
    assert.equal(parsed?.kind, 'ready')
    assert.deepEqual(parsed.ready, ready)
  }
})

test('a Chinese error report reaches the app as written', { skip }, async (t) => {
  const { parseOsoSupervisorLine, OsoSupervisorError } = await supervisorModule(t)
  const report = {
    code: 'DESKTOP_DATA_IN_INSTALL', message: `data folder inside the installation: ${profile}`,
    what: `数据文件夹位于安装目录内：${profile}`, hint: '请把数据文件夹移到安装目录之外，然后重新启动 OS Optics。🔭',
  }
  const line = python === undefined ? `OSO_DESKTOP_ERROR ${asciiJson(report)}` : pythonLine('OSO_DESKTOP_ERROR', report)
  assert.match(line, /^[\u0020-\u007e]*$/u)
  const parsed = parseOsoSupervisorLine(line)
  assert.equal(parsed?.kind, 'error')
  assert.ok(parsed.error instanceof OsoSupervisorError)
  assert.equal(parsed.error.code, report.code)
  assert.equal(parsed.error.what, report.what)
  assert.equal(parsed.error.hint, report.hint)
  assert.ok(parsed.error.message.includes(report.what) && parsed.error.message.includes(report.hint) && parsed.error.message.includes(report.code))
})

test('OSO_DESKTOP_RELAUNCH is a relaunch request; unknown kinds and other output are ignored', { skip }, async (t) => {
  const { parseOsoSupervisorLine } = await supervisorModule(t)
  for (const reason of ['import', 'rollback']) {
    assert.deepEqual(parseOsoSupervisorLine(`OSO_DESKTOP_RELAUNCH ${asciiJson({ reason })}`), { kind: 'relaunch', relaunch: { reason } })
  }
  assert.throws(() => parseOsoSupervisorLine('OSO_DESKTOP_RELAUNCH {}'), /names no reason/)
  assert.equal(parseOsoSupervisorLine(`OSO_DESKTOP_SOMETHING_NEW ${asciiJson({ reason: 'import' })}`), undefined)
  assert.equal(parseOsoSupervisorLine('the launcher printed this for people'), undefined)
  assert.equal(parseOsoSupervisorLine(''), undefined)
})

test('OSO_DESKTOP_IMPORTING is import progress; odd fields never fail a running import', { skip }, async (t) => {
  const { parseOsoSupervisorLine } = await supervisorModule(t)
  for (const progress of [{ action: 'import', elapsed_s: 0 }, { action: 'rollback', elapsed_s: 30 }]) {
    const lines = [`OSO_DESKTOP_IMPORTING ${asciiJson(progress)}`]
    if (python !== undefined) lines.push(pythonLine('OSO_DESKTOP_IMPORTING', progress))
    for (const line of lines) {
      assert.deepEqual(parseOsoSupervisorLine(line), {
        kind: 'importing', importing: { action: progress.action, elapsedSeconds: progress.elapsed_s },
      })
    }
  }
  // A sign of life only: whatever the fields say, the line parses (a protocol failure would stop the supervisor).
  for (const odd of [{}, { action: '', elapsed_s: -1 }, { action: 7, elapsed_s: 'soon' }, { action: 'import', elapsed_s: null }]) {
    const parsed = parseOsoSupervisorLine(`OSO_DESKTOP_IMPORTING ${JSON.stringify(odd)}`)
    assert.equal(parsed?.kind, 'importing', JSON.stringify(odd))
    assert.equal(typeof parsed.importing.action, 'string')
    assert.ok(parsed.importing.action !== '')
    assert.ok(parsed.importing.elapsedSeconds === undefined || parsed.importing.elapsedSeconds >= 0)
  }
})

test('the import notice speaks the app\'s language, names an undo as such and is a script-free page', { skip }, async (t) => {
  const { osoImportNotice, osoImportNoticeUrl } = await supervisorModule(t)
  const cjk = /[\u4e00-\u9fff]/u
  const english = osoImportNotice('en', 'import')
  const chinese = osoImportNotice('zh-CN', 'import')
  assert.equal(english.lang, 'en')
  assert.equal(chinese.lang, 'zh-CN')
  assert.ok(!cjk.test(english.title + english.detail))
  assert.ok(cjk.test(chinese.title) && cjk.test(chinese.detail))
  for (const language of ['en', 'zh-CN']) {
    const undo = osoImportNotice(language, 'rollback')
    assert.equal(undo.lang, language)
    assert.notEqual(undo.title, osoImportNotice(language, 'import').title, 'an undo is not called an import')
  }
  for (const other of ['ja', 'de', 'pt', 'fr']) assert.deepEqual(osoImportNotice(other, 'import'), english, other)
  assert.deepEqual(osoImportNotice('zh', 'import'), chinese)
  assert.deepEqual(osoImportNotice('en', 'something-new'), english, 'an unknown action reads as an import')
  for (const notice of [english, chinese, osoImportNotice('zh-CN', 'rollback')]) {
    const pages = [true, false].map((dark) => {
      const url = osoImportNoticeUrl(notice, dark)
      assert.ok(url.startsWith('data:text/html;charset=utf-8,'))
      return decodeURIComponent(url.slice(url.indexOf(',') + 1))
    })
    assert.notEqual(pages[0], pages[1], 'dark and light pages differ')
    for (const page of pages) {
      assert.ok(page.includes(`lang="${notice.lang}"`))
      assert.ok(page.includes(notice.title) && page.includes(notice.detail))
      assert.match(page, /Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"/u)
      assert.doesNotMatch(page, /<script|https?:/iu, 'no script and no request')
    }
  }
  const hostile = osoImportNoticeUrl({ lang: 'en', title: '<img src=x onerror=1>', detail: '"&' }, false)
  assert.doesNotMatch(decodeURIComponent(hostile), /<img/u, 'text is escaped')
})

/** A fake will-quit event. */
function quitEvent() {
  const event = { prevented: 0, preventDefault() { event.prevented++ } }
  return event
}

test('will-quit holds the quit until the supervisor has stopped, then exits once', { skip }, async (t) => {
  const { createOsoWillQuitHandler } = await supervisorModule(t)
  const calls = []
  let finishStop
  const handler = createOsoWillQuitHandler({
    stop: () => { calls.push('stop'); return new Promise((resolve) => { finishStop = resolve }) },
    exit: () => { calls.push('exit') },
    timeoutMs: 60_000,
  })
  const first = quitEvent()
  handler(first)
  assert.equal(first.prevented, 1, 'the default quit is held')
  const again = quitEvent()
  handler(again)
  assert.equal(again.prevented, 1, 'a second quit while stopping is held as well')
  await new Promise((resolve) => { setTimeout(resolve, 20) })
  assert.deepEqual(calls, ['stop'], 'one stop, and no exit before it has finished')
  finishStop()
  await new Promise((resolve) => { setTimeout(resolve, 0) })
  assert.deepEqual(calls, ['stop', 'exit'])
  const late = quitEvent()
  handler(late)
  assert.equal(late.prevented, 0, 'after the exit nothing is held')
  assert.deepEqual(calls, ['stop', 'exit'])
})

test('will-quit exits anyway when the stop hangs past its bound or fails', { skip }, async (t) => {
  const { createOsoWillQuitHandler, OSO_QUIT_WAIT_MS } = await supervisorModule(t)
  assert.ok(OSO_QUIT_WAIT_MS > 3_000 + 5_000, 'the default bound outlasts the supervisor\'s own stdin-SIGTERM-SIGKILL escalation')
  const hung = []
  const began = Date.now()
  await new Promise((resolve) => {
    createOsoWillQuitHandler({ stop: () => new Promise(() => {}), exit: () => { hung.push(Date.now() - began); resolve() }, timeoutMs: 80, log: () => {} })(quitEvent())
  })
  assert.equal(hung.length, 1)
  assert.ok(hung[0] >= 70, `exited after the bound (${String(hung[0])} ms)`)
  for (const stop of [() => Promise.reject(new Error('stop failed')), () => { throw new Error('stop threw') }]) {
    const messages = []
    await new Promise((resolve) => {
      createOsoWillQuitHandler({ stop, exit: resolve, timeoutMs: 60_000, log: (message) => { messages.push(message) } })(quitEvent())
    })
    assert.equal(messages.length, 1, 'the failure is logged and the app still exits')
  }
})

/** Fake app collaborators recording what the relaunch handler did. */
function quitPath({ approve = true, quitting = false } = {}) {
  const calls = []
  let resolveConfirm
  const state = { quitting }
  const actions = {
    isQuitting: () => state.quitting,
    confirm: () => { calls.push('confirm'); return new Promise((resolve) => { resolveConfirm = resolve }) },
    relaunch: () => { calls.push('relaunch') },
    quit: () => { calls.push('quit'); state.quitting = true },
  }
  return { calls, actions, state, answer: () => { resolveConfirm(approve) } }
}

test('a relaunch request takes the quit decision first and restarts only when it is approved', { skip }, async (t) => {
  const { createOsoRelaunchHandler } = await supervisorModule(t)
  const approved = quitPath({ approve: true })
  const handle = createOsoRelaunchHandler(approved.actions)
  const first = handle({ reason: 'import' })
  const joined = handle({ reason: 'import' })
  assert.deepEqual(approved.calls, ['confirm'], 'nothing is scheduled while the decision is open, and a second request joins it')
  approved.answer()
  assert.equal(await first, 'relaunching')
  assert.equal(await joined, 'relaunching')
  assert.deepEqual(approved.calls, ['confirm', 'relaunch', 'quit'])
  assert.equal(await handle({ reason: 'import' }), 'ignored', 'a request during the quit changes nothing')
  assert.deepEqual(approved.calls, ['confirm', 'relaunch', 'quit'])
})

test('a cancelled quit leaves the app running with nothing scheduled; the next request asks again', { skip }, async (t) => {
  const { createOsoRelaunchHandler } = await supervisorModule(t)
  const cancelled = quitPath({ approve: false })
  const handle = createOsoRelaunchHandler(cancelled.actions)
  const outcome = handle({ reason: 'rollback' })
  cancelled.answer()
  assert.equal(await outcome, 'cancelled')
  assert.deepEqual(cancelled.calls, ['confirm'], 'no relaunch is scheduled (Electron cannot withdraw one) and no quit')
  const again = handle({ reason: 'rollback' })
  assert.deepEqual(cancelled.calls, ['confirm', 'confirm'])
  cancelled.answer()
  assert.equal(await again, 'cancelled')

  const quitting = quitPath({ quitting: true })
  assert.equal(await createOsoRelaunchHandler(quitting.actions)({ reason: 'import' }), 'ignored')
  assert.deepEqual(quitting.calls, [])
})

test('a mounted Linux AppImage restarts from its file; every other app restarts its own executable', { skip }, async (t) => {
  const { osoRelaunchOptions } = await supervisorModule(t)
  const appImage = '/home/张三/Apps/OSO-1.1.0-linux-x64.AppImage'
  const mount = '/tmp/.mount_OSOabc'
  const argv = [`${mount}/os-optics`, '--no-sandbox', '/home/张三/文档 😀']
  const mounted = { APPIMAGE: appImage, APPDIR: mount }
  // The mount is gone once the app exits: the new instance is the AppImage file with the same arguments.
  assert.deepEqual(osoRelaunchOptions('linux', mounted, argv[0], argv), { execPath: appImage, args: argv.slice(1) })
  assert.deepEqual(osoRelaunchOptions('linux', { ...mounted, APPDIR: `${mount}/` }, argv[0], argv)?.execPath, appImage)
  // Electron's default (the running executable): an extracted or unpacked app, whatever it inherited, and other systems.
  const extracted = '/opt/squashfs-root/os-optics'
  assert.equal(osoRelaunchOptions('linux', mounted, extracted, [extracted]), undefined, 'not inside the mount: an inherited APPIMAGE')
  assert.equal(osoRelaunchOptions('linux', { APPDIR: mount }, argv[0], argv), undefined)
  assert.equal(osoRelaunchOptions('linux', { APPIMAGE: appImage }, argv[0], argv), undefined)
  assert.equal(osoRelaunchOptions('linux', { APPIMAGE: 'relative.AppImage', APPDIR: mount }, argv[0], argv), undefined)
  assert.equal(osoRelaunchOptions('linux', { ...mounted, APPDIR: `${mount}x` }, argv[0], argv), undefined, 'a sibling folder is not the mount')
  for (const platform of ['win32', 'darwin']) assert.equal(osoRelaunchOptions(platform, mounted, argv[0], argv), undefined, platform)
})

/**
 * Real child processes: the supervisor starts the payload's runtime exactly as it starts the bundled one
 * (osoSupervisorCommand: `<runtime> -I -B <payload>/app/launcher/oso_launcher.py --desktop-supervisor ...`, stdin, stdout
 * and stderr piped). On Windows that runtime is `runtime\\python\\python.exe`, which must be a real program, so the stand-in
 * there needs a Python 3.10+ on PATH; with OSO_DESKTOP_REQUIRE_PYTHON=1 its absence fails these tests.
 */
const realProcess = skip || (process.platform === 'win32' && python === undefined && !requirePython
  ? 'Windows runs runtime\\python\\python.exe: the stand-in runtime needs a Python 3.10+ on PATH'
  : false)

/**
 * Writes a stand-in runtime into `payload` whose launcher is the Node (CommonJS) program `source`.
 *
 * POSIX: `runtime/python/bin/python3` is `source` with a Node shebang.
 * Windows: `runtime\\python` is a Python virtual environment (`python -m venv`) whose redirector is copied to
 * `runtime\\python\\python.exe` beside its pyvenv.cfg, so the supervisor starts a real CPython the way it starts the
 * bundled one, with `-I -B` and the stdin pipe; `oso_launcher.py` runs `source` on that process's own stdin, stdout and
 * stderr and exits with its exit code. The process that reads the stdin pipe and writes the machine lines is `source`
 * (its `process.pid`), under the supervisor process.
 */
function writeStandInRuntime(payload, source) {
  const launcher = join(payload, 'app', 'launcher')
  mkdirSync(launcher, { recursive: true })
  if (process.platform !== 'win32') {
    const bin = join(payload, 'runtime', 'python', 'bin')
    mkdirSync(bin, { recursive: true })
    const script = join(bin, 'python3')
    writeFileSync(script, `#!${process.execPath}\n${source}`)
    chmodSync(script, 0o755)
    writeFileSync(join(launcher, 'oso_launcher.py'), '# the fake runtime above stands in for the launcher\n')
    return
  }
  assert.ok(python !== undefined, 'no Python 3.10+ on PATH for the stand-in runtime (OSO_DESKTOP_REQUIRE_PYTHON=1)')
  const runtime = join(payload, 'runtime', 'python')
  const venv = spawnSync(python, ['-m', 'venv', '--without-pip', runtime], { encoding: 'utf8' })
  assert.equal(venv.status, 0, `python -m venv: ${venv.stderr}`)
  // The redirector finds the pyvenv.cfg in its own folder first, and runs the base interpreter named there.
  copyFileSync(join(runtime, 'Scripts', 'python.exe'), join(runtime, 'python.exe'))
  const script = join(launcher, 'stand-in.cjs')
  writeFileSync(script, source)
  // A JSON string is a valid Python string literal.
  writeFileSync(join(launcher, 'oso_launcher.py'), [
    '# Stand-in launcher: the Node program beside it speaks the protocol on this process\'s own stdin, stdout and stderr.',
    'import subprocess',
    'import sys',
    '# As started (-I -B <this file> --desktop-supervisor ...), so the program sees the supervisor\'s command line.',
    'arguments = getattr(sys, "orig_argv", sys.argv)[1:]',
    `sys.exit(subprocess.call([${JSON.stringify(process.execPath)}, ${JSON.stringify(script)}, *arguments],`,
    '                         stdin=sys.stdin, stdout=sys.stdout, stderr=sys.stderr))',
    '',
  ].join('\n'))
}

/** A payload whose launcher is a Node program speaking the launcher's protocol. */
function fakePayload(t) {
  const payload = temporaryDirectory(t, 'oso-desktop-payload-')
  writeStandInRuntime(payload, `
const ascii = value => JSON.stringify(value).replace(/[\\u007f-\\uffff]/g, unit => '\\\\u' + unit.charCodeAt(0).toString(16).padStart(4, '0'))
const ready = ${JSON.stringify(ready)}
ready.env = { ...ready.env, SEEN_OSO: Object.keys(process.env).filter(name => /^oso_|^electron_run_as_node$/iu.test(name)).join(','), SEEN_ARGS: process.argv.slice(2).join(' ') }
const line = 'OSO_DESKTOP_READY ' + ascii(ready) + '\\n'
process.stdout.write('launcher: preparing (people-facing text)\\n')
// The ready line arrives in pieces, as a pipe may deliver it.
process.stdout.write(line.slice(0, 40))
setTimeout(() => {
  process.stdout.write(line.slice(40) + 'OSO_DESKTOP_VIEWER ' + ascii({ url: 'http://127.0.0.1:2/' }) + '\\n')
  setTimeout(() => { process.stdout.write('OSO_DESKTOP_RELAUNCH ' + ascii({ reason: 'import' }) + '\\r\\n') }, 50)
}, 50)
process.stdin.resume()
process.stdin.on('end', () => process.exit(0))
`)
  return payload
}

test('a real supervisor process: scrubbed environment, exact non-ASCII ready line, relaunch request, clean stop',
  { skip: realProcess }, async (t) => {
    const { OsoSupervisor } = await supervisorModule(t)
    const payload = fakePayload(t)
    const logs = temporaryDirectory(t, 'oso-desktop-logs-')
    const supervisor = await OsoSupervisor.start(payload, {
      ...process.env, OSO_ROOT: '/portable/OSO-0.9.0-linux-x64', OSO_DATA_DIR: '/portable/data', OSO_LAN_ONLY: '1', ELECTRON_RUN_AS_NODE: '1',
    }, { parentOrigin: 'dsh-app://app', logDirectory: logs, timeoutMs: 20_000 })
    try {
      assert.equal(supervisor.ready.env.SEEN_OSO, '', 'the supervisor saw no OSO_* variable and no ELECTRON_RUN_AS_NODE')
      assert.match(supervisor.ready.env.SEEN_ARGS, /^-I -B .*oso_launcher\.py --desktop-supervisor --parent-origin dsh-app:\/\/app$/u)
      assert.equal(supervisor.ready.workspace, ready.workspace)
      assert.equal(supervisor.ready.env.DSH_HOME, ready.env.DSH_HOME)
      const request = await new Promise((resolve) => { supervisor.onRelaunch(resolve) })
      assert.deepEqual(request, { reason: 'import' })
      assert.equal(await Promise.race([supervisor.exited.then(() => 'ended'), Promise.resolve('running')]), 'running')
    } finally {
      await supervisor.stop(2_000)
    }
    await supervisor.exited
    const log = await supervisorLog(logs)
    assert.match(log, /OSO_DESKTOP_RELAUNCH/u)
    assert.match(log, /supervisor exited 0$/mu)
  })

/**
 * The supervisor's log in `logs` once it records the exit (a write stream: the line lands shortly after the process has
 * gone). `supervisor exited 0` means the launcher ended by itself; one stopped by a signal shows another code (POSIX:
 * the stand-in's SIGTERM handler exits 143) or the signal's name, and on Windows, where a kill delivers no signal to any
 * handler, exit code 1.
 */
async function supervisorLog(logs) {
  let log = ''
  for (const deadline = Date.now() + 5_000; Date.now() < deadline; await new Promise((resolve) => { setTimeout(resolve, 20) })) {
    log = existsSync(join(logs, 'supervisor.log')) ? readFileSync(join(logs, 'supervisor.log'), 'utf8') : ''
    if (/supervisor exited/u.test(log)) break
  }
  return log
}

/** Whether the supervisor process is still running: a stop by a signal during the start would have ended it. */
const stillRunning = async (supervisor) => await Promise.race([supervisor.exited.then(() => false), new Promise((resolve) => { setImmediate(resolve, true) })])

/**
 * A payload whose launcher is a Node program running `body` with `send(kind, value)` (an ASCII machine line, as the
 * launcher writes it), `ready` (a valid ready payload carrying the script's pid) and `note(text)` (appends to the
 * returned events file); it exits when its stdin closes, after `stopDelayMs`. A failed start is reported while that
 * process is still stopping, and it may still write its notes: the test's folders are removed only once it has gone.
 */
function scriptedPayload(t, body, { stopDelayMs = 0 } = {}) {
  let events
  // Registered before the folders' own removal, so it runs before it.
  t.after(async () => {
    const pid = Number(/ start (\d+)$/mu.exec(existsSync(events) ? readFileSync(events, 'utf8') : '')?.[1])
    // No PID: the process was stopped before it ran a line of the script, and it writes nothing.
    if (Number.isNaN(pid)) return
    for (const deadline = Date.now() + 10_000; ; await new Promise((resolve) => { setTimeout(resolve, 10) })) {
      try { process.kill(pid, 0) } catch { return }
      assert.ok(Date.now() < deadline, 'the stand-in launcher stops')
    }
  })
  const payload = temporaryDirectory(t, 'oso-desktop-payload-')
  events = join(payload, 'events.log')
  writeStandInRuntime(payload, `
const { appendFileSync } = require('node:fs')
const ascii = value => JSON.stringify(value).replace(/[\\u007f-\\uffff]/g, unit => '\\\\u' + unit.charCodeAt(0).toString(16).padStart(4, '0'))
const send = (kind, value) => { process.stdout.write(kind + ' ' + ascii(value) + '\\n') }
const note = text => { appendFileSync(${JSON.stringify(events)}, Date.now() + ' ' + text + '\\n') }
const ready = { ...${JSON.stringify(ready)}, env: { ...${JSON.stringify(ready.env)}, PID: String(process.pid) } }
note('start ' + process.pid)
process.on('SIGTERM', () => { note('SIGTERM'); process.exit(143) })
process.stdin.resume()
process.stdin.on('end', () => { note('stdin closed'); setTimeout(() => { note('exit'); process.exit(0) }, ${String(stopDelayMs)}) })
${body}
`)
  return { payload, events: () => { try { return readFileSync(events, 'utf8') } catch { return '' } } }
}

test('a real supervisor process reads the app\'s language from OSO_LANG and no other inherited OSO_* value',
  { skip: realProcess }, async (t) => {
    const { OsoSupervisor } = await supervisorModule(t)
    const { payload } = scriptedPayload(t, `
const seen = Object.fromEntries(Object.entries(process.env).filter(([name]) => /^oso_/iu.test(name)))
send('OSO_DESKTOP_READY', { ...ready, env: { ...ready.env, SEEN: JSON.stringify(seen) } })`)
    for (const language of ['zh-CN', 'en']) {
      const supervisor = await OsoSupervisor.start(payload, {
        ...process.env, LANG: 'de_DE.UTF-8', OSO_LANG: language === 'en' ? 'zh-CN' : 'en', OSO_ROOT: '/portable/OSO-0.9.0-linux-x64',
      }, { parentOrigin: 'dsh-app://app', logDirectory: temporaryDirectory(t, 'oso-desktop-logs-'), timeoutMs: 20_000, language })
      try {
        assert.deepEqual(JSON.parse(supervisor.ready.env.SEEN), { OSO_LANG: language })
      } finally {
        await supervisor.stop(2_000)
      }
    }
  })

test('a long import keeps the start alive: the deadline counts from the last progress line, never a SIGTERM',
  { skip: realProcess }, async (t) => {
    const { OsoSupervisor } = await supervisorModule(t)
    // The first deadline also covers the stand-in's own start, which a busy machine makes slow.
    const timeoutMs = 1_000
    // Progress every 375 ms for about four deadlines, then ready; one progress line after ready is not progress.
    const { payload, events } = scriptedPayload(t, `
let beats = 0
const began = Date.now()
const beat = setInterval(() => {
  send('OSO_DESKTOP_IMPORTING', { action: 'import', elapsed_s: Math.floor((Date.now() - began) / 1000) })
  if (++beats === 11) { clearInterval(beat); send('OSO_DESKTOP_READY', ready); send('OSO_DESKTOP_IMPORTING', { action: 'import', elapsed_s: 9 }) }
}, 375)`)
    const progress = []
    const began = Date.now()
    const supervisor = await OsoSupervisor.start(payload, process.env, {
      parentOrigin: 'dsh-app://app', logDirectory: temporaryDirectory(t, 'oso-desktop-logs-'), timeoutMs,
      onImporting: (item) => { progress.push(item) },
    })
    try {
      assert.ok(Date.now() - began > 3 * timeoutMs, 'the start outlasted several deadlines')
      assert.equal(progress.length, 11, 'each line before ready reaches the listener, none after it')
      assert.ok(progress.every(item => item.action === 'import'))
      // POSIX: the stand-in notes a SIGTERM. Windows delivers none to it, so there only the running process says so.
      assert.doesNotMatch(events(), /SIGTERM/u)
      assert.ok(await stillRunning(supervisor), 'the supervisor was not stopped during the long start')
    } finally {
      await supervisor.stop(2_000)
    }
  })

test('an import that goes silent still times out, counted from its last progress line', { skip: realProcess }, async (t) => {
  const { OsoSupervisor } = await supervisorModule(t)
  const timeoutMs = 1_000
  const { payload, events } = scriptedPayload(t, `
let beats = 0
const beat = setInterval(() => { send('OSO_DESKTOP_IMPORTING', { action: 'rollback', elapsed_s: beats }); note('beat'); if (++beats === 4) clearInterval(beat) }, 250)`)
  const listener = []
  const failure = await OsoSupervisor.start(payload, process.env, {
    parentOrigin: 'dsh-app://app', logDirectory: temporaryDirectory(t, 'oso-desktop-logs-'), timeoutMs,
    onImporting: (item) => { listener.push(item); throw new Error('a failing listener changes nothing') },
  }).then(() => undefined, (error) => error)
  const failedAt = Date.now()
  assert.equal(failure?.code, 'SUPERVISOR_TIMEOUT')
  assert.equal(listener.length, 4)
  assert.ok(listener.every(item => item.action === 'rollback'))
  const beats = [...events().matchAll(/^(\d+) beat$/gmu)].map(match => Number(match[1]))
  assert.equal(beats.length, 4)
  assert.ok(failedAt - beats.at(-1) >= timeoutMs - 30, `the deadline ran from the last line (${String(failedAt - beats.at(-1))} ms)`)
  assert.ok(failedAt - beats[0] >= timeoutMs + 3 * 200, 'not from the first one')
})

test('a relaunch request quits through will-quit: the app exits only after the supervisor has gone',
  { skip: realProcess }, async (t) => {
    const { OsoSupervisor, createOsoRelaunchHandler, createOsoWillQuitHandler } = await supervisorModule(t)
    // The launcher takes a while to stop (its Viewer), as the real one does.
    const { payload, events } = scriptedPayload(t, `
send('OSO_DESKTOP_READY', ready)
setTimeout(() => { send('OSO_DESKTOP_RELAUNCH', { reason: 'import' }) }, 50)`, { stopDelayMs: 300 })
    const logs = temporaryDirectory(t, 'oso-desktop-logs-')
    const supervisor = await OsoSupervisor.start(payload, process.env, {
      parentOrigin: 'dsh-app://app', logDirectory: logs, timeoutMs: 20_000,
    })
    const pid = Number(supervisor.ready.env.PID)
    const alive = () => { try { process.kill(pid, 0); return true } catch { return false } }
    t.after(() => { if (alive()) process.kill(pid, 'SIGKILL') })
    const calls = []
    let exited
    const done = new Promise((resolve) => { exited = resolve })
    // Electron's quit as far as this matters: will-quit listeners run; a prevented quit does not end the app.
    const willQuit = createOsoWillQuitHandler({
      stop: () => supervisor.stop(),
      exit: () => { calls.push(`exit (supervisor ${alive() ? 'running' : 'gone'})`); exited() },
    })
    const quit = () => {
      calls.push('quit')
      const event = quitEvent()
      willQuit(event)
      if (event.prevented === 0) calls.push('ended without waiting')
    }
    const relaunch = createOsoRelaunchHandler({
      isQuitting: () => calls.includes('quit'), confirm: () => Promise.resolve(true),
      relaunch: () => { calls.push('relaunch') }, quit,
    })
    supervisor.onRelaunch((request) => { void relaunch(request) })
    await done
    assert.deepEqual(calls, ['relaunch', 'quit', 'exit (supervisor gone)'])
    assert.match(events(), /stdin closed[\s\S]*exit/u, 'the supervisor stopped the documented way (stdin), not by a signal')
    // POSIX: the stand-in notes a SIGTERM. Windows delivers none to it, so the exit code says it on both.
    assert.doesNotMatch(events(), /SIGTERM/u)
    assert.match(await supervisorLog(logs), /supervisor exited 0$/mu, 'the launcher ended by itself, not by a signal')
  })

test('a build without an update feed gets no update-channel bridge (no channel row, toast or nightly unlock)', { skip }, async (t) => {
  // apps/desktop/src/oso-update-flag.ts: main adds the argument to a window only when the packaged app has an
  // updater configuration; the preload builds the channel bridge through osoUpdateChannels.
  const directory = temporaryDirectory(t, 'oso-desktop-update-flag-')
  writeFileSync(join(directory, 'oso-update-flag.ts'), seriesNewFile('apps/desktop/src/oso-update-flag.ts'))
  const flag = await import(pathToFileURL(join(directory, 'oso-update-flag.ts')).href)
  let built = 0
  const create = () => { built++; return { get: () => undefined } }
  assert.equal(flag.osoUpdateChannels(['electron', '--type=renderer'], create), undefined)
  assert.equal(built, 0, 'without the argument the bridge is never even built')
  assert.notEqual(flag.osoUpdateChannels(['electron', '--type=renderer', flag.OSO_UPDATES_ARGUMENT], create), undefined)
  assert.equal(built, 1)
  assert.equal(readProduct().updateFeed, null, 'the OS Optics product has no update feed, so its builds have no bridge')
})
