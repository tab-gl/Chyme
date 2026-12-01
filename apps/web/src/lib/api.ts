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
} from '@chyme/shared';

/** The base path of the versioned API. */
export const API_BASE = '/v1';

interface RequestOptions {
  /** Aborts the request when the signal fires. */
  signal?: AbortSignal;
  /** Sends an Ace ID access token with the request. */
  accessToken?: string;
}

/**
 * request performs a JSON request against the Chyme API.
 *
 * A failed request is reported as an {@link ApiError} that carries the
 * machine readable code and the request identifier used in the server logs.
 */
async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (options.accessToken) {
    headers.Authorization = `Bearer ${options.accessToken}`;
  }

  let response: Response;
  try {
    response = await fetch(`${API_BASE}${path}`, {
      method: 'GET',
      headers,
      ...(options.signal ? { signal: options.signal } : {}),
    });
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

  return (await response.json()) as T;
}

/**
 * getHealth reads the health of the Chyme API.
 */
export function getHealth(options: RequestOptions = {}): Promise<HealthResponse> {
  return request<HealthResponse>('/health', options);
}

/**
 * getVersion reads the build identity of the Chyme API.
 */
export function getVersion(options: RequestOptions = {}): Promise<VersionResponse> {
  return request<VersionResponse>('/version', options);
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
 * getModels reads the model registry and the published price list.
 */
export function getModels(options: RequestOptions = {}): Promise<ModelsResponse> {
  return request<ModelsResponse>('/models', options);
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
  return request<AccountResponse>('/me', { ...options, accessToken });
}
