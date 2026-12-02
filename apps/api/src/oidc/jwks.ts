/**
 * The provider's JSON Web Key Set: fetched, cached and used to verify
 * tokens.
 *
 * Only asymmetric algorithms are accepted — RS*, PS*, ES* and EdDSA. "none"
 * is never accepted, and the HMAC family is refused because a shared secret
 * proves no issuer. ECDSA signatures are verified in the raw R||S form the
 * JWS specification defines.
 */

import { base64UrlDecode } from '../crypto/envelope';

export const DefaultAllowedAlgorithms = [
  'RS256',
  'RS384',
  'RS512',
  'PS256',
  'PS384',
  'PS512',
  'ES256',
  'ES384',
  'ES512',
  'EdDSA',
] as const;

export const isAsymmetricAlgorithm = (algorithm: string): boolean =>
  (DefaultAllowedAlgorithms as readonly string[]).includes(algorithm);

interface JsonWebKey {
  kty?: string;
  kid?: string;
  use?: string;
  alg?: string;
  n?: string;
  e?: string;
  crv?: string;
  x?: string;
  y?: string;
}

/**
 * Normalize an ECDSA signature to the raw R||S form WebCrypto expects.
 *
 * The JWS specification carries ECDSA signatures as the raw concatenation
 * of R and S. Some issuers — including the one Chyme is built against —
 * emit the ASN.1 DER encoding of the same signature instead. Both are
 * accepted: a signature in raw form passes through untouched, and a DER
 * signature is converted. Anything else is refused.
 */
export function derToRawSignature(signature: Uint8Array, size: number): Uint8Array | null {
  if (signature.length === size * 2) {
    return signature;
  }
  if (signature.length < 8 || signature[0] !== 0x30) {
    return null;
  }
  let offset = 2;
  if (signature[1]! & 0x80) {
    offset = 2 + (signature[1]! & 0x7f);
    if (offset >= signature.length) return null;
  }
  const readInteger = (): Uint8Array | null => {
    if (offset >= signature.length || signature[offset] !== 0x02) return null;
    offset += 1;
    if (offset >= signature.length) return null;
    let length = signature[offset]!;
    offset += 1;
    if (length & 0x80) {
      const words = length & 0x7f;
      if (words === 0 || offset + words > signature.length) return null;
      length = 0;
      for (let i = 0; i < words; i++) {
        length = length * 256 + signature[offset + i]!;
      }
      offset += words;
    }
    if (offset + length > signature.length) return null;
    let value = signature.slice(offset, offset + length);
    offset += length;
    // Strip leading zeros, then left-pad to the field size.
    while (value.length > 1 && value[0] === 0) value = value.slice(1);
    if (value.length > size) return null;
    const out = new Uint8Array(size);
    out.set(value, size - value.length);
    return out;
  };
  const r = readInteger();
  const s = readInteger();
  if (!r || !s) return null;
  const raw = new Uint8Array(size * 2);
  raw.set(r, 0);
  raw.set(s, size);
  return raw;
}

const hashFor = (algorithm: string): 'SHA-256' | 'SHA-384' | 'SHA-512' => {
  if (algorithm.endsWith('384')) return 'SHA-384';
  if (algorithm.endsWith('512')) return 'SHA-512';
  return 'SHA-256';
};

const hashBytesFor = (algorithm: string): number => {
  if (algorithm.endsWith('384')) return 48;
  if (algorithm.endsWith('512')) return 64;
  return 32;
};

const curveFor = (algorithm: string): 'P-256' | 'P-384' | 'P-521' => {
  if (algorithm === 'ES384') return 'P-384';
  if (algorithm === 'ES512') return 'P-521';
  return 'P-256';
};

/** A published key, imported lazily per algorithm. */
export class VerificationKey {
  /** The `alg` the provider published the key for, if any. */
  readonly publishedAlgorithm: string;
  private readonly jwk: Record<string, string>;
  private readonly cache = new Map<string, Promise<CryptoKey>>();

  private constructor(jwk: Record<string, string>, publishedAlgorithm: string) {
    this.jwk = jwk;
    this.publishedAlgorithm = publishedAlgorithm;
  }

  /** Parse a published key. Returns null when the key cannot be used. */
  static fromPublished(published: JsonWebKey): VerificationKey | null {
    if (published.use && published.use !== 'sig') return null;
    const alg = published.alg ?? '';

    switch (published.kty) {
      case 'RSA': {
        if (!published.n || !published.e) return null;
        // Validate the parts are base64url before trusting them.
        try {
          base64UrlDecode(published.n);
          base64UrlDecode(published.e);
        } catch {
          return null;
        }
        return new VerificationKey({ kty: 'RSA', n: published.n, e: published.e }, alg);
      }
      case 'EC': {
        const crv = published.crv;
        if (crv !== 'P-256' && crv !== 'P-384' && crv !== 'P-521') return null;
        if (!published.x || !published.y) return null;
        try {
          const x = base64UrlDecode(published.x);
          const y = base64UrlDecode(published.y);
          const expectedLength = crv === 'P-256' ? 32 : crv === 'P-384' ? 48 : 66;
          if (x.length !== expectedLength || y.length !== expectedLength) return null;
        } catch {
          return null;
        }
        return new VerificationKey({ kty: 'EC', crv, x: published.x, y: published.y }, alg);
      }
      case 'OKP': {
        if (published.crv !== 'Ed25519' || !published.x) return null;
        try {
          const x = base64UrlDecode(published.x);
          if (x.length !== 32) return null;
        } catch {
          return null;
        }
        return new VerificationKey({ kty: 'OKP', crv: 'Ed25519', x: published.x }, alg);
      }
      default:
        return null;
    }
  }

