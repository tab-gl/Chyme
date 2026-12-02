/**
 * The developer API keys: the unified-endpoint credential.
 *
 * A key is stored only as a hash. The plaintext is shown once, when the key
 * is issued, and is never written anywhere — not by this module, not by
 * the HTTP layer, not by the logs.
 */

import type { Supabase } from './supabase';
import { ErrNotFound, parseUser, stringValue, type User } from './types';
import { parseTime, formatTime } from '../lib/time';

const apiKeyColumns = 'id,user_id,name,prefix,scopes,is_revoked,last_used_at,expires_at,created_at';

/** The stored metadata of a developer API key. `userID` never serializes. */
export interface APIKey {
  id: string;
  /** Owner. Resolves before the owner is known, so it is never exposed. */
  userID: string;
  name: string;
  prefix: string;
  scopes: string[];
  isRevoked: boolean;
  lastUsedAt?: Date;
  expiresAt?: Date;
  createdAt?: Date;
}

/** Parse a database row. The key hash is never part of the result. */
export function parseAPIKey(row: Record<string, unknown> | null): APIKey {
  if (!row) throw ErrNotFound;
  const key: APIKey = {
    id: stringValue(row['id']),
    userID: stringValue(row['user_id']),
    name: stringValue(row['name']),
    prefix: stringValue(row['prefix']),
    scopes: Array.isArray(row['scopes'])
      ? (row['scopes'] as unknown[]).filter((s): s is string => typeof s === 'string')
      : [],
    isRevoked: row['is_revoked'] === true,
  };
  if (!key.id || !key.name) {
    throw new Error('chyme: database is unavailable: the API key row is incomplete');
  }
  const lastUsed = parseTime(stringValue(row['last_used_at']) || undefined);
  if (lastUsed) key.lastUsedAt = lastUsed;
  const expires = parseTime(stringValue(row['expires_at']) || undefined);
  if (expires) key.expiresAt = expires;
  const created = parseTime(stringValue(row['created_at']) || undefined);
  if (created) key.createdAt = created;
  return key;
}

/** InsertAPIKey issues a key for one user. `keyHash` is the HMAC of the plaintext. */
export async function insertAPIKey(
  db: Supabase,
  userID: string,
  input: { name: string; prefix: string; keyHash: string; scopes?: string[]; expiresAt?: Date },
): Promise<APIKey> {
  if (!userID.trim() || !input.name.trim()) {
    throw new Error('chyme: an owner and a name are required to issue a key');
  }
  const row: Record<string, unknown> = {
    user_id: userID,
    name: input.name,
    prefix: input.prefix,
    key_hash: input.keyHash,
    scopes: input.scopes ?? [],
  };
  if (input.expiresAt) row['expires_at'] = formatTime(input.expiresAt);

  const rows = await db.request('POST', '/rest/v1/api_keys', {
    Prefer: 'return=representation',
    body: row,
  });
  if (rows.length === 0) {
    throw new Error('chyme: database is unavailable: the key was not stored');
  }
  return parseAPIKey(rows[0] as Record<string, unknown>);
}

/** ListAPIKeys lists the keys of one user, newest first. */
export async function listAPIKeys(db: Supabase, userID: string): Promise<APIKey[]> {
  if (!userID.trim()) throw new Error('chyme: an owner is required to list keys');
  const query = new URLSearchParams({
    user_id: `eq.${userID}`,
    select: apiKeyColumns,
    order: 'created_at.desc',
  });
  const rows = await db.request('GET', `/rest/v1/api_keys?${query.toString()}`);
  return rows.map((row) => parseAPIKey(row as Record<string, unknown>));
}

/**
 * RevokeAPIKey revokes one key of one user. A key of another developer
 * answers as if it did not exist.
 */
export async function revokeAPIKey(db: Supabase, userID: string, keyID: string): Promise<void> {
  if (!userID.trim() || !keyID.trim()) throw ErrNotFound;
  const query = new URLSearchParams({
    user_id: `eq.${userID}`,
    id: `eq.${keyID}`,
  });
  const rows = await db.request('PATCH', `/rest/v1/api_keys?${query.toString()}`, {
    Prefer: 'return=representation',
    body: { is_revoked: true },
  });
  if (rows.length === 0) throw ErrNotFound;
}

/**
 * APIKeyByHash finds one key by the hash of the plaintext. It bypasses the
 * owner scoping on purpose: a presented key must resolve before its owner
 * is known, and the hash is not guessable.
 */
export async function apiKeyByHash(db: Supabase, keyHash: string): Promise<APIKey> {
  if (!keyHash.trim()) throw ErrNotFound;
  const query = new URLSearchParams({
    key_hash: `eq.${keyHash}`,
    select: apiKeyColumns,
    limit: '1',
  });
  const rows = await db.request('GET', `/rest/v1/api_keys?${query.toString()}`);
  if (rows.length === 0) throw ErrNotFound;
  return parseAPIKey(rows[0] as Record<string, unknown>);
}

/** TouchAPIKeyLastUsed records that the key authenticated a request. Best-effort. */
export async function touchAPIKeyLastUsed(db: Supabase, keyID: string, at: Date): Promise<void> {
  if (!keyID.trim()) return;
  const query = new URLSearchParams({ id: `eq.${keyID}` });
  try {
    await db.request('PATCH', `/rest/v1/api_keys?${query.toString()}`, {
      body: { last_used_at: formatTime(at) },
    });
  } catch {
    // Bookkeeping never fails the request it rides on.
  }
}

/** UserByID returns one user by their Chyme identifier. */
export async function userByID(db: Supabase, userID: string): Promise<User> {
  if (!userID.trim()) throw new Error('chyme: an identifier is required to identify a user');
  const query = new URLSearchParams({
    id: `eq.${userID}`,
    select: 'id,ace_id_sub,email,display_name,avatar_url,created_at,updated_at',
    limit: '1',
  });
  const rows = await db.request('GET', `/rest/v1/users?${query.toString()}`);
  if (rows.length === 0) throw ErrNotFound;
  return parseUser(rows[0] as Record<string, unknown>);
}
