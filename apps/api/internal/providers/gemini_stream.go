package providers

import (
	"encoding/json"
	"io"
	"net/http"
)

// geminiStream reads the generateContent event stream.
//
// The provider sends one `data:` line per chunk, each holding a complete
// generateContent response.
type geminiStream struct {
	reader *sseReader
	closed bool
}

// NewStream opens the provider's event stream.
func (g *Gemini) NewStream(resp *http.Response) (Stream, error) {
	if resp == nil || resp.Body == nil {
		return nil, NewError(ErrorProviderError, http.StatusBadGateway, false, g.ID(),
			"The provider returned an empty stream.")
	}
	if resp.StatusCode != http.StatusOK {
		return nil, NewError(ErrorProviderUnavailable, http.StatusBadGateway, true, g.ID(),
			"The provider refused the stream.")
	}
	return &geminiStream{reader: newSSEReader(resp)}, nil
}

// Next returns the next normalized event.
func (s *geminiStream) Next() (Event, error) {
	for {
		raw, err := s.reader.next()
		if err != nil {
			return Event{}, err
		}
		if raw.Data == "" {
			continue
		}

		var chunk geminiResponse
		if err := json.Unmarshal([]byte(raw.Data), &chunk); err != nil {
			return Event{}, io.ErrUnexpectedEOF
		}
		if chunk.Error != nil {
			return Event{}, classifyProviderCode("gemini", http.StatusBadGateway, chunk.Error.Status)
		}

		if chunk.UsageMetadata != nil {
			return Event{
				Kind: EventUsage,
				Usage: Usage{
					PromptTokens:     chunk.UsageMetadata.PromptTokenCount,
					CompletionTokens: chunk.UsageMetadata.CandidatesTokenCount,
					TotalTokens:      chunk.UsageMetadata.TotalTokenCount,
					CachedTokens:     chunk.UsageMetadata.CachedContentTokenCount,
				},
			}, nil
		}

		if len(chunk.Candidates) == 0 {
			continue
		}
		candidate := chunk.Candidates[0]

		if candidate.Content != nil {
			for _, part := range candidate.Content.Parts {
				if part.Text != "" {
					return Event{Kind: EventTextDelta, Text: part.Text}, nil
				}
			}
		}

		if candidate.FinishReason != "" {
			return Event{
				Kind:         EventFinish,
				FinishReason: geminiFinishReason(candidate.FinishReason),
			}, nil
		}
	}
}

// Close releases the provider connection.
func (s *geminiStream) Close() error {
	if s.closed {
		return nil
	}
	s.closed = true
	return s.reader.close()
}
