package httpserver

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/tab-gl/chyme/apps/api/internal/config"
	"github.com/tab-gl/chyme/apps/api/internal/oidc"
	"github.com/tab-gl/chyme/apps/api/internal/platform/httpx"
	"github.com/tab-gl/chyme/apps/api/internal/pricing"
	"github.com/tab-gl/chyme/apps/api/internal/providers"
	"github.com/tab-gl/chyme/apps/api/internal/store"
)

func testConfig() config.Config {
	return config.Config{
		Environment:    config.EnvironmentDevelopment,
		Addr:           ":0",
		PublicURL:      "http://localhost:8080",
		AllowedOrigins: []string{"http://localhost:5173"},
		LogLevel:       "error",
		RateLimitRPS:   0,
		RateLimitBurst: 0,
	}
}

func TestHealthEndpoint(t *testing.T) {
	server := New(testConfig(), Dependencies{})
	recorder := httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodGet, "/v1/health", nil)

	server.Handler().ServeHTTP(recorder, request)

	if recorder.Code != http.StatusOK {
		t.Fatalf("status = %d, want %d", recorder.Code, http.StatusOK)
	}
	var payload map[string]any
	if err := json.Unmarshal(recorder.Body.Bytes(), &payload); err != nil {
		t.Fatalf("decode body: %v", err)
	}
	if payload["status"] != "ok" {
		t.Errorf("status field = %v, want ok", payload["status"])
	}
	if payload["auth_mode"] != "ace-id" {
		t.Errorf("auth_mode = %v, want ace-id", payload["auth_mode"])
	}
}

func TestLivenessAndReadiness(t *testing.T) {
	server := New(testConfig(), Dependencies{})
	for _, path := range []string{"/healthz", "/readyz"} {
		recorder := httptest.NewRecorder()
		server.Handler().ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, path, nil))
		if recorder.Code != http.StatusOK {
			t.Errorf("%s status = %d, want %d", path, recorder.Code, http.StatusOK)
		}
	}
}

func TestNotFoundUsesErrorEnvelope(t *testing.T) {
	server := New(testConfig(), Dependencies{})
	recorder := httptest.NewRecorder()
	server.Handler().ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/v1/nope", nil))

	if recorder.Code != http.StatusNotFound {
		t.Fatalf("status = %d, want %d", recorder.Code, http.StatusNotFound)
	}
	var envelope httpx.ErrorEnvelope
	if err := json.Unmarshal(recorder.Body.Bytes(), &envelope); err != nil {
		t.Fatalf("decode body: %v", err)
	}
	if envelope.Error.Code != "not_found" {
		t.Errorf("code = %q, want not_found", envelope.Error.Code)
	}
	if envelope.Error.RequestID == "" {
		t.Error("request_id is empty, want the correlation identifier")
	}
}

func TestCORSAllowsConfiguredOriginOnly(t *testing.T) {
	server := New(testConfig(), Dependencies{})

	recorder := httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodGet, "/v1/health", nil)
	request.Header.Set("Origin", "http://localhost:5173")
	server.Handler().ServeHTTP(recorder, request)
	if got := recorder.Header().Get("Access-Control-Allow-Origin"); got != "http://localhost:5173" {
		t.Errorf("Access-Control-Allow-Origin = %q, want the configured origin", got)
	}

	recorder = httptest.NewRecorder()
	request = httptest.NewRequest(http.MethodGet, "/v1/health", nil)
	request.Header.Set("Origin", "https://evil.example")
	server.Handler().ServeHTTP(recorder, request)
	if got := recorder.Header().Get("Access-Control-Allow-Origin"); got != "" {
		t.Errorf("Access-Control-Allow-Origin = %q, want empty for an unknown origin", got)
	}
}

func TestCORSAnswersPreflight(t *testing.T) {
	server := New(testConfig(), Dependencies{})
	recorder := httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodOptions, "/v1/health", nil)
	request.Header.Set("Origin", "http://localhost:5173")
	request.Header.Set("Access-Control-Request-Method", "GET")
	server.Handler().ServeHTTP(recorder, request)
	if recorder.Code != http.StatusNoContent {
		t.Fatalf("status = %d, want %d", recorder.Code, http.StatusNoContent)
	}
}

