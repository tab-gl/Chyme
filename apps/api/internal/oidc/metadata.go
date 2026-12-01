package oidc

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
)

// Defaults used when the configuration leaves a value unset.
const (
	// DefaultClockSkew is the tolerated clock difference for time claims.
	// It matches the Ace ID SDK so both sides accept the same window.
	DefaultClockSkew = 60 * time.Second
	// DefaultCacheTTL is how long the discovery document and key set are reused.
	DefaultCacheTTL = 5 * time.Minute
	// maxDiscoveryBytes bounds the size of a discovery response.
	maxDiscoveryBytes = 64 << 10
	// maxKeySetBytes bounds the size of a JWKS response.
	maxKeySetBytes = 256 << 10
	// forcedRefreshCooldown throttles the forced key-set refresh that an
	// unknown key id triggers, so a stream of bogus tokens cannot turn into
	// a stream of requests to the provider.
	forcedRefreshCooldown = 5 * time.Second
)

// Metadata is the part of the OIDC discovery document Chyme relies on.
type Metadata struct {
	Issuer                string   `json:"issuer"`
	AuthorizationEndpoint string   `json:"authorization_endpoint"`
	TokenEndpoint         string   `json:"token_endpoint"`
	UserInfoEndpoint      string   `json:"userinfo_endpoint"`
	JWKSURI               string   `json:"jwks_uri"`
	SigningAlgorithms     []string `json:"id_token_signing_alg_values_supported"`
}

// NormalizeIssuer validates an issuer URL and returns its canonical form.
//
// The issuer is compared literally against the `iss` claim, so a trailing
// slash or a differently cased host must never be silently accepted.
func NormalizeIssuer(issuer string) (string, error) {
	trimmed := strings.TrimSpace(issuer)
	if trimmed == "" {
		return "", fmt.Errorf("chyme: an OIDC issuer is required")
	}
	parsed, err := url.Parse(trimmed)
	if err != nil {
		return "", fmt.Errorf("chyme: OIDC issuer is not a valid URL: %w", err)
	}
	if parsed.Scheme != "https" && !(parsed.Scheme == "http" && isLoopbackHost(parsed.Hostname())) {
		return "", fmt.Errorf("chyme: OIDC issuer must use https, got %q", parsed.Scheme)
	}
	if parsed.Host == "" {
		return "", fmt.Errorf("chyme: OIDC issuer must include a host")
	}
	if parsed.User != nil {
		return "", fmt.Errorf("chyme: OIDC issuer must not contain user information")
	}
	if parsed.RawQuery != "" || parsed.Fragment != "" {
		return "", fmt.Errorf("chyme: OIDC issuer must not contain a query string or fragment")
	}
	parsed.Path = strings.TrimRight(parsed.Path, "/")
	return strings.TrimRight(parsed.String(), "/"), nil
}

// isLoopbackHost reports whether a host is a local development address.
func isLoopbackHost(host string) bool {
	switch strings.ToLower(host) {
	case "localhost", "127.0.0.1", "::1", "[::1]":
		return true
	default:
		return false
	}
}

// discovery fetches the discovery document, using the cached copy when it is
// still fresh.
func (v *Verifier) discovery(ctx context.Context) (*Metadata, error) {
	v.mu.Lock()
	defer v.mu.Unlock()

	if v.metadata != nil && time.Since(v.metadataAt) < v.cacheTTL {
		return v.metadata, nil
	}

	document, err := v.fetchMetadata(ctx)
	if err != nil {
		// A stale document is better than no identity provider at all, but a
		// failed refresh must not be cached as if it were valid.
		if v.metadata != nil {
			return v.metadata, nil
		}
		return nil, err
	}

	v.metadata = document
	v.metadataAt = time.Now()
	return document, nil
}

// fetchMetadata retrieves and validates the discovery document.
func (v *Verifier) fetchMetadata(ctx context.Context) (*Metadata, error) {
	endpoint := v.issuer + "/.well-known/openid-configuration"
	body, err := v.getJSON(ctx, endpoint, maxDiscoveryBytes)
	if err != nil {
		return nil, fmt.Errorf("%w: discovery document could not be read: %v", ErrProviderUnavailable, err)
	}

	var document Metadata
	if err := json.Unmarshal(body, &document); err != nil {
		return nil, fmt.Errorf("%w: discovery document is not valid JSON", ErrProviderUnavailable)
	}

	if document.Issuer != v.issuer {
		return nil, fmt.Errorf("%w: discovery document names issuer %q", ErrProviderUnavailable, document.Issuer)
	}
	if err := validateEndpoint(document.AuthorizationEndpoint, "authorization_endpoint"); err != nil {
		return nil, fmt.Errorf("%w: %v", ErrProviderUnavailable, err)
	}
	if err := validateEndpoint(document.TokenEndpoint, "token_endpoint"); err != nil {
		return nil, fmt.Errorf("%w: %v", ErrProviderUnavailable, err)
	}
	if document.JWKSURI == "" {
		return nil, fmt.Errorf("%w: discovery document is missing \"jwks_uri\"", ErrProviderUnavailable)
	}
	if err := validateEndpoint(document.JWKSURI, "jwks_uri"); err != nil {
		return nil, fmt.Errorf("%w: %v", ErrProviderUnavailable, err)
	}
	if document.UserInfoEndpoint != "" {
		if err := validateEndpoint(document.UserInfoEndpoint, "userinfo_endpoint"); err != nil {
			return nil, fmt.Errorf("%w: %v", ErrProviderUnavailable, err)
		}
	}

	return &document, nil
}

// validateEndpoint rejects an endpoint that is not a usable absolute URL.
func validateEndpoint(endpoint, name string) error {
	if strings.TrimSpace(endpoint) == "" {
		return fmt.Errorf("discovery document is missing %q", name)
	}
	parsed, err := url.Parse(endpoint)
	if err != nil {
		return fmt.Errorf("discovery %q is not a valid URL", name)
	}
	if parsed.Scheme != "https" && !(parsed.Scheme == "http" && isLoopbackHost(parsed.Hostname())) {
		return fmt.Errorf("discovery %q must use https", name)
	}
	if parsed.Host == "" {
		return fmt.Errorf("discovery %q must include a host", name)
	}
	if parsed.User != nil {
		return fmt.Errorf("discovery %q must not contain user information", name)
	}
	if parsed.Fragment != "" {
		return fmt.Errorf("discovery %q must not contain a fragment", name)
	}
	return nil
}

// httpDoer performs an HTTP request. It exists so the key-set loader can be
// exercised without a real network client.
type httpDoer interface {
	Do(request *http.Request) (*http.Response, error)
}

// getJSON performs a bounded GET request and returns the response body.
func (v *Verifier) getJSON(ctx context.Context, endpoint string, limit int64) ([]byte, error) {
	return getJSONWith(ctx, v.http, endpoint, limit)
}

// getJSONWith performs a bounded GET request with the given client.
func getJSONWith(ctx context.Context, client httpDoer, endpoint string, limit int64) ([]byte, error) {
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return nil, err
	}
	request.Header.Set("Accept", "application/json")

	response, err := client.Do(request)
	if err != nil {
		return nil, err
	}
	defer func() {
		_, _ = io.Copy(io.Discard, io.LimitReader(response.Body, limit))
		_ = response.Body.Close()
	}()

	if response.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("unexpected status %d", response.StatusCode)
	}
	return io.ReadAll(io.LimitReader(response.Body, limit))
}
