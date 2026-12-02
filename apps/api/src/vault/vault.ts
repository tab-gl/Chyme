/**
 * The Chyme Vault: the provider credentials Chyme holds for a developer.
 *
 * Chyme is a BYOK product, so a credential is the developer's own provider
 * key. Three rules hold everywhere here:
 *
 *   - the plaintext of a credential is never persisted, never logged and
 *     never returned over the API;
 *   - a credential is sealed with AES-256-GCM under a data key that is
 *     itself wrapped by a key-encryption key held outside the database;
 *   - every read and every write is filtered by the owner, which the server
 *     derives from the verified Ace ID identity and never from the request.
 *
 * A credential belonging to one developer is therefore unreadable from
 * another developer's session, and a row moved to another account fails to
 * decrypt instead of decrypting under the wrong owner.
 */

import {
  fingerprint,
  type Keyring,
  ErrNoKey,
  ErrInvalidSeal,
  type Sealed,
} from '../crypto/envelope';
import { decodeBytes, encodeBytes, isDuplicate, type Supabase } from '../store/supabase';
import { parseTime } from '../lib/time';

export const ErrNotFound = new Error('chyme: the credential was not found');
export const ErrExists = new Error(
  'chyme: a credential with that provider and label already exists',
);
export const ErrNoKeyring = new Error('chyme: no master key is configured');
export const ErrInvalidLabel = new Error('chyme: the label must be between 1 and 64 characters');
export const ErrInvalidProvider = new Error('chyme: the provider is missing or not supported');

export interface Credential {
  id: string;
  provider: string;
  label: string;
  /** A short, non-reversible summary of the secret, so two keys can be told apart. */
  fingerprint: string;
  /** The last known state of the credential, such as "unverified" or "verified". */
  status: string;
  last_verified_at?: string;
  /** The last failure, without any secret in it. */
  last_error?: string;
  created_at?: string;
  updated_at?: string;
}

/**
 * Postgres is the vault backed by the Chyme Supabase project.
 *
 * A vault without a keyring cannot seal anything, so every write fails
 * rather than storing a plaintext.
 */
export class PostgresVault {
  constructor(
    private readonly db: Supabase,
    private readonly keyring: Keyring | null,
  ) {
    if (!this.db) throw new Error('chyme: the vault needs a database');
    if (!this.keyring) throw ErrNoKeyring;
  }

  /** List returns the credentials of one user. */
  async list(userID: string): Promise<Credential[]> {
    if (!userID.trim()) throw new Error('chyme: an owner is required');
    const rows = await this.db.listCredentialRows(userID);
    return rows.map((row) => parseCredential(row));
  }

  /** Get returns one credential of one user. */
  async get(userID: string, id: string): Promise<Credential> {
    if (!userID.trim() || !id.trim()) throw ErrNotFound;
    const row = await this.db.credentialRow(userID, id);
    if (!row) throw ErrNotFound;
    return parseCredential(row);
  }

  /** Create seals a secret and stores it for one user. */
  async create(
    userID: string,
    provider: string,
    label: string,
    secret: string,
  ): Promise<Credential> {
    if (!userID.trim()) throw new Error('chyme: an owner is required');
    provider = provider.trim();
    label = label.trim();
    if (!provider) throw ErrInvalidProvider;
    // Go's len() counts bytes; keep the same bound.
    if (!label || new TextEncoder().encode(label).length > 64) throw ErrInvalidLabel;
    if (!secret.trim()) throw new Error('chyme: the credential is empty');

    const keyring = this.keyring as Keyring;
    const sealed = await keyring.seal(
      { userID, provider, label },
      new TextEncoder().encode(secret),
    );

    const row: Record<string, unknown> = {
      user_id: userID,
      provider,
      label,
      ciphertext: encodeBytes(sealed.ciphertext),
      wrapped_dek: encodeBytes(sealed.wrappedDEK),
      nonce: encodeBytes(sealed.nonce),
      key_version: sealed.keyVersion,
      fingerprint: await fingerprint(new TextEncoder().encode(secret)),
      status: 'unverified',
      updated_at: new Date().toISOString(),
    };

    let created: Record<string, unknown>;
    try {
      created = await this.db.insertCredentialRow(row);
    } catch (cause) {
      if (isDuplicate(cause)) throw ErrExists;
      // PostgREST reports an ignored duplicate as an empty representation;
      // the store surfaces that as "the credential was not stored".
      if (cause instanceof Error && cause.message.includes('the credential was not stored')) {
        throw ErrExists;
      }
      throw cause;
    }
    return parseCredential(created);
  }

  /** Delete removes one credential of one user. */
  async delete(userID: string, id: string): Promise<void> {
    if (!userID.trim() || !id.trim()) throw ErrNotFound;
    await this.db.deleteCredentialRow(userID, id);
  }

  /**
   * Secret returns the plaintext of one credential of one user.
   *
   * The caller must not log it or send it to a client. It exists so the
   * chat and API paths can present a credential to its provider.
   */
  async secret(userID: string, id: string): Promise<string> {
    const row = await this.credentialRow(userID, id);
    return this.open(row);
  }

