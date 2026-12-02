type GlobalResponse = globalThis.Response;
/**
 * The Anthropic adapter.
 *
 * The wire format follows Anthropic's own documentation: the `/v1/messages`
 * endpoint, the `Authorization` header, the `anthropic-version` header, the
 * `content` block list of the answer and the `input_tokens`/`output_tokens`
 * usage. The base URL is a constant of the adapter, so a caller can never
 * point Chyme at another host.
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

export const AnthropicVersion = '2026-10-21';

/** The Anthropic API requires `max_tokens`, so a request without one still needs a budget. */
export const AnthropicDefaultMaxTokens = 4096;

interface AnthropicContent {
  type: string;
  text?: string;
  id?: string;
  name?: string;
  input?: unknown;
  tool_use_id?: string;
  content?: string;
  is_error?: boolean;
}

interface AnthropicResponseBody {
  id?: string;
  type?: string;
  role?: string;
  model?: string;
  content?: AnthropicContent[];
  stop_reason?: string;
  usage?: { input_tokens?: number; output_tokens?: number };
  error?: { type?: string; message?: string };
}

export class Anthropic {
  private readonly endpoint = 'https://api.anthropic.com';

  id(): string {
    return 'anthropic';
  }

  displayName(): string {
    return 'Anthropic';
  }

  authScheme(): AuthScheme {
    return 'bearer';
  }

  baseURL(): string {
    return this.endpoint;
  }

