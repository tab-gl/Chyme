/**
 * Compact JWS decoding. Nothing is trusted at this stage: the signature is
 * checked against the provider's published keys before a single claim is
 * read.
 */

import { base64UrlDecode } from '../crypto/envelope';

export interface JWTHeader {
  alg: string;
  kid?: string;
  typ?: string;
}

export interface ParsedToken {
  header: JWTHeader;
  claims: Record<string, unknown>;
  /** The bytes covered by the signature: `header.payload`, exactly as received. */
  signingInput: Uint8Array;
  /** The raw signature segment, base64url encoded. */
  signatureSegment: string;
}

const decodeSegmentJSON = (segment: string): unknown => {
  let bytes: Uint8Array;
  try {
    bytes = base64UrlDecode(segment);
  } catch {
    throw new Error('chyme: the token segment is not valid base64url');
  }
  try {
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw new Error('chyme: the token segment is not valid JSON');
  }
};

/** Decodes a compact JWS. Throws on any malformed input. */
export function parseJWT(rawToken: string): ParsedToken {
  const parts = rawToken.split('.');
  if (parts.length !== 3) throw new Error('chyme: the token is not a compact JWS');

  const header = decodeSegmentJSON(parts[0] as string) as JWTHeader;
  if (!header || typeof header.alg !== 'string' || header.alg === '') {
    throw new Error('chyme: the token header carries no algorithm');
  }

  const claims = decodeSegmentJSON(parts[1] as string) as Record<string, unknown>;
  if (!claims || typeof claims !== 'object' || Array.isArray(claims)) {
    throw new Error('chyme: the token claims are not an object');
  }

  return {
    header,
    claims,
    signingInput: new TextEncoder().encode(`${parts[0]}.${parts[1]}`),
    signatureSegment: parts[2] as string,
  };
}

/**
 * Whether a token has the shape of a compact JWS. The shape alone proves
 * nothing; it only decides which verification path is used. A token that
 * claims to be a JWT is verified as one and never quietly downgraded to an
 * opaque token.
 */
export function looksLikeJWT(rawToken: string): boolean {
  return rawToken.split('.').length === 3;
}
