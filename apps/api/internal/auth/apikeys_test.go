package auth

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/tab-gl/chyme/apps/api/internal/crypto"
	"github.com/tab-gl/chyme/apps/api/internal/store"
)

type fakeAPIKeyStore struct {
	key       *store.APIKey
	keyErr    error
	user      *store.User
	userErr   error
	touched   int
	lastHash  string
	lookups   int
}

func (s *fakeAPIKeyStore) APIKeyByHash(_ context.Context, keyHash string) (*store.APIKey, error) {
	s.lookups++
	s.lastHash = keyHash
	return s.key, s.keyErr
}

func (s *fakeAPIKeyStore) UserByID(_ context.Context, _ string) (*store.User, error) {
	return s.user, s.userErr
}

func (s *fakeAPIKeyStore) TouchAPIKeyLastUsed(_ context.Context, _ string, _ time.Time) error {
	s.touched++
	return nil
}

func testKeyring(t *testing.T) *crypto.Keyring {
	t.Helper()
	key := make([]byte, crypto.KeySize)
	for i := range key {
		key[i] = byte(i + 1)
	}
	keyring, err := crypto.NewKeyring("v1", map[string][]byte{"v1": key})
	if err != nil {
		t.Fatalf("NewKeyring() error = %v", err)
	}
	return keyring
}

func TestDeveloperKeyHashIsDeterministicAndHex(t *testing.T) {
	keyring := testKeyring(t)

	first, err := keyring.DeveloperKeyHash("chyme_live_example")
	if err != nil {
		t.Fatalf("DeveloperKeyHash() error = %v", err)
	}
	second, err := keyring.DeveloperKeyHash("chyme_live_example")
	if err != nil {
		t.Fatalf("DeveloperKeyHash() error = %v", err)
	}
	if first != second {
		t.Error("the hash is not deterministic")
	}
	if len(first) != 64 {
		t.Errorf("hash length = %d, want 64 lowercase hex characters", len(first))
	}
	for _, r := range first {
		if (r < '0' || r > '9') && (r < 'a' || r > 'f') {
			t.Fatalf("hash contains %q, want lowercase hex", string(r))
		}
	}

	other, err := keyring.DeveloperKeyHash("chyme_live_other")
	if err != nil {
		t.Fatalf("DeveloperKeyHash() error = %v", err)
	}
	if first == other {
		t.Error("different keys produced the same hash")
	}
}

func TestResolveAPIKeyReturnsTheOwner(t *testing.T) {
	keyring := testKeyring(t)
	fake := &fakeAPIKeyStore{
		key:  &store.APIKey{ID: "key-1", UserID: "user-1", Name: "ci", Prefix: "chyme_live_exam"},
		user: &store.User{ID: "user-1", Subject: "ace-subject-1"},
	}
	resolver := NewKeyResolver(keyring, fake)

	user, err := resolver.ResolveAPIKey(context.Background(), "chyme_live_example")
	if err != nil {
		t.Fatalf("ResolveAPIKey() error = %v", err)
	}
	if user.ID != "user-1" {
		t.Errorf("user = %q, want user-1", user.ID)
	}
	if fake.touched != 1 {
		t.Errorf("last-used bookkeeping ran %d times, want 1", fake.touched)
	}
	wantHash, err := keyring.DeveloperKeyHash("chyme_live_example")
	if err != nil {
		t.Fatalf("DeveloperKeyHash() error = %v", err)
	}
	if fake.lastHash != wantHash {
		t.Error("the lookup used a different hash than the one the route issues")
	}
}

func TestResolveAPIKeyRejectsUnknownAndRevokedKeys(t *testing.T) {
	keyring := testKeyring(t)

	for name, storeBehaviour := range map[string]struct {
		key *store.APIKey
		err error
	}{
		"unknown": {key: nil, err: store.ErrNotFound},
		"revoked": {key: &store.APIKey{ID: "key-1", UserID: "user-1", Name: "ci", Prefix: "x", IsRevoked: true}},
	} {
		t.Run(name, func(t *testing.T) {
			fake := &fakeAPIKeyStore{key: storeBehaviour.key, keyErr: storeBehaviour.err}
			resolver := NewKeyResolver(keyring, fake)

			_, err := resolver.ResolveAPIKey(context.Background(), "chyme_live_example")
			if !errors.Is(err, ErrKeyRejected) {
				t.Errorf("error = %v, want ErrKeyRejected", err)
			}
		})
	}
}

func TestResolveAPIKeyRejectsExpiredKeys(t *testing.T) {
	keyring := testKeyring(t)
	past := time.Now().UTC().Add(-time.Minute)
	now := time.Now().UTC()

	for name, expiry := range map[string]time.Time{"one minute ago": past, "exactly now": now} {
		t.Run(name, func(t *testing.T) {
			fake := &fakeAPIKeyStore{key: &store.APIKey{ID: "key-1", UserID: "user-1", Name: "ci", Prefix: "x", ExpiresAt: &expiry}}
			resolver := NewKeyResolver(keyring, fake)

			_, err := resolver.ResolveAPIKey(context.Background(), "chyme_live_example")
			if !errors.Is(err, ErrKeyRejected) {
				t.Errorf("error = %v, want ErrKeyRejected", err)
			}
		})
	}
}

func TestResolveAPIKeyPropagatesStoreFailures(t *testing.T) {
	keyring := testKeyring(t)
	storeDown := errors.New("chyme: database is unavailable: connection refused")
	fake := &fakeAPIKeyStore{keyErr: storeDown}
	resolver := NewKeyResolver(keyring, fake)

	_, err := resolver.ResolveAPIKey(context.Background(), "chyme_live_example")
	if err == nil {
		t.Fatal("error = nil, want the store failure")
	}
	if errors.Is(err, ErrKeyRejected) {
		t.Error("a store failure is reported as a rejected key; the client would retry a bad credential forever")
	}
	if !strings.Contains(err.Error(), "unavailable") {
		t.Errorf("error = %v, want it to describe the store failure", err)
	}
}
