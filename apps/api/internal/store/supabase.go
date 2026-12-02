// Package store persists Chyme's application data in Supabase.
//
// The browser never talks to Supabase directly. The Go API is the only
// writer, it uses the service role, and Row Level Security is enabled on
// every table with no client-facing policy — so a leaked browser key cannot
// read another user's rows.
//
// Only the service role key is used here. It never leaves the API process and
// is never written to a log.
package store

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
)

// ErrNotFound is returned when a row does not exist.
var ErrNotFound = errors.New("chyme: record not found")

// ErrUnavailable is returned when Supabase cannot be reached.
var ErrUnavailable = errors.New("chyme: database is unavailable")

// ErrConflict is returned when a write breaks a uniqueness rule.
var ErrConflict = errors.New("chyme: the record already exists")

// User is a Chyme user, keyed by the Ace ID subject.
type User struct {
	// ID is the Chyme identifier of the user.
	ID string `json:"id"`
	// Subject is the Ace ID `sub` claim that identifies the person.
	Subject string `json:"ace_id_sub"`
	// Email is the account email, when Ace ID released it.
	Email string `json:"email"`
	// DisplayName is the human readable name, when Ace ID released it.
	DisplayName string `json:"display_name"`
	// AvatarURL is the avatar URL, when Ace ID released it.
	AvatarURL string `json:"avatar_url"`
	// CreatedAt is when the account was first seen.
	CreatedAt time.Time `json:"created_at"`
	// UpdatedAt is when the profile was last refreshed.
	UpdatedAt time.Time `json:"updated_at"`
}

// Supabase is a small PostgREST client for the Chyme tables.
//
// It performs one operation at a time and keeps the request surface small on
// purpose: the API is the only caller, so there is no need for a query
// builder or an ORM.
type Supabase struct {
	baseURL    string
	serviceKey string
	http       *http.Client
}

// Options configures a Supabase client.
type Options struct {
	// URL is the project REST endpoint, for example
	// https://<project-ref>.supabase.co.
	URL string
	// ServiceRoleKey is the server-only key. It is never sent to a browser.
	ServiceRoleKey string
	// HTTPClient performs the requests. A client with a timeout is created
	// when this is nil.
	HTTPClient *http.Client
}

// New builds a Supabase client.
//func New(options Options) (*Supabase, error) {
	baseURL := strings.TrimRight(strings.TrimSpace(options.URL), "/")
	if baseURL == "" {
		return nil, fmt.Errorf("chyme: a Supabase URL is required")
	}
	parsed, err := url.Parse(baseURL)
	if err != nil || parsed.Host == "" {
		return nil, fmt.Errorf("chyme: the Supabase URL is not a valid URL")
	}
	if parsed.Scheme != "https" && parsed.Scheme != "http" {
		return nil, fmt.Errorf("chyme: the Supabase URL must use http or https")
	}
	if strings.TrimSpace(options.ServiceRoleKey) == "" {
		return nil, fmt.Errorf("chyme: a Supabase service role key is required")
	}

	client := options.HTTPClient
	if client == nil {
		client = &http.Client{Timeout: 10 * time.Second}
	}

	return &Supabase{
		baseURL:    baseURL,
		serviceKey: options.ServiceRoleKey,
		http:       client,
	}, nil
}

// Probe performs a read-only ping of the PostgREST endpoint and fails on any
// error. It exists for the readiness probe: a deployment whose database is
// configured but unreachable is not ready to serve, however healthy the
// process happens to be.
func (s *Supabase) Probe(ctx context.Context) error {
	_, err := s.request(ctx, http.MethodGet, "/rest/v1/users?select=id&limit=1", nil, nil)
	return err
}

