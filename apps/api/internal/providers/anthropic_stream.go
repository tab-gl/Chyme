package providers

import (
	"encoding/json"
	"io"
	"net/http"
	"strings"
)

// anthropicStream reads the Anthropic event stream.
//
// The provider sends a named event per step of the answer:
// `message_start` opens the message, `content_block_start` and
// `content_block_delta` carry the content, `message_delta` carries the stop
// reason and the output token count, and `message_stop` ends the stream.
type anthropicStream struct {
	reader *sseReader
	closed bool
	// pending holds the text of a tool call that arrived as JSON deltas.
	pendingToolID string
	pendingTool   strings.Builder
	// pendingFinish holds a stop reason that arrived in the same event as
	// the token counts, so both are delivered.
	pendingFinish FinishReason
}

// NewStream opens the provider's event stream.
func (a *Anthropic) NewStream(resp *http.Response) (Stream, error) {
	if resp == nil || resp.Body == nil {
		return nil, NewError(ErrorProviderError, http.StatusBadGateway, false, a.ID(),
			"The provider returned an empty stream.")
	}
	if resp.StatusCode != http.StatusOK {
		return nil, NewError(ErrorProviderUnavailable, http.StatusBadGateway, true, a.ID(),
			"The provider refused the stream.")
	}
	return &anthropicStream{reader: newSSEReader(resp)}, nil
}

// Next returns the next normalized event.
func (s *anthropicStream) Next() (Event, error) {
	for {
		if s.pendingFinish != "" {
			finish := s.pendingFinish
			s.pendingFinish = ""
			return Event{Kind: EventFinish, FinishReason: finish}, nil
		}

		raw, err := s.reader.next()
		if err != nil {
			return Event{}, err
		}
		if raw.Data == "" {
			continue
		}

		var chunk struct {
			Type  string `json:"type"`
			Index int    `json:"index"`
			Delta struct {
				Type        string `json:"type"`
				Text        string `json:"text"`
				PartialJSON string `json:"partial_json"`
				StopReason  string `json:"stop_reason"`
			} `json:"delta"`
			ContentBlock struct {
				Type  string `json:"type"`
				ID    string `json:"id"`
				Name  string `json:"name"`
				Text  string `json:"text"`
				Input any    `json:"input"`
			} `json:"content_block"`
			Message struct {
				Model string `json:"model"`
				Usage struct {
					InputTokens  int `json:"input_tokens"`
					OutputTokens int `json:"output_tokens"`
				} `json:"usage"`
			} `json:"message"`
			Usage struct {
				InputTokens  int `json:"input_tokens"`
				OutputTokens int `json:"output_tokens"`
			} `json:"usage"`
			Error *struct {
				Type    string `json:"type"`
				Message string `json:"message"`
			} `json:"error"`
		}
		if err := json.Unmarshal([]byte(raw.Data), &chunk); err != nil {
			// A chunk that cannot be read ends the stream rather than
			// silently dropping part of the answer.
			return Event{}, io.ErrUnexpectedEOF
		}

		switch chunk.Type {
		case "message_start":
			if chunk.Message.Usage.InputTokens > 0 {
				return Event{
					Kind: EventUsage,
					Usage: Usage{
						PromptTokens: chunk.Message.Usage.InputTokens,
						TotalTokens:  chunk.Message.Usage.InputTokens,
					},
				}, nil
			}
		case "content_block_start":
			if chunk.ContentBlock.Type == "tool_use" {
				s.pendingToolID = chunk.ContentBlock.ID
				s.pendingTool.Reset()
				return Event{
					Kind:       EventToolCallDelta,
					ToolCallID: chunk.ContentBlock.ID,
					Text:       chunk.ContentBlock.Name,
				}, nil
			}
		case "content_block_delta":
			switch chunk.Delta.Type {
			case "text_delta":
				if chunk.Delta.Text != "" {
					return Event{Kind: EventTextDelta, Text: chunk.Delta.Text}, nil
				}
			case "input_json_delta":
				s.pendingTool.WriteString(chunk.Delta.PartialJSON)
				return Event{
					Kind:          EventToolCallDelta,
					ToolCallID:    s.pendingToolID,
					ToolArguments: json.RawMessage(s.pendingTool.String()),
				}, nil
			}
		case "message_delta":
			usage := Usage{
				CompletionTokens: chunk.Usage.OutputTokens,
				TotalTokens:      chunk.Usage.InputTokens + chunk.Usage.OutputTokens,
			}
			if chunk.Delta.StopReason != "" {
				s.pendingFinish = anthropicFinishReason(chunk.Delta.StopReason)
			}
			if chunk.Usage.OutputTokens > 0 {
				return Event{Kind: EventUsage, Usage: usage}, nil
			}
			if s.pendingFinish != "" {
				finish := s.pendingFinish
				s.pendingFinish = ""
				return Event{Kind: EventFinish, FinishReason: finish}, nil
			}
		case "message_stop":
			return Event{}, io.EOF
		case "error":
			if chunk.Error != nil {
				return Event{}, classifyProviderCode("anthropic", http.StatusBadGateway, chunk.Error.Type)
			}
			return Event{}, io.ErrUnexpectedEOF
		}
	}
}

// Close releases the provider connection.
func (s *anthropicStream) Close() error {
	if s.closed {
		return nil
	}
	s.closed = true
	return s.reader.close()
}
