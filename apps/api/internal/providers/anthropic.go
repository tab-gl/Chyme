package providers

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
)

// AnthropicVersion is the API version Chyme speaks.
//
// The Messages API requires the version in every request, and Anthropic
// changes its behaviour between versions.
const AnthropicVersion = "2026-10-21"

// AnthropicDefaultMaxTokens is the output budget Chyme asks for when the
// request does not set one.
//
// The Anthropic API requires `max_tokens`, so a request without a budget
// still needs one.
const AnthropicDefaultMaxTokens = 4096

// Anthropic is the adapter for the Anthropic Messages API.
//
// The wire format follows Anthropic's own documentation: the `/v1/messages`
// endpoint, the `Authorization` header, the `anthropic-version` header, the
// `content` block list of the answer and the `input_tokens`/`output_tokens`
// usage. The base URL is a constant of the adapter, so a caller can never
// point Chyme at another host.
type Anthropic struct {
	// endpoint is the Anthropic API root. It is set by the constructor and
	// only code inside this package may change it.
	endpoint string
	// Limits bound one provider call.
	Limits Limits
}

// NewAnthropic builds the Anthropic adapter.
func NewAnthropic() *Anthropic {
	return &Anthropic{endpoint: "https://api.anthropic.com", Limits: DefaultLimits}
}

// ID returns the provider identifier.
func (a *Anthropic) ID() string { return "anthropic" }

// DisplayName returns the human name.
func (a *Anthropic) DisplayName() string { return "Anthropic" }

// AuthScheme returns the authentication scheme.
func (a *Anthropic) AuthScheme() AuthScheme { return AuthBearer }

// BaseURL returns the API root.
func (a *Anthropic) BaseURL() string {
	return strings.TrimRight(a.endpoint, "/")
}

// limits returns the adapter's limits.
func (a *Anthropic) limits() Limits {
	if a.Limits.RequestTimeout <= 0 {
		return DefaultLimits
	}
	return a.Limits
}

// anthropicRequest is the messages request body.
type anthropicRequest struct {
	Model         string             `json:"model"`
	MaxTokens     int                `json:"max_tokens"`
	System        string             `json:"system,omitempty"`
	Messages      []anthropicMessage `json:"messages"`
	Tools         []anthropicTool    `json:"tools,omitempty"`
	Stream        bool               `json:"stream,omitempty"`
	Temperature   *float64           `json:"temperature,omitempty"`
	TopP          *float64           `json:"top_p,omitempty"`
	StopSequences []string           `json:"stop_sequences,omitempty"`
}

// anthropicMessage is one turn of the conversation.
type anthropicMessage struct {
	Role    string             `json:"role"`
	Content []anthropicContent `json:"content"`
}

// anthropicContent is one block of a message.
type anthropicContent struct {
	Type      string          `json:"type"`
	Text      string          `json:"text,omitempty"`
	ID        string          `json:"id,omitempty"`
	Name      string          `json:"name,omitempty"`
	Input     json.RawMessage `json:"input,omitempty"`
	ToolUseID string          `json:"tool_use_id,omitempty"`
	Content   string          `json:"content,omitempty"`
	IsError   bool            `json:"is_error,omitempty"`
}

// anthropicTool is a tool the model may call.
type anthropicTool struct {
	Name        string          `json:"name"`
	Description string          `json:"description,omitempty"`
	InputSchema json.RawMessage `json:"input_schema,omitempty"`
}

// anthropicResponse is the messages response body.
type anthropicResponse struct {
	ID         string             `json:"id"`
	Type       string             `json:"type"`
	Role       string             `json:"role"`
	Model      string             `json:"model"`
	Content    []anthropicContent `json:"content"`
	StopReason string             `json:"stop_reason"`
	Usage      struct {
		InputTokens  int `json:"input_tokens"`
		OutputTokens int `json:"output_tokens"`
	} `json:"usage"`
	Error *struct {
		Type    string `json:"type"`
		Message string `json:"message"`
	} `json:"error"`
}

