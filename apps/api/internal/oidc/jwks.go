package oidc

import (
	"context"
	"crypto"
	"crypto/ecdsa"
	"crypto/ed25519"
	"crypto/elliptic"
	"crypto/rsa"
	"crypto/sha256"
	"crypto/sha512"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"math/big"
	"strings"
	"time"
)

// verificationKey is a public key published by the identity provider.
type verificationKey interface {
	// verify checks a signature over the signing input.
	verify(signingInput, signature []byte, algorithm string) error
	// algorithm returns the algorithm the key is published for, if any.
	algorithm() string
}

// DefaultAllowedAlgorithms lists the signing algorithms Chyme accepts.
//
// Only asymmetric algorithms appear here. "none" is never accepted, and the
// HMAC family is refused because a client secret must never be usable as a
// verification key. The list mirrors the official Ace ID SDK.
var DefaultAllowedAlgorithms = []string{
	"RS256", "RS384", "RS512",
	"PS256", "PS384", "PS512",
	"ES256", "ES384", "ES512",
	"EdDSA",
}

// isAsymmetricAlgorithm reports whether an algorithm is acceptable.
func isAsymmetricAlgorithm(algorithm string) bool {
	switch algorithm {
	case "RS256", "RS384", "RS512",
		"PS256", "PS384", "PS512",
		"ES256", "ES384", "ES512",
		"EdDSA":
		return true
	default:
		return false
	}
}

// jwkSet is the JSON Web Key Set published by the provider.
type jwkSet struct {
	Keys []jsonWebKey `json:"keys"`
}

// jsonWebKey is one published key.
type jsonWebKey struct {
	KeyType string `json:"kty"`
	KeyID   string `json:"kid"`
	Use     string `json:"use"`
	Alg     string `json:"alg"`
	// RSA members.
	Modulus  string `json:"n"`
	Exponent string `json:"e"`
	// Elliptic curve members.
	Curve string `json:"crv"`
	X     string `json:"x"`
	Y     string `json:"y"`
}

// keyFor returns the key that signed a token.
//
// An unknown key id triggers one forced refresh of the key set, so a rotated
// signing key is picked up without a restart. The refresh is throttled so a
// burst of unknown key ids cannot be turned into a burst of provider
// requests.
func (v *Verifier) keyFor(ctx context.Context, keyID, algorithm string) (verificationKey, error) {
	keys, err := v.keySet(ctx, false)
	if err != nil {
		return nil, err
	}

	if key, ok := matchKey(keys, keyID, algorithm); ok {
		return key, nil
	}

	refreshed, err := v.keySet(ctx, true)
	if err != nil {
		return nil, err
	}
	if key, ok := matchKey(refreshed, keyID, algorithm); ok {
		return key, nil
	}
	return nil, ErrUnknownKey
}

// matchKey finds the published key for a key id and algorithm.
//
// When the token names no key id, a key set with exactly one usable key is
// accepted; anything more ambiguous is refused rather than guessed.
func matchKey(keys map[string]verificationKey, keyID, algorithm string) (verificationKey, bool) {
	if keyID != "" {
		key, ok := keys[keyID]
		if !ok {
			return nil, false
		}
		if published := key.algorithm(); published != "" && published != algorithm {
			return nil, false
		}
		return key, true
	}

	var candidate verificationKey
	for _, key := range keys {
		if published := key.algorithm(); published != "" && published != algorithm {
			continue
		}
		if candidate != nil {
			return nil, false
		}
		candidate = key
	}
	if candidate == nil {
		return nil, false
	}
	return candidate, true
}

