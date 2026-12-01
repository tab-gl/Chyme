// Package pricing holds the provider price list Chyme uses for its cost
// estimates.
//
// The prices come from the providers' own pricing pages. Every entry records
// where it was read and when, so a developer can check it, and so a price
// that has changed is visible as a change rather than as a silent difference.
//
// Nothing here is a bill. Chyme multiplies published prices by the tokens a
// request used and calls the result an estimate; the provider decides what is
// actually charged.
package pricing

import (
	"math"
	"sort"
	"time"
)

// Tier names the quality class of a model.
//
// The tier is what Chyme uses when it has to pick a model on its own: the
// frontier models answer hardest questions, the balanced ones answer most
// questions, and the fast ones answer quickly.
type Tier string

// The model tiers Chyme knows.
const (
	// TierFrontier is the provider's strongest model.
	TierFrontier Tier = "frontier"
	// TierBalanced is the provider's everyday model.
	TierBalanced Tier = "balanced"
	// TierFast is the provider's quickest model.
	TierFast Tier = "fast"
	// TierSpecialist is a model built for one kind of work.
	TierSpecialist Tier = "specialist"
)

// Modality names the kind of content a price applies to.
type Modality string

// The modalities Chyme prices.
const (
	// ModalityText is text input and output.
	ModalityText Modality = "text"
	// ModalityImage is image input and output.
	ModalityImage Modality = "image"
	// ModalityAudio is audio input and output.
	ModalityAudio Modality = "audio"
)

// Entry is one published price.
type Entry struct {
	// Provider is the provider that published the price.
	Provider string `json:"provider"`
	// Model is the provider's identifier for the model.
	Model string `json:"model"`
	// Modality is the content the price applies to.
	Modality Modality `json:"modality"`
	// InputPerMillion is the price of a million input tokens, in USD.
	InputPerMillion float64 `json:"input_per_million_usd"`
	// OutputPerMillion is the price of a million output tokens, in USD.
	OutputPerMillion float64 `json:"output_per_million_usd"`
	// CachedInputPerMillion is the price of a million cached input tokens.
	// It is zero when the provider does not publish one.
	CachedInputPerMillion float64 `json:"cached_input_per_million_usd,omitempty"`
	// Currency is the currency of the prices.
	Currency string `json:"currency"`
	// SourceURL is the page the price was read from.
	SourceURL string `json:"source_url"`
	// VerifiedAt is when the price was read from that page.
	VerifiedAt time.Time `json:"verified_at"`
	// From is when the price starts applying.
	From time.Time `json:"from"`
	// Until is when the price stops applying. It is nil when the provider
	// has announced no end to this price.
	Until *time.Time `json:"until,omitempty"`
	// Note records what the provider published alongside the price.
	Note string `json:"note,omitempty"`
	// Tier is the quality class of the model, which drives the order
	// Chyme picks models in when it has to choose on its own.
	Tier Tier `json:"tier,omitempty"`
}

// AppliesAt reports whether the entry is the published price at a moment.
func (e Entry) AppliesAt(at time.Time) bool {
	if at.Before(e.From) {
		return false
	}
	if e.Until != nil && !at.Before(*e.Until) {
		return false
	}
	return true
}

// Usage counts the tokens a request consumed.
type Usage struct {
	// PromptTokens are the input tokens.
	PromptTokens int `json:"prompt_tokens"`
	// CompletionTokens are the output tokens.
	CompletionTokens int `json:"completion_tokens"`
	// CachedPromptTokens are the input tokens served from a cache.
	CachedPromptTokens int `json:"cached_prompt_tokens,omitempty"`
}

// Estimate is the computed cost of a request.
//
// It is always an estimate: it multiplies published prices by token counts,
// and it never claims to be what the provider charged.
type Estimate struct {
	// Provider is the provider the estimate is for.
	Provider string `json:"provider"`
	// Model is the model the estimate is for.
	Model string `json:"model"`
	// Currency is the currency of the estimate.
	Currency string `json:"currency"`
	// InputCost is the estimated cost of the input.
	InputCost float64 `json:"input_cost"`
	// OutputCost is the estimated cost of the output.
	OutputCost float64 `json:"output_cost"`
	// TotalCost is the estimated total.
	TotalCost float64 `json:"total_cost"`
	// SourceURL is the page the price was read from.
	SourceURL string `json:"source_url"`
	// VerifiedAt is when the price was read.
	VerifiedAt time.Time `json:"verified_at"`
	// IsEstimate is always true. It is in the payload on purpose, so a
	// computed figure can never be read as an actual bill.
	IsEstimate bool `json:"is_estimate"`
	// Note repeats what the provider published with the price.
	Note string `json:"note,omitempty"`
}

// Catalog is a versioned set of published prices.
type Catalog struct {
	// Version identifies the catalog revision.
	Version string `json:"version"`
	// VerifiedAt is when the whole catalog was read.
	VerifiedAt time.Time `json:"verified_at"`
	// Entries are the published prices.
	Entries []Entry `json:"entries"`
}

