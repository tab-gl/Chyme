type GlobalResponse = globalThis.Response;
/**
 * The OpenAI adapter, and the base of the OpenAI-compatible providers.
 *
 * The wire format follows the official OpenAI API documentation: the
 * chat completions endpoint, the models endpoint, the bearer credential and
 * the Server-Sent Events stream. The base URL is a constant of the adapter,
 * so a caller can never point Chyme at another host.
 */

import { classifyProviderCode, newError, statusError } from './errors';
import { fetchSameHost, readBounded, resolveEndpoint, SSEReader } from './http';
import {
  FinishContentFilter,
  FinishLength,
  FinishStop,
  FinishToolCall,
  FinishUnknown,
  PartText,
  PartToolCall,
  PartToolResult,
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

export class OpenAICompatible {
  constructor(
    private readonly providerID: string,
    private readonly providerDisplayName: string,
    private readonly endpoint: string,
    private readonly scheme: AuthScheme = 'bearer',
    private readonly authHeader = '',
  ) {}

  id(): string {
    return this.providerID;
  }

  displayName(): string {
    return this.providerDisplayName;
  }

  authScheme(): AuthScheme {
    return this.scheme;
  }

  baseURL(): string {
    return this.endpoint.replace(/\/+$/, '');
  }

  private applyAuth(headers: Headers, cred: Credential): void {
    if (this.scheme === 'header' && this.authHeader) {
      headers.set(this.authHeader, cred.value);
      return;
    }
    headers.set('Authorization', `Bearer ${cred.value}`);
  }

  async listModels(cred: Credential): Promise<Model[]> {
    if (!cred || !cred.value.trim()) {
      throw new Error(`chyme: the ${this.providerDisplayName} credential is missing`);
    }

    const endpoint = resolveEndpoint(this.baseURL(), '/models');
    const headers = new Headers({ Accept: 'application/json' });
    this.applyAuth(headers, cred);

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

    let payload: { data?: Array<{ id?: string; owned_by?: string }> };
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
    for (const entry of payload.data ?? []) {
      if (!entry.id) continue;
      models.push({ id: entry.id, provider: this.id(), owned_by: entry.owned_by });
    }
    return models;
  }

  async newRequest(cred: Credential, req: Request): Promise<RequestInit & { url: string }> {
    if (!cred || !cred.value.trim()) {
      throw new Error(`chyme: the ${this.providerDisplayName} credential is missing`);
    }
    if (!req.model.trim()) {
      throw new Error('chyme: a model is required');
    }

    const body = this.buildBody(req);
    const endpoint = resolveEndpoint(this.baseURL(), '/chat/completions');
    const headers = new Headers({
      'Content-Type': 'application/json',
      Accept: req.stream ? 'text/event-stream' : 'application/json',
    });
    this.applyAuth(headers, cred);

    return { url: endpoint, method: 'POST', headers, body };
  }

  private buildBody(req: Request): string {
    const payload: Record<string, unknown> = {
      model: req.model,
      stream: req.stream === true,
    };
    if (req.temperature !== undefined) payload['temperature'] = req.temperature;
    if (req.topP !== undefined) payload['top_p'] = req.topP;
    if (req.maxTokens !== undefined) payload['max_completion_tokens'] = req.maxTokens;
    if (req.stop && req.stop.length > 0) payload['stop'] = req.stop;
    if (req.stream) {
      payload['stream_options'] = { include_usage: true };
    }

    const messages: Array<Record<string, unknown>> = [];
    if (req.system && req.system.trim()) {
      messages.push({ role: 'system', content: req.system.trim() });
    }
    for (const message of req.messages) {
      for (const converted of convertMessage(message)) {
        messages.push(converted);
      }
    }
    payload['messages'] = messages;

    if (req.tools && req.tools.length > 0) {
      const tools = req.tools
        .filter((tool) => tool.name.trim() !== '')
        .map((tool) => ({
          type: 'function',
          function: {
            name: tool.name,
            description: tool.description,
            ...(tool.parameters ? { parameters: JSON.parse(tool.parameters) as unknown } : {}),
          },
        }));
      if (tools.length > 0) payload['tools'] = tools;
    }

    return JSON.stringify(payload);
  }

  parseResponse(response: GlobalResponse, body: string): ProviderResponse {
    let payload: OpenAIResponseBody;
    try {
      payload = JSON.parse(body) as OpenAIResponseBody;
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
      throw classifyProviderCode(this.id(), 502, payload.error.code ?? '');
    }
    const choice = payload.choices?.[0];
    if (!choice) {
      throw newError('provider_error', 502, false, this.id(), 'The provider returned no answer.');
    }

    const content: Part[] = [];
    const message = choice.message;
    if (message?.content) {
      content.push({ kind: PartText, text: message.content });
    }
    for (const call of message?.tool_calls ?? []) {
      content.push({
        kind: PartToolCall,
        text: call.function?.name,
        toolCallID: call.id,
        toolArguments: call.function?.arguments ?? '',
      });
    }

    return {
      model: payload.model ?? '',
      content,
      finishReason: finishReason(choice.finish_reason),
      usage: {
        prompt_tokens: payload.usage?.prompt_tokens ?? 0,
        completion_tokens: payload.usage?.completion_tokens ?? 0,
        total_tokens: payload.usage?.total_tokens ?? 0,
        cached_tokens: payload.usage?.prompt_tokens_details?.cached_tokens ?? 0,
      },
      raw: body,
    };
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
    return new OpenAIStream(this.id(), new SSEReader(response.body));
  }

  /** ErrorUsage reads the token counts out of a failed response. */
  errorUsage(body: string): Usage {
    try {
      const payload = JSON.parse(body) as {
        usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
      };
      return {
        prompt_tokens: payload.usage?.prompt_tokens ?? 0,
        completion_tokens: payload.usage?.completion_tokens ?? 0,
        total_tokens: payload.usage?.total_tokens ?? 0,
      };
    } catch {
      return { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };
    }
  }

  normalizeError(response: GlobalResponse | null, body: string) {
    const status = response?.status ?? 502;
    let payload: OpenAIResponseBody | null;
    try {
      payload = JSON.parse(body) as OpenAIResponseBody;
    } catch {
      payload = null;
    }
    if (payload?.error) {
      return classifyProviderCode(this.id(), status, payload.error.code ?? '');
    }
    return statusError(this.id(), status);
  }
}

interface OpenAIToolCall {
  id?: string;
  type?: string;
  function?: { name?: string; arguments?: string };
}

interface OpenAIResponseBody {
  id?: string;
  object?: string;
  model?: string;
  choices?: Array<{
    index?: number;
    message?: { role?: string; content?: string; tool_calls?: OpenAIToolCall[] };
    delta?: { role?: string; content?: string; tool_calls?: OpenAIToolCall[] };
    finish_reason?: string;
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
    prompt_tokens_details?: { cached_tokens?: number };
  };
  error?: { message?: string; type?: string; code?: string; param?: string };
}

/** Translate one Chyme message into provider messages. */
export function convertMessage(message: Message): Array<Record<string, unknown>> {
  let text = '';
  const calls: Array<Record<string, unknown>> = [];
  let toolResult: Record<string, unknown> | null = null;

  for (const part of message.content) {
    switch (part.kind) {
      case PartText:
        text += part.text ?? '';
        break;
      case PartToolCall: {
        calls.push({
          id: part.toolCallID,
          type: 'function',
          function: { name: part.text, arguments: part.toolArguments || '{}' },
        });
        break;
      }
      case PartToolResult:
        toolResult = { role: 'tool', content: part.text ?? '', tool_call_id: part.toolCallID };
        break;
      case 'image':
      case 'audio':
        // The provider's multimodal format is added when the model supports it.
        break;
    }
  }

  if (toolResult) {
    return [toolResult];
  }
  const converted: Record<string, unknown> = { role: message.role, content: text };
  if (calls.length > 0) converted['tool_calls'] = calls;
  return [converted];
}

/** Map the provider's finish reason onto Chyme's vocabulary. */
export function finishReason(reason: string | undefined): FinishReason {
  switch (reason) {
    case 'stop':
      return FinishStop;
    case 'length':
      return FinishLength;
    case 'tool_calls':
    case 'function_call':
      return FinishToolCall;
    case 'content_filter':
      return FinishContentFilter;
    default:
      return FinishUnknown;
  }
}

export class OpenAIStream implements Stream {
  constructor(
    private readonly providerID: string,
    private readonly reader: SSEReader,
    private closed = false,
  ) {}

  async next(): Promise<Event | null> {
    for (;;) {
      const raw = await this.reader.next();
      if (!raw) {
        return null;
      }
      if (!raw.data) continue;
      if (raw.data === '[DONE]') {
        return null;
      }

      let chunk: OpenAIResponseBody;
      try {
        chunk = JSON.parse(raw.data) as OpenAIResponseBody;
      } catch {
        throw newError(
          'provider_error',
          502,
          false,
          this.providerID,
          'The provider ended the stream early.',
        );
      }
      if (chunk.error) {
        throw classifyProviderCode(this.providerID, 502, chunk.error.code ?? '');
      }

      if ((chunk.usage?.total_tokens ?? 0) > 0 || (chunk.usage?.prompt_tokens ?? 0) > 0) {
        return {
          kind: 'usage',
          usage: {
            prompt_tokens: chunk.usage?.prompt_tokens ?? 0,
            completion_tokens: chunk.usage?.completion_tokens ?? 0,
            total_tokens: chunk.usage?.total_tokens ?? 0,
            cached_tokens: chunk.usage?.prompt_tokens_details?.cached_tokens ?? 0,
          },
        };
      }

      const choice = chunk.choices?.[0];
      if (!choice) continue;

      if (choice.delta?.tool_calls && choice.delta.tool_calls.length > 0) {
        const call = choice.delta.tool_calls[0]!;
        return {
          kind: 'tool_call_delta',
          toolCallID: call.id,
          text: call.function?.name,
          toolArguments: call.function?.arguments ?? '',
        };
      }
      if (choice.delta?.content) {
        return { kind: 'text_delta', text: choice.delta.content };
      }
      if (choice.finish_reason) {
        return { kind: 'finish', finishReason: finishReason(choice.finish_reason) };
      }
    }
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    await this.reader.close();
  }
}
