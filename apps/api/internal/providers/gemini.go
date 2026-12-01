package providers

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
)

// Gemini is the adapter for the Google Gemini API.
//
// The wire format follows the official Gemini documentation: the
// `models/{model}:generateContent` and `models/{model}:streamGenerateContent`
// endpoints, the `x-goog-api-key` credential header and the
// `candidates`/`usageMetadata` response shape. The base URL is a constant of
// the adapter.
type Gemini struct {
	// endpoint is the Gemini API root. It is empty by default, and only
	// code inside this package may change it: a caller can never choose
	// where Chyme connects. The field is deliberately unexported, so
	// arbitrary forwarding is not reachable from outside the package.
	endpoint string
	// Limits bound one provider call.
	Limits Limits
}

// NewGemini builds the Gemini adapter.
func NewGemini() *Gemini {
	return &Gemini{Limits: DefaultLimits}
}

// ID returns the provider identifier.
func (g *Gemini) ID() string { return "gemini" }

// DisplayName returns the human name.
func (g *Gemini) DisplayName() string { return "Google Gemini" }

// AuthScheme returns the authentication scheme.
func (g *Gemini) AuthScheme() AuthScheme { return AuthHeader }

// BaseURL returns the API root.
func (g *Gemini) BaseURL() string {
	if g.endpoint == "" {
		return "https://generativelanguage.googleapis.com"
	}
	return strings.TrimRight(g.endpoint, "/")
}

// apiVersion is the Gemini API version Chyme speaks.
const apiVersion = "v1beta"

// limits returns the adapter's limits.
func (g *Gemini) limits() Limits {
	if g.Limits.RequestTimeout <= 0 {
		return DefaultLimits
	}
	return g.Limits
}

// geminiPart is one part of a content block.
type geminiPart struct {
	Text string `json:"text,omitempty"`
}

// geminiContent is a content block.
type geminiContent struct {
	Role  string       `json:"role,omitempty"`
	Parts []geminiPart `json:"parts"`
}

// geminiRequest is the generateContent request body.
type geminiRequest struct {
	Contents          []geminiContent `json:"contents"`
	SystemInstruction *geminiContent  `json:"systemInstruction,omitempty"`
	GenerationConfig  *geminiConfig   `json:"generationConfig,omitempty"`
}

// geminiConfig is the generation configuration.
type geminiConfig struct {
	Temperature     *float64 `json:"temperature,omitempty"`
	TopP            *float64 `json:"topP,omitempty"`
	MaxOutputTokens *int     `json:"maxOutputTokens,omitempty"`
	StopSequences   []string `json:"stopSequences,omitempty"`
}

// geminiResponse is the generateContent response body.
type geminiResponse struct {
	Candidates []struct {
		Content      *geminiContent `json:"content"`
		FinishReason string         `json:"finishReason"`
		Index        int            `json:"index"`
	} `json:"candidates"`
	UsageMetadata *struct {
		PromptTokenCount        int `json:"promptTokenCount"`
		CandidatesTokenCount    int `json:"candidatesTokenCount"`
		TotalTokenCount         int `json:"totalTokenCount"`
		CachedContentTokenCount int `json:"cachedContentTokenCount"`
	} `json:"usageMetadata"`
	ModelVersion   string `json:"modelVersion"`
	PromptFeedback *struct {
		BlockReason string `json:"blockReason"`
	} `json:"promptFeedback"`
	Error *struct {
		Code    int    `json:"code"`
		Message string `json:"message"`
		Status  string `json:"status"`
	} `json:"error"`
}

// NewRequest translates a Chyme request into a generateContent request.
func (g *Gemini) NewRequest(ctx context.Context, cred *Credential, req Request) (*http.Request, error) {
	if cred == nil || strings.TrimSpace(cred.Value) == "" {
		return nil, fmt.Errorf("chyme: the Gemini credential is missing")
	}
	model := strings.TrimSpace(req.Model)
	if model == "" {
		return nil, fmt.Errorf("chyme: a model is required")
	}

	body, err := g.buildBody(req)
	if err != nil {
		return nil, err
	}

	// The model name reaches the provider's path, so it is escaped. A model
	// name cannot walk out of the provider's own API root.
	path := fmt.Sprintf("%s/models/%s:generateContent", apiVersion, url.PathEscape(model))
	if req.Stream {
		path = fmt.Sprintf("%s/models/%s:streamGenerateContent", apiVersion, url.PathEscape(model))
	}

	endpoint, err := ResolveEndpoint(g.BaseURL(), path)
	if err != nil {
		return nil, err
	}
	if req.Stream {
		endpoint += "?alt=sse"
	}

	httpRequest, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(body))
	if err != nil {
		return nil, fmt.Errorf("chyme: the provider request could not be created: %w", err)
	}
	httpRequest.Header.Set("Content-Type", "application/json")
	httpRequest.Header.Set("Accept", "application/json")
	if req.Stream {
		httpRequest.Header.Set("Accept", "text/event-stream")
	}
	httpRequest.Header.Set("x-goog-api-key", cred.Value)

	return httpRequest, nil
}

