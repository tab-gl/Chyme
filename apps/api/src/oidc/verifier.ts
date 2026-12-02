/**
 * Ace ID token verification, for the Chyme API.
 *
 * Chyme authenticates with a public OIDC client (Authorization Code + PKCE),
 * so the API never holds a client secret and never exchanges authorization
 * codes. Its only job is to take the bearer token the browser presents and
 * decide, on its own, which identity that token belongs to.
 *
 *   - the discovery document is fetched from the issuer and cached;
 *   - the JWKS is fetched from the advertised jwks_uri and cached, with a
 *     single forced refresh when an unknown key id is presented;
 *   - tokens are verified with asymmetric algorithms only;
 *   - the issuer, audience, expiry and subject are checked exactly as the
 *     Ace ID SDK checks them.
 *
 * When the issuer issues an opaque (non-JWT) access token, the identity is
 * resolved through the advertised UserInfo endpoint instead. The subject is
 * always taken from the provider — never from the caller.
 */

import { NormalizeIssuer } from './issuer';
import {
  FORCED_REFRESH_COOLDOWN_MS,
  MAX_DISCOVERY_BYTES,
  MAX_KEYSET_BYTES,
  parseMetadata,
  readBoundedBody,
  type Metadata,
} from './metadata';
import { looksLikeJWT, parseJWT } from './jwt';
import {
  DefaultAllowedAlgorithms,
  isAsymmetricAlgorithm,
  matchKey,
  parseKeySet,
  type VerificationKey,
} from './jwks';
import { base64UrlDecode } from '../crypto/envelope';

export const ErrInvalidToken = new Error('chyme: token is not valid');
export const ErrExpiredToken = new Error('chyme: token has expired');
export const ErrWrongIssuer = new Error('chyme: token was issued by another issuer');
export const ErrWrongAudience = new Error('chyme: token was not issued for this client');
export const ErrUnsupportedAlgorithm = new Error('chyme: token signing algorithm is not accepted');
export const ErrUnknownKey = new Error('chyme: signing key is unknown');
export const ErrProviderUnavailable = new Error('chyme: identity provider is unavailable');
export const ErrMissingSubject = new Error('chyme: token carries no subject');

export const DefaultClockSkewMs = 60_000;
export const DefaultCacheTtlMs = 5 * 60_000;

/** The verified identity behind a bearer token. */
export interface Identity {
  subject: string;
  email?: string;
  emailVerified?: boolean;
  name?: string;
  picture?: string;
  scopes: string[];
  issuer: string;
  expiresAt?: Date;
}

export interface VerifierOptions {
  issuer: string;
  audiences: string[];
  /** Test hook: defaults to globalThis.fetch. */
  fetchFn?: Fetcher;
  /** Test hook: defaults to Date.now. */
  now?: () => number;
  clockSkewMs?: number;
  cacheTtlMs?: number;
  allowedAlgorithms?: string[];
  userInfoEnabled?: boolean;
  /** Bound for every outbound call to the provider. */
  providerTimeoutMs?: number;
}

export type Fetcher = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

const MAX_USERINFO_BYTES = 64 << 10;

export class OidcVerifier {
  readonly issuer: string;
  private readonly audiences: string[];
  private readonly fetchFn: Fetcher;
  private readonly now: () => number;
  private readonly clockSkewMs: number;
  private readonly cacheTtlMs: number;
  private readonly allowedAlgorithms: Set<string>;
  private readonly userInfoEnabled: boolean;
  private readonly providerTimeoutMs: number;

  private metadata: Metadata | null = null;
  private metadataAt = 0;
  private keys: Map<string, VerificationKey> | null = null;
  private keysAt = 0;
  private lastRefresh = 0;
  private fetchingMetadata: Promise<Metadata> | null = null;
  private fetchingKeys: Promise<Map<string, VerificationKey>> | null = null;

  constructor(options: VerifierOptions) {
    const issuer = NormalizeIssuer(options.issuer);
    const audiences = options.audiences.map((a) => a.trim()).filter((a) => a.length > 0);
    if (audiences.length === 0) {
      throw new Error('chyme: at least one accepted audience is required');
    }

    const algorithms = options.allowedAlgorithms ?? [...DefaultAllowedAlgorithms];
    for (const algorithm of algorithms) {
      if (!isAsymmetricAlgorithm(algorithm)) {
        throw new Error(`chyme: signing algorithm "${algorithm}" is not an asymmetric algorithm`);
      }
    }

    this.issuer = issuer;
    this.audiences = audiences;
    this.fetchFn = options.fetchFn ?? ((input, init) => fetch(input, init));
    this.now = options.now ?? Date.now;
    this.clockSkewMs = options.clockSkewMs ?? DefaultClockSkewMs;
    this.cacheTtlMs = options.cacheTtlMs ?? DefaultCacheTtlMs;
    this.allowedAlgorithms = new Set(algorithms);
    this.userInfoEnabled = options.userInfoEnabled ?? true;
    this.providerTimeoutMs = options.providerTimeoutMs ?? 10_000;
  }

