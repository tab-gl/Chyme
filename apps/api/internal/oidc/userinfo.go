package oidc

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
)

// maxUserInfoBytes bounds the size of a UserInfo response.
const maxUserInfoBytes = 64 << 10

// resolveFromUserInfo resolves an opaque access token through the provider's
// UserInfo endpoint.
//
// The provider validates the token; Chyme only reads the identity it returns.
// The subject is therefore still provider-supplied, and a token that the
// provider rejects never produces an identity.
func (v *Verifier) resolveFromUserInfo(ctx context.Context, rawToken string) (*Identity, error) {
	document, err := v.discovery(ctx)
	if err != nil {
		return nil, err
	}
	if document.UserInfoEndpoint == "" {
		return nil, ErrInvalidToken
	}

	request, err := http.NewRequestWithContext(ctx, http.MethodGet, document.UserInfoEndpoint, nil)
	if err != nil {
		return nil, ErrInvalidToken
	}
	request.Header.Set("Authorization", "Bearer "+rawToken)
	request.Header.Set("Accept", "application/json")

	response, err := v.http.Do(request)
	if err != nil {
		return nil, fmt.Errorf("%w: userinfo request failed: %v", ErrProviderUnavailable, err)
	}
	defer func() {
		_, _ = io.Copy(io.Discard, io.LimitReader(response.Body, maxUserInfoBytes))
		_ = response.Body.Close()
	}()

	switch response.StatusCode {
	case http.StatusOK:
	case http.StatusUnauthorized, http.StatusForbidden:
		return nil, ErrInvalidToken
	default:
		return nil, fmt.Errorf("%w: userinfo responded with status %d", ErrProviderUnavailable, response.StatusCode)
	}

	body, err := io.ReadAll(io.LimitReader(response.Body, maxUserInfoBytes))
	if err != nil {
		return nil, ErrInvalidToken
	}

	claims := map[string]any{}
	if err := json.Unmarshal(body, &claims); err != nil {
		return nil, ErrInvalidToken
	}

	subject, _ := claims["sub"].(string)
	if subject == "" {
		return nil, ErrMissingSubject
	}

	identity := &Identity{
		Subject: subject,
		Issuer:  v.issuer,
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
