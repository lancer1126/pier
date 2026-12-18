package manager

import (
	"context"
	"errors"
	"fmt"
	"sort"
	"strings"
	"sync"
	"time"

	"pier/internal/protocol"
	"pier/internal/provider"
)

var (
	ErrSessionNotFound  = errors.New("active session not found")
	ErrProviderNotFound = errors.New("provider not found")
)

type managedSession struct {
	runtime    provider.RuntimeSession
	unsub      func()
	mu         sync.RWMutex
	messages   []protocol.ChatMessage
	lastActive time.Time
	subs       map[uint64]func(protocol.ServerEvent)
	subSeq     uint64
}

// Config configures the session Manager.
type Config struct {
	DefaultProvider string
	IdleTimeout     time.Duration
	ReapInterval    time.Duration
}

// Manager manages active provider sessions, fan-out subscriptions, and idle reaping.
type Manager struct {
	cfg       Config
	providers map[string]provider.Provider

	mu       sync.RWMutex
	sessions map[string]*managedSession
	stopCh   chan struct{}
	stopOnce sync.Once
}

// New creates a session Manager and starts its idle reaper when IdleTimeout > 0.
func New(cfg Config, provs ...provider.Provider) *Manager {
	if cfg.DefaultProvider == "" {
		cfg.DefaultProvider = "pi"
	}
	if cfg.ReapInterval <= 0 {
		if cfg.IdleTimeout > 0 && cfg.IdleTimeout < time.Minute {
			cfg.ReapInterval = cfg.IdleTimeout / 2
			if cfg.ReapInterval < 20*time.Millisecond {
				cfg.ReapInterval = 20 * time.Millisecond
			}
		} else {
			cfg.ReapInterval = 30 * time.Second
		}
	}
	pm := make(map[string]provider.Provider, len(provs))
	for _, p := range provs {
		pm[p.Name()] = p
	}
	m := &Manager{
		cfg:       cfg,
		providers: pm,
		sessions:  make(map[string]*managedSession),
		stopCh:    make(chan struct{}),
	}
	if cfg.IdleTimeout > 0 {
		go m.reapLoop()
	}
	return m
}

func (m *Manager) getProvider(name string) (provider.Provider, error) {
	if strings.TrimSpace(name) == "" {
		name = m.cfg.DefaultProvider
	}
	p, ok := m.providers[name]
	if !ok {
		return nil, fmt.Errorf("%w: %s", ErrProviderNotFound, name)
	}
	return p, nil
}

// ListHistory scans disk history from all registered providers and overlays live active/running flags.
func (m *Manager) ListHistory(ctx context.Context, cwd string, limit int) ([]protocol.HistorySessionSummary, error) {
	var all []protocol.HistorySessionSummary
	for _, p := range m.providers {
		items, err := p.ListHistory(ctx, provider.ListHistoryOptions{Cwd: cwd, Limit: limit})
		if err != nil {
			continue
		}
		all = append(all, items...)
	}

	// Overlay active / running status from in-memory session pool.
	activeByFile := make(map[string]protocol.ActiveSessionState)
	m.mu.RLock()
	for _, ms := range m.sessions {
		st := ms.runtime.State()
		if st.SessionFile != "" {
			activeByFile[st.SessionFile] = st
		}
	}
	m.mu.RUnlock()

	for i := range all {
		if st, ok := activeByFile[all[i].SessionFile]; ok {
			all[i].IsActive = true
			all[i].IsRunning = st.IsStreaming || st.IsCompacting
		}
	}

	sort.Slice(all, func(i, j int) bool {
		return all[i].LastActivityAt > all[j].LastActivityAt
	})
	if limit > 0 && len(all) > limit {
		all = all[:limit]
	}
	return all, nil
}

// ListActive returns all currently live sessions in memory.
func (m *Manager) ListActive() []protocol.ActiveSessionState {
	m.mu.RLock()
	defer m.mu.RUnlock()
	out := make([]protocol.ActiveSessionState, 0, len(m.sessions))
	for _, ms := range m.sessions {
		out = append(out, ms.runtime.State())
	}
	return out
}

