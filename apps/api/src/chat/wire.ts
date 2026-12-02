/**
 * The wire formats Chyme speaks.
 *
 * A developer can point an OpenAI client or an Anthropic client at Chyme.
 * Both request shapes are read into the same internal request, and both
 * answer shapes are written from the same internal answer, so a Chyme
 * request behaves the same whichever door it came through.
 *
 * The extensions Chyme adds — the skills of a conversation, the models to
 * fall back to — sit beside the standard fields. A client that does not
 * know them ignores them.
 */

import type { ChatRequest, ChatResponse } from './types';
import { responseText } from './types';
import type { Message, Part, Tool } from '../providers/types';

interface OpenAIRequestBody {
  model?: string;
  messages?: OpenAIRequestMessage[];
  stream?: boolean;
  tools?: OpenAIRequestTool[];
  system?: string;
  skills?: string[];
  fallback_models?: string[];
  temperature?: number;
  top_p?: number;
  max_tokens?: number;
  max_completion_tokens?: number;
  stop?: string | string[];
}

interface OpenAIRequestMessage {
  role?: string;
  content?: unknown;
  tool_calls?: Array<{
    id?: string;
    type?: string;
    function?: { name?: string; arguments?: string };
  }>;
  tool_call_id?: string;
  name?: string;
}

interface OpenAIRequestTool {
  type?: string;
  function?: { name?: string; description?: string; parameters?: unknown };
}

/**
 * Read an OpenAI chat completions request.
 *
 * The request is read into Chyme's own shape. Anything Chyme cannot use is
 * ignored rather than refused, so a client that sends a field Chyme does
 * not know still gets an answer.
 */
export function parseOpenAI(body: string): ChatRequest {
  let payload: OpenAIRequestBody;
  try {
    payload = JSON.parse(body) as OpenAIRequestBody;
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
  };

  if (payload.max_completion_tokens !== undefined) {
    request.maxTokens = payload.max_completion_tokens;
  } else if (payload.max_tokens !== undefined) {
    request.maxTokens = payload.max_tokens;
  }

  request.stop = parseOpenAIStop(payload.stop);

  const systemParts: string[] = [];
  for (const message of payload.messages ?? []) {
    const { converted, system } = parseOpenAIMessage(message);
    if (system) systemParts.push(system);
    if (converted) request.messages.push(...converted);
  }
  if (systemParts.length > 0) {
    const joined = systemParts.join('\n\n');
    request.system = request.system ? `${request.system}\n\n${joined}` : joined;
  }

  if (payload.tools) {
    const tools: Tool[] = [];
    for (const tool of payload.tools) {
      if (tool.type && tool.type !== 'function') continue;
      const fn = tool.function;
      if (!fn || !(fn.name ?? '').trim()) continue;
      tools.push({
        name: (fn.name ?? '').trim(),
        description: fn.description,
        parameters: fn.parameters == null ? undefined : JSON.stringify(fn.parameters),
      });
    }
    if (tools.length > 0) request.tools = tools;
  }

  return request;
}

/** Read one turn of the conversation. A system turn frames the conversation; it is not a message. */
function parseOpenAIMessage(message: OpenAIRequestMessage): {
  converted?: Message[];
  system?: string;
} {
  let role = (message.role ?? '').trim().toLowerCase();
  switch (role) {
    case 'system':
      return { system: openAIText(message.content) };
    case 'user':
    case 'assistant':
    case 'tool':
      break;
    default:
      role = 'user';
  }

  if (message.tool_calls && message.tool_calls.length > 0) {
    const parts: Part[] = [];
    for (const call of message.tool_calls) {
      parts.push({
        kind: 'tool_call',
        text: call.function?.name,
        toolCallID: call.id,
        toolArguments: call.function?.arguments ?? '',
      });
    }
    return { converted: [{ role: role as Message['role'], content: parts }] };
  }

  if (role === 'tool') {
    return {
      converted: [
        {
          role: 'tool',
          content: [
            {
              kind: 'tool_result',
              toolCallID: message.tool_call_id,
              text: openAIText(message.content),
            },
          ],
        },
      ],
    };
  }

  const text = openAIText(message.content);
  if (!text) return {};
  return { converted: [{ role: role as Message['role'], content: [{ kind: 'text', text }] }] };
}

