/**
 * The readiness probe.
 *
 * A deployment only reports ready when the database and the identity
 * provider it advertises both answer; when nothing is configured (local
 * development on the stub) it stays ready so the frontend and the public
 * routes work. Any probe failure maps to a 503 with a stable code.
 */

import { describe, expect, it, vi } from 'vitest';

import { createApp } from '../src/app';
import type { Bindings } from '../src/env';
import { Supabase } from '../src/store/supabase';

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

/** A verifier whose identity-provider probe succeeds. */
const okVerifier = () => ({
  resolve: vi.fn(),
  probe: vi.fn().mockResolvedValue(undefined),
});
/** A verifier whose identity-provider probe fails. */
const deadVerifier = () => ({
  resolve: vi.fn(),
  probe: vi.fn().mockRejectedValue(new Error('down')),
});

const okDatabase = () => {
  const database = new Supabase({ url: 'https://stub.test', serviceRoleKey: 'service-key' });
  vi.spyOn(database, 'probe').mockResolvedValue(undefined);
  return database;
};
const deadDatabase = () => {
  const database = new Supabase({ url: 'https://stub.test', serviceRoleKey: 'service-key' });
  vi.spyOn(database, 'probe').mockRejectedValue(new Error('down'));
  return database;
};

describe('GET /readyz', () => {
  it('stays ready when nothing is configured (local stub)', async () => {
    const bindings: Bindings = { ...envBindings(), ACE_ID_ISSUER: '', ACE_ID_CLIENT_ID: '' };
    const app = createApp(bindings, {
      dependencies: { database: null, verifier: null },
    });
    const response = await app.request('/readyz');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      status: 'ready',
      database: 'unconfigured',
      identity_provider: 'unconfigured',
    });
  });

  it('is ready when both dependencies answer', async () => {
    const app = createApp(envBindings(), {
      dependencies: { database: okDatabase(), verifier: okVerifier() },
    });
    const response = await app.request('/readyz');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      status: 'ready',
      database: 'ok',
      identity_provider: 'ok',
    });
  });

  it('is not ready when the issuer is configured but no verifier is wired', async () => {
    const app = createApp(envBindings(), {
      dependencies: { database: okDatabase(), verifier: null },
    });
    const response = await app.request('/readyz');
    expect(response.status).toBe(503);
    const body = (await response.json()) as { error?: { code?: string; message?: string } };
    expect(body.error?.code).toBe('not_ready');
    expect(body.error?.message).toContain('identity_provider');
  });

  it('is not ready when the configured database does not answer', async () => {
    const app = createApp(envBindings(), {
      dependencies: { database: deadDatabase(), verifier: okVerifier() },
    });
    const response = await app.request('/readyz');
    expect(response.status).toBe(503);
    const body = (await response.json()) as { error?: { code?: string; message?: string } };
    expect(body.error?.code).toBe('not_ready');
    expect(body.error?.message).toContain('database');
  });

  it('is not ready when the identity provider does not answer', async () => {
    const app = createApp(envBindings(), {
      dependencies: { database: okDatabase(), verifier: deadVerifier() },
    });
    const response = await app.request('/readyz');
    expect(response.status).toBe(503);
    const body = (await response.json()) as { error?: { code?: string; message?: string } };
    expect(body.error?.code).toBe('not_ready');
    expect(body.error?.message).toContain('identity_provider');
  });
});
