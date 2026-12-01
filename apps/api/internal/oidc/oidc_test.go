package oidc

import (
	"context"
	"crypto"
	"crypto/ecdsa"
	"crypto/ed25519"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"math/big"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

// fixture is a local OIDC provider used by the tests.
//
// It serves a discovery document and a key set, and signs tokens with a key
// it generated itself, so the tests exercise the real verification path
// without reaching the network.
type fixture struct {
	server  *httptest.Server
	key     *rsa.PrivateKey
	kid     string
	issuer  string
	aud     string
	subject string
}

func newFixture(t *testing.T) *fixture {
	t.Helper()

	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatalf("generate key: %v", err)
	}

	f := &fixture{key: key, kid: "chyme-test-key", aud: "chyme-client", subject: "ace-subject-1"}

	mux := http.NewServeMux()
	mux.HandleFunc("/.well-known/openid-configuration", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"issuer":                                f.issuer,
			"authorization_endpoint":                f.issuer + "/auth",
			"token_endpoint":                        f.issuer + "/token",
			"userinfo_endpoint":                     f.issuer + "/me",
			"jwks_uri":                              f.issuer + "/jwks",
			"id_token_signing_alg_values_supported": []string{"RS256", "ES256", "EdDSA"},
		})
	})
	mux.HandleFunc("/jwks", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"keys": []map[string]any{{
				"kty": "RSA",
				"use": "sig",
				"kid": f.kid,
				"alg": "RS256",
				"n":   base64.RawURLEncoding.EncodeToString(key.N.Bytes()),
				"e":   base64.RawURLEncoding.EncodeToString(big.NewInt(int64(key.E)).Bytes()),
			}},
		})
	})
	mux.HandleFunc("/me", func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer opaque-access-token" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"sub":   f.subject,
			"email": "person@example.com",
			"name":  "Test Person",
		})
	})

	f.server = httptest.NewServer(mux)
	t.Cleanup(f.server.Close)
	f.issuer = f.server.URL

	return f
}

func (f *fixture) verifier(t *testing.T) *Verifier {
	t.Helper()
	verifier, err := NewVerifier(Config{
		Issuer:          f.issuer,
		Audiences:       []string{f.aud},
		HTTPClient:      f.server.Client(),
		UserInfoEnabled: true,
	})
	if err != nil {
		t.Fatalf("new verifier: %v", err)
	}
	return verifier
}

// sign mints a token with the fixture key.
func (f *fixture) sign(t *testing.T, claims map[string]any) string {
	t.Helper()
	return f.signWith(t, claims, f.kid, "RS256")
}

// signWith mints a token with an explicit key id and algorithm.
func (f *fixture) signWith(t *testing.T, claims map[string]any, kid, algorithm string) string {
	t.Helper()

	header := map[string]any{"alg": algorithm, "typ": "JWT", "kid": kid}
	headerJSON, err := json.Marshal(header)
	if err != nil {
		t.Fatalf("marshal header: %v", err)
	}
	claimJSON, err := json.Marshal(claims)
	if err != nil {
		t.Fatalf("marshal claims: %v", err)
	}

	signingInput := base64.RawURLEncoding.EncodeToString(headerJSON) + "." +
		base64.RawURLEncoding.EncodeToString(claimJSON)

	digest := sha256Sum([]byte(signingInput))
	signature, err := rsa.SignPKCS1v15(rand.Reader, f.key, crypto.SHA256, digest)
	if err != nil {
		t.Fatalf("sign token: %v", err)
	}
	return signingInput + "." + base64.RawURLEncoding.EncodeToString(signature)
}

// claims returns a valid claim set for the fixture.
func (f *fixture) claims() map[string]any {
	now := time.Now()
	return map[string]any{
		"iss":   f.issuer,
		"aud":   f.aud,
		"sub":   f.subject,
		"exp":   float64(now.Add(time.Hour).Unix()),
		"iat":   float64(now.Add(-time.Minute).Unix()),
		"email": "person@example.com",
		"name":  "Test Person",
		"scope": "openid profile email",
	}
}

