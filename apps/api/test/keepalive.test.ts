/**
 * The free-tier keepalive: one read-only PostgREST ping, never a failure
 * that can take the service down. Runs as the Worker's `scheduled` handler.
 */

import { describe, expect, it, vi } from 'vitest';

import { runKeepalive } from '../src/keepalive';
import type { Bindings } from '../src/env';

const bindings = (overrides: Partial<Bindings> = {}): Bindings => ({
  CHYME_ENV: 'development',
  CHYME_PUBLIC_URL: 'http://localhost:8080',
  CHYME_CORS_ORIGINS: 'http://localhost:5173',
  CHYME_LOG_LEVEL: 'error',
  CHYME_RATE_LIMIT_RPS: '0',
  CHYME_RATE_LIMIT_BURST: '0',
  SUPABASE_URL: 'https://stub.test',
  SUPABASE_SERVICE_ROLE_KEY: 'service-key',
  ...overrides,
});

describe('runKeepalive', () => {
  it('pings the REST endpoint with the service role key', async () => {
    const fetchFn = vi.fn().mockResolvedValue(new Response('[]', { status: 200 }));
    const ok = await runKeepalive(bindings(), fetchFn);
    expect(ok).toBe(true);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    const [url, init] = fetchFn.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://stub.test/rest/v1/users?select=id&limit=1');
    expect((init.headers as Record<string, string>)['Authorization']).toBe('Bearer service-key');
    expect(init.signal).toBeDefined();
  });

  it('reports failure (but never throws) when the database answers non-2xx', async () => {
    const fetchFn = vi.fn().mockResolvedValue(new Response('nope', { status: 500 }));
    const ok = await runKeepalive(bindings(), fetchFn);
    expect(ok).toBe(false);
  });

  it('reports failure (but never throws) when the database is unreachable', async () => {
    const fetchFn = vi.fn().mockRejectedValue(new Error('network down'));
    const ok = await runKeepalive(bindings(), fetchFn);
    expect(ok).toBe(false);
  });

  it('skips quietly when supabase is not configured', async () => {
    const fetchFn = vi.fn();
    const ok = await runKeepalive(
      bindings({ SUPABASE_URL: '', SUPABASE_SERVICE_ROLE_KEY: '' }),
      fetchFn,
    );
    expect(ok).toBe(false);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('skips quietly when the configuration is invalid', async () => {
    const fetchFn = vi.fn();
    const ok = await runKeepalive(bindings({ CHYME_ENV: 'nonsense' }), fetchFn);
    expect(ok).toBe(false);
    expect(fetchFn).not.toHaveBeenCalled();
  });
});
