package pi

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"

	"pier/internal/protocol"
	"pier/internal/provider"
	"pier/internal/rpc"
)

const ProviderName = "pi"

// Config configures the Pi provider.
type Config struct {
	Command        string
	ExtraArgs      []string
	RequestTimeout time.Duration
	StopTimeout    time.Duration
	Scanner        ScannerConfig
	ImageTempDir   string
}

// Provider implements provider.Provider for the Pi CLI (`pi --mode rpc`).
type Provider struct {
	cfg Config
}

// NewProvider returns a Pi provider with sensible defaults.
func NewProvider(cfg Config) *Provider {
	if cfg.Command == "" {
		if envCmd := strings.TrimSpace(os.Getenv("PI_COMMAND")); envCmd != "" {
			cfg.Command = envCmd
		} else {
			cfg.Command = "pi"
		}
	}
	if cfg.RequestTimeout <= 0 {
		cfg.RequestTimeout = rpc.DefaultRequestTimeout
	}
	if cfg.StopTimeout <= 0 {
		cfg.StopTimeout = rpc.DefaultStopWorkTimeout
	}
	if cfg.ImageTempDir == "" {
		cfg.ImageTempDir = filepath.Join(os.TempDir(), "pier-images")
	}
	return &Provider{cfg: cfg}
}

func (p *Provider) Name() string {
	return ProviderName
}

func (p *Provider) ListHistory(_ context.Context, opts provider.ListHistoryOptions) ([]protocol.HistorySessionSummary, error) {
	page, err := ScanHistorySessionsPage(opts.Cwd, opts.Offset, opts.Limit, p.cfg.Scanner)
	if err != nil {
		return nil, err
	}
	return page.Sessions, nil
}

func (p *Provider) ListHistoryPage(_ context.Context, opts provider.ListHistoryOptions) (protocol.HistoryListResponse, error) {
	return ScanHistorySessionsPage(opts.Cwd, opts.Offset, opts.Limit, p.cfg.Scanner)
}

func (p *Provider) ListHistoryGroups(_ context.Context, perProjectLimit int) ([]protocol.HistoryProjectGroup, error) {
	return ScanHistoryGroups(perProjectLimit, p.cfg.Scanner)
}

func (p *Provider) SearchHistory(ctx context.Context, opts provider.SearchHistoryOptions) ([]protocol.HistorySessionSummary, error) {
	return SearchHistorySessions(ctx, opts.Cwd, opts.Query, opts.Limit, p.cfg.Scanner)
}

// ReadSessionFile reads persisted active-branch messages directly from disk.
func (p *Provider) ReadSessionFile(sessionFile string) ([]protocol.ChatMessage, error) {
	return ReadTranscriptFile(sessionFile)
}

func (p *Provider) StartSession(ctx context.Context, input provider.StartSessionInput) (provider.RuntimeSession, error) {
	if strings.TrimSpace(input.Cwd) == "" {
		return nil, errors.New("cwd is required to start a pi session")
	}
	sessionID := input.SessionID
	if sessionID == "" {
		sessionID = uuid.NewString()
	}

	args := append([]string{}, p.cfg.ExtraArgs...)
	args = append(args, "--mode", "rpc")
	if input.Model != "" {
		args = append(args, "--model", input.Model)
	}
	if input.ThinkingLevel != "" {
		args = append(args, "--thinking", input.ThinkingLevel)
	}
	if input.SessionFile != "" {
		args = append(args, "--session", input.SessionFile)
	}

	s := &Session{
		cfg:          p.cfg,
		sessionID:    sessionID,
		cwd:          input.Cwd,
		newSession:   input.SessionFile == "",
		subscribers:  make(map[uint64]func(protocol.ServerEvent)),
		state: protocol.ActiveSessionState{
			SessionID:     sessionID,
			Provider:      ProviderName,
			Cwd:           input.Cwd,
			SessionFile:   input.SessionFile,
			ThinkingLevel: firstNonEmpty(input.ThinkingLevel, "medium"),
		},
	}

	proc, err := rpc.Start(rpc.LaunchConfig{
		Command: p.cfg.Command,
		Args:    args,
		Cwd:     input.Cwd,
		OnEvent: s.handleRawEvent,
		OnExit:  s.handleProcessExit,
	})
	if err != nil {
		return nil, err
	}
	s.proc = proc

	// Hydrate initial state, models, and commands (best effort for optional calls).
	if _, err := s.RefreshState(ctx); err != nil {
		_ = proc.Close()
		return nil, fmt.Errorf("pi get_state failed: %w", err)
	}
	if models, err := s.fetchAvailableModels(ctx); err == nil {
		s.mu.Lock()
		s.state.AvailableModels = models
		s.mu.Unlock()
	}
	if cmds, err := s.fetchCommands(ctx); err == nil {
		s.mu.Lock()
		s.state.Commands = cmds
		s.mu.Unlock()
	}

	return s, nil
}