  /** Verify a bearer token and return the identity it carries. */
  async verify(rawToken: string): Promise<Identity> {
    const token = rawToken.trim();
    if (!token) throw ErrInvalidToken;

    let parsed;
    try {
      parsed = parseJWT(token);
    } catch {
      throw ErrInvalidToken;
    }

    if (!this.allowedAlgorithms.has(parsed.header.alg)) {
      throw ErrUnsupportedAlgorithm;
    }

    let signature: Uint8Array;
    try {
      signature = base64UrlDecode(parsed.signatureSegment);
    } catch {
      throw ErrInvalidToken;
    }

    const key = await this.keyFor(parsed.header.kid ?? '', parsed.header.alg);
    const valid = await key.verify(parsed.signingInput, signature, parsed.header.alg);
    if (!valid) throw ErrInvalidToken;

    return this.identityFromClaims(parsed.claims);
  }

  /**
   * Resolve the identity behind a bearer token. A JWT is verified locally;
   * an opaque token is resolved through UserInfo. Either way the subject
   * comes from the provider.
   */
  async resolve(rawToken: string): Promise<Identity> {
    const token = rawToken.trim();
    if (!token) throw ErrInvalidToken;
    if (looksLikeJWT(token)) return this.verify(token);
    if (!this.userInfoEnabled) throw ErrInvalidToken;
    return this.resolveFromUserInfo(token);
  }

  private identityFromClaims(claims: Record<string, unknown>): Identity {
    const issuer = typeof claims['iss'] === 'string' ? claims['iss'] : '';
    if (issuer !== this.issuer) throw ErrWrongIssuer;

    const audiences = claimAudiences(claims['aud']);
    if (!this.acceptsAudience(audiences)) throw ErrWrongAudience;

    // A token with more than one audience must name this client as the
    // authorized party, exactly as the Ace ID SDK requires.
    const azp = typeof claims['azp'] === 'string' ? claims['azp'] : '';
    if (audiences.length > 1) {
      if (!azp || !this.acceptsAudience([azp])) throw ErrWrongAudience;
    } else if (azp && !this.acceptsAudience([azp])) {
      throw ErrWrongAudience;
    }

    const expiry = claimTime(claims, 'exp');
    const issuedAt = claimTime(claims, 'iat');
    const notBefore = optionalClaimTime(claims, 'nbf');

    const now = this.now();
    if (now > expiry.getTime() + this.clockSkewMs) throw ErrExpiredToken;
    if (issuedAt.getTime() > now + this.clockSkewMs) throw ErrInvalidToken;
    if (notBefore && notBefore.getTime() > now + this.clockSkewMs) throw ErrInvalidToken;

    const subject = typeof claims['sub'] === 'string' ? claims['sub'] : '';
    if (!subject) throw ErrMissingSubject;

    const identity: Identity = {
      subject,
      scopes:
        typeof claims['scope'] === 'string' ? claims['scope'].split(/\s+/).filter(Boolean) : [],
      issuer,
      expiresAt: expiry,
    };
    if (typeof claims['email'] === 'string') identity.email = claims['email'];
    if (typeof claims['email_verified'] === 'boolean')
      identity.emailVerified = claims['email_verified'];
    if (typeof claims['name'] === 'string') identity.name = claims['name'];
    if (typeof claims['picture'] === 'string') identity.picture = claims['picture'];
    return identity;
  }

  private acceptsAudience(tokenAudiences: string[]): boolean {
    return tokenAudiences.some((candidate) => this.audiences.includes(candidate));
  }

  private async keyFor(keyID: string, algorithm: string): Promise<VerificationKey> {
    const keys = await this.keySet(false);
    const direct = matchKey(keys, keyID, algorithm);
    if (direct) return direct;

    const refreshed = await this.keySet(true);
    const afterRefresh = matchKey(refreshed, keyID, algorithm);
    if (afterRefresh) return afterRefresh;
    throw ErrUnknownKey;
  }

  private async keySet(force: boolean): Promise<Map<string, VerificationKey>> {
    const now = this.now();
    if (!force && this.keys && now - this.keysAt < this.cacheTtlMs) {
      return this.keys;
    }
    if (force && now - this.lastRefresh < FORCED_REFRESH_COOLDOWN_MS && this.keys) {
      return this.keys;
    }

    // Share concurrent fetches of the key set.
    if (!this.fetchingKeys) {
      this.fetchingKeys = (async () => {
        const metadata = await this.metadata_(false);
        const body = await this.fetchBoundedJSON(metadata.jwks_uri, MAX_KEYSET_BYTES);
        const keys = parseKeySet(body);
        this.keys = keys;
        this.keysAt = this.now();
        this.lastRefresh = this.now();
        return keys;
      })().finally(() => {
        this.fetchingKeys = null;
      });
    }

    try {
      return await this.fetchingKeys;
    } catch (cause) {
      if (this.keys) return this.keys; // a stale key set is better than none
      throw new Error(`${ErrProviderUnavailable.message}: signing keys could not be read`, {
        cause,
      });
    }
  }

