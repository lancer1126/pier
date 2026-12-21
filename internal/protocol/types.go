package protocol

import "encoding/json"

// ModelInfo describes a model supported by an agent provider.
type ModelInfo struct {
	Provider      string   `json:"provider"`
	ID            string   `json:"id"`
	Name          string   `json:"name,omitempty"`
	Reasoning     bool     `json:"reasoning,omitempty"`
	ContextWindow int      `json:"contextWindow,omitempty"`
	MaxTokens     int      `json:"maxTokens,omitempty"`
	Input         []string `json:"input,omitempty"`
}

// SupportsImage reports whether this model accepts inline image inputs.
func (m *ModelInfo) SupportsImage() bool {
	if m == nil {
		return false
	}
	for _, in := range m.Input {
		if in == "image" {
			return true
		}
	}
	return false
}

// ContextUsage tracks context window utilization for an active session.
type ContextUsage struct {
	Tokens        *int     `json:"tokens,omitempty"`
	ContextWindow *int     `json:"contextWindow,omitempty"`
	Percent       *float64 `json:"percent,omitempty"`
}

// SlashCommand describes a slash command exposed by the provider.
type SlashCommand struct {
	Name        string `json:"name"`
	Description string `json:"description,omitempty"`
	Source      string `json:"source"`
	InputHint   string `json:"inputHint,omitempty"`
}

// ImageAttachment is an image payload sent from the frontend.
type ImageAttachment struct {
	Data     string `json:"data"`
	MimeType string `json:"mimeType"`
	Name     string `json:"name,omitempty"`
}

// EnvironmentInfo describes an available execution environment (local host or a WSL distro).
type EnvironmentInfo struct {
	ID        string `json:"id"`               // "local" or "wsl:<distro>"
	Kind      string `json:"kind"`             // "windows", "linux", "wsl"
	Label     string `json:"label"`            // Display label, e.g. "Windows 本机" / "WSL · Ubuntu-24.04"
	Distro    string `json:"distro,omitempty"` // WSL distro name if kind == "wsl"
	HomeDir   string `json:"homeDir,omitempty"`
	Available bool   `json:"available"`
	Running   bool   `json:"running,omitempty"`
}

// HistorySessionSummary is a fast disk-scanned summary of a persisted session.
type HistorySessionSummary struct {
	ID                 string `json:"id"`
	Provider           string `json:"provider"`
	EnvID              string `json:"envId,omitempty"`
	EnvLabel           string `json:"envLabel,omitempty"`
	SessionFile        string `json:"sessionFile"`
	Cwd                string `json:"cwd"`
	Title              string `json:"title"`
	FirstPromptPreview string `json:"firstPromptPreview,omitempty"`
	LastPromptPreview  string `json:"lastPromptPreview,omitempty"`
	Model              string `json:"model,omitempty"`
	ThinkingLevel      string `json:"thinkingLevel,omitempty"`
	LastActivityAt     string `json:"lastActivityAt"`
	IsActive           bool   `json:"isActive"`
	IsRunning          bool   `json:"isRunning"`
}

// HistoryProjectGroup groups persisted sessions under a single environment + workspace directory.
type HistoryProjectGroup struct {
	EnvID          string                  `json:"envId,omitempty"`
	EnvLabel       string                  `json:"envLabel,omitempty"`
	Cwd            string                  `json:"cwd"`
	Sessions       []HistorySessionSummary `json:"sessions"`
	TotalCount     int                     `json:"totalCount"`
	HasMore        bool                    `json:"hasMore"`
	LastActivityAt string                  `json:"lastActivityAt"`
}

// HistoryListResponse is returned by GET /api/sessions/history.
type HistoryListResponse struct {
	Sessions []HistorySessionSummary `json:"sessions"`
	Total    int                     `json:"total"`
	HasMore  bool                    `json:"hasMore"`
}

// ActiveSessionState represents the live state of a managed session.
type ActiveSessionState struct {
	SessionID           string              `json:"sessionId"`
	Provider            string              `json:"provider"`
	EnvID               string              `json:"envId,omitempty"`
	EnvLabel            string              `json:"envLabel,omitempty"`
	Cwd                 string              `json:"cwd"`
	SessionFile         string              `json:"sessionFile,omitempty"`
	Title               string              `json:"title,omitempty"`
	Model               *ModelInfo          `json:"model,omitempty"`
	ThinkingLevel       string              `json:"thinkingLevel"`
	IsStreaming         bool                `json:"isStreaming"`
	IsCompacting        bool                `json:"isCompacting"`
	Hydrating           bool                `json:"hydrating,omitempty"`
	MessageCount        int                 `json:"messageCount"`
	PendingMessageCount int                 `json:"pendingMessageCount"`
	ContextUsage        *ContextUsage       `json:"contextUsage,omitempty"`
	AvailableModels     []ModelInfo         `json:"availableModels,omitempty"`
	Commands            []SlashCommand      `json:"commands,omitempty"`
	PendingExtensionUI  *ExtensionUIRequest `json:"pendingExtensionUI,omitempty"`
}

