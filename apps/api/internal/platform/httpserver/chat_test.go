package httpserver

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/tab-gl/chyme/apps/api/internal/chat"
	"github.com/tab-gl/chyme/apps/api/internal/oidc"
	"github.com/tab-gl/chyme/apps/api/internal/pricing"
	"github.com/tab-gl/chyme/apps/api/internal/providers"
	"github.com/tab-gl/chyme/apps/api/internal/store"
	"github.com/tab-gl/chyme/apps/api/internal/vault"
)

// The chat endpoint is proved here, end to end: a signed Ace ID token goes
// in, a provider is called, and an answer in the OpenAI shape comes out.

// answeringProvider is a provider that answers over a local server.
type answeringProvider struct {
	id     string
	server *httptest.Server
}

func newAnsweringProvider(t *testing.T, id, answer string) *answeringProvider {
	t.Helper()
	provider := &answeringProvider{id: id}
	provider.server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"id":    "msg_1",
			"type":  "message",
			"role":  "assistant",
			"model": id + "-model",
			"content": []any{
				map[string]any{"type": "text", "text": answer},
			},
			"usage": map[string]any{"input_tokens": 12, "output_tokens": 7},
		})
	}))
	t.Cleanup(provider.server.Close)
	return provider
}

func (p *answeringProvider) ID() string                       { return p.id }
func (p *answeringProvider) DisplayName() string              { return p.id }
func (p *answeringProvider) AuthScheme() providers.AuthScheme { return providers.AuthBearer }
func (p *answeringProvider) BaseURL() string                  { return p.server.URL }

func (p *answeringProvider) ListModels(_ context.Context, _ *http.Client, _ *providers.Credential) ([]providers.Model, error) {
	return []providers.Model{{ID: p.id + "-model", Provider: p.id}}, nil
}

func (p *answeringProvider) NewRequest(_ context.Context, _ *providers.Credential, request providers.Request) (*http.Request, error) {
	httpRequest, err := http.NewRequest(http.MethodPost, p.server.URL+"/v1/messages", strings.NewReader("{}"))
	if err != nil {
		return nil, err
	}
	httpRequest.Header.Set("Content-Type", "application/json")
	return httpRequest, nil
}

func (p *answeringProvider) ParseResponse(_ *http.Response, body []byte) (*providers.Response, error) {
	var payload struct {
		Content []struct {
			Type string `json:"type"`
			Text string `json:"text"`
		} `json:"content"`
		Usage struct {
			InputTokens  int `json:"input_tokens"`
			OutputTokens int `json:"output_tokens"`
		} `json:"usage"`
	}
	if err := json.Unmarshal(body, &payload); err != nil {
		return nil, providers.NewError(providers.ErrorProviderError, http.StatusBadGateway, false,
			p.id, "The provider returned an unreadable response.")
	}

	content := make([]providers.Part, 0, len(payload.Content))
	for _, block := range payload.Content {
		if block.Type == "text" {
			content = append(content, providers.Part{Kind: providers.PartText, Text: block.Text})
		}
	}

	return &providers.Response{
		Model:        p.id + "-model",
		Content:      content,
		FinishReason: providers.FinishStop,
		Usage: providers.Usage{
			PromptTokens:     payload.Usage.InputTokens,
			CompletionTokens: payload.Usage.OutputTokens,
			TotalTokens:      payload.Usage.InputTokens + payload.Usage.OutputTokens,
		},
	}, nil
}

func (p *answeringProvider) NormalizeError(*http.Response, []byte) *providers.Error {
	return providers.NewError(providers.ErrorProviderError, http.StatusBadGateway, false, p.id,
		"The provider returned an error.")
}

func (p *answeringProvider) NewStream(*http.Response) (providers.Stream, error) {
	return nil, providers.NewError(providers.ErrorProviderError, http.StatusBadGateway, false, p.id,
		"The provider does not stream.")
}

