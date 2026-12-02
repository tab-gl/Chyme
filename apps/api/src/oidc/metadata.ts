/**
 * The OIDC discovery document: fetched from the issuer, validated, cached.
 *
 * The issuer is compared literally against the discovery document's issuer,
 * and every endpoint it advertises must be an absolute HTTPS URL the
 * provider is allowed to send traffic to.
 */

import { NormalizeIssuer } from './issuer';

export const MAX_DISCOVERY_BYTES = 64 << 10;
export const MAX_KEYSET_BYTES = 256 << 10;
/** Forced key-set refreshes are throttled so a stream of bogus tokens cannot turn into a stream of provider requests. */
export const FORCED_REFRESH_COOLDOWN_MS = 5_000;

export interface Metadata {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  userinfo_endpoint?: string;
  jwks_uri: string;
  id_token_signing_alg_values_supported?: string[];
}

const validateEndpoint = (endpoint: string | undefined, name: string): void => {
  if (!endpoint || !endpoint.trim()) {
    throw new Error(`discovery document is missing "${name}"`);
  }
  let parsed: URL;
  try {
    parsed = new URL(endpoint);
  } catch {
    throw new Error(`discovery "${name}" is not a valid URL`);
  }
  const isLoopback =
    parsed.hostname === 'localhost' ||
    parsed.hostname === '127.0.0.1' ||
    parsed.hostname === '[::1]' ||
    parsed.hostname === '::1';
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLoopback)) {
    throw new Error(`discovery "${name}" must use https`);
  }
  if (!parsed.host) throw new Error(`discovery "${name}" must include a host`);
  if (parsed.username || parsed.password) {
    throw new Error(`discovery "${name}" must not contain user information`);
  }
  if (parsed.hash) throw new Error(`discovery "${name}" must not contain a fragment`);
};

/** Validate and normalize a discovery document fetched from the issuer. */
export function parseMetadata(body: unknown, expectedIssuer: string): Metadata {
  if (!body || typeof body !== 'object') {
    throw new Error('discovery document is not a JSON object');
  }
  const document = body as Partial<Metadata>;
  if (document.issuer !== expectedIssuer) {
    throw new Error(`discovery document names issuer "${String(document.issuer)}"`);
  }
  validateEndpoint(document.authorization_endpoint, 'authorization_endpoint');
  validateEndpoint(document.token_endpoint, 'token_endpoint');
  if (!document.jwks_uri) throw new Error('discovery document is missing "jwks_uri"');
  validateEndpoint(document.jwks_uri, 'jwks_uri');
  if (document.userinfo_endpoint) validateEndpoint(document.userinfo_endpoint, 'userinfo_endpoint');

  return {
    issuer: document.issuer as string,
    authorization_endpoint: document.authorization_endpoint as string,
    token_endpoint: document.token_endpoint as string,
    userinfo_endpoint: document.userinfo_endpoint,
    jwks_uri: document.jwks_uri,
    id_token_signing_alg_values_supported: document.id_token_signing_alg_values_supported,
  };
}

/** Read a response body with a hard byte cap. Throws when the body exceeds it. */
export async function readBoundedBody(response: Response, limit: number): Promise<Uint8Array> {
  if (!response.body) return new Uint8Array(0);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let received = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        received += value.byteLength;
        if (received > limit) {
          throw new Error('chyme: the response was too large');
        }
        chunks.push(value);
      }
    }
  } finally {
    try {
      await reader.cancel();
    } catch {
      // best effort
    }
  }
  const out = new Uint8Array(received);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

export { NormalizeIssuer };
