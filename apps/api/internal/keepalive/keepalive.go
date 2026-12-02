// Package keepalive holds the Supabase free-tier keepalive: a read-only
// ping of the REST endpoint on a fixed interval so the dedicated project is
// not paused for inactivity. It replaces the Cloudflare Workers scheduled
// handler that used to own this job (docs/cutover.md, docs/implementation-plan.md).
package keepalive

import (
	"context"
	"fmt"
	"log/slog"
	"net/http"
	"time"
)

// Interval is how often the keepalive pings Supabase.
const Interval = 6 * time.Hour

// RequestTimeout bounds each keepalive call.
const RequestTimeout = 4 * time.Second

const path = "/rest/v1/users?select=id&limit=1"

// Ping performs one read-only keepalive request. Any failure is returned to
// the caller; a keepalive ping must never be fatal, the caller logs it.
func Ping(ctx context.Context, client *http.Client, supabaseURL, serviceRoleKey string) error {
	if client == nil {
		client = &http.Client{Timeout: RequestTimeout}
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, supabaseURL+path, nil)
	if err != nil {
		return fmt.Errorf("chyme: keepalive could not build the request: %w", err)
	}
	request.Header.Set("apikey", serviceRoleKey)
	request.Header.Set("Authorization", "Bearer "+serviceRoleKey)
	request.Header.Set("Accept", "application/json")

	response, err := client.Do(request)
	if err != nil {
		return fmt.Errorf("chyme: keepalive failed: %w", err)
	}
	defer response.Body.Close()
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		return fmt.Errorf("chyme: keepalive got status %d", response.StatusCode)
	}
	return nil
}

// Run pings immediately and then on every interval tick until ctx is done.
// Failures are logged, never fatal.
func Run(ctx context.Context, interval time.Duration, supabaseURL, serviceRoleKey string, logger *slog.Logger) {
	if logger == nil {
		logger = slog.Default()
	}
	client := &http.Client{Timeout: RequestTimeout}

	ping := func() {
		pingCtx, cancel := context.WithTimeout(ctx, RequestTimeout)
		defer cancel()
		if err := Ping(pingCtx, client, supabaseURL, serviceRoleKey); err != nil {
			logger.Error("chyme: keepalive failed", "error", err)
			return
		}
		logger.Info("chyme: keepalive succeeded")
	}

	ping()

	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			logger.Info("chyme: keepalive stopped")
			return
		case <-ticker.C:
			ping()
		}
	}
}