/** Read the text of a message: either a string or a list of content parts. */
function openAIText(content: unknown): string {
  if (content == null) return '';
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';

  let text = '';
  for (const part of content) {
    if (!part || typeof part !== 'object') continue;
    const type = (part as { type?: string }).type ?? '';
    const partText = (part as { text?: string }).text ?? '';
    switch (type) {
      case 'text':
      case 'input_text':
      case '':
        text += partText;
        break;
      case 'image_url':
      case 'input_image': {
        const url = (part as { image_url?: { url?: string } }).image_url?.url ?? '';
        if (url) text += url;
        break;
      }
    }
  }
  return text;
}

/** Read the stop sequences, which may be one string or a list of them. */
function parseOpenAIStop(stop: string | string[] | undefined): string[] | undefined {
  if (stop == null) return undefined;
  if (typeof stop === 'string') {
    return stop === '' ? undefined : [stop];
  }
  if (Array.isArray(stop)) {
    const values = stop.filter(
      (value): value is string => typeof value === 'string' && value !== '',
    );
    return values.length > 0 ? values : undefined;
  }
  return undefined;
}

// --- answers ---------------------------------------------------------------

/** Write an answer in the OpenAI chat completions shape. */
export function openAIAnswer(
  response: ChatResponse,
  id: string,
  created: Date,
): Record<string, unknown> {
  const toolCalls = response.tool_calls ?? [];
  const text = responseText(response);

  const message: Record<string, unknown> = { role: 'assistant', content: text };
  if (toolCalls.length > 0) {
    message['tool_calls'] = toolCalls.map((call) => ({
      id: call.id,
      type: 'function',
      function: {
        name: call.name,
        arguments: call.arguments && call.arguments !== '' ? call.arguments : '{}',
      },
    }));
  }

  return {
    id,
    object: 'chat.completion',
    created: Math.floor(created.getTime() / 1000),
    model: response.model,
    choices: [
      {
        index: 0,
        message,
        finish_reason: openAIFinishReason(response.finish_reason),
      },
    ],
    usage: {
      prompt_tokens: response.usage.prompt_tokens,
      completion_tokens: response.usage.completion_tokens,
      total_tokens: response.usage.total_tokens,
    },
    chyme: chymeDetails(response),
  };
}

/** The fields Chyme adds to its own answers. */
export function chymeDetails(response: ChatResponse): Record<string, unknown> {
  const attempts = response.attempts.map((attempt) => ({
    provider: attempt.provider,
    model: attempt.model,
    status: attempt.status,
    code: attempt.code,
    message: attempt.message,
    duration_ms: attempt.duration_ms,
  }));

  const estimates = response.estimates.map((estimate) => ({
    provider: estimate.provider,
    model: estimate.model,
    input_cost: estimate.input_cost,
    output_cost: estimate.output_cost,
    total_cost: estimate.total_cost,
    currency: estimate.currency,
    source_url: estimate.source_url,
    verified_at: estimate.verified_at,
    is_estimate: estimate.is_estimate,
  }));

  return {
    provider: response.provider,
    attempts,
    estimates,
  };
}

function openAIFinishReason(reason: ChatResponse['finish_reason']): string {
  switch (reason) {
    case 'stop':
      return 'stop';
    case 'length':
      return 'length';
    case 'tool_call':
      return 'tool_calls';
    case 'content_filter':
      return 'content_filter';
    case 'error':
      return 'error';
    default:
      return 'stop';
  }
}

/** Write one streamed chunk in the OpenAI shape. */
export function openAIChunk(
  id: string,
  model: string,
  created: Date,
  delta: Record<string, unknown>,
  finishReason: string | null,
): Record<string, unknown> {
  return {
    id,
    object: 'chat.completion.chunk',
    created: Math.floor(created.getTime() / 1000),
    model,
    choices: [{ index: 0, delta, finish_reason: finishReason }],
  };
}
