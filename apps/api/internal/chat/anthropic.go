package chat

import (
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"github.com/tab-gl/chyme/apps/api/internal/providers"
)

// anthropicRequest is the messages request body.
type anthropicRequest struct {
	Model     string             `json:"model"`
	MaxTokens int                `json:"max_tokens,omitempty"`
	System    string             `json:"system,omitempty"`
	Messages  []anthropicMessage `json:"messages"`
	Tools     []anthropicTool    `json:"tools,omitempty"`
	Stream    bool               `json:"stream,omitempty"`

	Temperature   *float64 `json:"temperature,omitempty"`
	TopP          *float64 `json:"top_p,omitempty"`
	StopSequences []string `json:"stop_sequences,omitempty"`

	// Skills are the skills that frame the conversation.
	Skills []string `json:"skills,omitempty"`
	// FallbackModels are the models to try after the named one.
	FallbackModels []string `json:"fallback_models,omitempty"`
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
}

// anthropicTool is a tool the model may call.
type anthropicTool struct {
	Name        string          `json:"name"`
	Description string          `json:"description,omitempty"`
	InputSchema json.RawMessage `json:"input_schema,omitempty"`
}

// ParseAnthropic reads an Anthropic messages request.
//
// The request is read into Chyme's own shape, so a request that arrives
// through the Anthropic door behaves exactly like one that arrives through
// the OpenAI door.
func ParseAnthropic(body []byte) (Request, error) {
	var payload anthropicRequest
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
		Stop:        payload.StopSequences,
	}
	if payload.MaxTokens > 0 {
		maxTokens := payload.MaxTokens
		request.MaxTokens = &maxTokens
	}

	for _, message := range payload.Messages {
		converted, err := parseAnthropicMessage(message)
		if err != nil {
			return Request{}, err
		}
		if len(converted) > 0 {
			request.Messages = append(request.Messages, converted...)
		}
	}

	for _, tool := range payload.Tools {
		if strings.TrimSpace(tool.Name) == "" {
			continue
		}
		request.Tools = append(request.Tools, providers.Tool{
			Name:        tool.Name,
			Description: tool.Description,
			Parameters:  tool.InputSchema,
		})
	}

	return request, nil
}

// parseAnthropicMessage reads one turn of the conversation.
func parseAnthropicMessage(message anthropicMessage) ([]providers.Message, error) {
	role := providers.Role(strings.TrimSpace(message.Role))
	switch role {
	case providers.RoleUser, providers.RoleAssistant:
	case providers.RoleTool:
		role = providers.RoleUser
	default:
		role = providers.RoleUser
	}

	parts := make([]providers.Part, 0, len(message.Content))
	text := strings.Builder{}

	for _, block := range message.Content {
		switch block.Type {
		case "text":
			text.WriteString(block.Text)
		case "tool_use":
			arguments := block.Input
			if len(arguments) == 0 {
				arguments = json.RawMessage("{}")
			}
			parts = append(parts, providers.Part{
				Kind:          providers.PartToolCall,
				Text:          block.Name,
				ToolCallID:    block.ID,
				ToolArguments: arguments,
			})
		case "tool_result":
			parts = append(parts, providers.Part{
				Kind:       providers.PartToolResult,
				ToolCallID: block.ToolUseID,
				Text:       block.Content,
			})
		}
	}

	if text.Len() > 0 {
		parts = append([]providers.Part{{Kind: providers.PartText, Text: text.String()}}, parts...)
	}
	if len(parts) == 0 {
		return nil, nil
	}
	return []providers.Message{{Role: role, Content: parts}}, nil
}

