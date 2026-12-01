package providers

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestResolveEndpointKeepsTheProvidersOwnPath(t *testing.T) {
	cases := []struct {
		base string
		path string
		want string
	}{
		{base: "https://api.openai.com/v1", path: "/chat/completions", want: "https://api.openai.com/v1/chat/completions"},
		{base: "https://api.openai.com/v1", path: "/models", want: "https://api.openai.com/v1/models"},
		{
			base: "https://generativelanguage.googleapis.com",
			path: "v1beta/models/gemini-4-carbon:generateContent",
			want: "https://generativelanguage.googleapis.com/v1beta/models/gemini-4-carbon:generateContent",
		},
	}

	for _, testCase := range cases {
		got, err := ResolveEndpoint(testCase.base, testCase.path)
		if err != nil {
			t.Fatalf("%s + %s: %v", testCase.base, testCase.path, err)
		}
		if got != testCase.want {
			t.Errorf("%s + %s = %q, want %q", testCase.base, testCase.path, got, testCase.want)
		}
	}
}

func TestResolveEndpointRefusesToLeaveTheProvider(t *testing.T) {
	cases := []struct {
		base string
		path string
	}{
		{base: "https://api.openai.com/v1", path: "https://evil.example/steal"},
		{base: "https://api.openai.com/v1", path: "//evil.example/steal"},
		{base: "https://api.openai.com/v1", path: "../../etc/passwd"},
		{base: "https://api.openai.com/v1", path: "chat/../../elsewhere"},
		{base: "https://api.openai.com/v1", path: ""},
		{base: "not-a-url", path: "/chat/completions"},
		{base: "ftp://api.openai.com/v1", path: "/chat/completions"},
	}

	for _, testCase := range cases {
		got, err := ResolveEndpoint(testCase.base, testCase.path)
		if err == nil {
			t.Errorf("%s + %s was accepted as %q", testCase.base, testCase.path, got)
		}
	}
}

func TestAModelNameCannotWalkOutOfTheGeminiPath(t *testing.T) {
	adapter := NewGemini()
	adapter.endpoint = "https://generativelanguage.googleapis.com"

	_, err := adapter.NewRequest(context.Background(), &Credential{Value: "secret"}, Request{
		Model: "../../../other-provider/steal",
	})
	if err == nil {
		t.Fatal("a model name that walks out of the provider's API was accepted")
	}
	if !strings.Contains(err.Error(), "may not leave") {
		t.Errorf("error = %q, want it to name the refused path", err.Error())
	}
}

func TestAModelNameWithASlashStaysInsideTheProvidersPath(t *testing.T) {
	adapter := NewGemini()
	adapter.endpoint = "https://generativelanguage.googleapis.com"

	request, err := adapter.NewRequest(context.Background(), &Credential{Value: "secret"}, Request{
		Model: "other/steal",
	})
	if err != nil {
		t.Fatalf("the request could not be created: %v", err)
	}
	if request.URL.Host != "generativelanguage.googleapis.com" {
		t.Errorf("the request host = %q, want the provider's own host", request.URL.Host)
	}
	escaped := request.URL.EscapedPath()
	if !strings.HasPrefix(escaped, "/v1beta/models/") {
		t.Errorf("the request path = %q, want it to stay under the provider's models path", escaped)
	}
	if strings.Contains(escaped, "/other/steal") {
		t.Errorf("the request path = %q, want the slash escaped", escaped)
	}
}

func TestTheClientRefusesARedirectToAnotherHost(t *testing.T) {
	other := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
	}))
	defer other.Close()

	origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, other.URL+"/moved", http.StatusFound)
	}))
	defer origin.Close()

	client := NewClient(DefaultLimits)
	response, err := client.Get(origin.URL + "/start")
	if err == nil {
		response.Body.Close()
		t.Fatal("the redirect to another host was followed")
	}
	if !strings.Contains(err.Error(), "another host") {
		t.Errorf("error = %q, want it to name the refused redirect", err.Error())
	}
}

func TestTheClientFollowsARedirectOnTheSameHost(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/start" {
			http.Redirect(w, r, "/moved", http.StatusFound)
			return
		}
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("arrived"))
	}))
	defer server.Close()

	client := NewClient(DefaultLimits)
	response, err := client.Get(server.URL + "/start")
	if err != nil {
		t.Fatalf("the redirect was refused: %v", err)
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		t.Errorf("status = %d, want %d", response.StatusCode, http.StatusOK)
	}
}

func TestTheClientHasADeadline(t *testing.T) {
	client := NewClient(Limits{RequestTimeout: 50 * time.Millisecond, ConnectTimeout: 50 * time.Millisecond})
	if client.Timeout <= 0 {
		t.Error("the client has no timeout")
	}
	if client.Timeout != 50*time.Millisecond {
		t.Errorf("timeout = %v, want 50ms", client.Timeout)
	}
}

func TestReadBoundedStopsAtTheLimit(t *testing.T) {
	body := strings.Repeat("x", 100)

	data, truncated, err := ReadBounded(strings.NewReader(body), 10)
	if err != nil {
		t.Fatalf("the read failed: %v", err)
	}
	if !truncated {
		t.Error("the truncation was not reported")
	}
	if len(data) != 10 {
		t.Errorf("read %d bytes, want 10", len(data))
	}
}

func TestReadBoundedReadsAShortBodyWhole(t *testing.T) {
	data, truncated, err := ReadBounded(strings.NewReader("short"), 1024)
	if err != nil {
		t.Fatalf("the read failed: %v", err)
	}
	if truncated {
		t.Error("a short body was reported as truncated")
	}
	if string(data) != "short" {
		t.Errorf("body = %q, want %q", string(data), "short")
	}
}

func TestRequestContextAddsTheDeadline(t *testing.T) {
	ctx, cancel := RequestContext(context.Background(), DefaultLimits)
	defer cancel()

	deadline, ok := ctx.Deadline()
	if !ok {
		t.Fatal("the context has no deadline")
	}
	if time.Until(deadline) > DefaultLimits.RequestTimeout+time.Second {
		t.Errorf("the deadline is %v away, want it within the limit", time.Until(deadline))
	}
}
