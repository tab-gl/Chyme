package chat

import (
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"github.com/tab-gl/chyme/apps/api/internal/providers"
)

// The wire formats Chyme speaks.
//
// A developer can point an OpenAI client or an Anthropic client at Chyme.
// Both request shapes are read into the same internal request, and both
// answer shapes are written from the same internal answer, so a Chyme
// request behaves the same whichever door it came through.
//
// The extensions Chyme adds — the skills of a conversation, the models to
// fall back to — sit beside the standard fields. A client that does not
// know them ignores them.

// openAIRequest is the chat completions request body.
type openAIRequest struct {
	Model    string          `json:"model"`
	Messages []openAIMessage `json:"messages"`
	Stream   bool            `json:"stream,omitempty"`
	Tools    []openAITool    `json:"tools,omitempty"`
	// System is Chyme's own way of naming the system instruction, for a
	// client whose protocol has no place for it.
	System string `json:"system,omitempty"`
	// Skills are the skills that frame the conversation.
	Skills []string `json:"skills,omitempty"`
	// FallbackModels are the models to try after the named one.
	FallbackModels []string `json:"fallback_models,omitempty"`

	Temperature         *float64        `json:"temperature,omitempty"`
	TopP                *float64        `json:"top_p,omitempty"`
	MaxTokens           *int            `json:"max_tokens,omitempty"`
	MaxCompletionTokens *int            `json:"max_completion_tokens,omitempty"`
	Stop                json.RawMessage `json:"stop,omitempty"`
}

// openAIMessage is one turn of the conversation.
type openAIMessage struct {
	Role       string           `json:"role"`
	Content    json.RawMessage  `json:"content,omitempty"`
	ToolCalls  []openAIToolCall `json:"tool_calls,omitempty"`
	ToolCallID string           `json:"tool_call_id,omitempty"`
	Name       string           `json:"name,omitempty"`
}

// openAIToolCall is a tool the model asked for.
type openAIToolCall struct {
	ID       string `json:"id"`
	Type     string `json:"type"`
	Function struct {
		Name      string `json:"name"`
		Arguments string `json:"arguments"`
	} `json:"function"`
}

// openAITool is a tool the model may call.
type openAITool struct {
	Type     string `json:"type"`
	Function struct {
		Name        string          `json:"name"`
		Description string          `json:"description,omitempty"`
		Parameters  json.RawMessage `json:"parameters,omitempty"`
	} `json:"function"`
}

// ParseOpenAI reads an OpenAI chat completions request.
//
// The request is read into Chyme's own shape. Anything Chyme cannot use is
// ignored rather than refused, so a client that sends a field Chyme does
// not know still gets an answer.
func ParseOpenAI(body []byte) (Request, error) {
	var payload openAIRequest
	if err := json.Unmarshal(body, &payload); err != nil {
		return Request{}, fmt.Errorf("chyme: the request body is not valid JSON: %w", err)
	}

	request := Request{
		Model:       strings.TrimSpace(payload.Model),
		System:      strings.TrimSpace(payload.System),
		Skills:      payload.Skills,
		Fallbacks:   payload.FallbackModels,
		Stream:      payload.Stream,
		Temperature: payload.Temperature,
		TopP:        payload.TopP,
	}

	if payload.MaxCompletionTokens != nil {
		request.MaxTokens = payload.MaxCompletionTokens
	} else if payload.MaxTokens != nil {
		request.MaxTokens = payload.MaxTokens
	}

	stop, err := parseOpenAIStop(payload.Stop)
	if err != nil {
		return Request{}, err
	}
	request.Stop = stop

	systemParts := make([]string, 0, 1)
	for _, message := range payload.Messages {
		converted, system, err := parseOpenAIMessage(message)
		if err != nil {
			return Request{}, err
		}
		if system != "" {
			systemParts = append(systemParts, system)
		}
		if len(converted) > 0 {
			request.Messages = append(request.Messages, converted...)
		}
	}
	if len(systemParts) > 0 {
		joined := strings.Join(systemParts, "\n\n")
		if request.System == "" {
			request.System = joined
		} else {
			request.System = request.System + "\n\n" + joined
		}
	}

	for _, tool := range payload.Tools {
		if tool.Type != "" && tool.Type != "function" {
			continue
		}
		if strings.TrimSpace(tool.Function.Name) == "" {
			continue
		}
		request.Tools = append(request.Tools, providers.Tool{
			Name:        tool.Function.Name,
			Description: tool.Function.Description,
			Parameters:  tool.Function.Parameters,
		})
	}

	return request, nil
}

// parseOpenAIMessage reads one turn of the conversation.
//
// A system turn is not a message: it is the instruction that frames the
// conversation, so it is returned separately.
func parseOpenAIMessage(message openAIMessage) ([]providers.Message, string, error) {
	role := providers.Role(strings.TrimSpace(message.Role))
	switch role {
	case providers.RoleSystem:
		text, err := openAIText(message.Content)
		if err != nil {
			return nil, "", err
		}
		return nil, text, nil
	case providers.RoleUser, providers.RoleAssistant, providers.RoleTool:
	default:
		role = providers.RoleUser
	}

	parts := make([]providers.Part, 0, 2)

	if len(message.ToolCalls) > 0 {
		for _, call := range message.ToolCalls {
			parts = append(parts, providers.Part{
				Kind:          providers.PartToolCall,
				Text:          call.Function.Name,
				ToolCallID:    call.ID,
				ToolArguments: json.RawMessage(call.Function.Arguments),
			})
		}
		return []providers.Message{{Role: role, Content: parts}}, "", nil
	}

	if role == providers.RoleTool {
		text, err := openAIText(message.Content)
		if err != nil {
			return nil, "", err
		}
		return []providers.Message{{
			Role: providers.RoleTool,
			Content: []providers.Part{{
				Kind:       providers.PartToolResult,
				ToolCallID: message.ToolCallID,
				Text:       text,
			}},
		}}, "", nil
	}

	text, err := openAIText(message.Content)
	if err != nil {
		return nil, "", err
	}
	if text == "" {
		return nil, "", nil
	}
	return []providers.Message{{
		Role:    role,
		Content: []providers.Part{{Kind: providers.PartText, Text: text}},
	}}, "", nil
}

