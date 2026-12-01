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

// anthropicRecorder is a local server that records what it was sent.
type anthropicRecorder struct {
	server  *httptest.Server
	request *http.Request
	body    []byte
}

func newAnthropicRecorder(t *testing.T, status int, response string) *anthropicRecorder {
	t.Helper()
	recorder := &anthropicRecorder{}
	recorder.server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		recorder.request = r.Clone(r.Context())
		body, _ := io.ReadAll(r.Body)
		recorder.body = body
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(status)
		_, _ = w.Write([]byte(response))
	}))
	t.Cleanup(recorder.server.Close)
	return recorder
}

// send performs the request and returns the body the provider received.
func (r *anthropicRecorder) send(t *testing.T, request *http.Request) []byte {
	t.Helper()
	response, err := r.server.Client().Do(request)
	if err != nil {
		t.Fatalf("the request could not be sent: %v", err)
	}
	defer response.Body.Close()
	if r.body == nil {
		t.Fatal("the provider received no body")
	}
	return r.body
}

func TestAnthropicRequestUsesTheDocumentedEndpointAndHeaders(t *testing.T) {
	recorder := newAnthropicRecorder(t, http.StatusOK, `{"id":"msg_1","content":[{"type":"text","text":"ok"}]}`)

	adapter := NewAnthropic()
	adapter.endpoint = recorder.server.URL

	request, err := adapter.NewRequest(context.Background(), &Credential{Value: "secret"}, Request{
		Model: "claude-4.5-sonnet",
		Messages: []Message{{
			Role:    RoleUser,
			Content: []Part{{Kind: PartText, Text: "Hello"}},
		}},
	})
	if err != nil {
		t.Fatalf("the request could not be created: %v", err)
	}
	if request.URL.Path != "/v1/messages" {
		t.Errorf("path = %q, want /v1/messages", request.URL.Path)
	}
	if request.Header.Get("anthropic-version") != AnthropicVersion {
		t.Errorf("anthropic-version = %q, want %q", request.Header.Get("anthropic-version"), AnthropicVersion)
	}
	if request.Header.Get("Authorization") != "Bearer secret" {
		t.Errorf("authorization = %q, want a bearer credential", request.Header.Get("Authorization"))
	}
	if request.Header.Get("Content-Type") != "application/json" {
		t.Errorf("content type = %q, want application/json", request.Header.Get("Content-Type"))
	}
}

func TestAnthropicRequestCarriesTheSystemPromptAndMaxTokens(t *testing.T) {
	recorder := newAnthropicRecorder(t, http.StatusOK, `{"id":"msg_1","content":[{"type":"text","text":"ok"}]}`)

	adapter := NewAnthropic()
	adapter.endpoint = recorder.server.URL

	maxTokens := 128
	request, err := adapter.NewRequest(context.Background(), &Credential{Value: "secret"}, Request{
		Model:     "claude-4.5-sonnet",
		System:    "Be brief.",
		MaxTokens: &maxTokens,
		Messages:  []Message{{Role: RoleUser, Content: []Part{{Kind: PartText, Text: "Hello"}}}},
	})
	if err != nil {
		t.Fatalf("the request could not be created: %v", err)
	}

	var payload map[string]any
	if err := json.Unmarshal(recorder.send(t, request), &payload); err != nil {
		t.Fatalf("the body could not be read: %v", err)
	}
	if payload["system"] != "Be brief." {
		t.Errorf("system = %v, want the system prompt", payload["system"])
	}
	if payload["max_tokens"] != float64(128) {
		t.Errorf("max_tokens = %v, want 128", payload["max_tokens"])
	}
}

