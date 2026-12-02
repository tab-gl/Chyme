import { describe, expect, it, vi } from 'vitest';
import { OidcVerifier } from '../src/oidc/verifier';
import { derToRawSignature } from '../src/oidc/jwks';
import { base64UrlEncode } from '../src/crypto/envelope';

const ISSUER = 'https://id.example.com';
const AUDIENCE = 'client-id';
const KID = 'test-key';

const encodeSegment = (value: unknown): string =>
  base64UrlEncode(new TextEncoder().encode(JSON.stringify(value)));

interface Keys {
  publicJwk: JsonWebKey & { kid: string };
  privateKey: CryptoKey;
  algorithm: 'ES256' | 'RS256';
}

const makeECKeys = async (): Promise<Keys> => {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
    'verify',
  ]);
  const jwk = await crypto.subtle.exportKey('jwk', pair.publicKey);
  return {
    publicJwk: {
      kty: 'EC',
      crv: 'P-256',
      x: jwk.x!,
      y: jwk.y!,
      use: 'sig',
      kid: KID,
      alg: 'ES256',
    },
    privateKey: pair.privateKey,
    algorithm: 'ES256',
  };
};

const makeRSKeys = async (): Promise<Keys> => {
  const pair = await crypto.subtle.generateKey(
    {
      name: 'RSASSA-PKCS1-v1_5',
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: 'SHA-256',
    },
    true,
    ['sign', 'verify'],
  );
  const jwk = await crypto.subtle.exportKey('jwk', pair.publicKey);
  return {
    publicJwk: { kty: 'RSA', n: jwk.n!, e: jwk.e!, use: 'sig', kid: KID, alg: 'RS256' },
    privateKey: pair.privateKey,
    algorithm: 'RS256',
  };
};

const discovery = {
  issuer: ISSUER,
  authorization_endpoint: `${ISSUER}/authorize`,
  token_endpoint: `${ISSUER}/token`,
  userinfo_endpoint: `${ISSUER}/userinfo`,
  jwks_uri: `${ISSUER}/jwks`,
};

