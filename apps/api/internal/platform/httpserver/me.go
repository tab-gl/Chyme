package httpserver

import (
	"net/http"

	"github.com/tab-gl/chyme/apps/api/internal/auth"
	"github.com/tab-gl/chyme/apps/api/internal/platform/httpx"
)

// MeUser is the Chyme account behind the presented Ace ID token.
//
// The identity subject is deliberately absent: it is the backend's key, not
// something the browser needs to send back.
type MeUser struct {
	ID          string `json:"id"`
	Email       string `json:"email,omitempty"`
	DisplayName string `json:"display_name,omitempty"`
	AvatarURL   string `json:"avatar_url,omitempty"`
}

// MeResponse is the payload of GET /v1/me.
type MeResponse struct {
	User      MeUser   `json:"user"`
	Scopes    []string `json:"scopes"`
	ExpiresAt string   `json:"expires_at,omitempty"`
}

// handleMe returns the authenticated Chyme account.
//
// The route is protected by the authentication middleware, so the principal
// is always present when the handler runs.
func (s *Server) handleMe(w http.ResponseWriter, r *http.Request) {
	principal, ok := auth.PrincipalFrom(r.Context())
	if !ok || principal.User == nil {
		httpx.WriteError(w, r, http.StatusUnauthorized, "missing_token",
			"This request needs an Ace ID access token.")
		return
	}

	response := MeResponse{
		User: MeUser{
			ID:          principal.User.ID,
			Email:       principal.User.Email,
			DisplayName: principal.User.DisplayName,
			AvatarURL:   principal.User.AvatarURL,
		},
	}
	if principal.Identity != nil {
		response.Scopes = principal.Identity.Scopes
		if !principal.Identity.ExpiresAt.IsZero() {
			response.ExpiresAt = principal.Identity.ExpiresAt.UTC().Format("2006-01-02T15:04:05Z07:00")
		}
	}
	if response.Scopes == nil {
		response.Scopes = []string{}
	}

	httpx.WriteJSON(w, http.StatusOK, response)
}

// handleAuthUnavailable reports that the protected routes are not configured.
//
// This happens when the service runs without Ace ID credentials, for example
// in a local build that only exercises the public endpoints.
func (s *Server) handleAuthUnavailable(w http.ResponseWriter, r *http.Request) {
	httpx.WriteError(w, r, http.StatusServiceUnavailable, "auth_not_configured",
		"Ace ID authentication is not configured on this deployment.")
}
