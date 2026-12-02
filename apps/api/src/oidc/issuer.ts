/**
 * Issuer URL handling: validated and normalized once, then compared
 * literally against the `iss` claim and the discovery document.
 */

export const isLoopbackHost = (host: string): boolean => {
  const lower = host.toLowerCase();
  return lower === 'localhost' || lower === '127.0.0.1' || lower === '[::1]' || lower === '::1';
};

/**
 * Validate and normalize an issuer. HTTPS is required, except for loopback
 * development addresses. A trailing slash is removed so the issuer compares
 * literally against the claims.
 */
export function NormalizeIssuer(issuer: string): string {
  const trimmed = issuer.trim();
  if (!trimmed) throw new Error('chyme: an OIDC issuer is required');

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('chyme: OIDC issuer is not a valid URL');
  }
  if (
    parsed.protocol !== 'https:' &&
    !(parsed.protocol === 'http:' && isLoopbackHost(parsed.hostname))
  ) {
    throw new Error(
      `chyme: OIDC issuer must use https, got "${parsed.protocol.replace(/:$/, '')}"`,
    );
  }
  if (!parsed.host) throw new Error('chyme: OIDC issuer must include a host');
  if (parsed.username || parsed.password) {
    throw new Error('chyme: OIDC issuer must not contain user information');
  }
  if (parsed.search || parsed.hash) {
    throw new Error('chyme: OIDC issuer must not contain a query string or fragment');
  }

  const normalized = `${parsed.protocol}//${parsed.host}${parsed.pathname}`;
  return normalized.replace(/\/+$/, '');
}
