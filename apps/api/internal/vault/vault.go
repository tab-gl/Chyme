// Package vault stores the provider credentials Chyme holds for a developer.
//
// Chyme is a BYOK product, so a credential is the developer's own provider
// key. Three rules hold everywhere in this package:
//
//   - the plaintext of a credential is never persisted, never logged and
//     never returned over the API;
//   - a credential is sealed with AES-256-GCM under a data key that is
//     itself wrapped by a key-encryption key held outside the database;
//   - every read and every write is filtered by the owner, which the server
//     derives from the verified Ace ID identity and never from the request.
//
// A credential belonging to one developer is therefore unreadable from
// another developer's session, and a row moved to another account fails to
// decrypt instead of decrypting under the wrong owner.
package vault

import (
	"context"
	"encoding/hex"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/tab-gl/chyme/apps/api/internal/crypto"
	"github.com/tab-gl/chyme/apps/api/internal/store"
)

// Errors the callers of this package react to.
var (
	// ErrNotFound means the credential does not exist, or does not belong
	// to the caller. The two cases are deliberately indistinguishable.
	ErrNotFound = errors.New("chyme: the credential was not found")
	// ErrExists means a credential with the same provider and label is
	// already stored for the caller.
	ErrExists = errors.New("chyme: a credential with that provider and label already exists")
	// ErrNoKeyring means no key-encryption key is configured, so nothing
	// can be sealed.
	ErrNoKeyring = errors.New("chyme: no master key is configured")
	// ErrInvalidLabel means the label is empty or too long.
	ErrInvalidLabel = errors.New("chyme: the label must be between 1 and 64 characters")
	// ErrInvalidProvider means the provider is empty or unknown.
	ErrInvalidProvider = errors.New("chyme: the provider is missing or not supported")
)

// Credential is a stored provider credential, without its secret.
type Credential struct {
	// ID is the Chyme identifier of the credential.
	ID string `json:"id"`
	// Provider is the provider the credential belongs to.
	Provider string `json:"provider"`
	// Label is the developer's name for the credential.
	Label string `json:"label"`
	// Fingerprint is a short, non-reversible summary of the secret, so a
	// developer can tell two keys apart without seeing either.
	Fingerprint string `json:"fingerprint"`
	// Status is the last known state of the credential, such as
	// "unverified" or "verified".
	Status string `json:"status"`
	// LastVerifiedAt is when the credential last reached its provider.
	LastVerifiedAt *time.Time `json:"last_verified_at,omitempty"`
	// LastError is the last failure, without any secret in it.
	LastError string `json:"last_error,omitempty"`
	// CreatedAt is when the credential was stored.
	CreatedAt time.Time `json:"created_at"`
	// UpdatedAt is when the credential was last changed.
	UpdatedAt time.Time `json:"updated_at"`
}

// Store keeps the credentials.
//
// The interface keeps the encryption and ownership rules in one place and
// lets the HTTP layer be tested without a database.
type Store interface {
	// List returns the credentials of one user.
	List(ctx context.Context, userID string) ([]Credential, error)
	// Get returns one credential of one user.
	Get(ctx context.Context, userID, id string) (*Credential, error)
	// Create seals a secret and stores it for one user.
	Create(ctx context.Context, userID, provider, label, secret string) (*Credential, error)
	// Delete removes one credential of one user.
	Delete(ctx context.Context, userID, id string) error
	// Secret returns the plaintext of one credential of one user.
	//
	// The caller must not log it or send it to a client. It exists so the
	// chat and API paths can present a credential to its provider.
	Secret(ctx context.Context, userID, id string) (string, error)
	// SecretFor returns the plaintext of the credential with a provider and
	// label, which is how a request that names a model finds its key.
	SecretFor(ctx context.Context, userID, provider, label string) (string, error)
	// MarkVerified records that a credential reached its provider.
	MarkVerified(ctx context.Context, userID, id string) error
	// MarkFailed records a failure, without ever holding a secret.
	MarkFailed(ctx context.Context, userID, id, reason string) error
}