// Session implements provider.RuntimeSession backed by one `pi --mode rpc` subprocess.
type Session struct {
	cfg        Config
	proc       *rpc.Process
	sessionID  string
	cwd        string
	newSession bool

	mu          sync.RWMutex
	state       protocol.ActiveSessionState
	subSeq      uint64
	subscribers map[uint64]func(protocol.ServerEvent)
}

func (s *Session) SessionID() string    { return s.sessionID }
func (s *Session) ProviderName() string { return ProviderName }
func (s *Session) Cwd() string          { return s.cwd }

func (s *Session) State() protocol.ActiveSessionState {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return cloneState(s.state)
}

func (s *Session) Subscribe(fn func(protocol.ServerEvent)) func() {
	s.mu.Lock()
	s.subSeq++
	id := s.subSeq
	s.subscribers[id] = fn
	s.mu.Unlock()
	return func() {
		s.mu.Lock()
		delete(s.subscribers, id)
		s.mu.Unlock()
	}
}

func (s *Session) emit(ev protocol.ServerEvent) {
	ev.SessionID = s.sessionID
	s.mu.RLock()
	subs := make([]func(protocol.ServerEvent), 0, len(s.subscribers))
	for _, fn := range s.subscribers {
		subs = append(subs, fn)
	}
	s.mu.RUnlock()
	for _, fn := range subs {
		fn(ev)
	}
}

func (s *Session) RefreshState(ctx context.Context) (protocol.ActiveSessionState, error) {
	data, err := s.proc.Request(ctx, map[string]any{"type": "get_state"}, s.cfg.RequestTimeout)
	if err != nil {
		return protocol.ActiveSessionState{}, err
	}
	var raw struct {
		Model               *protocol.ModelInfo    `json:"model"`
		ThinkingLevel       string                 `json:"thinkingLevel"`
		IsStreaming         bool                   `json:"isStreaming"`
		IsCompacting        bool                   `json:"isCompacting"`
		SessionFile         string                 `json:"sessionFile"`
		SessionID           string                 `json:"sessionId"`
		SessionName         string                 `json:"sessionName"`
		MessageCount        int                    `json:"messageCount"`
		PendingMessageCount int                    `json:"pendingMessageCount"`
		ContextUsage        *protocol.ContextUsage `json:"contextUsage"`
	}
	if err := json.Unmarshal(data, &raw); err != nil {
		return protocol.ActiveSessionState{}, fmt.Errorf("decode get_state: %w", err)
	}

	// If contextUsage is absent in get_state, best-effort fallback to get_session_stats.
	ctxUsage := raw.ContextUsage
	if ctxUsage == nil {
		if stats, serr := s.fetchSessionStats(ctx); serr == nil && stats != nil {
			ctxUsage = stats
		}
	}

	s.mu.Lock()
	s.state.Model = raw.Model
	if raw.ThinkingLevel != "" {
		s.state.ThinkingLevel = raw.ThinkingLevel
	}
	s.state.IsStreaming = raw.IsStreaming
	s.state.IsCompacting = raw.IsCompacting
	if raw.SessionFile != "" {
		s.state.SessionFile = raw.SessionFile
	}
	if raw.SessionName != "" {
		s.state.Title = raw.SessionName
	}
	s.state.MessageCount = raw.MessageCount
	s.state.PendingMessageCount = raw.PendingMessageCount
	if ctxUsage != nil {
		s.state.ContextUsage = ctxUsage
	}
	st := cloneState(s.state)
	s.mu.Unlock()
	return st, nil
}