// NewRequest translates a Chyme request into a messages request.
func (a *Anthropic) NewRequest(ctx context.Context, cred *Credential, req Request) (*http.Request, error) {
	if cred == nil || strings.TrimSpace(cred.Value) == "" {
		return nil, fmt.Errorf("chyme: the Anthropic credential is missing")
	}
	if strings.TrimSpace(req.Model) == "" {
		return nil, fmt.Errorf("chyme: a model is required")
	}

	body, err := a.buildBody(req)
	if err != nil {
		return nil, err
	}

	endpoint, err := ResolveEndpoint(a.BaseURL(), "/v1/messages")
	if err != nil {
		return nil, err
	}

	httpRequest, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(body))
	if err != nil {
		return nil, fmt.Errorf("chyme: the provider request could not be created: %w", err)
	}
	httpRequest.Header.Set("Content-Type", "application/json")
	httpRequest.Header.Set("Accept", "application/json")
	if req.Stream {
		httpRequest.Header.Set("Accept", "text/event-stream")
	}
	httpRequest.Header.Set("anthropic-version", AnthropicVersion)
	httpRequest.Header.Set("Authorization", "Bearer "+cred.Value)

	return httpRequest, nil
}

// buildBody renders the messages request body.
func (a *Anthropic) buildBody(req Request) ([]byte, error) {
	maxTokens := AnthropicDefaultMaxTokens
	if req.MaxTokens != nil && *req.MaxTokens > 0 {
		maxTokens = *req.MaxTokens
	}

	payload := anthropicRequest{
		Model:         req.Model,
		MaxTokens:     maxTokens,
		System:        req.System,
		Stream:        req.Stream,
		Temperature:   req.Temperature,
		TopP:          req.TopP,
		StopSequences: req.Stop,
	}

	for _, message := range req.Messages {
		converted, err := a.convertMessage(message)
		if err != nil {
			return nil, err
		}
		if len(converted) > 0 {
			payload.Messages = append(payload.Messages, converted...)
		}
	}

	for _, tool := range req.Tools {
		if strings.TrimSpace(tool.Name) == "" {
			continue
		}
		entry := anthropicTool{Name: tool.Name, Description: tool.Description}
		if len(tool.Parameters) > 0 {
			entry.InputSchema = tool.Parameters
		}
		payload.Tools = append(payload.Tools, entry)
	}

	body, err := json.Marshal(payload)
	if err != nil {
		return nil, fmt.Errorf("chyme: the provider request could not be encoded: %w", err)
	}
	return body, nil
}

// convertMessage translates one Chyme message.
//
// Anthropic expects alternating user and assistant turns. A tool result is
// carried in a user turn, which is how the API describes it.
func (a *Anthropic) convertMessage(message Message) ([]anthropicMessage, error) {
	text := strings.Builder{}
	blocks := make([]anthropicContent, 0, len(message.Content))
	toolResults := make([]anthropicContent, 0, len(message.Content))

	for _, part := range message.Content {
		switch part.Kind {
		case PartText:
			text.WriteString(part.Text)
		case PartToolCall:
			arguments := part.ToolArguments
			if len(arguments) == 0 {
				arguments = json.RawMessage("{}")
			}
			blocks = append(blocks, anthropicContent{
				Type:  "tool_use",
				ID:    part.ToolCallID,
				Name:  part.Text,
				Input: arguments,
			})
		case PartToolResult:
			toolResults = append(toolResults, anthropicContent{
				Type:      "tool_result",
				ToolUseID: part.ToolCallID,
				Content:   part.Text,
			})
		case PartImage:
			// An image block needs the provider's own media format. The
			// text is preserved either way.
			if part.Data != "" {
				blocks = append(blocks, anthropicContent{
					Type: "image",
					Text: part.Data,
				})
			}
		case PartAudio:
		}
	}

	if len(toolResults) > 0 {
		return []anthropicMessage{{Role: "user", Content: toolResults}}, nil
	}

	if len(blocks) > 0 {
		return []anthropicMessage{{Role: string(message.Role), Content: blocks}}, nil
	}
	if text.Len() == 0 {
		return nil, nil
	}
	return []anthropicMessage{{
		Role:    string(message.Role),
		Content: []anthropicContent{{Type: "text", Text: text.String()}},
	}}, nil
}

