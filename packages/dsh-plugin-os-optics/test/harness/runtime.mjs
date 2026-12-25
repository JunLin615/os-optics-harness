// Isolated real `dsh web` runtime for the OS Optics workbench tests, wired to the mock model and the Viewer stub.
// See README.md beside this file for the API and the observed traces.
import { spawn, spawnSync, execFileSync } from 'node:child_process'
import { createServer } from 'node:net'
import { createRequire } from 'node:module'
import { randomUUID } from 'node:crypto'
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync,
} from 'node:fs'
import { delimiter, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { startMockModel } from '../fixtures/mock-model/server.mjs'
import { startViewerStub } from '../fixtures/viewer-stub/server.mjs'

export const PKG_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const requireFromPkg = createRequire(join(PKG_DIR, 'package.json'))
export const DSH_BIN = join(dirname(requireFromPkg.resolve('@deepseek-ai/dsh/package.json')), 'lib/bin.js')
const NODE_BIN_DIR = dirname(process.execPath)
const WINDOWS = process.platform === 'win32'
const MOCK_PROVIDER = 'os-optics-mock'
const MOCK_MODEL = 'os-optics-mock-model'
const MOCK_KEY_ENV = 'OS_OPTICS_MOCK_API_KEY'
/**
 * Credential reference of the `modelRoute: 'keyless'` mock route. Nothing sets it in the environment, so the route
 * is not usable until a test stores a value under it (`credentials/set`), the way the Models page does.
 */
export const LATE_KEY_REF = 'OS_OPTICS_MOCK_LATE_API_KEY'
const READY_TIMEOUT_MS = 60_000
const STOP_GRACE_MS = 10_000
// Ack value of the shipped Preview Notice (dsh-client-ui-settings-models onboarding-copy.ts) at the pinned runtime.
const WELCOME_NOTICE_VERSION = '2026-09-28.1'
/** The product composition: the overlays and their order, as the OS Optics launcher applies them. */
export const COMPOSITION_DIR = resolve(PKG_DIR, '../../dsh/composition')

/**
 * The `--patch` overlay files of the launcher contract (`dsh/composition/launcher-environment.json`), in the
 * contract's `overlayOrder`, for the given groups. `true` means the GUI product (`common` and `gui`), as the launcher
 * starts the portable workbench; an array names the groups (for example `['common', 'gui', 'desktop']`).
 * @param {boolean | string[]} composition
 * @returns {string[]} absolute paths
 */
export function compositionOverlays(composition) {
  if (!composition) return []
  const contract = JSON.parse(readFileSync(join(COMPOSITION_DIR, 'launcher-environment.json'), 'utf8'))
  const groups = composition === true ? ['common', 'gui'] : composition
  for (const g of groups) {
    if (!Object.hasOwn(contract.overlays, g)) throw new Error(`compositionOverlays: unknown overlay group ${g}`)
  }
  return contract.overlayOrder.filter(g => groups.includes(g))
    .flatMap(g => contract.overlays[g].map(f => join(g === 'headless' ? join(PKG_DIR, 'lib') : COMPOSITION_DIR, f)))
}

/** Parse a JSONL file into an array of records (blank lines skipped; a torn last line throws). */
export function readJsonl(file) {
  const text = readFileSync(file, 'utf8')
  const out = []
  for (const line of text.split('\n')) if (line.trim() !== '') out.push(JSON.parse(line))
  return out
}

function readJsonlTolerant(file) {
  const out = []
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (line.trim() === '') continue
    try { out.push(JSON.parse(line)) } catch { /* line still being written */ }
  }
  return out
}