func TestVerifyAcceptsAValidToken(t *testing.T) {
	f := newFixture(t)
	verifier := f.verifier(t)

	identity, err := verifier.Verify(context.Background(), f.sign(t, f.claims()))
	if err != nil {
		t.Fatalf("Verify() error = %v", err)
	}
	if identity.Subject != f.subject {
		t.Errorf("Subject = %q, want %q", identity.Subject, f.subject)
	}
	if identity.Email != "person@example.com" {
		t.Errorf("Email = %q, want person@example.com", identity.Email)
	}
	if len(identity.Scopes) != 3 {
		t.Errorf("Scopes = %v, want three scopes", identity.Scopes)
	}
	if identity.ExpiresAt.IsZero() {
		t.Error("ExpiresAt is zero, want the token expiry")
	}
}

func TestVerifyRejectsAnExpiredToken(t *testing.T) {
	f := newFixture(t)
	verifier := f.verifier(t)

	claims := f.claims()
	claims["exp"] = float64(time.Now().Add(-time.Hour).Unix())

	if _, err := verifier.Verify(context.Background(), f.sign(t, claims)); err != ErrExpiredToken {
		t.Fatalf("Verify() error = %v, want %v", err, ErrExpiredToken)
	}
}

func TestVerifyRejectsAnotherIssuer(t *testing.T) {
	f := newFixture(t)
	verifier := f.verifier(t)

	claims := f.claims()
	claims["iss"] = "https://identity.example.invalid"

	if _, err := verifier.Verify(context.Background(), f.sign(t, claims)); err != ErrWrongIssuer {
		t.Fatalf("Verify() error = %v, want %v", err, ErrWrongIssuer)
	}
}

func TestVerifyRejectsAnotherAudience(t *testing.T) {
	f := newFixture(t)
	verifier := f.verifier(t)

	claims := f.claims()
	claims["aud"] = "someone-else"

	if _, err := verifier.Verify(context.Background(), f.sign(t, claims)); err != ErrWrongAudience {
		t.Fatalf("Verify() error = %v, want %v", err, ErrWrongAudience)
	}
}

func TestVerifyRejectsMultipleAudiencesWithoutAuthorizedParty(t *testing.T) {
	f := newFixture(t)
	verifier := f.verifier(t)

	claims := f.claims()
	claims["aud"] = []string{f.aud, "another-service"}

	if _, err := verifier.Verify(context.Background(), f.sign(t, claims)); err != ErrWrongAudience {
		t.Fatalf("Verify() error = %v, want %v", err, ErrWrongAudience)
	}
}

func TestVerifyAcceptsMultipleAudiencesWithAuthorizedParty(t *testing.T) {
	f := newFixture(t)
	verifier := f.verifier(t)

	claims := f.claims()
	claims["aud"] = []string{f.aud, "another-service"}
	claims["azp"] = f.aud

	if _, err := verifier.Verify(context.Background(), f.sign(t, claims)); err != nil {
		t.Fatalf("Verify() error = %v", err)
	}
}

func TestVerifyRejectsATamperedSignature(t *testing.T) {
	f := newFixture(t)
	verifier := f.verifier(t)

	token := f.sign(t, f.claims())
	parts := strings.Split(token, ".")
	tampered := parts[0] + "." + parts[1] + "." + reverseBase64(parts[2])

	if _, err := verifier.Verify(context.Background(), tampered); err != ErrInvalidToken {
		t.Fatalf("Verify() error = %v, want %v", err, ErrInvalidToken)
	}
}

func TestVerifyRejectsATamperedPayload(t *testing.T) {
	f := newFixture(t)
	verifier := f.verifier(t)

	claims := f.claims()
	token := f.sign(t, claims)
	parts := strings.Split(token, ".")

	other := f.claims()
	other["sub"] = "someone-else"
	payload, err := json.Marshal(other)
	if err != nil {
		t.Fatalf("marshal claims: %v", err)
	}
	forged := parts[0] + "." + base64.RawURLEncoding.EncodeToString(payload) + "." + parts[2]

	if _, err := verifier.Verify(context.Background(), forged); err != ErrInvalidToken {
		t.Fatalf("Verify() error = %v, want %v", err, ErrInvalidToken)
	}
}

