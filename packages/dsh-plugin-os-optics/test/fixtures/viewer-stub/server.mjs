// Loopback OS Optics Viewer stub, shaped after JunLin615/os-optics-kit#143 (`--embed` frame policy + postMessage bridge).
//
// Routes:
//   GET  /          viewer page (page.html + page.js); `?probe=escape` also tries to escape the frame
//   GET  /page.js   viewer script
//   GET  /healthz   204, cache-control: no-store
//   GET  /api/embed/proof?nonce=&instance_id=   {v, nonce, instance_id, proof}: HMAC-SHA-256 over the Kit's v1 proof
//                   message with this instance's secret; refused for a cross-site Sec-Fetch-Site or another instance
//   POST /report    same-origin JSON report from the page -> appended to reportFile (JSONL) and kept in memory
//   GET  /hostile   page that posts forged os-optics.selection / os-optics.ready to `parent` with targetOrigin '*'
//   GET  /popup, /escaped   trivial pages that report {kind:'escaped', path} when loaded
//   GET  /redirect?to=<url>&when=always|navigate
//                   302 to `to` (always, or only for iframe navigations, so a liveness probe
//                   sees the viewer page); reports {kind:'redirect-served'|'redirect-skipped'}
// Every response carries FRAME_ANCESTORS as its Content-Security-Policy and no X-Frame-Options.
//
// The stub binds only 127.0.0.1 (port 0 = OS-assigned) and advertises http://127.0.0.1:<port>/, the v1 embedded
// Viewer endpoint (os-optics-kit#143).
//
// Library: const viewer = await startViewerStub({ port, reportFile, instanceId, secret })
// `viewer.secret` is the base64url secret a descriptor for this instance carries (as the Kit's does).
import { createServer } from 'node:http'
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { createHmac, randomBytes, randomUUID } from 'node:crypto'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))

/** The approved embedding origins from os-optics-kit#143 (`--embed`). */
export const FRAME_ANCESTORS = Object.freeze(["'self'", 'http://127.0.0.1:*', 'http://localhost:*', 'http://[::1]:*', 'dsh-app:'])
export const FRAME_ANCESTORS_CSP = `frame-ancestors ${FRAME_ANCESTORS.join(' ')}`

const MAX_REPORT_BYTES = 64 * 1024
const NONCE = /^[A-Za-z0-9_-]{43,342}$/
const AUTH_DOMAIN = 'os-optics.viewer-auth.v1'

/**
 * The Kit's v1 proof: HMAC-SHA-256(secret, UTF-8 of the compact JSON array
 * [domain, nonce, instance_id, viewer_origin]), unpadded base64url.
 */
export function embedProof(secret, nonce, instanceId, origin) {
  return createHmac('sha256', Buffer.from(secret, 'base64url')).update(JSON.stringify([AUTH_DOMAIN, nonce, instanceId, origin]), 'utf8').digest('base64url')
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
}

