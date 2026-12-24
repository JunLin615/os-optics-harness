// OS Optics Viewer fixture page: the embedded half of the os-optics-kit#143 postMessage bridge (protocol v1).
// Parent origin = location.ancestorOrigins[0] (Chromium). Messages are accepted only when
// event.source === window.parent AND event.origin === that parent origin.
// Like the Kit's embed-bridge.js: a challenge naming this instance is answered with a proof the
// server computes (/api/embed/proof; the secret never reaches the page), then `ready`; a challenge
// naming another instance is ignored; application messages are taken only once authenticated.
(() => {
  'use strict'
  const instanceId = document.querySelector('meta[name="os-optics-instance-id"]').content
  const pageLoadId = Math.random().toString(36).slice(2, 10)
  const ancestorOrigins = Array.from(location.ancestorOrigins || [])
  const framed = window.parent !== window
  const parentOrigin = framed && ancestorOrigins.length > 0 ? ancestorOrigins[0] : null
  const params = new URLSearchParams(location.search)
  // Prototype capabilities (kit#143 still to agree): `context` = every selection echoes context_id;
  // `examples` = the page accepts os-optics.example.show. The server names them (startViewerStub `capabilities`).
  const announced = document.querySelector('meta[name="os-optics-capabilities"]')?.content ?? 'context'
  const capabilities = params.get('capabilities') === 'none' ? [] : announced.split(',').filter(c => /^[a-z][a-z0-9-]{0,31}$/.test(c))
  // Contract C9: the example `os-optics.example.show` (no case) opens, announced in `ready` by a page with `examples`.
  const exampleText = document.querySelector('meta[name="os-optics-example"]')?.content ?? ''
  const example = exampleText === '' ? undefined : JSON.parse(exampleText)
  // The page kind `ready` names (startViewerStub `page`; default 'fixture'): 'live' stands in for the Kit's Live page.
  const pageKind = document.querySelector('meta[name="os-optics-page"]')?.content || 'fixture'
  const readyMessage = () => {
    const ready = { type: 'os-optics.ready', v: 1, instance_id: instanceId, page: pageKind, capabilities }
    if (example !== undefined && capabilities.includes('examples')) ready.example = example
    return ready
  }
  const NONCE = /^[A-Za-z0-9_-]{43,342}$/
  let seq = 0
  let context = null
  let authed = false
  let challengeSeq = 0
  let keepLayout = false
  const held = []
  // C2 scope (a page with the `scope` capability): the focused conversation, and the runs "published" through the
  // test hook as {session, case}, newest last. Own runs are those of the session or its lineage.
  let scope = null
  const published = []
  function scopeState() {
    if (scope === null) return { state: 'off', own: [] }
    const mine = published.filter(r => r.session === scope.session || scope.lineage.includes(r.session))
    return { state: mine.length === 0 ? 'waiting' : 'own', own: mine.map(r => r.case), case: mine.length === 0 ? null : mine[mine.length - 1].case }
  }
  function renderScope() {
    const st = scopeState()
    document.body.dataset.scope = st.state
    document.body.dataset.scopeSession = scope === null ? '' : scope.session
    document.body.dataset.scopeLineage = scope === null ? '' : scope.lineage.join(',')
    document.body.dataset.scopeCase = st.case ?? ''
    if (authed && parentOrigin !== null) {
      window.parent.postMessage({ type: 'os-optics.selection', v: 1, instance_id: instanceId, page: pageKind, scope: st.state, ...(st.case ? { case: st.case } : {}) }, parentOrigin)
    }
  }

  // keepalive + text/plain: a simple request that survives a navigation and needs no preflight.
  function report(entry) {
    const body = JSON.stringify({ ...entry, instanceId, pageLoadId, pageSeq: ++seq, pageOrigin: location.origin })
    try {
      return fetch('/report', { method: 'POST', headers: { 'content-type': 'text/plain' }, body, keepalive: true }).catch(() => {})
    } catch { /* reporting must never break the page */ }
  }

  const $ = id => document.getElementById(id)
  $('parent-origin').textContent = parentOrigin ?? '(none)'

  const isFiniteNumber = v => typeof v === 'number' && Number.isFinite(v)
  const optionalString = v => v === undefined || (typeof v === 'string' && v !== '' && v.length <= 300)
  const optionalLineage = v => v === undefined || (Array.isArray(v) && v.length <= 8 && v.every(x => optionalString(x) && x !== undefined))
  function validate(data) {
    if (data === null || typeof data !== 'object' || Array.isArray(data)) return { ok: false, reason: 'not-an-object' }
    if (data.v !== 1) return { ok: false, reason: 'bad-version' }
    switch (data.type) {
      case 'os-optics.auth.challenge':
        return typeof data.nonce === 'string' && NONCE.test(data.nonce) && typeof data.instance_id === 'string' ? { ok: true } : { ok: false, reason: 'invalid-challenge' }
      case 'os-optics.select':
        return ['node_id', 'branch', 'context', 'session'].every(k => optionalString(data[k])) && optionalLineage(data.lineage)
          && (data.lineage === undefined || data.session !== undefined)
          && (data.node_id ?? data.branch ?? data.context ?? data.session) !== undefined
          ? { ok: true }
          : { ok: false, reason: 'invalid-select' }
      case 'os-optics.insets':
        return ['left', 'top', 'right', 'bottom'].every(k => isFiniteNumber(data[k])) ? { ok: true } : { ok: false, reason: 'invalid-insets' }
      case 'os-optics.theme':
        return data.theme === 'light' || data.theme === 'dark' ? { ok: true } : { ok: false, reason: 'invalid-theme' }
      case 'os-optics.locale':
        // os-optics-kit#163: the Viewer UI language.
        return data.locale === 'en' || data.locale === 'zh-CN' ? { ok: true } : { ok: false, reason: 'invalid-locale' }
      case 'os-optics.layout':
        // Contract C4: only a page that announced `layout` takes it (the Kit's Live page).
        return capabilities.includes('layout') && (data.layout === 'workspace' || data.layout === 'presentation') ? { ok: true } : { ok: false, reason: 'invalid-layout' }
      case 'os-optics.example.show':
        // Proposed (not yet in the Kit): show a bundled example; only for a page that announced `examples`.
        return capabilities.includes('examples') && optionalString(data.case) ? { ok: true } : { ok: false, reason: 'invalid-example' }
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
    if (data.type === 'os-optics.auth.challenge') { onChallenge(data); return }
    if (!authed) {
      report({ kind: 'rejected', origin: event.origin, reason: 'unauthenticated', message: safeClone(data) }); return
    }
    if (data.type === 'os-optics.select') {
      if (data.node_id !== undefined) {
        $('selected').textContent = data.node_id
        window.parent.postMessage(selectionReply(data.node_id, context), parentOrigin)
      }
      if (data.branch !== undefined || data.context !== undefined) document.body.dataset.selectContext = [data.context, data.branch].filter(Boolean).join(' · ')
      // C2 scope, like the Kit's Live page: only a page that announced `scope` takes the conversation
      if (data.session !== undefined && capabilities.includes('scope')) {
        scope = { session: data.session, lineage: data.lineage ?? [] }
        renderScope()
      }
    } else if (data.type === 'os-optics.context') {
      context = data
      $('context').textContent = [data.session_id, data.workspace_name, data.branch].filter(Boolean).join(' · ')
    } else if (data.type === 'os-optics.insets') {
      $('insets').textContent = `${data.left},${data.top},${data.right},${data.bottom}`
    } else if (data.type === 'os-optics.theme') {
      $('theme').textContent = data.theme
      document.body.dataset.theme = data.theme
    } else if (data.type === 'os-optics.locale') {
      $('locale').textContent = data.locale
      document.body.dataset.locale = data.locale
    } else if (data.type === 'os-optics.layout') {
      // `keepLayout(true)`: like an older Kit or one keeping its own choice, the page takes the message but keeps its layout.
      if (!keepLayout) {
        $('layout').textContent = data.layout
        document.body.dataset.layout = data.layout
      }
    } else if (data.type === 'os-optics.example.show') {
      document.body.dataset.example = data.case ?? example?.name ?? 'default'
    }
    report({ kind: 'received', origin: event.origin, message: safeClone(data) })
  })

  // Answer a challenge for this instance: the server signs it, the page only relays the proof.
  function onChallenge(data) {
    if (data.instance_id !== instanceId) {
      report({ kind: 'challenge-ignored', reason: 'other-instance', named: data.instance_id }); return
    }
    authed = false
    const mine = ++challengeSeq
    const query = new URLSearchParams({ nonce: data.nonce, instance_id: instanceId })
    fetch(`/api/embed/proof?${query}`, { cache: 'no-store', redirect: 'error' })
      .then(r => (r.ok ? r.json() : null))
      .then(p => {
        if (p === null || mine !== challengeSeq || p.nonce !== data.nonce) return
        if (window.__osViewerStubHoldProof === true) { report({ kind: 'proof-held' }); return }
        window.parent.postMessage({ type: 'os-optics.auth.proof', v: 1, nonce: p.nonce, instance_id: p.instance_id, proof: p.proof }, parentOrigin)
        authed = true
        window.parent.postMessage(readyMessage(), parentOrigin)
        report({ kind: 'ready-posted', targetOrigin: parentOrigin })
      })
      .catch(() => report({ kind: 'proof-failed' }))
  }

  function selectionReply(nodeId, ctx, bare = false) {
    const reply = { type: 'os-optics.selection', v: 1, instance_id: instanceId, node_id: nodeId }
    if (!bare && capabilities.includes('context') && ctx !== null) reply.context_id = ctx.context_id
    return reply
  }

  // Test hook for delayed replies: `hold` builds a selection reply for the context
  // the Viewer has now; `release` posts it later, after the focus has moved on.
  window.__osViewerStub = Object.freeze({
    context: () => (context === null ? null : { ...context }),
    // C2: a run that recorded `session` arrives in design case `caseKey` (as `live run --session` would publish one).
    publish: (session, caseKey) => { published.push({ session, case: caseKey }); renderScope(); return scopeState() },
    scope: () => ({ ...(scope ?? { session: null, lineage: [] }), ...scopeState() }),
    authenticated: () => authed,
    hold: (nodeId, bare = false) => { held.push(selectionReply(nodeId, context, bare)); return held.length - 1 },
    release: (index) => {
      const message = held[index]
      if (message === undefined || parentOrigin === null) return false
      window.parent.postMessage(message, parentOrigin)
      report({ kind: 'released', message })
      return true
    },
    // Contract C4: keep the page's own layout whatever the host posts (true), or take it again (false).
    keepLayout: (keep) => { keepLayout = keep === true; return keepLayout },
    // A later `ready` of this document (as after a renewed authentication), naming the layout it shows, as the Kit does.
    announce: () => {
      if (!authed || parentOrigin === null) return false
      const ready = readyMessage()
      const shown = document.body.dataset.layout
      if (capabilities.includes('layout') && (shown === 'workspace' || shown === 'presentation')) ready.layout = shown
      window.parent.postMessage(ready, parentOrigin)
      report({ kind: 'ready-posted', targetOrigin: parentOrigin, layout: ready.layout ?? null })
      return true
    },
    // Contract C8: ask the host to save a file (`file`: { filename, mime, data (base64) }), as the Kit's Live page does;
    // `instance` false leaves out instance_id (allowed), a string names another one.
    download: (file, instance = true) => {
      if (parentOrigin === null) return false
      const message = { type: 'os-optics.download', v: 1, filename: file.filename, mime: file.mime, data: file.data }
      if (instance === true) message.instance_id = instanceId
      else if (typeof instance === 'string') message.instance_id = instance
      window.parent.postMessage(message, parentOrigin)
      report({ kind: 'download-posted', filename: file.filename, bytes: file.data.length })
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

  if (parentOrigin === null) report({ kind: 'ready-skipped', reason: framed ? 'no-ancestor-origin' : 'not-framed' })

  // `?probe=navigate&to=<url>&via=location|meta|anchor`: once announced, the
  // Viewer itself tries to navigate its own frame to another destination.
  if (params.get('probe') === 'navigate' && parentOrigin !== null) {
    const to = params.get('to') ?? ''
    const via = params.get('via') ?? 'location'
    setTimeout(async () => {
      // The report first: a frame that is removed for leaving can take a request on its way with it.
      await report({ kind: 'navigate-attempt', via, to })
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