// buildBody renders the generateContent request body.
func (g *Gemini) buildBody(req Request) ([]byte, error) {
	payload := geminiRequest{}

	if strings.TrimSpace(req.System) != "" {
		payload.SystemInstruction = &geminiContent{
			Role:  "system",
			Parts: []geminiPart{{Text: req.System}},
		}
	}

	for _, message := range req.Messages {
		parts := make([]geminiPart, 0, len(message.Content))
		for _, part := range message.Content {
			switch part.Kind {
			case PartText:
				parts = append(parts, geminiPart{Text: part.Text})
			case PartToolResult:
				parts = append(parts, geminiPart{Text: part.Text})
			case PartImage, PartAudio, PartToolCall:
				// The provider's own multimodal format is added when the
				// model supports it.
			}
		}
		if len(parts) == 0 {
			continue
		}
		payload.Contents = append(payload.Contents, geminiContent{
			Role:  geminiRole(message.Role),
			Parts: parts,
		})
	}

	config := geminiConfig{
		Temperature:     req.Temperature,
		TopP:            req.TopP,
		MaxOutputTokens: req.MaxTokens,
		StopSequences:   req.Stop,
	}
	if config.Temperature != nil || config.TopP != nil || config.MaxOutputTokens != nil || len(config.StopSequences) > 0 {
		payload.GenerationConfig = &config
	}

	body, err := json.Marshal(payload)
	if err != nil {
		return nil, fmt.Errorf("chyme: the provider request could not be encoded: %w", err)
	}
	return body, nil
}

// geminiRole maps a Chyme role onto the provider's role names.
func geminiRole(role Role) string {
	switch role {
	case RoleAssistant:
		return "model"
	case RoleSystem:
		return "user"
	default:
		return "user"
	}
}

// ListModels lists the models the credential can reach.
func (g *Gemini) ListModels(ctx context.Context, client *http.Client, cred *Credential) ([]Model, error) {
	if cred == nil || strings.TrimSpace(cred.Value) == "" {
		return nil, fmt.Errorf("chyme: the Gemini credential is missing")
	}

	endpoint, err := ResolveEndpoint(g.BaseURL(), fmt.Sprintf("%s/models", apiVersion))
	if err != nil {
		return nil, err
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return nil, fmt.Errorf("chyme: the provider request could not be created: %w", err)
	}
	request.Header.Set("Accept", "application/json")
	request.Header.Set("x-goog-api-key", cred.Value)

	response, err := client.Do(request)
	if err != nil {
		return nil, NewError(ErrorProviderUnavailable, http.StatusServiceUnavailable, true, g.ID(),
			"The provider could not be reached.")
	}
	defer func() {
		_, _ = io.Copy(io.Discard, io.LimitReader(response.Body, g.limits().MaxResponseBytes))
		_ = response.Body.Close()
	}()

	body, err := io.ReadAll(io.LimitReader(response.Body, g.limits().MaxResponseBytes))
	if err != nil {
		return nil, NewError(ErrorProviderUnavailable, http.StatusServiceUnavailable, true, g.ID(),
			"The provider response could not be read.")
	}
	if response.StatusCode != http.StatusOK {
		return nil, g.NormalizeError(response, body)
	}

	var payload struct {
		Models []struct {
			Name                       string   `json:"name"`
			DisplayName                string   `json:"displayName"`
			InputTokenLimit            int      `json:"inputTokenLimit"`
			OutputTokenLimit           int      `json:"outputTokenLimit"`
			SupportedGenerationMethods []string `json:"supportedGenerationMethods"`
		} `json:"models"`
	}
	if err := json.Unmarshal(body, &payload); err != nil {
		return nil, NewError(ErrorProviderError, http.StatusBadGateway, false, g.ID(),
			"The provider returned an unreadable model list.")
	}

	models := make([]Model, 0, len(payload.Models))
	for _, entry := range payload.Models {
		id := strings.TrimPrefix(entry.Name, "models/")
		if id == "" {
			continue
		}
		models = append(models, Model{
			ID:            id,
			DisplayName:   entry.DisplayName,
			Provider:      g.ID(),
			ContextWindow: entry.InputTokenLimit,
			Capabilities:  geminiCapabilities(entry.SupportedGenerationMethods),
		})
	}
	return models, nil
}

