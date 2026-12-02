/**
 * Developer API key routes and key authentication.
 *
 * The identity provider and the database are stubbed: the provider hands
 * out one valid token, the database keeps the tables in memory. The whole
 * flow — issue, list, authenticate with the key, revoke, rejected after
 * revocation — runs against the real router and the real middleware.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createApp } from '../src/app';
import { Keyring } from '../src/crypto/envelope';
import type { Bindings } from '../src/env';
import type { Identity } from '../src/oidc/verifier';
import { Supabase } from '../src/store/supabase';
import type { User } from '../src/store/types';

const TEST_USER: User = {
  id: 'user-ace-subject-1',
  ace_id_sub: 'ace-subject-1',
  email: 'person@example.com',
  display_name: 'Test Person',
  avatar_url: '',
};

const OTHER_USER: User = {
  id: 'user-ace-subject-2',
  ace_id_sub: 'ace-subject-2',
  email: 'other@example.com',
  display_name: 'Other Person',
  avatar_url: '',
};

interface ApiKeyRow {
  id: string;
  user_id: string;
  name: string;
  prefix: string;
  key_hash: string;
  scopes: string[];
  is_revoked: boolean;
  last_used_at?: string;
  expires_at?: string;
  created_at: string;
}

/** An in-memory PostgREST stub for the users and api_keys tables. */
function databaseStub() {
  const apiKeys: ApiKeyRow[] = [];
  let counter = 0;
  const requests: Array<{ method: string; path: string }> = [];

  const handle = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.href
          : (input as unknown as { url: string }).url;
    const method = (init?.method ?? 'GET').toUpperCase();
    requests.push({ method, path: new URL(url).pathname + new URL(url).search });

    const json = (status: number, body: unknown): Response =>
      new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json' },
      });

    const bodyText = init?.body ? String(init.body) : '';
    const body = bodyText ? (JSON.parse(bodyText) as Record<string, unknown>) : {};
    const params = new URL(url).searchParams;

    if (url.includes('/rest/v1/users')) {
      if (method === 'POST') {
        // ensureUser (the test uses a fixed directory stub, but keep the route working).
        return json(201, [
          {
            id: TEST_USER.id,
            ace_id_sub: TEST_USER.ace_id_sub,
            email: TEST_USER.email,
            display_name: TEST_USER.display_name,
            avatar_url: TEST_USER.avatar_url,
            created_at: '2026-01-01T00:00:00Z',
            updated_at: '2026-01-01T00:00:00Z',
          },
        ]);
      }
      if (method === 'GET' && params.get('id')?.startsWith('eq.')) {
        const wanted = params.get('id')!.slice(3);
        const rows = [TEST_USER, OTHER_USER].filter((user) => user.id === wanted);
        return json(
          200,
          rows.map((u) => ({
            ...u,
            created_at: '2026-01-01T00:00:00Z',
            updated_at: '2026-01-01T00:00:00Z',
          })),
        );
      }
      return json(200, []);
    }

    if (url.includes('/rest/v1/api_keys')) {
      if (method === 'POST') {
        counter += 1;
        const row: ApiKeyRow = {
          id: `key-${counter}`,
          user_id: String(body['user_id'] ?? ''),
          name: String(body['name'] ?? ''),
          prefix: String(body['prefix'] ?? ''),
          key_hash: String(body['key_hash'] ?? ''),
          scopes: Array.isArray(body['scopes']) ? (body['scopes'] as string[]) : [],
          is_revoked: false,
          created_at: '2026-01-01T00:00:00Z',
        };
        if (typeof body['expires_at'] === 'string') row.expires_at = body['expires_at'];
        apiKeys.push(row);
        return json(201, [row]);
      }
      if (method === 'GET') {
        let rows = [...apiKeys];
        if (params.get('user_id')?.startsWith('eq.')) {
          const wanted = params.get('user_id')!.slice(3);
          rows = rows.filter((row) => row.user_id === wanted);
        }
        if (params.get('key_hash')?.startsWith('eq.')) {
          const wanted = params.get('key_hash')!.slice(3);
          rows = rows.filter((row) => row.key_hash === wanted);
        }
        if (params.get('id')?.startsWith('eq.')) {
          const wanted = params.get('id')!.slice(3);
          rows = rows.filter((row) => row.id === wanted);
        }
        return json(200, rows);
      }
      if (method === 'PATCH') {
        let rows = [...apiKeys];
        if (params.get('id')?.startsWith('eq.')) {
          const wanted = params.get('id')!.slice(3);
          rows = rows.filter((row) => row.id === wanted);
        }
        if (params.get('user_id')?.startsWith('eq.')) {
          const wanted = params.get('user_id')!.slice(3);
          rows = rows.filter((row) => row.user_id === wanted);
        }
        for (const row of rows) {
          if (typeof body['is_revoked'] === 'boolean') row.is_revoked = body['is_revoked'];
          if (typeof body['last_used_at'] === 'string') row.last_used_at = body['last_used_at'];
        }
        const prefer = String(
          init?.headers && (init.headers as Record<string, string>)['Prefer']
            ? (init.headers as Record<string, string>)['Prefer']
            : '',
        );
        return prefer.includes('return=representation') ? json(200, rows) : json(204, null);
      }
      return json(200, []);
    }

    return json(404, { message: 'not found' });
  };

  return { apiKeys, requests, handle };
}

