package crypto

import (
	"bytes"
	"strings"
	"testing"
)

// testContext is the record a sealed credential belongs to.
func testContext() Context {
	return Context{UserID: "user-1", Provider: "openai", Label: "personal"}
}

// testKeyring builds a keyring with one version.
func testKeyring(t *testing.T) *Keyring {
	t.Helper()
	keyring, err := NewKeyring("v1", map[string][]byte{"v1": testKey(1)})
	if err != nil {
		t.Fatalf("new keyring: %v", err)
	}
	return keyring
}

// testKey returns a deterministic 32-byte key for the given seed.
func testKey(seed byte) []byte {
	key := make([]byte, KeySize)
	for i := range key {
		key[i] = seed + byte(i)
	}
	return key
}

func TestSealAndOpenRoundTrip(t *testing.T) {
	keyring := testKeyring(t)
	secret := []byte("sk-provider-secret-value")

	sealed, err := keyring.Seal(testContext(), secret)
	if err != nil {
		t.Fatalf("Seal() error = %v", err)
	}
	if len(sealed.Ciphertext) == 0 || len(sealed.WrappedDEK) == 0 {
		t.Fatal("the sealed value is empty")
	}
	if len(sealed.Nonce) != NonceSize {
		t.Errorf("nonce length = %d, want %d", len(sealed.Nonce), NonceSize)
	}
	if sealed.KeyVersion != "v1" {
		t.Errorf("key version = %q, want v1", sealed.KeyVersion)
	}

	opened, err := keyring.Open(testContext(), sealed)
	if err != nil {
		t.Fatalf("Open() error = %v", err)
	}
	if !bytes.Equal(opened, secret) {
		t.Errorf("opened = %q, want %q", opened, secret)
	}
}

func TestSealNeverLeaksThePlaintext(t *testing.T) {
	keyring := testKeyring(t)
	secret := []byte("sk-super-secret-value-that-must-not-appear")

	sealed, err := keyring.Seal(testContext(), secret)
	if err != nil {
		t.Fatalf("Seal() error = %v", err)
	}
	for name, value := range map[string][]byte{
		"ciphertext":  sealed.Ciphertext,
		"wrapped key": sealed.WrappedDEK,
	} {
		if bytes.Contains(value, secret) {
			t.Errorf("the %s contains the plaintext credential", name)
		}
		if bytes.Contains(value, []byte("sk-super-secret")) {
			t.Errorf("the %s contains a readable part of the credential", name)
		}
	}
}

func TestSealUsesAFreshDataKeyAndNonceEveryTime(t *testing.T) {
	keyring := testKeyring(t)
	secret := []byte("sk-provider-secret-value")

	first, err := keyring.Seal(testContext(), secret)
	if err != nil {
		t.Fatalf("Seal() error = %v", err)
	}
	second, err := keyring.Seal(testContext(), secret)
	if err != nil {
		t.Fatalf("Seal() error = %v", err)
	}

	if bytes.Equal(first.Ciphertext, second.Ciphertext) {
		t.Error("the same credential produced the same ciphertext twice")
	}
	if bytes.Equal(first.WrappedDEK, second.WrappedDEK) {
		t.Error("the same credential produced the same wrapped data key twice")
	}
	if bytes.Equal(first.Nonce, second.Nonce) {
		t.Error("the nonce was reused")
	}
}

func TestOpenFailsWithTheWrongKey(t *testing.T) {
	keyring := testKeyring(t)
	sealed, err := keyring.Seal(testContext(), []byte("sk-provider-secret-value"))
	if err != nil {
		t.Fatalf("Seal() error = %v", err)
	}

	other, err := NewKeyring("v1", map[string][]byte{"v1": testKey(9)})
	if err != nil {
		t.Fatalf("new keyring: %v", err)
	}
	if _, err := other.Open(testContext(), sealed); err != ErrDecryptFailed {
		t.Fatalf("Open() error = %v, want %v", err, ErrDecryptFailed)
	}
}