// ContentPart is a structured content item in a user/assistant/custom message.
type ContentPart struct {
	Type      string `json:"type"`
	Text      string `json:"text,omitempty"`
	Thinking  string `json:"thinking,omitempty"`
	Data      string `json:"data,omitempty"`
	MimeType  string `json:"mimeType,omitempty"`
	Path      string `json:"path,omitempty"`
	ID        string `json:"id,omitempty"`
	Name      string `json:"name,omitempty"`
	Arguments any    `json:"arguments,omitempty"`
}

// MessageUsage captures token usage reported by the model for a single assistant response.
type MessageUsage struct {
	Input       int64 `json:"input,omitempty"`
	Output      int64 `json:"output,omitempty"`
	CacheRead   int64 `json:"cacheRead,omitempty"`
	CacheWrite  int64 `json:"cacheWrite,omitempty"`
	TotalTokens int64 `json:"totalTokens,omitempty"`
}

// ChatMessage is the provider-agnostic message format used for replay and streaming.
type ChatMessage struct {
	ID           string        `json:"id,omitempty"`
	Role         string        `json:"role"`
	Timestamp    int64         `json:"timestamp,omitempty"`
	Content      []ContentPart `json:"content,omitempty"`
	Provider     string        `json:"provider,omitempty"`
	Model        string        `json:"model,omitempty"`
	Usage        *MessageUsage `json:"usage,omitempty"`
	StopReason   string        `json:"stopReason,omitempty"`
	ErrorMessage string        `json:"errorMessage,omitempty"`
	ToolCallID   string        `json:"toolCallId,omitempty"`
	ToolName     string        `json:"toolName,omitempty"`
	Result       any           `json:"result,omitempty"`
	IsError      bool          `json:"isError,omitempty"`
	Command      string        `json:"command,omitempty"`
	Output       string        `json:"output,omitempty"`
	ExitCode     *int          `json:"exitCode,omitempty"`
	Cancelled    bool          `json:"cancelled,omitempty"`
}

// ExtensionUIRequest represents an interactive UI prompt or toast emitted by a provider extension.
type ExtensionUIRequest struct {
	ID           string         `json:"id"`
	Method       string         `json:"method"`
	Title        string         `json:"title,omitempty"`
	Message      string         `json:"message,omitempty"`
	Level        string         `json:"level,omitempty"`
	Options      []any          `json:"options,omitempty"`
	Placeholder  string         `json:"placeholder,omitempty"`
	DefaultValue string         `json:"defaultValue,omitempty"`
	Raw          map[string]any `json:"raw,omitempty"`
}

// ExtensionUIResponse is sent back to the provider when the user answers an extension UI request.
type ExtensionUIResponse struct {
	ID        string  `json:"id"`
	Value     *string `json:"value,omitempty"`
	Confirmed *bool   `json:"confirmed,omitempty"`
	Cancelled bool    `json:"cancelled,omitempty"`
}

// HealthResponse is returned by GET /health.
type HealthResponse struct {
	OK        bool   `json:"ok"`
	Version   string `json:"version"`
	BuildHash string `json:"buildHash,omitempty"`
	Distro    string `json:"distro"`
}

// UserPreferences stores persisted desktop/UI preferences in ~/.pier/preferences.json.
type UserPreferences struct {
	Theme             string   `json:"theme,omitempty"`             // "system" | "light" | "dark"
	SidebarWidth      int      `json:"sidebarWidth,omitempty"`      // 180..440
	CollapsedProjects []string `json:"collapsedProjects,omitempty"` // projectGroupKey list
}

// UserPreferencesPatch supports partial updates via PUT /api/preferences.
type UserPreferencesPatch struct {
	Theme             *string   `json:"theme,omitempty"`
	SidebarWidth      *int      `json:"sidebarWidth,omitempty"`
	CollapsedProjects *[]string `json:"collapsedProjects,omitempty"`
}

// BootstrapResponse is returned by GET /api/bootstrap.
type BootstrapResponse struct {
	Token             string            `json:"token"`
	Distro            string            `json:"distro"`
	HomeDir           string            `json:"homeDir"`
	DefaultWorkspaces []string          `json:"defaultWorkspaces"`
	DefaultEnvID      string            `json:"defaultEnvId,omitempty"`
	Environments      []EnvironmentInfo `json:"environments,omitempty"`
	Preferences       *UserPreferences  `json:"preferences,omitempty"`
}

// OpenSessionRequest is the payload for POST /api/sessions/open.
type OpenSessionRequest struct {
	Provider      string `json:"provider,omitempty"`
	EnvID         string `json:"envId,omitempty"`
	Cwd           string `json:"cwd"`
	SessionFile   string `json:"sessionFile,omitempty"`
	Model         string `json:"model,omitempty"`
	ThinkingLevel string `json:"thinkingLevel,omitempty"`
}

