import { describe, expect, it } from 'vitest';

import { isCallbackPath } from './AuthGate';

describe('isCallbackPath', () => {
  it('recognises the registered callback route', () => {
    expect(isCallbackPath('/auth/callback')).toBe(true);
    expect(isCallbackPath('/auth/callback/')).toBe(true);
  });

  it('does not treat other routes as the callback', () => {
    expect(isCallbackPath('/')).toBe(false);
    expect(isCallbackPath('/chat')).toBe(false);
    expect(isCallbackPath('/auth/callback-extra')).toBe(false);
  });
});
