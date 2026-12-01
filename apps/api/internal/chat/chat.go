// Package chat runs a conversation against the providers a developer has
// connected.
//
// It is the part of Chyme that decides what actually happens to a request:
//
//   - which provider answers it, and which model that provider uses;
//   - what happens when that model fails — the request moves on to the next
//     model, and the tokens of every attempt are added together;
//   - which tools the model may call, and what happens to the calls it makes;
//   - which skills frame the conversation.
//
// Everything the browser sends is treated as a suggestion. The owner of the
// credentials comes from the verified Ace ID identity, never from the
// request, so one developer can never spend another developer's key.
package chat

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/tab-gl/chyme/apps/api/internal/pricing"
	"github.com/tab-gl/chyme/apps/api/internal/providers"
	"github.com/tab-gl/chyme/apps/api/internal/vault"
)

// Errors the callers of this package react to.
var (
	// ErrNoModel means the request named no model and none could be chosen.
	ErrNoModel = errors.New("chyme: no model was named and none could be chosen")
	// ErrUnknownModel means the named model is not one Chyme knows.
	ErrUnknownModel = errors.New("chyme: the model is not known")
	// ErrNoCredential means the developer has connected no key for the
	// provider that would answer the request.
	ErrNoCredential = errors.New("chyme: no credential is connected for that provider")
	// ErrAllProvidersFailed means every model in the chain failed.
	ErrAllProvidersFailed = errors.New("chyme: every model in the chain failed")
)

// AutoModel asks Chyme to choose the model.
const AutoModel = "auto"

// Request is a conversation request.
type Request struct {
	// Model is the model to use. It is "provider/model", a bare model name,
	// or "auto" to let Chyme choose.
	Model string
	// Messages is the conversation so far.
	Messages []providers.Message
	// System is the system instruction.
	System string
	// Tools are the tools the model may call.
	Tools []providers.Tool
	// Skills are the skills that frame the conversation.
	Skills []string
	// Stream asks for a streamed answer.
	Stream bool
	// Temperature is the sampling temperature, when set.
	Temperature *float64
	// TopP is the nucleus sampling parameter, when set.
	TopP *float64
	// MaxTokens caps the generated tokens, when set.
	MaxTokens *int
	// Stop are the stop sequences, when set.
	Stop []string
	// Fallbacks are the models to try after the named one, in order.
	Fallbacks []string
	// MaxToolRounds caps how many tool rounds one request may run.
	MaxToolRounds int
}

// Attempt records one model that was tried.
type Attempt struct {
	// Provider is the provider that was tried.
	Provider string `json:"provider"`
	// Model is the model that was tried.
	Model string `json:"model"`
	// Status is "answered" or "failed".
	Status string `json:"status"`
	// Code is the normalized error code of a failure.
	Code string `json:"code,omitempty"`
	// Message explains a failure in Chyme's own words.
	Message string `json:"message,omitempty"`
	// Usage is what the attempt consumed.
	Usage providers.Usage `json:"usage"`
	// Duration is how long the attempt took.
	Duration time.Duration `json:"duration_ms"`
}

// ToolCall is a tool the model asked for.
type ToolCall struct {
	// ID identifies the call.
	ID string `json:"id"`
	// Name is the tool the model asked for.
	Name string `json:"name"`
	// Arguments is the JSON arguments of the call.
	Arguments []byte `json:"arguments"`
	// Result is the outcome of the call, when Chyme ran it.
	Result string `json:"result,omitempty"`
	// Failed is true when the call did not succeed.
	Failed bool `json:"failed,omitempty"`
}

// Response is the answer to a conversation request.
type Response struct {
	// Provider is the provider that answered.
	Provider string `json:"provider"`
	// Model is the model that answered, written the way Chyme names it:
	// "provider/model".
	Model string `json:"model"`
	// ProviderModel is the model's own name at its provider.
	ProviderModel string `json:"provider_model,omitempty"`
	// Content is the answer.
	Content []providers.Part `json:"content"`
	// FinishReason explains why the model stopped.
	FinishReason providers.FinishReason `json:"finish_reason"`
	// Usage is the combined usage of every attempt.
	Usage providers.Usage `json:"usage"`
	// Estimates are the cost estimates of every attempt, added together.
	Estimates []pricing.Estimate `json:"estimates"`
	// Attempts are the models that were tried, in order.
	Attempts []Attempt `json:"attempts"`
	// ToolCalls are the tool calls of the answer.
	ToolCalls []ToolCall `json:"tool_calls,omitempty"`
}