  /** Verify a signature over the signing input. */
  async verify(
    signingInput: Uint8Array,
    signature: Uint8Array,
    algorithm: string,
  ): Promise<boolean> {
    try {
      const key = await this.importKey(algorithm);
      const data = signingInput as BufferSource;
      const sig = signature as BufferSource;
      if (algorithm.startsWith('RS')) {
        return await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, sig, data);
      }
      if (algorithm.startsWith('PS')) {
        return await crypto.subtle.verify(
          { name: 'RSA-PSS', saltLength: hashBytesFor(algorithm) },
          key,
          sig,
          data,
        );
      }
      if (algorithm.startsWith('ES')) {
        const size = algorithm === 'ES256' ? 32 : algorithm === 'ES384' ? 48 : 66;
        const normalized = derToRawSignature(signature, size);
        if (!normalized) return false;
        return await crypto.subtle.verify(
          { name: 'ECDSA', hash: { name: hashFor(algorithm) } },
          key,
          normalized as BufferSource,
          data,
        );
      }
      if (algorithm === 'EdDSA') {
        return await crypto.subtle.verify({ name: 'Ed25519' }, key, sig, data);
      }
      return false;
    } catch {
      return false;
    }
  }

  private importKey(algorithm: string): Promise<CryptoKey> {
    const cached = this.cache.get(algorithm);
    if (cached) return cached;

    let promise: Promise<CryptoKey>;
    const jwk = this.jwk as JsonWebKey;
    if (algorithm.startsWith('ES')) {
      const crv = curveFor(algorithm);
      if (jwk.kty !== 'EC' || jwk.crv !== crv) {
        promise = Promise.reject(new Error('chyme: the key does not match the algorithm'));
      } else {
        promise = crypto.subtle.importKey(
          'jwk',
          { kty: 'EC', crv, x: jwk.x as string, y: jwk.y as string },
          { name: 'ECDSA', namedCurve: crv },
          false,
          ['verify'],
        );
      }
    } else if (algorithm.startsWith('RS')) {
      if (jwk.kty !== 'RSA') {
        promise = Promise.reject(new Error('chyme: the key does not match the algorithm'));
      } else {
        promise = crypto.subtle.importKey(
          'jwk',
          { kty: 'RSA', n: jwk.n as string, e: jwk.e as string },
          { name: 'RSASSA-PKCS1-v1_5', hash: { name: hashFor(algorithm) } },
          false,
          ['verify'],
        );
      }
    } else if (algorithm.startsWith('PS')) {
      if (jwk.kty !== 'RSA') {
        promise = Promise.reject(new Error('chyme: the key does not match the algorithm'));
      } else {
        promise = crypto.subtle.importKey(
          'jwk',
          { kty: 'RSA', n: jwk.n as string, e: jwk.e as string },
          { name: 'RSA-PSS', hash: { name: hashFor(algorithm) } },
          false,
          ['verify'],
        );
      }
    } else if (algorithm === 'EdDSA') {
      if (jwk.kty !== 'OKP' || jwk.crv !== 'Ed25519') {
        promise = Promise.reject(new Error('chyme: the key does not match the algorithm'));
      } else {
        promise = crypto.subtle.importKey(
          'jwk',
          { kty: 'OKP', crv: 'Ed25519', x: jwk.x as string },
          { name: 'Ed25519' },
          false,
          ['verify'],
        );
      }
    } else {
      promise = Promise.reject(new Error('chyme: the algorithm is not accepted'));
    }

    this.cache.set(algorithm, promise);
    return promise;
  }
}

/** Parse a JWKS document. Individual unusable keys are skipped, never fatal. */
export function parseKeySet(body: unknown): Map<string, VerificationKey> {
  const keys = new Map<string, VerificationKey>();
  if (!body || typeof body !== 'object' || !Array.isArray((body as { keys?: unknown }).keys)) {
    throw new Error('the key set is not a JSON Web Key Set');
  }
  for (const published of (body as { keys: JsonWebKey[] }).keys) {
    const key = VerificationKey.fromPublished(published);
    if (!key) continue;
    const id = published.kid ?? '';
    if (keys.has(id)) continue;
    keys.set(id, key);
  }
  return keys;
}

/**
 * Find the published key for a key id and algorithm. When the token names no
 * key id, a key set with exactly one usable key is accepted; anything more
 * ambiguous is refused rather than guessed.
 */
export function matchKey(
  keys: Map<string, VerificationKey>,
  keyID: string,
  algorithm: string,
): VerificationKey | null {
  if (keyID) {
    const key = keys.get(keyID);
    if (!key) return null;
    if (key.publishedAlgorithm && key.publishedAlgorithm !== algorithm) return null;
    return key;
  }

  let candidate: VerificationKey | null = null;
  for (const key of keys.values()) {
    if (key.publishedAlgorithm && key.publishedAlgorithm !== algorithm) continue;
    if (candidate) return null;
    candidate = key;
  }
  return candidate;
}
