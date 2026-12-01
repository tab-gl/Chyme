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
