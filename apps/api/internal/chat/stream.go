package chat

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"

	"github.com/tab-gl/chyme/apps/api/internal/pricing"
	"github.com/tab-gl/chyme/apps/api/internal/providers"
)

// EventKind is the kind of a chat event.
type EventKind string

// The chat event kinds.
const (
	// EventText carries a piece of the answer.
	EventText EventKind = "text"
	// EventToolCall carries a tool the model asked for.
	EventToolCall EventKind = "tool_call"
	// EventUsage carries the token counts.
	EventUsage EventKind = "usage"
	// EventFinish carries the finish reason.
	EventFinish EventKind = "finish"
	// EventError carries a failure.
	EventError EventKind = "error"
)

// Event is one event of a streamed answer.
type Event struct {
	// Kind is the kind of the event.
	Kind EventKind
	// Text is the text of a text event.
	Text string
	// ToolCall is the tool of a tool call event.
	ToolCall *ToolCall
	// Usage is the usage of a usage event.
	Usage providers.Usage
	// FinishReason is the reason of a finish event.
	FinishReason providers.FinishReason
}

// Stream is a streamed answer.
//
// The stream owns the whole conversation: it opens a provider stream, and
// when the model asks for a tool Chyme can run, it runs the tool and asks
// the provider again. A provider that fails before its stream opens moves
// the request on to the next model in the chain.
type Stream struct {
	service *Service
	ctx     context.Context
	cancel  context.CancelFunc

	userID  string
	request Request

	chain    []Candidate
	system   string
	messages []providers.Message
	tools    []providers.Tool

	provider    providers.Stream
	current     Candidate
	haveCurrent bool
	candidate   int
	rounds      int
	closed      bool

	attempts     []Attempt
	usage        providers.Usage
	estimates    []pricing.Estimate
	collected    []ToolCall
	pendingTool  *ToolCall
	toolArgs     strings.Builder
	finishReason providers.FinishReason
}

// Stream opens a streamed answer.
//
// The provider is chosen and the first call is made before the function
// returns, so a request that cannot be served fails immediately rather than
// failing halfway through a stream.
func (s *Service) Stream(ctx context.Context, userID string, request Request) (*Stream, error) {
	if strings.TrimSpace(userID) == "" {
		return nil, fmt.Errorf("chyme: an owner is required")
	}
	if s.Registry == nil {
		return nil, fmt.Errorf("chyme: no provider registry is configured")
	}
	if s.Credentials == nil {
		return nil, fmt.Errorf("chyme: no credential store is configured")
	}

	chain, err := s.Chain(ctx, userID, request)
	if err != nil {
		return nil, err
	}

	system, err := s.systemPrompt(ctx, userID, request)
	if err != nil {
		return nil, err
	}

	streamContext, cancel := context.WithCancel(ctx)
	stream := &Stream{
		service:  s,
		ctx:      streamContext,
		cancel:   cancel,
		userID:   userID,
		request:  request,
		chain:    chain,
		system:   system,
		messages: append([]providers.Message(nil), request.Messages...),
		tools:    request.Tools,
	}

	if err := stream.open(); err != nil {
		cancel()
		return nil, err
	}
	return stream, nil
}

// open asks a provider for a stream, moving on when one fails.
func (s *Stream) open() error {
	for s.candidate < len(s.chain) {
		candidate := s.chain[s.candidate]
		s.candidate++

		stream, err := s.try(candidate)
		if err == nil {
			s.provider = stream
			s.current = candidate
			s.haveCurrent = true
			return nil
		}
		if !isRecoverable(err) {
			return err
		}
	}
	return fmt.Errorf("%w: every model in the chain failed", ErrAllProvidersFailed)
}

// reopen asks the current provider for another stream, after a tool round.
func (s *Stream) reopen() error {
	if !s.haveCurrent {
		return fmt.Errorf("chyme: there is no provider to continue with")
	}
	stream, err := s.try(s.current)
	if err != nil {
		return err
	}
	s.provider = stream
	return nil
}

