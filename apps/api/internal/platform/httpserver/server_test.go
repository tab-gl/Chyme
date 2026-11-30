package httpserver

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/tab-gl/chyme/apps/api/internal/config"
	"github.com/tab-gl/chyme/apps/api/internal/platform/httpx"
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
	server := New(testConfig())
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
	server := New(testConfig())
	for _, path := range []string{"/healthz", "/readyz"} {
		recorder := httptest.NewRecorder()
		server.Handler().ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, path, nil))
		if recorder.Code != http.StatusOK {
			t.Errorf("%s status = %d, want %d", path, recorder.Code, http.StatusOK)
		}
	}
}

func TestNotFoundUsesErrorEnvelope(t *testing.T) {
	server := New(testConfig())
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
	server := New(testConfig())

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
	server := New(testConfig())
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
	server := New(testConfig())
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
	server := New(cfg)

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