// Lookup returns the price for a provider, a model and a modality at a
// moment.
//
// The modality "text" is the default, because a text model is priced per
// text token.
func (c Catalog) Lookup(provider, model string, modality Modality, at time.Time) (Entry, bool) {
	if modality == "" {
		modality = ModalityText
	}
	for _, entry := range c.Entries {
		if entry.Provider != provider || entry.Model != model || entry.Modality != modality {
			continue
		}
		if entry.AppliesAt(at) {
			return entry, true
		}
	}
	return Entry{}, false
}

// Estimate computes the estimated cost of a request.
//
// The second return value is false when the provider does not publish a
// price for the model, in which case Chyme reports no cost at all rather
// than guessing one.
func (c Catalog) Estimate(provider, model string, usage Usage, at time.Time) (Estimate, bool) {
	entry, ok := c.Lookup(provider, model, ModalityText, at)
	if !ok {
		return Estimate{}, false
	}

	promptTokens := usage.PromptTokens - usage.CachedPromptTokens
	if promptTokens < 0 {
		promptTokens = 0
	}

	inputCost := float64(promptTokens) / 1_000_000 * entry.InputPerMillion
	cachedCost := float64(usage.CachedPromptTokens) / 1_000_000 * entry.CachedInputPerMillion
	outputCost := float64(usage.CompletionTokens) / 1_000_000 * entry.OutputPerMillion

	return Estimate{
		Provider:   entry.Provider,
		Model:      entry.Model,
		Currency:   entry.Currency,
		InputCost:  round6(inputCost + cachedCost),
		OutputCost: round6(outputCost),
		TotalCost:  round6(inputCost + cachedCost + outputCost),
		SourceURL:  entry.SourceURL,
		VerifiedAt: entry.VerifiedAt,
		IsEstimate: true,
		Note:       entry.Note,
	}, true
}

// Current returns the prices that are in force at a moment.
//
// A provider announces a new price before the old one ends, so the same
// model can carry several published prices. The registry shows the price
// that applies today — one entry per provider, model and modality — and
// leaves the announced ones to the catalog.
func (c Catalog) Current(at time.Time) []Entry {
	type priceKey struct {
		provider string
		model    string
		modality Modality
	}

	chosen := map[priceKey]Entry{}
	for _, entry := range c.Entries {
		if !entry.AppliesAt(at) {
			continue
		}
		key := priceKey{entry.Provider, entry.Model, entry.Modality}
		if existing, ok := chosen[key]; !ok || entry.From.After(existing.From) {
			chosen[key] = entry
		}
	}

	entries := make([]Entry, 0, len(chosen))
	seen := map[priceKey]struct{}{}
	for _, entry := range c.Entries {
		key := priceKey{entry.Provider, entry.Model, entry.Modality}
		current, ok := chosen[key]
		if !ok {
			continue
		}
		if _, done := seen[key]; done {
			continue
		}
		seen[key] = struct{}{}
		entries = append(entries, current)
	}

	return entries
}

// Chain lists the models Chyme may fall back to, best first.
//
// Only the given providers are listed, and only the text models: a chat
// request needs a model that answers in text. Only the prices in force are
// listed, so a model appears once however many prices it has. The order is
// the tier first — frontier before balanced before fast — then the cheaper
// model first, and then the name, so the order never changes between
// requests.
func (c Catalog) Chain(providers []string) []Entry {
	return c.ChainAt(providers, time.Now())
}

// ChainAt lists the models Chyme may fall back to at a moment, best first.
func (c Catalog) ChainAt(providers []string, at time.Time) []Entry {
	allowed := map[string]struct{}{}
	for _, provider := range providers {
		allowed[provider] = struct{}{}
	}

	entries := make([]Entry, 0, len(c.Entries))
	for _, entry := range c.Current(at) {
		if entry.Modality != ModalityText {
			continue
		}
		if _, ok := allowed[entry.Provider]; !ok {
			continue
		}
		entries = append(entries, entry)
	}

	sort.SliceStable(entries, func(first, second int) bool {
		left, right := entries[first], entries[second]
		if tierOrder(left.Tier) != tierOrder(right.Tier) {
			return tierOrder(left.Tier) < tierOrder(right.Tier)
		}
		if left.InputPerMillion != right.InputPerMillion {
			return left.InputPerMillion < right.InputPerMillion
		}
		return left.Model < right.Model
	})

	return entries
}

// tierOrder ranks the tiers, best first.
func tierOrder(tier Tier) int {
	switch tier {
	case TierFrontier:
		return 0
	case TierBalanced:
		return 1
	case TierFast:
		return 2
	case TierSpecialist:
		return 3
	default:
		return 4
	}
}

// Models lists the models the catalog knows, for a provider or for all.
func (c Catalog) Models(provider string) []string {
	seen := map[string]struct{}{}
	models := make([]string, 0, len(c.Entries))
	for _, entry := range c.Entries {
		if provider != "" && entry.Provider != provider {
			continue
		}
		if _, ok := seen[entry.Model]; ok {
			continue
		}
		seen[entry.Model] = struct{}{}
		models = append(models, entry.Model)
	}
	return models
}

// round6 rounds a currency amount to six decimals, which is the precision of
// the estimated_cost column.
func round6(value float64) float64 {
	return math.Round(value*1_000_000) / 1_000_000
}
