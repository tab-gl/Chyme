package store

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

// The tables of Chyme Chat: the tools a model may call and the skills that
// frame a conversation.
//
// Every query carries the owner. A row belonging to another developer is
// not returned, so one developer can never read or run another's tools.

// Tool is a tool a developer has defined.
type Tool struct {
	// ID is the Chyme identifier of the tool.
	ID string `json:"id"`
	// Name is the name the model uses to call the tool.
	Name string `json:"name"`
	// Description tells the model what the tool does.
	Description string `json:"description"`
	// Parameters is the JSON schema of the tool's arguments.
	Parameters json.RawMessage `json:"parameters"`
	// Execution is "http" or "client".
	Execution string `json:"execution"`
	// Endpoint is where the tool runs, when Chyme runs it.
	Endpoint string `json:"endpoint,omitempty"`
	// Method is the HTTP method of the endpoint.
	Method string `json:"method"`
	// CreatedAt is when the tool was stored.
	CreatedAt time.Time `json:"created_at"`
	// UpdatedAt is when the tool was last changed.
	UpdatedAt time.Time `json:"updated_at"`
}

// Skill is a named block of guidance.
type Skill struct {
	// ID is the Chyme identifier of the skill.
	ID string `json:"id"`
	// Name is the name the developer chose.
	Name string `json:"name"`
	// Description tells the developer what the skill does.
	Description string `json:"description"`
	// Instructions are the words the skill adds to the conversation.
	Instructions string `json:"instructions"`
	// CreatedAt is when the skill was stored.
	CreatedAt time.Time `json:"created_at"`
	// UpdatedAt is when the skill was last changed.
	UpdatedAt time.Time `json:"updated_at"`
}

// The columns of a tool row.
const toolColumns = "id,user_id,name,description,parameters,execution,endpoint,method,created_at,updated_at"

// The columns of a skill row.
const skillColumns = "id,user_id,name,description,instructions,created_at,updated_at"

// ListTools returns the tools of one user.
func (s *Supabase) ListTools(ctx context.Context, userID string) ([]Tool, error) {
	if strings.TrimSpace(userID) == "" {
		return nil, fmt.Errorf("chyme: an owner is required")
	}
	query := url.Values{}
	query.Set("user_id", "eq."+userID)
	query.Set("select", toolColumns)
	query.Set("order", "created_at.asc")

	rows, err := s.request(ctx, http.MethodGet, "/rest/v1/tools?"+query.Encode(), nil, nil)
	if err != nil {
		return nil, err
	}

	tools := make([]Tool, 0, len(rows))
	for _, row := range rows {
		tool, err := parseTool(row)
		if err != nil {
			return nil, err
		}
		tools = append(tools, *tool)
	}
	return tools, nil
}

// ToolByName returns one tool of one user.
func (s *Supabase) ToolByName(ctx context.Context, userID, name string) (*Tool, error) {
	if strings.TrimSpace(userID) == "" || strings.TrimSpace(name) == "" {
		return nil, ErrNotFound
	}
	query := url.Values{}
	query.Set("user_id", "eq."+userID)
	query.Set("name", "eq."+name)
	query.Set("select", toolColumns)
	query.Set("limit", "1")

	rows, err := s.request(ctx, http.MethodGet, "/rest/v1/tools?"+query.Encode(), nil, nil)
	if err != nil {
		return nil, err
	}
	if len(rows) == 0 {
		return nil, ErrNotFound
	}
	return parseTool(rows[0])
}

// InsertTool stores a tool of one user.
func (s *Supabase) InsertTool(ctx context.Context, userID string, tool Tool) (*Tool, error) {
	if strings.TrimSpace(userID) == "" {
		return nil, fmt.Errorf("chyme: an owner is required")
	}
	parameters := tool.Parameters
	if len(parameters) == 0 {
		parameters = json.RawMessage("{}")
	}
	row := map[string]any{
		"user_id":     userID,
		"name":        tool.Name,
		"description": tool.Description,
		"parameters":  parameters,
		"execution":   tool.Execution,
		"method":      tool.Method,
		"updated_at":  time.Now().UTC().Format(time.RFC3339Nano),
	}
	if tool.Endpoint != "" {
		row["endpoint"] = tool.Endpoint
	}

	body, err := json.Marshal(row)
	if err != nil {
		return nil, fmt.Errorf("chyme: the tool payload could not be encoded: %w", err)
	}

	rows, err := s.request(ctx, http.MethodPost, "/rest/v1/tools?on_conflict=user_id,name",
		map[string]string{"Prefer": "resolution=ignore-duplicates,return=representation"}, body)
	if err != nil {
		return nil, err
	}
	if len(rows) == 0 {
		return nil, fmt.Errorf("%w: the tool was not stored", ErrUnavailable)
	}
	return parseTool(rows[0])
}

