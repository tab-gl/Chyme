/**
 * The providers Chyme speaks to.
 *
 * The list mirrors the provider registry on the API side. The colours are
 * the ones the providers use in their own marks, kept muted so they sit
 * quietly on the page.
 */

interface Provider {
  /** id is the provider's name in the registry. */
  id: string;
  /** name is the provider's display name. */
  name: string;
  /** colour is the mark colour. */
  colour: string;
  /** style is the wire format the provider speaks. */
  style: 'OpenAI' | 'Anthropic';
}

/**
 * PROVIDERS are the providers the API can talk to.
 */
export const PROVIDERS: readonly Provider[] = [
  { id: 'openai', name: 'OpenAI', colour: '#10a37f', style: 'OpenAI' },
  { id: 'anthropic', name: 'Anthropic', colour: '#d97757', style: 'Anthropic' },
  { id: 'gemini', name: 'Google Gemini', colour: '#4285f4', style: 'OpenAI' },
  { id: 'groq', name: 'Groq', colour: '#f55036', style: 'OpenAI' },
  { id: 'mistral', name: 'Mistral', colour: '#fa500f', style: 'OpenAI' },
  { id: 'cerebras', name: 'Cerebras', colour: '#f15a2a', style: 'OpenAI' },
  { id: 'openrouter', name: 'OpenRouter', colour: '#6467f2', style: 'OpenAI' },
  { id: 'huggingface', name: 'Hugging Face', colour: '#ffcc4d', style: 'OpenAI' },
] as const;

/**
 * ProviderSummary describes the provider registry in one line.
 */
export const PROVIDER_COUNT = PROVIDERS.length;
