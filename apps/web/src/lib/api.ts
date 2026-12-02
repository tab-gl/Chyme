/**
 * The API client.
 *
 * Every call goes through `request`, so the error envelope, the request
 * identifier, and the credentials policy live in one place.
 */

import {
  ApiError,
  type ApiErrorEnvelope,
  type HealthResponse,
  type ModelsResponse,
  type VersionResponse,
  type Credential,
  type CredentialListResponse,
  type CredentialResponse,
  type CredentialCreateRequest,
  type Tool,
  type ToolListResponse,
  type ToolResponse,
  type Skill,
  type SkillListResponse,
  type SkillResponse,
  type InsightsResponse,
  type ChatCompletionRequest,
  type ChatCompletion,
  type ChatCompletionChunk,
  type ApiKey,
  type ApiKeyListResponse,
  type ApiKeyCreateResponse,
} from '@chyme/shared';

/** The base path of the versioned API. */
export const API_BASE = '/v1';

interface RequestOptions {
  /** Aborts the request when the signal fires. */
  signal?: AbortSignal | undefined;
  /** Sends an Ace ID access token with the request. */
  accessToken?: string;
}

type Method = 'GET' | 'POST' | 'DELETE';

/**
 * request performs a JSON request against the Chyme API.
 *
 * A failed request is reported as an {@link ApiError} that carries the
 * machine readable code and the request identifier used in the server logs.
 */
async function request<T>(
  path: string,
  method: Method,
  body: unknown,
  options: RequestOptions = {},
): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  if (options.accessToken) {
    headers.Authorization = `Bearer ${options.accessToken}`;
  }

  let response: Response;
  try {
    const init: RequestInit = { method, headers };
    if (body !== undefined) {
      init.body = JSON.stringify(body);
    }
    if (options.signal) {
      init.signal = options.signal;
    }
    response = await fetch(`${API_BASE}${path}`, init);
  } catch {
    throw new ApiError(0, {
      code: 'network_error',
      message: 'The Chyme API could not be reached.',
    });
  }

  if (!response.ok) {
    let envelope: ApiErrorEnvelope | undefined;
    try {
      envelope = (await response.json()) as ApiErrorEnvelope;
    } catch {
      envelope = undefined;
    }
    throw new ApiError(
      response.status,
      envelope?.error ?? {
        code: 'unexpected_response',
        message: 'The request failed with an unexpected response.',
      },
    );
  }

  if (response.status === 204) {
    return undefined as T;
  }
  return (await response.json()) as T;
}

/**
 * getHealth reads the health of the Chyme API.
 */
export function getHealth(options: RequestOptions = {}): Promise<HealthResponse> {
  return request<HealthResponse>('/health', 'GET', undefined, options);
}

/**
 * getVersion reads the build identity of the Chyme API.
 */
export function getVersion(options: RequestOptions = {}): Promise<VersionResponse> {
  return request<VersionResponse>('/version', 'GET', undefined, options);
}

/**
 * getModels reads the model registry and the published price list.
 */
export function getModels(options: RequestOptions = {}): Promise<ModelsResponse> {
  return request<ModelsResponse>('/models', 'GET', undefined, options);
}

/**
 * AccountUser is the Chyme account behind the presented Ace ID token.
 */
export interface AccountUser {
  id: string;
  email?: string;
  display_name?: string;
  avatar_url?: string;
}

/**
 * AccountResponse is the payload of GET /v1/me.
 */
export interface AccountResponse {
  user: AccountUser;
  scopes: string[];
  expires_at?: string;
}

/**
 * getAccount reads the Chyme account of the signed-in developer.
 *
 * The access token is the only credential sent: the API resolves the account
 * from the verified Ace ID identity and never from anything the browser
 * claims about the user.
 */
export function getAccount(
  accessToken: string,
  options: RequestOptions = {},
): Promise<AccountResponse> {
  return request<AccountResponse>('/me', 'GET', undefined, { ...options, accessToken });
}

/* Vault ------------------------------------------------------------------ */

/**
 * listCredentials reads the developer's stored credentials (no plaintext).
 */
