/**
 * Smoke driver of a built OS Optics desktop app (run-smoke.mjs starts it). On Linux it runs INSIDE the loopback-only
 * network namespace and the virtual display; on Windows in the runner's own desktop session. It launches the app,
 * drives it over the Chromium DevTools protocol (renderer) and the Node inspector (main process), and writes
 * `<evidence>/smoke-inner.json` with every observation and check.
 *
 *   node inner.mjs --app <app folder> [--executable <app executable>] --home <HOME> --evidence <dir>
 *     --product <product.json> [--no-sandbox]
 *
 * The app runs behind a recording proxy (Chromium's --proxy-server, no bypass list of the smoke's): every request it
 * gets is logged as method and host:port and refused with 502. Chromium's implicit loopback bypass is what is under
 * test: no request for 127.0.0.0/8, localhost or ::1 may reach it (the Viewer document, its probes and sockets), while
 * the smoke's own request for an outside name does (so the app does use it), and a second recorder sees the Viewer URL
 * when a session is told to proxy loopback (so an empty loopback record means the traffic went direct).
 */
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, readlinkSync, writeFileSync } from 'node:fs'
import { createServer, isIP } from 'node:net'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { macProcesses, macSockets } from './macos.mjs'
import { chromium } from 'playwright-core'

const { values } = parseArgs({ options: {
  app: { type: 'string' }, executable: { type: 'string' }, home: { type: 'string' }, evidence: { type: 'string' },
  product: { type: 'string' }, 'no-sandbox': { type: 'boolean', default: false },
} })
const WINDOWS = process.platform === 'win32'
const MAC = process.platform === 'darwin'
const NATIVE = WINDOWS || MAC
const product = JSON.parse(readFileSync(values.product, 'utf8'))
const home = values.home
const evidence = values.evidence
// Ports inside the private network namespace: nothing else listens there, so fixed numbers cannot collide. (A hosted
// Windows runner listens on neither.)
const CDP_PORT = 9222
const INSPECT_PORT = 9229
const checks = []
const observations = {}
const check = (name, ok, detail) => {
  checks.push({ name, ok: Boolean(ok), detail })
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail === undefined ? '' : ` :: ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`}`)
}
/** A check this platform cannot make (recorded, never counted as passed). */
const notChecked = (name, why) => {
  (observations.notChecked ??= []).push({ name, why })
  console.log(`SKIP ${name} :: ${why}`)
}
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
async function until(what, probe, timeoutMs = 120_000, intervalMs = 500) {
  const deadline = Date.now() + timeoutMs
  let last
  while (Date.now() < deadline) {
    try { last = await probe(); if (last) return last } catch (error) { last = error }
    await sleep(intervalMs)
  }
  throw new Error(`timed out waiting for ${what}: ${last instanceof Error ? last.message : JSON.stringify(last)}`)
}

// ------------------------------------------------------------------------------------------- the recording proxies

/** The smoke's own outside name (the proxy control): reserved, so it can never resolve or be anyone's host. */
const CONTROL_HOST = 'oso-proxy-control.invalid'

/** 127.0.0.0/8, ::1 (also IPv4-mapped), localhost and *.localhost; 0.0.0.0 and :: (this computer) too. */
function isLoopbackHost(value) {
  const host = String(value ?? '').replace(/^\[|\]$/g, '').toLowerCase().replace(/\.$/, '')
  if (host === 'localhost' || host.endsWith('.localhost')) return true
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(host)
  const address = mapped?.[1] ?? host
  if (isIP(address) === 4) return address.startsWith('127.') || address === '0.0.0.0'
  if (isIP(address) === 6) return /^(0*:)*:?0*1?$/.test(address) // ::1 or ::
  return false
}

/** The destination of one proxy request line: CONNECT host:port, or an absolute URL; origin form has none. */
function requestDestination(line) {
  const [method = '', target = ''] = line.split(' ')
  if (method.toUpperCase() === 'CONNECT') {
    const match = /^(\[[^\]]*\]|[^:]*)(?::(\d+))?$/.exec(target)
    return { method, host: match?.[1].replace(/^\[|\]$/g, '').toLowerCase() || undefined, port: match?.[2] }
  }
  try {
    const url = new URL(target)
    return { method, host: url.hostname.replace(/^\[|\]$/g, '').toLowerCase() || undefined, port: url.port || undefined }
  } catch {
    return { method, host: undefined, port: undefined }
  }
}

/**
 * A recording proxy on 127.0.0.1: each request (its first line) is recorded as method and host:port only, never a
 * path or query (the Viewer URL carries no secret, a sign-in link would), and refused with 502.
 */
async function recordingProxy() {
  const requests = []
  const server = createServer((socket) => {
    let buffer = Buffer.alloc(0)
    socket.on('error', () => undefined)
    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk])
      if (buffer.indexOf('\r\n\r\n') < 0 && buffer.length < 65_536) return
      socket.removeAllListeners('data')
      const end = buffer.indexOf('\r\n')
      const destination = requestDestination(buffer.subarray(0, end < 0 ? 512 : end).toString('latin1'))
      requests.push(destination.host === undefined ? `${destination.method} <no destination>`
        : `${destination.method} ${destination.host.includes(':') ? `[${destination.host}]` : destination.host}${destination.port ? `:${destination.port}` : ''}`)
      socket.end('HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\nConnection: close\r\n\r\n')
    })
  })
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
  return { url: `http://127.0.0.1:${server.address().port}`, requests, close: () => server.close() }
}

/** A proxy record by destination: loopback, the smoke's control, outside, and requests with no destination. */
function classifyProxyRecord(requests) {
  const out = { loopback: [], control: [], outside: [], noDestination: [] }
  for (const entry of requests) {
    if (entry.endsWith('<no destination>')) { out.noDestination.push(entry); continue }
    const target = entry.slice(entry.indexOf(' ') + 1)
    const host = target.startsWith('[') ? target.slice(1, target.indexOf(']')) : target.split(':')[0]
    if (isLoopbackHost(host)) out.loopback.push(entry)
    else if (host === CONTROL_HOST) out.control.push(entry)
    else out.outside.push(entry)
  }
  return out
}

// The app's proxy (its --proxy-server) and the control's (a session told to proxy loopback too).
const proxies = { app: await recordingProxy(), control: await recordingProxy() }
observations.proxy = { controlHost: CONTROL_HOST, app: proxies.app.url, control: proxies.control.url }

