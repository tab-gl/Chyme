package providers

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"testing"
)

func TestGeminiRequestUsesTheDocumentedEndpointAndHeader(t *testing.T) {
	adapter := NewGemini()

	request, err := adapter.NewRequest(context.Background(), &Credential{Value: "AIza-test"},
		Request{Model: "gemini-2.0-flash", Messages: []Message{
			{Role: RoleUser, Content: []Part{{Kind: PartText, Text: "Hello"}}},
		}})
	if err != nil {
		t.Fatalf("NewRequest() error = %v", err)
	}

	if request.URL.Path != "/v1beta/models/gemini-2.0-flash:generateContent" {
		t.Errorf("path = %q, want the documented generateContent path", request.URL.Path)
	}
	if got := request.Header.Get("x-goog-api-key"); got != "AIza-test" {
		t.Errorf("x-goog-api-key = %q, want the credential", got)
	}
}

func TestGeminiStreamRequestUsesTheStreamEndpoint(t *testing.T) {
	adapter := NewGemini()

	request, err := adapter.NewRequest(context.Background(), &Credential{Value: "AIza-test"},
		Request{Model: "gemini-2.0-flash", Stream: true})
	if err != nil {
		t.Fatalf("NewRequest() error = %v", err)
	}

	if request.URL.Path != "/v1beta/models/gemini-2.0-flash:streamGenerateContent" {
		t.Errorf("path = %q, want the documented stream path", request.URL.Path)
	}
	if request.URL.Query().Get("alt") != "sse" {
		t.Errorf("alt = %q, want sse", request.URL.Query().Get("alt"))
	}
}

func TestGeminiRequestMapsTheSystemInstructionAndRoles(t *testing.T) {
	adapter := NewGemini()

	request, err := adapter.NewRequest(context.Background(), &Credential{Value: "AIza-test"},
		Request{
			Model:  "gemini-2.0-flash",
			System: "Be brief.",
			Messages: []Message{
				{Role: RoleUser, Content: []Part{{Kind: PartText, Text: "Hello"}}},
				{Role: RoleAssistant, Content: []Part{{Kind: PartText, Text: "Hi"}}},
			},
		})
	if err != nil {
		t.Fatalf("NewRequest() error = %v", err)
	}

	body, err := io.ReadAll(request.Body)
	if err != nil {
		t.Fatalf("read body: %v", err)
	}
	var payload struct {
		Contents []struct {
			Role  string `json:"role"`
			Parts []struct {
				Text string `json:"text"`
			} `json:"parts"`
		} `json:"contents"`
		SystemInstruction struct {
			Parts []struct {
				Text string `json:"text"`
			} `json:"parts"`
		} `json:"systemInstruction"`
	}
	if err := json.Unmarshal(body, &payload); err != nil {
		t.Fatalf("decode body: %v", err)
	}

	if payload.SystemInstruction.Parts[0].Text != "Be brief." {
		t.Errorf("system instruction = %v, want the instruction", payload.SystemInstruction)
	}
	if len(payload.Contents) != 2 {
		t.Fatalf("contents = %d, want two turns", len(payload.Contents))
	}
	if payload.Contents[0].Role != "user" {
		t.Errorf("first role = %q, want user", payload.Contents[0].Role)
	}
	if payload.Contents[1].Role != "model" {
		t.Errorf("second role = %q, want model", payload.Contents[1].Role)
	}
}

func TestGeminiParseResponseNormalizesTheAnswer(t *testing.T) {
	adapter := NewGemini()
	body := []byte(`{
	  "candidates": [{"content": {"role": "model", "parts": [{"text": "Hello there"}]}, "finishReason": "STOP", "index": 0}],
	  "usageMetadata": {"promptTokenCount": 4, "candidatesTokenCount": 6, "totalTokenCount": 10},
	  "modelVersion": "gemini-2.0-flash-001"
	}`)

	response, err := adapter.ParseResponse(nil, body)
	if err != nil {
		t.Fatalf("ParseResponse() error = %v", err)
	}
	if response.Model != "gemini-2.0-flash-001" {
		t.Errorf("model = %q, want the provider model", response.Model)
	}
	if len(response.Content) != 1 || response.Content[0].Text != "Hello there" {
		t.Errorf("content = %v, want the answer text", response.Content)
	}
	if response.FinishReason != FinishStop {
		t.Errorf("finish reason = %q, want %q", response.FinishReason, FinishStop)
	}
	if response.Usage.TotalTokens != 10 {
		t.Errorf("total tokens = %d, want 10", response.Usage.TotalTokens)
	}
}