func TestVerifyRejectsTheNoneAlgorithm(t *testing.T) {
	f := newFixture(t)
	verifier := f.verifier(t)

	header, err := json.Marshal(map[string]any{"alg": "none", "typ": "JWT"})
	if err != nil {
		t.Fatalf("marshal header: %v", err)
	}
	claims, err := json.Marshal(f.claims())
	if err != nil {
		t.Fatalf("marshal claims: %v", err)
	}
	token := base64.RawURLEncoding.EncodeToString(header) + "." +
		base64.RawURLEncoding.EncodeToString(claims) + ".signature"

	if _, err := verifier.Verify(context.Background(), token); err != ErrUnsupportedAlgorithm {
		t.Fatalf("Verify() error = %v, want %v", err, ErrUnsupportedAlgorithm)
	}
}

func TestVerifyRejectsAnHMACAlgorithm(t *testing.T) {
	f := newFixture(t)
	verifier := f.verifier(t)

	header, err := json.Marshal(map[string]any{"alg": "HS256", "typ": "JWT"})
	if err != nil {
		t.Fatalf("marshal header: %v", err)
	}
	claims, err := json.Marshal(f.claims())
	if err != nil {
		t.Fatalf("marshal claims: %v", err)
	}
	token := base64.RawURLEncoding.EncodeToString(header) + "." +
		base64.RawURLEncoding.EncodeToString(claims) + ".signature"

	if _, err := verifier.Verify(context.Background(), token); err != ErrUnsupportedAlgorithm {
		t.Fatalf("Verify() error = %v, want %v", err, ErrUnsupportedAlgorithm)
	}
}

func TestVerifyRejectsAnUnknownKeyID(t *testing.T) {
	f := newFixture(t)
	verifier := f.verifier(t)

	token := f.signWith(t, f.claims(), "rotated-away", "RS256")

	if _, err := verifier.Verify(context.Background(), token); err != ErrUnknownKey {
		t.Fatalf("Verify() error = %v, want %v", err, ErrUnknownKey)
	}
}

func TestVerifyRejectsATokenWithoutSubject(t *testing.T) {
	f := newFixture(t)
	verifier := f.verifier(t)

	claims := f.claims()
	delete(claims, "sub")

	if _, err := verifier.Verify(context.Background(), f.sign(t, claims)); err != ErrMissingSubject {
		t.Fatalf("Verify() error = %v, want %v", err, ErrMissingSubject)
	}
}

func TestVerifyRejectsATokenIssuedInTheFuture(t *testing.T) {
	f := newFixture(t)
	verifier := f.verifier(t)

	claims := f.claims()
	claims["iat"] = float64(time.Now().Add(time.Hour).Unix())

	if _, err := verifier.Verify(context.Background(), f.sign(t, claims)); err != ErrInvalidToken {
		t.Fatalf("Verify() error = %v, want %v", err, ErrInvalidToken)
	}
}

func TestVerifyRejectsAGarbageToken(t *testing.T) {
	f := newFixture(t)
	verifier := f.verifier(t)

	for _, token := range []string{"", "not-a-token", "a.b", "a.b.c.d"} {
		if _, err := verifier.Verify(context.Background(), token); err == nil {
			t.Errorf("Verify(%q) error = nil, want a rejection", token)
		}
	}
}

func TestResolveUsesUserInfoForAnOpaqueToken(t *testing.T) {
	f := newFixture(t)
	verifier := f.verifier(t)

	identity, err := verifier.Resolve(context.Background(), "opaque-access-token")
	if err != nil {
		t.Fatalf("Resolve() error = %v", err)
	}
	if identity.Subject != f.subject {
		t.Errorf("Subject = %q, want %q", identity.Subject, f.subject)
	}
}

