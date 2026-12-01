package vault

import (
	"context"
	"encoding/hex"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/tab-gl/chyme/apps/api/internal/crypto"
)

// memoryDatabase is a database that keeps rows in memory and honours the
// owner filter, the way the real one does.
type memoryDatabase struct {
	rows   map[string]map[string]any
	order  []string
	nextID int
}

func newMemoryDatabase() *memoryDatabase {
	return &memoryDatabase{rows: map[string]map[string]any{}}
}

func (m *memoryDatabase) ListCredentialRows(_ context.Context, userID string) ([]map[string]any, error) {
	found := make([]map[string]any, 0, len(m.order))
	for _, id := range m.order {
		row := m.rows[id]
		if row == nil {
			continue
		}
		if owner, _ := row["user_id"].(string); owner != userID {
			continue
		}
		found = append(found, row)
	}
	return found, nil
}

func (m *memoryDatabase) CredentialRow(_ context.Context, userID, id string) (map[string]any, error) {
	row := m.rows[id]
	if row == nil {
		return nil, nil
	}
	if owner, _ := row["user_id"].(string); owner != userID {
		return nil, nil
	}
	return row, nil
}

func (m *memoryDatabase) InsertCredentialRow(_ context.Context, row map[string]any) (map[string]any, error) {
	owner, _ := row["user_id"].(string)
	provider, _ := row["provider"].(string)
	label, _ := row["label"].(string)
	for _, existing := range m.rows {
		existingOwner, _ := existing["user_id"].(string)
		existingProvider, _ := existing["provider"].(string)
		existingLabel, _ := existing["label"].(string)
		if existingOwner == owner && existingProvider == provider && existingLabel == label {
			return nil, errors.New("duplicate key value violates unique constraint")
		}
	}

	m.nextID++
	id := "credential-" + hex.EncodeToString([]byte{byte(m.nextID)})
	stored := map[string]any{"id": id, "created_at": time.Now().UTC().Format(time.RFC3339Nano)}
	for key, value := range row {
		stored[key] = value
	}
	m.rows[id] = stored
	m.order = append(m.order, id)
	return stored, nil
}

func (m *memoryDatabase) DeleteCredentialRow(_ context.Context, userID, id string) error {
	row := m.rows[id]
	if row == nil {
		return nil
	}
	if owner, _ := row["user_id"].(string); owner != userID {
		return nil
	}
	delete(m.rows, id)
	for index, stored := range m.order {
		if stored == id {
			m.order = append(m.order[:index], m.order[index+1:]...)
			break
		}
	}
	return nil
}

func (m *memoryDatabase) UpdateCredentialRow(_ context.Context, userID, id string, changes map[string]any) error {
	row := m.rows[id]
	if row == nil {
		return nil
	}
	if owner, _ := row["user_id"].(string); owner != userID {
		return nil
	}
	for key, value := range changes {
		row[key] = value
	}
	return nil
}

// testKeyring builds a keyring for the tests.
func testKeyring(t *testing.T) *crypto.Keyring {
	t.Helper()
	key := make([]byte, crypto.KeySize)
	for index := range key {
		key[index] = byte(index + 1)
	}
	keyring, err := crypto.NewKeyring("v1", map[string][]byte{"v1": key})
	if err != nil {
		t.Fatalf("the keyring could not be built: %v", err)
	}
	return keyring
}

func TestCreateSealsTheSecretAndStoresNoPlaintext(t *testing.T) {
	database := newMemoryDatabase()
	vault, err := NewPostgres(database, testKeyring(t))
	if err != nil {
		t.Fatalf("the vault could not be built: %v", err)
	}

	credential, err := vault.Create(context.Background(), "user-1", "openai", "personal", "sk-secret-value")
	if err != nil {
		t.Fatalf("the credential could not be created: %v", err)
	}
	if credential.Fingerprint == "" {
		t.Error("the credential carries no fingerprint")
	}
	if credential.Fingerprint == "sk-secret-value" {
		t.Error("the fingerprint is the secret itself")
	}

	for id, row := range database.rows {
		for column, value := range row {
			text, ok := value.(string)
			if !ok {
				continue
			}
			if strings.Contains(text, "sk-secret-value") {
				t.Errorf("row %s column %s holds the plaintext secret", id, column)
			}
		}
	}
}

func TestTheSecretIsReturnedToTheOwner(t *testing.T) {
	database := newMemoryDatabase()
	vault, _ := NewPostgres(database, testKeyring(t))

	credential, err := vault.Create(context.Background(), "user-1", "openai", "personal", "sk-secret-value")
	if err != nil {
		t.Fatalf("the credential could not be created: %v", err)
	}

	secret, err := vault.Secret(context.Background(), "user-1", credential.ID)
	if err != nil {
		t.Fatalf("the secret could not be read: %v", err)
	}
	if secret != "sk-secret-value" {
		t.Errorf("secret = %q, want the stored value", secret)
	}
}