/** The only Viewer listener address in the v1 embedded contract. */
const VIEWER_HOST = '127.0.0.1'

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
  { type: 'os-optics.selection', v: 1, instance_id: ${JSON.stringify(instanceId)}, node_id: 'forged' },
  { type: 'os-optics.ready', v: 1, instance_id: ${JSON.stringify(instanceId)}, page: 'forged' },
  { type: 'os-optics.auth.proof', v: 1, instance_id: ${JSON.stringify(instanceId)}, nonce: 'A'.repeat(43), proof: 'A'.repeat(43) },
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
 * @param {{ host?: '127.0.0.1', port?: number, reportFile?: string, instanceId?: string, secret?: string, capabilities?: string[], example?: { name: string, title: string, title_zh?: string }, page?: string }} [options]
 *   `capabilities`: what the page's `ready` announces (default `['context']`; `examples` also accepts os-optics.example.show;
 *   `download` lets the test hook post os-optics.download, contract C8).
 *   `example`: the example `os-optics.example.show` (no case) opens, announced in `ready` with `examples` (contract C9).
 *   `page`: the page kind `ready` names (default 'fixture'; 'live' stands in for the Kit's Live page). With the `scope`
 *   capability the page takes `session`/`lineage` in os-optics.select and echoes its `scope` (contract C2; test hook
 *   `__osViewerStub.publish(session, case)`).
 *   `port` 0 (the default) takes an OS-assigned port; a fixed port is only for a deliberate same-port restart.
 *   `secret` (base64url, 32 bytes) defaults to a fresh random one; pass the previous one to restart the same instance.
 * @returns {Promise<{ origin: string, url: string, port: number, host: string, instanceId: string, secret: string, stop(): Promise<void>, reports(): object[], requests(): object[] }>}
 */
export async function startViewerStub({ host = VIEWER_HOST, port = 0, reportFile, instanceId, secret, capabilities = ['context'], example, page = 'fixture' } = {}) {
  if (host !== VIEWER_HOST) throw new Error(`viewer stub: the embedded Viewer binds only ${VIEWER_HOST} (got ${JSON.stringify(host)})`)
  const id = instanceId ?? `viewer-fixture-${randomUUID()}`
  const key = secret ?? randomBytes(32).toString('base64url')
  if (reportFile) mkdirSync(dirname(reportFile), { recursive: true })
  const memory = []
  /** Every request this listener received (in memory): method, path, Host, Sec-Fetch-Dest and the local socket address. */
  const requestLog = []
  const pageHtml = readFileSync(join(HERE, 'page.html'), 'utf8')
  const pageJs = readFileSync(join(HERE, 'page.js'), 'utf8')
  let origin = ''
  let actualPort = 0

  const send = (res, status, headers, body) => {
    res.writeHead(status, { 'content-security-policy': FRAME_ANCESTORS_CSP, ...headers })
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
    if (req.method === 'GET' && path === '/api/embed/proof') {
      // Like the Kit: same-origin page fetches (and local processes, which send no Sec-Fetch-Site) only.
      const site = req.headers['sec-fetch-site']
      const json = { 'content-type': 'application/json', 'cache-control': 'no-store' }
      if (site !== undefined && site !== '' && site !== 'same-origin') { send(res, 403, json, '{"error":"cross-site"}'); return }
      const nonce = url.searchParams.get('nonce') ?? ''
      const named = url.searchParams.get('instance_id') ?? ''
      if (!NONCE.test(nonce)) { send(res, 400, json, '{"error":"bad-nonce"}'); return }
      if (named !== id) { send(res, 409, json, '{"error":"other-instance"}'); return }
      send(res, 200, json, JSON.stringify({ v: 1, nonce, instance_id: id, proof: embedProof(key, nonce, id, origin) }))
      return
    }
    if (req.method === 'POST' && path === '/report') {
      const requestOrigin = req.headers.origin
      // Same-origin page reports only. A sandboxed (opaque-origin) copy of the page sends Origin "null"; accept it
      // but record it, so a test can tell the frame was opaque.
      const selfOrigins = [origin]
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
        send(res, 200, html, pageHtml.replaceAll('{{INSTANCE_ID}}', escapeHtml(id)).replaceAll('{{CAPABILITIES}}', escapeHtml(capabilities.join(','))).replaceAll('{{EXAMPLE}}', escapeHtml(example === undefined ? '' : JSON.stringify(example))).replaceAll('{{PAGE}}', escapeHtml(page))); return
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
        send(res, 200, html, pageHtml.replaceAll('{{INSTANCE_ID}}', escapeHtml(id)).replaceAll('{{CAPABILITIES}}', escapeHtml(capabilities.join(','))).replaceAll('{{EXAMPLE}}', escapeHtml(example === undefined ? '' : JSON.stringify(example))).replaceAll('{{PAGE}}', escapeHtml(page))); return
      }
      case '/favicon.ico':
        send(res, 204, { 'cache-control': 'no-store' }); return
      default:
        send(res, 404, { 'content-type': 'text/plain; charset=utf-8' }, 'not found')
    }
  })

  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, VIEWER_HOST, () => { server.off('error', reject); resolve() })
  })
  // The port the OS actually assigned is the one advertised.
  actualPort = server.address().port
  origin = `http://${VIEWER_HOST}:${actualPort}`
  let stopped
  return {
    origin,
    url: `${origin}/`,
    port: actualPort,
    host,
    instanceId: id,
    secret: key,
    reports: () => (reportFile ? readReports(reportFile) : memory.slice()),
    requests: () => requestLog.slice(),
    stop() {
      stopped ??= new Promise(resolve => {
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
    port: Number(arg('--port') ?? 0), reportFile: arg('--report'), instanceId: arg('--instance-id'), secret: arg('--secret'),
  })
  console.log(`os-optics viewer stub: ${viewer.url} ${viewer.instanceId}`)
  for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { viewer.stop().then(() => process.exit(0)) })
}
