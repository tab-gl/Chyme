package chat

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/tab-gl/chyme/apps/api/internal/pricing"
	"github.com/tab-gl/chyme/apps/api/internal/providers"
	"github.com/tab-gl/chyme/apps/api/internal/vault"
)

// fakeProvider is a provider adapter that answers with what the test tells
// it to answer.
//
// It runs a local server, so the whole path of a provider call is
// exercised: the request is built, sent, read and parsed. It records what
// it received, so a test can check what Chyme sent — the model, the system
// instruction, the tools and the messages.
type fakeProvider struct {
	id       string
	failures map[string]int
	status   int
	answer   string
	toolName string
	toolArgs string
	usage    providers.Usage
	server   *httptest.Server

	requests     []providers.Request
	lastSystem   string
	lastTools    []providers.Tool
	lastMessages []providers.Message
}

// newFakeProvider builds a provider over a local server.
func newFakeProvider(t *testing.T, id string) *fakeProvider {
	t.Helper()
	provider := &fakeProvider{id: id}
	provider.server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if remaining, ok := provider.failures[id]; ok && remaining > 0 {
			provider.failures[id] = remaining - 1
			w.WriteHeader(provider.failureStatus())
			_, _ = w.Write([]byte(provider.failureBody()))
			return
		}

		content := []any{}
		if provider.answer != "" {
			content = append(content, map[string]any{"type": "text", "text": provider.answer})
		}
		if provider.toolName != "" {
			content = append(content, map[string]any{
				"type":  "tool_use",
				"id":    "call-1",
				"name":  provider.toolName,
				"input": json.RawMessage(provider.toolArgs),
			})
		}

		payload := map[string]any{
			"id":      "msg_fake",
			"type":    "message",
			"role":    "assistant",
			"model":   provider.lastModel(),
			"content": content,
			"usage": map[string]any{
				"input_tokens":  provider.usage.PromptTokens,
				"output_tokens": provider.usage.CompletionTokens,
			},
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(payload)
	}))
	t.Cleanup(provider.server.Close)
	return provider
}

// failureStatus is the status the provider fails with.
func (f *fakeProvider) failureStatus() int {
	if f.status != 0 {
		return f.status
	}
	return http.StatusTooManyRequests
}

// failureBody is the body the provider fails with.
//
// The body carries the token counts, the way a provider reports what a
// failed request cost.
func (f *fakeProvider) failureBody() string {
	code := "rate_limit_exceeded"
	if f.status == http.StatusUnauthorized {
		code = "invalid_api_key"
	}
	return fmt.Sprintf(
		`{"error":{"message":"the request failed","type":%q},"usage":{"prompt_tokens":%d,"completion_tokens":%d,"total_tokens":%d}}`,
		code, f.usage.PromptTokens, f.usage.CompletionTokens, f.usage.TotalTokens)
}

// lastModel reads the model out of the recorded requests.
func (f *fakeProvider) lastModel() string {
	if len(f.requests) == 0 {
		return ""
	}
	return f.requests[len(f.requests)-1].Model
}

func (f *fakeProvider) ID() string                       { return f.id }
func (f *fakeProvider) DisplayName() string              { return f.id }
func (f *fakeProvider) AuthScheme() providers.AuthScheme { return providers.AuthBearer }
func (f *fakeProvider) BaseURL() string                  { return f.server.URL }

func (f *fakeProvider) ListModels(context.Context, *http.Client, *providers.Credential) ([]providers.Model, error) {
	return []providers.Model{{ID: f.id + "-model", Provider: f.id}}, nil
}

func (f *fakeProvider) NewRequest(_ context.Context, cred *providers.Credential, request providers.Request) (*http.Request, error) {
	f.requests = append(f.requests, request)
	f.lastSystem = request.System
	f.lastTools = request.Tools
	f.lastMessages = request.Messages

	httpRequest, err := http.NewRequest(http.MethodPost, f.server.URL+"/v1/messages", strings.NewReader("{}"))
	if err != nil {
		return nil, err
	}
	httpRequest.Header.Set("Content-Type", "application/json")
	return httpRequest, nil
}