// keySet returns the published keys, refreshing them when asked or when the
// cached copy has expired.
func (v *Verifier) keySet(ctx context.Context, force bool) (map[string]verificationKey, error) {
	v.mu.Lock()
	defer v.mu.Unlock()

	fresh := v.keys != nil && time.Since(v.keysAt) < v.cacheTTL
	if fresh && !force {
		return v.keys, nil
	}
	if force {
		// Throttle forced refreshes so unknown key ids cannot be used to
		// hammer the provider.
		if time.Since(v.lastRefresh) < forcedRefreshCooldown {
			return v.keys, nil
		}
	}

	document, err := v.metadataLocked(ctx)
	if err != nil {
		if v.keys != nil {
			return v.keys, nil
		}
		return nil, err
	}

	keys, err := fetchKeySet(ctx, v.http, document.JWKSURI)
	if err != nil {
		if v.keys != nil {
			return v.keys, nil
		}
		return nil, fmt.Errorf("%w: signing keys could not be read: %v", ErrProviderUnavailable, err)
	}

	v.keys = keys
	v.keysAt = time.Now()
	v.lastRefresh = time.Now()
	return v.keys, nil
}

// metadataLocked returns the discovery document while the cache lock is held.
func (v *Verifier) metadataLocked(ctx context.Context) (*Metadata, error) {
	if v.metadata != nil && time.Since(v.metadataAt) < v.cacheTTL {
		return v.metadata, nil
	}
	document, err := v.fetchMetadata(ctx)
	if err != nil {
		if v.metadata != nil {
			return v.metadata, nil
		}
		return nil, err
	}
	v.metadata = document
	v.metadataAt = time.Now()
	return document, nil
}

// fetchKeySet downloads and parses the provider's key set.
func fetchKeySet(ctx context.Context, client httpDoer, jwksURI string) (map[string]verificationKey, error) {
	body, err := getJSONWith(ctx, client, jwksURI, maxKeySetBytes)
	if err != nil {
		return nil, err
	}

	var set jwkSet
	if err := json.Unmarshal(body, &set); err != nil {
		return nil, fmt.Errorf("key set is not valid JSON")
	}

	keys := make(map[string]verificationKey, len(set.Keys))
	for _, published := range set.Keys {
		key, err := parseKey(published)
		if err != nil {
			continue
		}
		if published.Use != "" && published.Use != "sig" {
			continue
		}
		identifier := published.KeyID
		if identifier == "" {
			// A key without an id is only usable when it is the only one.
			identifier = ""
		}
		if _, exists := keys[identifier]; exists {
			continue
		}
		keys[identifier] = key
	}
	return keys, nil
}

// parseKey converts a published key into a verification key.
func parseKey(published jsonWebKey) (verificationKey, error) {
	switch published.KeyType {
	case "RSA":
		modulus, err := base64.RawURLEncoding.DecodeString(published.Modulus)
		if err != nil {
			return nil, fmt.Errorf("rsa modulus is not valid base64url")
		}
		exponent, err := base64.RawURLEncoding.DecodeString(published.Exponent)
		if err != nil {
			return nil, fmt.Errorf("rsa exponent is not valid base64url")
		}
		key := &rsaKey{
			modulus:  new(big.Int).SetBytes(modulus),
			exponent: int(new(big.Int).SetBytes(exponent).Int64()),
			alg:      published.Alg,
		}
		if key.exponent <= 0 {
			return nil, fmt.Errorf("rsa exponent is invalid")
		}
		return key, nil
	case "EC":
		curve, err := curveFor(published.Curve)
		if err != nil {
			return nil, err
		}
		x, err := base64.RawURLEncoding.DecodeString(published.X)
		if err != nil {
			return nil, fmt.Errorf("ec x coordinate is not valid base64url")
		}
		y, err := base64.RawURLEncoding.DecodeString(published.Y)
		if err != nil {
			return nil, fmt.Errorf("ec y coordinate is not valid base64url")
		}
		key := &ecdsaKey{
			curve: curve,
			x:     new(big.Int).SetBytes(x),
			y:     new(big.Int).SetBytes(y),
			alg:   published.Alg,
		}
		if !curve.IsOnCurve(key.x, key.y) {
			return nil, fmt.Errorf("ec point is not on the curve")
		}
		return key, nil
	case "OKP":
		if published.Curve != "Ed25519" {
			return nil, fmt.Errorf("unsupported okp curve %q", published.Curve)
		}
		raw, err := base64.RawURLEncoding.DecodeString(published.X)
		if err != nil {
			return nil, fmt.Errorf("okp key is not valid base64url")
		}
		if len(raw) != ed25519.PublicKeySize {
			return nil, fmt.Errorf("okp key has the wrong length")
		}
		return &ed25519Key{key: ed25519.PublicKey(raw), alg: published.Alg}, nil
	default:
		return nil, fmt.Errorf("unsupported key type %q", published.KeyType)
	}
}

