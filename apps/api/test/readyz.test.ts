/**
 * The readiness probe.
 *
 * A deployment only reports ready when the database it advertises answers;
 * when nothing is configured (local development on the stub) it stays ready
 * so the frontend and the public routes work. Any probe failure maps to a
 * 503 with a stable code.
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

describe('GET /readyz', () => {
  it('stays ready when no database is configured', async () => {
    const app = createApp(envBindings(), { dependencies: { database: null } });
    const response = await app.request('/readyz');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: 'ready', database: 'unconfigured' });
  });

  it('is ready when the configured database answers', async () => {
    const database = new Supabase({ url: 'https://stub.test', serviceRoleKey: 'service-key' });
    vi.spyOn(database, 'probe').mockResolvedValue(undefined);
    const app = createApp(envBindings(), { dependencies: { database } });
    const response = await app.request('/readyz');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: 'ready', database: 'ok' });
  });

  it('is not ready when the configured database does not answer', async () => {
    const database = new Supabase({ url: 'https://stub.test', serviceRoleKey: 'service-key' });
    vi.spyOn(database, 'probe').mockRejectedValue(new Error('down'));
    const app = createApp(envBindings(), { dependencies: { database } });
    const response = await app.request('/readyz');
    expect(response.status).toBe(503);
    const body = (await response.json()) as { error?: { code?: string } };
    expect(body.error?.code).toBe('not_ready');
  });
});