func (f *fakeProvider) ParseResponse(_ *http.Response, body []byte) (*providers.Response, error) {
	var payload struct {
		Model   string `json:"model"`
		Content []struct {
			Type  string          `json:"type"`
			Text  string          `json:"text"`
			ID    string          `json:"id"`
			Name  string          `json:"name"`
			Input json.RawMessage `json:"input"`
		} `json:"content"`
		Usage struct {
			InputTokens  int `json:"input_tokens"`
			OutputTokens int `json:"output_tokens"`
		} `json:"usage"`
	}
	if err := json.Unmarshal(body, &payload); err != nil {
		return nil, providers.NewError(providers.ErrorProviderError, http.StatusBadGateway, false,
			f.id, "The provider returned an unreadable response.")
	}

	content := make([]providers.Part, 0, len(payload.Content))
	for _, block := range payload.Content {
		switch block.Type {
		case "text":
			content = append(content, providers.Part{Kind: providers.PartText, Text: block.Text})
		case "tool_use":
			content = append(content, providers.Part{
				Kind:          providers.PartToolCall,
				Text:          block.Name,
				ToolCallID:    block.ID,
				ToolArguments: block.Input,
			})
		}
	}

	return &providers.Response{
		Model:        payload.Model,
		Content:      content,
		FinishReason: providers.FinishStop,
		Usage: providers.Usage{
			PromptTokens:     payload.Usage.InputTokens,
			CompletionTokens: payload.Usage.OutputTokens,
			TotalTokens:      payload.Usage.InputTokens + payload.Usage.OutputTokens,
		},
	}, nil
}

func (f *fakeProvider) NormalizeError(response *http.Response, _ []byte) *providers.Error {
	if response != nil && response.StatusCode == http.StatusTooManyRequests {
		return providers.NewError(providers.ErrorRateLimited, http.StatusTooManyRequests, true,
			f.id, "The provider is rate limiting this account.")
	}
	if response != nil && response.StatusCode == http.StatusUnauthorized {
		return providers.NewError(providers.ErrorAuthenticationFailed, http.StatusUnauthorized, false,
			f.id, "The provider refused the credential.")
	}
	return providers.NewError(providers.ErrorProviderError, http.StatusBadGateway, false, f.id,
		"The provider returned an error.")
}

// ErrorUsage reads the token counts out of a failed response.
func (f *fakeProvider) ErrorUsage(body []byte) providers.Usage {
	var payload struct {
		Usage struct {
			PromptTokens     int `json:"prompt_tokens"`
			CompletionTokens int `json:"completion_tokens"`
			TotalTokens      int `json:"total_tokens"`
		} `json:"usage"`
	}
	if err := json.Unmarshal(body, &payload); err != nil {
		return providers.Usage{}
	}
	return providers.Usage{
		PromptTokens:     payload.Usage.PromptTokens,
		CompletionTokens: payload.Usage.CompletionTokens,
		TotalTokens:      payload.Usage.TotalTokens,
	}
}

func (f *fakeProvider) NewStream(*http.Response) (providers.Stream, error) {
	return nil, providers.NewError(providers.ErrorProviderError, http.StatusBadGateway, false, f.id,
		"The provider does not stream.")
}

// fakeCredentials is a credential store that keeps its secrets in memory.
type fakeCredentials struct {
	secrets map[string]string
}

func (f *fakeCredentials) List(_ context.Context, userID string) ([]vault.Credential, error) {
	credentials := make([]vault.Credential, 0, len(f.secrets))
	for key, value := range f.secrets {
		provider, _, _ := strings.Cut(key, "/")
		credentials = append(credentials, vault.Credential{
			ID:       key,
			Provider: provider,
			Label:    "",
			Status:   "verified",
		})
		_ = value
	}
	return credentials, nil
}

func (f *fakeCredentials) SecretFor(_ context.Context, userID, provider, label string) (string, error) {
	if secret, ok := f.secrets[provider+"/"+userID]; ok {
		return secret, nil
	}
	return "", vault.ErrNotFound
}

// fakeSkills holds the skills of a developer.
type fakeSkills struct {
	instructions map[string]string
}

func (f *fakeSkills) Skills(_ context.Context, userID string, names []string) ([]string, error) {
	out := make([]string, 0, len(names))
	for _, name := range names {
		if instruction, ok := f.instructions[name]; ok {
			out = append(out, instruction)
		}
	}
	return out, nil
}

// fakeTools holds the tools of a developer.
type fakeTools struct {
	tools map[string]Tool
}

func (f *fakeTools) Tools(_ context.Context, userID string, names []string) ([]Tool, error) {
	out := make([]Tool, 0, len(names))
	for _, name := range names {
		if tool, ok := f.tools[name]; ok {
			out = append(out, tool)
		}
	}
	return out, nil
}

// fakeUsage records what was spent.
type fakeUsage struct {
	entries []UsageEntry
}

func (f *fakeUsage) Record(_ context.Context, entry UsageEntry) error {
	f.entries = append(f.entries, entry)
	return nil
}

// testService builds a chat service over the fakes.
func testService(t *testing.T, registry *providers.Registry, credentials *fakeCredentials,
	skills *fakeSkills, tools *fakeTools) (*Service, *fakeUsage) {
	t.Helper()
	usage := &fakeUsage{}
	service := NewService(registry, credentials, skills, tools, pricing.DefaultCatalog(), usage)
	service.Clock = func() time.Time { return time.Date(2026, time.November, 30, 12, 0, 0, 0, time.UTC) }
	return service, usage
}