  async listModels(cred: Credential): Promise<Model[]> {
    if (!cred || !cred.value.trim()) {
      throw new Error('chyme: the Anthropic credential is missing');
    }

    const endpoint = resolveEndpoint(this.baseURL(), '/v1/models');
    const headers = new Headers({
      Accept: 'application/json',
      'anthropic-version': AnthropicVersion,
      Authorization: `Bearer ${cred.value}`,
    });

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

    let payload: { data?: Array<{ id?: string; display_name?: string }> };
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
      models.push({ id: entry.id, display_name: entry.display_name, provider: this.id() });
    }
    return models;
  }

  async newRequest(cred: Credential, req: Request): Promise<RequestInit & { url: string }> {
    if (!cred || !cred.value.trim()) {
      throw new Error('chyme: the Anthropic credential is missing');
    }
    if (!req.model.trim()) {
      throw new Error('chyme: a model is required');
    }

    const body = this.buildBody(req);
    const endpoint = resolveEndpoint(this.baseURL(), '/v1/messages');
    const headers = new Headers({
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'anthropic-version': AnthropicVersion,
      Authorization: `Bearer ${cred.value}`,
    });
    if (req.stream) headers.set('Accept', 'text/event-stream');

    return { url: endpoint, method: 'POST', headers, body };
  }

  private buildBody(req: Request): string {
    const maxTokens =
      req.maxTokens !== undefined && req.maxTokens > 0 ? req.maxTokens : AnthropicDefaultMaxTokens;

    const payload: Record<string, unknown> = {
      model: req.model,
      max_tokens: maxTokens,
    };
    if (req.system && req.system.trim()) payload['system'] = req.system;
    if (req.stream === true) payload['stream'] = true;
    if (req.temperature !== undefined) payload['temperature'] = req.temperature;
    if (req.topP !== undefined) payload['top_p'] = req.topP;
    if (req.stop && req.stop.length > 0) payload['stop_sequences'] = req.stop;

    const messages: Array<Record<string, unknown>> = [];
    for (const message of req.messages) {
      messages.push(...convertMessage(message));
    }
    payload['messages'] = messages;

    if (req.tools && req.tools.length > 0) {
      payload['tools'] = req.tools
        .filter((tool) => tool.name.trim() !== '')
        .map((tool) => {
          const entry: Record<string, unknown> = { name: tool.name };
          if (tool.description) entry['description'] = tool.description;
          if (tool.parameters) {
            entry['input_schema'] = JSON.parse(tool.parameters) as unknown;
          }
          return entry;
        });
    }

    return JSON.stringify(payload);
  }

  parseResponse(response: GlobalResponse, body: string): ProviderResponse {
    let payload: AnthropicResponseBody;
    try {
      payload = JSON.parse(body) as AnthropicResponseBody;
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
      throw classifyProviderCode(this.id(), 502, payload.error.type ?? '');
    }
    if (!payload.content || payload.content.length === 0) {
      throw newError('provider_error', 502, false, this.id(), 'The provider returned no answer.');
    }

    const content: Part[] = [];
    for (const block of payload.content) {
      switch (block.type) {
        case 'text':
          if (block.text) content.push({ kind: PartText, text: block.text });
          break;
        case 'tool_use':
          content.push({
            kind: 'tool_call',
            text: block.name,
            toolCallID: block.id,
            toolArguments: block.input == null ? '{}' : JSON.stringify(block.input),
          });
          break;
      }
    }

    const inputTokens = payload.usage?.input_tokens ?? 0;
    const outputTokens = payload.usage?.output_tokens ?? 0;
    return {
      model: payload.model ?? '',
      content,
      finishReason: anthropicFinishReason(payload.stop_reason),
      usage: {
        prompt_tokens: inputTokens,
        completion_tokens: outputTokens,
        total_tokens: inputTokens + outputTokens,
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
    return new AnthropicStream(new SSEReader(response.body));
  }

  /** ErrorUsage reads the token counts out of a failed response. */
  errorUsage(body: string): Usage {
    try {
      const payload = JSON.parse(body) as {
        usage?: { input_tokens?: number; output_tokens?: number };
      };
      const input = payload.usage?.input_tokens ?? 0;
      const output = payload.usage?.output_tokens ?? 0;
      return { prompt_tokens: input, completion_tokens: output, total_tokens: input + output };
    } catch {
      return { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };
    }
  }

  normalizeError(response: GlobalResponse | null, body: string) {
    const status = response?.status ?? 502;
    let code: string;
    try {
      const payload = JSON.parse(body) as AnthropicResponseBody;
      code = payload.error?.type ?? '';
    } catch {
      code = '';
    }
    if (!code) return statusError(this.id(), status);
    return classifyProviderCode(this.id(), status, code);
  }
}

/**
 * Translate one Chyme message.
 *
 * Anthropic expects alternating user and assistant turns. A tool result is
 * carried in a user turn, which is how the API describes it.
 */
export function convertMessage(message: Message): Array<Record<string, unknown>> {
  let text = '';
  const blocks: AnthropicContent[] = [];
  const toolResults: AnthropicContent[] = [];

  for (const part of message.content) {
    switch (part.kind) {
      case PartText:
        text += part.text ?? '';
        break;
      case 'tool_call':
        blocks.push({
          type: 'tool_use',
          id: part.toolCallID,
          name: part.text,
          input: parseToolInput(part.toolArguments),
        });
        break;
      case 'tool_result':
        toolResults.push({
          type: 'tool_result',
          tool_use_id: part.toolCallID,
          content: part.text,
        });
        break;
      case 'image':
        if (part.data) {
          blocks.push({
            type: 'image',
            source: { type: 'base64', media_type: part.mediaType, data: part.data },
          } as unknown as AnthropicContent);
        }
        break;
      default:
        break;
    }
  }

  if (toolResults.length > 0) {
    return [{ role: 'user', content: toolResults }];
  }
  if (blocks.length > 0) {
    return [{ role: message.role, content: blocks }];
  }
  if (text.length === 0) return [];
  return [{ role: message.role, content: [{ type: 'text', text }] }];
}

function parseToolInput(argumentsJson: string | undefined): unknown {
  if (!argumentsJson || !argumentsJson.trim()) return {};
  try {
    return JSON.parse(argumentsJson) as unknown;
  } catch {
    return {};
  }
}

function anthropicFinishReason(reason: string | undefined): FinishReason {
  switch (reason) {
    case 'end_turn':
    case 'stop_sequence':
      return FinishStop;
    case 'max_tokens':
      return FinishLength;
    case 'tool_use':
      return FinishToolCall;
    case 'refusal':
      return FinishContentFilter;
    default:
      return FinishUnknown;
  }
}

/**
 * Reads the Anthropic event stream.
 *
 * The provider sends a named event per step of the answer: `message_start`
 * opens the message, `content_block_start` and `content_block_delta` carry
 * the content, `message_delta` carries the stop reason and the output token
 * count, and `message_stop` ends the stream.
 */
class AnthropicStream implements Stream {
  private closed = false;
  private pendingToolID = '';
  private pendingTool = '';
  private pendingFinish: FinishReason | '' = '';

  constructor(private readonly reader: SSEReader) {}

  async next(): Promise<Event | null> {
    for (;;) {
      if (this.pendingFinish) {
        const finish = this.pendingFinish;
        this.pendingFinish = '';
        return { kind: 'finish', finishReason: finish };
      }

      const raw = await this.reader.next();
      if (!raw) return null;
      if (!raw.data) continue;

      let chunk: {
        type?: string;
        delta?: { type?: string; text?: string; partial_json?: string; stop_reason?: string };
        content_block?: { type?: string; id?: string; name?: string; text?: string };
        message?: { model?: string; usage?: { input_tokens?: number; output_tokens?: number } };
        usage?: { input_tokens?: number; output_tokens?: number };
        error?: { type?: string; message?: string };
      };
      try {
        chunk = JSON.parse(raw.data) as typeof chunk;
      } catch {
        throw newError(
          'provider_error',
          502,
          false,
          'anthropic',
          'The provider ended the stream early.',
        );
      }

      switch (chunk.type) {
        case 'message_start': {
          const input = chunk.message?.usage?.input_tokens ?? 0;
          if (input > 0) {
            return {
              kind: 'usage',
              usage: { prompt_tokens: input, completion_tokens: 0, total_tokens: input },
            };
          }
          break;
        }
        case 'content_block_start': {
          if (chunk.content_block?.type === 'tool_use') {
            this.pendingToolID = chunk.content_block.id ?? '';
            this.pendingTool = '';
            return {
              kind: 'tool_call_delta',
              toolCallID: this.pendingToolID,
              text: chunk.content_block.name,
            };
          }
          break;
        }
        case 'content_block_delta': {
          switch (chunk.delta?.type) {
            case 'text_delta':
              if (chunk.delta.text) {
                return { kind: 'text_delta', text: chunk.delta.text };
              }
              break;
            case 'input_json_delta':
              this.pendingTool += chunk.delta.partial_json ?? '';
              return {
                kind: 'tool_call_delta',
                toolCallID: this.pendingToolID,
                toolArguments: this.pendingTool,
              };
          }
          break;
        }
        case 'message_delta': {
          const outputTokens = chunk.usage?.output_tokens ?? 0;
          const inputTokens = chunk.usage?.input_tokens ?? 0;
          if (chunk.delta?.stop_reason) {
            this.pendingFinish = anthropicFinishReason(chunk.delta.stop_reason);
          }
          if (outputTokens > 0) {
            return {
              kind: 'usage',
              usage: {
                prompt_tokens: inputTokens,
                completion_tokens: outputTokens,
                total_tokens: inputTokens + outputTokens,
              },
            };
          }
          if (this.pendingFinish) {
            const finish = this.pendingFinish;
            this.pendingFinish = '';
            return { kind: 'finish', finishReason: finish };
          }
          break;
        }
        case 'message_stop':
          return null;
        case 'error':
          if (chunk.error) {
            throw classifyProviderCode('anthropic', 502, chunk.error.type ?? '');
          }
          throw newError(
            'provider_error',
            502,
            false,
            'anthropic',
            'The provider ended the stream unexpectedly.',
          );
      }
    }
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    await this.reader.close();
  }
}
