package httpserver

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/tab-gl/chyme/apps/api/internal/auth"
	"github.com/tab-gl/chyme/apps/api/internal/platform/httpx"
	"github.com/tab-gl/chyme/apps/api/internal/store"
)

const (
	apiKeyPrefix       = "chyme_live_"
	apiKeyEntropyBytes = 24
	apiKeyNameMax      = 120
	apiKeyScopesMax    = 16
	apiKeyScopeMax     = 64
)

// apiKeyView is the wire shape of a developer key. It never carries the
// plaintext or the hash: the plaintext appears exactly once, at issue.
type apiKeyView struct {
	ID         string   `json:"id"`
	Name       string   `json:"name"`
	Prefix     string   `json:"prefix"`
	Scopes     []string `json:"scopes"`
	IsRevoked  bool     `json:"is_revoked"`
	LastUsedAt string   `json:"last_used_at,omitempty"`
	ExpiresAt  string   `json:"expires_at,omitempty"`
	CreatedAt  string   `json:"created_at"`
}

func apiKeyViewOf(key store.APIKey) apiKeyView {
	view := apiKeyView{
		ID:        key.ID,
		Name:      key.Name,
		Prefix:    key.Prefix,
		Scopes:    key.Scopes,
		IsRevoked: key.IsRevoked,
		CreatedAt: key.CreatedAt.UTC().Format(time.RFC3339Nano),
	}
	if key.Scopes == nil {
		view.Scopes = []string{}
	}
	if key.LastUsedAt != nil {
		view.LastUsedAt = key.LastUsedAt.UTC().Format(time.RFC3339Nano)
	}
	if key.ExpiresAt != nil {
		view.ExpiresAt = key.ExpiresAt.UTC().Format(time.RFC3339Nano)
	}
	return view
}

// handleListAPIKeys answers with the caller's developer keys, newest first.
func (s *Server) handleListAPIKeys(w http.ResponseWriter, r *http.Request) {
	principal, ok := auth.PrincipalFrom(r.Context())
	if !ok || principal.User == nil {
		httpx.WriteError(w, r, http.StatusUnauthorized, "missing_token",
			"This request needs an Ace ID access token.")
		return
	}
	if s.deps.Database == nil {
		httpx.WriteError(w, r, http.StatusServiceUnavailable, "database_unavailable",
			"The database is not configured on this deployment.")
		return
	}

	keys, err := s.deps.Database.ListAPIKeys(r.Context(), principal.UserID())
	if err != nil {
		httpx.WriteError(w, r, http.StatusBadGateway, "database_failed",
			"The keys could not be listed.")
		return
	}

	views := make([]apiKeyView, 0, len(keys))
	for _, key := range keys {
		views = append(views, apiKeyViewOf(key))
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"api_keys": views})
}

type apiKeyCreateRequest struct {
	Name      string `json:"name"`
	Scopes    []string `json:"scopes"`
	ExpiresAt string `json:"expires_at"`
}

