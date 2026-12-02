package store

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"time"
)

// APIKeyColumns are the columns every API key query selects. The key hash is
// never part of the result.
const APIKeyColumns = "id,user_id,name,prefix,scopes,is_revoked,last_used_at,expires_at,created_at"

// APIKey is a Chyme developer key, keyed by the HMAC of its plaintext.
type APIKey struct {
	// ID is the Chyme identifier of the key.
	ID string
	// UserID is the owner of the key. It never serializes to a response.
	UserID string
	// Name is the developer-chosen label of the key.
	Name string
	// Prefix is the visible head of the key ("chyme_live_" plus hex).
	Prefix string
	// Scopes are the actions the key may take. An empty list grants all.
	Scopes []string
	// IsRevoked reports whether the key can no longer authenticate.
	IsRevoked bool
	// LastUsedAt is when the key last authenticated a request, if ever.
	LastUsedAt *time.Time
	// ExpiresAt is when the key stops working, or nil for never.
	ExpiresAt *time.Time
	// CreatedAt is when the key was issued.
	CreatedAt time.Time
}

// APIKeyInsert carries one issue request.
type APIKeyInsert struct {
	// Name is the developer-chosen label of the key.
	Name string
	// Prefix is the visible head of the plaintext key.
	Prefix string
	// KeyHash is the HMAC-SHA256 of the plaintext key.
	KeyHash string
	// Scopes are the actions the key may take. Nil stores an empty list.
	Scopes []string
	// ExpiresAt is when the key stops working. Nil stores no expiry.
	ExpiresAt *time.Time
}

func (s *Supabase) ListAPIKeys(ctx context.Context, userID string) ([]APIKey, error) {
	if strings.TrimSpace(userID) == "" {
		return nil, fmt.Errorf("chyme: an owner is required to list keys")
	}
	query := url.Values{}
	query.Set("user_id", "eq."+userID)
	query.Set("select", APIKeyColumns)
	query.Set("order", "created_at.desc")

	rows, err := s.request(ctx, http.MethodGet, "/rest/v1/api_keys?"+query.Encode(), nil, nil)
	if err != nil {
		return nil, err
	}
	keys := make([]APIKey, 0, len(rows))
	for _, row := range rows {
		key, err := parseAPIKey(row)
		if err != nil {
			return nil, err
		}
		keys = append(keys, *key)
	}
	return keys, nil
}

// InsertAPIKey issues a key for one user. A uniqueness conflict on the
// visible prefix is reported as ErrConflict.
func (s *Supabase) InsertAPIKey(ctx context.Context, userID string, input APIKeyInsert) (*APIKey, error) {
	if strings.TrimSpace(userID) == "" || strings.TrimSpace(input.Name) == "" {
		return nil, fmt.Errorf("chyme: an owner and a name are required to issue a key")
	}
	payload := map[string]any{
		"user_id":  userID,
		"name":     input.Name,
		"prefix":   input.Prefix,
		"key_hash": input.KeyHash,
		"scopes":   input.Scopes,
	}
	if payload["scopes"] == nil {
		payload["scopes"] = []string{}
	}
	if input.ExpiresAt != nil {
		payload["expires_at"] = input.ExpiresAt.UTC().Format(time.RFC3339Nano)
	}
	body, err := json.Marshal(payload)
	if err != nil {
		return nil, fmt.Errorf("chyme: the key payload could not be encoded: %w", err)
	}

	rows, err := s.request(ctx, http.MethodPost, "/rest/v1/api_keys",
		map[string]string{"Prefer": "return=representation"}, body)
	if err != nil {
		return nil, err
	}
	if len(rows) == 0 {
		return nil, fmt.Errorf("%w: the key was not stored", ErrUnavailable)
	}
	return parseAPIKey(rows[0])
}

// RevokeAPIKey revokes one key of one user. A key of another developer is
// reported as ErrNotFound, exactly like one that does not exist, so the
// route cannot be used to probe other accounts.
func (s *Supabase) RevokeAPIKey(ctx context.Context, userID, keyID string) error {
	if strings.TrimSpace(userID) == "" || strings.TrimSpace(keyID) == "" {
		return ErrNotFound
	}
	body, err := json.Marshal(map[string]any{"is_revoked": true})
	if err != nil {
		return fmt.Errorf("chyme: the key update could not be encoded: %w", err)
	}
	query := url.Values{}
	query.Set("user_id", "eq."+userID)
	query.Set("id", "eq."+keyID)

	rows, err := s.request(ctx, http.MethodPatch, "/rest/v1/api_keys?"+query.Encode(),
		map[string]string{"Prefer": "return=representation"}, body)
	if err != nil {
		return err
	}
	if len(rows) == 0 {
		return ErrNotFound
	}
	return nil
}