// Text returns the answer as plain text.
func (r *Response) Text() string {
	text := strings.Builder{}
	for _, part := range r.Content {
		if part.Kind == providers.PartText {
			text.WriteString(part.Text)
		}
	}
	return text.String()
}

// CredentialSource holds the credentials of one developer.
type CredentialSource interface {
	// List returns the credentials of one developer.
	List(ctx context.Context, userID string) ([]vault.Credential, error)
	// SecretFor returns the plaintext of a provider credential.
	SecretFor(ctx context.Context, userID, provider, label string) (string, error)
}

// SkillSource holds the skills of one developer.
type SkillSource interface {
	// Skills returns the instructions of the named skills.
	Skills(ctx context.Context, userID string, names []string) ([]string, error)
}

// UsageSink records what a request cost.
//
// The record holds token counts and an estimate. It never holds a prompt, an
// answer or a credential.
type UsageSink interface {
	// Record writes one request's usage.
	Record(ctx context.Context, entry UsageEntry) error
}

// UsageEntry is one recorded request.
type UsageEntry struct {
	// UserID is the owner of the request.
	UserID string
	// Provider is the provider that answered.
	Provider string
	// Model is the model that answered.
	Model string
	// Surface is where the request came from, such as "chat" or "api".
	Surface string
	// Status is "ok" or the normalized error code.
	Status string
	// ErrorCode is the normalized error code of a failure.
	ErrorCode string
	// PromptTokens are the input tokens of every attempt.
	PromptTokens int
	// CompletionTokens are the output tokens of every attempt.
	CompletionTokens int
	// Latency is how long the request took.
	Latency time.Duration
	// EstimatedCost is the estimated cost of the request.
	EstimatedCost float64
}

// Service runs conversation requests.
type Service struct {
	// Registry holds the provider adapters.
	Registry *providers.Registry
	// Credentials holds the developer's provider keys.
	Credentials CredentialSource
	// Skills holds the developer's skills.
	Skills SkillSource
	// ToolSource holds the developer's tools.
	ToolSource ToolSource
	// Catalog holds the published prices behind the estimates.
	Catalog pricing.Catalog
	// Usage records what each request cost.
	Usage UsageSink
	// Clock reads the time, for the estimates.
	Clock func() time.Time
	// DefaultMaxToolRounds caps the tool rounds of a request that does not
	// set its own limit.
	DefaultMaxToolRounds int
	// ToolPolicy says which endpoints Chyme may call for a tool.
	ToolPolicy ToolPolicy
}

// NewService builds the chat service.
func NewService(registry *providers.Registry, credentials CredentialSource, skills SkillSource,
	tools ToolSource, catalog pricing.Catalog, usage UsageSink) *Service {
	return &Service{
		Registry:             registry,
		Credentials:          credentials,
		Skills:               skills,
		ToolSource:           tools,
		Catalog:              catalog,
		Usage:                usage,
		Clock:                func() time.Time { return time.Now() },
		DefaultMaxToolRounds: 4,
	}
}

// now reads the time through the service's clock.
func (s *Service) now() time.Time {
	if s.Clock == nil {
		return time.Now()
	}
	return s.Clock()
}

