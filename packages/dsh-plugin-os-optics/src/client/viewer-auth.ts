/**
 * The workbench side of the embedded Viewer's identity proof (os-optics-kit#143, protocol v1).
 *
 * The endpoint descriptor carries a per-instance `secret` (32 random bytes,
 * unpadded base64url). Before the workbench reveals a Viewer frame or sends it
 * workspace data, it posts `os-optics.auth.challenge {v: 1, nonce,
 * instance_id}` with a fresh nonce of NONCE_BYTES random bytes. The Viewer page
 * asks its own server for the proof and answers `os-optics.auth.proof {v: 1,
 * nonce, instance_id, proof}`, where `proof` is the HMAC-SHA-256, keyed with the
 * decoded secret, of the UTF-8 bytes of the compact JSON array
 * `["os-optics.viewer-auth.v1", nonce, instance_id, viewer_origin]`, unpadded
 * base64url. The Kit's reference verifier is
 * `os_optics_kit.viewer.embed_auth.verify_descriptor_proof`.
 *
 * Here the secret is imported once into a non-extractable WebCrypto HMAC key
 * and the proof is checked with `crypto.subtle.verify`, which compares in
 * constant time. The secret never leaves this module: it is not in the pool
 * snapshot, the programmatic API, a URL, a log or a message.
 *
 * Framework-free and DOM-free so it runs under `node --test` (Node has the same
 * WebCrypto as the browser).
 */

/** Domain string of the v1 identity proof. */
export const AUTH_DOMAIN = 'os-optics.viewer-auth.v1'
/** Bridge protocol version every message carries. */
export const BRIDGE_VERSION = 1
/** Random bytes in a challenge nonce (the Kit refuses fewer than 32). */
export const NONCE_BYTES = 32
/** Smallest accepted secret, in decoded bytes. */
export const MIN_SECRET_BYTES = 32
/** Largest accepted secret, in decoded bytes (the Kit draws exactly 32). */
export const MAX_SECRET_BYTES = 256
/** An HMAC-SHA-256 tag. */
const PROOF_BYTES = 32

const B64U = /^[A-Za-z0-9_-]+$/
const B64U_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'

/**
 * Unpadded base64url of some bytes.
 * @param bytes - input.
 * @returns the encoding.
 */
export function b64uEncode(bytes: Uint8Array): string {
  let out = ''
  let i = 0
  for (; i + 2 < bytes.length; i += 3) {
    const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8) | bytes[i + 2]!
    out += B64U_ALPHABET[(n >> 18) & 63]! + B64U_ALPHABET[(n >> 12) & 63]! + B64U_ALPHABET[(n >> 6) & 63]! + B64U_ALPHABET[n & 63]!
  }
  const rest = bytes.length - i
  if (rest === 1) {
    const n = bytes[i]! << 16
    out += B64U_ALPHABET[(n >> 18) & 63]! + B64U_ALPHABET[(n >> 12) & 63]!
  } else if (rest === 2) {
    const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8)
    out += B64U_ALPHABET[(n >> 18) & 63]! + B64U_ALPHABET[(n >> 12) & 63]! + B64U_ALPHABET[(n >> 6) & 63]!
  }
  return out
}

/**
 * Decode unpadded base64url strictly: no padding, no other alphabet, and only
 * the canonical spelling (unused trailing bits zero), as the Kit's `b64u_decode`.
 * @param text - the encoding.
 * @returns the bytes, or undefined when `text` is not canonical unpadded base64url.
 */
export function b64uDecode(text: unknown): Uint8Array | undefined {
  if (typeof text !== 'string' || !B64U.test(text) || text.length % 4 === 1) return undefined
  const out = new Uint8Array(Math.floor(text.length * 3 / 4))
  let bits = 0
  let value = 0
  let o = 0
  for (let i = 0; i < text.length; i++) {
    value = (value << 6) | B64U_ALPHABET.indexOf(text[i]!)
    bits += 6
    if (bits >= 8) {
      bits -= 8
      out[o++] = (value >> bits) & 0xff
    }
    value &= (1 << bits) - 1
  }
  // Leftover bits must be zero, or two spellings would decode to one value.
  if (value !== 0) return undefined
  return out
}

