/**
 * Envelope encryption for the provider credentials Chyme stores.
 *
 * Chyme is a BYOK product: the keys a developer connects belong to them, so
 * Chyme must be able to hold them without ever being able to read them back
 * in the clear. Two layers of AES-256-GCM provide that:
 *
 *   - a per-credential data key (DEK) encrypts the credential itself;
 *   - a key-encryption key (KEK), held outside the database, wraps the DEK.
 *
 * The database therefore never holds anything that can decrypt a credential
 * on its own. Every ciphertext is bound to the record it belongs to through
 * the additional authenticated data (AAD), so a credential moved to another
 * user, provider or label fails to decrypt instead of decrypting under the
 * wrong owner.
 *
 * In the Worker the seal/open operations run on WebCrypto, which is the
 * same AES-256-GCM primitive with a constant-time implementation.
 */

export const KEY_SIZE = 32;
export const NONCE_SIZE = 12;

export const ErrNoKey = new Error('chyme: no key-encryption key for this version');
export const ErrInvalidSeal = new Error('chyme: the sealed value is malformed');
/**
 * The ciphertext could not be authenticated. Covers a wrong key, a tampered
 * record and a record moved to another owner: the caller learns nothing
 * about which.
 */
export const ErrDecryptFailed = new Error('chyme: the sealed value could not be decrypted');
export const ErrWrongKeySize = new Error('chyme: the key must be 256 bits');

/** The record a sealed value is bound to. */
export interface Context {
  userID: string;
  provider: string;
  label: string;
}

/** A wrapped key-encryption key, one per version. */
export class Keyring {
  private readonly keys: Map<string, Uint8Array>;
  readonly active: string;

  constructor(active: string, keys: Map<string, Uint8Array>) {
    if (!active) throw new Error('chyme: an active key version is required');
    if (keys.size === 0) throw new Error('chyme: at least one key-encryption key is required');
    const copied = new Map<string, Uint8Array>();
    for (const [version, key] of keys) {
      if (key.length !== KEY_SIZE) {
        throw new Error(`chyme: ${ErrWrongKeySize.message} (version ${version})`);
      }
      copied.set(version, new Uint8Array(key));
    }
    if (!copied.has(active)) {
      throw new Error(`chyme: the active key version "${active}" has no key`);
    }
    this.keys = copied;
    this.active = active;
  }

  activeVersion(): string {
    return this.active;
  }

  versions(): string[] {
    return [...this.keys.keys()];
  }

  /** Encrypt a credential under a fresh data key. */
  async seal(ctx: Context, plaintext: Uint8Array): Promise<Sealed> {
    validateContext(ctx);
    const kek = this.keys.get(this.active);
    if (!kek) throw ErrNoKey;

    const dek = crypto.getRandomValues(new Uint8Array(KEY_SIZE));
    const aad = aadBytes(ctx, this.active);

    // The data key is bound to the record, so a wrapped key cannot be
    // moved to another user, provider or label.
    const wrappedDEK = await sealWithFreshNonce(kek, dek, aad);

    const nonce = crypto.getRandomValues(new Uint8Array(NONCE_SIZE));
    const ciphertext = await gcmSeal(dek, nonce, plaintext, aad);

    return { ciphertext, wrappedDEK, nonce, keyVersion: this.active };
  }

  /**
   * The HMAC-SHA256 of a developer API key under the active
   * key-encryption key, with a domain separator.
   *
   * The database stores only this hash: the key itself is shown once, at
   * creation, and never kept. A leaked database therefore yields hashes
   * that cannot be replayed or reversed, and the key-encryption key stays
   * the only other input an attacker would need.
   */
  async developerKeyHash(key: string): Promise<string> {
    const kek = this.keys.get(this.active);
    if (!kek) throw ErrNoKey;

    const hmacKey = await crypto.subtle.importKey(
      'raw',
      kek as BufferSource,
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign'],
    );
    const signature = await crypto.subtle.sign(
      'HMAC',
      hmacKey,
      new TextEncoder().encode(`chyme:api-key:v1:${key}`),
    );
    return [...new Uint8Array(signature)]
      .map((byte) => byte.toString(16).padStart(2, '0'))
      .join('');
  }

