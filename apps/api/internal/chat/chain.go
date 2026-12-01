package chat

import (
	"context"
	"fmt"
	"strings"

	"github.com/tab-gl/chyme/apps/api/internal/pricing"
	"github.com/tab-gl/chyme/apps/api/internal/providers"
	"github.com/tab-gl/chyme/apps/api/internal/vault"
)

// Candidate is one model the request may be tried against.
type Candidate struct {
	// Provider is the provider that serves the model.
	Provider string
	// Model is the provider's identifier for the model.
	Model string
	// Label is the credential to present, when the developer named one.
	Label string
	// DisplayName is the human name of the provider.
	DisplayName string
}

// Chain builds the models a request may be tried against, best first.
//
// The named model comes first. Then the models the developer named as
// fallbacks. Then the rest of the catalogue, ordered by tier, so a request
// that failed on one provider can be answered by another without the
// developer having to say so.
func (s *Service) Chain(ctx context.Context, userID string, request Request) ([]Candidate, error) {
	credentials, err := s.connected(ctx, userID)
	if err != nil {
		return nil, err
	}

	chain := make([]Candidate, 0, 8)
	seen := map[string]struct{}{}

	add := func(candidate Candidate) {
		key := candidate.Provider + "/" + candidate.Model
		if _, exists := seen[key]; exists {
			return
		}
		seen[key] = struct{}{}
		chain = append(chain, candidate)
	}

	requested := strings.TrimSpace(request.Model)
	switch {
	case requested == "" || strings.EqualFold(requested, AutoModel):
		// Chyme chooses.
	case strings.Contains(requested, "/"):
		provider, model, _ := strings.Cut(requested, "/")
		provider = strings.TrimSpace(provider)
		model = strings.TrimSpace(model)
		if provider == "" || model == "" {
			return nil, ErrUnknownModel
		}
		add(Candidate{
			Provider:    provider,
			Model:       model,
			DisplayName: s.displayName(provider),
		})
	default:
		resolved, err := s.resolve(ctx, requested, credentials)
		if err != nil {
			return nil, err
		}
		add(resolved)
	}

	for _, fallback := range request.Fallbacks {
		fallback = strings.TrimSpace(fallback)
		if fallback == "" {
			continue
		}
		if strings.Contains(fallback, "/") {
			provider, model, _ := strings.Cut(fallback, "/")
			add(Candidate{
				Provider:    strings.TrimSpace(provider),
				Model:       strings.TrimSpace(model),
				DisplayName: s.displayName(strings.TrimSpace(provider)),
			})
			continue
		}
		resolved, err := s.resolve(ctx, fallback, credentials)
		if err != nil {
			// A fallback that cannot be resolved is skipped rather than
			// failing the whole request.
			continue
		}
		add(resolved)
	}

	for _, entry := range s.Catalog.Chain(s.providerIDs(credentials)) {
		add(Candidate{
			Provider:    entry.Provider,
			Model:       entry.Model,
			DisplayName: s.displayName(entry.Provider),
		})
	}

	if len(chain) == 0 {
		return nil, ErrNoModel
	}
	return chain, nil
}

// resolve finds the provider of a bare model name.
//
// A model that only one provider publishes is used straight away. A model
// several providers publish needs a connected credential to be chosen, and
// when that is still ambiguous the request is refused rather than sent to
// the wrong provider.
func (s *Service) resolve(ctx context.Context, model string, credentials []vault.Credential) (Candidate, error) {
	model = strings.TrimSpace(model)

	providersFound := map[string]struct{}{}
	for _, entry := range s.Catalog.Entries {
		if entry.Model != model || entry.Modality != pricing.ModalityText {
			continue
		}
		providersFound[entry.Provider] = struct{}{}
	}

	if len(providersFound) == 0 {
		return Candidate{}, fmt.Errorf("%w: %q", ErrUnknownModel, model)
	}
	if len(providersFound) == 1 {
		for provider := range providersFound {
			return Candidate{Provider: provider, Model: model, DisplayName: s.displayName(provider)}, nil
		}
	}

	connected := map[string]struct{}{}
	for _, credential := range credentials {
		connected[credential.Provider] = struct{}{}
	}

	var chosen []string
	for provider := range providersFound {
		if _, ok := connected[provider]; ok {
			chosen = append(chosen, provider)
		}
	}
	if len(chosen) == 1 {
		return Candidate{
			Provider:    chosen[0],
			Model:       model,
			DisplayName: s.displayName(chosen[0]),
		}, nil
	}
	if len(chosen) == 0 {
		return Candidate{}, fmt.Errorf("%w: %q", ErrUnknownModel, model)
	}
	return Candidate{}, fmt.Errorf("%w: %q is published by several providers", ErrUnknownModel, model)
}

// connected lists the credentials of the developer.
func (s *Service) connected(ctx context.Context, userID string) ([]vault.Credential, error) {
	if s.Credentials == nil {
		return nil, fmt.Errorf("chyme: no credential store is configured")
	}
	credentials, err := s.Credentials.List(ctx, userID)
	if err != nil {
		return nil, err
	}
	return credentials, nil
}

// providerIDs lists the providers the developer has connected.
func (s *Service) providerIDs(credentials []vault.Credential) []string {
	seen := map[string]struct{}{}
	ids := make([]string, 0, len(credentials))
	for _, credential := range credentials {
		if credential.Provider == "" {
			continue
		}
		if _, exists := seen[credential.Provider]; exists {
			continue
		}
		seen[credential.Provider] = struct{}{}
		ids = append(ids, credential.Provider)
	}
	return ids
}

// displayName returns the human name of a provider.
func (s *Service) displayName(provider string) string {
	if s.Registry == nil {
		return provider
	}
	adapter, ok := s.Registry.Get(provider)
	if !ok {
		return provider
	}
	return adapter.DisplayName()
}

// toolCalls reads the tool calls out of an answer.
func (s *Service) toolCalls(answer *providers.Response) []ToolCall {
	if answer == nil {
		return nil
	}
	calls := make([]ToolCall, 0, len(answer.Content))
	for _, part := range answer.Content {
		if part.Kind != providers.PartToolCall {
			continue
		}
		calls = append(calls, ToolCall{
			ID:        part.ToolCallID,
			Name:      part.Text,
			Arguments: part.ToolArguments,
		})
	}
	return calls
}

// toolCallParts renders the tool calls of an answer as message parts.
func toolCallParts(calls []ToolCall) []providers.Part {
	parts := make([]providers.Part, 0, len(calls))
	for _, call := range calls {
		parts = append(parts, providers.Part{
			Kind:          providers.PartToolCall,
			Text:          call.Name,
			ToolCallID:    call.ID,
			ToolArguments: call.Arguments,
		})
	}
	return parts
}