/** A fresh challenge nonce: NONCE_BYTES bytes from the platform CSPRNG, unpadded base64url. */
export function newNonce(): string {
  return b64uEncode(globalThis.crypto.getRandomValues(new Uint8Array(NONCE_BYTES)))
}

/**
 * The bytes the proof MACs: the UTF-8 compact JSON array of the domain, nonce,
 * instance id and Viewer origin. `JSON.stringify` of an array of strings is
 * compact and escapes like the Kit's `json.dumps(..., ensure_ascii=False,
 * separators=(",", ":"))` for these ASCII values.
 */
export function proofMessage(nonce: string, instanceId: string, viewerOrigin: string): Uint8Array<ArrayBuffer> {
  return new TextEncoder().encode(JSON.stringify([AUTH_DOMAIN, nonce, instanceId, viewerOrigin]))
}

/**
 * The per-instance secret of one endpoint descriptor. The decoded bytes live
 * only in a private field; serialization and inspection show nothing. The
 * HMAC key is imported once, lazily, as non-extractable and verify-only.
 */
export class ViewerCredential {
  readonly #bytes: Uint8Array<ArrayBuffer>
  #key: Promise<CryptoKey> | undefined

  private constructor(bytes: Uint8Array<ArrayBuffer>) {
    this.#bytes = bytes
  }

  /**
   * Read a descriptor's `secret` member.
   * @param value - the member as found in the descriptor.
   * @returns the credential, or why it is unusable.
   */
  static fromDescriptor(value: unknown): { ok: true; credential: ViewerCredential } | { ok: false; reason: 'no-secret' | 'bad-secret' } {
    if (value === undefined || value === null || value === '') return { ok: false, reason: 'no-secret' }
    const bytes = b64uDecode(value)
    if (bytes === undefined || bytes.length < MIN_SECRET_BYTES || bytes.length > MAX_SECRET_BYTES) return { ok: false, reason: 'bad-secret' }
    return { ok: true, credential: new ViewerCredential(new Uint8Array(bytes)) }
  }

  /**
   * Whether two credentials hold the same secret (both are the workbench's own
   * copies of descriptor data, so this needs no constant-time comparison).
   * @param other - another credential.
   * @returns true for the same secret.
   */
  equals(other: ViewerCredential | undefined): boolean {
    if (other === undefined) return false
    if (other === this) return true
    const a = this.#bytes
    const b = other.#bytes
    if (a.length !== b.length) return false
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
    return true
  }

  /**
   * Verify one proof in constant time (`crypto.subtle.verify`).
   * @param nonce - the nonce this workbench sent.
   * @param instanceId - the instance the challenge named.
   * @param viewerOrigin - the exact Viewer origin the proof arrived from.
   * @param proof - the untrusted `proof` member.
   * @returns whether it is the MAC of this instance's secret.
   */
  async verify(nonce: string, instanceId: string, viewerOrigin: string, proof: unknown): Promise<boolean> {
    const tag = b64uDecode(proof)
    if (tag === undefined || tag.length !== PROOF_BYTES) return false
    this.#key ??= globalThis.crypto.subtle.importKey('raw', this.#bytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['verify'])
    let key: CryptoKey
    try {
      key = await this.#key
    } catch {
      return false
    }
    return await globalThis.crypto.subtle.verify('HMAC', key, new Uint8Array(tag), proofMessage(nonce, instanceId, viewerOrigin))
  }

  /** Never serialize the secret. */
  toJSON(): string {
    return '[secret]'
  }

  /** Never print the secret. */
  toString(): string {
    return '[secret]'
  }

  /** Never show the secret in Node's `util.inspect` (console.log, test failure diffs). */
  [Symbol.for('nodejs.util.inspect.custom')](): string {
    return '[secret]'
  }
}
