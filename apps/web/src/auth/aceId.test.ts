import { afterEach, describe, expect, it, vi } from 'vitest';

import { ACE_ID_ISSUER, ACE_ID_SCOPE, aceIdRedirectUri, isAceIdConfigured } from './aceId';

describe('the Ace ID configuration', () => {
  it('points at the Ace Base identity provider', () => {
    expect(ACE_ID_ISSUER).toBe('https://identity.ace-base.cc');
  });

  it('asks for the standard profile scopes only', () => {
    expect(ACE_ID_SCOPE).toBe('openid profile email');
  });

  it('derives the callback from the page origin', () => {
    const uri = aceIdRedirectUri();
    expect(uri.startsWith(window.location.origin)).toBe(true);
    expect(new URL(uri).pathname).toBe('/auth/callback');
  });

  it('reports whether a client id is configured', () => {
    // The test environment decides explicitly, not by ambient .env content.
    vi.stubEnv('VITE_ACE_ID_CLIENT_ID', '');
    expect(isAceIdConfigured()).toBe(false);

    vi.stubEnv('VITE_ACE_ID_CLIENT_ID', 'chyme-web');
    expect(isAceIdConfigured()).toBe(true);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });
});