func TestTheChatServiceAnswersThroughTheNamedModel(t *testing.T) {
	provider := newFakeProvider(t, "openai")
	provider.answer = "Hello there"
	registry := providers.NewRegistry()
	registry.Register(provider)

	credentials := &fakeCredentials{secrets: map[string]string{"openai/user-1": "sk-secret"}}
	service, _ := testService(t, registry, credentials, &fakeSkills{}, &fakeTools{})

	response, err := service.Complete(context.Background(), "user-1", Request{
		Model: "openai/gpt-6.2-astra",
		Messages: []providers.Message{{
			Role:    providers.RoleUser,
			Content: []providers.Part{{Kind: providers.PartText, Text: "Hello"}},
		}},
	})
	if err != nil {
		t.Fatalf("the request failed: %v", err)
	}
	if response.Text() != "Hello there" {
		t.Errorf("text = %q, want the answer", response.Text())
	}
	if response.Provider != "openai" {
		t.Errorf("provider = %q, want openai", response.Provider)
	}
}

func TestAFailedModelMovesTheRequestToTheNextOne(t *testing.T) {
	first := newFakeProvider(t, "openai")
	first.failures = map[string]int{"openai": 1}
	first.answer = "from openai"
	second := newFakeProvider(t, "gemini")
	second.answer = "from gemini"
	registry := providers.NewRegistry()
	registry.Register(first)
	registry.Register(second)

	credentials := &fakeCredentials{secrets: map[string]string{
		"openai/user-1": "sk-one",
		"gemini/user-1": "sk-two",
	}}
	service, _ := testService(t, registry, credentials, &fakeSkills{}, &fakeTools{})

	response, err := service.Complete(context.Background(), "user-1", Request{
		Model: "openai/gpt-6.2-astra",
		Messages: []providers.Message{{
			Role:    providers.RoleUser,
			Content: []providers.Part{{Kind: providers.PartText, Text: "Hello"}},
		}},
	})
	if err != nil {
		t.Fatalf("the request failed: %v", err)
	}
	if response.Provider != "gemini" {
		t.Errorf("provider = %q, want the model that answered", response.Provider)
	}
	if len(response.Attempts) < 2 {
		t.Fatalf("attempts = %d, want the failed attempt to be recorded", len(response.Attempts))
	}
	if response.Attempts[0].Status != "failed" {
		t.Errorf("the first attempt = %q, want failed", response.Attempts[0].Status)
	}
	if response.Attempts[0].Code != string(providers.ErrorRateLimited) {
		t.Errorf("the first attempt code = %q, want the rate limit code", response.Attempts[0].Code)
	}
}

func TestTheTokensOfEveryAttemptAreCombined(t *testing.T) {
	first := newFakeProvider(t, "openai")
	first.failures = map[string]int{"openai": 1}
	first.usage = providers.Usage{PromptTokens: 100, CompletionTokens: 10, TotalTokens: 110}
	second := newFakeProvider(t, "gemini")
	second.answer = "from gemini"
	second.usage = providers.Usage{PromptTokens: 200, CompletionTokens: 20, TotalTokens: 220}
	registry := providers.NewRegistry()
	registry.Register(first)
	registry.Register(second)

	credentials := &fakeCredentials{secrets: map[string]string{
		"openai/user-1": "sk-one",
		"gemini/user-1": "sk-two",
	}}
	service, _ := testService(t, registry, credentials, &fakeSkills{}, &fakeTools{})

	response, err := service.Complete(context.Background(), "user-1", Request{
		Model: "openai/gpt-6.2-astra",
		Messages: []providers.Message{{
			Role:    providers.RoleUser,
			Content: []providers.Part{{Kind: providers.PartText, Text: "Hello"}},
		}},
	})
	if err != nil {
		t.Fatalf("the request failed: %v", err)
	}
	if response.Usage.PromptTokens != 300 {
		t.Errorf("prompt tokens = %d, want the tokens of both attempts", response.Usage.PromptTokens)
	}
	if response.Usage.CompletionTokens != 30 {
		t.Errorf("completion tokens = %d, want the tokens of both attempts", response.Usage.CompletionTokens)
	}
}

