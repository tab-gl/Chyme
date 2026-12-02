/**
 * The provider price list Chyme uses for its cost estimates.
 *
 * The prices come from the providers' own pricing pages. Every entry records
 * where it was read and when, so a developer can check it, and so a price
 * that has changed is visible as a change rather than as a silent difference.
 *
 * Nothing here is a bill. Chyme multiplies published prices by the tokens a
 * request used and calls the result an estimate; the provider decides what is
 * actually charged.
 */

import { formatTime, parseTime } from '../lib/time';

export type Tier = 'frontier' | 'balanced' | 'fast' | 'specialist';

export type Modality = 'text' | 'image' | 'audio';

export const TIER_FRONTIER: Tier = 'frontier';
export const TIER_BALANCED: Tier = 'balanced';
export const TIER_FAST: Tier = 'fast';
export const TIER_SPECIALIST: Tier = 'specialist';

export const MODALITY_TEXT: Modality = 'text';
export const MODALITY_IMAGE: Modality = 'image';
export const MODALITY_AUDIO: Modality = 'audio';

export interface Entry {
  provider: string;
  model: string;
  modality: Modality;
  /** The price of a million input tokens, in USD. */
  input_per_million_usd: number;
  /** The price of a million output tokens, in USD. */
  output_per_million_usd: number;
  /** The price of a million cached input tokens. Zero when the provider does not publish one. */
  cached_input_per_million_usd?: number;
  currency: string;
  source_url: string;
  verified_at: string;
  /** When the price starts applying. */
  from: string;
  /** When the price stops applying. Absent when the provider has announced no end. */
  until?: string;
  note?: string;
  tier?: Tier;
}

/** AppliesAt reports whether the entry is the published price at a moment. */
export function appliesAt(entry: Entry, at: Date): boolean {
  const from = parseTime(entry.from);
  if (!from || at.getTime() < from.getTime()) return false;
  if (entry.until) {
    const until = parseTime(entry.until);
    if (until && at.getTime() >= until.getTime()) return false;
  }
  return true;
}

export interface Usage {
  prompt_tokens: number;
  completion_tokens: number;
  cached_prompt_tokens?: number;
}

export interface Estimate {
  provider: string;
  model: string;
  currency: string;
  input_cost: number;
  output_cost: number;
  total_cost: number;
  source_url: string;
  verified_at: string;
  is_estimate: boolean;
  note?: string;
}

export interface Catalog {
  version: string;
  verified_at: string;
  entries: Entry[];
}

/** Lookup returns the price for a provider, a model and a modality at a moment. */
export function lookup(
  c: Catalog,
  provider: string,
  model: string,
  modality: Modality = MODALITY_TEXT,
  at: Date = new Date(),
): Entry | null {
  for (const entry of c.entries) {
    if (entry.provider !== provider || entry.model !== model || entry.modality !== modality)
      continue;
    if (appliesAt(entry, at)) return entry;
  }
  return null;
}

/**
 * Estimate computes the estimated cost of a request.
 *
 * Returns null when the provider does not publish a price for the model, in
 * which case Chyme reports no cost at all rather than guessing one. Cached
 * prompt tokens are billed at the cached rate; the rest at the input rate.
 */
export function estimate(
  c: Catalog,
  provider: string,
  model: string,
  usage: Usage,
  at: Date = new Date(),
): Estimate | null {
  const entry = lookup(c, provider, model, MODALITY_TEXT, at);
  if (!entry) return null;

  const cached = usage.cached_prompt_tokens ?? 0;
  const promptTokens = Math.max(0, usage.prompt_tokens - cached);

  const inputCost = (promptTokens / 1_000_000) * entry.input_per_million_usd;
  const cachedCost = (cached / 1_000_000) * (entry.cached_input_per_million_usd ?? 0);
  const outputCost = (usage.completion_tokens / 1_000_000) * entry.output_per_million_usd;

  return {
    provider: entry.provider,
    model: entry.model,
    currency: entry.currency,
    input_cost: round6(inputCost + cachedCost),
    output_cost: round6(outputCost),
    total_cost: round6(inputCost + cachedCost + outputCost),
    source_url: entry.source_url,
    verified_at: entry.verified_at,
    is_estimate: true,
    ...(entry.note ? { note: entry.note } : {}),
  };
}

/**
 * Current returns the prices that are in force at a moment.
 *
 * A provider announces a new price before the old one ends, so the same
 * model can carry several published prices. The registry shows the price
 * that applies today — one entry per provider, model and modality — and
 * leaves the announced ones to the catalog.
 */
export function current(c: Catalog, at: Date = new Date()): Entry[] {
  const chosen = new Map<string, Entry>();
  for (const entry of c.entries) {
    if (!appliesAt(entry, at)) continue;
    const key = `${entry.provider} ${entry.model} ${entry.modality}`;
    const existing = chosen.get(key);
    const from = parseTime(entry.from);
    const existingFrom = existing ? parseTime(existing.from) : null;
    if (!existing || (from && existingFrom && from.getTime() > existingFrom.getTime())) {
      chosen.set(key, entry);
    }
  }

  const entries: Entry[] = [];
  const seen = new Set<string>();
  for (const entry of c.entries) {
    const key = `${entry.provider} ${entry.model} ${entry.modality}`;
    const chosenEntry = chosen.get(key);
    if (!chosenEntry) continue;
    if (seen.has(key)) continue;
    seen.add(key);
    entries.push(chosenEntry);
  }
  return entries;
}

/** Tier order ranks the tiers, best first. */
export function tierOrder(tier: Tier | undefined): number {
  switch (tier) {
    case TIER_FRONTIER:
      return 0;
    case TIER_BALANCED:
      return 1;
    case TIER_FAST:
      return 2;
    case TIER_SPECIALIST:
      return 3;
    default:
      return 4;
  }
}

/**
 * ChainAt lists the models Chyme may fall back to at a moment, best first.
 *
 * Only the given providers are listed, and only the text models. Only the
 * prices in force are listed, so a model appears once however many prices it
 * has. The order is the tier first — frontier before balanced before fast —
 * then the cheaper model first, and then the name, so the order never changes
 * between requests.
 */
export function chainAt(c: Catalog, providers: string[], at: Date = new Date()): Entry[] {
  const allowed = new Set(providers);
  const entries = current(c, at).filter(
    (entry) => entry.modality === MODALITY_TEXT && allowed.has(entry.provider),
  );
  const tierRank = (entry: Entry) => tierOrder(entry.tier);
  // Array.prototype.sort is stable in modern engines, matching the Go
  // implementation's SliceStable.
  entries.sort((left, right) => {
    if (tierRank(left) !== tierRank(right)) return tierRank(left) - tierRank(right);
    if (left.input_per_million_usd !== right.input_per_million_usd) {
      return left.input_per_million_usd - right.input_per_million_usd;
    }
    return left.model < right.model ? -1 : left.model > right.model ? 1 : 0;
  });
  return entries;
}

/** Models lists the models the catalog knows, for a provider or for all. */
export function models(c: Catalog, provider = ''): string[] {
  const seen = new Set<string>();
  const names: string[] = [];
  for (const entry of c.entries) {
    if (provider && entry.provider !== provider) continue;
    if (seen.has(entry.model)) continue;
    seen.add(entry.model);
    names.push(entry.model);
  }
  return names;
}

/** Round a currency amount to six decimals, the precision of the estimated_cost column. */
export function round6(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

export { formatTime };
