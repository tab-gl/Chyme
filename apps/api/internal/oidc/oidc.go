// Package oidc verifies the OpenID Connect tokens that Ace ID issues.
//
// Chyme authenticates with a public OIDC client (Authorization Code + PKCE),
// so the API never holds a client secret and never exchanges authorization
// codes. Its only job is to take the bearer token the browser presents and
// decide, on its own, which identity that token belongs to.
//
// The implementation is deliberately small and explicit:
//
//   - the discovery document is fetched from the issuer and cached;
//   - the JWKS is fetched from the advertised jwks_uri and cached, with a
//     single forced refresh when an unknown key id is presented;
//   - tokens are verified against those keys using asymmetric algorithms
//     only. An HMAC-signed token would prove nothing, because the "key"
//     would be a shared secret that proves no issuer;
//   - the issuer, audience, expiry and subject are checked exactly as the
//     official Ace ID SDK checks them.
//
// When the issuer issues an opaque (non-JWT) access token, the identity is
// resolved through the advertised UserInfo endpoint instead. The subject is
// always taken from the provider — never from the caller.
package oidc

import (
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"sync"
	"time"
)

// Errors reported by the verifier.
//
// They are deliberately coarse: the API turns them into status codes, and a
// detailed reason would tell an attacker which part of the token was wrong.
var (
	// ErrInvalidToken means the token is malformed or its signature is wrong.
	ErrInvalidToken = errors.New("chyme: token is not valid")
	// ErrExpiredToken means the token is no longer within its validity window.
	ErrExpiredToken = errors.New("chyme: token has expired")
	// ErrWrongIssuer means the token was issued by a different provider.
	ErrWrongIssuer = errors.New("chyme: token was issued by another issuer")
	// ErrWrongAudience means the token was not issued for this client.
	ErrWrongAudience = errors.New("chyme: token was not issued for this client")
	// ErrUnsupportedAlgorithm means the token uses a signing algorithm that
	// is not accepted, including "none" and every HMAC variant.
	ErrUnsupportedAlgorithm = errors.New("chyme: token signing algorithm is not accepted")
	// ErrUnknownKey means no published key matches the token's key id.
	ErrUnknownKey = errors.New("chyme: signing key is unknown")
	// ErrProviderUnavailable means the identity provider could not be
	// reached or answered with something unusable.
	ErrProviderUnavailable = errors.New("chyme: identity provider is unavailable")
	// ErrMissingSubject means the token carries no identity subject.
	ErrMissingSubject = errors.New("chyme: token carries no subject")
)

// Identity is the verified identity behind a bearer token.
//
// Only the provider fills these fields. Nothing here is ever taken from a
// request body, a query parameter, or a client-supplied identifier.
type Identity struct {
	// Subject is the Ace ID `sub` claim — the only stable user identifier.
	Subject string
	// Email is the account email, when the provider released it.
	Email string
	// EmailVerified reports whether the provider verified the email.
	EmailVerified bool
	// Name is the display name, when the provider released it.
	Name string
	// Picture is the avatar URL, when the provider released it.
	Picture string
	// Scopes are the scopes the token was granted.
	Scopes []string
	// Issuer is the provider that issued the token.
	Issuer string
	// ExpiresAt is the moment the token stops being valid.
	ExpiresAt time.Time
}

// Config configures a Verifier.
type Config struct {
	// Issuer is the OIDC issuer URL. It must be an HTTPS URL.
	Issuer string
	// Audiences lists the audiences accepted for this API. A token must name
	// at least one of them. It defaults to a single entry.
	Audiences []string
	// HTTPClient performs the discovery, JWKS and UserInfo requests.
	// A client with a sane timeout is created when this is nil.
	HTTPClient *http.Client
	// ClockSkew is the tolerated clock difference for time-based claims.
	// It defaults to 60 seconds, matching the Ace ID SDK.
	ClockSkew time.Duration
	// CacheTTL is how long the discovery document and the key set are reused.
	// It defaults to 5 minutes.
	CacheTTL time.Duration
	// AllowedAlgorithms narrows the accepted signing algorithms. It defaults
	// to the asymmetric allowlist used by the Ace ID SDK.
	AllowedAlgorithms []string
	// UserInfoEnabled allows resolving an opaque access token through the
	// advertised UserInfo endpoint.
	UserInfoEnabled bool
}