func (s *Session) fetchSessionStats(ctx context.Context) (*protocol.ContextUsage, error) {
	data, err := s.proc.Request(ctx, map[string]any{"type": "get_session_stats"}, 3*time.Second)
	if err != nil {
		return nil, err
	}
	var raw struct {
		ContextUsage *protocol.ContextUsage `json:"contextUsage"`
	}
	if err := json.Unmarshal(data, &raw); err != nil {
		return nil, err
	}
	return raw.ContextUsage, nil
}

func (s *Session) fetchAvailableModels(ctx context.Context) ([]protocol.ModelInfo, error) {
	data, err := s.proc.Request(ctx, map[string]any{"type": "get_available_models"}, s.cfg.RequestTimeout)
	if err != nil {
		return nil, err
	}
	var raw struct {
		Models []protocol.ModelInfo `json:"models"`
	}
	if err := json.Unmarshal(data, &raw); err != nil {
		return nil, err
	}
	return raw.Models, nil
}

func (s *Session) fetchCommands(ctx context.Context) ([]protocol.SlashCommand, error) {
	data, err := s.proc.Request(ctx, map[string]any{"type": "get_commands"}, s.cfg.RequestTimeout)
	if err != nil {
		return nil, err
	}
	var raw struct {
		Commands []struct {
			Name        string `json:"name"`
			Description string `json:"description"`
			Source      string `json:"source"`
			Input       *struct {
				Hint string `json:"hint"`
			} `json:"input"`
		} `json:"commands"`
	}
	if err := json.Unmarshal(data, &raw); err != nil {
		return nil, err
	}
	cmds := make([]protocol.SlashCommand, 0, len(raw.Commands))
	for _, c := range raw.Commands {
		hint := ""
		if c.Input != nil {
			hint = c.Input.Hint
		}
		cmds = append(cmds, protocol.SlashCommand{
			Name:        c.Name,
			Description: c.Description,
			Source:      c.Source,
			InputHint:   hint,
		})
	}
	return cmds, nil
}

func (s *Session) GetHistory(ctx context.Context) ([]protocol.ChatMessage, error) {
	st, err := s.RefreshState(ctx)
	if err != nil {
		return nil, err
	}
	if st.SessionFile == "" {
		return []protocol.ChatMessage{}, nil
	}
	msgs, err := ReadTranscriptFile(st.SessionFile)
	if err != nil {
		if s.newSession && st.MessageCount == 0 && errors.Is(err, os.ErrNotExist) {
			return []protocol.ChatMessage{}, nil
		}
		return nil, err
	}
	return msgs, nil
}

func (s *Session) Prompt(ctx context.Context, message string, images []protocol.ImageAttachment) error {
	finalMsg, wireImages, err := s.prepareMessageImages(message, images)
	if err != nil {
		return err
	}
	cmd := map[string]any{
		"type":              "prompt",
		"message":           finalMsg,
		"streamingBehavior": "followUp",
	}
	if len(wireImages) > 0 {
		cmd["images"] = wireImages
	}
	// prompt must use NoTimeout because Pi may wait on extension preflight or auto-compaction.
	_, err = s.proc.Request(ctx, cmd, rpc.NoTimeout)
	return err
}

func (s *Session) Steer(ctx context.Context, message string, images []protocol.ImageAttachment) error {
	finalMsg, wireImages, err := s.prepareMessageImages(message, images)
	if err != nil {
		return err
	}
	cmd := map[string]any{
		"type":    "steer",
		"message": finalMsg,
	}
	if len(wireImages) > 0 {
		cmd["images"] = wireImages
	}
	_, err = s.proc.Request(ctx, cmd, s.cfg.RequestTimeout)
	return err
}

func (s *Session) Abort(ctx context.Context) error {
	return s.proc.StopWork(ctx, map[string]any{"type": "abort"}, s.cfg.StopTimeout)
}

func (s *Session) Compact(ctx context.Context, customInstructions string) error {
	cmd := map[string]any{"type": "compact"}
	if strings.TrimSpace(customInstructions) != "" {
		cmd["customInstructions"] = customInstructions
	}
	// compact must use NoTimeout.
	_, err := s.proc.Request(ctx, cmd, rpc.NoTimeout)
	if err == nil {
		_, _ = s.RefreshState(context.Background())
		st := s.State()
		s.emit(protocol.ServerEvent{Type: "state_changed", State: &st})
	}
	return err
}