func TestAnthropicRequestSetsADefaultMaxTokens(t *testing.T) {
	recorder := newAnthropicRecorder(t, http.StatusOK, `{"id":"msg_1","content":[{"type":"text","text":"ok"}]}`)

	adapter := NewAnthropic()
	adapter.endpoint = recorder.server.URL

	request, err := adapter.NewRequest(context.Background(), &Credential{Value: "secret"}, Request{
		Model:    "claude-4.5-sonnet",
		Messages: []Message{{Role: RoleUser, Content: []Part{{Kind: PartText, Text: "Hello"}}}},
	})
	if err != nil {
		t.Fatalf("the request could not be created: %v", err)
	}

	var payload map[string]any
	if err := json.Unmarshal(recorder.send(t, request), &payload); err != nil {
		t.Fatalf("the body could not be read: %v", err)
	}
	if payload["max_tokens"] != float64(AnthropicDefaultMaxTokens) {
		t.Errorf("max_tokens = %v, want the default %d", payload["max_tokens"], AnthropicDefaultMaxTokens)
	}
}

func TestAnthropicRequestTranslatesTools(t *testing.T) {
	recorder := newAnthropicRecorder(t, http.StatusOK, `{"id":"msg_1","content":[{"type":"text","text":"ok"}]}`)

	adapter := NewAnthropic()
	adapter.endpoint = recorder.server.URL

	request, err := adapter.NewRequest(context.Background(), &Credential{Value: "secret"}, Request{
		Model: "claude-4.5-sonnet",
		Tools: []Tool{{
			Name:        "lookup",
			Description: "Looks something up",
			Parameters:  json.RawMessage(`{"type":"object"}`),
		}},
		Messages: []Message{{Role: RoleUser, Content: []Part{{Kind: PartText, Text: "Hello"}}}},
	})
	if err != nil {
		t.Fatalf("the request could not be created: %v", err)
	}

	var payload struct {
		Tools []struct {
			Name        string          `json:"name"`
			Description string          `json:"description"`
			InputSchema json.RawMessage `json:"input_schema"`
		} `json:"tools"`
	}
	if err := json.Unmarshal(recorder.send(t, request), &payload); err != nil {
		t.Fatalf("the body could not be read: %v", err)
	}
	if len(payload.Tools) != 1 {
		t.Fatalf("tools = %d, want 1", len(payload.Tools))
	}
	if payload.Tools[0].Name != "lookup" {
		t.Errorf("tool name = %q, want lookup", payload.Tools[0].Name)
	}
	if string(payload.Tools[0].InputSchema) != `{"type":"object"}` {
		t.Errorf("input schema = %s, want the tool's schema", payload.Tools[0].InputSchema)
	}
}

func TestAnthropicParsesTheAnswerAndUsage(t *testing.T) {
	recorder := newAnthropicRecorder(t, http.StatusOK, `{
		"id":"msg_1","type":"message","role":"assistant","model":"claude-4.5-sonnet",
		"content":[{"type":"text","text":"Hello there"}],
		"stop_reason":"end_turn",
		"usage":{"input_tokens":11,"output_tokens":22}
	}`)

	adapter := NewAnthropic()
	adapter.endpoint = recorder.server.URL

	request, err := adapter.NewRequest(context.Background(), &Credential{Value: "secret"}, Request{
		Model:    "claude-4.5-sonnet",
		Messages: []Message{{Role: RoleUser, Content: []Part{{Kind: PartText, Text: "Hello"}}}},
	})
	if err != nil {
		t.Fatalf("the request could not be created: %v", err)
	}

	response, err := recorder.server.Client().Do(request)
	if err != nil {
		t.Fatalf("the request could not be sent: %v", err)
	}
	defer response.Body.Close()

	body, _ := io.ReadAll(response.Body)
	parsed, err := adapter.ParseResponse(response, body)
	if err != nil {
		t.Fatalf("the response could not be parsed: %v", err)
	}
	if len(parsed.Content) != 1 || parsed.Content[0].Text != "Hello there" {
		t.Errorf("content = %+v, want the answer text", parsed.Content)
	}
	if parsed.FinishReason != FinishStop {
		t.Errorf("finish reason = %q, want stop", parsed.FinishReason)
	}
	if parsed.Usage.PromptTokens != 11 || parsed.Usage.CompletionTokens != 22 {
		t.Errorf("usage = %+v, want 11 and 22", parsed.Usage)
	}
	if parsed.Usage.TotalTokens != 33 {
		t.Errorf("total tokens = %d, want 33", parsed.Usage.TotalTokens)
	}
}