func TestAnotherUserCannotReadTheSecret(t *testing.T) {
	database := newMemoryDatabase()
	vault, _ := NewPostgres(database, testKeyring(t))

	credential, err := vault.Create(context.Background(), "user-1", "openai", "personal", "sk-secret-value")
	if err != nil {
		t.Fatalf("the credential could not be created: %v", err)
	}

	if _, err := vault.Secret(context.Background(), "user-2", credential.ID); !errors.Is(err, ErrNotFound) {
		t.Errorf("error = %v, want %v", err, ErrNotFound)
	}
	if _, err := vault.Get(context.Background(), "user-2", credential.ID); !errors.Is(err, ErrNotFound) {
		t.Errorf("error = %v, want %v", err, ErrNotFound)
	}
	if err := vault.Delete(context.Background(), "user-2", credential.ID); err != nil {
		t.Errorf("the delete failed: %v", err)
	}
	if _, err := vault.Secret(context.Background(), "user-1", credential.ID); err != nil {
		t.Errorf("the credential was removed by another user: %v", err)
	}
}

func TestTheListHoldsOnlyTheOwnersCredentials(t *testing.T) {
	database := newMemoryDatabase()
	vault, _ := NewPostgres(database, testKeyring(t))

	if _, err := vault.Create(context.Background(), "user-1", "openai", "personal", "sk-one"); err != nil {
		t.Fatalf("the credential could not be created: %v", err)
	}
	if _, err := vault.Create(context.Background(), "user-2", "openai", "personal", "sk-two"); err != nil {
		t.Fatalf("the credential could not be created: %v", err)
	}

	credentials, err := vault.List(context.Background(), "user-1")
	if err != nil {
		t.Fatalf("the credentials could not be listed: %v", err)
	}
	if len(credentials) != 1 {
		t.Fatalf("credentials = %d, want 1", len(credentials))
	}
	if credentials[0].Provider != "openai" {
		t.Errorf("provider = %q, want openai", credentials[0].Provider)
	}
}

func TestADuplicateLabelIsRefused(t *testing.T) {
	database := newMemoryDatabase()
	vault, _ := NewPostgres(database, testKeyring(t))

	if _, err := vault.Create(context.Background(), "user-1", "openai", "personal", "sk-one"); err != nil {
		t.Fatalf("the credential could not be created: %v", err)
	}
	if _, err := vault.Create(context.Background(), "user-1", "openai", "personal", "sk-two"); !errors.Is(err, ErrExists) {
		t.Errorf("error = %v, want %v", err, ErrExists)
	}
}

func TestTheSameLabelInAnotherAccountIsAllowed(t *testing.T) {
	database := newMemoryDatabase()
	vault, _ := NewPostgres(database, testKeyring(t))

	if _, err := vault.Create(context.Background(), "user-1", "openai", "personal", "sk-one"); err != nil {
		t.Fatalf("the credential could not be created: %v", err)
	}
	if _, err := vault.Create(context.Background(), "user-2", "openai", "personal", "sk-two"); err != nil {
		t.Errorf("the credential could not be created: %v", err)
	}
}

func TestACredentialMovedToAnotherOwnerFailsToDecrypt(t *testing.T) {
	database := newMemoryDatabase()
	vault, _ := NewPostgres(database, testKeyring(t))

	credential, err := vault.Create(context.Background(), "user-1", "openai", "personal", "sk-secret-value")
	if err != nil {
		t.Fatalf("the credential could not be created: %v", err)
	}

	// The row is moved to another account, as a tampered database would.
	database.rows[credential.ID]["user_id"] = "user-2"

	if _, err := vault.Secret(context.Background(), "user-2", credential.ID); !errors.Is(err, crypto.ErrDecryptFailed) {
		t.Errorf("error = %v, want %v", err, crypto.ErrDecryptFailed)
	}
}

func TestACredentialMovedToAnotherProviderFailsToDecrypt(t *testing.T) {
	database := newMemoryDatabase()
	vault, _ := NewPostgres(database, testKeyring(t))

	credential, err := vault.Create(context.Background(), "user-1", "openai", "personal", "sk-secret-value")
	if err != nil {
		t.Fatalf("the credential could not be created: %v", err)
	}

	database.rows[credential.ID]["provider"] = "gemini"

	if _, err := vault.Secret(context.Background(), "user-1", credential.ID); !errors.Is(err, crypto.ErrDecryptFailed) {
		t.Errorf("error = %v, want %v", err, crypto.ErrDecryptFailed)
	}
}

func TestSecretForFindsTheCredentialByLabel(t *testing.T) {
	database := newMemoryDatabase()
	vault, _ := NewPostgres(database, testKeyring(t))

	if _, err := vault.Create(context.Background(), "user-1", "openai", "personal", "sk-one"); err != nil {
		t.Fatalf("the credential could not be created: %v", err)
	}
	if _, err := vault.Create(context.Background(), "user-1", "openai", "work", "sk-two"); err != nil {
		t.Fatalf("the credential could not be created: %v", err)
	}

	secret, err := vault.SecretFor(context.Background(), "user-1", "openai", "work")
	if err != nil {
		t.Fatalf("the secret could not be read: %v", err)
	}
	if secret != "sk-two" {
		t.Errorf("secret = %q, want sk-two", secret)
	}
}