// curveFor maps a JWK curve name to an elliptic curve.
func curveFor(name string) (elliptic.Curve, error) {
	switch name {
	case "P-256":
		return elliptic.P256(), nil
	case "P-384":
		return elliptic.P384(), nil
	case "P-521":
		return elliptic.P521(), nil
	default:
		return nil, fmt.Errorf("unsupported curve %q", name)
	}
}

// rsaKey verifies RSASSA-PKCS1-v1_5 and RSASSA-PSS signatures.
type rsaKey struct {
	modulus  *big.Int
	exponent int
	alg      string
}

func (k *rsaKey) algorithm() string { return k.alg }

func (k *rsaKey) verify(signingInput, signature []byte, algorithm string) error {
	digest, hashID, err := digestFor(algorithm, signingInput)
	if err != nil {
		return err
	}
	publicKey := &rsa.PublicKey{N: k.modulus, E: k.exponent}
	if strings.HasPrefix(algorithm, "PS") {
		return rsa.VerifyPSS(publicKey, hashID, digest, signature, &rsa.PSSOptions{
			SaltLength: rsa.PSSSaltLengthEqualsHash,
			Hash:       hashID,
		})
	}
	return rsa.VerifyPKCS1v15(publicKey, hashID, digest, signature)
}

// ecdsaKey verifies ECDSA signatures.
type ecdsaKey struct {
	curve elliptic.Curve
	x     *big.Int
	y     *big.Int
	alg   string
}

func (k *ecdsaKey) algorithm() string { return k.alg }

func (k *ecdsaKey) verify(signingInput, signature []byte, algorithm string) error {
	digest, _, err := digestFor(algorithm, signingInput)
	if err != nil {
		return err
	}
	publicKey := &ecdsa.PublicKey{Curve: k.curve, X: k.x, Y: k.y}
	if !ecdsa.VerifyASN1(publicKey, digest, signature) {
		return fmt.Errorf("ecdsa signature does not verify")
	}
	return nil
}

// ed25519Key verifies EdDSA signatures.
type ed25519Key struct {
	key ed25519.PublicKey
	alg string
}

func (k *ed25519Key) algorithm() string { return k.alg }

func (k *ed25519Key) verify(signingInput, signature []byte, _ string) error {
	if !ed25519.Verify(k.key, signingInput, signature) {
		return fmt.Errorf("ed25519 signature does not verify")
	}
	return nil
}

// digestFor hashes the signing input for an algorithm.
func digestFor(algorithm string, signingInput []byte) ([]byte, crypto.Hash, error) {
	switch algorithm {
	case "RS256", "PS256", "ES256":
		sum := sha256.Sum256(signingInput)
		return sum[:], crypto.SHA256, nil
	case "RS384", "PS384", "ES384":
		sum := sha512.Sum384(signingInput)
		return sum[:], crypto.SHA384, nil
	case "RS512", "PS512", "ES512":
		sum := sha512.Sum512(signingInput)
		return sum[:], crypto.SHA512, nil
	case "EdDSA":
		sum := sha256.Sum256(signingInput)
		return sum[:], crypto.SHA256, nil
	default:
		return nil, 0, fmt.Errorf("unsupported algorithm %q", algorithm)
	}
}
