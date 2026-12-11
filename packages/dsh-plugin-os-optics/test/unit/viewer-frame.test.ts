import { test } from 'node:test'
import assert from 'node:assert/strict'
import { boundaryDocument, boundarySource, probeDocument, RELAY_NAME } from '../../src/client/viewer-frame.ts'

/** Directives of the first meta CSP in a document. */
function policyOf(html: string): Map<string, string[]> {
  const m = /<meta http-equiv="Content-Security-Policy" content="([^"]*)">/.exec(html)
  assert.ok(m, 'a meta CSP is present')
  assert.equal(html.indexOf('<meta http-equiv="Content-Security-Policy"'), html.indexOf('<meta charset="utf-8">') + '<meta charset="utf-8">'.length, 'the policy precedes everything it governs')
  const out = new Map<string, string[]>()
  for (const part of m[1]!.split(';')) {
    const [name, ...values] = part.trim().split(/\s+/)
    if (name) out.set(name, values)
  }
  return out
}

test('only a 127.0.0.1 origin gets a boundary', () => {
  assert.equal(boundarySource('http://127.0.0.1:43123'), 'http://127.0.0.1:43123')
  // A port-less source would also admit https://127.0.0.1 (port 443) through the scheme upgrade.
  for (const origin of ['http://127.0.0.1', 'http://localhost:8080', 'http://[::1]:43123', 'https://127.0.0.1:1', 'http://127.0.0.1:1 *', "http://127.0.0.1:1; frame-src *", 'http://example.test:80', '*', '']) {
    assert.equal(boundarySource(origin), undefined, origin)
  }
})

test('the boundary document allows frames from exactly the Viewer origin, and only its nonce script', () => {
  const nonce = 'a'.repeat(32)
  const html = boundaryDocument('http://127.0.0.1:43123', nonce)
  const policy = policyOf(html)
  assert.deepEqual(policy.get('default-src'), ["'none'"])
  assert.deepEqual(policy.get('frame-src'), ['http://127.0.0.1:43123'])
  assert.deepEqual(policy.get('script-src'), [`'nonce-${nonce}'`])
  assert.deepEqual(policy.get('form-action'), ["'none'"])
  assert.deepEqual(policy.get('base-uri'), ["'none'"])
  const scripts = [...html.matchAll(/<script([^>]*)>/g)]
  assert.equal(scripts.length, 1)
  assert.equal(scripts[0]![1], ` nonce="${nonce}"`)
  assert.ok(html.includes(`window.${RELAY_NAME}=`))
  assert.ok(!/<iframe/i.test(html), 'the Viewer iframe is added only after the listeners are attached')
})

test('the boundary refuses an origin or nonce that could widen its policy', () => {
  assert.throws(() => boundaryDocument('http://[::1]:43123', 'a'.repeat(32)))
  assert.throws(() => boundaryDocument("http://127.0.0.1:1 'unsafe-inline'", 'a'.repeat(32)))
  assert.throws(() => boundaryDocument('http://127.0.0.1:1', "x' 'unsafe-inline"))
  assert.throws(() => boundaryDocument('http://127.0.0.1:1', 'short'))
})

test('the probe document may connect to exactly the Viewer origin and runs no script', () => {
  const html = probeDocument('http://127.0.0.1:5000')
  const policy = policyOf(html)
  assert.deepEqual(policy.get('default-src'), ["'none'"])
  assert.deepEqual(policy.get('connect-src'), ['http://127.0.0.1:5000'])
  assert.ok(!/<script/i.test(html))
  assert.throws(() => probeDocument('http://[::1]:5000'))
  assert.throws(() => probeDocument('http://localhost:5000'))
})