// Complete runs a conversation request.
//
// The request is tried against the named model first. When that model fails
// with a failure another model could survive — a rate limit, an outage, a
// model that has been retired — the request moves on to the next model in
// the chain. The tokens of every attempt are added together, so the answer
// the developer receives accounts for everything that was spent.
func (s *Service) Complete(ctx context.Context, userID string, request Request) (*Response, error) {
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

	maxRounds := request.MaxToolRounds
	if maxRounds <= 0 {
		maxRounds = s.DefaultMaxToolRounds
	}
	if maxRounds <= 0 {
		maxRounds = 1
	}

	messages := append([]providers.Message(nil), request.Messages...)
	tools := request.Tools

	response := &Response{}
	var lastFailure error

	for round := 0; round < maxRounds; round++ {
		answered, attempts, err := s.attempt(ctx, userID, chain, providers.Request{
			Model:       chain[0].Model,
			Messages:    messages,
			System:      system,
			Tools:       tools,
			Stream:      request.Stream,
			Temperature: request.Temperature,
			TopP:        request.TopP,
			MaxTokens:   request.MaxTokens,
			Stop:        request.Stop,
		})
		response.Attempts = append(response.Attempts, attempts...)

		if err != nil {
			lastFailure = err
			// A failure that another model cannot survive ends the
			// request: the developer has to fix it.
			if !isRecoverable(err) {
				return nil, err
			}
			continue
		}
		lastFailure = nil

		response.Provider = answered.Provider
		response.Model = answered.Model
		response.Content = answered.Content
		response.FinishReason = answered.FinishReason
		response.Usage = answered.Usage
		response.Estimates = answered.Estimates
		response.ToolCalls = answered.ToolCalls

		// The model may have asked for tools. A tool Chyme can run is run
		// here; a tool the client runs is handed back with the answer.
		executed, pending := s.runTools(ctx, userID, answered.ToolCalls)
		if len(executed) > 0 {
			response.ToolCalls = executed
			messages = append(messages, providers.Message{
				Role:    providers.RoleAssistant,
				Content: toolCallParts(answered.ToolCalls),
			})
			for _, call := range executed {
				messages = append(messages, providers.Message{
					Role: providers.RoleTool,
					Content: []providers.Part{{
						Kind:       providers.PartToolResult,
						ToolCallID: call.ID,
						Text:       call.Result,
					}},
				})
			}
			continue
		}
		if len(pending) > 0 {
			response.ToolCalls = pending
			response.FinishReason = providers.FinishToolCall
		}

		s.record(ctx, userID, response, request, 0)
		return response, nil
	}

	if lastFailure != nil {
		s.record(ctx, userID, response, request, 0)
		return nil, lastFailure
	}
	return response, nil
}

// attempt tries every model in the chain until one answers.
//
// It returns the answer of the model that succeeded, together with the
// attempts that led there.
func (s *Service) attempt(ctx context.Context, userID string, chain []Candidate,
	request providers.Request) (*Response, []Attempt, error) {
	attempts := make([]Attempt, 0, len(chain))
	combined := providers.Usage{}
	estimates := make([]pricing.Estimate, 0, len(chain))

	for _, candidate := range chain {
		adapter, ok := s.Registry.Get(candidate.Provider)
		if !ok {
			attempts = append(attempts, Attempt{
				Provider: candidate.Provider,
				Model:    candidate.Model,
				Status:   "failed",
				Code:     "provider_unsupported",
				Message:  fmt.Sprintf("The provider %q is not supported.", candidate.Provider),
			})
			continue
		}

		secret, err := s.Credentials.SecretFor(ctx, userID, candidate.Provider, candidate.Label)
		if err != nil {
			if errors.Is(err, vault.ErrNotFound) {
				attempts = append(attempts, Attempt{
					Provider: candidate.Provider,
					Model:    candidate.Model,
					Status:   "failed",
					Code:     "credential_missing",
					Message:  fmt.Sprintf("No credential is connected for %s.", candidate.DisplayName),
				})
				continue
			}
			return nil, attempts, err
		}

		started := s.now()
		request.Model = candidate.Model
		answered, attempt, err := s.call(ctx, adapter, &providers.Credential{Value: secret}, request)
		attempt.Duration = s.now().Sub(started)
		attempt.Provider = candidate.Provider
		attempt.Model = candidate.Model
		attempts = append(attempts, attempt)

		combined.PromptTokens += attempt.Usage.PromptTokens
		combined.CompletionTokens += attempt.Usage.CompletionTokens
		combined.CachedTokens += attempt.Usage.CachedTokens
		combined.TotalTokens += attempt.Usage.TotalTokens

		if err != nil {
			if !isRecoverable(err) {
				return nil, attempts, err
			}
			continue
		}

		answer := &Response{
			Provider:      candidate.Provider,
			Model:         candidate.Provider + "/" + candidate.Model,
			ProviderModel: answered.Model,
			Content:       answered.Content,
			FinishReason:  answered.FinishReason,
			Usage:         combined,
		}
		if estimate, ok := s.Catalog.Estimate(candidate.Provider, candidate.Model,
			pricing.Usage{
				PromptTokens:       attempt.Usage.PromptTokens,
				CompletionTokens:   attempt.Usage.CompletionTokens,
				CachedPromptTokens: attempt.Usage.CachedTokens,
			}, s.now()); ok {
			estimates = append(estimates, estimate)
			answer.Estimates = estimates
		}
		for _, pending := range s.toolCalls(answered) {
			answer.ToolCalls = append(answer.ToolCalls, pending)
		}
		return answer, attempts, nil
	}

	return nil, attempts, fmt.Errorf("%w: every model in the chain failed", ErrAllProvidersFailed)
}

