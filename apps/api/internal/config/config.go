// Package config loads and validates the Chyme API configuration from the
// process environment.
//
// Every value has a documented environment variable in apps/api/.env.example.
// The loader fails fast on malformed values rather than starting with a
// silently broken configuration: a service that cannot reach its identity
// provider or decrypt credentials must not accept traffic.
package config

import (
	"encoding/base64"
	"errors"
	"fmt"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"
)

// Environment names the deployment environment of the process.
type Environment string

const (
	// EnvironmentDevelopment is a local development run.
	EnvironmentDevelopment Environment = "development"
	// EnvironmentProduction is a deployed, internet-facing run.
	EnvironmentProduction Environment = "production"
)

// Config is the fully validated configuration of the API service.
type Config struct {
	// Environment selects development or production behaviour.
	Environment Environment
	// Addr is the TCP address the HTTP server binds to.
	// Platforms that inject PORT (Voroa, Heroku-style runners) win over
	// CHYME_ADDR; the default is ":8080".
	Addr string
	// Keepalive enables the in-process Supabase free-tier keepalive (a
	// read-only PostgREST ping every six hours). Disable with
	// CHYME_KEEPALIVE=false on hosts that provide their own scheduling.
	Keepalive bool
	// PublicURL is the externally reachable base URL of the API.
	PublicURL string
	// AllowedOrigins are the browser origins allowed to call the API.
	AllowedOrigins []string
	// LogLevel is the minimum severity that reaches the logs.
	LogLevel string
	// RequestTimeout bounds how long a single request may run.
	RequestTimeout time.Duration
	// ReadTimeout bounds reading a request from the client.
	ReadTimeout time.Duration
	// WriteTimeout bounds writing a response to the client.
	WriteTimeout time.Duration
	// IdleTimeout bounds how long a keep-alive connection may idle.
	IdleTimeout time.Duration
	// ShutdownGrace is how long in-flight requests may finish on shutdown.
	ShutdownGrace time.Duration
	// RateLimitRPS is the sustained request rate allowed per client.
	RateLimitRPS float64
	// RateLimitBurst is the burst capacity allowed per client.
	RateLimitBurst int

	// AceIDIssuer is the Ace ID issuer URL used for OIDC discovery.
	AceIDIssuer string
	// AceIDClientID is the public client identifier registered for Chyme.
	AceIDClientID string
	// AceIDRedirectURI is the callback URI registered for Chyme.
	AceIDRedirectURI string
	// AceIDAudiences are the audiences accepted on API bearer tokens.
	// They default to the client identifier when nothing is configured.
	AceIDAudiences []string

	// SupabaseURL is the project REST endpoint.
	SupabaseURL string
	// SupabaseServiceRoleKey is the server-only key used by the API.
	// It never reaches the browser.
	SupabaseServiceRoleKey string

	// MasterKey is the base64 encoded 256-bit key-encryption key used to
	// wrap per-credential data keys. It is supplied by the environment or a
	// secret manager and is never stored in the database.
	MasterKey string
	// MasterKeyVersion identifies the active key-encryption key so keys can
	// be rotated without a data migration.
	MasterKeyVersion string
	// AllowPrivateToolEndpoints lets Chyme call a tool endpoint inside the
	// network it runs in. It is off by default and only meant for local
	// development, where a developer's own tool runs on their own machine.
	AllowPrivateToolEndpoints bool
	// MasterKeys holds the decoded key-encryption keys by version. It
	// carries the single CHYME_MASTER_KEY as well as every version named
	// in CHYME_MASTER_KEYS, so an old key can still open the credentials
	// it sealed while a new one is used for new seals.
	MasterKeys map[string][]byte
}

// ErrMissingMasterKey is returned when credential encryption is required but
// no key-encryption key is configured.
var ErrMissingMasterKey = errors.New("chyme: master key is required")

// Load reads the configuration from the environment and validates it.
//
// Only the values that Phase 1 depends on are required; the remaining ones
// are validated when present so a typo fails at boot instead of at the first
// request that needs them.
// listenAddr resolves the TCP address to bind to.
//
// Voroa (and Heroku-style runners generally) inject the port to listen on as
// PORT, so PORT wins when it is set: a bare number becomes ":PORT", while a
// full "host:port" is used verbatim. CHYME_ADDR is the local-development
// override otherwise, and the default is ":8080".
func listenAddr() string {
	apiPort := strings.TrimSpace(os.Getenv("PORT"))
	if apiPort == "" {
		return getenv("CHYME_ADDR", ":8080")
	}
	if number, err := strconv.Atoi(apiPort); err == nil && number > 0 && number <= 65535 {
		return ":" + apiPort
	}
	return apiPort
}

