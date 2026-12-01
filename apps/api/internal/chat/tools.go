package chat

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/tab-gl/chyme/apps/api/internal/providers"
)

// Tool is a tool a developer has defined.
//
// A tool is either run by Chyme, against an endpoint the developer owns, or
// run by the client that called the API. The first is convenient; the
// second keeps the tool inside the developer's own process.
type Tool struct {
	// Name is the name the model uses to call the tool.
	Name string
	// Description tells the model what the tool does.
	Description string
	// Parameters is the JSON schema of the tool's arguments.
	Parameters json.RawMessage
	// Execution is "http" or "client".
	Execution string
	// Endpoint is where the tool runs, when Chyme runs it.
	Endpoint string
	// Method is the HTTP method of the endpoint.
	Method string
}

// The execution modes a tool can have.
const (
	// ExecutionHTTP means Chyme calls the endpoint itself.
	ExecutionHTTP = "http"
	// ExecutionClient means the caller of the API runs the tool.
	ExecutionClient = "client"
)

// ToolSource holds the tools of one developer.
type ToolSource interface {
	// Tools returns the named tools of one developer.
	Tools(ctx context.Context, userID string, names []string) ([]Tool, error)
}

// ErrUnsafeEndpoint means a tool endpoint points somewhere Chyme will not
// call.
var ErrUnsafeEndpoint = errors.New("chyme: the tool endpoint is not reachable")

// ToolPolicy says which endpoints Chyme may call.
//
// The default is strict: an endpoint must be an HTTPS address outside the
// network Chyme runs in. The one exception is local development, where a
// developer's own tool runs on their own machine; that has to be asked for
// explicitly, because it is the difference between a tool that works on a
// laptop and one that can reach the private network of a host.
type ToolPolicy struct {
	// AllowPrivate lets Chyme call an endpoint inside the network it runs
	// in. It is off by default.
	AllowPrivate bool
}

// StrictToolPolicy is the policy Chyme uses unless it is told otherwise.
var StrictToolPolicy = ToolPolicy{}

// runTools runs the tools Chyme can run.
//
// The calls that Chyme cannot run — because the client runs them, or
// because the tool is unknown — are handed back with the answer.
func (s *Service) runTools(ctx context.Context, userID string, calls []ToolCall) ([]ToolCall, []ToolCall) {
	if len(calls) == 0 {
		return nil, nil
	}

	stored, err := s.storedTools(ctx, userID, calls)
	if err != nil {
		return nil, calls
	}

	executed := make([]ToolCall, 0, len(calls))
	pending := make([]ToolCall, 0, len(calls))

	for _, call := range calls {
		tool, ok := stored[call.Name]
		if !ok || tool.Execution != ExecutionHTTP {
			pending = append(pending, call)
			continue
		}

		result, err := s.runTool(ctx, tool, call)
		if err != nil {
			call.Failed = true
			call.Result = fmt.Sprintf("The tool %q could not be run: %s", call.Name, err.Error())
			executed = append(executed, call)
			continue
		}
		call.Result = result
		executed = append(executed, call)
	}

	return executed, pending
}

// storedTools reads the developer's tools that the model asked for.
func (s *Service) storedTools(ctx context.Context, userID string, calls []ToolCall) (map[string]Tool, error) {
	if s.ToolSource == nil {
		return nil, fmt.Errorf("chyme: no tool store is configured")
	}

	names := make([]string, 0, len(calls))
	for _, call := range calls {
		names = append(names, call.Name)
	}

	tools, err := s.ToolSource.Tools(ctx, userID, names)
	if err != nil {
		return nil, err
	}

	byName := make(map[string]Tool, len(tools))
	for _, tool := range tools {
		byName[tool.Name] = tool
	}
	return byName, nil
}

