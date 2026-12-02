/**
 * Vault tests: the credential path, end to end in memory.
 *
 * The database is stubbed with an in-memory PostgREST table. What is proven
 * here is the thing the vault exists for: a provider key never appears in a
 * response, never appears in the bytes that reach the database, cannot be
 * read by another user, and fails to decrypt when the sealed record was
 * tampered with — by anyone, including someone holding the service key.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { Keyring } from '../src/crypto/envelope';
import { Supabase, encodeBytes } from '../src/store/supabase';
import { PostgresVault, ErrExists } from '../src/vault/vault';

const USER_A = 'user-vault-a';
const USER_B = 'user-vault-b';
const SECRET = 'sk-live-provider-key-that-must-never-appear-in-plaintext';

interface CredentialRow {
  id: string;
  user_id: string;
  provider: string;
  label: string;
  ciphertext: string;
  wrapped_dek: string;
  nonce: string;
  key_version: string;
  fingerprint: string;
  status: string;
  last_verified_at?: string;
  last_error?: string | null;
  created_at: string;
  updated_at: string;
}

function databaseStub(rows: CredentialRow[] = []) {
  let counter = 0;
  const handle = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.href
          : (input as unknown as { url: string }).url;
    const method = (init?.method ?? 'GET').toUpperCase();
    const json = (status: number, body: unknown): Response =>
      new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json' },
      });
    const bodyText = init?.body ? String(init.body) : '';
    const body = bodyText ? (JSON.parse(bodyText) as Record<string, unknown>) : null;
    const params = new URL(url).searchParams;

    if (method === 'GET') {
      let filtered = [...rows];
      for (const [column, values] of params.entries()) {
        if (column === 'select' || column === 'order' || column === 'limit') continue;
        if (values.startsWith('eq.')) {
          const wanted = values.slice(3);
          filtered = filtered.filter(
            (row) => String(row[column as keyof CredentialRow] ?? '') === wanted,
          );
        }
      }
      if (params.get('limit') === '1') filtered = filtered.slice(0, 1);
      return json(200, filtered);
    }
    if (method === 'POST' && body) {
      const conflict = filteredFind(rows, body);
      if (conflict) return json(201, []); // PostgREST: ignore-duplicates → empty representation
      counter += 1;
      const row: CredentialRow = {
        id: `cred-${counter}`,
        user_id: String(body['user_id'] ?? ''),
        provider: String(body['provider'] ?? ''),
        label: String(body['label'] ?? ''),
        ciphertext: String(body['ciphertext'] ?? ''),
        wrapped_dek: String(body['wrapped_dek'] ?? ''),
        nonce: String(body['nonce'] ?? ''),
        key_version: String(body['key_version'] ?? ''),
        fingerprint: String(body['fingerprint'] ?? ''),
        status: String(body['status'] ?? 'unverified'),
        created_at: '2026-01-01T00:00:00Z',
        updated_at: '2026-01-01T00:00:00Z',
      };
      rows.push(row);
      return json(201, [row]);
    }
    if (method === 'DELETE') {
      for (const [column, values] of params.entries()) {
        if (values.startsWith('eq.')) {
          const wanted = values.slice(3);
          for (let i = rows.length - 1; i >= 0; i -= 1) {
            const row = rows[i];
            if (row && String(row[column as keyof CredentialRow] ?? '') === wanted)
              rows.splice(i, 1);
          }
        }
      }
      return json(204, null);
    }
    if (method === 'PATCH' && body) {
      for (const [column, values] of params.entries()) {
        if (values.startsWith('eq.')) {
          const wanted = values.slice(3);
          for (const row of rows) {
            if (String(row[column as keyof CredentialRow] ?? '') === wanted)
              Object.assign(row, body);
          }
        }
      }
      return json(204, null);
    }
    return json(404, { message: 'not found' });
  };
  return { rows, handle };
}

function filteredFind(
  rows: CredentialRow[],
  body: Record<string, unknown>,
): CredentialRow | undefined {
  return rows.find(
    (row) =>
      row.user_id === body['user_id'] &&
      row.provider === body['provider'] &&
      row.label === body['label'],
  );
}

const keyring = () => new Keyring('v1', new Map([['v1', new Uint8Array(32).fill(9)]]));

describe('the vault', () => {
  let stub: ReturnType<typeof databaseStub>;
  let vault: PostgresVault;

  beforeEach(() => {
    stub = databaseStub([]);
    vi.stubGlobal('fetch', stub.handle);
    vault = new PostgresVault(
      new Supabase({ url: 'https://stub.test', serviceRoleKey: 'service-key' }),
      keyring(),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('stores a credential sealed: no plaintext in the row, ever', async () => {
    const credential = await vault.create(USER_A, 'openai', 'default', SECRET);
    expect(credential.fingerprint).toBeTruthy();
    expect(credential.status).toBe('unverified');

    expect(stub.rows).toHaveLength(1);
    const row = stub.rows[0];
    if (!row) throw new Error('expected a stored row');
    const plainHex = [...new TextEncoder().encode(SECRET)]
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
    expect(JSON.stringify(row)).not.toContain(SECRET);
    // The ciphertext is hex; the secret's own bytes never appear in it.
    expect(row.ciphertext.toLowerCase()).not.toContain(plainHex);
    expect(row.wrapped_dek).not.toEqual(row.nonce);
  });

  it('lists metadata without the sealed bytes', async () => {
    await vault.create(USER_A, 'openai', 'default', SECRET);
    const credentials = await vault.list(USER_A);
    expect(credentials).toHaveLength(1);
    expect(JSON.stringify(credentials)).not.toContain('ciphertext');
    expect(JSON.stringify(credentials)).not.toContain('wrapped_dek');
    expect(JSON.stringify(credentials)).not.toContain(SECRET);
  });

  it('reads the plaintext back for the owner', async () => {
    const created = await vault.create(USER_A, 'openai', 'default', SECRET);
    expect(await vault.secret(USER_A, created.id)).toBe(SECRET);
  });

  it('refuses to read another user’s credential', async () => {
    const created = await vault.create(USER_A, 'openai', 'default', SECRET);
    await expect(vault.secret(USER_B, created.id)).rejects.toThrow(/not found/i);
    expect(await vault.list(USER_B)).toEqual([]);
  });

  it('fails to open a tampered ciphertext instead of returning garbage', async () => {
    const created = await vault.create(USER_A, 'openai', 'default', SECRET);
    const stored = stub.rows[0];
    if (!stored) throw new Error('expected a stored row');
    const bytes = decodeHex(stored.ciphertext);
    bytes[0] = (bytes[0] ?? 0) ^ 0xff;
    stored.ciphertext = encodeBytes(bytes);
    await expect(vault.secret(USER_A, created.id)).rejects.toThrow();
  });

  it('fails to open a record whose owner was rewritten', async () => {
    const created = await vault.create(USER_A, 'openai', 'default', SECRET);
    // Simulate a copied row landing under another user account.
    const stored = stub.rows[0];
    if (!stored) throw new Error('expected a stored row');
    stored.user_id = USER_B;
    await expect(vault.secret(USER_B, created.id)).rejects.toThrow();
  });

  it('fails closed with an unknown KEK version', async () => {
    const created = await vault.create(USER_A, 'openai', 'default', SECRET);
    const otherKeyring = new Keyring('v2', new Map([['v2', new Uint8Array(32).fill(4)]]));
    const other = new PostgresVault(
      new Supabase({ url: 'https://stub.test', serviceRoleKey: 'service-key' }),
      otherKeyring,
    );
    await expect(other.secret(USER_A, created.id)).rejects.toThrow();
  });

  it('reports a duplicate label as ErrExists instead of storing a second row', async () => {
    await vault.create(USER_A, 'openai', 'default', SECRET);
    await expect(vault.create(USER_A, 'openai', 'default', 'different-secret')).rejects.toBe(
      ErrExists,
    );
    expect(stub.rows).toHaveLength(1);
  });
});

function decodeHex(value: string): Uint8Array {
  const trimmed = value.startsWith('\\x') ? value.slice(2) : value;
  const out = new Uint8Array(trimmed.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = Number.parseInt(trimmed.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}