func (s *Session) SetModel(ctx context.Context, providerName, modelID string) error {
	_, err := s.proc.Request(ctx, map[string]any{
		"type":     "set_model",
		"provider": providerName,
		"modelId":  modelID,
	}, s.cfg.RequestTimeout)
	if err != nil {
		return err
	}
	st, err := s.RefreshState(ctx)
	if err == nil {
		s.emit(protocol.ServerEvent{Type: "state_changed", State: &st})
	}
	return nil
}

func (s *Session) SetThinkingLevel(ctx context.Context, level string) error {
	_, err := s.proc.Request(ctx, map[string]any{
		"type":  "set_thinking_level",
		"level": level,
	}, s.cfg.RequestTimeout)
	if err != nil {
		return err
	}
	s.mu.Lock()
	s.state.ThinkingLevel = level
	st := cloneState(s.state)
	s.mu.Unlock()
	s.emit(protocol.ServerEvent{Type: "state_changed", State: &st})
	return nil
}

func (s *Session) RespondExtensionUI(_ context.Context, resp protocol.ExtensionUIResponse) error {
	payload := map[string]any{
		"type": "extension_ui_response",
		"id":   resp.ID,
	}
	if resp.Cancelled {
		payload["cancelled"] = true
	} else {
		if resp.Confirmed != nil {
			payload["confirmed"] = *resp.Confirmed
		}
		if resp.Value != nil {
			payload["value"] = *resp.Value
		}
	}
	if err := s.proc.SendRaw(payload); err != nil {
		return err
	}

	s.mu.Lock()
	if s.state.PendingExtensionUI != nil && s.state.PendingExtensionUI.ID == resp.ID {
		s.state.PendingExtensionUI = nil
	}
	st := cloneState(s.state)
	s.mu.Unlock()
	s.emit(protocol.ServerEvent{Type: "state_changed", State: &st})
	return nil
}

func (s *Session) Close() error {
	return s.proc.Close()
}

type wirePiImage struct {
	Type     string `json:"type"`
	Data     string `json:"data"`
	MimeType string `json:"mimeType"`
}

func (s *Session) prepareMessageImages(message string, images []protocol.ImageAttachment) (string, []wirePiImage, error) {
	if len(images) == 0 {
		return message, nil, nil
	}
	s.mu.RLock()
	supportsImage := s.state.Model.SupportsImage()
	s.mu.RUnlock()

	if supportsImage {
		out := make([]wirePiImage, 0, len(images))
		for _, img := range images {
			out = append(out, wirePiImage{
				Type:     "image",
				Data:     img.Data,
				MimeType: img.MimeType,
			})
		}
		return message, out, nil
	}

	// Fallback: persist images to temp files and append [Image available at: <path>].
	if err := os.MkdirAll(s.cfg.ImageTempDir, 0o700); err != nil {
		return "", nil, fmt.Errorf("create image temp dir: %w", err)
	}
	var refs []string
	for _, img := range images {
		raw, err := base64.StdEncoding.DecodeString(img.Data)
		if err != nil {
			return "", nil, fmt.Errorf("decode image base64: %w", err)
		}
		ext := extensionForMime(img.MimeType)
		filePath := filepath.Join(s.cfg.ImageTempDir, uuid.NewString()+ext)
		if err := os.WriteFile(filePath, raw, 0o600); err != nil {
			return "", nil, fmt.Errorf("write fallback image: %w", err)
		}
		refs = append(refs, fmt.Sprintf("[Image available at: %s]", filePath))
	}
	if strings.TrimSpace(message) == "" {
		return strings.Join(refs, "\n"), nil, nil
	}
	return message + "\n\n" + strings.Join(refs, "\n"), nil, nil
}

func extensionForMime(mime string) string {
	switch strings.ToLower(strings.TrimSpace(mime)) {
	case "image/png":
		return ".png"
	case "image/jpeg", "image/jpg":
		return ".jpg"
	case "image/webp":
		return ".webp"
	case "image/gif":
		return ".gif"
	default:
		return ".bin"
	}
}