const verifierStub = {
  resolve: async (token: string): Promise<Identity> => {
    if (token === 'good-token') {
      return {
        subject: 'ace-subject-1',
        email: 'person@example.com',
        name: 'Test Person',
        scopes: ['openid'],
        issuer: 'https://identity.test',
      };
    }
    if (token === 'other-token') {
      return {
        subject: 'ace-subject-2',
        email: 'other@example.com',
        name: 'Other Person',
        scopes: ['openid'],
        issuer: 'https://identity.test',
      };
    }
    throw new Error('invalid token');
  },
};

const directoryStub = {
  ensureUser: async (subject: string): Promise<User> =>
    subject === 'ace-subject-2' ? OTHER_USER : TEST_USER,
};

function envBindings(): Bindings {
  return {
    CHYME_ENV: 'development',
    CHYME_PUBLIC_URL: 'http://localhost:8080',
    CHYME_CORS_ORIGINS: 'http://localhost:5173',
    CHYME_LOG_LEVEL: 'error',
    CHYME_RATE_LIMIT_RPS: '0',
    CHYME_RATE_LIMIT_BURST: '0',
    ACE_ID_ISSUER: 'https://identity.test',
    ACE_ID_CLIENT_ID: 'chyme-client',
    SUPABASE_URL: 'https://stub.test',
    SUPABASE_SERVICE_ROLE_KEY: 'service-key',
  };
}

function buildApp() {
  const keyring = new Keyring('v1', new Map([['v1', new Uint8Array(32).fill(7)]]));
  const database = new Supabase({ url: 'https://stub.test', serviceRoleKey: 'service-key' });
  const app = createApp(envBindings(), {
    dependencies: {
      verifier: verifierStub,
      directory: directoryStub,
      database,
      keyring,
    },
  });
  return app;
}

