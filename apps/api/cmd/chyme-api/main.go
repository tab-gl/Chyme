// Command chime-api serves the Chyme backend API.
package main

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/tab-gl/chyme/apps/api/internal/auth"
	"github.com/tab-gl/chyme/apps/api/internal/chat"
	"github.com/tab-gl/chyme/apps/api/internal/config"
	"github.com/tab-gl/chyme/apps/api/internal/crypto"
	"github.com/tab-gl/chyme/apps/api/internal/keepalive"
	"github.com/tab-gl/chyme/apps/api/internal/oidc"
	"github.com/tab-gl/chyme/apps/api/internal/platform/httpserver"
	"github.com/tab-gl/chyme/apps/api/internal/pricing"
	"github.com/tab-gl/chyme/apps/api/internal/providers"
	"github.com/tab-gl/chyme/apps/api/internal/store"
	"github.com/tab-gl/chyme/apps/api/internal/vault"
	"github.com/tab-gl/chyme/apps/api/internal/version"
)

func main() {
	if err := run(); err != nil {
		slog.Error("chyme: fatal", "error", err)
		os.Exit(1)
	}
}

// run starts the server and blocks until the process is asked to stop.
func run() error {
	cfg, err := config.Load()
	if err != nil {
		return err
	}
	configureLogging(cfg.LogLevel)

	deps, err := buildDependencies(cfg)
	if err != nil {
		return err
	}

	server := httpserver.New(cfg, deps)

	if cfg.Keepalive {
		if cfg.SupabaseURL == "" || cfg.SupabaseServiceRoleKey == "" {
			slog.Warn("chyme: keepalive enabled but supabase is not configured; skipping")
		} else {
			keepaliveCtx, stopKeepalive := context.WithCancel(context.Background())
			defer stopKeepalive()
			go keepalive.Run(keepaliveCtx, keepalive.Interval, cfg.SupabaseURL, cfg.SupabaseServiceRoleKey, slog.Default())
			slog.Info("chyme: supabase keepalive scheduled", "interval", keepalive.Interval.String())
		}
	}

	httpServer := &http.Server{
		Addr:              cfg.Addr,
		Handler:           server.Handler(),
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       cfg.ReadTimeout,
		WriteTimeout:      cfg.WriteTimeout,
		IdleTimeout:       cfg.IdleTimeout,
		ErrorLog:          slog.NewLogLogger(slog.Default().Handler(), slog.LevelError),
	}

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	errCh := make(chan error, 1)
	go func() {
		slog.Info("chyme: api listening",
			"addr", cfg.Addr,
			"env", string(cfg.Environment),
			"version", version.Version,
		)
		if err := httpServer.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			errCh <- err
			return
		}
		errCh <- nil
	}()

	select {
	case err := <-errCh:
		return err
	case <-ctx.Done():
		slog.Info("chyme: shutting down", "grace", cfg.ShutdownGrace.String())
	}

	shutdownCtx, cancel := context.WithTimeout(context.Background(), cfg.ShutdownGrace)
	defer cancel()
	if err := httpServer.Shutdown(shutdownCtx); err != nil {
		return errors.Join(errors.New("chyme: graceful shutdown failed"), err)
	}
	slog.Info("chyme: stopped")
	return nil
}

// configureLogging installs the structured JSON logger.
func configureLogging(level string) {
	var slogLevel slog.Level
	switch level {
	case "debug":
		slogLevel = slog.LevelDebug
	case "warn":
		slogLevel = slog.LevelWarn
	case "error":
		slogLevel = slog.LevelError
	default:
		slogLevel = slog.LevelInfo
	}
	handler := slog.NewJSONHandler(os.Stdout, &slog.HandlerOptions{Level: slogLevel})
	slog.SetDefault(slog.New(handler))
}

// buildDependencies wires the identity provider and the data store.
//
// Both are optional: a deployment without them serves the public endpoints
// and reports the protected routes as unavailable, which keeps local
// development and the container health checks working.
func buildDependencies(cfg config.Config) (httpserver.Dependencies, error) {
	deps := httpserver.Dependencies{
		Registry: providers.DefaultRegistry(),
		Pricing:  pricing.DefaultCatalog(),
	}

	if cfg.AceIDIssuer == "" || cfg.AceIDClientID == "" {
		slog.Warn("chyme: ace id is not configured; protected routes are disabled")
		return deps, nil
	}

	verifier, err := oidc.NewVerifier(oidc.Config{
		Issuer:          cfg.AceIDIssuer,
		Audiences:       cfg.AceIDAudiences,
		UserInfoEnabled: true,
	})
	if err != nil {
		return deps, err
	}

	if cfg.SupabaseURL == "" {
		slog.Warn("chyme: supabase is not configured; protected routes are disabled")
		return deps, nil
	}

	directory, err := store.New(store.Options{
		URL:            cfg.SupabaseURL,
		ServiceRoleKey: cfg.SupabaseServiceRoleKey,
	})
	if err != nil {
		return deps, err
	}

	deps.Verifier = verifier
	deps.Directory = directory
	deps.Database = directory

	if len(cfg.MasterKeys) > 0 {
		keyring, err := crypto.NewKeyring(cfg.MasterKeyVersion, cfg.MasterKeys)
		if err != nil {
			return deps, err
		}
		deps.Keyring = keyring
		deps.KeyResolver = auth.NewKeyResolver(keyring, directory)
		slog.Info("chyme: credential encryption is enabled",
			"active_key_version", keyring.ActiveVersion())
		slog.Info("chyme: developer API keys are accepted as bearer credentials")

		credentialStore, err := vault.NewPostgres(directory, keyring)
		if err != nil {
			return deps, err
		}
		deps.Vault = credentialStore
	} else {
		slog.Warn("chyme: no master key is configured; credential encryption is disabled")
	}

	if deps.Vault != nil {
		deps.Chat = chat.NewService(
			deps.Registry,
			deps.Vault,
			&chat.SkillStore{Database: directory},
			&chat.ToolStore{Database: directory},
			deps.Pricing,
			&chat.UsageRecorder{Database: directory},
		)
		deps.Chat.ToolPolicy = chat.ToolPolicy{AllowPrivate: cfg.AllowPrivateToolEndpoints}
	} else {
		slog.Warn("chyme: the vault is not configured; chat is unavailable")
	}

	return deps, nil
}
