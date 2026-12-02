/**
 * The Anthropic wire door: read an Anthropic Messages request and write an
 * Anthropic Messages answer, from the same internal shapes as the OpenAI
 * door.
 */

import type { ChatRequest, ChatResponse } from './types';
import { chymeDetails } from './wire';
import type { Message, Part, Tool } from '../providers/types';

interface AnthropicRequestBody {
  model?: string;
  max_tokens?: number;
  system?: string;
  messages?: AnthropicRequestMessage[];
  tools?: Array<{
    name?: string;
    description?: string;
    input_schema?: unknown;
  }>;
  stream?: boolean;
  temperature?: number;
  top_p?: number;
  stop_sequences?: string[];
  skills?: string[];
  fallback_models?: string[];
}

interface AnthropicRequestMessage {
  role?: string;
  content?: Array<{
    type?: string;
    text?: string;
    id?: string;
    name?: string;
    input?: unknown;
    tool_use_id?: string;
    content?: string;
  }>;
}

/** Read an Anthropic messages request. */
export function parseAnthropic(body: string): ChatRequest {
  let payload: AnthropicRequestBody;
  try {
    payload = JSON.parse(body) as AnthropicRequestBody;
  } catch (cause) {
    throw new Error('chyme: the request body is not valid JSON', { cause });
  }

  const request: ChatRequest = {
    model: (payload.model ?? '').trim(),
    messages: [],
    system: (payload.system ?? '').trim() || undefined,
    skills: payload.skills,
    fallbacks: payload.fallback_models,
    stream: payload.stream === true,
    temperature: payload.temperature,
    topP: payload.top_p,
    stop: payload.stop_sequences,
  };
  if (payload.max_tokens !== undefined && payload.max_tokens > 0) {
    request.maxTokens = payload.max_tokens;
  }

  for (const message of payload.messages ?? []) {
    const converted = parseAnthropicMessage(message);
    if (converted) request.messages.push(...converted);
  }

  if (payload.tools) {
    const tools: Tool[] = [];
    for (const tool of payload.tools) {
      const name = (tool.name ?? '').trim();
      if (!name) continue;
      tools.push({
        name,
        description: tool.description,
        parameters: tool.input_schema == null ? undefined : JSON.stringify(tool.input_schema),
      });
    }
    if (tools.length > 0) request.tools = tools;
  }

  return request;
}

function parseAnthropicMessage(message: AnthropicRequestMessage): Message[] | null {
  let role = (message.role ?? '').trim().toLowerCase();
  if (role !== 'user' && role !== 'assistant') role = 'user';

  const parts: Part[] = [];
  let text = '';

  for (const block of message.content ?? []) {
    switch (block.type) {
      case 'text':
        text += block.text ?? '';
        break;
      case 'tool_use':
        parts.push({
          kind: 'tool_call',
          text: block.name,
          toolCallID: block.id,
          toolArguments: block.input == null ? '{}' : JSON.stringify(block.input),
        });
        break;
      case 'tool_result':
        parts.push({
          kind: 'tool_result',
          toolCallID: block.tool_use_id,
          text: block.content,
        });
        break;
      default:
        break;
    }
  }

  if (text) {
    parts.unshift({ kind: 'text', text });
  }
  if (parts.length === 0) return null;
  return [{ role: role as Message['role'], content: parts }];
}

/** Write an answer in the Anthropic messages shape. */
export function anthropicAnswer(
  response: ChatResponse,
  id: string,
  model: string,
): Record<string, unknown> {
  const content: Array<Record<string, unknown>> = [];

  for (const part of response.content) {
    if (part.kind === 'text' && part.text) {
      content.push({ type: 'text', text: part.text });
    }
  }

  for (const call of response.tool_calls ?? []) {
    let input: unknown;
    try {
      input = call.arguments ? JSON.parse(call.arguments) : {};
    } catch {
      input = {};
    }
    content.push({ type: 'tool_use', id: call.id, name: call.name, input });
  }

  return {
    id,
    type: 'message',
    role: 'assistant',
    model,
    content,
    stop_reason: anthropicStopReason(response.finish_reason),
    stop_sequence: null,
    usage: {
      input_tokens: response.usage.prompt_tokens,
      output_tokens: response.usage.completion_tokens,
    },
    chyme: chymeDetails(response),
  };
}

function anthropicStopReason(reason: ChatResponse['finish_reason']): string {
  switch (reason) {
    case 'stop':
      return 'end_turn';
    case 'length':
      return 'max_tokens';
    case 'tool_call':
      return 'tool_use';
    case 'content_filter':
      return 'refusal';
    default:
      return 'end_turn';
  }
}

// --- streamed events ---------------------------------------------------------
// The Anthropic protocol names its events, so each helper returns the name
// beside the payload.

/** Opens an Anthropic stream. */
export function anthropicStreamStart(
  id: string,
  model: string,
  usage: { prompt_tokens: number; completion_tokens: number },
): [string, Record<string, unknown>] {
  return [
    'message_start',
    {
      type: 'message_start',
      message: {
        id,
        type: 'message',
        role: 'assistant',
        model,
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: usage.prompt_tokens, output_tokens: usage.completion_tokens },
      },
    },
  ];
}

/** Carries a piece of the answer. */
export function anthropicStreamText(
  index: number,
  text: string,
): [string, Record<string, unknown>] {
  return [
    'content_block_delta',
    { type: 'content_block_delta', index, delta: { type: 'text_delta', text } },
  ];
}

/** Carries a tool the model asked for. */
export function anthropicStreamTool(
  index: number,
  id: string,
  name: string,
  argumentsJson: string,
): [string, Record<string, unknown>] {
  return [
    'content_block_delta',
    {
      type: 'content_block_delta',
      index,
      delta: { type: 'input_json_delta', partial_json: argumentsJson },
    },
  ];
}

/** Closes an Anthropic stream. */
export function anthropicStreamEnd(
  reason: ChatResponse['finish_reason'],
  usage: { prompt_tokens: number; completion_tokens: number },
): [string, Record<string, unknown>] {
  return [
    'message_delta',
    {
      type: 'message_delta',
      delta: { stop_reason: anthropicStopReason(reason) },
      usage: { input_tokens: usage.prompt_tokens, output_tokens: usage.completion_tokens },
    },
  ];
}

/** Terminates an Anthropic stream. */
export function anthropicStop(): [string, Record<string, unknown>] {
  return ['message_stop', { type: 'message_stop' }];
}

/** Reads the time of an answer, for the answer's identifier. */
export function anthropicTime(created: Date): string {
  // Go uses UnixNano; emulate with milliseconds since epoch plus a random-free suffix.
  return `msg_${created.getTime()}000000`;
}
