package httpserver

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/tab-gl/chyme/apps/api/internal/auth"
	"github.com/tab-gl/chyme/apps/api/internal/crypto"
	"github.com/tab-gl/chyme/apps/api/internal/oidc"
	"github.com/tab-gl/chyme/apps/api/internal/store"
)

// apiKeysStub is a minimal PostgREST for the api_keys and users tables. It
// captures the bodies it receives so tests can assert on what would be
// written.
type apiKeysStub struct {
	server *httptest.Server

	mu        sync.Mutex
	inserts   []map[string]any
	matches   map[string][]map[string]any
	// revokeReturnsRow controls whether a targeted PATCH answers with a row.
	revokeReturnsRow bool
}

func newAPIKeysStub(t *testing.T) *apiKeysStub {
	t.Helper()
	stub := &apiKeysStub{matches: map[string][]map[string]any{}, revokeReturnsRow: true}

	stub.server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch {
		case r.URL.Path == "/rest/v1/api_keys" && r.Method == http.MethodPost:
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			stub.mu.Lock()
			stub.inserts = append(stub.inserts, body)
			hash, _ := body["key_hash"].(string)
			row := map[string]any{
				"id":         "00000000-0000-0000-0000-0000000000a1",
				"user_id":    body["user_id"],
				"name":       body["name"],
				"prefix":     body["prefix"],
				"key_hash":   hash,
				"scopes":     body["scopes"],
				"is_revoked": false,
				"created_at": time.Now().UTC().Format(time.RFC3339Nano),
			}
			if _, ok := body["expires_at"]; ok {
				row["expires_at"] = body["expires_at"]
			}
			stub.matches[hash] = []map[string]any{row}
			stub.mu.Unlock()
			_ = json.NewEncoder(w).Encode([]map[string]any{row})

		case r.URL.Path == "/rest/v1/api_keys" && r.Method == http.MethodGet:
			query := r.URL.Query()
			if hashQuery := query.Get("key_hash"); strings.HasPrefix(hashQuery, "eq.") {
				hash := strings.TrimPrefix(hashQuery, "eq.")
				stub.mu.Lock()
				rows := stub.matches[hash]
				stub.mu.Unlock()
				if rows == nil {
					rows = []map[string]any{}
				}
				_ = json.NewEncoder(w).Encode(rows)
				return
			}
			userQuery := query.Get("user_id")
			stub.mu.Lock()
			var rows []map[string]any
			for _, matches := range stub.matches {
				for _, row := range matches {
					if userQuery == "" || userQuery == "eq."+fmt.Sprint(row["user_id"]) {
						rows = append(rows, row)
					}
				}
			}
			stub.mu.Unlock()
			if rows == nil {
				rows = []map[string]any{}
			}
			_ = json.NewEncoder(w).Encode(rows)

		case r.URL.Path == "/rest/v1/api_keys" && r.Method == http.MethodPatch:
			query := r.URL.Query()
			if !stub.revokeReturnsRow && query.Get("id") == "eq.foreign" {
				_ = json.NewEncoder(w).Encode([]map[string]any{})
				return
			}
			_ = json.NewEncoder(w).Encode([]map[string]any{{
				"id": query.Get("id"), "is_revoked": true,
			}})

		case r.URL.Path == "/rest/v1/users" && r.Method == http.MethodGet:
			_ = json.NewEncoder(w).Encode([]map[string]any{{
				"id": "user-1", "ace_id_sub": "ace-subject-1",
				"email": "person@example.com", "display_name": "Test Person",
				"created_at": time.Now().UTC().Format(time.RFC3339Nano),
				"updated_at": time.Now().UTC().Format(time.RFC3339Nano),
			}})

		default:
			http.Error(w, `{"message":"not found"}`, http.StatusNotFound)
		}
	}))
	t.Cleanup(stub.server.Close)
	return stub
}

func serviceKey(t *testing.T) []byte {
	t.Helper()
	key := make([]byte, crypto.KeySize)
	for i := range key {
		key[i] = byte(i + 7)
	}
	return key
}