func TestSecretForFallsBackToTheOnlyCredential(t *testing.T) {
	database := newMemoryDatabase()
	vault, _ := NewPostgres(database, testKeyring(t))

	if _, err := vault.Create(context.Background(), "user-1", "openai", "personal", "sk-one"); err != nil {
		t.Fatalf("the credential could not be created: %v", err)
	}

	secret, err := vault.SecretFor(context.Background(), "user-1", "openai", "")
	if err != nil {
		t.Fatalf("the secret could not be read: %v", err)
	}
	if secret != "sk-one" {
		t.Errorf("secret = %q, want sk-one", secret)
	}
}

func TestSecretForRefusesAnotherUsersCredential(t *testing.T) {
	database := newMemoryDatabase()
	vault, _ := NewPostgres(database, testKeyring(t))

	if _, err := vault.Create(context.Background(), "user-1", "openai", "personal", "sk-one"); err != nil {
		t.Fatalf("the credential could not be created: %v", err)
	}

	if _, err := vault.SecretFor(context.Background(), "user-2", "openai", "personal"); !errors.Is(err, ErrNotFound) {
		t.Errorf("error = %v, want %v", err, ErrNotFound)
	}
}

func TestCreateRefusesAnEmptyLabel(t *testing.T) {
	database := newMemoryDatabase()
	vault, _ := NewPostgres(database, testKeyring(t))

	if _, err := vault.Create(context.Background(), "user-1", "openai", "  ", "sk-one"); !errors.Is(err, ErrInvalidLabel) {
		t.Errorf("error = %v, want %v", err, ErrInvalidLabel)
	}
}

func TestCreateRefusesAnEmptyProvider(t *testing.T) {
	database := newMemoryDatabase()
	vault, _ := NewPostgres(database, testKeyring(t))

	if _, err := vault.Create(context.Background(), "user-1", "", "personal", "sk-one"); !errors.Is(err, ErrInvalidProvider) {
		t.Errorf("error = %v, want %v", err, ErrInvalidProvider)
	}
}

func TestAVaultWithoutAKeyringIsRefused(t *testing.T) {
	if _, err := NewPostgres(newMemoryDatabase(), nil); !errors.Is(err, ErrNoKeyring) {
		t.Errorf("error = %v, want %v", err, ErrNoKeyring)
	}
}

func TestAFailureReasonIsShortAndSingleLined(t *testing.T) {
	database := newMemoryDatabase()
	vault, _ := NewPostgres(database, testKeyring(t))

	credential, err := vault.Create(context.Background(), "user-1", "openai", "personal", "sk-one")
	if err != nil {
		t.Fatalf("the credential could not be created: %v", err)
	}

	if err := vault.MarkFailed(context.Background(), "user-1", credential.ID, "line one\nline two"); err != nil {
		t.Fatalf("the failure could not be recorded: %v", err)
	}
	stored, _ := vault.Get(context.Background(), "user-1", credential.ID)
	if strings.Contains(stored.LastError, "\n") {
		t.Errorf("the reason = %q, want it on one line", stored.LastError)
	}
}

func TestMarkVerifiedRecordsTheTime(t *testing.T) {
	database := newMemoryDatabase()
	vault, _ := NewPostgres(database, testKeyring(t))

	credential, err := vault.Create(context.Background(), "user-1", "openai", "personal", "sk-one")
	if err != nil {
		t.Fatalf("the credential could not be created: %v", err)
	}

	if err := vault.MarkVerified(context.Background(), "user-1", credential.ID); err != nil {
		t.Fatalf("the verification could not be recorded: %v", err)
	}
	stored, _ := vault.Get(context.Background(), "user-1", credential.ID)
	if stored.Status != "verified" {
		t.Errorf("status = %q, want verified", stored.Status)
	}
	if stored.LastVerifiedAt == nil {
		t.Error("the verification time was not recorded")
	}
}

func TestTheSealedFormIsBoundToTheRecord(t *testing.T) {
	database := newMemoryDatabase()
	vault, _ := NewPostgres(database, testKeyring(t))

	if _, err := vault.Create(context.Background(), "user-1", "openai", "personal", "sk-one"); err != nil {
		t.Fatalf("the credential could not be created: %v", err)
	}
	for _, row := range database.rows {
		ciphertext, _ := row["ciphertext"].(string)
		wrapped, _ := row["wrapped_dek"].(string)
		nonce, _ := row["nonce"].(string)
		if !strings.HasPrefix(ciphertext, `\x`) || !strings.HasPrefix(wrapped, `\x`) || !strings.HasPrefix(nonce, `\x`) {
			t.Errorf("the sealed form = %q %q %q, want hex with the \\x prefix", ciphertext, wrapped, nonce)
		}
	}
}
