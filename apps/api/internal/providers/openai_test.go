package providers

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// recordedRequest is what a test server saw.
type recordedRequest struct {
	Method string
	Path   string
	Query  string
	Header http.Header
	Body   string
}

// recordingServer answers with a fixed status and body and records the
// request it received.
type recordingServer struct {
	server   *httptest.Server
	requests []recordedRequest
	status   int
	body     string
	stream   bool
}

// newRecordingServer starts a test server.
func newRecordingServer(t *testing.T) *recordingServer {
	t.Helper()

	recorder := &recordingServer{status: http.StatusOK, body: "{}"}
	recorder.server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		recorder.requests = append(recorder.requests, recordedRequest{
			Method: r.Method,
			Path:   r.URL.Path,
			Query:  r.URL.RawQuery,
			Header: r.Header.Clone(),
			Body:   string(body),
		})

		if recorder.stream {
			w.Header().Set("Content-Type", "text/event-stream")
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte(recorder.body))
			return
		}

		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(recorder.status)
		_, _ = w.Write([]byte(recorder.body))
	}))
	t.Cleanup(recorder.server.Close)
	return recorder
}

// last returns the most recent recorded request.
func (s *recordingServer) last(t *testing.T) recordedRequest {
	t.Helper()
	if len(s.requests) == 0 {
		t.Fatal("the provider was never called")
	}
	return s.requests[len(s.requests)-1]
}

func TestOpenAIRequestUsesTheDocumentedEndpointAndHeader(t *testing.T) {
	adapter := NewOpenAI()

	request, err := adapter.NewRequest(context.Background(), &Credential{Value: "sk-test"},
		Request{Model: "gpt-4o-mini", Messages: []Message{
			{Role: RoleUser, Content: []Part{{Kind: PartText, Text: "Hello"}}},
		}})
	if err != nil {
		t.Fatalf("NewRequest() error = %v", err)
	}

	if request.URL.String() != "https://api.openai.com/v1/chat/completions" {
		t.Errorf("url = %q, want the documented chat completions endpoint", request.URL)
	}
	if got := request.Header.Get("Authorization"); got != "Bearer sk-test" {
		t.Errorf("Authorization = %q, want the bearer credential", got)
	}
	if got := request.Header.Get("Content-Type"); got != "application/json" {
		t.Errorf("Content-Type = %q, want application/json", got)
	}
}

func TestOpenAIRequestCarriesTheSystemInstructionAndParameters(t *testing.T) {
	adapter := NewOpenAI()
	temperature := 0.4
	maxTokens := 256

	request, err := adapter.NewRequest(context.Background(), &Credential{Value: "sk-test"},
		Request{
			Model:       "gpt-4o-mini",
			System:      "Be brief.",
			Messages:    []Message{{Role: RoleUser, Content: []Part{{Kind: PartText, Text: "Hello"}}}},
			Temperature: &temperature,
			MaxTokens:   &maxTokens,
			Stop:        []string{"END"},
		})
	if err != nil {
		t.Fatalf("NewRequest() error = %v", err)
	}

	body, err := io.ReadAll(request.Body)
	if err != nil {
		t.Fatalf("read body: %v", err)
	}
	var payload map[string]any
	if err := json.Unmarshal(body, &payload); err != nil {
		t.Fatalf("decode body: %v", err)
	}

	messages, ok := payload["messages"].([]any)
	if !ok || len(messages) != 2 {
		t.Fatalf("messages = %v, want the system message and the user message", payload["messages"])
	}
	first, _ := messages[0].(map[string]any)
	if first["role"] != "system" || first["content"] != "Be brief." {
		t.Errorf("first message = %v, want the system instruction", first)
	}
	if payload["model"] != "gpt-4o-mini" {
		t.Errorf("model = %v, want gpt-4o-mini", payload["model"])
	}
	if payload["temperature"] != 0.4 {
		t.Errorf("temperature = %v, want 0.4", payload["temperature"])
	}
	if payload["max_completion_tokens"] != float64(256) {
		t.Errorf("max_completion_tokens = %v, want 256", payload["max_completion_tokens"])
	}
}

func TestOpenAIRequestRefusesAMissingCredential(t *testing.T) {
	adapter := NewOpenAI()
	if _, err := adapter.NewRequest(context.Background(), nil, Request{Model: "gpt-4o-mini"}); err == nil {
		t.Fatal("NewRequest() error = nil, want a rejection without a credential")
	}
	if _, err := adapter.NewRequest(context.Background(), &Credential{Value: " "},
		Request{Model: "gpt-4o-mini"}); err == nil {
		t.Fatal("NewRequest() error = nil, want a rejection for a blank credential")
	}
}

