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

// OpenAI is the adapter for the OpenAI API.
//
// The wire format follows the official OpenAI API documentation: the
// chat completions endpoint, the models endpoint, the bearer credential and
// the Server-Sent Events stream. The base URL is a constant of the adapter,
// so a caller can never point Chyme at another host.
type OpenAI struct {
	// id is the provider identifier stored in the database.
	id string
	// displayName is the human name shown in the interface.
	displayName string
	// endpoint is the provider API root. It is set by the constructor and
	// only code inside this package may change it: a caller can never
	// choose where Chyme connects. The field is deliberately unexported,
	// so arbitrary forwarding is not reachable from outside the package.
	endpoint string
	// scheme is how the credential is presented.
	scheme AuthScheme
	// authHeader is the header a credential is presented in, when the
	// scheme is a header rather than a bearer token.
	authHeader string
	// Limits bound one provider call.
	Limits Limits
}

// NewOpenAI builds the OpenAI adapter.
func NewOpenAI() *OpenAI {
	return &OpenAI{
		id:          "openai",
		displayName: "OpenAI",
		endpoint:    "https://api.openai.com/v1",
		scheme:      AuthBearer,
		Limits:      DefaultLimits,
	}
}

// NewOpenAICompatible builds an adapter for a provider that speaks the
// OpenAI chat completions protocol.
//
// The endpoint is a constant of the adapter, taken from the provider's own
// documentation. It is never taken from a request, so there is no
// request-forwarding surface here.
func NewOpenAICompatible(id, displayName, endpoint string, scheme AuthScheme, authHeader string) *OpenAI {
	if scheme == "" {
		scheme = AuthBearer
	}
	return &OpenAI{
		id:          id,
		displayName: displayName,
		endpoint:    strings.TrimRight(endpoint, "/"),
		scheme:      scheme,
		authHeader:  authHeader,
		Limits:      DefaultLimits,
	}
}

// ID returns the provider identifier.
func (o *OpenAI) ID() string { return o.id }

// DisplayName returns the human name.
func (o *OpenAI) DisplayName() string { return o.displayName }

// AuthScheme returns the authentication scheme.
func (o *OpenAI) AuthScheme() AuthScheme { return o.scheme }

// BaseURL returns the API root.
func (o *OpenAI) BaseURL() string {
	return strings.TrimRight(o.endpoint, "/")
}

// applyAuth presents the credential in the provider's own header.
//
// The credential is only ever written into this one header. It is never
// logged, never echoed back and never stored in a request Chyme returns.
func (o *OpenAI) applyAuth(request *http.Request, cred *Credential) {
	if o.scheme == AuthHeader && o.authHeader != "" {
		request.Header.Set(o.authHeader, cred.Value)
		return
	}
	request.Header.Set("Authorization", "Bearer "+cred.Value)
}

// Limits returns the adapter's limits.
func (o *OpenAI) limits() Limits {
	if o.Limits.RequestTimeout <= 0 {
		return DefaultLimits
	}
	return o.Limits
}

// openAIMessage is one message of the chat completions request.
type openAIMessage struct {
	Role    string           `json:"role"`
	Content string           `json:"content"`
	Name    string           `json:"name,omitempty"`
	ToolID  string           `json:"tool_call_id,omitempty"`
	Calls   []openAIToolCall `json:"tool_calls,omitempty"`
}

// openAIToolCall is a tool call in a request message.
type openAIToolCall struct {
	ID       string `json:"id"`
	Type     string `json:"type"`
	Function struct {
		Name      string `json:"name"`
		Arguments string `json:"arguments"`
	} `json:"function"`
}

// openAITool describes a tool in the request.
type openAITool struct {
	Type     string `json:"type"`
	Function struct {
		Name        string          `json:"name"`
		Description string          `json:"description,omitempty"`
		Parameters  json.RawMessage `json:"parameters,omitempty"`
	} `json:"function"`
}

// openAIRequest is the chat completions request body.
type openAIRequest struct {
	Model       string           `json:"model"`
	Messages    []openAIMessage  `json:"messages"`
	Stream      bool             `json:"stream,omitempty"`
	Tools       []openAITool     `json:"tools,omitempty"`
	Temperature *float64         `json:"temperature,omitempty"`
	TopP        *float64         `json:"top_p,omitempty"`
	MaxTokens   *int             `json:"max_completion_tokens,omitempty"`
	Stop        []string         `json:"stop,omitempty"`
	StreamOpts  *openAIStreamOpt `json:"stream_options,omitempty"`
}

// openAIStreamOpt asks the provider to report the usage in the stream.
type openAIStreamOpt struct {
	IncludeUsage bool `json:"include_usage"`
}