const makeFetch = (jwk: Keys['publicJwk']) =>
  vi.fn(async (input: string | URL | Request): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url === `${ISSUER}/.well-known/openid-configuration`) {
      return new Response(JSON.stringify(discovery), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url === `${ISSUER}/jwks`) {
      return new Response(JSON.stringify({ keys: [jwk] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response('not found', { status: 404 });
  });

/** DER-encode a raw R||S ECDSA signature (as Go's x509.MarshalECPrivateKey flow emits). */
const rawToDer = (raw: Uint8Array, size: number): Uint8Array => {
  const part = (bytes: Uint8Array): Uint8Array => {
    let trimmed = bytes;
    while (trimmed.length > 1 && trimmed[0] === 0) trimmed = trimmed.slice(1);
    if (trimmed[0]! & 0x80) {
      const prefixed = new Uint8Array(trimmed.length + 1);
      prefixed.set(trimmed, 1);
      trimmed = prefixed;
    }
    return trimmed;
  };
  const r = part(raw.slice(0, size));
  const s = part(raw.slice(size));
  const body = new Uint8Array(2 + r.length + 2 + s.length);
  body[0] = 0x02;
  body[1] = r.length;
  body.set(r, 2);
  body[2 + r.length] = 0x02;
  body[3 + r.length] = s.length;
  body.set(s, 4 + r.length);
  const out = new Uint8Array(2 + body.length);
  out[0] = 0x30;
  out[1] = body.length;
  out.set(body, 2);
  return out;
};

const signToken = async (
  keys: Keys,
  claims: Record<string, unknown>,
  transformSignature?: (raw: Uint8Array) => Uint8Array,
): Promise<string> => {
  const header = encodeSegment({ alg: keys.algorithm, kid: KID, typ: 'JWT' });
  const payload = encodeSegment(claims);
  const input = `${header}.${payload}`;
  const data = new TextEncoder().encode(input);

  let signature: Uint8Array;
  if (keys.algorithm === 'ES256') {
    signature = new Uint8Array(
      await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, keys.privateKey, data),
    );
  } else {
    signature = new Uint8Array(
      await crypto.subtle.sign('RSASSA-PKCS1-v1_5', keys.privateKey, data),
    );
  }
  if (transformSignature) signature = transformSignature(signature);
  return `${input}.${base64UrlEncode(signature)}`;
};

const validClaims = () => ({
  iss: ISSUER,
  aud: AUDIENCE,
  sub: 'user-123',
  exp: Math.floor(Date.now() / 1000) + 3600,
  iat: Math.floor(Date.now() / 1000),
  scope: 'openid profile email',
  email: 'dev@example.com',
});

describe('OIDC verification (Ace ID)', () => {
  it('verifies a raw-signature ES256 token end-to-end', async () => {
    const keys = await makeECKeys();
    const verifier = new OidcVerifier({
      issuer: ISSUER,
      audiences: [AUDIENCE],
      fetchFn: makeFetch(keys.publicJwk),
    });
    const token = await signToken(keys, validClaims());
    const identity = await verifier.resolve(token);
    expect(identity.subject).toBe('user-123');
    expect(identity.email).toBe('dev@example.com');
    expect(identity.scopes).toEqual(['openid', 'profile', 'email']);
  });

  it('verifies an ASN.1 DER-encoded ES256 signature (the format Ace ID emits)', async () => {
    const keys = await makeECKeys();
    const verifier = new OidcVerifier({
      issuer: ISSUER,
      audiences: [AUDIENCE],
      fetchFn: makeFetch(keys.publicJwk),
    });
    const token = await signToken(keys, validClaims(), (raw) => rawToDer(raw, 32));
    const identity = await verifier.resolve(token);
    expect(identity.subject).toBe('user-123');
  });

  it('rejects a tampered ES256 signature', async () => {
    const keys = await makeECKeys();
    const verifier = new OidcVerifier({
      issuer: ISSUER,
      audiences: [AUDIENCE],
      fetchFn: makeFetch(keys.publicJwk),
    });
    const token = await signToken(keys, validClaims(), (raw) => {
      const copy = new Uint8Array(raw);
      copy[10] = (copy[10] ?? 0) ^ 0x01;
      return copy;
    });
    await expect(verifier.verify(token)).rejects.toThrow();
  });

  it('derToRawSignature passes a raw signature through and rejects garbage', () => {
    const raw = crypto.getRandomValues(new Uint8Array(64));
    expect(derToRawSignature(raw, 32)).toEqual(raw);
    expect(derToRawSignature(new Uint8Array([0x31, 0x00]), 32)).toBeNull();
    expect(derToRawSignature(new Uint8Array(0), 32)).toBeNull();
  });

  it('verifies an RS256 token', async () => {
    const keys = await makeRSKeys();
    const verifier = new OidcVerifier({
      issuer: ISSUER,
      audiences: [AUDIENCE],
      fetchFn: makeFetch(keys.publicJwk),
    });
    const token = await signToken(keys, validClaims());
    const identity = await verifier.verify(token);
    expect(identity.subject).toBe('user-123');
  });

  it('rejects a token for another audience', async () => {
    const keys = await makeECKeys();
    const verifier = new OidcVerifier({
      issuer: ISSUER,
      audiences: [AUDIENCE],
      fetchFn: makeFetch(keys.publicJwk),
    });
    const token = await signToken(keys, { ...validClaims(), aud: 'another-client' });
    await expect(verifier.verify(token)).rejects.toThrow();
  });

  it('rejects a token from another issuer', async () => {
    const keys = await makeECKeys();
    const verifier = new OidcVerifier({
      issuer: ISSUER,
      audiences: [AUDIENCE],
      fetchFn: makeFetch(keys.publicJwk),
    });
    const token = await signToken(keys, { ...validClaims(), iss: 'https://evil.example.com' });
    await expect(verifier.verify(token)).rejects.toThrow();
  });

  it('rejects an expired token', async () => {
    const keys = await makeECKeys();
    const verifier = new OidcVerifier({
      issuer: ISSUER,
      audiences: [AUDIENCE],
      fetchFn: makeFetch(keys.publicJwk),
    });
    const token = await signToken(keys, {
      ...validClaims(),
      exp: Math.floor(Date.now() / 1000) - 3600,
      iat: Math.floor(Date.now() / 1000) - 7200,
    });
    await expect(verifier.verify(token)).rejects.toThrow();
  });

  it('rejects a multi-audience token whose azp is not accepted', async () => {
    const keys = await makeECKeys();
    const verifier = new OidcVerifier({
      issuer: ISSUER,
      audiences: [AUDIENCE],
      fetchFn: makeFetch(keys.publicJwk),
    });
    const token = await signToken(keys, {
      ...validClaims(),
      aud: [AUDIENCE, 'other-api'],
      azp: 'other-api',
    });
    await expect(verifier.verify(token)).rejects.toThrow();
  });

  it('accepts a multi-audience token whose azp is this client', async () => {
    const keys = await makeECKeys();
    const verifier = new OidcVerifier({
      issuer: ISSUER,
      audiences: [AUDIENCE],
      fetchFn: makeFetch(keys.publicJwk),
    });
    const token = await signToken(keys, {
      ...validClaims(),
      aud: [AUDIENCE, 'other-api'],
      azp: AUDIENCE,
    });
    const identity = await verifier.verify(token);
    expect(identity.subject).toBe('user-123');
  });
});
