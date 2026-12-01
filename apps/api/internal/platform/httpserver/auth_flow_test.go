package httpserver

import (
	"crypto"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"math/big"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/tab-gl/chyme/apps/api/internal/oidc"
	"github.com/tab-gl/chyme/apps/api/internal/store"
)

// identityProvider is a local OIDC provider used by the authentication tests.
//
// It mirrors the Ace ID contract: a discovery document, a key set, and a token
// signed with the key it publishes.
type identityProvider struct {
	server *httptest.Server
	key    *rsa.PrivateKey
	kid    string
	issuer string
}

func newIdentityProvider(t *testing.T) *identityProvider {
	t.Helper()

	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatalf("generate key: %v", err)
	}

	provider := &identityProvider{key: key, kid: "chyme-test-key"}

	mux := http.NewServeMux()
	mux.HandleFunc("/.well-known/openid-configuration", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"issuer":                                provider.issuer,
			"authorization_endpoint":                provider.issuer + "/auth",
			"token_endpoint":                        provider.issuer + "/token",
			"jwks_uri":                              provider.issuer + "/jwks",
			"id_token_signing_alg_values_supported": []string{"RS256"},
		})
	})
	mux.HandleFunc("/jwks", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"keys": []map[string]any{{
				"kty": "RSA",
				"use": "sig",
				"kid": provider.kid,
				"alg": "RS256",
				"n":   base64.RawURLEncoding.EncodeToString(key.N.Bytes()),
				"e":   base64.RawURLEncoding.EncodeToString(big.NewInt(int64(key.E)).Bytes()),
			}},
		})
	})

	provider.server = httptest.NewServer(mux)
	t.Cleanup(provider.server.Close)
	provider.issuer = provider.server.URL

	return provider
}

// token mints an access token for the given claims.
func (p *identityProvider) token(t *testing.T, claims map[string]any) string {
	t.Helper()

	header, err := json.Marshal(map[string]any{"alg": "RS256", "typ": "JWT", "kid": p.kid})
	if err != nil {
		t.Fatalf("marshal header: %v", err)
	}
	payload, err := json.Marshal(claims)
	if err != nil {
		t.Fatalf("marshal claims: %v", err)
	}
	signingInput := base64.RawURLEncoding.EncodeToString(header) + "." +
		base64.RawURLEncoding.EncodeToString(payload)
	digest := sha256.Sum256([]byte(signingInput))
	signature, err := rsa.SignPKCS1v15(rand.Reader, p.key, crypto.SHA256, digest[:])
	if err != nil {
		t.Fatalf("sign token: %v", err)
	}
	return signingInput + "." + base64.RawURLEncoding.EncodeToString(signature)
}

// userStore is a minimal stand-in for Supabase.
//
// It records what the API wrote and answers with the stored row, so the test
// can check that the account is keyed by the verified subject.
type userStore struct {
	server   *httptest.Server
	rows     map[string]map[string]any
	requests []*http.Request
}

func newUserStore(t *testing.T) *userStore {
	t.Helper()

	store := &userStore{rows: map[string]map[string]any{}}
	store.server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		store.requests = append(store.requests, r)

		var payload map[string]any
		if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		subject, _ := payload["ace_id_sub"].(string)
		row, ok := store.rows[subject]
		if !ok {
			row = map[string]any{
				"id":         "user-" + subject,
				"ace_id_sub": subject,
				"created_at": "2026-01-01T00:00:00Z",
				"updated_at": "2026-01-01T00:00:00Z",
			}
			store.rows[subject] = row
		}
		for key, value := range payload {
			row[key] = value
		}

		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusCreated)
		_ = json.NewEncoder(w).Encode([]map[string]any{row})
	}))
	t.Cleanup(store.server.Close)
	return store
}

