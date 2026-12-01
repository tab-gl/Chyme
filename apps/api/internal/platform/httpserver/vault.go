package httpserver

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/tab-gl/chyme/apps/api/internal/auth"
	"github.com/tab-gl/chyme/apps/api/internal/chat"
	"github.com/tab-gl/chyme/apps/api/internal/platform/httpx"
	"github.com/tab-gl/chyme/apps/api/internal/store"
	"github.com/tab-gl/chyme/apps/api/internal/vault"
)

// The vault, tool and skill routes.
//
// Everything here belongs to one developer. The owner comes from the
// verified Ace ID identity, so a request can never read, change or remove
// another developer's rows — and the plaintext of a credential never
// leaves the server.

// CredentialRequest is the body of a credential creation.
type CredentialRequest struct {
	// Provider is the provider the credential belongs to.
	Provider string `json:"provider"`
	// Label is the developer's name for the credential.
	Label string `json:"label"`
	// Secret is the provider key itself.
	Secret string `json:"secret"`
}

// handleListCredentials lists the credentials of the developer.
func (s *Server) handleListCredentials(w http.ResponseWriter, r *http.Request) {
	principal, ok := auth.PrincipalFrom(r.Context())
	if !ok {
		httpx.WriteError(w, r, http.StatusUnauthorized, "missing_token",
			"This request needs an Ace ID access token.")
		return
	}
	if s.deps.Vault == nil {
		httpx.WriteError(w, r, http.StatusServiceUnavailable, "vault_unavailable",
			"The Chyme Vault is not configured.")
		return
	}

	credentials, err := s.deps.Vault.List(r.Context(), principal.UserID())
	if err != nil {
		httpx.WriteError(w, r, http.StatusBadGateway, "vault_failed",
			"The credentials could not be read.")
		return
	}
	if credentials == nil {
		credentials = []vault.Credential{}
	}

	httpx.WriteJSON(w, http.StatusOK, map[string]any{"credentials": credentials})
}

// handleCreateCredential stores a credential.
//
// The secret is sealed before it is written, and it is never echoed back:
// the answer carries the credential's metadata and nothing else.
func (s *Server) handleCreateCredential(w http.ResponseWriter, r *http.Request) {
	principal, ok := auth.PrincipalFrom(r.Context())
	if !ok {
		httpx.WriteError(w, r, http.StatusUnauthorized, "missing_token",
			"This request needs an Ace ID access token.")
		return
	}
	if s.deps.Vault == nil {
		httpx.WriteError(w, r, http.StatusServiceUnavailable, "vault_unavailable",
			"The Chyme Vault is not configured.")
		return
	}

	body, err := io.ReadAll(io.LimitReader(r.Body, 64<<10))
	if err != nil {
		httpx.WriteError(w, r, http.StatusBadRequest, "invalid_request",
			"The request body could not be read.")
		return
	}

	var payload CredentialRequest
	if err := json.Unmarshal(body, &payload); err != nil {
		httpx.WriteError(w, r, http.StatusBadRequest, "invalid_request",
			"The request body is not valid JSON.")
		return
	}

	credential, err := s.deps.Vault.Create(r.Context(), principal.UserID(),
		payload.Provider, payload.Label, payload.Secret)
	if err != nil {
		s.writeVaultError(w, r, err)
		return
	}

	httpx.WriteJSON(w, http.StatusCreated, map[string]any{"credential": credential})
}

// handleDeleteCredential removes a credential of the developer.
func (s *Server) handleDeleteCredential(w http.ResponseWriter, r *http.Request) {
	principal, ok := auth.PrincipalFrom(r.Context())
	if !ok {
		httpx.WriteError(w, r, http.StatusUnauthorized, "missing_token",
			"This request needs an Ace ID access token.")
		return
	}
	if s.deps.Vault == nil {
		httpx.WriteError(w, r, http.StatusServiceUnavailable, "vault_unavailable",
			"The Chyme Vault is not configured.")
		return
	}

	if err := s.deps.Vault.Delete(r.Context(), principal.UserID(), chi.URLParam(r, "id")); err != nil {
		s.writeVaultError(w, r, err)
		return
	}

	httpx.WriteJSON(w, http.StatusOK, map[string]any{"deleted": true})
}