func newAPIKeyTestServer(t *testing.T, stub *apiKeysStub) (*Server, *crypto.Keyring) {
	t.Helper()
	keyring, err := crypto.NewKeyring("v1", map[string][]byte{"v1": serviceKey(t)})
	if err != nil {
		t.Fatalf("NewKeyring() error = %v", err)
	}
	directory, err := store.New(store.Options{URL: stub.server.URL, ServiceRoleKey: "service-key"})
	if err != nil {
		t.Fatalf("store.New() error = %v", err)
	}
	server := New(testConfig(), Dependencies{
		Verifier:    &stubVerifier{identity: &oidc.Identity{Subject: "ace-subject-1"}},
		Directory:   &stubDirectory{user: &store.User{ID: "user-1", Subject: "ace-subject-1"}},
		Database:    directory,
		Keyring:     keyring,
		KeyResolver: auth.NewKeyResolver(keyring, directory),
	})
	return server, keyring
}

func doRequest(t *testing.T, server *Server, method, path, token string, body any) *httptest.ResponseRecorder {
	t.Helper()
	var reader io.Reader
	if body != nil {
		encoded, err := json.Marshal(body)
		if err != nil {
			t.Fatalf("marshal body: %v", err)
		}
		reader = bytes.NewReader(encoded)
	}
	recorder := httptest.NewRecorder()
	request := httptest.NewRequest(method, path, reader)
	if body != nil {
		request.Header.Set("Content-Type", "application/json")
	}
	if token != "" {
		request.Header.Set("Authorization", "Bearer "+token)
	}
	server.Handler().ServeHTTP(recorder, request)
	return recorder
}

func TestCreateAPIKeyIssuesOnceAndStoresOnlyTheHash(t *testing.T) {
	stub := newAPIKeysStub(t)
	server, keyring := newAPIKeyTestServer(t, stub)

	expires := time.Now().UTC().Add(24 * time.Hour).Format(time.RFC3339)
	recorder := doRequest(t, server, http.MethodPost, "/v1/apikeys", "ace-token", map[string]any{
		"name":       "ci",
		"scopes":     []string{"vault:read", "vault:read", " Tools "},
		"expires_at": expires,
	})

	if recorder.Code != http.StatusCreated {
		t.Fatalf("status = %d, want %d; body = %s", recorder.Code, http.StatusCreated, recorder.Body.String())
	}

	var response struct {
		APIKey struct {
			Prefix    string   `json:"prefix"`
			Name      string   `json:"name"`
			Scopes    []string `json:"scopes"`
			CreatedAt string   `json:"created_at"`
		} `json:"api_key"`
		Key string `json:"key"`
	}
	if err := json.Unmarshal(recorder.Body.Bytes(), &response); err != nil {
		t.Fatalf("decode body: %v", err)
	}
	if !strings.HasPrefix(response.Key, "chyme_live_") {
		t.Errorf("key %q lacks the chyme_live_ prefix", response.Key)
	}
	if strings.Contains(recorder.Body.String(), "key_hash") {
		t.Error("the issue response carries the hash; it must carry only the once-shown plaintext")
	}
	if len(response.APIKey.Scopes) != 2 || response.APIKey.Scopes[0] != "vault:read" || response.APIKey.Scopes[1] != "tools" {
		t.Errorf("scopes = %v, want [vault:read tools]", response.APIKey.Scopes)
	}

	stub.mu.Lock()
	defer stub.mu.Unlock()
	if len(stub.inserts) != 1 {
		t.Fatalf("inserts = %d, want 1", len(stub.inserts))
	}
	inserted := stub.inserts[0]
	if hash, _ := inserted["key_hash"].(string); hash == "" || hash == response.Key {
		t.Error("the stored key_hash is missing or equals the plaintext")
	} else {
		wantHash, err := keyring.DeveloperKeyHash(response.Key)
		if err != nil {
			t.Fatalf("DeveloperKeyHash() error = %v", err)
		}
		if hash != wantHash {
			t.Error("the stored key_hash does not match the issued plaintext")
		}
	}
	if prefix, _ := inserted["prefix"].(string); !strings.HasPrefix(response.Key, prefix) {
		t.Errorf("prefix %q is not a prefix of the issued key", prefix)
	}
}