/** Parent environment of a user who also has DeepSeek Harness, Claude Code and Codex: the app must not use any of it. */
const hostile = {
  DSH_HOME: join(home, '.dsh'),
  DSH_AGENTS_HOME: join(home, '.agents'),
  CLAUDE_CONFIG_DIR: join(home, '.claude'),
  CODEX_HOME: join(home, '.codex'),
  PYTHONPATH: join(home, 'hostile-pythonpath'),
  PYTHONHOME: join(home, 'hostile-pythonhome'),
  // Left by a portable OS Optics run (launch.sh exports OSO_ROOT) or a user profile: must not steer the installed app.
  OSO_ROOT: join(home, 'portable', 'OSO-0.9.0-linux-x64'),
  OSO_DATA_DIR: join(home, 'portable', 'OSO-0.9.0-linux-x64', 'data'),
  OSO_LAN_ONLY: '1',
  // A stale language from a portable run: the app sets OSO_LANG itself, from its own language (patch 5), never this.
  OSO_LANG: 'de',
}
// Windows and macOS: the runner user's own environment (the app's folders are the user's known folders, which no variable
// moves), plus the hostile parent variables.
const environment = NATIVE ? { ...process.env, ...hostile } : {
  PATH: '/usr/local/bin:/usr/bin:/bin',
  HOME: home,
  USER: process.env.USER ?? 'smoke',
  SHELL: '/bin/bash',
  DISPLAY: process.env.DISPLAY,
  XAUTHORITY: process.env.XAUTHORITY,
  XDG_CONFIG_HOME: join(home, '.config'),
  XDG_DATA_HOME: join(home, '.local', 'share'),
  XDG_CACHE_HOME: join(home, '.cache'),
  TMPDIR: join(home, 'tmp'),
  LANG: 'en_US.UTF-8',
  ...hostile,
}
/** Where the app keeps its settings (userData) and its data (DSH_HOME and the agents' folders) on this platform. */
const support = join(home, 'Library', 'Application Support')
const configRoot = MAC ? support : WINDOWS ? process.env.APPDATA : environment.XDG_CONFIG_HOME
const dataRoot = MAC ? join(support, product.userDataName) + '/' : WINDOWS ? process.env.LOCALAPPDATA : environment.XDG_DATA_HOME
const appArgs = [
  `--remote-debugging-port=${CDP_PORT}`, `--inspect=${INSPECT_PORT}`,
  `--log-net-log=${join(evidence, 'netlog.json')}`, '--net-log-capture-mode=Default',
  // The virtual display has no GPU: software WebGL lets the Viewer draw its 3D view in the screenshots.
  ...(MAC ? [] : ['--enable-unsafe-swiftshader']),
  // A user's proxy setting as the browser gets it, with no bypass list (never <-loopback>, which proxies loopback too).
  `--proxy-server=${proxies.app.url}`,
  ...(values['no-sandbox'] ? ['--no-sandbox'] : []),
]
const executable = values.executable ?? join(values.app, product.executableName)
const child = spawn(executable, appArgs, { env: environment, stdio: ['ignore', 'pipe', 'pipe'] })
const appLog = []
const redact = text => text.replace(/((?:token|secret|key)=)[^\s&"']+/gi, '$1<redacted>')
child.stdout.on('data', chunk => appLog.push(String(chunk)))
child.stderr.on('data', chunk => appLog.push(String(chunk)))
let exited
const exitPromise = new Promise(resolve => child.on('exit', (code, signal) => { exited = { code, signal }; resolve(exited) }))

/**
 * Screenshot of what the window shows. Playwright's page.screenshot() uses the viewport it saw when it attached, which
 * is stale for a window that resizes after load (the welcome window); the DevTools capture uses the current view.
 */
async function capture(page, name) {
  const session = await page.context().newCDPSession(page)
  try {
    const { data } = await session.send('Page.captureScreenshot', { format: 'png' })
    writeFileSync(join(evidence, name), Buffer.from(data, 'base64'))
  } finally {
    await session.detach().catch(() => undefined)
  }
}

/** Node inspector client for the Electron main process. */
async function mainInspector() {
  const list = await until('main-process inspector', async () => (await fetch(`http://127.0.0.1:${INSPECT_PORT}/json/list`)).json(), 60_000)
  const socket = new WebSocket(list[0].webSocketDebuggerUrl)
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject })
  let id = 0
  const pending = new Map()
  socket.onmessage = (event) => {
    const message = JSON.parse(String(event.data))
    if (message.id !== undefined && pending.has(message.id)) { pending.get(message.id)(message); pending.delete(message.id) }
  }
  const send = (method, params) => new Promise((resolve) => { const n = ++id; pending.set(n, resolve); socket.send(JSON.stringify({ id: n, method, params })) })
  await send('Runtime.enable', {})
  return {
    async evaluate(expression) {
      const reply = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, includeCommandLineAPI: true })
      if (reply.result?.exceptionDetails !== undefined) throw new Error(JSON.stringify(reply.result.exceptionDetails).slice(0, 2000))
      return reply.result?.result?.value
    },
    close() { socket.close() },
  }
}

/** Windows: the JSON a PowerShell command writes, as an array. */
function powershellJson(command) {
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    `[Console]::OutputEncoding = [Text.Encoding]::UTF8; ${command} | ConvertTo-Json -Depth 3 -Compress`],
  { encoding: 'utf8', maxBuffer: 1 << 28, timeout: 120_000, windowsHide: true })
  if (result.error !== undefined || result.status !== 0) throw new Error(`PowerShell failed: ${result.error ?? result.stderr}`)
  const text = result.stdout.trim()
  if (text === '') return []
  const value = JSON.parse(text)
  return Array.isArray(value) ? value : [value]
}

/** A Windows command line split as CommandLineToArgvW splits it (quotes, and backslashes before a quote). */
function splitCommandLine(line) {
  const args = []
  let current = ''
  let quoted = false
  let started = false
  for (let index = 0; index < line.length; index++) {
    const char = line[index]
    if (char === '\\') {
      let count = 0
      while (line[index] === '\\') { count++; index++ }
      if (line[index] === '"') {
        current += '\\'.repeat(count >> 1)
        if (count % 2 === 1) current += '"'
        else quoted = !quoted
      } else {
        current += '\\'.repeat(count)
        index--
      }
      started = true
    } else if (char === '"') {
      quoted = !quoted
      started = true
    } else if (!quoted && (char === ' ' || char === '\t')) {
      if (started) args.push(current)
      current = ''
      started = false
    } else {
      current += char
      started = true
    }
  }
  if (started) args.push(current)
  return args
}