// runTool calls a tool endpoint.
//
// The endpoint is one the developer owns, so Chyme still has to be careful
// with it: it must be an HTTPS address outside the network Chyme runs in,
// and the answer is bounded.
func (s *Service) runTool(ctx context.Context, tool Tool, call ToolCall) (string, error) {
	endpoint, err := PolicyEndpoint(tool.Endpoint, s.ToolPolicy)
	if err != nil {
		return "", err
	}

	method := strings.ToUpper(strings.TrimSpace(tool.Method))
	if method == "" {
		method = http.MethodPost
	}

	payload, err := json.Marshal(map[string]any{
		"tool":      tool.Name,
		"arguments": json.RawMessage(call.Arguments),
	})
	if err != nil {
		return "", fmt.Errorf("chyme: the tool arguments could not be encoded: %w", err)
	}

	callContext, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()

	request, err := http.NewRequestWithContext(callContext, method, endpoint, bytes.NewReader(payload))
	if err != nil {
		return "", fmt.Errorf("chyme: the tool request could not be created: %w", err)
	}
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set("Accept", "application/json")

	response, err := PolicyClient(s.ToolPolicy).Do(request)
	if err != nil {
		return "", fmt.Errorf("chyme: the tool could not be reached: %w", err)
	}
	defer func() {
		_ = response.Body.Close()
	}()

	body, truncated, err := providers.ReadBounded(response.Body, 1<<20)
	if err != nil {
		return "", fmt.Errorf("chyme: the tool answer could not be read")
	}
	if truncated {
		return "", fmt.Errorf("chyme: the tool answer was too large")
	}
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		return "", fmt.Errorf("chyme: the tool answered with status %d", response.StatusCode)
	}

	return string(body), nil
}

// SafeEndpoint checks that a tool endpoint is one Chyme may call.
//
// The scheme must be HTTPS, and the host must not be an address inside the
// network Chyme runs in — a loopback address, a private network, a link
// local address, or the cloud metadata address.
func SafeEndpoint(raw string) (string, error) {
	return PolicyEndpoint(raw, StrictToolPolicy)
}

// PolicyEndpoint checks that a tool endpoint is one Chyme may call under a
// policy.
func PolicyEndpoint(raw string, policy ToolPolicy) (string, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return "", fmt.Errorf("%w: the endpoint is empty", ErrUnsafeEndpoint)
	}

	parsed, err := url.Parse(raw)
	if err != nil {
		return "", fmt.Errorf("%w: the endpoint is not a URL", ErrUnsafeEndpoint)
	}
	if parsed.Scheme != "https" && !(policy.AllowPrivate && parsed.Scheme == "http") {
		return "", fmt.Errorf("%w: the endpoint must use HTTPS", ErrUnsafeEndpoint)
	}
	if parsed.Host == "" {
		return "", fmt.Errorf("%w: the endpoint has no host", ErrUnsafeEndpoint)
	}
	if parsed.User != nil {
		return "", fmt.Errorf("%w: the endpoint must not carry credentials", ErrUnsafeEndpoint)
	}

	if policy.AllowPrivate {
		return parsed.String(), nil
	}

	host := parsed.Hostname()
	if blockedHost(host) {
		return "", fmt.Errorf("%w: the host is not reachable from Chyme", ErrUnsafeEndpoint)
	}

	addresses, err := net.LookupIP(host)
	if err != nil {
		// A name that does not resolve cannot be reached, and a name that
		// only resolves to a blocked address must not be called.
		return "", fmt.Errorf("%w: the host could not be resolved", ErrUnsafeEndpoint)
	}
	for _, address := range addresses {
		if blockedAddress(address) {
			return "", fmt.Errorf("%w: the host is not reachable from Chyme", ErrUnsafeEndpoint)
		}
	}

	return parsed.String(), nil
}

// blockedHost reports whether a host name is one Chyme will not call.
func blockedHost(host string) bool {
	host = strings.ToLower(strings.TrimSpace(host))
	switch host {
	case "localhost", "metadata.google.internal", "metadata":
		return true
	}
	if strings.HasSuffix(host, ".localhost") || strings.HasSuffix(host, ".internal") {
		return true
	}
	return false
}

