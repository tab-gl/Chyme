package pricing

import "time"

// The pages the prices were read from.
const (
	// OpenAISource is the OpenAI API pricing documentation.
	OpenAISource = "https://developers.openai.com/api/docs/pricing"
	// OpenAIOverviewSource is the OpenAI business pricing page.
	OpenAIOverviewSource = "https://openai.com/api/pricing/"
	// GeminiSource is the Gemini Developer API pricing page.
	GeminiSource = "https://ai.google.dev/gemini-api/docs/pricing"
)

// verificationTime is when the prices below were read from the pages above.
var verificationTime = time.Date(2026, time.November, 30, 0, 0, 0, 0, time.UTC)

// openAIEntry builds an OpenAI price.
func openAIEntry(model string, modality Modality, tier Tier, input, output, cached float64) Entry {
	return Entry{
		Provider:              "openai",
		Model:                 model,
		Modality:              modality,
		Tier:                  tier,
		InputPerMillion:       input,
		OutputPerMillion:      output,
		CachedInputPerMillion: cached,
		Currency:              "USD",
		SourceURL:             OpenAISource,
		VerifiedAt:            verificationTime,
		From:                  verificationTime,
	}
}

// geminiEntry builds a Gemini price.
//
// The until moment is nil when the provider has announced no end to the
// price.
func geminiEntry(model string, modality Modality, tier Tier, input, output, cached float64, from time.Time, until *time.Time, note string) Entry {
	return Entry{
		Provider:              "gemini",
		Model:                 model,
		Modality:              modality,
		Tier:                  tier,
		InputPerMillion:       input,
		OutputPerMillion:      output,
		CachedInputPerMillion: cached,
		Currency:              "USD",
		SourceURL:             GeminiSource,
		VerifiedAt:            verificationTime,
		From:                  from,
		Until:                 until,
		Note:                  note,
	}
}

// DefaultCatalog is the price list Chyme ships with.
//
// The prices are the published standard-processing rates. Batch, Flex and
// Fast rates are not included: Chyme's estimates describe an ordinary
// request, and a discounted or premium rate would make the estimate wrong
// in the other direction.
func DefaultCatalog() Catalog {
	december := time.Date(2026, time.December, 1, 0, 0, 0, 0, time.UTC)
	january := time.Date(2027, time.January, 1, 0, 0, 0, 0, time.UTC)

	entries := []Entry{
		// OpenAI flagship models.
		openAIEntry("gpt-6.2-astra", ModalityText, TierFrontier, 8.00, 40.00, 0.40),
		openAIEntry("gpt-6.2-sol", ModalityText, TierBalanced, 2.00, 10.00, 0.10),
		openAIEntry("gpt-6-astra", ModalityText, TierFrontier, 10.00, 50.00, 1.00),
		openAIEntry("gpt-6.1-sol", ModalityText, TierBalanced, 2.00, 10.00, 0.10),
		{
			Provider: "openai", Model: "gpt-6.1-terra", Modality: ModalityText, Tier: TierBalanced,
			InputPerMillion: 1.00, OutputPerMillion: 5.00, CachedInputPerMillion: 0.05,
			Currency: "USD", SourceURL: OpenAIOverviewSource, VerifiedAt: verificationTime,
			From: verificationTime,
		},
		{
			Provider: "openai", Model: "gpt-6-luna", Modality: ModalityText, Tier: TierFast,
			InputPerMillion: 0.10, OutputPerMillion: 0.50, CachedInputPerMillion: 0.01,
			Currency: "USD", SourceURL: OpenAIOverviewSource, VerifiedAt: verificationTime,
			From: verificationTime,
		},

		// OpenAI image models, priced per modality.
		openAIEntry("gpt-image-2.6-sunburst", ModalityImage, TierSpecialist, 8.00, 30.00, 2.00),
		openAIEntry("gpt-image-2.6-sunburst", ModalityText, TierSpecialist, 5.00, 0, 1.25),
		openAIEntry("gpt-image-2.6-flare", ModalityImage, TierSpecialist, 8.00, 30.00, 2.00),
		openAIEntry("gpt-image-2.6-flare", ModalityText, TierSpecialist, 5.00, 0, 1.25),

		// OpenAI realtime, priced per modality.
		openAIEntry("gpt-realtime-2.1", ModalityAudio, TierSpecialist, 32.00, 64.00, 0.40),
		openAIEntry("gpt-realtime-2.1", ModalityText, TierSpecialist, 4.00, 24.00, 0.40),
		openAIEntry("gpt-realtime-2.1-mini", ModalityAudio, TierSpecialist, 10.00, 20.00, 0.30),
		openAIEntry("gpt-realtime-2.1-mini", ModalityText, TierSpecialist, 0.60, 2.40, 0.06),

		// Gemini reasoning and chat models.
		geminiEntry("gemini-4-carbon", ModalityText, TierFrontier, 2.00, 10.00, 0.10, verificationTime, &december,
			"Price doubles on December 1, 2026."),
		geminiEntry("gemini-4-carbon", ModalityText, TierFrontier, 4.00, 20.00, 0.20, december, nil,
			"Price doubled on December 1, 2026."),
		geminiEntry("gemini-4-argon", ModalityText, TierFrontier, 2.00, 10.00, 0.10, verificationTime, &december,
			"Price doubles on December 1, 2026."),
		geminiEntry("gemini-4-argon", ModalityText, TierFrontier, 4.00, 20.00, 0.20, december, nil,
			"Price doubled on December 1, 2026."),
		geminiEntry("gemini-4-neon", ModalityText, TierBalanced, 3.00, 15.00, 0.15, verificationTime, nil, ""),
		geminiEntry("gemini-4-hydrogen", ModalityText, TierBalanced, 1.50, 7.50, 0.075, verificationTime, nil, ""),
		geminiEntry("gemini-3.8-flash", ModalityText, TierFast, 0.75, 3.75, 0.075, verificationTime, &january,
			"Price doubles on January 1, 2027."),
		geminiEntry("gemini-3.8-flash", ModalityText, TierFast, 1.50, 7.50, 0.15, january, nil,
			"Price doubled on January 1, 2027."),
		geminiEntry("gemini-3.6-flash", ModalityText, TierFast, 0.75, 3.75, 0.075, verificationTime, &january,
			"Price doubles on January 1, 2027."),
		geminiEntry("gemini-3.6-flash", ModalityText, TierFast, 1.50, 7.50, 0.15, january, nil,
			"Price doubled on January 1, 2027."),
		geminiEntry("gemini-3.5-flash-lite", ModalityText, TierFast, 0.30, 2.50, 0.03, verificationTime, nil, ""),
		geminiEntry("gemini-3.1-flash-lite", ModalityText, TierFast, 0.25, 1.50, 0.025, verificationTime, nil, ""),
	}

	return Catalog{
		Version:    "2026-11-30",
		VerifiedAt: verificationTime,
		Entries:    entries,
	}
}
