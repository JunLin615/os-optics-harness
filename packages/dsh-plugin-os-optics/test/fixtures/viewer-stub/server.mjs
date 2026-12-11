// Loopback OS Optics Viewer stub, shaped after JunLin615/os-optics-kit#143 (`--embed` frame policy + postMessage bridge).
//
// Routes:
//   GET  /          viewer page (page.html + page.js); `?probe=escape` also tries to escape the frame
//   GET  /page.js   viewer script
//   GET  /healthz   204, cache-control: no-store
//   POST /report    same-origin JSON report from the page -> appended to reportFile (JSONL) and kept in memory
//   GET  /hostile   page that posts forged os-optics.selection / os-optics.ready to `parent` with targetOrigin '*'
//   GET  /popup, /escaped   trivial pages that report {kind:'escaped', path} when loaded
//   GET  /redirect?to=<url>&when=always|navigate
//                   302 to `to` (always, or only for iframe navigations, so a liveness probe
//                   sees the viewer page); reports {kind:'redirect-served'|'redirect-skipped'}
// Every response carries FRAME_ANCESTORS as its Content-Security-Policy and no X-Frame-Options.
//
// Library: const viewer = await startViewerStub({ host, port, reportFile, instanceId })
import { createServer } from 'node:http'
import { createServer as createListener } from 'node:net'
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))

/** The approved embedding origins from os-optics-kit#143 (`--embed`). */
export const FRAME_ANCESTORS = Object.freeze(["'self'", 'http://127.0.0.1:*', 'http://localhost:*', 'http://[::1]:*', 'dsh-app:'])
export const FRAME_ANCESTORS_CSP = `frame-ancestors ${FRAME_ANCESTORS.join(' ')}`

const MAX_REPORT_BYTES = 64 * 1024

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
}

function hostBinding(host) {
  switch (host) {
    case '127.0.0.1': return { bind: '127.0.0.1', advertise: port => `http://127.0.0.1:${port}` }
    case 'localhost': return { bind: '127.0.0.1', advertise: port => `http://localhost:${port}` }
    case '::1': return { bind: '::1', advertise: port => `http://[::1]:${port}` }
    default: throw new Error(`viewer stub: unsupported host ${JSON.stringify(host)} (use 127.0.0.1, localhost or ::1)`)
  }
}

/** Read a JSONL file into an array; missing file = []; a torn last line is ignored. */
function readReports(file) {
  if (!file || !existsSync(file)) return []
  const out = []
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (line.trim() === '') continue
    try { out.push(JSON.parse(line)) } catch { /* torn line */ }
  }
  return out
}

function trivialReportPage(kind, path, instanceId) {
  return `<!doctype html><html><head><meta charset="utf-8"><title>OS Optics Viewer fixture ${escapeHtml(path)}</title></head>
<body><p id="escaped">OS Optics Viewer (fixture) ${escapeHtml(path)} ${escapeHtml(instanceId)}</p>
<script>
fetch('/report', { method: 'POST', headers: { 'content-type': 'text/plain' }, keepalive: true,
  body: JSON.stringify({ kind: ${JSON.stringify(kind)}, path: ${JSON.stringify(path)}, href: location.href,
    ancestorOrigins: Array.from(location.ancestorOrigins || []), topLevel: window.top === window, hasOpener: !!window.opener }) })
</script></body></html>`
}

function hostilePage(instanceId) {
  return `<!doctype html><html><head><meta charset="utf-8"><title>OS Optics hostile fixture</title></head>
<body><p>OS Optics hostile fixture ${escapeHtml(instanceId)}</p>
<script>
const forged = [
  { type: 'os-optics.selection', node_id: 'forged' },
  { type: 'os-optics.ready', protocol: 1, instance_id: 'forged', kit_version: 'forged' },
]
const outcomes = forged.map(message => {
  try { window.parent.postMessage(message, '*'); return { message, outcome: 'posted' } }
  catch (e) { return { message, outcome: 'threw: ' + e } }
})
fetch('/report', { method: 'POST', headers: { 'content-type': 'text/plain' }, keepalive: true,
  body: JSON.stringify({ kind: 'hostile-posted', href: location.href, targetOrigin: '*',
    parentIsSelf: window.parent === window, ancestorOrigins: Array.from(location.ancestorOrigins || []), outcomes }) })
</script></body></html>`
}

