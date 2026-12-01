package auth

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/tab-gl/chyme/apps/api/internal/oidc"
	"github.com/tab-gl/chyme/apps/api/internal/store"
)

// stubVerifier resolves tokens from a fixed table.
type stubVerifier struct {
	identity *oidc.Identity
	err      error
	token    string
}

func (s *stubVerifier) Resolve(_ context.Context, rawToken string) (*oidc.Identity, error) {
	if rawToken != s.token {
		return nil, oidc.ErrInvalidToken
	}
	if s.err != nil {
		return nil, s.err
	}
	return s.identity, nil
}

// stubDirectory records the identity it was asked to provision.
type stubDirectory struct {
	user    *store.User
	err     error
	subject string
}

func (s *stubDirectory) EnsureUser(_ context.Context, subject, _, _, _ string) (*store.User, error) {
	s.subject = subject
	if s.err != nil {
		return nil, s.err
	}
	return s.user, nil
}

func testDirectory() *stubDirectory {
	return &stubDirectory{user: &store.User{
		ID:      "11111111-1111-1111-1111-111111111111",
		Subject: "ace-subject-1",
		Email:   "person@example.com",
	}}
}

func TestRequireRejectsARequestWithoutAToken(t *testing.T) {
	directory := testDirectory()
	handler := Require(&stubVerifier{token: "good"}, directory)(http.HandlerFunc(
		func(w http.ResponseWriter, r *http.Request) {
			t.Error("the handler ran for an unauthenticated request")
		}))

	recorder := httptest.NewRecorder()
	handler.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/v1/me", nil))

	if recorder.Code != http.StatusUnauthorized {
		t.Fatalf("status = %d, want %d", recorder.Code, http.StatusUnauthorized)
	}
	if got := recorder.Body.String(); !strings.Contains(got, "missing_token") {
		t.Errorf("body = %q, want the missing_token code", got)
	}
}

func TestRequireRejectsARequestWithAnInvalidToken(t *testing.T) {
	directory := testDirectory()
	handler := Require(&stubVerifier{token: "good"}, directory)(http.HandlerFunc(
		func(w http.ResponseWriter, r *http.Request) {
			t.Error("the handler ran for an invalid token")
		}))

	recorder := httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodGet, "/v1/me", nil)
	request.Header.Set("Authorization", "Bearer wrong")
	handler.ServeHTTP(recorder, request)

	if recorder.Code != http.StatusUnauthorized {
		t.Fatalf("status = %d, want %d", recorder.Code, http.StatusUnauthorized)
	}
	if got := recorder.Body.String(); !strings.Contains(got, "invalid_token") {
		t.Errorf("body = %q, want the invalid_token code", got)
	}
}

func TestRequireRejectsANonBearerAuthorizationHeader(t *testing.T) {
	directory := testDirectory()
	handler := Require(&stubVerifier{token: "good"}, directory)(http.HandlerFunc(
		func(w http.ResponseWriter, r *http.Request) {
			t.Error("the handler ran for a malformed authorization header")
		}))

	for _, header := range []string{"Basic good", "good", "Bearer ", "Bearer  "} {
		recorder := httptest.NewRecorder()
		request := httptest.NewRequest(http.MethodGet, "/v1/me", nil)
		request.Header.Set("Authorization", header)
		handler.ServeHTTP(recorder, request)

		if recorder.Code != http.StatusUnauthorized {
			t.Errorf("header %q: status = %d, want %d", header, recorder.Code, http.StatusUnauthorized)
		}
	}
}

func TestRequireResolvesTheVerifiedSubject(t *testing.T) {
	directory := testDirectory()
	verifier := &stubVerifier{
		token: "good",
		identity: &oidc.Identity{
			Subject: "ace-subject-1",
			Email:   "person@example.com",
		},
	}

	var seen *Principal
	handler := Require(verifier, directory)(http.HandlerFunc(
		func(w http.ResponseWriter, r *http.Request) {
			principal, ok := PrincipalFrom(r.Context())
			if !ok {
				t.Fatal("the principal is missing from the request context")
			}
			seen = principal
			w.WriteHeader(http.StatusOK)
		}))

	recorder := httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodGet, "/v1/me", nil)
	request.Header.Set("Authorization", "Bearer good")
	handler.ServeHTTP(recorder, request)

	if recorder.Code != http.StatusOK {
		t.Fatalf("status = %d, want %d", recorder.Code, http.StatusOK)
	}
	if seen == nil || seen.Subject() != "ace-subject-1" {
		t.Fatalf("principal = %+v, want the verified subject", seen)
	}
	if directory.subject != "ace-subject-1" {
		t.Errorf("directory subject = %q, want the verified subject", directory.subject)
	}
}

func TestRequireIgnoresAClientSuppliedUserID(t *testing.T) {
	directory := testDirectory()
	verifier := &stubVerifier{
		token:    "good",
		identity: &oidc.Identity{Subject: "ace-subject-1"},
	}

	var seen *Principal
	handler := Require(verifier, directory)(http.HandlerFunc(
		func(w http.ResponseWriter, r *http.Request) {
			principal, _ := PrincipalFrom(r.Context())
			seen = principal
			w.WriteHeader(http.StatusOK)
		}))

	recorder := httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodGet, "/v1/me?user_id=someone-else", nil)
	request.Header.Set("Authorization", "Bearer good")
	request.Header.Set("X-User-Id", "someone-else")
	handler.ServeHTTP(recorder, request)

	if seen == nil {
		t.Fatal("the principal is missing from the request context")
	}
	if seen.Subject() != "ace-subject-1" {
		t.Errorf("subject = %q, want the verified subject", seen.Subject())
	}
	if seen.UserID() != directory.user.ID {
		t.Errorf("user id = %q, want the directory's user", seen.UserID())
	}
}

func TestRequireReportsAProvisioningFailureAsUnavailable(t *testing.T) {
	directory := testDirectory()
	directory.err = errors.New("database is down")
	verifier := &stubVerifier{token: "good", identity: &oidc.Identity{Subject: "ace-subject-1"}}

	handler := Require(verifier, directory)(http.HandlerFunc(
		func(w http.ResponseWriter, r *http.Request) {
			t.Error("the handler ran although the account could not be provisioned")
		}))

	recorder := httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodGet, "/v1/me", nil)
	request.Header.Set("Authorization", "Bearer good")
	handler.ServeHTTP(recorder, request)

	if recorder.Code != http.StatusServiceUnavailable {
		t.Fatalf("status = %d, want %d", recorder.Code, http.StatusServiceUnavailable)
	}
	if got := recorder.Body.String(); !strings.Contains(got, "identity_unavailable") {
		t.Errorf("body = %q, want the identity_unavailable code", got)
	}
}

func TestBearerTokenAcceptsAnyCasing(t *testing.T) {
	token, ok := bearerToken("bearer abc")
	if !ok || token != "abc" {
		t.Errorf("bearerToken() = (%q, %v), want (abc, true)", token, ok)
	}
}
