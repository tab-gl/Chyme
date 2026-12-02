/**
 * Ace ID authentication for the Chyme API.
 *
 * The browser presents an Ace ID access token. This module turns that token
 * into a verified identity and, from there, into the Chyme user that owns
 * the data. The subject always comes from the provider: a client that sends
 * a user id, an email, or a role in the request body is ignored, because
 * those values are attacker-controlled.
 */

import type { Identity } from '../oidc/verifier';
import { writeError, type AppContext } from '../lib/http';
import type { User } from '../store/types';

/** The verified caller of a request. */
export interface Principal {
  /** The Ace ID identity behind the presented token. Null for developer API keys. */
  identity: Identity | null;
  /** The Chyme user that owns the data this request may touch. */
  user: User;
}

/** Resolves a developer API key into the user that owns it. */
export interface APIKeyResolver {
  resolveAPIKey(rawKey: string): Promise<User>;
}

/** The prefix every Chyme developer key carries. */
export const DeveloperKeyPrefix = 'chyme_live_';

export interface TokenResolver {
  resolve(rawToken: string): Promise<Identity>;
  /** Optional readiness hook: reports whether the identity provider answers. */
  probe?(timeoutMs?: number): Promise<void>;
}

export interface Directory {
  ensureUser(
    subject: string,
    email: string | undefined,
    displayName: string | undefined,
    avatarURL: string | undefined,
  ): Promise<User>;
}

const bearerToken = (header: string | undefined): string | null => {
  const raw = (header ?? '').trim();
  const cut = raw.indexOf(' ');
  if (cut === -1) return null;
  const scheme = raw.slice(0, cut).trim();
  if (scheme.toLowerCase() !== 'bearer') return null;
  const token = raw.slice(cut + 1).trim();
  return token === '' ? null : token;
};

/**
 * Middleware that refuses any request without a valid Ace ID token.
 *
 * The token is verified against the provider's published keys, and the
 * caller is resolved to a Chyme user before the handler runs. A request
 * that cannot be authorized never reaches a handler, so no handler has to
 * repeat the ownership check.
 */
export const requireAuth = (
  verifier: TokenResolver,
  directory: Directory,
  keyResolvers: APIKeyResolver[] = [],
) => {
  return async (c: AppContext, next: () => Promise<void>): Promise<Response | void> => {
    const token = bearerToken(c.req.header('Authorization'));
    if (!token) {
      return writeError(
        c,
        401,
        'missing_token',
        'This request needs an Ace ID access token or a Chyme API key.',
      );
    }

    // Developer keys resolve against the database, not the identity
    // provider. They carry no claims, so the user comes from the record
    // the key was issued for.
    if (token.startsWith(DeveloperKeyPrefix) && keyResolvers.length > 0) {
      let user: User | null = null;
      let failure: unknown = null;
      for (const resolver of keyResolvers) {
        try {
          user = await resolver.resolveAPIKey(token);
          break;
        } catch (error) {
          failure = error;
        }
      }
      if (!user) {
        const rejected = failure instanceof KeyRejected || failure === null;
        if (rejected) {
          return writeError(c, 401, 'invalid_token', 'The Chyme API key was rejected.');
        }
        return writeError(
          c,
          503,
          'identity_unavailable',
          'The Chyme account could not be prepared for this request.',
        );
      }
      c.set('principal', { identity: null, user } satisfies Principal);
      await next();
      return;
    }

    let identity: Identity;
    try {
      identity = await verifier.resolve(token);
    } catch {
      return writeError(c, 401, 'invalid_token', 'The Ace ID access token was rejected.');
    }
    if (!identity || !identity.subject) {
      return writeError(c, 401, 'invalid_token', 'The Ace ID access token was rejected.');
    }

    let user: User;
    try {
      user = await directory.ensureUser(
        identity.subject,
        identity.email,
        identity.name,
        identity.picture,
      );
    } catch {
      // The identity is valid but the account could not be provisioned.
      // This is a server-side problem, not a bad token.
      return writeError(
        c,
        503,
        'identity_unavailable',
        'The Chyme account could not be prepared for this request.',
      );
    }

    c.set('principal', { identity, user } satisfies Principal);
    await next();
  };
};

/**
 * Marker for "this developer key is not valid" (unknown, revoked, or
 * expired). Distinct from a server-side failure to read the database.
 */
export class KeyRejected extends Error {
  constructor(message = 'chyme: the API key was rejected') {
    super(message);
    this.name = 'KeyRejected';
  }
}

/** The principal set on the context, or null when the request is unauthenticated. */
export const principalFrom = (c: AppContext): Principal | null => {
  const value = c.get('principal') as Principal | undefined;
  return value ?? null;
};