func TestRequestIDIsEchoed(t *testing.T) {
	server := New(testConfig(), Dependencies{})
	recorder := httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodGet, "/v1/health", nil)
	request.Header.Set(requestIDHeader, "abc-123")
	server.Handler().ServeHTTP(recorder, request)
	if got := recorder.Header().Get(requestIDHeader); got != "abc-123" {
		t.Errorf("%s = %q, want abc-123", requestIDHeader, got)
	}
}

func TestRequestIDRejectsUnsafeValue(t *testing.T) {
	if got := sanitizeRequestID("abc\r\nX-Injected: 1"); got != "" {
		t.Errorf("sanitizeRequestID() = %q, want empty for a header injection attempt", got)
	}
}

func TestRecovererTurnsPanicIntoServerError(t *testing.T) {
	handler := Recoverer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {
		panic("boom")
	}))
	recorder := httptest.NewRecorder()
	handler.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/v1/health", nil))
	if recorder.Code != http.StatusInternalServerError {
		t.Fatalf("status = %d, want %d", recorder.Code, http.StatusInternalServerError)
	}
	if strings.Contains(recorder.Body.String(), "boom") {
		t.Error("the panic value leaked into the response body")
	}
}

func TestRateLimitRejectsBurstBeyondCapacity(t *testing.T) {
	cfg := testConfig()
	cfg.RateLimitRPS = 1
	cfg.RateLimitBurst = 1
	server := New(cfg, Dependencies{})

	recorder := httptest.NewRecorder()
	server.Handler().ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/v1/health", nil))
	if recorder.Code != http.StatusOK {
		t.Fatalf("first request status = %d, want %d", recorder.Code, http.StatusOK)
	}

	recorder = httptest.NewRecorder()
	server.Handler().ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/v1/health", nil))
	if recorder.Code != http.StatusTooManyRequests {
		t.Fatalf("second request status = %d, want %d", recorder.Code, http.StatusTooManyRequests)
	}
}

// stubVerifier resolves one fixed token.
type stubVerifier struct {
	identity *oidc.Identity
	err      error
}

func (s *stubVerifier) Resolve(_ context.Context, rawToken string) (*oidc.Identity, error) {
	if rawToken != "good" {
		return nil, oidc.ErrInvalidToken
	}
	if s.err != nil {
		return nil, s.err
	}
	return s.identity, nil
}

// stubDirectory answers with one fixed user.
type stubDirectory struct {
	user *store.User
}

func (s *stubDirectory) EnsureUser(_ context.Context, subject, _, _, _ string) (*store.User, error) {
	return s.user, nil
}

func TestProtectedRouteRequiresAToken(t *testing.T) {
	server := New(testConfig(), Dependencies{
		Verifier:  &stubVerifier{identity: &oidc.Identity{Subject: "ace-subject-1"}},
		Directory: &stubDirectory{user: &store.User{ID: "user-1", Subject: "ace-subject-1"}},
	})

	recorder := httptest.NewRecorder()
	server.Handler().ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/v1/me", nil))

	if recorder.Code != http.StatusUnauthorized {
		t.Fatalf("status = %d, want %d", recorder.Code, http.StatusUnauthorized)
	}
}

func TestProtectedRouteReturnsTheAuthenticatedAccount(t *testing.T) {
	server := New(testConfig(), Dependencies{
		Verifier: &stubVerifier{identity: &oidc.Identity{
			Subject: "ace-subject-1",
			Email:   "person@example.com",
			Scopes:  []string{"openid", "profile"},
		}},
		Directory: &stubDirectory{user: &store.User{
			ID:          "user-1",
			Subject:     "ace-subject-1",
			Email:       "person@example.com",
			DisplayName: "Test Person",
		}},
	})

	recorder := httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodGet, "/v1/me", nil)
	request.Header.Set("Authorization", "Bearer good")
	server.Handler().ServeHTTP(recorder, request)

	if recorder.Code != http.StatusOK {
		t.Fatalf("status = %d, want %d: %s", recorder.Code, http.StatusOK, recorder.Body.String())
	}
	var payload MeResponse
	if err := json.Unmarshal(recorder.Body.Bytes(), &payload); err != nil {
		t.Fatalf("decode body: %v", err)
	}
	if payload.User.ID != "user-1" {
		t.Errorf("user id = %q, want user-1", payload.User.ID)
	}
	if len(payload.Scopes) != 2 {
		t.Errorf("scopes = %v, want two scopes", payload.Scopes)
	}
}

