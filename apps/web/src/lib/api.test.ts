import { describe, expect, it, vi, afterEach } from 'vitest';

import { ApiError } from '@chyme/shared';

import { getAccount, getHealth, getModels, getVersion } from './api';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('getHealth', () => {
  it('returns the health payload', async () => {
    const payload = {
      status: 'ok',
      service: 'chyme-api',
      version: '0.1.0',
      commit: 'abc123',
      time: '2026-01-01T00:00:00Z',
      environment: 'development',
      auth_mode: 'ace-id',
    };
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify(payload), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      ),
    );

    await expect(getHealth()).resolves.toEqual(payload);
  });

  it('reports the error envelope with the request identifier', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            error: { code: 'not_found', message: 'missing', request_id: 'req-1' },
          }),
          { status: 404, headers: { 'Content-Type': 'application/json' } },
        ),
      ),
    );

    await expect(getHealth()).rejects.toMatchObject({
      name: 'ApiError',
      status: 404,
      code: 'not_found',
      requestId: 'req-1',
    });
  });

  it('reports a network failure without throwing a raw network error', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('offline')));

    const error = await getHealth().catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).code).toBe('network_error');
  });
});

describe('getVersion', () => {
  it('requests the version route', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          service: 'chyme-api',
          version: '0.1.0',
          commit: 'abc',
          build_date: 'now',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    await getVersion();

    expect(fetchMock).toHaveBeenCalledWith(
      '/v1/version',
      expect.objectContaining({ method: 'GET' }),
    );
  });
});

describe('getAccount', () => {
  it('sends the access token and reads the account', async () => {
    const payload = {
      user: { id: 'user-1', email: 'person@example.com', display_name: 'Test Person' },
      scopes: ['openid', 'profile', 'email'],
    };
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify(payload), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    await expect(getAccount('access-token')).resolves.toEqual(payload);

    expect(fetchMock).toHaveBeenCalledWith(
      '/v1/me',
      expect.objectContaining({
        method: 'GET',
        headers: expect.objectContaining({ Authorization: 'Bearer access-token' }),
      }),
    );
  });

  it('reports a rejected token', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            error: { code: 'invalid_token', message: 'rejected', request_id: 'req-2' },
          }),
          { status: 401, headers: { 'Content-Type': 'application/json' } },
        ),
      ),
    );

    await expect(getAccount('expired-token')).rejects.toMatchObject({
      name: 'ApiError',
      status: 401,
      code: 'invalid_token',
    });
  });
});

describe('getModels', () => {
  it('reads the model registry and the price list', async () => {
    const payload = {
      providers: [{ id: 'openai', display_name: 'OpenAI', auth_scheme: 'bearer' }],
      models: [
        {
          provider: 'openai',
          model: 'gpt-6.2-astra',
          modality: 'text',
          input_per_million_usd: 8,
          output_per_million_usd: 40,
          currency: 'USD',
          source_url: 'https://developers.openai.com/api/docs/pricing',
          verified_at: '2026-11-30T00:00:00Z',
          from: '2026-11-30T00:00:00Z',
        },
      ],
      pricing_catalog_version: '2026-11-30',
      pricing_verified_at: '2026-11-30T00:00:00Z',
      notice: 'Any cost Chyme computes from them is an estimate, not a bill.',
    };
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify(payload), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    await expect(getModels()).resolves.toEqual(payload);
    expect(fetchMock).toHaveBeenCalledWith(
      '/v1/models',
      expect.objectContaining({ method: 'GET' }),
    );
  });
});
