/**
 * Ace ID configuration for the browser.
 *
 * Chyme is a public OIDC client: Authorization Code with PKCE (S256). There
 * is no client secret here, and there must never be one — everything in a
 * `VITE_` variable is shipped to the browser.
 */

import { AID, LocalStorage } from 'ace-id-sdk';

/** The issuer of the Ace ID identity provider. */
export const ACE_ID_ISSUER = import.meta.env.VITE_ACE_ID_ISSUER ?? 'https://identity.ace-base.cc';

/** The public client id registered for Chyme in Ace ID. */
export const ACE_ID_CLIENT_ID = import.meta.env.VITE_ACE_ID_CLIENT_ID ?? '';

/**
 * Read the configured client id at call time.
 *
 * The module constant above is a snapshot taken when the module loads; the
 * functions below read the environment again so the decision always reflects
 * the current configuration (and tests can stub it deterministically).
 */
function configuredClientId(): string {
  return (import.meta.env.VITE_ACE_ID_CLIENT_ID ?? '').trim();
}

/** The callback path registered for Chyme. */
export const ACE_ID_REDIRECT_PATH = import.meta.env.VITE_ACE_ID_REDIRECT_PATH ?? '/auth/callback';

/** The scopes Chyme requests. Nothing beyond the standard profile is asked for. */
export const ACE_ID_SCOPE = 'openid profile email';

/**
 * The callback URI of this deployment.
 *
 * It is derived from the page origin so the same build works on localhost
 * and on the production domain, as long as both are registered in Ace ID.
 */
export function aceIdRedirectUri(): string {
  return new URL(ACE_ID_REDIRECT_PATH, window.location.origin).toString();
}

/**
 * isAceIdConfigured reports whether the public client id is present.
 *
 * A build without a client id still runs: the shell loads, the public
 * endpoints answer, and the sign-in control explains what is missing.
 */
export function isAceIdConfigured(): boolean {
  return configuredClientId().length > 0;
}

/**
 * createAceIdClient builds the Ace ID client used by the browser.
 *
 * The official SDK performs discovery, the PKCE dance, the code exchange and
 * the ID token verification. Chyme does not re-implement any of it.
 */
export function createAceIdClient(): AID {
  return new AID({
    issuer: ACE_ID_ISSUER,
    clientId: configuredClientId(),
    redirectUri: aceIdRedirectUri(),
    scope: ACE_ID_SCOPE,
    // The session survives a reload, so a developer who signs in is not asked
    // again on every refresh.
    storage: new LocalStorage(),
    autoRefresh: true,
    leewaySeconds: 60,
    clockSkewSeconds: 60,
  });
}
