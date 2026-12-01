package store

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// stubServer records the request it received and answers with a fixed body.
type stubServer struct {
	server   *httptest.Server
	method   string
	path     string
	query    string
	headers  http.Header
	body     map[string]any
	rawBody  string
	status   int
	response string
}

func newStubServer(t *testing.T) *stubServer {
	t.Helper()

	stub := &stubServer{status: http.StatusCreated, response: "[]"}
	stub.server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		stub.method = r.Method
		stub.path = r.URL.Path
		stub.query = r.URL.RawQuery
		stub.headers = r.Header.Clone()

		var payload map[string]any
		decoder := json.NewDecoder(r.Body)
		if err := decoder.Decode(&payload); err == nil {
			stub.body = payload
		}
		stub.rawBody = r.URL.RawQuery

		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(stub.status)
		_, _ = w.Write([]byte(stub.response))
	}))
	t.Cleanup(stub.server.Close)
	return stub
}

func TestNewRejectsAnIncompleteConfiguration(t *testing.T) {
	if _, err := New(Options{ServiceRoleKey: "key"}); err == nil {
		t.Error("New() error = nil, want a rejection without a URL")
	}
	if _, err := New(Options{URL: "https://example.supabase.co"}); err == nil {
		t.Error("New() error = nil, want a rejection without a service role key")
	}
}

func TestEnsureUserUpsertsBySubject(t *testing.T) {
	stub := newStubServer(t)
	stub.response = `[{"id":"user-1","ace_id_sub":"ace-subject-1","email":"person@example.com",` +
		`"display_name":"Test Person","avatar_url":"https://example.com/a.png",` +
		`"created_at":"2026-01-01T00:00:00Z","updated_at":"2026-01-02T00:00:00Z"}]`

	client, err := New(Options{URL: stub.server.URL, ServiceRoleKey: "service-key"})
	if err != nil {
		t.Fatalf("New() error = %v", err)
	}

	user, err := client.EnsureUser(context.Background(), "ace-subject-1", "person@example.com", "Test Person", "")
	if err != nil {
		t.Fatalf("EnsureUser() error = %v", err)
	}
	if user.ID != "user-1" {
		t.Errorf("ID = %q, want user-1", user.ID)
	}
	if user.Subject != "ace-subject-1" {
		t.Errorf("Subject = %q, want ace-subject-1", user.Subject)
	}
	if user.Email != "person@example.com" {
		t.Errorf("Email = %q, want person@example.com", user.Email)
	}

	if stub.method != http.MethodPost {
		t.Errorf("method = %q, want POST", stub.method)
	}
	if stub.path != "/rest/v1/users" {
		t.Errorf("path = %q, want /rest/v1/users", stub.path)
	}
	if !strings.Contains(stub.query, "on_conflict=ace_id_sub") {
		t.Errorf("query = %q, want the conflict target on the subject", stub.query)
	}
	if got := stub.headers.Get("Prefer"); !strings.Contains(got, "merge-duplicates") {
		t.Errorf("Prefer = %q, want the merge-duplicates resolution", got)
	}
	if got := stub.headers.Get("apikey"); got != "service-key" {
		t.Errorf("apikey = %q, want the service role key", got)
	}
	if got := stub.headers.Get("Authorization"); got != "Bearer service-key" {
		t.Errorf("Authorization = %q, want the service role bearer token", got)
	}
	if stub.body["ace_id_sub"] != "ace-subject-1" {
		t.Errorf("body subject = %v, want ace-subject-1", stub.body["ace_id_sub"])
	}
	if _, present := stub.body["avatar_url"]; present {
		t.Error("an empty avatar was sent, want the column to be left alone")
	}
}

func TestEnsureUserRequiresASubject(t *testing.T) {
	stub := newStubServer(t)
	client, err := New(Options{URL: stub.server.URL, ServiceRoleKey: "service-key"})
	if err != nil {
		t.Fatalf("New() error = %v", err)
	}
	if _, err := client.EnsureUser(context.Background(), "  ", "", "", ""); err == nil {
		t.Error("EnsureUser() error = nil, want a rejection without a subject")
	}
}

func TestEnsureUserReportsAnEmptyResult(t *testing.T) {
	stub := newStubServer(t)
	stub.response = "[]"

	client, err := New(Options{URL: stub.server.URL, ServiceRoleKey: "service-key"})
	if err != nil {
		t.Fatalf("New() error = %v", err)
	}
	if _, err := client.EnsureUser(context.Background(), "ace-subject-1", "", "", ""); err != ErrNotFound {
		t.Fatalf("EnsureUser() error = %v, want %v", err, ErrNotFound)
	}
}

func TestEnsureUserReportsADatabaseFailure(t *testing.T) {
	stub := newStubServer(t)
	stub.status = http.StatusInternalServerError
	stub.response = `{"message":"boom"}`

	client, err := New(Options{URL: stub.server.URL, ServiceRoleKey: "service-key"})
	if err != nil {
		t.Fatalf("New() error = %v", err)
	}
	if _, err := client.EnsureUser(context.Background(), "ace-subject-1", "", "", ""); err == nil {
		t.Fatal("EnsureUser() error = nil, want the database failure to be reported")
	}
}

func TestUserBySubjectFiltersOnTheSubject(t *testing.T) {
	stub := newStubServer(t)
	stub.response = `[{"id":"user-1","ace_id_sub":"ace-subject-1"}]`

	client, err := New(Options{URL: stub.server.URL, ServiceRoleKey: "service-key"})
	if err != nil {
		t.Fatalf("New() error = %v", err)
	}

	user, err := client.UserBySubject(context.Background(), "ace-subject-1")
	if err != nil {
		t.Fatalf("UserBySubject() error = %v", err)
	}
	if user.ID != "user-1" {
		t.Errorf("ID = %q, want user-1", user.ID)
	}
	if !strings.Contains(stub.query, "ace_id_sub=eq.ace-subject-1") {
		t.Errorf("query = %q, want the subject filter", stub.query)
	}
}

func TestUserBySubjectReportsAMissingRow(t *testing.T) {
	stub := newStubServer(t)
	stub.response = "[]"

	client, err := New(Options{URL: stub.server.URL, ServiceRoleKey: "service-key"})
	if err != nil {
		t.Fatalf("New() error = %v", err)
	}
	if _, err := client.UserBySubject(context.Background(), "ace-subject-1"); err != ErrNotFound {
		t.Fatalf("UserBySubject() error = %v, want %v", err, ErrNotFound)
	}
}
