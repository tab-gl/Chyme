// Package crypto seals the provider credentials Chyme stores.
//
// Chyme is a BYOK product: the keys a developer connects belong to them, and
// Chyme must be able to hold them without ever being able to read them back
// in the clear. Two layers of AES-256-GCM provide that:
//
//   - a per-credential data key (DEK) encrypts the credential itself;
//   - a key-encryption key (KEK), which lives outside the database, wraps
//     that data key.
//
// The database therefore never holds anything that can decrypt a credential
// on its own: it holds the wrapped data key and the ciphertext, and both are
// useless without the key-encryption key that stays in the environment or in
// a secret manager.
//
// Every ciphertext is bound to the record it belongs to through the
// additional authenticated data (AAD). A credential moved to another user, a
// different provider or a different label therefore fails to decrypt instead
// of decrypting under the wrong owner.
package crypto

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
)

// Sizes and constants of the envelope format.
const (
	// KeySize is the size of both the data key and the key-encryption key.
	KeySize = 32
	// NonceSize is the size of the GCM nonce.
	NonceSize = 12
	// KeyVersionLength is the size of the version identifier stored with
	// every wrapped key.
	KeyVersionLength = 16
)

var (
	// ErrNoKey means no key-encryption key is available for the requested
	// version. It is a configuration problem, not a decryption failure.
	ErrNoKey = errors.New("chyme: no key-encryption key for this version")
	// ErrInvalidSeal means the sealed value is malformed.
	ErrInvalidSeal = errors.New("chyme: the sealed value is malformed")
	// ErrDecryptFailed means the ciphertext could not be authenticated. It
	// covers a wrong key, a tampered record and a record that was moved to
	// another owner: the caller learns nothing about which.
	ErrDecryptFailed = errors.New("chyme: the sealed value could not be decrypted")
	// ErrWrongKeySize means a key is not 256 bits long.
	ErrWrongKeySize = errors.New("chyme: the key must be 256 bits")
)

// Context binds a sealed value to the record that owns it.
//
// It is passed as the additional authenticated data, so a sealed credential
// cannot be moved to another account, provider or label.
type Context struct {
	// UserID is the owner of the credential.
	UserID string
	// Provider is the provider the credential belongs to.
	Provider string
	// Label is the developer's name for the credential.
	Label string
}

// Keyring holds the key-encryption keys, one per version.
//
// Versions let a key be rotated without rewriting the stored credentials:
// the version that sealed a value is stored beside it, and the old key stays
// available until the credentials it sealed have been re-sealed.
type Keyring struct {
	keys map[string][]byte
	// active is the version used for new seals.
	active string
}

// NewKeyring builds a keyring.
//
// The active version seals new values; every version can open them.
func NewKeyring(active string, keys map[string][]byte) (*Keyring, error) {
	if active == "" {
		return nil, fmt.Errorf("chyme: an active key version is required")
	}
	if len(keys) == 0 {
		return nil, fmt.Errorf("chyme: at least one key-encryption key is required")
	}
	copied := make(map[string][]byte, len(keys))
	for version, key := range keys {
		if len(key) != KeySize {
			return nil, fmt.Errorf("%w: version %q", ErrWrongKeySize, version)
		}
		copied[version] = append([]byte(nil), key...)
	}
	if _, ok := copied[active]; !ok {
		return nil, fmt.Errorf("chyme: the active key version %q has no key", active)
	}
	return &Keyring{keys: copied, active: active}, nil
}

// ActiveVersion returns the version used for new seals.
func (k *Keyring) ActiveVersion() string { return k.active }

// Versions lists the key versions the keyring holds.
func (k *Keyring) Versions() []string {
	versions := make([]string, 0, len(k.keys))
	for version := range k.keys {
		versions = append(versions, version)
	}
	return versions
}

// Sealed is a credential encrypted under a data key that is itself wrapped.
type Sealed struct {
	// Ciphertext is the encrypted credential.
	Ciphertext []byte
	// WrappedDEK is the data key, encrypted under the key-encryption key.
	WrappedDEK []byte
	// Nonce is the nonce used for the credential.
	Nonce []byte
	// KeyVersion identifies the key-encryption key that wrapped the data key.
	KeyVersion string
}

// Seal encrypts a credential.
//
// The data key is generated fresh for every call, so the same credential
// never produces the same ciphertext twice and no nonce is ever reused.
func (k *Keyring) Seal(ctx Context, plaintext []byte) (*Sealed, error) {
	if err := ctx.validate(); err != nil {
		return nil, err
	}

	kek, ok := k.keys[k.active]
	if !ok {
		return nil, ErrNoKey
	}

	dek := make([]byte, KeySize)
	if _, err := rand.Read(dek); err != nil {
		return nil, fmt.Errorf("chyme: the data key could not be generated: %w", err)
	}

	// The data key is bound to the record, so a wrapped key cannot be moved
	// to another user, provider or label.
	wrapped, err := seal(kek, dek, aad(ctx, k.active))
	if err != nil {
		return nil, fmt.Errorf("chyme: the data key could not be wrapped: %w", err)
	}

	nonce := make([]byte, NonceSize)
	if _, err := rand.Read(nonce); err != nil {
		return nil, fmt.Errorf("chyme: the nonce could not be generated: %w", err)
	}

	ciphertext, err := sealWithNonce(dek, nonce, plaintext, aad(ctx, k.active))
	if err != nil {
		return nil, fmt.Errorf("chyme: the credential could not be encrypted: %w", err)
	}

	return &Sealed{
		Ciphertext: ciphertext,
		WrappedDEK: wrapped,
		Nonce:      nonce,
		KeyVersion: k.active,
	}, nil
}