func Load() (Config, error) {
	cfg := Config{
		Environment:               Environment(getenv("CHYME_ENV", string(EnvironmentDevelopment))),
		Addr:                      listenAddr(),
		Keepalive:                 getenvBool("CHYME_KEEPALIVE", true),
		PublicURL:                 getenv("CHYME_PUBLIC_URL", "http://localhost:8080"),
		AllowedOrigins:            splitList(getenv("CHYME_CORS_ORIGINS", "http://localhost:5173")),
		LogLevel:                  strings.ToLower(getenv("CHYME_LOG_LEVEL", "info")),
		AceIDIssuer:               strings.TrimRight(getenv("ACE_ID_ISSUER", ""), "/"),
		AceIDClientID:             getenv("ACE_ID_CLIENT_ID", ""),
		AceIDRedirectURI:          getenv("ACE_ID_REDIRECT_URI", ""),
		AceIDAudiences:            splitList(getenv("ACE_ID_AUDIENCE", "")),
		SupabaseURL:               strings.TrimRight(getenv("SUPABASE_URL", ""), "/"),
		SupabaseServiceRoleKey:    getenv("SUPABASE_SERVICE_ROLE_KEY", ""),
		MasterKey:                 getenv("CHYME_MASTER_KEY", ""),
		MasterKeyVersion:          getenv("CHYME_MASTER_KEY_VERSION", "v1"),
		AllowPrivateToolEndpoints: getenvBool("CHYME_ALLOW_PRIVATE_TOOL_ENDPOINTS", false),
		MasterKeys:                map[string][]byte{},
	}

	var err error
	if cfg.RequestTimeout, err = duration("CHYME_REQUEST_TIMEOUT", 60*time.Second); err != nil {
		return Config{}, err
	}
	if cfg.ReadTimeout, err = duration("CHYME_READ_TIMEOUT", 15*time.Second); err != nil {
		return Config{}, err
	}
	if cfg.WriteTimeout, err = duration("CHYME_WRITE_TIMEOUT", 120*time.Second); err != nil {
		return Config{}, err
	}
	if cfg.IdleTimeout, err = duration("CHYME_IDLE_TIMEOUT", 60*time.Second); err != nil {
		return Config{}, err
	}
	if cfg.ShutdownGrace, err = duration("CHYME_SHUTDOWN_GRACE", 20*time.Second); err != nil {
		return Config{}, err
	}
	if cfg.RateLimitRPS, err = float("CHYME_RATE_LIMIT_RPS", 20); err != nil {
		return Config{}, err
	}
	if cfg.RateLimitBurst, err = integer("CHYME_RATE_LIMIT_BURST", 40); err != nil {
		return Config{}, err
	}

	if len(cfg.AceIDAudiences) == 0 && cfg.AceIDClientID != "" {
		// A public client authenticates with its own identifier, so the
		// client id is the audience an Ace ID token carries unless the
		// operator configures a resource audience explicitly.
		cfg.AceIDAudiences = []string{cfg.AceIDClientID}
	}

	if err := cfg.loadMasterKeys(); err != nil {
		return Config{}, err
	}
	if err := cfg.validate(); err != nil {
		return Config{}, err
	}
	return cfg, nil
}

// IsProduction reports whether the service runs with production behaviour.
func (c Config) IsProduction() bool { return c.Environment == EnvironmentProduction }

// validate rejects malformed configuration.
func (c Config) validate() error {
	switch c.Environment {
	case EnvironmentDevelopment, EnvironmentProduction:
	default:
		return fmt.Errorf("chyme: CHYME_ENV must be %q or %q, got %q",
			EnvironmentDevelopment, EnvironmentProduction, c.Environment)
	}

	switch c.LogLevel {
	case "debug", "info", "warn", "error":
	default:
		return fmt.Errorf("chyme: CHYME_LOG_LEVEL must be debug, info, warn or error, got %q", c.LogLevel)
	}

	if c.PublicURL != "" {
		if err := validateAbsoluteURL("CHYME_PUBLIC_URL", c.PublicURL); err != nil {
			return err
		}
	}
	for _, origin := range c.AllowedOrigins {
		if err := validateAbsoluteURL("CHYME_CORS_ORIGINS", origin); err != nil {
			return err
		}
	}
	if c.AceIDIssuer != "" {
		if err := validateAbsoluteURL("ACE_ID_ISSUER", c.AceIDIssuer); err != nil {
			return err
		}
	}
	if c.SupabaseURL != "" {
		if err := validateAbsoluteURL("SUPABASE_URL", c.SupabaseURL); err != nil {
			return err
		}
	}
	if c.RateLimitRPS < 0 {
		return errors.New("chyme: CHYME_RATE_LIMIT_RPS must not be negative")
	}
	if c.RateLimitBurst < 0 {
		return errors.New("chyme: CHYME_RATE_LIMIT_BURST must not be negative")
	}
	return nil
}