func TestProtectedRouteReportsAnUnconfiguredDeployment(t *testing.T) {
	server := New(testConfig(), Dependencies{})

	recorder := httptest.NewRecorder()
	server.Handler().ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/v1/me", nil))

	if recorder.Code != http.StatusServiceUnavailable {
		t.Fatalf("status = %d, want %d", recorder.Code, http.StatusServiceUnavailable)
	}
	var envelope httpx.ErrorEnvelope
	if err := json.Unmarshal(recorder.Body.Bytes(), &envelope); err != nil {
		t.Fatalf("decode body: %v", err)
	}
	if envelope.Error.Code != "auth_not_configured" {
		t.Errorf("code = %q, want auth_not_configured", envelope.Error.Code)
	}
}

func TestModelsEndpointServesTheRegistryAndThePriceList(t *testing.T) {
	server := New(testConfig(), Dependencies{
		Registry: providers.DefaultRegistry(),
		Pricing:  pricing.DefaultCatalog(),
	})

	recorder := httptest.NewRecorder()
	server.Handler().ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/v1/models", nil))

	if recorder.Code != http.StatusOK {
		t.Fatalf("status = %d, want %d", recorder.Code, http.StatusOK)
	}
	var payload ModelsResponse
	if err := json.Unmarshal(recorder.Body.Bytes(), &payload); err != nil {
		t.Fatalf("decode body: %v", err)
	}
	if len(payload.Providers) != 8 {
		t.Fatalf("providers = %d, want 8", len(payload.Providers))
	}
	if payload.Providers[0].ID != "openai" || payload.Providers[1].ID != "gemini" {
		t.Errorf("providers = %v, want openai and gemini first", payload.Providers)
	}
	if len(payload.Models) == 0 {
		t.Fatal("the price list is empty")
	}
	if payload.PricingCatalogVersion == "" || payload.PricingVerifiedAt.IsZero() {
		t.Error("the price list carries no version or verification time")
	}
	if !strings.Contains(payload.Notice, "estimate") {
		t.Errorf("notice = %q, want it to state that the figures are estimates", payload.Notice)
	}
	for _, entry := range payload.Models {
		if entry.SourceURL == "" {
			t.Errorf("%s/%s has no source URL", entry.Provider, entry.Model)
		}
	}
}

func TestReadinessIsReadyWhenNothingIsConfigured(t *testing.T) {
	cfg := testConfig()
	cfg.AceIDIssuer = "" // no identity provider: the stub path stays ready
	server := New(cfg, Dependencies{})

	recorder := httptest.NewRecorder()
	server.Handler().ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/readyz", nil))

	if recorder.Code != http.StatusOK {
		t.Fatalf("status = %d, want %d", recorder.Code, http.StatusOK)
	}
	var payload map[string]string
	if err := json.Unmarshal(recorder.Body.Bytes(), &payload); err != nil {
		t.Fatalf("decode body: %v", err)
	}
	if payload["database"] != "unconfigured" || payload["identity_provider"] != "unconfigured" {
		t.Errorf("checks = %v, want both unconfigured", payload)
	}
}

func TestReadinessFailsWhenTheDatabaseDoesNotAnswer(t *testing.T) {
	stub := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Error(w, "boom", http.StatusInternalServerError)
	}))
	defer stub.Close()

	directory, err := store.New(store.Options{URL: stub.URL, ServiceRoleKey: "service-key"})
	if err != nil {
		t.Fatalf("store.New() error = %v", err)
	}

	server := New(testConfig(), Dependencies{Database: directory})
	recorder := httptest.NewRecorder()
	server.Handler().ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/readyz", nil))

	if recorder.Code != http.StatusServiceUnavailable {
		t.Fatalf("status = %d, want %d", recorder.Code, http.StatusServiceUnavailable)
	}
	var envelope httpx.ErrorEnvelope
	if err := json.Unmarshal(recorder.Body.Bytes(), &envelope); err != nil {
		t.Fatalf("decode body: %v", err)
	}
	if envelope.Error.Code != "not_ready" {
		t.Errorf("code = %q, want not_ready", envelope.Error.Code)
	}
}

