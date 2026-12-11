// Test-only preload (`node --import`): records every outbound socket connect, DNS
// lookup and fetch made by the runtime process to $OSO_NETLOG as JSON lines, so a
// test can assert that a fixture run reached nothing but its loopback stub. It
// observes only; it never blocks or rewrites a call.

import fs from 'node:fs'
import net from 'node:net'
import dns from 'node:dns'

const file = process.env.OSO_NETLOG
if (file) {
  const log = (entry) => {
    try { fs.appendFileSync(file, `${JSON.stringify({ pid: process.pid, ...entry })}\n`) } catch {}
  }
  const connect = net.Socket.prototype.connect
  net.Socket.prototype.connect = function (...args) {
    // net.connect, http.request and tls.connect pass Node's normalized form, one
    // array [options, callback]; direct socket.connect calls pass the arguments as given.
    const first = Array.isArray(args[0]) ? args[0][0] : args[0]
    if (first && typeof first === 'object') {
      log({ kind: 'connect', host: first.host ?? null, port: first.port ?? null, path: first.path ?? null })
    } else {
      log({ kind: 'connect', host: typeof args[1] === 'string' ? args[1] : null, port: typeof first === 'number' || /^\d+$/.test(first ?? '') ? Number(first) : null, path: typeof first === 'string' && !/^\d+$/.test(first) ? first : null })
    }
    // The peer the socket actually reached, whatever the arguments looked like.
    this.once('connect', () => {
      if (this.remoteAddress !== undefined) log({ kind: 'peer', host: this.remoteAddress, port: this.remotePort ?? null })
    })
    return connect.apply(this, args)
  }
  const lookup = dns.lookup
  dns.lookup = function (host, ...rest) {
    log({ kind: 'dns', host })
    return lookup.call(this, host, ...rest)
  }
  if (dns.promises?.lookup) {
    const promisesLookup = dns.promises.lookup
    dns.promises.lookup = function (host, ...rest) {
      log({ kind: 'dns', host })
      return promisesLookup.call(this, host, ...rest)
    }
  }
  if (typeof globalThis.fetch === 'function') {
    const fetch = globalThis.fetch
    globalThis.fetch = function (input, init) {
      log({ kind: 'fetch', url: typeof input === 'string' ? input : input?.url ?? String(input) })
      return fetch.call(this, input, init)
    }
  }
}