func TestTheEstimateFollowsTheModelThatAnswered(t *testing.T) {
	provider := newFakeProvider(t, "openai")
	provider.answer = "Hello"
	provider.usage = providers.Usage{PromptTokens: 1_000_000, CompletionTokens: 1_000_000, TotalTokens: 2_000_000}
	registry := providers.NewRegistry()
	registry.Register(provider)

	credentials := &fakeCredentials{secrets: map[string]string{"openai/user-1": "sk-secret"}}
	service, _ := testService(t, registry, credentials, &fakeSkills{}, &fakeTools{})

	response, err := service.Complete(context.Background(), "user-1", Request{
		Model: "openai/gpt-6.2-astra",
		Messages: []providers.Message{{
			Role:    providers.RoleUser,
			Content: []providers.Part{{Kind: providers.PartText, Text: "Hello"}},
		}},
	})
	if err != nil {
		t.Fatalf("the request failed: %v", err)
	}
	if len(response.Estimates) != 1 {
		t.Fatalf("estimates = %d, want 1", len(response.Estimates))
	}
	estimate := response.Estimates[0]
	if estimate.TotalCost != 48.00 {
		t.Errorf("the estimate = %v, want the published prices applied", estimate.TotalCost)
	}
	if !estimate.IsEstimate {
		t.Error("the estimate is not labelled as an estimate")
	}
}

func TestAFailureAnotherModelCannotSurviveEndsTheRequest(t *testing.T) {
	provider := newFakeProvider(t, "openai")
	provider.answer = "Hello"
	provider.failures = map[string]int{"openai": 1}
	// A refused credential is a failure no other model can survive.
	provider.status = http.StatusUnauthorized
	registry := providers.NewRegistry()
	registry.Register(provider)

	credentials := &fakeCredentials{secrets: map[string]string{"openai/user-1": "sk-secret"}}
	service, _ := testService(t, registry, credentials, &fakeSkills{}, &fakeTools{})

	_, err := service.Complete(context.Background(), "user-1", Request{
		Model: "openai/gpt-6.2-astra",
		Messages: []providers.Message{{
			Role:    providers.RoleUser,
			Content: []providers.Part{{Kind: providers.PartText, Text: "Hello"}},
		}},
	})
	if err == nil {
		t.Fatal("the request did not fail")
	}
	var providerError *providers.Error
	if !errors.As(err, &providerError) {
		t.Fatalf("error = %v, want a normalized provider failure", err)
	}
	if providerError.Code != providers.ErrorAuthenticationFailed {
		t.Errorf("the failure = %q, want the refused credential", providerError.Code)
	}
}

func TestAMissingCredentialIsSkipped(t *testing.T) {
	provider := newFakeProvider(t, "gemini")
	provider.answer = "from gemini"
	registry := providers.NewRegistry()
	registry.Register(provider)
	openai := newFakeProvider(t, "openai")
	openai.answer = "from openai"
	registry.Register(openai)

	credentials := &fakeCredentials{secrets: map[string]string{"gemini/user-1": "sk-secret"}}
	service, _ := testService(t, registry, credentials, &fakeSkills{}, &fakeTools{})

	response, err := service.Complete(context.Background(), "user-1", Request{
		Model: "openai/gpt-6.2-astra",
		Messages: []providers.Message{{
			Role:    providers.RoleUser,
			Content: []providers.Part{{Kind: providers.PartText, Text: "Hello"}},
		}},
	})
	if err != nil {
		t.Fatalf("the request failed: %v", err)
	}
	if response.Provider != "gemini" {
		t.Errorf("provider = %q, want the provider that answered", response.Provider)
	}
	if response.Attempts[0].Code != "credential_missing" {
		t.Errorf("the first attempt code = %q, want credential_missing", response.Attempts[0].Code)
	}
}

func TestOneDeveloperCannotSpendAnotherDevelopersKey(t *testing.T) {
	provider := newFakeProvider(t, "openai")
	provider.answer = "Hello"
	registry := providers.NewRegistry()
	registry.Register(provider)

	credentials := &fakeCredentials{secrets: map[string]string{"openai/user-1": "sk-secret"}}
	service, _ := testService(t, registry, credentials, &fakeSkills{}, &fakeTools{})

	_, err := service.Complete(context.Background(), "user-2", Request{
		Model: "openai/gpt-6.2-astra",
		Messages: []providers.Message{{
			Role:    providers.RoleUser,
			Content: []providers.Part{{Kind: providers.PartText, Text: "Hello"}},
		}},
	})
	if err == nil {
		t.Fatal("another developer reached a credential they do not own")
	}
}

func TestTheSkillsFrameTheConversation(t *testing.T) {
	provider := newFakeProvider(t, "openai")
	provider.answer = "Hello"
	registry := providers.NewRegistry()
	registry.Register(provider)

	credentials := &fakeCredentials{secrets: map[string]string{"openai/user-1": "sk-secret"}}
	skills := &fakeSkills{instructions: map[string]string{
		"review": "Answer as a reviewer would.",
	}}
	service, _ := testService(t, registry, credentials, skills, &fakeTools{})

	if _, err := service.Complete(context.Background(), "user-1", Request{
		Model:  "openai/gpt-6.2-astra",
		System: "Be brief.",
		Skills: []string{"review"},
		Messages: []providers.Message{{
			Role:    providers.RoleUser,
			Content: []providers.Part{{Kind: providers.PartText, Text: "Hello"}},
		}},
	}); err != nil {
		t.Fatalf("the request failed: %v", err)
	}

	if !strings.Contains(provider.lastSystem, "Be brief.") {
		t.Errorf("the system instruction = %q, want the request's own instruction", provider.lastSystem)
	}
	if !strings.Contains(provider.lastSystem, "Answer as a reviewer would.") {
		t.Errorf("the system instruction = %q, want the skill's instructions", provider.lastSystem)
	}
}