func (s *Session) handleRawEvent(raw json.RawMessage) {
	var m map[string]any
	if err := json.Unmarshal(raw, &m); err != nil {
		return
	}
	evType := stringField(m, "type")
	switch evType {
	case "agent_start":
		s.mu.Lock()
		s.state.IsStreaming = true
		st := cloneState(s.state)
		s.mu.Unlock()
		s.emit(protocol.ServerEvent{Type: "agent_start"})
		s.emit(protocol.ServerEvent{Type: "state_changed", State: &st})

	case "turn_start":
		s.emit(protocol.ServerEvent{Type: "turn_start"})

	case "message_start":
		if msgMap, ok := m["message"].(map[string]any); ok {
			if msg, ok := convertPiMessage(msgMap, ""); ok {
				s.emit(protocol.ServerEvent{Type: "message_start", Message: &msg})
			}
		}

	case "message_update":
		if ame, ok := m["assistantMessageEvent"].(map[string]any); ok {
			dt := stringField(ame, "type")
			switch dt {
			case "text_delta", "thinking_delta", "toolcall_delta":
				delta, _ := ame["delta"].(string)
				idx := 0
				if v, ok := ame["contentIndex"].(float64); ok {
					idx = int(v)
				}
				s.emit(protocol.ServerEvent{
					Type:         "message_delta",
					DeltaType:    dt,
					ContentIndex: idx,
					Delta:        delta,
				})
			}
		}

	case "message_end":
		if msgMap, ok := m["message"].(map[string]any); ok {
			if msg, ok := convertPiMessage(msgMap, ""); ok {
				s.mu.Lock()
				s.state.MessageCount++
				s.mu.Unlock()
				s.emit(protocol.ServerEvent{Type: "message_end", Message: &msg})
			}
		}

	case "tool_execution_start":
		s.emit(protocol.ServerEvent{
			Type:       "tool_start",
			ToolCallID: stringField(m, "toolCallId"),
			ToolName:   stringField(m, "toolName"),
			Args:       m["args"],
		})

	case "tool_execution_update":
		s.emit(protocol.ServerEvent{
			Type:          "tool_update",
			ToolCallID:    stringField(m, "toolCallId"),
			ToolName:      stringField(m, "toolName"),
			Args:          m["args"],
			PartialResult: m["partialResult"],
		})

	case "tool_execution_end":
		isErr, _ := m["isError"].(bool)
		s.emit(protocol.ServerEvent{
			Type:       "tool_end",
			ToolCallID: stringField(m, "toolCallId"),
			ToolName:   stringField(m, "toolName"),
			Result:     m["result"],
			IsError:    isErr,
		})

	case "compaction_start":
		s.mu.Lock()
		s.state.IsCompacting = true
		st := cloneState(s.state)
		s.mu.Unlock()
		s.emit(protocol.ServerEvent{Type: "compaction_start", Reason: stringField(m, "reason")})
		s.emit(protocol.ServerEvent{Type: "state_changed", State: &st})

	case "compaction_end":
		aborted, _ := m["aborted"].(bool)
		s.mu.Lock()
		s.state.IsCompacting = false
		st := cloneState(s.state)
		s.mu.Unlock()
		s.emit(protocol.ServerEvent{
			Type:         "compaction_end",
			Reason:       stringField(m, "reason"),
			ErrorMessage: stringField(m, "errorMessage"),
			Aborted:      aborted,
		})
		s.emit(protocol.ServerEvent{Type: "state_changed", State: &st})

	case "auto_retry_start":
		attempt, _ := m["attempt"].(float64)
		maxAtt, _ := m["maxAttempts"].(float64)
		delay, _ := m["delayMs"].(float64)
		s.emit(protocol.ServerEvent{
			Type:         "auto_retry_start",
			Attempt:      int(attempt),
			MaxAttempts:  int(maxAtt),
			DelayMs:      int(delay),
			ErrorMessage: stringField(m, "errorMessage"),
		})

	case "auto_retry_end":
		attempt, _ := m["attempt"].(float64)
		succ, _ := m["success"].(bool)
		s.emit(protocol.ServerEvent{
			Type:       "auto_retry_end",
			Attempt:    int(attempt),
			Success:    &succ,
			FinalError: stringField(m, "finalError"),
		})

	case "thinking_level_changed":
		lvl := stringField(m, "level")
		if lvl != "" {
			s.mu.Lock()
			s.state.ThinkingLevel = lvl
			st := cloneState(s.state)
			s.mu.Unlock()
			s.emit(protocol.ServerEvent{Type: "state_changed", State: &st})
		}

	case "agent_end":
		willRetry, _ := m["willRetry"].(bool)
		s.mu.Lock()
		if !willRetry {
			s.state.IsStreaming = false
		}
		st := cloneState(s.state)
		s.mu.Unlock()
		s.emit(protocol.ServerEvent{Type: "agent_end"})
		s.emit(protocol.ServerEvent{Type: "state_changed", State: &st})
		// Async refresh to pick up updated contextUsage & sessionFile after turn completes.
		if !willRetry {
			go func() {
				ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
				defer cancel()
				if updated, err := s.RefreshState(ctx); err == nil {
					s.emit(protocol.ServerEvent{Type: "state_changed", State: &updated})
				}
			}()
		}

	case "agent_settled":
		s.mu.Lock()
		s.state.IsStreaming = false
		st := cloneState(s.state)
		s.mu.Unlock()
		s.emit(protocol.ServerEvent{Type: "agent_settled"})
		s.emit(protocol.ServerEvent{Type: "state_changed", State: &st})

	case "extension_ui_request":
		req := parseExtensionUIRequest(m)
		switch req.Method {
		case "notify":
			s.emit(protocol.ServerEvent{Type: "extension_ui_request", Request: &req})
		case "confirm", "select", "input", "editor":
			s.mu.Lock()
			reqCopy := req
			s.state.PendingExtensionUI = &reqCopy
			st := cloneState(s.state)
			s.mu.Unlock()
			s.emit(protocol.ServerEvent{Type: "extension_ui_request", Request: &req})
			s.emit(protocol.ServerEvent{Type: "state_changed", State: &st})
		default:
			// Ignore fire-and-forget Pi TUI/widget control methods (e.g. setWidget, setStatus, setTitle, set_editor_text).
		}
	}
}

