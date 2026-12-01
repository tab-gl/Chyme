package providers

import (
	"context"
	"net/http"
)

// Provider is the contract every adapter implements.
//
// It is deliberately small: authenticate, translate, stream, normalize. An
// adapter never decides who may call it — the API's own middleware owns
// authorization — and it never chooses where the request goes.
type Provider interface {
	// ID is the stable identifier stored in the database, such as "openai".
	ID() string
	// DisplayName is the human name shown in the interface.
	DisplayName() string
	// AuthScheme describes how the credential is presented.
	AuthScheme() AuthScheme
	// BaseURL is the provider's API root. It is a constant of the adapter.
	BaseURL() string
	// ListModels lists the models this credential can reach.
	ListModels(ctx context.Context, client *http.Client, cred *Credential) ([]Model, error)
	// NewRequest translates a Chyme request into a provider HTTP request.
	NewRequest(ctx context.Context, cred *Credential, req Request) (*http.Request, error)
	// ParseResponse normalizes a non-streaming provider response.
	ParseResponse(resp *http.Response, body []byte) (*Response, error)
	// NewStream opens a streaming provider response.
	NewStream(resp *http.Response) (Stream, error)
	// NormalizeError maps a provider failure onto Chyme's error shape.
	NormalizeError(resp *http.Response, body []byte) *Error
}

// UsageReporter is implemented by adapters that can report the tokens a
// failed request consumed.
//
// Some providers include their token counts in an error body — a request
// that was too long still cost the prompt. Reading them lets Chyme report
// the true cost of a request that fell over.
type UsageReporter interface {
	// ErrorUsage reads the token counts out of a failed response.
	ErrorUsage(body []byte) Usage
}

// Stream is a normalized provider stream.
type Stream interface {
	// Next returns the next normalized event, or io.EOF when the stream ends.
	Next() (Event, error)
	// Close releases the underlying connection.
	Close() error
}