// APIKeyByHash finds one key by the hash of the plaintext. It bypasses the
// owner scoping on purpose: a presented key must resolve before its owner is
// known, and the hash is not guessable.
func (s *Supabase) APIKeyByHash(ctx context.Context, keyHash string) (*APIKey, error) {
	if strings.TrimSpace(keyHash) == "" {
		return nil, ErrNotFound
	}
	query := url.Values{}
	query.Set("key_hash", "eq."+keyHash)
	query.Set("select", APIKeyColumns)
	query.Set("limit", "1")

	rows, err := s.request(ctx, http.MethodGet, "/rest/v1/api_keys?"+query.Encode(), nil, nil)
	if err != nil {
		return nil, err
	}
	if len(rows) == 0 {
		return nil, ErrNotFound
	}
	return parseAPIKey(rows[0])
}

// UserByID returns one Chyme user by their identifier.
func (s *Supabase) UserByID(ctx context.Context, userID string) (*User, error) {
	if strings.TrimSpace(userID) == "" {
		return nil, fmt.Errorf("chyme: an identifier is required to identify a user")
	}
	query := url.Values{}
	query.Set("id", "eq."+userID)
	query.Set("select", "id,ace_id_sub,email,display_name,avatar_url,created_at,updated_at")
	query.Set("limit", "1")

	rows, err := s.request(ctx, http.MethodGet, "/rest/v1/users?"+query.Encode(), nil, nil)
	if err != nil {
		return nil, err
	}
	if len(rows) == 0 {
		return nil, ErrNotFound
	}
	return parseUser(rows[0])
}

// TouchAPIKeyLastUsed records that the key authenticated a request.
// Bookkeeping is best effort and never fails the request it rides on.
func (s *Supabase) TouchAPIKeyLastUsed(ctx context.Context, keyID string, at time.Time) error {
	if strings.TrimSpace(keyID) == "" {
		return nil
	}
	body, err := json.Marshal(map[string]any{"last_used_at": at.UTC().Format(time.RFC3339Nano)})
	if err != nil {
		return err
	}
	query := url.Values{}
	query.Set("id", "eq."+keyID)
	_, err = s.request(ctx, http.MethodPatch, "/rest/v1/api_keys?"+query.Encode(), nil, body)
	return err
}

// parseAPIKey maps a database row to an APIKey. The key hash is never part
// of the result.
func parseAPIKey(row map[string]any) (*APIKey, error) {
	key := &APIKey{}
	key.ID, _ = row["id"].(string)
	key.UserID, _ = row["user_id"].(string)
	key.Name, _ = row["name"].(string)
	key.Prefix, _ = row["prefix"].(string)
	if raw, ok := row["scopes"].([]any); ok {
		scopes := make([]string, 0, len(raw))
		for _, entry := range raw {
			if scope, ok := entry.(string); ok {
				scopes = append(scopes, scope)
			}
		}
		key.Scopes = scopes
	} else {
		key.Scopes = []string{}
	}
	key.IsRevoked, _ = row["is_revoked"].(bool)

	parseStamp := func(value any) *time.Time {
		raw, ok := value.(string)
		if !ok || raw == "" {
			return nil
		}
		parsed, err := time.Parse(time.RFC3339Nano, raw)
		if err != nil {
			return nil
		}
		utc := parsed.UTC()
		return &utc
	}
	key.LastUsedAt = parseStamp(row["last_used_at"])
	key.ExpiresAt = parseStamp(row["expires_at"])
	if created := parseStamp(row["created_at"]); created != nil {
		key.CreatedAt = *created
	}

	if key.ID == "" || key.UserID == "" || key.Name == "" || key.Prefix == "" {
		return nil, fmt.Errorf("%w: the API key row is incomplete", ErrUnavailable)
	}
	return key, nil
}