func TestCreateAPIKeyRejectsBadInput(t *testing.T) {
	stub := newAPIKeysStub(t)
	server, _ := newAPIKeyTestServer(t, stub)

	for name, body := range map[string]map[string]any{
		"missing name": {"scopes": []string{}},
		"future expiry in the past": {
			"name":       "ci",
			"expires_at": time.Now().UTC().Add(-time.Hour).Format(time.RFC3339),
		},
		"bad timestamp": {"name": "ci", "expires_at": "not-a-time"},
		"too many scopes": {
			"name":   "ci",
			"scopes": make([]string, 17),
		},
	} {
		t.Run(name, func(t *testing.T) {
			recorder := doRequest(t, server, http.MethodPost, "/v1/apikeys", "ace-token", body)
			if recorder.Code != http.StatusBadRequest {
				t.Errorf("status = %d, want %d; body = %s", recorder.Code, http.StatusBadRequest, recorder.Body.String())
			}
		})
	}
}

func TestListAPIKeysNeverSerializesTheHash(t *testing.T) {
	stub := newAPIKeysStub(t)
	server, _ := newAPIKeyTestServer(t, stub)

	doRequest(t, server, http.MethodPost, "/v1/apikeys", "ace-token", map[string]any{"name": "ci"})

	recorder := doRequest(t, server, http.MethodGet, "/v1/apikeys", "ace-token", nil)
	if recorder.Code != http.StatusOK {
		t.Fatalf("status = %d, want %d", recorder.Code, http.StatusOK)
	}
	if strings.Contains(recorder.Body.String(), "key_hash") {
		t.Error("the list response carries the hash")
	}
	if !strings.Contains(recorder.Body.String(), "chyme_live_") {
		t.Error("the list response carries no keys")
	}
}

func TestDeleteAPIKeyAnswersNotFoundForAnotherDeveloper(t *testing.T) {
	stub := newAPIKeysStub(t)
	stub.revokeReturnsRow = false // PATCH returns no row, as it does for a foreign id
	server, _ := newAPIKeyTestServer(t, stub)

	recorder := doRequest(t, server, http.MethodDelete, "/v1/apikeys/foreign", "ace-token", nil)
	if recorder.Code != http.StatusNotFound {
		t.Fatalf("status = %d, want %d; body = %s", recorder.Code, http.StatusNotFound, recorder.Body.String())
	}
	if !strings.Contains(recorder.Body.String(), "api_key_not_found") {
		t.Errorf("body = %s, want api_key_not_found", recorder.Body.String())
	}
}

func TestDeleteAPIKeyRevokes(t *testing.T) {
	stub := newAPIKeysStub(t)
	server, _ := newAPIKeyTestServer(t, stub)

	recorder := doRequest(t, server, http.MethodDelete, "/v1/apikeys/00000000-0000-0000-0000-0000000000a1", "ace-token", nil)
	if recorder.Code != http.StatusOK {
		t.Fatalf("status = %d, want %d; body = %s", recorder.Code, http.StatusOK, recorder.Body.String())
	}
	if !strings.Contains(recorder.Body.String(), `"revoked":true`) {
		t.Errorf("body = %s, want revoked true", recorder.Body.String())
	}
}

func TestDeveloperKeyAuthenticatesAProtectedRoute(t *testing.T) {
	stub := newAPIKeysStub(t)
	server, _ := newAPIKeyTestServer(t, stub)

	issued := doRequest(t, server, http.MethodPost, "/v1/apikeys", "ace-token", map[string]any{"name": "ci"})
	var created struct {
		Key string `json:"key"`
	}
	if err := json.Unmarshal(issued.Body.Bytes(), &created); err != nil {
		t.Fatalf("decode issue body: %v", err)
	}

	// The developer key opens the same routes an Ace ID token opens.
	recorder := doRequest(t, server, http.MethodGet, "/v1/me", created.Key, nil)
	if recorder.Code != http.StatusOK {
		t.Fatalf("status = %d, want %d; body = %s", recorder.Code, http.StatusOK, recorder.Body.String())
	}
	if !strings.Contains(recorder.Body.String(), "user-1") {
		t.Errorf("body = %s, want the owner's account", recorder.Body.String())
	}

	// A corrupted key does not.
	recorder = doRequest(t, server, http.MethodGet, "/v1/me", created.Key+"00", nil)
	if recorder.Code != http.StatusUnauthorized {
		t.Fatalf("status = %d, want %d for a corrupted key", recorder.Code, http.StatusUnauthorized)
	}
}