// ListModels lists the models the credential can reach.
func (a *Anthropic) ListModels(ctx context.Context, client *http.Client, cred *Credential) ([]Model, error) {
	if cred == nil || strings.TrimSpace(cred.Value) == "" {
		return nil, fmt.Errorf("chyme: the Anthropic credential is missing")
	}

	endpoint, err := ResolveEndpoint(a.BaseURL(), "/v1/models")
	if err != nil {
		return nil, err
	}

	request, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return nil, fmt.Errorf("chyme: the provider request could not be created: %w", err)
	}
	request.Header.Set("Accept", "application/json")
	request.Header.Set("anthropic-version", AnthropicVersion)
	request.Header.Set("Authorization", "Bearer "+cred.Value)

	response, err := client.Do(request)
	if err != nil {
		return nil, NewError(ErrorProviderUnavailable, http.StatusServiceUnavailable, true, a.ID(),
			"The provider could not be reached.")
	}
	defer func() {
		_, _ = io.Copy(io.Discard, io.LimitReader(response.Body, a.limits().MaxResponseBytes))
		_ = response.Body.Close()
	}()

	body, err := io.ReadAll(io.LimitReader(response.Body, a.limits().MaxResponseBytes))
	if err != nil {
		return nil, NewError(ErrorProviderUnavailable, http.StatusServiceUnavailable, true, a.ID(),
			"The provider response could not be read.")
	}
	if response.StatusCode != http.StatusOK {
		return nil, a.NormalizeError(response, body)
	}

	var payload struct {
		Data []struct {
			ID          string `json:"id"`
			DisplayName string `json:"display_name"`
		} `json:"data"`
	}
	if err := json.Unmarshal(body, &payload); err != nil {
		return nil, NewError(ErrorProviderError, http.StatusBadGateway, false, a.ID(),
			"The provider returned an unreadable model list.")
	}

	models := make([]Model, 0, len(payload.Data))
	for _, entry := range payload.Data {
		if entry.ID == "" {
			continue
		}
		models = append(models, Model{
			ID:          entry.ID,
			DisplayName: entry.DisplayName,
			Provider:    a.ID(),
		})
	}
	return models, nil
}

// ParseResponse normalizes a messages response.
func (a *Anthropic) ParseResponse(resp *http.Response, body []byte) (*Response, error) {
	var payload anthropicResponse
	if err := json.Unmarshal(body, &payload); err != nil {
		return nil, NewError(ErrorProviderError, http.StatusBadGateway, false, a.ID(),
			"The provider returned an unreadable response.")
	}
	if payload.Error != nil {
		return nil, classifyProviderCode(a.ID(), http.StatusBadGateway, payload.Error.Type)
	}
	if len(payload.Content) == 0 {
		return nil, NewError(ErrorProviderError, http.StatusBadGateway, false, a.ID(),
			"The provider returned no answer.")
	}

	content := make([]Part, 0, len(payload.Content))
	for _, block := range payload.Content {
		switch block.Type {
		case "text":
			if block.Text != "" {
				content = append(content, Part{Kind: PartText, Text: block.Text})
			}
		case "tool_use":
			content = append(content, Part{
				Kind:          PartToolCall,
				Text:          block.Name,
				ToolCallID:    block.ID,
				ToolArguments: block.Input,
			})
		}
	}

	return &Response{
		Model:        payload.Model,
		Content:      content,
		FinishReason: anthropicFinishReason(payload.StopReason),
		Usage: Usage{
			PromptTokens:     payload.Usage.InputTokens,
			CompletionTokens: payload.Usage.OutputTokens,
			TotalTokens:      payload.Usage.InputTokens + payload.Usage.OutputTokens,
		},
		Raw: body,
	}, nil
}

// anthropicFinishReason maps the provider's stop reason onto Chyme's
// vocabulary.
func anthropicFinishReason(reason string) FinishReason {
	switch reason {
	case "end_turn", "stop_sequence":
		return FinishStop
	case "max_tokens":
		return FinishLength
	case "tool_use":
		return FinishToolCall
	case "refusal":
		return FinishContentFilter
	case "":
		return FinishUnknown
	default:
		return FinishUnknown
	}
}

// NormalizeError maps an Anthropic failure onto Chyme's error shape.
func (a *Anthropic) NormalizeError(resp *http.Response, body []byte) *Error {
	status := http.StatusBadGateway
	if resp != nil {
		status = resp.StatusCode
	}

	var payload struct {
		Error *struct {
			Type string `json:"type"`
		} `json:"error"`
	}
	code := ""
	if err := json.Unmarshal(body, &payload); err == nil && payload.Error != nil {
		code = payload.Error.Type
	}

	return classifyProviderCode(a.ID(), status, code)
}
