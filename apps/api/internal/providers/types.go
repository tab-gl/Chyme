// Package providers translates between Chyme's request shape and the wire
// format of the AI providers Chyme supports.
//
// Every adapter speaks the same contract, so the Chat surface, the developer
// API and the Insights tables never learn a provider's vocabulary. What
// differs between providers — the request body, the streaming format, the
// error format, the model list — stays inside the adapter.
//
// The rules every adapter obeys:
//
//   - the provider base URL is a constant; a client can never choose it, so
//     there is no request-forwarding surface to abuse;
//   - every outbound request carries a deadline and a bounded body;
//   - the credential is only ever presented in the provider's own header and
//     is never logged, echoed, or stored in the request that Chyme returns;
//   - a provider failure is normalized into Chyme's own error vocabulary, so
//     a provider response body — which can carry account details — never
//     reaches the browser.
package providers

import (
	"encoding/json"
	"time"
)

// Role is the role of a message.
type Role string

// The roles Chyme understands.
const (
	// RoleSystem carries instructions that frame the conversation.
	RoleSystem Role = "system"
	// RoleUser is a message from the developer.
	RoleUser Role = "user"
	// RoleAssistant is a message from the model.
	RoleAssistant Role = "assistant"
	// RoleTool is the result of a tool the model asked for.
	RoleTool Role = "tool"
)

// PartKind is the kind of a content part.
type PartKind string

// The part kinds Chyme understands.
const (
	// PartText is plain text.
	PartText PartKind = "text"
	// PartImage is an image, either a URL or inline base64 data.
	PartImage PartKind = "image"
	// PartAudio is audio, either a URL or inline base64 data.
	PartAudio PartKind = "audio"
	// PartToolCall is a tool call the model requested.
	PartToolCall PartKind = "tool_call"
	// PartToolResult is the outcome of a tool the model requested.
	PartToolResult PartKind = "tool_result"
)

// Part is one piece of a message.
type Part struct {
	// Kind is the kind of the part.
	Kind PartKind
	// Text is the text of a text part, or the name of a tool call.
	Text string
	// URL points at an image or an audio file.
	URL string
	// Data is inline base64 content, with MediaType describing it.
	Data string
	// MediaType is the MIME type of inline content.
	MediaType string
	// ToolCallID identifies a tool call and its result.
	ToolCallID string
	// ToolArguments is the JSON arguments of a tool call.
	ToolArguments json.RawMessage
}

// Message is one turn of a conversation.
type Message struct {
	// Role is the role of the author.
	Role Role
	// Content is the content of the message.
	Content []Part
}

// Request is a provider-independent generation request.
type Request struct {
	// Model is the provider model to use.
	Model string
	// Messages is the conversation so far.
	Messages []Message
	// System is the system instruction, when the request carries one.
	System string
	// Tools are the tools the model may call.
	Tools []Tool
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
}

// Tool is a tool the model may call.
type Tool struct {
	// Name is the name the model uses to call the tool.
	Name string
	// Description tells the model what the tool does.
	Description string
	// Parameters is the JSON schema of the tool's arguments.
	Parameters json.RawMessage
}

// FinishReason explains why the model stopped.
type FinishReason string

// The finish reasons Chyme normalizes onto.
const (
	// FinishStop means the model finished on its own.
	FinishStop FinishReason = "stop"
	// FinishLength means the token budget ran out.
	FinishLength FinishReason = "length"
	// FinishToolCall means the model asked for a tool.
	FinishToolCall FinishReason = "tool_call"
	// FinishContentFilter means the provider filtered the answer.
	FinishContentFilter FinishReason = "content_filter"
	// FinishError means the answer was cut short by a failure.
	FinishError FinishReason = "error"
	// FinishUnknown means the provider reported something Chyme does not
	// recognise.
	FinishUnknown FinishReason = "unknown"
)