func TestAToolCallIsHandedBackToTheClient(t *testing.T) {
	provider := newFakeProvider(t, "openai")
	provider.toolName = "lookup"
	provider.toolArgs = `{"query":"chyme"}`
	registry := providers.NewRegistry()
	registry.Register(provider)

	credentials := &fakeCredentials{secrets: map[string]string{"openai/user-1": "sk-secret"}}
	service, _ := testService(t, registry, credentials, &fakeSkills{}, &fakeTools{})

	response, err := service.Complete(context.Background(), "user-1", Request{
		Model: "openai/gpt-6.2-astra",
		Messages: []providers.Message{{
			Role:    providers.RoleUser,
			Content: []providers.Part{{Kind: providers.PartText, Text: "Hello"}},
		}},
	})
	if err != nil {
		t.Fatalf("the request failed: %v", err)
	}
	if len(response.ToolCalls) != 1 {
		t.Fatalf("tool calls = %d, want 1", len(response.ToolCalls))
	}
	if response.ToolCalls[0].Name != "lookup" {
		t.Errorf("tool name = %q, want lookup", response.ToolCalls[0].Name)
	}
	if response.FinishReason != providers.FinishToolCall {
		t.Errorf("finish reason = %q, want tool_call", response.FinishReason)
	}
}

func TestTheOpenAIRequestIsRead(t *testing.T) {
	body := []byte(`{
		"model": "openai/gpt-6.2-astra",
		"messages": [
			{"role": "system", "content": "Be brief."},
			{"role": "user", "content": "Hello"},
			{"role": "user", "content": [{"type": "text", "text": "And again"}]}
		],
		"temperature": 0.5,
		"max_tokens": 256,
		"stop": ["END"],
		"tools": [{"type": "function", "function": {"name": "lookup", "description": "Looks up"}}],
		"skills": ["review"]
	}`)

	request, err := ParseOpenAI(body)
	if err != nil {
		t.Fatalf("the request could not be read: %v", err)
	}
	if request.Model != "openai/gpt-6.2-astra" {
		t.Errorf("model = %q, want the named model", request.Model)
	}
	if request.System != "Be brief." {
		t.Errorf("system = %q, want the system instruction", request.System)
	}
	if len(request.Messages) != 2 {
		t.Fatalf("messages = %d, want 2", len(request.Messages))
	}
	if request.Messages[1].Content[0].Text != "And again" {
		t.Errorf("the second message = %q, want its text", request.Messages[1].Content[0].Text)
	}
	if request.MaxTokens == nil || *request.MaxTokens != 256 {
		t.Errorf("max tokens = %v, want 256", request.MaxTokens)
	}
	if len(request.Stop) != 1 || request.Stop[0] != "END" {
		t.Errorf("stop = %v, want the stop sequence", request.Stop)
	}
	if len(request.Tools) != 1 || request.Tools[0].Name != "lookup" {
		t.Errorf("tools = %+v, want the tool", request.Tools)
	}
	if len(request.Skills) != 1 || request.Skills[0] != "review" {
		t.Errorf("skills = %v, want the skill", request.Skills)
	}
}

func TestTheAnthropicRequestIsRead(t *testing.T) {
	body := []byte(`{
		"model": "anthropic/claude-4.5-sonnet",
		"max_tokens": 512,
		"system": "Be brief.",
		"messages": [
			{"role": "user", "content": [{"type": "text", "text": "Hello"}]}
		],
		"tools": [{"name": "lookup", "input_schema": {"type": "object"}}]
	}`)

	request, err := ParseAnthropic(body)
	if err != nil {
		t.Fatalf("the request could not be read: %v", err)
	}
	if request.Model != "anthropic/claude-4.5-sonnet" {
		t.Errorf("model = %q, want the named model", request.Model)
	}
	if request.System != "Be brief." {
		t.Errorf("system = %q, want the system instruction", request.System)
	}
	if request.MaxTokens == nil || *request.MaxTokens != 512 {
		t.Errorf("max tokens = %v, want 512", request.MaxTokens)
	}
	if len(request.Messages) != 1 {
		t.Fatalf("messages = %d, want 1", len(request.Messages))
	}
	if request.Messages[0].Content[0].Text != "Hello" {
		t.Errorf("the message = %q, want its text", request.Messages[0].Content[0].Text)
	}
	if len(request.Tools) != 1 || request.Tools[0].Name != "lookup" {
		t.Errorf("tools = %+v, want the tool", request.Tools)
	}
}

