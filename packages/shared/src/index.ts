/**
 * Shared API contract types for Chyme.
 *
 * These types mirror the JSON the Go API returns. They are the only place the
 * two runtimes agree on shapes, so a change on either side has to be made
 * here first.
 */

/** Health payload returned by `GET /v1/health`. */
export interface HealthResponse {
  status: 'ok' | 'degraded';
  service: string;
  version: string;
  commit: string;
  time: string;
  environment: string;
  auth_mode: string;
}

/** Version payload returned by `GET /v1/version`. */
export interface VersionResponse {
  service: string;
  version: string;
  commit: string;
  build_date: string;
}

/** A provider Chyme can talk to, returned by `GET /v1/models`. */
export interface ProviderInfo {
  id: string;
  display_name: string;
  auth_scheme: 'bearer' | 'header';
}

/** One published price, returned by `GET /v1/models`. */
export interface ModelPrice {
  provider: string;
  model: string;
  modality: 'text' | 'image' | 'audio';
  input_per_million_usd: number;
  output_per_million_usd: number;
  cached_input_per_million_usd?: number;
  currency: string;
  source_url: string;
  verified_at: string;
  from: string;
  until?: string;
  note?: string;
}

/**
 * Payload returned by `GET /v1/models`.
 *
 * The prices are the providers' published rates. Anything Chyme derives from
 * them is an estimate, never a bill.
 */
export interface ModelsResponse {
  providers: ProviderInfo[];
  models: ModelPrice[];
  pricing_catalog_version: string;
  pricing_verified_at: string;
  notice: string;
}

/** Machine readable description of a failure. */
export interface ApiErrorBody {
  code: string;
  message: string;
  request_id?: string;
}

/** The response body of every failed API request. */
export interface ApiErrorEnvelope {
  error: ApiErrorBody;
}

/** Error thrown by the API client when a request fails. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly requestId: string | undefined;

  constructor(status: number, body: ApiErrorBody) {
    super(body.message);
    this.name = 'ApiError';
    this.status = status;
    this.code = body.code;
    this.requestId = body.request_id;
  }
}

/* -------------------------------------------------------------------------- */
/* The signed-in surface: vault, tools, skills, insights, and chat.           */
/* These mirror the JSON the API returns once the caller is authenticated.    */
/* -------------------------------------------------------------------------- */

/** A stored provider credential, without its secret. `GET /v1/vault/credentials`. */
export interface Credential {
  id: string;
  provider: string;
  label: string;
  fingerprint: string;
  status: string;
  last_verified_at?: string;
  last_error?: string;
  created_at: string;
  updated_at: string;
}

export interface CredentialListResponse {
  credentials: Credential[];
}

export interface CredentialResponse {
  credential: Credential;
}

/** Body of `POST /v1/vault/credentials`. */
export interface CredentialCreateRequest {
  provider: string;
  label: string;
  secret: string;
}

/** A tool a model may call. `GET /v1/tools`. */
export interface Tool {
  id: string;
  name: string;
  description: string;
  parameters: unknown;
  execution: string;
  endpoint?: string;
  method: string;
  created_at: string;
  updated_at: string;
}

export interface ToolListResponse {
  tools: Tool[];
}

export interface ToolResponse {
  tool: Tool;
}

/** A skill that frames a conversation. `GET /v1/skills`. */
export interface Skill {
  id: string;
  name: string;
  description: string;
  instructions: string;
  created_at: string;
  updated_at: string;
}

export interface SkillListResponse {
  skills: Skill[];
}

export interface SkillResponse {
  skill: Skill;
}

/** Per-provider usage inside the insights summary. */
export interface ProviderUsageSummary {
  requests: number;
  failed: number;
  prompt_tokens: number;
  completion_tokens: number;
  estimated_cost: number;
}

/** Per-model usage inside the insights summary. */
export interface ModelUsageSummary {
  provider: string;
  requests: number;
  prompt_tokens: number;
  completion_tokens: number;
  estimated_cost: number;
}

