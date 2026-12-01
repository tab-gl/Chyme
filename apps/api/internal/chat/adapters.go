package chat

import (
	"context"
	"strings"

	"github.com/tab-gl/chyme/apps/api/internal/store"
)

// The adapters that connect the chat service to the Chyme database.
//
// They are small on purpose: the chat service knows what it needs, and
// these types translate between that and the tables of the Chyme project.

// SkillStore holds the skills of one developer.
type SkillStore struct {
	// Database is the Chyme database.
	Database *store.Supabase
}

// Skills returns the instructions of the named skills.
//
// A skill that does not exist is skipped rather than refused: a conversation
// that names a skill the developer has since deleted should still run.
func (s *SkillStore) Skills(ctx context.Context, userID string, names []string) ([]string, error) {
	if s == nil || s.Database == nil {
		return nil, nil
	}

	skills, err := s.Database.ListSkills(ctx, userID)
	if err != nil {
		return nil, err
	}

	byName := make(map[string]string, len(skills))
	for _, skill := range skills {
		byName[skill.Name] = skill.Instructions
	}

	instructions := make([]string, 0, len(names))
	for _, name := range names {
		name = strings.TrimSpace(name)
		if name == "" {
			continue
		}
		if instruction, ok := byName[name]; ok && strings.TrimSpace(instruction) != "" {
			instructions = append(instructions, instruction)
		}
	}
	return instructions, nil
}

// ToolStore holds the tools of one developer.
type ToolStore struct {
	// Database is the Chyme database.
	Database *store.Supabase
}

// Tools returns the named tools of one developer.
func (t *ToolStore) Tools(ctx context.Context, userID string, names []string) ([]Tool, error) {
	if t == nil || t.Database == nil {
		return nil, nil
	}

	stored, err := t.Database.ListTools(ctx, userID)
	if err != nil {
		return nil, err
	}

	byName := make(map[string]Tool, len(stored))
	for _, tool := range stored {
		byName[tool.Name] = Tool{
			Name:        tool.Name,
			Description: tool.Description,
			Parameters:  tool.Parameters,
			Execution:   tool.Execution,
			Endpoint:    tool.Endpoint,
			Method:      tool.Method,
		}
	}

	tools := make([]Tool, 0, len(names))
	for _, name := range names {
		name = strings.TrimSpace(name)
		if name == "" {
			continue
		}
		if tool, ok := byName[name]; ok {
			tools = append(tools, tool)
		}
	}
	return tools, nil
}

// UsageRecorder writes the usage of a request.
type UsageRecorder struct {
	// Database is the Chyme database.
	Database *store.Supabase
}

// Record writes one request's usage.
func (u *UsageRecorder) Record(ctx context.Context, entry UsageEntry) error {
	if u == nil || u.Database == nil {
		return nil
	}
	return u.Database.RecordRequestLog(ctx, entry.UserID, store.RequestLog{
		Provider:         entry.Provider,
		Model:            entry.Model,
		Surface:          entry.Surface,
		Status:           entry.Status,
		ErrorCode:        entry.ErrorCode,
		PromptTokens:     entry.PromptTokens,
		CompletionTokens: entry.CompletionTokens,
		LatencyMS:        int(entry.Latency.Milliseconds()),
		EstimatedCost:    entry.EstimatedCost,
	})
}
