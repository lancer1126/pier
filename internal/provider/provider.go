package provider

import (
	"context"

	"pier/internal/protocol"
)

// StartSessionInput configures launching or resuming a provider session.
type StartSessionInput struct {
	SessionID     string
	Cwd           string
	SessionFile   string
	Model         string
	ThinkingLevel string
}

// ListHistoryOptions filters and bounds disk-scanned session history.
type ListHistoryOptions struct {
	Cwd    string
	Offset int
	Limit  int
}

// SearchHistoryOptions filters and bounds disk-scanned history search.
type SearchHistoryOptions struct {
	Cwd   string
	Query string
	Limit int
}

// RuntimeSession represents a live, provider-agnostic agent session process.
type RuntimeSession interface {
	SessionID() string
	ProviderName() string
	Cwd() string
	State() protocol.ActiveSessionState
	GetHistory(ctx context.Context) ([]protocol.ChatMessage, error)
	RefreshState(ctx context.Context) (protocol.ActiveSessionState, error)
	Prompt(ctx context.Context, message string, images []protocol.ImageAttachment) error
	Steer(ctx context.Context, message string, images []protocol.ImageAttachment) error
	Abort(ctx context.Context) error
	Compact(ctx context.Context, customInstructions string) error
	SetModel(ctx context.Context, providerName, modelID string) error
	SetThinkingLevel(ctx context.Context, level string) error
	RespondExtensionUI(ctx context.Context, resp protocol.ExtensionUIResponse) error
	Subscribe(fn func(protocol.ServerEvent)) (unsubscribe func())
	Close() error
}

// Provider encapsulates discovery and lifecycle for a single Coding Agent CLI.
type Provider interface {
	Name() string
	ListHistory(ctx context.Context, opts ListHistoryOptions) ([]protocol.HistorySessionSummary, error)
	StartSession(ctx context.Context, input StartSessionInput) (RuntimeSession, error)
}

// TranscriptReader is optionally implemented by providers that can read persisted
// session history directly from disk for instant preview before subprocess boot completes.
type TranscriptReader interface {
	ReadSessionFile(sessionFile string) ([]protocol.ChatMessage, error)
}

// GroupedHistoryProvider is optionally implemented by providers that can scan
// disk history directly grouped by workspace directory (with per-project limits and totals).
type GroupedHistoryProvider interface {
	ListHistoryGroups(ctx context.Context, perProjectLimit int) ([]protocol.HistoryProjectGroup, error)
	ListHistoryPage(ctx context.Context, opts ListHistoryOptions) (protocol.HistoryListResponse, error)
}

// HistorySearcher is optionally implemented by providers that support full-disk keyword search.
type HistorySearcher interface {
	SearchHistory(ctx context.Context, opts SearchHistoryOptions) ([]protocol.HistorySessionSummary, error)
}