// EnsureUser returns the Chyme user for an Ace ID subject, creating it on
// first sight.
//
// The subject is the only key. Email and display name are presentation data
// that Ace ID may change or withhold, so they are refreshed on every call and
// never used for identification.
func (s *Supabase) EnsureUser(ctx context.Context, subject, email, displayName, avatarURL string) (*User, error) {
	if strings.TrimSpace(subject) == "" {
		return nil, fmt.Errorf("chyme: a subject is required to identify a user")
	}

	payload := map[string]any{
		"ace_id_sub": subject,
		"updated_at": time.Now().UTC().Format(time.RFC3339Nano),
	}
	if email != "" {
		payload["email"] = email
	}
	if displayName != "" {
		payload["display_name"] = displayName
	}
	if avatarURL != "" {
		payload["avatar_url"] = avatarURL
	}

	body, err := json.Marshal(payload)
	if err != nil {
		return nil, fmt.Errorf("chyme: the user payload could not be encoded: %w", err)
	}

	rows, err := s.request(ctx, http.MethodPost, "/rest/v1/users?on_conflict=ace_id_sub",
		map[string]string{"Prefer": "resolution=merge-duplicates,return=representation"}, body)
	if err != nil {
		return nil, err
	}
	if len(rows) == 0 {
		return nil, ErrNotFound
	}
	return parseUser(rows[0])
}

// UserBySubject returns the Chyme user for an Ace ID subject.
func (s *Supabase) UserBySubject(ctx context.Context, subject string) (*User, error) {
	if strings.TrimSpace(subject) == "" {
		return nil, fmt.Errorf("chyme: a subject is required to identify a user")
	}

	query := url.Values{}
	query.Set("ace_id_sub", "eq."+subject)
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

// request performs a PostgREST request and decodes the returned rows.
//
// Errors from Supabase never carry the service role key, and the response
// body is bounded so a misbehaving endpoint cannot exhaust memory.
func (s *Supabase) request(ctx context.Context, method, path string, headers map[string]string, body []byte) ([]map[string]any, error) {
	endpoint := s.baseURL + path

	var reader io.Reader
	if body != nil {
		reader = bytes.NewReader(body)
	}

	request, err := http.NewRequestWithContext(ctx, method, endpoint, reader)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrUnavailable, err)
	}
	request.Header.Set("apikey", s.serviceKey)
	request.Header.Set("Authorization", "Bearer "+s.serviceKey)
	request.Header.Set("Accept", "application/json")
	if body != nil {
		request.Header.Set("Content-Type", "application/json")
	}
	for name, value := range headers {
		request.Header.Set(name, value)
	}

	response, err := s.http.Do(request)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrUnavailable, err)
	}
	defer func() {
		_, _ = io.Copy(io.Discard, io.LimitReader(response.Body, 1<<20))
		_ = response.Body.Close()
	}()

	payload, err := io.ReadAll(io.LimitReader(response.Body, 1<<20))
	if err != nil {
		return nil, fmt.Errorf("%w: the response could not be read", ErrUnavailable)
	}

	if response.StatusCode == http.StatusConflict {
		return nil, fmt.Errorf("%w: the record already exists", ErrConflict)
	}
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		return nil, fmt.Errorf("%w: the database responded with status %d", ErrUnavailable, response.StatusCode)
	}
	if len(bytes.TrimSpace(payload)) == 0 {
		return nil, nil
	}

	var rows []map[string]any
	if err := json.Unmarshal(payload, &rows); err == nil {
		return rows, nil
	}

	var single map[string]any
	if err := json.Unmarshal(payload, &single); err != nil {
		return nil, fmt.Errorf("%w: the response was not valid JSON", ErrUnavailable)
	}
	return []map[string]any{single}, nil
}

// parseUser maps a database row to a User.
func parseUser(row map[string]any) (*User, error) {
	user := &User{}
	user.ID, _ = row["id"].(string)
	user.Subject, _ = row["ace_id_sub"].(string)
	user.Email, _ = row["email"].(string)
	user.DisplayName, _ = row["display_name"].(string)
	user.AvatarURL, _ = row["avatar_url"].(string)
	if created, ok := row["created_at"].(string); ok {
		if parsed, err := time.Parse(time.RFC3339Nano, created); err == nil {
			user.CreatedAt = parsed.UTC()
		}
	}
	if updated, ok := row["updated_at"].(string); ok {
		if parsed, err := time.Parse(time.RFC3339Nano, updated); err == nil {
			user.UpdatedAt = parsed.UTC()
		}
	}
	if user.ID == "" || user.Subject == "" {
		return nil, fmt.Errorf("%w: the user row is incomplete", ErrUnavailable)
	}
	return user, nil
}

