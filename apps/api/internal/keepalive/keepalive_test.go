package keepalive

import (
	"context"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestPingSendsServiceRoleHeaders(t *testing.T) {
	var gotPath, gotKey, gotAuth string
	var calls int32
	stub := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		atomic.AddInt32(&calls, 1)
		gotPath = r.URL.RequestURI()
		gotKey = r.Header.Get("apikey")
		gotAuth = r.Header.Get("Authorization")
		w.WriteHeader(http.StatusOK)
		_, _ = io.WriteString(w, `[]`)
	}))
	defer stub.Close()

	if err := Ping(context.Background(), stub.Client(), stub.URL, "service-key"); err != nil {
		t.Fatalf("Ping() error = %v, want nil", err)
	}
	if atomic.LoadInt32(&calls) != 1 {
		t.Errorf("calls = %d, want 1", calls)
	}
	if gotPath != "/rest/v1/users?select=id&limit=1" {
		t.Errorf("path = %q, want /rest/v1/users?select=id&limit=1", gotPath)
	}
	if gotKey != "service-key" {
		t.Errorf("apikey header = %q, want service-key", gotKey)
	}
	if gotAuth != "Bearer service-key" {
		t.Errorf("Authorization header = %q, want Bearer service-key", gotAuth)
	}
}

func TestPingFailsOnNon2xx(t *testing.T) {
	stub := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Error(w, "boom", http.StatusInternalServerError)
	}))
	defer stub.Close()

	err := Ping(context.Background(), stub.Client(), stub.URL, "service-key")
	if err == nil {
		t.Fatal("Ping() error = nil, want an error for a 500 response")
	}
	if !strings.Contains(err.Error(), "500") {
		t.Errorf("error = %v, want it to mention the status code", err)
	}
}

func TestPingFailsWhenUnreachable(t *testing.T) {
	// Bind a port and release it, so the follow-up dial is refused. A released
	// port is the one way to be sure nothing is listening anymore.
	stub := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {}))
	url := stub.URL
	client := stub.Client()
	stub.Close()

	err := Ping(context.Background(), client, url, "service-key")
	if err == nil {
		t.Fatal("Ping() error = nil, want an error when the host is unreachable")
	}
}

func TestRunReturnsPromptlyWhenContextIsCanceled(t *testing.T) {
	stub := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
	}))
	defer stub.Close()

	ctx, cancel := context.WithCancel(context.Background())
	cancel() // already canceled: Run must notice and return

	done := make(chan struct{})
	go func() {
		defer close(done)
		Run(ctx, time.Hour, stub.URL, "service-key", slog.New(slog.NewJSONHandler(io.Discard, nil)))
	}()

	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("Run() did not return after the context was canceled")
	}
}
