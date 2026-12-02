/**
 * The single place that knows which providers exist.
 *
 * The Vault, the model registry endpoint and the request path all read it,
 * so a provider is added in one place and nowhere else.
 */

import { Anthropic } from './anthropic';
import { Gemini } from './gemini';
import { OpenAICompatible } from './openai';
import type { Provider } from './types';

// The OpenAI adapter is the OpenAI-compatible adapter with the OpenAI root.
export const NewOpenAI = (): Provider =>
  new OpenAICompatible('openai', 'OpenAI', 'https://api.openai.com/v1');

export class Registry {
  private providers = new Map<string, Provider>();
  private order: string[] = [];

  /** Register adds an adapter. Registering the same identifier twice is a programming error. */
  register(provider: Provider): void {
    if (!provider) throw new Error('chyme: a nil provider cannot be registered');
    const id = provider.id();
    if (!id) throw new Error('chyme: a provider without an identifier cannot be registered');
    if (this.providers.has(id)) {
      throw new Error(`chyme: the provider ${JSON.stringify(id)} is already registered`);
    }
    this.providers.set(id, provider);
    this.order.push(id);
  }

  get(id: string): Provider | undefined {
    return this.providers.get(id);
  }

  MustGet(id: string): Provider {
    const provider = this.providers.get(id);
    if (!provider) throw new Error(`chyme: the provider ${JSON.stringify(id)} is not supported`);
    return provider;
  }

  /** IDs lists the registered providers in registration order. */
  ids(): string[] {
    return [...this.order];
  }

  /** All lists the registered adapters in registration order. */
  all(): Provider[] {
    return this.order.map((id) => this.providers.get(id) as Provider);
  }

  /** SortedIDs lists the registered providers alphabetically. */
  sortedIDs(): string[] {
    return [...this.order].sort();
  }
}

/**
 * DefaultRegistry builds the registry Chyme ships with.
 *
 * OpenAI and Google Gemini come first, as the brief requires. The rest
 * follow: Anthropic speaks its own Messages protocol, and the remaining
 * providers speak the OpenAI chat completions protocol, each against its own
 * documented base URL and authentication scheme.
 */
export function defaultRegistry(): Registry {
  const registry = new Registry();
  registry.register(NewOpenAI());
  registry.register(new Gemini());
  registry.register(new Anthropic());
  registry.register(new OpenAICompatible('groq', 'Groq', 'https://api.groq.com/openai/v1'));
  registry.register(new OpenAICompatible('mistral', 'Mistral', 'https://api.mistral.ai/v1'));
  registry.register(
    new OpenAICompatible('openrouter', 'OpenRouter', 'https://openrouter.ai/api/v1'),
  );
  registry.register(new OpenAICompatible('cerebras', 'Cerebras', 'https://api.cerebras.ai/v1'));
  registry.register(
    new OpenAICompatible('huggingface', 'Hugging Face', 'https://router.huggingface.co/v1'),
  );
  return registry;
}
