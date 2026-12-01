// Package httpserver builds the HTTP surface of the Chyme API: the router,
// the middleware chain, and the handlers that are available in every phase.
package httpserver

import (
	"net/http"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/tab-gl/chyme/apps/api/internal/auth"
	"github.com/tab-gl/chyme/apps/api/internal/config"
	"github.com/tab-gl/chyme/apps/api/internal/platform/httpx"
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
	router.Get("/readyz", handleReadiness)

	router.Route("/v1", func(r chi.Router) {
		r.Get("/health", s.handleHealth)
		r.Get("/version", handleVersion)
		if s.deps.Verifier != nil && s.deps.Directory != nil {
			r.With(auth.Require(s.deps.Verifier, s.deps.Directory)).Get("/me", s.handleMe)
		} else {
			r.Get("/me", s.handleAuthUnavailable)
		}
	})

	return router
}

// handleLiveness answers the liveness probe.
func handleLiveness(w http.ResponseWriter, r *http.Request) {
	httpx.WriteJSON(w, http.StatusOK, map[string]string{"status": "ok"})
}

// handleReadiness answers the readiness probe.
func handleReadiness(w http.ResponseWriter, r *http.Request) {
	httpx.WriteJSON(w, http.StatusOK, map[string]string{"status": "ready"})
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