// writeVaultError answers a failed vault request.
func (s *Server) writeVaultError(w http.ResponseWriter, r *http.Request, err error) {
	switch {
	case errors.Is(err, vault.ErrNotFound):
		httpx.WriteError(w, r, http.StatusNotFound, "credential_not_found",
			"The credential was not found.")
	case errors.Is(err, vault.ErrExists):
		httpx.WriteError(w, r, http.StatusConflict, "credential_exists",
			"A credential with that provider and label already exists.")
	case errors.Is(err, vault.ErrInvalidLabel), errors.Is(err, vault.ErrInvalidProvider):
		httpx.WriteError(w, r, http.StatusBadRequest, "invalid_request", err.Error())
	case errors.Is(err, vault.ErrNoKeyring):
		httpx.WriteError(w, r, http.StatusServiceUnavailable, "vault_unavailable",
			"The Chyme Vault has no master key configured.")
	default:
		httpx.WriteError(w, r, http.StatusBadGateway, "vault_failed",
			"The credential could not be stored.")
	}
}

// ToolRequest is the body of a tool creation.
type ToolRequest struct {
	// Name is the name the model uses to call the tool.
	Name string `json:"name"`
	// Description tells the model what the tool does.
	Description string `json:"description"`
	// Parameters is the JSON schema of the tool's arguments.
	Parameters json.RawMessage `json:"parameters"`
	// Execution is "http" or "client".
	Execution string `json:"execution"`
	// Endpoint is where the tool runs, when Chyme runs it.
	Endpoint string `json:"endpoint"`
	// Method is the HTTP method of the endpoint.
	Method string `json:"method"`
}

// handleListTools lists the tools of the developer.
func (s *Server) handleListTools(w http.ResponseWriter, r *http.Request) {
	principal, ok := auth.PrincipalFrom(r.Context())
	if !ok {
		httpx.WriteError(w, r, http.StatusUnauthorized, "missing_token",
			"This request needs an Ace ID access token.")
		return
	}
	if s.deps.Database == nil {
		httpx.WriteError(w, r, http.StatusServiceUnavailable, "database_unavailable",
			"The Chyme database is not configured.")
		return
	}

	tools, err := s.deps.Database.ListTools(r.Context(), principal.UserID())
	if err != nil {
		httpx.WriteError(w, r, http.StatusBadGateway, "database_failed",
			"The tools could not be read.")
		return
	}
	if tools == nil {
		tools = []store.Tool{}
	}

	httpx.WriteJSON(w, http.StatusOK, map[string]any{"tools": tools})
}