func TestOpenAIRequestRefusesAMissingModel(t *testing.T) {
	adapter := NewOpenAI()
	if _, err := adapter.NewRequest(context.Background(), &Credential{Value: "sk-test"},
		Request{}); err == nil {
		t.Fatal("NewRequest() error = nil, want a rejection without a model")
	}
}

func TestOpenAIParseResponseNormalizesTheAnswer(t *testing.T) {
	adapter := NewOpenAI()
	body := []byte(`{
	  "id": "chatcmpl-1",
	  "object": "chat.completion",
	  "model": "gpt-4o-mini-2024-07-18",
	  "choices": [{"index": 0, "message": {"role": "assistant", "content": "Hello there"}, "finish_reason": "stop"}],
	  "usage": {"prompt_tokens": 9, "completion_tokens": 12, "total_tokens": 21}
	}`)

	response, err := adapter.ParseResponse(nil, body)
	if err != nil {
		t.Fatalf("ParseResponse() error = %v", err)
	}
	if response.Model != "gpt-4o-mini-2024-07-18" {
		t.Errorf("model = %q, want the provider model", response.Model)
	}
	if len(response.Content) != 1 || response.Content[0].Text != "Hello there" {
		t.Errorf("content = %v, want the answer text", response.Content)
	}
	if response.FinishReason != FinishStop {
		t.Errorf("finish reason = %q, want %q", response.FinishReason, FinishStop)
	}
	if response.Usage.TotalTokens != 21 {
		t.Errorf("total tokens = %d, want 21", response.Usage.TotalTokens)
	}
}

func TestOpenAIParseResponseReportsAnEmptyAnswer(t *testing.T) {
	adapter := NewOpenAI()
	if _, err := adapter.ParseResponse(nil, []byte(`{"choices":[]}`)); err == nil {
		t.Fatal("ParseResponse() error = nil, want a rejection for an empty answer")
	}
}

func TestOpenAIParseResponseKeepsToolCalls(t *testing.T) {
	adapter := NewOpenAI()
	body := []byte(`{
	  "model": "gpt-4o-mini",
	  "choices": [{"message": {"role": "assistant", "content": null,
	    "tool_calls": [{"id": "call_1", "type": "function",
	      "function": {"name": "list_models", "arguments": "{\"limit\":5}"}}]}, "finish_reason": "tool_calls"}]
	}`)

	response, err := adapter.ParseResponse(nil, body)
	if err != nil {
		t.Fatalf("ParseResponse() error = %v", err)
	}
	if response.FinishReason != FinishToolCall {
		t.Errorf("finish reason = %q, want %q", response.FinishReason, FinishToolCall)
	}
	if len(response.Content) != 1 || response.Content[0].Kind != PartToolCall {
		t.Fatalf("content = %v, want one tool call", response.Content)
	}
	if response.Content[0].Text != "list_models" {
		t.Errorf("tool name = %q, want list_models", response.Content[0].Text)
	}
}

func TestOpenAIStreamYieldsNormalizedEvents(t *testing.T) {
	recorder := newRecordingServer(t)
	recorder.stream = true
	recorder.body = strings.Join([]string{
		`data: {"model":"gpt-4o-mini","choices":[{"delta":{"content":"Hel"}}]}`,
		"",
		`data: {"model":"gpt-4o-mini","choices":[{"delta":{"content":"lo"}}]}`,
		"",
		`data: {"model":"gpt-4o-mini","choices":[{"delta":{},"finish_reason":"stop"}]}`,
		"",
		`data: {"model":"gpt-4o-mini","choices":[],"usage":{"prompt_tokens":5,"completion_tokens":2,"total_tokens":7}}`,
		"",
		"data: [DONE]",
		"",
		"",
	}, "\n")

	adapter := NewOpenAI()
	adapter.endpoint = recorder.server.URL + "/v1"
	request, err := adapter.NewRequest(context.Background(), &Credential{Value: "sk-test"},
		Request{Model: "gpt-4o-mini", Stream: true})
	if err != nil {
		t.Fatalf("NewRequest() error = %v", err)
	}

	response, err := recorder.server.Client().Do(request)
	if err != nil {
		t.Fatalf("do request: %v", err)
	}
	defer func() { _ = response.Body.Close() }()

	stream, err := adapter.NewStream(response)
	if err != nil {
		t.Fatalf("NewStream() error = %v", err)
	}
	defer func() { _ = stream.Close() }()

	var text strings.Builder
	var sawFinish bool
	var sawUsage bool
	for {
		event, err := stream.Next()
		if err == io.EOF {
			break
		}
		if err != nil {
			t.Fatalf("Next() error = %v", err)
		}
		switch event.Kind {
		case EventTextDelta:
			text.WriteString(event.Text)
		case EventFinish:
			sawFinish = true
			if event.FinishReason != FinishStop {
				t.Errorf("finish reason = %q, want %q", event.FinishReason, FinishStop)
			}
		case EventUsage:
			sawUsage = true
			if event.Usage.TotalTokens != 7 {
				t.Errorf("total tokens = %d, want 7", event.Usage.TotalTokens)
			}
		}
	}

	if text.String() != "Hello" {
		t.Errorf("text = %q, want Hello", text.String())
	}
	if !sawFinish {
		t.Error("the stream carried no finish event")
	}
	if !sawUsage {
		t.Error("the stream carried no usage event")
	}
}

