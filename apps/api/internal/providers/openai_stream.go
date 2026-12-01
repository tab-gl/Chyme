package providers

import (
	"encoding/json"
	"io"
	"net/http"
)

// openAIStream reads the chat completions event stream.
//
// The provider sends one `data:` line per chunk and ends the stream with
// `data: [DONE]`. Chyme turns the chunks into normalized events.
type openAIStream struct {
	reader *sseReader
	closed bool
}

// NewStream opens the provider's event stream.
func (o *OpenAI) NewStream(resp *http.Response) (Stream, error) {
	if resp == nil || resp.Body == nil {
		return nil, NewError(ErrorProviderError, http.StatusBadGateway, false, o.ID(),
			"The provider returned an empty stream.")
	}
	if resp.StatusCode != http.StatusOK {
		return nil, NewError(ErrorProviderUnavailable, http.StatusBadGateway, true, o.ID(),
			"The provider refused the stream.")
	}
	return &openAIStream{reader: newSSEReader(resp)}, nil
}

// Next returns the next normalized event.
func (s *openAIStream) Next() (Event, error) {
	for {
		raw, err := s.reader.next()
		if err != nil {
			return Event{}, err
		}
		if raw.Data == "" {
			continue
		}
		if raw.Data == "[DONE]" {
			return Event{}, io.EOF
		}

		var chunk openAIResponse
		if err := json.Unmarshal([]byte(raw.Data), &chunk); err != nil {
			// A chunk that cannot be read ends the stream rather than
			// silently dropping part of the answer.
			return Event{}, io.ErrUnexpectedEOF
		}
		if chunk.Error != nil {
			return Event{}, classifyProviderCode("openai", http.StatusBadGateway, chunk.Error.Code)
		}

		if chunk.Usage.TotalTokens > 0 || chunk.Usage.PromptTokens > 0 {
			return Event{
				Kind: EventUsage,
				Usage: Usage{
					PromptTokens:     chunk.Usage.PromptTokens,
					CompletionTokens: chunk.Usage.CompletionTokens,
					TotalTokens:      chunk.Usage.TotalTokens,
					CachedTokens:     chunk.Usage.PromptTokensDetails.CachedTokens,
				},
			}, nil
		}

		if len(chunk.Choices) == 0 {
			continue
		}
		choice := chunk.Choices[0]

		if len(choice.Delta.ToolCalls) > 0 {
			call := choice.Delta.ToolCalls[0]
			return Event{
				Kind:          EventToolCallDelta,
				ToolCallID:    call.ID,
				Text:          call.Function.Name,
				ToolArguments: json.RawMessage(call.Function.Arguments),
			}, nil
		}

		if choice.Delta.Content != "" {
			return Event{Kind: EventTextDelta, Text: choice.Delta.Content}, nil
		}

		if choice.FinishReason != "" {
			return Event{
				Kind:         EventFinish,
				FinishReason: finishReason(choice.FinishReason),
			}, nil
		}
	}
}

// Close releases the provider connection.
func (s *openAIStream) Close() error {
	if s.closed {
		return nil
	}
	s.closed = true
	return s.reader.close()
}