  /**
   * Readiness hook: fetch and validate the discovery document. Always
   * fetches, never serves cache — a readiness probe must report what the
   * provider is doing now, not what it was doing five minutes ago. Throws
   * when the provider cannot be reached or the document does not describe
   * this issuer.
   */
  async probe(timeoutMs?: number): Promise<void> {
    const endpoint = `${this.issuer}/.well-known/openid-configuration`;
    const body = await this.fetchBoundedJSON(endpoint, MAX_DISCOVERY_BYTES, timeoutMs);
    parseMetadata(body, this.issuer);
  }

  private async metadata_(force: boolean): Promise<Metadata> {
    const now = this.now();
    if (!force && this.metadata && now - this.metadataAt < this.cacheTtlMs) {
      return this.metadata;
    }
    if (!this.fetchingMetadata) {
      this.fetchingMetadata = (async () => {
        const endpoint = `${this.issuer}/.well-known/openid-configuration`;
        const document = parseMetadata(
          await this.fetchBoundedJSON(endpoint, MAX_DISCOVERY_BYTES),
          this.issuer,
        );
        this.metadata = document;
        this.metadataAt = this.now();
        return document;
      })().finally(() => {
        this.fetchingMetadata = null;
      });
    }
    try {
      return await this.fetchingMetadata;
    } catch (cause) {
      if (this.metadata) return this.metadata; // stale beats none
      throw new Error(`${ErrProviderUnavailable.message}: discovery document could not be read`, {
        cause,
      });
    }
  }

  /**
   * Fetch and parse a bounded JSON document. A response larger than the cap
   * is rejected before its body is read into memory. `timeoutMs` overrides the
   * configured provider timeout (used by the bounded readiness probe).
   */
  private async fetchBoundedJSON(
    endpoint: string,
    limit: number,
    timeoutMs?: number,
  ): Promise<unknown> {
    let response: Response;
    try {
      response = await this.fetchFn(endpoint, {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(timeoutMs ?? this.providerTimeoutMs),
      });
    } catch (cause) {
      throw new Error('chyme: the identity provider could not be reached', { cause });
    }
    if (response.status !== 200) {
      throw new Error(`chyme: the identity provider responded with status ${response.status}`);
    }
    const declared = Number(response.headers.get('Content-Length') ?? 0);
    if (declared > limit) {
      throw new Error('chyme: the identity provider returned too much data');
    }
    const bytes = await readBoundedBody(response, limit);
    try {
      return JSON.parse(new TextDecoder().decode(bytes));
    } catch {
      throw new Error('chyme: the identity provider returned an invalid document');
    }
  }

  private async resolveFromUserInfo(rawToken: string): Promise<Identity> {
    const metadata = await this.metadata_(false);
    if (!metadata.userinfo_endpoint) throw ErrInvalidToken;

    let response: Response;
    try {
      response = await this.fetchFn(metadata.userinfo_endpoint, {
        headers: { Authorization: `Bearer ${rawToken}`, Accept: 'application/json' },
        signal: AbortSignal.timeout(this.providerTimeoutMs),
      });
    } catch {
      throw new Error(`${ErrProviderUnavailable.message}: userinfo request failed`);
    }

    if (response.status === 401 || response.status === 403) throw ErrInvalidToken;
    if (response.status !== 200) {
      throw new Error(
        `${ErrProviderUnavailable.message}: userinfo responded with status ${response.status}`,
      );
    }

    let claims: Record<string, unknown>;
    try {
      const bytes = await readBoundedBody(response, MAX_USERINFO_BYTES);
      claims = JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>;
    } catch {
      throw ErrInvalidToken;
    }

    const subject = typeof claims['sub'] === 'string' ? claims['sub'] : '';
    if (!subject) throw ErrMissingSubject;

    const identity: Identity = {
      subject,
      scopes:
        typeof claims['scope'] === 'string' ? claims['scope'].split(/\s+/).filter(Boolean) : [],
      issuer: this.issuer,
    };
    if (typeof claims['email'] === 'string') identity.email = claims['email'];
    if (typeof claims['email_verified'] === 'boolean')
      identity.emailVerified = claims['email_verified'];
    if (typeof claims['name'] === 'string') identity.name = claims['name'];
    if (typeof claims['picture'] === 'string') identity.picture = claims['picture'];
    return identity;
  }
}

const claimAudiences = (value: unknown): string[] => {
  if (typeof value === 'string') {
    if (!value) throw ErrInvalidToken;
    return [value];
  }
  if (Array.isArray(value)) {
    const audiences: string[] = [];
    for (const item of value) {
      if (typeof item !== 'string' || !item) throw ErrInvalidToken;
      audiences.push(item);
    }
    if (audiences.length === 0) throw ErrInvalidToken;
    return audiences;
  }
  throw ErrInvalidToken;
};

const claimTime = (claims: Record<string, unknown>, name: string): Date => {
  const value = claims[name];
  const seconds =
    typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
  if (!Number.isFinite(seconds) || seconds <= 0) throw ErrInvalidToken;
  return new Date(seconds * 1000);
};

const optionalClaimTime = (claims: Record<string, unknown>, name: string): Date | null => {
  const raw = claims[name];
  if (raw === undefined || raw === null) return null;
  return claimTime(claims, name);
};