/** The pids below `root` (and `root` itself), from process rows that carry their parent (`ppid`). */
function treeOf(rows, root) {
  const tree = new Set([root])
  for (let grown = true; grown;) {
    grown = false
    for (const row of rows) if (!tree.has(row.pid) && tree.has(row.ppid)) { tree.add(row.pid); grown = true }
  }
  return tree
}

/**
 * Running processes: pid, parent, argument list, executable and (Linux, /proc) initial environment. On macOS and Windows
 * this smoke omits process environments: `environ` is then undefined.
 */
function processes() {
  if (MAC) {
    const ps = spawnSync('/bin/ps', ['-axww', '-o', 'pid=,ppid=,command='], { encoding: 'utf8', maxBuffer: 1 << 24 })
    if (ps.status !== 0) throw new Error('failed to list macOS processes')
    return macProcesses(ps.stdout)
  }
  if (WINDOWS) {
    return powershellJson('Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,CommandLine,ExecutablePath')
      .map(row => ({ pid: row.ProcessId, ppid: row.ParentProcessId, cmdline: splitCommandLine(row.CommandLine ?? ''), environ: undefined, exe: row.ExecutablePath ?? '' }))
  }
  const rows = []
  for (const pid of readdirSync('/proc').filter(name => /^\d+$/.test(name))) {
    try {
      const cmdline = readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').filter(Boolean)
      let environ = {}
      try {
        environ = Object.fromEntries(readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0').filter(Boolean)
          .map(entry => [entry.slice(0, entry.indexOf('=')), entry.slice(entry.indexOf('=') + 1)]))
      } catch { /* exited */ }
      const ppid = (() => { try { return Number(readFileSync(`/proc/${pid}/stat`, 'utf8').replace(/^.*\) /s, '').split(' ')[1]) } catch { return 0 } })()
      rows.push({ pid: Number(pid), ppid, cmdline, environ, exe: (() => { try { return readlinkSync(`/proc/${pid}/exe`) } catch { return '' } })() })
    } catch { /* exited */ }
  }
  return rows
}

/**
 * The workbench plugin the Host loads: the payload's tarball, installed into the desktop profile (series patch 5), found
 * as `<profile>/node_modules/@os-optics/dsh-plugin-os-optics` below DSH_HOME. Recorded, not checked.
 */
function installedWorkbenchPlugin(root) {
  const found = []
  const walk = (directory, depth) => {
    if (depth > 4 || root === undefined) return
    let entries
    try { entries = readdirSync(directory, { withFileTypes: true }) } catch { return }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      const path = join(directory, entry.name)
      if (entry.name === 'node_modules') {
        try {
          const manifest = JSON.parse(readFileSync(join(path, '@os-optics', 'dsh-plugin-os-optics', 'package.json'), 'utf8'))
          found.push({ path, version: manifest.version, engines: manifest.engines })
        } catch { /* not here */ }
      } else walk(path, depth + 1)
    }
  }
  walk(root, 0)
  return found
}

/**
 * Linux: every socket in this network namespace with its remote address (IPv4 and IPv6, TCP and UDP), as /proc/net
 * gives it (hex). Windows and macOS (no private namespace): the TCP connections and UDP endpoints the given processes own,
 * with their addresses as text (`plain`).
 */
function sockets(pids) {
  if (MAC) {
    const lsof = spawnSync('/usr/sbin/lsof', ['-nP', '-a', '-p', [...pids].join(','), '-iTCP', '-iUDP', '-F', 'pfPn'], { encoding: 'utf8' })
    if (lsof.status !== 0) throw new Error('failed to list macOS app sockets')
    return macSockets(lsof.stdout)
  }
  if (WINDOWS) {
    const owned = powershellJson("$rows = @(Get-NetTCPConnection -ErrorAction SilentlyContinue | Select-Object @{n='file';e={'tcp'}},LocalAddress,LocalPort,RemoteAddress,RemotePort,@{n='state';e={[string]$_.State}},OwningProcess) + @(Get-NetUDPEndpoint -ErrorAction SilentlyContinue | Select-Object @{n='file';e={'udp'}},LocalAddress,LocalPort,@{n='RemoteAddress';e={''}},@{n='RemotePort';e={0}},@{n='state';e={''}},OwningProcess); $rows")
      .filter(row => pids.has(row.OwningProcess))
    return owned.map(row => ({ file: row.file, local: row.LocalAddress, localPort: row.LocalPort, remote: row.RemoteAddress, remotePort: row.RemotePort, state: row.state, pid: row.OwningProcess, plain: true }))
  }
  const rows = []
  for (const file of ['tcp', 'tcp6', 'udp', 'udp6']) {
    const lines = readFileSync(`/proc/net/${file}`, 'utf8').trim().split('\n').slice(1)
    for (const line of lines) {
      const [, local, remote, state] = line.trim().split(/\s+/)
      rows.push({ file, local, remote, state })
    }
  }
  return rows
}
function loopbackOrUnset(hexAddress, plain = false) {
  if (plain) return hexAddress === '' || isLoopbackHost(hexAddress)
  const [address] = hexAddress.split(':')
  if (/^0+$/.test(address)) return true
  if (address.length === 8) return address.endsWith('7F') // little-endian 127.x.x.x
  // IPv6 ::1 or IPv4-mapped 127.x
  return address === '00000000000000000000000001000000' || /^0000000000000000FFFF0000..0000[0-9A-F]{2}7F$/i.test(address)
    || /^0000000000000000FFFF0000[0-9A-F]{6}7F$/i.test(address)
}