// DeleteTool removes one tool of one user.
func (s *Supabase) DeleteTool(ctx context.Context, userID, id string) error {
	if strings.TrimSpace(userID) == "" || strings.TrimSpace(id) == "" {
		return ErrNotFound
	}
	query := url.Values{}
	query.Set("user_id", "eq."+userID)
	query.Set("id", "eq."+id)

	_, err := s.request(ctx, http.MethodDelete, "/rest/v1/tools?"+query.Encode(), nil, nil)
	return err
}

// ListSkills returns the skills of one user.
func (s *Supabase) ListSkills(ctx context.Context, userID string) ([]Skill, error) {
	if strings.TrimSpace(userID) == "" {
		return nil, fmt.Errorf("chyme: an owner is required")
	}
	query := url.Values{}
	query.Set("user_id", "eq."+userID)
	query.Set("select", skillColumns)
	query.Set("order", "created_at.asc")

	rows, err := s.request(ctx, http.MethodGet, "/rest/v1/skills?"+query.Encode(), nil, nil)
	if err != nil {
		return nil, err
	}

	skills := make([]Skill, 0, len(rows))
	for _, row := range rows {
		skill, err := parseSkill(row)
		if err != nil {
			return nil, err
		}
		skills = append(skills, *skill)
	}
	return skills, nil
}

// SkillByName returns one skill of one user.
func (s *Supabase) SkillByName(ctx context.Context, userID, name string) (*Skill, error) {
	if strings.TrimSpace(userID) == "" || strings.TrimSpace(name) == "" {
		return nil, ErrNotFound
	}
	query := url.Values{}
	query.Set("user_id", "eq."+userID)
	query.Set("name", "eq."+name)
	query.Set("select", skillColumns)
	query.Set("limit", "1")

	rows, err := s.request(ctx, http.MethodGet, "/rest/v1/skills?"+query.Encode(), nil, nil)
	if err != nil {
		return nil, err
	}
	if len(rows) == 0 {
		return nil, ErrNotFound
	}
	return parseSkill(rows[0])
}

// InsertSkill stores a skill of one user.
func (s *Supabase) InsertSkill(ctx context.Context, userID string, skill Skill) (*Skill, error) {
	if strings.TrimSpace(userID) == "" {
		return nil, fmt.Errorf("chyme: an owner is required")
	}
	row := map[string]any{
		"user_id":      userID,
		"name":         skill.Name,
		"description":  skill.Description,
		"instructions": skill.Instructions,
		"updated_at":   time.Now().UTC().Format(time.RFC3339Nano),
	}

	body, err := json.Marshal(row)
	if err != nil {
		return nil, fmt.Errorf("chyme: the skill payload could not be encoded: %w", err)
	}

	rows, err := s.request(ctx, http.MethodPost, "/rest/v1/skills?on_conflict=user_id,name",
		map[string]string{"Prefer": "resolution=ignore-duplicates,return=representation"}, body)
	if err != nil {
		return nil, err
	}
	if len(rows) == 0 {
		return nil, fmt.Errorf("%w: the skill was not stored", ErrUnavailable)
	}
	return parseSkill(rows[0])
}

// DeleteSkill removes one skill of one user.
func (s *Supabase) DeleteSkill(ctx context.Context, userID, id string) error {
	if strings.TrimSpace(userID) == "" || strings.TrimSpace(id) == "" {
		return ErrNotFound
	}
	query := url.Values{}
	query.Set("user_id", "eq."+userID)
	query.Set("id", "eq."+id)

	_, err := s.request(ctx, http.MethodDelete, "/rest/v1/skills?"+query.Encode(), nil, nil)
	return err
}