func TestOpenFailsForAnotherOwner(t *testing.T) {
	keyring := testKeyring(t)
	sealed, err := keyring.Seal(testContext(), []byte("sk-provider-secret-value"))
	if err != nil {
		t.Fatalf("Seal() error = %v", err)
	}

	other := testContext()
	other.UserID = "user-2"
	if _, err := keyring.Open(other, sealed); err != ErrDecryptFailed {
		t.Fatalf("Open() error = %v, want %v", err, ErrDecryptFailed)
	}
}

func TestOpenFailsForAnotherProvider(t *testing.T) {
	keyring := testKeyring(t)
	sealed, err := keyring.Seal(testContext(), []byte("sk-provider-secret-value"))
	if err != nil {
		t.Fatalf("Seal() error = %v", err)
	}

	other := testContext()
	other.Provider = "gemini"
	if _, err := keyring.Open(other, sealed); err != ErrDecryptFailed {
		t.Fatalf("Open() error = %v, want %v", err, ErrDecryptFailed)
	}
}

func TestOpenFailsForAnotherLabel(t *testing.T) {
	keyring := testKeyring(t)
	sealed, err := keyring.Seal(testContext(), []byte("sk-provider-secret-value"))
	if err != nil {
		t.Fatalf("Seal() error = %v", err)
	}

	other := testContext()
	other.Label = "work"
	if _, err := keyring.Open(other, sealed); err != ErrDecryptFailed {
		t.Fatalf("Open() error = %v, want %v", err, ErrDecryptFailed)
	}
}

func TestOpenFailsForATamperedCiphertext(t *testing.T) {
	keyring := testKeyring(t)
	sealed, err := keyring.Seal(testContext(), []byte("sk-provider-secret-value"))
	if err != nil {
		t.Fatalf("Seal() error = %v", err)
	}

	tampered := *sealed
	tampered.Ciphertext = append([]byte(nil), sealed.Ciphertext...)
	tampered.Ciphertext[0] ^= 0xff
	if _, err := keyring.Open(testContext(), &tampered); err != ErrDecryptFailed {
		t.Fatalf("Open() error = %v, want %v", err, ErrDecryptFailed)
	}
}

func TestOpenFailsForATamperedWrappedKey(t *testing.T) {
	keyring := testKeyring(t)
	sealed, err := keyring.Seal(testContext(), []byte("sk-provider-secret-value"))
	if err != nil {
		t.Fatalf("Seal() error = %v", err)
	}

	tampered := *sealed
	tampered.WrappedDEK = append([]byte(nil), sealed.WrappedDEK...)
	tampered.WrappedDEK[len(tampered.WrappedDEK)-1] ^= 0xff
	if _, err := keyring.Open(testContext(), &tampered); err != ErrDecryptFailed {
		t.Fatalf("Open() error = %v, want %v", err, ErrDecryptFailed)
	}
}

func TestOpenFailsForATamperedNonce(t *testing.T) {
	keyring := testKeyring(t)
	sealed, err := keyring.Seal(testContext(), []byte("sk-provider-secret-value"))
	if err != nil {
		t.Fatalf("Seal() error = %v", err)
	}

	tampered := *sealed
	tampered.Nonce = append([]byte(nil), sealed.Nonce...)
	tampered.Nonce[0] ^= 0xff
	if _, err := keyring.Open(testContext(), &tampered); err != ErrDecryptFailed {
		t.Fatalf("Open() error = %v, want %v", err, ErrDecryptFailed)
	}
}

func TestOpenFailsForAnUnknownKeyVersion(t *testing.T) {
	keyring := testKeyring(t)
	sealed, err := keyring.Seal(testContext(), []byte("sk-provider-secret-value"))
	if err != nil {
		t.Fatalf("Seal() error = %v", err)
	}

	tampered := *sealed
	tampered.KeyVersion = "v9"
	if _, err := keyring.Open(testContext(), &tampered); err != ErrNoKey {
		t.Fatalf("Open() error = %v, want %v", err, ErrNoKey)
	}
}

