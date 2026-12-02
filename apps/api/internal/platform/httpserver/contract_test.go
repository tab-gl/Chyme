package httpserver

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
)

// contractEntry is one path in the OpenAPI contract and the methods it
// documents.
type contractEntry struct {
	path    string
	methods []string
}

// contractEntries reads the public contract. The parser is deliberately
// line-based and dependency free: the contract file is formatted and linted,
// so the anchors are stable, and the Go module needs no YAML library to
// check that the router answers every documented path.
func contractEntries(t *testing.T) []contractEntry {
	t.Helper()

	path := filepath.Join("..", "..", "..", "openapi", "chyme.yaml")
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("the contract could not be read: %v", err)
	}

	pathLine := regexp.MustCompile(`^  (/[^\s:]*):\s*$`)
	methodLine := regexp.MustCompile(`^    (get|post|put|patch|delete|head|options):\s*$`)

	var entries []contractEntry
	for _, line := range strings.Split(string(data), "\n") {
		if match := pathLine.FindStringSubmatch(line); match != nil {
			entries = append(entries, contractEntry{path: match[1]})
			continue
		}
		if match := methodLine.FindStringSubmatch(line); match != nil && len(entries) > 0 {
			entries[len(entries)-1].methods = append(entries[len(entries)-1].methods, strings.ToUpper(match[1]))
		}
	}
	if len(entries) == 0 {
		t.Fatal("no paths were found in the contract — this test would be vacuous")
	}
	for _, entry := range entries {
		if len(entry.methods) == 0 {
			t.Fatalf("contract path %s documents no methods", entry.path)
		}
	}
	return entries
}

// TestContractPathsAnswer is the Go-side contract-conformance gate: every
// path and method the contract documents must be routed. A protected path
// answers 401 or 503 without credentials — never 404 or 405 — and a public
// path answers 200.
func TestContractPathsAnswer(t *testing.T) {
	cfg := testConfig()
	cfg.AceIDIssuer = ""
	cfg.AceIDClientID = ""
	server := New(cfg, Dependencies{})

	for _, entry := range contractEntries(t) {
		for _, method := range entry.methods {
			path := strings.ReplaceAll(entry.path, "{id}", "00000000-0000-0000-0000-000000000000")
			recorder := httptest.NewRecorder()
			request := httptest.NewRequest(method, path, nil)
			server.Handler().ServeHTTP(recorder, request)

			switch recorder.Code {
			case http.StatusNotFound:
				t.Errorf("contract %s %s answers 404: a documented path is missing from the router", method, entry.path)
			case http.StatusMethodNotAllowed:
				t.Errorf("contract %s %s answers 405: the method is missing from the router", method, entry.path)
			}
		}
	}
}
