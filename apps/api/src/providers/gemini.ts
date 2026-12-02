type GlobalResponse = globalThis.Response;
/**
 * The Google Gemini adapter.
 *
 * The wire format follows the official Gemini documentation: the
 * `models/{model}:generateContent` and `models/{model}:streamGenerateContent`
 * endpoints, the `x-goog-api-key` credential header and the
 * `candidates`/`usageMetadata` response shape. The base URL is a constant
 * of the adapter.
 */

import { classifyProviderCode, newError, statusError } from './errors';
import { fetchSameHost, readBounded, resolveEndpoint, SSEReader } from './http';
import {
  FinishContentFilter,
  FinishLength,
  FinishStop,
  FinishUnknown,
  PartText,
  type AuthScheme,
  type Credential,
  type Event,
  type Message,
  type Model,
  type Part,
  type Request,
  type Response as ProviderResponse,
  type Stream,
  type Usage,
  type FinishReason,
} from './types';

const apiVersion = 'v1beta';

interface GeminiPart {
  text?: string;
}

interface GeminiContent {
  role?: string;
  parts: GeminiPart[];
}

interface GeminiResponseBody {
  candidates?: Array<{
    content?: GeminiContent;
    finishReason?: string;
    index?: number;
  }>;
  usageMetadata?: {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
    totalTokenCount?: number;
    cachedContentTokenCount?: number;
  };
  modelVersion?: string;
  promptFeedback?: { blockReason?: string };
  error?: { code?: number; message?: string; status?: string };
}

export class Gemini {
  private readonly endpoint = '';

  id(): string {
    return 'gemini';
  }

  displayName(): string {
    return 'Google Gemini';
  }

  authScheme(): AuthScheme {
    return 'header';
  }

  baseURL(): string {
    return 'https://generativelanguage.googleapis.com';
  }