export async function listCredentials(
  accessToken: string,
  options: RequestOptions = {},
): Promise<Credential[]> {
  const payload = await request<CredentialListResponse>('/vault/credentials', 'GET', undefined, {
    ...options,
    accessToken,
  });
  return payload.credentials;
}

/**
 * createCredential seals a provider secret and stores it.
 */
export async function createCredential(
  accessToken: string,
  input: CredentialCreateRequest,
  options: RequestOptions = {},
): Promise<Credential> {
  const payload = await request<CredentialResponse>('/vault/credentials', 'POST', input, {
    ...options,
    accessToken,
  });
  return payload.credential;
}

/**
 * deleteCredential removes one of the developer's credentials.
 */
export async function deleteCredential(
  accessToken: string,
  id: string,
  options: RequestOptions = {},
): Promise<void> {
  await request<{ deleted: boolean }>(
    '/vault/credentials/' + encodeURIComponent(id),
    'DELETE',
    undefined,
    {
      ...options,
      accessToken,
    },
  );
}

/* Tools and skills -------------------------------------------------------- */

export interface ToolInput {
  name: string;
  description?: string;
  parameters?: string;
  execution: 'http' | 'client';
  endpoint?: string;
  method?: string;
}

export async function listTools(
  accessToken: string,
  options: RequestOptions = {},
): Promise<Tool[]> {
  const payload = await request<ToolListResponse>('/tools', 'GET', undefined, {
    ...options,
    accessToken,
  });
  return payload.tools;
}

export async function createTool(
  accessToken: string,
  input: ToolInput,
  options: RequestOptions = {},
): Promise<Tool> {
  const body: Record<string, unknown> = {
    name: input.name,
    description: input.description ?? '',
    ...(input.parameters ? { parameters: JSON.parse(input.parameters) } : {}),
    execution: input.execution,
    method: input.method ?? 'POST',
  };
  if (input.endpoint) {
    body.endpoint = input.endpoint;
  }
  const payload = await request<ToolResponse>('/tools', 'POST', body, { ...options, accessToken });
  return payload.tool;
}

export async function deleteTool(
  accessToken: string,
  id: string,
  options: RequestOptions = {},
): Promise<void> {
  await request<{ deleted: boolean }>('/tools/' + encodeURIComponent(id), 'DELETE', undefined, {
    ...options,
    accessToken,
  });
}

/* Developer API keys -------------------------------------------------------- */

export async function listApiKeys(
  accessToken: string,
  options: RequestOptions = {},
): Promise<ApiKey[]> {
  const payload = await request<ApiKeyListResponse>('/apikeys', 'GET', undefined, {
    ...options,
    accessToken,
  });
  return payload.api_keys;
}

export interface ApiKeyInput {
  name: string;
  scopes?: string[];
  /** RFC 3339; must be in the future. */
  expires_at?: string;
}

/**
 * Issue a developer key. The plaintext is in the response exactly once —
 * store it now; it is not retrievable later.
 */
export async function createApiKey(
  accessToken: string,
  input: ApiKeyInput,
  options: RequestOptions = {},
): Promise<ApiKeyCreateResponse> {
  const body: Record<string, unknown> = { name: input.name };
  if (input.scopes && input.scopes.length > 0) {
    body.scopes = input.scopes;
  }
  if (input.expires_at) {
    body.expires_at = input.expires_at;
  }
  return request<ApiKeyCreateResponse>('/apikeys', 'POST', body, {
    ...options,
    accessToken,
  });
}

export async function revokeApiKey(
  accessToken: string,
  id: string,
  options: RequestOptions = {},
): Promise<void> {
  await request<{ revoked: boolean }>('/apikeys/' + encodeURIComponent(id), 'DELETE', undefined, {
    ...options,
    accessToken,
  });
}

export interface SkillInput {
  name: string;
  description?: string;
  instructions: string;
}

export async function listSkills(
  accessToken: string,
  options: RequestOptions = {},
): Promise<Skill[]> {
  const payload = await request<SkillListResponse>('/skills', 'GET', undefined, {
    ...options,
    accessToken,
  });
  return payload.skills;
}

