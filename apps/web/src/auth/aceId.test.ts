import { describe, expect, it } from 'vitest';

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
    // The test environment has no client id: the build must still run.
    expect(isAceIdConfigured()).toBe(false);
  });
});
