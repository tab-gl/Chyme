package pricing

import (
	"encoding/json"
	"testing"
	"time"
)

func TestDefaultCatalogCarriesTheProvenance(t *testing.T) {
	catalog := DefaultCatalog()

	if catalog.Version == "" {
		t.Error("the catalog has no version")
	}
	if catalog.VerifiedAt.IsZero() {
		t.Error("the catalog has no verification time")
	}
	if len(catalog.Entries) == 0 {
		t.Fatal("the catalog is empty")
	}
	for _, entry := range catalog.Entries {
		if entry.SourceURL == "" {
			t.Errorf("%s/%s has no source URL", entry.Provider, entry.Model)
		}
		if entry.VerifiedAt.IsZero() {
			t.Errorf("%s/%s has no verification time", entry.Provider, entry.Model)
		}
		if entry.Currency != "USD" {
			t.Errorf("%s/%s currency = %q, want USD", entry.Provider, entry.Model, entry.Currency)
		}
	}
}

func TestLookupPrefersThePriceThatApplies(t *testing.T) {
	catalog := DefaultCatalog()

	before := time.Date(2026, time.November, 30, 12, 0, 0, 0, time.UTC)
	after := time.Date(2026, time.December, 15, 12, 0, 0, 0, time.UTC)

	old, ok := catalog.Lookup("gemini", "gemini-4-carbon", ModalityText, before)
	if !ok {
		t.Fatal("the price was not found before the change")
	}
	if old.InputPerMillion != 2.00 {
		t.Errorf("input price = %v, want 2.00", old.InputPerMillion)
	}

	new, ok := catalog.Lookup("gemini", "gemini-4-carbon", ModalityText, after)
	if !ok {
		t.Fatal("the price was not found after the change")
	}
	if new.InputPerMillion != 4.00 {
		t.Errorf("input price = %v, want 4.00", new.InputPerMillion)
	}
	if new.OutputPerMillion != 20.00 {
		t.Errorf("output price = %v, want 20.00", new.OutputPerMillion)
	}
	if new.Note == "" {
		t.Error("the new price carries no note about the change")
	}
}

func TestLookupFindsAnUnknownModel(t *testing.T) {
	catalog := DefaultCatalog()

	if _, ok := catalog.Lookup("openai", "gpt-does-not-exist", ModalityText, time.Now()); ok {
		t.Error("an unknown model was found")
	}
	if _, ok := catalog.Lookup("nope", "gpt-6.2-astra", ModalityText, time.Now()); ok {
		t.Error("an unknown provider was found")
	}
}

func TestLookupIsCaseSensitiveOnTheModality(t *testing.T) {
	catalog := DefaultCatalog()

	entry, ok := catalog.Lookup("openai", "gpt-image-2.6-flare", ModalityImage, time.Now())
	if !ok {
		t.Fatal("the image price was not found")
	}
	if entry.OutputPerMillion != 30.00 {
		t.Errorf("output price = %v, want 30.00", entry.OutputPerMillion)
	}
}

func TestEstimateComputesTheCost(t *testing.T) {
	catalog := DefaultCatalog()
	at := time.Date(2026, time.November, 30, 12, 0, 0, 0, time.UTC)

	estimate, ok := catalog.Estimate("openai", "gpt-6.2-astra", Usage{
		PromptTokens:     1_000_000,
		CompletionTokens: 1_000_000,
	}, at)
	if !ok {
		t.Fatal("the estimate was not computed")
	}
	if estimate.InputCost != 8.00 {
		t.Errorf("input cost = %v, want 8.00", estimate.InputCost)
	}
	if estimate.OutputCost != 40.00 {
		t.Errorf("output cost = %v, want 40.00", estimate.OutputCost)
	}
	if estimate.TotalCost != 48.00 {
		t.Errorf("total cost = %v, want 48.00", estimate.TotalCost)
	}
	if !estimate.IsEstimate {
		t.Error("the estimate is not labelled as an estimate")
	}
	if estimate.SourceURL == "" {
		t.Error("the estimate carries no source URL")
	}
}

func TestEstimateUsesTheCachedPrice(t *testing.T) {
	catalog := DefaultCatalog()
	at := time.Date(2026, time.November, 30, 12, 0, 0, 0, time.UTC)

	estimate, ok := catalog.Estimate("openai", "gpt-6.2-astra", Usage{
		PromptTokens:       1_000_000,
		CachedPromptTokens: 1_000_000,
	}, at)
	if !ok {
		t.Fatal("the estimate was not computed")
	}
	if estimate.InputCost != 0.40 {
		t.Errorf("input cost = %v, want the cached price 0.40", estimate.InputCost)
	}
}