func TestTheOpenAIAnswerHoldsTheChymeFields(t *testing.T) {
	response := &Response{
		Provider: "openai",
		Model:    "openai/gpt-6.2-astra",
		Content:  []providers.Part{{Kind: providers.PartText, Text: "Hello"}},
		Usage:    providers.Usage{PromptTokens: 10, CompletionTokens: 5, TotalTokens: 15},
		Attempts: []Attempt{{Provider: "openai", Model: "openai/gpt-6.2-astra", Status: "answered"}},
	}

	answer := OpenAIAnswer(response, "chatcmpl-1", time.Now())
	if answer["object"] != "chat.completion" {
		t.Errorf("object = %v, want chat.completion", answer["object"])
	}
	if answer["model"] != "openai/gpt-6.2-astra" {
		t.Errorf("model = %v, want the model that answered", answer["model"])
	}

	choices, ok := answer["choices"].([]any)
	if !ok || len(choices) != 1 {
		t.Fatalf("choices = %v, want one", answer["choices"])
	}
	choice := choices[0].(map[string]any)
	message := choice["message"].(map[string]any)
	if message["content"] != "Hello" {
		t.Errorf("content = %v, want the answer", message["content"])
	}

	usage := answer["usage"].(map[string]any)
	if usage["total_tokens"] != 15 {
		t.Errorf("total tokens = %v, want 15", usage["total_tokens"])
	}

	details, ok := answer["chyme"].(map[string]any)
	if !ok {
		t.Fatal("the answer carries no Chyme fields")
	}
	if details["provider"] != "openai" {
		t.Errorf("the provider = %v, want openai", details["provider"])
	}
}

func TestTheAnthropicAnswerHoldsTheChymeFields(t *testing.T) {
	response := &Response{
		Provider: "anthropic",
		Model:    "anthropic/claude-4.5-sonnet",
		Content:  []providers.Part{{Kind: providers.PartText, Text: "Hello"}},
		Usage:    providers.Usage{PromptTokens: 10, CompletionTokens: 5, TotalTokens: 15},
	}

	answer := AnthropicAnswer(response, "msg_1", response.Model)
	if answer["type"] != "message" {
		t.Errorf("type = %v, want message", answer["type"])
	}
	if answer["stop_reason"] != "end_turn" {
		t.Errorf("stop reason = %v, want end_turn", answer["stop_reason"])
	}

	content, ok := answer["content"].([]any)
	if !ok || len(content) != 1 {
		t.Fatalf("content = %v, want one block", answer["content"])
	}
	block := content[0].(map[string]any)
	if block["text"] != "Hello" {
		t.Errorf("the block = %v, want the answer", block)
	}

	usage := answer["usage"].(map[string]any)
	if usage["input_tokens"] != 10 {
		t.Errorf("input tokens = %v, want 10", usage["input_tokens"])
	}
}

func TestTheAutoModelPicksFromTheCatalogue(t *testing.T) {
	provider := newFakeProvider(t, "openai")
	provider.answer = "Hello"
	registry := providers.NewRegistry()
	registry.Register(provider)

	credentials := &fakeCredentials{secrets: map[string]string{"openai/user-1": "sk-secret"}}
	service, _ := testService(t, registry, credentials, &fakeSkills{}, &fakeTools{})

	response, err := service.Complete(context.Background(), "user-1", Request{
		Model: AutoModel,
		Messages: []providers.Message{{
			Role:    providers.RoleUser,
			Content: []providers.Part{{Kind: providers.PartText, Text: "Hello"}},
		}},
	})
	if err != nil {
		t.Fatalf("the request failed: %v", err)
	}
	if response.Provider != "openai" {
		t.Errorf("provider = %q, want openai", response.Provider)
	}
	if !strings.HasPrefix(response.Model, "openai/") {
		t.Errorf("model = %q, want an OpenAI model", response.Model)
	}
}

func TestTheChainIsOrderedBestFirst(t *testing.T) {
	provider := newFakeProvider(t, "openai")
	provider.answer = "Hello"
	registry := providers.NewRegistry()
	registry.Register(provider)

	credentials := &fakeCredentials{secrets: map[string]string{"openai/user-1": "sk-secret"}}
	service, _ := testService(t, registry, credentials, &fakeSkills{}, &fakeTools{})

	chain, err := service.Chain(context.Background(), "user-1", Request{Model: "openai/gpt-6.2-astra"})
	if err != nil {
		t.Fatalf("the chain could not be built: %v", err)
	}
	if len(chain) < 2 {
		t.Fatalf("the chain holds %d models, want the named one and the rest", len(chain))
	}
	if chain[0].Model != "gpt-6.2-astra" {
		t.Errorf("the first model = %q, want the named one", chain[0].Model)
	}
	if chain[0].Provider != "openai" {
		t.Errorf("the first provider = %q, want openai", chain[0].Provider)
	}
}

