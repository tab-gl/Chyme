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
