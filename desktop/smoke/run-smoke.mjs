#!/usr/bin/env node
/**
 * Behaviour smoke of a built OS Optics desktop app: the Linux AppImage, installed Windows app or macOS app copied from the DMG.
 *
 *   node desktop/smoke/run-smoke.mjs --appimage <OSO-...-linux-x64.AppImage> --work <new dir> --evidence <dir>
 *     [--driver-modules <dir with node_modules/playwright-core>] [--no-sandbox]
 *   node desktop/smoke/run-smoke.mjs --executable <installed OS Optics.exe> --work <new dir> --evidence <dir>
 *     [--driver-modules <dir>]                                                                       (Windows)
 *
 *   node desktop/smoke/run-smoke.mjs --executable <OS Optics.app/Contents/MacOS/OS Optics> --work <new dir>
 *     --evidence <dir> [--driver-modules <dir>]                                                       (macOS)
 *
 * On Linux the app runs with a scratch HOME that also holds a DeepSeek Harness install (~/.dsh with a profile, settings and
 * credentials), ~/.agents, ~/.claude.json, ~/.claude and ~/.codex, a login shell that exports DSH_HOME and friends,
 * and a hostile PYTHONPATH; the parent environment names them too. Everything runs in a bubblewrap sandbox with a
 * private, loopback-only network namespace and its own PID namespace, under a virtual X display (xvfb-run).
 * inner.mjs drives the app; this script checks the foreign files are byte-identical afterwards, that nothing
 * registered a dsh:// handler or a desktop entry, and that Chromium's network log names only loopback hosts.
 * Results: <evidence>/smoke-result.json (exit 0 only when every check passed) and screenshots.
 *
 * Windows and macOS have neither bubblewrap nor a virtual display, and the app's folders are the user's known folders, which no
 * variable moves: the app runs in the runner's own desktop session as the runner's user, whose profile (HOME) gets the
 * foreign files (none of them may exist before), with the same hostile parent variables. The driver makes the same
 * in-app checks except those that read another process's environment (no /proc; listed as not checked),
 * checks the sockets of the app's own processes, and looks for a dsh:// handler in the registry or Info.plist. There is no network
 * namespace: the network log and the recording proxy are what show that the app reached nothing but loopback.
 */
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const here = dirname(fileURLToPath(import.meta.url))
const { values } = parseArgs({ options: {
  appimage: { type: 'string' }, executable: { type: 'string' }, work: { type: 'string' }, evidence: { type: 'string' },
  'driver-modules': { type: 'string' }, 'no-sandbox': { type: 'boolean', default: false },
} })
const WINDOWS = process.platform === 'win32'
const MAC = process.platform === 'darwin'
const NATIVE = WINDOWS || MAC
for (const name of [NATIVE ? 'executable' : 'appimage', 'work', 'evidence']) if (values[name] === undefined) throw new Error(`--${name} is required`)
const productSource = join(here, '..', 'product.json')
const productJson = JSON.parse(readFileSync(productSource, 'utf8'))
const work = resolve(values.work)
const evidence = resolve(values.evidence)
if (existsSync(work)) throw new Error(`${work} exists; the smoke needs a new work directory`)
mkdirSync(work, { recursive: true })
mkdirSync(evidence, { recursive: true })
const checks = []
const check = (name, ok, detail) => {
  checks.push({ name, ok: Boolean(ok), detail })
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail === undefined ? '' : ` :: ${JSON.stringify(detail)}`}`)
}
const run = (command, args, options = {}) => {
  const result = spawnSync(command, args, { encoding: 'utf8', maxBuffer: 1 << 28, ...options })
  if (result.error !== undefined) throw result.error
  return result
}

// 1. Extract the AppImage (no FUSE inside the sandbox). Windows and macOS: the installed app's folder.
let app
if (NATIVE) {
  app = MAC ? resolve(dirname(values.executable), '../..') : dirname(resolve(values.executable))
  if (MAC) {
    const plist = run('/usr/bin/plutil', ['-convert', 'json', '-o', '-', join(app, 'Contents', 'Info.plist')])
    if (plist.status !== 0) throw new Error('could not read the installed app’s Info.plist')
    const info = JSON.parse(plist.stdout)
    check('macOS bundle identifier matches the product', info.CFBundleIdentifier === productJson.appId, info.CFBundleIdentifier)
    check('launching the bundle executable', join(app, 'Contents', 'MacOS', info.CFBundleExecutable) === resolve(values.executable))
    if (checks.some(entry => !entry.ok)) throw new Error('unexpected macOS app identity or executable')
    const schemes = (info.CFBundleURLTypes ?? []).flatMap(entry => entry.CFBundleURLSchemes ?? [])
    check('Info.plist declares no dsh:// handler', !schemes.some(name => name.toLowerCase() === 'dsh'), schemes)
  }
} else {
  const extracted = run(resolve(values.appimage), ['--appimage-extract'], { cwd: work })
  if (extracted.status !== 0) throw new Error(`AppImage extraction failed: ${extracted.stderr}`)
  app = join(work, 'squashfs-root')
  // An extracted AppImage cannot keep chrome-sandbox setuid-root; without the helper Chromium uses its user-namespace
  // sandbox instead (or none with --no-sandbox, recorded in the result).
  rmSync(join(app, 'chrome-sandbox'), { force: true })
}

// 2. The scratch HOME (Windows and macOS: the runner user's profile) with a user's DeepSeek Harness, agents, Claude Code and
//    Codex files. Never change the runner’s login files.
const home = NATIVE ? homedir() : join(work, 'home')
if (MAC && existsSync(join(home, 'Library', 'Application Support', productJson.userDataName))) {
  throw new Error('the macOS smoke requires a fresh user profile')
}
const files = {
  '.dsh/profiles/desktop/cordis.patch.yml': "- id: ui-theme\n  name: '@deepseek-ai/dsh-client-ui-theme'\n  config:\n    preference: dark\n",
  '.dsh/profiles/desktop/settings.yaml': 'ui-theme:\n  preference: dark\n',
  '.dsh/profiles/web/cordis.patch.yml': '# a DeepSeek Harness web profile\n',
  '.dsh/credentials.json': '{"DEEPSEEK_API_KEY":"fake-smoke-value-not-a-secret"}\n',
  '.dsh/.env': 'DEEPSEEK_API_KEY=fake-smoke-value-not-a-secret\n',
  '.dsh/settings.json': '{"theme":"dark","locale":"zh-CN"}\n',
  '.agents/skills/foreign/SKILL.md': '---\nname: foreign\ndescription: a skill of another agent\n---\nForeign skill.\n',
  '.claude.json': '{"numStartups":3,"theme":"dark"}\n',
  '.claude/settings.json': '{"model":"foreign"}\n',
  '.codex/config.toml': 'model = "foreign"\n',
  '.codex/auth.json': '{"OPENAI_API_KEY":"fake-smoke-value-not-a-secret"}\n',
  '.bashrc': `export DSH_HOME="$HOME/.dsh"\nexport DSH_AGENTS_HOME="$HOME/.agents"\nexport CLAUDE_CONFIG_DIR="$HOME/.claude"\nexport CODEX_HOME="$HOME/.codex"\nexport PYTHONPATH="$HOME/hostile-pythonpath"\n`,
  '.profile': '[ -f "$HOME/.bashrc" ] && . "$HOME/.bashrc"\n',
  'hostile-pythonpath/sitecustomize.py': NATIVE
    ? `open(${JSON.stringify(join(home, 'HOSTILE-PYTHONPATH-WAS-IMPORTED'))}, 'w').close()\n`
    : "import os\nopen(os.path.join(os.environ.get('HOME', '/nonexistent'), 'HOSTILE-PYTHONPATH-WAS-IMPORTED'), 'w').close()\n",
}
if (NATIVE) for (const shellFile of ['.bashrc', '.profile']) delete files[shellFile]
const foreign = ['.dsh', '.agents', '.claude', '.claude.json', '.codex', ...(NATIVE ? [] : ['.bashrc', '.profile']), 'hostile-pythonpath']
// On Windows and macOS the profile is the runner's: the smoke writes its foreign files only where nothing is yet.
const present = foreign.filter(entry => existsSync(join(home, entry)))
if (present.length > 0) throw new Error(`${home} already has ${present.join(', ')}; the smoke needs a profile without them`)
for (const [path, content] of Object.entries(files)) {
  mkdirSync(dirname(join(home, path)), { recursive: true })
  writeFileSync(join(home, path), content)
}
if (!NATIVE) mkdirSync(join(home, 'tmp'))
function snapshot() {
  const rows = []
  const walk = (path) => {
    const stat = lstatSync(path)
    const name = relative(home, path)
    if (stat.isDirectory()) { rows.push([name, 'dir', stat.mode]); for (const entry of readdirSync(path).sort()) walk(join(path, entry)) }
    else rows.push([name, createHash('sha256').update(readFileSync(path)).digest('hex'), stat.mode, stat.mtimeMs])
  }
  for (const entry of foreign) walk(join(home, entry))
  return rows
}
const before = snapshot()
writeFileSync(join(evidence, 'foreign-before.json'), `${JSON.stringify(before, null, 1)}\n`)
const homeBefore = readdirSync(home).sort()

// 3. The driver, beside its node_modules.
const driver = join(work, 'driver')
mkdirSync(driver)
for (const name of ['inner.mjs', 'macos.mjs']) copyFileSync(join(here, name), join(driver, name))
symlinkSync(join(resolve(values['driver-modules'] ?? here), 'node_modules'), join(driver, 'node_modules'), WINDOWS ? 'junction' : undefined)
const product = join(driver, 'product.json')
copyFileSync(productSource, product)

// 4. Sandbox: private network namespace (only loopback), private PID namespace, virtual display.
// The sandbox root is built from the system folders (read-only) plus the work and evidence folders. Inside the user
// namespace bubblewrap needs for an unprivileged network namespace, host root-owned folders show as "nobody"; a
// constructed root keeps every ancestor of the app and its data owned by the user (as on a real machine), so the Kit's
// private-folder checks see what they would see outside the sandbox.
let sandbox
if (NATIVE) {
  // No sandbox: the runner's own desktop session and network (the network log and the proxy record are the evidence).
  sandbox = run(process.execPath, [join(driver, 'inner.mjs'), '--app', app, '--executable', resolve(values.executable), '--home', home,
    '--evidence', evidence, '--product', product], { env: process.env, stdio: ['ignore', 'pipe', 'pipe'], timeout: 1_200_000 })
} else {
  const system = []
  for (const top of ['/bin', '/lib', '/lib32', '/lib64', '/libx32', '/sbin']) {
    if (!existsSync(top)) continue
    if (lstatSync(top).isSymbolicLink()) system.push('--symlink', readlinkSync(top), top)
    else system.push('--ro-bind', top, top)
  }
  for (const top of ['/usr', '/etc', '/var', '/opt', '/sys']) if (existsSync(top)) system.push('--ro-bind', top, top)
  const nodeHome = dirname(dirname(process.execPath))
  const driverModules = resolve(values['driver-modules'] ?? here)
  sandbox = run('bwrap', [
    ...system, '--dev', '/dev', '--proc', '/proc', '--tmpfs', '/tmp',
    '--ro-bind', nodeHome, nodeHome, '--ro-bind', driverModules, driverModules,
    '--bind', work, work, '--bind', evidence, evidence,
    '--unshare-net', '--unshare-pid', '--unshare-ipc', '--die-with-parent', '--',
    'xvfb-run', '-a', '-s', '-screen 0 1600x1000x24 -nolisten tcp',
    process.execPath, join(driver, 'inner.mjs'), '--app', app, '--home', home, '--evidence', evidence, '--product', product,
    ...(values['no-sandbox'] ? ['--no-sandbox'] : []),
  ], { env: { PATH: process.env.PATH, HOME: home, TMPDIR: join(home, 'tmp'), USER: process.env.USER ?? 'smoke' }, stdio: ['ignore', 'pipe', 'pipe'], timeout: 1_200_000 })
}
const redact = text => text.replace(/((?:token|secret|key)=)[^\s&"']+/gi, '$1<redacted>')
writeFileSync(join(evidence, 'driver.log'), redact(`${sandbox.stdout}\n--- stderr ---\n${sandbox.stderr}`))
console.log(sandbox.stdout)
const inner = existsSync(join(evidence, 'smoke-inner.json')) ? JSON.parse(readFileSync(join(evidence, 'smoke-inner.json'), 'utf8')) : { checks: [] }
check('driver finished with every in-app check passing', sandbox.status === 0 && inner.checks.length > 0, { status: sandbox.status, signal: sandbox.signal })

// 5. Foreign files byte-identical; no PYTHONPATH import; no registrations.
const after = snapshot()
writeFileSync(join(evidence, 'foreign-after.json'), `${JSON.stringify(after, null, 1)}\n`)
check('DeepSeek Harness, agents, Claude Code and Codex files are byte-identical (content, mode, mtime, no new files)',
  JSON.stringify(before) === JSON.stringify(after),
  after.filter(row => !before.some(other => JSON.stringify(other) === JSON.stringify(row))).map(row => row[0]))
check('the hostile PYTHONPATH was never imported', !existsSync(join(home, 'HOSTILE-PYTHONPATH-WAS-IMPORTED')))
const registrations = []
const scan = (path) => {
  if (!existsSync(path)) return
  for (const entry of readdirSync(path, { withFileTypes: true })) {
    const full = join(path, entry.name)
    if (entry.isDirectory()) { if (!['node_modules', 'os-optics'].includes(entry.name) || path === home) scan(full); continue }
    if (entry.name.endsWith('.desktop') || entry.name === 'mimeapps.list' || entry.name.endsWith('.xml') && full.includes('/mime/')) registrations.push(relative(home, full))
    else if (entry.isFile() && lstatSync(full).size < 1 << 20 && /x-scheme-handler\/dsh/.test(readFileSync(full, 'latin1'))) registrations.push(relative(home, full))
  }
}
if (WINDOWS) {
  // The per-user URL protocol key a dsh:// handler would be (HKCU\Software\Classes\dsh); reg exits 1 when it is absent.
  const query = run('reg', ['query', 'HKCU\\Software\\Classes\\dsh'])
  if (query.status === 0) registrations.push('HKCU\\Software\\Classes\\dsh')
  check('no dsh:// handler was registered (HKCU\\Software\\Classes\\dsh)', registrations.length === 0, registrations)
} else if (!MAC) {
  for (const root of ['.local/share/applications', '.local/share/mime', '.config', '.local/share/icons']) scan(join(home, root))
  check('no desktop entry, MIME or dsh:// handler was registered', registrations.length === 0, registrations)
}
const homeAfter = readdirSync(home).sort()
const created = homeAfter.filter(entry => !homeBefore.includes(entry))

// 6. Chromium's network log: every URL, host and socket address must be loopback. A UDP "connect" that sends no
//    datagram is not a connection (Chromium's IPv6 reachability probe does one); it is listed but allowed. The one
//    outside name allowed is the smoke's own proxy control (a reserved .invalid name the driver requested itself,
//    through the recording proxy on loopback), listed separately.
const controlHost = inner.observations?.proxy?.controlHost
const LOOPBACK = /^(127\.\d+\.\d+\.\d+|localhost|\[?::1\]?)(:\d+)?$/
let netlog = { hosts: [], addresses: [], probes: [] }
try {
  const log = JSON.parse(readFileSync(join(evidence, 'netlog.json'), 'utf8'))
  const events = Object.fromEntries(Object.entries(log.constants.logEventTypes).map(([name, id]) => [id, name]))
  const sources = Object.fromEntries(Object.entries(log.constants.logSourceType).map(([name, id]) => [id, name]))
  const hosts = new Set()
  const sent = new Set()
  const connects = []
  for (const event of log.events) {
    const params = event.params ?? {}
    const type = events[event.type]
    for (const key of ['url', 'original_url', 'initiator', 'origin']) {
      if (typeof params[key] !== 'string') continue
      try { const parsed = new URL(params[key]); if (['http:', 'https:', 'ws:', 'wss:'].includes(parsed.protocol)) hosts.add(parsed.hostname) } catch { /* not a URL */ }
    }
    if (typeof params.host === 'string') {
      // Some events give the host as an origin ("http://127.0.0.1:1234"), others as "host:port".
      try { const parsed = new URL(params.host); hosts.add(parsed.protocol.length > 2 && parsed.hostname !== '' ? parsed.hostname : params.host) } catch { hosts.add(params.host.replace(/:\d+$/, '')) }
    }
    if (type === 'UDP_BYTES_SENT' || type === 'SOCKET_BYTES_SENT') sent.add(event.source.id)
    if (typeof params.address === 'string') connects.push({ source: event.source.id, kind: sources[event.source.type], type, address: params.address })
  }
  // A UDP socket (both its UDP_SOCKET and UDP_CLIENT_SOCKET sources) that connected but sent no datagram.
  const probe = entry => /^UDP_/.test(entry.kind ?? '') && !sent.has(entry.source)
  const outside = connects.filter(entry => !LOOPBACK.test(entry.address.replace(/:\d+$/, '').replace(/^\[|\]$/g, '')) && !LOOPBACK.test(entry.address))
  netlog = {
    hosts: [...hosts].filter(host => host !== controlHost).sort(),
    control: [...hosts].filter(host => host === controlHost),
    addresses: [...new Set(connects.map(entry => entry.address))].sort(),
    probes: outside.filter(entry => probe(entry)),
  }
  const violations = outside.filter(entry => !probe(entry))
  check('Chromium network log: only loopback hosts', netlog.hosts.every(host => LOOPBACK.test(host)), netlog.hosts)
  check('Chromium network log: no connection to a non-loopback address (UDP probes without data listed separately)', violations.length === 0,
    { violations, probes: netlog.probes })
} catch (error) {
  check('Chromium network log was written and parsed', false, String(error))
}

const result = {
  schema: 'os-optics-harness.desktop-smoke',
  ...(NATIVE ? { executable: resolve(values.executable) } : { appimage: resolve(values.appimage) }),
  platform: process.platform,
  product: productJson.productName,
  sandbox: NATIVE ? { none: 'the runner\'s own desktop session, network and user profile', chromiumSandbox: 'default' }
    : { bwrap: ['--unshare-net', '--unshare-pid', '--unshare-ipc', 'constructed root'], display: 'xvfb-run', chromiumSandbox: values['no-sandbox'] ? 'disabled (--no-sandbox)' : 'user-namespace (setuid helper removed after extraction)' },
  checks: [...inner.checks.map(entry => ({ ...entry, where: 'in-app' })), ...checks.map(entry => ({ ...entry, where: 'host' }))],
  // What this platform cannot check (Windows and macOS: another process's environment); never counted as passed.
  not_checked: inner.observations?.notChecked ?? [],
  home_entries_created: created,
  netlog,
  observations: inner.observations,
}
writeFileSync(join(evidence, 'smoke-result.json'), `${JSON.stringify(result, null, 2)}\n`)
const failed = result.checks.filter(entry => !entry.ok)
console.log(`desktop smoke: ${result.checks.length - failed.length}/${result.checks.length} checks passed${result.not_checked.length > 0 ? `, ${result.not_checked.length} not checked on this platform` : ''}`)
process.exitCode = failed.length === 0 ? 0 : 1
