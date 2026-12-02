/**
 * Insights route and summary math.
 *
 * The database is stubbed with an in-memory request_logs table; the route
 * is exercised through the real router, so the filter, the reduction and
 * the error envelope are all under test.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createApp } from '../src/app';
import { Keyring } from '../src/crypto/envelope';
import type { Bindings } from '../src/env';
import type { Identity } from '../src/oidc/verifier';
import { Supabase } from '../src/store/supabase';
import type { User } from '../src/store/types';

const TEST_USER: User = {
  id: 'user-insights-1',
  ace_id_sub: 'insights-subject-1',
  email: 'person@example.com',
  display_name: 'Test Person',
  avatar_url: '',
};

interface RequestLogRow {
  user_id: string;
  provider: string;
  model: string;
  surface: string;
  status: string;
  error_code: string;
  prompt_tokens: number;
  completion_tokens: number;
  latency_ms: number;
  estimated_cost: number;
  created_at: string;
}

const recent = (secondsAgo: number) => new Date(Date.now() - secondsAgo * 1000).toISOString();

function seedRows(): RequestLogRow[] {
  // Nine OK answers at 100 ms each and one failure at 900 ms, so the
  // nearest-rank percentiles land on exact values the test can assert.
  const rows: RequestLogRow[] = [];
  for (let i = 0; i < 9; i += 1) {
    rows.push({
      user_id: TEST_USER.id,
      provider: 'openai',
      model: 'openai/gpt-6.2-sol',
      surface: 'chat',
      status: 'ok',
      error_code: '',
      prompt_tokens: 100 + i,
      completion_tokens: 50,
      latency_ms: 100,
      estimated_cost: 0.001,
      created_at: recent(60 + i),
    });
  }
  rows.push({
    user_id: TEST_USER.id,
    provider: 'gemini',
    model: 'gemini/2.5-pro',
    surface: 'chat',
    status: 'error',
    error_code: 'rate_limited',
    prompt_tokens: 0,
    completion_tokens: 0,
    latency_ms: 900,
    estimated_cost: 0,
    created_at: recent(30),
  });
  // A row owned by somebody else must never leak into the summary.
  rows.push({
    user_id: 'user-someone-else',
    provider: 'anthropic',
    model: 'anthropic/claude-sonnet-4.5',
    surface: 'chat',
    status: 'error',
    error_code: 'provider_unavailable',
    prompt_tokens: 0,
    completion_tokens: 0,
    latency_ms: 5,
    estimated_cost: 0,
    created_at: recent(10),
  });
  return rows;
}

function databaseStub(rows: RequestLogRow[]) {
  const handle = async (input: string | URL | Request): Promise<Response> => {
    const url =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.href
          : (input as unknown as { url: string }).url;
    const json = (status: number, body: unknown): Response =>
      new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json' },
      });

    if (url.includes('/rest/v1/users')) {
      return json(201, [
        { ...TEST_USER, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' },
      ]);
    }
    if (url.includes('/rest/v1/request_logs')) {
      const params = new URL(url).searchParams;
      const wanted = params.get('user_id')?.replace(/^eq\./, '') ?? '';
      const minAge = params.get('created_at')?.replace(/^gte\./, '') ?? '';
      return json(
        200,
        rows.filter((row) => row.user_id === wanted && (!minAge || row.created_at >= minAge)),
      );
    }
    return json(404, { message: 'not found' });
  };
  return { handle };
}

const verifierStub = {
  resolve: async (token: string): Promise<Identity> => {
    if (token !== 'good-token') throw new Error('invalid token');
    return {
      subject: TEST_USER.ace_id_sub,
      email: TEST_USER.email,
      name: TEST_USER.display_name,
      scopes: ['openid'],
      issuer: 'https://identity.test',
    };
  },
};

const directoryStub = {
  ensureUser: async (): Promise<User> => TEST_USER,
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
  const database = new Supabase({ url: 'https://stub.test', serviceRoleKey: 'service-key' });
  return createApp(envBindings(), {
    dependencies: {
      verifier: verifierStub,
      directory: directoryStub,
      database,
      keyring: new Keyring('v1', new Map([['v1', new Uint8Array(32).fill(7)]])),
    },
  });
}

describe('GET /v1/insights', () => {
  let rows: RequestLogRow[];

  beforeEach(() => {
    rows = seedRows();
    vi.stubGlobal('fetch', databaseStub(rows).handle);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('reduces the request log with percentiles, per-provider failures and an error breakdown', async () => {
    const app = buildApp();
    const response = await app.request('/v1/insights?days=7', {
      headers: { Authorization: 'Bearer good-token' },
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      days: number;
      is_estimate: boolean;
      usage: {
        requests: number;
        failed: number;
        average_latency_ms: number;
        p50_latency_ms: number;
        p90_latency_ms: number;
        p99_latency_ms: number;
        error_breakdown: Record<string, number>;
        by_provider: Record<string, { requests: number; failed: number }>;
        by_model: Record<string, { requests: number }>;
        estimated_cost: number;
      };
    };
    expect(body.days).toBe(7);
    expect(body.is_estimate).toBe(true);
    expect(body.usage.requests).toBe(10);
    expect(body.usage.failed).toBe(1);
    expect(body.usage.average_latency_ms).toBe(180); // (9*100 + 900) / 10
    expect(body.usage.p50_latency_ms).toBe(100);
    expect(body.usage.p90_latency_ms).toBe(100);
    expect(body.usage.p99_latency_ms).toBe(900);
    expect(body.usage.error_breakdown).toEqual({ rate_limited: 1 });
    expect(body.usage.by_provider['openai']).toMatchObject({ requests: 9, failed: 0 });
    expect(body.usage.by_provider['gemini']).toMatchObject({ requests: 1, failed: 1 });
    expect(body.usage.by_model['gemini/2.5-pro']).toMatchObject({ requests: 1 });
    // The other owner's failure must not appear anywhere in the summary.
    expect(JSON.stringify(body.usage)).not.toContain('provider_unavailable');
  });

  it('returns zeros instead of NaN for an empty window', async () => {
    vi.stubGlobal('fetch', databaseStub([]).handle);
    const app = buildApp();
    const response = await app.request('/v1/insights', {
      headers: { Authorization: 'Bearer good-token' },
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { usage: Record<string, unknown> };
    expect(body.usage).toMatchObject({
      requests: 0,
      failed: 0,
      prompt_tokens: 0,
      completion_tokens: 0,
      estimated_cost: 0,
      average_latency_ms: 0,
      p50_latency_ms: 0,
      p90_latency_ms: 0,
      p99_latency_ms: 0,
      error_breakdown: {},
    });
  });

  it('falls back to the default window when days is out of range', async () => {
    const app = buildApp();
    const response = await app.request('/v1/insights?days=9999', {
      headers: { Authorization: 'Bearer good-token' },
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { days: number };
    expect(body.days).toBe(30);
  });

  it('answers 502 when the database read fails', async () => {
    vi.stubGlobal('fetch', async () => new Response('boom', { status: 500 }));
    const app = buildApp();
    const response = await app.request('/v1/insights', {
      headers: { Authorization: 'Bearer good-token' },
    });
    expect(response.status).toBe(502);
    const body = (await response.json()) as { error: { code: string } };
    expect(body.error.code).toBe('database_failed');
  });
});
