import { describe, expect, it } from 'vitest';
import {
  chainAt,
  current,
  estimate,
  lookup,
  models,
  round6,
  MODALITY_TEXT,
} from '../src/pricing/catalog';
import { defaultCatalog } from '../src/pricing/prices';

const at = new Date('2026-11-30T12:00:00Z');

describe('pricing catalog', () => {
  const catalog = defaultCatalog();

  it('has the expected catalog metadata', () => {
    expect(catalog.version).toBe('2026-11-30');
    expect(catalog.verified_at).toBe('2026-11-30T00:00:00Z');
    expect(catalog.entries.length).toBeGreaterThan(0);
  });

  it('estimates the cost of a text request, excluding cached tokens from the input rate', () => {
    const result = estimate(
      catalog,
      'openai',
      'gpt-6.2-sol',
      { prompt_tokens: 1_000_000, completion_tokens: 500_000, cached_prompt_tokens: 100_000 },
      at,
    );
    expect(result).not.toBeNull();
    // (900_000 / 1e6) * 2.00 + (100_000 / 1e6) * 0.10 = 1.80 + 0.01
    expect(result!.input_cost).toBeCloseTo(1.81, 6);
    expect(result!.output_cost).toBeCloseTo(5.0, 6);
    expect(result!.total_cost).toBeCloseTo(6.81, 6);
    expect(result!.is_estimate).toBe(true);
    expect(result!.currency).toBe('USD');
  });

  it('returns no estimate for an unknown model, rather than guessing one', () => {
    const result = estimate(
      catalog,
      'openai',
      'gpt-does-not-exist',
      { prompt_tokens: 1, completion_tokens: 1 },
      at,
    );
    expect(result).toBeNull();
  });

  it('lookup defaults to the text modality', () => {
    const text = lookup(catalog, 'openai', 'gpt-6.2-sol', MODALITY_TEXT, at);
    expect(text).not.toBeNull();
    expect(text!.input_per_million_usd).toBe(2.0);
  });

  it('current() lists one price per model — the price in force', () => {
    const entries = current(catalog, at);
    const flash = entries.filter(
      (entry) => entry.provider === 'gemini' && entry.model === 'gemini-3.8-flash',
    );
    expect(flash.length).toBe(1);
    // On 2026-11-30 the announced January 2027 doubling does not apply yet.
    expect(flash[0]!.input_per_million_usd).toBe(0.75);
  });

  it('current() picks up the announced Gemini price doubling after January 1, 2027', () => {
    const later = new Date('2027-06-15T12:00:00Z');
    const entries = current(catalog, later);
    const flash = entries.find(
      (entry) => entry.provider === 'gemini' && entry.model === 'gemini-3.8-flash',
    );
    expect(flash!.input_per_million_usd).toBe(1.5);
  });

  it('chainAt lists text models of the given providers, tier-ordered then by input price', () => {
    const chain = chainAt(catalog, ['openai']);
    expect(chain.length).toBeGreaterThan(0);
    for (const entry of chain) {
      expect(entry.provider).toBe('openai');
      expect(entry.modality).toBe(MODALITY_TEXT);
    }
    // frontier before balanced before fast before specialist, input price ascending within a tier
    const rank = { frontier: 0, balanced: 1, fast: 2, specialist: 3 } as const;
    for (let i = 1; i < chain.length; i++) {
      const a = chain[i - 1]!;
      const b = chain[i]!;
      const tierGap = rank[a.tier as keyof typeof rank] - rank[b.tier as keyof typeof rank];
      expect(tierGap).toBeLessThanOrEqual(0);
      if (tierGap === 0) {
        expect(a.input_per_million_usd).toBeLessThanOrEqual(b.input_per_million_usd);
      }
    }
  });

  it('chainAt only lists connected providers', () => {
    const chain = chainAt(catalog, ['gemini']);
    for (const entry of chain) expect(entry.provider).toBe('gemini');
  });

  it('models() dedupes model names', () => {
    const names = models(catalog, 'openai');
    expect(new Set(names).size).toBe(names.length);
  });

  it('round6 rounds to six decimals', () => {
    expect(round6(1.23456789)).toBe(1.234568);
    expect(round6(0.0000001)).toBe(0);
    expect(round6(2)).toBe(2);
  });
});