func TestEstimateCountsTheUncachedPromptTokens(t *testing.T) {
	catalog := DefaultCatalog()
	at := time.Date(2026, time.November, 30, 12, 0, 0, 0, time.UTC)

	estimate, ok := catalog.Estimate("openai", "gpt-6.2-astra", Usage{
		PromptTokens:       1_000_000,
		CachedPromptTokens: 400_000,
	}, at)
	if !ok {
		t.Fatal("the estimate was not computed")
	}
	// 600,000 uncached tokens at $8.00 and 400,000 cached tokens at $0.40.
	want := 600_000.0/1_000_000*8.00 + 400_000.0/1_000_000*0.40
	if estimate.InputCost != round6(want) {
		t.Errorf("input cost = %v, want %v", estimate.InputCost, round6(want))
	}
}

func TestEstimateReportsNothingForAnUnknownModel(t *testing.T) {
	catalog := DefaultCatalog()

	estimate, ok := catalog.Estimate("openai", "gpt-does-not-exist", Usage{PromptTokens: 10}, time.Now())
	if ok {
		t.Error("an estimate was computed for an unknown model")
	}
	if estimate.TotalCost != 0 {
		t.Errorf("total cost = %v, want zero", estimate.TotalCost)
	}
}

func TestModelsListsTheKnownModels(t *testing.T) {
	catalog := DefaultCatalog()

	models := catalog.Models("openai")
	if len(models) == 0 {
		t.Fatal("no OpenAI models are listed")
	}
	for _, model := range models {
		if model == "" {
			t.Error("an empty model name is listed")
		}
	}
	if len(catalog.Models("gemini")) == 0 {
		t.Error("no Gemini models are listed")
	}
}

func TestEntryJSONOmitsAnUnannouncedEnd(t *testing.T) {
	catalog := DefaultCatalog()

	encoded, err := json.Marshal(catalog.Entries[0])
	if err != nil {
		t.Fatalf("encode entry: %v", err)
	}
	var payload map[string]any
	if err := json.Unmarshal(encoded, &payload); err != nil {
		t.Fatalf("decode entry: %v", err)
	}
	if _, ok := payload["until"]; ok {
		t.Error("the entry carries a zero end timestamp")
	}
	if payload["source_url"] == "" {
		t.Error("the entry carries no source URL")
	}
}

func TestCurrentListsThePriceThatIsInForce(t *testing.T) {
	catalog := DefaultCatalog()

	before := time.Date(2026, time.November, 30, 12, 0, 0, 0, time.UTC)
	after := time.Date(2026, time.December, 15, 12, 0, 0, 0, time.UTC)

	for _, at := range []time.Time{before, after} {
		entries := catalog.Current(at)
		if len(entries) == 0 {
			t.Fatalf("no prices are in force at %s", at)
		}

		seen := map[string]struct{}{}
		for _, entry := range entries {
			key := entry.Provider + "/" + entry.Model + "/" + string(entry.Modality)
			if _, duplicate := seen[key]; duplicate {
				t.Errorf("%s is listed twice at %s", key, at)
			}
			seen[key] = struct{}{}

			if !entry.AppliesAt(at) {
				t.Errorf("%s does not apply at %s", key, at)
			}
		}
	}
}

func TestCurrentPicksTheAnnouncedPriceOnceItStarts(t *testing.T) {
	catalog := DefaultCatalog()

	before := time.Date(2026, time.November, 30, 12, 0, 0, 0, time.UTC)
	after := time.Date(2026, time.December, 15, 12, 0, 0, 0, time.UTC)

	old, ok := catalog.Lookup("gemini", "gemini-4-carbon", ModalityText, before)
	if !ok {
		t.Fatal("the price was not found before the change")
	}
	new, ok := catalog.Lookup("gemini", "gemini-4-carbon", ModalityText, after)
	if !ok {
		t.Fatal("the price was not found after the change")
	}

	found := map[float64]bool{}
	for _, entry := range catalog.Current(after) {
		if entry.Provider == "gemini" && entry.Model == "gemini-4-carbon" {
			found[entry.InputPerMillion] = true
		}
	}
	if !found[new.InputPerMillion] {
		t.Errorf("the price in force after the change (%v) is not listed", new.InputPerMillion)
	}
	if found[old.InputPerMillion] {
		t.Errorf("the price that ended (%v) is still listed", old.InputPerMillion)
	}
}

func TestChainListsAModelOnce(t *testing.T) {
	catalog := DefaultCatalog()

	at := time.Date(2026, time.December, 15, 12, 0, 0, 0, time.UTC)
	chain := catalog.ChainAt([]string{"gemini"}, at)
	if len(chain) == 0 {
		t.Fatal("no Gemini models are listed")
	}

	seen := map[string]struct{}{}
	for _, entry := range chain {
		key := entry.Provider + "/" + entry.Model
		if _, duplicate := seen[key]; duplicate {
			t.Errorf("%s is listed twice in the chain", key)
		}
		seen[key] = struct{}{}
	}
}
