/**
 * A small PostgREST client for the Chyme tables.
 *
 * The browser never talks to Supabase directly. The API is the only writer,
 * it uses the service role, and Row Level Security is enabled on every
 * table with no client-facing policy — so a leaked browser key cannot read
 * another user's rows.
 *
 * Only the service role key is used here. It never leaves the API process
 * and is never written to a log.
 */

import {
  ErrConflict,
  ErrNotFound,
  ErrUnavailable,
  parseUser,
  stringValue,
  type User,
} from './types';
import { formatTime } from '../lib/time';

export { ErrConflict, ErrNotFound, ErrUnavailable };
export type { User } from './types';

export const CredentialColumns =
  'id,user_id,provider,label,ciphertext,wrapped_dek,nonce,key_version,fingerprint,status,last_verified_at,last_error,created_at,updated_at';

export interface SupabaseOptions {
  /** Project REST endpoint, for example https://<project-ref>.supabase.co */
  url: string;
  /** The server-only key. It is never sent to a browser. */
  serviceRoleKey: string;
  /** Bound for every database call. Defaults to 10 seconds. */
  timeoutMs?: number;
}

export class Supabase {
  private readonly baseURL: string;
  private readonly serviceKey: string;
  private readonly timeoutMs: number;

  constructor(options: SupabaseOptions) {
    const baseURL = options.url.trim().replace(/\/+$/, '');
    if (!baseURL) throw new Error('chyme: a Supabase URL is required');
    let parsed: URL;
    try {
      parsed = new URL(baseURL);
    } catch {
      throw new Error('chyme: the Supabase URL is not a valid URL');
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      throw new Error('chyme: the Supabase URL must use http or https');
    }
    if (!parsed.host) throw new Error('chyme: the Supabase URL is not a valid URL');
    const serviceKey = options.serviceRoleKey.trim();
    if (!serviceKey) throw new Error('chyme: a Supabase service role key is required');

    this.baseURL = baseURL;
    this.serviceKey = serviceKey;
    this.timeoutMs = options.timeoutMs ?? 10_000;
  }

  /**
   * EnsureUser returns the Chyme user for an Ace ID subject, creating it on
   * first sight.
   *
   * The subject is the only key. Email and display name are presentation
   * data that Ace ID may change or withhold, so they are refreshed on every
   * call and never used for identification.
   */
  async ensureUser(
    subject: string,
    email: string | undefined,
    displayName: string | undefined,
    avatarURL: string | undefined,
  ): Promise<User> {
    if (!subject.trim()) {
      throw new Error('chyme: a subject is required to identify a user');
    }
    const now = formatTime(new Date());
    const payload: Record<string, unknown> = {
      ace_id_sub: subject,
      updated_at: now,
    };
    if (email) payload['email'] = email;
    if (displayName) payload['display_name'] = displayName;
    if (avatarURL) payload['avatar_url'] = avatarURL;

    const rows = await this.request('POST', '/rest/v1/users?on_conflict=ace_id_sub', {
      Prefer: 'resolution=merge-duplicates,return=representation',
      body: payload,
    });
    if (rows.length === 0) throw ErrNotFound;
    return parseUser(rows[0] as Record<string, unknown>);
  }

  /** UserBySubject returns the Chyme user for an Ace ID subject. */
  async userBySubject(subject: string): Promise<User> {
    if (!subject.trim()) {
      throw new Error('chyme: a subject is required to identify a user');
    }
    const query = new URLSearchParams({
      ace_id_sub: `eq.${subject}`,
      select: 'id,ace_id_sub,email,display_name,avatar_url,created_at,updated_at',
      limit: '1',
    });
    const rows = await this.request('GET', `/rest/v1/users?${query.toString()}`);
    if (rows.length === 0) throw ErrNotFound;
    return parseUser(rows[0] as Record<string, unknown>);
  }

  // --- Provider credentials -----------------------------------------------

  async listCredentialRows(userID: string): Promise<Record<string, unknown>[]> {
    if (!userID.trim()) throw new Error('chyme: an owner is required');
    const query = new URLSearchParams({
      user_id: `eq.${userID}`,
      select: CredentialColumns,
      order: 'created_at.asc',
    });
    return this.request('GET', `/rest/v1/provider_credentials?${query.toString()}`);
  }

  /** CredentialRow returns one credential row of one user, or null. */
  async credentialRow(userID: string, id: string): Promise<Record<string, unknown> | null> {
    if (!userID.trim() || !id.trim()) return null;
    const query = new URLSearchParams({
      user_id: `eq.${userID}`,
      id: `eq.${id}`,
      select: CredentialColumns,
      limit: '1',
    });
    const rows = await this.request('GET', `/rest/v1/provider_credentials?${query.toString()}`);
    return rows.length === 0 ? null : (rows[0] as Record<string, unknown>);
  }