// CredentialColumns are the columns of a provider credential row.
const CredentialColumns = "id,user_id,provider,label,ciphertext,wrapped_dek,nonce,key_version,fingerprint,status,last_verified_at,last_error,created_at,updated_at"

// ListCredentialRows returns the provider credential rows of one user.
//
// The owner is part of the filter, so a row belonging to another developer
// is never returned.
func (s *Supabase) ListCredentialRows(ctx context.Context, userID string) ([]map[string]any, error) {
	if strings.TrimSpace(userID) == "" {
		return nil, fmt.Errorf("chyme: an owner is required")
	}
	query := url.Values{}
	query.Set("user_id", "eq."+userID)
	query.Set("select", CredentialColumns)
	query.Set("order", "created_at.asc")

	return s.request(ctx, http.MethodGet, "/rest/v1/provider_credentials?"+query.Encode(), nil, nil)
}

// CredentialRow returns one provider credential row of one user.
//
// It returns nil when there is no such row for this owner.
func (s *Supabase) CredentialRow(ctx context.Context, userID, id string) (map[string]any, error) {
	if strings.TrimSpace(userID) == "" || strings.TrimSpace(id) == "" {
		return nil, nil
	}
	query := url.Values{}
	query.Set("user_id", "eq."+userID)
	query.Set("id", "eq."+id)
	query.Set("select", CredentialColumns)
	query.Set("limit", "1")

	rows, err := s.request(ctx, http.MethodGet, "/rest/v1/provider_credentials?"+query.Encode(), nil, nil)
	if err != nil {
		return nil, err
	}
	if len(rows) == 0 {
		return nil, nil
	}
	return rows[0], nil
}

// InsertCredentialRow stores a provider credential row.
//
// A uniqueness conflict is reported as ErrConflict, so the caller can tell a
// duplicate apart from a database that cannot be reached.
func (s *Supabase) InsertCredentialRow(ctx context.Context, row map[string]any) (map[string]any, error) {
	body, err := json.Marshal(row)
	if err != nil {
		return nil, fmt.Errorf("chyme: the credential payload could not be encoded: %w", err)
	}

	rows, err := s.request(ctx, http.MethodPost,
		"/rest/v1/provider_credentials?on_conflict=user_id,provider,label",
		map[string]string{"Prefer": "resolution=ignore-duplicates,return=representation"}, body)
	if err != nil {
		return nil, err
	}
	if len(rows) == 0 {
		return nil, fmt.Errorf("%w: the credential was not stored", ErrUnavailable)
	}
	return rows[0], nil
}

// DeleteCredentialRow removes one provider credential row of one user.
func (s *Supabase) DeleteCredentialRow(ctx context.Context, userID, id string) error {
	if strings.TrimSpace(userID) == "" || strings.TrimSpace(id) == "" {
		return ErrNotFound
	}
	query := url.Values{}
	query.Set("user_id", "eq."+userID)
	query.Set("id", "eq."+id)

	_, err := s.request(ctx, http.MethodDelete, "/rest/v1/provider_credentials?"+query.Encode(), nil, nil)
	return err
}

// UpdateCredentialRow changes one provider credential row of one user.
func (s *Supabase) UpdateCredentialRow(ctx context.Context, userID, id string, changes map[string]any) error {
	if strings.TrimSpace(userID) == "" || strings.TrimSpace(id) == "" {
		return ErrNotFound
	}
	body, err := json.Marshal(changes)
	if err != nil {
		return fmt.Errorf("chyme: the credential update could not be encoded: %w", err)
	}
	query := url.Values{}
	query.Set("user_id", "eq."+userID)
	query.Set("id", "eq."+id)

	_, err = s.request(ctx, http.MethodPatch, "/rest/v1/provider_credentials?"+query.Encode(), nil, body)
	return err
}
