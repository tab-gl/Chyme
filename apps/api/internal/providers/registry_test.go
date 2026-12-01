package providers

import "testing"

func TestDefaultRegistryHoldsTheFirstProviders(t *testing.T) {
	registry := DefaultRegistry()

	ids := registry.IDs()
	if len(ids) != 8 {
		t.Fatalf("ids = %v, want eight providers", ids)
	}
	if ids[0] != "openai" || ids[1] != "gemini" {
		t.Errorf("ids = %v, want openai and gemini in that order", ids)
	}
}

func TestRegistryGetReturnsTheAdapter(t *testing.T) {
	registry := DefaultRegistry()

	provider, ok := registry.Get("gemini")
	if !ok {
		t.Fatal("the gemini adapter is missing")
	}
	if provider.DisplayName() != "Google Gemini" {
		t.Errorf("display name = %q, want Google Gemini", provider.DisplayName())
	}

	if _, ok := registry.Get("nope"); ok {
		t.Error("an unknown provider was found")
	}
}

func TestRegistryMustGetReportsAnUnknownProvider(t *testing.T) {
	registry := DefaultRegistry()

	if _, err := registry.MustGet("nope"); err == nil {
		t.Fatal("MustGet() error = nil, want a rejection for an unknown provider")
	}
}

func TestRegistryRefusesADuplicateProvider(t *testing.T) {
	registry := NewRegistry()
	registry.Register(NewOpenAI())

	defer func() {
		if recovered := recover(); recovered == nil {
			t.Error("registering the same provider twice did not fail")
		}
	}()
	registry.Register(NewOpenAI())
}

func TestRegistryRefusesANilProvider(t *testing.T) {
	registry := NewRegistry()

	defer func() {
		if recovered := recover(); recovered == nil {
			t.Error("registering a nil provider did not fail")
		}
	}()
	registry.Register(nil)
}

func TestRegistrySortedIDsIsStable(t *testing.T) {
	registry := DefaultRegistry()

	first := registry.SortedIDs()
	second := registry.SortedIDs()
	if len(first) != len(second) {
		t.Fatalf("the sorted list changed size: %v and %v", first, second)
	}
	for i := range first {
		if first[i] != second[i] {
			t.Errorf("the sorted list changed: %v and %v", first, second)
		}
	}
	want := []string{"anthropic", "cerebras", "gemini", "groq", "huggingface", "mistral", "openai", "openrouter"}
	if len(first) != len(want) {
		t.Fatalf("sorted ids = %v, want %v", first, want)
	}
	for index, id := range want {
		if first[index] != id {
			t.Errorf("sorted ids = %v, want them alphabetically", first)
			break
		}
	}
}

func TestTheRegistryCarriesEveryDocumentedProvider(t *testing.T) {
	registry := DefaultRegistry()

	want := map[string]string{
		"openai":      "https://api.openai.com/v1",
		"gemini":      "https://generativelanguage.googleapis.com",
		"anthropic":   "https://api.anthropic.com",
		"groq":        "https://api.groq.com/openai/v1",
		"mistral":     "https://api.mistral.ai/v1",
		"openrouter":  "https://openrouter.ai/api/v1",
		"cerebras":    "https://api.cerebras.ai/v1",
		"huggingface": "https://router.huggingface.co/v1",
	}

	for id, baseURL := range want {
		adapter, ok := registry.Get(id)
		if !ok {
			t.Errorf("the provider %q is not registered", id)
			continue
		}
		if adapter.BaseURL() != baseURL {
			t.Errorf("the provider %q points at %q, want %q", id, adapter.BaseURL(), baseURL)
		}
	}
}

func TestOpenAICompatibleProvidersUseTheirOwnBaseURL(t *testing.T) {
	adapter := NewOpenAICompatible("groq", "Groq", "https://api.groq.com/openai/v1", AuthBearer, "")

	if adapter.ID() != "groq" {
		t.Errorf("id = %q, want groq", adapter.ID())
	}
	if adapter.DisplayName() != "Groq" {
		t.Errorf("display name = %q, want Groq", adapter.DisplayName())
	}
	if adapter.BaseURL() != "https://api.groq.com/openai/v1" {
		t.Errorf("base url = %q, want the documented Groq endpoint", adapter.BaseURL())
	}
	if adapter.AuthScheme() != AuthBearer {
		t.Errorf("auth scheme = %q, want bearer", adapter.AuthScheme())
	}
}

func TestAdaptersReportTheirAuthenticationScheme(t *testing.T) {
	if NewOpenAI().AuthScheme() != AuthBearer {
		t.Error("the OpenAI adapter does not use a bearer credential")
	}
	if NewGemini().AuthScheme() != AuthHeader {
		t.Error("the Gemini adapter does not use its own header")
	}
}