// TurnSummary is a lightweight index entry for one user turn in a session,
// used to render the full left-edge turn minimap without transferring full history.
type TurnSummary struct {
	Index        int    `json:"index"`
	MessageIndex int    `json:"messageIndex"`
	MessageID    string `json:"messageId,omitempty"`
	Preview      string `json:"preview"`
	ReplyPreview string `json:"replyPreview,omitempty"`
	Timestamp    int64  `json:"timestamp,omitempty"`
}

// SessionSnapshotResponse is returned by open/get session endpoints.
type SessionSnapshotResponse struct {
	State         ActiveSessionState `json:"state"`
	Messages      []ChatMessage      `json:"messages"`
	StartIndex    int                `json:"startIndex"`
	TotalMessages int                `json:"totalMessages"`
	HasMore       bool               `json:"hasMore"`
	Turns         []TurnSummary      `json:"turns,omitempty"`
}

// SessionMessagesResponse is returned by GET /api/sessions/{id}/messages for upward pagination.
type SessionMessagesResponse struct {
	Messages      []ChatMessage `json:"messages"`
	StartIndex    int           `json:"startIndex"`
	EndIndex      int           `json:"endIndex"`
	TotalMessages int           `json:"totalMessages"`
	HasMore       bool          `json:"hasMore"`
	Turns         []TurnSummary `json:"turns,omitempty"`
}

// DirEntry represents one directory in GET /api/workspaces/dirs.
type DirEntry struct {
	Name  string `json:"name"`
	Path  string `json:"path"`
	IsGit bool   `json:"isGit"`
}

// ListDirsResponse is returned by GET /api/workspaces/dirs.
type ListDirsResponse struct {
	Path    string     `json:"path"`
	Parent  string     `json:"parent"`
	Entries []DirEntry `json:"entries"`
}

// ClientFrame is a WebSocket frame sent from the frontend to the daemon.
type ClientFrame struct {
	Type               string            `json:"type"`
	ReqID              string            `json:"reqId,omitempty"`
	SessionID          string            `json:"sessionId,omitempty"`
	SkipSnapshot       bool              `json:"skipSnapshot,omitempty"`
	KnownTotalMessages *int              `json:"knownTotalMessages,omitempty"`
	Message            string            `json:"message,omitempty"`
	Images             []ImageAttachment `json:"images,omitempty"`
	CustomInstructions string            `json:"customInstructions,omitempty"`
	Provider           string            `json:"provider,omitempty"`
	ModelID            string            `json:"modelId,omitempty"`
	Level              string            `json:"level,omitempty"`
	// Extension UI response fields
	ID        string  `json:"id,omitempty"`
	Value     *string `json:"value,omitempty"`
	Confirmed *bool   `json:"confirmed,omitempty"`
	Cancelled bool    `json:"cancelled,omitempty"`
}

// ServerEvent is a normalized WebSocket frame sent from the daemon to the frontend.
type ServerEvent struct {
	Type          string              `json:"type"`
	ReqID         string              `json:"reqId,omitempty"`
	SessionID     string              `json:"sessionId,omitempty"`
	OK            *bool               `json:"ok,omitempty"`
	Error         string              `json:"error,omitempty"`
	State         *ActiveSessionState `json:"state,omitempty"`
	Messages      []ChatMessage       `json:"messages,omitempty"`
	StartIndex    int                 `json:"startIndex,omitempty"`
	TotalMessages int                 `json:"totalMessages,omitempty"`
	HasMore       bool                `json:"hasMore,omitempty"`
	Turns         []TurnSummary       `json:"turns,omitempty"`
	Message       *ChatMessage        `json:"message,omitempty"`
	DeltaType     string              `json:"deltaType,omitempty"`
	ContentIndex  int                 `json:"contentIndex,omitempty"`
	Delta         string              `json:"delta,omitempty"`
	ToolCallID    string              `json:"toolCallId,omitempty"`
	ToolName      string              `json:"toolName,omitempty"`
	Args          any                 `json:"args,omitempty"`
	PartialResult any                 `json:"partialResult,omitempty"`
	Result        any                 `json:"result,omitempty"`
	IsError       bool                `json:"isError,omitempty"`
	Reason        string              `json:"reason,omitempty"`
	ErrorMessage  string              `json:"errorMessage,omitempty"`
	Aborted       bool                `json:"aborted,omitempty"`
	Attempt       int                 `json:"attempt,omitempty"`
	MaxAttempts   int                 `json:"maxAttempts,omitempty"`
	DelayMs       int                 `json:"delayMs,omitempty"`
	Success       *bool               `json:"success,omitempty"`
	FinalError    string              `json:"finalError,omitempty"`
	Request       *ExtensionUIRequest `json:"request,omitempty"`
	Raw           json.RawMessage     `json:"raw,omitempty"`
}