// try asks one provider for a stream.
func (s *Stream) try(candidate Candidate) (providers.Stream, error) {
	adapter, ok := s.service.Registry.Get(candidate.Provider)
	if !ok {
		s.attempts = append(s.attempts, Attempt{
			Provider: candidate.Provider,
			Model:    candidate.Model,
			Status:   "failed",
			Code:     "provider_unsupported",
			Message:  fmt.Sprintf("The provider %q is not supported.", candidate.Provider),
		})
		return nil, providers.NewError(providers.ErrorProviderUnavailable, 503, true,
			candidate.Provider, fmt.Sprintf("The provider %q is not supported.", candidate.Provider))
	}

	secret, err := s.service.Credentials.SecretFor(s.ctx, s.userID, candidate.Provider, candidate.Label)
	if err != nil {
		s.attempts = append(s.attempts, Attempt{
			Provider: candidate.Provider,
			Model:    candidate.Model,
			Status:   "failed",
			Code:     "credential_missing",
			Message:  fmt.Sprintf("No credential is connected for %s.", candidate.DisplayName),
		})
		return nil, providers.NewError(providers.ErrorAuthenticationFailed, 401, true,
			candidate.Provider, fmt.Sprintf("No credential is connected for %s.", candidate.DisplayName))
	}

	request, err := adapter.NewRequest(s.ctx, &providers.Credential{Value: secret}, providers.Request{
		Model:       candidate.Model,
		Messages:    s.messages,
		System:      s.system,
		Tools:       s.tools,
		Stream:      true,
		Temperature: s.request.Temperature,
		TopP:        s.request.TopP,
		MaxTokens:   s.request.MaxTokens,
		Stop:        s.request.Stop,
	})
	if err != nil {
		s.attempts = append(s.attempts, Attempt{
			Provider: candidate.Provider,
			Model:    candidate.Model,
			Status:   "failed",
			Code:     "request_invalid",
			Message:  "The request could not be built.",
		})
		return nil, err
	}

	response, err := s.service.Registry.Client().Do(request)
	if err != nil {
		s.attempts = append(s.attempts, Attempt{
			Provider: candidate.Provider,
			Model:    candidate.Model,
			Status:   "failed",
			Code:     "provider_unavailable",
			Message:  "The provider could not be reached.",
		})
		return nil, providers.NewError(providers.ErrorProviderUnavailable, 503, true,
			candidate.Provider, "The provider could not be reached.")
	}

	if response.StatusCode != http.StatusOK {
		body, _, _ := providers.ReadBounded(response.Body, 8<<20)
		_ = response.Body.Close()
		normalized := adapter.NormalizeError(response, body)
		s.attempts = append(s.attempts, Attempt{
			Provider: candidate.Provider,
			Model:    candidate.Model,
			Status:   "failed",
			Code:     string(normalized.Code),
			Message:  normalized.Message,
		})
		return nil, normalized
	}

	providerStream, err := adapter.NewStream(response)
	if err != nil {
		_ = response.Body.Close()
		s.attempts = append(s.attempts, Attempt{
			Provider: candidate.Provider,
			Model:    candidate.Model,
			Status:   "failed",
			Code:     "provider_error",
			Message:  "The provider refused the stream.",
		})
		return nil, providers.NewError(providers.ErrorProviderError, 502, true,
			candidate.Provider, "The provider refused the stream.")
	}
	return providerStream, nil
}

