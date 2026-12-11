import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHmac, randomBytes } from 'node:crypto'
import { AUTH_DOMAIN, b64uDecode, b64uEncode, newNonce, proofMessage, ViewerCredential } from '../../src/client/viewer-auth.ts'

const ORIGIN = 'http://127.0.0.1:43123'
/** The Kit's proof (os_optics_kit.viewer.embed_auth), computed with node:crypto rather than WebCrypto. */
const kitProof = (secret: Buffer, nonce: string, instance: string, origin = ORIGIN) =>
  createHmac('sha256', secret).update(JSON.stringify([AUTH_DOMAIN, nonce, instance, origin]), 'utf8').digest('base64url')

function credential(secret: Buffer): ViewerCredential {
  const r = ViewerCredential.fromDescriptor(secret.toString('base64url'))
  assert.ok(r.ok)
  return (r as { ok: true; credential: ViewerCredential }).credential
}

test('base64url: round trip, and only the canonical unpadded form decodes', () => {
  for (let n = 1; n < 40; n++) {
    const bytes = randomBytes(n)
    const text = b64uEncode(bytes)
    assert.equal(text, bytes.toString('base64url'))
    assert.deepEqual(Buffer.from(b64uDecode(text)!), bytes)
  }
  assert.equal(b64uDecode('AB=='), undefined, 'padding')
  assert.equal(b64uDecode('A+B/'), undefined, 'standard alphabet')
  assert.equal(b64uDecode('A'), undefined, 'impossible length')
  assert.equal(b64uDecode('AB'), undefined, 'non-zero leftover bits (AB is not canonical; AA is)')
  assert.deepEqual(b64uDecode('AA'), new Uint8Array([0]))
  assert.equal(b64uDecode(42), undefined)
  assert.equal(b64uDecode(''), undefined, 'empty')
})

test('a nonce is 32 fresh random bytes in base64url', () => {
  const seen = new Set<string>()
  for (let i = 0; i < 64; i++) {
    const nonce = newNonce()
    assert.match(nonce, /^[A-Za-z0-9_-]{43}$/)
    assert.equal(b64uDecode(nonce)!.length, 32)
    seen.add(nonce)
  }
  assert.equal(seen.size, 64)
})

test('the proof message is the UTF-8 of the compact JSON array the Kit signs', () => {
  const nonce = newNonce()
  const text = new TextDecoder().decode(proofMessage(nonce, 'inst', ORIGIN))
  assert.equal(text, `["${AUTH_DOMAIN}","${nonce}","inst","${ORIGIN}"]`)
})

test('verify accepts exactly the Kit proof for that nonce, instance and origin', async () => {
  const secret = randomBytes(32)
  const c = credential(secret)
  const nonce = newNonce()
  const proof = kitProof(secret, nonce, 'inst')
  assert.equal(await c.verify(nonce, 'inst', ORIGIN, proof), true)
  assert.equal(await c.verify(newNonce(), 'inst', ORIGIN, proof), false, 'another nonce')
  assert.equal(await c.verify(nonce, 'other', ORIGIN, proof), false, 'another instance')
  assert.equal(await c.verify(nonce, 'inst', 'http://127.0.0.1:43124', proof), false, 'another origin')
  assert.equal(await c.verify(nonce, 'inst', ORIGIN, kitProof(randomBytes(32), nonce, 'inst')), false, 'another secret')
  const flipped = Buffer.from(proof, 'base64url')
  flipped[31]! ^= 1
  assert.equal(await c.verify(nonce, 'inst', ORIGIN, flipped.toString('base64url')), false, 'one bit off')
  assert.equal(await c.verify(nonce, 'inst', ORIGIN, proof.slice(0, 42)), false, 'truncated')
  assert.equal(await c.verify(nonce, 'inst', ORIGIN, `${proof}=`), false, 'padded')
})

test('a credential holds 32 to 256 bytes, compares by value and never prints its secret', () => {
  const secret = randomBytes(32)
  assert.equal(ViewerCredential.fromDescriptor(undefined).ok, false)
  assert.deepEqual(ViewerCredential.fromDescriptor(undefined), { ok: false, reason: 'no-secret' })
  assert.deepEqual(ViewerCredential.fromDescriptor(randomBytes(31).toString('base64url')), { ok: false, reason: 'bad-secret' })
  assert.deepEqual(ViewerCredential.fromDescriptor(randomBytes(257).toString('base64url')), { ok: false, reason: 'bad-secret' })
  assert.equal(ViewerCredential.fromDescriptor(randomBytes(256).toString('base64url')).ok, true)
  const a = credential(secret)
  assert.equal(a.equals(credential(Buffer.from(secret))), true)
  assert.equal(a.equals(credential(randomBytes(32))), false)
  const text = secret.toString('base64url')
  assert.ok(!JSON.stringify({ a }).includes(text))
  assert.ok(!String(a).includes(text))
  assert.ok(!`${a}`.includes(text))
})