function writeAtomic(file, text) {
  mkdirSync(dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`
  writeFileSync(tmp, text)
  renameSync(tmp, file)
}

/** A loopback port nothing listens on (bound once by the OS, then released). */
async function closedPort() {
  const server = createServer()
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
  const { port } = server.address()
  await new Promise(resolve => { server.close(resolve) })
  return port
}

/** One pi-ai route of the mock (the default route, or a connection probe). */
function mockRoute(id, displayName, baseURL, keyRef = MOCK_KEY_ENV, runtimeRetry = false) {
  return `      ${id}:
        displayName: ${displayName}
        apiKeyEnv: ${keyRef}
        api: openai-completions
        baseURL: ${baseURL}
        compat:
          supportsDeveloperRole: false
          maxTokensField: max_tokens
          supportsStore: false
${runtimeRetry ? '' : `        retryPolicy:
          mode: normal
          maxRetries: 0
`}        models:
          - id: ${MOCK_MODEL}
            name: OS Optics Mock Model
            contextWindow: 128000
            maxTokens: 4096
            input: [text]
            reasoningEfforts: false
`
}

/**
 * The profile patch. `modelRoute: false` configures no model route at all (a first start before model setup);
 * `'keyless'` the mock route and default model with a credential reference nothing provides yet (LATE_KEY_REF);
 * `probes` adds one route per connection probe of the mock (`probe-<name>`, see PROBES in the mock), and `refused`
 * one at a loopback port nothing listens on. No route retries a failed request, unless `runtimeRetry` gives the mock
 * route the retry policy the runtime has by itself.
 */
export function profilePatch(mockBaseURL, { modelRoute = true, probes = [], refusedBaseURL, gui = true, runtimeRetry = false } = {}) {
  const routes = [
    ...(modelRoute === false ? [] : [mockRoute(MOCK_PROVIDER, 'OS Optics Mock', mockBaseURL, modelRoute === 'keyless' ? LATE_KEY_REF : MOCK_KEY_ENV, runtimeRetry)]),
    ...probes.map(name => mockRoute(`probe-${name}`, `Probe ${name}`,
      name === 'refused' ? refusedBaseURL : mockBaseURL.replace(/\/v1$/, `/probe/${name}/v1`))),
  ]
  // A patch row replaces the whole `config` of its target row, so session-persistence-jsonl restates `root`.
  return `# Preseeded by test/harness/runtime.mjs: route every model call to the deterministic mock.
${routes.length === 0 ? '' : `- id: llm-pi-ai
  config:
    providers:
${routes.join('')}`}${modelRoute !== false ? `- id: agent-default-model
  config:
    provider: ${MOCK_PROVIDER}
    model: ${MOCK_MODEL}
` : ''}- id: session-persistence-jsonl
  config:
    root: !!js dshHomePath('sessions')
    compression: none
${gui ? `- id: ui-settings-general
  name: "@deepseek-ai/dsh-client-ui-settings-general"
  config:
    welcomeNoticeVersion: ${WELCOME_NOTICE_VERSION}
- id: ui-settings-models
  config:
    credentialOnboarding: false
` : ''}`
}

/** The launch token is a per-process credential: keep it out of files and returned log text. */
const redactToken = text => text.replace(/([?&]token=)[^\s&]+/g, '$1<redacted>')

function sanitizeLabel(label) {
  const s = String(label ?? 'run').replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48)
  return s === '' ? 'run' : s
}

function findSessionTrace(sessionsRoot, sessionId) {
  if (!existsSync(sessionsRoot)) return undefined
  const stack = [sessionsRoot]
  while (stack.length > 0) {
    const dir = stack.pop()
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const full = join(dir, entry.name)
      if (entry.name === sessionId) {
        const files = readdirSync(full).filter(f => /^session\.v\d+\.jsonl(\.zstd)?$/.test(f)).sort()
        const plain = files.filter(f => f.endsWith('.jsonl'))
        if (plain.length > 0) return { file: join(full, plain[plain.length - 1]) }
        if (files.length > 0) return { compressed: join(full, files[files.length - 1]) }
        return { file: undefined }
      }
      stack.push(full)
    }
  }
  return undefined
}

/** Every Session trace file under the store, with its header line. */
export function listSessionHeaders(sessionsRoot) {
  const out = []
  if (!existsSync(sessionsRoot)) return out
  const stack = [sessionsRoot]
  while (stack.length > 0) {
    const dir = stack.pop()
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) { stack.push(full); continue }
      if (!/^session\.v\d+\.jsonl$/.test(entry.name)) continue
      const first = readFileSync(full, 'utf8').split('\n', 1)[0]
      try { out.push({ file: full, header: JSON.parse(first) }) } catch { /* partially written */ }
    }
  }
  return out
}

/** What Windows programs need to start at all, with the user's own folders inside `root`. */
function windowsEnv(root) {
  const kept = ['SystemRoot', 'SystemDrive', 'windir', 'ComSpec', 'PATHEXT', 'ProgramFiles', 'ProgramData', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE']
  return {
    ...Object.fromEntries(kept.filter(name => process.env[name] !== undefined).map(name => [name, process.env[name]])),
    USERPROFILE: join(root, 'userhome'),
    APPDATA: join(root, 'userhome', 'AppData', 'Roaming'),
    LOCALAPPDATA: join(root, 'userhome', 'AppData', 'Local'),
    TEMP: join(root, 'tmp'),
    TMP: join(root, 'tmp'),
  }
}

/** End `dsh web` and what it started: its process group, or on Windows (no groups, no SIGTERM) its process tree. */
function endTree(pid, signal) {
  if (WINDOWS) { spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }); return }
  try { process.kill(-pid, signal) } catch { /* gone */ }
}

function baseEnv(root, dshHome) {
  return {
    PATH: [NODE_BIN_DIR, join(PKG_DIR, 'node_modules/.bin'), ...(WINDOWS ? [process.env.PATH] : ['/usr/local/bin', '/usr/bin', '/bin'])].join(delimiter),
    ...(WINDOWS ? windowsEnv(root) : {}),
    HOME: join(root, 'userhome'),
    DSH_HOME: dshHome,
    DSH_AGENTS_HOME: join(root, 'agents'),
    DSH_TELEMETRY_DISABLED: '1',
    TMPDIR: join(root, 'tmp'),
    LANG: 'C.UTF-8',
    TERM: 'dumb',
    NO_COLOR: '1',
  }
}

/**
 * Start an isolated `dsh web` runtime with the mock model, the Viewer stub and the plugin tarball installed.
 * Every Viewer stub binds 127.0.0.1 on an OS-assigned port (port 0) and is advertised at that actual port.
 * @param {{ label?: string, pluginTarball: string, profileRows?: string, designMode?: string, modelRoute?: boolean | 'keyless',
 *   probes?: string[], env?: Record<string, string>, runtimeRetry?: boolean, patch?: (text: string) => string }} options -
 *   `profileRows`: extra rows appended to the profile patch (YAML list items), for a spec that needs more of the
 *   runtime composed. `designMode`: the user's saved design mode (`autonomous` or `user-directed`), written to the
 *   isolated home's Kit settings file before the runtime starts; omitted, none is saved and autonomous applies.
 *   `modelRoute: false`: no model route is configured (a first start); `'keyless'`: the mock route without its key
 *   (LATE_KEY_REF); `probes`: extra mock routes, one per
 *   connection probe (`probe-<name>`); `env`: extra environment for `dsh web`. `composition`: start `dsh web` with
 *   the product's `--patch` overlays (`compositionOverlays`), as the launcher does: `true` for the GUI product
 *   (common + gui), or a list of overlay groups; omitted, the bare runtime plus the plugin (every earlier spec).
 *   `runtimeRetry`: the mock route has the runtime's own retry policy (`profilePatch`). `patch`: changes the profile patch.
 */
export async function startWorkbenchRuntime({
  label = 'run', pluginTarball, profileRows = '', designMode, modelRoute = true, probes = [], env: extraEnv = {},
  composition = false, runtimeRetry = false, patch = text => text,
} = {}) {
  const overlays = compositionOverlays(composition)
  if (!pluginTarball || !existsSync(pluginTarball)) throw new Error(`startWorkbenchRuntime: plugin tarball not found: ${pluginTarball}`)
  const pkg = JSON.parse(readFileSync(join(PKG_DIR, 'package.json'), 'utf8'))
  const expectedDsh = pkg.engines?.dsh

  const baseDir = resolve(process.env.OS_OPTICS_WB_RUNTIME_DIR || join(PKG_DIR, '.e2e-runtime'))
  mkdirSync(baseDir, { recursive: true })
  const root = mkdtempSync(join(baseDir, `${sanitizeLabel(label)}-`))
  const dshHome = join(root, 'dsh-home')
  const workspace = join(root, 'workspace')
  const logs = join(root, 'logs')
  for (const d of [dshHome, workspace, logs, join(root, 'agents'), join(root, 'userhome'), join(root, 'tmp')]) mkdirSync(d, { recursive: true })
  if (designMode !== undefined) {
    writeAtomic(join(root, 'userhome', '.os-optics', 'settings.json'),
      JSON.stringify({ schema: 'os-optics-kit.settings', schema_version: 1, design_mode: designMode }) + '\n')
  }
  const stdoutFile = join(logs, 'dsh-web.stdout.log')
  const stderrFile = join(logs, 'dsh-web.stderr.log')
  const reportFile = join(logs, 'viewer-reports.jsonl')

  let mock
  let viewer
  let child
  let exitHook
  const cleanupPartial = async () => {
    if (child && child.exitCode === null) endTree(child.pid, 'SIGKILL')
    if (exitHook) process.off('exit', exitHook)
    await mock?.stop()
    await viewer?.stop()
  }

  try {
    // (2) fixtures on dynamic loopback ports.
    mock = await startMockModel({ logFile: join(logs, 'mock-requests.jsonl') })
    viewer = await startViewerStub({ reportFile })

    // (8, early) runtime version pin: the installed CLI must be exactly the engines.dsh pin.
    const env = baseEnv(root, dshHome)
    const version = execFileSync(process.execPath, [DSH_BIN, '--version'], { env, cwd: workspace, encoding: 'utf8' }).trim()
    if (version !== expectedDsh) throw new Error(`dsh --version is ${version}, package.json engines.dsh is ${expectedDsh}`)

    // (3) profile patch, written before `dsh plugin add` initializes the rest of the profile (it never overwrites).
    const refusedBaseURL = probes.includes('refused') ? `http://127.0.0.1:${await closedPort()}/v1` : undefined
    writeAtomic(join(dshHome, 'profiles/web/cordis.patch.yml'), patch(profilePatch(mock.baseURL, { modelRoute, probes, refusedBaseURL, runtimeRetry })) + profileRows)

    // (4) install the plugin tarball into the web profile with the package's own pnpm, fully inside root.
    const pnpmEnv = {
      ...env,
      XDG_DATA_HOME: join(root, 'xdg/data'),
      XDG_CACHE_HOME: join(root, 'xdg/cache'),
      XDG_CONFIG_HOME: join(root, 'xdg/config'),
      XDG_STATE_HOME: join(root, 'xdg/state'),
      npm_config_store_dir: join(root, 'pnpm-store'),
      npm_config_cache_dir: join(root, 'pnpm-cache'),
      npm_config_update_notifier: 'false',
    }
    let addOutput
    try {
      addOutput = execFileSync(process.execPath, [DSH_BIN, 'plugin', '--profile', 'web', 'add', resolve(pluginTarball)], {
        env: pnpmEnv, cwd: workspace, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 180_000,
      })
    } catch (e) {
      const out = `${e.stdout ?? ''}\n${e.stderr ?? ''}`
      writeFileSync(join(logs, 'plugin-add.log'), out)
      throw new Error(`dsh plugin --profile web add ${pluginTarball} failed (exit ${e.status ?? e.signal}):\n${out}`)
    }
    writeFileSync(join(logs, 'plugin-add.log'), addOutput)
    const profilePkg = JSON.parse(readFileSync(join(dshHome, 'profiles/web/package.json'), 'utf8'))
    if (!profilePkg.dsh?.profile?.bundles?.includes(pkg.name)) {
      throw new Error(`plugin add did not register ${pkg.name} as a web profile bundle:\n${JSON.stringify(profilePkg, null, 2)}\n${addOutput}`)
    }

    // (5) workspace with the Viewer endpoint file.
    const endpointFile = join(workspace, '.os-optics/run/viewer.json')
    const writeViewerEndpoint = (overrides = {}) => {
      if (typeof overrides === 'string') { writeAtomic(endpointFile, overrides); return endpointFile }
      const doc = {
        url: viewer.url,
        pid: process.pid,
        instance_id: viewer.instanceId,
        // The fixture descriptor carries the instance's secret, as the Kit's does (never in a URL or a message).
        secret: viewer.secret,
        kit_version: 'fixture',
        tree_root: join(workspace, '.os-optics'),
        channel: 'fixture',
        embed: true,
        started_at: new Date().toISOString(),
        ...overrides,
      }
      writeAtomic(endpointFile, JSON.stringify(doc, null, 2) + '\n')
      return endpointFile
    }
    writeViewerEndpoint()

    // (6) dsh web on an OS-assigned loopback port; `launch()` runs again for `restart()` on the same home.
    let stdoutText = ''
    let stderrText = ''
    let exited
    let url
    let origin
    let cookie
    const launch = async () => {
      const proc = spawn(process.execPath, [DSH_BIN, 'web', ...overlays.flatMap(file => ['--patch', file]), '--no-open', '--port', '0'], {
        cwd: workspace,
        env: { ...env, ...extraEnv, [MOCK_KEY_ENV]: 'mock-not-a-secret' },
        stdio: ['ignore', 'pipe', 'pipe'],
        detached: !WINDOWS, // own process group, so stop() also reaps tool subprocesses
      })
      child = proc
      if (exitHook) process.off('exit', exitHook)
      exitHook = () => { endTree(proc.pid, 'SIGKILL') }
      process.on('exit', exitHook)
      let out = ''
      proc.stdout.setEncoding('utf8')
      proc.stderr.setEncoding('utf8')
      proc.stdout.on('data', d => { out += d; stdoutText += d; writeFileSync(stdoutFile, redactToken(stdoutText)) })
      proc.stderr.on('data', d => { stderrText += d; writeFileSync(stderrFile, redactToken(stderrText)) })
      exited = new Promise(res => proc.once('exit', (code, signal) => res({ code, signal })))
      const procExited = exited
      url = await new Promise((resolveUrl, rejectUrl) => {
        const timer = setTimeout(() => rejectUrl(new Error(`dsh web printed no URL within ${READY_TIMEOUT_MS} ms`)), READY_TIMEOUT_MS)
        const check = () => {
          const m = /dsh web: (http\S+)/.exec(out)
          if (m) { clearTimeout(timer); proc.stdout.off('data', check); resolveUrl(m[1]) }
        }
        proc.stdout.on('data', check)
        procExited.then(({ code, signal }) => { clearTimeout(timer); rejectUrl(new Error(`dsh web exited early (${code ?? signal})`)) })
      }).catch(e => { throw new Error(`${e.message}\n--- stdout ---\n${redactToken(stdoutText)}\n--- stderr ---\n${redactToken(stderrText)}`) })
      origin = new URL(url).origin

      // (7) token exchange -> auth cookie.
      const exchange = await fetch(url, { redirect: 'manual' })
      const cookies = exchange.headers.getSetCookie().map(c => c.split(';')[0]).filter(c => c.startsWith('dsh-auth-'))
      if (exchange.status !== 303 || cookies.length === 0) throw new Error(`token exchange: expected 303 + dsh-auth cookie, got ${exchange.status}`)
      cookie = cookies.join('; ')
    }
    /** Stop `dsh web` (SIGTERM to its group, SIGKILL after the grace period; `crash`: SIGKILL at once) and reap the group. */
    const halt = async ({ crash = false } = {}) => {
      if (child.exitCode === null && child.signalCode === null) {
        endTree(child.pid, crash ? 'SIGKILL' : 'SIGTERM')
        const t = setTimeout(() => { endTree(child.pid, 'SIGKILL') }, STOP_GRACE_MS)
        await exited
        clearTimeout(t)
      }
      // Reap anything left in the group (tool subprocesses) even after a clean dsh exit.
      if (!WINDOWS) endTree(child.pid, 'SIGKILL')
    }
    await launch()

    const apiRaw = async (namespace, method, request, { args } = {}) => {
      const payloadArgs = args ?? (request === undefined ? {} : { request })
      const res = await fetch(`${origin}/api/${namespace}/${method}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({ type: 'client-request', rpcId: randomUUID(), method: `${namespace}/${method}`, payload: { args: payloadArgs } }),
      })
      const text = await res.text()
      let body
      try { body = JSON.parse(text) } catch { body = text }
      return { status: res.status, body }
    }
    const api = async (namespace, method, request, options) => {
      const { status, body } = await apiRaw(namespace, method, request, options)
      const result = body?.result
      if (status === 200 && result?.ok === true) return result.value
      const err = new Error(`${namespace}/${method} failed (HTTP ${status}): ${JSON.stringify(result?.error ?? body).slice(0, 2000)}`)
      err.status = status
      err.code = result?.error?.code
      err.details = result?.error?.details
      err.body = body
      throw err
    }

    const registration = await api('workspace', 'create', { path: workspace })

    const sessionsRoot = join(dshHome, 'sessions')
    // Descendant Sessions (subagent, workflow, fork children) by their header's parentSession, recursively.
    const childTraces = (sessionId) => {
      const headers = listSessionHeaders(sessionsRoot)
      const out = []
      const queue = [sessionId]
      const seen = new Set(queue)
      while (queue.length > 0) {
        const parent = queue.shift()
        for (const { header } of headers) {
          if (header?.parentSession !== parent || typeof header.id !== 'string' || seen.has(header.id)) continue
          seen.add(header.id)
          queue.push(header.id)
          out.push({ sessionId: header.id, parentSessionId: parent, trace: sessionTrace(header.id) })
        }
      }
      return out
    }
    const sessionTrace = sessionId => {
      const found = findSessionTrace(sessionsRoot, sessionId)
      if (found === undefined) return []
      if (found.compressed) throw new Error(`session trace is compressed (${found.compressed}); the harness requires compression: none`)
      if (found.file === undefined) return []
      return readJsonlTolerant(found.file)
    }
    const waitForTrace = async (sessionId, predicate, { timeoutMs = 30_000, intervalMs = 100 } = {}) => {
      const deadline = Date.now() + timeoutMs
      for (;;) {
        const records = sessionTrace(sessionId)
        if (predicate(records)) return records
        if (Date.now() > deadline) {
          const err = new Error(`waitForTrace(${sessionId}) timed out after ${timeoutMs} ms; ${records.length} records, last types: ${records.slice(-5).map(r => r.type).join(', ')}`)
          err.records = records
          throw err
        }
        await new Promise(r => setTimeout(r, intervalMs))
      }
    }

    // Extra workspaces for multi-session scenarios, each with its own Viewer stub (or sharing one).
    const extraViewers = []
    // `viewerOptions`: startViewerStub options for its own Viewer (capabilities, page, ...).
    const addWorkspace = async ({ name, path, shareViewerWith, viewerOptions } = {}) => {
      if (typeof name !== 'string' || !/^[a-z0-9-]{1,40}$/.test(name)) throw new Error(`addWorkspace: bad name ${JSON.stringify(name)}`)
      const dir = resolve(path ?? join(root, 'workspaces', name))
      mkdirSync(dir, { recursive: true })
      let ownViewer
      const wsReportFile = join(logs, `viewer-reports-${name}.jsonl`)
      if (shareViewerWith === undefined) {
        ownViewer = await startViewerStub({ ...viewerOptions, reportFile: wsReportFile })
        extraViewers.push(ownViewer)
      }
      const handle = {
        name,
        path: dir,
        endpointFile: join(dir, '.os-optics/run/viewer.json'),
        get viewer() { return ownViewer ?? shareViewerWith.viewer },
        writeViewerEndpoint(overrides = {}) {
          const v = handle.viewer
          const doc = {
            url: v.url, pid: process.pid, instance_id: v.instanceId, secret: v.secret, kit_version: 'fixture',
            tree_root: join(dir, '.os-optics'), channel: 'fixture', embed: true,
            started_at: v.startedAt ?? new Date().toISOString(), ...overrides,
          }
          writeAtomic(handle.endpointFile, JSON.stringify(doc, null, 2) + '\n')
          return handle.endpointFile
        },
        workspaceId: undefined,
      }
      if (ownViewer !== undefined) ownViewer.startedAt = new Date().toISOString()
      handle.writeViewerEndpoint()
      const created = await api('workspace', 'create', { path: dir })
      handle.workspaceId = created.workspace.workspaceId
      return handle
    }

    let stopping
    const runtime = {
      addWorkspace,
      root,
      dshHome,
      workspace,
      get url() { return url },
      get origin() { return origin },
      get cookie() { return cookie },
      version,
      registration,
      endpointFile,
      reportFile,
      logsDir: logs,
      mock,
      get viewer() { return viewer },
      api,
      apiRaw,
      // port 0 (default): a new OS-assigned port; a fixed port only for a deliberate same-port restart.
      async restartViewer({ port = 0, sameInstance = false, capabilities, example, page } = {}) {
        const previous = viewer
        await previous.stop()
        viewer = await startViewerStub({
          port, reportFile, capabilities, example, page,
          instanceId: sameInstance ? previous.instanceId : undefined,
          secret: sameInstance ? previous.secret : undefined,
        })
        return viewer
      },
      writeViewerEndpoint,
      removeViewerEndpoint() { rmSync(endpointFile, { force: true }) },
      sessionTrace,
      childTraces,
      waitForTrace,
      dshLog: () => redactToken(`${stdoutText}${stderrText}`),
      /**
       * Stop `dsh web` and start it again on the same home, workspace, mock model and Viewer stub (a new port and
       * auth cookie; `api` follows them). Sessions persist on disk, as after an app restart. `crash`: it is killed.
       */
      async restart({ crash = false } = {}) {
        if (stopping !== undefined) throw new Error('restart: the runtime was stopped')
        await halt({ crash })
        await launch()
      },
      stop() {
        stopping ??= (async () => {
          await halt()
          process.off('exit', exitHook)
          await mock.stop()
          await viewer.stop()
          for (const v of extraViewers) await v.stop()
          if (process.env.OS_OPTICS_WB_CLEAN === '1') rmSync(root, { recursive: true, force: true })
        })()
        return stopping
      },
    }
    return runtime
  } catch (e) {
    await cleanupPartial()
    e.message = `${e.message}\n(runtime root kept at ${root})`
    throw e
  }
}
