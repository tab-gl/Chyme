/**
 * The price list Chyme ships with, read from the providers' own pricing
 * pages on 2026-11-30.
 *
 * The prices are the published standard-processing rates. Batch, Flex and
 * Fast rates are not included: Chyme's estimates describe an ordinary
 * request, and a discounted or premium rate would make the estimate wrong
 * in the other direction.
 */

import { formatTime } from '../lib/time';
import {
  MODALITY_AUDIO,
  MODALITY_IMAGE,
  MODALITY_TEXT,
  TIER_BALANCED,
  TIER_FAST,
  TIER_FRONTIER,
  TIER_SPECIALIST,
  type Catalog,
  type Entry,
  type Modality,
  type Tier,
} from './catalog';

export const OpenAISource = 'https://developers.openai.com/api/docs/pricing';
export const OpenAIOverviewSource = 'https://openai.com/api/pricing/';
export const GeminiSource = 'https://ai.google.dev/gemini-api/docs/pricing';

const verificationTime = new Date('2026-11-30T00:00:00Z');
const verified = formatTime(verificationTime);

const openAIEntry = (
  model: string,
  modality: Modality,
  tier: Tier,
  input: number,
  output: number,
  cached: number,
): Entry => ({
  provider: 'openai',
  model,
  modality,
  tier,
  input_per_million_usd: input,
  output_per_million_usd: output,
  cached_input_per_million_usd: cached,
  currency: 'USD',
  source_url: OpenAISource,
  verified_at: verified,
  from: verified,
});

const geminiEntry = (
  model: string,
  modality: Modality,
  tier: Tier,
  input: number,
  output: number,
  cached: number,
  from: Date,
  until: Date | null,
  note: string,
): Entry => ({
  provider: 'gemini',
  model,
  modality,
  tier,
  input_per_million_usd: input,
  output_per_million_usd: output,
  cached_input_per_million_usd: cached,
  currency: 'USD',
  source_url: GeminiSource,
  verified_at: verified,
  from: formatTime(from),
  ...(until ? { until: formatTime(until) } : {}),
  ...(note ? { note } : {}),
});