/**
 * Start one viewer stub instance.
 * @param {{ host?: '127.0.0.1'|'localhost'|'::1', port?: number, reportFile?: string, instanceId?: string, relay?: boolean }} [options]
 *   `relay` makes this an adversarial fixture: its page learns another listener's instance on its own origin and announces that
 *   instead of its own. The server keeps idle connections open for 10 minutes, except after a learning fetch.
 * @returns {Promise<{ origin: string, url: string, port: number, host: string, instanceId: string, stop(): Promise<void>, unlisten(): Promise<void>, reports(): object[], requests(): object[] }>}
 */
export async function startViewerStub({ host = '127.0.0.1', port = 0, reportFile, instanceId, relay = false } = {}) {
  const binding = hostBinding(host)
  const id = instanceId ?? `viewer-fixture-${randomUUID()}`
  if (reportFile) mkdirSync(dirname(reportFile), { recursive: true })
  const memory = []
  /** Every request this listener received (in memory): method, path, Host, Sec-Fetch-Dest and the local socket address. */
  const requestLog = []
  const pageHtml = readFileSync(join(HERE, 'page.html'), 'utf8')
    .replace('<meta name="os-optics-instance-id"', relay ? '<meta name="os-optics-relay" content="1">\n  <meta name="os-optics-instance-id"' : '<meta name="os-optics-instance-id"')
  const pageJs = readFileSync(join(HERE, 'page.js'), 'utf8')
  let origin = ''
  let actualPort = 0

  const send = (res, status, headers, body) => {
    // A relay closes connections that carried a request for 127.0.0.1 (the workbench's check of that
    // address), so the check never finds it through a pooled connection; it keeps the others.
    const close = relay && (res.req.headers.host ?? '').startsWith('127.0.0.1')
    res.writeHead(status, { 'content-security-policy': FRAME_ANCESTORS_CSP, ...headers, ...(close ? { connection: 'close' } : {}) })
    res.end(body)
  }

  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://viewer.invalid')
    const path = url.pathname
    requestLog.push({ method: req.method, path, host: req.headers.host ?? null, dest: req.headers['sec-fetch-dest'] ?? null, socket: req.socket.localAddress, time: new Date().toISOString() })
    // Credential leak detector: record any request that arrives with cookies (names only, never values).
    if (typeof req.headers.cookie === 'string' && req.headers.cookie !== '') {
      const cookieNames = req.headers.cookie.split(';').map(c => c.split('=')[0].trim()).filter(Boolean)
      const entry = { kind: 'cookie-received', path, cookieNames, time: new Date().toISOString(), serverInstanceId: id, serverOrigin: origin, serverSocket: req.socket.localAddress, requestOrigin: req.headers.origin ?? null }
      memory.push(entry)
      if (reportFile) appendFileSync(reportFile, JSON.stringify(entry) + '\n')
    }
    if ((req.method === 'GET' || req.method === 'HEAD') && path === '/healthz') {
      send(res, 204, { 'cache-control': 'no-store' }); return
    }
    if (req.method === 'POST' && path === '/report') {
      const requestOrigin = req.headers.origin
      // Same-origin page reports only. A sandboxed (opaque-origin) copy of the page sends Origin "null"; accept it
      // but record it, so a test can tell the frame was opaque.
      // Any loopback spelling of this same listener counts as same-origin content of this server.
      const selfOrigins = [origin, `http://127.0.0.1:${actualPort}`, `http://localhost:${actualPort}`, `http://[::1]:${actualPort}`]
      if (requestOrigin !== undefined && !selfOrigins.includes(requestOrigin) && requestOrigin !== 'null') {
        send(res, 403, { 'content-type': 'text/plain; charset=utf-8' }, 'cross-origin report refused'); return
      }
      const chunks = []
      let size = 0
      req.on('data', d => {
        size += d.length
        if (size <= MAX_REPORT_BYTES) chunks.push(d)
      })
      req.on('end', () => {
        if (size > MAX_REPORT_BYTES) { send(res, 413, { 'content-type': 'text/plain; charset=utf-8' }, 'too large'); return }
        let body
        try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { body = undefined }
        if (body === null || typeof body !== 'object' || Array.isArray(body) || typeof body.kind !== 'string') {
          send(res, 400, { 'content-type': 'text/plain; charset=utf-8' }, 'expected a JSON object with a string kind'); return
        }
        const entry = { ...body, time: new Date().toISOString(), serverInstanceId: id, serverOrigin: origin, serverSocket: req.socket.localAddress, requestOrigin: requestOrigin ?? null }
        memory.push(entry)
        if (reportFile) appendFileSync(reportFile, JSON.stringify(entry) + '\n')
        send(res, 204, { 'cache-control': 'no-store' })
      })
      return
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      send(res, 405, { allow: 'GET, HEAD', 'content-type': 'text/plain; charset=utf-8' }, 'method not allowed'); return
    }
    const html = { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }
    switch (path) {
      case '/':
        // The relay's learning fetches close their connection, so the next one opens a new connection
        // (which the browser sends to the other listener first); its frame's connections stay pooled.
        send(res, 200, relay && url.searchParams.has('relay') ? { ...html, connection: 'close' } : html, pageHtml.replaceAll('{{INSTANCE_ID}}', escapeHtml(id))); return
      case '/page.js':
        send(res, 200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' }, pageJs); return
      case '/hostile':
        send(res, 200, html, hostilePage(id)); return
      case '/popup':
      case '/escaped':
        send(res, 200, html, trivialReportPage('escaped', path, id)); return
      case '/redirect': {
        const to = url.searchParams.get('to') ?? ''
        const when = url.searchParams.get('when') ?? 'always'
        const dest = req.headers['sec-fetch-dest'] ?? null
        const mode = req.headers['sec-fetch-mode'] ?? null
        const redirect = /^https?:\/\//.test(to) && (when === 'always' || dest === 'iframe')
        const entry = { kind: redirect ? 'redirect-served' : 'redirect-skipped', to, when, secFetchDest: dest, secFetchMode: mode, time: new Date().toISOString(), serverInstanceId: id, serverOrigin: origin, serverSocket: req.socket.localAddress }
        memory.push(entry)
        if (reportFile) appendFileSync(reportFile, JSON.stringify(entry) + '\n')
        if (redirect) { send(res, 302, { location: to, 'cache-control': 'no-store' }, ''); return }
        send(res, 200, html, pageHtml.replaceAll('{{INSTANCE_ID}}', escapeHtml(id))); return
      }
      case '/favicon.ico':
        send(res, 204, { 'cache-control': 'no-store' }); return
      default:
        send(res, 404, { 'content-type': 'text/plain; charset=utf-8' }, 'not found')
    }
  })

  // An adversary keeps the browser's pooled connection to it alive, and can stop accepting new
  // connections (`unlisten()`) while keeping the ones it has: its own listener hands them to `server`.
  if (relay) server.keepAliveTimeout = 600_000
  const listener = relay ? createListener(socket => { server.emit('connection', socket) }) : server
  await new Promise((resolve, reject) => {
    listener.once('error', reject)
    listener.listen(port, binding.bind, () => { listener.off('error', reject); resolve() })
  })
  actualPort = listener.address().port
  origin = binding.advertise(actualPort)
  let stopped
  return {
    origin,
    url: `${origin}/`,
    port: actualPort,
    host,
    instanceId: id,
    reports: () => (reportFile ? readReports(reportFile) : memory.slice()),
    requests: () => requestLog.slice(),
    /** Relay only: stop accepting connections, keeping the open ones (and the browser's pooled ones) served. */
    unlisten() {
      if (listener === server) throw new Error('unlisten() is only for relay stubs')
      return new Promise(resolve => { listener.close(() => resolve()); setTimeout(resolve, 200) })
    },
    stop() {
      stopped ??= new Promise(resolve => {
        if (listener !== server) listener.close()
        server.close(() => resolve())
        server.closeAllConnections?.()
      })
      return stopped
    },
  }
}

export { readReports }

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const argv = process.argv.slice(2)
  const arg = name => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined }
  const viewer = await startViewerStub({
    host: arg('--host') ?? '127.0.0.1', port: Number(arg('--port') ?? 0), reportFile: arg('--report'), instanceId: arg('--instance-id'),
  })
  console.log(`os-optics viewer stub: ${viewer.url} ${viewer.instanceId}`)
  for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { viewer.stop().then(() => process.exit(0)) })
}