  async insertCredentialRow(row: Record<string, unknown>): Promise<Record<string, unknown>> {
    const rows = await this.request(
      'POST',
      '/rest/v1/provider_credentials?on_conflict=user_id,provider,label',
      {
        Prefer: 'resolution=ignore-duplicates,return=representation',
        body: row,
      },
    );
    if (rows.length === 0) {
      throw new Error('chyme: database is unavailable: the credential was not stored');
    }
    return rows[0] as Record<string, unknown>;
  }

  async deleteCredentialRow(userID: string, id: string): Promise<void> {
    if (!userID.trim() || !id.trim()) throw ErrNotFound;
    const query = new URLSearchParams({
      user_id: `eq.${userID}`,
      id: `eq.${id}`,
    });
    await this.request('DELETE', `/rest/v1/provider_credentials?${query.toString()}`);
  }

  async updateCredentialRow(
    userID: string,
    id: string,
    changes: Record<string, unknown>,
  ): Promise<void> {
    if (!userID.trim() || !id.trim()) throw ErrNotFound;
    const query = new URLSearchParams({
      user_id: `eq.${userID}`,
      id: `eq.${id}`,
    });
    await this.request('PATCH', `/rest/v1/provider_credentials?${query.toString()}`, {
      body: changes,
    });
  }

  /**
   * Probe answers whether the database answers at all, within a tight bound.
   *
   * Used by the readiness probe: a deployment whose database is configured
   * but unreachable is not ready to serve, however healthy the process is.
   * Any failure — timeout, network, non-2xx — throws.
   */
  async probe(timeoutMs = 2_000): Promise<void> {
    await this.request('GET', '/rest/v1/users?select=id&limit=1', { timeoutMs });
  }

  // --- PostgREST plumbing --------------------------------------------------

  /**
   * Performs a PostgREST request and decodes the returned rows.
   *
   * Errors from Supabase never carry the service role key, and the response
   * body is bounded so a misbehaving endpoint cannot exhaust memory.
   */
  async request(
    method: string,
    path: string,
    options: { Prefer?: string; body?: unknown; timeoutMs?: number } = {},
  ): Promise<Record<string, unknown>[]> {
    const endpoint = this.baseURL + path;
    const headers: Record<string, string> = {
      apikey: this.serviceKey,
      Authorization: `Bearer ${this.serviceKey}`,
      Accept: 'application/json',
    };
    if (options.body !== undefined) headers['Content-Type'] = 'application/json';
    if (options.Prefer) headers['Prefer'] = options.Prefer;

    let response: Response;
    try {
      response = await fetch(endpoint, {
        method,
        headers,
        body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
        signal: AbortSignal.timeout(options.timeoutMs ?? this.timeoutMs),
      });
    } catch (cause) {
      throw new Error('chyme: database is unavailable: the database could not be reached', {
        cause,
      });
    }

    let payload: string;
    try {
      payload = await readBoundedText(response, 1 << 20);
    } catch {
      throw new Error('chyme: database is unavailable: the response could not be read');
    }

    if (response.status === 409) {
      throw ErrConflict;
    }
    if (response.status < 200 || response.status >= 300) {
      throw new Error(
        `chyme: database is unavailable: the database responded with status ${response.status}`,
      );
    }
    if (!payload.trim()) return [];

    let decoded: unknown;
    try {
      decoded = JSON.parse(payload);
    } catch {
      throw new Error('chyme: database is unavailable: the response was not valid JSON');
    }
    if (Array.isArray(decoded)) return decoded as Record<string, unknown>[];
    if (decoded && typeof decoded === 'object') {
      return [decoded as Record<string, unknown>];
    }
    return [];
  }
}

/** Read a body with a hard byte cap. Throws when the body exceeds it. */
export async function readBoundedText(response: Response, limit: number): Promise<string> {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let received = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        received += value.byteLength;
        if (received > limit) throw new Error('chyme: the response was too large');
        chunks.push(value);
      }
    }
  } finally {
    try {
      await reader.cancel();
    } catch {
      // best effort
    }
  }
  const out = new Uint8Array(received);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(out);
}

/** Encode bytes the way PostgREST expects binary data. */
export function encodeBytes(value: Uint8Array): string {
  let hex = '';
  for (const byte of value) hex += byte.toString(16).padStart(2, '0');
  return `\\x${hex}`;
}

/**
 * Decode binary data from a PostgREST row.
 *
 * The value is a hex string with the `\x` prefix. A value that is not in
 * that form is refused rather than guessed at.
 */
export function decodeBytes(value: unknown): Uint8Array {
  if (typeof value !== 'string') {
    throw new Error('chyme: the value is not binary data');
  }
  const trimmed = value.startsWith('\\x') ? value.slice(2) : value;
  if (trimmed.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(trimmed)) {
    throw new Error('chyme: the value is not binary data');
  }
  const out = new Uint8Array(trimmed.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = Number.parseInt(trimmed.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

/** True when the error is the database's unique violation. */
export function isDuplicate(error: unknown): boolean {
  if (!error) return false;
  if (error instanceof Error) {
    if (error === ErrConflict) return true;
    return error.message.toLowerCase().includes('duplicate');
  }
  return false;
}

export { stringValue };