// RequestLog is one recorded request.
type RequestLog struct {
	// ID is the Chyme identifier of the record.
	ID string `json:"id"`
	// Provider is the provider that answered.
	Provider string `json:"provider"`
	// Model is the model that answered.
	Model string `json:"model"`
	// Surface is where the request came from.
	Surface string `json:"surface"`
	// Status is "ok" or the normalized error code.
	Status string `json:"status"`
	// ErrorCode is the normalized error code of a failure.
	ErrorCode string `json:"error_code,omitempty"`
	// PromptTokens are the input tokens of the request.
	PromptTokens int `json:"prompt_tokens"`
	// CompletionTokens are the output tokens of the request.
	CompletionTokens int `json:"completion_tokens"`
	// LatencyMS is how long the request took.
	LatencyMS int `json:"latency_ms"`
	// EstimatedCost is the estimated cost of the request.
	EstimatedCost float64 `json:"estimated_cost"`
	// CreatedAt is when the request happened.
	CreatedAt time.Time `json:"created_at"`
}

// RecordRequestLog writes one request's usage.
func (s *Supabase) RecordRequestLog(ctx context.Context, userID string, entry RequestLog) error {
	if strings.TrimSpace(userID) == "" {
		return fmt.Errorf("chyme: an owner is required")
	}
	row := map[string]any{
		"user_id":           userID,
		"provider":          entry.Provider,
		"model":             entry.Model,
		"surface":           entry.Surface,
		"status":            entry.Status,
		"error_code":        entry.ErrorCode,
		"prompt_tokens":     entry.PromptTokens,
		"completion_tokens": entry.CompletionTokens,
		"latency_ms":        entry.LatencyMS,
		"estimated_cost":    entry.EstimatedCost,
	}

	body, err := json.Marshal(row)
	if err != nil {
		return fmt.Errorf("chyme: the request log could not be encoded: %w", err)
	}

	_, err = s.request(ctx, http.MethodPost, "/rest/v1/request_logs", nil, body)
	return err
}

// UsageSummary is the usage of one developer over a period.
type UsageSummary struct {
	// Requests is the number of requests.
	Requests int `json:"requests"`
	// Failed is the number of failed requests.
	Failed int `json:"failed"`
	// PromptTokens are the input tokens of the period.
	PromptTokens int `json:"prompt_tokens"`
	// CompletionTokens are the output tokens of the period.
	CompletionTokens int `json:"completion_tokens"`
	// EstimatedCost is the estimated cost of the period.
	EstimatedCost float64 `json:"estimated_cost"`
	// AverageLatencyMS is the mean latency of the period.
	AverageLatencyMS int `json:"average_latency_ms"`
	// ByProvider holds the per-provider counts.
	ByProvider map[string]ProviderUsage `json:"by_provider"`
	// ByModel holds the per-model counts.
	ByModel map[string]ModelUsage `json:"by_model"`
}

// ProviderUsage is the usage of one provider.
type ProviderUsage struct {
	// Requests is the number of requests.
	Requests int `json:"requests"`
	// PromptTokens are the input tokens.
	PromptTokens int `json:"prompt_tokens"`
	// CompletionTokens are the output tokens.
	CompletionTokens int `json:"completion_tokens"`
	// EstimatedCost is the estimated cost.
	EstimatedCost float64 `json:"estimated_cost"`
}

// ModelUsage is the usage of one model.
type ModelUsage struct {
	// Provider is the provider of the model.
	Provider string `json:"provider"`
	// Requests is the number of requests.
	Requests int `json:"requests"`
	// PromptTokens are the input tokens.
	PromptTokens int `json:"prompt_tokens"`
	// CompletionTokens are the output tokens.
	CompletionTokens int `json:"completion_tokens"`
	// EstimatedCost is the estimated cost.
	EstimatedCost float64 `json:"estimated_cost"`
}