let browser
let inspector
try {
  browser = await until('renderer DevTools endpoint', async () => chromium.connectOverCDP(`http://127.0.0.1:${CDP_PORT}`), 180_000, 1000)
  const context = browser.contexts()[0]
  const pages = () => context.pages()
  inspector = await mainInspector()

  // First run: the OS Optics welcome (no DeepSeek sign-in), then the workspace.
  const isMain = page => page.url().startsWith(`${product.rendererOrigin}/`)
  const welcome = await until('welcome window or visible main window', async () => {
    const shown = pages().find(page => /welcome/.test(page.url()))
    if (shown !== undefined) return shown
    for (const page of pages().filter(isMain)) {
      if (await page.evaluate(() => document.visibilityState === 'visible' && document.querySelector('[data-os-optics-workbench]') !== null)) return page
    }
    return undefined
  }, 240_000)
  observations.firstWindow = welcome.url()
  if (/welcome/.test(welcome.url())) {
    await welcome.waitForSelector('#get-started', { timeout: 60_000 })
    const text = await welcome.evaluate(() => ({
      title: document.title,
      heading: document.querySelector('#welcome-heading')?.textContent,
      description: document.querySelector('#welcome-description')?.textContent,
      runtimeFooter: document.querySelector('#oso-attribution') !== null,
      body: document.body.innerText,
      signIn: document.querySelector('#sign-in') !== null,
      apiKeyButton: document.querySelector('#api-key') !== null,
      brandAlt: document.querySelector('img.brand')?.getAttribute('alt'),
    }))
    observations.welcome = text
    // The welcome names no runtime (nor does any product surface; the upstream licence and notices ship in resources/licenses).
    check('welcome names OS Optics, no DeepSeek sign-in and no runtime footer',
      text.title === product.productName && text.heading?.includes(product.productName) && !text.runtimeFooter
        && !/DeepSeek|Harness|深度求索/u.test(text.body) && !text.signIn && !text.apiKeyButton && text.brandAlt === product.productName, text)
    // The welcome window has a fixed size: every visible part of it must lie inside the window, nothing scrolls sideways.
    const fit = await welcome.evaluate(() => {
      const width = document.documentElement.clientWidth
      const height = document.documentElement.clientHeight
      const parts = ['img.brand', '#welcome-heading', '#welcome-description', '#get-started']
        .map(selector => [selector, document.querySelector(selector)?.getBoundingClientRect()])
        .filter(([, box]) => box !== undefined && box.width > 0)
        .map(([selector, box]) => ({ selector, left: Math.floor(box.left), right: Math.ceil(box.right), top: Math.floor(box.top), bottom: Math.ceil(box.bottom) }))
      return { width, height, scrollWidth: document.documentElement.scrollWidth, outside: parts.filter(box => box.left < 0 || box.right > width || box.top < 0 || box.bottom > height), parts: parts.length }
    })
    observations.welcomeFit = fit
    check('welcome content fits its fixed-size window', fit.parts > 0 && fit.outside.length === 0, fit)
    await capture(welcome, 'welcome-light.png')
    await welcome.click('#get-started')
  }

  const main = await until('main window', async () => pages().find(isMain), 240_000)
  observations.mainUrl = main.url()
  check('main window is served from the renderer origin', isMain(main), main.url())
  const consoleLines = []
  main.on('console', message => consoleLines.push(`${message.type()}: ${message.text()}`.slice(0, 2000)))
  observations.console = consoleLines
  const workbench = main.locator('[data-os-optics-workbench]')
  await workbench.waitFor({ state: 'visible', timeout: 180_000 })
  check('workbench plugin mounted', true)
  // The first window opens a Session in the launcher's workspace (registered before the renderer boots).
  const sessionBound = async () => ((await workbench.getAttribute('data-session-id')) ?? '') !== ''
  let bound = await until('workbench bound to a Session', sessionBound, 60_000).catch(() => false)
  observations.sessionOnFirstLoad = Boolean(bound)
  if (!bound) {
    await capture(main, 'no-session-first-load.png').catch(() => undefined)
    await main.reload()
    await workbench.waitFor({ state: 'visible', timeout: 180_000 })
    bound = await until('workbench bound to a Session after reload', sessionBound, 60_000).catch(() => false)
    observations.sessionAfterReload = Boolean(bound)
  }
  if (!bound) {
    // What a user does next: pick the launcher workspace in the sidebar (its folder name).
    const folder = (await inspector.evaluate('process.env.DSH_HOME')).replace(/[\\/]dsh$/, '/workspace').split(/[\\/]/).at(-1)
    await main.getByText(folder, { exact: true }).first().click().catch(error => { observations.clickError = String(error) })
    bound = await until('workbench bound to a Session after choosing the workspace', sessionBound, 60_000).catch(() => false)
    observations.sessionAfterChoosingWorkspace = Boolean(bound)
    await capture(main, 'after-choosing-workspace.png').catch(() => undefined)
  }
  check('the first window opens a Session in the launcher workspace', observations.sessionOnFirstLoad === true,
    { firstLoad: observations.sessionOnFirstLoad, afterReload: observations.sessionAfterReload })
  const state = main.locator('[data-os-optics-viewer-state]')
  try {
    await until('Viewer authenticated', async () => (await state.getAttribute('data-os-optics-viewer-authenticated')) === 'true', 180_000)
  } catch (error) {
    observations.viewerOnFailure = await main.evaluate(() => globalThis.__OS_OPTICS_WORKBENCH__?.viewer()).catch(String)
    await capture(main, 'viewer-failure.png').catch(() => undefined)
    throw error
  }
  const viewer = await main.evaluate(() => globalThis.__OS_OPTICS_WORKBENCH__?.viewer())
  observations.viewer = viewer
  check('Kit Viewer connected and passed the HMAC challenge', viewer?.state === 'connected' && viewer?.authenticated === true
    && typeof viewer?.verifiedInstanceId === 'string', { state: viewer?.state, authenticated: viewer?.authenticated, origin: viewer?.endpoint?.origin })
  const viewerFrame = await until('Viewer document', async () => main.frames().find(frame => frame.url().startsWith(viewer.endpoint.origin)), 60_000)
  const ancestors = await viewerFrame.evaluate(() => [...location.ancestorOrigins])
  observations.viewerAncestors = ancestors
  check('Viewer is framed under the renderer origin', ancestors.at(-1) === product.rendererOrigin, ancestors)
  // Exactly: the workbench's boundary document and the window, both the renderer origin (never opaque, never another).
  check('Viewer frame chain is exactly the boundary and the window, both at the renderer origin',
    ancestors.length === 2 && ancestors.every(origin => origin === product.rendererOrigin), ancestors)
  const viewerOrigin = await viewerFrame.evaluate(() => location.origin)
  check('Viewer document has exactly the descriptor\'s origin (http://127.0.0.1:<port>)',
    viewerOrigin === viewer.endpoint.origin && /^http:\/\/127\.0\.0\.1:\d+$/.test(viewerOrigin), { document: viewerOrigin, descriptor: viewer.endpoint.origin })
  check('Viewer runs on loopback', ['127.0.0.1', 'localhost', '[::1]'].includes(new URL(viewer.endpoint.origin).hostname), viewer.endpoint.origin)
  // The message source: the workbench takes Viewer messages only from the Viewer's own window. A selection posted by
  // the workbench window into the boundary, and into itself, is refused (wrong-source) and changes nothing.
  const sourceBefore = await main.evaluate(() => globalThis.__OS_OPTICS_WORKBENCH__?.viewer())
  await main.evaluate((instance) => {
    const forged = { type: 'os-optics.selection', v: 1, instance_id: instance, page: 'live', case: 'forged-by-smoke' }
    document.querySelector('iframe[data-os-optics-pool-frame]')?.contentWindow?.postMessage(forged, '*')
    window.postMessage(forged, '*')
  }, viewer.verifiedInstanceId)
  const wrongSource = view => view?.rejected?.['wrong-source'] ?? 0
  const sourceAfter = await until('forged Viewer messages refused', async () => {
    const now = await main.evaluate(() => globalThis.__OS_OPTICS_WORKBENCH__?.viewer())
    return wrongSource(now) >= wrongSource(sourceBefore) + 2 ? now : false
  }, 20_000).catch(() => main.evaluate(() => globalThis.__OS_OPTICS_WORKBENCH__?.viewer()))
  observations.messageSource = { before: { rejected: sourceBefore?.rejected, accepted: sourceBefore?.accepted }, after: { rejected: sourceAfter?.rejected, accepted: sourceAfter?.accepted } }
  check('Viewer messages are taken from its own window and no other (forged ones refused as wrong-source, never taken)',
    (sourceBefore?.accepted ?? 0) > 0 && wrongSource(sourceAfter) >= wrongSource(sourceBefore) + 2
      && sourceAfter?.selectionDetail?.case !== 'forged-by-smoke',
    observations.messageSource)

  // Window title and identity seen by the main process.
  const title = await main.title()
  observations.title = title
  check('window title is the product name', title === product.productName || title.endsWith(` — ${product.productName}`), title)
  const identity = await inspector.evaluate(`(async () => {
    const { app, Menu, BrowserWindow, nativeTheme } = require('electron')
    const labels = []
    const walk = (menu) => { for (const item of menu?.items ?? []) { labels.push(item.label); walk(item.submenu) } }
    walk(Menu.getApplicationMenu())
    return {
      name: app.getName(), userData: app.getPath('userData'), dshHome: process.env.DSH_HOME, agentsHome: process.env.DSH_AGENTS_HOME,
      dshProtocolClient: app.isDefaultProtocolClient('dsh'), menuLabels: labels, version: app.getVersion(),
      payloadVersion: JSON.parse(require('node:fs').readFileSync(require('node:path').join(process.resourcesPath, ${JSON.stringify(product.payloadResource)}, 'build-info.json'), 'utf8')).version,
      windowTitles: BrowserWindow.getAllWindows().map(window => window.getTitle()), dark: nativeTheme.shouldUseDarkColors,
    }
  })()`)
  observations.main = identity
  check('main process app name is the product name', identity.name === product.productName, identity.name)
  check('userData is the OS Optics folder', identity.userData === join(configRoot, product.userDataName), identity.userData)
  // Get started marks the welcome as seen, so the next start opens the workspace directly (series patch 19).
  if (observations.welcome !== undefined) {
    check('Get started marked the welcome as seen for later starts', existsSync(join(identity.userData, 'desktop', 'oso-welcome-seen')), identity.userData)
  }
  check('DSH_HOME is OS Optics\' own, not the parent\'s', identity.dshHome !== hostile.DSH_HOME && identity.dshHome?.startsWith(dataRoot), identity.dshHome)
  check('DSH_AGENTS_HOME is OS Optics\' own', identity.agentsHome !== hostile.DSH_AGENTS_HOME && identity.agentsHome?.startsWith(dataRoot), identity.agentsHome)
  check('dsh:// is not handled by the app', identity.dshProtocolClient === false)
  check('no dsh command item and no update check in the menu', !identity.menuLabels.some(label => /dsh command|check for updates/i.test(label)), identity.menuLabels)
  check('every window title names the product', identity.windowTitles.every(value => value === product.productName || value.endsWith(` — ${product.productName}`)), identity.windowTitles)
  // The app is the product's version (its payload's), not the bundled runtime's.
  check('the app reports the OS Optics product version', identity.version === identity.payloadVersion, { app: identity.version, payload: identity.payloadVersion })
  const bridge = await main.evaluate(() => ({ updates: typeof window.dshDesktop?.updates, channels: typeof window.dshDesktop?.updates?.channels }))
  observations.updateBridge = bridge
  check('no update feed, so no update-channel bridge (no channel row, toast or nightly unlock)', bridge.updates === 'object' && bridge.channels === 'undefined', bridge)

  // The Host runs with the supervisor's environment, not the parent's or the login shell's.
  const snapshot = processes()
  const descendants = MAC ? treeOf(snapshot, child.pid) : undefined
  const all = MAC ? snapshot.filter(row => descendants.has(row.pid)) : snapshot
  const host = all.find(row => row.cmdline.some(part => part.includes('dsh-desktop-host')) && (NATIVE || row.environ.DSH_HOME !== undefined))
  const supervisor = all.find(row => row.cmdline.some(part => part.endsWith('oso_launcher.py')) && row.cmdline.includes('--desktop-supervisor'))
  observations.supervisor = supervisor?.cmdline
  check('supervisor runs the bundled launcher isolated (-I -B)', supervisor !== undefined && supervisor.cmdline.includes('-I') && supervisor.cmdline.includes('-B'), supervisor?.cmdline)
  if (NATIVE) {
    // The Linux smoke reads /proc. Never put the runner user's process environments in the evidence.
    observations.host = host === undefined ? undefined : { cmdline: host.cmdline.slice(0, 4) }
    for (const name of ['supervisor inherits no OSO_* variable from the parent', 'supervisor\'s OSO_LANG is the app\'s own language',
      'the parent\'s OSO_ROOT and OSO_DATA_DIR reach neither the supervisor nor the Host', 'Host DSH_HOME, CLAUDE_CONFIG_DIR, CODEX_HOME are the app\'s',
      'Host has no parent PYTHONPATH or PYTHONHOME', 'Host overlays (the desktop layer, not LAN-only)']) {
      notChecked(name, 'the smoke reads child environments only on Linux')
    }
  } else {
    observations.host = host === undefined ? undefined : { cmdline: host.cmdline.slice(0, 4), DSH_HOME: host.environ.DSH_HOME, DSH_AGENTS_HOME: host.environ.DSH_AGENTS_HOME,
      CLAUDE_CONFIG_DIR: host.environ.CLAUDE_CONFIG_DIR, CODEX_HOME: host.environ.CODEX_HOME, PYTHONPATH: host.environ.PYTHONPATH, PYTHONHOME: host.environ.PYTHONHOME,
      OSO_DESKTOP_PATCH_FILES: host.environ.OSO_DESKTOP_PATCH_FILES }
    // After the scrub the app adds one variable of its own, OSO_LANG (desktop/README.md); every other OSO_* is the parent's.
    const inheritedOso = Object.keys(supervisor?.environ ?? {}).filter(name => (/^OSO_/i.test(name) && name !== 'OSO_LANG') || name === 'ELECTRON_RUN_AS_NODE')
    check('supervisor inherits no OSO_* variable from the parent', supervisor !== undefined && inheritedOso.length === 0, inheritedOso)
    check('supervisor\'s OSO_LANG is the app\'s own language, not the parent\'s',
      typeof supervisor?.environ.OSO_LANG === 'string' && supervisor.environ.OSO_LANG !== hostile.OSO_LANG, supervisor?.environ.OSO_LANG)
    check('the parent\'s OSO_ROOT and OSO_DATA_DIR reach neither the supervisor nor the Host', ['OSO_ROOT', 'OSO_DATA_DIR']
      .every(name => supervisor?.environ[name] !== hostile[name] && host?.environ[name] !== hostile[name]), { host: { OSO_ROOT: host?.environ.OSO_ROOT, OSO_DATA_DIR: host?.environ.OSO_DATA_DIR } })
    check('Host DSH_HOME is the app\'s', host?.environ.DSH_HOME === identity.dshHome, observations.host)
    for (const name of ['CLAUDE_CONFIG_DIR', 'CODEX_HOME']) {
      check(`Host ${name} is inside the OS Optics data folder`, host !== undefined && host.environ[name] !== hostile[name]
        && host.environ[name]?.startsWith(dataRoot), host?.environ[name])
    }
    for (const name of ['PYTHONPATH', 'PYTHONHOME']) check(`Host has no parent ${name}`, host !== undefined && host.environ[name] !== hostile[name], host?.environ[name])
    const overlays = JSON.parse(host?.environ.OSO_DESKTOP_PATCH_FILES ?? '[]')
    check('Host received the composition overlays including the desktop layer', overlays.some(path => path.endsWith('os-optics-desktop.patch.yml')), overlays)
    check('the parent\'s OSO_LAN_ONLY does not switch the overlays', !overlays.some(path => /lan-only/u.test(path)), overlays)
  }

  // Theme follows the DSH appearance setting of OS Optics' own profile (the parent's DSH has "dark"). The app's own
  // signals are checked: the client's theme source and palette on the document (ui-layout's theme presenter) and
  // Electron's native theme (set from the main window over the preload's IPC). The renderer's prefers-color-scheme is
  // recorded, not checked: the DevTools connection that drives the window may emulate it.
  const themeDom = () => main.evaluate(() => ({
    source: document.documentElement.getAttribute('data-ds-theme-source'),
    darkPalette: document.body.hasAttribute('data-ds-dark-theme'),
    colorScheme: getComputedStyle(document.documentElement).colorScheme,
    prefersDark: matchMedia('(prefers-color-scheme: dark)').matches,
  }))
  const nativeThemeState = () => inspector.evaluate(`(() => { const { nativeTheme } = require('electron'); return { themeSource: nativeTheme.themeSource, shouldUseDarkColors: nativeTheme.shouldUseDarkColors } })()`)
  const appearance = async () => ({ dom: await themeDom(), native: await nativeThemeState() })
  const isDark = state => state.dom.darkPalette && state.dom.colorScheme === 'dark' && state.native.shouldUseDarkColors === true
  const isLight = state => !state.dom.darkPalette && state.dom.colorScheme !== 'dark' && state.native.shouldUseDarkColors === false
  const initial = await appearance()
  observations.themeInitial = initial
  check('initial theme is OS Optics\' own (system, light here), not the parent DSH "dark" setting',
    initial.dom.source === 'system' && isLight(initial) && identity.dark === false, initial)
  await sleep(1500)
  await capture(main, 'workbench-light.png')
  const update = async (preference) => main.evaluate(async (value) => {
    const rpcId = crypto.randomUUID()
    const response = await fetch('/api/settings/update', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'client-request', rpcId, method: 'settings/update', payload: { args: { ns: 'ui-theme', patch: { preference: value } } } }),
    })
    const body = await response.json()
    return { status: response.status, ok: body?.result?.ok, preference: body?.result?.value?.value?.preference }
  }, preference)
  observations.themeUpdate = await update('dark')
  let afterDark
  try {
    afterDark = await until('dark appearance', async () => { const state = await appearance(); return isDark(state) ? state : undefined }, 30_000)
  } finally {
    observations.themeAfterDark = afterDark ?? await appearance().catch(String)
  }
  check('setting Appearance to dark switches the client palette and the native theme',
    afterDark.dom.source === 'dark' && isDark(afterDark), afterDark)
  await sleep(1500)
  await capture(main, 'workbench-dark.png')
  observations.viewerThemeAfterDark = await viewerFrame.evaluate(() => ({
    scheme: getComputedStyle(document.documentElement).colorScheme, dataset: { ...document.documentElement.dataset },
  })).catch(error => ({ error: String(error) }))
  await main.emulateMedia({ colorScheme: null }).catch(() => undefined)
  observations.prefersDarkWithoutEmulation = await main.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches).catch(String)
  observations.themeRestore = await update('light')
  const afterLight = await until('light appearance', async () => { const state = await appearance(); return isLight(state) ? state : undefined }, 30_000)
  check('setting Appearance back to light restores both', afterLight.dom.source === 'light' && isLight(afterLight), afterLight)

  // Settings → Agent presets is the runtime's own page: in English and Chinese it names OS Optics, not the runtime or
  // its vendor, Creator mode's card and guide included (issue #8). In this app the copy is the client's own dictionaries
  // (series patch 12); the workbench plugin's slot shadowing (plugin README, Agent presets copy) changes nothing here.
  observations.workbenchPlugin = installedWorkbenchPlugin(identity.dshHome)
  const updateLocale = async (preference) => main.evaluate(async (value) => {
    const rpcId = crypto.randomUUID()
    const response = await fetch('/api/settings/update', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'client-request', rpcId, method: 'settings/update', payload: { args: { ns: 'locale', patch: { preference: value } } } }),
    })
    const body = await response.json()
    return { status: response.status, ok: body?.result?.ok, preference: body?.result?.value?.value?.preference }
  }, preference)
  const PRESETS_NAV = { 'en-US': 'Agent presets', 'zh-CN': 'Agent 预设' }
  const RUNTIME_NAME = /\bDSH\b|DeepSeek|深度求索/u
  observations.agentPresets = {}
  // The client's <html lang> for each (the locale feature writes zh-CN for zh and the id otherwise).
  for (const [locale, preference, documentLang] of [['en-US', 'en', 'en'], ['zh-CN', 'zh', 'zh-CN']]) {
    const seen = { localeUpdate: await updateLocale(preference) }
    observations.agentPresets[locale] = seen
    try {
      seen.documentLang = await until(`document language ${locale}`, async () => {
        const lang = await main.evaluate(() => document.documentElement.lang)
        return lang === documentLang ? lang : undefined
      }, 30_000)
      // Settings opens with the desktop's Settings command (Mod+,), else from the account menu, else (no account
      // launcher in the sidebar, as in the Windows app) from the shell's own Settings button, as a user would.
      const dialogs = main.locator('[role="dialog"]')
      const baseline = await dialogs.count()
      const nav = dialogs.last().getByText(PRESETS_NAV[locale], { exact: true }).first()
      await main.bringToFront()
      await main.keyboard.press(MAC ? 'Meta+Comma' : 'Control+Comma')
      seen.openedWith = 'Mod+,'
      if (!await nav.waitFor({ state: 'visible', timeout: 10_000 }).then(() => true, () => false)) {
        await main.keyboard.press('Escape').catch(() => undefined)
        // What the sidebar offers: the account launcher (data-signed-out) and the buttons that open a dialog.
        seen.launchers = await main.locator('button[data-signed-out], button[aria-haspopup="dialog"]').evaluateAll(buttons => buttons.map((button) => {
          const box = button.getBoundingClientRect()
          return { account: button.hasAttribute('data-signed-out'), label: button.getAttribute('aria-label'), keys: button.getAttribute('aria-keyshortcuts'),
            visible: box.width > 0 && box.height > 0 }
        }))
        seen.viewport = await main.evaluate(() => ({ width: innerWidth, height: innerHeight }))
        const account = seen.launchers.findIndex(entry => entry.account && entry.visible)
        if (account >= 0) {
          await main.locator('button[data-signed-out], button[aria-haspopup="dialog"]').nth(account).click({ timeout: 10_000 })
          await main.getByRole('menuitem').first().click({ timeout: 10_000 })
          seen.openedWith = 'account menu'
        } else {
          // The shell's Settings button: the one bound to the Settings shortcut, else the one named Settings.
          let button = seen.launchers.findIndex(entry => !entry.account && entry.visible && /comma|,/i.test(entry.keys ?? ''))
          if (button < 0) button = seen.launchers.findIndex(entry => !entry.account && entry.visible && /^(settings|设置)/iu.test(entry.label ?? ''))
          if (button < 0) throw new Error('neither Mod+, nor an account launcher nor a Settings button opened Settings')
          await main.locator('button[data-signed-out], button[aria-haspopup="dialog"]').nth(button).click({ timeout: 10_000 })
          seen.openedWith = 'Settings button'
        }
        await nav.waitFor({ state: 'visible', timeout: 30_000 })
      }
      console.log(`Settings → Agent presets (${locale}) opened with ${seen.openedWith}`)
      await nav.click()
      const settings = dialogs.last()
      const section = settings.locator('section').filter({ has: main.getByRole('heading', { level: 2, name: PRESETS_NAV[locale] }) }).first()
      const cordis = section.locator('[data-agent-preset-id="cordis"]')
      await cordis.waitFor({ state: 'visible', timeout: 30_000 })
      seen.sectionText = await section.innerText()
      seen.cordisText = await cordis.innerText()
      seen.presetIds = await section.locator('[data-agent-preset-id]').evaluateAll(rows => rows.map(row => row.getAttribute('data-agent-preset-id')))
      check(`Settings → Agent presets (${locale}) names no runtime or vendor`, !RUNTIME_NAME.test(seen.sectionText),
        seen.sectionText.split('\n').filter(line => RUNTIME_NAME.test(line)))
      check(`Settings → Agent presets (${locale}) Creator mode card names ${product.productName}`, seen.cordisText.includes(product.productName), seen.cordisText)
      await sleep(500)
      await capture(main, `settings-agent-presets-${locale}.png`)
      // Creator mode's guide, opened from its card's first help button (after the card's own button).
      const before = await dialogs.count()
      await cordis.locator('button').nth(1).click()
      await until('Creator mode guide', async () => (await dialogs.count()) > before, 15_000)
      const guide = dialogs.last()
      seen.guideText = await guide.innerText()
      check(`Creator mode guide (${locale}) names ${product.productName} and no runtime or vendor`,
        seen.guideText.includes(product.productName) && !RUNTIME_NAME.test(seen.guideText),
        seen.guideText.split('\n').filter(line => RUNTIME_NAME.test(line) || line.includes(product.productName)))
      await capture(main, `settings-agent-presets-guide-${locale}.png`)
      // Close the guide, then Settings.
      await main.keyboard.press('Escape')
      await until('guide closed', async () => (await dialogs.count()) === before, 10_000)
      await main.keyboard.press('Escape')
      seen.settingsClosed = await until('Settings closed', async () => (await dialogs.count()) === baseline, 10_000).then(() => true, () => false)
    } catch (error) {
      await capture(main, `settings-agent-presets-${locale}-failure.png`).catch(() => undefined)
      check(`Settings → Agent presets (${locale}) could be opened and read`, false,
        { error: error instanceof Error ? error.message.split('\n')[0] : String(error), openedWith: seen.openedWith, launchers: seen.launchers, viewport: seen.viewport })
      await main.keyboard.press('Escape').catch(() => undefined)
      await main.keyboard.press('Escape').catch(() => undefined)
    }
  }
  observations.localeRestore = await updateLocale('en')

  // The proxy controls: the window's session sends an outside name to the app's --proxy-server (so the app uses it),
  // and a session of its own told to proxy loopback too (<-loopback>) sends the Viewer URL to the control recorder (so
  // the recorder would see loopback traffic). The verdict over the app's record comes after quit, over the whole run.
  const viewerUrl = `${viewer.endpoint.origin}/`
  observations.proxy.controls = await inspector.evaluate(`(async () => {
    const { BrowserWindow, session } = require('electron')
    const window = BrowserWindow.getAllWindows().find(item => item.webContents.getURL().startsWith(${JSON.stringify(`${product.rendererOrigin}/`)}))
    const attempt = async (target, url) => {
      try { const response = await target.fetch(url, { signal: AbortSignal.timeout(20000) }); return { url, status: response.status } }
      catch (error) { return { url, error: String(error?.message ?? error).slice(0, 300) } }
    }
    const appSession = window?.webContents.session ?? session.defaultSession
    const outside = []
    for (const url of [${JSON.stringify(`http://${CONTROL_HOST}/`)}, ${JSON.stringify(`https://${CONTROL_HOST}/`)}]) outside.push(await attempt(appSession, url))
    const resolved = { session: window === undefined ? 'default' : 'main window', outside: await appSession.resolveProxy(${JSON.stringify(`http://${CONTROL_HOST}/`)}),
      viewer: await appSession.resolveProxy(${JSON.stringify(viewerUrl)}) }
    const control = session.fromPartition('oso-smoke-proxy-control')
    await control.setProxy({ proxyRules: ${JSON.stringify(proxies.control.url)}, proxyBypassRules: '<-loopback>' })
    await control.forceReloadProxyConfig()
    // setProxy resolves before the network service applies the rules to every request (a first request can still
    // go direct): wait until the session resolves the Viewer URL to the recorder, then try up to three times until the
    // answer is the recorder's 502.
    let controlResolved
    for (let tries = 0; tries < 50; tries++) {
      controlResolved = await control.resolveProxy(${JSON.stringify(viewerUrl)})
      if (controlResolved.startsWith('PROXY')) break
      await new Promise(resolve => setTimeout(resolve, 100))
    }
    const loopback = []
    for (let tries = 0; tries < 3 && loopback.at(-1)?.status !== 502; tries++) {
      await control.closeAllConnections()
      loopback.push(await attempt(control, ${JSON.stringify(viewerUrl)}))
    }
    return { outside, resolved, loopback, controlResolved }
  })()`).catch(error => ({ error: String(error) }))
  await sleep(1000)
  const appProxyControl = classifyProxyRecord(proxies.app.requests).control
  const controlLoopback = classifyProxyRecord(proxies.control.requests).loopback
  check(`proxy control: the window's session sends an outside name (${CONTROL_HOST}) to the app's --proxy-server`,
    appProxyControl.length > 0, { recorded: [...new Set(appProxyControl)], controls: observations.proxy.controls })
  check('proxy control: a session told to proxy loopback (<-loopback>) sends the Viewer URL to its recorder (an empty loopback record proves something)',
    controlLoopback.length > 0, { recorded: [...new Set(controlLoopback)] })

  // Sockets of this namespace (Windows and macOS: of the app's processes) while the app is fully up.
  const appTree = NATIVE ? (() => {
    const rows = processes()
    const tree = treeOf(rows, child.pid)
    return rows.filter(row => tree.has(row.pid)).map(row => ({ pid: row.pid, cmdline: row.cmdline.join(' ') }))
  })() : undefined
  const open = sockets(new Set(appTree?.map(row => row.pid) ?? []))
  observations.sockets = open
  check(NATIVE ? 'every socket the app\'s processes own is loopback' : 'every socket in the namespace is loopback',
    (!NATIVE || open.length > 0) && open.every(row => loopbackOrUnset(row.local, row.plain) && loopbackOrUnset(row.remote, row.plain)),
    open.filter(row => !(loopbackOrUnset(row.local, row.plain) && loopbackOrUnset(row.remote, row.plain))))

  // Quit like a user: the app stops the Host and closes the supervisor's stdin; nothing it started may remain.
  observations.processesBeforeQuit = MAC ? appTree.map(row => row.pid)
    : processes().filter(row => row.pid !== process.pid && row.cmdline.length > 0).map(row => row.cmdline.slice(0, 3).join(' '))
  await inspector.evaluate(`(() => { const { app } = require('electron'); setTimeout(() => app.quit(), 100); return true })()`)
  inspector.close()
  inspector = undefined
  await browser.close().catch(() => undefined)
  browser = undefined
  const result = await Promise.race([exitPromise, sleep(60_000).then(() => undefined)])
  check('app exits after quit', result !== undefined, result)
  await sleep(3000)
  // The sandbox (bwrap, xvfb-run, the shell) and this driver are ancestors of the driver, not processes the app started.
  // Windows and macOS: the app's own process tree as it was before quit, and anything that runs from the app's folder.
  const now = processes()
  const parentOf = pid => now.find(row => row.pid === pid)?.ppid ?? 0
  const driverAncestors = new Set()
  for (let pid = process.pid; pid > 0 && !driverAncestors.has(pid); pid = parentOf(pid)) driverAncestors.add(pid)
  const leftovers = now.filter(row => !driverAncestors.has(row.pid)
    && ((MAC ? row.command.includes(values.app) : row.cmdline.some(part => part.includes(values.app) || part.includes('oso_launcher') || part.includes('dsh-desktop-host') || (!WINDOWS && part.includes('kit'))))
      || (appTree ?? []).some(entry => entry.pid === row.pid && entry.cmdline === row.cmdline.join(' '))))
  observations.leftovers = leftovers.map(row => MAC ? row.pid : row.cmdline.join(' '))
  check('no process the app started survives quit (supervisor, Viewer, Host)', leftovers.length === 0, observations.leftovers)

  // The proxy verdict over the whole run: nothing for loopback reached the app's proxy (the Viewer document, its
  // probes and sockets went direct), no request without a destination, and no outside request but the control's.
  const record = classifyProxyRecord(proxies.app.requests)
  const distinct = list => [...new Set(list)].slice(0, 20)
  observations.proxy.appRecord = Object.fromEntries(Object.entries(record).map(([kind, list]) => [kind, { count: list.length, distinct: distinct(list) }]))
  observations.proxy.controlRecord = Object.fromEntries(Object.entries(classifyProxyRecord(proxies.control.requests)).map(([kind, list]) => [kind, { count: list.length, distinct: distinct(list) }]))
  check('no loopback request reached the app\'s proxy, and none without a destination (Chromium bypasses loopback with no bypass list)',
    record.loopback.length === 0 && record.noDestination.length === 0, { loopback: distinct(record.loopback), noDestination: distinct(record.noDestination) })
  check('no outside request but the smoke\'s control reached the app\'s proxy', record.outside.length === 0, distinct(record.outside))
} catch (error) {
  check('smoke ran to completion', false, error instanceof Error ? error.stack : String(error))
} finally {
  inspector?.close()
  await browser?.close().catch(() => undefined)
  if (exited === undefined) {
    child.kill('SIGTERM')
    await Promise.race([exitPromise, sleep(10_000)])
    if (exited === undefined) child.kill('SIGKILL')
  }
  for (const proxy of Object.values(proxies)) proxy.close()
  // The Host prints its web URL with a session token; evidence keeps the URL, never the token.
  writeFileSync(join(evidence, 'app.log'), redact(appLog.join('')))
  writeFileSync(join(evidence, 'smoke-inner.json'), `${JSON.stringify({ checks, observations, exited }, null, 2)}\n`)
  process.exitCode = checks.every(entry => entry.ok) && checks.length > 0 ? 0 : 1
}
