// Package httpserver builds the HTTP surface of the Chyme API: the router,
// the middleware chain, and the handlers that are available in every phase.
package httpserver

import (
	"context"
	"net/http"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/tab-gl/chyme/apps/api/internal/auth"
	"github.com/tab-gl/chyme/apps/api/internal/chat"
	"github.com/tab-gl/chyme/apps/api/internal/config"
	"github.com/tab-gl/chyme/apps/api/internal/crypto"
	"github.com/tab-gl/chyme/apps/api/internal/platform/httpx"
	"github.com/tab-gl/chyme/apps/api/internal/pricing"
	"github.com/tab-gl/chyme/apps/api/internal/providers"
	"github.com/tab-gl/chyme/apps/api/internal/store"
	"github.com/tab-gl/chyme/apps/api/internal/vault"
	"github.com/tab-gl/chyme/apps/api/internal/version"
)

// Server owns the routed handler of the API.
type Server struct {
	cfg     config.Config
	deps    Dependencies
	handler http.Handler
}

// Dependencies carries the collaborators the routes need.
//
// They are optional so the service can start without an identity provider
// configuration — the protected routes then report that they are unavailable
// instead of failing to boot.
type Dependencies struct {
	// Verifier resolves Ace ID bearer tokens into verified identities.
	Verifier auth.TokenVerifier
	// Directory provisions the Chyme user for a verified identity.
	Directory auth.Directory
	// Keyring holds the key-encryption keys used to seal provider
	// credentials. It is nil when no master key is configured.
	Keyring *crypto.Keyring
	// Registry holds the provider adapters.
	Registry *providers.Registry
	// Pricing is the published price list used for cost estimates.
	Pricing pricing.Catalog
	// Database is the Chyme Supabase project. It is nil when no database
	// is configured, and the routes that need it then report that.
	Database *store.Supabase
	// KeyResolver accepts developer API keys as a bearer credential. It is
	// nil when no key-encryption key is configured, and the developer
	// keys are then not accepted.
	KeyResolver auth.APIKeyResolver
	// Vault holds the provider credentials of a developer.
	Vault vault.Store
	// Chat runs the conversation requests.
	Chat *chat.Service
}

// New builds the API handler with the full middleware chain.
func New(cfg config.Config, deps Dependencies) *Server {
	server := &Server{cfg: cfg, deps: deps}
	server.handler = server.buildRouter()
	return server
}

// Handler returns the routed handler.
func (s *Server) Handler() http.Handler { return s.handler }

// buildRouter wires the middleware chain and the routes.
func (s *Server) buildRouter() http.Handler {
	cfg := s.cfg
	router := chi.NewRouter()

	router.Use(RequestID)
	router.Use(Logger)
	router.Use(Recoverer)
	router.Use(SecurityHeaders)
	router.Use(CORS(cfg.AllowedOrigins))
	router.Use(RateLimit(cfg.RateLimitRPS, cfg.RateLimitBurst))
	router.Use(Timeout(cfg.RequestTimeout))

	router.NotFound(func(w http.ResponseWriter, r *http.Request) {
		httpx.WriteError(w, r, http.StatusNotFound, "not_found", "The requested resource does not exist.")
	})
	router.MethodNotAllowed(func(w http.ResponseWriter, r *http.Request) {
		httpx.WriteError(w, r, http.StatusMethodNotAllowed, "method_not_allowed",
			"That method is not allowed on this resource.")
	})

	router.Get("/healthz", handleLiveness)
	router.Get("/readyz", s.handleReadiness)

	router.Route("/v1", func(r chi.Router) {
		r.Get("/health", s.handleHealth)
		r.Get("/version", handleVersion)
		r.Get("/models", s.handleModels)

		if s.deps.Verifier != nil && s.deps.Directory != nil {
			resolvers := []auth.APIKeyResolver{}
			if s.deps.KeyResolver != nil {
				resolvers = append(resolvers, s.deps.KeyResolver)
			}
			protected := r.With(auth.Require(s.deps.Verifier, s.deps.Directory, resolvers...))

			protected.Get("/me", s.handleMe)

			// The conversation surface. Both doors lead into the same
			// service, so a developer can use an OpenAI client or an
			// Anthropic client and get the same answer.
			protected.Post("/chat/completions", s.handleChatCompletions)
			protected.Post("/messages", s.handleMessages)

			// The vault: the developer's own provider keys.
			protected.Get("/vault/credentials", s.handleListCredentials)
			protected.Post("/vault/credentials", s.handleCreateCredential)
			protected.Delete("/vault/credentials/{id}", s.handleDeleteCredential)

			// The tools a model may call.
			protected.Get("/tools", s.handleListTools)
			protected.Post("/tools", s.handleCreateTool)
			protected.Delete("/tools/{id}", s.handleDeleteTool)

			// The skills that frame a conversation.
			protected.Get("/skills", s.handleListSkills)
			protected.Post("/skills", s.handleCreateSkill)
			protected.Delete("/skills/{id}", s.handleDeleteSkill)

			// The usage of the developer.
			protected.Get("/insights", s.handleInsights)

			// The developer keys of the unified endpoint.
			protected.Get("/apikeys", s.handleListAPIKeys)
			protected.Post("/apikeys", s.handleCreateAPIKey)
			protected.Delete("/apikeys/{id}", s.handleDeleteAPIKey)
		} else {
			// The service runs without an identity provider (a local stub).
			// The protected routes exist and report that authentication is
			// not configured instead of 404ing, for every method.
			for _, path := range protectedPaths {
				r.Handle(path, http.HandlerFunc(s.handleAuthUnavailable))
			}
		}
	})

	return router
}