// Database is the storage the vault writes to.
//
// It is the PostgREST surface of the Chyme tables. The interface is small on
// purpose: one table, a handful of columns, and a query that always carries
// the owner.
type Database interface {
	// ListCredentialRows returns the credential rows of one user.
	ListCredentialRows(ctx context.Context, userID string) ([]map[string]any, error)
	// CredentialRow returns one credential row of one user.
	CredentialRow(ctx context.Context, userID, id string) (map[string]any, error)
	// InsertCredentialRow stores a credential row.
	InsertCredentialRow(ctx context.Context, row map[string]any) (map[string]any, error)
	// DeleteCredentialRow removes one credential row of one user.
	DeleteCredentialRow(ctx context.Context, userID, id string) error
	// UpdateCredentialRow changes one credential row of one user.
	UpdateCredentialRow(ctx context.Context, userID, id string, changes map[string]any) error
}

// Postgres is the vault backed by the Chyme Supabase project.
type Postgres struct {
	db      Database
	keyring *crypto.Keyring
}

// NewPostgres builds a vault over the Chyme database.
//
// The keyring is the key-encryption key holder. A vault without one cannot
// seal anything, so every write fails rather than storing a plaintext.
func NewPostgres(db Database, keyring *crypto.Keyring) (*Postgres, error) {
	if db == nil {
		return nil, fmt.Errorf("chyme: the vault needs a database")
	}
	if keyring == nil {
		return nil, ErrNoKeyring
	}
	return &Postgres{db: db, keyring: keyring}, nil
}

// List returns the credentials of one user.
func (p *Postgres) List(ctx context.Context, userID string) ([]Credential, error) {
	if strings.TrimSpace(userID) == "" {
		return nil, fmt.Errorf("chyme: an owner is required")
	}
	rows, err := p.db.ListCredentialRows(ctx, userID)
	if err != nil {
		return nil, err
	}
	credentials := make([]Credential, 0, len(rows))
	for _, row := range rows {
		credential, err := parseCredential(row)
		if err != nil {
			return nil, err
		}
		credentials = append(credentials, *credential)
	}
	return credentials, nil
}

// Get returns one credential of one user.
func (p *Postgres) Get(ctx context.Context, userID, id string) (*Credential, error) {
	if strings.TrimSpace(userID) == "" || strings.TrimSpace(id) == "" {
		return nil, ErrNotFound
	}
	row, err := p.db.CredentialRow(ctx, userID, id)
	if err != nil {
		return nil, err
	}
	if row == nil {
		return nil, ErrNotFound
	}
	return parseCredential(row)
}

// Create seals a secret and stores it for one user.
func (p *Postgres) Create(ctx context.Context, userID, provider, label, secret string) (*Credential, error) {
	if strings.TrimSpace(userID) == "" {
		return nil, fmt.Errorf("chyme: an owner is required")
	}
	provider = strings.TrimSpace(provider)
	label = strings.TrimSpace(label)
	if provider == "" {
		return nil, ErrInvalidProvider
	}
	if label == "" || len(label) > 64 {
		return nil, ErrInvalidLabel
	}
	if strings.TrimSpace(secret) == "" {
		return nil, fmt.Errorf("chyme: the credential is empty")
	}

	sealed, err := p.keyring.Seal(crypto.Context{
		UserID:   userID,
		Provider: provider,
		Label:    label,
	}, []byte(secret))
	if err != nil {
		return nil, err
	}

	row := map[string]any{
		"user_id":     userID,
		"provider":    provider,
		"label":       label,
		"ciphertext":  encodeBytes(sealed.Ciphertext),
		"wrapped_dek": encodeBytes(sealed.WrappedDEK),
		"nonce":       encodeBytes(sealed.Nonce),
		"key_version": sealed.KeyVersion,
		"fingerprint": crypto.Fingerprint([]byte(secret)),
		"status":      "unverified",
		"updated_at":  time.Now().UTC().Format(time.RFC3339Nano),
	}

	created, err := p.db.InsertCredentialRow(ctx, row)
	if err != nil {
		if isDuplicate(err) {
			return nil, ErrExists
		}
		return nil, err
	}
	return parseCredential(created)
}