export async function createSkill(
  accessToken: string,
  input: SkillInput,
  options: RequestOptions = {},
): Promise<Skill> {
  const body = {
    name: input.name,
    description: input.description ?? '',
    instructions: input.instructions,
  };
  const payload = await request<SkillResponse>('/skills', 'POST', body, {
    ...options,
    accessToken,
  });
  return payload.skill;
}

export async function deleteSkill(
  accessToken: string,
  id: string,
  options: RequestOptions = {},
): Promise<void> {
  await request<{ deleted: boolean }>('/skills/' + encodeURIComponent(id), 'DELETE', undefined, {
    ...options,
    accessToken,
  });
}

/* Insights ----------------------------------------------------------------- */

/**
 * getInsights reads the usage of the developer over the trailing `days`.
 */
export function getInsights(
  accessToken: string,
  days: number,
  options: RequestOptions = {},
): Promise<InsightsResponse> {
  const query = Number.isFinite(days) && days > 0 ? `?days=${Math.floor(days)}` : '';
  return request<InsightsResponse>(`/insights${query}`, 'GET', undefined, {
    ...options,
    accessToken,
  });
}

/* Chat --------------------------------------------------------------------- */

/**
 * chatCompletion runs one non-streaming completion.
 */
export function chatCompletion(
  accessToken: string,
  body: ChatCompletionRequest,
  options: RequestOptions = {},
): Promise<ChatCompletion> {
  return request<ChatCompletion>(
    '/chat/completions',
    'POST',
    { ...body, stream: false },
    {
      ...options,
      accessToken,
    },
  );
}

/**
 * streamChatCompletion opens the OpenAI-shaped SSE stream.
 *
 * The caller drives the loop through the returned async generator: each
 * yielded value is one parsed `data:` payload, or the string `[DONE]` at the
 * end of the stream. Failures before the stream opens are thrown as
 * {@link ApiError}; failures mid-stream arrive as `{error: ...}` payloads.
 */
export async function* streamChatCompletion(
  accessToken: string,
  body: Omit<ChatCompletionRequest, 'stream'>,
  options: RequestOptions = {},
): AsyncGenerator<ChatCompletionChunk | '[DONE]' | { error: { code: string; message: string } }> {
  const headers: Record<string, string> = {
    Accept: 'text/event-stream',
    'Content-Type': 'application/json',
    Authorization: `Bearer ${accessToken}`,
  };

  let response: Response;
  try {
    response = await fetch(`${API_BASE}/chat/completions`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ ...body, stream: true }),
      ...(options.signal ? { signal: options.signal } : {}),
    });
  } catch (error) {
    if (options.signal?.aborted) {
      return;
    }
    void error;
    throw new ApiError(0, {
      code: 'network_error',
      message: 'The Chyme API could not be reached.',
    });
  }

  if (!response.ok || !response.body) {
    let envelope: ApiErrorEnvelope | undefined;
    try {
      envelope = (await response.json()) as ApiErrorEnvelope;
    } catch {
      envelope = undefined;
    }
    throw new ApiError(
      response.status,
      envelope?.error ?? {
        code: 'unexpected_response',
        message: 'The request failed with an unexpected response.',
      },
    );
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  const dispatch = function* (
    rawEvent: string,
  ): Generator<ChatCompletionChunk | '[DONE]' | { error: { code: string; message: string } }> {
    const dataLines = rawEvent
      .split('\n')
      .map((line) => line.trimEnd())
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trim());
    if (dataLines.length === 0) {
      return;
    }
    const data = dataLines.join('\n');
    if (data === '[DONE]') {
      yield '[DONE]' as const;
      return;
    }
    try {
      yield JSON.parse(data) as ChatCompletionChunk | { error: { code: string; message: string } };
    } catch {
      // A malformed event is skipped rather than ending the answer.
    }
  };

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      buffer += decoder.decode(value, { stream: true });
      buffer = buffer.replace(/\r\n/g, '\n');

      let boundary = buffer.indexOf('\n\n');
      while (boundary !== -1) {
        const rawEvent = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        yield* dispatch(rawEvent);
        boundary = buffer.indexOf('\n\n');
      }
    }
    if (buffer.trim().length > 0) {
      yield* dispatch(buffer);
    }
  } finally {
    try {
      await reader.cancel();
    } catch {
      // Best effort: the stream may already be closed.
    }
  }
}