// openAIResponse is the chat completions response body.
type openAIResponse struct {
	ID      string `json:"id"`
	Object  string `json:"object"`
	Model   string `json:"model"`
	Choices []struct {
		Index   int `json:"index"`
		Message struct {
			Role      string           `json:"role"`
			Content   string           `json:"content"`
			ToolCalls []openAIToolCall `json:"tool_calls,omitempty"`
		} `json:"message"`
		Delta struct {
			Role      string           `json:"role"`
			Content   string           `json:"content"`
			ToolCalls []openAIToolCall `json:"tool_calls,omitempty"`
		} `json:"delta"`
		FinishReason string `json:"finish_reason"`
	} `json:"choices"`
	Usage struct {
		PromptTokens        int `json:"prompt_tokens"`
		CompletionTokens    int `json:"completion_tokens"`
		TotalTokens         int `json:"total_tokens"`
		PromptTokensDetails struct {
			CachedTokens int `json:"cached_tokens"`
		} `json:"prompt_tokens_details"`
	} `json:"usage"`
	Error *struct {
		Message string `json:"message"`
		Type    string `json:"type"`
		Code    string `json:"code"`
		Param   string `json:"param"`
	} `json:"error"`
}

// NewRequest translates a Chyme request into a chat completions request.
func (o *OpenAI) NewRequest(ctx context.Context, cred *Credential, req Request) (*http.Request, error) {
	if cred == nil || strings.TrimSpace(cred.Value) == "" {
		return nil, fmt.Errorf("chyme: the %s credential is missing", o.displayName)
	}
	if strings.TrimSpace(req.Model) == "" {
		return nil, fmt.Errorf("chyme: a model is required")
	}

	body, err := o.buildBody(req)
	if err != nil {
		return nil, err
	}

	endpoint, err := ResolveEndpoint(o.BaseURL(), "/chat/completions")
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
	o.applyAuth(httpRequest, cred)

	return httpRequest, nil
}