// geminiCapabilities turns the provider's generation methods into the
// capability names Chyme uses.
func geminiCapabilities(methods []string) []string {
	capabilities := make([]string, 0, len(methods))
	for _, method := range methods {
		switch method {
		case "generateContent":
			capabilities = append(capabilities, "chat")
		case "streamGenerateContent":
			capabilities = append(capabilities, "streaming")
		case "countTokens":
			capabilities = append(capabilities, "count_tokens")
		case "embedContent":
			capabilities = append(capabilities, "embeddings")
		}
	}
	return capabilities
}

// ParseResponse normalizes a generateContent response.
func (g *Gemini) ParseResponse(resp *http.Response, body []byte) (*Response, error) {
	var payload geminiResponse
	if err := json.Unmarshal(body, &payload); err != nil {
		return nil, NewError(ErrorProviderError, http.StatusBadGateway, false, g.ID(),
			"The provider returned an unreadable response.")
	}
	if payload.Error != nil {
		return nil, classifyProviderCode(g.ID(), http.StatusBadGateway, payload.Error.Status)
	}
	if payload.PromptFeedback != nil && payload.PromptFeedback.BlockReason != "" {
		return nil, NewError(ErrorInvalidRequest, http.StatusBadRequest, false, g.ID(),
			"The provider blocked this request.")
	}
	if len(payload.Candidates) == 0 {
		return nil, NewError(ErrorProviderError, http.StatusBadGateway, false, g.ID(),
			"The provider returned no answer.")
	}

	candidate := payload.Candidates[0]
	content := make([]Part, 0, 1)
	if candidate.Content != nil {
		for _, part := range candidate.Content.Parts {
			if part.Text == "" {
				continue
			}
			content = append(content, Part{Kind: PartText, Text: part.Text})
		}
	}

	response := &Response{
		Model:        payload.ModelVersion,
		Content:      content,
		FinishReason: geminiFinishReason(candidate.FinishReason),
		Raw:          body,
	}
	if payload.UsageMetadata != nil {
		response.Usage = Usage{
			PromptTokens:     payload.UsageMetadata.PromptTokenCount,
			CompletionTokens: payload.UsageMetadata.CandidatesTokenCount,
			TotalTokens:      payload.UsageMetadata.TotalTokenCount,
			CachedTokens:     payload.UsageMetadata.CachedContentTokenCount,
		}
	}
	return response, nil
}

// geminiFinishReason maps the provider's finish reason onto Chyme's
// vocabulary.
func geminiFinishReason(reason string) FinishReason {
	switch reason {
	case "STOP":
		return FinishStop
	case "MAX_TOKENS":
		return FinishLength
	case "SAFETY", "RECITATION", "BLOCKLIST", "PROHIBITED_CONTENT", "SPII":
		return FinishContentFilter
	case "":
		return FinishUnknown
	default:
		return FinishUnknown
	}
}

// ErrorUsage reads the token counts out of a failed response.
func (g *Gemini) ErrorUsage(body []byte) Usage {
	var payload struct {
		UsageMetadata struct {
			PromptTokenCount     int `json:"promptTokenCount"`
			CandidatesTokenCount int `json:"candidatesTokenCount"`
			TotalTokenCount      int `json:"totalTokenCount"`
		} `json:"usageMetadata"`
	}
	if err := json.Unmarshal(body, &payload); err != nil {
		return Usage{}
	}
	return Usage{
		PromptTokens:     payload.UsageMetadata.PromptTokenCount,
		CompletionTokens: payload.UsageMetadata.CandidatesTokenCount,
		TotalTokens:      payload.UsageMetadata.TotalTokenCount,
	}
}

// NormalizeError maps a Gemini failure onto Chyme's error shape.
func (g *Gemini) NormalizeError(resp *http.Response, body []byte) *Error {
	status := http.StatusBadGateway
	if resp != nil {
		status = resp.StatusCode
	}

	var payload geminiResponse
	if err := json.Unmarshal(body, &payload); err == nil && payload.Error != nil {
		return classifyProviderCode(g.ID(), status, payload.Error.Status)
	}
	return statusError(g.ID(), status)
}
