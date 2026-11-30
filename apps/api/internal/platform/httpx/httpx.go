// Package httpx holds the small HTTP helpers shared by the API handlers:
// the JSON response writer and the single error envelope every endpoint uses.
package httpx

import (
	"context"
	"encoding/json"
	"log/slog"
	"net/http"
)

// ErrorBody is the machine readable description of a failure.
type ErrorBody struct {
	// Code is a stable, snake_case identifier such as "not_found".
	Code string `json:"code"`
	// Message is a human readable, non-sensitive summary.
	Message string `json:"message"`
	// RequestID correlates the failure with the server logs.
	RequestID string `json:"request_id,omitempty"`
}

// ErrorEnvelope is the response body of every failed request.
type ErrorEnvelope struct {
	Error ErrorBody `json:"error"`
}

// WriteJSON writes payload as a JSON response with the given status code.
func WriteJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	if payload == nil {
		return
	}
	encoder := json.NewEncoder(w)
	encoder.SetEscapeHTML(true)
	if err := encoder.Encode(payload); err != nil {
		// The status line is already sent, so the failure can only be logged.
		slog.Error("chyme: write json response", "error", err)
	}
}

// WriteError writes the standard error envelope with the given status code.
//
// The message must never contain secrets, tokens, provider payloads, or
// anything else that would leak provider internals to a client.
func WriteError(w http.ResponseWriter, r *http.Request, status int, code, message string) {
	WriteJSON(w, status, ErrorEnvelope{Error: ErrorBody{
		Code:      code,
		Message:   message,
		RequestID: RequestIDFromContext(r.Context()),
	}})
}

type requestIDKey struct{}

// WithRequestID stores a request identifier in the context.
func WithRequestID(ctx context.Context, id string) context.Context {
	return context.WithValue(ctx, requestIDKey{}, id)
}

// RequestIDFromContext returns the request identifier, or an empty string
// when the request did not pass through the request-id middleware.
func RequestIDFromContext(ctx context.Context) string {
	id, _ := ctx.Value(requestIDKey{}).(string)
	return id
}