func TestOpenRejectsAMalformedSeal(t *testing.T) {
	keyring := testKeyring(t)

	for name, sealed := range map[string]*Sealed{
		"nil":         nil,
		"no cipher":   {WrappedDEK: []byte("k"), Nonce: make([]byte, NonceSize), KeyVersion: "v1"},
		"no wrapped":  {Ciphertext: []byte("c"), Nonce: make([]byte, NonceSize), KeyVersion: "v1"},
		"short nonce": {Ciphertext: []byte("c"), WrappedDEK: []byte("k"), Nonce: []byte("short"), KeyVersion: "v1"},
		"no version":  {Ciphertext: []byte("c"), WrappedDEK: []byte("k"), Nonce: make([]byte, NonceSize)},
	} {
		if _, err := keyring.Open(testContext(), sealed); err != ErrInvalidSeal {
			t.Errorf("%s: Open() error = %v, want %v", name, err, ErrInvalidSeal)
		}
	}
}

func TestSealRequiresAFullContext(t *testing.T) {
	keyring := testKeyring(t)

	for name, ctx := range map[string]Context{
		"no user":     {Provider: "openai", Label: "personal"},
		"no provider": {UserID: "user-1", Label: "personal"},
		"no label":    {UserID: "user-1", Provider: "openai"},
	} {
		if _, err := keyring.Seal(ctx, []byte("secret")); err == nil {
			t.Errorf("%s: Seal() error = nil, want a rejection", name)
		}
	}
}

func TestKeyringOpensValuesSealedWithAnOlderVersion(t *testing.T) {
	old, err := NewKeyring("v1", map[string][]byte{"v1": testKey(1)})
	if err != nil {
		t.Fatalf("new keyring: %v", err)
	}
	sealed, err := old.Seal(testContext(), []byte("sk-provider-secret-value"))
	if err != nil {
		t.Fatalf("Seal() error = %v", err)
	}

	rotated, err := NewKeyring("v2", map[string][]byte{"v1": testKey(1), "v2": testKey(2)})
	if err != nil {
		t.Fatalf("new keyring: %v", err)
	}

	opened, err := rotated.Open(testContext(), sealed)
	if err != nil {
		t.Fatalf("Open() error = %v", err)
	}
	if !bytes.Equal(opened, []byte("sk-provider-secret-value")) {
		t.Errorf("opened = %q, want the original credential", opened)
	}

	fresh, err := rotated.Seal(testContext(), []byte("sk-provider-secret-value"))
	if err != nil {
		t.Fatalf("Seal() error = %v", err)
	}
	if fresh.KeyVersion != "v2" {
		t.Errorf("key version = %q, want v2", fresh.KeyVersion)
	}
}

func TestKeyringRejectsABrokenConfiguration(t *testing.T) {
	if _, err := NewKeyring("", map[string][]byte{"v1": testKey(1)}); err == nil {
		t.Error("NewKeyring() error = nil, want a rejection without an active version")
	}
	if _, err := NewKeyring("v1", nil); err == nil {
		t.Error("NewKeyring() error = nil, want a rejection without keys")
	}
	if _, err := NewKeyring("v1", map[string][]byte{"v1": []byte("short")}); err == nil {
		t.Error("NewKeyring() error = nil, want a rejection of a short key")
	}
	if _, err := NewKeyring("v1", map[string][]byte{"v2": testKey(1)}); err == nil {
		t.Error("NewKeyring() error = nil, want a rejection when the active version has no key")
	}
}

func TestFingerprintIsStableAndDoesNotRevealTheKey(t *testing.T) {
	secret := []byte("sk-provider-secret-value")

	first := Fingerprint(secret)
	second := Fingerprint(secret)
	if first != second {
		t.Errorf("fingerprint = %q and %q, want the same value", first, second)
	}
	if strings.Contains(first, "sk-") {
		t.Errorf("fingerprint = %q, want no readable part of the credential", first)
	}
	if Fingerprint([]byte("another-secret-value")) == first {
		t.Error("two different credentials share a fingerprint")
	}
}
