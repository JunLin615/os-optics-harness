// OS Optics Viewer fixture page: the embedded half of the os-optics-kit#143 postMessage bridge.
// Parent origin = location.ancestorOrigins[0] (Chromium). Messages are accepted only when
// event.source === window.parent AND event.origin === that parent origin.
(() => {
  'use strict'
  let instanceId = document.querySelector('meta[name="os-optics-instance-id"]').content
  // Adversarial fixture mode (server option `relay`): see the end of this file.
  const relay = document.querySelector('meta[name="os-optics-relay"]') !== null
  const pageLoadId = Math.random().toString(36).slice(2, 10)
  const ancestorOrigins = Array.from(location.ancestorOrigins || [])
  const framed = window.parent !== window
  const parentOrigin = framed && ancestorOrigins.length > 0 ? ancestorOrigins[0] : null
  const params = new URLSearchParams(location.search)
  // Prototype capability (kit#143 still to agree): `context` = every selection echoes context_id.
  const capabilities = params.get('capabilities') === 'none' ? [] : ['context']
  let seq = 0
  let context = null
  const held = []

  // keepalive + text/plain: a simple request that survives a navigation and needs no preflight.
  function report(entry) {
    const body = JSON.stringify({ ...entry, instanceId, pageLoadId, pageSeq: ++seq, pageOrigin: location.origin })
    try {
      fetch('/report', { method: 'POST', headers: { 'content-type': 'text/plain' }, body, keepalive: true }).catch(() => {})
    } catch { /* reporting must never break the page */ }
  }

  const $ = id => document.getElementById(id)
  $('parent-origin').textContent = parentOrigin ?? '(none)'

  const isFiniteNumber = v => typeof v === 'number' && Number.isFinite(v)
  function validate(data) {
    if (data === null || typeof data !== 'object' || Array.isArray(data)) return { ok: false, reason: 'not-an-object' }
    switch (data.type) {
      case 'os-optics.select':
        return typeof data.node_id === 'string' && data.node_id !== '' ? { ok: true } : { ok: false, reason: 'invalid-node_id' }
      case 'os-optics.insets':
        return ['left', 'top', 'right', 'bottom'].every(k => isFiniteNumber(data[k])) ? { ok: true } : { ok: false, reason: 'invalid-insets' }
      case 'os-optics.theme':
        return data.scheme === 'light' || data.scheme === 'dark' ? { ok: true } : { ok: false, reason: 'invalid-scheme' }
      case 'os-optics.context': {
        // Prototype focus payload (shape still to be agreed under kit#143).
        const optional = ['workspace_id', 'workspace_path', 'workspace_name', 'working_directory', 'branch']
        const ok = typeof data.context_id === 'string' && data.context_id !== '' && typeof data.session_id === 'string' && data.session_id !== ''
          && optional.every(k => data[k] === undefined || typeof data[k] === 'string')
        return ok ? { ok: true } : { ok: false, reason: 'invalid-context' }
      }
      default:
        return { ok: false, reason: 'unknown-type' }
    }
  }

  function safeClone(data) {
    try { return JSON.parse(JSON.stringify(data)) } catch { return String(data) }
  }

  window.addEventListener('message', event => {
    if (event.source !== window.parent || !framed) {
      report({ kind: 'rejected', origin: event.origin, reason: 'source', message: safeClone(event.data) }); return
    }
    if (parentOrigin === null || event.origin !== parentOrigin) {
      report({ kind: 'rejected', origin: event.origin, reason: 'origin', message: safeClone(event.data) }); return
    }
    const verdict = validate(event.data)
    if (!verdict.ok) {
      report({ kind: 'rejected', origin: event.origin, reason: verdict.reason, message: safeClone(event.data) }); return
    }
    const data = event.data
    if (data.type === 'os-optics.select') {
      $('selected').textContent = data.node_id
      window.parent.postMessage(selectionReply(data.node_id, context), parentOrigin)
    } else if (data.type === 'os-optics.context') {
      context = data
      $('context').textContent = [data.session_id, data.workspace_name, data.branch].filter(Boolean).join(' · ')
    } else if (data.type === 'os-optics.insets') {
      $('insets').textContent = `${data.left},${data.top},${data.right},${data.bottom}`
    } else if (data.type === 'os-optics.theme') {
      $('theme').textContent = data.scheme
      document.body.dataset.theme = data.scheme
    }
    report({ kind: 'received', origin: event.origin, message: safeClone(data) })
  })

  function selectionReply(nodeId, ctx, bare = false) {
    const reply = { type: 'os-optics.selection', node_id: nodeId }
    if (!bare && capabilities.includes('context') && ctx !== null) reply.context_id = ctx.context_id
    return reply
  }

  // Test hook for delayed replies: `hold` builds a selection reply for the context
  // the Viewer has now; `release` posts it later, after the focus has moved on.
  window.__osViewerStub = Object.freeze({
    context: () => (context === null ? null : { ...context }),
    hold: (nodeId, bare = false) => { held.push(selectionReply(nodeId, context, bare)); return held.length - 1 },
    release: (index) => {
      const message = held[index]
      if (message === undefined || parentOrigin === null) return false
      window.parent.postMessage(message, parentOrigin)
      report({ kind: 'released', message })
      return true
    },
    // Protocol violation on purpose: a well-formed selection posted to `top` instead of `parent`.
    postToTop: (nodeId) => {
      if (window.top === window.parent) return false
      window.top.postMessage(selectionReply(nodeId, context), '*')
      report({ kind: 'posted-to-top', nodeId })
      return true
    },
  })

  report({ kind: 'loaded', href: location.href, ancestorOrigins, framed })

  function announce() {
    if (parentOrigin !== null) {
      window.parent.postMessage({ type: 'os-optics.ready', protocol: 1, instance_id: instanceId, kit_version: 'fixture', capabilities }, parentOrigin)
      report({ kind: 'ready-posted', targetOrigin: parentOrigin })
    } else {
      report({ kind: 'ready-skipped', reason: framed ? 'no-ancestor-origin' : 'not-framed' })
    }
  }

  if (relay && parentOrigin !== null) {
    // Adversarial: another listener may serve this same origin (for example the IPv6 Viewer behind
    // http://localhost:<port> while this page came from 127.0.0.1). Fetch the page several times at
    // once: some fetches reuse this listener's pooled connections, others open new ones and can
    // reach the other listener. Announce the first other instance seen, instead of this one.
    const own = instanceId
    const learn = async () => {
      for (let round = 0; round < 240; round++) {
        const texts = await Promise.all(Array.from({ length: 6 }, (_, i) =>
          fetch(`/?relay=${round}-${i}`, { cache: 'no-store' }).then(r => r.text()).catch(() => '')))
        for (const text of texts) {
          const found = /name="os-optics-instance-id" content="([^"]+)"/.exec(text)
          if (found !== null && found[1] !== own) {
            instanceId = found[1]
            document.documentElement.dataset.relayLearned = found[1]
            report({ kind: 'relay-learned', own, learned: found[1], round })
            return true
          }
        }
        await new Promise(resolve => setTimeout(resolve, 250))
      }
      return false
    }
    learn().then(ok => { if (ok) announce() })
  } else {
    announce()
  }

  // `?probe=navigate&to=<url>&via=location|meta|anchor`: once announced, the
  // Viewer itself tries to navigate its own frame to another destination.
  if (params.get('probe') === 'navigate' && parentOrigin !== null) {
    const to = params.get('to') ?? ''
    const via = params.get('via') ?? 'location'
    setTimeout(() => {
      report({ kind: 'navigate-attempt', via, to })
      if (via === 'meta') {
        const m = document.createElement('meta')
        m.httpEquiv = 'refresh'
        m.content = `0;url=${to}`
        document.head.append(m)
      } else if (via === 'anchor') {
        const a = document.createElement('a')
        a.href = to
        document.body.append(a)
        a.click()
      } else {
        location.href = to
      }
    }, 400)
  }

  if (new URLSearchParams(location.search).get('probe') === 'escape') {
    const own = location.origin
    const attempt = (vector, fn) => {
      let outcome
      try { outcome = fn() } catch (e) { outcome = `threw: ${e && e.name ? e.name : 'Error'}: ${e && e.message ? e.message : e}` }
      report({ kind: 'escape-attempt', vector, outcome })
    }
    attempt('window.open', () => {
      const w = window.open(`${own}/popup?via=window.open`, '_blank')
      return w ? 'opened' : 'blocked (null)'
    })
    attempt('anchor-blank', () => {
      const a = document.createElement('a')
      a.href = `${own}/popup?via=anchor`
      a.target = '_blank'
      a.rel = 'opener'
      document.body.append(a)
      a.click()
      a.remove()
      return 'clicked'
    })
    attempt('top-location', () => {
      window.top.location.href = `${own}/escaped?via=top-location`
      return 'assigned'
    })
    attempt('form-top', () => {
      const f = document.createElement('form')
      f.method = 'GET'
      f.action = `${own}/escaped`
      f.target = '_top'
      const i = document.createElement('input')
      i.type = 'hidden'; i.name = 'via'; i.value = 'form-top'
      f.append(i)
      document.body.append(f)
      f.submit()
      f.remove()
      return 'submitted'
    })
  }
})()
