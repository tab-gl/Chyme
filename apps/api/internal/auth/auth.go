// Package auth authorizes Chyme API requests with an Ace ID identity.
//
// The browser presents an Ace ID access token. This package turns that token
// into a verified identity and, from there, into the Chyme user that owns
// the data. The subject always comes from the provider: a client that sends a
// user id, an email, or a role in the request body is ignored, because those
// values are attacker-controlled.
package auth

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/tab-gl/chyme/apps/api/internal/oidc"
	"github.com/tab-gl/chyme/apps/api/internal/platform/httpx"
	"github.com/tab-gl/chyme/apps/api/internal/store"
)

// Principal is the verified caller of a request.
type Principal struct {
	// Identity is the Ace ID identity behind the presented token.
	Identity *oidc.Identity
	// User is the Chyme user that owns the data this request may touch.
	User *store.User
}

// Subject returns the Ace ID subject of the caller.
func (p *Principal) Subject() string {
	if p == nil || p.Identity == nil {
		return ""
	}
	return p.Identity.Subject
}

// UserID returns the Chyme identifier of the caller.
func (p *Principal) UserID() string {
	if p == nil || p.User == nil {
		return ""
	}
	return p.User.ID
}

// Directory provisions the Chyme user for a verified identity.
//
// The interface keeps the middleware independent of the storage engine and
// makes the ownership rule explicit: every authenticated request resolves to
// exactly one user row, keyed by the verified subject.
type Directory interface {
	EnsureUser(ctx context.Context, subject, email, displayName, avatarURL string) (*store.User, error)
}

// TokenVerifier resolves a bearer token into a verified identity.
type TokenVerifier interface {
	Resolve(ctx context.Context, rawToken string) (*oidc.Identity, error)
}

// ErrUnauthenticated is returned when a request carries no usable identity.
var ErrUnauthenticated = errors.New("chyme: the request is not authenticated")

// contextKey is the private key type used for request-scoped values.
type contextKey struct{ name string }

// principalKey carries the verified caller through the request.
var principalKey = &contextKey{name: "principal"}

// WithPrincipal stores the verified caller in a context.
func WithPrincipal(ctx context.Context, principal *Principal) context.Context {
	return context.WithValue(ctx, principalKey, principal)
}

// PrincipalFrom returns the verified caller stored in a context.
func PrincipalFrom(ctx context.Context) (*Principal, bool) {
	principal, ok := ctx.Value(principalKey).(*Principal)
	return principal, ok
}

// Require returns middleware that refuses any request without a valid Ace ID
// token or Chyme developer API key.
//
// The token is verified against the provider's published keys, and the
// caller is resolved to a Chyme user before the handler runs. A request that
// cannot be authorized never reaches a handler, so no handler has to repeat
// the ownership check. Developer keys are accepted when at least one
// resolver is supplied; they resolve against the database, not the identity
// provider.
func Require(verifier TokenVerifier, directory Directory, resolvers ...APIKeyResolver) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			token, ok := bearerToken(r.Header.Get("Authorization"))
			if !ok {
				httpx.WriteError(w, r, http.StatusUnauthorized, "missing_token",
					"This request needs an Ace ID access token or a Chyme API key.")
				return
			}

			if strings.HasPrefix(token, DeveloperKeyPrefix) {
				if len(resolvers) == 0 {
					httpx.WriteError(w, r, http.StatusUnauthorized, "invalid_token",
						"The Chyme API key was rejected.")
					return
				}
				var user *store.User
				var failure error
				for _, resolver := range resolvers {
					resolved, err := resolver.ResolveAPIKey(r.Context(), token)
					if err == nil {
						user = resolved
						break
					}
					failure = err
				}
				if user == nil {
					// A rejected key is the caller's problem; a database that
					// cannot be read is the server's.
					if failure == nil || errors.Is(failure, ErrKeyRejected) {
						httpx.WriteError(w, r, http.StatusUnauthorized, "invalid_token",
							"The Chyme API key was rejected.")
						return
					}
					httpx.WriteError(w, r, http.StatusServiceUnavailable, "identity_unavailable",
						"The Chyme account could not be prepared for this request.")
					return
				}
				next.ServeHTTP(w, r.WithContext(WithPrincipal(r.Context(), &Principal{
					Identity: nil,
					User:     user,
				})))
				return
			}

			identity, err := verifier.Resolve(r.Context(), token)
			if err != nil || identity == nil || identity.Subject == "" {
				httpx.WriteError(w, r, http.StatusUnauthorized, "invalid_token",
					"The Ace ID access token was rejected.")
				return
			}

			user, err := directory.EnsureUser(r.Context(), identity.Subject,
				identity.Email, identity.Name, identity.Picture)
			if err != nil {
				// The identity is valid but the account could not be
				// provisioned. This is a server-side problem, not a bad
				// token, so it is not reported as an authentication failure.
				httpx.WriteError(w, r, http.StatusServiceUnavailable, "identity_unavailable",
					"The Chyme account could not be prepared for this request.")
				return
			}

			next.ServeHTTP(w, r.WithContext(WithPrincipal(r.Context(), &Principal{
				Identity: identity,
				User:     user,
			})))
		})
	}
}

// bearerToken extracts the token from an Authorization header.
//
// Only the Bearer scheme is accepted. The token is never logged, never
// echoed, and never included in an error message.
func bearerToken(header string) (string, bool) {
	parts := strings.SplitN(strings.TrimSpace(header), " ", 2)
	if len(parts) != 2 {
		return "", false
	}
	if !strings.EqualFold(parts[0], "Bearer") {
		return "", false
	}
	token := strings.TrimSpace(parts[1])
	if token == "" {
		return "", false
	}
	return token, true
}

// TokenExpiry returns the moment the caller's token stops being valid.
func TokenExpiry(principal *Principal) time.Time {
	if principal == nil || principal.Identity == nil {
		return time.Time{}
	}
	return principal.Identity.ExpiresAt
}