func TestAnthropicParsesAToolUseBlock(t *testing.T) {
	recorder := newAnthropicRecorder(t, http.StatusOK, `{
		"id":"msg_1","content":[
			{"type":"text","text":"Looking it up"},
			{"type":"tool_use","id":"toolu_1","name":"lookup","input":{"query":"chyme"}}
		],
		"stop_reason":"tool_use","usage":{"input_tokens":5,"output_tokens":7}
	}`)

	adapter := NewAnthropic()
	adapter.endpoint = recorder.server.URL

	request, _ := adapter.NewRequest(context.Background(), &Credential{Value: "secret"}, Request{
		Model:    "claude-4.5-sonnet",
		Messages: []Message{{Role: RoleUser, Content: []Part{{Kind: PartText, Text: "Hello"}}}},
	})
	response, err := recorder.server.Client().Do(request)
	if err != nil {
		t.Fatalf("the request could not be sent: %v", err)
	}
	defer response.Body.Close()

	body, _ := io.ReadAll(response.Body)
	parsed, err := adapter.ParseResponse(response, body)
	if err != nil {
		t.Fatalf("the response could not be parsed: %v", err)
	}
	if parsed.FinishReason != FinishToolCall {
		t.Errorf("finish reason = %q, want tool_call", parsed.FinishReason)
	}

	var call *Part
	for index := range parsed.Content {
		if parsed.Content[index].Kind == PartToolCall {
			call = &parsed.Content[index]
		}
	}
	if call == nil {
		t.Fatal("no tool call was parsed")
	}
	if call.Text != "lookup" {
		t.Errorf("tool name = %q, want lookup", call.Text)
	}
	if call.ToolCallID != "toolu_1" {
		t.Errorf("tool call id = %q, want toolu_1", call.ToolCallID)
	}
	if !strings.Contains(string(call.ToolArguments), "chyme") {
		t.Errorf("tool arguments = %s, want the provider's input", call.ToolArguments)
	}
}

func TestAnthropicNormalizesItsErrors(t *testing.T) {
	recorder := newAnthropicRecorder(t, http.StatusTooManyRequests, `{"type":"error","error":{"type":"rate_limit_error","message":"slow down"}}`)

	adapter := NewAnthropic()
	adapter.endpoint = recorder.server.URL

	request, _ := adapter.NewRequest(context.Background(), &Credential{Value: "secret"}, Request{
		Model:    "claude-4.5-sonnet",
		Messages: []Message{{Role: RoleUser, Content: []Part{{Kind: PartText, Text: "Hello"}}}},
	})
	response, err := recorder.server.Client().Do(request)
	if err != nil {
		t.Fatalf("the request could not be sent: %v", err)
	}
	defer response.Body.Close()

	body, _ := io.ReadAll(response.Body)
	normalized := adapter.NormalizeError(response, body)
	if normalized == nil {
		t.Fatal("the failure was not normalized")
	}
	if normalized.Code != ErrorRateLimited {
		t.Errorf("code = %q, want %q", normalized.Code, ErrorRateLimited)
	}
	if !normalized.Retryable {
		t.Error("a rate limit is not marked as retryable")
	}
	if strings.Contains(normalized.Message, "slow down") {
		t.Error("the provider's message reached Chyme's error")
	}
}

func TestAnthropicNeverDisclosesTheCredential(t *testing.T) {
	recorder := newAnthropicRecorder(t, http.StatusUnauthorized, `{"type":"error","error":{"type":"authentication_error","message":"invalid key sk-abcdef"}}`)

	adapter := NewAnthropic()
	adapter.endpoint = recorder.server.URL

	request, _ := adapter.NewRequest(context.Background(), &Credential{Value: "sk-abcdef"}, Request{
		Model:    "claude-4.5-sonnet",
		Messages: []Message{{Role: RoleUser, Content: []Part{{Kind: PartText, Text: "Hello"}}}},
	})
	response, err := recorder.server.Client().Do(request)
	if err != nil {
		t.Fatalf("the request could not be sent: %v", err)
	}
	defer response.Body.Close()

	body, _ := io.ReadAll(response.Body)
	normalized := adapter.NormalizeError(response, body)
	if strings.Contains(normalized.Message, "sk-abcdef") {
		t.Error("the credential reached Chyme's error message")
	}
}

