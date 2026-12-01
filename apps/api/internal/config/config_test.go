package config

import (
	"bytes"
	"encoding/base64"
	"strings"
	"testing"
	"time"
)

func TestLoadDefaults(t *testing.T) {
	cfg, err := Load()
	if err != nil {
		t.Fatalf("Load() error = %v", err)
	}
	if cfg.Environment != EnvironmentDevelopment {
		t.Errorf("Environment = %q, want %q", cfg.Environment, EnvironmentDevelopment)
	}
	if cfg.Addr != ":8080" {
		t.Errorf("Addr = %q, want %q", cfg.Addr, ":8080")
	}
	if cfg.RequestTimeout != 60*time.Second {
		t.Errorf("RequestTimeout = %s, want 60s", cfg.RequestTimeout)
	}
	if len(cfg.AllowedOrigins) != 1 || cfg.AllowedOrigins[0] != "http://localhost:5173" {
		t.Errorf("AllowedOrigins = %v, want [http://localhost:5173]", cfg.AllowedOrigins)
	}
}

func TestLoadRejectsInvalidEnvironment(t *testing.T) {
	t.Setenv("CHYME_ENV", "staging")
	if _, err := Load(); err == nil {
		t.Fatal("Load() error = nil, want an error for an unknown environment")
	}
}

func TestLoadRejectsInvalidDuration(t *testing.T) {
	t.Setenv("CHYME_REQUEST_TIMEOUT", "soon")
	if _, err := Load(); err == nil {
		t.Fatal("Load() error = nil, want an error for a malformed duration")
	}
}

func TestLoadRejectsNonAbsoluteURL(t *testing.T) {
	t.Setenv("ACE_ID_ISSUER", "identity.ace-base.cc")
	_, err := Load()
	if err == nil {
		t.Fatal("Load() error = nil, want an error for a relative issuer URL")
	}
	if !strings.Contains(err.Error(), "ACE_ID_ISSUER") {
		t.Errorf("error = %v, want it to name ACE_ID_ISSUER", err)
	}
}

func TestLoadRejectsInvalidMasterKey(t *testing.T) {
	t.Setenv("CHYME_MASTER_KEY", base64.StdEncoding.EncodeToString([]byte("too short")))
	if _, err := Load(); err == nil {
		t.Fatal("Load() error = nil, want an error for a master key of the wrong length")
	}
}

func TestDecodeMasterKey(t *testing.T) {
	encoded := base64.StdEncoding.EncodeToString(make([]byte, 32))
	key, err := DecodeMasterKey(encoded)
	if err != nil {
		t.Fatalf("DecodeMasterKey() error = %v", err)
	}
	if len(key) != 32 {
		t.Errorf("len(key) = %d, want 32", len(key))
	}
}

func TestSplitList(t *testing.T) {
	got := splitList(" https://a.example , ,https://b.example ")
	if len(got) != 2 || got[0] != "https://a.example" || got[1] != "https://b.example" {
		t.Errorf("splitList() = %v, want two trimmed origins", got)
	}
	if splitList("   ") != nil {
		t.Error("splitList() on blank input should return nil")
	}
}

func TestLoadDecodesTheMasterKey(t *testing.T) {
	encoded := base64.StdEncoding.EncodeToString(make([]byte, 32))
	t.Setenv("CHYME_MASTER_KEY", encoded)
	t.Setenv("CHYME_MASTER_KEY_VERSION", "v1")

	cfg, err := Load()
	if err != nil {
		t.Fatalf("Load() error = %v", err)
	}
	key, ok := cfg.MasterKeys["v1"]
	if !ok {
		t.Fatal("the master key was not loaded")
	}
	if len(key) != 32 {
		t.Errorf("len(key) = %d, want 32", len(key))
	}
}

func TestLoadAcceptsAKeyring(t *testing.T) {
	first := base64.StdEncoding.EncodeToString(bytes.Repeat([]byte{1}, 32))
	second := base64.StdEncoding.EncodeToString(bytes.Repeat([]byte{2}, 32))
	t.Setenv("CHYME_MASTER_KEYS", "v1:"+first+",v2:"+second)
	t.Setenv("CHYME_MASTER_KEY_VERSION", "v2")

	cfg, err := Load()
	if err != nil {
		t.Fatalf("Load() error = %v", err)
	}
	if len(cfg.MasterKeys) != 2 {
		t.Fatalf("len(MasterKeys) = %d, want 2", len(cfg.MasterKeys))
	}
	if _, ok := cfg.MasterKeys["v1"]; !ok {
		t.Error("the previous key version was dropped")
	}
}

func TestLoadRejectsAMalformedKeyring(t *testing.T) {
	t.Setenv("CHYME_MASTER_KEYS", "v1:not-base64!!")
	if _, err := Load(); err == nil {
		t.Fatal("Load() error = nil, want a rejection of a malformed keyring entry")
	}
}

func TestLoadRejectsAMalformedKeyringEntry(t *testing.T) {
	t.Setenv("CHYME_MASTER_KEYS", "v1")
	if _, err := Load(); err == nil {
		t.Fatal("Load() error = nil, want a rejection of an entry without a key")
	}
}

func TestLoadRejectsAnActiveVersionWithoutAKey(t *testing.T) {
	encoded := base64.StdEncoding.EncodeToString(make([]byte, 32))
	t.Setenv("CHYME_MASTER_KEYS", "v1:"+encoded)
	t.Setenv("CHYME_MASTER_KEY_VERSION", "v2")

	if _, err := Load(); err == nil {
		t.Fatal("Load() error = nil, want a rejection when the active version has no key")
	}
}