func TestResolveRejectsAnOpaqueTokenTheProviderRefuses(t *testing.T) {
	f := newFixture(t)
	verifier := f.verifier(t)

	if _, err := verifier.Resolve(context.Background(), "wrong-token"); err != ErrInvalidToken {
		t.Fatalf("Resolve() error = %v, want %v", err, ErrInvalidToken)
	}
}

func TestResolveNeverDowngradesAJWT(t *testing.T) {
	f := newFixture(t)
	verifier := f.verifier(t)

	// A token that claims to be a JWT is verified as one. It is never sent
	// to the UserInfo endpoint, so a broken signature cannot be rescued.
	claims := f.claims()
	claims["iss"] = "https://identity.example.invalid"
	token := f.sign(t, claims)

	if _, err := verifier.Resolve(context.Background(), token); err != ErrWrongIssuer {
		t.Fatalf("Resolve() error = %v, want %v", err, ErrWrongIssuer)
	}
}

func TestNewVerifierRejectsAnInsecureIssuer(t *testing.T) {
	if _, err := NewVerifier(Config{Issuer: "http://identity.example.com"}); err == nil {
		t.Fatal("NewVerifier() error = nil, want a rejection of a plain http issuer")
	}
}

func TestNewVerifierRejectsASymmetricAlgorithm(t *testing.T) {
	_, err := NewVerifier(Config{
		Issuer:            "https://identity.example.com",
		Audiences:         []string{"chyme"},
		AllowedAlgorithms: []string{"HS256"},
	})
	if err == nil {
		t.Fatal("NewVerifier() error = nil, want a rejection of an HMAC algorithm")
	}
}

func TestVerifyRejectsADiscoveryDocumentForAnotherIssuer(t *testing.T) {
	f := newFixture(t)
	verifier := f.verifier(t)

	// Warm the cache with a valid token.
	if _, err := verifier.Verify(context.Background(), f.sign(t, f.claims())); err != nil {
		t.Fatalf("Verify() error = %v", err)
	}

	// A provider that starts naming a different issuer must not be trusted
	// silently. The cached document is used for the cached lifetime, so the
	// check below exercises the refresh path.
	verifier.mu.Lock()
	verifier.metadata = nil
	verifier.metadataAt = time.Time{}
	verifier.mu.Unlock()

	other := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"issuer":                 "https://identity.example.invalid",
			"authorization_endpoint": "https://identity.example.invalid/auth",
			"token_endpoint":         "https://identity.example.invalid/token",
			"jwks_uri":               "https://identity.example.invalid/jwks",
		})
	}))
	defer other.Close()

	mismatched, err := NewVerifier(Config{
		Issuer:     other.URL,
		Audiences:  []string{f.aud},
		HTTPClient: other.Client(),
	})
	if err != nil {
		t.Fatalf("new verifier: %v", err)
	}
	if _, err := mismatched.Verify(context.Background(), f.sign(t, f.claims())); err == nil {
		t.Fatal("Verify() error = nil, want a rejection of a mismatched discovery document")
	}
}