func TestAnthropicStreamsTheDocumentedEvents(t *testing.T) {
	stream := "event: message_start\n" +
		"data: {\"type\":\"message_start\",\"message\":{\"model\":\"claude-4.5-sonnet\",\"usage\":{\"input_tokens\":9,\"output_tokens\":0}}}\n\n" +
		"event: content_block_start\n" +
		"data: {\"type\":\"content_block_start\",\"index\":0,\"content_block\":{\"type\":\"text\",\"text\":\"\"}}\n\n" +
		"event: content_block_delta\n" +
		"data: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"text_delta\",\"text\":\"Hello\"}}\n\n" +
		"event: content_block_delta\n" +
		"data: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"text_delta\",\"text\":\" there\"}}\n\n" +
		"event: message_delta\n" +
		"data: {\"type\":\"message_delta\",\"delta\":{\"stop_reason\":\"end_turn\"},\"usage\":{\"input_tokens\":9,\"output_tokens\":5}}\n\n" +
		"event: message_stop\n" +
		"data: {\"type\":\"message_stop\"}\n\n"

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(stream))
	}))
	defer server.Close()

	adapter := NewAnthropic()
	adapter.endpoint = server.URL

	request, _ := adapter.NewRequest(context.Background(), &Credential{Value: "secret"}, Request{
		Model:    "claude-4.5-sonnet",
		Stream:   true,
		Messages: []Message{{Role: RoleUser, Content: []Part{{Kind: PartText, Text: "Hello"}}}},
	})
	response, err := server.Client().Do(request)
	if err != nil {
		t.Fatalf("the request could not be sent: %v", err)
	}
	defer response.Body.Close()

	providerStream, err := adapter.NewStream(response)
	if err != nil {
		t.Fatalf("the stream could not be opened: %v", err)
	}
	defer providerStream.Close()

	text := strings.Builder{}
	usage := Usage{}
	finish := FinishReason("")
	for {
		event, err := providerStream.Next()
		if err == io.EOF {
			break
		}
		if err != nil {
			t.Fatalf("the stream failed: %v", err)
		}
		switch event.Kind {
		case EventTextDelta:
			text.WriteString(event.Text)
		case EventUsage:
			usage = event.Usage
		case EventFinish:
			finish = event.FinishReason
		}
	}

	if text.String() != "Hello there" {
		t.Errorf("text = %q, want %q", text.String(), "Hello there")
	}
	if usage.CompletionTokens != 5 {
		t.Errorf("completion tokens = %d, want 5", usage.CompletionTokens)
	}
	if finish != FinishStop {
		t.Errorf("finish reason = %q, want stop", finish)
	}
}

func TestAnthropicListsItsModels(t *testing.T) {
	recorder := newAnthropicRecorder(t, http.StatusOK, `{"data":[{"id":"claude-4.5-sonnet","display_name":"Claude Sonnet"}]}`)

	adapter := NewAnthropic()
	adapter.endpoint = recorder.server.URL

	models, err := adapter.ListModels(context.Background(), recorder.server.Client(), &Credential{Value: "secret"})
	if err != nil {
		t.Fatalf("the models could not be listed: %v", err)
	}
	if len(models) != 1 {
		t.Fatalf("models = %d, want 1", len(models))
	}
	if models[0].ID != "claude-4.5-sonnet" {
		t.Errorf("model = %q, want claude-4.5-sonnet", models[0].ID)
	}
	if models[0].Provider != "anthropic" {
		t.Errorf("provider = %q, want anthropic", models[0].Provider)
	}
}