// blockedAddress reports whether an address is inside the network Chyme
// runs in.
//
// The check happens on the address the connection is made to, so a name
// that resolves to a private address is caught even when the name itself
// looks ordinary.
func blockedAddress(address net.IP) bool {
	if address == nil {
		return true
	}
	if address.IsLoopback() || address.IsPrivate() || address.IsLinkLocalUnicast() ||
		address.IsLinkLocalMulticast() || address.IsMulticast() || address.IsUnspecified() {
		return true
	}
	// The cloud metadata address is link local on most clouds, but it is
	// named here so the intent is clear.
	if address.Equal(net.ParseIP("169.254.169.254")) {
		return true
	}
	return false
}

// guardedDial connects only to addresses outside the network Chyme runs in.
//
// The check is on the address the connection is made to, so a name that
// resolves to a private address is caught at the moment of the connection
// and not only when the name was resolved.
func guardedDial(policy ToolPolicy) func(context.Context, string, string) (net.Conn, error) {
	return func(ctx context.Context, network, address string) (net.Conn, error) {
		return dialGuarded(ctx, network, address, policy)
	}
}

// dialGuarded connects only to addresses the policy allows.
//
// A name is resolved once, the addresses it resolved to are checked, and
// the connection is then made to one of those addresses. The name is never
// looked up a second time, so it cannot answer differently the second time
// and steer the connection somewhere it was not checked for.
//
// The certificate is still checked against the name, because the transport
// takes the server name from the request and not from the address that was
// dialled.
func dialGuarded(ctx context.Context, network, address string, policy ToolPolicy) (net.Conn, error) {
	dialer := &net.Dialer{Timeout: 10 * time.Second}

	if policy.AllowPrivate {
		return dialer.DialContext(ctx, network, address)
	}

	host, port, err := net.SplitHostPort(address)
	if err != nil {
		return nil, fmt.Errorf("chyme: the address could not be read: %w", err)
	}

	if resolved := net.ParseIP(host); resolved != nil {
		if blockedAddress(resolved) {
			return nil, fmt.Errorf("%w: the address is not reachable from Chyme", ErrUnsafeEndpoint)
		}
		return dialer.DialContext(ctx, network, address)
	}

	entries, lookupErr := net.DefaultResolver.LookupIPAddr(ctx, host)
	if lookupErr != nil {
		return nil, fmt.Errorf("chyme: the host could not be resolved: %w", lookupErr)
	}
	if len(entries) == 0 {
		return nil, fmt.Errorf("%w: the host could not be resolved", ErrUnsafeEndpoint)
	}
	for _, entry := range entries {
		if blockedAddress(entry.IP) {
			return nil, fmt.Errorf("%w: the host is not reachable from Chyme", ErrUnsafeEndpoint)
		}
	}

	var lastErr error
	for _, entry := range entries {
		target := net.JoinHostPort(entry.IP.String(), port)
		conn, dialErr := dialer.DialContext(ctx, network, target)
		if dialErr == nil {
			return conn, nil
		}
		lastErr = dialErr
	}
	return nil, fmt.Errorf("chyme: the host could not be reached: %w", lastErr)
}

// SafeClient is the HTTP client for tool calls.
//
// Its transport refuses to connect to an address inside the network Chyme
// runs in, so a name that resolves to a private address is caught at the
// moment of the connection and not only when the name was resolved.
func SafeClient() *http.Client {
	return PolicyClient(StrictToolPolicy)
}

// PolicyClient is the HTTP client for tool calls under a policy.
func PolicyClient(policy ToolPolicy) *http.Client {
	return &http.Client{
		Timeout: 30 * time.Second,
		Transport: &http.Transport{
			Proxy:                 http.ProxyFromEnvironment,
			ForceAttemptHTTP2:     true,
			MaxIdleConns:          16,
			IdleConnTimeout:       60 * time.Second,
			TLSHandshakeTimeout:   10 * time.Second,
			ExpectContinueTimeout: time.Second,
			DialContext:           guardedDial(policy),
		},
	}
}