func TestReadinessIsReadyWhenTheDatabaseAnswers(t *testing.T) {
	stub := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte("[]"))
	}))
	defer stub.Close()

	directory, err := store.New(store.Options{URL: stub.URL, ServiceRoleKey: "service-key"})
	if err != nil {
		t.Fatalf("store.New() error = %v", err)
	}

	server := New(testConfig(), Dependencies{Database: directory})
	recorder := httptest.NewRecorder()
	server.Handler().ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/readyz", nil))

	if recorder.Code != http.StatusOK {
		t.Fatalf("status = %d, want %d", recorder.Code, http.StatusOK)
	}
	var payload map[string]string
	if err := json.Unmarshal(recorder.Body.Bytes(), &payload); err != nil {
		t.Fatalf("decode body: %v", err)
	}
	if payload["database"] != "ok" {
		t.Errorf("database = %q, want ok", payload["database"])
	}
}

func TestReadinessChecksTheIdentityProvider(t *testing.T) {
	issuer := ""
	var stub *httptest.Server
	stub = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/.well-known/openid-configuration":
			w.Header().Set("Content-Type", "application/json")
			_, _ = fmt.Fprintf(w, `{
				"issuer": %q,
				"authorization_endpoint": %q,
				"token_endpoint": %q,
				"jwks_uri": %q
			}`, issuer, issuer+"/authorize", issuer+"/token", issuer+"/jwks.json")
		default:
			http.NotFound(w, r)
		}
	}))
	defer stub.Close()
	issuer = stub.URL

	cfg := testConfig()
	cfg.AceIDIssuer = issuer
	cfg.AceIDClientID = "chyme-web"

	verifier, err := oidc.NewVerifier(oidc.Config{Issuer: issuer, Audiences: []string{"chyme-web"}})
	if err != nil {
		t.Fatalf("NewVerifier() error = %v", err)
	}

	server := New(cfg, Dependencies{Verifier: verifier})
	recorder := httptest.NewRecorder()
	server.Handler().ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/readyz", nil))

	if recorder.Code != http.StatusOK {
		t.Fatalf("status = %d, want %d; body = %s", recorder.Code, http.StatusOK, recorder.Body.String())
	}
	var payload map[string]string
	if err := json.Unmarshal(recorder.Body.Bytes(), &payload); err != nil {
		t.Fatalf("decode body: %v", err)
	}
	if payload["identity_provider"] != "ok" {
		t.Errorf("identity_provider = %q, want ok", payload["identity_provider"])
	}
}

func TestReadinessFailsWhenTheIdentityProviderDoesNotAnswer(t *testing.T) {
	stub := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Error(w, "boom", http.StatusInternalServerError)
	}))
	defer stub.Close()

	cfg := testConfig()
	cfg.AceIDIssuer = stub.URL
	cfg.AceIDClientID = "chyme-web"

	verifier, err := oidc.NewVerifier(oidc.Config{Issuer: stub.URL, Audiences: []string{"chyme-web"}})
	if err != nil {
		t.Fatalf("NewVerifier() error = %v", err)
	}

	server := New(cfg, Dependencies{Verifier: verifier})
	recorder := httptest.NewRecorder()
	server.Handler().ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/readyz", nil))

	if recorder.Code != http.StatusServiceUnavailable {
		t.Fatalf("status = %d, want %d", recorder.Code, http.StatusServiceUnavailable)
	}
	var envelope httpx.ErrorEnvelope
	if err := json.Unmarshal(recorder.Body.Bytes(), &envelope); err != nil {
		t.Fatalf("decode body: %v", err)
	}
	if envelope.Error.Code != "not_ready" {
		t.Errorf("code = %q, want not_ready", envelope.Error.Code)
	}
}