// buildBody renders the chat completions request body.
func (o *OpenAI) buildBody(req Request) ([]byte, error) {
	payload := openAIRequest{
		Model:       req.Model,
		Stream:      req.Stream,
		Temperature: req.Temperature,
		TopP:        req.TopP,
		MaxTokens:   req.MaxTokens,
		Stop:        req.Stop,
	}
	if req.Stream {
		payload.StreamOpts = &openAIStreamOpt{IncludeUsage: true}
	}

	if strings.TrimSpace(req.System) != "" {
		payload.Messages = append(payload.Messages, openAIMessage{Role: "system", Content: req.System})
	}
	for _, message := range req.Messages {
		converted, err := o.convertMessage(message)
		if err != nil {
			return nil, err
		}
		payload.Messages = append(payload.Messages, converted...)
	}

	for _, tool := range req.Tools {
		if strings.TrimSpace(tool.Name) == "" {
			continue
		}
		entry := openAITool{Type: "function"}
		entry.Function.Name = tool.Name
		entry.Function.Description = tool.Description
		entry.Function.Parameters = tool.Parameters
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
// Only the text parts are carried over: an image, an audio clip or a tool
// result needs the provider's own content format, which the adapter builds
// when the provider supports it.
func (o *OpenAI) convertMessage(message Message) ([]openAIMessage, error) {
	text := strings.Builder{}
	calls := make([]openAIToolCall, 0, len(message.Content))
	var toolResult *openAIMessage

	for _, part := range message.Content {
		switch part.Kind {
		case PartText:
			text.WriteString(part.Text)
		case PartToolCall:
			call := openAIToolCall{ID: part.ToolCallID, Type: "function"}
			call.Function.Name = part.Text
			call.Function.Arguments = string(part.ToolArguments)
			calls = append(calls, call)
		case PartToolResult:
			entry := openAIMessage{Role: "tool", Content: part.Text, ToolID: part.ToolCallID}
			toolResult = &entry
		case PartImage, PartAudio:
			// The provider's multimodal format is added when the model
			// supports it; the text is preserved either way.
		}
	}

	if toolResult != nil {
		return []openAIMessage{*toolResult}, nil
	}

	converted := openAIMessage{Role: string(message.Role), Content: text.String()}
	converted.Calls = calls
	return []openAIMessage{converted}, nil
}

// ListModels lists the models the credential can reach.
func (o *OpenAI) ListModels(ctx context.Context, client *http.Client, cred *Credential) ([]Model, error) {
	if cred == nil || strings.TrimSpace(cred.Value) == "" {
		return nil, fmt.Errorf("chyme: the %s credential is missing", o.displayName)
	}

	endpoint, err := ResolveEndpoint(o.BaseURL(), "/models")
	if err != nil {
		return nil, err
	}

	request, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return nil, fmt.Errorf("chyme: the provider request could not be created: %w", err)
	}
	request.Header.Set("Accept", "application/json")
	o.applyAuth(request, cred)

	response, err := client.Do(request)
	if err != nil {
		return nil, NewError(ErrorProviderUnavailable, http.StatusServiceUnavailable, true, o.ID(),
			"The provider could not be reached.")
	}
	defer func() {
		_, _ = io.Copy(io.Discard, io.LimitReader(response.Body, o.limits().MaxResponseBytes))
		_ = response.Body.Close()
	}()

	body, err := io.ReadAll(io.LimitReader(response.Body, o.limits().MaxResponseBytes))
	if err != nil {
		return nil, NewError(ErrorProviderUnavailable, http.StatusServiceUnavailable, true, o.ID(),
			"The provider response could not be read.")
	}
	if response.StatusCode != http.StatusOK {
		return nil, o.NormalizeError(response, body)
	}

	var payload struct {
		Data []struct {
			ID      string `json:"id"`
			OwnedBy string `json:"owned_by"`
		} `json:"data"`
	}
	if err := json.Unmarshal(body, &payload); err != nil {
		return nil, NewError(ErrorProviderError, http.StatusBadGateway, false, o.ID(),
			"The provider returned an unreadable model list.")
	}

	models := make([]Model, 0, len(payload.Data))
	for _, entry := range payload.Data {
		if entry.ID == "" {
			continue
		}
		models = append(models, Model{
			ID:       entry.ID,
			Provider: o.ID(),
			OwnedBy:  entry.OwnedBy,
		})
	}
	return models, nil
}

// ParseResponse normalizes a chat completions response.
func (o *OpenAI) ParseResponse(resp *http.Response, body []byte) (*Response, error) {
	var payload openAIResponse
	if err := json.Unmarshal(body, &payload); err != nil {
		return nil, NewError(ErrorProviderError, http.StatusBadGateway, false, o.ID(),
			"The provider returned an unreadable response.")
	}
	if payload.Error != nil {
		return nil, classifyProviderCode(o.ID(), http.StatusBadGateway, payload.Error.Code)
	}
	if len(payload.Choices) == 0 {
		return nil, NewError(ErrorProviderError, http.StatusBadGateway, false, o.ID(),
			"The provider returned no answer.")
	}

	choice := payload.Choices[0]
	content := make([]Part, 0, len(choice.Message.ToolCalls)+1)
	if choice.Message.Content != "" {
		content = append(content, Part{Kind: PartText, Text: choice.Message.Content})
	}
	for _, call := range choice.Message.ToolCalls {
		content = append(content, Part{
			Kind:          PartToolCall,
			Text:          call.Function.Name,
			ToolCallID:    call.ID,
			ToolArguments: json.RawMessage(call.Function.Arguments),
		})
	}

	return &Response{
		Model:        payload.Model,
		Content:      content,
		FinishReason: finishReason(choice.FinishReason),
		Usage: Usage{
			PromptTokens:     payload.Usage.PromptTokens,
			CompletionTokens: payload.Usage.CompletionTokens,
			TotalTokens:      payload.Usage.TotalTokens,
			CachedTokens:     payload.Usage.PromptTokensDetails.CachedTokens,
		},
		Raw: body,
	}, nil
}

// finishReason maps the provider's finish reason onto Chyme's vocabulary.
func finishReason(reason string) FinishReason {
	switch reason {
	case "stop":
		return FinishStop
	case "length":
		return FinishLength
	case "tool_calls", "function_call":
		return FinishToolCall
	case "content_filter":
		return FinishContentFilter
	case "":
		return FinishUnknown
	default:
		return FinishUnknown
	}
}

// ErrorUsage reads the token counts out of a failed response.
//
// Some providers report what a failed request cost, so the cost of a
// request that fell over is not lost.
func (o *OpenAI) ErrorUsage(body []byte) Usage {
	var payload struct {
		Usage struct {
			PromptTokens     int `json:"prompt_tokens"`
			CompletionTokens int `json:"completion_tokens"`
			TotalTokens      int `json:"total_tokens"`
		} `json:"usage"`
	}
	if err := json.Unmarshal(body, &payload); err != nil {
		return Usage{}
	}
	return Usage{
		PromptTokens:     payload.Usage.PromptTokens,
		CompletionTokens: payload.Usage.CompletionTokens,
		TotalTokens:      payload.Usage.TotalTokens,
	}
}

// NormalizeError maps an OpenAI failure onto Chyme's error shape.
func (o *OpenAI) NormalizeError(resp *http.Response, body []byte) *Error {
	status := http.StatusBadGateway
	if resp != nil {
		status = resp.StatusCode
	}

	var payload openAIResponse
	if err := json.Unmarshal(body, &payload); err == nil && payload.Error != nil {
		return classifyProviderCode(o.ID(), status, payload.Error.Code)
	}
	return statusError(o.ID(), status)
}