func TestAnUnknownModelIsRefused(t *testing.T) {
	registry := providers.NewRegistry()
	provider := newFakeProvider(t, "openai")
	provider.answer = "Hello"
	registry.Register(provider)

	credentials := &fakeCredentials{secrets: map[string]string{"openai/user-1": "sk-secret"}}
	service, _ := testService(t, registry, credentials, &fakeSkills{}, &fakeTools{})

	_, err := service.Complete(context.Background(), "user-1", Request{
		Model: "not-a-model-at-all",
		Messages: []providers.Message{{
			Role:    providers.RoleUser,
			Content: []providers.Part{{Kind: providers.PartText, Text: "Hello"}},
		}},
	})
	if err == nil {
		t.Fatal("an unknown model was accepted")
	}
	if !errors.Is(err, ErrUnknownModel) {
		t.Errorf("error = %v, want %v", err, ErrUnknownModel)
	}
}

func TestTheUsageIsRecorded(t *testing.T) {
	provider := newFakeProvider(t, "openai")
	provider.answer = "Hello"
	provider.usage = providers.Usage{PromptTokens: 10, CompletionTokens: 5, TotalTokens: 15}
	registry := providers.NewRegistry()
	registry.Register(provider)

	credentials := &fakeCredentials{secrets: map[string]string{"openai/user-1": "sk-secret"}}
	service, usage := testService(t, registry, credentials, &fakeSkills{}, &fakeTools{})

	if _, err := service.Complete(context.Background(), "user-1", Request{
		Model: "openai/gpt-6.2-astra",
		Messages: []providers.Message{{
			Role:    providers.RoleUser,
			Content: []providers.Part{{Kind: providers.PartText, Text: "Hello"}},
		}},
	}); err != nil {
		t.Fatalf("the request failed: %v", err)
	}

	if len(usage.entries) != 1 {
		t.Fatalf("records = %d, want 1", len(usage.entries))
	}
	if usage.entries[0].UserID != "user-1" {
		t.Errorf("the owner = %q, want user-1", usage.entries[0].UserID)
	}
	if usage.entries[0].PromptTokens != 10 {
		t.Errorf("the prompt tokens = %d, want 10", usage.entries[0].PromptTokens)
	}
}

func TestTheToolEndpointRefusesAnUnsafeAddress(t *testing.T) {
	cases := []string{
		"",
		"http://example.com/tool",
		"https://localhost/tool",
		"https://127.0.0.1/tool",
		"https://169.254.169.254/latest/meta-data",
		"https://user:pass@example.com/tool",
	}

	for _, endpoint := range cases {
		if _, err := SafeEndpoint(endpoint); err == nil {
			t.Errorf("the endpoint %q was accepted", endpoint)
		}
	}
}

func TestTheToolEndpointAcceptsAPublicAddress(t *testing.T) {
	endpoint, err := SafeEndpoint("https://example.com/tools/lookup")
	if err != nil {
		t.Fatalf("the endpoint was refused: %v", err)
	}
	if endpoint != "https://example.com/tools/lookup" {
		t.Errorf("endpoint = %q, want the address as it was given", endpoint)
	}
}

func TestTheBlockedAddressesAreThePrivateOnes(t *testing.T) {
	if !blockedAddress(parseIP("10.0.0.1")) {
		t.Error("a private address was allowed")
	}
	if !blockedAddress(parseIP("192.168.1.1")) {
		t.Error("a private address was allowed")
	}
	if !blockedAddress(parseIP("172.16.0.1")) {
		t.Error("a private address was allowed")
	}
	if !blockedAddress(parseIP("127.0.0.1")) {
		t.Error("a loopback address was allowed")
	}
	if !blockedAddress(parseIP("169.254.169.254")) {
		t.Error("the metadata address was allowed")
	}
	if blockedAddress(parseIP("8.8.8.8")) {
		t.Error("a public address was refused")
	}
}

// parseIP reads an address for the tests.
func parseIP(value string) net.IP {
	return net.ParseIP(value)
}