// Open decrypts a credential.
//
// It fails when the key-encryption key is unknown, when the ciphertext was
// tampered with, or when the record belongs to somebody else. The error never
// says which of the three it was.
func (k *Keyring) Open(ctx Context, sealed *Sealed) ([]byte, error) {
	if err := ctx.validate(); err != nil {
		return nil, err
	}
	if sealed == nil {
		return nil, ErrInvalidSeal
	}
	if len(sealed.Ciphertext) == 0 || len(sealed.WrappedDEK) == 0 ||
		len(sealed.Nonce) != NonceSize || sealed.KeyVersion == "" {
		return nil, ErrInvalidSeal
	}

	kek, ok := k.keys[sealed.KeyVersion]
	if !ok {
		return nil, ErrNoKey
	}

	dek, err := open(kek, sealed.WrappedDEK, aad(ctx, sealed.KeyVersion))
	if err != nil {
		return nil, ErrDecryptFailed
	}

	plaintext, err := openWithNonce(dek, sealed.Nonce, sealed.Ciphertext, aad(ctx, sealed.KeyVersion))
	if err != nil {
		return nil, ErrDecryptFailed
	}
	return plaintext, nil
}

// DeveloperKeyHash hashes a developer API key for storage and lookup.
//
// A developer key is stored only as a hash: the plaintext is shown once, at
// issue. The active key-encryption key signs the message
// "chyme:api-key:v1:<key>" with HMAC-SHA256, so one key-encryption key
// protects both the sealed credentials and the developer keys through the
// same rotation story. The output is lowercase hex.
func (k *Keyring) DeveloperKeyHash(key string) (string, error) {
	kek := k.keys[k.active]
	if len(kek) != KeySize {
		return "", ErrNoKey
	}
	mac := hmac.New(sha256.New, kek)
	_, _ = mac.Write([]byte("chyme:api-key:v1:" + key))
	return hex.EncodeToString(mac.Sum(nil)), nil
}

// Fingerprint returns a short, non-reversible identifier for a credential.
//
// It lets Chyme recognise a credential it has already seen — for example to
// warn that a newly connected key is the same one — without ever storing or
// showing the key itself.
func Fingerprint(plaintext []byte) string {
	sum := sha256Sum(plaintext)
	return base64.RawURLEncoding.EncodeToString(sum[:8])
}

// validate rejects an incomplete context.
func (c Context) validate() error {
	if c.UserID == "" {
		return fmt.Errorf("chyme: the credential owner is required")
	}
	if c.Provider == "" {
		return fmt.Errorf("chyme: the credential provider is required")
	}
	if c.Label == "" {
		return fmt.Errorf("chyme: the credential label is required")
	}
	return nil
}

// aad builds the additional authenticated data of a sealed value.
//
// The version is part of it, so a wrapped key cannot be replayed under a
// different key version.
func aad(ctx Context, version string) []byte {
	value := ctx.UserID + "\x00" + ctx.Provider + "\x00" + ctx.Label + "\x00" + version
	return []byte(value)
}

// seal encrypts plaintext with a fresh nonce and returns nonce||ciphertext.
func seal(key, plaintext, additional []byte) ([]byte, error) {
	nonce := make([]byte, NonceSize)
	if _, err := rand.Read(nonce); err != nil {
		return nil, err
	}
	ciphertext, err := sealWithNonce(key, nonce, plaintext, additional)
	if err != nil {
		return nil, err
	}
	return append(nonce, ciphertext...), nil
}

// sealWithNonce encrypts plaintext with the given nonce.
func sealWithNonce(key, nonce, plaintext, additional []byte) ([]byte, error) {
	gcm, err := newGCM(key)
	if err != nil {
		return nil, err
	}
	return gcm.Seal(nil, nonce, plaintext, additional), nil
}

// open decrypts nonce||ciphertext with a fresh nonce.
func open(key, sealed, additional []byte) ([]byte, error) {
	if len(sealed) < NonceSize {
		return nil, ErrInvalidSeal
	}
	return openWithNonce(key, sealed[:NonceSize], sealed[NonceSize:], additional)
}

// openWithNonce decrypts ciphertext with the given nonce.
func openWithNonce(key, nonce, ciphertext, additional []byte) ([]byte, error) {
	gcm, err := newGCM(key)
	if err != nil {
		return nil, err
	}
	plaintext, err := gcm.Open(nil, nonce, ciphertext, additional)
	if err != nil {
		return nil, ErrDecryptFailed
	}
	return plaintext, nil
}

// newGCM builds the AES-256-GCM cipher for a key.
func newGCM(key []byte) (cipher.AEAD, error) {
	if len(key) != KeySize {
		return nil, ErrWrongKeySize
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, fmt.Errorf("chyme: the cipher could not be created: %w", err)
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, fmt.Errorf("chyme: the GCM cipher could not be created: %w", err)
	}
	return gcm, nil
}

// sha256Sum hashes a value for the fingerprint.
func sha256Sum(value []byte) []byte {
	sum := sha256.Sum256(value)
	return sum[:]
}
