package httpserver

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"log/slog"
	"net"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/tab-gl/chyme/apps/api/internal/platform/httpx"
)

// sensitiveHeaders are never written to the logs.
var sensitiveHeaders = map[string]struct{}{
	"Authorization":       {},
	"Cookie":              {},
	"Set-Cookie":          {},
	"Proxy-Authorization": {},
	"X-Api-Key":           {},
	"X-Ace-Id-Token":      {},
}

// requestIDHeader carries the correlation identifier between hops.
const requestIDHeader = "X-Request-Id"

// RequestID assigns every request a correlation identifier and echoes it back
// to the caller so a failure reported by a browser can be found in the logs.
func RequestID(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		id := sanitizeRequestID(r.Header.Get(requestIDHeader))
		if id == "" {
			id = newRequestID()
		}
		w.Header().Set(requestIDHeader, id)
		next.ServeHTTP(w, r.WithContext(httpx.WithRequestID(r.Context(), id)))
	})
}

// newRequestID returns a random hexadecimal request identifier.
func newRequestID() string {
	buf := make([]byte, 16)
	if _, err := rand.Read(buf); err != nil {
		// crypto/rand only fails when the system entropy source is broken.
		// A timestamp keeps requests distinguishable instead of dropping them.
		return strconv.FormatInt(time.Now().UnixNano(), 16)
	}
	return hex.EncodeToString(buf)
}

// sanitizeRequestID keeps only characters that are safe to echo and log.
func sanitizeRequestID(value string) string {
	value = strings.TrimSpace(value)
	if value == "" || len(value) > 128 {
		return ""
	}
	for _, r := range value {
		switch {
		case r >= 'a' && r <= 'z', r >= 'A' && r <= 'Z', r >= '0' && r <= '9':
		case r == '-', r == '_', r == '.':
		default:
			return ""
		}
	}
	return value
}

// Logger writes one structured log line per request.
//
// The query string and every sensitive header are omitted: provider
// credentials travel in headers, and a request path can carry a token.
func Logger(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		started := time.Now()
		recorder := &statusRecorder{ResponseWriter: w, status: http.StatusOK}
		next.ServeHTTP(recorder, r)

		attrs := []any{
			"method", r.Method,
			"path", r.URL.Path,
			"status", recorder.status,
			"duration_ms", time.Since(started).Milliseconds(),
			"request_id", httpx.RequestIDFromContext(r.Context()),
			"remote_ip", clientIP(r),
		}
		if recorder.bytes > 0 {
			attrs = append(attrs, "bytes", recorder.bytes)
		}
		switch {
		case recorder.status >= 500:
			slog.Error("chyme: request failed", attrs...)
		case recorder.status >= 400:
			slog.Warn("chyme: request rejected", attrs...)
		default:
			slog.Info("chyme: request", attrs...)
		}
	})
}

// statusRecorder captures the response status and size for logging.
type statusRecorder struct {
	http.ResponseWriter
	status int
	bytes  int
}

// WriteHeader records the status code before delegating.
func (s *statusRecorder) WriteHeader(status int) {
	s.status = status
	s.ResponseWriter.WriteHeader(status)
}

// Write records the response size before delegating.
func (s *statusRecorder) Write(b []byte) (int, error) {
	n, err := s.ResponseWriter.Write(b)
	s.bytes += n
	return n, err
}

// Flush forwards to the wrapped writer when it supports flushing, which
// Server-Sent Events responses need.
func (s *statusRecorder) Flush() {
	if flusher, ok := s.ResponseWriter.(http.Flusher); ok {
		flusher.Flush()
	}
}

// Recoverer turns a panic into a 500 response instead of dropping the
// connection, and records the failure with the request identifier.
func Recoverer(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		defer func() {
			if recovered := recover(); recovered != nil {
				slog.Error("chyme: panic recovered",
					"error", recovered,
					"request_id", httpx.RequestIDFromContext(r.Context()),
					"path", r.URL.Path,
				)
				httpx.WriteError(w, r, http.StatusInternalServerError, "internal_error",
					"The request could not be completed.")
			}
		}()
		next.ServeHTTP(w, r)
	})
}

// Timeout bounds the time a handler may run.
//
// The deadline lives in the request context rather than in a response writer,
// so a streaming endpoint can opt out by replacing the context deadline with
// a later one instead of being cut off mid-stream.
func Timeout(d time.Duration) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if d <= 0 {
				next.ServeHTTP(w, r)
				return
			}
			ctx, cancel := context.WithTimeout(r.Context(), d)
			defer cancel()
			next.ServeHTTP(w, r.WithContext(ctx))
		})
	}
}