// handleLiveness answers the liveness probe.
func handleLiveness(w http.ResponseWriter, r *http.Request) {
	httpx.WriteJSON(w, http.StatusOK, map[string]string{"status": "ok"})
}

// protectedPaths lists every route that needs an identity. The list is
// used twice: once to register the routes behind the authentication
// middleware, and once to stub them when the service runs without one.
var protectedPaths = []string{
	"/me",
	"/chat/completions",
	"/messages",
	"/vault/credentials",
	"/vault/credentials/{id}",
	"/tools",
	"/tools/{id}",
	"/skills",
	"/skills/{id}",
	"/insights",
	"/apikeys",
	"/apikeys/{id}",
}

// readinessTimeout bounds every readiness probe.
const readinessTimeout = 2 * time.Second

// identityProbe is the optional readiness hook the verifier implements.
type identityProbe interface {
	Probe(ctx context.Context) error
}

// handleReadiness answers the readiness probe: the database and the identity
// provider behind every protected route are both probed with a short bound,
// and the response names whichever configured dependency is dead. Anything
// not configured stays ready so local development on the stub keeps working.
func (s *Server) handleReadiness(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), readinessTimeout)
	defer cancel()

	database := "unconfigured"
	if s.deps.Database != nil {
		database = "ok"
		if err := s.deps.Database.Probe(ctx); err != nil {
			database = "unreachable"
		}
	}

	identity := "unconfigured"
	if s.cfg.AceIDIssuer != "" {
		identity = "ok"
		verifier, ok := s.deps.Verifier.(identityProbe)
		if !ok {
			// An issuer without a wired verifier means every protected
			// route is dead: the deployment is not ready.
			identity = "unreachable"
		} else if err := verifier.Probe(ctx); err != nil {
			identity = "unreachable"
		}
	}

	failing := []string{}
	if database == "unreachable" {
		failing = append(failing, "database")
	}
	if identity == "unreachable" {
		failing = append(failing, "identity_provider")
	}
	if len(failing) > 0 {
		httpx.WriteError(w, r, http.StatusServiceUnavailable, "not_ready",
			"A required dependency is not reachable: "+strings.Join(failing, ", ")+".")
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]string{
		"status":             "ready",
		"database":           database,
		"identity_provider": identity,
	})
}

// HealthResponse is the payload of GET /v1/health.
type HealthResponse struct {
	Status   string    `json:"status"`
	Service  string    `json:"service"`
	Version  string    `json:"version"`
	Commit   string    `json:"commit"`
	Time     time.Time `json:"time"`
	Env      string    `json:"environment"`
	AuthMode string    `json:"auth_mode"`
}

// handleHealth reports the state of the service.
func (s *Server) handleHealth(w http.ResponseWriter, r *http.Request) {
	httpx.WriteJSON(w, http.StatusOK, HealthResponse{
		Status:   "ok",
		Service:  version.Name,
		Version:  version.Version,
		Commit:   version.Commit,
		Time:     time.Now().UTC(),
		Env:      string(s.cfg.Environment),
		AuthMode: "ace-id",
	})
}

// VersionResponse is the payload of GET /v1/version.
type VersionResponse struct {
	Service   string `json:"service"`
	Version   string `json:"version"`
	Commit    string `json:"commit"`
	BuildDate string `json:"build_date"`
}

// handleVersion reports the build identity of the service.
func handleVersion(w http.ResponseWriter, r *http.Request) {
	httpx.WriteJSON(w, http.StatusOK, VersionResponse{
		Service:   version.Name,
		Version:   version.Version,
		Commit:    version.Commit,
		BuildDate: version.BuildDate,
	})
}