// Verifier validates bearer tokens against an OIDC provider.
//
// A Verifier is safe for concurrent use.
type Verifier struct {
	issuer            string
	audiences         []string
	http              *http.Client
	clockSkew         time.Duration
	cacheTTL          time.Duration
	allowedAlgorithms map[string]struct{}
	userInfoEnabled   bool

	mu          sync.Mutex
	metadata    *Metadata
	metadataAt  time.Time
	keys        map[string]verificationKey
	keysAt      time.Time
	lastRefresh time.Time
}

// NewVerifier builds a verifier for the given configuration.
//
// The issuer and the accepted audiences are validated here so a
// misconfiguration fails at start-up rather than at the first request.
func NewVerifier(cfg Config) (*Verifier, error) {
	issuer, err := NormalizeIssuer(cfg.Issuer)
	if err != nil {
		return nil, err
	}

	audiences := make([]string, 0, len(cfg.Audiences))
	for _, audience := range cfg.Audiences {
		trimmed := strings.TrimSpace(audience)
		if trimmed == "" {
			continue
		}
		audiences = append(audiences, trimmed)
	}
	if len(audiences) == 0 {
		return nil, fmt.Errorf("chyme: at least one accepted audience is required")
	}

	algorithms := cfg.AllowedAlgorithms
	if len(algorithms) == 0 {
		algorithms = DefaultAllowedAlgorithms
	}
	allowed := make(map[string]struct{}, len(algorithms))
	for _, algorithm := range algorithms {
		if !isAsymmetricAlgorithm(algorithm) {
			return nil, fmt.Errorf("chyme: signing algorithm %q is not an asymmetric algorithm", algorithm)
		}
		allowed[algorithm] = struct{}{}
	}

	client := cfg.HTTPClient
	if client == nil {
		client = &http.Client{Timeout: 10 * time.Second}
	}

	clockSkew := cfg.ClockSkew
	if clockSkew <= 0 {
		clockSkew = DefaultClockSkew
	}
	cacheTTL := cfg.CacheTTL
	if cacheTTL <= 0 {
		cacheTTL = DefaultCacheTTL
	}

	return &Verifier{
		issuer:            issuer,
		audiences:         audiences,
		http:              client,
		clockSkew:         clockSkew,
		cacheTTL:          cacheTTL,
		allowedAlgorithms: allowed,
		userInfoEnabled:   cfg.UserInfoEnabled,
	}, nil
}

// Issuer returns the normalized issuer the verifier trusts.
// Probe fetches and validates the discovery document without touching the
// caches: a readiness check must report what the provider is doing now. It
// fails when the provider cannot be reached or the document does not
// describe this issuer.
func (v *Verifier) Probe(ctx context.Context) error {
	_, err := v.fetchMetadata(ctx)
	return err
}

func (v *Verifier) Issuer() string { return v.issuer }

// Verify checks a bearer token and returns the identity it carries.
//
// The token is verified against the provider's published keys. Every check —
// signature, issuer, audience, expiry and subject — must pass; there is no
// partial acceptance.
func (v *Verifier) Verify(ctx context.Context, rawToken string) (*Identity, error) {
	rawToken = strings.TrimSpace(rawToken)
	if rawToken == "" {
		return nil, ErrInvalidToken
	}

	parsed, err := parseJWT(rawToken)
	if err != nil {
		return nil, err
	}

	if _, ok := v.allowedAlgorithms[parsed.header.Algorithm]; !ok {
		return nil, ErrUnsupportedAlgorithm
	}

	signature, err := base64.RawURLEncoding.DecodeString(parsed.signatureSegment)
	if err != nil {
		return nil, ErrInvalidToken
	}

	key, err := v.keyFor(ctx, parsed.header.KeyID, parsed.header.Algorithm)
	if err != nil {
		return nil, err
	}

	if err := key.verify(parsed.signingInput, signature, parsed.header.Algorithm); err != nil {
		return nil, ErrInvalidToken
	}

	return v.identityFromClaims(parsed.claims)
}

// Resolve returns the identity behind a bearer token.
//
// A JWT is verified locally. An opaque access token is resolved through the
// UserInfo endpoint advertised by the provider, which validates the token
// server-side. Either way the subject comes from the provider.
func (v *Verifier) Resolve(ctx context.Context, rawToken string) (*Identity, error) {
	rawToken = strings.TrimSpace(rawToken)
	if rawToken == "" {
		return nil, ErrInvalidToken
	}
	if looksLikeJWT(rawToken) {
		return v.Verify(ctx, rawToken)
	}
	if !v.userInfoEnabled {
		return nil, ErrInvalidToken
	}
	return v.resolveFromUserInfo(ctx, rawToken)
}