func TestAToolChymeRunsIsRunAndTheAnswerCarriesTheResult(t *testing.T) {
	tool := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		var payload map[string]any
		_ = json.Unmarshal(body, &payload)
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{"echo": payload["arguments"]})
	}))
	defer tool.Close()

	provider := newFakeProvider(t, "openai")
	provider.toolName = "lookup"
	provider.toolArgs = `{"query":"chyme"}`
	registry := providers.NewRegistry()
	registry.Register(provider)

	credentials := &fakeCredentials{secrets: map[string]string{"openai/user-1": "sk-secret"}}
	tools := &fakeTools{tools: map[string]Tool{
		"lookup": {
			Name:      "lookup",
			Execution: ExecutionHTTP,
			Endpoint:  tool.URL,
			Method:    http.MethodPost,
		},
	}}
	service, _ := testService(t, registry, credentials, &fakeSkills{}, tools)
	// The developer's own tool runs on their own machine, which is what
	// the relaxed policy is for.
	service.ToolPolicy = ToolPolicy{AllowPrivate: true}

	response, err := service.Complete(context.Background(), "user-1", Request{
		Model: "openai/gpt-6.2-astra",
		Messages: []providers.Message{{
			Role:    providers.RoleUser,
			Content: []providers.Part{{Kind: providers.PartText, Text: "Hello"}},
		}},
	})
	if err != nil {
		t.Fatalf("the request failed: %v", err)
	}
	if len(response.ToolCalls) != 1 {
		t.Fatalf("tool calls = %d, want 1", len(response.ToolCalls))
	}
	if response.ToolCalls[0].Failed {
		t.Errorf("the tool failed: %s", response.ToolCalls[0].Result)
	}
	if !strings.Contains(response.ToolCalls[0].Result, "chyme") {
		t.Errorf("the tool result = %q, want what the tool answered", response.ToolCalls[0].Result)
	}
}

func TestAToolThatFailsIsReportedAndTheRequestGoesOn(t *testing.T) {
	tool := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusInternalServerError)
	}))
	defer tool.Close()

	provider := newFakeProvider(t, "openai")
	provider.toolName = "lookup"
	provider.toolArgs = `{"query":"chyme"}`
	registry := providers.NewRegistry()
	registry.Register(provider)

	credentials := &fakeCredentials{secrets: map[string]string{"openai/user-1": "sk-secret"}}
	tools := &fakeTools{tools: map[string]Tool{
		"lookup": {Name: "lookup", Execution: ExecutionHTTP, Endpoint: tool.URL},
	}}
	service, _ := testService(t, registry, credentials, &fakeSkills{}, tools)
	service.ToolPolicy = ToolPolicy{AllowPrivate: true}

	response, err := service.Complete(context.Background(), "user-1", Request{
		Model: "openai/gpt-6.2-astra",
		Messages: []providers.Message{{
			Role:    providers.RoleUser,
			Content: []providers.Part{{Kind: providers.PartText, Text: "Hello"}},
		}},
	})
	if err != nil {
		t.Fatalf("the request failed: %v", err)
	}
	if len(response.ToolCalls) != 1 {
		t.Fatalf("tool calls = %d, want 1", len(response.ToolCalls))
	}
	if !response.ToolCalls[0].Failed {
		t.Error("the failing tool was not reported as failed")
	}
}

func TestTheStrictPolicyRefusesAPrivateToolEndpoint(t *testing.T) {
	if _, err := PolicyEndpoint("http://127.0.0.1:9000/tool", ToolPolicy{AllowPrivate: true}); err != nil {
		t.Errorf("the relaxed policy refused the endpoint: %v", err)
	}
	if _, err := PolicyEndpoint("https://127.0.0.1:9000/tool", StrictToolPolicy); err == nil {
		t.Error("the strict policy accepted a loopback endpoint")
	}
}

func TestTheDialerRefusesANameThatResolvesInside(t *testing.T) {
	// "localhost" resolves to a loopback address, which is inside the
	// network Chyme runs in. The connection is refused at the moment it
	// is made, not only when the endpoint was checked.
	if _, err := dialGuarded(context.Background(), "tcp", "localhost:9000", StrictToolPolicy); err == nil {
		t.Fatal("a name that resolves inside the network was dialled")
	}
}

func TestTheDialerRefusesAPrivateAddress(t *testing.T) {
	for _, address := range []string{"127.0.0.1:9000", "10.0.0.5:9000", "169.254.169.254:9000"} {
		if _, err := dialGuarded(context.Background(), "tcp", address, StrictToolPolicy); err == nil {
			t.Errorf("%s was dialled", address)
		}
	}
}

func TestTheDialerAllowsAPrivateAddressWhenThePolicySaysSo(t *testing.T) {
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen: %v", err)
	}
	defer func() {
		_ = listener.Close()
	}()

	go func() {
		conn, acceptErr := listener.Accept()
		if acceptErr == nil {
			_ = conn.Close()
		}
	}()

	conn, err := dialGuarded(context.Background(), "tcp", listener.Addr().String(), ToolPolicy{AllowPrivate: true})
	if err != nil {
		t.Fatalf("the private address was refused: %v", err)
	}
	_ = conn.Close()
}