func TestAuthenticatedRequestReturnsTheChymeAccount(t *testing.T) {
	provider := newIdentityProvider(t)
	users := newUserStore(t)

	verifier, err := oidc.NewVerifier(oidc.Config{
		Issuer:     provider.issuer,
		Audiences:  []string{"chyme-client"},
		HTTPClient: provider.server.Client(),
	})
	if err != nil {
		t.Fatalf("new verifier: %v", err)
	}
	directory, err := store.New(store.Options{
		URL:            users.server.URL,
		ServiceRoleKey: "service-key",
		HTTPClient:     users.server.Client(),
	})
	if err != nil {
		t.Fatalf("new store: %v", err)
	}

	server := New(testConfig(), Dependencies{Verifier: verifier, Directory: directory})

	token := provider.token(t, map[string]any{
		"iss":   provider.issuer,
		"aud":   "chyme-client",
		"sub":   "ace-subject-42",
		"exp":   float64(time.Now().Add(time.Hour).Unix()),
		"iat":   float64(time.Now().Unix()),
		"email": "person@example.com",
		"name":  "Test Person",
		"scope": "openid profile email",
	})

	recorder := httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodGet, "/v1/me", nil)
	request.Header.Set("Authorization", "Bearer "+token)
	server.Handler().ServeHTTP(recorder, request)

	if recorder.Code != http.StatusOK {
		t.Fatalf("status = %d, want %d: %s", recorder.Code, http.StatusOK, recorder.Body.String())
	}

	var payload MeResponse
	if err := json.Unmarshal(recorder.Body.Bytes(), &payload); err != nil {
		t.Fatalf("decode body: %v", err)
	}
	if payload.User.ID != "user-ace-subject-42" {
		t.Errorf("user id = %q, want the row keyed by the verified subject", payload.User.ID)
	}
	if payload.User.Email != "person@example.com" {
		t.Errorf("email = %q, want person@example.com", payload.User.Email)
	}
	if payload.User.DisplayName != "Test Person" {
		t.Errorf("display name = %q, want Test Person", payload.User.DisplayName)
	}
	if len(payload.Scopes) != 3 {
		t.Errorf("scopes = %v, want three scopes", payload.Scopes)
	}

	if len(users.requests) != 1 {
		t.Fatalf("the account was written %d times, want once", len(users.requests))
	}
	if got := users.requests[0].Header.Get("Authorization"); got != "Bearer service-key" {
		t.Errorf("database authorization = %q, want the service role key", got)
	}
	if !strings.Contains(users.requests[0].URL.RawQuery, "on_conflict=ace_id_sub") {
		t.Errorf("database query = %q, want the conflict target on the subject", users.requests[0].URL.RawQuery)
	}
}

func TestAuthenticatedRequestRejectsATokenForAnotherAudience(t *testing.T) {
	provider := newIdentityProvider(t)
	users := newUserStore(t)

	verifier, err := oidc.NewVerifier(oidc.Config{
		Issuer:     provider.issuer,
		Audiences:  []string{"chyme-client"},
		HTTPClient: provider.server.Client(),
	})
	if err != nil {
		t.Fatalf("new verifier: %v", err)
	}
	directory, err := store.New(store.Options{
		URL:            users.server.URL,
		ServiceRoleKey: "service-key",
		HTTPClient:     users.server.Client(),
	})
	if err != nil {
		t.Fatalf("new store: %v", err)
	}

	server := New(testConfig(), Dependencies{Verifier: verifier, Directory: directory})

	token := provider.token(t, map[string]any{
		"iss": provider.issuer,
		"aud": "another-client",
		"sub": "ace-subject-42",
		"exp": float64(time.Now().Add(time.Hour).Unix()),
		"iat": float64(time.Now().Unix()),
	})

	recorder := httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodGet, "/v1/me", nil)
	request.Header.Set("Authorization", "Bearer "+token)
	server.Handler().ServeHTTP(recorder, request)

	if recorder.Code != http.StatusUnauthorized {
		t.Fatalf("status = %d, want %d", recorder.Code, http.StatusUnauthorized)
	}
	if len(users.requests) != 0 {
		t.Errorf("the database was touched %d times for a rejected token, want none", len(users.requests))
	}
}

func TestAuthenticatedRequestIgnoresAClientSuppliedSubject(t *testing.T) {
	provider := newIdentityProvider(t)
	users := newUserStore(t)

	verifier, err := oidc.NewVerifier(oidc.Config{
		Issuer:     provider.issuer,
		Audiences:  []string{"chyme-client"},
		HTTPClient: provider.server.Client(),
	})
	if err != nil {
		t.Fatalf("new verifier: %v", err)
	}
	directory, err := store.New(store.Options{
		URL:            users.server.URL,
		ServiceRoleKey: "service-key",
		HTTPClient:     users.server.Client(),
	})
	if err != nil {
		t.Fatalf("new store: %v", err)
	}

	server := New(testConfig(), Dependencies{Verifier: verifier, Directory: directory})

	token := provider.token(t, map[string]any{
		"iss": provider.issuer,
		"aud": "chyme-client",
		"sub": "ace-subject-42",
		"exp": float64(time.Now().Add(time.Hour).Unix()),
		"iat": float64(time.Now().Unix()),
	})

	recorder := httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodGet, "/v1/me?user_id=someone-else", nil)
	request.Header.Set("Authorization", "Bearer "+token)
	request.Header.Set("X-Ace-Id-Subject", "someone-else")
	server.Handler().ServeHTTP(recorder, request)

	if recorder.Code != http.StatusOK {
		t.Fatalf("status = %d, want %d: %s", recorder.Code, http.StatusOK, recorder.Body.String())
	}
	if len(users.rows) != 1 {
		t.Fatalf("the database holds %d users, want one", len(users.rows))
	}
	if _, ok := users.rows["ace-subject-42"]; !ok {
		t.Error("the account was not keyed by the verified subject")
	}
	if _, ok := users.rows["someone-else"]; ok {
		t.Error("a client-supplied subject reached the database")
	}
}