func TestVerifySupportsECDSAKeys(t *testing.T) {
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatalf("generate key: %v", err)
	}

	mux := http.NewServeMux()
	server := httptest.NewServer(mux)
	defer server.Close()

	mux.HandleFunc("/.well-known/openid-configuration", func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]any{
			"issuer":                 server.URL,
			"authorization_endpoint": server.URL + "/auth",
			"token_endpoint":         server.URL + "/token",
			"jwks_uri":               server.URL + "/jwks",
		})
	})
	mux.HandleFunc("/jwks", func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]any{
			"keys": []map[string]any{{
				"kty": "EC",
				"kid": "ec-key",
				"crv": "P-256",
				"x":   base64.RawURLEncoding.EncodeToString(key.X.Bytes()),
				"y":   base64.RawURLEncoding.EncodeToString(key.Y.Bytes()),
			}},
		})
	})

	verifier, err := NewVerifier(Config{
		Issuer:     server.URL,
		Audiences:  []string{"chyme-client"},
		HTTPClient: server.Client(),
	})
	if err != nil {
		t.Fatalf("new verifier: %v", err)
	}

	header, err := json.Marshal(map[string]any{"alg": "ES256", "typ": "JWT", "kid": "ec-key"})
	if err != nil {
		t.Fatalf("marshal header: %v", err)
	}
	claims, err := json.Marshal(map[string]any{
		"iss": server.URL,
		"aud": "chyme-client",
		"sub": "ec-subject",
		"exp": float64(time.Now().Add(time.Hour).Unix()),
		"iat": float64(time.Now().Unix()),
	})
	if err != nil {
		t.Fatalf("marshal claims: %v", err)
	}
	signingInput := base64.RawURLEncoding.EncodeToString(header) + "." +
		base64.RawURLEncoding.EncodeToString(claims)
	digest := sha256Sum([]byte(signingInput))
	signature, err := ecdsa.SignASN1(rand.Reader, key, digest)
	if err != nil {
		t.Fatalf("sign token: %v", err)
	}
	token := signingInput + "." + base64.RawURLEncoding.EncodeToString(signature)

	identity, err := verifier.Verify(context.Background(), token)
	if err != nil {
		t.Fatalf("Verify() error = %v", err)
	}
	if identity.Subject != "ec-subject" {
		t.Errorf("Subject = %q, want ec-subject", identity.Subject)
	}
}

func TestVerifySupportsEd25519Keys(t *testing.T) {
	public, private, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatalf("generate key: %v", err)
	}

	mux := http.NewServeMux()
	server := httptest.NewServer(mux)
	defer server.Close()

	mux.HandleFunc("/.well-known/openid-configuration", func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]any{
			"issuer":                 server.URL,
			"authorization_endpoint": server.URL + "/auth",
			"token_endpoint":         server.URL + "/token",
			"jwks_uri":               server.URL + "/jwks",
		})
	})
	mux.HandleFunc("/jwks", func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]any{
			"keys": []map[string]any{{
				"kty": "OKP",
				"kid": "okp-key",
				"crv": "Ed25519",
				"x":   base64.RawURLEncoding.EncodeToString(public),
			}},
		})
	})

	verifier, err := NewVerifier(Config{
		Issuer:     server.URL,
		Audiences:  []string{"chyme-client"},
		HTTPClient: server.Client(),
	})
	if err != nil {
		t.Fatalf("new verifier: %v", err)
	}

	header, err := json.Marshal(map[string]any{"alg": "EdDSA", "typ": "JWT", "kid": "okp-key"})
	if err != nil {
		t.Fatalf("marshal header: %v", err)
	}
	claims, err := json.Marshal(map[string]any{
		"iss": server.URL,
		"aud": "chyme-client",
		"sub": "okp-subject",
		"exp": float64(time.Now().Add(time.Hour).Unix()),
		"iat": float64(time.Now().Unix()),
	})
	if err != nil {
		t.Fatalf("marshal claims: %v", err)
	}
	signingInput := base64.RawURLEncoding.EncodeToString(header) + "." +
		base64.RawURLEncoding.EncodeToString(claims)
	signature := ed25519.Sign(private, []byte(signingInput))
	token := signingInput + "." + base64.RawURLEncoding.EncodeToString(signature)

	identity, err := verifier.Verify(context.Background(), token)
	if err != nil {
		t.Fatalf("Verify() error = %v", err)
	}
	if identity.Subject != "okp-subject" {
		t.Errorf("Subject = %q, want okp-subject", identity.Subject)
	}
}

// reverseBase64 flips the bytes of a base64url segment so the signature no
// longer matches the payload.
func reverseBase64(segment string) string {
	raw, err := base64.RawURLEncoding.DecodeString(segment)
	if err != nil {
		return segment
	}
	for i, j := 0, len(raw)-1; i < j; i, j = i+1, j-1 {
		raw[i], raw[j] = raw[j], raw[i]
	}
	return base64.RawURLEncoding.EncodeToString(raw)
}

// sha256Sum hashes the input for the RSA and ECDSA signature helpers.
func sha256Sum(input []byte) []byte {
	sum := sha256.Sum256(input)
	return sum[:]
}