func TestGeminiParseResponseReportsABlockedPrompt(t *testing.T) {
	adapter := NewGemini()
	body := []byte(`{"promptFeedback": {"blockReason": "SAFETY"}}`)

	if _, err := adapter.ParseResponse(nil, body); err == nil {
		t.Fatal("ParseResponse() error = nil, want a rejection for a blocked prompt")
	}
}

func TestGeminiStreamYieldsNormalizedEvents(t *testing.T) {
	recorder := newRecordingServer(t)
	recorder.stream = true
	recorder.body = strings.Join([]string{
		`data: {"candidates":[{"content":{"role":"model","parts":[{"text":"Hel"}]}}]}`,
		"",
		`data: {"candidates":[{"content":{"role":"model","parts":[{"text":"lo"}]}}]}`,
		"",
		`data: {"candidates":[{"content":{"role":"model","parts":[]},"finishReason":"STOP"}]}`,
		"",
		"",
	}, "\n")

	adapter := NewGemini()
	adapter.endpoint = recorder.server.URL

	request, err := adapter.NewRequest(context.Background(), &Credential{Value: "AIza-test"},
		Request{Model: "gemini-2.0-flash", Stream: true})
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
		}
	}

	if text.String() != "Hello" {
		t.Errorf("text = %q, want Hello", text.String())
	}
	if !sawFinish {
		t.Error("the stream carried no finish event")
	}
}

func TestGeminiListModelsReadsTheDocumentedList(t *testing.T) {
	recorder := newRecordingServer(t)
	recorder.body = `{"models": [
	  {"name": "models/gemini-2.0-flash", "displayName": "Gemini 2.0 Flash",
	   "inputTokenLimit": 1048576, "supportedGenerationMethods": ["generateContent", "streamGenerateContent"]}
	]}`

	adapter := NewGemini()
	adapter.endpoint = recorder.server.URL

	models, err := adapter.ListModels(context.Background(), recorder.server.Client(),
		&Credential{Value: "AIza-test"})
	if err != nil {
		t.Fatalf("ListModels() error = %v", err)
	}
	if len(models) != 1 {
		t.Fatalf("models = %d, want 1", len(models))
	}
	if models[0].ID != "gemini-2.0-flash" {
		t.Errorf("id = %q, want the model without the models/ prefix", models[0].ID)
	}
	if models[0].ContextWindow != 1048576 {
		t.Errorf("context window = %d, want 1048576", models[0].ContextWindow)
	}
	if len(models[0].Capabilities) != 2 {
		t.Errorf("capabilities = %v, want chat and streaming", models[0].Capabilities)
	}

	recorded := recorder.last(t)
	if recorded.Path != "/v1beta/models" {
		t.Errorf("path = %q, want /v1beta/models", recorded.Path)
	}
	if recorded.Header.Get("x-goog-api-key") != "AIza-test" {
		t.Errorf("x-goog-api-key = %q, want the credential", recorded.Header.Get("x-goog-api-key"))
	}
}

func TestGeminiNormalizeErrorMapsTheProviderVocabulary(t *testing.T) {
	adapter := NewGemini()

	cases := []struct {
		name     string
		status   int
		body     string
		wantCode ErrorCode
	}{
		{"no key", http.StatusUnauthorized, `{"error":{"code":401,"status":"UNAUTHENTICATED"}}`, ErrorAuthenticationFailed},
		{"blocked", http.StatusBadRequest, `{"error":{"code":400,"status":"INVALID_ARGUMENT"}}`, ErrorInvalidRequest},
		{"rate limit", http.StatusTooManyRequests, `{"error":{"code":429,"status":"RESOURCE_EXHAUSTED"}}`, ErrorRateLimited},
		{"unknown", http.StatusInternalServerError, `{"error":{"code":500,"status":"INTERNAL"}}`, ErrorProviderError},
	}

	for _, testCase := range cases {
		t.Run(testCase.name, func(t *testing.T) {
			err := adapter.NormalizeError(&http.Response{StatusCode: testCase.status}, []byte(testCase.body))
			if err.Code != testCase.wantCode {
				t.Errorf("code = %q, want %q", err.Code, testCase.wantCode)
			}
		})
	}
}

func TestAdaptersNeverAcceptAClientSuppliedURL(t *testing.T) {
	// The base URL is a constant of the adapter: the only way to change it
	// is to change the adapter itself.
	if NewOpenAI().BaseURL() != "https://api.openai.com/v1" {
		t.Errorf("OpenAI base URL = %q, want the official endpoint", NewOpenAI().BaseURL())
	}
	if NewGemini().BaseURL() != "https://generativelanguage.googleapis.com" {
		t.Errorf("Gemini base URL = %q, want the official endpoint", NewGemini().BaseURL())
	}
}
