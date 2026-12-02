/**
 * Chyme's own vocabulary for provider failures.
 *
 * A provider's error is never forwarded verbatim: a provider body can carry
 * account details, request identifiers and internal hints. Chyme reports its
 * own code and a safe summary.
 */

import type { ProviderError, ProviderErrorCode } from './types';

export const ErrorInvalidRequest = 'invalid_request' as const;
export const ErrorAuthenticationFailed = 'authentication_failed' as const;
export const ErrorPermissionDenied = 'permission_denied' as const;
export const ErrorRateLimited = 'rate_limited' as const;
export const ErrorQuotaExceeded = 'quota_exceeded' as const;
export const ErrorModelNotFound = 'model_not_found' as const;
export const ErrorContextLengthExceeded = 'context_length_exceeded' as const;
export const ErrorProviderUnavailable = 'provider_unavailable' as const;
export const ErrorProviderError = 'provider_error' as const;

export type { ProviderErrorCode };

/** Build a normalized error. */
export function newError(
  code: ProviderErrorCode,
  status: number,
  retryable: boolean,
  provider: string,
  message: string,
): ProviderError {
  const err = new Error(`${code}: ${message}`) as ProviderError;
  err.name = 'ProviderError';
  err.code = code;
  err.httpStatus = status;
  err.retryable = retryable;
  err.provider = provider;
  return err;
}

/** True when the error is a normalized provider error. */
export function isProviderError(error: unknown): error is ProviderError {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    'httpStatus' in error &&
    typeof (error as { code: unknown }).code === 'string' &&
    typeof (error as { httpStatus: unknown }).httpStatus === 'number'
  );
}

/**
 * The mapping is by status, not by the provider's error body, because the
 * body is exactly the part that must not be trusted.
 */
export function statusError(provider: string, status: number): ProviderError {
  switch (status) {
    case 400:
      return newError(
        ErrorInvalidRequest,
        400,
        false,
        provider,
        'The provider rejected the request as invalid.',
      );
    case 401:
      return newError(
        ErrorAuthenticationFailed,
        401,
        false,
        provider,
        'The provider refused the credential.',
      );
    case 403:
      return newError(
        ErrorPermissionDenied,
        403,
        false,
        provider,
        'The credential is not allowed to use this resource.',
      );
    case 404:
      return newError(
        ErrorModelNotFound,
        404,
        false,
        provider,
        'The provider does not know this model.',
      );
    case 413:
      return newError(
        ErrorContextLengthExceeded,
        400,
        false,
        provider,
        'The request was too large for the provider.',
      );
    case 429:
      return newError(
        ErrorRateLimited,
        429,
        true,
        provider,
        'The provider is rate limiting this account.',
      );
    case 402:
    case 507:
      return newError(
        ErrorQuotaExceeded,
        402,
        false,
        provider,
        'The account has no quota left for this provider.',
      );
    case 503:
    case 502:
    case 504:
      return newError(
        ErrorProviderUnavailable,
        503,
        true,
        provider,
        'The provider is temporarily unavailable.',
      );
    default:
      return newError(ErrorProviderError, 502, false, provider, 'The provider returned an error.');
  }
}

/**
 * Refines a status mapping with the provider's own error code, when the
 * provider publishes a stable one.
 *
 * Only known codes are used. An unknown code never reaches the browser, and
 * the provider's message is never forwarded.
 */
export function classifyProviderCode(
  provider: string,
  status: number,
  code: string,
): ProviderError {
  const normalized = code.trim().toLowerCase();
  if (!normalized) return statusError(provider, status);

  switch (true) {
    case normalized === 'context_length_exceeded' || normalized === 'model_context_length_exceeded':
      return newError(
        ErrorContextLengthExceeded,
        400,
        false,
        provider,
        'The request was longer than the model accepts.',
      );
    case normalized === 'insufficient_quota':
      return newError(
        ErrorQuotaExceeded,
        402,
        false,
        provider,
        'The account has no quota left for this provider.',
      );
    case normalized === 'rate_limit_exceeded' || normalized === 'resource_exhausted':
      return newError(
        ErrorRateLimited,
        429,
        true,
        provider,
        'The provider is rate limiting this account.',
      );
    case normalized === 'invalid_api_key' ||
      normalized === 'unauthenticated' ||
      normalized === 'api_key_invalid':
      return newError(
        ErrorAuthenticationFailed,
        401,
        false,
        provider,
        'The provider refused the credential.',
      );
    case normalized === 'permission_denied' || normalized === 'forbidden':
      return newError(
        ErrorPermissionDenied,
        403,
        false,
        provider,
        'The credential is not allowed to use this resource.',
      );
    case normalized === 'not_found' || normalized === 'model_not_found':
      return newError(
        ErrorModelNotFound,
        404,
        false,
        provider,
        'The provider does not know this model.',
      );
    default:
      return statusError(provider, status);
  }
}