  /**
   * Decrypt a credential. Fails when the KEK is unknown, when the
   * ciphertext was tampered with, or when the record belongs to somebody
   * else; the error never says which.
   */
  async open(ctx: Context, sealed: Sealed | null): Promise<Uint8Array> {
    validateContext(ctx);
    if (!sealed) throw ErrInvalidSeal;
    if (
      sealed.ciphertext.length === 0 ||
      sealed.wrappedDEK.length === 0 ||
      sealed.nonce.length !== NONCE_SIZE ||
      !sealed.keyVersion
    ) {
      throw ErrInvalidSeal;
    }

    const kek = this.keys.get(sealed.keyVersion);
    if (!kek) throw ErrNoKey;

    const aad = aadBytes(ctx, sealed.keyVersion);
    const dek = await gcmOpenWithPrefixedNonce(kek, sealed.wrappedDEK, aad);
    if (!dek) throw ErrDecryptFailed;

    const plaintext = await gcmOpen(dek, sealed.nonce, sealed.ciphertext, aad);
    if (!plaintext) throw ErrDecryptFailed;
    return plaintext;
  }
}

export interface Sealed {
  ciphertext: Uint8Array;
  wrappedDEK: Uint8Array;
  nonce: Uint8Array;
  keyVersion: string;
}

/**
 * A short, non-reversible identifier for a credential: the first 8 bytes of
 * its SHA-256 digest, base64url encoded. Lets Chyme recognise a credential
 * it has already seen without ever storing or showing the key.
 */
export async function fingerprint(plaintext: Uint8Array): Promise<string> {
  const sum = new Uint8Array(await crypto.subtle.digest('SHA-256', plaintext as BufferSource));
  return base64UrlEncode(sum.slice(0, 8));
}

export function validateContext(ctx: Context): void {
  if (!ctx.userID.trim()) throw new Error('chyme: the credential owner is required');
  if (!ctx.provider.trim()) throw new Error('chyme: the credential provider is required');
  if (!ctx.label.trim()) throw new Error('chyme: the credential label is required');
}

/** aad builds the additional authenticated data of a sealed value. */
export function aadBytes(ctx: Context, version: string): Uint8Array {
  return new TextEncoder().encode([ctx.userID, ctx.provider, ctx.label, version].join('\x00'));
}

const importAesKey = (key: Uint8Array) =>
  crypto.subtle.importKey('raw', key as BufferSource, { name: 'AES-GCM' }, false, [
    'encrypt',
    'decrypt',
  ]);

/** sealWithFreshNonce encrypts with a fresh nonce and returns nonce||ciphertext. */
async function sealWithFreshNonce(
  key: Uint8Array,
  plaintext: Uint8Array,
  aad: Uint8Array,
): Promise<Uint8Array> {
  const nonce = crypto.getRandomValues(new Uint8Array(NONCE_SIZE));
  const ciphertext = await gcmSeal(key, nonce, plaintext, aad);
  const out = new Uint8Array(NONCE_SIZE + ciphertext.length);
  out.set(nonce, 0);
  out.set(ciphertext, NONCE_SIZE);
  return out;
}

/** gcmSeal encrypts with the given nonce. */
async function gcmSeal(
  key: Uint8Array,
  nonce: Uint8Array,
  plaintext: Uint8Array,
  aad: Uint8Array,
): Promise<Uint8Array> {
  if (key.length !== KEY_SIZE) throw ErrWrongKeySize;
  const aesKey = await importAesKey(key);
  const out = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: nonce as BufferSource, additionalData: aad as BufferSource },
    aesKey,
    plaintext as BufferSource,
  );
  return new Uint8Array(out);
}

/** gcmOpen decrypts with the given nonce. */
async function gcmOpen(
  key: Uint8Array,
  nonce: Uint8Array,
  ciphertext: Uint8Array,
  aad: Uint8Array,
): Promise<Uint8Array | null> {
  if (key.length !== KEY_SIZE) throw ErrWrongKeySize;
  try {
    const aesKey = await importAesKey(key);
    const out = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: nonce as BufferSource, additionalData: aad as BufferSource },
      aesKey,
      ciphertext as BufferSource,
    );
    return new Uint8Array(out);
  } catch {
    return null;
  }
}

/** gcmOpenWithPrefixedNonce opens nonce||ciphertext. */
async function gcmOpenWithPrefixedNonce(
  key: Uint8Array,
  sealed: Uint8Array,
  aad: Uint8Array,
): Promise<Uint8Array | null> {
  if (sealed.length < NONCE_SIZE) return null;
  return gcmOpen(key, sealed.slice(0, NONCE_SIZE), sealed.slice(NONCE_SIZE), aad);
}

export function base64UrlEncode(bytes: Uint8Array): string {
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function base64UrlDecode(value: string): Uint8Array {
  const padded =
    value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (value.length % 4)) % 4);
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}
