import { describe, expect, it, vi, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';

import { ModelRegistry } from './ModelRegistry';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('ModelRegistry', () => {
  it('shows the providers and the published prices', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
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
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      ),
    );

    render(<ModelRegistry />);

    await waitFor(() => {
      expect(screen.getAllByText('gpt-6.2-astra').length).toBeGreaterThan(0);
    });
    expect(screen.getByText(/estimate, not a bill/)).toBeTruthy();
    expect(screen.getByText(/developers.openai.com/)).toBeTruthy();
  });

  it('reports a failure without pretending to have data', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('offline')));

    render(<ModelRegistry />);

    await waitFor(() => {
      expect(screen.getByText(/could not be read/)).toBeTruthy();
    });
  });
});