// OpenSession launches a new session or resumes/reuses an existing session by sessionFile.
func (m *Manager) OpenSession(ctx context.Context, req protocol.OpenSessionRequest) (protocol.SessionSnapshotResponse, error) {
	if strings.TrimSpace(req.Cwd) == "" {
		return protocol.SessionSnapshotResponse{}, errors.New("cwd is required")
	}

	// Deduplicate by sessionFile if already active in memory.
	if req.SessionFile != "" {
		m.mu.RLock()
		for _, ms := range m.sessions {
			st := ms.runtime.State()
			if st.SessionFile == req.SessionFile {
				ms.touch()
				snap := ms.snapshot()
				m.mu.RUnlock()
				return snap, nil
			}
		}
		m.mu.RUnlock()
	}

	prov, err := m.getProvider(req.Provider)
	if err != nil {
		return protocol.SessionSnapshotResponse{}, err
	}

	rt, err := prov.StartSession(ctx, provider.StartSessionInput{
		Cwd:           req.Cwd,
		SessionFile:   req.SessionFile,
		Model:         req.Model,
		ThinkingLevel: req.ThinkingLevel,
	})
	if err != nil {
		return protocol.SessionSnapshotResponse{}, err
	}

	history, err := rt.GetHistory(ctx)
	if err != nil {
		history = []protocol.ChatMessage{}
	}

	ms := &managedSession{
		runtime:    rt,
		messages:   history,
		lastActive: time.Now(),
		subs:       make(map[uint64]func(protocol.ServerEvent)),
	}
	ms.unsub = rt.Subscribe(func(ev protocol.ServerEvent) {
		m.handleSessionEvent(ms, ev)
	})

	m.mu.Lock()
	m.sessions[rt.SessionID()] = ms
	m.mu.Unlock()

	return ms.snapshot(), nil
}

// GetSession returns the current state and message snapshot of an active session.
func (m *Manager) GetSession(sessionID string) (protocol.SessionSnapshotResponse, error) {
	ms, err := m.lookup(sessionID)
	if err != nil {
		return protocol.SessionSnapshotResponse{}, err
	}
	ms.touch()
	return ms.snapshot(), nil
}

// CloseSession gracefully terminates and removes an active session from the pool.
func (m *Manager) CloseSession(sessionID string) error {
	m.mu.Lock()
	ms, ok := m.sessions[sessionID]
	if ok {
		delete(m.sessions, sessionID)
	}
	m.mu.Unlock()
	if !ok {
		return ErrSessionNotFound
	}
	notifySessionClosed(ms, "session closed")
	if ms.unsub != nil {
		ms.unsub()
	}
	return ms.runtime.Close()
}

// Subscribe attaches a listener to an active session and returns its current snapshot + unsubscribe func.
func (m *Manager) Subscribe(sessionID string, fn func(protocol.ServerEvent)) (protocol.SessionSnapshotResponse, func(), error) {
	ms, err := m.lookup(sessionID)
	if err != nil {
		return protocol.SessionSnapshotResponse{}, nil, err
	}
	ms.mu.Lock()
	ms.subSeq++
	id := ms.subSeq
	ms.subs[id] = fn
	ms.lastActive = time.Now()
	snap := protocol.SessionSnapshotResponse{
		State:    ms.runtime.State(),
		Messages: append([]protocol.ChatMessage(nil), ms.messages...),
	}
	ms.mu.Unlock()

	unsub := func() {
		ms.mu.Lock()
		delete(ms.subs, id)
		ms.mu.Unlock()
	}
	return snap, unsub, nil
}

// Prompt sends a user prompt to an active session.
func (m *Manager) Prompt(ctx context.Context, sessionID, message string, images []protocol.ImageAttachment) error {
	ms, err := m.lookup(sessionID)
	if err != nil {
		return err
	}
	ms.touch()
	return ms.runtime.Prompt(ctx, message, images)
}

// Steer sends a steering message while a session is running.
func (m *Manager) Steer(ctx context.Context, sessionID, message string, images []protocol.ImageAttachment) error {
	ms, err := m.lookup(sessionID)
	if err != nil {
		return err
	}
	ms.touch()
	return ms.runtime.Steer(ctx, message, images)
}

// Abort aborts an active session's current run.
func (m *Manager) Abort(ctx context.Context, sessionID string) error {
	ms, err := m.lookup(sessionID)
	if err != nil {
		return err
	}
	ms.touch()
	return ms.runtime.Abort(ctx)
}

// Compact manually compacts an active session's context.
func (m *Manager) Compact(ctx context.Context, sessionID, customInstructions string) error {
	ms, err := m.lookup(sessionID)
	if err != nil {
		return err
	}
	ms.touch()
	return ms.runtime.Compact(ctx, customInstructions)
}

// SetModel switches an active session's model.
func (m *Manager) SetModel(ctx context.Context, sessionID, providerName, modelID string) error {
	ms, err := m.lookup(sessionID)
	if err != nil {
		return err
	}
	ms.touch()
	return ms.runtime.SetModel(ctx, providerName, modelID)
}