  /**
   * SecretFor returns the plaintext of the credential with a provider and
   * a label. An empty label means the developer's only credential for
   * that provider.
   */
  async secretFor(userID: string, provider: string, label: string): Promise<string> {
    if (!userID.trim() || !provider.trim()) throw ErrNotFound;
    label = label.trim();
    if (!label) {
      const credentials = await this.list(userID);
      for (const credential of credentials) {
        if (credential.provider === provider) {
          return this.secret(userID, credential.id);
        }
      }
      throw ErrNotFound;
    }
    const row = await this.credentialRowByLabel(userID, provider, label);
    return this.open(row);
  }

  /** MarkVerified records that a credential reached its provider. */
  async markVerified(userID: string, id: string): Promise<void> {
    const now = new Date().toISOString();
    await this.db.updateCredentialRow(userID, id, {
      status: 'verified',
      last_verified_at: now,
      last_error: null,
      updated_at: now,
    });
  }

  /** MarkFailed records a failure, without ever holding a secret. */
  async markFailed(userID: string, id: string, reason: string): Promise<void> {
    await this.db.updateCredentialRow(userID, id, {
      status: 'failed',
      last_error: sanitizeReason(reason),
      updated_at: new Date().toISOString(),
    });
  }

  // --- internals -----------------------------------------------------------

  private async credentialRow(userID: string, id: string): Promise<Record<string, unknown>> {
    const row = await this.db.credentialRow(userID, id);
    if (!row) throw ErrNotFound;
    return row;
  }

  private async credentialRowByLabel(
    userID: string,
    provider: string,
    label: string,
  ): Promise<Record<string, unknown>> {
    const rows = await this.db.listCredentialRows(userID);
    for (const row of rows) {
      const rowProvider = typeof row['provider'] === 'string' ? row['provider'] : '';
      const rowLabel = typeof row['label'] === 'string' ? row['label'] : '';
      if (rowProvider === provider && rowLabel === label) {
        return row;
      }
    }
    throw ErrNotFound;
  }

  private async open(row: Record<string, unknown>): Promise<string> {
    if (!row) throw ErrNotFound;
    const userID = typeof row['user_id'] === 'string' ? row['user_id'] : '';
    const provider = typeof row['provider'] === 'string' ? row['provider'] : '';
    const label = typeof row['label'] === 'string' ? row['label'] : '';
    const version = typeof row['key_version'] === 'string' ? row['key_version'] : '';

    let ciphertext: Uint8Array;
    let wrappedDEK: Uint8Array;
    let nonce: Uint8Array;
    try {
      ciphertext = decodeBytes(row['ciphertext']);
      wrappedDEK = decodeBytes(row['wrapped_dek']);
      nonce = decodeBytes(row['nonce']);
    } catch {
      throw new Error(
        'chyme: the sealed value could not be decrypted: the credential is malformed',
      );
    }

    const keyring = this.keyring as Keyring;
    const sealed: Sealed = { ciphertext, wrappedDEK, nonce, keyVersion: version };
    const plaintext = await keyring.open({ userID, provider, label }, sealed);
    return new TextDecoder().decode(plaintext);
  }
}

/** parseCredential maps a database row to a Credential. */
export function parseCredential(row: Record<string, unknown> | null): Credential {
  if (!row) throw ErrNotFound;
  const credential: Credential = {
    id: typeof row['id'] === 'string' ? row['id'] : '',
    provider: typeof row['provider'] === 'string' ? row['provider'] : '',
    label: typeof row['label'] === 'string' ? row['label'] : '',
    fingerprint: typeof row['fingerprint'] === 'string' ? row['fingerprint'] : '',
    status: typeof row['status'] === 'string' ? row['status'] : '',
  };
  if (!credential.id || !credential.provider) {
    throw new Error('chyme: database is unavailable: the credential row is incomplete');
  }
  const lastError = typeof row['last_error'] === 'string' ? row['last_error'] : '';
  if (lastError) credential.last_error = lastError;
  const verified = parseTime(
    typeof row['last_verified_at'] === 'string' ? row['last_verified_at'] : undefined,
  );
  if (verified) credential.last_verified_at = verified.toISOString();
  const created = parseTime(typeof row['created_at'] === 'string' ? row['created_at'] : undefined);
  if (created) credential.created_at = created.toISOString();
  const updated = parseTime(typeof row['updated_at'] === 'string' ? row['updated_at'] : undefined);
  if (updated) credential.updated_at = updated.toISOString();
  return credential;
}

/**
 * Sanitize a failure reason so it stays short and free of anything that
 * could be a credential.
 */
export function sanitizeReason(reason: string): string {
  let trimmed = reason.trim();
  if (!trimmed) return '';
  if (trimmed.length > 200) trimmed = trimmed.slice(0, 200);
  return trimmed.split('\n').join(' ').split('\r').join(' ').split('\t').join(' ');
}

export { ErrNoKey, ErrInvalidSeal };