// Next returns the next event of the answer.
func (s *Stream) Next() (Event, error) {
	for {
		if s.closed {
			return Event{}, fmt.Errorf("chyme: the stream is closed")
		}

		if s.provider == nil {
			if err := s.reopen(); err != nil {
				s.closed = true
				return Event{}, err
			}
		}

		event, err := s.provider.Next()
		if err != nil {
			if errors.Is(err, io.EOF) {
				return s.finish()
			}
			s.closed = true
			return Event{}, err
		}

		switch event.Kind {
		case providers.EventTextDelta:
			return Event{Kind: EventText, Text: event.Text}, nil
		case providers.EventToolCallDelta:
			call := s.toolDelta(event)
			return Event{Kind: EventToolCall, ToolCall: call}, nil
		case providers.EventUsage:
			s.usage.PromptTokens += event.Usage.PromptTokens
			s.usage.CompletionTokens += event.Usage.CompletionTokens
			s.usage.TotalTokens += event.Usage.TotalTokens
			s.usage.CachedTokens += event.Usage.CachedTokens
			return Event{Kind: EventUsage, Usage: s.usage}, nil
		case providers.EventFinish:
			s.finishReason = event.FinishReason
		case providers.EventError:
			s.closed = true
			return Event{Kind: EventError, Text: "The provider ended the stream with an error."}, nil
		}
	}
}

// toolDelta collects a tool call out of the provider's deltas.
func (s *Stream) toolDelta(event providers.Event) *ToolCall {
	if s.pendingTool == nil || (event.ToolCallID != "" && s.pendingTool.ID != event.ToolCallID) {
		s.pendingTool = &ToolCall{ID: event.ToolCallID, Name: event.Text}
		s.toolArgs.Reset()
	}
	if event.Text != "" && s.pendingTool.Name == "" {
		s.pendingTool.Name = event.Text
	}
	if len(event.ToolArguments) > 0 {
		s.toolArgs.Write(event.ToolArguments)
	}
	call := *s.pendingTool
	call.Arguments = []byte(s.toolArgs.String())
	return &call
}

// finish closes the provider stream and hands back the result of the
// request.
//
// When the model asked for a tool Chyme can run, the tool is run and the
// provider is asked again — as many times as the request allows.
func (s *Stream) finish() (Event, error) {
	if s.provider != nil {
		_ = s.provider.Close()
		s.provider = nil
	}

	if s.pendingTool != nil {
		call := *s.pendingTool
		s.pendingTool = nil
		s.toolArgs.Reset()

		executed, pending := s.service.runTools(s.ctx, s.userID, []ToolCall{call})
		if len(executed) > 0 {
			executedCall := executed[0]
			s.collected = append(s.collected, executedCall)
			s.messages = append(s.messages, providers.Message{
				Role:    providers.RoleAssistant,
				Content: toolCallParts([]ToolCall{executedCall}),
			})
			s.messages = append(s.messages, providers.Message{
				Role: providers.RoleTool,
				Content: []providers.Part{{
					Kind:       providers.PartToolResult,
					ToolCallID: executedCall.ID,
					Text:       executedCall.Result,
				}},
			})

			s.rounds++
			if s.rounds >= s.maxRounds() {
				s.closed = true
				return Event{Kind: EventFinish, FinishReason: providers.FinishToolCall}, nil
			}
			return Event{Kind: EventToolCall, ToolCall: &executedCall}, nil
		}
		if len(pending) > 0 {
			s.closed = true
			return Event{Kind: EventToolCall, ToolCall: &pending[0]}, nil
		}
	}

	s.closed = true
	reason := s.finishReason
	if reason == "" {
		reason = providers.FinishStop
	}
	return Event{Kind: EventFinish, FinishReason: reason}, nil
}

// maxRounds is how many tool rounds the request allows.
func (s *Stream) maxRounds() int {
	rounds := s.request.MaxToolRounds
	if rounds <= 0 {
		rounds = s.service.DefaultMaxToolRounds
	}
	if rounds <= 0 {
		rounds = 1
	}
	return rounds
}

// Close releases the stream.
func (s *Stream) Close() error {
	s.closed = true
	if s.provider != nil {
		err := s.provider.Close()
		s.provider = nil
		s.cancel()
		return err
	}
	s.cancel()
	return nil
}

// Attempts returns the models that were tried.
func (s *Stream) Attempts() []Attempt {
	return s.attempts
}

// Usage returns the combined usage of the stream.
func (s *Stream) Usage() providers.Usage {
	return s.usage
}