// call runs one provider request and records what it cost.
func (s *Service) call(ctx context.Context, adapter providers.Provider, credential *providers.Credential,
	request providers.Request) (*providers.Response, Attempt, error) {
	attempt := Attempt{Status: "answered"}

	httpRequest, err := adapter.NewRequest(ctx, credential, request)
	if err != nil {
		attempt.Status = "failed"
		attempt.Code = "request_invalid"
		attempt.Message = "The request could not be built."
		return nil, attempt, err
	}

	client := s.Registry.Client()
	response, err := client.Do(httpRequest)
	if err != nil {
		attempt.Status = "failed"
		attempt.Code = "provider_unavailable"
		attempt.Message = "The provider could not be reached."
		return nil, attempt, providers.NewError(providers.ErrorProviderUnavailable,
			503, true, adapter.ID(), "The provider could not be reached.")
	}
	defer func() {
		if response.Body != nil {
			_ = response.Body.Close()
		}
	}()

	body, truncated, err := providers.ReadBounded(response.Body, 8<<20)
	if err != nil {
		attempt.Status = "failed"
		attempt.Code = "provider_unavailable"
		attempt.Message = "The provider response could not be read."
		return nil, attempt, providers.NewError(providers.ErrorProviderUnavailable,
			503, true, adapter.ID(), "The provider response could not be read.")
	}
	if truncated {
		attempt.Status = "failed"
		attempt.Code = "provider_error"
		attempt.Message = "The provider response was too large."
		return nil, attempt, providers.NewError(providers.ErrorProviderError,
			502, false, adapter.ID(), "The provider response was too large.")
	}

	if response.StatusCode != http.StatusOK {
		normalized := adapter.NormalizeError(response, body)
		attempt.Status = "failed"
		attempt.Code = string(normalized.Code)
		attempt.Message = normalized.Message
		// A failed request can still have cost tokens, and the provider
		// sometimes says how many. They are counted, so the developer
		// sees the whole cost of the request.
		if reporter, ok := adapter.(providers.UsageReporter); ok {
			attempt.Usage = reporter.ErrorUsage(body)
		}
		return nil, attempt, normalized
	}

	parsed, err := adapter.ParseResponse(response, body)
	if err != nil {
		attempt.Status = "failed"
		attempt.Code = "provider_error"
		attempt.Message = "The provider returned an answer Chyme could not read."
		return nil, attempt, err
	}

	attempt.Usage = parsed.Usage
	return parsed, attempt, nil
}

// systemPrompt builds the instruction that frames the conversation.
//
// The skills the developer selected are added to the system instruction, so
// a skill is nothing more than a named block of guidance.
func (s *Service) systemPrompt(ctx context.Context, userID string, request Request) (string, error) {
	parts := make([]string, 0, 2)
	if strings.TrimSpace(request.System) != "" {
		parts = append(parts, strings.TrimSpace(request.System))
	}

	if len(request.Skills) > 0 && s.Skills != nil {
		instructions, err := s.Skills.Skills(ctx, userID, request.Skills)
		if err != nil {
			return "", err
		}
		for _, instruction := range instructions {
			if strings.TrimSpace(instruction) != "" {
				parts = append(parts, strings.TrimSpace(instruction))
			}
		}
	}

	return strings.Join(parts, "\n\n"), nil
}

// record writes the usage of a request.
func (s *Service) record(ctx context.Context, userID string, response *Response, request Request, latency time.Duration) {
	if s.Usage == nil || response == nil {
		return
	}

	cost := 0.0
	for _, estimate := range response.Estimates {
		cost += estimate.TotalCost
	}

	entry := UsageEntry{
		UserID:           userID,
		Provider:         response.Provider,
		Model:            response.Model,
		Surface:          "chat",
		Status:           "ok",
		PromptTokens:     response.Usage.PromptTokens,
		CompletionTokens: response.Usage.CompletionTokens,
		Latency:          latency,
		EstimatedCost:    cost,
	}
	if response.FinishReason == providers.FinishError {
		entry.Status = "failed"
	}
	_ = s.Usage.Record(ctx, entry)
}

// isRecoverable reports whether a failure is one another model could
// survive.
//
// A rate limit, an outage and a retired model all recover by trying a
// different model. A rejected request and a wrong key do not: the developer
// has to fix them, and trying other models would only waste their quota.
func isRecoverable(err error) bool {
	if err == nil {
		return false
	}
	var providerError *providers.Error
	if errors.As(err, &providerError) {
		return providerError.Retryable || providerError.Code == providers.ErrorModelNotFound
	}
	return errors.Is(err, ErrAllProvidersFailed)
}
