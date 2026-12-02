import type { Message, Tool, Usage, Part, FinishReason } from '../providers/types';
import type { Estimate } from '../pricing/catalog';

/**
 * The Chyme chat surface: what a conversation request is, what an attempt
 * looked like, and the errors the callers react to.
 *
 * Everything the browser sends is treated as a suggestion. The owner of the
 * credentials comes from the verified Ace ID identity, never from the
 * request, so one developer can never spend another developer's key.
 */

export class ErrNoModel extends Error {
  readonly code = 'no_model';
  constructor(message = 'chyme: no model was named and none could be chosen') {
    super(message);
    this.name = 'ErrNoModel';
  }
}

export class ErrUnknownModel extends Error {
  readonly code = 'unknown_model';
  constructor(message = 'chyme: the model is not known') {
    super(message);
    this.name = 'ErrUnknownModel';
  }
}

export class ErrNoCredential extends Error {
  readonly code = 'no_credential';
  constructor(message = 'chyme: no credential is connected for that provider') {
    super(message);
    this.name = 'ErrNoCredential';
  }
}

export class ErrAllProvidersFailed extends Error {
  readonly code = 'all_providers_failed';
  constructor(message = 'chyme: every model in the chain failed') {
    super(message);
    this.name = 'ErrAllProvidersFailed';
  }
}

/** AutoModel asks Chyme to choose the model. */
export const AutoModel = 'auto';

export interface ChatRequest {
  /** The model to use. It is "provider/model", a bare model name, or "auto" to let Chyme choose. */
  model: string;
  /** The conversation so far. */
  messages: Message[];
  /** The system instruction. */
  system?: string;
  /** The tools the model may call. */
  tools?: Tool[];
  /** The skills that frame the conversation. */
  skills?: string[];
  /** Ask for a streamed answer. */
  stream?: boolean;
  temperature?: number;
  topP?: number;
  maxTokens?: number;
  stop?: string[];
  /** The models to try after the named one, in order. */
  fallbacks?: string[];
  /** Caps how many tool rounds one request may run. */
  maxToolRounds?: number;
}

/** Attempt records one model that was tried. */
export interface Attempt {
  /** The provider that was tried. */
  provider: string;
  /** The model that was tried. */
  model: string;
  /** "answered" or "failed". */
  status: string;
  /** The normalized error code of a failure. */
  code?: string;
  /** An explanation of a failure in Chyme's own words. */
  message?: string;
  /** What the attempt consumed. */
  usage: Usage;
  /** How long the attempt took, in milliseconds. */
  duration_ms: number;
}

/** A tool the model asked for. */
export interface ToolCall {
  /** Identifies the call. */
  id: string;
  /** The tool the model asked for. */
  name: string;
  /** The JSON arguments of the call. */
  arguments: string;
  /** The outcome of the call, when Chyme ran it. */
  result?: string;
  /** True when the call did not succeed. */
  failed?: boolean;
}

/** The answer to a conversation request. */
export interface ChatResponse {
  /** The provider that answered. */
  provider: string;
  /** The model that answered, written the way Chyme names it: "provider/model". */
  model: string;
  /** The model's own name at its provider. */
  provider_model?: string;
  /** The answer. */
  content: Part[];
  /** Why the model stopped. */
  finish_reason: FinishReason;
  /** The combined usage of every attempt. */
  usage: Usage;
  /** The cost estimates of every attempt, added together. */
  estimates: Estimate[];
  /** The models that were tried, in order. */
  attempts: Attempt[];
  /** The tool calls of the answer. */
  tool_calls?: ToolCall[];
}

/** Returns the answer as plain text. */
export function responseText(response: ChatResponse): string {
  let text = '';
  for (const part of response.content) {
    if (part.kind === 'text') text += part.text ?? '';
  }
  return text;
}

export type EventKind = 'text' | 'tool_call' | 'usage' | 'finish' | 'error';

/** One event of a streamed answer. */
export interface StreamEvent {
  kind: EventKind;
  text?: string;
  toolCall?: ToolCall;
  usage?: Usage;
  finishReason?: FinishReason;
}