func TestOpenAIListModelsReadsTheDocumentedList(t *testing.T) {
	recorder := newRecordingServer(t)
	recorder.body = `{"object":"list","data":[{"id":"gpt-4o-mini","owned_by":"openai"},{"id":"gpt-4o","owned_by":"openai"}]}`

	adapter := NewOpenAI()
	adapter.endpoint = recorder.server.URL + "/v1"

	models, err := adapter.ListModels(context.Background(), recorder.server.Client(),
		&Credential{Value: "sk-test"})
	if err != nil {
		t.Fatalf("ListModels() error = %v", err)
	}
	if len(models) != 2 {
		t.Fatalf("models = %d, want 2", len(models))
	}
	if models[0].ID != "gpt-4o-mini" || models[0].Provider != "openai" {
		t.Errorf("model = %+v, want the provider model", models[0])
	}

	recorded := recorder.last(t)
	if recorded.Path != "/v1/models" {
		t.Errorf("path = %q, want /v1/models", recorded.Path)
	}
	if recorded.Header.Get("Authorization") != "Bearer sk-test" {
		t.Errorf("Authorization = %q, want the bearer credential", recorded.Header.Get("Authorization"))
	}
}

func TestOpenAINormalizeErrorMapsTheProviderVocabulary(t *testing.T) {
	adapter := NewOpenAI()

	cases := []struct {
		name     string
		status   int
		body     string
		wantCode ErrorCode
	}{
		{"invalid key", http.StatusUnauthorized, `{"error":{"code":"invalid_api_key"}}`, ErrorAuthenticationFailed},
		{"rate limit", http.StatusTooManyRequests, `{"error":{"code":"rate_limit_exceeded"}}`, ErrorRateLimited},
		{"no quota", http.StatusTooManyRequests, `{"error":{"code":"insufficient_quota"}}`, ErrorQuotaExceeded},
		{"long context", http.StatusBadRequest, `{"error":{"code":"context_length_exceeded"}}`, ErrorContextLengthExceeded},
		{"unknown model", http.StatusNotFound, `{"error":{"code":"model_not_found"}}`, ErrorModelNotFound},
		{"unknown code", http.StatusBadRequest, `{"error":{"code":"something_new"}}`, ErrorInvalidRequest},
		{"no body", http.StatusInternalServerError, `not json`, ErrorProviderError},
	}

	for _, testCase := range cases {
		t.Run(testCase.name, func(t *testing.T) {
			response := &http.Response{StatusCode: testCase.status}
			err := adapter.NormalizeError(response, []byte(testCase.body))
			if err.Code != testCase.wantCode {
				t.Errorf("code = %q, want %q", err.Code, testCase.wantCode)
			}
			if err.HTTPStatus == 0 {
				t.Error("the error has no HTTP status")
			}
		})
	}
}

func TestProviderErrorsNeverCarryTheProviderBody(t *testing.T) {
	adapter := NewOpenAI()
	body := []byte(`{"error":{"message":"sk-live-1234567890 is invalid for account org_999","code":"invalid_api_key"}}`)

	err := adapter.NormalizeError(&http.Response{StatusCode: http.StatusUnauthorized}, body)
	if strings.Contains(err.Message, "sk-live") {
		t.Errorf("message = %q, want no part of the provider body", err.Message)
	}
	if strings.Contains(err.Message, "org_999") {
		t.Errorf("message = %q, want no account details", err.Message)
	}
}

func TestStatusErrorMapsTheCommonStatuses(t *testing.T) {
	cases := map[int]ErrorCode{
		http.StatusBadRequest:            ErrorInvalidRequest,
		http.StatusUnauthorized:          ErrorAuthenticationFailed,
		http.StatusForbidden:             ErrorPermissionDenied,
		http.StatusNotFound:              ErrorModelNotFound,
		http.StatusTooManyRequests:       ErrorRateLimited,
		http.StatusPaymentRequired:       ErrorQuotaExceeded,
		http.StatusServiceUnavailable:    ErrorProviderUnavailable,
		http.StatusBadGateway:            ErrorProviderUnavailable,
		http.StatusRequestEntityTooLarge: ErrorContextLengthExceeded,
	}

	for status, want := range cases {
		if got := statusError("openai", status); got.Code != want {
			t.Errorf("status %d: code = %q, want %q", status, got.Code, want)
		}
	}
}