// identityFromClaims validates the claim set and maps it to an Identity.
func (v *Verifier) identityFromClaims(claims map[string]any) (*Identity, error) {
	issuer, _ := claims["iss"].(string)
	if issuer != v.issuer {
		return nil, ErrWrongIssuer
	}

	audiences, err := claimAudiences(claims["aud"])
	if err != nil {
		return nil, err
	}
	if !v.acceptsAudience(audiences) {
		return nil, ErrWrongAudience
	}
	// A token with more than one audience must name this client as the
	// authorized party, exactly as the Ace ID SDK requires.
	if len(audiences) > 1 {
		if azp, _ := claims["azp"].(string); azp != "" {
			if !v.acceptsAudience([]string{azp}) {
				return nil, ErrWrongAudience
			}
		} else {
			return nil, ErrWrongAudience
		}
	} else if azp, ok := claims["azp"].(string); ok && azp != "" {
		if !v.acceptsAudience([]string{azp}) {
			return nil, ErrWrongAudience
		}
	}

	expiry, err := claimTime(claims, "exp")
	if err != nil {
		return nil, ErrInvalidToken
	}
	issuedAt, err := claimTime(claims, "iat")
	if err != nil {
		return nil, ErrInvalidToken
	}
	notBefore, hasNotBefore, err := optionalClaimTime(claims, "nbf")
	if err != nil {
		return nil, ErrInvalidToken
	}

	now := time.Now()
	if now.After(expiry.Add(v.clockSkew)) {
		return nil, ErrExpiredToken
	}
	if issuedAt.After(now.Add(v.clockSkew)) {
		return nil, ErrInvalidToken
	}
	if hasNotBefore && notBefore.After(now.Add(v.clockSkew)) {
		return nil, ErrInvalidToken
	}

	subject, _ := claims["sub"].(string)
	if subject == "" {
		return nil, ErrMissingSubject
	}

	identity := &Identity{
		Subject:   subject,
		Issuer:    issuer,
		ExpiresAt: expiry,
	}
	if email, ok := claims["email"].(string); ok {
		identity.Email = email
	}
	if verified, ok := claims["email_verified"].(bool); ok {
		identity.EmailVerified = verified
	}
	if name, ok := claims["name"].(string); ok {
		identity.Name = name
	}
	if picture, ok := claims["picture"].(string); ok {
		identity.Picture = picture
	}
	if scope, ok := claims["scope"].(string); ok {
		identity.Scopes = strings.Fields(scope)
	}
	return identity, nil
}

// acceptsAudience reports whether any of the token's audiences is trusted.
func (v *Verifier) acceptsAudience(tokenAudiences []string) bool {
	for _, candidate := range tokenAudiences {
		for _, accepted := range v.audiences {
			if candidate == accepted {
				return true
			}
		}
	}
	return false
}

// claimAudiences normalises the `aud` claim, which may be a string or an
// array of strings.
func claimAudiences(value any) ([]string, error) {
	switch typed := value.(type) {
	case string:
		if typed == "" {
			return nil, ErrInvalidToken
		}
		return []string{typed}, nil
	case []any:
		audiences := make([]string, 0, len(typed))
		for _, item := range typed {
			text, ok := item.(string)
			if !ok || text == "" {
				return nil, ErrInvalidToken
			}
			audiences = append(audiences, text)
		}
		if len(audiences) == 0 {
			return nil, ErrInvalidToken
		}
		return audiences, nil
	default:
		return nil, ErrInvalidToken
	}
}

// claimTime reads a numeric date claim.
func claimTime(claims map[string]any, name string) (time.Time, error) {
	value, ok := claims[name].(float64)
	if !ok || value <= 0 {
		return time.Time{}, ErrInvalidToken
	}
	return time.Unix(int64(value), 0).UTC(), nil
}

// optionalClaimTime reads a numeric date claim that may be absent.
func optionalClaimTime(claims map[string]any, name string) (time.Time, bool, error) {
	raw, present := claims[name]
	if !present || raw == nil {
		return time.Time{}, false, nil
	}
	value, err := claimTime(claims, name)
	if err != nil {
		return time.Time{}, false, err
	}
	return value, true, nil
}