// AnthropicAnswer writes an answer in the Anthropic messages shape.
func AnthropicAnswer(response *Response, id string, model string) map[string]any {
	content := make([]any, 0, len(response.Content)+len(response.ToolCalls))

	for _, part := range response.Content {
		if part.Kind == providers.PartText && part.Text != "" {
			content = append(content, map[string]any{
				"type": "text",
				"text": part.Text,
			})
		}
	}

	for _, call := range response.ToolCalls {
		arguments := json.RawMessage(call.Arguments)
		if len(arguments) == 0 {
			arguments = json.RawMessage("{}")
		}
		content = append(content, map[string]any{
			"type":  "tool_use",
			"id":    call.ID,
			"name":  call.Name,
			"input": arguments,
		})
	}

	return map[string]any{
		"id":            id,
		"type":          "message",
		"role":          "assistant",
		"model":         model,
		"content":       content,
		"stop_reason":   anthropicStopReason(response.FinishReason),
		"stop_sequence": nil,
		"usage": map[string]any{
			"input_tokens":  response.Usage.PromptTokens,
			"output_tokens": response.Usage.CompletionTokens,
		},
		"chyme": ChymeDetails(response),
	}
}

// anthropicStopReason maps Chyme's finish reason onto the Anthropic one.
func anthropicStopReason(reason providers.FinishReason) string {
	switch reason {
	case providers.FinishStop:
		return "end_turn"
	case providers.FinishLength:
		return "max_tokens"
	case providers.FinishToolCall:
		return "tool_use"
	case providers.FinishContentFilter:
		return "refusal"
	case providers.FinishError:
		return "end_turn"
	default:
		return "end_turn"
	}
}

// AnthropicEvent writes one streamed event in the Anthropic shape.
//
// The name of the event is returned beside the payload, because the
// Anthropic protocol names its events.
func AnthropicEvent(name string, payload map[string]any) (string, map[string]any) {
	return name, payload
}

// AnthropicStreamStart opens an Anthropic stream.
func AnthropicStreamStart(id, model string, usage providers.Usage) (string, map[string]any) {
	return AnthropicEvent("message_start", map[string]any{
		"type": "message_start",
		"message": map[string]any{
			"id":            id,
			"type":          "message",
			"role":          "assistant",
			"model":         model,
			"content":       []any{},
			"stop_reason":   nil,
			"stop_sequence": nil,
			"usage": map[string]any{
				"input_tokens":  usage.PromptTokens,
				"output_tokens": usage.CompletionTokens,
			},
		},
	})
}

// AnthropicStreamText carries a piece of the answer.
func AnthropicStreamText(index int, text string) (string, map[string]any) {
	return AnthropicEvent("content_block_delta", map[string]any{
		"type":  "content_block_delta",
		"index": index,
		"delta": map[string]any{
			"type": "text_delta",
			"text": text,
		},
	})
}

// AnthropicStreamTool carries a tool the model asked for.
func AnthropicStreamTool(index int, id, name string, arguments json.RawMessage) (string, map[string]any) {
	return AnthropicEvent("content_block_delta", map[string]any{
		"type":  "content_block_delta",
		"index": index,
		"delta": map[string]any{
			"type":         "input_json_delta",
			"partial_json": string(arguments),
		},
	})
}

// AnthropicStreamEnd closes an Anthropic stream.
func AnthropicStreamEnd(reason providers.FinishReason, usage providers.Usage) (string, map[string]any) {
	name, payload := AnthropicEvent("message_delta", map[string]any{
		"type": "message_delta",
		"delta": map[string]any{
			"stop_reason": anthropicStopReason(reason),
		},
		"usage": map[string]any{
			"input_tokens":  usage.PromptTokens,
			"output_tokens": usage.CompletionTokens,
		},
	})
	return name, payload
}

// AnthropicStop opens an Anthropic stream.
func AnthropicStop() (string, map[string]any) {
	return AnthropicEvent("message_stop", map[string]any{
		"type": "message_stop",
	})
}

// AnthropicTime reads the time of an answer, for the answer's identifier.
func AnthropicTime(created time.Time) string {
	return fmt.Sprintf("msg_%d", created.UnixNano())
}