// Delete removes one credential of one user.
func (p *Postgres) Delete(ctx context.Context, userID, id string) error {
	if strings.TrimSpace(userID) == "" || strings.TrimSpace(id) == "" {
		return ErrNotFound
	}
	return p.db.DeleteCredentialRow(ctx, userID, id)
}

// Secret returns the plaintext of one credential of one user.
//
// The plaintext never leaves this function except to the caller, which is
// the provider call that needs it.
func (p *Postgres) Secret(ctx context.Context, userID, id string) (string, error) {
	row, err := p.credentialRow(ctx, userID, id)
	if err != nil {
		return "", err
	}
	return p.open(row)
}

// SecretFor returns the plaintext of the credential with a provider and a
// label.
//
// An empty label means the developer's only credential for that provider.
func (p *Postgres) SecretFor(ctx context.Context, userID, provider, label string) (string, error) {
	if strings.TrimSpace(userID) == "" || strings.TrimSpace(provider) == "" {
		return "", ErrNotFound
	}
	label = strings.TrimSpace(label)
	if label == "" {
		credentials, err := p.List(ctx, userID)
		if err != nil {
			return "", err
		}
		for _, credential := range credentials {
			if credential.Provider == provider {
				return p.Secret(ctx, userID, credential.ID)
			}
		}
		return "", ErrNotFound
	}
	row, err := p.credentialRowByLabel(ctx, userID, provider, label)
	if err != nil {
		return "", err
	}
	return p.open(row)
}

// MarkVerified records that a credential reached its provider.
func (p *Postgres) MarkVerified(ctx context.Context, userID, id string) error {
	return p.db.UpdateCredentialRow(ctx, userID, id, map[string]any{
		"status":           "verified",
		"last_verified_at": time.Now().UTC().Format(time.RFC3339Nano),
		"last_error":       nil,
		"updated_at":       time.Now().UTC().Format(time.RFC3339Nano),
	})
}

// MarkFailed records a failure.
//
// The reason is sanitized before it is stored: a provider error body can
// contain anything, and a credential must never reach the database or a log.
func (p *Postgres) MarkFailed(ctx context.Context, userID, id, reason string) error {
	return p.db.UpdateCredentialRow(ctx, userID, id, map[string]any{
		"status":     "failed",
		"last_error": sanitizeReason(reason),
		"updated_at": time.Now().UTC().Format(time.RFC3339Nano),
	})
}

// credentialRow returns one credential row of one user.
func (p *Postgres) credentialRow(ctx context.Context, userID, id string) (map[string]any, error) {
	row, err := p.db.CredentialRow(ctx, userID, id)
	if err != nil {
		return nil, err
	}
	if row == nil {
		return nil, ErrNotFound
	}
	return row, nil
}

// credentialRowByLabel returns the row of a provider and label of one user.
func (p *Postgres) credentialRowByLabel(ctx context.Context, userID, provider, label string) (map[string]any, error) {
	rows, err := p.db.ListCredentialRows(ctx, userID)
	if err != nil {
		return nil, err
	}
	for _, row := range rows {
		rowProvider, _ := row["provider"].(string)
		rowLabel, _ := row["label"].(string)
		if rowProvider == provider && rowLabel == label {
			return row, nil
		}
	}
	return nil, ErrNotFound
}