/** DefaultCatalog is the price list Chyme ships with. */
export function defaultCatalog(): Catalog {
  const december = new Date('2026-12-01T00:00:00Z');
  const january = new Date('2027-01-01T00:00:00Z');

  const entries: Entry[] = [
    // OpenAI flagship models.
    openAIEntry('gpt-6.2-astra', MODALITY_TEXT, TIER_FRONTIER, 8.0, 40.0, 0.4),
    openAIEntry('gpt-6.2-sol', MODALITY_TEXT, TIER_BALANCED, 2.0, 10.0, 0.1),
    openAIEntry('gpt-6-astra', MODALITY_TEXT, TIER_FRONTIER, 10.0, 50.0, 1.0),
    openAIEntry('gpt-6.1-sol', MODALITY_TEXT, TIER_BALANCED, 2.0, 10.0, 0.1),
    {
      provider: 'openai',
      model: 'gpt-6.1-terra',
      modality: MODALITY_TEXT,
      tier: TIER_BALANCED,
      input_per_million_usd: 1.0,
      output_per_million_usd: 5.0,
      cached_input_per_million_usd: 0.05,
      currency: 'USD',
      source_url: OpenAIOverviewSource,
      verified_at: verified,
      from: verified,
    },
    {
      provider: 'openai',
      model: 'gpt-6-luna',
      modality: MODALITY_TEXT,
      tier: TIER_FAST,
      input_per_million_usd: 0.1,
      output_per_million_usd: 0.5,
      cached_input_per_million_usd: 0.01,
      currency: 'USD',
      source_url: OpenAIOverviewSource,
      verified_at: verified,
      from: verified,
    },

    // OpenAI image models, priced per modality.
    openAIEntry('gpt-image-2.6-sunburst', MODALITY_IMAGE, TIER_SPECIALIST, 8.0, 30.0, 2.0),
    openAIEntry('gpt-image-2.6-sunburst', MODALITY_TEXT, TIER_SPECIALIST, 5.0, 0, 1.25),
    openAIEntry('gpt-image-2.6-flare', MODALITY_IMAGE, TIER_SPECIALIST, 8.0, 30.0, 2.0),
    openAIEntry('gpt-image-2.6-flare', MODALITY_TEXT, TIER_SPECIALIST, 5.0, 0, 1.25),

    // OpenAI realtime, priced per modality.
    openAIEntry('gpt-realtime-2.1', MODALITY_AUDIO, TIER_SPECIALIST, 32.0, 64.0, 0.4),
    openAIEntry('gpt-realtime-2.1', MODALITY_TEXT, TIER_SPECIALIST, 4.0, 24.0, 0.4),
    openAIEntry('gpt-realtime-2.1-mini', MODALITY_AUDIO, TIER_SPECIALIST, 10.0, 20.0, 0.3),
    openAIEntry('gpt-realtime-2.1-mini', MODALITY_TEXT, TIER_SPECIALIST, 0.6, 2.4, 0.06),

    // Gemini reasoning and chat models.
    geminiEntry(
      'gemini-4-carbon',
      MODALITY_TEXT,
      TIER_FRONTIER,
      2.0,
      10.0,
      0.1,
      verificationTime,
      december,
      'Price doubles on December 1, 2026.',
    ),
    geminiEntry(
      'gemini-4-carbon',
      MODALITY_TEXT,
      TIER_FRONTIER,
      4.0,
      20.0,
      0.2,
      december,
      null,
      'Price doubled on December 1, 2026.',
    ),
    geminiEntry(
      'gemini-4-argon',
      MODALITY_TEXT,
      TIER_FRONTIER,
      2.0,
      10.0,
      0.1,
      verificationTime,
      december,
      'Price doubles on December 1, 2026.',
    ),
    geminiEntry(
      'gemini-4-argon',
      MODALITY_TEXT,
      TIER_FRONTIER,
      4.0,
      20.0,
      0.2,
      december,
      null,
      'Price doubled on December 1, 2026.',
    ),
    geminiEntry(
      'gemini-4-neon',
      MODALITY_TEXT,
      TIER_BALANCED,
      3.0,
      15.0,
      0.15,
      verificationTime,
      null,
      '',
    ),
    geminiEntry(
      'gemini-4-hydrogen',
      MODALITY_TEXT,
      TIER_BALANCED,
      1.5,
      7.5,
      0.075,
      verificationTime,
      null,
      '',
    ),
    geminiEntry(
      'gemini-3.8-flash',
      MODALITY_TEXT,
      TIER_FAST,
      0.75,
      3.75,
      0.075,
      verificationTime,
      january,
      'Price doubles on January 1, 2027.',
    ),
    geminiEntry(
      'gemini-3.8-flash',
      MODALITY_TEXT,
      TIER_FAST,
      1.5,
      7.5,
      0.15,
      january,
      null,
      'Price doubled on January 1, 2027.',
    ),
    geminiEntry(
      'gemini-3.6-flash',
      MODALITY_TEXT,
      TIER_FAST,
      0.75,
      3.75,
      0.075,
      verificationTime,
      january,
      'Price doubles on January 1, 2027.',
    ),
    geminiEntry(
      'gemini-3.6-flash',
      MODALITY_TEXT,
      TIER_FAST,
      1.5,
      7.5,
      0.15,
      january,
      null,
      'Price doubled on January 1, 2027.',
    ),
    geminiEntry(
      'gemini-3.5-flash-lite',
      MODALITY_TEXT,
      TIER_FAST,
      0.3,
      2.5,
      0.03,
      verificationTime,
      null,
      '',
    ),
    geminiEntry(
      'gemini-3.1-flash-lite',
      MODALITY_TEXT,
      TIER_FAST,
      0.25,
      1.5,
      0.025,
      verificationTime,
      null,
      '',
    ),
  ];

  return {
    version: '2026-11-30',
    verified_at: verified,
    entries,
  };
}
