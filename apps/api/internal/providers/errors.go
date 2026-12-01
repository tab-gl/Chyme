package providers

import (
	"errors"
	"fmt"
	"net/http"
	"strings"
)

// ErrorCode is Chyme's own vocabulary for a provider failure.
//
// A provider's error is never forwarded verbatim: a provider body can carry
// account details, request identifiers and internal hints. Chyme reports its
// own code and a safe summary.
type ErrorCode string

// The error codes Chyme reports.
const (
	// ErrorInvalidRequest means the request was rejected as malformed.
	ErrorInvalidRequest ErrorCode = "invalid_request"
	// ErrorAuthenticationFailed means the credential was refused.
	ErrorAuthenticationFailed ErrorCode = "authentication_failed"
	// ErrorPermissionDenied means the credential is valid but not allowed
	// to do this.
	ErrorPermissionDenied ErrorCode = "permission_denied"
	// ErrorRateLimited means the provider is throttling the caller.
	ErrorRateLimited ErrorCode = "rate_limited"
	// ErrorQuotaExceeded means the account is out of quota.
	ErrorQuotaExceeded ErrorCode = "quota_exceeded"
	// ErrorModelNotFound means the model does not exist or is unavailable.
	ErrorModelNotFound ErrorCode = "model_not_found"
	// ErrorContextLengthExceeded means the prompt was too long.
	ErrorContextLengthExceeded ErrorCode = "context_length_exceeded"
	// ErrorProviderUnavailable means the provider could not be reached.
	ErrorProviderUnavailable ErrorCode = "provider_unavailable"
	// ErrorProviderError is any other provider failure.
	ErrorProviderError ErrorCode = "provider_error"
)

// Error is a normalized provider failure.
type Error struct {
	// Code is Chyme's error code.
	Code ErrorCode `json:"code"`
	// Message is a safe, human readable summary.
	Message string `json:"message"`
	// HTTPStatus is the status Chyme answers with.
	HTTPStatus int `json:"-"`
	// Retryable reports whether the same call may succeed later.
	Retryable bool `json:"retryable"`
	// Provider is the adapter that produced the failure.
	Provider string `json:"provider,omitempty"`
}

// Error implements the error interface.
func (e *Error) Error() string {
	if e == nil {
		return ""
	}
	return fmt.Sprintf("%s: %s", e.Code, e.Message)
}

// Is lets errors.Is compare two normalized errors by code.
func (e *Error) Is(target error) bool {
	var other *Error
	if !errors.As(target, &other) {
		return false
	}
	return other.Code == e.Code
}

// NewError builds a normalized error.
func NewError(code ErrorCode, status int, retryable bool, provider, message string) *Error {
	return &Error{
		Code:       code,
		Message:    message,
		HTTPStatus: status,
		Retryable:  retryable,
		Provider:   provider,
	}
}

// statusError maps a provider HTTP status onto Chyme's error code.
//
// The mapping is by status, not by the provider's error body, because the
// body is exactly the part that must not be trusted.
func statusError(provider string, status int) *Error {
	switch status {
	case http.StatusBadRequest:
		return NewError(ErrorInvalidRequest, http.StatusBadRequest, false, provider,
			"The provider rejected the request as invalid.")
	case http.StatusUnauthorized:
		return NewError(ErrorAuthenticationFailed, http.StatusUnauthorized, false, provider,
			"The provider refused the credential.")
	case http.StatusForbidden:
		return NewError(ErrorPermissionDenied, http.StatusForbidden, false, provider,
			"The credential is not allowed to use this resource.")
	case http.StatusNotFound:
		return NewError(ErrorModelNotFound, http.StatusNotFound, false, provider,
			"The provider does not know this model.")
	case http.StatusRequestEntityTooLarge:
		return NewError(ErrorContextLengthExceeded, http.StatusBadRequest, false, provider,
			"The request was too large for the provider.")
	case http.StatusTooManyRequests:
		return NewError(ErrorRateLimited, http.StatusTooManyRequests, true, provider,
			"The provider is rate limiting this account.")
	case http.StatusPaymentRequired, http.StatusInsufficientStorage:
		return NewError(ErrorQuotaExceeded, http.StatusPaymentRequired, false, provider,
			"The account has no quota left for this provider.")
	case http.StatusServiceUnavailable, http.StatusBadGateway, http.StatusGatewayTimeout:
		return NewError(ErrorProviderUnavailable, http.StatusServiceUnavailable, true, provider,
			"The provider is temporarily unavailable.")
	default:
		return NewError(ErrorProviderError, http.StatusBadGateway, false, provider,
			"The provider returned an error.")
	}
}

// classifyProviderCode refines a status mapping with the provider's own error
// code, when the provider publishes a stable one.
//
// Only known codes are used. An unknown code never reaches the browser, and
// the provider's message is never forwarded.
func classifyProviderCode(provider string, status int, code string) *Error {
	normalized := strings.ToLower(strings.TrimSpace(code))
	if normalized == "" {
		return statusError(provider, status)
	}

	switch {
	case normalized == "context_length_exceeded" || normalized == "model_context_length_exceeded":
		return NewError(ErrorContextLengthExceeded, http.StatusBadRequest, false, provider,
			"The request was longer than the model accepts.")
	case normalized == "insufficient_quota":
		return NewError(ErrorQuotaExceeded, http.StatusPaymentRequired, false, provider,
			"The account has no quota left for this provider.")
	case normalized == "rate_limit_exceeded" || normalized == "resource_exhausted":
		return NewError(ErrorRateLimited, http.StatusTooManyRequests, true, provider,
			"The provider is rate limiting this account.")
	case normalized == "invalid_api_key" || normalized == "unauthenticated" || normalized == "api_key_invalid":
		return NewError(ErrorAuthenticationFailed, http.StatusUnauthorized, false, provider,
			"The provider refused the credential.")
	case normalized == "permission_denied" || normalized == "forbidden":
		return NewError(ErrorPermissionDenied, http.StatusForbidden, false, provider,
			"The credential is not allowed to use this resource.")
	case normalized == "not_found" || normalized == "model_not_found":
		return NewError(ErrorModelNotFound, http.StatusNotFound, false, provider,
			"The provider does not know this model.")
	default:
		return statusError(provider, status)
	}
}