// SecurityHeaders sets the response headers that apply to every route.
func SecurityHeaders(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		header := w.Header()
		header.Set("X-Content-Type-Options", "nosniff")
		header.Set("X-Frame-Options", "DENY")
		header.Set("Referrer-Policy", "strict-origin-when-cross-origin")
		header.Set("Cross-Origin-Opener-Policy", "same-origin")
		header.Set("Permissions-Policy", "camera=(), microphone=(), geolocation=()")
		next.ServeHTTP(w, r)
	})
}

// CORS answers preflight requests and echoes the allowed origin.
//
// Only configured origins are allowed, and a request without an Origin header
// is never given one back: the browser is the only party that sends it.
func CORS(allowedOrigins []string) func(http.Handler) http.Handler {
	allowed := make(map[string]struct{}, len(allowedOrigins))
	for _, origin := range allowedOrigins {
		allowed[origin] = struct{}{}
	}
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			origin := r.Header.Get("Origin")
			if origin != "" {
				if _, ok := allowed[origin]; ok {
					header := w.Header()
					header.Set("Access-Control-Allow-Origin", origin)
					header.Set("Access-Control-Allow-Credentials", "true")
					header.Add("Vary", "Origin")
					header.Set("Access-Control-Allow-Methods", "GET, POST, PATCH, DELETE, OPTIONS")
					header.Set("Access-Control-Allow-Headers",
						"Accept, Authorization, Content-Type, X-Request-Id, X-Chyme-Api-Key")
					header.Set("Access-Control-Max-Age", "600")
				}
			}
			if r.Method == http.MethodOptions {
				w.WriteHeader(http.StatusNoContent)
				return
			}
			next.ServeHTTP(w, r)
		})
	}
}

// RateLimit applies a token bucket per client address.
//
// The limiter is in-process on purpose: Chyme runs as a single lightweight
// service and does not add Redis to its infrastructure.
func RateLimit(rps float64, burst int) func(http.Handler) http.Handler {
	limiter := newBucketStore(rps, burst)
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if limiter == nil {
				next.ServeHTTP(w, r)
				return
			}
			if !limiter.allow(clientIP(r), time.Now()) {
				w.Header().Set("Retry-After", "1")
				httpx.WriteError(w, r, http.StatusTooManyRequests, "rate_limited",
					"Too many requests. Slow down and try again shortly.")
				return
			}
			next.ServeHTTP(w, r)
		})
	}
}

// clientIP returns the caller address, honouring a proxy header only when
// the service is configured to sit behind a trusted proxy.
func clientIP(r *http.Request) string {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		return r.RemoteAddr
	}
	return host
}

// bucket is a token bucket for one client.
type bucket struct {
	tokens float64
	last   time.Time
}

// bucketStore keeps one token bucket per client address.
type bucketStore struct {
	mu        sync.Mutex
	buckets   map[string]*bucket
	rps       float64
	burst     float64
	lastSweep time.Time
}

// newBucketStore creates a limiter. It returns nil when limiting is off.
func newBucketStore(rps float64, burst int) *bucketStore {
	if rps <= 0 || burst <= 0 {
		return nil
	}
	return &bucketStore{
		buckets: make(map[string]*bucket),
		rps:     rps,
		burst:   float64(burst),
	}
}

// allow reports whether a request from key may proceed.
func (s *bucketStore) allow(key string, now time.Time) bool {
	s.mu.Lock()
	defer s.mu.Unlock()

	s.sweep(now)

	b, ok := s.buckets[key]
	if !ok {
		b = &bucket{tokens: s.burst, last: now}
		s.buckets[key] = b
	}

	elapsed := now.Sub(b.last).Seconds()
	if elapsed > 0 {
		b.tokens = min(s.burst, b.tokens+elapsed*s.rps)
		b.last = now
	}
	if b.tokens < 1 {
		return false
	}
	b.tokens--
	return true
}

// sweep drops buckets that have been idle long enough to be forgotten.
func (s *bucketStore) sweep(now time.Time) {
	if now.Sub(s.lastSweep) < time.Minute {
		return
	}
	s.lastSweep = now
	for key, b := range s.buckets {
		if now.Sub(b.last) > 5*time.Minute {
			delete(s.buckets, key)
		}
	}
}