// handleCreateAPIKey issues a developer key.
//
// The plaintext is 24 random bytes, hex-encoded behind the "chyme_live_"
// prefix. It is returned exactly once, in this response; Chyme stores only
// the HMAC-SHA256 under the deployment's key-encryption key.
func (s *Server) handleCreateAPIKey(w http.ResponseWriter, r *http.Request) {
	principal, ok := auth.PrincipalFrom(r.Context())
	if !ok || principal.User == nil {
		httpx.WriteError(w, r, http.StatusUnauthorized, "missing_token",
			"This request needs an Ace ID access token.")
		return
	}
	if s.deps.Database == nil {
		httpx.WriteError(w, r, http.StatusServiceUnavailable, "database_unavailable",
			"The database is not configured on this deployment.")
		return
	}
	if s.deps.Keyring == nil {
		httpx.WriteError(w, r, http.StatusServiceUnavailable, "encryption_unavailable",
			"The developer keys are not configured on this deployment.")
		return
	}

	body, err := io.ReadAll(io.LimitReader(r.Body, 64<<10))
	if err != nil {
		httpx.WriteError(w, r, http.StatusBadRequest, "invalid_request",
			"The request body could not be read.")
		return
	}
	var payload apiKeyCreateRequest
	if err := json.Unmarshal(body, &payload); err != nil {
		httpx.WriteError(w, r, http.StatusBadRequest, "invalid_request",
			"The request body is not valid JSON.")
		return
	}

	name := strings.TrimSpace(payload.Name)
	if name == "" {
		httpx.WriteError(w, r, http.StatusBadRequest, "invalid_request",
			"A key needs a name.")
		return
	}
	if len(name) > apiKeyNameMax {
		httpx.WriteError(w, r, http.StatusBadRequest, "invalid_request",
			"A key name can be at most 120 characters.")
		return
	}

	scopes, ok := normalizeAPIKeyScopes(payload.Scopes)
	if !ok {
		httpx.WriteError(w, r, http.StatusBadRequest, "invalid_request",
			"Scopes can be at most 16 entries of 64 characters each.")
		return
	}

	var expiresAt *time.Time
	if raw := strings.TrimSpace(payload.ExpiresAt); raw != "" {
		parsed, err := time.Parse(time.RFC3339Nano, raw)
		if err != nil {
			httpx.WriteError(w, r, http.StatusBadRequest, "invalid_request",
				"expires_at must be an RFC 3339 timestamp.")
			return
		}
		if !parsed.UTC().After(time.Now().UTC()) {
			httpx.WriteError(w, r, http.StatusBadRequest, "invalid_request",
				"expires_at must be in the future.")
			return
		}
		utc := parsed.UTC()
		expiresAt = &utc
	}

	secret := make([]byte, apiKeyEntropyBytes)
	if _, err := rand.Read(secret); err != nil {
		httpx.WriteError(w, r, http.StatusInternalServerError, "invalid_request",
			"The key could not be generated.")
		return
	}
	key := apiKeyPrefix + hex.EncodeToString(secret)
	// The visible prefix doubles as a uniqueness marker, so it carries
	// ~52 bits of entropy: short enough to recognise at a glance, long
	// enough that the unique constraint on it never collides in practice.
	prefix := key
	if len(prefix) > 24 {
		prefix = prefix[:24]
	}

	keyHash, err := s.deps.Keyring.DeveloperKeyHash(key)
	if err != nil {
		httpx.WriteError(w, r, http.StatusServiceUnavailable, "encryption_unavailable",
			"The developer keys are not configured on this deployment.")
		return
	}

	stored, err := s.deps.Database.InsertAPIKey(r.Context(), principal.UserID(), store.APIKeyInsert{
		Name:      name,
		Prefix:    prefix,
		KeyHash:   keyHash,
		Scopes:    scopes,
		ExpiresAt: expiresAt,
	})
	if err != nil {
		httpx.WriteError(w, r, http.StatusBadGateway, "database_failed",
			"The key could not be stored.")
		return
	}

	httpx.WriteJSON(w, http.StatusCreated, map[string]any{
		"api_key": apiKeyViewOf(*stored),
		"key":     key,
	})
}

// handleDeleteAPIKey revokes one developer key of the caller.
func (s *Server) handleDeleteAPIKey(w http.ResponseWriter, r *http.Request) {
	principal, ok := auth.PrincipalFrom(r.Context())
	if !ok || principal.User == nil {
		httpx.WriteError(w, r, http.StatusUnauthorized, "missing_token",
			"This request needs an Ace ID access token.")
		return
	}
	if s.deps.Database == nil {
		httpx.WriteError(w, r, http.StatusServiceUnavailable, "database_unavailable",
			"The database is not configured on this deployment.")
		return
	}

	id := strings.TrimSpace(chi.URLParam(r, "id"))
	if id == "" {
		httpx.WriteError(w, r, http.StatusBadRequest, "invalid_request",
			"Which key should be revoked?")
		return
	}

	if err := s.deps.Database.RevokeAPIKey(r.Context(), principal.UserID(), id); err != nil {
		if errors.Is(err, store.ErrNotFound) {
			httpx.WriteError(w, r, http.StatusNotFound, "api_key_not_found",
				"That key does not exist, or it is not yours.")
			return
		}
		httpx.WriteError(w, r, http.StatusBadGateway, "database_failed",
			"The key could not be revoked.")
		return
	}

	httpx.WriteJSON(w, http.StatusOK, map[string]any{"revoked": true})
}

// normalizeAPIKeyScopes lowercases, trims and deduplicates the scope list.
// Nil is a valid, empty list; anything beyond the bounds is rejected.
func normalizeAPIKeyScopes(scopes []string) ([]string, bool) {
	if scopes == nil {
		return []string{}, true
	}
	if len(scopes) > apiKeyScopesMax {
		return nil, false
	}
	seen := make(map[string]struct{}, len(scopes))
	normalized := make([]string, 0, len(scopes))
	for _, raw := range scopes {
		scope := strings.ToLower(strings.TrimSpace(raw))
		if scope == "" {
			continue
		}
		if len(scope) > apiKeyScopeMax {
			return nil, false
		}
		if _, duplicate := seen[scope]; duplicate {
			continue
		}
		seen[scope] = struct{}{}
		normalized = append(normalized, scope)
	}
	return normalized, true
}