// oneCredential is a credential store with a single key.
type oneCredential struct {
	provider string
	secret   string
}

func (c *oneCredential) List(_ context.Context, userID string) ([]vault.Credential, error) {
	return []vault.Credential{{
		ID:       "credential-1",
		Provider: c.provider,
		Label:    "",
		Status:   "verified",
	}}, nil
}

func (c *oneCredential) SecretFor(_ context.Context, userID, provider, label string) (string, error) {
	if provider != c.provider {
		return "", vault.ErrNotFound
	}
	return c.secret, nil
}

// chatServer builds a server with a working chat surface.
func chatServer(t *testing.T, provider *answeringProvider) (*Server, string) {
	t.Helper()

	identity := newIdentityProvider(t)
	users := newUserStore(t)

	verifier, err := oidc.NewVerifier(oidc.Config{
		Issuer:     identity.issuer,
		Audiences:  []string{"chyme-client"},
		HTTPClient: identity.server.Client(),
	})
	if err != nil {
		t.Fatalf("new verifier: %v", err)
	}
	directory, err := store.New(store.Options{
		URL:            users.server.URL,
		ServiceRoleKey: "service-key",
		HTTPClient:     users.server.Client(),
	})
	if err != nil {
		t.Fatalf("new store: %v", err)
	}

	registry := providers.NewRegistry()
	registry.Register(provider)

	service := chat.NewService(registry,
		&oneCredential{provider: provider.ID(), secret: "sk-secret"},
		nil, nil, pricing.DefaultCatalog(), nil)

	server := New(testConfig(), Dependencies{
		Verifier:  verifier,
		Directory: directory,
		Registry:  registry,
		Pricing:   pricing.DefaultCatalog(),
		Chat:      service,
	})

	token := identity.token(t, map[string]any{
		"iss":   identity.issuer,
		"aud":   "chyme-client",
		"sub":   "ace-subject-7",
		"exp":   float64(time.Now().Add(time.Hour).Unix()),
		"iat":   float64(time.Now().Unix()),
		"email": "person@example.com",
		"scope": "openid profile email",
	})

	return server, token
}

func TestTheChatEndpointAnswersInTheOpenAIShape(t *testing.T) {
	provider := newAnsweringProvider(t, "openai", "Hello from the provider")
	server, token := chatServer(t, provider)

	body := bytes.NewBufferString(`{
		"model": "openai/gpt-6.2-astra",
		"messages": [{"role": "user", "content": "Hello"}]
	}`)

	recorder := httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodPost, "/v1/chat/completions", body)
	request.Header.Set("Authorization", "Bearer "+token)
	request.Header.Set("Content-Type", "application/json")
	server.Handler().ServeHTTP(recorder, request)

	if recorder.Code != http.StatusOK {
		t.Fatalf("status = %d, want %d: %s", recorder.Code, http.StatusOK, recorder.Body.String())
	}

	var payload struct {
		ID      string `json:"id"`
		Object  string `json:"object"`
		Model   string `json:"model"`
		Choices []struct {
			Index   int `json:"index"`
			Message struct {
				Role    string `json:"role"`
				Content string `json:"content"`
			} `json:"message"`
			FinishReason string `json:"finish_reason"`
		} `json:"choices"`
		Usage struct {
			PromptTokens     int `json:"prompt_tokens"`
			CompletionTokens int `json:"completion_tokens"`
			TotalTokens      int `json:"total_tokens"`
		} `json:"usage"`
		Chyme struct {
			Provider string `json:"provider"`
		} `json:"chyme"`
	}
	if err := json.Unmarshal(recorder.Body.Bytes(), &payload); err != nil {
		t.Fatalf("decode body: %v", err)
	}

	if payload.Object != "chat.completion" {
		t.Errorf("object = %q, want chat.completion", payload.Object)
	}
	if payload.Model != "openai/gpt-6.2-astra" {
		t.Errorf("model = %q, want the model that answered", payload.Model)
	}
	if len(payload.Choices) != 1 {
		t.Fatalf("choices = %d, want 1", len(payload.Choices))
	}
	if payload.Choices[0].Message.Content != "Hello from the provider" {
		t.Errorf("content = %q, want the answer", payload.Choices[0].Message.Content)
	}
	if payload.Choices[0].FinishReason != "stop" {
		t.Errorf("finish reason = %q, want stop", payload.Choices[0].FinishReason)
	}
	if payload.Usage.TotalTokens != 19 {
		t.Errorf("total tokens = %d, want 19", payload.Usage.TotalTokens)
	}
	if payload.Chyme.Provider != "openai" {
		t.Errorf("the Chyme provider = %q, want openai", payload.Chyme.Provider)
	}
}