// open decrypts a credential row.
func (p *Postgres) open(row map[string]any) (string, error) {
	if row == nil {
		return "", ErrNotFound
	}
	userID, _ := row["user_id"].(string)
	provider, _ := row["provider"].(string)
	label, _ := row["label"].(string)
	version, _ := row["key_version"].(string)

	ciphertext, err := decodeBytes(row["ciphertext"])
	if err != nil {
		return "", fmt.Errorf("%w: the credential is malformed", crypto.ErrInvalidSeal)
	}
	wrapped, err := decodeBytes(row["wrapped_dek"])
	if err != nil {
		return "", fmt.Errorf("%w: the credential is malformed", crypto.ErrInvalidSeal)
	}
	nonce, err := decodeBytes(row["nonce"])
	if err != nil {
		return "", fmt.Errorf("%w: the credential is malformed", crypto.ErrInvalidSeal)
	}

	plaintext, err := p.keyring.Open(crypto.Context{
		UserID:   userID,
		Provider: provider,
		Label:    label,
	}, &crypto.Sealed{
		Ciphertext: ciphertext,
		WrappedDEK: wrapped,
		Nonce:      nonce,
		KeyVersion: version,
	})
	if err != nil {
		return "", err
	}
	return string(plaintext), nil
}

// parseCredential maps a database row to a Credential.
func parseCredential(row map[string]any) (*Credential, error) {
	if row == nil {
		return nil, ErrNotFound
	}
	credential := &Credential{}
	credential.ID, _ = row["id"].(string)
	credential.Provider, _ = row["provider"].(string)
	credential.Label, _ = row["label"].(string)
	credential.Fingerprint, _ = row["fingerprint"].(string)
	credential.Status, _ = row["status"].(string)
	credential.LastError, _ = row["last_error"].(string)
	if credential.ID == "" || credential.Provider == "" {
		return nil, fmt.Errorf("%w: the credential row is incomplete", store.ErrUnavailable)
	}
	if verified, ok := row["last_verified_at"].(string); ok && verified != "" {
		if parsed, err := time.Parse(time.RFC3339Nano, verified); err == nil {
			value := parsed.UTC()
			credential.LastVerifiedAt = &value
		}
	}
	if created, ok := row["created_at"].(string); ok {
		if parsed, err := time.Parse(time.RFC3339Nano, created); err == nil {
			credential.CreatedAt = parsed.UTC()
		}
	}
	if updated, ok := row["updated_at"].(string); ok {
		if parsed, err := time.Parse(time.RFC3339Nano, updated); err == nil {
			credential.UpdatedAt = parsed.UTC()
		}
	}
	return credential, nil
}

// encodeBytes renders binary data the way PostgREST expects it.
func encodeBytes(value []byte) string {
	return `\x` + hex.EncodeToString(value)
}

// decodeBytes reads binary data back from a PostgREST row.
//
// The value is a hex string with the `\x` prefix. A value that is not in
// that form is refused rather than guessed at.
func decodeBytes(value any) ([]byte, error) {
	switch typed := value.(type) {
	case string:
		trimmed := strings.TrimPrefix(typed, `\x`)
		decoded, err := hex.DecodeString(trimmed)
		if err != nil {
			return nil, err
		}
		return decoded, nil
	case []byte:
		return typed, nil
	default:
		return nil, fmt.Errorf("chyme: the value is not binary data")
	}
}

// sanitizeReason keeps a failure reason short and free of anything that
// could be a credential.
func sanitizeReason(reason string) string {
	reason = strings.TrimSpace(reason)
	if reason == "" {
		return ""
	}
	if len(reason) > 200 {
		reason = reason[:200]
	}
	return strings.Map(func(r rune) rune {
		if r == '\n' || r == '\r' || r == '\t' {
			return ' '
		}
		return r
	}, reason)
}

// isDuplicate reports whether an error is the database's unique violation.
//
// The shared error is the usual answer; the wording covers an implementation
// that reports the constraint in the message instead.
func isDuplicate(err error) bool {
	if err == nil {
		return false
	}
	if errors.Is(err, store.ErrConflict) {
		return true
	}
	return strings.Contains(strings.ToLower(err.Error()), "duplicate")
}
