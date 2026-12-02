/**
 * The provider-independent vocabulary Chyme uses to talk about models.
 *
 * Every adapter speaks the same contract, so the Chat surface, the developer
 * API and the Insights tables never learn a provider's vocabulary. What
 * differs between providers — the request body, the streaming format, the
 * error format, the model list — stays inside the adapter.
 *
 * The rules every adapter obeys:
 *
 *   - the provider base URL is a constant; a client can never choose it, so
 *     there is no request-forwarding surface to abuse;
 *   - every outbound request carries a deadline and a bounded body;
 *   - the credential is only ever presented in the provider's own header and
 *     is never logged, echoed, or stored in the request that Chyme returns;
 *   - a provider failure is normalized into Chyme's own error vocabulary, so
 *     a provider response body — which can carry account details — never
 *     reaches the browser.
 */

export type Role = 'system' | 'user' | 'assistant' | 'tool';

export const PartText = 'text' as const;
export const PartImage = 'image' as const;
export const PartAudio = 'audio' as const;
export const PartToolCall = 'tool_call' as const;
export const PartToolResult = 'tool_result' as const;

export type PartKind =
  | typeof PartText
  | typeof PartImage
  | typeof PartAudio
  | typeof PartToolCall
  | typeof PartToolResult;

export interface Part {
  kind: PartKind;
  /** Text of a text part, or the name of a tool call. */
  text?: string;
  /** URL points at an image or an audio file. */
  url?: string;
  /** Inline base64 content, with mediaType describing it. */
  data?: string;
  mediaType?: string;
  /** Identifies a tool call and its result. */
  toolCallID?: string;
  /** The JSON arguments of a tool call, or the arguments of a tool_call delta. */
  toolArguments?: string;
}

export interface Message {
  role: Role;
  content: Part[];
}

export interface Request {
  /** The provider model to use. */
  model: string;
  messages: Message[];
  /** The system instruction, when the request carries one. */
  system?: string;
  tools?: Tool[];
  /** Asks for a streamed answer. */
  stream?: boolean;
  temperature?: number;
  topP?: number;
  maxTokens?: number;
  stop?: string[];
}

export interface Tool {
  name: string;
  description?: string;
  /** The JSON schema of the tool's arguments (raw JSON). */
  parameters?: string;
}

export type FinishReason = 'stop' | 'length' | 'tool_call' | 'content_filter' | 'error' | 'unknown';

export const FinishStop: FinishReason = 'stop';
export const FinishLength: FinishReason = 'length';
export const FinishToolCall: FinishReason = 'tool_call';
export const FinishContentFilter: FinishReason = 'content_filter';
export const FinishError: FinishReason = 'error';
export const FinishUnknown: FinishReason = 'unknown';

export interface Usage {
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  /** Prompt tokens served from a cache. */
  cached_tokens?: number;
}

export interface Response {
  /** The model that produced the answer. */
  model: string;
  content: Part[];
  finishReason: FinishReason;
  usage: Usage;
  /** The provider's own payload. Kept for debugging inside the API, never sent to the browser. */
  raw: string;
}

export const EventTextDelta = 'text_delta' as const;
export const EventToolCallDelta = 'tool_call_delta' as const;
export const EventUsage = 'usage' as const;
export const EventFinish = 'finish' as const;
export const EventError = 'error' as const;

export type EventKind =
  | typeof EventTextDelta
  | typeof EventToolCallDelta
  | typeof EventUsage
  | typeof EventFinish
  | typeof EventError;

export interface Event {
  kind: EventKind;
  /** Text of a text delta. */
  text?: string;
  /** Identifies the tool call a delta belongs to. */
  toolCallID?: string;
  /** The JSON arguments accumulated so far in a tool call delta. */
  toolArguments?: string;
  finishReason?: FinishReason;
  usage?: Usage;
}

export interface Model {
  id: string;
  display_name?: string;
  provider: string;
  context_window?: number;
  capabilities?: string[];
  owned_by?: string;
}

export interface Credential {
  provider: string;
  /** The secret itself. Held in memory only for the duration of a call. */
  value: string;
}

export type AuthScheme = 'bearer' | 'header';

export interface Limits {
  /** The total deadline of one provider call, in milliseconds. */
  requestTimeoutMs: number;
  /** The deadline of the connection phase, in milliseconds. */
  connectTimeoutMs: number;
  /** How much of a provider response is read, in bytes. */
  maxResponseBytes: number;
}

export const DefaultLimits: Limits = {
  requestTimeoutMs: 120_000,
  connectTimeoutMs: 10_000,
  maxResponseBytes: 8 << 20,
};

/** A normalized event stream. `next()` resolves to null at the end of the stream. */
export interface Stream {
  next(): Promise<Event | null>;
  close(): Promise<void>;
}

/** The contract every adapter implements. */
export interface Provider {
  /** Stable identifier stored in the database, such as "openai". */
  id(): string;
  displayName(): string;
  authScheme(): AuthScheme;
  /** The provider's API root. It is a constant of the adapter. */
  baseURL(): string;
  listModels(cred: Credential): Promise<Model[]>;
  newRequest(cred: Credential, req: Request): Promise<RequestInit & { url: string }>;
  parseResponse(response: globalThis.Response, body: string): Response;
  newStream(response: globalThis.Response): Stream;
  normalizeError(response: globalThis.Response | null, body: string): ProviderError;
}

/** Implemented by adapters that can report the tokens a failed request consumed. */
export interface UsageReporter {
  errorUsage(body: string): Usage;
}

export type ProviderErrorCode =
  | 'invalid_request'
  | 'authentication_failed'
  | 'permission_denied'
  | 'rate_limited'
  | 'quota_exceeded'
  | 'model_not_found'
  | 'context_length_exceeded'
  | 'provider_unavailable'
  | 'provider_error';

export interface ProviderError extends Error {
  code: ProviderErrorCode;
  httpStatus: number;
  retryable: boolean;
  provider?: string;
}