  async listModels(cred: Credential): Promise<Model[]> {
    if (!cred || !cred.value.trim()) {
      throw new Error('chyme: the Gemini credential is missing');
    }

    const endpoint = resolveEndpoint(this.baseURL(), `${apiVersion}/models`);
    const headers = new Headers({ Accept: 'application/json', 'x-goog-api-key': cred.value });

    let response: GlobalResponse;
    try {
      response = await fetchSameHost(endpoint, { method: 'GET', headers });
    } catch {
      throw newError(
        'provider_unavailable',
        503,
        true,
        this.id(),
        'The provider could not be reached.',
      );
    }
    const { body } = await readBounded(response, 8 << 20);
    if (response.status !== 200) {
      throw this.normalizeError(response, body);
    }

    let payload: {
      models?: Array<{
        name?: string;
        displayName?: string;
        inputTokenLimit?: number;
        supportedGenerationMethods?: string[];
      }>;
    };
    try {
      payload = JSON.parse(body) as typeof payload;
    } catch {
      throw newError(
        'provider_error',
        502,
        false,
        this.id(),
        'The provider returned an unreadable model list.',
      );
    }

    const models: Model[] = [];
    for (const entry of payload.models ?? []) {
      const id = (entry.name ?? '').replace(/^models\//, '');
      if (!id) continue;
      const model: Model = {
        id,
        display_name: entry.displayName,
        provider: this.id(),
        context_window: entry.inputTokenLimit,
        capabilities: geminiCapabilities(entry.supportedGenerationMethods ?? []),
      };
      models.push(model);
    }
    return models;
  }

  async newRequest(cred: Credential, req: Request): Promise<RequestInit & { url: string }> {
    if (!cred || !cred.value.trim()) {
      throw new Error('chyme: the Gemini credential is missing');
    }
    const model = req.model.trim();
    if (!model) {
      throw new Error('chyme: a model is required');
    }

    const body = this.buildBody(req);

    // The model name reaches the provider's path, so it is escaped. A model
    // name cannot walk out of the provider's own API root.
    const escaped = encodeURIComponent(model);
    let path = `${apiVersion}/models/${escaped}:generateContent`;
    if (req.stream) path = `${apiVersion}/models/${escaped}:streamGenerateContent`;

    let endpoint = resolveEndpoint(this.baseURL(), path);
    if (req.stream) endpoint += '?alt=sse';

    const headers = new Headers({
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'x-goog-api-key': cred.value,
    });
    if (req.stream) headers.set('Accept', 'text/event-stream');

    return { url: endpoint, method: 'POST', headers, body };
  }

  private buildBody(req: Request): string {
    const payload: Record<string, unknown> = {};

    if (req.system && req.system.trim()) {
      payload['systemInstruction'] = { role: 'system', parts: [{ text: req.system }] };
    }

    const contents: GeminiContent[] = [];
    for (const message of req.messages) {
      const parts: GeminiPart[] = [];
      for (const part of message.content) {
        switch (part.kind) {
          case PartText:
            parts.push({ text: part.text });
            break;
          case 'tool_result':
            parts.push({ text: part.text });
            break;
          default:
            // The provider's multimodal format is added when the model
            // supports it.
            break;
        }
      }
      if (parts.length === 0) continue;
      contents.push({ role: geminiRole(message), parts });
    }
    payload['contents'] = contents;

    const config: Record<string, unknown> = {};
    if (req.temperature !== undefined) config['temperature'] = req.temperature;
    if (req.topP !== undefined) config['topP'] = req.topP;
    if (req.maxTokens !== undefined) config['maxOutputTokens'] = req.maxTokens;
    if (req.stop && req.stop.length > 0) config['stopSequences'] = req.stop;
    if (Object.keys(config).length > 0) payload['generationConfig'] = config;

    return JSON.stringify(payload);
  }

  parseResponse(response: GlobalResponse, body: string): ProviderResponse {
    let payload: GeminiResponseBody;
    try {
      payload = JSON.parse(body) as GeminiResponseBody;
    } catch {
      throw newError(
        'provider_error',
        502,
        false,
        this.id(),
        'The provider returned an unreadable response.',
      );
    }
    if (payload.error) {
      throw classifyProviderCode(this.id(), 502, payload.error.status ?? '');
    }
    if (payload.promptFeedback?.blockReason) {
      throw newError(
        'invalid_request',
        400,
        false,
        this.id(),
        'The provider blocked this request.',
      );
    }
    const candidate = payload.candidates?.[0];
    if (!candidate) {
      throw newError('provider_error', 502, false, this.id(), 'The provider returned no answer.');
    }

    const content: Part[] = [];
    if (candidate.content) {
      for (const part of candidate.content.parts) {
        if (part.text) content.push({ kind: PartText, text: part.text });
      }
    }

    const result: ProviderResponse = {
      model: payload.modelVersion ?? '',
      content,
      finishReason: geminiFinishReason(candidate.finishReason),
      usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
      raw: body,
    };
    if (payload.usageMetadata) {
      result.usage = {
        prompt_tokens: payload.usageMetadata.promptTokenCount ?? 0,
        completion_tokens: payload.usageMetadata.candidatesTokenCount ?? 0,
        total_tokens: payload.usageMetadata.totalTokenCount ?? 0,
        cached_tokens: payload.usageMetadata.cachedContentTokenCount ?? 0,
      };
    }
    return result;
  }

  newStream(response: GlobalResponse): Stream {
    if (!response || response.status !== 200) {
      throw newError(
        'provider_unavailable',
        502,
        true,
        this.id(),
        'The provider refused the stream.',
      );
    }
    return new GeminiStream(new SSEReader(response.body));
  }

  /** ErrorUsage reads the token counts out of a failed response. */
  errorUsage(body: string): Usage {
    try {
      const payload = JSON.parse(body) as GeminiResponseBody;
      return {
        prompt_tokens: payload.usageMetadata?.promptTokenCount ?? 0,
        completion_tokens: payload.usageMetadata?.candidatesTokenCount ?? 0,
        total_tokens: payload.usageMetadata?.totalTokenCount ?? 0,
      };
    } catch {
      return { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };
    }
  }

  normalizeError(response: GlobalResponse | null, body: string) {
    const status = response?.status ?? 502;
    try {
      const payload = JSON.parse(body) as GeminiResponseBody;
      if (payload.error) {
        return classifyProviderCode(this.id(), status, payload.error.status ?? '');
      }
    } catch {
      // fall through to the status mapping
    }
    return statusError(this.id(), status);
  }
}

function geminiRole(message: Message): string {
  switch (message.role) {
    case 'assistant':
      return 'model';
    default:
      return 'user';
  }
}

function geminiCapabilities(methods: string[]): string[] {
  const capabilities: string[] = [];
  for (const method of methods) {
    switch (method) {
      case 'generateContent':
        capabilities.push('chat');
        break;
      case 'streamGenerateContent':
        capabilities.push('streaming');
        break;
      case 'countTokens':
        capabilities.push('count_tokens');
        break;
      case 'embedContent':
        capabilities.push('embeddings');
        break;
    }
  }
  return capabilities;
}

function geminiFinishReason(reason: string | undefined): FinishReason {
  switch (reason) {
    case 'STOP':
      return FinishStop;
    case 'MAX_TOKENS':
      return FinishLength;
    case 'SAFETY':
    case 'RECITATION':
    case 'BLOCKLIST':
    case 'PROHIBITED_CONTENT':
    case 'SPII':
      return FinishContentFilter;
    case '':
    default:
      return FinishUnknown;
  }
}

/** The provider sends one `data:` line per chunk, each a complete response. */
class GeminiStream implements Stream {
  private closed = false;

  constructor(private readonly reader: SSEReader) {}

  async next(): Promise<Event | null> {
    for (;;) {
      const raw = await this.reader.next();
      if (!raw) return null;
      if (!raw.data) continue;

      let chunk: GeminiResponseBody;
      try {
        chunk = JSON.parse(raw.data) as GeminiResponseBody;
      } catch {
        throw newError(
          'provider_error',
          502,
          false,
          'gemini',
          'The provider ended the stream early.',
        );
      }
      if (chunk.error) {
        throw classifyProviderCode('gemini', 502, chunk.error.status ?? '');
      }

      if (chunk.usageMetadata) {
        return {
          kind: 'usage',
          usage: {
            prompt_tokens: chunk.usageMetadata.promptTokenCount ?? 0,
            completion_tokens: chunk.usageMetadata.candidatesTokenCount ?? 0,
            total_tokens: chunk.usageMetadata.totalTokenCount ?? 0,
            cached_tokens: chunk.usageMetadata.cachedContentTokenCount ?? 0,
          },
        };
      }

      const candidate = chunk.candidates?.[0];
      if (!candidate) continue;

      if (candidate.content) {
        for (const part of candidate.content.parts) {
          if (part.text) return { kind: 'text_delta', text: part.text };
        }
      }
      if (candidate.finishReason) {
        return { kind: 'finish', finishReason: geminiFinishReason(candidate.finishReason) };
      }
    }
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    await this.reader.close();
  }
}