// openAIText reads the text of a message.
//
// The content is either a plain string or a list of parts, of which Chyme
// keeps the text ones and the image references.
func openAIText(content json.RawMessage) (string, error) {
	if len(content) == 0 {
		return "", nil
	}

	var text string
	if err := json.Unmarshal(content, &text); err == nil {
		return text, nil
	}

	var parts []struct {
		Type     string `json:"type"`
		Text     string `json:"text"`
		ImageURL *struct {
			URL string `json:"url"`
		} `json:"image_url"`
	}
	if err := json.Unmarshal(content, &parts); err != nil {
		return "", fmt.Errorf("chyme: the message content is not readable: %w", err)
	}

	builder := strings.Builder{}
	for _, part := range parts {
		switch part.Type {
		case "text", "input_text", "":
			builder.WriteString(part.Text)
		case "image_url", "input_image":
			if part.ImageURL != nil && part.ImageURL.URL != "" {
				builder.WriteString(part.ImageURL.URL)
			}
		}
	}
	return builder.String(), nil
}

// parseOpenAIStop reads the stop sequences, which may be one string or a
// list of them.
func parseOpenAIStop(raw json.RawMessage) ([]string, error) {
	if len(raw) == 0 {
		return nil, nil
	}
	var single string
	if err := json.Unmarshal(raw, &single); err == nil {
		if single == "" {
			return nil, nil
		}
		return []string{single}, nil
	}
	var many []string
	if err := json.Unmarshal(raw, &many); err != nil {
		return nil, fmt.Errorf("chyme: the stop sequences are not readable: %w", err)
	}
	return many, nil
}

// OpenAIAnswer writes an answer in the OpenAI chat completions shape.
//
// The Chyme fields sit beside the standard ones. A client that knows only
// the standard fields reads the answer; a client that wants to know which
// models were tried reads the Chyme fields.
func OpenAIAnswer(response *Response, id string, created time.Time) map[string]any {
	toolCalls := make([]any, 0, len(response.ToolCalls))
	text := response.Text()

	for _, call := range response.ToolCalls {
		arguments := string(call.Arguments)
		if arguments == "" {
			arguments = "{}"
		}
		toolCalls = append(toolCalls, map[string]any{
			"id":   call.ID,
			"type": "function",
			"function": map[string]any{
				"name":      call.Name,
				"arguments": arguments,
			},
		})
	}

	message := map[string]any{
		"role":    "assistant",
		"content": text,
	}
	if len(toolCalls) > 0 {
		message["tool_calls"] = toolCalls
	}

	finishReason := openAIFinishReason(response.FinishReason)

	return map[string]any{
		"id":      id,
		"object":  "chat.completion",
		"created": created.Unix(),
		"model":   response.Model,
		"choices": []any{map[string]any{
			"index":         0,
			"message":       message,
			"finish_reason": finishReason,
		}},
		"usage": map[string]any{
			"prompt_tokens":     response.Usage.PromptTokens,
			"completion_tokens": response.Usage.CompletionTokens,
			"total_tokens":      response.Usage.TotalTokens,
		},
		"chyme": ChymeDetails(response),
	}
}

// ChymeDetails are the fields Chyme adds to its own answers.
func ChymeDetails(response *Response) map[string]any {
	attempts := make([]any, 0, len(response.Attempts))
	for _, attempt := range response.Attempts {
		attempts = append(attempts, map[string]any{
			"provider":    attempt.Provider,
			"model":       attempt.Model,
			"status":      attempt.Status,
			"code":        attempt.Code,
			"message":     attempt.Message,
			"duration_ms": attempt.Duration.Milliseconds(),
		})
	}

	estimates := make([]any, 0, len(response.Estimates))
	for _, estimate := range response.Estimates {
		estimates = append(estimates, map[string]any{
			"provider":    estimate.Provider,
			"model":       estimate.Model,
			"input_cost":  estimate.InputCost,
			"output_cost": estimate.OutputCost,
			"total_cost":  estimate.TotalCost,
			"currency":    estimate.Currency,
			"source_url":  estimate.SourceURL,
			"verified_at": estimate.VerifiedAt,
			"is_estimate": estimate.IsEstimate,
		})
	}

	return map[string]any{
		"provider":  response.Provider,
		"attempts":  attempts,
		"estimates": estimates,
	}
}

// openAIFinishReason maps Chyme's finish reason onto the OpenAI one.
func openAIFinishReason(reason providers.FinishReason) string {
	switch reason {
	case providers.FinishStop:
		return "stop"
	case providers.FinishLength:
		return "length"
	case providers.FinishToolCall:
		return "tool_calls"
	case providers.FinishContentFilter:
		return "content_filter"
	case providers.FinishError:
		return "error"
	default:
		return "stop"
	}
}

// OpenAIChunk writes one streamed chunk in the OpenAI shape.
func OpenAIChunk(id, model string, created time.Time, delta map[string]any, finishReason *string) map[string]any {
	chunk := map[string]any{
		"id":      id,
		"object":  "chat.completion.chunk",
		"created": created.Unix(),
		"model":   model,
		"choices": []any{map[string]any{
			"index":         0,
			"delta":         delta,
			"finish_reason": finishReason,
		}},
	}
	return chunk
}