// SetThinkingLevel updates an active session's thinking level.
func (m *Manager) SetThinkingLevel(ctx context.Context, sessionID, level string) error {
	ms, err := m.lookup(sessionID)
	if err != nil {
		return err
	}
	ms.touch()
	return ms.runtime.SetThinkingLevel(ctx, level)
}

// RespondExtensionUI forwards a user's answer to a pending extension UI prompt.
func (m *Manager) RespondExtensionUI(ctx context.Context, sessionID string, resp protocol.ExtensionUIResponse) error {
	ms, err := m.lookup(sessionID)
	if err != nil {
		return err
	}
	ms.touch()
	return ms.runtime.RespondExtensionUI(ctx, resp)
}

// Shutdown stops the reaper and closes all active provider subprocesses.
func (m *Manager) Shutdown() {
	m.stopOnce.Do(func() {
		close(m.stopCh)
	})
	m.mu.Lock()
	all := make([]*managedSession, 0, len(m.sessions))
	for id, ms := range m.sessions {
		all = append(all, ms)
		delete(m.sessions, id)
	}
	m.mu.Unlock()

	for _, ms := range all {
		if ms.unsub != nil {
			ms.unsub()
		}
		_ = ms.runtime.Close()
	}
}

func (m *Manager) lookup(sessionID string) (*managedSession, error) {
	m.mu.RLock()
	ms, ok := m.sessions[sessionID]
	m.mu.RUnlock()
	if !ok {
		return nil, ErrSessionNotFound
	}
	return ms, nil
}

func (m *Manager) handleSessionEvent(ms *managedSession, ev protocol.ServerEvent) {
	ms.mu.Lock()
	ms.lastActive = time.Now()
	if ev.Type == "message_end" && ev.Message != nil {
		ms.messages = append(ms.messages, *ev.Message)
	}
	subs := make([]func(protocol.ServerEvent), 0, len(ms.subs))
	for _, fn := range ms.subs {
		subs = append(subs, fn)
	}
	ms.mu.Unlock()

	for _, fn := range subs {
		fn(ev)
	}

	if ev.Type == "process_exit" {
		m.mu.Lock()
		if cur, ok := m.sessions[ms.runtime.SessionID()]; ok && cur == ms {
			delete(m.sessions, ms.runtime.SessionID())
		}
		m.mu.Unlock()
	}
}

func (m *Manager) reapLoop() {
	ticker := time.NewTicker(m.cfg.ReapInterval)
	defer ticker.Stop()
	for {
		select {
		case <-m.stopCh:
			return
		case <-ticker.C:
			m.reapIdleOnce()
		}
	}
}

func (m *Manager) reapIdleOnce() {
	now := time.Now()
	var toClose []*managedSession

	m.mu.Lock()
	for id, ms := range m.sessions {
		st := ms.runtime.State()
		if st.IsStreaming || st.IsCompacting || st.PendingExtensionUI != nil {
			continue
		}
		ms.mu.RLock()
		idle := now.Sub(ms.lastActive)
		ms.mu.RUnlock()
		if idle >= m.cfg.IdleTimeout {
			delete(m.sessions, id)
			toClose = append(toClose, ms)
		}
	}
	m.mu.Unlock()

	for _, ms := range toClose {
		notifySessionClosed(ms, "session recycled after idle timeout")
		if ms.unsub != nil {
			ms.unsub()
		}
		_ = ms.runtime.Close()
	}
}

func notifySessionClosed(ms *managedSession, reason string) {
	ms.mu.RLock()
	subs := make([]func(protocol.ServerEvent), 0, len(ms.subs))
	for _, fn := range ms.subs {
		subs = append(subs, fn)
	}
	ms.mu.RUnlock()

	ev := protocol.ServerEvent{
		Type:      "process_exit",
		SessionID: ms.runtime.SessionID(),
		Error:     reason,
	}
	for _, fn := range subs {
		fn(ev)
	}
}

func (ms *managedSession) touch() {
	ms.mu.Lock()
	ms.lastActive = time.Now()
	ms.mu.Unlock()
}

func (ms *managedSession) snapshot() protocol.SessionSnapshotResponse {
	ms.mu.RLock()
	msgs := append([]protocol.ChatMessage(nil), ms.messages...)
	ms.mu.RUnlock()
	return protocol.SessionSnapshotResponse{
		State:    ms.runtime.State(),
		Messages: msgs,
	}
}