describe('developer API keys', () => {
  let stub: ReturnType<typeof databaseStub>;

  beforeEach(() => {
    stub = databaseStub();
    vi.stubGlobal('fetch', stub.handle);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('issues a key, lists its metadata, and rejects the key after revocation', async () => {
    const app = buildApp();

    // Issue
    const created = await app.request('http://localhost/v1/apikeys', {
      method: 'POST',
      headers: { Authorization: 'Bearer good-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'CI pipeline' }),
    });
    expect(created.status).toBe(201);
    const createdBody = (await created.json()) as {
      api_key: { name: string; prefix: string; key?: string };
      key: string;
    };
    expect(createdBody.api_key.name).toBe('CI pipeline');
    expect(createdBody.key).toMatch(/^chyme_live_[0-9a-f]{48}$/);
    expect(createdBody.api_key.prefix).toBe(createdBody.key.slice(0, 24));
    expect(JSON.stringify(createdBody.api_key)).not.toContain(createdBody.key);

    // List: metadata only, never the plaintext or the hash
    const listed = await app.request('http://localhost/v1/apikeys', {
      headers: { Authorization: 'Bearer good-token' },
    });
    expect(listed.status).toBe(200);
    const listedBody = (await listed.json()) as { api_keys: Array<Record<string, unknown>> };
    expect(listedBody.api_keys).toHaveLength(1);
    expect(listedBody.api_keys[0]?.['name']).toBe('CI pipeline');
    expect(JSON.stringify(listedBody)).not.toContain(createdBody.key);
    expect(JSON.stringify(listedBody)).not.toContain('key_hash');

    // The key authenticates as the issuing user
    const me = await app.request('http://localhost/v1/me', {
      headers: { Authorization: `Bearer ${createdBody.key}` },
    });
    expect(me.status).toBe(200);
    const meBody = (await me.json()) as { user: { id: string } };
    expect(meBody.user.id).toBe(TEST_USER.id);

    // Revoke as the issuing user
    const keyId = listedBody.api_keys[0]?.['id'] as string;
    const revoked = await app.request(`http://localhost/v1/apikeys/${keyId}`, {
      method: 'DELETE',
      headers: { Authorization: 'Bearer good-token' },
    });
    expect(revoked.status).toBe(200);

    // The revoked key is rejected
    const after = await app.request('http://localhost/v1/me', {
      headers: { Authorization: `Bearer ${createdBody.key}` },
    });
    expect(after.status).toBe(401);
  });

  it('refuses a nameless key and a past expiry', async () => {
    const app = buildApp();

    const empty = await app.request('http://localhost/v1/apikeys', {
      method: 'POST',
      headers: { Authorization: 'Bearer good-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: '   ' }),
    });
    expect(empty.status).toBe(400);

    const past = await app.request('http://localhost/v1/apikeys', {
      method: 'POST',
      headers: { Authorization: 'Bearer good-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'old key', expires_at: '2020-01-01T00:00:00Z' }),
    });
    expect(past.status).toBe(400);
  });

  it('does not let one developer revoke another developer’s key', async () => {
    const app = buildApp();

    const created = await app.request('http://localhost/v1/apikeys', {
      method: 'POST',
      headers: { Authorization: 'Bearer good-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'mine' }),
    });
    expect(created.status).toBe(201);
    const keyId = ((await created.json()) as { api_key: { id: string } }).api_key.id;

    const other = await app.request(`http://localhost/v1/apikeys/${keyId}`, {
      method: 'DELETE',
      headers: { Authorization: 'Bearer other-token' },
    });
    expect(other.status).toBe(404);

    // And the key still works.
    const listed = await app.request('http://localhost/v1/apikeys', {
      headers: { Authorization: 'Bearer good-token' },
    });
    expect(((await listed.json()) as { api_keys: unknown[] }).api_keys).toHaveLength(1);
  });

  it('rejects a bogus developer key and an unauthenticated request', async () => {
    const app = buildApp();

    const bogus = await app.request('http://localhost/v1/me', {
      headers: {
        Authorization: 'Bearer chyme_live_0000000000000000000000000000000000000000000000000000',
      },
    });
    expect(bogus.status).toBe(401);

    const none = await app.request('http://localhost/v1/apikeys');
    expect(none.status).toBe(401);
  });

  it('accepts an expires_at in the future and records the expiry', async () => {
    const app = buildApp();

    const created = await app.request('http://localhost/v1/apikeys', {
      method: 'POST',
      headers: { Authorization: 'Bearer good-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'temporary',
        expires_at: '2099-01-01T00:00:00Z',
        scopes: ['read', 'WRITE ', 'read'],
      }),
    });
    expect(created.status).toBe(201);
    const body = (await created.json()) as { api_key: { expires_at?: string; scopes: string[] } };
    expect(body.api_key.expires_at).toMatch(/^2099-01-01/);
    expect(body.api_key.scopes).toEqual(['read', 'write']);
  });
});
