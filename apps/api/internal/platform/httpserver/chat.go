package httpserver

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"time"

	"github.com/tab-gl/chyme/apps/api/internal/auth"
	"github.com/tab-gl/chyme/apps/api/internal/chat"
	"github.com/tab-gl/chyme/apps/api/internal/platform/httpx"
	"github.com/tab-gl/chyme/apps/api/internal/providers"
)

// The chat surface of the Chyme API.
//
// Two doors lead into the same conversation: `/v1/chat/completions` speaks
// the OpenAI protocol and `/v1/messages` speaks the Anthropic one. A
// developer can point either client at Chyme and get the same answer, with
// the same tools, the same skills and the same automatic fallbacks.
//
// Every request needs an Ace ID token. The owner of the request comes from
// the verified identity, never from the body, so one developer's request
// can never spend another developer's key.

// maxRequestBytes bounds the body of a chat request.
const maxRequestBytes = 4 << 20

// handleChatCompletions serves the OpenAI-compatible endpoint.
func (s *Server) handleChatCompletions(w http.ResponseWriter, r *http.Request) {
	principal, ok := auth.PrincipalFrom(r.Context())
	if !ok {
		httpx.WriteError(w, r, http.StatusUnauthorized, "missing_token",
			"This request needs an Ace ID access token.")
		return
	}
	if s.deps.Chat == nil {
		httpx.WriteError(w, r, http.StatusServiceUnavailable, "chat_unavailable",
			"Chyme Chat is not configured.")
		return
	}

	body, err := io.ReadAll(io.LimitReader(r.Body, maxRequestBytes))
	if err != nil {
		httpx.WriteError(w, r, http.StatusBadRequest, "invalid_request",
			"The request body could not be read.")
		return
	}

	request, err := chat.ParseOpenAI(body)
	if err != nil {
		httpx.WriteError(w, r, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}

	if request.Stream {
		s.streamOpenAI(w, r, principal, request)
		return
	}

	response, err := s.deps.Chat.Complete(r.Context(), principal.UserID(), request)
	if err != nil {
		s.writeChatError(w, r, err)
		return
	}

	httpx.WriteJSON(w, http.StatusOK, chat.OpenAIAnswer(response, chatAnswerID(), time.Now()))
}

// handleMessages serves the Anthropic-compatible endpoint.
func (s *Server) handleMessages(w http.ResponseWriter, r *http.Request) {
	principal, ok := auth.PrincipalFrom(r.Context())
	if !ok {
		httpx.WriteError(w, r, http.StatusUnauthorized, "missing_token",
			"This request needs an Ace ID access token.")
		return
	}
	if s.deps.Chat == nil {
		httpx.WriteError(w, r, http.StatusServiceUnavailable, "chat_unavailable",
			"Chyme Chat is not configured.")
		return
	}

	body, err := io.ReadAll(io.LimitReader(r.Body, maxRequestBytes))
	if err != nil {
		httpx.WriteError(w, r, http.StatusBadRequest, "invalid_request",
			"The request body could not be read.")
		return
	}

	request, err := chat.ParseAnthropic(body)
	if err != nil {
		httpx.WriteError(w, r, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}

	if request.Stream {
		s.streamAnthropic(w, r, principal, request)
		return
	}

	response, err := s.deps.Chat.Complete(r.Context(), principal.UserID(), request)
	if err != nil {
		s.writeChatError(w, r, err)
		return
	}

	httpx.WriteJSON(w, http.StatusOK, chat.AnthropicAnswer(response, chatAnswerID(), response.Model))
}

// writeChatError answers a failed chat request.
//
// A provider failure is reported with Chyme's own code and a safe summary.
// The provider's own body never reaches the browser.
func (s *Server) writeChatError(w http.ResponseWriter, r *http.Request, err error) {
	var providerError *providers.Error
	if errors.As(err, &providerError) {
		httpx.WriteError(w, r, providerError.HTTPStatus, string(providerError.Code), providerError.Message)
		return
	}

	switch {
	case errors.Is(err, chat.ErrNoModel), errors.Is(err, chat.ErrUnknownModel):
		httpx.WriteError(w, r, http.StatusBadRequest, "invalid_request", err.Error())
	case errors.Is(err, chat.ErrNoCredential):
		httpx.WriteError(w, r, http.StatusNotFound, "credential_missing", err.Error())
	case errors.Is(err, chat.ErrAllProvidersFailed):
		httpx.WriteError(w, r, http.StatusBadGateway, "all_providers_failed",
			"Every model in the chain failed.")
	default:
		httpx.WriteError(w, r, http.StatusBadGateway, "chat_failed",
			"The request could not be answered.")
	}
}

// streamOpenAI streams an answer in the OpenAI protocol.
func (s *Server) streamOpenAI(w http.ResponseWriter, r *http.Request, principal *auth.Principal,
	request chat.Request) {
	stream, err := s.deps.Chat.Stream(r.Context(), principal.UserID(), request)
	if err != nil {
		s.writeChatError(w, r, err)
		return
	}
	defer func() {
		_ = stream.Close()
	}()

	flusher, ok := w.(http.Flusher)
	if !ok {
		httpx.WriteError(w, r, http.StatusInternalServerError, "stream_unsupported",
			"This server cannot stream an answer.")
		return
	}

	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")
	w.Header().Set("X-Accel-Buffering", "no")
	w.WriteHeader(http.StatusOK)
	flusher.Flush()

	id := chatAnswerID()
	created := time.Now()
	model := ""

	for {
		event, err := stream.Next()
		if err != nil {
			if errors.Is(err, io.EOF) {
				break
			}
			// The stream has already started, so the failure is reported
			// inside the stream rather than as a status code.
			writeSSE(w, "data", map[string]any{
				"error": map[string]any{
					"code":    "stream_failed",
					"message": "The answer ended early.",
				},
			})
			flusher.Flush()
			return
		}

		switch event.Kind {
		case chat.EventText:
			writeSSE(w, "data", chat.OpenAIChunk(id, model, created,
				map[string]any{"content": event.Text}, nil))
			flusher.Flush()
		case chat.EventToolCall:
			if event.ToolCall == nil {
				continue
			}
			arguments := string(event.ToolCall.Arguments)
			if arguments == "" {
				arguments = "{}"
			}
			writeSSE(w, "data", chat.OpenAIChunk(id, model, created, map[string]any{
				"tool_calls": []any{map[string]any{
					"index":    0,
					"id":       event.ToolCall.ID,
					"type":     "function",
					"function": map[string]any{"name": event.ToolCall.Name, "arguments": arguments},
				}},
			}, nil))
			flusher.Flush()
		case chat.EventUsage:
			writeSSE(w, "data", chat.OpenAIChunk(id, model, created, map[string]any{}, nil))
			flusher.Flush()
		case chat.EventFinish:
			reason := string(event.FinishReason)
			writeSSE(w, "data", chat.OpenAIChunk(id, model, created, map[string]any{}, &reason))
			flusher.Flush()
		}
	}

	writeSSE(w, "data", "[DONE]")
	flusher.Flush()
}

// streamAnthropic streams an answer in the Anthropic protocol.
func (s *Server) streamAnthropic(w http.ResponseWriter, r *http.Request, principal *auth.Principal,
	request chat.Request) {
	stream, err := s.deps.Chat.Stream(r.Context(), principal.UserID(), request)
	if err != nil {
		s.writeChatError(w, r, err)
		return
	}
	defer func() {
		_ = stream.Close()
	}()

	flusher, ok := w.(http.Flusher)
	if !ok {
		httpx.WriteError(w, r, http.StatusInternalServerError, "stream_unsupported",
			"This server cannot stream an answer.")
		return
	}

	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")
	w.Header().Set("X-Accel-Buffering", "no")
	w.WriteHeader(http.StatusOK)
	flusher.Flush()

	id := chatAnswerID()
	started := false
	blockIndex := 0

	for {
		event, err := stream.Next()
		if err != nil {
			if errors.Is(err, io.EOF) {
				break
			}
			name, payload := chat.AnthropicEvent("error", map[string]any{
				"type":  "error",
				"error": map[string]any{"type": "stream_failed", "message": "The answer ended early."},
			})
			writeSSE(w, name, payload)
			flusher.Flush()
			return
		}

		switch event.Kind {
		case chat.EventText:
			if !started {
				name, payload := chat.AnthropicStreamStart(id, "", providers.Usage{})
				writeSSE(w, name, payload)
				started = true
			}
			name, payload := chat.AnthropicStreamText(blockIndex, event.Text)
			writeSSE(w, name, payload)
			flusher.Flush()
		case chat.EventToolCall:
			if event.ToolCall == nil {
				continue
			}
			name, payload := chat.AnthropicStreamTool(blockIndex, event.ToolCall.ID,
				event.ToolCall.Name, event.ToolCall.Arguments)
			writeSSE(w, name, payload)
			flusher.Flush()
		case chat.EventFinish:
			if !started {
				name, payload := chat.AnthropicStreamStart(id, "", providers.Usage{})
				writeSSE(w, name, payload)
				started = true
			}
			name, payload := chat.AnthropicStreamEnd(event.FinishReason, stream.Usage())
			writeSSE(w, name, payload)
			name, payload = chat.AnthropicStop()
			writeSSE(w, name, payload)
			flusher.Flush()
		}
	}
}

// writeSSE writes one server-sent event.
func writeSSE(w io.Writer, name string, payload any) {
	encoded, err := json.Marshal(payload)
	if err != nil {
		return
	}
	if name != "" {
		_, _ = fmt.Fprintf(w, "event: %s\n", name)
	}
	_, _ = fmt.Fprintf(w, "data: %s\n\n", encoded)
}

// chatAnswerID builds the identifier of an answer.
func chatAnswerID() string {
	return fmt.Sprintf("chatcmpl-%d", time.Now().UnixNano())
}