// handleCreateTool stores a tool of the developer.
func (s *Server) handleCreateTool(w http.ResponseWriter, r *http.Request) {
	principal, ok := auth.PrincipalFrom(r.Context())
	if !ok {
		httpx.WriteError(w, r, http.StatusUnauthorized, "missing_token",
			"This request needs an Ace ID access token.")
		return
	}
	if s.deps.Database == nil {
		httpx.WriteError(w, r, http.StatusServiceUnavailable, "database_unavailable",
			"The Chyme database is not configured.")
		return
	}

	body, err := io.ReadAll(io.LimitReader(r.Body, 256<<10))
	if err != nil {
		httpx.WriteError(w, r, http.StatusBadRequest, "invalid_request",
			"The request body could not be read.")
		return
	}

	var payload ToolRequest
	if err := json.Unmarshal(body, &payload); err != nil {
		httpx.WriteError(w, r, http.StatusBadRequest, "invalid_request",
			"The request body is not valid JSON.")
		return
	}

	name := strings.TrimSpace(payload.Name)
	if name == "" {
		httpx.WriteError(w, r, http.StatusBadRequest, "invalid_request",
			"A tool needs a name.")
		return
	}

	execution := strings.TrimSpace(payload.Execution)
	if execution == "" {
		execution = chat.ExecutionClient
	}
	if execution != chat.ExecutionHTTP && execution != chat.ExecutionClient {
		httpx.WriteError(w, r, http.StatusBadRequest, "invalid_request",
			"A tool is either run by Chyme or by the client.")
		return
	}

	endpoint := strings.TrimSpace(payload.Endpoint)
	if execution == chat.ExecutionHTTP {
		if _, err := chat.SafeEndpoint(endpoint); err != nil {
			httpx.WriteError(w, r, http.StatusBadRequest, "invalid_request", err.Error())
			return
		}
	}

	method := strings.ToUpper(strings.TrimSpace(payload.Method))
	if method == "" {
		method = http.MethodPost
	}

	tool, err := s.deps.Database.InsertTool(r.Context(), principal.UserID(), store.Tool{
		Name:        name,
		Description: payload.Description,
		Parameters:  payload.Parameters,
		Execution:   execution,
		Endpoint:    endpoint,
		Method:      method,
	})
	if err != nil {
		httpx.WriteError(w, r, http.StatusBadGateway, "database_failed",
			"The tool could not be stored.")
		return
	}

	httpx.WriteJSON(w, http.StatusCreated, map[string]any{"tool": tool})
}

// handleDeleteTool removes a tool of the developer.
func (s *Server) handleDeleteTool(w http.ResponseWriter, r *http.Request) {
	principal, ok := auth.PrincipalFrom(r.Context())
	if !ok {
		httpx.WriteError(w, r, http.StatusUnauthorized, "missing_token",
			"This request needs an Ace ID access token.")
		return
	}
	if s.deps.Database == nil {
		httpx.WriteError(w, r, http.StatusServiceUnavailable, "database_unavailable",
			"The Chyme database is not configured.")
		return
	}

	if err := s.deps.Database.DeleteTool(r.Context(), principal.UserID(), chi.URLParam(r, "id")); err != nil {
		httpx.WriteError(w, r, http.StatusBadGateway, "database_failed",
			"The tool could not be removed.")
		return
	}

	httpx.WriteJSON(w, http.StatusOK, map[string]any{"deleted": true})
}

// SkillRequest is the body of a skill creation.
type SkillRequest struct {
	// Name is the name the developer chose.
	Name string `json:"name"`
	// Description tells the developer what the skill does.
	Description string `json:"description"`
	// Instructions are the words the skill adds to the conversation.
	Instructions string `json:"instructions"`
}

// handleListSkills lists the skills of the developer.
func (s *Server) handleListSkills(w http.ResponseWriter, r *http.Request) {
	principal, ok := auth.PrincipalFrom(r.Context())
	if !ok {
		httpx.WriteError(w, r, http.StatusUnauthorized, "missing_token",
			"This request needs an Ace ID access token.")
		return
	}
	if s.deps.Database == nil {
		httpx.WriteError(w, r, http.StatusServiceUnavailable, "database_unavailable",
			"The Chyme database is not configured.")
		return
	}

	skills, err := s.deps.Database.ListSkills(r.Context(), principal.UserID())
	if err != nil {
		httpx.WriteError(w, r, http.StatusBadGateway, "database_failed",
			"The skills could not be read.")
		return
	}
	if skills == nil {
		skills = []store.Skill{}
	}

	httpx.WriteJSON(w, http.StatusOK, map[string]any{"skills": skills})
}

