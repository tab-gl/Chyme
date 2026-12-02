/**
 * The models a request may be tried against, best first.
 *
 * The named model comes first. Then the models the developer named as
 * fallbacks. Then the rest of the catalogue, ordered by tier, so a request
 * that failed on one provider can be answered by another without the
 * developer having to say so.
 */

import { chainAt, MODALITY_TEXT, type Catalog } from '../pricing/catalog';
import type { Registry } from '../providers/registry';
import type { Credential } from '../vault/vault';
import { ErrNoModel, ErrUnknownModel, type ChatRequest } from './types';
import { AutoModel } from './types';

/** One model the request may be tried against. */
export interface Candidate {
  /** The provider that serves the model. */
  provider: string;
  /** The provider's identifier for the model. */
  model: string;
  /** The credential to present, when the developer named one. */
  label?: string;
  /** The human name of the provider. */
  displayName: string;
}

export interface ChainSource {
  /** Connected credentials of the developer. */
  credentials: Credential[];
  catalog: Catalog;
  registry: Registry | null;
}

/** Build the chain for a request. */
export function buildChain(source: ChainSource, request: ChatRequest): Candidate[] {
  const { credentials, catalog, registry } = source;

  const chain: Candidate[] = [];
  const seen = new Set<string>();

  const displayName = (provider: string): string => {
    if (!registry) return provider;
    const adapter = registry.get(provider);
    return adapter ? adapter.displayName() : provider;
  };

  const add = (candidate: Candidate): void => {
    const key = `${candidate.provider}/${candidate.model}`;
    if (seen.has(key)) return;
    seen.add(key);
    chain.push(candidate);
  };

  const resolve = (model: string): Candidate => {
    const name = model.trim();

    const providersFound = new Set<string>();
    for (const entry of catalog.entries) {
      if (entry.model !== name || entry.modality !== MODALITY_TEXT) continue;
      providersFound.add(entry.provider);
    }

    if (providersFound.size === 0) {
      throw new ErrUnknownModel(`chyme: the model is not known: ${JSON.stringify(name)}`);
    }
    if (providersFound.size === 1) {
      const [provider] = [...providersFound] as [string];
      return { provider, model: name, displayName: displayName(provider) };
    }

    const connected = new Set(credentials.map((credential) => credential.provider));
    const chosen = [...providersFound].filter((provider) => connected.has(provider));
    if (chosen.length === 1) {
      const [provider] = chosen as [string];
      return { provider, model: name, displayName: displayName(provider) };
    }
    if (chosen.length === 0) {
      throw new ErrUnknownModel(`chyme: the model is not known: ${JSON.stringify(name)}`);
    }
    throw new ErrUnknownModel(`chyme: ${JSON.stringify(name)} is published by several providers`);
  };

  const requested = (request.model ?? '').trim();
  if (requested === '' || requested.toLowerCase() === AutoModel) {
    // Chyme chooses.
  } else if (requested.includes('/')) {
    const cut = requested.indexOf('/');
    const provider = requested.slice(0, cut).trim();
    const model = requested.slice(cut + 1).trim();
    if (!provider || !model) throw new ErrUnknownModel();
    add({ provider, model, displayName: displayName(provider) });
  } else {
    add(resolve(requested));
  }

  for (const fallback of request.fallbacks ?? []) {
    const name = fallback.trim();
    if (!name) continue;
    if (name.includes('/')) {
      const cut = name.indexOf('/');
      const provider = name.slice(0, cut).trim();
      const model = name.slice(cut + 1).trim();
      if (provider && model) add({ provider, model, displayName: displayName(provider) });
      continue;
    }
    try {
      add(resolve(name));
    } catch {
      // A fallback that cannot be resolved is skipped rather than
      // failing the whole request.
    }
  }

  const providerIDs = uniqueProviderIDs(credentials);
  for (const entry of chainAt(catalog, providerIDs)) {
    add({ provider: entry.provider, model: entry.model, displayName: displayName(entry.provider) });
  }

  if (chain.length === 0) {
    throw new ErrNoModel();
  }
  return chain;
}

function uniqueProviderIDs(credentials: Credential[]): string[] {
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const credential of credentials) {
    if (!credential.provider) continue;
    if (seen.has(credential.provider)) continue;
    seen.add(credential.provider);
    ids.push(credential.provider);
  }
  return ids;
}