// Usage counts the tokens a request consumed.
type Usage struct {
	// PromptTokens are the tokens of the request.
	PromptTokens int `json:"prompt_tokens"`
	// CompletionTokens are the tokens of the answer.
	CompletionTokens int `json:"completion_tokens"`
	// TotalTokens is the sum of both.
	TotalTokens int `json:"total_tokens"`
	// CachedTokens are the prompt tokens that were served from a cache.
	CachedTokens int `json:"cached_tokens,omitempty"`
}

// Response is a provider-independent answer.
type Response struct {
	// Model is the model that produced the answer.
	Model string
	// Content is the content of the answer.
	Content []Part
	// FinishReason explains why the model stopped.
	FinishReason FinishReason
	// Usage counts the tokens the request consumed.
	Usage Usage
	// Raw is the provider's own payload. It is kept for debugging inside
	// the API and is never sent to the browser.
	Raw json.RawMessage
}

// EventKind is the kind of a streamed event.
type EventKind string

// The streamed event kinds.
const (
	// EventTextDelta carries a piece of the answer.
	EventTextDelta EventKind = "text_delta"
	// EventToolCallDelta carries a piece of a tool call.
	EventToolCallDelta EventKind = "tool_call_delta"
	// EventUsage carries the token counts, usually at the end.
	EventUsage EventKind = "usage"
	// EventFinish carries the finish reason.
	EventFinish EventKind = "finish"
	// EventError carries a failure that ended the stream.
	EventError EventKind = "error"
)

// Event is one normalized streamed event.
type Event struct {
	// Kind is the kind of the event.
	Kind EventKind
	// Text is the text of a text delta.
	Text string
	// ToolCallID identifies the tool call a delta belongs to.
	ToolCallID string
	// ToolArguments is the JSON arguments of a tool call delta.
	ToolArguments json.RawMessage
	// FinishReason is set on a finish event.
	FinishReason FinishReason
	// Usage is set on a usage event.
	Usage Usage
}

// Model describes a model a provider exposes.
type Model struct {
	// ID is the provider's identifier for the model.
	ID string `json:"id"`
	// DisplayName is the human name, when the provider publishes one.
	DisplayName string `json:"display_name,omitempty"`
	// Provider is the adapter that owns the model.
	Provider string `json:"provider"`
	// ContextWindow is the maximum number of tokens the model accepts, when
	// the provider publishes it.
	ContextWindow int `json:"context_window,omitempty"`
	// Capabilities lists what the model can do, such as "tools" or "vision".
	Capabilities []string `json:"capabilities,omitempty"`
	// OwnedBy is the provider's owner field, when it publishes one.
	OwnedBy string `json:"owned_by,omitempty"`
}

// Credential is the key a developer connected for a provider.
//
// The value is held in memory only for the duration of a call. It is never
// logged and never returned.
type Credential struct {
	// Provider is the adapter the credential belongs to.
	Provider string
	// Value is the secret itself.
	Value string
}

// AuthScheme describes how a credential is presented to a provider.
type AuthScheme string

// The authentication schemes Chyme supports.
const (
	// AuthBearer sends the credential as "Authorization: Bearer <key>".
	AuthBearer AuthScheme = "bearer"
	// AuthHeader sends the credential in a provider-specific header.
	AuthHeader AuthScheme = "header"
)

// Limits are the boundaries an adapter puts on a provider call.
type Limits struct {
	// RequestTimeout is the total deadline of one provider call.
	RequestTimeout time.Duration
	// ConnectTimeout is the deadline of the connection phase.
	ConnectTimeout time.Duration
	// MaxResponseBytes bounds how much of a provider response is read.
	MaxResponseBytes int64
}

// DefaultLimits are the limits an adapter uses when none are given.
var DefaultLimits = Limits{
	RequestTimeout:   120 * time.Second,
	ConnectTimeout:   10 * time.Second,
	MaxResponseBytes: 8 << 20,
}
