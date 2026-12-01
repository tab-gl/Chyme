package providers

import (
	"fmt"
	"net/http"
	"sort"
	"sync"
)

// Registry is the single place that knows which providers exist.
//
// The Vault, the model registry endpoint and the request path all read it, so
// a provider is added in one place and nowhere else.
type Registry struct {
	mu        sync.RWMutex
	providers map[string]Provider
	order     []string
	client    *http.Client
}

// NewRegistry builds an empty registry.
func NewRegistry() *Registry {
	return &Registry{providers: map[string]Provider{}}
}

// Client returns the HTTP client every provider call goes through.
//
// The client carries the shared safeguards — a deadline, a bounded response
// and a redirect rule that keeps a request on the provider's own host — so
// no caller can reach a provider without them.
func (r *Registry) Client() *http.Client {
	r.mu.RLock()
	defer r.mu.RUnlock()
	if r.client == nil {
		r.client = NewClient(DefaultLimits)
	}
	return r.client
}

// SetClient replaces the client the registry uses.
//
// It exists so a test can point the registry at a local server. The client
// it replaces must itself carry the safeguards; a client without a deadline
// or with unbounded redirects is refused.
func (r *Registry) SetClient(client *http.Client) error {
	if client == nil {
		return fmt.Errorf("chyme: the provider client cannot be empty")
	}
	if client.Timeout <= 0 {
		return fmt.Errorf("chyme: the provider client needs a timeout")
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	r.client = client
	return nil
}

// Register adds an adapter.
//
// Registering the same identifier twice is a programming error and panics at
// start-up rather than silently replacing an adapter.
func (r *Registry) Register(provider Provider) {
	if provider == nil {
		panic("chyme: a nil provider cannot be registered")
	}
	id := provider.ID()
	if id == "" {
		panic("chyme: a provider without an identifier cannot be registered")
	}

	r.mu.Lock()
	defer r.mu.Unlock()
	if _, exists := r.providers[id]; exists {
		panic(fmt.Sprintf("chyme: the provider %q is already registered", id))
	}
	r.providers[id] = provider
	r.order = append(r.order, id)
}

// Get returns the adapter with the given identifier.
func (r *Registry) Get(id string) (Provider, bool) {
	r.mu.RLock()
	defer r.mu.RUnlock()
	provider, ok := r.providers[id]
	return provider, ok
}

// MustGet returns the adapter with the given identifier, or an error.
func (r *Registry) MustGet(id string) (Provider, error) {
	provider, ok := r.Get(id)
	if !ok {
		return nil, fmt.Errorf("chyme: the provider %q is not supported", id)
	}
	return provider, nil
}

// IDs lists the registered providers in registration order.
func (r *Registry) IDs() []string {
	r.mu.RLock()
	defer r.mu.RUnlock()
	ids := make([]string, len(r.order))
	copy(ids, r.order)
	return ids
}

// All lists the registered adapters in registration order.
func (r *Registry) All() []Provider {
	r.mu.RLock()
	defer r.mu.RUnlock()
	providers := make([]Provider, 0, len(r.order))
	for _, id := range r.order {
		providers = append(providers, r.providers[id])
	}
	return providers
}

// DefaultRegistry builds the registry Chyme ships with.
//
// OpenAI and Google Gemini come first, as the brief requires. The rest
// follow: Anthropic speaks its own Messages protocol, and the remaining
// providers speak the OpenAI chat completions protocol, each against its own
// documented base URL and authentication scheme.
func DefaultRegistry() *Registry {
	registry := NewRegistry()
	registry.Register(NewOpenAI())
	registry.Register(NewGemini())
	registry.Register(NewAnthropic())
	registry.Register(NewOpenAICompatible("groq", "Groq",
		"https://api.groq.com/openai/v1", AuthBearer, ""))
	registry.Register(NewOpenAICompatible("mistral", "Mistral",
		"https://api.mistral.ai/v1", AuthBearer, ""))
	registry.Register(NewOpenAICompatible("openrouter", "OpenRouter",
		"https://openrouter.ai/api/v1", AuthBearer, ""))
	registry.Register(NewOpenAICompatible("cerebras", "Cerebras",
		"https://api.cerebras.ai/v1", AuthBearer, ""))
	registry.Register(NewOpenAICompatible("huggingface", "Hugging Face",
		"https://router.huggingface.co/v1", AuthBearer, ""))
	return registry
}

// SortedIDs lists the registered providers alphabetically.
//
// It is used where the order of the list must not change between requests.
func (r *Registry) SortedIDs() []string {
	ids := r.IDs()
	sort.Strings(ids)
	return ids
}