// handleCreateSkill stores a skill of the developer.
func (s *Server) handleCreateSkill(w http.ResponseWriter, r *http.Request) {
	principal, ok := auth.PrincipalFrom(r.Context())
	if !ok {
		httpx.WriteError(w, r, http.StatusUnauthorized, "missing_token",
			"This request needs an Ace ID access token.")
		return
	}
	if s.deps.Database == nil {
		httpx.WriteError(w, r, http.StatusServiceUnavailable, "database_unavailable",
			"The Chyme database is not configured.")
		return
	}

	body, err := io.ReadAll(io.LimitReader(r.Body, 256<<10))
	if err != nil {
		httpx.WriteError(w, r, http.StatusBadRequest, "invalid_request",
			"The request body could not be read.")
		return
	}

	var payload SkillRequest
	if err := json.Unmarshal(body, &payload); err != nil {
		httpx.WriteError(w, r, http.StatusBadRequest, "invalid_request",
			"The request body is not valid JSON.")
		return
	}

	name := strings.TrimSpace(payload.Name)
	if name == "" {
		httpx.WriteError(w, r, http.StatusBadRequest, "invalid_request",
			"A skill needs a name.")
		return
	}

	skill, err := s.deps.Database.InsertSkill(r.Context(), principal.UserID(), store.Skill{
		Name:         name,
		Description:  payload.Description,
		Instructions: payload.Instructions,
	})
	if err != nil {
		httpx.WriteError(w, r, http.StatusBadGateway, "database_failed",
			"The skill could not be stored.")
		return
	}

	httpx.WriteJSON(w, http.StatusCreated, map[string]any{"skill": skill})
}

// handleDeleteSkill removes a skill of the developer.
func (s *Server) handleDeleteSkill(w http.ResponseWriter, r *http.Request) {
	principal, ok := auth.PrincipalFrom(r.Context())
	if !ok {
		httpx.WriteError(w, r, http.StatusUnauthorized, "missing_token",
			"This request needs an Ace ID access token.")
		return
	}
	if s.deps.Database == nil {
		httpx.WriteError(w, r, http.StatusServiceUnavailable, "database_unavailable",
			"The Chyme database is not configured.")
		return
	}

	if err := s.deps.Database.DeleteSkill(r.Context(), principal.UserID(), chi.URLParam(r, "id")); err != nil {
		httpx.WriteError(w, r, http.StatusBadGateway, "database_failed",
			"The skill could not be removed.")
		return
	}

	httpx.WriteJSON(w, http.StatusOK, map[string]any{"deleted": true})
}

// handleInsights reports the usage of the developer.
//
// The figures are counts and estimates. They are never presented as a bill.
func (s *Server) handleInsights(w http.ResponseWriter, r *http.Request) {
	principal, ok := auth.PrincipalFrom(r.Context())
	if !ok {
		httpx.WriteError(w, r, http.StatusUnauthorized, "missing_token",
			"This request needs an Ace ID access token.")
		return
	}
	if s.deps.Database == nil {
		httpx.WriteError(w, r, http.StatusServiceUnavailable, "database_unavailable",
			"The Chyme database is not configured.")
		return
	}

	days := 30
	if raw := r.URL.Query().Get("days"); raw != "" {
		parsed := 0
		if _, err := fmt.Sscanf(raw, "%d", &parsed); err == nil && parsed > 0 && parsed <= 365 {
			days = parsed
		}
	}

	summary, err := s.deps.Database.RequestLogSummary(r.Context(), principal.UserID(),
		time.Now().UTC().AddDate(0, 0, -days))
	if err != nil {
		httpx.WriteError(w, r, http.StatusBadGateway, "database_failed",
			"The usage could not be read.")
		return
	}

	httpx.WriteJSON(w, http.StatusOK, map[string]any{
		"usage":               summary,
		"days":                days,
		"is_estimate":         true,
		"notice":              "Cost figures are estimates computed from the providers' published prices. They are not a bill.",
		"pricing_verified_at": s.deps.Pricing.VerifiedAt,
	})
}
