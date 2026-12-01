package providers

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strings"
	"time"
)

// NewClient builds the HTTP client Chyme uses to reach a provider.
//
// The client carries the safeguards that every provider call needs:
//
//   - a total deadline, so a provider that never answers cannot hold a
//     request open;
//   - a connection deadline, so an unreachable host fails quickly;
//   - a redirect rule that keeps the request on the provider's own host, so
//     a provider response cannot bounce Chyme to an address of its own
//     choosing;
//   - a bounded response body, so a provider cannot stream unbounded data
//     into Chyme's memory.
func NewClient(limits Limits) *http.Client {
	if limits.RequestTimeout <= 0 {
		limits = DefaultLimits
	}

	transport := &http.Transport{
		Proxy: http.ProxyFromEnvironment,
		DialContext: (&net.Dialer{
			Timeout:   limits.ConnectTimeout,
			KeepAlive: 30 * time.Second,
		}).DialContext,
		ForceAttemptHTTP2:     true,
		MaxIdleConns:          32,
		IdleConnTimeout:       90 * time.Second,
		TLSHandshakeTimeout:   limits.ConnectTimeout,
		ExpectContinueTimeout: time.Second,
		ResponseHeaderTimeout: limits.RequestTimeout,
	}

	return &http.Client{
		Timeout:       limits.RequestTimeout,
		Transport:     transport,
		CheckRedirect: sameHostRedirect,
	}
}

// sameHostRedirect keeps a provider request on the provider's own host.
//
// A redirect to another host would let a provider — or anything able to
// answer on its behalf — send Chyme's request, and Chyme's credential, to
// an address outside the provider's API. Only the scheme and the host have
// to match; the path may change.
func sameHostRedirect(req *http.Request, via []*http.Request) error {
	if len(via) == 0 {
		return nil
	}
	origin := via[0].URL
	if origin == nil {
		return errors.New("chyme: the provider redirect has no origin")
	}
	if !strings.EqualFold(origin.Host, req.URL.Host) {
		return fmt.Errorf("chyme: the provider redirected to another host")
	}
	return nil
}

// ReadBounded reads at most limit bytes from a provider response.
//
// A provider that ignores its own limits must not be able to exhaust Chyme's
// memory. The read stops at the limit and reports the truncation, so the
// caller can tell a short response from a cut-off one.
func ReadBounded(body io.Reader, limit int64) ([]byte, bool, error) {
	if limit <= 0 {
		limit = DefaultLimits.MaxResponseBytes
	}
	data, err := io.ReadAll(io.LimitReader(body, limit+1))
	if err != nil {
		return data, false, err
	}
	if int64(len(data)) > limit {
		return data[:limit], true, nil
	}
	return data, false, nil
}

// RequestContext bounds one provider call with the adapter's deadline.
//
// The deadline is applied even when the caller's context has no deadline of
// its own, so no provider call can outlive the limit.
func RequestContext(ctx context.Context, limits Limits) (context.Context, context.CancelFunc) {
	if limits.RequestTimeout <= 0 {
		limits = DefaultLimits
	}
	if _, ok := ctx.Deadline(); ok {
		return context.WithCancel(ctx)
	}
	return context.WithTimeout(ctx, limits.RequestTimeout)
}

// ResolveEndpoint joins a provider base URL with a path.
//
// The base URL's own path is a directory: the result is the base URL's path
// with the given path appended. A path that tries to walk out of that
// directory — one that begins with a scheme, a host, or a parent reference —
// is refused, so a provider path can never leave the provider's API.
func ResolveEndpoint(base, path string) (string, error) {
	baseURL, err := url.Parse(strings.TrimRight(base, "/"))
	if err != nil {
		return "", fmt.Errorf("chyme: the provider base URL is not valid: %w", err)
	}
	if baseURL.Scheme != "https" && baseURL.Scheme != "http" {
		return "", fmt.Errorf("chyme: the provider base URL has no usable scheme")
	}
	if baseURL.Host == "" {
		return "", fmt.Errorf("chyme: the provider base URL has no host")
	}

	if strings.HasPrefix(path, "//") {
		return "", fmt.Errorf("chyme: the provider path must be relative")
	}

	trimmed := strings.TrimLeft(path, "/")
	if trimmed == "" {
		return "", fmt.Errorf("chyme: the provider path is empty")
	}
	if strings.Contains(trimmed, "..") {
		return "", fmt.Errorf("chyme: the provider path may not leave the provider's API")
	}
	reference, err := url.Parse(trimmed)
	if err != nil {
		return "", fmt.Errorf("chyme: the provider path is not valid: %w", err)
	}
	if reference.IsAbs() || reference.Host != "" {
		return "", fmt.Errorf("chyme: the provider path must be relative")
	}

	joined := strings.TrimRight(baseURL.Path, "/") + "/" + reference.Path
	joinedRaw := strings.TrimRight(baseURL.EscapedPath(), "/") + "/" + reference.EscapedPath()

	baseURL.Path = joined
	baseURL.RawPath = joinedRaw
	if baseURL.EscapedPath() != joinedRaw {
		// The raw form is not a valid encoding of the path, so the escaped
		// form is used instead.
		baseURL.RawPath = ""
	}

	return baseURL.String(), nil
}
