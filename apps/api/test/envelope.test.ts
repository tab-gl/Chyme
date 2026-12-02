import { describe, expect, it } from 'vitest';
import {
  aadBytes,
  base64UrlDecode,
  base64UrlEncode,
  fingerprint,
  Keyring,
  type Context,
} from '../src/crypto/envelope';

const masterKey = (): Uint8Array => {
  const key = new Uint8Array(32);
  for (let i = 0; i < key.length; i++) key[i] = (i * 7 + 13) & 0xff;
  return key;
};

const context: Context = { userID: 'user-1', provider: 'openai', label: 'personal' };

const keyring = () => new Keyring('v1', new Map([['v1', masterKey()]]));

describe('envelope encryption', () => {
  it('seals and opens a secret round-trip', async () => {
    const ring = keyring();
    const secret = new TextEncoder().encode('sk-test-1234567890');
    const sealed = await ring.seal(context, secret);

    expect(sealed.keyVersion).toBe('v1');
    expect(sealed.ciphertext.length).toBeGreaterThan(0);
    expect(sealed.wrappedDEK.length).toBe(12 + 32 + 16); // nonce + dek + gcm tag
    expect(sealed.nonce.length).toBe(12);

    const opened = await ring.open(context, sealed);
    expect(new TextDecoder().decode(opened)).toBe('sk-test-1234567890');
  });

  it('refuses to open under a different context (user id is part of the AAD)', async () => {
    const ring = keyring();
    const sealed = await ring.seal(context, new TextEncoder().encode('sk-secret'));
    const other = { ...context, userID: 'user-2' };
    await expect(ring.open(other, sealed)).rejects.toThrow();
  });

  it('refuses to open with a different label', async () => {
    const ring = keyring();
    const sealed = await ring.seal(context, new TextEncoder().encode('sk-secret'));
    await expect(ring.open({ ...context, label: 'work' }, sealed)).rejects.toThrow();
  });

  it('refuses to open with a different provider', async () => {
    const ring = keyring();
    const sealed = await ring.seal(context, new TextEncoder().encode('sk-secret'));
    await expect(ring.open({ ...context, provider: 'gemini' }, sealed)).rejects.toThrow();
  });

  it('refuses to open with a different key-encryption key', async () => {
    const ring = keyring();
    const sealed = await ring.seal(context, new TextEncoder().encode('sk-secret'));
    const otherKey = new Uint8Array(32).fill(0xab);
    const otherRing = new Keyring('v1', new Map([['v1', otherKey]]));
    await expect(otherRing.open(context, sealed)).rejects.toThrow();
  });

  it('refuses to open under an unknown key version', async () => {
    const ring = keyring();
    const sealed = await ring.seal(context, new TextEncoder().encode('sk-secret'));
    const rotated = new Keyring('v2', new Map([['v2', new Uint8Array(32).fill(1)]]));
    await expect(rotated.open(context, sealed)).rejects.toThrow();
  });

  it('refuses tampered ciphertext', async () => {
    const ring = keyring();
    const sealed = await ring.seal(context, new TextEncoder().encode('sk-secret'));
    sealed.ciphertext[0] = (sealed.ciphertext[0] ?? 0) ^ 0x01;
    await expect(ring.open(context, sealed)).rejects.toThrow();
  });

  it('a sealed record cannot be moved to another user by copying the row', async () => {
    // The row is copied from user-1 to user-2 (both ciphertext and wrapped DEK).
    // The AAD binds user id, provider, label and key version, so the copy fails to decrypt.
    const ring = keyring();
    const sealed = await ring.seal(context, new TextEncoder().encode('sk-secret'));
    const copied = { ...sealed, ciphertext: new Uint8Array(sealed.ciphertext) };
    await expect(ring.open({ ...context, userID: 'user-2' }, copied)).rejects.toThrow();
  });

  it('produces a stable base64url fingerprint of 8 bytes', async () => {
    const secret = new TextEncoder().encode('sk-fingerprint');
    const one = await fingerprint(secret);
    const two = await fingerprint(secret);
    expect(one).toBe(two);
    expect(base64UrlDecode(one).length).toBe(8);
  });

  it('base64url round-trips arbitrary bytes', () => {
    const bytes = crypto.getRandomValues(new Uint8Array(64));
    expect(base64UrlDecode(base64UrlEncode(bytes))).toEqual(bytes);
  });

  it('AAD is the user id, provider, label and key version separated by NUL', () => {
    expect(new TextDecoder().decode(aadBytes(context, 'v1'))).toBe(
      'user-1\x00openai\x00personal\x00v1',
    );
  });
});