func TestTheMessagesEndpointAnswersInTheAnthropicShape(t *testing.T) {
	provider := newAnsweringProvider(t, "anthropic", "Hello from the provider")
	server, token := chatServer(t, provider)

	body := bytes.NewBufferString(`{
		"model": "anthropic/claude-4.5-sonnet",
		"max_tokens": 256,
		"messages": [{"role": "user", "content": [{"type": "text", "text": "Hello"}]}]
	}`)

	recorder := httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodPost, "/v1/messages", body)
	request.Header.Set("Authorization", "Bearer "+token)
	request.Header.Set("Content-Type", "application/json")
	server.Handler().ServeHTTP(recorder, request)

	if recorder.Code != http.StatusOK {
		t.Fatalf("status = %d, want %d: %s", recorder.Code, http.StatusOK, recorder.Body.String())
	}

	var payload struct {
		Type    string `json:"type"`
		Role    string `json:"role"`
		Model   string `json:"model"`
		Content []struct {
			Type string `json:"type"`
			Text string `json:"text"`
		} `json:"content"`
		StopReason string `json:"stop_reason"`
		Usage      struct {
			InputTokens  int `json:"input_tokens"`
			OutputTokens int `json:"output_tokens"`
		} `json:"usage"`
	}
	if err := json.Unmarshal(recorder.Body.Bytes(), &payload); err != nil {
		t.Fatalf("decode body: %v", err)
	}

	if payload.Type != "message" {
		t.Errorf("type = %q, want message", payload.Type)
	}
	if payload.Role != "assistant" {
		t.Errorf("role = %q, want assistant", payload.Role)
	}
	if len(payload.Content) != 1 || payload.Content[0].Text != "Hello from the provider" {
		t.Errorf("content = %+v, want the answer", payload.Content)
	}
	if payload.StopReason != "end_turn" {
		t.Errorf("stop reason = %q, want end_turn", payload.StopReason)
	}
	if payload.Usage.InputTokens != 12 {
		t.Errorf("input tokens = %d, want 12", payload.Usage.InputTokens)
	}
}

func TestTheChatEndpointNeedsAToken(t *testing.T) {
	provider := newAnsweringProvider(t, "openai", "Hello")
	server, _ := chatServer(t, provider)

	recorder := httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodPost, "/v1/chat/completions",
		bytes.NewBufferString(`{"model":"openai/gpt-6.2-astra","messages":[]}`))
	server.Handler().ServeHTTP(recorder, request)

	if recorder.Code != http.StatusUnauthorized {
		t.Fatalf("status = %d, want %d", recorder.Code, http.StatusUnauthorized)
	}
}

func TestTheChatEndpointRefusesAMalformedBody(t *testing.T) {
	provider := newAnsweringProvider(t, "openai", "Hello")
	server, token := chatServer(t, provider)

	recorder := httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodPost, "/v1/chat/completions",
		bytes.NewBufferString(`{"model":`))
	request.Header.Set("Authorization", "Bearer "+token)
	server.Handler().ServeHTTP(recorder, request)

	if recorder.Code != http.StatusBadRequest {
		t.Fatalf("status = %d, want %d", recorder.Code, http.StatusBadRequest)
	}
}