// loadMasterKeys decodes the key-encryption keys.
//
// Two forms are supported: a single CHYME_MASTER_KEY with its version, and
// CHYME_MASTER_KEYS, a comma separated list of "version:base64key" pairs
// that allows a key to be rotated while the old one keeps working.
func (c *Config) loadMasterKeys() error {
	if c.MasterKey != "" {
		key, err := DecodeMasterKey(c.MasterKey)
		if err != nil {
			return err
		}
		c.MasterKeys[c.MasterKeyVersion] = key
	}

	for _, entry := range splitList(getenv("CHYME_MASTER_KEYS", "")) {
		version, encoded, found := strings.Cut(entry, ":")
		version = strings.TrimSpace(version)
		encoded = strings.TrimSpace(encoded)
		if !found || version == "" || encoded == "" {
			return fmt.Errorf("chyme: CHYME_MASTER_KEYS entries must look like version:base64key, got %q", entry)
		}
		key, err := DecodeMasterKey(encoded)
		if err != nil {
			return fmt.Errorf("%w (version %s)", err, version)
		}
		c.MasterKeys[version] = key
	}

	if len(c.MasterKeys) > 0 {
		if _, ok := c.MasterKeys[c.MasterKeyVersion]; !ok {
			return fmt.Errorf("chyme: the active master key version %q has no key", c.MasterKeyVersion)
		}
	}
	return nil
}

// DecodeMasterKey decodes the base64 encoded key-encryption key and checks
// that it is exactly 256 bits long.
func DecodeMasterKey(encoded string) ([]byte, error) {
	raw, err := base64.StdEncoding.DecodeString(encoded)
	if err != nil {
		return nil, fmt.Errorf("chyme: CHYME_MASTER_KEY must be base64 encoded: %w", err)
	}
	if len(raw) != 32 {
		return nil, fmt.Errorf("chyme: CHYME_MASTER_KEY must decode to 32 bytes, got %d", len(raw))
	}
	return raw, nil
}

// validateAbsoluteURL rejects values that are not absolute http(s) URLs.
func validateAbsoluteURL(name, value string) error {
	parsed, err := url.Parse(value)
	if err != nil {
		return fmt.Errorf("chyme: %s must be a valid URL: %w", name, err)
	}
	if parsed.Scheme != "http" && parsed.Scheme != "https" {
		return fmt.Errorf("chyme: %s must use http or https, got %q", name, parsed.Scheme)
	}
	if parsed.Host == "" {
		return fmt.Errorf("chyme: %s must include a host", name)
	}
	return nil
}

// getenvBool reads a boolean setting.
//
// Only "1", "true" and "yes" turn a setting on; anything else is off. A
// setting that is meant to be on has to be said plainly.
func getenvBool(key string, fallback bool) bool {
	raw := strings.ToLower(strings.TrimSpace(os.Getenv(key)))
	switch raw {
	case "1", "true", "yes", "on":
		return true
	case "0", "false", "no", "off":
		return false
	default:
		return fallback
	}
}

func getenv(key, fallback string) string {
	if value, ok := os.LookupEnv(key); ok && value != "" {
		return value
	}
	return fallback
}

func splitList(value string) []string {
	if strings.TrimSpace(value) == "" {
		return nil
	}
	parts := strings.Split(value, ",")
	out := make([]string, 0, len(parts))
	for _, part := range parts {
		trimmed := strings.TrimSpace(part)
		if trimmed != "" {
			out = append(out, trimmed)
		}
	}
	return out
}

func duration(key string, fallback time.Duration) (time.Duration, error) {
	raw := getenv(key, "")
	if raw == "" {
		return fallback, nil
	}
	parsed, err := time.ParseDuration(raw)
	if err != nil {
		return 0, fmt.Errorf("chyme: %s must be a duration such as 30s: %w", key, err)
	}
	if parsed <= 0 {
		return 0, fmt.Errorf("chyme: %s must be positive, got %s", key, parsed)
	}
	return parsed, nil
}

func float(key string, fallback float64) (float64, error) {
	raw := getenv(key, "")
	if raw == "" {
		return fallback, nil
	}
	parsed, err := strconv.ParseFloat(raw, 64)
	if err != nil {
		return 0, fmt.Errorf("chyme: %s must be a number: %w", key, err)
	}
	return parsed, nil
}

func integer(key string, fallback int) (int, error) {
	raw := getenv(key, "")
	if raw == "" {
		return fallback, nil
	}
	parsed, err := strconv.Atoi(raw)
	if err != nil {
		return 0, fmt.Errorf("chyme: %s must be an integer: %w", key, err)
	}
	return parsed, nil
}