func parseExtensionUIRequest(m map[string]any) protocol.ExtensionUIRequest {
	req := protocol.ExtensionUIRequest{
		ID:           stringField(m, "id"),
		Method:       stringField(m, "method"),
		Title:        stringField(m, "title"),
		Message:      firstNonEmpty(stringField(m, "message"), stringField(m, "prompt"), stringField(m, "text")),
		Level:        firstNonEmpty(stringField(m, "level"), stringField(m, "notifyType")),
		Placeholder:  stringField(m, "placeholder"),
		DefaultValue: firstNonEmpty(stringField(m, "defaultValue"), stringField(m, "prefill")),
		Raw:          m,
	}
	if opts, ok := m["options"].([]any); ok {
		req.Options = opts
	}
	return req
}

func (s *Session) handleProcessExit(err error, _ bool) {
	s.mu.Lock()
	s.state.IsStreaming = false
	s.state.IsCompacting = false
	s.state.PendingExtensionUI = nil
	s.mu.Unlock()

	errMsg := "pi process exited"
	if err != nil {
		errMsg = err.Error()
	}
	s.emit(protocol.ServerEvent{
		Type:  "process_exit",
		Error: errMsg,
	})
}

func cloneState(st protocol.ActiveSessionState) protocol.ActiveSessionState {
	cp := st
	if st.Model != nil {
		m := *st.Model
		m.Input = append([]string(nil), st.Model.Input...)
		cp.Model = &m
	}
	if st.ContextUsage != nil {
		cu := *st.ContextUsage
		cp.ContextUsage = &cu
	}
	if st.AvailableModels != nil {
		cp.AvailableModels = append([]protocol.ModelInfo(nil), st.AvailableModels...)
	}
	if st.Commands != nil {
		cp.Commands = append([]protocol.SlashCommand(nil), st.Commands...)
	}
	if st.PendingExtensionUI != nil {
		r := *st.PendingExtensionUI
		cp.PendingExtensionUI = &r
	}
	return cp
}