/** The usage summary. `GET /v1/insights`. */
export interface UsageSummary {
  requests: number;
  failed: number;
  prompt_tokens: number;
  completion_tokens: number;
  estimated_cost: number;
  average_latency_ms: number;
  /** Latency percentiles over every attempt, nearest-rank, milliseconds. */
  p50_latency_ms: number;
  p90_latency_ms: number;
  p99_latency_ms: number;
  /** How the failures broke down, by normalized error code. Empty when everything worked. */
  error_breakdown: Record<string, number>;
  by_provider: Record<string, ProviderUsageSummary>;
  by_model: Record<string, ModelUsageSummary>;
}

export interface InsightsResponse {
  usage: UsageSummary;
  days: number;
  is_estimate: boolean;
  notice: string;
  pricing_verified_at: string;
}

/* Developer API keys --------------------------------------------------------- */

/** A developer API key as returned to its owner — never the plaintext. */
export interface ApiKey {
  id: string;
  name: string;
  /** The visible head of the key, e.g. `chyme_live_ab12cd34ef56` (24 characters). */
  prefix: string;
  scopes: string[];
  is_revoked: boolean;
  last_used_at?: string;
  expires_at?: string;
  created_at: string;
}

export interface ApiKeyListResponse {
  api_keys: ApiKey[];
}

/** Body of `POST /v1/apikeys`. */
export interface ApiKeyCreateRequest {
  name: string;
  scopes?: string[];
  /** RFC 3339; must be in the future. Omit for a key that never expires. */
  expires_at?: string;
}

export interface ApiKeyCreateResponse {
  api_key: ApiKey;
  /** The plaintext, returned exactly once at creation. */
  key: string;
}

/* Chat ---------------------------------------------------------------------- */

export type ChatRole = 'system' | 'user' | 'assistant' | 'tool';

/** One message of a conversation, OpenAI-shaped. */
export interface ChatMessage {
  role: ChatRole;
  content: string;
  /** Present when the assistant asks for a tool (OpenAI shape). */
  tool_calls?: ChatToolCall[];
  /** Present on tool result messages. */
  tool_call_id?: string;
  name?: string;
}

export interface ChatToolCall {
  id: string;
  type: 'function';
  function: {
    name: string;
    arguments: string;
  };
}

/** Body of `POST /v1/chat/completions`. */
export interface ChatCompletionRequest {
  model: string;
  messages: ChatMessage[];
  temperature?: number;
  max_completion_tokens?: number;
  stream?: boolean;
  /** Fallback models to try when the requested one fails: `provider/model`. */
  fallback_models?: string[];
  /** Chyme's own way of naming the system instruction. */
  system?: string;
  top_p?: number;
  max_tokens?: number;
  skills?: string[];
}

export interface ChatUsage {
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens?: number;
}

/** One provider attempt inside the `chyme` details object. */
export interface ChymeAttempt {
  provider: string;
  model: string;
  status: string;
  code?: string;
  message?: string;
  duration_ms: number;
}

/** One cost estimate inside the `chyme` details object. */
export interface ChymeEstimate {
  provider: string;
  model: string;
  input_cost: number;
  output_cost: number;
  total_cost: number;
  currency: string;
  source_url: string;
  verified_at: string;
  is_estimate: boolean;
}

/** The reporting Chyme adds on top of the OpenAI shape. */
export interface ChymeDetails {
  provider: string;
  attempts: ChymeAttempt[];
  estimates: ChymeEstimate[];
}

/** The non-streaming answer, OpenAI-shaped with the `chyme` object on top. */
export interface ChatCompletion {
  id: string;
  object: string;
  created: number;
  model: string;
  choices: Array<{
    index: number;
    message: ChatMessage;
    finish_reason: string | null;
  }>;
  usage: ChatUsage;
  chyme?: ChymeDetails;
}

/** A parsed `data:` event from the OpenAI-shaped stream. */
export interface ChatCompletionChunk {
  id?: string;
  object?: string;
  created?: number;
  model?: string;
  choices: Array<{
    index: number;
    delta: {
      role?: string;
      content?: string;
      tool_calls?: Array<ChatToolCall & { index?: number }>;
    };
    finish_reason: string | null;
  }>;
}
