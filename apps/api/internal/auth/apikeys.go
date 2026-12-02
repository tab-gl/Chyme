package auth

import (
	"context"
	"errors"
	"time"

	"github.com/tab-gl/chyme/apps/api/internal/crypto"
	"github.com/tab-gl/chyme/apps/api/internal/store"
)

// DeveloperKeyPrefix is the visible prefix every Chyme developer key
// carries.
const DeveloperKeyPrefix = "chyme_live_"

// ErrKeyRejected marks "this developer key is not valid" (unknown, revoked,
// or expired). Distinct from a server-side failure to read the database.
var ErrKeyRejected = errors.New("chyme: the API key was rejected")

// APIKeyResolver resolves a developer API key into the user that owns it.
type APIKeyResolver interface {
	ResolveAPIKey(ctx context.Context, rawKey string) (*store.User, error)
}

// APIKeyStore is the persistence the resolver needs.
type APIKeyStore interface {
	APIKeyByHash(ctx context.Context, keyHash string) (*store.APIKey, error)
	UserByID(ctx context.Context, userID string) (*store.User, error)
	TouchAPIKeyLastUsed(ctx context.Context, keyID string, at time.Time) error
}

// KeyResolver authenticates developer API keys against the database.
//
// A developer key works as a bearer credential on every route an Ace ID
// token works on. Validation is entirely server-side: the key is hashed and
// looked up, the record is checked for revocation and expiry, and the owner
// is loaded from the database. No claim inside the key is trusted, because
// a key carries no claims — it carries an unguessable secret.
type KeyResolver struct {
	keyring *crypto.Keyring
	keys    APIKeyStore
}

// NewKeyResolver builds a resolver from the key-encryption keyring and the
// key persistence.
func NewKeyResolver(keyring *crypto.Keyring, keys APIKeyStore) *KeyResolver {
	return &KeyResolver{keyring: keyring, keys: keys}
}

// ResolveAPIKey turns a presented developer key into its owner.
func (r *KeyResolver) ResolveAPIKey(ctx context.Context, rawKey string) (*store.User, error) {
	keyHash, err := r.keyring.DeveloperKeyHash(rawKey)
	if err != nil {
		// The key-encryption key is missing: a configuration problem, not
		// a bad key.
		return nil, err
	}

	key, err := r.keys.APIKeyByHash(ctx, keyHash)
	if errors.Is(err, store.ErrNotFound) {
		return nil, ErrKeyRejected
	}
	if err != nil {
		return nil, err
	}
	if key.IsRevoked {
		return nil, ErrKeyRejected
	}
	if key.ExpiresAt != nil && !time.Now().UTC().Before(*key.ExpiresAt) {
		return nil, ErrKeyRejected
	}

	// Best-effort bookkeeping: a developer can see that their key works.
	_ = r.keys.TouchAPIKeyLastUsed(ctx, key.ID, time.Now().UTC())

	return r.keys.UserByID(ctx, key.UserID)
}
