/**
 * Build identity of the Chyme API.
 *
 * Workers are built from source on every deploy, so the identity travels
 * as environment indirection instead of link-time flags: CHYME_COMMIT and
 * CHYME_BUILD_DATE may be set at deploy time, and fall back to stable
 * defaults otherwise.
 */

export const VERSION = '0.1.0';

export const NAME = 'chyme-api';

export function buildIdentity(env?: { CHYME_COMMIT?: string; CHYME_BUILD_DATE?: string }) {
  return {
    commit: env?.CHYME_COMMIT?.trim() || 'unknown',
    buildDate: env?.CHYME_BUILD_DATE?.trim() || 'unknown',
  };
}