// RequestLogSummary reads the usage of one developer over a period.
//
// The rows are read with the owner in the filter and reduced in the API, so
// the browser never sees a row that belongs to somebody else.
func (s *Supabase) RequestLogSummary(ctx context.Context, userID string, since time.Time) (*UsageSummary, error) {
	if strings.TrimSpace(userID) == "" {
		return nil, fmt.Errorf("chyme: an owner is required")
	}
	query := url.Values{}
	query.Set("user_id", "eq."+userID)
	query.Set("created_at", "gte."+since.UTC().Format(time.RFC3339))
	query.Set("select", "provider,model,status,prompt_tokens,completion_tokens,latency_ms,estimated_cost")
	query.Set("limit", "5000")

	rows, err := s.request(ctx, http.MethodGet, "/rest/v1/request_logs?"+query.Encode(), nil, nil)
	if err != nil {
		return nil, err
	}

	summary := &UsageSummary{
		ByProvider: map[string]ProviderUsage{},
		ByModel:    map[string]ModelUsage{},
	}
	totalLatency := 0

	for _, row := range rows {
		provider, _ := row["provider"].(string)
		model, _ := row["model"].(string)
		status, _ := row["status"].(string)
		prompt := numberOf(row["prompt_tokens"])
		completion := numberOf(row["completion_tokens"])
		latency := numberOf(row["latency_ms"])
		cost := floatOf(row["estimated_cost"])

		summary.Requests++
		totalLatency += latency
		summary.PromptTokens += prompt
		summary.CompletionTokens += completion
		summary.EstimatedCost += cost
		if status != "" && status != "ok" {
			summary.Failed++
		}

		perProvider := summary.ByProvider[provider]
		perProvider.Requests++
		perProvider.PromptTokens += prompt
		perProvider.CompletionTokens += completion
		perProvider.EstimatedCost += cost
		summary.ByProvider[provider] = perProvider

		perModel := summary.ByModel[model]
		perModel.Provider = provider
		perModel.Requests++
		perModel.PromptTokens += prompt
		perModel.CompletionTokens += completion
		perModel.EstimatedCost += cost
		summary.ByModel[model] = perModel
	}

	if summary.Requests > 0 {
		summary.AverageLatencyMS = totalLatency / summary.Requests
	}
	return summary, nil
}

// parseTool maps a database row to a Tool.
func parseTool(row map[string]any) (*Tool, error) {
	if row == nil {
		return nil, ErrNotFound
	}
	tool := &Tool{}
	tool.ID, _ = row["id"].(string)
	tool.Name, _ = row["name"].(string)
	tool.Description, _ = row["description"].(string)
	tool.Execution, _ = row["execution"].(string)
	tool.Endpoint, _ = row["endpoint"].(string)
	tool.Method, _ = row["method"].(string)
	if tool.ID == "" || tool.Name == "" {
		return nil, fmt.Errorf("%w: the tool row is incomplete", ErrUnavailable)
	}
	if parameters, ok := row["parameters"].(string); ok {
		tool.Parameters = json.RawMessage(parameters)
	}
	if created, ok := row["created_at"].(string); ok {
		if parsed, err := time.Parse(time.RFC3339Nano, created); err == nil {
			tool.CreatedAt = parsed.UTC()
		}
	}
	if updated, ok := row["updated_at"].(string); ok {
		if parsed, err := time.Parse(time.RFC3339Nano, updated); err == nil {
			tool.UpdatedAt = parsed.UTC()
		}
	}
	return tool, nil
}

// parseSkill maps a database row to a Skill.
func parseSkill(row map[string]any) (*Skill, error) {
	if row == nil {
		return nil, ErrNotFound
	}
	skill := &Skill{}
	skill.ID, _ = row["id"].(string)
	skill.Name, _ = row["name"].(string)
	skill.Description, _ = row["description"].(string)
	skill.Instructions, _ = row["instructions"].(string)
	if skill.ID == "" || skill.Name == "" {
		return nil, fmt.Errorf("%w: the skill row is incomplete", ErrUnavailable)
	}
	if created, ok := row["created_at"].(string); ok {
		if parsed, err := time.Parse(time.RFC3339Nano, created); err == nil {
			skill.CreatedAt = parsed.UTC()
		}
	}
	if updated, ok := row["updated_at"].(string); ok {
		if parsed, err := time.Parse(time.RFC3339Nano, updated); err == nil {
			skill.UpdatedAt = parsed.UTC()
		}
	}
	return skill, nil
}

// numberOf reads a number out of a database row.
func numberOf(value any) int {
	switch typed := value.(type) {
	case float64:
		return int(typed)
	case int:
		return typed
	case json.Number:
		parsed, err := typed.Int64()
		if err != nil {
			return 0
		}
		return int(parsed)
	default:
		return 0
	}
}

// floatOf reads a number out of a database row.
func floatOf(value any) float64 {
	switch typed := value.(type) {
	case float64:
		return typed
	case int:
		return float64(typed)
	case string:
		parsed, err := strconv.ParseFloat(typed, 64)
		if err != nil {
			return 0
		}
		return parsed
	default:
		return 0
	}
}
